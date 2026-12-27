/**
 * FairShare - Currency Conversion Rates & Formatting
 * Uses base currency USD with accurate standard exchange rates.
 * Supports Lebanese Pound (LBP) and free open exchange rate syncing.
 */

import { CurrencyCode } from '../types';

export interface CurrencyMeta {
  code: CurrencyCode;
  symbol: string;
  symbolAr: string;
  symbolEn: string;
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
    symbolAr: '$',
    symbolEn: '$',
    nameEn: 'US Dollar',
    nameAr: 'دولار أمريكي',
    currencyInSentenceAr: 'بالدولار',
    currencyInSentenceEn: 'in US Dollar',
    rateFromUSD: 1.0,
  },
  SAR: {
    code: 'SAR',
    symbol: 'SAR',
    symbolAr: 'ر.س',
    symbolEn: 'SAR',
    nameEn: 'Saudi Riyal',
    nameAr: 'ريال سعودي',
    currencyInSentenceAr: 'بالريال السعودي',
    currencyInSentenceEn: 'in Saudi Riyal',
    rateFromUSD: 3.75,
  },
  AED: {
    code: 'AED',
    symbol: 'AED',
    symbolAr: 'د.إ',
    symbolEn: 'AED',
    nameEn: 'UAE Dirham',
    nameAr: 'درهم إماراتي',
    currencyInSentenceAr: 'بالدرهم الإماراتي',
    currencyInSentenceEn: 'in UAE Dirham',
    rateFromUSD: 3.67,
  },
  LBP: {
    code: 'LBP',
    symbol: 'LBP',
    symbolAr: 'ل.ل',
    symbolEn: 'LBP',
    nameEn: 'Lebanese Pound',
    nameAr: 'ليرة لبنانية',
    currencyInSentenceAr: 'بالليرة اللبنانية',
    currencyInSentenceEn: 'in Lebanese Pound',
    rateFromUSD: 89500.0, // Real market and bank rate in Lebanon: 89,500 LBP = $1 USD
  },
  EUR: {
    code: 'EUR',
    symbol: '€',
    symbolAr: '€',
    symbolEn: '€',
    nameEn: 'Euro',
    nameAr: 'يورو',
    currencyInSentenceAr: 'باليورو',
    currencyInSentenceEn: 'in Euro',
    rateFromUSD: 0.92,
  },
  GBP: {
    code: 'GBP',
    symbol: '£',
    symbolAr: '£',
    symbolEn: '£',
    nameEn: 'British Pound',
    nameAr: 'جنيه إسترليني',
    currencyInSentenceAr: 'بالجنيه الإسترليني',
    currencyInSentenceEn: 'in British Pound',
    rateFromUSD: 0.79,
  },
  EGP: {
    code: 'EGP',
    symbol: 'EGP',
    symbolAr: 'ج.م',
    symbolEn: 'EGP',
    nameEn: 'Egyptian Pound',
    nameAr: 'جنيه مصري',
    currencyInSentenceAr: 'بالجنيه المصري',
    currencyInSentenceEn: 'in Egyptian Pound',
    rateFromUSD: 48.5,
  },
  TRY: {
    code: 'TRY',
    symbol: '₺',
    symbolAr: '₺',
    symbolEn: '₺',
    nameEn: 'Turkish Lira',
    nameAr: 'ليرة تركية',
    currencyInSentenceAr: 'بالليرة التركية',
    currencyInSentenceEn: 'in Turkish Lira',
    rateFromUSD: 34.2,
  },
  INR: {
    code: 'INR',
    symbol: '₹',
    symbolAr: '₹',
    symbolEn: '₹',
    nameEn: 'Indian Rupee',
    nameAr: 'روبية هندية',
    currencyInSentenceAr: 'بالروبية الهندية',
    currencyInSentenceEn: 'in Indian Rupee',
    rateFromUSD: 83.5,
  },
  CAD: {
    code: 'CAD',
    symbol: 'CA$',
    symbolAr: 'CA$',
    symbolEn: 'CA$',
    nameEn: 'Canadian Dollar',
    nameAr: 'دولار كندي',
    currencyInSentenceAr: 'بالدولار الكندي',
    currencyInSentenceEn: 'in Canadian Dollar',
    rateFromUSD: 1.36,
  },
  AUD: {
    code: 'AUD',
    symbol: 'AU$',
    symbolAr: 'AU$',
    symbolEn: 'AU$',
    nameEn: 'Australian Dollar',
    nameAr: 'دولار أسترالي',
    currencyInSentenceAr: 'بالدولار الأسترالي',
    currencyInSentenceEn: 'in Australian Dollar',
    rateFromUSD: 1.52,
  },
  IQD: {
    code: 'IQD',
    symbol: 'IQD',
    symbolAr: 'د.ع',
    symbolEn: 'IQD',
    nameEn: 'Iraqi Dinar',
    nameAr: 'دينار عراقي',
    currencyInSentenceAr: 'بالدينار العراقي',
    currencyInSentenceEn: 'in Iraqi Dinar',
    rateFromUSD: 1310.0,
  },
  QAR: {
    code: 'QAR',
    symbol: 'QAR',
    symbolAr: 'ر.ق',
    symbolEn: 'QAR',
    nameEn: 'Qatari Riyal',
    nameAr: 'ريال قطري',
    currencyInSentenceAr: 'بالريال القطري',
    currencyInSentenceEn: 'in Qatari Riyal',
    rateFromUSD: 3.64,
  },
  KWD: {
    code: 'KWD',
    symbol: 'KWD',
    symbolAr: 'د.ك',
    symbolEn: 'KWD',
    nameEn: 'Kuwaiti Dinar',
    nameAr: 'دينار كويتي',
    currencyInSentenceAr: 'بالدينار الكويتي',
    currencyInSentenceEn: 'in Kuwaiti Dinar',
    rateFromUSD: 0.307,
  },
  JOD: {
    code: 'JOD',
    symbol: 'JOD',
    symbolAr: 'د.أ',
    symbolEn: 'JOD',
    nameEn: 'Jordanian Dinar',
    nameAr: 'دينار أردني',
    currencyInSentenceAr: 'بالدينار الأردني',
    currencyInSentenceEn: 'in Jordanian Dinar',
    rateFromUSD: 0.709,
  },
  JPY: {
    code: 'JPY',
    symbol: '¥',
    symbolAr: '¥',
    symbolEn: '¥',
    nameEn: 'Japanese Yen',
    nameAr: 'ين ياباني',
    currencyInSentenceAr: 'بالين الياباني',
    currencyInSentenceEn: 'in Japanese Yen',
    rateFromUSD: 150.0,
  },
  IRR: {
    code: 'IRR',
    symbol: 'IRR',
    symbolAr: 'ريال إيراني',
    symbolEn: 'IRR',
    nameEn: 'Iranian Rial',
    nameAr: 'ريال إيراني',
    currencyInSentenceAr: 'بالريال الإيراني',
    currencyInSentenceEn: 'in Iranian Rial',
    rateFromUSD: 42000.0,
  },
};

