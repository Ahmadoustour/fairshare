/**
 * FairShare - Smart Signed-Amount Parsing & Translation Logic (Bilingual Arabic & English)
 * 
 * Logic Spec:
 * - Positive (+ or no sign): [Contact] gave you $X (You owe them / Credit badge)
 * - Negative (-): You paid [Contact] $X (Debited / You paid them badge)
 * - Net Balance:
 *     Sum > 0  => "You owe [Contact] $X" (أنت مدين لـ [فلان] بـ)
 *     Sum < 0  => "[Contact] owes you $X" ([فلان] مدين لك بـ)
 *     Sum == 0 => "All settled up" (الحساب مصفّى بالكامل)
 */

import { NetBalance, SmartInterpretation, Transaction, Contact, CurrencyCode, FlowType } from '../types';
import { CURRENCY_CONFIG, formatCurrencyValue, formatRawInCurrency } from './currencyRates';
import { getTransactionCashflowKind, isTransactionSettled, isUndatedConfirmedCashflow } from './debtMatching';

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

  // Remove multi-char dotted Arabic currency tokens & ISO currency codes before single-char cleanup
  cleanStr = cleanStr.replace(/ريال إيراني|ر\.س|د\.إ|ل\.ل|د\.ع|ج\.م|د\.ك|ر\.ق|د\.أ|USD|EUR|GBP|SAR|AED|QAR|KWD|CAD|AUD|TRY|EGP|INR|IQD|JOD|LBP|JPY|IRR/gi, '');

  // Remove remaining currency symbols, spaces, letters
  cleanStr = cleanStr.replace(/[$€£₹₺¥دإرسجم\s]/gi, '').trim();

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
      : `Cash Income: Received ${formatted}${title} and added to your balance`;
    const impact = isArabic
      ? `زاد رصيد الكاش المتوفر لديك بمقدار ${formatted}`
      : `Your available cash balance increased by ${formatted}`;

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
      : `Expenses: Paid ${formatted}${title} and deducted from your balance`;
    const impact = isArabic
      ? `نقص رصيد الكاش المتوفر لديك بمقدار ${formatted}`
      : `Your available cash balance decreased by ${formatted}`;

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
    ? ''
    : `All settled up with ${contactName}`;
  let shortSummary = isArabic ? '' : 'Settled';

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

  let statusEmoji = '🤝';
  let statusStatement = isArabic ? 'الحساب مصفّى بالكامل!' : 'All settled up!';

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
    : `*Account & Expense Report from FairShare (${safeContactName})*\n`;

  text += `📅 ${isArabic ? 'التاريخ:' : 'Date:'} ${new Date().toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' })}\n`;
  text += `━━━━━━━━━━━━━━━━━━━━━\n`;
  text += `${statusEmoji} *${isArabic ? 'الصافي النهائي:' : 'Final Net:'}* ${statusStatement}\n`;
  text += `• ${isArabic ? 'إجمالي ما استلمته منك:' : 'Total received from you:'} ${formatCurrencyValue(netBalance.totalGivenToYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'إجمالي ما دفعته لك:' : 'Total paid to you:'} ${formatCurrencyValue(netBalance.totalPaidByYou, currencyCode, isArabic)}\n`;
  text += `• ${isArabic ? 'عدد العمليات:' : 'Transaction Count:'} ${netBalance.transactionCount}\n\n`;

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
    text += `⏳ *${isArabic ? 'المعاملات والالتزامات بأجل:' : 'Dated Transactions & Obligations:'}*\n`;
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
        ? (isArabic ? 'عائد بأجل' : 'Dated Income')
        : t.signedAmount < 0
        ? (isArabic ? 'دين لك بأجل' : 'Dated Debt Owed to You')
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
  text += `_${isArabic ? 'تم الإنشاء بواسطة FairShare' : 'Generated by FairShare'}_`;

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
  const deletedLabel = isArabic ? 'الحساب محذوف' : 'Deleted Account';
  const cleanDeletedUser = String(tx.deletedPeerUsername || '').trim().toLowerCase().replace(/^@+/, '');
  const rawName = tx.isDeletedPeerSnapshot
    ? (cleanDeletedUser ? `@${cleanDeletedUser} (${deletedLabel})` : (tx.deletedPeerDisplayLabel || deletedLabel))
    : (contactName || tx.contactName || '');
  const cleanedName = String(rawName)
    .replace(/<[^>]+>/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .trim() || (isArabic ? 'جهة اتصال' : 'Contact');
  const safeContact = tx.isFormerFriendTx && !tx.isDeletedPeerSnapshot
    ? `${cleanedName} (${isArabic ? 'صديق سابق' : 'Former Friend'})`
    : cleanedName;

  const cur = tx.originalCurrency || 'USD';
  const amount = Number(tx.originalAmount ?? Math.abs(tx.signedAmount ?? 0));
  const formattedVal = formatRawInCurrency(amount, cur, isArabic);

  const cfKind = getTransactionCashflowKind(tx);
  const isExpense = cfKind === 'EXPENSE';
  const isIncome = cfKind === 'INCOME';
  const isGive = (tx as any).type === 'GIVE' || tx.flowType === 'YOU_PAID_THEM' || ((tx as any).type !== 'TAKE' && (tx.signedAmount ?? 0) < 0);
  const isDirectCash = Boolean(tx.isDirectCashflow);

  let typePhrase = '';
  let emoji = '📄';

  if (isExpense && tx.dueDate) {
    emoji = '⏳';
    typePhrase = isArabic ? 'مصروف بأجل ⏳' : 'Dated Expense ⏳';
  } else if (isIncome && tx.dueDate) {
    emoji = '⏳';
    typePhrase = isArabic ? 'عائد بأجل ⏳' : 'Dated Income ⏳';
  } else if (isExpense) {
    emoji = '💵';
    typePhrase = isDirectCash
      ? (isArabic ? 'مصروف نقدي مباشر' : 'Direct Cash Expense')
      : (isArabic ? 'طلب سداد مصروف من دون أجل' : 'Expense Payment Request (Undated)');
  } else if (isIncome) {
    emoji = '💵';
    typePhrase = isDirectCash
      ? (isArabic ? 'عائد نقدي مباشر' : 'Direct Cash Income')
      : (isArabic ? 'طلب استلام عائد من دون أجل' : 'Income Receipt Request (Undated)');
  } else if (isGive) {
    emoji = '🟢';
    typePhrase = tx.dueDate
      ? (isArabic ? `دين لك بأجل (مستحق على ${safeContact}) ⏳` : `Dated debt owed to you (Due from ${safeContact}) ⏳`)
      : (isArabic ? `دين لك (مستحق على ${safeContact})` : `Debt owed to you (Due from ${safeContact})`);
  } else {
    emoji = '🔴';
    typePhrase = tx.dueDate
      ? (isArabic ? `دين عليك بأجل (مستحق لـ ${safeContact}) ⏳` : `Dated debt you owe (Due to ${safeContact}) ⏳`)
      : (isArabic ? `دين عليك (مستحق لـ ${safeContact})` : `Debt you owe (Due to ${safeContact})`);
  }

  const dateLocale = isArabic ? 'ar-SA' : 'en-US';
  const txDate = tx.date ? new Date(tx.date).toLocaleDateString(dateLocale, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const cleanNote = tx.note
    ? String(tx.note).replace(/<[^>]+>/g, '').replace(/[\u202A-\u202E\u2066-\u2069]/g, '').trim()
    : '';

  let msg = isArabic
    ? `*تفاصيل المعاملة المالية عبر FairShare*\n`
    : `*Financial Transaction Details via FairShare*\n`;

  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `👤 *${isArabic ? 'الطرف الآخر:' : 'Counterparty:'}* ${safeContact}\n`;
  msg += `${emoji} *${isArabic ? 'النوع:' : 'Type:'}* ${typePhrase}\n`;
  msg += `💰 *${isArabic ? 'المبلغ:' : 'Amount:'}* ${formattedVal}\n`;

  if (!isUndatedConfirmedCashflow(tx) && typeof tx.remainingAmount === 'number' && tx.remainingAmount < amount) {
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

  if (isTransactionSettled(tx)) {
    msg += `✅ *${isArabic ? 'الحالة:' : 'Status:'}* ${isArabic ? 'مسدد بالكامل ✓' : 'Settled in full ✓'}\n`;
  } else if (tx.status === 'PENDING_APPROVAL') {
    msg += `⏳ *${isArabic ? 'الحالة:' : 'Status:'}* ${isArabic ? 'قيد الموافقة' : 'Pending Approval'}\n`;
  }

  msg += `━━━━━━━━━━━━━━━━━━━━━\n`;
  msg += `_${isArabic ? 'تطبيق FairShare الذكي لإدارة المصاريف والديون' : 'FairShare Smart Expense & Debt Tracker App'}_`;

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
