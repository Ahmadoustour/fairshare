import crypto from 'crypto';
import request from 'supertest';
import {
  app,
  pendingAccountDeletions,
  pendingRegistrations,
} from '../api/index.ts';
import {
  createUuidV4,
  generateSecureIdSuffix,
  getSecureRandomInt,
} from '../src/utils/debtMatching';
import { apiService } from '../src/services/apiService';

async function registerAuthenticatedUser(
  prefix: string,
  ts: number
): Promise<{
  user: any;
  token: string;
  email: string;
  username: string;
  password: string;
}> {
  const username = `${prefix}_${ts}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';

  const chRes = await request(app)
    .get('/api/auth/bot-challenge')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test');
  expect(chRes.status).toBe(200);
  const [n1, n2] = String(chRes.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));

  // Respect minimum human elapsed time check (> 600ms) on /verify-bot-challenge
  await new Promise((r) => setTimeout(r, 650));

  const verifyBotRes = await request(app)
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
    .send({
      challengeId: chRes.body.challengeId,
      answer: String(n1 + n2),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(verifyBotRes.status).toBe(200);
  expect(verifyBotRes.body.token).toBeTruthy();

  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
    .send({
      name: `User ${prefix}`,
      username,
      email,
      password,
      botToken: verifyBotRes.body.token,
    });
  expect(regRes.status).toBe(201);
  expect(regRes.body.success).toBe(true);
  expect(regRes.body.token).toMatch(/^fs_tok_/);

  return {
    user: regRes.body.user,
    token: regRes.body.token,
    email,
    username,
    password,
  };
}

describe('Security Audit Remediation & PoC Verification Suite', () => {
  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  it('rejects forged unsigned tokens and never leaks sensitive fields in user responses', async () => {
    const ts = Date.now() % 1000000;
    const u = await registerAuthenticatedUser('st', ts);

    // Response scrubbing on registration & login
    expect(u.user.passwordHash).toBeUndefined();
    expect(u.user.passwordHistory).toBeUndefined();
    expect(u.user.twoFactorSecret).toBeUndefined();
    expect(u.user.pinCode).toBeUndefined();
    expect(u.user.patternPath).toBeUndefined();

    // Forged legacy unsigned token must be rejected
    const forgedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer tok_${u.user.id}_1700000000000`);
    expect(forgedRes.status).toBe(401);

    // Tampered HMAC signature on fs_tok_ token must be rejected
    const tampered = `${u.token.slice(0, -4)}dead`;
    const tamperedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tampered}`);
    expect(tamperedRes.status).toBe(401);

    // Valid signed session passes
    const validRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${u.token}`);
    expect(validRes.status).toBe(200);
    expect(validRes.body.user.id).toBe(u.user.id);
    expect(validRes.body.user.passwordHistory).toBeUndefined();
    expect(validRes.body.user.twoFactorSecret).toBeUndefined();
  });

  it('blocks client-forged isUnverified=false bypass on send-email-change-otp', async () => {
    const ts = (Date.now() % 1000000) + 1;
    const u = await registerAuthenticatedUser('sb', ts);
    expect(u.user.emailVerified).toBe(false);

    const targetNewEmail = `new_${u.username}@example.com`;
    const chgRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentEmail: u.email,
        currentPassword: u.password,
        newEmail: targetNewEmail,
        isUnverified: false,
      });

    expect(chgRes.status).toBe(200);
    expect(chgRes.body.success).toBe(true);
    // Server must still treat the account as unverified and send OTP to the new email
    expect(chgRes.body.isUnverified).toBe(true);
    expect(chgRes.body.isOldEmail).toBe(false);
    expect(chgRes.body.recipientEmail).toBe(targetNewEmail);

    // Server user record must still remain emailVerified === false
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${u.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.emailVerified).toBe(false);
  });

  it('denies password reset OTP for unverified sub-accounts missing emailVerified field', async () => {
    const ts = (Date.now() % 1000000) + 2;
    const u = await registerAuthenticatedUser('ss', ts);
    const subEmail = `sub_${ts}@example.com`;

    // Sync a sub-account without explicit emailVerified field
    const syncRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accounts: [
          {
            id: `acc_sub-${ts}`,
            name: 'Sub Account',
            username: `sub_${ts}`,
            email: subEmail,
            emailVerified: true, // client tries to pre-verify
            mode: 'ONLINE',
          },
        ],
      });
    expect(syncRes.status).toBe(200);

    const resetRes = await request(app)
      .post('/api/auth/send-reset-otp')
      .send({
        email: subEmail,
        userId: u.user.id,
        username: u.username,
      });
    // Anti-enumeration returns 200 without generating or persisting any OTP for unverified sub-accounts
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.code).toBeUndefined();
    const leakedSubOtp = await request(app)
      .get('/api/test/get-otp')
      .query({ email: subEmail });
    expect(leakedSubOtp.status).toBe(404);
  });

  it('persists OTP failedAttempts across state reset / worker hop and locks after 5 attempts', async () => {
    const ts = (Date.now() % 1000000) + 3;
    const u = await registerAuthenticatedUser('so', ts);

    // Verify email change flow persistence + lockout
    const newEmail = `locked_${ts}@example.com`;
    const sendChgRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentEmail: u.email,
        currentPassword: u.password,
        newEmail,
      });
    expect(sendChgRes.status).toBe(200);
    const validEmailChgOtp = sendChgRes.body.code;
    expect(validEmailChgOtp).toMatch(/^\d{6}$/);

    // First 4 wrong attempts (one off-by-one from valid OTP)
    const wrongOtp = validEmailChgOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const failRes = await request(app)
        .post('/api/auth/verify-email-change')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: u.user.id,
          currentEmail: u.email,
          newEmail,
          otp: wrongOtp,
        });
      expect(failRes.status).toBe(400);
      expect(failRes.body.otpExhausted).toBeUndefined();
    }

    // 5th wrong attempt triggers exhaustion & invalidation
    const fifthRes = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentEmail: u.email,
        newEmail,
        otp: wrongOtp,
      });
    expect(fifthRes.status).toBe(400);
    expect(fifthRes.body.otpExhausted).toBe(true);

    // Even with the real OTP afterward, verification must now fail (429 throttle lock or 400 purged challenge)
    const replayValidRes = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentEmail: u.email,
        newEmail,
        otp: validEmailChgOtp,
      });
    expect([400, 429]).toContain(replayValidRes.status);
    expect(replayValidRes.body.success).toBe(false);

    // Confirm account-deletion OTP persistence across RAM eviction / worker hop using a fresh user
    const u2 = await registerAuthenticatedUser('sd', ts + 5);
    const verifSend = await request(app)
      .post('/api/auth/send-verify-email-otp')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, email: u2.email });
    expect(verifSend.status).toBe(200);
    expect(verifSend.body.success).toBe(true);
    expect(verifSend.body.code).toMatch(/^\d{6}$/);

    const verifConfirm = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, email: u2.email, otp: verifSend.body.code });
    expect(verifConfirm.status).toBe(200);
    expect(verifConfirm.body.user.emailVerified).toBe(true);

    // Configure PIN step-up before account deletion
    const pinUpdate = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, pinCode: '2468', currentPassword: u2.password });
    expect(pinUpdate.status).toBe(200);

    const stepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, action: 'DELETE_ACCOUNT', pinCode: '2468' });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.stepUpToken).toBeTruthy();

    const delOtpRes = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, password: u2.password, stepUpToken: stepRes.body.stepUpToken });
    expect(delOtpRes.status).toBe(200);
    expect(delOtpRes.body.success).toBe(true);

    const getOtpRes = await request(app)
      .get('/api/test/get-otp')
      .query({ userId: u2.user.id, email: u2.email });
    expect(getOtpRes.status).toBe(200);
    const delOtp = getOtpRes.body.otp;
    expect(delOtp).toMatch(/^\d{6}$/);

    const wrongDelOtp = delOtp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) {
      const sStep = await request(app)
        .post('/api/security/verify-step-up')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({ userId: u2.user.id, action: 'DELETE_ACCOUNT', pinCode: '2468' });
      const failDel = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({
          userId: u2.user.id,
          password: u2.password,
          otp: wrongDelOtp,
          stepUpToken: sStep.body.stepUpToken,
          secureDelete: true,
        });
      expect(failDel.status).toBe(401);
      expect(failDel.body.invalidOtp).toBe(true);
    }

    // Simulate RAM restart/serverless worker switch by clearing in-memory pendingAccountDeletions Map
    pendingAccountDeletions.clear();

    // 4th wrong attempt still loads persisted failedAttempts=3 from split storage -> becomes 4
    const sStep4 = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, action: 'DELETE_ACCOUNT', pinCode: '2468' });
    const failDel4 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        userId: u2.user.id,
        password: u2.password,
        otp: wrongDelOtp,
        stepUpToken: sStep4.body.stepUpToken,
        secureDelete: true,
      });
    expect(failDel4.status).toBe(401);

    // 5th wrong attempt triggers 429 otpLocked across restart!
    const sStep5 = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.user.id, action: 'DELETE_ACCOUNT', pinCode: '2468' });
    const failDel5 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        userId: u2.user.id,
        password: u2.password,
        otp: wrongDelOtp,
        stepUpToken: sStep5.body.stepUpToken,
        secureDelete: true,
      });
    expect(failDel5.status).toBe(429);
    expect(failDel5.body.otpLocked).toBe(true);
  });

  it('prevents cross-tenant walletCash/ledger overwrite when using generic accountId=acc_current', async () => {
    const ts = (Date.now() % 1000000) + 10;
    const victim = await registerAuthenticatedUser('sv', ts);
    const attacker = await registerAuthenticatedUser('sa', ts + 1);

    // Victim walletCash is seeded server-side to 500; client sync/backup cannot overwrite it
    const victimSeed = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${victim.token}`)
      .send({
        userId: victim.user.id,
        mode: 'ONLINE',
        walletCash: 500,
        currency: 'USD',
      });
    expect(victimSeed.status).toBe(200);
    expect(victimSeed.body.walletCash).toBe(500);

    const victimBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${victim.token}`)
      .send({
        userId: victim.user.id,
        username: victim.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 9999,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
    expect(victimBackup.status).toBe(200);
    expect(victimBackup.body.walletCash).toBe(500);

    // Attacker tries syncing walletCash=9999 (blocked) & backup with accountId=acc_current
    const attackerWalletSync = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        username: attacker.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 9999,
        currency: 'USD',
      });
    expect(attackerWalletSync.status).toBe(403);

    const attackerBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        username: attacker.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 8888,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
    expect(attackerBackup.status).toBe(200);
    expect(attackerBackup.body.walletCash).toBe(0);

    // Victim's ledger MUST remain at 500 (never overwritten by attacker's acc_current sync)
    const victimRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${victim.token}`)
      .query({ userId: victim.user.id, accountId: 'acc_current', mode: 'ONLINE' });
    expect(victimRestore.status).toBe(200);
    expect(victimRestore.body.walletCash).toBe(500);
  });

  it('enforces isProdRuntime() on test endpoints and avoids OTP leakage in production', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origVercelEnv = process.env.VERCEL_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const r1 = await request(app).post('/api/test/backdate-pending-request').send({ transactionId: 'tx_1' });
      expect(r1.status).toBe(403);
      const r2 = await request(app).post('/api/test/backdate-otp-rate-limit').send({ identifiers: ['a'], shiftMs: 1000 });
      expect(r2.status).toBe(403);

      // Even if NODE_ENV is misconfigured to 'test', VERCEL_ENV=production must enforce production guards
      process.env.NODE_ENV = 'test';
      process.env.VERCEL_ENV = 'production';
      const r3 = await request(app).post('/api/test/backdate-pending-request').send({ transactionId: 'tx_1' });
      expect(r3.status).toBe(403);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercelEnv;
    }
  });

  it('generates client UUIDs and ID suffixes using CSPRNG helpers without Math.random()', () => {
    const uuid = createUuidV4();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

    const s1 = generateSecureIdSuffix(8);
    const s2 = generateSecureIdSuffix(8);
    expect(s1.length).toBe(8);
    expect(s2.length).toBe(8);
    expect(s1).not.toBe(s2);

    for (let i = 0; i < 20; i++) {
      const n = getSecureRandomInt(2, 10);
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThan(10);
    }
  });

  it('rejects mismatched newEmail on verify-email-change and verifies ECDSA biometric step-up + disable round-trip', async () => {
    const ts = (Date.now() % 1000000) + 25;
    const u = await registerAuthenticatedUser('sw', ts);

    // 1. verify-email-change must reject when req.body.newEmail does not match pending.newEmail
    const intendedEmail = `intended_${ts}@example.com`;
    const sendChg = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: u.email, currentPassword: u.password, newEmail: intendedEmail });
    expect(sendChg.status).toBe(200);
    const otp = sendChg.body.code;
    expect(otp).toMatch(/^\d{6}$/);

    const mismatchRes = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentEmail: u.email,
        newEmail: `wrong_${ts}@example.com`,
        otp,
      });
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body.success).toBe(false);

    // 2. Register ECDSA P-256 public key (SPKI) and verify cryptographic challenge-response step-up for DELETE_ACCOUNT
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiB64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
    const credentialId = `cred_test_${ts}`;

    const regNoAuth = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ credentialId, publicKeySpki: spkiB64 });
    expect(regNoAuth.status).toBe(403);

    const regChRes = await request(app)
      .post('/api/security/webauthn-challenge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(regChRes.status).toBe(200);
    const regChallenge = String(regChRes.body.challenge);
    const regSig = crypto.sign('sha256', Buffer.from(regChallenge, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });

    const regBio = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        credentialId,
        publicKeySpki: spkiB64,
        currentPassword: u.password,
        challenge: regChallenge,
        signature: regSig.toString('base64url'),
      });
    expect(regBio.status).toBe(200);
    expect(regBio.body.biometricsEnabled).toBe(true);

    // Deleting without stepUpToken while biometricsEnabled=true must return 403 stepUpRequired
    const blockedDel = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, secureDelete: true });
    expect(blockedDel.status).toBe(403);
    expect(blockedDel.body.stepUpRequired).toBe(true);

    // Request challenge and sign with P-256 private key using IEEE P1363 (matching browser WebCrypto SubtleCrypto)
    const chRes = await request(app)
      .post('/api/security/webauthn-challenge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(chRes.status).toBe(200);
    const challenge = String(chRes.body.challenge);
    const sigBuf = crypto.sign('sha256', Buffer.from(challenge, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });

    const stepUpRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        action: 'DELETE_ACCOUNT',
        biometricVerified: true,
        credentialId,
        signature: sigBuf.toString('base64url'),
        challenge,
      });
    expect(stepUpRes.status).toBe(200);
    expect(stepUpRes.body.stepUpToken).toBeTruthy();

    // Disabling biometrics WITHOUT stepUpToken or password must be rejected (403 stepUpRequired)
    const unauthOffRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, biometricsEnabled: false });
    expect(unauthOffRes.status).toBe(403);
    expect(unauthOffRes.body.stepUpRequired).toBe(true);

    // Toggling biometrics OFF via update-profile with signed UPDATE_SECURITY_LOCK step-up succeeds cleanly
    const chLockRes = await request(app)
      .post('/api/security/webauthn-challenge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({});
    expect(chLockRes.status).toBe(200);
    const sigLockBuf = crypto.sign('sha256', Buffer.from(String(chLockRes.body.challenge), 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const lockStepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        action: 'UPDATE_SECURITY_LOCK',
        biometricVerified: true,
        credentialId,
        signature: sigLockBuf.toString('base64url'),
        challenge: chLockRes.body.challenge,
      });
    expect(lockStepRes.status).toBe(200);

    const offRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, biometricsEnabled: false, stepUpToken: lockStepRes.body.stepUpToken });
    expect(offRes.status).toBe(200);
    expect(offRes.body.user.biometricsEnabled).toBe(false);
  });

  it('blocks cross-account privilege escalation via /api/sync/accounts and redacts failed OTP logs on register-verify', async () => {
    const ts = (Date.now() % 1000000) + 40;
    const victim = await registerAuthenticatedUser('vh', ts);
    const attacker = await registerAuthenticatedUser('ah', ts + 1);

    // 1. Attacker attempts to link/overwrite victim's registered account as a sub-account
    const hijackRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        accounts: [
          {
            id: victim.user.id,
            name: 'Hijacked Name',
            username: `hijacked_${ts}`,
            email: `hijacked_${ts}@example.com`,
            mode: 'ONLINE',
          },
        ],
      });
    expect(hijackRes.status).toBe(403);
    expect(hijackRes.body.success).toBe(false);

    // Victim profile remains completely untouched
    const victimMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${victim.token}`);
    expect(victimMe.status).toBe(200);
    expect(victimMe.body.user.name).toBe(`User vh`);
    expect(victimMe.body.user.username).toBe(victim.username);
    expect(victimMe.body.user.email).toBe(victim.email);

    // Attacker still cannot act for victim via restore or update-profile
    const attackerRestoreVictim = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${attacker.token}`)
      .query({ userId: victim.user.id, mode: 'ONLINE' });
    expect(attackerRestoreVictim.status).toBe(403);

    const attackerUpdateVictim = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({ userId: victim.user.id, name: 'Pwned' });
    expect(attackerUpdateVictim.status).toBe(403);

    // Legitimate parent sync of own account + owned sub-account continues to work cleanly
    const ownSubId = `acc_sub_legit_${ts}`;
    const legitSync = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        accounts: [
          {
            id: attacker.user.id,
            name: 'Legit Owner Updated',
            username: attacker.username,
            email: attacker.email,
            mode: 'ONLINE',
          },
          {
            id: ownSubId,
            name: 'Owned Sub',
            username: `owned_sub_${ts}`,
            email: `owned_sub_${ts}@example.com`,
            mode: 'ONLINE',
          },
        ],
      });
    expect(legitSync.status).toBe(200);

    // 2. Wrong OTP on register-verify must NOT log the real OTP in stdout/stderr logs
    const regEmail = `otplog_${ts}@example.com`;
    const regUser = `otplog_${ts}`;
    const activeOtp = '654321';
    pendingRegistrations.set(regEmail, {
      otp: activeOtp,
      expiresAt: Date.now() + 10 * 60 * 1000,
      lastSentAt: Date.now(),
      failedAttempts: 0,
      userData: {
        id: `usr_otplog_${ts}`,
        username: regUser,
        email: regEmail,
        password: 'Str0ng!Password123',
        name: 'OTP Log Check',
      },
    });

    const loggedOutput: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = (...args: any[]) => {
      loggedOutput.push(args.map((a) => String(a)).join(' '));
      origLog(...args);
    };
    console.warn = (...args: any[]) => {
      loggedOutput.push(args.map((a) => String(a)).join(' '));
      origWarn(...args);
    };
    try {
      const wrongOtp = '000000';
      const badVerify = await request(app)
        .post('/api/auth/register-verify')
        .send({ email: regEmail, otp: wrongOtp });
      expect(badVerify.status).toBe(400);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      pendingRegistrations.delete(regEmail);
    }
    const combinedLogs = loggedOutput.join('\n');
    expect(combinedLogs).not.toContain(activeOtp);
    expect(combinedLogs).not.toContain('Expected:');
  });

  it('requires password for unverified email changes and flips verified accounts to unverified on new email', async () => {
    const ts = (Date.now() % 1000000) + 55;
    const u = await registerAuthenticatedUser('em', ts);

    // 1. Unverified email change WITHOUT currentPassword must fail 401 requiresPassword
    const noPwRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: u.email, newEmail: `nopw_${ts}@example.com` });
    expect(noPwRes.status).toBe(401);
    expect(noPwRes.body.requiresPassword).toBe(true);

    // 2. Wrong password fails 401 invalidPassword
    const wrongPwRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: u.email, currentPassword: 'Wrong!Password99', newEmail: `badpw_${ts}@example.com` });
    expect(wrongPwRes.status).toBe(401);
    expect(wrongPwRes.body.invalidPassword).toBe(true);

    // 3. Valid password for unverified account completes email change -> marks emailVerified=true
    const newUnverifEmail = `verified_after_${ts}@example.com`;
    const send1 = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: u.email, currentPassword: u.password, newEmail: newUnverifEmail });
    expect(send1.status).toBe(200);
    const verify1 = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: u.email, newEmail: newUnverifEmail, otp: send1.body.code });
    expect(verify1.status).toBe(200);
    expect(verify1.body.user.email).toBe(newUnverifEmail);
    expect(verify1.body.user.emailVerified).toBe(true);

    // 4. Verified account changing email sends OTP to old email -> applying new email sets emailVerified=false until verified
    const nextChangedEmail = `reverify_needed_${ts}@example.com`;
    const send2 = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: newUnverifEmail, newEmail: nextChangedEmail });
    expect(send2.status).toBe(200);
    expect(send2.body.isOldEmail).toBe(true);
    const verify2 = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentEmail: newUnverifEmail, newEmail: nextChangedEmail, otp: send2.body.code });
    expect(verify2.status).toBe(200);
    expect(verify2.body.user.email).toBe(nextChangedEmail);
    expect(verify2.body.user.emailVerified).toBe(false);
  });

  it('enforces creditor-only authority on partial-repayment, tri-currency-settle, and settle-multi-debt, plus walletCash credit', async () => {
    const ts = (Date.now() % 1000000) + 70;
    const creditor = await registerAuthenticatedUser('cr_fin', ts);
    const debtor = await registerAuthenticatedUser('db_fin', ts + 1);

    // Verify creditor and debtor emails so friend requests are permitted
    for (const party of [creditor, debtor]) {
      const vSend = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${party.token}`)
        .send({ userId: party.user.id, email: party.email });
      expect(vSend.status).toBe(200);
      const vConf = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${party.token}`)
        .send({ userId: party.user.id, email: party.email, otp: vSend.body.code });
      expect(vConf.status).toBe(200);
    }

    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ senderUsername: creditor.username, targetUsername: debtor.username });
    expect([200, 201]).toContain(fr.status);
    const frId = fr.body.request?.id || fr.body.id;
    await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ requestId: frId, action: 'ACCEPT', username: debtor.username });

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, walletCash: 500, currency: 'USD' });

    // Create 100 USD debt (creditor lent 100 USD to debtor)
    const txId = `tx_cred_auth_${ts}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        senderName: creditor.user.name,
        targetUsername: debtor.username,
        transaction: {
          id: txId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          amountInUSD: 100,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createRes.status).toBe(200);

    const confirmRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ responderUsername: debtor.username, senderUsername: creditor.username, actionType: 'CONFIRM', transactionId: txId });
    expect(confirmRes.status).toBe(200);

    // 1. Debtor CANNOT call partial-repayment directly -> 403 debtorDirectSettleForbidden
    const dbPartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ transactionId: txId, actorUsername: debtor.username, paymentAmount: 25 });
    expect(dbPartial.status).toBe(403);
    expect(dbPartial.body.debtorDirectSettleForbidden).toBe(true);

    // 2. Debtor CANNOT call settle-multi-debt directly -> 403 debtorDirectSettleForbidden
    const dbMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ payerUsername: debtor.username, recipientUsername: creditor.username, paymentAmount: 25, debtTransactionIds: [txId] });
    expect(dbMulti.status).toBe(403);
    expect(dbMulti.body.debtorDirectSettleForbidden).toBe(true);

    // 3. Debtor CANNOT call tri-currency-settle directly when rates are valid -> 403 debtorDirectSettleForbidden
    const dbTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'USD',
        settlementCurrency: 'EUR',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 10,
        payerUsername: debtor.username,
      });
    expect(dbTri.status).toBe(403);
    expect(dbTri.body.debtorDirectSettleForbidden).toBe(true);

    // 4. Creditor CAN execute partial-repayment and receives walletCash credit
    const restoreBefore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, mode: 'ONLINE' });
    const cashBefore = Number(restoreBefore.body.walletCash || 0);

    const crPartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ transactionId: txId, actorUsername: creditor.username, paymentAmount: 30, paymentCurrency: 'USD' });
    expect(crPartial.status).toBe(200);
    expect(crPartial.body.remainingAmount).toBe(70);

    const restoreAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, mode: 'ONLINE' });
    expect(Number(restoreAfter.body.walletCash)).toBeCloseTo(cashBefore + 30, 2);
  });

  it('enforces 24h sensitiveActionLockUntil on sync endpoints, blocks direct-tx IDOR via acc_current, enforces CSRF on cookie auth, and avoids localStorage token persistence', async () => {
    const ts = (Date.now() % 1000000) + 90;
    const u1 = await registerAuthenticatedUser('s_freeze', ts);
    const u2 = await registerAuthenticatedUser('s_other', ts + 1);

    // 1. CSRF middleware blocks cookie-authenticated mutation from untrusted Origin, allows valid Origin / Bearer
    const csrfBlocked = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Cookie', `fairshare_auth_token=${u1.token}`)
      .set('Origin', 'https://evil-attacker.example')
      .send({ userId: u1.user.id, walletCash: 100, mode: 'ONLINE' });
    expect(csrfBlocked.status).toBe(403);
    expect(csrfBlocked.body.csrfBlocked).toBe(true);

    // 2. delete-direct & edit-direct block cross-tenant access even with accountId=acc_current
    const victimBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        userId: u2.user.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 250,
        currency: 'USD',
        contacts: [{ id: `c_${ts}`, name: 'Local Contact', balance: -50, currency: 'USD', mode: 'ONLINE', isFriend: false }],
        transactions: [{ id: `tx_dir_${ts}`, contactName: 'Local Contact', signedAmount: -50, originalAmount: 50, originalCurrency: 'USD', isDirectDebt: true, mode: 'ONLINE', status: 'CONFIRMED' }],
      });
    expect(victimBackup.status).toBe(200);

    const editCross = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ transactionId: `tx_dir_${ts}`, accountId: 'acc_current', updates: { originalAmount: 1 }, mode: 'ONLINE' });
    expect([403, 404]).toContain(editCross.status);

    const delCross = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ transactionId: `tx_dir_${ts}`, accountId: 'acc_current', mode: 'ONLINE' });
    expect([403, 404]).toContain(delCross.status);

    // 3. Changing password triggers 24h freeze blocking /api/sync/backup & /api/sync/wallet-cash
    const newPass = 'N3wStr0ng!Pass789';
    const chgPass = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ userId: u1.user.id, oldPassword: u1.password, newPassword: newPass, confirmPassword: newPass });
    expect(chgPass.status).toBe(200);
    const rotatedToken = chgPass.body.token || u1.token;

    // Old token must be revoked after password change
    const oldTokenCheck = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${u1.token}`);
    expect(oldTokenCheck.status).toBe(401);

    const frozenBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${rotatedToken}`)
      .send({ userId: u1.user.id, mode: 'ONLINE', walletCash: 100, contacts: [], transactions: [] });
    expect(frozenBackup.status).toBe(403);
    expect(frozenBackup.body.sensitiveActionFrozen).toBe(true);

    const frozenCash = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${rotatedToken}`)
      .send({ userId: u1.user.id, walletCash: 99, mode: 'ONLINE' });
    expect(frozenCash.status).toBe(403);
    expect(frozenCash.body.sensitiveActionFrozen).toBe(true);

    // 4. Client saveSession must NOT persist raw auth tokens into localStorage
    const store: Record<string, string> = {};
    const origLs = (globalThis as any).localStorage;
    try {
      (globalThis as any).localStorage = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
      };
      apiService.saveSession(u1.user, u1.token);
      const rawSession = store['fairshare_auth_session_v1'];
      expect(rawSession).toBeTruthy();
      const parsed = JSON.parse(rawSession);
      expect(parsed.user?.id).toBe(u1.user.id);
      expect(parsed.token).toBeUndefined();
      expect(rawSession).not.toContain(u1.token);
    } finally {
      apiService.clearSession();
      (globalThis as any).localStorage = origLs;
    }
  });
});