const LIVE_RATES_KEY = 'fairshare_live_rates';
const RATES_UPDATED_AT_KEY = 'fairshare_rates_last_updated_v1';
const MANUAL_RATES_KEY = 'fairshare_manual_rates_v1';

export const STALE_RATES_WARNING_AR = 'أسعار الصرف غير محدثة بسبب انقطاع الاتصال - يرجى المراجعة يدوياً أو تشغيل الواي فاي أو 4G';
export const STALE_RATES_WARNING_EN = 'Exchange rates are outdated due to connection loss - please review manually or turn on Wi-Fi or 4G';

// In-memory runtime cache of rates & timestamps
let lastRatesUpdatedTimestamp: number | null = (() => {
  try {
    const raw = localStorage.getItem(RATES_UPDATED_AT_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
  } catch {}
  return null;
})();

// Clean up any legacy manual rates key from local storage to ensure strictly real rates are used
try {
  localStorage.removeItem(MANUAL_RATES_KEY);
} catch {}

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

let ratesRevision = 0;
const rateListeners = new Set<() => void>();

export function getExchangeRatesRevision(): number {
  return ratesRevision;
}

export function subscribeExchangeRates(listener: () => void): () => void {
  rateListeners.add(listener);
  return () => {
    rateListeners.delete(listener);
  };
}

function notifyExchangeRateListeners(): void {
  ratesRevision += 1;
  for (const listener of Array.from(rateListeners)) {
    try {
      listener();
    } catch {}
  }
}

/**
 * Sets or mocks the rates updated timestamp (useful for testing and manual sync).
 */
export function setRatesUpdatedTimestamp(ts: number | null): void {
  lastRatesUpdatedTimestamp = ts;
  try {
    if (ts !== null) {
      localStorage.setItem(RATES_UPDATED_AT_KEY, String(ts));
    } else {
      localStorage.removeItem(RATES_UPDATED_AT_KEY);
    }
  } catch {}
}

/**
 * Checks if the exchange rates are stale (e.g. older than maxAgeHours, default 24h).
 */
export function isRateStale(maxAgeHours: number = 24): boolean {
  if (lastRatesUpdatedTimestamp === null) {
    return true;
  }
  const ageMs = Date.now() - lastRatesUpdatedTimestamp;
  return ageMs > maxAgeHours * 60 * 60 * 1000;
}

/**
 * Returns the exact standardized warning message when exchange rates are outdated.
 */
export function getStaleRatesWarning(isArabic: boolean = false): string {
  return isArabic ? STALE_RATES_WARNING_AR : STALE_RATES_WARNING_EN;
}

let inFlightRatesPromise: Promise<{ success: boolean; date?: string; timestamp?: number }> | null = null;

/**
 * Fetch latest free real exchange rates from open web endpoint (no auth/keys required)
 */
export async function syncRealExchangeRates(forceRefresh: boolean = false): Promise<{ success: boolean; date?: string; timestamp?: number }> {
  if (inFlightRatesPromise) {
    return inFlightRatesPromise;
  }
  const promise = (async () => {
  const applyRates = (rawRates: Record<string, any>, updatedAt?: number, dateStr?: string) => {
    const newRates: Record<string, number> = { ...rawRates };
    if (!newRates.LBP || newRates.LBP < 15000) {
      newRates.LBP = 89500;
    }
    newRates.USD = 1.0;
    dynamicRates = newRates;
    const now = updatedAt && Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now();
    lastRatesUpdatedTimestamp = now;
    try {
      localStorage.setItem(LIVE_RATES_KEY, JSON.stringify(newRates));
      localStorage.setItem(RATES_UPDATED_AT_KEY, String(now));
    } catch {}
    notifyExchangeRateListeners();
    return { success: true, date: dateStr, timestamp: now };
  };

  // 1. Prefer authoritative server rates endpoint so client & server always use exact identical FX rates
  try {
    const isHttpOrigin =
      typeof window !== 'undefined' &&
      typeof window.location?.protocol === 'string' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:');
    if (isHttpOrigin) {
      const serverRes = await fetch(`/api/rates/status${forceRefresh ? '?refresh=true' : ''}`);
      if (serverRes.ok) {
        const serverData = await serverRes.json().catch(() => null);
        if (serverData?.success && serverData?.rates && typeof serverData.rates === 'object' && !serverData.isStale) {
          return applyRates(serverData.rates, Number(serverData.lastUpdated));
        }
      }
    }
  } catch {
    // Fall back to direct upstream rate lookup
  }

  // 2. Fallback to open.er-api.com when running standalone/offline from FairShare backend
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!res.ok) throw new Error('Failed to fetch open rates');
    const data = await res.json();
    if (data && data.rates) {
      return applyRates(data.rates, Date.now(), data.time_last_update_utc);
    }
  } catch {
    // Network error - use robust defaults
  }
  return { success: false };
  })();
  inFlightRatesPromise = promise;
  try {
    return await promise;
  } finally {
    if (inFlightRatesPromise === promise) {
      inFlightRatesPromise = null;
    }
  }
}

