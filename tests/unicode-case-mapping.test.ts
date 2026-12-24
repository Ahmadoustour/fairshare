import request from 'supertest';
import {
  app,
  asciiToLowerCase as serverAsciiToLowerCase,
  canonicalizeEmail as serverCanonicalizeEmail,
  areEmailsEqual as serverAreEmailsEqual,
  validateEmail as serverValidateEmail,
  validatePasswordStrength,
  isDisposableEmail,
  sanitizeSafeText,
  sanitizeUsername,
  normalizeBackupCode,
  base32ToBuffer,
  encodeSplitEntityFilename,
  extractThreatContext,
  pendingRegistrations,
} from '../api/index';
import {
  asciiToLowerCase as clientAsciiToLowerCase,
  canonicalizeEmail as clientCanonicalizeEmail,
  areEmailsEqual as clientAreEmailsEqual,
} from '../src/utils/canonicalEmail';
import {
  isValidEmailFormat,
  isDisposableEmailClient,
  validatePasswordClient,
} from '../src/utils/authValidation';
import {
  findLocalRegisteredUser,
  saveRegisteredUser,
  freeEmailFromLocalRegistries,
} from '../src/services/apiService';
import { clearVaultCacheForTest } from '../src/services/storageService';
import { calculateNetBalance, generateWhatsAppSummary } from '../src/utils/smartParser';
import { canDeleteOfflineLocalContactSafely } from '../src/utils/optimisticSync';
import type { Contact, Transaction } from '../src/types/index';

const BROWSER_UA = 'Mozilla/5.0 FairShare-UnicodeAuditTest';

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const orig = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  clearVaultCacheForTest();
  return {
    store,
    restore: () => {
      (globalThis as any).localStorage = orig;
      clearVaultCacheForTest();
    },
  };
}

