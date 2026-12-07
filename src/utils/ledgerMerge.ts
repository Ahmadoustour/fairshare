import { AppSyncMode, Contact } from '../types';

export function parseIsoTimeMs(iso?: string): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function isLocalContactEntity(c: Contact | undefined | null): boolean {
  if (!c) return false;
  const idLow = String(c.id || '').toLowerCase();
  if (idLow.startsWith('c-online-local-') || idLow.startsWith('c-local-')) return true;
  if (c.isOnlineLocal === true || c.isFriend === false) return true;
  if (c.isFriend === true || idLow.startsWith('c-online-friend-') || idLow.startsWith('cnt_peer_')) return false;
  return !c.username && !c.userId;
}

function isFriendContactEntity(c: Contact | undefined | null): boolean {
  if (!c) return false;
  if (isLocalContactEntity(c)) return false;
  const idLow = String(c.id || '').toLowerCase();
  return Boolean(
    c.isFriend === true ||
    c.isOnlineVerified === true ||
    c.userId ||
    c.username ||
    idLow.startsWith('c-online-friend-') ||
    idLow.startsWith('cnt_peer_')
  );
}

function isOnlineContactEntity(c: Contact | undefined | null): boolean {
  if (!c) return false;
  if (c.mode && c.mode !== 'ONLINE') return false;
  return true;
}

function cleanHandle(v?: string): string {
  return String(v || '').trim().toLowerCase().replace(/^@+/, '');
}

export interface MergeContactsParams {
  serverContacts: Contact[];
  localContacts: Contact[];
  deletedKeys: string[];
  unfriendedPeers: string[];
  archivedKeys: string[];
  hasServerData?: boolean;
}

export interface MergeContactsResult {
  contacts: Contact[];
  needsLedgerSync: boolean;
  keysToUntrackFromArchive: string[];
}

/**
 * Deterministically merges server contacts and local contacts without letting stale
 * archive state or pre-reload unsynced changes get lost on mount / poll / login.
 */