/**
 * Get current rate for a currency (from USD)
 */
export function getExchangeRateFromUSD(code: CurrencyCode | string): number {
  if (code === 'USD') return 1.0;
  if (dynamicRates[code] && dynamicRates[code] > 0) {
    if (code === 'LBP' && dynamicRates[code] < 15000) {
      return 89500;
    }
    return dynamicRates[code];
  }
  return CURRENCY_CONFIG[code as CurrencyCode]?.rateFromUSD || 1.0;
}

/**
 * Converts an amount from base currency (USD) to target currency.
 */
export function convertFromBase(amountInUSD: number, targetCurrency: CurrencyCode | string): number {
  const rate = getExchangeRateFromUSD(targetCurrency);
  return roundCurrencyAmount(amountInUSD * rate, targetCurrency);
}

/**
 * Converts an amount from source currency into base currency (USD).
 */
export function convertToBase(amountInSource: number, sourceCurrency: CurrencyCode): number {
  const rate = getExchangeRateFromUSD(sourceCurrency);
  if (rate <= 0) return amountInSource;
  const rawUsd = amountInSource / rate;
  if (!Number.isFinite(rawUsd) || rawUsd === 0) return 0;
  return Math.round(rawUsd * 1e6) / 1e6;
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
  const rateFrom = getExchangeRateFromUSD(fromCurrency);
  const rateTo = getExchangeRateFromUSD(toCurrency);
  if (rateFrom <= 0 || rateTo <= 0) return amount;
  const inTarget = (amount / rateFrom) * rateTo;
  if (isZeroDecimalCurrency(toCurrency)) {
    return Math.round(inTarget);
  }
  return Math.round(inTarget * 100) / 100;
}

