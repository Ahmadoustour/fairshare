import {
  BloomFilter,
  CountingBloomFilter,
  RotatingBloomFilter,
  TRUSTED_EMAIL_DOMAINS,
  bloomFilters,
  resetAllBloomFilters,
  normalizeFilterUsername,
  normalizeFilterId,
  normalizeFilterPassword,
} from '../api/bloomFilters';
import { isDisposableEmail, validatePasswordStrength } from '../api/index';
import { isDisposableEmailClient, TRUSTED_EMAIL_DOMAINS_CLIENT } from '../src/utils/authValidation';

describe('BloomFilter', () => {
  test('guarantees zero false negatives and low false positive rate', () => {
    const expected = 2000;
    const bf = new BloomFilter(expected, 0.01);
    for (let i = 0; i < expected; i++) {
      bf.add(`user_${i}`);
    }
    // Zero false negatives
    for (let i = 0; i < expected; i++) {
      expect(bf.has(`user_${i}`)).toBe(true);
    }
    // Empirical FPR should stay well below a generous 3% ceiling for 1% target
    let falsePositives = 0;
    const probes = 3000;
    for (let i = 0; i < probes; i++) {
      if (bf.has(`absent_${i}`)) falsePositives++;
    }
    expect(falsePositives / probes).toBeLessThan(0.03);
  });

  test('serializes and deserializes cleanly', () => {
    const bf = new BloomFilter(500, 0.005);
    bf.add('usr-alpha');
    bf.add('usr-beta');
    const serialized = bf.serialize();
    const restored = BloomFilter.deserialize(serialized);
    expect(restored.has('usr-alpha')).toBe(true);
    expect(restored.has('usr-beta')).toBe(true);
    expect(restored.size).toBe(2);
    expect(restored.has('usr-never-added-xyz')).toBe(false);
  });

  test('clear resets membership and hydrated flag', () => {
    const bf = new BloomFilter(200, 0.01);
    bf.add('key-1');
    bf.setHydrated(true);
    expect(bf.isHydrated()).toBe(true);
    bf.clear();
    expect(bf.has('key-1')).toBe(false);
    expect(bf.isHydrated()).toBe(false);
    expect(bf.size).toBe(0);
  });
});

describe('CountingBloomFilter', () => {
  test('supports adding and removing usernames/emails cleanly for immediate reuse', () => {
    const cbf = new CountingBloomFilter(1000, 0.005);
    const uname = normalizeFilterUsername('@AhmadTest');
    const email = 'ahmad.test@example.com';

    cbf.add(uname);
    cbf.add(email);
    expect(cbf.has(uname)).toBe(true);
    expect(cbf.has(email)).toBe(true);

    // Simulate account deletion
    cbf.remove(uname);
    cbf.remove(email);
    expect(cbf.has(uname)).toBe(false);
    expect(cbf.has(email)).toBe(false);

    // Removing a non-existent key must not corrupt unrelated keys
    cbf.add('keep-me');
    cbf.remove('never-existed-12345');
    expect(cbf.has('keep-me')).toBe(true);
  });

  test('saturates counters at 255 without wrapping to zero', () => {
    const cbf = new CountingBloomFilter(128, 0.01);
    for (let i = 0; i < 300; i++) {
      cbf.add('hot-key');
    }
    expect(cbf.has('hot-key')).toBe(true);
    // Even after remove attempts on saturated buckets, it must never wrap around to false
    cbf.remove('hot-key');
    expect(cbf.has('hot-key')).toBe(true);
  });
});

describe('RotatingBloomFilter', () => {
  test('retains items across one rotation and expires them after two windows', () => {
    const windowMs = 60_000;
    const t0 = 1_700_000_000_000;
    const rbf = new RotatingBloomFilter(500, 0.005, windowMs, t0);

    rbf.add('tok-1', t0);
    expect(rbf.has('tok-1', t0 + 10_000)).toBe(true);

    // After 1 window: moved to previous generation, still visible
    expect(rbf.has('tok-1', t0 + windowMs + 5_000)).toBe(true);
    rbf.add('tok-2', t0 + windowMs + 5_000);
    expect(rbf.has('tok-2', t0 + windowMs + 6_000)).toBe(true);

    // After 2 windows from t0: tok-1 is rotated out, tok-2 moves to previous and stays visible
    expect(rbf.has('tok-1', t0 + windowMs * 2 + 10_000)).toBe(false);
    expect(rbf.has('tok-2', t0 + windowMs * 2 + 10_000)).toBe(true);

    // After 3 windows from t0: both rotated out
    expect(rbf.has('tok-2', t0 + windowMs * 3 + 20_000)).toBe(false);
  });
});

