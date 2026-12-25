/**
 * Lightweight, zero-dependency Bloom Filter suite for FairShare.
 *
 * Security & correctness invariants:
 * - Zero false negatives: `has(x) === false` means definitely NOT present.
 * - False positives (`has(x) === true`) MUST ALWAYS fall through to authoritative
 *   verification against in-memory sets, disk, or Cloudflare D1/KV.
 * - Counters saturate at 255 (never wrap around to 0) in CountingBloomFilter.
 * - All filters support explicit `hydrated` tracking so multi-worker/serverless
 *   deployments fail open to authoritative remote storage until warmed.
 */

export const TRUSTED_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
]);

export const STATIC_COMMON_PASSWORDS_SEED: readonly string[] = [
  'password', 'password123', '123456', '12345678', '123456789', '1234567890',
  'qwerty', 'admin', 'admin123', 'letmein', 'welcome', 'iloveyou', 'monkey',
  'dragon', 'football', 'master', 'sunshine', 'princess', 'login', 'test1234',
  'abc12345', 'pass1234', '00000000', '11111111', 'secret', 'pass@123',
  'changeme', 'root', 'user123', 'fairshare', 'fairshare123', 'p@ssword', 'p@ssword1',
  'qwerty123', 'qwertyuiop', 'password1', 'password1234', '1q2w3e4r', '1qaz2wsx',
  'welcome123', 'letmein123', 'monkey123', 'admin@123', 'abc123456', '12345678a',
  'password!', 'p@ssw0rd', 'passw0rd', 'iloveyou1', 'trustno1', 'baseball',
  'superman', 'michael', 'shadow', 'ashley', 'jessica', 'charlie', 'andrew',
];

export const STATIC_DISPOSABLE_EMAIL_DOMAINS_SEED: readonly string[] = [
  'tempmail.com', 'temp-mail.org', 'tempmail.net', 'tempmail.io', 'tempmailo.com',
  '10minutemail.com', '10minutemail.net', '10minutemail.org', '10minmail.com',
  'guerrillamail.com', 'guerrillamailblock.com', 'guerrillamail.net', 'guerrillamail.biz', 'guerrillamail.org',
  'sharklasers.com', 'grr.la', 'pokemail.net', 'spam4.me',
  'mailinator.com', 'mailinator.net', 'mailinator2.com', 'mailinater.com', 'suremail.info',
  'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.fr.nf', 'courriel.fr.nf', 'moncourrier.fr.nf',
  'trashmail.com', 'trashmail.net', 'trashmail.me', 'trashmail.org',
  'dispostable.com', 'getairmail.com', 'mytemp.email', 'fakemailgenerator.com',
  'mohmal.com', 'throwawaymail.com', 'crazymailing.com', 'nada.ltd',
  'generator.email', 'dropmail.me', 'inboxkitten.com',
  'burnermail.io', 'mailcatch.com', 'fakeinbox.com', 'fakemail.net',
  'emailfake.com', 'getnada.com', 'airmail.news', 'byom.de',
];

const LN2 = Math.LN2;
const LN2_SQ = LN2 * LN2;

function computeOptimalParams(expectedItems: number, falsePositiveRate: number): { bitCount: number; hashCount: number } {
  const n = Math.max(16, Math.floor(expectedItems));
  const p = Math.min(0.5, Math.max(1e-7, falsePositiveRate));
  const rawBits = Math.ceil((-n * Math.log(p)) / LN2_SQ);
  const bitCount = Math.max(64, Math.ceil(rawBits / 8) * 8);
  const hashCount = Math.max(1, Math.min(16, Math.round((bitCount / n) * LN2)));
  return { bitCount, hashCount };
}

/**
 * Deterministic 32-bit FNV-1a hash with avalanche finalizer (Murmur3-style mix).
 */