export type FixedRateTxContext = {
  settlementRateType?: 'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE' | string;
  originalCurrency?: CurrencyCode | string;
  fixedRateFromUSD?: number;
  fixedRatesFromUSD?: Record<string, number>;
} | null | undefined;

export function stampFixedCreationRates(
  curr: CurrencyCode | string = 'USD'
): { fixedRateFromUSD: number; fixedRatesFromUSD: Record<string, number> } {
  const fixedRatesFromUSD: Record<string, number> = { USD: 1.0 };
  for (const code of Object.keys(CURRENCY_CONFIG) as CurrencyCode[]) {
    const rate = getExchangeRateFromUSD(code);
    if (Number.isFinite(rate) && rate > 0) {
      fixedRatesFromUSD[code] = code === 'USD' ? 1.0 : rate;
    }
  }
  const cleanCurr = String(curr || 'USD').trim().toUpperCase();
  const fixedRateFromUSD =
    fixedRatesFromUSD[cleanCurr] && fixedRatesFromUSD[cleanCurr] > 0
      ? fixedRatesFromUSD[cleanCurr]
      : getExchangeRateFromUSD(cleanCurr);
  return { fixedRateFromUSD, fixedRatesFromUSD };
}

export function getTxEffectiveRateFromUSD(
  tx: FixedRateTxContext,
  code: CurrencyCode | string
): number {
  const cleanCode = String(code || 'USD').trim().toUpperCase();
  if (cleanCode === 'USD') return 1.0;
  if (tx?.settlementRateType === 'FIXED_AT_CREATION') {
    const snap = tx.fixedRatesFromUSD;
    if (snap && typeof snap === 'object') {
      const snapVal = Number(snap[cleanCode]);
      if (Number.isFinite(snapVal) && snapVal > 0) {
        return snapVal;
      }
    }
    const txOrigCurr = String(tx.originalCurrency || 'USD').trim().toUpperCase();
    if (
      cleanCode === txOrigCurr &&
      typeof tx.fixedRateFromUSD === 'number' &&
      Number.isFinite(tx.fixedRateFromUSD) &&
      tx.fixedRateFromUSD > 0
    ) {
      return tx.fixedRateFromUSD;
    }
  }
  return getExchangeRateFromUSD(cleanCode);
}

