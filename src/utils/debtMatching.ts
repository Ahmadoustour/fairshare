import { Contact, Transaction, CurrencyCode } from '../types';
import { convertToBase, convertFromBase, convertBetweenCurrencies, convertForTransaction, FixedRateTxContext, roundCurrencyAmount } from './currencyRates';

export function cleanUsername(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/@+$/, '');
}

/**
 * Checks whether a given target name/username/identifier matches the current user's unique username,
 * email, email prefix, or user ID (case-insensitive, ignoring leading/trailing '@').
 * Note: Account display name (name) is intentionally allowed, so a user can have contacts
 * who happen to share the same first/display name (e.g. Ahmad having a friend named Ahmad).
 */
export function isSelfUsername(
  targetName?: string | null,
  userOrAccount?: {
    name?: string | null;
    username?: string | null;
    email?: string | null;
    id?: string | null;
  } | null,
  fallbackAccount?: {
    name?: string | null;
    username?: string | null;
    email?: string | null;
    id?: string | null;
  } | null
): boolean {
  if (!targetName) return false;
  const cleanTarget = String(targetName).trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
  if (!cleanTarget) return false;

  const candidates = [userOrAccount, fallbackAccount].filter(Boolean);
  for (const c of candidates) {
    if (!c) continue;
    const username = String(c.username || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
    const email = String(c.email || '').trim().toLowerCase();
    const emailPrefix = email.includes('@') ? email.split('@')[0].trim().toLowerCase() : '';
    const id = String(c.id || '').trim().toLowerCase();

    if (username && cleanTarget === username) return true;
    if (email && cleanTarget === email) return true;
    if (emailPrefix && cleanTarget === emailPrefix) return true;
    if (id && cleanTarget === id) return true;
  }
  return false;
}

export const isSelfAccountName = isSelfUsername;

export function isContactOnline(c: any): boolean {
  if (!c || typeof c !== 'object') return false;
  return true;
}

/**
 * Checks whether a contact is a verified online friend (linked to a registered account on the server).
 * Strictly excludes local contacts created in online mode (c.isOnlineLocal === true).
 */
export function isFriendContact(c: any): boolean {
  if (!c || typeof c !== 'object') return false;
  if (c.isFriend === false) return false;
  if (c.isOnlineLocal === true) return false;
  const id = String(c.id || '');
  if (id.startsWith('c-online-local-') || id.startsWith('c-local-') || (id.startsWith('c-') && !id.startsWith('c-online-'))) {
    return false;
  }
  if (c.isFriend === true) return true;
  if (c.isOnlineVerified === true && !c.isOnlineLocal) return true;
  if (id.startsWith('c-online-') && !id.startsWith('c-online-local-')) return true;
  if (c.username && !c.isOnlineLocal && c.isFriend !== false) return true;
  if (c.name && String(c.name).trim().startsWith('@') && !c.isOnlineLocal && c.isFriend !== false) return true;
  return false;
}

/**
 * Checks whether a contact is a local contact (personal contact entry, not a server-verified friend).
 * Includes personal local contacts in online mode.
 */
export function isLocalContact(c: any): boolean {
  if (!c || typeof c !== 'object') return false;
  return !isFriendContact(c);
}

let fallbackUuidCounter = 0;

export function generateSecureIdSuffix(length = 6): string {
  const safeLen = Math.max(1, Math.min(32, Math.floor(length)));
  try {
    const gCrypto = typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined;
    if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(Math.ceil(safeLen / 2) + 2);
      gCrypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, safeLen);
    }
  } catch {}
  fallbackUuidCounter = (fallbackUuidCounter + 1) >>> 0;
  return `${Date.now().toString(36)}${fallbackUuidCounter.toString(36)}`.slice(-safeLen);
}

export function getSecureRandomInt(minInclusive: number, maxExclusive: number): number {
  const min = Math.ceil(minInclusive);
  const max = Math.floor(maxExclusive);
  const span = Math.max(1, max - min);
  try {
    const gCrypto = typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined;
    if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      const limit = Math.floor(0x100000000 / span) * span;
      let val = 0;
      do {
        gCrypto.getRandomValues(buf);
        val = buf[0];
      } while (val >= limit);
      return min + (val % span);
    }
  } catch {}
  fallbackUuidCounter = (fallbackUuidCounter + 1) >>> 0;
  return min + ((Date.now() + fallbackUuidCounter) % span);
}