function hash32A(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Independent second 32-bit hash for Kirsch-Mitzenmacher double hashing:
 * h_i(x) = (h1 + i * h2 + i^2) mod m
 */
function hash32B(value: string): number {
  let h = 0x9e3779b9;
  for (let i = value.length - 1; i >= 0; i--) {
    h = Math.imul(h ^ value.charCodeAt(i), 0x27d4eb2d);
    h = (h << 15) | (h >>> 17);
  }
  h ^= value.length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  // Ensure h2 is odd and non-zero for full cycle coverage
  return ((h | 1) >>> 0);
}

function normalizeFilterInput(value: string): string {
  return String(value ?? '');
}

export interface SerializedBloomFilter {
  version: 1;
  bitCount: number;
  hashCount: number;
  itemsAdded: number;
  dataBase64: string;
}

export class BloomFilter {
  public readonly bitCount: number;
  public readonly hashCount: number;
  private readonly bytes: Uint8Array;
  private itemsAdded = 0;
  private hydrated = false;

  constructor(expectedItems = 10000, falsePositiveRate = 0.005, precomputed?: { bitCount: number; hashCount: number; bytes: Uint8Array; itemsAdded?: number }) {
    if (precomputed) {
      this.bitCount = precomputed.bitCount;
      this.hashCount = precomputed.hashCount;
      this.bytes = precomputed.bytes;
      this.itemsAdded = precomputed.itemsAdded ?? 0;
    } else {
      const params = computeOptimalParams(expectedItems, falsePositiveRate);
      this.bitCount = params.bitCount;
      this.hashCount = params.hashCount;
      this.bytes = new Uint8Array(this.bitCount >>> 3);
    }
  }

  public add(rawValue: string): void {
    const value = normalizeFilterInput(rawValue);
    if (!value) return;
    const h1 = hash32A(value);
    const h2 = hash32B(value);
    const m = this.bitCount;
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bit = idx % m;
      this.bytes[bit >>> 3] |= 1 << (bit & 7);
    }
    this.itemsAdded++;
  }

  public has(rawValue: string): boolean {
    const value = normalizeFilterInput(rawValue);
    if (!value) return false;
    const h1 = hash32A(value);
    const h2 = hash32B(value);
    const m = this.bitCount;
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bit = idx % m;
      if ((this.bytes[bit >>> 3] & (1 << (bit & 7))) === 0) {
        return false;
      }
    }
    return true;
  }

  public clear(): void {
    this.bytes.fill(0);
    this.itemsAdded = 0;
    this.hydrated = false;
  }

  public get size(): number {
    return this.itemsAdded;
  }

  public isHydrated(): boolean {
    return this.hydrated;
  }

  public setHydrated(value: boolean): void {
    this.hydrated = Boolean(value);
  }

  public serialize(): SerializedBloomFilter {
    return {
      version: 1,
      bitCount: this.bitCount,
      hashCount: this.hashCount,
      itemsAdded: this.itemsAdded,
      dataBase64: Buffer.from(this.bytes).toString('base64'),
    };
  }

  public static deserialize(payload: SerializedBloomFilter): BloomFilter {
    if (!payload || payload.version !== 1 || !payload.dataBase64 || payload.bitCount < 64 || payload.hashCount < 1) {
      throw new Error('Invalid serialized BloomFilter payload');
    }
    const rawBuf = Buffer.from(payload.dataBase64, 'base64');
    const expectedBytes = payload.bitCount >>> 3;
    if (rawBuf.length !== expectedBytes) {
      throw new Error('Serialized BloomFilter byte length mismatch');
    }
    return new BloomFilter(1, 0.01, {
      bitCount: payload.bitCount,
      hashCount: payload.hashCount,
      bytes: new Uint8Array(rawBuf),
      itemsAdded: payload.itemsAdded || 0,
    });
  }
}

/**
 * Counting Bloom Filter using saturating 8-bit counters (0..255).
 * Supports safe `remove()` for mutable sets (usernames, emails, retired emails,
 * ledger key indexes) without ever wrapping below 0 or above 255.
 */
