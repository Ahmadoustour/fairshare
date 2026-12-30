import React, { useState, useMemo, useEffect, useDeferredValue } from 'react';
import {
  Search,
  Share2,
  Copy,
  CheckCircle2,
  ArrowDownLeft,
  ArrowUpRight,
  Trash2,
  Calendar,
  Tag,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Coins,
  Receipt,
  XCircle,
  ShieldCheck,
  Bell,
  Edit2,
  Filter,
  X,
  HeartHandshake,
  Scale,
  Plus,
  AlertCircle,
  Hourglass,
  BellRing,
  Undo2,
  Loader2,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode, AppSyncMode } from '../types';
import { getRemainingTimeText } from '../services/notificationService';
import { storageService } from '../services/storageService';
import { apiService } from '../services/apiService';
import { interpretTransaction, generateTransactionWhatsAppUrl } from '../utils/smartParser';
import {
  formatCurrencyValue,
  formatRawInCurrency,
  getPaymentMethodPhrase,
  formatTransactionInCurrency,
  convertForTransaction,
  roundCurrencyAmount,
  isZeroDecimalCurrency,
  CURRENCY_CONFIG,
  getExchangeRatesRevision,
  subscribeExchangeRates,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS, translateCategory, translateServerMessage } from '../utils/translations';
import { formatLocalDate, formatLocalDateTime } from '../utils/dateUtils';
import {
  getNegotiationCountInLast24Hours,
  getPendingEditCountInLast24Hours,
  getDirectEditCountInLast24Hours,
  isDirectEditLimitReachedInLast24Hours,
  isDirectTransactionForLimits,
  getUnifiedLimitReachedMessage,
  getNormalizedSignedAmount,
  cleanUsername,
  isTransactionOnline,
  evaluateEditAmountWalletSufficiency,
  evaluateIncomingDebtModificationWalletSufficiency,
  getTotalRepaidInDebtCurrency,
  isTransactionImmutableHistoryRecord,
  getTransactionCounterpartyDisplayName,
  hasTransactionDueDate,
  getTransactionCashflowKind,
  isDebtTransaction,
  isUndatedConfirmedCashflow,
  isTransactionSettled,
  isOnlineDirectTransaction,
  isOnlineRequestTransaction,
  isOverdueTransaction,
  isSettledOverdueTransaction,
  isPendingTransactionRecord,
  computeIsSettlementFilterVisible,
  filterLedgerTransactions,
  computeLedgerPredictiveSubCounts,
  getRecordedTransactionNoteText,
  getTransactionCancelOrRejectDisplay,
  isTransactionDeleteDisabled,
  isCancelledOrRejectedTransaction,
  isRequestOrBilateralTransaction,
  computeDirectDeletionWalletCash,
  requiresPeerModificationApproval,
  isSettlementTransaction,
  reconcilePendingAmountModification,
  mergeClientExtensionHistories,
} from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveTransactionAvatar } from '../utils/avatarColors';
import { matchesTransaction } from '../utils/searchUtils';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { CancelTransactionModal } from './CancelTransactionModal';
import { FeedViewSkeleton } from './Skeletons';

const STANDARD_CATEGORIES: { key: string; nameAr: string; nameEn: string; icon: string }[] = [
  { key: 'General', nameAr: 'عام', nameEn: 'General', icon: '⚡' },
  { key: 'Food & Dining', nameAr: 'طعام ومطاعم', nameEn: 'Food & Dining', icon: '🍕' },
  { key: 'Rent & Utilities', nameAr: 'إيجار وفواتير', nameEn: 'Rent & Utilities', icon: '🏠' },
  { key: 'Groceries', nameAr: 'بقالة وسوبرماركت', nameEn: 'Groceries & Supermarket', icon: '🛒' },
  { key: 'Transport & Uber', nameAr: 'مواصلات ونقل', nameEn: 'Transport & Transit', icon: '🚗' },
  { key: 'Entertainment', nameAr: 'ترفيه', nameEn: 'Entertainment', icon: '🎬' },
  { key: 'Shopping', nameAr: 'تسوق ومشتريات', nameEn: 'Shopping & Purchases', icon: '🛍️' },
  { key: 'Travel', nameAr: 'سفر', nameEn: 'Travel', icon: '✈️' },
  { key: 'Loan & Repayment', nameAr: 'قرض وسداد', nameEn: 'Loan & Repayment', icon: '🤝' },
  { key: 'Other', nameAr: 'أخرى', nameEn: 'Other', icon: '🏷️' },
];

interface UnifiedExpensesAndGroupsProps {
  transactions: Transaction[];
  contacts?: Contact[];
  currencyCode: CurrencyCode;
  lang: Language;
  onDeleteTransaction: (id: string) => void | Promise<void | { ok: boolean; error?: string }>;
  hideBalances?: boolean;
  onSettleSingleTransaction?: (tx: Transaction) => void;
  currentUsername?: string;
  currentUserId?: string;
  currentAccountId?: string;
  onOpenExtendModal?: (tx: Transaction) => void;
  onOpenReminderModal?: (tx: Transaction) => void;
  onDirectSendReminder?: (tx: Transaction) => void;
  onOpenDebtReductionModal?: (tx: Transaction) => void;
  onAcceptExtension?: (txId: string) => void;
  onRejectExtension?: (txId: string) => void;
  onCancelExtension?: (txId: string) => void;
  activeSyncMode?: AppSyncMode;
  highlightedTxId?: string | null;
  onEditPendingTransaction?: (
    tx: Transaction,
    updates: {
      newAmount?: number;
      newCurrency?: CurrencyCode;
      newNote?: string;
      newDueDate?: string;
      newReasons?: string[];
      newContactName?: string;
      newFlowType?: 'INCOME' | 'EXPENSE';
    }
  ) => void | Promise<{ ok: boolean; error?: string } | void>;
  onRespondDebtModification?: (
    tx: Transaction,
    action: 'ACCEPT' | 'REJECT' | 'CANCEL'
  ) => void;
  onVerifyTransaction?: (tx: Transaction, action: 'CONFIRM' | 'REJECT') => void;
  onOpenNegotiateModal?: (tx: Transaction) => void;
  externalEditingTx?: Transaction | null;
  onClearExternalEditingTx?: () => void;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
  initialTxStatusFilter?: 'ALL' | 'PENDING' | 'CONFIRMED' | 'REJECTED';
  onRequestCancelPendingTransaction?: (tx: Transaction) => void;
  inFlightTxIds?: ReadonlySet<string> | string[];
  inFlightActions?: Record<string, string>;
  isLoading?: boolean;
}