export function createUuidV4(): string {
  try {
    const gCrypto = typeof globalThis !== 'undefined' ? (globalThis as any).crypto : undefined;
    if (gCrypto && typeof gCrypto.randomUUID === 'function') {
      return gCrypto.randomUUID();
    }
    if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      gCrypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {}
  fallbackUuidCounter = (fallbackUuidCounter + 1) >>> 0;
  const seed = (Date.now().toString(16).padStart(12, '0') + fallbackUuidCounter.toString(16).padStart(20, '0')).slice(-32);
  return `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-8${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
}

/**
 * Generates a cryptographically random, non-sequential, globally unique transaction ID.
 */
export function generateRandomTransactionId(
  prefix: 'tx' | 'tx-settle' | 'tx-waiver' | 'tx_mirror' | 'tx_netting' = 'tx',
  existingIds?: Iterable<string>
): string {
  const existingSet = new Set<string>();
  if (existingIds) {
    for (const id of existingIds) {
      if (id) existingSet.add(String(id).trim().toLowerCase());
    }
  }
  const normalizedPrefix = prefix === 'tx_mirror' ? 'tx_mirror_' : prefix === 'tx_netting' ? 'tx_netting_' : `${prefix}-`;
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `${normalizedPrefix}${createUuidV4()}`;
    if (!existingSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${normalizedPrefix}${createUuidV4()}-${createUuidV4().slice(0, 8)}`;
}

/**
 * Generates a cryptographically random, non-sequential, globally unique user/account ID.
 */
export function generateRandomAccountId(
  prefix: 'usr' | 'acc' | 'acc_sub' = 'usr',
  existingIds?: Iterable<string>
): string {
  const existingSet = new Set<string>();
  if (existingIds) {
    for (const id of existingIds) {
      if (id) existingSet.add(String(id).trim().toLowerCase());
    }
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `${prefix}-${createUuidV4()}`;
    if (!existingSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${prefix}-${createUuidV4()}-${createUuidV4().slice(0, 8)}`;
}

/**
 * Generates a cryptographically random, non-sequential, globally unique local contact ID.
 * Never uses sequential counters or timestamps and verifies against any known existing/deleted IDs.
 */
export function generateRandomLocalContactId(existingIds?: Iterable<string>): string {
  const existingSet = new Set<string>();
  if (existingIds) {
    for (const id of existingIds) {
      if (id) existingSet.add(String(id).trim().toLowerCase());
    }
  }

  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `c-online-local-${createUuidV4()}`;
    if (!existingSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `c-online-local-${createUuidV4()}-${createUuidV4().slice(0, 8)}`;
}

/**
 * Generates a cryptographically random, non-sequential, globally unique friend contact ID
 * prefixed with `c-online-friend-` to strictly differentiate Friends from Local Contacts (`c-online-local-`).
 */
export function generateRandomFriendContactId(existingIds?: Iterable<string>): string {
  const existingSet = new Set<string>();
  if (existingIds) {
    for (const id of existingIds) {
      if (id) existingSet.add(String(id).trim().toLowerCase());
    }
  }

  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `c-online-friend-${createUuidV4()}`;
    if (!existingSet.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `c-online-friend-${createUuidV4()}-${createUuidV4().slice(0, 8)}`;
}

/**
 * Checks whether a transaction is permanently locked as part of an audit trail
 * (either counterparty deleted their account or was mutually unfriended).
 */
export function isTransactionImmutableHistoryRecord(tx?: Transaction | null): boolean {
  if (!tx) return false;
  return Boolean(tx.isDeletedPeerSnapshot || tx.isFormerFriendTx);
}

/**
 * Resolves the safe display name for a transaction's counterparty, respecting deleted-account snapshots.
 */
export function getTransactionCounterpartyDisplayName(
  tx: Transaction,
  isArabic: boolean = true
): string {
  if (tx?.isDeletedPeerSnapshot) {
    const label = isArabic ? 'الحساب محذوف' : 'Deleted Account';
    const cleanDeleted = cleanUsername(
      tx.deletedPeerUsername ||
        (tx.contactName &&
        !['حساب محذوف', 'الحساب محذوف', 'deleted account'].includes(cleanUsername(tx.contactName))
          ? tx.contactName
          : '')
    );
    if (cleanDeleted) {
      return `@${cleanDeleted} (${label})`;
    }
    return tx.deletedPeerDisplayLabel || (isArabic ? 'الحساب محذوف' : 'Deleted Account');
  }
  return tx?.contactName || '';
}

function getTxPeerUserIdForContactMatch(
  tx: Transaction,
  myUserId?: string | null,
  myUsername?: string | null
): string {
  if (tx.deletedPeerUserId) return String(tx.deletedPeerUserId).trim().toLowerCase();
  if (tx.formerFriendPeerUserId) return String(tx.formerFriendPeerUserId).trim().toLowerCase();
  const sId = String(tx.senderUserId || '').trim().toLowerCase();
  const tId = String(tx.targetUserId || '').trim().toLowerCase();
  const myIdLow = String(myUserId || '').trim().toLowerCase();
  if (myIdLow) {
    if (sId === myIdLow && tId && tId !== myIdLow) return tId;
    if (tId === myIdLow && sId && sId !== myIdLow) return sId;
  }
  const sUser = cleanUsername(tx.senderUsername);
  const tUser = cleanUsername(tx.targetUsername);
  const myUserClean = cleanUsername(myUsername);
  if (myUserClean) {
    if (sUser === myUserClean && tId) return tId;
    if (tUser === myUserClean && sId) return sId;
  }
  return '';
}

export function isTransactionOnline(tx: any): boolean {
  if (!tx || typeof tx !== 'object') return false;
  return true;
}

export function hasTransactionDueDate(tx: Partial<Transaction> | null | undefined): boolean {
  return Boolean(tx && typeof tx.dueDate === 'string' && tx.dueDate.trim().length > 0);
}

/**
 * Classifies whether a transaction is an Income or Expense cashflow
 * (covering direct contact cashflows, bilateral friend cashflow requests,
 * requestCashflowKind fallbacks, and legacy direct cashflow records).
 */
export function getTransactionCashflowKind(
  tx: Partial<Transaction> | null | undefined
): 'INCOME' | 'EXPENSE' | null {
  if (!tx || typeof tx !== 'object') return null;
  if (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME') return 'INCOME';
  if (tx.flowType === 'EXPENSE' || tx.requestCashflowKind === 'EXPENSE') return 'EXPENSE';
  if (
    (Boolean(tx.isDirectCashflow) || Boolean(tx.isRequestCashflow)) &&
    tx.flowType !== 'YOU_PAID_THEM' &&
    tx.flowType !== 'THEY_GAVE_YOU' &&
    !tx.isDirectDebt
  ) {
    const signed = Number(tx.signedAmount || 0);
    if (signed > 0) return 'INCOME';
    if (signed < 0) return 'EXPENSE';
  }
  return null;
}

/**
 * Returns true if the transaction is a regular debt obligation (not a cashflow expense/income).
 */
export function isDebtTransaction(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  return getTransactionCashflowKind(tx) === null && !tx.isDirectCashflow && !tx.isRequestCashflow;
}

/**
 * Returns true if the transaction has been rejected or cancelled (including CANCELLED status, canceledBy, or rejectedBy when not CONFIRMED/SETTLED).
 */
export function isCancelledOrRejectedTransaction(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  const st = String(tx.status || '').toUpperCase();
  return Boolean(
    st === 'REJECTED' ||
    st === 'CANCELLED' ||
    Boolean(tx.canceledBy) ||
    (Boolean(tx.rejectedBy) && st !== 'CONFIRMED' && st !== 'SETTLED')
  );
}

/**
 * Returns true if the transaction is a peer request / bilateral friend debt / settlement transaction
 * (as opposed to a direct local cashflow or direct personal-contact debt).
 */
export function isRequestOrBilateralTransaction(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  if (
    Boolean(tx.isRequestCashflow) ||
    Boolean(tx.requestCashflowKind) ||
    isSettlementTransaction(tx)
  ) {
    return true;
  }
  const cIdLow = String(tx.contactId || '').trim().toLowerCase();
  const isExplicitLocalContact =
    cIdLow.startsWith('c-online-local-') || cIdLow.startsWith('c-local-');
  const hasExplicitPeerIdentity = Boolean(
    tx.targetUsername ||
    tx.senderUsername ||
    tx.targetUserId ||
    tx.senderUserId ||
    String(tx.id || '').startsWith('tx_mirror_') ||
    String(tx.originalTxId || '').startsWith('tx_mirror_') ||
    cIdLow.startsWith('c-online-friend-')
  );
  if (hasExplicitPeerIdentity) {
    return true;
  }
  if (
    !tx.isDirectDebt &&
    !tx.isDirectCashflow &&
    !isExplicitLocalContact &&
    String(tx.contactName || '').trim().startsWith('@')
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true if the transaction is a direct transaction (direct cashflow or direct debt)
 * rather than a peer request, bilateral debt, settlement, or immutable historical snapshot.
 */
export function isDirectTransactionEntity(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  if (isTransactionImmutableHistoryRecord(tx as Transaction)) return false;
  return !isRequestOrBilateralTransaction(tx);
}

/**
 * Returns true if the transaction is an immediate/confirmed undated Expense or Income
 * (both Direct Contacts and Mutual Friend Requests, excluding pending/rejected/cancelled drafts).
 */
export function isUndatedConfirmedCashflow(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  const st = String(tx.status || '').toUpperCase();
  if (st === 'REJECTED' || st === 'CANCELLED' || st === 'PENDING_APPROVAL' || st === 'PENDING' || Boolean(tx.canceledBy)) {
    return false;
  }
  if (hasTransactionDueDate(tx)) return false;
  return getTransactionCashflowKind(tx) !== null || (Boolean(tx.isDirectCashflow) && !tx.isDirectDebt);
}

/**
 * Canonical settlement classifier across filters, cards, contacts, archive, receipts, and server sync:
 * - Rejected, cancelled, and pending requests are NEVER settled.
 * - All confirmed/direct undated Expenses & Income (both Friends & Contacts) ALWAYS classify as SETTLED.
 * - Debts and dated expenses/income classify as settled only when `settled === true` or `remainingAmount <= 0`.
 */
export function isTransactionSettled(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  const st = String(tx.status || '').toUpperCase();
  if (st === 'REJECTED' || st === 'CANCELLED' || st === 'PENDING_APPROVAL' || st === 'PENDING' || Boolean(tx.canceledBy)) {
    return false;
  }
  if (isUndatedConfirmedCashflow(tx)) return true;
  if (tx.settled === true) return true;
  if (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0) return true;
  return false;
}

/**
 * Canonical unsettled classifier:
 * - Excludes pending, rejected, and cancelled transactions.
 * - Returns true strictly for confirmed/active debts or dated cashflows that are not yet settled.
 */
export function isTransactionUnsettled(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx || typeof tx !== 'object') return false;
  const st = String(tx.status || '').toUpperCase();
  if (st === 'REJECTED' || st === 'CANCELLED' || st === 'PENDING_APPROVAL' || st === 'PENDING' || Boolean(tx.canceledBy)) {
    return false;
  }
  return !isTransactionSettled(tx);
}

/**
 * Checks whether a given transaction belongs to / is associated with a specific contact,
 * accounting for contact ID, contact names, usernames, and bilateral sender/target roles.
 */
export function isTransactionForContact(
  tx: Transaction,
  contact: Contact,
  myUsername?: string | null,
  myId?: string | null
): boolean {
  if (!tx || !contact) return false;
  // Frozen deleted-account snapshots NEVER associate with any active friend or local contact
  // (prevents 100% of collisions if a new user re-registers the old username).
  if (tx.isDeletedPeerSnapshot) return false;
  // Former-friend archived transactions remain isolated in Archive until explicitly restored by exact peer userId
  if (tx.isFormerFriendTx) return false;

  const isDated = hasTransactionDueDate(tx);
  if (!isDated && (getTransactionCashflowKind(tx) !== null || Boolean(tx.isDirectCashflow))) return false;

  const cName = cleanUsername(contact.name);
  const cUsername = cleanUsername(contact.username);
  const cId = String(contact.id || '').trim().toLowerCase();
  const cUserId = String(contact.userId || '').trim().toLowerCase();

  // Ignore self-account generic placeholders
  const isGenericContactName = cName === 'حسابي' || cName === 'my account' || cName === 'حساب جديد';

  const contactIsExplicitFriend = Boolean(
    contact.isFriend === true ||
    (cId.startsWith('c-online-') && !cId.startsWith('c-online-local-') && !cId.startsWith('c-local-'))
  );
  const contactIsFriend = isFriendContact(contact);
  const contactIsExplicitLocal = Boolean(
    contact.isOnlineLocal === true ||
    contact.isFriend === false ||
    cId.startsWith('c-online-local-') ||
    cId.startsWith('c-local-')
  );
  const txCIdLow = String(tx.contactId || '').trim().toLowerCase();
  const txIsDirectLocal = Boolean(
    tx.isDirectDebt ||
    (tx.isDirectCashflow && !tx.isRequestCashflow) ||
    txCIdLow.startsWith('c-online-local-') ||
    txCIdLow.startsWith('c-local-')
  );
  const txIsPeerRequest = Boolean(
    tx.isRequestCashflow ||
    Boolean(tx.targetUsername) ||
    (txCIdLow.startsWith('c-online-') && !txCIdLow.startsWith('c-online-local-'))
  );

  // UserId safety guard for friend contacts: if both carry explicit userIds and they differ, never match
  const txPeerUid = getTxPeerUserIdForContactMatch(tx, myId, myUsername);
  if (contactIsFriend && cUserId && txPeerUid && cUserId !== txPeerUid) {
    return false;
  }

  // 1. Authoritative direct contact ID match:
  // - Honor exact matching contactId unless there is an explicit Friend<->Local class mismatch.
  // - For local contacts or local txs with different IDs: never fall back to name matching (same-name isolation).
  // - For verified friends whose ID changed (e.g. re-friending with new UUIDv4): fall through to userId / username matching.
  if (cId && txCIdLow) {
    if (txCIdLow === cId) {
      if (contactIsExplicitFriend && txIsDirectLocal) return false;
      if (contactIsExplicitLocal && txIsPeerRequest) return false;
      return true;
    }
    if (contactIsExplicitLocal || txIsDirectLocal) return false;
  }

  if (contactIsFriend && txIsDirectLocal) return false;
  if (contactIsExplicitLocal && txIsPeerRequest) return false;

  // If both friend contact and peer tx carry matching userId, return true directly!
  if (contactIsFriend && cUserId && txPeerUid && cUserId === txPeerUid) {
    return true;
  }

  // Extract contact peer handle ONLY from legacy IDs ('c-online-<username>' or 'cnt_peer_<username>'),
  // never from random UUID IDs ('c-online-friend-<uuid>' or 'c-online-local-<uuid>')
  let peerFromContactId = '';
  if (
    cId.startsWith('c-online-') &&
    !cId.startsWith('c-online-local-') &&
    !cId.startsWith('c-online-friend-')
  ) {
    peerFromContactId = cleanUsername(cId.replace('c-online-', ''));
  } else if (cId.startsWith('cnt_peer_')) {
    peerFromContactId = cleanUsername(cId.replace('cnt_peer_', ''));
  }

  // Sanitize myUsername so generic account names are ignored
  let myUser = cleanUsername(myUsername);
  if (myUser === 'حسابي' || myUser === 'my account' || myUser === 'حساب جديد') {
    myUser = '';
  }
  const myUserId = String(myId || '').trim().toLowerCase();

  // 2. Extract transaction participant usernames
  const senderClean = cleanUsername(tx.senderUsername);
  const targetClean = cleanUsername(tx.targetUsername);
  const contactNameClean = cleanUsername(tx.contactName);
  const isGenericTxContactName = contactNameClean === 'حسابي' || contactNameClean === 'my account' || contactNameClean === 'حساب جديد';

  // Direct username match if contact has username
  if (cUsername) {
    if (senderClean && senderClean === cUsername) return true;
    if (targetClean && targetClean === cUsername) return true;
  }

  if (peerFromContactId) {
    if (senderClean && senderClean === peerFromContactId) return true;
    if (targetClean && targetClean === peerFromContactId) return true;
    if (!isGenericTxContactName && contactNameClean && contactNameClean === peerFromContactId) return true;
  }

  const isSenderMe = Boolean((myUser && senderClean === myUser) || (myUserId && String(tx.senderUserId).toLowerCase() === myUserId));
  const isTargetMe = Boolean((myUser && targetClean === myUser) || (myUserId && String(tx.targetUserId).toLowerCase() === myUserId));

  // Determine who the counterparty is from the current user's perspective
  let counterpartyUser = '';
  if (isSenderMe && targetClean) {
    counterpartyUser = targetClean;
  } else if (isTargetMe && senderClean) {
    counterpartyUser = senderClean;
  } else if (senderClean && myUser && senderClean !== myUser) {
    counterpartyUser = senderClean;
  } else if (targetClean && myUser && targetClean !== myUser) {
    counterpartyUser = targetClean;
  } else if (contactNameClean && !isGenericTxContactName && myUser && contactNameClean !== myUser) {
    counterpartyUser = contactNameClean;
  }

  const matchCandidate = (candidate: string): boolean => {
    if (!candidate) return false;
    if (peerFromContactId && peerFromContactId === candidate) {
      return true;
    }
    if (cUsername && cUsername === candidate) {
      return true;
    }
    if (!isGenericContactName && cName && cName === candidate) {
      return true;
    }
    return false;
  };

  if (counterpartyUser && matchCandidate(counterpartyUser)) return true;
  if (!isGenericTxContactName && contactNameClean && matchCandidate(contactNameClean)) return true;
  if (senderClean && (!myUser || senderClean !== myUser) && matchCandidate(senderClean)) return true;
  if (targetClean && (!myUser || targetClean !== myUser) && matchCandidate(targetClean)) return true;

  // Fallback: If contact name matches contactName from tx exactly (and not generic)
  if (!isGenericTxContactName && !isGenericContactName && contactNameClean && cName && contactNameClean === cName) {
    return true;
  }

  return false;
}

/**
 * Checks whether ANY transaction (including direct expenses, revenues/incomes, settlements, and debts)
 * is associated with a given contact.
 */
export function isTransactionAssociatedWithContact(
  tx: Transaction,
  contact: Contact,
  myUsername?: string | null,
  myId?: string | null
): boolean {
  if (!tx || !contact) return false;
  if (tx.isDeletedPeerSnapshot) return false;
  if (tx.isFormerFriendTx) return false;

  const cId = String(contact.id || '').trim().toLowerCase();
  const txContactId = String(tx.contactId || '').trim().toLowerCase();
  const cUserId = String(contact.userId || '').trim().toLowerCase();

  const cName = cleanUsername(contact.name);
  const cUsername = cleanUsername(contact.username);
  const txCName = cleanUsername(tx.contactName);

  let myUser = cleanUsername(myUsername);
  if (myUser === 'حسابي' || myUser === 'my account' || myUser === 'حساب جديد') {
    myUser = '';
  }
  if (myUser && (cName === myUser || cUsername === myUser)) {
    return false;
  }

  const txIsDirectLocal = Boolean(
    tx.isDirectDebt ||
    (tx.isDirectCashflow && !tx.isRequestCashflow) ||
    txContactId.startsWith('c-online-local-') ||
    txContactId.startsWith('c-local-')
  );
  const txIsPeerRequest = Boolean(
    tx.isRequestCashflow ||
    Boolean(tx.targetUsername) ||
    (txContactId.startsWith('c-online-') && !txContactId.startsWith('c-online-local-'))
  );
  const contactIsExplicitFriend = Boolean(
    contact.isFriend === true ||
    (cId.startsWith('c-online-') && !cId.startsWith('c-online-local-') && !cId.startsWith('c-local-'))
  );
  const contactIsExplicitLocal = Boolean(
    contact.isOnlineLocal === true ||
    contact.isFriend === false ||
    cId.startsWith('c-online-local-') ||
    cId.startsWith('c-local-')
  );

  const txPeerUid = getTxPeerUserIdForContactMatch(tx, myId, myUsername);
  if (isFriendContact(contact) && cUserId && txPeerUid && cUserId !== txPeerUid) {
    return false;
  }

  // 1. Direct contact ID match: honor exact matching contactId unless explicit Friend<->Local class mismatch
  if (cId && txContactId) {
    if (cId === txContactId) {
      if (contactIsExplicitFriend && txIsDirectLocal) return false;
      if (contactIsExplicitLocal && txIsPeerRequest) return false;
      return true;
    }
    if (contactIsExplicitLocal || txIsDirectLocal) return false;
  }

  if (isFriendContact(contact) && txIsDirectLocal) return false;
  if (contactIsExplicitLocal && txIsPeerRequest) return false;

  if (isFriendContact(contact) && cUserId && txPeerUid && cUserId === txPeerUid) {
    return true;
  }

  // A local contact must never match bilateral online transactions created between registered peer users unless explicitly linked by contactId
  if (
    isLocalContact(contact) &&
    !txContactId &&
    (tx.targetUsername || (tx.senderUsername && myUser && cleanUsername(tx.senderUsername) !== myUser))
  ) {
    return false;
  }

  // 2. Name matches
  if (cName && txCName && cName === txCName) {
    return true;
  }
  if (!isLocalContact(contact) && cUsername && txCName && cUsername === txCName) {
    return true;
  }

  // 3. Sender / Target role matches (from current user's perspective)
  const senderClean = cleanUsername(tx.senderUsername);
  const targetClean = cleanUsername(tx.targetUsername);
  const isSenderMe = Boolean(myUser && senderClean === myUser);
  const isTargetMe = Boolean(myUser && targetClean === myUser);

  if (isSenderMe && targetClean) {
    if (cUsername && targetClean === cUsername) return true;
    if (cName && targetClean === cName) return true;
  } else if (isTargetMe && senderClean) {
    if (cUsername && senderClean === cUsername) return true;
    if (cName && senderClean === cName) return true;
  }

  // Also match peer extracted from legacy contact ID if online (never from UUID IDs)
  if (
    cId.startsWith('c-online-') &&
    !cId.startsWith('c-online-local-') &&
    !cId.startsWith('c-online-friend-')
  ) {
    const peer = cleanUsername(cId.replace('c-online-', ''));
    if (peer && (senderClean === peer || targetClean === peer || txCName === peer)) {
      return true;
    }
  }

  return isTransactionForContact(tx, contact, myUsername, myId);
}

/**
 * Normalizes the signed amount of a transaction from the perspective of the current user.
 * - Negative signedAmount (< 0) in FairShare means: You lent / gave money (people owe you / OWES_YOU).
 * - Positive signedAmount (> 0) in FairShare means: You borrowed / received money (you owe people / YOU_OWE).
 */
export function getNormalizedSignedAmount(
  tx: Transaction,
  myUsername?: string | null
): number {
  const rawAmt = Number(tx.signedAmount || 0);
  if (isNaN(rawAmt) || rawAmt === 0) return 0;

  if (tx.isDeletedPeerSnapshot) {
    return rawAmt;
  }

  let myUser = cleanUsername(myUsername);
  if (myUser === 'حسابي' || myUser === 'my account' || myUser === 'حساب جديد') {
    myUser = '';
  }

  const isMirror = Boolean(tx.id && tx.id.startsWith('tx_mirror_'));
  const senderClean = cleanUsername(tx.senderUsername);
  const targetClean = cleanUsername(tx.targetUsername);
  const contactNameClean = cleanUsername(tx.contactName);

  if (!myUser) {
    return rawAmt;
  }

  const isSenderMe = senderClean === myUser;
  const isTargetMe = targetClean === myUser;

  if (isSenderMe && !isTargetMe) {
    // Current user is the sender/creator of this debt
    // If it's a mirror copy, it was inverted for the recipient, so invert back for the sender
    return isMirror ? -rawAmt : rawAmt;
  }

  if (isTargetMe && !isSenderMe) {
    // Current user is the recipient/target of this debt
    // If it's NOT a mirror copy (i.e. original sender copy), invert for recipient
    return isMirror ? rawAmt : -rawAmt;
  }

  // Fallback: If tx.contactName is myUser, current user was the counterparty
  if (contactNameClean && contactNameClean === myUser) {
    return isMirror ? rawAmt : -rawAmt;
  }

  return rawAmt;
}

/**
 * Calculates net debt position for a contact strictly from confirmed active debt transactions.
 */
export function calculateContactDebtMetrics(
  contact: Contact,
  transactions: Transaction[],
  myUsername?: string | null,
  myId?: string | null
): { netBalanceUSD: number; totalGivenUSD: number; totalPaidUSD: number } {
  const myUser = cleanUsername(myUsername);
  const seenKeys = new Set<string>();

  let net = 0;
  let given = 0;
  let paid = 0;

  for (const t of transactions) {
    if (!t || isTransactionSettled(t)) continue;
    if (isCancelledOrRejectedTransaction(t) || t.status === 'PENDING_APPROVAL' || t.status === 'PENDING') continue;

    const cfKind = getTransactionCashflowKind(t);
    const isDated = hasTransactionDueDate(t);
    const isDatedExpense = cfKind === 'EXPENSE' && isDated;
    const isDatedIncome = cfKind === 'INCOME' && isDated;
    const isRegularDebt = isDebtTransaction(t);

    if (!isRegularDebt && !isDatedExpense && !isDatedIncome) continue;

    // Strict Settlement Exclusion Shield:
    // A settlement transaction is a repayment receipt / cashflow event, NEVER an outstanding active debt!
    const isSettlement = Boolean(
      t.debtTransactionId ||
      t.id?.startsWith('tx-settle-') ||
      (t.originalTxId && t.originalTxId.startsWith('tx-settle-')) ||
      t.subType === 'SETTLEMENT' ||
      (t.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب/i.test(t.note))
    );
    if (isSettlement) continue;

    if (!isTransactionForContact(t, contact, myUser, myId)) continue;

    const canonicalKey = t.originalTxId || t.id;
    if (!canonicalKey || seenKeys.has(canonicalKey)) continue;
    seenKeys.add(canonicalKey);

    const normSigned = isDatedExpense
      ? 1 // You owe
      : isDatedIncome
      ? -1 // They owe you
      : getNormalizedSignedAmount(t, myUser);

    const curr = t.originalCurrency || 'USD';
    const baseAmt = Math.abs(
      t.originalAmount !== undefined ? t.originalAmount : convertForTransaction(t, Math.abs(t.signedAmount || 0), 'USD', curr)
    );
    const effAmt = t.remainingAmount !== undefined
      ? convertForTransaction(t, Math.max(0, t.remainingAmount), curr, 'USD')
      : convertForTransaction(t, baseAmt, curr, 'USD');

    if (normSigned > 0) {
      // You owe them
      net += effAmt;
      given += effAmt;
    } else {
      // They owe you
      net -= effAmt;
      paid += effAmt;
    }
  }

  return {
    netBalanceUSD: Math.round(net * 100) / 100,
    totalGivenUSD: Math.round(given * 100) / 100,
    totalPaidUSD: Math.round(paid * 100) / 100,
  };
}

/**
 * Checks whether two transaction representations refer to the exact same underlying debt,
 * handling cross-ledger reflections, mirror IDs, and originalTxId links.
 */
export function isSameDebt(a: any, b: any): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.originalTxId && b.id && a.originalTxId === b.id) return true;
  if (b.originalTxId && a.id && b.originalTxId === a.id) return true;
  if (a.originalTxId && b.originalTxId && a.originalTxId === b.originalTxId) return true;
  return false;
}

export function getRepaymentCreditInDebtCurrency(
  rep: {
    amount?: number;
    paidAmount?: number;
    paymentCurrency?: CurrencyCode | string;
    debtCurrency?: CurrencyCode | string;
  } | null | undefined,
  debtCurrency: CurrencyCode = 'USD',
  debtTx?: FixedRateTxContext
): number {
  if (!rep) return 0;
  const targetCurr = String(debtCurrency || rep.debtCurrency || 'USD').toUpperCase() as CurrencyCode;
  const payCurr = rep.paymentCurrency ? String(rep.paymentCurrency).toUpperCase() : '';
  if (
    rep.paidAmount !== undefined &&
    rep.paidAmount !== null &&
    !Number.isNaN(Number(rep.paidAmount)) &&
    payCurr &&
    payCurr === targetCurr
  ) {
    return roundCurrencyAmount(Number(rep.paidAmount), targetCurr);
  }
  if (rep.amount !== undefined && rep.amount !== null && !Number.isNaN(Number(rep.amount))) {
    const repDebtCurr = String(rep.debtCurrency || targetCurr).toUpperCase() as CurrencyCode;
    const amt = Number(rep.amount);
    if (repDebtCurr !== targetCurr) {
      return roundCurrencyAmount(convertForTransaction(debtTx, amt, repDebtCurr, targetCurr), targetCurr);
    }
    return roundCurrencyAmount(amt, targetCurr);
  }
  if (rep.paidAmount !== undefined && rep.paidAmount !== null && !Number.isNaN(Number(rep.paidAmount))) {
    const paid = Number(rep.paidAmount);
    const effectivePayCurr = (payCurr || targetCurr) as CurrencyCode;
    if (effectivePayCurr !== targetCurr) {
      return roundCurrencyAmount(
        convertForTransaction(debtTx, paid, effectivePayCurr, targetCurr),
        targetCurr
      );
    }
    return roundCurrencyAmount(paid, targetCurr);
  }
  return 0;
}

export function getTotalRepaidInDebtCurrency(
  tx: {
    originalCurrency?: CurrencyCode | string;
    originalAmount?: number;
    remainingAmount?: number;
    settlementRateType?: 'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE' | string;
    fixedRateFromUSD?: number;
    fixedRatesFromUSD?: Record<string, number>;
    repaymentHistory?: Array<any>;
    repayments?: Array<any>;
  } | null | undefined,
  fallbackCurrency: CurrencyCode = 'USD'
): number {
  if (!tx) return 0;
  const debtCurr = (tx.originalCurrency || fallbackCurrency || 'USD') as CurrencyCode;
  let actualRepaid = 0;
  if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
    actualRepaid = tx.repaymentHistory.reduce(
      (sum, r) => sum + getRepaymentCreditInDebtCurrency(r, debtCurr, tx),
      0
    );
  } else if (Array.isArray(tx.repayments) && tx.repayments.length > 0) {
    actualRepaid = tx.repayments.reduce(
      (sum, r) => sum + getRepaymentCreditInDebtCurrency(r, debtCurr, tx),
      0
    );
  }
  const orig = Number(tx.originalAmount);
  const rem = Number(tx.remainingAmount);
  if (!Number.isNaN(orig) && !Number.isNaN(rem) && orig > rem && rem >= 0) {
    actualRepaid = Math.max(actualRepaid, roundCurrencyAmount(orig - rem, debtCurr));
  }
  return roundCurrencyAmount(actualRepaid, debtCurr);
}

/**
 * Calculates the number of negotiation/modification rounds submitted for this debt
 * within the last 24 hours (rolling window).
 * Max limit is 3 negotiations every 24 hours (not 3 times forever).
 */
export function getNegotiationCountInLast24Hours(tx?: {
  negotiationTimestamps?: string[];
  amountModificationHistory?: Array<{ modifiedAt?: string; status?: string; editKind?: string }>;
  pendingAmountModification?: { requestedAt?: string; status?: string };
  negotiationCount?: number;
} | null, nowMs: number = Date.now()): number {
  if (!tx) return 0;

  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  let tsCount = 0;
  if (Array.isArray(tx.negotiationTimestamps)) {
    const validTs = Array.from(new Set(tx.negotiationTimestamps.filter(Boolean))).filter((ts) => {
      const t = new Date(ts).getTime();
      return !isNaN(t) && (nowMs - t) < ONE_DAY_MS && t <= nowMs + 60000;
    });
    tsCount = validTs.length;
  }

  let histCount = 0;
  if (Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (!h) continue;
      const isNonNegotiationEdit =
        h.editKind === 'PENDING_REQUEST_EDIT' ||
        h.editKind === 'DIRECT_EDIT' ||
        h.editKind === 'EXTENSION' ||
        (h.editKind === 'METADATA' && h.status === 'APPLIED_DIRECTLY');
      if (isNonNegotiationEdit) continue;
      const timeStr = h.modifiedAt || (h as any).requestedAt;
      if (timeStr) {
        const t = new Date(timeStr).getTime();
        if (!isNaN(t) && (nowMs - t) < ONE_DAY_MS && t <= nowMs + 60000) {
          histCount++;
        }
      }
    }
  }

  let pendingCount = 0;
  if (tx.pendingAmountModification?.requestedAt && tx.pendingAmountModification.status === 'PENDING') {
    const t = new Date(tx.pendingAmountModification.requestedAt).getTime();
    if (!isNaN(t) && (nowMs - t) < ONE_DAY_MS && t <= nowMs + 60000) {
      pendingCount = 1;
    }
  }

  return Math.max(tsCount, histCount + pendingCount);
}

export interface ReconciledModificationResult {
  amountModificationHistory?: any[];
  pendingAmountModification?: any;
  negotiationTimestamps?: string[];
  pendingEditTimestamps?: string[];
  directEditTimestamps?: string[];
  extensionTimestamps?: string[];
  settlementRequestTimestamps?: string[];
  settlementLimitResetAt?: string;
  negotiationCount?: number;
}

export function mergeClientExtensionHistories(
  histA?: any[] | null,
  histB?: any[] | null
): any[] | undefined {
  const a = Array.isArray(histA) ? histA : [];
  const b = Array.isArray(histB) ? histB : [];
  if (a.length === 0 && b.length === 0) return undefined;

  const deduped: any[] = [];
  const seenExtIds = new Set<string>();
  const seenExactKeys = new Set<string>();

  for (const item of [...a, ...b]) {
    if (!item) continue;
    const normActor = String(item.extendedBy || '').replace(/^@+/, '').toLowerCase();
    const normStatus = String(item.status || (item.reason?.includes('مرفوض') ? 'REJECTED' : 'ACCEPTED'));
    const newDueStr = String(item.newDueDate || '');
    const prevDueStr = String(item.previousDueDate || '');
    const itemTime = new Date(item.extendedAt || 0).getTime();

    if (item.extId && seenExtIds.has(item.extId)) {
      const idx = deduped.findIndex((x) => x.extId === item.extId);
      if (idx !== -1) {
        const existing = deduped[idx];
        deduped[idx] = {
          ...existing,
          ...item,
          newDueDate: newDueStr || existing.newDueDate || '',
          previousDueDate: prevDueStr || existing.previousDueDate,
          requestedAt: existing.requestedAt || item.requestedAt,
          isShortening: item.isShortening ?? existing.isShortening,
          reason:
            item.reason && String(item.reason).length >= String(existing.reason || '').length
              ? item.reason
              : existing.reason,
        };
      }
      continue;
    }

    const exactKey = `${item.extendedAt || ''}_${normActor}_${normStatus}_${newDueStr}`;
    if (seenExactKeys.has(exactKey)) continue;

    const fuzzyIdx = deduped.findIndex((existing) => {
      const exActor = String(existing.extendedBy || '').replace(/^@+/, '').toLowerCase();
      const exStatus = String(existing.status || (existing.reason?.includes('مرفوض') ? 'REJECTED' : 'ACCEPTED'));
      const exTime = new Date(existing.extendedAt || 0).getTime();
      return (
        exActor === normActor &&
        exStatus === normStatus &&
        String(existing.newDueDate || '') === newDueStr &&
        String(existing.previousDueDate || '') === prevDueStr &&
        !isNaN(itemTime) &&
        !isNaN(exTime) &&
        Math.abs(itemTime - exTime) <= 30000
      );
    });

    if (fuzzyIdx !== -1) {
      const existing = deduped[fuzzyIdx];
      deduped[fuzzyIdx] = {
        ...existing,
        ...item,
        extId: existing.extId || item.extId,
        newDueDate: newDueStr || existing.newDueDate || '',
        previousDueDate: prevDueStr || existing.previousDueDate,
        requestedAt: existing.requestedAt || item.requestedAt,
        isShortening: item.isShortening ?? existing.isShortening,
        reason:
          item.reason && String(item.reason).length >= String(existing.reason || '').length
            ? item.reason
            : existing.reason,
      };
      if (deduped[fuzzyIdx].extId) seenExtIds.add(deduped[fuzzyIdx].extId);
      continue;
    }

    if (item.extId) seenExtIds.add(item.extId);
    seenExactKeys.add(exactKey);
    deduped.push(item);
  }

  deduped.sort((x, y) => new Date(x.extendedAt || 0).getTime() - new Date(y.extendedAt || 0).getTime());
  return deduped.length > 0 ? deduped : undefined;
}

/**
 * Reconciles two transaction copies to strictly eliminate negotiation oscillation/flicker ("تموج"):
 * Prevents resurrecting a rejected/stale pending modification when merging local cache with remote sync.
 * A pending modification is ONLY valid if its requestedAt is strictly newer than all resolved history events.
 */
export function reconcilePendingAmountModification(
  txA?: any,
  txB?: any
): ReconciledModificationResult {
  const histA = Array.isArray(txA?.amountModificationHistory) ? txA.amountModificationHistory : [];
  const histB = Array.isArray(txB?.amountModificationHistory) ? txB.amountModificationHistory : [];
  const allHist = [...histA, ...histB];

  const dedupedHistory: any[] = [];
  const seenHistKeys = new Set<string>();
  const seenModIds = new Set<string>();
  for (const h of allHist) {
    if (!h) continue;
    if (h.modId && seenModIds.has(h.modId)) {
      const existingIdx = dedupedHistory.findIndex((x) => x.modId === h.modId);
      if (
        existingIdx !== -1 &&
        dedupedHistory[existingIdx].status === 'APPLIED_DIRECTLY' &&
        (h.status === 'ACCEPTED' || h.status === 'REJECTED')
      ) {
        dedupedHistory[existingIdx] = { ...dedupedHistory[existingIdx], ...h };
      }
      continue;
    }
    const normActor = String(h.modifiedBy || '').replace(/^@+/, '').toLowerCase();
    const hPrevNoteTrim = String(h.previousNote || '').trim();
    const hNewNoteTrim = String(h.newNote || '').trim();
    const hKey = `${h.requestedAt || ''}_${h.modifiedAt || ''}_${normActor}_${h.newAmount ?? ''}_${h.status || ''}_${h.editKind || ''}_${hNewNoteTrim}_${h.newDueDate || ''}`;
    if (seenHistKeys.has(hKey)) continue;

    // Fuzzy dedup if one copy lacks modId or client/server generated distinct modIds/timestamps within <=30s for the exact same edit event
    const hTime = new Date(h.modifiedAt || h.requestedAt || 0).getTime();
    const hCurr = String(h.currency || h.newCurrency || '').toUpperCase();
    const fuzzyIdx = dedupedHistory.findIndex((existing) => {
      const exActor = String(existing.modifiedBy || '').replace(/^@+/, '').toLowerCase();
      const exTime = new Date(existing.modifiedAt || existing.requestedAt || 0).getTime();
      const exCurr = String(existing.currency || existing.newCurrency || '').toUpperCase();
      const sameActor =
        exActor === normActor ||
        ((existing.editKind === 'DIRECT_EDIT' || existing.editKind === 'PENDING_REQUEST_EDIT') &&
          existing.editKind === h.editKind &&
          existing.modifiedByRole === 'OWNER' &&
          h.modifiedByRole === 'OWNER');
      return (
        existing.status === h.status &&
        sameActor &&
        Number(existing.previousAmount) === Number(h.previousAmount) &&
        Number(existing.newAmount) === Number(h.newAmount) &&
        (exCurr === hCurr || !exCurr || !hCurr) &&
        (existing.editKind || 'AMOUNT') === (h.editKind || 'AMOUNT') &&
        String(existing.previousNote || '').trim() === hPrevNoteTrim &&
        String(existing.newNote || '').trim() === hNewNoteTrim &&
        ((String(existing.previousDueDate || '') === String(h.previousDueDate || '') &&
          String(existing.newDueDate || '') === String(h.newDueDate || '')) ||
          (String(existing.previousDueDate || '') === String(existing.newDueDate || '') &&
            String(h.previousDueDate || '') === String(h.newDueDate || ''))) &&
        !isNaN(hTime) &&
        !isNaN(exTime) &&
        Math.abs(hTime - exTime) <= 30000
      );
    });
    if (fuzzyIdx !== -1) {
      const existing = dedupedHistory[fuzzyIdx];
      const mergedEntry = { ...existing, ...h, modId: existing.modId || h.modId };
      dedupedHistory[fuzzyIdx] = mergedEntry;
      if (mergedEntry.modId) seenModIds.add(mergedEntry.modId);
      continue;
    }

    if (h.modId) seenModIds.add(h.modId);
    seenHistKeys.add(hKey);
    dedupedHistory.push(h);
  }

  dedupedHistory.sort((a, b) => {
    const timeA = new Date(a.modifiedAt || a.requestedAt || 0).getTime();
    const timeB = new Date(b.modifiedAt || b.requestedAt || 0).getTime();
    return timeA - timeB;
  });

  // Calculate highest timestamp among resolved modification events (REJECTED, CANCELLED, ACCEPTED, APPLIED_DIRECTLY)
  let latestResolvedTime = 0;
  for (const h of dedupedHistory) {
    const isResolved =
      h.status === 'REJECTED' ||
      h.status === 'CANCELLED' ||
      h.status === 'ACCEPTED' ||
      h.status === 'APPLIED_DIRECTLY';
    if (isResolved) {
      const t = Math.max(
        new Date(h.modifiedAt || 0).getTime(),
        new Date(h.requestedAt || 0).getTime()
      );
      if (!isNaN(t) && t > latestResolvedTime) {
        latestResolvedTime = t;
      }
    }
  }

  const isCandidateActive = (cand: any): boolean => {
    if (!cand || cand.status !== 'PENDING') return false;
    if (!cand.requestedAt) {
      // Allow pending modifications that omit requestedAt only when no resolved history exists
      return latestResolvedTime === 0;
    }
    const reqTime = new Date(cand.requestedAt).getTime();
    if (isNaN(reqTime)) return false;
    // Must not predate the latest resolution event (exact same millisecond is allowed for counter-proposals superseding prior ones)
    if (reqTime < latestResolvedTime) return false;

    // Must not match any recorded resolved modification in history
    const matchesResolved = dedupedHistory.some((h) => {
      const isResolved =
        h.status === 'REJECTED' ||
        h.status === 'CANCELLED' ||
        h.status === 'ACCEPTED' ||
        h.status === 'APPLIED_DIRECTLY';
      if (!isResolved) return false;
      if (h.modId && cand.modId && h.modId === cand.modId) return true;
      if (h.requestedAt && h.requestedAt === cand.requestedAt) return true;
      if (
        Number(h.newAmount) === Number(cand.newAmount) &&
        String(h.modifiedBy || '').replace(/^@+/, '').toLowerCase() === String(cand.requestedBy || '').replace(/^@+/, '').toLowerCase() &&
        Math.abs(new Date(h.modifiedAt || 0).getTime() - reqTime) < 15000
      ) {
        return true;
      }
      return false;
    });

    return !matchesResolved;
  };

  const candA = txA?.pendingAmountModification;
  const candB = txB?.pendingAmountModification;
  const aActive = isCandidateActive(candA);
  const bActive = isCandidateActive(candB);

  const allowA = aActive && !(txB?.settled && !txA?.settled);
  const allowB = bActive && !(txA?.settled && !txB?.settled);

  let finalPendingMod: any = undefined;
  if (allowA && allowB) {
    const timeA = candA.requestedAt ? new Date(candA.requestedAt).getTime() : 0;
    const timeB = candB.requestedAt ? new Date(candB.requestedAt).getTime() : 0;
    finalPendingMod = timeA >= timeB ? { ...candA } : { ...candB };
  } else if (allowA) {
    finalPendingMod = { ...candA };
  } else if (allowB) {
    finalPendingMod = { ...candB };
  } else {
    finalPendingMod = undefined;
  }

  const tsA = Array.isArray(txA?.negotiationTimestamps) ? txA.negotiationTimestamps : [];
  const tsB = Array.isArray(txB?.negotiationTimestamps) ? txB.negotiationTimestamps : [];
  const mergedTimestamps = Array.from(new Set([...tsA, ...tsB])).filter(Boolean).sort();

  const ptsA = Array.isArray(txA?.pendingEditTimestamps) ? txA.pendingEditTimestamps : [];
  const ptsB = Array.isArray(txB?.pendingEditTimestamps) ? txB.pendingEditTimestamps : [];
  const mergedPendingEditTimestamps = Array.from(new Set([...ptsA, ...ptsB])).filter(Boolean).sort();

  const detA = Array.isArray(txA?.directEditTimestamps) ? txA.directEditTimestamps : [];
  const detB = Array.isArray(txB?.directEditTimestamps) ? txB.directEditTimestamps : [];
  const mergedDirectEditTimestamps = Array.from(new Set([...detA, ...detB])).filter(Boolean).sort();

  const extTsA = Array.isArray(txA?.extensionTimestamps) ? txA.extensionTimestamps : [];
  const extTsB = Array.isArray(txB?.extensionTimestamps) ? txB.extensionTimestamps : [];
  const mergedExtensionTimestamps = Array.from(new Set([...extTsA, ...extTsB])).filter(Boolean).sort();

  const stsA = Array.isArray(txA?.settlementRequestTimestamps) ? txA.settlementRequestTimestamps : [];
  const stsB = Array.isArray(txB?.settlementRequestTimestamps) ? txB.settlementRequestTimestamps : [];
  const mergedSettlementRequestTimestamps = Array.from(new Set([...stsA, ...stsB])).filter(Boolean).sort();

  let bestResetMs = 0;
  let bestResetIso: string | undefined = undefined;
  const considerReset = (iso?: string) => {
    if (!iso) return;
    const ms = new Date(iso).getTime();
    if (!isNaN(ms) && ms > bestResetMs) {
      bestResetMs = ms;
      bestResetIso = iso;
    }
  };
  considerReset(txA?.settlementLimitResetAt);
  considerReset(txB?.settlementLimitResetAt);
  for (const h of dedupedHistory) {
    if (
      h &&
      h.status === 'ACCEPTED' &&
      h.editKind !== 'PENDING_REQUEST_EDIT' &&
      h.editKind !== 'EXTENSION'
    ) {
      considerReset(h.modifiedAt || h.requestedAt);
    }
  }

  const count = getNegotiationCountInLast24Hours({
    negotiationTimestamps: mergedTimestamps,
    amountModificationHistory: dedupedHistory,
    pendingAmountModification: finalPendingMod,
  });

  return {
    amountModificationHistory: dedupedHistory.length > 0 ? dedupedHistory : undefined,
    pendingAmountModification: finalPendingMod,
    negotiationTimestamps: mergedTimestamps.length > 0 ? mergedTimestamps : undefined,
    pendingEditTimestamps: mergedPendingEditTimestamps.length > 0 ? mergedPendingEditTimestamps : undefined,
    directEditTimestamps: mergedDirectEditTimestamps.length > 0 ? mergedDirectEditTimestamps : undefined,
    extensionTimestamps: mergedExtensionTimestamps.length > 0 ? mergedExtensionTimestamps : undefined,
    settlementRequestTimestamps: mergedSettlementRequestTimestamps.length > 0 ? mergedSettlementRequestTimestamps : undefined,
    settlementLimitResetAt: bestResetIso,
    negotiationCount: count,
  };
}

export interface EditWalletSufficiencyResult {
  isExceedingWallet: boolean;
  isBelowWalletMinimum: boolean;
  maxAllowedAmount: number | null;
  projectedWalletCash: number;
}

function floorCurrencyPrecision(val: number, curr: CurrencyCode): number {
  const isZeroDec = ['LBP', 'JPY', 'IRR', 'IQD'].includes(curr);
  if (isZeroDec) {
    return Math.max(0, Math.floor(val + 1e-9));
  }
  return Math.max(0, Math.floor((val + 1e-9) * 100) / 100);
}

/**
 * Evaluates whether editing a transaction's amount (direct cashflow, request cashflow,
 * direct debt, pending bilateral debt, or confirmed bilateral debt) exceeds available wallet cash.
 */
export function evaluateEditAmountWalletSufficiency(
  tx: Transaction,
  newAmount: number,
  targetCurrency: CurrencyCode,
  walletCash: number,
  walletCurrency: CurrencyCode
): EditWalletSufficiencyResult {
  const safeWalletCash = Number.isFinite(walletCash) ? walletCash : 0;
  const isRequestCashflow = Boolean(tx.isRequestCashflow);
  const isCashflow = Boolean(
    tx.isDirectCashflow || isRequestCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE'
  );

  if (isCashflow) {
    const flowType: 'INCOME' | 'EXPENSE' =
      tx.flowType === 'INCOME'
        ? 'INCOME'
        : tx.flowType === 'EXPENSE'
        ? 'EXPENSE'
        : (tx.signedAmount || 0) >= 0
        ? 'INCOME'
        : 'EXPENSE';

    const isCashMoved = !tx.dueDate || Boolean(tx.settled);
    if (!isCashMoved) {
      return {
        isExceedingWallet: false,
        isBelowWalletMinimum: false,
        maxAllowedAmount: null,
        projectedWalletCash: safeWalletCash,
      };
    }

    const oldCashDelta =
      tx.originalCurrency === walletCurrency && tx.originalAmount !== undefined
        ? (tx.signedAmount >= 0 ? Math.abs(tx.originalAmount) : -Math.abs(tx.originalAmount))
        : (tx.originalCurrency && tx.originalAmount !== undefined
            ? (tx.signedAmount >= 0 ? 1 : -1) * convertForTransaction(tx, Math.abs(tx.originalAmount), tx.originalCurrency, walletCurrency)
            : convertForTransaction(tx, tx.signedAmount || 0, 'USD', walletCurrency));

    if (flowType === 'EXPENSE') {
      const maxBudgetInWallet = Math.max(0, safeWalletCash - oldCashDelta);
      const maxAllowedRaw =
        targetCurrency === walletCurrency
          ? maxBudgetInWallet
          : convertForTransaction(tx, maxBudgetInWallet, walletCurrency, targetCurrency);
      const maxAllowedAmount = floorCurrencyPrecision(maxAllowedRaw, targetCurrency);

      if (isNaN(newAmount) || newAmount < 0.05) {
        return {
          isExceedingWallet: false,
          isBelowWalletMinimum: false,
          maxAllowedAmount,
          projectedWalletCash: safeWalletCash,
        };
      }

      const newCashDelta =
        targetCurrency === walletCurrency
          ? -Math.abs(newAmount)
          : -Math.abs(convertForTransaction(tx, Math.abs(newAmount), targetCurrency, walletCurrency));
      const projectedWalletCash = safeWalletCash - oldCashDelta + newCashDelta;

      return {
        isExceedingWallet: projectedWalletCash < -0.001,
        isBelowWalletMinimum: false,
        maxAllowedAmount,
        projectedWalletCash,
      };
    }

    // INCOME: reducing below already-spent funds causes deficit (minimum floor, not upper cap)
    if (isNaN(newAmount) || newAmount < 0.05) {
      return {
        isExceedingWallet: false,
        isBelowWalletMinimum: false,
        maxAllowedAmount: null,
        projectedWalletCash: safeWalletCash,
      };
    }

    const newCashDelta =
      targetCurrency === walletCurrency
        ? Math.abs(newAmount)
        : Math.abs(convertForTransaction(tx, Math.abs(newAmount), targetCurrency, walletCurrency));
    const projectedWalletCash = safeWalletCash - oldCashDelta + newCashDelta;

    return {
      isExceedingWallet: false,
      isBelowWalletMinimum: projectedWalletCash < -0.001,
      maxAllowedAmount: null,
      projectedWalletCash,
    };
  }

  // DEBT TRANSACTIONS (Direct Debt, Pending Friend Debt, Confirmed Bilateral Friend Debt)
  const txOrigCurr = (tx.originalCurrency || 'USD') as CurrencyCode;
  const txOrigAmt = Number(tx.originalAmount ?? Math.abs(tx.signedAmount || 0));
  const isCreditor = (tx.signedAmount || 0) < 0; // "دين لك" -> cash left wallet at creation

  if (isCreditor) {
    const oldReservedInWallet =
      txOrigCurr === walletCurrency
        ? Math.abs(txOrigAmt)
        : convertForTransaction(tx, Math.abs(txOrigAmt), txOrigCurr, walletCurrency);
    const maxBudgetInWallet = Math.max(0, safeWalletCash + oldReservedInWallet);
    const maxAllowedRaw =
      targetCurrency === walletCurrency
        ? maxBudgetInWallet
        : convertForTransaction(tx, maxBudgetInWallet, walletCurrency, targetCurrency);
    const maxAllowedAmount = floorCurrencyPrecision(maxAllowedRaw, targetCurrency);

    if (isNaN(newAmount) || newAmount < 0.05) {
      return {
        isExceedingWallet: false,
        isBelowWalletMinimum: false,
        maxAllowedAmount,
        projectedWalletCash: safeWalletCash,
      };
    }

    const newReservedInWallet =
      targetCurrency === walletCurrency
        ? Math.abs(newAmount)
        : convertForTransaction(tx, Math.abs(newAmount), targetCurrency, walletCurrency);
    const projectedWalletCash = safeWalletCash + oldReservedInWallet - newReservedInWallet;

    return {
      isExceedingWallet: projectedWalletCash < -0.001,
      isBelowWalletMinimum: false,
      maxAllowedAmount,
      projectedWalletCash,
    };
  }

  // Debtor ("دين عليك"): increasing adds to wallet (or 0 if pending); decreasing may check minimum floor on confirmed/direct
  const isPending = tx.status === 'PENDING_APPROVAL';
  if (isPending || isNaN(newAmount) || newAmount < 0.05) {
    return {
      isExceedingWallet: false,
      isBelowWalletMinimum: false,
      maxAllowedAmount: null,
      projectedWalletCash: safeWalletCash,
    };
  }

  const deltaAmt = newAmount - txOrigAmt;
  if (deltaAmt < -0.001) {
    const deltaCashInWallet = convertForTransaction(tx, Math.abs(deltaAmt), txOrigCurr, walletCurrency);
    const projectedWalletCash = safeWalletCash - deltaCashInWallet;
    return {
      isExceedingWallet: false,
      isBelowWalletMinimum: projectedWalletCash < -0.001,
      maxAllowedAmount: null,
      projectedWalletCash,
    };
  }

  return {
    isExceedingWallet: false,
    isBelowWalletMinimum: false,
    maxAllowedAmount: null,
    projectedWalletCash: safeWalletCash,
  };
}

export interface IncomingDebtModificationWalletResult {
  isInsufficient: boolean;
  isCreditorIncrease: boolean;
  isDebtorDecrease: boolean;
  requiredCashInWallet: number;
  maxAllowedTotalAmount: number | null;
  projectedWalletCash: number;
  modCurrency: CurrencyCode;
}

/**
 * Evaluates whether the acceptor (creditor accepting a debt increase, or debtor accepting a debt decrease)
 * has enough wallet cash to approve an incoming `pendingAmountModification`.
 */
export function evaluateIncomingDebtModificationWalletSufficiency(
  tx: Transaction,
  pendingMod: NonNullable<Transaction['pendingAmountModification']> | undefined | null,
  walletCash: number,
  walletCurrency: CurrencyCode
): IncomingDebtModificationWalletResult {
  const safeWalletCash = Number.isFinite(walletCash) ? walletCash : 0;
  const modCurr = ((pendingMod?.currency || tx.originalCurrency || 'USD') as CurrencyCode);

  if (!pendingMod || (tx.isRequestCashflow && Boolean(tx.dueDate) && !tx.settled)) {
    return {
      isInsufficient: false,
      isCreditorIncrease: false,
      isDebtorDecrease: false,
      requiredCashInWallet: 0,
      maxAllowedTotalAmount: null,
      projectedWalletCash: safeWalletCash,
      modCurrency: modCurr,
    };
  }

  const isCreditor = (tx.signedAmount || 0) < 0;
  const modDelta = Number(pendingMod.deltaAmount || 0);
  const wasPendingApproval = tx.status === 'PENDING_APPROVAL';
  const isPrepaidCreditor = Boolean(isCreditor && tx.serverPrepaidDeducted === true && !tx.serverPrepaidRefunded);

  if (wasPendingApproval) {
    if (!isCreditor) {
      return {
        isInsufficient: false,
        isCreditorIncrease: false,
        isDebtorDecrease: false,
        requiredCashInWallet: 0,
        maxAllowedTotalAmount: null,
        projectedWalletCash: safeWalletCash,
        modCurrency: modCurr,
      };
    }
    const approvedNewAmt = Math.max(0, Number(pendingMod.newAmount || 0));
    const neededModAmt = isPrepaidCreditor ? Math.max(0, modDelta) : approvedNewAmt;
    if (neededModAmt <= 0.001) {
      return {
        isInsufficient: false,
        isCreditorIncrease: false,
        isDebtorDecrease: false,
        requiredCashInWallet: 0,
        maxAllowedTotalAmount: null,
        projectedWalletCash: safeWalletCash,
        modCurrency: modCurr,
      };
    }
    const requiredCashInWallet =
      modCurr === walletCurrency
        ? neededModAmt
        : convertForTransaction(tx, neededModAmt, modCurr, walletCurrency);
    const projectedWalletCash = safeWalletCash - requiredCashInWallet;
    const isInsufficient = projectedWalletCash < -0.001;
    const prevAmt = Number(
      pendingMod.previousAmount ?? tx.remainingAmount ?? tx.originalAmount ?? Math.abs(tx.signedAmount || 0)
    );
    const availInModCurr =
      walletCurrency === modCurr
        ? Math.max(0, safeWalletCash)
        : convertForTransaction(tx, Math.max(0, safeWalletCash), walletCurrency, modCurr);
    const maxAllowedTotalAmount = floorCurrencyPrecision(
      (isPrepaidCreditor ? prevAmt : 0) + availInModCurr,
      modCurr
    );
    return {
      isInsufficient,
      isCreditorIncrease: true,
      isDebtorDecrease: false,
      requiredCashInWallet,
      maxAllowedTotalAmount,
      projectedWalletCash,
      modCurrency: modCurr,
    };
  }

  const isCreditorIncrease = isCreditor && modDelta > 0.001;
  const isDebtorDecrease = !isCreditor && modDelta < -0.001;

  if (!isCreditorIncrease && !isDebtorDecrease) {
    return {
      isInsufficient: false,
      isCreditorIncrease: false,
      isDebtorDecrease: false,
      requiredCashInWallet: 0,
      maxAllowedTotalAmount: null,
      projectedWalletCash: safeWalletCash,
      modCurrency: modCurr,
    };
  }

  const absDelta = Math.abs(modDelta);
  const requiredCashInWallet =
    modCurr === walletCurrency
      ? absDelta
      : convertForTransaction(tx, absDelta, modCurr, walletCurrency);
  const projectedWalletCash = safeWalletCash - requiredCashInWallet;
  const isInsufficient = projectedWalletCash < -0.001;

  const prevAmt = Number(
    pendingMod.previousAmount ?? tx.remainingAmount ?? tx.originalAmount ?? Math.abs(tx.signedAmount || 0)
  );
  const availInModCurr =
    walletCurrency === modCurr
      ? Math.max(0, safeWalletCash)
      : convertForTransaction(tx, Math.max(0, safeWalletCash), walletCurrency, modCurr);
  const maxAllowedTotalAmount = isCreditorIncrease
    ? floorCurrencyPrecision(prevAmt + availInModCurr, modCurr)
    : null;

  return {
    isInsufficient,
    isCreditorIncrease,
    isDebtorDecrease,
    requiredCashInWallet,
    maxAllowedTotalAmount,
    projectedWalletCash,
    modCurrency: modCurr,
  };
}

/**
 * Counts how many edits were made to a pending transaction within the rolling last 24 hours.
 * Used to enforce the silent max 3 edits per 24 hours rule on PENDING_APPROVAL transactions.
 */
export function getPendingEditCountInLast24Hours(tx: Partial<Transaction> | null | undefined, nowMs: number = Date.now()): number {
  if (!tx) return 0;
  const WINDOW_MS = 24 * 60 * 60 * 1000;

  let tsCount = 0;
  if (Array.isArray(tx.pendingEditTimestamps)) {
    const validPts = Array.from(new Set(tx.pendingEditTimestamps.filter(Boolean))).filter((ts) => {
      const t = new Date(ts).getTime();
      return !isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000;
    });
    tsCount = validPts.length;
  }

  let histCount = 0;
  if (Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (!h || h.editKind !== 'PENDING_REQUEST_EDIT') continue;
      const t = new Date(h.modifiedAt || h.requestedAt || 0).getTime();
      if (!isNaN(t) && t > 0 && nowMs - t < WINDOW_MS && t <= nowMs + 60000) {
        histCount++;
      }
    }
  }

  return Math.max(tsCount, histCount);
}

export function getTimeUntilNextPendingEditSlot(
  tx: Partial<Transaction> | null | undefined,
  isArabic: boolean = true,
  nowMs: number = Date.now()
): string | null {
  if (!tx) return null;
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const ptsTimes: number[] = [];
  const histTimes: number[] = [];

  if (Array.isArray(tx.pendingEditTimestamps)) {
    for (const ts of Array.from(new Set(tx.pendingEditTimestamps.filter(Boolean)))) {
      const t = new Date(ts).getTime();
      if (!isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000) ptsTimes.push(t);
    }
  }

  if (Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (!h || h.editKind !== 'PENDING_REQUEST_EDIT') continue;
      const t = new Date(h.modifiedAt || h.requestedAt || 0).getTime();
      if (!isNaN(t) && t > 0 && nowMs - t < WINDOW_MS && t <= nowMs + 60000) {
        histTimes.push(t);
      }
    }
  }

  const timestamps = ptsTimes.length >= histTimes.length ? ptsTimes : histTimes;
  if (timestamps.length < 3) return null;
  timestamps.sort((a, b) => a - b);
  const oldestIdx = timestamps.length - 3;
  const unlockAt = timestamps[oldestIdx] + WINDOW_MS;
  const remainingMs = Math.max(60000, unlockAt - nowMs);
  const hours = Math.floor(remainingMs / (1000 * 60 * 60));
  const mins = Math.ceil((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
  if (hours > 0) {
    return isArabic ? `${hours} ساعة و ${mins} دقيقة` : `${hours}h ${mins}m`;
  }
  return isArabic ? `${mins} دقيقة` : `${mins}m`;
}

export const MAX_DIRECT_WAIVERS_PER_24H = 10;
export const MAX_REQUEST_WAIVERS_PER_24H = 5;
export const MAX_DIRECT_EXTENSIONS_PER_24H = 10;
export const MAX_REQUEST_EXTENSIONS_PER_24H = 5;
export const MAX_DIRECT_EDITS_PER_24H = 15;
export const MAX_DIRECT_SETTLEMENTS_PER_24H = 15;

export function isDirectTransactionForLimits(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx) return false;
  if (tx.isRequestCashflow) return false;
  if (tx.isDirectDebt) return true;
  if (tx.isDirectCashflow) return true;
  if (tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') return true;
  const contactIdStr = String(tx.contactId || '');
  if (contactIdStr.startsWith('c-local-') || contactIdStr.startsWith('c-online-local-')) return true;
  if (!tx.targetUsername && !tx.senderUsername && !tx.targetUserId && !tx.senderUserId && tx.status !== 'PENDING_APPROVAL') {
    return true;
  }
  return false;
}

function isWaiverRepaymentRecord(r: any): boolean {
  if (!r || typeof r !== 'object') return false;
  const repId = String(r.repaymentId || r.id || '').trim();
  const noteStr = String(r.note || '');
  return Boolean(
    r.isWaiver === true ||
    repId.startsWith('rep_waiver_') ||
    /تنازل|إبراء ذمة|تخفيض من الدائن|waiver|reduction.*by creditor/i.test(noteStr)
  );
}

/**
 * Counts how many creditor waivers/reductions were recorded on the transaction within the rolling last 24 hours.
 */
export function getWaiverCountInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!tx || !Array.isArray(tx.repaymentHistory) || tx.repaymentHistory.length === 0) {
    return 0;
  }
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  let count = 0;
  const seenKeys = new Set<string>();
  for (const r of tx.repaymentHistory) {
    if (!isWaiverRepaymentRecord(r)) continue;
    const rawAny = r as any;
    const repId = String(r.repaymentId || rawAny.id || '').trim();
    const tsRaw = r.date || rawAny.paidAt;
    const t = tsRaw ? new Date(tsRaw).getTime() : NaN;
    if (isNaN(t) || nowMs - t >= WINDOW_MS || t > nowMs + 60000) continue;

    const dedupKey = repId || `${t}_${r.amount ?? ''}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    count++;
  }
  return count;
}

export function getWaiverLimitForTransaction(tx: Partial<Transaction> | null | undefined): number {
  return isDirectTransactionForLimits(tx) ? MAX_DIRECT_WAIVERS_PER_24H : MAX_REQUEST_WAIVERS_PER_24H;
}

/**
 * Checks whether the rolling 24-hour creditor waiver/reduction limit
 * (10 for direct transactions, 5 for request transactions) has been reached.
 */
export function isWaiverLimitReachedInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  return getWaiverCountInLast24Hours(tx, nowMs) >= getWaiverLimitForTransaction(tx);
}

/**
 * Counts how many due-date extension or shortening operations were performed on the transaction
 * within the rolling last 24 hours (direct extensions + extension/shortening request rounds).
 */
export function getExtensionCountInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!tx) return 0;
  const WINDOW_MS = 24 * 60 * 60 * 1000;

  let tsCount = 0;
  if (Array.isArray(tx.extensionTimestamps)) {
    const validTs = Array.from(new Set(tx.extensionTimestamps.filter(Boolean))).filter((ts) => {
      const t = new Date(ts).getTime();
      return !isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000;
    });
    tsCount = validTs.length;
  }

  let histCount = 0;
  const dedupedHist = mergeClientExtensionHistories(tx.extensionHistory) || [];
  for (const h of dedupedHist) {
    if (!h) continue;
    const timeStr = h.requestedAt || h.extendedAt;
    if (!timeStr) continue;
    const t = new Date(timeStr).getTime();
    if (!isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000) {
      histCount++;
    }
  }

  let pendingCount = 0;
  if (tx.pendingExtension?.status === 'PENDING') {
    const reqTs = tx.pendingExtension.requestedAt;
    if (!reqTs) {
      pendingCount = 1;
    } else {
      const t = new Date(reqTs).getTime();
      if (!isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000) {
        pendingCount = 1;
      }
    }
  }

  return Math.max(tsCount, histCount + pendingCount);
}

