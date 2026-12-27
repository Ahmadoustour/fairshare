import crypto from 'crypto';
import request from 'supertest';
import {
  app,
  base32ToBuffer,
  consumedStepUpTokens,
  idempotencyCache,
  pendingRegistrations,
  stepUpTokens,
  txCancelRateLimitStore,
  txWriteRateLimitStore,
} from '../api/index';

const BROWSER_UA = 'Mozilla/5.0 FairShare-IdempotencyConcurrencyTest';

function apiReq() {
  return request(app);
}

function clearRateLimitsFor(...ids: string[]) {
  for (const id of ids) {
    const key = String(id || '').trim().toLowerCase();
    if (!key) continue;
    txWriteRateLimitStore.delete(`txw:sub:${key}`);
    txCancelRateLimitStore.delete(`txc:sub:${key}`);
  }
}

function computeTotpCode(secretBase32: string, stepOffset = 0): string {
  const key = base32ToBuffer(secretBase32);
  const counter = Math.floor(Date.now() / 30000) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

async function getBotToken(): Promise<string> {
  const ch = await apiReq().get('/api/auth/bot-challenge').set('User-Agent', BROWSER_UA);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await apiReq()
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', BROWSER_UA)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createVerifiedUser(prefix: string, seed: number, initialCash = 5_000, customEmail?: string) {
  const username = `${prefix}_${seed}`.toLowerCase();
  const email = customEmail || `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('User-Agent', BROWSER_UA)
    .send({ name: `User ${username}`, username, email, password, botToken });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await apiReq()
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
  const ver = await apiReq()
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id, otp: otpReq.body.code });
  expect(ver.status).toBe(200);

  const seedRes = await apiReq()
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, walletCash: initialCash, currency: 'USD', walletCurrency: 'USD' });
  expect(seedRes.status).toBe(200);

  return { user, token, email, password, username };
}

type TestUser = Awaited<ReturnType<typeof createVerifiedUser>>;

async function connectFriends(a: TestUser, b: TestUser) {
  const fr = await apiReq()
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({
      senderUserId: a.user.id,
      senderUsername: a.username,
      senderName: a.user.name,
      targetUsername: b.username,
    });
  expect(fr.status).toBe(200);
  const reqId = fr.body?.request?.id;
  expect(reqId).toBeTruthy();

  const acc = await apiReq()
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({
      requestId: reqId,
      responderUsername: b.username,
      action: 'ACCEPT',
    });
  expect(acc.status).toBe(200);
}

describe('Idempotency, Concurrency Locks, Cache Bounds & Anti-Replay Matrix', () => {
  const ts = Date.now() % 1_000_000;
  let alice: TestUser;
  let bob: TestUser;
  let charlie: TestUser;

  beforeAll(async () => {
    await apiReq().post('/api/test/reset').set('x-fairshare-test', 'true');
    alice = await createVerifiedUser('idalice', ts, 10_000);
    bob = await createVerifiedUser('idbob', ts, 10_000);
    charlie = await createVerifiedUser('idchar', ts, 10_000);
  });

  const pullTransactions = async (u: TestUser): Promise<any[]> => {
    const res = await apiReq()
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, username: u.username, mode: 'ONLINE' });
    expect(res.status).toBe(200);
    return Array.isArray(res.body?.transactions) ? res.body.transactions : [];
  };

  describe('1. consumeStepUpTokenAtomic (/api/security/consume-step-up)', () => {
    it('allows strictly 1 winner on concurrent step-up token replay and blocks subsequent reuse', async () => {
      const tok = `stu_conc_${ts}_${Math.random().toString(36).slice(2)}`;
      stepUpTokens.set(tok, {
        userId: alice.user.id,
        action: 'UPDATE_SECURITY_LOCK',
        expiresAt: Date.now() + 5 * 60 * 1000,
      });

      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          apiReq()
            .post('/api/security/consume-step-up')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ stepUpToken: tok, action: 'UPDATE_SECURITY_LOCK', userId: alice.user.id })
        )
      );

      const okCount = responses.filter((r) => r.status === 200 && r.body.consumed === true).length;
      const consumedCount = responses.filter((r) => r.status === 401 && r.body.tokenAlreadyConsumed === true).length;
      expect(okCount).toBe(1);
      expect(consumedCount).toBe(3);

      // Re-using after completion must remain blocked
      const after = await apiReq()
        .post('/api/security/consume-step-up')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ stepUpToken: tok, action: 'UPDATE_SECURITY_LOCK', userId: alice.user.id });
      expect(after.status).toBe(401);
      expect(after.body.tokenAlreadyConsumed).toBe(true);
    });

    it('burns step-up token on action mismatch and owner mismatch', async () => {
      const mismatchTok = `stu_act_${ts}`;
      stepUpTokens.set(mismatchTok, {
        userId: alice.user.id,
        action: 'DELETE_ACCOUNT',
        expiresAt: Date.now() + 5 * 60 * 1000,
      });

      const wrongAction = await apiReq()
        .post('/api/security/consume-step-up')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ stepUpToken: mismatchTok, action: 'UPDATE_SECURITY_LOCK', userId: alice.user.id });
      expect(wrongAction.status).toBe(403);
      expect(wrongAction.body.actionMismatch).toBe(true);

      // Token must now be burned even with the originally valid action
      const rightActionAfterBurn = await apiReq()
        .post('/api/security/consume-step-up')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ stepUpToken: mismatchTok, action: 'DELETE_ACCOUNT', userId: alice.user.id });
      expect(rightActionAfterBurn.status).toBe(401);
      expect(rightActionAfterBurn.body.tokenAlreadyConsumed).toBe(true);

      const ownerTok = `stu_own_${ts}`;
      stepUpTokens.set(ownerTok, {
        userId: alice.user.id,
        action: 'UPDATE_SECURITY_LOCK',
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
      const wrongOwner = await apiReq()
        .post('/api/security/consume-step-up')
        .set('Authorization', `Bearer ${bob.token}`)
        .send({ stepUpToken: ownerTok, action: 'UPDATE_SECURITY_LOCK', userId: bob.user.id });
      expect(wrongOwner.status).toBe(403);
      expect(consumedStepUpTokens.has(ownerTok)).toBe(true);
    });
  });

  describe('2. register-resend-otp idempotency & reg_pending lock unification', () => {
    it('replays identical response on same x-idempotency-key without triggering cooldown 429 and serializes with register-verify', async () => {
      const botToken = await getBotToken();
      const rawEmail = `reg.race.${ts}@gmail.com`;
      const aliasEmail = `regrace${ts}@gmail.com`;
      const uname = `regrace_${ts}`;

      const init = await apiReq()
        .post('/api/auth/register-init')
        .set('User-Agent', BROWSER_UA)
        .send({ name: 'Reg Race', username: uname, email: rawEmail, password: 'Str0ng!Password123', botToken });
      expect(init.status).toBe(201);

      // Use pending registration if route requires verify or seed pending record directly for resend test
      pendingRegistrations.set(rawEmail, {
        name: 'Reg Race',
        username: uname,
        email: rawEmail,
        passwordHash: 'placeholder',
        otpCode: '123456',
        expiresAt: Date.now() + 10 * 60 * 1000,
        attempts: 0,
        lastSentAt: Date.now() - 120_000,
        resendCount: 0,
      } as any);

      const idempKey = `resend-idemp-${ts}`;
      const r1 = await apiReq()
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', BROWSER_UA)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', idempKey)
        .send({ email: rawEmail });
      expect(r1.status).toBe(200);

      // Immediate replay with SAME idempotencyKey (no cooldown bypass header!) must replay cached 200
      const r2 = await apiReq()
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', BROWSER_UA)
        .set('x-idempotency-key', idempKey)
        .send({ email: rawEmail });
      expect(r2.status).toBe(200);
      expect(r2.body.isIdempotentReplay).toBe(true);

      // Concurrent register-verify (canonical alias) x register-resend-otp must serialize without 500
      const [verifyRes, resendRes] = await Promise.all([
        apiReq()
          .post('/api/auth/register-verify')
          .set('User-Agent', BROWSER_UA)
          .send({ email: aliasEmail, otp: '000000' }),
        apiReq()
          .post('/api/auth/register-resend-otp')
          .set('User-Agent', BROWSER_UA)
          .set('x-bypass-cooldown', 'true')
          .send({ email: rawEmail }),
      ]);
      expect(verifyRes.status).toBeLessThan(500);
      expect(resendRes.status).toBeLessThan(500);
      pendingRegistrations.delete(rawEmail);
      pendingRegistrations.delete(aliasEmail);
    });
  });

  describe('3. Concurrent OTP Consumption (verify email / reset password / email change)', () => {
    it('confirm-verify-email-otp allows strictly 1 success under concurrent valid OTP replay and handles 5 wrong attempts', async () => {
      const u = await createVerifiedUser('otpev', ts, 1000);
      const sendRes = await apiReq()
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.user.id });
      expect(sendRes.status).toBe(200);
      const code = sendRes.body.code;

      const concurrent = await Promise.all(
        Array.from({ length: 3 }, () =>
          apiReq()
            .post('/api/auth/confirm-verify-email-otp')
            .set('Authorization', `Bearer ${u.token}`)
            .send({ email: u.email, userId: u.user.id, otp: code })
        )
      );
      expect(concurrent.filter((r) => r.status === 200).length).toBe(1);
      expect(concurrent.every((r) => r.status < 500)).toBe(true);

      const sendRes2 = await apiReq()
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.user.id });
      expect(sendRes2.status).toBe(200);
      const wrongs = await Promise.all(
        Array.from({ length: 5 }, () =>
          apiReq()
            .post('/api/auth/confirm-verify-email-otp')
            .set('Authorization', `Bearer ${u.token}`)
            .send({ email: u.email, userId: u.user.id, otp: '999999' })
        )
      );
      expect(wrongs.every((r) => r.status >= 400 && r.status < 500)).toBe(true);
    });

    it('reset-password-with-otp allows strictly 1 success under concurrent valid OTP replay', async () => {
      const u = await createVerifiedUser('otprst', ts, 1000);
      const sendRes = await apiReq()
        .post('/api/auth/send-reset-otp')
        .set('User-Agent', BROWSER_UA)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, identifier: u.email });
      expect(sendRes.status).toBe(200);
      const code = sendRes.body.code;

      const concurrent = await Promise.all(
        Array.from({ length: 3 }, () =>
          apiReq()
            .post('/api/auth/reset-password-with-otp')
            .set('User-Agent', BROWSER_UA)
            .send({
              email: u.email,
              identifier: u.email,
              otp: code,
              newPassword: 'NewStr0ng!Password456',
              confirmPassword: 'NewStr0ng!Password456',
            })
        )
      );
      expect(concurrent.filter((r) => r.status === 200).length).toBe(1);
      expect(concurrent.every((r) => r.status < 500)).toBe(true);
    });

    it('verify-email-change allows strictly 1 success under concurrent valid OTP replay', async () => {
      const u = await createVerifiedUser('otpemc', ts, 1000);
      const newEmail = `otpemc_new_${ts}@example.com`;
      const sendRes = await apiReq()
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u.user.id, currentEmail: u.email, newEmail, password: u.password });
      expect(sendRes.status).toBe(200);
      const code = sendRes.body.code;

      const concurrent = await Promise.all(
        Array.from({ length: 3 }, () =>
          apiReq()
            .post('/api/auth/verify-email-change')
            .set('Authorization', `Bearer ${u.token}`)
            .send({ userId: u.user.id, newEmail, otp: code })
        )
      );
      expect(concurrent.filter((r) => r.status === 200).length).toBe(1);
      expect(concurrent.every((r) => r.status < 500)).toBe(true);
    });
  });

  describe('4. 2FA Locks & Concurrent Backup Code Anti-Replay', () => {
    it('serializes setup/enable/regenerate/disable and allows strictly 1 login per single-use backupCode', async () => {
      const u = await createVerifiedUser('tfausr', ts, 1000);

      const setupRes = await Promise.all([
        apiReq()
          .post('/api/auth/2fa/setup')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.user.id, currentPassword: u.password }),
        apiReq()
          .post('/api/auth/2fa/setup')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.user.id, currentPassword: u.password }),
      ]);
      expect(setupRes.every((r) => r.status === 200 && Boolean(r.body.secret))).toBe(true);

      // Re-run single setup to grab deterministic active pending secret
      const finalSetup = await apiReq()
        .post('/api/auth/2fa/setup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, currentPassword: u.password });
      expect(finalSetup.status).toBe(200);
      const secret = finalSetup.body.secret as string;
      const validTotp = computeTotpCode(secret);

      const enableRes = await apiReq()
        .post('/api/auth/2fa/enable')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, password: u.password, totpCode: validTotp });
      expect(enableRes.status).toBe(200);
      const backupCodes: string[] = enableRes.body.backupCodes;
      expect(Array.isArray(backupCodes) && backupCodes.length >= 2).toBe(true);

      // Concurrent login using the EXACT same single-use backup code
      const sharedBackupCode = backupCodes[0];
      const loginAttempts = await Promise.all([
        apiReq()
          .post('/api/auth/login')
          .set('User-Agent', BROWSER_UA)
          .send({ identifier: u.email, password: u.password, backupCode: sharedBackupCode }),
        apiReq()
          .post('/api/auth/login')
          .set('User-Agent', BROWSER_UA)
          .send({ identifier: u.email, password: u.password, backupCode: sharedBackupCode }),
      ]);
      expect(loginAttempts.filter((r) => r.status === 200).length).toBe(1);
      expect(loginAttempts.filter((r) => r.status === 401).length).toBe(1);

      // Concurrent regenerate & disable using remaining backup code must serialize cleanly (no 500)
      const [regenRes, disableRes] = await Promise.all([
        apiReq()
          .post('/api/auth/2fa/backup-codes/regenerate')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.user.id, password: u.password, backupCode: backupCodes[1] }),
        apiReq()
          .post('/api/auth/2fa/disable')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.user.id, password: u.password, backupCode: backupCodes[1] }),
      ]);
      expect(regenRes.status).toBeLessThan(500);
      expect(disableRes.status).toBeLessThan(500);
      // At most one can consume backupCodes[1]
      expect([regenRes, disableRes].filter((r) => r.status === 200).length).toBe(1);
    });
  });

  describe('5. /api/sync/wallet-cash & /api/sync/accounts idempotency & version conflict', () => {
    it('enforces expectedWalletCashVersion 409 staleWalletVersion, idempotency replay, isolation & 403 server authority', async () => {
      // Trigger currency conversion so walletCashVersion increments above 0
      const conv1 = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ userId: alice.user.id, accountId: alice.user.id, walletCurrency: 'EUR', mode: 'ONLINE' });
      expect(conv1.status).toBe(200);
      const currentVer = Number(conv1.body.walletCashVersion || 1);
      expect(currentVer).toBeGreaterThanOrEqual(1);

      // Stale expectedWalletCashVersion must return 409 staleWalletVersion
      const stale = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({
          userId: alice.user.id,
          accountId: alice.user.id,
          walletCurrency: 'USD',
          expectedWalletCashVersion: currentVer - 1,
          mode: 'ONLINE',
        });
      expect(stale.status).toBe(409);
      expect(stale.body.conflict).toBe(true);
      expect(stale.body.staleWalletVersion).toBe(true);

      // Tampering walletCash directly must still return 403 walletCashServerAuthoritative
      const tamper = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ userId: alice.user.id, accountId: alice.user.id, walletCash: 999999, mode: 'ONLINE' });
      expect(tamper.status).toBe(403);
      expect(tamper.body.walletCashServerAuthoritative).toBe(true);

      // Valid version + idempotencyKey replay
      const wcKey = `wc-idemp-${ts}`;
      const ok1 = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', wcKey)
        .send({
          userId: alice.user.id,
          accountId: alice.user.id,
          walletCurrency: 'USD',
          expectedWalletCashVersion: currentVer,
          mode: 'ONLINE',
        });
      expect(ok1.status).toBe(200);
      expect(ok1.body.isIdempotentReplay).toBeUndefined();

      const ok2 = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', wcKey)
        .send({
          userId: alice.user.id,
          accountId: alice.user.id,
          walletCurrency: 'USD',
          expectedWalletCashVersion: currentVer,
          mode: 'ONLINE',
        });
      expect(ok2.status).toBe(200);
      expect(ok2.body.isIdempotentReplay).toBe(true);

      // Cross-user isolation: Bob using Alice's idempotencyKey must NOT replay Alice's cached response
      const bobWc = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-idempotency-key', wcKey)
        .send({ userId: bob.user.id, accountId: bob.user.id, walletCurrency: 'USD', mode: 'ONLINE' });
      expect(bobWc.status).toBe(200);
      expect(bobWc.body.isIdempotentReplay).toBeUndefined();
    });

    it('/api/sync/accounts supports idempotencyKey replay, concurrency, and cross-user isolation', async () => {
      const accKey = `acc-idemp-${ts}`;
      const payload = {
        userId: alice.user.id,
        accounts: [
          {
            id: alice.user.id,
            name: alice.user.name,
            username: alice.username,
            email: alice.email,
            currency: 'USD',
          },
        ],
      };

      const first = await apiReq()
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', accKey)
        .send(payload);
      expect(first.status).toBe(200);

      const replay = await apiReq()
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', accKey)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.isIdempotentReplay).toBe(true);

      // Cross-user isolation
      const bobRes = await apiReq()
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-idempotency-key', accKey)
        .send({
          userId: bob.user.id,
          accounts: [
            { id: bob.user.id, name: bob.user.name, username: bob.username, email: bob.email, currency: 'USD' },
          ],
        });
      expect(bobRes.status).toBe(200);
      expect(bobRes.body.isIdempotentReplay).toBeUndefined();

      // Concurrent sync calls serialize cleanly
      const conc = await Promise.all([
        apiReq().post('/api/sync/accounts').set('Authorization', `Bearer ${alice.token}`).send(payload),
        apiReq().post('/api/sync/accounts').set('Authorization', `Bearer ${alice.token}`).send(payload),
      ]);
      expect(conc.every((r) => r.status === 200)).toBe(true);
    });
  });

  describe('6. Friends endpoints idempotency & activeUnfriendLocks', () => {
    it('replays send-request, respond (ACCEPT/REJECT), and remove via idempotencyKey and handles concurrent remove', async () => {
      const sendKey = `fr-send-${ts}`;
      const s1 = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', sendKey)
        .send({
          senderUserId: alice.user.id,
          senderUsername: alice.username,
          senderName: alice.user.name,
          targetUsername: bob.username,
        });
      expect(s1.status).toBe(200);
      const reqId = s1.body.request.id;

      const s2 = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', sendKey)
        .send({
          senderUserId: alice.user.id,
          senderUsername: alice.username,
          senderName: alice.user.name,
          targetUsername: bob.username,
        });
      expect(s2.status).toBe(200);
      expect(s2.body.isIdempotentReplay).toBe(true);
      expect(s2.body.request.id).toBe(reqId);

      // ACCEPT with idempotencyKey replay
      const accKey = `fr-acc-${ts}`;
      const a1 = await apiReq()
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-idempotency-key', accKey)
        .send({ requestId: reqId, responderUsername: bob.username, action: 'ACCEPT' });
      expect(a1.status).toBe(200);

      const a2 = await apiReq()
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-idempotency-key', accKey)
        .send({ requestId: reqId, responderUsername: bob.username, action: 'ACCEPT' });
      expect(a2.status).toBe(200);
      expect(a2.body.isIdempotentReplay).toBe(true);

      // Concurrent remove hits 200 + (409 inProgress or 200 idempotent replay)
      const rmKey = `fr-rm-${ts}`;
      const rmConc = await Promise.all([
        apiReq()
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-idempotency-key', rmKey)
          .send({ userId: alice.user.id, username: alice.username, targetUsername: bob.username }),
        apiReq()
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-idempotency-key', rmKey)
          .send({ userId: alice.user.id, username: alice.username, targetUsername: bob.username }),
      ]);
      expect(rmConc.every((r) => [200, 409].includes(r.status))).toBe(true);
      expect(rmConc.some((r) => r.status === 200)).toBe(true);

      const rmReplay = await apiReq()
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', rmKey)
        .send({ userId: alice.user.id, username: alice.username, targetUsername: bob.username });
      expect(rmReplay.status).toBe(200);
      expect(rmReplay.body.isIdempotentReplay).toBe(true);

      // REJECT with idempotencyKey replay on Alice -> Charlie
      const sCharlie = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({
          senderUserId: alice.user.id,
          senderUsername: alice.username,
          senderName: alice.user.name,
          targetUsername: charlie.username,
        });
      expect(sCharlie.status).toBe(200);
      const rejKey = `fr-rej-${ts}`;
      const rj1 = await apiReq()
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-idempotency-key', rejKey)
        .send({ requestId: sCharlie.body.request.id, responderUsername: charlie.username, action: 'REJECT' });
      expect(rj1.status).toBe(200);
      const rj2 = await apiReq()
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-idempotency-key', rejKey)
        .send({ requestId: sCharlie.body.request.id, responderUsername: charlie.username, action: 'REJECT' });
      expect(rj2.status).toBe(200);
      expect(rj2.body.isIdempotentReplay).toBe(true);

      // Mutual auto-accept idempotency replay (Bob -> Charlie, then Charlie -> Bob with idempotencyKey)
      const bcSend = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${bob.token}`)
        .send({
          senderUserId: bob.user.id,
          senderUsername: bob.username,
          senderName: bob.user.name,
          targetUsername: charlie.username,
        });
      expect(bcSend.status).toBe(200);

      const autoKey = `fr-auto-${ts}`;
      const cbAuto1 = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-idempotency-key', autoKey)
        .send({
          senderUserId: charlie.user.id,
          senderUsername: charlie.username,
          senderName: charlie.user.name,
          targetUsername: bob.username,
        });
      expect(cbAuto1.status).toBe(200);
      expect(cbAuto1.body.autoAccepted).toBe(true);

      const cbAuto2 = await apiReq()
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-idempotency-key', autoKey)
        .send({
          senderUserId: charlie.user.id,
          senderUsername: charlie.username,
          senderName: charlie.user.name,
          targetUsername: bob.username,
        });
      expect(cbAuto2.status).toBe(200);
      expect(cbAuto2.body.autoAccepted).toBe(true);
      expect(cbAuto2.body.isIdempotentReplay).toBe(true);
    });
  });

  describe('7. /api/transactions/create-direct idempotency, persistence & concurrency', () => {
    it('replays from memory AND from processedIdempotencyOps after cache clear, isolates users, and does not cache 400 errors', async () => {
      clearRateLimitsFor(alice.user.id, bob.user.id);
      const idempKey = `dir-idemp-${ts}`;
      const txId = `tx-dir-idemp-${ts}`;
      const body = {
        userId: alice.user.id,
        accountId: alice.user.id,
        username: alice.username,
        mode: 'ONLINE',
        transaction: {
          id: txId,
          originalAmount: 25,
          signedAmount: -25,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: new Date().toISOString(),
        },
      };

      const first = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', idempKey)
        .send(body);
      expect(first.status).toBe(200);

      // In-memory replay
      const memReplay = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', idempKey)
        .send(body);
      expect(memReplay.status).toBe(200);
      expect(memReplay.body.isIdempotentReplay).toBe(true);

      // Wipe in-memory idempotencyCache — must still replay from persisted processedIdempotencyOps
      idempotencyCache.clear();
      const persistedReplay = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', idempKey)
        .send(body);
      expect(persistedReplay.status).toBe(200);
      expect(persistedReplay.body.isIdempotentReplay).toBe(true);

      const aliceTxs = await pullTransactions(alice);
      expect(aliceTxs.filter((t) => t.id === txId).length).toBe(1);

      // Cross-user isolation: Bob reusing same idempotencyKey creates his own tx
      const bobBody = {
        userId: bob.user.id,
        accountId: bob.user.id,
        username: bob.username,
        mode: 'ONLINE',
        transaction: {
          id: `tx-dir-bob-${ts}`,
          originalAmount: 15,
          signedAmount: -15,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: new Date().toISOString(),
        },
      };
      const bobRes = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', idempKey)
        .send(bobBody);
      expect(bobRes.status).toBe(200);
      expect(bobRes.body.isIdempotentReplay).toBeUndefined();

      // Invalid ID (400) must NOT pollute idempotencyCache
      const badKey = `dir-bad-${ts}`;
      const badRes = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', badKey)
        .send({
          ...body,
          transaction: { ...body.transaction, id: `tx_mirror_bad_${ts}` },
        });
      expect(badRes.status).toBe(400);
      expect(idempotencyCache.has(`create_direct:${alice.user.id.toLowerCase()}:${badKey}`)).toBe(false);

      // Concurrent double-submit with same txId & idempotencyKey
      clearRateLimitsFor(alice.user.id);
      const raceKey = `dir-race-${ts}`;
      const raceTxId = `tx-dir-race-${ts}`;
      const raceBody = {
        ...body,
        transaction: { ...body.transaction, id: raceTxId, originalAmount: 30, signedAmount: -30 },
      };
      const raceResponses = await Promise.all([
        apiReq()
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-idempotency-key', raceKey)
          .send(raceBody),
        apiReq()
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-idempotency-key', raceKey)
          .send(raceBody),
      ]);
      expect(raceResponses.every((r) => [200, 409].includes(r.status))).toBe(true);
      const aliceAfterRace = await pullTransactions(alice);
      expect(aliceAfterRace.filter((t) => t.id === raceTxId).length).toBe(1);
    });
  });

  describe('8. sync-direct-batch replay, notifications idempotency & cache bounds', () => {
    it('replays sync-direct-batch with identical opIds without duplicating ledger entries', async () => {
      clearRateLimitsFor(charlie.user.id);
      const batchTxId = `tx-sbatch-${ts}`;
      const items = [
        {
          opId: `op-sbatch-${ts}`,
          accountId: charlie.user.id,
          transaction: {
            id: batchTxId,
            originalAmount: 18,
            signedAmount: -18,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        },
      ];
      const b1 = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: charlie.user.id, accountId: charlie.user.id, username: charlie.username, mode: 'ONLINE', items });
      expect(b1.status).toBe(200);

      const b2 = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: charlie.user.id, accountId: charlie.user.id, username: charlie.username, mode: 'ONLINE', items });
      expect(b2.status).toBe(200);

      const charlieTxs = await pullTransactions(charlie);
      expect(charlieTxs.filter((t) => t.id === batchTxId).length).toBe(1);
    });

    it('delete-direct prevents double refund under concurrent double-delete', async () => {
      clearRateLimitsFor(charlie.user.id);
      const delTxId = `tx-ddel-${ts}`;
      const created = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: charlie.user.id,
          accountId: charlie.user.id,
          username: charlie.username,
          mode: 'ONLINE',
          transaction: {
            id: delTxId,
            originalAmount: 42,
            signedAmount: -42,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        });
      expect(created.status).toBe(200);
      const balanceAfterCreate = Number(created.body.walletCash);

      const delResults = await Promise.all([
        apiReq()
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${charlie.token}`)
          .send({ userId: charlie.user.id, accountId: charlie.user.id, username: charlie.username, mode: 'ONLINE', transactionId: delTxId }),
        apiReq()
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${charlie.token}`)
          .send({ userId: charlie.user.id, accountId: charlie.user.id, username: charlie.username, mode: 'ONLINE', transactionId: delTxId }),
      ]);
      expect(delResults.every((r) => [200, 404, 409].includes(r.status))).toBe(true);

      const restore = await apiReq()
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${charlie.token}`)
        .send({ userId: charlie.user.id, accountId: charlie.user.id, username: charlie.username, mode: 'ONLINE' });
      expect(restore.status).toBe(200);
      // Refund must be applied at most once (+42, never +84)
      expect(Number(restore.body.walletCash)).toBeCloseTo(balanceAfterCreate + 42, 1);
    });

    it('notifications/read and notifications/delete are idempotent under repeated & concurrent calls', async () => {
      const readRes = await Promise.all([
        apiReq()
          .post('/api/notifications/read')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, markAll: true }),
        apiReq()
          .post('/api/notifications/read')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, markAll: true }),
      ]);
      expect(readRes.every((r) => r.status === 200)).toBe(true);

      const delRes = await Promise.all([
        apiReq()
          .post('/api/notifications/delete')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, notificationId: 'nonexistent-notif-id' }),
        apiReq()
          .post('/api/notifications/delete')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, notificationId: 'nonexistent-notif-id' }),
      ]);
      expect(delRes.every((r) => r.status === 200)).toBe(true);
    });

    it('prunes expired/overflow idempotencyCache entries when exceeding 5000 limit', async () => {
      idempotencyCache.clear();
      const expiredKey = `expired-key-${ts}`;
      idempotencyCache.set(expiredKey, { status: 200, body: { ok: true }, createdAt: Date.now() - 25 * 60 * 60 * 1000 });
      for (let i = 0; i < 5005; i++) {
        idempotencyCache.set(`fill-${i}`, { status: 200, body: { i }, createdAt: Date.now() });
      }
      expect(idempotencyCache.size).toBeGreaterThan(5000);

      // Trigger setIdempotencyCacheEntry -> pruneIdempotencyAndStepUpCaches via /api/sync/wallet-cash
      const trigger = await apiReq()
        .post('/api/sync/wallet-cash')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-idempotency-key', `prune-trigger-${ts}`)
        .send({ userId: alice.user.id, accountId: alice.user.id, walletCurrency: 'USD', mode: 'ONLINE' });
      expect(trigger.status).toBe(200);
      expect(idempotencyCache.has(expiredKey)).toBe(false);
      expect(idempotencyCache.size).toBeLessThanOrEqual(5001);
      idempotencyCache.clear();
    });

    it('retains >40 persisted idempotency ops (raised to 200 cap) in create-direct', async () => {
      clearRateLimitsFor(bob.user.id);
      const firstKey = `cap-op-0-${ts}`;
      const firstTxId = `tx-cap-0-${ts}`;
      const r0 = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', firstKey)
        .send({
          userId: bob.user.id,
          accountId: bob.user.id,
          username: bob.username,
          mode: 'ONLINE',
          transaction: {
            id: firstTxId,
            originalAmount: 1,
            signedAmount: -1,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        });
      expect(r0.status).toBe(200);

      // Execute 45 distinct create-direct ops (previously slice(-40) would have evicted firstKey!)
      for (let i = 1; i <= 45; i++) {
        clearRateLimitsFor(bob.user.id);
        const ri = await apiReq()
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${bob.token}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-idempotency-key', `cap-op-${i}-${ts}`)
          .send({
            userId: bob.user.id,
            accountId: bob.user.id,
            username: bob.username,
            mode: 'ONLINE',
            transaction: {
              id: `tx-cap-${i}-${ts}`,
              originalAmount: 1,
              signedAmount: -1,
              originalCurrency: 'USD',
              flowType: 'EXPENSE',
              isDirectCashflow: true,
              date: new Date().toISOString(),
            },
          });
        expect(ri.status).toBe(200);
      }

      // Clear memory cache — op #0 MUST still replay from persisted processedIdempotencyOps (cap 200)
      idempotencyCache.clear();
      const replay0 = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', firstKey)
        .send({
          userId: bob.user.id,
          accountId: bob.user.id,
          username: bob.username,
          mode: 'ONLINE',
          transaction: {
            id: firstTxId,
            originalAmount: 1,
            signedAmount: -1,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        });
      expect(replay0.status).toBe(200);
      expect(replay0.body.isIdempotentReplay).toBe(true);
    }, 60000);

    it('delete-account serializes concurrent deletion requests via activeAccountDeletionLocks', async () => {
      const victim = await createVerifiedUser('delrace', ts, 500);
      const otpReq = await apiReq()
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${victim.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.user.id, email: victim.email, password: victim.password });
      expect(otpReq.status).toBe(200);
      const code = otpReq.body.code;

      const conc = await Promise.all([
        apiReq()
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${victim.token}`)
          .send({ userId: victim.user.id, email: victim.email, password: victim.password, otp: code }),
        apiReq()
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${victim.token}`)
          .send({ userId: victim.user.id, email: victim.email, password: victim.password, otp: code }),
      ]);
      expect(conc.every((r) => [200, 400, 401, 404, 409].includes(r.status))).toBe(true);
      expect(conc.filter((r) => r.status === 200).length).toBe(1);
    });
  });
});
