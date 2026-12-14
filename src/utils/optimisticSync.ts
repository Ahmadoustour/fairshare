import { Contact, CurrencyCode, Transaction } from '../types';
import { convertForTransaction, roundCurrencyAmount } from './currencyRates';
import { isLocalContact, recalculateAndSummarizeContacts } from './debtMatching';

/**
 * Computes net wallet cash delta from pending unsynced local transactions during mount restore,
 * strictly excluding dated cashflows (which settle on maturity/payment rather than creation)
 * and pending incoming obligations.
 */
export function computePreSyncOfflineWalletDelta(
  unsyncedTxs: Transaction[],
  baseWalletCurr: CurrencyCode
): number {
  let netDelta = 0;
  for (const ut of unsyncedTxs) {
    if (!ut) continue;
    const isUndatedDirectCf = Boolean(ut.isDirectCashflow && !ut.dueDate);
    if (ut.status === 'REJECTED' || ut.status === 'CANCELLED' || Boolean(ut.canceledBy) || (ut.settled && !isUndatedDirectCf)) continue;
    const isDatedCf = Boolean(
      (ut.isRequestCashflow ||
        ut.isDirectCashflow ||
        (!ut.isDirectDebt && (ut.flowType === 'INCOME' || ut.flowType === 'EXPENSE'))) &&
      ut.dueDate
    );
    if (isDatedCf) continue;
    if (ut.status === 'PENDING_APPROVAL') {
      const isPendingOut =
        !ut.isDirectDebt &&
        !ut.debtTransactionId &&
        !ut.id?.startsWith('tx-settle-') &&
        ut.subType !== 'SETTLEMENT' &&
        (ut.flowType === 'YOU_PAID_THEM' ||
          ut.flowType === 'EXPENSE' ||
          ut.requestCashflowKind === 'EXPENSE' ||
          (ut.signedAmount || 0) < 0);
      if (!isPendingOut) continue;
    }
    const amtInWallet = convertForTransaction(
      ut,
      ut.originalAmount !== undefined ? ut.originalAmount : Math.abs(ut.signedAmount || 0),
      ut.originalCurrency || 'USD',
      baseWalletCurr
    );
    if (ut.flowType === 'INCOME' || ut.flowType === 'THEY_GAVE_YOU' || (ut.signedAmount || 0) > 0) {
      netDelta += amtInWallet;
    } else if (ut.flowType === 'EXPENSE' || ut.flowType === 'YOU_PAID_THEM' || (ut.signedAmount || 0) < 0) {
      netDelta -= amtInWallet;
    }
  }
  return netDelta;
}

export function resolveMountRestoreWalletCash(
  serverWalletCash: number,
  unsyncedTxs: Transaction[],
  baseWalletCurr: CurrencyCode
): number {
  const netDelta = computePreSyncOfflineWalletDelta(unsyncedTxs, baseWalletCurr);
  return Math.max(0, roundCurrencyAmount(serverWalletCash + netDelta, baseWalletCurr));
}

export function computeOptimisticLedgerSnapshot(
  initialCash: number,
  localContacts: Contact[],
  txs: Transaction[],
  ownerUsername?: string,
  baseWalletCurr: CurrencyCode = 'USD'
): { walletCash: number; owedToMe: number; iOwe: number; contacts: Contact[] } {
  const walletCash = resolveMountRestoreWalletCash(initialCash, txs, baseWalletCurr);
  const summary = recalculateAndSummarizeContacts(localContacts, txs, ownerUsername);
  return {
    walletCash,
    owedToMe: summary.owedToMe,
    iOwe: summary.iOwe,
    contacts: summary.contacts,
  };
}

/**
 * Evaluates whether a local-only contact created while offline (and its associated
 * offline-queued / rejected transactions) may be safely deleted while still offline.
 */