export function hasFixedRateSnapshotForCurrencies(
  tx: FixedRateTxContext,
  ...currencies: Array<CurrencyCode | string | undefined>
): boolean {
  if (!tx || tx.settlementRateType !== 'FIXED_AT_CREATION') return false;
  const txOrigCurr = String(tx.originalCurrency || 'USD').trim().toUpperCase();
  for (const c of currencies) {
    const clean = String(c || 'USD').trim().toUpperCase();
    if (clean === 'USD') continue;
    const snapVal = tx.fixedRatesFromUSD ? Number(tx.fixedRatesFromUSD[clean]) : 0;
    const singleOk =
      clean === txOrigCurr &&
      typeof tx.fixedRateFromUSD === 'number' &&
      Number.isFinite(tx.fixedRateFromUSD) &&
      tx.fixedRateFromUSD > 0;
    if (!(Number.isFinite(snapVal) && snapVal > 0) && !singleOk) {
      return false;
    }
  }
  return true;
}

export function convertForTransaction(
  tx: FixedRateTxContext,
  amount: number,
  fromCurrency: CurrencyCode | string = 'USD',
  toCurrency: CurrencyCode | string = 'USD'
): number {
  const from = String(fromCurrency || 'USD').trim().toUpperCase() as CurrencyCode;
  const to = String(toCurrency || 'USD').trim().toUpperCase() as CurrencyCode;
  if (!amount || from === to) return amount || 0;
  if (!tx || tx.settlementRateType !== 'FIXED_AT_CREATION') {
    if (to === 'USD') return convertToBase(amount, from);
    if (from === 'USD') return convertFromBase(amount, to);
    return convertBetweenCurrencies(amount, from, to);
  }
  const rateFrom = getTxEffectiveRateFromUSD(tx, from);
  const rateTo = getTxEffectiveRateFromUSD(tx, to);
  if (rateFrom <= 0 || rateTo <= 0) return amount;
  if (to === 'USD') {
    const rawUsd = amount / rateFrom;
    if (!Number.isFinite(rawUsd) || rawUsd === 0) return 0;
    return Math.round(rawUsd * 1e6) / 1e6;
  }
  const inTarget = (amount / rateFrom) * rateTo;
  if (!Number.isFinite(inTarget)) return 0;
  if (isZeroDecimalCurrency(to)) {
    return Math.round(inTarget);
  }
  return Math.round(inTarget * 100) / 100;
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
  const symbol = isArabic ? meta.symbolAr : meta.symbolEn;
  const converted = convertFromBase(amountInUSD, currencyCode);

  const hasDecimals = !isZeroDecimalCurrency(currencyCode) && converted % 1 !== 0;
  const isNegative = converted < -0.00001;
  const formattedNumber = Math.abs(converted).toLocaleString(isArabic ? 'ar-SA' : 'en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });

  const sign = isNegative ? '-' : '';
  if (isArabic) {
    return isNegative ? `\u200E-${formattedNumber} ${symbol}` : `${formattedNumber} ${symbol}`;
  } else {
    const isPrefix = ['$', '€', '£', '₹', 'CA$', 'AU$', '₺'].includes(symbol);
    return isPrefix ? `${sign}${symbol}${formattedNumber}` : `${sign}${formattedNumber} ${symbol}`;
  }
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
  const symbol = isArabic ? meta.symbolAr : meta.symbolEn;
  const hasDecimals = !isZeroDecimalCurrency(currencyCode) && amount % 1 !== 0;
  const isNegative = amount < -0.00001;
  const formattedNumber = Math.abs(amount).toLocaleString(isArabic ? 'ar-SA' : 'en-US', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  });

  const sign = isNegative ? '-' : '';
  if (isArabic) {
    return isNegative ? `\u200E-${formattedNumber} ${symbol}` : `${formattedNumber} ${symbol}`;
  } else {
    const isPrefix = ['$', '€', '£', '₹', 'CA$', 'AU$', '₺'].includes(symbol);
    return isPrefix ? `${sign}${symbol}${formattedNumber}` : `${sign}${formattedNumber} ${symbol}`;
  }
}

/**
 * Returns natural payment phrase like "دفعت بالدولار" or "Paid in US Dollar"
 * Also supports direct Income & Expenses flows!
 */