export const UnifiedExpensesAndGroups: React.FC<UnifiedExpensesAndGroupsProps> = ({
  transactions,
  contacts = [],
  currencyCode,
  lang,
  onDeleteTransaction,
  hideBalances = false,
  onSettleSingleTransaction,
  currentUsername,
  currentUserId,
  currentAccountId,
  onOpenExtendModal,
  onOpenReminderModal,
  onDirectSendReminder,
  onOpenDebtReductionModal,
  onAcceptExtension,
  onRejectExtension,
  onCancelExtension,
  activeSyncMode = 'ONLINE',
  highlightedTxId,
  onEditPendingTransaction,
  onRespondDebtModification,
  onVerifyTransaction,
  onOpenNegotiateModal,
  externalEditingTx,
  onClearExternalEditingTx,
  walletCash = 0,
  walletCurrency,
  initialTxStatusFilter,
  onRequestCancelPendingTransaction,
  inFlightTxIds,
  inFlightActions,
  isLoading = false,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const effectiveWalletCurr = walletCurrency || currencyCode;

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

  const [ratesRevision, setRatesRevision] = useState<number>(() => getExchangeRatesRevision());
  useEffect(() => {
    return subscribeExchangeRates(() => {
      setRatesRevision(getExchangeRatesRevision());
    });
  }, []);

  type FilterMode =
    | 'ALL'
    | 'EXPENSE'
    | 'EXPENSE_DATED'
    | 'INCOME'
    | 'INCOME_DATED'
    | 'EXPENSE_REQUEST'
    | 'EXPENSE_LOCAL'
    | 'INCOME_REQUEST'
    | 'INCOME_LOCAL'
    | 'CREDIT'
    | 'DEBIT'
    | 'DATED_LENT'
    | 'DATED_BORROWED'
    | 'OVERDUE'
    | 'SETTLED';
  const [filterType, setFilterType] = useState<FilterMode>('ALL');
  type DebtSettlementStatus = 'ALL' | 'UNSETTLED' | 'SETTLED';
  const [debtSettlementFilter, setDebtSettlementFilter] = useState<DebtSettlementStatus>('ALL');
  type TxStatusFilter = 'ALL' | 'PENDING' | 'CONFIRMED' | 'REJECTED';
  const [txStatusFilter, setTxStatusFilter] = useState<TxStatusFilter>(() => {
    if (initialTxStatusFilter) return initialTxStatusFilter;
    return 'ALL';
  });
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'DIRECT' | 'REQUEST'>('ALL');
  const [timingFilter, setTimingFilter] = useState<'ALL' | 'UNDATED' | 'DATED'>('ALL');
  const [isOverdueOnly, setIsOverdueOnly] = useState<boolean>(false);
  const [selectedCurrencyFilter, setSelectedCurrencyFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const TX_PAGE_SIZE = 40;
  const [visibleTxCount, setVisibleTxCount] = useState(TX_PAGE_SIZE);
  const [serverSearchTxs, setServerSearchTxs] = useState<Transaction[]>([]);
  const [isSearchingServer, setIsSearchingServer] = useState(false);
  const [copiedTxId, setCopiedTxId] = useState<string | null>(null);

  const handleSelectFilter = (mode: FilterMode) => {
    setFilterType(mode);
    setIsOverdueOnly(mode === 'OVERDUE');
    if (mode === 'OVERDUE') {
      setTimingFilter('DATED');
    }
  };

  const handleResetFilters = () => {
    setFilterType('ALL');
    setTxStatusFilter('ALL');
    setSourceFilter('ALL');
    setTimingFilter('ALL');
    setDebtSettlementFilter('ALL');
    setIsOverdueOnly(false);
    setSelectedCurrencyFilter('ALL');
    setSearchQuery('');
  };

  useEffect(() => {
    handleResetFilters();
  }, [activeSyncMode]);

  // Track expanded transaction card
  const [expandedTxId, setExpandedTxId] = useState<string | null>(() => {
    if (!highlightedTxId) return null;
    const matchedTx = (transactions || []).find(
      (t) => t && (t.id === highlightedTxId || t.originalTxId === highlightedTxId)
    );
    return matchedTx?.id || highlightedTxId;
  });
  const [pulsingTxId, setPulsingTxId] = useState<string | null>(null);

  // Delete modal state
  const [txToDelete, setTxToDelete] = useState<Transaction | null>(null);

  // Wallet Sufficiency Invariant: Block deleting inflows if wallet balance would become negative
  const deleteWalletEval = useMemo(() => {
    if (!txToDelete) return null;
    return computeDirectDeletionWalletCash({
      tx: txToDelete,
      currentCash: walletCash,
      walletCurrency: effectiveWalletCurr,
    });
  }, [txToDelete, walletCash, effectiveWalletCurr]);

  const isDeleteBlocked = Boolean(deleteWalletEval && !deleteWalletEval.allowed);

  const deleteBlockedReason = useMemo(() => {
    if (!isDeleteBlocked || !deleteWalletEval) return undefined;
    const txCashAmt = deleteWalletEval.blockedAmount;
    const potentialRemaining = walletCash - txCashAmt;
    const formattedCurrent = formatRawInCurrency(walletCash, effectiveWalletCurr, isArabic);
    const formattedTxAmt = formatRawInCurrency(txCashAmt, effectiveWalletCurr, isArabic);
    const formattedDeficit = formatRawInCurrency(Math.abs(potentialRemaining), effectiveWalletCurr, isArabic);

    return isArabic
      ? `⛔ لا يمكن حذف هذه المعاملة (${formattedTxAmt}) لأن رصيد محفظتك المتبقي (${formattedCurrent}) غير كافٍ، وحذفها سيجعل الرصيد سالباً بعجز قدره (${formattedDeficit}). لحذفها، يجب أولاً تعديل أو حذف المصاريف والديون التي أُنفقت منها.`
      : `⛔ Cannot delete this transaction (${formattedTxAmt}) because your remaining wallet cash (${formattedCurrent}) is insufficient, and deleting it would result in a deficit of (${formattedDeficit}). To delete it, please first adjust or delete the expenses/debts spent from it.`;
  }, [isDeleteBlocked, deleteWalletEval, walletCash, effectiveWalletCurr, isArabic]);

  // Edit Transaction state
  const [editingPendingTx, setEditingPendingTx] = useState<Transaction | null>(null);
  const [editFlowType, setEditFlowType] = useState<'INCOME' | 'EXPENSE'>('EXPENSE');
  const [editAmount, setEditAmount] = useState('');
  const [editCurrency, setEditCurrency] = useState<CurrencyCode>(currencyCode);
  const [editNote, setEditNote] = useState('');
  const [editReasons, setEditReasons] = useState<string[]>([]);
  const [isReasonPickerOpen, setIsReasonPickerOpen] = useState(false);
  const [customReasonText, setCustomReasonText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isEditSubmitting, setIsEditSubmitting] = useState(false);
  const [localCancelTx, setLocalCancelTx] = useState<Transaction | null>(null);
  const [isLocalCancelSubmitting, setIsLocalCancelSubmitting] = useState(false);
  const [localCancelError, setLocalCancelError] = useState<string | null>(null);

  useEffect(() => {
    if (!editingPendingTx) return;
    const handleEditEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (isReasonPickerOpen) {
          setIsReasonPickerOpen(false);
          setCustomReasonText('');
          return;
        }
        setEditingPendingTx(null);
      }
    };
    window.addEventListener('keydown', handleEditEsc);
    return () => window.removeEventListener('keydown', handleEditEsc);
  }, [editingPendingTx, isEditSubmitting, isReasonPickerOpen]);

  // Deep-linking effect from notification clicks (matches both direct id and originalTxId for mirrored entries)
  useEffect(() => {
    if (highlightedTxId) {
      const matchedTx = (transactions || []).find(
        (t) => t && (t.id === highlightedTxId || t.originalTxId === highlightedTxId)
      );
      if (matchedTx) {
        if (isPendingTransactionRecord(matchedTx) && txStatusFilter !== 'ALL' && txStatusFilter !== 'PENDING') {
          setTxStatusFilter('ALL');
        } else if (isCancelledOrRejectedTransaction(matchedTx) && txStatusFilter !== 'ALL' && txStatusFilter !== 'REJECTED') {
          setTxStatusFilter('ALL');
        }
      }
      const resolvedId = matchedTx?.id || highlightedTxId;
      setExpandedTxId(resolvedId);
      setPulsingTxId(resolvedId);
      const timer = setTimeout(() => {
        const el = document.getElementById(`tx-${resolvedId}`) || document.getElementById(`tx-${highlightedTxId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 100);
      const clearPulse = setTimeout(() => setPulsingTxId(null), 4000);
      return () => {
        clearTimeout(timer);
        clearTimeout(clearPulse);
      };
    }
  }, [highlightedTxId, transactions]);

  const toggleExpandTx = (id: string) => {
    setExpandedTxId((prev) => (prev === id ? null : id));
  };

  // Canonical helpers imported from debtMatching.ts
  const hasDueDate = hasTransactionDueDate;
  const isDebtTx = isDebtTransaction;
  const isOnlineDirectTx = isOnlineDirectTransaction;
  const isOnlineRequestTx = isOnlineRequestTransaction;

  // Helper: Direct undated cashflows (Contacts) remain editable even though cash settles immediately
  const isEditableDirectUndatedCashflow = (t: Transaction): boolean =>
    !t.isRequestCashflow &&
    !hasDueDate(t) &&
    !isDebtTx(t) &&
    (Boolean(t.isDirectCashflow) || getTransactionCashflowKind(t) !== null);

  const isOverdueTx = isOverdueTransaction;
  const isSettledOverdueTx = isSettledOverdueTransaction;
  const isTxPending = isPendingTransactionRecord;

  useEffect(() => {
    const q = deferredSearchQuery.trim();
    if (activeSyncMode !== 'ONLINE' || q.length < 1) {
      setServerSearchTxs([]);
      setIsSearchingServer(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearchingServer(true);
      try {
        const res = await apiService.searchTransactions({
          userId: currentUserId,
          accountId: currentAccountId,
          q,
          limit: 40,
          isArchived: false,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setServerSearchTxs(res.success && Array.isArray(res.items) ? (res.items as Transaction[]) : []);
        }
      } catch {
        if (!controller.signal.aborted) setServerSearchTxs([]);
      } finally {
        if (!controller.signal.aborted) setIsSearchingServer(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [deferredSearchQuery, activeSyncMode, currentUserId, currentAccountId]);

  const effectiveSourceTransactions = useMemo(() => {
    if (!deferredSearchQuery.trim() || serverSearchTxs.length === 0) return transactions;
    const seen = new Set(transactions.map((t) => t.id));
    const extras = serverSearchTxs.filter((t) => t && t.id && !seen.has(t.id));
    return extras.length > 0 ? [...transactions, ...extras] : transactions;
  }, [transactions, serverSearchTxs, deferredSearchQuery]);

  const baseOnlineTransactions = useMemo(
    () =>
      (effectiveSourceTransactions || []).filter((t) => {
        if (!t || !t.id || t.isArchived) return false;
        if (!isTransactionOnline(t)) return false;
        return true;
      }),
    [effectiveSourceTransactions]
  );

  const statusCounts = useMemo(() => {
    const now = Date.now();
    let pending = 0;
    let confirmed = 0;
    let rejected = 0;
    let all = 0;
    for (const t of baseOnlineTransactions) {
      if (activeSyncMode === 'ONLINE') {
        if (sourceFilter === 'DIRECT' && !isOnlineDirectTx(t)) continue;
        if (sourceFilter === 'REQUEST' && !isOnlineRequestTx(t)) continue;
      }
      if (filterType === 'EXPENSE' && getTransactionCashflowKind(t) !== 'EXPENSE') continue;
      if (filterType === 'INCOME' && getTransactionCashflowKind(t) !== 'INCOME') continue;
      if (filterType === 'DEBIT' && (!isDebtTx(t) || t.signedAmount >= 0)) continue;
      if (filterType === 'CREDIT' && (!isDebtTx(t) || t.signedAmount <= 0)) continue;
      if (filterType === 'OVERDUE' && !isOverdueTx(t, now) && !isSettledOverdueTx(t, now)) continue;
      if (timingFilter === 'UNDATED' && hasDueDate(t)) continue;
      if (timingFilter === 'DATED' && !hasDueDate(t)) continue;
      if (selectedCurrencyFilter !== 'ALL') {
        const txCurr = t.originalCurrency || currencyCode;
        if (txCurr !== selectedCurrencyFilter) continue;
      }
      if (deferredSearchQuery.trim() && !matchesTransaction(t, deferredSearchQuery, lang)) continue;
      if (isOverdueOnly && filterType !== 'OVERDUE') {
        const isOver = debtSettlementFilter === 'SETTLED' ? isSettledOverdueTx(t, now) : isOverdueTx(t, now);
        if (!isOver) continue;
      }
      if (isTxPending(t)) {
        pending++;
      } else if (isCancelledOrRejectedTransaction(t)) {
        rejected++;
      } else {
        confirmed++;
      }
      all++;
    }
    return { all, pending, confirmed, rejected };
  }, [baseOnlineTransactions, activeSyncMode, sourceFilter, filterType, timingFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, currencyCode, deferredSearchQuery, lang]);

  // Counts for filter pills (ALL shows pending + confirmed + rejected together chronologically)
  const activeTransactions = useMemo(
    () =>
      baseOnlineTransactions.filter((t) => {
        if (txStatusFilter === 'PENDING') return isTxPending(t);
        if (txStatusFilter === 'CONFIRMED') return !isTxPending(t) && !isCancelledOrRejectedTransaction(t);
        if (txStatusFilter === 'REJECTED') return isCancelledOrRejectedTransaction(t);
        return true;
      }),
    [baseOnlineTransactions, txStatusFilter]
  );
  const totalCount = activeTransactions.length;
  const totalExpensesCount = useMemo(
    () => activeTransactions.filter((t) => getTransactionCashflowKind(t) === 'EXPENSE').length,
    [activeTransactions]
  );
  const totalIncomesCount = useMemo(
    () => activeTransactions.filter((t) => getTransactionCashflowKind(t) === 'INCOME').length,
    [activeTransactions]
  );
  const totalDebitsCount = useMemo(
    () => activeTransactions.filter((t) => isDebtTx(t) && t.signedAmount < 0).length,
    [activeTransactions]
  );
  const totalCreditsCount = useMemo(
    () => activeTransactions.filter((t) => isDebtTx(t) && t.signedAmount > 0).length,
    [activeTransactions]
  );

  // Transactions matching the selected primary filter category
  const categoryTransactions = useMemo(() => {
    const now = Date.now();
    return activeTransactions.filter((tx) => {
      if (filterType === 'EXPENSE') return getTransactionCashflowKind(tx) === 'EXPENSE';
      if (filterType === 'INCOME') return getTransactionCashflowKind(tx) === 'INCOME';
      if (filterType === 'DEBIT') return isDebtTx(tx) && tx.signedAmount < 0;
      if (filterType === 'CREDIT') return isDebtTx(tx) && tx.signedAmount > 0;
      if (filterType === 'OVERDUE') return isOverdueTx(tx, now) || isSettledOverdueTx(tx, now);
      return true; // 'ALL' or other
    });
  }, [activeTransactions, filterType]);

  // Dynamic live predictive sub-counts for the current category
  const subCounts = useMemo(
    () =>
      computeLedgerPredictiveSubCounts(categoryTransactions, {
        filterType,
        sourceFilter,
        timingFilter,
        txStatusFilter,
        debtSettlementFilter,
        isOverdueOnly,
        selectedCurrencyFilter,
        searchQuery: deferredSearchQuery,
        lang,
        currencyCode,
        activeSyncMode,
        nowMs: Date.now(),
        matchesFn: matchesTransaction,
      }),
    [categoryTransactions, filterType, sourceFilter, timingFilter, txStatusFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, currencyCode, deferredSearchQuery, lang, activeSyncMode]
  );

  // Unique currencies present in transactions
  const availableCurrencies = useMemo(() => {
    const set = new Set<string>();
    set.add('ALL');
    set.add(currencyCode);
    activeTransactions.forEach((t) => {
      if (t.originalCurrency) set.add(t.originalCurrency);
    });
    return Array.from(set);
  }, [activeTransactions, currencyCode]);

  // Determine whether settlement status is relevant and should be shown.
  // Direct undated transactions (مباشر من دون أجل) are immediate cash movements (paid/received on the spot),
  // with zero pending debt or settlement, so the settlement filter must disappear cleanly!
  const isSettlementFilterVisible = useMemo(
    () =>
      computeIsSettlementFilterVisible({
        filterType,
        timingFilter,
        sourceFilter,
        txStatusFilter,
        categoryTransactions,
      }),
    [filterType, timingFilter, sourceFilter, txStatusFilter, categoryTransactions]
  );

  // Auto-reset settlement filter to 'ALL' whenever it disappears
  useEffect(() => {
    if (!isSettlementFilterVisible && debtSettlementFilter !== 'ALL') {
      setDebtSettlementFilter('ALL');
    }
  }, [isSettlementFilterVisible, debtSettlementFilter]);

  // Direct transactions (مباشر) are always immediately confirmed and never pending/rejected,
  // so the approval status filter only appears when viewing 'ALL' or 'REQUEST' (طلبات).
  const isTxStatusFilterVisible = sourceFilter !== 'DIRECT';

  useEffect(() => {
    if (!isTxStatusFilterVisible && txStatusFilter !== 'ALL') {
      setTxStatusFilter('ALL');
    }
  }, [isTxStatusFilterVisible, txStatusFilter]);

  useEffect(() => {
    if (txStatusFilter === 'REJECTED' && isOverdueOnly) {
      setIsOverdueOnly(false);
    }
  }, [txStatusFilter, isOverdueOnly]);

  useEffect(() => {
    if (selectedCurrencyFilter !== 'ALL' && !availableCurrencies.includes(selectedCurrencyFilter)) {
      setSelectedCurrencyFilter('ALL');
    }
  }, [availableCurrencies, selectedCurrencyFilter]);

  useEffect(() => {
    setServerSearchTxs([]);
    setIsSearchingServer(false);
    setVisibleTxCount(TX_PAGE_SIZE);
  }, [currentAccountId, currentUserId]);

  useEffect(() => {
    setVisibleTxCount(TX_PAGE_SIZE);
  }, [filterType, sourceFilter, timingFilter, txStatusFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, deferredSearchQuery]);

  const ledgerFilterResult = useMemo(
    () =>
      filterLedgerTransactions(effectiveSourceTransactions, {
        filterType,
        sourceFilter,
        timingFilter,
        txStatusFilter,
        debtSettlementFilter,
        isOverdueOnly,
        selectedCurrencyFilter,
        searchQuery: deferredSearchQuery,
        lang,
        currencyCode,
        activeSyncMode,
        matchesFn: matchesTransaction,
      }),
    [effectiveSourceTransactions, filterType, sourceFilter, timingFilter, txStatusFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, deferredSearchQuery, lang, currencyCode, activeSyncMode, ratesRevision]
  );
  const filteredTransactions = ledgerFilterResult.filteredTransactions;
  const filteredNetBalance = ledgerFilterResult.filteredNetBalance;

  useEffect(() => {
    if (!highlightedTxId) return;
    const idx = filteredTransactions.findIndex((tx) => tx.id === highlightedTxId);
    if (idx >= visibleTxCount) {
      setVisibleTxCount(idx + TX_PAGE_SIZE);
    }
  }, [highlightedTxId, filteredTransactions, visibleTxCount]);

  const visibleTransactions = useMemo(
    () => (deferredSearchQuery.trim() ? filteredTransactions : filteredTransactions.slice(0, visibleTxCount)),
    [filteredTransactions, deferredSearchQuery, visibleTxCount]
  );

  const handleStartEditPending = (tx: Transaction) => {
    if (tx.settled && !isEditableDirectUndatedCashflow(tx)) return;
    setEditingPendingTx(tx);
    setEditFlowType(
      tx.flowType === 'INCOME'
        ? 'INCOME'
        : tx.flowType === 'EXPENSE'
        ? 'EXPENSE'
        : (tx.signedAmount || 0) >= 0
        ? 'INCOME'
        : 'EXPENSE'
    );
    const effectiveDebtAmt =
      !tx.isDirectCashflow && tx.originalAmount !== undefined
        ? tx.originalAmount
        : (!tx.isDirectCashflow && tx.remainingAmount !== undefined
        ? tx.remainingAmount
        : Math.abs(tx.signedAmount));
    setEditAmount(String(effectiveDebtAmt));
    setEditCurrency(tx.originalCurrency || currencyCode);
    setEditNote(tx.note || '');
    setEditReasons(tx.reasons && tx.reasons.length > 0 ? [...tx.reasons] : [tx.category]);
    setIsReasonPickerOpen(false);
    setCustomReasonText('');
    setEditError(null);
    setIsEditSubmitting(false);
  };

  useEffect(() => {
    if (externalEditingTx) {
      handleStartEditPending(externalEditingTx);
      onClearExternalEditingTx?.();
    }
  }, [externalEditingTx, onClearExternalEditingTx]);

  const handleSaveEditPending = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPendingTx || isEditSubmitting) return;
    const isEditingDirect = Boolean(
      editingPendingTx.isDirectDebt ||
      (!editingPendingTx.isRequestCashflow && editingPendingTx.isDirectCashflow) ||
      (!editingPendingTx.isRequestCashflow && (editingPendingTx.flowType === 'INCOME' || editingPendingTx.flowType === 'EXPENSE'))
    );
    const isPendingLimit = editingPendingTx.status === 'PENDING_APPROVAL' && getPendingEditCountInLast24Hours(editingPendingTx) >= 3;
    const isDirectEditLimit =
      isDirectTransactionForLimits(editingPendingTx) &&
      (isDirectEditLimitReachedInLast24Hours(editingPendingTx) || getDirectEditCountInLast24Hours(editingPendingTx) >= 15);
    const isConfirmedOnlinePeer =
      !isEditingDirect &&
      editingPendingTx.status !== 'PENDING_APPROVAL' &&
      (activeSyncMode ?? 'ONLINE') === 'ONLINE' &&
      Boolean(editingPendingTx.targetUsername || editingPendingTx.senderUsername);
    const baseAmtForLimit =
      editingPendingTx.originalAmount !== undefined
        ? editingPendingTx.originalAmount
        : (editingPendingTx.remainingAmount !== undefined
            ? editingPendingTx.remainingAmount
            : Math.abs(editingPendingTx.signedAmount));
    const normalizeDigits = (val: string) =>
      val
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/[،,]/g, '.');
    const parsedCheckAmt = Number(normalizeDigits(editAmount));
    const isAmountChange = !isNaN(parsedCheckAmt) && Math.abs(parsedCheckAmt - baseAmtForLimit) >= 0.001;
    const isConfirmedDatedReq = Boolean(editingPendingTx.isRequestCashflow && editingPendingTx.dueDate && editingPendingTx.status !== 'PENDING_APPROVAL');
    const isDatedNegLimit = isConfirmedOnlinePeer && (isConfirmedDatedReq || isAmountChange) && getNegotiationCountInLast24Hours(editingPendingTx) >= 3;
    if (isPendingLimit || isDatedNegLimit || isDirectEditLimit) {
      setEditError(getUnifiedLimitReachedMessage(isArabic));
      return;
    }
    const cleanAmt = normalizeDigits(editAmount);
    const numAmt = Number(cleanAmt);
    const minEditCurr = isZeroDecimalCurrency(editCurrency) ? 1 : 0.05;
    if (isNaN(numAmt) || numAmt < minEditCurr) {
      setEditError(
        isArabic
          ? `⛔ خطأ: لا يمكن تسجيل معاملة بمبلغ أقل من ${minEditCurr} ${editCurrency}!`
          : `⛔ Error: Transaction amount cannot be less than ${minEditCurr} ${editCurrency}!`
      );
      return;
    }

    const actualRepaid = getTotalRepaidInDebtCurrency(editingPendingTx, editCurrency);

    if (actualRepaid > 0) {
      if (numAmt < actualRepaid - 0.0001) {
        setEditError(
          isArabic
            ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${actualRepaid} ${editCurrency})`
            : `The amount is less than the paid amount (Minimum allowed amount: ${actualRepaid} ${editCurrency})`
        );
        return;
      }
      const remAfter = roundCurrencyAmount(numAmt - actualRepaid, editCurrency);
      if (remAfter > 0.0001 && remAfter < (isZeroDecimalCurrency(editCurrency) ? 1 : 0.0499)) {
        setEditError(
          isArabic
            ? `⛔ خطأ: المبلغ الجديد يترك رصيداً متبقياً (${remAfter} ${editCurrency}) وهو أقل من ${minEditCurr}. يرجى ضبط المبلغ ليساوي المسدد (${actualRepaid} ${editCurrency}) لإغلاق الدين أو رفعه ليصبح المتبقي ${minEditCurr} على الأقل.`
            : `⛔ Error: The new amount leaves a remaining balance (${remAfter} ${editCurrency}) below ${minEditCurr}. Please set it equal to the paid amount (${actualRepaid} ${editCurrency}) to close the debt, or raise it so at least ${minEditCurr} remains.`
        );
        return;
      }
    }

    const walletCheck = evaluateEditAmountWalletSufficiency(
      editingPendingTx,
      numAmt,
      editCurrency,
      walletCash,
      effectiveWalletCurr
    );
    if (walletCheck.isExceedingWallet) {
      const maxFormatted =
        walletCheck.maxAllowedAmount !== null
          ? formatRawInCurrency(walletCheck.maxAllowedAmount, editCurrency, isArabic)
          : formatRawInCurrency(0, editCurrency, isArabic);
      setEditError(
        isArabic
          ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxFormatted}`
          : `Insufficient wallet balance. Maximum allowed amount: ${maxFormatted}`
      );
      return;
    }

    const isDirectEdit = Boolean(
      !editingPendingTx.isRequestCashflow &&
      (editingPendingTx.isDirectCashflow ||
        editingPendingTx.flowType === 'INCOME' ||
        editingPendingTx.flowType === 'EXPENSE')
    );

    setIsEditSubmitting(true);
    setEditError(null);
    try {
      const editRes = await onEditPendingTransaction?.(editingPendingTx, {
        newAmount: numAmt,
        newCurrency: editCurrency,
        newNote: editNote.trim(),
        newReasons: editReasons.length > 0 ? editReasons : [editingPendingTx.category],
        ...(isDirectEdit
          ? {
              newContactName: editingPendingTx.contactName,
              newFlowType: editFlowType,
            }
          : {}),
      });
      if (editRes && typeof editRes === 'object' && editRes.ok === false) {
        setEditError(
          editRes.error ||
            (isArabic
              ? '⚠️ تعذر حفظ التعديلات على السيرفر، يرجى المحاولة مجدداً'
              : '⚠️ Failed to save changes on the server, please try again')
        );
        return;
      }
      setEditError(null);
      setEditingPendingTx(null);
    } catch (err: any) {
      setEditError(
        err?.message ||
          (isArabic
            ? '⚠️ حدث خطأ أثناء حفظ التعديلات على السيرفر'
            : '⚠️ Failed to reach server while saving changes')
      );
    } finally {
      setIsEditSubmitting(false);
    }
  };

  // Grouped by date
  const groupedTransactions = useMemo(() => {
    const groupsMap: { [key: string]: Transaction[] } = {};
    const now = new Date();
    const todayStr = now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toDateString();

    const dateLocale = isArabic ? 'ar-SA' : 'en-US';

    visibleTransactions.forEach((tx) => {
      const d = new Date(tx.date);
      const dStr = d.toDateString();
      let label = d.toLocaleDateString(dateLocale, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });

      if (dStr === todayStr) {
        label = t.today;
      } else if (dStr === yesterdayStr) {
        label = t.yesterday;
      }

      if (!groupsMap[label]) {
        groupsMap[label] = [];
      }
      groupsMap[label].push(tx);
    });

    return groupsMap;
  }, [visibleTransactions, isArabic, t]);

  const handleShareReceipt = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
    const interp = interpretTransaction(tx.contactName, tx.signedAmount, currencyCode, isArabic, tx.flowType);
    const dateFormatted = formatLocalDate(tx.date, isArabic);
    const paymentPhrase = getPaymentMethodPhrase(tx.flowType || (tx.signedAmount >= 0), tx.originalCurrency || 'USD', isArabic);
    const cleanReceiptNote = getRecordedTransactionNoteText(tx.note, isArabic);
    const text = isArabic
      ? `*إيصال FairShare*\n👤 الاسم / الجهة: ${tx.contactName}\n📝 التفاصيل: "${interp.humanReadablePhrase}"\n💵 الحركة: ${paymentPhrase}\n📅 التاريخ: ${dateFormatted}\n🏷️ الفئة: ${translateCategory(tx.category, 'ar')}\n${cleanReceiptNote.hasNote ? `💬 ملاحظة: ${translateServerMessage(cleanReceiptNote.displayNote, 'ar')}\n` : ''}عبر تطبيق FairShare`
      : `*FairShare Receipt*\n👤 Name / Entity: ${tx.contactName}\n📝 Details: "${interp.humanReadablePhrase}"\n💵 Movement: ${paymentPhrase}\n📅 Date: ${dateFormatted}\n🏷️ Category: ${translateCategory(tx.category, 'en')}\n${cleanReceiptNote.hasNote ? `💬 Note: ${translateServerMessage(cleanReceiptNote.displayNote, 'en')}\n` : ''}via FairShare App`;

    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedTxId(tx.id);
      setTimeout(() => setCopiedTxId(null), 2000);
    }
  };

  const handleDeleteClick = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTransactionDeleteDisabled(tx, String(activeSyncMode) !== 'LOCAL', currentUsername)) {
      return;
    }
    if (isPendingTransactionRecord(tx) && isRequestOrBilateralTransaction(tx)) {
      if (isTxInFlight(tx)) return;
      if (onRequestCancelPendingTransaction) {
        onRequestCancelPendingTransaction(tx);
      } else {
        setLocalCancelError(null);
        setLocalCancelTx(tx);
      }
      return;
    }
    setTxToDelete(tx);
  };

  return (
    <div className="space-y-4">
      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className={`w-full ${isArabic ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 shadow-xs`}
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-xs text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white`}
            >
              {isArabic ? 'مسح البحث' : 'Clear'}
            </button>
          )}
        </div>
      </div>

      {/* Unified Filter Bars (Type, Status, Source, Due Date, Settlement) */}
      <div className="space-y-2">
        {/* 1. Transaction Type Filter */}
        <div className="w-full flex items-center gap-1 bg-slate-100/90 dark:bg-[#161B26] p-1 rounded-xl border border-slate-200/90 dark:border-zinc-800 overflow-x-auto no-scrollbar">
          <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 px-1.5 flex-shrink-0 min-w-[44px]">
            {isArabic ? 'النوع:' : 'Type:'}
          </span>
          <button
            type="button"
            onClick={() => handleSelectFilter('ALL')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              filterType === 'ALL'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold border border-slate-200/80 dark:border-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <span>{t.all}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              filterType === 'ALL'
                ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({totalCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectFilter('EXPENSE')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              filterType === 'EXPENSE'
                ? 'bg-white dark:bg-zinc-800 text-rose-700 dark:text-rose-300 shadow-xs font-bold border border-rose-200/80 dark:border-rose-800/60 ring-1 ring-rose-500/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Receipt className="w-3 h-3 text-rose-600 dark:text-rose-400 stroke-[2.2]" />
            <span>{isArabic ? 'المصاريف' : 'Expenses'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              filterType === 'EXPENSE'
                ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({totalExpensesCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectFilter('INCOME')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              filterType === 'INCOME'
                ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 shadow-xs font-bold border border-emerald-200/80 dark:border-emerald-800/60 ring-1 ring-emerald-500/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Coins className="w-3 h-3 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
            <span>{isArabic ? 'العوائد' : 'Income'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              filterType === 'INCOME'
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({totalIncomesCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectFilter('DEBIT')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              filterType === 'DEBIT'
                ? 'bg-white dark:bg-zinc-800 text-teal-700 dark:text-teal-300 shadow-xs font-bold border border-teal-200/80 dark:border-teal-800/60 ring-1 ring-teal-500/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <ArrowUpRight className="w-3 h-3 text-teal-600 dark:text-teal-400 stroke-[2.2]" />
            <span>{isArabic ? 'ديون لك' : 'Debts Owed to You'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              filterType === 'DEBIT'
                ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({totalDebitsCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectFilter('CREDIT')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              filterType === 'CREDIT'
                ? 'bg-white dark:bg-zinc-800 text-amber-700 dark:text-amber-300 shadow-xs font-bold border border-amber-200/80 dark:border-amber-800/60 ring-1 ring-amber-500/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <ArrowDownLeft className="w-3 h-3 text-amber-600 dark:text-amber-400 stroke-[2.2]" />
            <span>{isArabic ? 'ديون عليك' : 'Debts You Owe'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              filterType === 'CREDIT'
                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({totalCreditsCount})
            </span>
          </button>
        </div>

        {/* 2-5. Secondary Filters Grid (Stacked on Mobile/Tablet, 2x2 Grid on Desktop) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
        {/* 2. Transaction Approval Status Filter (معلقة، مؤكدة، مرفوضة) - Hidden in Direct mode */}
        {isTxStatusFilterVisible && (
          <div className="w-full flex items-center gap-1 bg-slate-100/90 dark:bg-[#161B26] p-1 rounded-xl border border-slate-200/90 dark:border-zinc-800 overflow-x-auto no-scrollbar">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 px-1.5 flex-shrink-0 min-w-[44px]">
              {isArabic ? 'الحالة:' : 'Status:'}
            </span>
            <button
              type="button"
              onClick={() => setTxStatusFilter('ALL')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                txStatusFilter === 'ALL'
                  ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold border border-slate-200/80 dark:border-zinc-700'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <span>{isArabic ? 'الكل' : 'All'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                txStatusFilter === 'ALL'
                  ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({statusCounts.all})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTxStatusFilter('PENDING')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                txStatusFilter === 'PENDING'
                  ? 'bg-white dark:bg-zinc-800 text-amber-700 dark:text-amber-300 shadow-xs font-bold border border-amber-200/80 dark:border-amber-800/60 ring-1 ring-amber-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <Clock className="w-3 h-3 text-amber-600 dark:text-amber-400" />
              <span>{isArabic ? 'معلقة' : 'Pending'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                txStatusFilter === 'PENDING'
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({statusCounts.pending})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTxStatusFilter('CONFIRMED')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                txStatusFilter === 'CONFIRMED'
                  ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 shadow-xs font-bold border border-emerald-200/80 dark:border-emerald-800/60 ring-1 ring-emerald-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span>{isArabic ? 'مؤكدة' : 'Confirmed'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                txStatusFilter === 'CONFIRMED'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({statusCounts.confirmed})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTxStatusFilter('REJECTED')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                txStatusFilter === 'REJECTED'
                  ? 'bg-white dark:bg-zinc-800 text-rose-700 dark:text-rose-300 shadow-xs font-bold border border-rose-200/80 dark:border-rose-800/60 ring-1 ring-rose-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <XCircle className="w-3 h-3 text-rose-600 dark:text-rose-400" />
              <span>{isArabic ? 'مرفوضة' : 'Rejected'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                txStatusFilter === 'REJECTED'
                  ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({statusCounts.rejected})
              </span>
            </button>
          </div>
        )}

        {/* 3. Source Filter (مباشر vs طلبات) */}
        {activeSyncMode === 'ONLINE' && (
          <div className="w-full flex items-center gap-1 bg-slate-100/90 dark:bg-[#161B26] p-1 rounded-xl border border-slate-200/90 dark:border-zinc-800 overflow-x-auto no-scrollbar">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 px-1.5 flex-shrink-0 min-w-[44px]">
              {isArabic ? 'المصدر:' : 'Source:'}
            </span>
            <button
              type="button"
              onClick={() => setSourceFilter('ALL')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                sourceFilter === 'ALL'
                  ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold border border-slate-200/80 dark:border-zinc-700'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <span>{isArabic ? 'الكل' : 'All'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                sourceFilter === 'ALL'
                  ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.sourceAll})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSourceFilter('DIRECT')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                sourceFilter === 'DIRECT'
                  ? 'bg-white dark:bg-zinc-800 text-teal-700 dark:text-teal-300 shadow-xs font-bold border border-teal-200/80 dark:border-teal-800/60 ring-1 ring-teal-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <span>👤</span>
              <span>{isArabic ? 'مباشر' : 'Direct'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                sourceFilter === 'DIRECT'
                  ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.sourceDirect})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSourceFilter('REQUEST')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                sourceFilter === 'REQUEST'
                  ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-300 shadow-xs font-bold border border-indigo-200/80 dark:border-indigo-800/60 ring-1 ring-indigo-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <span>📩</span>
              <span>{isArabic ? 'طلبات' : 'Requests'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                sourceFilter === 'REQUEST'
                  ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.sourceRequest})
              </span>
            </button>
          </div>
        )}

        {/* 4. Timing Filter (من دون أجل vs بأجل) */}
        <div className="w-full flex items-center gap-1 bg-slate-100/90 dark:bg-[#161B26] p-1 rounded-xl border border-slate-200/90 dark:border-zinc-800 overflow-x-auto no-scrollbar">
          <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 px-1.5 flex-shrink-0 min-w-[44px]">
            {isArabic ? 'الأجل:' : 'Term:'}
          </span>
          <button
            type="button"
            onClick={() => {
              setTimingFilter('ALL');
              setIsOverdueOnly(false);
            }}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              timingFilter === 'ALL'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold border border-slate-200/80 dark:border-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <span>{isArabic ? 'الكل' : 'All'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              timingFilter === 'ALL'
                ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({subCounts.timingAll})
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTimingFilter('UNDATED');
              setIsOverdueOnly(false);
            }}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              timingFilter === 'UNDATED'
                ? 'bg-white dark:bg-zinc-800 text-slate-800 dark:text-zinc-200 shadow-xs font-bold border border-slate-300 dark:border-zinc-700 ring-1 ring-slate-400/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <span>⚡</span>
            <span>{isArabic ? 'من دون أجل' : 'Undated'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              timingFilter === 'UNDATED'
                ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({subCounts.timingUndated})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTimingFilter('DATED')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
              timingFilter === 'DATED'
                ? 'bg-white dark:bg-zinc-800 text-amber-700 dark:text-amber-300 shadow-xs font-bold border border-amber-200/80 dark:border-amber-800/60 ring-1 ring-amber-500/20'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <span>⏰</span>
            <span>{isArabic ? 'بأجل' : 'Dated'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              timingFilter === 'DATED'
                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
            }`}>
              ({subCounts.timingDated})
            </span>
          </button>
        </div>

        {/* 5. Settlement Status Filter (غير مسددة vs مسددة) */}
        {isSettlementFilterVisible && (
          <div className="w-full flex items-center gap-1 bg-slate-100/90 dark:bg-[#161B26] p-1 rounded-xl border border-slate-200/90 dark:border-zinc-800 overflow-x-auto no-scrollbar animate-in fade-in duration-150">
            <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 px-1.5 flex-shrink-0 min-w-[44px]">
              {isArabic ? 'السداد:' : 'Settlement:'}
            </span>
            <button
              type="button"
              onClick={() => setDebtSettlementFilter('ALL')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                debtSettlementFilter === 'ALL'
                  ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold border border-slate-200/80 dark:border-zinc-700'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <span>{isArabic ? 'الكل' : 'All'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                debtSettlementFilter === 'ALL'
                  ? 'bg-slate-100 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.statusAll})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setDebtSettlementFilter('UNSETTLED')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                debtSettlementFilter === 'UNSETTLED'
                  ? 'bg-white dark:bg-zinc-800 text-amber-700 dark:text-amber-300 shadow-xs font-bold border border-amber-200/80 dark:border-amber-800/60 ring-1 ring-amber-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <Clock className="w-3 h-3 text-amber-600 dark:text-amber-400" />
              <span>{isArabic ? 'غير مسددة' : 'Unsettled'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                debtSettlementFilter === 'UNSETTLED'
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.statusUnsettled})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setDebtSettlementFilter('SETTLED')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all flex items-center gap-1 flex-shrink-0 cursor-pointer ${
                debtSettlementFilter === 'SETTLED'
                  ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 shadow-xs font-bold border border-emerald-200/80 dark:border-emerald-800/60 ring-1 ring-emerald-500/20'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              <span>{isArabic ? 'مسددة' : 'Settled'}</span>
              <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
                debtSettlementFilter === 'SETTLED'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200/60 dark:bg-zinc-800/80 text-slate-500 dark:text-zinc-400'
              }`}>
                ({subCounts.statusSettled})
              </span>
            </button>
          </div>
        )}
        </div>

        {/* 4. Overdue Toggle: Appears below ONLY when 'بأجل' is selected and status is not REJECTED */}
        {timingFilter === 'DATED' && txStatusFilter !== 'REJECTED' && (
          <button
            type="button"
            onClick={() => setIsOverdueOnly((prev) => !prev)}
            className={`px-2.5 py-1 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all flex-shrink-0 cursor-pointer ${
              isOverdueOnly
                ? 'bg-white dark:bg-zinc-800 text-rose-700 dark:text-rose-300 shadow-xs font-bold border border-rose-300 dark:border-rose-700/60 ring-1 ring-rose-500/25'
                : 'bg-slate-100/90 dark:bg-[#161B26] text-rose-600 dark:text-rose-400 hover:bg-rose-50/60 dark:hover:bg-rose-950/20 border border-slate-200/90 dark:border-zinc-800'
            }`}
          >
            <span>🚨</span>
            <span>{isArabic ? 'متأخرة عن وقتها' : 'Overdue'}</span>
            <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-bold ${
              isOverdueOnly
                ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                : 'bg-slate-200/60 dark:bg-zinc-800/80 text-rose-600 dark:text-rose-400'
            }`}>
              ({subCounts.overdueCount})
            </span>
          </button>
        )}
      </div>

      {/* Dynamic Filter Results Summary Bar */}
      {(filterType !== 'ALL' || (isTxStatusFilterVisible && txStatusFilter !== 'ALL') || (activeSyncMode === 'ONLINE' && sourceFilter !== 'ALL') || timingFilter !== 'ALL' || (isSettlementFilterVisible && debtSettlementFilter !== 'ALL') || isOverdueOnly || selectedCurrencyFilter !== 'ALL' || searchQuery.trim()) && (
        <div className="p-3 rounded-2xl bg-slate-100/80 dark:bg-[#161B26] border border-slate-200 dark:border-zinc-800/80 flex items-center justify-between text-xs animate-in fade-in flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Filter className="w-3.5 h-3.5 text-emerald-500" />
            <span className="text-slate-600 dark:text-zinc-400 font-medium">
              {isArabic ? `نتائج الفلترة (${filteredTransactions.length}):` : `Filtered results (${filteredTransactions.length}):`}
            </span>
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-[11px] text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300 font-semibold underline underline-offset-2 ml-1 cursor-pointer"
            >
              {isArabic ? 'إلغاء الفلترة' : 'Reset filters'}
            </button>
          </div>
          <div className="flex items-center gap-2 font-mono">
            <span className="text-slate-500 dark:text-zinc-400 text-[11px]">{isArabic ? 'الصافي المحدد:' : 'Selected Net:'}</span>
            <span className={`font-bold ${filteredNetBalance >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
              {formatCurrencyValue(filteredNetBalance, selectedCurrencyFilter !== 'ALL' ? (selectedCurrencyFilter as CurrencyCode) : currencyCode, isArabic)}
            </span>
          </div>
        </div>
      )}

      {/* TRANSACTION FEED LIST */}
      <div className="space-y-4">
        {isLoading &&
        transactions.length === 0 &&
        Object.keys(groupedTransactions).length === 0 &&
        !searchQuery.trim() &&
        filterType === 'ALL' &&
        (!isTxStatusFilterVisible || txStatusFilter === 'ALL') &&
        (activeSyncMode !== 'ONLINE' || sourceFilter === 'ALL') &&
        timingFilter === 'ALL' &&
        (!isSettlementFilterVisible || debtSettlementFilter === 'ALL') &&
        !isOverdueOnly &&
        selectedCurrencyFilter === 'ALL' ? (
          <FeedViewSkeleton count={4} />
        ) : Object.keys(groupedTransactions).length === 0 ? (
          <div className="py-12 px-4 text-center rounded-2xl bg-white/60 dark:bg-[#121721]/40 border border-slate-200/90 dark:border-zinc-800/80 shadow-xs">
            <Calendar className="w-8 h-8 text-slate-400 dark:text-zinc-600 mx-auto mb-2 stroke-[1.5]" />
            <h3 className="text-sm font-semibold text-slate-800 dark:text-zinc-200">{t.noTransactions}</h3>
            <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-xs mx-auto">{t.noTransactionsSub}</p>
          </div>
        ) : (
          Object.entries(groupedTransactions).map(([dateLabel, items]) => (
            <div key={dateLabel} className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-500">
                  {dateLabel}
                </span>
                <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                <span className="text-[10px] text-slate-500 dark:text-zinc-500 font-mono">
                  {items.length} {t.transactionsCount}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3 items-start">
                {items.map((tx) => {
                  const isExpanded = expandedTxId === tx.id;
                  const cfKind = getTransactionCashflowKind(tx);
                  const isIncome = cfKind === 'INCOME';
                  const isActualExpense = cfKind === 'EXPENSE';
                  const isActualIncome = cfKind === 'INCOME';
                  const isLentDebt = !isActualExpense && !isActualIncome && (tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0);
                  const isGreenItem = isActualIncome || isLentDebt;
                  const isPlusSign = isActualIncome || (!isActualExpense && !isLentDebt);

                  const formattedDate = formatLocalDate(
                    tx.date,
                    isArabic,
                    {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    }
                  );
                  const formattedTime = new Date(tx.date).toLocaleTimeString(
                    isArabic ? 'ar-SA' : 'en-US',
                    {
                      hour: '2-digit',
                      minute: '2-digit',
                    }
                  );

                  return (
                    <div
                      key={tx.id}
                      id={`tx-${tx.id}`}
                      data-canonical-id={tx.originalTxId || tx.id}
                      onClick={() => toggleExpandTx(tx.id)}
                      className={`group relative bg-white dark:bg-[#121721]/80 hover:bg-slate-50/80 dark:hover:bg-[#121721] border rounded-2xl transition-all shadow-xs cursor-pointer overflow-hidden ${
                        pulsingTxId === tx.id
                          ? 'border-emerald-500 ring-2 ring-emerald-500/30'
                          : isExpanded
                          ? 'border-slate-300 dark:border-zinc-700 ring-1 ring-slate-200 dark:ring-zinc-700/30'
                          : isTxPending(tx)
                          ? 'border-amber-400/70 dark:border-amber-500/40 hover:border-amber-500 dark:hover:border-amber-400/60'
                          : 'border-slate-200/90 dark:border-zinc-800/80 hover:border-slate-300 dark:hover:border-zinc-700/80'
                      }`}
                    >
                      {/* Main Card Header */}
                      <div className="p-3.5 space-y-2">
                        {/* Top Row: User Avatar, Name & Direction on start, Amount & Expand on end */}
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            {(() => {
                              const resolvedAvatar = resolveTransactionAvatar(
                                tx,
                                contacts,
                                currentUsername,
                                (u) => storageService.getUserProfile(u)
                              );
                              if (resolvedAvatar.isGenericCashflow) {
                                return (
                                  <div
                                    className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 border ${
                                      isIncome
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-600 dark:bg-emerald-500/10 dark:border-emerald-500/20 dark:text-emerald-400'
                                        : 'bg-rose-50 border-rose-200 text-rose-600 dark:bg-rose-500/10 dark:border-rose-500/20 dark:text-rose-400'
                                    }`}
                                  >
                                    {isIncome ? (
                                      <Coins className="w-4 h-4 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
                                    ) : (
                                      <Receipt className="w-4 h-4 text-rose-600 dark:text-rose-400 stroke-[2.2]" />
                                    )}
                                  </div>
                                );
                              }
                              const effColor = resolvedAvatar.avatarColor;
                              return (
                                <div
                                  className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 border border-slate-200/50 dark:border-slate-700/60 overflow-hidden ${getAvatarBgClass(
                                    effColor,
                                    DEFAULT_AVATAR_COLOR
                                  )} ${effColor && effColor.includes('text-') ? '' : 'text-white'}`}
                                >
                                  {resolvedAvatar.avatarImage ? (
                                    <img
                                      src={resolvedAvatar.avatarImage}
                                      alt={getTransactionCounterpartyDisplayName(tx, isArabic)}
                                      loading="lazy"
                                      decoding="async"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    resolvedAvatar.initial
                                  )}
                                </div>
                              );
                            })()}

                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-1.5 min-w-0 flex-wrap">
                                <span className="text-sm font-bold text-slate-900 dark:text-zinc-100 break-words">
                                  <bdi>{getTransactionCounterpartyDisplayName(tx, isArabic)}</bdi>
                                </span>
                                {tx.isFormerFriendTx && !tx.isDeletedPeerSnapshot && (
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-zinc-400">
                                    ({isArabic ? 'صديق سابق' : 'Former Friend'})
                                  </span>
                                )}
                              </div>

                              {!isExpanded && (() => {
                                const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
                                if (!noteInfo.hasNote) return null;
                                return (
                                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 italic line-clamp-1 mt-0.5">
                                    <bdi>"{translateServerMessage(noteInfo.displayNote, lang)}"</bdi>
                                  </p>
                                );
                              })()}
                            </div>
                          </div>

                          {/* Right: Amount Badge & Expand Chevron */}
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {(() => {
                              const isUndatedCf = isUndatedConfirmedCashflow(tx);
                              const isSettledTx = isTransactionSettled(tx);
                              const isDebtOrDatedSettled = isSettledTx && !isUndatedCf;
                              const isPartiallyRepaid =
                                !isSettledTx &&
                                !isUndatedCf &&
                                !isCancelledOrRejectedTransaction(tx) &&
                                tx.status !== 'PENDING_APPROVAL' &&
                                tx.status !== 'PENDING' &&
                                tx.remainingAmount !== undefined &&
                                tx.remainingAmount < (tx.originalAmount ?? Math.abs(tx.signedAmount));
                              const isStruckThrough = isDebtOrDatedSettled || isPartiallyRepaid;

                              return (
                                <div className="flex flex-col items-center flex-shrink-0 text-center">
                                  <div
                                    className={`px-2.5 py-1 rounded-xl font-mono text-xs font-bold flex items-center gap-1 border shadow-xs tabular-nums ${
                                      isCancelledOrRejectedTransaction(tx)
                                        ? 'bg-slate-100 text-slate-400 border-slate-200 line-through decoration-[1px] decoration-current/35 dark:bg-slate-800 dark:text-slate-500'
                                        : isGreenItem
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                                        : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                                    }`}
                                  >
                                    {isDebtOrDatedSettled ? (
                                      <CheckCircle2
                                        className={`w-3.5 h-3.5 stroke-[2.2] ${
                                          isGreenItem
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : 'text-rose-600 dark:text-rose-400'
                                        }`}
                                      />
                                    ) : isPlusSign ? (
                                      <ArrowDownLeft
                                        className={`w-3.5 h-3.5 stroke-[2.2] ${
                                          isGreenItem
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : 'text-rose-600 dark:text-rose-400'
                                        }`}
                                      />
                                    ) : (
                                      <ArrowUpRight
                                        className={`w-3.5 h-3.5 stroke-[2.2] ${
                                          isGreenItem
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : 'text-rose-600 dark:text-rose-400'
                                        }`}
                                      />
                                    )}
                                    <span className={isStruckThrough ? 'line-through decoration-[1px] decoration-current/35' : ''}>
                                      {hideBalances
                                        ? '••••'
                                        : `${isPlusSign ? '+' : '-'}${formatTransactionInCurrency(tx, currencyCode, isArabic)}`}
                                    </span>
                                  </div>
                                  {tx.originalCurrency && tx.originalCurrency !== currencyCode && (
                                    <span className="text-[9px] text-slate-500 dark:text-zinc-400 font-mono mt-0.5 whitespace-nowrap tabular-nums text-center">
                                      {isArabic ? 'الأصل: ' : 'Orig: '}
                                      {formatRawInCurrency(tx.originalAmount || Math.abs(tx.signedAmount), tx.originalCurrency, isArabic)}
                                    </span>
                                  )}
                                  {isPartiallyRepaid && (
                                    <span
                                      className={`text-[9px] font-mono font-bold mt-0.5 whitespace-nowrap tabular-nums text-center ${
                                        isGreenItem
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      {hideBalances
                                        ? '••••'
                                        : `${isArabic ? 'المتبقي: ' : 'Rem: '}${formatRawInCurrency(
                                            tx.remainingAmount,
                                            tx.originalCurrency || currencyCode,
                                            isArabic
                                          )}`}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}

                            <div
                              className="p-1 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-lg transition-colors flex items-center justify-center"
                              title={isExpanded ? (isArabic ? 'طي التفاصيل' : 'Collapse details') : (isArabic ? 'عرض التفاصيل كاملة' : 'View full details')}
                            >
                              {isExpanded ? (
                                <ChevronUp className="w-4 h-4 text-slate-600 dark:text-zinc-300 stroke-[2.2]" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-slate-400 dark:text-zinc-500 stroke-[2]" />
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Badges Row - Clean, spaced, wrap naturally */}
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-400 flex-wrap pt-0.5">
                          {/* Comprehensive Transaction Type Badge (Direct vs Request, Dated vs Undated) */}
                          {(() => {
                            const isDirectCashflow = !!tx.isDirectCashflow;
                            const isDirectDebt = !!tx.isDirectDebt;
                            const isRequestCashflow = !!tx.isRequestCashflow;
                            const hasTargetUser = Boolean(tx.targetUsername && tx.targetUsername.trim().length > 0);
                            const isFriend = !isDirectCashflow && !isDirectDebt && (hasTargetUser || isRequestCashflow || Boolean(tx.isFormerFriendTx) || Boolean(tx.isDeletedPeerSnapshot) || (tx.contactName && tx.contactName.startsWith('@')));

                            const isIncome = isActualIncome;
                            const isExpense = isActualExpense;
                            const hasTerm = hasDueDate(tx);

                            let badgeText = '';
                            let badgeColor = '';

                            if (isExpense) {
                              badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
                              if (isFriend) {
                                badgeText = isArabic
                                  ? (hasTerm ? 'طلب سداد المصروف بأجل ⏳' : 'طلب سداد المصروف من دون أجل')
                                  : (hasTerm ? 'Expense Payment Request (Dated) ⏳' : 'Expense Payment Request (Undated)');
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
                                  : (hasTerm ? 'Income Receipt Request (Dated) ⏳' : 'Income Receipt Request (Undated)');
                              } else {
                                badgeText = isArabic
                                  ? (hasTerm ? 'عائد مباشر بأجل ⏳' : 'عائد مباشر من دون أجل')
                                  : (hasTerm ? 'Direct Income (Dated) ⏳' : 'Direct Income (Undated)');
                              }
                            } else if (isLentDebt) {
                              // دين لك (أنت أقرضت) - أخضر
                              badgeColor = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                              if (isFriend) {
                                badgeText = isArabic
                                  ? (hasTerm ? 'طلب دين لك بأجل ⏳' : 'طلب دين لك من دون أجل')
                                  : (hasTerm ? 'Debt Request Owed to You (Dated) ⏳' : 'Debt Request Owed to You (Undated)');
                              } else {
                                badgeText = isArabic
                                  ? (hasTerm ? 'دين مباشر لك بأجل ⏳' : 'دين مباشر لك من دون أجل')
                                  : (hasTerm ? 'Direct Debt Owed to You (Dated) ⏳' : 'Direct Debt Owed to You (Undated)');
                              }
                            } else {
                              // دين عليك (أنت استدنت) - أحمر
                              badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
                              if (isFriend) {
                                badgeText = isArabic
                                  ? (hasTerm ? 'طلب دين عليك بأجل ⏳' : 'طلب دين عليك من دون أجل')
                                  : (hasTerm ? 'Debt Request You Owe (Dated) ⏳' : 'Debt Request You Owe (Undated)');
                              } else {
                                badgeText = isArabic
                                  ? (hasTerm ? 'دين مباشر عليك بأجل ⏳' : 'دين مباشر عليك من دون أجل')
                                  : (hasTerm ? 'Direct Debt You Owe (Dated) ⏳' : 'Direct Debt You Owe (Undated)');
                              }
                            }

                            return (
                              <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border shadow-2xs ${badgeColor}`}>
                                {hasTerm && <Clock className="w-2.5 h-2.5" />}
                                <span>{badgeText}</span>
                              </span>
                            );
                          })()}

                          {/* Category tag */}
                          {(tx.reasons && tx.reasons.length > 0 ? tx.reasons : [tx.category]).map((tag, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium border border-slate-200 dark:border-slate-700"
                            >
                              <Tag className="w-2.5 h-2.5 text-slate-500 dark:text-slate-400" />
                              <span>{translateCategory(tag, lang)}</span>
                            </span>
                          ))}

                          {/* Multi-Currency Settlement Rate Option */}
                          {tx.settlementRateType && (
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${
                                tx.settlementRateType === 'FIXED_AT_CREATION'
                                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
                                  : 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20'
                              }`}
                              title={
                                tx.settlementRateType === 'FIXED_AT_CREATION'
                                  ? (isArabic ? 'اتفاق السداد: مثبت بسعر تاريخ الإنشاء' : 'Settlement Agreement: Fixed at creation date rate')
                                  : (isArabic ? 'اتفاق السداد: سعر الصرف وقت السداد الفعلي' : 'Settlement Agreement: Exchange rate at actual payment time')
                              }
                            >
                              <span>{tx.settlementRateType === 'FIXED_AT_CREATION' ? '🔒' : '📈'}</span>
                              <span>
                                {tx.settlementRateType === 'FIXED_AT_CREATION'
                                  ? (isArabic ? 'سعر مثبت' : 'Fixed Rate')
                                  : (isArabic ? 'سعر عائم' : 'Floating Rate')}
                              </span>
                            </span>
                          )}

                          {/* Online Status Badges */}
                          {tx.mode === 'ONLINE' && (
                            <>
                              {tx.status === 'PENDING_APPROVAL' && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-md">
                                  <Hourglass className="w-2.5 h-2.5 animate-hourglass-flip" />
                                  <span>{isArabic ? 'بانتظار التأكيد' : 'Awaiting Confirmation'}</span>
                                </span>
                              )}
                              {tx.isDeletedPeerSnapshot && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700 dark:text-zinc-300 bg-slate-500/15 border border-slate-400/30 px-2 py-0.5 rounded-md">
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>{isArabic ? '«حساب محذوف» • موثق مقفل' : '«Deleted Account» • Verified & Locked'}</span>
                                </span>
                              )}
                              {tx.isFormerFriendTx && !tx.isDeletedPeerSnapshot && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700 dark:text-zinc-300 bg-slate-500/15 border border-slate-400/30 px-2 py-0.5 rounded-md">
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>{isArabic ? 'صديق سابق • سجل مقفل' : 'Former Friend • Locked Record'}</span>
                                </span>
                              )}
                            </>
                          )}

                          {/* Settled Badge */}
                          {isTransactionSettled(tx) && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              <span>{isArabic ? 'مسدد بالكامل ✓' : 'Settled in full ✓'}</span>
                            </span>
                          )}

                          {(tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy)) && (() => {
                            const myClean = (currentUsername || '').replace(/^@+/, '').toLowerCase();
                            const rejectedClean = (tx.rejectedBy || '').replace(/^@+/, '').toLowerCase();
                            const canceledClean = (tx.canceledBy || '').replace(/^@+/, '').toLowerCase();
                            const senderClean = (tx.senderUsername || '').replace(/^@+/, '').toLowerCase();
                            const isCancellation = Boolean(
                              canceledClean ||
                              tx.status === 'CANCELLED' ||
                              (tx.rejectionReason && (tx.rejectionReason.includes('ملغاة') || tx.rejectionReason.toLowerCase().includes('cancel')))
                            );
                            const wasCancelledByMe = isCancellation && (canceledClean === myClean || (!canceledClean && senderClean === myClean));
                            const wasRejectedByMe = !isCancellation && Boolean(rejectedClean) && rejectedClean === myClean;

                            if (!wasCancelledByMe && !wasRejectedByMe) {
                              return null;
                            }

                            const badgeText = wasCancelledByMe
                              ? (isArabic ? 'ملغاة من قِبلك' : 'Cancelled by you')
                              : (isArabic ? 'مرفوضة من قِبلك' : 'Rejected by you');

                            return (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-md">
                                <XCircle className="w-2.5 h-2.5" />
                                <span>{badgeText}</span>
                              </span>
                            );
                          })()}

                          {/* Extension Badge if Present */}
                          {tx.dueDate && !isTransactionSettled(tx) && tx.status !== 'REJECTED' && tx.status !== 'CANCELLED' && !tx.canceledBy && (() => {
                            const hasExtension = tx.extensionHistory && tx.extensionHistory.some((h) => h.status !== 'REJECTED');
                            if (!hasExtension) return null;
                            return (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                <Calendar className="w-2.5 h-2.5" />
                                <span>{isArabic ? `مُمَدَّد` : `Extended`}</span>
                              </span>
                            );
                          })()}
                        </div>

                        {/* Interactive Countdown & Urgency Strip (Stopped completely for Cancelled / Rejected — date only) */}
                        {tx.dueDate && !isTransactionSettled(tx) && (() => {
                          const dateFormatted = new Date(tx.dueDate).toLocaleDateString(
                            isArabic ? 'ar-SA' : 'en-US',
                            { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                          );
                          if (isCancelledOrRejectedTransaction(tx)) {
                            return (
                              <div className="mt-1.5 px-3 py-1.5 rounded-xl border bg-slate-100/80 dark:bg-zinc-900/60 border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 flex items-center justify-between text-xs font-medium">
                                <span className="flex items-center gap-1.5">
                                  <Calendar className="w-3.5 h-3.5 flex-shrink-0 text-slate-400" />
                                  <span className="text-[10px] font-mono">{dateFormatted}</span>
                                </span>
                              </div>
                            );
                          }
                          const dueInfo = getRemainingTimeText(tx.dueDate, isArabic);
                          return (
                            <div className={`mt-1.5 px-3 py-1.5 rounded-xl border flex items-center justify-between text-xs font-semibold ${
                              dueInfo.isOverdue
                                ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-400 animate-pulse ring-1 ring-rose-500/20'
                                : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                            }`}>
                              <span className="flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 flex-shrink-0" />
                                <span>{dueInfo.text}</span>
                              </span>
                              <span className="text-[10px] font-mono">{dateFormatted}</span>
                            </div>
                          );
                        })()}

                      </div>


                      {/* PENDING DEBT EXTENSION / SHORTENING ACTION BANNER */}
                      {!tx.isDirectCashflow && !isTransactionImmutableHistoryRecord(tx) && !isCancelledOrRejectedTransaction(tx) && tx.pendingExtension?.status === 'PENDING' && !isTransactionSettled(tx) && (() => {
                        const isCreditor = tx.isRequestCashflow
                          ? (getTransactionCashflowKind(tx) === 'INCOME' || tx.signedAmount > 0)
                          : tx.signedAmount < 0; // they owe you -> YOU are the creditor
                        const cleanMyUserExt = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const cleanExtRequester = (tx.pendingExtension.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
                        const isExtRequester =
                          Boolean(cleanMyUserExt && cleanExtRequester && cleanMyUserExt === cleanExtRequester) ||
                          (!cleanExtRequester && !isCreditor);
                        const pendIsShortening = Boolean(
                          tx.pendingExtension.isShortening ||
                          (() => {
                            const curMs = tx.dueDate ? new Date(tx.dueDate).getTime() : NaN;
                            const pendMs = tx.pendingExtension?.newDueDate ? new Date(tx.pendingExtension.newDueDate).getTime() : NaN;
                            return !isNaN(curMs) && !isNaN(pendMs) && pendMs < curMs;
                          })()
                        );
                        const requestedDateFormatted = new Date(tx.pendingExtension.newDueDate).toLocaleDateString(
                          isArabic ? 'ar-SA' : 'en-US',
                          { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                        );

                        const extInFlight = isTxInFlight(tx);
                        const extInFlightAct = getTxInFlightAction(tx);

                        if (!isExtRequester) {
                          const isAcceptExtSpin = extInFlight && extInFlightAct === 'ACCEPT_EXT';
                          const isRejectExtSpin = extInFlight && extInFlightAct === 'REJECT_EXT';
                          return (
                            <div className="mx-3.5 mb-3 p-3 rounded-xl bg-violet-500/10 border border-violet-500/30 flex flex-col gap-2.5 animate-in fade-in duration-150">
                              <div className="flex items-start gap-2 text-xs text-violet-800 dark:text-violet-200 font-semibold min-w-0">
                                <BellRing className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0 mt-0.5" />
                                <div className="space-y-0.5 min-w-0">
                                  <p className="font-bold">
                                    {pendIsShortening
                                      ? (isArabic ? 'طلب منك تقصير مهلة المعاملة' : 'Requested Deadline Shortening')
                                      : (isArabic ? 'طلب منك تمديد مهلة الدين' : 'Requested Debt Deadline Extension')}
                                  </p>
                                  <p className="text-[11px] text-violet-700 dark:text-violet-300 break-words">
                                    {isArabic
                                      ? `${pendIsShortening ? 'إلى' : 'حتى'} ${requestedDateFormatted}${tx.pendingExtension.reason ? ` ("${tx.pendingExtension.reason}")` : ''}`
                                      : `${pendIsShortening ? 'To' : 'Until'} ${requestedDateFormatted}${tx.pendingExtension.reason ? ` ("${tx.pendingExtension.reason}")` : ''}`}
                                  </p>
                                </div>
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  disabled={extInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!extInFlight) onAcceptExtension?.(tx.id);
                                  }}
                                  className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1 shadow-xs transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  {isAcceptExtSpin ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                                      <span>{isArabic ? 'جاري التحقق والقبول...' : 'Accepting...'}</span>
                                    </>
                                  ) : (
                                    <>
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>{isArabic ? 'قبول' : 'Accept'}</span>
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={extInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!extInFlight) onRejectExtension?.(tx.id);
                                  }}
                                  className="py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-bold text-xs flex items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  {isRejectExtSpin ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                                      <span>{isArabic ? 'جاري التحقق والرفض...' : 'Rejecting...'}</span>
                                    </>
                                  ) : (
                                    <>
                                      <XCircle className="w-3.5 h-3.5" />
                                      <span>{isArabic ? 'رفض' : 'Reject'}</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          );
                        }

                        const isCancelExtSpin = extInFlight && extInFlightAct === 'CANCEL_EXT';
                        return (
                          <div className="mx-3.5 mb-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-2 animate-in fade-in duration-150">
                            <div className="flex items-center gap-2 min-w-0">
                              <Hourglass className="w-3.5 h-3.5 text-amber-500 animate-hourglass-flip flex-shrink-0" />
                              <span className="text-xs text-amber-800 dark:text-amber-200 font-semibold break-words">
                                {pendIsShortening
                                  ? (isArabic
                                      ? `طلب تقصير مهلة المعاملة (بانتظار الموافقة) إلى ${requestedDateFormatted}`
                                      : `Deadline Shortening Request (Awaiting Approval) to ${requestedDateFormatted}`)
                                  : (isArabic
                                      ? `طلب تمديد مهلة الدين (بانتظار الموافقة) حتى ${requestedDateFormatted}`
                                      : `Debt Extension Request (Awaiting Approval) until ${requestedDateFormatted}`)}
                              </span>
                            </div>
                            {onCancelExtension && (
                              <button
                                type="button"
                                disabled={extInFlight}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!extInFlight) onCancelExtension(tx.id);
                                }}
                                className="w-full py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-bold text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                {isCancelExtSpin ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                                    <span>{isArabic ? 'جاري السحب والإلغاء...' : 'Withdrawing...'}</span>
                                  </>
                                ) : (
                                  <>
                                    <Undo2 className="w-3.5 h-3.5" />
                                    <span>
                                      {pendIsShortening
                                        ? (isArabic ? 'سحب وإلغاء طلب التقصير' : 'Withdraw & Cancel Shortening Request')
                                        : (isArabic ? 'سحب وإلغاء طلب التمديد' : 'Withdraw & Cancel Extension Request')}
                                    </span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        );
                      })()}

                      {/* PENDING DEBT AMOUNT MODIFICATION ACTION BANNER */}
                      {!tx.isDirectCashflow && !isTransactionImmutableHistoryRecord(tx) && !isCancelledOrRejectedTransaction(tx) && tx.pendingAmountModification?.status === 'PENDING' && !isTransactionSettled(tx) && (() => {
                        const pm = tx.pendingAmountModification!;
                        const cleanMyUser = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const cleanRequester = (pm.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
                        const isRequester = Boolean(cleanMyUser && cleanRequester && cleanMyUser === cleanRequester);
                        const isIncrease = pm.deltaAmount > 0;
                        const isDatedMod = hasDueDate(tx);
                        const rounds = getNegotiationCountInLast24Hours(tx);
                        const canNegotiate = rounds < 3;

                        const modInFlight = isTxInFlight(tx);
                        const modInFlightAct = getTxInFlightAction(tx);

                        if (isRequester) {
                          const isCancelModSpin = modInFlight && modInFlightAct === 'CANCEL_MOD';
                          return (
                            <div className="mx-3.5 mb-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-2 animate-in fade-in duration-150">
                              <div className="flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-200 font-semibold min-w-0">
                                <Hourglass className="w-3.5 h-3.5 text-amber-500 animate-hourglass-flip flex-shrink-0" />
                                <span className="break-words">
                                  {isArabic
                                    ? `${isIncrease ? 'طلب زيادة مبلغ الدين' : 'طلب تخفيض مبلغ الدين'} (${pm.previousAmount} ← ${pm.newAmount} ${pm.currency}) بانتظار موافقة الطرف الآخر`
                                    : `${isIncrease ? 'Debt increase request' : 'Debt reduction request'} (${pm.previousAmount} -> ${pm.newAmount} ${pm.currency}) awaiting counterparty approval`}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={modInFlight}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!modInFlight) onRespondDebtModification?.(tx, 'CANCEL');
                                }}
                                className="w-full py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-bold text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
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
                            </div>
                          );
                        }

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

                        const modHeading = (() => {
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
                        })();

                        return (
                          <div className="mx-3.5 mb-3 p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 flex flex-col gap-2.5 animate-in fade-in duration-150">
                            <div className="flex items-start gap-2 text-xs text-blue-800 dark:text-blue-200 font-semibold min-w-0">
                              <BellRing className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0 mt-0.5" />
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <p className="font-bold">{modHeading}</p>
                                  <span className="px-2 py-0.5 rounded-lg font-mono text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30">
                                    {pm.previousAmount} {pm.currency} {isArabic ? '←' : '→'} {pm.newAmount} {pm.currency} ({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})
                                  </span>
                                </div>
                                {pm.reason && (
                                  <p className="text-[11px] font-normal text-slate-600 dark:text-zinc-400">
                                    {isArabic ? `السبب/الملاحظة: "${translateServerMessage(pm.reason, lang)}"` : `Reason/Note: "${translateServerMessage(pm.reason, lang)}"`}
                                  </p>
                                )}
                              </div>
                            </div>
                            {isInsufficientWalletForAccept && (
                              <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5">
                                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                                <span>
                                  {acceptWalletCheck.isCreditorIncrease
                                    ? isArabic
                                      ? `لا يوجد رصيد كافي في المحفظة لقبول هذه الزيادة أكبر مبلغ مسموح به: ${maxAllowedFormatted}`
                                      : `Insufficient wallet balance to accept this increase. Maximum allowed amount: ${maxAllowedFormatted}`
                                    : isArabic
                                    ? `لا يوجد رصيد كافي في المحفظة لقبول هذا التخفيض (المطلوب: ${requiredFormatted} | المتاح: ${availableFormatted})`
                                    : `Insufficient wallet balance to accept this reduction (Required: ${requiredFormatted} | Available: ${availableFormatted})`}
                                </span>
                              </div>
                            )}
                            {(() => {
                              const isAcceptModSpin = modInFlight && modInFlightAct === 'ACCEPT_MOD';
                              const isRejectModSpin = modInFlight && modInFlightAct === 'REJECT_MOD';
                              return (
                                <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                                  <button
                                    type="button"
                                    disabled={isInsufficientWalletForAccept || modInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!isInsufficientWalletForAccept && !modInFlight) onRespondDebtModification?.(tx, 'ACCEPT');
                                    }}
                                    className={`py-2 px-1.5 sm:px-3 rounded-xl text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-xs transition-all whitespace-nowrap ${
                                      isInsufficientWalletForAccept || modInFlight
                                        ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                                        : 'bg-emerald-600 hover:bg-emerald-500 cursor-pointer active:scale-95'
                                    }`}
                                  >
                                    {isAcceptModSpin ? (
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
                                    disabled={modInFlight || !canNegotiate}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!modInFlight && canNegotiate) onOpenNegotiateModal?.(tx);
                                    }}
                                    title={
                                      canNegotiate
                                        ? (isArabic ? 'اقتراح تعديل المبلغ' : 'Negotiate amount')
                                        : getUnifiedLimitReachedMessage(isArabic)
                                    }
                                    className={`py-2 px-1.5 sm:px-3 rounded-xl font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border transition-all whitespace-nowrap ${
                                      !modInFlight && canNegotiate
                                        ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30 cursor-pointer'
                                        : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                                    }`}
                                  >
                                    <Scale className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>{isArabic ? 'مفاوضة' : 'Negotiate'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={modInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!modInFlight) onRespondDebtModification?.(tx, 'REJECT');
                                    }}
                                    className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    {isRejectModSpin ? (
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
                      })()}

                      {/* INLINE PENDING APPROVAL ACTION BAR (Incoming: Accept/Negotiate/Reject | Outgoing: Edit/Cancel) */}
                      {!tx.isDirectCashflow && !isTransactionImmutableHistoryRecord(tx) && !isCancelledOrRejectedTransaction(tx) && (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') && isRequestOrBilateralTransaction(tx) && (() => {
                        const myCleanPend = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const isMirrorPend = Boolean(tx.id?.startsWith('tx_mirror_'));
                        const senderCleanPend = (tx.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const targetCleanPend = (tx.targetUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const isExplicitSenderPend =
                          !isMirrorPend &&
                          Boolean(
                            myCleanPend &&
                              ((senderCleanPend && senderCleanPend === myCleanPend) ||
                                (!senderCleanPend && (!targetCleanPend || targetCleanPend !== myCleanPend)))
                          );
                        const isIncomingPend = isExplicitSenderPend
                          ? false
                          : Boolean(
                              isMirrorPend ||
                                (myCleanPend && targetCleanPend === myCleanPend) ||
                                (senderCleanPend && senderCleanPend !== myCleanPend) ||
                                (!senderCleanPend && tx.note && tx.note.includes('[من @'))
                            );
                        const isSettlementClaimPend = Boolean(
                          isSettlementTransaction(tx) ||
                            (tx.category === 'Loan & Repayment' && tx.note && /سداد|تصفية|settle|repay/i.test(tx.note)) ||
                            (tx.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب|repayment confirmation|settle|repay/i.test(tx.note))
                        );

                        if (isIncomingPend) {
                          const rounds = getNegotiationCountInLast24Hours(tx);
                          const canNegotiate = !isSettlementClaimPend && !tx.isRequestCashflow && rounds < 3;
                          const txInFlight = isTxInFlight(tx);

                          return (
                            <div className="mx-3.5 mb-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-2.5 animate-in fade-in duration-150">
                              <div className="flex items-center justify-between gap-2 text-xs font-bold text-amber-800 dark:text-amber-200">
                                <span className="flex items-center gap-1.5">
                                  <BellRing className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0" />
                                  <span>
                                    {isSettlementClaimPend
                                      ? ((tx.flowType === 'YOU_PAID_THEM' || (tx.signedAmount ?? 0) < 0)
                                          ? (isArabic ? 'طلب منك الموافقة على سداد الدين' : 'Requested Debt Payment Approval')
                                          : (isArabic ? 'طلب منك سداد الدين' : 'Requested Debt Repayment'))
                                      : (isArabic ? 'بانتظار موافقتك على هذه المعاملة' : 'Awaiting your approval')}
                                  </span>
                                </span>
                              </div>
                              {isSettlementClaimPend || tx.isRequestCashflow ? (
                                <div className="grid grid-cols-2 gap-2">
                                  <button
                                    type="button"
                                    disabled={txInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!txInFlight) onVerifyTransaction?.(tx, 'CONFIRM');
                                    }}
                                    className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>{isArabic ? 'قبول' : 'Accept'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={txInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!txInFlight) onVerifyTransaction?.(tx, 'REJECT');
                                    }}
                                    className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>{isArabic ? 'رفض' : 'Reject'}</span>
                                  </button>
                                </div>
                              ) : (
                                <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                                  <button
                                    type="button"
                                    disabled={txInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!txInFlight) onVerifyTransaction?.(tx, 'CONFIRM');
                                    }}
                                    className="py-2 px-1.5 sm:px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-xs transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>{isArabic ? 'قبول' : 'Accept'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={txInFlight || !canNegotiate}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!txInFlight && canNegotiate) onOpenNegotiateModal?.(tx);
                                    }}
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
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!txInFlight) onVerifyTransaction?.(tx, 'REJECT');
                                    }}
                                    className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                                    <span>{isArabic ? 'رفض' : 'Reject'}</span>
                                  </button>
                                </div>
                              )}
                              {!isSettlementClaimPend && !tx.isRequestCashflow && !canNegotiate && (
                                <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                                  <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                                </div>
                              )}
                            </div>
                          );
                        }

                        const isPendingEditLimitReached = !isSettlementClaimPend && getPendingEditCountInLast24Hours(tx) >= 3;
                        const txInFlight = isTxInFlight(tx);
                        return (
                          <div className="mx-3.5 mb-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-2 animate-in fade-in duration-150">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200">
                              <Hourglass className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 animate-hourglass-flip flex-shrink-0" />
                              <span>{isArabic ? 'قيد انتظار موافقة الطرف الآخر' : 'Awaiting counterparty approval'}</span>
                            </div>
                            <div className={`grid gap-2 ${isSettlementClaimPend ? 'grid-cols-1' : 'grid-cols-2'}`}>
                              {!isSettlementClaimPend && (
                                <button
                                  type="button"
                                  disabled={txInFlight || isPendingEditLimitReached}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!txInFlight && !isPendingEditLimitReached) handleStartEditPending(tx);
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
                                onClick={(e) => {
                                  e.stopPropagation();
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
                          </div>
                        );
                      })()}

                      {/* INLINE EXPANDED DETAILS */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-200/90 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-[#0E1117] space-y-2.5 animate-in fade-in-50 duration-150">


                          {/* CANCELLED / REJECTED TRANSACTION DETAIL BOX */}
                          {(tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy)) && (
                            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 shadow-xs">
                              <div className="flex items-center gap-1.5 font-bold text-xs">
                                <XCircle className="w-4 h-4 text-rose-500 flex-shrink-0" />
                                <span>{getTransactionCancelOrRejectDisplay(tx, currentUsername, isArabic)}</span>
                              </div>
                            </div>
                          )}

                          {/* Recorded Note / Memo (Always displayed for both parties; shows "فارغة" / "Empty" when absent) */}
                          {(() => {
                            const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
                            return (
                              <div className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300 p-2.5 rounded-xl bg-white dark:bg-[#13161F]/70 border border-slate-200 dark:border-zinc-800/70 shadow-xs">
                                <FileText className="w-4 h-4 text-slate-500 dark:text-zinc-400 flex-shrink-0 mt-0.5" />
                                <div>
                                  <span className="text-slate-500 dark:text-zinc-400 text-[11px] block font-semibold">
                                    {isArabic ? 'الملاحظة المسجلة:' : 'Recorded Note:'}
                                  </span>
                                  <p className={`break-words mt-0.5 leading-relaxed ${noteInfo.hasNote ? 'text-slate-800 dark:text-zinc-200' : 'text-slate-400 dark:text-zinc-500 italic'}`}>
                                    {noteInfo.hasNote ? translateServerMessage(noteInfo.displayNote, lang) : noteInfo.displayNote}
                                  </p>
                                </div>
                              </div>
                            );
                          })()}


                          {/* Multi-Currency Settlement Agreement Detail (Point 6) */}
                          {tx.settlementRateType && (
                            <div className="flex items-center justify-between text-xs py-2 px-3 rounded-xl bg-white dark:bg-[#13161F]/70 border border-slate-200 dark:border-zinc-800/70 shadow-xs">
                              <span className="text-slate-500 dark:text-zinc-400 font-medium flex items-center gap-1.5">
                                <span>⚖️</span>
                                <span>{isArabic ? 'اتفاقية تصفية العملة عند السداد:' : 'Currency Settlement Agreement:'}</span>
                              </span>
                              <span className="font-bold text-slate-800 dark:text-zinc-200">
                                {tx.settlementRateType === 'FIXED_AT_CREATION'
                                  ? (isArabic ? '🔒 تثبيت المقابل بسعر اليوم (سعر ثابت)' : "🔒 Fix Equivalent at Today's Rate (Fixed)")
                                  : (isArabic ? '📈 سعر الصرف وقت السداد الفعلي (سعر عائم)' : '📈 Exchange Rate at Actual Payment Time (Floating)')}
                              </span>
                            </div>
                          )}

                          {/* Debt & Dated Transaction Due Date / Deadline Details */}
                          {(isDebtTx(tx) || hasDueDate(tx)) && !isTransactionSettled(tx) && tx.signedAmount !== 0 && (
                            <div className="space-y-2 pt-1 border-t border-slate-200/80 dark:border-zinc-800/60">
                              {tx.dueDate ? (() => {
                                const isStoppedTimer = tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy);
                                const dateFormatted = new Date(tx.dueDate).toLocaleDateString(
                                  isArabic ? 'ar-SA' : 'en-US',
                                  { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                                );
                                if (isStoppedTimer) {
                                  return (
                                    <div className="p-2.5 rounded-xl border bg-white dark:bg-[#13161F]/70 border-slate-200 dark:border-zinc-800/70 text-slate-600 dark:text-zinc-300 space-y-1.5 shadow-xs">
                                      <div className="flex items-center justify-between text-xs">
                                        <span className="font-medium flex items-center gap-1">
                                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                          <span>
                                            {isActualExpense
                                              ? (isArabic ? 'أجل استحقاق المصروف:' : 'Expense Due Date:')
                                              : isActualIncome
                                              ? (isArabic ? 'موعد استلام العائد:' : 'Income Expected Date:')
                                              : (isArabic ? 'أجل استحقاق الدين:' : 'Debt Due Date:')}
                                          </span>
                                        </span>
                                      </div>
                                      <div className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                                        {dateFormatted}
                                      </div>
                                    </div>
                                  );
                                }
                                const dueInfo = getRemainingTimeText(tx.dueDate, isArabic);
                                return (
                                  <div className={`p-2.5 rounded-xl border space-y-1.5 shadow-xs ${
                                    dueInfo.isOverdue
                                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                                      : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                                  }`}>
                                    <div className="flex items-center justify-between text-xs">
                                      <span className={`font-medium flex items-center gap-1 ${
                                        dueInfo.isOverdue
                                          ? 'text-rose-700 dark:text-rose-300'
                                          : 'text-amber-700 dark:text-amber-300'
                                      }`}>
                                        <Calendar className={`w-3.5 h-3.5 ${
                                          dueInfo.isOverdue
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : 'text-amber-700 dark:text-amber-300'
                                        }`} />
                                        <span>
                                          {isActualExpense
                                            ? (isArabic ? 'أجل استحقاق المصروف:' : 'Expense Due Date:')
                                            : isActualIncome
                                            ? (isArabic ? 'موعد استلام العائد:' : 'Income Expected Date:')
                                            : (isArabic ? 'أجل استحقاق الدين:' : 'Debt Due Date:')}
                                        </span>
                                      </span>
                                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${dueInfo.badgeColor}`}>
                                        {dueInfo.text}
                                      </span>
                                    </div>
                                    <div className={`text-[11px] font-mono ${
                                      dueInfo.isOverdue
                                        ? 'text-rose-700 dark:text-rose-300'
                                        : 'text-amber-700 dark:text-amber-300'
                                    }`}>
                                      {dateFormatted}
                                    </div>
                                  </div>
                                );
                              })() : (
                                <div className="flex items-center justify-between text-xs py-1.5 px-3 rounded-xl bg-white dark:bg-[#13161F]/70 border border-slate-200 dark:border-zinc-800/70 text-slate-500 dark:text-zinc-400">
                                  <span>{isArabic ? 'مهلة الدين:' : 'Debt Deadline:'}</span>
                                  <span className="font-medium text-slate-600 dark:text-zinc-400">
                                    {isArabic ? 'بدون مهلة محددة' : 'No set deadline'}
                                  </span>
                                </div>
                              )}

                            </div>
                          )}

                          {/* Unified Modifications, Extensions & Payments Log ("سجل التعديلات وتمديد المهلة والدفع") - visible before & after full settlement across Direct & Requests */}
                          {(() => {
                            const dedupedReps: any[] = [];
                            const rawReps = Array.isArray(tx.repaymentHistory) ? tx.repaymentHistory : [];
                            for (const rep of rawReps) {
                              if (!rep) continue;
                              const repAmt = Number(rep.amount || 0);
                              const repTime = new Date(rep.date || 0).getTime();
                              const isDup = dedupedReps.some((ex) => {
                                if (rep.repaymentId && ex.repaymentId && rep.repaymentId === ex.repaymentId) return true;
                                if (rep.settlementTxId && ex.settlementTxId && rep.settlementTxId === ex.settlementTxId) return true;
                                const exTime = new Date(ex.date || 0).getTime();
                                return (
                                  String(ex.type || '') === String(rep.type || '') &&
                                  Math.abs(Number(ex.amount || 0) - repAmt) < 0.001 &&
                                  String(ex.currency || '') === String(rep.currency || '') &&
                                  !isNaN(repTime) &&
                                  !isNaN(exTime) &&
                                  Math.abs(repTime - exTime) <= 30000
                                );
                              });
                              if (!isDup) dedupedReps.push(rep);
                            }
                            const dedupedMods =
                              reconcilePendingAmountModification({ amountModificationHistory: tx.amountModificationHistory }).amountModificationHistory || [];
                            const dedupedExts = mergeClientExtensionHistories(tx.extensionHistory) || [];

                            const repItems = dedupedReps.map((rep, rIdx) => ({
                              kind: 'REPAYMENT' as const,
                              ts: new Date(rep.date || 0).getTime() || 0,
                              order: rIdx,
                              rep,
                            }));
                            const modItems = dedupedMods.map((mod, mIdx) => ({
                              kind: 'MODIFICATION' as const,
                              ts: new Date(mod.modifiedAt || mod.requestedAt || 0).getTime() || 0,
                              order: mIdx,
                              mod,
                            }));
                            const extItems = dedupedExts.map((ext, eIdx) => ({
                              kind: 'EXTENSION' as const,
                              ts: new Date(ext.extendedAt || 0).getTime() || 0,
                              order: eIdx,
                              ext,
                            }));

                            const unifiedLogItems = [...repItems, ...modItems, ...extItems].sort((a, b) => {
                              if (a.ts !== b.ts) return a.ts - b.ts;
                              return a.order - b.order;
                            });

                            if (unifiedLogItems.length === 0) return null;

                            const isBilateralDatedCashflow = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              !tx.isDirectCashflow &&
                              (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
                            );
                            const isDirectTxForLog = Boolean(
                              tx.isDirectDebt ||
                              (tx.isDirectCashflow && !tx.isRequestCashflow) ||
                              ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !tx.isRequestCashflow && !isBilateralDatedCashflow) ||
                              (!tx.targetUsername && !tx.senderUsername) ||
                              tx.contactId?.startsWith('c-local-') ||
                              tx.contactId?.startsWith('c-online-local-')
                            );

                            const isUndatedDirectCashflow = Boolean(
                              isOnlineDirectTx(tx) &&
                              !tx.isRequestCashflow &&
                              !tx.isDirectDebt &&
                              (tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE' || Boolean(tx.isDirectCashflow)) &&
                              !hasDueDate(tx)
                            );

                            return (
                              <div className="p-3 rounded-xl bg-emerald-50/40 dark:bg-emerald-950/15 border border-emerald-200/70 dark:border-emerald-800/30 space-y-2">
                                <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                                  <div className="flex items-center gap-1.5">
                                    <Coins className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>
                                      {isUndatedDirectCashflow
                                        ? isArabic
                                          ? `سجل التعديلات(${unifiedLogItems.length})`
                                          : `Modifications Log (${unifiedLogItems.length})`
                                        : isArabic
                                        ? `سجل التعديلات وتمديد المهلة والدفع (${unifiedLogItems.length})`
                                        : `Modifications, Extensions & Payments Log (${unifiedLogItems.length})`}
                                    </span>
                                  </div>
                                </div>
                                <div className="space-y-1.5">
                                  {unifiedLogItems.map((item, uIdx) => {
                                    if (item.kind === 'REPAYMENT') {
                                      const rep = item.rep;
                                      const debtCurr = (rep.debtCurrency || tx.originalCurrency || currencyCode) as CurrencyCode;
                                      const displayPaidAmount = (rep.paidAmount !== undefined && rep.paidAmount > 0)
                                        ? rep.paidAmount
                                        : rep.amount;
                                      const displayPaidCurrency = (rep.paymentCurrency as CurrencyCode) || debtCurr;
                                      const hasCrossCurr = displayPaidCurrency !== debtCurr && rep.amount > 0;

                                      const cleanNote = (() => {
                                        if (!rep.note) return '';
                                        if (hasCrossCurr && /سداد دفعة جزئية|Partial payment/i.test(rep.note) && !rep.note.includes(displayPaidCurrency)) {
                                          return isArabic
                                            ? `سداد دفعة جزئية بقيمة ${formatRawInCurrency(displayPaidAmount, displayPaidCurrency, isArabic)} (يعادل ${formatRawInCurrency(rep.amount, debtCurr, isArabic)})`
                                            : `Partial payment of ${formatRawInCurrency(displayPaidAmount, displayPaidCurrency, false)} (equiv. ${formatRawInCurrency(rep.amount, debtCurr, false)})`;
                                        }
                                        const translatedNote = translateServerMessage(rep.note, lang) || rep.note;
                                        if (!isArabic) {
                                          return translatedNote
                                            .replace('Mutual offset & full settlement against opposing transactions', 'Mutual offset')
                                            .replace('Mutual offset & partial deduction against opposing transactions of', 'Partial mutual offset of');
                                        }
                                        return translatedNote
                                          .replace('مقاصة تبادلية وتسوية كامل المعاملة مقابل معاملات متضادة', 'مقاصة متضادة')
                                          .replace('مقاصة تبادلية وخصم جزئي مقابل معاملات متضادة بقيمة', 'خصم بمقاصة متضادة');
                                      })();

                                      return (
                                        <div
                                          key={`rep-${rep.repaymentId || uIdx}`}
                                          className="p-2 rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-emerald-200/50 dark:border-zinc-800 text-[10px] flex items-center justify-between gap-2"
                                        >
                                          <div className="flex flex-col gap-0.5 min-w-0">
                                            <span className="font-bold font-mono text-emerald-700 dark:text-emerald-400">
                                              {hideBalances
                                                ? '••••'
                                                : formatRawInCurrency(displayPaidAmount, displayPaidCurrency, isArabic)}
                                              {hasCrossCurr && !hideBalances && (
                                                <span className="text-slate-500 dark:text-zinc-400 font-normal mx-1">
                                                  ({isArabic ? 'يعادل ' : 'equiv. '}
                                                  {formatRawInCurrency(rep.amount, debtCurr, isArabic)})
                                                </span>
                                              )}
                                            </span>
                                            {cleanNote && (
                                              <span className="text-slate-600 dark:text-zinc-400 break-words">{cleanNote}</span>
                                            )}
                                          </div>
                                          <span className="font-mono text-[9px] text-slate-500 dark:text-zinc-400 flex items-center gap-1 flex-shrink-0" title={isArabic ? 'تاريخ ووقت هذه الدفعة بالتحديد' : 'Exact repayment date & time'}>
                                            <Clock className="w-3 h-3 text-slate-400" />
                                            <span>{rep.date ? formatLocalDateTime(rep.date, isArabic) : ''}</span>
                                          </span>
                                        </div>
                                      );
                                    }

                                    if (item.kind === 'EXTENSION') {
                                      const h = item.ext;
                                      const isCancelExt =
                                        h.status === 'CANCELLED' ||
                                        Boolean(h.reason && /ملغاة|ملغى|إلغاء|cancel/i.test(h.reason));
                                      const isRej =
                                        isCancelExt ||
                                        h.status === 'REJECTED' ||
                                        Boolean(h.reason?.includes('مرفوض'));
                                      const isDirectExt = h.status === 'DIRECT';
                                      const showExtStatus = !isDirectTxForLog && !isDirectExt;
                                      const cleanExtActor = String(h.extendedBy || '').replace(/^@+/, '');
                                      const statusWord = isCancelExt
                                        ? (isArabic ? 'ملغاة' : 'Cancelled')
                                        : isRej
                                        ? (isArabic ? 'مرفوضة' : 'Rejected')
                                        : (isArabic ? 'مقبولة' : 'Accepted');
                                      const extRowClasses = isRej
                                        ? 'p-2 rounded-lg bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-800/40 text-[10px] flex items-start justify-between gap-2'
                                        : 'p-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] flex items-start justify-between gap-2';
                                      const extBadgeClasses = isRej
                                        ? 'px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold'
                                        : 'px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 font-bold';
                                      const extTextClasses = isRej
                                        ? 'text-slate-800 dark:text-zinc-200'
                                        : 'text-amber-700 dark:text-amber-300';
                                      const extSubTextClasses = isRej
                                        ? 'text-slate-600 dark:text-zinc-400'
                                        : 'text-amber-700 dark:text-amber-300';
                                      const extTimeClasses = isRej
                                        ? 'text-slate-500 dark:text-zinc-400'
                                        : 'text-amber-700 dark:text-amber-300';
                                      const extClockClasses = isRej
                                        ? 'w-3 h-3 text-slate-400'
                                        : 'w-3 h-3 text-amber-700 dark:text-amber-300';

                                      const newDueFormatted = h.newDueDate
                                        ? formatLocalDateTime(h.newDueDate, isArabic)
                                        : '';
                                      const prevExtItemMs = h.previousDueDate ? new Date(h.previousDueDate).getTime() : NaN;
                                      const newExtItemMs = h.newDueDate ? new Date(h.newDueDate).getTime() : NaN;
                                      const isShortExt = Boolean(
                                        h.isShortening ||
                                        (!isNaN(prevExtItemMs) && !isNaN(newExtItemMs) && newExtItemMs < prevExtItemMs)
                                      );

                                      return (
                                        <div key={`ext-${h.extendedAt || uIdx}`} className={extRowClasses}>
                                          <div className="flex flex-col gap-0.5 min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className={`font-bold ${extTextClasses}`}>
                                                {isShortExt
                                                  ? (isArabic
                                                      ? `📅 ${isRej ? 'طلب تقصير المهلة' : 'تم تقصير المهلة'}${newDueFormatted ? ` إلى ${newDueFormatted}` : ''}`
                                                      : `📅 ${isRej ? 'Shortening request' : 'Deadline shortened'}${newDueFormatted ? ` to ${newDueFormatted}` : ''}`)
                                                  : (isArabic
                                                      ? `📅 ${isRej ? 'طلب تمديد المهلة' : 'تم تمديد المهلة'}${newDueFormatted ? ` إلى ${newDueFormatted}` : ''}`
                                                      : `📅 ${isRej ? 'Extension request' : 'Deadline extended'}${newDueFormatted ? ` to ${newDueFormatted}` : ''}`)}
                                              </span>
                                              {showExtStatus && (
                                                <span className={extBadgeClasses}>
                                                  {isRej ? '✕ ' : '✓ '}
                                                  {statusWord}
                                                </span>
                                              )}
                                            </div>
                                            {cleanExtActor && !isDirectTxForLog && (
                                              <span className={`font-semibold ${extSubTextClasses}`}>
                                                {(cleanExtActor === 'حساب محذوف' || cleanExtActor.toLowerCase() === 'deleted account')
                                                  ? (isArabic ? 'حساب محذوف' : 'Deleted Account')
                                                  : `@${cleanExtActor}`}
                                              </span>
                                            )}
                                            {h.reason && !h.reason.includes('مرفوض') && (
                                              <span className={`${extSubTextClasses} break-words`}>
                                                {isArabic ? `السبب: "${translateServerMessage(h.reason, lang)}"` : `Reason: "${translateServerMessage(h.reason, lang)}"`}
                                              </span>
                                            )}
                                          </div>
                                          <span className={`font-mono text-[9px] ${extTimeClasses} flex items-center gap-1 flex-shrink-0`} title={isArabic ? 'تاريخ ووقت تمديد المهلة بالتحديد' : 'Exact extension date & time'}>
                                            <Clock className={extClockClasses} />
                                            <span>{h.extendedAt ? formatLocalDateTime(h.extendedAt, isArabic) : ''}</span>
                                          </span>
                                        </div>
                                      );
                                    }

                                    const m = item.mod;
                                    const isPendingEditForTx = m.editKind === 'PENDING_REQUEST_EDIT';
                                    const isUnresolvedPendingEdit =
                                      isPendingEditForTx && tx.status === 'PENDING_APPROVAL';
                                    const isCancelMod =
                                      m.status === 'CANCELLED' ||
                                      Boolean(m.reason && /ملغاة|ملغى|إلغاء|سحب|cancel/i.test(m.reason)) ||
                                      (isPendingEditForTx && (
                                        Boolean(tx.canceledBy) ||
                                        tx.status === 'CANCELLED' ||
                                        Boolean(tx.rejectionReason && /ملغاة|ملغى|إلغاء|cancel/i.test(tx.rejectionReason))
                                      ));
                                    const isRej =
                                      isCancelMod ||
                                      m.status === 'REJECTED' ||
                                      (isPendingEditForTx && tx.status === 'REJECTED');
                                    const isDirectEditItem = isDirectTxForLog || m.editKind === 'DIRECT_EDIT';
                                    const showModStatus = !isDirectEditItem && !isUnresolvedPendingEdit;
                                    const prevNum = Number(m.previousAmount ?? 0);
                                    const newNum = Number(m.newAmount ?? 0);
                                    const curr = (m.currency || tx.originalCurrency || currencyCode) as CurrencyCode;
                                    const prevCurr = (m.previousCurrency || curr) as CurrencyCode;
                                    const amountOrCurrChanged = prevNum !== newNum || prevCurr !== curr;
                                    const isDecrease = amountOrCurrChanged && (
                                      prevCurr === curr
                                        ? newNum < prevNum
                                        : convertForTransaction(tx, newNum, curr, 'USD') < convertForTransaction(tx, prevNum, prevCurr, 'USD')
                                    );
                                    const isIncrease = amountOrCurrChanged && (
                                      prevCurr === curr
                                        ? newNum > prevNum
                                        : convertForTransaction(tx, newNum, curr, 'USD') > convertForTransaction(tx, prevNum, prevCurr, 'USD')
                                    );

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

                                    const statusWord = isCancelMod
                                      ? (isArabic ? 'ملغاة' : 'Cancelled')
                                      : isRej
                                      ? (isArabic ? 'مرفوضة' : 'Rejected')
                                      : (isArabic ? 'مقبولة' : 'Accepted');

                                    const prevFormatted = hideBalances
                                      ? '••••'
                                      : formatRawInCurrency(prevNum, prevCurr, isArabic);
                                    const newFormatted = hideBalances
                                      ? '••••'
                                      : formatRawInCurrency(newNum, curr, isArabic);

                                    let mainSummaryText = '';
                                    if (amountOrCurrChanged) {
                                      if (isIncrease) {
                                        mainSummaryText = isArabic
                                          ? `تم زيادة المبلغ من ${prevFormatted} إلى ${newFormatted}`
                                          : `Amount increased from ${prevFormatted} to ${newFormatted}`;
                                      } else if (isDecrease) {
                                        mainSummaryText = isArabic
                                          ? `تم تخفيض المبلغ من ${prevFormatted} إلى ${newFormatted}`
                                          : `Amount decreased from ${prevFormatted} to ${newFormatted}`;
                                      } else {
                                        mainSummaryText = isArabic
                                          ? `تم تعديل المبلغ من ${prevFormatted} إلى ${newFormatted}`
                                          : `Amount updated from ${prevFormatted} to ${newFormatted}`;
                                      }
                                    } else {
                                      mainSummaryText = isArabic ? 'تم تعديل البيانات' : 'Details updated';
                                    }

                                    const cleanActor = String(m.modifiedBy || '').replace(/^@+/, '');
                                    const rowClasses = isRej
                                      ? 'p-2 rounded-lg bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-800/40 text-[10px] flex items-start justify-between gap-2'
                                      : 'p-2 rounded-lg bg-amber-50/80 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-800/40 text-[10px] flex items-start justify-between gap-2';

                                    const badgeClasses = isRej
                                      ? 'px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold'
                                      : 'px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold';

                                    const modTimestamp = m.modifiedAt || m.requestedAt || '';

                                    return (
                                      <div key={`mod-${m.modId || uIdx}`} className={rowClasses}>
                                        <div className="flex flex-col gap-0.5 min-w-0">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="font-bold font-mono text-slate-800 dark:text-zinc-200">
                                              {mainSummaryText}
                                            </span>
                                            {showModStatus && (
                                              <span className={badgeClasses}>
                                                {isRej ? '✕ ' : '✓ '}
                                                {statusWord}
                                              </span>
                                            )}
                                          </div>
                                          {cleanActor && !isDirectEditItem && (
                                            <span className="font-semibold text-slate-600 dark:text-zinc-400">
                                              {(cleanActor === 'حساب محذوف' || cleanActor.toLowerCase() === 'deleted account')
                                                ? (isArabic ? 'حساب محذوف' : 'Deleted Account')
                                                : `@${cleanActor}`}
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
                                                ? `التصنيفات: ${(m.newReasons || []).map((r) => translateCategory(r, 'ar')).join('، ') || 'بدون'}`
                                                : `Categories: ${(m.newReasons || []).map((r) => translateCategory(r, 'en')).join(', ') || 'None'}`}
                                            </span>
                                          )}
                                          {m.reason && (
                                            <span className="text-slate-600 dark:text-zinc-400 break-words">
                                              {isArabic ? `السبب: "${translateServerMessage(m.reason, lang)}"` : `Reason: "${translateServerMessage(m.reason, lang)}"`}
                                            </span>
                                          )}
                                        </div>
                                        <span className="font-mono text-[9px] text-slate-500 dark:text-zinc-400 flex items-center gap-1 flex-shrink-0" title={isArabic ? 'تاريخ ووقت هذا التعديل بالتحديد' : 'Exact modification date & time'}>
                                          <Clock className="w-3 h-3 text-slate-400" />
                                          <span>{modTimestamp ? formatLocalDateTime(modTimestamp, isArabic) : ''}</span>
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })()}


                          {/* Settle Debt Button or Pending Settlement Status for this transaction */}
                          {!isTransactionImmutableHistoryRecord(tx) && (isDebtTx(tx) || hasDueDate(tx)) && !isTransactionSettled(tx) && tx.signedAmount !== 0 && !isCancelledOrRejectedTransaction(tx) && !isTxPending(tx) && (
                            <div className="pt-1">
                              {tx.pendingSettlement?.status === 'PENDING' ? (
                                <div className="w-full py-2.5 px-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs">
                                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                                  <span>{isArabic ? '⏳ طلب السداد قيد الانتظار' : '⏳ Settlement request pending'}</span>
                                </div>
                              ) : (() => {
                                const rowInFlight = isTxInFlight(tx);
                                return (
                                <button
                                  type="button"
                                  disabled={rowInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (rowInFlight) return;
                                    onSettleSingleTransaction?.(tx);
                                  }}
                                  className="w-full py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5 stroke-[2.5]" />
                                  <span>
                                    {(() => {
                                      const isBilateralDatedRequest = Boolean(
                                        tx.isRequestCashflow &&
                                        tx.dueDate &&
                                        !tx.isDirectCashflow &&
                                        (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
                                      );
                                      const isDirectTx = Boolean(
                                        tx.isDirectDebt ||
                                        tx.isDirectCashflow ||
                                        ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
                                        (!tx.targetUsername && !tx.senderUsername) ||
                                        tx.contactId?.startsWith('c-local-') ||
                                        tx.contactId?.startsWith('c-online-local-')
                                      );

                                      if (isDirectTx) {
                                        return isArabic ? 'تأكيد السداد' : 'Confirm Settlement';
                                      }

                                      return isArabic ? 'طلب تأكيد السداد' : 'Request Settlement Confirmation';
                                    })()}
                                  </span>
                                </button>
                                );
                              })()}
                            </div>
                          )}



                          {/* Extend Deadline Button for ALL Transactions (placed between Confirm Settlement and Edit Transaction) */}
                          {!isTransactionImmutableHistoryRecord(tx) && (isDebtTx(tx) || hasDueDate(tx)) && !isTransactionSettled(tx) && tx.signedAmount !== 0 && !isCancelledOrRejectedTransaction(tx) && !isTxPending(tx) && (() => {
                            const isBilateralDatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              !tx.isDirectCashflow &&
                              (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
                            );
                            const isDirectTx = Boolean(
                              tx.isDirectDebt ||
                              tx.isDirectCashflow ||
                              ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
                              (!tx.targetUsername && !tx.senderUsername) ||
                              tx.contactId?.startsWith('c-local-') ||
                              tx.contactId?.startsWith('c-online-local-')
                            );
                            const isCreditorSide = tx.isRequestCashflow
                              ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
                              : tx.signedAmount < 0;

                            if (!isDirectTx && tx.pendingExtension?.status === 'PENDING') {
                              const isPendShort = Boolean(
                                tx.pendingExtension?.isShortening ||
                                (() => {
                                  const curMs = tx.dueDate ? new Date(tx.dueDate).getTime() : NaN;
                                  const pendMs = tx.pendingExtension?.newDueDate ? new Date(tx.pendingExtension.newDueDate).getTime() : NaN;
                                  return !isNaN(curMs) && !isNaN(pendMs) && pendMs < curMs;
                                })()
                              );
                              return (
                                <div className="pt-1">
                                  <div className="w-full py-2.5 px-3 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 font-bold text-xs flex items-center justify-center gap-1.5 opacity-80 cursor-not-allowed select-none">
                                    <Clock className="w-3.5 h-3.5" />
                                    <span>
                                      {isPendShort
                                        ? (isArabic ? 'طلب تقصير قيد الانتظار ⏳' : 'Shortening Request Pending ⏳')
                                        : (isArabic ? 'طلب تمديد قيد الانتظار ⏳' : 'Extension Request Pending ⏳')}
                                    </span>
                                  </div>
                                </div>
                              );
                            }

                            const rowInFlight = isTxInFlight(tx);
                            return (
                              <div className="pt-1">
                                <button
                                  type="button"
                                  disabled={rowInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (rowInFlight) return;
                                    onOpenExtendModal?.(tx);
                                  }}
                                  className="w-full py-2.5 px-3 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Calendar className="w-3.5 h-3.5" />
                                  <span>
                                    {isDirectTx || isCreditorSide
                                      ? (isArabic ? 'تمديد المهلة' : 'Extend Deadline')
                                      : (isArabic ? 'طلب تمديد المهلة' : 'Request Deadline Extension')}
                                  </span>
                                </button>
                              </div>
                            );
                          })()}

                          {/* Debt Action Buttons: Professional Reminder & Creditor Waiver/Reduction (Placed below logs, settlement & extend deadline) */}
                          {!isTransactionImmutableHistoryRecord(tx) && (isDebtTx(tx) || hasDueDate(tx)) && !isTransactionSettled(tx) && tx.signedAmount !== 0 && !isCancelledOrRejectedTransaction(tx) && !isTxPending(tx) && (() => {
                            const isBilateralDatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              !tx.isDirectCashflow &&
                              (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
                            );
                            const isDirectTx = Boolean(
                              tx.isDirectDebt ||
                              tx.isDirectCashflow ||
                              ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
                              (!tx.targetUsername && !tx.senderUsername) ||
                              tx.contactId?.startsWith('c-local-') ||
                              tx.contactId?.startsWith('c-online-local-')
                            );

                            const myUserClean = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                            const normVal = getNormalizedSignedAmount(tx, myUserClean);
                            const isCreditorSide = tx.isRequestCashflow
                              ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
                              : (normVal < 0 || (normVal === 0 && tx.flowType === 'YOU_PAID_THEM'));

                            const allowLocalDirectWaiver = Boolean(
                              tx.isDirectDebt && !tx.isDirectCashflow && isCreditorSide
                            );

                            if ((isDirectTx && !allowLocalDirectWaiver) || !isCreditorSide) {
                              return null;
                            }

                            const rowInFlight = isTxInFlight(tx);
                            const isRemindingSpin = rowInFlight && getTxInFlightAction(tx) === 'REMIND';

                            return (
                              <div className={`pt-1 grid gap-2 ${!isDirectTx ? 'grid-cols-2' : 'grid-cols-1'}`}>
                                {/* Professional Repayment Reminder for Bilateral Friend Debts & Dated Income Requests */}
                                {!isDirectTx && (() => {
                                  const cooldownMs = 24 * 60 * 60 * 1000;
                                  const createdAtMs = new Date(tx.createdAt || tx.date || 0).getTime();
                                  const isBeforeCreation24h = createdAtMs > 0 && Date.now() - createdAtMs < cooldownMs;
                                  const lastSent = tx.lastReminderSentAt ? new Date(tx.lastReminderSentAt).getTime() : 0;
                                  const isUnderCooldown = lastSent > 0 && Date.now() - lastSent < cooldownMs;
                                  const isReminderBlocked = isBeforeCreation24h || isUnderCooldown;

                                  return (
                                    <button
                                      type="button"
                                      disabled={isReminderBlocked || rowInFlight}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (!isReminderBlocked && !rowInFlight) {
                                          if (onDirectSendReminder) {
                                            onDirectSendReminder(tx);
                                          } else if (onOpenReminderModal) {
                                            onOpenReminderModal(tx);
                                          }
                                        }
                                      }}
                                      title={
                                        isBeforeCreation24h
                                          ? (isArabic ? 'يمكن إرسال التذكير بعد مرور 24 ساعة من إنشاء المعاملة' : 'Reminder can be sent 24 hours after transaction creation')
                                          : isUnderCooldown
                                          ? (isArabic ? 'يمكن إرسال تذكير واحد فقط كل 24 ساعة' : 'Only one reminder can be sent every 24 hours')
                                          : (isArabic ? 'إرسال تذكير بالسداد للمدين مباشرة بضغطة واحدة' : 'Send repayment reminder directly to debtor with one click')
                                      }
                                      className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-xs transform-gpu select-none ${
                                        isRemindingSpin
                                          ? 'bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30 opacity-80 cursor-wait'
                                          : isReminderBlocked || rowInFlight
                                          ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border border-slate-200 dark:border-zinc-700 opacity-60 cursor-not-allowed'
                                          : 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30 cursor-pointer active:scale-95'
                                      }`}
                                    >
                                      {isRemindingSpin ? (
                                        <>
                                          <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                                          <span>{isArabic ? 'جاري الإرسال...' : 'Sending...'}</span>
                                        </>
                                      ) : (
                                        <>
                                          <Bell className="w-3.5 h-3.5" />
                                          <span>{isArabic ? 'تذكير' : 'Remind'}</span>
                                        </>
                                      )}
                                    </button>
                                  );
                                })()}

                                {/* Creditor Unilateral Action: Forgive / Reduce (Bilateral Friend Debts, Local Direct Debts, & Dated Deferred Income) */}
                                <button
                                  type="button"
                                  disabled={rowInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (rowInFlight) return;
                                    onOpenDebtReductionModal?.(tx);
                                  }}
                                  className="py-2 px-3 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <HeartHandshake className="w-4 h-4 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
                                  <span>
                                    {isArabic ? 'تنازل' : 'Waive'}
                                  </span>
                                </button>
                              </div>
                            );
                          })()}

                          {/* Edit / Request Edit Button for ALL Transactions (Hidden permanently after full settlement, cancelled/rejected, confirmed undated request, or immutable history) */}
                          {(() => {
                            if (isTransactionImmutableHistoryRecord(tx) || isCancelledOrRejectedTransaction(tx)) return null;
                            const isDirectUndatedCf = isEditableDirectUndatedCashflow(tx);
                            const isFullySettled = !isDirectUndatedCf && isTransactionSettled(tx);
                            if (isFullySettled) return null;

                            const isConfirmedUndatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              !tx.dueDate &&
                              (tx.status === 'CONFIRMED' || tx.isImmutable)
                            );
                            if (isConfirmedUndatedRequest) return null;

                            const isBilateralDatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              !tx.isDirectCashflow &&
                              (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
                            );
                            const isDirectTx = Boolean(
                              tx.isDirectDebt ||
                              tx.isDirectCashflow ||
                              (getTransactionCashflowKind(tx) !== null && !isBilateralDatedRequest) ||
                              (!tx.targetUsername && !tx.senderUsername) ||
                              tx.contactId?.startsWith('c-local-') ||
                              tx.contactId?.startsWith('c-online-local-')
                            );

                            const isPendingReqOrBilateral = Boolean(
                              (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') &&
                              (tx.isRequestCashflow || isRequestOrBilateralTransaction(tx))
                            );
                            const myClean = String(currentUsername || '').toLowerCase().replace(/^@+/, '');
                            const isMirrorCard = Boolean(tx.id?.startsWith('tx_mirror_'));
                            const isSenderOfPending = Boolean(
                              isPendingReqOrBilateral &&
                              !isMirrorCard &&
                              ((Boolean(tx.senderUsername) && cleanUsername(tx.senderUsername) === myClean) ||
                                (!tx.senderUsername && (!tx.targetUsername || cleanUsername(tx.targetUsername) !== myClean)))
                            );
                            const isUnsettledDatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              tx.status === 'CONFIRMED' &&
                              tx.pendingAmountModification?.status !== 'PENDING' &&
                              !isFullySettled
                            );

                            const canEditDirect = Boolean(
                              (tx.isDirectCashflow && !tx.isRequestCashflow) ||
                              (getTransactionCashflowKind(tx) !== null && !tx.isRequestCashflow) ||
                              Boolean(tx.isDirectDebt) ||
                              (isUnsettledDatedRequest && isDirectTx)
                            );

                            const rowInFlight = isTxInFlight(tx);

                            if (canEditDirect) {
                              const isCardEditLimitReached = Boolean(
                                (isSenderOfPending && getPendingEditCountInLast24Hours(tx) >= 3) ||
                                (isUnsettledDatedRequest && getNegotiationCountInLast24Hours(tx) >= 3) ||
                                (isDirectTransactionForLimits(tx) && isDirectEditLimitReachedInLast24Hours(tx))
                              );

                              return (
                                <div className="pt-1 space-y-1.5">
                                  <button
                                    type="button"
                                    disabled={isCardEditLimitReached || rowInFlight}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!isCardEditLimitReached && !rowInFlight) handleStartEditPending(tx);
                                    }}
                                    title={isCardEditLimitReached ? getUnifiedLimitReachedMessage(isArabic) : undefined}
                                    className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                                      isCardEditLimitReached || rowInFlight
                                        ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border border-slate-200 dark:border-zinc-700 opacity-60 cursor-not-allowed'
                                        : 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30 cursor-pointer active:scale-95'
                                    }`}
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                    <span>
                                      {isUnsettledDatedRequest
                                        ? (isArabic ? 'طلب تعديل المعاملة' : 'Request Transaction Edit')
                                        : isSenderOfPending
                                        ? (isArabic ? 'تعديل' : 'Edit')
                                        : (isArabic ? 'تعديل المعاملة' : 'Edit Transaction')}
                                    </span>
                                  </button>
                                  {isCardEditLimitReached && (
                                    <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                                      <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                                      <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                                    </div>
                                  )}
                                </div>
                              );
                            }

                            const canNegotiateBilateral = Boolean(
                              !isDirectTx &&
                              !isTransactionImmutableHistoryRecord(tx) &&
                              tx.signedAmount !== 0 &&
                              !isCancelledOrRejectedTransaction(tx) &&
                              tx.status !== 'PENDING_APPROVAL' &&
                              !isTxPending(tx) &&
                              tx.pendingAmountModification?.status !== 'PENDING'
                            );

                            if (!canNegotiateBilateral) return null;

                            const negRounds = getNegotiationCountInLast24Hours(tx);
                            const isMaxNegotiations = negRounds >= 3;

                            return (
                              <div className="pt-1 space-y-1.5">
                                <button
                                  type="button"
                                  disabled={isMaxNegotiations || rowInFlight}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isMaxNegotiations || rowInFlight) return;
                                    if (onOpenNegotiateModal) {
                                      onOpenNegotiateModal(tx);
                                    } else {
                                      handleStartEditPending(tx);
                                    }
                                  }}
                                  title={isMaxNegotiations ? getUnifiedLimitReachedMessage(isArabic) : undefined}
                                  className={`w-full py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                                    isMaxNegotiations || rowInFlight
                                      ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border border-slate-200 dark:border-zinc-700 opacity-60 cursor-not-allowed'
                                      : 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30 cursor-pointer active:scale-95'
                                  }`}
                                >
                                  <Scale className="w-3.5 h-3.5" />
                                  <span>
                                    {isArabic ? 'طلب تعديل المعاملة' : 'Request Transaction Edit'}
                                  </span>
                                </button>
                                {isMaxNegotiations && (
                                  <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                                    <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {/* Quick Actions Toolbar in Expanded View (WhatsApp Share, Copy Receipt, Single Delete Button) */}
                          {(() => {
                            const txSt = String(tx.status || '').toUpperCase();
                            const isClosedRejectedOrCancelled = isCancelledOrRejectedTransaction(tx);
                            const isReqOrBilateral = isRequestOrBilateralTransaction(tx);
                            const isReqCashflow = Boolean(
                              tx.isRequestCashflow ||
                              tx.requestCashflowKind ||
                              (isReqOrBilateral && (tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE'))
                            );
                            const isPending = txSt === 'PENDING_APPROVAL' || txSt === 'PENDING';
                            if (isReqOrBilateral && !isClosedRejectedOrCancelled && isPending) {
                              return null;
                            }
                            const isDirectCashflow = Boolean(
                              !isReqOrBilateral &&
                              (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') &&
                              !tx.isDirectDebt
                            );
                            const isDirectDebtOnly = Boolean(
                              !isReqOrBilateral && !isDirectCashflow
                            );
                            const myClean = String(currentUsername || '').toLowerCase().replace(/^@+/, '');
                            const isMirror = Boolean(tx.id?.startsWith('tx_mirror_'));
                            const isSenderOfPending = Boolean(
                              isPending &&
                              myClean &&
                              !isMirror &&
                              ((Boolean(tx.senderUsername) && cleanUsername(tx.senderUsername) === myClean) ||
                                (!tx.senderUsername && (!tx.targetUsername || cleanUsername(tx.targetUsername) !== myClean)))
                            );
                            const isIncomingPending = isReqOrBilateral && isPending && !isSenderOfPending;
                            const isDeleteDisabled = isTransactionDeleteDisabled(
                              tx,
                              String(activeSyncMode) !== 'LOCAL',
                              currentUsername
                            );
                            const isLockedRequest = Boolean(
                              isDeleteDisabled && isReqOrBilateral && !isClosedRejectedOrCancelled && !isPending
                            );

                            const deleteTooltip = tx.isDeletedPeerSnapshot
                              ? (isArabic ? 'سجل موثق لحساب محذوف ومقفل نهائياً عن الحذف والتعديل' : 'Verified record for a deleted account permanently locked against deletion and editing')
                              : tx.isFormerFriendTx
                              ? (isArabic ? 'سجل موثق لصديق سابق ومقفل نهائياً عن الحذف والتعديل' : 'Verified record for a former friend permanently locked against deletion and editing')
                              : isLockedRequest && isReqCashflow
                              ? (isArabic ? 'لا يمكن حذف معاملات الطلب (العوائد أو المصاريف) بعد قبولها واعتمادها من الطرف الآخر' : 'Cannot delete request transactions (income or expenses) after acceptance and approval by the counterparty')
                              : isLockedRequest
                              ? (isArabic ? 'لا يمكن حذف معاملات الطلبات المقبولة أو المنتهية نهائياً لحماية الحقوق المالية' : 'Accepted or settled request transactions cannot be deleted')
                              : isIncomingPending
                              ? (isArabic ? 'يرجى قبول أو رفض الطلب المعلق' : 'Please accept or reject the pending request')
                              : isClosedRejectedOrCancelled
                              ? (isArabic ? 'حذف المعاملة نهائياً' : 'Permanently delete transaction')
                              : isPending
                              ? (isArabic ? 'إلغاء الطلب' : 'Cancel Request')
                              : (!tx.settled && isDirectDebtOnly)
                              ? (isArabic ? 'إلغاء وحذف الدين وتعديل الكاش والرصيد' : 'Cancel & delete debt and adjust cash and balance')
                              : (isArabic ? 'حذف المعاملة' : 'Delete Transaction');

                            return (
                              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-zinc-800/60">
                                <div className="flex items-center gap-2">
                                  {!isTxPending(tx) && (
                                    <>
                                      <a
                                        href={generateTransactionWhatsAppUrl(tx, getTransactionCounterpartyDisplayName(tx, isArabic), isArabic)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="p-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs"
                                        title={isArabic ? 'مشاركة عبر واتساب' : 'Share via WhatsApp'}
                                      >
                                        <Share2 className="w-3.5 h-3.5" />
                                        <span>{isArabic ? 'واتساب' : 'WhatsApp'}</span>
                                      </a>

                                      <button
                                        type="button"
                                        onClick={(e) => handleShareReceipt(tx, e)}
                                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs"
                                        title={isArabic ? 'نسخ الإيصال' : 'Copy Receipt'}
                                      >
                                        {copiedTxId === tx.id ? (
                                          <>
                                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                                            <span className="text-emerald-600 dark:text-emerald-400">{isArabic ? 'تم النسخ!' : 'Copied!'}</span>
                                          </>
                                        ) : (
                                          <>
                                            <Copy className="w-3.5 h-3.5" />
                                            <span>{isArabic ? 'نسخ الإيصال' : 'Copy Receipt'}</span>
                                          </>
                                        )}
                                      </button>
                                    </>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  disabled={isDeleteDisabled || isTxInFlight(tx)}
                                  onClick={(e) => {
                                    if (isDeleteDisabled || isTxInFlight(tx)) {
                                      e.stopPropagation();
                                      return;
                                    }
                                    handleDeleteClick(tx, e);
                                  }}
                                  className={`p-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-xs ${
                                    isDeleteDisabled || isTxInFlight(tx)
                                      ? 'opacity-40 cursor-not-allowed bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500 border border-slate-200 dark:border-slate-700'
                                      : 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 cursor-pointer active:scale-95'
                                  }`}
                                  title={deleteTooltip}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{isArabic ? (isPending ? 'إلغاء الطلب' : (!isClosedRejectedOrCancelled && !tx.settled && isDirectDebtOnly) ? 'إلغاء وحذف' : 'حذف المعاملة') : (isPending ? 'Cancel Request' : (!isClosedRejectedOrCancelled && !tx.settled && isDirectDebtOnly) ? 'Cancel & Delete' : 'Delete Transaction')}</span>
                                </button>
                              </div>
                            );
                          })()}

                          {/* Date, Time, and Category Info */}
                          <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-slate-200/80 dark:border-zinc-800/60 text-slate-500 dark:text-zinc-400">
                            <div className="flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 flex-shrink-0" />
                              <span>{formattedTime} • {formattedDate}</span>
                            </div>
                            <div className="flex items-center justify-end gap-1.5">
                              <Tag className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 flex-shrink-0" />
                              <span className="text-slate-700 dark:text-zinc-300 font-medium">
                                {translateCategory(tx.category, lang)}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
        {isSearchingServer && deferredSearchQuery.trim().length >= 2 && (
          <div className="flex items-center justify-center gap-2 py-2 text-xs text-slate-500 dark:text-zinc-400">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{isArabic ? 'جاري البحث في السجلات الأقدم...' : 'Searching older records...'}</span>
          </div>
        )}
        {!deferredSearchQuery.trim() && filteredTransactions.length > visibleTxCount && (
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => setVisibleTxCount((prev) => prev + TX_PAGE_SIZE)}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 transition-colors cursor-pointer"
            >
              {isArabic
                ? `عرض المزيد (${filteredTransactions.length - visibleTxCount})`
                : `Show more (${filteredTransactions.length - visibleTxCount})`}
            </button>
          </div>
        )}
      </div>

      {/* Delete / Cancel Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={!!txToDelete}
        onClose={() => setTxToDelete(null)}
        onConfirm={async () => {
          if (!txToDelete) return false;
          return await onDeleteTransaction(txToDelete.id);
        }}
        lang={lang}
        itemTitle={txToDelete ? `${getTransactionCounterpartyDisplayName(txToDelete, isArabic)} (${formatTransactionInCurrency(txToDelete, currencyCode, isArabic)})` : undefined}
        customTitle={
          // 1. REJECTED / CANCELLED TRANSACTIONS
          isCancelledOrRejectedTransaction(txToDelete)
            ? (txToDelete?.flowType === 'INCOME' || txToDelete?.requestCashflowKind === 'INCOME' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) > 0 || txToDelete?.type === 'INCOME')))
              ? (isArabic ? 'تأكيد حذف معاملة العوائد الملغاة أو المرفوضة' : 'Confirm Delete Cancelled/Rejected Income Transaction')
              : (txToDelete?.flowType === 'EXPENSE' || txToDelete?.requestCashflowKind === 'EXPENSE' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.type === 'EXPENSE')))
              ? (isArabic ? 'تأكيد حذف معاملة المصاريف الملغاة أو المرفوضة' : 'Confirm Delete Cancelled/Rejected Expense Transaction')
              : txToDelete?.subType === 'SETTLEMENT'
              ? (isArabic ? 'تأكيد حذف معاملة التصفية الملغاة أو المرفوضة' : 'Confirm Delete Cancelled/Rejected Settlement Transaction')
              : ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.flowType === 'YOU_PAID_THEM')
              ? (isArabic ? 'تأكيد حذف معاملة الدين لك الملغاة أو المرفوضة' : 'Confirm Delete Cancelled/Rejected Debt Owed to You')
              : (isArabic ? 'تأكيد حذف معاملة الدين عليك الملغاة أو المرفوضة' : 'Confirm Delete Cancelled/Rejected Debt You Owe')

          // 2. DIRECT / CONFIRMED TRANSACTIONS
          : (txToDelete?.flowType === 'INCOME' || txToDelete?.requestCashflowKind === 'INCOME' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) > 0 || txToDelete?.type === 'INCOME')))
            ? (isArabic ? 'تأكيد حذف معاملة العوائد' : 'Confirm Delete Income Transaction')
            : (txToDelete?.flowType === 'EXPENSE' || txToDelete?.requestCashflowKind === 'EXPENSE' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.type === 'EXPENSE')))
            ? (isArabic ? 'تأكيد حذف معاملة المصاريف' : 'Confirm Delete Expense Transaction')
            : txToDelete?.subType === 'SETTLEMENT'
            ? (isArabic ? 'تأكيد حذف معاملة التصفية' : 'Confirm Delete Settlement Transaction')
            : (!txToDelete?.settled || !isRequestOrBilateralTransaction(txToDelete))
            ? (isArabic
                ? ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.flowType === 'YOU_PAID_THEM'
                    ? 'تأكيد حذف معاملة الدين لك'
                    : 'تأكيد حذف معاملة الدين عليك')
                : ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.flowType === 'YOU_PAID_THEM'
                    ? 'Confirm Delete Debt Owed to You'
                    : 'Confirm Delete Debt You Owe'))
            : (isArabic ? 'تأكيد حذف المعاملة' : 'Confirm Delete Transaction')
        }
        customMessage={
          isArabic
            ? 'هل انت متأكد من حذف هذه المعاملة نهائيا ؟'
            : 'Are you sure you want to permanently delete this transaction?'
        }
        confirmBtnText={isArabic ? 'نعم، احذفها نهائيا' : 'Yes, Delete Permanently'}
        isBlocked={isDeleteBlocked}
        blockedReason={deleteBlockedReason}
      />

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
            setIsLocalCancelSubmitting(true);
            setLocalCancelError(null);
            try {
              const res = await onDeleteTransaction(txToCancel.id);
              if (res && typeof res === 'object' && res.ok === false) {
                setLocalCancelError(
                  res.error ||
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

      {/* Edit Transaction Modal (Direct Income/Expense OR Pending Debt) */}
      {editingPendingTx && (() => {
        const isRequestCashflow = Boolean(editingPendingTx.isRequestCashflow);
        const isEditingDirect = Boolean(
          (!isRequestCashflow && editingPendingTx.isDirectDebt) ||
          (!isRequestCashflow && editingPendingTx.isDirectCashflow) ||
          (!isRequestCashflow && (editingPendingTx.flowType === 'INCOME' || editingPendingTx.flowType === 'EXPENSE'))
        );

        const isConfirmedDatedRequest = Boolean(
          isRequestCashflow &&
          editingPendingTx.dueDate &&
          editingPendingTx.status !== 'PENDING_APPROVAL'
        );
        const isConfirmedDebtEdit =
          !isEditingDirect &&
          editingPendingTx.status !== 'PENDING_APPROVAL' &&
          (!isRequestCashflow || isConfirmedDatedRequest);
        const isCreditorOnEdit = isConfirmedDatedRequest
          ? (editingPendingTx.flowType === 'INCOME' || editingPendingTx.requestCashflowKind === 'INCOME' || (editingPendingTx.signedAmount || 0) > 0)
          : (editingPendingTx.signedAmount || 0) < 0;
        const baseEffectiveAmt =
          editingPendingTx.originalAmount !== undefined
            ? editingPendingTx.originalAmount
            : (!isEditingDirect && !isRequestCashflow && editingPendingTx.remainingAmount !== undefined
                ? editingPendingTx.remainingAmount
                : Math.abs(editingPendingTx.signedAmount));
        const parsedPreviewAmt = Number(
          editAmount
            .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
            .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
            .replace(/[،,]/g, '.')
        );
        const previewDelta = !isNaN(parsedPreviewAmt) ? parsedPreviewAmt - baseEffectiveAmt : 0;
        const requiresPeerApprovalPreview =
          isConfirmedDebtEdit &&
          activeSyncMode === 'ONLINE' &&
          !editingPendingTx.isDirectDebt &&
          Boolean(editingPendingTx.targetUsername || editingPendingTx.senderUsername) &&
          (isConfirmedDatedRequest ||
            requiresPeerModificationApproval(
              editingPendingTx,
              previewDelta,
              isCreditorOnEdit,
              activeSyncMode === 'ONLINE'
            ));

        const actualRepaid = getTotalRepaidInDebtCurrency(editingPendingTx, editCurrency);

        const isAmountBelowSettled = actualRepaid > 0 && !isNaN(parsedPreviewAmt) && parsedPreviewAmt < actualRepaid - 0.0001;
        const walletCheck = evaluateEditAmountWalletSufficiency(
          editingPendingTx,
          parsedPreviewAmt,
          editCurrency,
          walletCash,
          effectiveWalletCurr
        );
        const isInsufficientWallet = walletCheck.isExceedingWallet;
        const maxAllowedFormatted =
          walletCheck.maxAllowedAmount !== null
            ? formatRawInCurrency(walletCheck.maxAllowedAmount, editCurrency, isArabic)
            : formatRawInCurrency(0, editCurrency, isArabic);
        const isConfirmedOnlineNegLimit =
          !isEditingDirect &&
          !editingPendingTx.isDirectDebt &&
          (activeSyncMode ?? 'ONLINE') === 'ONLINE' &&
          editingPendingTx.status !== 'PENDING_APPROVAL' &&
          Boolean(editingPendingTx.targetUsername || editingPendingTx.senderUsername) &&
          (isConfirmedDatedRequest || Math.abs(previewDelta) >= 0.001) &&
          getNegotiationCountInLast24Hours(editingPendingTx) >= 3;
        const isDirectEditModalLimit = Boolean(
          isDirectTransactionForLimits(editingPendingTx) &&
          isDirectEditLimitReachedInLast24Hours(editingPendingTx)
        );
        const isEditModalLimitReached = Boolean(
          (editingPendingTx.status === 'PENDING_APPROVAL' && getPendingEditCountInLast24Hours(editingPendingTx) >= 3) ||
          isConfirmedOnlineNegLimit ||
          isDirectEditModalLimit
        );
        const isSaveDisabled =
          isEditSubmitting ||
          isEditModalLimitReached ||
          isAmountBelowSettled ||
          isInsufficientWallet ||
          isNaN(parsedPreviewAmt) ||
          parsedPreviewAmt < 0.05;

        return (
          <>
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150"
              onClick={(e) => {
                if (e.target === e.currentTarget && isEditSubmitting) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
            >
            <div
              role="dialog"
              aria-modal="true"
              className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <Edit2 className="w-4 h-4 text-blue-500" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {isArabic ? 'تعديل المعاملة' : 'Edit Transaction'}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={isEditSubmitting}
                  aria-label={t.close}
                  onClick={() => {
                    if (!isEditSubmitting) setEditingPendingTx(null);
                  }}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveEditPending} className="space-y-3">
                {isConfirmedDatedRequest && (
                  <div className="p-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-xs font-medium space-y-1">
                    <p className="font-bold flex items-center gap-1.5">
                      <span>⚖️</span>
                      <span>
                        {isArabic
                          ? 'تعديل معاملة بأجل معتمدة يتطلب موافقة الطرف الآخر'
                          : 'Confirmed dated transaction modification requires counterparty approval'}
                      </span>
                    </p>
                    <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                      {isArabic
                        ? '💡 سيتم إرسال طلب التعديل (زيادة أو تخفيض) إلى الطرف الآخر ولن يتغير المبلغ إلا بعد موافقته واعتماده.'
                        : '💡 The modification request (increase or decrease) will be sent to the counterparty, and the amount will not change until they approve and confirm it.'}
                    </p>
                  </div>
                )}

                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                    {isArabic ? 'المبلغ:' : 'Amount:'}
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={isEditSubmitting}
                    value={editAmount}
                    onChange={(e) => {
                      setEditAmount(e.target.value);
                      if (editError) setEditError(null);
                    }}
                    className={`w-full px-3 py-2 text-center text-lg font-bold font-mono bg-slate-50 dark:bg-zinc-950 border rounded-xl text-slate-900 dark:text-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                      isAmountBelowSettled || isInsufficientWallet
                        ? 'border-rose-500 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-rose-600 dark:text-rose-400'
                        : 'border-slate-300 dark:border-zinc-800 focus:border-emerald-500'
                    }`}
                  />
                  {isAmountBelowSettled && (
                    <div className="mt-1.5 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in-50">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>
                        {isArabic
                          ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${actualRepaid} ${editCurrency})`
                          : `The amount is less than the paid amount (Minimum allowed amount: ${actualRepaid} ${editCurrency})`}
                      </span>
                    </div>
                  )}
                  {isInsufficientWallet && (
                    <div className="mt-1.5 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in-50">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>
                        {isArabic
                          ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxAllowedFormatted}`
                          : `Insufficient wallet balance. Maximum allowed amount: ${maxAllowedFormatted}`}
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                    {isArabic ? 'العملة:' : 'Currency:'}
                  </label>
                  <select
                    value={editCurrency}
                    disabled={isConfirmedDebtEdit || isEditSubmitting}
                    onChange={(e) => {
                      setEditCurrency(e.target.value as CurrencyCode);
                      if (editError) setEditError(null);
                    }}
                    className={`w-full px-3 py-2 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white ${
                      isConfirmedDebtEdit || isEditSubmitting ? 'opacity-65 cursor-not-allowed' : ''
                    }`}
                  >
                    {(Object.keys(CURRENCY_CONFIG) as CurrencyCode[]).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>

                {/* Multi-Tags & Reasons Editor */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5" />
                      <span>{isArabic ? 'الأسباب:' : 'Reasons:'}</span>
                    </label>
                    <button
                      type="button"
                      disabled={isEditSubmitting}
                      onClick={() => {
                        if (!isEditSubmitting) setIsReasonPickerOpen(true);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30 text-xs font-bold cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{isArabic ? 'إضافة سبب' : 'Add Reason'}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 min-h-[38px] p-2 bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-xl max-h-24 overflow-y-auto">
                    {editReasons.length === 0 ? (
                      <span className="text-[11px] text-slate-400 dark:text-zinc-500 italic">
                        {isArabic ? 'لم يتم اختيار أسباب (انقر فوق إضافة سبب للاختيار)' : 'No reasons selected (tap Add Reason to choose)'}
                      </span>
                    ) : (
                      editReasons.map((r, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/20"
                        >
                          <Tag className="w-2.5 h-2.5" />
                          <span>{translateCategory(r, lang)}</span>
                          <button
                            type="button"
                            disabled={isEditSubmitting}
                            onClick={() => {
                              if (!isEditSubmitting) setEditReasons(editReasons.filter((_, idx) => idx !== i));
                            }}
                            className="hover:text-rose-500 cursor-pointer ml-1 font-bold text-xs disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            ×
                          </button>
                        </span>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                    {isArabic ? 'الملاحظة:' : 'Note:'}
                  </label>
                  <input
                    type="text"
                    disabled={isEditSubmitting}
                    value={editNote}
                    onChange={(e) => {
                      setEditNote(e.target.value);
                      if (editError) setEditError(null);
                    }}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-900 dark:text-white disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                </div>



                {isEditModalLimitReached && (
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
                    <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                  </div>
                )}

                {editError && (
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                    {editError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-2">
                  <button
                    type="button"
                    disabled={isEditSubmitting}
                    onClick={() => {
                      if (!isEditSubmitting) setEditingPendingTx(null);
                    }}
                    className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-xs font-bold text-slate-700 dark:text-zinc-300 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {t.close}
                  </button>
                  <button
                    type="submit"
                    disabled={isSaveDisabled}
                    className={`py-2 px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                      isSaveDisabled
                        ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                        : requiresPeerApprovalPreview
                        ? 'bg-amber-600 hover:bg-amber-500 cursor-pointer'
                        : 'bg-blue-600 hover:bg-blue-500 cursor-pointer'
                    }`}
                  >
                    {isEditSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                        <span>
                          {requiresPeerApprovalPreview
                            ? (isArabic ? 'جاري إرسال الطلب...' : 'Sending request...')
                            : (isArabic ? 'جاري التحقق والحفظ...' : 'Saving...')}
                        </span>
                      </>
                    ) : requiresPeerApprovalPreview ? (
                      (isArabic ? 'إرسال طلب التعديل' : 'Send Modification Request')
                    ) : (
                      (isArabic ? 'حفظ التعديلات' : 'Save Changes')
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Reasons Picker Modal */}
          {isReasonPickerOpen && (
            <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in-50 duration-150">
              <div
                dir={isArabic ? 'rtl' : 'ltr'}
                className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-5 space-y-4 max-h-[85vh] overflow-y-auto"
              >
                <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <Tag className="w-4 h-4 text-blue-500" />
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                      {isArabic ? 'اختر الأسباب' : 'Select Reasons'}
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsReasonPickerOpen(false);
                      setCustomReasonText('');
                    }}
                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Grid of categories matching new transaction */}
                <div className="grid grid-cols-2 gap-2">
                  {STANDARD_CATEGORIES.map((cat) => {
                    const isSelected = editReasons.includes(cat.key) || editReasons.includes(cat.nameAr);
                    return (
                      <button
                        key={cat.key}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            setEditReasons(editReasons.filter((r) => r !== cat.key && r !== cat.nameAr));
                          } else {
                            setEditReasons([...editReasons, cat.key]);
                          }
                        }}
                        className={`py-2 px-2.5 rounded-xl text-xs font-medium flex items-center gap-2 border transition-all text-start cursor-pointer ${
                          isSelected
                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                            : 'bg-slate-100/70 dark:bg-zinc-900/60 border-slate-200 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <span className="flex-shrink-0 text-sm">{cat.icon}</span>
                        <span className="leading-snug break-words whitespace-normal font-medium">
                          {isArabic ? cat.nameAr : cat.nameEn}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Custom category input if Other is selected */}
                {(editReasons.includes('Other') || editReasons.includes('أخرى')) && (
                  <div className="mt-2 p-3 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 space-y-2">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300">
                      {isArabic ? 'إضافة سبب مخصص:' : 'Add Custom Reason:'}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={customReasonText}
                        onChange={(e) => setCustomReasonText(e.target.value)}
                        placeholder={isArabic ? 'اكتب السبب المخصص...' : 'Type custom reason...'}
                        className="flex-1 px-3 py-1.5 bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white text-xs placeholder-slate-400 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (customReasonText.trim()) {
                            setEditReasons([...editReasons, customReasonText.trim()]);
                            setCustomReasonText('');
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold cursor-pointer hover:bg-blue-500"
                      >
                        {isArabic ? 'إضافة' : 'Add'}
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setIsReasonPickerOpen(false);
                    setCustomReasonText('');
                  }}
                  className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer transition-colors"
                >
                  {isArabic ? 'تم' : 'Done'}
                </button>
              </div>
            </div>
          )}
          </>
        );
      })()}
    </div>
  );
};