export function getExtensionLimitForTransaction(tx: Partial<Transaction> | null | undefined): number {
  return isDirectTransactionForLimits(tx) ? MAX_DIRECT_EXTENSIONS_PER_24H : MAX_REQUEST_EXTENSIONS_PER_24H;
}

export function isExtensionLimitReachedInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  return getExtensionCountInLast24Hours(tx, nowMs) >= getExtensionLimitForTransaction(tx);
}

/**
 * Counts direct transaction edits (direct cashflow or direct debt) within the rolling last 24 hours.
 */
export function getDirectEditCountInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!tx) return 0;
  const WINDOW_MS = 24 * 60 * 60 * 1000;

  let tsCount = 0;
  if (Array.isArray(tx.directEditTimestamps)) {
    const validTs = Array.from(new Set(tx.directEditTimestamps.filter(Boolean))).filter((ts) => {
      const t = new Date(ts).getTime();
      return !isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000;
    });
    tsCount = validTs.length;
  }

  let histCount = 0;
  const seenModKeys = new Set<string>();
  if (Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (!h || h.editKind !== 'DIRECT_EDIT') continue;
      const t = new Date(h.modifiedAt || h.requestedAt || 0).getTime();
      if (isNaN(t) || t <= 0 || nowMs - t >= WINDOW_MS || t > nowMs + 60000) continue;
      const k = h.modId ? String(h.modId) : `${t}_${h.newAmount ?? ''}_${h.newNote ?? ''}`;
      if (seenModKeys.has(k)) continue;
      seenModKeys.add(k);
      histCount++;
    }
  }

  return Math.max(tsCount, histCount);
}

export function isDirectEditLimitReachedInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!tx || !isDirectTransactionForLimits(tx)) return false;
  return getDirectEditCountInLast24Hours(tx, nowMs) >= MAX_DIRECT_EDITS_PER_24H;
}

/**
 * Counts direct settlement/repayment operations (partial or full, excluding waivers)
 * recorded on a direct transaction within the rolling last 24 hours.
 */
export function getDirectSettlementCountInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!tx || !Array.isArray(tx.repaymentHistory) || tx.repaymentHistory.length === 0) {
    return 0;
  }
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  let count = 0;
  const seenKeys = new Set<string>();
  for (const r of tx.repaymentHistory) {
    if (!r || isWaiverRepaymentRecord(r)) continue;
    const rawAny = r as any;
    const repId = String(r.repaymentId || rawAny.id || '').trim();
    const tsRaw = r.date || rawAny.paidAt;
    const t = tsRaw ? new Date(tsRaw).getTime() : NaN;
    if (isNaN(t) || nowMs - t >= WINDOW_MS || t > nowMs + 60000) continue;

    const dedupKey = repId || `${t}_${r.amount ?? ''}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    count++;
  }
  return count;
}

export function isDirectSettlementLimitReachedInLast24Hours(
  tx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!tx || !isDirectTransactionForLimits(tx)) return false;
  return getDirectSettlementCountInLast24Hours(tx, nowMs) >= MAX_DIRECT_SETTLEMENTS_PER_24H;
}

/**
 * Identifies whether a transaction record represents a settlement claim / repayment request
 * rather than a new debt or new cashflow request.
 */
export function isSettlementTransaction(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx) return false;
  const idStr = String(tx.id || '');
  const origStr = String(tx.originalTxId || '');
  if (
    tx.subType === 'SETTLEMENT' ||
    Boolean(tx.debtTransactionId) ||
    idStr.startsWith('tx-settle-') ||
    origStr.startsWith('tx-settle-')
  ) {
    return true;
  }
  const isExplicitDirectNonSettlement = Boolean(
    tx.isDirectDebt || (tx.isDirectCashflow && !tx.isRequestCashflow)
  );
  if (isExplicitDirectNonSettlement) {
    return false;
  }
  return Boolean(
    tx.note && /طلب تأكيد سداد|تصفية حساب|سداد وتصفية|settlement claim/i.test(String(tx.note))
  );
}

export function getSettlementLimitResetTimestampMs(
  debtTx: Partial<Transaction> | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!debtTx) return 0;
  let resetMs = 0;

  if (debtTx.settlementLimitResetAt) {
    const t = new Date(debtTx.settlementLimitResetAt).getTime();
    if (!isNaN(t) && t > 0 && t <= nowMs + 60000) {
      resetMs = Math.max(resetMs, t);
    }
  }

  if (Array.isArray(debtTx.amountModificationHistory)) {
    for (const h of debtTx.amountModificationHistory) {
      if (
        !h ||
        h.status !== 'ACCEPTED' ||
        h.editKind === 'PENDING_REQUEST_EDIT' ||
        h.editKind === 'EXTENSION'
      ) {
        continue;
      }
      const t = new Date(h.modifiedAt || h.requestedAt || 0).getTime();
      if (!isNaN(t) && t > 0 && t <= nowMs + 60000) {
        resetMs = Math.max(resetMs, t);
      }
    }
  }

  return resetMs;
}

export const MAX_SETTLEMENTS_PER_CYCLE = 3;

function collectSettlementRequestTimestampsForDebt(
  debtTx: Partial<Transaction> | null | undefined,
  allTransactions: Partial<Transaction>[] = [],
  nowMs: number = Date.now()
): number[] {
  if (!debtTx) return [];
  const WINDOW_MS = 24 * 60 * 60 * 1000;

  const debtIds = new Set<string>();
  if (debtTx.id) debtIds.add(String(debtTx.id));
  if (debtTx.originalTxId) debtIds.add(String(debtTx.originalTxId));

  // Fixpoint discovery of all linked IDs for this debt across allTransactions (ignoring settlement claims)
  if (Array.isArray(allTransactions) && debtIds.size > 0) {
    let added = true;
    while (added) {
      added = false;
      for (const t of allTransactions) {
        if (!t || isSettlementTransaction(t)) continue;
        const tId = t.id ? String(t.id) : '';
        const tOrig = t.originalTxId ? String(t.originalTxId) : '';
        if ((tId && debtIds.has(tId)) || (tOrig && debtIds.has(tOrig))) {
          if (tId && !debtIds.has(tId)) {
            debtIds.add(tId);
            added = true;
          }
          if (tOrig && !debtIds.has(tOrig)) {
            debtIds.add(tOrig);
            added = true;
          }
        }
      }
    }
  }

  let resetMs = getSettlementLimitResetTimestampMs(debtTx, nowMs);
  const matchingDebtCopies: Array<Partial<Transaction>> = [debtTx];
  if (Array.isArray(allTransactions) && debtIds.size > 0) {
    for (const t of allTransactions) {
      if (!t || isSettlementTransaction(t)) continue;
      const isSameDebt =
        (t.id && debtIds.has(String(t.id))) ||
        (t.originalTxId && debtIds.has(String(t.originalTxId)));
      if (isSameDebt) {
        resetMs = Math.max(resetMs, getSettlementLimitResetTimestampMs(t, nowMs));
        if (t !== debtTx) matchingDebtCopies.push(t);
      }
    }
  }

  const txTimestamps: number[] = [];
  if (Array.isArray(allTransactions) && debtIds.size > 0) {
    const seenSettleKeys = new Set<string>();
    for (const t of allTransactions) {
      if (!t || !isSettlementTransaction(t)) continue;
      if (t.id && debtIds.has(String(t.id)) && !String(t.id).startsWith('tx-settle-')) continue;
      const linkedDebtId = t.debtTransactionId ? String(t.debtTransactionId) : '';
      const linkedOrigId = t.originalTxId && !String(t.originalTxId).startsWith('tx-settle-') ? String(t.originalTxId) : '';
      if (!debtIds.has(linkedDebtId) && !debtIds.has(linkedOrigId)) continue;

      const key = String(t.originalTxId && String(t.originalTxId).startsWith('tx-settle-') ? t.originalTxId : t.id || '');
      if (key && seenSettleKeys.has(key)) continue;
      if (key) seenSettleKeys.add(key);

      const tsVal = new Date(t.date || t.createdAt || '').getTime();
      if (!isNaN(tsVal) && nowMs - tsVal < WINDOW_MS && tsVal <= nowMs + 60000 && tsVal > resetMs) {
        txTimestamps.push(tsVal);
      }
    }
  }

  let bestResetSts: number[] = [];
  for (const copy of matchingDebtCopies) {
    if (!Array.isArray(copy?.settlementRequestTimestamps)) continue;
    const validReset: number[] = [];
    for (const ts of copy.settlementRequestTimestamps) {
      const t = new Date(ts).getTime();
      if (!isNaN(t) && nowMs - t < WINDOW_MS && t <= nowMs + 60000 && t > resetMs) {
        validReset.push(t);
      }
    }
    if (validReset.length > bestResetSts.length) bestResetSts = validReset;
  }

  const sinceReset = [...txTimestamps];
  const unmatchedResetPool = [...txTimestamps];
  for (const t of bestResetSts) {
    const matchIdx = unmatchedResetPool.findIndex((poolTs) => Math.abs(poolTs - t) < 5000);
    if (matchIdx !== -1) {
      unmatchedResetPool.splice(matchIdx, 1);
    } else {
      sinceReset.push(t);
    }
  }

  return sinceReset;
}

/**
 * Counts settlement requests sent for a specific debt transaction within the rolling last 24 hours
 * since the last accepted modification reset (max 3 per cycle; resets to 0 after each accepted modification).
 */
export function getSettlementRequestCountInLast24Hours(
  debtTx: Partial<Transaction> | null | undefined,
  allTransactions: Partial<Transaction>[] = [],
  nowMs: number = Date.now()
): number {
  return collectSettlementRequestTimestampsForDebt(debtTx, allTransactions, nowMs).length;
}

export function getTimeUntilNextSettlementRequestSlot(
  debtTx: Partial<Transaction> | null | undefined,
  allTransactions: Partial<Transaction>[] = [],
  isArabic: boolean = true,
  nowMs: number = Date.now()
): string | null {
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const sinceReset = collectSettlementRequestTimestampsForDebt(debtTx, allTransactions, nowMs);
  if (sinceReset.length < MAX_SETTLEMENTS_PER_CYCLE) return null;

  const sorted = [...sinceReset].sort((a, b) => a - b);
  const unlockAt = sorted[sorted.length - MAX_SETTLEMENTS_PER_CYCLE] + WINDOW_MS;
  const remainingMs = Math.max(60000, unlockAt - nowMs);
  const hours = Math.floor(remainingMs / (1000 * 60 * 60));
  const mins = Math.ceil((remainingMs % (1000 * 60 * 60)) / (1000 * 60));
  if (hours > 0) {
    return isArabic ? `${hours} ساعة و ${mins} دقيقة` : `${hours}h ${mins}m`;
  }
  return isArabic ? `${mins} دقيقة` : `${mins}m`;
}

/**
 * Counts NEW online transaction requests sent by the current user to a specific counterparty
 * within the rolling last 24 hours (excludes settlement requests, direct entries, and rejected requests).
 * Enforce max 7 new requests per 24 hours per person.
 */
export function getDailyNewRequestCountForPeer(
  transactions: Partial<Transaction>[],
  params: {
    myUsername?: string;
    contactId?: string;
    contactName?: string;
    targetUsername?: string;
    nowMs?: number;
  }
): number {
  const nowMs = params.nowMs ?? Date.now();
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const myClean = cleanUsername(params.myUsername);
  const contactIdentifier = String(params.contactName || '').trim().toLowerCase();
  const targetClean = cleanUsername(params.targetUsername || params.contactName);
  const seenKeys = new Set<string>();
  let count = 0;

  for (const t of transactions) {
    if (!t) continue;
    if ((t.isDirectCashflow && !t.isRequestCashflow) || t.isDirectDebt || isCancelledOrRejectedTransaction(t)) continue;
    if (isSettlementTransaction(t)) continue;

    // If senderUsername is recorded, only count outgoing requests sent by current user
    if (myClean && t.senderUsername) {
      if (cleanUsername(t.senderUsername) !== myClean) continue;
    }

    const matchesContact =
      Boolean(params.contactId && t.contactId && t.contactId === params.contactId) ||
      Boolean(contactIdentifier && t.contactName && t.contactName.toLowerCase() === contactIdentifier) ||
      Boolean(targetClean && t.targetUsername && cleanUsername(t.targetUsername) === targetClean) ||
      Boolean(targetClean && t.contactName && cleanUsername(t.contactName) === targetClean);

    if (!matchesContact) continue;

    const txTime = new Date(t.date || t.createdAt || '').getTime();
    if (isNaN(txTime) || nowMs - txTime >= WINDOW_MS || txTime > nowMs + 60000) continue;

    const key = String(t.originalTxId || t.id || '');
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }
    count++;
  }

  return count;
}

/**
 * Counts consecutive counterparty-rejected NEW online requests sent by the current user
 * to a specific peer within the rolling last 24 hours (excludes settlements, direct entries,
 * and sender self-cancellations; deduplicates mirror/sender copies and resets on a newer
 * CONFIRMED outgoing request to that peer).
 */
export function getDailyPeerRejectionShieldCount(
  transactions: Partial<Transaction>[],
  params: {
    myUsername?: string;
    contactId?: string;
    contactName?: string;
    targetUsername?: string;
    nowMs?: number;
  }
): number {
  const nowMs = params.nowMs ?? Date.now();
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const myClean = cleanUsername(params.myUsername);
  const contactIdentifier = String(params.contactName || '').trim().toLowerCase();
  const targetClean = cleanUsername(params.targetUsername || params.contactName);

  const deduped = new Map<string, { status: string; timeMs: number }>();

  for (const t of transactions) {
    if (!t) continue;
    if ((t.isDirectCashflow && !t.isRequestCashflow) || t.isDirectDebt) continue;
    if (isSettlementTransaction(t)) continue;

    if (myClean && t.senderUsername && cleanUsername(t.senderUsername) !== myClean) continue;

    const matchesContact =
      Boolean(params.contactId && t.contactId && t.contactId === params.contactId) ||
      Boolean(contactIdentifier && t.contactName && t.contactName.toLowerCase() === contactIdentifier) ||
      Boolean(targetClean && t.targetUsername && cleanUsername(t.targetUsername) === targetClean) ||
      Boolean(targetClean && t.contactName && cleanUsername(t.contactName) === targetClean);
    if (!matchesContact) continue;

    const txTime = new Date(t.date || t.createdAt || '').getTime();
    if (isNaN(txTime) || nowMs - txTime >= WINDOW_MS || txTime > nowMs + 60000) continue;

    if (isCancelledOrRejectedTransaction(t)) {
      const canceledByClean = cleanUsername((t as any).canceledBy);
      const rejectedByClean = cleanUsername((t as any).rejectedBy);
      if (String(t.status || '').toUpperCase() === 'CANCELLED' || Boolean(canceledByClean)) continue;
      if (myClean && rejectedByClean === myClean) continue;
    }

    const key = String(t.originalTxId || t.id || `anon_${deduped.size}`);
    const existing = deduped.get(key);
    if (!existing || t.status === 'CONFIRMED' || t.status === 'REJECTED') {
      deduped.set(key, { status: String(t.status || ''), timeMs: txTime });
    }
  }

  const ordered = Array.from(deduped.values()).sort((a, b) => b.timeMs - a.timeMs);
  let consecutiveRejected = 0;
  for (const item of ordered) {
    if (item.status === 'REJECTED') {
      consecutiveRejected++;
    } else if (item.status === 'CONFIRMED') {
      break;
    }
  }
  return consecutiveRejected;
}

export function isDailyPeerRejectionShieldActive(
  transactions: Partial<Transaction>[],
  params: {
    myUsername?: string;
    contactId?: string;
    contactName?: string;
    targetUsername?: string;
    nowMs?: number;
  }
): boolean {
  return getDailyPeerRejectionShieldCount(transactions, params) >= 3;
}

export const MAX_DAILY_ONLINE_REQUESTS_PER_PEER = 7;
export const MAX_DAILY_ONLINE_REQUESTS_GLOBAL = 40;
export const MAX_PENDING_REQUESTS_PER_PEER = 8;
export const MAX_DAILY_DIRECT_TRANSACTIONS = 75;
export const MAX_ACTIVE_UNSETTLED_TRANSACTIONS = 2000;
export const MAX_DAILY_LOCAL_CONTACT_CREATIONS = 75;

export function pruneRolling24hContactTimestamps(
  timestamps: number[],
  nowMs: number = Date.now()
): number[] {
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  if (!Array.isArray(timestamps)) return [];
  return timestamps.filter(
    (ts) => typeof ts === 'number' && !isNaN(ts) && isFinite(ts) && nowMs - ts < WINDOW_MS && ts <= nowMs + 60000
  );
}

export function countRolling24hContactCreations(
  timestamps: number[],
  nowMs: number = Date.now()
): number {
  return pruneRolling24hContactTimestamps(timestamps, nowMs).length;
}

/**
 * Counts NEW outgoing online transaction requests across ALL peers within the rolling last 24 hours
 * (excludes settlement requests and direct entries; deduplicated by originalTxId || id).
 */
export function getDailyGlobalOnlineRequestCount(
  transactions: Partial<Transaction>[],
  myUsername?: string,
  nowMs: number = Date.now()
): number {
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const myClean = cleanUsername(myUsername);
  const seenKeys = new Set<string>();
  let count = 0;

  for (const t of transactions) {
    if (!t) continue;
    if ((t.isDirectCashflow && !t.isRequestCashflow) || t.isDirectDebt) continue;
    if (isSettlementTransaction(t)) continue;

    if (myClean && t.senderUsername && cleanUsername(t.senderUsername) !== myClean) continue;
    if (
      myClean &&
      t.targetUsername &&
      cleanUsername(t.targetUsername) === myClean &&
      (!t.senderUsername || cleanUsername(t.senderUsername) !== myClean)
    ) {
      continue;
    }
    if (!t.targetUsername && !(t.contactName && String(t.contactName).startsWith('@'))) continue;

    const txTime = new Date(t.date || t.createdAt || '').getTime();
    if (isNaN(txTime) || nowMs - txTime >= WINDOW_MS || txTime > nowMs + 60000) continue;

    const key = String(t.originalTxId || t.id || '');
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }
    count++;
  }

  return count;
}

/**
 * Counts currently PENDING_APPROVAL outgoing online requests sent by the user to a specific peer
 * (excludes settlement requests and direct entries).
 */
export function getPendingRequestCountForPeer(
  transactions: Partial<Transaction>[],
  params: {
    myUsername?: string;
    contactId?: string;
    contactName?: string;
    targetUsername?: string;
  }
): number {
  const myClean = cleanUsername(params.myUsername);
  const contactIdentifier = String(params.contactName || '').trim().toLowerCase();
  const targetClean = cleanUsername(params.targetUsername || params.contactName);
  const seenKeys = new Set<string>();
  let count = 0;

  for (const t of transactions) {
    if (!t) continue;
    if (t.status !== 'PENDING_APPROVAL') continue;
    if ((t.isDirectCashflow && !t.isRequestCashflow) || t.isDirectDebt) continue;
    if (isSettlementTransaction(t)) continue;

    if (myClean && t.senderUsername && cleanUsername(t.senderUsername) !== myClean) continue;
    if (
      myClean &&
      t.targetUsername &&
      cleanUsername(t.targetUsername) === myClean &&
      (!t.senderUsername || cleanUsername(t.senderUsername) !== myClean)
    ) {
      continue;
    }

    const matchesContact =
      Boolean(params.contactId && t.contactId && t.contactId === params.contactId) ||
      Boolean(contactIdentifier && t.contactName && t.contactName.toLowerCase() === contactIdentifier) ||
      Boolean(targetClean && t.targetUsername && cleanUsername(t.targetUsername) === targetClean) ||
      Boolean(targetClean && t.contactName && cleanUsername(t.contactName) === targetClean);

    if (!matchesContact) continue;

    const key = String(t.originalTxId || t.id || '');
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }
    count++;
  }

  return count;
}

/**
 * Counts direct transactions (direct debts and direct cashflows) created within the rolling last 24 hours.
 */
export function getDailyDirectTransactionCount(
  transactions: Partial<Transaction>[],
  nowMs: number = Date.now()
): number {
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const seenKeys = new Set<string>();
  let count = 0;

  for (const t of transactions) {
    if (!t) continue;
    const isDirect = Boolean(t.isDirectDebt || (t.isDirectCashflow && !t.isRequestCashflow));
    if (!isDirect) continue;
    if (isSettlementTransaction(t)) continue;

    const txTime = new Date(t.date || t.createdAt || '').getTime();
    if (isNaN(txTime) || nowMs - txTime >= WINDOW_MS || txTime > nowMs + 60000) continue;

    const key = String(t.originalTxId || t.id || '');
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }
    count++;
  }

  return count;
}

/**
 * Counts active unsettled, non-rejected transactions in the account ledger.
 */
export function getActiveUnsettledTransactionCount(
  transactions: Partial<Transaction>[]
): number {
  const inactiveKeys = new Set<string>();
  for (const t of transactions) {
    if (!t) continue;
    const isSettle = isSettlementTransaction(t);
    const isInactive =
      Boolean(t.settled) ||
      isCancelledOrRejectedTransaction(t) ||
      (isSettle && t.status === 'CONFIRMED');
    if (isInactive) {
      if (t.id) inactiveKeys.add(String(t.id));
      if (t.originalTxId && (!isSettle || String(t.id || '').startsWith('tx_mirror_') || String(t.originalTxId).startsWith('tx-settle-'))) {
        inactiveKeys.add(String(t.originalTxId));
      }
    }
  }

  const seenKeys = new Set<string>();
  let count = 0;

  for (const t of transactions) {
    if (!t) continue;
    const isSettle = isSettlementTransaction(t);
    if (t.settled || isCancelledOrRejectedTransaction(t)) continue;
    if (isSettle && t.status === 'CONFIRMED') continue;
    const idStr = t.id ? String(t.id) : '';
    const origStr =
      t.originalTxId && (!isSettle || idStr.startsWith('tx_mirror_') || String(t.originalTxId).startsWith('tx-settle-'))
        ? String(t.originalTxId)
        : '';
    if ((idStr && inactiveKeys.has(idStr)) || (origStr && inactiveKeys.has(origStr))) continue;

    const key = origStr || idStr;
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    }
    count++;
  }

  return count;
}

export const DIRECT_DUPLICATE_WINDOW_MS = 10 * 1000;

/**
 * Prevents identical direct transactions (same amount, direction, contact, category, currency)
 * within a 10-second window so client and server stay synchronized on duplicate protection.
 */
export function isDuplicateDirectTransaction(
  candidate: {
    id?: string;
    isDirectDebt?: boolean;
    isDirectCashflow?: boolean;
    isRequestCashflow?: boolean;
    flowType?: string;
    originalAmount?: number;
    signedAmount?: number;
    targetUsername?: string;
    contactName?: string;
    category?: string;
    originalCurrency?: string;
    date?: string;
    createdAt?: string;
  },
  existingTransactions: Array<Omit<Partial<Transaction>, 'originalCurrency'> & { originalCurrency?: string }>,
  nowMs: number = Date.now()
): boolean {
  const isCandidateDirect = Boolean(
    candidate.isDirectDebt || (candidate.isDirectCashflow && !candidate.isRequestCashflow)
  );
  if (!isCandidateDirect) return false;

  const candCurr = String(candidate.originalCurrency || 'USD').trim().toUpperCase() as CurrencyCode;
  const candAmt = roundCurrencyAmount(
    Math.abs(Number(candidate.originalAmount ?? candidate.signedAmount ?? 0)),
    candCurr
  );
  const candSign = (Number(candidate.signedAmount) || 0) < 0 ? -1 : 1;
  const candTarget = cleanUsername(candidate.targetUsername || candidate.contactName || '');
  const candCat = String(candidate.category || '').trim().toLowerCase();
  const candTime = new Date(candidate.date || candidate.createdAt || nowMs).getTime();

  for (const ex of existingTransactions) {
    if (!ex) continue;
    const isExDirect = Boolean(ex.isDirectDebt || (ex.isDirectCashflow && !ex.isRequestCashflow));
    if (!isExDirect || isSettlementTransaction(ex as Partial<Transaction>)) continue;
    if (candidate.id && ex.id && candidate.id === ex.id) continue;

    const exTime = new Date(ex.date || ex.createdAt || '').getTime();
    if (isNaN(exTime) || Math.abs(candTime - exTime) > DIRECT_DUPLICATE_WINDOW_MS) continue;

    const exCurr = String(ex.originalCurrency || 'USD').trim().toUpperCase() as CurrencyCode;
    const exAmt = roundCurrencyAmount(Math.abs(Number(ex.originalAmount ?? ex.signedAmount ?? 0)), exCurr);
    const exSign = (Number(ex.signedAmount) || 0) < 0 ? -1 : 1;
    const exTarget = cleanUsername(ex.targetUsername || ex.contactName || '');
    const exCat = String(ex.category || '').trim().toLowerCase();

    if (
      candAmt === exAmt &&
      candSign === exSign &&
      candTarget === exTarget &&
      candCat === exCat &&
      candCurr === exCurr
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Determines whether confirming an incoming online transaction results in a physical cash outflow
 * from the confirming user's wallet. Settlements (which represent incoming repayments to a creditor),
 * dated cashflow requests, and incoming borrowed loans (signedAmount > 0) are NOT outflows.
 */
export function isConfirmOutflowTransaction(tx: Partial<Transaction> | null | undefined): boolean {
  if (!tx) return false;
  const isSettlementTx = Boolean(
    tx.debtTransactionId ||
    String(tx.id || '').startsWith('tx-settle-') ||
    String(tx.originalTxId || '').startsWith('tx-settle-') ||
    tx.subType === 'SETTLEMENT' ||
    (tx.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل/i.test(String(tx.note)))
  );
  const isDatedRequestCashflow = Boolean(tx.isRequestCashflow && tx.dueDate);
  if (isSettlementTx || isDatedRequestCashflow) return false;
  const isMirror = String(tx.id || '').startsWith('tx_mirror_');
  const signed = Number(tx.signedAmount || 0);
  return (
    signed < 0 ||
    tx.flowType === 'EXPENSE' ||
    (!isMirror && tx.flowType === 'YOU_PAID_THEM' && signed <= 0)
  );
}

export const UNIFIED_LIMIT_REACHED_AR = 'تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.';
export const UNIFIED_LIMIT_REACHED_EN = 'Maximum limit reached. Please try again after 24 hours.';

export function getUnifiedLimitReachedMessage(isArabic: boolean = true): string {
  return isArabic ? UNIFIED_LIMIT_REACHED_AR : UNIFIED_LIMIT_REACHED_EN;
}

export const PENDING_PEER_LIMIT_REACHED_AR =
  'عذراً، لديك طلبات معلّقة كثيرة مع هذا الطرف؛ يُرجى انتظار قبول أو رفض أحدها قبل إرسال طلب جديد.';
export const PENDING_PEER_LIMIT_REACHED_EN =
  'Too many pending requests with this peer; please wait for one to be accepted or declined before sending another.';

export function getPendingPeerLimitReachedMessage(isArabic: boolean = true): string {
  return isArabic ? PENDING_PEER_LIMIT_REACHED_AR : PENDING_PEER_LIMIT_REACHED_EN;
}

export const PENDING_TX_REQUEST_EXPIRATION_MS = 7 * 24 * 60 * 60 * 1000;

export interface PrunedPendingRequestsResult {
  transactions: Transaction[];
  changed: boolean;
  expiredPendingTxIds: string[];
  expiredSettleTxIds: string[];
  expiredModTxIds: string[];
  expiredExtTxIds: string[];
}

export function pruneExpiredPendingRequests(
  transactions: Transaction[],
  nowMs: number = Date.now()
): PrunedPendingRequestsResult {
  if (!Array.isArray(transactions) || transactions.length === 0) {
    return {
      transactions: Array.isArray(transactions) ? transactions : [],
      changed: false,
      expiredPendingTxIds: [],
      expiredSettleTxIds: [],
      expiredModTxIds: [],
      expiredExtTxIds: [],
    };
  }

  const expiredPendingTxIds = new Set<string>();
  const expiredSettlementDebtIds = new Set<string>();
  const expiredSettleTxIds = new Set<string>();
  const expiredModTxIds = new Set<string>();
  const expiredExtTxIds = new Set<string>();

  const addCanonicalId = (targetSet: Set<string>, rawId: any) => {
    if (!rawId) return;
    const str = String(rawId);
    targetSet.add(str);
    const stripped = str.replace(/^tx_mirror_/, '');
    if (stripped) targetSet.add(stripped);
  };
  const hasCanonicalId = (targetSet: Set<string>, rawId: any): boolean => {
    if (!rawId) return false;
    const str = String(rawId);
    if (targetSet.has(str)) return true;
    const stripped = str.replace(/^tx_mirror_/, '');
    return Boolean(stripped && targetSet.has(stripped));
  };

  for (const tx of transactions) {
    if (!tx) continue;
    const isPendingStatus = (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') && !tx.isDirectCashflow;
    if (isPendingStatus) {
      const rawTs = (tx as any).serverQuotaAt || tx.createdAt || tx.date || tx.updatedAt;
      const ts = rawTs ? new Date(rawTs).getTime() : NaN;
      if (!isNaN(ts) && nowMs - ts >= PENDING_TX_REQUEST_EXPIRATION_MS) {
        if (isSettlementTransaction(tx)) {
          addCanonicalId(expiredPendingTxIds, tx.id);
          addCanonicalId(expiredSettleTxIds, tx.id);
          const parentDebtId = tx.debtTransactionId || tx.originalTxId;
          addCanonicalId(expiredSettlementDebtIds, parentDebtId);
        } else {
          addCanonicalId(expiredPendingTxIds, tx.id);
          addCanonicalId(expiredPendingTxIds, tx.originalTxId);
          addCanonicalId(expiredSettlementDebtIds, tx.debtTransactionId);
        }
      }
    }
    if (tx.pendingSettlement?.status === 'PENDING') {
      const rawSettleTs = tx.pendingSettlement.requestedAt || tx.updatedAt;
      const settleTs = rawSettleTs ? new Date(rawSettleTs).getTime() : NaN;
      const sTxId = tx.pendingSettlement.settlementTxId ? String(tx.pendingSettlement.settlementTxId) : '';
      if ((!isNaN(settleTs) && nowMs - settleTs >= PENDING_TX_REQUEST_EXPIRATION_MS) || hasCanonicalId(expiredPendingTxIds, sTxId)) {
        addCanonicalId(expiredPendingTxIds, sTxId);
        addCanonicalId(expiredSettleTxIds, sTxId);
        addCanonicalId(expiredSettleTxIds, tx.id);
        addCanonicalId(expiredSettleTxIds, tx.originalTxId);
      }
    }
    if (tx.pendingAmountModification?.status === 'PENDING') {
      const rawModTs = tx.pendingAmountModification.requestedAt || tx.updatedAt;
      const modTs = rawModTs ? new Date(rawModTs).getTime() : NaN;
      if (!isNaN(modTs) && nowMs - modTs >= PENDING_TX_REQUEST_EXPIRATION_MS) {
        addCanonicalId(expiredModTxIds, tx.id);
        addCanonicalId(expiredModTxIds, tx.originalTxId);
      }
    }
    if (tx.pendingExtension?.status === 'PENDING') {
      const rawExtTs = tx.pendingExtension.requestedAt || tx.updatedAt;
      const extTs = rawExtTs ? new Date(rawExtTs).getTime() : NaN;
      if (!isNaN(extTs) && nowMs - extTs >= PENDING_TX_REQUEST_EXPIRATION_MS) {
        addCanonicalId(expiredExtTxIds, tx.id);
        addCanonicalId(expiredExtTxIds, tx.originalTxId);
      }
    }
  }

  if (
    expiredPendingTxIds.size === 0 &&
    expiredSettlementDebtIds.size === 0 &&
    expiredSettleTxIds.size === 0 &&
    expiredModTxIds.size === 0 &&
    expiredExtTxIds.size === 0
  ) {
    return {
      transactions,
      changed: false,
      expiredPendingTxIds: [],
      expiredSettleTxIds: [],
      expiredModTxIds: [],
      expiredExtTxIds: [],
    };
  }

  let changed = false;
  const nextTransactions: Transaction[] = [];

  for (const tx of transactions) {
    if (!tx) continue;
    const isPendingStatus = (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') && !tx.isDirectCashflow;
    if (isPendingStatus) {
      const isExpired =
        hasCanonicalId(expiredPendingTxIds, tx.id) ||
        hasCanonicalId(expiredPendingTxIds, tx.originalTxId) ||
        (isSettlementTransaction(tx) && hasCanonicalId(expiredSettlementDebtIds, tx.debtTransactionId));
      if (isExpired) {
        changed = true;
        continue;
      }
    }

    let nextTx = tx;
    let txMutated = false;

    if (tx.pendingSettlement?.status === 'PENDING') {
      const sTxId = tx.pendingSettlement.settlementTxId ? String(tx.pendingSettlement.settlementTxId) : '';
      const isExpiredSettle =
        hasCanonicalId(expiredSettleTxIds, tx.id) ||
        hasCanonicalId(expiredSettleTxIds, tx.originalTxId) ||
        hasCanonicalId(expiredSettlementDebtIds, tx.id) ||
        hasCanonicalId(expiredSettlementDebtIds, tx.originalTxId) ||
        hasCanonicalId(expiredPendingTxIds, sTxId) ||
        hasCanonicalId(expiredSettleTxIds, sTxId);
      if (isExpiredSettle) {
        nextTx = { ...nextTx };
        delete nextTx.pendingSettlement;
        txMutated = true;
      }
    }

    if (nextTx.pendingAmountModification?.status === 'PENDING') {
      if (hasCanonicalId(expiredModTxIds, tx.id) || hasCanonicalId(expiredModTxIds, tx.originalTxId)) {
        if (!txMutated) nextTx = { ...nextTx };
        delete nextTx.pendingAmountModification;
        txMutated = true;
      }
    }

    if (nextTx.pendingExtension?.status === 'PENDING') {
      if (hasCanonicalId(expiredExtTxIds, tx.id) || hasCanonicalId(expiredExtTxIds, tx.originalTxId)) {
        if (!txMutated) nextTx = { ...nextTx };
        delete nextTx.pendingExtension;
        txMutated = true;
      }
    }

    if (txMutated) changed = true;
    nextTransactions.push(nextTx);
  }

  return {
    transactions: nextTransactions,
    changed,
    expiredPendingTxIds: Array.from(expiredPendingTxIds),
    expiredSettleTxIds: Array.from(expiredSettleTxIds),
    expiredModTxIds: Array.from(expiredModTxIds),
    expiredExtTxIds: Array.from(expiredExtTxIds),
  };
}

export type ContactsViewCategory = 'FRIENDS' | 'CONTACTS';
export const CONTACTS_VIEW_TAB_STORAGE_KEY = 'fairshare_contacts_view_tab_v3';

/**
 * Resolves which sub-tab ('FRIENDS' | 'CONTACTS') should become active after adding a contact.
 * Creating a local contact ALWAYS switches/keeps view in 'CONTACTS' (جهات الاتصال) so it never
 * hides or appears misplaced under 'FRIENDS' (الأصدقاء).
 */
export function resolveCategoryAfterContactCreation(
  contact?: Pick<Contact, 'id' | 'isFriend' | 'isOnlineLocal' | 'isOnlineVerified' | 'username' | 'name'> | null
): ContactsViewCategory {
  if (!contact) return 'CONTACTS';
  return isLocalContact(contact) ? 'CONTACTS' : 'FRIENDS';
}

/**
 * Builds deduplicated active contacts list separated strictly by identity class:
 * - Friends deduplicate by canonical username ('friend:<username>')
 * - Local contacts deduplicate by unique contact ID ('online:local:<id>')
 * Also auto-synthesizes missing verified friend entries for active confirmed peer debts,
 * never converting or colliding with local contacts.
 */
export function deduplicateContactsForCategory(
  contacts: Contact[],
  transactions: Transaction[],
  currentUsername?: string | null,
  defaultAvatarColor: string = 'from-emerald-500 to-teal-600',
  unfriendedUsernames?: Iterable<string>
): Contact[] {
  const unarchived = (contacts || []).filter((c) => c && !c.isArchived && isContactOnline(c));
  const unfriendedSet = new Set<string>();
  if (unfriendedUsernames) {
    for (const u of unfriendedUsernames) {
      const cleanU = cleanUsername(u);
      if (cleanU) unfriendedSet.add(cleanU);
    }
  }

  // Sort friends so UUIDv4-prefixed IDs ('c-online-friend-') win over legacy 'c-online-<username>'
  const prioritized = [...unarchived].sort((a, b) => {
    const aIsNew = String(a?.id || '').startsWith('c-online-friend-') ? 1 : 0;
    const bIsNew = String(b?.id || '').startsWith('c-online-friend-') ? 1 : 0;
    return bIsNew - aIsNew;
  });

  const seen = new Set<string>();
  const existingIds = new Set<string>(
    (contacts || []).map((c) => String(c?.id || '').trim()).filter(Boolean)
  );
  const deduplicated: Contact[] = [];

  for (const c of prioritized) {
    if (!c) continue;
    const cleanName = cleanUsername(c.username || c.name);
    const isFriend = isFriendContact(c);
    if (isFriend && (c.unfriendedAt || (cleanName && unfriendedSet.has(cleanName)))) {
      continue;
    }
    const key = isFriend ? `friend:${cleanName}` : `online:local:${c.id || cleanName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduplicated.push(c);
  }

  const myClean = cleanUsername(currentUsername);
  for (const tx of transactions || []) {
    if (
      !tx ||
      tx.isDeletedPeerSnapshot ||
      tx.isFormerFriendTx ||
      tx.isArchived ||
      !isTransactionOnline(tx) ||
      isTransactionSettled(tx) ||
      !isDebtTransaction(tx) ||
      tx.isDirectDebt ||
      tx.status !== 'CONFIRMED'
    ) {
      continue;
    }
    if (
      tx.contactId &&
      (tx.contactId.startsWith('c-online-local-') ||
        tx.contactId.startsWith('c-local-') ||
        (tx.contactId.startsWith('c-') && !tx.contactId.startsWith('c-online-')))
    ) {
      continue;
    }
    const sClean = cleanUsername(tx.senderUsername);
    const tgClean = cleanUsername(tx.targetUsername);
    const isSenderMe = Boolean(myClean && sClean === myClean);
    const isTargetMe = Boolean(myClean && tgClean === myClean);
    let peer = '';
    if (isSenderMe) peer = tgClean || cleanUsername(tx.contactName);
    else if (isTargetMe) peer = sClean || cleanUsername(tx.contactName);
    else peer = sClean !== myClean ? sClean : tgClean;

    if (!peer || peer === 'حسابي' || peer === 'my account' || peer === myClean || unfriendedSet.has(peer)) continue;
    const onlineKey = `friend:${peer}`;
    if (!seen.has(onlineKey)) {
      seen.add(onlineKey);
      const existingMatch = (contacts || []).find(
        (c) => isFriendContact(c) && cleanUsername(c.username || c.name) === peer
      );
      if (existingMatch?.isArchived) continue;
      const synthId = existingMatch?.id || generateRandomFriendContactId(existingIds);
      existingIds.add(synthId);
      deduplicated.push({
        id: synthId,
        name: `@${peer}`,
        username: peer,
        userId: existingMatch?.userId,
        avatarColor: existingMatch?.avatarColor || defaultAvatarColor,
        avatarImage: existingMatch?.avatarImage,
        createdAt: tx.date || new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        isOnlineLocal: false,
      });
    }
  }

  return deduplicated;
}