export function mergeServerAndLocalContacts(params: MergeContactsParams): MergeContactsResult {
  const deletedSet = new Set(
    (params.deletedKeys || []).map((k) => cleanHandle(k)).filter(Boolean)
  );
  const unfriendedSet = new Set(
    (params.unfriendedPeers || []).map((u) => cleanHandle(u)).filter(Boolean)
  );
  const archivedSet = new Set(
    (params.archivedKeys || []).map((k) => String(k || '').toLowerCase().replace(/^@+/, '').trim()).filter(Boolean)
  );

  const localContacts = Array.isArray(params.localContacts) ? params.localContacts : [];
  const serverContacts = Array.isArray(params.serverContacts) ? params.serverContacts : [];

  const localMap = new Map<string, Contact>();
  for (const lc of localContacts) {
    if (!lc) continue;
    const lcId = String(lc.id || '').toLowerCase();
    const lcUid = String(lc.userId || '').trim().toLowerCase();
    const lcUser = cleanHandle(lc.username);
    const lcName = cleanHandle(lc.name);
    const kindPrefix = isFriendContactEntity(lc) ? 'friend' : 'local';
    if (lcId) localMap.set(lcId, lc);
    if (lcUid && kindPrefix === 'friend') localMap.set(`friend-uid:${lcUid}`, lc);
    if (lcUser && kindPrefix === 'friend') localMap.set(`friend:${lcUser}`, lc);
    if (lcName) localMap.set(`${kindPrefix}:${lcName}`, lc);
  }

  let needsLedgerSync = false;
  const keysToUntrack = new Set<string>();
  const matchedLocalRefs = new Set<Contact>();

  const rawBase =
    serverContacts.length > 0
      ? serverContacts
      : params.hasServerData
        ? localContacts.filter((c) => isLocalContactEntity(c))
        : localContacts;

  const mergedFromServer = rawBase
    .filter((c) => {
      if (!c) return false;
      const cId = String(c.id || '').trim().toLowerCase();
      const cName = cleanHandle(c.name);
      const cUser = cleanHandle(c.username || c.name);
      if (cId && deletedSet.has(cId)) return false;
      if (!cId && cName && deletedSet.has(cName)) return false;
      if (isFriendContactEntity(c) && !isLocalContactEntity(c) && cUser && unfriendedSet.has(cUser)) {
        return false;
      }
      return isOnlineContactEntity(c);
    })
    .map((c) => {
      const cId = String(c.id || '').toLowerCase();
      const cUid = String(c.userId || '').trim().toLowerCase();
      const cName = cleanHandle(c.name);
      const cUser = cleanHandle(c.username);
      const cIsFriend = isFriendContactEntity(c);
      const kindPrefix = cIsFriend ? 'friend' : 'local';

      const localMatch =
        (cId && localMap.get(cId)) ||
        (cIsFriend && cUid && localMap.get(`friend-uid:${cUid}`)) ||
        (cIsFriend && cUser && localMap.get(`friend:${cUser}`)) ||
        (cUser && localMap.get(`${kindPrefix}:${cUser}`)) ||
        (cName && localMap.get(`${kindPrefix}:${cName}`)) ||
        undefined;

      if (localMatch && serverContacts.length > 0) {
        matchedLocalRefs.add(localMatch);
      }

      const serverUpdatedMs = parseIsoTimeMs(c.updatedAt);
      const localUpdatedMs = parseIsoTimeMs(localMatch?.updatedAt);
      const preferLocalNewerFields = Boolean(localMatch && localUpdatedMs > serverUpdatedMs);
      if (preferLocalNewerFields) {
        needsLedgerSync = true;
      }
      const effectiveAvatarImage = preferLocalNewerFields
        ? (localMatch?.avatarImage !== undefined ? localMatch.avatarImage : c.avatarImage)
        : (c.avatarImage !== undefined ? c.avatarImage : localMatch?.avatarImage);
      const effectiveAvatarColor =
        (preferLocalNewerFields
          ? (localMatch?.customColorSet ? localMatch.avatarColor : undefined)
          : (c.customColorSet ? c.avatarColor : undefined)) ||
        localMatch?.avatarColor ||
        c.avatarColor;
      const effectiveCustomColorSet = Boolean(c.customColorSet || localMatch?.customColorSet);

      const serverArchived = Boolean(c.isArchived);
      const serverArchivedMs = serverArchived
        ? Math.max(parseIsoTimeMs(c.archivedAt), parseIsoTimeMs(c.updatedAt))
        : 0;
      const serverUnarchivedMs = !serverArchived
        ? Math.max(parseIsoTimeMs(c.unarchivedAt), parseIsoTimeMs(c.updatedAt))
        : 0;

      const localArchived = Boolean(localMatch?.isArchived);
      const localArchivedMs = localArchived
        ? Math.max(parseIsoTimeMs(localMatch?.archivedAt), parseIsoTimeMs(localMatch?.updatedAt))
        : 0;
      const localUnarchivedMs =
        localMatch && localMatch.isArchived === false
          ? Math.max(parseIsoTimeMs(localMatch.unarchivedAt), 0)
          : 0;

      const archivedByKey =
        archivedSet.size > 0 &&
        (cId
          ? archivedSet.has(cId) ||
            (cIsFriend && cUid ? archivedSet.has(`friend-uid:${cUid}`) : false) ||
            (cIsFriend && cUser ? archivedSet.has(`friend-user:${cUser}`) : false)
          : (cIsFriend && cUid
              ? archivedSet.has(`friend-uid:${cUid}`)
              : Boolean(cName) && (archivedSet.has(`${kindPrefix}:${cName}`) || archivedSet.has(cName))));

      let finalIsArchived = serverArchived;
      let finalArchivedAt = serverArchived ? (c.archivedAt || localMatch?.archivedAt) : undefined;
      let finalUnarchivedAt = !serverArchived ? (c.unarchivedAt || localMatch?.unarchivedAt) : undefined;
      let finalUpdatedAt = c.updatedAt || localMatch?.updatedAt;

      if (serverContacts.length === 0 && localMatch) {
        finalIsArchived = Boolean(localMatch.isArchived || archivedByKey);
        finalArchivedAt = finalIsArchived ? (localMatch.archivedAt || new Date().toISOString()) : undefined;
        finalUnarchivedAt = !finalIsArchived ? localMatch.unarchivedAt : undefined;
      } else if (serverArchived && localMatch && localMatch.isArchived === false && localUnarchivedMs > 0 && localUnarchivedMs >= serverArchivedMs) {
        // Local restore happened more recently (or right before reload while server backup was in flight)
        finalIsArchived = false;
        finalArchivedAt = undefined;
        finalUnarchivedAt = localMatch.unarchivedAt;
        finalUpdatedAt = localMatch.updatedAt || localMatch.unarchivedAt || finalUpdatedAt;
        needsLedgerSync = true;
      } else if (!serverArchived && localArchived && localArchivedMs > serverUnarchivedMs && archivedByKey) {
        // Local archive happened right before reload while backup was in flight
        finalIsArchived = true;
        finalArchivedAt = localMatch?.archivedAt || new Date().toISOString();
        finalUnarchivedAt = undefined;
        finalUpdatedAt = localMatch?.updatedAt || finalArchivedAt;
        needsLedgerSync = true;
      } else if (serverArchived) {
        finalIsArchived = true;
        finalArchivedAt = c.archivedAt || localMatch?.archivedAt || new Date().toISOString();
        finalUnarchivedAt = undefined;
      } else if (!serverArchived && c.isArchived === false && serverUnarchivedMs > localArchivedMs) {
        // Server authoritatively restored this contact: clear any stale local archivedKey
        finalIsArchived = false;
        finalArchivedAt = undefined;
        if (archivedByKey) {
          if (cId) keysToUntrack.add(cId);
          if (cIsFriend && cUid) keysToUntrack.add(`friend-uid:${cUid}`);
          if (cIsFriend && cUser) keysToUntrack.add(`friend-user:${cUser}`);
          if (cName) keysToUntrack.add(`${kindPrefix}:${cName}`);
        }
      } else if (!serverArchived && archivedByKey && c.isArchived !== false) {
        // Legacy fallback when server contact had no explicit isArchived: false and archivedKey is present locally
        finalIsArchived = true;
        finalArchivedAt = localMatch?.archivedAt || new Date().toISOString();
      }

      const updatedC: Contact = {
        ...c,
        ...(cIsFriend
          ? { isOnline: true, isFriend: true, isOnlineLocal: false, mode: 'ONLINE' as AppSyncMode }
          : { ...(preferLocalNewerFields && localMatch?.name ? { name: localMatch.name } : {}) }),
        avatarImage: effectiveAvatarImage,
        avatarColor: effectiveAvatarColor,
        customColorSet: effectiveCustomColorSet,
        phone: preferLocalNewerFields
          ? (localMatch?.phone !== undefined ? localMatch.phone : c.phone)
          : (c.phone !== undefined ? c.phone : localMatch?.phone),
        notes: preferLocalNewerFields
          ? (localMatch?.notes !== undefined ? localMatch.notes : c.notes)
          : (c.notes !== undefined ? c.notes : localMatch?.notes),
        note: preferLocalNewerFields
          ? (localMatch?.note !== undefined ? localMatch.note : c.note)
          : (c.note !== undefined ? c.note : localMatch?.note),
        customCategory: preferLocalNewerFields
          ? (localMatch?.customCategory !== undefined ? localMatch.customCategory : c.customCategory)
          : (c.customCategory !== undefined ? c.customCategory : localMatch?.customCategory),
        isArchived: finalIsArchived,
        archivedAt: finalIsArchived ? finalArchivedAt : undefined,
        ...(finalUnarchivedAt ? { unarchivedAt: finalUnarchivedAt } : {}),
        ...(finalUpdatedAt ? { updatedAt: finalUpdatedAt } : {}),
        ...(c.id ? { offlinePendingSync: false } : {}),
      };
      if (!finalIsArchived) {
        delete updatedC.archivedAt;
      }
      return updatedC;
    });

  // Preserve unsynced newly-created local contacts that are not yet on server (and not in deletedSet)
  if (serverContacts.length > 0) {
    for (const lc of localContacts) {
      if (!lc || matchedLocalRefs.has(lc) || !isLocalContactEntity(lc) || !isOnlineContactEntity(lc)) continue;
      const lcId = String(lc.id || '').trim().toLowerCase();
      const lcName = cleanHandle(lc.name);
      if (lcId && deletedSet.has(lcId)) continue;
      if (!lcId && lcName && deletedSet.has(lcName)) continue;
      const alreadyPresent = mergedFromServer.some((mc) => {
        if (!isLocalContactEntity(mc)) return false;
        const mcId = String(mc.id || '').trim().toLowerCase();
        if (lcId && mcId) return lcId === mcId;
        return cleanHandle(mc.name) === lcName;
      });
      if (!alreadyPresent) {
        mergedFromServer.push(lc);
        needsLedgerSync = true;
      }
    }
  }

  return {
    contacts: mergedFromServer,
    needsLedgerSync,
    keysToUntrackFromArchive: Array.from(keysToUntrack),
  };
}

