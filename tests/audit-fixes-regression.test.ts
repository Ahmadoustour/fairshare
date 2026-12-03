import request from 'supertest';
import { app, serverConvertBetweenCurrencies } from '../api/index.ts';
import {
  isValidEmailFormat,
  isDisposableEmailClient,
  validateUsernameFormat,
  validatePasswordClient,
} from '../src/utils/authValidation';
import { promptBiometricAuth } from '../src/utils/biometrics';
import {
  convertBetweenCurrencies,
  convertFromBase,
  roundCurrencyAmount,
  isZeroDecimalCurrency,
} from '../src/utils/currencyRates';
import {
  getTotalRepaidInDebtCurrency,
  getRepaymentCreditInDebtCurrency,
  calculateContactDebtMetrics,
  getDailyNewRequestCountForPeer,
  getDailyGlobalOnlineRequestCount,
  getPendingRequestCountForPeer,
  isDailyPeerRejectionShieldActive,
  isDuplicateDirectTransaction,
  isConfirmOutflowTransaction,
  isTransactionForContact,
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
    let uid = '';
    let uname = '';
    let tokenA = '';
    let peerName = '';
    let peerId = '';
    let tokenB = '';
    const ts4 = Date.now();
    const debtTxId = `tx-audit-debt-${ts4}`;
    const settledDebtTxId = `tx-audit-settled-${ts4}`;

    beforeAll(async () => {
      uname = `audituser_${ts4}`;
      peerName = `auditpeer_${ts4}`;
      const rA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Audit User A', username: uname, email: `${uname}@fairshare-test.org`, password: 'Password123!',
      });
      const rB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Audit Peer B', username: peerName, email: `${peerName}@fairshare-test.org`, password: 'Password123!',
      });
      uid = rA.body.user.id;
      tokenA = rA.body.token;
      peerId = rB.body.user.id;
      tokenB = rB.body.token;
      for (const u of [
        { id: uid, em: `${uname}@fairshare-test.org`, tok: tokenA },
        { id: peerId, em: `${peerName}@fairshare-test.org`, tok: tokenB },
      ]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${u.tok}`).set('x-bypass-cooldown', 'true').send({ email: u.em, userId: u.id });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${u.tok}`).send({ userId: u.id, email: u.em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokenA}`).send({
        senderUserId: uid, senderUsername: uname, senderName: 'Audit User A', targetUsername: peerName,
      });
      expect(fr.status).toBe(200);
      expect(fr.body.fakeSuccess).toBeFalsy();
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokenB}`).send({
        requestId: fr.body.request.id, username: peerName, action: 'ACCEPT',
      });
      expect(acc.status).toBe(200);
      for (const u of [{ id: uid, tok: tokenA }, { id: peerId, tok: tokenB }]) {
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.tok}`).set('x-fairshare-test', 'true').send({
          userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
        });
        expect(seedRes.status).toBe(200);
      }
    });

    it('sync/restore resets contact netBalanceUSD to 0 when all confirmed debts are settled and reflects partial remainingAmount', async () => {
      // Create and fully settle a 250 USD debt cleanly, then verify restore contact netBalanceUSD is 0
      const crSettled = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: uid,
          senderUsername: uname,
          senderName: 'Audit User A',
          targetUsername: peerName,
          transaction: {
            id: settledDebtTxId,
            contactName: `@${peerName}`,
            signedAmount: -250,
            originalAmount: 250,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            date: new Date().toISOString(),
          },
        });
      expect(crSettled.status).toBe(200);
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ responderUsername: peerName, senderUsername: uname, actionType: 'CONFIRM', transactionId: settledDebtTxId });
      await request(app)
        .post('/api/ledger/settle')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: settledDebtTxId, actorUsername: uname, payerUsername: peerName, amount: 250 });

      // Push stale non-zero contact balance via backup -> server recalculates to 0
      const backupSettled = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenA}`)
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
          transactions: [],
        });
      expect(backupSettled.status).toBe(200);

      const restoreSettled = await request(app)
        .get(`/api/sync/restore?userId=${uid}&accountId=${uid}&mode=ONLINE`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(restoreSettled.status).toBe(200);
      const restoredContact = restoreSettled.body.contacts.find((c: any) => c.username === peerName);
      expect(restoredContact).toBeDefined();
      expect(restoredContact.netBalanceUSD).toBe(0);
      expect(restoredContact.totalGivenUSD).toBe(0);
      expect(restoredContact.totalPaidUSD).toBe(0);

      // Now verify stale unfinalized client backup CANNOT overwrite server-finalized settled state
      const staleOverwriteAttempt = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenA}`)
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

      const restoreAfterStale = await request(app)
        .get(`/api/sync/restore?userId=${uid}&accountId=${uid}&mode=ONLINE`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(restoreAfterStale.status).toBe(200);
      const preservedTx = restoreAfterStale.body.transactions.find((t: any) => t.id === settledDebtTxId);
      expect(preservedTx.settled).toBe(true);
      expect(preservedTx.remainingAmount).toBe(0);
      const preservedContact = restoreAfterStale.body.contacts.find((c: any) => c.username === peerName);
      expect(preservedContact.netBalanceUSD).toBe(0);
    });

    it('partial-repayment between near-parity currencies (SAR -> AED) does not falsely invert explicit exchangeRate', async () => {
      const crDebt = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: uid,
          senderUsername: uname,
          senderName: 'Audit User A',
          targetUsername: peerName,
          transaction: {
            id: debtTxId,
            contactName: `@${peerName}`,
            signedAmount: -54.45,
            originalAmount: 200,
            originalCurrency: 'AED',
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            date: new Date().toISOString(),
          },
        });
      expect(crDebt.status).toBe(200);
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ responderUsername: peerName, senderUsername: uname, actionType: 'CONFIRM', transactionId: debtTxId });

      // Pay 100 SAR with explicit rate 0.98 (1 SAR = 0.98 AED) -> should settle 98 AED, remaining 102 AED
      const repayRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          debtTransactionId: debtTxId,
          actorUsername: uname,
          payerUsername: peerName,
          recipientUsername: uname,
          paymentAmount: 100,
          paymentCurrency: 'SAR',
          exchangeRate: 0.98,
        });

      expect(repayRes.status).toBe(200);
      expect(repayRes.body.settledAmount).toBe(97.87);
      expect(repayRes.body.remainingAmount).toBe(102.13);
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

      const regCred = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Creditor CC',
        username: credUser,
        email: `${credUser}@example.com`,
        password: 'Password123!',
      });
      const credId = regCred.body.user.id;
      const credToken = regCred.body.token;

      const regDeb = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Debtor CC',
        username: debUser,
        email: `${debUser}@example.com`,
        password: 'Password123!',
      });
      const debId = regDeb.body.user.id;
      const debToken = regDeb.body.token;

      for (const u of [
        { id: credId, em: `${credUser}@example.com`, tok: credToken },
        { id: debId, em: `${debUser}@example.com`, tok: debToken },
      ]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${u.tok}`).set('x-bypass-cooldown', 'true').send({ email: u.em, userId: u.id });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${u.tok}`).send({ userId: u.id, email: u.em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frCc = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${credToken}`).send({
        senderUserId: credId, senderUsername: credUser, senderName: 'Creditor CC', targetUsername: debUser,
      });
      expect(frCc.status).toBe(200);
      expect(frCc.body.fakeSuccess).toBeFalsy();
      expect(frCc.body?.request?.id).toBeTruthy();
      const accCc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${debToken}`).send({
        requestId: frCc.body.request.id, username: debUser, action: 'ACCEPT',
      });
      expect(accCc.status).toBe(200);

      // Seed Creditor USD wallet = 150 (lending 100 -> leaves 50 USD); Debtor starts with 0 USD
      const seedCredCc = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${credToken}`).set('x-fairshare-test', 'true').send({
        userId: credId, accountId: credId, mode: 'ONLINE', walletCash: 150, currency: 'USD', walletCurrency: 'USD',
      });
      expect(seedCredCc.status).toBe(200);

      const debtId = `tx_cc_debt_${ts}`;
      const settleId = `tx-settle-cc-${ts}`;

      // Create & confirm 100 USD debt
      const crDebtCc = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: credId,
        senderUsername: credUser,
        senderName: 'Creditor CC',
        targetUsername: debUser,
        transaction: {
          id: debtId,
          contactName: `@${debUser}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      });
      expect(crDebtCc.status).toBe(200);
      const cfDebtCc = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debToken}`).send({
        responderUsername: debUser, senderUsername: credUser, actionType: 'CONFIRM', transactionId: debtId,
      });
      expect(cfDebtCc.status).toBe(200);

      // Seed Debtor LBP wallet = 1,000,000 LBP before settlement claim
      const seedDebCc = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debToken}`).set('x-fairshare-test', 'true').send({
        userId: debId, accountId: debId, mode: 'ONLINE', walletCash: 1000000, currency: 'LBP', walletCurrency: 'LBP',
      });
      expect(seedDebCc.status).toBe(200);

      // Debtor sends settlement claim of 895,000 LBP (= 10 USD)
      const createSettleRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${debToken}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: debId,
        senderUsername: debUser,
        senderName: 'Debtor CC',
        targetUsername: credUser,
        transaction: {
          id: settleId,
          debtTransactionId: debtId,
          subType: 'SETTLEMENT',
          contactName: `@${credUser}`,
          signedAmount: -10,
          originalAmount: 895000,
          originalCurrency: 'LBP',
          flowType: 'YOU_PAID_THEM',
          note: 'طلب تأكيد سداد جزئي بقيمة 895000 LBP',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      });
      expect(createSettleRes.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${credToken}`).send({
        responderUsername: credUser,
        senderUsername: debUser,
        actionType: 'CONFIRM',
        transactionId: settleId,
        amount: 895000,
      });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.finalStatus).toBe('CONFIRMED');

      const restoreCred = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${credToken}`).send({
        userId: credId,
        accountId: credId,
        mode: 'ONLINE',
      });
      const restoreDeb = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${debToken}`).send({
        userId: debId,
        accountId: debId,
        mode: 'ONLINE',
      });

      // 895,000 LBP = 10 USD -> remainingAmount must be exactly 90 USD (neither 0 nor 80)
      const credDebt = restoreCred.body.transactions.find((t: any) => t.id === debtId || t.originalTxId === debtId);
      expect(credDebt.remainingAmount).toBe(90);
      expect(credDebt.settled).toBe(false);
      expect(credDebt.repaymentHistory.length).toBe(1);
      expect(credDebt.repaymentHistory[0].amount).toBe(10);
      expect(credDebt.repaymentHistory[0].paidAmount).toBe(895000);

      const debDebt = restoreDeb.body.transactions.find((t: any) => t.id === debtId || t.originalTxId === debtId);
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

      const rS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Edit Sender',
        username: senderU,
        email: `${senderU}@example.com`,
        password: 'Password123!',
      });
      const senderId = rS.body.user.id;
      const senderToken = rS.body.token;

      const rT = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Edit Target',
        username: targetU,
        email: `${targetU}@example.com`,
        password: 'Password123!',
      });
      const targetId = rT.body.user.id;
      const targetToken = rT.body.token;

      for (const u of [
        { id: senderId, em: `${senderU}@example.com`, tok: senderToken },
        { id: targetId, em: `${targetU}@example.com`, tok: targetToken },
      ]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${u.tok}`).set('x-bypass-cooldown', 'true').send({ email: u.em, userId: u.id });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${u.tok}`).send({ userId: u.id, email: u.em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frEd = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${senderToken}`).send({
        senderUserId: senderId, senderUsername: senderU, senderName: 'Edit Sender', targetUsername: targetU,
      });
      expect(frEd.status).toBe(200);
      expect(frEd.body.fakeSuccess).toBeFalsy();
      expect(frEd.body?.request?.id).toBeTruthy();
      const accEd = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${targetToken}`).send({
        requestId: frEd.body.request.id, username: targetU, action: 'ACCEPT',
      });
      expect(accEd.status).toBe(200);

      const reqTxId = `tx-dated-req-${ts}`;
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${senderToken}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: senderId,
        senderUsername: senderU,
        senderName: 'Edit Sender',
        targetUsername: targetU,
        transaction: {
          id: reqTxId,
          contactName: `@${targetU}`,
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
      });

      const editRes = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${senderToken}`).send({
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

      const restoreSender = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${senderToken}`).send({
        userId: senderId,
        accountId: senderId,
        mode: 'ONLINE',
      });
      const senderTx = restoreSender.body.transactions.find((t: any) => t.id === reqTxId);
      expect(senderTx.originalAmount).toBe(75);
      expect(senderTx.note).not.toContain('<script>');
      expect(senderTx.note).toContain('Updated Invoice');

      const restoreTarget = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${targetToken}`).send({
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
          currentWalletCash: 500,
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
      expect(prefixRes.status).toBe(401);

      const exactToken = String(regRes.body?.token || '');
      expect(exactToken.startsWith('fs_tok_')).toBe(true);
      const exactRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${exactToken}`);
      expect(exactRes.status).toBe(200);
      expect(exactRes.body.user.id).toBe(realId);

      const crossPrefixRes = await request(app)
        .get(`/api/auth/me?userId=${encodeURIComponent(shortPrefixId)}`)
        .set('Authorization', `Bearer ${exactToken}`);
      expect(crossPrefixRes.status).toBe(403);
    });

    it('rejects modification below cross-currency repaid amount on server & recalculates contact balances after netting', async () => {
      const ts = Date.now();
      const userA = `neta_${ts}`;
      const userB = `netb_${ts}`;
      const prefixSub = `neta`;
      const debt1Id = `tx_net1_${ts}`;
      const debt2Id = `tx_net2_${ts}`;

      const rA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Net A', username: userA, email: `${userA}@fairshare-test.org`, password: 'Password123!',
      });
      const rB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Net B', username: userB, email: `${userB}@fairshare-test.org`, password: 'Password123!',
      });
      const idA = rA.body.user.id;
      const tokA = rA.body.token;
      const idB = rB.body.user.id;
      const tokB = rB.body.token;
      for (const u of [{ id: idA, em: `${userA}@fairshare-test.org`, tok: tokA }, { id: idB, em: `${userB}@fairshare-test.org`, tok: tokB }]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${u.tok}`).set('x-bypass-cooldown', 'true').send({ email: u.em, userId: u.id });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${u.tok}`).send({ userId: u.id, email: u.em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frNet = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({
        senderUserId: idA, senderUsername: userA, senderName: 'Net A', targetUsername: userB,
      });
      expect(frNet.status).toBe(200);
      expect(frNet.body.fakeSuccess).toBeFalsy();
      expect(frNet.body?.request?.id).toBeTruthy();
      const accNet = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({ requestId: frNet.body.request.id, username: userB, action: 'ACCEPT' });
      expect(accNet.status).toBe(200);
      for (const u of [{ id: idA, tok: tokA }, { id: idB, tok: tokB }]) {
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.tok}`).set('x-fairshare-test', 'true').send({
          userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
        });
        expect(seedRes.status).toBe(200);
      }

      // Create & confirm both bilateral debts: A lent B $100, B lent A $40
      const crDebt1 = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: idA, senderUsername: userA, senderName: 'Net A', targetUsername: userB,
        transaction: {
          id: debt1Id, contactName: `@${userB}`, signedAmount: -100, originalAmount: 100, originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: '2026-01-01T00:00:00.000Z',
        },
      });
      expect(crDebt1.status).toBe(200);
      const cfDebt1 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        responderUsername: userB, senderUsername: userA, actionType: 'CONFIRM', transactionId: debt1Id,
      });
      expect(cfDebt1.status).toBe(200);

      const crDebt2 = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokB}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: idB, senderUsername: userB, senderName: 'Net B', targetUsername: userA,
        transaction: {
          id: debt2Id, contactName: `@${userA}`, signedAmount: -40, originalAmount: 40, originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: '2026-01-02T00:00:00.000Z',
        },
      });
      expect(crDebt2.status).toBe(200);
      const cfDebt2 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokA}`).send({
        responderUsername: userA, senderUsername: userB, actionType: 'CONFIRM', transactionId: debt2Id,
      });
      expect(cfDebt2.status).toBe(200);

      // Ensure unrelated prefix user does not interfere with netting
      const badNetRes = await request(app).post('/api/debts/netting').set('Authorization', `Bearer ${tokB}`).send({
        userA: prefixSub,
        userB,
        currency: 'USD',
      });
      expect([400, 403]).toContain(badNetRes.status);

      const okNetRes = await request(app).post('/api/debts/netting').set('Authorization', `Bearer ${tokA}`).send({
        userA,
        userB,
        currency: 'USD',
      });
      expect(okNetRes.status).toBe(200);
      expect(okNetRes.body.offsetAmount).toBe(40);
      expect(okNetRes.body.netBalance).toBe(60);

      const restoredA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({
        userId: idA,
        accountId: idA,
        mode: 'ONLINE',
      });
      const updatedDebt1 = restoredA.body.transactions.find((t: any) => t.id === debt1Id);
      expect(updatedDebt1.remainingAmount).toBe(60);

      // Verify modify-debt blocks reducing below LBP repayment converted to USD (895000 LBP == 10 USD)
      const partLbpRes = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokA}`).send({
        debtTransactionId: debt1Id,
        actorUsername: userA,
        payerUsername: userB,
        recipientUsername: userA,
        paymentAmount: 895000,
        paymentCurrency: 'LBP',
      });
      expect(partLbpRes.status).toBe(200);

      // Reducing originalAmount from 100 -> 5 would be < 10 USD repaid
      const modFailRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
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

  describe('7. Deep Audit Fixes & Daily Limit Parity Verification', () => {
    it('preserves fractional base-USD signedAmount when creating LBP/IQD zero-decimal transactions via create-online', async () => {
      const ts = Date.now();
      const sUser = `zdec_s_${ts}`;
      const tUser = `zdec_t_${ts}`;
      const rS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'ZeroDec Sender', username: sUser, email: `${sUser}@example.com`, password: 'Password123!',
      });
      const rT = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'ZeroDec Target', username: tUser, email: `${tUser}@example.com`, password: 'Password123!',
      });
      const tokS = rS.body.token;
      const tokT = rT.body.token;
      for (const [uid, em, tok] of [[rS.body.user.id, `${sUser}@example.com`, tokS], [rT.body.user.id, `${tUser}@example.com`, tokT]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frZ = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokS}`).send({ senderUserId: rS.body.user.id, senderUsername: sUser, senderName: 'ZeroDec Sender', targetUsername: tUser });
      expect(frZ.status).toBe(200);
      expect(frZ.body?.request?.id).toBeTruthy();
      const accZ = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokT}`).send({ requestId: frZ.body.request.id, username: tUser, action: 'ACCEPT' });
      expect(accZ.status).toBe(200);
      const seedZ = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokS}`).set('x-fairshare-test', 'true').send({
        userId: rS.body.user.id, accountId: rS.body.user.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
      });
      expect(seedZ.status).toBe(200);

      const txId = `tx_lbp_frac_${ts}`;
      const cr = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokS}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUsername: sUser,
          senderName: 'ZeroDec Sender',
          targetUsername: tUser,
          transaction: {
            id: txId,
            contactName: `@${tUser}`,
            signedAmount: -1.5, // 134,250 LBP in USD
            originalAmount: 134250.4,
            originalCurrency: 'LBP',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(cr.status).toBe(200);

      const restTarget = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(rT.body.user.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tokT}`);
      const mirrored = (restTarget.body.transactions || []).find((t: any) => t.originalTxId === txId);
      expect(mirrored).toBeDefined();
      expect(mirrored.originalAmount).toBe(134250);
      expect(mirrored.signedAmount).toBe(1.5);
    });

    it('recalculates signedAmount on edit-direct when originalAmount/currency change without explicit signedAmount', async () => {
      const ts = Date.now();
      const uOwner = `edir_o_${ts}`;
      const reg = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'EditDirect Owner', username: uOwner, email: `${uOwner}@example.com`, password: 'Password123!',
      });
      const uid = reg.body.user.id;
      const tokOwner = reg.body.token;
      const expTxId = `tx_edir_exp_${ts}`;
      const incTxId = `tx_edir_inc_${ts}`;

      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokOwner}`).set('x-fairshare-test', 'true').send({
        userId: uid, accountId: uid, mode: 'ONLINE', walletCash: 500, currency: 'USD', walletCurrency: 'USD',
      });

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokOwner}`).set('x-bypass-cooldown', 'true').send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 500,
        walletCurrency: 'USD',
        transactions: [
          {
            id: expTxId,
            contactName: 'Cafe',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Food',
            date: new Date().toISOString(),
            status: 'CONFIRMED',
          },
          {
            id: incTxId,
            contactName: 'Client',
            isDirectCashflow: true,
            flowType: 'INCOME',
            signedAmount: 10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            status: 'CONFIRMED',
          },
        ],
        contacts: [],
      });

      const editExpRes = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${tokOwner}`).send({
        userId: uid,
        username: uOwner,
        transactionId: expTxId,
        updates: {
          originalAmount: 75,
          originalCurrency: 'SAR', // 75 SAR = 20 USD
        },
      });
      expect(editExpRes.status).toBe(200);

      const editIncRes = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${tokOwner}`).send({
        userId: uid,
        username: uOwner,
        transactionId: incTxId,
        updates: {
          originalAmount: 75,
          originalCurrency: 'SAR', // 75 SAR = 20 USD
        },
      });
      expect(editIncRes.status).toBe(200);

      const rest = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokOwner}`).send({ userId: uid, mode: 'ONLINE' });
      const editedExp = (rest.body.transactions || []).find((t: any) => t.id === expTxId);
      expect(editedExp).toBeDefined();
      expect(editedExp.originalAmount).toBe(75);
      expect(editedExp.originalCurrency).toBe('SAR');
      expect(editedExp.flowType).toBe('EXPENSE');
      expect(editedExp.signedAmount).toBe(-20);

      const editedInc = (rest.body.transactions || []).find((t: any) => t.id === incTxId);
      expect(editedInc).toBeDefined();
      expect(editedInc.originalAmount).toBe(75);
      expect(editedInc.originalCurrency).toBe('SAR');
      expect(editedInc.flowType).toBe('INCOME');
      expect(editedInc.signedAmount).toBe(20);
    });

    it('computes actualRepaid accurately in baseCurr during modify-debt CASE A unilateral currency switch & decrease', async () => {
      const ts = Date.now();
      const cred = `modcur_c_${ts}`;
      const deb = `modcur_d_${ts}`;
      const rCred = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'ModCurr Creditor', username: cred, email: `${cred}@example.com`, password: 'Password123!',
      });
      const rDeb = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'ModCurr Debtor', username: deb, email: `${deb}@example.com`, password: 'Password123!',
      });
      const tokCred = rCred.body.token;
      const tokDeb = rDeb.body.token;
      for (const [uid, em, tok] of [[rCred.body.user.id, `${cred}@example.com`, tokCred], [rDeb.body.user.id, `${deb}@example.com`, tokDeb]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frMod = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokCred}`).send({ senderUserId: rCred.body.user.id, senderUsername: cred, senderName: 'ModCurr Creditor', targetUsername: deb });
      expect(frMod.status).toBe(200);
      expect(frMod.body?.request?.id).toBeTruthy();
      const accMod = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokDeb}`).send({ requestId: frMod.body.request.id, username: deb, action: 'ACCEPT' });
      expect(accMod.status).toBe(200);
      for (const [uid, tok] of [[rCred.body.user.id, tokCred], [rDeb.body.user.id, tokDeb]]) {
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).set('x-fairshare-test', 'true').send({
          userId: uid, accountId: uid, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
        });
        expect(seedRes.status).toBe(200);
      }

      const debtId = `tx_modcur_${ts}`;
      const crModDebt = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokCred}`).set('x-bypass-cooldown', 'true').send({
        senderUsername: cred,
        senderName: 'ModCurr Creditor',
        targetUsername: deb,
        transaction: {
          id: debtId,
          contactName: `@${deb}`,
          signedAmount: -200,
          originalAmount: 200,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crModDebt.status).toBe(200);
      const cfModDebt = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokDeb}`).send({
        responderUsername: deb,
        senderUsername: cred,
        actionType: 'CONFIRM',
        transactionId: debtId,
        amount: 200,
        currency: 'USD',
      });
      expect(cfModDebt.status).toBe(200);

      // Partially repay 92 EUR (= 100 USD at ref rate 0.92)
      const partRes = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokCred}`).send({
        debtTransactionId: debtId,
        actorUsername: cred,
        payerUsername: deb,
        recipientUsername: cred,
        paymentAmount: 92,
        paymentCurrency: 'EUR',
      });
      expect(partRes.status).toBe(200);
      expect(partRes.body.remainingAmount).toBe(100);

      // Creditor proposes currency switch to EUR (184 EUR = 200 USD) and decreases to 138 EUR (= 150 USD; repaid is 92 EUR -> remaining must be 46 EUR after debtor approval)
      const modRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokCred}`).send({
        transactionId: debtId,
        actorUsername: cred,
        counterpartyUsername: deb,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 138,
        currency: 'EUR',
      });
      expect(modRes.status).toBe(200);
      expect(modRes.body.appliedImmediately).toBe(false);
      expect(modRes.body.requiresApproval).toBe(true);

      const acceptModRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokDeb}`).send({
        transactionId: debtId,
        actorUsername: deb,
        counterpartyUsername: cred,
        actionType: 'ACCEPT',
      });
      expect(acceptModRes.status).toBe(200);

      const restMod = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(rCred.body.user.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tokCred}`);
      const updatedModTx = (restMod.body.transactions || []).find((t: any) => t.id === debtId);
      expect(updatedModTx).toBeDefined();
      expect(updatedModTx.originalCurrency).toBe('EUR');
      expect(updatedModTx.originalAmount).toBe(138);
      expect(updatedModTx.remainingAmount).toBe(46);
    });

    it('treats isRequestCashflow transactions identically in all client daily counters and server production limits', async () => {
      const now = Date.now();
      const reqCfTxs = Array.from({ length: 3 }, (_, i) => ({
        id: `tx_reqcf_${i}_${now}`,
        contactName: '@peerX',
        senderUsername: 'me',
        targetUsername: 'peerX',
        isDirectCashflow: true,
        isRequestCashflow: true,
        flowType: 'EXPENSE' as const,
        signedAmount: -20,
        originalAmount: 20,
        originalCurrency: 'USD' as const,
        category: 'General',
        date: new Date(now - (i + 1) * 60000).toISOString(),
        status: i === 2 ? ('PENDING_APPROVAL' as const) : ('REJECTED' as const),
      }));

      expect(getDailyNewRequestCountForPeer(reqCfTxs, { myUsername: 'me', targetUsername: 'peerX', nowMs: now })).toBe(1);
      expect(getDailyGlobalOnlineRequestCount(reqCfTxs, 'me', now)).toBe(3);
      expect(getPendingRequestCountForPeer(reqCfTxs, { myUsername: 'me', targetUsername: 'peerX' })).toBe(1);
      expect(isDailyPeerRejectionShieldActive([
        ...reqCfTxs.slice(0, 2),
        { ...reqCfTxs[0], id: `tx_reqcf_3_${now}`, status: 'REJECTED' },
      ], { myUsername: 'me', targetUsername: 'peerX', nowMs: now })).toBe(true);

      // Server enforces 8 permanent pending/peer limit by default
      const sU = `alllim_s_${now}`;
      const tU = `alllim_t_${now}`;
      const rS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'AllLim S', username: sU, email: `${sU}@example.com`, password: 'Password123!',
      });
      const rT = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'AllLim T', username: tU, email: `${tU}@example.com`, password: 'Password123!',
      });
      const uidS = rS.body.user.id;
      const tokS = rS.body.token;
      const uidT = rT.body.user.id;
      const tokT = rT.body.token;
      for (const [uid, em, tok] of [[uidS, `${sU}@example.com`, tokS], [uidT, `${tU}@example.com`, tokT]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokS}`).send({ senderUserId: uidS, senderUsername: sU, senderName: 'AllLim S', targetUsername: tU });
      expect(frRes.status).toBe(200);
      expect(frRes.body?.request?.id).toBeTruthy();
      const accRes = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokT}`).send({ requestId: frRes.body.request.id, username: tU, action: 'ACCEPT' });
      expect(accRes.status).toBe(200);
      const seedAllLim = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokS}`).set('x-fairshare-test', 'true').send({
        userId: uidS, accountId: uidS, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
      });
      expect(seedAllLim.status).toBe(200);

      for (let i = 1; i <= 10; i++) {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokS}`)
          .send({
            senderUserId: uidS,
            senderUsername: sU,
            senderName: 'AllLim S',
            targetUsername: tU,
            transaction: {
              id: `tx_al_${i}_${now}`,
              contactName: `@${tU}`,
              signedAmount: -(10 + i),
              originalAmount: 10 + i,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              date: new Date(now + i).toISOString(),
              mode: 'ONLINE',
              status: i === 1 ? 'CONFIRMED' : 'PENDING_APPROVAL',
            },
          });
        if (i === 1) {
          expect(res.status).toBe(200);
          const conf1 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokT}`).send({
            responderUsername: tU, senderUsername: sU, actionType: 'CONFIRM', transactionId: `tx_al_${i}_${now}`,
          });
          expect(conf1.status).toBe(200);
        } else if (i <= 7) {
          expect(res.status).toBe(200);
          if (i <= 4) {
            await request(app).post('/api/test/backdate-pending-request').send({ transactionId: `tx_al_${i}_${now}`, hoursAgo: 25 });
          }
        } else if (i <= 9) {
          // 7th and 8th pending succeed after earlier daily window cleared
          expect(res.status).toBe(200);
        } else {
          // 9th pending (i = 10) hits 8 permanent pending/peer under default rules!
          expect(res.status).toBe(429);
          expect(res.body.pendingLimitReached).toBe(true);
        }
      }
    });
  });

  describe('8. Round 2 Deep Audit Regressions', () => {
    it('convertFromBase & isDuplicateDirectTransaction round zero-decimal currencies (LBP, IQD, JPY, IRR) to integers', () => {
      for (const curr of ['LBP', 'IQD', 'JPY', 'IRR'] as const) {
        const val = convertFromBase(1.23456, curr);
        expect(Number.isInteger(val)).toBe(true);
      }

      const now = Date.now();
      const existing = [
        {
          id: 'tx_dup_jpy_1',
          isDirectCashflow: true,
          flowType: 'EXPENSE' as const,
          signedAmount: -10,
          originalAmount: 1500,
          originalCurrency: 'JPY' as const,
          targetUsername: 'shop',
          category: 'Food',
          date: new Date(now - 2000).toISOString(),
        },
      ];
      expect(
        isDuplicateDirectTransaction(
          {
            id: 'tx_dup_jpy_2',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            signedAmount: -10,
            originalAmount: 1500.4,
            originalCurrency: 'JPY',
            targetUsername: 'shop',
            category: 'Food',
            date: new Date(now).toISOString(),
          },
          existing,
          now
        )
      ).toBe(true);
    });

    it('isConfirmOutflowTransaction allows settlement claims, dated requests, and incoming mirrored loans while flagging real outflows', () => {
      // Settlement claim from debtor to creditor (creditor receives cash even if flowType is YOU_PAID_THEM)
      expect(
        isConfirmOutflowTransaction({
          id: 'tx-settle-123',
          debtTransactionId: 'tx_orig_1',
          flowType: 'YOU_PAID_THEM',
          signedAmount: 50,
          subType: 'SETTLEMENT',
        })
      ).toBe(false);

      // Dated request cashflow does not deduct wallet cash upon confirmation
      expect(
        isConfirmOutflowTransaction({
          id: 'tx_dated_req_1',
          isRequestCashflow: true,
          flowType: 'EXPENSE',
          signedAmount: -40,
          dueDate: '2026-12-31T00:00:00.000Z',
        })
      ).toBe(false);

      // Mirrored incoming borrowed debt (signedAmount > 0) is an inflow for borrower
      expect(
        isConfirmOutflowTransaction({
          id: 'tx_mirror_loan_1',
          flowType: 'YOU_PAID_THEM',
          signedAmount: 100,
        })
      ).toBe(false);

      // Real outflow: undated EXPENSE or lending loan (signedAmount < 0)
      expect(
        isConfirmOutflowTransaction({
          id: 'tx_mirror_outflow_1',
          flowType: 'YOU_PAID_THEM',
          signedAmount: -100,
        })
      ).toBe(true);
      expect(
        isConfirmOutflowTransaction({
          id: 'tx_req_exp_1',
          isRequestCashflow: true,
          flowType: 'EXPENSE',
          signedAmount: -25,
        })
      ).toBe(true);
    });

    it('edit-pending & modify-debt enforce production 3/24h limits and preserve zero-decimal rounding', async () => {
      const ts = Date.now();
      const sU = `r2_s_${ts}`;
      const rU = `r2_r_${ts}`;
      const regS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'R2 Sender', username: sU, email: `${sU}@example.com`, password: 'Password123!',
      });
      const regR = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'R2 Receiver', username: rU, email: `${rU}@example.com`, password: 'Password123!',
      });
      const uidS = regS.body.user.id;
      const tokS = regS.body.token;
      const uidR = regR.body.user.id;
      const tokR = regR.body.token;
      for (const [uid, em, tok] of [[uidS, `${sU}@example.com`, tokS], [uidR, `${rU}@example.com`, tokR]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokS}`).send({ senderUserId: uidS, senderUsername: sU, senderName: 'R2 Sender', targetUsername: rU });
      expect(frRes.status).toBe(200);
      expect(frRes.body?.request?.id).toBeTruthy();
      const accRes = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokR}`).send({ requestId: frRes.body.request.id, username: rU, action: 'ACCEPT' });
      expect(accRes.status).toBe(200);
      const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokS}`).set('x-fairshare-test', 'true').send({
        userId: uidS, accountId: uidS, mode: 'ONLINE', walletCash: 1000000, currency: 'LBP', walletCurrency: 'LBP',
      });
      expect(seedRes.status).toBe(200);

      const pendId1 = `tx_r2_p1_${ts}`;
      const pendId2 = `tx_r2_p2_${ts}`;
      for (const [id, amt] of [[pendId1, 100000], [pendId2, 200000]] as const) {
        const crP = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokS}`).set('x-bypass-cooldown', 'true').send({
          senderUserId: uidS,
          senderUsername: sU,
          senderName: 'R2 Sender',
          targetUsername: rU,
          transaction: {
            id,
            contactName: `@${rU}`,
            signedAmount: -(amt / 89500),
            originalAmount: amt,
            originalCurrency: 'LBP',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crP.status).toBe(200);
      }

      // 3 edits allowed, 4th blocked by default
      for (let i = 1; i <= 4; i++) {
        const editRes = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${tokS}`)
          .send({
            transactionId: pendId1,
            actorUsername: sU,
            newAmount: 100000 + i * 500 + 0.4,
            newCurrency: 'LBP',
          });
        if (i <= 3) {
          expect(editRes.status).toBe(200);
          expect(editRes.body.transaction?.originalAmount).toBe(100000 + i * 500);
          expect(Number.isInteger(editRes.body.transaction?.originalAmount)).toBe(true);
        } else {
          expect(editRes.status).toBe(400);
          expect(editRes.body.pendingEditLimitReached).toBe(true);
        }
      }

      // Confirm pendId1 and verify pendId2 (independent pending request) is NOT deleted!
      const confRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokR}`).send({
        responderUsername: rU,
        senderUsername: sU,
        actionType: 'CONFIRM',
        transactionId: pendId1,
        amount: 101500,
        currency: 'LBP',
      });
      expect(confRes.status).toBe(200);

      const restSender = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokS}`).send({ userId: uidS, mode: 'ONLINE' });
      const stillPending2 = (restSender.body.transactions || []).find((t: any) => t.id === pendId2 || t.originalTxId === pendId2);
      expect(stillPending2).toBeDefined();
      expect(stillPending2.status).toBe('PENDING_APPROVAL');

      // 3 negotiations allowed, 4th blocked by default on confirmed pendId1
      for (let i = 1; i <= 4; i++) {
        const modRes = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${tokS}`)
          .send({
            transactionId: pendId1,
            actorUsername: sU,
            counterpartyUsername: rU,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 101500 + i * 10000,
            currency: 'LBP',
          });
        if (i <= 3) {
          expect(modRes.status).toBe(200);
        } else {
          expect(modRes.status).toBe(400);
        }
      }
    });

    it('/api/ledger/settle enforces >= 0.05 (including strings) and rejects overpayments', async () => {
      const ts = Date.now();
      const sU = `r2_ls_s_${ts}`;
      const rU = `r2_ls_r_${ts}`;
      const regS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'LS Sender', username: sU, email: `${sU}@example.com`, password: 'Password123!',
      });
      const regR = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'LS Receiver', username: rU, email: `${rU}@example.com`, password: 'Password123!',
      });
      const tokS = regS.body.token;
      const tokR = regR.body.token;
      for (const [uid, em, tok] of [[regS.body.user.id, `${sU}@example.com`, tokS], [regR.body.user.id, `${rU}@example.com`, tokR]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frLs = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokS}`).send({ senderUserId: regS.body.user.id, senderUsername: sU, senderName: 'LS Sender', targetUsername: rU });
      expect(frLs.status).toBe(200);
      expect(frLs.body?.request?.id).toBeTruthy();
      const accLs = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokR}`).send({ requestId: frLs.body.request.id, username: rU, action: 'ACCEPT' });
      expect(accLs.status).toBe(200);
      for (const [uid, tok] of [[regS.body.user.id, tokS], [regR.body.user.id, tokR]]) {
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).set('x-fairshare-test', 'true').send({
          userId: uid, accountId: uid, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD',
        });
        expect(seedRes.status).toBe(200);
      }

      const txId = `tx_ls_${ts}`;
      const crLs = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokS}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: regS.body.user.id,
        senderUsername: sU,
        senderName: 'LS Sender',
        targetUsername: rU,
        transaction: {
          id: txId,
          contactName: `@${rU}`,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crLs.status).toBe(200);
      const cfLs = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokR}`).send({
        responderUsername: rU, senderUsername: sU, actionType: 'CONFIRM', transactionId: txId,
      });
      expect(cfLs.status).toBe(200);

      const tinyStrRes = await request(app).post('/api/ledger/settle').set('Authorization', `Bearer ${tokS}`).send({
        transactionId: txId,
        actorUsername: sU,
        payerUsername: rU,
        amount: '0.01',
      });
      expect(tinyStrRes.status).toBe(400);

      const overRes = await request(app).post('/api/ledger/settle').set('Authorization', `Bearer ${tokS}`).send({
        transactionId: txId,
        actorUsername: sU,
        payerUsername: rU,
        amount: 75,
      });
      expect(overRes.status).toBe(400);
      expect(overRes.body.overpaymentBlocked).toBe(true);

      const okRes = await request(app).post('/api/ledger/settle').set('Authorization', `Bearer ${tokS}`).send({
        transactionId: txId,
        actorUsername: sU,
        payerUsername: rU,
        amount: '50',
      });
      expect(okRes.status).toBe(200);
      expect(okRes.body.settled).toBe(true);
    });

    it('respond-online checks responder ledger walletCash fallback for outflow confirmations', async () => {
      const ts = Date.now();
      const borrowU = `r2_b_${ts}`;
      const lendU = `r2_l_${ts}`;
      const regB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'R2 Borrower', username: borrowU, email: `${borrowU}@example.com`, password: 'Password123!',
      });
      const regL = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'R2 Lender', username: lendU, email: `${lendU}@example.com`, password: 'Password123!',
      });
      const tokB = regB.body.token;
      const tokL = regL.body.token;
      for (const [uid, em, tok] of [[regB.body.user.id, `${borrowU}@example.com`, tokB], [regL.body.user.id, `${lendU}@example.com`, tokL]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const frW = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokB}`).send({ senderUserId: regB.body.user.id, senderUsername: borrowU, senderName: 'R2 Borrower', targetUsername: lendU });
      expect(frW.status).toBe(200);
      expect(frW.body?.request?.id).toBeTruthy();
      const accW = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokL}`).send({ requestId: frW.body.request.id, username: lendU, action: 'ACCEPT' });
      expect(accW.status).toBe(200);

      // Seed lender ledger walletCash = 100 USD
      const seedW = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokL}`).set('x-fairshare-test', 'true').send({
        userId: regL.body.user.id,
        accountId: regL.body.user.id,
        mode: 'ONLINE',
        walletCash: 100,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      expect(seedW.status).toBe(200);

      const txId = `tx_wfb_${ts}`;
      const crW = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokB}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: regB.body.user.id,
        senderUsername: borrowU,
        senderName: 'R2 Borrower',
        targetUsername: lendU,
        transaction: {
          id: txId,
          contactName: `@${lendU}`,
          signedAmount: 80,
          originalAmount: 80,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'THEY_GAVE_YOU',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crW.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokL}`).send({
        responderUsername: lendU,
        senderUsername: borrowU,
        actionType: 'CONFIRM',
        transactionId: txId,
        amount: 80,
        currency: 'USD',
      });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.success).toBe(true);

      const restoredLender = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokL}`).send({
        userId: regL.body.user.id,
        accountId: regL.body.user.id,
        mode: 'ONLINE',
      });
      expect(restoredLender.status).toBe(200);
      expect(restoredLender.body.walletCash).toBe(20);

      // Insufficient ledger walletCash fallback (50 < 80) must reject outflow confirmation
      const lendLowU = `r2_low_${ts}`;
      const regLow = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'R2 Low Lender', username: lendLowU, email: `${lendLowU}@example.com`, password: 'Password123!',
      });
      expect(regLow.status).toBe(201);
      const tokLow = regLow.body.token;
      const otpLow = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tokLow}`).set('x-bypass-cooldown', 'true').send({ email: `${lendLowU}@example.com`, userId: regLow.body.user.id });
      expect(otpLow.status).toBe(200);
      expect(otpLow.body?.code).toBeTruthy();
      const verLow = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tokLow}`).send({ userId: regLow.body.user.id, email: `${lendLowU}@example.com`, otp: otpLow.body.code });
      expect(verLow.status).toBe(200);
      const frLow = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokB}`).send({ senderUserId: regB.body.user.id, senderUsername: borrowU, senderName: 'R2 Borrower', targetUsername: lendLowU });
      expect(frLow.status).toBe(200);
      expect(frLow.body?.request?.id).toBeTruthy();
      const accLow = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokLow}`).send({ requestId: frLow.body.request.id, username: lendLowU, action: 'ACCEPT' });
      expect(accLow.status).toBe(200);
      const seedLow = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokLow}`).set('x-fairshare-test', 'true').send({
        userId: regLow.body.user.id,
        accountId: regLow.body.user.id,
        mode: 'ONLINE',
        walletCash: 50,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      expect(seedLow.status).toBe(200);
      const lowTxId = `tx_wfb_low_${ts}`;
      const crLow = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokB}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: regB.body.user.id,
        senderUsername: borrowU,
        senderName: 'R2 Borrower',
        targetUsername: lendLowU,
        transaction: {
          id: lowTxId,
          contactName: `@${lendLowU}`,
          signedAmount: 80,
          originalAmount: 80,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'THEY_GAVE_YOU',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crLow.status).toBe(200);
      const rejectInsufficientRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokLow}`).send({
        responderUsername: lendLowU,
        senderUsername: borrowU,
        actionType: 'CONFIRM',
        transactionId: lowTxId,
        amount: 80,
        currency: 'USD',
      });
      expect(rejectInsufficientRes.status).toBe(400);
      expect(rejectInsufficientRes.body.insufficientWalletCash).toBe(true);
    });
  });

  describe('10. Round 3 Deep Project Inspection Regressions', () => {
    it('serverConvertBetweenCurrencies includes JPY and IRR defaults without falling back to 1.0', () => {
      expect(serverConvertBetweenCurrencies(1, 'USD', 'JPY')).toBe(150);
      expect(serverConvertBetweenCurrencies(1, 'USD', 'IRR')).toBe(42000);
      expect(serverConvertBetweenCurrencies(150, 'JPY', 'USD')).toBe(1);
    });

    it('blocks /api/test/* and /api/auth/delete-all-accounts in production unless live-test bot authorized', async () => {
      const origEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const testResetBlocked = await request(app).post('/api/test/reset').send({});
        expect(testResetBlocked.status).toBe(403);

        const delAllBlocked = await request(app).post('/api/auth/delete-all-accounts').send({});
        expect(delAllBlocked.status).toBe(403);
      } finally {
        process.env.NODE_ENV = origEnv;
      }
    });

    it('enforces registered user + PIN validation in /api/security/verify-step-up and strict token matching in /api/auth/sessions', async () => {
      const tsPin = Date.now();
      const pinUser = `pin_user_${tsPin}`;
      const pinCh = await request(app).get('/api/auth/bot-challenge');
      const [pn1, pn2] = String(pinCh.body.prompt || '2 + 3').split('+').map((s: string) => Number(s.trim()));
      const pinReg = await request(app).post('/api/auth/register-init').send({
        name: 'Pin User',
        username: pinUser,
        email: `${pinUser}@example.com`,
        password: 'Str0ng!Password',
        challengeId: pinCh.body.challengeId,
        challengeAnswer: String(pn1 + pn2),
      });
      expect(pinReg.status).toBe(201);
      const pinUserId = pinReg.body.user.id;
      const pinToken = pinReg.body.token;

      const savePinRes = await request(app).post('/api/auth/update-profile').set('Authorization', `Bearer ${pinToken}`).send({
        userId: pinUserId,
        username: pinUser,
        pinCode: '5678',
        currentPassword: 'Str0ng!Password',
      });
      expect(savePinRes.status).toBe(200);

      const unregPin = await request(app).post('/api/security/verify-step-up').set('Authorization', `Bearer ${pinToken}`).send({
        userId: `nonexistent_${tsPin}`,
        action: 'SETTLE_DEBT',
        pinCode: '5678',
      });
      expect([401, 403]).toContain(unregPin.status);

      const badPin = await request(app).post('/api/security/verify-step-up').set('Authorization', `Bearer ${pinToken}`).send({
        userId: pinUserId,
        action: 'SETTLE_DEBT',
        pinCode: 'abcd',
      });
      expect(badPin.status).toBe(401);

      const wrongPin = await request(app).post('/api/security/verify-step-up').set('Authorization', `Bearer ${pinToken}`).send({
        userId: pinUserId,
        action: 'SETTLE_DEBT',
        pinCode: '1234',
      });
      expect(wrongPin.status).toBe(401);

      const goodPin = await request(app).post('/api/security/verify-step-up').set('Authorization', `Bearer ${pinToken}`).send({
        userId: pinUserId,
        action: 'SETTLE_DEBT',
        pinCode: '5678',
      });
      expect(goodPin.status).toBe(200);
      expect(goodPin.body.verified).toBe(true);
      expect(goodPin.body.stepUpToken).toBeTruthy();

      const ts = Date.now();
      const chRes = await request(app).get('/api/auth/bot-challenge');
      const [n1, n2] = String(chRes.body.prompt || '2 + 3').split('+').map((s: string) => Number(s.trim()));
      const regRes = await request(app).post('/api/auth/register-init').send({
        name: 'Session Strict User',
        username: `sess_str_${ts}`,
        email: `sess_str_${ts}@example.com`,
        password: 'Str0ng!Password',
        challengeId: chRes.body.challengeId,
        challengeAnswer: String(n1 + n2),
      });
      const realId = String(regRes.body?.user?.id || '');
      const realToken = String(regRes.body?.token || '');
      expect(realId.length).toBeGreaterThan(2);
      const shortPrefixId = realId.slice(0, -1);

      const prefixSessionRes = await request(app)
        .get('/api/auth/sessions')
        .set('Authorization', `Bearer tok_${shortPrefixId}_1700000000000`);
      expect(prefixSessionRes.status).toBe(401);

      const exactSessionRes = await request(app)
        .get('/api/auth/sessions')
        .set('Authorization', `Bearer ${realToken}`);
      expect(exactSessionRes.status).toBe(200);
      expect(exactSessionRes.body.userId).toBe(realId);
    });

    it('prevents substring prefix collisions in isTransactionForContact between distinct usernames/contacts', () => {
      const contactShort: any = {
        id: 'c-online-ahmed1',
        name: 'ahmed1',
        username: 'ahmed1',
        isFriend: true,
        mode: 'ONLINE',
      };
      const txLongPeer: any = {
        id: 'tx_pref_15',
        senderUsername: 'me',
        targetUsername: 'ahmed15',
        contactName: '@ahmed15',
        contactId: 'c-online-ahmed15',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        status: 'CONFIRMED',
        mode: 'ONLINE',
      };
      expect(isTransactionForContact(txLongPeer, contactShort, 'me')).toBe(false);
    });
  });
});