export function canDeleteOfflineLocalContactSafely(params: {
  isOfflineMode: boolean;
  targetContact: Contact;
  currentTxs: Transaction[];
  authUserId?: string | null;
  isTxQueuedOffline: (userId: string, txId: string) => boolean;
}): { canDeleteOfflineLocalContact: boolean; mustRequireNetwork: boolean } {
  const { isOfflineMode, targetContact, currentTxs, authUserId, isTxQueuedOffline } = params;
  const associatedTxsForContact = currentTxs.filter((t) =>
    t.contactId
      ? t.contactId === targetContact.id
      : !t.targetUsername &&
        !t.isRequestCashflow &&
        t.contactName.replace(/^@+/, '').toLowerCase() === targetContact.name.replace(/^@+/, '').toLowerCase()
  );
  const hasOnlyOfflineOrRejectedTxs = associatedTxsForContact.every(
    (t) =>
      t.status === 'REJECTED' ||
      t.status === 'CANCELLED' ||
      Boolean(t.canceledBy) ||
      Boolean(authUserId && isTxQueuedOffline(authUserId, t.id))
  );
  const canDeleteOfflineLocalContact = Boolean(
    isOfflineMode &&
      targetContact.offlinePendingSync &&
      isLocalContact(targetContact) &&
      hasOnlyOfflineOrRejectedTxs
  );
  return {
    canDeleteOfflineLocalContact,
    mustRequireNetwork: isOfflineMode && !canDeleteOfflineLocalContact,
  };
}

/**
 * Identifies whether a transaction represents a bilateral friend debt/cashflow
 * that must hit peer bilateral settlement endpoints rather than direct single-party endpoints.
 */
export function isBilateralPeerDebtTransaction(tx: Transaction | undefined | null): boolean {
  if (!tx) return false;
  return Boolean(
    !tx.isDirectDebt &&
      !tx.isDirectCashflow &&
      (tx.targetUsername || tx.senderUsername) &&
      !tx.contactId?.startsWith('c-local-') &&
      !tx.contactId?.startsWith('c-online-local-')
  );
}

export interface OptimisticMutationResponseShape {
  success?: boolean;
  accountDeleted?: boolean;
  sessionRevoked?: boolean;
  error?: string;
  walletCash?: number;
  requiresApproval?: boolean;
  appliedImmediately?: boolean;
  networkError?: boolean;
}

export type OptimisticServerResolution =
  | { kind: 'FORCE_LOGOUT'; error?: string }
  | { kind: 'ROLLBACK'; error?: string }
  | { kind: 'COMMIT'; serverWalletCash?: number };

/**
 * Resolves a server mutation response for optimistic UI updates.
 * Crucially, network errors (`networkError: true` with `success: false`) ALWAYS trigger
 * rollback rather than leaving unconfirmed optimistic state in place.
 */
export function resolveOptimisticServerOutcome(
  res: OptimisticMutationResponseShape | null | undefined,
  options?: { requireAppliedImmediately?: boolean }
): OptimisticServerResolution {
  if (res && (res.accountDeleted || res.sessionRevoked)) {
    return { kind: 'FORCE_LOGOUT', error: res.error };
  }
  if (
    !res ||
    res.success === false ||
    !res.success ||
    (options?.requireAppliedImmediately && (res.requiresApproval || res.appliedImmediately === false))
  ) {
    return { kind: 'ROLLBACK', error: res?.error };
  }
  const serverWalletCash =
    typeof res.walletCash === 'number' && !isNaN(res.walletCash) ? res.walletCash : undefined;
  return { kind: 'COMMIT', serverWalletCash };
}

export async function executeOptimisticMutationWithRollback<
  TRes extends OptimisticMutationResponseShape
>(params: {
  mutate: () => Promise<TRes | null | undefined>;
  requireAppliedImmediately?: boolean;
  onForceLogout: (err?: string) => void;
  onRollback: (err?: string) => void;
  onCommit: (serverWalletCash: number | undefined, res: TRes) => void;
}): Promise<OptimisticServerResolution> {
  try {
    const res = await params.mutate();
    const outcome = resolveOptimisticServerOutcome(res, {
      requireAppliedImmediately: params.requireAppliedImmediately,
    });
    if (outcome.kind === 'FORCE_LOGOUT') {
      params.onForceLogout(outcome.error);
      return outcome;
    }
    if (outcome.kind === 'ROLLBACK') {
      params.onRollback(outcome.error);
      return outcome;
    }
    params.onCommit(outcome.serverWalletCash, res as TRes);
    return outcome;
  } catch {
    params.onRollback(undefined);
    return { kind: 'ROLLBACK', error: undefined };
  }
}

export function resolveAuthoritativeDirectCash(
  resWalletCash: unknown,
  optimisticCash: number
): { serverCash: number; differsFromOptimistic: boolean } {
  const serverCash =
    typeof resWalletCash === 'number' && !isNaN(resWalletCash) ? resWalletCash : optimisticCash;
  return {
    serverCash,
    differsFromOptimistic: Math.abs(serverCash - optimisticCash) > 0.0001,
  };
}

