import { Contact, Transaction } from '../types';
import { cleanUsername } from './debtMatching';
import { Language, translateCategory } from './translations';

/**
 * Normalizes text for search: removes Arabic diacritics/Tashkeel,
 * normalizes Alef, Taa Marbuta, Alif Maqsura, and unifies Arabic-Indic & Eastern digits to 0-9.
 */
export function normalizeSearchString(val?: string | null): string {
  if (!val) return '';
  return String(val)
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // remove Arabic Tashkeel / diacritics
    .replace(/[أإآٱ]/g, 'ا') // normalize Alef variations
    .replace(/ة/g, 'ه')     // normalize Taa Marbuta
    .replace(/ى/g, 'ي')     // normalize Alif Maqsura
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Eastern Arabic-Indic digits ٠-٩ -> 0-9
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0)); // Persian/Urdu digits -> 0-9
}

export const SEARCH_DELIMITERS_REGEX = /[\s,._\-@#\/\\:;()\[\]{}'"]+/;

export function tokenizeSearchText(val?: string | null): string[] {
  const norm = normalizeSearchString(val);
  if (!norm) return [];
  return norm.split(SEARCH_DELIMITERS_REGEX).filter(Boolean);
}

/**
 * Checks if a target string matches a query with space-boundary awareness.
 * When hasTrailingSpace is true (or when individual tokens are completed),
 * each completed token must match a FULL token in the target text (e.g. "احمد1 " will NOT match "احمد15").
 */
export function matchesQueryTokens(
  targetText: string | null | undefined,
  query: string
): boolean {
  if (!query || !query.trim()) return true;
  if (!targetText) return false;

  const rawQ = query;
  const hasTrailingSpace = rawQ.endsWith(' ');
  const normTarget = normalizeSearchString(targetText);
  const normQuery = normalizeSearchString(rawQ);

  if (!normTarget || !normQuery) return false;

  // 1. Direct full match (case & diacritic normalized)
  if (normTarget === normQuery) return true;

  const targetTokens = tokenizeSearchText(targetText);
  const queryTokens = normQuery.split(/\s+/).filter(Boolean);

  if (queryTokens.length === 0) return true;

  // For each query token, check if it matches in the target tokens
  for (let i = 0; i < queryTokens.length; i++) {
    const qTok = queryTokens[i];
    const isLastToken = i === queryTokens.length - 1;
    const isCompletedToken = !isLastToken || hasTrailingSpace;

    if (isCompletedToken) {
      // Must match a full target token exactly (no trailing characters like "15" when looking for "1")
      const tokenMatches = targetTokens.some((tTok) => tTok === qTok);
      if (!tokenMatches) {
        // Also check if the whole target string is identical
        if (normTarget !== qTok) {
          return false;
        }
      }
    } else {
      // In-progress token: can match prefix of a target token or full token
      const tokenMatches = targetTokens.some((tTok) => tTok.startsWith(qTok) || tTok === qTok);
      if (!tokenMatches) {
        if (!normTarget.includes(qTok)) {
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Evaluates whether a contact matches a search query.
 * Works uniformly across all contacts and transactions.
 */
export function matchesContact(c: Contact, query: string): boolean {
  if (!query || !query.trim()) return true;
  if (!c) return false;

  const rawQ = query;
  const hasTrailingSpace = rawQ.endsWith(' ');
  const normQ = normalizeSearchString(rawQ);
  const cleanQ = cleanUsername(normQ);

  // 1. Match against contact name
  if (c.name && matchesQueryTokens(c.name, query)) return true;

  // 2. Match against username (with or without @)
  if (c.username) {
    if (matchesQueryTokens(c.username, query)) return true;
    if (matchesQueryTokens(`@${c.username}`, query)) return true;
    const cleanUser = cleanUsername(c.username);
    if (cleanQ && cleanUser) {
      if (hasTrailingSpace ? cleanUser === cleanQ : cleanUser.startsWith(cleanQ)) return true;
    }
  }

  // 3. Match against notes
  if (c.notes && matchesQueryTokens(c.notes, query)) return true;

  // 4. Match against phone
  if (c.phone) {
    const cleanPhone = c.phone.replace(/\D/g, '');
    const cleanQueryPhone = rawQ.replace(/\D/g, '');
    if (cleanQueryPhone && cleanPhone.includes(cleanQueryPhone)) return true;
  }

  return false;
}

/**
 * Evaluates whether a transaction matches a search query.
 * Works uniformly across all contacts and transactions.
 */
export function matchesTransaction(
  tx: Transaction,
  query: string,
  lang: Language = 'ar'
): boolean {
  if (!query || !query.trim()) return true;
  if (!tx) return false;

  const rawQ = query;
  const hasTrailingSpace = rawQ.endsWith(' ');
  const normQ = normalizeSearchString(rawQ);
  const cleanQ = cleanUsername(normQ);

  if (tx.isDeletedPeerSnapshot) {
    const labelAr = tx.deletedPeerDisplayLabel || 'الحساب محذوف';
    const labelAlt = 'حساب محذوف';
    const labelEn = 'Deleted Account';
    if (
      matchesQueryTokens(labelAr, query) ||
      matchesQueryTokens(labelAlt, query) ||
      matchesQueryTokens(labelEn, query)
    ) {
      return true;
    }
    const deletedU = cleanUsername(tx.deletedPeerUsername);
    if (deletedU) {
      if (matchesQueryTokens(deletedU, query) || matchesQueryTokens(`@${deletedU}`, query)) return true;
      if (cleanQ && (hasTrailingSpace ? deletedU === cleanQ : deletedU.startsWith(cleanQ))) return true;
    }
  } else {
    // 1. Match against contactName
    if (tx.contactName && matchesQueryTokens(tx.contactName, query)) return true;

    // 2. Match against targetUsername and senderUsername
    if (tx.targetUsername) {
      if (matchesQueryTokens(tx.targetUsername, query)) return true;
      if (matchesQueryTokens(`@${tx.targetUsername}`, query)) return true;
      const cleanTarget = cleanUsername(tx.targetUsername);
      if (cleanQ && cleanTarget) {
        if (hasTrailingSpace ? cleanTarget === cleanQ : cleanTarget.startsWith(cleanQ)) return true;
      }
    }
    if (tx.senderUsername) {
      if (matchesQueryTokens(tx.senderUsername, query)) return true;
      if (matchesQueryTokens(`@${tx.senderUsername}`, query)) return true;
      const cleanSender = cleanUsername(tx.senderUsername);
      if (cleanQ && cleanSender) {
        if (hasTrailingSpace ? cleanSender === cleanQ : cleanSender.startsWith(cleanQ)) return true;
      }
    }
  }

  // 3. Match against transaction note
  if (tx.note && matchesQueryTokens(tx.note, query)) return true;

  // 4. If no trailing space, allow searching by category or amount/currency
  if (!hasTrailingSpace) {
    if (tx.category && matchesQueryTokens(tx.category, query)) return true;
    const catTrans = translateCategory(tx.category, lang);
    if (catTrans && matchesQueryTokens(catTrans, query)) return true;

    const amountStr = String(tx.signedAmount ?? '');
    const origAmountStr = String(tx.originalAmount ?? '');
    const cleanDigits = rawQ.trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    if (cleanDigits && (amountStr.includes(cleanDigits) || origAmountStr.includes(cleanDigits))) return true;
    if (tx.originalCurrency && tx.originalCurrency.toLowerCase().includes(rawQ.trim().toLowerCase())) return true;
  }

  return false;
}
