/**
 * FairShare - Types & Data Models
 * Designed for cross-platform compatibility (React Native / Expo, Flutter, React Web)
 */

export type FlowType = 'THEY_GAVE_YOU' | 'YOU_PAID_THEM' | 'INCOME' | 'EXPENSE';

export type AppSyncMode = 'ONLINE';

export type TxApprovalStatus = 'CONFIRMED' | 'PENDING_APPROVAL' | 'PENDING' | 'REJECTED' | 'CANCELLED';

export interface UserAccount {
  id: string;
  name: string;
  username?: string;
  email?: string;
  age?: number;
  phone?: string;
  avatarColor: string;
  avatarImage?: string;
  createdAt: string;
  mode: AppSyncMode;
  isCurrent?: boolean;
  emailVerified?: boolean;
}

export interface RepaymentRecord {
  repaymentId: string;
  settlementTxId?: string;
  payerUsername?: string;
  type?: string;
  amount: number;
  paidAmount?: number;
  currency?: CurrencyCode | string;
  paymentCurrency?: CurrencyCode | string;
  debtCurrency?: CurrencyCode | string;
  exchangeRate?: number;
  date: string;
  note?: string;
  isWaiver?: boolean;
}

export interface Transaction {
  id: string;
  originalTxId?: string;
  contactId?: string;
  contactName: string;
  signedAmount: number; // Base USD equivalent for accurate math (+: inflow, -: outflow)
  originalAmount?: number; // Exact amount entered by user in original currency
  originalCurrency?: CurrencyCode; // Currency selected for this specific transaction
  remainingAmount?: number; // Exact remaining debt amount after partial repayments
  parentDebtId?: string; // If this transaction was generated from a parent debt (e.g. partial reduction or waiver)
  repaymentHistory?: RepaymentRecord[];
  repayments?: RepaymentRecord[]; // Alias for repayments record
  category: ExpenseCategory;
  note?: string;
  date: string; // ISO string
  settled?: boolean;
  settledAt?: string; // Exact ISO timestamp when this debt was settled
  flowType?: FlowType;
  type?: 'GIVE' | 'TAKE' | 'CREDIT' | 'DEBIT' | 'EXPENSE' | 'INCOME' | string;
  subType?: 'SETTLEMENT' | string;
  fullSettlement?: boolean;
  isDirectCashflow?: boolean; // true for INCOME and EXPENSE (affects wallet cash, NOT debt!)
  isDirectDebt?: boolean; // true for direct debts (immediate ledger entry & wallet impact, no friend approval needed)
  isRequestCashflow?: boolean; // true for bilateral request-based INCOME and EXPENSE (sent as request to friend, immutable after acceptance, not debt!)
  requestCashflowKind?: 'EXPENSE' | 'INCOME';
  mode?: AppSyncMode; // 'ONLINE'
  status?: TxApprovalStatus; // 'CONFIRMED' | 'PENDING_APPROVAL' | 'REJECTED'
  initiatedBy?: string; // Name of person who registered it
  confirmedBy?: string; // Name of second person who verified it
  senderUsername?: string;
  targetUsername?: string;
  senderUserId?: string;
  targetUserId?: string;
  userId?: string;
  isImmutable?: boolean; // In online mode, confirmed transactions cannot be deleted!
  txVersion?: number; // Monotonic server CAS version for atomic concurrency verification
  rejectionReason?: string;
  dueDate?: string; // Optional due date & time ISO string (for debts only)
  dueDateReminderSent?: boolean;
  settlementRateType?: 'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE'; // Fixed rate at creation vs Floating market rate on payment
  fixedRateFromUSD?: number; // Locked rate (1 USD = X originalCurrency) stamped at creation for FIXED_AT_CREATION
  fixedRatesFromUSD?: Record<string, number>; // Locked FX rate snapshot at creation for FIXED_AT_CREATION cross-currency settlement
  reasons?: string[]; // Multiple categories / reasons for this transaction
  isArchived?: boolean; // Archived transaction
  archivedAt?: string;
  unarchivedAt?: string;
  extensionHistory?: Array<{
    extId?: string;
    extendedBy: string;
    previousDueDate?: string;
    newDueDate: string;
    extendedAt: string;
    requestedAt?: string;
    reason?: string;
    isShortening?: boolean;
    status?: 'ACCEPTED' | 'REJECTED' | 'DIRECT' | 'CANCELLED';
  }>;
  lastExtensionStatus?: 'ACCEPTED' | 'REJECTED';
  lastExtensionRejectedBy?: string;
  lastExtensionRejectedAt?: string;
  pendingExtension?: {
    extId?: string;
    requestedBy: string;
    requestedByRole: 'DEBTOR' | 'CREDITOR';
    newDueDate: string;
    reason?: string;
    isShortening?: boolean;
    status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
    requestedAt: string;
  };
  pendingAmountModification?: {
    modId?: string;
    requestedBy: string;
    requestedByRole: 'DEBTOR' | 'CREDITOR';
    previousAmount: number;
    newAmount: number;
    deltaAmount: number; // positive = debt increase, negative = debt decrease
    currency: CurrencyCode;
    previousCurrency?: CurrencyCode;
    previousNote?: string;
    newNote?: string;
    previousReasons?: string[];
    newReasons?: string[];
    previousDueDate?: string;
    newDueDate?: string;
    reason?: string;
    status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
    requestedAt: string;
  };
  debtTransactionId?: string;
  settledDebtIds?: string[];
  pendingSettlement?: {
    requestedBy: string;
    requestedAmount: number;
    paymentCurrency?: CurrencyCode | string;
    paidAmount?: number;
    exchangeRate?: number;
    status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
    requestedAt: string;
    settlementTxId?: string;
    repaymentRecord?: any;
    isPartial?: boolean;
  };
  amountModificationHistory?: Array<{
    modId?: string;
    modifiedBy: string;
    modifiedByRole?: 'DEBTOR' | 'CREDITOR' | 'OWNER';
    previousAmount: number;
    newAmount: number;
    deltaAmount: number;
    currency: CurrencyCode;
    previousCurrency?: CurrencyCode;
    previousNote?: string;
    newNote?: string;
    previousDueDate?: string;
    newDueDate?: string;
    previousReasons?: string[];
    newReasons?: string[];
    editKind?: 'AMOUNT' | 'DIRECT_EDIT' | 'PENDING_REQUEST_EDIT' | 'EXTENSION' | 'METADATA';
    requestedAt?: string;
    modifiedAt: string;
    reason?: string;
    status: 'APPLIED_DIRECTLY' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  }>;
  rejectedBy?: string;
  canceledBy?: string;
  reminderCount?: number; // Max 3 reminders per debt
  lastReminderSentAt?: string; // Timestamp of last reminder sent for rate limiting
  negotiationCount?: number; // Negotiation rounds count (max 3 per 24 hours)
  negotiationTimestamps?: string[]; // ISO timestamps of negotiation rounds for 24h rolling limit
  pendingEditTimestamps?: string[]; // ISO timestamps of pending transaction edits for 24h rolling limit (max 3 per 24h)
  directEditTimestamps?: string[]; // ISO timestamps of direct transaction edits for 24h rolling limit (max 15 per 24h)
  extensionTimestamps?: string[]; // ISO timestamps of extension/shortening operations for 24h rolling limit (10 direct / 5 request)
  settlementRequestTimestamps?: string[]; // ISO timestamps of settlement requests for 24h rolling limit (max 3 per 24h per transaction)
  settlementLimitResetAt?: string; // ISO timestamp when the daily settlement limit was last reset (e.g. upon an accepted modification)
  isDeletedPeerSnapshot?: boolean; // Frozen transaction snapshot preserved after counterparty deleted their account
  deletedPeerUserId?: string; // Frozen legacy userId of the deleted counterparty (prevents re-registration name collision)
  deletedPeerUsername?: string; // Preserved username of deleted counterparty for historical archive display
  deletedPeerDisplayLabel?: string; // Frozen display label (e.g. "الحساب محذوف")
  isFormerFriendTx?: boolean; // Transaction with an unfriended peer, preserved & locked in transaction log
  formerFriendPeerUserId?: string; // Authoritative peer userId for restoring history if re-friended
  formerFriendUsername?: string; // Former friend handle at time of unfriend
  serverWalletApplied?: boolean;
  serverWalletDelta?: number;
  serverPrepaidDeducted?: boolean;
  serverPrepaidAmount?: number;
  serverPrepaidCurrency?: string;
  serverPrepaidRefunded?: boolean;
  serverWalletCurrency?: string;
  offlinePendingSync?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type NotificationType =
  | 'DEBT_DUE_SOON'
  | 'DEBT_EXPIRED'
  | 'DEBT_REMINDER_RECEIVED'
  | 'DEBT_EXTENSION_REQUESTED'
  | 'DEBT_EXTENSION_ACCEPTED'
  | 'DEBT_EXTENSION_REJECTED'
  | 'DEBT_EXTENDED'
  | 'DEBT_REDUCED'
  | 'DEBT_SETTLEMENT_REQUESTED'
  | 'DEBT_SETTLEMENT_ACCEPTED'
  | 'DEBT_SETTLEMENT_REJECTED'
  | 'DEBT_MODIFICATION_REQUESTED'
  | 'DEBT_MODIFICATION_ACCEPTED'
  | 'DEBT_MODIFICATION_REJECTED'
  | 'SECURITY_EMAIL_CHANGED'
  | 'SECURITY_PASSWORD_CHANGED'
  | 'SECURITY_LOGIN_DETECTED'
  | 'ACCOUNT_CREATED'
  | 'TRANSACTION_PENDING'
  | 'TRANSACTION_CONFIRMED'
  | 'TRANSACTION_REJECTED'
  | 'TRANSACTION_SETTLED'
  | 'FRIEND_REQUEST_RECEIVED'
  | 'FRIEND_REQUEST_ACCEPTED';

export interface FriendRequest {
  id: string;
  senderId: string;
  senderUsername: string;
  senderName?: string;
  senderAvatar?: string;
  senderAvatarColor?: string;
  senderAvatarImage?: string;
  targetUsername: string;
  targetUserId?: string;
  createdAt: string;
  expiresAt: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED';
  isPhantom?: boolean;
}

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  accountId?: string;
  ownerUserId?: string;
  ownerCreatedAt?: string;
  transactionId?: string;
  meta?: {
    amount?: number;
    currency?: string;
    previousAmount?: number;
    contactName?: string;
    counterUsername?: string;
    dueDate?: string;
    previousDueDate?: string;
    requestedDueDate?: string;
    extensionReason?: string;
    reason?: string;
    loginTime?: string;
    email?: string;
    oldEmail?: string;
    mode?: AppSyncMode;
    requestKind?: 'NEW_TRANSACTION' | 'MODIFICATION' | 'PARTIAL_SETTLEMENT' | 'FULL_SETTLEMENT' | 'EXTENSION';
    deadlineStage?: 'WEEK' | 'DAY' | 'HOUR' | 'EXPIRED';
    txKindLabel?: string;
    isDirect?: boolean;
    isWaiverReduction?: boolean;
    isDeletedPeerSnapshot?: boolean;
    isCancellation?: boolean;
    isShortening?: boolean;
    role?: 'CREDITOR' | 'DEBTOR';
  };
}

