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
import { CURRENCY_CONFIG, convertFromBase, formatCurrencyValue, formatRawInCurrency } from './currencyRates';

export { CURRENCY_CONFIG, formatCurrencyValue, formatRawInCurrency };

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

  // Strip RTL directional overrides and hidden control characters first before sign detection
  let cleanStr = trimmed.replace(/[\u200E\u200F\u202A-\u202E\uFEFF]/g, '').trim();

  let isNegative = false;

  if (cleanStr.startsWith('-')) {
    isNegative = true;
    cleanStr = cleanStr.substring(1);
  } else if (cleanStr.startsWith('+')) {
    isNegative = false;
    cleanStr = cleanStr.substring(1);
  }

  // Normalize Arabic-Indic digits (٠-٩ and Persian ۰-۹)
  const arabicIndicDigits: Record<string, string> = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  };
  cleanStr = cleanStr.replace(/[٠-٩۰-۹]/g, (d) => arabicIndicDigits[d] || d);

  // Strip RTL directional overrides and hidden control characters
  cleanStr = cleanStr.replace(/[\u200E\u200F\u202A-\u202E]/g, '');

  // Remove currency symbols, spaces, letters
  cleanStr = cleanStr.replace(/[$€£₹₺دإرسجمLLBPUSD\s]/gi, '').trim();

  // Support leading dot or comma (.75 or ,75 -> 0.75)
  if (cleanStr.startsWith('.') || cleanStr.startsWith(',') || cleanStr.startsWith('،')) {
    cleanStr = '0' + cleanStr;
  }
  // Support trailing dot or comma (100. or 100, -> 100)
  if (cleanStr.endsWith('.') || cleanStr.endsWith(',') || cleanStr.endsWith('،')) {
    cleanStr = cleanStr.slice(0, -1);
  }

  // Smart separator detection: support thousands commas (e.g. 1,000) and decimal commas (e.g. 50,5 or 25,50 or 50،75)
  const hasComma = cleanStr.includes(',') || cleanStr.includes('،');
  const hasDot = cleanStr.includes('.');

  if (hasComma && hasDot) {
    const lastComma = Math.max(cleanStr.lastIndexOf(','), cleanStr.lastIndexOf('،'));
    const lastDot = cleanStr.lastIndexOf('.');
    if (lastComma > lastDot) {
      // European format: 1.000,50 -> dot is thousands, comma is decimal
      cleanStr = cleanStr.replace(/\./g, '').replace(/[،,]/g, '.');
    } else {
      // Standard format: 1,000.50 -> comma is thousands, dot is decimal
      cleanStr = cleanStr.replace(/[،,]/g, '');
    }
  } else if (hasComma) {
    // Only comma/Arabic comma exists
    // If it matches standard thousands grouping (e.g. 1,000 or 1,000,000 or 25,000)
    if (/^\d{1,3}(?:[،,]\d{3})+$/.test(cleanStr)) {
      cleanStr = cleanStr.replace(/[،,]/g, '');
    } else {
      // Decimal comma (e.g. 50,5 or 25,50 or 50،75)
      cleanStr = cleanStr.replace(/[،,]/g, '.');
    }
  }

  // If multiple dots exist (e.g. accidental double dot 10..5), keep only first as decimal
  const dotParts = cleanStr.split('.');
  if (dotParts.length > 2) {
    cleanStr = dotParts[0] + '.' + dotParts.slice(1).join('');
  }

  cleanStr = cleanStr.replace(/[^\d.]/g, '');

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

  // 3. Person Debt: They gave you (+) vs You paid/gave them (-)
  const personName = name || (isArabic ? 'الشخص' : 'Person');
  const isTheyGaveYou = signedAmountUSD > 0 || (signedAmountUSD === 0 && flowType === 'THEY_GAVE_YOU');

  if (isTheyGaveYou) {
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
    // 4. Person Debt: You paid/gave them (-) -> they owe you!
    const absVal = Math.abs(signedAmountUSD);
    const phrase = isArabic ? `أنت دفعت لـ ${personName} ${formatted}` : `You paid ${personName} ${formatted}`;
    const impact = isArabic ? `${personName} مدين لك بـ ${formatted}` : `${personName} owes you ${formatted}`;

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
    (t) =>
      (t.contactId === contactId || t.contactName.toLowerCase() === contactName.toLowerCase()) &&
      !t.isDirectCashflow &&
      t.flowType !== 'INCOME' &&
      t.flowType !== 'EXPENSE' &&
      t.status !== 'REJECTED'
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
  if (Object.is(netSum, -0) || Math.abs(netSum) < 0.000001) {
    netSum = 0;
  }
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
  // Sanitize contact name against script tags and RTL overrides
  const safeContactName = String(contact?.name || '')
    .replace(/<[^>]+>/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .trim() || (isArabic ? 'جهة اتصال' : 'Contact');

  const contactTxs = transactions.filter(
    (t) =>
      (t.contactId === contact.id || t.contactName.toLowerCase() === contact.name.toLowerCase()) &&
      !t.isDirectCashflow &&
      t.flowType !== 'INCOME' &&
      t.flowType !== 'EXPENSE' &&
      t.status !== 'REJECTED'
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
    ? `*تقرير الحساب والمصاريف من FairShare (${safeContactName})*\n`
    : `*FairShare Ledger Summary for ${safeContactName}*\n`;

  text += `📅 ${isArabic ? 'التاريخ:' : 'Date:'} ${new Date().toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' })}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `${statusEmoji} *${isArabic ? 'الصافي النهائي:' : 'Net Status:'}* ${statusStatement}\n`;
  text += `• ${isArabic ? 'إجمالي ما استلمته منك:' : 'Total Received:'} ${formatCurrencyValue(netBalance.totalGivenToYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'إجمالي ما دفعته لك:' : 'Total Paid:'} ${formatCurrencyValue(netBalance.totalPaidByYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'عدد العمليات:' : 'Entries:'} ${netBalance.transactionCount}\n\n`;

  // Active dated obligations for this contact (dated expenses, dated revenues, and dated debts)
  const datedItems = transactions.filter(
    (t) =>
      (t.contactId === contact.id || (t.contactName && t.contactName.toLowerCase() === contact.name.toLowerCase())) &&
      Boolean(t.dueDate) &&
      !t.settled &&
      t.status !== 'REJECTED'
  );

  if (datedItems.length > 0) {
    text += `━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `⏳ *${isArabic ? 'المعاملات والالتزامات بأجل:' : 'Dated Obligations & Deadlines:'}*\n`;
    datedItems.forEach((t) => {
      const isExp = t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0);
      const isInc = t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0);
      const cur = t.originalCurrency || currencyCode;
      const origAmt = t.originalAmount !== undefined ? t.originalAmount : Math.abs(t.signedAmount);
      const remAmt = t.remainingAmount !== undefined ? t.remainingAmount : origAmt;
      const formattedOrig = formatRawInCurrency(origAmt, cur, isArabic);
      const formattedRem = formatRawInCurrency(remAmt, cur, isArabic);
      const dueFormatted = new Date(t.dueDate!).toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' });
      const itemTitle = isExp
        ? (isArabic ? 'مصروف بأجل' : 'Dated Expense')
        : isInc
        ? (isArabic ? 'عائد بأجل' : 'Dated Revenue')
        : t.signedAmount < 0
        ? (isArabic ? 'دين لك بأجل' : 'Dated Debt Owed To You')
        : (isArabic ? 'دين عليك بأجل' : 'Dated Debt You Owe');

      text += `• ${itemTitle}: ${formattedOrig}`;
      if (remAmt < origAmt) {
        text += ` (${isArabic ? 'المتبقي:' : 'Remaining:'} ${formattedRem})`;
      }
      text += ` — ${isArabic ? 'الاستحقاق:' : 'Due:'} ${dueFormatted}\n`;
    });
    text += `\n`;
  }

  // Single Clean Net Balance Summary (No bulk transaction dump)
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `_${isArabic ? 'تم الإنشاء بواسطة FairShare' : 'Sent via FairShare Expense Tracker'}_`;

  return text;
}

/**
 * Generates a clean, polite, single-transaction WhatsApp message and link
 * Symmetrically applied across all 4 interaction origins (WAY 1 - WAY 4)
 */
export function generateTransactionWhatsAppMessage(
  tx: Transaction,
  contactName?: string,
  isArabic: boolean = false
): string {
  const safeContact = String(contactName || tx.contactName || '')
    .replace(/<[^>]+>/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .trim() || (isArabic ? 'جهة اتصال' : 'Contact');

  const cur = tx.originalCurrency || 'USD';
  const amount = Number(tx.originalAmount ?? Math.abs(tx.signedAmount ?? 0));
  const formattedVal = formatRawInCurrency(amount, cur, isArabic);

  const isExpense = tx.flowType === 'EXPENSE' || (tx.isDirectCashflow && (tx.signedAmount ?? 0) < 0);
  const isIncome = tx.flowType === 'INCOME' || (tx.isDirectCashflow && (tx.signedAmount ?? 0) > 0);
  const isGive = (tx as any).type === 'GIVE' || tx.flowType === 'YOU_PAID_THEM' || ((tx as any).type !== 'TAKE' && (tx.signedAmount ?? 0) < 0);
  const isDirectCash = Boolean(tx.isDirectCashflow);

  let typePhrase = '';
  let emoji = '📄';

  if (isExpense && tx.dueDate) {
    emoji = '⏳';
    typePhrase = isArabic ? 'مصروف بأجل ⏳' : 'Dated Expense ⏳';
  } else if (isIncome && tx.dueDate) {
    emoji = '⏳';
    typePhrase = isArabic ? 'عائد بأجل ⏳' : 'Dated Revenue ⏳';
  } else if (isDirectCash) {
    emoji = '💵';
    typePhrase = isExpense
      ? (isArabic ? 'مصروف نقدي مباشر' : 'Direct Cash Expense')
      : (isArabic ? 'عائد نقدي مباشر' : 'Direct Cash Income');
  } else if (isGive) {
    emoji = '🟢';
    typePhrase = tx.dueDate
      ? (isArabic ? `دين لك بأجل (مستحق على ${safeContact}) ⏳` : `Dated Credit (Owed by ${safeContact}) ⏳`)
      : (isArabic ? `دين لك (مستحق على ${safeContact})` : `Credit to you (Owed by ${safeContact})`);
  } else {
    emoji = '🔴';
    typePhrase = tx.dueDate
      ? (isArabic ? `دين عليك بأجل (مستحق لـ ${safeContact}) ⏳` : `Dated Debit (Owed to ${safeContact}) ⏳`)
      : (isArabic ? `دين عليك (مستحق لـ ${safeContact})` : `Debit owed by you (To ${safeContact})`);
  }

  const dateLocale = isArabic ? 'ar-SA' : 'en-US';
  const txDate = tx.date ? new Date(tx.date).toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const cleanNote = tx.note
    ? String(tx.note).replace(/<[^>]+>/g, '').replace(/[\u202A-\u202E\u2066-\u2069]/g, '').trim()
    : '';

  let msg = isArabic
    ? `*تفاصيل المعاملة المالية عبر FairShare*\n`
    : `*FairShare Transaction Details*\n`;

  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `👤 *${isArabic ? 'الطرف الآخر:' : 'Counterparty:'}* ${safeContact}\n`;
  msg += `${emoji} *${isArabic ? 'النوع:' : 'Type:'}* ${typePhrase}\n`;
  msg += `💰 *${isArabic ? 'المبلغ:' : 'Amount:'}* ${formattedVal}\n`;

  if (typeof tx.remainingAmount === 'number' && tx.remainingAmount < amount) {
    const formattedRemaining = formatRawInCurrency(tx.remainingAmount, cur, isArabic);
    msg += `📉 *${isArabic ? 'المتبقي:' : 'Remaining:'}* ${formattedRemaining}\n`;
  }

  if (txDate) {
    msg += `📅 *${isArabic ? 'التاريخ:' : 'Date:'}* ${txDate}\n`;
  }

  if (tx.dueDate) {
    const dueFormatted = new Date(tx.dueDate).toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' });
    msg += `⏰ *${isArabic ? 'موعد الاستحقاق:' : 'Due Date:'}* ${dueFormatted}\n`;
  }

  if (cleanNote) {
    msg += `📝 *${isArabic ? 'الملاحظة:' : 'Note:'}* ${cleanNote}\n`;
  }

  if (tx.settled) {
    msg += `✅ *${isArabic ? 'الحالة:' : 'Status:'}* ${isArabic ? 'متسوية بالكامل' : 'Settled'}\n`;
  } else if (tx.status === 'PENDING_APPROVAL') {
    msg += `⏳ *${isArabic ? 'الحالة:' : 'Status:'}* ${isArabic ? 'قيد الموافقة' : 'Pending Approval'}\n`;
  }

  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `_${isArabic ? 'تطبيق FairShare الذكي لإدارة المصاريف والديون' : 'FairShare Expense & Debt Tracker'}_`;

  return msg;
}

/**
 * Generates a direct WhatsApp URL for a single transaction
 */
export function generateTransactionWhatsAppUrl(
  tx: Transaction,
  contactName?: string,
  isArabic: boolean = false
): string {
  const msg = generateTransactionWhatsAppMessage(tx, contactName, isArabic);
  return `https://wa.me/?text=${encodeURIComponent(msg)}`;
}