export class CountingBloomFilter {
  public readonly bucketCount: number;
  public readonly hashCount: number;
  private readonly counters: Uint8Array;
  private itemsAdded = 0;
  private hydrated = false;

  constructor(expectedItems = 10000, falsePositiveRate = 0.005) {
    const params = computeOptimalParams(expectedItems, falsePositiveRate);
    this.bucketCount = params.bitCount;
    this.hashCount = params.hashCount;
    this.counters = new Uint8Array(this.bucketCount);
  }

  public add(rawValue: string): void {
    const value = normalizeFilterInput(rawValue);
    if (!value) return;
    const h1 = hash32A(value);
    const h2 = hash32B(value);
    const m = this.bucketCount;
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bucket = idx % m;
      if (this.counters[bucket] < 255) {
        this.counters[bucket]++;
      }
    }
    this.itemsAdded++;
  }

  public remove(rawValue: string): void {
    const value = normalizeFilterInput(rawValue);
    if (!value) return;
    const h1 = hash32A(value);
    const h2 = hash32B(value);
    const m = this.bucketCount;
    // Verify all buckets are non-zero before decrementing to guard against invalid removals
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bucket = idx % m;
      if (this.counters[bucket] === 0) {
        return;
      }
    }
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bucket = idx % m;
      // Saturated buckets (255) are intentionally never decremented to avoid false negatives
      if (this.counters[bucket] > 0 && this.counters[bucket] < 255) {
        this.counters[bucket]--;
      }
    }
    if (this.itemsAdded > 0) this.itemsAdded--;
  }

  public has(rawValue: string): boolean {
    const value = normalizeFilterInput(rawValue);
    if (!value) return false;
    const h1 = hash32A(value);
    const h2 = hash32B(value);
    const m = this.bucketCount;
    for (let i = 0; i < this.hashCount; i++) {
      const idx = (Math.imul(i, h2) + h1 + i * i) >>> 0;
      const bucket = idx % m;
      if (this.counters[bucket] === 0) {
        return false;
      }
    }
    return true;
  }

  public clear(): void {
    this.counters.fill(0);
    this.itemsAdded = 0;
    this.hydrated = false;
  }

  public get size(): number {
    return this.itemsAdded;
  }

  public isHydrated(): boolean {
    return this.hydrated;
  }

  public setHydrated(value: boolean): void {
    this.hydrated = Boolean(value);
  }
}

/**
 * Dual-generation time-windowed Bloom filter for expiring keys (OTPs, sessions,
 * step-up tokens, pending flows). Items remain visible for at least `windowMs`
 * and up to `2 * windowMs` after insertion.
 */
export class RotatingBloomFilter {
  public readonly windowMs: number;
  private readonly expectedItems: number;
  private readonly falsePositiveRate: number;
  private current: BloomFilter;
  private previous: BloomFilter;
  private windowStartedAt: number;
  private hydrated = false;

  constructor(expectedItems = 10000, falsePositiveRate = 0.005, windowMs = 30 * 60 * 1000, now = Date.now()) {
    this.expectedItems = expectedItems;
    this.falsePositiveRate = falsePositiveRate;
    this.windowMs = Math.max(1000, windowMs);
    this.current = new BloomFilter(expectedItems, falsePositiveRate);
    this.previous = new BloomFilter(expectedItems, falsePositiveRate);
    this.windowStartedAt = now;
  }

  public rotateIfNeeded(now = Date.now()): boolean {
    const elapsed = now - this.windowStartedAt;
    if (elapsed < this.windowMs) {
      return false;
    }
    if (elapsed >= this.windowMs * 2) {
      this.previous.clear();
      this.current.clear();
      this.windowStartedAt = now;
      return true;
    }
    this.previous = this.current;
    this.current = new BloomFilter(this.expectedItems, this.falsePositiveRate);
    this.windowStartedAt = now;
    return true;
  }

  public add(rawValue: string, now = Date.now()): void {
    this.rotateIfNeeded(now);
    this.current.add(rawValue);
  }

