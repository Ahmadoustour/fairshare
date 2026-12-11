import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { app, sanitizeSafeText, SERVER_CURRENCY_RATES_FROM_USD } from '../api/index.ts';
import {
  CURRENCY_CONFIG,
  convertToBase,
  convertFromBase,
  convertBetweenCurrencies,
} from '../src/utils/currencyRates';
import { parseSignedAmount } from '../src/utils/smartParser';
import { buildSafePreDeleteBackupPayload } from '../src/utils/safeExport';
import {
  isBiometricsAvailable,
  registerBiometricCredential,
  performWebAuthnAssertion,
  signBiometricChallenge,
  promptBiometricAuth,
} from '../src/utils/biometrics';
import { CurrencyCode } from '../src/types';

function createMockIndexedDBForBiometrics() {
  const stores = new Map<string, Map<string, any>>();
  return {
    open: (name: string) => {
      const req: any = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const isNew = !stores.has(name);
        if (isNew) stores.set(name, new Map());
        const storeData = stores.get(name)!;
        const dbObj: any = {
          objectStoreNames: { contains: () => !isNew },
          createObjectStore: () => ({}),
          transaction: () => {
            const tx: any = {
              oncomplete: null,
              onerror: null,
              objectStore: () => ({
                get: (k: string) => {
                  const getReq: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    getReq.result = storeData.get(k);
                    getReq.onsuccess?.();
                  });
                  return getReq;
                },
                put: (val: any) => {
                  const k = val?.id;
                  if (k !== undefined) storeData.set(k, val);
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                  return {};
                },
              }),
            };
            return tx;
          },
          close: () => {},
        };
        req.result = dbObj;
        if (isNew && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded();
        }
        req.onsuccess?.();
      });
      return req;
    },
  };
}

async function solveBotChallenge(ua = 'Mozilla/5.0 FairShare-AuditRemediation', extraHeaders?: Record<string, string>) {
  let chReq = request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) chReq = chReq.set(k, v);
  }
  const ch = await chReq;
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));

  let vrReq = request(app).post('/api/auth/verify-bot-challenge').set('User-Agent', ua);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) vrReq = vrReq.set(k, v);
  }
  const vr = await vrReq.send({
    challengeId: ch.body.challengeId,
    answer: String(a + b),
    telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
  });
  return vr;
}

async function registerVerifiedUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const ua = 'Mozilla/5.0 FairShare-AuditRemediation';

  const vr = await solveBotChallenge(ua);
  expect(vr.status).toBe(200);

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', ua)
    .send({
      name: `User ${username}`,
      username,
      email,
      password,
      botToken: vr.body.token,
    });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpRes = await request(app)
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email, username });
  expect(otpRes.status).toBe(200);

  const confRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email, otp: otpRes.body.code });
  expect(confRes.status).toBe(200);

  return { user, token, username, email, password };
}