/**
 * Strictly filters contacts into either 'FRIENDS' or 'CONTACTS' without cross-category leakage,
 * and applies optional search query matching.
 */
export function filterContactsForTab(
  contacts: Contact[],
  viewCategory: ContactsViewCategory,
  searchQuery: string = '',
  matchesFn?: (c: Contact, query: string) => boolean
): Contact[] {
  const list = (contacts || []).filter((c) =>
    viewCategory === 'FRIENDS' ? isFriendContact(c) : isLocalContact(c)
  );
  if (!searchQuery.trim()) return list;
  if (matchesFn) {
    return list.filter((c) => matchesFn(c, searchQuery));
  }
  const q = searchQuery.toLowerCase().trim();
  const cleanQ = cleanUsername(q);
  return list.filter((c) => {
    const nameMatch = (c.name || '').toLowerCase().includes(q);
    const userClean = cleanUsername(c.username);
    const userMatch = Boolean(userClean && (userClean.includes(cleanQ || q) || `@${userClean}`.includes(q)));
    const notesMatch = Boolean(c.notes?.toLowerCase().includes(q));
    const phoneMatch = Boolean(c.phone?.includes(q));
    return nameMatch || userMatch || notesMatch || phoneMatch;
  });
}

export function isOnlineDirectTransaction(t: Transaction): boolean {
  if (!t) return false;
  if (t.isRequestCashflow) return false;
  if (t.isDirectDebt || t.isDirectCashflow) return true;
  if (t.targetUsername || t.senderUsername || t.status === 'PENDING_APPROVAL') return false;
  return true;
}

