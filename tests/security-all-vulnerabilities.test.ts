import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import viteConfigExport, { PWA_NAVIGATE_FALLBACK_DENYLIST } from '../vite.config.ts';
import {
  app,
  deepSanitize,
  getSafeServerErrorMessage,
  extractThreatContext,
  getMailTransporter,
  USERS_SPLIT_DIR,
  pendingAccountDeletions,
  stepUpTokens,
  consumedStepUpTokens,
} from '../api/index.ts';
import {
  createUuidV4,
  generateSecureIdSuffix,
  getSecureRandomInt,
} from '../src/utils/debtMatching';
import { hashLockSecret, verifyLockSecret } from '../src/utils/biometrics';
import { saveLocalCredential } from '../src/services/apiService';
import {
  protectLocalStorageValue,
  protectVaultAesGcmAsync,
  hydrateVaultAesGcmCache,
  clearVaultCacheForTest,
} from '../src/services/storageService';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(base32: string): Buffer {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secretBase32: string, step: number): string {
  const key = decodeBase32(secretBase32);
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1000000;
  return code.toString().padStart(6, '0');
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-Test'): Promise<string> {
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

async function createUser(prefix: string, seed: number, verifyEmail = true) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
    .send({
      name: `Name ${prefix} ${seed}`,
      username,
      email,
      password,
      botToken,
    });
  expect(reg.status).toBe(201);
  expect(reg.body.token).toMatch(/^fs_tok_/);

  const token = reg.body.token as string;
  const user = reg.body.user;

  if (verifyEmail) {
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
    expect(otpConf.body.user.emailVerified).toBe(true);
  }

  return { user, token, email, username, password };
}