describe('Audit Remediation & Parity Fixes Verification', () => {
  const seed = Date.now() % 1000000;

  it('enforces exact 17-currency client/server rate parity, 6-decimal convertToBase precision, and smartParser coverage', () => {
    const expected: CurrencyCode[] = [
      'USD', 'SAR', 'AED', 'QAR', 'KWD', 'JOD', 'LBP', 'EUR', 'GBP',
      'EGP', 'TRY', 'INR', 'CAD', 'AUD', 'IQD', 'JPY', 'IRR',
    ];
    expect(Object.keys(CURRENCY_CONFIG).sort()).toEqual([...expected].sort());
    expect(Object.keys(SERVER_CURRENCY_RATES_FROM_USD).sort()).toEqual([...expected].sort());

    for (const code of expected) {
      expect(CURRENCY_CONFIG[code]).toBeDefined();
      expect(CURRENCY_CONFIG[code].rateFromUSD).toBeGreaterThan(0);
      expect(CURRENCY_CONFIG[code].rateFromUSD).toBe(SERVER_CURRENCY_RATES_FROM_USD[code]);
    }

    // 6-decimal precision prevents small zero-decimal / non-USD amounts from collapsing to 0.00
    expect(convertToBase(1, 'LBP')).toBe(0.000011);
    expect(convertToBase(448, 'LBP')).toBe(0.005006);
    expect(convertToBase(100, 'LBP')).toBe(0.001117);
    expect(convertToBase(1, 'IRR')).toBe(0.000024);
    expect(convertToBase(1, 'IQD')).toBe(0.000763);
    expect(convertToBase(1, 'JPY')).toBe(0.006667);
    expect(convertToBase(0.05, 'INR')).toBe(0.000599);

    for (const zCurr of ['LBP', 'IRR', 'JPY', 'IQD'] as CurrencyCode[]) {
      expect(convertToBase(0, zCurr)).toBe(0);
      expect(convertFromBase(1, zCurr)).toBe(Math.round(CURRENCY_CONFIG[zCurr].rateFromUSD));
    }

    expect(convertBetweenCurrencies(100, 'USD', 'QAR')).toBe(364);
    expect(convertBetweenCurrencies(10, 'USD', 'KWD')).toBe(3.07);
    expect(convertBetweenCurrencies(10, 'USD', 'JOD')).toBe(7.09);

    // smartParser cleanly parses all 17 currencies & Arabic tokens
    const parserCases: Array<[string, number]> = [
      ['100 USD', 100],
      ['50 SAR', 50],
      ['75 AED', 75],
      ['100 QAR', 100],
      ['-25.5 KWD', -25.5],
      ['+12 JOD', 12],
      ['1000 LBP', 1000],
      ['45 EUR', 45],
      ['30 GBP', 30],
      ['200 EGP', 200],
      ['350 TRY', 350],
      ['120 INR', 120],
      ['60 CAD', 60],
      ['80 AUD', 80],
      ['2500 IQD', 2500],
      ['5000 JPY', 5000],
      ['10000 IRR', 10000],
      ['50000 ريال إيراني', 50000],
      ['15 ر.ق', 15],
      ['15 د.ك', 15],
      ['15 د.أ', 15],
      ['2500 د.ع', 2500],
      ['99 ر.س', 99],
      ['88 د.إ', 88],
      ['5000 ل.ل', 5000],
      ['120 ج.م', 120],
    ];
    for (const [raw, expectedAmt] of parserCases) {
      expect(parseSignedAmount(raw)).toEqual(expect.objectContaining({ isValid: true, amount: expectedAmt }));
    }
  });

  it('includes normalized walletCurrency in buildSafePreDeleteBackupPayload, strips sensitive fields, and wires AccountSecurityView', () => {
    const payload = buildSafePreDeleteBackupPayload(
      { id: 'u1', name: 'Test', username: 'tester', mode: 'ONLINE', isCurrent: true, pinCode: '1234', passwordHash: 'secret' } as any,
      125000,
      [{ id: 'c1', name: 'Friend', isFriend: true, createdAt: '2026-01-01T00:00:00.000Z' } as any],
      [
        {
          id: 'tx1',
          contactName: 'Old',
          originalAmount: 1000,
          originalCurrency: 'LBP',
          signedAmount: -0.011173,
          settled: false,
          isDeletedPeerSnapshot: true,
          deletedPeerUsername: '@gone',
          note: '[من @gone] Coffee split',
        } as any,
      ],
      true,
      'qar'
    );
    expect(payload.format).toBe('FAIRSHARE_USER_BACKUP_V1');
    expect(payload.walletCurrency).toBe('QAR');
    expect(payload.walletCash).toBe(125000);
    expect((payload.account as any).pinCode).toBeUndefined();
    expect((payload.account as any).passwordHash).toBeUndefined();
    expect(payload.transactions[0].contactName).toContain('@gone');
    expect(payload.transactions[0].note).toBe('Coffee split');

    expect(buildSafePreDeleteBackupPayload(null, 50, [], [], true).walletCurrency).toBe('USD');
    expect(buildSafePreDeleteBackupPayload(null, 50, [], [], false, '').walletCurrency).toBe('USD');
    expect(buildSafePreDeleteBackupPayload(null, 50, [], [], false, 'lbp').walletCurrency).toBe('LBP');

    const safeExportSrc = fs.readFileSync(path.join(process.cwd(), 'src/utils/safeExport.ts'), 'utf8');
    expect(safeExportSrc).toMatch(/exportWalletSettings\?\.walletCurrency\s*\|\|\s*exportWalletSettings\?\.currency\s*\|\|\s*'USD'/);
    expect(safeExportSrc).toMatch(/buildSafePreDeleteBackupPayload\([\s\S]*exportWalletCurrency/);
    const accountSecSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AccountSecurityView.tsx'), 'utf8');
    expect(accountSecSrc).toMatch(/buildAccountPreDeleteBackupPayload\(/);
  });

  it('iteratively strips nested XSS/protocol vectors in sanitizeSafeText and persists sanitized profile text over HTTP', async () => {
    expect(sanitizeSafeText('javajavascript:script:alert(1)')).toBe('alert(1)');
    expect(sanitizeSafeText('vbvbscript:script:evil()')).toBe('evil()');
    expect(sanitizeSafeText('java<script>x</script>script:alert(1)')).toBe('alert(1)');
    expect(sanitizeSafeText('vb<script>1</script>script:evil()')).toBe('evil()');
    expect(sanitizeSafeText('<<script>script>alert(1)<</script>/script>')).toBe('');
    expect(sanitizeSafeText('<img src=x on<script>y</script>error=alert(1)>safe')).toBe('safe');
    expect(sanitizeSafeText('<if<script>x</script>rame src=x>ok')).toBe('ok');
    expect(sanitizeSafeText('<img src=x onerror=alert(1)>safe')).toBe('safe');
    expect(sanitizeSafeText('hi\u202A\u202Eevil\u2066\u2069')).toBe('hievil');

    const u = await registerVerifiedUser('san_http', seed + 10);
    const updRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        name: 'Ali java<script>x</script>script:hi\u202E',
      });
    expect(updRes.status).toBe(200);
    expect(updRes.body.user.name).toBe('Ali hi');
    expect(updRes.body.user.name).not.toMatch(/javascript\s*:|<|>|\u202E/i);
  });

  it('allows full bot-challenge and password-reset flows on publicBypassPaths even with revoked credentials and clears revoked cookies with explicit req', async () => {
    const u = await registerVerifiedUser('pub_bypass', seed + 1);
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, revokeAllDevices: true });
    expect(logoutRes.status).toBe(200);

    const revokedHeaders = {
      Cookie: `fairshare_auth_token=${encodeURIComponent(u.token)}`,
      Authorization: `Bearer ${u.token}`,
    };

    // 1. Real solved bot-challenge succeeds (200 + valid botToken) even with revoked Cookie + Bearer
    const vrSolved = await solveBotChallenge('Mozilla/5.0 FairShare-AuditRemediation', revokedHeaders);
    expect(vrSolved.status).toBe(200);
    expect(vrSolved.body.token).toBeTruthy();

    // Unprefixed alias /auth/verify-bot-challenge also bypasses revoked session shield (never 401 sessionRevoked)
    const ch2 = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation');
    expect(ch2.status).toBe(200);
    const vrAlias = await request(app)
      .post('/auth/verify-bot-challenge')
      .set(revokedHeaders)
      .set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation')
      .send({ challengeId: ch2.body.challengeId, answer: 'invalid' });
    expect(vrAlias.status).toBe(404);
    expect(vrAlias.body.sessionRevoked).not.toBe(true);

    // Prefixed /api/auth/verify-bot-challenge reaches handler without triggering 401 sessionRevoked
    const vrPrefixedFail = await request(app)
      .post('/api/auth/verify-bot-challenge')
      .set(revokedHeaders)
      .set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation')
      .send({ challengeId: ch2.body.challengeId, answer: 'invalid' });
    expect(vrPrefixedFail.status).toBe(400);
    expect(vrPrefixedFail.body.success).toBe(false);
    expect(vrPrefixedFail.body.sessionRevoked).not.toBe(true);

    // 2. Full password reset flow (/api/auth/send-reset-otp -> /api/auth/reset-password-with-otp) works with revoked cookie/Bearer
    const sendResetRes = await request(app)
      .post('/api/auth/send-reset-otp')
      .set(revokedHeaders)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, email: u.email });
    expect(sendResetRes.status).toBe(200);
    expect(sendResetRes.body.code).toBeTruthy();

    const newPassword = 'N3w!Str0ngPassword99';
    const resetConfirmRes = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set(revokedHeaders)
      .set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation')
      .send({
        userId: u.user.id,
        email: u.email,
        otp: sendResetRes.body.code,
        newPassword,
        confirmPassword: newPassword,
      });
    expect(resetConfirmRes.status).toBe(200);
    expect(resetConfirmRes.body.success).toBe(true);

    // Unprefixed alias /auth/reset-password-with-otp is never blocked as sessionRevoked
    const resetAliasRes = await request(app)
      .post('/auth/reset-password-with-otp')
      .set(revokedHeaders)
      .set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation')
      .send({ userId: u.user.id, email: u.email, otp: '000000', newPassword, confirmPassword: newPassword });
    expect(resetAliasRes.status).toBe(400);
    expect(resetAliasRes.body.success).toBe(false);
    expect(resetAliasRes.body.sessionRevoked).not.toBe(true);

    // Verify new password actually works for login
    const vrLogin = await solveBotChallenge();
    expect(vrLogin.status).toBe(200);
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-AuditRemediation')
      .send({ identifier: u.email, password: newPassword, botToken: vrLogin.body.token });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.token).toBeTruthy();

    // 3. Removed typo /api/auth/confirm-reset-password is still blocked as 401 sessionRevoked
    const legacyTypoBearerRes = await request(app)
      .post('/api/auth/confirm-reset-password')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(legacyTypoBearerRes.status).toBe(401);
    expect(legacyTypoBearerRes.body.sessionRevoked).toBe(true);

    const legacyTypoCookieRes = await request(app)
      .post('/api/auth/confirm-reset-password')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', `fairshare_auth_token=${encodeURIComponent(u.token)}`)
      .send({});
    expect(legacyTypoCookieRes.status).toBe(401);
    expect(legacyTypoCookieRes.body.sessionRevoked).toBe(true);

    // 4. Revoked HTTPS cookie clearing passes req explicitly to setSecureAuthCookie -> SameSite=None; Secure; Partitioned
    const revokedHttpsRes = await request(app)
      .get('/api/auth/me')
      .set('X-Forwarded-Proto', 'https')
      .set('Cookie', `fairshare_auth_token=${encodeURIComponent(u.token)}`);
    expect(revokedHttpsRes.status).toBe(401);
    expect(revokedHttpsRes.body.sessionRevoked).toBe(true);
    const httpsSetCookie = ([] as string[]).concat(revokedHttpsRes.headers['set-cookie'] || []).join('; ');
    expect(httpsSetCookie).toContain('fairshare_auth_token=;');
    expect(httpsSetCookie).toContain('Max-Age=0');
    expect(httpsSetCookie).toContain('SameSite=None');
    expect(httpsSetCookie).toContain('Secure');
    expect(httpsSetCookie).toContain('Partitioned');

    // 5. Revoked plain HTTP cookie clearing -> SameSite=Lax without Partitioned
    const revokedHttpRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `fairshare_auth_token=${encodeURIComponent(u.token)}`);
    expect(revokedHttpRes.status).toBe(401);
    const httpSetCookie = ([] as string[]).concat(revokedHttpRes.headers['set-cookie'] || []).join('; ');
    expect(httpSetCookie).toContain('fairshare_auth_token=;');
    expect(httpSetCookie).toContain('SameSite=Lax');
    expect(httpSetCookie).not.toContain('Partitioned');
  });

  it('enforces local-currency minimums (1 zero-decimal, 0.05 decimal), 6-decimal signedAmount ledger persistence, and cross-currency partial-repayment minimum', async () => {
    const cred = await registerVerifiedUser('curr_cred', seed + 2);
    const debt = await registerVerifiedUser('curr_debt', seed + 3);

    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ senderUsername: cred.username, targetUsername: debt.username });
    expect(fr.status).toBe(200);
    const reqList = await request(app)
      .get(`/api/friends/requests?username=${debt.username}`)
      .set('Authorization', `Bearer ${debt.token}`);
    const reqId = (reqList.body.incoming || []).find((x: any) => x.senderUsername === cred.username)?.id;
    expect(reqId).toBeTruthy();
    await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ requestId: reqId, action: 'ACCEPT', username: debt.username });

    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 500, currency: 'USD' });
    expect(seedRes.status).toBe(200);
    const seedDebtRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ userId: debt.user.id, walletCash: 500, currency: 'USD' });
    expect(seedDebtRes.status).toBe(200);

    // 1. Zero-decimal < 1 (0.5 LBP & 0.5 JPY) and decimal < 0.05 (0.04 INR & 0.04 USD) must fail
    for (const [curr, amt] of [['LBP', 0.5], ['JPY', 0.5], ['INR', 0.04], ['USD', 0.04]] as Array<[CurrencyCode, number]>) {
      const badRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: cred.user.id,
          senderUsername: cred.username,
          targetUsername: debt.username,
          transaction: {
            id: `tx_bad_${curr}_${seed}`,
            contactName: debt.username,
            originalAmount: amt,
            originalCurrency: curr,
            signedAmount: -convertToBase(amt, curr),
            flowType: 'YOU_GAVE_THEM',
            category: 'Other',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(badRes.status).toBe(400);
      expect(badRes.body.belowMinimumAmount).toBe(true);
    }

    // 2. Minimum valid zero-decimal (1 IRR = 0.000024 USD, 1 IQD, 1 JPY, 1000 LBP) and 0.05 INR succeed with exact 6-decimal signedAmount
    const oneIrrId = `tx_min_irr_${seed}`;
    const oneIrrSigned = -convertToBase(1, 'IRR');
    const irrTxRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: debt.username,
        transaction: {
          id: oneIrrId,
          contactName: debt.username,
          originalAmount: 1,
          originalCurrency: 'IRR',
          signedAmount: oneIrrSigned,
          flowType: 'YOU_GAVE_THEM',
          category: 'Other',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(irrTxRes.status).toBe(200);
    expect(irrTxRes.body.transaction.signedAmount).toBe(-0.000024);

    // Confirming 1 IRR via respond-online succeeds and persists 6-decimal precision on both ledgers
    const confirmIrrRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({
        transactionId: oneIrrId,
        actionType: 'CONFIRM',
        senderUsername: cred.username,
        responderUsername: debt.username,
      });
    expect(confirmIrrRes.status).toBe(200);

    const debtPullAfterIrr = await request(app)
      .get(`/api/sync/pull?userId=${debt.user.id}`)
      .set('Authorization', `Bearer ${debt.token}`);
    expect(debtPullAfterIrr.status).toBe(200);
    const mirroredIrr = (debtPullAfterIrr.body.transactions || []).find(
      (t: any) => t.id === oneIrrId || t.originalTxId === oneIrrId
    );
    expect(mirroredIrr).toBeDefined();
    expect(mirroredIrr.status).toBe('CONFIRMED');
    expect(mirroredIrr.signedAmount).toBe(0.000024);

    const smallLbpSigned = -convertToBase(1000, 'LBP');
    const lbpTxRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: debt.username,
        transaction: {
          id: `tx_small_lbp_${seed}`,
          contactName: debt.username,
          originalAmount: 1000,
          originalCurrency: 'LBP',
          signedAmount: smallLbpSigned,
          flowType: 'YOU_GAVE_THEM',
          category: 'Other',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(lbpTxRes.status).toBe(200);
    expect(lbpTxRes.body.transaction.signedAmount).toBe(smallLbpSigned);

    for (const [curr, amt] of [['IQD', 1], ['JPY', 1], ['INR', 0.05]] as Array<[CurrencyCode, number]>) {
      const okRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: cred.user.id,
          senderUsername: cred.username,
          targetUsername: debt.username,
          transaction: {
            id: `tx_ok_${curr}_${seed}`,
            contactName: debt.username,
            originalAmount: amt,
            originalCurrency: curr,
            signedAmount: -convertToBase(amt, curr),
            flowType: 'YOU_GAVE_THEM',
            category: 'Other',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(okRes.status).toBe(200);
    }

    // 3. /api/sync/backup validateDirectTxPayloadMetrics: direct 1 LBP & 0.05 INR succeed; < local min or USD < 0.05 rejected
    const backupOkRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: cred.user.id,
        mode: 'ONLINE',
        walletCash: 500,
        currency: 'USD',
        contacts: [],
        transactions: [
          {
            id: `tx_dir_1lbp_${seed}`,
            contactName: 'Local',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 1,
            originalCurrency: 'LBP',
            signedAmount: -convertToBase(1, 'LBP'),
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
          {
            id: `tx_dir_inr_${seed}`,
            contactName: 'Local',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 0.05,
            originalCurrency: 'INR',
            signedAmount: -convertToBase(0.05, 'INR'),
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
    expect(backupOkRes.status).toBe(200);

    for (const badBackupTx of [
      {
        id: `tx_dir_bad_lbp_${seed}`,
        contactName: 'Local',
        isDirectCashflow: true,
        flowType: 'EXPENSE',
        originalAmount: 0.5,
        originalCurrency: 'LBP',
        signedAmount: -convertToBase(0.5, 'LBP'),
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      },
      {
        id: `tx_dir_bad_usd_${seed}`,
        contactName: 'Local',
        isDirectCashflow: true,
        flowType: 'EXPENSE',
        originalAmount: 0.04,
        originalCurrency: 'USD',
        signedAmount: -0.04,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      },
      {
        id: `tx_dir_bad_rem_${seed}`,
        contactName: 'Local',
        isDirectDebt: true,
        flowType: 'YOU_PAID_THEM',
        originalAmount: 1000,
        remainingAmount: 0.5,
        settled: false,
        originalCurrency: 'LBP',
        signedAmount: -convertToBase(1000, 'LBP'),
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      },
    ]) {
      const badBackupRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: cred.user.id,
          mode: 'ONLINE',
          walletCash: 500,
          currency: 'USD',
          contacts: [],
          transactions: [badBackupTx],
        });
      expect(badBackupRes.status).toBe(400);
      expect(badBackupRes.body.invalidAmount).toBe(true);
    }

    // 4. Cross-currency partial repayment minimum (USD base debt & non-USD EUR base debt)
    const usdTxId = `tx_usd_base_${seed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: debt.username,
        transaction: {
          id: usdTxId,
          contactName: debt.username,
          originalAmount: 10,
          originalCurrency: 'USD',
          signedAmount: -10,
          flowType: 'YOU_GAVE_THEM',
          category: 'Other',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ transactionId: usdTxId, actionType: 'CONFIRM', senderUsername: cred.username, responderUsername: debt.username });

    for (const [payCurr, payAmt] of [['LBP', 1000], ['LBP', 4000]] as Array<[string, number]>) {
      const tinyRepay = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          debtTransactionId: usdTxId,
          actorUsername: cred.username,
          payerUsername: debt.username,
          recipientUsername: cred.username,
          paymentAmount: payAmt,
          paymentCurrency: payCurr,
          currency: 'USD',
        });
      expect(tinyRepay.status).toBe(400);
      expect(tinyRepay.body.belowMinimumAmount).toBe(true);
    }

    const tinyDirectUsdRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: usdTxId,
        actorUsername: cred.username,
        payerUsername: debt.username,
        recipientUsername: cred.username,
        paymentAmount: 0.04,
        paymentCurrency: 'USD',
        currency: 'USD',
      });
    expect(tinyDirectUsdRepay.status).toBe(400);
    expect(tinyDirectUsdRepay.body.error).toContain('0.05');

    // 4475 LBP = 0.05 USD at 89,500 LBP/USD -> accepted and persisted as 9.95 USD remaining
    const validMinRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: usdTxId,
        actorUsername: cred.username,
        payerUsername: debt.username,
        recipientUsername: cred.username,
        paymentAmount: 4475,
        paymentCurrency: 'LBP',
        currency: 'USD',
      });
    expect(validMinRepay.status).toBe(200);
    expect(validMinRepay.body.remainingAmount).toBe(9.95);

    const credPullAfterRepay = await request(app)
      .get(`/api/sync/pull?userId=${cred.user.id}`)
      .set('Authorization', `Bearer ${cred.token}`);
    const updatedUsdTx = (credPullAfterRepay.body.transactions || []).find((t: any) => t.id === usdTxId);
    expect(updatedUsdTx?.remainingAmount).toBe(9.95);

    // Non-USD base debt (10 EUR): 3.5 INR (>= 0.05 INR raw, but ~0.04 EUR < 0.05 EUR converted) rejected with belowMinimumAmount; 0.06 USD (~0.06 EUR) accepted
    const eurTxId = `tx_eur_base_${seed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: debt.username,
        transaction: {
          id: eurTxId,
          contactName: debt.username,
          originalAmount: 10,
          originalCurrency: 'EUR',
          signedAmount: -convertToBase(10, 'EUR'),
          flowType: 'YOU_GAVE_THEM',
          category: 'Other',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ transactionId: eurTxId, actionType: 'CONFIRM', senderUsername: cred.username, responderUsername: debt.username });

    const subEurRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: eurTxId,
        actorUsername: cred.username,
        payerUsername: debt.username,
        recipientUsername: cred.username,
        paymentAmount: 3.5,
        paymentCurrency: 'INR',
        currency: 'EUR',
      });
    expect(subEurRepay.status).toBe(400);
    expect(subEurRepay.body.belowMinimumAmount).toBe(true);

    const okEurRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: eurTxId,
        actorUsername: cred.username,
        payerUsername: debt.username,
        recipientUsername: cred.username,
        paymentAmount: 0.06,
        paymentCurrency: 'USD',
        currency: 'EUR',
      });
    expect(okEurRepay.status).toBe(200);
    expect(okEurRepay.body.remainingAmount).toBe(9.94);

    // Verify SettleConfirmModal client rule mirrors server rule
    const settleModalSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/SettleConfirmModal.tsx'), 'utf8');
    expect(settleModalSrc).toContain('rawConvertedInDebt < 0.05');
  });

  it('verifies full WebAuthn enrollment, cryptographic assertion validation, and server verify-step-up enforcement', async () => {
    const bioUser = await registerVerifiedUser('bio_full', seed + 4);
    const origWin = (globalThis as any).window;
    const origNav = (globalThis as any).navigator;
    const origIdb = (globalThis as any).indexedDB;
    const origPkc = (globalThis as any).PublicKeyCredential;

    const hostname = 'app.fairshare.example';
    const origin = `https://${hostname}`;
    const enrolledRawId = new Uint8Array([11, 22, 33, 44, 55, 66, 77, 88]);
    const enrolledRawIdB64Url = Buffer.from(enrolledRawId)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const rpHash = new Uint8Array(crypto.createHash('sha256').update(hostname).digest());

    let platformAvailable = false;
    let createCalls = 0;
    let lastCreateOptions: any = null;
    let getCalls = 0;
    let lastGetOptions: any = null;
    let createMode: 'ok' | 'null' | 'throw' = 'ok';
    let assertionOverrides: {
      rawId?: Uint8Array;
      origin?: string;
      type?: string;
      challengeB64Url?: string;
      flags?: number;
      rpHash?: Uint8Array;
    } = {};

    class MockPublicKeyCredential {
      static isUserVerifyingPlatformAuthenticatorAvailable = async () => platformAvailable;
    }

    (globalThis as any).indexedDB = createMockIndexedDBForBiometrics();
    (globalThis as any).PublicKeyCredential = MockPublicKeyCredential;
    (globalThis as any).window = {
      PublicKeyCredential: MockPublicKeyCredential,
      location: { hostname, origin },
      crypto: globalThis.crypto,
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        credentials: {
          create: async (opts: any) => {
            createCalls += 1;
            lastCreateOptions = opts;
            if (createMode === 'null') return null;
            if (createMode === 'throw') throw new Error('NotAllowedError');
            return {
              rawId: enrolledRawId.buffer.slice(0),
              response: {},
            };
          },
          get: async (opts: any) => {
            getCalls += 1;
            lastGetOptions = opts;
            const challengeArr = new Uint8Array(opts.publicKey.challenge);
            const defaultChallengeB64Url = Buffer.from(challengeArr)
              .toString('base64')
              .replace(/\+/g, '-')
              .replace(/\//g, '_')
              .replace(/=+$/, '');
            const authData = new Uint8Array(37);
            authData.set(assertionOverrides.rpHash || rpHash, 0);
            authData[32] = assertionOverrides.flags ?? 0x05; // UP + UV
            const clientDataBytes = new TextEncoder().encode(
              JSON.stringify({
                type: assertionOverrides.type ?? 'webauthn.get',
                challenge: assertionOverrides.challengeB64Url ?? defaultChallengeB64Url,
                origin: assertionOverrides.origin ?? origin,
              })
            );
            const retRawId = assertionOverrides.rawId || enrolledRawId;
            return {
              rawId: retRawId.buffer.slice(0),
              response: {
                signature: new Uint8Array([1, 2, 3, 4]).buffer,
                authenticatorData: authData.buffer,
                clientDataJSON: clientDataBytes.buffer,
              },
            };
          },
        },
      },
    });

    try {
      expect(await isBiometricsAvailable()).toBe(false);
      platformAvailable = true;
      expect(await isBiometricsAvailable()).toBe(true);

      // 1. Both null cancellation and thrown NotAllowedError during credentials.create must abort registration cleanly
      createMode = 'null';
      expect(await registerBiometricCredential(bioUser.user.id)).toBeNull();
      createMode = 'throw';
      expect(await registerBiometricCredential(bioUser.user.id)).toBeNull();
      expect(createCalls).toBe(2);

      // 2. Successful WebAuthn enrollment uses credentials.create with rpId, userVerification=required, and binds credentialId to webauthnRawId
      createMode = 'ok';
      const regCred = await registerBiometricCredential(bioUser.user.id);
      expect(createCalls).toBe(3);
      expect(lastCreateOptions?.publicKey?.rp?.id).toBe(hostname);
      expect(lastCreateOptions?.publicKey?.user?.name).toBe(bioUser.user.id.toLowerCase());
      expect(lastCreateOptions?.publicKey?.authenticatorSelection?.userVerification).toBe('required');
      expect(lastCreateOptions?.publicKey?.authenticatorSelection?.authenticatorAttachment).toBe('platform');
      expect(regCred).not.toBeNull();
      expect(regCred?.credentialId).toBe(`cred_${enrolledRawIdB64Url}`);

      // 3. Signing registration challenge with skipPlatformAssertion=true avoids double prompt (getCalls === 0)
      const chRegRes = await request(app)
        .post('/api/security/webauthn-challenge')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({});
      expect(chRegRes.status).toBe(200);
      const regSig = await signBiometricChallenge(chRegRes.body.challenge, bioUser.user.id, { skipPlatformAssertion: true });
      expect(getCalls).toBe(0);
      expect(regSig).not.toBeNull();

      // Missing currentPassword -> 403 requiresPassword; wrong password -> 401; valid password -> 200
      const unauthKeyReg = await request(app)
        .post('/api/security/webauthn-register')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({
          credentialId: regCred!.credentialId,
          publicKeySpki: regCred!.publicKeySpki,
          challenge: chRegRes.body.challenge,
          signature: regSig!.signature,
        });
      expect(unauthKeyReg.status).toBe(403);
      expect(unauthKeyReg.body.requiresPassword).toBe(true);

      const chRegRes2 = await request(app)
        .post('/api/security/webauthn-challenge')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({});
      const regSig2 = await signBiometricChallenge(chRegRes2.body.challenge, bioUser.user.id, { skipPlatformAssertion: true });
      const okKeyReg = await request(app)
        .post('/api/security/webauthn-register')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({
          credentialId: regCred!.credentialId,
          publicKeySpki: regCred!.publicKeySpki,
          challenge: chRegRes2.body.challenge,
          signature: regSig2!.signature,
          currentPassword: bioUser.password,
        });
      expect(okKeyReg.status).toBe(200);
      expect(okKeyReg.body.biometricsEnabled).toBe(true);

      // 4. Subsequent assertion passes allowCredentials with enrolled rawId; tampered signature fails verify-step-up, valid signature succeeds
      const chUnlockRes = await request(app)
        .post('/api/security/webauthn-challenge')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({});
      expect(chUnlockRes.status).toBe(200);

      const unlockSig = await signBiometricChallenge(chUnlockRes.body.challenge, bioUser.user.id);
      expect(getCalls).toBe(1);
      expect(lastGetOptions?.publicKey?.rpId).toBe(hostname);
      expect(lastGetOptions?.publicKey?.userVerification).toBe('required');
      expect(lastGetOptions?.publicKey?.allowCredentials).toHaveLength(1);
      expect(Buffer.from(lastGetOptions.publicKey.allowCredentials[0].id)).toEqual(Buffer.from(enrolledRawId));
      expect(unlockSig).not.toBeNull();

      const tamperedStepUp = await request(app)
        .post('/api/security/verify-step-up')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({
          userId: bioUser.user.id,
          action: 'APP_UNLOCK',
          biometricVerified: true,
          credentialId: unlockSig!.credentialId,
          signature: 'AAAA' + unlockSig!.signature.slice(4),
          challenge: chUnlockRes.body.challenge,
        });
      expect(tamperedStepUp.status).toBe(401);
      expect(tamperedStepUp.body.verified).toBe(false);

      const stepUpRes = await request(app)
        .post('/api/security/verify-step-up')
        .set('Authorization', `Bearer ${bioUser.token}`)
        .send({
          userId: bioUser.user.id,
          action: 'APP_UNLOCK',
          biometricVerified: true,
          credentialId: unlockSig!.credentialId,
          signature: unlockSig!.signature,
          challenge: chUnlockRes.body.challenge,
        });
      expect(stepUpRes.status).toBe(200);
      expect(stepUpRes.body.verified).toBe(true);
      expect(stepUpRes.body.stepUpToken).toBeTruthy();

      // 5. Cryptographic WebAuthn assertion binding matrix (rawId, origin, challenge, type, UV flag, rpIdHash)
      const ch = new Uint8Array(32).fill(5);
      const negativeVectors = [
        { rawId: new Uint8Array([99, 98, 97, 96]) },
        { origin: 'https://evil.example' },
        { challengeB64Url: 'wrong_challenge_b64url' },
        { type: 'webauthn.create' },
        { flags: 0x01 }, // UP without UV
        { rpHash: new Uint8Array(32).fill(7) },
      ];
      for (const vec of negativeVectors) {
        assertionOverrides = vec;
        expect(await performWebAuthnAssertion(ch, enrolledRawIdB64Url)).toBe(false);
        expect(await promptBiometricAuth('Unlock', bioUser.user.id)).toBe(false);
      }

      // 6. All WebAuthn assertion properties valid -> returns true
      assertionOverrides = {};
      expect(await performWebAuthnAssertion(ch, enrolledRawIdB64Url)).toBe(true);
      expect(await promptBiometricAuth('Unlock', bioUser.user.id)).toBe(true);

      // 7. Verify AccountSecurityView & apiService wiring
      const accSecSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AccountSecurityView.tsx'), 'utf8');
      expect(accSecSrc).toContain('registerBiometricCredential');
      expect(accSecSrc).toContain('registerWebAuthnKey');
      const apiServiceSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/apiService.ts'), 'utf8');
      expect(apiServiceSrc).toMatch(/signBiometricChallenge\([^)]*skipPlatformAssertion:\s*true/);
    } finally {
      (globalThis as any).window = origWin;
      (globalThis as any).indexedDB = origIdb;
      (globalThis as any).PublicKeyCredential = origPkc;
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: origNav,
      });
    }
  });

  it('validates HTTPS avatar URLs strictly (rejects credentials/whitespace/non-https/>2048/svg and accepts exact-2048/port/PNG/clear)', async () => {
    const u = await registerVerifiedUser('av_guard', seed + 5);
    const badUrls = [
      'https://user:secret@evil.example/avatar.png',
      'https://user@evil.example/avatar.png',
      'https://example.com/avatar with spaces.png',
      'https://example.com/avatar\ttab.png',
      'https://example.com/avatar\nline.png',
      'http://example.com/avatar.png',
      'https://',
      'HTTPS://example.com/avatar.png',
      'javascript:alert(1)',
      `https://example.com/${'a'.repeat(2029)}`, // length = 2049 (> 2048)
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      'data:image/png,not-base64',
    ];

    for (const badAvatar of badUrls) {
      const badRes = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, avatarImage: badAvatar });
      expect(badRes.status).toBe(400);
    }

    const exact2048 = `https://example.com/${'a'.repeat(2028)}`;
    expect(exact2048.length).toBe(2048);
    for (const goodAvatar of [
      exact2048,
      'https://cdn.example.com:8443/u/1?v=1#top',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      '',
    ]) {
      const goodRes = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, avatarImage: goodAvatar });
      expect(goodRes.status).toBe(200);
    }
  });

  it('verifies vercel.json img-src & frame policy, .env.example SESSION_SECRET, Cloudflare deduplication, vite manualChunks + App lazy-loading Suspense, and documentation parity', () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
    const headersList = vercelCfg.headers[0].headers as Array<{ key: string; value: string }>;
    const csp = headersList.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    const xfo = headersList.find((h) => h.key === 'X-Frame-Options')?.value || '';
    expect(xfo).toBe('SAMEORIGIN');
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain('https://aistudio.google.com');
    expect(csp).toContain("img-src 'self' data: blob: https:");

    const envExampleSrc = fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8');
    expect(envExampleSrc).toMatch(/^SESSION_SECRET=/m);

    const apiIndexSrc = fs.readFileSync(path.join(process.cwd(), 'api/index.ts'), 'utf8');
    expect(apiIndexSrc).toMatch(/from '\.\/cloudflare\.(js|ts)'/);
    expect(apiIndexSrc).not.toMatch(/export\s+function\s+getCloudflareConfig\s*\(/);
    expect(apiIndexSrc).not.toMatch(/export\s+async\s+function\s+queryCloudflareD1\s*\(/);

    const viteCfgSrc = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfgSrc).toContain('manualChunks');
    expect(viteCfgSrc).toContain('vendor-react');
    expect(viteCfgSrc).toContain('vendor-icons');
    expect(viteCfgSrc).toContain('app-translations');

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('<Suspense');
    expect(appSrc).toMatch(/import\(['"]\.\/components\/AccountSecurityView['"]\)/);
    expect(appSrc).toMatch(/lazy\(\s*(?:loadAccountSecurityView|\(\)\s*=>\s*import\(['"]\.\/components\/AccountSecurityView['"]\))/);
    expect(appSrc).toMatch(/import\(['"]\.\/components\/AuthScreen['"]\)/);
    expect(appSrc).toMatch(/lazy\(\s*(?:loadAuthScreen|\(\)\s*=>\s*import\(['"]\.\/components\/AuthScreen['"]\))/);
    expect(appSrc).toMatch(/import\(['"]\.\/components\/UnifiedExpensesAndGroups['"]\)/);
    expect(appSrc).toMatch(/lazy\(\s*(?:loadUnifiedExpensesAndGroups|\(\)\s*=>\s*import\(['"]\.\/components\/UnifiedExpensesAndGroups['"]\))/);
    expect(appSrc).toMatch(/import\(['"]\.\/components\/ArchiveView['"]\)/);
    expect(appSrc).toMatch(/lazy\(\s*(?:loadArchiveView|\(\)\s*=>\s*import\(['"]\.\/components\/ArchiveView['"]\))/);

    const secRulesSrc = fs.readFileSync(path.join(process.cwd(), 'security.rules'), 'utf8');
    expect(secRulesSrc).toContain('Reference Security Rules');

    const apiSvcSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/apiService.ts'), 'utf8');
    expect(apiSvcSrc).toContain('non-extractable in IndexedDB');
    expect(apiSvcSrc).toContain('SPKI public keys');

    const invariantsSrc = fs.readFileSync(path.join(process.cwd(), 'AI_MANDATORY_INVARIANTS.md'), 'utf8');
    expect(invariantsSrc).toContain('QAR');
    expect(invariantsSrc).toContain('IRR');
    expect(invariantsSrc).toContain('Creditor Partial Waiver');
  });

  it('uses currentWalletCash as primary AppSettings field and migrates legacy currentWalletCashUSD seamlessly', async () => {
    const { storageService, clearVaultCacheForTest } = await import('../src/services/storageService.ts');
    const headerSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/Header.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(headerSrc).toContain('currentWalletCash?: number');
    expect(appSrc).toMatch(/currentWalletCash=\{[^}]*settings\.currentWalletCash \?\? 0[^}]*\}/);
    expect(appSrc).not.toContain('currentWalletCashUSD');

    const store = new Map<string, string>();
    const prevLS = (global as any).localStorage;
    const prevWin = (global as any).window;
    const mockLS = {
      get length() { return store.size; },
      key(i: number) { return Array.from(store.keys())[i] ?? null; },
      getItem(k: string) { return store.has(k) ? store.get(k)! : null; },
      setItem(k: string, v: string) { store.set(k, String(v)); },
      removeItem(k: string) { store.delete(k); },
      clear() { store.clear(); },
    };
    (global as any).localStorage = mockLS;
    (global as any).window = { localStorage: mockLS };
    clearVaultCacheForTest();

    try {
      const legacyAccId = `legacy_wallet_${Date.now()}`;
      store.set(
        `fairshare_settings_${legacyAccId}_ONLINE`,
        JSON.stringify({
          currency: 'LBP',
          walletCurrency: 'LBP',
          language: 'ar',
          theme: 'dark',
          hapticsEnabled: true,
          currentWalletCashUSD: 2500000,
        })
      );

      const migrated = storageService.getSettings(legacyAccId, 'ONLINE');
      expect(migrated.currentWalletCash).toBe(2500000);
      expect((migrated as any).currentWalletCashUSD).toBeUndefined();

      storageService.saveSettings({ ...migrated, currentWalletCash: 3100000 }, legacyAccId, 'ONLINE');
      const reread = storageService.getSettings(legacyAccId, 'ONLINE');
      expect(reread.currentWalletCash).toBe(3100000);
      expect((reread as any).currentWalletCashUSD).toBeUndefined();
    } finally {
      clearVaultCacheForTest();
      (global as any).localStorage = prevLS;
      (global as any).window = prevWin;
    }
  });
});