export function isAcceptedFriendTarget(
  input: string,
  acceptedFriends: string[] = [],
  contacts: Contact[] = []
): boolean {
  const cleanTarget = cleanUsername(input);
  if (!cleanTarget) return false;
  if (acceptedFriends.some((f) => cleanUsername(f) === cleanTarget)) return true;
  return contacts.some(
    (c) =>
      isFriendContact(c) &&
      (cleanUsername(c.username) === cleanTarget || cleanUsername(c.name) === cleanTarget)
  );
}

export function isTransactionDeleteDisabled(
  tx: Transaction,
  _isOnlineMode: boolean = true,
  currentUsername?: string
): boolean {
  if (!tx) return false;
  if (isTransactionImmutableHistoryRecord(tx)) return true;
  if (isCancelledOrRejectedTransaction(tx)) {
    return false;
  }

  // Direct transactions (cashflows & direct debts, settled or unsettled, dated or undated)
  // are ALWAYS deletable regardless of mode or settled state.
  if (!isRequestOrBilateralTransaction(tx)) {
    return false;
  }

  const st = String(tx.status || '').toUpperCase();
  const isPending = st === 'PENDING_APPROVAL' || st === 'PENDING';

  // Accepted (CONFIRMED), ended/settled (SETTLED / settled / remainingAmount <= 0),
  // or immutable request transactions can NEVER be deleted.
  if (
    st === 'CONFIRMED' ||
    st === 'SETTLED' ||
    Boolean(tx.settled) ||
    Boolean((tx as any).isSettled) ||
    (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0) ||
    Boolean(tx.isImmutable) ||
    Boolean(tx.confirmedBy)
  ) {
    return true;
  }

  const myClean = currentUsername ? cleanUsername(currentUsername) : '';
  const isMirror = Boolean(tx.id?.startsWith('tx_mirror_'));
  if (isPending) {
    if (!myClean || isMirror) return true;
    const isSender =
      (Boolean(tx.senderUsername) && cleanUsername(tx.senderUsername) === myClean) ||
      (!tx.senderUsername && (!tx.targetUsername || cleanUsername(tx.targetUsername) !== myClean));
    return !isSender;
  }

  return true;
}

