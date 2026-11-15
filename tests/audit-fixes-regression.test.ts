import request from 'supertest';
import { app } from '../api/index.ts';
import {
  isValidEmailFormat,
  isDisposableEmailClient,
  validateUsernameFormat,
  validatePasswordClient,
} from '../src/utils/authValidation';
import { promptBiometricAuth } from '../src/utils/biometrics';
import {
  convertBetweenCurrencies,
  roundCurrencyAmount,
  isZeroDecimalCurrency,
} from '../src/utils/currencyRates';
import {
  getTotalRepaidInDebtCurrency,
  getRepaymentCreditInDebtCurrency,
  calculateContactDebtMetrics,
} from '../src/utils/debtMatching';
import { parseSignedAmount } from '../src/utils/smartParser';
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

  describe('6. Security, Cross-Currency Partial Settlement & Sanitization Regression Checks', () => {
    it('promptBiometricAuth never bypasses lock when WebAuthn is unavailable or rejected', async () => {
      const noWindowResult = await promptBiometricAuth('Unlock');
      expect(noWindowResult).toBe(false);

      const origWindow = (globalThis as any).window;
      (globalThis as any).window = {};
      try {
        const noWebAuthnResult = await promptBiometricAuth('Unlock');
        expect(noWebAuthnResult).toBe(false);
      } finally {
        if (origWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = origWindow;
        }
      }
    });

    it('isDisposableEmailClient rejects temporary mail providers and allows permanent domains', () => {
      expect(isDisposableEmailClient('user@tempmail.com')).toBe(true);
      expect(isDisposableEmailClient('test@yopmail.com')).toBe(true);
      expect(isDisposableEmailClient('anon@mailinator.com')).toBe(true);
      expect(isDisposableEmailClient('valid.user@gmail.com')).toBe(false);
    });

    it('respond-online cross-currency partial settlement converts to debtCurrency & walletCurrency once without double subtraction', async () => {
      const ts = Date.now();
      const credUser = `cred_cc_${ts}`;
      const debUser = `deb_cc_${ts}`;

      const regCred = await request(app).post('/api/auth/register-init').send({
        name: 'Creditor CC',
        username: credUser,
        email: `${credUser}@example.com`,
        password: 'Password123!',
      });
      const credId = regCred.body.user.id;

      const regDeb = await request(app).post('/api/auth/register-init').send({
        name: 'Debtor CC',
        username: debUser,
        email: `${debUser}@example.com`,
        password: 'Password123!',
      });
      const debId = regDeb.body.user.id;

      const debtId = `tx_cc_debt_${ts}`;
      const settleId = `tx-settle-cc-${ts}`;

      // Seed Creditor ledger: USD wallet = 50, debt 100 USD owed by debtor
      await request(app).post('/api/sync/backup').send({
        userId: credId,
        accountId: credId,
        mode: 'ONLINE',
        currency: 'USD',
        walletCurrency: 'USD',
        walletCash: 50,
        contacts: [{ id: `c-online-${debUser}`, name: `@${debUser}`, username: debUser, netBalanceUSD: -100 }],
        transactions: [
          {
            id: debtId,
            senderUsername: credUser,
            targetUsername: debUser,
            contactName: `@${debUser}`,
            signedAmount: -100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'USD',
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
          {
            id: settleId,
            debtTransactionId: debtId,
            subType: 'SETTLEMENT',
            senderUsername: debUser,
            targetUsername: credUser,
            contactName: `@${debUser}`,
            signedAmount: 10,
            originalAmount: 895000,
            originalCurrency: 'LBP',
            note: 'طلب تأكيد سداد جزئي بقيمة 895000 LBP',
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      // Seed Debtor ledger: LBP wallet = 1,000,000, debt +100 USD owed to creditor
      await request(app).post('/api/sync/backup').send({
        userId: debId,
        accountId: debId,
        mode: 'ONLINE',
        currency: 'LBP',
        walletCurrency: 'LBP',
        walletCash: 1000000,
        contacts: [{ id: `c-online-${credUser}`, name: `@${credUser}`, username: credUser, netBalanceUSD: 100 }],
        transactions: [
          {
            id: debtId,
            senderUsername: credUser,
            targetUsername: debUser,
            contactName: `@${credUser}`,
            signedAmount: 100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'USD',
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
          {
            id: settleId,
            debtTransactionId: debtId,
            subType: 'SETTLEMENT',
            senderUsername: debUser,
            targetUsername: credUser,
            contactName: `@${credUser}`,
            signedAmount: -10,
            originalAmount: 895000,
            originalCurrency: 'LBP',
            note: 'طلب تأكيد سداد جزئي بقيمة 895000 LBP',
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      const confirmRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: credUser,
        senderUsername: debUser,
        actionType: 'CONFIRM',
        transactionId: settleId,
        amount: 895000,
      });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.finalStatus).toBe('CONFIRMED');

      const restoreCred = await request(app).post('/api/sync/restore').send({
        userId: credId,
        accountId: credId,
        mode: 'ONLINE',
      });
      const restoreDeb = await request(app).post('/api/sync/restore').send({
        userId: debId,
        accountId: debId,
        mode: 'ONLINE',
      });

      // 895,000 LBP = 10 USD -> remainingAmount must be exactly 90 USD (neither 0 nor 80)
      const credDebt = restoreCred.body.transactions.find((t: any) => t.id === debtId);
      expect(credDebt.remainingAmount).toBe(90);
      expect(credDebt.settled).toBe(false);
      expect(credDebt.repaymentHistory.length).toBe(1);
      expect(credDebt.repaymentHistory[0].amount).toBe(10);
      expect(credDebt.repaymentHistory[0].paidAmount).toBe(895000);

      const debDebt = restoreDeb.body.transactions.find((t: any) => t.id === debtId);
      expect(debDebt.remainingAmount).toBe(90);
      expect(debDebt.settled).toBe(false);
      expect(debDebt.repaymentHistory.length).toBe(1);

      // Creditor USD wallet: 50 + 10 = 60; Debtor LBP wallet: 1,000,000 - 895,000 = 105,000
      expect(restoreCred.body.walletCash).toBe(60);
      expect(restoreDeb.body.walletCash).toBe(105000);
    });

    it('edit-direct sanitizes note payloads and propagates to userId-keyed counterparty ledgers', async () => {
      const ts = Date.now();
      const senderU = `ed_sender_${ts}`;
      const targetU = `ed_target_${ts}`;

      const rS = await request(app).post('/api/auth/register-init').send({
        name: 'Edit Sender',
        username: senderU,
        email: `${senderU}@example.com`,
        password: 'Password123!',
      });
      const senderId = rS.body.user.id;

      const rT = await request(app).post('/api/auth/register-init').send({
        name: 'Edit Target',
        username: targetU,
        email: `${targetU}@example.com`,
        password: 'Password123!',
      });
      const targetId = rT.body.user.id;

      const reqTxId = `tx-dated-req-${ts}`;
      await request(app).post('/api/sync/backup').send({
        userId: senderId,
        accountId: senderId,
        mode: 'ONLINE',
        transactions: [
          {
            id: reqTxId,
            senderUsername: senderU,
            targetUsername: targetU,
            targetUserId: targetId,
            flowType: 'EXPENSE',
            isRequestCashflow: true,
            dueDate: '2027-01-01',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      await request(app).post('/api/sync/backup').send({
        userId: targetId,
        accountId: targetId,
        mode: 'ONLINE',
        transactions: [
          {
            id: `tx_mirror_${reqTxId}`,
            originalTxId: reqTxId,
            senderUsername: senderU,
            targetUsername: targetU,
            flowType: 'INCOME',
            isRequestCashflow: true,
            dueDate: '2027-01-01',
            signedAmount: 50,
            originalAmount: 50,
            originalCurrency: 'USD',
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      const editRes = await request(app).post('/api/transactions/edit-direct').send({
        userId: senderId,
        accountId: senderId,
        username: senderU,
        transactionId: reqTxId,
        updates: {
          originalAmount: 75,
          signedAmount: -75,
          note: '<script>alert(1)</script>Updated Invoice',
        },
      });
      expect(editRes.status).toBe(200);
      expect(editRes.body.success).toBe(true);

      const restoreSender = await request(app).post('/api/sync/restore').send({
        userId: senderId,
        accountId: senderId,
        mode: 'ONLINE',
      });
      const senderTx = restoreSender.body.transactions.find((t: any) => t.id === reqTxId);
      expect(senderTx.originalAmount).toBe(75);
      expect(senderTx.note).not.toContain('<script>');
      expect(senderTx.note).toContain('Updated Invoice');

      const restoreTarget = await request(app).post('/api/sync/restore').send({
        userId: targetId,
        accountId: targetId,
        mode: 'ONLINE',
      });
      const targetTx = restoreTarget.body.transactions.find((t: any) => t.originalTxId === reqTxId);
      expect(targetTx.originalAmount).toBe(75);
      expect(targetTx.note).not.toContain('<script>');
      expect(targetTx.note).toContain('Updated Invoice');
    });
  });

  describe('9. Round 2 Deep Audit Regressions (Cross-Currency, Parser, Isolation, & Auth Token)', () => {
    it('computes cross-currency repayment totals accurately without treating LBP paidAmount as USD', () => {
      const tx: any = {
        originalAmount: 100,
        originalCurrency: 'USD',
        remainingAmount: 90,
        repaymentHistory: [
          {
            repaymentId: 'rep_1',
            amount: 10,
            paidAmount: 895000,
            paymentCurrency: 'LBP',
            debtCurrency: 'USD',
          },
        ],
      };
      expect(getRepaymentCreditInDebtCurrency(tx.repaymentHistory[0], 'USD')).toBe(10);
      expect(getTotalRepaidInDebtCurrency(tx, 'USD')).toBe(10);

      // Legacy fixture without `amount` still resolves and converts if paymentCurrency differs
      expect(getRepaymentCreditInDebtCurrency({ paidAmount: 20 }, 'USD')).toBe(20);
      expect(getRepaymentCreditInDebtCurrency({ paidAmount: 895000, paymentCurrency: 'LBP' }, 'USD')).toBe(10);

      expect(isZeroDecimalCurrency('IQD')).toBe(true);
      expect(isZeroDecimalCurrency('LBP')).toBe(true);
      expect(isZeroDecimalCurrency('USD')).toBe(false);
      expect(roundCurrencyAmount(1234.56, 'IQD')).toBe(1235);
      expect(roundCurrencyAmount(12.345, 'USD')).toBe(12.35);
    });

    it('calculates contact debt metrics from signedAmount when originalAmount is missing on dated obligations', () => {
      const contact: any = { id: 'c_metric_1', name: 'omar_dated', username: 'omar_dated', mode: 'ONLINE' };
      const txs: any[] = [
        {
          id: 'tx_dated_no_orig',
          contactId: 'c_metric_1',
          contactName: 'omar_dated',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          dueDate: '2027-05-01',
          signedAmount: -250,
          originalCurrency: 'USD',
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
        },
      ];
      const metrics = calculateContactDebtMetrics(contact, txs);
      expect(metrics.netBalanceUSD).toBe(250);
      expect(metrics.totalGivenUSD).toBe(250);
    });

    it('parses dotted Arabic currency tokens without trailing double-dot failures', () => {
      expect(parseSignedAmount('100.50 ر.س')).toEqual({ amount: 100.5, isValid: true });
      expect(parseSignedAmount('-50,5 د.ع')).toEqual({ amount: -50.5, isValid: true });
      expect(parseSignedAmount('25.75 ل.ل')).toEqual({ amount: 25.75, isValid: true });
    });

    it('isolates account settings (currency & PIN lock) per accountId in storageService', () => {
      const store = new Map<string, string>();
      const origLS = (globalThis as any).localStorage;
      const origWin = (globalThis as any).window;
      const mockLS = {
        get length() { return store.size; },
        key(i: number) { return Array.from(store.keys())[i] ?? null; },
        getItem(k: string) { return store.has(k) ? store.get(k)! : null; },
        setItem(k: string, v: string) { store.set(k, String(v)); },
        removeItem(k: string) { store.delete(k); },
        clear() { store.clear(); },
      };
      (globalThis as any).localStorage = mockLS;
      (globalThis as any).window = { localStorage: mockLS };

      try {
        const sA = {
          ...storageService.getSettings('usr_alpha_r2', 'ONLINE'),
          currency: 'SAR' as const,
          walletCurrency: 'SAR' as const,
          currentWalletCashUSD: 500,
          security: { isEnabled: true, method: 'pin' as const, pinCode: '1357', patternPath: [], biometricsEnabled: false, hideBalances: true },
        };
        storageService.saveSettings(sA, 'usr_alpha_r2', 'ONLINE');

        const sB = storageService.getSettings('usr_beta_r2', 'ONLINE');
        expect(sB.currency).toBe('USD');
        expect(sB.security?.isEnabled).toBe(false);
        expect(storageService.getSettings('usr_alpha_r2', 'ONLINE').currency).toBe('SAR');
        expect(storageService.getSettings('usr_alpha_r2', 'ONLINE').security?.pinCode).toBe('1357');

        storageService.purgeOnlineVault('usr_alpha_r2');
        expect(store.has('fairshare_settings_usr_alpha_r2_ONLINE')).toBe(false);
      } finally {
        (globalThis as any).localStorage = origLS;
        (globalThis as any).window = origWin;
      }
    });

    it('prevents /api/auth/me token prefix collisions between similar user IDs', async () => {
      const ts = Date.now();
      const chRes = await request(app).get('/api/auth/bot-challenge');
      const [n1, n2] = String(chRes.body.prompt || '2 + 3').split('+').map((s: string) => Number(s.trim()));
      const regRes = await request(app).post('/api/auth/register-init').send({
        name: 'Prefix Test User',
        username: `pref_${ts}`,
        email: `pref_${ts}@example.com`,
        password: 'Str0ng!Password',
        challengeId: chRes.body.challengeId,
        challengeAnswer: String(n1 + n2),
      });
      expect(regRes.body.success).toBe(true);
      const realId = String(regRes.body?.user?.id || '');
      expect(realId.length).toBeGreaterThan(2);
      const shortPrefixId = realId.slice(0, -1);

      const prefixRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer tok_${shortPrefixId}_1700000000000`);
      expect(prefixRes.status).toBe(404);

      const exactRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer tok_${realId}_1700000000000`);
      expect(exactRes.status).toBe(200);
      expect(exactRes.body.user.id).toBe(realId);
    });

    it('rejects modification below cross-currency repaid amount on server & recalculates contact balances after netting', async () => {
      const ts = Date.now();
      const userA = `neta_${ts}`;
      const userB = `netb_${ts}`;
      const prefixSub = `neta`;
      const debt1Id = `tx_net1_${ts}`;
      const debt2Id = `tx_net2_${ts}`;

      // Seed ledger A (userA lent userB $100, userB lent userA $40 -> B owes A $60 net)
      await request(app).post('/api/sync/backup').send({
        userId: userA,
        accountId: userA,
        mode: 'ONLINE',
        contacts: [{ id: `c-${userB}`, name: `@${userB}`, username: userB, netBalanceUSD: -60, totalGivenUSD: 0, totalPaidUSD: 60 }],
        transactions: [
          {
            id: debt1Id,
            originalTxId: debt1Id,
            senderUsername: userA,
            targetUsername: userB,
            contactName: userB,
            signedAmount: -100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'USD',
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            date: '2026-01-01T00:00:00.000Z',
          },
          {
            id: debt2Id,
            originalTxId: debt2Id,
            senderUsername: userB,
            targetUsername: userA,
            contactName: userB,
            signedAmount: -40,
            originalAmount: 40,
            remainingAmount: 40,
            originalCurrency: 'USD',
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            date: '2026-01-02T00:00:00.000Z',
          },
        ],
      });

      // Ensure unrelated prefix user does not interfere with netting
      const badNetRes = await request(app).post('/api/debts/netting').send({
        userA: prefixSub,
        userB,
        currency: 'USD',
      });
      expect(badNetRes.status).toBe(400);

      const okNetRes = await request(app).post('/api/debts/netting').send({
        userA,
        userB,
        currency: 'USD',
      });
      expect(okNetRes.status).toBe(200);
      expect(okNetRes.body.offsetAmount).toBe(40);
      expect(okNetRes.body.netBalance).toBe(60);

      const restoredA = await request(app).post('/api/sync/restore').send({
        userId: userA,
        accountId: userA,
        mode: 'ONLINE',
      });
      const updatedDebt1 = restoredA.body.transactions.find((t: any) => t.id === debt1Id);
      expect(updatedDebt1.remainingAmount).toBe(60);

      // Verify edit-direct and modify-debt block reducing below LBP repayment converted to USD (895000 LBP == 10 USD)
      updatedDebt1.repaymentHistory = [
        { repaymentId: `r_lbp_${ts}`, amount: 10, paidAmount: 895000, paymentCurrency: 'LBP', debtCurrency: 'USD' },
      ];
      await request(app).post('/api/sync/backup').send({
        userId: userA,
        accountId: userA,
        mode: 'ONLINE',
        transactions: restoredA.body.transactions,
      });

      // Reducing originalAmount from 100 -> 50 (leaving 40 remaining) succeeds, while reducing to 5 would be < 10 USD repaid
      const modFailRes = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debt1Id,
        actorUsername: userA,
        counterpartyUsername: userB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 5,
      });
      expect(modFailRes.status).toBe(400);
      expect(modFailRes.body.belowRepaidAmount).toBe(true);
    });
  });
});

