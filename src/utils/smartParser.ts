/**
 * FairShare - Smart Signed-Amount Parsing & Translation Logic (Bilingual Arabic & English)
 * 
 * Logic Spec:
 * - Positive (+ or no sign): [Contact] gave you $X (You owe them / Credit badge)
 * - Negative (-): You paid [Contact] $X (Debited / You paid them badge)
 * - Net Balance:
 *     Sum > 0  => "You owe [Contact] $X" (أنت مدين لـ [فلان] بـ)
 *     Sum < 0  => "[Contact] owes you $X" ([فلان] مدين لك بـ)
 *     Sum == 0 => "All settled up" (الحساب متسوي بالكامل)
 */

import { NetBalance, SmartInterpretation, Transaction, SimplifiedDebt, Contact, CurrencyCode, FlowType } from '../types';
import { CURRENCY_CONFIG, convertFromBase, formatCurrencyValue } from './currencyRates';

export { CURRENCY_CONFIG, formatCurrencyValue };

/**
 * Parses raw input string into a signed floating point amount.
 */
export function parseSignedAmount(rawInput: string | number): {
  amount: number;
  isValid: boolean;
  errorMessage?: string;
} {
  if (typeof rawInput === 'number') {
    if (isNaN(rawInput) || !isFinite(rawInput)) {
      return { amount: 0, isValid: false, errorMessage: 'Invalid number' };
    }
    return { amount: rawInput, isValid: true };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { amount: 0, isValid: false, errorMessage: 'Please enter an amount' };
  }

  let isNegative = false;
  let cleanStr = trimmed;

  if (trimmed.startsWith('-')) {
    isNegative = true;
    cleanStr = trimmed.substring(1);
  } else if (trimmed.startsWith('+')) {
    isNegative = false;
    cleanStr = trimmed.substring(1);
  }

  // Remove currency symbols, Arabic numbers/letters, commas, spaces
  cleanStr = cleanStr.replace(/[$€£₹,\s]/g, '').replace(/[^\d.]/g, '');

  const parsedVal = parseFloat(cleanStr);
  if (isNaN(parsedVal) || parsedVal <= 0) {
    return {
      amount: 0,
      isValid: false,
      errorMessage: 'Please enter a valid non-zero amount',
    };
  }

  const finalAmount = isNegative ? -parsedVal : parsedVal;
  return { amount: finalAmount, isValid: true };
}

/**
 * Interprets a single signed transaction entry for a given contact or direct flow.
 */
export function interpretTransaction(
  contactName: string,
  signedAmountUSD: number,
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false,
  flowType?: FlowType
): SmartInterpretation {
  const name = contactName.trim();
  const formatted = formatCurrencyValue(Math.abs(signedAmountUSD), currencyCode, isArabic);

  // 1. Direct Income / Returns
  if (flowType === 'INCOME') {
    const title = name ? ` (${name})` : '';
    const phrase = isArabic
      ? `عوائد نقدية: تم استلام ${formatted}${title} وإضافتها إلى رصيدك`
      : `Cash Income: ${formatted}${title} added directly to your cash balance`;
    const impact = isArabic
      ? `زاد رصيد الكاش المتوفر لديك بمقدار ${formatted}`
      : `Increased your liquid cash by ${formatted}`;

    return {
      rawInput: `+${Math.abs(signedAmountUSD)}`,
      parsedAmount: Math.abs(signedAmountUSD),
      isValid: true,
      direction: 'INCOME',
      humanReadablePhrase: phrase,
      financialImpactPhrase: impact,
      badgeType: 'credit',
      badgeLabel: `+ ${formatted}`,
    };
  }

  // 2. Direct Expense
  if (flowType === 'EXPENSE') {
    const title = name ? ` (${name})` : '';
    const phrase = isArabic
      ? `مصاريف ونفقات: تم دفع ${formatted}${title} وخصمها من رصيدك`
      : `Direct Expense: ${formatted}${title} deducted directly from your cash balance`;
    const impact = isArabic
      ? `نقص رصيد الكاش المتوفر لديك بمقدار ${formatted}`
      : `Deducted from your liquid cash by ${formatted}`;

    return {
      rawInput: `-${Math.abs(signedAmountUSD)}`,
      parsedAmount: -Math.abs(signedAmountUSD),
      isValid: true,
      direction: 'EXPENSE',
      humanReadablePhrase: phrase,
      financialImpactPhrase: impact,
      badgeType: 'debit',
      badgeLabel: `- ${formatted}`,
    };
  }

  // 3. Person Debt: They gave you (+)
  const personName = name || (isArabic ? 'الشخص' : 'Person');
  if (signedAmountUSD >= 0 || flowType === 'THEY_GAVE_YOU') {
    const absVal = Math.abs(signedAmountUSD);
    const phrase = isArabic ? `${personName} أعطاك ${formatted}` : `${personName} gave you ${formatted}`;
    const impact = isArabic ? `أنت مدين لـ ${personName} بـ ${formatted}` : `You owe ${personName} ${formatted}`;

    return {
      rawInput: `+${absVal}`,
      parsedAmount: absVal,
      isValid: true,
      direction: 'THEY_GAVE_YOU',
      humanReadablePhrase: phrase,
      financialImpactPhrase: impact,
      badgeType: 'credit',
      badgeLabel: `+ ${formatted}`,
    };
  } else {
    // 4. Person Debt: You paid them (-)
    const absVal = Math.abs(signedAmountUSD);
    const phrase = isArabic ? `أنت دفعت لـ ${personName} ${formatted}` : `You paid ${personName} ${formatted}`;
    const impact = isArabic ? `تم تسديد ${formatted} لـ ${personName}` : `Debt to ${personName} reduced by ${formatted}`;

    return {
      rawInput: `-${absVal}`,
      parsedAmount: -absVal,
      isValid: true,
      direction: 'YOU_PAID_THEM',
      humanReadablePhrase: phrase,
      financialImpactPhrase: impact,
      badgeType: 'debit',
      badgeLabel: `- ${formatted}`,
    };
  }
}

