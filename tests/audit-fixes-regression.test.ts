import request from 'supertest';
import { app } from '../api/index.ts';
import {
  isValidEmailFormat,
  validateUsernameFormat,
  validatePasswordClient,
} from '../src/utils/authValidation';
import { convertBetweenCurrencies } from '../src/utils/currencyRates';
import { storageService } from '../src/services/storageService';

describe('Audit Fixes Regression Suite', () => {
  describe('1. Shared Auth Validation Utility (authValidation.ts)', () => {
    it('validates standard email formats and rejects malformed or consecutive-dot addresses', () => {
      expect(isValidEmailFormat('user.name+tag@example.com')).toBe(true);
      expect(isValidEmailFormat('a@b.c')).toBe(false);
      expect(isValidEmailFormat('user..name@example.com')).toBe(false);
      expect(isValidEmailFormat('invalid-email')).toBe(false);
    });

    it('validates usernames consistently across auth flows', () => {
      expect(validateUsernameFormat('ahmad_99', true).valid).toBe(true);
      expect(validateUsernameFormat('ab', true).valid).toBe(false);
      expect(validateUsernameFormat('_ahmad', true).valid).toBe(false);
      expect(validateUsernameFormat('ahmad.', false).valid).toBe(false);
      expect(validateUsernameFormat('ahmad..99', true).valid).toBe(false);
    });

    it('enforces 3 character classes and rejects username/email substrings in passwords', () => {
      const strong = validatePasswordClient('Str0ng!Pass', 'ahmad', 'ahmad@example.com', true);
      expect(strong.valid).toBe(true);
      expect(strong.has3Types).toBe(true);
      expect(strong.noUserOrEmail).toBe(true);

      const weakClasses = validatePasswordClient('abcdefgh1', 'ahmad', 'ahmad@example.com', true);
      expect(weakClasses.valid).toBe(false);
      expect(weakClasses.has3Types).toBe(false);

      const hasUsername = validatePasswordClient('Ahmad!1234', 'ahmad', 'other@example.com', true);
      expect(hasUsername.valid).toBe(false);
      expect(hasUsername.noUserOrEmail).toBe(false);

      const hasEmailPrefix = validatePasswordClient('MyMail!1234', 'otheruser', 'mymail@example.com', false);
      expect(hasEmailPrefix.valid).toBe(false);
      expect(hasEmailPrefix.noUserOrEmail).toBe(false);
    });
  });

  describe('2. Currency Rounding Consistency (currencyRates.ts)', () => {
    it('rounds LBP and IQD target conversions to whole integers matching server behavior', () => {
      const lbpVal = convertBetweenCurrencies(12.34, 'USD', 'LBP');
      expect(Number.isInteger(lbpVal)).toBe(true);
      expect(lbpVal).toBe(Math.round(12.34 * 89500));

      const iqdVal = convertBetweenCurrencies(7.55, 'USD', 'IQD');
      expect(Number.isInteger(iqdVal)).toBe(true);
      expect(iqdVal).toBe(Math.round(7.55 * 1310));
    });

    it('preserves 2-decimal precision for non-integer currencies like USD and EUR', () => {
      const usdVal = convertBetweenCurrencies(100, 'EUR', 'USD');
      expect(usdVal).toBe(Math.round((100 / 0.92) * 100) / 100);
    });
  });

  describe('3. Account Deletion & Online Vault Purge (storageService.ts)', () => {
    const store = new Map<string, string>();
    const origLocalStorage = (globalThis as any).localStorage;
    const origWindow = (globalThis as any).window;

    beforeEach(() => {
      store.clear();
      const mockStorage = {
        get length() {
          return store.size;
        },
        key(index: number) {
          return Array.from(store.keys())[index] ?? null;
        },
        getItem(key: string) {
          return store.has(key) ? store.get(key)! : null;
        },
        setItem(key: string, val: string) {
          store.set(key, String(val));
        },
        removeItem(key: string) {
          store.delete(key);
        },
        clear() {
          store.clear();
        },
      };
      (globalThis as any).localStorage = mockStorage;
      if (!(globalThis as any).window) {
        (globalThis as any).window = { localStorage: mockStorage };
      }
    });

    afterEach(() => {
      if (origLocalStorage === undefined) {
        delete (globalThis as any).localStorage;
      } else {
        (globalThis as any).localStorage = origLocalStorage;
      }
      if (origWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = origWindow;
      }
    });

    it('replaces the sole remaining account with a fresh default acc_current when deleted', () => {
      const onlyAccount = {
        id: 'usr_only_123',
        name: 'Only User',
        username: 'onlyuser',
        email: 'only@example.com',
        mode: 'ONLINE' as const,
        avatarColor: 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
        isCurrent: true,
      };
      storageService.saveAccounts([onlyAccount]);
      localStorage.setItem('fairshare_active_account_id_v1', 'usr_only_123');

      const nextActive = storageService.deleteAccount('usr_only_123');
      expect(nextActive.id).toBe('acc_current');
      expect(storageService.getAccounts().map((a) => a.id)).toEqual(['acc_current']);
      expect(localStorage.getItem('fairshare_active_account_id_v1')).toBe('acc_current');
    });

    it('purgeOnlineVault clears deleted notifications key and prunes only target account deadlines', () => {
      const accId = 'usr_purge_target';
      const otherId = 'usr_other_keep';
      localStorage.setItem(`fairshare_deleted_notifications_v1_${accId}`, '["n1"]');
      localStorage.setItem(`fairshare_deleted_notifications_v1_${otherId}`, '["n2"]');
      localStorage.setItem(`fairshare_txs_${accId}_ONLINE`, '[{"id":"tx1"}]');
      localStorage.setItem(
        'fairshare_notified_debt_deadlines_v1',
        JSON.stringify({
          [`deadline_${accId}_tx1_24h`]: true,
          [`deadline_${otherId}_tx2_24h`]: true,
        })
      );

      storageService.purgeOnlineVault(accId);

      expect(localStorage.getItem(`fairshare_deleted_notifications_v1_${accId}`)).toBeNull();
      expect(localStorage.getItem(`fairshare_txs_${accId}_ONLINE`)).toBeNull();
      expect(localStorage.getItem(`fairshare_deleted_notifications_v1_${otherId}`)).toBe('["n2"]');

      const remainingDeadlines = JSON.parse(
        localStorage.getItem('fairshare_notified_debt_deadlines_v1') || '{}'
      );
      expect(remainingDeadlines[`deadline_${accId}_tx1_24h`]).toBeUndefined();
      expect(remainingDeadlines[`deadline_${otherId}_tx2_24h`]).toBe(true);
    });
  });

  describe('4. Server Balance Recalculation, Sync Finalization & Cross-Currency Guards', () => {
    const uid = `u_audit_${Date.now()}`;
    const uname = `audituser_${Date.now()}`;
    const peerName = `auditpeer_${Date.now()}`;
    const debtTxId = `tx-audit-debt-${Date.now()}`;
    const settledDebtTxId = `tx-audit-settled-${Date.now()}`;

    it('sync/restore resets contact netBalanceUSD to 0 when all confirmed debts are settled and reflects partial remainingAmount', async () => {
      // Seed backup with a settled debt while contact has stale non-zero netBalanceUSD
      const backupSettled = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: uid,
          accountId: uid,
          mode: 'ONLINE',
          contacts: [
            {
              id: `c-online-${peerName}`,
              name: `@${peerName}`,
              username: peerName,
              netBalanceUSD: 250, // stale non-zero balance
              totalGivenUSD: 250,
              totalPaidUSD: 0,
              currency: 'USD',
            },
          ],
          transactions: [
            {
              id: settledDebtTxId,
              senderUsername: uname,
              targetUsername: peerName,
              contactName: `@${peerName}`,
              contactId: `c-online-${peerName}`,
              signedAmount: 250,
              originalAmount: 250,
              remainingAmount: 0,
              originalCurrency: 'USD',
              status: 'CONFIRMED',
              settled: true,
              date: new Date().toISOString(),
            },
          ],
        });
      expect(backupSettled.status).toBe(200);

      const restoreSettled = await request(app).get(`/api/sync/restore?userId=${uid}&accountId=${uid}&mode=ONLINE`);
      expect(restoreSettled.status).toBe(200);
      const restoredContact = restoreSettled.body.contacts.find((c: any) => c.username === peerName);
      expect(restoredContact).toBeDefined();
      expect(restoredContact.netBalanceUSD).toBe(0);
      expect(restoredContact.totalGivenUSD).toBe(0);
      expect(restoredContact.totalPaidUSD).toBe(0);

      // Now verify stale unfinalized client backup CANNOT overwrite server-finalized settled state
      const staleOverwriteAttempt = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: uid,
          accountId: uid,
          mode: 'ONLINE',
          contacts: [
            {
              id: `c-online-${peerName}`,
              name: `@${peerName}`,
              username: peerName,
              netBalanceUSD: 250,
              currency: 'USD',
            },
          ],
          transactions: [
            {
              id: settledDebtTxId,
              senderUsername: uname,
              targetUsername: peerName,
              contactName: `@${peerName}`,
              contactId: `c-online-${peerName}`,
              signedAmount: 250,
              originalAmount: 250,
              remainingAmount: 250, // stale unfinalized value!
              originalCurrency: 'USD',
              status: 'CONFIRMED',
              settled: false,
              date: new Date().toISOString(),
            },
          ],
        });
      expect(staleOverwriteAttempt.status).toBe(200);

      const restoreAfterStale = await request(app).get(`/api/sync/restore?userId=${uid}&accountId=${uid}&mode=ONLINE`);
      expect(restoreAfterStale.status).toBe(200);
      const preservedTx = restoreAfterStale.body.transactions.find((t: any) => t.id === settledDebtTxId);
      expect(preservedTx.settled).toBe(true);
      expect(preservedTx.remainingAmount).toBe(0);
      const preservedContact = restoreAfterStale.body.contacts.find((c: any) => c.username === peerName);
      expect(preservedContact.netBalanceUSD).toBe(0);
    });

    it('partial-repayment between near-parity currencies (SAR -> AED) does not falsely invert explicit exchangeRate', async () => {
      // Seed an unsettled 200 AED debt
      const seedRes = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: uid,
          accountId: uid,
          mode: 'ONLINE',
          contacts: [
            {
              id: `c-online-${peerName}`,
              name: `@${peerName}`,
              username: peerName,
              netBalanceUSD: 0,
              currency: 'AED',
            },
          ],
          transactions: [
            {
              id: debtTxId,
              senderUsername: uname,
              targetUsername: peerName,
              contactName: `@${peerName}`,
              contactId: `c-online-${peerName}`,
              signedAmount: 200,
              originalAmount: 200,
              remainingAmount: 200,
              originalCurrency: 'AED',
              status: 'CONFIRMED',
              settled: false,
              date: new Date().toISOString(),
            },
          ],
        });
      expect(seedRes.status).toBe(200);

      // Pay 100 SAR with explicit rate 0.98 (1 SAR = 0.98 AED) -> should settle 98 AED, remaining 102 AED
      const repayRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .send({
          debtTransactionId: debtTxId,
          payerUsername: uname,
          recipientUsername: peerName,
          paymentAmount: 100,
          paymentCurrency: 'SAR',
          exchangeRate: 0.98,
        });

      expect(repayRes.status).toBe(200);
      expect(repayRes.body.settledAmount).toBe(98);
      expect(repayRes.body.remainingAmount).toBe(102);
    });
  });

  describe('5. Removed Dead & Insecure Endpoints Verification', () => {
    it('returns 404 for removed debug, auth sync-credentials, and cloudflare write endpoints while preserving /api/cloudflare/status', async () => {
      const debugRes = await request(app).get('/api/debug');
      expect(debugRes.status).toBe(404);

      const smtpDebugRes = await request(app).get('/api/debug/smtp');
      expect(smtpDebugRes.status).toBe(404);

      const syncCredsRes = await request(app)
        .post('/api/auth/sync-credentials')
        .send({ email: 'victim@example.com', password: 'newpass' });
      expect(syncCredsRes.status).toBe(404);

      const cfVerifyRes = await request(app).post('/api/cloudflare/verify').send({});
      expect(cfVerifyRes.status).toBe(404);

      const cfSyncRes = await request(app).post('/api/cloudflare/sync').send({});
      expect(cfSyncRes.status).toBe(404);

      const cfStatusRes = await request(app).get('/api/cloudflare/status');
      expect(cfStatusRes.status).toBe(200);
      expect(cfStatusRes.body.provider).toBe('cloudflare');
    });
  });
});