async function getBotToken(ua = BROWSER_UA): Promise<string> {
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

describe('Unicode Case Mapping, Normalization & Casing Audit Suite', () => {
  const createdUsers: Array<{ id?: string; email?: string; username?: string; token?: string }> = [];

  async function registerUser(opts: {
    name?: string;
    username: string;
    email: string;
    password?: string;
    phone?: string;
  }) {
    const botToken = await getBotToken();
    const res = await request(app)
      .post('/api/auth/register-init')
      .set('User-Agent', BROWSER_UA)
      .send({
        name: opts.name || `User ${opts.username}`,
        username: opts.username,
        email: opts.email,
        password: opts.password || 'Str0ng!Password123',
        phone: opts.phone,
        botToken,
      });
    if (res.status === 201 && res.body?.user) {
      createdUsers.push({
        id: res.body.user.id,
        email: res.body.user.email,
        username: res.body.user.username,
        token: res.body.token,
      });
    }
    return res;
  }

  afterAll(async () => {
    for (const u of createdUsers) {
      await request(app)
        .post('/api/auth/delete-account')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u.id, email: u.email, username: u.username })
        .catch(() => {});
    }
    pendingRegistrations.clear();
  });

  // --------------------------------------------------------------------------
  // Items #4 & #5: Email validation & canonicalization (ASCII-only folding)
  // --------------------------------------------------------------------------
  describe('Items #4 & #5: Email validation & ASCII-only canonicalization', () => {
    it('rejects Kelvin sign (U+212A) and dotted I (U+0130) on both client and server validators', () => {
      for (const bad of ['\u212Aevin@gmail.com', 'user@fa\u212Aemail.com', 'user@gma\u0130l.com']) {
        expect(isValidEmailFormat(bad)).toBe(false);
        expect(serverValidateEmail(bad).valid).toBe(false);
      }
      expect(isValidEmailFormat('User.Name+Tag@Gmail.COM')).toBe(true);
      expect(serverValidateEmail('User.Name+Tag@Gmail.COM').valid).toBe(true);
    });

    it('preserves non-ASCII characters in asciiToLowerCase across full BMP', () => {
      expect(clientAsciiToLowerCase('\u212AELVIN@EX.COM')).toBe('\u212aelvin@ex.com');
      expect(serverAsciiToLowerCase('\u212AELVIN@EX.COM')).toBe('\u212aelvin@ex.com');
      for (let cp = 0x80; cp <= 0xffff; cp++) {
        const ch = String.fromCharCode(cp);
        const out = clientAsciiToLowerCase(ch);
        expect(out).toBe(ch);
        expect(serverAsciiToLowerCase(ch)).toBe(ch);
      }
    });

    it('prevents Kelvin sign collision and dotted-I expansion in canonicalizeEmail/areEmailsEqual', () => {
      expect(clientAreEmailsEqual('\u212Aelvin@example.com', 'kelvin@example.com')).toBe(false);
      expect(serverAreEmailsEqual('\u212Aelvin@example.com', 'kelvin@example.com')).toBe(false);
      expect(clientCanonicalizeEmail('\u0130@example.com')).toBe('\u0130@example.com');
      expect(serverCanonicalizeEmail('\u0130@example.com')).toBe('\u0130@example.com');
      expect(clientAreEmailsEqual('u.s.e.r+tag@googlemail.com', 'USER@gmail.com')).toBe(true);
      expect(serverAreEmailsEqual('u.s.e.r+tag@googlemail.com', 'USER@gmail.com')).toBe(true);
    });

    it('does not fold Kelvin sign in disposable email checks and sanitizeUsername', () => {
      expect(isDisposableEmailClient('a@TEMPMAIL.COM')).toBe(true);
      expect(isDisposableEmail('a@TEMPMAIL.COM')).toBe(true);
      expect(isDisposableEmailClient('a@temp\u212Aail.com')).toBe(false);
      expect(isDisposableEmail('a@temp\u212Aail.com')).toBe(false);
      expect(sanitizeUsername('@\u212Aelvin')).toBe('\u212aelvin');
    });
  });

  // --------------------------------------------------------------------------
  // Item #8: normalizeBackupCode & base32ToBuffer
  // --------------------------------------------------------------------------
  describe('Item #8: 2FA Base32 & backup code ASCII filtering before uppercasing', () => {
    const expandingChars = ['\u00DF', '\u0131', '\u017F', '\uFB00', '\uFB01', '\uFB02', '\uFB03', '\uFB04', '\uFB05', '\uFB06'];

    it('strips all 10 Unicode uppercase-expanding characters before uppercasing backup codes', () => {
      expect(normalizeBackupCode('AB\u0131\u017F-2345')).toBe('AB2345');
      expect(normalizeBackupCode('\u00DF-2345')).toBe('2345');
      expect(normalizeBackupCode('\uFB03-2345')).toBe('2345');
      expect(normalizeBackupCode('ab-cd 1234')).toBe('ABCD1234');
      for (const ch of expandingChars) {
        expect(normalizeBackupCode(ch)).toBe('');
      }
    });

    it('ignores all 10 Unicode uppercase-expanding characters in base32ToBuffer', () => {
      for (const ch of expandingChars) {
        expect(base32ToBuffer(ch).length).toBe(0);
      }
      expect(base32ToBuffer('JBSWY3DP').toString('ascii')).toBe('Hello');
    });
  });

  // --------------------------------------------------------------------------
  // Item #10: Password policy (NFKC + visible symbols) & sanitizeSafeText
  // --------------------------------------------------------------------------
  describe('Item #10: Password policy & zero-width character handling', () => {
    it('rejects invisible format/whitespace chars and Unicode letters as password symbols', () => {
      for (const pwd of ['a\u200B123456', 'a\u200D123456', 'a\u00A0123456', 'a\u0131123456']) {
        const res = validatePasswordClient(pwd);
        expect(res.hasSymbol).toBe(false);
        expect(res.valid).toBe(false);
        expect(validatePasswordStrength(pwd).valid).toBe(false);
      }
      expect(validatePasswordClient('ab\u20AC12345').hasSymbol).toBe(true);
      expect(validatePasswordClient('ab 12345').hasSymbol).toBe(true);
      expect(validatePasswordClient('Str0ng!Password123').valid).toBe(true);
      expect(validatePasswordStrength('Str0ng!Password123').valid).toBe(true);
    });

    it('catches NFKC-equivalent username and common passwords without mutating input', () => {
      expect(validatePasswordClient('\u212Aelvin!123', 'kelvin').noUserOrEmail).toBe(false);
      expect(validatePasswordStrength('\u212Aelvin!123', 'kelvin').valid).toBe(false);
      expect(validatePasswordClient('\u212Aelv_1234!1', 'kelv_1234').noUserOrEmail).toBe(false);
      expect(validatePasswordStrength('\u212Aelv_1234!1', 'kelv_1234').valid).toBe(false);
      expect(validatePasswordClient('John.Doe!1', undefined, 'john.doe@gmail.com').noUserOrEmail).toBe(false);
      expect(validatePasswordStrength('John.Doe!1', undefined, 'john.doe@gmail.com').valid).toBe(false);
      expect(validatePasswordClient('\uFF21\uFF44\uFF4D\uFF49\uFF4E!123', 'admin').noUserOrEmail).toBe(false);
      expect(validatePasswordStrength('\uFF30\uFF41\uFF53\uFF53\uFF57\uFF4F\uFF52\uFF44').valid).toBe(false);
    });

    it('strips zero-width/bidi/BOM controls while preserving ZWJ emojis and ZWNJ scripts', () => {
      expect(sanitizeSafeText('a\u200Bb\u200Ec\u200Fd\u202Ae\u202Ef\u2060g\u2066h\u2069i\uFEFF')).toBe('abcdefghi');
      const familyEmoji = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
      expect(sanitizeSafeText(familyEmoji)).toBe(familyEmoji);
      expect(sanitizeSafeText('\u0645\u06CC\u200C\u0631\u0648\u0645')).toBe('\u0645\u06CC\u200C\u0631\u0648\u0645');
    });
  });

  // --------------------------------------------------------------------------
  // Item #3: findLocalRegisteredUser removes display-name fallback
  // --------------------------------------------------------------------------
  describe('Item #3: findLocalRegisteredUser strict unique-identifier lookup', () => {
    it('does not match by display name or Kelvin-folded username, while matching id case-insensitively', () => {
      const ls = installMockLocalStorage();
      try {
        saveRegisteredUser({
          id: 'USR_Disp_One',
          username: 'alpha_one',
          email: 'alpha_one@example.com',
          name: 'Ahmed Ali',
          createdAt: new Date().toISOString(),
        });
        saveRegisteredUser({
          id: 'USR_Disp_Two',
          username: 'kelvin',
          email: 'kelvin_local@example.com',
          name: 'Ahmed Ali',
          createdAt: new Date().toISOString(),
        });
        expect(findLocalRegisteredUser('Ahmed Ali')).toBeNull();
        expect(findLocalRegisteredUser('ahmed ali')).toBeNull();
        expect(findLocalRegisteredUser('\u212Aelvin')).toBeNull();
        expect(findLocalRegisteredUser('usr_disp_one')?.user.username).toBe('alpha_one');
        expect(findLocalRegisteredUser('kelvin')?.user.id).toBe('USR_Disp_Two');
        freeEmailFromLocalRegistries('alpha_one@example.com');
        freeEmailFromLocalRegistries('kelvin_local@example.com');
      } finally {
        ls.restore();
      }
    });
  });

  // --------------------------------------------------------------------------
  // Item #12: smartParser & optimisticSync contactId guard
  // --------------------------------------------------------------------------
  describe('Item #12: contactName fallback guarded behind missing contactId', () => {
    const baseTx: Transaction = {
      id: 'tx_1',
      contactId: 'c1',
      contactName: 'Ali',
      signedAmount: 100,
      originalAmount: 100,
      originalCurrency: 'USD',
      note: 'test',
      createdAt: new Date().toISOString(),
      dueDate: new Date(Date.now() + 86400_000).toISOString(),
      settled: false,
      status: 'CONFIRMED',
    };
    const otherTx: Transaction = {
      ...baseTx,
      id: 'tx_2',
      contactId: 'c2',
      signedAmount: -777,
      originalAmount: 777,
      note: 'other-contact-note',
    };
    const orphanTx: Transaction = {
      ...baseTx,
      id: 'tx_3',
      contactId: '',
      signedAmount: 25,
      originalAmount: 25,
      note: 'orphan-note',
    };

    it('isolates calculateNetBalance and generateWhatsAppSummary by contactId when present', () => {
      const nb = calculateNetBalance('c1', 'Ali', [baseTx, otherTx, orphanTx], 'USD', false);
      expect(nb.transactionCount).toBe(2);
      expect(nb.netAmount).toBe(125);

      const contact: Contact = {
        id: 'c1',
        name: 'Ali',
        createdAt: new Date().toISOString(),
        mode: 'OFFLINE',
      };
      const summary = generateWhatsAppSummary(contact, [baseTx, otherTx], nb, 'USD', false);
      expect(summary).toContain('$100');
      expect(summary).toContain('Transaction Count: 2');
      expect(summary).toContain('$125');
      expect(summary).not.toContain('$777');
    });

    it('does not tie c2 transactions to c1 inside canDeleteOfflineLocalContactSafely', () => {
      const contact: Contact = {
        id: 'c1',
        name: 'Ali',
        createdAt: new Date().toISOString(),
        mode: 'OFFLINE',
        offlinePendingSync: true,
      };
      const res = canDeleteOfflineLocalContactSafely({
        isOfflineMode: true,
        targetContact: contact,
        currentTxs: [otherTx],
        authUserId: 'u1',
        isTxQueuedOffline: () => false,
      });
      expect(res.canDeleteOfflineLocalContact).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Item #9: extractThreatContext & Middleware path casing / trailing slash
  // --------------------------------------------------------------------------
  describe('Item #9: Threat signature casing & middleware path normalization', () => {
    it('normalizes User-Agent casing in extractThreatContext signature', () => {
      const makeReq = (ua: string) =>
        ({
          headers: { 'user-agent': ua, 'x-device-id': 'dev_abc' },
          body: {},
          socket: { remoteAddress: '10.0.0.5' },
        }) as any;
      expect(extractThreatContext(makeReq('Mozilla/5.0 Chrome/120')).signature).toBe(
        extractThreatContext(makeReq('MOZILLA/5.0 CHROME/120')).signature
      );
    });

    it('handles uppercase paths and trailing slashes cleanly', async () => {
      const h1 = await request(app).get('/api/health/');
      expect(h1.status).toBe(200);
      const h2 = await request(app).get('/API/HEALTH/');
      expect(h2.status).toBe(200);
      const loginBypass = await request(app).post('/api/auth/login/').set('User-Agent', BROWSER_UA).send({});
      expect(loginBypass.status).toBe(400);
    });
  });

  // --------------------------------------------------------------------------
  // Items #1, #2, #4, #6, #10, #13: Live Supertest API flows
  // --------------------------------------------------------------------------
  describe('API Integration: Items #1, #2, #4, #6, #10, #13', () => {
    const seed = Date.now();
    let mainUser: { id: string; token: string; email: string; username: string };

    beforeAll(async () => {
      const username = `uni_main_${seed}`;
      const email = `uni.main.${seed}@gmail.com`;
      const reg = await registerUser({ username, email, name: 'Uni Main' });
      expect(reg.status).toBe(201);
      mainUser = {
        id: reg.body.user.id,
        token: reg.body.token,
        email: reg.body.user.email,
        username: reg.body.user.username,
      };
    });

    it('Item #4 & #10: rejects Kelvin emails, Kelvin usernames, ZWSP passwords, and NFKC username passwords at API layer', async () => {
      const bot1 = await getBotToken();
      const badEmail = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', BROWSER_UA)
        .send({ name: 'Test', username: `u_k1_${seed}`, email: `\u212Aelvin_${seed}@example.com`, password: 'Str0ng!Password123', botToken: bot1 });
      expect(badEmail.status).toBe(400);

      const bot2 = await getBotToken();
      const badUser = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', BROWSER_UA)
        .send({ name: 'Test', username: `\u212Aelvin_${seed}`, email: `u_k2_${seed}@example.com`, password: 'Str0ng!Password123', botToken: bot2 });
      expect(badUser.status).toBe(400);

      const bot3 = await getBotToken();
      const zwspPwd = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', BROWSER_UA)
        .send({ name: 'Test', username: `u_zw_${seed}`, email: `u_zw_${seed}@example.com`, password: 'a\u200B123456', botToken: bot3 });
      expect(zwspPwd.status).toBe(400);

      const bot4 = await getBotToken();
      const nfkcPwd = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', BROWSER_UA)
        .send({ name: 'Test', username: `kelv${seed}`, email: `u_nf_${seed}@example.com`, password: `\u212Aelv${seed}!1`, botToken: bot4 });
      expect(nfkcPwd.status).toBe(400);

      const resetBad = await request(app)
        .post('/api/auth/send-reset-otp')
        .set('User-Agent', BROWSER_UA)
        .send({ email: `\u212Aelvin_${seed}@example.com` });
      expect(resetBad.status).toBe(400);

      const loginBad = await request(app)
        .post('/api/auth/login')
        .set('User-Agent', BROWSER_UA)
        .send({ identifier: `\u212A${mainUser.email.slice(1)}`, password: 'Str0ng!Password123' });
      expect(loginBad.status).toBe(401);
    });

    it('Item #1: send-verify-email-otp blocks invalid/disposable/Kelvin emails and detects verified Gmail alias', async () => {
      // Unowned/invalid/non-ASCII/disposable emails are blocked early by ownership check (403)
      const invalidRes = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .send({ userId: mainUser.id, email: 'not-an-email' });
      expect(invalidRes.status).toBe(403);

      const kelvinRes = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .send({ userId: mainUser.id, email: `\u212Aelvin_${seed}@example.com` });
      expect(kelvinRes.status).toBe(403);

      const dispRes = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .send({ userId: mainUser.id, email: `tmp_${seed}@tempmail.com` });
      expect(dispRes.status).toBe(403);

      // Verify user via OTP with mixed-case userId (covers Item #6 too)
      const sendOk = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: mainUser.id.toUpperCase(), email: mainUser.email });
      expect(sendOk.status).toBe(200);
      expect(sendOk.body.code).toBeTruthy();

      const confirmOk = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .send({ userId: mainUser.id.toLowerCase(), email: mainUser.email, otp: sendOk.body.code });
      expect(confirmOk.status).toBe(200);

      // Verified Gmail alias must trigger alreadyVerified=true
      const aliasEmail = `${mainUser.email.split('@')[0].replace(/\./g, '')}+alias@googlemail.com`;
      const aliasCheck = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: mainUser.id, email: aliasEmail });
      expect(aliasCheck.status).toBe(200);
      expect(aliasCheck.body.alreadyVerified).toBe(true);
    });

    it('Item #1 & #4: send-email-change-otp rejects Kelvin email before lowercasing', async () => {
      const chgBad = await request(app)
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('User-Agent', BROWSER_UA)
        .send({ userId: mainUser.id, newEmail: `\u212Achange_${seed}@example.com` });
      expect(chgBad.status).toBe(400);
    });

    it('Item #2: register-resend-otp syncs OTP across cleanEmail, canonEmail, and original pending key', async () => {
      const origEmail = `ali.resend.${seed}@gmail.com`;
      const aliasEmail = `aliresend${seed}+tag@googlemail.com`;
      const canonEmail = serverCanonicalizeEmail(origEmail);
      pendingRegistrations.set(origEmail, {
        userData: { name: 'Resend Test', username: `resend_${seed}`, email: origEmail, passwordHash: 'x' } as any,
        otp: '111111',
        expiresAt: Date.now() + 15 * 60 * 1000,
        lastSentAt: Date.now() - 120_000,
        resendCount: 0,
      });
      pendingRegistrations.set(canonEmail, pendingRegistrations.get(origEmail)!);

      const resend = await request(app)
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', BROWSER_UA)
        .set('x-bypass-cooldown', 'true')
        .send({ email: aliasEmail });
      expect(resend.status).toBe(200);
      expect(resend.body.success).toBe(true);

      const byAlias = pendingRegistrations.get(serverAsciiToLowerCase(aliasEmail));
      const byCanon = pendingRegistrations.get(canonEmail);
      const byOrig = pendingRegistrations.get(origEmail);
      expect(byAlias?.otp).toBeTruthy();
      expect(byAlias?.otp).not.toBe('111111');
      expect(byCanon?.otp).toBe(byAlias?.otp);
      expect(byOrig?.otp).toBe(byAlias?.otp);

      pendingRegistrations.delete(origEmail);
      pendingRegistrations.delete(aliasEmail);
      pendingRegistrations.delete(canonEmail);
    });

    it('Item #6: reset-password-with-otp and sync/get-accounts work with mixed-case userId', async () => {
      const sendReset = await request(app)
        .post('/api/auth/send-reset-otp')
        .set('User-Agent', BROWSER_UA)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: mainUser.id.toUpperCase(), email: mainUser.email });
      expect(sendReset.status).toBe(200);
      expect(sendReset.body.code).toBeTruthy();

      const resetOk = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('User-Agent', BROWSER_UA)
        .send({
          userId: mainUser.id.toLowerCase(),
          email: mainUser.email,
          otp: sendReset.body.code,
          newPassword: 'NewStr0ng!Password123',
          confirmPassword: 'NewStr0ng!Password123',
        });
      expect(resetOk.status).toBe(200);
      expect(resetOk.body.success).toBe(true);

      const activeToken = resetOk.body.token || mainUser.token;
      const accs = await request(app)
        .post('/api/sync/get-accounts')
        .set('Authorization', `Bearer ${activeToken}`)
        .send({ userId: mainUser.id.toUpperCase() });
      expect(accs.status).toBe(200);

      // Document known behavior: encodeSplitEntityFilename remains case-sensitive for legacy Linux compatibility
      expect(encodeSplitEntityFilename('USER_1')).not.toBe(encodeSplitEntityFilename('user_1'));
    });

    it('Item #7: users/search handles mixed-case and Unicode display names', async () => {
      const uRes = await registerUser({
        username: `uni_srch_${seed}`,
        email: `uni.srch.${seed}@gmail.com`,
        name: '\u0130brahim \u212Aelvin',
      });
      expect(uRes.status).toBe(201);
      const token = uRes.body.token;

      const byExactUnicode = await request(app)
        .get('/api/users/search')
        .set('Authorization', `Bearer ${token}`)
        .query({ q: '\u0130brahim' });
      expect(byExactUnicode.status).toBe(200);
      expect(byExactUnicode.body.users.some((u: any) => u.username === `uni_srch_${seed}`)).toBe(true);

      const byAsciiUser = await request(app)
        .get('/api/users/search')
        .set('Authorization', `Bearer ${token}`)
        .query({ q: `UNI_SRCH_${seed}` });
      expect(byAsciiUser.status).toBe(200);
      expect(byAsciiUser.body.users.some((u: any) => u.username === `uni_srch_${seed}`)).toBe(true);
    });

    it('Item #13: delete-account/request-otp shares rate limit bucket across casing and Gmail alias', async () => {
      const delEmail = `uni.del.${seed}@gmail.com`;
      const delReg = await registerUser({
        username: `uni_del_${seed}`,
        email: delEmail,
        name: 'Uni Del',
        password: 'Str0ng!Password123',
      });
      expect(delReg.status).toBe(201);
      const delUser = delReg.body.user;
      const delToken = delReg.body.token;

      const del1 = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${delToken}`)
        .send({ userId: delUser.id.toUpperCase(), email: delUser.email, password: 'Str0ng!Password123' });
      expect(del1.status).toBe(200);
      expect(del1.body.success).toBe(true);

      const aliasEmail = `${delUser.email.split('@')[0].replace(/\./g, '')}+del@googlemail.com`;
      const del2 = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${delToken}`)
        .send({ userId: delUser.id.toLowerCase(), email: aliasEmail, password: 'Str0ng!Password123' });
      expect(del2.status).toBe(200);
      expect(del2.body.rateLimitExceeded).toBe(true);
    });

    it('Item #13: preserves phone-number login after removing duplicate lookup regression', async () => {
      const phone = `+1555${String(seed).slice(-7)}`;
      const phReg = await registerUser({
        username: `uni_ph_${seed}`,
        email: `uni.ph.${seed}@gmail.com`,
        name: 'Uni Phone',
        password: 'Str0ng!Password123',
        phone,
      });
      expect(phReg.status).toBe(201);

      const loginByPhone = await request(app)
        .post('/api/auth/login')
        .set('User-Agent', BROWSER_UA)
        .send({ identifier: phone, password: 'Str0ng!Password123' });
      expect(loginByPhone.status).toBe(200);
      expect(loginByPhone.body.success).toBe(true);
      expect(loginByPhone.body.user?.username).toBe(`uni_ph_${seed}`);
    });
  });
});