/**
 * Computes the aggregated Net Balance for a contact from transactions in base currency (USD).
 */
export function calculateNetBalance(
  contactId: string,
  contactName: string,
  transactions: Transaction[],
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false
): NetBalance {
  const contactTxs = transactions.filter(
    (t) => t.contactId === contactId || t.contactName.toLowerCase() === contactName.toLowerCase()
  );

  let totalGivenToYou = 0;
  let totalPaidByYou = 0;
  let netSum = 0;

  contactTxs.forEach((t) => {
    netSum += t.signedAmount;
    if (t.signedAmount > 0) {
      totalGivenToYou += t.signedAmount;
    } else {
      totalPaidByYou += Math.abs(t.signedAmount);
    }
  });

  netSum = Math.round(netSum * 100) / 100;
  const formattedAbs = formatCurrencyValue(netSum, currencyCode, isArabic);

  let status: 'YOU_OWE' | 'OWES_YOU' | 'SETTLED' = 'SETTLED';
  let humanReadableText = isArabic
    ? `الحساب متسوي بالكامل مع ${contactName}`
    : `All settled up with ${contactName}`;
  let shortSummary = isArabic ? 'خالص' : 'Settled';

  if (netSum > 0) {
    status = 'YOU_OWE';
    humanReadableText = isArabic
      ? `النتيجة الصافية: أنت مدين لـ ${contactName} بـ ${formattedAbs}`
      : `Net Result: You owe ${contactName} ${formattedAbs}`;
    shortSummary = isArabic ? `عليك ${formattedAbs}` : `You owe ${formattedAbs}`;
  } else if (netSum < 0) {
    status = 'OWES_YOU';
    humanReadableText = isArabic
      ? `النتيجة الصافية: ${contactName} مدين لك بـ ${formattedAbs}`
      : `Net Result: ${contactName} owes you ${formattedAbs}`;
    shortSummary = isArabic ? `لك ${formattedAbs}` : `Owes you ${formattedAbs}`;
  }

  const sortedDates = contactTxs
    .map((t) => new Date(t.date).getTime())
    .sort((a, b) => b - a);
  const lastActivityDate = sortedDates[0] ? new Date(sortedDates[0]).toISOString() : undefined;

  return {
    contactId,
    contactName,
    netAmount: netSum,
    status,
    formattedAmount: formattedAbs,
    humanReadableText,
    shortSummary,
    totalGivenToYou,
    totalPaidByYou,
    transactionCount: contactTxs.length,
    lastActivityDate,
  };
}

/**
 * Helper function for Quick Input processing
 */
export function processQuickInput(
  contactName: string,
  rawAmount: string | number,
  existingTransactions: Transaction[] = [],
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false
): {
  success: boolean;
  errorMessage?: string;
  interpretation?: SmartInterpretation;
  updatedNetBalance?: NetBalance;
  projectedNetStatusText?: string;
} {
  const parsed = parseSignedAmount(rawAmount);
  if (!parsed.isValid) {
    return {
      success: false,
      errorMessage: parsed.errorMessage || 'Invalid amount input',
    };
  }

  const name = contactName.trim();
  if (!name) {
    return {
      success: false,
      errorMessage: isArabic ? 'يرجى كتابة اسم الشخص' : 'Contact name is required',
    };
  }

  const interpretation = interpretTransaction(name, parsed.amount, currencyCode, isArabic);

  const tempTx: Transaction = {
    id: 'temp-preview',
    contactId: name.toLowerCase().replace(/\s+/g, '-'),
    contactName: name,
    signedAmount: parsed.amount,
    category: 'General',
    date: new Date().toISOString(),
  };

  const updatedTxs = [...existingTransactions, tempTx];
  const updatedNetBalance = calculateNetBalance(
    tempTx.contactId || '',
    name,
    updatedTxs,
    currencyCode,
    isArabic
  );

  return {
    success: true,
    interpretation,
    updatedNetBalance,
    projectedNetStatusText: updatedNetBalance.humanReadableText,
  };
}

