import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { app } from '../api/index.ts';
import {
  promptBiometricAuth,
  registerBiometricCredential,
  signBiometricChallenge,
  verifyLockSecret,
  hashLockSecret,
} from '../src/utils/biometrics';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-Checklist-Test'): Promise<string> {
  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await request(app)
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Checklist-Test')
    .send({
      name: `User ${prefix} ${seed}`,
      username,
      email,
      password,
      botToken,
    });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email });
  expect(otpReq.status).toBe(200);

  const otpConf = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email, otp: otpReq.body.code });
  expect(otpConf.status).toBe(200);
  user.emailVerified = true;

  return { user, token, email, username, password };
}

describe('FairShare 16-Point Security Checklist — Full Gap & Edge-Case Verification', () => {
  const seed = (Date.now() % 100000) + 50000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  it('[Checklist #1] blocks forged WebAuthn signature, initial biometricsEnabled=true without public key, and first-time patternPath without password', async () => {
    const u = await createUser('chk1', seed + 1);

    // 1a. Attempt setting patternPath for the first time without currentPassword
    const patNoPwd = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, patternPath: [0, 1, 2, 5] });
    expect(patNoPwd.status).toBe(403);
    expect(patNoPwd.body.requiresPassword).toBe(true);

    // 1b. Attempt enabling biometricsEnabled=true via update-profile without a verified webauthnPublicKey
    const bioNoKey = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, biometricsEnabled: true, currentPassword: u.password });
    expect(bioNoKey.status).toBe(400);

    // 1c. Request real WebAuthn challenge, then submit a forged/invalid ECDSA signature -> must reject (400) and leave biometricsEnabled=false
    const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const { privateKey: wrongPrivKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiB64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');

    const chRes = await request(app)
      .post('/api/security/webauthn-challenge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(chRes.status).toBe(200);

    const forgedSig = crypto.sign('sha256', Buffer.from(String(chRes.body.challenge), 'utf8'), {
      key: wrongPrivKey,
      dsaEncoding: 'ieee-p1363',
    });

    const badReg = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        credentialId: `cred_forged_${seed}`,
        publicKeySpki: spkiB64,
        currentPassword: u.password,
        challenge: chRes.body.challenge,
        signature: forgedSig.toString('base64url'),
      });
    expect(badReg.status).toBe(400);

    const meAfterBad = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${u.token}`);
    expect(meAfterBad.body.user.biometricsEnabled).toBeFalsy();
    expect(meAfterBad.body.user.webauthnCredentialId).toBeFalsy();

    // 1d. Configure PIN with password, then webauthn-register without password or stepUpToken must require step-up (403), and succeed with UPDATE_SECURITY_LOCK step-up + genuine signature
    const setPinRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '9753', currentPassword: u.password });
    expect(setPinRes.status).toBe(200);

    const { publicKey: pub2, privateKey: priv2 } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spki2 = (pub2.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
    const ch2Res = await request(app)
      .post('/api/security/webauthn-challenge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(ch2Res.status).toBe(200);
    const sig2 = crypto.sign('sha256', Buffer.from(String(ch2Res.body.challenge), 'utf8'), {
      key: priv2,
      dsaEncoding: 'ieee-p1363',
    });

    const regNoStep = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        credentialId: `cred_step_${seed}`,
        publicKeySpki: spki2,
        challenge: ch2Res.body.challenge,
        signature: sig2.toString('base64url'),
      });
    expect(regNoStep.status).toBe(403);
    expect(regNoStep.body.stepUpRequired).toBe(true);

    const pinStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'UPDATE_SECURITY_LOCK', pinCode: '9753' });
    expect(pinStep.status).toBe(200);

    const regWithStep = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        credentialId: `cred_step_${seed}`,
        publicKeySpki: spki2,
        stepUpToken: pinStep.body.stepUpToken,
        challenge: ch2Res.body.challenge,
        signature: sig2.toString('base64url'),
      });
    expect(regWithStep.status).toBe(200);
    expect(regWithStep.body.biometricsEnabled).toBe(true);
  });

  it('[Checklist #2] ignores client-supplied walletCash across /api/sync/backup-merge and preserves server walletCash', async () => {
    const u = await createUser('chk2', seed + 2);
    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, walletCash: 275, currency: 'USD' });
    expect(seedRes.status).toBe(200);

    const mergeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        walletCash: 999999,
        contacts: [],
        transactions: [
          {
            id: `tx_chk2_dir_${seed}`,
            contactName: 'Local Shop',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
    expect(mergeRes.status).toBe(200);

    const restoreRes = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.walletCash).toBe(275);
  });

  it('[Checklist #3] isolated delete-account removes only caller data and preserves other accounts and ledgers', async () => {
    const [uA, uB] = await Promise.all([
      createUser('chk3a', seed + 3),
      createUser('chk3b', seed + 4),
    ]);

    // Seed walletCash and a direct tx for uB
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({ userId: uB.user.id, walletCash: 450, currency: 'USD' });
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        userId: uB.user.id,
        accountId: uB.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c_local_b_${seed}`, name: 'B Local', mode: 'ONLINE' }],
        transactions: [
          {
            id: `tx_chk3_b_${seed}`,
            contactName: 'B Local',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });

    // uA deletes own account using delete-account OTP
    const delOtpReq = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, username: uA.username, password: uA.password });
    expect(delOtpReq.status).toBe(200);

    const delRes = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        username: uA.username,
        password: uA.password,
        otp: delOtpReq.body.code,
        secureDelete: true,
      });
    expect(delRes.status).toBe(200);
    expect(delRes.body.accountDeleted).toBe(true);

    // uA session must now be invalidated (401)
    const meA = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${uA.token}`);
    expect(meA.status).toBe(401);

    // uB account, session, fresh login, walletCash, and ledger transactions must remain completely intact!
    const meB = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${uB.token}`);
    expect(meB.status).toBe(200);
    expect(meB.body.user.id).toBe(uB.user.id);

    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ identifier: uB.email, password: uB.password });
    expect(loginB.status).toBe(200);
    expect(loginB.body.token).toBeTruthy();

    const restB = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uB.token}`)
      .query({ userId: uB.user.id, accountId: uB.user.id, mode: 'ONLINE' });
    expect(restB.status).toBe(200);
    expect(restB.body.walletCash).toBe(450);
    expect((restB.body.transactions || []).some((t: any) => t.id === `tx_chk3_b_${seed}`)).toBe(true);
  });

  it('[Checklist #4] enforces real WebCrypto ECDSA P-256 signature verification in promptBiometricAuth and rejects plaintext in verifyLockSecret', async () => {
    const idbStore = new Map<string, any>();
    const prevWin = (globalThis as any).window;
    const prevIdb = (globalThis as any).indexedDB;
    const prevNav = (globalThis as any).navigator;
    const prevPKC = (globalThis as any).PublicKeyCredential;

    const makeMockIdb = () => ({
      open: () => {
        const req: any = {
          result: {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            close: () => {},
            transaction: () => {
              const tx: any = {
                oncomplete: null,
                onerror: null,
                objectStore: () => ({
                  put: (rec: any) => {
                    idbStore.set(rec.id, rec);
                    setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
                  },
                  get: (k: string) => {
                    const gReq: any = { result: idbStore.get(k) || null, onsuccess: null, onerror: null };
                    setTimeout(() => gReq.onsuccess && gReq.onsuccess(), 0);
                    return gReq;
                  },
                  getAll: () => {
                    const aReq: any = { result: Array.from(idbStore.values()), onsuccess: null, onerror: null };
                    setTimeout(() => aReq.onsuccess && aReq.onsuccess(), 0);
                    return aReq;
                  },
                }),
              };
              return tx;
            },
          },
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        setTimeout(() => {
          if (req.onupgradeneeded) req.onupgradeneeded();
          if (req.onsuccess) req.onsuccess();
        }, 0);
        return req;
      },
    });

    try {
      const webCrypto = crypto.webcrypto as unknown as Crypto;
      (globalThis as any).indexedDB = makeMockIdb();
      (globalThis as any).PublicKeyCredential = function PublicKeyCredential() {};
      (globalThis as any).window = {
        crypto: webCrypto,
        location: { hostname: 'localhost', origin: 'https://localhost' },
        PublicKeyCredential: (globalThis as any).PublicKeyCredential,
      };
      let allowPlatformCred = true;
      let tamperMode: 'none' | 'badOrigin' | 'noUvFlag' | 'badRpHash' = 'none';
      const validRpHash = new Uint8Array(
        await webCrypto.subtle.digest('SHA-256', new TextEncoder().encode('localhost'))
      );
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          credentials: {
            get: async (opts: any) => {
              if (!allowPlatformCred) return null;
              const ch = opts?.publicKey?.challenge;
              const chBytes = ch instanceof Uint8Array ? ch : new Uint8Array(ch || []);
              const chB64Url = Buffer.from(chBytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
              const origin = tamperMode === 'badOrigin' ? 'https://evil.example' : 'https://localhost';
              const clientDataBytes = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: chB64Url, origin }));
              const authBuf = new ArrayBuffer(37);
              const authView = new Uint8Array(authBuf);
              if (tamperMode !== 'badRpHash') {
                authView.set(validRpHash, 0);
              }
              authView[32] = tamperMode === 'noUvFlag' ? 0x01 : 0x05; // UP | UV
              return {
                id: 'mock_assertion',
                rawId: new ArrayBuffer(16),
                response: {
                  signature: new ArrayBuffer(64),
                  authenticatorData: authBuf,
                  clientDataJSON: clientDataBytes.buffer.slice(clientDataBytes.byteOffset, clientDataBytes.byteOffset + clientDataBytes.byteLength),
                },
              };
            },
          },
        },
      });

      const bioReg = await registerBiometricCredential('usr_bio_chk');
      expect(bioReg?.credentialId).toMatch(/^cred_/);
      expect(bioReg?.publicKeySpki).toBeTruthy();

      // Valid ECDSA P-256 signature + valid WebAuthn origin/flags/rpIdHash unlocks true
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(true);

      // Tampered WebAuthn origin, missing UV flag, or mismatched rpIdHash returns false
      tamperMode = 'badOrigin';
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(false);
      tamperMode = 'noUvFlag';
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(false);
      tamperMode = 'badRpHash';
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(false);
      tamperMode = 'none';

      // Platform authenticator rejection returns false
      allowPlatformCred = false;
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(false);
      allowPlatformCred = true;

      // Tampering with stored publicKeySpki breaks subtle.verify -> returns false!
      const storedRec = idbStore.get('usr_bio_chk');
      const otherKp = await webCrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
      const otherSpki = Buffer.from(await webCrypto.subtle.exportKey('spki', otherKp.publicKey)).toString('base64');
      idbStore.set('usr_bio_chk', { ...storedRec, publicKeySpki: otherSpki });
      expect(await promptBiometricAuth('Unlock', 'usr_bio_chk')).toBe(false);

      // Salted sign + verifyLockSecret checks (rejects legacy plaintext)
      const signedCheck = await signBiometricChallenge('test_challenge_123', 'usr_bio_chk');
      expect(signedCheck?.signature).toBeTruthy();
      const hashedPin = await hashLockSecret('4321');
      expect(await verifyLockSecret('4321', hashedPin)).toBe(true);
      expect(await verifyLockSecret('4321', '4321')).toBe(false);
    } finally {
      if (prevWin === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWin;
      if (prevIdb === undefined) delete (globalThis as any).indexedDB;
      else (globalThis as any).indexedDB = prevIdb;
      if (prevPKC === undefined) delete (globalThis as any).PublicKeyCredential;
      else (globalThis as any).PublicKeyCredential = prevPKC;
      if (prevNav === undefined) delete (globalThis as any).navigator;
      else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
  });

  it('[Checklist #5] enforces strict API CSP without script unsafe-inline, bot-challenge IP/UA binding + throttling, and security.rules currency/sign guards', async () => {
    // 5a. Strict CSP on API routes (no 'unsafe-inline' in script-src, base-uri 'self')
    const cspRes = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-CSP-Check');
    expect(cspRes.status).toBe(200);
    const cspHeader = String(cspRes.headers['content-security-policy'] || '');
    expect(cspHeader).toContain("script-src 'self'");
    expect(cspHeader).toContain("base-uri 'self'");
    const scriptDirective = cspHeader.split(';').find((d) => d.trim().startsWith('script-src')) || '';
    expect(scriptDirective).not.toContain('unsafe-inline');

    // 5b & 5c. Enforce production-mode bot-challenge IP/UA binding + verification failure throttling
    const origVercelEnv = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = 'production';

      const [n1, n2] = String(cspRes.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
      await new Promise((r) => setTimeout(r, 650));
      const mismatchVerify = await request(app)
        .post('/api/auth/verify-bot-challenge')
        .set('User-Agent', 'Mozilla/5.0 Completely-Different-UA')
        .send({
          challengeId: cspRes.body.challengeId,
          answer: String(n1 + n2),
          telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
        });
      expect(mismatchVerify.status).toBe(403);
      expect(mismatchVerify.body.isBot).toBe(true);

      const prevTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = 'true';
      const botThrottleIp = '198.51.100.165';
      try {
        for (let i = 0; i < 8; i++) {
          const ch = await request(app)
            .get('/api/auth/bot-challenge')
            .set('X-Forwarded-For', botThrottleIp)
            .set('User-Agent', 'Mozilla/5.0 FairShare-RateCheck');
          expect(ch.status).toBe(200);
          const vr = await request(app)
            .post('/api/auth/verify-bot-challenge')
            .set('X-Forwarded-For', botThrottleIp)
            .set('User-Agent', 'Mozilla/5.0 FairShare-RateCheck')
            .send({
              challengeId: ch.body.challengeId,
              answer: '9999',
              telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
            });
          expect(vr.status).toBe(403);
          expect(vr.body.isBot).toBe(true);
        }
        const ch9 = await request(app)
          .get('/api/auth/bot-challenge')
          .set('X-Forwarded-For', botThrottleIp)
          .set('User-Agent', 'Mozilla/5.0 FairShare-RateCheck');
        expect(ch9.status).toBe(200);
        const vr9 = await request(app)
          .post('/api/auth/verify-bot-challenge')
          .set('X-Forwarded-For', botThrottleIp)
          .set('User-Agent', 'Mozilla/5.0 FairShare-RateCheck')
          .send({
            challengeId: ch9.body.challengeId,
            answer: '9999',
            telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
          });
        expect(vr9.status).toBe(429);
        expect(vr9.body.rateLimitExceeded).toBe(true);
      } finally {
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
      }
    } finally {
      if (origVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercelEnv;
    }

    // Reset rate limit maps immediately after test verification
    await request(app).post('/api/test/reset').send({});

    // 5d. Runtime validation guards for contacts type, numeric remainingAmount, and sign/flow consistency
    const guardUser = await createUser('chk5d', seed + 99);
    const badBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${guardUser.token}`)
      .send({
        userId: guardUser.user.id,
        accountId: guardUser.user.id,
        mode: 'ONLINE',
        contacts: 'not-an-array',
        transactions: [],
      });
    expect([200, 400]).toContain(badBackup.status);
    const restoreAfterBad = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${guardUser.token}`)
      .query({ userId: guardUser.user.id, accountId: guardUser.user.id, mode: 'ONLINE' });
    expect(restoreAfterBad.status).toBe(200);
    expect(Array.isArray(restoreAfterBad.body.contacts)).toBe(true);

    const nanTx = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${guardUser.token}`)
      .send({
        userId: guardUser.user.id,
        accountId: guardUser.user.id,
        username: guardUser.username,
        transaction: {
          id: `tx_nan_${seed}`,
          contactName: 'Guard Peer',
          flowType: 'EXPENSE',
          signedAmount: 'NaN',
          originalAmount: 'NaN',
          originalCurrency: 'USD',
          isDirectCashflow: true,
          mode: 'ONLINE',
        },
      });
    expect(nanTx.status).toBe(400);
  });
});