export function canEditTransactionDirectly(tx: Transaction): boolean {
  if (!tx) return false;
  if (isTransactionImmutableHistoryRecord(tx)) return false;
  const isReqCashflow = Boolean(tx.isRequestCashflow);
  const cfKind = getTransactionCashflowKind(tx);
  return Boolean(
    (tx.isDirectCashflow && !isReqCashflow) ||
      (cfKind !== null && !isReqCashflow) ||
      Boolean(tx.isDirectDebt)
  );
}

export function requiresPeerModificationApproval(
  tx: Transaction,
  previewDelta: number,
  _isCreditor: boolean,
  isOnlineMode: boolean = true
): boolean {
  if (!tx) return false;
  return (
    tx.status !== 'PENDING_APPROVAL' &&
    isOnlineMode &&
    !tx.isDirectDebt &&
    !(tx.isDirectCashflow && !tx.isRequestCashflow) &&
    Boolean(tx.targetUsername || tx.senderUsername) &&
    Math.abs(previewDelta) > 0.001
  );
}

/**
 * Computes total archived persons count consistently across navigation badges and ArchiveView:
 * archived contact cards + unique deleted-account groups + unique unmerged former-friend groups.
 */
export function computeArchivePersonsCount(
  archivedContacts: Contact[] = [],
  transactions: Transaction[] = [],
  currentUsername?: string | null,
  currentUserId?: string | null
): number {
  const archivedFriendUserIds = new Set<string>();
  const dedupedArchivedContactsCount = (() => {
    let count = 0;
    for (const c of archivedContacts || []) {
      if (!c) continue;
      if (isFriendContact(c)) {
        const uid = String(c.userId || '').trim().toLowerCase();
        if (uid) {
          if (archivedFriendUserIds.has(uid)) continue;
          archivedFriendUserIds.add(uid);
        }
      }
      count += 1;
    }
    return count;
  })();

  const deletedKeys = new Set<string>();
  const formerKeys = new Set<string>();
  for (const tx of transactions || []) {
    if (!tx || !isTransactionOnline(tx)) continue;
    if (tx.isDeletedPeerSnapshot) {
      if (
        !tx.isArchived &&
        (archivedContacts || []).some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername, currentUserId))
      ) {
        continue;
      }
      const deletedUid = String(tx.deletedPeerUserId || '').trim().toLowerCase();
      const rawContactClean = cleanUsername(tx.contactName);
      const isGenericLabel = ['حساب محذوف', 'الحساب محذوف', 'deleted account', ''].includes(rawContactClean);
      const peerUsername = cleanUsername(tx.deletedPeerUsername || (!isGenericLabel ? rawContactClean : ''));
      const groupKey = deletedUid || (peerUsername ? `user:${peerUsername}` : 'deleted_unknown');
      deletedKeys.add(groupKey);
      continue;
    }
    if (tx.isArchived && tx.isFormerFriendTx) {
      let peerUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
      if (!peerUid) {
        const sUid = String(tx.senderUserId || '').trim().toLowerCase();
        const tUid = String(tx.targetUserId || '').trim().toLowerCase();
        if (sUid && archivedFriendUserIds.has(sUid)) peerUid = sUid;
        else if (tUid && archivedFriendUserIds.has(tUid)) peerUid = tUid;
      }
      if (peerUid && archivedFriendUserIds.has(peerUid)) continue;
      const peerKey = cleanUsername(tx.formerFriendUsername || tx.targetUsername || tx.senderUsername || tx.contactName) || 'former_friend';
      const groupKey = peerUid || `handle:${peerKey}`;
      formerKeys.add(groupKey);
    }
  }

  return dedupedArchivedContactsCount + deletedKeys.size + formerKeys.size;
}

/**
 * Checks whether a contact can be archived by ensuring zero net balance
 * and zero unsettled obligations or active pending bilateral requests.
 */
export function canArchiveContact(
  contact: Contact,
  transactions: Transaction[],
  currentUsername?: string | null,
  currentUserId?: string | null
): { allowed: boolean; hasUnsettledObligation: boolean; hasNonZeroBalance: boolean } {
  const hasUnsettledObligation = (transactions || []).some((tx) => {
    if (!tx || isCancelledOrRejectedTransaction(tx)) return false;
    const isPendingAction = Boolean(
      tx.status === 'PENDING_APPROVAL' ||
      tx.status === 'PENDING' ||
      tx.pendingSettlement?.status === 'PENDING' ||
      tx.pendingAmountModification?.status === 'PENDING' ||
      tx.pendingExtension?.status === 'PENDING'
    );
    if (!isPendingAction && !isTransactionUnsettled(tx)) return false;
    return (
      tx.contactId === contact.id ||
      (!tx.contactId &&
        isTransactionAssociatedWithContact(tx, contact, currentUsername, currentUserId))
    );
  });

  const hasNonZeroBalance = Math.abs(contact.netBalanceUSD || 0) > 0.01;
  return {
    allowed: !hasNonZeroBalance && !hasUnsettledObligation,
    hasUnsettledObligation,
    hasNonZeroBalance,
  };
}

/**
 * Applies a contact update across contacts and associated transactions
 * while preserving Friend vs Local Contact isolation and recalculating balances.
 */
export function applyContactUpdateToState(params: {
  contacts: Contact[];
  transactions: Transaction[];
  updatedContact: Contact;
  activeAccountName?: string | null;
  authUsername?: string | null;
  authUserId?: string | null;
  isArabic?: boolean;
}): {
  blockedSelfName: boolean;
  contacts: Contact[];
  transactions: Transaction[];
} {
  const {
    contacts,
    transactions,
    updatedContact,
    activeAccountName,
    authUsername,
    authUserId,
  } = params;

  const oldContact = (contacts || []).find((c) => c.id === updatedContact.id);
  const oldId = oldContact?.id || updatedContact.id;
  const oldName = (oldContact?.name || '').trim();
  const oldUsername = (oldContact?.username || '').trim();
  const oldCleanName = cleanUsername(oldName);
  const oldCleanUser = cleanUsername(oldUsername);

  const newName = (updatedContact.name || '').trim();
  const newUsername = (updatedContact.username || '').trim();
  const newCleanName = cleanUsername(newName);
  const newCleanUser = cleanUsername(newUsername);

  const blockedSelfName = Boolean(
    !oldContact?.isFriend &&
    (isSelfUsername(newName, { username: authUsername, id: authUserId }) ||
      isSelfUsername(newName, { name: activeAccountName, id: authUserId }))
  );
  if (blockedSelfName) {
    return { blockedSelfName: true, contacts, transactions };
  }

  const targetIsFriend = isFriendContact(oldContact || updatedContact);
  const nowUpdateIso = new Date().toISOString();
  const updatedContacts = (contacts || []).map((c) => {
    const cClean = cleanUsername(c.username || c.name);
    const sameKind = isFriendContact(c) === targetIsFriend;
    if (
      c.id === updatedContact.id ||
      (oldId && c.id === oldId) ||
      (sameKind && ((oldCleanName && cClean === oldCleanName) || (oldCleanUser && cClean === oldCleanUser)))
    ) {
      const isFriend = isFriendContact(c);
      return {
        ...c,
        ...updatedContact,
        name: isFriend ? c.name : updatedContact.name,
        username: isFriend
          ? (c.username ||
              cleanUsername(
                c.id?.startsWith('c-online-') &&
                !c.id.startsWith('c-online-friend-') &&
                !c.id.startsWith('c-online-local-')
                  ? c.id.replace('c-online-', '')
                  : c.name
              ))
          : undefined,
        isFriend,
        isOnlineLocal: !isFriend,
        isOnlineVerified: isFriend ? (c.isOnlineVerified ?? true) : false,
        customColorSet: true,
        updatedAt: nowUpdateIso,
      };
    }
    return c;
  });

  const updatedTxs = (transactions || []).map((tx) => {
    const txCId = String(tx.contactId || '').trim().toLowerCase();
    const txIsDirectLocal = Boolean(
      tx.isDirectDebt ||
      (tx.isDirectCashflow && !tx.isRequestCashflow) ||
      txCId.startsWith('c-online-local-') ||
      txCId.startsWith('c-local-')
    );
    const txIsPeerRequest = Boolean(
      tx.isRequestCashflow ||
      Boolean(tx.targetUsername) ||
      (txCId.startsWith('c-online-') && !txCId.startsWith('c-online-local-'))
    );
    if (targetIsFriend && txIsDirectLocal) return tx;
    if (!targetIsFriend && txIsPeerRequest) return tx;

    const txCName = cleanUsername(tx.contactName);
    const txSender = cleanUsername(tx.senderUsername);
    const txTarget = cleanUsername(tx.targetUsername);

    const isMatch =
      (oldId && txCId === String(oldId).trim().toLowerCase()) ||
      (updatedContact.id && txCId === String(updatedContact.id).trim().toLowerCase()) ||
      (!txCId && oldCleanName && txCName === oldCleanName) ||
      (targetIsFriend && oldCleanUser && (txCName === oldCleanUser || txSender === oldCleanUser || txTarget === oldCleanUser)) ||
      (!txCId && newCleanName && txCName === newCleanName) ||
      (targetIsFriend && newCleanUser && (txCName === newCleanUser || txSender === newCleanUser || txTarget === newCleanUser)) ||
      (oldContact && isTransactionAssociatedWithContact(tx, oldContact, authUsername, authUserId)) ||
      isTransactionAssociatedWithContact(tx, updatedContact, authUsername, authUserId);

    if (isMatch) {
      return {
        ...tx,
        contactName: updatedContact.name,
        contactId: updatedContact.id,
        ...(targetIsFriend && updatedContact.username && txTarget === oldCleanUser ? { targetUsername: updatedContact.username } : {}),
        ...(targetIsFriend && updatedContact.username && txSender === oldCleanUser ? { senderUsername: updatedContact.username } : {}),
      };
    }
    return tx;
  });

  const recalculatedContacts = updatedContacts.map((c) => {
    const metrics = calculateContactDebtMetrics(c, updatedTxs, authUsername, authUserId);
    return {
      ...c,
      ...metrics,
    };
  });
  return {
    blockedSelfName: false,
    contacts: recalculatedContacts,
    transactions: updatedTxs,
  };
}

/**
 * Evaluates wallet cash impact and sufficiency when deleting a direct transaction
 * (direct cashflow or unsettled direct debt).
 */
export function computeDirectDeletionWalletCash(params: {
  tx: Transaction;
  currentCash: number;
  walletCurrency?: CurrencyCode;
}): {
  allowed: boolean;
  oldCashDelta: number;
  nextCash: number;
  deficitAmount: number;
  blockedAmount: number;
} {
  const { tx, currentCash, walletCurrency = 'USD' } = params;
  if (!tx || isCancelledOrRejectedTransaction(tx) || isRequestOrBilateralTransaction(tx)) {
    return { allowed: true, oldCashDelta: 0, nextCash: currentCash, deficitAmount: 0, blockedAmount: 0 };
  }

  const isDirectCashflow = Boolean(
    !tx.isDirectDebt &&
    (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE')
  );

  if (isDirectCashflow) {
    let actualPaidOrCollected = 0;
    if (!tx.dueDate || tx.settled) {
      actualPaidOrCollected = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
    } else {
      const orig = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount);
      if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
        actualPaidOrCollected = tx.repaymentHistory.reduce((s, r) => s + (r.amount || 0), 0);
      } else if (Array.isArray((tx as any).repayments) && (tx as any).repayments.length > 0) {
        actualPaidOrCollected = (tx as any).repayments.reduce((s: number, r: any) => s + (r.amount || 0), 0);
      } else if (tx.remainingAmount !== undefined) {
        actualPaidOrCollected = Math.max(0, orig - tx.remainingAmount);
      }
    }

    if (actualPaidOrCollected > 0) {
      const txCashAmt = convertForTransaction(
        tx,
        actualPaidOrCollected,
        (tx.originalCurrency || 'USD') as CurrencyCode,
        walletCurrency
      );
      const oldCashDelta = (tx.flowType === 'EXPENSE' || tx.signedAmount < 0) ? -txCashAmt : txCashAmt;
      const nextCash = roundCurrencyAmount(currentCash - oldCashDelta, walletCurrency);
      if (oldCashDelta > 0 && currentCash - oldCashDelta < -0.001) {
        return {
          allowed: false,
          oldCashDelta,
          nextCash,
          deficitAmount: Math.abs(currentCash - oldCashDelta),
          blockedAmount: oldCashDelta,
        };
      }
      return { allowed: true, oldCashDelta, nextCash, deficitAmount: 0, blockedAmount: 0 };
    }
    return { allowed: true, oldCashDelta: 0, nextCash: currentCash, deficitAmount: 0, blockedAmount: 0 };
  }

  const isDebtSettled = Boolean(
    tx.settled ||
    (tx as any).isSettled ||
    String(tx.status || '').toUpperCase() === 'SETTLED' ||
    (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0)
  );
  if (!isDebtSettled && String(tx.status || '').toUpperCase() !== 'PENDING_APPROVAL') {
    const unrepaidAmt = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount));
    const txCashAmt = tx.originalCurrency && unrepaidAmt !== undefined
      ? convertForTransaction(tx, unrepaidAmt, tx.originalCurrency, walletCurrency)
      : convertForTransaction(tx, unrepaidAmt, 'USD', walletCurrency);
    const isBorrowing = tx.signedAmount > 0 || tx.flowType === 'THEY_GAVE_YOU';
    const oldCashDelta = isBorrowing ? txCashAmt : -txCashAmt;
    const nextCash = roundCurrencyAmount(currentCash - oldCashDelta, walletCurrency);
    if (isBorrowing && currentCash - txCashAmt < -0.001) {
      return {
        allowed: false,
        oldCashDelta,
        nextCash,
        deficitAmount: Math.abs(currentCash - txCashAmt),
        blockedAmount: txCashAmt,
      };
    }
    return { allowed: true, oldCashDelta, nextCash, deficitAmount: 0, blockedAmount: 0 };
  }

  return { allowed: true, oldCashDelta: 0, nextCash: currentCash, deficitAmount: 0, blockedAmount: 0 };
}

/**
 * Computes USD balance delta for a debt repayment respecting FIXED_AT_CREATION
 * creation-time locked rate / proportional USD lock vs FLOATING_MARKET_RATE live conversion.
 */
export function computeRepaymentDeltaInUSD(
  tx: Pick<Transaction, 'settlementRateType' | 'originalAmount' | 'signedAmount' | 'originalCurrency' | 'fixedRateFromUSD' | 'fixedRatesFromUSD'>,
  payAmt: number,
  isDebtor: boolean
): number {
  const actualRepayDelta = isDebtor ? -payAmt : payAmt;
  const origAmount = tx.originalAmount !== undefined ? tx.originalAmount : Math.abs(tx.signedAmount || 0);
  const txCurr = (tx.originalCurrency || 'USD') as CurrencyCode;
  if (tx.settlementRateType === 'FIXED_AT_CREATION') {
    if (origAmount > 0 && Math.abs(tx.signedAmount || 0) > 0) {
      return (isDebtor ? -1 : 1) * Math.abs(tx.signedAmount || 0) * (payAmt / origAmount);
    }
    const lockedRate =
      (tx.fixedRatesFromUSD && Number(tx.fixedRatesFromUSD[txCurr]) > 0 ? Number(tx.fixedRatesFromUSD[txCurr]) : 0) ||
      (tx.fixedRateFromUSD && Number(tx.fixedRateFromUSD) > 0 ? Number(tx.fixedRateFromUSD) : 0);
    if (lockedRate > 0) {
      const rawUsd = actualRepayDelta / lockedRate;
      return Math.round(rawUsd * 1e6) / 1e6;
    }
  }
  return convertBetweenCurrencies(actualRepayDelta, txCurr, 'USD');
}

export function isOnlineRequestTransaction(t: Transaction): boolean {
  return !isOnlineDirectTransaction(t);
}

export function hasTransactionDueDatePassed(t: Transaction, now = Date.now()): boolean {
  if (!hasTransactionDueDate(t)) return false;
  const dueTime = new Date(t.dueDate!).getTime();
  return !isNaN(dueTime) && dueTime < now;
}

export function isOverdueTransaction(t: Transaction, now = Date.now()): boolean {
  return isTransactionUnsettled(t) && hasTransactionDueDatePassed(t, now);
}

export function isSettledOverdueTransaction(t: Transaction, now = Date.now()): boolean {
  return isTransactionSettled(t) && hasTransactionDueDatePassed(t, now);
}

export function isPendingTransactionRecord(t: Transaction): boolean {
  if (!t) return false;
  if (t.isDirectCashflow && !t.isRequestCashflow) return false;
  return (
    t.status === 'PENDING_APPROVAL' ||
    t.status === 'PENDING' ||
    t.pendingAmountModification?.status === 'PENDING'
  );
}