export type ExpenseCategory =
  | 'General'
  | 'Food & Dining'
  | 'Rent & Utilities'
  | 'Groceries'
  | 'Transport & Uber'
  | 'Entertainment'
  | 'Shopping'
  | 'Travel'
  | 'Loan & Repayment'
  | 'Other'
  | string;

export interface Contact {
  id: string;
  name: string;
  phone?: string;
  avatarColor?: string;
  avatarImage?: string;
  notes?: string;
  note?: string;
  createdAt: string;
  isArchived?: boolean;
  archivedAt?: string;
  unarchivedAt?: string;
  updatedAt?: string;
  netBalanceUSD: number;   // Independent persistent balance
  totalGivenUSD: number;   // Total cash received from this person
  totalPaidUSD: number;    // Total cash paid to this person
  isOnline?: boolean;
  isOnlineLocal?: boolean; // Personal local contact in online mode (appears in contacts list, name editable)
  mode?: AppSyncMode;
  isOnlineVerified?: boolean;
  isFriend?: boolean; // Strictly true only for accepted/verified online friends
  username?: string;
  userId?: string;
  unfriendedAt?: string;
  customColorSet?: boolean;
  customCategory?: string;
  offlinePendingSync?: boolean;
}

export interface NetBalance {
  contactId: string;
  contactName: string;
  netAmount: number; // Positive = You owe them; Negative = They owe you; 0 = Settled
  status: 'YOU_OWE' | 'OWES_YOU' | 'SETTLED';
  formattedAmount: string;
  humanReadableText: string;
  shortSummary: string;
  totalGivenToYou: number; // Sum of positive amounts (+)
  totalPaidByYou: number;  // Sum of absolute negative amounts (-)
  transactionCount: number;
  lastActivityDate?: string;
}

export interface SmartInterpretation {
  rawInput: string;
  parsedAmount: number; // signed (+ or -)
  isValid: boolean;
  errorMessage?: string;
  direction: FlowType;
  humanReadablePhrase: string;
  financialImpactPhrase: string;
  badgeType: 'credit' | 'debit';
  badgeLabel: string;
}

export type CurrencyCode =
  | 'USD'
  | 'SAR'
  | 'AED'
  | 'QAR'
  | 'KWD'
  | 'JOD'
  | 'LBP'
  | 'EUR'
  | 'GBP'
  | 'EGP'
  | 'TRY'
  | 'INR'
  | 'CAD'
  | 'AUD'
  | 'IQD'
  | 'JPY'
  | 'IRR';
export type Language = 'ar' | 'en';
