/**
 * FairShare - Smart Expense & Settlement Tracker
 * Full Cross-Platform Implementation: Exact Wallet Cash, Contact Search, Custom Category, Accurate Localization
 */

import { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { Contact, Transaction, CurrencyCode, NetBalance, Language, UserAccount, AppSyncMode, AppNotification } from './types';
import { storageService, AppSettings, SecurityConfig, isVaultKeyHydrating } from './services/storageService';
import { generateWhatsAppSummary } from './utils/smartParser';
import {
  formatCurrencyValue,
  formatRawInCurrency,
  syncRealExchangeRates,
  convertFromBase,
  convertToBase,
  convertBetweenCurrencies,
  convertForTransaction,
  getTxEffectiveRateFromUSD,
  stampFixedCreationRates,
  roundCurrencyAmount,
  isZeroDecimalCurrency,
  getExchangeRatesRevision,
  subscribeExchangeRates,
} from './utils/currencyRates';
import { TRANSLATIONS, translateServerMessage } from './utils/translations';
import { mergeServerAndLocalContacts, reconcileEmptyLedgerCash } from './utils/ledgerMerge';
import {
  resolveMountRestoreWalletCash,
  canDeleteOfflineLocalContactSafely,
  isBilateralPeerDebtTransaction,
  executeOptimisticMutationWithRollback,
  resolveAuthoritativeDirectCash,
  executeSequentialDirectTxDeletes,
  applySurgicalVerificationRollback,
  applySurgicalEditRollback,
  applySurgicalSettlementRollback,
  applySurgicalExtensionRollback,
  applySurgicalDeleteRollback,
  shouldBilateralTxKeepLocalFinalStatus,
} from './utils/optimisticSync';
import { generateSecureIdSuffix } from './utils/debtMatching';
import { normalizeOtpDigits } from './utils/authValidation';

import { Header } from './components/Header';
import { BottomTabBar, TabletNavBar, DesktopSidebar, MainTab } from './components/BottomTabBar';
import { ContactCardList } from './components/ContactCardList';
import { PWAInstallBanner } from './components/PWAInstallButton';
import { SettleConfirmModal, type RepaymentPaymentMeta } from './components/SettleConfirmModal';
import { AddContactModal } from './components/AddContactModal';

const loadAuthScreen = () => import('./components/AuthScreen').then((m) => ({ default: m.AuthScreen }));
const loadSecurityLockScreen = () => import('./components/SecurityLockScreen').then((m) => ({ default: m.SecurityLockScreen }));
const loadUnifiedExpensesAndGroups = () => import('./components/UnifiedExpensesAndGroups').then((m) => ({ default: m.UnifiedExpensesAndGroups }));
const loadArchiveView = () => import('./components/ArchiveView').then((m) => ({ default: m.ArchiveView }));
const loadAccountSecurityView = () => import('./components/AccountSecurityView').then((m) => ({ default: m.AccountSecurityView }));
const loadQuickInputModal = () => import('./components/QuickInputModal').then((m) => ({ default: m.QuickInputModal }));
const loadVerificationConfirmModal = () => import('./components/VerificationConfirmModal').then((m) => ({ default: m.VerificationConfirmModal }));
const loadCancelTransactionModal = () => import('./components/CancelTransactionModal').then((m) => ({ default: m.CancelTransactionModal }));
const loadDebtExtensionModal = () => import('./components/DebtExtensionModal').then((m) => ({ default: m.DebtExtensionModal }));
const loadDebtReductionModal = () => import('./components/DebtReductionModal').then((m) => ({ default: m.DebtReductionModal }));
const loadNegotiateDebtModal = () => import('./components/NegotiateDebtModal').then((m) => ({ default: m.NegotiateDebtModal }));
const loadNotificationCenterModal = () => import('./components/NotificationCenterModal').then((m) => ({ default: m.NotificationCenterModal }));
const loadFriendRequestsModal = () => import('./components/FriendRequestsModal').then((m) => ({ default: m.FriendRequestsModal }));
const loadStepUpBatchSyncModal = () => import('./components/StepUpBatchSyncModal').then((m) => ({ default: m.StepUpBatchSyncModal }));

const AuthScreen = lazy(loadAuthScreen);
const SecurityLockScreen = lazy(loadSecurityLockScreen);
const UnifiedExpensesAndGroups = lazy(loadUnifiedExpensesAndGroups);
const ArchiveView = lazy(loadArchiveView);
const AccountSecurityView = lazy(loadAccountSecurityView);
const QuickInputModal = lazy(loadQuickInputModal);
const VerificationConfirmModal = lazy(loadVerificationConfirmModal);
const CancelTransactionModal = lazy(loadCancelTransactionModal);
const DebtExtensionModal = lazy(loadDebtExtensionModal);
const DebtReductionModal = lazy(loadDebtReductionModal);
const NegotiateDebtModal = lazy(loadNegotiateDebtModal);
const NotificationCenterModal = lazy(loadNotificationCenterModal);
const FriendRequestsModal = lazy(loadFriendRequestsModal);
const StepUpBatchSyncModal = lazy(loadStepUpBatchSyncModal);

import {
  notificationService,
  buildUnifiedRequestNotification,
  buildExtensionAppliedNotification,
  inferTransactionRequestKind,
  isDirectOnlyTransaction,
} from './services/notificationService';
import {
  apiService,
  AuthUser,
  SyncResponse,
  saveRegisteredUser,
  reconcileLocalUserRegistries,
  findLocalRegisteredUser,
  removeLocalCredential,
  freeEmailFromLocalRegistries,
  getPendingUnloadBackup,
  savePendingUnloadBackup,
  clearPendingUnloadBackup,
  flushPendingBackupsNow,
  cancelPendingBackupsForAccount,
  clearBackupCancellationForAccount,
} from './services/apiService';
import {
  isTransactionForContact,
  isTransactionAssociatedWithContact,
  getNormalizedSignedAmount,
  calculateContactDebtMetrics,
  recalculateAndSummarizeContacts,
  cleanUsername,
  getNegotiationCountInLast24Hours,
  getPendingEditCountInLast24Hours,
  getSettlementRequestCountInLast24Hours,
  getWaiverCountInLast24Hours,
  isWaiverLimitReachedInLast24Hours,
  isExtensionLimitReachedInLast24Hours,
  isDirectEditLimitReachedInLast24Hours,
  isDirectSettlementLimitReachedInLast24Hours,
  isDirectTransactionForLimits,
  mergeClientExtensionHistories,
  isDailyPeerRejectionShieldActive,
  getDailyGlobalOnlineRequestCount,
  getPendingRequestCountForPeer,
  getDailyDirectTransactionCount,
  getActiveUnsettledTransactionCount,
  MAX_DAILY_ONLINE_REQUESTS_GLOBAL,
  MAX_PENDING_REQUESTS_PER_PEER,
  MAX_DAILY_DIRECT_TRANSACTIONS,
  MAX_ACTIVE_UNSETTLED_TRANSACTIONS,
  MAX_DAILY_LOCAL_CONTACT_CREATIONS,
  isDuplicateDirectTransaction,
  getUnifiedLimitReachedMessage,
  getPendingPeerLimitReachedMessage,
  isSettlementTransaction,
  isSameDebt,
  reconcilePendingAmountModification,
  getTotalRepaidInDebtCurrency,
  getRepaymentCreditInDebtCurrency,
  isContactOnline,
  isTransactionOnline,
  isFriendContact,
  isLocalContact,
  isSelfAccountName,
  evaluateEditAmountWalletSufficiency,
  evaluateIncomingDebtModificationWalletSufficiency,
  pruneExpiredPendingRequests,
  ContactsViewCategory,
  CONTACTS_VIEW_TAB_STORAGE_KEY,
  resolveCategoryAfterContactCreation,
  generateRandomLocalContactId,
  generateRandomFriendContactId,
  generateRandomTransactionId,
  isTransactionImmutableHistoryRecord,
  isDebtTransaction,
  isUndatedConfirmedCashflow,
  isTransactionSettled,
  isTransactionUnsettled,
  canArchiveContact,
  computeDirectDeletionWalletCash,
  computeRepaymentDeltaInUSD,
  applyContactUpdateToState,
  isCancelledOrRejectedTransaction,
  isRequestOrBilateralTransaction,
  isDirectTransactionEntity,
  isTransactionDeleteDisabled,
} from './utils/debtMatching';
import { CheckCircle2, AlertCircle, WifiOff, RefreshCw } from 'lucide-react';
import { DEFAULT_AVATAR_COLOR } from './utils/avatarColors';
import { areEmailsEqual } from './utils/canonicalEmail';
import { hashLockSecret } from './utils/biometrics';

const broadcastRealtimeSync = () => {
  try {
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('fairshare_realtime_sync');
      bc.postMessage({ type: 'SYNC_NOW', timestamp: Date.now() });
      setTimeout(() => {
        try { bc.close(); } catch {}
      }, 100);
    }
  } catch {}
};

const expandClientTxAliases = (id?: string | null): string[] => {
  const clean = String(id || '').trim();
  if (!clean) return [];
  const stripped = clean.replace(/^tx_mirror_/, '');
  return Array.from(new Set([clean, stripped, `tx_mirror_${stripped}`].filter(Boolean)));
};

const resolveAuthenticContactUsername = (c?: Partial<Contact> | null): string => {
  if (!c) return '';
  const u = cleanUsername(c.username);
  if (u) return u;
  const cid = String(c.id || '').trim();
  if (cid.startsWith('c-online-') && !cid.startsWith('c-online-local-')) {
    const fromId = cleanUsername(cid.slice('c-online-'.length));
    if (fromId) return fromId;
  }
  return '';
};

const resolveContactPeerUsername = (c?: Partial<Contact> | null): string => {
  if (!c) return '';
  const authU = resolveAuthenticContactUsername(c);
  if (authU) return authU;
  return cleanUsername(c.name);
};

const mergeClientRepaymentHistories = (a: any[] | undefined, b: any[] | undefined): any[] | undefined => {
  const listA = Array.isArray(a) ? a : [];
  const listB = Array.isArray(b) ? b : [];
  if (listA.length === 0 && listB.length === 0) return Array.isArray(b) ? b : a;
  const map = new Map<string, any>();
  for (const item of [...listA, ...listB]) {
    if (!item) continue;
    const key = item.repaymentId
      ? `rid:${item.repaymentId}`
      : item.settlementTxId
        ? `stx:${item.settlementTxId}`
        : `dt:${item.date || ''}_amt:${Number(item.amount || 0)}_tp:${item.type || ''}_nt:${item.note || ''}`;
    if (!map.has(key)) {
      map.set(key, item);
    } else {
      map.set(key, { ...map.get(key), ...item });
    }
  }
  return Array.from(map.values()).sort(
    (x, y) => new Date(x?.date || 0).getTime() - new Date(y?.date || 0).getTime()
  );
};

export default function App() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(() => {
    const session = apiService.getCurrentSession();
    return session ? session.user : null;
  });

  const [accounts, setAccounts] = useState<UserAccount[]>(() => {
    return storageService.getAccounts();
  });
  const initialContext = (() => {
    const saved = storageService.getActiveAccount();
    const session = apiService.getCurrentSession();
    if (session?.user) {
      const isVerified = Boolean(session.user.emailVerified);
      const acc: UserAccount = {
        id: session.user.id,
        name: session.user.name || session.user.username,
        username: session.user.username,
        email: session.user.email,
        phone: session.user.phone || '',
        age: session.user.age,
        avatarColor: session.user.avatarColor || 'from-emerald-500 to-teal-600',
        avatarImage: session.user.avatarImage,
        createdAt: session.user.createdAt || new Date().toISOString(),
        mode: 'ONLINE',
        isCurrent: true,
        emailVerified: isVerified,
      };
      return { account: acc, accId: acc.id, mode: 'ONLINE' as AppSyncMode };
    }
    if (saved && saved.id !== 'acc_main') {
      const isVerified = Boolean(saved.emailVerified && saved.email?.trim());
      const acc: UserAccount = {
        ...saved,
        mode: 'ONLINE',
        emailVerified: isVerified,
      };
      return { account: acc, accId: acc.id, mode: 'ONLINE' as AppSyncMode };
    }
    const defaultAcc: UserAccount = {
      id: 'acc_current',
      name: 'حسابي',
      phone: '',
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
      emailVerified: false,
    };
    return { account: defaultAcc, accId: 'acc_current', mode: 'ONLINE' as AppSyncMode };
  })();

  const [activeAccount, setActiveAccount] = useState<UserAccount>(() => initialContext.account);
  const [contacts, setContacts] = useState<Contact[]>(() => {
    return storageService.getContacts(initialContext.accId, initialContext.mode);
  });
  const [transactions, setTransactions] = useState<Transaction[]>(() => {
    return storageService.getTransactions(initialContext.accId, initialContext.mode);
  });
  const [verificationModalState, setVerificationModalState] = useState<{
    isOpen: boolean;
    transaction: Transaction | null;
    actionType: 'CONFIRM' | 'REJECT';
  }>({
    isOpen: false,
    transaction: null,
    actionType: 'CONFIRM',
  });
  const [cancelModalState, setCancelModalState] = useState<{
    isOpen: boolean;
    transaction: Transaction | null;
    isSubmitting: boolean;
    error: string | null;
  }>({
    isOpen: false,
    transaction: null,
    isSubmitting: false,
    error: null,
  });
  const [inFlightTxIds, setInFlightTxIds] = useState<string[]>([]);
  const [inFlightActions, setInFlightActions] = useState<Record<string, string>>({});
  const [singleTxToSettle, setSingleTxToSettle] = useState<Transaction | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => {
    return storageService.getSettings(initialContext.accId, initialContext.mode);
  });

  const lang = settings.language || 'ar';
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyCode = settings.currency || 'USD';
  const [, setRatesRevision] = useState<number>(() => getExchangeRatesRevision());
  useEffect(() => {
    return subscribeExchangeRates(() => {
      setRatesRevision(getExchangeRatesRevision());
    });
  }, []);

  // Persist activeTab across reloads so user stays on Archive or whichever tab without delay
  const [activeTab, setActiveTabState] = useState<MainTab>(() => {
    try {
      const savedTab = localStorage.getItem('fairshare_active_tab_v1') as MainTab | null;
      if (savedTab && ['CONTACTS', 'FEED', 'ARCHIVE', 'ACCOUNT_SECURITY'].includes(savedTab)) {
        return savedTab;
      }
    } catch {}
    return 'CONTACTS';
  });
  const setActiveTab = (tab: MainTab) => {
    try {
      localStorage.setItem('fairshare_active_tab_v1', tab);
    } catch {}
    if (tab === 'ACCOUNT_SECURITY') {
      setAccountSecuritySection('PROFILE');
    }
    setActiveTabState(tab);
  };
  const [autoOpenVerifyEmail, setAutoOpenVerifyEmail] = useState(false);
  const [accountSecuritySection, setAccountSecuritySection] = useState<'PROFILE' | 'ACCOUNTS' | 'SECURITY'>('PROFILE');
  const [isQuickInputOpen, setIsQuickInputOpen] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const interactiveAuthSessionRef = useRef<boolean>(false);

  const [quickInputPrefill, setQuickInputPrefill] = useState<{
    contactName: string;
    contactId?: string;
    isFriend?: boolean;
    sign: '+' | '-';
  }>({
    contactName: '',
    contactId: undefined,
    isFriend: undefined,
    sign: '+',
  });

  const [authInitialMode, setAuthInitialMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const authModalOpenSeqRef = useRef<number>(0);
  const [authModalMode, setAuthModalMode] = useState<'LOGIN' | 'REGISTER'>('LOGIN');

  // Network Connectivity state: 4G / Wi-Fi detection
  const [isNetworkOnline, setIsNetworkOnline] = useState<boolean>(() => {
    return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true;
  });
  const [offlineDirectOutboxCount, setOfflineDirectOutboxCount] = useState<number>(() =>
    authUser?.id ? storageService.getOfflineDirectOutbox(authUser.id).length : 0
  );
  const [pendingDirectStepUpModal, setPendingDirectStepUpModal] = useState<{
    isOpen: boolean;
    userId: string;
    action: string;
    pendingCount: number;
  } | null>(null);
  const isFlushingOfflineDirectRef = useRef<boolean>(false);
  const flushOfflineDirectOutboxRef = useRef<(stepUpToken?: string) => Promise<void>>(async () => {});

  // Notifications and Debt Action Modal states
  const [isNotificationCenterOpen, setIsNotificationCenterOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>(() =>
    notificationService.getNotifications(activeAccount?.id)
  );
  const [deepLinkedTxId, setDeepLinkedTxId] = useState<string | null>(null);

  useEffect(() => {
    if (deepLinkedTxId) {
      const timer = setTimeout(() => {
        setDeepLinkedTxId(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [deepLinkedTxId]);
  const [debtExtensionModalTx, setDebtExtensionModalTx] = useState<Transaction | null>(null);
  const [debtReductionModalTx, setDebtReductionModalTx] = useState<Transaction | null>(null);
  const [negotiateModalTx, setNegotiateModalTx] = useState<Transaction | null>(null);
  const [externalEditPendingTx, setExternalEditPendingTx] = useState<Transaction | null>(null);
  const [isFriendRequestsOpen, setIsFriendRequestsOpen] = useState(false);
  const [friendRequestsCount, setFriendRequestsCount] = useState<number>(0);
  const [acceptedFriends, setAcceptedFriends] = useState<string[]>([]);
  const [unfriendedPeers, setUnfriendedPeers] = useState<string[]>([]);
  const unfriendedPeersRef = useRef<string[]>([]);
  unfriendedPeersRef.current = unfriendedPeers;
  const forcedLogoutHandlerRef = useRef<(msg?: string, expectedUserId?: string, opts?: { preserveOfflineOutbox?: boolean }) => void>(() => {});
  const [isAddContactModalOpen, setIsAddContactModalOpen] = useState(false);
  const [contactsViewCategory, setContactsViewCategory] = useState<ContactsViewCategory>(() => {
    try {
      const saved = localStorage.getItem(CONTACTS_VIEW_TAB_STORAGE_KEY);
      if (saved === 'FRIENDS' || saved === 'CONTACTS') return saved;
    } catch {}
    return 'FRIENDS';
  });
  const handleContactsViewCategoryChange = (cat: ContactsViewCategory) => {
    setContactsViewCategory(cat);
    try {
      localStorage.setItem(CONTACTS_VIEW_TAB_STORAGE_KEY, cat);
    } catch {}
  };

  const authUserRef = useRef<AuthUser | null>(authUser);
  authUserRef.current = authUser;
  const activeAccountRef = useRef<UserAccount>(activeAccount);
  activeAccountRef.current = activeAccount;
  const deletedAccountIdsRef = useRef<Set<string>>(new Set());
  const deletingAccountIdsRef = useRef<Set<string>>(new Set());
  const transactionsRef = useRef<Transaction[]>(transactions);
  transactionsRef.current = transactions;
  const contactsRef = useRef<Contact[]>(contacts);
  contactsRef.current = contacts;
  const activeAccountIdRef = useRef<string>(activeAccount?.id || '');
  activeAccountIdRef.current = activeAccount?.id || '';
  const activeAccountEpochRef = useRef<number>(0);
  const deletedTxIdsRef = useRef<Set<string>>(
    new Set(storageService.getDeletedTransactionKeys(activeAccount?.id, activeAccount?.mode))
  );
  const inFlightMutationsRef = useRef<number>(0);
  const mutationCooldownUntilRef = useRef<number>(0);
  const currentWalletCashRef = useRef<number>(settings.currentWalletCash ?? 0);
  const lastLocalWalletCashMutationRef = useRef<number>(0);
  const lastAppliedWalletCashUpdatedAtRef = useRef<number>(0);
  const lastAppliedWalletCashVersionRef = useRef<number>(0);
  const shouldAcceptServerWalletCash = (meta?: { walletCashUpdatedAt?: number; walletCashVersion?: number } | null): boolean => {
    const incVer = typeof meta?.walletCashVersion === 'number' && Number.isFinite(meta.walletCashVersion) ? meta.walletCashVersion : 0;
    const incAt = typeof meta?.walletCashUpdatedAt === 'number' && Number.isFinite(meta.walletCashUpdatedAt) ? meta.walletCashUpdatedAt : 0;
    const lastVer = lastAppliedWalletCashVersionRef.current;
    const lastAt = lastAppliedWalletCashUpdatedAtRef.current;
    if (incVer > 0 && lastVer > 0) {
      if (incVer < lastVer) return false;
      if (incVer === lastVer && incAt > 0 && lastAt > 0 && incAt < lastAt) return false;
      return true;
    }
    if (incAt > 0 && lastAt > 0 && incAt < lastAt) return false;
    return true;
  };
  const recordAppliedServerWalletCash = (meta?: { walletCashUpdatedAt?: number; walletCashVersion?: number } | null): void => {
    const incVer = typeof meta?.walletCashVersion === 'number' && Number.isFinite(meta.walletCashVersion) ? meta.walletCashVersion : 0;
    const incAt = typeof meta?.walletCashUpdatedAt === 'number' && Number.isFinite(meta.walletCashUpdatedAt) ? meta.walletCashUpdatedAt : 0;
    if (incVer > lastAppliedWalletCashVersionRef.current) lastAppliedWalletCashVersionRef.current = incVer;
    if (incAt > lastAppliedWalletCashUpdatedAtRef.current) lastAppliedWalletCashUpdatedAtRef.current = incAt;
  };
  const settingsRef = useRef<AppSettings>(settings);
  const initialRestoreCompletedRef = useRef<boolean>(!authUser);
  const pendingPostRestoreSyncRef = useRef<boolean>(false);
  const pendingCancelTxIdsRef = useRef<Set<string>>(new Set());
  const inFlightVerifyTxIdsRef = useRef<Set<string>>(new Set());
  const accountTxQueueRef = useRef<Promise<void>>(Promise.resolve());
  const verificationQueueRef = accountTxQueueRef;
  const pendingVerificationCountRef = useRef<number>(0);
  const verificationQueueAnyCommittedRef = useRef<boolean>(false);
  const verificationQueueLastSyncedRef = useRef<boolean>(false);
  const verificationQueueLastServerCashRef = useRef<number | undefined>(undefined);
  const editQueueRef = accountTxQueueRef;
  const pendingEditCountRef = useRef<number>(0);
  const inFlightEditTxIdsRef = useRef<Set<string>>(new Set());
  const inFlightEditTxCountsRef = useRef<Map<string, number>>(new Map());
  const editQueueAnyCommittedRef = useRef<boolean>(false);
  const editQueueLastSyncedRef = useRef<boolean>(false);
  const editQueueLastServerCashRef = useRef<number | undefined>(undefined);
  const pendingTxQueueCountRef = useRef<number>(0);
  const inFlightTxOpIdsRef = useRef<Set<string>>(new Set());
  const inFlightTxOpCountsRef = useRef<Map<string, number>>(new Map());
  const deferredAutoBackupRef = useRef<{
    contacts?: Contact[];
    transactions?: Transaction[];
    cash?: number;
    settings?: AppSettings;
    deletedTransactionIds?: string[];
    deletedContactIds?: string[];
  } | null>(null);
  const syncCurrentLedgerRef = useRef<(...args: any[]) => void>(() => {});

  const getTotalPendingTxQueueCount = (): number =>
    pendingTxQueueCountRef.current + pendingEditCountRef.current + pendingVerificationCountRef.current;

  const markTxOpAliasesInFlight = (aliases: Iterable<string>) => {
    for (const a of aliases) {
      if (!a) continue;
      inFlightTxOpCountsRef.current.set(a, (inFlightTxOpCountsRef.current.get(a) || 0) + 1);
      inFlightTxOpIdsRef.current.add(a);
    }
  };

  const unmarkTxOpAliasesInFlight = (aliases: Iterable<string>) => {
    for (const a of aliases) {
      if (!a) continue;
      const prev = inFlightTxOpCountsRef.current.get(a) || 0;
      if (prev <= 1) {
        inFlightTxOpCountsRef.current.delete(a);
        inFlightTxOpIdsRef.current.delete(a);
      } else {
        inFlightTxOpCountsRef.current.set(a, prev - 1);
      }
    }
  };

  const addInFlightTxAliases = (aliases: Iterable<string>) => {
    const list = Array.from(new Set(Array.from(aliases).filter(Boolean)));
    if (list.length === 0) return;
    for (const a of list) inFlightVerifyTxIdsRef.current.add(a);
    setInFlightTxIds((prev) => Array.from(new Set([...prev, ...list])));
  };

  const removeInFlightTxAliases = (aliases: Iterable<string>) => {
    const removeSet = new Set(Array.from(aliases).filter(Boolean));
    if (removeSet.size === 0) return;
    for (const a of removeSet) inFlightVerifyTxIdsRef.current.delete(a);
    setInFlightTxIds((prev) => prev.filter((id) => !removeSet.has(id)));
  };

  const addInFlightTxAction = (aliases: Iterable<string>, actionKey: string) => {
    const list = Array.from(new Set(Array.from(aliases).filter(Boolean)));
    if (list.length === 0) return;
    setInFlightActions((prev) => {
      const next = { ...prev };
      for (const a of list) next[a] = actionKey;
      return next;
    });
  };

  const removeInFlightTxAction = (aliases: Iterable<string>) => {
    const list = Array.from(new Set(Array.from(aliases).filter(Boolean)));
    if (list.length === 0) return;
    setInFlightActions((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const a of list) {
        if (a in next) {
          delete next[a];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const flushDeferredAutoBackupIfIdle = (mutEpoch: number) => {
    if (mutEpoch !== activeAccountEpochRef.current) return;
    if (getTotalPendingTxQueueCount() !== 0 || inFlightVerifyTxIdsRef.current.size > 0 || isFlushingOfflineDirectRef.current) return;
    const deferred = deferredAutoBackupRef.current;
    if (!deferred) return;
    deferredAutoBackupRef.current = null;
    syncCurrentLedgerRef.current(
      contactsRef.current || deferred.contacts,
      transactionsRef.current || deferred.transactions,
      typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : deferred.cash,
      settingsRef.current || deferred.settings,
      deferred.deletedTransactionIds,
      deferred.deletedContactIds
    );
  };

  const enqueueAccountTxMutation = <T,>(
    aliases: Iterable<string>,
    task: () => Promise<T>
  ): Promise<T> => {
    const aliasList = Array.from(aliases).filter(Boolean);
    const mutEpoch = activeAccountEpochRef.current;
    markTxOpAliasesInFlight(aliasList);
    pendingTxQueueCountRef.current += 1;

    return new Promise<T>((resolve, reject) => {
      const runTask = async () => {
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          unmarkTxOpAliasesInFlight(aliasList);
          if (mutEpoch === activeAccountEpochRef.current) {
            pendingTxQueueCountRef.current = Math.max(0, pendingTxQueueCountRef.current - 1);
            flushDeferredAutoBackupIfIdle(mutEpoch);
          }
        }
      };
      accountTxQueueRef.current = accountTxQueueRef.current.then(runTask, runTask);
    });
  };

  const buildEditTxAliases = (targetTx: Transaction): Set<string> => {
    const aliases = new Set<string>(expandClientTxAliases(targetTx.id));
    if (targetTx.originalTxId) {
      for (const a of expandClientTxAliases(targetTx.originalTxId)) {
        aliases.add(a);
      }
    }
    return aliases;
  };

  const capturePreEditTxsMap = (txsSnapshot: Transaction[], txAliases: Set<string>): Map<string, Transaction> => {
    const map = new Map<string, Transaction>();
    for (const item of txsSnapshot) {
      if (!item || !item.id) continue;
      if (txAliases.has(item.id) || (item.originalTxId && txAliases.has(item.originalTxId))) {
        map.set(item.id, { ...item });
      }
    }
    return map;
  };

  const markEditTxAliasesInFlight = (aliases: Iterable<string>) => {
    for (const a of aliases) {
      inFlightEditTxCountsRef.current.set(a, (inFlightEditTxCountsRef.current.get(a) || 0) + 1);
      inFlightEditTxIdsRef.current.add(a);
    }
  };

  const unmarkEditTxAliasesInFlight = (aliases: Iterable<string>) => {
    for (const a of aliases) {
      const prev = inFlightEditTxCountsRef.current.get(a) || 0;
      if (prev <= 1) {
        inFlightEditTxCountsRef.current.delete(a);
        inFlightEditTxIdsRef.current.delete(a);
      } else {
        inFlightEditTxCountsRef.current.set(a, prev - 1);
      }
    }
  };

  const executeSurgicalEditRollback = (params: {
    txAliases: Set<string>;
    prevTxsById: Map<string, Transaction>;
    walletCashDeltaApplied: number;
    errMsg?: string;
    fallbackErrMsg: string;
  }) => {
    const { txAliases, prevTxsById, walletCashDeltaApplied, errMsg, fallbackErrMsg } = params;
    const latestTxs = transactionsRef.current || [];
    const latestContacts = contactsRef.current || [];
    const latestCash =
      typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
    const walletCurr = (settingsRef.current.walletCurrency || 'USD') as CurrencyCode;
    const surgical = applySurgicalEditRollback({
      currentTxs: latestTxs,
      txAliases,
      prevTxsById,
      currentContacts: latestContacts,
      currentCash: latestCash,
      walletCashDeltaApplied,
      walletCurrency: walletCurr,
      ownerUsername: authUserRef.current?.username,
    });
    const cleanRolledTxs = deduplicateLedgerTransactions(surgical.transactions, { skipClientExistingMerge: true });
    const rolledContacts = recalculateContactBalances(surgical.contacts, cleanRolledTxs);
    contactsRef.current = rolledContacts;
    setContacts(rolledContacts);
    storageService.saveContacts(rolledContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = cleanRolledTxs;
    setTransactions(cleanRolledTxs);
    storageService.saveTransactions(cleanRolledTxs, activeAccount.id, activeAccount.mode);
    if (Math.abs(walletCashDeltaApplied) > 0.0001) {
      currentWalletCashRef.current = surgical.walletCash;
      lastLocalWalletCashMutationRef.current = Date.now();
      const revertedSettings = { ...settingsRef.current, currentWalletCash: surgical.walletCash };
      settingsRef.current = revertedSettings;
      setSettings(revertedSettings);
      storageService.saveSettings(revertedSettings, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(surgical.walletCash, activeAccount.id, activeAccount.mode);
      apiService.updateSessionUser({ walletCash: surgical.walletCash });
      if (authUserRef.current) {
        saveRegisteredUser({ ...authUserRef.current, walletCash: surgical.walletCash });
      }
    }
    showToast(translateServerMessage(errMsg || '', settingsRef.current.language) || fallbackErrMsg);
  };

  const executeSurgicalSettlementRollback = (params: {
    txAliases: Set<string>;
    prevTxsById: Map<string, Transaction>;
    removeTxIds?: Set<string>;
    walletCashDeltaApplied: number;
    errMsg?: string;
    fallbackErrMsg: string;
  }) => {
    const { txAliases, prevTxsById, removeTxIds, walletCashDeltaApplied, errMsg, fallbackErrMsg } = params;
    const latestTxs = transactionsRef.current || [];
    const latestContacts = contactsRef.current || [];
    const latestCash =
      typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
    const walletCurr = (settingsRef.current.walletCurrency || 'USD') as CurrencyCode;
    const surgical = applySurgicalSettlementRollback({
      currentTxs: latestTxs,
      txAliases,
      prevTxsById,
      removeTxIds,
      currentContacts: latestContacts,
      currentCash: latestCash,
      walletCashDeltaApplied,
      walletCurrency: walletCurr,
      ownerUsername: authUserRef.current?.username,
    });
    const cleanRolledTxs = deduplicateLedgerTransactions(surgical.transactions, { skipClientExistingMerge: true });
    const rolledContacts = recalculateContactBalances(surgical.contacts, cleanRolledTxs);
    contactsRef.current = rolledContacts;
    setContacts(rolledContacts);
    storageService.saveContacts(rolledContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = cleanRolledTxs;
    setTransactions(cleanRolledTxs);
    storageService.saveTransactions(cleanRolledTxs, activeAccount.id, activeAccount.mode);
    let finalRevSettings = settingsRef.current;
    if (Math.abs(walletCashDeltaApplied) > 0.0001) {
      currentWalletCashRef.current = surgical.walletCash;
      lastLocalWalletCashMutationRef.current = Date.now();
      finalRevSettings = { ...settingsRef.current, currentWalletCash: surgical.walletCash };
      settingsRef.current = finalRevSettings;
      setSettings(finalRevSettings);
      storageService.saveSettings(finalRevSettings, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(surgical.walletCash, activeAccount.id, activeAccount.mode);
      if (activeAccount.mode === 'ONLINE' && authUserRef.current) {
        apiService.updateSessionUser({ walletCash: surgical.walletCash });
        saveRegisteredUser({ ...authUserRef.current, walletCash: surgical.walletCash });
      }
    }
    syncCurrentLedgerRef.current(rolledContacts, cleanRolledTxs, surgical.walletCash, finalRevSettings);
    showToast(translateServerMessage(errMsg || '', settingsRef.current.language) || fallbackErrMsg);
  };

  const executeSurgicalExtensionRollback = (params: {
    txAliases: Set<string>;
    prevTxsById: Map<string, Transaction>;
    errMsg?: string;
    fallbackErrMsg: string;
  }) => {
    const { txAliases, prevTxsById, errMsg, fallbackErrMsg } = params;
    const latestTxs = transactionsRef.current || [];
    const latestContacts = contactsRef.current || [];
    const surgical = applySurgicalExtensionRollback({
      currentTxs: latestTxs,
      txAliases,
      prevTxsById,
      currentContacts: latestContacts,
      ownerUsername: authUserRef.current?.username,
    });
    const cleanRolledTxs = deduplicateLedgerTransactions(surgical.transactions, { skipClientExistingMerge: true });
    const rolledContacts = recalculateContactBalances(surgical.contacts, cleanRolledTxs);
    contactsRef.current = rolledContacts;
    setContacts(rolledContacts);
    storageService.saveContacts(rolledContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = cleanRolledTxs;
    setTransactions(cleanRolledTxs);
    storageService.saveTransactions(cleanRolledTxs, activeAccount.id, activeAccount.mode);
    syncCurrentLedgerRef.current(rolledContacts, cleanRolledTxs);
    showToast(translateServerMessage(errMsg || '', settingsRef.current.language) || fallbackErrMsg);
  };

  const executeSurgicalDeleteRollback = (params: {
    delAliasesToRestore: Iterable<string>;
    prevTxsById: Map<string, Transaction>;
    walletCashDeltaApplied: number;
    errMsg?: string;
    fallbackErrMsg: string;
  }) => {
    const { delAliasesToRestore, prevTxsById, walletCashDeltaApplied, errMsg, fallbackErrMsg } = params;
    for (const da of delAliasesToRestore) {
      deletedTxIdsRef.current.delete(da);
      storageService.untrackDeletedTransactionKey(da, activeAccount.id, activeAccount.mode);
    }
    const latestTxs = transactionsRef.current || [];
    const latestContacts = contactsRef.current || [];
    const latestCash =
      typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
    const walletCurr = (settingsRef.current.walletCurrency || 'USD') as CurrencyCode;
    const surgical = applySurgicalDeleteRollback({
      currentTxs: latestTxs,
      prevTxsById,
      currentContacts: latestContacts,
      currentCash: latestCash,
      walletCashDeltaApplied,
      walletCurrency: walletCurr,
      ownerUsername: authUserRef.current?.username,
    });
    const cleanRolledTxs = deduplicateLedgerTransactions(surgical.transactions, { skipClientExistingMerge: true });
    const rolledContacts = recalculateContactBalances(surgical.contacts, cleanRolledTxs);
    contactsRef.current = rolledContacts;
    setContacts(rolledContacts);
    storageService.saveContacts(rolledContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = cleanRolledTxs;
    setTransactions(cleanRolledTxs);
    storageService.saveTransactions(cleanRolledTxs, activeAccount.id, activeAccount.mode);
    if (Math.abs(walletCashDeltaApplied) > 0.0001) {
      currentWalletCashRef.current = surgical.walletCash;
      lastLocalWalletCashMutationRef.current = Date.now();
      const revertedSettings = { ...settingsRef.current, currentWalletCash: surgical.walletCash };
      settingsRef.current = revertedSettings;
      setSettings(revertedSettings);
      storageService.saveSettings(revertedSettings, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(surgical.walletCash, activeAccount.id, activeAccount.mode);
      if (activeAccount.mode === 'ONLINE' && authUserRef.current) {
        apiService.updateSessionUser({ walletCash: surgical.walletCash });
        saveRegisteredUser({ ...authUserRef.current, walletCash: surgical.walletCash });
      }
    }
    showToast(translateServerMessage(errMsg || '', settingsRef.current.language) || fallbackErrMsg);
  };

  const runTrackedMutation = <T,>(
    actionOrPromise: Promise<T> | (() => Promise<T>),
    cooldownMs: number = 2500
  ): Promise<T> => {
    const mutEpoch = activeAccountEpochRef.current;
    inFlightMutationsRef.current += 1;
    mutationCooldownUntilRef.current = Date.now() + cooldownMs + 1000;
    const promise = typeof actionOrPromise === 'function' ? actionOrPromise() : actionOrPromise;
    return promise.finally(() => {
      if (mutEpoch !== activeAccountEpochRef.current) return;
      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
      mutationCooldownUntilRef.current = Date.now() + cooldownMs;
      if (
        inFlightMutationsRef.current === 0 &&
        initialRestoreCompletedRef.current &&
        pendingPostRestoreSyncRef.current
      ) {
        pendingPostRestoreSyncRef.current = false;
        syncCurrentLedgerRef.current(
          contactsRef.current,
          transactionsRef.current,
          currentWalletCashRef.current,
          settingsRef.current
        );
      }
    });
  };

  const deduplicateLedgerTransactions = (txList: Transaction[], opts?: { skipClientExistingMerge?: boolean }): Transaction[] => {
    if (!Array.isArray(txList) || txList.length === 0) return [];
    const result: Transaction[] = [];

    for (const rawTx of txList) {
      if (!rawTx || !rawTx.id) continue;
      if (
        pendingCancelTxIdsRef.current.has(rawTx.id) ||
        deletedTxIdsRef.current.has(rawTx.id) ||
        (rawTx.originalTxId && deletedTxIdsRef.current.has(rawTx.originalTxId)) ||
        storageService.isTransactionDeleted(rawTx.id, activeAccountIdRef.current) ||
        (rawTx.originalTxId && storageService.isTransactionDeleted(rawTx.originalTxId, activeAccountIdRef.current))
      ) {
        continue;
      }
      const tx = { ...rawTx };
      const txTargetClean = String(tx.targetUsername || tx.contactName || '').toLowerCase().trim().replace(/^@+/, '');
      const txSenderClean = String(tx.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');

      const matchIndex = result.findIndex((existing) => {
        if (isSettlementTransaction(existing) !== isSettlementTransaction(tx)) {
          return existing.id === tx.id;
        }
        if (isSettlementTransaction(tx)) {
          const exKey = existing.id.startsWith('tx_mirror_') && existing.originalTxId ? existing.originalTxId : existing.id;
          const txKey = tx.id.startsWith('tx_mirror_') && tx.originalTxId ? tx.originalTxId : tx.id;
          return existing.id === tx.id || (Boolean(exKey) && exKey === txKey);
        }

        // Direct ID or OriginalTxId equivalence
        if (
          existing.id === tx.id ||
          (tx.originalTxId && (existing.id === tx.originalTxId || existing.originalTxId === tx.originalTxId)) ||
          (existing.originalTxId && (existing.originalTxId === tx.id || existing.originalTxId === tx.originalTxId)) ||
          ((existing.originalTxId || existing.id) === (tx.originalTxId || tx.id))
        ) {
          return true;
        }

        // Bilateral debt lifecycle equivalence: if both are pending debts between the exact same bilateral pair with matching timestamp or counter-proposal
        if (!tx.isDirectCashflow && !existing.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE' && existing.flowType !== 'INCOME' && existing.flowType !== 'EXPENSE') {
          const exTargetClean = String(existing.targetUsername || existing.contactName || '').toLowerCase().trim().replace(/^@+/, '');
          const exSenderClean = String(existing.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');

          const isExactBilateralPair = Boolean(
            (txSenderClean && txTargetClean && exSenderClean && exTargetClean) &&
            ((txSenderClean === exSenderClean && txTargetClean === exTargetClean) ||
             (txSenderClean === exTargetClean && txTargetClean === exSenderClean))
          );

          if (isExactBilateralPair) {
            const hasSamePendingMod = Boolean(
              existing.pendingAmountModification?.status === 'PENDING' &&
              tx.pendingAmountModification?.status === 'PENDING' &&
              existing.pendingAmountModification.requestedAt === tx.pendingAmountModification.requestedAt
            );
            if (hasSamePendingMod) {
              return true;
            }
          }
        }

        return false;
      });

      const clientExisting = opts?.skipClientExistingMerge
        ? undefined
        : transactionsRef.current?.find((t) => {
            if (isSettlementTransaction(t) !== isSettlementTransaction(tx)) {
              return t.id === tx.id;
            }
            if (isSettlementTransaction(tx)) {
              const tKey = t.id.startsWith('tx_mirror_') && t.originalTxId ? t.originalTxId : t.id;
              const txKey = tx.id.startsWith('tx_mirror_') && tx.originalTxId ? tx.originalTxId : tx.id;
              return t.id === tx.id || (Boolean(tKey) && tKey === txKey);
            }
            return (
              t.id === tx.id ||
              (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) ||
              (t.originalTxId && (t.originalTxId === tx.id || t.originalTxId === tx.originalTxId)) ||
              ((t.originalTxId || t.id) === (tx.originalTxId || tx.id))
            );
          });

      if (matchIndex === -1) {
        // Even when tx is the first entry matching this ID in result,
        // we MUST reconcile it with clientExisting so an already-CONFIRMED transaction
        // NEVER downgrades back to PENDING_APPROVAL!
        const stabilizedTx = { ...tx };

        if (clientExisting && (clientExisting.status === 'CONFIRMED' || clientExisting.status === 'REJECTED' || clientExisting.status === 'CANCELLED') && tx.status === 'PENDING_APPROVAL') {
          stabilizedTx.status = clientExisting.status;
          stabilizedTx.isImmutable = isDirectTransactionEntity(stabilizedTx)
            ? false
            : clientExisting.status === 'CONFIRMED'
            ? true
            : Boolean(isTransactionImmutableHistoryRecord(clientExisting) || isTransactionImmutableHistoryRecord(stabilizedTx));
          if (clientExisting.confirmedBy) stabilizedTx.confirmedBy = clientExisting.confirmedBy;
          if (clientExisting.rejectedBy) stabilizedTx.rejectedBy = clientExisting.rejectedBy;
          if (clientExisting.canceledBy) stabilizedTx.canceledBy = clientExisting.canceledBy;
        }

        if (clientExisting) {
          if (clientExisting.signedAmount !== 0) {
            const finalSign = clientExisting.signedAmount < 0 ? -1 : 1;
            const baseVal = stabilizedTx.signedAmount !== undefined && !isNaN(stabilizedTx.signedAmount) && stabilizedTx.signedAmount !== 0
              ? Math.abs(stabilizedTx.signedAmount)
              : Math.abs(convertForTransaction(stabilizedTx, stabilizedTx.originalAmount || 0, (stabilizedTx.originalCurrency || settings.currency || 'USD') as CurrencyCode, 'USD'));
            stabilizedTx.signedAmount = finalSign * baseVal;
          }
          if (clientExisting.id && !stabilizedTx.id.startsWith('tx_mirror_')) {
            stabilizedTx.id = clientExisting.id;
          }
          if (clientExisting.contactName) {
            stabilizedTx.contactName = clientExisting.contactName;
          }

          // Anti-flicker reconciliation with local client state (prevents resurrecting stale/rejected negotiations)
          const modRec = reconcilePendingAmountModification(clientExisting, stabilizedTx);
          stabilizedTx.amountModificationHistory = modRec.amountModificationHistory;
          if (modRec.pendingAmountModification) {
            stabilizedTx.pendingAmountModification = modRec.pendingAmountModification;
          } else {
            delete stabilizedTx.pendingAmountModification;
          }
          if (modRec.negotiationTimestamps) {
            stabilizedTx.negotiationTimestamps = modRec.negotiationTimestamps;
          }
          if (modRec.pendingEditTimestamps) {
            stabilizedTx.pendingEditTimestamps = modRec.pendingEditTimestamps;
          }
          if (modRec.settlementRequestTimestamps) {
            stabilizedTx.settlementRequestTimestamps = modRec.settlementRequestTimestamps;
          }
          if (modRec.settlementLimitResetAt) {
            stabilizedTx.settlementLimitResetAt = modRec.settlementLimitResetAt;
          }
          if (modRec.negotiationCount !== undefined) {
            stabilizedTx.negotiationCount = modRec.negotiationCount;
          }
          if (stabilizedTx.settlementRateType === 'FIXED_AT_CREATION') {
            if (stabilizedTx.fixedRateFromUSD === undefined && clientExisting.settlementRateType === 'FIXED_AT_CREATION' && typeof clientExisting.fixedRateFromUSD === 'number') {
              stabilizedTx.fixedRateFromUSD = clientExisting.fixedRateFromUSD;
            }
            if (!stabilizedTx.fixedRatesFromUSD && clientExisting.settlementRateType === 'FIXED_AT_CREATION' && clientExisting.fixedRatesFromUSD) {
              stabilizedTx.fixedRatesFromUSD = { ...clientExisting.fixedRatesFromUSD };
            }
          } else if (stabilizedTx.settlementRateType === 'FLOATING_MARKET_RATE') {
            delete stabilizedTx.fixedRateFromUSD;
            delete stabilizedTx.fixedRatesFromUSD;
          }
        }

        result.push(stabilizedTx);
      } else {
        const existing = result[matchIndex];

        const isConfirmed = existing.status === 'CONFIRMED' || tx.status === 'CONFIRMED' || clientExisting?.status === 'CONFIRMED';
        const existingFinal = existing.status === 'CONFIRMED' || existing.status === 'REJECTED';
        const txFinal = tx.status === 'CONFIRMED' || tx.status === 'REJECTED';

        const myUsername = cleanUsername(authUser?.username || (activeAccount?.name !== 'حسابي' && activeAccount?.name !== 'my account' ? activeAccount?.name : ''));

        let chosen: Transaction;
        if (txFinal && !existingFinal) {
          chosen = { ...tx };
        } else if (!txFinal && existingFinal) {
          chosen = { ...existing };
        } else {
          const txTime = tx.updatedAt ? new Date(tx.updatedAt).getTime() : (tx.date ? new Date(tx.date).getTime() : 0);
          const exTime = existing.updatedAt ? new Date(existing.updatedAt).getTime() : (existing.date ? new Date(existing.date).getTime() : 0);
          chosen = txTime >= exTime ? { ...tx } : { ...existing };
        }

        // Anti-flicker reconciliation between duplicate/mirrored transaction entries
        const modRec = reconcilePendingAmountModification(existing, tx);
        chosen.amountModificationHistory = modRec.amountModificationHistory;
        if (modRec.pendingAmountModification) {
          chosen.pendingAmountModification = modRec.pendingAmountModification;
        } else {
          delete chosen.pendingAmountModification;
        }
        if (modRec.negotiationTimestamps) {
          chosen.negotiationTimestamps = modRec.negotiationTimestamps;
        }
        if (modRec.pendingEditTimestamps) {
          chosen.pendingEditTimestamps = modRec.pendingEditTimestamps;
        }
        if (modRec.settlementRequestTimestamps) {
          chosen.settlementRequestTimestamps = modRec.settlementRequestTimestamps;
        }
        if (modRec.settlementLimitResetAt) {
          chosen.settlementLimitResetAt = modRec.settlementLimitResetAt;
        }
        if (modRec.negotiationCount !== undefined) {
          chosen.negotiationCount = modRec.negotiationCount;
        }

        const cleanSender = cleanUsername(chosen.senderUsername || existing.senderUsername || tx.senderUsername);
        const cleanTarget = cleanUsername(chosen.targetUsername || existing.targetUsername || tx.targetUsername);

        // Stabilize transaction ID:
        // Always preserve clientExisting.id if client already has an active stable ID for this transaction
        const nonMirrorTx = (!existing.id.startsWith('tx_mirror_') ? existing : (!tx.id.startsWith('tx_mirror_') ? tx : null));
        let stableId = clientExisting?.id || existing.id;
        if (myUsername && cleanSender === myUsername && nonMirrorTx) {
          stableId = nonMirrorTx.id;
        } else if (!stableId) {
          stableId = chosen.id;
        }

        // Determine authentic counterparty contact name
        let authenticContactName = '';
        if (myUsername && cleanSender === myUsername) {
          authenticContactName = cleanTarget ? `@${cleanTarget}` : (existing.contactName || tx.contactName || chosen.contactName);
        } else if (myUsername && cleanTarget === myUsername) {
          authenticContactName = cleanSender ? `@${cleanSender}` : (existing.contactName || tx.contactName || chosen.contactName);
        } else {
          authenticContactName = existing.contactName || tx.contactName || chosen.contactName;
        }

        // Never allow contactName to be the user's own name or generic placeholder
        if ((myUsername && cleanUsername(authenticContactName) === myUsername) || authenticContactName === 'حسابي' || authenticContactName === 'my account') {
          if (cleanSender && cleanSender !== myUsername) authenticContactName = `@${cleanSender}`;
          else if (cleanTarget && cleanTarget !== myUsername) authenticContactName = `@${cleanTarget}`;
        }

        // Compute normalized signed amount strictly from current user perspective
        const normExisting = getNormalizedSignedAmount(existing, myUsername);
        const normTx = getNormalizedSignedAmount(tx, myUsername);
        const normChosen = getNormalizedSignedAmount(chosen, myUsername);

        let finalSign = 0;
        if (clientExisting && clientExisting.signedAmount !== 0) {
          finalSign = clientExisting.signedAmount < 0 ? -1 : 1;
        } else if (normChosen !== 0) {
          finalSign = normChosen < 0 ? -1 : 1;
        } else if (normExisting !== 0) {
          finalSign = normExisting < 0 ? -1 : 1;
        } else {
          finalSign = normTx < 0 ? -1 : 1;
        }

        const targetCurr = (chosen.originalCurrency || existing.originalCurrency || tx.originalCurrency || settings.currency || 'USD') as CurrencyCode;
        const baseVal = chosen.signedAmount !== undefined && !isNaN(chosen.signedAmount) && chosen.signedAmount !== 0
          ? Math.abs(chosen.signedAmount)
          : Math.abs(convertForTransaction(chosen, chosen.originalAmount || 0, targetCurr, 'USD'));

        const chosenClosedRejectedOrCancelled =
          chosen.status === 'REJECTED' || chosen.status === 'CANCELLED' || Boolean(chosen.canceledBy);
        const isChosenDirect = isDirectTransactionEntity(chosen);
        const effRateType =
          chosen.settlementRateType ||
          existing.settlementRateType ||
          tx.settlementRateType ||
          clientExisting?.settlementRateType;
        const mergedFixedRateFromUSD =
          effRateType === 'FIXED_AT_CREATION'
            ? (chosen.fixedRateFromUSD ??
                existing.fixedRateFromUSD ??
                tx.fixedRateFromUSD ??
                (clientExisting?.settlementRateType === 'FIXED_AT_CREATION' ? clientExisting.fixedRateFromUSD : undefined))
            : undefined;
        const mergedFixedRatesFromUSD =
          effRateType === 'FIXED_AT_CREATION'
            ? (chosen.fixedRatesFromUSD ??
                existing.fixedRatesFromUSD ??
                tx.fixedRatesFromUSD ??
                (clientExisting?.settlementRateType === 'FIXED_AT_CREATION' ? clientExisting.fixedRatesFromUSD : undefined))
            : undefined;

        const mergedEntry: Transaction = {
          ...chosen,
          id: stableId,
          status: isConfirmed ? 'CONFIRMED' : chosen.status,
          isImmutable: isChosenDirect
            ? false
            : isConfirmed
            ? true
            : chosenClosedRejectedOrCancelled
            ? Boolean(isTransactionImmutableHistoryRecord(chosen) || isTransactionImmutableHistoryRecord(existing))
            : Boolean(chosen.isImmutable || existing.isImmutable),
          originalCurrency: targetCurr,
          signedAmount: finalSign * baseVal,
          contactName: authenticContactName || chosen.contactName,
          senderUsername: cleanSender || chosen.senderUsername,
          targetUsername: cleanTarget || chosen.targetUsername,
          ...(effRateType ? { settlementRateType: effRateType } : {}),
        };
        if (effRateType === 'FIXED_AT_CREATION') {
          if (typeof mergedFixedRateFromUSD === 'number' && Number.isFinite(mergedFixedRateFromUSD) && mergedFixedRateFromUSD > 0) {
            mergedEntry.fixedRateFromUSD = mergedFixedRateFromUSD;
          }
          if (mergedFixedRatesFromUSD && typeof mergedFixedRatesFromUSD === 'object') {
            mergedEntry.fixedRatesFromUSD = { ...mergedFixedRatesFromUSD };
          }
        } else if (effRateType === 'FLOATING_MARKET_RATE') {
          delete mergedEntry.fixedRateFromUSD;
          delete mergedEntry.fixedRatesFromUSD;
        }
        result[matchIndex] = mergedEntry;
      }
    }

    // Post-pass: If any debt is CONFIRMED or REJECTED, purge any leftover PENDING_APPROVAL draft for that debt
    const finalizedDebtKeySet = new Set<string>();
    const finalizedSettleKeySet = new Set<string>();

    for (const t of result) {
      if ((t.status === 'CONFIRMED' || t.status === 'REJECTED') && !t.isDirectCashflow) {
        if (isSettlementTransaction(t)) {
          if (t.id) finalizedSettleKeySet.add(t.id);
          const settleCanon = t.id.startsWith('tx_mirror_') && t.originalTxId ? t.originalTxId : t.id;
          if (settleCanon) finalizedSettleKeySet.add(settleCanon);
        } else {
          if (t.id) finalizedDebtKeySet.add(t.id);
          if (t.originalTxId) finalizedDebtKeySet.add(t.originalTxId);
          if (t.parentDebtId) finalizedDebtKeySet.add(t.parentDebtId);
          finalizedDebtKeySet.add(t.originalTxId || t.id);
        }
      }
    }

    const filteredResult = result.filter((t) => {
      if (t.status === 'PENDING_APPROVAL' && !t.isDirectCashflow) {
        if (isSettlementTransaction(t)) {
          const settleCanon = t.id.startsWith('tx_mirror_') && t.originalTxId ? t.originalTxId : t.id;
          if (finalizedSettleKeySet.has(t.id) || (settleCanon && finalizedSettleKeySet.has(settleCanon))) {
            return false;
          }
          return true;
        }
        const canonicalKey = t.originalTxId || t.id;
        if (
          finalizedDebtKeySet.has(t.id) ||
          (t.originalTxId && finalizedDebtKeySet.has(t.originalTxId)) ||
          (t.parentDebtId && finalizedDebtKeySet.has(t.parentDebtId)) ||
          finalizedDebtKeySet.has(canonicalKey)
        ) {
          return false;
        }
      }
      return true;
    });

    // Auto-reconciliation of confirmed settlements & their underlying debts:
    // Ensures any confirmed settlement transaction is marked settled: true,
    // and that the debt being settled is marked settled: true with remainingAmount: 0!
    const confirmedSettlements = filteredResult.filter((t) => {
      const isSettle = Boolean(
        t.debtTransactionId ||
        t.id?.startsWith('tx-settle-') ||
        (t.originalTxId && t.originalTxId.startsWith('tx-settle-')) ||
        t.subType === 'SETTLEMENT' ||
        (t.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب/i.test(t.note))
      );
      return isSettle && (t.status === 'CONFIRMED' || t.settled);
    });

    for (const settleTx of confirmedSettlements) {
      settleTx.settled = true;
      settleTx.remainingAmount = 0;

      const rawDedupDebtIds: string[] = [];
      if (Array.isArray(settleTx.settledDebtIds)) {
        for (const sid of settleTx.settledDebtIds) {
          const s = String(sid || '').trim();
          if (s && !s.startsWith('tx-settle-')) rawDedupDebtIds.push(s);
        }
      }
      const debtId = settleTx.debtTransactionId || (settleTx.originalTxId && !settleTx.originalTxId.startsWith('tx-settle-') ? settleTx.originalTxId : undefined);
      if (debtId) rawDedupDebtIds.push(debtId);
      const debtIdSet = new Set<string>();
      for (const rid of rawDedupDebtIds) {
        for (const alias of expandClientTxAliases(rid)) {
          debtIdSet.add(alias);
        }
      }
      const settleRawAmt = Math.abs(settleTx.originalAmount || settleTx.signedAmount || 0);
      const settlePayCurr = (settleTx.originalCurrency || 'USD') as CurrencyCode;
      const settleCanonId = settleTx.originalTxId || settleTx.id;
      const settleTimeMs = new Date(settleTx.updatedAt || settleTx.date || 0).getTime();
      const isFullClaim = Boolean(
        settleTx.note && /تصفية كامل|سداد وتصفية كامل|full debt settlement/i.test(settleTx.note)
      );

      const sClean = cleanUsername(settleTx.senderUsername);
      const tClean = cleanUsername(settleTx.targetUsername);
      const cClean = cleanUsername(settleTx.contactName);

      const settleLinkedDebt = debtIdSet.size > 0
        ? filteredResult.find((d) => !isSettlementTransaction(d) && ((d.id && debtIdSet.has(d.id)) || (d.originalTxId && debtIdSet.has(d.originalTxId))))
        : undefined;
      let remainingPoolUSD = convertForTransaction(settleLinkedDebt || settleTx, settleRawAmt, settlePayCurr, 'USD');

      for (const debt of filteredResult) {
        if (debt.id === settleTx.id || debt.originalTxId === settleTx.id) continue;
        const isSettleCandidate = Boolean(
          debt.debtTransactionId ||
          debt.id?.startsWith('tx-settle-') ||
          (debt.originalTxId && debt.originalTxId.startsWith('tx-settle-')) ||
          debt.subType === 'SETTLEMENT' ||
          (debt.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب/i.test(debt.note))
        );
        if (isSettleCandidate) continue;

        const isDirect = Boolean(
          debtIdSet.size > 0 && ((debt.id && debtIdSet.has(debt.id)) || (debt.originalTxId && debtIdSet.has(debt.originalTxId)))
        );
        const dCleanSender = cleanUsername(debt.senderUsername);
        const dCleanTarget = cleanUsername(debt.targetUsername);
        const dCleanContact = cleanUsername(debt.contactName);

        const hasExplicitDebtTarget = debtIdSet.size > 0;
        const isPeer = !hasExplicitDebtTarget && !isDirect && !debt.settled && !debt.isDirectCashflow && (
          (tClean && (dCleanTarget === tClean || dCleanSender === tClean || dCleanContact === tClean)) ||
          (sClean && (dCleanTarget === sClean || dCleanSender === sClean || dCleanContact === sClean)) ||
          (cClean && (dCleanContact === cClean || dCleanTarget === cClean || dCleanSender === cClean))
        );

        if (isDirect || isPeer) {
          delete debt.pendingSettlement;
          if (debt.settled || (typeof debt.remainingAmount === 'number' && debt.remainingAmount <= 0)) {
            debt.settled = true;
            debt.remainingAmount = 0;
            delete debt.pendingExtension;
            if (isDirect) break;
            continue;
          }

          const debtCurr = (debt.originalCurrency || 'USD') as CurrencyCode;
          const origAmt = debt.originalAmount ?? Math.abs(debt.signedAmount || 0);
          const curRem = typeof debt.remainingAmount === 'number' ? debt.remainingAmount : origAmt;

          const settleInDebtCurr = roundCurrencyAmount(
            settlePayCurr === debtCurr
              ? settleRawAmt
              : convertForTransaction(debt, settleRawAmt, settlePayCurr, debtCurr),
            debtCurr
          );

          const hist = Array.isArray(debt.repaymentHistory) ? debt.repaymentHistory : [];
          const alreadyApplied = hist.some((r: any) => {
            if (!r) return false;
            if (r.settlementTxId && (r.settlementTxId === settleCanonId || r.settlementTxId === settleTx.id)) {
              return true;
            }
            const repAmt = getRepaymentCreditInDebtCurrency(r, debtCurr, debt);
            const repTimeMs = new Date(r.date || 0).getTime();
            const closeTime = !Number.isNaN(settleTimeMs) && !Number.isNaN(repTimeMs) && Math.abs(repTimeMs - settleTimeMs) < 180000;
            const tol = Math.max(0.05, settleInDebtCurr * 0.02);
            return closeTime && (isFullClaim || Math.abs(repAmt - settleInDebtCurr) <= tol || repAmt >= origAmt - 0.01);
          });

          if (alreadyApplied) {
            if (isDirect) break;
            continue;
          }

          if (isFullClaim && !hasExplicitDebtTarget) {
            debt.remainingAmount = 0;
            debt.settled = true;
            delete debt.pendingExtension;
            if (!Array.isArray(debt.repaymentHistory)) debt.repaymentHistory = [];
            debt.repaymentHistory.push({
              repaymentId: `rep_dedup_${settleCanonId}_${debt.id}`,
              settlementTxId: settleCanonId,
              payerUsername: sClean || 'payer',
              amount: curRem,
              paidAmount: curRem,
              paymentCurrency: debtCurr,
              debtCurrency: debtCurr,
              date: settleTx.updatedAt || settleTx.date || new Date().toISOString(),
              note: settleTx.note || 'تصفية دين مؤكدة',
            });
            continue;
          }

          let applyInDebt = settleInDebtCurr;
          if (!isDirect) {
            if (remainingPoolUSD <= 0.001) break;
            const maxFromPool = roundCurrencyAmount(convertForTransaction(debt, remainingPoolUSD, 'USD', debtCurr), debtCurr);
            applyInDebt = Math.min(curRem, maxFromPool);
            remainingPoolUSD = Math.max(0, remainingPoolUSD - convertForTransaction(debt, applyInDebt, debtCurr, 'USD'));
          } else {
            applyInDebt = Math.min(curRem, settleInDebtCurr);
          }

          const newRem = Math.max(0, roundCurrencyAmount(curRem - applyInDebt, debtCurr));
          debt.remainingAmount = newRem;
          if (!Array.isArray(debt.repaymentHistory)) debt.repaymentHistory = [];
          debt.repaymentHistory.push({
            repaymentId: `rep_dedup_${settleCanonId}_${debt.id}`,
            settlementTxId: settleCanonId,
            payerUsername: sClean || 'payer',
            amount: applyInDebt,
            paidAmount: isDirect ? settleRawAmt : applyInDebt,
            paymentCurrency: isDirect ? settlePayCurr : debtCurr,
            debtCurrency: debtCurr,
            date: settleTx.updatedAt || settleTx.date || new Date().toISOString(),
            note: settleTx.note || 'سداد مؤكد',
          });
          if (newRem <= 0) {
            debt.settled = true;
            delete debt.pendingExtension;
          }
          if (isDirect) break;
          if (remainingPoolUSD <= 0.001) break;
        }
      }
    }

    for (const tx of filteredResult) {
      if (isUndatedConfirmedCashflow(tx)) {
        tx.settled = true;
        delete tx.remainingAmount;
      }
    }

    return filteredResult;
  };

  // Sync Friend Requests Count & Persistent Server Notifications for Online User
  useEffect(() => {
    if (activeAccount.mode !== 'ONLINE' || !authUser?.username) {
      setFriendRequestsCount(0);
      setAcceptedFriends([]);
      return;
    }

    let isSyncingFriends = false;
    const myClean = authUser.username.trim().toLowerCase().replace(/^@+/, '');

    const syncFriends = async () => {
      if (isSyncingFriends || apiService.isAuthTransitionInFlight()) return;
      const syncUid = authUser.id;
      const syncAccId = activeAccount.id;
      const syncEpoch = activeAccountEpochRef.current;
      const sessionUid = apiService.getCurrentSession()?.user?.id;
      if (
        deletingAccountIdsRef.current.has(syncUid) ||
        deletedAccountIdsRef.current.has(syncUid) ||
        deletingAccountIdsRef.current.has(syncAccId) ||
        deletedAccountIdsRef.current.has(syncAccId) ||
        (authUserRef.current?.id && authUserRef.current.id !== syncUid) ||
        (sessionUid && sessionUid !== syncUid) ||
        (activeAccountRef.current?.id && activeAccountRef.current.id !== syncAccId) ||
        (activeAccountIdRef.current && activeAccountIdRef.current !== syncAccId && activeAccountIdRef.current !== syncUid)
      ) {
        return;
      }
      isSyncingFriends = true;
      try {
        const [res, notifRes] = await Promise.all([
          apiService.getFriendRequests(authUser.username, syncUid),
          apiService.getServerNotifications(authUser.username, syncUid),
        ]);

        if (
          syncEpoch !== activeAccountEpochRef.current ||
          deletingAccountIdsRef.current.has(syncUid) ||
          deletedAccountIdsRef.current.has(syncUid) ||
          deletingAccountIdsRef.current.has(syncAccId) ||
          deletedAccountIdsRef.current.has(syncAccId) ||
          (authUserRef.current?.id && authUserRef.current.id !== syncUid) ||
          (activeAccountIdRef.current && activeAccountIdRef.current !== syncAccId && activeAccountIdRef.current !== syncUid)
        ) {
          return;
        }

        if (
          (res && (res.accountDeleted || res.sessionRevoked)) ||
          (notifRes && (notifRes.accountDeleted || notifRes.sessionRevoked))
        ) {
          forcedLogoutHandlerRef.current((res?.accountDeleted || res?.sessionRevoked) ? res?.error : notifRes?.error, syncUid);
          return;
        }

        if (notifRes && notifRes.success) {
          notificationService.mergeServerNotifications(
            Array.isArray(notifRes.notifications) ? notifRes.notifications : [],
            syncAccId,
            notifRes.deletedIds,
            { ownerUserId: syncUid, minCreatedAt: authUser.createdAt }
          );
        }

        if (res && res.success) {
          if (Array.isArray(res.unfriendedPeers)) {
            const cleanUnfriended = Array.from(new Set(res.unfriendedPeers.map((u) => cleanUsername(u)).filter(Boolean)));
            unfriendedPeersRef.current = cleanUnfriended;
            setUnfriendedPeers(cleanUnfriended);
          }

          const rawFriends = Array.isArray(res.friends) ? res.friends : [];
          const sanitizedFriends = rawFriends
            .map((f: string) => String(f || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, ''))
            .filter((f: string) => Boolean(f) && f !== myClean);

          const combinedFriends = Array.from(new Set(sanitizedFriends));
          const friendsSet = new Set(combinedFriends.map((x) => x.toLowerCase()));

          const filteredIncoming = (res.incoming || []).filter((req: any) => {
            const s = String(req.senderUsername || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
            return Boolean(s) && !friendsSet.has(s);
          });

          const nextIncomingCount = filteredIncoming.length;
          setFriendRequestsCount((prev) => (prev === nextIncomingCount ? prev : nextIncomingCount));

          // In ONLINE mode: Ensure all verified friends exist with independent UUIDv4 IDs and purge removed/unfriended friends
          // Guard: Do NOT mutate contacts or mint new friend IDs until initial restore completes and no local mutations are in flight
          if (
            activeAccount.mode === 'ONLINE' &&
            initialRestoreCompletedRef.current &&
            inFlightMutationsRef.current === 0 &&
            Date.now() >= mutationCooldownUntilRef.current
          ) {
            const profilesMap = new Map<string, any>();
            if (Array.isArray(res.friendsProfiles)) {
              storageService.saveUserProfiles(res.friendsProfiles);
              for (const p of res.friendsProfiles) {
                if (p?.username) {
                  profilesMap.set(String(p.username).trim().toLowerCase().replace(/^@+/, ''), p);
                }
              }
            }

            const prevContacts = contactsRef.current || [];
            let updated = false;
            const onlineOnly = prevContacts.filter((c) => {
              if (!isContactOnline(c)) return false;
              if (isFriendContact(c) && !isLocalContact(c) && !c.isOnlineLocal) {
                const fUser = cleanUsername(c.username || c.name);
                if (fUser && !friendsSet.has(fUser)) {
                  return false;
                }
                const prof = fUser ? profilesMap.get(fUser) : undefined;
                const cUid = String(c.userId || '').trim().toLowerCase();
                const pUid = String(prof?.id || '').trim().toLowerCase();
                if (cUid && pUid && cUid !== pUid) {
                  return false;
                }
              }
              return true;
            });
            if (onlineOnly.length !== prevContacts.length) {
              updated = true;
            }
            const nextContacts = [...onlineOnly];

            for (let i = 0; i < nextContacts.length; i++) {
              const c = nextContacts[i];
              if (!isFriendContact(c)) continue;
              const u = String(c.username || c.name || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
              const prof = profilesMap.get(u);
              if (prof) {
                if (prof.id && !c.userId) {
                  nextContacts[i] = { ...nextContacts[i], userId: prof.id };
                  updated = true;
                }
                if (prof.avatarImage && nextContacts[i].avatarImage !== prof.avatarImage) {
                  nextContacts[i] = { ...nextContacts[i], avatarImage: prof.avatarImage };
                  updated = true;
                }
                if (prof.avatarColor && !nextContacts[i].customColorSet && nextContacts[i].avatarColor !== prof.avatarColor) {
                  nextContacts[i] = { ...nextContacts[i], avatarColor: prof.avatarColor };
                  updated = true;
                }
              }
            }

            for (const friendName of sanitizedFriends) {
              const prof = profilesMap.get(friendName);
              const pUid = String(prof?.id || '').trim().toLowerCase();
              const friendIdx = nextContacts.findIndex((c) => {
                if (!isFriendContact(c)) return false;
                const cUid = String(c.userId || '').trim().toLowerCase();
                if (cUid && pUid) return cUid === pUid;
                return String(c.username || c.name || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '') === friendName;
              });
              if (friendIdx === -1) {
                const mintedFriendId = generateRandomFriendContactId(nextContacts.map((c) => c.id));
                storageService.clearDeletedContact(mintedFriendId, friendName, activeAccount.id, activeAccount.mode);
                nextContacts.push({
                  id: mintedFriendId,
                  userId: prof?.id,
                  name: `@${friendName}`,
                  username: friendName,
                  avatarColor: prof?.avatarColor || DEFAULT_AVATAR_COLOR,
                  avatarImage: prof?.avatarImage,
                  notes: isArabic ? 'صديق أونلاين موثق بالسيرفر' : 'Verified Online Friend',
                  createdAt: new Date().toISOString(),
                  isOnline: true,
                  isOnlineVerified: true,
                  isFriend: true,
                  isOnlineLocal: false,
                  mode: 'ONLINE',
                  netBalanceUSD: 0,
                  totalGivenUSD: 0,
                  totalPaidUSD: 0,
                });
                updated = true;
              } else {
                const curFriend = nextContacts[friendIdx];
                storageService.clearDeletedContact(curFriend.id, friendName, activeAccount.id, activeAccount.mode);
                if (
                  curFriend.isFriend !== true ||
                  curFriend.isOnlineLocal !== false ||
                  curFriend.isOnlineVerified !== true ||
                  curFriend.isOnline !== true ||
                  !curFriend.username ||
                  curFriend.mode !== 'ONLINE'
                ) {
                  nextContacts[friendIdx] = {
                    ...curFriend,
                    username: curFriend.username || friendName,
                    userId: curFriend.userId || prof?.id,
                    isOnline: true,
                    isOnlineVerified: true,
                    isFriend: true,
                    isOnlineLocal: false,
                    mode: 'ONLINE',
                  };
                  updated = true;
                }
              }
            }
            if (updated) {
              storageService.saveContacts(nextContacts, activeAccount.id, activeAccount.mode);
              contactsRef.current = nextContacts;
              setContacts(nextContacts);
            }
          }

          storageService.saveFriends(activeAccount.id, combinedFriends);
          setAcceptedFriends((prev) => {
            const prevSig = prev.map((x) => x.toLowerCase()).sort().join('|');
            const nextSig = combinedFriends.map((x: string) => x.toLowerCase()).sort().join('|');
            return prevSig === nextSig ? prev : combinedFriends;
          });

          // Ensure incoming friend requests trigger a persistent in-app notification ONLY if sender is not already a friend
          filteredIncoming.forEach((req: any) => {
            const notifId = `freq_${req.id}`;
            const existingList = notificationService.getNotifications(activeAccount.id);
            const alreadyNotified = existingList.some(
              (n) => n.id === notifId || n.id === `req_${req.id}`
            );
            if (!alreadyNotified) {
              notificationService.addNotification(
                {
                  id: notifId,
                  type: 'FRIEND_REQUEST_RECEIVED',
                  title: isArabic ? 'قام أحد بطلب صداقتك' : 'Someone sent you a friend request',
                  message: isArabic
                    ? (req.senderUsername ? `قام @${String(req.senderUsername).replace(/^@+/, '')} بطلب صداقتك` : 'قام أحد بطلب صداقتك')
                    : (req.senderUsername ? `@${String(req.senderUsername).replace(/^@+/, '')} sent you a friend request` : 'Someone sent you a friend request'),
                  createdAt: req.createdAt || new Date().toISOString(),
                  accountId: activeAccount.id,
                  meta: {
                    counterUsername: req.senderUsername,
                  },
                },
                activeAccount.id
              );
            }
          });

          // Dismiss any friend request notifications for users who are now verified friends
          // or whose incoming request was cancelled/deleted (e.g., sender deleted their account)
          const activeIncomingNotifIds = new Set<string>();
          filteredIncoming.forEach((req: any) => {
            if (req?.id) {
              activeIncomingNotifIds.add(`freq_${req.id}`);
              activeIncomingNotifIds.add(`req_${req.id}`);
            }
          });
          const currentNotifs = notificationService.getNotifications(activeAccount.id);
          currentNotifs.forEach((n) => {
            if (n.type === 'FRIEND_REQUEST_RECEIVED') {
              const u = String(n.meta?.counterUsername || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
              const isAlreadyFriend = Boolean(u && friendsSet.has(u));
              const isStaleIncomingReq =
                (n.id.startsWith('freq_') || n.id.startsWith('req_')) && !activeIncomingNotifIds.has(n.id);
              if (isAlreadyFriend || isStaleIncomingReq) {
                notificationService.removeNotification(n.id, activeAccount.id);
              }
            }
          });
        }
        // Immediately update notification UI state in real time
        setNotifications(notificationService.getNotifications(activeAccount.id));
      } catch {} finally {
          isSyncingFriends = false;
        }
      };

    syncFriends();
    const friendInterval = setInterval(syncFriends, 3000);
    return () => clearInterval(friendInterval);
  }, [activeAccount.mode, authUser?.username, authUser?.id, isFriendRequestsOpen, isArabic, activeAccount.id]);

  const archivedContacts = useMemo(
    () => (contacts || []).filter((c) => Boolean(c.isArchived) && isContactOnline(c)),
    [contacts]
  );

  // Helper: recalculate contacts' net debt balances strictly from confirmed active debt transactions
  const recalculateContactBalances = (
    currentContacts: Contact[],
    currentTxs: Transaction[]
  ): Contact[] => {
    const myUsername = cleanUsername(authUser?.username || (activeAccount?.name !== 'حسابي' && activeAccount?.name !== 'my account' ? activeAccount?.name : ''));
    const myId = String(authUser?.id || activeAccount?.id || '').trim().toLowerCase();

    const mergedContacts = [...(currentContacts || [])];

    // Repair legacy contacts with generic name 'حسابي' or missing username (skip UUIDv4 friend IDs)
    for (const c of mergedContacts) {
      if (
        c.id?.startsWith('c-online-') &&
        !c.id.startsWith('c-online-local-') &&
        !c.id.startsWith('c-online-friend-') &&
        !c.isOnlineLocal &&
        !c.username
      ) {
        c.username = cleanUsername(c.id.replace('c-online-', ''));
      }
      if (c.id?.startsWith('cnt_peer_') && !c.username) {
        c.username = cleanUsername(c.id.replace('cnt_peer_', ''));
      }
      if ((!c.name || c.name === 'حسابي' || c.name === 'my account' || c.name === 'حساب جديد') && c.username) {
        c.name = `@${c.username}`;
      }
    }

    // Auto-synthesize contacts for counterparties of confirmed active debts if missing (never for deleted/former peers)
    if (activeAccount?.mode === 'ONLINE') {
      const unfriendedSet = new Set((unfriendedPeersRef.current || []).map((u) => cleanUsername(u)).filter(Boolean));
      const confirmedDebts = (currentTxs || []).filter((t) =>
        isDebtTransaction(t) &&
        !t.isDirectDebt &&
        !t.isDeletedPeerSnapshot &&
        !t.isFormerFriendTx &&
        !t.isImmutable &&
        t.status === 'CONFIRMED' &&
        !isTransactionSettled(t) &&
        !t.debtTransactionId &&
        !t.id?.startsWith('tx-settle-') &&
        !(t.originalTxId && t.originalTxId.startsWith('tx-settle-')) &&
        t.subType !== 'SETTLEMENT' &&
        !(t.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب/i.test(t.note))
      );

      for (const tx of confirmedDebts) {
        const senderClean = cleanUsername(tx.senderUsername);
        const targetClean = cleanUsername(tx.targetUsername);
        const isSenderMe = Boolean(myUsername && senderClean === myUsername);
        const isTargetMe = Boolean(myUsername && targetClean === myUsername);
        let peerName = '';
        if (isSenderMe) peerName = tx.targetUsername || tx.contactName || 'Counterparty';
        else if (isTargetMe) peerName = tx.senderUsername || tx.contactName || 'Counterparty';
        else peerName = senderClean !== myUsername ? (tx.senderUsername || tx.contactName || 'Counterparty') : (tx.targetUsername || tx.contactName || 'Counterparty');

        const peerClean = cleanUsername(peerName);
        if (!peerClean || peerClean === 'حسابي' || peerClean === 'my account' || peerClean === myUsername) continue;
        if (unfriendedSet.has(peerClean)) continue;

        const hasContact = mergedContacts.some((c) =>
          isTransactionForContact(tx, c, myUsername, myId) ||
          (isFriendContact(c) &&
           (cleanUsername(c.name) === peerClean || cleanUsername(c.username) === peerClean))
        );

        if (!hasContact) {
          const prof = storageService.getUserProfile(peerClean);
          mergedContacts.push({
            id: generateRandomFriendContactId(mergedContacts.map((c) => c.id)),
            userId: prof?.id,
            name: peerName.startsWith('@') ? peerName : `@${peerName}`,
            username: peerClean,
            avatarColor: prof?.avatarColor || 'from-emerald-500 to-teal-600',
            avatarImage: prof?.avatarImage,
            createdAt: tx.date || new Date().toISOString(),
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            isOnline: true,
            isOnlineVerified: true,
            isFriend: true,
            isOnlineLocal: false,
            mode: 'ONLINE',
          });
        }
      }
    }

    const onlineOnly = mergedContacts.filter(isContactOnline);
    return recalculateAndSummarizeContacts(onlineOnly, currentTxs, myUsername, myId).contacts;
  };


  // Sync notifications whenever active account changes or notifications event triggers
  useEffect(() => {
    if (activeAccount?.id) {
      setNotifications(notificationService.getNotifications(activeAccount.id));
    }
  }, [activeAccount?.id]);

  // Purge any empty ghost local contact with the user's own name that has zero balance and zero transactions
  useEffect(() => {
    if (!activeAccount?.id) return;
    const hasSelfGhost = contacts.some(
      (c) =>
        isLocalContact(c) &&
        isSelfAccountName(c.name, activeAccount, authUser) &&
        (c.netBalanceUSD === 0 || !c.netBalanceUSD) &&
        !transactions.some((tx) => isTransactionForContact(tx, c))
    );
    if (hasSelfGhost) {
      const sanitized = contacts.filter(
        (c) =>
          !(
            isLocalContact(c) &&
            isSelfAccountName(c.name, activeAccount, authUser) &&
            (c.netBalanceUSD === 0 || !c.netBalanceUSD) &&
            !transactions.some((tx) => isTransactionForContact(tx, c))
          )
      );
      setContacts(sanitized);
      contactsRef.current = sanitized;
      storageService.saveContacts(sanitized, activeAccount.id, activeAccount.mode);
    }
  }, [activeAccount?.id, activeAccount?.name, activeAccount?.username, authUser?.username]);

  useEffect(() => {
    const handleNotifs = () => {
      if (activeAccount?.id) {
        setNotifications(notificationService.getNotifications(activeAccount.id));
      }
    };
    window.addEventListener('fairshare_notifications_updated', handleNotifs);
    return () => window.removeEventListener('fairshare_notifications_updated', handleNotifs);
  }, [activeAccount?.id]);

  // Periodic Debt Deadline Scan to alert creditors & debtors
  useEffect(() => {
    if (!activeAccount?.id) return;
    notificationService.checkDebtDeadlines(
      transactions,
      activeAccount.id,
      authUser?.username,
      settings.language === 'ar'
    );
    setNotifications(notificationService.getNotifications(activeAccount.id));

    const deadlineTimer = setInterval(() => {
      notificationService.checkDebtDeadlines(
        transactions,
        activeAccount.id,
        authUser?.username,
        settings.language === 'ar'
      );
      setNotifications(notificationService.getNotifications(activeAccount.id));
    }, 25000);

    return () => clearInterval(deadlineTimer);
  }, [transactions, activeAccount?.id, authUser?.username, settings.language]);

  const refreshOfflineDirectOutboxCount = (uid?: string) => {
    const targetUid = uid || authUserRef.current?.id || apiService.getCurrentSession()?.user?.id;
    setOfflineDirectOutboxCount(targetUid ? storageService.getOfflineDirectOutbox(targetUid).length : 0);
  };

  const flushOfflineDirectOutbox = async (stepUpTokenOverride?: string) => {
    const curAuth = authUserRef.current || apiService.getCurrentSession()?.user;
    if (!curAuth || !curAuth.id) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (deletedAccountIdsRef.current.has(curAuth.id) || deletingAccountIdsRef.current.has(curAuth.id)) return;
    if (isFlushingOfflineDirectRef.current) return;

    const runWithLock = async () => {
      if (isFlushingOfflineDirectRef.current) return;
      isFlushingOfflineDirectRef.current = true;
      try {
        const queued = storageService
          .getOfflineDirectOutbox(curAuth.id)
          .slice()
          .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
        if (queued.length === 0) {
          refreshOfflineDirectOutboxCount(curAuth.id);
          return;
        }

        let totalApplied = 0;
        let totalIdempotent = 0;
        let totalRejected = 0;
        const CHUNK_SIZE = 150;

        for (let offset = 0; offset < queued.length; offset += CHUNK_SIZE) {
          const chunk = queued.slice(offset, offset + CHUNK_SIZE);
          const batchRes = await apiService.syncDirectTransactionsBatch({
            userId: curAuth.id,
            accountId: activeAccountIdRef.current || curAuth.id,
            username: curAuth.username,
            mode: 'ONLINE',
            lang: settingsRef.current.language,
            ...(stepUpTokenOverride && offset === 0 ? { stepUpToken: stepUpTokenOverride } : {}),
            items: chunk.map((q) => ({
              opId: q.opId,
              accountId: q.accountId,
              transaction: q.transaction,
              ...(q.localContact ? { localContact: q.localContact } : {}),
            })),
          });

          if (batchRes.accountDeleted) {
            storageService.clearOfflineDirectOutbox(curAuth.id);
            storageService.clearOfflineDirectQuarantine(curAuth.id);
            refreshOfflineDirectOutboxCount(curAuth.id);
            forcedLogoutHandlerRef.current(batchRes.error, curAuth.id, { preserveOfflineOutbox: false });
            return;
          }
          if (batchRes.sessionRevoked) {
            refreshOfflineDirectOutboxCount(curAuth.id);
            forcedLogoutHandlerRef.current(batchRes.error, curAuth.id, { preserveOfflineOutbox: true });
            return;
          }
          if (batchRes.stepUpRequired) {
            setPendingDirectStepUpModal({
              isOpen: true,
              userId: curAuth.id,
              action: batchRes.action || 'CREATE_TRANSACTION',
              pendingCount: storageService.getOfflineDirectOutbox(curAuth.id).length,
            });
            return;
          }
          if (batchRes.frozen || batchRes.statusCode === 403) {
            refreshOfflineDirectOutboxCount(curAuth.id);
            showToast(
              translateServerMessage(batchRes.error, settingsRef.current.language) ||
                (settingsRef.current.language === 'ar'
                  ? '⚠️ الحساب مقيد مؤقتاً ولا يمكن مزامنة الدفعة الآن'
                  : '⚠️ Account is temporarily restricted; batch sync paused')
            );
            return;
          }
          if (batchRes.networkError || batchRes.rateLimitExceeded || !batchRes.success || !Array.isArray(batchRes.results)) {
            refreshOfflineDirectOutboxCount(curAuth.id);
            return;
          }

          const succeededIds: string[] = [];
          const quarantineEntries: Array<{
            opId: string;
            userId: string;
            accountId: string;
            createdAt: string;
            transaction: Transaction;
            localContact?: Contact;
            reasonCode?: string;
            error?: string;
            failedAt: string;
          }> = [];
          const appliedTxMapByAcc = new Map<string, Map<string, Transaction>>();
          const rejectedTxIdsByAcc = new Map<string, Set<string>>();

          chunk.forEach((qItem, idx) => {
            const r = batchRes.results![idx];
            if (!r) return;
            const accKey = r.accountId || qItem.accountId || activeAccountIdRef.current || curAuth.id;
            if (r.status === 'APPLIED' || r.status === 'IDEMPOTENT') {
              if (r.status === 'APPLIED') totalApplied++;
              else totalIdempotent++;
              succeededIds.push(qItem.opId, qItem.transaction.id);
              const cleanTx: Transaction = {
                ...qItem.transaction,
                ...(r.transaction || {}),
                offlinePendingSync: false,
                serverWalletApplied: r.transaction?.serverWalletApplied ?? true,
              };
              if (!appliedTxMapByAcc.has(accKey)) appliedTxMapByAcc.set(accKey, new Map());
              appliedTxMapByAcc.get(accKey)!.set(cleanTx.id, cleanTx);
            } else if (r.status === 'REJECTED') {
              totalRejected++;
              quarantineEntries.push({
                ...qItem,
                reasonCode: r.reasonCode,
                error: r.error,
                failedAt: new Date().toISOString(),
              });
              if (!rejectedTxIdsByAcc.has(accKey)) rejectedTxIdsByAcc.set(accKey, new Set());
              rejectedTxIdsByAcc.get(accKey)!.add(qItem.transaction.id);
            }
          });

          if (succeededIds.length > 0) {
            storageService.removeOfflineDirectOps(curAuth.id, succeededIds);
          }
          if (quarantineEntries.length > 0) {
            storageService.quarantineOfflineDirectOps(curAuth.id, quarantineEntries);
          }

          const affectedAccIds = new Set<string>([
            ...Array.from(appliedTxMapByAcc.keys()),
            ...Array.from(rejectedTxIdsByAcc.keys()),
            ...Object.keys(batchRes.walletCashByAccount || {}),
          ]);

          const curActiveAccId = activeAccountIdRef.current || curAuth.id;
          for (const accId of affectedAccIds) {
            const appliedMap = appliedTxMapByAcc.get(accId);
            const rejectedSet = rejectedTxIdsByAcc.get(accId);
            const isMainForUser = accId === curAuth.id || accId === 'acc_current';
            const isCurrentActive =
              accId === curActiveAccId ||
              (isMainForUser && (curActiveAccId === curAuth.id || curActiveAccId === 'acc_current'));

            const sourceTxs = isCurrentActive
              ? (transactionsRef.current || [])
              : storageService.getTransactions(accId, 'ONLINE');
            let updatedAccTxs = sourceTxs
              .filter((t) => !rejectedSet?.has(t.id))
              .map((t) => {
                const stamped = appliedMap?.get(t.id);
                return stamped ? { ...t, ...stamped, offlinePendingSync: false } : t;
              });
            if (appliedMap) {
              for (const [txId, stamped] of appliedMap.entries()) {
                if (!updatedAccTxs.some((t) => t.id === txId)) {
                  updatedAccTxs = [stamped, ...updatedAccTxs];
                }
              }
            }
            updatedAccTxs = deduplicateLedgerTransactions(updatedAccTxs);

            const sourceContactsRaw = isCurrentActive
              ? (contactsRef.current || [])
              : storageService.getContacts(accId, 'ONLINE');
            const syncedContactIdsForAcc = new Set<string>();
            if (appliedMap) {
              for (const stampedTx of appliedMap.values()) {
                if (stampedTx.contactId) syncedContactIdsForAcc.add(stampedTx.contactId);
              }
            }
            const sourceContacts = sourceContactsRaw.map((c) =>
              c && c.offlinePendingSync && syncedContactIdsForAcc.has(c.id)
                ? { ...c, offlinePendingSync: false }
                : c
            );
            const updatedAccContacts = recalculateContactBalances(sourceContacts, updatedAccTxs);

            storageService.saveTransactions(updatedAccTxs, accId, 'ONLINE');
            storageService.saveContacts(updatedAccContacts, accId, 'ONLINE');

            const serverCashRaw =
              batchRes.walletCashByAccount?.[accId] ??
              (isMainForUser ? batchRes.primaryWalletCash : undefined);
            let serverCash =
              typeof serverCashRaw === 'number' && !isNaN(serverCashRaw) ? serverCashRaw : undefined;
            if (serverCash === undefined && rejectedSet && rejectedSet.size > 0) {
              const accSettingsForRevert = isCurrentActive
                ? settingsRef.current
                : storageService.getSettings(accId, 'ONLINE');
              const accWalletCurr = accSettingsForRevert?.walletCurrency || 'USD';
              let accBaseCash = isCurrentActive
                ? (typeof currentWalletCashRef.current === 'number'
                    ? currentWalletCashRef.current
                    : (accSettingsForRevert?.currentWalletCash ?? 0))
                : storageService.getWalletCash(accId, 'ONLINE');
              for (const rejTx of sourceTxs) {
                if (!rejTx || !rejectedSet.has(rejTx.id)) continue;
                const rejDated = Boolean(rejTx.dueDate);
                const rejIsDirectCf = Boolean(
                  !rejTx.isRequestCashflow &&
                    (rejTx.isDirectCashflow || rejTx.flowType === 'INCOME' || rejTx.flowType === 'EXPENSE') &&
                    !rejTx.isDirectDebt
                );
                if (rejIsDirectCf && rejDated) continue;
                const rejAmt = rejTx.originalAmount !== undefined ? rejTx.originalAmount : Math.abs(rejTx.signedAmount || 0);
                const rejWalletAmt = convertForTransaction(rejTx, rejAmt, rejTx.originalCurrency || 'USD', accWalletCurr);
                const rejSignDelta =
                  rejTx.flowType === 'EXPENSE' || rejTx.flowType === 'YOU_PAID_THEM' || (rejTx.signedAmount || 0) < 0
                    ? -rejWalletAmt
                    : rejWalletAmt;
                accBaseCash -= rejSignDelta;
              }
              serverCash = Math.max(0, roundCurrencyAmount(accBaseCash, accWalletCurr));
            }
            if (typeof serverCash === 'number' && !isNaN(serverCash)) {
              storageService.saveWalletCash(serverCash, accId, 'ONLINE');
              const accSettings = storageService.getSettings(accId, 'ONLINE');
              storageService.saveSettings({ ...accSettings, currentWalletCash: serverCash }, accId, 'ONLINE');
            }

            if (isCurrentActive) {
              transactionsRef.current = updatedAccTxs;
              setTransactions(updatedAccTxs);
              contactsRef.current = updatedAccContacts;
              setContacts(updatedAccContacts);
              if (typeof serverCash === 'number' && !isNaN(serverCash)) {
                currentWalletCashRef.current = serverCash;
                lastLocalWalletCashMutationRef.current = Date.now();
                mutationCooldownUntilRef.current = Date.now() + 2500;
                const syncedSettings = { ...settingsRef.current, currentWalletCash: serverCash };
                settingsRef.current = syncedSettings;
                setSettings(syncedSettings);
                if (isMainForUser) {
                  apiService.updateSessionUser({ walletCash: serverCash });
                  saveRegisteredUser({ ...curAuth, walletCash: serverCash });
                }
              }
            }
          }
        }

        refreshOfflineDirectOutboxCount(curAuth.id);
        const curLangIsAr = settingsRef.current.language === 'ar';
        const syncedTotal = totalApplied + totalIdempotent;
        if (syncedTotal > 0 || totalRejected > 0) {
          broadcastRealtimeSync();
          if (totalRejected === 0) {
            showToast(
              curLangIsAr
                ? `✓ تم إرسال ومزامنة (${syncedTotal}) معاملة مباشرة للسيرفر بنجاح`
                : `✓ Successfully sent and synced (${syncedTotal}) direct transaction(s) to the server`
            );
          } else {
            showToast(
              curLangIsAr
                ? `✓ تم إرسال (${syncedTotal}) معاملة وتعذر اعتماد (${totalRejected}) معاملة لحماية الرصيد والحدود`
                : `✓ Sent (${syncedTotal}) transaction(s) and failed to approve (${totalRejected}) transaction(s) for balance and limits protection`
            );
          }
        }
      } finally {
        isFlushingOfflineDirectRef.current = false;
        refreshOfflineDirectOutboxCount(curAuth.id);
        flushDeferredAutoBackupIfIdle(activeAccountEpochRef.current);
      }
    };

    if (typeof navigator !== 'undefined' && (navigator as any).locks?.request) {
      await (navigator as any).locks.request(`fairshare_direct_outbox_flush_${curAuth.id}`, runWithLock);
    } else {
      await runWithLock();
    }
  };
  flushOfflineDirectOutboxRef.current = flushOfflineDirectOutbox;

  useEffect(() => {
    if (authUser?.id && activeAccount.mode === 'ONLINE' && isNetworkOnline) {
      refreshOfflineDirectOutboxCount(authUser.id);
      if (storageService.getOfflineDirectOutbox(authUser.id).length > 0) {
        void flushOfflineDirectOutboxRef.current();
      }
    } else {
      refreshOfflineDirectOutboxCount(authUser?.id);
    }
  }, [authUser?.id, activeAccount.mode, isNetworkOnline]);

  // Eagerly prefetch offline-critical modals and tab views while authenticated & online
  useEffect(() => {
    if (!authUser?.id || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    void Promise.allSettled([
      loadQuickInputModal(),
      loadArchiveView(),
      loadUnifiedExpensesAndGroups(),
      loadAccountSecurityView(),
      loadDebtExtensionModal(),
      loadDebtReductionModal(),
      loadNegotiateDebtModal(),
      loadNotificationCenterModal(),
      loadVerificationConfirmModal(),
      loadCancelTransactionModal(),
      loadStepUpBatchSyncModal(),
    ]);
  }, [authUser?.id, isNetworkOnline]);

  useEffect(() => {
    const handleOnline = async () => {
      setIsNetworkOnline(true);
      const curAuth = authUserRef.current || apiService.getCurrentSession()?.user;
      if (curAuth?.id && storageService.getOfflineDirectOutbox(curAuth.id).length > 0) {
        await flushOfflineDirectOutboxRef.current();
      }
      flushPendingBackupsNow();
      const curAcc = activeAccountRef.current;
      const curAccId = activeAccountIdRef.current || curAcc?.id;
      const curAccMode = curAcc?.mode || 'ONLINE';
      if (
        curAuth &&
        curAccId &&
        !deletedAccountIdsRef.current.has(curAuth.id) &&
        !deletedAccountIdsRef.current.has(curAccId)
      ) {
        const pendingUnloadOnline =
          getPendingUnloadBackup(curAuth.id, curAccId) ||
          (curAccId === curAuth.id ? getPendingUnloadBackup(curAuth.id, 'acc_current') : null);
        const localDelTxs = storageService.getDeletedTransactionKeys(curAccId, curAccMode);
        const localDelContacts = storageService.getDeletedContactKeys(curAccId, curAccMode);
        const curContacts = contactsRef.current || [];
        const curTxs = transactionsRef.current || [];
        const curCash = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (settingsRef.current?.currentWalletCash ?? 0);
        const hasLocalChangesToPush = Boolean(
          pendingUnloadOnline ||
          curContacts.length > 0 ||
          curTxs.length > 0 ||
          curCash > 0 ||
          Boolean(settingsRef.current?.hasManualBaseCash) ||
          localDelTxs.length > 0 ||
          localDelContacts.length > 0
        );
        if (hasLocalChangesToPush) {
          const pushContacts = curContacts.length > 0 ? curContacts : (pendingUnloadOnline?.contacts || []);
          const pushTxs = curTxs.length > 0 ? curTxs : (pendingUnloadOnline?.transactions || []);
          const pushCash =
            pendingUnloadOnline && typeof pendingUnloadOnline.walletCash === 'number' && curTxs.length === 0 && curCash === 0
              ? pendingUnloadOnline.walletCash
              : curCash;
          syncCurrentLedgerRef.current(
            pushContacts,
            pushTxs,
            pushCash,
            settingsRef.current,
            pendingUnloadOnline?.deletedTransactionIds,
            pendingUnloadOnline?.deletedContactIds
          );
        }
      }
      showToast(settingsRef.current.language === 'ar' ? '✓ تم استعادة الاتصال بالإنترنت (4G / Wi-Fi)' : '✓ Internet connection restored (4G / Wi-Fi)');
    };
    const handleConnectionLost = () => {
      setIsNetworkOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleConnectionLost);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleConnectionLost);
    };
  }, [settings.language]);

  // Point 4: App Visibility Auto-Lock (document.visibilitychange & window.blur)
  useEffect(() => {
    if (!settings.security?.isEnabled) return;

    const handleVisibility = () => {
      if (document.hidden) {
        if (typeof window !== 'undefined' && (window as any).__FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__) {
          return;
        }
        setIsLocked(true);
      }
    };

    const handleBlur = () => {
      if (typeof window !== 'undefined' && (window as any).__FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__) {
        return;
      }
      setIsLocked(true);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
    };
  }, [settings.security?.isEnabled]);

  // Point 5: Cross-Tab Storage Sync (window 'storage' event + async IDB vault hydration completion)
  useEffect(() => {
    const syncFromLocalVault = () => {
      const freshAccounts = storageService.getAccounts();
      if (isVaultKeyHydrating('fairshare_user_accounts_v1')) return;
      const curAcc = (freshAccounts.length > 0 ? storageService.getActiveAccount() : null) || activeAccount;
      if (!curAcc) return;

      setAccounts(freshAccounts);

      if (
        activeAccountRef.current?.id &&
        activeAccountRef.current.id !== 'acc_current' &&
        curAcc.id !== activeAccountRef.current.id
      ) {
        return;
      }

      const freshContacts = storageService.getContacts(curAcc.id, curAcc.mode);
      if (!storageService.isSliceHydrating('fairshare_contacts', curAcc.id)) {
        contactsRef.current = freshContacts;
        setContacts(freshContacts);
      }

      const freshTxs = storageService.getTransactions(curAcc.id, curAcc.mode);
      if (!storageService.isSliceHydrating('fairshare_txs', curAcc.id)) {
        transactionsRef.current = freshTxs;
        setTransactions(freshTxs);
      }

      const freshCash = storageService.getWalletCash(curAcc.id, curAcc.mode);
      const freshSettings = storageService.getSettings(curAcc.id, curAcc.mode);
      const cashHydrating = storageService.isSliceHydrating('fairshare_wallet_cash', curAcc.id);
      const settingsHydrating = storageService.isSliceHydrating('fairshare_settings', curAcc.id);

      if (!cashHydrating) {
        currentWalletCashRef.current = freshCash;
      }
      if (!settingsHydrating || !cashHydrating) {
        const nextStorageSettings = {
          ...settingsRef.current,
          ...(settingsHydrating ? {} : freshSettings),
          currentWalletCash: cashHydrating ? settingsRef.current.currentWalletCash : freshCash,
        };
        settingsRef.current = nextStorageSettings;
        setSettings(nextStorageSettings);
      }

      const freshFriends = storageService.getFriends(curAcc.id);
      if (!isVaultKeyHydrating(`fairshare_friends_${curAcc.id}`)) {
        setAcceptedFriends(freshFriends);
      }
      refreshOfflineDirectOutboxCount(authUserRef.current?.id);
      setNotifications(notificationService.getNotifications(curAcc.id));
    };

    const handleStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith('fairshare_')) {
        syncFromLocalVault();
      }
    };

    const handleVaultHydrated = (e: Event) => {
      const hydratedKey = (e as CustomEvent<{ key?: string }>)?.detail?.key;
      if (!hydratedKey || hydratedKey.startsWith('fairshare_')) {
        syncFromLocalVault();
      }
    };

    const handleStorageQuotaExceeded = () => {
      const ar = settingsRef.current.language === 'ar';
      showToast(
        ar
          ? '⚠️ مساحة التخزين المحلية بالمتصفح ممتلئة! يرجى المزامنة أو تحرير مساحة قبل إغلاق التبويب لتجنب فقدان البيانات غير المرسلة.'
          : '⚠️ Browser storage is full! Please sync or free space before closing this tab to avoid losing unsynced changes.'
      );
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('fairshare:vault-hydrated', handleVaultHydrated);
    window.addEventListener('fairshare:storage-quota-exceeded', handleStorageQuotaExceeded);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('fairshare:vault-hydrated', handleVaultHydrated);
      window.removeEventListener('fairshare:storage-quota-exceeded', handleStorageQuotaExceeded);
    };
  }, [activeAccount?.id, activeAccount?.mode]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const showToast = (msg: string) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    const cleaned = (msg || '')
      .replace(/\s*\(متاح بالسيرفر\)/gi, '')
      .replace(/\s*\(متاح\)/gi, '')
      .replace(/\s*\(Available on server\)/gi, '')
      .replace(/\s*\(Available\)/gi, '')
      .trim();
    const translated = translateServerMessage(cleaned, settings.language);
    setToastMessage(translated || cleaned);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimeoutRef.current = null;
    }, 3500);
  };

  const getOfflineActionErrorText = (arMsg?: string, enMsg?: string): string =>
    isArabic
      ? (arMsg || '⚠️ هذه العملية تتطلب اتصالاً بالإنترنت (4G أو Wi-Fi). المعاملات المباشرة فقط متاحة بدون إنترنت.')
      : (enMsg || '⚠️ This action requires an internet connection (4G or Wi-Fi). Only direct transactions are allowed offline.');

  const formatServerOrOfflineError = (
    resOrErr: any,
    fallbackAr: string,
    fallbackEn: string
  ): string => {
    const rawMsg = typeof resOrErr === 'string'
      ? resOrErr
      : (resOrErr?.error || resOrErr?.message || '');
    const translated = rawMsg ? translateServerMessage(rawMsg, settingsRef.current.language) : '';
    if (translated) return translated;
    if (resOrErr?.offline) {
      return isArabic
        ? '⚠️ لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
        : '⚠️ No internet connection, please check your network and try again.';
    }
    if (resOrErr?.rateLimitExceeded || resOrErr?.statusCode === 429) {
      return isArabic
        ? '⚠️ تم تجاوز حد الطلبات مؤقتاً، يرجى الانتظار لحظات ثم المحاولة مجدداً'
        : '⚠️ Too many requests right now, please wait a moment and try again.';
    }
    if (resOrErr?.timeout) {
      return isArabic
        ? '⚠️ انتهت مهلة الاتصال بالخادم، يرجى المحاولة مرة أخرى'
        : '⚠️ Request timed out, please try again.';
    }
    return isArabic ? fallbackAr : fallbackEn;
  };

  const requireOnlineNetworkForAction = (arMsg?: string, enMsg?: string): boolean => {
    const isOfflineNow = !isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (activeAccountRef.current?.mode === 'ONLINE' && isOfflineNow) {
      showToast(getOfflineActionErrorText(arMsg, enMsg));
      return false;
    }
    return true;
  };

  forcedLogoutHandlerRef.current = (reason?: string, expectedUserId?: string, opts?: { preserveOfflineOutbox?: boolean }) => {
    if (
      expectedUserId &&
      (deletingAccountIdsRef.current.has(expectedUserId) ||
        deletedAccountIdsRef.current.has(expectedUserId) ||
        (authUserRef.current?.id && authUserRef.current.id !== expectedUserId))
    ) {
      return;
    }
    const curAuthId = authUserRef.current?.id || authUser?.id;
    const curAccId = activeAccountIdRef.current || activeAccount?.id;
    const curAuthUsername = authUserRef.current?.username || activeAccountRef.current?.username;
    cancelPendingBackupsForAccount(curAuthId, curAccId);
    apiService.clearSession();
    try {
      if (curAuthId) {
        storageService.purgeOnlineVault(curAuthId);
        notificationService.clearAccountNotifications(curAuthId);
      }
      if (curAccId) {
        storageService.purgeOnlineVault(curAccId);
        notificationService.clearAccountNotifications(curAccId);
      }
      if (curAuthUsername) {
        notificationService.clearAccountNotifications(curAuthUsername);
        const cleanCurU = cleanUsername(curAuthUsername);
        if (cleanCurU && cleanCurU !== curAuthUsername) {
          notificationService.clearAccountNotifications(cleanCurU);
        }
      }
      storageService.purgeOnlineVault('acc_current');
      storageService.purgeOnlineVault('acc_main');
      notificationService.clearAccountNotifications('acc_current');
      notificationService.clearAccountNotifications('acc_main');
      notificationService.clearAccountNotifications('default');
      if (opts && opts.preserveOfflineOutbox === false && curAuthId) {
        storageService.clearOfflineDirectOutbox(curAuthId);
        storageService.clearOfflineDirectQuarantine(curAuthId);
      }
      clearPendingUnloadBackup();
      localStorage.removeItem('fairshare_registered_users_registry_v2');
      localStorage.removeItem('fairshare_registered_users');
      localStorage.removeItem('fairshare_user_credentials_v1');
      localStorage.removeItem('fairshare_active_tab_v1');
    } catch {}
    refreshOfflineDirectOutboxCount(curAuthId);
    const freshDefault = storageService.createDefaultAccount();
    storageService.saveAccounts([freshDefault]);
    storageService.setActiveAccount(freshDefault.id);
    authUserRef.current = null;
    activeAccountRef.current = freshDefault;
    activeAccountIdRef.current = freshDefault.id;
    contactsRef.current = [];
    transactionsRef.current = [];
    deletedTxIdsRef.current = new Set();
    setAccounts([freshDefault]);
    setActiveAccount(freshDefault);
    setContacts([]);
    setTransactions([]);
    setAcceptedFriends([]);
    setUnfriendedPeers([]);
    unfriendedPeersRef.current = [];
    setFriendRequestsCount(0);
    setNotifications([]);
    currentWalletCashRef.current = 0;
    const nextForcedLogoutSettings = { ...settingsRef.current, currentWalletCash: 0 };
    settingsRef.current = nextForcedLogoutSettings;
    setSettings(nextForcedLogoutSettings);
    setAuthUser(null);
    setAuthInitialMode('LOGIN');
    showToast(
      translateServerMessage(reason, settingsRef.current.language) ||
        (settingsRef.current.language === 'ar'
          ? 'تم إبطال هذه الجلسة أو حذف الحساب'
          : 'Session revoked or account deleted')
    );
  };

  useEffect(() => {
    if (!authUser) return;
    const interval = setInterval(() => {
      const valUid = authUser.id;
      const valEpoch = activeAccountEpochRef.current;
      if (deletingAccountIdsRef.current.has(valUid) || deletedAccountIdsRef.current.has(valUid)) return;
      apiService.validateSession().then((valRes) => {
        if (
          valEpoch !== activeAccountEpochRef.current ||
          deletingAccountIdsRef.current.has(valUid) ||
          deletedAccountIdsRef.current.has(valUid) ||
          (authUserRef.current?.id && authUserRef.current.id !== valUid)
        ) {
          return;
        }
        if (valRes && (valRes.accountDeleted || valRes.sessionRevoked)) {
          forcedLogoutHandlerRef.current(
            valRes.error ||
              (valRes.accountDeleted
                ? (settings.language === 'ar' ? 'تم إبطال هذه الجلسة أو حذف الحساب' : 'Session revoked or account deleted')
                : (settings.language === 'ar' ? 'تم تغيير كلمة المرور، يرجى تسجيل الدخول مجدداً' : 'Password changed, please sign in again')),
            valUid
          );
        }
      }).catch(() => {});
    }, 60000);
    return () => clearInterval(interval);
  }, [authUser, settings.language]);

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  // Load persisted state on mount and sync free real exchange rates
  useEffect(() => {
    reconcileLocalUserRegistries([authUser]);

    const allStored = storageService.getAccounts();
    const realStored = allStored.filter(
      (a) => a && a.id && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );
    let loadedAccounts: UserAccount[] = (realStored.length > 0 ? realStored : allStored).map((a) => {
      const hasValidEmail = Boolean(a.email && a.email.trim());
      const isVerified = hasValidEmail && Boolean(a.emailVerified);
      return {
        ...a,
        mode: 'ONLINE' as AppSyncMode,
        emailVerified: isVerified,
      };
    });
    if (loadedAccounts.length === 0) {
      const defaultAcc = storageService.getActiveAccount() || storageService.createDefaultAccount();
      loadedAccounts = [defaultAcc];
    }

    let loadedActiveAccount = storageService.getActiveAccount();
    if (loadedActiveAccount) {
      const hasValidEmail = Boolean(loadedActiveAccount.email && loadedActiveAccount.email.trim());
      const isVerified = hasValidEmail && Boolean(loadedActiveAccount.emailVerified);
      loadedActiveAccount = {
        ...loadedActiveAccount,
        mode: 'ONLINE' as AppSyncMode,
        emailVerified: isVerified,
      };
    }

    if (authUser) {
      // Migrate any cached data stored under 'acc_current' into authUser.id before dropping 'acc_current'
      if (authUser.id && authUser.id !== 'acc_current') {
        const orphanContacts = storageService.getContacts('acc_current', 'ONLINE');
        const orphanTxs = storageService.getTransactions('acc_current', 'ONLINE');
        const orphanCash = storageService.getWalletCash('acc_current', 'ONLINE');
        const hasDedicatedOrphanSettings =
          typeof localStorage !== 'undefined' &&
          Boolean(
            localStorage.getItem('fairshare_settings_acc_current_ONLINE') ||
            localStorage.getItem('fairshare_settings_acc_main_ONLINE')
          );
        const orphanSettings = hasDedicatedOrphanSettings
          ? storageService.getSettings('acc_current', 'ONLINE')
          : null;
        const orphanDelContacts = storageService.getDeletedContactKeys('acc_current', 'ONLINE');
        const orphanDelTxs = storageService.getDeletedTransactionKeys('acc_current', 'ONLINE');
        const orphanArchived = storageService.getArchivedContactKeys('acc_current');

        const hasOrphanData =
          orphanContacts.length > 0 ||
          orphanTxs.length > 0 ||
          orphanCash > 0 ||
          Boolean(orphanSettings?.hasManualBaseCash);

        if (hasOrphanData) {
          const targetContacts = storageService.getContacts(authUser.id, 'ONLINE');
          const existingContactIds = new Set(targetContacts.map((c) => String(c.id || '').toLowerCase()).filter(Boolean));
          const mergedMigrationContacts = [...targetContacts];
          for (const oc of orphanContacts) {
            if (!oc) continue;
            const ocId = String(oc.id || '').toLowerCase();
            if (ocId && existingContactIds.has(ocId)) continue;
            mergedMigrationContacts.push(oc);
            if (ocId) existingContactIds.add(ocId);
          }
          storageService.saveContacts(mergedMigrationContacts, authUser.id, 'ONLINE');

          const targetTxs = storageService.getTransactions(authUser.id, 'ONLINE');
          const existingTxIds = new Set(targetTxs.map((t) => String(t.id || '').toLowerCase()).filter(Boolean));
          const mergedMigrationTxs = [...targetTxs];
          for (const ot of orphanTxs) {
            if (!ot || !ot.id) continue;
            const otId = String(ot.id).toLowerCase();
            if (existingTxIds.has(otId)) continue;
            mergedMigrationTxs.push(ot);
            existingTxIds.add(otId);
          }
          storageService.saveTransactions(mergedMigrationTxs, authUser.id, 'ONLINE');

          for (const dc of orphanDelContacts) {
            if (dc) storageService.addDeletedContact(dc, undefined, authUser.id, 'ONLINE');
          }
          for (const dt of orphanDelTxs) {
            if (dt) storageService.trackDeletedTransactionKey(dt, authUser.id, 'ONLINE');
          }
          for (const ak of orphanArchived) {
            if (ak) storageService.trackArchivedContactKey(ak, authUser.id);
          }

          const targetCash = storageService.getWalletCash(authUser.id, 'ONLINE');
          if (targetCash === 0 && orphanCash > 0) {
            storageService.saveWalletCash(orphanCash, authUser.id, 'ONLINE');
          }
          const targetSettings = storageService.getSettings(authUser.id, 'ONLINE');
          if (orphanSettings?.hasManualBaseCash && !targetSettings.hasManualBaseCash) {
            storageService.saveSettings(
              {
                ...targetSettings,
                hasManualBaseCash: true,
                currentWalletCash: targetCash === 0 && orphanCash > 0 ? orphanCash : targetSettings.currentWalletCash,
              },
              authUser.id,
              'ONLINE'
            );
          }
          storageService.purgeOnlineVault('acc_current');
        }
      }

      loadedAccounts = loadedAccounts.filter(
        (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
      );
      const userAccIndex = loadedAccounts.findIndex((a) => a.id === authUser.id);
      const isAuthVerified = Boolean(authUser.emailVerified && authUser.email?.trim());
      if (userAccIndex === -1) {
        const userAcc: UserAccount = {
          id: authUser.id,
          name: authUser.name || authUser.username,
          username: authUser.username,
          email: authUser.email,
          phone: authUser.phone || '',
          age: authUser.age,
          avatarColor: authUser.avatarColor || 'from-emerald-500 to-teal-600',
          createdAt: authUser.createdAt || new Date().toISOString(),
          mode: 'ONLINE' as AppSyncMode,
          isCurrent: true,
          emailVerified: isAuthVerified,
        };
        const validProfiles = loadedAccounts.filter((a) => a && (a.username || a.email));
        loadedAccounts = validProfiles.length === 0 ? [userAcc] : [userAcc, ...validProfiles];
        loadedActiveAccount = userAcc;
      } else {
        loadedAccounts[userAccIndex] = {
          ...loadedAccounts[userAccIndex],
          name: authUser.name || authUser.username,
          username: authUser.username || loadedAccounts[userAccIndex].username,
          email: authUser.email || loadedAccounts[userAccIndex].email,
          phone: authUser.phone || loadedAccounts[userAccIndex].phone,
          age: authUser.age ?? loadedAccounts[userAccIndex].age,
          avatarColor: authUser.avatarColor || loadedAccounts[userAccIndex].avatarColor,
          mode: 'ONLINE' as AppSyncMode,
          emailVerified: isAuthVerified,
        };
        loadedActiveAccount = loadedAccounts[userAccIndex];
      }
      const activeId = loadedActiveAccount.id;
      const finalAccounts = loadedAccounts.map((a) => ({ ...a, isCurrent: a.id === activeId, mode: 'ONLINE' as AppSyncMode }));
      storageService.saveAccounts(finalAccounts);
      storageService.setActiveAccount(activeId);
      loadedAccounts = finalAccounts;
    }

    // Deduplicate profiles to ensure clean account lists without glitches
    const seenIdsMount = new Set<string>();
    const seenUsersMount = new Set<string>();
    const seenEmailsMount = new Set<string>();
    const dedupedAccounts: UserAccount[] = [];

    for (const a of loadedAccounts) {
      if (!a || !a.id) continue;
      const cleanU = (a.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cleanE = (a.email || '').trim().toLowerCase();

      if (seenIdsMount.has(a.id)) continue;
      if (cleanU && seenUsersMount.has(cleanU)) continue;
      if (cleanE && seenEmailsMount.has(cleanE)) continue;

      seenIdsMount.add(a.id);
      if (cleanU) seenUsersMount.add(cleanU);
      if (cleanE) seenEmailsMount.add(cleanE);
      dedupedAccounts.push(a);
    }
    loadedAccounts = dedupedAccounts;
    storageService.saveAccounts(loadedAccounts);

    setAccounts(loadedAccounts);
    if (loadedActiveAccount) {
      setActiveAccount(loadedActiveAccount);
    }

    const currentAcc = loadedActiveAccount || {
      id: authUser?.id || 'acc_current',
      name: authUser?.name || 'حسابي',
      phone: authUser?.phone || '',
      avatarColor: authUser?.avatarColor || 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE' as AppSyncMode,
      isCurrent: true,
      emailVerified: Boolean(authUser?.emailVerified),
    };
    activeAccountIdRef.current = currentAcc.id;

    const pendingUnloadMount = authUser
      ? (getPendingUnloadBackup(authUser.id, currentAcc.id) || getPendingUnloadBackup(authUser.id, 'acc_current'))
      : null;

    let loadedSettings = storageService.getSettings(currentAcc.id, 'ONLINE');
    let loadedContacts = storageService.getContacts(currentAcc.id, 'ONLINE');
    let loadedTransactions = storageService.getTransactions(currentAcc.id, 'ONLINE');
    let loadedWalletCash = storageService.getWalletCash(currentAcc.id, 'ONLINE');

    if (pendingUnloadMount) {
      if (Array.isArray(pendingUnloadMount.deletedTransactionIds)) {
        for (const did of pendingUnloadMount.deletedTransactionIds) {
          if (did) {
            deletedTxIdsRef.current.add(did);
            storageService.trackDeletedTransactionKey(did, currentAcc.id);
          }
        }
      }
      if (Array.isArray(pendingUnloadMount.deletedContactIds)) {
        for (const dcid of pendingUnloadMount.deletedContactIds) {
          if (dcid) {
            storageService.addDeletedContact(dcid, undefined, currentAcc.id, currentAcc.mode);
          }
        }
      }
      if (Array.isArray(pendingUnloadMount.contacts) && pendingUnloadMount.contacts.length > 0) {
        const pendingContactMerge = mergeServerAndLocalContacts({
          serverContacts: pendingUnloadMount.contacts,
          localContacts: loadedContacts,
          deletedKeys: storageService.getDeletedContactKeys(currentAcc.id, currentAcc.mode),
          unfriendedPeers: unfriendedPeersRef.current || [],
          archivedKeys: storageService.getArchivedContactKeys(currentAcc.id),
          hasServerData: true,
        });
        loadedContacts = pendingContactMerge.contacts;
        storageService.saveContacts(loadedContacts, currentAcc.id, 'ONLINE');
      }
      if (Array.isArray(pendingUnloadMount.transactions) && pendingUnloadMount.transactions.length > 0) {
        const existingMap = new Map(loadedTransactions.map((t) => [t.id, t]));
        for (const pt of pendingUnloadMount.transactions) {
          if (!pt || !pt.id) continue;
          const isDelPt =
            deletedTxIdsRef.current.has(pt.id) ||
            storageService.isTransactionDeleted(pt.id, currentAcc.id, 'ONLINE') ||
            (pt.originalTxId && (deletedTxIdsRef.current.has(pt.originalTxId) || storageService.isTransactionDeleted(pt.originalTxId, currentAcc.id, 'ONLINE')));
          if (isDelPt) continue;
          const prev = existingMap.get(pt.id);
          if (!prev) {
            existingMap.set(pt.id, pt);
          } else {
            const ptMs = new Date(pt.updatedAt || pt.date || 0).getTime();
            const prevMs = new Date(prev.updatedAt || prev.date || 0).getTime();
            if (ptMs >= prevMs) existingMap.set(pt.id, { ...prev, ...pt });
          }
        }
        loadedTransactions = deduplicateLedgerTransactions(Array.from(existingMap.values()));
        storageService.saveTransactions(loadedTransactions, currentAcc.id, 'ONLINE');
      }
      if (typeof pendingUnloadMount.walletCash === 'number') {
        loadedWalletCash = pendingUnloadMount.walletCash;
        storageService.saveWalletCash(loadedWalletCash, currentAcc.id, 'ONLINE');
        lastLocalWalletCashMutationRef.current = Date.now();
      }
      if (pendingUnloadMount.hasManualBaseCash) {
        loadedSettings = { ...loadedSettings, hasManualBaseCash: true };
        storageService.saveSettings(loadedSettings, currentAcc.id, 'ONLINE');
      }
    }

    const initialRecalculatedContacts = recalculateContactBalances(loadedContacts, loadedTransactions);
    setContacts(initialRecalculatedContacts);
    contactsRef.current = initialRecalculatedContacts;
    setTransactions(loadedTransactions);
    transactionsRef.current = loadedTransactions;
    currentWalletCashRef.current = loadedWalletCash;
    const initialMountSettings: AppSettings = {
      ...loadedSettings,
      currentWalletCash: loadedWalletCash,
    };
    settingsRef.current = initialMountSettings;
    setSettings(initialMountSettings);

    if (loadedSettings.security?.isEnabled) {
      setIsLocked(true);
      const sec = loadedSettings.security;
      const needsPinHashMigration = Boolean(sec.pinCode && sec.pinCode.length >= 4 && !sec.pinHash);
      const needsPatternHashMigration = Boolean(Array.isArray(sec.patternPath) && sec.patternPath.length >= 4 && !sec.patternHash);
      if (needsPinHashMigration || needsPatternHashMigration) {
        Promise.all([
          needsPinHashMigration ? hashLockSecret(sec.pinCode!) : Promise.resolve(sec.pinHash || ''),
          needsPatternHashMigration ? hashLockSecret(JSON.stringify(sec.patternPath)) : Promise.resolve(sec.patternHash || ''),
        ])
          .then(([migratedPinHash, migratedPatternHash]) => {
            const migratedSecurity: SecurityConfig = {
              ...sec,
              pinHash: migratedPinHash || sec.pinHash || '',
              patternHash: migratedPatternHash || sec.patternHash || '',
            };
            delete migratedSecurity.pinCode;
            delete migratedSecurity.patternPath;
            const migratedSettings: AppSettings = {
              ...settingsRef.current,
              security: migratedSecurity,
            };
            settingsRef.current = migratedSettings;
            setSettings(migratedSettings);
            storageService.saveSettings(migratedSettings, currentAcc.id, currentAcc.mode);
          })
          .catch(() => {});
      }
    }

    syncRealExchangeRates().catch(() => {});

    // Sync fresh user state from Server (emailVerified, currency, walletCash)
    if (authUser || apiService.getCurrentSession()) {
      apiService.refreshSessionUser().then((fresh) => {
      if (fresh) {
        const isFreshVerified = Boolean(fresh.emailVerified && fresh.email?.trim());
        freeEmailFromLocalRegistries('', fresh.email, fresh.id, fresh.username);
        saveRegisteredUser(fresh);
        reconcileLocalUserRegistries([fresh]);
        setAuthUser(fresh);
        const serverHasAppLock = Boolean(fresh.hasPinCode || fresh.hasPatternPath || fresh.biometricsEnabled);
        if (serverHasAppLock) {
          const curSec = settingsRef.current.security;
          const resolvedMethod: SecurityConfig['method'] = fresh.hasPatternPath && !fresh.hasPinCode
            ? 'pattern'
            : (fresh.hasPinCode ? 'pin' : (curSec?.method && curSec.method !== 'none' ? curSec.method : 'pattern'));
          const hydratedSec: SecurityConfig = {
            isEnabled: true,
            method: resolvedMethod,
            pinHash: curSec?.pinHash || '',
            patternHash: curSec?.patternHash || '',
            biometricsEnabled: Boolean(fresh.biometricsEnabled),
            hideBalances: Boolean(curSec?.hideBalances),
          };
          const secSettingsChanged =
            !curSec?.isEnabled ||
            curSec.method !== hydratedSec.method ||
            curSec.biometricsEnabled !== hydratedSec.biometricsEnabled;
          if (secSettingsChanged) {
            const hydratedSettings: AppSettings = {
              ...settingsRef.current,
              security: hydratedSec,
            };
            settingsRef.current = hydratedSettings;
            setSettings(hydratedSettings);
            storageService.saveSettings(hydratedSettings, fresh.id || currentAcc.id, 'ONLINE');
          }
          if (!interactiveAuthSessionRef.current) {
            setIsLocked(true);
          }
        }
        setActiveAccount((prev) => {
          if (prev.id === fresh.id) {
            const updated = {
              ...prev,
              email: fresh.email,
              name: fresh.name || fresh.username,
              username: fresh.username || prev.username,
              emailVerified: isFreshVerified,
              mode: 'ONLINE' as AppSyncMode,
            };
            storageService.updateAccount(prev.id, updated);
            return updated;
          }
          return prev;
        });
        setAccounts((prevAccounts) => {
          const nextAccounts = prevAccounts.map((a) => {
            if (a.id === fresh.id) {
              return {
                ...a,
                email: fresh.email,
                name: fresh.name || fresh.username,
                username: fresh.username || a.username,
                emailVerified: isFreshVerified,
                mode: 'ONLINE' as AppSyncMode,
              };
            }
            return {
              ...a,
              mode: 'ONLINE' as AppSyncMode,
            };
          });
          storageService.saveAccounts(nextAccounts);
          return nextAccounts;
        });
        if (
          typeof fresh.walletCash === 'number' &&
          initialRestoreCompletedRef.current &&
          !isFlushingOfflineDirectRef.current &&
          inFlightMutationsRef.current === 0 &&
          pendingVerificationCountRef.current === 0 &&
          inFlightVerifyTxIdsRef.current.size === 0 &&
          pendingEditCountRef.current === 0 &&
          inFlightEditTxIdsRef.current.size === 0 &&
          pendingTxQueueCountRef.current === 0 &&
          inFlightTxOpIdsRef.current.size === 0 &&
          Date.now() >= mutationCooldownUntilRef.current &&
          Date.now() - lastLocalWalletCashMutationRef.current >= 5000 &&
          shouldAcceptServerWalletCash(fresh)
        ) {
          const hasPendingUnloadFresh = Boolean(
            getPendingUnloadBackup(fresh.id, currentAcc.id) || getPendingUnloadBackup(fresh.id, 'acc_current')
          );
          const hasPendingOutboxFresh =
            storageService.getOfflineDirectOutboxForAccount(fresh.id, currentAcc.id).length > 0 ||
            (currentAcc.id === fresh.id && storageService.getOfflineDirectOutboxForAccount(fresh.id, 'acc_current').length > 0);
          const localDelTxs = storageService.getDeletedTransactionKeys(fresh.id, 'ONLINE');
          const localDelContacts = storageService.getDeletedContactKeys(fresh.id, 'ONLINE');
          const localTxs = storageService.getTransactions(fresh.id, 'ONLINE');
          const localContacts = storageService.getContacts(fresh.id, 'ONLINE');
          const hasManualBaseFlag = Boolean(
            settingsRef.current.hasManualBaseCash || storageService.getSettings(fresh.id, 'ONLINE').hasManualBaseCash
          );
          const isClearedState =
            currentAcc.mode !== 'ONLINE' &&
            !hasManualBaseFlag &&
            localTxs.length === 0 &&
            localContacts.length === 0 &&
            (localDelTxs.length > 0 || localDelContacts.length > 0);

          if (isClearedState) {
            recordAppliedServerWalletCash(fresh);
            storageService.saveWalletCash(0, fresh.id, 'ONLINE');
            if (currentAcc.mode === 'ONLINE') {
              currentWalletCashRef.current = 0;
              const nextClearedSettings = { ...settingsRef.current, currentWalletCash: 0 };
              settingsRef.current = nextClearedSettings;
              setSettings(nextClearedSettings);
            }
          } else if (
            !hasPendingUnloadFresh &&
            !hasPendingOutboxFresh &&
            !(hasManualBaseFlag && fresh.walletCash === 0 && currentWalletCashRef.current > 0)
          ) {
            recordAppliedServerWalletCash(fresh);
            storageService.saveWalletCash(fresh.walletCash, fresh.id, 'ONLINE');
            if (currentAcc.mode === 'ONLINE') {
              currentWalletCashRef.current = fresh.walletCash ?? 0;
              const nextFreshCashSettings = { ...settingsRef.current, currentWalletCash: fresh.walletCash ?? 0 };
              settingsRef.current = nextFreshCashSettings;
              setSettings(nextFreshCashSettings);
            }
          }
        }
        if (
          fresh.preferredCurrency &&
          inFlightMutationsRef.current === 0 &&
          Date.now() >= mutationCooldownUntilRef.current
        ) {
          const nextPrefSettings = {
            ...settingsRef.current,
            currency: fresh.preferredCurrency || settingsRef.current.currency,
            walletCurrency: fresh.walletCurrency || settingsRef.current.walletCurrency || fresh.preferredCurrency,
            secondaryCurrency: fresh.secondaryCurrency || settingsRef.current.secondaryCurrency,
          };
          settingsRef.current = nextPrefSettings;
          storageService.saveSettings(nextPrefSettings, currentAcc.id, currentAcc.mode);
          setSettings(nextPrefSettings);
        }
      }
      }).catch(() => {});
    }

    if (authUser) {
      initialRestoreCompletedRef.current = false;
      pendingPostRestoreSyncRef.current = false;
      apiService.restoreLedger({
        userId: authUser.id,
        accountId: currentAcc.id,
        mode: currentAcc.mode,
      }).then((res) => {
        if (
          inFlightMutationsRef.current > 0 ||
          Date.now() < mutationCooldownUntilRef.current ||
          activeAccountIdRef.current !== currentAcc.id
        ) {
          return;
        }
        if (res.success) {
          const pendingUnloadNow =
            getPendingUnloadBackup(authUser.id, currentAcc.id) ||
            getPendingUnloadBackup(authUser.id, 'acc_current');
          const resolvedHasManualBaseCash = Boolean(
            settingsRef.current.hasManualBaseCash ||
            loadedSettings.hasManualBaseCash ||
            res.hasManualBaseCash ||
            pendingUnloadNow?.hasManualBaseCash
          );
          let nextSettingsForRestore: AppSettings = {
            ...settingsRef.current,
            ...(resolvedHasManualBaseCash ? { hasManualBaseCash: true } : {}),
            ...(res.currency ? { currency: res.currency } : {}),
            ...(res.walletCurrency ? { walletCurrency: res.walletCurrency } : {}),
            ...(res.secondaryCurrency ? { secondaryCurrency: res.secondaryCurrency } : {}),
          };

          let nextContacts: Contact[] = contactsRef.current || [];
          let finalRestoredTxs: Transaction[] = transactionsRef.current || [];
          let shouldPushBack = Boolean(pendingUnloadNow);
          let unsyncedLocalTxs: Transaction[] = [];

          if (res.hasData) {
            if (Array.isArray(res.unfriendedPeers)) {
              const cleanUnfMount = Array.from(new Set(res.unfriendedPeers.map((u) => cleanUsername(u)).filter(Boolean)));
              unfriendedPeersRef.current = cleanUnfMount;
              setUnfriendedPeers(cleanUnfMount);
            }
            if (Array.isArray(res.deletedTransactionIds)) {
              for (const did of res.deletedTransactionIds) {
                if (did) {
                  deletedTxIdsRef.current.add(did);
                  storageService.trackDeletedTransactionKey(did, currentAcc.id);
                }
              }
            }
            if (Array.isArray(res.deletedContactIds)) {
              for (const dcid of res.deletedContactIds) {
                if (dcid) {
                  storageService.addDeletedContact(dcid, undefined, currentAcc.id, currentAcc.mode);
                }
              }
            }
            const deletedKeys = Array.from(new Set([
              ...storageService.getDeletedContactKeys(currentAcc.id, currentAcc.mode),
              ...(Array.isArray(res.deletedContactIds) ? res.deletedContactIds : []),
            ]));
            const archivedKeys = storageService.getArchivedContactKeys(currentAcc.id);
            const existingLocalContacts = (contactsRef.current && contactsRef.current.length > 0)
              ? contactsRef.current
              : storageService.getContacts(currentAcc.id, currentAcc.mode);

            const contactMergeRes = mergeServerAndLocalContacts({
              serverContacts: Array.isArray(res.contacts) ? res.contacts : [],
              localContacts: existingLocalContacts,
              deletedKeys,
              unfriendedPeers: Array.isArray(res.unfriendedPeers) ? res.unfriendedPeers : (unfriendedPeersRef.current || []),
              archivedKeys,
              hasServerData: Boolean(res.hasData),
            });
            for (const uk of contactMergeRes.keysToUntrackFromArchive) {
              storageService.untrackArchivedContactKey(uk, currentAcc.id);
            }
            nextContacts = contactMergeRes.contacts;
            if (contactMergeRes.needsLedgerSync) shouldPushBack = true;

            if (res.transactions && Array.isArray(res.transactions)) {
              const currentLocal = (transactionsRef.current && transactionsRef.current.length > 0)
                ? transactionsRef.current
                : storageService.getTransactions(currentAcc.id, currentAcc.mode);
              const modeFilteredServerTxs = res.transactions
                .filter(isTransactionOnline)
                .filter(
                  (t) =>
                    !deletedTxIdsRef.current.has(t.id) &&
                    (!t.originalTxId || !deletedTxIdsRef.current.has(t.originalTxId)) &&
                    !storageService.isTransactionDeleted(t.id, currentAcc.id, currentAcc.mode) &&
                    (!t.originalTxId || !storageService.isTransactionDeleted(t.originalTxId, currentAcc.id, currentAcc.mode))
                );
              let combinedTxs = [...modeFilteredServerTxs];
              if (currentLocal.length > 0) {
                const localMap = new Map(currentLocal.map((t) => [t.id, t]));
                combinedTxs = modeFilteredServerTxs.map((st) => {
                  if (st.isDeletedPeerSnapshot) {
                    return { ...st, isArchived: true, isImmutable: true };
                  }
                  const local = localMap.get(st.id);
                  if (local) {
                    const isLocalSettled = local.settled === true;
                    const isServerSettled = st.settled === true;
                    const modRec = reconcilePendingAmountModification(local, st);
                    const mergedExt = mergeClientExtensionHistories(local.extensionHistory, st.extensionHistory) || [];
                    const localRemCount = local.reminderCount || 0;
                    const serverRemCount = st.reminderCount || 0;
                    const mergedReminderCount = Math.max(localRemCount, serverRemCount);
                    const localRemAt = local.lastReminderSentAt ? new Date(local.lastReminderSentAt).getTime() : 0;
                    const serverRemAt = st.lastReminderSentAt ? new Date(st.lastReminderSentAt).getTime() : 0;
                    const mergedLastReminderSentAt =
                      localRemAt >= serverRemAt
                        ? (local.lastReminderSentAt || st.lastReminderSentAt)
                        : (st.lastReminderSentAt || local.lastReminderSentAt);
                    const stFinal =
                      st.status === 'CONFIRMED' ||
                      st.status === 'REJECTED' ||
                      st.status === 'CANCELLED' ||
                      Boolean((st as any).canceledBy);
                    const localFinal =
                      local.status === 'CONFIRMED' ||
                      local.status === 'REJECTED' ||
                      local.status === 'CANCELLED' ||
                      Boolean((local as any).canceledBy);
                    const stMs = st.updatedAt ? new Date(st.updatedAt).getTime() : 0;
                    const localMs = local.updatedAt ? new Date(local.updatedAt).getTime() : 0;
                    const isBilateralServerTx = !isDirectOnlyTransaction(st);

                    let mergedRestoreBase: any;
                    let preferServerBilateralMount = true;
                    if (stFinal && !localFinal) {
                      mergedRestoreBase = { ...local, ...st };
                    } else if (
                      shouldBilateralTxKeepLocalFinalStatus({
                        isBilateralServerTx,
                        stFinal,
                        localFinal,
                        isActivelyVerifyingInFlight: false,
                      })
                    ) {
                      mergedRestoreBase = { ...st, ...local };
                      preferServerBilateralMount = false;
                    } else if (!isBilateralServerTx && localMs > stMs) {
                      mergedRestoreBase = { ...st, ...local };
                      preferServerBilateralMount = false;
                    } else {
                      mergedRestoreBase = { ...local, ...st };
                    }
                    const localUnarchMs = local.isArchived === false && local.unarchivedAt ? new Date(local.unarchivedAt).getTime() : 0;
                    const stArchMs = st.isArchived ? Math.max(st.archivedAt ? new Date(st.archivedAt).getTime() : 0, st.updatedAt ? new Date(st.updatedAt).getTime() : 0) : 0;
                    const stUnarchMs = st.isArchived === false && st.unarchivedAt ? new Date(st.unarchivedAt).getTime() : 0;
                    const localArchMs = local.isArchived ? Math.max(local.archivedAt ? new Date(local.archivedAt).getTime() : 0, local.updatedAt ? new Date(local.updatedAt).getTime() : 0) : 0;
                    let resolvedTxArchived = Boolean(st.isArchived);
                    let resolvedTxArchivedAt = st.archivedAt;
                    let resolvedTxUnarchivedAt = st.unarchivedAt;
                    if (!local.isFormerFriendTx && !local.isDeletedPeerSnapshot && !st.isFormerFriendTx && !st.isDeletedPeerSnapshot) {
                      if (st.isArchived && local.isArchived === false && localUnarchMs > 0 && localUnarchMs >= stArchMs) {
                        resolvedTxArchived = false;
                        resolvedTxArchivedAt = undefined;
                        resolvedTxUnarchivedAt = local.unarchivedAt;
                        shouldPushBack = true;
                      } else if (!st.isArchived && local.isArchived && localArchMs > stUnarchMs) {
                        resolvedTxArchived = true;
                        resolvedTxArchivedAt = local.archivedAt || st.archivedAt;
                        resolvedTxUnarchivedAt = undefined;
                        shouldPushBack = true;
                      } else if (st.isArchived === false && stUnarchMs >= localArchMs) {
                        resolvedTxArchived = false;
                        resolvedTxArchivedAt = undefined;
                        resolvedTxUnarchivedAt = st.unarchivedAt;
                      }
                    }
                    const isRestoredUndatedCf = isUndatedConfirmedCashflow(mergedRestoreBase) || isUndatedConfirmedCashflow(st);
                    const resolvedRestoredSettled = Boolean(isLocalSettled || isServerSettled || isRestoredUndatedCf);
                    const mergedRestoredRemaining = isRestoredUndatedCf
                      ? undefined
                      : resolvedRestoredSettled
                      ? 0
                      : preferServerBilateralMount && st.originalAmount !== local.originalAmount
                      ? st.remainingAmount !== undefined
                        ? st.remainingAmount
                        : st.originalAmount || 0
                      : Math.min(
                          local.remainingAmount !== undefined ? local.remainingAmount : (local.originalAmount || 0),
                          st.remainingAmount !== undefined ? st.remainingAmount : (st.originalAmount || 0)
                        );
                    const mergedObj: any = {
                      ...mergedRestoreBase,
                      isArchived: resolvedTxArchived,
                      archivedAt: resolvedTxArchived ? resolvedTxArchivedAt : undefined,
                      ...(resolvedTxUnarchivedAt ? { unarchivedAt: resolvedTxUnarchivedAt } : {}),
                      settled: resolvedRestoredSettled,
                      settledAt: resolvedRestoredSettled ? (mergedRestoreBase.settledAt || st.settledAt || local.settledAt) : undefined,
                      remainingAmount: mergedRestoredRemaining,
                      repaymentHistory: mergeClientRepaymentHistories(local.repaymentHistory, st.repaymentHistory),
                      amountModificationHistory: modRec.amountModificationHistory,
                      pendingAmountModification: modRec.pendingAmountModification,
                      negotiationTimestamps: modRec.negotiationTimestamps,
                      pendingEditTimestamps: modRec.pendingEditTimestamps,
                      settlementRequestTimestamps: modRec.settlementRequestTimestamps,
                      ...(modRec.directEditTimestamps ? { directEditTimestamps: modRec.directEditTimestamps } : {}),
                      ...(modRec.extensionTimestamps ? { extensionTimestamps: modRec.extensionTimestamps } : {}),
                      ...(modRec.settlementLimitResetAt ? { settlementLimitResetAt: modRec.settlementLimitResetAt } : {}),
                      negotiationCount: modRec.negotiationCount,
                      ...(mergedReminderCount > 0 ? { reminderCount: mergedReminderCount } : {}),
                      ...(mergedLastReminderSentAt ? { lastReminderSentAt: mergedLastReminderSentAt } : {}),
                      ...(mergedExt.length > 0 ? { extensionHistory: mergedExt } : {}),
                    };
                    if (!resolvedTxArchived) delete mergedObj.archivedAt;
                    if (preferServerBilateralMount) {
                      if (!st.pendingExtension) delete mergedObj.pendingExtension;
                      if (!st.pendingSettlement) delete mergedObj.pendingSettlement;
                    }
                    return mergedObj;
                  }
                  return st;
                });
                for (const lt of currentLocal) {
                  const isDeleted = storageService.isTransactionDeleted(lt.id, currentAcc.id, currentAcc.mode) ||
                                    deletedTxIdsRef.current.has(lt.id) ||
                                    (lt.originalTxId && (storageService.isTransactionDeleted(lt.originalTxId, currentAcc.id, currentAcc.mode) || deletedTxIdsRef.current.has(lt.originalTxId)));
                  if (!isDeleted) {
                    if (!combinedTxs.some((t) => t.id === lt.id || (lt.originalTxId && t.originalTxId === lt.originalTxId))) {
                      combinedTxs.push(lt);
                      unsyncedLocalTxs.push(lt);
                    }
                  }
                }
              }
              const rawRestoredTxs = deduplicateLedgerTransactions(combinedTxs).filter(isTransactionOnline);
              const prunedRestored = pruneExpiredPendingRequests(rawRestoredTxs);
              finalRestoredTxs = prunedRestored.transactions;
              if (prunedRestored.changed) {
                notificationService.pruneExpiredPendingRequestNotifications(prunedRestored, currentAcc.id);
              }
              if (nextContacts && finalRestoredTxs.some((t) => !t.isArchived && t.status === 'PENDING_APPROVAL' && t.targetUsername)) {
                const nowPollUnarchIso = new Date().toISOString();
                let anyPeerAutoUnarchived = false;
                const activePendingPeers = new Set(
                  finalRestoredTxs
                    .filter((t) => !t.isArchived && t.status === 'PENDING_APPROVAL' && (t.senderUsername || t.targetUsername))
                    .flatMap((t) => [cleanUsername(t.senderUsername), cleanUsername(t.targetUsername), cleanUsername(t.contactName)])
                    .filter(Boolean)
                );
                const myCleanPoll = cleanUsername(authUser?.username || currentAcc.username || currentAcc.name);
                activePendingPeers.delete(myCleanPoll);
                nextContacts = nextContacts.map((c) => {
                  if (!c || !c.isArchived || !isFriendContact(c)) return c;
                  const cU = cleanUsername(c.username || c.name);
                  if (!cU || !activePendingPeers.has(cU)) return c;
                  anyPeerAutoUnarchived = true;
                  storageService.untrackArchivedContactKey(c.id, currentAcc.id);
                  if (c.userId) storageService.untrackArchivedContactKey(`friend-uid:${String(c.userId).trim().toLowerCase()}`, currentAcc.id);
                  storageService.untrackArchivedContactKey(`friend-user:${cU}`, currentAcc.id);
                  storageService.untrackArchivedContactKey(`friend:${cU}`, currentAcc.id);
                  const unC: Contact = { ...c, isArchived: false, archivedAt: undefined, unarchivedAt: nowPollUnarchIso, updatedAt: nowPollUnarchIso };
                  delete unC.archivedAt;
                  return unC;
                });
                if (anyPeerAutoUnarchived) {
                  finalRestoredTxs = finalRestoredTxs.map((t) => {
                    if (!t.isArchived || t.isDeletedPeerSnapshot || t.isFormerFriendTx) return t;
                    const tPeer = cleanUsername(t.senderUsername === myCleanPoll ? t.targetUsername : t.senderUsername) || cleanUsername(t.contactName);
                    if (tPeer && activePendingPeers.has(tPeer)) {
                      const nextT: Transaction = { ...t, isArchived: false, archivedAt: undefined, unarchivedAt: nowPollUnarchIso };
                      delete nextT.archivedAt;
                      return nextT;
                    }
                    return t;
                  });
                }
              }
              setTransactions(finalRestoredTxs);
              transactionsRef.current = finalRestoredTxs;
              storageService.saveTransactions(finalRestoredTxs, currentAcc.id, currentAcc.mode);
              nextContacts = recalculateContactBalances(nextContacts, finalRestoredTxs);
              if (unsyncedLocalTxs.length > 0 || combinedTxs.length > modeFilteredServerTxs.length) {
                shouldPushBack = true;
              }
            }
            if (nextContacts) {
              setContacts(nextContacts);
              contactsRef.current = nextContacts;
              storageService.saveContacts(nextContacts, currentAcc.id, currentAcc.mode);
            }
          }

          const pendingOutboxMount = [
            ...storageService.getOfflineDirectOutboxForAccount(authUser.id, currentAcc.id),
            ...(currentAcc.id === authUser.id ? storageService.getOfflineDirectOutboxForAccount(authUser.id, 'acc_current') : []),
          ];
          const pendingOutboxMountTxIds = new Set(pendingOutboxMount.map((o) => o.transaction?.id).filter(Boolean));
          if (pendingOutboxMount.length > 0) {
            for (const oq of pendingOutboxMount) {
              const oTx = oq?.transaction;
              if (!oTx?.id) continue;
              if (!finalRestoredTxs.some((t) => t.id === oTx.id)) {
                finalRestoredTxs = [{ ...oTx, offlinePendingSync: true }, ...finalRestoredTxs];
              }
            }
            if (finalRestoredTxs.length > 0) {
              finalRestoredTxs = deduplicateLedgerTransactions(finalRestoredTxs).filter(isTransactionOnline);
              setTransactions(finalRestoredTxs);
              transactionsRef.current = finalRestoredTxs;
              storageService.saveTransactions(finalRestoredTxs, currentAcc.id, currentAcc.mode);
              nextContacts = recalculateContactBalances(nextContacts, finalRestoredTxs);
              setContacts(nextContacts);
              contactsRef.current = nextContacts;
              storageService.saveContacts(nextContacts, currentAcc.id, currentAcc.mode);
            }
          }

          // Reconcile Wallet Cash AFTER contact & transaction merge so unsynced local txs and hasManualBaseCash are preserved
          let resolvedCash = typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : loadedWalletCash;
          if (currentAcc.mode === 'ONLINE') {
            const localDelTxs = storageService.getDeletedTransactionKeys(currentAcc.id, 'ONLINE');
            const localDelContacts = storageService.getDeletedContactKeys(currentAcc.id, 'ONLINE');
            const isClearedState =
              typeof res.walletCash === 'number' &&
              res.walletCash <= 0.001 &&
              !resolvedHasManualBaseCash &&
              finalRestoredTxs.length === 0 &&
              nextContacts.length === 0 &&
              (localDelTxs.length > 0 || localDelContacts.length > 0);

            if (isClearedState) {
              resolvedCash = 0;
              storageService.saveWalletCash(0, currentAcc.id, 'ONLINE');
              currentWalletCashRef.current = 0;
            } else if (unsyncedLocalTxs.length > 0 || pendingOutboxMount.length > 0 || Boolean(pendingUnloadNow)) {
              const baseWalletCurr = (nextSettingsForRestore.walletCurrency || 'USD') as CurrencyCode;
              if (pendingUnloadNow && typeof pendingUnloadNow.walletCash === 'number') {
                resolvedCash = pendingUnloadNow.walletCash;
              } else if (
                typeof res.walletCash === 'number' &&
                Math.abs(resolvedCash - res.walletCash) < 0.001
              ) {
                const combinedUnsyncedForCash = [
                  ...unsyncedLocalTxs,
                  ...pendingOutboxMount
                    .map((o) => o.transaction)
                    .filter((ot) => ot && !unsyncedLocalTxs.some((u) => u.id === ot.id)),
                ];
                resolvedCash = resolveMountRestoreWalletCash(res.walletCash, combinedUnsyncedForCash, baseWalletCurr);
              }
              storageService.saveWalletCash(resolvedCash, currentAcc.id, 'ONLINE');
              currentWalletCashRef.current = resolvedCash;
              if (unsyncedLocalTxs.some((u) => !pendingOutboxMountTxIds.has(u.id)) || Boolean(pendingUnloadNow)) {
                shouldPushBack = true;
              }
            } else if (typeof res.walletCash === 'number' && Date.now() >= mutationCooldownUntilRef.current) {
              if (resolvedHasManualBaseCash && res.walletCash === 0 && resolvedCash > 0) {
                shouldPushBack = true;
              } else {
                resolvedCash = res.walletCash;
                storageService.saveWalletCash(resolvedCash, currentAcc.id, 'ONLINE');
                currentWalletCashRef.current = resolvedCash;
              }
            }
          }

          nextSettingsForRestore = {
            ...nextSettingsForRestore,
            currentWalletCash: resolvedCash,
            ...(resolvedHasManualBaseCash ? { hasManualBaseCash: true } : {}),
          };
          settingsRef.current = nextSettingsForRestore;
          setSettings(nextSettingsForRestore);
          storageService.saveSettings(nextSettingsForRestore, currentAcc.id, currentAcc.mode);

          if (pendingPostRestoreSyncRef.current) {
            shouldPushBack = true;
            pendingPostRestoreSyncRef.current = false;
          }
          initialRestoreCompletedRef.current = true;
          if (pendingOutboxMount.length > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            void flushOfflineDirectOutboxRef.current();
          }
          if (shouldPushBack && authUser && pendingOutboxMount.length === 0) {
            syncCurrentLedger(nextContacts, finalRestoredTxs, resolvedCash, nextSettingsForRestore);
            if (currentAcc.id !== 'acc_current') {
              clearPendingUnloadBackup(authUser.id, 'acc_current');
            }
          } else if (pendingUnloadNow && authUser) {
            clearPendingUnloadBackup(authUser.id, currentAcc.id);
            clearPendingUnloadBackup(authUser.id, 'acc_current');
          }
        }
      }).catch(() => {}).finally(() => {
        initialRestoreCompletedRef.current = true;
        if (
          pendingPostRestoreSyncRef.current &&
          activeAccountIdRef.current === currentAcc.id &&
          inFlightMutationsRef.current === 0
        ) {
          pendingPostRestoreSyncRef.current = false;
          syncCurrentLedgerRef.current(
            contactsRef.current,
            transactionsRef.current,
            currentWalletCashRef.current,
            settingsRef.current
          );
        }
      });

      apiService.validateSession().then((valRes) => {
        if (valRes && (valRes.accountDeleted || valRes.sessionRevoked)) {
          forcedLogoutHandlerRef.current(
            valRes.error ||
              (valRes.accountDeleted
                ? (loadedSettings.language === 'ar' ? 'تم إبطال هذه الجلسة أو حذف الحساب' : 'Session revoked or account deleted')
                : (loadedSettings.language === 'ar' ? 'تم تغيير كلمة المرور، يرجى تسجيل الدخول مجدداً' : 'Password changed, please sign in again'))
          );
        }
      }).catch(() => {});
    } else {
      initialRestoreCompletedRef.current = true;
    }
  }, []);

  // Self-Healing Invariant: If all transactions and contacts have been deleted,
  // reconcile any orphan cash balance left over from deleted direct transactions back to 0!
  useEffect(() => {
    const effectiveTxs = transactions.filter(isTransactionOnline);
    const effectiveContacts = contacts.filter(isContactOnline);
    const currentCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);

    const hasPendingOfflineDirectForSelfHeal = Boolean(
      authUser?.id &&
      activeAccount.mode === 'ONLINE' &&
      (storageService.getOfflineDirectOutboxForAccount(authUser.id, activeAccount.id).length > 0 ||
        (activeAccount.id === authUser.id && storageService.getOfflineDirectOutboxForAccount(authUser.id, 'acc_current').length > 0))
    );

    if (
      initialRestoreCompletedRef.current &&
      !isFlushingOfflineDirectRef.current &&
      inFlightMutationsRef.current === 0 &&
      pendingVerificationCountRef.current === 0 &&
      inFlightVerifyTxIdsRef.current.size === 0 &&
      pendingEditCountRef.current === 0 &&
      inFlightEditTxIdsRef.current.size === 0 &&
      pendingTxQueueCountRef.current === 0 &&
      inFlightTxOpIdsRef.current.size === 0 &&
      Date.now() >= mutationCooldownUntilRef.current &&
      !hasPendingOfflineDirectForSelfHeal
    ) {
      const deletedTxKeys = storageService.getDeletedTransactionKeys(activeAccount.id, activeAccount.mode);
      const deletedContactKeys = storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode);
      const cashResetCheck = reconcileEmptyLedgerCash({
        effectiveTransactionsCount: effectiveTxs.length,
        effectiveContactsCount: effectiveContacts.length,
        currentCashUSD: currentCash,
        hasManualBaseCash: Boolean(settings.hasManualBaseCash || settingsRef.current.hasManualBaseCash),
        deletedTxKeys,
        deletedContactKeys,
      });
      if (cashResetCheck.shouldResetCash) {
        currentWalletCashRef.current = 0;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        storageService.saveWalletCash(0, activeAccount.id, activeAccount.mode);
        const nextSettings = { ...settingsRef.current, currentWalletCash: 0 };
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
        storageService.saveSettings(nextSettings, activeAccount.id, activeAccount.mode);
        if (authUser && activeAccount.mode === 'ONLINE') {
          apiService.updateSessionUser({ walletCash: 0 });
          saveRegisteredUser({ ...authUser, walletCash: 0 });
        }
        syncCurrentLedger([], [], 0, nextSettings);
      }
    }
  }, [contacts.length, transactions.length, settings.currentWalletCash, activeAccount.id, activeAccount.mode]);



  // Helper to dynamically switch and isolate ledgers per account and per mode
  const loadAccountLedger = (acc: UserAccount | null | undefined) => {
    if (!acc || !acc.id) return;
    // Save & flush any queued backups for the outgoing account BEFORE clearing local refs/UI
    const prevAccId = activeAccountIdRef.current;
    const isSwitchingAccount = Boolean(prevAccId && prevAccId !== acc.id);
    if (isSwitchingAccount && !deletedAccountIdsRef.current.has(prevAccId)) {
      storageService.saveContacts(contactsRef.current || [], prevAccId, 'ONLINE');
      storageService.saveTransactions(transactionsRef.current || [], prevAccId, 'ONLINE');
      storageService.saveWalletCash(currentWalletCashRef.current ?? 0, prevAccId, 'ONLINE');
      storageService.saveSettings(settingsRef.current, prevAccId, 'ONLINE');
      flushPendingBackupsNow();
    } else if (prevAccId && !deletedAccountIdsRef.current.has(prevAccId)) {
      flushPendingBackupsNow();
    }

    if (isSwitchingAccount) {
      activeAccountEpochRef.current += 1;
      inFlightMutationsRef.current = 0;
      mutationCooldownUntilRef.current = 0;
      lastLocalWalletCashMutationRef.current = 0;
      lastAppliedWalletCashUpdatedAtRef.current = 0;
      lastAppliedWalletCashVersionRef.current = 0;
      deletedTxIdsRef.current = new Set();
      pendingCancelTxIdsRef.current.clear();
      pendingTxQueueCountRef.current = 0;
      inFlightTxOpIdsRef.current.clear();
      inFlightTxOpCountsRef.current.clear();
      deferredAutoBackupRef.current = null;
      accountTxQueueRef.current = Promise.resolve();
    }
    const loadEpoch = activeAccountEpochRef.current;

    // Zero State Bleed: Clear screen immediately to prevent any residual bleed from previous account
    setContacts([]);
    setTransactions([]);
    setAcceptedFriends([]);
    setFriendRequestsCount(0);

    const sessionUser = apiService.getCurrentSession()?.user;
    const effectiveUserId =
      (authUserRef.current?.id && (authUserRef.current.id === acc.id || !acc.id.startsWith('u_'))
        ? authUserRef.current.id
        : undefined) ||
      (sessionUser?.id && (sessionUser.id === acc.id || !acc.id.startsWith('u_'))
        ? sessionUser.id
        : undefined) ||
      acc.id ||
      authUserRef.current?.id ||
      authUser?.id ||
      '';
    const isMainForUser = Boolean(effectiveUserId && (acc.id === effectiveUserId || acc.id === 'acc_current'));

    const accSettings = storageService.getSettings(acc.id, acc.mode);
    const pendingUnloadAcc =
      getPendingUnloadBackup(effectiveUserId, acc.id) ||
      (effectiveUserId !== acc.id ? getPendingUnloadBackup(acc.id, acc.id) : null) ||
      (isMainForUser ? getPendingUnloadBackup(effectiveUserId, 'acc_current') : null);
    let accContacts = storageService.getContacts(acc.id, acc.mode);
    let accTxs = storageService.getTransactions(acc.id, acc.mode);
    let accCash = storageService.getWalletCash(acc.id, acc.mode);
    let accHasManualBase = Boolean(accSettings.hasManualBaseCash || pendingUnloadAcc?.hasManualBaseCash);

    if (pendingUnloadAcc) {
      if (Array.isArray(pendingUnloadAcc.deletedTransactionIds)) {
        for (const did of pendingUnloadAcc.deletedTransactionIds) {
          if (did) {
            deletedTxIdsRef.current.add(did);
            storageService.trackDeletedTransactionKey(did, acc.id, acc.mode);
          }
        }
      }
      if (Array.isArray(pendingUnloadAcc.deletedContactIds)) {
        for (const dcid of pendingUnloadAcc.deletedContactIds) {
          if (dcid) {
            storageService.addDeletedContact(dcid, undefined, acc.id, acc.mode);
          }
        }
      }
      if (Array.isArray(pendingUnloadAcc.contacts) && pendingUnloadAcc.contacts.length > 0) {
        accContacts = mergeServerAndLocalContacts({
          serverContacts: pendingUnloadAcc.contacts,
          localContacts: accContacts,
          deletedKeys: storageService.getDeletedContactKeys(acc.id, acc.mode),
          unfriendedPeers: unfriendedPeersRef.current || [],
          archivedKeys: storageService.getArchivedContactKeys(acc.id),
          hasServerData: true,
        }).contacts;
        storageService.saveContacts(accContacts, acc.id, acc.mode);
      }
      if (Array.isArray(pendingUnloadAcc.transactions) && pendingUnloadAcc.transactions.length > 0) {
        const txMap = new Map(accTxs.map((t) => [t.id, t]));
        for (const pt of pendingUnloadAcc.transactions) {
          if (pt?.id) txMap.set(pt.id, { ...(txMap.get(pt.id) || {}), ...pt });
        }
        accTxs = deduplicateLedgerTransactions(Array.from(txMap.values()));
        storageService.saveTransactions(accTxs, acc.id, acc.mode);
      }
      if (typeof pendingUnloadAcc.walletCash === 'number') {
        accCash = pendingUnloadAcc.walletCash;
        storageService.saveWalletCash(accCash, acc.id, acc.mode);
      }
    }

    if (acc.mode === 'ONLINE') {
      const cachedFriends = storageService.getFriends(acc.id);
      setAcceptedFriends(cachedFriends);
    }

    // Refresh deletedTxIdsRef strictly from THIS account & mode's isolated keys
    const rehydratedDeleted = new Set([
      ...(isSwitchingAccount ? [] : Array.from(deletedTxIdsRef.current)),
      ...storageService.getGlobalDeletedTransactionKeys(acc.id, acc.mode),
      ...storageService.getDeletedTransactionKeys(acc.id, acc.mode),
    ]);
    deletedTxIdsRef.current = rehydratedDeleted;

    setContacts(accContacts);
    contactsRef.current = accContacts;
    setTransactions(accTxs);
    transactionsRef.current = accTxs;
    activeAccountRef.current = acc;
    activeAccountIdRef.current = acc.id;
    currentWalletCashRef.current = accCash;
    if (pendingUnloadAcc && typeof pendingUnloadAcc.walletCash === 'number') {
      lastLocalWalletCashMutationRef.current = Date.now();
    }
    const initialNextAccSettings: AppSettings = {
      ...settingsRef.current,
      ...accSettings,
      ...(accHasManualBase ? { hasManualBaseCash: true } : {}),
      currentWalletCash: accCash,
    };
    settingsRef.current = initialNextAccSettings;
    setSettings(initialNextAccSettings);
    // Zero State Bleed: Load notifications specifically for switched account
    setNotifications(notificationService.getNotifications(acc.id));

    if (effectiveUserId) {
      initialRestoreCompletedRef.current = false;
      pendingPostRestoreSyncRef.current = false;
      apiService.restoreLedger({
        userId: effectiveUserId,
        accountId: acc.id,
        mode: acc.mode,
      }).then((res) => {
        if (activeAccountIdRef.current !== acc.id || loadEpoch !== activeAccountEpochRef.current) {
          return;
        }
        if (res && (res.accountDeleted || res.sessionRevoked || res.forceLogout)) {
          forcedLogoutHandlerRef.current(res.error, effectiveUserId);
          return;
        }
        if (
          inFlightMutationsRef.current > 0 ||
          Date.now() < mutationCooldownUntilRef.current
        ) {
          return;
        }
        if (res.success) {
          const resolvedHasManualBase = Boolean(
            accHasManualBase || settingsRef.current.hasManualBaseCash || res.hasManualBaseCash
          );
          let hasUnsyncedLocalTxs = Boolean(pendingUnloadAcc);
          let needsContactLedgerSync = false;
          let finalNextSettings: AppSettings = {
            ...settingsRef.current,
            ...(resolvedHasManualBase ? { hasManualBaseCash: true } : {}),
            ...(res.currency ? { currency: res.currency } : {}),
            ...(res.walletCurrency ? { walletCurrency: res.walletCurrency } : {}),
            ...(res.secondaryCurrency ? { secondaryCurrency: res.secondaryCurrency } : {}),
          };

          if (res.hasData) {
            if (Array.isArray(res.unfriendedPeers)) {
              const cleanUnf = Array.from(new Set(res.unfriendedPeers.map((u) => cleanUsername(u)).filter(Boolean)));
              unfriendedPeersRef.current = cleanUnf;
              setUnfriendedPeers(cleanUnf);
            }
            if (Array.isArray(res.deletedTransactionIds)) {
              for (const did of res.deletedTransactionIds) {
                if (did) {
                  deletedTxIdsRef.current.add(did);
                  storageService.trackDeletedTransactionKey(did, acc.id);
                }
              }
            }
            if (Array.isArray(res.deletedContactIds)) {
              for (const dcid of res.deletedContactIds) {
                if (dcid) {
                  storageService.addDeletedContact(dcid, undefined, acc.id, acc.mode);
                }
              }
            }
            const archivedKeysAcc = storageService.getArchivedContactKeys(acc.id);
            const localAccContacts = storageService.getContacts(acc.id, acc.mode);
            const deletedKeysAcc = Array.from(new Set([
              ...storageService.getDeletedContactKeys(acc.id, acc.mode),
              ...(Array.isArray(res.deletedContactIds) ? res.deletedContactIds : []),
            ]));
            const loadContactMerge = mergeServerAndLocalContacts({
              serverContacts: Array.isArray(res.contacts) ? res.contacts : [],
              localContacts: localAccContacts,
              deletedKeys: deletedKeysAcc,
              unfriendedPeers: Array.isArray(res.unfriendedPeers) ? res.unfriendedPeers : (unfriendedPeersRef.current || []),
              archivedKeys: archivedKeysAcc,
              hasServerData: Boolean(res.hasData),
            });
            if (loadContactMerge.needsLedgerSync) needsContactLedgerSync = true;
            for (const uk of loadContactMerge.keysToUntrackFromArchive) {
              storageService.untrackArchivedContactKey(uk, acc.id);
            }
            const contactArchLookupById = new Map<string, { isArchived: boolean; archMs: number; unarchMs: number; archivedAt?: string }>();
            for (const mc of loadContactMerge.contacts) {
              const isArch = Boolean(mc.isArchived);
              if (mc.id) {
                contactArchLookupById.set(String(mc.id).toLowerCase(), {
                  isArchived: isArch,
                  archMs: isArch && mc.archivedAt ? new Date(mc.archivedAt).getTime() : 0,
                  unarchMs: !isArch && mc.unarchivedAt ? new Date(mc.unarchivedAt).getTime() : 0,
                  archivedAt: mc.archivedAt,
                });
              }
            }
            const localAccTxs = storageService.getTransactions(acc.id, acc.mode);
            const serverFilteredTxs = (Array.isArray(res.transactions) ? res.transactions : [])
              .filter(isTransactionOnline)
              .filter(
                (t) =>
                  !deletedTxIdsRef.current.has(t.id) &&
                  (!t.originalTxId || !deletedTxIdsRef.current.has(t.originalTxId)) &&
                  !storageService.isTransactionDeleted(t.id, acc.id, acc.mode) &&
                  (!t.originalTxId || !storageService.isTransactionDeleted(t.originalTxId, acc.id, acc.mode))
              )
              .map((t) => {
                const pInfo = t.contactId ? contactArchLookupById.get(String(t.contactId).toLowerCase()) : undefined;
                if (pInfo && !t.isDeletedPeerSnapshot && !t.isFormerFriendTx) {
                  if (!pInfo.isArchived && pInfo.unarchMs > 0 && pInfo.unarchMs >= (t.archivedAt ? new Date(t.archivedAt).getTime() : 0)) {
                    const nextT: any = { ...t, isArchived: false, archivedAt: undefined, unarchivedAt: new Date(pInfo.unarchMs).toISOString() };
                    delete nextT.archivedAt;
                    return nextT;
                  }
                  if (pInfo.isArchived) {
                    return { ...t, isArchived: true, archivedAt: t.archivedAt || pInfo.archivedAt || new Date().toISOString() };
                  }
                }
                return t;
              });
            const pendingOutboxLoad = effectiveUserId
              ? [
                  ...storageService.getOfflineDirectOutboxForAccount(effectiveUserId, acc.id),
                  ...(isMainForUser ? storageService.getOfflineDirectOutboxForAccount(effectiveUserId, 'acc_current') : []),
                ]
              : [];
            const mergedLoadTxs = [...serverFilteredTxs];
            for (const oq of pendingOutboxLoad) {
              const oTx = oq?.transaction;
              if (!oTx?.id) continue;
              if (!mergedLoadTxs.some((t) => t.id === oTx.id)) {
                mergedLoadTxs.push({ ...oTx, offlinePendingSync: true });
              }
            }
            for (const lt of localAccTxs) {
              const isDel = storageService.isTransactionDeleted(lt.id, acc.id, acc.mode) ||
                deletedTxIdsRef.current.has(lt.id) ||
                (lt.originalTxId && (storageService.isTransactionDeleted(lt.originalTxId, acc.id, acc.mode) || deletedTxIdsRef.current.has(lt.originalTxId)));
              if (!isDel && !mergedLoadTxs.some((t) => t.id === lt.id || (lt.originalTxId && t.originalTxId === lt.originalTxId))) {
                mergedLoadTxs.push(lt);
                if (!pendingOutboxLoad.some((oq) => oq.transaction?.id === lt.id)) {
                  hasUnsyncedLocalTxs = true;
                }
              }
            }
            const cleanRestoredTxs = deduplicateLedgerTransactions(mergedLoadTxs).filter(isTransactionOnline);
            setTransactions(cleanRestoredTxs);
            transactionsRef.current = cleanRestoredTxs;
            storageService.saveTransactions(cleanRestoredTxs, acc.id, acc.mode);

            if (loadContactMerge.contacts.length > 0) {
              const recalculatedContacts = recalculateContactBalances(loadContactMerge.contacts, transactionsRef.current);
              setContacts(recalculatedContacts);
              contactsRef.current = recalculatedContacts;
              storageService.saveContacts(recalculatedContacts, acc.id, acc.mode);
            } else {
              const baseContactsForRecalc = contactsRef.current.length > 0 ? [] : loadContactMerge.contacts;
              setContacts(baseContactsForRecalc);
              contactsRef.current = baseContactsForRecalc;
              storageService.saveContacts(baseContactsForRecalc, acc.id, acc.mode);
            }
          } else if (pendingUnloadAcc) {
            if (Array.isArray(pendingUnloadAcc.contacts) && pendingUnloadAcc.contacts.length > 0) {
              const recalculated = recalculateContactBalances(pendingUnloadAcc.contacts, transactionsRef.current);
              setContacts(recalculated);
              contactsRef.current = recalculated;
              storageService.saveContacts(recalculated, acc.id, acc.mode);
            }
          }

          const hasPendingOutboxAfterMerge = effectiveUserId
            ? storageService.getOfflineDirectOutboxForAccount(effectiveUserId, acc.id).length > 0 ||
              (isMainForUser && storageService.getOfflineDirectOutboxForAccount(effectiveUserId, 'acc_current').length > 0)
            : false;

          let needsCashPush = false;
          const localDelTxs = storageService.getDeletedTransactionKeys(acc.id, acc.mode);
          const localDelContacts = storageService.getDeletedContactKeys(acc.id, acc.mode);
          const isClearedState =
            !resolvedHasManualBase &&
            (transactionsRef.current || []).length === 0 &&
            (contactsRef.current || []).length === 0 &&
            (localDelTxs.length > 0 || localDelContacts.length > 0);

          if (typeof res.walletCash === 'number' && !hasUnsyncedLocalTxs && !hasPendingOutboxAfterMerge) {
            const isManualCashAhead = resolvedHasManualBase && res.walletCash === 0 && currentWalletCashRef.current > 0;
            const freshCash = isClearedState
              ? 0
              : (isManualCashAhead ? currentWalletCashRef.current : res.walletCash);
            if ((isClearedState && res.walletCash !== 0) || isManualCashAhead) {
              needsCashPush = true;
            }
            storageService.saveWalletCash(freshCash, acc.id, acc.mode);
            currentWalletCashRef.current = freshCash;
            finalNextSettings = {
              ...finalNextSettings,
              currentWalletCash: freshCash,
            };
          } else {
            if (resolvedHasManualBase && currentWalletCashRef.current > 0 && (typeof res.walletCash !== 'number' || res.walletCash === 0)) {
              needsCashPush = true;
            }
            finalNextSettings = {
              ...finalNextSettings,
              currentWalletCash: currentWalletCashRef.current,
            };
          }
          settingsRef.current = finalNextSettings;
          setSettings(finalNextSettings);
          storageService.saveSettings(finalNextSettings, acc.id, acc.mode);

          const hadPendingPostRestore = pendingPostRestoreSyncRef.current;
          pendingPostRestoreSyncRef.current = false;
          const shouldPushLoad = Boolean(
            pendingUnloadAcc ||
            hasUnsyncedLocalTxs ||
            needsContactLedgerSync ||
            needsCashPush ||
            hadPendingPostRestore
          );
          initialRestoreCompletedRef.current = true;
          if (hasPendingOutboxAfterMerge && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            void flushOfflineDirectOutboxRef.current();
          }
          if (shouldPushLoad && !hasPendingOutboxAfterMerge) {
            syncCurrentLedger(contactsRef.current, transactionsRef.current, currentWalletCashRef.current, finalNextSettings);
            if (isMainForUser && acc.id !== 'acc_current') {
              clearPendingUnloadBackup(effectiveUserId, 'acc_current');
            }
          } else if (pendingUnloadAcc) {
            clearPendingUnloadBackup(effectiveUserId, acc.id);
            if (effectiveUserId !== acc.id) clearPendingUnloadBackup(acc.id, acc.id);
            if (isMainForUser) clearPendingUnloadBackup(effectiveUserId, 'acc_current');
          }
        }
      }).catch(() => {}).finally(() => {
        if (activeAccountIdRef.current !== acc.id || loadEpoch !== activeAccountEpochRef.current) return;
        initialRestoreCompletedRef.current = true;
        if (
          pendingPostRestoreSyncRef.current &&
          activeAccountIdRef.current === acc.id &&
          inFlightMutationsRef.current === 0
        ) {
          pendingPostRestoreSyncRef.current = false;
          syncCurrentLedgerRef.current(
            contactsRef.current,
            transactionsRef.current,
            currentWalletCashRef.current,
            settingsRef.current
          );
        }
      });
    }
  };

  // Background fast-sync for online mode to receive transactions and status updates in real time
  useEffect(() => {
    if (activeAccount.mode !== 'ONLINE' || !authUser || !authUser.emailVerified || !isNetworkOnline) return;

    const bootPruned = storageService.consumeLastPrunedPendingRequests(activeAccount.id);
    if (bootPruned) {
      notificationService.pruneExpiredPendingRequestNotifications(bootPruned, activeAccount.id);
    }

    let isSyncing = false;
    const pollLedger = async () => {
      const pollUid = authUser.id;
      const pollEpoch = activeAccountEpochRef.current;
      const pollAccId = activeAccount.id;
      const sessionUid = apiService.getCurrentSession()?.user?.id;
      if (
        !initialRestoreCompletedRef.current ||
        !isNetworkOnline ||
        isSyncing ||
        isFlushingOfflineDirectRef.current ||
        apiService.isAuthTransitionInFlight() ||
        inFlightMutationsRef.current > 0 ||
        pendingVerificationCountRef.current > 0 ||
        inFlightVerifyTxIdsRef.current.size > 0 ||
        pendingEditCountRef.current > 0 ||
        inFlightEditTxIdsRef.current.size > 0 ||
        pendingTxQueueCountRef.current > 0 ||
        inFlightTxOpIdsRef.current.size > 0 ||
        Date.now() < mutationCooldownUntilRef.current ||
        deletingAccountIdsRef.current.has(pollUid) ||
        deletedAccountIdsRef.current.has(pollUid) ||
        (authUserRef.current?.id && authUserRef.current.id !== pollUid) ||
        (sessionUid && sessionUid !== pollUid) ||
        (activeAccountIdRef.current && activeAccountIdRef.current !== pollAccId)
      ) {
        return;
      }
      isSyncing = true;
      try {
        const res = await apiService.restoreLedger({
          userId: pollUid,
          accountId: pollAccId,
          mode: 'ONLINE',
        });
        if (
          !initialRestoreCompletedRef.current ||
          pollEpoch !== activeAccountEpochRef.current ||
          activeAccountIdRef.current !== pollAccId ||
          deletingAccountIdsRef.current.has(pollUid) ||
          deletedAccountIdsRef.current.has(pollUid) ||
          (authUserRef.current?.id && authUserRef.current.id !== pollUid)
        ) {
          return;
        }
        if (res && (res.accountDeleted || res.sessionRevoked || res.forceLogout)) {
          forcedLogoutHandlerRef.current(res.error, pollUid);
          return;
        }
        // Discard stale poll responses if a local mutation or outbox flush happened while restoreLedger was in flight
        if (
          isFlushingOfflineDirectRef.current ||
          inFlightMutationsRef.current > 0 ||
          pendingVerificationCountRef.current > 0 ||
          inFlightVerifyTxIdsRef.current.size > 0 ||
          pendingEditCountRef.current > 0 ||
          inFlightEditTxIdsRef.current.size > 0 ||
          pendingTxQueueCountRef.current > 0 ||
          inFlightTxOpIdsRef.current.size > 0 ||
          Date.now() < mutationCooldownUntilRef.current
        ) {
          return;
        }
        if (res.success) {
          if (Array.isArray(res.unfriendedPeers)) {
            const cleanUnf = Array.from(new Set(res.unfriendedPeers.map((u) => cleanUsername(u)).filter(Boolean)));
            unfriendedPeersRef.current = cleanUnf;
            setUnfriendedPeers(cleanUnf);
          }
          const currentTxsBeforeDel = transactionsRef.current || [];
          let serverDeletedChangedLocal = false;
          if (Array.isArray(res.deletedTransactionIds) && res.deletedTransactionIds.length > 0) {
            for (const did of res.deletedTransactionIds) {
              const cleanDid = String(did || '').trim();
              if (cleanDid) {
                if (
                  !deletedTxIdsRef.current.has(cleanDid) ||
                  currentTxsBeforeDel.some((t) => t.id === cleanDid || t.originalTxId === cleanDid)
                ) {
                  serverDeletedChangedLocal = true;
                }
                deletedTxIdsRef.current.add(cleanDid);
                storageService.trackDeletedTransactionKey(cleanDid, pollAccId, activeAccount.mode);
              }
            }
          }
          const resolvedPollManualBase = Boolean(settingsRef.current.hasManualBaseCash || res.hasManualBaseCash);
          if (resolvedPollManualBase && !settingsRef.current.hasManualBaseCash) {
            const nextManualPollSettings = { ...settingsRef.current, hasManualBaseCash: true };
            settingsRef.current = nextManualPollSettings;
            storageService.saveSettings(nextManualPollSettings, activeAccount.id, activeAccount.mode);
            setSettings(nextManualPollSettings);
          }
          const currentTxs = transactionsRef.current;
          // Protect recent local cash mutations, pending unload backups, and pending offline direct outbox from stale poll data
          const pendingOutboxForPollAcc = [
            ...storageService.getOfflineDirectOutboxForAccount(pollUid, pollAccId),
            ...(pollAccId === pollUid ? storageService.getOfflineDirectOutboxForAccount(pollUid, 'acc_current') : []),
          ];
          const hasPendingOutboxForPoll = pendingOutboxForPollAcc.length > 0;
          const hasPendingUnloadPoll = Boolean(
            getPendingUnloadBackup(authUser.id, pollAccId) ||
            (pollAccId === authUser.id ? getPendingUnloadBackup(authUser.id, 'acc_current') : null)
          );
          const isRecentCashMutation = Date.now() - lastLocalWalletCashMutationRef.current < 5000;
          const isPollWalletFresh = shouldAcceptServerWalletCash(res);
          if (
            typeof res.walletCash === 'number' &&
            !isNaN(res.walletCash) &&
            !hasPendingUnloadPoll &&
            !hasPendingOutboxForPoll &&
            !isRecentCashMutation &&
            isPollWalletFresh
          ) {
            if (Math.abs(res.walletCash - currentWalletCashRef.current) > 0.001) {
              const localDelTxs = storageService.getDeletedTransactionKeys(activeAccount.id, activeAccount.mode);
              const localDelContacts = storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode);
              const localTxs = storageService.getTransactions(activeAccount.id, activeAccount.mode);
              const localContacts = storageService.getContacts(activeAccount.id, activeAccount.mode);
              const isClearedState =
                res.walletCash <= 0.001 &&
                !resolvedPollManualBase &&
                localTxs.length === 0 &&
                localContacts.length === 0 &&
                (localDelTxs.length > 0 || localDelContacts.length > 0);

              if (isClearedState) {
                recordAppliedServerWalletCash(res);
                currentWalletCashRef.current = 0;
                storageService.saveWalletCash(0, activeAccount.id, activeAccount.mode);
                const nextClearedPollSettings = { ...settingsRef.current, currentWalletCash: 0 };
                settingsRef.current = nextClearedPollSettings;
                setSettings(nextClearedPollSettings);
              } else if (!(resolvedPollManualBase && res.walletCash === 0 && currentWalletCashRef.current > 0)) {
                recordAppliedServerWalletCash(res);
                currentWalletCashRef.current = res.walletCash;
                storageService.saveWalletCash(res.walletCash, activeAccount.id, activeAccount.mode);
                const nextPollCashSettings = { ...settingsRef.current, currentWalletCash: res.walletCash! };
                settingsRef.current = nextPollCashSettings;
                setSettings(nextPollCashSettings);
              }
            } else {
              recordAppliedServerWalletCash(res);
            }
          }

          if (res.hasData && Array.isArray(res.transactions)) {
            const rawNewTxs = deduplicateLedgerTransactions(res.transactions).filter(isTransactionOnline);
            const serverTxs = rawNewTxs.filter((t) => {
              const tIsSettle = isSettlementTransaction(t);
              const idAliases = expandClientTxAliases(t.id);
              const origAliases =
                t.originalTxId && (!tIsSettle || String(t.originalTxId).startsWith('tx-settle-'))
                  ? expandClientTxAliases(t.originalTxId)
                  : [];
              const allCheckAliases = [...idAliases, ...origAliases];
              if (allCheckAliases.some((a) => pendingCancelTxIdsRef.current.has(a) || deletedTxIdsRef.current.has(a))) {
                return false;
              }
              if (allCheckAliases.some((a) => storageService.isTransactionDeleted(a, activeAccount.id, activeAccount.mode))) {
                return false;
              }
              return true;
            });
            const findLocalMatchForPoll = (target: Transaction) =>
              currentTxs.find((otx) => {
                if (isSettlementTransaction(otx) !== isSettlementTransaction(target)) {
                  return otx.id === target.id;
                }
                if (isSettlementTransaction(target)) {
                  const oKey = otx.id.startsWith('tx_mirror_') && otx.originalTxId ? otx.originalTxId : otx.id;
                  const tKey = target.id.startsWith('tx_mirror_') && target.originalTxId ? target.originalTxId : target.id;
                  return otx.id === target.id || (Boolean(oKey) && oKey === tKey);
                }
                return (
                  otx.id === target.id ||
                  (target.originalTxId && (otx.id === target.originalTxId || otx.originalTxId === target.originalTxId)) ||
                  (otx.originalTxId && (otx.originalTxId === target.id || otx.originalTxId === target.originalTxId)) ||
                  ((otx.originalTxId || otx.id) === (target.originalTxId || target.id))
                );
              });

            const reconciledServerTxs = serverTxs.map((st) => {
              if (st.isDeletedPeerSnapshot) {
                return { ...st, isArchived: true, isImmutable: true };
              }
              const local = findLocalMatchForPoll(st);
              if (!local) return st;

              const stFinal =
                st.status === 'CONFIRMED' ||
                st.status === 'REJECTED' ||
                st.status === 'CANCELLED' ||
                Boolean((st as any).canceledBy);
              const localFinal =
                local.status === 'CONFIRMED' ||
                local.status === 'REJECTED' ||
                local.status === 'CANCELLED' ||
                Boolean((local as any).canceledBy);
              const stMs = st.updatedAt ? new Date(st.updatedAt).getTime() : 0;
              const localMs = local.updatedAt ? new Date(local.updatedAt).getTime() : 0;
              const isBilateralServerTx = !isDirectOnlyTransaction(st);

              let baseMerged: any;
              let preferServerBilateral = true;
              const txCheckPollAliases = [
                ...expandClientTxAliases(st.id),
                ...(st.originalTxId ? expandClientTxAliases(st.originalTxId) : []),
                ...expandClientTxAliases(local.id),
                ...(local.originalTxId ? expandClientTxAliases(local.originalTxId) : []),
              ];
              const isVerifyingTxInFlight = txCheckPollAliases.some((a) => inFlightVerifyTxIdsRef.current.has(a));
              const isEditingTxInFlight = txCheckPollAliases.some((a) => inFlightEditTxIdsRef.current.has(a));
              const isTxOpInFlight = txCheckPollAliases.some((a) => inFlightTxOpIdsRef.current.has(a));
              if (isEditingTxInFlight || isTxOpInFlight) {
                baseMerged = { ...st, ...local };
                preferServerBilateral = false;
              } else if (stFinal && !localFinal) {
                baseMerged = { ...local, ...st };
              } else if (
                shouldBilateralTxKeepLocalFinalStatus({
                  isBilateralServerTx,
                  stFinal,
                  localFinal,
                  isActivelyVerifyingInFlight: isVerifyingTxInFlight,
                })
              ) {
                baseMerged = { ...st, ...local };
                preferServerBilateral = false;
              } else if (stFinal === localFinal && localMs > 0 && stMs > 0 && localMs > stMs) {
                baseMerged = { ...st, ...local };
                preferServerBilateral = false;
              } else {
                baseMerged = { ...local, ...st };
              }

              const modRec = reconcilePendingAmountModification(local, st);
              const mergedExt = mergeClientExtensionHistories(local.extensionHistory, st.extensionHistory) || [];

              const localUnarchMs = local.isArchived === false && local.unarchivedAt ? new Date(local.unarchivedAt).getTime() : 0;
              const stArchMs = st.isArchived ? Math.max(st.archivedAt ? new Date(st.archivedAt).getTime() : 0, stMs) : 0;
              const stUnarchMs = st.isArchived === false && st.unarchivedAt ? new Date(st.unarchivedAt).getTime() : 0;
              const localArchMs = local.isArchived ? Math.max(local.archivedAt ? new Date(local.archivedAt).getTime() : 0, localMs) : 0;
              let resolvedArchived = Boolean(st.isArchived);
              let resolvedArchivedAt = st.archivedAt;
              let resolvedUnarchivedAt = st.unarchivedAt;
              if (!local.isFormerFriendTx && !local.isDeletedPeerSnapshot && !st.isFormerFriendTx && !st.isDeletedPeerSnapshot) {
                if (st.isArchived && local.isArchived === false && localUnarchMs > 0 && localUnarchMs >= stArchMs) {
                  resolvedArchived = false;
                  resolvedArchivedAt = undefined;
                  resolvedUnarchivedAt = local.unarchivedAt;
                } else if (!st.isArchived && local.isArchived && localArchMs > stUnarchMs) {
                  resolvedArchived = true;
                  resolvedArchivedAt = local.archivedAt || st.archivedAt;
                  resolvedUnarchivedAt = undefined;
                } else if (st.isArchived === false && stUnarchMs >= localArchMs) {
                  resolvedArchived = false;
                  resolvedArchivedAt = undefined;
                  resolvedUnarchivedAt = st.unarchivedAt;
                }
              }

              const mergedRepayments = mergeClientRepaymentHistories(local.repaymentHistory, st.repaymentHistory);
              const isUndatedCf = isUndatedConfirmedCashflow(baseMerged) || isUndatedConfirmedCashflow(st);
              const rawBaseOrig = Number(baseMerged.originalAmount || Math.abs(baseMerged.signedAmount || 0) || 0);
              const rawMergedRemaining =
                baseMerged.remainingAmount !== undefined
                  ? baseMerged.remainingAmount
                  : (baseMerged.originalAmount || 0);
              const txCurrUpper = String(baseMerged.originalCurrency || 'USD').toUpperCase();
              const isZeroDecPoll = ['LBP', 'IRR', 'JPY', 'IQD'].includes(txCurrUpper);
              let reconciledRepaidRem = rawMergedRemaining;
              let totalMergedRepaid = 0;
              if (!isUndatedCf && rawBaseOrig > 0 && Array.isArray(mergedRepayments) && mergedRepayments.length > 0) {
                for (const r of mergedRepayments) {
                  const rAmt = Number(r?.amount ?? r?.settledAmountInA ?? 0);
                  if (Number.isFinite(rAmt) && rAmt > 0) totalMergedRepaid += rAmt;
                }
                if (totalMergedRepaid > 0) {
                  const diff = rawBaseOrig - totalMergedRepaid;
                  const roundedDiff = isZeroDecPoll ? Math.round(diff) : Math.round(diff * 100) / 100;
                  reconciledRepaidRem = Math.min(rawMergedRemaining, Math.max(0, roundedDiff));
                }
              }
              const resolvedSettled = Boolean(
                baseMerged.settled ||
                isUndatedCf ||
                (totalMergedRepaid > 0 && reconciledRepaidRem <= 0.001)
              );
              const mergedRemaining = isUndatedCf
                ? undefined
                : (resolvedSettled ? 0 : Math.max(0, reconciledRepaidRem));

              const mergedPollTx: any = {
                ...baseMerged,
                isArchived: resolvedArchived,
                archivedAt: resolvedArchived ? resolvedArchivedAt : undefined,
                ...(resolvedUnarchivedAt ? { unarchivedAt: resolvedUnarchivedAt } : {}),
                settled: resolvedSettled,
                settledAt: resolvedSettled ? (baseMerged.settledAt || st.settledAt || local.settledAt) : undefined,
                remainingAmount: mergedRemaining,
                repaymentHistory: mergedRepayments,
                amountModificationHistory: modRec.amountModificationHistory,
                pendingAmountModification: modRec.pendingAmountModification,
                negotiationTimestamps: modRec.negotiationTimestamps,
                pendingEditTimestamps: modRec.pendingEditTimestamps,
                settlementRequestTimestamps: modRec.settlementRequestTimestamps,
                ...(modRec.directEditTimestamps ? { directEditTimestamps: modRec.directEditTimestamps } : {}),
                ...(modRec.extensionTimestamps ? { extensionTimestamps: modRec.extensionTimestamps } : {}),
                ...(modRec.settlementLimitResetAt ? { settlementLimitResetAt: modRec.settlementLimitResetAt } : {}),
                negotiationCount: modRec.negotiationCount,
                ...(mergedExt.length > 0 ? { extensionHistory: mergedExt } : {}),
              };
              if (!resolvedArchived) delete mergedPollTx.archivedAt;
              if (resolvedSettled) {
                delete mergedPollTx.pendingExtension;
                delete mergedPollTx.pendingSettlement;
              } else if (preferServerBilateral && (stMs === 0 || stMs >= localMs)) {
                if (!st.pendingExtension) delete mergedPollTx.pendingExtension;
                if (!st.pendingSettlement) delete mergedPollTx.pendingSettlement;
              }
              if (mergedPollTx.status === 'CONFIRMED') {
                delete mergedPollTx.canceledBy;
                delete mergedPollTx.rejectedBy;
                delete mergedPollTx.rejectionReason;
              } else if (mergedPollTx.status === 'REJECTED' || mergedPollTx.status === 'CANCELLED') {
                delete mergedPollTx.confirmedBy;
              }
              return mergedPollTx as Transaction;
            });

            const rawMergedPollTxs = [...reconciledServerTxs];
            for (const oq of pendingOutboxForPollAcc) {
              const oTx = oq?.transaction;
              if (!oTx?.id) continue;
              if (!rawMergedPollTxs.some((t) => t.id === oTx.id)) {
                rawMergedPollTxs.push({ ...oTx, offlinePendingSync: true });
              }
            }
            for (const ctx of currentTxs) {
              const isDeleted =
                pendingCancelTxIdsRef.current.has(ctx.id) ||
                storageService.isTransactionDeleted(ctx.id, activeAccount.id, activeAccount.mode) ||
                deletedTxIdsRef.current.has(ctx.id) ||
                (ctx.originalTxId && (storageService.isTransactionDeleted(ctx.originalTxId, activeAccount.id, activeAccount.mode) || deletedTxIdsRef.current.has(ctx.originalTxId)));
              if (!isDeleted) {
                const isAlreadyInNew = rawMergedPollTxs.some((t) => {
                  if (isSettlementTransaction(t) !== isSettlementTransaction(ctx)) {
                    return t.id === ctx.id;
                  }
                  if (isSettlementTransaction(ctx)) {
                    const tKey = t.id.startsWith('tx_mirror_') && t.originalTxId ? t.originalTxId : t.id;
                    const cKey = ctx.id.startsWith('tx_mirror_') && ctx.originalTxId ? ctx.originalTxId : ctx.id;
                    return t.id === ctx.id || (Boolean(tKey) && tKey === cKey);
                  }
                  return t.id === ctx.id || (ctx.originalTxId && t.originalTxId === ctx.originalTxId);
                });
                if (!isAlreadyInNew) {
                  rawMergedPollTxs.push(ctx);
                }
              }
            }
            if (hasPendingOutboxForPoll && !isFlushingOfflineDirectRef.current) {
              void flushOfflineDirectOutboxRef.current();
            }
            const prunedPoll = pruneExpiredPendingRequests(rawMergedPollTxs);
            const newTxs = prunedPoll.transactions;
            const queuedPruned = storageService.consumeLastPrunedPendingRequests(activeAccount.id);
            if (prunedPoll.changed) {
              notificationService.pruneExpiredPendingRequestNotifications(prunedPoll, activeAccount.id);
            }
            if (queuedPruned) {
              notificationService.pruneExpiredPendingRequestNotifications(queuedPruned, activeAccount.id);
            }
            const findMatch = (target: Transaction) =>
              currentTxs.find((otx) => {
                if (isSettlementTransaction(otx) !== isSettlementTransaction(target)) {
                  return otx.id === target.id;
                }
                if (isSettlementTransaction(target)) {
                  const oKey = otx.id.startsWith('tx_mirror_') && otx.originalTxId ? otx.originalTxId : otx.id;
                  const tKey = target.id.startsWith('tx_mirror_') && target.originalTxId ? target.originalTxId : target.id;
                  return otx.id === target.id || (Boolean(oKey) && oKey === tKey);
                }
                return (
                  otx.id === target.id ||
                  (target.originalTxId && (otx.id === target.originalTxId || otx.originalTxId === target.originalTxId)) ||
                  (otx.originalTxId && (otx.originalTxId === target.id || otx.originalTxId === target.originalTxId)) ||
                  ((otx.originalTxId || otx.id) === (target.originalTxId || target.id))
                );
              });

            const lengthChanged = newTxs.length !== currentTxs.length;
            const currentTxIdSet = new Set(currentTxs.map((t) => t.id));
            const newTxIdSet = new Set(newTxs.map((t) => t.id));
            const idsChanged =
              currentTxs.some((t) => !newTxIdSet.has(t.id)) ||
              newTxs.some((t) => !currentTxIdSet.has(t.id));
            const statusChanged = newTxs.some((ntx) => {
              const match = findMatch(ntx);
              return match && match.status !== ntx.status;
            });
            const extChanged = newTxs.some((ntx) => {
              const match = findMatch(ntx);
              return (
                match &&
                (ntx.dueDate !== match.dueDate ||
                  JSON.stringify(ntx.pendingExtension) !== JSON.stringify(match.pendingExtension) ||
                  (ntx.extensionHistory?.length || 0) !== (match.extensionHistory?.length || 0))
              );
            });
            const repaymentOrContentChanged = newTxs.some((ntx) => {
              const match = findMatch(ntx);
              return (
                match &&
                (Boolean(ntx.settled) !== Boolean(match.settled) ||
                  ntx.remainingAmount !== match.remainingAmount ||
                  (ntx.repaymentHistory?.length || 0) !== (match.repaymentHistory?.length || 0) ||
                  ntx.originalAmount !== match.originalAmount ||
                  ntx.originalCurrency !== match.originalCurrency ||
                  ntx.signedAmount !== match.signedAmount ||
                  ntx.contactName !== match.contactName ||
                  ntx.flowType !== match.flowType ||
                  ntx.note !== match.note ||
                  ntx.settlementLimitResetAt !== match.settlementLimitResetAt ||
                  (ntx.settlementRequestTimestamps?.length || 0) !== (match.settlementRequestTimestamps?.length || 0) ||
                  (ntx.reminderCount || 0) !== (match.reminderCount || 0) ||
                  ntx.lastReminderSentAt !== match.lastReminderSentAt ||
                  Boolean(ntx.isArchived) !== Boolean(match.isArchived) ||
                  Boolean(ntx.isFormerFriendTx) !== Boolean(match.isFormerFriendTx) ||
                  Boolean(ntx.isDeletedPeerSnapshot) !== Boolean(match.isDeletedPeerSnapshot) ||
                  Boolean(ntx.isImmutable) !== Boolean(match.isImmutable) ||
                  ntx.deletedPeerUserId !== match.deletedPeerUserId ||
                  ntx.formerFriendPeerUserId !== match.formerFriendPeerUserId ||
                  JSON.stringify(ntx.pendingAmountModification) !== JSON.stringify(match.pendingAmountModification) ||
                  JSON.stringify(ntx.pendingSettlement || null) !== JSON.stringify(match.pendingSettlement || null) ||
                  (ntx.amountModificationHistory?.length || 0) !== (match.amountModificationHistory?.length || 0) ||
                  JSON.stringify(ntx.reasons || []) !== JSON.stringify(match.reasons || []))
              );
            });

            if (lengthChanged || idsChanged || serverDeletedChangedLocal || statusChanged || extChanged || repaymentOrContentChanged) {
              newTxs.forEach((ntx) => {
                const match = findMatch(ntx);
                const canonicalTxKey = ntx.originalTxId || ntx.id;

                // 1. Transaction Confirmed
                if (match && match.status === 'PENDING_APPROVAL' && ntx.status === 'CONFIRMED') {
                  const syncConfTxIds = [ntx.id, ntx.originalTxId].filter(Boolean) as string[];
                  if (syncConfTxIds.length > 0) {
                    notificationService.pruneExpiredPendingRequestNotifications(
                      { pendingTxIds: syncConfTxIds, settleTxIds: syncConfTxIds },
                      activeAccount.id
                    );
                  }
                  const isDatedRequest = Boolean(ntx.isRequestCashflow && ntx.dueDate);
                  if (!isDatedRequest && (ntx.signedAmount > 0 || ntx.flowType === 'THEY_GAVE_YOU')) {
                    // Borrower's loan confirmed by lender -> credit wallet cash!
                    const walletCurr = settingsRef.current.walletCurrency || 'USD';
                    const borrowedAmt = convertForTransaction(
                      ntx,
                      ntx.originalAmount || Math.abs(ntx.signedAmount),
                      ntx.originalCurrency || 'USD',
                      walletCurr
                    );
                    const isZeroDecWallet = ['LBP', 'IQD', 'JPY', 'IRR'].includes(walletCurr);
                    const rawCash = (currentWalletCashRef.current ?? settingsRef.current.currentWalletCash ?? 0) + borrowedAmt;
                    const newCash = isZeroDecWallet ? Math.round(rawCash) : Math.round(rawCash * 100) / 100;
                    currentWalletCashRef.current = newCash;
                    lastLocalWalletCashMutationRef.current = Date.now();
                    storageService.saveWalletCash(newCash, activeAccount.id, activeAccount.mode);
                    const nextLoanConfSettings = { ...settingsRef.current, currentWalletCash: newCash };
                    settingsRef.current = nextLoanConfSettings;
                    setSettings(nextLoanConfSettings);
                  }
                  if (!isDirectOnlyTransaction(ntx)) {
                    const reqKind = inferTransactionRequestKind(ntx);
                    const ntxAmt = Math.abs(ntx.originalAmount || ntx.signedAmount);
                    const ntxCurr = ntx.originalCurrency || 'USD';
                    const actorU = ntx.confirmedBy || ntx.targetUsername || ntx.senderUsername || ntx.contactName;
                    const { title: confTitle, message: confMsg } = buildUnifiedRequestNotification({
                      kind: reqKind,
                      phase: 'ACCEPTED',
                      actorUsername: actorU,
                      amount: ntxAmt,
                      currency: ntxCurr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      id: `txresp_${canonicalTxKey}_CONFIRMED`,
                      type: 'TRANSACTION_CONFIRMED',
                      title: confTitle,
                      message: confMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: ntxAmt,
                        currency: ntxCurr,
                        contactName: ntx.contactName,
                        counterUsername: String(actorU || '').replace(/^@+/, ''),
                        requestKind: reqKind,
                      },
                    }, activeAccount.id);
                    showToast(
                      settings.language === 'ar'
                        ? `✓ تم تأكيد واعتماد المعاملة المالية رسمياً من الطرف الآخر (${ntxAmt} ${ntxCurr})!`
                        : `✓ Financial transaction officially confirmed and approved by counterparty (${ntxAmt} ${ntxCurr})!`
                    );
                  }
                }

                // 2. Transaction Rejected or Cancelled (Filter out if acted upon by current user themselves!)
                else if (match && match.status === 'PENDING_APPROVAL' && ntx.status === 'REJECTED') {
                  const syncRejTxIds = [ntx.id, ntx.originalTxId].filter(Boolean) as string[];
                  if (syncRejTxIds.length > 0) {
                    notificationService.pruneExpiredPendingRequestNotifications(
                      { pendingTxIds: syncRejTxIds, settleTxIds: syncRejTxIds },
                      activeAccount.id
                    );
                  }
                  const currentUsername = authUser?.username?.replace(/^@/, '').toLowerCase();
                  const senderUser = (ntx.senderUsername || '').replace(/^@/, '').toLowerCase();
                  const rejectedBy = (ntx.rejectedBy || ntx.canceledBy || match.rejectedBy || match.canceledBy || '')
                    .replace(/^@/, '')
                    .toLowerCase();
                  const isCancellation = Boolean(
                    ntx.canceledBy ||
                    (ntx.rejectionReason && (ntx.rejectionReason.includes('ملغاة') || ntx.rejectionReason.includes('Cancel')))
                  );
                  const wasActionByMe = Boolean(
                    (rejectedBy && currentUsername && rejectedBy === currentUsername) ||
                    (isCancellation && currentUsername && senderUser && currentUsername === senderUser)
                  );

                  if (!wasActionByMe && !isDirectOnlyTransaction(ntx)) {
                    if (isCancellation) {
                      const actorClean = (ntx.canceledBy || ntx.senderUsername || ntx.contactName || '').replace(/^@+/, '');
                      const cancAmt = Math.abs(ntx.originalAmount || ntx.signedAmount || 0);
                      const cancCurr = ntx.originalCurrency || 'USD';
                      const cancKind = inferTransactionRequestKind(ntx);
                      notificationService.addNotification({
                        id: `txresp_${canonicalTxKey}_CANCELLED`,
                        type: 'TRANSACTION_REJECTED',
                        title: isArabic ? '✕ تم إلغاء المعاملة المعلقة' : '✕ Pending Transaction Cancelled',
                        message: isArabic
                          ? `قام @${actorClean} بإلغاء المعاملة المالية المعلقة.`
                          : `@${actorClean} cancelled the pending financial transaction.`,
                        transactionId: ntx.id,
                        meta: {
                          amount: cancAmt,
                          currency: cancCurr,
                          contactName: ntx.contactName,
                          counterUsername: actorClean,
                          requestKind: cancKind,
                          isCancellation: true,
                        },
                      }, activeAccount.id);
                      showToast(
                        settings.language === 'ar'
                          ? `✕ قام @${actorClean} بإلغاء المعاملة المعلقة`
                          : `✕ @${actorClean} cancelled the pending transaction`
                      );
                    } else {
                      const reqKind = inferTransactionRequestKind(ntx);
                      const ntxAmt = Math.abs(ntx.originalAmount || ntx.signedAmount);
                      const ntxCurr = ntx.originalCurrency || 'USD';
                      const actorU = rejectedBy || ntx.targetUsername || ntx.contactName;
                      const { title: rejTitle, message: rejMsg } = buildUnifiedRequestNotification({
                        kind: reqKind,
                        phase: 'REJECTED',
                        actorUsername: actorU,
                        amount: ntxAmt,
                        currency: ntxCurr,
                        isArabic,
                      });
                      notificationService.addNotification({
                        id: `txresp_${canonicalTxKey}_REJECTED`,
                        type: 'TRANSACTION_REJECTED',
                        title: rejTitle,
                        message: rejMsg,
                        transactionId: ntx.id,
                        meta: {
                          amount: ntxAmt,
                          currency: ntxCurr,
                          contactName: ntx.contactName,
                          counterUsername: String(actorU || '').replace(/^@+/, ''),
                          requestKind: reqKind,
                        },
                      }, activeAccount.id);
                      const cleanToastReason =
                        ntx.rejectionReason &&
                        ntx.rejectionReason.trim() !== 'مرفوضة من الطرف الآخر' &&
                        ntx.rejectionReason.trim().toLowerCase() !== 'rejected by counterparty'
                          ? `: "${ntx.rejectionReason}"`
                          : '';
                      showToast(
                        settings.language === 'ar'
                          ? `✕ قام الطرف الآخر برفض المعاملة المالية${cleanToastReason}`
                          : `✕ Counterparty rejected the financial transaction${cleanToastReason}`
                      );
                    }
                  }
                }

                // 3. New or Edited Pending Transaction from counterparty
                else if (
                  ntx.status === 'PENDING_APPROVAL' &&
                  !isDirectOnlyTransaction(ntx) &&
                  (
                    !match ||
                    (match.status === 'PENDING_APPROVAL' &&
                      (Math.abs(Number(match.originalAmount || match.signedAmount) - Number(ntx.originalAmount || ntx.signedAmount)) > 0.0001 ||
                        (match.originalCurrency || 'USD') !== (ntx.originalCurrency || 'USD') ||
                        (match.note || '') !== (ntx.note || '') ||
                        (match.dueDate || '') !== (ntx.dueDate || '') ||
                        JSON.stringify(match.reasons || []) !== JSON.stringify(ntx.reasons || [])))
                  )
                ) {
                  const senderClean = (ntx.senderUsername || '').replace(/^@+/, '').toLowerCase();
                  const myClean = (authUser?.username || '').replace(/^@+/, '').toLowerCase();
                  if (!senderClean || senderClean !== myClean) {
                    const reqKind = inferTransactionRequestKind(ntx);
                    const ntxAmt = Math.abs(ntx.originalAmount || ntx.signedAmount);
                    const ntxCurr = ntx.originalCurrency || 'USD';
                    const actorU = ntx.senderUsername || ntx.contactName;
                    const { title: pendTitle, message: pendMsg } = buildUnifiedRequestNotification({
                      kind: reqKind,
                      phase: 'INCOMING',
                      actorUsername: actorU,
                      amount: ntxAmt,
                      currency: ntxCurr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      id: `txpend_${canonicalTxKey}`,
                      type: 'TRANSACTION_PENDING',
                      title: pendTitle,
                      message: pendMsg,
                      read: false,
                      transactionId: ntx.id,
                      meta: {
                        amount: ntxAmt,
                        currency: ntxCurr,
                        contactName: ntx.contactName,
                        counterUsername: String(actorU || '').replace(/^@+/, ''),
                        requestKind: reqKind,
                      },
                    }, activeAccount.id);
                  }
                }

              // 4. Incoming Debt Extension Request from debtor (Requests only)
              const myExtNames = new Set(
                [
                  cleanUsername(authUser?.username),
                  cleanUsername(activeAccount.username),
                  cleanUsername(activeAccount.name),
                ].filter(Boolean)
              );
              if (
                !isDirectOnlyTransaction(ntx) &&
                ntx.pendingExtension?.status === 'PENDING' &&
                (!match?.pendingExtension || match.pendingExtension.status !== 'PENDING') &&
                !myExtNames.has(cleanUsername(ntx.pendingExtension.requestedBy))
              ) {
                const extAmt = Math.abs(Number(ntx.remainingAmount ?? ntx.originalAmount ?? ntx.signedAmount ?? 0));
                const extCurr = ntx.originalCurrency || 'USD';
                const actorU = ntx.pendingExtension.requestedBy || ntx.contactName;
                const { title: extReqTitle, message: extReqMsg } = buildUnifiedRequestNotification({
                  kind: 'EXTENSION',
                  phase: 'INCOMING',
                  actorUsername: actorU,
                  amount: extAmt,
                  currency: extCurr,
                  isArabic,
                });
                notificationService.addNotification({
                  type: 'DEBT_EXTENSION_REQUESTED',
                  title: extReqTitle,
                  message: extReqMsg,
                  transactionId: ntx.id,
                  meta: {
                    amount: extAmt,
                    currency: extCurr,
                    requestedDueDate: ntx.pendingExtension.newDueDate,
                    contactName: ntx.contactName,
                    counterUsername: String(actorU || '').replace(/^@+/, ''),
                    requestKind: 'EXTENSION',
                  },
                }, activeAccount.id);
              }

              // 5. Debt Extension Accepted / Directly Extended / Rejected (Requests only)
              const newHistLen = Array.isArray(ntx.extensionHistory) ? ntx.extensionHistory.length : 0;
              const oldHistLen = Array.isArray(match?.extensionHistory) ? match.extensionHistory.length : 0;
              if (!isDirectOnlyTransaction(ntx) && newHistLen > oldHistLen) {
                const latest = ntx.extensionHistory![newHistLen - 1];
                const isLatestExtCancel =
                  latest.status === 'CANCELLED' ||
                  Boolean(latest.reason && /ملغاة|ملغى|إلغاء|سحب|cancel/i.test(latest.reason));
                if (isLatestExtCancel) {
                  const syncCancelExtTxIds = [ntx.id, ntx.originalTxId].filter(Boolean) as string[];
                  if (syncCancelExtTxIds.length > 0) {
                    notificationService.pruneExpiredPendingRequestNotifications(
                      { extTxIds: syncCancelExtTxIds },
                      activeAccount.id
                    );
                  }
                }
                const extByClean = cleanUsername(latest.extendedBy);
                if (!extByClean || !myExtNames.has(extByClean)) {
                  const extAmt = Math.abs(Number(ntx.remainingAmount ?? ntx.originalAmount ?? ntx.signedAmount ?? 0));
                  const extCurr = ntx.originalCurrency || 'USD';
                  const actorU = latest.extendedBy || ntx.contactName;
                  if (isLatestExtCancel) {
                    const actorClean = String(actorU || '').replace(/^@+/, '');
                    notificationService.addNotification({
                      type: 'DEBT_EXTENSION_REJECTED',
                      title: isArabic ? '✕ تم إلغاء طلب التمديد' : '✕ Extension Request Cancelled',
                      message: isArabic
                        ? `قام @${actorClean} بسحب وإلغاء طلب تمديد المهلة.`
                        : `@${actorClean} cancelled the deadline extension request.`,
                      transactionId: ntx.id,
                      meta: {
                        amount: extAmt,
                        currency: extCurr,
                        contactName: ntx.contactName,
                        counterUsername: actorClean,
                        requestKind: 'EXTENSION',
                        isCancellation: true,
                        reason: latest.reason,
                      },
                    }, activeAccount.id);
                  } else if (latest.status === 'REJECTED') {
                    const { title: extRejTitle, message: extRejMsg } = buildUnifiedRequestNotification({
                      kind: 'EXTENSION',
                      phase: 'REJECTED',
                      actorUsername: actorU,
                      amount: extAmt,
                      currency: extCurr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      type: 'DEBT_EXTENSION_REJECTED',
                      title: extRejTitle,
                      message: extRejMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: extAmt,
                        currency: extCurr,
                        contactName: ntx.contactName,
                        counterUsername: String(actorU || '').replace(/^@+/, ''),
                        requestKind: 'EXTENSION',
                      },
                    }, activeAccount.id);
                  } else if (latest.status === 'ACCEPTED') {
                    const prevDue = latest.previousDueDate ?? match?.dueDate;
                    const nextDue = latest.newDueDate || ntx.dueDate;
                    const { title: extAccTitle, message: extAccMsg } = buildUnifiedRequestNotification({
                      kind: 'EXTENSION',
                      phase: 'ACCEPTED',
                      actorUsername: actorU,
                      amount: extAmt,
                      currency: extCurr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      type: 'DEBT_EXTENSION_ACCEPTED',
                      title: extAccTitle,
                      message: extAccMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: extAmt,
                        currency: extCurr,
                        previousDueDate: prevDue,
                        dueDate: nextDue,
                        contactName: ntx.contactName,
                        counterUsername: String(actorU || '').replace(/^@+/, ''),
                        requestKind: 'EXTENSION',
                      },
                    }, activeAccount.id);
                  } else {
                    const prevDue = latest.previousDueDate ?? match?.dueDate;
                    const nextDue = latest.newDueDate || ntx.dueDate;
                    const { title: extDirTitle, message: extDirMsg } = buildExtensionAppliedNotification({
                      actorUsername: actorU,
                      previousDueDate: prevDue,
                      newDueDate: nextDue,
                      amount: extAmt,
                      currency: extCurr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      type: 'DEBT_EXTENDED',
                      title: extDirTitle,
                      message: extDirMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: extAmt,
                        currency: extCurr,
                        previousDueDate: prevDue,
                        dueDate: nextDue,
                        contactName: ntx.contactName,
                        counterUsername: String(actorU || '').replace(/^@+/, ''),
                        requestKind: 'EXTENSION',
                      },
                    }, activeAccount.id);
                  }
                }
              }

              // 6. Partial or Full Repayment synced from counterparty
              const newRepLen = Array.isArray(ntx.repaymentHistory) ? ntx.repaymentHistory.length : 0;
              const oldRepLen = Array.isArray(match?.repaymentHistory) ? match.repaymentHistory.length : 0;
              if (match && newRepLen > oldRepLen) {
                // Settlement request notifications are sent on create/respond via REQUEST flows
              }

              // 7. Incoming Debt Amount Modification Request from counterparty (Requests only)
              if (
                !isDirectOnlyTransaction(ntx) &&
                ntx.pendingAmountModification?.status === 'PENDING' &&
                (!match?.pendingAmountModification || match.pendingAmountModification.status !== 'PENDING') &&
                ntx.pendingAmountModification.requestedBy.toLowerCase() !== String(authUser.username || activeAccount.name || '').replace(/^@/, '').toLowerCase()
              ) {
                const pm = ntx.pendingAmountModification;
                const isInc = pm.deltaAmount > 0;
                const diffAbs = Math.abs(pm.deltaAmount);
                const { title: modReqTitle, message: modReqMsg } = buildUnifiedRequestNotification({
                  kind: 'MODIFICATION',
                  phase: 'INCOMING',
                  actorUsername: pm.requestedBy,
                  amount: pm.newAmount,
                  currency: pm.currency,
                  isArabic,
                });
                notificationService.addNotification({
                  id: pm.modId ? `mod_req_${canonicalTxKey}_${pm.modId}` : `mod_req_${canonicalTxKey}`,
                  type: 'DEBT_MODIFICATION_REQUESTED',
                  title: modReqTitle,
                  message: modReqMsg,
                  read: false,
                  transactionId: ntx.id,
                  meta: {
                    amount: pm.newAmount,
                    currency: pm.currency,
                    contactName: ntx.contactName,
                    counterUsername: String(pm.requestedBy || '').replace(/^@+/, ''),
                    requestKind: 'MODIFICATION',
                  },
                }, activeAccount.id);
                showToast(
                  isArabic
                    ? (isInc
                        ? `📈 وصلك طلب زيادة مبلغ الدين من @${pm.requestedBy} (+${diffAbs} ${pm.currency})`
                        : `📉 وصلك طلب تخفيض مبلغ الدين من @${pm.requestedBy} (-${diffAbs} ${pm.currency})`)
                    : (isInc
                        ? `📈 Debt increase request received from @${pm.requestedBy} (+${diffAbs} ${pm.currency})`
                        : `📉 Debt reduction request received from @${pm.requestedBy} (-${diffAbs} ${pm.currency})`)
                );
              }

              // 8. Debt Amount Modification History Updates (Notify ONLY requester on ACCEPT/REJECT; counterparty on APPLIED_DIRECTLY)
              const newModHistLen = Array.isArray(ntx.amountModificationHistory) ? ntx.amountModificationHistory.length : 0;
              const oldModHistLen = Array.isArray(match?.amountModificationHistory) ? match.amountModificationHistory.length : 0;
              if (
                !isDirectOnlyTransaction(ntx) &&
                (newModHistLen > oldModHistLen ||
                  (match?.pendingAmountModification?.status === 'PENDING' && !ntx.pendingAmountModification))
              ) {
                const syncModTxIds = [ntx.id, ntx.originalTxId].filter(Boolean) as string[];
                if (syncModTxIds.length > 0) {
                  notificationService.pruneExpiredPendingRequestNotifications(
                    { modTxIds: syncModTxIds },
                    activeAccount.id
                  );
                }
              }
              if (!isDirectOnlyTransaction(ntx) && newModHistLen > oldModHistLen) {
                const latestMod = ntx.amountModificationHistory![newModHistLen - 1];
                const modByClean = String(latestMod.modifiedBy || '').replace(/^@/, '').toLowerCase();
                const myClean = String(authUser?.username || activeAccount.name || '').replace(/^@/, '').toLowerCase();
                const curr = latestMod.currency || ntx.originalCurrency || 'USD';
                const responderClean =
                  cleanUsername(ntx.senderUsername) && cleanUsername(ntx.senderUsername) !== myClean
                    ? ntx.senderUsername!
                    : (cleanUsername(ntx.targetUsername) && cleanUsername(ntx.targetUsername) !== myClean
                        ? ntx.targetUsername!
                        : ntx.contactName);

                const isModSelfCancel = Boolean(
                  latestMod.reason &&
                  (String(latestMod.reason).includes('تم سحب وإلغاء') ||
                    String(latestMod.reason).toLowerCase().includes('cancelled by sender'))
                );
                if (latestMod.status === 'REJECTED') {
                  if (modByClean === myClean && !isModSelfCancel) {
                    const { title: modRejTitle, message: modRejMsg } = buildUnifiedRequestNotification({
                      kind: 'MODIFICATION',
                      phase: 'REJECTED',
                      actorUsername: responderClean,
                      amount: latestMod.newAmount,
                      currency: curr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      type: 'DEBT_MODIFICATION_REJECTED',
                      title: modRejTitle,
                      message: modRejMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: latestMod.newAmount,
                        currency: curr,
                        contactName: ntx.contactName,
                        counterUsername: String(responderClean || '').replace(/^@+/, ''),
                        requestKind: 'MODIFICATION',
                      },
                    }, activeAccount.id);
                  }
                } else if (latestMod.status === 'ACCEPTED' || latestMod.status === 'APPLIED_DIRECTLY') {
                  const shouldNotifyMe =
                    latestMod.status === 'ACCEPTED'
                      ? modByClean === myClean
                      : (latestMod.editKind !== 'PENDING_REQUEST_EDIT' && modByClean !== myClean);
                  if (shouldNotifyMe) {
                    const actorForMsg = latestMod.status === 'APPLIED_DIRECTLY' ? latestMod.modifiedBy : responderClean;
                    const { title: modAccTitle, message: modAccMsg } = buildUnifiedRequestNotification({
                      kind: 'MODIFICATION',
                      phase: 'ACCEPTED',
                      actorUsername: actorForMsg,
                      amount: latestMod.newAmount,
                      currency: curr,
                      isArabic,
                    });
                    notificationService.addNotification({
                      type: 'DEBT_MODIFICATION_ACCEPTED',
                      title: modAccTitle,
                      message: modAccMsg,
                      transactionId: ntx.id,
                      meta: {
                        amount: latestMod.newAmount,
                        currency: curr,
                        contactName: ntx.contactName,
                        counterUsername: String(actorForMsg || '').replace(/^@+/, ''),
                        requestKind: 'MODIFICATION',
                      },
                    }, activeAccount.id);
                  }
                }
              }
            });

            setTransactions(newTxs);
            transactionsRef.current = newTxs;
            storageService.saveTransactions(newTxs, activeAccount.id, 'ONLINE');
            const existingLocalContacts = (contactsRef.current && contactsRef.current.length > 0)
              ? contactsRef.current
              : storageService.getContacts(activeAccount.id, 'ONLINE');
            if (Array.isArray(res.deletedContactIds)) {
              for (const dcid of res.deletedContactIds) {
                if (dcid) {
                  storageService.addDeletedContact(dcid, undefined, activeAccount.id, activeAccount.mode);
                }
              }
            }
            const rawContacts = res.hasData && Array.isArray(res.contacts) ? res.contacts : (contactsRef.current || []);
            const pollDeletedKeys = Array.from(new Set([
              ...storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode),
              ...(Array.isArray(res.deletedContactIds) ? res.deletedContactIds : []),
            ]));
            const archivedKeys = storageService.getArchivedContactKeys(activeAccount.id);
            const pollContactMerge = mergeServerAndLocalContacts({
              serverContacts: rawContacts,
              localContacts: existingLocalContacts,
              deletedKeys: pollDeletedKeys,
              unfriendedPeers: unfriendedPeersRef.current || [],
              archivedKeys,
              hasServerData: Boolean(res.hasData),
            });
            for (const uk of pollContactMerge.keysToUntrackFromArchive) {
              storageService.untrackArchivedContactKey(uk, activeAccount.id);
            }
            const updatedContacts = recalculateContactBalances(pollContactMerge.contacts, newTxs);
            contactsRef.current = updatedContacts;
            setContacts(updatedContacts);
            storageService.saveContacts(updatedContacts, activeAccount.id, 'ONLINE');
          } else if (res.hasData && Array.isArray(res.contacts)) {
            const existingLocalContacts = (contactsRef.current && contactsRef.current.length > 0)
              ? contactsRef.current
              : storageService.getContacts(activeAccount.id, 'ONLINE');
            if (Array.isArray(res.deletedContactIds)) {
              for (const dcid of res.deletedContactIds) {
                if (dcid) {
                  storageService.addDeletedContact(dcid, undefined, activeAccount.id, activeAccount.mode);
                }
              }
            }
            const pollDeletedKeys = Array.from(new Set([
              ...storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode),
              ...(Array.isArray(res.deletedContactIds) ? res.deletedContactIds : []),
            ]));
            const archivedKeys = storageService.getArchivedContactKeys(activeAccount.id);
            const pollContactMerge = mergeServerAndLocalContacts({
              serverContacts: res.contacts,
              localContacts: existingLocalContacts,
              deletedKeys: pollDeletedKeys,
              unfriendedPeers: unfriendedPeersRef.current || [],
              archivedKeys,
              hasServerData: Boolean(res.hasData),
            });
            for (const uk of pollContactMerge.keysToUntrackFromArchive) {
              storageService.untrackArchivedContactKey(uk, activeAccount.id);
            }
            const updatedContacts = recalculateContactBalances(pollContactMerge.contacts, transactionsRef.current);
            const contactsSignature = (list: Contact[]) =>
              list
                .map((c) => `${c.id}|${c.name}|${Boolean(c.isArchived)}|${c.updatedAt || ''}|${c.unarchivedAt || ''}|${c.archivedAt || ''}`)
                .sort()
                .join(';;');
            if (contactsSignature(updatedContacts) !== contactsSignature(existingLocalContacts)) {
              contactsRef.current = updatedContacts;
              setContacts(updatedContacts);
              storageService.saveContacts(updatedContacts, activeAccount.id, 'ONLINE');
            }
          } else if (serverDeletedChangedLocal) {
            const purgedTxs = (transactionsRef.current || []).filter(
              (t) =>
                !deletedTxIdsRef.current.has(t.id) &&
                (!t.originalTxId || !deletedTxIdsRef.current.has(t.originalTxId)) &&
                !storageService.isTransactionDeleted(t.id, activeAccount.id, activeAccount.mode) &&
                (!t.originalTxId || !storageService.isTransactionDeleted(t.originalTxId, activeAccount.id, activeAccount.mode))
            );
            transactionsRef.current = purgedTxs;
            setTransactions(purgedTxs);
            storageService.saveTransactions(purgedTxs, activeAccount.id, 'ONLINE');
            const existingLocalContacts = (contactsRef.current && contactsRef.current.length > 0)
              ? contactsRef.current
              : storageService.getContacts(activeAccount.id, 'ONLINE');
            const recalculated = recalculateContactBalances(existingLocalContacts, purgedTxs);
            contactsRef.current = recalculated;
            setContacts(recalculated);
            storageService.saveContacts(recalculated, activeAccount.id, 'ONLINE');
          }
        }
      }
    } catch {} finally {
      isSyncing = false;
    }
    };

    // Fast polling: 1500ms when tab is active/visible
    const interval = setInterval(pollLedger, 1500);

    const handleFocus = () => { pollLedger(); };
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        pollLedger();
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('fairshare_realtime_sync');
        channel.onmessage = () => { pollLedger(); };
      }
    } catch {}

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (channel) channel.close();
    };
  }, [activeAccount.mode, activeAccount.id, authUser, isNetworkOnline, isArabic, settings.language]);

  useEffect(() => {
    const isAr = settings.language === 'ar';
    document.documentElement.dir = isAr ? 'rtl' : 'ltr';
    document.documentElement.lang = isAr ? 'ar' : 'en';
  }, [settings.language]);

  useEffect(() => {
    const currentTheme = settings.theme || 'dark';
    if (currentTheme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    }
  }, [settings.theme]);

  const handleToggleTheme = () => {
    const nextTheme: 'dark' | 'light' = settingsRef.current.theme === 'light' ? 'dark' : 'light';
    const updated = { ...settingsRef.current, theme: nextTheme };
    settingsRef.current = updated;
    setSettings(updated);
    storageService.saveSettings(updated, activeAccount.id, activeAccount.mode);
    showToast(
      nextTheme === 'dark'
        ? (updated.language === 'ar' ? 'تم تفعيل الوضع الليلي' : 'Dark mode enabled')
        : (updated.language === 'ar' ? 'تم تفعيل الوضع الصباحي' : 'Light mode enabled')
    );
  };

  const syncCurrentLedger = (
    updatedContacts?: Contact[],
    updatedTransactions?: Transaction[],
    updatedCash?: number,
    currentSettings?: AppSettings,
    deletedTransactionIds?: string[],
    deletedContactIds?: string[],
    onRejected?: (res: SyncResponse) => void
  ) => {
    const effectiveAuthUser = authUserRef.current || apiService.getCurrentSession()?.user || authUser;
    const rawEffectiveContacts = updatedContacts || contactsRef.current || contacts;
    const effectiveContacts = (rawEffectiveContacts || []).filter((c) => isContactOnline(c));
    const rawEffectiveTransactions = updatedTransactions || transactionsRef.current || transactions;
    const queuedOfflineOutboxIds = effectiveAuthUser?.id
      ? new Set(
          storageService
            .getOfflineDirectOutbox(effectiveAuthUser.id)
            .map((q) => String(q?.transaction?.id || '').trim())
            .filter(Boolean)
        )
      : new Set<string>();
    const effectiveTransactions = (rawEffectiveTransactions || []).filter(
      (tx) => isTransactionOnline(tx) && !tx.offlinePendingSync && !queuedOfflineOutboxIds.has(String(tx.id || '').trim())
    );
    const effectiveSettings = currentSettings || settingsRef.current;
    const effectiveCash = updatedCash !== undefined ? updatedCash : (typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (effectiveSettings.currentWalletCash ?? 0));

    const targetAccId = activeAccountIdRef.current || activeAccountRef.current?.id || activeAccount.id;
    const targetAccMode = activeAccountRef.current?.mode || activeAccount.mode || 'ONLINE';

    if (
      effectiveAuthUser &&
      targetAccId &&
      !deletedAccountIdsRef.current.has(effectiveAuthUser.id) &&
      !deletedAccountIdsRef.current.has(targetAccId)
    ) {
      if (!initialRestoreCompletedRef.current) {
        pendingPostRestoreSyncRef.current = true;
        broadcastRealtimeSync();
        return;
      }
      if ((getTotalPendingTxQueueCount() > 1 || inFlightVerifyTxIdsRef.current.size > 0 || isFlushingOfflineDirectRef.current) && !onRejected) {
        const prevDeferred = deferredAutoBackupRef.current;
        deferredAutoBackupRef.current = {
          contacts: effectiveContacts,
          transactions: effectiveTransactions,
          cash: effectiveCash,
          settings: effectiveSettings,
          deletedTransactionIds: Array.from(
            new Set([...(prevDeferred?.deletedTransactionIds || []), ...(deletedTransactionIds || [])])
          ),
          deletedContactIds: Array.from(
            new Set([...(prevDeferred?.deletedContactIds || []), ...(deletedContactIds || [])])
          ),
        };
        broadcastRealtimeSync();
        return;
      }
      const coalescedDeferred = deferredAutoBackupRef.current;
      deferredAutoBackupRef.current = null;
      const mutEpoch = activeAccountEpochRef.current;
      inFlightMutationsRef.current += 1;
      mutationCooldownUntilRef.current = Date.now() + 2500;
      const allDeletedTxs = Array.from(
        new Set([
          ...(coalescedDeferred?.deletedTransactionIds || []),
          ...(deletedTransactionIds || []),
          ...Array.from(deletedTxIdsRef.current),
          ...storageService.getGlobalDeletedTransactionKeys(targetAccId, targetAccMode),
          ...storageService.getDeletedTransactionKeys(targetAccId, targetAccMode),
        ])
      );
      const activeContactIds = new Set(
        effectiveContacts.map((c) => String(c?.id || '').trim().toLowerCase()).filter(Boolean)
      );
      const activeContactNames = new Set(
        effectiveContacts.map((c) => String(c?.name || '').trim().toLowerCase().replace(/^@+/, '')).filter(Boolean)
      );
      const explicitDelContacts = new Set(
        [...(coalescedDeferred?.deletedContactIds || []), ...(deletedContactIds || [])]
          .map((id) => String(id || '').trim().toLowerCase().replace(/^@+/, ''))
          .filter(Boolean)
      );
      const allDeletedContacts = Array.from(
        new Set([
          ...(coalescedDeferred?.deletedContactIds || []),
          ...(deletedContactIds || []),
          ...storageService.getDeletedContactKeys(targetAccId, targetAccMode),
        ])
      ).filter((k) => {
        const cleanK = String(k || '').trim().toLowerCase().replace(/^@+/, '');
        if (!cleanK) return false;
        if (explicitDelContacts.has(cleanK)) return true;
        return !activeContactIds.has(cleanK) && !activeContactNames.has(cleanK);
      });

      const backupPayload = {
        userId: effectiveAuthUser.id,
        accountId: targetAccId,
        mode: targetAccMode,
        contacts: effectiveContacts,
        transactions: effectiveTransactions,
        walletCash: effectiveCash,
        hasManualBaseCash: Boolean(effectiveSettings.hasManualBaseCash),
        deletedTransactionIds: allDeletedTxs,
        deletedContactIds: allDeletedContacts,
        currency: (effectiveSettings.currency || 'USD') as CurrencyCode,
        walletCurrency: (effectiveSettings.walletCurrency || 'USD') as CurrencyCode,
        secondaryCurrency: (effectiveSettings.secondaryCurrency || 'LBP') as CurrencyCode,
      };
      const queueKey = `${effectiveAuthUser.id}_${targetAccId}`;

      apiService.backupLedger(backupPayload)
        .then((res) => {
          if (
            mutEpoch !== activeAccountEpochRef.current ||
            deletingAccountIdsRef.current.has(effectiveAuthUser.id) ||
            deletedAccountIdsRef.current.has(effectiveAuthUser.id)
          ) return;
          if (res && (res.accountDeleted || res.sessionRevoked || res.forceLogout)) {
            forcedLogoutHandlerRef.current(res.error, effectiveAuthUser.id);
            return;
          }
          if (res && res.success === false && res.contactQuotaExceeded) {
            if (onRejected) {
              onRejected(res);
            }
            return;
          }
          if (
            res &&
            res.success === false &&
            (res.rateLimitExceeded ||
              res.quotaExceeded ||
              res.activeLimitReached ||
              res.duplicateBlocked ||
              res.payloadTooLarge)
          ) {
            if (onRejected) {
              onRejected(res);
            } else {
              showToast(
                translateServerMessage(res.error || '', effectiveSettings.language) ||
                  (res.pendingLimitReached
                    ? getPendingPeerLimitReachedMessage(effectiveSettings.language === 'ar')
                    : getUnifiedLimitReachedMessage(effectiveSettings.language === 'ar'))
              );
            }
            return;
          }
          if (!res || res.success === false) {
            const isTerminalClientRejection = Boolean(
              res &&
                (res.invalidCurrency ||
                  res.invalidAmount ||
                  res.belowMinimumAmount ||
                  res.frozen ||
                  res.forbidden ||
                  res.subAccountForbidden ||
                  res.validationError ||
                  (typeof res.statusCode === 'number' &&
                    res.statusCode >= 400 &&
                    res.statusCode < 500 &&
                    res.statusCode !== 408 &&
                    res.statusCode !== 429))
            );
            const stillLoggedIn = Boolean(authUserRef.current || apiService.getCurrentSession()?.user);
            if (
              !isTerminalClientRejection &&
              stillLoggedIn &&
              !deletedAccountIdsRef.current.has(effectiveAuthUser.id) &&
              !deletedAccountIdsRef.current.has(targetAccId)
            ) {
              savePendingUnloadBackup(queueKey, backupPayload);
            }
          } else if (
            typeof res.walletCash === 'number' &&
            !isNaN(res.walletCash) &&
            activeAccountIdRef.current === targetAccId &&
            !isFlushingOfflineDirectRef.current &&
            pendingVerificationCountRef.current === 0 &&
            inFlightVerifyTxIdsRef.current.size === 0 &&
            pendingEditCountRef.current === 0 &&
            inFlightEditTxIdsRef.current.size === 0 &&
            pendingTxQueueCountRef.current === 0 &&
            inFlightTxOpIdsRef.current.size === 0 &&
            Date.now() - lastLocalWalletCashMutationRef.current >= 5000 &&
            shouldAcceptServerWalletCash(res)
          ) {
            if (Math.abs(res.walletCash - currentWalletCashRef.current) > 0.001) {
              const hasPendingOutboxBackup =
                storageService.getOfflineDirectOutboxForAccount(effectiveAuthUser.id, targetAccId).length > 0 ||
                (targetAccId === effectiveAuthUser.id && storageService.getOfflineDirectOutboxForAccount(effectiveAuthUser.id, 'acc_current').length > 0);
              const hasPendingUnloadBackup = Boolean(
                getPendingUnloadBackup(effectiveAuthUser.id, targetAccId) ||
                (targetAccId === effectiveAuthUser.id ? getPendingUnloadBackup(effectiveAuthUser.id, 'acc_current') : null)
              );
              const isManualCashProtected = Boolean(effectiveSettings.hasManualBaseCash) && res.walletCash === 0 && currentWalletCashRef.current > 0;
              if (!hasPendingOutboxBackup && !hasPendingUnloadBackup && !isManualCashProtected) {
                recordAppliedServerWalletCash(res);
                currentWalletCashRef.current = res.walletCash;
                storageService.saveWalletCash(res.walletCash, targetAccId, targetAccMode);
                const syncedBackupSettings = { ...settingsRef.current, currentWalletCash: res.walletCash };
                settingsRef.current = syncedBackupSettings;
                setSettings(syncedBackupSettings);
                storageService.saveSettings(syncedBackupSettings, targetAccId, targetAccMode);
                if (targetAccMode === 'ONLINE') {
                  apiService.updateSessionUser({
                    walletCash: res.walletCash,
                    ...(typeof res.walletCashUpdatedAt === 'number' ? { walletCashUpdatedAt: res.walletCashUpdatedAt } : {}),
                    ...(typeof res.walletCashVersion === 'number' ? { walletCashVersion: res.walletCashVersion } : {}),
                  });
                  saveRegisteredUser({ ...effectiveAuthUser, walletCash: res.walletCash });
                }
              }
            } else {
              recordAppliedServerWalletCash(res);
            }
          }
        })
        .catch((e) => {
          if (mutEpoch !== activeAccountEpochRef.current) return;
          console.warn('[Backup ledger warning]', e);
          const stillLoggedIn = Boolean(authUserRef.current || apiService.getCurrentSession()?.user);
          if (
            stillLoggedIn &&
            !deletedAccountIdsRef.current.has(effectiveAuthUser.id) &&
            !deletedAccountIdsRef.current.has(targetAccId)
          ) {
            savePendingUnloadBackup(queueKey, backupPayload);
          }
        })
        .finally(() => {
          if (mutEpoch !== activeAccountEpochRef.current) return;
          inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
          mutationCooldownUntilRef.current = Date.now() + 1800;
        });
    }
    broadcastRealtimeSync();
  };
  syncCurrentLedgerRef.current = syncCurrentLedger;

  const syncUserAccounts = (updatedAccounts: UserAccount[], overrideUserId?: string) => {
    const refAuthId = authUserRef.current?.id || authUser?.id;
    const effectiveUserId = overrideUserId || refAuthId || activeAccountRef.current?.id || activeAccount.id || 'acc_default';
    const effectiveLower = effectiveUserId.trim().toLowerCase();
    const authLower = (refAuthId || '').trim().toLowerCase();
    const ownedAccounts = updatedAccounts.filter((a) => {
      if (!a || !a.id) return false;
      const aid = a.id.trim().toLowerCase();
      const parentId = (a as any).parentUserId ? String((a as any).parentUserId).trim().toLowerCase() : '';
      return (
        aid === effectiveLower ||
        (authLower && aid === authLower) ||
        (parentId && (parentId === effectiveLower || (authLower && parentId === authLower)))
      );
    });
    apiService.saveUserAccounts(effectiveUserId, ownedAccounts).catch(() => {});
  };

  const handleAddTransaction = async (
    txData: Omit<Transaction, 'id'>,
    newContactName?: string
  ): Promise<boolean> => {
    const isOnline = activeAccount.mode === 'ONLINE';
    const isRequestCashflow = Boolean(txData.isRequestCashflow);
    const isDirectCashflow = Boolean(!isRequestCashflow && (txData.isDirectCashflow || txData.flowType === 'INCOME' || txData.flowType === 'EXPENSE'));
    const isDirectDebt = Boolean(txData.isDirectDebt || (!isRequestCashflow && !isDirectCashflow && (txData.status === 'CONFIRMED' || !isOnline || !txData.targetUsername)));
    const isDirect = isDirectCashflow || isDirectDebt;

    // Protection 1: Self-Transaction Shield (applies across ALL modes)
    const targetUserClean = (!isDirect || isRequestCashflow) && txData.targetUsername
      ? (txData.targetUsername || '').replace(/^@+/, '').trim().toLowerCase()
      : (isDirectDebt && txData.contactName && txData.contactName.startsWith('@'))
      ? txData.contactName.replace(/^@+/, '').trim().toLowerCase()
      : '';
    const myIdClean = (authUser?.id || activeAccount.id || '').trim().toLowerCase();
    const myEmailClean = (authUser?.email || activeAccount.email || '').trim().toLowerCase();
    const myUserClean = (authUser?.username || activeAccount.username || '').replace(/^@+/, '').trim().toLowerCase();
    if (
      targetUserClean &&
      ((myUserClean && targetUserClean === myUserClean) ||
        (myIdClean && targetUserClean === myIdClean) ||
        (myEmailClean && targetUserClean === myEmailClean) ||
        (myEmailClean && targetUserClean === myEmailClean.split('@')[0]))
    ) {
      showToast(isArabic ? '⚠️ لا يمكن إرسال أو تسجيل معاملة مالية لنفسك!' : '⚠️ You cannot send or record a financial transaction to yourself!');
      return false;
    }

    // Protection 1b: Strictly rely on Accepted Friend Requests for peer debts and peer request cashflows in ONLINE mode
    if (!isDirect && !isDirectDebt && isOnline) {
      if (!authUser?.username) {
        showToast(
          isArabic
            ? '⚠️ المعاملات المتبادلة تعتمد حصرياً على طلبات الصداقة في وضع الأونلاين. يرجى تسجيل الدخول وإضافة صديق أولاً.'
            : '⚠️ Peer transactions rely strictly on friend requests in Online mode. Please sign in and add a friend first.'
        );
        return false;
      }
      const normalizedAccepted = acceptedFriends.map((f) => f.toLowerCase().replace(/^@+/, '').trim());
      const isAllowedFriend =
        normalizedAccepted.includes(targetUserClean) ||
        contacts.some((c) => isFriendContact(c) && cleanUsername(c.username || c.name) === targetUserClean);
      if (!targetUserClean || !isAllowedFriend) {
        showToast(
          isArabic
            ? '⚠️ لا يمكن إرسال طلب المعاملة إلا للأصدقاء المقبولين فقط.'
            : '⚠️ Transaction requests can only be sent to accepted friends.'
        );
        return false;
      }
    }

    // Protection 1c: Direct transactions in Online mode can ONLY be done with contacts (never with online friends!)
    if (isDirect && isOnline) {
      const txCId = String(txData.contactId || '').trim();
      const hasExplicitLocalId = Boolean(
        txCId && (txCId.startsWith('c-online-local-') || txCId.startsWith('c-local-'))
      );
      const hasExplicitFriendId = Boolean(
        txCId &&
        txCId.startsWith('c-online-') &&
        !txCId.startsWith('c-online-local-')
      );
      const contactNameClean = (txData.contactName || '').trim().replace(/^@+/, '').toLowerCase();
      const startsWithAt = Boolean(txData.contactName && txData.contactName.trim().startsWith('@'));
      const hasMatchingLocalContact = contacts.some(
        (c) => isLocalContact(c) && cleanUsername(c.name) === contactNameClean
      );
      const matchesFriendUsername =
        acceptedFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === contactNameClean) ||
        contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === contactNameClean || cleanUsername(c.name) === contactNameClean));

      const isTargetFriend =
        hasExplicitFriendId ||
        (!hasExplicitLocalId && startsWithAt && !hasMatchingLocalContact && matchesFriendUsername);

      if (isTargetFriend) {
        showToast(
          isArabic
            ? '⚠️ المعاملات المباشرة مخصصة لجهات الاتصال فقط. المعاملات مع الأصدقاء (@username) تتم حصراً عبر خيار «طلب دين من صديق» لاعتمادها.'
            : '⚠️ Direct transactions are for contacts only. Transactions with friends (@username) are handled exclusively through the "Debt Request to Friend" option for approval.'
        );
        return false;
      }
    }

    // Protection 2: Minimum Amount Shield (1 for zero-decimal currencies LBP/IRR/JPY/IQD, 0.05 otherwise)
    const addTxCurr = (txData.originalCurrency || settingsRef.current.currency || 'USD') as CurrencyCode;
    const addMinAmt = isZeroDecimalCurrency(addTxCurr) ? 1 : 0.05;
    const origVal = Number(txData.originalAmount ?? 0);
    const signedAbs = Math.abs(Number(txData.signedAmount ?? 0));
    const effectiveAmt = origVal > 0 ? origVal : signedAbs;
    if (effectiveAmt < addMinAmt) {
      showToast(
        isArabic
          ? `⛔ خطأ: لا يمكن تسجيل معاملة أو دين بمبلغ أقل من ${addMinAmt} ${addTxCurr}!`
          : `⛔ Error: Transaction amount cannot be less than ${addMinAmt} ${addTxCurr}!`
      );
      return false;
    }

    // Protection 2b: Wallet Cash Sufficiency Guard
    // Neither expenses nor lending debt ("دين لك") can be recorded without sufficient wallet balance!
    const isDated = Boolean(txData.dueDate);
    const isOutflow = (isDirectCashflow && !isDated && (txData.flowType === 'EXPENSE' || txData.signedAmount < 0)) ||
                      (isRequestCashflow && !isDated && (txData.flowType === 'EXPENSE' || txData.signedAmount < 0)) ||
                      ((isDirectDebt || !isDirect) && (txData.flowType === 'YOU_PAID_THEM' || txData.signedAmount < 0));
    if (isOutflow) {
      const walletCurr = settingsRef.current.walletCurrency || 'USD';
      const parsedAmt = txData.originalAmount !== undefined ? txData.originalAmount : Math.abs(txData.signedAmount);
      const outflowInWallet = convertBetweenCurrencies(parsedAmt, txData.originalCurrency || 'USD', walletCurr);
      const currentCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : storageService.getWalletCash(activeAccount.id, activeAccount.mode);
      if (currentCash - outflowInWallet < -0.001) {
        showToast(
          isArabic
            ? `⚠️ رصيد المحفظة غير كافٍ (${formatRawInCurrency(currentCash, walletCurr, true)}). لا يمكن تسجيل مصاريف أو دين لك بدون رصيد كافٍ في المحفظة.`
            : `⚠️ Insufficient wallet balance (${formatRawInCurrency(currentCash, walletCurr, false)}). Cannot record an expense or a debt owed to you without sufficient wallet funds.`
        );
        return false;
      }
    }

    // Protection 0: Network Guard for Online Mode (ONLY Direct transactions are allowed offline for signed-in accounts)
    if (isOnline && !isNetworkOnline) {
      if (!authUser?.id || !isDirect || isRequestCashflow || Boolean(txData.targetUsername)) {
        showToast(
          isArabic
            ? '⚠️ إرسال الطلبات للأصدقاء في وضع الأونلاين يتطلب اتصالاً بالإنترنت (4G أو Wi-Fi). المعاملات المباشرة فقط متاحة بدون إنترنت.'
            : '⚠️ Sending friend requests in Online mode requires an internet connection (4G or Wi-Fi). Only direct transactions are allowed offline.'
        );
        return false;
      }
    }

    const currentTxsSnapshot = transactionsRef.current || transactions;
    // Protection 3: Active Unsettled Cap (2,000), Direct 24h Cap (75), and Online Request Rules (40 global/24h, 7/peer/24h, 8 pending/peer, 3 rejections shield)
    if (getActiveUnsettledTransactionCount(currentTxsSnapshot) >= MAX_ACTIVE_UNSETTLED_TRANSACTIONS) {
      showToast(getUnifiedLimitReachedMessage(isArabic));
      return false;
    }

    if (isDirect || isDirectDebt) {
      const nowDirectMs = Date.now();
      if (getDailyDirectTransactionCount(currentTxsSnapshot, nowDirectMs) >= MAX_DAILY_DIRECT_TRANSACTIONS) {
        showToast(getUnifiedLimitReachedMessage(isArabic));
        return false;
      }
      if (
        isDuplicateDirectTransaction(
          {
            ...txData,
            isDirectDebt,
            isDirectCashflow,
            isRequestCashflow,
          },
          currentTxsSnapshot,
          nowDirectMs
        )
      ) {
        showToast(getUnifiedLimitReachedMessage(isArabic));
        return false;
      }
    }

    if (!isDirect && !isDirectDebt && isOnline) {
      const nowMs = Date.now();
      const myUsernameVal = authUser?.username || activeAccount.name;
      const contactIdentifier = (txData.contactName || '').trim().toLowerCase();

      // Max 3 Rejections Shield: if 3 consecutive NEW requests to this person were rejected within 24h, temporarily block sender
      const rejectionShieldActive = isDailyPeerRejectionShieldActive(currentTxsSnapshot, {
        myUsername: myUsernameVal,
        contactId: txData.contactId,
        contactName: contactIdentifier,
        targetUsername: targetUserClean,
        nowMs,
      });

      if (rejectionShieldActive) {
        showToast(getUnifiedLimitReachedMessage(isArabic));
        return false;
      }

      const pendingPeerCount = getPendingRequestCountForPeer(currentTxsSnapshot, {
        myUsername: myUsernameVal,
        contactId: txData.contactId,
        contactName: txData.contactName,
        targetUsername: targetUserClean,
      });

      if (pendingPeerCount >= MAX_PENDING_REQUESTS_PER_PEER) {
        showToast(getPendingPeerLimitReachedMessage(isArabic));
        return false;
      }

      if (getDailyGlobalOnlineRequestCount(currentTxsSnapshot, myUsernameVal, nowMs) >= MAX_DAILY_ONLINE_REQUESTS_GLOBAL) {
        showToast(getUnifiedLimitReachedMessage(isArabic));
        return false;
      }
    }
    let currentContacts = [...(contactsRef.current || contacts)];

    // Peer requests in online mode strictly rely on accepted friends and NEVER create new contacts!
    const isPeerRequest = isOnline && (!isDirect && !isDirectDebt);
    let newlyCreatedLocalContactId: string | null = null;
    let newlyCreatedLocalContactObj: Contact | undefined = undefined;
    const contactQuotaScopeIdForTx = authUser?.id || activeAccount.id;

    if (newContactName && !isPeerRequest) {
      // Creating a contact during direct cashflow/direct debt MUST strictly create a personal local contact
      // in CONTACTS (never a friend, even if name starts with '@').
      const contactExists = currentContacts.some(
        (c) =>
          (!c.isArchived || isDirectDebt) &&
          ((txData.contactId && c.id === txData.contactId && isLocalContact(c)) ||
            (isLocalContact(c) && cleanUsername(c.name) === cleanUsername(newContactName)))
      );
      if (!contactExists) {
        const nowContactMs = Date.now();
        if (
          storageService.getDailyCreatedLocalContactCount(contactQuotaScopeIdForTx, nowContactMs) >=
          MAX_DAILY_LOCAL_CONTACT_CREATIONS
        ) {
          return false;
        }
        const knownExistingIds = [
          ...currentContacts.map((c) => c.id),
          ...storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode),
        ];
        const safeLocalId =
          txData.contactId &&
          String(txData.contactId).startsWith('c-online-local-') &&
          !knownExistingIds.some((id) => String(id).toLowerCase() === String(txData.contactId).toLowerCase())
            ? txData.contactId
            : generateRandomLocalContactId(knownExistingIds);
        newlyCreatedLocalContactId = safeLocalId;
        const nowContactIso = new Date().toISOString();
        const newContact: Contact = {
          id: safeLocalId,
          name: newContactName,
          username: undefined,
          avatarColor: DEFAULT_AVATAR_COLOR,
          createdAt: nowContactIso,
          updatedAt: nowContactIso,
          // For direct expenses/incomes and request cashflows, initial debt balance is 0. For confirmed direct debts, balance starts immediately!
          netBalanceUSD: !isDirectCashflow && !isRequestCashflow && isDirectDebt ? txData.signedAmount : 0,
          totalGivenUSD: !isDirectCashflow && !isRequestCashflow && isDirectDebt ? (txData.signedAmount > 0 ? txData.signedAmount : 0) : 0,
          totalPaidUSD: !isDirectCashflow && !isRequestCashflow && isDirectDebt ? (txData.signedAmount < 0 ? Math.abs(txData.signedAmount) : 0) : 0,
          isOnline: true,
          isOnlineLocal: true,
          isOnlineVerified: false,
          isFriend: false,
          mode: 'ONLINE',
          ...(isOnline && !isNetworkOnline ? { offlinePendingSync: true } : {}),
        };
        newlyCreatedLocalContactObj = newContact;
        storageService.clearDeletedContact(newContact.id, newContactName, activeAccount.id, activeAccount.mode);
        storageService.untrackArchivedContactKey(newContact.id, activeAccount.id);
        storageService.recordCreatedLocalContactTimestamp(contactQuotaScopeIdForTx, 1, nowContactMs);
        currentContacts.push(newContact);
        handleContactsViewCategoryChange(resolveCategoryAfterContactCreation(newContact));
      }
      setContacts(currentContacts);
      contactsRef.current = currentContacts;
      storageService.saveContacts(currentContacts, activeAccount.id, activeAccount.mode);
    } else if (!isDirectCashflow && !isRequestCashflow) {
      if (isDirectDebt && (txData.contactId || targetUserClean || (txData.contactName && txData.contactName.trim()))) {
        // Direct debts are confirmed immediately (and auto-unarchive any archived local contact on match)
        const targetCleanLower = cleanUsername(txData.contactName || '');
        const nowDirectContactIso = new Date().toISOString();
        currentContacts = currentContacts.map((c) => {
          const isMatch = txData.contactId
            ? c.id === txData.contactId
            : (isLocalContact(c) && cleanUsername(c.name) === targetCleanLower);
          if (isMatch) {
            const updatedNet = (c.netBalanceUSD || 0) + txData.signedAmount;
            const updatedGiven = txData.signedAmount > 0 ? (c.totalGivenUSD || 0) + txData.signedAmount : (c.totalGivenUSD || 0);
            const updatedPaid = txData.signedAmount < 0 ? (c.totalPaidUSD || 0) + Math.abs(txData.signedAmount) : (c.totalPaidUSD || 0);
            const isZeroBalance = Math.abs(updatedNet) < 0.001;
            const keepArchived = Boolean(c.isArchived) && isZeroBalance;
            if (!keepArchived && c.isArchived) {
              storageService.untrackArchivedContactKey(c.id, activeAccount.id);
              storageService.untrackArchivedContactKey(`local:${cleanUsername(c.name)}`, activeAccount.id);
            }
            const nextC: Contact = {
              ...c,
              netBalanceUSD: updatedNet,
              totalGivenUSD: updatedGiven,
              totalPaidUSD: updatedPaid,
              isArchived: keepArchived ? true : false,
              archivedAt: keepArchived ? c.archivedAt : undefined,
              ...(keepArchived ? {} : { unarchivedAt: c.isArchived ? nowDirectContactIso : c.unarchivedAt }),
              updatedAt: nowDirectContactIso,
            };
            if (!keepArchived) delete nextC.archivedAt;
            return nextC;
          }
          return c;
        });
      }

      setContacts(currentContacts);
      contactsRef.current = currentContacts;
      storageService.saveContacts(currentContacts, activeAccount.id, activeAccount.mode);
    }

    const fallbackLocalName = cleanUsername(newContactName || txData.contactName || '');
    const matchedContact = currentContacts.find(
      (c) =>
        Boolean(txData.contactId && c.id === txData.contactId) ||
        Boolean(
          isDirect &&
            (!c.isArchived || isDirectDebt) &&
            isLocalContact(c) &&
            fallbackLocalName &&
            cleanUsername(c.name) === fallbackLocalName
        ) ||
        Boolean(
          !isDirect &&
            targetUserClean &&
            isFriendContact(c) &&
            (cleanUsername(c.username) === targetUserClean || cleanUsername(c.name) === targetUserClean)
        )
    );
    const autoUnarchivingContactId = matchedContact?.id;
    let workingBaseTxs = currentTxsSnapshot;
    if (matchedContact && isFriendContact(matchedContact) && matchedContact.isArchived && !isDirect) {
      const nowFriendUnarchIso = new Date().toISOString();
      const mfUidClean = String(matchedContact.userId || '').trim().toLowerCase();
      const mfUserClean = cleanUsername(matchedContact.username || matchedContact.name);
      storageService.untrackArchivedContactKey(matchedContact.id, activeAccount.id);
      if (mfUidClean) storageService.untrackArchivedContactKey(`friend-uid:${mfUidClean}`, activeAccount.id);
      if (mfUserClean) {
        storageService.untrackArchivedContactKey(`friend-user:${mfUserClean}`, activeAccount.id);
        storageService.untrackArchivedContactKey(`friend:${mfUserClean}`, activeAccount.id);
      }
      currentContacts = currentContacts.map((c) => {
        if (c.id !== matchedContact.id) return c;
        const restoredF: Contact = { ...c, isArchived: false, archivedAt: undefined, unarchivedAt: nowFriendUnarchIso, updatedAt: nowFriendUnarchIso };
        delete restoredF.archivedAt;
        return restoredF;
      });
      setContacts(currentContacts);
      contactsRef.current = currentContacts;
      storageService.saveContacts(currentContacts, activeAccount.id, activeAccount.mode);
    }
    if (autoUnarchivingContactId && (!isDirect || isDirectDebt)) {
      const nowTxUnarchIso = new Date().toISOString();
      const parentMatched = currentContacts.find((c) => c.id === autoUnarchivingContactId);
      if (parentMatched && !parentMatched.isArchived) {
        workingBaseTxs = workingBaseTxs.map((t) => {
          if (!t.isArchived || t.isDeletedPeerSnapshot || t.isFormerFriendTx) return t;
          const matchesParent = t.contactId === autoUnarchivingContactId ||
            (!t.contactId && isTransactionAssociatedWithContact(t, parentMatched, authUser?.username || activeAccount?.name, authUser?.id || activeAccount?.id));
          if (!matchesParent) return t;
          const nextT: Transaction = { ...t, isArchived: false, archivedAt: undefined, unarchivedAt: nowTxUnarchIso };
          delete nextT.archivedAt;
          return nextT;
        });
      }
    }

    const hasNewTxDueDate = typeof txData.dueDate === 'string' && txData.dueDate.trim().length > 0;
    const isDirectUndatedCfCreation = Boolean(isDirectCashflow && !hasNewTxDueDate);
    const shouldLockCreationRates =
      txData.settlementRateType === 'FIXED_AT_CREATION' &&
      (isDirectDebt || !isDirect || (isRequestCashflow && hasNewTxDueDate));
    const fixedCreationSnapshot = shouldLockCreationRates
      ? stampFixedCreationRates(txData.originalCurrency || settingsRef.current.currency || 'USD')
      : {};
    const newTx: Transaction = {
      ...txData,
      ...fixedCreationSnapshot,
      id: generateRandomTransactionId('tx', currentTxsSnapshot.map((t) => t.id)),
      contactId: matchedContact?.id || txData.contactId,
      mode: 'ONLINE',
      status: ((!isDirect || isRequestCashflow) && !isDirectDebt) ? 'PENDING_APPROVAL' : 'CONFIRMED',
      initiatedBy: activeAccount.name,
      senderUsername: !isDirect ? (authUser ? authUser.username : txData.senderUsername) : undefined,
      targetUsername: !isDirectDebt ? txData.targetUsername : undefined,
      isImmutable: isDirect ? false : Boolean(txData.isImmutable),
      isRequestCashflow: isRequestCashflow,
      requestCashflowKind: isRequestCashflow
        ? (txData.requestCashflowKind || (txData.flowType === 'INCOME' || txData.signedAmount > 0 ? 'INCOME' : 'EXPENSE'))
        : txData.requestCashflowKind,
      isDirectCashflow: isDirectCashflow,
      isDirectDebt: isDirectDebt,
      settled: isDirectUndatedCfCreation ? true : Boolean(txData.settled),
      remainingAmount: isDirectUndatedCfCreation ? undefined : txData.remainingAmount,
      ...(isOnline && !isNetworkOnline && isDirect && !isRequestCashflow ? { offlinePendingSync: true } : {}),
      updatedAt: new Date().toISOString(),
    };

    const updatedTxs = deduplicateLedgerTransactions([newTx, ...workingBaseTxs]);
    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    // Recalculate contact net debt balances strictly from confirmed debts: pending transactions stay 0!
    if (!isDirectCashflow && !isRequestCashflow) {
      currentContacts = recalculateContactBalances(currentContacts, updatedTxs);
      setContacts(currentContacts);
      contactsRef.current = currentContacts;
      storageService.saveContacts(currentContacts, activeAccount.id, activeAccount.mode);
    }

    // Wallet Cash ("الأموال التي عندك"):
    // Direct income adds cash, direct expense removes cash.
    // Lending debt ("دين لك" - YOU_PAID_THEM / signedAmount < 0): you gave cash out of pocket -> deducted from wallet!
    // Borrowing debt ("دين عليك" - THEY_GAVE_YOU / signedAmount > 0): you received cash -> added for direct debt.
    const walletCurr = settingsRef.current.walletCurrency || 'USD';
    const txCashAmt = convertForTransaction(
      newTx,
      txData.originalAmount !== undefined ? txData.originalAmount : Math.abs(txData.signedAmount),
      txData.originalCurrency || 'USD',
      walletCurr
    );
    let cashDelta = 0;
    if (isDirectCashflow) {
      if (txData.dueDate) {
        // Dated expense or dated income: obligation/receivable, does NOT alter wallet cash at creation!
        cashDelta = 0;
      } else {
        cashDelta = txData.flowType === 'EXPENSE' || txData.signedAmount < 0 ? -txCashAmt : txCashAmt;
      }
    } else if (isRequestCashflow) {
      if (txData.flowType === 'EXPENSE' || txData.signedAmount < 0) {
        if (!txData.dueDate) {
          cashDelta = -txCashAmt;
        }
      }
    } else if (isDirectDebt) {
      if (txData.flowType === 'YOU_PAID_THEM' || txData.signedAmount < 0) {
        cashDelta = -txCashAmt;
      } else if (txData.flowType === 'THEY_GAVE_YOU' || txData.signedAmount > 0) {
        cashDelta = txCashAmt;
      }
    } else {
      if (txData.flowType === 'YOU_PAID_THEM' || txData.signedAmount < 0) {
        // Lent cash out to someone: deducted from wallet!
        cashDelta = -txCashAmt;
      }
    }
    const currentCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const rawNextCash = currentCash + cashDelta;
    const updatedWalletCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
      ? Math.round(rawNextCash)
      : Math.round(rawNextCash * 100) / 100;
    const updatedSettings = { ...settingsRef.current, currentWalletCash: updatedWalletCash };
    currentWalletCashRef.current = updatedWalletCash;
    settingsRef.current = updatedSettings;
    if (cashDelta !== 0) {
      lastLocalWalletCashMutationRef.current = Date.now();
    }
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);
    const formatted = formatCurrencyValue(Math.abs(txData.signedAmount), currencyCode, isArabic);
    let directCreateSucceeded = false;
    const revertDirectRejection = (res: SyncResponse) => {
      const latestTxsNow = transactionsRef.current || [];
      const revertedTxs = latestTxsNow.filter((t) => t.id !== newTx.id);
      const baseContactsForRevert = res?.contactQuotaExceeded && newlyCreatedLocalContactId
        ? (contactsRef.current || []).filter((c) => c.id !== newlyCreatedLocalContactId)
        : (contactsRef.current || currentContacts);
      const revertedContacts = recalculateContactBalances(baseContactsForRevert, revertedTxs);
      setTransactions(revertedTxs);
      transactionsRef.current = revertedTxs;
      storageService.saveTransactions(revertedTxs, activeAccount.id, activeAccount.mode);
      setContacts(revertedContacts);
      contactsRef.current = revertedContacts;
      storageService.saveContacts(revertedContacts, activeAccount.id, activeAccount.mode);
      if (res?.contactQuotaExceeded) {
        const curQuotaCount = storageService.getDailyCreatedLocalContactCount(contactQuotaScopeIdForTx);
        if (curQuotaCount < MAX_DAILY_LOCAL_CONTACT_CREATIONS) {
          storageService.recordCreatedLocalContactTimestamp(
            contactQuotaScopeIdForTx,
            MAX_DAILY_LOCAL_CONTACT_CREATIONS - curQuotaCount
          );
        }
      }
      if (cashDelta !== 0) {
        const latestCashNow = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (settingsRef.current.currentWalletCash ?? 0);
        const revCurr = settingsRef.current.walletCurrency || 'USD';
        const surgicalRevCash = Math.max(0, roundCurrencyAmount(latestCashNow - cashDelta, revCurr));
        const revertedSettings = { ...settingsRef.current, currentWalletCash: surgicalRevCash };
        currentWalletCashRef.current = surgicalRevCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        settingsRef.current = revertedSettings;
        setSettings(revertedSettings);
        storageService.saveSettings(revertedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(surgicalRevCash, activeAccount.id, activeAccount.mode);
        if (authUser && activeAccount.mode === 'ONLINE') {
          apiService.updateSessionUser({ walletCash: surgicalRevCash });
          saveRegisteredUser({ ...authUser, walletCash: surgicalRevCash });
        }
      }
      if (directCreateSucceeded && authUser && activeAccount.mode === 'ONLINE') {
        apiService.deleteDirectTransaction({
          userId: authUser.id,
          accountId: activeAccount.id,
          username: authUser.username,
          transactionId: newTx.id,
          mode: activeAccount.mode,
          idempotencyKey: `del_rev_${newTx.id}`,
        }).catch(() => {});
      }
      if (res?.contactQuotaExceeded) {
        return;
      }
      showToast(
        translateServerMessage(res.error || '', settingsRef.current.language) ||
          (res?.pendingLimitReached
            ? getPendingPeerLimitReachedMessage(isArabic)
            : getUnifiedLimitReachedMessage(isArabic))
      );
    };

    const revertOnlineRequestCreation = (errText?: string, pendingLimitReached?: boolean) => {
      const latestTxsNow = transactionsRef.current || [];
      const revertedTxs = latestTxsNow.filter((t) => t.id !== newTx.id);
      const revertedContacts = recalculateContactBalances(contactsRef.current || currentContacts, revertedTxs);
      setTransactions(revertedTxs);
      transactionsRef.current = revertedTxs;
      storageService.saveTransactions(revertedTxs, activeAccount.id, activeAccount.mode);
      setContacts(revertedContacts);
      contactsRef.current = revertedContacts;
      storageService.saveContacts(revertedContacts, activeAccount.id, activeAccount.mode);
      if (cashDelta !== 0) {
        const latestCashNow = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (settingsRef.current.currentWalletCash ?? 0);
        const revCurr = settingsRef.current.walletCurrency || 'USD';
        const surgicalRevCash = Math.max(0, roundCurrencyAmount(latestCashNow - cashDelta, revCurr));
        const revertedSettings = { ...settingsRef.current, currentWalletCash: surgicalRevCash };
        currentWalletCashRef.current = surgicalRevCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        settingsRef.current = revertedSettings;
        setSettings(revertedSettings);
        storageService.saveSettings(revertedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(surgicalRevCash, activeAccount.id, activeAccount.mode);
        if (authUser) {
          apiService.updateSessionUser({ walletCash: surgicalRevCash });
          saveRegisteredUser({ ...authUser, walletCash: surgicalRevCash });
        }
      }
      showToast(
        translateServerMessage(errText || '', settingsRef.current.language) ||
          (pendingLimitReached
            ? getPendingPeerLimitReachedMessage(isArabic)
            : (isArabic ? '⚠️ تعذر إرسال المعاملة' : '⚠️ Failed to send transaction'))
      );
    };

    if (isOnline && (!isDirect || isRequestCashflow) && !isDirectDebt) {
      if (authUser) {
        const mutEpoch = activeAccountEpochRef.current;
        const createOnlineAliases = buildEditTxAliases(newTx);
        const createdOnlineOk = await runTrackedMutation(() =>
          enqueueAccountTxMutation(createOnlineAliases, async () => {
            if (mutEpoch !== activeAccountEpochRef.current) return true;
            try {
              const res = await apiService.createOnlineTransaction({
                senderUserId: authUser.id,
                senderUsername: authUser.username,
                senderName: activeAccount.name,
                targetUsername: newTx.targetUsername || newTx.contactName,
                transaction: newTx,
              });
              if (mutEpoch !== activeAccountEpochRef.current) return true;
              if (res && (res.accountDeleted || res.sessionRevoked)) {
                forcedLogoutHandlerRef.current(res.error);
                return false;
              }
              if (!res || res.success === false) {
                revertOnlineRequestCreation(res?.error || res?.message, res?.pendingLimitReached);
                return false;
              }
              const srvCreatedTx = (res as any)?.transaction as Transaction | undefined;
              const committedOnlineTxs = srvCreatedTx?.id
                ? (transactionsRef.current || updatedTxs).map((t) =>
                    t.id === newTx.id
                      ? {
                          ...t,
                          ...(srvCreatedTx.settlementRateType ? { settlementRateType: srvCreatedTx.settlementRateType } : {}),
                          ...(srvCreatedTx.fixedRateFromUSD !== undefined ? { fixedRateFromUSD: srvCreatedTx.fixedRateFromUSD } : {}),
                          ...(srvCreatedTx.fixedRatesFromUSD ? { fixedRatesFromUSD: srvCreatedTx.fixedRatesFromUSD } : {}),
                        }
                      : t
                  )
                : (transactionsRef.current || updatedTxs);
              if (srvCreatedTx?.id) {
                transactionsRef.current = committedOnlineTxs;
                setTransactions(committedOnlineTxs);
                storageService.saveTransactions(committedOnlineTxs, activeAccount.id, activeAccount.mode);
              }
              const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
              const serverOnlineWalletCash =
                isOnlyQueuedOp && typeof (res as any)?.walletCash === 'number' && !isNaN((res as any).walletCash)
                  ? (res as any).walletCash
                  : (typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : updatedWalletCash);
              let finalOnlineSettings = settingsRef.current;
              if (isOnlyQueuedOp && (cashDelta !== 0 || typeof (res as any)?.walletCash === 'number')) {
                lastLocalWalletCashMutationRef.current = Date.now();
                currentWalletCashRef.current = serverOnlineWalletCash;
                finalOnlineSettings = { ...settingsRef.current, currentWalletCash: serverOnlineWalletCash };
                settingsRef.current = finalOnlineSettings;
                setSettings(finalOnlineSettings);
                storageService.saveSettings(finalOnlineSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(serverOnlineWalletCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: serverOnlineWalletCash });
                saveRegisteredUser({ ...authUser, walletCash: serverOnlineWalletCash });
              }
              syncCurrentLedger(contactsRef.current || currentContacts, committedOnlineTxs, serverOnlineWalletCash, finalOnlineSettings);
              if (res.success && res.message) {
                showToast(translateServerMessage(res.message, settingsRef.current.language));
              }
              return true;
            } catch {
              if (mutEpoch !== activeAccountEpochRef.current) return true;
              revertOnlineRequestCreation();
              return false;
            }
          }),
          2500
        );
        return createdOnlineOk;
      } else {
        syncCurrentLedger(currentContacts, updatedTxs, updatedWalletCash, updatedSettings);
        showToast(
          isArabic
            ? `تم إرسال القيد (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) وبانتظار تأكيد وصحة المعلومات من الطرف الآخر`
            : `Entry sent (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) and awaiting confirmation and accuracy verification from counterparty`
        );
      }
    } else if (isDirectCashflow || isDirectDebt) {
      lastLocalWalletCashMutationRef.current = Date.now();
      mutationCooldownUntilRef.current = Date.now() + 4000;
      const isQueuedOfflineDirect = Boolean(authUser && activeAccount.mode === 'ONLINE' && !isNetworkOnline);
      if (isQueuedOfflineDirect && authUser) {
        const contactToAttach =
          newlyCreatedLocalContactObj ||
          (matchedContact && isLocalContact(matchedContact) ? matchedContact : undefined);
        storageService.enqueueOfflineDirectOp({
          opId: newTx.id,
          userId: authUser.id,
          accountId: activeAccount.id,
          createdAt: newTx.date || newTx.updatedAt || new Date().toISOString(),
          transaction: newTx,
          ...(contactToAttach ? { localContact: contactToAttach } : {}),
        });
        refreshOfflineDirectOutboxCount(authUser.id);
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
        showToast(
          isArabic
            ? `✓ تم حفظ المعاملة المباشرة محلياً (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) وستُرسل تلقائياً عند عودة الإنترنت`
            : `✓ Direct transaction saved locally (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) and will auto-sync when online`
        );
        return true;
      } else if (authUser && activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
        const mutEpoch = activeAccountEpochRef.current;
        const inlineLocalContactToAttach =
          newlyCreatedLocalContactObj ||
          (matchedContact && isLocalContact(matchedContact) ? matchedContact : undefined);
        const directCreateAliases = buildEditTxAliases(newTx);
        const directCreateOk = await runTrackedMutation(() =>
          enqueueAccountTxMutation(directCreateAliases, async () => {
            if (mutEpoch !== activeAccountEpochRef.current) return true;
            try {
              const createRes = await apiService.createDirectTransaction({
                userId: authUser.id,
                accountId: activeAccount.id,
                username: authUser.username,
                transaction: newTx,
                ...(inlineLocalContactToAttach ? { localContact: inlineLocalContactToAttach } : {}),
                mode: activeAccount.mode,
              });
              if (mutEpoch !== activeAccountEpochRef.current) return true;
              if (createRes && (createRes.accountDeleted || createRes.sessionRevoked)) {
                forcedLogoutHandlerRef.current(createRes.error);
                return false;
              }
              if (createRes?.networkError) {
                const pendingNewTx: Transaction = { ...newTx, offlinePendingSync: true };
                const stampedPendingTxs = (transactionsRef.current || []).map((t) => (t.id === newTx.id ? pendingNewTx : t));
                transactionsRef.current = stampedPendingTxs;
                setTransactions(stampedPendingTxs);
                storageService.saveTransactions(stampedPendingTxs, activeAccount.id, activeAccount.mode);

                const contactToAttach =
                  newlyCreatedLocalContactObj ||
                  (matchedContact && isLocalContact(matchedContact) ? matchedContact : undefined);
                storageService.enqueueOfflineDirectOp({
                  opId: newTx.id,
                  userId: authUser.id,
                  accountId: activeAccount.id,
                  createdAt: newTx.date || newTx.updatedAt || new Date().toISOString(),
                  transaction: pendingNewTx,
                  ...(contactToAttach ? { localContact: contactToAttach } : {}),
                });
                refreshOfflineDirectOutboxCount(authUser.id);
                showToast(
                  isArabic
                    ? `✓ تم حفظ المعاملة المباشرة محلياً (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) وستُرسل تلقائياً عند عودة الإنترنت`
                    : `✓ Direct transaction saved locally (${txData.signedAmount >= 0 ? '+' : '-'}${formatted}) and will auto-sync when online`
                );
                return true;
              }
              if (!createRes || !createRes.success) {
                revertDirectRejection({
                  success: false,
                  quotaExceeded: Boolean(createRes?.quotaExceeded),
                  contactQuotaExceeded: Boolean(createRes?.contactQuotaExceeded),
                  error: createRes?.error || (isArabic ? '⚠️ تعذر حفظ المعاملة المباشرة على السيرفر' : '⚠️ Failed to save direct transaction on server'),
                });
                return false;
              }
              directCreateSucceeded = true;
              const appliedTx: Transaction = {
                ...newTx,
                ...(createRes.transaction || {}),
                offlinePendingSync: false,
                serverWalletApplied: createRes.serverWalletApplied ?? createRes.transaction?.serverWalletApplied ?? true,
                serverWalletDelta: createRes.serverWalletDelta ?? createRes.transaction?.serverWalletDelta,
                serverWalletCurrency: createRes.serverWalletCurrency ?? createRes.transaction?.serverWalletCurrency,
              };
              const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
              const finalCash =
                isOnlyQueuedOp && typeof createRes.walletCash === 'number'
                  ? createRes.walletCash
                  : (typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : updatedWalletCash);
              const stampedTxs = (transactionsRef.current || []).map((t) => (t.id === newTx.id ? appliedTx : t));
              transactionsRef.current = stampedTxs;
              setTransactions(stampedTxs);
              storageService.saveTransactions(stampedTxs, activeAccount.id, activeAccount.mode);

              let syncedSettings = settingsRef.current;
              if (isOnlyQueuedOp) {
                syncedSettings = { ...settingsRef.current, currentWalletCash: finalCash };
                currentWalletCashRef.current = finalCash;
                lastLocalWalletCashMutationRef.current = Date.now();
                settingsRef.current = syncedSettings;
                setSettings(syncedSettings);
                storageService.saveSettings(syncedSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(finalCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: finalCash });
                saveRegisteredUser({ ...authUser, walletCash: finalCash });
              }

              syncCurrentLedger(contactsRef.current || currentContacts, stampedTxs, finalCash, syncedSettings, undefined, undefined, revertDirectRejection);
              return true;
            } catch {
              if (mutEpoch !== activeAccountEpochRef.current) return true;
              revertDirectRejection({
                success: false,
                error: isArabic ? '⚠️ تعذر حفظ المعاملة المباشرة على السيرفر' : '⚠️ Failed to save direct transaction on server',
              });
              return false;
            }
          }),
          3000
        );
        if (!directCreateOk) return false;
      } else {
        syncCurrentLedger(currentContacts, updatedTxs, updatedWalletCash, updatedSettings, undefined, undefined, revertDirectRejection);
      }

      if (isDirectCashflow) {
        if (txData.flowType === 'INCOME') {
          showToast(
            isArabic
              ? `تم تسجيل العوائد بنجاح (+${formatted}) في رصيد الكاش`
              : `Income recorded successfully (+${formatted}) in cash balance`
          );
        } else {
          showToast(
            isArabic
              ? `تم تسجيل المصاريف بنجاح (-${formatted}) من رصيد الكاش`
              : `Expense recorded successfully (-${formatted}) from cash balance`
          );
        }
      } else {
        if (txData.flowType === 'YOU_PAID_THEM' || txData.signedAmount < 0) {
          showToast(
            isArabic
              ? `تم تسجيل دين مباشر لك بنجاح (-${formatted}) على ${txData.contactName}`
              : `Direct debt owed to you recorded successfully (-${formatted}) on ${txData.contactName}`
          );
        } else {
          showToast(
            isArabic
              ? `تم تسجيل دين مباشر عليك بنجاح (+${formatted}) لـ ${txData.contactName}`
              : `Direct debt you owe recorded successfully (+${formatted}) to ${txData.contactName}`
          );
        }
      }
    } else {
      syncCurrentLedger(currentContacts, updatedTxs, updatedWalletCash, updatedSettings, undefined, undefined, revertDirectRejection);
      showToast(
        isArabic
          ? `تم تسجيل المعاملة بنجاح: ${txData.contactName} (${formatted})`
          : `Transaction recorded successfully: ${txData.contactName} (${formatted})`
      );
    }
    return true;
  };

  const handleDeleteTransaction = async (id: string): Promise<{ ok: boolean; error?: string }> => {
    const baseTxs = transactionsRef.current || transactions;
    const baseContacts = contactsRef.current || contacts;
    const tx = baseTxs.find((t) => t.id === id);
    if (!tx) return { ok: false };

    if (isTransactionImmutableHistoryRecord(tx)) {
      const immutableErr = isArabic
        ? '⛔ هذا السجل التاريخي مقفل وموثق بشكل دائم ولا يمكن حذفه أو تعديله.'
        : '⛔ This historical record is permanently verified and locked and cannot be deleted or edited.';
      showToast(immutableErr);
      return { ok: false, error: immutableErr };
    }

    const delTxSt = String(tx.status || '').toUpperCase();
    const isClosedRejectedOrCancelled = isCancelledOrRejectedTransaction(tx);
    const isPendingApproval = delTxSt === 'PENDING_APPROVAL' || delTxSt === 'PENDING';
    const isReqOrBilateral = isRequestOrBilateralTransaction(tx);
    const isRequestCashflow = Boolean(
      tx.isRequestCashflow ||
      tx.requestCashflowKind ||
      (isReqOrBilateral && (tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE'))
    );

    if (!isClosedRejectedOrCancelled && isReqOrBilateral) {
      const blockedByPolicy = isTransactionDeleteDisabled(
        tx,
        (activeAccount.mode as string) !== 'LOCAL',
        authUser?.username || activeAccount?.username
      );
      if (blockedByPolicy) {
        const policyErr = isRequestCashflow
          ? (isArabic
              ? '⛔ لا يمكن حذف معاملات الطلب (العوائد أو المصاريف) بعد قبولها واعتمادها من الطرف الآخر ولا حتى بعد سدادها.'
              : '⛔ Request transactions (income or expense) cannot be deleted after acceptance and approval by the counterparty, not even after settlement.')
          : isPendingApproval
          ? (isArabic
              ? '⛔ لا يمكن حذف طلبات الطرف الآخر الواردة؛ يرجى قبول الطلب أو رفضه.'
              : '⛔ Cannot delete incoming peer requests; please accept or reject the request.')
          : (isArabic
              ? '⛔ لا يمكن حذف معاملات الطلبات المقبولة أو المنتهية نهائياً لحماية النزاهة المالية والحقوق.'
              : '⛔ Accepted or settled request transactions cannot be deleted to protect financial integrity and rights.');
        showToast(policyErr);
        return { ok: false, error: policyErr };
      }
    }

    const isPendingBilateralRequest = Boolean(
      authUser &&
      isPendingApproval &&
      isReqOrBilateral &&
      (tx.targetUsername || tx.senderUsername)
    );
    if (isPendingBilateralRequest) {
      handleOpenCancelTransactionModal(tx);
      return { ok: true };
    }

    const isDirect = !isReqOrBilateral && Boolean(
      !tx.isDirectDebt &&
      (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE')
    );
    const isDirectDebtOnly = !isReqOrBilateral && !isDirect;

    // Guard 3: Online network connectivity check (allow cancelling ONLY unsynced offline-queued direct txs offline)
    const isQueuedOfflineDirect = Boolean(
      (isDirect || isDirectDebtOnly) &&
      authUser?.id &&
      storageService.isTxQueuedInOfflineDirectOutbox(authUser.id, id)
    );
    const isOfflineNow = !isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (activeAccount.mode === 'ONLINE' && isOfflineNow && !isQueuedOfflineDirect) {
      const netErr = isArabic
        ? '⚠️ يتطلب وضع الأونلاين اتصالاً بالإنترنت (4G أو Wi-Fi) لحذف المعاملة ومزامنتها'
        : '⚠️ Online mode requires an internet connection (4G or Wi-Fi) to delete and sync the transaction';
      showToast(netErr);
      return { ok: false, error: netErr };
    }

    // Guard 4: Wallet Sufficiency Invariant (Strict Cash Deficit Prevention)
    // You cannot delete a direct inflow transaction or an unsettled borrowing direct debt if that cash was already spent!
    const walletCurr = settingsRef.current.walletCurrency || 'USD';
    const currentCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const delWalletCheck = computeDirectDeletionWalletCash({ tx, currentCash, walletCurrency: walletCurr });
    if (!delWalletCheck.allowed) {
      const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
      const formattedAmt = formatRawInCurrency(delWalletCheck.blockedAmount, walletCurr, isArabic);
      const formattedDeficit = formatRawInCurrency(delWalletCheck.deficitAmount, walletCurr, isArabic);
      const walletErr = isDirect
        ? (isArabic
            ? `⛔ لا يمكن حذف هذه العوائد (${formattedAmt}) لأن رصيد المحفظة المتبقي (${formattedCurrent}) غير كافٍ، وسيصبح الرصيد سالباً بعجز قدره (${formattedDeficit}). يرجى تعديل أو حذف المصاريف أولاً.`
            : `⛔ Cannot delete this income (${formattedAmt}) because remaining wallet balance (${formattedCurrent}) is insufficient, resulting in a deficit of (${formattedDeficit}). Please adjust or delete expenses first.`)
        : (isArabic
            ? `⛔ لا يمكن حذف هذه المعاملة (${formattedAmt}) لأن رصيد المحفظة المتبقي (${formattedCurrent}) غير كافٍ وسيصبح الرصيد سالباً بعجز قدره (${formattedDeficit}). يرجى تعديل أو حذف المصاريف أولاً.`
            : `⛔ Cannot delete this transaction (${formattedAmt}) because remaining wallet balance (${formattedCurrent}) is insufficient, resulting in a deficit of (${formattedDeficit}). Please adjust or delete expenses first.`);
      showToast(walletErr);
      return { ok: false, error: walletErr };
    }

    const isSettlementTx = Boolean(
      isSettlementTransaction(tx) ||
      tx.subType === 'SETTLEMENT' ||
      tx.id?.startsWith('tx-settle-') ||
      tx.debtTransactionId
    );

    const delTrackingAliases = Array.from(new Set([
      ...expandClientTxAliases(id),
      ...(!isSettlementTx && tx.originalTxId ? expandClientTxAliases(tx.originalTxId) : []),
      ...(isSettlementTx && tx.originalTxId && String(tx.originalTxId).startsWith('tx-settle-') ? expandClientTxAliases(tx.originalTxId) : []),
    ]));
    if (delTrackingAliases.some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }

    for (const da of delTrackingAliases) {
      deletedTxIdsRef.current.add(da);
      storageService.trackDeletedTransactionKey(da, activeAccount.id, activeAccount.mode);
    }

    // Direct Debt Deletion OR Pending/Rejected/Cancelled Bilateral Transaction Deletion
    if (!isDirect && (isDirectDebtOnly || isClosedRejectedOrCancelled || isPendingApproval)) {
      let nextCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
      let updatedSettings = settingsRef.current;
      // Settled debts or Pending/Rejected: No active un-repaid cash in wallet to reverse.
      const isPendingSenderOutflow = Boolean(
        tx.status === 'PENDING_APPROVAL' &&
        !tx.canceledBy &&
        !(tx.isDirectCashflow && !tx.isRequestCashflow) &&
        !tx.isDirectDebt &&
        !(tx.isRequestCashflow && Boolean(tx.dueDate)) &&
        !tx.debtTransactionId &&
        !tx.id?.startsWith('tx-settle-') &&
        tx.subType !== 'SETTLEMENT' &&
        !tx.id?.startsWith('tx_mirror_') &&
        (
          tx.flowType === 'YOU_PAID_THEM' ||
          tx.flowType === 'EXPENSE' ||
          tx.requestCashflowKind === 'EXPENSE' ||
          (tx.signedAmount || 0) < 0
        )
      );
      const isDebtSettledForCash = Boolean(
        tx.settled ||
        (tx as any).isSettled ||
        delTxSt === 'SETTLED' ||
        (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0)
      );
      if (isPendingSenderOutflow) {
        const pendingAmt = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
        const refundAmt = tx.originalCurrency && pendingAmt !== undefined
          ? convertForTransaction(tx, pendingAmt, tx.originalCurrency, walletCurr)
          : convertForTransaction(tx, pendingAmt, 'USD', walletCurr);
        nextCash = roundCurrencyAmount(nextCash + refundAmt, walletCurr);
        currentWalletCashRef.current = nextCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        storageService.saveWalletCash(nextCash, activeAccount.id, activeAccount.mode);
        updatedSettings = { ...settingsRef.current, currentWalletCash: nextCash };
        settingsRef.current = updatedSettings;
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        setSettings(updatedSettings);
      } else if (isDirectDebtOnly && !isDebtSettledForCash && !isClosedRejectedOrCancelled && !isPendingApproval) {
        const unrepaidAmt = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
        const txCashAmt = tx.originalCurrency && unrepaidAmt !== undefined
          ? convertForTransaction(tx, unrepaidAmt, tx.originalCurrency, walletCurr)
          : convertForTransaction(tx, unrepaidAmt, 'USD', walletCurr);

        if (tx.signedAmount > 0 || tx.flowType === 'THEY_GAVE_YOU') {
          // Reverse borrowed cash: subtract it from wallet
          nextCash = Math.max(0, roundCurrencyAmount(nextCash - txCashAmt, walletCurr));
        } else if (tx.signedAmount < 0 || tx.flowType === 'YOU_PAID_THEM') {
          // Reverse lent cash that was paid out: refund it back to wallet!
          nextCash = roundCurrencyAmount(nextCash + txCashAmt, walletCurr);
        }
        currentWalletCashRef.current = nextCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        storageService.saveWalletCash(nextCash, activeAccount.id, activeAccount.mode);
        updatedSettings = { ...settingsRef.current, currentWalletCash: nextCash };
        settingsRef.current = updatedSettings;
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        setSettings(updatedSettings);
      }
      // Remove local pending notifications and clear pendingSettlement on parent debt if cancelling a settlement request
      notificationService.removePendingNotifications(id, activeAccount.id);
      if (!isSettlementTx && tx.originalTxId) {
        notificationService.removePendingNotifications(tx.originalTxId, activeAccount.id);
      }

      const delAliasSet = new Set(delTrackingAliases);
      const targetDebtIdForSettle =
        tx.debtTransactionId ||
        (isSettlementTx && tx.originalTxId && !String(tx.originalTxId).startsWith('tx-settle-') ? tx.originalTxId : undefined);
      const targetDebtAliasSet = targetDebtIdForSettle ? new Set(expandClientTxAliases(targetDebtIdForSettle)) : null;
      const remainingTxs = baseTxs.filter((t) => {
        const tIsSettle =
          isSettlementTransaction(t) ||
          t.subType === 'SETTLEMENT' ||
          Boolean(t.id?.startsWith('tx-settle-')) ||
          Boolean(t.debtTransactionId);
        if (expandClientTxAliases(t.id).some((a) => delAliasSet.has(a))) return false;
        if (!tIsSettle && t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => delAliasSet.has(a))) return false;
        if (tIsSettle && t.originalTxId && String(t.originalTxId).startsWith('tx-settle-') && expandClientTxAliases(t.originalTxId).some((a) => delAliasSet.has(a))) return false;
        return true;
      }).map((t) => {
        const tIsSettle = isSettlementTransaction(t);
        if (!tIsSettle && t.pendingSettlement) {
          const matchesParentDebt = Boolean(
            targetDebtAliasSet &&
            (expandClientTxAliases(t.id).some((a) => targetDebtAliasSet.has(a)) ||
              (t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => targetDebtAliasSet.has(a))))
          );
          const matchesSettleRef = Boolean(
            t.pendingSettlement.settlementTxId &&
            expandClientTxAliases(t.pendingSettlement.settlementTxId).some((a) => delAliasSet.has(a))
          );
          if (matchesParentDebt || matchesSettleRef) {
            const { pendingSettlement: _removed, ...rest } = t;
            return rest as Transaction;
          }
        }
        return t;
      });
      transactionsRef.current = remainingTxs;
      const updatedContacts = recalculateContactBalances(baseContacts, remainingTxs);
      contactsRef.current = updatedContacts;
      setTransactions(remainingTxs);
      setContacts(updatedContacts);
      storageService.saveTransactions(remainingTxs, activeAccount.id, activeAccount.mode);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

      const showDeleteDebtToast = () => {
        showToast(
          isArabic
            ? (isClosedRejectedOrCancelled
                ? '✓ تم حذف المعاملة المرفوضة أو الملغاة من سجلك بنجاح'
                : tx.status === 'PENDING_APPROVAL'
                ? '✓ تم إلغاء طلب المعاملة المعلق بنجاح'
                : !tx.settled && (tx.signedAmount < 0 || tx.flowType === 'YOU_PAID_THEM')
                ? '✓ تم حذف معاملة الدين، واسترداد المبلغ لكاش المحفظة وتحديث رصيد جهة الاتصال'
                : !tx.settled && (tx.signedAmount > 0 || tx.flowType === 'THEY_GAVE_YOU')
                ? '✓ تم حذف معاملة الدين، وخصم المبلغ من كاش المحفظة وتحديث رصيد جهة الاتصال'
                : '✓ تم حذف المعاملة وتحديث السجل بنجاح')
            : (isClosedRejectedOrCancelled
                ? '✓ Rejected/cancelled transaction deleted from your log successfully'
                : tx.status === 'PENDING_APPROVAL'
                ? '✓ Pending transaction request cancelled successfully'
                : !tx.settled && (tx.signedAmount < 0 || tx.flowType === 'YOU_PAID_THEM')
                ? '✓ Debt transaction deleted, amount refunded to wallet cash, and contact balance updated'
                : !tx.settled && (tx.signedAmount > 0 || tx.flowType === 'THEY_GAVE_YOU')
                ? '✓ Debt transaction deleted, amount deducted from wallet cash, and contact balance updated'
                : '✓ Transaction deleted and log updated successfully')
        );
      };

      if (isQueuedOfflineDirect && authUser) {
        storageService.removeOfflineDirectOps(authUser.id, [id]);
        refreshOfflineDirectOutboxCount(authUser.id);
        showToast(
          isArabic
            ? '✓ تم إلغاء المعاملة المباشرة غير المرسلة وإرجاع الرصيد محلياً'
            : '✓ Cancelled queued offline direct transaction and restored local balance'
        );
        return { ok: true };
      }

      if (authUser && (activeAccount.mode === 'ONLINE' || isNetworkOnline)) {
        if (activeAccount.mode === 'ONLINE' && nextCash !== currentCash) {
          apiService.updateSessionUser({ walletCash: nextCash });
          saveRegisteredUser({ ...authUser, walletCash: nextCash });
        }
        const delDebtMutEpoch = activeAccountEpochRef.current;
        const prevDirectDebtDelTxsById = capturePreEditTxsMap(baseTxs, delAliasSet);
        const deleteDebtWalletDelta = nextCash - currentCash;
        const clientDelDebtKey = `del_${id}_${Date.now()}_${generateSecureIdSuffix(4)}`;
        const rollbackDirectDebtDelete = (errMsg?: string) => {
          if (delDebtMutEpoch !== activeAccountEpochRef.current) return;
          executeSurgicalDeleteRollback({
            delAliasesToRestore: delTrackingAliases,
            prevTxsById: prevDirectDebtDelTxsById,
            walletCashDeltaApplied: deleteDebtWalletDelta,
            errMsg,
            fallbackErrMsg: isArabic
              ? '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً'
              : '⚠️ Failed to delete transaction on server; local changes reverted',
          });
        };

        addInFlightTxAliases(delTrackingAliases);
        let deleteResult: { ok: boolean; error?: string } = { ok: false };
        try {
          deleteResult = await runTrackedMutation(() =>
            enqueueAccountTxMutation(delTrackingAliases, async (): Promise<{ ok: boolean; error?: string }> => {
              if (delDebtMutEpoch !== activeAccountEpochRef.current) return { ok: true };
              try {
                const delRes = await apiService.deleteDirectTransaction({
                  userId: authUser.id,
                  accountId: activeAccount.id,
                  username: authUser.username,
                  transactionId: id,
                  mode: activeAccount.mode,
                  idempotencyKey: clientDelDebtKey,
                });
                if (delDebtMutEpoch !== activeAccountEpochRef.current) return { ok: true };
                if (delRes && (delRes.accountDeleted || delRes.sessionRevoked)) {
                  forcedLogoutHandlerRef.current(delRes.error);
                  return { ok: false, error: delRes.error };
                }
                if (!delRes || !delRes.success) {
                  const errText = formatServerOrOfflineError(
                    delRes,
                    '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً',
                    '⚠️ Failed to delete transaction on server; local changes reverted'
                  );
                  rollbackDirectDebtDelete(errText);
                  return { ok: false, error: errText };
                }
                const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
                const resolvedCash =
                  isOnlyQueuedOp && typeof delRes?.walletCash === 'number'
                    ? delRes.walletCash
                    : (typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : nextCash);
                let resolvedSettings = settingsRef.current;
                if (isOnlyQueuedOp && typeof delRes?.walletCash === 'number' && delRes.walletCash !== currentWalletCashRef.current) {
                  resolvedSettings = { ...settingsRef.current, currentWalletCash: resolvedCash };
                  currentWalletCashRef.current = resolvedCash;
                  settingsRef.current = resolvedSettings;
                  setSettings(resolvedSettings);
                  storageService.saveSettings(resolvedSettings, activeAccount.id, activeAccount.mode);
                  storageService.saveWalletCash(resolvedCash, activeAccount.id, activeAccount.mode);
                  apiService.updateSessionUser({ walletCash: resolvedCash });
                  saveRegisteredUser({ ...authUser, walletCash: resolvedCash });
                }
                syncCurrentLedger(contactsRef.current, transactionsRef.current, resolvedCash, resolvedSettings, delTrackingAliases);
                showDeleteDebtToast();
                return { ok: true };
              } catch (err: any) {
                const errText = formatServerOrOfflineError(
                  err,
                  '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً',
                  '⚠️ Failed to delete transaction on server; local changes reverted'
                );
                rollbackDirectDebtDelete(errText);
                return { ok: false, error: errText };
              }
            })
          );
        } finally {
          removeInFlightTxAliases(delTrackingAliases);
        }
        return deleteResult;
      } else {
        syncCurrentLedger(contactsRef.current, transactionsRef.current, nextCash, updatedSettings, delTrackingAliases);
        showDeleteDebtToast();
        return { ok: true };
      }
    }

    // Direct Cashflow (Income / Expense)
    // Reverse the exact Wallet Cash impact of this Income / Expense
    let actualPaidOrCollected = 0;
    if (!tx.dueDate || tx.settled) {
      actualPaidOrCollected = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
    } else {
      const orig = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
      if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
        actualPaidOrCollected = tx.repaymentHistory.reduce((s, r) => s + (r.amount || 0), 0);
      } else if (Array.isArray(tx.repayments) && tx.repayments.length > 0) {
        actualPaidOrCollected = tx.repayments.reduce((s, r) => s + (r.amount || 0), 0);
      } else if (tx.remainingAmount !== undefined) {
        actualPaidOrCollected = Math.max(0, orig - tx.remainingAmount);
      }
    }

    const txCashAmt = actualPaidOrCollected > 0
      ? convertForTransaction(
          tx,
          actualPaidOrCollected,
          tx.originalCurrency || 'USD',
          walletCurr
        )
      : 0;
    const oldCashDelta = actualPaidOrCollected > 0
      ? ((tx.flowType === 'EXPENSE' || tx.signedAmount < 0) ? -txCashAmt : txCashAmt)
      : 0;
    const rawNextCash = currentCash - oldCashDelta;
    const updatedWalletCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
      ? Math.max(0, Math.round(rawNextCash))
      : Math.max(0, Math.round(rawNextCash * 100) / 100);
    const updatedSettings = { ...settingsRef.current, currentWalletCash: updatedWalletCash };
    currentWalletCashRef.current = updatedWalletCash;
    settingsRef.current = updatedSettings;
    lastLocalWalletCashMutationRef.current = Date.now();
    mutationCooldownUntilRef.current = Date.now() + 4000;

    const directDelAliasSet = new Set(delTrackingAliases);
    const updated = baseTxs.filter((t) => {
      if (expandClientTxAliases(t.id).some((a) => directDelAliasSet.has(a))) return false;
      if (t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => directDelAliasSet.has(a))) return false;
      return true;
    });
    transactionsRef.current = updated;
    const updatedContactsAfterDirect = recalculateContactBalances(baseContacts, updated);
    contactsRef.current = updatedContactsAfterDirect;
    setTransactions(updated);
    setContacts(updatedContactsAfterDirect);
    setSettings(updatedSettings);
    storageService.saveTransactions(updated, activeAccount.id, activeAccount.mode);
    storageService.saveContacts(updatedContactsAfterDirect, activeAccount.id, activeAccount.mode);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    const showDirectCfDeleteToast = () => {
      showToast(
        isArabic
          ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.isDirectCashflow && ((tx.signedAmount || 0) > 0 || tx.type === 'INCOME'))
              ? '✓ تم حذف معاملة العوائد وتعديل رصيد الكاش بنجاح'
              : '✓ تم حذف معاملة المصاريف وتعديل رصيد الكاش بنجاح')
          : (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.isDirectCashflow && ((tx.signedAmount || 0) > 0 || tx.type === 'INCOME'))
              ? '✓ Income transaction deleted and cash balance updated successfully'
              : '✓ Expense transaction deleted and cash balance updated successfully')
      );
    };

    if (isQueuedOfflineDirect && authUser) {
      storageService.removeOfflineDirectOps(authUser.id, [id]);
      refreshOfflineDirectOutboxCount(authUser.id);
      if (activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
      }
      showToast(
        isArabic
          ? '✓ تم إلغاء المعاملة المباشرة غير المرسلة وإرجاع الرصيد محلياً'
          : '✓ Cancelled queued offline direct transaction and restored local balance'
      );
      return { ok: true };
    }

    if (authUser && (activeAccount.mode === 'ONLINE' || isNetworkOnline)) {
      if (activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
      }
      const delCfMutEpoch = activeAccountEpochRef.current;
      const prevDirectCfDelTxsById = capturePreEditTxsMap(baseTxs, directDelAliasSet);
      const deleteCfWalletDelta = updatedWalletCash - currentCash;
      const clientDelCfKey = `del_${id}_${Date.now()}_${generateSecureIdSuffix(4)}`;
      const rollbackDirectCfDelete = (errMsg?: string) => {
        if (delCfMutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalDeleteRollback({
          delAliasesToRestore: delTrackingAliases,
          prevTxsById: prevDirectCfDelTxsById,
          walletCashDeltaApplied: deleteCfWalletDelta,
          errMsg,
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً'
            : '⚠️ Failed to delete transaction on server; local changes reverted',
        });
      };
      addInFlightTxAliases(delTrackingAliases);
      let directCfResult: { ok: boolean; error?: string } = { ok: false };
      try {
        directCfResult = await runTrackedMutation(() =>
          enqueueAccountTxMutation(delTrackingAliases, async (): Promise<{ ok: boolean; error?: string }> => {
            if (delCfMutEpoch !== activeAccountEpochRef.current) return { ok: true };
            try {
              const delRes = await apiService.deleteDirectTransaction({
                userId: authUser.id,
                accountId: activeAccount.id,
                username: authUser.username,
                transactionId: id,
                mode: activeAccount.mode,
                idempotencyKey: clientDelCfKey,
              });
              if (delCfMutEpoch !== activeAccountEpochRef.current) return { ok: true };
              if (delRes && (delRes.accountDeleted || delRes.sessionRevoked)) {
                forcedLogoutHandlerRef.current(delRes.error);
                return { ok: false, error: delRes.error };
              }
              if (!delRes || !delRes.success) {
                const errText = formatServerOrOfflineError(
                  delRes,
                  '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً',
                  '⚠️ Failed to delete transaction on server; local changes reverted'
                );
                rollbackDirectCfDelete(errText);
                return { ok: false, error: errText };
              }
              const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
              const resolvedCash =
                isOnlyQueuedOp && typeof delRes?.walletCash === 'number'
                  ? delRes.walletCash
                  : (typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : updatedWalletCash);
              let resolvedSettings = settingsRef.current;
              if (isOnlyQueuedOp && typeof delRes?.walletCash === 'number' && delRes.walletCash !== currentWalletCashRef.current) {
                resolvedSettings = { ...settingsRef.current, currentWalletCash: resolvedCash };
                currentWalletCashRef.current = resolvedCash;
                settingsRef.current = resolvedSettings;
                setSettings(resolvedSettings);
                storageService.saveSettings(resolvedSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(resolvedCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: resolvedCash });
                saveRegisteredUser({ ...authUser, walletCash: resolvedCash });
              }
              syncCurrentLedger(contactsRef.current || updatedContactsAfterDirect, transactionsRef.current || updated, resolvedCash, resolvedSettings, delTrackingAliases);
              showDirectCfDeleteToast();
              return { ok: true };
            } catch (err: any) {
              const errText = formatServerOrOfflineError(
                err,
                '⚠️ تعذر حذف المعاملة من السيرفر، تم التراجع محلياً',
                '⚠️ Failed to delete transaction on server; local changes reverted'
              );
              rollbackDirectCfDelete(errText);
              return { ok: false, error: errText };
            }
          })
        );
      } finally {
        removeInFlightTxAliases(delTrackingAliases);
      }
      return directCfResult;
    } else {
      syncCurrentLedger(updatedContactsAfterDirect, updated, updatedWalletCash, updatedSettings, delTrackingAliases);
      showDirectCfDeleteToast();
      return { ok: true };
    }
  };

  const handleQuickSettle = async (
    contact: Contact,
    netBalance: NetBalance,
    customAmount?: number,
    paymentMeta?: RepaymentPaymentMeta
  ): Promise<{ ok: boolean; error?: string }> => {
    const isOnline = activeAccount.mode === 'ONLINE';
    const isOfflineNow = !isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (isOnline && isOfflineNow) {
      const offlineMsg = isArabic
        ? '⚠️ يتطلب السداد وتصفية الديون اتصالاً بالإنترنت في الحساب الأونلاين. المعاملات المباشرة الجديدة فقط متاحة بدون إنترنت.'
        : '⚠️ Settling debts requires an internet connection in Online mode. Only adding new Direct transactions is available offline.';
      showToast(offlineMsg);
      return { ok: false, error: offlineMsg };
    }
    const isPeerFriend = isFriendContact(contact);
    const displayCurr: CurrencyCode = settings.currency || 'USD';
    const myUserClean = (authUser?.username || activeAccount.username || activeAccount.name || '').replace(/^@+/, '').trim().toLowerCase();

    // =========================================================================
    // 1. Strictly isolate active transactions for this contact without exception
    // =========================================================================
    const currentNetBaseTxs = transactionsRef.current || transactions;
    const currentNetBaseContacts = contactsRef.current || contacts;
    const contactActiveTxs = currentNetBaseTxs.filter((t) => {
      if (
        !t ||
        t.settled ||
        isTransactionImmutableHistoryRecord(t) ||
        t.status === 'REJECTED' ||
        t.status === 'CANCELLED' ||
        Boolean(t.canceledBy) ||
        t.status === 'PENDING_APPROVAL' ||
        t.pendingAmountModification?.status === 'PENDING' ||
        t.pendingSettlement?.status === 'PENDING'
      ) return false;
      const isMatch =
        isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
        isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id);
      if (!isMatch) return false;

      const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
      const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
      const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';

      return isRegularDebt || isDatedExpense || isDatedIncome;
    });

    const txsOwedToYou: Transaction[] = [];
    const txsYouOwe: Transaction[] = [];

    contactActiveTxs.forEach((t) => {
      const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
      const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
      const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, myUserClean);

      if (norm < 0 || isDatedIncome) {
        txsOwedToYou.push(t);
      } else {
        txsYouOwe.push(t);
      }
    });

    const sumUSD = (list: Transaction[]) => {
      const seen = new Set<string>();
      let sum = 0;
      for (const t of list) {
        const k = t.originalTxId || t.id;
        if (seen.has(k)) continue;
        seen.add(k);
        const curr = t.originalCurrency || 'USD';
        const orig = t.originalAmount !== undefined ? t.originalAmount : Math.abs(t.signedAmount || 0);
        const rem = typeof t.remainingAmount === 'number' ? t.remainingAmount : orig;
        sum += convertForTransaction(t, rem, curr, 'USD');
      }
      return sum;
    };

    const totalOwedToYouUSD = sumUSD(txsOwedToYou);
    const totalYouOweUSD = sumUSD(txsYouOwe);

    // =========================================================================
    // STAGE 1: MUTUAL INTERNAL OFFSET (المقاصة التبادلية وتنقيص المعاملات المتضادة)
    // If there are opposing transactions (owed to you vs you owe):
    // Offset transactions against each other properly without touching wallet cash!
    // And for online requests: without requiring counterparty approval!
    // =========================================================================
    const hasOpposingDebts = totalOwedToYouUSD > 0.005 && totalYouOweUSD > 0.005;

    if (hasOpposingDebts) {
      const prevTxsBeforeNetting = transactionsRef.current || transactions;
      const prevContactsBeforeNetting = contactsRef.current || contacts;
      const offsetUSD = Math.min(totalOwedToYouUSD, totalYouOweUSD);
      const nowIso = new Date().toISOString();
      const txUpdates = new Map<string, Transaction>();
      const offsetSettledIds: string[] = [];

      const applyOffset = (list: Transaction[], amountDeductUSD: number, isDebtYouOwe: boolean) => {
        let remDeductUSD = amountDeductUSD;
        const sorted = [...list].sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

        for (const t of sorted) {
          if (remDeductUSD <= 0.0001) break;
          const curr = t.originalCurrency || 'USD';
          const orig = t.originalAmount !== undefined ? t.originalAmount : Math.abs(t.signedAmount || 0);
          const curRem = typeof t.remainingAmount === 'number' ? t.remainingAmount : orig;
          const curRemUSD = convertForTransaction(t, curRem, curr, 'USD');
          if (curRemUSD <= 0) continue;

          const deductUSD = Math.min(remDeductUSD, curRemUSD);
          remDeductUSD = Math.max(0, remDeductUSD - deductUSD);
          const newRemUSD = Math.max(0, curRemUSD - deductUSD);
          const newRemOrig = roundCurrencyAmount(convertForTransaction(t, newRemUSD, 'USD', curr), curr);
          const isDone = newRemOrig <= 0.01;

          const deductOrig = roundCurrencyAmount(convertForTransaction(t, deductUSD, 'USD', curr), curr);

          offsetSettledIds.push(t.id);
          if (t.originalTxId && t.originalTxId !== t.id) {
            offsetSettledIds.push(t.originalTxId);
          }

          const history = Array.isArray(t.repaymentHistory) ? [...t.repaymentHistory] : [];
          history.push({
            repaymentId: `rep_offset_${Date.now()}_${generateSecureIdSuffix(6)}`,
            payerUsername: isDebtYouOwe ? activeAccount.name : contact.name,
            amount: deductOrig,
            paidAmount: deductOrig,
            paymentCurrency: curr,
            debtCurrency: curr,
            exchangeRate: 1,
            date: nowIso,
            note: isArabic
              ? (isDone
                  ? `مقاصة متضادة (${formatRawInCurrency(deductOrig, curr, isArabic)}) ✓`
                  : `خصم بمقاصة متضادة (${formatRawInCurrency(deductOrig, curr, isArabic)})`)
              : (isDone
                  ? `Counter offset (${formatRawInCurrency(deductOrig, curr, false)}) ✓`
                  : `Counter-offset deduction (${formatRawInCurrency(deductOrig, curr, false)})`),
          });

          const updatedT: Transaction = {
            ...t,
            originalAmount: orig,
            remainingAmount: isDone ? 0 : newRemOrig,
            settled: isDone,
            settledAt: isDone ? (t.settledAt || nowIso) : t.settledAt,
            repaymentHistory: history,
            updatedAt: nowIso,
          };
          if (isDone) {
            delete updatedT.pendingExtension;
            delete updatedT.pendingSettlement;
          }
          txUpdates.set(t.id, updatedT);
        }
      };

      applyOffset(txsYouOwe, offsetUSD, true);
      applyOffset(txsOwedToYou, offsetUSD, false);

      const updatedExistingTxs = currentNetBaseTxs.map((t) => txUpdates.get(t.id) || t);
      const dedupedUpdatedTxs = deduplicateLedgerTransactions(updatedExistingTxs);

      const remainingYouOwe = Math.max(0, totalYouOweUSD - offsetUSD);
      const remainingOwedToYou = Math.max(0, totalOwedToYouUSD - offsetUSD);
      const postNetUSD = Math.round((remainingYouOwe - remainingOwedToYou) * 100) / 100;
      const finalNet = Math.abs(postNetUSD) <= 0.01 ? 0 : postNetUSD;

      const updatedContacts = currentNetBaseContacts.map((c) => {
        const isTarget =
          isTransactionForContact({ ...c, signedAmount: 0 } as any, contact, authUser?.username, authUser?.id) ||
          (c.id ? c.id === contact.id : c.name.toLowerCase() === contact.name.toLowerCase());
        if (isTarget) {
          return {
            ...c,
            netBalanceUSD: finalNet,
            totalPaidUSD: (c.totalPaidUSD || 0) + offsetUSD,
            totalGivenUSD: (c.totalGivenUSD || 0) + offsetUSD,
          };
        }
        return c;
      });

      transactionsRef.current = dedupedUpdatedTxs;
      setTransactions(dedupedUpdatedTxs);
      storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);
      contactsRef.current = updatedContacts;
      setContacts(updatedContacts);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

      const allNettingStageTxs = [...txsYouOwe, ...txsOwedToYou];
      const nettingCurrencies = Array.from(
        new Set(allNettingStageTxs.map((t) => String(t.originalCurrency || 'USD').trim().toUpperCase()))
      );
      const fixedNonUsdNetCount = allNettingStageTxs.filter(
        (t) =>
          t.settlementRateType === 'FIXED_AT_CREATION' &&
          String(t.originalCurrency || 'USD').trim().toUpperCase() !== 'USD'
      ).length;
      const fixedNetRateSigs = new Set(
        allNettingStageTxs
          .filter((t) => t.settlementRateType === 'FIXED_AT_CREATION')
          .map((t) => {
            const c = String(t.originalCurrency || 'USD').trim().toUpperCase();
            return `${c}:${t.fixedRateFromUSD ?? t.fixedRatesFromUSD?.[c] ?? ''}`;
          })
      );
      const hasMixedNetRateBasis =
        (fixedNonUsdNetCount > 0 && fixedNonUsdNetCount < allNettingStageTxs.length) ||
        fixedNetRateSigs.size > 1;
      const nettingCurrencyParam =
        nettingCurrencies.length === 1 && !hasMixedNetRateBasis ? nettingCurrencies[0] : 'MULTI';

      const showNettingSuccessToast = () => {
        if (finalNet === 0) {
          showToast(
            isArabic
              ? '✓ تمت المقاصة التبادلية بنجاح وتصفية جميع المعاملات بالكامل (الرصيد 0.00)'
              : '✓ Mutual offset complete and all transactions settled in full (Balance 0.00)'
          );
        } else if (finalNet < 0) {
          const remDisplay = formatRawInCurrency(convertFromBase(Math.abs(finalNet), displayCurr), displayCurr, isArabic);
          showToast(
            isArabic
              ? `✓ تمت المقاصة وسداد المعاملات التي عليك بالكامل. يتبقى لك ${remDisplay} (اضغط تصفية مرة أخرى للتحصيل إلى المحفظة)`
              : `✓ Offset complete and debts on you paid in full. ${remDisplay} remains owed to you (Click Settle again to collect to wallet)`
          );
        } else {
          const remDisplay = formatRawInCurrency(convertFromBase(finalNet, displayCurr), displayCurr, isArabic);
          showToast(
            isArabic
              ? `✓ تمت المقاصة وسداد المعاملات التي لك بالكامل. يتبقى عليك ${remDisplay} (اضغط تصفية مرة أخرى للسداد من المحفظة)`
              : `✓ Offset complete and debts owed to you paid in full. You still owe ${remDisplay} (Click Settle again to pay from wallet)`
          );
        }
      };

      // CRITICAL: Wallet cash is NOT modified in Stage 1 mutual offset!
      if (isOnline && authUser && isPeerFriend) {
        const netMutEpoch = activeAccountEpochRef.current;
        const netWalletCashSnap = currentWalletCashRef.current ?? settingsRef.current.currentWalletCash ?? 0;
        const netSettingsSnap = settingsRef.current;
        const clientNettingId = `net_${Date.now()}_${generateSecureIdSuffix(6)}`;
        const netTxAliases = new Set<string>();
        for (const nt of allNettingStageTxs) {
          for (const a of buildEditTxAliases(nt)) netTxAliases.add(a);
        }
        for (const oid of offsetSettledIds) {
          for (const a of expandClientTxAliases(oid)) netTxAliases.add(a);
        }
        const prevNetTxsById = capturePreEditTxsMap(prevTxsBeforeNetting, netTxAliases);
        let nettingErrMsg: string | undefined;
        const rollbackNetting = (errMsg?: string) => {
          if (netMutEpoch !== activeAccountEpochRef.current) return;
          nettingErrMsg = formatServerOrOfflineError(
            errMsg,
            '⚠️ تعذر تأكيد المقاصة التبادلية في السيرفر، تم التراجع عن التحديث المحلي',
            '⚠️ Server rejected bilateral netting; local changes reverted'
          );
          executeSurgicalSettlementRollback({
            txAliases: netTxAliases,
            prevTxsById: prevNetTxsById,
            walletCashDeltaApplied: 0,
            errMsg,
            fallbackErrMsg: isArabic
              ? '⚠️ تعذر تأكيد المقاصة التبادلية في السيرفر، تم التراجع عن التحديث المحلي'
              : '⚠️ Server rejected bilateral netting; local changes reverted',
          });
        };
        addInFlightTxAliases(netTxAliases);
        let nettingOk = false;
        try {
          const netOutcome = await runTrackedMutation(() =>
            enqueueAccountTxMutation(netTxAliases, () => {
              if (netMutEpoch !== activeAccountEpochRef.current) {
                return Promise.resolve({ kind: 'COMMIT' as const, data: null });
              }
              return executeOptimisticMutationWithRollback({
                mutate: () => {
                  const peerUsernameFromNetting = (() => {
                    for (const d of allNettingStageTxs) {
                      const tU = cleanUsername(d?.targetUsername);
                      if (tU && tU !== myUserClean) return tU;
                      const sU = cleanUsername(d?.senderUsername);
                      if (sU && sU !== myUserClean) return sU;
                    }
                    return '';
                  })();
                  const nettingUserB =
                    resolveAuthenticContactUsername(contact) ||
                    peerUsernameFromNetting ||
                    resolveContactPeerUsername(contact);
                  return apiService.performBilateralNetting({
                    userA: authUser.username,
                    userB: nettingUserB,
                    currency: nettingCurrencyParam,
                    mode: activeAccount.mode,
                    debtTransactionIds: Array.from(new Set(offsetSettledIds)),
                    clientNettingId,
                    idempotencyKey: clientNettingId,
                  });
                },
                onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
                onRollback: (err) => rollbackNetting(err),
                onCommit: (_resCash, netRes) => {
                  if (netMutEpoch !== activeAccountEpochRef.current) return;
                  let committedTxs = transactionsRef.current || dedupedUpdatedTxs;
                  const srvUpdatedList = Array.isArray((netRes as any)?.updatedTransactions)
                    ? ((netRes as any).updatedTransactions as Transaction[])
                    : [];
                  if (srvUpdatedList.length > 0) {
                    const srvMap = new Map<string, Transaction>();
                    for (const stx of srvUpdatedList) {
                      for (const a of expandClientTxAliases(stx.id)) srvMap.set(a, stx);
                    }
                    committedTxs = committedTxs.map((lt) => {
                      const match = srvMap.get(lt.id);
                      return match ? { ...lt, ...match, signedAmount: lt.signedAmount } : lt;
                    });
                  }
                  committedTxs = deduplicateLedgerTransactions(committedTxs);
                  const committedContacts = recalculateContactBalances(contactsRef.current || updatedContacts, committedTxs);
                  transactionsRef.current = committedTxs;
                  contactsRef.current = committedContacts;
                  setTransactions(committedTxs);
                  setContacts(committedContacts);
                  storageService.saveTransactions(committedTxs, activeAccount.id, activeAccount.mode);
                  storageService.saveContacts(committedContacts, activeAccount.id, activeAccount.mode);
                  syncCurrentLedger(
                    committedContacts,
                    committedTxs,
                    typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : netWalletCashSnap,
                    settingsRef.current || netSettingsSnap
                  );
                  broadcastRealtimeSync();
                  showNettingSuccessToast();
                },
              });
            })
          );
          nettingOk = netOutcome.kind === 'COMMIT';
          if (!nettingOk && !nettingErrMsg) {
            nettingErrMsg = formatServerOrOfflineError(
              (netOutcome as any)?.error,
              '⚠️ تعذر تأكيد المقاصة التبادلية في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected bilateral netting; local changes reverted'
            );
          }
        } catch (err: any) {
          nettingOk = false;
          nettingErrMsg = formatServerOrOfflineError(
            err,
            '⚠️ تعذر تأكيد المقاصة التبادلية في السيرفر، تم التراجع عن التحديث المحلي',
            '⚠️ Server rejected bilateral netting; local changes reverted'
          );
        } finally {
          removeInFlightTxAliases(netTxAliases);
        }
        return nettingOk ? { ok: true } : { ok: false, error: nettingErrMsg };
      } else {
        syncCurrentLedger(updatedContacts, dedupedUpdatedTxs, currentWalletCashRef.current ?? settingsRef.current.currentWalletCash ?? 0, settingsRef.current);
        showNettingSuccessToast();
        return { ok: true };
      }
    }

    // =========================================================================
    // STAGE 2: CASH SETTLEMENT / FORMAL ONLINE SETTLEMENT REQUEST
    // Only one direction remains (all debts on you or all debts owed to you)
    // =========================================================================
    const absNetUSD = Math.abs(netBalance.netAmount);
    if (absNetUSD <= 0.01) return { ok: false };

    const stage2ActiveDebts = transactions.filter((t) => {
      if (!t || t.settled || t.status === 'REJECTED' || t.status === 'CANCELLED' || Boolean(t.canceledBy) || t.status === 'PENDING_APPROVAL') return false;
      if (t.isDirectCashflow && !t.isRequestCashflow) return false;
      if (isSettlementTransaction(t)) return false;
      const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isRequestCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
      const isDatedIncome = (t.flowType === 'INCOME' || (t.isRequestCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
      const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
      if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;
      return (
        isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
        isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)
      );
    });
    const singleContactRateTx =
      stage2ActiveDebts.length === 1 && stage2ActiveDebts[0]?.settlementRateType === 'FIXED_AT_CREATION'
        ? stage2ActiveDebts[0]
        : undefined;

    const rawMaxInDisplay = singleContactRateTx
      ? (singleContactRateTx.originalCurrency === displayCurr
          ? (singleContactRateTx.remainingAmount !== undefined
              ? singleContactRateTx.remainingAmount
              : Math.abs(singleContactRateTx.originalAmount || singleContactRateTx.signedAmount || 0))
          : convertForTransaction(singleContactRateTx, absNetUSD, 'USD', displayCurr))
      : convertFromBase(absNetUSD, displayCurr);
    const maxInDisplay = roundCurrencyAmount(rawMaxInDisplay, displayCurr);

    const enteredInDisplay = customAmount !== undefined && customAmount > 0 ? Number(customAmount) : maxInDisplay;
    if (enteredInDisplay < 0.05) {
      const minErr = isArabic ? '⛔ خطأ: لا يمكن سداد مبلغ أقل من 0.05 بأي عملة!' : '⛔ Error: Cannot settle less than 0.05 in any currency!';
      showToast(minErr);
      return { ok: false, error: minErr };
    }
    const epsilon = isZeroDecimalCurrency(displayCurr) ? 1 : 0.005;

    // Strict Overpayment Guard: Reject payment exceeding remaining net debt
    if (enteredInDisplay - maxInDisplay > epsilon) {
      const overErr = isArabic ? '⛔ خطأ: لا يمكن سداد مبلغ أكبر من الدين المتبقي!' : '⛔ Error: Cannot pay more than remaining debt!';
      showToast(overErr);
      return { ok: false, error: overErr };
    }

    const isPartial = maxInDisplay - enteredInDisplay > epsilon;
    if (isPartial) {
      const remainingInDisplay = Math.max(0, roundCurrencyAmount(maxInDisplay - enteredInDisplay, displayCurr));
      if (remainingInDisplay > 0 && remainingInDisplay < 0.05) {
        const remErr = isArabic ? '⛔ خطأ: لا يمكن أن يكون المبلغ المتبقي بعد السداد أقل من 0.05. يرجى سداد كامل المبلغ.' : '⛔ Error: Remaining debt after repayment cannot be less than 0.05. Please settle in full.';
        showToast(remErr);
        return { ok: false, error: remErr };
      }
    }
    const settleAmountInDisplay = isPartial ? enteredInDisplay : maxInDisplay;
    const settleAmountUSD = isPartial
      ? Math.round(convertForTransaction(singleContactRateTx, settleAmountInDisplay, displayCurr, 'USD') * 100) / 100
      : absNetUSD;

    const balancingSignedAmount = netBalance.netAmount > 0 ? -settleAmountUSD : settleAmountUSD;
    const isCreditor = netBalance.status === 'OWES_YOU';
    const isDebtor = netBalance.status === 'YOU_OWE';

    const isCrossCurrency = Boolean(
      paymentMeta &&
      paymentMeta.paidAmount > 0 &&
      paymentMeta.paymentCurrency &&
      paymentMeta.paymentCurrency !== displayCurr
    );
    const payAmtVal = isCrossCurrency ? paymentMeta!.paidAmount : settleAmountInDisplay;
    const payCurrVal = isCrossCurrency ? paymentMeta!.paymentCurrency : displayCurr;

    const walletCurr = settingsRef.current.walletCurrency || 'USD';
    const deltaInWallet = convertForTransaction(singleContactRateTx, isDebtor ? -settleAmountUSD : settleAmountUSD, 'USD', walletCurr);

    // =========================================================================
    // 2.A: Online Friend Settlement Request (BOTH Debtor and Creditor must request peer approval)
    // =========================================================================
    if (isOnline && isPeerFriend) {
      // Guard: If Debtor is initiating, Debtor must have sufficient cash in wallet!
      if (isDebtor) {
        const requiredCash = Math.abs(deltaInWallet);
        const currentCash = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (settingsRef.current.currentWalletCash ?? 0);
        if (currentCash - requiredCash < -0.001) {
          const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
          const formattedRequired = formatRawInCurrency(requiredCash, walletCurr, isArabic);
          const formattedDeficit = formatRawInCurrency(Math.abs(currentCash - requiredCash), walletCurr, isArabic);
          const walletErr = isArabic
            ? `⛔ لا يمكن إرسال طلب السداد بمبلغ (${formattedRequired}) لأن رصيد محفظتك (${formattedCurrent}) غير كافٍ، وسيصبح سالباً بعجز قدره (${formattedDeficit}). يرجى شحن المحفظة أولاً.`
            : `⛔ Cannot send settlement request of (${formattedRequired}) because your wallet balance (${formattedCurrent}) is insufficient and will become negative with a deficit of (${formattedDeficit}). Please top up wallet first.`;
          showToast(walletErr);
          return { ok: false, error: walletErr };
        }
      }

      const pendingSettlementTx = transactions.find(
        (t) =>
          (isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
           isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)) &&
          (t.pendingSettlement?.status === 'PENDING' ||
           (t.status === 'PENDING_APPROVAL' && (
             t.debtTransactionId ||
             (t.id && t.id.startsWith('tx-settle-')) ||
             (t.originalTxId && t.originalTxId.startsWith('tx-settle-')) ||
             t.subType === 'SETTLEMENT' ||
             (t.category === 'Loan & Repayment' && t.note && (t.note.includes('سداد') || t.note.includes('settle')))
           )))
      );
      if (pendingSettlementTx) {
        const myClean = (authUser?.username || activeAccount.name || '').replace(/^@+/, '').toLowerCase();
        const senderClean = (pendingSettlementTx.senderUsername || '').replace(/^@+/, '').toLowerCase();
        const isInitiatedByMe = senderClean === myClean;

        const pendErr = isArabic
          ? (isInitiatedByMe
              ? '⏳ يوجد طلب سداد معلق بالفعل أرسلته لهذا الصديق وبانتظار موافقته واعتماده. لا يمكن إرسال طلب سداد آخر حتى يتم البت فيه.'
              : '⏳ يوجد طلب سداد معلق بالفعل مرسل إليك من هذا الصديق وبانتظار موافقتك. لا يمكن إرسال طلب سداد جديد في نفس الوقت.')
          : (isInitiatedByMe
              ? '⏳ A pending settlement request you sent to this friend already exists and is awaiting their approval and confirmation. Cannot send another settlement request until it is resolved.'
              : '⏳ A pending settlement request sent to you by this friend already exists and is awaiting your approval. Cannot send a new settlement request at the same time.');
        showToast(pendErr);
        return { ok: false, error: pendErr };
      }

      const matchingDebts = transactions
        .filter((t) => {
          if (t.settled || t.isDirectDebt || t.status === 'REJECTED' || t.status === 'CANCELLED' || Boolean(t.canceledBy) || t.status === 'PENDING_APPROVAL') return false;
          if (t.isDirectCashflow && !t.isRequestCashflow) return false;
          const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isRequestCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
          const isDatedIncome = (t.flowType === 'INCOME' || (t.isRequestCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
          const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
          if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;

          return (
            (isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
              isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)) &&
            !t.id.startsWith('tx-settle-') &&
            !(t.originalTxId && t.originalTxId.startsWith('tx-settle-'))
          );
        })
        .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

      const debtsMatchingDirection = matchingDebts.filter((t) => {
        const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isRequestCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
        const isDatedIncome = (t.flowType === 'INCOME' || (t.isRequestCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
        const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
        if (isDebtor) {
          return isDatedExpense || (isRegularDebt && getNormalizedSignedAmount(t, authUser?.username) > 0);
        }
        return isDatedIncome || (isRegularDebt && getNormalizedSignedAmount(t, authUser?.username) < 0);
      });
      const candidatePool = debtsMatchingDirection.length > 0 ? debtsMatchingDirection : matchingDebts;
      const eligibleCandidates = candidatePool.filter(
        (d) => getSettlementRequestCountInLast24Hours(d, transactions) < 3
      );
      if (candidatePool.length > 0 && (eligibleCandidates.length === 0 || (!isPartial && eligibleCandidates.length < candidatePool.length))) {
        const limitErr = getUnifiedLimitReachedMessage(isArabic);
        showToast(limitErr);
        return { ok: false, error: limitErr };
      }
      const selectedClaimDebts: Transaction[] = [];
      if (!isPartial) {
        selectedClaimDebts.push(...eligibleCandidates);
      } else {
        let remClaimUSD = settleAmountUSD;
        for (const d of eligibleCandidates) {
          if (remClaimUSD <= 0.0001) break;
          const dOrig = d.originalAmount || Math.abs(d.signedAmount || 0);
          const dRem = typeof d.remainingAmount === 'number' ? d.remainingAmount : dOrig;
          const dCurr = (d.originalCurrency || 'USD') as CurrencyCode;
          const dRemUSD = convertForTransaction(d, dRem, dCurr, 'USD');
          if (dRemUSD <= 0) continue;
          selectedClaimDebts.push(d);
          remClaimUSD = Math.max(0, remClaimUSD - Math.min(remClaimUSD, dRemUSD));
        }
        if (selectedClaimDebts.length === 0 && eligibleCandidates[0]) {
          selectedClaimDebts.push(eligibleCandidates[0]);
        }
      }
      const candidateDebt = selectedClaimDebts[0] || eligibleCandidates[0] || candidatePool[0];
      const peerUsernameFromClaimDebts = (() => {
        for (const d of [...selectedClaimDebts, ...candidatePool, ...stage2ActiveDebts]) {
          const tU = cleanUsername(d?.targetUsername);
          if (tU && tU !== myUserClean) return tU;
          const sU = cleanUsername(d?.senderUsername);
          if (sU && sU !== myUserClean) return sU;
        }
        return '';
      })();
      const claimTargetUsername =
        resolveAuthenticContactUsername(contact) ||
        peerUsernameFromClaimDebts ||
        resolveContactPeerUsername(contact);
      const claimDebtIds = Array.from(
        new Set(
          selectedClaimDebts
            .flatMap((d) => [d.id, d.originalTxId])
            .filter((id): id is string => Boolean(id) && !id.startsWith('tx-settle-'))
        )
      );
      const candidateResetMs = candidateDebt?.settlementLimitResetAt
        ? new Date(candidateDebt.settlementLimitResetAt).getTime()
        : 0;
      const settleNowMs =
        !isNaN(candidateResetMs) && candidateResetMs >= Date.now() && candidateResetMs <= Date.now() + 5000
          ? candidateResetMs + 1
          : Date.now();
      const settleNowIso = new Date(settleNowMs).toISOString();

      const settlementTx: Transaction = {
        id: generateRandomTransactionId('tx-settle', transactions.map((t) => t.id)),
        originalTxId: candidateDebt?.originalTxId || candidateDebt?.id,
        debtTransactionId: candidateDebt?.id,
        ...(claimDebtIds.length > 0 ? { settledDebtIds: claimDebtIds } : {}),
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: balancingSignedAmount,
        originalAmount: payAmtVal,
        originalCurrency: payCurrVal,
        category: 'Loan & Repayment',
        note: isArabic
          ? (isPartial
              ? (isCrossCurrency
                  ? `طلب تأكيد سداد دفعة جزئية بقيمة ${payAmtVal} ${payCurrVal} (يعادل ${settleAmountInDisplay} ${displayCurr})`
                  : `طلب تأكيد سداد دفعة جزئية (${settleAmountInDisplay} ${displayCurr})`)
              : (isCrossCurrency
                  ? `طلب تأكيد سداد وتصفية كامل الدين (${payAmtVal} ${payCurrVal} = ${settleAmountInDisplay} ${displayCurr})`
                  : `طلب تأكيد سداد وتصفية كامل الدين (${settleAmountInDisplay} ${displayCurr})`))
          : (isPartial
              ? (isCrossCurrency
                  ? `Partial payment settlement confirmation request of ${payAmtVal} ${payCurrVal} (equiv. ${settleAmountInDisplay} ${displayCurr})`
                  : `Partial payment settlement confirmation request (${settleAmountInDisplay} ${displayCurr})`)
              : (isCrossCurrency
                  ? `Full debt payment and settlement confirmation request (${payAmtVal} ${payCurrVal} = ${settleAmountInDisplay} ${displayCurr})`
                  : `Full debt payment and settlement confirmation request (${settleAmountInDisplay} ${displayCurr})`)),
        date: settleNowIso,
        settled: false, // NOT settled until counterparty approves!
        flowType: isDebtor ? 'YOU_PAID_THEM' : 'THEY_GAVE_YOU',
        subType: isPartial ? 'SETTLEMENT' : 'FULL_SETTLEMENT',
        fullSettlement: !isPartial,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        initiatedBy: activeAccount.name,
        targetUsername: claimTargetUsername,
        senderUsername: authUser?.username,
        isImmutable: false,
        ...(selectedClaimDebts.length === 1 && candidateDebt?.settlementRateType ? { settlementRateType: candidateDebt.settlementRateType } : {}),
        ...(selectedClaimDebts.length === 1 && typeof candidateDebt?.fixedRateFromUSD === 'number' ? { fixedRateFromUSD: candidateDebt.fixedRateFromUSD } : {}),
        ...(selectedClaimDebts.length === 1 && candidateDebt?.fixedRatesFromUSD ? { fixedRatesFromUSD: { ...candidateDebt.fixedRatesFromUSD } } : {}),
        updatedAt: settleNowIso,
      };

      const currentTxsQuickSettle = transactionsRef.current || transactions;
      const prevTxsBeforeSettle = currentTxsQuickSettle;
      const updatedTxs = currentTxsQuickSettle.map((t) => {
        if (!isSettlementTransaction(t) && selectedClaimDebts.some((sd) => isSameDebt(t, sd))) {
          const nextSts = Array.isArray(t.settlementRequestTimestamps) ? [...t.settlementRequestTimestamps] : [];
          nextSts.push(settleNowIso);
          return {
            ...t,
            settlementRequestTimestamps: nextSts,
            pendingSettlement: {
              requestedBy: authUser?.username || activeAccount.name,
              requestedAmount: settleAmountInDisplay,
              paymentCurrency: payCurrVal,
              paidAmount: payAmtVal,
              exchangeRate: isCrossCurrency ? paymentMeta!.exchangeRate : 1,
              status: 'PENDING' as const,
              requestedAt: settleNowIso,
              settlementTxId: settlementTx.id,
              isPartial,
            },
            updatedAt: settleNowIso,
          };
        }
        return t;
      });

      const dedupedUpdatedTxs = deduplicateLedgerTransactions([settlementTx, ...updatedTxs]);
      transactionsRef.current = dedupedUpdatedTxs;
      setTransactions(dedupedUpdatedTxs);
      storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);

      const showClaimSentToast = () => {
        showToast(
          isArabic
            ? (isDebtor
                ? `تم إرسال طلب سداد إلى الدائن (${contact.name}) وبانتظار تأكيد استلامه للمبلغ`
                : `تم إرسال طلب تأكيد السداد إلى المدين (${contact.name}) وبانتظار موافقته على تسوية الدين`)
            : (isDebtor
                ? `Settlement request sent to creditor (${contact.name}) and awaiting their confirmation of receiving the amount`
                : `Settlement confirmation request sent to debtor (${contact.name}) and awaiting their approval to settle the debt`)
        );
      };

      if (authUser) {
        const claimMutEpoch = activeAccountEpochRef.current;
        const claimAliases = new Set<string>(buildEditTxAliases(settlementTx));
        for (const sd of selectedClaimDebts) {
          for (const a of buildEditTxAliases(sd)) claimAliases.add(a);
        }
        const prevClaimTxsById = capturePreEditTxsMap(prevTxsBeforeSettle, claimAliases);
        const removeClaimIds = new Set<string>(expandClientTxAliases(settlementTx.id));
        const rollbackClaimSettle = (errMsg?: string) => {
          if (claimMutEpoch !== activeAccountEpochRef.current) return;
          executeSurgicalSettlementRollback({
            txAliases: claimAliases,
            prevTxsById: prevClaimTxsById,
            removeTxIds: removeClaimIds,
            walletCashDeltaApplied: 0,
            errMsg,
            fallbackErrMsg: isArabic ? '⚠️ تعذر إرسال طلب السداد' : '⚠️ Failed to send settlement request',
          });
        };
        addInFlightTxAliases(claimAliases);
        let claimResult: { ok: boolean; error?: string } = { ok: false };
        try {
          claimResult = await runTrackedMutation(() =>
            enqueueAccountTxMutation(claimAliases, async (): Promise<{ ok: boolean; error?: string }> => {
              try {
                const res = await apiService.createOnlineTransaction({
                  senderUserId: authUser.id,
                  senderUsername: authUser.username,
                  senderName: activeAccount.name,
                  targetUsername: claimTargetUsername,
                  transaction: settlementTx,
                });
                if (claimMutEpoch !== activeAccountEpochRef.current) return { ok: true };
                if (res && (res.accountDeleted || res.sessionRevoked)) {
                  forcedLogoutHandlerRef.current(res.error);
                  return { ok: false, error: res.error };
                }
                if (!res || !res.success) {
                  const errText = formatServerOrOfflineError(
                    res,
                    '⚠️ تعذر إرسال طلب السداد',
                    '⚠️ Failed to send settlement request'
                  );
                  rollbackClaimSettle(errText);
                  return { ok: false, error: errText };
                }
                let latestTxs = transactionsRef.current || dedupedUpdatedTxs;
                const srvSettleTx = (res as any)?.transaction as Transaction | undefined;
                if (srvSettleTx?.id) {
                  latestTxs = deduplicateLedgerTransactions(
                    latestTxs.map((lt) =>
                      lt.id === settlementTx.id || lt.id === srvSettleTx.id
                        ? { ...lt, ...srvSettleTx, signedAmount: lt.signedAmount }
                        : lt
                    )
                  );
                  transactionsRef.current = latestTxs;
                  setTransactions(latestTxs);
                  storageService.saveTransactions(latestTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current || contacts, latestTxs);
                broadcastRealtimeSync();
                showClaimSentToast();
                return { ok: true };
              } catch (err: any) {
                const errText = formatServerOrOfflineError(
                  err,
                  '⚠️ تعذر إرسال طلب السداد',
                  '⚠️ Failed to send settlement request'
                );
                rollbackClaimSettle(errText);
                return { ok: false, error: errText };
              }
            })
          );
        } finally {
          removeInFlightTxAliases(claimAliases);
        }
        return claimResult;
      } else {
        syncCurrentLedger(contactsRef.current || contacts, dedupedUpdatedTxs);
        showClaimSentToast();
        return { ok: true };
      }
    }

    // =========================================================================
    // 2.B: Direct Debts / Local Contacts / Creditor Cash Inflow
    // =========================================================================
    if (!isPeerFriend) {
      const preCheckDirectDebts = transactions.filter((t) => {
        if (
          !t ||
          t.settled ||
          isTransactionImmutableHistoryRecord(t) ||
          t.status === 'REJECTED' ||
          t.status === 'CANCELLED' ||
          Boolean(t.canceledBy) ||
          t.status === 'PENDING_APPROVAL' ||
          t.pendingAmountModification?.status === 'PENDING' ||
          isSettlementTransaction(t)
        ) return false;
        if (t.isDirectCashflow && !t.isRequestCashflow) return false;
        const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
        const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
        const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
        if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;
        return (
          isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
          isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)
        );
      });
      if (preCheckDirectDebts.length > 0) {
        if (!isPartial) {
          if (preCheckDirectDebts.some((d) => isDirectTransactionForLimits(d) && isDirectSettlementLimitReachedInLast24Hours(d))) {
            const limitErr = getUnifiedLimitReachedMessage(isArabic);
            showToast(limitErr);
            return { ok: false, error: limitErr };
          }
        } else {
          const preDirectional = preCheckDirectDebts.filter((t) => {
            const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
            const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
            const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, authUser?.username);
            if (isDebtor) return norm > 0;
            if (isCreditor) return norm < 0;
            return true;
          });
          const preCandidates = preDirectional.length > 0 ? preDirectional : preCheckDirectDebts;
          const eligiblePre = preCandidates.filter(
            (d) => !(isDirectTransactionForLimits(d) && isDirectSettlementLimitReachedInLast24Hours(d))
          );
          if (eligiblePre.length === 0) {
            const limitErr = getUnifiedLimitReachedMessage(isArabic);
            showToast(limitErr);
            return { ok: false, error: limitErr };
          }
        }
      }
    }

    // Guard: Debtor settling debt requires sufficient cash in wallet!
    if (isDebtor && deltaInWallet < 0) {
      const requiredCash = Math.abs(deltaInWallet);
      const currentCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
      if (currentCash - requiredCash < -0.001) {
        const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
        const formattedRequired = formatRawInCurrency(requiredCash, walletCurr, isArabic);
        const formattedDeficit = formatRawInCurrency(Math.abs(currentCash - requiredCash), walletCurr, isArabic);
        const deficitErr = isArabic
          ? `⛔ لا يمكن سداد الدين بمبلغ (${formattedRequired}) لأن رصيد محفظتك المتبقي (${formattedCurrent}) غير كافٍ، وسيصبح الرصيد سالباً بعجز قدره (${formattedDeficit}). يرجى إضافة عوائد للمحفظة أولاً.`
          : `⛔ Cannot settle debt of (${formattedRequired}) because your remaining wallet balance (${formattedCurrent}) is insufficient, resulting in a deficit of (${formattedDeficit}). Please add income to your wallet first.`;
        showToast(deficitErr);
        return { ok: false, error: deficitErr };
      }
    }

    const prevContactsBeforeSettle = contactsRef.current || contacts;
    const prevTxsBeforeSettleB = transactionsRef.current || transactions;
    const prevWalletCashBeforeSettle = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const prevSettingsBeforeSettle = settingsRef.current;

    const updatedContacts = contacts.map((c) => {
      const isTargetContact = contact.id ? c.id === contact.id : c.name.toLowerCase() === contact.name.toLowerCase();
      if (isTargetContact) {
        const nextNetUSD = isPartial
          ? Math.round(((c.netBalanceUSD || 0) + balancingSignedAmount) * 100) / 100
          : 0;
        return {
          ...c,
          netBalanceUSD: Math.abs(nextNetUSD) <= 0.01 ? 0 : nextNetUSD,
          totalPaidUSD: balancingSignedAmount < 0 ? (c.totalPaidUSD || 0) + Math.abs(balancingSignedAmount) : (c.totalPaidUSD || 0),
          totalGivenUSD: balancingSignedAmount > 0 ? (c.totalGivenUSD || 0) + balancingSignedAmount : (c.totalGivenUSD || 0),
        };
      }
      return c;
    });

    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    const baseWalletCashQuick = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const activeWalletCurrQuick = settingsRef.current.walletCurrency || 'USD';
    const isZeroDecWalletQuick = ['LBP', 'IQD', 'JPY', 'IRR'].includes(activeWalletCurrQuick);
    const rawUpdatedQuick = baseWalletCashQuick + deltaInWallet;
    const updatedWalletCash = isZeroDecWalletQuick ? Math.round(rawUpdatedQuick) : Math.round(rawUpdatedQuick * 100) / 100;
    const updatedSettings = { ...settingsRef.current, currentWalletCash: updatedWalletCash };
    currentWalletCashRef.current = updatedWalletCash;
    if (deltaInWallet !== 0) {
      lastLocalWalletCashMutationRef.current = Date.now();
      mutationCooldownUntilRef.current = Date.now() + 4000;
    }
    settingsRef.current = updatedSettings;
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    const nowIso = new Date().toISOString();
    let remainingRepayUSD = settleAmountUSD;
    const settledDebtIds: string[] = [];
    const txUpdatesMap = new Map<string, Transaction>();

    if (!isPartial) {
      // Settle all remaining confirmed open debt and dated obligations for this contact in full
      const fullSettleTargets = transactions.filter((t) => {
        if (
          !t ||
          t.settled ||
          isTransactionImmutableHistoryRecord(t) ||
          t.status === 'REJECTED' ||
          t.status === 'CANCELLED' ||
          Boolean(t.canceledBy) ||
          t.status === 'PENDING_APPROVAL' ||
          t.pendingAmountModification?.status === 'PENDING' ||
          isSettlementTransaction(t)
        ) return false;
        if (t.isDirectCashflow && !t.isRequestCashflow) return false;
        const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
        const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
        const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
        if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;

        return (
          isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
          isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)
        );
      });

      const fullSettleWeightsUSD = fullSettleTargets.map((t) => {
        const origAmt = t.originalAmount || Math.abs(t.signedAmount || 0);
        const curRem = typeof t.remainingAmount === 'number' ? t.remainingAmount : origAmt;
        return convertForTransaction(t, curRem, (t.originalCurrency || 'USD') as CurrencyCode, 'USD');
      });
      const totalFullSettleUSD = fullSettleWeightsUSD.reduce((sum, w) => sum + w, 0);
      let allocatedFullCrossPaid = 0;

      fullSettleTargets.forEach((t, idx) => {
        if (t.id) settledDebtIds.push(t.id);
        if (t.originalTxId && !t.originalTxId.startsWith('tx-settle-')) settledDebtIds.push(t.originalTxId);
        const origAmt = t.originalAmount || Math.abs(t.signedAmount || 0);
        const curRem = typeof t.remainingAmount === 'number' ? t.remainingAmount : origAmt;
        const actualDebtCurr = t.originalCurrency || displayCurr;
        const isTxCross = Boolean(
          paymentMeta &&
          paymentMeta.paidAmount > 0 &&
          paymentMeta.paymentCurrency &&
          paymentMeta.paymentCurrency !== actualDebtCurr
        );
        const actualPayCurr = isTxCross ? paymentMeta!.paymentCurrency : actualDebtCurr;
        let actualPaidAmt = curRem;
        if (isTxCross && paymentMeta) {
          if (fullSettleTargets.length <= 1 || totalFullSettleUSD <= 0) {
            actualPaidAmt = paymentMeta.paidAmount;
          } else if (idx === fullSettleTargets.length - 1) {
            actualPaidAmt = Math.max(0, roundCurrencyAmount(paymentMeta.paidAmount - allocatedFullCrossPaid, actualPayCurr));
          } else {
            actualPaidAmt = roundCurrencyAmount(
              (paymentMeta.paidAmount * fullSettleWeightsUSD[idx]) / totalFullSettleUSD,
              actualPayCurr
            );
            allocatedFullCrossPaid += actualPaidAmt;
          }
        }

        const history = Array.isArray(t.repaymentHistory) ? [...t.repaymentHistory] : [];
        history.push({
          repaymentId: `rep_${Date.now()}_${generateSecureIdSuffix(6)}`,
          payerUsername: t.signedAmount > 0 ? activeAccount.name : contact.name,
          amount: curRem,
          paidAmount: actualPaidAmt,
          paymentCurrency: actualPayCurr,
          debtCurrency: actualDebtCurr,
          exchangeRate: isTxCross ? (actualPaidAmt > 0 ? curRem / actualPaidAmt : paymentMeta!.exchangeRate) : 1,
          date: nowIso,
          note: isArabic
            ? (isTxCross
                ? `سداد وتصفية كامل الدين (${actualPaidAmt} ${actualPayCurr} = ${curRem} ${actualDebtCurr}) ✓`
                : 'سداد وتصفية كامل الدين ✓')
            : (isTxCross
                ? `Full debt payment and settlement (${actualPaidAmt} ${actualPayCurr} = ${curRem} ${actualDebtCurr}) ✓`
                : 'Full debt payment and settlement ✓'),
        });

        const updatedT: Transaction = {
          ...t,
          originalAmount: origAmt,
          remainingAmount: 0,
          settled: true,
          settledAt: t.settledAt || nowIso,
          repaymentHistory: history,
          updatedAt: nowIso,
        };
        delete updatedT.pendingExtension;
        delete updatedT.pendingSettlement;
        txUpdatesMap.set(t.id, updatedT);
      });
    } else {
      // Partial Settlement:
      const matchingDebts = transactions.filter((t) => {
        if (
          !t ||
          t.settled ||
          isTransactionImmutableHistoryRecord(t) ||
          t.status === 'REJECTED' ||
          t.status === 'CANCELLED' ||
          Boolean(t.canceledBy) ||
          t.status === 'PENDING_APPROVAL' ||
          t.pendingAmountModification?.status === 'PENDING' ||
          isSettlementTransaction(t)
        ) return false;
        if (t.isDirectCashflow && !t.isRequestCashflow) return false;
        const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
        const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
        const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
        if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;

        return (
          isTransactionForContact(t, contact, authUser?.username, authUser?.id) ||
          isTransactionAssociatedWithContact(t, contact, authUser?.username, authUser?.id)
        );
      });

      const directionalDebts = matchingDebts.filter((t) => {
        const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
        const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
        const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, authUser?.username);
        if (isDebtor) return norm > 0;
        if (isCreditor) return norm < 0;
        return true;
      });

      const candidatesToProcess = (directionalDebts.length > 0 ? directionalDebts : matchingDebts)
        .filter((t) => isPeerFriend || !(isDirectTransactionForLimits(t) && isDirectSettlementLimitReachedInLast24Hours(t)))
        .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

      const partialAllocations: Array<{
        t: Transaction;
        origAmt: number;
        tCurr: CurrencyCode;
        payThisUSD: number;
        payThisOrig: number;
        newRemOrig: number;
        isDone: boolean;
      }> = [];

      for (const t of candidatesToProcess) {
        if (remainingRepayUSD <= 0) break;
        const origAmt = t.originalAmount || Math.abs(t.signedAmount || 0);
        const curRem = typeof t.remainingAmount === 'number' ? t.remainingAmount : origAmt;
        const tCurr = (t.originalCurrency || 'USD') as CurrencyCode;
        const curRemUSD = convertForTransaction(t, curRem, tCurr, 'USD');
        if (curRemUSD <= 0) continue;

        const payThisUSD = Math.min(remainingRepayUSD, curRemUSD);
        remainingRepayUSD = Math.max(0, remainingRepayUSD - payThisUSD);
        const newRemUSD = Math.max(0, curRemUSD - payThisUSD);
        const newRemOrig = roundCurrencyAmount(convertForTransaction(t, newRemUSD, 'USD', tCurr), tCurr);
        const isDone = newRemOrig <= 0.01;
        const payThisOrig = roundCurrencyAmount(convertForTransaction(t, payThisUSD, 'USD', tCurr), tCurr);

        partialAllocations.push({ t, origAmt, tCurr, payThisUSD, payThisOrig, newRemOrig, isDone });
      }

      const totalAllocatedUSD = partialAllocations.reduce((sum, a) => sum + a.payThisUSD, 0);
      let allocatedPartialCrossPaid = 0;

      partialAllocations.forEach(({ t, origAmt, payThisUSD, payThisOrig, newRemOrig, isDone }, idx) => {
        if (t.id) settledDebtIds.push(t.id);
        if (t.originalTxId && !t.originalTxId.startsWith('tx-settle-')) settledDebtIds.push(t.originalTxId);

        const actualDebtCurr = t.originalCurrency || displayCurr;
        const isTxCross = Boolean(
          paymentMeta &&
          paymentMeta.paidAmount > 0 &&
          paymentMeta.paymentCurrency &&
          paymentMeta.paymentCurrency !== actualDebtCurr
        );
        const actualPayCurr = isTxCross ? paymentMeta!.paymentCurrency : actualDebtCurr;
        let actualPaidAmt = payThisOrig;
        if (isTxCross && paymentMeta) {
          if (partialAllocations.length <= 1 || totalAllocatedUSD <= 0) {
            actualPaidAmt = paymentMeta.paidAmount;
          } else if (idx === partialAllocations.length - 1) {
            actualPaidAmt = Math.max(0, roundCurrencyAmount(paymentMeta.paidAmount - allocatedPartialCrossPaid, actualPayCurr));
          } else {
            actualPaidAmt = roundCurrencyAmount(
              (paymentMeta.paidAmount * payThisUSD) / totalAllocatedUSD,
              actualPayCurr
            );
            allocatedPartialCrossPaid += actualPaidAmt;
          }
        }

        const history = Array.isArray(t.repaymentHistory) ? [...t.repaymentHistory] : [];
        history.push({
          repaymentId: `rep_${Date.now()}_${generateSecureIdSuffix(6)}`,
          payerUsername: isDebtor ? activeAccount.name : contact.name,
          amount: payThisOrig,
          paidAmount: actualPaidAmt,
          paymentCurrency: actualPayCurr,
          debtCurrency: actualDebtCurr,
          exchangeRate: isTxCross ? (actualPaidAmt > 0 ? payThisOrig / actualPaidAmt : paymentMeta!.exchangeRate) : 1,
          date: nowIso,
          note: isDone
            ? (isArabic
                ? (isTxCross
                    ? `سداد وتصفية كامل الدين (${actualPaidAmt} ${actualPayCurr} = ${payThisOrig} ${actualDebtCurr}) ✓`
                    : 'سداد وتصفية كامل الدين ✓')
                : (isTxCross
                    ? `Full debt payment and settlement (${actualPaidAmt} ${actualPayCurr} = ${payThisOrig} ${actualDebtCurr}) ✓`
                    : 'Full debt payment and settlement ✓'))
            : (isArabic
                ? (isTxCross
                    ? `سداد دفعة جزئية بقيمة ${actualPaidAmt} ${actualPayCurr} (يعادل ${payThisOrig} ${actualDebtCurr})`
                    : `سداد دفعة جزئية بقيمة ${payThisOrig} ${actualDebtCurr}`)
                : (isTxCross
                    ? `Partial payment of ${actualPaidAmt} ${actualPayCurr} (equiv. ${payThisOrig} ${actualDebtCurr})`
                    : `Partial payment of ${payThisOrig} ${actualDebtCurr}`)),
        });

        const updatedT: Transaction = {
          ...t,
          originalAmount: origAmt,
          remainingAmount: isDone ? 0 : newRemOrig,
          settled: isDone,
          settledAt: isDone ? (t.settledAt || nowIso) : t.settledAt,
          repaymentHistory: history,
          updatedAt: nowIso,
        };
        if (isDone) {
          delete updatedT.pendingExtension;
        }
        delete updatedT.pendingSettlement;
        txUpdatesMap.set(t.id, updatedT);
      });
    }

    const updatedExistingTxs = transactions.map((t) => txUpdatesMap.get(t.id) || t);

    const updated = deduplicateLedgerTransactions(updatedExistingTxs);
    transactionsRef.current = updated;
    setTransactions(updated);
    storageService.saveTransactions(updated, activeAccount.id, activeAccount.mode);

    const showQuickSettleSuccessToast = () => {
      showToast(
        isArabic
          ? (isPartial
              ? `✓ تم تسجيل الدفعة الجزئية (${settleAmountInDisplay} ${displayCurr}) مع ${contact.name}`
              : `تم تأكيد استلام المبلغ وتصفية الحساب مع ${contact.name}! الرصيد 0.00 ✓`)
          : (isPartial
              ? `✓ Partial payment (${settleAmountInDisplay} ${displayCurr}) recorded with ${contact.name}`
              : `Payment receipt confirmed and account settled with ${contact.name}! Balance 0.00 ✓`)
      );
    };

    if (isOnline && authUser) {
      apiService.updateSessionUser({ walletCash: updatedWalletCash });
      saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });

      const multiMutEpoch = activeAccountEpochRef.current;
      const multiAliases = new Set<string>();
      for (const utx of txUpdatesMap.values()) {
        for (const a of buildEditTxAliases(utx)) multiAliases.add(a);
      }
      for (const sdId of settledDebtIds) {
        if (!sdId) continue;
        for (const a of expandClientTxAliases(sdId)) multiAliases.add(a);
      }
      const prevMultiTxsById = capturePreEditTxsMap(prevTxsBeforeSettleB, multiAliases);
      const multiWalletDelta = updatedWalletCash - prevWalletCashBeforeSettle;

      if (isPeerFriend) {
        const clientMultiSettleId = `ms_${Date.now()}_${generateSecureIdSuffix(6)}`;
        let multiErrMsg: string | undefined;
        const rollbackMultiSettle = (errMsg?: string) => {
          if (multiMutEpoch !== activeAccountEpochRef.current) return;
          multiErrMsg = formatServerOrOfflineError(
            errMsg,
            '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
            '⚠️ Server rejected debt settlement; local changes reverted'
          );
          executeSurgicalSettlementRollback({
            txAliases: multiAliases,
            prevTxsById: prevMultiTxsById,
            walletCashDeltaApplied: multiWalletDelta,
            errMsg,
            fallbackErrMsg: isArabic
              ? '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي'
              : '⚠️ Server rejected debt settlement; local changes reverted',
          });
        };

        addInFlightTxAliases(multiAliases);
        let multiOk = false;
        try {
          const multiOutcome = await runTrackedMutation(() =>
            enqueueAccountTxMutation(multiAliases, () => {
              if (multiMutEpoch !== activeAccountEpochRef.current) {
                return Promise.resolve({ kind: 'COMMIT' as const, data: null });
              }
              return executeOptimisticMutationWithRollback({
                mutate: () => {
                  const peerUsernameFromUpdates = (() => {
                    for (const utx of txUpdatesMap.values()) {
                      const tU = cleanUsername(utx.targetUsername);
                      if (tU && tU !== myUserClean) return tU;
                      const sU = cleanUsername(utx.senderUsername);
                      if (sU && sU !== myUserClean) return sU;
                    }
                    return '';
                  })();
                  const peerUsername =
                    resolveAuthenticContactUsername(contact) ||
                    peerUsernameFromUpdates ||
                    resolveContactPeerUsername(contact);
                  const uniqueSettledDebtIds = Array.from(new Set(settledDebtIds.filter(Boolean)));
                  return apiService.settleMultiDebtOnline({
                    payerUsername: isDebtor ? authUser.username : peerUsername,
                    recipientUsername: isDebtor ? peerUsername : authUser.username,
                    paymentAmount: payAmtVal,
                    currency: payCurrVal,
                    debtTransactionIds: uniqueSettledDebtIds.length > 0 ? uniqueSettledDebtIds : undefined,
                    clientMultiSettleId,
                    idempotencyKey: clientMultiSettleId,
                  });
                },
                onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
                onRollback: (err) => rollbackMultiSettle(err),
                onCommit: () => {
                  if (multiMutEpoch !== activeAccountEpochRef.current) return;
                  syncCurrentLedger(
                    contactsRef.current || updatedContacts,
                    transactionsRef.current || updated,
                    currentWalletCashRef.current ?? updatedWalletCash,
                    settingsRef.current || updatedSettings
                  );
                  broadcastRealtimeSync();
                  showQuickSettleSuccessToast();
                },
              });
            })
          );
          multiOk = multiOutcome.kind === 'COMMIT';
          if (!multiOk && !multiErrMsg) {
            multiErrMsg = formatServerOrOfflineError(
              (multiOutcome as any)?.error,
              '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected debt settlement; local changes reverted'
            );
          }
        } catch (err: any) {
          multiOk = false;
          multiErrMsg = formatServerOrOfflineError(
            err,
            '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
            '⚠️ Server rejected debt settlement; local changes reverted'
          );
        } finally {
          removeInFlightTxAliases(multiAliases);
        }
        return multiOk ? { ok: true } : { ok: false, error: multiErrMsg };
      } else {
        const directSettlements = Array.from(txUpdatesMap.values()).map((updTx) => {
          const lastRep = Array.isArray(updTx.repaymentHistory) && updTx.repaymentHistory.length > 0
            ? updTx.repaymentHistory[updTx.repaymentHistory.length - 1]
            : undefined;
          return {
            transactionId: updTx.id,
            debtAmount: lastRep?.amount,
            paymentAmount: lastRep?.paidAmount,
            paymentCurrency: lastRep?.paymentCurrency,
            exchangeRate: lastRep?.exchangeRate,
            clientRepaymentId: lastRep?.repaymentId,
            note: lastRep?.note,
          };
        });
        if (directSettlements.length > 0) {
          let directMultiErrMsg: string | undefined;
          const rollbackDirectMultiSettle = (errMsg?: string) => {
            if (multiMutEpoch !== activeAccountEpochRef.current) return;
            directMultiErrMsg = formatServerOrOfflineError(
              errMsg,
              '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected debt settlement; local changes reverted'
            );
            executeSurgicalSettlementRollback({
              txAliases: multiAliases,
              prevTxsById: prevMultiTxsById,
              walletCashDeltaApplied: multiWalletDelta,
              errMsg,
              fallbackErrMsg: isArabic
                ? '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي'
                : '⚠️ Server rejected debt settlement; local changes reverted',
            });
          };

          addInFlightTxAliases(multiAliases);
          let directMultiOk = false;
          try {
            const directOutcome = await runTrackedMutation(() =>
              enqueueAccountTxMutation(multiAliases, () => {
                if (multiMutEpoch !== activeAccountEpochRef.current) {
                  return Promise.resolve({ kind: 'COMMIT' as const, data: null });
                }
                return executeOptimisticMutationWithRollback({
                  mutate: () =>
                    apiService.settleDirectTransaction({
                      userId: authUser.id,
                      accountId: activeAccount.id,
                      username: authUser.username,
                      settlements: directSettlements,
                      mode: activeAccount.mode,
                    }),
                  onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
                  onRollback: (err) => rollbackDirectMultiSettle(err),
                  onCommit: (resWalletCash) => {
                    if (multiMutEpoch !== activeAccountEpochRef.current) return;
                    const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
                    const optimisticCashNow =
                      typeof currentWalletCashRef.current === 'number'
                        ? currentWalletCashRef.current
                        : updatedWalletCash;
                    let finalCash = optimisticCashNow;
                    let nextSettleSettings = settingsRef.current || updatedSettings;
                    if (isOnlyQueuedOp) {
                      const { serverCash } = resolveAuthoritativeDirectCash(resWalletCash, optimisticCashNow);
                      finalCash = serverCash;
                      nextSettleSettings = { ...settingsRef.current, currentWalletCash: serverCash };
                      currentWalletCashRef.current = serverCash;
                      settingsRef.current = nextSettleSettings;
                      setSettings(nextSettleSettings);
                      storageService.saveSettings(nextSettleSettings, activeAccount.id, activeAccount.mode);
                      storageService.saveWalletCash(serverCash, activeAccount.id, activeAccount.mode);
                      apiService.updateSessionUser({ walletCash: serverCash });
                      saveRegisteredUser({ ...authUser, walletCash: serverCash });
                    }
                    syncCurrentLedger(
                      contactsRef.current || updatedContacts,
                      transactionsRef.current || updated,
                      finalCash,
                      nextSettleSettings
                    );
                    showQuickSettleSuccessToast();
                  },
                });
              })
            );
            directMultiOk = directOutcome.kind === 'COMMIT';
            if (!directMultiOk && !directMultiErrMsg) {
              directMultiErrMsg = formatServerOrOfflineError(
                (directOutcome as any)?.error,
                '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
                '⚠️ Server rejected debt settlement; local changes reverted'
              );
            }
          } catch (err: any) {
            directMultiOk = false;
            directMultiErrMsg = formatServerOrOfflineError(
              err,
              '⚠️ تعذر تأكيد تسوية الديون في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected debt settlement; local changes reverted'
            );
          } finally {
            removeInFlightTxAliases(multiAliases);
          }
          return directMultiOk ? { ok: true } : { ok: false, error: directMultiErrMsg };
        } else {
          syncCurrentLedger(updatedContacts, updated, updatedWalletCash, updatedSettings);
          showQuickSettleSuccessToast();
          return { ok: true };
        }
      }
    } else {
      syncCurrentLedger(updatedContacts, updated, updatedWalletCash, updatedSettings);
      showQuickSettleSuccessToast();
      return { ok: true };
    }
  };

  const handlePromptSettleSingleTransaction = (tx: Transaction) => {
    if (isTransactionImmutableHistoryRecord(tx)) {
      showToast(isArabic ? '⛔ هذا السجل التاريخي مقفل ولا يمكن تسويته' : '⛔ This locked record cannot be settled');
      return;
    }
    if ((tx.isDirectCashflow && !tx.dueDate) || tx.settled || tx.signedAmount === 0) return;
    setSingleTxToSettle(tx);
  };

  const handleExecuteSettleSingleTransaction = async (
    tx: Transaction,
    customAmount?: number,
    paymentMeta?: RepaymentPaymentMeta
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!requireOnlineNetworkForAction()) {
      return { ok: false, error: getOfflineActionErrorText() };
    }
    if (isTransactionImmutableHistoryRecord(tx)) {
      const lockErr = isArabic ? '⛔ هذا السجل التاريخي مقفل ولا يمكن تسويته' : '⛔ This locked record cannot be settled';
      showToast(lockErr);
      return { ok: false, error: lockErr };
    }
    if ((!tx.dueDate && tx.isDirectCashflow) || tx.settled || tx.signedAmount === 0) return { ok: false };

    const isOnline = activeAccount.mode === 'ONLINE';
    const myUserClean = (authUser?.username || activeAccount.username || activeAccount.name || '').replace(/^@+/, '').trim().toLowerCase();
    const normSigned = getNormalizedSignedAmount(tx, myUserClean);
    const isDatedExpense = tx.flowType === 'EXPENSE' || ((tx.isDirectCashflow || tx.isRequestCashflow) && tx.signedAmount < 0);
    const isDatedIncome = tx.flowType === 'INCOME' || ((tx.isDirectCashflow || tx.isRequestCashflow) && tx.signedAmount > 0);
    const isDebtor = isDatedExpense
      ? true
      : isDatedIncome
      ? false
      : (normSigned > 0 || (normSigned === 0 && (tx.flowType === 'THEY_GAVE_YOU' || (tx.targetUsername && tx.targetUsername.toLowerCase() === myUserClean))));

    const targetContact = contacts.find(
      (c) => c.id === tx.contactId || c.name.toLowerCase() === tx.contactName.toLowerCase()
    );

    const origAmount = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
    const currentRemaining = tx.remainingAmount !== undefined ? tx.remainingAmount : origAmount;
    const rawPayAmt = customAmount !== undefined && customAmount > 0 ? Number(customAmount) : currentRemaining;
    const txCurr = tx.originalCurrency || settingsRef.current.currency || 'USD';
    const txEpsilon = isZeroDecimalCurrency(txCurr) ? 1 : 0.005;

    // Minimum Settlement Amount Guard (0.05 in any currency)
    if (rawPayAmt < 0.05 || (paymentMeta && paymentMeta.paidAmount > 0 && paymentMeta.paidAmount < 0.05)) {
      const minErr = isArabic ? '⛔ خطأ: لا يمكن سداد مبلغ أقل من 0.05 بأي عملة!' : '⛔ Error: Cannot settle less than 0.05 in any currency!';
      showToast(minErr);
      return { ok: false, error: minErr };
    }

    // Strict Overpayment Guard: Reject payment exceeding remaining debt
    if (rawPayAmt - currentRemaining > txEpsilon) {
      const overErr = isArabic ? '⛔ خطأ: لا يمكن سداد مبلغ أكبر من الدين المتبقي!' : '⛔ Error: Cannot pay more than remaining debt!';
      showToast(overErr);
      return { ok: false, error: overErr };
    }

    const isPartial = currentRemaining - rawPayAmt > txEpsilon;
    const payAmt = isPartial ? rawPayAmt : currentRemaining;
    const newRemaining = isPartial ? Math.max(0, roundCurrencyAmount(currentRemaining - payAmt, txCurr)) : 0;
    if (isPartial && newRemaining > 0 && newRemaining < 0.05) {
      const remErr = isArabic ? '⛔ خطأ: لا يمكن أن يكون المبلغ المتبقي بعد السداد أقل من 0.05. يرجى سداد كامل المبلغ.' : '⛔ Error: Remaining debt after repayment cannot be less than 0.05. Please settle in full.';
      showToast(remErr);
      return { ok: false, error: remErr };
    }

    const isCrossCurrency =
      Boolean(paymentMeta) &&
      paymentMeta!.paymentCurrency !== txCurr &&
      paymentMeta!.paidAmount > 0 &&
      paymentMeta!.exchangeRate > 0;

    // ==========================================
    // CASE A: ONLINE REQUEST TRANSACTION SETTLEMENT (BOTH DEBTOR & CREDITOR)
    // ==========================================
    // Neither Debtor nor Creditor settles a bilateral Request transaction unilaterally!
    // A formal settlement request MUST be sent to the counterparty for confirmation.
    // Direct debts (tx.isDirectDebt || local contacts) settle immediately in Case B.
    const isBilateralDatedReqSingle = Boolean(
      tx.isRequestCashflow &&
      tx.dueDate &&
      !tx.isDirectCashflow &&
      (Boolean(tx.targetUsername) || Boolean(tx.senderUsername))
    );
    const isDirectSingleTx = Boolean(
      tx.isDirectDebt ||
      (tx.isDirectCashflow && !tx.isRequestCashflow) ||
      ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isBilateralDatedReqSingle) ||
      (!tx.targetUsername && !tx.senderUsername) ||
      tx.contactId?.startsWith('c-local-') ||
      tx.contactId?.startsWith('c-online-local-')
    );
    if (isOnline && authUser && !isDirectSingleTx) {
      if (isDebtor) {
        const claimWalletCurr = settingsRef.current.walletCurrency || 'USD';
        const requiredCashForClaim = Math.abs(convertForTransaction(tx, payAmt, txCurr, claimWalletCurr));
        const currentCashForClaim = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (settingsRef.current.currentWalletCash ?? 0);
        if (currentCashForClaim - requiredCashForClaim < -0.001) {
          const formattedCurrent = formatRawInCurrency(currentCashForClaim, claimWalletCurr, isArabic);
          const formattedRequired = formatRawInCurrency(requiredCashForClaim, claimWalletCurr, isArabic);
          const formattedDeficit = formatRawInCurrency(Math.abs(currentCashForClaim - requiredCashForClaim), claimWalletCurr, isArabic);
          const walletErr = isArabic
            ? `⛔ لا يمكن إرسال طلب السداد بمبلغ (${formattedRequired}) لأن رصيد محفظتك (${formattedCurrent}) غير كافٍ، وسيصبح سالباً بعجز قدره (${formattedDeficit}). يرجى شحن المحفظة أولاً.`
            : `⛔ Cannot send settlement request of (${formattedRequired}) because your wallet balance (${formattedCurrent}) is insufficient and will become negative with a deficit of (${formattedDeficit}). Please top up wallet first.`;
          showToast(walletErr);
          return { ok: false, error: walletErr };
        }
      }

      const targetContactUsername = resolveContactPeerUsername(targetContact);
      const targetUserClean = (tx.targetUsername && cleanUsername(tx.targetUsername) !== myUserClean)
        ? cleanUsername(tx.targetUsername)
        : (tx.senderUsername && cleanUsername(tx.senderUsername) !== myUserClean)
        ? cleanUsername(tx.senderUsername)
        : (targetContactUsername && targetContactUsername !== myUserClean)
        ? targetContactUsername
        : cleanUsername(tx.contactName);

      const pendingSettlementBetweenPeers = transactions.find((t) => {
        const s = (t.senderUsername || '').replace(/^@+/, '').toLowerCase();
        const tgt = (t.targetUsername || t.contactName || '').replace(/^@+/, '').toLowerCase();
        const isPeer =
          (s === myUserClean && tgt === targetUserClean.toLowerCase()) ||
          (s === targetUserClean.toLowerCase() && tgt === myUserClean) ||
          isTransactionForContact(t, targetContact || { id: tx.contactId, name: tx.contactName } as any, myUserClean);
        if (!isPeer) return false;
        return (
          t.pendingSettlement?.status === 'PENDING' ||
          (t.status === 'PENDING_APPROVAL' && (
            t.debtTransactionId ||
            (t.id && t.id.startsWith('tx-settle-')) ||
            (t.originalTxId && t.originalTxId.startsWith('tx-settle-')) ||
            t.subType === 'SETTLEMENT' ||
            (t.category === 'Loan & Repayment' && t.note && (t.note.includes('سداد') || t.note.includes('settle')))
          ))
        );
      });

      if (pendingSettlementBetweenPeers) {
        const pendErr = isArabic
          ? '⏳ يوجد طلب سداد معلق بالفعل بينك وبين هذا الصديق وبانتظار البت فيه (إما القبول أو الرفض). لا يمكن إرسال طلب سداد جديد في نفس الوقت.'
          : '⏳ A settlement request is already pending between you and this friend awaiting a decision (accept or reject). Cannot send a new settlement request at the same time.';
        showToast(pendErr);
        return { ok: false, error: pendErr };
      }

      // Per-Transaction Daily Settlement Request Limit: Max 3 per 24h per individual debt transaction
      if (getSettlementRequestCountInLast24Hours(tx, transactions) >= 3) {
        const limitErr = getUnifiedLimitReachedMessage(isArabic);
        showToast(limitErr);
        return { ok: false, error: limitErr };
      }

      const txResetMs = tx.settlementLimitResetAt ? new Date(tx.settlementLimitResetAt).getTime() : 0;
      const settleNowMs =
        !isNaN(txResetMs) && txResetMs >= Date.now() && txResetMs <= Date.now() + 5000
          ? txResetMs + 1
          : Date.now();
      const settleNowIso = new Date(settleNowMs).toISOString();
      const repaymentRecord = {
        repaymentId: `rep_${Date.now()}`,
        payerUsername: isDebtor ? authUser.username : targetUserClean,
        amount: payAmt,
        paidAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
        paymentCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
        debtCurrency: txCurr,
        exchangeRate: isCrossCurrency ? paymentMeta!.exchangeRate : 1,
        date: settleNowIso,
        note: isArabic
          ? (isPartial
              ? isCrossCurrency
                ? `طلب تأكيد سداد جزئي بقيمة ${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} (يعادل ${payAmt} ${txCurr})`
                : `طلب تأكيد سداد جزئي بقيمة ${payAmt} ${txCurr}`
              : isCrossCurrency
              ? `طلب تأكيد سداد وتصفية كامل الدين (${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} = ${payAmt} ${txCurr})`
              : `طلب تأكيد سداد وتصفية كامل الدين بقيمة ${payAmt} ${txCurr}`)
          : (isPartial
              ? isCrossCurrency
                ? `Partial settlement confirmation request of ${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} (equiv. ${payAmt} ${txCurr})`
                : `Partial settlement confirmation request of ${payAmt} ${txCurr}`
              : isCrossCurrency
              ? `Full debt payment and settlement confirmation request (${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} = ${payAmt} ${txCurr})`
              : `Full debt payment and settlement confirmation request of ${payAmt} ${txCurr}`),
      };

      const singleSettleLinkedIds = Array.from(
        new Set([tx.id, tx.originalTxId].filter((v): v is string => Boolean(v) && !String(v).startsWith('tx-settle-')))
      );
      const settlementTx: Transaction = {
        id: generateRandomTransactionId('tx-settle', transactions.map((t) => t.id)),
        originalTxId: tx.originalTxId || tx.id,
        debtTransactionId: tx.id,
        ...(singleSettleLinkedIds.length > 0 ? { settledDebtIds: singleSettleLinkedIds } : {}),
        contactId: targetContact?.id || tx.contactId,
        contactName: tx.contactName,
        signedAmount: (isDebtor ? -1 : 1) * convertForTransaction(tx, payAmt, txCurr, 'USD'),
        originalAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
        originalCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
        category: 'Loan & Repayment',
        note: repaymentRecord.note,
        date: settleNowIso,
        settled: false, // NOT settled until counterparty approves!
        flowType: isDebtor ? 'YOU_PAID_THEM' : 'THEY_GAVE_YOU',
        subType: isPartial ? 'SETTLEMENT' : 'FULL_SETTLEMENT',
        fullSettlement: !isPartial,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        initiatedBy: activeAccount.name,
        targetUsername: targetUserClean,
        senderUsername: authUser.username,
        isImmutable: false,
        ...(tx.settlementRateType ? { settlementRateType: tx.settlementRateType } : {}),
        ...(typeof tx.fixedRateFromUSD === 'number' ? { fixedRateFromUSD: tx.fixedRateFromUSD } : {}),
        ...(tx.fixedRatesFromUSD ? { fixedRatesFromUSD: { ...tx.fixedRatesFromUSD } } : {}),
        updatedAt: settleNowIso,
      };

      // Mark the original debt as having a pending settlement and record timestamp
      const currentTxsSingleSettle = transactionsRef.current || transactions;
      const prevTxsBeforeSingleSettle = currentTxsSingleSettle;
      const updatedTxs = currentTxsSingleSettle.map((t) => {
        if (!isSettlementTransaction(t) && isSameDebt(t, tx)) {
          const nextSts = Array.isArray(t.settlementRequestTimestamps) ? [...t.settlementRequestTimestamps] : [];
          nextSts.push(settleNowIso);
          return {
            ...t,
            settlementRequestTimestamps: nextSts,
            pendingSettlement: {
              requestedBy: authUser.username,
              requestedAmount: payAmt,
              paymentCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
              paidAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
              status: 'PENDING' as const,
              requestedAt: settleNowIso,
              settlementTxId: settlementTx.id,
              repaymentRecord,
              isPartial,
            },
            updatedAt: settleNowIso,
          };
        }
        return t;
      });

      const dedupedUpdatedTxs = deduplicateLedgerTransactions([settlementTx, ...updatedTxs]);
      transactionsRef.current = dedupedUpdatedTxs;
      setTransactions(dedupedUpdatedTxs);
      storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);

      const singleClaimMutEpoch = activeAccountEpochRef.current;
      const singleClaimAliases = new Set<string>([
        ...buildEditTxAliases(tx),
        ...buildEditTxAliases(settlementTx),
      ]);
      const prevSingleClaimTxsById = capturePreEditTxsMap(prevTxsBeforeSingleSettle, singleClaimAliases);
      const removeSingleClaimIds = new Set<string>(expandClientTxAliases(settlementTx.id));
      const rollbackSingleClaim = (errMsg?: string) => {
        if (singleClaimMutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalSettlementRollback({
          txAliases: singleClaimAliases,
          prevTxsById: prevSingleClaimTxsById,
          removeTxIds: removeSingleClaimIds,
          walletCashDeltaApplied: 0,
          errMsg,
          fallbackErrMsg: isArabic ? '⚠️ تعذر إرسال طلب السداد' : '⚠️ Failed to send settlement claim',
        });
      };

      const showSingleClaimSuccessToast = () => {
        showToast(
          isArabic
            ? (isDebtor
                ? `✓ تم إرسال طلب السداد (${payAmt} ${txCurr}) إلى الدائن (${tx.contactName}) وبانتظار تأكيد استلامه للمبلغ لتصفية الدين`
                : `✓ تم إرسال طلب تأكيد السداد (${payAmt} ${txCurr}) إلى المدين (${tx.contactName}) وبانتظار موافقته لتصفية الدين`)
            : (isDebtor
                ? `✓ Settlement request (${payAmt} ${txCurr}) sent to creditor (${tx.contactName}) and awaiting their confirmation of receiving the amount to settle the debt`
                : `✓ Settlement confirmation request (${payAmt} ${txCurr}) sent to debtor (${tx.contactName}) and awaiting their approval to settle the debt`)
        );
      };

      addInFlightTxAliases(singleClaimAliases);
      let singleClaimResult: { ok: boolean; error?: string } = { ok: false };
      try {
        singleClaimResult = await runTrackedMutation(() =>
          enqueueAccountTxMutation(singleClaimAliases, async (): Promise<{ ok: boolean; error?: string }> => {
            try {
              const res = await apiService.createOnlineTransaction({
                senderUserId: authUser.id,
                senderUsername: authUser.username,
                senderName: activeAccount.name,
                targetUsername: targetUserClean,
                transaction: settlementTx,
              });
              if (singleClaimMutEpoch !== activeAccountEpochRef.current) return { ok: true };
              if (res && (res.accountDeleted || res.sessionRevoked)) {
                forcedLogoutHandlerRef.current(res.error);
                return { ok: false, error: res.error };
              }
              if (!res || !res.success) {
                const errText = formatServerOrOfflineError(
                  res,
                  '⚠️ تعذر إرسال طلب السداد',
                  '⚠️ Failed to send settlement claim'
                );
                rollbackSingleClaim(errText);
                return { ok: false, error: errText };
              }
              let latestTxs = transactionsRef.current || dedupedUpdatedTxs;
              const srvSettleTx = (res as any)?.transaction as Transaction | undefined;
              if (srvSettleTx?.id) {
                latestTxs = deduplicateLedgerTransactions(
                  latestTxs.map((lt) =>
                    lt.id === settlementTx.id || lt.id === srvSettleTx.id
                      ? { ...lt, ...srvSettleTx, signedAmount: lt.signedAmount }
                      : lt
                  )
                );
                transactionsRef.current = latestTxs;
                setTransactions(latestTxs);
                storageService.saveTransactions(latestTxs, activeAccount.id, activeAccount.mode);
              }
              syncCurrentLedger(contactsRef.current || contacts, latestTxs);
              broadcastRealtimeSync();
              showSingleClaimSuccessToast();
              return { ok: true };
            } catch (err: any) {
              const errText = formatServerOrOfflineError(
                err,
                '⚠️ تعذر إرسال طلب السداد',
                '⚠️ Failed to send settlement claim'
              );
              rollbackSingleClaim(errText);
              return { ok: false, error: errText };
            }
          })
        );
      } finally {
        removeInFlightTxAliases(singleClaimAliases);
      }
      return singleClaimResult;
    }

    // ==========================================
    // CASE B: CREDITOR SETTLES OR DIRECT SETTLEMENT
    // ==========================================
    if (isDirectTransactionForLimits(tx) && isDirectSettlementLimitReachedInLast24Hours(tx)) {
      const limitErr = getUnifiedLimitReachedMessage(isArabic);
      showToast(limitErr);
      return { ok: false, error: limitErr };
    }

    // If debtor settles a direct debt: physical cash leaves debtor's wallet (-payAmt).
    // If creditor confirms receipt: physical cash entered creditor's wallet (+payAmt).
    const actualRepayDelta = isDebtor ? -payAmt : payAmt;
    const walletCurr = settingsRef.current.walletCurrency || 'USD';
    const repayDeltaInUSD = computeRepaymentDeltaInUSD(tx, payAmt, isDebtor);
    const repayDeltaInWallet = convertForTransaction(tx, actualRepayDelta, txCurr, walletCurr);

    // Guard: Debtor settling debt requires sufficient cash in wallet!
    if (isDebtor && repayDeltaInWallet < 0) {
      const requiredCash = Math.abs(repayDeltaInWallet);
      const currentCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0);
      if (currentCash - requiredCash < -0.001) {
        const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
        const formattedRequired = formatRawInCurrency(requiredCash, walletCurr, isArabic);
        const formattedDeficit = formatRawInCurrency(Math.abs(currentCash - requiredCash), walletCurr, isArabic);
        const deficitErr = isArabic
          ? `⛔ لا يمكن سداد المعاملة بمبلغ (${formattedRequired}) لأن رصيد محفظتك المتبقي (${formattedCurrent}) غير كافٍ، وسيصبح الرصيد سالباً بعجز قدره (${formattedDeficit}). يرجى إضافة عوائد للمحفظة أولاً.`
          : `⛔ Cannot settle transaction of (${formattedRequired}) because your remaining wallet balance (${formattedCurrent}) is insufficient, resulting in a deficit of (${formattedDeficit}). Please add income to your wallet first.`;
        showToast(deficitErr);
        return { ok: false, error: deficitErr };
      }
    }

    const prevContactsBeforeSingle = contactsRef.current || contacts;
    const prevTxsBeforeSingle = transactionsRef.current || transactions;
    const prevWalletCashBeforeSingle = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const prevSettingsBeforeSingle = settingsRef.current;

    let updatedContacts = [...contacts];
    if (targetContact) {
      updatedContacts = contacts.map((c) => {
        if (c.id === targetContact.id || c.name.toLowerCase() === targetContact.name.toLowerCase()) {
          const updatedNet = (c.netBalanceUSD || 0) + repayDeltaInUSD;
          const updatedPaid = repayDeltaInUSD < 0 ? (c.totalPaidUSD || 0) + Math.abs(repayDeltaInUSD) : (c.totalPaidUSD || 0);
          const updatedGiven = repayDeltaInUSD > 0 ? (c.totalGivenUSD || 0) + repayDeltaInUSD : (c.totalGivenUSD || 0);
          return {
            ...c,
            netBalanceUSD: Math.abs(updatedNet) <= 0.01 ? 0 : Math.round(updatedNet * 100) / 100,
            totalPaidUSD: Math.round(updatedPaid * 100) / 100,
            totalGivenUSD: Math.round(updatedGiven * 100) / 100,
          };
        }
        return c;
      });
      contactsRef.current = updatedContacts;
      setContacts(updatedContacts);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    }

    const baseWalletCashSingle = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const activeWalletCurrSingle = settingsRef.current.walletCurrency || 'USD';
    const isZeroDecWalletSingle = ['LBP', 'IQD', 'JPY', 'IRR'].includes(activeWalletCurrSingle);
    const rawUpdatedSingle = baseWalletCashSingle + repayDeltaInWallet;
    const updatedWalletCash = isZeroDecWalletSingle ? Math.round(rawUpdatedSingle) : Math.round(rawUpdatedSingle * 100) / 100;
    const updatedSettings = { ...settingsRef.current, currentWalletCash: updatedWalletCash };
    currentWalletCashRef.current = updatedWalletCash;
    if (repayDeltaInWallet !== 0) {
      lastLocalWalletCashMutationRef.current = Date.now();
      mutationCooldownUntilRef.current = Date.now() + 4000;
    }
    settingsRef.current = updatedSettings;
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    const repaymentRecord = {
      repaymentId: `rep_${Date.now()}_${generateSecureIdSuffix(6)}`,
      payerUsername: isDebtor ? activeAccount.name : tx.contactName,
      amount: payAmt,
      paidAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
      paymentCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
      debtCurrency: txCurr,
      exchangeRate: isCrossCurrency ? paymentMeta!.exchangeRate : 1,
      date: new Date().toISOString(),
      note: isArabic
        ? (isPartial
            ? isCrossCurrency
              ? `سداد جزئي بقيمة ${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} (يعادل ${payAmt} ${txCurr})`
              : `سداد جزئي بقيمة ${payAmt} ${txCurr}`
            : isCrossCurrency
            ? `سداد وتصفية كامل الدين (${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} = ${payAmt} ${txCurr})`
            : 'سداد وتصفية كامل الدين')
        : (isPartial
            ? isCrossCurrency
              ? `Partial payment of ${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} (equiv. ${payAmt} ${txCurr})`
              : `Partial payment of ${payAmt} ${txCurr}`
            : isCrossCurrency
            ? `Settled full debt (${paymentMeta!.paidAmount} ${paymentMeta!.paymentCurrency} = ${payAmt} ${txCurr})`
            : 'Settled full debt'),
    };

    let updatedTxs = (transactionsRef.current || transactions).map((t) => {
      if (t.id === tx.id) {
        const history = Array.isArray(t.repaymentHistory) ? [...t.repaymentHistory] : [];
        history.push(repaymentRecord);
        const nowIso = new Date().toISOString();
        const updatedT: Transaction = {
          ...t,
          originalAmount: origAmount,
          remainingAmount: newRemaining,
          repaymentHistory: history,
          repayments: history,
          settled: newRemaining <= 0,
          settledAt: newRemaining <= 0 ? (t.settledAt || nowIso) : t.settledAt,
          updatedAt: nowIso,
        };
        if (newRemaining <= 0) {
          delete updatedT.pendingExtension;
        }
        delete updatedT.pendingSettlement;
        return updatedT;
      }
      return t;
    });

    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const showSingleRepaySuccessToast = () => {
      if (isPartial) {
        showToast(
          isArabic
            ? `✓ تم تسجيل الدفعة الجزئية (${payAmt}). المتبقي (${newRemaining}) وأجل السداد سارٍ حتى ${tx.dueDate ? new Date(tx.dueDate).toLocaleDateString('ar-SA') : 'اكتمال السداد'}`
            : `✓ Partial payment (${payAmt}) recorded. Remaining (${newRemaining}), and due date remains active until ${tx.dueDate ? new Date(tx.dueDate).toLocaleDateString('en-US') : 'full settlement'}`
        );
      } else {
        showToast(
          isArabic
            ? `✓ تم تأكيد استلام المبلغ وتصفية المعاملة #${tx.id.slice(-6)} بنجاح!`
            : `✓ Payment receipt confirmed and transaction #${tx.id.slice(-6)} settled successfully!`
        );
      }
    };

    if (isOnline && authUser) {
      apiService.updateSessionUser({ walletCash: updatedWalletCash });
      saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
      const isBilateralPeerSingle = isBilateralPeerDebtTransaction(tx);

      const singleRepayMutEpoch = activeAccountEpochRef.current;
      const singleRepayAliases = buildEditTxAliases(tx);
      const prevSingleTxsById = capturePreEditTxsMap(prevTxsBeforeSingle, singleRepayAliases);
      const singleRepayWalletDelta = updatedWalletCash - prevWalletCashBeforeSingle;

      let singleRepayErrMsg: string | undefined;
      const rollbackSingleRepay = (errMsg?: string) => {
        if (singleRepayMutEpoch !== activeAccountEpochRef.current) return;
        singleRepayErrMsg = formatServerOrOfflineError(
          errMsg,
          '⚠️ تعذر تسجيل الدفعة في السيرفر، تم التراجع عن التحديث المحلي',
          '⚠️ Server rejected repayment; local changes reverted'
        );
        executeSurgicalSettlementRollback({
          txAliases: singleRepayAliases,
          prevTxsById: prevSingleTxsById,
          walletCashDeltaApplied: singleRepayWalletDelta,
          errMsg,
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر تسجيل الدفعة في السيرفر، تم التراجع عن التحديث المحلي'
            : '⚠️ Server rejected repayment; local changes reverted',
        });
      };

      addInFlightTxAliases(singleRepayAliases);
      let singleRepayOk = false;
      try {
        if (isBilateralPeerSingle) {
          const cleanTxTarget = (tx.targetUsername || '').replace(/^@+/, '').trim();
          const cleanTxSender = (tx.senderUsername || '').replace(/^@+/, '').trim();
          const cleanContactUser = (targetContact?.username || '').replace(/^@+/, '').trim();
          const peerUsernameForRepay =
            (cleanTxTarget && cleanTxTarget.toLowerCase() !== myUserClean ? cleanTxTarget : '') ||
            (cleanTxSender && cleanTxSender.toLowerCase() !== myUserClean ? cleanTxSender : '') ||
            cleanContactUser ||
            tx.contactName.replace(/^@+/, '').trim();
          const repayOutcome = await runTrackedMutation(() =>
            enqueueAccountTxMutation(singleRepayAliases, () => {
              if (singleRepayMutEpoch !== activeAccountEpochRef.current) {
                return Promise.resolve({ kind: 'COMMIT' as const, data: null });
              }
              return executeOptimisticMutationWithRollback({
                mutate: () =>
                  apiService.partialRepayDebt({
                    debtTransactionId: tx.id,
                    payerUsername: isDebtor ? authUser.username : peerUsernameForRepay,
                    recipientUsername: isDebtor ? peerUsernameForRepay : authUser.username,
                    paymentAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
                    currency: txCurr,
                    paymentCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
                    exchangeRate: isCrossCurrency ? paymentMeta!.exchangeRate : undefined,
                    note: repaymentRecord.note,
                    clientRepaymentId: repaymentRecord.repaymentId,
                  }),
                onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
                onRollback: (err) => rollbackSingleRepay(err),
                onCommit: () => {
                  if (singleRepayMutEpoch !== activeAccountEpochRef.current) return;
                  syncCurrentLedger(
                    contactsRef.current || updatedContacts,
                    transactionsRef.current || updatedTxs,
                    currentWalletCashRef.current ?? updatedWalletCash,
                    settingsRef.current || updatedSettings
                  );
                  broadcastRealtimeSync();
                  showSingleRepaySuccessToast();
                },
              });
            })
          );
          singleRepayOk = repayOutcome.kind === 'COMMIT';
          if (!singleRepayOk && !singleRepayErrMsg) {
            singleRepayErrMsg = formatServerOrOfflineError(
              (repayOutcome as any)?.error,
              '⚠️ تعذر تسجيل الدفعة في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected repayment; local changes reverted'
            );
          }
        } else {
          const directSettleOutcome = await runTrackedMutation(() =>
            enqueueAccountTxMutation(singleRepayAliases, () => {
              if (singleRepayMutEpoch !== activeAccountEpochRef.current) {
                return Promise.resolve({ kind: 'COMMIT' as const, data: null });
              }
              return executeOptimisticMutationWithRollback({
                mutate: () =>
                  apiService.settleDirectTransaction({
                    userId: authUser.id,
                    accountId: activeAccount.id,
                    username: authUser.username,
                    transactionId: tx.id,
                    debtAmount: payAmt,
                    paymentAmount: isCrossCurrency ? paymentMeta!.paidAmount : payAmt,
                    paymentCurrency: isCrossCurrency ? paymentMeta!.paymentCurrency : txCurr,
                    exchangeRate: isCrossCurrency ? paymentMeta!.exchangeRate : undefined,
                    clientRepaymentId: repaymentRecord.repaymentId,
                    note: repaymentRecord.note,
                    mode: activeAccount.mode,
                  }),
                onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
                onRollback: (err) => rollbackSingleRepay(err),
                onCommit: (resWalletCash) => {
                  if (singleRepayMutEpoch !== activeAccountEpochRef.current) return;
                  const isOnlyQueuedOp = getTotalPendingTxQueueCount() <= 1;
                  const optimisticCashNow =
                    typeof currentWalletCashRef.current === 'number'
                      ? currentWalletCashRef.current
                      : updatedWalletCash;
                  let finalCash = optimisticCashNow;
                  let nextSettleSettings = settingsRef.current || updatedSettings;
                  if (isOnlyQueuedOp) {
                    const { serverCash } = resolveAuthoritativeDirectCash(resWalletCash, optimisticCashNow);
                    finalCash = serverCash;
                    nextSettleSettings = { ...settingsRef.current, currentWalletCash: serverCash };
                    currentWalletCashRef.current = serverCash;
                    settingsRef.current = nextSettleSettings;
                    setSettings(nextSettleSettings);
                    storageService.saveSettings(nextSettleSettings, activeAccount.id, activeAccount.mode);
                    storageService.saveWalletCash(serverCash, activeAccount.id, activeAccount.mode);
                    apiService.updateSessionUser({ walletCash: serverCash });
                    saveRegisteredUser({ ...authUser, walletCash: serverCash });
                  }
                  syncCurrentLedger(
                    contactsRef.current || updatedContacts,
                    transactionsRef.current || updatedTxs,
                    finalCash,
                    nextSettleSettings
                  );
                  showSingleRepaySuccessToast();
                },
              });
            })
          );
          singleRepayOk = directSettleOutcome.kind === 'COMMIT';
          if (!singleRepayOk && !singleRepayErrMsg) {
            singleRepayErrMsg = formatServerOrOfflineError(
              (directSettleOutcome as any)?.error,
              '⚠️ تعذر تسجيل الدفعة في السيرفر، تم التراجع عن التحديث المحلي',
              '⚠️ Server rejected repayment; local changes reverted'
            );
          }
        }
      } catch (err: any) {
        singleRepayOk = false;
        singleRepayErrMsg = formatServerOrOfflineError(
          err,
          '⚠️ تعذر تسجيل الدفعة في السيرفر، تم التراجع عن التحديث المحلي',
          '⚠️ Server rejected repayment; local changes reverted'
        );
      } finally {
        removeInFlightTxAliases(singleRepayAliases);
      }
      return singleRepayOk ? { ok: true } : { ok: false, error: singleRepayErrMsg };
    } else {
      syncCurrentLedger(updatedContacts, updatedTxs, updatedWalletCash, updatedSettings);
      showSingleRepaySuccessToast();
      return { ok: true };
    }
  };

  const handleShareWhatsApp = (contact: Contact, netBalance: NetBalance) => {
    const myUser = authUser?.username || activeAccount?.username;
    const myId = authUser?.id || activeAccount?.id;
    const freshMetrics = calculateContactDebtMetrics(contact, transactions, myUser, myId);
    const hasContactTxs = transactions.some(
      (tx) => tx && tx.id && isTransactionAssociatedWithContact(tx, contact, myUser, myId)
    );
    let effectiveNetBalance = netBalance;
    if (hasContactTxs || Math.abs(freshMetrics.netBalanceUSD) > 0.001) {
      const freshNet = freshMetrics.netBalanceUSD;
      const freshFormatted = formatCurrencyValue(Math.abs(freshNet), currencyCode, isArabic);
      const freshStatus: NetBalance['status'] =
        freshNet > 0.01 ? 'YOU_OWE' : freshNet < -0.01 ? 'OWES_YOU' : 'SETTLED';
      effectiveNetBalance = {
        ...netBalance,
        netAmount: freshNet,
        status: freshStatus,
        formattedAmount: freshFormatted,
        totalGivenToYou: freshMetrics.totalGivenUSD,
        totalPaidByYou: freshMetrics.totalPaidUSD,
      };
    }
    const text = generateWhatsAppSummary(contact, transactions, effectiveNetBalance, currencyCode, isArabic);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      showToast(
        isArabic
          ? `تم نسخ تقرير واتساب الخاص بـ ${contact.name} للحافظة!`
          : `WhatsApp report for ${contact.name} copied to clipboard!`
      );
    }
  };

  const handleCurrencyChange = (code: CurrencyCode) => {
    if (!requireOnlineNetworkForAction()) return;
    const oldCurr = settingsRef.current.currency || 'USD';
    const oldWalletCurr = settingsRef.current.walletCurrency || 'USD';
    const currentCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const convertedCash = convertBetweenCurrencies(currentCash, oldWalletCurr, code);
    const roundedCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(code) ? Math.round(convertedCash) : Math.round(convertedCash * 100) / 100;

    const targetAccId = activeAccount.id;
    const targetMode = activeAccount.mode;
    const newSettings: AppSettings = {
      ...settingsRef.current,
      currency: code,
      walletCurrency: code,
      currentWalletCash: roundedCash,
      secondaryCurrency:
        settingsRef.current.secondaryCurrency === code ? oldCurr : settingsRef.current.secondaryCurrency,
    };
    currentWalletCashRef.current = roundedCash;
    lastLocalWalletCashMutationRef.current = Date.now();
    mutationCooldownUntilRef.current = Date.now() + 4000;
    settingsRef.current = newSettings;
    setSettings(newSettings);
    storageService.saveSettings(newSettings, targetAccId, targetMode);
    storageService.saveWalletCash(roundedCash, targetAccId, targetMode);
    if (authUser && targetMode === 'ONLINE') {
      apiService.updateSessionUser({ walletCash: roundedCash });
      saveRegisteredUser({ ...authUser, walletCash: roundedCash });
    }
    syncCurrentLedger(contactsRef.current, transactionsRef.current, roundedCash, newSettings);

    if (authUser && targetMode === 'ONLINE') {
      runTrackedMutation(async () => {
        const res = await apiService.syncWalletCash({
          userId: authUser.id,
          accountId: targetAccId,
          currency: newSettings.currency,
          walletCurrency: newSettings.walletCurrency,
          secondaryCurrency: newSettings.secondaryCurrency,
          mode: targetMode,
        });
        if (
          res?.success &&
          typeof res.walletCash === 'number' &&
          activeAccountIdRef.current === targetAccId
        ) {
          currentWalletCashRef.current = res.walletCash;
          lastLocalWalletCashMutationRef.current = Date.now();
          const syncedSettings: AppSettings = { ...settingsRef.current, currentWalletCash: res.walletCash };
          settingsRef.current = syncedSettings;
          setSettings(syncedSettings);
          storageService.saveWalletCash(res.walletCash, targetAccId, targetMode);
          storageService.saveSettings(syncedSettings, targetAccId, targetMode);
          apiService.updateSessionUser({ walletCash: res.walletCash });
          saveRegisteredUser({ ...authUser, walletCash: res.walletCash });
        }
      }, 4000).catch(() => {});
    }

    showToast(
      isArabic ? `تم تحويل العملة إلى ${code}` : `Currency switched to ${code}`
    );
  };

  const handleLanguageChange = (newLang: Language) => {
    const newSettings = { ...settingsRef.current, language: newLang };
    settingsRef.current = newSettings;
    setSettings(newSettings);
    storageService.saveSettings(newSettings, activeAccount.id, activeAccount.mode);
    showToast(newLang === 'ar' ? 'تم تحويل اللغة إلى العربية' : 'Language switched to English');
  };

  // Point 1: Wallet Cash Currency Conversion (accurate numerical conversion)
  const handleWalletCurrencyChange = (newCurr: CurrencyCode) => {
    if (!requireOnlineNetworkForAction()) return;
    const oldCurr = settingsRef.current.walletCurrency || 'USD';
    if (oldCurr === newCurr) return;

    const currentCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const convertedCash = convertBetweenCurrencies(currentCash, oldCurr, newCurr);
    const roundedCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(newCurr) ? Math.round(convertedCash) : Math.round(convertedCash * 100) / 100;

    const targetAccId = activeAccount.id;
    const targetMode = activeAccount.mode;
    const newSettings: AppSettings = {
      ...settingsRef.current,
      walletCurrency: newCurr,
      currentWalletCash: roundedCash,
      secondaryCurrency:
        settingsRef.current.secondaryCurrency === newCurr ? oldCurr : settingsRef.current.secondaryCurrency,
    };
    currentWalletCashRef.current = roundedCash;
    lastLocalWalletCashMutationRef.current = Date.now();
    mutationCooldownUntilRef.current = Date.now() + 4000;
    settingsRef.current = newSettings;
    setSettings(newSettings);
    storageService.saveSettings(newSettings, targetAccId, targetMode);
    storageService.saveWalletCash(roundedCash, targetAccId, targetMode);
    if (authUser && targetMode === 'ONLINE') {
      apiService.updateSessionUser({ walletCash: roundedCash });
      saveRegisteredUser({ ...authUser, walletCash: roundedCash });
    }
    syncCurrentLedger(contactsRef.current, transactionsRef.current, roundedCash, newSettings);

    if (authUser && targetMode === 'ONLINE') {
      runTrackedMutation(async () => {
        const res = await apiService.syncWalletCash({
          userId: authUser.id,
          accountId: targetAccId,
          currency: newSettings.currency,
          walletCurrency: newSettings.walletCurrency,
          secondaryCurrency: newSettings.secondaryCurrency,
          mode: targetMode,
        });
        if (
          res?.success &&
          typeof res.walletCash === 'number' &&
          activeAccountIdRef.current === targetAccId
        ) {
          currentWalletCashRef.current = res.walletCash;
          lastLocalWalletCashMutationRef.current = Date.now();
          const syncedSettings: AppSettings = { ...settingsRef.current, currentWalletCash: res.walletCash };
          settingsRef.current = syncedSettings;
          setSettings(syncedSettings);
          storageService.saveWalletCash(res.walletCash, targetAccId, targetMode);
          storageService.saveSettings(syncedSettings, targetAccId, targetMode);
          apiService.updateSessionUser({ walletCash: res.walletCash });
          saveRegisteredUser({ ...authUser, walletCash: res.walletCash });
        }
      }, 4000).catch(() => {});
    }

    showToast(
      isArabic
        ? `تم تحويل رصيد كاش المحفظة إلى ${newCurr} (${roundedCash.toLocaleString(isArabic ? 'ar-SA' : 'en-US')})`
        : `Wallet cash balance converted to ${newCurr} (${roundedCash.toLocaleString('en-US')})`
    );
  };

  const handleSecondaryCurrencyChange = (newSec: CurrencyCode) => {
    if (!requireOnlineNetworkForAction()) return;
    mutationCooldownUntilRef.current = Date.now() + 3000;
    const newSettings = { ...settingsRef.current, secondaryCurrency: newSec };
    settingsRef.current = newSettings;
    setSettings(newSettings);
    storageService.saveSettings(newSettings, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(contactsRef.current, transactionsRef.current, currentWalletCashRef.current ?? newSettings.currentWalletCash ?? 0, newSettings);
  };

  const handleUpdateContact = (updatedContact: Contact) => {
    if (!requireOnlineNetworkForAction()) return;
    const currentContactsSnapshot = contactsRef.current || contacts;
    const currentTxsSnapshot = transactionsRef.current || transactions;
    const oldContact = currentContactsSnapshot.find((c) => c.id === updatedContact.id);
    const oldName = (oldContact?.name || '').trim();

    const updateOutcome = applyContactUpdateToState({
      contacts: currentContactsSnapshot,
      transactions: currentTxsSnapshot,
      updatedContact,
      activeAccountName: activeAccount?.name,
      authUsername: authUser?.username,
      authUserId: authUser?.id,
      isArabic,
    });
    if (updateOutcome.blockedSelfName) {
      showToast(
        isArabic
          ? '⚠️ لا يمكنك تسمية جهة اتصال بنفس اسم المستخدم الخاص بك'
          : '⚠️ You cannot name a contact with your own username'
      );
      return;
    }

    const recalculatedContacts = updateOutcome.contacts;
    const updatedTxs = updateOutcome.transactions;

    // 5. Update state and storage
    setContacts(recalculatedContacts);
    contactsRef.current = recalculatedContacts;
    storageService.saveContacts(recalculatedContacts, activeAccount.id, activeAccount.mode);

    // Save profile cache for friend contacts immediately so contact card and avatar rendering never drops or flickers
    if ((isFriendContact(updatedContact) || Boolean(updatedContact.username)) && (updatedContact.avatarImage !== undefined || updatedContact.avatarColor)) {
      const uName = updatedContact.username || updatedContact.name;
      if (uName) {
        storageService.saveUserProfile({
          username: uName,
          name: updatedContact.name,
          avatarColor: updatedContact.avatarColor,
          avatarImage: updatedContact.avatarImage,
          phone: updatedContact.phone,
        });
      }
      if (oldName && oldName !== updatedContact.name) {
        storageService.saveUserProfile({
          username: oldName,
          name: updatedContact.name,
          avatarColor: updatedContact.avatarColor,
          avatarImage: updatedContact.avatarImage,
          phone: updatedContact.phone,
        });
      }
    }

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    syncCurrentLedger(recalculatedContacts, updatedTxs);

    showToast(t.contactUpdated);
  };

  const handleAddContact = (newContactData: {
    name: string;
    phone?: string;
    notes?: string;
    avatarColor?: string;
    avatarImage?: string;
  }) => {
    if (!requireOnlineNetworkForAction()) return;
    const cleanName = newContactData.name.trim();
    if (!cleanName) return;

    // Prevent adding a contact with the user's own username, email, or user ID
    if (isSelfAccountName(cleanName, activeAccount, authUser)) {
      showToast(
        isArabic
          ? '⚠️ لا يمكنك إضافة جهة اتصال بنفس اسم المستخدم الخاص بك'
          : '⚠️ You cannot add a contact with your own username'
      );
      return;
    }

    const currentContactsSnapshot = contactsRef.current || contacts;
    const currentTxsSnapshot = transactionsRef.current || transactions;
    // Check if contact already exists in active local contacts list (friends do not block local contacts with the same name)
    const exists = currentContactsSnapshot.some(
      (c) =>
        c &&
        !c.isArchived &&
        isLocalContact(c) &&
        isContactOnline(c) &&
        cleanUsername(c.name) === cleanUsername(cleanName)
    );
    if (exists) {
      showToast(
        isArabic
          ? `⚠️ جهة الاتصال "${cleanName}" موجودة بالفعل مسبقاً`
          : `⚠️ Contact "${cleanName}" already exists`
      );
      return;
    }

    const contactQuotaScopeId = authUser?.id || activeAccount.id;
    const nowContactMs = Date.now();
    if (
      storageService.getDailyCreatedLocalContactCount(contactQuotaScopeId, nowContactMs) >=
      MAX_DAILY_LOCAL_CONTACT_CREATIONS
    ) {
      return;
    }

    const nowContactIso = new Date().toISOString();
    const newContact: Contact = {
      id: generateRandomLocalContactId([
        ...currentContactsSnapshot.map((c) => c.id),
        ...storageService.getDeletedContactKeys(activeAccount.id, activeAccount.mode),
      ]),
      name: cleanName,
      phone: newContactData.phone?.trim() || undefined,
      notes: newContactData.notes?.trim() || undefined,
      avatarColor: newContactData.avatarColor || DEFAULT_AVATAR_COLOR,
      avatarImage: newContactData.avatarImage,
      customColorSet: Boolean(newContactData.avatarImage || newContactData.avatarColor),
      createdAt: nowContactIso,
      updatedAt: nowContactIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isArchived: false,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
    };

    storageService.clearDeletedContact(newContact.id, cleanName, activeAccount.id, activeAccount.mode);
    storageService.untrackArchivedContactKey(newContact.id, activeAccount.id);
    storageService.recordCreatedLocalContactTimestamp(contactQuotaScopeId, 1, nowContactMs);

    const baseContacts = currentContactsSnapshot.filter((c) => c && c.id !== newContact.id);
    const updatedContacts = [...baseContacts, newContact];
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    handleContactsViewCategoryChange(resolveCategoryAfterContactCreation(newContact));
    setActiveTab('CONTACTS');
    syncCurrentLedger(
      updatedContacts,
      currentTxsSnapshot,
      typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settingsRef.current.currentWalletCash ?? 0),
      undefined,
      undefined,
      undefined,
      (res) => {
        if (res && res.contactQuotaExceeded) {
          const reverted = contactsRef.current.filter((c) => c.id !== newContact.id);
          contactsRef.current = reverted;
          setContacts(reverted);
          storageService.saveContacts(reverted, activeAccount.id, activeAccount.mode);
          const curQuotaCount = storageService.getDailyCreatedLocalContactCount(contactQuotaScopeId);
          if (curQuotaCount < MAX_DAILY_LOCAL_CONTACT_CREATIONS) {
            storageService.recordCreatedLocalContactTimestamp(
              contactQuotaScopeId,
              MAX_DAILY_LOCAL_CONTACT_CREATIONS - curQuotaCount
            );
          }
        }
      }
    );

    showToast(
      isArabic
        ? `✓ تم إضافة جهة الاتصال "${cleanName}" بنجاح`
        : `✓ Contact "${cleanName}" added successfully`
    );
  };

  // Point 9: Archive Room Handlers (Moving contact & all its transactions to archive room)
  const handleArchiveContact = (contactId: string): { ok: boolean; error?: string } => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const currentContactsSnapshot = contactsRef.current || contacts;
    const currentTxsSnapshot = transactionsRef.current || transactions;
    const targetContact = currentContactsSnapshot.find((c) => c.id === contactId);
    if (!targetContact) return { ok: false };

    const targetUserClean = (targetContact.username || '').trim().toLowerCase().replace(/^@+/, '');

    // Strict Guard: No contact with unsettled debt, unpaid dated expense, uncollected dated revenue, or active pending requests can ever be archived!
    const archiveCheck = canArchiveContact(
      targetContact,
      currentTxsSnapshot,
      authUser?.username || activeAccount?.name,
      authUser?.id || activeAccount?.id
    );

    if (!archiveCheck.allowed) {
      const archErr = isArabic
        ? `⚠️ لا يمكن أرشفة "${targetContact.name}" لوجود ديون أو التزامات مصاريف/عوائد بأجل غير مسددة. يجب سداد وتصفية الرصيد بالكامل أولاً.`
        : `⚠️ Cannot archive "${targetContact.name}" due to unsettled debts or dated expense/income obligations. The balance must be paid and settled in full first.`;
      showToast(archErr);
      return { ok: false, error: archErr };
    }

    const targetUserIdClean = String(targetContact.userId || '').trim().toLowerCase();
    const isTargetFriendArchive = isFriendContact(targetContact);
    const nowIso = new Date().toISOString();
    mutationCooldownUntilRef.current = Date.now() + 4000;
    const updatedContacts = currentContactsSnapshot.map((c) => {
      const cUserClean = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cUid = String(c.userId || '').trim().toLowerCase();
      const isSameKind = isTargetFriendArchive ? isFriendContact(c) : !isFriendContact(c);
      const isMatch =
        c.id === contactId ||
        (isTargetFriendArchive &&
          isSameKind &&
          ((targetUserIdClean && cUid) ? cUid === targetUserIdClean : Boolean(targetUserClean && cUserClean === targetUserClean)));
      if (!isMatch) return c;
      const archivedContact: Contact = {
        ...c,
        isArchived: true,
        archivedAt: c.archivedAt || nowIso,
        updatedAt: nowIso,
      };
      delete archivedContact.unarchivedAt;
      return archivedContact;
    });
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.trackArchivedContactKey(contactId, activeAccount.id);
    if (isTargetFriendArchive && targetUserIdClean) {
      storageService.trackArchivedContactKey(`friend-uid:${targetUserIdClean}`, activeAccount.id);
    } else if (isTargetFriendArchive && targetUserClean) {
      storageService.trackArchivedContactKey(`friend-user:${targetUserClean}`, activeAccount.id);
    }
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    // Also mark its transactions as archived AND merge any prior former-friend records ONLY matching exact peer userId
    // (never matches deleted-peer snapshots or different userIds that registered the same username)
    const updatedTxs = currentTxsSnapshot.map((tx) => {
      const isDirectMatch =
        tx.contactId === contactId ||
        (!tx.contactId &&
          isTransactionAssociatedWithContact(tx, targetContact, authUser?.username || activeAccount?.name, authUser?.id || activeAccount?.id));
      const fUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
      const sUid = String(tx.senderUserId || '').trim().toLowerCase();
      const tUid = String(tx.targetUserId || '').trim().toLowerCase();
      const isExactFormerMatch = Boolean(
        isTargetFriendArchive &&
        targetUserIdClean &&
        tx.isFormerFriendTx &&
        !tx.isDeletedPeerSnapshot &&
        (fUid === targetUserIdClean || (!fUid && (sUid === targetUserIdClean || tUid === targetUserIdClean)))
      );
      if (isExactFormerMatch) {
        const mergedTx: Transaction = {
          ...tx,
          isArchived: true,
          archivedAt: tx.archivedAt || nowIso,
          contactId,
          updatedAt: nowIso,
        };
        delete mergedTx.isFormerFriendTx;
        delete mergedTx.formerFriendUsername;
        delete mergedTx.formerFriendPeerUserId;
        delete mergedTx.unarchivedAt;
        return mergedTx;
      }
      if (!isDirectMatch) return tx;
      const archTx: Transaction = {
        ...tx,
        isArchived: true,
        archivedAt: tx.archivedAt || nowIso,
        updatedAt: nowIso,
      };
      delete archTx.unarchivedAt;
      return archTx;
    });
    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    syncCurrentLedger(updatedContacts, updatedTxs);

    showToast(
      isArabic
        ? `✓ تم نقل "${targetContact.name}" ومعاملاتها إلى غرفة الأرشيف بنجاح`
        : `✓ Moved "${targetContact.name}" and its transactions to Archive Room successfully`
    );
    return { ok: true };
  };

  const handleRestoreContact = (contactId: string): { ok: boolean; error?: string } => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const currentContactsSnapshot = contactsRef.current || contacts;
    const currentTxsSnapshot = transactionsRef.current || transactions;
    const targetContact = currentContactsSnapshot.find((c) => c.id === contactId);
    if (!targetContact) return { ok: false };

    const targetUserClean = (targetContact.username || '').trim().toLowerCase().replace(/^@+/, '');
    const targetUserIdClean = String(targetContact.userId || '').trim().toLowerCase();
    const targetNameClean = (targetContact.name || '').trim().toLowerCase().replace(/^@+/, '');
    const isTargetFriend = isFriendContact(targetContact);
    const nowIso = new Date().toISOString();
    mutationCooldownUntilRef.current = Date.now() + 4000;

    // Check if an active non-archived friend card already exists for the same peer (merge into single card cleanly)
    const existingActiveDuplicate = isTargetFriend
      ? currentContactsSnapshot.find((c) => {
          if (!c || c.id === contactId || c.isArchived || !isFriendContact(c)) return false;
          const cUid = String(c.userId || '').trim().toLowerCase();
          if (targetUserIdClean && cUid) return cUid === targetUserIdClean;
          const cUserClean = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
          return Boolean(targetUserClean && cUserClean === targetUserClean);
        })
      : undefined;

    const canonicalSurvivingCardId = existingActiveDuplicate ? existingActiveDuplicate.id : contactId;

    const updatedContacts = currentContactsSnapshot
      .filter((c) => !(existingActiveDuplicate && c.id === contactId))
      .map((c) => {
        const cUserClean = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
        const cUid = String(c.userId || '').trim().toLowerCase();
        const isSameKind = isTargetFriend ? isFriendContact(c) : !isFriendContact(c);
        const isMatch =
          c.id === canonicalSurvivingCardId ||
          c.id === contactId ||
          (isTargetFriend &&
            isSameKind &&
            ((targetUserIdClean && cUid && cUid === targetUserIdClean) ||
              (!targetUserIdClean && targetUserClean && cUserClean === targetUserClean)));
        if (!isMatch) return c;
        const restoredC: Contact = {
          ...c,
          isArchived: false,
          archivedAt: undefined,
          unarchivedAt: nowIso,
          updatedAt: nowIso,
        };
        delete restoredC.archivedAt;
        return restoredC;
      });
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.untrackArchivedContactKey(contactId, activeAccount.id);
    if (isTargetFriend && targetUserIdClean) {
      storageService.untrackArchivedContactKey(`friend-uid:${targetUserIdClean}`, activeAccount.id);
    }
    if (isTargetFriend && targetUserClean) {
      storageService.untrackArchivedContactKey(`friend-user:${targetUserClean}`, activeAccount.id);
      storageService.untrackArchivedContactKey(`friend:${targetUserClean}`, activeAccount.id);
    }
    if (!isTargetFriend && targetNameClean) {
      storageService.untrackArchivedContactKey(`local:${targetNameClean}`, activeAccount.id);
    }
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    const otherActiveContactIds = new Set(
      currentContactsSnapshot
        .filter((c) => c && !c.isArchived && c.id !== contactId && c.id !== canonicalSurvivingCardId)
        .map((c) => String(c.id || '').toLowerCase())
        .filter(Boolean)
    );

    // Also restore & merge its transactions (including any former-friend records matching exact userId) cleanly using original dates
    const updatedTxs = currentTxsSnapshot.map((tx) => {
      const txCidLow = String(tx.contactId || '').toLowerCase();
      const belongsToOtherActive = Boolean(txCidLow && otherActiveContactIds.has(txCidLow));
      const isMatch =
        tx.contactId === contactId ||
        (!belongsToOtherActive &&
          isTransactionAssociatedWithContact(tx, targetContact, authUser?.username || activeAccount?.name, authUser?.id || activeAccount?.id));
      const fUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
      const sUid = String(tx.senderUserId || '').trim().toLowerCase();
      const tUid = String(tx.targetUserId || '').trim().toLowerCase();
      const isExactFormerMatch = Boolean(
        isTargetFriend &&
        targetUserIdClean &&
        tx.isFormerFriendTx &&
        !tx.isDeletedPeerSnapshot &&
        (fUid === targetUserIdClean || (!fUid && (sUid === targetUserIdClean || tUid === targetUserIdClean)))
      );
      if (isExactFormerMatch) {
        const nextTx: Transaction = {
          ...tx,
          isArchived: false,
          archivedAt: undefined,
          unarchivedAt: nowIso,
          updatedAt: nowIso,
          contactId: canonicalSurvivingCardId,
        };
        delete nextTx.archivedAt;
        delete nextTx.isFormerFriendTx;
        delete nextTx.formerFriendUsername;
        delete nextTx.formerFriendPeerUserId;
        return nextTx;
      }
      if (!isMatch) return tx;
      const restoredTx: Transaction = {
        ...tx,
        isArchived: false,
        archivedAt: undefined,
        unarchivedAt: nowIso,
        updatedAt: nowIso,
        contactId: canonicalSurvivingCardId,
      };
      delete restoredTx.archivedAt;
      return restoredTx;
    });
    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    syncCurrentLedger(updatedContacts, updatedTxs);

    showToast(
      isArabic
        ? `✓ تم استعادة "${targetContact.name}" من الأرشيف إلى الشاشة الرئيسية بنجاح`
        : `✓ Restored "${targetContact.name}" from Archive to the main screen successfully`
    );
    return { ok: true };
  };

  const handleRestoreFormerFriend = (formerPeerUserId: string, peerHandle?: string): { ok: boolean; error?: string } => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const cleanTargetUid = String(formerPeerUserId || '').trim().toLowerCase();
    if (!cleanTargetUid) {
      const noUidErr = isArabic
        ? 'لا يمكن استعادة معاملات صديق سابق إلا بعد إعادة إرسال وقبول طلب الصداقة مع نفس الحساب'
        : 'Former-friend transactions can only be restored after resending and accepting the friend request with the same account';
      showToast(noUidErr);
      return { ok: false, error: noUidErr };
    }

    const activeFriendCard = (contactsRef.current || []).find((c) => {
      if (!c || c.isArchived || !isFriendContact(c)) return false;
      const cUid = String(c.userId || '').trim().toLowerCase();
      return Boolean(cUid && cUid === cleanTargetUid);
    });

    if (!activeFriendCard) {
      const notAddedErr = isArabic
        ? 'يجب أن يكون نفس الصديق مضافاً ومقبولاً في قائمة الأصدقاء أولاً لاستعادة سجله'
        : 'The same friend must be added and accepted in the friends list first to restore their history';
      showToast(notAddedErr);
      return { ok: false, error: notAddedErr };
    }

    const nowIso = new Date().toISOString();
    mutationCooldownUntilRef.current = Date.now() + 4000;
    let restoredCount = 0;
    const updatedTxs = (transactionsRef.current || []).map((tx) => {
      if (!tx || !tx.isFormerFriendTx || tx.isDeletedPeerSnapshot) return tx;
      const fUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
      const sUid = String(tx.senderUserId || '').trim().toLowerCase();
      const tUid = String(tx.targetUserId || '').trim().toLowerCase();
      const matchesExactPeerUid = fUid === cleanTargetUid || (!fUid && (sUid === cleanTargetUid || tUid === cleanTargetUid));
      if (!matchesExactPeerUid) return tx;
      restoredCount += 1;
      const nextTx: Transaction = {
        ...tx,
        isArchived: false,
        archivedAt: undefined,
        unarchivedAt: nowIso,
        contactId: activeFriendCard.id,
        updatedAt: nowIso,
      };
      delete nextTx.archivedAt;
      delete nextTx.isFormerFriendTx;
      delete nextTx.formerFriendUsername;
      delete nextTx.formerFriendPeerUserId;
      return nextTx;
    });

    if (restoredCount === 0) return { ok: false };

    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(contactsRef.current, updatedTxs);

    const displayName = activeFriendCard.name || (peerHandle ? `@${cleanUsername(peerHandle)}` : '');
    showToast(
      isArabic
        ? `✓ تم استعادة ودمج ${restoredCount} معاملة قديمة لـ ${displayName} بتواريخها الأصلية`
        : `✓ Restored & merged ${restoredCount} old transactions for ${displayName} with their original dates`
    );
    return { ok: true };
  };

  const handleDeleteContact = async (contactId: string): Promise<{ ok: boolean; error?: string }> => {
    const currentContactsSnapshot = contactsRef.current || contacts;
    const currentTxsSnapshot = transactionsRef.current || transactions;
    const targetContact = currentContactsSnapshot.find((c) => c.id === contactId);
    if (!targetContact) return { ok: false };

    const isOfflineMode = activeAccount.mode === 'ONLINE' && (!isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false));
    const { canDeleteOfflineLocalContact, mustRequireNetwork } = canDeleteOfflineLocalContactSafely({
      isOfflineMode,
      targetContact,
      currentTxs: currentTxsSnapshot,
      authUserId: authUser?.id,
      isTxQueuedOffline: (uid, txId) => storageService.isTxQueuedInOfflineDirectOutbox(uid, txId),
    });

    if (mustRequireNetwork) {
      if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    }

    const isProtectedOnlinePeer = Boolean(targetContact.isFriend || targetContact.userId) && !targetContact.isOnlineLocal && (activeAccount.mode === 'ONLINE' || targetContact.isOnline);
    if (isProtectedOnlinePeer) {
      const protErr = isArabic
        ? 'عذراً! لا يمكن حذف جهات الاتصال الموثقة مع مستخدمي الأونلاين لحماية النزاهة المالية (استخدم الأرشفة بعد السداد)'
        : 'Sorry! Contacts verified with Online users cannot be deleted to protect financial integrity (use Archive after settlement)';
      showToast(protErr);
      return { ok: false, error: protErr };
    }

    const deleteObligationCheck = canArchiveContact(
      targetContact,
      currentTxsSnapshot,
      authUser?.username || activeAccount?.name,
      authUser?.id || activeAccount?.id
    );
    if (!deleteObligationCheck.allowed) {
      const oblErr = isArabic
        ? `⚠️ لا يمكن حذف "${targetContact.name}" لوجود ديون أو التزامات مصاريف/عوائد غير مسددة. يجب تصفية وسداد الرصيد بالكامل ليصبح 0.00 أولاً.`
        : `⚠️ Cannot delete "${targetContact.name}" due to unsettled debts or dated obligations. The balance must be settled and paid in full to 0.00 first.`;
      showToast(oblErr);
      return { ok: false, error: oblErr };
    }

    // Collect all associated transaction IDs to purge them completely
    const txIdsToDelete: string[] = [];
    const directTxsToDelete: Transaction[] = [];
    const walletCurr = settingsRef.current.walletCurrency || 'USD';
    const currentCash = typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settingsRef.current.currentWalletCash ?? 0);
    let contactCashDelta = 0;

    const updatedTxs = currentTxsSnapshot.filter((t) => {
      const match = t.contactId
        ? t.contactId === contactId
        : !t.targetUsername &&
          !t.isRequestCashflow &&
          t.contactName.replace(/^@+/, '').toLowerCase() === targetContact.name.replace(/^@+/, '').toLowerCase();
      if (match) {
        if (t.id) txIdsToDelete.push(t.id);
        if (t.originalTxId) txIdsToDelete.push(t.originalTxId);

        // Track in deleted keys immediately so it never resurrects
        deletedTxIdsRef.current.add(t.id);
        storageService.trackDeletedTransactionKey(t.id, activeAccount.id);
        if (t.originalTxId) {
          deletedTxIdsRef.current.add(t.originalTxId);
          storageService.trackDeletedTransactionKey(t.originalTxId, activeAccount.id);
        }

        const isDirect = !t.isRequestCashflow && Boolean(
          t.isDirectCashflow || t.flowType === 'INCOME' || t.flowType === 'EXPENSE'
        );
        if (isDirect) {
          directTxsToDelete.push(t);
          let actualPaidOrCollected = 0;
          if (!t.dueDate || t.settled) {
            actualPaidOrCollected = t.originalAmount !== undefined ? t.originalAmount : Math.abs(t.signedAmount);
          } else if (Array.isArray(t.repaymentHistory) && t.repaymentHistory.length > 0) {
            actualPaidOrCollected = t.repaymentHistory.reduce((s, r) => s + (r.amount || 0), 0);
          } else if (Array.isArray(t.repayments) && t.repayments.length > 0) {
            actualPaidOrCollected = t.repayments.reduce((s, r) => s + (r.amount || 0), 0);
          } else if (t.remainingAmount !== undefined) {
            const orig = t.originalAmount !== undefined ? t.originalAmount : Math.abs(t.signedAmount);
            actualPaidOrCollected = Math.max(0, orig - t.remainingAmount);
          }
          const txCashAmt = actualPaidOrCollected > 0
            ? convertForTransaction(
                t,
                actualPaidOrCollected,
                t.originalCurrency || 'USD',
                walletCurr
              )
            : 0;
          if (actualPaidOrCollected > 0) {
            if (t.flowType === 'INCOME' || (!t.flowType && t.signedAmount > 0)) {
              // Income transaction deleted: deduct from wallet cash!
              contactCashDelta -= txCashAmt;
            } else if (t.flowType === 'EXPENSE' || (!t.flowType && t.signedAmount < 0)) {
              // Expense transaction deleted: refund back to wallet cash!
              contactCashDelta += txCashAmt;
            }
          }
        } else if (t.isDirectDebt || t.status === 'REJECTED') {
          directTxsToDelete.push(t);
        }
        return false;
      }
      return true;
    });

    const prevSettingsBeforeContactDel = settingsRef.current;
    const rawNextCash = currentCash + contactCashDelta;
    const updatedWalletCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
      ? Math.max(0, Math.round(rawNextCash))
      : Math.max(0, Math.round(rawNextCash * 100) / 100);

    const updatedSettings = { ...prevSettingsBeforeContactDel, currentWalletCash: updatedWalletCash };
    currentWalletCashRef.current = updatedWalletCash;
    mutationCooldownUntilRef.current = Date.now() + 4000;
    if (contactCashDelta !== 0) {
      lastLocalWalletCashMutationRef.current = Date.now();
    }

    const updatedContacts = currentContactsSnapshot.filter((c) => c.id !== contactId);
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
    settingsRef.current = updatedSettings;
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    // Record deleted contact key strictly by unique ID so re-adding a contact with the same name never collides
    storageService.addDeletedContact(contactId, undefined, activeAccount.id, activeAccount.mode);
    storageService.untrackArchivedContactKey(contactId, activeAccount.id);

    if (canDeleteOfflineLocalContact) {
      if (authUser?.id && txIdsToDelete.length > 0) {
        storageService.removeOfflineDirectOps(authUser.id, txIdsToDelete);
        refreshOfflineDirectOutboxCount(authUser.id);
      }
      if (authUser && activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
      }
      showToast(
        isArabic
          ? '✓ تم حذف جهة الاتصال المحلية غير المرسلة محلياً بنجاح'
          : '✓ Deleted unsynced offline local contact locally'
      );
      return { ok: true };
    }

    if (authUser && activeAccount.mode === 'ONLINE' && directTxsToDelete.length > 0) {
      apiService.updateSessionUser({ walletCash: updatedWalletCash });
      saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });

      let contactDelErrMsg: string | undefined;
      const rollbackContactDelete = (errMsg?: string, succeededIds: Set<string> = new Set(), latestCash?: number) => {
        contactDelErrMsg = formatServerOrOfflineError(
          errMsg,
          '⚠️ تعذر حذف جهة الاتصال على السيرفر، تم التراجع محلياً',
          '⚠️ Failed to delete contact on server; local changes reverted'
        );
        storageService.clearDeletedContact(contactId, undefined, activeAccount.id, activeAccount.mode);
        const keepTxs = succeededIds.size > 0
          ? currentTxsSnapshot.filter((t) => !succeededIds.has(t.id) && !(t.originalTxId && succeededIds.has(t.originalTxId)))
          : currentTxsSnapshot;
        for (const tid of txIdsToDelete) {
          if (!succeededIds.has(tid)) {
            deletedTxIdsRef.current.delete(tid);
            storageService.untrackDeletedTransactionKey(tid, activeAccount.id, activeAccount.mode);
          }
        }
        const revContacts = recalculateContactBalances(currentContactsSnapshot, keepTxs);
        const revCash = typeof latestCash === 'number' && !isNaN(latestCash) ? latestCash : currentCash;
        const revSettings = { ...prevSettingsBeforeContactDel, currentWalletCash: revCash };

        contactsRef.current = revContacts;
        setContacts(revContacts);
        storageService.saveContacts(revContacts, activeAccount.id, activeAccount.mode);
        transactionsRef.current = keepTxs;
        setTransactions(keepTxs);
        storageService.saveTransactions(keepTxs, activeAccount.id, activeAccount.mode);
        currentWalletCashRef.current = revCash;
        settingsRef.current = revSettings;
        setSettings(revSettings);
        storageService.saveSettings(revSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(revCash, activeAccount.id, activeAccount.mode);
        apiService.updateSessionUser({ walletCash: revCash });
        saveRegisteredUser({ ...authUser, walletCash: revCash });

        syncCurrentLedger(
          revContacts,
          keepTxs,
          revCash,
          revSettings,
          succeededIds.size > 0 ? Array.from(succeededIds) : undefined
        );
        showToast(contactDelErrMsg);
      };

      try {
        const seqOutcome = await runTrackedMutation(
          executeSequentialDirectTxDeletes({
            directTxs: directTxsToDelete,
            deleteTx: (dtx) =>
              apiService.deleteDirectTransaction({
                userId: authUser.id,
                accountId: activeAccount.id,
                username: authUser.username,
                transactionId: dtx.id,
                mode: activeAccount.mode,
              }),
            onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
            onRollback: (err, succeededIds, latestCash) =>
              rollbackContactDelete(err, succeededIds, latestCash),
            onComplete: (_succeededIds, serverResolvedCash) => {
              const { serverCash: finalCash, differsFromOptimistic } = resolveAuthoritativeDirectCash(
                serverResolvedCash,
                updatedWalletCash
              );
              const finalSettings = { ...updatedSettings, currentWalletCash: finalCash };
              if (differsFromOptimistic) {
                currentWalletCashRef.current = finalCash;
                lastLocalWalletCashMutationRef.current = Date.now();
                settingsRef.current = finalSettings;
                setSettings(finalSettings);
                storageService.saveSettings(finalSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(finalCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: finalCash });
                saveRegisteredUser({ ...authUser, walletCash: finalCash });
              }
              syncCurrentLedger(
                contactsRef.current || updatedContacts,
                transactionsRef.current || updatedTxs,
                finalCash,
                finalSettings,
                txIdsToDelete,
                [contactId]
              );
              showToast(isArabic ? 'تم حذف جهة الاتصال وتحديث المحفظة بنجاح' : 'Contact deleted and wallet updated successfully');
            },
          })
        );
        if (seqOutcome === 'COMPLETED') {
          return { ok: true };
        }
        return {
          ok: false,
          error: contactDelErrMsg || formatServerOrOfflineError(
            undefined,
            '⚠️ تعذر حذف جهة الاتصال على السيرفر، تم التراجع محلياً',
            '⚠️ Failed to delete contact on server; local changes reverted'
          ),
        };
      } catch (err: any) {
        return {
          ok: false,
          error: contactDelErrMsg || formatServerOrOfflineError(
            err,
            '⚠️ تعذر حذف جهة الاتصال على السيرفر، تم التراجع محلياً',
            '⚠️ Failed to delete contact on server; local changes reverted'
          ),
        };
      }
    } else {
      // Sync deletion to server with deletedTransactionIds and unique contactId only
      syncCurrentLedger(
        updatedContacts,
        updatedTxs,
        updatedWalletCash,
        updatedSettings,
        txIdsToDelete,
        [contactId]
      );
      if (authUser && activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
      }
      showToast(isArabic ? 'تم حذف جهة الاتصال وتحديث المحفظة بنجاح' : 'Contact deleted and wallet updated successfully');
      return { ok: true };
    }
  };

  const handleEditPendingTransaction = async (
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
  ): Promise<{ ok: boolean; error?: string }> => {
    if (isTransactionImmutableHistoryRecord(tx)) {
      const immErr = isArabic ? '⛔ هذا السجل التاريخي مقفل ولا يمكن تعديله' : '⛔ This locked historical record cannot be edited';
      showToast(immErr);
      return { ok: false, error: immErr };
    }
    const isRequestCashflow = Boolean(tx.isRequestCashflow);
    const isFullySettled = Boolean(
      tx.settled === true || (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0)
    );
    const isDatedRequest = Boolean(isRequestCashflow && tx.dueDate);

    // Rule: Impossible to modify after full settlement (سداد كامل), or confirmed undated requests.
    // Pending requests (PENDING_APPROVAL) are editable via edit-pending; confirmed dated requests go through bilateral negotiation!
    if (isRequestCashflow && (isFullySettled || (!isDatedRequest && tx.status !== 'PENDING_APPROVAL'))) {
      const lockedReqErr = isArabic
        ? '⛔ لا يمكن تعديل معاملات الطلب بعد سدادها بالكامل أو اعتمادها بدون أجل لحماية النزاهة المالية والحقوق.'
        : '⛔ Request transactions cannot be modified after full settlement or approval without a due date to protect financial integrity and rights.';
      showToast(lockedReqErr);
      return { ok: false, error: lockedReqErr };
    }

    const isDirect = Boolean(
      !isRequestCashflow && (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE')
    );

    if (isDirect) {
      if (activeAccount.mode === 'ONLINE' && (!isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
        const offlineDirErr = isArabic
          ? '⚠️ يتطلب وضع الأونلاين اتصالاً بالإنترنت (4G أو Wi-Fi) لتعديل المعاملة ومزامنتها'
          : '⚠️ Online mode requires an internet connection (4G or Wi-Fi) to edit and sync the transaction';
        showToast(offlineDirErr);
        return { ok: false, error: offlineDirErr };
      }

      if (isDirectTransactionForLimits(tx) && isDirectEditLimitReachedInLast24Hours(tx)) {
        const limitErr = getUnifiedLimitReachedMessage(isArabic);
        showToast(limitErr);
        return { ok: false, error: limitErr };
      }

      // Flow type (INCOME / EXPENSE) is strictly locked and cannot be reversed or flipped during edit
      const nextFlowType: 'INCOME' | 'EXPENSE' =
        tx.flowType === 'INCOME'
          ? 'INCOME'
          : tx.flowType === 'EXPENSE'
          ? 'EXPENSE'
          : (tx.signedAmount || 0) >= 0
          ? 'INCOME'
          : 'EXPENSE';

      const targetCurrency = (updates.newCurrency || tx.originalCurrency || settings.currency || 'USD') as CurrencyCode;
      const newAmt = updates.newAmount !== undefined ? updates.newAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
      const directEditMinAmt = isZeroDecimalCurrency(targetCurrency) ? 1 : 0.05;
      if (isNaN(newAmt) || newAmt < directEditMinAmt) {
        const minErr = isArabic
          ? `⛔ خطأ: لا يمكن تسجيل معاملة بمبلغ أقل من ${directEditMinAmt} ${targetCurrency}!`
          : `⛔ Error: Transaction amount cannot be less than ${directEditMinAmt} ${targetCurrency}!`;
        showToast(minErr);
        return { ok: false, error: minErr };
      }

      const actualRepaid = getTotalRepaidInDebtCurrency(tx, targetCurrency);

      if (actualRepaid > 0 && newAmt < actualRepaid - 0.0001) {
        const repaidErr = isArabic
          ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${formatRawInCurrency(actualRepaid, targetCurrency, true)})`
          : `The amount is less than the paid amount (Minimum allowed amount: ${formatRawInCurrency(actualRepaid, targetCurrency, false)})`;
        showToast(repaidErr);
        return { ok: false, error: repaidErr };
      }

      const baseUsd = convertForTransaction(tx, newAmt, targetCurrency, 'USD');
      const nextSignedAmount = nextFlowType === 'EXPENSE' ? -Math.abs(baseUsd) : Math.abs(baseUsd);
      const nextContactName = tx.contactName;
      const updatedReasons =
        Array.isArray(updates.newReasons) && updates.newReasons.length > 0
          ? updates.newReasons
          : tx.reasons;
      const nextCategory = updatedReasons && updatedReasons.length > 0 ? updatedReasons[0] : tx.category;
      const nextNote = updates.newNote !== undefined ? (updates.newNote.trim() || undefined) : tx.note;
      const nextDueDate = updates.newDueDate !== undefined ? updates.newDueDate : tx.dueDate;

      // Recalculate Wallet Cash accurately (reverse old delta + apply new delta)
      const walletCurr = settingsRef.current.walletCurrency || 'USD';
      const isCashMoved = !tx.dueDate || Boolean(tx.settled);
      const oldCashDelta = !isCashMoved
        ? 0
        : (tx.originalCurrency === walletCurr && tx.originalAmount !== undefined
            ? (tx.signedAmount >= 0 ? Math.abs(tx.originalAmount) : -Math.abs(tx.originalAmount))
            : convertForTransaction(tx, tx.signedAmount, 'USD', walletCurr));
      const newCashDelta = !isCashMoved
        ? 0
        : (targetCurrency === walletCurr
            ? (nextFlowType === 'EXPENSE' ? -Math.abs(newAmt) : Math.abs(newAmt))
            : convertForTransaction(tx, nextSignedAmount, 'USD', walletCurr));
      const currentCash = typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settingsRef.current.currentWalletCash ?? 0);
      const rawNextCash = currentCash - oldCashDelta + newCashDelta;
      if (rawNextCash < -0.001) {
        const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
        const formattedDeficit = formatRawInCurrency(Math.abs(rawNextCash), walletCurr, isArabic);
        const cashErr = isArabic
          ? `⛔ لا يمكن تعديل المعاملة بهذا المبلغ لأن رصيد المحفظة المتبقي (${formattedCurrent}) غير كافٍ، وسيصبح الرصيد سالباً بعجز قدره (${formattedDeficit}). يرجى تعديل أو حذف المصاريف والديون المسجلة أولاً.`
          : `⛔ Cannot edit transaction to this amount because remaining wallet balance (${formattedCurrent}) is insufficient and will become negative with a deficit of (${formattedDeficit}). Please adjust or delete recorded expenses and debts first.`;
        showToast(cashErr);
        return { ok: false, error: cashErr };
      }

      const prevWalletCashBeforeDirectEdit = currentCash;
      const prevSettingsBeforeDirectEdit = settingsRef.current;
      const updatedWalletCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
        ? Math.round(rawNextCash)
        : Math.round(rawNextCash * 100) / 100;
      const updatedSettings = { ...settingsRef.current, currentWalletCash: updatedWalletCash };
      currentWalletCashRef.current = updatedWalletCash;
      lastLocalWalletCashMutationRef.current = Date.now();
      mutationCooldownUntilRef.current = Date.now() + 4000;

      const directNowIso = new Date().toISOString();
      const directModId = `mod_dir_${Date.now()}_${generateSecureIdSuffix(6)}`;
      const currentDirectTxsSnap = transactionsRef.current || transactions;
      const currentDirectContactsSnap = contactsRef.current || contacts;
      const updatedTxs = currentDirectTxsSnap.map((t) => {
        if (t.id === tx.id) {
          const prevAmt = t.originalAmount !== undefined ? Number(t.originalAmount) : Math.abs(Number(t.signedAmount || 0));
          const prevCurr = (t.originalCurrency || settingsRef.current.currency || 'USD') as CurrencyCode;
          const prevNote = t.note;
          const prevDueDate = t.dueDate;
          const prevReasons = Array.isArray(t.reasons) ? [...t.reasons] : (t.category ? [t.category] : undefined);
          const nextRemaining = nextDueDate
            ? Math.max(0, roundCurrencyAmount(newAmt - actualRepaid, targetCurrency))
            : t.remainingAmount;
          const nextSettled = nextDueDate
            ? (nextRemaining !== undefined && nextRemaining <= 0)
            : (Boolean(t.settled) || !isRequestCashflow);

          const hasAnyChange =
            Math.abs(newAmt - prevAmt) > 0.0001 ||
            targetCurrency !== prevCurr ||
            (nextNote || '') !== (prevNote || '') ||
            (nextDueDate || '') !== (prevDueDate || '') ||
            JSON.stringify(updatedReasons || []) !== JSON.stringify(prevReasons || []) ||
            nextFlowType !== t.flowType;

          const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
          let nextDirectEditTimestamps = Array.isArray(t.directEditTimestamps) ? [...t.directEditTimestamps] : undefined;
          if (hasAnyChange) {
            modHist.push({
              modId: directModId,
              modifiedBy: authUser?.username || activeAccount.name,
              modifiedByRole: 'OWNER',
              previousAmount: prevAmt,
              newAmount: newAmt,
              deltaAmount: Math.round((newAmt - prevAmt) * 100) / 100,
              currency: targetCurrency,
              previousCurrency: prevCurr,
              previousNote: prevNote,
              newNote: nextNote,
              previousDueDate: prevDueDate,
              newDueDate: nextDueDate,
              previousReasons: prevReasons,
              newReasons: updatedReasons,
              editKind: isRequestCashflow ? 'PENDING_REQUEST_EDIT' : 'DIRECT_EDIT',
              modifiedAt: directNowIso,
              status: 'APPLIED_DIRECTLY',
            });
            if (!isRequestCashflow) {
              const det = nextDirectEditTimestamps ? [...nextDirectEditTimestamps] : [];
              let stampIso = directNowIso;
              if (det.includes(stampIso)) {
                stampIso = new Date(new Date(directNowIso).getTime() + det.length + 1).toISOString();
              }
              det.push(stampIso);
              nextDirectEditTimestamps = det;
            }
          }

          return {
            ...t,
            contactName: isRequestCashflow ? t.contactName : nextContactName,
            flowType: nextFlowType,
            isDirectCashflow: !isRequestCashflow,
            isRequestCashflow: isRequestCashflow,
            requestCashflowKind: isRequestCashflow ? nextFlowType : t.requestCashflowKind,
            status: isRequestCashflow ? t.status : t.status,
            isImmutable: isRequestCashflow ? nextSettled : false,
            originalAmount: newAmt,
            remainingAmount: nextRemaining,
            settled: nextSettled,
            signedAmount: nextSignedAmount,
            originalCurrency: targetCurrency,
            ...(t.settlementRateType === 'FIXED_AT_CREATION'
              ? { fixedRateFromUSD: getTxEffectiveRateFromUSD(t, targetCurrency) }
              : {}),
            note: nextNote,
            dueDate: nextDueDate,
            reasons: updatedReasons,
            category: nextCategory,
            amountModificationHistory: modHist.length > 0 ? modHist : t.amountModificationHistory,
            ...(nextDirectEditTimestamps ? { directEditTimestamps: nextDirectEditTimestamps } : {}),
            updatedAt: directNowIso,
          };
        }
        return t;
      });

      let nextContacts = currentDirectContactsSnap;
      if (!isRequestCashflow && tx.contactId && nextContactName && nextContactName !== tx.contactName) {
        nextContacts = currentDirectContactsSnap.map((c) => {
          if (c.id === tx.contactId) {
            return { ...c, name: nextContactName };
          }
          return c;
        });
        contactsRef.current = nextContacts;
        setContacts(nextContacts);
        storageService.saveContacts(nextContacts, activeAccount.id, activeAccount.mode);
      }

      const directAliases = buildEditTxAliases(tx);
      const prevDirectTxsById = capturePreEditTxsMap(currentDirectTxsSnap, directAliases);
      const directWalletDelta = updatedWalletCash - prevWalletCashBeforeDirectEdit;

      transactionsRef.current = updatedTxs;
      setTransactions(updatedTxs);
      settingsRef.current = updatedSettings;
      setSettings(updatedSettings);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
      storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

      if (authUser && activeAccount.mode === 'ONLINE') {
        apiService.updateSessionUser({ walletCash: updatedWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });

        const mutEpoch = activeAccountEpochRef.current;
        markEditTxAliasesInFlight(directAliases);
        addInFlightTxAliases(directAliases);
        pendingEditCountRef.current += 1;
        let directEditOk = false;
        let directEditErr: string | undefined;

        const queuedDirectEditPromise = new Promise<void>((resolveDirectEdit) => {
          const runQueuedDirectEdit = async () => {
            if (mutEpoch !== activeAccountEpochRef.current) return;
            try {
              const outcome = await runTrackedMutation(
                executeOptimisticMutationWithRollback({
                  mutate: () =>
                    apiService.editDirectTransaction({
                      userId: authUser.id,
                      accountId: activeAccount.id,
                      username: authUser.username,
                      transactionId: tx.id,
                      mode: activeAccount.mode,
                      modId: directModId,
                      modifiedAt: directNowIso,
                      updates: {
                        contactName: isRequestCashflow ? tx.contactName : nextContactName,
                        flowType: nextFlowType,
                        originalAmount: newAmt,
                        signedAmount: nextSignedAmount,
                        originalCurrency: targetCurrency,
                        note: nextNote || '',
                        dueDate: nextDueDate,
                        reasons: updatedReasons,
                        category: nextCategory,
                      },
                      walletCash: updatedWalletCash,
                    }),
                  onForceLogout: (err) => {
                    directEditErr = err;
                    forcedLogoutHandlerRef.current(err);
                  },
                  onRollback: (err) => {
                    if (mutEpoch !== activeAccountEpochRef.current) return;
                    directEditErr = formatServerOrOfflineError(
                      err,
                      '⚠️ تعذر حفظ تعديل المعاملة في السيرفر، تم التراجع عن التغيير المحلي',
                      '⚠️ Server rejected direct edit; local changes reverted'
                    );
                    executeSurgicalEditRollback({
                      txAliases: directAliases,
                      prevTxsById: prevDirectTxsById,
                      walletCashDeltaApplied: directWalletDelta,
                      errMsg: directEditErr,
                      fallbackErrMsg: isArabic
                        ? '⚠️ تعذر حفظ تعديل المعاملة في السيرفر، تم التراجع عن التغيير المحلي'
                        : '⚠️ Server rejected direct edit; local changes reverted',
                    });
                  },
                  onCommit: (resWalletCash, res) => {
                    if (mutEpoch !== activeAccountEpochRef.current) return;
                    directEditOk = true;
                    const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
                    editQueueAnyCommittedRef.current = true;
                    if (typeof resWalletCash === 'number') {
                      editQueueLastServerCashRef.current = resWalletCash;
                    }
                    let serverCash =
                      typeof currentWalletCashRef.current === 'number'
                        ? currentWalletCashRef.current
                        : updatedWalletCash;
                    let syncedSettings = settingsRef.current;
                    if (typeof resWalletCash === 'number' && isLastEditInQueue) {
                      const resolved = resolveAuthoritativeDirectCash(resWalletCash, serverCash);
                      serverCash = resolved.serverCash;
                      syncedSettings = { ...settingsRef.current, currentWalletCash: serverCash };
                      if (resolved.differsFromOptimistic) {
                        currentWalletCashRef.current = serverCash;
                        lastLocalWalletCashMutationRef.current = Date.now();
                        settingsRef.current = syncedSettings;
                        setSettings(syncedSettings);
                        storageService.saveSettings(syncedSettings, activeAccount.id, activeAccount.mode);
                        storageService.saveWalletCash(serverCash, activeAccount.id, activeAccount.mode);
                        apiService.updateSessionUser({ walletCash: serverCash });
                        saveRegisteredUser({ ...authUser, walletCash: serverCash });
                      }
                    }
                    let committedDirectTxs = transactionsRef.current || updatedTxs;
                    const srvDirectTx = (res as any)?.transaction as Transaction | undefined;
                    if (srvDirectTx?.id) {
                      const srvAliases = new Set(expandClientTxAliases(srvDirectTx.id));
                      committedDirectTxs = deduplicateLedgerTransactions(
                        committedDirectTxs.map((ct) => {
                          if (!srvAliases.has(ct.id)) return ct;
                          const rec = reconcilePendingAmountModification(ct, srvDirectTx);
                          return {
                            ...ct,
                            ...srvDirectTx,
                            signedAmount: ct.signedAmount,
                            amountModificationHistory: rec.amountModificationHistory,
                          };
                        })
                      );
                      transactionsRef.current = committedDirectTxs;
                      setTransactions(committedDirectTxs);
                      storageService.saveTransactions(committedDirectTxs, activeAccount.id, activeAccount.mode);
                    }
                    if (isLastEditInQueue) {
                      editQueueLastSyncedRef.current = true;
                      syncCurrentLedger(
                        contactsRef.current || nextContacts,
                        committedDirectTxs,
                        serverCash,
                        syncedSettings
                      );
                      broadcastRealtimeSync();
                    }
                  },
                })
              );
              if (outcome.kind !== 'COMMIT') {
                directEditOk = false;
              }
            } catch (err: any) {
              directEditOk = false;
              if (!directEditErr) {
                directEditErr = formatServerOrOfflineError(
                  err,
                  '⚠️ تعذر حفظ تعديل المعاملة في السيرفر، تم التراجع عن التغيير المحلي',
                  '⚠️ Server rejected direct edit; local changes reverted'
                );
              }
            } finally {
              unmarkEditTxAliasesInFlight(directAliases);
              removeInFlightTxAliases(directAliases);
              pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
              if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
                if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                  let drainCash = currentWalletCashRef.current;
                  let drainSettings = settingsRef.current;
                  if (
                    typeof editQueueLastServerCashRef.current === 'number' &&
                    inFlightEditTxIdsRef.current.size === 0
                  ) {
                    drainCash = editQueueLastServerCashRef.current;
                    currentWalletCashRef.current = drainCash;
                    drainSettings = { ...settingsRef.current, currentWalletCash: drainCash };
                    settingsRef.current = drainSettings;
                    setSettings(drainSettings);
                    storageService.saveSettings(drainSettings, activeAccount.id, activeAccount.mode);
                    storageService.saveWalletCash(drainCash, activeAccount.id, activeAccount.mode);
                    apiService.updateSessionUser({ walletCash: drainCash });
                    saveRegisteredUser({ ...authUser, walletCash: drainCash });
                  }
                  syncCurrentLedger(contactsRef.current, transactionsRef.current, drainCash, drainSettings);
                  broadcastRealtimeSync();
                }
                editQueueAnyCommittedRef.current = false;
                editQueueLastSyncedRef.current = false;
                editQueueLastServerCashRef.current = undefined;
                flushDeferredAutoBackupIfIdle(mutEpoch);
              }
            }
          };
          editQueueRef.current = editQueueRef.current
            .then(runQueuedDirectEdit, runQueuedDirectEdit)
            .finally(() => resolveDirectEdit());
        });
        await queuedDirectEditPromise;
        return directEditOk ? { ok: true } : { ok: false, error: directEditErr };
      } else {
        syncCurrentLedger(nextContacts, updatedTxs, updatedWalletCash, updatedSettings);
      }

      return { ok: true };
    }

    // CASE 2: CONFIRMED DEBT MODIFICATION (Smart Asymmetric Bilateral Rules)
    if (tx.status !== 'PENDING_APPROVAL') {
      if (tx.settled || tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy)) {
        const settledErr = isArabic
          ? 'لا يمكن تعديل معاملة دين مسددة بالكامل أو مرفوضة'
          : 'Cannot modify a settled or rejected debt';
        showToast(settledErr);
        return { ok: false, error: settledErr };
      }

      if (tx.pendingAmountModification?.status === 'PENDING') {
        const pendErr = isArabic
          ? '⏳ يوجد طلب تعديل مبلغ قيد الانتظار بالفعل لهذه المعاملة، يرجى البت فيه أولاً'
          : '⏳ A pending amount modification request already exists for this transaction, please resolve it first';
        showToast(pendErr);
        return { ok: false, error: pendErr };
      }

      if (activeAccount.mode === 'ONLINE' && (!isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
        const offlineCase2Err = isArabic
          ? '⚠️ يتطلب وضع الأونلاين اتصالاً بالإنترنت لتعديل الدين ومزامنته مع الطرف الآخر'
          : '⚠️ Online mode requires an active internet connection to sync debt modifications';
        showToast(offlineCase2Err);
        return { ok: false, error: offlineCase2Err };
      }

      const txCurr = (tx.originalCurrency || updates.newCurrency || settings.currency || 'USD') as CurrencyCode;
      const isZeroDec = ['LBP', 'IRR', 'JPY', 'IQD'].includes(txCurr);
      const currentOrig = Number(tx.originalAmount ?? Math.abs(tx.signedAmount || 0));
      const currentEffective =
        tx.remainingAmount !== undefined ? Number(tx.remainingAmount) : currentOrig;
      const rawTargetAmt = updates.newAmount !== undefined ? Number(updates.newAmount) : currentOrig;
      const case2MinAmt = isZeroDec ? 1 : 0.05;
      if (isNaN(rawTargetAmt) || rawTargetAmt < case2MinAmt) {
        const minAmtErr = isArabic
          ? `⛔ خطأ: لا يمكن أن يكون المبلغ الجديد أقل من ${case2MinAmt} ${txCurr}!`
          : `⛔ Error: New amount cannot be less than ${case2MinAmt} ${txCurr}!`;
        showToast(minAmtErr);
        return { ok: false, error: minAmtErr };
      }
      const normalizedNew = isZeroDec ? Math.round(rawTargetAmt) : Math.round(rawTargetAmt * 100) / 100;

      // Invariant: Zero-Overpayment Debt Modification Invariant
      const actualRepaid = getTotalRepaidInDebtCurrency(tx, txCurr);

      if (actualRepaid > 0) {
        if (normalizedNew < actualRepaid - 0.0001) {
          const repLowErr = isArabic
            ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${formatRawInCurrency(actualRepaid, txCurr, true)})`
            : `The amount is less than the settled amount (Minimum allowed amount: ${formatRawInCurrency(actualRepaid, txCurr, false)})`;
          showToast(repLowErr);
          return { ok: false, error: repLowErr };
        }
        const remAfter = roundCurrencyAmount(normalizedNew - actualRepaid, txCurr);
        if (remAfter > 0.0001 && remAfter < 0.0499) {
          const minRemErr = isArabic
            ? `⛔ لا يمكن تعديل مبلغ الدين لأن الرصيد المتبقي بعد احتساب الدفعات السابقة سيكون (${remAfter} ${txCurr}) وهو أقل من الحد الأدنى 0.05. يرجى ضبط المبلغ ليكون مساوياً للمسدد (${formatRawInCurrency(actualRepaid, txCurr, true)}) لتصفية الدين أو رفعه ليصبح المتبقي 0.05 على الأقل.`
            : `⛔ Cannot edit debt amount because the remaining balance after counting previous payments will be (${remAfter} ${txCurr}), which is below the minimum of 0.05. Please adjust the amount to equal the settled amount (${formatRawInCurrency(actualRepaid, txCurr, false)}) to settle the debt or increase it so at least 0.05 remains.`;
          showToast(minRemErr);
          return { ok: false, error: minRemErr };
        }
      }

      const deltaAmt = isZeroDec
        ? Math.round(normalizedNew - currentOrig)
        : Math.round((normalizedNew - currentOrig) * 100) / 100;

      const isDatedRequestCashflow = Boolean(tx.isRequestCashflow && tx.dueDate);
      // Role check:
      // - Regular debts: signedAmount < 0 => CREDITOR; signedAmount > 0 => DEBTOR
      // - Dated request cashflows: INCOME ("عائد بأجل لك", signedAmount > 0) => CREDITOR (receiver); EXPENSE ("مصروف بأجل عليك", signedAmount < 0) => DEBTOR (payer)
      const isCreditor = isDatedRequestCashflow
        ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.signedAmount || 0) > 0)
        : (tx.signedAmount || 0) < 0;
      const metadataOnly = Math.abs(deltaAmt) < 0.001;
      const isSinglePartyDirect = !isDatedRequestCashflow && (Boolean(tx.isDirectDebt) || (!tx.targetUsername && !tx.senderUsername));
      const nowIso = new Date().toISOString();

      // Immediate Application ONLY when:
      // 1. Single-party direct debt, OR
      // 2. Online mode AND Regular debt Creditor is updating note/tags/dueDate on same amount (metadataOnly)
      // ALL amount changes (increases AND decreases) on confirmed bilateral debts & dated request cashflows ALWAYS require counterparty approval!
      // (Unilateral reductions by Creditor must be done exclusively through the Creditor Waiver / "تنازل" button.)
      if (!isDatedRequestCashflow && (isSinglePartyDirect || (isCreditor && metadataOnly))) {
        if (isSinglePartyDirect && isDirectEditLimitReachedInLast24Hours(tx)) {
          const limErr = getUnifiedLimitReachedMessage(isArabic);
          showToast(limErr);
          return { ok: false, error: limErr };
        }
        if (!isSinglePartyDirect && !tx.isDirectDebt && (tx.targetUsername || tx.senderUsername) && !metadataOnly && activeAccount.mode === 'ONLINE') {
          if (getNegotiationCountInLast24Hours(tx) >= 3) {
            const negLimErr = getUnifiedLimitReachedMessage(isArabic);
            showToast(negLimErr);
            return { ok: false, error: negLimErr };
          }
        }

        const prevTxsSnap = transactionsRef.current || transactions;
        const prevContactsSnap = contactsRef.current || contacts;
        const prevSettingsSnap = settingsRef.current || settings;

        const walletCurr = prevSettingsSnap.walletCurrency || 'USD';
        const currentCash = typeof currentWalletCashRef.current === 'number'
          ? currentWalletCashRef.current
          : (prevSettingsSnap.currentWalletCash ?? 0);
        const deltaCashInWallet = convertForTransaction(tx, Math.abs(deltaAmt), txCurr, walletCurr);

        let rawNextCash = currentCash;

        if (isSinglePartyDirect) {
          if (isCreditor) {
            // YOU_PAID_THEM: Lending money to contact ("دين لك")
            if (deltaAmt > 0.001) {
              // Increasing lent debt: extra cash leaves wallet!
              if (currentCash < deltaCashInWallet - 0.001) {
                const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
                const formattedRequired = formatRawInCurrency(deltaCashInWallet, walletCurr, isArabic);
                const err = isArabic
                  ? `⛔ لا يمكنك زيادة مبلغ الدين الذي أقرضته لأن رصيد محفظتك الحالي (${formattedCurrent}) غير كافٍ لتغطية الزيادة المطلوبة (${formattedRequired}). يرجى إضافة عوائد للمحفظة أولاً.`
                  : `⛔ Cannot increase the lent debt amount because your current wallet balance (${formattedCurrent}) is insufficient to cover the required increase (${formattedRequired}). Please add income to your wallet first.`;
                showToast(err);
                return { ok: false, error: err };
              }
              rawNextCash = currentCash - deltaCashInWallet;
            } else if (deltaAmt < -0.001) {
              // Decreasing lent debt (correction): refund excess cash back to wallet
              rawNextCash = currentCash + deltaCashInWallet;
            }
          } else {
            // THEY_PAID_YOU: Debt you owe to contact ("دين عليك")
            if (deltaAmt > 0.001) {
              // Increasing debt on you: you borrowed more money, cash enters wallet!
              rawNextCash = currentCash + deltaCashInWallet;
            } else if (deltaAmt < -0.001) {
              // Decreasing debt on you: reducing borrowed money means cash leaves wallet!
              if (currentCash < deltaCashInWallet - 0.001) {
                const formattedCurrent = formatRawInCurrency(currentCash, walletCurr, isArabic);
                const formattedDiff = formatRawInCurrency(deltaCashInWallet, walletCurr, isArabic);
                const formattedDeficit = formatRawInCurrency(Math.abs(currentCash - deltaCashInWallet), walletCurr, isArabic);
                const err = isArabic
                  ? `⛔ لا يمكن تخفيض مبلغ الدين عليك بهذا المقدار لأن رصيد المحفظة المتبقي (${formattedCurrent}) غير كافٍ لخصم الفارق (${formattedDiff}) وسيؤدي لعجز نقدي قدره (${formattedDeficit}).`
                  : `⛔ Cannot decrease the debt on you by this amount because your remaining wallet balance (${formattedCurrent}) is insufficient to deduct the difference (${formattedDiff}) and will lead to a cash deficit of (${formattedDeficit}).`;
                showToast(err);
                return { ok: false, error: err };
              }
              rawNextCash = currentCash - deltaCashInWallet;
            }
          }
        }

        const updatedWalletCash = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
          ? Math.round(rawNextCash)
          : Math.round(rawNextCash * 100) / 100;
        const updatedSettings = { ...prevSettingsSnap, currentWalletCash: updatedWalletCash };
        currentWalletCashRef.current = updatedWalletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;

        // Accurate remaining amount calculation strictly based on actual recorded repayments (never fake partial settlement)
        const nextTotalOrig = normalizedNew;
        const nextRemaining = Math.max(0, roundCurrencyAmount(normalizedNew - actualRepaid, txCurr));
        const nextTotalBaseUsd = convertForTransaction(tx, nextTotalOrig, txCurr, 'USD');

        const updatedReasons =
          Array.isArray(updates.newReasons) && updates.newReasons.length > 0
            ? updates.newReasons
            : tx.reasons;

        const case2ModId = `mod_debt_${Date.now()}_${generateSecureIdSuffix(6)}`;
        const updatedTxs = prevTxsSnap.map((t) => {
          if (isSettlementTransaction(t) || !isSameDebt(t, tx)) return t;
          const prevNote = t.note;
          const prevDueDate = t.dueDate;
          const prevReasons = Array.isArray(t.reasons) ? [...t.reasons] : (t.category ? [t.category] : undefined);
          const nextNoteVal = updates.newNote !== undefined ? (updates.newNote.trim() || undefined) : t.note;
          const nextDueVal = updates.newDueDate !== undefined ? updates.newDueDate : t.dueDate;
          const metaChanged =
            (nextNoteVal || '') !== (prevNote || '') ||
            (nextDueVal || '') !== (prevDueDate || '') ||
            JSON.stringify(updatedReasons || []) !== JSON.stringify(prevReasons || []);

          const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
          if (!metadataOnly || metaChanged) {
            modHist.push({
              modId: case2ModId,
              modifiedBy: authUser?.username || activeAccount.name,
              modifiedByRole: isSinglePartyDirect ? 'OWNER' : (isCreditor ? 'CREDITOR' : 'DEBTOR'),
              previousAmount: currentEffective,
              newAmount: normalizedNew,
              deltaAmount: deltaAmt,
              currency: txCurr,
              previousCurrency: (t.originalCurrency || txCurr) as CurrencyCode,
              previousNote: prevNote,
              newNote: nextNoteVal,
              previousDueDate: prevDueDate,
              newDueDate: nextDueVal,
              previousReasons: prevReasons,
              newReasons: updatedReasons,
              editKind: isSinglePartyDirect ? 'DIRECT_EDIT' : (metadataOnly ? 'METADATA' : 'AMOUNT'),
              modifiedAt: nowIso,
              reason: updates.newNote ? updates.newNote.trim() || undefined : undefined,
              status: 'APPLIED_DIRECTLY',
            });
          }
          const nextDirectEditTimestamps = (() => {
            if (!(isSinglePartyDirect && (!metadataOnly || metaChanged))) return t.directEditTimestamps;
            const det = Array.isArray(t.directEditTimestamps) ? [...t.directEditTimestamps] : [];
            let stampIso = nowIso;
            if (det.includes(stampIso)) {
              stampIso = new Date(new Date(nowIso).getTime() + det.length + 1).toISOString();
            }
            det.push(stampIso);
            return det;
          })();
          const nextNegTimestamps =
            !isSinglePartyDirect && !metadataOnly
              ? [
                  ...(Array.isArray(t.negotiationTimestamps) ? t.negotiationTimestamps : []),
                  nowIso,
                ]
              : t.negotiationTimestamps;
          const nextNegCount =
            !isSinglePartyDirect && !metadataOnly
              ? getNegotiationCountInLast24Hours({
                  ...t,
                  negotiationTimestamps: nextNegTimestamps,
                  amountModificationHistory: modHist,
                })
              : t.negotiationCount;
          const nextT: Transaction = {
            ...t,
            originalAmount: nextTotalOrig,
            remainingAmount: nextRemaining,
            settled: nextRemaining <= 0,
            settledAt: nextRemaining <= 0 ? (t.settledAt || nowIso) : t.settledAt,
            signedAmount: isCreditor ? -Math.abs(nextTotalBaseUsd) : Math.abs(nextTotalBaseUsd),
            note: nextNoteVal,
            dueDate: nextDueVal,
            reasons: updatedReasons,
            category: updatedReasons && updatedReasons.length > 0 ? updatedReasons[0] : t.category,
            amountModificationHistory: modHist,
            ...(nextDirectEditTimestamps ? { directEditTimestamps: nextDirectEditTimestamps } : {}),
            ...(nextNegTimestamps ? { negotiationTimestamps: nextNegTimestamps } : {}),
            ...(nextNegCount !== undefined ? { negotiationCount: nextNegCount } : {}),
            updatedAt: nowIso,
          };
          delete nextT.pendingAmountModification;
          return nextT;
        });

        const case2AAliases = buildEditTxAliases(tx);
        const prevCase2ATxsById = capturePreEditTxsMap(prevTxsSnap, case2AAliases);
        const case2AWalletDelta = updatedWalletCash - currentCash;

        // Recalculate contact net debt balances with 100% precision from active confirmed debts
        const updatedContacts = recalculateContactBalances(prevContactsSnap, updatedTxs);
        contactsRef.current = updatedContacts;
        setContacts(updatedContacts);
        storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

        transactionsRef.current = updatedTxs;
        setTransactions(updatedTxs);
        settingsRef.current = updatedSettings;
        setSettings(updatedSettings);
        storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

        if (activeAccount.mode === 'ONLINE' && authUser) {
          apiService.updateSessionUser({ walletCash: updatedWalletCash });
          saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });

          const myCleanCaseA = (authUser.username || '').toLowerCase();
          const counterparty = (!isSinglePartyDirect && (tx.targetUsername || tx.senderUsername))
            ? (tx.senderUsername && tx.senderUsername.toLowerCase() !== myCleanCaseA
                ? tx.senderUsername.replace(/^@/, '')
                : (tx.targetUsername || tx.contactName || '').replace(/^@/, ''))
            : undefined;

          const mutEpoch = activeAccountEpochRef.current;
          markEditTxAliasesInFlight(case2AAliases);
          addInFlightTxAliases(case2AAliases);
          pendingEditCountRef.current += 1;
          let case2ACommitted = false;
          let case2AErr: string | undefined;

          await new Promise<void>((resolveCase2A) => {
            const runQueuedCase2A = async () => {
              if (mutEpoch !== activeAccountEpochRef.current) return;
              try {
                const outcome = await runTrackedMutation(
                  executeOptimisticMutationWithRollback({
                    mutate: () =>
                      apiService.modifyConfirmedDebt({
                        transactionId: tx.id,
                        accountId: activeAccount.id,
                        actorUsername: authUser.username,
                        ...(counterparty ? { counterpartyUsername: counterparty } : {}),
                        actionType: 'PROPOSE_OR_APPLY',
                        newAmount: normalizedNew,
                        currency: txCurr,
                        newNote: updates.newNote,
                        newReasons: updates.newReasons,
                        newDueDate: updates.newDueDate,
                        reason: updates.newNote,
                        modId: case2ModId,
                        modifiedAt: nowIso,
                      }),
                    requireAppliedImmediately: true,
                    onForceLogout: (err) => {
                      case2AErr = err;
                      forcedLogoutHandlerRef.current(err);
                    },
                    onRollback: (err) => {
                      if (mutEpoch !== activeAccountEpochRef.current) return;
                      case2AErr = formatServerOrOfflineError(
                        err,
                        '⚠️ تعذر حفظ تعديل الدين في السيرفر، تم التراجع عن التحديث المحلي',
                        '⚠️ Server rejected debt edit; local changes reverted'
                      );
                      executeSurgicalEditRollback({
                        txAliases: case2AAliases,
                        prevTxsById: prevCase2ATxsById,
                        walletCashDeltaApplied: case2AWalletDelta,
                        errMsg: err,
                        fallbackErrMsg: case2AErr,
                      });
                    },
                    onCommit: (resWalletCash, res) => {
                      if (mutEpoch !== activeAccountEpochRef.current) return;
                      case2ACommitted = true;
                      const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
                      editQueueAnyCommittedRef.current = true;
                      if (typeof resWalletCash === 'number') {
                        editQueueLastServerCashRef.current = resWalletCash;
                      }
                      let finalCase2WalletCash =
                        typeof currentWalletCashRef.current === 'number'
                          ? currentWalletCashRef.current
                          : updatedWalletCash;
                      let finalCase2Settings = settingsRef.current;
                      let finalCase2Txs = transactionsRef.current || updatedTxs;
                      if (typeof resWalletCash === 'number' && isLastEditInQueue) {
                        finalCase2WalletCash = resWalletCash;
                        currentWalletCashRef.current = resWalletCash;
                        lastLocalWalletCashMutationRef.current = Date.now();
                        finalCase2Settings = { ...settingsRef.current, currentWalletCash: resWalletCash };
                        settingsRef.current = finalCase2Settings;
                        setSettings(finalCase2Settings);
                        storageService.saveSettings(finalCase2Settings, activeAccount.id, activeAccount.mode);
                        storageService.saveWalletCash(resWalletCash, activeAccount.id, activeAccount.mode);
                        apiService.updateSessionUser({ walletCash: resWalletCash });
                        saveRegisteredUser({ ...authUser, walletCash: resWalletCash });
                      }
                      const srvModTx = (res as any)?.transaction as Transaction | undefined;
                      if (srvModTx?.id) {
                        finalCase2Txs = deduplicateLedgerTransactions(
                          finalCase2Txs.map((ut) => {
                            if (isSettlementTransaction(ut) || !isSameDebt(ut, tx)) return ut;
                            const rec = reconcilePendingAmountModification(ut, srvModTx);
                            return {
                              ...ut,
                              ...srvModTx,
                              signedAmount: ut.signedAmount,
                              amountModificationHistory: rec.amountModificationHistory,
                              ...(isSinglePartyDirect && (res as any).serverWalletApplied ? { serverWalletApplied: true } : {}),
                            };
                          })
                        );
                        transactionsRef.current = finalCase2Txs;
                        setTransactions(finalCase2Txs);
                        storageService.saveTransactions(finalCase2Txs, activeAccount.id, activeAccount.mode);
                      } else if (isSinglePartyDirect && (res as any).serverWalletApplied) {
                        finalCase2Txs = finalCase2Txs.map((ut) =>
                          !isSettlementTransaction(ut) && isSameDebt(ut, tx)
                            ? { ...ut, serverWalletApplied: true }
                            : ut
                        );
                        transactionsRef.current = finalCase2Txs;
                        setTransactions(finalCase2Txs);
                        storageService.saveTransactions(finalCase2Txs, activeAccount.id, activeAccount.mode);
                      }
                      if (Array.isArray((res as any)?.deletedNotificationIds) && (res as any).deletedNotificationIds.length > 0) {
                        notificationService.mergeServerNotifications([], activeAccount.id, (res as any).deletedNotificationIds);
                      }
                      if (isLastEditInQueue) {
                        editQueueLastSyncedRef.current = true;
                        syncCurrentLedger(contactsRef.current || updatedContacts, finalCase2Txs, finalCase2WalletCash, finalCase2Settings);
                        broadcastRealtimeSync();
                      }
                    },
                  })
                );
                if (outcome.kind !== 'COMMIT') {
                  case2ACommitted = false;
                }
              } catch (err: any) {
                case2ACommitted = false;
                if (!case2AErr) {
                  case2AErr = formatServerOrOfflineError(
                    err,
                    '⚠️ تعذر حفظ تعديل الدين في السيرفر، تم التراجع عن التحديث المحلي',
                    '⚠️ Server rejected debt edit; local changes reverted'
                  );
                }
              } finally {
                unmarkEditTxAliasesInFlight(case2AAliases);
                removeInFlightTxAliases(case2AAliases);
                pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
                if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
                  if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                    let drainCash = currentWalletCashRef.current;
                    let drainSettings = settingsRef.current;
                    if (
                      typeof editQueueLastServerCashRef.current === 'number' &&
                      inFlightEditTxIdsRef.current.size === 0
                    ) {
                      drainCash = editQueueLastServerCashRef.current;
                      currentWalletCashRef.current = drainCash;
                      drainSettings = { ...settingsRef.current, currentWalletCash: drainCash };
                      settingsRef.current = drainSettings;
                      setSettings(drainSettings);
                      storageService.saveSettings(drainSettings, activeAccount.id, activeAccount.mode);
                      storageService.saveWalletCash(drainCash, activeAccount.id, activeAccount.mode);
                      apiService.updateSessionUser({ walletCash: drainCash });
                      saveRegisteredUser({ ...authUser, walletCash: drainCash });
                    }
                    syncCurrentLedger(contactsRef.current, transactionsRef.current, drainCash, drainSettings);
                    broadcastRealtimeSync();
                  }
                  editQueueAnyCommittedRef.current = false;
                  editQueueLastSyncedRef.current = false;
                  editQueueLastServerCashRef.current = undefined;
                  flushDeferredAutoBackupIfIdle(mutEpoch);
                }
              }
            };
            editQueueRef.current = editQueueRef.current
              .then(runQueuedCase2A, runQueuedCase2A)
              .finally(() => resolveCase2A());
          });
          if (!case2ACommitted) {
            return { ok: false, error: case2AErr };
          }
        } else {
          syncCurrentLedger(updatedContacts, updatedTxs, updatedWalletCash, updatedSettings);
        }

        showToast(
          isArabic
            ? `✓ تم تحديث مبلغ وتفاصيل الدين إلى (${normalizedNew} ${txCurr}) بنجاح`
            : `✓ Debt amount and details updated to (${normalizedNew} ${txCurr}) successfully`
        );
        return { ok: true };
      }

      // ONLINE BILATERAL REQUEST:
      // Triggered on ANY amount modification (increase OR decrease by either Creditor or Debtor), currency change, or dated request cashflow edit!
      if (activeAccount.mode === 'ONLINE' && !tx.isDirectDebt && (!tx.isDirectCashflow || isDatedRequestCashflow) && getNegotiationCountInLast24Hours(tx) >= 3) {
        const limErr = getUnifiedLimitReachedMessage(isArabic);
        showToast(limErr);
        return { ok: false, error: limErr };
      }

      const onlineWalletCurr = settings.walletCurrency || 'USD';
      const onlineCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (settings.currentWalletCash ?? 0);
      const onlineDeltaCash = convertForTransaction(tx, Math.abs(deltaAmt), txCurr, onlineWalletCurr);

      if (!isDatedRequestCashflow && isCreditor && deltaAmt > 0.001) {
        if (onlineCash < onlineDeltaCash - 0.001) {
          const formattedCurrent = formatRawInCurrency(onlineCash, onlineWalletCurr, isArabic);
          const formattedRequired = formatRawInCurrency(onlineDeltaCash, onlineWalletCurr, isArabic);
          const err = isArabic
            ? `⛔ لا يمكنك طلب زيادة مبلغ الدين لأن رصيد محفظتك الحالي (${formattedCurrent}) غير كافٍ لإقراض هذا المبلغ الإضافي (${formattedRequired}).`
            : `⛔ Cannot request increasing the debt amount because your current wallet balance (${formattedCurrent}) is insufficient to lend this extra amount (${formattedRequired}).`;
          showToast(err);
          return { ok: false, error: err };
        }
      }

      if (!isDatedRequestCashflow && !isCreditor && deltaAmt < -0.001) {
        if (onlineCash < onlineDeltaCash - 0.001) {
          const formattedCurrent = formatRawInCurrency(onlineCash, onlineWalletCurr, isArabic);
          const formattedDiff = formatRawInCurrency(onlineDeltaCash, onlineWalletCurr, isArabic);
          const err = isArabic
            ? `⛔ لا يمكنك طلب تخفيض مبلغ الدين عليك بهذا المقدار لأن رصيد محفظتك المتبقي (${formattedCurrent}) غير كافٍ لخصم الفارق (${formattedDiff}).`
            : `⛔ Cannot request decreasing the debt on you by this amount because your remaining wallet balance (${formattedCurrent}) is insufficient to deduct the difference (${formattedDiff}).`;
          showToast(err);
          return { ok: false, error: err };
        }
      }
      if (!isDatedRequestCashflow && metadataOnly && !isCreditor) {
        const err = isArabic
          ? '⚠️ لا يمكن للمدين تعديل ملاحظات المعاملة الموثقة دون تغيير المبلغ وطلب موافقة الدائن'
          : '⚠️ Debtor cannot edit confirmed transaction notes without changing the amount and requesting creditor approval';
        showToast(err);
        return { ok: false, error: err };
      }

      const actorHandle = authUser?.username || activeAccount.name;
      const case2PendingModId = `mod_debt_${Date.now()}_${generateSecureIdSuffix(6)}`;
      const pendingModObj: NonNullable<Transaction['pendingAmountModification']> = {
        modId: case2PendingModId,
        requestedBy: actorHandle,
        requestedByRole: isCreditor ? 'CREDITOR' : 'DEBTOR',
        previousAmount: currentEffective,
        newAmount: normalizedNew,
        deltaAmount: deltaAmt,
        currency: txCurr,
        previousCurrency: (tx.originalCurrency || txCurr) as CurrencyCode,
        previousNote: tx.note,
        newNote: updates.newNote,
        previousReasons: Array.isArray(tx.reasons) ? [...tx.reasons] : (tx.category ? [tx.category] : undefined),
        newReasons: updates.newReasons,
        previousDueDate: tx.dueDate,
        newDueDate: updates.newDueDate,
        reason: updates.newNote,
        status: 'PENDING',
        requestedAt: nowIso,
      };

      const prevTxsCaseB = transactionsRef.current || transactions;
      const case2BAliases = buildEditTxAliases(tx);
      const prevCase2BTxsById = capturePreEditTxsMap(prevTxsCaseB, case2BAliases);
      const updatedNegTimestampsCaseB = [...(Array.isArray(tx.negotiationTimestamps) ? tx.negotiationTimestamps : []), nowIso];
      const newRoundsCaseB = getNegotiationCountInLast24Hours({
        ...tx,
        negotiationTimestamps: updatedNegTimestampsCaseB,
        pendingAmountModification: pendingModObj,
      });
      const updatedTxs = prevTxsCaseB.map((t) => {
        if (isSettlementTransaction(t) || !isSameDebt(t, tx)) return t;
        const perCopyNegTs = [...(Array.isArray(t.negotiationTimestamps) ? t.negotiationTimestamps : [])];
        if (!perCopyNegTs.includes(nowIso)) perCopyNegTs.push(nowIso);
        return {
          ...t,
          negotiationTimestamps: perCopyNegTs,
          negotiationCount: Math.max(newRoundsCaseB, getNegotiationCountInLast24Hours({ ...t, negotiationTimestamps: perCopyNegTs, pendingAmountModification: pendingModObj })),
          pendingAmountModification: pendingModObj,
          updatedAt: nowIso,
        };
      });
      transactionsRef.current = updatedTxs;
      setTransactions(updatedTxs);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

      if (authUser) {
        const myClean = authUser.username.toLowerCase();
        const counterparty =
          tx.senderUsername && tx.senderUsername.toLowerCase() !== myClean
            ? tx.senderUsername
            : tx.targetUsername || tx.contactName.replace(/^@/, '');
        const mutEpoch = activeAccountEpochRef.current;
        markEditTxAliasesInFlight(case2BAliases);
        addInFlightTxAliases(case2BAliases);
        pendingEditCountRef.current += 1;
        let case2BOk = false;
        let case2BErr: string | undefined;
        let case2BShouldToastDefault = false;
        let case2BSuccessMsg: string | undefined;

        await new Promise<void>((resolveCase2B) => {
          const runQueuedCase2B = async () => {
            if (mutEpoch !== activeAccountEpochRef.current) return;
            try {
              const res = await runTrackedMutation(
                apiService.modifyConfirmedDebt({
                  transactionId: tx.id,
                  accountId: activeAccount.id,
                  actorUsername: authUser.username,
                  counterpartyUsername: counterparty,
                  actionType: 'PROPOSE_OR_APPLY',
                  newAmount: normalizedNew,
                  currency: txCurr,
                  newNote: updates.newNote,
                  newReasons: updates.newReasons,
                  newDueDate: updates.newDueDate,
                  reason: updates.newNote,
                  modId: case2PendingModId,
                  requestedAt: nowIso,
                  modifiedAt: nowIso,
                })
              );
              if (mutEpoch !== activeAccountEpochRef.current) return;
              if (res && (res.accountDeleted || res.sessionRevoked)) {
                case2BErr = res.error;
                forcedLogoutHandlerRef.current(res.error);
                return;
              }
              if (!res || res.success === false) {
                case2BErr = formatServerOrOfflineError(
                  res,
                  '⚠️ تعذر إرسال طلب تعديل مبلغ الدين للسيرفر، تم التراجع عن التحديث المحلي',
                  '⚠️ Failed to send debt modification request; local changes reverted'
                );
                executeSurgicalEditRollback({
                  txAliases: case2BAliases,
                  prevTxsById: prevCase2BTxsById,
                  walletCashDeltaApplied: 0,
                  errMsg: res?.error || case2BErr,
                  fallbackErrMsg: case2BErr,
                });
                return;
              }
              case2BOk = true;
              const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
              editQueueAnyCommittedRef.current = true;
              const authTx = (res as any)?.transaction as Transaction | undefined;
              const serverPendingMod = (res as any)?.pendingAmountModification || pendingModObj;
              const latestTxsCaseB = transactionsRef.current || updatedTxs;
              const finalTxsCaseB = latestTxsCaseB.map((t) => {
                if (isSettlementTransaction(t) || !isSameDebt(t, tx)) return t;
                if (authTx) {
                  return { ...t, ...authTx, signedAmount: t.signedAmount };
                }
                return { ...t, pendingAmountModification: serverPendingMod };
              });
              transactionsRef.current = finalTxsCaseB;
              setTransactions(finalTxsCaseB);
              storageService.saveTransactions(finalTxsCaseB, activeAccount.id, activeAccount.mode);
              if (Array.isArray((res as any)?.deletedNotificationIds) && (res as any).deletedNotificationIds.length > 0) {
                notificationService.mergeServerNotifications([], activeAccount.id, (res as any).deletedNotificationIds);
              }
              if (isLastEditInQueue) {
                editQueueLastSyncedRef.current = true;
                syncCurrentLedger(contactsRef.current, finalTxsCaseB);
                broadcastRealtimeSync();
              }
              if (res.success && res.message) {
                case2BSuccessMsg = translateServerMessage(res.message, settingsRef.current.language);
              } else {
                case2BShouldToastDefault = true;
              }
            } catch (err: any) {
              if (mutEpoch !== activeAccountEpochRef.current) return;
              case2BErr = formatServerOrOfflineError(
                err,
                '⚠️ تعذر إرسال طلب تعديل مبلغ الدين للسيرفر، تم التراجع عن التحديث المحلي',
                '⚠️ Failed to send debt modification request; local changes reverted'
              );
              executeSurgicalEditRollback({
                txAliases: case2BAliases,
                prevTxsById: prevCase2BTxsById,
                walletCashDeltaApplied: 0,
                errMsg: case2BErr,
                fallbackErrMsg: case2BErr,
              });
            } finally {
              unmarkEditTxAliasesInFlight(case2BAliases);
              removeInFlightTxAliases(case2BAliases);
              pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
              if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
                if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                  syncCurrentLedger(contactsRef.current, transactionsRef.current, currentWalletCashRef.current, settingsRef.current);
                  broadcastRealtimeSync();
                }
                editQueueAnyCommittedRef.current = false;
                editQueueLastSyncedRef.current = false;
                editQueueLastServerCashRef.current = undefined;
                flushDeferredAutoBackupIfIdle(mutEpoch);
              }
            }
          };
          editQueueRef.current = editQueueRef.current
            .then(runQueuedCase2B, runQueuedCase2B)
            .finally(() => resolveCase2B());
        });
        if (!case2BOk) {
          return { ok: false, error: case2BErr };
        }
        if (case2BSuccessMsg) {
          showToast(case2BSuccessMsg);
          return { ok: true };
        }
        if (!case2BShouldToastDefault) {
          return { ok: true };
        }
      } else {
        syncCurrentLedger(contactsRef.current, updatedTxs);
      }

      showToast(
        isDatedRequestCashflow
          ? (isArabic
              ? `⏳ تم إرسال طلب تعديل المعاملة بأجل (${currentEffective} ← ${normalizedNew} ${txCurr}) للطرف الآخر وبانتظار موافقته`
              : `⏳ Dated transaction modification request (${currentEffective} -> ${normalizedNew} ${txCurr}) sent to counterparty and awaiting approval`)
          : (isArabic
              ? `⏳ تم إرسال طلب تعديل مبلغ الدين (${currentEffective} ← ${normalizedNew} ${txCurr}) للطرف الآخر وبانتظار موافقته`
              : `⏳ Debt amount modification request (${currentEffective} -> ${normalizedNew} ${txCurr}) sent to counterparty and awaiting approval`)
      );
      return { ok: true };
    }

    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };

    // Silent max 3 edits per 24 hours on PENDING_APPROVAL transactions (logic-only limit)
    const pendingEditsLast24h = getPendingEditCountInLast24Hours(tx);
    if (pendingEditsLast24h >= 3) {
      const pendLimErr = getUnifiedLimitReachedMessage(isArabic);
      showToast(pendLimErr);
      return { ok: false, error: pendLimErr };
    }

    const prevTxsPendingSnap = transactionsRef.current || transactions;
    const prevContactsPendingSnap = contactsRef.current || contacts;
    const prevSettingsPendingSnap = settingsRef.current || settings;
    const editPendingIso = new Date().toISOString();
    const pendingTargetCurr = (updates.newCurrency || tx.originalCurrency || prevSettingsPendingSnap.currency || 'USD') as CurrencyCode;
    const pendingNewAmt = updates.newAmount !== undefined ? updates.newAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
    const pendingMinAmt = isZeroDecimalCurrency(pendingTargetCurr) ? 1 : 0.05;
    if (isNaN(pendingNewAmt) || pendingNewAmt < pendingMinAmt) {
      const pendMinErr = isArabic
        ? `⛔ خطأ: لا يمكن أن يكون المبلغ أقل من ${pendingMinAmt} ${pendingTargetCurr}!`
        : `⛔ Error: Amount cannot be less than ${pendingMinAmt} ${pendingTargetCurr}!`;
      showToast(pendMinErr);
      return { ok: false, error: pendMinErr };
    }

    const walletCurrPending = prevSettingsPendingSnap.walletCurrency || 'USD';
    const currentCashPending = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (prevSettingsPendingSnap.currentWalletCash ?? 0);
    let nextWalletCashPending = currentCashPending;
    let walletCashChangedPending = false;

    if ((tx.signedAmount || 0) < 0) {
      const pendingWalletCheck = evaluateEditAmountWalletSufficiency(
        tx,
        pendingNewAmt,
        pendingTargetCurr,
        currentCashPending,
        walletCurrPending
      );
      if (pendingWalletCheck.isExceedingWallet) {
        const maxFormatted =
          pendingWalletCheck.maxAllowedAmount !== null
            ? formatRawInCurrency(pendingWalletCheck.maxAllowedAmount, pendingTargetCurr, isArabic)
            : formatRawInCurrency(0, pendingTargetCurr, isArabic);
        const walletErr = isArabic
          ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxFormatted}`
          : `Insufficient wallet balance. Maximum allowed amount: ${maxFormatted}`;
        showToast(walletErr);
        return { ok: false, error: walletErr };
      }
      nextWalletCashPending = ['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurrPending)
        ? Math.round(pendingWalletCheck.projectedWalletCash)
        : Math.round(pendingWalletCheck.projectedWalletCash * 100) / 100;
      walletCashChangedPending = Math.abs(nextWalletCashPending - currentCashPending) > 0.0001;
    }

    let replacedOne = false;
    const pendingModId = `mod_pend_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const updatedTxs: Transaction[] = [];

    for (const t of prevTxsPendingSnap) {
      const isTarget =
        t.id === tx.id ||
        (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) ||
        (t.originalTxId && (t.originalTxId === tx.id || t.originalTxId === tx.originalTxId));

      if (isTarget) {
        if (!replacedOne) {
          const isNegative = (t.signedAmount || 0) < 0;
          const prevAmt = t.originalAmount !== undefined ? Number(t.originalAmount) : Math.abs(t.signedAmount || 0);
          const prevCurr = (t.originalCurrency || prevSettingsPendingSnap.currency || 'USD') as CurrencyCode;
          const prevNote = t.note;
          const prevDueDate = t.dueDate;
          const prevReasons = Array.isArray(t.reasons) ? [...t.reasons] : (t.category ? [t.category] : undefined);
          const targetCurrency = (updates.newCurrency || t.originalCurrency || prevSettingsPendingSnap.currency || 'USD') as CurrencyCode;
          const newAmt = updates.newAmount !== undefined ? updates.newAmount : (t.originalAmount || Math.abs(t.signedAmount));
          const baseUsd = convertForTransaction(t, newAmt, targetCurrency, 'USD');
          const updatedReasons =
            Array.isArray(updates.newReasons) && updates.newReasons.length > 0
              ? updates.newReasons
              : t.reasons;
          const nextNoteVal = updates.newNote !== undefined ? (updates.newNote.trim() || undefined) : t.note;
          const nextDueVal = updates.newDueDate !== undefined ? updates.newDueDate : t.dueDate;

          const hasAnyChange =
            Math.abs(newAmt - prevAmt) > 0.0001 ||
            targetCurrency !== prevCurr ||
            (nextNoteVal || '') !== (prevNote || '') ||
            (nextDueVal || '') !== (prevDueDate || '') ||
            JSON.stringify(updatedReasons || []) !== JSON.stringify(prevReasons || []);

          const isOnlinePendingEdit = activeAccount.mode === 'ONLINE' && Boolean(authUser);
          const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
          let nextPendingEditTimestamps = Array.isArray(t.pendingEditTimestamps) ? [...t.pendingEditTimestamps] : [];
          if (hasAnyChange && !isOnlinePendingEdit) {
            modHist.push({
              modId: pendingModId,
              modifiedBy: authUser?.username || activeAccount.name,
              modifiedByRole: isNegative ? 'CREDITOR' : 'DEBTOR',
              previousAmount: prevAmt,
              newAmount: newAmt,
              deltaAmount: Math.round((newAmt - prevAmt) * 100) / 100,
              currency: targetCurrency,
              previousCurrency: prevCurr,
              previousNote: prevNote,
              newNote: nextNoteVal,
              previousDueDate: prevDueDate,
              newDueDate: nextDueVal,
              previousReasons: prevReasons,
              newReasons: updatedReasons,
              editKind: 'PENDING_REQUEST_EDIT',
              modifiedAt: editPendingIso,
              status: 'APPLIED_DIRECTLY',
            });
            if (!nextPendingEditTimestamps.includes(editPendingIso)) {
              nextPendingEditTimestamps.push(editPendingIso);
            }
          }

          updatedTxs.push({
            ...t,
            originalAmount: newAmt,
            signedAmount: isNegative ? -Math.abs(baseUsd) : Math.abs(baseUsd),
            originalCurrency: targetCurrency,
            ...(t.settlementRateType === 'FIXED_AT_CREATION'
              ? { fixedRateFromUSD: getTxEffectiveRateFromUSD(t, targetCurrency) }
              : {}),
            note: nextNoteVal,
            dueDate: nextDueVal,
            reasons: updatedReasons,
            category: updatedReasons && updatedReasons.length > 0 ? updatedReasons[0] : t.category,
            remainingAmount: t.remainingAmount !== undefined ? newAmt : undefined,
            amountModificationHistory: modHist.length > 0 ? modHist : t.amountModificationHistory,
            ...(nextPendingEditTimestamps.length > 0 ? { pendingEditTimestamps: nextPendingEditTimestamps } : {}),
            updatedAt: editPendingIso,
          });
          replacedOne = true;
        }
      } else {
        updatedTxs.push(t);
      }
    }

    const pendingEditAliases = buildEditTxAliases(tx);
    const prevPendingTxsById = capturePreEditTxsMap(prevTxsPendingSnap, pendingEditAliases);
    const pendingWalletDelta = walletCashChangedPending ? (nextWalletCashPending - currentCashPending) : 0;

    const dedupedUpdatedTxs = deduplicateLedgerTransactions(updatedTxs);
    const updatedContacts = recalculateContactBalances(prevContactsPendingSnap, dedupedUpdatedTxs);
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    transactionsRef.current = dedupedUpdatedTxs;
    setTransactions(dedupedUpdatedTxs);
    storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);

    let effectiveSettingsForSync = prevSettingsPendingSnap;
    if (walletCashChangedPending) {
      effectiveSettingsForSync = { ...prevSettingsPendingSnap, currentWalletCash: nextWalletCashPending };
      currentWalletCashRef.current = nextWalletCashPending;
      lastLocalWalletCashMutationRef.current = Date.now();
      settingsRef.current = effectiveSettingsForSync;
      setSettings(effectiveSettingsForSync);
      storageService.saveSettings(effectiveSettingsForSync, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(nextWalletCashPending, activeAccount.id, activeAccount.mode);
      if (activeAccount.mode === 'ONLINE' && authUser) {
        apiService.updateSessionUser({ walletCash: nextWalletCashPending });
        saveRegisteredUser({ ...authUser, walletCash: nextWalletCashPending });
      }
    }

    if (activeAccount.mode === 'ONLINE' && authUser) {
      // Set extended mutation cooldown so background polling doesn't overwrite the edit with stale server data
      mutationCooldownUntilRef.current = Date.now() + 6000;
      const mutEpoch = activeAccountEpochRef.current;
      markEditTxAliasesInFlight(pendingEditAliases);
      addInFlightTxAliases(pendingEditAliases);
      pendingEditCountRef.current += 1;
      let pendingEditOk = false;
      let pendingEditErr: string | undefined;

      const rollbackPendingEdit = (errMsg?: string) => {
        if (mutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalEditRollback({
          txAliases: pendingEditAliases,
          prevTxsById: prevPendingTxsById,
          walletCashDeltaApplied: pendingWalletDelta,
          errMsg,
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر تعديل المعاملة المعلقة في السيرفر، تم التراجع'
            : '⚠️ Server rejected pending edit; local changes reverted',
        });
      };

      const queuedPendingEditPromise = new Promise<void>((resolvePendingEdit) => {
        const runQueuedPendingEdit = async () => {
          if (mutEpoch !== activeAccountEpochRef.current) return;
          try {
            const res = await runTrackedMutation(
              apiService.editPendingTransaction({
                transactionId: tx.id,
                accountId: activeAccount.id,
                senderUsername: authUser.username,
                ...(tx.targetUsername ? { targetUsername: tx.targetUsername } : {}),
                newAmount: updates.newAmount,
                newCurrency: updates.newCurrency,
                newNote: updates.newNote,
                newDueDate: updates.newDueDate,
                newReasons: updates.newReasons,
                modId: pendingModId,
                modifiedAt: editPendingIso,
              })
            );
            if (mutEpoch !== activeAccountEpochRef.current) return;
            if (res && (res.accountDeleted || res.sessionRevoked)) {
              pendingEditErr = res.error;
              forcedLogoutHandlerRef.current(res.error);
              return;
            }
            if (res && res.success) {
              pendingEditOk = true;
              const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
              editQueueAnyCommittedRef.current = true;
              if (typeof (res as any).walletCash === 'number') {
                editQueueLastServerCashRef.current = (res as any).walletCash;
              }
              let serverSyncedCash =
                typeof currentWalletCashRef.current === 'number'
                  ? currentWalletCashRef.current
                  : nextWalletCashPending;
              let serverSyncedSettings = settingsRef.current;
              if (typeof (res as any).walletCash === 'number' && isLastEditInQueue) {
                serverSyncedCash = (res as any).walletCash;
                currentWalletCashRef.current = serverSyncedCash;
                lastLocalWalletCashMutationRef.current = Date.now();
                serverSyncedSettings = { ...settingsRef.current, currentWalletCash: serverSyncedCash };
                settingsRef.current = serverSyncedSettings;
                setSettings(serverSyncedSettings);
                storageService.saveSettings(serverSyncedSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(serverSyncedCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: serverSyncedCash });
                saveRegisteredUser({ ...authUser, walletCash: serverSyncedCash });
              }
              let committedPendTxs = transactionsRef.current || dedupedUpdatedTxs;
              let committedPendContacts = contactsRef.current || updatedContacts;
              const srvPendTx = (res as any)?.transaction as Transaction | undefined;
              if (srvPendTx?.id) {
                const pendAliases = new Set(expandClientTxAliases(srvPendTx.id));
                const mappedPendTxs = committedPendTxs.map((t) =>
                  pendAliases.has(t.id) ? { ...t, ...srvPendTx, signedAmount: t.signedAmount } : t
                );
                transactionsRef.current = mappedPendTxs;
                committedPendTxs = deduplicateLedgerTransactions(mappedPendTxs);
                committedPendContacts = recalculateContactBalances(committedPendContacts, committedPendTxs);
                transactionsRef.current = committedPendTxs;
                contactsRef.current = committedPendContacts;
                setTransactions(committedPendTxs);
                setContacts(committedPendContacts);
                storageService.saveTransactions(committedPendTxs, activeAccount.id, activeAccount.mode);
                storageService.saveContacts(committedPendContacts, activeAccount.id, activeAccount.mode);
              }
              if (res.message) {
                showToast(translateServerMessage(res.message, settingsRef.current.language));
              } else {
                showToast(settingsRef.current.language === 'ar' ? 'تم تعديل المعاملة المعلقة بنجاح ✓' : 'Pending transaction updated successfully ✓');
              }
              if (isLastEditInQueue) {
                editQueueLastSyncedRef.current = true;
                syncCurrentLedger(committedPendContacts, committedPendTxs, serverSyncedCash, serverSyncedSettings);
                broadcastRealtimeSync();
              }
            } else {
              pendingEditErr = formatServerOrOfflineError(
                res,
                '⚠️ تعذر تعديل المعاملة المعلقة في السيرفر، تم التراجع',
                '⚠️ Server rejected pending edit; local changes reverted'
              );
              rollbackPendingEdit(res?.error || pendingEditErr);
            }
          } catch (err: any) {
            pendingEditErr = formatServerOrOfflineError(
              err,
              '⚠️ تعذر تعديل المعاملة المعلقة في السيرفر، تم التراجع',
              '⚠️ Server rejected pending edit; local changes reverted'
            );
            rollbackPendingEdit(pendingEditErr);
          } finally {
            unmarkEditTxAliasesInFlight(pendingEditAliases);
            removeInFlightTxAliases(pendingEditAliases);
            pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
            if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
              if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                let drainCash = currentWalletCashRef.current;
                let drainSettings = settingsRef.current;
                if (
                  typeof editQueueLastServerCashRef.current === 'number' &&
                  inFlightEditTxIdsRef.current.size === 0
                ) {
                  drainCash = editQueueLastServerCashRef.current;
                  currentWalletCashRef.current = drainCash;
                  drainSettings = { ...settingsRef.current, currentWalletCash: drainCash };
                  settingsRef.current = drainSettings;
                  setSettings(drainSettings);
                  storageService.saveSettings(drainSettings, activeAccount.id, activeAccount.mode);
                  storageService.saveWalletCash(drainCash, activeAccount.id, activeAccount.mode);
                  apiService.updateSessionUser({ walletCash: drainCash });
                  saveRegisteredUser({ ...authUser, walletCash: drainCash });
                }
                syncCurrentLedger(contactsRef.current, transactionsRef.current, drainCash, drainSettings);
                broadcastRealtimeSync();
              }
              editQueueAnyCommittedRef.current = false;
              editQueueLastSyncedRef.current = false;
              editQueueLastServerCashRef.current = undefined;
              flushDeferredAutoBackupIfIdle(mutEpoch);
            }
          }
        };
        editQueueRef.current = editQueueRef.current
          .then(runQueuedPendingEdit, runQueuedPendingEdit)
          .finally(() => resolvePendingEdit());
      });
      await queuedPendingEditPromise;
      return pendingEditOk ? { ok: true } : { ok: false, error: pendingEditErr };
    } else {
      syncCurrentLedger(updatedContacts, dedupedUpdatedTxs, nextWalletCashPending, effectiveSettingsForSync);
      showToast(settingsRef.current.language === 'ar' ? 'تم تعديل المعاملة المعلقة بنجاح ✓' : 'Pending transaction updated successfully ✓');
      return { ok: true };
    }
  };

  const handleRespondDebtModification = async (
    tx: Transaction,
    action: 'ACCEPT' | 'REJECT' | 'CANCEL'
  ): Promise<{ ok: boolean; error?: string }> => {
    if (isTransactionImmutableHistoryRecord(tx)) {
      const immErr = isArabic ? '⛔ هذا السجل التاريخي مقفل ولا يمكن تعديله' : '⛔ This locked historical record cannot be modified';
      showToast(immErr);
      return { ok: false, error: immErr };
    }
    const pendingMod = tx.pendingAmountModification;
    if (!pendingMod || pendingMod.status !== 'PENDING') return { ok: false };

    const modActionAliases = buildEditTxAliases(tx);
    if (Array.from(modActionAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }

    if (!requireOnlineNetworkForAction(
      '⚠️ يتطلب وضع الأونلاين اتصالاً بالإنترنت للرد على طلب تعديل الدين',
      '⚠️ Online mode requires an internet connection to respond to the debt modification request'
    )) {
      return {
        ok: false,
        error: getOfflineActionErrorText(
          '⚠️ يتطلب وضع الأونلاين اتصالاً بالإنترنت للرد على طلب تعديل الدين',
          '⚠️ Online mode requires an internet connection to respond to the debt modification request'
        ),
      };
    }

    const currentModTxsSnap = transactionsRef.current || transactions;
    const currentModContactsSnap = contactsRef.current || contacts;
    const currentModSettingsSnap = settingsRef.current || settings;

    const nowIso = new Date().toISOString();
    const isDatedRequestCashflow = Boolean(tx.isRequestCashflow && tx.dueDate);
    const isCreditor = isDatedRequestCashflow
      ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.signedAmount || 0) > 0)
      : (tx.signedAmount || 0) < 0;
    const txCurr = (pendingMod.currency || tx.originalCurrency || currentModSettingsSnap.currency || 'USD') as CurrencyCode;

    if (action === 'ACCEPT') {
      const approvedNewAmt = Number(pendingMod.newAmount);
      const actualRepaid = getTotalRepaidInDebtCurrency(tx, txCurr);
      if (actualRepaid > 0 && approvedNewAmt < actualRepaid - 0.0001) {
        const repErr = isArabic
          ? `⛔ لا يمكن قبول هذا التعديل لأن المبلغ الجديد (${approvedNewAmt} ${txCurr}) أقل من مجموع ما تم تسديده بالفعل (${actualRepaid} ${txCurr})`
          : `⛔ Cannot accept: new amount (${approvedNewAmt} ${txCurr}) is below already repaid total (${actualRepaid} ${txCurr})`;
        showToast(repErr);
        return { ok: false, error: repErr };
      }
      const prevAmt = Number(pendingMod.previousAmount);
      const modDelta = Number(pendingMod.deltaAmount);

      // Reconcile wallet cash for creditor and debtor when regular debt modification is accepted
      // (Skipped for unsettled dated request cashflows since wallet cash does not move until settlement):
      const walletCurr = currentModSettingsSnap.walletCurrency || 'USD';
      const currentCash = typeof currentWalletCashRef.current === 'number'
        ? currentWalletCashRef.current
        : (currentModSettingsSnap.currentWalletCash ?? 0);

      const acceptWalletCheck = evaluateIncomingDebtModificationWalletSufficiency(
        tx,
        pendingMod,
        currentCash,
        walletCurr
      );
      if (acceptWalletCheck.isInsufficient) {
        const maxFormatted =
          acceptWalletCheck.maxAllowedTotalAmount !== null
            ? formatRawInCurrency(acceptWalletCheck.maxAllowedTotalAmount, acceptWalletCheck.modCurrency, isArabic)
            : formatRawInCurrency(0, acceptWalletCheck.modCurrency, isArabic);
        const reqFormatted = formatRawInCurrency(acceptWalletCheck.requiredCashInWallet, walletCurr, isArabic);
        const availFormatted = formatRawInCurrency(Math.max(0, currentCash), walletCurr, isArabic);
        const walletErr = acceptWalletCheck.isCreditorIncrease
          ? isArabic
            ? `⛔ لا يوجد رصيد كافي في المحفظة لقبول هذه الزيادة أكبر مبلغ مسموح به: ${maxFormatted}`
            : `⛔ Insufficient wallet balance to accept this increase. Maximum allowed amount: ${maxFormatted}`
          : isArabic
          ? `⛔ لا يوجد رصيد كافي في المحفظة لقبول هذا التخفيض (المطلوب: ${reqFormatted} | المتاح: ${availFormatted})`
          : `⛔ Insufficient wallet balance to accept this reduction (Required: ${reqFormatted} | Available: ${availFormatted})`;
        showToast(walletErr);
        return { ok: false, error: walletErr };
      }

      const deltaCashInWallet = convertForTransaction(tx, Math.abs(modDelta), txCurr, walletCurr);
      const approvedInWallet = convertForTransaction(tx, approvedNewAmt, txCurr, walletCurr);
      const wasPendingPreMod = tx.status === 'PENDING_APPROVAL';
      const isPrepaidPreModCreditor = Boolean(isCreditor && tx.serverPrepaidDeducted === true && !tx.serverPrepaidRefunded);

      let rawNextCash = currentCash;
      if (!isDatedRequestCashflow) {
        if (wasPendingPreMod) {
          if (isCreditor) {
            if (isPrepaidPreModCreditor) {
              rawNextCash = modDelta > 0.001
                ? currentCash - deltaCashInWallet
                : (modDelta < -0.001 ? currentCash + deltaCashInWallet : currentCash);
            } else {
              rawNextCash = currentCash - approvedInWallet;
            }
          } else {
            rawNextCash = currentCash + approvedInWallet;
          }
        } else if (isCreditor) {
          if (modDelta > 0.001) {
            rawNextCash = currentCash - deltaCashInWallet;
          } else if (modDelta < -0.001) {
            rawNextCash = currentCash + deltaCashInWallet;
          }
        } else {
          if (modDelta > 0.001) {
            rawNextCash = currentCash + deltaCashInWallet;
          } else if (modDelta < -0.001) {
            rawNextCash = currentCash - deltaCashInWallet;
          }
        }
      }

      const updatedWalletCash = isDatedRequestCashflow
        ? currentCash
        : (['LBP', 'JPY', 'IRR', 'IQD'].includes(walletCurr)
            ? Math.round(rawNextCash)
            : Math.round(rawNextCash * 100) / 100);
      const updatedSettings = isDatedRequestCashflow
        ? currentModSettingsSnap
        : { ...currentModSettingsSnap, currentWalletCash: updatedWalletCash };
      if (!isDatedRequestCashflow) {
        currentWalletCashRef.current = updatedWalletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
      }

      const nextTotalOrig = approvedNewAmt;
      const nextRemaining = Math.max(0, roundCurrencyAmount(approvedNewAmt - actualRepaid, txCurr));
      const nextTotalBaseUsd = convertForTransaction(tx, nextTotalOrig, txCurr, 'USD');

      const updatedTxs = currentModTxsSnap.map((t) => {
        if (isSettlementTransaction(t) && t.id !== tx.id) return t;
        const isMatch =
          t.id === tx.id ||
          (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) ||
          (t.originalTxId && t.originalTxId === tx.id);
        if (!isMatch) return t;
        const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
        const acceptModId = pendingMod.modId || `mod_acc_${Date.now()}_${generateSecureIdSuffix(6)}`;
        if (!modHist.some((h) => h.modId && h.modId === acceptModId)) {
          modHist.push({
            modId: acceptModId,
            modifiedBy: pendingMod.requestedBy,
            modifiedByRole: pendingMod.requestedByRole,
            previousAmount: prevAmt,
            newAmount: approvedNewAmt,
            deltaAmount: modDelta,
            currency: txCurr,
            previousCurrency: pendingMod.previousCurrency,
            previousNote: pendingMod.previousNote ?? t.note,
            newNote: pendingMod.newNote,
            previousDueDate: pendingMod.previousDueDate ?? t.dueDate,
            newDueDate: pendingMod.newDueDate,
            previousReasons: pendingMod.previousReasons ?? t.reasons,
            newReasons: pendingMod.newReasons,
            editKind: Math.abs(modDelta) < 0.001 ? 'METADATA' : 'AMOUNT',
            requestedAt: pendingMod.requestedAt,
            modifiedAt: nowIso,
            reason: pendingMod.reason,
            status: 'ACCEPTED',
          });
        }
        const isNegativeSigned = isDatedRequestCashflow
          ? (t.flowType === 'EXPENSE' || t.requestCashflowKind === 'EXPENSE' || (t.signedAmount || 0) < 0)
          : isCreditor;
        const nextT: Transaction = {
          ...t,
          status: t.status === 'PENDING_APPROVAL' ? 'CONFIRMED' : t.status,
          isImmutable: isDatedRequestCashflow
            ? (nextRemaining <= 0)
            : (t.status === 'PENDING_APPROVAL' ? true : t.isImmutable),
          confirmedBy: t.status === 'PENDING_APPROVAL' ? (authUser?.username || activeAccount.name) : t.confirmedBy,
          originalAmount: nextTotalOrig,
          originalCurrency: txCurr,
          ...(t.settlementRateType === 'FIXED_AT_CREATION'
            ? { fixedRateFromUSD: getTxEffectiveRateFromUSD(t, txCurr) }
            : {}),
          remainingAmount: nextRemaining,
          settled: nextRemaining <= 0,
          settledAt: nextRemaining <= 0 ? (t.settledAt || nowIso) : t.settledAt,
          signedAmount: isNegativeSigned ? -Math.abs(nextTotalBaseUsd) : Math.abs(nextTotalBaseUsd),
          note: pendingMod.newNote !== undefined ? pendingMod.newNote : t.note,
          reasons:
            Array.isArray(pendingMod.newReasons) && pendingMod.newReasons.length > 0
              ? pendingMod.newReasons
              : t.reasons,
          category:
            Array.isArray(pendingMod.newReasons) && pendingMod.newReasons.length > 0
              ? pendingMod.newReasons[0]
              : t.category,
          dueDate: pendingMod.newDueDate || t.dueDate,
          amountModificationHistory: modHist,
          settlementLimitResetAt: nowIso,
          updatedAt: nowIso,
        };
        delete nextT.pendingAmountModification;
        return nextT;
      });

      const modAcceptAliases = buildEditTxAliases(tx);
      const prevModAcceptTxsById = capturePreEditTxsMap(currentModTxsSnap, modAcceptAliases);
      const modAcceptWalletDelta = isDatedRequestCashflow ? 0 : (updatedWalletCash - currentCash);

      const updatedContacts = recalculateContactBalances(currentModContactsSnap, updatedTxs);
      contactsRef.current = updatedContacts;
      setContacts(updatedContacts);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

      transactionsRef.current = updatedTxs;
      setTransactions(updatedTxs);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
      if (!isDatedRequestCashflow) {
        settingsRef.current = updatedSettings;
        setSettings(updatedSettings);
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);
      }
      const showModAcceptSuccessToast = () => {
        // Requester receives acceptance notification via server & polling; do not self-notify acceptor
        showToast(
          isDatedRequestCashflow
            ? (isArabic
                ? `✓ تم قبول واعتماد المبلغ الجديد للمعاملة بأجل (${approvedNewAmt} ${txCurr})`
                : `✓ New amount for dated transaction accepted and approved (${approvedNewAmt} ${txCurr})`)
            : (isArabic
                ? `✓ تم قبول واعتماد المبلغ الجديد للدين (${approvedNewAmt} ${txCurr})`
                : `✓ New debt amount accepted and approved (${approvedNewAmt} ${txCurr})`)
        );
      };

      let modAcceptOk = false;
      let modAcceptErr: string | undefined;
      if (activeAccount.mode === 'ONLINE' && authUser) {
        if (!isDatedRequestCashflow) {
          apiService.updateSessionUser({ walletCash: updatedWalletCash });
          saveRegisteredUser({ ...authUser, walletCash: updatedWalletCash });
        }
        const mutEpoch = activeAccountEpochRef.current;
        markEditTxAliasesInFlight(modAcceptAliases);
        addInFlightTxAliases(modAcceptAliases);
        addInFlightTxAction(modAcceptAliases, 'ACCEPT_MOD');
        pendingEditCountRef.current += 1;

        await new Promise<void>((resolveModAccept) => {
          const runQueuedModAccept = async () => {
            if (mutEpoch !== activeAccountEpochRef.current) return;
            try {
              const outcome = await runTrackedMutation(
                executeOptimisticMutationWithRollback({
                  mutate: () =>
                    apiService.modifyConfirmedDebt({
                      transactionId: tx.id,
                      accountId: activeAccount.id,
                      actorUsername: authUser.username,
                      counterpartyUsername: pendingMod.requestedBy,
                      actionType: 'ACCEPT',
                      modId: pendingMod.modId,
                      modifiedAt: nowIso,
                    }),
                  onForceLogout: (err) => {
                    modAcceptErr = err;
                    forcedLogoutHandlerRef.current(err);
                  },
                  onRollback: (err) => {
                    if (mutEpoch !== activeAccountEpochRef.current) return;
                    modAcceptErr = formatServerOrOfflineError(
                      err,
                      '⚠️ تعذر تأكيد قبول التعديل في السيرفر، تم التراجع عن التحديث المحلي',
                      '⚠️ Server rejected modification acceptance; local changes reverted'
                    );
                    executeSurgicalEditRollback({
                      txAliases: modAcceptAliases,
                      prevTxsById: prevModAcceptTxsById,
                      walletCashDeltaApplied: modAcceptWalletDelta,
                      errMsg: modAcceptErr,
                      fallbackErrMsg: modAcceptErr,
                    });
                  },
                  onCommit: (resWalletCash, resMod) => {
                    if (mutEpoch !== activeAccountEpochRef.current) return;
                    modAcceptOk = true;
                    const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
                    editQueueAnyCommittedRef.current = true;
                    if (!isDatedRequestCashflow && typeof resWalletCash === 'number') {
                      editQueueLastServerCashRef.current = resWalletCash;
                    }
                    let finalAccCash =
                      typeof currentWalletCashRef.current === 'number'
                        ? currentWalletCashRef.current
                        : updatedWalletCash;
                    let finalAccSettings = settingsRef.current;
                    if (!isDatedRequestCashflow && typeof resWalletCash === 'number' && isLastEditInQueue) {
                      finalAccCash = resWalletCash;
                      currentWalletCashRef.current = resWalletCash;
                      lastLocalWalletCashMutationRef.current = Date.now();
                      finalAccSettings = { ...settingsRef.current, currentWalletCash: resWalletCash };
                      settingsRef.current = finalAccSettings;
                      setSettings(finalAccSettings);
                      storageService.saveSettings(finalAccSettings, activeAccount.id, activeAccount.mode);
                      storageService.saveWalletCash(resWalletCash, activeAccount.id, activeAccount.mode);
                      apiService.updateSessionUser({ walletCash: resWalletCash });
                      saveRegisteredUser({ ...authUser, walletCash: resWalletCash });
                    }
                    let committedAccTxs = transactionsRef.current || updatedTxs;
                    let committedAccContacts = contactsRef.current || updatedContacts;
                    const srvAccTx = (resMod as any)?.transaction as Transaction | undefined;
                    if (srvAccTx?.id) {
                      committedAccTxs = committedAccTxs.map((t) =>
                        !isSettlementTransaction(t) && isSameDebt(t, tx)
                          ? { ...t, ...srvAccTx, signedAmount: t.signedAmount }
                          : t
                      );
                      committedAccContacts = recalculateContactBalances(committedAccContacts, committedAccTxs);
                      transactionsRef.current = committedAccTxs;
                      contactsRef.current = committedAccContacts;
                      setTransactions(committedAccTxs);
                      setContacts(committedAccContacts);
                      storageService.saveTransactions(committedAccTxs, activeAccount.id, activeAccount.mode);
                      storageService.saveContacts(committedAccContacts, activeAccount.id, activeAccount.mode);
                    }
                    const modAccTxIds = [tx.id, tx.originalTxId, srvAccTx?.id, srvAccTx?.originalTxId].filter(Boolean) as string[];
                    if (Array.isArray(resMod?.deletedNotificationIds) && resMod.deletedNotificationIds.length > 0) {
                      notificationService.mergeServerNotifications([], activeAccount.id, resMod.deletedNotificationIds);
                    }
                    notificationService.pruneExpiredPendingRequestNotifications({ modTxIds: modAccTxIds }, activeAccount.id);
                    if (isLastEditInQueue) {
                      editQueueLastSyncedRef.current = true;
                      syncCurrentLedger(committedAccContacts, committedAccTxs, finalAccCash, finalAccSettings);
                      broadcastRealtimeSync();
                    }
                    showModAcceptSuccessToast();
                  },
                })
              );
              if (outcome.kind !== 'COMMIT') {
                modAcceptOk = false;
              }
            } catch (err: any) {
              modAcceptOk = false;
              if (!modAcceptErr) {
                modAcceptErr = formatServerOrOfflineError(
                  err,
                  '⚠️ تعذر تأكيد قبول التعديل في السيرفر، تم التراجع عن التحديث المحلي',
                  '⚠️ Server rejected modification acceptance; local changes reverted'
                );
              }
            } finally {
              unmarkEditTxAliasesInFlight(modAcceptAliases);
              removeInFlightTxAliases(modAcceptAliases);
              removeInFlightTxAction(modAcceptAliases);
              pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
              if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
                if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                  let drainCash = currentWalletCashRef.current;
                  let drainSettings = settingsRef.current;
                  if (
                    typeof editQueueLastServerCashRef.current === 'number' &&
                    inFlightEditTxIdsRef.current.size === 0
                  ) {
                    drainCash = editQueueLastServerCashRef.current;
                    currentWalletCashRef.current = drainCash;
                    drainSettings = { ...settingsRef.current, currentWalletCash: drainCash };
                    settingsRef.current = drainSettings;
                    setSettings(drainSettings);
                    storageService.saveSettings(drainSettings, activeAccount.id, activeAccount.mode);
                    storageService.saveWalletCash(drainCash, activeAccount.id, activeAccount.mode);
                    apiService.updateSessionUser({ walletCash: drainCash });
                    saveRegisteredUser({ ...authUser, walletCash: drainCash });
                  }
                  syncCurrentLedger(contactsRef.current, transactionsRef.current, drainCash, drainSettings);
                  broadcastRealtimeSync();
                }
                editQueueAnyCommittedRef.current = false;
                editQueueLastSyncedRef.current = false;
                editQueueLastServerCashRef.current = undefined;
                flushDeferredAutoBackupIfIdle(mutEpoch);
              }
            }
          };
          editQueueRef.current = editQueueRef.current
            .then(runQueuedModAccept, runQueuedModAccept)
            .finally(() => resolveModAccept());
        });
        return modAcceptOk ? { ok: true } : { ok: false, error: modAcceptErr };
      } else {
        syncCurrentLedger(updatedContacts, updatedTxs, updatedWalletCash, updatedSettings);
        showModAcceptSuccessToast();
        return { ok: true };
      }
    }

    // REJECT or CANCEL
    const modRejAliases = buildEditTxAliases(tx);
    const prevModRejTxsById = capturePreEditTxsMap(currentModTxsSnap, modRejAliases);
    const updatedTxs = currentModTxsSnap.map((t) => {
      if (isSettlementTransaction(t) && t.id !== tx.id) return t;
      const isMatch =
        t.id === tx.id ||
        (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) ||
        (t.originalTxId && t.originalTxId === tx.id);
      if (!isMatch) return t;
      const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
      const rejModId = pendingMod.modId || `mod_rej_${Date.now()}_${generateSecureIdSuffix(6)}`;
      if (!modHist.some((h) => h.modId && h.modId === rejModId)) {
        modHist.push({
          modId: rejModId,
          modifiedBy: pendingMod.requestedBy,
          modifiedByRole: pendingMod.requestedByRole,
          previousAmount: pendingMod.previousAmount,
          newAmount: pendingMod.newAmount,
          deltaAmount: pendingMod.deltaAmount,
          currency: txCurr,
          previousCurrency: pendingMod.previousCurrency,
          previousNote: pendingMod.previousNote ?? t.note,
          newNote: pendingMod.newNote,
          previousDueDate: pendingMod.previousDueDate ?? t.dueDate,
          newDueDate: pendingMod.newDueDate,
          previousReasons: pendingMod.previousReasons ?? t.reasons,
          newReasons: pendingMod.newReasons,
          editKind: Math.abs(Number(pendingMod.deltaAmount || 0)) < 0.001 ? 'METADATA' : 'AMOUNT',
          requestedAt: pendingMod.requestedAt,
          modifiedAt: nowIso,
          reason:
            action === 'CANCEL'
              ? (isArabic ? 'تم إلغاء الطلب من المرسل' : 'Request cancelled by sender')
              : (isArabic ? 'تم رفض التعديل وبقي المبلغ الأصلي دون تغيير' : 'Modification rejected and original amount remained unchanged'),
          status: 'REJECTED',
        });
      }
      const nextT: Transaction = {
        ...t,
        amountModificationHistory: modHist,
        updatedAt: nowIso,
      };
      delete nextT.pendingAmountModification;
      return nextT;
    });

    const dedupedUpdatedTxs = deduplicateLedgerTransactions(updatedTxs);
    transactionsRef.current = dedupedUpdatedTxs;
    setTransactions(dedupedUpdatedTxs);
    storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);
    const showModRejectCancelToast = () => {
      showToast(
        action === 'CANCEL'
          ? (isArabic ? 'تم إلغاء طلب تعديل الدين وبقي المبلغ السابق دون تغيير' : 'Debt modification request cancelled and previous amount remained unchanged')
          : (isArabic ? 'تم رفض طلب التعديل وبقي مبلغ الدين السابق سارياً كما هو' : 'Modification request rejected and previous debt amount remains in effect')
      );
    };

    let modRejOk = false;
    let modRejErr: string | undefined;
    if (activeAccount.mode === 'ONLINE' && authUser) {
      const myClean = cleanUsername(authUser.username);
      const senderClean = cleanUsername(tx.senderUsername);
      const targetClean = cleanUsername(tx.targetUsername);
      const counterparty = (senderClean && senderClean !== myClean
        ? tx.senderUsername!
        : (targetClean && targetClean !== myClean ? tx.targetUsername! : (pendingMod.requestedBy || tx.contactName || ''))
      ).replace(/^@+/, '');

      const mutEpoch = activeAccountEpochRef.current;
      const modRespActionKey = action === 'CANCEL' ? 'CANCEL_MOD' : 'REJECT_MOD';
      markEditTxAliasesInFlight(modRejAliases);
      addInFlightTxAliases(modRejAliases);
      addInFlightTxAction(modRejAliases, modRespActionKey);
      pendingEditCountRef.current += 1;

      await new Promise<void>((resolveModRej) => {
        const runQueuedModRej = async () => {
          if (mutEpoch !== activeAccountEpochRef.current) return;
          try {
            const outcome = await runTrackedMutation(
              executeOptimisticMutationWithRollback({
                mutate: () =>
                  apiService.modifyConfirmedDebt({
                    transactionId: tx.id,
                    accountId: activeAccount.id,
                    actorUsername: authUser.username,
                    counterpartyUsername: counterparty,
                    actionType: action,
                    modId: pendingMod.modId,
                    modifiedAt: nowIso,
                  }),
                onForceLogout: (err) => {
                  modRejErr = err;
                  forcedLogoutHandlerRef.current(err);
                },
                onRollback: (err) => {
                  if (mutEpoch !== activeAccountEpochRef.current) return;
                  modRejErr = formatServerOrOfflineError(
                    err,
                    '⚠️ تعذر تأكيد رفض/إلغاء التعديل في السيرفر، تم التراجع',
                    '⚠️ Server rejected modification response; local changes reverted'
                  );
                  executeSurgicalEditRollback({
                    txAliases: modRejAliases,
                    prevTxsById: prevModRejTxsById,
                    walletCashDeltaApplied: 0,
                    errMsg: modRejErr,
                    fallbackErrMsg: modRejErr,
                  });
                },
                onCommit: (_wc, resModRej) => {
                  if (mutEpoch !== activeAccountEpochRef.current) return;
                  modRejOk = true;
                  const isLastEditInQueue = getTotalPendingTxQueueCount() <= 1;
                  editQueueAnyCommittedRef.current = true;
                  let committedRejTxs = transactionsRef.current || dedupedUpdatedTxs;
                  const srvRejTx = (resModRej as any)?.transaction as Transaction | undefined;
                  if (srvRejTx?.id) {
                    committedRejTxs = committedRejTxs.map((t) =>
                      !isSettlementTransaction(t) && isSameDebt(t, tx)
                        ? { ...t, ...srvRejTx, signedAmount: t.signedAmount }
                        : t
                    );
                    transactionsRef.current = committedRejTxs;
                    setTransactions(committedRejTxs);
                    storageService.saveTransactions(committedRejTxs, activeAccount.id, activeAccount.mode);
                  }
                  const modRejTxIds = [tx.id, tx.originalTxId, srvRejTx?.id, srvRejTx?.originalTxId].filter(Boolean) as string[];
                  if (Array.isArray(resModRej?.deletedNotificationIds) && resModRej.deletedNotificationIds.length > 0) {
                    notificationService.mergeServerNotifications([], activeAccount.id, resModRej.deletedNotificationIds);
                  }
                  notificationService.pruneExpiredPendingRequestNotifications({ modTxIds: modRejTxIds }, activeAccount.id);
                  if (isLastEditInQueue) {
                    editQueueLastSyncedRef.current = true;
                    syncCurrentLedger(contactsRef.current, committedRejTxs);
                    broadcastRealtimeSync();
                  }
                  showModRejectCancelToast();
                },
              })
            );
            if (outcome.kind !== 'COMMIT') {
              modRejOk = false;
            }
          } catch (err: any) {
            modRejOk = false;
            if (!modRejErr) {
              modRejErr = formatServerOrOfflineError(
                err,
                '⚠️ تعذر تأكيد رفض/إلغاء التعديل في السيرفر، تم التراجع',
                '⚠️ Server rejected modification response; local changes reverted'
              );
            }
          } finally {
            unmarkEditTxAliasesInFlight(modRejAliases);
            removeInFlightTxAliases(modRejAliases);
            removeInFlightTxAction(modRejAliases);
            pendingEditCountRef.current = Math.max(0, pendingEditCountRef.current - 1);
            if (pendingEditCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
              if (getTotalPendingTxQueueCount() === 0 && editQueueAnyCommittedRef.current && !editQueueLastSyncedRef.current) {
                syncCurrentLedger(contactsRef.current, transactionsRef.current, currentWalletCashRef.current, settingsRef.current);
                broadcastRealtimeSync();
              }
              editQueueAnyCommittedRef.current = false;
              editQueueLastSyncedRef.current = false;
              editQueueLastServerCashRef.current = undefined;
              flushDeferredAutoBackupIfIdle(mutEpoch);
            }
          }
        };
        editQueueRef.current = editQueueRef.current
          .then(runQueuedModRej, runQueuedModRej)
          .finally(() => resolveModRej());
      });
      return modRejOk ? { ok: true } : { ok: false, error: modRejErr };
    } else {
      syncCurrentLedger(currentModContactsSnap, dedupedUpdatedTxs);
      showModRejectCancelToast();
      return { ok: true };
    }
  };

  const handleOpenQuickInputForContact = (
    contactName: string,
    defaultSign: '+' | '-',
    contactId?: string,
    isFriend?: boolean
  ) => {
    setQuickInputPrefill({ contactName, contactId, isFriend, sign: defaultSign });
    setIsQuickInputOpen(true);
  };

  const handleSaveSecurity = (updatedSecurity: SecurityConfig) => {
    const updatedSettings: AppSettings = {
      ...settingsRef.current,
      security: updatedSecurity,
    };
    settingsRef.current = updatedSettings;
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    showToast(
      isArabic ? 'تم حفظ إعدادات حماية وقفل التطبيق' : 'App security and lock settings saved'
    );
  };

  const handleToggleHideBalances = () => {
    const currentHide = !!settingsRef.current.security?.hideBalances;
    const updatedSecurity: SecurityConfig = {
      ...(settingsRef.current.security || {
        isEnabled: false,
        method: 'none',
        biometricsEnabled: false,
        hideBalances: false,
      }),
      hideBalances: !currentHide,
    };
    const updatedSettings: AppSettings = { ...settingsRef.current, security: updatedSecurity };
    settingsRef.current = updatedSettings;
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
    showToast(
      !currentHide
        ? (isArabic ? 'تم إخفاء الأرصدة لوضع السرية' : 'Balances hidden for privacy')
        : (isArabic ? 'تم إظهار الأرصدة' : 'Balances revealed')
    );
  };

  const handleResetSecurity = () => {
    const updatedSecurity: SecurityConfig = {
      isEnabled: false,
      method: 'none',
      pinHash: '',
      patternHash: '',
      biometricsEnabled: false,
      hideBalances: false,
    };
    const updated: AppSettings = { ...settingsRef.current, security: updatedSecurity };
    settingsRef.current = updated;
    setSettings(updated);
    storageService.saveSettings(updated, activeAccount.id, activeAccount.mode);
    storageService.purgeOnlineVault(activeAccount.id);
    if (authUser?.id && authUser.id !== activeAccount.id) {
      storageService.purgeOnlineVault(authUser.id);
    }
    transactionsRef.current = [];
    contactsRef.current = [];
    setTransactions([]);
    setContacts([]);
    setIsLocked(false);

    // Full logout and immediate redirect to login modal
    handleLogout();
    setAuthModalMode('LOGIN');
    setAuthInitialMode('LOGIN');
    authModalOpenSeqRef.current += 1;
    setIsAuthModalOpen(true);

    showToast(isArabic ? 'تم إلغاء القفل وتسجيل الخروج. يرجى تسجيل الدخول مجدداً.' : 'Lock cancelled and logged out. Please sign in again.');
  };

  const handleProposeNegotiation = async (
    tx: Transaction,
    proposedAmount: number,
    currency: CurrencyCode,
    reason?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    if (isTransactionImmutableHistoryRecord(tx) || tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy) || tx.settled) {
      const err = isArabic
        ? '⛔ لا يمكن تعديل أو التفاوض على معاملة مرفوضة أو مسددة أو مقفلة'
        : '⛔ Cannot negotiate or modify a rejected, settled, or locked transaction';
      showToast(err);
      return { ok: false, error: err };
    }

    if (tx.pendingAmountModification?.status === 'PENDING') {
      const myNegNames = new Set(
        [
          cleanUsername(authUser?.username),
          cleanUsername(activeAccount.username),
          cleanUsername(activeAccount.name),
        ].filter(Boolean)
      );
      if (myNegNames.has(cleanUsername(tx.pendingAmountModification.requestedBy))) {
        const err = isArabic
          ? '⏳ يوجد طلب تعديل مبلغ قيد الانتظار أرسلته بالفعل لهذه المعاملة وبانتظار رد الطرف الآخر'
          : '⏳ You already have a pending amount modification request sent for this transaction awaiting counterparty response';
        showToast(err);
        return { ok: false, error: err };
      }
    }

    const currentRounds24h = getNegotiationCountInLast24Hours(tx);
    if (currentRounds24h >= 3) {
      const err = getUnifiedLimitReachedMessage(isArabic);
      showToast(err);
      return { ok: false, error: err };
    }

    if (proposedAmount < 0.05) {
      const err = isArabic
        ? '⛔ لا يمكن أن يكون المبلغ المقترح أقل من 0.05 بأي عملة'
        : '⛔ Proposed amount cannot be less than 0.05 in any currency';
      showToast(err);
      return { ok: false, error: err };
    }

    const actualRepaid = getTotalRepaidInDebtCurrency(tx, currency);
    if (actualRepaid > 0) {
      if (proposedAmount < actualRepaid - 0.0001) {
        const err = isArabic
          ? `⛔ لا يمكن اقتراح مبلغ (${formatRawInCurrency(proposedAmount, currency, true)}) لأنه أقل من مجموع المبالغ المسددة بالفعل (${formatRawInCurrency(actualRepaid, currency, true)}). الحد الأدنى المسموح به هو (${formatRawInCurrency(actualRepaid, currency, true)}).`
          : `⛔ Cannot propose amount (${formatRawInCurrency(proposedAmount, currency, false)}) below already repaid total (${formatRawInCurrency(actualRepaid, currency, false)}). Minimum is (${formatRawInCurrency(actualRepaid, currency, false)}).`;
        showToast(err);
        return { ok: false, error: err };
      }
      const remAfter = roundCurrencyAmount(proposedAmount - actualRepaid, currency);
      if (remAfter > 0.0001 && remAfter < 0.0499) {
        const err = isArabic
          ? `⛔ لا يمكن اقتراح هذا المبلغ لأن الرصيد المتبقي بعد احتساب الدفعات السابقة سيكون أقل من 0.05. يرجى ضبط المبلغ ليكون مساوياً للمسدد (${formatRawInCurrency(actualRepaid, currency, true)}) لتصفية الدين أو رفعه ليصبح المتبقي 0.05 على الأقل.`
          : `⛔ Cannot propose this amount because the remaining balance after previous payments would be less than 0.05. Please adjust the amount to match what was paid (${formatRawInCurrency(actualRepaid, currency, false)}) to settle the debt or increase it so at least 0.05 remains.`;
        showToast(err);
        return { ok: false, error: err };
      }
    }

    const negWalletCurr = settingsRef.current.walletCurrency || 'USD';
    const negCash = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    const negWalletCheck = evaluateEditAmountWalletSufficiency(
      tx,
      proposedAmount,
      currency,
      negCash,
      negWalletCurr
    );
    if (negWalletCheck.isExceedingWallet) {
      const maxFormatted =
        negWalletCheck.maxAllowedAmount !== null
          ? formatRawInCurrency(negWalletCheck.maxAllowedAmount, currency, isArabic)
          : formatRawInCurrency(0, currency, isArabic);
      const err = isArabic
        ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxFormatted}`
        : `Insufficient wallet balance. Maximum allowed amount: ${maxFormatted}`;
      showToast(err);
      return { ok: false, error: err };
    }

    const newRounds = currentRounds24h + 1;
    const isDatedRequestCashflow = Boolean(tx.isRequestCashflow && tx.dueDate);
    const isCreditor = isDatedRequestCashflow
      ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.signedAmount || 0) > 0)
      : (tx.signedAmount || 0) < 0;
    const nowIso = new Date().toISOString();
    const prevTimestamps = Array.isArray(tx.negotiationTimestamps) ? tx.negotiationTimestamps : [];
    const updatedTimestamps = [...prevTimestamps, nowIso];
    const currentBaseAmt = tx.originalAmount !== undefined
      ? tx.originalAmount
      : (tx.remainingAmount !== undefined ? tx.remainingAmount : Math.abs(tx.signedAmount));
    const txOrigCurr = (tx.originalCurrency || currency) as CurrencyCode;

    const negModId = `mod_neg_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const pendingMod = {
      modId: negModId,
      requestedBy: authUser?.username || activeAccount.name,
      requestedByRole: (isCreditor ? 'CREDITOR' : 'DEBTOR') as 'CREDITOR' | 'DEBTOR',
      previousAmount: currentBaseAmt,
      newAmount: proposedAmount,
      deltaAmount: proposedAmount - currentBaseAmt,
      currency,
      previousCurrency: txOrigCurr,
      previousNote: tx.note,
      previousDueDate: tx.dueDate,
      previousReasons: Array.isArray(tx.reasons) ? [...tx.reasons] : (tx.category ? [tx.category] : undefined),
      reason: reason || (isArabic ? 'اقتراح مفاوضة' : 'Negotiation proposal'),
      status: 'PENDING' as const,
      requestedAt: nowIso,
    };

    const applyLocalCounterSuperseded = (t: Transaction) => {
      const modHist = Array.isArray(t.amountModificationHistory) ? [...t.amountModificationHistory] : [];
      const prevMod = t.pendingAmountModification;
      if (
        prevMod?.status === 'PENDING' &&
        String(prevMod.requestedBy || '').toLowerCase().replace(/^@+/, '') !==
          String(authUser?.username || activeAccount.name || '').toLowerCase().replace(/^@+/, '')
      ) {
        const supId = prevMod.modId || `mod_sup_${Date.now()}`;
        if (!modHist.some((h) => h.modId && h.modId === supId)) {
          modHist.push({
            modId: supId,
            modifiedBy: prevMod.requestedBy,
            modifiedByRole: prevMod.requestedByRole,
            previousAmount: prevMod.previousAmount,
            newAmount: prevMod.newAmount,
            deltaAmount: prevMod.deltaAmount,
            currency: prevMod.currency,
            previousCurrency: prevMod.previousCurrency,
            previousNote: prevMod.previousNote,
            newNote: prevMod.newNote,
            previousDueDate: prevMod.previousDueDate,
            newDueDate: prevMod.newDueDate,
            previousReasons: prevMod.previousReasons,
            newReasons: prevMod.newReasons,
            editKind: Math.abs(Number(prevMod.deltaAmount || 0)) < 0.001 ? 'METADATA' : 'AMOUNT',
            requestedAt: prevMod.requestedAt,
            modifiedAt: nowIso,
            reason: prevMod.reason || (isArabic ? 'تم تقديم اقتراح مفاوضة مضاد' : 'Superseded by counter-proposal'),
            status: 'REJECTED',
          });
        }
      }
      return modHist;
    };

    if (activeAccount.mode === 'ONLINE' && authUser) {
      const negAliases = buildEditTxAliases(tx);
      if (Array.from(negAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
        return { ok: false };
      }
      const myClean = authUser.username.toLowerCase().replace(/^@+/, '');
      const senderClean = (tx.senderUsername || '').toLowerCase().replace(/^@+/, '');
      const counterparty = (
        senderClean && senderClean !== myClean
          ? tx.senderUsername!
          : (tx.targetUsername || tx.contactName || '')
      ).replace(/^@+/, '');

      addInFlightTxAliases(negAliases);
      try {
        const res = await runTrackedMutation(
          apiService.modifyConfirmedDebt({
            transactionId: tx.id,
            actorUsername: authUser.username,
            counterpartyUsername: counterparty,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: proposedAmount,
            currency,
            reason: pendingMod.reason,
            modId: negModId,
            requestedAt: nowIso,
            modifiedAt: nowIso,
            requireApproval: true,
            fromNegotiation: true,
          })
        );
        if (res && (res.accountDeleted || res.sessionRevoked)) {
          forcedLogoutHandlerRef.current(res.error);
          return { ok: false, error: res.error };
        }
        if (res && res.success === false) {
          const errMsg = formatServerOrOfflineError(res, 'تعذر إرسال طلب المفاوضة', 'Failed to send negotiation proposal');
          showToast(errMsg);
          return { ok: false, error: errMsg };
        }
        if (res && res.success !== false) {
          const authTx = (res as any).transaction;
          const wasAppliedImmediately = Boolean((res as any).appliedImmediately);
          const serverPendingMod = wasAppliedImmediately
            ? undefined
            : ((res as any).pendingAmountModification || pendingMod);
          const mergedTxs = (transactionsRef.current || transactions).map((t) => {
            if (isSettlementTransaction(t) && t.id !== tx.id) return t;
            const isMatch = authTx
              ? (t.id === authTx.id || (authTx.originalTxId && t.id === authTx.originalTxId) || (t.originalTxId && t.originalTxId === authTx.id))
              : (t.id === tx.id || (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) || (t.originalTxId && t.originalTxId === tx.id));
            if (!isMatch) return t;
            if (authTx) {
              const merged = {
                ...t,
                ...authTx,
                signedAmount: wasAppliedImmediately ? (authTx.signedAmount ?? t.signedAmount) : t.signedAmount,
              };
              if (wasAppliedImmediately) delete merged.pendingAmountModification;
              return merged;
            }
            if (wasAppliedImmediately) {
              const remAfter = Math.max(0, roundCurrencyAmount(proposedAmount - actualRepaid, currency));
              const nextUsd = convertForTransaction(t, proposedAmount, currency, 'USD');
              const directCopy: Transaction = {
                ...t,
                originalAmount: proposedAmount,
                remainingAmount: remAfter,
                settled: remAfter <= 0,
                signedAmount: isCreditor ? -Math.abs(nextUsd) : Math.abs(nextUsd),
                updatedAt: nowIso,
              };
              delete directCopy.pendingAmountModification;
              return directCopy;
            }
            const modHist = applyLocalCounterSuperseded(t);
            return {
              ...t,
              negotiationCount: newRounds,
              negotiationTimestamps: updatedTimestamps,
              pendingAmountModification: serverPendingMod,
              amountModificationHistory: modHist.length > 0 ? modHist : t.amountModificationHistory,
              updatedAt: nowIso,
            };
          });
          const deduped = deduplicateLedgerTransactions(mergedTxs);
          transactionsRef.current = deduped;
          setTransactions(deduped);
          storageService.saveTransactions(deduped, activeAccount.id, activeAccount.mode);
          let nextContacts = contactsRef.current || contacts;
          if (wasAppliedImmediately) {
            nextContacts = recalculateContactBalances(nextContacts, deduped);
            contactsRef.current = nextContacts;
            setContacts(nextContacts);
            storageService.saveContacts(nextContacts, activeAccount.id, activeAccount.mode);
          }
          syncCurrentLedger(nextContacts, deduped);
          if (Array.isArray((res as any).deletedNotificationIds) && (res as any).deletedNotificationIds.length > 0) {
            notificationService.mergeServerNotifications([], activeAccount.id, (res as any).deletedNotificationIds);
          }
          notificationService.pruneExpiredPendingRequestNotifications(
            { modTxIds: [tx.id, tx.originalTxId, authTx?.id, authTx?.originalTxId].filter(Boolean) as string[] },
            activeAccount.id
          );

          if (!wasAppliedImmediately && !isDirectOnlyTransaction(tx)) {
            const counterAcc = accounts.find(
              (a) =>
                cleanUsername(a.username) === cleanUsername(counterparty) ||
                cleanUsername(a.name) === cleanUsername(counterparty)
            );
            if (counterAcc && counterAcc.id !== activeAccount.id) {
              const { title: modReqTitle, message: modReqMsg } = buildUnifiedRequestNotification({
                kind: 'MODIFICATION',
                phase: 'INCOMING',
                actorUsername: authUser.username,
                amount: proposedAmount,
                currency,
                isArabic,
              });
              notificationService.addNotification({
                id: negModId ? `mod_req_${tx.id}_${negModId}` : `mod_req_${tx.id}`,
                type: 'DEBT_MODIFICATION_REQUESTED',
                title: modReqTitle,
                message: modReqMsg,
                transactionId: tx.id,
                meta: {
                  amount: proposedAmount,
                  currency,
                  contactName: `@${authUser.username}`,
                  counterUsername: authUser.username,
                  requestKind: 'MODIFICATION',
                },
              }, counterAcc.id);
            }
          }

          showToast(
            wasAppliedImmediately
              ? (isArabic
                  ? `✓ تم تخفيض الدين فوراً إلى (${proposedAmount} ${currency}) دون الحاجة لموافقة المدين`
                  : `✓ Debt immediately reduced to (${proposedAmount} ${currency}) without requiring debtor approval`)
              : (isArabic
                  ? `✓ تم إرسال اقتراح المبلغ الجديد (${proposedAmount} ${currency}) للطرف الآخر بانتظار موافقته`
                  : `✓ New amount proposal (${proposedAmount} ${currency}) sent to counterparty awaiting approval`)
          );
          return { ok: true };
        }
      } catch (err: any) {
        const errMsg = formatServerOrOfflineError(err, 'تعذر إرسال طلب المفاوضة', 'Failed to send negotiation proposal');
        showToast(errMsg);
        return { ok: false, error: errMsg };
      } finally {
        removeInFlightTxAliases(negAliases);
      }
    }

    // Fallback flow
    const updatedTxs = (transactionsRef.current || transactions).map((t) => {
      if (isSettlementTransaction(t) && t.id !== tx.id) return t;
      const isTarget =
        t.id === tx.id ||
        (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId)) ||
        (t.originalTxId && (t.originalTxId === tx.id || t.originalTxId === tx.originalTxId));
      if (isTarget) {
        const modHist = applyLocalCounterSuperseded(t);
        return {
          ...t,
          negotiationCount: newRounds,
          negotiationTimestamps: updatedTimestamps,
          pendingAmountModification: pendingMod,
          amountModificationHistory: modHist.length > 0 ? modHist : t.amountModificationHistory,
          updatedAt: nowIso,
        };
      }
      return t;
    });

    const dedupedUpdatedTxs = deduplicateLedgerTransactions(updatedTxs);
    transactionsRef.current = dedupedUpdatedTxs;
    setTransactions(dedupedUpdatedTxs);
    storageService.saveTransactions(dedupedUpdatedTxs, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(contactsRef.current || contacts, dedupedUpdatedTxs);

    showToast(
      isArabic
        ? `✓ تم إرسال اقتراح المبلغ الجديد (${proposedAmount} ${currency}) للطرف الآخر بانتظار موافقته`
        : `✓ New amount proposal (${proposedAmount} ${currency}) sent to counterparty awaiting approval`
    );
    return { ok: true };
  };

  const handleOpenVerifyModal = (tx: Transaction, action: 'CONFIRM' | 'REJECT') => {
    setVerificationModalState({
      isOpen: true,
      transaction: tx,
      actionType: action,
    });
  };

  const handleOpenCancelTransactionModal = (tx: Transaction) => {
    if (!tx) return;
    const latestTx = (transactionsRef.current || transactions).find((t) => t.id === tx.id) || tx;
    const aliases = [
      ...expandClientTxAliases(latestTx.id),
      ...(latestTx.originalTxId ? expandClientTxAliases(latestTx.originalTxId) : []),
    ];
    if (aliases.some((a) => inFlightVerifyTxIdsRef.current.has(a))) return;
    setCancelModalState({
      isOpen: true,
      transaction: latestTx,
      isSubmitting: false,
      error: null,
    });
  };

  const handleCloseCancelTransactionModal = () => {
    setCancelModalState((prev) => {
      if (prev.isSubmitting) return prev;
      return {
        isOpen: false,
        transaction: null,
        isSubmitting: false,
        error: null,
      };
    });
  };

  const handleExecuteCancelPendingTransaction = async (tx: Transaction): Promise<void> => {
    if (!tx) return;
    const baseTxs = transactionsRef.current || transactions;
    const targetTx = baseTxs.find((t) => t.id === tx.id) || tx;
    const isSettlementTx = Boolean(
      isSettlementTransaction(targetTx) ||
      targetTx.subType === 'SETTLEMENT' ||
      targetTx.id?.startsWith('tx-settle-') ||
      targetTx.debtTransactionId
    );
    const cancelQueueAliases = Array.from(
      new Set<string>([
        ...expandClientTxAliases(targetTx.id),
        ...(!isSettlementTx && targetTx.originalTxId ? expandClientTxAliases(targetTx.originalTxId) : []),
        ...(isSettlementTx && targetTx.originalTxId && String(targetTx.originalTxId).startsWith('tx-settle-')
          ? expandClientTxAliases(targetTx.originalTxId)
          : []),
      ])
    );

    if (cancelQueueAliases.some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return;
    }

    if (activeAccount.mode === 'ONLINE' && (!isNetworkOnline || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
      const offlineErr = isArabic
        ? '⚠️ لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
        : '⚠️ No internet connection, please check your network and try again.';
      setCancelModalState((prev) => ({
        ...prev,
        isSubmitting: false,
        error: offlineErr,
      }));
      showToast(offlineErr);
      return;
    }

    if (!authUser || activeAccount.mode !== 'ONLINE') {
      const cancelActorClean = (authUser?.username || activeAccount.name || '').replace(/^@+/, '');
      const cancelNowIso = new Date().toISOString();
      const delAliasSet = new Set(cancelQueueAliases);
      const nextTxs = deduplicateLedgerTransactions(
        baseTxs.map((t) => {
          const matchesCancelled =
            expandClientTxAliases(t.id).some((a) => delAliasSet.has(a)) ||
            (!isSettlementTx && t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => delAliasSet.has(a)));
          if (matchesCancelled) {
            return {
              ...t,
              status: 'REJECTED' as const,
              canceledBy: cancelActorClean,
              rejectedBy: cancelActorClean,
              rejectionReason: isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner',
              isImmutable: false,
              updatedAt: cancelNowIso,
            };
          }
          return t;
        })
      );
      const nextContacts = recalculateContactBalances(contactsRef.current || contacts, nextTxs);
      transactionsRef.current = nextTxs;
      contactsRef.current = nextContacts;
      setTransactions(nextTxs);
      setContacts(nextContacts);
      storageService.saveTransactions(nextTxs, activeAccount.id, activeAccount.mode);
      storageService.saveContacts(nextContacts, activeAccount.id, activeAccount.mode);
      setCancelModalState({ isOpen: false, transaction: null, isSubmitting: false, error: null });
      showToast(isArabic ? '✓ تم إلغاء المعاملة المعلقة بنجاح' : '✓ Pending transaction cancelled successfully');
      return;
    }

    const mutEpoch = activeAccountEpochRef.current;
    const delAliasSet = new Set(cancelQueueAliases);
    const targetDebtIdForSettle =
      targetTx.debtTransactionId ||
      (isSettlementTx && targetTx.originalTxId && !String(targetTx.originalTxId).startsWith('tx-settle-')
        ? targetTx.originalTxId
        : undefined);
    const targetDebtAliasSet = targetDebtIdForSettle ? new Set(expandClientTxAliases(targetDebtIdForSettle)) : null;

    const myCleanDelUser = cleanUsername(authUser.username);
    const delLinkedContact = (contactsRef.current || []).find(
      (c) =>
        (targetTx.contactId && c.id === targetTx.contactId) ||
        (targetTx.targetUserId && c.userId === targetTx.targetUserId) ||
        (targetTx.senderUserId && c.userId === targetTx.senderUserId) ||
        isTransactionForContact(targetTx, c, authUser.username, authUser.id)
    );
    const delContactPeerU = resolveContactPeerUsername(delLinkedContact);
    const delTargetCand = cleanUsername(targetTx.targetUsername);
    const delSenderCand = cleanUsername(targetTx.senderUsername);
    const resolvedCancelTargetUsername =
      (delTargetCand && delTargetCand !== myCleanDelUser ? delTargetCand : '') ||
      (delContactPeerU && delContactPeerU !== myCleanDelUser ? delContactPeerU : '') ||
      (delSenderCand && delSenderCand !== myCleanDelUser ? delSenderCand : '') ||
      '';
    const counterUser = (
      resolvedCancelTargetUsername ||
      targetTx.targetUsername ||
      targetTx.senderUsername ||
      targetTx.contactName ||
      ''
    ).replace(/^@+/, '');

    const cancelIdempotencyKey = `cancel_${targetTx.id}_${Date.now()}_${generateSecureIdSuffix(4)}`;
    const expectedTxVersion = typeof targetTx.txVersion === 'number' ? targetTx.txVersion : undefined;

    setCancelModalState((prev) => ({
      ...prev,
      isSubmitting: true,
      error: null,
    }));
    addInFlightTxAliases(cancelQueueAliases);
    pendingVerificationCountRef.current += 1;

    const applyAuthoritativeTransactionState = (
      srvTx: Transaction | undefined,
      fallbackRejected: boolean,
      walletMeta?: { walletCash?: number; walletCashUpdatedAt?: number; walletCashVersion?: number }
    ) => {
      const latestTxs = transactionsRef.current || [];
      const latestContacts = contactsRef.current || [];
      const cancelActorClean = (authUser.username || activeAccount.name || '').replace(/^@+/, '');
      const cancelNowIso = new Date().toISOString();
      const srvAliases = new Set<string>([
        ...delAliasSet,
        ...(srvTx?.id ? expandClientTxAliases(srvTx.id) : []),
        ...(!isSettlementTx && srvTx?.originalTxId ? expandClientTxAliases(srvTx.originalTxId) : []),
      ]);
      const matchedAny = latestTxs.some(
        (t) =>
          expandClientTxAliases(t.id).some((a) => srvAliases.has(a)) ||
          (!isSettlementTx && t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => srvAliases.has(a))) ||
          (isSettlementTx && t.originalTxId && String(t.originalTxId).startsWith('tx-settle-') && expandClientTxAliases(t.originalTxId).some((a) => srvAliases.has(a)))
      );

      const mappedTxs = (matchedAny ? latestTxs : (srvTx ? [srvTx, ...latestTxs] : latestTxs)).map((t) => {
        const tIsSettle =
          isSettlementTransaction(t) ||
          t.subType === 'SETTLEMENT' ||
          Boolean(t.id?.startsWith('tx-settle-')) ||
          Boolean(t.debtTransactionId);
        const isTarget =
          expandClientTxAliases(t.id).some((a) => srvAliases.has(a)) ||
          (!tIsSettle && t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => srvAliases.has(a))) ||
          (tIsSettle && t.originalTxId && String(t.originalTxId).startsWith('tx-settle-') && expandClientTxAliases(t.originalTxId).some((a) => srvAliases.has(a)));
        if (isTarget) {
          if (srvTx) {
            const mergedTx: any = { ...t, ...srvTx, signedAmount: t.signedAmount };
            if (mergedTx.status === 'CONFIRMED') {
              delete mergedTx.canceledBy;
              delete mergedTx.rejectedBy;
              delete mergedTx.rejectionReason;
            } else if (mergedTx.status === 'REJECTED' || mergedTx.status === 'CANCELLED') {
              delete mergedTx.confirmedBy;
            }
            return mergedTx as Transaction;
          }
          if (fallbackRejected) {
            const fallbackTx: any = {
              ...t,
              status: 'REJECTED' as const,
              canceledBy: cancelActorClean,
              rejectedBy: cancelActorClean,
              rejectionReason: isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner',
              isImmutable: false,
              updatedAt: cancelNowIso,
            };
            delete fallbackTx.confirmedBy;
            return fallbackTx as Transaction;
          }
        }
        if (!tIsSettle && t.pendingSettlement && (!srvTx || srvTx.status === 'REJECTED' || srvTx.status === 'CANCELLED' || fallbackRejected)) {
          const matchesParentDebt = Boolean(
            targetDebtAliasSet &&
            (expandClientTxAliases(t.id).some((a) => targetDebtAliasSet.has(a)) ||
              (t.originalTxId && expandClientTxAliases(t.originalTxId).some((a) => targetDebtAliasSet.has(a))))
          );
          const matchesSettleRef = Boolean(
            t.pendingSettlement.settlementTxId &&
            expandClientTxAliases(t.pendingSettlement.settlementTxId).some((a) => srvAliases.has(a))
          );
          if (matchesParentDebt || matchesSettleRef) {
            const { pendingSettlement: _removed, ...rest } = t;
            return rest as Transaction;
          }
        }
        return t;
      });

      const finalTxs = deduplicateLedgerTransactions(mappedTxs, { skipClientExistingMerge: true });
      const finalContacts = recalculateContactBalances(latestContacts, finalTxs);
      transactionsRef.current = finalTxs;
      contactsRef.current = finalContacts;
      setTransactions(finalTxs);
      setContacts(finalContacts);
      storageService.saveTransactions(finalTxs, activeAccount.id, activeAccount.mode);
      storageService.saveContacts(finalContacts, activeAccount.id, activeAccount.mode);

      let nextCash = currentWalletCashRef.current;
      let nextSettings = settingsRef.current;
      if (typeof walletMeta?.walletCash === 'number' && !isNaN(walletMeta.walletCash) && shouldAcceptServerWalletCash(walletMeta)) {
        recordAppliedServerWalletCash(walletMeta);
        nextCash = walletMeta.walletCash;
        currentWalletCashRef.current = walletMeta.walletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        nextSettings = { ...settingsRef.current, currentWalletCash: walletMeta.walletCash };
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
        storageService.saveSettings(nextSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(walletMeta.walletCash, activeAccount.id, activeAccount.mode);
        apiService.updateSessionUser({
          walletCash: walletMeta.walletCash,
          ...(typeof walletMeta.walletCashUpdatedAt === 'number' ? { walletCashUpdatedAt: walletMeta.walletCashUpdatedAt } : {}),
          ...(typeof walletMeta.walletCashVersion === 'number' ? { walletCashVersion: walletMeta.walletCashVersion } : {}),
        });
        saveRegisteredUser({ ...authUser, walletCash: walletMeta.walletCash });
      }
      return { finalTxs, finalContacts, nextCash, nextSettings };
    };

    const runQueuedCancel = async () => {
      try {
        if (mutEpoch !== activeAccountEpochRef.current) return;
        const resp = await runTrackedMutation(
          () =>
            apiService.respondOnlineTransaction({
              responderUsername: authUser.username,
              senderUsername: (targetTx.senderUsername || authUser.username).replace(/^@+/, ''),
              targetUsername: resolvedCancelTargetUsername || undefined,
              actionType: 'CANCEL',
              transactionId: targetTx.id,
              amount: Math.abs(targetTx.originalAmount || targetTx.signedAmount || 0),
              currency: targetTx.originalCurrency || settingsRef.current.currency || 'USD',
              reason: isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner',
              idempotencyKey: cancelIdempotencyKey,
              ...(typeof expectedTxVersion === 'number' ? { expectedTxVersion } : {}),
            }),
          3500
        );
        if (mutEpoch !== activeAccountEpochRef.current) return;

        if (resp && (resp.accountDeleted || resp.sessionRevoked)) {
          setCancelModalState({ isOpen: false, transaction: null, isSubmitting: false, error: null });
          forcedLogoutHandlerRef.current(resp.error);
          return;
        }

        if (resp && resp.conflict) {
          const authTx = (resp.authoritativeTransaction || resp.transaction) as Transaction | undefined;
          const authStatus = String(resp.authoritativeStatus || resp.finalStatus || authTx?.status || '').toUpperCase();

          if (authTx?.id) {
            const stampedAuthTx: Transaction =
              typeof resp.txVersion === 'number' && typeof authTx.txVersion !== 'number'
                ? { ...authTx, txVersion: resp.txVersion }
                : authTx;
            applyAuthoritativeTransactionState(stampedAuthTx, false, resp);
          } else {
            const restored = await apiService
              .restoreLedger({
                userId: authUser.id,
                accountId: activeAccount.id,
                mode: 'ONLINE',
              })
              .catch(() => null);
            if (mutEpoch === activeAccountEpochRef.current && restored?.success && Array.isArray(restored.transactions)) {
              const srvMatch = restored.transactions.find(
                (st) => st && (delAliasSet.has(st.id) || (st.originalTxId && delAliasSet.has(st.originalTxId)))
              );
              if (srvMatch) {
                applyAuthoritativeTransactionState(srvMatch, false, restored);
              }
            }
          }

          const conflictTxIds = [targetTx.id, targetTx.originalTxId, authTx?.id, authTx?.originalTxId].filter(Boolean) as string[];
          notificationService.removePendingNotifications(targetTx.id, activeAccount.id);
          if (targetTx.originalTxId) {
            notificationService.removePendingNotifications(targetTx.originalTxId, activeAccount.id);
          }
          notificationService.pruneExpiredPendingRequestNotifications(
            { pendingTxIds: conflictTxIds, settleTxIds: conflictTxIds },
            activeAccount.id
          );

          setCancelModalState({ isOpen: false, transaction: null, isSubmitting: false, error: null });
          if (authStatus === 'CONFIRMED') {
            showToast(
              isArabic
                ? '⚠️ تعذر الإلغاء: قام الطرف الآخر بتأكيد المعاملة قبل قليل، وتم تحديث السجل'
                : '⚠️ Cannot cancel: Counterparty confirmed the transaction moments ago, and the log has been updated'
            );
          } else if (authStatus === 'REJECTED' || authStatus === 'CANCELLED') {
            showToast(
              isArabic
                ? '⚠️ تم إغلاق أو إلغاء هذه المعاملة مسبقاً، وتم تحديث السجل من السيرفر'
                : '⚠️ This transaction was already closed or cancelled; ledger refreshed from server'
            );
          } else {
            showToast(
              translateServerMessage(resp.error || '', settingsRef.current.language) ||
                (isArabic
                  ? '⚠️ تم البت في هذه المعاملة مسبقاً بالسجل المالي، تم تحديث حالتها من السيرفر.'
                  : '⚠️ This transaction was already finalized on the server; state refreshed.')
            );
          }
          broadcastRealtimeSync();
          return;
        }

        if (!resp || !resp.success) {
          const politeErr =
            translateServerMessage(resp?.error || resp?.message || '', settingsRef.current.language) ||
            (resp?.offline
              ? (isArabic ? '⚠️ لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' : '⚠️ No internet connection, please check your network and try again.')
              : resp?.rateLimitExceeded || resp?.statusCode === 429
              ? (isArabic ? '⚠️ تم تجاوز حد الطلبات مؤقتاً، يرجى الانتظار لحظات ثم المحاولة مجدداً' : '⚠️ Too many requests right now, please wait a moment and try again.')
              : resp?.timeout
              ? (isArabic ? '⚠️ انتهت مهلة الاتصال بالخادم، يرجى المحاولة مرة أخرى' : '⚠️ Request timed out, please try again.')
              : (isArabic ? '⚠️ تعذر إلغاء المعاملة حالياً، يرجى المحاولة مجدداً' : '⚠️ Unable to cancel transaction right now, please try again.'));
          setCancelModalState((prev) => ({
            ...prev,
            isSubmitting: false,
            error: politeErr,
          }));
          showToast(politeErr);
          return;
        }

        // Server 200 confirmed atomic cancellation!
        const srvCancelTx = (resp as any)?.transaction as Transaction | undefined;
        const stampedSrvTx =
          srvCancelTx && typeof resp.txVersion === 'number' && typeof srvCancelTx.txVersion !== 'number'
            ? { ...srvCancelTx, txVersion: resp.txVersion }
            : srvCancelTx;
        const { finalTxs, finalContacts, nextCash, nextSettings } = applyAuthoritativeTransactionState(stampedSrvTx, true, resp);

        const cancelTxIds = [targetTx.id, targetTx.originalTxId, srvCancelTx?.id, srvCancelTx?.originalTxId].filter(Boolean) as string[];
        if (Array.isArray(resp.deletedNotificationIds) && resp.deletedNotificationIds.length > 0) {
          notificationService.mergeServerNotifications([], activeAccount.id, resp.deletedNotificationIds);
        }
        notificationService.removePendingNotifications(targetTx.id, activeAccount.id);
        if (targetTx.originalTxId) {
          notificationService.removePendingNotifications(targetTx.originalTxId, activeAccount.id);
        }
        notificationService.pruneExpiredPendingRequestNotifications(
          { pendingTxIds: cancelTxIds, settleTxIds: cancelTxIds },
          activeAccount.id
        );

        const isLastCancelInQueue = getTotalPendingTxQueueCount() <= 1;
        verificationQueueAnyCommittedRef.current = true;
        if (typeof resp.walletCash === 'number') {
          verificationQueueLastServerCashRef.current = resp.walletCash;
        }
        if (isLastCancelInQueue) {
          removeInFlightTxAliases(cancelQueueAliases);
          verificationQueueLastSyncedRef.current = true;
          syncCurrentLedger(finalContacts, finalTxs, nextCash, nextSettings);
          if (counterUser) broadcastRealtimeSync();
        }

        setCancelModalState({ isOpen: false, transaction: null, isSubmitting: false, error: null });
        showToast(isArabic ? '✓ تم إلغاء المعاملة المعلقة بنجاح' : '✓ Pending transaction cancelled successfully');
      } catch (err: any) {
        if (mutEpoch !== activeAccountEpochRef.current) return;
        const errText =
          translateServerMessage(err?.message || '', settingsRef.current.language) ||
          (isArabic ? '⚠️ تعذر إلغاء المعاملة حالياً، يرجى المحاولة مجدداً' : '⚠️ Unable to cancel transaction right now, please try again.');
        setCancelModalState((prev) => ({
          ...prev,
          isSubmitting: false,
          error: errText,
        }));
        showToast(errText);
      } finally {
        removeInFlightTxAliases(cancelQueueAliases);
        pendingVerificationCountRef.current = Math.max(0, pendingVerificationCountRef.current - 1);
        setCancelModalState((prev) => (prev.isSubmitting ? { ...prev, isSubmitting: false } : prev));
        if (pendingVerificationCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
          if (getTotalPendingTxQueueCount() === 0 && verificationQueueAnyCommittedRef.current && !verificationQueueLastSyncedRef.current) {
            syncCurrentLedger(contactsRef.current, transactionsRef.current, currentWalletCashRef.current, settingsRef.current);
            if (counterUser) broadcastRealtimeSync();
          }
          verificationQueueAnyCommittedRef.current = false;
          verificationQueueLastSyncedRef.current = false;
          verificationQueueLastServerCashRef.current = undefined;
          flushDeferredAutoBackupIfIdle(mutEpoch);
        }
      }
    };

    await new Promise<void>((resolve) => {
      const wrapped = async () => {
        try {
          await runQueuedCancel();
        } finally {
          resolve();
        }
      };
      verificationQueueRef.current = verificationQueueRef.current.then(wrapped, wrapped);
    });
  };

  const handleExecuteVerification = async (
    txId: string,
    actionType: 'CONFIRM' | 'REJECT',
    reason?: string
  ): Promise<{ ok: boolean; error?: string; conflict?: boolean }> => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const verifyTxsSnap = transactionsRef.current || transactions;
    const verifyContactsSnap = contactsRef.current || contacts;
    const targetTx = verifyTxsSnap.find((t) => t.id === txId);
    const txVerifyAliases = Array.from(
      new Set<string>([
        ...expandClientTxAliases(txId),
        ...(targetTx?.originalTxId ? expandClientTxAliases(targetTx.originalTxId) : []),
      ])
    );
    if (txVerifyAliases.some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }
    const prevTargetTxSnap: Transaction | undefined = targetTx
      ? JSON.parse(JSON.stringify(targetTx))
      : undefined;
    const prevAffectedDebtsSnap = new Map<string, Transaction>();
    let updatedContacts = [...verifyContactsSnap];

    const currentClean = (authUser?.username || activeAccount.name || '').replace(/^@/, '').toLowerCase();
    const senderClean = (targetTx?.senderUsername || targetTx?.contactName || '').replace(/^@/, '').toLowerCase();
    const isSenderCancelling = currentClean === senderClean || Boolean(reason && (reason.includes('ملغاة') || reason.includes('Cancel')));

    const verifyNowIso = new Date().toISOString();
    const isSettlementTx = Boolean(
      targetTx && (
        targetTx.debtTransactionId ||
        targetTx.id.startsWith('tx-settle-') ||
        (targetTx.originalTxId && targetTx.originalTxId.startsWith('tx-settle-')) ||
        targetTx.subType === 'SETTLEMENT' ||
        (targetTx.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب/i.test(targetTx.note))
      )
    );
    const settleAmt = Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0);
    const rawVerifyDebtIds: string[] = [];
    if (Array.isArray(targetTx?.settledDebtIds)) {
      for (const sid of targetTx.settledDebtIds) {
        const s = String(sid || '').trim();
        if (s && !s.startsWith('tx-settle-')) rawVerifyDebtIds.push(s);
      }
    }
    const debtTxId = targetTx?.debtTransactionId || (targetTx?.originalTxId && !targetTx.originalTxId.startsWith('tx-settle-') ? targetTx.originalTxId : undefined);
    if (debtTxId) rawVerifyDebtIds.push(debtTxId);
    const verifyDebtIdSet = new Set<string>();
    for (const rid of rawVerifyDebtIds) {
      for (const alias of expandClientTxAliases(rid)) {
        verifyDebtIdSet.add(alias);
      }
    }
    const linkedDebtForVerify = isSettlementTx && verifyDebtIdSet.size > 0
      ? verifyTxsSnap.find((d) => !isSettlementTransaction(d) && ((d.id && verifyDebtIdSet.has(d.id)) || (d.originalTxId && verifyDebtIdSet.has(d.originalTxId))))
      : undefined;
    const isResponderPayerForSettle = isSettlementTx && Boolean(
      targetTx?.flowType === 'YOU_PAID_THEM' ||
      (targetTx?.signedAmount ?? 0) < 0 ||
      (linkedDebtForVerify && (
        (linkedDebtForVerify.isRequestCashflow && (linkedDebtForVerify.flowType === 'EXPENSE' || linkedDebtForVerify.requestCashflowKind === 'EXPENSE' || (linkedDebtForVerify.signedAmount || 0) < 0)) ||
        (!linkedDebtForVerify.isRequestCashflow && getNormalizedSignedAmount(linkedDebtForVerify, currentClean) > 0)
      ))
    );
    const payerUserClean = isResponderPayerForSettle
      ? currentClean
      : (targetTx?.senderUsername || targetTx?.contactName || '').replace(/^@+/, '').trim().toLowerCase();
    const counterpartyMatchClean = isResponderPayerForSettle
      ? senderClean
      : payerUserClean;

    const cashBeforeVerify = typeof currentWalletCashRef.current === 'number'
      ? currentWalletCashRef.current
      : (settingsRef.current.currentWalletCash ?? 0);
    if (isSettlementTx && actionType === 'CONFIRM' && isResponderPayerForSettle) {
      const preCheckWalletCurr = settingsRef.current.walletCurrency || 'USD';
      const preCheckCashDelta = convertForTransaction(linkedDebtForVerify || targetTx, settleAmt, targetTx?.originalCurrency || 'USD', preCheckWalletCurr);
      if ((cashBeforeVerify - preCheckCashDelta) < -0.001) {
        const wErr = isArabic
          ? `⛔ رصيد المحفظة غير كافٍ للموافقة على السداد (${formatRawInCurrency(cashBeforeVerify, preCheckWalletCurr, true)}). المطلوب: ${formatRawInCurrency(preCheckCashDelta, preCheckWalletCurr, true)}`
          : `⛔ Insufficient wallet balance to approve settlement (${formatRawInCurrency(cashBeforeVerify, preCheckWalletCurr, false)}). Required: ${formatRawInCurrency(preCheckCashDelta, preCheckWalletCurr, false)}`;
        showToast(wErr);
        return { ok: false, error: wErr };
      }
    }

    // Pre-allocate FIFO multi-debt partial settlement updates before mapping
    const partialVerifyDebtUpdates = new Map<string, Transaction>();
    if (isSettlementTx && actionType === 'CONFIRM') {
      const payCurr = (targetTx?.originalCurrency || 'USD') as CurrencyCode;
      const isFullClaimPre = Boolean(
        targetTx?.subType === 'FULL_SETTLEMENT' ||
        targetTx?.fullSettlement === true ||
        (targetTx?.pendingSettlement && !targetTx.pendingSettlement.isPartial) ||
        (targetTx?.note && /تصفية كامل|سداد وتصفية كامل|full debt settlement/i.test(targetTx.note) && targetTx?.subType !== 'SETTLEMENT') ||
        (verifyDebtIdSet.size === 0 && !targetTx?.note?.includes('جزئي'))
      );
      if (!isFullClaimPre && verifyDebtIdSet.size > 0) {
        const candidateDebtsFifo = verifyTxsSnap
          .filter((tx) => {
            if (!tx || tx.settled || tx.id === txId || (targetTx?.originalTxId && tx.id === targetTx.originalTxId)) return false;
            if (isSettlementTransaction(tx)) return false;
            return (tx.id && verifyDebtIdSet.has(tx.id)) || (tx.originalTxId && verifyDebtIdSet.has(tx.originalTxId));
          })
          .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

        let remPoolInPayCurr = settleAmt;
        for (const d of candidateDebtsFifo) {
          if (remPoolInPayCurr <= 0.0001) break;
          const currentRemaining = d.remainingAmount !== undefined ? d.remainingAmount : (d.originalAmount || Math.abs(d.signedAmount));
          const debtCurr = (d.originalCurrency || 'USD') as CurrencyCode;
          const isZeroDecDebt = ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurr);
          const isCross = payCurr !== debtCurr;
          const rawPoolInDebt = isCross
            ? (candidateDebtsFifo.length === 1 && typeof targetTx?.pendingSettlement?.requestedAmount === 'number' && targetTx.pendingSettlement.requestedAmount > 0
                ? targetTx.pendingSettlement.requestedAmount
                : convertForTransaction(d, remPoolInPayCurr, payCurr, debtCurr))
            : remPoolInPayCurr;
          const maxDebtPay = isZeroDecDebt ? Math.round(rawPoolInDebt) : Math.round(rawPoolInDebt * 100) / 100;
          const settleInDebt = Math.min(currentRemaining, maxDebtPay);
          const paidSliceInPayCurr = isCross ? convertForTransaction(d, settleInDebt, debtCurr, payCurr) : settleInDebt;
          remPoolInPayCurr = Math.max(0, remPoolInPayCurr - paidSliceInPayCurr);
          const newRemaining = Math.max(
            0,
            isZeroDecDebt ? Math.round(currentRemaining - settleInDebt) : Math.round((currentRemaining - settleInDebt) * 100) / 100
          );
          const history = Array.isArray(d.repaymentHistory) ? [...d.repaymentHistory] : [];
          history.push({
            repaymentId: `rep_${Date.now()}_${d.id.slice(-4)}`,
            payerUsername: payerUserClean,
            amount: settleInDebt,
            paidAmount: roundCurrencyAmount(paidSliceInPayCurr, payCurr),
            paymentCurrency: payCurr,
            debtCurrency: debtCurr,
            exchangeRate: isCross && paidSliceInPayCurr > 0 ? settleInDebt / paidSliceInPayCurr : 1,
            date: verifyNowIso,
            note: isArabic
              ? (isResponderPayerForSettle
                  ? `تم تأكيد سداد بقيمة ${roundCurrencyAmount(paidSliceInPayCurr, payCurr)} ${payCurr}${isCross ? ` (يعادل ${settleInDebt} ${debtCurr})` : ''} بواسطة ${activeAccount.name} ✓`
                  : `تم تأكيد استلام سداد بقيمة ${roundCurrencyAmount(paidSliceInPayCurr, payCurr)} ${payCurr}${isCross ? ` (يعادل ${settleInDebt} ${debtCurr})` : ''} بواسطة ${activeAccount.name} ✓`)
              : (isResponderPayerForSettle
                  ? `Payment of ${roundCurrencyAmount(paidSliceInPayCurr, payCurr)} ${payCurr}${isCross ? ` (equiv. ${settleInDebt} ${debtCurr})` : ''} confirmed by ${activeAccount.name} ✓`
                  : `Receipt of payment of ${roundCurrencyAmount(paidSliceInPayCurr, payCurr)} ${payCurr}${isCross ? ` (equiv. ${settleInDebt} ${debtCurr})` : ''} confirmed by ${activeAccount.name} ✓`),
          });
          const updatedDebt: Transaction = {
            ...d,
            remainingAmount: newRemaining,
            repaymentHistory: history,
            settled: newRemaining <= 0,
            ...(newRemaining <= 0 ? { settledAt: d.settledAt || verifyNowIso } : {}),
            updatedAt: verifyNowIso,
          };
          if (newRemaining <= 0) delete updatedDebt.pendingExtension;
          delete updatedDebt.pendingSettlement;
          if (!prevAffectedDebtsSnap.has(d.id)) {
            prevAffectedDebtsSnap.set(d.id, JSON.parse(JSON.stringify(d)));
          }
          partialVerifyDebtUpdates.set(d.id, updatedDebt);
        }
      }
    }

    let originalDebtFound = false;
    const updated = verifyTxsSnap
      .map((tx) => {
      if (tx.id === txId || (targetTx?.originalTxId && tx.id === targetTx.originalTxId)) {
        if (actionType === 'CONFIRM') {
          const isConfirmedUndatedCf =
            !tx.dueDate &&
            (Boolean(tx.isRequestCashflow) || Boolean(tx.isDirectCashflow) || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE');
          return {
            ...tx,
            status: 'CONFIRMED' as const,
            confirmedBy: activeAccount.name,
            settled: (isSettlementTx || isConfirmedUndatedCf) ? true : Boolean(tx.settled),
            remainingAmount: isSettlementTx ? 0 : tx.remainingAmount,
            isImmutable: true,
            updatedAt: verifyNowIso,
          };
        } else {
          const cancelVerifyActor = (authUser?.username || activeAccount.name || '').replace(/^@+/, '');
          return {
            ...tx,
            status: 'REJECTED' as const,
            canceledBy: isSenderCancelling ? cancelVerifyActor : undefined,
            rejectedBy: cancelVerifyActor,
            isImmutable: false,
            rejectionReason: reason || (isSenderCancelling ? (isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner') : (isArabic ? 'مرفوضة من قِبلك (لم يؤكد استلام المبلغ)' : 'Rejected by you (payment receipt not confirmed)')),
            updatedAt: verifyNowIso,
          };
        }
      }

      // If confirming/rejecting a settlement transaction, update the underlying debt(s)
      if (isSettlementTx) {
        if (actionType === 'CONFIRM' && partialVerifyDebtUpdates.has(tx.id)) {
          originalDebtFound = true;
          return partialVerifyDebtUpdates.get(tx.id)!;
        }

        const isFullSettlementClaim = Boolean(
          targetTx?.subType === 'FULL_SETTLEMENT' ||
          targetTx?.fullSettlement === true ||
          (targetTx?.pendingSettlement && !targetTx.pendingSettlement.isPartial) ||
          (targetTx?.note && /تصفية كامل|سداد وتصفية كامل|full debt settlement/i.test(targetTx.note) && targetTx?.subType !== 'SETTLEMENT') ||
          (verifyDebtIdSet.size === 0 && !targetTx?.note?.includes('جزئي'))
        );

        const isBelongingToFriend = Boolean(
          (cleanUsername(tx.targetUsername) === counterpartyMatchClean) ||
          (cleanUsername(tx.senderUsername) === counterpartyMatchClean) ||
          (cleanUsername(tx.contactName) === counterpartyMatchClean) ||
          (cleanUsername(tx.targetUsername) === payerUserClean) ||
          (cleanUsername(tx.senderUsername) === payerUserClean) ||
          (cleanUsername(tx.contactName) === payerUserClean) ||
          (cleanUsername(tx.targetUsername) === cleanUsername(targetTx?.targetUsername)) ||
          (cleanUsername(tx.senderUsername) === cleanUsername(targetTx?.targetUsername)) ||
          (cleanUsername(tx.contactName) === cleanUsername(targetTx?.targetUsername))
        );

        const isDatedObligation = (tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && Boolean(tx.dueDate);
        const isEligibleDebt = (!tx.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE') || isDatedObligation;

        if (isFullSettlementClaim && isBelongingToFriend && !tx.settled && isEligibleDebt && tx.id !== txId && (targetTx?.originalTxId ? tx.id !== targetTx.originalTxId : true)) {
          const matchesExplicitId = verifyDebtIdSet.size === 0 || (tx.id && verifyDebtIdSet.has(tx.id)) || (tx.originalTxId && verifyDebtIdSet.has(tx.originalTxId));
          if (matchesExplicitId) {
            if (!prevAffectedDebtsSnap.has(tx.id)) {
              prevAffectedDebtsSnap.set(tx.id, JSON.parse(JSON.stringify(tx)));
            }
            if (actionType === 'CONFIRM') {
              const origAmt = tx.originalAmount || Math.abs(tx.signedAmount || 0);
              const curRem = typeof tx.remainingAmount === 'number' ? tx.remainingAmount : origAmt;
              const history = Array.isArray(tx.repaymentHistory) ? [...tx.repaymentHistory] : [];
              history.push({
                repaymentId: `rep_${Date.now()}_${generateSecureIdSuffix(6)}`,
                payerUsername: payerUserClean,
                amount: curRem,
                date: verifyNowIso,
                note: isArabic
                  ? (isResponderPayerForSettle
                      ? `تم تأكيد سداد وتصفية كامل الدين بواسطة ${activeAccount.name} ✓`
                      : `تم تأكيد استلام سداد وتصفية كامل الدين بواسطة ${activeAccount.name} ✓`)
                  : (isResponderPayerForSettle
                      ? `Full debt payment and settlement confirmed by ${activeAccount.name} ✓`
                      : `Receipt of full debt payment and settlement confirmed by ${activeAccount.name} ✓`),
              });
              const updatedDebt: Transaction = {
                ...tx,
                remainingAmount: 0,
                repaymentHistory: history,
                settled: true,
                settledAt: tx.settledAt || verifyNowIso,
                updatedAt: verifyNowIso,
              };
              delete updatedDebt.pendingExtension;
              delete updatedDebt.pendingSettlement;
              return updatedDebt;
            } else {
              const clearedDebt = { ...tx };
              delete clearedDebt.pendingSettlement;
              clearedDebt.updatedAt = verifyNowIso;
              return clearedDebt;
            }
          }
        }

        const matchesDebt =
          (verifyDebtIdSet.size > 0 && ((tx.id && verifyDebtIdSet.has(tx.id)) || (tx.originalTxId && verifyDebtIdSet.has(tx.originalTxId)))) ||
          (verifyDebtIdSet.size === 0 && !originalDebtFound && tx.id !== txId && (targetTx?.originalTxId ? tx.id !== targetTx.originalTxId : true) && !tx.settled && isEligibleDebt && isBelongingToFriend);

        if (matchesDebt && (actionType !== 'CONFIRM' || !originalDebtFound)) {
          originalDebtFound = true;
          if (!prevAffectedDebtsSnap.has(tx.id)) {
            prevAffectedDebtsSnap.set(tx.id, JSON.parse(JSON.stringify(tx)));
          }
          if (actionType === 'CONFIRM') {
            const currentRemaining = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
            const payCurr = (targetTx?.originalCurrency || 'USD') as CurrencyCode;
            const debtCurr = (tx.originalCurrency || 'USD') as CurrencyCode;
            const isZeroDecDebt = ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurr);
            const rawSettleInDebt =
              payCurr === debtCurr
                ? settleAmt
                : (typeof targetTx?.pendingSettlement?.requestedAmount === 'number' && targetTx.pendingSettlement.requestedAmount > 0
                    ? targetTx.pendingSettlement.requestedAmount
                    : convertForTransaction(tx, settleAmt, payCurr, debtCurr));
            const settleInDebt = isZeroDecDebt ? Math.round(rawSettleInDebt) : Math.round(rawSettleInDebt * 100) / 100;
            const isCross = payCurr !== debtCurr;
            const newRemaining = Math.max(
              0,
              isZeroDecDebt ? Math.round(currentRemaining - settleInDebt) : Math.round((currentRemaining - settleInDebt) * 100) / 100
            );
            const history = Array.isArray(tx.repaymentHistory) ? [...tx.repaymentHistory] : [];
            history.push({
              repaymentId: `rep_${Date.now()}`,
              payerUsername: payerUserClean,
              amount: settleInDebt,
              paidAmount: settleAmt,
              paymentCurrency: payCurr,
              debtCurrency: debtCurr,
              exchangeRate: isCross && settleAmt > 0 ? settleInDebt / settleAmt : 1,
              date: new Date().toISOString(),
              note: isArabic
                ? (isResponderPayerForSettle
                    ? `تم تأكيد سداد بقيمة ${settleAmt} ${payCurr}${isCross ? ` (يعادل ${settleInDebt} ${debtCurr})` : ''} بواسطة ${activeAccount.name} ✓`
                    : `تم تأكيد استلام سداد بقيمة ${settleAmt} ${payCurr}${isCross ? ` (يعادل ${settleInDebt} ${debtCurr})` : ''} بواسطة ${activeAccount.name} ✓`)
                : (isResponderPayerForSettle
                    ? `Payment of ${settleAmt} ${payCurr}${isCross ? ` (equiv. ${settleInDebt} ${debtCurr})` : ''} confirmed by ${activeAccount.name} ✓`
                    : `Receipt of payment of ${settleAmt} ${payCurr}${isCross ? ` (equiv. ${settleInDebt} ${debtCurr})` : ''} confirmed by ${activeAccount.name} ✓`),
            });
            const updatedDebt: Transaction = {
              ...tx,
              remainingAmount: newRemaining,
              repaymentHistory: history,
              settled: newRemaining <= 0,
              ...(newRemaining <= 0 ? { settledAt: tx.settledAt || verifyNowIso } : {}),
              updatedAt: verifyNowIso,
            };
            if (newRemaining <= 0) {
              delete updatedDebt.pendingExtension;
            }
            delete updatedDebt.pendingSettlement;
            return updatedDebt;
          } else {
            const clearedDebt = { ...tx };
            delete clearedDebt.pendingSettlement;
            clearedDebt.updatedAt = verifyNowIso;
            return clearedDebt;
          }
        }
      }

      return tx;
    });

    // Credit cash to creditor upon confirming receipt of payment, deduct from debtor upon approving creditor's settlement claim
    let nextWalletCash = cashBeforeVerify;
    let walletCashDeltaApplied = 0;
    let nextSettingsForSync = settingsRef.current;
    const isDatedRequestCashflow = Boolean(targetTx?.isRequestCashflow && targetTx?.dueDate);
    if (actionType === 'CONFIRM') {
      const walletCurr = settingsRef.current.walletCurrency || 'USD';
      const isZeroDecWallet = ['LBP', 'IQD', 'JPY', 'IRR'].includes(walletCurr);
      const roundWallet = (val: number) => (isZeroDecWallet ? Math.round(val) : Math.round(val * 100) / 100);
      if (isSettlementTx) {
        const cashDelta = convertForTransaction(linkedDebtForVerify || targetTx, settleAmt, targetTx?.originalCurrency || 'USD', walletCurr);
        nextWalletCash = isResponderPayerForSettle
          ? Math.max(0, roundWallet(nextWalletCash - cashDelta))
          : roundWallet(nextWalletCash + cashDelta);
        walletCashDeltaApplied = nextWalletCash - cashBeforeVerify;
        const updatedSettings = { ...settingsRef.current, currentWalletCash: nextWalletCash };
        nextSettingsForSync = updatedSettings;
        currentWalletCashRef.current = nextWalletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        settingsRef.current = updatedSettings;
        setSettings(updatedSettings);
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(nextWalletCash, activeAccount.id, activeAccount.mode);
        if (activeAccount.mode === 'ONLINE' && authUser) {
          apiService.updateSessionUser({ walletCash: nextWalletCash });
          saveRegisteredUser({ ...authUser, walletCash: nextWalletCash });
        }
      } else if (!isDatedRequestCashflow && targetTx && targetTx.signedAmount > 0) {
        // User confirmed receiving borrowed funds (استدانة من شخص)!
        const borrowedAmt = targetTx.originalCurrency && targetTx.originalAmount
          ? convertForTransaction(targetTx, targetTx.originalAmount, targetTx.originalCurrency, walletCurr)
          : convertForTransaction(targetTx, Math.abs(targetTx.signedAmount), 'USD', walletCurr);
        nextWalletCash = roundWallet(nextWalletCash + borrowedAmt);
        walletCashDeltaApplied = nextWalletCash - cashBeforeVerify;
        const updatedSettings = { ...settingsRef.current, currentWalletCash: nextWalletCash };
        nextSettingsForSync = updatedSettings;
        currentWalletCashRef.current = nextWalletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        settingsRef.current = updatedSettings;
        setSettings(updatedSettings);
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(nextWalletCash, activeAccount.id, activeAccount.mode);
        if (activeAccount.mode === 'ONLINE' && authUser) {
          apiService.updateSessionUser({ walletCash: nextWalletCash });
          saveRegisteredUser({ ...authUser, walletCash: nextWalletCash });
        }
      } else if (!isDatedRequestCashflow && targetTx && targetTx.signedAmount < 0) {
        // User confirmed an outflow request (paying revenue to someone, or lending to someone who requested a loan)!
        const outflowAmt = targetTx.originalCurrency && targetTx.originalAmount
          ? convertForTransaction(targetTx, targetTx.originalAmount, targetTx.originalCurrency, walletCurr)
          : convertForTransaction(targetTx, Math.abs(targetTx.signedAmount), 'USD', walletCurr);
        const currentCash = nextWalletCash;
        if ((currentCash - outflowAmt) < -0.001) {
          const wErr = isArabic
            ? `⚠️ رصيد المحفظة غير كافٍ للموافقة (${formatRawInCurrency(currentCash, walletCurr, true)}). المبلغ المطلوب: ${formatRawInCurrency(outflowAmt, walletCurr, true)}`
            : `⚠️ Insufficient wallet balance to approve (${formatRawInCurrency(currentCash, walletCurr, false)}). Required amount: ${formatRawInCurrency(outflowAmt, walletCurr, false)}`;
          showToast(wErr);
          return { ok: false, error: wErr };
        }
        nextWalletCash = Math.max(0, roundWallet(currentCash - outflowAmt));
        walletCashDeltaApplied = nextWalletCash - cashBeforeVerify;
        const updatedSettings = { ...settingsRef.current, currentWalletCash: nextWalletCash };
        nextSettingsForSync = updatedSettings;
        currentWalletCashRef.current = nextWalletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        mutationCooldownUntilRef.current = Date.now() + 4000;
        settingsRef.current = updatedSettings;
        setSettings(updatedSettings);
        storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(nextWalletCash, activeAccount.id, activeAccount.mode);
        if (activeAccount.mode === 'ONLINE' && authUser) {
          apiService.updateSessionUser({ walletCash: nextWalletCash });
          saveRegisteredUser({ ...authUser, walletCash: nextWalletCash });
        }
      }
    } else if (
      actionType === 'REJECT' &&
      isSenderCancelling &&
      targetTx &&
      targetTx.status === 'PENDING_APPROVAL' &&
      !isSettlementTx &&
      !isDatedRequestCashflow &&
      !(targetTx.isDirectCashflow && !targetTx.isRequestCashflow) &&
      !targetTx.isDirectDebt &&
      !targetTx.id?.startsWith('tx_mirror_') &&
      (
        targetTx.flowType === 'YOU_PAID_THEM' ||
        targetTx.flowType === 'EXPENSE' ||
        targetTx.requestCashflowKind === 'EXPENSE' ||
        (targetTx.signedAmount || 0) < 0
      )
    ) {
      const walletCurr = settingsRef.current.walletCurrency || 'USD';
      const isZeroDecWallet = ['LBP', 'IQD', 'JPY', 'IRR'].includes(walletCurr);
      const refundAmt = targetTx.originalCurrency && targetTx.originalAmount
        ? convertForTransaction(targetTx, targetTx.originalAmount, targetTx.originalCurrency, walletCurr)
        : convertForTransaction(targetTx, Math.abs(targetTx.signedAmount), 'USD', walletCurr);
      nextWalletCash = isZeroDecWallet
        ? Math.round(nextWalletCash + refundAmt)
        : Math.round((nextWalletCash + refundAmt) * 100) / 100;
      walletCashDeltaApplied = nextWalletCash - cashBeforeVerify;
      const updatedSettings = { ...settingsRef.current, currentWalletCash: nextWalletCash };
      nextSettingsForSync = updatedSettings;
      currentWalletCashRef.current = nextWalletCash;
      lastLocalWalletCashMutationRef.current = Date.now();
      mutationCooldownUntilRef.current = Date.now() + 4000;
      settingsRef.current = updatedSettings;
      setSettings(updatedSettings);
      storageService.saveSettings(updatedSettings, activeAccount.id, activeAccount.mode);
      storageService.saveWalletCash(nextWalletCash, activeAccount.id, activeAccount.mode);
      if (activeAccount.mode === 'ONLINE' && authUser) {
        apiService.updateSessionUser({ walletCash: nextWalletCash });
        saveRegisteredUser({ ...authUser, walletCash: nextWalletCash });
      }
    }

    const dedupedUpdated = deduplicateLedgerTransactions(updated);
    updatedContacts = recalculateContactBalances(updatedContacts, dedupedUpdated);
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    transactionsRef.current = dedupedUpdated;
    setTransactions(dedupedUpdated);
    storageService.saveTransactions(dedupedUpdated, activeAccount.id, activeAccount.mode);

    const counterContactMatch = targetTx
      ? (contactsRef.current || contacts).find(
          (c) =>
            (targetTx.contactId && c.id === targetTx.contactId) ||
            (targetTx.targetUserId && c.userId === targetTx.targetUserId) ||
            (targetTx.senderUserId && c.userId === targetTx.senderUserId) ||
            cleanUsername(c.name) === cleanUsername(targetTx.contactName) ||
            isTransactionForContact(targetTx, c, authUser?.username, authUser?.id)
        )
      : undefined;
    const resolvedCounterFromContact = resolveContactPeerUsername(counterContactMatch);
    const myCleanAuthU = cleanUsername(authUser?.username);
    const targetCandidateU = cleanUsername(targetTx?.targetUsername);
    const senderCandidateU = cleanUsername(targetTx?.senderUsername);
    const counterTarget =
      activeAccount.mode === 'ONLINE' && authUser
        ? (isSenderCancelling
            ? ((targetCandidateU && targetCandidateU !== myCleanAuthU ? targetCandidateU : '') ||
               (resolvedCounterFromContact && resolvedCounterFromContact !== myCleanAuthU ? resolvedCounterFromContact : '') ||
               cleanUsername(targetTx?.contactName) ||
               '')
            : ((senderCandidateU && senderCandidateU !== myCleanAuthU ? senderCandidateU : '') ||
               (targetCandidateU && targetCandidateU !== myCleanAuthU ? targetCandidateU : '') ||
               (resolvedCounterFromContact && resolvedCounterFromContact !== myCleanAuthU ? resolvedCounterFromContact : '') ||
               cleanUsername(targetTx?.contactName) ||
               ''))
        : '';

    const deliverVerificationSuccessSideEffects = () => {
      if (actionType === 'REJECT') {
        if (isSenderCancelling) {
          // Clear out any pending notification for this transaction
          notificationService.removePendingNotifications(txId, activeAccount.id);
          if (targetTx?.originalTxId) {
            notificationService.removePendingNotifications(targetTx.originalTxId, activeAccount.id);
          }

          // Sweep all other local profiles / sub-accounts on this device so the pending request does not linger
          storageService.getAccounts().forEach((acc) => {
            if (acc.id === activeAccount.id) return;
            const accTxs = storageService.getTransactions(acc.id, acc.mode);
            let accTxsChanged = false;
            const updatedAccTxs = accTxs.map((t) => {
              const isMatch =
                t.id === txId ||
                t.originalTxId === txId ||
                (targetTx?.originalTxId && (t.id === targetTx.originalTxId || t.originalTxId === targetTx.originalTxId));
              if (isMatch && t.status === 'PENDING_APPROVAL') {
                accTxsChanged = true;
                return {
                  ...t,
                  status: 'REJECTED' as const,
                  canceledBy: authUser?.username || activeAccount.name,
                  rejectionReason: reason || (isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner'),
                };
              }
              return t;
            });
            if (accTxsChanged) {
              storageService.saveTransactions(updatedAccTxs, acc.id, acc.mode);
            }
            notificationService.removePendingNotifications(txId, acc.id);
            if (targetTx?.originalTxId) {
              notificationService.removePendingNotifications(targetTx.originalTxId, acc.id);
            }
          });

          const counterAccount = accounts.find((a) => a.name.toLowerCase() === senderClean || a.id.toLowerCase() === senderClean);
          if (counterAccount && counterAccount.id !== activeAccount.id) {
            const cancActor = (authUser?.username || activeAccount.name || '').replace(/^@+/, '');
            const cancAmt = Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0);
            const cancCurr = targetTx?.originalCurrency || currencyCode;
            notificationService.addNotification({
              type: 'TRANSACTION_REJECTED',
              title: isArabic ? '✕ تم إلغاء المعاملة المعلقة' : '✕ Pending Transaction Cancelled',
              message: isArabic
                ? `قام @${cancActor} بإلغاء المعاملة المالية المعلقة.`
                : `@${cancActor} cancelled the pending financial transaction.`,
              transactionId: txId,
              meta: {
                amount: cancAmt,
                currency: cancCurr,
                contactName: activeAccount.name,
                counterUsername: cancActor,
                requestKind: inferTransactionRequestKind(targetTx),
                isCancellation: true,
              },
            }, counterAccount.id);
          }
        } else {
          // Notify ONLY requester (counterAccount), never responder self
          const counterAccount = accounts.find((a) => a.name.toLowerCase() === senderClean || a.id.toLowerCase() === senderClean);
          if (counterAccount && counterAccount.id !== activeAccount.id && !isDirectOnlyTransaction(targetTx)) {
            const reqKind = inferTransactionRequestKind(targetTx);
            const respAmt = Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0);
            const respCurr = targetTx?.originalCurrency || currencyCode;
            const { title: rejTitle, message: rejMsg } = buildUnifiedRequestNotification({
              kind: reqKind,
              phase: 'REJECTED',
              actorUsername: authUser?.username || activeAccount.name,
              amount: respAmt,
              currency: respCurr,
              isArabic,
            });
            notificationService.addNotification({
              type: 'TRANSACTION_REJECTED',
              title: rejTitle,
              message: rejMsg,
              transactionId: txId,
              meta: {
                amount: respAmt,
                currency: respCurr,
                contactName: activeAccount.name,
                counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
                requestKind: reqKind,
              },
            }, counterAccount.id);
          }
        }
      } else if (actionType === 'CONFIRM') {
        // Notify ONLY requester (counterAccount), never responder self
        const senderUser = (targetTx?.senderUsername || targetTx?.contactName || '').replace(/^@/, '').toLowerCase();
        const counterAccount = accounts.find((a) => a.name.toLowerCase() === senderUser || a.id.toLowerCase() === senderUser);
        if (counterAccount && counterAccount.id !== activeAccount.id && !isDirectOnlyTransaction(targetTx)) {
          const reqKind = inferTransactionRequestKind(targetTx);
          const respAmt = Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0);
          const respCurr = targetTx?.originalCurrency || currencyCode;
          const { title: confTitle, message: confMsg } = buildUnifiedRequestNotification({
            kind: reqKind,
            phase: 'ACCEPTED',
            actorUsername: authUser?.username || activeAccount.name,
            amount: respAmt,
            currency: respCurr,
            isArabic,
          });
          notificationService.addNotification({
            type: 'TRANSACTION_CONFIRMED',
            title: confTitle,
            message: confMsg,
            transactionId: txId,
            meta: {
              amount: respAmt,
              currency: respCurr,
              contactName: activeAccount.name,
              counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
              requestKind: reqKind,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        actionType === 'CONFIRM'
          ? (isArabic
              ? '✓ تم تأكيد صحة المعاملة رسمياً، وأصبح السجل موثقاً وغير قابل للحذف!'
              : '✓ Transaction accuracy officially confirmed, and the record is now verified and non-deletable!')
          : isSenderCancelling
          ? (isArabic ? '✓ تم إلغاء المعاملة المعلقة بنجاح' : '✓ Pending transaction cancelled successfully')
          : (isArabic ? 'تم رفض المعاملة' : 'Transaction rejected')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && counterTarget) {
      const mutEpoch = activeAccountEpochRef.current;
      const txAliasSet = new Set<string>(txVerifyAliases);
      addInFlightTxAliases(txVerifyAliases);
      pendingVerificationCountRef.current += 1;
      let verifyOutcome: { ok: boolean; error?: string; conflict?: boolean } = { ok: false };

      const rollbackVerification = (errMsg?: string, opts?: { silent?: boolean }) => {
        const latestTxs = transactionsRef.current || [];
        const latestContacts = contactsRef.current || [];
        const latestCash =
          typeof currentWalletCashRef.current === 'number'
            ? currentWalletCashRef.current
            : (settingsRef.current.currentWalletCash ?? 0);
        const walletCurr = (settingsRef.current.walletCurrency || 'USD') as CurrencyCode;
        const surgical = applySurgicalVerificationRollback({
          currentTxs: latestTxs,
          txAliases: txAliasSet,
          prevTargetTx: prevTargetTxSnap,
          prevAffectedDebts: prevAffectedDebtsSnap,
          currentContacts: latestContacts,
          currentCash: latestCash,
          walletCashDeltaApplied,
          walletCurrency: walletCurr,
          ownerUsername: authUser?.username,
        });
        const cleanRolledTxs = deduplicateLedgerTransactions(surgical.transactions, { skipClientExistingMerge: true });
        const rolledContacts = recalculateContactBalances(surgical.contacts, cleanRolledTxs);
        contactsRef.current = rolledContacts;
        setContacts(rolledContacts);
        storageService.saveContacts(rolledContacts, activeAccount.id, activeAccount.mode);
        transactionsRef.current = cleanRolledTxs;
        setTransactions(cleanRolledTxs);
        storageService.saveTransactions(cleanRolledTxs, activeAccount.id, activeAccount.mode);
        currentWalletCashRef.current = surgical.walletCash;
        lastLocalWalletCashMutationRef.current = Date.now();
        const revertedSettings = { ...settingsRef.current, currentWalletCash: surgical.walletCash };
        settingsRef.current = revertedSettings;
        setSettings(revertedSettings);
        storageService.saveSettings(revertedSettings, activeAccount.id, activeAccount.mode);
        storageService.saveWalletCash(surgical.walletCash, activeAccount.id, activeAccount.mode);
        apiService.updateSessionUser({ walletCash: surgical.walletCash });
        saveRegisteredUser({ ...authUser, walletCash: surgical.walletCash });
        if (!opts?.silent) {
          showToast(
            formatServerOrOfflineError(
              errMsg,
              '⚠️ تعذر تأكيد الرد في السيرفر، تم التراجع محلياً',
              '⚠️ Server failed to verify action; local changes reverted'
            )
          );
        }
      };

      const executeQueuedRespond = async () => {
        try {
          if (mutEpoch !== activeAccountEpochRef.current) {
            verifyOutcome = { ok: false };
            return;
          }
          const res = await runTrackedMutation(
            () =>
              apiService.respondOnlineTransaction({
                responderUsername: authUser.username,
                senderUsername: isSenderCancelling ? authUser.username : counterTarget,
                targetUsername: isSenderCancelling ? (counterTarget || undefined) : (cleanUsername(targetTx?.targetUsername) || authUser.username),
                actionType: isSenderCancelling ? 'CANCEL' : actionType,
                transactionId: txId,
                amount: Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0),
                currency: targetTx?.originalCurrency || currencyCode,
                reason: reason || (isSenderCancelling ? (isArabic ? 'ملغاة بواسطة صاحب المعاملة' : 'Cancelled by transaction owner') : undefined),
                ...(typeof targetTx?.txVersion === 'number' ? { expectedTxVersion: targetTx.txVersion } : {}),
              }),
            3500
          );
          if (mutEpoch !== activeAccountEpochRef.current) {
            verifyOutcome = { ok: false };
            return;
          }
          if (res && (res.accountDeleted || res.sessionRevoked)) {
            verifyOutcome = { ok: false, error: res.error };
            forcedLogoutHandlerRef.current(res.error);
            return;
          }
          if (res && res.conflict) {
            if (actionType === 'CONFIRM') {
              // Counterparty had already cancelled (or finalized) the transaction before this confirmation attempt!
              rollbackVerification(undefined, { silent: true });
              const currentAccTxs = transactionsRef.current || storageService.getTransactions(activeAccount.id, activeAccount.mode);
              const revertedTxs = currentAccTxs.map((t) => {
                if (expandClientTxAliases(t.id).some((a) => txAliasSet.has(a)) || (t.originalTxId && txAliasSet.has(t.originalTxId))) {
                  const cleanedReverted: any = {
                    ...t,
                    status: 'REJECTED' as const,
                    isImmutable: false,
                    rejectionReason: isArabic ? 'ملغاة من قِبل الطرف الآخر قبل الموافقة' : 'Cancelled by counterparty before confirmation',
                    updatedAt: new Date().toISOString(),
                  };
                  delete cleanedReverted.confirmedBy;
                  return cleanedReverted as Transaction;
                }
                return t;
              });
              const revertedContacts = recalculateContactBalances(contactsRef.current, revertedTxs);
              contactsRef.current = revertedContacts;
              setContacts(revertedContacts);
              storageService.saveContacts(revertedContacts, activeAccount.id, activeAccount.mode);
              transactionsRef.current = revertedTxs;
              setTransactions(revertedTxs);
              storageService.saveTransactions(revertedTxs, activeAccount.id, activeAccount.mode);
              if (getTotalPendingTxQueueCount() <= 1) {
                syncCurrentLedger(revertedContacts, revertedTxs, currentWalletCashRef.current, settingsRef.current);
              }
              notificationService.removePendingNotifications(txId, activeAccount.id);
              if (targetTx?.originalTxId) {
                notificationService.removePendingNotifications(targetTx.originalTxId, activeAccount.id);
              }
              const conflictTxIds = [txId, targetTx?.originalTxId].filter(Boolean) as string[];
              notificationService.pruneExpiredPendingRequestNotifications(
                { pendingTxIds: conflictTxIds, settleTxIds: conflictTxIds },
                activeAccount.id
              );
              showToast(
                isArabic
                  ? '⚠️ تعذر التأكيد: قام الطرف الآخر بإلغاء المعاملة قبل قليل، وتم تحديث السجل كمعاملة ملغاة!'
                  : '⚠️ Cannot confirm: The other party cancelled this transaction moments ago, and the log has been updated as cancelled!'
              );
              broadcastRealtimeSync();
              verifyOutcome = { ok: true, conflict: true };
            } else {
              // Reject/Cancel hit 409 conflict (counterparty already finalized it on server)
              rollbackVerification(undefined, { silent: true });
              try {
                const restoreRes = await apiService.restoreLedger({
                  userId: authUser.id,
                  accountId: activeAccount.id,
                  mode: 'ONLINE',
                });
                if (mutEpoch === activeAccountEpochRef.current && restoreRes?.success && Array.isArray(restoreRes.transactions)) {
                  const srvMatch = restoreRes.transactions.find(
                    (st) =>
                      st &&
                      (txAliasSet.has(st.id) || (st.originalTxId && txAliasSet.has(st.originalTxId)))
                  );
                  if (srvMatch) {
                    const latestNow = transactionsRef.current || [];
                    const reconciled = deduplicateLedgerTransactions(
                      latestNow.map((t) => {
                        if (!(txAliasSet.has(t.id) || (t.originalTxId && txAliasSet.has(t.originalTxId)))) return t;
                        const cleanedConflictTx: any = { ...t, ...srvMatch, signedAmount: t.signedAmount };
                        if (cleanedConflictTx.status === 'CONFIRMED') {
                          delete cleanedConflictTx.canceledBy;
                          delete cleanedConflictTx.rejectedBy;
                          delete cleanedConflictTx.rejectionReason;
                        } else if (cleanedConflictTx.status === 'REJECTED' || cleanedConflictTx.status === 'CANCELLED') {
                          delete cleanedConflictTx.confirmedBy;
                        }
                        return cleanedConflictTx as Transaction;
                      }),
                      { skipClientExistingMerge: true }
                    );
                    const recContacts = recalculateContactBalances(contactsRef.current, reconciled);
                    contactsRef.current = recContacts;
                    setContacts(recContacts);
                    storageService.saveContacts(recContacts, activeAccount.id, activeAccount.mode);
                    transactionsRef.current = reconciled;
                    setTransactions(reconciled);
                    storageService.saveTransactions(reconciled, activeAccount.id, activeAccount.mode);
                  }
                }
              } catch {}
              showToast(
                translateServerMessage(res.error || '', settingsRef.current.language) ||
                  (isArabic
                    ? '⚠️ تم البت في هذه المعاملة مسبقاً بالسجل المالي، تم تحديث حالتها من السيرفر.'
                    : '⚠️ This transaction was already finalized on the server; state refreshed.')
              );
              broadcastRealtimeSync();
              verifyOutcome = { ok: true, conflict: true };
            }
          } else if (!res || !res.success) {
            const politeVerifyErr = formatServerOrOfflineError(
              res,
              '⚠️ تعذر تأكيد الرد في السيرفر، تم التراجع محلياً',
              '⚠️ Server failed to verify action; local changes reverted'
            );
            rollbackVerification(politeVerifyErr);
            verifyOutcome = { ok: false, error: politeVerifyErr };
          } else {
            const isLastInQueue = getTotalPendingTxQueueCount() <= 1;
            verificationQueueAnyCommittedRef.current = true;
            if (typeof res.walletCash === 'number') {
              verificationQueueLastServerCashRef.current = res.walletCash;
            }
            let committedVerifyCash =
              typeof currentWalletCashRef.current === 'number'
                ? currentWalletCashRef.current
                : nextWalletCash;
            let committedVerifySettings = settingsRef.current;
            if (typeof res.walletCash === 'number' && isLastInQueue) {
              recordAppliedServerWalletCash(res);
              committedVerifyCash = res.walletCash;
              currentWalletCashRef.current = res.walletCash;
              lastLocalWalletCashMutationRef.current = Date.now();
              committedVerifySettings = { ...settingsRef.current, currentWalletCash: res.walletCash };
              settingsRef.current = committedVerifySettings;
              setSettings(committedVerifySettings);
              storageService.saveSettings(committedVerifySettings, activeAccount.id, activeAccount.mode);
              storageService.saveWalletCash(res.walletCash, activeAccount.id, activeAccount.mode);
              apiService.updateSessionUser({ walletCash: res.walletCash });
              saveRegisteredUser({ ...authUser, walletCash: res.walletCash });
            }
            let committedVerifyTxs = transactionsRef.current || dedupedUpdated;
            let committedVerifyContacts = contactsRef.current || updatedContacts;
            const srvVerifyTx = (res as any)?.transaction as Transaction | undefined;
            const srvUpdatedDebts = Array.isArray((res as any)?.updatedDebts)
              ? ((res as any).updatedDebts as Transaction[])
              : [];
            if (srvVerifyTx?.id || srvUpdatedDebts.length > 0) {
              const srvTargetIsSettle = Boolean(srvVerifyTx && isSettlementTransaction(srvVerifyTx));
              const srvTargetPatchMap = new Map<string, Transaction>();
              if (srvVerifyTx?.id) {
                for (const a of expandClientTxAliases(srvVerifyTx.id)) srvTargetPatchMap.set(a, srvVerifyTx);
                if (srvVerifyTx.originalTxId && (!srvTargetIsSettle || srvVerifyTx.originalTxId.startsWith('tx-settle-'))) {
                  for (const a of expandClientTxAliases(srvVerifyTx.originalTxId)) {
                    if (!srvTargetPatchMap.has(a)) srvTargetPatchMap.set(a, srvVerifyTx);
                  }
                }
              }
              const srvDebtPatchMap = new Map<string, Transaction>();
              for (const srvDebt of srvUpdatedDebts) {
                if (!srvDebt?.id || isSettlementTransaction(srvDebt)) continue;
                for (const a of expandClientTxAliases(srvDebt.id)) srvDebtPatchMap.set(a, srvDebt);
                if (srvDebt.originalTxId) {
                  for (const a of expandClientTxAliases(srvDebt.originalTxId)) {
                    if (!srvDebtPatchMap.has(a)) srvDebtPatchMap.set(a, srvDebt);
                  }
                }
              }
              const patchedVerifyTxs = committedVerifyTxs.map((t) => {
                const tIsSettle = isSettlementTransaction(t);
                let patch: Transaction | undefined;
                if (!tIsSettle) {
                  patch =
                    srvDebtPatchMap.get(t.id) ||
                    (t.originalTxId ? srvDebtPatchMap.get(t.originalTxId) : undefined);
                }
                if (!patch && tIsSettle === srvTargetIsSettle) {
                  patch =
                    srvTargetPatchMap.get(t.id) ||
                    (t.originalTxId && (!tIsSettle || t.originalTxId.startsWith('tx-settle-'))
                      ? srvTargetPatchMap.get(t.originalTxId)
                      : undefined);
                }
                if (!patch) return t;
                const merged: any = {
                  ...t,
                  ...patch,
                  signedAmount: t.signedAmount,
                  ...(Array.isArray(patch.repaymentHistory)
                    ? { repaymentHistory: patch.repaymentHistory }
                    : Array.isArray(t.repaymentHistory)
                      ? { repaymentHistory: t.repaymentHistory }
                      : {}),
                };
                if (!patch.pendingSettlement) delete merged.pendingSettlement;
                if (!patch.pendingExtension) delete merged.pendingExtension;
                if (merged.status === 'CONFIRMED') {
                  delete merged.canceledBy;
                  delete merged.rejectedBy;
                  delete merged.rejectionReason;
                } else if (merged.status === 'REJECTED' || merged.status === 'CANCELLED') {
                  delete merged.confirmedBy;
                }
                return merged as Transaction;
              });
              for (const srvDebt of srvUpdatedDebts) {
                if (
                  srvDebt?.id &&
                  !isSettlementTransaction(srvDebt) &&
                  !patchedVerifyTxs.some(
                    (lt) =>
                      !isSettlementTransaction(lt) &&
                      (lt.id === srvDebt.id ||
                        (srvDebt.originalTxId && (lt.id === srvDebt.originalTxId || lt.originalTxId === srvDebt.originalTxId)))
                  )
                ) {
                  patchedVerifyTxs.push(srvDebt);
                }
              }
              committedVerifyTxs = deduplicateLedgerTransactions(patchedVerifyTxs);
              committedVerifyContacts = recalculateContactBalances(committedVerifyContacts, committedVerifyTxs);
              transactionsRef.current = committedVerifyTxs;
              contactsRef.current = committedVerifyContacts;
              setTransactions(committedVerifyTxs);
              setContacts(committedVerifyContacts);
              storageService.saveTransactions(committedVerifyTxs, activeAccount.id, activeAccount.mode);
              storageService.saveContacts(committedVerifyContacts, activeAccount.id, activeAccount.mode);
            }
            if (isLastInQueue) {
              verificationQueueLastSyncedRef.current = true;
              syncCurrentLedger(committedVerifyContacts, committedVerifyTxs, committedVerifyCash, committedVerifySettings);
            }
            const verifyTxIds = [txId, targetTx?.originalTxId, srvVerifyTx?.id, srvVerifyTx?.originalTxId].filter(Boolean) as string[];
            if (Array.isArray(res.deletedNotificationIds) && res.deletedNotificationIds.length > 0) {
              notificationService.mergeServerNotifications([], activeAccount.id, res.deletedNotificationIds);
            }
            notificationService.pruneExpiredPendingRequestNotifications(
              { pendingTxIds: verifyTxIds, settleTxIds: verifyTxIds },
              activeAccount.id
            );
            if (isLastInQueue) {
              broadcastRealtimeSync();
            }
            deliverVerificationSuccessSideEffects();
            verifyOutcome = { ok: true };
          }
        } catch (err: any) {
          const politeCatchErr = formatServerOrOfflineError(
            err,
            '⚠️ تعذر تأكيد الرد في السيرفر، تم التراجع محلياً',
            '⚠️ Server failed to verify action; local changes reverted'
          );
          if (mutEpoch === activeAccountEpochRef.current) {
            rollbackVerification(politeCatchErr);
          }
          verifyOutcome = { ok: false, error: politeCatchErr };
        } finally {
          removeInFlightTxAliases(txVerifyAliases);
          pendingVerificationCountRef.current = Math.max(0, pendingVerificationCountRef.current - 1);
          if (pendingVerificationCountRef.current === 0 && mutEpoch === activeAccountEpochRef.current) {
            if (getTotalPendingTxQueueCount() === 0 && verificationQueueAnyCommittedRef.current && !verificationQueueLastSyncedRef.current) {
              let drainCash = currentWalletCashRef.current;
              let drainSettings = settingsRef.current;
              if (
                typeof verificationQueueLastServerCashRef.current === 'number' &&
                inFlightVerifyTxIdsRef.current.size === 0
              ) {
                drainCash = verificationQueueLastServerCashRef.current;
                currentWalletCashRef.current = drainCash;
                drainSettings = { ...settingsRef.current, currentWalletCash: drainCash };
                settingsRef.current = drainSettings;
                setSettings(drainSettings);
                storageService.saveSettings(drainSettings, activeAccount.id, activeAccount.mode);
                storageService.saveWalletCash(drainCash, activeAccount.id, activeAccount.mode);
                apiService.updateSessionUser({ walletCash: drainCash });
                saveRegisteredUser({ ...authUser, walletCash: drainCash });
              }
              syncCurrentLedger(contactsRef.current, transactionsRef.current, drainCash, drainSettings);
              broadcastRealtimeSync();
            }
            verificationQueueAnyCommittedRef.current = false;
            verificationQueueLastSyncedRef.current = false;
            verificationQueueLastServerCashRef.current = undefined;
            flushDeferredAutoBackupIfIdle(mutEpoch);
          }
        }
      };

      verificationQueueRef.current = verificationQueueRef.current.then(executeQueuedRespond, executeQueuedRespond);
      await verificationQueueRef.current;
      return verifyOutcome;
    } else {
      syncCurrentLedger(updatedContacts, dedupedUpdated, nextWalletCash, nextSettingsForSync);
      deliverVerificationSuccessSideEffects();
      return { ok: true };
    }
  };

  // Debt Due Date Extension / Shortening & Professional Reminder Handlers
  const handleExtendDebtDirect = async (
    txId: string,
    newDueDate: string,
    reason?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const prevTxsExtDirect = transactionsRef.current || transactions;
    const targetTx = prevTxsExtDirect.find((t) => t.id === txId);
    if (targetTx && isTransactionImmutableHistoryRecord(targetTx)) {
      const err = isArabic ? '⛔ هذا السجل مقفل ولا يمكن تمديد مهلته' : '⛔ This locked record cannot be extended';
      showToast(err);
      return { ok: false, error: err };
    }
    const prevDueMs = targetTx?.dueDate ? new Date(targetTx.dueDate).getTime() : NaN;
    const nextDueMs = newDueDate ? new Date(newDueDate).getTime() : NaN;
    const isShort = Boolean(!isNaN(prevDueMs) && !isNaN(nextDueMs) && nextDueMs < prevDueMs);
    const isDirectExt = isDirectOnlyTransaction(targetTx);
    if (!isDirectExt && isShort) {
      return await handleRequestDebtExtension(txId, newDueDate, reason);
    }
    if (targetTx && isExtensionLimitReachedInLast24Hours(targetTx)) {
      const limErr = getUnifiedLimitReachedMessage(isArabic);
      showToast(limErr);
      return { ok: false, error: limErr };
    }

    const extDirectAliases = targetTx
      ? buildEditTxAliases(targetTx)
      : new Set<string>(expandClientTxAliases(txId));
    if (Array.from(extDirectAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }

    const extNowIso = new Date().toISOString();
    const extIdDirect = `ext_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const prevExtDirectTxsById = capturePreEditTxsMap(prevTxsExtDirect, extDirectAliases);
    const updatedTxs = prevTxsExtDirect.map((t) => {
      if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
        const history = Array.isArray(t.extensionHistory) ? [...t.extensionHistory] : [];
        history.push({
          extId: extIdDirect,
          extendedBy: authUser?.username || activeAccount.name,
          previousDueDate: t.dueDate,
          newDueDate,
          extendedAt: extNowIso,
          requestedAt: extNowIso,
          reason,
          status: 'DIRECT',
          isShortening: isShort,
        });
        const extTsList = Array.isArray(t.extensionTimestamps) ? [...t.extensionTimestamps] : [];
        let quotaExtIso = extNowIso;
        if (extTsList.includes(quotaExtIso)) {
          quotaExtIso = new Date(new Date(extNowIso).getTime() + extTsList.length + 1).toISOString();
        }
        extTsList.push(quotaExtIso);
        const updated: Transaction = {
          ...t,
          dueDate: newDueDate,
          extensionHistory: history,
          extensionTimestamps: extTsList,
          updatedAt: extNowIso,
        };
        delete updated.pendingExtension;
        return updated;
      }
      return t;
    });

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const deliverExtDirectSideEffects = () => {
      // Request-only notification for counterparty (never self-notify and never notify on Direct transactions)
      if (!isDirectExt) {
        const myU = cleanUsername(authUser?.username || activeAccount.name);
        const sU = cleanUsername(targetTx?.senderUsername);
        const tU = cleanUsername(targetTx?.targetUsername);
        const counterparty = (sU && sU !== myU ? sU : tU && tU !== myU ? tU : cleanUsername(targetTx?.contactName));
        const counterAccount = accounts.find(
          (a) => cleanUsername(a.username) === counterparty || cleanUsername(a.name) === counterparty || a.id.toLowerCase() === counterparty
        );
        if (counterAccount && counterAccount.id !== activeAccount.id) {
          const extAmt = Math.abs(Number(targetTx?.remainingAmount ?? targetTx?.originalAmount ?? targetTx?.signedAmount ?? 0));
          const extCurr = targetTx?.originalCurrency || 'USD';
          const prevDue = targetTx?.dueDate;
          const { title: extTitle, message: extMsg } = buildExtensionAppliedNotification({
            actorUsername: authUser?.username || activeAccount.name,
            previousDueDate: prevDue,
            newDueDate,
            amount: extAmt,
            currency: extCurr,
            isArabic,
            isShortening: isShort,
          });
          notificationService.addNotification({
            type: 'DEBT_EXTENDED',
            title: extTitle,
            message: extMsg,
            transactionId: txId,
            meta: {
              amount: extAmt,
              currency: extCurr,
              previousDueDate: prevDue,
              dueDate: newDueDate,
              contactName: activeAccount.name,
              counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
              requestKind: 'EXTENSION',
              isShortening: isShort,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        isShort
          ? (isArabic ? '✓ تم تقصير مهلة المعاملة مباشرة بنجاح' : '✓ Transaction due date shortened directly')
          : (isArabic ? '✓ تم تمديد مهلة الدين مباشرة بنجاح' : '✓ Debt due date extended directly successfully')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && !isDirectExt) {
      const extDirectMutEpoch = activeAccountEpochRef.current;
      const myU = authUser.username.toLowerCase().replace(/^@+/, '');
      const sU = (targetTx?.senderUsername || '').toLowerCase().replace(/^@+/, '');
      const tU = (targetTx?.targetUsername || '').toLowerCase().replace(/^@+/, '');
      const counterparty = (sU && sU !== myU ? targetTx?.senderUsername : tU && tU !== myU ? targetTx?.targetUsername : targetTx?.contactName)?.replace(/^@+/, '');
      let extDirectOk = false;
      let extDirectErr: string | undefined;
      const rollbackExtDirect = (errMsg?: string) => {
        if (extDirectMutEpoch !== activeAccountEpochRef.current) return;
        extDirectErr = formatServerOrOfflineError(
          errMsg,
          '⚠️ تعذر تأكيد تعديل الأجل في السيرفر، تم التراجع',
          '⚠️ Server rejected deadline update; local changes reverted'
        );
        executeSurgicalExtensionRollback({
          txAliases: extDirectAliases,
          prevTxsById: prevExtDirectTxsById,
          errMsg: extDirectErr,
          fallbackErrMsg: extDirectErr,
        });
      };
      addInFlightTxAliases(extDirectAliases);
      try {
        const outcome = await runTrackedMutation(() =>
          enqueueAccountTxMutation(extDirectAliases, () => {
            if (extDirectMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.extendDebtOnline({
                  transactionId: txId,
                  accountId: activeAccount.id,
                  requestedBy: authUser.username,
                  newDueDate,
                  actionType: 'DIRECT_EXTEND',
                  reason,
                  counterpartyUsername: counterparty,
                  extId: extIdDirect,
                  extendedAt: extNowIso,
                  requestedAt: extNowIso,
                }),
              onForceLogout: (err) => {
                extDirectErr = err;
                forcedLogoutHandlerRef.current(err);
              },
              onRollback: (err) => rollbackExtDirect(err),
              onCommit: (_wc, extRes) => {
                if (extDirectMutEpoch !== activeAccountEpochRef.current) return;
                extDirectOk = true;
                let committedExtTxs = transactionsRef.current || updatedTxs;
                const srvExtTx = (extRes as any)?.transaction as Transaction | undefined;
                if (srvExtTx?.id) {
                  committedExtTxs = committedExtTxs.map((t) =>
                    !isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))
                      ? { ...t, ...srvExtTx, signedAmount: t.signedAmount }
                      : t
                  );
                  transactionsRef.current = committedExtTxs;
                  setTransactions(committedExtTxs);
                  storageService.saveTransactions(committedExtTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current, committedExtTxs);
                broadcastRealtimeSync();
                deliverExtDirectSideEffects();
              },
            });
          })
        );
        if (outcome?.kind !== 'COMMIT') {
          extDirectOk = false;
        }
      } catch (err: any) {
        extDirectOk = false;
        if (!extDirectErr) {
          extDirectErr = formatServerOrOfflineError(
            err,
            '⚠️ تعذر تأكيد تعديل الأجل في السيرفر، تم التراجع',
            '⚠️ Server rejected deadline update; local changes reverted'
          );
        }
      } finally {
        removeInFlightTxAliases(extDirectAliases);
      }
      return extDirectOk ? { ok: true } : { ok: false, error: extDirectErr };
    } else {
      syncCurrentLedger(contactsRef.current, updatedTxs);
      deliverExtDirectSideEffects();
      return { ok: true };
    }
  };

  const handleRequestDebtExtension = async (
    txId: string,
    newDueDate: string,
    reason?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    const prevTxsExtReq = transactionsRef.current || transactions;
    const targetTx = prevTxsExtReq.find((t) => t.id === txId);
    if (targetTx && isTransactionImmutableHistoryRecord(targetTx)) {
      const err = isArabic ? '⛔ هذا السجل مقفل ولا يمكن طلب تمديده' : '⛔ This locked record cannot be extended';
      showToast(err);
      return { ok: false, error: err };
    }
    if (targetTx && isExtensionLimitReachedInLast24Hours(targetTx)) {
      const limErr = getUnifiedLimitReachedMessage(isArabic);
      showToast(limErr);
      return { ok: false, error: limErr };
    }
    const extReqAliases = targetTx
      ? buildEditTxAliases(targetTx)
      : new Set<string>(expandClientTxAliases(txId));
    if (Array.from(extReqAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }

    const prevDueMs = targetTx?.dueDate ? new Date(targetTx.dueDate).getTime() : NaN;
    const nextDueMs = newDueDate ? new Date(newDueDate).getTime() : NaN;
    const isShort = Boolean(!isNaN(prevDueMs) && !isNaN(nextDueMs) && nextDueMs < prevDueMs);
    const isCreditorRole = targetTx
      ? (targetTx.isRequestCashflow
          ? (targetTx.flowType === 'INCOME' || targetTx.requestCashflowKind === 'INCOME' || targetTx.signedAmount > 0)
          : targetTx.signedAmount < 0)
      : false;
    const extReqIso = new Date().toISOString();
    const extIdReq = `ext_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const prevExtReqTxsById = capturePreEditTxsMap(prevTxsExtReq, extReqAliases);
    const updatedTxs = prevTxsExtReq.map((t) => {
      if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
        const extTsList = Array.isArray(t.extensionTimestamps) ? [...t.extensionTimestamps] : [];
        let quotaExtIso = extReqIso;
        if (extTsList.includes(quotaExtIso)) {
          quotaExtIso = new Date(new Date(extReqIso).getTime() + extTsList.length + 1).toISOString();
        }
        extTsList.push(quotaExtIso);
        return {
          ...t,
          extensionTimestamps: extTsList,
          pendingExtension: {
            extId: extIdReq,
            requestedBy: authUser?.username || activeAccount.name,
            requestedByRole: isCreditorRole ? ('CREDITOR' as const) : ('DEBTOR' as const),
            newDueDate,
            reason,
            status: 'PENDING' as const,
            requestedAt: extReqIso,
            isShortening: isShort,
          },
          updatedAt: extReqIso,
        };
      }
      return t;
    });

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const deliverExtReqSideEffects = () => {
      // Notify ONLY counterparty if in local account list; never self-notify requester
      if (!isDirectOnlyTransaction(targetTx)) {
        const myU = cleanUsername(authUser?.username || activeAccount.name);
        const sU = cleanUsername(targetTx?.senderUsername);
        const tU = cleanUsername(targetTx?.targetUsername);
        const counterparty = (sU && sU !== myU ? sU : tU && tU !== myU ? tU : cleanUsername(targetTx?.contactName));
        const counterAccount = counterparty && counterparty !== myU
          ? accounts.find((a) => cleanUsername(a.username) === counterparty || cleanUsername(a.name) === counterparty || a.id.toLowerCase() === counterparty)
          : undefined;
        if (counterAccount && counterAccount.id !== activeAccount.id) {
          const extAmt = Math.abs(Number(targetTx?.remainingAmount ?? targetTx?.originalAmount ?? targetTx?.signedAmount ?? 0));
          const extCurr = targetTx?.originalCurrency || 'USD';
          const { title: extReqTitle, message: extReqMsg } = buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'INCOMING',
            actorUsername: authUser?.username || activeAccount.name,
            amount: extAmt,
            currency: extCurr,
            isArabic,
            isShortening: isShort,
          });
          notificationService.addNotification({
            type: 'DEBT_EXTENSION_REQUESTED',
            title: extReqTitle,
            message: extReqMsg,
            transactionId: txId,
            meta: {
              amount: extAmt,
              currency: extCurr,
              requestedDueDate: newDueDate,
              contactName: activeAccount.name,
              counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
              requestKind: 'EXTENSION',
              isShortening: isShort,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        isShort
          ? (isArabic
              ? 'تم إرسال طلب تقصير المهلة إلى الطرف الآخر وبانتظار موافقته'
              : 'Deadline shortening request sent to counterparty and awaiting approval')
          : (isArabic
              ? 'تم إرسال طلب تمديد المهلة إلى الدائن وبانتظار موافقته'
              : 'Due date extension request sent to creditor and awaiting approval')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && !isDirectOnlyTransaction(targetTx)) {
      const extReqMutEpoch = activeAccountEpochRef.current;
      const myU = authUser.username.toLowerCase().replace(/^@+/, '');
      const sU = (targetTx?.senderUsername || '').toLowerCase().replace(/^@+/, '');
      const tU = (targetTx?.targetUsername || '').toLowerCase().replace(/^@+/, '');
      const counterparty = (sU && sU !== myU ? targetTx?.senderUsername : tU && tU !== myU ? targetTx?.targetUsername : targetTx?.contactName)?.replace(/^@+/, '');
      let extReqOk = false;
      let extReqErr: string | undefined;
      const rollbackExtReq = (errMsg?: string) => {
        if (extReqMutEpoch !== activeAccountEpochRef.current) return;
        extReqErr = formatServerOrOfflineError(
          errMsg,
          '⚠️ تعذر إرسال طلب المهلة للسيرفر، تم التراجع',
          '⚠️ Server rejected deadline request; local changes reverted'
        );
        executeSurgicalExtensionRollback({
          txAliases: extReqAliases,
          prevTxsById: prevExtReqTxsById,
          errMsg: extReqErr,
          fallbackErrMsg: extReqErr,
        });
      };
      addInFlightTxAliases(extReqAliases);
      try {
        const outcome = await runTrackedMutation(() =>
          enqueueAccountTxMutation(extReqAliases, () => {
            if (extReqMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.extendDebtOnline({
                  transactionId: txId,
                  accountId: activeAccount.id,
                  requestedBy: authUser.username,
                  newDueDate,
                  actionType: 'REQUEST',
                  reason,
                  counterpartyUsername: counterparty,
                  extId: extIdReq,
                  requestedAt: extReqIso,
                }),
              onForceLogout: (err) => {
                extReqErr = err;
                forcedLogoutHandlerRef.current(err);
              },
              onRollback: (err) => rollbackExtReq(err),
              onCommit: (_wc, extRes) => {
                if (extReqMutEpoch !== activeAccountEpochRef.current) return;
                extReqOk = true;
                let committedExtTxs = transactionsRef.current || updatedTxs;
                const srvExtTx = (extRes as any)?.transaction as Transaction | undefined;
                if (srvExtTx?.id) {
                  committedExtTxs = committedExtTxs.map((t) =>
                    !isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))
                      ? { ...t, ...srvExtTx, signedAmount: t.signedAmount }
                      : t
                  );
                  transactionsRef.current = committedExtTxs;
                  setTransactions(committedExtTxs);
                  storageService.saveTransactions(committedExtTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current, committedExtTxs);
                broadcastRealtimeSync();
                deliverExtReqSideEffects();
              },
            });
          })
        );
        if (outcome?.kind !== 'COMMIT') {
          extReqOk = false;
        }
      } catch (err: any) {
        extReqOk = false;
        if (!extReqErr) {
          extReqErr = formatServerOrOfflineError(
            err,
            '⚠️ تعذر إرسال طلب المهلة للسيرفر، تم التراجع',
            '⚠️ Server rejected deadline request; local changes reverted'
          );
        }
      } finally {
        removeInFlightTxAliases(extReqAliases);
      }
      return extReqOk ? { ok: true } : { ok: false, error: extReqErr };
    } else {
      syncCurrentLedger(contactsRef.current, updatedTxs);
      deliverExtReqSideEffects();
      return { ok: true };
    }
  };

  const handleAcceptDebtExtension = async (txId: string): Promise<void> => {
    if (!requireOnlineNetworkForAction()) return;
    const prevTxsExtAccept = transactionsRef.current || transactions;
    const targetTx = prevTxsExtAccept.find((t) => t.id === txId);
    if (targetTx && isTransactionImmutableHistoryRecord(targetTx)) return;
    const extAccAliases = targetTx
      ? buildEditTxAliases(targetTx)
      : new Set<string>(expandClientTxAliases(txId));
    if (Array.from(extAccAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) return;

    const newDue = targetTx?.pendingExtension?.newDueDate || new Date(Date.now() + 7 * 86400000).toISOString();
    const prevDueMs = targetTx?.dueDate ? new Date(targetTx.dueDate).getTime() : NaN;
    const newDueMs = newDue ? new Date(newDue).getTime() : NaN;
    const isShort = Boolean(
      targetTx?.pendingExtension?.isShortening ??
      (!isNaN(prevDueMs) && !isNaN(newDueMs) && newDueMs < prevDueMs)
    );
    const extAccNow = new Date().toISOString();
    const extAccId = targetTx?.pendingExtension?.extId || `ext_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const prevExtAccTxsById = capturePreEditTxsMap(prevTxsExtAccept, extAccAliases);
    const updatedTxs = prevTxsExtAccept.map((t) => {
      if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
        const history = Array.isArray(t.extensionHistory) ? [...t.extensionHistory] : [];
        history.push({
          extId: extAccId,
          extendedBy: authUser?.username || activeAccount.name,
          previousDueDate: t.dueDate,
          newDueDate: newDue,
          extendedAt: extAccNow,
          requestedAt: t.pendingExtension?.requestedAt || extAccNow,
          reason: t.pendingExtension?.reason,
          status: 'ACCEPTED',
          isShortening: isShort,
        });
        const updated: Transaction = {
          ...t,
          dueDate: newDue,
          extensionHistory: history,
          updatedAt: extAccNow,
        };
        delete updated.pendingExtension;
        return updated;
      }
      return t;
    });

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const deliverExtAcceptSideEffects = () => {
      // Notify ONLY requester if in local account list; never self-notify responder
      if (!isDirectOnlyTransaction(targetTx)) {
        const myU = cleanUsername(authUser?.username || activeAccount.name);
        const reqU = cleanUsername(targetTx?.pendingExtension?.requestedBy);
        const sU = cleanUsername(targetTx?.senderUsername);
        const tU = cleanUsername(targetTx?.targetUsername);
        const counterparty = reqU && reqU !== myU
          ? reqU
          : (sU && sU !== myU ? sU : tU && tU !== myU ? tU : cleanUsername(targetTx?.contactName));
        const counterAccount = accounts.find(
          (a) => cleanUsername(a.username) === counterparty || cleanUsername(a.name) === counterparty || a.id.toLowerCase() === counterparty
        );
        if (counterAccount && counterAccount.id !== activeAccount.id) {
          const extAmt = Math.abs(Number(targetTx?.remainingAmount ?? targetTx?.originalAmount ?? targetTx?.signedAmount ?? 0));
          const extCurr = targetTx?.originalCurrency || 'USD';
          const prevDue = targetTx?.dueDate;
          const { title: extAccTitle, message: extAccMsg } = buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'ACCEPTED',
            actorUsername: authUser?.username || activeAccount.name,
            amount: extAmt,
            currency: extCurr,
            isArabic,
            isShortening: isShort,
          });
          notificationService.addNotification({
            type: 'DEBT_EXTENSION_ACCEPTED',
            title: extAccTitle,
            message: extAccMsg,
            transactionId: txId,
            meta: {
              amount: extAmt,
              currency: extCurr,
              previousDueDate: prevDue,
              dueDate: newDue,
              contactName: activeAccount.name,
              counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
              requestKind: 'EXTENSION',
              isShortening: isShort,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        isShort
          ? (isArabic ? '✓ تمت الموافقة على تقصير المهلة بنجاح' : '✓ Deadline shortening approved successfully')
          : (isArabic ? '✓ تمت الموافقة على تمديد المهلة بنجاح' : '✓ Due date extension approved successfully')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && !isDirectOnlyTransaction(targetTx)) {
      const extAccMutEpoch = activeAccountEpochRef.current;
      const counterparty = targetTx?.pendingExtension?.requestedBy || targetTx?.contactName?.replace(/^@/, '');
      const rollbackExtAccept = (errMsg?: string) => {
        if (extAccMutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalExtensionRollback({
          txAliases: extAccAliases,
          prevTxsById: prevExtAccTxsById,
          errMsg: formatServerOrOfflineError(
            errMsg,
            '⚠️ تعذر تأكيد قبول طلب المهلة في السيرفر، تم التراجع',
            '⚠️ Server rejected deadline acceptance; local changes reverted'
          ),
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر تأكيد قبول طلب المهلة في السيرفر، تم التراجع'
            : '⚠️ Server rejected deadline acceptance; local changes reverted',
        });
      };
      addInFlightTxAliases(extAccAliases);
      addInFlightTxAction(extAccAliases, 'ACCEPT_EXT');
      try {
        await runTrackedMutation(() =>
          enqueueAccountTxMutation(extAccAliases, () => {
            if (extAccMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.extendDebtOnline({
                  transactionId: txId,
                  accountId: activeAccount.id,
                  requestedBy: authUser.username,
                  newDueDate: newDue,
                  actionType: 'ACCEPT',
                  counterpartyUsername: counterparty,
                  extId: extAccId,
                  extendedAt: extAccNow,
                  requestedAt: targetTx?.pendingExtension?.requestedAt || extAccNow,
                }),
              onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
              onRollback: (err) => rollbackExtAccept(err),
              onCommit: (_wc, extRes) => {
                if (extAccMutEpoch !== activeAccountEpochRef.current) return;
                let committedExtTxs = transactionsRef.current || updatedTxs;
                const srvExtTx = (extRes as any)?.transaction as Transaction | undefined;
                if (srvExtTx?.id) {
                  committedExtTxs = committedExtTxs.map((t) => {
                    if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
                      const merged: Transaction = { ...t, ...srvExtTx, signedAmount: t.signedAmount };
                      if (!srvExtTx.pendingExtension) delete merged.pendingExtension;
                      return merged;
                    }
                    return t;
                  });
                  transactionsRef.current = committedExtTxs;
                  setTransactions(committedExtTxs);
                  storageService.saveTransactions(committedExtTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current, committedExtTxs);
                broadcastRealtimeSync();
                deliverExtAcceptSideEffects();
              },
            });
          })
        );
      } catch {
      } finally {
        removeInFlightTxAliases(extAccAliases);
        removeInFlightTxAction(extAccAliases);
      }
    } else {
      syncCurrentLedger(contactsRef.current, updatedTxs);
      deliverExtAcceptSideEffects();
    }
  };

  const handleRejectDebtExtension = async (txId: string): Promise<void> => {
    if (!requireOnlineNetworkForAction()) return;
    const prevTxsExtReject = transactionsRef.current || transactions;
    const targetTx = prevTxsExtReject.find((t) => t.id === txId);
    if (targetTx && isTransactionImmutableHistoryRecord(targetTx)) return;
    const extRejAliases = targetTx
      ? buildEditTxAliases(targetTx)
      : new Set<string>(expandClientTxAliases(txId));
    if (Array.from(extRejAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) return;

    const prevDueMs = targetTx?.dueDate ? new Date(targetTx.dueDate).getTime() : NaN;
    const pendDueMs = targetTx?.pendingExtension?.newDueDate ? new Date(targetTx.pendingExtension.newDueDate).getTime() : NaN;
    const isShort = Boolean(
      targetTx?.pendingExtension?.isShortening ??
      (!isNaN(prevDueMs) && !isNaN(pendDueMs) && pendDueMs < prevDueMs)
    );
    const extRejNow = new Date().toISOString();
    const extRejId = targetTx?.pendingExtension?.extId || `ext_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const prevExtRejTxsById = capturePreEditTxsMap(prevTxsExtReject, extRejAliases);
    const updatedTxs = prevTxsExtReject.map((t) => {
      if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
        const history = Array.isArray(t.extensionHistory) ? [...t.extensionHistory] : [];
        history.push({
          extId: extRejId,
          extendedBy: authUser?.username || activeAccount.name,
          previousDueDate: t.dueDate,
          newDueDate: t.pendingExtension?.newDueDate || '',
          extendedAt: extRejNow,
          requestedAt: t.pendingExtension?.requestedAt || extRejNow,
          reason: isShort ? '[مرفوض] تم رفض طلب التقصير' : '[مرفوض] تم رفض طلب التمديد',
          status: 'REJECTED',
          isShortening: isShort,
        });
        const updated: Transaction = {
          ...t,
          extensionHistory: history,
          updatedAt: extRejNow,
        };
        delete updated.pendingExtension;
        return updated;
      }
      return t;
    });

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const deliverExtRejectSideEffects = () => {
      // Notify ONLY requester if in local account list; never self-notify responder
      if (!isDirectOnlyTransaction(targetTx)) {
        const myU = cleanUsername(authUser?.username || activeAccount.name);
        const reqU = cleanUsername(targetTx?.pendingExtension?.requestedBy);
        const sU = cleanUsername(targetTx?.senderUsername);
        const tU = cleanUsername(targetTx?.targetUsername);
        const counterparty = reqU && reqU !== myU
          ? reqU
          : (sU && sU !== myU ? sU : tU && tU !== myU ? tU : cleanUsername(targetTx?.contactName));
        const counterAccount = counterparty && counterparty !== myU
          ? accounts.find(
              (a) => cleanUsername(a.username) === counterparty || cleanUsername(a.name) === counterparty || a.id.toLowerCase() === counterparty
            )
          : undefined;
        if (counterAccount && counterAccount.id !== activeAccount.id) {
          const extAmt = Math.abs(Number(targetTx?.remainingAmount ?? targetTx?.originalAmount ?? targetTx?.signedAmount ?? 0));
          const extCurr = targetTx?.originalCurrency || 'USD';
          const { title: extRejTitle, message: extRejMsg } = buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'REJECTED',
            actorUsername: authUser?.username || activeAccount.name,
            amount: extAmt,
            currency: extCurr,
            isArabic,
            isShortening: isShort,
          });
          notificationService.addNotification({
            type: 'DEBT_EXTENSION_REJECTED',
            title: extRejTitle,
            message: extRejMsg,
            transactionId: txId,
            meta: {
              amount: extAmt,
              currency: extCurr,
              contactName: activeAccount.name,
              counterUsername: (authUser?.username || activeAccount.name).replace(/^@+/, ''),
              requestKind: 'EXTENSION',
              isShortening: isShort,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        isShort
          ? (isArabic ? 'تم رفض طلب تقصير المهلة' : 'Shortening request rejected')
          : (isArabic ? 'تم رفض طلب التمديد' : 'Extension request rejected')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && !isDirectOnlyTransaction(targetTx)) {
      const extRejMutEpoch = activeAccountEpochRef.current;
      const myU = authUser.username.toLowerCase().replace(/^@+/, '');
      const reqU = (targetTx?.pendingExtension?.requestedBy || '').toLowerCase().replace(/^@+/, '');
      const sU = (targetTx?.senderUsername || '').toLowerCase().replace(/^@+/, '');
      const tU = (targetTx?.targetUsername || '').toLowerCase().replace(/^@+/, '');
      const counterparty = (reqU && reqU !== myU ? targetTx?.pendingExtension?.requestedBy : sU && sU !== myU ? targetTx?.senderUsername : tU && tU !== myU ? targetTx?.targetUsername : targetTx?.contactName)?.replace(/^@+/, '');
      const rollbackExtReject = (errMsg?: string) => {
        if (extRejMutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalExtensionRollback({
          txAliases: extRejAliases,
          prevTxsById: prevExtRejTxsById,
          errMsg: formatServerOrOfflineError(
            errMsg,
            '⚠️ تعذر تأكيد رفض الطلب في السيرفر، تم التراجع',
            '⚠️ Server rejected deadline rejection; local changes reverted'
          ),
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر تأكيد رفض الطلب في السيرفر، تم التراجع'
            : '⚠️ Server rejected deadline rejection; local changes reverted',
        });
      };
      addInFlightTxAliases(extRejAliases);
      addInFlightTxAction(extRejAliases, 'REJECT_EXT');
      try {
        await runTrackedMutation(() =>
          enqueueAccountTxMutation(extRejAliases, () => {
            if (extRejMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.extendDebtOnline({
                  transactionId: txId,
                  accountId: activeAccount.id,
                  requestedBy: authUser.username,
                  newDueDate: '',
                  actionType: 'REJECT',
                  counterpartyUsername: counterparty,
                  extId: extRejId,
                  extendedAt: extRejNow,
                  requestedAt: targetTx?.pendingExtension?.requestedAt || extRejNow,
                }),
              onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
              onRollback: (err) => rollbackExtReject(err),
              onCommit: (_wc, extRes) => {
                if (extRejMutEpoch !== activeAccountEpochRef.current) return;
                let committedExtTxs = transactionsRef.current || updatedTxs;
                const srvExtTx = (extRes as any)?.transaction as Transaction | undefined;
                if (srvExtTx?.id) {
                  committedExtTxs = committedExtTxs.map((t) => {
                    if (!isSettlementTransaction(t) && (targetTx ? isSameDebt(t, targetTx) : expandClientTxAliases(t.id).includes(txId))) {
                      const merged: Transaction = { ...t, ...srvExtTx, signedAmount: t.signedAmount };
                      if (!srvExtTx.pendingExtension) delete merged.pendingExtension;
                      return merged;
                    }
                    return t;
                  });
                  transactionsRef.current = committedExtTxs;
                  setTransactions(committedExtTxs);
                  storageService.saveTransactions(committedExtTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current, committedExtTxs);
                broadcastRealtimeSync();
                deliverExtRejectSideEffects();
              },
            });
          })
        );
      } catch {
      } finally {
        removeInFlightTxAliases(extRejAliases);
        removeInFlightTxAction(extRejAliases);
      }
    } else {
      syncCurrentLedger(contactsRef.current, updatedTxs);
      deliverExtRejectSideEffects();
    }
  };

  const handleCancelDebtExtension = async (txId: string): Promise<void> => {
    if (!requireOnlineNetworkForAction()) return;
    const prevTxsExtCancel = transactionsRef.current || transactions;
    const targetTx = prevTxsExtCancel.find((t) => t.id === txId);
    if (!targetTx || isTransactionImmutableHistoryRecord(targetTx)) return;
    const extCanAliases = buildEditTxAliases(targetTx);
    if (Array.from(extCanAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) return;

    const prevDueMs = targetTx?.dueDate ? new Date(targetTx.dueDate).getTime() : NaN;
    const pendDueMs = targetTx?.pendingExtension?.newDueDate ? new Date(targetTx.pendingExtension.newDueDate).getTime() : NaN;
    const isShort = Boolean(
      targetTx?.pendingExtension?.isShortening ??
      (!isNaN(prevDueMs) && !isNaN(pendDueMs) && pendDueMs < prevDueMs)
    );
    const extCanNow = new Date().toISOString();
    const extCanId = targetTx?.pendingExtension?.extId || `ext_${Date.now()}_${generateSecureIdSuffix(6)}`;
    const prevExtCanTxsById = capturePreEditTxsMap(prevTxsExtCancel, extCanAliases);
    const updatedTxs = prevTxsExtCancel.map((t) => {
      if (!isSettlementTransaction(t) && isSameDebt(t, targetTx)) {
        const history = Array.isArray(t.extensionHistory) ? [...t.extensionHistory] : [];
        history.push({
          extId: extCanId,
          extendedBy: authUser?.username || activeAccount.name,
          previousDueDate: t.dueDate,
          newDueDate: t.pendingExtension?.newDueDate || '',
          extendedAt: extCanNow,
          requestedAt: t.pendingExtension?.requestedAt || extCanNow,
          reason: isShort ? '[ملغى] تم سحب وإلغاء طلب تقصير المهلة بواسطة مقدمه' : '[ملغى] تم سحب وإلغاء طلب التمديد بواسطة مقدمه',
          status: 'CANCELLED',
          isShortening: isShort,
        });
        const updated: Transaction = {
          ...t,
          extensionHistory: history,
          updatedAt: extCanNow,
        };
        delete updated.pendingExtension;
        return updated;
      }
      return t;
    });

    setTransactions(updatedTxs);
    transactionsRef.current = updatedTxs;
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const showExtCancelSuccessToast = () => {
      showToast(
        isShort
          ? (isArabic ? '✓ تم سحب وإلغاء طلب تقصير المهلة بنجاح' : '✓ Shortening request withdrawn and cancelled')
          : (isArabic ? '✓ تم سحب وإلغاء طلب التمديد بنجاح' : '✓ Extension request withdrawn and cancelled')
      );
    };

    if (activeAccount.mode === 'ONLINE' && authUser && !isDirectOnlyTransaction(targetTx)) {
      const extCanMutEpoch = activeAccountEpochRef.current;
      const myU = authUser.username.toLowerCase().replace(/^@+/, '');
      const sU = (targetTx?.senderUsername || '').toLowerCase().replace(/^@+/, '');
      const tU = (targetTx?.targetUsername || '').toLowerCase().replace(/^@+/, '');
      const counterparty = (sU && sU !== myU ? targetTx?.senderUsername : tU && tU !== myU ? targetTx?.targetUsername : targetTx?.contactName)?.replace(/^@+/, '');
      const rollbackExtCancel = (errMsg?: string) => {
        if (extCanMutEpoch !== activeAccountEpochRef.current) return;
        executeSurgicalExtensionRollback({
          txAliases: extCanAliases,
          prevTxsById: prevExtCanTxsById,
          errMsg: formatServerOrOfflineError(
            errMsg,
            '⚠️ تعذر سحب الطلب في السيرفر، تم التراجع',
            '⚠️ Could not cancel deadline request; local state reverted'
          ),
          fallbackErrMsg: isArabic
            ? '⚠️ تعذر سحب الطلب في السيرفر، تم التراجع'
            : '⚠️ Could not cancel deadline request; local state reverted',
        });
      };
      addInFlightTxAliases(extCanAliases);
      addInFlightTxAction(extCanAliases, 'CANCEL_EXT');
      try {
        await runTrackedMutation(() =>
          enqueueAccountTxMutation(extCanAliases, () => {
            if (extCanMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.extendDebtOnline({
                  transactionId: txId,
                  accountId: activeAccount.id,
                  requestedBy: authUser.username,
                  newDueDate: '',
                  actionType: 'CANCEL',
                  counterpartyUsername: counterparty,
                  extId: extCanId,
                  extendedAt: extCanNow,
                  requestedAt: targetTx?.pendingExtension?.requestedAt || extCanNow,
                }),
              onForceLogout: (err) => forcedLogoutHandlerRef.current(err),
              onRollback: (err) => rollbackExtCancel(err),
              onCommit: (_wc, extRes) => {
                if (extCanMutEpoch !== activeAccountEpochRef.current) return;
                let committedExtTxs = transactionsRef.current || updatedTxs;
                const srvExtTx = (extRes as any)?.transaction as Transaction | undefined;
                if (srvExtTx?.id) {
                  committedExtTxs = committedExtTxs.map((t) => {
                    if (!isSettlementTransaction(t) && isSameDebt(t, targetTx)) {
                      const merged: Transaction = { ...t, ...srvExtTx, signedAmount: t.signedAmount };
                      if (!srvExtTx.pendingExtension) delete merged.pendingExtension;
                      return merged;
                    }
                    return t;
                  });
                  transactionsRef.current = committedExtTxs;
                  setTransactions(committedExtTxs);
                  storageService.saveTransactions(committedExtTxs, activeAccount.id, activeAccount.mode);
                }
                syncCurrentLedger(contactsRef.current, committedExtTxs);
                const cancelExtTxIds = [txId, targetTx?.originalTxId, srvExtTx?.id, srvExtTx?.originalTxId].filter(Boolean) as string[];
                if (Array.isArray(extRes?.deletedNotificationIds) && extRes.deletedNotificationIds.length > 0) {
                  notificationService.mergeServerNotifications([], activeAccount.id, extRes.deletedNotificationIds);
                }
                notificationService.pruneExpiredPendingRequestNotifications({ extTxIds: cancelExtTxIds }, activeAccount.id);
                broadcastRealtimeSync();
                showExtCancelSuccessToast();
              },
            });
          })
        );
      } catch {
      } finally {
        removeInFlightTxAliases(extCanAliases);
        removeInFlightTxAction(extCanAliases);
      }
    } else {
      syncCurrentLedger(contactsRef.current, updatedTxs);
      showExtCancelSuccessToast();
    }
  };

  const [inFlightReminderTxId, setInFlightReminderTxId] = useState<string | null>(null);

  const handleDirectSendReminder = async (tx: Transaction) => {
    if (!requireOnlineNetworkForAction()) return;
    if (!tx || !tx.id) return;
    if (isTransactionImmutableHistoryRecord(tx)) {
      showToast(isArabic ? '⛔ لا يمكن إرسال تذكير لسجل مقفل لحساب محذوف أو صديق سابق' : '⛔ Cannot send a reminder for a locked record of a deleted account or former friend');
      return;
    }
    const remAliases = buildEditTxAliases(tx);
    if (inFlightReminderTxId === tx.id || Array.from(remAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) return;

    // Strict 24-Hour After Creation & 24-Hour Cooldown Guards (no 3-reminder cap)
    const cooldownMs = 24 * 60 * 60 * 1000;
    const createdAtMs = new Date(tx.createdAt || tx.date || 0).getTime();
    if (createdAtMs > 0 && Date.now() - createdAtMs < cooldownMs) {
      showToast(
        isArabic
          ? '⏳ يمكن إرسال التذكير بعد مرور ٢٤ ساعة من إنشاء المعاملة'
          : '⏳ Reminder can be sent 24 hours after transaction creation'
      );
      return;
    }
    const lastSent = tx.lastReminderSentAt ? new Date(tx.lastReminderSentAt).getTime() : 0;
    if (lastSent > 0 && Date.now() - lastSent < cooldownMs) {
      showToast(
        isArabic
          ? '⏳ يمكن إرسال تذكير واحد فقط كل ٢٤ ساعة'
          : '⏳ Only one reminder can be sent every 24 hours'
      );
      return;
    }

    setInFlightReminderTxId(tx.id);
    addInFlightTxAliases(remAliases);
    addInFlightTxAction(remAliases, 'REMIND');

    try {
      const myUsername = cleanUsername(authUser?.username || (activeAccount?.name !== 'حسابي' && activeAccount?.name !== 'my account' ? activeAccount?.name : ''));

      // Determine authentic DEBTOR (recipient) via linked contact username -> transaction fields -> fallback
      const senderClean = cleanUsername(tx.senderUsername);
      const targetClean = cleanUsername(tx.targetUsername);
      const contactClean = cleanUsername(tx.contactName);
      const linkedContact = (contactsRef.current || contacts).find(
        (c) =>
          (tx.contactId && c.id === tx.contactId) ||
          (tx.targetUserId && c.userId === tx.targetUserId) ||
          (tx.senderUserId && c.userId === tx.senderUserId) ||
          cleanUsername(c.name) === contactClean ||
          cleanUsername(c.username) === contactClean ||
          isTransactionForContact(tx, c, myUsername, authUser?.id)
      );
      const authenticContactUsername = resolveAuthenticContactUsername(linkedContact);
      const linkedContactFallbackUsername = resolveContactPeerUsername(linkedContact);
      const isInvalid = (val: string) => !val || val === myUsername || val === 'حسابي' || val === 'my account';

      let debtorUsername = '';
      if (!isInvalid(authenticContactUsername)) debtorUsername = authenticContactUsername;
      else if (!isInvalid(targetClean)) debtorUsername = targetClean;
      else if (!isInvalid(senderClean)) debtorUsername = senderClean;
      else if (!isInvalid(linkedContactFallbackUsername)) debtorUsername = linkedContactFallbackUsername;
      else if (!isInvalid(contactClean)) debtorUsername = contactClean;
      else debtorUsername = authenticContactUsername || targetClean || senderClean || linkedContactFallbackUsername || contactClean || '';

      const effectiveAmt =
        tx.remainingAmount !== undefined
          ? tx.remainingAmount
          : Math.abs(tx.originalAmount || tx.signedAmount || 0);
      const activeCurrency = tx.originalCurrency || settings.currency || 'USD';

      // Single unified payment reminder message (one-click direct send, no tone selection)
      const unifiedReminderMessage = isArabic
        ? `أذكركم لسداد المبلغ بقيمة ${effectiveAmt} ${activeCurrency} ل@${myUsername || 'الدائن'} في أسرع وقت ،وشكرا`
        : `Reminder to pay the amount of ${effectiveAmt} ${activeCurrency} to @${myUsername || 'Creditor'} as soon as possible, thank you`;

      // Dispatch online to server
      let serverSuccessMessage: string | undefined;
      if (activeAccount.mode === 'ONLINE' && authUser) {
        try {
          const res = await apiService.sendDebtReminderOnline({
            transactionId: tx.id,
            originalTxId: tx.originalTxId,
            senderUsername: myUsername || authUser.username,
            targetUsername: debtorUsername,
            amount: effectiveAmt,
            currency: activeCurrency,
            customMessage: unifiedReminderMessage,
          });
          if (!res || res.success === false) {
            showToast(
              formatServerOrOfflineError(
                res,
                'تعذر إرسال التذكير بالسداد',
                'Could not send repayment reminder'
              )
            );
            return;
          }
          if (res?.message) {
            serverSuccessMessage = translateServerMessage(res.message, settings.language);
          }
        } catch (err: any) {
          showToast(
            formatServerOrOfflineError(
              err,
              '⚠️ تعذر إرسال التذكير لعدم توفر الاتصال بالسيرفر',
              '⚠️ Could not send reminder: server unreachable'
            )
          );
          return;
        }
      }

      // Update transaction reminder timestamp and count locally across matching debt copies
      const nowIso = new Date().toISOString();
      const updatedTxs = (transactionsRef.current || transactions).map((t) =>
        !isSettlementTransaction(t) && isSameDebt(t, tx)
          ? {
              ...t,
              dueDateReminderSent: true,
              reminderCount: (t.reminderCount || 0) + 1,
              lastReminderSentAt: nowIso,
            }
          : t
      );
      transactionsRef.current = updatedTxs;
      setTransactions(updatedTxs);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
      syncCurrentLedger(contactsRef.current || contacts, updatedTxs);

      // DELIVER NOTIFICATION TO DEBTOR ONLY:
      // If the debtor has a local profile/account in this app, deliver the reminder into their inbox
      const debtorAccount = accounts.find(
        (a) => cleanUsername(a.name) === debtorUsername || cleanUsername(a.username) === debtorUsername
      );
      if (debtorAccount && debtorAccount.id !== activeAccount.id) {
        notificationService.addNotification({
          type: 'DEBT_REMINDER_RECEIVED',
          title: isArabic ? '🔔 تذكير بموعد سداد الدين' : '🔔 Debt Payment Reminder',
          message: unifiedReminderMessage,
          transactionId: tx.id,
          meta: {
            contactName: `@${myUsername || 'الدائن'}`,
            counterUsername: myUsername || 'الدائن',
            amount: effectiveAmt,
            currency: activeCurrency,
            reason: unifiedReminderMessage,
          },
        }, debtorAccount.id);
      }

      showToast(
        serverSuccessMessage ||
        (isArabic
          ? `✓ تم إرسال تذكير بالسداد إلى @${debtorUsername} بنجاح 🔔`
          : `✓ Payment reminder sent to @${debtorUsername} successfully 🔔`)
      );
    } finally {
      removeInFlightTxAliases(remAliases);
      removeInFlightTxAction(remAliases);
      setInFlightReminderTxId(null);
    }
  };

  // Point 10: Creditor Waiver & Reduction (Regular Debts Owed to User & Dated Deferred Income)
  const handleConfirmDebtReduction = async (
    tx: Transaction,
    action: 'FULL_WAIVER' | 'PARTIAL_REDUCTION',
    reductionAmount?: number,
    reason?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!requireOnlineNetworkForAction()) return { ok: false, error: getOfflineActionErrorText() };
    if (isTransactionImmutableHistoryRecord(tx)) {
      const err = isArabic ? '⛔ هذا السجل مقفل ولا يمكن تعديله أو التنازل عنه' : '⛔ This locked record cannot be modified or waived';
      showToast(err);
      return { ok: false, error: err };
    }
    if (isWaiverLimitReachedInLast24Hours(tx)) {
      const limErr = getUnifiedLimitReachedMessage(isArabic);
      showToast(limErr);
      return { ok: false, error: limErr };
    }
    const isOnline = activeAccount.mode === 'ONLINE';
    const activeCurrency = tx.originalCurrency || settings.currency || 'USD';
    const rawOrig = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
    const waiveAmt = action === 'FULL_WAIVER' ? rawOrig : (reductionAmount || 0);

    if (action === 'PARTIAL_REDUCTION') {
      const minCurrUnit = isZeroDecimalCurrency(activeCurrency) ? 1 : 0.05;
      const waiveUSD = convertForTransaction(tx, waiveAmt, activeCurrency, 'USD');
      if (waiveAmt < minCurrUnit || waiveUSD <= 0.05) {
        const err = isArabic
          ? `⛔ يجب أن يكون مبلغ التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو اختر التنازل الكامل لتصفير المعاملة`
          : `⛔ Reduction amount must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or choose Full Waiver to zero out the transaction`;
        showToast(err);
        return { ok: false, error: err };
      }
      const potentialRem = Math.max(0, roundCurrencyAmount(rawOrig - waiveAmt, activeCurrency));
      const potentialRemUSD = convertForTransaction(tx, potentialRem, activeCurrency, 'USD');
      if (potentialRem > 0 && (potentialRem < minCurrUnit || potentialRemUSD <= 0.05)) {
        const err = isArabic
          ? `⛔ يجب أن يكون المبلغ المتبقي بعد التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو اختر التنازل الكامل لتصفير المعاملة`
          : `⛔ Remaining amount after reduction must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or choose Full Waiver to zero out the transaction`;
        showToast(err);
        return { ok: false, error: err };
      }
    }

    const newRemaining = Math.max(0, roundCurrencyAmount(rawOrig - waiveAmt, activeCurrency));
    const isFull = action === 'FULL_WAIVER' || newRemaining <= 0;
    const deltaUSD = convertForTransaction(tx, waiveAmt, activeCurrency, 'USD');

    const myClean = cleanUsername(authUser?.username || activeAccount.name);
    const sClean = cleanUsername(tx.senderUsername);
    const tClean = cleanUsername(tx.targetUsername);
    const cClean = cleanUsername(tx.contactName);
    const counterparty = (sClean && sClean !== myClean)
      ? sClean
      : (tClean && tClean !== myClean)
      ? tClean
      : cClean;

    const waiverNotice = isFull
      ? (isArabic ? `[إبراء ذمة وتنازل كامل من الدائن${reason ? `: ${reason}` : ''}]` : `[Full Waiver by Creditor${reason ? `: ${reason}` : ''}]`)
      : (isArabic ? `[تخفيض بقيمة ${waiveAmt} ${activeCurrency} من الدائن${reason ? `: ${reason}` : ''}]` : `[Reduction of ${waiveAmt} ${activeCurrency} by Creditor${reason ? `: ${reason}` : ''}]`);

    // 1. Update the original debt / dated income transaction
    const currentReductionTxsSnap = transactionsRef.current || transactions;
    const currentReductionContactsSnap = contactsRef.current || contacts;
    const nowIso = new Date().toISOString();
    const waiverRepId = `rep_waiver_${Date.now()}_${generateSecureIdSuffix(6)}`;
    let updatedTxs = currentReductionTxsSnap.map((t) => {
      const isMatch = t.id === tx.id || (tx.originalTxId && (t.id === tx.originalTxId || t.originalTxId === tx.originalTxId));
      if (isMatch) {
        const history = Array.isArray(t.repaymentHistory) ? [...t.repaymentHistory] : [];
        if (waiveAmt > 0) {
          history.push({
            repaymentId: waiverRepId,
            payerUsername: myClean || activeAccount.name,
            amount: waiveAmt,
            paidAmount: waiveAmt,
            paymentCurrency: activeCurrency,
            debtCurrency: activeCurrency,
            date: nowIso,
            isWaiver: true,
            note: isFull
              ? (isArabic ? 'تنازل وإبراء ذمة كامل من الدائن' : 'Full waiver by creditor')
              : (isArabic ? `تخفيض من الدائن بقيمة ${waiveAmt} ${activeCurrency}` : `Reduction of ${waiveAmt} ${activeCurrency} by creditor`),
          });
        }
        const isDirectLocal = isDirectOnlyTransaction(tx);
        return {
          ...t,
          remainingAmount: newRemaining,
          settled: isFull,
          settledAt: isFull ? (t.settledAt || nowIso) : t.settledAt,
          repaymentHistory: history,
          note: (t.note ? t.note + ' • ' : '') + waiverNotice,
          isImmutable: isDirectLocal ? isFull : true,
          updatedAt: nowIso,
        };
      }
      return t;
    });

    // 2. Add balancing waiver entry only for regular debts (not dated request cashflows)
    let waiverTxRecord: Transaction | undefined;
    if (!tx.isRequestCashflow) {
      const isDirectLocal = isDirectOnlyTransaction(tx);
      waiverTxRecord = {
        id: generateRandomTransactionId('tx-waiver', currentReductionTxsSnap.map((t) => t.id)),
        parentDebtId: tx.id,
        subType: 'SETTLEMENT',
        debtTransactionId: tx.id,
        contactId: tx.contactId,
        contactName: tx.contactName,
        signedAmount: deltaUSD,
        originalAmount: waiveAmt,
        originalCurrency: activeCurrency,
        remainingAmount: 0,
        category: 'Loan & Repayment',
        note: waiverNotice,
        date: nowIso,
        settled: true,
        flowType: 'THEY_GAVE_YOU',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        confirmedBy: activeAccount.name,
        ...(isDirectLocal
          ? { isDirectDebt: true }
          : {
              targetUsername: counterparty || tx.contactName.replace(/^@/, ''),
              senderUsername: authUser?.username,
            }),
        isImmutable: true,
        updatedAt: nowIso,
      };
      updatedTxs = [waiverTxRecord, ...updatedTxs];
    }

    const waiverAliases = new Set<string>([
      ...buildEditTxAliases(tx),
      ...(waiverTxRecord ? buildEditTxAliases(waiverTxRecord) : []),
    ]);
    if (Array.from(waiverAliases).some((a) => inFlightVerifyTxIdsRef.current.has(a))) {
      return { ok: false };
    }

    const updatedContacts = recalculateContactBalances(currentReductionContactsSnap, updatedTxs);
    contactsRef.current = updatedContacts;
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    transactionsRef.current = updatedTxs;
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    const deliverWaiverSuccessSideEffects = () => {
      // Deliver notification ONLY to debtor / counterparty (never self, never direct-only)
      if (!isDirectOnlyTransaction(tx) && counterparty && counterparty !== myClean) {
        const counterAccount = accounts.find(
          (a) => cleanUsername(a.username) === counterparty || cleanUsername(a.name) === counterparty || a.id.toLowerCase() === counterparty
        );
        if (counterAccount && counterAccount.id !== activeAccount.id) {
          const actorHandle = myClean || authUser?.username || activeAccount.name;
          notificationService.addNotification({
            id: `red_${tx.id}_${Date.now()}`,
            type: 'DEBT_REDUCED',
            title: isArabic ? 'تم تخفيض مبلغ المعاملة' : 'Transaction Amount Reduced',
            message: isArabic
              ? `قام @${actorHandle} بتخفيض مبلغ المعاملة من ${rawOrig} ${activeCurrency} الى ${newRemaining} ${activeCurrency}`
              : `@${actorHandle} reduced the transaction amount from ${rawOrig} ${activeCurrency} to ${newRemaining} ${activeCurrency}`,
            transactionId: tx.id,
            meta: {
              previousAmount: rawOrig,
              amount: newRemaining,
              currency: activeCurrency,
              contactName: `@${actorHandle}`,
              counterUsername: actorHandle,
              isWaiverReduction: true,
            },
          }, counterAccount.id);
        }
      }

      showToast(
        isFull
          ? (isArabic ? '✓ تم التنازل الكامل وتصفير المعاملة وتحديث السجلات فوراً' : '✓ Full waiver applied, transaction zeroed out, and records updated immediately')
          : (isArabic ? `✓ تم تخفيض المبلغ بمقدار ${waiveAmt} ${activeCurrency} بنجاح` : `✓ Amount reduced by ${waiveAmt} ${activeCurrency} successfully`)
      );
    };

    if (isOnline && authUser && !isDirectOnlyTransaction(tx)) {
      const waiverMutEpoch = activeAccountEpochRef.current;
      const prevWaiverTxsById = capturePreEditTxsMap(currentReductionTxsSnap, waiverAliases);
      const removeWaiverIds = waiverTxRecord ? new Set<string>(expandClientTxAliases(waiverTxRecord.id)) : undefined;
      let waiverOk = false;
      let waiverErr: string | undefined;
      const rollbackWaiver = (errMsg?: string) => {
        if (waiverMutEpoch !== activeAccountEpochRef.current) return;
        waiverErr = formatServerOrOfflineError(
          errMsg,
          '⚠️ تعذر تأكيد التنازل في السيرفر، تم التراجع عن التحديث المحلي',
          '⚠️ Server rejected debt waiver; local changes reverted'
        );
        executeSurgicalSettlementRollback({
          txAliases: waiverAliases,
          prevTxsById: prevWaiverTxsById,
          removeTxIds: removeWaiverIds,
          walletCashDeltaApplied: 0,
          errMsg: waiverErr,
          fallbackErrMsg: waiverErr,
        });
      };
      addInFlightTxAliases(waiverAliases);
      try {
        const outcome = await runTrackedMutation(() =>
          enqueueAccountTxMutation(waiverAliases, () => {
            if (waiverMutEpoch !== activeAccountEpochRef.current) {
              return Promise.resolve({ kind: 'COMMIT' as const, data: null });
            }
            return executeOptimisticMutationWithRollback({
              mutate: () =>
                apiService.partialRepayDebt({
                  debtTransactionId: tx.id,
                  payerUsername: authUser.username,
                  recipientUsername: counterparty || tx.contactName.replace(/^@/, ''),
                  paymentAmount: waiveAmt,
                  currency: activeCurrency,
                  note: waiverNotice,
                  isCreditorWaiver: true,
                  actorUsername: myClean || authUser.username,
                  counterpartyUsername: counterparty,
                  clientRepaymentId: waiverRepId,
                  ...(waiverTxRecord ? { waiverTransaction: waiverTxRecord } : {}),
                }),
              onForceLogout: (err) => {
                waiverErr = err;
                forcedLogoutHandlerRef.current(err);
              },
              onRollback: (err) => rollbackWaiver(err),
              onCommit: () => {
                if (waiverMutEpoch !== activeAccountEpochRef.current) return;
                waiverOk = true;
                syncCurrentLedger(
                  contactsRef.current || updatedContacts,
                  transactionsRef.current || updatedTxs
                );
                broadcastRealtimeSync();
                deliverWaiverSuccessSideEffects();
              },
            });
          })
        );
        if (outcome?.kind !== 'COMMIT') {
          waiverOk = false;
        }
      } catch (err: any) {
        waiverOk = false;
        if (!waiverErr) {
          waiverErr = formatServerOrOfflineError(
            err,
            '⚠️ تعذر تأكيد التنازل في السيرفر، تم التراجع عن التحديث المحلي',
            '⚠️ Server rejected debt waiver; local changes reverted'
          );
        }
      } finally {
        removeInFlightTxAliases(waiverAliases);
      }
      return waiverOk ? { ok: true } : { ok: false, error: waiverErr };
    } else {
      syncCurrentLedger(updatedContacts, updatedTxs);
      deliverWaiverSuccessSideEffects();
      return { ok: true };
    }
  };

  const handleUpdateAccount = (
    id: string,
    updates: Partial<UserAccount>,
    options?: { skipServerProfileSync?: boolean }
  ) => {
    const currentAuthForOffline = authUserRef.current || authUser;
    const hasProfileUpdatesCheck =
      updates.name !== undefined ||
      updates.phone !== undefined ||
      updates.age !== undefined ||
      updates.avatarColor !== undefined ||
      updates.avatarImage !== undefined ||
      updates.username !== undefined;
    if (
      hasProfileUpdatesCheck &&
      !options?.skipServerProfileSync &&
      currentAuthForOffline &&
      currentAuthForOffline.id === id &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    ) {
      showToast(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    const prevActiveId = activeAccountIdRef.current;
    const isAlreadyActiveAccount = prevActiveId === id;
    const existingAccounts = storageService.getAccounts();
    const target = existingAccounts.find((a) => a.id === id);

    // Server is 100% authoritative for email/username uniqueness (never block post-server updates via stale localStorage).
    // If the server-approved email was previously cached on another local account entry, detach the stale cached copy.
    if (updates.email) {
      const cleanE = updates.email.trim().toLowerCase();
      for (const staleAcc of existingAccounts) {
        if (staleAcc && staleAcc.id !== id && staleAcc.email && areEmailsEqual(staleAcc.email, cleanE)) {
          storageService.updateAccount(staleAcc.id, { email: '' });
          apiService.fetchServerUser(staleAcc.id, staleAcc.username).then((fresh) => {
            if (fresh?.email && !areEmailsEqual(fresh.email, cleanE)) {
              storageService.updateAccount(staleAcc.id, {
                email: fresh.email,
                emailVerified: Boolean(fresh.emailVerified),
              });
              setAccounts(storageService.getAccounts());
            }
          }).catch(() => {});
        }
      }
    }

    const priorEmail =
      activeAccount?.id === id && activeAccount?.email && updates.email && !areEmailsEqual(activeAccount.email, updates.email)
        ? activeAccount.email
        : target?.email;

    const isEmailChanged = Boolean(
      updates.email &&
      ((priorEmail && !areEmailsEqual(updates.email, priorEmail)) || (!priorEmail && updates.email))
    );
    let finalUpdates = { ...updates };

    if (isEmailChanged) {
      if (priorEmail && updates.email) {
        freeEmailFromLocalRegistries(priorEmail, updates.email, id, target?.username || activeAccount?.username);
      }
      if (target?.email && updates.email && !areEmailsEqual(target.email, updates.email)) {
        freeEmailFromLocalRegistries(target.email, updates.email, id, target?.username || activeAccount?.username);
      }
      finalUpdates.emailVerified = updates.emailVerified ? true : false;
    }

    finalUpdates.mode = 'ONLINE';
    if (updates.emailVerified !== undefined) {
      finalUpdates.emailVerified = Boolean(updates.emailVerified);
    }

    mutationCooldownUntilRef.current = Date.now() + 3000;
    const updated = storageService.updateAccount(id, finalUpdates);
    activeAccountRef.current = updated;
    activeAccountIdRef.current = updated.id;
    setActiveAccount(updated);
    const updatedAccountsList = storageService.getAccounts();
    setAccounts(updatedAccountsList);

    const currentAuth = authUserRef.current || authUser;
    if (currentAuth && currentAuth.id === id) {
      const updatedAuth: AuthUser = {
        ...currentAuth,
        name: updated.name,
        username: updated.username || currentAuth.username,
        email: updated.email || currentAuth.email,
        phone: updated.phone ?? currentAuth.phone,
        age: updated.age ?? currentAuth.age,
        avatarColor: updated.avatarColor || currentAuth.avatarColor,
        avatarImage: updated.avatarImage !== undefined ? updated.avatarImage : currentAuth.avatarImage,
        emailVerified: Boolean(updated.emailVerified),
      };
      authUserRef.current = updatedAuth;
      setAuthUser(updatedAuth);
      const existingSession = apiService.getCurrentSession();
      if (existingSession?.user) {
        apiService.saveSession(updatedAuth, existingSession.token || '');
      }
      saveRegisteredUser(updatedAuth);

      const hasProfileFieldUpdates =
        updates.name !== undefined ||
        updates.phone !== undefined ||
        updates.age !== undefined ||
        updates.avatarColor !== undefined ||
        updates.avatarImage !== undefined ||
        updates.username !== undefined;

      if (hasProfileFieldUpdates && !options?.skipServerProfileSync) {
        runTrackedMutation(async () => {
          await apiService.updateProfile({
            userId: currentAuth.id,
            name: updatedAuth.name,
            username: updatedAuth.username,
            phone: updatedAuth.phone,
            age: updatedAuth.age,
            avatarColor: updatedAuth.avatarColor,
            avatarImage: updatedAuth.avatarImage,
          });
        }, 2500).catch(() => {});
      }
    }

    syncUserAccounts(updatedAccountsList, id);
    if (!isAlreadyActiveAccount) {
      flushPendingBackupsNow();
      loadAccountLedger(updated);
    }

    showToast(
      isArabic
        ? 'تم تحديث البيانات بنجاح ✓'
        : 'Profile updated successfully ✓'
    );
  };

  const handleSwitchAccount = async (id: string) => {
    let target = storageService.getAccounts().find((a) => a.id === id);
    if (!target) return;

    activeAccountEpochRef.current += 1;
    await apiService.switchActiveSession(id, lang);

    const hasEmail = Boolean(target.email && target.email.trim());
    const matchedUser = findLocalRegisteredUser(target.id) || (target.username ? findLocalRegisteredUser(target.username) : null) || (target.email ? findLocalRegisteredUser(target.email) : null);
    const isTargetVerified = hasEmail && Boolean(
      target.id === authUser?.id
        ? authUser?.emailVerified
        : (target.emailVerified || matchedUser?.user?.emailVerified)
    );

    const switched = storageService.setActiveAccount(id) || target;
    const finalSwitched = { ...switched, mode: 'ONLINE' as AppSyncMode };
    storageService.updateAccount(finalSwitched.id, { mode: 'ONLINE' });

    const newAuth: AuthUser = {
      id: finalSwitched.id,
      username: finalSwitched.username || matchedUser?.user?.username || finalSwitched.name,
      email: finalSwitched.email || matchedUser?.user?.email || '',
      name: finalSwitched.name,
      phone: finalSwitched.phone || matchedUser?.user?.phone,
      age: finalSwitched.age ?? matchedUser?.user?.age,
      avatarColor: finalSwitched.avatarColor,
      avatarImage: finalSwitched.avatarImage !== undefined ? finalSwitched.avatarImage : matchedUser?.user?.avatarImage,
      createdAt: finalSwitched.createdAt,
      emailVerified: isTargetVerified,
    };
    // Set authUserRef so loadAccountLedger resolves the new userId, but leave activeAccountIdRef intact
    // until loadAccountLedger saves the outgoing account's ledger state first.
    authUserRef.current = newAuth;
    deletedAccountIdsRef.current.delete(finalSwitched.id);
    const existingSwitchSession = apiService.getCurrentSession();
    if (existingSwitchSession?.user) {
      apiService.saveSession(newAuth);
    }
    setAuthUser(newAuth);
    setActiveAccount(finalSwitched);
    setAccounts(storageService.getAccounts());
    loadAccountLedger(finalSwitched);

    // Reconcile switched account's authoritative email & verification status directly from the Server
    apiService.fetchServerUser(finalSwitched.id, finalSwitched.username).then((serverUser) => {
      if (!serverUser) return;
      const srvVerified = Boolean(serverUser.emailVerified && serverUser.email?.trim());
      const reconciledAcc = storageService.updateAccount(finalSwitched.id, {
        email: serverUser.email,
        username: serverUser.username || finalSwitched.username,
        emailVerified: srvVerified,
        mode: 'ONLINE',
      });
      setActiveAccount((curr) => (curr.id === finalSwitched.id ? reconciledAcc : curr));
      setAccounts(storageService.getAccounts());
      setAuthUser((curr) => {
        if (!curr || curr.id !== finalSwitched.id) return curr;
        const syncedAuth: AuthUser = {
          ...curr,
          email: serverUser.email,
          username: serverUser.username || curr.username,
          emailVerified: srvVerified,
        };
        authUserRef.current = syncedAuth;
        const curSess = apiService.getCurrentSession();
        if (curSess?.user) {
          apiService.saveSession(syncedAuth, curSess.token || '');
        }
        saveRegisteredUser(syncedAuth);
        return syncedAuth;
      });
    }).catch(() => {});

    setNotifications(notificationService.getNotifications(finalSwitched.id));
    setAccountSecuritySection('PROFILE');

    showToast(
      isArabic
        ? `تم التبديل إلى: ${finalSwitched.name}`
        : `Switched to: ${finalSwitched.name}`
    );
  };

  const handleUnfriendPeer = async (
    contact: Contact
  ): Promise<{ success: boolean; error?: string; blockers?: any }> => {
    if (!authUser?.username) {
      const msg = isArabic ? 'يرجى تسجيل الدخول لإلغاء الصداقة' : 'Please sign in to unfriend';
      showToast(msg);
      return { success: false, error: msg };
    }
    const friendUsername = cleanUsername(contact.username || contact.name);
    if (!friendUsername) {
      const msg = isArabic ? 'معرف الصديق غير صالح' : 'Invalid friend handle';
      return { success: false, error: msg };
    }

    const res = await runTrackedMutation(
      apiService.unfriendPeer({
        userId: authUser.id,
        username: authUser.username,
        friendUsername,
        friendUserId: contact.userId,
        lang,
      })
    );

    if (res && (res.accountDeleted || res.sessionRevoked)) {
      forcedLogoutHandlerRef.current(res.error);
      return { success: false, error: res.error };
    }

    if (!res || !res.success) {
      const errMsg = translateServerMessage(
        res?.error || (isArabic ? 'تعذر إلغاء الصداقة قبل تصفية الرصيد بالكامل (0.00)' : 'Could not unfriend before settling the balance in full (0.00)'),
        lang
      );
      showToast(errMsg);
      return { success: false, error: errMsg, blockers: res?.blockers };
    }

    const cleanPeer = cleanUsername(res.unfriendedUsername || friendUsername);
    const peerUid = String(contact.userId || '').trim().toLowerCase();
    const myClean = cleanUsername(authUser.username);
    const myUid = String(authUser.id || activeAccount.id || '').trim().toLowerCase();

    const nextUnfriended = Array.from(new Set([...(unfriendedPeersRef.current || []), cleanPeer]));
    unfriendedPeersRef.current = nextUnfriended;
    setUnfriendedPeers(nextUnfriended);

    setAcceptedFriends((prev) => {
      const next = prev.filter((f) => cleanUsername(f) !== cleanPeer);
      storageService.saveFriends(activeAccount.id || authUser.id, next);
      return next;
    });

    storageService.untrackArchivedContactKey(contact.id, activeAccount.id);
    if (peerUid) storageService.untrackArchivedContactKey(`friend-uid:${peerUid}`, activeAccount.id);
    if (cleanPeer) storageService.untrackArchivedContactKey(`friend-user:${cleanPeer}`, activeAccount.id);

    const nextContacts = (contactsRef.current || []).filter((c) => {
      if (!isFriendContact(c) || isLocalContact(c) || c.isOnlineLocal) return true;
      const cUid = String(c.userId || '').trim().toLowerCase();
      if (peerUid && cUid) return c.id !== contact.id && cUid !== peerUid;
      const cPeer = cleanUsername(c.username || c.name);
      return c.id !== contact.id && cPeer !== cleanPeer;
    });

    const nowIso = new Date().toISOString();
    const nextTxs = (transactionsRef.current || []).map((t) => {
      if (!t || t.isDeletedPeerSnapshot) return t;
      const fUid = String(t.formerFriendPeerUserId || '').trim().toLowerCase();
      if (fUid && peerUid && fUid !== peerUid) return t;
      const sUid = String(t.senderUserId || '').trim().toLowerCase();
      const tUid = String(t.targetUserId || '').trim().toLowerCase();
      if (
        peerUid &&
        ((sUid && sUid !== myUid && sUid !== peerUid) || (tUid && tUid !== myUid && tUid !== peerUid))
      ) {
        return t;
      }
      const sU = cleanUsername(t.senderUsername);
      const tU = cleanUsername(t.targetUsername);
      const cN = cleanUsername(t.contactName);
      const matchesByContact =
        !t.isDirectCashflow &&
        !t.isDirectDebt &&
        !String(t.contactId || '').toLowerCase().startsWith('c-online-local-') &&
        (
          t.contactId === contact.id ||
          (peerUid && (sUid === peerUid || tUid === peerUid || fUid === peerUid)) ||
          isTransactionAssociatedWithContact(t, contact, myClean, myUid) ||
          sU === cleanPeer ||
          tU === cleanPeer ||
          cN === cleanPeer
        );
      if (!matchesByContact) return t;
      const sUidLow = String(t.senderUserId || '').trim().toLowerCase();
      const tUidLow = String(t.targetUserId || '').trim().toLowerCase();
      const nonSelfUid =
        (sUidLow && sUidLow !== myUid ? t.senderUserId : undefined) ||
        (tUidLow && tUidLow !== myUid ? t.targetUserId : undefined);
      const updated: Transaction = {
        ...t,
        contactId: undefined,
        isArchived: true,
        archivedAt: t.archivedAt || nowIso,
        isFormerFriendTx: true,
        formerFriendUsername: cleanPeer,
        formerFriendPeerUserId: t.formerFriendPeerUserId || contact.userId || nonSelfUid,
        isImmutable: true,
        updatedAt: nowIso,
      };
      delete updated.pendingExtension;
      delete updated.pendingAmountModification;
      delete updated.pendingSettlement;
      return updated;
    });

    setContacts(nextContacts);
    contactsRef.current = nextContacts;
    storageService.saveContacts(nextContacts, activeAccount.id, activeAccount.mode);

    setTransactions(nextTxs);
    transactionsRef.current = nextTxs;
    storageService.saveTransactions(nextTxs, activeAccount.id, activeAccount.mode);

    broadcastRealtimeSync();
    showToast(
      translateServerMessage(res.message, lang) ||
        (isArabic
          ? 'تم إلغاء الصداقة من الطرفين مع حفظ المعاملات الموثقة في السجل بوسم (صديق سابق)'
          : 'Mutual unfriend completed while keeping verified transactions in the log tagged as (Former Friend)')
    );
    return { success: true };
  };

  const handleDeleteAccount = async (
    id: string,
    credentials?: { password?: string; otp?: string; totpCode?: string }
  ): Promise<{ success: boolean; error?: string; otpLocked?: boolean; otpExpired?: boolean; requires2FA?: boolean }> => {
    const isCurrentActiveAccount = id === 'acc_current' || id === 'acc_main' || activeAccount?.id === id;
    const targetToDelete = accounts.find((a) => a.id === id) || (isCurrentActiveAccount ? activeAccount : undefined);
    const targetEmail = targetToDelete?.email || (authUser && (authUser.id === id || isCurrentActiveAccount) ? authUser.email : '');
    const targetUsername = targetToDelete?.username || (authUser && (authUser.id === id || isCurrentActiveAccount) ? authUser.username : '');
    const serverUserId =
      authUser && (authUser.id === id || isCurrentActiveAccount || id === 'acc_current' || id === 'acc_main')
        ? authUser.id
        : (targetToDelete?.id && targetToDelete.id !== 'acc_current' && targetToDelete.id !== 'acc_main'
            ? targetToDelete.id
            : id);
    const cleanDeleteOtp = credentials?.otp !== undefined ? normalizeOtpDigits(credentials.otp, 6) : undefined;
    const cleanDeleteTotp = credentials?.totpCode !== undefined ? normalizeOtpDigits(credentials.totpCode, 6) : undefined;

    deletingAccountIdsRef.current.add(id);
    if (serverUserId) deletingAccountIdsRef.current.add(serverUserId);
    try {
    // Call server first and confirm deletion before wiping local state (when deleting a server-backed account)
    if (targetEmail || targetUsername || (serverUserId && serverUserId !== 'acc_current' && serverUserId !== 'acc_main')) {
      const delRes = await apiService.deleteAccountSecurely({
        userId: serverUserId,
        email: targetEmail,
        username: targetUsername,
        password: credentials?.password,
        otp: cleanDeleteOtp,
        totpCode: cleanDeleteTotp,
        secureDelete: true,
        lang,
      });
      if (!delRes || !delRes.success) {
        const errMsg = translateServerMessage(
          delRes?.error || (isArabic ? 'تعذر حذف الحساب من الخادم، يرجى المحاولة لاحقاً' : 'Could not delete account from server, please try again later'),
          lang
        );
        showToast(errMsg);
        return {
          success: false,
          error: errMsg,
          otpLocked: Boolean(delRes?.otpLocked),
          otpExpired: Boolean(delRes?.otpExpired),
          requires2FA: Boolean(delRes?.requires2FA),
        };
      }
    }

    deletedAccountIdsRef.current.add(id);
    if (serverUserId) deletedAccountIdsRef.current.add(serverUserId);
    apiService.forgetInMemorySession(serverUserId || id);
    cancelPendingBackupsForAccount(serverUserId, id);

    if (targetEmail) {
      freeEmailFromLocalRegistries(targetEmail, undefined, serverUserId);
      removeLocalCredential(targetEmail);
    }
    if (targetUsername) {
      removeLocalCredential(targetUsername);
    }

    notificationService.clearAccountNotifications(id);
    storageService.clearOfflineDirectOutbox(id);
    storageService.clearOfflineDirectQuarantine(id);
    if (serverUserId && serverUserId !== id) {
      notificationService.clearAccountNotifications(serverUserId);
      storageService.clearOfflineDirectOutbox(serverUserId);
      storageService.clearOfflineDirectQuarantine(serverUserId);
      storageService.purgeOnlineVault(serverUserId);
    }
    if (authUser?.id && authUser.id !== id && authUser.id !== serverUserId) {
      notificationService.clearAccountNotifications(authUser.id);
    }
    if (targetUsername) {
      notificationService.clearAccountNotifications(targetUsername);
      const cleanU = cleanUsername(targetUsername);
      if (cleanU && cleanU !== targetUsername) {
        notificationService.clearAccountNotifications(cleanU);
      }
    }
    if (authUser?.username) {
      notificationService.clearAccountNotifications(authUser.username);
    }
    refreshOfflineDirectOutboxCount();
    storageService.purgeOnlineVault(id);
    const deletedWasActive = Boolean(
      activeAccount?.id === id || (authUser && (authUser.id === id || authUser.id === serverUserId))
    );
    // Also clean any duplicate local entries sharing the same deleted user identity without disturbing active-order detection
    const cleanTargetUser = cleanUsername(targetUsername || '');
    for (const acc of storageService.getAccounts()) {
      if (!acc || acc.id === id) continue;
      const accUserClean = cleanUsername(acc.username || '');
      const sameUser = Boolean(cleanTargetUser && accUserClean === cleanTargetUser);
      const sameEmail = Boolean(targetEmail && acc.email && areEmailsEqual(acc.email, targetEmail));
      if (sameUser || sameEmail) {
        deletedAccountIdsRef.current.add(acc.id);
        apiService.forgetInMemorySession(acc.id);
        cancelPendingBackupsForAccount(acc.id, acc.id);
        notificationService.clearAccountNotifications(acc.id);
        storageService.clearOfflineDirectOutbox(acc.id);
        storageService.clearOfflineDirectQuarantine(acc.id);
        storageService.purgeOnlineVault(acc.id);
        storageService.deleteAccount(acc.id);
      }
    }
    if (deletedWasActive && storageService.getAccounts().some((a) => a && a.id === id)) {
      storageService.setActiveAccount(id);
    }
    const nextActive = storageService.deleteAccount(id);
    const updatedAccountsList = storageService.getAccounts().filter(
      (a) => a && a.id !== 'acc_current' && a.id !== 'acc_main' && (Boolean(a.username) || Boolean(a.email))
    );
    setAccounts(updatedAccountsList);

    if (deletedWasActive) {
      activeAccountEpochRef.current += 1;
      activeAccountRef.current = nextActive;
      setActiveAccount(nextActive);
      const nextSameUser =
        Boolean(cleanTargetUser && nextActive?.username && cleanUsername(nextActive.username) === cleanTargetUser) ||
        Boolean(targetEmail && nextActive?.email && areEmailsEqual(nextActive.email, targetEmail));
      if (
        !nextSameUser &&
        nextActive &&
        nextActive.id !== id &&
        (nextActive.username || nextActive.email) &&
        nextActive.id !== 'acc_current' &&
        nextActive.id !== 'acc_main'
      ) {
        const switchedSessionOk = await apiService.switchActiveSession(nextActive.id, lang);
        const nextAuth: AuthUser = {
          id: nextActive.id,
          username: nextActive.username || nextActive.name,
          email: nextActive.email || '',
          name: nextActive.name,
          phone: nextActive.phone || '',
          age: nextActive.age,
          avatarColor: nextActive.avatarColor,
          avatarImage: nextActive.avatarImage,
          createdAt: nextActive.createdAt,
          emailVerified: Boolean(nextActive.emailVerified),
        };
        deletedAccountIdsRef.current.delete(nextActive.id);
        authUserRef.current = nextAuth;
        const keepDelSession = apiService.getCurrentSession();
        if (switchedSessionOk || keepDelSession?.user) {
          apiService.saveSession(nextAuth);
        } else {
          apiService.clearSession();
        }
        setAuthUser(nextAuth);
        syncUserAccounts(updatedAccountsList, nextActive.id);
        loadAccountLedger(nextActive);
        setNotifications(notificationService.getNotifications(nextActive.id));
      } else {
        activeAccountEpochRef.current += 1;
        inFlightMutationsRef.current = 0;
        mutationCooldownUntilRef.current = 0;
        authUserRef.current = null;
        activeAccountIdRef.current = nextActive.id;
        deletedTxIdsRef.current = new Set();
        clearPendingUnloadBackup();
        setAuthUser(null);
        apiService.clearSession();
        notificationService.clearAccountNotifications('acc_current');
        notificationService.clearAccountNotifications('acc_main');
        notificationService.clearAccountNotifications('default');
        storageService.purgeOnlineVault('acc_current');
        storageService.purgeOnlineVault('acc_main');
        setContacts([]);
        contactsRef.current = [];
        setTransactions([]);
        transactionsRef.current = [];
        setAcceptedFriends([]);
        setUnfriendedPeers([]);
        unfriendedPeersRef.current = [];
        setFriendRequestsCount(0);
        setNotifications([]);
        currentWalletCashRef.current = 0;
        const nextDelCashSettings = { ...settingsRef.current, currentWalletCash: 0 };
        settingsRef.current = nextDelCashSettings;
        setSettings(nextDelCashSettings);
        try {
          localStorage.removeItem('fairshare_registered_users_registry_v2');
          localStorage.removeItem('fairshare_registered_users');
          localStorage.removeItem('fairshare_user_credentials_v1');
        } catch {}
      }
    } else {
      // Deleted a non-active account: stay logged into the current active account untouched!
      syncUserAccounts(updatedAccountsList, activeAccountRef.current?.id || activeAccount.id);
    }

    showToast(isArabic ? 'تم حذف الحساب نهائياً بنجاح' : 'Account permanently deleted successfully');
    return { success: true };
    } finally {
      deletingAccountIdsRef.current.delete(id);
      if (serverUserId) deletingAccountIdsRef.current.delete(serverUserId);
    }
  };

  const handleAuthSuccess = async (user: AuthUser, isNewRegistration: boolean = false) => {
    const authModalSeqAtStart = authModalOpenSeqRef.current;
    interactiveAuthSessionRef.current = true;
    activeAccountEpochRef.current += 1;
    deletedAccountIdsRef.current.delete(user.id);
    clearBackupCancellationForAccount(user.id, user.id);
    initialRestoreCompletedRef.current = false;
    authUserRef.current = user;
    setAuthUser(user);

    contactsRef.current = [];
    transactionsRef.current = [];
    setContacts([]);
    setTransactions([]);
    setNotifications([]);
    const preCleanU = cleanUsername(user.username || '');
    const preCleanEmail = (user.email || '').trim().toLowerCase();
    for (const acc of storageService.getAccounts()) {
      if (!acc || !acc.id || acc.id === user.id) continue;
      const aU = cleanUsername(acc.username || '');
      const aE = (acc.email || '').trim().toLowerCase();
      if ((preCleanU && aU && aU === preCleanU) || (preCleanEmail && aE && areEmailsEqual(aE, preCleanEmail))) {
        notificationService.clearAccountNotifications(acc.id);
        if (acc.username) notificationService.clearAccountNotifications(acc.username);
        storageService.purgeOnlineVault(acc.id);
        clearBackupCancellationForAccount(acc.id, acc.id);
      }
    }
    if (isNewRegistration) {
      notificationService.clearAccountNotifications(user.id);
      if (user.username) {
        notificationService.clearAccountNotifications(user.username);
        if (preCleanU && preCleanU !== user.username) {
          notificationService.clearAccountNotifications(preCleanU);
        }
      }
      notificationService.clearAccountNotifications('acc_current');
      notificationService.clearAccountNotifications('acc_main');
      notificationService.clearAccountNotifications('default');
    }
    const initialCash = typeof user.walletCash === 'number' ? user.walletCash : 0;
    const nextAuthInitSettings = { ...settingsRef.current, currentWalletCash: initialCash };
    settingsRef.current = nextAuthInitSettings;
    setSettings(nextAuthInitSettings);

    const isAuthVerified = Boolean(user.emailVerified && user.email?.trim());
    const targetAcc: UserAccount = {
      id: user.id,
      name: user.name || user.username,
      username: user.username,
      email: user.email,
      phone: user.phone || '',
      age: user.age,
      avatarColor: user.avatarColor || 'from-emerald-500 to-teal-600',
      avatarImage: user.avatarImage,
      createdAt: user.createdAt || new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
      emailVerified: isAuthVerified,
    };
    activeAccountRef.current = targetAcc;
    activeAccountIdRef.current = targetAcc.id;
    setActiveAccount(targetAcc);

    saveRegisteredUser(user);

    let restoredAccounts: UserAccount[] = [];
    try {
      const cloudAccounts = await apiService.getUserAccounts(user.id);
      if (cloudAccounts && cloudAccounts.length > 0) {
        restoredAccounts = cloudAccounts.filter(
          (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
        );
      }
    } catch {}

    const rawLocalAccounts = storageService.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );

    const targetCleanU = cleanUsername(targetAcc.username || '');
    const targetEmailClean = (targetAcc.email || '').trim().toLowerCase();
    const isReplacedStaleAccount = (a: UserAccount): boolean => {
      if (!a || !a.id || a.id === targetAcc.id) return false;
      const aCleanU = cleanUsername(a.username || '');
      const aEmail = (a.email || '').trim().toLowerCase();
      return Boolean(
        (targetCleanU && aCleanU && aCleanU === targetCleanU) ||
        (targetEmailClean && aEmail && areEmailsEqual(aEmail, targetEmailClean))
      );
    };

    for (const staleAcc of [...rawLocalAccounts, ...restoredAccounts]) {
      if (isReplacedStaleAccount(staleAcc)) {
        notificationService.clearAccountNotifications(staleAcc.id);
        if (staleAcc.username) {
          notificationService.clearAccountNotifications(staleAcc.username);
          const cleanStaleU = cleanUsername(staleAcc.username);
          if (cleanStaleU && cleanStaleU !== staleAcc.username) {
            notificationService.clearAccountNotifications(cleanStaleU);
          }
        }
        storageService.purgeOnlineVault(staleAcc.id);
        clearBackupCancellationForAccount(staleAcc.id, staleAcc.id);
      }
    }

    const existingLocalAccounts = rawLocalAccounts.filter((a) => !isReplacedStaleAccount(a));
    const filteredRestoredAccounts = restoredAccounts.filter((a) => !isReplacedStaleAccount(a));

    // Preserve original browser addition order so deletion transition ("immediately older account")
    // always tracks the chronological order accounts were added on this browser!
    const isExistingInLocal = existingLocalAccounts.some((a) => a.id === targetAcc.id);
    const orderedLocalAccounts = existingLocalAccounts.map((a) =>
      a.id === targetAcc.id ? { ...a, ...targetAcc, isCurrent: true } : { ...a, isCurrent: false }
    );
    const candidateAccounts: UserAccount[] = [
      ...orderedLocalAccounts,
      ...filteredRestoredAccounts
        .filter((a) => !existingLocalAccounts.some((l) => l.id === a.id))
        .map((a) => (a.id === targetAcc.id ? { ...a, ...targetAcc, isCurrent: true } : { ...a, isCurrent: false })),
      ...(isExistingInLocal ? [] : [targetAcc]),
    ];

    const seenIds = new Set<string>();
    const seenUsers = new Set<string>();
    const seenEmails = new Set<string>();
    const uniqueAccounts: UserAccount[] = [];

    for (const a of candidateAccounts) {
      if (!a || !a.id) continue;
      const isTarget = a.id === targetAcc.id;
      const isVerified = isTarget ? isAuthVerified : Boolean(a.emailVerified && a.email?.trim());
      const cleanU = (a.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cleanE = (a.email || '').trim().toLowerCase();

      if (seenIds.has(a.id)) continue;
      if (cleanU && seenUsers.has(cleanU)) continue;
      if (cleanE && seenEmails.has(cleanE)) continue;

      seenIds.add(a.id);
      if (cleanU) seenUsers.add(cleanU);
      if (cleanE) seenEmails.add(cleanE);
      uniqueAccounts.push({
        ...a,
        mode: 'ONLINE' as AppSyncMode,
        emailVerified: isVerified,
      });
    }

    storageService.saveAccounts(uniqueAccounts);
    setAccounts(uniqueAccounts);
    storageService.setActiveAccount(targetAcc.id);
    activeAccountRef.current = targetAcc;
    activeAccountIdRef.current = targetAcc.id;
    deletedTxIdsRef.current = new Set(storageService.getDeletedTransactionKeys(targetAcc.id, targetAcc.mode));
    pendingCancelTxIdsRef.current.clear();
    setActiveAccount(targetAcc);
    setAccountSecuritySection('PROFILE');
    syncUserAccounts(uniqueAccounts, user.id);

    const localContacts = storageService.getContacts(targetAcc.id, targetAcc.mode);
    const localTxs = storageService.getTransactions(targetAcc.id, targetAcc.mode);
    const localCash = storageService.getWalletCash(targetAcc.id, targetAcc.mode);

    contactsRef.current = localContacts;
    transactionsRef.current = localTxs;
    setContacts(localContacts);
    setTransactions(localTxs);
    if (isNewRegistration) {
      const regSettings = storageService.getSettings(targetAcc.id, targetAcc.mode);
      const isRegArabic = (regSettings.language || settingsRef.current.language || 'ar') === 'ar';
      notificationService.addNotification({
        type: 'ACCOUNT_CREATED',
        ownerUserId: user.id,
        title: isRegArabic ? '✨ تم إنشاء حساب جديد' : '✨ New Account Created',
        message: isRegArabic
          ? `مرحباً بك! تم تسجيل حسابك الجديد "${user.name || user.username}" بنجاح في تطبيق FairShare.`
          : `Welcome! Your new account "${user.name || user.username}" was registered successfully in FairShare.`,
      }, user.id);
    }
    setNotifications(notificationService.getNotifications(targetAcc.id));
    if (isNewRegistration && targetAcc.mode === 'ONLINE') {
      storageService.saveWalletCash(0, targetAcc.id, 'ONLINE');
      currentWalletCashRef.current = 0;
      const nextRegCashSettings = { ...settingsRef.current, currentWalletCash: 0 };
      settingsRef.current = nextRegCashSettings;
      setSettings(nextRegCashSettings);
    } else if (typeof user.walletCash === 'number') {
      storageService.saveWalletCash(user.walletCash, targetAcc.id, targetAcc.mode);
      currentWalletCashRef.current = user.walletCash ?? 0;
      const nextUserCashSettings = { ...settingsRef.current, currentWalletCash: user.walletCash ?? 0 };
      settingsRef.current = nextUserCashSettings;
      setSettings(nextUserCashSettings);
    } else if (targetAcc.mode === 'ONLINE') {
      storageService.saveWalletCash(0, targetAcc.id, 'ONLINE');
      currentWalletCashRef.current = 0;
      const nextOnlineCashSettings = { ...settingsRef.current, currentWalletCash: 0 };
      settingsRef.current = nextOnlineCashSettings;
      setSettings(nextOnlineCashSettings);
    } else if (localCash > 0) {
      currentWalletCashRef.current = localCash;
      const nextLocalCashSettings = { ...settingsRef.current, currentWalletCash: localCash };
      settingsRef.current = nextLocalCashSettings;
      setSettings(nextLocalCashSettings);
    } else {
      currentWalletCashRef.current = 0;
      const nextZeroCashSettings = { ...settingsRef.current, currentWalletCash: 0 };
      settingsRef.current = nextZeroCashSettings;
      setSettings(nextZeroCashSettings);
    }

    const restored = await apiService.restoreLedger({
      userId: user.id,
      accountId: targetAcc.id,
      mode: targetAcc.mode,
    }).catch(() => ({ success: false } as SyncResponse));

    const hasRestoredData = !isNewRegistration && Boolean(
      restored.success &&
      restored.hasData &&
      ((restored.contacts && restored.contacts.length > 0) ||
       (restored.transactions && restored.transactions.length > 0) ||
       (typeof restored.walletCash === 'number' && restored.walletCash !== 0))
    );

    if (Array.isArray(restored.unfriendedPeers)) {
      const cleanUnfRestore = Array.from(new Set(restored.unfriendedPeers.map((u) => cleanUsername(u)).filter(Boolean)));
      unfriendedPeersRef.current = cleanUnfRestore;
      setUnfriendedPeers(cleanUnfRestore);
    }

    const pendingUnloadAuth =
      getPendingUnloadBackup(user.id, targetAcc.id) ||
      getPendingUnloadBackup(user.id, 'acc_current');
    const authHasPendingUnload = Boolean(pendingUnloadAuth);

    if (pendingUnloadAuth) {
      if (Array.isArray(pendingUnloadAuth.deletedTransactionIds)) {
        for (const did of pendingUnloadAuth.deletedTransactionIds) {
          if (did) {
            deletedTxIdsRef.current.add(did);
            storageService.trackDeletedTransactionKey(did, targetAcc.id, targetAcc.mode);
          }
        }
      }
      if (Array.isArray(pendingUnloadAuth.deletedContactIds)) {
        for (const dcid of pendingUnloadAuth.deletedContactIds) {
          if (dcid) {
            storageService.addDeletedContact(dcid, undefined, targetAcc.id, targetAcc.mode);
          }
        }
      }
    }

    if (restored.success && (restored.hasData || (restored.contacts && restored.contacts.length > 0) || (restored.transactions && restored.transactions.length > 0) || typeof restored.walletCash === 'number')) {
      if (Array.isArray(restored.deletedTransactionIds)) {
        for (const did of restored.deletedTransactionIds) {
          if (did) {
            deletedTxIdsRef.current.add(did);
            storageService.trackDeletedTransactionKey(did, targetAcc.id);
          }
        }
      }
      if (Array.isArray(restored.deletedContactIds)) {
        for (const dcid of restored.deletedContactIds) {
          if (dcid) {
            storageService.addDeletedContact(dcid, undefined, targetAcc.id, targetAcc.mode);
          }
        }
      }
      let authMergedContacts = contactsRef.current || localContacts;
      let authNeedsSync = authHasPendingUnload;
      const hasServerContactList = Boolean(restored.hasData) || (Array.isArray(restored.contacts) && restored.contacts.length > 0);
      if (hasServerContactList) {
        let localContactsForAuth = storageService.getContacts(targetAcc.id, targetAcc.mode);
        if (pendingUnloadAuth && Array.isArray(pendingUnloadAuth.contacts) && pendingUnloadAuth.contacts.length > 0) {
          localContactsForAuth = mergeServerAndLocalContacts({
            serverContacts: pendingUnloadAuth.contacts,
            localContacts: localContactsForAuth,
            deletedKeys: storageService.getDeletedContactKeys(targetAcc.id, targetAcc.mode),
            unfriendedPeers: unfriendedPeersRef.current || [],
            archivedKeys: storageService.getArchivedContactKeys(targetAcc.id),
            hasServerData: true,
          }).contacts;
        }
        const deletedKeysForAuth = Array.from(new Set([
          ...storageService.getDeletedContactKeys(targetAcc.id, targetAcc.mode),
          ...(Array.isArray(restored.deletedContactIds) ? restored.deletedContactIds : []),
        ]));
        const authContactMerge = mergeServerAndLocalContacts({
          serverContacts: Array.isArray(restored.contacts) ? restored.contacts : [],
          localContacts: localContactsForAuth,
          deletedKeys: deletedKeysForAuth,
          unfriendedPeers: Array.isArray(restored.unfriendedPeers) ? restored.unfriendedPeers : [],
          archivedKeys: storageService.getArchivedContactKeys(targetAcc.id),
          hasServerData: Boolean(restored.hasData),
        });
        for (const uk of authContactMerge.keysToUntrackFromArchive) {
          storageService.untrackArchivedContactKey(uk, targetAcc.id);
        }
        authMergedContacts = authContactMerge.contacts;
        if (authContactMerge.needsLedgerSync) authNeedsSync = true;
        setContacts(authMergedContacts);
        contactsRef.current = authMergedContacts;
        storageService.saveContacts(authMergedContacts, targetAcc.id, targetAcc.mode);
      }

      const serverAuthTxs = (Array.isArray(restored.transactions) ? restored.transactions : [])
        .filter(isTransactionOnline)
        .filter(
          (t) =>
            !deletedTxIdsRef.current.has(t.id) &&
            (!t.originalTxId || !deletedTxIdsRef.current.has(t.originalTxId)) &&
            !storageService.isTransactionDeleted(t.id, targetAcc.id, targetAcc.mode) &&
            (!t.originalTxId || !storageService.isTransactionDeleted(t.originalTxId, targetAcc.id, targetAcc.mode))
        );
      const combinedAuthTxs = [...serverAuthTxs];
      const authPendingAndLocalTxs = [
        ...localTxs,
        ...(pendingUnloadAuth && Array.isArray(pendingUnloadAuth.transactions) ? pendingUnloadAuth.transactions : []),
      ];
      let hasAuthUnsyncedLocalTxs = false;
      for (const lt of authPendingAndLocalTxs) {
        if (!lt || !lt.id) continue;
        const isDel =
          storageService.isTransactionDeleted(lt.id, targetAcc.id, targetAcc.mode) ||
          deletedTxIdsRef.current.has(lt.id) ||
          (lt.originalTxId && (storageService.isTransactionDeleted(lt.originalTxId, targetAcc.id, targetAcc.mode) || deletedTxIdsRef.current.has(lt.originalTxId)));
        if (!isDel && !combinedAuthTxs.some((t) => t.id === lt.id || (lt.originalTxId && t.originalTxId === lt.originalTxId))) {
          combinedAuthTxs.push(lt);
          hasAuthUnsyncedLocalTxs = true;
        }
      }
      if (hasAuthUnsyncedLocalTxs) authNeedsSync = true;
      if (combinedAuthTxs.length > 0) {
        const cleanRestoredTxs = deduplicateLedgerTransactions(combinedAuthTxs).filter(isTransactionOnline);
        setTransactions(cleanRestoredTxs);
        transactionsRef.current = cleanRestoredTxs;
        storageService.saveTransactions(cleanRestoredTxs, targetAcc.id, targetAcc.mode);
        const recalcAuthContacts = recalculateContactBalances(authMergedContacts, cleanRestoredTxs);
        authMergedContacts = recalcAuthContacts;
        setContacts(recalcAuthContacts);
        contactsRef.current = recalcAuthContacts;
        storageService.saveContacts(recalcAuthContacts, targetAcc.id, targetAcc.mode);
      }

      const authSettings = storageService.getSettings(targetAcc.id, targetAcc.mode);
      const resolvedAuthHasManualBase = Boolean(authSettings.hasManualBaseCash || restored.hasManualBaseCash || pendingUnloadAuth?.hasManualBaseCash);
      let resolvedAuthCash = (pendingUnloadAuth && typeof pendingUnloadAuth.walletCash === 'number')
        ? pendingUnloadAuth.walletCash
        : (currentWalletCashRef.current ?? 0);
      if (pendingUnloadAuth && typeof pendingUnloadAuth.walletCash === 'number') {
        storageService.saveWalletCash(resolvedAuthCash, targetAcc.id, targetAcc.mode);
        currentWalletCashRef.current = resolvedAuthCash;
        lastLocalWalletCashMutationRef.current = Date.now();
      } else if (!hasAuthUnsyncedLocalTxs && !authHasPendingUnload && typeof restored.walletCash === 'number' && (!isNewRegistration || restored.walletCash !== 0)) {
        if (!(resolvedAuthHasManualBase && restored.walletCash === 0 && resolvedAuthCash > 0)) {
          resolvedAuthCash = restored.walletCash;
          storageService.saveWalletCash(resolvedAuthCash, targetAcc.id, targetAcc.mode);
          currentWalletCashRef.current = resolvedAuthCash;
        }
      }

      const chosenCurrency = (restored.currency || user.preferredCurrency || settingsRef.current.currency || 'USD') as CurrencyCode;
      const chosenWalletCurrency = (restored.walletCurrency || user.walletCurrency || chosenCurrency) as CurrencyCode;
      const chosenSec = (restored.secondaryCurrency || user.secondaryCurrency || (chosenCurrency === 'USD' ? 'LBP' : 'USD')) as CurrencyCode;
      const nextAuthSettings: AppSettings = {
        ...authSettings,
        currency: chosenCurrency,
        walletCurrency: chosenWalletCurrency,
        secondaryCurrency: chosenSec,
        currentWalletCash: resolvedAuthCash,
        ...(resolvedAuthHasManualBase ? { hasManualBaseCash: true } : {}),
      };
      settingsRef.current = nextAuthSettings;
      setSettings(nextAuthSettings);
      storageService.saveSettings(nextAuthSettings, targetAcc.id, targetAcc.mode);

      initialRestoreCompletedRef.current = true;
      pendingPostRestoreSyncRef.current = false;
      if (authNeedsSync) {
        syncCurrentLedger(authMergedContacts, transactionsRef.current, resolvedAuthCash, nextAuthSettings);
        clearPendingUnloadBackup(user.id, 'acc_current');
      }
    } else {
      let nextElseContacts = contactsRef.current || localContacts;
      let nextElseTxs = transactionsRef.current || localTxs;
      let nextElseCash = currentWalletCashRef.current ?? localCash;
      const authSettings = storageService.getSettings(targetAcc.id, targetAcc.mode);
      let nextElseSettings: AppSettings = {
        ...settingsRef.current,
        ...authSettings,
        ...(user.preferredCurrency
          ? {
              currency: user.preferredCurrency as CurrencyCode,
              walletCurrency: (user.walletCurrency || user.preferredCurrency) as CurrencyCode,
            }
          : {}),
      };

      if (pendingUnloadAuth) {
        if (Array.isArray(pendingUnloadAuth.contacts) && pendingUnloadAuth.contacts.length > 0) {
          nextElseContacts = mergeServerAndLocalContacts({
            serverContacts: pendingUnloadAuth.contacts,
            localContacts: nextElseContacts,
            deletedKeys: storageService.getDeletedContactKeys(targetAcc.id, targetAcc.mode),
            unfriendedPeers: unfriendedPeersRef.current || [],
            archivedKeys: storageService.getArchivedContactKeys(targetAcc.id),
            hasServerData: true,
          }).contacts;
          contactsRef.current = nextElseContacts;
          setContacts(nextElseContacts);
          storageService.saveContacts(nextElseContacts, targetAcc.id, targetAcc.mode);
        }
        if (Array.isArray(pendingUnloadAuth.transactions) && pendingUnloadAuth.transactions.length > 0) {
          const txMap = new Map(nextElseTxs.map((t) => [t.id, t]));
          for (const pt of pendingUnloadAuth.transactions) {
            if (pt?.id) txMap.set(pt.id, { ...(txMap.get(pt.id) || {}), ...pt });
          }
          nextElseTxs = deduplicateLedgerTransactions(Array.from(txMap.values()));
          transactionsRef.current = nextElseTxs;
          setTransactions(nextElseTxs);
          storageService.saveTransactions(nextElseTxs, targetAcc.id, targetAcc.mode);
          nextElseContacts = recalculateContactBalances(nextElseContacts, nextElseTxs);
          contactsRef.current = nextElseContacts;
          setContacts(nextElseContacts);
          storageService.saveContacts(nextElseContacts, targetAcc.id, targetAcc.mode);
        }
        if (typeof pendingUnloadAuth.walletCash === 'number') {
          nextElseCash = pendingUnloadAuth.walletCash;
          currentWalletCashRef.current = nextElseCash;
          lastLocalWalletCashMutationRef.current = Date.now();
          storageService.saveWalletCash(nextElseCash, targetAcc.id, targetAcc.mode);
        }
        if (pendingUnloadAuth.hasManualBaseCash) {
          nextElseSettings = { ...nextElseSettings, hasManualBaseCash: true };
        }
      }

      nextElseSettings = { ...nextElseSettings, currentWalletCash: nextElseCash };
      settingsRef.current = nextElseSettings;
      setSettings(nextElseSettings);
      storageService.saveSettings(nextElseSettings, targetAcc.id, targetAcc.mode);

      initialRestoreCompletedRef.current = true;
      pendingPostRestoreSyncRef.current = false;
      if (authHasPendingUnload) {
        syncCurrentLedger(nextElseContacts, nextElseTxs, nextElseCash, nextElseSettings);
        clearPendingUnloadBackup(user.id, 'acc_current');
      }
    }

    const currentSettings = storageService.getSettings(targetAcc.id, targetAcc.mode);
    const effectiveLang = currentSettings.language || settingsRef.current.language || 'ar';
    const isActivelyArabic = effectiveLang === 'ar';

    if (isNewRegistration) {
      showToast(
        isActivelyArabic
          ? `أهلاً بك يا ${user.name || user.username}! تم إنشاء حسابك الجديد بنجاح ✓`
          : `Welcome ${user.name || user.username}! Your new account was created successfully ✓`
      );
    } else if (hasRestoredData) {
      showToast(
        isActivelyArabic
          ? `أهلاً بك مجدداً يا ${user.name || user.username}! تم استرجاع سجلاتك ورصيدك بنجاح ✓`
          : `Welcome back ${user.name || user.username}! Your records and balance were restored successfully ✓`
      );
      notificationService.addNotification({
        type: 'SECURITY_LOGIN_DETECTED',
        ownerUserId: user.id,
        title: isActivelyArabic ? '🔑 تسجيل دخول ناجح' : '🔑 Successful Login',
        message: isActivelyArabic
          ? `تم تسجيل الدخول بنجاح إلى حساب "${user.name || user.username}" في تطبيق FairShare.`
          : `Signed in successfully to account "${user.name || user.username}" in FairShare.`,
        meta: {
          loginTime: new Date().toISOString(),
          contactName: user.name || user.username,
        },
      }, user.id);
    } else {
      showToast(
        isActivelyArabic
          ? `مرحباً بك يا ${user.name || user.username}! تم تسجيل الدخول بنجاح ✓`
          : `Welcome ${user.name || user.username}! Logged in successfully ✓`
      );
      notificationService.addNotification({
        type: 'SECURITY_LOGIN_DETECTED',
        ownerUserId: user.id,
        title: isActivelyArabic ? '🔑 تسجيل دخول ناجح' : '🔑 Successful Login',
        message: isActivelyArabic
          ? `تم تسجيل الدخول بنجاح إلى حساب "${user.name || user.username}" في تطبيق FairShare.`
          : `Signed in successfully to account "${user.name || user.username}" in FairShare.`,
        meta: {
          loginTime: new Date().toISOString(),
          contactName: user.name || user.username,
        },
      }, user.id);
    }

    if (authModalOpenSeqRef.current === authModalSeqAtStart) {
      setIsAuthModalOpen(false);
    }
    refreshOfflineDirectOutboxCount(user.id);
    if (storageService.getOfflineDirectOutbox(user.id).length > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void flushOfflineDirectOutboxRef.current();
    }
  };

  // Point 2: Comprehensive Online Vault Purge on Logout
  const handleLogout = () => {
    activeAccountEpochRef.current += 1;
    inFlightMutationsRef.current = 0;
    mutationCooldownUntilRef.current = 0;
    const logoutAuthId = authUserRef.current?.id || authUser?.id;
    const logoutAccId = activeAccountIdRef.current || activeAccount?.id;
    flushPendingBackupsNow();
    cancelPendingBackupsForAccount(logoutAuthId, logoutAccId);
    clearPendingUnloadBackup();

    // 1. Purge online vault keys for the online account
    if (activeAccount?.mode === 'ONLINE' || authUser) {
      if (logoutAccId) {
        storageService.purgeOnlineVault(logoutAccId);
      }
      if (logoutAuthId && logoutAuthId !== logoutAccId) {
        storageService.purgeOnlineVault(logoutAuthId);
      }
      if (logoutAuthId) {
        storageService.clearOfflineDirectOutbox(logoutAuthId);
        storageService.clearOfflineDirectQuarantine(logoutAuthId);
      }
      notificationService.clearAccountNotifications('acc_current');
      notificationService.clearAccountNotifications('acc_main');
      notificationService.clearAccountNotifications('default');
    }
    refreshOfflineDirectOutboxCount(undefined);

    // 2. Revoke session on server and clear local auth session token
    interactiveAuthSessionRef.current = false;
    void apiService.logout();
    authUserRef.current = null;
    setAuthUser(null);

    // 3. Reset to guest online account
    const guestAccount: UserAccount = {
      id: 'acc_current',
      name: 'حسابي',
      phone: '',
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
      emailVerified: false,
    };
    storageService.saveAccounts([guestAccount]);
    storageService.setActiveAccount(guestAccount.id);
    activeAccountRef.current = guestAccount;
    activeAccountIdRef.current = guestAccount.id;
    contactsRef.current = [];
    transactionsRef.current = [];
    deletedTxIdsRef.current = new Set();
    setAccounts([guestAccount]);
    setActiveAccount(guestAccount);
    setContacts([]);
    setTransactions([]);
    setAcceptedFriends([]);
    setUnfriendedPeers([]);
    unfriendedPeersRef.current = [];
    setNotifications([]);
    currentWalletCashRef.current = 0;
    lastLocalWalletCashMutationRef.current = Date.now();
    const nextLogoutSettings = { ...settingsRef.current, currentWalletCash: 0, hasManualBaseCash: false };
    settingsRef.current = nextLogoutSettings;
    setSettings(nextLogoutSettings);
    setAccountSecuritySection('PROFILE');

    showToast(isArabic ? 'تم تسجيل الخروج وتطهير الخزنة الأونلاين بنجاح ✓' : 'Logged out and online vault purged successfully ✓');
  };

  const incomingPendingCount = useMemo(() => {
    const seenKeys = new Set<string>();
    const myU = authUser?.username?.toLowerCase().replace(/^@+/, '').trim();
    let count = 0;

    for (const tx of transactions) {
      if (tx.mode !== 'ONLINE' || tx.isArchived || tx.isDirectCashflow) continue;
      const canonicalKey = tx.originalTxId || tx.id;

      if (
        !tx.settled &&
        tx.status !== 'REJECTED' &&
        tx.status !== 'CANCELLED' &&
        !tx.canceledBy &&
        tx.pendingAmountModification?.status === 'PENDING' &&
        myU &&
        tx.pendingAmountModification.requestedBy.toLowerCase().replace(/^@+/, '').trim() !== myU
      ) {
        const modKey = `mod_${canonicalKey}`;
        if (!seenKeys.has(modKey)) {
          seenKeys.add(modKey);
          count += 1;
        }
        continue;
      }

      if (
        !tx.settled &&
        tx.status !== 'REJECTED' &&
        tx.status !== 'CANCELLED' &&
        !tx.canceledBy &&
        tx.pendingExtension?.status === 'PENDING' &&
        myU &&
        tx.pendingExtension.requestedBy.toLowerCase().replace(/^@+/, '').trim() !== myU
      ) {
        const extKey = `ext_${canonicalKey}`;
        if (!seenKeys.has(extKey)) {
          seenKeys.add(extKey);
          count += 1;
        }
        continue;
      }

      if (tx.status !== 'PENDING_APPROVAL') continue;
      const targetClean = tx.targetUsername?.toLowerCase().replace(/^@+/, '').trim();
      const senderClean = tx.senderUsername?.toLowerCase().replace(/^@+/, '').trim();
      if (myU && senderClean && senderClean === myU) continue;

      const isIncoming =
        (Boolean(myU && targetClean && targetClean === myU)) ||
        (Boolean(myU && senderClean && senderClean !== myU)) ||
        Boolean(tx.note && tx.note.includes('[من @'));

      if (isIncoming) {
        const pendKey = `pend_${canonicalKey}`;
        if (!seenKeys.has(pendKey)) {
          seenKeys.add(pendKey);
          count += 1;
        }
      }
    }

    return count;
  }, [transactions, authUser?.username]);

  if (!authUser) {
    return (
      <div dir={isArabic ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">
        {toastMessage && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 w-11/12 max-w-sm md:max-w-md pointer-events-none">
            <div className="px-4 py-2.5 rounded-xl bg-white/95 dark:bg-[#121721]/95 border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-xs shadow-xl dark:shadow-2xl flex items-center gap-2 backdrop-blur-md justify-center text-center">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
              <span>{toastMessage}</span>
            </div>
          </div>
        )}

        <Suspense fallback={<div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-400">...</div>}>
          <AuthScreen
            initialMode={authInitialMode}
            onSuccess={handleAuthSuccess}
            lang={lang}
            savedAccounts={accounts}
            onSwitchToSavedAccount={(id) => handleSwitchAccount(id)}
            onLanguageChange={(newLang) => {
              const updated = { ...settingsRef.current, language: newLang };
              settingsRef.current = updated;
              setSettings(updated);
              storageService.saveSettings(updated, activeAccount.id, activeAccount.mode);
            }}
          />
        </Suspense>
      </div>
    );
  }

  if (isLocked && settings.security?.isEnabled) {
    return (
      <div dir={isArabic ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">
        {toastMessage && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 w-11/12 max-w-sm md:max-w-md pointer-events-none">
            <div className="px-4 py-2.5 rounded-xl bg-white/95 dark:bg-[#121721]/95 border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-xs shadow-xl dark:shadow-2xl flex items-center gap-2 backdrop-blur-md justify-center text-center">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
              <span>{toastMessage}</span>
            </div>
          </div>
        )}

        <Suspense fallback={<div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-400">...</div>}>
          <SecurityLockScreen
            security={settings.security}
            lang={lang}
            userId={authUser?.id || activeAccount.id}
            onUnlock={() => setIsLocked(false)}
            onResetSecurity={handleResetSecurity}
          />
        </Suspense>
      </div>
    );
  }

  const handleOpenFriendRequests = () => {
    if (!authUser?.emailVerified) {
      showToast(
        isArabic
          ? '⚠️ لا يمكنك إرسال طلبات صداقة جديدة حتى توثق حسابك بالبريد الإلكتروني.'
          : '⚠️ You cannot send new friend requests until your account is verified with your email address.'
      );
      return;
    }
    setIsFriendRequestsOpen(true);
  };

  return (
    <div dir={isArabic ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">
      {/* Toast Notification Banner */}
      {toastMessage && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 w-11/12 max-w-sm md:max-w-md pointer-events-none">
          <div className="px-4 py-2.5 rounded-xl bg-white/95 dark:bg-[#121721]/95 border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-xs shadow-xl dark:shadow-2xl flex items-center gap-2 backdrop-blur-md justify-center text-center">
            <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
            <span>{toastMessage}</span>
          </div>
        </div>
      )}

      {/* Main Responsive Workspace Container: Mobile (<768px), Tablet (768px-1023px), Desktop (1024px+) */}
      <div className="w-full max-w-md md:max-w-4xl lg:max-w-7xl mx-auto px-3.5 md:px-6 lg:px-8 pt-3 md:pt-5 pb-28 md:pb-10 flex flex-col lg:flex-row lg:items-start gap-4 sm:gap-5 lg:gap-7">
        {/* Desktop Persistent Sticky Sidebar (1024px+) */}
        <DesktopSidebar
          activeTab={activeTab}
          onTabChange={(tab) => setActiveTab(tab)}
          onOpenQuickInput={() => {
            setQuickInputPrefill({ contactName: '', sign: '+' });
            setIsQuickInputOpen(true);
          }}
          lang={lang}
          pendingCount={incomingPendingCount}
          accountName={activeAccount?.name}
          accountUsername={authUser?.username || activeAccount?.username}
          accountAvatarImage={activeAccount?.avatarImage}
          accountAvatarColor={activeAccount?.avatarColor}
        />

        {/* Workspace Content Column */}
        <div className="flex-1 min-w-0 w-full flex flex-col gap-4 sm:gap-5">
          {/* Header with Exact Wallet Cash and Net Debts */}
          <Header
            currentCurrency={currencyCode}
            onCurrencyChange={handleCurrencyChange}
            walletCurrency={settings.walletCurrency || 'USD'}
            onWalletCurrencyChange={handleWalletCurrencyChange}
            secondaryCurrency={settings.secondaryCurrency || 'LBP'}
            onSecondaryCurrencyChange={handleSecondaryCurrencyChange}
            lang={lang}
            onLanguageChange={handleLanguageChange}
            theme={settings.theme || 'dark'}
            onToggleTheme={handleToggleTheme}
            transactions={transactions}
            contacts={contacts}
            currentWalletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
            onShowToast={showToast}
            hideBalances={!!settings.security?.hideBalances}
            onToggleHideBalances={handleToggleHideBalances}
            showBalanceCards={activeTab === 'CONTACTS'}
            unreadNotificationsCount={notifications.filter((n) => !n.read).length}
            onOpenNotifications={() => setIsNotificationCenterOpen(true)}
            activeAccount={activeAccount}
            currentUsername={authUser?.username || activeAccount?.username || (activeAccount?.name !== 'حسابي' && activeAccount?.name !== 'my account' ? activeAccount?.name : undefined)}
            hideBrandOnDesktop
            desktopTitle={
              activeTab === 'CONTACTS'
                ? t.contactsAndNet
                : activeTab === 'FEED'
                ? t.activityLog
                : activeTab === 'ARCHIVE'
                ? (isArabic ? 'غرفة الأرشيف المالي' : 'Financial Archive Room')
                : (isArabic ? 'الحساب والأمان' : 'Account & Security')
            }
            desktopSubtitle={
              activeTab === 'CONTACTS'
                ? t.contactsSubtitle
                : activeTab === 'FEED'
                ? (isArabic ? 'متابعة العمليات النقدية، الديون، والطلبات المعلقة' : 'Track cashflows, debts & pending requests')
                : activeTab === 'ARCHIVE'
                ? (isArabic ? 'سجلات الأشخاص والمعاملات المسوّاة' : 'Settled people & transaction records')
                : (isArabic ? 'إدارة الحساب، كلمة المرور، وأمان الحساب' : 'Manage account, password, and account security')
            }
            tabletNav={
              <TabletNavBar
                activeTab={activeTab}
                onTabChange={(tab) => setActiveTab(tab)}
                onOpenQuickInput={() => {
                  setQuickInputPrefill({ contactName: '', sign: '+' });
                  setIsQuickInputOpen(true);
                }}
                lang={lang}
                pendingCount={incomingPendingCount}
              />
            }
          />

        {/* Unverified Account Warning Banner */}
        {authUser && !authUser.emailVerified && (
          <div className="p-3 sm:p-3.5 rounded-2xl bg-amber-500/10 border-2 border-amber-500/30 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3 shadow-xs animate-in fade-in">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex-shrink-0">
                <AlertCircle className="w-4 h-4" />
              </span>
              <div className="min-w-0 text-xs">
                <p className="font-bold truncate">
                  {isArabic ? 'الحساب غير موثق بعد' : 'Account Not Verified Yet'}
                </p>
                <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80 leading-snug">
                  {(() => {
                    const createdMs = authUser.createdAt ? new Date(authUser.createdAt).getTime() : NaN;
                    const daysLeft = Number.isFinite(createdMs)
                      ? Math.max(1, Math.ceil((createdMs + 7 * 24 * 60 * 60 * 1000 - Date.now()) / (24 * 60 * 60 * 1000)))
                      : 7;
                    if (isArabic) {
                      const dayWord =
                        daysLeft === 1
                          ? 'يوم واحد'
                          : daysLeft === 2
                          ? 'يومين'
                          : daysLeft <= 10
                          ? `${daysLeft} أيام`
                          : `${daysLeft} يوماً`;
                      return `سيتم حذف الحساب تلقائياً إذا لم يتم توثيقه خلال ${dayWord}. وثّق بريدك لتفعيل طلبات الصداقة ومزامنة المعاملات.`;
                    }
                    return `Your account will be automatically deleted if not verified within ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}. Verify your email to enable friend requests and transaction sync.`;
                  })()}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAutoOpenVerifyEmail(true);
                setActiveTab('ACCOUNT_SECURITY');
              }}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white text-xs font-bold whitespace-nowrap cursor-pointer transition-all shadow-xs flex-shrink-0"
            >
              {isArabic ? 'توثيق الآن' : 'Verify Now'}
            </button>
          </div>
        )}

        {/* 4G / Wi-Fi Network Required Warning */}
        {!isNetworkOnline && (
          <div className="p-3 sm:p-3.5 rounded-2xl bg-rose-500/10 border-2 border-rose-500/30 dark:bg-rose-500/15 text-rose-800 dark:text-rose-200 flex items-center justify-between gap-3 shadow-xs animate-in fade-in">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-xl bg-rose-500/20 text-rose-600 dark:text-rose-400 flex-shrink-0">
                <WifiOff className="w-4 h-4" />
              </span>
              <div className="min-w-0 text-xs">
                <p className="font-bold truncate">
                  {isArabic ? 'لا يوجد اتصال بالإنترنت (4G / Wi-Fi)' : 'No Internet Connection (4G / Wi-Fi)'}
                </p>
                <p className="text-[11px] text-rose-700/80 dark:text-rose-300/80">
                  {isArabic
                    ? 'طلبات الأصدقاء متوقفة مؤقتاً. يمكنك تسجيل المعاملات المباشرة فقط الآن وسيتم إرسالها للسيرفر تلقائياً فور عودة الاتصال.'
                    : 'Friend requests are temporarily paused. You can record direct transactions only now and they will be sent to the server automatically once connection returns.'}
                </p>
              </div>
            </div>
            {offlineDirectOutboxCount > 0 && (
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30 text-[11px] font-bold whitespace-nowrap flex-shrink-0">
                {isArabic ? `بانتظار الإرسال: ${offlineDirectOutboxCount}` : `Awaiting send: ${offlineDirectOutboxCount}`}
              </span>
            )}
          </div>
        )}

        {isNetworkOnline && offlineDirectOutboxCount > 0 && authUser && (
          <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3 text-xs animate-in fade-in">
            <span className="font-semibold">
              {isArabic
                ? `يوجد (${offlineDirectOutboxCount}) معاملة مباشرة محفوظة محلياً بانتظار المزامنة مع السيرفر`
                : `There are (${offlineDirectOutboxCount}) direct transaction(s) saved locally awaiting sync with the server`}
            </span>
            <button
              type="button"
              onClick={() => void flushOfflineDirectOutboxRef.current()}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold whitespace-nowrap cursor-pointer flex items-center gap-1.5 flex-shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isArabic ? 'مزامنة الآن' : 'Sync Now'}</span>
            </button>
          </div>
        )}

        {/* View Switcher: 3 Unified Screens */}
        <main className="space-y-4">
          {/* TAB 1: Contacts & Balances */}
          {activeTab === 'CONTACTS' && (
            <ContactCardList
              contacts={contacts}
              transactions={transactions}
              currencyCode={currencyCode}
              lang={lang}
              onQuickSettle={handleQuickSettle}
              onShareWhatsApp={handleShareWhatsApp}
              onOpenQuickInputForContact={handleOpenQuickInputForContact}
              onUpdateContact={handleUpdateContact}
              onAddContact={handleAddContact}
              onOpenAddContactModal={() => {
                setQuickInputPrefill({ contactName: '', sign: '+' });
                setIsAddContactModalOpen(true);
              }}
              onArchiveContact={handleArchiveContact}
              onDeleteContact={handleDeleteContact}
              onUnfriendPeer={handleUnfriendPeer}
              onOpenFriendRequests={
                activeAccount.mode === 'ONLINE' && authUser?.username
                  ? handleOpenFriendRequests
                  : undefined
              }
              friendRequestsCount={activeAccount.mode === 'ONLINE' ? friendRequestsCount : 0}
              activeSyncMode={activeAccount.mode}
              hideBalances={!!settings.security?.hideBalances}
              currentUsername={authUser?.username || activeAccount?.username}
              currentAccountName={activeAccount.name}
              currentUserEmail={authUser?.email || activeAccount.email}
              currentUserId={authUser?.id || activeAccount.id}
              walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
              walletCurrency={settings.walletCurrency || 'USD'}
              viewCategory={contactsViewCategory}
              onViewCategoryChange={handleContactsViewCategoryChange}
              unfriendedPeers={unfriendedPeers}
            />
          )}

          {/* TAB 2: Activity Feed */}
          {activeTab === 'FEED' && (
            <Suspense fallback={<div className="p-6 text-center text-xs text-slate-400">...</div>}>
              <UnifiedExpensesAndGroups
                transactions={transactions}
                contacts={contacts}
                currencyCode={currencyCode}
                lang={lang}
                onDeleteTransaction={handleDeleteTransaction}
                hideBalances={!!settings.security?.hideBalances}
                onSettleSingleTransaction={handlePromptSettleSingleTransaction}
                currentUsername={authUser?.username}
                onOpenExtendModal={(tx) => setDebtExtensionModalTx(tx)}
                onOpenReminderModal={(tx) => handleDirectSendReminder(tx)}
                onDirectSendReminder={handleDirectSendReminder}
                onOpenDebtReductionModal={(tx) => setDebtReductionModalTx(tx)}
                onAcceptExtension={handleAcceptDebtExtension}
                onRejectExtension={handleRejectDebtExtension}
                onCancelExtension={handleCancelDebtExtension}
                activeSyncMode={activeAccount.mode}
                highlightedTxId={deepLinkedTxId}
                onEditPendingTransaction={handleEditPendingTransaction}
                onRespondDebtModification={handleRespondDebtModification}
                onVerifyTransaction={handleOpenVerifyModal}
                onRequestCancelPendingTransaction={handleOpenCancelTransactionModal}
                inFlightTxIds={inFlightTxIds}
                inFlightActions={inFlightActions}
                onOpenNegotiateModal={(tx) => setNegotiateModalTx(tx)}
                externalEditingTx={externalEditPendingTx}
                onClearExternalEditingTx={() => setExternalEditPendingTx(null)}
                walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
                walletCurrency={settings.walletCurrency || 'USD'}
              />
            </Suspense>
          )}

          {/* TAB 3: Financial Archive Page */}
          {activeTab === 'ARCHIVE' && (
            <Suspense fallback={<div className="p-6 text-center text-xs text-slate-400">...</div>}>
              <ArchiveView
                archivedContacts={archivedContacts}
                activeFriends={contacts.filter((c) => !c.isArchived && isFriendContact(c))}
                transactions={transactions}
                currencyCode={currencyCode}
                lang={lang}
                onRestoreContact={handleRestoreContact}
                onRestoreFormerFriend={handleRestoreFormerFriend}
                currentUsername={authUser?.username}
                currentUserId={authUser?.id || activeAccount?.id}
              />
            </Suspense>
          )}

          {/* TAB 4: Dedicated Account & Security Screen */}
          {activeTab === 'ACCOUNT_SECURITY' && (
            <Suspense fallback={<div className="p-6 text-center text-xs text-slate-400">...</div>}>
              <AccountSecurityView
                authUser={authUser}
                onUpdateAuthUser={(u) => {
                  const isVerified = Boolean(u.emailVerified && u.email?.trim());
                  const cleanU: AuthUser = {
                    ...u,
                    emailVerified: isVerified,
                  };
                  authUserRef.current = cleanU;
                  setAuthUser(cleanU);
                  setActiveAccount((prev) => {
                    if (prev.id === cleanU.id) {
                      const nextMode = 'ONLINE' as AppSyncMode;
                      const updated: UserAccount = {
                        ...prev,
                        name: cleanU.name || cleanU.username,
                        username: cleanU.username,
                        email: cleanU.email,
                        emailVerified: isVerified,
                        mode: nextMode,
                      };
                      storageService.updateAccount(prev.id, updated);
                      return updated;
                    }
                    return prev;
                  });
                  setAccounts((prevAccounts) => {
                    const nextAccounts = prevAccounts.map((a) => {
                      if (a.id === cleanU.id) {
                        return {
                          ...a,
                          name: cleanU.name || cleanU.username,
                          username: cleanU.username,
                          email: cleanU.email,
                          emailVerified: isVerified,
                          mode: 'ONLINE' as AppSyncMode,
                        };
                      } else {
                        return {
                          ...a,
                          mode: 'ONLINE' as AppSyncMode,
                        };
                      }
                    });
                    storageService.saveAccounts(nextAccounts);
                    syncUserAccounts(nextAccounts);
                    return nextAccounts;
                  });
                }}
                accounts={accounts}
                activeAccount={activeAccount}
                onOpenAddAccount={(mode) => {
                  setAuthModalMode(mode || 'LOGIN');
                  authModalOpenSeqRef.current += 1;
                  setIsAuthModalOpen(true);
                }}
                onUpdateAccount={handleUpdateAccount}
                onSwitchAccount={handleSwitchAccount}
                onDeleteAccount={handleDeleteAccount}
                security={
                  settings.security || {
                    isEnabled: false,
                    method: 'none',
                    biometricsEnabled: false,
                    hideBalances: false,
                  }
                }
                onSaveSecurity={handleSaveSecurity}
                onLogout={handleLogout}
                contacts={contacts}
                transactions={transactions}
                walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
                onShowToast={showToast}
                lang={lang}
                autoOpenVerifyEmail={autoOpenVerifyEmail}
                initialSection={accountSecuritySection}
                onSectionChange={setAccountSecuritySection}
              />
            </Suspense>
          )}
          </main>
        </div>
      </div>

      {/* Floating PWA Install Banner */}
      <PWAInstallBanner lang={lang} />

      {/* Mobile Bottom Tab Bar */}
      <BottomTabBar
        activeTab={activeTab}
        onTabChange={(tab) => setActiveTab(tab)}
        onOpenQuickInput={() => {
          setQuickInputPrefill({ contactName: '', sign: '+' });
          setIsQuickInputOpen(true);
        }}
        lang={lang}
        pendingCount={incomingPendingCount}
      />

      {/* Quick Input Bottom Sheet */}
      {isQuickInputOpen && (
        <Suspense fallback={null}>
          <QuickInputModal
            isOpen={isQuickInputOpen}
            onClose={() => setIsQuickInputOpen(false)}
            contacts={contacts}
            transactions={transactions}
            onAddTransaction={handleAddTransaction}
            currencyCode={currencyCode}
            lang={lang}
            initialContactName={quickInputPrefill.contactName}
            initialContactId={quickInputPrefill.contactId}
            initialIsFriend={quickInputPrefill.isFriend}
            initialSign={quickInputPrefill.sign}
            activeSyncMode={activeAccount.mode}
            acceptedFriends={acceptedFriends}
            unfriendedPeers={unfriendedPeers}
            currentUsername={authUser?.username || activeAccount.username}
            currentAccountName={activeAccount.name}
            onOpenFriendRequests={
              activeAccount.mode === 'ONLINE' && authUser?.username
                ? () => {
                    setIsQuickInputOpen(false);
                    handleOpenFriendRequests();
                  }
                : undefined
            }
            onOpenAddContact={(initName) => {
              if (initName) {
                setQuickInputPrefill((prev) => ({
                  ...prev,
                  contactName: initName,
                }));
              }
              setIsQuickInputOpen(false);
              setIsAddContactModalOpen(true);
            }}
            walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
            walletCurrency={settings.walletCurrency || 'USD'}
            isNetworkOnline={isNetworkOnline}
          />
        </Suspense>
      )}

      {pendingDirectStepUpModal?.isOpen && (
        <Suspense fallback={null}>
          <StepUpBatchSyncModal
            isOpen={pendingDirectStepUpModal.isOpen}
            userId={pendingDirectStepUpModal.userId}
            action={pendingDirectStepUpModal.action}
            pendingCount={pendingDirectStepUpModal.pendingCount}
            method={
              authUser?.hasPatternPath && !authUser?.hasPinCode
                ? 'pattern'
                : authUser?.hasPinCode
                ? 'pin'
                : settings.security?.method === 'pattern'
                ? 'pattern'
                : (authUser?.biometricsEnabled || settings.security?.biometricsEnabled) &&
                  settings.security?.method === 'none'
                ? 'biometric'
                : 'pin'
            }
            biometricsEnabled={Boolean(authUser?.biometricsEnabled || settings.security?.biometricsEnabled)}
            lang={lang}
            onVerified={(tok) => {
              setPendingDirectStepUpModal(null);
              void flushOfflineDirectOutboxRef.current(tok);
            }}
            onCancel={() => {
              setPendingDirectStepUpModal(null);
            }}
          />
        </Suspense>
      )}

      {/* Add Contact Modal triggered from Contacts view or Quick Input */}
      {isAddContactModalOpen && (
        <AddContactModal
          isOpen={isAddContactModalOpen}
          onClose={() => {
            setIsAddContactModalOpen(false);
            setQuickInputPrefill({ contactName: '', sign: '+' });
          }}
          onAddContact={(newC) => {
            handleAddContact(newC);
            setIsAddContactModalOpen(false);
            setQuickInputPrefill({ contactName: '', sign: '+' });
          }}
          lang={lang}
          existingContactNames={contacts
            .filter((c) => !c.isArchived && isLocalContact(c) && isContactOnline(c))
            .map((c) => c.name)}
          initialName={quickInputPrefill.contactName}
          currentAccountName={activeAccount.name}
          currentUsername={authUser?.username || activeAccount.username}
          currentUserEmail={authUser?.email || activeAccount.email}
          currentUserId={authUser?.id || activeAccount.id}
        />
      )}

      {/* Friend Requests & Verified Connections Modal (Strictly Online Mode only) */}
      {activeAccount.mode === 'ONLINE' && authUser?.username && isFriendRequestsOpen && (
        <Suspense fallback={null}>
          <FriendRequestsModal
            isOpen={isFriendRequestsOpen}
            onClose={() => setIsFriendRequestsOpen(false)}
            lang={lang}
            currentUsername={authUser?.username}
            currentUserId={authUser?.id}
            existingFriends={acceptedFriends}
            isVerified={Boolean(authUser?.emailVerified && authUser?.email?.trim())}
            onFriendAccepted={(friendContact) => {
              const cleanFriendUser = String(friendContact.username || friendContact.name || '')
                .toLowerCase()
                .replace(/^@+/, '')
                .trim();
              if (cleanFriendUser) {
                setAcceptedFriends((prev) => {
                  const nextFriends = prev.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === cleanFriendUser)
                    ? prev
                    : [...prev, cleanFriendUser];
                  storageService.saveFriends(activeAccount.id || authUser?.id || '', nextFriends);
                  return nextFriends;
                });
              }
              const targetFriendId = friendContact.id || generateRandomFriendContactId(contacts.map((c) => c.id));
              const incomingPeerUidClean = String(friendContact.userId || '').trim().toLowerCase();
              if (cleanFriendUser) {
                setUnfriendedPeers((prev) => {
                  const next = prev.filter((u) => cleanUsername(u) !== cleanFriendUser);
                  unfriendedPeersRef.current = next;
                  return next;
                });
                storageService.clearDeletedContact(targetFriendId, cleanFriendUser, activeAccount.id, activeAccount.mode);
                const hasArchivedOtherUidWithSameUsername = Boolean(
                  incomingPeerUidClean &&
                    (contactsRef.current || []).some((c) => {
                      if (!c || !c.isArchived || !isFriendContact(c)) return false;
                      const cUidClean = String(c.userId || '').trim().toLowerCase();
                      const cUserClean = cleanUsername(c.username || c.name);
                      return Boolean(cUidClean && cUidClean !== incomingPeerUidClean && cUserClean === cleanFriendUser);
                    })
                );
                if (!incomingPeerUidClean || !hasArchivedOtherUidWithSameUsername) {
                  storageService.untrackArchivedContactKey(`friend-user:${cleanFriendUser}`, activeAccount.id);
                }
              }
              if (incomingPeerUidClean) {
                storageService.untrackArchivedContactKey(`friend-uid:${incomingPeerUidClean}`, activeAccount.id);
              }
              // Historical former-friend transactions stay safely archived in Archive Room
              // until the user explicitly clicks "Restore" (shown only for matching re-friended peer userId).
              const newC: Contact = {
                id: targetFriendId,
                userId: friendContact.userId,
                name: friendContact.name || `@${cleanFriendUser}`,
                username: cleanFriendUser,
                phone: friendContact.phone || undefined,
                notes: friendContact.notes || undefined,
                avatarColor: friendContact.avatarColor || DEFAULT_AVATAR_COLOR,
                avatarImage: friendContact.avatarImage,
                createdAt: new Date().toISOString(),
                isOnline: true,
                isOnlineVerified: true,
                isFriend: true,
                isOnlineLocal: false,
                mode: 'ONLINE',
                netBalanceUSD: 0,
                totalGivenUSD: 0,
                totalPaidUSD: 0,
              };
              handleContactsViewCategoryChange(resolveCategoryAfterContactCreation(newC));
              const prevFriendContacts = contactsRef.current || [];
              const incomingUidClean = String(friendContact.userId || '').trim().toLowerCase();
              const existingIdx = prevFriendContacts.findIndex((c) => {
                const isOnlineFriend = isFriendContact(c);
                if (!isOnlineFriend) return false;
                const cUidClean = String(c.userId || '').trim().toLowerCase();
                if (incomingUidClean && cUidClean && incomingUidClean === cUidClean) return true;
                if (incomingUidClean && cUidClean && incomingUidClean !== cUidClean) return false;
                const cUser = String(c.username || c.name || '')
                  .toLowerCase()
                  .replace(/^@+/, '')
                  .replace(/@+$/, '')
                  .trim();
                return cUser === cleanFriendUser;
              });
              if (existingIdx !== -1) {
                const existing = prevFriendContacts[existingIdx];
                const alreadyNormalized =
                  existing.isFriend === true &&
                  existing.isOnlineLocal === false &&
                  existing.isOnlineVerified === true &&
                  existing.mode === 'ONLINE' &&
                  existing.username === cleanFriendUser &&
                  !existing.isArchived &&
                  (!incomingUidClean || String(existing.userId || '').trim().toLowerCase() === incomingUidClean);
                if (!alreadyNormalized) {
                  const normalized = [...prevFriendContacts];
                  normalized[existingIdx] = {
                    ...existing,
                    userId: friendContact.userId || existing.userId,
                    username: existing.username || cleanFriendUser,
                    isArchived: false,
                    archivedAt: undefined,
                    isOnline: true,
                    isOnlineVerified: true,
                    isFriend: true,
                    isOnlineLocal: false,
                    mode: 'ONLINE',
                  };
                  contactsRef.current = normalized;
                  setContacts(normalized);
                  storageService.saveContacts(normalized, activeAccount.id, activeAccount.mode);
                }
              } else {
                const updated = [...prevFriendContacts, newC];
                contactsRef.current = updated;
                setContacts(updated);
                storageService.saveContacts(updated, activeAccount.id, activeAccount.mode);
                syncCurrentLedger(updated, transactionsRef.current, currentWalletCashRef.current, settingsRef.current);
              }
              setFriendRequestsCount((c) => Math.max(0, c - 1));
            }}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Online Verification Double-Confirmation Modal */}
      {verificationModalState.isOpen && (
        <Suspense fallback={null}>
          <VerificationConfirmModal
            isOpen={verificationModalState.isOpen}
            onClose={() =>
              setVerificationModalState((prev) => ({ ...prev, isOpen: false, transaction: null }))
            }
            transaction={verificationModalState.transaction}
            actionType={verificationModalState.actionType}
            onExecute={handleExecuteVerification}
            currencyCode={currencyCode}
            lang={lang}
            currentWalletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
            walletCurrency={settings.walletCurrency || currencyCode}
          />
        </Suspense>
      )}

      {/* Unified Cancel Pending Transaction Confirmation Modal */}
      {cancelModalState.isOpen && (
        <Suspense fallback={null}>
          <CancelTransactionModal
            isOpen={cancelModalState.isOpen}
            onClose={handleCloseCancelTransactionModal}
            transaction={cancelModalState.transaction}
            onConfirm={handleExecuteCancelPendingTransaction}
            currencyCode={currencyCode}
            lang={lang}
            isSubmitting={cancelModalState.isSubmitting}
            errorMessage={cancelModalState.error}
          />
        </Suspense>
      )}

      {/* Single Debt Transaction Settle Confirm Modal */}
      {!!singleTxToSettle && (
        <SettleConfirmModal
          isOpen={!!singleTxToSettle}
          transaction={singleTxToSettle}
          transactions={transactions}
          currencyCode={currencyCode}
          lang={lang}
          activeSyncMode={activeAccount.mode}
          currentUsername={activeAccount.username || authUser?.username}
          walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
          walletCurrency={settings.walletCurrency || 'USD'}
          onClose={() => setSingleTxToSettle(null)}
          onConfirm={async (customAmt, paymentMeta) => {
            if (!singleTxToSettle) return { ok: false };
            const res = await handleExecuteSettleSingleTransaction(singleTxToSettle, customAmt, paymentMeta);
            if (res.ok) setSingleTxToSettle(null);
            return res;
          }}
        />
      )}

      {/* In-App Notification Center Modal */}
      {isNotificationCenterOpen && (
        <Suspense fallback={null}>
          <NotificationCenterModal
            isOpen={isNotificationCenterOpen}
            onClose={() => setIsNotificationCenterOpen(false)}
            notifications={notifications}
            onRefreshNotifications={() => {
              setNotifications(notificationService.getNotifications(activeAccount.id));
            }}
            lang={lang}
            accountId={activeAccount.id}
            onOpenReminderModal={(txId) => {
              const tx = transactions.find((t) => t.id === txId);
              if (tx) {
                handleDirectSendReminder(tx);
                setIsNotificationCenterOpen(false);
              }
            }}
            onOpenTransactionDetails={(txId) => {
              setDeepLinkedTxId(txId);
              setIsNotificationCenterOpen(false);
              setActiveTab('FEED');
            }}
            onOpenFriendRequests={
              activeAccount.mode === 'ONLINE' && authUser?.username
                ? () => {
                    setIsNotificationCenterOpen(false);
                    handleOpenFriendRequests();
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {/* Debt Extension Modal (Creditor direct vs Debtor request) */}
      {!!debtExtensionModalTx && (
        <Suspense fallback={null}>
          <DebtExtensionModal
            isOpen={!!debtExtensionModalTx}
            onClose={() => setDebtExtensionModalTx(null)}
            transaction={debtExtensionModalTx}
            lang={lang}
            onExtendDirect={handleExtendDebtDirect}
            onRequestExtension={handleRequestDebtExtension}
            isOnlineMode={activeAccount.mode === 'ONLINE'}
          />
        </Suspense>
      )}

      {/* Debt Reduction / Forgiveness Modal (Point 10: Unilateral Creditor Action) */}
      {!!debtReductionModalTx && (
        <Suspense fallback={null}>
          <DebtReductionModal
            isOpen={!!debtReductionModalTx}
            onClose={() => setDebtReductionModalTx(null)}
            transaction={debtReductionModalTx}
            currencyCode={currencyCode}
            lang={lang}
            onConfirmReduction={handleConfirmDebtReduction}
          />
        </Suspense>
      )}

      {/* Debt Negotiation Modal (Strict Bilateral Max 3 Rounds Cap) */}
      {negotiateModalTx && (
        <Suspense fallback={null}>
          <NegotiateDebtModal
            isOpen={!!negotiateModalTx}
            onClose={() => setNegotiateModalTx(null)}
            transaction={negotiateModalTx}
            currentUsername={authUser?.username}
            lang={lang}
            currencyCode={currencyCode}
            onProposeNegotiation={handleProposeNegotiation}
            walletCash={typeof currentWalletCashRef.current === 'number' ? currentWalletCashRef.current : (settings.currentWalletCash ?? 0)}
            walletCurrency={settings.walletCurrency || 'USD'}
          />
        </Suspense>
      )}

      {/* Unified Auth Modal (Register / Login / Add Account from same Auth system) */}
      {isAuthModalOpen && (
        <Suspense fallback={null}>
          <AuthScreen
            isModal={true}
            initialMode={authModalMode}
            onClose={() => setIsAuthModalOpen(false)}
            onSuccess={(user, isNewReg) => {
              handleAuthSuccess(user, isNewReg);
              setIsAuthModalOpen(false);
            }}
            lang={lang}
            savedAccounts={accounts}
            onSwitchToSavedAccount={(id) => {
              handleSwitchAccount(id);
              setIsAuthModalOpen(false);
            }}
            onLanguageChange={(newLang) => {
              const updated = { ...settingsRef.current, language: newLang };
              settingsRef.current = updated;
              setSettings(updated);
              storageService.saveSettings(updated, activeAccount.id, activeAccount.mode);
            }}
          />
        </Suspense>
      )}

    </div>
  );
}