export function getPaymentMethodPhrase(
  flowOrIsCredit: boolean | 'THEY_GAVE_YOU' | 'YOU_PAID_THEM' | 'INCOME' | 'EXPENSE',
  currencyCode: CurrencyCode = 'USD',
  isArabic: boolean = false
): string {
  const meta = CURRENCY_CONFIG[currencyCode] || CURRENCY_CONFIG.USD;
  const currencyStr = isArabic ? meta.currencyInSentenceAr : meta.currencyInSentenceEn;

  if (typeof flowOrIsCredit === 'string') {
    if (flowOrIsCredit === 'INCOME') {
      return isArabic ? `عوائد نقدية ${currencyStr}` : `Cash Income ${currencyStr}`;
    }
    if (flowOrIsCredit === 'EXPENSE') {
      return isArabic ? `مصاريف ونفقات ${currencyStr}` : `Expenses & Spending ${currencyStr}`;
    }
    const isCred = flowOrIsCredit === 'THEY_GAVE_YOU';
    if (isArabic) {
      return `${isCred ? 'استلمت' : 'دفعت'} ${currencyStr}`;
    } else {
      return `${isCred ? 'Received' : 'Paid'} ${currencyStr}`;
    }
  }

  const isCredit = !!flowOrIsCredit;
  if (isArabic) {
    const action = isCredit ? 'استلمت' : 'دفعت';
    return `${action} ${currencyStr}`;
  } else {
    const action = isCredit ? 'Received' : 'Paid';
    return `${action} ${currencyStr}`;
  }
}

/**
 * Returns formatted transaction type with term status:
 * - دين لك (بأجل / من دون أجل)
 * - دين عليك (بأجل / من دون أجل)
 * - مصاريف (بأجل / من دون أجل)
 * - عوائد (بأجل / من دون أجل)
 */
export function getTransactionTermBadge(
  tx: {
    flowType?: string;
    requestCashflowKind?: string;
    isDirectCashflow?: boolean;
    isDirectDebt?: boolean;
    isRequestCashflow?: boolean;
    targetUsername?: string;
    contactName?: string;
    signedAmount?: number;
    dueDate?: string | null;
    type?: string;
  },
  isArabic: boolean = true
): string {
  const isDirectCashflow = Boolean(tx.isDirectCashflow);
  const isDirectDebt = Boolean(tx.isDirectDebt);
  const isRequestCashflow = Boolean(tx.isRequestCashflow);
  const hasTargetUser = Boolean(tx.targetUsername && tx.targetUsername.trim().length > 0);
  const isFriend = !isDirectCashflow && !isDirectDebt && (hasTargetUser || isRequestCashflow || (tx.contactName && tx.contactName.startsWith('@')));

  const isNonDebtSignedCf =
    (isDirectCashflow || isRequestCashflow) &&
    tx.flowType !== 'YOU_PAID_THEM' &&
    tx.flowType !== 'THEY_GAVE_YOU';
  const isExpense =
    tx.flowType === 'EXPENSE' ||
    tx.requestCashflowKind === 'EXPENSE' ||
    (isNonDebtSignedCf && (tx.signedAmount ?? 0) < 0);
  const isIncome =
    tx.flowType === 'INCOME' ||
    tx.requestCashflowKind === 'INCOME' ||
    (isNonDebtSignedCf && (tx.signedAmount ?? 0) > 0);
  const isLent = !isExpense && !isIncome && (tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0);
  const hasTerm = typeof tx.dueDate === 'string' && tx.dueDate.trim().length > 0;

  if (isExpense) {
    if (isArabic) {
      if (isFriend) {
        return hasTerm ? 'طلب سداد المصروف بأجل ⏳' : 'طلب سداد المصروف من دون أجل';
      }
      return hasTerm ? 'مصاريف بأجل ⏳' : 'مصاريف من دون أجل';
    }
    return hasTerm
      ? (isFriend ? 'Expense Payment Request (Dated) ⏳' : 'Expenses (Dated) ⏳')
      : (isFriend ? 'Expense Payment Request (Undated)' : 'Expenses (Undated)');
  }

  if (isIncome) {
    if (isArabic) {
      if (isFriend) {
        return hasTerm ? 'طلب استلام عائد بأجل ⏳' : 'طلب استلام عائد من دون أجل';
      }
      return hasTerm ? 'عوائد بأجل ⏳' : 'عوائد من دون أجل';
    }
    return hasTerm
      ? (isFriend ? 'Income Receipt Request (Dated) ⏳' : 'Income (Dated) ⏳')
      : (isFriend ? 'Income Receipt Request (Undated)' : 'Income (Undated)');
  }

  if (isLent) {
    if (isArabic) {
      if (isFriend) {
        return hasTerm ? 'طلب دين لك بأجل ⏳' : 'طلب دين لك من دون أجل';
      }
      return hasTerm ? 'دين لك بأجل ⏳' : 'دين لك من دون أجل';
    }
    return hasTerm
      ? (isFriend ? 'Debt Request Owed to You (Dated) ⏳' : 'Debt Owed to You (Dated) ⏳')
      : (isFriend ? 'Debt Request Owed to You (Undated)' : 'Debt Owed to You (Undated)');
  }

  if (isArabic) {
    if (isFriend) {
      return hasTerm ? 'طلب دين عليك بأجل ⏳' : 'طلب دين عليك من دون أجل';
    }
    return hasTerm ? 'دين عليك بأجل ⏳' : 'دين عليك من دون أجل';
  }
  return hasTerm
    ? (isFriend ? 'Debt Request You Owe (Dated) ⏳' : 'Debt You Owe (Dated) ⏳')
    : (isFriend ? 'Debt Request You Owe (Undated)' : 'Debt You Owe (Undated)');
}