/**
 * Simplified Group Debt Settlement Algorithm
 */
export function simplifyGroupDebts(
  contacts: { id: string; name: string }[],
  transactions: Transaction[],
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false
): SimplifiedDebt[] {
  const balances: Record<string, number> = {};
  contacts.forEach((c) => {
    balances[c.name] = 0;
  });

  transactions.forEach((tx) => {
    const name = tx.contactName;
    if (balances[name] === undefined) {
      balances[name] = 0;
    }
    balances[name] += tx.signedAmount;
  });

  interface PersonBalance {
    name: string;
    amount: number;
  }

  const debtors: PersonBalance[] = [];
  const creditors: PersonBalance[] = [];

  Object.entries(balances).forEach(([name, bal]) => {
    const rounded = Math.round(bal * 100) / 100;
    if (rounded < -0.01) {
      debtors.push({ name, amount: -rounded });
    } else if (rounded > 0.01) {
      creditors.push({ name, amount: rounded });
    }
  });

  debtors.sort((a, b) => b.amount - a.amount);
  creditors.sort((a, b) => b.amount - a.amount);

  const simplified: SimplifiedDebt[] = [];
  let dIdx = 0;
  let cIdx = 0;

  while (dIdx < debtors.length && cIdx < creditors.length) {
    const debtor = debtors[dIdx];
    const creditor = creditors[cIdx];

    const settledAmount = Math.min(debtor.amount, creditor.amount);
    const roundedSettled = Math.round(settledAmount * 100) / 100;

    if (roundedSettled > 0) {
      simplified.push({
        fromContactName: debtor.name,
        toContactName: creditor.name,
        amount: roundedSettled,
        formattedAmount: formatCurrencyValue(roundedSettled, currencyCode, isArabic),
      });
    }

    debtor.amount -= settledAmount;
    creditor.amount -= settledAmount;

    if (debtor.amount < 0.01) dIdx++;
    if (creditor.amount < 0.01) cIdx++;
  }

  return simplified;
}

/**
 * Generates WhatsApp settlement summary
 */
export function generateWhatsAppSummary(
  contact: Contact,
  transactions: Transaction[],
  netBalance: NetBalance,
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false
): string {
  const contactTxs = transactions.filter(
    (t) => t.contactId === contact.id || t.contactName.toLowerCase() === contact.name.toLowerCase()
  );

  let statusEmoji = '🤝';
  let statusStatement = isArabic ? 'الحساب متسوي بالكامل!' : 'All settled up!';

  if (netBalance.status === 'YOU_OWE') {
    statusEmoji = '🔴';
    statusStatement = isArabic
      ? `أنا مدين لك بـ ${netBalance.formattedAmount}`
      : `I owe you ${netBalance.formattedAmount}`;
  } else if (netBalance.status === 'OWES_YOU') {
    statusEmoji = '🟢';
    statusStatement = isArabic
      ? `أنت مدين لي بـ ${netBalance.formattedAmount}`
      : `You owe me ${netBalance.formattedAmount}`;
  }

  const dateLocale = isArabic ? 'ar-SA' : 'en-US';

  let text = isArabic
    ? `*تقرير الحساب والمصاريف من FairShare (${contact.name})*\n`
    : `*FairShare Ledger Summary for ${contact.name}*\n`;

  text += `📅 ${isArabic ? 'التاريخ:' : 'Date:'} ${new Date().toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' })}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `${statusEmoji} *${isArabic ? 'الصافي النهائي:' : 'Net Status:'}* ${statusStatement}\n`;
  text += `• ${isArabic ? 'إجمالي ما استلمته منك:' : 'Total Received:'} ${formatCurrencyValue(netBalance.totalGivenToYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'إجمالي ما دفعته لك:' : 'Total Paid:'} ${formatCurrencyValue(netBalance.totalPaidByYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'عدد العمليات:' : 'Entries:'} ${netBalance.transactionCount}\n\n`;

  if (contactTxs.length > 0) {
    text += `*${isArabic ? 'آخر المعاملات:' : 'Recent Activity:'}*\n`;
    contactTxs.slice(0, 5).forEach((tx) => {
      const interp = interpretTransaction(contact.name, tx.signedAmount, currencyCode, isArabic);
      const dateStr = new Date(tx.date).toLocaleDateString(dateLocale, { month: 'numeric', day: 'numeric' });
      text += `▫️ ${dateStr}: ${interp.humanReadablePhrase} ${tx.note ? `("${tx.note}")` : ''}\n`;
    });
  }

  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `_${isArabic ? 'تم الإنشاء بواسطة FairShare' : 'Sent via FairShare Expense Tracker'}_`;

  return text;
}