export async function executeSequentialDirectTxDeletes<
  TRes extends OptimisticMutationResponseShape
>(params: {
  directTxs: Transaction[];
  deleteTx: (tx: Transaction) => Promise<TRes | null | undefined>;
  onForceLogout: (err?: string) => void;
  onRollback: (err?: string, succeededIds?: Set<string>, latestCash?: number) => void;
  onComplete: (succeededIds: Set<string>, serverResolvedCash: number | undefined) => void;
}): Promise<'FORCE_LOGOUT' | 'ROLLBACK' | 'COMPLETED'> {
  const succeededIds = new Set<string>();
  let serverResolvedCash: number | undefined = undefined;
  try {
    for (const dtx of params.directTxs) {
      const delRes = await params.deleteTx(dtx);
      if (delRes && (delRes.accountDeleted || delRes.sessionRevoked)) {
        params.onForceLogout(delRes.error);
        return 'FORCE_LOGOUT';
      }
      if (!delRes || !delRes.success) {
        params.onRollback(delRes?.error, succeededIds, serverResolvedCash);
        return 'ROLLBACK';
      }
      if (dtx.id) succeededIds.add(dtx.id);
      if (dtx.originalTxId) succeededIds.add(dtx.originalTxId);
      if (typeof delRes.walletCash === 'number' && !isNaN(delRes.walletCash)) {
        serverResolvedCash = delRes.walletCash;
      }
    }
    params.onComplete(succeededIds, serverResolvedCash);
    return 'COMPLETED';
  } catch {
    params.onRollback(undefined, succeededIds, serverResolvedCash);
    return 'ROLLBACK';
  }
}

export interface SurgicalVerificationRollbackParams {
  currentTxs: Transaction[];
  txAliases: Set<string>;
  prevTargetTx: Transaction | undefined;
  prevAffectedDebts: Map<string, Transaction>;
  currentContacts: Contact[];
  currentCash: number;
  walletCashDeltaApplied: number;
  walletCurrency: CurrencyCode;
  ownerUsername?: string;
}

/**
 * Surgically reverts ONLY a single failed verification transaction (and any debt rows
 * touched optimistically by that single settlement) + reverses ONLY its own wallet delta,
 * leaving all sibling transactions and balances intact.
 */
export function applySurgicalVerificationRollback(params: SurgicalVerificationRollbackParams): {
  transactions: Transaction[];
  contacts: Contact[];
  walletCash: number;
} {
  const {
    currentTxs,
    txAliases,
    prevTargetTx,
    prevAffectedDebts,
    currentContacts,
    currentCash,
    walletCashDeltaApplied,
    walletCurrency,
    ownerUsername,
  } = params;

  const updatedTxs = currentTxs.map((tx) => {
    if (!tx || !tx.id) return tx;
    const isTargetMatch =
      txAliases.has(tx.id) || Boolean(tx.originalTxId && txAliases.has(tx.originalTxId));
    if (isTargetMatch) {
      if (prevTargetTx) {
        return { ...prevTargetTx };
      }
      const reverted: Transaction = {
        ...tx,
        status: 'PENDING_APPROVAL',
        isImmutable: false,
      };
      delete reverted.confirmedBy;
      delete reverted.rejectedBy;
      delete reverted.canceledBy;
      delete reverted.rejectionReason;
      return reverted;
    }
    const prevDebt = prevAffectedDebts.get(tx.id);
    if (prevDebt) {
      return { ...prevDebt };
    }
    return tx;
  });

  const nextWalletCash =
    walletCashDeltaApplied !== 0
      ? Math.max(0, roundCurrencyAmount(currentCash - walletCashDeltaApplied, walletCurrency))
      : currentCash;

  const summary = recalculateAndSummarizeContacts(currentContacts, updatedTxs, ownerUsername);
  return {
    transactions: updatedTxs,
    contacts: summary.contacts,
    walletCash: nextWalletCash,
  };
}

export interface SurgicalEditRollbackParams {
  currentTxs: Transaction[];
  txAliases: Set<string>;
  prevTxsById: Map<string, Transaction>;
  currentContacts: Contact[];
  currentCash: number;
  walletCashDeltaApplied: number;
  walletCurrency: CurrencyCode;
  ownerUsername?: string;
}

