/**
 * FairShare - Currency Conversion Rates & Formatting
 * Uses base currency USD with accurate standard exchange rates.
 * Supports Lebanese Pound (LBP) and free open exchange rate syncing.
 */

import { CurrencyCode } from '../types';

export interface CurrencyMeta {
  code: CurrencyCode;
  symbol: string;
  nameEn: string;
  nameAr: string;
  currencyInSentenceAr: string; // e.g. "بالدولار", "بالليرة اللبنانية"
  currencyInSentenceEn: string; // e.g. "in US Dollar", "in Lebanese Pound"
  rateFromUSD: number; // 1 USD = rate
}

export const CURRENCY_CONFIG: Record<CurrencyCode, CurrencyMeta> = {
  USD: {
    code: 'USD',
    symbol: '$',
    nameEn: 'US Dollar',
    nameAr: 'دولار أمريكي',
    currencyInSentenceAr: 'بالدولار',
    currencyInSentenceEn: 'in US Dollar',
    rateFromUSD: 1.0,
  },
  SAR: {
    code: 'SAR',
    symbol: 'ر.س ',
    nameEn: 'Saudi Riyal',
    nameAr: 'ريال سعودي',
    currencyInSentenceAr: 'بالريال السعودي',
    currencyInSentenceEn: 'in Saudi Riyal',
    rateFromUSD: 3.75,
  },
  AED: {
    code: 'AED',
    symbol: 'د.إ ',
    nameEn: 'UAE Dirham',
    nameAr: 'درهم إماراتي',
    currencyInSentenceAr: 'بالدرهم الإماراتي',
    currencyInSentenceEn: 'in UAE Dirham',
    rateFromUSD: 3.67,
  },
  LBP: {
    code: 'LBP',
    symbol: 'ل.ل ',
    nameEn: 'Lebanese Pound',
    nameAr: 'ليرة لبنانية',
    currencyInSentenceAr: 'بالليرة اللبنانية',
    currencyInSentenceEn: 'in Lebanese Pound',
    rateFromUSD: 89500.0, // Real market and bank rate in Lebanon: 89,500 LBP = $1 USD
  },
  EUR: {
    code: 'EUR',
    symbol: '€',
    nameEn: 'Euro',
    nameAr: 'يورو',
    currencyInSentenceAr: 'باليورو',
    currencyInSentenceEn: 'in Euro',
    rateFromUSD: 0.92,
  },
  GBP: {
    code: 'GBP',
    symbol: '£',
    nameEn: 'British Pound',
    nameAr: 'جنيه إسترليني',
    currencyInSentenceAr: 'بالجنيه الإسترليني',
    currencyInSentenceEn: 'in British Pound',
    rateFromUSD: 0.79,
  },
  EGP: {
    code: 'EGP',
    symbol: 'ج.م ',
    nameEn: 'Egyptian Pound',
    nameAr: 'جنيه مصري',
    currencyInSentenceAr: 'بالجنيه المصري',
    currencyInSentenceEn: 'in Egyptian Pound',
    rateFromUSD: 48.5,
  },
  TRY: {
    code: 'TRY',
    symbol: '₺',
    nameEn: 'Turkish Lira',
    nameAr: 'ليرة تركية',
    currencyInSentenceAr: 'بالليرة التركية',
    currencyInSentenceEn: 'in Turkish Lira',
    rateFromUSD: 34.2,
  },
  INR: {
    code: 'INR',
    symbol: '₹',
    nameEn: 'Indian Rupee',
    nameAr: 'روبية هندية',
    currencyInSentenceAr: 'بالروبية الهندية',
    currencyInSentenceEn: 'in Indian Rupee',
    rateFromUSD: 83.5,
  },
  CAD: {
    code: 'CAD',
    symbol: 'CA$',
    nameEn: 'Canadian Dollar',
    nameAr: 'دولار كندي',
    currencyInSentenceAr: 'بالدولار الكندي',
    currencyInSentenceEn: 'in Canadian Dollar',
    rateFromUSD: 1.36,
  },
  AUD: {
    code: 'AUD',
    symbol: 'AU$',
    nameEn: 'Australian Dollar',
    nameAr: 'دولار أسترالي',
    currencyInSentenceAr: 'بالدولار الأسترالي',
    currencyInSentenceEn: 'in Australian Dollar',
    rateFromUSD: 1.52,
  },
};

const LIVE_RATES_KEY = 'fairshare_live_rates';

// In-memory runtime cache of rates
let dynamicRates: Record<string, number> = (() => {
  try {
    const cached = localStorage.getItem(LIVE_RATES_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    }
  } catch {
    // fallback
  }
  return {};
})();

/**
 * Fetch latest free real exchange rates from open web endpoint (no auth/keys required)
 */
export async function syncRealExchangeRates(): Promise<{ success: boolean; date?: string }> {
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!res.ok) throw new Error('Failed to fetch open rates');
    const data = await res.json();
    if (data && data.rates) {
      const newRates: Record<string, number> = { ...data.rates };
      if (!newRates.LBP || newRates.LBP < 15000) {
        newRates.LBP = 89500;
      }
      dynamicRates = newRates;
      localStorage.setItem(LIVE_RATES_KEY, JSON.stringify(newRates));
      return { success: true, date: data.time_last_update_utc };
    }
  } catch {
    // Offline or network error - use robust defaults
  }
  return { success: false };
}

