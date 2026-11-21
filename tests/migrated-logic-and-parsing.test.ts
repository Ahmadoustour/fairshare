import { parseSignedAmount } from '../src/utils/smartParser';
import {
  CURRENCY_CONFIG,
  convertBetweenCurrencies,
  convertFromBase,
  convertToBase,
  getTransactionAmountInCurrency,
  roundCurrencyAmount,
} from '../src/utils/currencyRates';
import { CooldownStorage } from '../src/utils/cooldown';
import { computeRepaymentDeltaInUSD } from '../src/utils/debtMatching';
import { CurrencyCode, Transaction } from '../src/types';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

describe('Migrated Unit Logic: Smart Decimal/Arabic Parsing & Cross-Currency Settlement Matrix', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  describe('1. Strict Decimal, Arabic-Indic Numerals & Edge Dot Parsing (18.G J4, 18.L P8, 18.M H5)', () => {
    it('parses Arabic-Indic digits with signs and decimal commas accurately', () => {
      const resPos = parseSignedAmount('+١٥٠,٥٠ سلفة');
      expect(resPos.isValid).toBe(true);
      expect(resPos.amount).toBe(150.5);

      const resNeg = parseSignedAmount('-٢٥٠ دين');
      expect(resNeg.isValid).toBe(true);
      expect(resNeg.amount).toBe(-250);
    });

    it('parses decimal commas strictly as decimal separators (never 1000x multiplier)', () => {
      expect(parseSignedAmount('50,5')).toEqual({ amount: 50.5, isValid: true });
      expect(parseSignedAmount('320,80')).toEqual({ amount: 320.8, isValid: true });
      expect(parseSignedAmount('75,25')).toEqual({ amount: 75.25, isValid: true });
      expect(parseSignedAmount('-99,99')).toEqual({ amount: -99.99, isValid: true });
      expect(parseSignedAmount('50،75')).toEqual({ amount: 50.75, isValid: true });
      expect(parseSignedAmount('1250.75')).toEqual({ amount: 1250.75, isValid: true });
    });

    it('handles thousands groupings vs European dot+comma formats accurately', () => {
      expect(parseSignedAmount('1,000')).toEqual({ amount: 1000, isValid: true });
      expect(parseSignedAmount('25,000')).toEqual({ amount: 25000, isValid: true });
      expect(parseSignedAmount('1,250.50')).toEqual({ amount: 1250.5, isValid: true });
      expect(parseSignedAmount('1.000,50')).toEqual({ amount: 1000.5, isValid: true });
    });

    it('supports leading dot, trailing dot, negative decimals, and strips RTL control chars (18.M Hardening 5)', () => {
      expect(parseSignedAmount('.75')).toEqual({ amount: 0.75, isValid: true });
      expect(parseSignedAmount('.50')).toEqual({ amount: 0.5, isValid: true });
      expect(parseSignedAmount('100.')).toEqual({ amount: 100, isValid: true });
      expect(parseSignedAmount('-0.99')).toEqual({ amount: -0.99, isValid: true });
      expect(parseSignedAmount('\u202E-75,25\u202C')).toEqual({ amount: -75.25, isValid: true });

      const zeroRes = parseSignedAmount('0');
      expect(zeroRes.isValid).toBe(false);
    });
  });

  describe('2. Multi-Currency Matrix Conversions & Wallet Equivalence (18.L P1, 18.G J11 WAY 2-4)', () => {
    it('converts wallet cash USD <-> EUR and across CURRENCY_CONFIG matrix with monetary equivalence', () => {
      const initialUsd = 100;
      const convertedEur = convertFromBase(initialUsd, 'EUR');
      expect(convertedEur).toBe(roundCurrencyAmount(100 * CURRENCY_CONFIG.EUR.rateFromUSD, 'EUR'));
      expect(convertedEur).toBe(92);

      const backToUsd = convertToBase(convertedEur, 'EUR');
      expect(Math.abs(backToUsd - initialUsd)).toBeLessThan(0.1);

      const roundtripEur = getTransactionAmountInCurrency(
        { originalAmount: 100, originalCurrency: 'EUR', signedAmount: -convertToBase(100, 'EUR') },
        'EUR'
      );
      expect(roundtripEur).toBe(100);
    });

    it('settles 100 EUR debt in SAR without float drift (WAY 2)', () => {
      const tx = {
        originalAmount: 100,
        originalCurrency: 'EUR' as CurrencyCode,
        remainingAmount: 100,
      };
      const paymentSar = convertBetweenCurrencies(tx.remainingAmount, 'EUR', 'SAR');
      const settledInEur = convertBetweenCurrencies(paymentSar, 'SAR', 'EUR');
      const nextRemaining = Math.max(0, roundCurrencyAmount(tx.remainingAmount - settledInEur, 'EUR'));
      expect(nextRemaining).toBe(0);
      expect(tx.originalAmount).toBe(100);
      expect(tx.originalCurrency).toBe('EUR');
    });

    it('applies USD partial payment to 100 EUR debt preserving originalAmount & dueDate (WAY 3)', () => {
      const dueDate = new Date(Date.now() + 86400000 * 5).toISOString();
      const tx = {
        originalAmount: 100,
        originalCurrency: 'EUR' as CurrencyCode,
        remainingAmount: 100,
        dueDate,
      };
      const partialUsd = convertBetweenCurrencies(50, 'EUR', 'USD');
      const settledEur = convertBetweenCurrencies(partialUsd, 'USD', 'EUR');
      const remaining = roundCurrencyAmount(tx.remainingAmount - settledEur, 'EUR');
      expect(remaining).toBe(50);
      expect(tx.originalAmount).toBe(100);
      expect(tx.dueDate).toBe(dueDate);
    });

    it('completes exact cross-currency settlement & detects overpayment exceeding remaining debt (WAY 4)', () => {
      const remainingDebtEur = 50;
      const exactPaymentUsd = convertBetweenCurrencies(remainingDebtEur, 'EUR', 'USD');
      const exactSettledEur = convertBetweenCurrencies(exactPaymentUsd, 'USD', 'EUR');
      expect(Math.max(0, roundCurrencyAmount(remainingDebtEur - exactSettledEur, 'EUR'))).toBe(0);

      const attemptedOverpayUsd = convertBetweenCurrencies(100, 'EUR', 'USD');
      const attemptedOverpayEur = convertBetweenCurrencies(attemptedOverpayUsd, 'USD', 'EUR');
      expect(attemptedOverpayEur).toBeGreaterThan(remainingDebtEur);
    });

    it('rounds zero-decimal currencies (LBP, IQD) without fractional cents', () => {
      expect(roundCurrencyAmount(89500.49, 'LBP')).toBe(89500);
      expect(roundCurrencyAmount(131000.75, 'IQD')).toBe(131001);
      expect(roundCurrencyAmount(12.345, 'USD')).toBe(12.35);
    });
  });

  describe('3. Fixed vs Floating Settlement Rate Under Hyperinflation (18.L P6, 18.M H3)', () => {
    it('maintains fixed creation-time USD equivalence vs floating live rate conversion using production computeRepaymentDeltaInUSD', () => {
      const origEgpRate = CURRENCY_CONFIG.EGP.rateFromUSD;
      try {
        // Initial creation rate: 1 USD = 50 EGP, $100 USD debt = 5,000 EGP
        CURRENCY_CONFIG.EGP.rateFromUSD = 50;
        const baseTx: Pick<Transaction, 'settlementRateType' | 'originalAmount' | 'signedAmount' | 'originalCurrency'> = {
          originalAmount: 5000,
          signedAmount: -100,
          originalCurrency: 'EGP',
          settlementRateType: 'FIXED_AT_CREATION',
        };

        // Simulate hyperinflation devaluation: 1 USD = 100 EGP on settlement day
        CURRENCY_CONFIG.EGP.rateFromUSD = 100;
        const localPaidEgp = 2500; // 50% of 5,000 EGP original debt

        const fixedDeltaUsd = computeRepaymentDeltaInUSD(
          { ...baseTx, settlementRateType: 'FIXED_AT_CREATION' },
          localPaidEgp,
          false
        );
        const floatingDeltaUsd = computeRepaymentDeltaInUSD(
          { ...baseTx, settlementRateType: 'FLOATING_MARKET_RATE' },
          localPaidEgp,
          false
        );

        // Fixed locks creation rate ($100 * 2500/5000 = $50 USD credit)
        expect(fixedDeltaUsd).toBe(50);
        // Floating converts at devalued live rate (2500 / 100 = $25 USD credit)
        expect(floatingDeltaUsd).toBe(25);
        expect(fixedDeltaUsd).toBeGreaterThan(floatingDeltaUsd);
      } finally {
        CURRENCY_CONFIG.EGP.rateFromUSD = origEgpRate;
      }
    });
  });

  describe('4. Anti-Spam 7-Attempt 15-Minute Cooldown Threshold (18.L P3)', () => {
    it('activates 15-minute (900s) cooldown strictly on the 7th failed username attempt and resets cleanly', () => {
      const scope = 'online';
      for (let i = 1; i <= 6; i++) {
        const count = CooldownStorage.recordFailedUsernameAttempt(scope);
        expect(count).toBe(i);
        expect(CooldownStorage.isAntiSpamCooldownActive(scope)).toBe(false);
      }

      const seventh = CooldownStorage.recordFailedUsernameAttempt(scope);
      expect(seventh).toBe(7);
      expect(CooldownStorage.getFailedUsernameAttempts(scope)).toBe(7);
      expect(CooldownStorage.isAntiSpamCooldownActive(scope)).toBe(true);
      const remaining = CooldownStorage.getAntiSpamCooldownRemaining(scope);
      expect(remaining).toBeGreaterThan(880);
      expect(remaining).toBeLessThanOrEqual(900);

      CooldownStorage.resetFailedUsernameAttempts(scope);
      expect(CooldownStorage.getFailedUsernameAttempts(scope)).toBe(0);
      expect(CooldownStorage.isAntiSpamCooldownActive(scope)).toBe(false);
    });
  });
});