  public has(rawValue: string, now = Date.now()): boolean {
    this.rotateIfNeeded(now);
    return this.current.has(rawValue) || this.previous.has(rawValue);
  }

  public clear(now = Date.now()): void {
    this.current.clear();
    this.previous.clear();
    this.windowStartedAt = now;
    this.hydrated = false;
  }

  public get size(): number {
    return this.current.size + this.previous.size;
  }

  public isHydrated(): boolean {
    return this.hydrated;
  }

  public setHydrated(value: boolean): void {
    this.hydrated = Boolean(value);
  }
}

export function normalizeFilterUsername(value: string | undefined | null): string {
  return String(value || '').trim().toLowerCase().replace(/^@+/, '');
}

export function normalizeFilterId(value: string | undefined | null): string {
  return String(value || '').trim().toLowerCase();
}

export function normalizeFilterPassword(value: string | undefined | null): string {
  return String(value || '').trim().normalize('NFKC').toLowerCase();
}

function buildStaticFilter(values: readonly string[], falsePositiveRate: number): BloomFilter {
  const filter = new BloomFilter(Math.max(128, values.length * 4), falsePositiveRate);
  for (const v of values) {
    filter.add(v);
  }
  filter.setHydrated(true);
  return filter;
}

export const bloomFilters = {
  // Append-only filters
  revokedUsers: new BloomFilter(50_000, 0.005),
  expiredPrepaidRefunds: new BloomFilter(50_000, 0.005),

  // Mutable filters supporting deletion (Counting Bloom Filter)
  retiredEmails: new CountingBloomFilter(20_000, 0.005),
  registeredUsers: new CountingBloomFilter(50_000, 0.005),
  userLedgerKeys: new CountingBloomFilter(50_000, 0.005),

  // Expiring / TTL-windowed filters (Rotating Bloom Filter)
  pendingRegistrations: new RotatingBloomFilter(10_000, 0.01, 30 * 60 * 1000),
  pendingEmailVerifications: new RotatingBloomFilter(10_000, 0.01, 30 * 60 * 1000),
  pendingPasswordResets: new RotatingBloomFilter(10_000, 0.01, 30 * 60 * 1000),
  pendingEmailChanges: new RotatingBloomFilter(10_000, 0.01, 30 * 60 * 1000),
  pendingAccountDeletions: new RotatingBloomFilter(10_000, 0.01, 30 * 60 * 1000),
  revokedSessionTokens: new RotatingBloomFilter(50_000, 0.001, 7 * 24 * 60 * 60 * 1000),
  consumedStepUpTokens: new RotatingBloomFilter(25_000, 0.001, 60 * 60 * 1000),

  // Static read-only filters (never cleared)
  commonPasswords: buildStaticFilter(STATIC_COMMON_PASSWORDS_SEED, 0.001),
  disposableDomains: buildStaticFilter(STATIC_DISPOSABLE_EMAIL_DOMAINS_SEED, 0.001),
};

export function resetAllBloomFilters(): void {
  bloomFilters.revokedUsers.clear();
  bloomFilters.expiredPrepaidRefunds.clear();
  bloomFilters.retiredEmails.clear();
  bloomFilters.registeredUsers.clear();
  bloomFilters.userLedgerKeys.clear();
  bloomFilters.pendingRegistrations.clear();
  bloomFilters.pendingEmailVerifications.clear();
  bloomFilters.pendingPasswordResets.clear();
  bloomFilters.pendingEmailChanges.clear();
  bloomFilters.pendingAccountDeletions.clear();
  bloomFilters.revokedSessionTokens.clear();
  bloomFilters.consumedStepUpTokens.clear();
}

export function isTrustedEmailDomain(domain: string | undefined | null): boolean {
  const clean = String(domain || '').trim().toLowerCase();
  if (!clean) return false;
  return TRUSTED_EMAIL_DOMAINS.has(clean);
}