export function computeIsSettlementFilterVisible(params: {
  filterType: string;
  timingFilter?: string;
  sourceFilter?: string;
  txStatusFilter?: string;
  categoryTransactions?: Transaction[];
}): boolean {
  const {
    filterType,
    timingFilter = 'ALL',
    sourceFilter = 'ALL',
    txStatusFilter = 'ALL',
    categoryTransactions = [],
  } = params;

  if (txStatusFilter === 'PENDING' || txStatusFilter === 'REJECTED') {
    return false;
  }
  if (filterType === 'ALL' || filterType === 'DEBIT' || filterType === 'CREDIT') {
    return true;
  }
  if (timingFilter === 'DATED') {
    return true;
  }
  if (timingFilter === 'UNDATED') {
    return false;
  }
  const scopedCategory = categoryTransactions.filter((t) => {
    if (sourceFilter === 'DIRECT') return isOnlineDirectTransaction(t);
    if (sourceFilter === 'REQUEST') return isOnlineRequestTransaction(t);
    return true;
  });
  return scopedCategory.some((t) => hasTransactionDueDate(t));
}

export interface LedgerFilterOptions {
  filterType?: string;
  sourceFilter?: string;
  timingFilter?: string;
  txStatusFilter?: string;
  debtSettlementFilter?: string;
  isOverdueOnly?: boolean;
  selectedCurrencyFilter?: string;
  searchQuery?: string;
  lang?: 'ar' | 'en';
  currencyCode?: CurrencyCode;
  activeSyncMode?: string;
  nowMs?: number;
  matchesFn?: (tx: Transaction, query: string, lang?: 'ar' | 'en') => boolean;
}

export function filterLedgerTransactions(
  transactions: Transaction[],
  opts: LedgerFilterOptions = {}
): {
  activeTransactions: Transaction[];
  categoryTransactions: Transaction[];
  isSettlementFilterVisible: boolean;
  filteredTransactions: Transaction[];
  filteredNetBalance: number;
} {
  const {
    filterType = 'ALL',
    sourceFilter = 'ALL',
    timingFilter = 'ALL',
    txStatusFilter = 'ALL',
    debtSettlementFilter = 'ALL',
    isOverdueOnly = false,
    selectedCurrencyFilter = 'ALL',
    searchQuery = '',
    lang = 'ar',
    currencyCode = 'USD',
    activeSyncMode = 'ONLINE',
    nowMs = Date.now(),
    matchesFn,
  } = opts;

  const baseOnline = (transactions || []).filter((t) => {
    if (!t || !t.id || t.isArchived) return false;
    if (!isTransactionOnline(t)) return false;
    return true;
  });

  const activeTransactions = baseOnline.filter((t) => {
    if (txStatusFilter === 'PENDING') return isPendingTransactionRecord(t);
    if (txStatusFilter === 'CONFIRMED') return !isPendingTransactionRecord(t) && !isCancelledOrRejectedTransaction(t);
    if (txStatusFilter === 'REJECTED') return isCancelledOrRejectedTransaction(t);
    return true;
  });

  const categoryTransactions = activeTransactions.filter((tx) => {
    if (filterType === 'EXPENSE') return getTransactionCashflowKind(tx) === 'EXPENSE';
    if (filterType === 'INCOME') return getTransactionCashflowKind(tx) === 'INCOME';
    if (filterType === 'DEBIT') return isDebtTransaction(tx) && tx.signedAmount < 0;
    if (filterType === 'CREDIT') return isDebtTransaction(tx) && tx.signedAmount > 0;
    if (filterType === 'OVERDUE') return isOverdueTransaction(tx, nowMs) || isSettledOverdueTransaction(tx, nowMs);
    return true;
  });

  const isSettlementFilterVisible = computeIsSettlementFilterVisible({
    filterType,
    timingFilter,
    sourceFilter,
    txStatusFilter,
    categoryTransactions,
  });

  const filteredTransactions = activeTransactions
    .filter((tx) => {
      const cfKindFilter = getTransactionCashflowKind(tx);
      if (filterType === 'EXPENSE' && cfKindFilter !== 'EXPENSE') return false;
      if (filterType === 'INCOME' && cfKindFilter !== 'INCOME') return false;
      if (filterType === 'DEBIT' && (!isDebtTransaction(tx) || tx.signedAmount >= 0)) return false;
      if (filterType === 'CREDIT' && (!isDebtTransaction(tx) || tx.signedAmount <= 0)) return false;
      if (filterType === 'OVERDUE') {
        const isOver = debtSettlementFilter === 'SETTLED'
          ? isSettledOverdueTransaction(tx, nowMs)
          : isOverdueTransaction(tx, nowMs);
        if (!isOver) return false;
      }

      if (filterType === 'EXPENSE_REQUEST' && (!tx.isRequestCashflow || cfKindFilter !== 'EXPENSE')) return false;
      if (filterType === 'EXPENSE_LOCAL' && (tx.isRequestCashflow || cfKindFilter !== 'EXPENSE')) return false;
      if (filterType === 'INCOME_REQUEST' && (!tx.isRequestCashflow || cfKindFilter !== 'INCOME')) return false;
      if (filterType === 'INCOME_LOCAL' && (tx.isRequestCashflow || cfKindFilter !== 'INCOME')) return false;
      if (filterType === 'EXPENSE_DATED' && (cfKindFilter !== 'EXPENSE' || !hasTransactionDueDate(tx))) return false;
      if (filterType === 'INCOME_DATED' && (cfKindFilter !== 'INCOME' || !hasTransactionDueDate(tx))) return false;
      if (filterType === 'DATED_LENT' && (!isDebtTransaction(tx) || tx.signedAmount >= 0 || !hasTransactionDueDate(tx))) return false;
      if (filterType === 'DATED_BORROWED' && (!isDebtTransaction(tx) || tx.signedAmount <= 0 || !hasTransactionDueDate(tx))) return false;

      if (activeSyncMode === 'ONLINE') {
        if (sourceFilter === 'DIRECT' && !isOnlineDirectTransaction(tx)) return false;
        if (sourceFilter === 'REQUEST' && !isOnlineRequestTransaction(tx)) return false;
      }

      if (timingFilter === 'UNDATED' && hasTransactionDueDate(tx)) return false;
      if (timingFilter === 'DATED' && !hasTransactionDueDate(tx)) return false;

      if (isSettlementFilterVisible) {
        if (debtSettlementFilter === 'UNSETTLED' && !isTransactionUnsettled(tx)) return false;
        if (debtSettlementFilter === 'SETTLED' && !isTransactionSettled(tx)) return false;
      }

      if (isOverdueOnly && filterType !== 'OVERDUE') {
        if (debtSettlementFilter === 'SETTLED') {
          if (!isSettledOverdueTransaction(tx, nowMs)) return false;
        } else {
          if (!isOverdueTransaction(tx, nowMs)) return false;
        }
      }

      if (selectedCurrencyFilter !== 'ALL') {
        const txCurr = tx.originalCurrency || currencyCode;
        if (txCurr !== selectedCurrencyFilter) return false;
      }

      if (searchQuery.trim() && matchesFn && !matchesFn(tx, searchQuery, lang)) {
        return false;
      }

      return true;
    })
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const filteredNetBalance = filteredTransactions.reduce((acc, tx) => {
    if (
      isCancelledOrRejectedTransaction(tx) ||
      tx.status === 'PENDING_APPROVAL' ||
      tx.status === 'PENDING'
    ) {
      return acc;
    }
    if (isDebtTransaction(tx) || hasTransactionDueDate(tx)) {
      if (isTransactionSettled(tx)) return acc;
      const rem = tx.remainingAmount !== undefined ? tx.remainingAmount : (tx.originalAmount || Math.abs(tx.signedAmount || 0));
      const remUSD = convertForTransaction(tx, rem, (tx.originalCurrency || 'USD') as CurrencyCode, 'USD');
      return acc + (tx.signedAmount >= 0 ? remUSD : -remUSD);
    }
    return acc + (tx.signedAmount || 0);
  }, 0);

  return {
    activeTransactions,
    categoryTransactions,
    isSettlementFilterVisible,
    filteredTransactions,
    filteredNetBalance,
  };
}

export interface PredictiveSubCounts {
  sourceAll: number;
  sourceDirect: number;
  sourceRequest: number;
  timingAll: number;
  timingUndated: number;
  timingDated: number;
  statusAll: number;
  statusUnsettled: number;
  statusSettled: number;
  overdueCount: number;
}

export function computeLedgerPredictiveSubCounts(
  categoryTransactions: Transaction[],
  opts: LedgerFilterOptions = {}
): PredictiveSubCounts {
  const {
    filterType = 'ALL',
    sourceFilter = 'ALL',
    timingFilter = 'ALL',
    txStatusFilter = 'ALL',
    debtSettlementFilter = 'ALL',
    isOverdueOnly = false,
    selectedCurrencyFilter = 'ALL',
    searchQuery = '',
    lang = 'ar',
    currencyCode = 'USD',
    activeSyncMode = 'ONLINE',
    nowMs = Date.now(),
    matchesFn,
  } = opts;

  const getEffectiveSettlementFor = (candSource: string, candTiming: string): string => {
    const visible = computeIsSettlementFilterVisible({
      filterType,
      timingFilter: candTiming,
      sourceFilter: candSource,
      txStatusFilter,
      categoryTransactions,
    });
    return visible ? debtSettlementFilter : 'ALL';
  };

  const isSettlementVisible = computeIsSettlementFilterVisible({
    filterType,
    timingFilter,
    sourceFilter,
    txStatusFilter,
    categoryTransactions,
  });
  const effectiveSettlementFilter = isSettlementVisible ? debtSettlementFilter : 'ALL';

  const scopedCategoryBase = (categoryTransactions || []).filter((t) => {
    if (selectedCurrencyFilter !== 'ALL') {
      const txCurr = t.originalCurrency || currencyCode;
      if (txCurr !== selectedCurrencyFilter) return false;
    }
    if (searchQuery.trim() && matchesFn && !matchesFn(t, searchQuery, lang)) return false;
    return true;
  });

  const matchesCategoryOverdue = (t: Transaction, targetSettlement: string): boolean => {
    if (filterType === 'OVERDUE') {
      return targetSettlement === 'SETTLED'
        ? isSettledOverdueTransaction(t, nowMs)
        : isOverdueTransaction(t, nowMs);
    }
    if (!isOverdueOnly) return true;
    return targetSettlement === 'SETTLED'
      ? isSettledOverdueTransaction(t, nowMs)
      : isOverdueTransaction(t, nowMs);
  };

  const matchesTiming = (t: Transaction, targetTiming: string): boolean => {
    if (targetTiming === 'UNDATED') return !hasTransactionDueDate(t);
    if (targetTiming === 'DATED') return hasTransactionDueDate(t);
    return true;
  };

  const matchesSource = (t: Transaction, targetSource: string): boolean => {
    if (activeSyncMode !== 'ONLINE') return true;
    if (targetSource === 'DIRECT') return isOnlineDirectTransaction(t);
    if (targetSource === 'REQUEST') return isOnlineRequestTransaction(t);
    return true;
  };

  const matchesSettlement = (t: Transaction, effSettlement: string): boolean => {
    if (effSettlement === 'UNSETTLED') return isTransactionUnsettled(t);
    if (effSettlement === 'SETTLED') return isTransactionSettled(t);
    return true;
  };

  // 1. Source counts (predictive: each pill evaluates settlement visibility for its own sourceFilter)
  const countForSource = (candSource: string): number => {
    const effSettle = getEffectiveSettlementFor(candSource, timingFilter);
    return scopedCategoryBase.filter(
      (t) =>
        matchesSource(t, candSource) &&
        matchesTiming(t, timingFilter) &&
        matchesSettlement(t, effSettle) &&
        matchesCategoryOverdue(t, debtSettlementFilter)
    ).length;
  };
  const sourceAll = countForSource('ALL');
  const sourceDirect = countForSource('DIRECT');
  const sourceRequest = countForSource('REQUEST');

  // Filtered by current sourceFilter
  const afterSource = scopedCategoryBase.filter((t) => matchesSource(t, sourceFilter));

  // 2. Timing counts (predictive: each pill evaluates settlement visibility for its own timingFilter)
  const countForTiming = (candTiming: string): number => {
    const effSettle = getEffectiveSettlementFor(sourceFilter, candTiming);
    return afterSource.filter(
      (t) =>
        matchesTiming(t, candTiming) &&
        matchesSettlement(t, effSettle) &&
        matchesCategoryOverdue(t, debtSettlementFilter)
    ).length;
  };
  const timingAll = countForTiming('ALL');
  const timingUndated = countForTiming('UNDATED');
  const timingDated = countForTiming('DATED');

  // 3. Status counts (predictive: switching debtSettlementFilter under current source & timing)
  const afterTiming = afterSource.filter((t) => matchesTiming(t, timingFilter));
  const statusAll = afterTiming.filter((t) => matchesCategoryOverdue(t, 'ALL')).length;
  const statusUnsettled = afterTiming.filter(
    (t) =>
      (!isSettlementVisible || isTransactionUnsettled(t)) &&
      matchesCategoryOverdue(t, 'UNSETTLED')
  ).length;
  const statusSettled = afterTiming.filter(
    (t) =>
      (!isSettlementVisible || isTransactionSettled(t)) &&
      matchesCategoryOverdue(t, 'SETTLED')
  ).length;

  // 4. Overdue count (predictive: toggling isOverdueOnly: true under current source, timing, and settlement)
  const overdueCount = afterTiming.filter((t) => {
    if (!matchesSettlement(t, effectiveSettlementFilter)) return false;
    return debtSettlementFilter === 'SETTLED'
      ? isSettledOverdueTransaction(t, nowMs)
      : isOverdueTransaction(t, nowMs);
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
}

/**
 * Recalculates per-contact debt metrics across all contacts using calculateContactDebtMetrics
 * and aggregates total owedToMe and iOwe in USD.
 */
export function recalculateAndSummarizeContacts(
  contacts: Contact[],
  transactions: Transaction[],
  ownerUsername?: string,
  ownerId?: string
): { contacts: Contact[]; owedToMe: number; iOwe: number } {
  const myUser = cleanUsername(ownerUsername);
  const recalculated = (contacts || []).map((c) => ({
    ...c,
    ...calculateContactDebtMetrics(c, transactions, myUser, ownerId),
  }));
  let owedToMe = 0;
  let iOwe = 0;
  for (const c of recalculated) {
    const nb = Number(c.netBalanceUSD || 0);
    if (nb < -0.001) owedToMe += Math.abs(nb);
    else if (nb > 0.001) iOwe += nb;
  }
  return {
    contacts: recalculated,
    owedToMe: roundCurrencyAmount(owedToMe, 'USD'),
    iOwe: roundCurrencyAmount(iOwe, 'USD'),
  };
}

/**
 * Strips server sender prefixes/placeholders like `[معاملة من @user]` or `[من @user]`
 * and returns a clean recorded note or `'فارغة'` / `'Empty'` when absent.
 */
export function getRecordedTransactionNoteText(
  note?: string | null,
  isArabic: boolean = true
): { hasNote: boolean; displayNote: string } {
  const raw = String(note || '').trim();
  if (!raw) {
    return { hasNote: false, displayNote: isArabic ? 'فارغة' : 'Empty' };
  }
  const stripped = raw
    .replace(/\[(?:معاملة\s+)?من\s+@?[^\]]+\]\s*(?:•\s*)?/gi, '')
    .replace(/\[(?:Transaction\s+)?from\s+@?[^\]]+\]\s*(?:•\s*)?/gi, '')
    .replace(/^[\s•]+|[\s•]+$/g, '')
    .trim();
  if (!stripped) {
    return { hasNote: false, displayNote: isArabic ? 'فارغة' : 'Empty' };
  }
  return { hasNote: true, displayNote: stripped };
}

/**
 * Returns the exact unified cancellation/rejection status text for both parties:
 * - Sender cancelled (sender view): 'قمت بإلغاء المعاملة' / 'You cancelled the transaction'
 * - Sender cancelled (recipient view): 'قام @name بإلغاء الطلب' / '@name cancelled the request'
 * - Recipient rejected (recipient view): 'قمت برفض المعاملة' / 'You rejected the transaction'
 * - Recipient rejected (sender view): 'قام @name برفض طلبك' / '@name rejected your request'
 */
export function getTransactionCancelOrRejectDisplay(
  tx: Transaction,
  currentUsername?: string | null,
  isArabic: boolean = true
): string {
  const formatActor = (raw?: string | null): string => {
    const cleanRaw = String(raw || '').trim();
    const stripped = cleanRaw.replace(/^@+/, '').trim();
    if (
      !stripped ||
      tx.isDeletedPeerSnapshot ||
      cleanRaw.includes('الحساب محذوف') ||
      cleanRaw.includes('حساب محذوف') ||
      cleanRaw.toLowerCase().includes('deleted account')
    ) {
      return isArabic ? 'حساب محذوف' : 'Deleted Account';
    }
    return `@${stripped}`;
  };

  const myClean = cleanUsername(currentUsername);
  const canceledClean = cleanUsername(tx.canceledBy);
  const rejectedClean = cleanUsername(tx.rejectedBy);
  const confirmedClean = cleanUsername(tx.confirmedBy);
  const senderClean = cleanUsername(tx.senderUsername);
  const targetClean = cleanUsername(tx.targetUsername);

  const isCancellation = Boolean(
    canceledClean ||
      String(tx.status || '').toUpperCase() === 'CANCELLED' ||
      (tx.rejectionReason && (tx.rejectionReason.includes('ملغاة') || tx.rejectionReason.toLowerCase().includes('cancel')))
  );

  if (isCancellation) {
    const wasCancelledByMe = Boolean(
      myClean &&
        (canceledClean ? canceledClean === myClean : senderClean === myClean)
    );
    if (wasCancelledByMe) {
      return isArabic ? 'قمت بإلغاء المعاملة' : 'You cancelled the transaction';
    }
    const actorRaw =
      tx.canceledBy ||
      tx.senderUsername ||
      tx.confirmedBy ||
      tx.contactName ||
      '';
    const actorLabel = formatActor(actorRaw);
    return isArabic
      ? `قام ${actorLabel} بإلغاء الطلب`
      : `${actorLabel} cancelled the request`;
  }

  const wasRejectedByMe = Boolean(
    myClean &&
      (rejectedClean
        ? rejectedClean === myClean
        : confirmedClean
        ? confirmedClean === myClean
        : Boolean(targetClean && targetClean === myClean && senderClean !== myClean))
  );
  if (wasRejectedByMe) {
    return isArabic ? 'قمت برفض المعاملة' : 'You rejected the transaction';
  }
  const actorRaw =
    tx.rejectedBy ||
    tx.confirmedBy ||
    (myClean && senderClean === myClean && targetClean ? tx.targetUsername : '') ||
    tx.contactName ||
    tx.targetUsername ||
    tx.senderUsername;
  const actorLabel = formatActor(actorRaw);
  return isArabic
    ? `قام ${actorLabel} برفض طلبك`
    : `${actorLabel} rejected your request`;
}

