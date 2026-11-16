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
  isArabic: boolean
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
    let safeNote = t.note;
    if (t.isDeletedPeerSnapshot && typeof safeNote === 'string' && safeNote) {
      const deletedLabel = isArabic ? 'حساب محذوف' : 'Deleted Account';
      safeNote = safeNote
        .replace(/^\[(?:من|معاملة من)\s+@?[^\]]+\]\s*/i, '')
        .replace(/@[a-zA-Z0-9_.]+/g, deletedLabel)
        .trim() || undefined;
    }
    return {
      contactName: t.isDeletedPeerSnapshot
        ? (isArabic ? 'حساب محذوف' : 'Deleted Account')
        : t.contactName,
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
    contacts: sanitizedContacts,
    transactions: sanitizedTxs,
  };
}