/**
 * Surgically reverts ONLY a single failed edit/modification transaction + reverses ONLY
 * its own wallet delta, leaving all sibling concurrent edits and balances intact.
 */
export function applySurgicalEditRollback(params: SurgicalEditRollbackParams): {
  transactions: Transaction[];
  contacts: Contact[];
  walletCash: number;
} {
  const {
    currentTxs,
    txAliases,
    prevTxsById,
    currentContacts,
    currentCash,
    walletCashDeltaApplied,
    walletCurrency,
    ownerUsername,
  } = params;

  const matchedPrevIds = new Set<string>();
  const updatedTxs: Transaction[] = [];

  for (const tx of currentTxs) {
    if (!tx || !tx.id) {
      updatedTxs.push(tx);
      continue;
    }
    const isTargetMatch =
      txAliases.has(tx.id) || Boolean(tx.originalTxId && txAliases.has(tx.originalTxId));
    if (isTargetMatch) {
      const prev =
        prevTxsById.get(tx.id) ||
        (tx.originalTxId ? prevTxsById.get(tx.originalTxId) : undefined);
      if (prev) {
        matchedPrevIds.add(prev.id);
        updatedTxs.push({ ...prev });
      } else {
        updatedTxs.push(tx);
      }
    } else {
      updatedTxs.push(tx);
    }
  }

  for (const [prevId, prevTx] of prevTxsById.entries()) {
    if (!matchedPrevIds.has(prevId)) {
      updatedTxs.push({ ...prevTx });
    }
  }

  const nextWalletCash =
    Math.abs(walletCashDeltaApplied) > 0.0001
      ? Math.max(0, roundCurrencyAmount(currentCash - walletCashDeltaApplied, walletCurrency))
      : currentCash;

  const summary = recalculateAndSummarizeContacts(currentContacts, updatedTxs, ownerUsername);
  return {
    transactions: updatedTxs,
    contacts: summary.contacts,
    walletCash: nextWalletCash,
  };
}

/**
 * Determines whether a bilateral transaction should retain a locally finalized status
 * when the authoritative server copy is still PENDING_APPROVAL.
 * Only permitted while that exact transaction is actively queued/in-flight for verification.
 */
export function shouldBilateralTxKeepLocalFinalStatus(params: {
  isBilateralServerTx: boolean;
  stFinal: boolean;
  localFinal: boolean;
  isActivelyVerifyingInFlight: boolean;
}): boolean {
  const { isBilateralServerTx, stFinal, localFinal, isActivelyVerifyingInFlight } = params;
  if (!stFinal && localFinal) {
    if (!isBilateralServerTx) return true;
    return isActivelyVerifyingInFlight;
  }
  return false;
}

export interface SurgicalSettlementRollbackParams {
  currentTxs: Transaction[];
  txAliases: Set<string>;
  prevTxsById: Map<string, Transaction>;
  removeTxIds?: Set<string>;
  currentContacts: Contact[];
  currentCash: number;
  walletCashDeltaApplied: number;
  walletCurrency: CurrencyCode;
  ownerUsername?: string;
}

/**
 * Surgically reverts ONLY the failed settlement / multi-debt / netting / waiver mutation
 * and reverses ONLY its own walletCashDeltaApplied, leaving all sibling concurrent transactions untouched.
 */
export function applySurgicalSettlementRollback(params: SurgicalSettlementRollbackParams): {
  transactions: Transaction[];
  contacts: Contact[];
  walletCash: number;
} {
  const {
    currentTxs,
    txAliases,
    prevTxsById,
    removeTxIds,
    currentContacts,
    currentCash,
    walletCashDeltaApplied,
    walletCurrency,
    ownerUsername,
  } = params;

  const restoredPrevIds = new Set<string>();
  const updatedTxs: Transaction[] = [];

  for (const tx of currentTxs) {
    if (!tx || !tx.id) {
      updatedTxs.push(tx);
      continue;
    }
    if (removeTxIds && (removeTxIds.has(tx.id) || (tx.originalTxId && removeTxIds.has(tx.originalTxId)))) {
      continue;
    }
    const isTargetMatch =
      txAliases.has(tx.id) || Boolean(tx.originalTxId && txAliases.has(tx.originalTxId));
    if (isTargetMatch) {
      const prev =
        prevTxsById.get(tx.id) ||
        (tx.originalTxId ? prevTxsById.get(tx.originalTxId) : undefined);
      if (prev) {
        restoredPrevIds.add(prev.id);
        updatedTxs.push({ ...prev });
      } else {
        updatedTxs.push(tx);
      }
    } else {
      updatedTxs.push(tx);
    }
  }

  for (const [prevId, prevTx] of prevTxsById.entries()) {
    if (!restoredPrevIds.has(prevId)) {
      updatedTxs.push({ ...prevTx });
    }
  }

  const nextWalletCash =
    Math.abs(walletCashDeltaApplied) > 0.0001
      ? Math.max(0, roundCurrencyAmount(currentCash - walletCashDeltaApplied, walletCurrency))
      : currentCash;

  const summary = recalculateAndSummarizeContacts(currentContacts, updatedTxs, ownerUsername);
  return {
    transactions: updatedTxs,
    contacts: summary.contacts,
    walletCash: nextWalletCash,
  };
}

