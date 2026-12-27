import { jest } from '@jest/globals';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

// Install minimal browser globals BEFORE importing client modules
const localStorageMock = createMemoryStorage();
const sessionStorageMock = createMemoryStorage();
(globalThis as any).localStorage = localStorageMock;
(globalThis as any).sessionStorage = sessionStorageMock;
(globalThis as any).window = {
  location: { protocol: 'http:', origin: 'http://localhost:3000', href: 'http://localhost:3000/', hostname: 'localhost' },
  localStorage: localStorageMock,
  sessionStorage: sessionStorageMock,
  addEventListener: jest.fn(),
  removeEventListener: jest.fn(),
  dispatchEvent: jest.fn(),
};
if (!(globalThis as any).navigator) {
  (globalThis as any).navigator = { onLine: true, userAgent: 'Mozilla/5.0 JestClientTest' };
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const jsonResponse = (body: any, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    text: async () => JSON.stringify(body),
    json: async () => body,
    clone() {
      return this;
    },
  }) as unknown as Response;

const htmlResponse = (html: string, status = 503) =>
  ({
    ok: false,
    status,
    statusText: 'Service Unavailable',
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'text/html' : null) },
    text: async () => html,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
    clone() {
      return this;
    },
  }) as unknown as Response;

describe('Client Deduplication, Coalescing, Backup Queue & Retry Caps', () => {
  let apiService: typeof import('../src/services/apiService').apiService;
  let flushPendingBackupsNow: typeof import('../src/services/apiService').flushPendingBackupsNow;
  let cancelPendingBackupsForAccount: typeof import('../src/services/apiService').cancelPendingBackupsForAccount;
  let syncRealExchangeRates: typeof import('../src/utils/currencyRates').syncRealExchangeRates;
  let fetchMock: jest.MockedFunction<typeof fetch>;

  beforeAll(async () => {
    const apiMod = await import('../src/services/apiService');
    apiService = apiMod.apiService;
    flushPendingBackupsNow = apiMod.flushPendingBackupsNow;
    cancelPendingBackupsForAccount = apiMod.cancelPendingBackupsForAccount;
    const fxMod = await import('../src/utils/currencyRates');
    syncRealExchangeRates = fxMod.syncRealExchangeRates;
  });

  beforeEach(() => {
    localStorageMock.clear();
    sessionStorageMock.clear();
    localStorageMock.setItem('fairshare_auth_token', 'test-bearer-token');
    fetchMock = jest.fn() as jest.MockedFunction<typeof fetch>;
    (globalThis as any).fetch = fetchMock;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. dedupeRead coalesces all 11 read methods & getHandshakeToken', () => {
    const cases: Array<{ name: string; run: () => Promise<any>; payload: any; runDifferentScope?: () => Promise<any> }> = [
      {
        name: 'refreshSessionUser',
        run: () => apiService.refreshSessionUser(),
        payload: { success: true, user: { id: 'u1', username: 'alice', email: 'a@b.com', name: 'Alice' } },
      },
      {
        name: 'fetchServerUser',
        run: () => apiService.fetchServerUser('u1', 'alice'),
        payload: { success: true, user: { id: 'u1', username: 'alice', email: 'a@b.com', name: 'Alice' } },
        runDifferentScope: () => apiService.fetchServerUser('u2', 'bob'),
      },
      {
        name: 'resolveIdentifier',
        run: () => apiService.resolveIdentifier('alice'),
        payload: { success: true, username: 'alice', email: 'a@b.com' },
        runDifferentScope: () => apiService.resolveIdentifier('bob'),
      },
      {
        name: 'checkAvailability (no external AbortSignal)',
        run: () => apiService.checkAvailability({ username: 'alice', email: 'a@b.com', handshakeToken: 'hs1' }),
        payload: { usernameTaken: false, emailTaken: false, serverVerified: true },
        runDifferentScope: () => apiService.checkAvailability({ username: 'bob', email: 'b@b.com', handshakeToken: 'hs1' }),
      },
      {
        name: 'restoreLedger',
        run: () => apiService.restoreLedger({ userId: 'u1', accountId: 'u1', mode: 'ONLINE' }),
        payload: { success: true, contacts: [], transactions: [], walletCash: 0 },
        runDifferentScope: () => apiService.restoreLedger({ userId: 'u2', accountId: 'u2', mode: 'ONLINE' }),
      },
      {
        name: 'getUserAccounts',
        run: () => apiService.getUserAccounts('u1'),
        payload: { success: true, accounts: [] },
        runDifferentScope: () => apiService.getUserAccounts('u2'),
      },
      {
        name: 'validateSession',
        run: () => apiService.validateSession('tok-a'),
        payload: { valid: true },
        runDifferentScope: () => apiService.validateSession('tok-b'),
      },
      {
        name: 'getFriendRequests',
        run: () => apiService.getFriendRequests('alice', 'u1'),
        payload: { success: true, incoming: [], outgoing: [] },
        runDifferentScope: () => apiService.getFriendRequests('bob', 'u2'),
      },
      {
        name: 'getFriendStatus',
        run: () => apiService.getFriendStatus('alice', 'u1'),
        payload: { success: true, friends: [], pendingUsernames: [] },
        runDifferentScope: () => apiService.getFriendStatus('bob', 'u2'),
      },
      {
        name: 'getServerNotifications',
        run: () => apiService.getServerNotifications('alice', 'u1'),
        payload: { success: true, notifications: [] },
        runDifferentScope: () => apiService.getServerNotifications('bob', 'u2'),
      },
      {
        name: 'checkAccountDeletionPreflight',
        run: () => apiService.checkAccountDeletionPreflight({ userId: 'u1', username: 'alice' }),
        payload: { success: true, canDelete: true },
        runDifferentScope: () => apiService.checkAccountDeletionPreflight({ userId: 'u2', username: 'bob' }),
      },
    ];

    for (const c of cases) {
      it(`${c.name} coalesces concurrent calls, separates scopes, and cleans up after resolution`, async () => {
        const d = deferred<Response>();
        fetchMock.mockReturnValueOnce(d.promise);

        const p1 = c.run();
        const p2 = c.run();
        await Promise.resolve();
        await Promise.resolve();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        if (c.runDifferentScope) {
          const d2 = deferred<Response>();
          fetchMock.mockReturnValueOnce(d2.promise);
          const pOther = c.runDifferentScope();
          await Promise.resolve();
          await Promise.resolve();
          expect(fetchMock).toHaveBeenCalledTimes(2);
          d2.resolve(jsonResponse(c.payload));
          await pOther;
        }

        d.resolve(jsonResponse(c.payload));
        await Promise.all([p1, p2]);

        // After completion, a subsequent call MUST issue a fresh fetch (no stale cache lock)
        const expectedBefore = fetchMock.mock.calls.length;
        fetchMock.mockResolvedValueOnce(jsonResponse(c.payload));
        await c.run();
        expect(fetchMock.mock.calls.length).toBe(expectedBefore + 1);
      });
    }

    it('checkAvailability bypasses dedupeRead when caller passes an external AbortSignal', async () => {
      const d1 = deferred<Response>();
      const d2 = deferred<Response>();
      fetchMock.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);

      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const p1 = apiService.checkAvailability({ username: 'same', handshakeToken: 'hs1' }, ac1.signal);
      const p2 = apiService.checkAvailability({ username: 'same', handshakeToken: 'hs1' }, ac2.signal);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      d1.resolve(jsonResponse({ usernameTaken: false, emailTaken: false, serverVerified: true }));
      d2.resolve(jsonResponse({ usernameTaken: false, emailTaken: false, serverVerified: true }));
      await Promise.all([p1, p2]);
    });

    it('dedupeRead cleans up immediately on rejection so the next call retries cleanly', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      fetchMock.mockRejectedValueOnce(new Error('network down')); // restoreLedger retry attempt 2
      const firstBatch = await Promise.all([
        apiService.restoreLedger({ userId: 'u_err', accountId: 'u_err', mode: 'ONLINE' }),
        apiService.restoreLedger({ userId: 'u_err', accountId: 'u_err', mode: 'ONLINE' }),
      ]);
      expect(firstBatch[0].success).toBe(false);
      expect(firstBatch[1].success).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2); // coalesced pair shared the single 2-attempt loop

      fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, contacts: [], transactions: [], walletCash: 10 }));
      const next = await apiService.restoreLedger({ userId: 'u_err', accountId: 'u_err', mode: 'ONLINE' });
      expect(next.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('getHandshakeToken coalesces concurrent calls via handshakeFetchPromise and clears on failure', async () => {
      const d = deferred<Response>();
      fetchMock.mockReturnValueOnce(d.promise);
      const [h1, h2] = [apiService.getHandshakeToken(true), apiService.getHandshakeToken(true)];
      expect(fetchMock).toHaveBeenCalledTimes(1);
      d.resolve(jsonResponse({ success: false }, 500));
      const [r1, r2] = await Promise.all([h1, h2]);
      expect(r1).toBeNull();
      expect(r2).toBeNull();

      fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, token: 'hs-fresh-tok', expiresInSec: 300 }));
      const r3 = await apiService.getHandshakeToken(true);
      expect(r3).toBe('hs-fresh-tok');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('2. syncRealExchangeRates coalescing & open.er-api fallback', () => {
    it('coalesces concurrent rate sync calls into one request, cleans up, and falls back to open.er-api.com', async () => {
      const d = deferred<Response>();
      fetchMock.mockReturnValueOnce(d.promise);
      const p1 = syncRealExchangeRates(false);
      const p2 = syncRealExchangeRates(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('/api/rates/status');

      d.resolve(jsonResponse({ success: true, isStale: false, lastUpdated: Date.now(), rates: { USD: 1, EUR: 0.92, LBP: 89500 } }));
      const [res1, res2] = await Promise.all([p1, p2]);
      expect(res1.success).toBe(true);
      expect(res2.success).toBe(true);

      // Next call falls back to open.er-api.com when server returns stale/failure
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ success: false, isStale: true }, 503))
        .mockResolvedValueOnce(jsonResponse({ rates: { USD: 1, EUR: 0.91, LBP: 89500 }, time_last_update_utc: 'Sat, 01 Jan 2026' }));
      const fallbackRes = await syncRealExchangeRates(true);
      expect(fallbackRes.success).toBe(true);
      expect(String(fetchMock.mock.calls[2][0])).toContain('open.er-api.com');
    });
  });

  describe('3. backupLedger sequential draining & flushPendingBackupsNow race guard', () => {
    it('drains queued backup sequentially while flushPendingBackupsNow skips activeBackupLoops', async () => {
      const d1 = deferred<Response>();
      const d2 = deferred<Response>();
      fetchMock.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);

      const baseParams = {
        userId: 'u_bkp',
        accountId: 'u_bkp',
        mode: 'ONLINE' as const,
        contacts: [],
        transactions: [],
        walletCash: 100,
      };

      const p1 = apiService.backupLedger(baseParams);
      // Queue a second snapshot while first is still in flight
      const p2 = apiService.backupLedger({ ...baseParams, walletCash: 200 });
      // flushPendingBackupsNow MUST skip queueKey because activeBackupLoops holds it
      flushPendingBackupsNow();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      d1.resolve(jsonResponse({ success: true, walletCash: 100 }));
      await p1;
      // Now loop drains slot #2 sequentially
      await new Promise((r) => setTimeout(r, 20));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      d2.resolve(jsonResponse({ success: true, walletCash: 200 }));
      await p2;

      // Cancel helper prevents queued backup from firing
      cancelPendingBackupsForAccount('u_bkp', 'u_bkp');
    });
  });

  describe('4. Bounded retries (max 2 attempts), stable x-idempotency-key & registerResendOtp no-fallback', () => {
    it('registerResendOtp retries once with identical x-idempotency-key on 503 HTML and does NOT fall back on non-404', async () => {
      fetchMock
        .mockResolvedValueOnce(htmlResponse('<html>503</html>', 503))
        .mockResolvedValueOnce(jsonResponse({ success: true, message: 'sent' }, 200));

      const res = await apiService.registerResendOtp('alice@example.com');
      expect(res.success).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const url1 = String(fetchMock.mock.calls[0][0]);
      const url2 = String(fetchMock.mock.calls[1][0]);
      expect(url1).toBe('/api/auth/register-resend-otp');
      expect(url2).toBe('/api/auth/register-resend-otp');
      const k1 = (fetchMock.mock.calls[0][1]?.headers as any)?.['x-idempotency-key'];
      const k2 = (fetchMock.mock.calls[1][1]?.headers as any)?.['x-idempotency-key'];
      expect(k1).toBeTruthy();
      expect(k1).toBe(k2);

      // Non-404 JSON error (e.g. 429 cooldown) must NOT fall back to /api/auth/resend-otp
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(jsonResponse({ success: false, rateLimitExceeded: true, error: 'cooldown' }, 429));
      const r429 = await apiService.registerResendOtp('alice@example.com');
      expect(r429.success).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe('/api/auth/register-resend-otp');
    });

    it('caps transient HTML 503 retries at 2 total attempts and preserves identical x-idempotency-key', async () => {
      const checkPair = async (fn: () => Promise<any>) => {
        fetchMock.mockReset();
        fetchMock
          .mockResolvedValueOnce(htmlResponse('<html>503</html>', 503))
          .mockResolvedValueOnce(htmlResponse('<html>503</html>', 503))
          .mockResolvedValueOnce(jsonResponse({ success: true }, 200)); // must NEVER be reached!
        await fn();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const h1 = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
        const h2 = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
        const key1 = h1?.['x-idempotency-key'] || h1?.['X-Idempotency-Key'];
        const key2 = h2?.['x-idempotency-key'] || h2?.['X-Idempotency-Key'];
        expect(key1).toBeTruthy();
        expect(key1).toBe(key2);
      };

      await checkPair(() =>
        apiService.syncWalletCash({ userId: 'u1', accountId: 'u1', walletCurrency: 'USD', expectedWalletCashVersion: 2 })
      );
      await checkPair(() =>
        apiService.createDirectTransaction({
          userId: 'u1',
          accountId: 'u1',
          transaction: {
            id: 'tx-retry-1',
            originalAmount: 10,
            signedAmount: -10,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          } as any,
        })
      );
      await checkPair(() =>
        apiService.saveUserAccounts('u1', [{ id: 'u1', name: 'Alice', username: 'alice', email: 'a@b.com' } as any])
      );
      await checkPair(() =>
        apiService.sendFriendRequest({ senderUserId: 'u1', senderUsername: 'alice', targetUsername: 'bob' })
      );
      await checkPair(() =>
        apiService.respondFriendRequest({ requestId: 'req-1', action: 'ACCEPT', username: 'bob', userId: 'u2' })
      );
      await checkPair(() =>
        apiService.unfriendPeer({ userId: 'u1', username: 'alice', friendUsername: 'bob' })
      );
    });
  });
});