export interface EmptyLedgerCashResetParams {
  effectiveTransactionsCount: number;
  effectiveContactsCount: number;
  currentCashUSD: number;
  hasManualBaseCash?: boolean;
  deletedTxKeys: string[];
  deletedContactKeys: string[];
}

export interface EmptyLedgerCashResetResult {
  shouldResetCash: boolean;
  nextWalletCashUSD: number;
}

/**
 * Self-healing invariant: if all contacts and transactions were deleted (deletion history exists)
 * and user did not explicitly pin a manual base cash, orphan cash must reset cleanly to 0.
 */
export function reconcileEmptyLedgerCash(params: EmptyLedgerCashResetParams): EmptyLedgerCashResetResult {
  const {
    effectiveTransactionsCount,
    effectiveContactsCount,
    currentCashUSD,
    hasManualBaseCash,
    deletedTxKeys,
    deletedContactKeys,
  } = params;

  const shouldResetCash =
    effectiveTransactionsCount === 0 &&
    effectiveContactsCount === 0 &&
    currentCashUSD > 0 &&
    !hasManualBaseCash &&
    ((deletedTxKeys && deletedTxKeys.length > 0) || (deletedContactKeys && deletedContactKeys.length > 0));

  return {
    shouldResetCash,
    nextWalletCashUSD: shouldResetCash ? 0 : currentCashUSD,
  };
}