/**
 * Calculates a transaction's value in a given target currency.
 * CRITICAL IMMUTABILITY RULE:
 * If targetCurrency matches tx.originalCurrency, returns the exact originalAmount!
 * Zero floating-point drift, zero exchange rate fluctuations, 100% stable forever.
 */
export function getTransactionAmountInCurrency(
  tx: {
    originalAmount?: number;
    originalCurrency?: CurrencyCode;
    signedAmount: number;
    settlementRateType?: FixedRateTxContext extends infer _ ? ('FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE' | 'AT_SETTLEMENT_RATE' | string) : string;
    fixedRateFromUSD?: number;
    fixedRatesFromUSD?: Record<string, number>;
  },
  targetCurrency: CurrencyCode
): number {
  const origAmount = tx.originalAmount ?? Math.abs(tx.signedAmount);
  const origCurr = tx.originalCurrency ?? 'USD';

  // 1. EXACT MATCH: The original amount in its original currency is immutable!
  if (origCurr === targetCurrency) {
    return origAmount;
  }

  // 2. CONVERSION: Calculate what it equals in targetCurrency (respecting locked creation-time rates if FIXED_AT_CREATION)
  return convertForTransaction(tx, origAmount, origCurr, targetCurrency);
}

/**
 * Formats a transaction in a given currency respecting immutability
 */
export function formatTransactionInCurrency(
  tx: {
    originalAmount?: number;
    originalCurrency?: CurrencyCode;
    signedAmount: number;
    settlementRateType?: string;
    fixedRateFromUSD?: number;
    fixedRatesFromUSD?: Record<string, number>;
  },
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

/**
 * Universal Minimum Transaction / Settlement Amount.
 * Enforced across debts, regular transactions, repayments, and negotiations:
 * Minimum amount is 0.05 in ANY currency.
 */
export const MIN_TRANSACTION_AMOUNT = 0.05;

export function isAmountBelowMinimum(amount: number | string | undefined | null): boolean {
  if (amount === undefined || amount === null || amount === '') return true;
  const num = typeof amount === 'number' ? amount : parseFloat(String(amount));
  return isNaN(num) || !isFinite(num) || num < MIN_TRANSACTION_AMOUNT;
}

export function isZeroDecimalCurrency(currency?: string | null): boolean {
  return ['LBP', 'IQD', 'JPY', 'IRR'].includes(String(currency || '').toUpperCase());
}

export function roundCurrencyAmount(amount: number, currency?: string | null): number {
  if (!isFinite(amount) || isNaN(amount)) return 0;
  return isZeroDecimalCurrency(currency)
    ? Math.round(amount)
    : Math.round(amount * 100) / 100;
}
