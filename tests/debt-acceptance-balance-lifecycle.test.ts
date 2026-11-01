import {
  isTransactionForContact,
  getNormalizedSignedAmount,
  calculateContactDebtMetrics,
} from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

describe('Online Debt Acceptance, Transaction Stability & Counterparty Balance Display', () => {
  const userA_username = 'alice';
  const userB_username = 'bob';

  const txFromAlice: Transaction = {
    id: 'tx-1730000000-abcd',
    senderUsername: 'alice',
    targetUsername: 'bob',
    contactName: '@bob',
    originalAmount: 150,
    signedAmount: -150, // Alice lent 150 (people owe Alice, so negative in FairShare)
    originalCurrency: 'USD',
    mode: 'ONLINE',
    status: 'CONFIRMED',
    category: 'General',
    isDirectCashflow: false,
    flowType: 'THEY_GAVE_YOU',
    date: new Date().toISOString(),
  };

  const mirroredTxForBob: Transaction = {
    id: 'tx_mirror_1730000001_efgh',
    originalTxId: 'tx-1730000000-abcd',
    senderUsername: 'alice',
    targetUsername: 'bob',
    contactName: '@alice',
    originalAmount: 150,
    signedAmount: 150, // Bob owes 150 (Bob owes money, so positive in FairShare)
    originalCurrency: 'USD',
    mode: 'ONLINE',
    status: 'CONFIRMED',
    category: 'General',
    isDirectCashflow: false,
    flowType: 'YOU_PAID_THEM',
    date: new Date().toISOString(),
  };

  describe('Issue 1: Transaction Stability (No flickering, ID hopping, or sign flipping)', () => {
    test('Alice (sender) preserves authentic ID and sign even when encountering mirrored transaction', () => {
      // Alice perspective on original transaction
      const aliceNormalizedOriginal = getNormalizedSignedAmount(txFromAlice, userA_username);
      expect(aliceNormalizedOriginal).toBe(-150);

      // Alice perspective on mirrored copy if synced
      const aliceNormalizedMirror = getNormalizedSignedAmount(mirroredTxForBob, userA_username);
      expect(aliceNormalizedMirror).toBe(-150); // Inverted back to Alice's true perspective!
    });

    test('Bob (recipient) preserves recipient perspective on both copies', () => {
      // Bob perspective on mirrored copy
      const bobNormalizedMirror = getNormalizedSignedAmount(mirroredTxForBob, userB_username);
      expect(bobNormalizedMirror).toBe(150);

      // Bob perspective on original copy (if received via pending incoming)
      const bobNormalizedOriginal = getNormalizedSignedAmount(txFromAlice, userB_username);
      expect(bobNormalizedOriginal).toBe(150); // Inverted from Alice's sign for Bob!
    });
  });

  describe('Issue 2: Counterparty Balance Display in "أموال لك / عليك عند الناس"', () => {
    test('Bob correctly associates confirmed transaction with Alice contact regardless of format', () => {
      const contactAliceWithAt: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const contactAliceWithoutAt: Contact = {
        id: 'cnt-alice-2',
        name: 'alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      // Both should match mirrored transaction
      expect(isTransactionForContact(mirroredTxForBob, contactAliceWithAt, userB_username)).toBe(true);
      expect(isTransactionForContact(mirroredTxForBob, contactAliceWithoutAt, userB_username)).toBe(true);

      // Both should match original transaction
      expect(isTransactionForContact(txFromAlice, contactAliceWithAt, userB_username)).toBe(true);
      expect(isTransactionForContact(txFromAlice, contactAliceWithoutAt, userB_username)).toBe(true);
    });

    test('Bob calculates exact net balance of 150 USD owed to Alice', () => {
      const contactAlice: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactAlice, [mirroredTxForBob], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
      expect(metrics.totalPaidUSD).toBe(0);
    });

    test('Bob calculates exact net balance of 150 USD even if only original txFromAlice is present in ledger', () => {
      const contactAlice: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactAlice, [txFromAlice], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
    });

    test('Bob calculates exact net balance of 150 USD even if contact has generic name "حسابي" but has peer id/username', () => {
      const contactWithGenericName: Contact = {
        id: 'c-online-alice',
        name: 'حسابي',
        username: 'alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      expect(isTransactionForContact(mirroredTxForBob, contactWithGenericName, userB_username)).toBe(true);

      const metrics = calculateContactDebtMetrics(contactWithGenericName, [mirroredTxForBob], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
      expect(metrics.totalPaidUSD).toBe(0);
    });

    test('Alice (sender) calculates exact net balance of -150 USD (people owe her)', () => {
      const contactBob: Contact = {
        id: 'c-online-bob',
        name: '@bob',
        username: 'bob',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactBob, [txFromAlice], userA_username);
      expect(metrics.netBalanceUSD).toBe(-150);
      expect(metrics.totalPaidUSD).toBe(150);
    });
  });
});
