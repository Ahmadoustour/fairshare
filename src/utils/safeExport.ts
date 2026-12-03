import { Contact, Transaction, UserAccount } from '../types';

export interface SafePreDeleteBackupPayload {
  exportedAt: string;
  format: 'FAIRSHARE_USER_BACKUP_V1';
  account: {
    name?: string;
    username?: string;
    email?: string;
  } | null;
  walletCash: number;
  walletCurrency: string;
  contacts: Array<{
    name?: string;
    username?: string;
    phone?: string;
    notes?: string;
    isFriend: boolean;
    isArchived: boolean;
    createdAt?: string;
  }>;
  transactions: Array<{
    contactName?: string;
    amount: number;
    currency: string;
    flowType?: string;
    category?: string;
    note?: string;
    date?: string;
    dueDate?: string;
    settled: boolean;
    settledAt?: string;
    isFormerFriendTx: boolean;
    isDeletedPeerSnapshot: boolean;
  }>;
}

export function buildSafePreDeleteBackupPayload(
  account: Partial<UserAccount> | null | undefined,
  walletCash: number,
  contacts: Contact[],
  transactions: Transaction[],
  isArabic: boolean,
  walletCurrency: string = 'USD'
): SafePreDeleteBackupPayload {
  const sanitizedContacts = (contacts || []).map((c) => ({
    name: c.name,
    username: c.username,
    phone: c.phone,
    notes: c.notes || c.note,
    isFriend: Boolean(c.isFriend && !c.isOnlineLocal),
    isArchived: Boolean(c.isArchived),
    createdAt: c.createdAt,
  }));

  const sanitizedTxs = (transactions || []).map((t) => {
    const deletedLabel = isArabic ? 'الحساب محذوف' : 'Deleted Account';
    const cleanDeletedU = String(t.deletedPeerUsername || '').trim().toLowerCase().replace(/^@+/, '');
    const deletedDisplay = cleanDeletedU ? `@${cleanDeletedU} (${deletedLabel})` : deletedLabel;
    let safeNote = t.note;
    if (t.isDeletedPeerSnapshot && typeof safeNote === 'string' && safeNote) {
      safeNote = safeNote
        .replace(/^\[(?:من|معاملة من)\s+@?[^\]]+\]\s*/i, '')
        .trim() || undefined;
    }
    return {
      contactName: t.isDeletedPeerSnapshot ? deletedDisplay : t.contactName,
      amount: t.originalAmount ?? Math.abs(t.signedAmount || 0),
      currency: t.originalCurrency || 'USD',
      flowType: t.flowType,
      category: t.category,
      note: safeNote,
      date: t.date,
      dueDate: t.dueDate,
      settled: Boolean(t.settled),
      settledAt: t.settledAt,
      isFormerFriendTx: Boolean(t.isFormerFriendTx),
      isDeletedPeerSnapshot: Boolean(t.isDeletedPeerSnapshot),
    };
  });

  return {
    exportedAt: new Date().toISOString(),
    format: 'FAIRSHARE_USER_BACKUP_V1',
    account: account
      ? {
          name: account.name,
          username: account.username,
          email: account.email,
        }
      : null,
    walletCash,
    walletCurrency: String(walletCurrency || 'USD').toUpperCase(),
    contacts: sanitizedContacts,
    transactions: sanitizedTxs,
  };
}

export function buildAccountPreDeleteBackupPayload(params: {
  account: Partial<UserAccount> | null | undefined;
  activeAccountId?: string | null;
  activeWalletCash: number;
  activeContacts: Contact[];
  activeTransactions: Transaction[];
  isArabic: boolean;
  getSettings: (accId?: string, mode?: 'ONLINE') => { currentWalletCash?: number; currentWalletCashUSD?: number; walletCurrency?: string; currency?: string } | null | undefined;
  getWalletCash: (accId?: string, mode?: 'ONLINE') => number | null | undefined;
  getContacts: (accId?: string, mode?: 'ONLINE') => Contact[];
  getTransactions: (accId?: string, mode?: 'ONLINE') => Transaction[];
}): SafePreDeleteBackupPayload {
  const targetAccId = params.account?.id;
  const isActiveTarget = Boolean(targetAccId && params.activeAccountId && targetAccId === params.activeAccountId);
  const exportWalletSettings = params.getSettings(targetAccId || params.activeAccountId || undefined, 'ONLINE');
  const exportWalletCash = isActiveTarget
    ? params.activeWalletCash
    : (params.getWalletCash(targetAccId || undefined, 'ONLINE') ??
        exportWalletSettings?.currentWalletCash ??
        exportWalletSettings?.currentWalletCashUSD ??
        0);
  const exportWalletCurrency =
    exportWalletSettings?.walletCurrency || exportWalletSettings?.currency || 'USD';
  const exportContacts = isActiveTarget
    ? params.activeContacts
    : params.getContacts(targetAccId || undefined, 'ONLINE');
  const exportTransactions = isActiveTarget
    ? params.activeTransactions
    : params.getTransactions(targetAccId || undefined, 'ONLINE');
  return buildSafePreDeleteBackupPayload(
    params.account,
    exportWalletCash,
    exportContacts,
    exportTransactions,
    params.isArabic,
    exportWalletCurrency
  );
}