export interface SurgicalExtensionRollbackParams {
  currentTxs: Transaction[];
  txAliases: Set<string>;
  prevTxsById: Map<string, Transaction>;
  currentContacts: Contact[];
  ownerUsername?: string;
}

/**
 * Surgically reverts ONLY a failed due-date extension mutation while preserving all sibling transactions.
 */
export function applySurgicalExtensionRollback(params: SurgicalExtensionRollbackParams): {
  transactions: Transaction[];
  contacts: Contact[];
} {
  const { currentTxs, txAliases, prevTxsById, currentContacts, ownerUsername } = params;
  const restoredPrevIds = new Set<string>();
  const updatedTxs = currentTxs.map((tx) => {
    if (!tx || !tx.id) return tx;
    const isTargetMatch =
      txAliases.has(tx.id) || Boolean(tx.originalTxId && txAliases.has(tx.originalTxId));
    if (!isTargetMatch) return tx;
    const prev =
      prevTxsById.get(tx.id) ||
      (tx.originalTxId ? prevTxsById.get(tx.originalTxId) : undefined);
    if (prev) {
      restoredPrevIds.add(prev.id);
      return { ...prev };
    }
    return tx;
  });

  for (const [prevId, prevTx] of prevTxsById.entries()) {
    if (!restoredPrevIds.has(prevId)) {
      updatedTxs.push({ ...prevTx });
    }
  }

  const summary = recalculateAndSummarizeContacts(currentContacts, updatedTxs, ownerUsername);
  return {
    transactions: updatedTxs,
    contacts: summary.contacts,
  };
}

export interface SurgicalDeleteRollbackParams {
  currentTxs: Transaction[];
  prevTxsById: Map<string, Transaction>;
  currentContacts: Contact[];
  currentCash: number;
  walletCashDeltaApplied: number;
  walletCurrency: CurrencyCode;
  ownerUsername?: string;
}

/**
 * Surgically restores deleted transaction(s) from prevTxsById and reverses ONLY the delete's
 * walletCashDeltaApplied, preserving any concurrent sibling additions/edits/settlements.
 */
export function applySurgicalDeleteRollback(params: SurgicalDeleteRollbackParams): {
  transactions: Transaction[];
  contacts: Contact[];
  walletCash: number;
} {
  const {
    currentTxs,
    prevTxsById,
    currentContacts,
    currentCash,
    walletCashDeltaApplied,
    walletCurrency,
    ownerUsername,
  } = params;

  const existingIds = new Set<string>(currentTxs.map((t) => t?.id).filter(Boolean) as string[]);
  const restoredTxs: Transaction[] = [...currentTxs];
  const missingRestores: Transaction[] = [];
  for (const [prevId, prevTx] of prevTxsById.entries()) {
    if (!existingIds.has(prevId)) {
      missingRestores.push({ ...prevTx });
    }
  }
  const updatedTxs = [...missingRestores, ...restoredTxs];

  const nextWalletCash =
    Math.abs(walletCashDeltaApplied) > 0.0001
      ? Math.max(0, roundCurrencyAmount(currentCash - walletCashDeltaApplied, walletCurrency))
      : currentCash;

  const summary = recalculateAndSummarizeContacts(currentContacts, updatedTxs, ownerUsername);
  return {
    transactions: updatedTxs,
    contacts: summary.contacts,
    walletCash: nextWalletCash,
  };
}