describe('Comprehensive 17-Point Security Verification Suite', () => {
  const baseSeed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  // =========================================================================
  // 1. Broken Access Control / IDOR across sensitive routes
  // =========================================================================
  it('[1] enforces authentication (401) and ownership checks (403) across all protected API routes', async () => {
    const victim = await createUser('v1', baseSeed + 1);
    const attacker = await createUser('a1', baseSeed + 2);

    const unauthRoutes: Array<{ method: 'get' | 'post'; path: string; body?: any }> = [
      { method: 'post', path: '/api/auth/update-profile', body: { userId: victim.user.id, name: 'Hacked' } },
      { method: 'post', path: '/api/auth/2fa/setup', body: { userId: victim.user.id } },
      { method: 'post', path: '/api/auth/2fa/enable', body: { userId: victim.user.id, password: 'x', totpCode: '123456' } },
      { method: 'post', path: '/api/sync/backup', body: { userId: victim.user.id, accountId: victim.user.id, mode: 'ONLINE' } },
      { method: 'post', path: '/api/sync/restore', body: { userId: victim.user.id, accountId: victim.user.id, mode: 'ONLINE' } },
      { method: 'post', path: '/api/export-backup', body: { userId: victim.user.id } },
      { method: 'post', path: '/api/friends/send-request', body: { senderUsername: victim.username, targetUsername: attacker.username } },
      { method: 'get', path: `/api/notifications?username=${victim.username}` },
      { method: 'post', path: '/api/auth/send-verify-email-otp', body: { userId: victim.user.id, email: victim.email } },
      { method: 'post', path: '/api/auth/send-email-change-otp', body: { userId: victim.user.id, currentEmail: victim.email, newEmail: 'evil@example.com' } },
      { method: 'post', path: '/api/transactions/create-online', body: { senderUsername: victim.username, targetUsername: attacker.username, transaction: {} } },
    ];

    for (const r of unauthRoutes) {
      const res =
        r.method === 'get'
          ? await request(app).get(r.path)
          : await request(app).post(r.path).send(r.body);
      expect(res.status).toBe(401);
    }

    // Cross-user IDOR attempts using attacker's valid Bearer token targeting victim
    const idorChecks: Array<{ method: 'get' | 'post'; path: string; body?: any }> = [
      { method: 'post', path: '/api/auth/update-profile', body: { userId: victim.user.id, name: 'Hacked' } },
      { method: 'post', path: '/api/auth/2fa/setup', body: { userId: victim.user.id } },
      { method: 'post', path: '/api/sync/backup', body: { userId: victim.user.id, accountId: victim.user.id, mode: 'ONLINE', contacts: [], transactions: [], walletCash: 9999 } },
      { method: 'post', path: '/api/sync/restore', body: { userId: victim.user.id, accountId: victim.user.id, mode: 'ONLINE' } },
      { method: 'post', path: '/api/sync/get-accounts', body: { userId: victim.user.id } },
      { method: 'post', path: '/api/export-backup', body: { userId: victim.user.id } },
      { method: 'post', path: '/api/friends/send-request', body: { senderUsername: victim.username, targetUsername: attacker.username } },
      { method: 'get', path: `/api/notifications?userId=${victim.user.id}&username=${victim.username}` },
      { method: 'post', path: '/api/auth/send-verify-email-otp', body: { userId: victim.user.id, email: 'attacker_hijack@example.com' } },
      { method: 'post', path: '/api/auth/send-email-change-otp', body: { userId: victim.user.id, currentEmail: victim.email, newEmail: 'attacker_hijack@example.com' } },
      { method: 'post', path: '/api/transactions/create-online', body: { senderUserId: victim.user.id, senderUsername: victim.username, targetUsername: attacker.username, transaction: { id: 'tx_1', originalAmount: 50, originalCurrency: 'USD' } } },
    ];

    for (const c of idorChecks) {
      const res =
        c.method === 'get'
          ? await request(app).get(c.path).set('Authorization', `Bearer ${attacker.token}`)
          : await request(app).post(c.path).set('Authorization', `Bearer ${attacker.token}`).send(c.body);
      expect(res.status).toBe(403);
    }

    // Calling send-verify-email-otp with a non-existent userId must never auto-create a user
    const phantomRes = await request(app)
      .post('/api/auth/send-verify-email-otp')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({ userId: 'usr_nonexistent_999', email: 'phantom@example.com' });
    expect([403, 404]).toContain(phantomRes.status);
  });

  // =========================================================================
  // 2. Forgeable Tokens, Session Enumeration, Resolve-Identifier & Search Leaks
  // =========================================================================
  it('[2] rejects unsigned/tampered tokens, redacts active session tokens, and locks down resolve-identifier & search', async () => {
    const u = await createUser('s2', baseSeed + 3);
    const other = await createUser('o2', baseSeed + 4);

    // Unsigned & forged token rejected
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer tok_${u.user.id}_1700000000000`)).status).toBe(401);
    expect((await request(app).post('/api/auth/validate-session').send({ token: `tok_${u.user.id}_1700000000000` })).status).toBe(401);
    expect((await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${u.token.slice(0, -3)}abc`)).status).toBe(401);

    // /api/auth/sessions never leaks raw session tokens or tokenHashes
    const sessRes = await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${u.token}`);
    expect(sessRes.status).toBe(200);
    expect(Array.isArray(sessRes.body.sessions)).toBe(true);
    expect(sessRes.body.sessions.length).toBeGreaterThanOrEqual(1);
    for (const s of sessRes.body.sessions) {
      expect(s.token).toBeUndefined();
      expect(s.tokenHash).toBeUndefined();
      expect(s.sessionId).toBeTruthy();
    }

    // resolve-identifier & users/search require auth and never expose another user's email/secrets
    expect((await request(app).get(`/api/auth/resolve-identifier?identifier=${u.username}`)).status).toBe(401);
    expect((await request(app).get(`/api/users/search?q=${u.username}`)).status).toBe(401);

    const resolveOther = await request(app)
      .get(`/api/auth/resolve-identifier?identifier=${u.username}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(resolveOther.status).toBe(200);
    expect(resolveOther.body.email).toBeUndefined();

    const searchRes = await request(app)
      .get(`/api/users/search?q=${u.username}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.users.length).toBeGreaterThanOrEqual(1);
    for (const hit of searchRes.body.users) {
      expect(hit.email).toBeUndefined();
      expect(hit.phone).toBeUndefined();
      expect(hit.passwordHash).toBeUndefined();
    }

    // Logout revokes the token server-side so it can never be reused
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(logoutRes.status).toBe(200);
    const afterLogoutMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${u.token}`);
    expect(afterLogoutMe.status).toBe(401);
  });

  // =========================================================================
  // 3. Sensitive Data Exposure in API Responses
  // =========================================================================
  it('[3] strips passwordHash, passwordHistory, twoFactorSecret, pinCode, and patternPath across all auth & sync responses', async () => {
    const u = await createUser('s3', baseSeed + 5);

    const updateRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '1357', patternPath: [0, 1, 2, 5], name: 'Updated Name', currentPassword: u.password });
    expect(updateRes.status).toBe(200);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: u.username, password: u.password });
    expect(loginRes.status).toBe(200);

    for (const userObj of [u.user, updateRes.body.user, loginRes.body.user]) {
      expect(userObj.passwordHash).toBeUndefined();
      expect(userObj.passwordHistory).toBeUndefined();
      expect(userObj.twoFactorSecret).toBeUndefined();
      expect(userObj.pendingTwoFactorSecret).toBeUndefined();
      expect(userObj.pinCode).toBeUndefined();
      expect(userObj.patternPath).toBeUndefined();
    }

    const subStep1 = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'UPDATE_SECURITY_LOCK', pinCode: '1357' });
    expect(subStep1.status).toBe(200);

    // Weak passwordHash on sub-account is rejected cleanly (400)
    const weakSubRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        stepUpToken: subStep1.body.stepUpToken,
        accounts: [
          {
            id: `sub_weak_${baseSeed}`,
            name: 'Sub Weak',
            username: `subw_${baseSeed}`,
            email: `subw_${baseSeed}@example.com`,
            passwordHash: 'leak_attempt',
            mode: 'ONLINE',
          },
        ],
      });
    expect(weakSubRes.status).toBe(400);

    const subStep2 = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'UPDATE_SECURITY_LOCK', pinCode: '1357' });
    expect(subStep2.status).toBe(200);

    // Sub-account sync/get-accounts strips all secret fields
    const syncSubRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        stepUpToken: subStep2.body.stepUpToken,
        accounts: [
          {
            id: `sub_${baseSeed}`,
            name: 'Sub',
            username: `sub_${baseSeed}`,
            email: `sub_${baseSeed}@example.com`,
            password: 'Str0ng!SubPassword99',
            passwordHistory: ['leak1'],
            twoFactorSecret: 'JBSWY3DPEHPK3PXP',
            pinCode: '9999',
            patternPath: [1, 2, 3, 4],
            mode: 'ONLINE',
          },
        ],
      });
    expect(syncSubRes.status).toBe(200);

    const getAccRes = await request(app)
      .post('/api/sync/get-accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(getAccRes.status).toBe(200);
    expect(getAccRes.body.accounts.length).toBeGreaterThanOrEqual(1);
    for (const acc of getAccRes.body.accounts) {
      expect(acc.passwordHash).toBeUndefined();
      expect(acc.passwordHistory).toBeUndefined();
      expect(acc.twoFactorSecret).toBeUndefined();
      expect(acc.pinCode).toBeUndefined();
      expect(acc.patternPath).toBeUndefined();
    }
  });

  // =========================================================================
  // 4. Salted Credential Hashing (Server scrypt + Client WebCrypto SHA-256 + Scrub)
  // =========================================================================
  it('[4] hashes server passwords, PINs, patterns with scrypt and hashes/scrubs client secrets', async () => {
    const u = await createUser('s4', baseSeed + 6);
    const u4LockRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '4826', patternPath: [0, 4, 8, 7], currentPassword: u.password });
    expect(u4LockRes.status).toBe(200);

    // Verify stored user record on disk uses scrypt$ hashes, never plaintext
    const files = fs.readdirSync(USERS_SPLIT_DIR);
    const matchingFile = files.find((f) => f.toLowerCase().includes(u.user.id.toLowerCase()));
    expect(matchingFile).toBeTruthy();
    const rawDiskUser = JSON.parse(fs.readFileSync(path.join(USERS_SPLIT_DIR, matchingFile!), 'utf-8'));

    expect(rawDiskUser.passwordHash).toMatch(/^scrypt\$/);
    expect(rawDiskUser.passwordHash).not.toContain(u.password);
    expect(Array.isArray(rawDiskUser.passwordHistory)).toBe(true);
    expect(rawDiskUser.passwordHistory[0]).toMatch(/^scrypt\$/);
    expect(rawDiskUser.pinCode).toMatch(/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/i);
    expect(rawDiskUser.pinCode).not.toBe('4826');
    expect(typeof rawDiskUser.patternPath).toBe('string');
    expect(rawDiskUser.patternPath).toMatch(/^scrypt\$/);

    // Raw scrypt$ hash string cannot be used as a login password
    const hashAsPwLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: u.username, password: rawDiskUser.passwordHash });
    expect(hashAsPwLogin.status).toBe(401);

    // Client lock hash & real localStorage plaintext credential scrubbing
    const clientPinHash = await hashLockSecret('4826');
    expect(clientPinHash).toMatch(/^pbkdf2\$100000\$/);
    expect(await verifyLockSecret('4826', clientPinHash)).toBe(true);
    expect(await verifyLockSecret('0000', clientPinHash)).toBe(false);

    const lsStore = new Map<string, string>();
    const prevLocalStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
      setItem: (k: string, v: string) => { lsStore.set(k, String(v)); },
      removeItem: (k: string) => { lsStore.delete(k); },
      clear: () => { lsStore.clear(); },
    };
    try {
      lsStore.set('fairshare_user_credentials_v1', JSON.stringify({ [u.username]: u.password }));
      saveLocalCredential(u.username, u.password);
      expect(lsStore.get('fairshare_user_credentials_v1')).toBeUndefined();
    } finally {
      if (prevLocalStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevLocalStorage;
    }
  });

  // =========================================================================
  // 5. 2FA / TOTP Hardening (Server Secret Binding, Replay Protection, Threat Lockout)
  // =========================================================================
  it('[5] binds 2FA to server pending secret, blocks TOTP replay, and throttles wrong TOTP logins', async () => {
    const u = await createUser('s5', baseSeed + 7);

    const setupRes = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password });
    expect(setupRes.status).toBe(200);
    const serverSecret = setupRes.body.secret as string;
    expect(serverSecret).toBeTruthy();

    // Attacker tries enabling 2FA with an attacker-chosen secret & code without matching server pending secret
    const attackerSecret = 'JBSWY3DPEHPK3PXP';
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const attackerCode = generateTotp(attackerSecret, currentStep);
    const hijackEnable = await request(app)
      .post('/api/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, secret: attackerSecret, totpCode: attackerCode });
    expect(hijackEnable.status).toBe(400);

    // Enable using server-issued pending secret & (currentStep - 1) TOTP code so 3 monotonic steps stay in ±1 window
    const enableStep = Math.floor(Date.now() / 1000 / 30);
    const enableCode = generateTotp(serverSecret, enableStep - 1);
    const realEnable = await request(app)
      .post('/api/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, totpCode: enableCode });
    expect(realEnable.status).toBe(200);
    expect(realEnable.body.twoFactorEnabled).toBe(true);

    // Replaying the exact same enableCode on login must fail (anti-replay lastUsedTotpStep)
    const replayLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .set('x-device-id', `dev_totp_${baseSeed}`)
      .send({ identifier: u.username, password: u.password, totpCode: enableCode });
    expect(replayLogin.status).toBe(401);

    // Next step (enableStep) succeeds cleanly
    const nextCode = generateTotp(serverSecret, enableStep);
    const okLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .set('x-device-id', `dev_totp_${baseSeed}`)
      .send({ identifier: u.username, password: u.password, totpCode: nextCode });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.token).toMatch(/^fs_tok_/);

    // Repeated wrong TOTP attempts trigger progressive backoff & 429 lockout
    const wrongTotp = nextCode === '000000' ? '111111' : '000000';
    const bad1 = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-real-ip', '203.0.113.55')
      .set('x-device-id', `dev_brute_${baseSeed}`)
      .send({ identifier: u.username, password: u.password, totpCode: wrongTotp });
    expect(bad1.status).toBe(401);

    const bad2 = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-real-ip', '203.0.113.55')
      .set('x-device-id', `dev_brute_${baseSeed}`)
      .send({ identifier: u.username, password: u.password, totpCode: wrongTotp });
    expect(bad2.status).toBe(401);
    expect(bad2.body.requiresCaptcha).toBe(true);

    const lockedRes = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-real-ip', '203.0.113.55')
      .set('x-device-id', `dev_brute_${baseSeed}`)
      .send({ identifier: u.username, password: u.password, totpCode: wrongTotp });
    expect(lockedRes.status).toBe(429);
    expect(lockedRes.body.locked).toBe(true);

    // 2FA disable requires auth, BOTH password AND TOTP, and blocks cross-user disable
    const other2fa = await createUser('o5', baseSeed + 70);
    const disableCode = generateTotp(serverSecret, enableStep + 1);
    expect((await request(app).post('/api/auth/2fa/disable').send({ userId: u.user.id })).status).toBe(401);
    expect((await request(app).post('/api/auth/2fa/disable').set('Authorization', `Bearer ${other2fa.token}`).send({ userId: u.user.id, password: u.password, totpCode: disableCode })).status).toBe(403);
    expect((await request(app).post('/api/auth/2fa/disable').set('Authorization', `Bearer ${u.token}`).send({ userId: u.user.id, password: 'Wrong!Password1', totpCode: disableCode })).status).toBe(401);
    expect((await request(app).post('/api/auth/2fa/disable').set('Authorization', `Bearer ${u.token}`).send({ userId: u.user.id, password: u.password })).status).toBe(401);
    const disableOk = await request(app)
      .post('/api/auth/2fa/disable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, totpCode: disableCode });
    expect(disableOk.status).toBe(200);
    expect(disableOk.body.twoFactorEnabled).toBe(false);
  });

  // =========================================================================
  // 6. Step-Up Verification, Single-Use Anti-Replay, Password Delete Check, Name Login Ban
  // =========================================================================
  it('[6] enforces strict step-up verification, single-use tokens, deletion passwords, and rejects name-only login', async () => {
    const u = await createUser('s6', baseSeed + 8);

    // Login using display name instead of username/email must fail (401)
    const nameLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: `Name s6 ${baseSeed + 8}`, password: u.password });
    expect(nameLogin.status).toBe(401);

    // Step-up rejects arbitrary PIN/biometric when none configured
    const unconfPin = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', pinCode: '1234' });
    expect(unconfPin.status).toBe(401);

    const forgedBio = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', biometricVerified: true, credentialId: 'fake' });
    expect(forgedBio.status).toBe(401);

    // Configure PIN & verify step-up enforces action binding + single-use anti-replay
    const pinSetupRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '9753', currentPassword: u.password });
    expect(pinSetupRes.status).toBe(200);

    // All sensitive operations require stepUpToken (403 stepUpRequired) when lock is configured
    const noTokenExp = await request(app)
      .post('/api/export-backup')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id });
    expect(noTokenExp.status).toBe(403);
    expect(noTokenExp.body.stepUpRequired).toBe(true);

    const noTokenDelTx = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactionId: 'tx_nonexistent_stepup' });
    expect(noTokenDelTx.status).toBe(403);
    expect(noTokenDelTx.body.stepUpRequired).toBe(true);

    const noTokenSettle = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ transactionId: 'tx_nonexistent_stepup' });
    expect(noTokenSettle.status).toBe(403);
    expect(noTokenSettle.body.stepUpRequired).toBe(true);

    const noTokenMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ payerUsername: u.username, recipientUsername: 'peer_x', paymentAmount: 10 });
    expect(noTokenMulti.status).toBe(403);
    expect(noTokenMulti.body.stepUpRequired).toBe(true);

    const noTokenNetting = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userA: u.username, userB: 'peer_x' });
    expect(noTokenNetting.status).toBe(403);
    expect(noTokenNetting.body.stepUpRequired).toBe(true);

    const noTokenDelAcc = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, secureDelete: true });
    expect(noTokenDelAcc.status).toBe(403);
    expect(noTokenDelAcc.body.stepUpRequired).toBe(true);

    const stepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', pinCode: '9753' });
    expect(stepRes.status).toBe(200);
    const sTok = stepRes.body.stepUpToken as string;
    expect(sTok).toBeTruthy();

    // Action-binding check: EXPORT_BACKUP token cannot authorize DELETE_ACCOUNT
    const actionMismatchStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', pinCode: '9753' });
    const crossAction = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, stepUpToken: actionMismatchStep.body.stepUpToken, secureDelete: true });
    expect(crossAction.status).toBe(403);
    expect(crossAction.body.stepUpRequired).toBe(true);

    // Cross-user stepUpToken theft check: another lock-configured user cannot consume u's stepUpToken
    const otherStepUser = await createUser('o6', baseSeed + 80);
    const otherPinSet = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${otherStepUser.token}`)
      .send({ userId: otherStepUser.user.id, pinCode: '1122', currentPassword: otherStepUser.password });
    expect(otherPinSet.status).toBe(200);
    const stealableStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', pinCode: '9753' });
    const stolenStep = await request(app)
      .post('/api/export-backup')
      .set('Authorization', `Bearer ${otherStepUser.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: otherStepUser.user.id, stepUpToken: stealableStep.body.stepUpToken });
    expect(stolenStep.status).toBe(403);
    expect(stolenStep.body.stepUpRequired).toBe(true);

    // First valid use succeeds
    const expOk = await request(app)
      .post('/api/export-backup')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, stepUpToken: sTok });
    expect(expOk.status).toBe(200);

    // Replay of the same stepUpToken is rejected (401)
    const expReplay = await request(app)
      .post('/api/export-backup')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, stepUpToken: sTok });
    expect(expReplay.status).toBe(401);
    expect(expReplay.body.tokenAlreadyConsumed).toBe(true);

    // Account deletion rejects wrong or empty password even with valid stepUpToken
    const delStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'DELETE_ACCOUNT', pinCode: '9753' });
    const badPassDel = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: '', otp: '000000', stepUpToken: delStep.body.stepUpToken, secureDelete: true });
    expect(badPassDel.status).toBe(401);
    expect(badPassDel.body.invalidPassword).toBe(true);
  });

  // =========================================================================
  // 7–9. TLS Verification, OTP Persistence/Lockout/No-Prod-Leak & Client/Server CSPRNG
  // =========================================================================
  it('[7-9] enforces strict TLS on SMTP, persistent OTP lockouts, zero prod OTP leaks, and CSPRNG randomness', async () => {
    // Runtime SMTP TLS check in both Gmail and custom SMTP host modes
    const prevSmtpEnv = {
      VERCEL_ENV: process.env.VERCEL_ENV,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
    };
    try {
      process.env.VERCEL_ENV = 'production';
      process.env.SMTP_USER = 'fairshare.audit@gmail.com';
      process.env.SMTP_PASS = 'audit_app_secret_1234';
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      const gmailTransporter = getMailTransporter();
      expect(gmailTransporter?.options?.tls?.rejectUnauthorized).toBe(true);

      process.env.SMTP_HOST = 'smtp.custom-mail.example';
      process.env.SMTP_PORT = '587';
      const customTransporter = getMailTransporter();
      expect(customTransporter?.options?.tls?.rejectUnauthorized).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(prevSmtpEnv)) {
        if (v === undefined) delete (process.env as any)[k];
        else (process.env as any)[k] = v;
      }
    }

    // Client CSPRNG helpers (runtime uniqueness + valid UUIDv4 & bounded range)
    const uuids = new Set(Array.from({ length: 20 }, () => createUuidV4()));
    expect(uuids.size).toBe(20);
    for (const id of uuids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    }
    const suffixes = new Set(Array.from({ length: 20 }, () => generateSecureIdSuffix(10)));
    expect(suffixes.size).toBe(20);
    for (let i = 0; i < 20; i++) {
      const r = getSecureRandomInt(1, 5);
      expect(r).toBeGreaterThanOrEqual(1);
      expect(r).toBeLessThanOrEqual(5);
    }

    // Persistent OTP lockout on delete-account across Map eviction
    const origSessionSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = origSessionSecret && origSessionSecret.length >= 32
      ? origSessionSecret
      : 'jest-security-test-session-secret-min-32-chars';
    const u = await createUser('s8', baseSeed + 9);
    const reqOtp = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password });
    expect(reqOtp.status).toBe(200);
    const realOtp = reqOtp.body.code as string;
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';

    for (let i = 0; i < 3; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, password: u.password, otp: wrongOtp, secureDelete: true });
      expect(r.status).toBe(401);
    }
    pendingAccountDeletions.clear();
    await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, otp: wrongOtp, secureDelete: true });
    const lock5 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, otp: wrongOtp, secureDelete: true });
    expect(lock5.status).toBe(429);
    expect(lock5.body.otpLocked).toBe(true);

    // Zero OTP leak in production runtime (alreadyVerified branch avoids SMTP dependency)
    const origVercel = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = 'production';
      const prodOtpRes = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, email: u.email });
      expect(prodOtpRes.status).toBe(200);
      expect(prodOtpRes.body.code).toBeUndefined();
      expect(prodOtpRes.body.otp).toBeUndefined();
    } finally {
      if (origVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercel;
      if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = origSessionSecret;
    }

    // Verify 5-attempt OTP lockout on confirm-verify-email-otp and reset-password-with-otp
    const unv = await createUser('uv', baseSeed + 91, false);
    const vSend = await request(app)
      .post('/api/auth/send-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: unv.user.id, email: unv.email });
    expect(vSend.status).toBe(200);
    const realVCode = vSend.body.code as string;
    const wrongVCode = realVCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const r = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${unv.token}`)
        .send({ userId: unv.user.id, email: unv.email, otp: wrongVCode });
      expect(r.status).toBe(400);
    }
    const vLock5 = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .send({ userId: unv.user.id, email: unv.email, otp: wrongVCode });
    expect(vLock5.status).toBe(400);
    expect(vLock5.body.otpExhausted).toBe(true);
    const vReplay = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .send({ userId: unv.user.id, email: unv.email, otp: realVCode });
    expect(vReplay.status).toBe(400);

    // Password reset 5-attempt OTP lockout
    const resetReq = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email: u.email, userId: u.user.id, username: u.username });
    expect(resetReq.status).toBe(200);
    const realResetCode = resetReq.body.code as string;
    const wrongResetCode = realResetCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const r = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
        .send({ userId: u.user.id, email: u.email, otp: wrongResetCode, newPassword: 'An0ther!StrongPassword1', confirmPassword: 'An0ther!StrongPassword1' });
      expect(r.status).toBe(400);
    }
    const resetLock5 = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({ userId: u.user.id, email: u.email, otp: wrongResetCode, newPassword: 'An0ther!StrongPassword1', confirmPassword: 'An0ther!StrongPassword1' });
    expect(resetLock5.status).toBe(400);
    expect(resetLock5.body.otpExhausted).toBe(true);
    const resetReplay = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({ userId: u.user.id, email: u.email, otp: realResetCode, newPassword: 'An0ther!StrongPassword1', confirmPassword: 'An0ther!StrongPassword1' });
    expect(resetReplay.status).toBe(400);
  });

  // =========================================================================
  // 10–11. Financial Role Authority, Exchange-Rate Sanity & Multi-Tenant Ledger Isolation
  // =========================================================================
  it('[10-11] enforces creditor-only waivers, validates tri-currency rates (±10% & 5% parity), and isolates acc_current ledgers', async () => {
    const creditor = await createUser('cr', baseSeed + 10);
    const debtor = await createUser('db', baseSeed + 11);

    // Make them friends first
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
      .send({ userId: creditor.user.id, walletCash: 500, currency: 'EUR' });

    // Create confirmed debt (creditor lent 100 EUR to debtor)
    const txId = `tx_sec_${baseSeed}`;
    const createTx = await request(app)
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
          originalCurrency: 'EUR',
          amountInUSD: 108.7,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createTx.status).toBe(200);

    const confirmTx = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        responderUsername: debtor.username,
        senderUsername: creditor.username,
        actionType: 'CONFIRM',
        transactionId: txId,
      });
    expect(confirmTx.status).toBe(200);

    // Debtor attempts unilateral creditor waiver -> must be rejected (403)
    const debtorWaiver = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: txId,
        actorUsername: debtor.username,
        paymentAmount: 50,
        isCreditorWaiver: true,
      });
    expect(debtorWaiver.status).toBe(403);

    // Tri-currency settlement rejects >10% manipulated exchange rate
    const badRateSettle = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'EUR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 50,
        payerUsername: debtor.username,
        exchangeRates: { rateAtoB: 5.0, rateBtoC: 3.75, rateAtoC: 18.75 },
      });
    expect(badRateSettle.status).toBe(400);
    expect(badRateSettle.body.rateDeviationBlocked).toBe(true);

    // Tri-currency settlement rejects >5% triangular divergence within ±10% band
    const badTriSettle = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'EUR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 50,
        payerUsername: debtor.username,
        // ref EUR->USD ~ 1.087, USD->SAR = 3.75, EUR->SAR ~ 4.076; distort rateAtoC by >5%
        exchangeRates: { rateAtoB: 1.087, rateBtoC: 3.75, rateAtoC: 4.40 },
      });
    expect(badTriSettle.status).toBe(400);

    // Creditor cannot self-confirm a pending transaction on behalf of debtor (403)
    const selfTxId = `tx_self_${baseSeed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        senderName: creditor.user.name,
        targetUsername: debtor.username,
        transaction: {
          id: selfTxId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          amountInUSD: 25,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    const selfConfirm = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        responderUsername: creditor.username,
        senderUsername: creditor.username,
        actionType: 'CONFIRM',
        transactionId: selfTxId,
      });
    expect(selfConfirm.status).toBe(403);

    // Sub-minimum payment (< 0.05) and overpayment (> remainingAmount) are blocked
    const subMinSettle = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ transactionId: txId, payerUsername: debtor.username, amount: 0.01 });
    expect(subMinSettle.status).toBe(400);

    const overpaySettle = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ transactionId: txId, payerUsername: debtor.username, amount: 999 });
    expect(overpaySettle.status).toBe(400);
    expect(overpaySettle.body.overpaymentBlocked).toBe(true);

    // Cross-tenant acc_current ledger & delete-direct isolation check
    const victimDirectTxId = `tx_direct_${baseSeed}`;
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        userId: creditor.user.id,
        username: creditor.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        currency: 'USD',
        contacts: [],
        transactions: [
          {
            id: victimDirectTxId,
            flowType: 'INCOME',
            isDirectCashflow: true,
            signedAmount: 100,
            originalAmount: 100,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
          },
        ],
      });
    const seedWalletRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        userId: creditor.user.id,
        mode: 'ONLINE',
        walletCash: 750,
        currency: 'USD',
      });
    expect(seedWalletRes.status).toBe(200);
    await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        userId: debtor.user.id,
        username: debtor.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 12345,
        currency: 'USD',
      });
    // Attacker tries delete-direct under generic acc_current targeting victim's transactionId
    const crossTenantDel = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        userId: debtor.user.id,
        username: debtor.username,
        accountId: 'acc_current',
        mode: 'ONLINE',
        transactionId: victimDirectTxId,
      });
    expect(crossTenantDel.status).toBe(403);

    const restoreCreditor = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, accountId: 'acc_current', mode: 'ONLINE' });
    expect(restoreCreditor.status).toBe(200);
    expect(restoreCreditor.body.walletCash).toBe(750);
    expect((restoreCreditor.body.transactions || []).some((t: any) => t.id === victimDirectTxId)).toBe(true);
  });

  // =========================================================================
  // 12–17. CORS Origin Allowlist, Proxy Normalization/WAF, Production Guards & Deployment Config
  // =========================================================================
  it('[12-17] enforces CORS origin allowlist, WAF after proxy normalization, production guards, and deployment config', async () => {
    // Disallowed Origin receives NO Access-Control-Allow-Origin
    const evilCors = await request(app)
      .get('/api/health')
      .set('Origin', 'https://attacker.evil.example');
    expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();

    // Allowed same-host / localhost origin succeeds
    const goodCors = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:3000');
    expect(goodCors.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    // Security headers & no-store API cache policy
    expect(goodCors.headers['x-content-type-options']).toBe('nosniff');
    expect(goodCors.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(String(goodCors.headers['cache-control'] || '')).toContain('no-store');

    // WAF blocks traversal, SQLi probes, and malicious scanner User-Agents
    const wafTraversal = await request(app)
      .get('/api?__url=' + encodeURIComponent('/api/users/search?q=../../etc/passwd'));
    expect(wafTraversal.status).toBe(403);
    const wafSqli = await request(app)
      .get('/api?__url=' + encodeURIComponent('/api/users/search?q=union select 1'));
    expect(wafSqli.status).toBe(403);
    const wafScanner = await request(app)
      .get('/api/health')
      .set('User-Agent', 'sqlmap/1.7');
    expect(wafScanner.status).toBe(403);

    // Prototype pollution & XSS sanitization via deepSanitize
    const pollutedPayload = JSON.parse('{"name":"<script>alert(1)</script>Alice","__proto__":{"isAdmin":true},"constructor":{"polluted":true}}');
    const cleanPayload = deepSanitize(pollutedPayload);
    expect(cleanPayload.name).not.toContain('<script>');
    expect(Object.prototype.hasOwnProperty.call(cleanPayload, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(cleanPayload, 'constructor')).toBe(false);
    expect(({} as any).isAdmin).toBeUndefined();

    // Spoofed x-forwarded-for cannot bypass threat lockout when cf-connecting-ip stays fixed under TRUST_PROXY
    const origTrustProxy = process.env.TRUST_PROXY;
    const tu = await createUser('ip_u', baseSeed + 95);
    try {
      process.env.TRUST_PROXY = 'true';
      for (let i = 0; i < 2; i++) {
        await request(app)
          .post('/api/auth/login')
          .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
          .set('cf-connecting-ip', '198.51.100.77')
          .set('x-forwarded-for', `10.0.0.${i + 1}`)
          .set('x-device-id', `dev_ip_${baseSeed}`)
          .send({ identifier: tu.username, password: 'WrongPassword!123' });
      }
      const spoofedBypassTry = await request(app)
        .post('/api/auth/login')
        .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
        .set('cf-connecting-ip', '198.51.100.77')
        .set('x-forwarded-for', '10.99.99.99')
        .set('x-device-id', `dev_ip_${baseSeed}`)
        .send({ identifier: tu.username, password: 'WrongPassword!123' });
      expect(spoofedBypassTry.status).toBe(429);
    } finally {
      if (origTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = origTrustProxy;
    }

    // Production guards on test & admin reset routes even if NODE_ENV=test + VERCEL_ENV=production
    const origNode = process.env.NODE_ENV;
    const origVercel = process.env.VERCEL_ENV;
    try {
      process.env.NODE_ENV = 'test';
      process.env.VERCEL_ENV = 'production';
      expect((await request(app).post('/api/test/backdate-pending-request').send({ transactionId: 'tx_1' })).status).toBe(403);
      expect((await request(app).post('/api/test/backdate-otp-rate-limit').send({ identifiers: ['a'], shiftMs: 1000 })).status).toBe(403);
      expect((await request(app).post('/api/auth/delete-all-accounts').send({})).status).toBe(403);
    } finally {
      process.env.NODE_ENV = origNode;
      if (origVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercel;
    }

    // Runtime PWA Workbox config boundary & ledger storage persistence verification
    const resolvedVite = typeof viteConfigExport === 'function'
      ? await (viteConfigExport as any)({ mode: 'production', command: 'build' })
      : viteConfigExport;
    const flatPlugins = (resolvedVite.plugins || []).flat();
    expect(flatPlugins.some((p: any) => p?.name === 'vite-plugin-pwa')).toBe(true);
    const denylist: RegExp[] = PWA_NAVIGATE_FALLBACK_DENYLIST;
    expect(denylist.length).toBeGreaterThanOrEqual(1);
    expect(denylist.some((re: RegExp) => re.test('/api/health'))).toBe(true);
    expect(denylist.some((re: RegExp) => re.test('/auth/login'))).toBe(true);
    expect(denylist.some((re: RegExp) => re.test('/sync/restore'))).toBe(true);
    expect(denylist.some((re: RegExp) => re.test('/transactions/create-online'))).toBe(true);
    expect(denylist.some((re: RegExp) => re.test('/dashboard'))).toBe(false);
    expect(fs.existsSync(USERS_SPLIT_DIR)).toBe(true);
  });

  it('[18] enforces 500 error redaction, strict proxy IP precedence, prod cloudflare status auth, and vault seed migration', async () => {
    // 1. Safe server error message redaction in production for 5xx/undefined status codes
    const origVercelEnv = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = 'production';
      expect(
        getSafeServerErrorMessage(new Error('SQLITE_ERROR: /var/app/secret.db failed'), 'Internal server error')
      ).toBe('Internal server error');
      expect(
        getSafeServerErrorMessage(new Error('Internal stack trace leak'), 'Internal server error', 500)
      ).toBe('Internal server error');
      expect(
        getSafeServerErrorMessage(new Error('Amount must be positive'), 'Fallback', 400)
      ).toBe('Amount must be positive');

      process.env.VERCEL_ENV = '';
      expect(
        getSafeServerErrorMessage(new Error('Debug SQL error'), 'Internal server error', 500)
      ).toBe('Debug SQL error');
    } finally {
      if (origVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercelEnv;
    }

    // 2. Proxy IP extraction precedence (non-Vercel ignores x-vercel-forwarded-for; nginx ignores cf-connecting-ip)
    const origTrust = process.env.TRUST_PROXY;
    const origTrustCf = process.env.TRUST_CLOUDFLARE_PROXY;
    try {
      const mkReq = (headers: Record<string, string>) =>
        ({
          headers,
          body: {},
          socket: { remoteAddress: '127.0.0.1' },
        }) as any;

      process.env.TRUST_PROXY = 'nginx';
      delete process.env.TRUST_CLOUDFLARE_PROXY;
      expect(
        extractThreatContext(
          mkReq({
            'x-vercel-forwarded-for': '203.0.113.1',
            'cf-connecting-ip': '203.0.113.2',
            'x-real-ip': '198.51.100.10',
            'x-forwarded-for': '198.51.100.11, 10.0.0.1',
          })
        ).ip
      ).toBe('198.51.100.10');

      process.env.TRUST_PROXY = 'true';
      process.env.TRUST_CLOUDFLARE_PROXY = 'false';
      expect(
        extractThreatContext(
          mkReq({
            'cf-connecting-ip': '203.0.113.2',
            'x-forwarded-for': '198.51.100.22, 10.0.0.2',
          })
        ).ip
      ).toBe('198.51.100.22');

      process.env.TRUST_PROXY = 'cloudflare';
      delete process.env.TRUST_CLOUDFLARE_PROXY;
      expect(
        extractThreatContext(
          mkReq({
            'x-vercel-forwarded-for': '203.0.113.1',
            'cf-connecting-ip': '203.0.113.55',
            'x-forwarded-for': '198.51.100.22',
          })
        ).ip
      ).toBe('203.0.113.55');
    } finally {
      if (origTrust === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = origTrust;
      if (origTrustCf === undefined) delete process.env.TRUST_CLOUDFLARE_PROXY;
      else process.env.TRUST_CLOUDFLARE_PROXY = origTrustCf;
    }

    // 3. /api/cloudflare/status requires authentication in production and masks upstream error details
    const origSessionSecret = process.env.SESSION_SECRET;
    const origCfToken = process.env.CLOUDFLARE_API_TOKEN;
    const origFetch = globalThis.fetch;
    process.env.SESSION_SECRET = 'test_prod_session_secret_at_least_32_bytes_long!';
    process.env.CLOUDFLARE_API_TOKEN = 'cf_secret_token_should_not_leak';
    (globalThis as any).fetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('api.cloudflare.com/client/v4/user/tokens/verify')) {
        return new Response(
          JSON.stringify({ success: false, errors: [{ message: 'Sensitive upstream Cloudflare failure detail' }] }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return origFetch(input, init);
    };
    const cfUser = await createUser('cf_prod', baseSeed + 98);
    try {
      process.env.VERCEL_ENV = 'production';
      const unauthCf = await request(app).get('/api/cloudflare/status');
      expect(unauthCf.status).toBe(401);

      const authCf = await request(app)
        .get('/api/cloudflare/status')
        .set('Authorization', `Bearer ${cfUser.token}`);
      expect(authCf.status).toBe(200);
      expect(authCf.body.provider).toBe('cloudflare');
      expect(authCf.body.verified).toBe(false);
      expect(authCf.body.error).toBe('Cloudflare verification check failed');
    } finally {
      (globalThis as any).fetch = origFetch;
      if (origCfToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = origCfToken;
      if (origVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercelEnv;
      if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = origSessionSecret;
    }

    // 4. Client vault never silently falls back to raw plaintext and migrates pre-IDB fs_aes_v1 + deletes residual seed
    const origLs = (globalThis as any).localStorage;
    const origIdb = (globalThis as any).indexedDB;
    const storeMap = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, String(v));
      },
      removeItem: (k: string) => {
        storeMap.delete(k);
      },
      key: (idx: number) => Array.from(storeMap.keys())[idx] ?? null,
      get length() {
        return storeMap.size;
      },
    };
    delete (globalThis as any).indexedDB;
    clearVaultCacheForTest();

    try {
      const secretText = JSON.stringify({ memo: 'Vault hardening test', amount: 123.45 });
      const sealedSync = protectLocalStorageValue('vault_sync_key', secretText);
      expect(sealedSync.startsWith('fs_enc_v2:')).toBe(true);
      expect(sealedSync).not.toContain('Vault hardening test');

      // Seeded pre-IDB AES-GCM ciphertext leaves fairshare_device_vault_seed_v1 in localStorage
      const preIdbAes = await protectVaultAesGcmAsync('vault_pre_idb_key', secretText);
      expect(preIdbAes.startsWith('fs_aes_v1:')).toBe(true);
      storeMap.set('vault_pre_idb_key', preIdbAes);
      expect(storeMap.get('fairshare_device_vault_seed_v1')).toBeTruthy();

      // Enable IndexedDB vault and hydrate -> migrates ciphertext to IDB non-extractable key & deletes seed
      const idbStore = new Map<string, any>();
      (globalThis as any).indexedDB = {
        open: () => {
          const req: any = {};
          queueMicrotask(() => {
            const isNew = idbStore.size === 0;
            req.result = {
              objectStoreNames: { contains: () => !isNew },
              createObjectStore: () => ({}),
              transaction: () => {
                const tx: any = {
                  objectStore: () => ({
                    get: (k: string) => {
                      const gReq: any = {};
                      queueMicrotask(() => {
                        gReq.result = idbStore.get(k);
                        gReq.onsuccess?.();
                        tx.oncomplete?.();
                      });
                      return gReq;
                    },
                    put: (val: any) => {
                      if (val?.id !== undefined) idbStore.set(val.id, val);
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
            if (isNew && typeof req.onupgradeneeded === 'function') req.onupgradeneeded();
            req.onsuccess?.();
          });
          return req;
        },
      };
      clearVaultCacheForTest();
      await hydrateVaultAesGcmCache();

      const migratedCipher = storeMap.get('vault_pre_idb_key');
      expect(migratedCipher).toMatch(/^fs_aes_v1:/);
      expect(migratedCipher).not.toBe(preIdbAes);
      expect(storeMap.get('fairshare_device_vault_seed_v1')).toBeUndefined();
    } finally {
      clearVaultCacheForTest();
      if (origLs === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = origLs;
      if (origIdb === undefined) delete (globalThis as any).indexedDB;
      else (globalThis as any).indexedDB = origIdb;
    }
  });
});
