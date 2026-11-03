import { Contact, Transaction } from '../types';
import { convertToBase } from './currencyRates';

export function cleanUsername(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/@+$/, '');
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
  if (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') return false;

  const rawCName = String(contact.name || '').trim();
  const rawCUser = String(contact.username || '').trim();
  const cName = cleanUsername(contact.name);
  const cUsername = cleanUsername(contact.username);
  const cId = String(contact.id || '').trim().toLowerCase();
  
  // Ignore self-account generic placeholders
  const isGenericContactName = cName === 'حسابي' || cName === 'my account' || cName === 'حساب جديد';

  // 1. Direct contact ID match
  if (cId && tx.contactId && String(tx.contactId).trim().toLowerCase() === cId) {
    return true;
  }

  // Extract contact peer handle from ID (e.g. 'c-online-alice' or 'cnt_peer_alice')
  let peerFromContactId = '';
  if (cId.startsWith('c-online-')) {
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
    if (peerFromContactId && (peerFromContactId === candidate || peerFromContactId.includes(candidate) || candidate.includes(peerFromContactId))) {
      return true;
    }
    if (cUsername && (cUsername === candidate || cUsername.includes(candidate) || candidate.includes(cUsername))) {
      return true;
    }
    if (!isGenericContactName && cName && (cName === candidate || cName.includes(candidate) || candidate.includes(cName))) {
      return true;
    }
    return false;
  };

  if (counterpartyUser && matchCandidate(counterpartyUser)) return true;
  if (!isGenericTxContactName && contactNameClean && matchCandidate(contactNameClean)) return true;
  if (senderClean && (!myUser || senderClean !== myUser) && matchCandidate(senderClean)) return true;
  if (targetClean && (!myUser || targetClean !== myUser) && matchCandidate(targetClean)) return true;

  // Fallback: If contact name or contact ID matches contactName from tx (and not generic)
  if (!isGenericTxContactName && !isGenericContactName && contactNameClean && cName && (contactNameClean === cName || contactNameClean.includes(cName) || cName.includes(contactNameClean))) {
    return true;
  }

  return false;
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
    if (!t || t.settled || t.isDirectCashflow || t.flowType === 'INCOME' || t.flowType === 'EXPENSE') continue;
    if (t.status === 'REJECTED' || t.status === 'PENDING_APPROVAL') continue;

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

    const normSigned = getNormalizedSignedAmount(t, myUser);
    const curr = t.originalCurrency || 'USD';
    const baseAmt = Math.abs(normSigned);
    const effAmt = t.remainingAmount !== undefined ? convertToBase(t.remainingAmount, curr) : convertToBase(baseAmt, curr);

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

/**
 * Calculates the number of negotiation/modification rounds submitted for this debt
 * within the last 24 hours (rolling window).
 * Max limit is 3 negotiations every 24 hours (not 3 times forever).
 */
export function getNegotiationCountInLast24Hours(tx?: {
  negotiationTimestamps?: string[];
  amountModificationHistory?: Array<{ modifiedAt?: string; status?: string }>;
  pendingAmountModification?: { requestedAt?: string; status?: string };
  negotiationCount?: number;
} | null): number {
  if (!tx) return 0;

  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();

  let tsCount = 0;
  if (Array.isArray(tx.negotiationTimestamps)) {
    const validTs = tx.negotiationTimestamps.filter((ts) => {
      if (!ts) return false;
      const t = new Date(ts).getTime();
      return !isNaN(t) && (now - t) < ONE_DAY_MS && (now - t) >= 0;
    });
    tsCount = validTs.length;
  }

  let histCount = 0;
  if (Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (h && h.modifiedAt) {
        const t = new Date(h.modifiedAt).getTime();
        if (!isNaN(t) && (now - t) < ONE_DAY_MS && (now - t) >= 0) {
          histCount++;
        }
      }
    }
  }

  let pendingCount = 0;
  if (tx.pendingAmountModification?.requestedAt && tx.pendingAmountModification.status === 'PENDING') {
    const t = new Date(tx.pendingAmountModification.requestedAt).getTime();
    if (!isNaN(t) && (now - t) < ONE_DAY_MS && (now - t) >= 0) {
      pendingCount = 1;
    }
  }

  return Math.max(tsCount, histCount + pendingCount);
}

/**
 * Returns formatted remaining time until the next negotiation slot opens (if 3 reached).
 */
export function getTimeUntilNextNegotiationSlot(tx?: {
  negotiationTimestamps?: string[];
  amountModificationHistory?: Array<{ modifiedAt?: string }>;
  pendingAmountModification?: { requestedAt?: string; status?: string };
} | null, isArabic: boolean = true): string | null {
  if (!tx) return null;
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const times: number[] = [];

  if (Array.isArray(tx.negotiationTimestamps)) {
    for (const ts of tx.negotiationTimestamps) {
      const t = new Date(ts).getTime();
      if (!isNaN(t) && (now - t) < ONE_DAY_MS && (now - t) >= 0) times.push(t);
    }
  }
  if (times.length === 0 && Array.isArray(tx.amountModificationHistory)) {
    for (const h of tx.amountModificationHistory) {
      if (h?.modifiedAt) {
        const t = new Date(h.modifiedAt).getTime();
        if (!isNaN(t) && (now - t) < ONE_DAY_MS && (now - t) >= 0) times.push(t);
      }
    }
  }

  if (times.length < 3) return null;
  times.sort((a, b) => a - b);
  const oldestTime = times[0];
  const msRemaining = Math.max(0, ONE_DAY_MS - (now - oldestTime));
  const hours = Math.ceil(msRemaining / (60 * 60 * 1000));

  if (hours <= 1) {
    const mins = Math.max(1, Math.ceil(msRemaining / (60 * 1000)));
    return isArabic ? `${mins} دقيقة` : `${mins} min`;
  }
  return isArabic ? `${hours} ساعة` : `${hours} hours`;
}

