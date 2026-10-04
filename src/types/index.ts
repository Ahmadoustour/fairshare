/**
 * FairShare - Types & Data Models
 * Designed for cross-platform compatibility (React Native / Expo, Flutter, React Web)
 */

export type TransactionType = 'CREDIT' | 'DEBIT'; // CREDIT: they gave you (+), DEBIT: you paid them (-)

export interface Transaction {
  id: string;
  contactId: string;
  contactName: string;
  signedAmount: number; // Base USD equivalent for accurate math
  originalAmount?: number; // Exact amount entered by user in original currency
  originalCurrency?: CurrencyCode; // Currency selected for this specific transaction
  category: ExpenseCategory;
  note?: string;
  date: string; // ISO string
  groupId?: string;
  settled?: boolean;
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
  notes?: string;
  createdAt: string;
  netBalanceUSD: number;   // Independent persistent balance
  totalGivenUSD: number;   // Total cash received from this person
  totalPaidUSD: number;    // Total cash paid to this person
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
  direction: 'THEY_GAVE_YOU' | 'YOU_PAID_THEM';
  humanReadablePhrase: string; // e.g., "Ahmad gave you $10" or "You paid Ahmad $5"
  financialImpactPhrase: string; // e.g., "You now owe Ahmad $10 more" or "You paid down debt to Ahmad"
  badgeType: 'credit' | 'debit';
  badgeLabel: string; // "+ Credit" or "- Debit"
}

export interface Group {
  id: string;
  name: string;
  description?: string;
  memberIds: string[];
  createdAt: string;
  currency: string;
}

export interface SimplifiedDebt {
  fromContactName: string;
  toContactName: string;
  amount: number;
  formattedAmount: string;
}

export type CurrencyCode =
  | 'USD'
  | 'SAR'
  | 'AED'
  | 'LBP'
  | 'EUR'
  | 'GBP'
  | 'EGP'
  | 'TRY'
  | 'INR'
  | 'CAD'
  | 'AUD';
export type Language = 'ar' | 'en';

export interface CurrencyConfig {
  code: CurrencyCode;
  symbol: string;
  name: string;
}