describe('FairShare Bloom filter integration', () => {
  beforeEach(() => {
    resetAllBloomFilters();
  });

  test('normalizes inputs consistently', () => {
    expect(normalizeFilterUsername('  @User_Name  ')).toBe('user_name');
    expect(normalizeFilterId('  USR-ABC  ')).toBe('usr-abc');
    expect(normalizeFilterPassword('  PaSs\uFF11\uFF12 ')).toBe('pass12');
  });

  test('trusted email domains are whitelisted on both server and client', () => {
    for (const domain of TRUSTED_EMAIL_DOMAINS) {
      expect(isDisposableEmail(`user@${domain}`)).toBe(false);
    }
    for (const domain of TRUSTED_EMAIL_DOMAINS_CLIENT) {
      expect(isDisposableEmailClient(`user@${domain}`)).toBe(false);
    }
    expect(isDisposableEmail('spam@mailinator.com')).toBe(true);
    expect(isDisposableEmail('spam@yopmail.com')).toBe(true);
    expect(isDisposableEmailClient('spam@tempmail.com')).toBe(true);
  });

  test('password strength checks common passwords Bloom filter without blocking strong passwords', () => {
    expect(validatePasswordStrength('qwerty123').valid).toBe(false);
    expect(validatePasswordStrength('password123').valid).toBe(false);
    expect(validatePasswordStrength('Str0ng!Password123').valid).toBe(true);
  });

  test('resetAllBloomFilters clears mutable/rotating filters but preserves static filters', () => {
    bloomFilters.revokedUsers.add('usr-revoked-1');
    bloomFilters.registeredUsers.add('alice');
    bloomFilters.retiredEmails.add('old@example.com');
    bloomFilters.userLedgerKeys.add('usr-ledger-1');
    bloomFilters.expiredPrepaidRefunds.add('tx-refund-1');
    bloomFilters.pendingRegistrations.add('pending@example.com');
    bloomFilters.pendingEmailVerifications.add('verif@example.com');
    bloomFilters.pendingPasswordResets.add('reset@example.com');
    bloomFilters.pendingEmailChanges.add('change@example.com');
    bloomFilters.pendingAccountDeletions.add('del@example.com');
    bloomFilters.revokedSessionTokens.add('tok-revoked-1');
    bloomFilters.consumedStepUpTokens.add('stepup-1');

    resetAllBloomFilters();

    expect(bloomFilters.revokedUsers.has('usr-revoked-1')).toBe(false);
    expect(bloomFilters.registeredUsers.has('alice')).toBe(false);
    expect(bloomFilters.retiredEmails.has('old@example.com')).toBe(false);
    expect(bloomFilters.userLedgerKeys.has('usr-ledger-1')).toBe(false);
    expect(bloomFilters.expiredPrepaidRefunds.has('tx-refund-1')).toBe(false);
    expect(bloomFilters.pendingRegistrations.has('pending@example.com')).toBe(false);
    expect(bloomFilters.pendingEmailVerifications.has('verif@example.com')).toBe(false);
    expect(bloomFilters.pendingPasswordResets.has('reset@example.com')).toBe(false);
    expect(bloomFilters.pendingEmailChanges.has('change@example.com')).toBe(false);
    expect(bloomFilters.pendingAccountDeletions.has('del@example.com')).toBe(false);
    expect(bloomFilters.revokedSessionTokens.has('tok-revoked-1')).toBe(false);
    expect(bloomFilters.consumedStepUpTokens.has('stepup-1')).toBe(false);

    // Static filters remain hydrated and active
    expect(bloomFilters.commonPasswords.isHydrated()).toBe(true);
    expect(bloomFilters.commonPasswords.has('qwerty123')).toBe(true);
    expect(bloomFilters.disposableDomains.isHydrated()).toBe(true);
    expect(bloomFilters.disposableDomains.has('mailinator.com')).toBe(true);
  });

  test('regression: repeated identical saves via set-diff never saturate CountingBloomFilter', () => {
    const syncIdentity = (
      prev: { id: string; username: string; email: string } | null,
      next: { id: string; username: string; email: string }
    ) => {
      const prevKeys = new Set<string>();
      if (prev) {
        prevKeys.add(normalizeFilterId(prev.id));
        prevKeys.add(normalizeFilterUsername(prev.username));
        prevKeys.add(prev.email.trim().toLowerCase());
      }
      const nextKeys = new Set<string>([
        normalizeFilterId(next.id),
        normalizeFilterUsername(next.username),
        next.email.trim().toLowerCase(),
      ]);
      for (const k of prevKeys) {
        if (!nextKeys.has(k)) bloomFilters.registeredUsers.remove(k);
      }
      for (const k of nextKeys) {
        if (!prevKeys.has(k)) bloomFilters.registeredUsers.add(k);
      }
    };

    const user = { id: 'usr-repeat-1', username: 'RepeatUser', email: 'repeat@example.com' };
    syncIdentity(null, user);
    // Simulate 300 wallet/login saves without changing identity fields
    for (let i = 0; i < 300; i++) {
      syncIdentity(user, user);
    }
    expect(bloomFilters.registeredUsers.has('repeatuser')).toBe(true);

    // Change username & email -> old removed, new added
    const renamed = { id: 'usr-repeat-1', username: 'RenamedUser', email: 'renamed@example.com' };
    syncIdentity(user, renamed);
    expect(bloomFilters.registeredUsers.has('repeatuser')).toBe(false);
    expect(bloomFilters.registeredUsers.has('repeat@example.com')).toBe(false);
    expect(bloomFilters.registeredUsers.has('renameduser')).toBe(true);
    expect(bloomFilters.registeredUsers.has('renamed@example.com')).toBe(true);

    // Delete account -> all keys cleanly drop to false (no saturation / ghost entries)
    bloomFilters.registeredUsers.remove('usr-repeat-1');
    bloomFilters.registeredUsers.remove('renameduser');
    bloomFilters.registeredUsers.remove('renamed@example.com');
    expect(bloomFilters.registeredUsers.has('usr-repeat-1')).toBe(false);
    expect(bloomFilters.registeredUsers.has('renameduser')).toBe(false);
    expect(bloomFilters.registeredUsers.has('renamed@example.com')).toBe(false);
  });

  test('regression: pending flow filters stay visible across userId, username, and canonical email aliases', () => {
    const aliases = ['usr-pend-9', 'pending_user', 'pend.user@gmail.com', 'penduser@gmail.com'];
    for (const a of aliases) {
      bloomFilters.pendingEmailChanges.add(normalizeFilterId(a));
      bloomFilters.pendingAccountDeletions.add(normalizeFilterId(a));
    }
    for (const a of aliases) {
      expect(bloomFilters.pendingEmailChanges.has(a)).toBe(true);
      expect(bloomFilters.pendingAccountDeletions.has(a)).toBe(true);
    }
  });

  test('regression: retiredEmails single-add when canonical equals clean allows clean removal', () => {
    const map = new Map<string, boolean>();
    const clean = 'retired.same@example.com';
    const canon = clean; // non-Gmail: canonical equals clean
    const hadClean = map.has(clean);
    const hadCanon = canon !== clean && map.has(canon);
    map.set(clean, true);
    if (!hadClean) bloomFilters.retiredEmails.add(clean);
    if (canon !== clean && !hadCanon) bloomFilters.retiredEmails.add(canon);

    expect(bloomFilters.retiredEmails.has(clean)).toBe(true);
    bloomFilters.retiredEmails.remove(clean);
    expect(bloomFilters.retiredEmails.has(clean)).toBe(false);
  });

  test('regression: userLedgerKeys only adds when owner index transitions from empty to non-empty', () => {
    const owner = 'usr-ledger-dedup';
    const existingList: string[] = [];
    const wasEmpty = existingList.length === 0;
    existingList.push('ledger_1');
    if (wasEmpty) bloomFilters.userLedgerKeys.add(owner);

    // Subsequent saves do not double-add
    for (let i = 2; i <= 300; i++) {
      const stillEmpty = existingList.length === 0;
      existingList.push(`ledger_${i}`);
      if (stillEmpty) bloomFilters.userLedgerKeys.add(owner);
    }
    expect(bloomFilters.userLedgerKeys.has(owner)).toBe(true);
    bloomFilters.userLedgerKeys.remove(owner);
    expect(bloomFilters.userLedgerKeys.has(owner)).toBe(false);
  });
});
