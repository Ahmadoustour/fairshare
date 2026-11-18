import React, { useState, useMemo, useEffect } from 'react';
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
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode, AppSyncMode } from '../types';
import { getRemainingTimeText } from '../services/notificationService';
import { storageService } from '../services/storageService';
import { interpretTransaction, generateTransactionWhatsAppUrl } from '../utils/smartParser';
import {
  formatCurrencyValue,
  formatRawInCurrency,
  getPaymentMethodPhrase,
  formatTransactionInCurrency,
  convertToBase,
  convertFromBase,
  convertBetweenCurrencies,
  roundCurrencyAmount,
  CURRENCY_CONFIG,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS, translateCategory, translateServerMessage } from '../utils/translations';
import { formatLocalDate, formatLocalDateTime } from '../utils/dateUtils';
import { getNegotiationCountInLast24Hours, getPendingEditCountInLast24Hours, getUnifiedLimitReachedMessage, getNormalizedSignedAmount, cleanUsername, isTransactionOnline, evaluateEditAmountWalletSufficiency, evaluateIncomingDebtModificationWalletSufficiency, getTotalRepaidInDebtCurrency, isTransactionImmutableHistoryRecord, getTransactionCounterpartyDisplayName } from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveTransactionAvatar } from '../utils/avatarColors';
import { matchesTransaction } from '../utils/searchUtils';
import { DeleteConfirmModal } from './DeleteConfirmModal';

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
  onDeleteTransaction: (id: string) => void;
  hideBalances?: boolean;
  onSettleSingleTransaction?: (tx: Transaction) => void;
  currentUsername?: string;
  onOpenExtendModal?: (tx: Transaction) => void;
  onOpenReminderModal?: (tx: Transaction) => void;
  onDirectSendReminder?: (tx: Transaction) => void;
  onOpenDebtReductionModal?: (tx: Transaction) => void;
  onAcceptExtension?: (txId: string) => void;
  onRejectExtension?: (txId: string) => void;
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
  ) => void;
  onRespondDebtModification?: (
    tx: Transaction,
    action: 'ACCEPT' | 'REJECT' | 'CANCEL'
  ) => void;
  onOpenNegotiateModal?: (tx: Transaction) => void;
  externalEditingTx?: Transaction | null;
  onClearExternalEditingTx?: () => void;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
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
  onOpenExtendModal,
  onOpenReminderModal,
  onDirectSendReminder,
  onOpenDebtReductionModal,
  onAcceptExtension,
  onRejectExtension,
  activeSyncMode = 'ONLINE',
  highlightedTxId,
  onEditPendingTransaction,
  onRespondDebtModification,
  onOpenNegotiateModal,
  externalEditingTx,
  onClearExternalEditingTx,
  walletCash = 0,
  walletCurrency,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const effectiveWalletCurr = walletCurrency || currencyCode;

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
  const [txStatusFilter, setTxStatusFilter] = useState<TxStatusFilter>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'DIRECT' | 'REQUEST'>('ALL');
  const [timingFilter, setTimingFilter] = useState<'ALL' | 'UNDATED' | 'DATED'>('ALL');
  const [isOverdueOnly, setIsOverdueOnly] = useState<boolean>(false);
  const [selectedCurrencyFilter, setSelectedCurrencyFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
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
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [pulsingTxId, setPulsingTxId] = useState<string | null>(null);

  // Delete modal state
  const [txToDelete, setTxToDelete] = useState<Transaction | null>(null);

  // Wallet Sufficiency Invariant: Block deleting inflows if wallet balance would become negative
  const isDeleteBlocked = useMemo(() => {
    if (!txToDelete) return false;
    const isDirect = Boolean(
      !txToDelete.isRequestCashflow &&
      (txToDelete.isDirectCashflow || txToDelete.flowType === 'INCOME' || txToDelete.flowType === 'EXPENSE')
    );

    if (isDirect) {
      let actualPaidOrCollected = 0;
      if (!txToDelete.dueDate || txToDelete.settled) {
        actualPaidOrCollected = txToDelete.originalAmount !== undefined ? txToDelete.originalAmount : Math.abs(txToDelete.signedAmount);
      } else {
        const orig = txToDelete.originalAmount !== undefined ? txToDelete.originalAmount : Math.abs(txToDelete.signedAmount);
        if (Array.isArray(txToDelete.repaymentHistory) && txToDelete.repaymentHistory.length > 0) {
          actualPaidOrCollected = txToDelete.repaymentHistory.reduce((s, r) => s + (r.amount || 0), 0);
        } else if (Array.isArray(txToDelete.repayments) && txToDelete.repayments.length > 0) {
          actualPaidOrCollected = txToDelete.repayments.reduce((s, r) => s + (r.amount || 0), 0);
        } else if (txToDelete.remainingAmount !== undefined) {
          actualPaidOrCollected = Math.max(0, orig - txToDelete.remainingAmount);
        }
      }
      if (actualPaidOrCollected > 0) {
        const oldCashDelta = (txToDelete.flowType === 'EXPENSE' || txToDelete.signedAmount < 0) ? -actualPaidOrCollected : actualPaidOrCollected;
        const oldCashDeltaInWallet = convertBetweenCurrencies(oldCashDelta, txToDelete.originalCurrency || 'USD', effectiveWalletCurr);
        if (oldCashDeltaInWallet > 0) {
          return (walletCash - oldCashDeltaInWallet) < -0.001;
        }
      }
      return false;
    } else if (txToDelete.isDirectDebt && !txToDelete.settled) {
      if (txToDelete.signedAmount > 0 || txToDelete.flowType === 'THEY_GAVE_YOU') {
        const unrepaidAmt = txToDelete.remainingAmount !== undefined ? txToDelete.remainingAmount : (txToDelete.originalAmount || Math.abs(txToDelete.signedAmount));
        const txCashAmt = txToDelete.originalCurrency && unrepaidAmt !== undefined
          ? convertBetweenCurrencies(unrepaidAmt, txToDelete.originalCurrency, effectiveWalletCurr)
          : convertFromBase(unrepaidAmt, effectiveWalletCurr);
        return (walletCash - txCashAmt) < -0.001;
      }
    }
    return false;
  }, [txToDelete, walletCash, effectiveWalletCurr, activeSyncMode]);

  const deleteBlockedReason = useMemo(() => {
    if (!isDeleteBlocked || !txToDelete) return undefined;
    const isDirect = Boolean(
      !txToDelete.isRequestCashflow &&
      (txToDelete.isDirectCashflow || txToDelete.flowType === 'INCOME' || txToDelete.flowType === 'EXPENSE')
    );
    let txCashAmt = 0;
    if (isDirect) {
      let actualPaidOrCollected = 0;
      if (!txToDelete.dueDate || txToDelete.settled) {
        actualPaidOrCollected = txToDelete.originalAmount !== undefined ? txToDelete.originalAmount : Math.abs(txToDelete.signedAmount);
      } else {
        const orig = txToDelete.originalAmount !== undefined ? txToDelete.originalAmount : Math.abs(txToDelete.signedAmount);
        if (Array.isArray(txToDelete.repaymentHistory) && txToDelete.repaymentHistory.length > 0) {
          actualPaidOrCollected = txToDelete.repaymentHistory.reduce((s, r) => s + (r.amount || 0), 0);
        } else if (Array.isArray(txToDelete.repayments) && txToDelete.repayments.length > 0) {
          actualPaidOrCollected = txToDelete.repayments.reduce((s, r) => s + (r.amount || 0), 0);
        } else if (txToDelete.remainingAmount !== undefined) {
          actualPaidOrCollected = Math.max(0, orig - txToDelete.remainingAmount);
        }
      }
      txCashAmt = convertBetweenCurrencies(actualPaidOrCollected, txToDelete.originalCurrency || 'USD', effectiveWalletCurr);
    } else {
      const unrepaidAmt = txToDelete.remainingAmount !== undefined ? txToDelete.remainingAmount : (txToDelete.originalAmount || Math.abs(txToDelete.signedAmount));
      txCashAmt = txToDelete.originalCurrency && unrepaidAmt !== undefined
        ? convertBetweenCurrencies(unrepaidAmt, txToDelete.originalCurrency, effectiveWalletCurr)
        : convertFromBase(unrepaidAmt, effectiveWalletCurr);
    }
    const potentialRemaining = walletCash - txCashAmt;
    const formattedCurrent = formatRawInCurrency(walletCash, effectiveWalletCurr, isArabic);
    const formattedTxAmt = formatRawInCurrency(txCashAmt, effectiveWalletCurr, isArabic);
    const formattedDeficit = formatRawInCurrency(Math.abs(potentialRemaining), effectiveWalletCurr, isArabic);

    return isArabic
      ? `⛔ لا يمكن حذف هذه المعاملة (${formattedTxAmt}) لأن رصيد محفظتك المتبقي (${formattedCurrent}) غير كافٍ، وحذفها سيجعل الرصيد سالباً بعجز قدره (${formattedDeficit}). لحذفها، يجب أولاً تعديل أو حذف المصاريف والديون التي أُنفقت منها.`
      : `⛔ Cannot delete this transaction (${formattedTxAmt}) because your remaining wallet cash (${formattedCurrent}) is insufficient, and deleting it would result in a deficit of (${formattedDeficit}). To delete it, please first adjust or delete the expenses/debts spent from it.`;
  }, [isDeleteBlocked, txToDelete, walletCash, effectiveWalletCurr, isArabic]);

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

  // Deep-linking effect from notification clicks (matches both direct id and originalTxId for mirrored entries)
  useEffect(() => {
    if (highlightedTxId) {
      const matchedTx = (transactions || []).find(
        (t) => t && (t.id === highlightedTxId || t.originalTxId === highlightedTxId)
      );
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

  // Helper: Determine if a transaction has a specific due date/deadline
  const hasDueDate = (t: Transaction): boolean => {
    return typeof t.dueDate === 'string' && t.dueDate.trim().length > 0;
  };

  // Helper: Determine if a transaction is a genuine debt (not direct personal cashflow or direct income/expense)
  const isDebtTx = (t: Transaction): boolean => {
    return !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
  };

  // Helper: Determine if a transaction is a direct entry (direct personal cashflow or direct debt)
  const isOnlineDirectTx = (t: Transaction): boolean => {
    if (t.isRequestCashflow) return false;
    if (t.isDirectDebt || t.isDirectCashflow) return true;
    if (t.targetUsername || t.senderUsername || t.status === 'PENDING_APPROVAL') return false;
    return true;
  };

  const isOnlineRequestTx = (t: Transaction): boolean => {
    return !isOnlineDirectTx(t);
  };

  // Helper: Determine if a transaction is a dated expense (مصروف بأجل)
  const isDatedExpenseTx = (t: Transaction): boolean => {
    return t.flowType === 'EXPENSE' && hasDueDate(t);
  };

  // Helper: Determine if a transaction is a dated income (عائد بأجل)
  const isDatedIncomeTx = (t: Transaction): boolean => {
    return t.flowType === 'INCOME' && hasDueDate(t);
  };

  // Helper: Determine if a transaction is a confirmed/direct undated cashflow (مصروف أو عائد من دون أجل ومؤكد/مباشر)
  const isUndatedConfirmedCashflow = (t: Transaction): boolean => {
    if (!t || t.status === 'REJECTED' || t.status === 'PENDING_APPROVAL' || t.status === 'PENDING') return false;
    if (isDebtTx(t)) return false;
    if (hasDueDate(t)) return false;
    return t.flowType === 'INCOME' || t.flowType === 'EXPENSE' || Boolean(t.isDirectCashflow);
  };

  // Helper: Direct undated cashflows (Contacts) remain editable even though cash settles immediately
  const isEditableDirectUndatedCashflow = (t: Transaction): boolean =>
    !t.isRequestCashflow &&
    !hasDueDate(t) &&
    !isDebtTx(t) &&
    (Boolean(t.isDirectCashflow) || t.flowType === 'INCOME' || t.flowType === 'EXPENSE');

  // Helper: Determine if any transaction is settled (مسددة ومكتملة)
  const isTransactionSettled = (t: Transaction): boolean => {
    if (!t || t.status === 'REJECTED') return false;
    if (t.status === 'PENDING_APPROVAL' || t.status === 'PENDING') return false;
    if (t.settled === true) return true;
    if (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0) return true;

    // For debts: if not marked settled or remaining <= 0, it is unsettled
    if (isDebtTx(t)) return false;

    // For dated cashflows (expenses or income with due date): if not marked settled, it is unsettled
    if (hasDueDate(t)) return false;

    // Immediate/confirmed undated cashflows (Expenses & Income, both Friends & Contacts)
    // settle cash upon completion and must always classify as settled (regardless of legacy settled: false/undefined)
    return true;
  };

  // Helper: Determine if any transaction is active and unsettled (غير مسددة بعد)
  const isTransactionUnsettled = (t: Transaction): boolean => {
    if (!t || t.status === 'REJECTED' || t.status === 'PENDING_APPROVAL' || t.status === 'PENDING') return false;
    return !isTransactionSettled(t);
  };

  // Helper: Determine if transaction has passed its due date
  const hasDueDatePassed = (t: Transaction, now = Date.now()): boolean => {
    if (!hasDueDate(t)) return false;
    const dueTime = new Date(t.dueDate!).getTime();
    return !isNaN(dueTime) && dueTime < now;
  };

  // Helper: Determine if an active unsettled transaction with a due date is overdue (متأخرة عن وقتها)
  const isOverdueTx = (t: Transaction, now = Date.now()): boolean => {
    return isTransactionUnsettled(t) && hasDueDatePassed(t, now);
  };

  // Helper: Determine if a settled transaction had an overdue due date
  const isSettledOverdueTx = (t: Transaction, now = Date.now()): boolean => {
    return isTransactionSettled(t) && hasDueDatePassed(t, now);
  };

  // Helper: Determine if a transaction is an unaccepted pending debt or request cashflow
  const isTxPending = (t: Transaction): boolean => {
    if (!t) return false;
    if (t.isDirectCashflow && !t.isRequestCashflow) return false;
    return (
      t.status === 'PENDING_APPROVAL' ||
      t.status === 'PENDING' ||
      t.pendingAmountModification?.status === 'PENDING'
    );
  };

  const baseOnlineTransactions = useMemo(
    () =>
      (transactions || []).filter((t) => {
        if (!t || !t.id || t.isArchived) return false;
        if (!isTransactionOnline(t)) return false;
        return true;
      }),
    [transactions]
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
      if (filterType === 'EXPENSE' && t.flowType !== 'EXPENSE') continue;
      if (filterType === 'INCOME' && t.flowType !== 'INCOME') continue;
      if (filterType === 'DEBIT' && (!isDebtTx(t) || t.signedAmount >= 0)) continue;
      if (filterType === 'CREDIT' && (!isDebtTx(t) || t.signedAmount <= 0)) continue;
      if (filterType === 'OVERDUE' && !isOverdueTx(t, now) && !isSettledOverdueTx(t, now)) continue;
      if (timingFilter === 'UNDATED' && hasDueDate(t)) continue;
      if (timingFilter === 'DATED' && !hasDueDate(t)) continue;
      if (selectedCurrencyFilter !== 'ALL') {
        const txCurr = t.originalCurrency || currencyCode;
        if (txCurr !== selectedCurrencyFilter) continue;
      }
      if (searchQuery.trim() && !matchesTransaction(t, searchQuery, lang)) continue;
      if (isOverdueOnly && filterType !== 'OVERDUE') {
        const isOver = debtSettlementFilter === 'SETTLED' ? isSettledOverdueTx(t, now) : isOverdueTx(t, now);
        if (!isOver) continue;
      }
      if (isTxPending(t)) {
        pending++;
      } else {
        all++;
        if (t.status === 'REJECTED') rejected++;
        else confirmed++;
      }
    }
    return { all, pending, confirmed, rejected };
  }, [baseOnlineTransactions, activeSyncMode, sourceFilter, filterType, timingFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, currencyCode, searchQuery, lang]);

  // Counts for filter pills (excluding archived records; pending approvals appear when txStatusFilter === 'PENDING')
  const activeTransactions = useMemo(
    () =>
      baseOnlineTransactions.filter((t) => {
        if (txStatusFilter === 'PENDING') return isTxPending(t);
        if (txStatusFilter === 'CONFIRMED') return !isTxPending(t) && t.status !== 'REJECTED';
        if (txStatusFilter === 'REJECTED') return t.status === 'REJECTED';
        return !isTxPending(t);
      }),
    [baseOnlineTransactions, txStatusFilter]
  );
  const totalCount = activeTransactions.length;
  const totalExpensesCount = useMemo(
    () => activeTransactions.filter((t) => t.flowType === 'EXPENSE').length,
    [activeTransactions]
  );
  const totalIncomesCount = useMemo(
    () => activeTransactions.filter((t) => t.flowType === 'INCOME').length,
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
      if (filterType === 'EXPENSE') return tx.flowType === 'EXPENSE';
      if (filterType === 'INCOME') return tx.flowType === 'INCOME';
      if (filterType === 'DEBIT') return isDebtTx(tx) && tx.signedAmount < 0;
      if (filterType === 'CREDIT') return isDebtTx(tx) && tx.signedAmount > 0;
      if (filterType === 'OVERDUE') return isOverdueTx(tx, now) || isSettledOverdueTx(tx, now);
      return true; // 'ALL' or other
    });
  }, [activeTransactions, filterType]);

  // Dynamic live predictive sub-counts for the current category
  const subCounts = useMemo(() => {
    const now = Date.now();

    const scopedCategoryBase = categoryTransactions.filter((t) => {
      if (selectedCurrencyFilter !== 'ALL') {
        const txCurr = t.originalCurrency || currencyCode;
        if (txCurr !== selectedCurrencyFilter) return false;
      }
      if (searchQuery.trim() && !matchesTransaction(t, searchQuery, lang)) return false;
      return true;
    });

    const matchesOverdueIfActive = (t: Transaction): boolean => {
      if (!isOverdueOnly || filterType === 'OVERDUE') return true;
      return debtSettlementFilter === 'SETTLED' ? isSettledOverdueTx(t, now) : isOverdueTx(t, now);
    };

    // 1. Source counts (predictive: given current timing, settlement, overdue, currency, search)
    const afterTimingAndSettlement = scopedCategoryBase.filter((t) => {
      if (timingFilter === 'UNDATED' && hasDueDate(t)) return false;
      if (timingFilter === 'DATED' && !hasDueDate(t)) return false;
      if (debtSettlementFilter === 'UNSETTLED' && !isTransactionUnsettled(t)) return false;
      if (debtSettlementFilter === 'SETTLED' && !isTransactionSettled(t)) return false;
      if (!matchesOverdueIfActive(t)) return false;
      return true;
    });
    const sourceAll = afterTimingAndSettlement.length;
    const sourceDirect = afterTimingAndSettlement.filter((t) => isOnlineDirectTx(t)).length;
    const sourceRequest = afterTimingAndSettlement.filter((t) => isOnlineRequestTx(t)).length;

    // Filtered by current sourceFilter
    const afterSource = scopedCategoryBase.filter((t) => {
      if (activeSyncMode === 'ONLINE') {
        if (sourceFilter === 'DIRECT') return isOnlineDirectTx(t);
        if (sourceFilter === 'REQUEST') return isOnlineRequestTx(t);
      }
      return true;
    });

    // 2. Timing counts (predictive: given current source, settlement, overdue)
    const afterSourceAndSettlement = afterSource.filter((t) => {
      if (debtSettlementFilter === 'UNSETTLED' && !isTransactionUnsettled(t)) return false;
      if (debtSettlementFilter === 'SETTLED' && !isTransactionSettled(t)) return false;
      if (!matchesOverdueIfActive(t)) return false;
      return true;
    });
    const timingAll = afterSourceAndSettlement.length;
    const timingUndated = afterSourceAndSettlement.filter((t) => !hasDueDate(t)).length;
    const timingDated = afterSourceAndSettlement.filter((t) => hasDueDate(t)).length;

    // 3. Status counts (predictive: given current source, timing, overdue)
    const afterTiming = afterSource.filter((t) => {
      if (timingFilter === 'UNDATED') return !hasDueDate(t);
      if (timingFilter === 'DATED') return hasDueDate(t);
      return true;
    });
    const afterTimingAndOverdue = afterTiming.filter(matchesOverdueIfActive);

    const statusAll = afterTimingAndOverdue.length;
    const statusUnsettled = afterTimingAndOverdue.filter((t) => isTransactionUnsettled(t)).length;
    const statusSettled = afterTimingAndOverdue.filter((t) => isTransactionSettled(t)).length;

    // 4. Overdue count (predictive: given current source, timing, and settlement)
    const overdueCount = afterTiming.filter((t) => {
      if (debtSettlementFilter === 'SETTLED') return isSettledOverdueTx(t, now);
      return isOverdueTx(t, now);
    }).length;

    return {
      sourceAll,
      sourceDirect,
      sourceRequest,
      timingAll,
      timingUndated,
      timingDated,
      statusAll,
      statusUnsettled,
      statusSettled,
      overdueCount,
    };
  }, [categoryTransactions, filterType, sourceFilter, timingFilter, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, currencyCode, searchQuery, lang, activeSyncMode]);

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
  const isSettlementFilterVisible = useMemo(() => {
    // 0. Pending or rejected transactions do not have settled/unsettled lifecycle states
    if (txStatusFilter === 'PENDING' || txStatusFilter === 'REJECTED') {
      return false;
    }

    // 1. 'ALL' and Debts ('DEBIT' / 'CREDIT') always include debts with settlement status
    // (including DIRECT + UNDATED, because direct local debts can be undated and unsettled/settled)
    if (filterType === 'ALL' || filterType === 'DEBIT' || filterType === 'CREDIT') {
      return true;
    }

    // 2. When 'بأجل' (DATED) is selected, any dated transaction has a settlement status (paid or unpaid)
    if (timingFilter === 'DATED') {
      return true;
    }

    // 3. When 'من دون أجل' (UNDATED) is selected for EXPENSE or INCOME, all records are immediate cash
    if (timingFilter === 'UNDATED') {
      return false;
    }

    // 4. When timingFilter === 'ALL' for EXPENSE or INCOME: only show settlement if there are dated transactions in the active source
    const scopedCategory = categoryTransactions.filter((t) => {
      if (sourceFilter === 'DIRECT') return isOnlineDirectTx(t);
      if (sourceFilter === 'REQUEST') return isOnlineRequestTx(t);
      return true;
    });
    return scopedCategory.some((t) => hasDueDate(t));
  }, [filterType, timingFilter, sourceFilter, txStatusFilter, categoryTransactions]);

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

  // Filtered transactions (excluding archived transactions)
  const filteredTransactions = useMemo(() => {
    const now = Date.now();
    return activeTransactions.filter((tx) => {
      // 1. Primary Category Filter
      if (filterType === 'EXPENSE' && tx.flowType !== 'EXPENSE') return false;
      if (filterType === 'INCOME' && tx.flowType !== 'INCOME') return false;
      if (filterType === 'DEBIT' && (!isDebtTx(tx) || tx.signedAmount >= 0)) return false;
      if (filterType === 'CREDIT' && (!isDebtTx(tx) || tx.signedAmount <= 0)) return false;
      if (filterType === 'OVERDUE') {
        const isOver = debtSettlementFilter === 'SETTLED' ? isSettledOverdueTx(tx, now) : isOverdueTx(tx, now);
        if (!isOver) return false;
      }

      // Legacy direct filterType compatibility
      if (filterType === 'EXPENSE_REQUEST' && (!tx.isRequestCashflow || tx.flowType !== 'EXPENSE')) return false;
      if (filterType === 'EXPENSE_LOCAL' && (tx.isRequestCashflow || tx.flowType !== 'EXPENSE')) return false;
      if (filterType === 'INCOME_REQUEST' && (!tx.isRequestCashflow || tx.flowType !== 'INCOME')) return false;
      if (filterType === 'INCOME_LOCAL' && (tx.isRequestCashflow || tx.flowType !== 'INCOME')) return false;
      if (filterType === 'EXPENSE_DATED' && !isDatedExpenseTx(tx)) return false;
      if (filterType === 'INCOME_DATED' && !isDatedIncomeTx(tx)) return false;
      if (filterType === 'DATED_LENT' && (!isDebtTx(tx) || tx.signedAmount >= 0 || !hasDueDate(tx))) return false;
      if (filterType === 'DATED_BORROWED' && (!isDebtTx(tx) || tx.signedAmount <= 0 || !hasDueDate(tx))) return false;

      // 2. Source Sub-Filter (ONLINE mode: Direct vs Requests)
      if (activeSyncMode === 'ONLINE') {
        if (sourceFilter === 'DIRECT' && !isOnlineDirectTx(tx)) return false;
        if (sourceFilter === 'REQUEST' && !isOnlineRequestTx(tx)) return false;
      }

      // 3. Timing Sub-Filter (Undated vs Dated)
      if (timingFilter === 'UNDATED' && hasDueDate(tx)) return false;
      if (timingFilter === 'DATED' && !hasDueDate(tx)) return false;

      // 4. Settlement Status Sub-Filter (when visible and UNSETTLED or SETTLED)
      if (isSettlementFilterVisible) {
        if (debtSettlementFilter === 'UNSETTLED') {
          if (!isTransactionUnsettled(tx)) return false;
        } else if (debtSettlementFilter === 'SETTLED') {
          if (!isTransactionSettled(tx)) return false;
        }
      }

      // 5. Smart Overdue Toggle check (for filters supporting due dates or when enabled)
      if (isOverdueOnly && filterType !== 'OVERDUE') {
        if (debtSettlementFilter === 'SETTLED') {
          if (!isSettledOverdueTx(tx, now)) return false;
        } else {
          if (!isOverdueTx(tx, now)) return false;
        }
      }

      if (selectedCurrencyFilter !== 'ALL') {
        const txCurr = tx.originalCurrency || currencyCode;
        if (txCurr !== selectedCurrencyFilter) return false;
      }

      if (searchQuery.trim()) {
        if (!matchesTransaction(tx, searchQuery, lang)) {
          return false;
        }
      }

      return true;
    }).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [activeTransactions, filterType, sourceFilter, timingFilter, isSettlementFilterVisible, debtSettlementFilter, isOverdueOnly, selectedCurrencyFilter, searchQuery, lang, currencyCode, activeSyncMode]);

  // Dynamic net balance for filtered results
  const filteredNetBalance = useMemo(() => {
    return filteredTransactions.reduce((acc, tx) => {
      if (tx.status === 'REJECTED') return acc;
      if (isDebtTx(tx) || hasDueDate(tx)) {
        if (isTransactionSettled(tx)) return acc;
        const rem = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount || 0));
        const remUSD = convertToBase(rem, tx.originalCurrency || 'USD');
        return acc + (tx.signedAmount >= 0 ? remUSD : -remUSD);
      }
      return acc + (tx.signedAmount || 0);
    }, 0);
  }, [filteredTransactions]);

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
  };

  useEffect(() => {
    if (externalEditingTx) {
      handleStartEditPending(externalEditingTx);
      onClearExternalEditingTx?.();
    }
  }, [externalEditingTx, onClearExternalEditingTx]);

  const handleSaveEditPending = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPendingTx) return;
    const isEditingDirect = Boolean(
      editingPendingTx.isDirectDebt ||
      (!editingPendingTx.isRequestCashflow && editingPendingTx.isDirectCashflow) ||
      (!editingPendingTx.isRequestCashflow && (editingPendingTx.flowType === 'INCOME' || editingPendingTx.flowType === 'EXPENSE'))
    );
    const isPendingLimit = editingPendingTx.status === 'PENDING_APPROVAL' && getPendingEditCountInLast24Hours(editingPendingTx) >= 3;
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
    if (isPendingLimit || isDatedNegLimit) {
      setEditError(getUnifiedLimitReachedMessage(isArabic));
      return;
    }
    const cleanAmt = normalizeDigits(editAmount);
    const numAmt = Number(cleanAmt);
    if (isNaN(numAmt) || numAmt < 0.05) {
      setEditError(
        isArabic
          ? '⛔ خطأ: لا يمكن تسجيل معاملة بمبلغ أقل من 0.05 بأي عملة!'
          : '⛔ Error: Transaction amount cannot be less than 0.05 in any currency!'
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
      if (remAfter > 0.0001 && remAfter < 0.0499) {
        setEditError(
          isArabic
            ? `⛔ خطأ: المبلغ الجديد يترك رصيداً متبقياً (${remAfter} ${editCurrency}) وهو أقل من 0.05. يرجى ضبط المبلغ ليساوي المسدد (${actualRepaid} ${editCurrency}) لإغلاق الدين أو رفعه ليصبح المتبقي 0.05 على الأقل.`
            : `⛔ Error: The new amount leaves a remaining balance (${remAfter} ${editCurrency}) below 0.05. Please set it equal to the paid amount (${actualRepaid} ${editCurrency}) to close the debt, or raise it so at least 0.05 remains.`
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

    onEditPendingTransaction?.(editingPendingTx, {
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
    setEditError(null);
    setEditingPendingTx(null);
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

    filteredTransactions.forEach((tx) => {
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
  }, [filteredTransactions, isArabic, t]);

  const handleShareReceipt = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
    const interp = interpretTransaction(tx.contactName, tx.signedAmount, currencyCode, isArabic, tx.flowType);
    const dateFormatted = formatLocalDate(tx.date, isArabic);
    const paymentPhrase = getPaymentMethodPhrase(tx.flowType || (tx.signedAmount >= 0), tx.originalCurrency || 'USD', isArabic);
    const text = isArabic
      ? `*إيصال FairShare*\n👤 الاسم / الجهة: ${tx.contactName}\n📝 التفاصيل: "${interp.humanReadablePhrase}"\n💵 الحركة: ${paymentPhrase}\n📅 التاريخ: ${dateFormatted}\n🏷️ الفئة: ${translateCategory(tx.category, 'ar')}\n${tx.note ? `💬 ملاحظة: ${translateServerMessage(tx.note, 'ar')}\n` : ''}عبر تطبيق FairShare`
      : `*FairShare Receipt*\n👤 Name / Source: ${tx.contactName}\n📝 Details: "${interp.humanReadablePhrase}"\n💵 Movement: ${paymentPhrase}\n📅 Date: ${dateFormatted}\n🏷️ Category: ${translateCategory(tx.category, 'en')}\n${tx.note ? `💬 Note: ${translateServerMessage(tx.note, 'en')}\n` : ''}via FairShare App`;

    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedTxId(tx.id);
      setTimeout(() => setCopiedTxId(null), 2000);
    }
  };

  const handleDeleteClick = (tx: Transaction, e: React.MouseEvent) => {
    e.stopPropagation();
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
              {t.cancel}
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
        {Object.keys(groupedTransactions).length === 0 ? (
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
                  const isDirect = !!tx.isDirectCashflow;
                  const isIncome = tx.flowType === 'INCOME';
                  const isDirectCashflow = Boolean(tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE');
                  const isActualExpense = tx.flowType === 'EXPENSE' || (isDirectCashflow && (tx.signedAmount ?? 0) < 0);
                  const isActualIncome = tx.flowType === 'INCOME' || (isDirectCashflow && (tx.signedAmount ?? 0) > 0);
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
                      onClick={() => toggleExpandTx(tx.id)}
                      className={`group relative bg-white dark:bg-[#121721]/80 hover:bg-slate-50/80 dark:hover:bg-[#121721] border rounded-2xl transition-all shadow-xs cursor-pointer overflow-hidden ${
                        pulsingTxId === tx.id
                          ? 'border-emerald-500 ring-2 ring-emerald-500/30'
                          : isExpanded
                          ? 'border-slate-300 dark:border-zinc-700 ring-1 ring-slate-200 dark:ring-zinc-700/30'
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

                              {tx.note && !isExpanded && (
                                <p className="text-[11px] text-slate-500 dark:text-zinc-400 italic line-clamp-1 mt-0.5">
                                  <bdi>"{translateServerMessage(tx.note, lang)}"</bdi>
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Right: Amount Badge & Expand Chevron */}
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {(() => {
                              const isDebtOrDatedSettled = Boolean(tx.settled) && !isUndatedConfirmedCashflow(tx);
                              const isPartiallyRepaid = !tx.settled &&
                                tx.status !== 'REJECTED' &&
                                tx.remainingAmount !== undefined &&
                                tx.remainingAmount < (tx.originalAmount ?? Math.abs(tx.signedAmount));
                              const isStruckThrough = isDebtOrDatedSettled || isPartiallyRepaid;

                              return (
                                <div className="flex flex-col items-center flex-shrink-0 text-center">
                                  <div
                                    className={`px-2.5 py-1 rounded-xl font-mono text-xs font-bold flex items-center gap-1 border shadow-xs tabular-nums ${
                                      tx.status === 'REJECTED'
                                        ? 'bg-slate-100 text-slate-400 border-slate-200 line-through decoration-[1px] decoration-current/35 dark:bg-slate-800 dark:text-slate-500'
                                        : isDebtOrDatedSettled
                                        ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:text-emerald-400 dark:border-emerald-500/30'
                                        : isGreenItem
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                                        : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                                    }`}
                                  >
                                    {isDebtOrDatedSettled ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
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
                                  : (isArabic ? 'اتفاق السداد: سعر الصرف وقت السداد الفعلي' : 'Settlement Agreement: Exchange rate on actual payment day')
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
                                  <Clock className="w-2.5 h-2.5 animate-pulse" />
                                  <span>{isArabic ? 'بانتظار التأكيد' : 'Awaiting Confirmation'}</span>
                                </span>
                              )}
                              {tx.status === 'CONFIRMED' && !tx.isDirectDebt && !tx.isDirectCashflow && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>{isArabic ? 'موثق أونلاين' : 'Verified Online'}</span>
                                </span>
                              )}
                              {tx.isRequestCashflow && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 dark:text-blue-300 bg-blue-500/15 border border-blue-500/30 px-2 py-0.5 rounded-md">
                                  <span>📩</span>
                                  <span>{isArabic ? 'طلب متبادل (غير دين)' : 'Peer Request (Non-debt)'}</span>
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
                          {(tx.settled || isUndatedConfirmedCashflow(tx)) && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              <span>{isArabic ? 'مسدد بالكامل ✓' : 'Settled in full ✓'}</span>
                            </span>
                          )}

                          {tx.status === 'REJECTED' && (() => {
                            const myClean = (currentUsername || '').replace(/^@+/, '').toLowerCase();
                            const rejectedClean = (tx.rejectedBy || '').replace(/^@+/, '').toLowerCase();
                            const canceledClean = (tx.canceledBy || '').replace(/^@+/, '').toLowerCase();
                            const senderClean = (tx.senderUsername || '').replace(/^@+/, '').toLowerCase();
                            const isCancellation = Boolean(
                              canceledClean ||
                              (tx.rejectionReason && (tx.rejectionReason.includes('ملغاة') || tx.rejectionReason.toLowerCase().includes('cancel')))
                            );
                            const wasCancelledByMe = isCancellation && (canceledClean === myClean || senderClean === myClean);
                            const wasRejectedByMe = !isCancellation && rejectedClean === myClean;
                            const wasCancelledBySender = isCancellation && !wasCancelledByMe;

                            let badgeText = isArabic ? 'مرفوضة' : 'Rejected';
                            if (wasCancelledByMe) {
                              badgeText = isArabic ? 'ملغاة من قِبلك' : 'Cancelled by you';
                            } else if (wasCancelledBySender) {
                              badgeText = isArabic ? 'ملغاة من المرسل' : 'Cancelled by sender';
                            } else if (wasRejectedByMe) {
                              badgeText = isArabic ? 'مرفوضة من قِبلك' : 'Rejected by you';
                            } else {
                              badgeText = isArabic ? 'مرفوضة من الطرف الآخر' : 'Rejected by counterparty';
                            }

                            return (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-md">
                                <XCircle className="w-2.5 h-2.5" />
                                <span>{badgeText}</span>
                              </span>
                            );
                          })()}

                          {/* Extension Badge if Present */}
                          {tx.dueDate && !tx.settled && tx.status !== 'REJECTED' && (() => {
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

                        {/* Interactive Countdown & Urgency Strip (Green / Yellow / Pulsing Red) */}
                        {tx.dueDate && !tx.settled && (() => {
                          const dueInfo = getRemainingTimeText(tx.dueDate, isArabic);
                          const dateFormatted = new Date(tx.dueDate).toLocaleDateString(
                            isArabic ? 'ar-SA' : 'en-US',
                            { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                          );
                          return (
                            <div className={`mt-1.5 px-3 py-1.5 rounded-xl border flex items-center justify-between text-xs font-semibold ${
                              dueInfo.isOverdue
                                ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-400 animate-pulse ring-1 ring-rose-500/20'
                                : dueInfo.diffMs < 24 * 3600 * 1000
                                ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400'
                                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                            }`}>
                              <span className="flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 flex-shrink-0" />
                                <span>{dueInfo.text}</span>
                              </span>
                              <span className="text-[10px] font-mono opacity-85">{dateFormatted}</span>
                            </div>
                          );
                        })()}

                      </div>


                      {/* PENDING DEBT EXTENSION ACTION BANNER */}
                      {!tx.isDirectCashflow && !isTransactionImmutableHistoryRecord(tx) && tx.pendingExtension?.status === 'PENDING' && !tx.settled && (() => {
                        const isCreditor = tx.isRequestCashflow
                          ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
                          : tx.signedAmount < 0; // they owe you -> YOU are the creditor
                        const requestedDateFormatted = new Date(tx.pendingExtension.newDueDate).toLocaleDateString(
                          isArabic ? 'ar-SA' : 'en-US',
                          { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                        );

                        if (isCreditor) {
                          // Avoid rendering incoming pending extension twice when PendingOnlineBanner is already displaying it at the top of the page
                          if ((activeSyncMode ?? 'ONLINE') === 'ONLINE' && tx.pendingExtension.requestedBy) {
                            return null;
                          }
                          return (
                            <div className="mx-3.5 mb-3 p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-between gap-2 flex-wrap animate-in fade-in duration-150">
                              <div className="flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300 font-semibold min-w-0">
                                <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
                                <span className="break-words">
                                  {isArabic
                                    ? `طلب تمديد مهلة الدين حتى ${requestedDateFormatted}${tx.pendingExtension.reason ? ` ("${tx.pendingExtension.reason}")` : ''}`
                                    : `Debt extension requested until ${requestedDateFormatted}${tx.pendingExtension.reason ? ` ("${tx.pendingExtension.reason}")` : ''}`}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAcceptExtension?.(tx.id);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1 shadow-xs transition-all cursor-pointer active:scale-95"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>{isArabic ? 'قبول التمديد' : 'Accept Extension'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRejectExtension?.(tx.id);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-semibold text-xs transition-all cursor-pointer active:scale-95"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>{isArabic ? 'رفض' : 'Reject'}</span>
                                </button>
                              </div>
                            </div>
                          );
                        }

                        return (
                          <div className="mx-3.5 mb-3 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-2 animate-in fade-in duration-150">
                            <Clock className="w-3.5 h-3.5 text-amber-500 animate-pulse flex-shrink-0" />
                            <span className="text-xs text-amber-800 dark:text-amber-200 font-medium">
                              {isArabic
                                ? `تم إرسال طلب تمديد الأجل حتى ${requestedDateFormatted} وبانتظار موافقة الدائن`
                                : `Deadline extension request sent until ${requestedDateFormatted} and awaiting creditor approval`}
                            </span>
                          </div>
                        );
                      })()}

                      {/* PENDING DEBT AMOUNT MODIFICATION ACTION BANNER */}
                      {!tx.isDirectCashflow && !isTransactionImmutableHistoryRecord(tx) && tx.pendingAmountModification?.status === 'PENDING' && !tx.settled && (() => {
                        const pm = tx.pendingAmountModification!;
                        const cleanMyUser = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                        const cleanRequester = (pm.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
                        const isRequester = Boolean(cleanMyUser && cleanRequester && cleanMyUser === cleanRequester);
                        const isIncrease = pm.deltaAmount > 0;

                        if (isRequester) {
                          return (
                            <div className="mx-3.5 mb-3 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-2 flex-wrap animate-in fade-in duration-150">
                              <div className="flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-200 font-semibold min-w-0">
                                <Clock className="w-3.5 h-3.5 text-amber-500 animate-pulse flex-shrink-0" />
                                <span className="break-words">
                                  {isArabic
                                    ? `طلب تعديل المبلغ (${pm.previousAmount} ← ${pm.newAmount} ${pm.currency}) قيد انتظار موافقة الطرف الآخر`
                                    : `Modification request (${pm.previousAmount} -> ${pm.newAmount} ${pm.currency}) awaiting counterparty approval`}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRespondDebtModification?.(tx, 'CANCEL');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-semibold text-xs transition-all cursor-pointer flex items-center gap-1 flex-shrink-0"
                              >
                                <XCircle className="w-3 h-3" />
                                <span>{isArabic ? 'سحب الطلب' : 'Withdraw Request'}</span>
                              </button>
                            </div>
                          );
                        }

                        // Avoid rendering incoming pending modification twice when PendingOnlineBanner is already displaying it at the top of the page
                        if (activeSyncMode === 'ONLINE') {
                          return null;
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

                        return (
                          <div className="mx-3.5 mb-3 p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 flex flex-col gap-2.5 animate-in fade-in duration-150">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                              <div className="flex items-start gap-2 text-xs text-blue-800 dark:text-blue-200 font-semibold min-w-0">
                                <Edit2 className="w-4 h-4 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
                                <div className="space-y-0.5">
                                  <p>
                                    {isArabic
                                      ? tx.isRequestCashflow
                                        ? `طلب ${isIncrease ? 'زيادة' : 'تخفيض'} مبلغ المعاملة بأجل من @${cleanRequester}: (${pm.previousAmount} ← ${pm.newAmount} ${pm.currency})`
                                        : `طلب ${isIncrease ? 'زيادة' : 'تخفيض'} مبلغ الدين من @${cleanRequester}: (${pm.previousAmount} ← ${pm.newAmount} ${pm.currency})`
                                      : `${tx.isRequestCashflow ? 'Dated transaction' : 'Debt'} amount ${isIncrease ? 'increase' : 'decrease'} request from @${cleanRequester}: (${pm.previousAmount} -> ${pm.newAmount} ${pm.currency})`}
                                  </p>
                                  {pm.reason && (
                                    <p className="text-[11px] font-normal text-slate-600 dark:text-zinc-400">
                                      {isArabic ? `السبب/الملاحظة: "${pm.reason}"` : `Reason/Note: "${pm.reason}"`}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 flex-shrink-0 self-end sm:self-center">
                                <button
                                  type="button"
                                  disabled={isInsufficientWalletForAccept}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRespondDebtModification?.(tx, 'ACCEPT');
                                  }}
                                  className={`px-2.5 py-1.5 rounded-lg text-white font-bold text-xs flex items-center gap-1 shadow-xs transition-all ${
                                    isInsufficientWalletForAccept
                                      ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                                      : 'bg-emerald-600 hover:bg-emerald-500 cursor-pointer active:scale-95'
                                  }`}
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>{isArabic ? 'قبول' : 'Accept'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onRespondDebtModification?.(tx, 'REJECT');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-semibold text-xs transition-all cursor-pointer active:scale-95"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>{isArabic ? 'رفض' : 'Reject'}</span>
                                </button>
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
                          </div>
                        );
                      })()}

                      {/* INLINE EXPANDED DETAILS */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 border-t border-slate-200/90 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-[#0E1117] space-y-2.5 animate-in fade-in-50 duration-150">


                          {/* REJECTED TRANSACTION DETAIL BOX */}
                          {tx.status === 'REJECTED' && (
                            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 space-y-1 shadow-xs">
                              <div className="flex items-center gap-1.5 font-bold text-xs">
                                <XCircle className="w-4 h-4 text-rose-500 flex-shrink-0" />
                                <span>{isArabic ? 'المعاملة مرفوضة رسمياً من الطرفين' : 'Transaction Officially Rejected by Both Parties'}</span>
                              </div>
                              {tx.rejectionReason && (
                                <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">
                                  {isArabic ? 'سبب الرفض:' : 'Rejection Reason:'} "{translateServerMessage(tx.rejectionReason, lang)}"
                                </p>
                              )}
                              {tx.confirmedBy && (
                                <p className="text-[10px] text-rose-500/80 font-mono">
                                  {(() => {
                                    const cleanActor = String(tx.confirmedBy || '').replace(/^@+/, '').trim();
                                    const actorText =
                                      tx.isDeletedPeerSnapshot ||
                                      cleanActor === 'حساب محذوف' ||
                                      cleanActor.toLowerCase() === 'deleted account'
                                        ? (isArabic ? 'حساب محذوف' : 'Deleted Account')
                                        : `@${cleanActor}`;
                                    return isArabic ? `رُفِضت بواسطة: ${actorText}` : `Rejected by: ${actorText}`;
                                  })()}
                                </p>
                              )}
                            </div>
                          )}

                          {/* Note / Memo if present */}
                          {tx.note && (
                            <div className="flex items-start gap-2 text-xs text-slate-700 dark:text-zinc-300 p-2.5 rounded-xl bg-white dark:bg-[#13161F]/70 border border-slate-200 dark:border-zinc-800/70 shadow-xs">
                              <FileText className="w-4 h-4 text-slate-500 dark:text-zinc-400 flex-shrink-0 mt-0.5" />
                              <div>
                                <span className="text-slate-500 dark:text-zinc-400 text-[11px] block font-semibold">
                                  {isArabic ? 'الملاحظة المسجلة:' : 'Recorded Note:'}
                                </span>
                                <p className="text-slate-800 dark:text-zinc-200 break-words mt-0.5 leading-relaxed">
                                  {translateServerMessage(tx.note, lang)}
                                </p>
                              </div>
                            </div>
                          )}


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
                                  : (isArabic ? '📈 سعر الصرف وقت السداد الفعلي (سعر عائم)' : '📈 Exchange Rate on Actual Payment Day (Floating)')}
                              </span>
                            </div>
                          )}

                          {/* Debt & Dated Transaction Due Date / Deadline Details */}
                          {(!tx.isDirectCashflow || Boolean(tx.dueDate)) && !tx.settled && tx.signedAmount !== 0 && (
                            <div className="space-y-2 pt-1 border-t border-slate-200/80 dark:border-zinc-800/60">
                              {tx.dueDate ? (() => {
                                const dueInfo = getRemainingTimeText(tx.dueDate, isArabic);
                                const dateFormatted = new Date(tx.dueDate).toLocaleDateString(
                                  isArabic ? 'ar-SA' : 'en-US',
                                  { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
                                );
                                return (
                                  <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F]/70 border border-slate-200 dark:border-zinc-800/70 space-y-1.5 shadow-xs">
                                    <div className="flex items-center justify-between text-xs">
                                      <span className="text-slate-500 dark:text-zinc-400 font-medium flex items-center gap-1">
                                        <Calendar className="w-3.5 h-3.5 text-amber-500" />
                                        <span>
                                          {tx.flowType === 'EXPENSE' || (isDirect && tx.signedAmount < 0)
                                            ? (isArabic ? 'أجل استحقاق المصروف:' : 'Expense Due Date:')
                                            : tx.flowType === 'INCOME' || (isDirect && tx.signedAmount > 0)
                                            ? (isArabic ? 'موعد استلام العائد:' : 'Income Expected Date:')
                                            : (isArabic ? 'أجل استحقاق الدين:' : 'Debt Due Date:')}
                                        </span>
                                      </span>
                                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${dueInfo.badgeColor}`}>
                                        {dueInfo.text}
                                      </span>
                                    </div>
                                    <div className="text-[11px] font-mono text-slate-700 dark:text-zinc-300">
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

                              {/* Debt Action Buttons: Extend Time & Professional Reminder & Creditor Actions */}
                              {!isTransactionImmutableHistoryRecord(tx) && !tx.settled && tx.status !== 'REJECTED' && !isTxPending(tx) && (() => {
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
                                  return null;
                                }

                                const isCreditorSide = tx.isRequestCashflow
                                  ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
                                  : tx.signedAmount < 0;

                                if (!isCreditorSide) {
                                  return null;
                                }

                                return (
                                  <div className="grid grid-cols-2 gap-2">
                                    {/* Professional Repayment Reminder for Bilateral Friend Debts & Dated Income Requests */}
                                    {(() => {
                                      const lastSent = tx.lastReminderSentAt ? new Date(tx.lastReminderSentAt).getTime() : 0;
                                      const cooldownMs = 24 * 60 * 60 * 1000;
                                      const isUnderCooldown = lastSent > 0 && Date.now() - lastSent < cooldownMs;
                                      const isReminderBlocked = (tx.reminderCount || 0) >= 3 || isUnderCooldown;

                                      return (
                                        <button
                                          type="button"
                                          disabled={isReminderBlocked}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (!isReminderBlocked) {
                                              if (onDirectSendReminder) {
                                                onDirectSendReminder(tx);
                                              } else if (onOpenReminderModal) {
                                                onOpenReminderModal(tx);
                                              }
                                            }
                                          }}
                                          title={
                                            isReminderBlocked
                                              ? getUnifiedLimitReachedMessage(isArabic)
                                              : (isArabic ? 'إرسال تذكير بالسداد للمدين مباشرة بضغطة واحدة' : 'Send repayment reminder directly to debtor with one click')
                                          }
                                          className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-xs transform-gpu select-none ${
                                            isReminderBlocked
                                              ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border border-slate-200 dark:border-zinc-700 opacity-60 cursor-not-allowed'
                                              : 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/30 cursor-pointer active:scale-95'
                                          }`}
                                        >
                                          <Bell className="w-3.5 h-3.5" />
                                          <span>{isArabic ? 'تذكير' : 'Remind'}</span>
                                        </button>
                                      );
                                    })()}

                                    {/* Creditor Unilateral Action: Forgive / Reduce (Regular Bilateral Friend Debts & Dated Deferred Income) */}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenDebtReductionModal?.(tx);
                                      }}
                                      className="py-2 px-3 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs"
                                    >
                                      <HeartHandshake className="w-4 h-4 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
                                      <span>
                                        {isArabic ? 'تنازل' : 'Waive'}
                                      </span>
                                    </button>
                                  </div>
                                );
                              })()}

                            </div>
                          )}

                          {/* Unified Modifications, Extensions & Payments Log ("سجل التعديلات وتمديد المهلة والدفع") - visible before & after full settlement across Direct & Requests */}
                          {(() => {
                            const repItems = Array.isArray(tx.repaymentHistory)
                              ? tx.repaymentHistory.map((rep, rIdx) => ({
                                  kind: 'REPAYMENT' as const,
                                  ts: new Date(rep.date || 0).getTime() || 0,
                                  order: rIdx,
                                  rep,
                                }))
                              : [];
                            const modItems = Array.isArray(tx.amountModificationHistory)
                              ? tx.amountModificationHistory.map((mod, mIdx) => ({
                                  kind: 'MODIFICATION' as const,
                                  ts: new Date(mod.modifiedAt || mod.requestedAt || 0).getTime() || 0,
                                  order: mIdx,
                                  mod,
                                }))
                              : [];
                            const extItems = Array.isArray(tx.extensionHistory)
                              ? tx.extensionHistory.map((ext, eIdx) => ({
                                  kind: 'EXTENSION' as const,
                                  ts: new Date(ext.extendedAt || 0).getTime() || 0,
                                  order: eIdx,
                                  ext,
                                }))
                              : [];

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
                                      const isRej = h.status === 'REJECTED' || Boolean(h.reason?.includes('مرفوض'));
                                      const isDirectExt = h.status === 'DIRECT';
                                      const showExtStatus = !isDirectTxForLog && !isDirectExt;
                                      const cleanExtActor = String(h.extendedBy || '').replace(/^@+/, '');
                                      const statusWord = isRej
                                        ? (isArabic ? 'مرفوضة' : 'Rejected')
                                        : (isArabic ? 'مقبولة' : 'Accepted');
                                      const extRowClasses = isRej
                                        ? 'p-2 rounded-lg bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-800/40 text-[10px] flex items-start justify-between gap-2'
                                        : 'p-2 rounded-lg bg-blue-50/80 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-800/40 text-[10px] flex items-start justify-between gap-2';
                                      const extBadgeClasses = isRej
                                        ? 'px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold'
                                        : 'px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300 font-bold';

                                      const newDueFormatted = h.newDueDate
                                        ? formatLocalDateTime(h.newDueDate, isArabic)
                                        : '';

                                      return (
                                        <div key={`ext-${h.extendedAt || uIdx}`} className={extRowClasses}>
                                          <div className="flex flex-col gap-0.5 min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="font-bold text-slate-800 dark:text-zinc-200">
                                                {isArabic
                                                  ? `📅 ${isRej ? 'طلب تمديد المهلة' : 'تم تمديد المهلة'}${newDueFormatted ? ` إلى ${newDueFormatted}` : ''}`
                                                  : `📅 ${isRej ? 'Extension request' : 'Deadline extended'}${newDueFormatted ? ` to ${newDueFormatted}` : ''}`}
                                              </span>
                                              {showExtStatus && (
                                                <span className={extBadgeClasses}>
                                                  {isRej ? '✕ ' : '✓ '}
                                                  {statusWord}
                                                </span>
                                              )}
                                            </div>
                                            {cleanExtActor && !isDirectTxForLog && (
                                              <span className="font-semibold text-slate-600 dark:text-zinc-400">
                                                {(cleanExtActor === 'حساب محذوف' || cleanExtActor.toLowerCase() === 'deleted account')
                                                  ? (isArabic ? 'حساب محذوف' : 'Deleted Account')
                                                  : `@${cleanExtActor}`}
                                              </span>
                                            )}
                                            {h.reason && !h.reason.includes('مرفوض') && (
                                              <span className="text-slate-600 dark:text-zinc-400 break-words">
                                                {isArabic ? `السبب: "${translateServerMessage(h.reason, lang)}"` : `Reason: "${translateServerMessage(h.reason, lang)}"`}
                                              </span>
                                            )}
                                          </div>
                                          <span className="font-mono text-[9px] text-slate-500 dark:text-zinc-400 flex items-center gap-1 flex-shrink-0" title={isArabic ? 'تاريخ ووقت تمديد المهلة بالتحديد' : 'Exact extension date & time'}>
                                            <Clock className="w-3 h-3 text-slate-400" />
                                            <span>{h.extendedAt ? formatLocalDateTime(h.extendedAt, isArabic) : ''}</span>
                                          </span>
                                        </div>
                                      );
                                    }

                                    const m = item.mod;
                                    const isPendingEditForTx = m.editKind === 'PENDING_REQUEST_EDIT';
                                    const isUnresolvedPendingEdit =
                                      isPendingEditForTx && tx.status === 'PENDING_APPROVAL';
                                    const isRej =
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
                                        : convertToBase(newNum, curr) < convertToBase(prevNum, prevCurr)
                                    );
                                    const isIncrease = amountOrCurrChanged && (
                                      prevCurr === curr
                                        ? newNum > prevNum
                                        : convertToBase(newNum, curr) > convertToBase(prevNum, prevCurr)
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

                                    const statusWord = isRej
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
                          {!isTransactionImmutableHistoryRecord(tx) && (!tx.isDirectCashflow || hasDueDate(tx)) && !tx.settled && tx.signedAmount !== 0 && tx.status !== 'REJECTED' && !isTxPending(tx) && (
                            <div className="pt-1">
                              {tx.pendingSettlement?.status === 'PENDING' ? (
                                <div className="w-full py-2.5 px-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs">
                                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                                  <span>{isArabic ? '⏳ طلب السداد قيد الانتظار' : '⏳ Settlement request pending'}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSettleSingleTransaction?.(tx);
                                  }}
                                  className="w-full py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer"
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

                                      const myUserClean = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
                                      const normVal = getNormalizedSignedAmount(tx, myUserClean);
                                      const isMoneyForMe = tx.isRequestCashflow
                                        ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
                                        : (normVal < 0 || (normVal === 0 && tx.flowType === 'YOU_PAID_THEM'));

                                      return isArabic
                                        ? isMoneyForMe
                                          ? 'تأكيد السداد'
                                          : 'طلب تأكيد السداد'
                                        : isMoneyForMe
                                        ? 'Confirm Settlement'
                                        : 'Request Settlement Confirmation';
                                    })()}
                                  </span>
                                </button>
                              )}
                            </div>
                          )}



                          {/* Extend Deadline Button for ALL Transactions (placed between Confirm Settlement and Edit Transaction) */}
                          {!isTransactionImmutableHistoryRecord(tx) && (!tx.isDirectCashflow || hasDueDate(tx)) && !tx.settled && tx.signedAmount !== 0 && tx.status !== 'REJECTED' && !isTxPending(tx) && (() => {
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

                            if (!isDirectTx && tx.pendingExtension?.status === 'PENDING' && !isCreditorSide) {
                              return (
                                <div className="pt-1">
                                  <div className="w-full py-2.5 px-3 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 font-bold text-xs flex items-center justify-center gap-1.5 opacity-80 cursor-not-allowed select-none">
                                    <Clock className="w-3.5 h-3.5" />
                                    <span>{isArabic ? 'طلب تمديد قيد الانتظار ⏳' : 'Extension Request Pending ⏳'}</span>
                                  </div>
                                </div>
                              );
                            }

                            return (
                              <div className="pt-1">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenExtendModal?.(tx);
                                  }}
                                  className="w-full py-2.5 px-3 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-95 shadow-xs"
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

                          {/* Edit / Request Edit Button for ALL Transactions (Hidden permanently after full settlement, or if confirmed undated request or immutable history) */}
                          {(() => {
                            if (isTransactionImmutableHistoryRecord(tx)) return null;
                            const isDirectUndatedCf = isEditableDirectUndatedCashflow(tx);
                            const isFullySettled = !isDirectUndatedCf && Boolean(
                              tx.settled === true || (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0)
                            );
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
                              ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
                              (!tx.targetUsername && !tx.senderUsername) ||
                              tx.contactId?.startsWith('c-local-') ||
                              tx.contactId?.startsWith('c-online-local-')
                            );

                            const isPendingRequestCashflow = Boolean(tx.isRequestCashflow && tx.status === 'PENDING_APPROVAL');
                            const myClean = String(currentUsername || '').toLowerCase().replace(/^@+/, '');
                            const isSenderOfPending = isPendingRequestCashflow && (!tx.targetUsername || cleanUsername(tx.targetUsername) !== myClean);
                            const isUnsettledDatedRequest = Boolean(
                              tx.isRequestCashflow &&
                              tx.dueDate &&
                              tx.status === 'CONFIRMED' &&
                              tx.pendingAmountModification?.status !== 'PENDING' &&
                              !isFullySettled
                            );

                            const canEditDirect = Boolean(
                              (tx.isDirectCashflow && !tx.isRequestCashflow) ||
                              ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !tx.isRequestCashflow) ||
                              Boolean(tx.isDirectDebt) ||
                              isSenderOfPending ||
                              (isUnsettledDatedRequest && isDirectTx)
                            );

                            if (canEditDirect) {
                              const isCardEditLimitReached = Boolean(
                                (isSenderOfPending && getPendingEditCountInLast24Hours(tx) >= 3) ||
                                (isUnsettledDatedRequest && getNegotiationCountInLast24Hours(tx) >= 3)
                              );

                              return (
                                <div className="pt-1 space-y-1.5">
                                  <button
                                    type="button"
                                    disabled={isCardEditLimitReached}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!isCardEditLimitReached) handleStartEditPending(tx);
                                    }}
                                    title={isCardEditLimitReached ? getUnifiedLimitReachedMessage(isArabic) : undefined}
                                    className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all ${
                                      isCardEditLimitReached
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
                              tx.status !== 'REJECTED' &&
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
                                  disabled={isMaxNegotiations}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isMaxNegotiations) return;
                                    if (onOpenNegotiateModal) {
                                      onOpenNegotiateModal(tx);
                                    } else {
                                      handleStartEditPending(tx);
                                    }
                                  }}
                                  title={isMaxNegotiations ? getUnifiedLimitReachedMessage(isArabic) : undefined}
                                  className={`w-full py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                                    isMaxNegotiations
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
                            const isConfirmedRequest = Boolean(
                              tx.isRequestCashflow && (tx.status === 'CONFIRMED' || tx.isImmutable)
                            );
                            const isDirectCashflow = Boolean(
                              (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !tx.isRequestCashflow
                            );
                            const isDirectDebtOnly = Boolean(tx.isDirectDebt);
                            const myClean = String(currentUsername || '').toLowerCase().replace(/^@+/, '');
                            const isPending = tx.status === 'PENDING_APPROVAL';
                            const isSenderOfPending = isPending && (!tx.targetUsername || cleanUsername(tx.targetUsername) !== myClean);
                            const isIncomingPending = isPending && !isSenderOfPending;
                            const isConfirmedBilateralOnlineDebt = !isDirectCashflow && !tx.isRequestCashflow && !isDirectDebtOnly && Boolean(tx.targetUsername) && tx.status === 'CONFIRMED';
                            const isDebtUnsettled = !isDirectCashflow && !tx.isRequestCashflow && !isDirectDebtOnly && !tx.settled && tx.status === 'CONFIRMED' && !tx.canceledBy;
                            const isImmutableHistory = isTransactionImmutableHistoryRecord(tx);
                            const isDeleteDisabled = isImmutableHistory || isDebtUnsettled || isConfirmedBilateralOnlineDebt || isConfirmedRequest || isIncomingPending;

                            const deleteTooltip = tx.isDeletedPeerSnapshot
                              ? (isArabic ? 'سجل موثق لحساب محذوف ومقفل نهائياً عن الحذف والتعديل' : 'Verified record for a deleted account permanently locked against deletion and editing')
                              : tx.isFormerFriendTx
                              ? (isArabic ? 'سجل موثق لصديق سابق ومقفل نهائياً عن الحذف والتعديل' : 'Verified record for a former friend permanently locked against deletion and editing')
                              : isConfirmedRequest
                              ? (isArabic ? 'لا يمكن حذف معاملات الطلب (العوائد أو المصاريف) بعد قبولها واعتمادها من الطرف الآخر' : 'Cannot delete request transactions (income or expenses) after acceptance and approval by the counterparty')
                              : isConfirmedBilateralOnlineDebt
                              ? (isArabic ? 'لا يمكن حذف ديون الطرفين في وضع الأونلاين لحماية النزاهة المالية والحقوق' : 'Cannot delete bilateral debts in Online mode to protect financial integrity and rights')
                              : isDebtUnsettled
                              ? (isArabic ? 'لا يمكن حذف المعاملة لأنها لم تسدد بعد' : 'Cannot delete transaction because it is not settled yet')
                              : isIncomingPending
                              ? (isArabic ? 'يرجى البت في الطلب المعلق بالقبول أو الرفض' : 'Please accept or reject the pending request')
                              : tx.status === 'REJECTED'
                              ? (isArabic ? 'حذف المعاملة المرفوضة نهائياً' : 'Permanently delete rejected transaction')
                              : isPending
                              ? (isArabic ? 'إلغاء وسحب طلب المعاملة المعلق' : 'Cancel and withdraw pending request')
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
                                  disabled={isDeleteDisabled}
                                  onClick={(e) => {
                                    if (isDeleteDisabled) {
                                      e.stopPropagation();
                                      return;
                                    }
                                    handleDeleteClick(tx, e);
                                  }}
                                  className={`p-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-xs ${
                                    isDeleteDisabled
                                      ? 'opacity-40 cursor-not-allowed bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500 border border-slate-200 dark:border-slate-700'
                                      : 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 cursor-pointer active:scale-95'
                                  }`}
                                  title={deleteTooltip}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{isArabic ? (isPending || (!tx.settled && isDirectDebtOnly) ? 'إلغاء وحذف' : 'حذف المعاملة') : (isPending || (!tx.settled && isDirectDebtOnly) ? 'Cancel & Delete' : 'Delete Transaction')}</span>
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
      </div>

      {/* Delete / Cancel Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={!!txToDelete}
        onClose={() => setTxToDelete(null)}
        onConfirm={() => {
          if (txToDelete) {
            onDeleteTransaction(txToDelete.id);
            setTxToDelete(null);
          }
        }}
        lang={lang}
        itemTitle={txToDelete ? `${getTransactionCounterpartyDisplayName(txToDelete, isArabic)} (${formatTransactionInCurrency(txToDelete, currencyCode, isArabic)})` : undefined}
        customTitle={
          // 1. REJECTED TRANSACTIONS
          txToDelete?.status === 'REJECTED'
            ? (txToDelete?.flowType === 'INCOME' || txToDelete?.requestCashflowKind === 'INCOME' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) > 0 || txToDelete?.type === 'INCOME')))
              ? (isArabic ? 'تأكيد حذف معاملة العوائد المرفوضة' : 'Confirm Delete Rejected Income Transaction')
              : (txToDelete?.flowType === 'EXPENSE' || txToDelete?.requestCashflowKind === 'EXPENSE' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.type === 'EXPENSE')))
              ? (isArabic ? 'تأكيد حذف معاملة المصاريف المرفوضة' : 'Confirm Delete Rejected Expense Transaction')
              : txToDelete?.subType === 'SETTLEMENT'
              ? (isArabic ? 'تأكيد حذف معاملة التصفية المرفوضة' : 'Confirm Delete Rejected Settlement Transaction')
              : ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.flowType === 'YOU_PAID_THEM')
              ? (isArabic ? 'تأكيد حذف معاملة الدين لك المرفوضة' : 'Confirm Delete Rejected Debt Owed to You')
              : (isArabic ? 'تأكيد حذف معاملة الدين عليك المرفوضة' : 'Confirm Delete Rejected Debt You Owe')

          // 2. PENDING REQUEST TRANSACTIONS
          : txToDelete?.status === 'PENDING_APPROVAL'
            ? (txToDelete?.flowType === 'INCOME' || txToDelete?.requestCashflowKind === 'INCOME' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) > 0 || txToDelete?.type === 'INCOME')))
              ? (isArabic ? 'تأكيد إلغاء وسحب طلب العوائد' : 'Confirm Cancel Income Request')
              : (txToDelete?.flowType === 'EXPENSE' || txToDelete?.requestCashflowKind === 'EXPENSE' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.type === 'EXPENSE')))
              ? (isArabic ? 'تأكيد إلغاء وسحب طلب المصاريف' : 'Confirm Cancel Expense Request')
              : txToDelete?.subType === 'SETTLEMENT'
              ? (isArabic ? 'تأكيد إلغاء وسحب طلب السداد' : 'Confirm Cancel Settlement Request')
              : ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.flowType === 'YOU_PAID_THEM')
              ? (isArabic ? 'تأكيد إلغاء وسحب طلب الدين لك' : 'Confirm Cancel Debt Request (Owed to You)')
              : (isArabic ? 'تأكيد إلغاء وسحب طلب الدين عليك' : 'Confirm Cancel Debt Request (You Owe)')

          // 3. DIRECT / CONFIRMED TRANSACTIONS
          : (txToDelete?.flowType === 'INCOME' || txToDelete?.requestCashflowKind === 'INCOME' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) > 0 || txToDelete?.type === 'INCOME')))
            ? (isArabic ? 'تأكيد حذف معاملة العوائد' : 'Confirm Delete Income Transaction')
            : (txToDelete?.flowType === 'EXPENSE' || txToDelete?.requestCashflowKind === 'EXPENSE' || (txToDelete?.isDirectCashflow && ((txToDelete?.signedAmount || 0) < 0 || txToDelete?.type === 'EXPENSE')))
            ? (isArabic ? 'تأكيد حذف معاملة المصاريف' : 'Confirm Delete Expense Transaction')
            : txToDelete?.subType === 'SETTLEMENT'
            ? (isArabic ? 'تأكيد حذف معاملة التصفية' : 'Confirm Delete Settlement Transaction')
            : (!txToDelete?.settled || txToDelete?.isDirectDebt)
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
          txToDelete?.status === 'PENDING_APPROVAL'
            ? (isArabic ? 'هل انت متأكد من إلغاء وسحب هذا الطلب نهائيا ؟' : 'Are you sure you want to cancel and withdraw this request permanently?')
            : (isArabic
                ? 'هل انت متأكد من حذف هذه المعاملة نهائيا ؟'
                : 'Are you sure you want to permanently delete this transaction?')
        }
        confirmBtnText={
          txToDelete?.status === 'PENDING_APPROVAL'
            ? (isArabic ? 'نعم، إلغاء وسحب الطلب' : 'Yes, Cancel & Withdraw Request')
            : (isArabic ? 'نعم، احذفها نهائيا' : 'Yes, Delete Permanently')
        }
        isBlocked={isDeleteBlocked}
        blockedReason={deleteBlockedReason}
      />

      {/* Edit Transaction Modal (Direct Income/Expense OR Pending Debt) */}
      {editingPendingTx && (() => {
        const isRequestCashflow = Boolean(editingPendingTx.isRequestCashflow);
        const isEditingDirect = Boolean(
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
          (isConfirmedDatedRequest || previewDelta > 0.001 || (!isCreditorOnEdit && previewDelta < -0.001));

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
        const isEditModalLimitReached = Boolean(
          (editingPendingTx.status === 'PENDING_APPROVAL' && getPendingEditCountInLast24Hours(editingPendingTx) >= 3) ||
          isConfirmedOnlineNegLimit
        );
        const isSaveDisabled =
          isEditModalLimitReached ||
          isAmountBelowSettled ||
          isInsufficientWallet ||
          isNaN(parsedPreviewAmt) ||
          parsedPreviewAmt < 0.05;

        return (
          <>
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
            <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
                <div className="flex items-center gap-2">
                  <Edit2 className="w-4 h-4 text-blue-500" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    {isArabic ? 'تعديل المعاملة' : 'Edit Transaction'}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPendingTx(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveEditPending} className="space-y-3">
                {isRequestCashflow && editingPendingTx.status === 'PENDING_APPROVAL' && (
                  <div className="p-2.5 rounded-xl border border-blue-500/30 bg-blue-500/10 text-blue-800 dark:text-blue-200 text-xs font-medium space-y-1">
                    <p className="font-bold flex items-center gap-1.5">
                      <span>📩</span>
                      <span>
                        {isArabic
                          ? `طلب ${editingPendingTx.flowType === 'INCOME' ? 'عائد' : 'مصروف'} معلق بانتظار موافقة الصديق`
                          : `Pending ${editingPendingTx.flowType === 'INCOME' ? 'Income' : 'Expense'} Request awaiting friend approval`}
                      </span>
                    </p>
                    <p className="text-[11px] leading-relaxed text-blue-700 dark:text-blue-300">
                      {isArabic
                        ? '💡 يمكنك تعديل تفاصيل ومبلغ الطلب قبل قبول الطرف الآخر فقط. بعد القبول يصبح تعديل المعاملات بأجل خاضعاً للمفاوضة وموافقة الطرف الآخر.'
                        : '💡 You can edit the request details and amount only before counterparty approval. After acceptance, editing dated transactions requires counterparty negotiation and approval.'}
                    </p>
                  </div>
                )}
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

                {isRequestCashflow && (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400 block mb-1">
                      {isArabic ? 'الصديق المستلم للطلب:' : 'Recipient Friend:'}
                    </label>
                    <div className="w-full px-3 py-2 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl text-xs font-mono font-bold text-slate-800 dark:text-zinc-200 select-none">
                      {editingPendingTx.targetUsername ? `@${editingPendingTx.targetUsername.replace(/^@+/, '')}` : editingPendingTx.contactName}
                    </div>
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
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                    className={`w-full px-3 py-2 text-center text-lg font-bold font-mono bg-slate-50 dark:bg-zinc-950 border rounded-xl text-slate-900 dark:text-white transition-colors ${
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
                    disabled={isConfirmedDebtEdit}
                    onChange={(e) => setEditCurrency(e.target.value as CurrencyCode)}
                    className={`w-full px-3 py-2 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white ${
                      isConfirmedDebtEdit ? 'opacity-65 cursor-not-allowed' : ''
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
                      onClick={() => setIsReasonPickerOpen(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30 text-xs font-bold cursor-pointer transition-colors"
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
                            onClick={() => setEditReasons(editReasons.filter((_, idx) => idx !== i))}
                            className="hover:text-rose-500 cursor-pointer ml-1 font-bold text-xs"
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
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-900 dark:text-white"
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
                    onClick={() => setEditingPendingTx(null)}
                    className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-xs font-bold text-slate-700 dark:text-zinc-300 cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={isSaveDisabled}
                    className={`py-2 px-3 rounded-xl text-white text-xs font-bold transition-all ${
                      isSaveDisabled
                        ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                        : requiresPeerApprovalPreview
                        ? 'bg-amber-600 hover:bg-amber-500 cursor-pointer'
                        : 'bg-blue-600 hover:bg-blue-500 cursor-pointer'
                    }`}
                  >
                    {requiresPeerApprovalPreview
                      ? (isArabic ? 'إرسال طلب التعديل' : 'Send Modification Request')
                      : (isArabic ? 'حفظ التعديلات' : 'Save Changes')}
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