/**
 * Get current rate for a currency (from USD)
 */
export function getExchangeRateFromUSD(code: CurrencyCode): number {
  if (code === 'USD') return 1.0;
  if (dynamicRates[code] && dynamicRates[code] > 0) {
    if (code === 'LBP' && dynamicRates[code] < 15000) {
      return 89500;
    }
    return dynamicRates[code];
  }
  return CURRENCY_CONFIG[code]?.rateFromUSD || 1.0;
}

/**
 * Converts an amount from base currency (USD) to target currency.
 */
export function convertFromBase(amountInUSD: number, targetCurrency: CurrencyCode): number {
  const rate = getExchangeRateFromUSD(targetCurrency);
  return Math.round(amountInUSD * rate * 100) / 100;
}

/**
 * Converts an amount from source currency into base currency (USD).
 */
export function convertToBase(amountInSource: number, sourceCurrency: CurrencyCode): number {
  const rate = getExchangeRateFromUSD(sourceCurrency);
  if (rate <= 0) return amountInSource;
  return Math.round((amountInSource / rate) * 100) / 100;
}

/**
 * Converts between any two currencies
 */
export function convertBetweenCurrencies(
  amount: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode
): number {
  if (fromCurrency === toCurrency) return amount;
  const inUSD = convertToBase(amount, fromCurrency);
  return convertFromBase(inUSD, toCurrency);
}

/**
 * Formats a currency amount with symbol and proper number formatting.
 */
export function formatCurrencyValue(
  amountInUSD: number,
  currencyCode: CurrencyCode,
  isArabic: boolean = false
): string {
  const meta = CURRENCY_CONFIG[currencyCode] || CURRENCY_CONFIG.USD;
  const converted = convertFromBase(amountInUSD, currencyCode);

  const hasDecimals = currencyCode !== 'LBP' && converted % 1 !== 0;
  const formattedNumber = Math.abs(converted).toLocaleString(isArabic ? 'ar-SA' : 'en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });

  return isArabic
    ? `${formattedNumber} ${meta.symbol.trim()}`
    : `${meta.symbol}${formattedNumber}`;
}

/**
 * Formats raw amount directly in its own currency without conversion
 */
export function formatRawInCurrency(
  amount: number,
  currencyCode: CurrencyCode,
  isArabic: boolean = false
): string {
  const meta = CURRENCY_CONFIG[currencyCode] || CURRENCY_CONFIG.USD;
  const hasDecimals = currencyCode !== 'LBP' && amount % 1 !== 0;
  const formattedNumber = Math.abs(amount).toLocaleString(isArabic ? 'ar-SA' : 'en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });

  return isArabic
    ? `${formattedNumber} ${meta.symbol.trim()}`
    : `${meta.symbol}${formattedNumber}`;
}

/**
 * Requirement 2: Returns natural payment phrase like "دفعت بالدولار" or "استلمت بالليرة اللبنانية"
 * Works for both old and new transactions!
 */
export function getPaymentMethodPhrase(
  isCredit: boolean, // true = credit (+, received), false = debit (-, paid)
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = true
): string {
  const meta = CURRENCY_CONFIG[currencyCode] || CURRENCY_CONFIG.USD;
  if (isArabic) {
    const action = isCredit ? 'استلمت' : 'دفعت';
    const currencyStr = meta.currencyInSentenceAr || `بـ ${meta.nameAr}`;
    return `${action} ${currencyStr}`;
  } else {
    const action = isCredit ? 'Received' : 'Paid';
    const currencyStr = meta.currencyInSentenceEn || `in ${meta.nameEn}`;
    return `${action} ${currencyStr}`;
  }
}

/**
 * Calculates a transaction's value in a given target currency.
 * CRITICAL IMMUTABILITY RULE:
 * If targetCurrency matches tx.originalCurrency, returns the exact originalAmount!
 * Zero floating-point drift, zero exchange rate fluctuations, 100% stable forever.
 */
export function getTransactionAmountInCurrency(
  tx: { originalAmount?: number; originalCurrency?: CurrencyCode; signedAmount: number },
  targetCurrency: CurrencyCode
): number {
  const origAmount = tx.originalAmount ?? Math.abs(tx.signedAmount);
  const origCurr = tx.originalCurrency ?? 'USD';

  // 1. EXACT MATCH: The original amount in its original currency is immutable!
  if (origCurr === targetCurrency) {
    return origAmount;
  }

  // 2. CONVERSION: Calculate what it equals in targetCurrency at current real exchange rate
  return convertBetweenCurrencies(origAmount, origCurr, targetCurrency);
}

/**
 * Formats a transaction in a given currency respecting immutability
 */
export function formatTransactionInCurrency(
  tx: { originalAmount?: number; originalCurrency?: CurrencyCode; signedAmount: number },
  targetCurrency: CurrencyCode,
  isArabic: boolean = false
): string {
  const origCurr = tx.originalCurrency ?? 'USD';
  const isOriginal = origCurr === targetCurrency;

  if (isOriginal) {
    const origAmount = tx.originalAmount ?? Math.abs(tx.signedAmount);
    return formatRawInCurrency(origAmount, origCurr, isArabic);
  }

  const converted = getTransactionAmountInCurrency(tx, targetCurrency);
  return formatRawInCurrency(converted, targetCurrency, isArabic);
}
