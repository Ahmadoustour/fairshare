import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jest } from '@jest/globals';
import nodemailer from 'nodemailer';
import request from 'supertest';
import { app, buildLoginSecurityAlertEmailContent } from '../api/index.ts';
import {
  pruneExpiredPendingRequests,
  PENDING_TX_REQUEST_EXPIRATION_MS,
  calculateContactDebtMetrics,
  getPendingPeerLimitReachedMessage,
} from '../src/utils/debtMatching.ts';
import { notificationService } from '../src/services/notificationService.ts';

async function fetchTestOtp(email: string, directCode?: string): Promise<string> {
  if (directCode && /^\d{6}$/.test(String(directCode))) {
    return String(directCode);
  }
  const res = await request(app).get(`/api/test/last-otp?email=${encodeURIComponent(email)}`);
  expect(res.status).toBe(200);
  const otp = String(res.body?.otp || res.body?.code || '').trim();
  expect(otp).toMatch(/^\d{6}$/);
  return otp;
}

describe('Comprehensive System & Daily Limits Verification (Zero-Duplication Coverage)', () => {
  const realDateNow = Date.now.bind(Date);
  let baseNow = realDateNow();

  beforeEach(() => {
    baseNow = realDateNow() + 1000;
    Date.now = () => baseNow;
  });

  afterEach(() => {
    Date.now = realDateNow;
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  // =========================================================================
  // 1. OTP ESCALATING COOLDOWN (60s -> 180s -> 300s), DAILY CAP (8/24h) & 24h RESET
  // =========================================================================
  describe('1. OTP Escalating Cooldown (60s -> 180s -> 300s), Daily Cap (8/24h), Cross-Endpoint Sharing & 24h Reset', () => {
    it('1.1: Enforces escalating cooldown (60s -> 60s -> 180s -> 300s), 5/hour cap, 8/24h daily cap, and 24h reset', async () => {
      const ts = baseNow;
      const email = `otp_full_${ts}@gmail.com`;
      const username = `otp_full_${ts}`;

      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ name: 'OTP Full Escalation', username, email, password: 'OtpFull#2026!' });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      const tok = reg.body.token;
      expect(tok).toBeTruthy();

      // Send #1 -> allowed; immediate retry -> 60s cooldown
      const s1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s1.body.success).toBe(true);

      baseNow += 1000;
      const retry1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry1.body.success).toBe(false);
      expect(retry1.body.rateLimitExceeded).toBe(true);
      expect(retry1.body.remainingSeconds).toBeGreaterThanOrEqual(55);
      expect(retry1.body.remainingSeconds).toBeLessThanOrEqual(60);

      // Advance +60s -> Send #2 allowed; immediate retry -> 60s cooldown
      baseNow += 60 * 1000;
      const s2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s2.body.success).toBe(true);

      baseNow += 1000;
      const retry2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry2.body.success).toBe(false);
      expect(retry2.body.remainingSeconds).toBeGreaterThanOrEqual(55);
      expect(retry2.body.remainingSeconds).toBeLessThanOrEqual(60);

      // Advance +60s -> Send #3 allowed; immediate retry -> ESCALATED 180s (3m) cooldown!
      baseNow += 60 * 1000;
      const s3 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s3.body.success).toBe(true);

      baseNow += 1000;
      const retry3 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry3.body.success).toBe(false);
      expect(retry3.body.rateLimitExceeded).toBe(true);
      expect(retry3.body.remainingSeconds).toBeGreaterThan(170);
      expect(retry3.body.remainingSeconds).toBeLessThanOrEqual(180);

      // Waiting only 65s is NOT enough when escalated to 180s
      baseNow += 65 * 1000;
      const retry3StillBlocked = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry3StillBlocked.body.success).toBe(false);
      expect(retry3StillBlocked.body.remainingSeconds).toBeGreaterThan(100);

      // Complete 181s -> Send #4 allowed; immediate retry -> ESCALATED 300s (5m) cooldown!
      baseNow += 116 * 1000;
      const s4 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s4.body.success).toBe(true);

      baseNow += 1000;
      const retry4 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry4.body.success).toBe(false);
      expect(retry4.body.rateLimitExceeded).toBe(true);
      expect(retry4.body.remainingSeconds).toBeGreaterThan(290);
      expect(retry4.body.remainingSeconds).toBeLessThanOrEqual(300);

      // Waiting 185s is NOT enough when escalated to 300s
      baseNow += 185 * 1000;
      const retry4StillBlocked = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(retry4StillBlocked.body.success).toBe(false);
      expect(retry4StillBlocked.body.remainingSeconds).toBeGreaterThan(100);

      // Complete 301s -> Send #5 allowed (now 5 OTPs sent in hour 1)
      baseNow += 116 * 1000;
      const s5 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s5.body.success).toBe(true);

      // Advance +301s -> Send #6 STILL within 1 hour -> BLOCKED by Hourly Cap (5/hour)
      baseNow += 301 * 1000;
      const s6BlockedHour = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s6BlockedHour.body.success).toBe(false);
      expect(s6BlockedHour.body.rateLimitExceeded).toBe(true);
      expect(String(s6BlockedHour.body.error)).toMatch(/تم استنفاذ الحد المسموح|دقيقة|limit reached|minute/i);

      // Advance +61 minutes -> Hour 1 slots roll off -> Sends #6, #7, #8 (301s apart) succeed!
      baseNow += 61 * 60 * 1000;
      const s6 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s6.body.success).toBe(true);

      baseNow += 301 * 1000;
      const s7 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s7.body.success).toBe(true);

      baseNow += 301 * 1000;
      const s8 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s8.body.success).toBe(true);

      // Advance +2 hours & +301s (hourly cap is clear, still inside 24h) -> Send #9 BLOCKED by Daily Cap (8/24h)!
      baseNow += 2 * 60 * 60 * 1000;
      const s9BlockedDaily = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s9BlockedDaily.body.success).toBe(false);
      expect(s9BlockedDaily.body.rateLimitExceeded).toBe(true);
      expect(String(s9BlockedDaily.body.error)).toMatch(/تم استنفاذ الحد المسموح|ساعة|limit reached|hour/i);

      // Advance +24 hours from start -> Daily window expires -> Send #10 SUCCEEDS!
      baseNow += 24 * 60 * 60 * 1000;
      const s10After24h = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(s10After24h.body.success).toBe(true);
    });

    it('1.2: Shares OTP quota across ALL OTP endpoints & Gmail dot-trick variants (verify, reset, email-change, register-resend)', async () => {
      const ts = baseNow;
      const email = `crossotp${ts}@gmail.com`;
      const dottedEmail = `cross.otp.${ts}@gmail.com`;
      const newEmail = `crossotp_new_${ts}@gmail.com`;
      const username = `crossotp_${ts}`;

      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ name: 'Cross OTP User', username, email, password: 'CrossOtp#2026!' });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      const tok = reg.body.token;
      expect(tok).toBeTruthy();

      // Send OTP #1 via send-verify-email-otp
      const vSend = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, username });
      expect(vSend.body.success).toBe(true);
      const vOtp = await fetchTestOtp(email, vSend.body?.code);

      // Immediately trying send-reset-otp or send-email-change-otp using dotted Gmail variant MUST hit the shared 60s cooldown!
      baseNow += 1000;
      const emailChgBeforeConfirm = await request(app).post('/api/auth/send-email-change-otp').set('Authorization', `Bearer ${tok}`).send({
        userId: uid,
        currentEmail: dottedEmail,
        newEmail,
        username,
        currentPassword: 'CrossOtp#2026!',
        isUnverified: true,
      });
      expect(emailChgBeforeConfirm.body.success).toBe(false);
      expect(emailChgBeforeConfirm.body.rateLimitExceeded).toBe(true);

      // Now confirm email verification so send-reset-otp is unlocked for verified accounts
      const vConf = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, otp: vOtp });
      expect(vConf.status).toBe(200);

      // Advance +61s -> send-reset-otp using dotted Gmail variant succeeds (OTP #2)
      baseNow += 61 * 1000;
      const resetOk = await request(app).post('/api/auth/send-reset-otp').send({ email: dottedEmail, userId: uid });
      expect(resetOk.body.success).toBe(true);

      // Immediately trying send-email-change-otp after send-reset-otp MUST hit the shared 60s cooldown!
      baseNow += 1000;
      const emailChgImmediate = await request(app).post('/api/auth/send-email-change-otp').set('Authorization', `Bearer ${tok}`).send({
        userId: uid,
        currentEmail: email,
        newEmail,
        username,
        isUnverified: false,
      });
      expect(emailChgImmediate.body.success).toBe(false);
      expect(emailChgImmediate.body.rateLimitExceeded).toBe(true);

      // Advance +61s -> send-email-change-otp succeeds (OTP #3), then +181s -> #4, +301s -> #5
      baseNow += 61 * 1000;
      const emailChgOk = await request(app).post('/api/auth/send-email-change-otp').set('Authorization', `Bearer ${tok}`).send({
        userId: uid,
        currentEmail: email,
        newEmail,
        username,
        isUnverified: false,
      });
      expect(emailChgOk.body.success).toBe(true);

      baseNow += 181 * 1000;
      const r4 = await request(app).post('/api/auth/send-reset-otp').send({ email, userId: uid });
      expect(r4.body.success).toBe(true);

      baseNow += 301 * 1000;
      const r5 = await request(app).post('/api/auth/send-reset-otp').send({ email, userId: uid });
      expect(r5.body.success).toBe(true);

      // Switching back to send-email-change-otp within the same hour MUST be blocked by shared 5/hour cap!
      baseNow += 301 * 1000;
      const r6Blocked = await request(app).post('/api/auth/send-email-change-otp').set('Authorization', `Bearer ${tok}`).send({
        userId: uid,
        currentEmail: email,
        newEmail,
        username,
        isUnverified: false,
      });
      expect(r6Blocked.body.success).toBe(false);
      expect(r6Blocked.body.rateLimitExceeded).toBe(true);

      // Also verify /api/auth/register-resend-otp enforces 60s cooldown & hourly limits when a pending registration exists
      const pendingEmail = `pend_resend_${ts}@gmail.com`;
      const pendingFile = path.join(os.tmpdir(), `fairshare-test-data-${process.pid}`, 'pending_registrations.json');
      let origPending: Record<string, any> = {};
      try {
        origPending = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
      } catch {}
      origPending[pendingEmail] = {
        otp: '123456',
        expiresAt: baseNow + 15 * 60 * 1000,
        lastSentAt: 0,
        userData: {
          username: `pend_u_${ts}`,
          email: pendingEmail,
          password: 'PendResend#2026!',
          name: 'Pending Resend',
        },
      };
      fs.writeFileSync(pendingFile, JSON.stringify(origPending, null, 2), 'utf-8');

      try {
        const resend1 = await request(app).post('/api/auth/register-resend-otp').send({ email: pendingEmail });
        expect(resend1.status).toBe(200);
        expect(resend1.body.success).toBe(true);

        baseNow += 1000;
        const resend2 = await request(app).post('/api/auth/register-resend-otp').send({ email: pendingEmail });
        expect(resend2.status).toBe(200);
        expect(resend2.body.success).toBe(false);
        expect(resend2.body.rateLimitExceeded).toBe(true);
      } finally {
        try {
          const curPending = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
          delete curPending[pendingEmail];
          fs.writeFileSync(pendingFile, JSON.stringify(curPending, null, 2), 'utf-8');
        } catch {}
      }
    });
  });

  // =========================================================================
  // 2. PASSWORD CHANGE CROSS-METHOD QUOTAS & 48H NEW BROWSER/IP LIFECYCLE
  // =========================================================================
  describe('2. Password Change Limits Across All 3 Methods + 48h New Browser/IP Lifecycle', () => {
    const originUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36';
    const safariUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Safari/605.1.15';

    it('2.1: Trusted device shares 3/24h quota across Direct & OTP Reset methods, blocks 4th (429), and resets after 24h', async () => {
      const ts = baseNow;
      const email = `pw_cross_${ts}@gmail.com`;
      const username = `pw_cross_${ts}`;
      const ip = '203.0.113.55';

      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ name: 'Cross PW User', username, email, password: 'CrossPw#0001!' });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      let tok = reg.body.token;
      expect(tok).toBeTruthy();

      // Verify email so OTP reset works
      const vSend = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ userId: uid, email, username });
      expect(vSend.status).toBe(200);
      const vOtp = await fetchTestOtp(email, vSend.body?.code);
      const vConf = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email, otp: vOtp });
      expect(vConf.status).toBe(200);

      // #1 Direct change-password -> 200
      const c1 = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${tok}`)
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ userId: uid, oldPassword: 'CrossPw#0001!', newPassword: 'CrossPw#0002!', confirmPassword: 'CrossPw#0002!' });
      expect(c1.status).toBe(200);
      tok = c1.body.token;
      expect(tok).toBeTruthy();

      // #2 OTP reset-password-with-otp -> 200
      const rSend1 = await request(app).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email, userId: uid });
      expect(rSend1.status).toBe(200);
      const rOtp1 = await fetchTestOtp(email, rSend1.body?.code);
      const c2 = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ email, userId: uid, otp: rOtp1, newPassword: 'CrossPw#0003!', confirmPassword: 'CrossPw#0003!' });
      expect(c2.status).toBe(200);
      tok = c2.body.token;
      expect(tok).toBeTruthy();

      // #3 Direct change-password -> 200
      const c3 = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${tok}`)
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ userId: uid, oldPassword: 'CrossPw#0003!', newPassword: 'CrossPw#0004!', confirmPassword: 'CrossPw#0004!' });
      expect(c3.status).toBe(200);
      tok = c3.body.token;
      expect(tok).toBeTruthy();

      // #4 Attempt via OTP reset within 24h -> BLOCKED HTTP 429!
      const rSend2 = await request(app).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email, userId: uid });
      expect(rSend2.status).toBe(200);
      const rOtp2 = await fetchTestOtp(email, rSend2.body?.code);
      const c4Blocked = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ email, userId: uid, otp: rOtp2, newPassword: 'CrossPw#0005!', confirmPassword: 'CrossPw#0005!' });
      expect(c4Blocked.status).toBe(429);
      expect(c4Blocked.body.rateLimitExceeded).toBe(true);

      // Advance +24 hours + 5 seconds -> 24h rolling window resets -> Change #4 SUCCEEDS (HTTP 200)!
      baseNow += 24 * 60 * 60 * 1000 + 5000;
      const c4After24h = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${tok}`)
        .set('x-forwarded-for', ip)
        .set('user-agent', originUa)
        .set('x-device-id', 'trusted_cross_1')
        .send({ userId: uid, oldPassword: 'CrossPw#0004!', newPassword: 'CrossPw#0005!', confirmPassword: 'CrossPw#0005!' });
      expect(c4After24h.status).toBe(200);
    });

    it('2.2: Same IP + DIFFERENT browser triggers strict 1/48h limit, and Same Browser + DIFFERENT IP also triggers 1/48h limit', async () => {
      const origTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = 'true';
      try {
        const ts = baseNow;
        const sharedIp = '203.0.113.10';

        // Case A: Same IP, Different Browser (Chrome -> Safari)
        const emailA = `pw_diffbr_${ts}@gmail.com`;
        const userA = `pw_diffbr_${ts}`;
        const regA = await request(app)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .set('x-forwarded-for', sharedIp)
          .set('user-agent', originUa)
          .set('x-device-id', 'dev_same_ip')
          .send({ name: 'Diff Browser User', username: userA, email: emailA, password: 'DiffBr#0001!' });
        expect(regA.status).toBe(201);
        const uidA = regA.body.user.id;

        // Sign in on SAME IP & SAME deviceId, but DIFFERENT browser (Safari)
        const loginSafari = await request(app)
          .post('/api/auth/login')
          .set('x-forwarded-for', sharedIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'dev_same_ip')
          .send({ identifier: userA, password: 'DiffBr#0001!' });
        expect(loginSafari.status).toBe(200);
        let safariTok = loginSafari.body.token;
        expect(safariTok).toBeTruthy();

        // 1st password change from Safari succeeds (200), 2nd within 48h MUST be blocked (429)
        const br1 = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${safariTok}`)
          .set('x-forwarded-for', sharedIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'dev_same_ip')
          .send({ userId: uidA, oldPassword: 'DiffBr#0001!', newPassword: 'DiffBr#0002!', confirmPassword: 'DiffBr#0002!' });
        expect(br1.status).toBe(200);
        safariTok = br1.body.token;
        expect(safariTok).toBeTruthy();

        const br2 = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${safariTok}`)
          .set('x-forwarded-for', sharedIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'dev_same_ip')
          .send({ userId: uidA, oldPassword: 'DiffBr#0002!', newPassword: 'DiffBr#0003!', confirmPassword: 'DiffBr#0003!' });
        expect(br2.status).toBe(429);
        expect(br2.body.newDevicePasswordLimitExceeded).toBe(true);

        // Case B: Same Browser (Chrome), Different IP
        const emailB = `pw_diffip_${ts}@gmail.com`;
        const userB = `pw_diffip_${ts}`;
        const regB = await request(app)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .set('x-forwarded-for', '198.51.100.10')
          .set('user-agent', originUa)
          .set('x-device-id', 'dev_chrome_orig')
          .send({ name: 'Diff IP User', username: userB, email: emailB, password: 'DiffIp#0001!' });
        expect(regB.status).toBe(201);
        const uidB = regB.body.user.id;

        // Sign in on SAME browser (Chrome) from a NEW IP
        const loginNewIp = await request(app)
          .post('/api/auth/login')
          .set('x-forwarded-for', '198.51.100.99')
          .set('user-agent', originUa)
          .set('x-device-id', 'dev_chrome_orig')
          .send({ identifier: userB, password: 'DiffIp#0001!' });
        expect(loginNewIp.status).toBe(200);
        let newIpTok = loginNewIp.body.token;
        expect(newIpTok).toBeTruthy();

        const ip1 = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${newIpTok}`)
          .set('x-forwarded-for', '198.51.100.99')
          .set('user-agent', originUa)
          .set('x-device-id', 'dev_chrome_orig')
          .send({ userId: uidB, oldPassword: 'DiffIp#0001!', newPassword: 'DiffIp#0002!', confirmPassword: 'DiffIp#0002!' });
        expect(ip1.status).toBe(200);
        newIpTok = ip1.body.token;
        expect(newIpTok).toBeTruthy();

        const ip2 = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${newIpTok}`)
          .set('x-forwarded-for', '198.51.100.99')
          .set('user-agent', originUa)
          .set('x-device-id', 'dev_chrome_orig')
          .send({ userId: uidB, oldPassword: 'DiffIp#0002!', newPassword: 'DiffIp#0003!', confirmPassword: 'DiffIp#0003!' });
        expect(ip2.status).toBe(429);
        expect(ip2.body.newDevicePasswordLimitExceeded).toBe(true);
      } finally {
        if (origTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = origTrustProxy;
      }
    });

    it('2.3: Origin device remains independent when new browser hits 48h lock, and 48h lock expires cleanly after 48h + 10s', async () => {
      const origTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = 'true';
      try {
        const ts = baseNow;
        const email = `pw_48h_${ts}@gmail.com`;
        const username = `pw_48h_${ts}`;
        const origIp = '203.0.113.20';
        const newIp = '198.51.100.40';

        const reg = await request(app)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .set('x-forwarded-for', origIp)
          .set('user-agent', originUa)
          .set('x-device-id', 'orig_lock_dev')
          .send({ name: '48h Expiry User', username, email, password: 'Lock48h#0001!' });
        expect(reg.status).toBe(201);
        const uid = reg.body.user.id;

        // Sign in from new browser/IP and make the 1 allowed password change
        const loginNewDev = await request(app)
          .post('/api/auth/login')
          .set('x-forwarded-for', newIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'new_lock_dev')
          .send({ identifier: username, password: 'Lock48h#0001!' });
        expect(loginNewDev.status).toBe(200);
        let newDevTok = loginNewDev.body.token;
        expect(newDevTok).toBeTruthy();

        const newDev1 = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${newDevTok}`)
          .set('x-forwarded-for', newIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'new_lock_dev')
          .send({ userId: uid, oldPassword: 'Lock48h#0001!', newPassword: 'Lock48h#0002!', confirmPassword: 'Lock48h#0002!' });
        expect(newDev1.status).toBe(200);
        newDevTok = newDev1.body.token;
        expect(newDevTok).toBeTruthy();

        // Still blocked on new device after 47h 50m
        baseNow += (47 * 60 + 50) * 60 * 1000;
        const stillBlockedAt47h50m = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${newDevTok}`)
          .set('x-forwarded-for', newIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'new_lock_dev')
          .send({ userId: uid, oldPassword: 'Lock48h#0002!', newPassword: 'Lock48h#0003!', confirmPassword: 'Lock48h#0003!' });
        expect(stillBlockedAt47h50m.status).toBe(429);
        expect(stillBlockedAt47h50m.body.newDevicePasswordLimitExceeded).toBe(true);

        // Password change rotates all sessions; re-authenticate on Origin Device before reclaiming
        const origRelogin = await request(app)
          .post('/api/auth/login')
          .set('x-forwarded-for', origIp)
          .set('user-agent', originUa)
          .set('x-device-id', 'orig_lock_dev')
          .send({ identifier: username, password: 'Lock48h#0002!' });
        expect(origRelogin.status).toBe(200);
        const origTok = origRelogin.body.token;
        expect(origTok).toBeTruthy();

        // Meanwhile, legitimate owner on Origin Device IS allowed to change password to reclaim account!
        const ownerReclaim = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${origTok}`)
          .set('x-forwarded-for', origIp)
          .set('user-agent', originUa)
          .set('x-device-id', 'orig_lock_dev')
          .send({ userId: uid, oldPassword: 'Lock48h#0002!', newPassword: 'Lock48h#0003!', confirmPassword: 'Lock48h#0003!' });
        expect(ownerReclaim.status).toBe(200);

        // Advance remaining +15 minutes (now > 48 hours since login & 1st change) -> New browser is now >48h old & unlocked!
        baseNow += 15 * 60 * 1000;
        const newDevRelogin = await request(app)
          .post('/api/auth/login')
          .set('x-forwarded-for', newIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'new_lock_dev')
          .send({ identifier: username, password: 'Lock48h#0003!' });
        expect(newDevRelogin.status).toBe(200);
        newDevTok = newDevRelogin.body.token;
        expect(newDevTok).toBeTruthy();

        const after48h = await request(app)
          .post('/api/auth/change-password')
          .set('Authorization', `Bearer ${newDevTok}`)
          .set('x-forwarded-for', newIp)
          .set('user-agent', safariUa)
          .set('x-device-id', 'new_lock_dev')
          .send({ userId: uid, oldPassword: 'Lock48h#0003!', newPassword: 'Lock48h#0004!', confirmPassword: 'Lock48h#0004!' });
        expect(after48h.status).toBe(200);
      } finally {
        if (origTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = origTrustProxy;
      }
    });
  });

  // =========================================================================
  // 3. NEGOTIATION 3-ROUND/24H CAP & 24H ROLLING WINDOW EXPIRY FOR DAILY LIMITS
  // =========================================================================
  describe('3. 3-Round Negotiation Limit (/modify-debt) & 24h Window Expiration Across Daily Quotas', () => {
    async function createVerifiedFriendsPair(prefix: string, ts: number) {
      const u1Name = `${prefix}_a_${ts}`;
      const u2Name = `${prefix}_b_${ts}`;
      const u1Email = `${u1Name}@example.com`;
      const u2Email = `${u2Name}@example.com`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: `${prefix} A`, username: u1Name, email: u1Email, password: 'PairPass#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: `${prefix} B`, username: u2Name, email: u2Email, password: 'PairPass#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      expect(tok1).toBeTruthy();
      expect(tok2).toBeTruthy();

      const s1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).set('x-bypass-cooldown', 'true').send({ userId: user1.id, email: u1Email, username: u1Name });
      expect(s1.status).toBe(200);
      const c1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: u1Email, otp: await fetchTestOtp(u1Email, s1.body?.code) });
      expect(c1.status).toBe(200);

      const s2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).set('x-bypass-cooldown', 'true').send({ userId: user2.id, email: u2Email, username: u2Name });
      expect(s2.status).toBe(200);
      const c2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: u2Email, otp: await fetchTestOtp(u2Email, s2.body?.code) });
      expect(c2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);
      const seed2 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, walletCash: 50000 });
      expect(seed2.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUsername: user1.username, senderName: user1.name, targetUsername: user2.username,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({
        requestId: fr.body.request.id, action: 'ACCEPT', username: user2.username,
      });
      expect(acc.status).toBe(200);
      return { user1, user2, tok1, tok2 };
    }

    it('3.1: Enforces max 3 bilateral negotiation rounds in 24h on /api/transactions/modify-debt and unlocks after 24h', async () => {
      const ts = baseNow;
      const { user1, user2, tok1, tok2 } = await createVerifiedFriendsPair('neg3', ts);
      const txId = `tx_neg_cap_${ts}`;

      // Create & confirm a 100 USD online debt
      const cr = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: user1.id,
          senderUsername: user1.username,
          senderName: user1.name,
          targetUsername: user2.username,
          transaction: {
            id: txId,
            contactName: user2.username,
            targetUsername: user2.username,
            senderUsername: user1.username,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            note: 'Negotiation Cap Test',
          },
        });
      expect(cr.status).toBe(200);

      const conf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: user2.username,
        senderUsername: user1.username,
        actionType: 'CONFIRM',
        transactionId: txId,
        amount: 100,
        currency: 'USD',
      });
      expect(conf.status).toBe(200);

      // Rounds 1, 2, 3 within 24h MUST succeed
      const round1 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok2}`)
        .send({
          transactionId: txId,
          actorUsername: user2.username,
          counterpartyUsername: user1.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 120,
          currency: 'USD',
          fromNegotiation: true,
        });
      expect(round1.status).toBe(200);

      baseNow += 1000;
      const round2 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          transactionId: txId,
          actorUsername: user1.username,
          counterpartyUsername: user2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 110,
          currency: 'USD',
          fromNegotiation: true,
        });
      expect(round2.status).toBe(200);

      baseNow += 1000;
      const round3 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok2}`)
        .send({
          transactionId: txId,
          actorUsername: user2.username,
          counterpartyUsername: user1.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 115,
          currency: 'USD',
          fromNegotiation: true,
        });
      expect(round3.status).toBe(200);

      // Round 4 within 24h MUST be rejected (HTTP 400) with unified 24h limit error
      baseNow += 1000;
      const round4Blocked = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          transactionId: txId,
          actorUsername: user1.username,
          counterpartyUsername: user2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 112,
          currency: 'USD',
          fromNegotiation: true,
        });
      expect(round4Blocked.status).toBe(400);
      expect(String(round4Blocked.body.error)).toMatch(/24|٢٤/i);

      // Advance +24 hours + 5 seconds -> 24h negotiation window expires -> Round 4 SUCCEEDS (HTTP 200)!
      baseNow += 24 * 60 * 60 * 1000 + 5000;
      const round4After24h = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          transactionId: txId,
          actorUsername: user1.username,
          counterpartyUsername: user2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 112,
          currency: 'USD',
          fromNegotiation: true,
        });
      expect(round4After24h.status).toBe(200);
    });

    it('3.2: Daily Peer Quota (7/24h) & Per-Debt Settlement Cycle (3/24h) automatically unlock after 24h without manual reset', async () => {
      const ts = baseNow;
      const { user1, user2, tok1, tok2 } = await createVerifiedFriendsPair('roll24', ts);

      // Create 7 online requests to reach peer daily cap of 7
      const debtTxId = `tx_roll_1_${ts}`;
      for (let i = 1; i <= 7; i++) {
        const id = i === 1 ? debtTxId : `tx_roll_${i}_${ts}`;
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            senderUserId: user1.id,
            senderUsername: user1.username,
            senderName: user1.name,
            targetUsername: user2.username,
            transaction: {
              id,
              contactName: user2.username,
              targetUsername: user2.username,
              senderUsername: user1.username,
              signedAmount: -100,
              originalAmount: 100,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: new Date(baseNow).toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);
        // Confirm & keep pending count < 8 so only the 7/24h peer limit triggers
        const conf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
          responderUsername: user2.username,
          senderUsername: user1.username,
          actionType: 'CONFIRM',
          transactionId: id,
          amount: 100,
          currency: 'USD',
        });
        expect(conf.status).toBe(200);
        baseNow += 100;
      }

      // 8th new request to same peer within 24h MUST fail (429)
      const eighthBlocked = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: user1.username,
          senderName: user1.name,
          targetUsername: user2.username,
          transaction: {
            id: `tx_roll_8_${ts}`,
            contactName: user2.username,
            targetUsername: user2.username,
            senderUsername: user1.username,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(eighthBlocked.status).toBe(429);

      // Test 3/24h settlement requests on debtTxId (4th rejected with 429)
      for (let s = 1; s <= 3; s++) {
        const settleId = `tx-settle-roll-${s}-${ts}`;
        const sr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tok2}`)
          .send({
            senderUserId: user2.id,
            senderUsername: user2.username,
            senderName: user2.name,
            targetUsername: user1.username,
            transaction: {
              id: settleId,
              debtTransactionId: debtTxId,
              originalTxId: debtTxId,
              subType: 'SETTLEMENT',
              contactName: user1.username,
              signedAmount: -10,
              originalAmount: 10,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: new Date(baseNow).toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(sr.status).toBe(200);
        // Reject settlement so debt remains open and pending count stays clean
        const rej = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok1}`).send({
          responderUsername: user1.username,
          senderUsername: user2.username,
          actionType: 'REJECT',
          transactionId: settleId,
          debtTransactionId: debtTxId,
          amount: 10,
          currency: 'USD',
        });
        expect(rej.status).toBe(200);
        baseNow += 100;
      }

      const sr4Blocked = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok2}`)
        .send({
          senderUserId: user2.id,
          senderUsername: user2.username,
          senderName: user2.name,
          targetUsername: user1.username,
          transaction: {
            id: `tx-settle-roll-4-${ts}`,
            debtTransactionId: debtTxId,
            originalTxId: debtTxId,
            subType: 'SETTLEMENT',
            contactName: user1.username,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(sr4Blocked.status).toBe(429);

      // Advance +24 hours + 10 seconds -> BOTH the 7/24h peer quota AND 3/24h settlement cycle unlock automatically!
      baseNow += 24 * 60 * 60 * 1000 + 10000;

      const eighthAfter24h = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: user1.username,
          senderName: user1.name,
          targetUsername: user2.username,
          transaction: {
            id: `tx_roll_8_unlocked_${ts}`,
            contactName: user2.username,
            targetUsername: user2.username,
            senderUsername: user1.username,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(eighthAfter24h.status).toBe(200);

      const sr4After24h = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok2}`)
        .send({
          senderUserId: user2.id,
          senderUsername: user2.username,
          senderName: user2.name,
          targetUsername: user1.username,
          transaction: {
            id: `tx-settle-roll-4-unlocked-${ts}`,
            debtTransactionId: debtTxId,
            originalTxId: debtTxId,
            subType: 'SETTLEMENT',
            contactName: user1.username,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(sr4After24h.status).toBe(200);
    });
  });

  // =========================================================================
  // 4. HARDENING GUARDS AGAINST LIMIT BYPASSES & FRIEND 24H RESET
  // =========================================================================
  describe('4. Hardening Guards Against Limit Bypasses & Friend 24h Window Expiry', () => {
    it('4.1: /api/sync/accounts cannot overwrite an existing user passwordHash to bypass 3/24h password limits', async () => {
      const sfx = String(baseNow).slice(-9);
      const email = `spg_${sfx}@gmail.com`;
      const username = `spg_${sfx}`;
      const realPassword = 'RealOwnerPw#2026!';

      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ name: 'Sync Guard User', username, email, password: realPassword });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      const tok = reg.body.token;
      expect(tok).toBeTruthy();

      // Attempt to overwrite existing user's password via /api/sync/accounts
      const hijackSync = await request(app)
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          userId: uid,
          accounts: [
            {
              id: uid,
              name: 'Sync Guard User',
              username,
              email,
              password: 'HijackedPw#9999!',
              passwordHash: 'HijackedPw#9999!',
            },
          ],
        });
      expect(hijackSync.status).toBe(200);

      // Login with hijacked password MUST FAIL (401); login with original password MUST SUCCEED (200)
      const failLogin = await request(app)
        .post('/api/auth/login')
        .send({ identifier: username, password: 'HijackedPw#9999!' });
      expect(failLogin.status).toBe(401);

      const okLogin = await request(app)
        .post('/api/auth/login')
        .send({ identifier: username, password: realPassword });
      expect(okLogin.status).toBe(200);
    });

    it('4.2: Client backdated transaction.date, modifiedAt, and requestedAt cannot dodge 24h quotas (7/peer, 3 pending edits, 3 negotiations)', async () => {
      const ts = baseNow;
      const u1Name = `backdate_a_${ts}`;
      const u2Name = `backdate_b_${ts}`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Backdate A', username: u1Name, email: `${u1Name}@example.com`, password: 'BackPass#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Backdate B', username: u2Name, email: `${u2Name}@example.com`, password: 'BackPass#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      expect(tok1).toBeTruthy();
      expect(tok2).toBeTruthy();

      const s1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).set('x-bypass-cooldown', 'true').send({ userId: user1.id, email: `${u1Name}@example.com`, username: u1Name });
      expect(s1.status).toBe(200);
      const c1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: `${u1Name}@example.com`, otp: await fetchTestOtp(`${u1Name}@example.com`, s1.body?.code) });
      expect(c1.status).toBe(200);

      const s2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).set('x-bypass-cooldown', 'true').send({ userId: user2.id, email: `${u2Name}@example.com`, username: u2Name });
      expect(s2.status).toBe(200);
      const c2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: `${u2Name}@example.com`, otp: await fetchTestOtp(`${u2Name}@example.com`, s2.body?.code) });
      expect(c2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);
      const seed2 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, walletCash: 50000 });
      expect(seed2.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({
        requestId: fr.body.request.id, action: 'ACCEPT', username: u2Name,
      });
      expect(acc.status).toBe(200);

      const backdated48hIso = new Date(baseNow - 48 * 60 * 60 * 1000).toISOString();

      // 1) Create 7 online requests with transaction.date = 48h in the past -> server still enforces 7/24h via serverQuotaAt!
      for (let i = 1; i <= 7; i++) {
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            senderUserId: user1.id,
            senderUsername: u1Name,
            senderName: user1.name,
            targetUsername: u2Name,
            transaction: {
              id: `tx_bd_${i}_${ts}`,
              contactName: u2Name,
              targetUsername: u2Name,
              senderUsername: u1Name,
              signedAmount: -50,
              originalAmount: 50,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: backdated48hIso,
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);
        if (i < 7) {
          const cf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
            responderUsername: u2Name,
            senderUsername: u1Name,
            actionType: 'CONFIRM',
            transactionId: `tx_bd_${i}_${ts}`,
            amount: 50,
            currency: 'USD',
          });
          expect(cf.status).toBe(200);
        }
      }

      // Confirm #7 too and try #8 (even backdated 48h) -> MUST fail with 429!
      const cf7 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: u2Name,
        senderUsername: u1Name,
        actionType: 'CONFIRM',
        transactionId: `tx_bd_7_${ts}`,
        amount: 50,
        currency: 'USD',
      });
      expect(cf7.status).toBe(200);

      const eighthBackdated = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: u1Name,
          senderName: user1.name,
          targetUsername: u2Name,
          transaction: {
            id: `tx_bd_8_${ts}`,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: backdated48hIso,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(eighthBackdated.status).toBe(429);

      // 2) Pending edits with modifiedAt = 48h ago STILL hit the 3/24h limit
      baseNow += 24 * 60 * 60 * 1000 + 5000;
      const pendTxId = `tx_bd_pend_${ts}`;
      const pCr = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: u1Name,
          senderName: user1.name,
          targetUsername: u2Name,
          transaction: {
            id: pendTxId,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -80,
            originalAmount: 80,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(pCr.status).toBe(200);

      for (let e = 1; e <= 3; e++) {
        const ed = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            transactionId: pendTxId,
            senderUsername: u1Name,
            newAmount: 80 + e,
            currency: 'USD',
            modifiedAt: new Date(baseNow - 48 * 60 * 60 * 1000).toISOString(),
          });
        expect(ed.status).toBe(200);
        baseNow += 100;
      }
      const fourthEditBlocked = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          transactionId: pendTxId,
          senderUsername: u1Name,
          newAmount: 90,
          currency: 'USD',
          modifiedAt: new Date(baseNow - 48 * 60 * 60 * 1000).toISOString(),
        });
      expect(fourthEditBlocked.status).toBe(400);
      expect(fourthEditBlocked.body.pendingEditLimitReached).toBe(true);

      // 3) Confirm pending tx and try 3 negotiations with backdated requestedAt -> 4th MUST fail (400)!
      const pConf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: u2Name,
        senderUsername: u1Name,
        actionType: 'CONFIRM',
        transactionId: pendTxId,
        amount: 83,
        currency: 'USD',
      });
      expect(pConf.status).toBe(200);
      for (let n = 1; n <= 3; n++) {
        const actor = n % 2 === 1 ? u2Name : u1Name;
        const actorTok = n % 2 === 1 ? tok2 : tok1;
        const counter = n % 2 === 1 ? u1Name : u2Name;
        const neg = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${actorTok}`)
          .send({
            transactionId: pendTxId,
            actorUsername: actor,
            counterpartyUsername: counter,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 90 + n,
            currency: 'USD',
            fromNegotiation: true,
            requestedAt: new Date(baseNow - 48 * 60 * 60 * 1000).toISOString(),
          });
        expect(neg.status).toBe(200);
        baseNow += 100;
      }
      const fourthNegBlocked = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          transactionId: pendTxId,
          actorUsername: u1Name,
          counterpartyUsername: u2Name,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 99,
          currency: 'USD',
          fromNegotiation: true,
          requestedAt: new Date(baseNow - 48 * 60 * 60 * 1000).toISOString(),
        });
      expect(fourthNegBlocked.status).toBe(400);
    });

    it('4.3: Production runtime blocks spoofed test/cooldown bypass headers (OTP, /export-backup, /sync/accounts), honoring only LIVE_TEST_BOT_SECRET', async () => {
      const sfx = String(baseNow).slice(-9);
      const origNodeEnv = process.env.NODE_ENV;
      const origSecret = process.env.LIVE_TEST_BOT_SECRET;
      const origSessionSecret = process.env.SESSION_SECRET;
      const origSmtpUser = process.env.SMTP_USER;
      const origSmtpPass = process.env.SMTP_PASS;
      process.env.SESSION_SECRET = 'prod_hardening_test_secret_32_chars_min_2026';

      const prodEmail = `phard_${sfx}@example.com`;
      const prodUser = `phard_${sfx}`;

      // Register user first while in test mode
      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ name: 'Prod Hardening', username: prodUser, email: prodEmail, password: 'ProdHard#2026!' });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      const tok = reg.body.token;
      expect(tok).toBeTruthy();

      const transportSpy = jest.spyOn(nodemailer, 'createTransport').mockReturnValue({
        sendMail: async () => ({ messageId: 'prod-hardening-mock' }),
      } as any);
      try {
        process.env.NODE_ENV = 'production';
        process.env.LIVE_TEST_BOT_SECRET = 'top-secret-ci-token-2026';
        process.env.SMTP_USER = 'prod-test@example.com';
        process.env.SMTP_PASS = 'prod-test-pass';

        // 1) Spoofed headers CANNOT bypass OTP 60s cooldown in production
        const otp1 = await request(app)
          .post('/api/auth/send-verify-email-otp')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-fairshare-test', 'true')
          .send({ userId: uid, email: prodEmail, username: prodUser });
        expect(otp1.body.success).toBe(true);

        baseNow += 1000;
        const otp2Spoofed = await request(app)
          .post('/api/auth/send-verify-email-otp')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-fairshare-test', 'true')
          .set('x-fairshare-live-bot', 'authorized_fairshare_live_runner')
          .set('x-bot-token', 'fairshare_authorized_live_tester')
          .set('user-agent', 'superagent/1.0')
          .send({ userId: uid, email: prodEmail, username: prodUser });
        expect(otp2Spoofed.body.success).toBe(false);
        expect(otp2Spoofed.body.rateLimitExceeded).toBe(true);

        // 2) Spoofed x-bypass-cooldown CANNOT bypass /api/export-backup 15s cooldown in production
        const exp1 = await request(app)
          .post('/api/export-backup')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .send({ userId: uid });
        expect(exp1.status).toBe(200);

        const exp2Spoofed = await request(app)
          .post('/api/export-backup')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-fairshare-test', 'true')
          .send({ userId: uid });
        expect(exp2Spoofed.status).toBe(429);

        // Production blocks bypass secrets too until 15s cooldown elapses, then allows export
        const expBlockedProd = await request(app)
          .post('/api/export-backup')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-live-test-secret', 'top-secret-ci-token-2026')
          .send({ userId: uid });
        expect(expBlockedProd.status).toBe(429);

        baseNow += 16 * 1000;
        const expAfterCooldown = await request(app)
          .post('/api/export-backup')
          .set('Authorization', `Bearer ${tok}`)
          .send({ userId: uid });
        expect(expAfterCooldown.status).toBe(200);

        // 3) Production enforces 5 sub-accounts/24h on /api/sync/accounts by default
        const subAccounts = Array.from({ length: 6 }, (_, i) => ({
          id: `subp_${sfx}_${i}`,
          name: `Sub ${i}`,
          username: `subp_${sfx}_${i}`,
          email: `subp_${sfx}_${i}@example.com`,
        }));
        const subBlocked = await request(app)
          .post('/api/sync/accounts')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-fairshare-test', 'true')
          .set('x-device-id', `prod_dev_${sfx}`)
          .send({ userId: uid, accounts: subAccounts });
        expect(subBlocked.status).toBe(429);
      } finally {
        transportSpy.mockRestore();
        process.env.NODE_ENV = origNodeEnv;
        if (origSecret === undefined) {
          delete process.env.LIVE_TEST_BOT_SECRET;
        } else {
          process.env.LIVE_TEST_BOT_SECRET = origSecret;
        }
        if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = origSessionSecret;
        if (origSmtpUser === undefined) delete process.env.SMTP_USER;
        else process.env.SMTP_USER = origSmtpUser;
        if (origSmtpPass === undefined) delete process.env.SMTP_PASS;
        else process.env.SMTP_PASS = origSmtpPass;
      }
    });

    it('4.4: Friend request daily quota (15/24h) resets cleanly after 24 hours elapse', async () => {
      const sfx = String(baseNow).slice(-9);
      const senderName = `fr24_${sfx}`;
      const senderEmail = `${senderName}@example.com`;
      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ name: 'Friend Quota 24h', username: senderName, email: senderEmail, password: 'Friend24h#2026!' });
      expect(reg.status).toBe(201);
      const uid = reg.body.user.id;
      const tok = reg.body.token;
      expect(tok).toBeTruthy();
      const sSender = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ userId: uid, email: senderEmail, username: senderName });
      expect(sSender.status).toBe(200);
      const cSender = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: senderEmail, otp: await fetchTestOtp(senderEmail, sSender.body?.code) });
      expect(cSender.status).toBe(200);

      // Register & verify 16 real target accounts so we test 15/24h quota (not phantom enumeration ban)
      for (let i = 1; i <= 16; i++) {
        const tUser = `ft_${sfx}_${i}`;
        const tEmail = `${tUser}@example.com`;
        const rt = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
          name: `Target ${i}`, username: tUser, email: tEmail, password: 'Target24h#2026!',
        });
        expect(rt.status).toBe(201);
        const tUid = rt.body.user.id;
        const tTok = rt.body.token;
        const st = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tTok}`).set('x-bypass-cooldown', 'true').send({ userId: tUid, email: tEmail, username: tUser });
        expect(st.status).toBe(200);
        const ct = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tTok}`).send({ userId: tUid, email: tEmail, otp: await fetchTestOtp(tEmail, st.body?.code) });
        expect(ct.status).toBe(200);
      }

      // Exhaust 15 friend requests in 24h
      for (let i = 1; i <= 15; i++) {
        const res = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok}`).send({
          senderUserId: uid,
          senderUsername: senderName,
          senderName: 'Friend Quota 24h',
          targetUsername: `ft_${sfx}_${i}`,
        });
        expect(res.status).toBe(200);
        baseNow += 50;
      }

      // 16th within 24h MUST hit 429 dailyQuotaExceeded
      const blocked16 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok}`).send({
        senderUserId: uid,
        senderUsername: senderName,
        senderName: 'Friend Quota 24h',
        targetUsername: `ft_${sfx}_16`,
      });
      expect(blocked16.status).toBe(429);
      expect(blocked16.body.dailyQuotaExceeded).toBe(true);

      // Advance +24 hours + 10 seconds -> quota rolls over -> 16th SUCCEEDS (200)!
      baseNow += 24 * 60 * 60 * 1000 + 10000;
      const unlocked16 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok}`).send({
        senderUserId: uid,
        senderUsername: senderName,
        senderName: 'Friend Quota 24h',
        targetUsername: `ft_${sfx}_16`,
      });
      expect(unlocked16.status).toBe(200);
    });
  });

  // =========================================================================
  // 5. 7-DAY SILENT PENDING TRANSACTION REQUEST EXPIRATION & EMAIL CLEANUP
  // =========================================================================
  describe('5. 7-Day Silent Pending Transaction Request Expiration & Gmail Template Cleanup', () => {
    it('5.1: Pending new tx, settlement, modification, and extension stay alive < 7 days and silently vanish from BOTH parties at >= 7 days with zero notifications', async () => {
      const ts = baseNow;
      const u1Name = `exp7_a_${ts}`;
      const u2Name = `exp7_b_${ts}`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Expire Seven A', username: u1Name, email: `${u1Name}@example.com`, password: 'Expire7#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Expire Seven B', username: u2Name, email: `${u2Name}@example.com`, password: 'Expire7#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      expect(tok1).toBeTruthy();
      expect(tok2).toBeTruthy();

      // Verify both accounts' emails so the 7-day unverified-account purge does not delete them
      const v1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, username: u1Name });
      expect(v1.status).toBe(200);
      const o1 = await fetchTestOtp(user1.email, v1.body?.code);
      const c1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, otp: o1 });
      expect(c1.status).toBe(200);

      const v2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, username: u2Name });
      expect(v2.status).toBe(200);
      const o2 = await fetchTestOtp(user2.email, v2.body?.code);
      const c2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, otp: o2 });
      expect(c2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);
      const seed2 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, walletCash: 50000 });
      expect(seed2.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id,
        senderUsername: u1Name,
        senderName: user1.name,
        targetUsername: u2Name,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({
        requestId: fr.body.request.id,
        action: 'ACCEPT',
        username: u2Name,
      });
      expect(acc.status).toBe(200);

      // A) Create a confirmed base debt for testing pending settlement, modification, and extension
      const baseDebtId = `tx_exp7_base_${ts}`;
      const baseDueDate = new Date(baseNow + 20 * 24 * 60 * 60 * 1000).toISOString();
      const baseRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: u1Name,
          senderName: user1.name,
          targetUsername: u2Name,
          transaction: {
            id: baseDebtId,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            dueDate: baseDueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(baseRes.status).toBe(200);

      const baseConf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: u2Name,
        senderUsername: u1Name,
        actionType: 'CONFIRM',
        transactionId: baseDebtId,
        amount: 200,
        currency: 'USD',
      });
      expect(baseConf.status).toBe(200);

      // B) Create another confirmed debt specifically to hold pending modification + pending extension
      const modDebtId = `tx_exp7_moddebt_${ts}`;
      const modDebtRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id,
          senderUsername: u1Name,
          senderName: user1.name,
          targetUsername: u2Name,
          transaction: {
            id: modDebtId,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow).toISOString(),
            dueDate: baseDueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(modDebtRes.status).toBe(200);
      const modDebtConf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: u2Name,
        senderUsername: u1Name,
        actionType: 'CONFIRM',
        transactionId: modDebtId,
        amount: 150,
        currency: 'USD',
      });
      expect(modDebtConf.status).toBe(200);

      baseNow += 5000;

      // 1) Pending NEW transaction request
      const pendNewId = `tx_exp7_new_${ts}`;
      const newPendRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id,
        senderUsername: u1Name,
        senderName: user1.name,
        targetUsername: u2Name,
        transaction: {
          id: pendNewId,
          contactName: u2Name,
          targetUsername: u2Name,
          senderUsername: u1Name,
          signedAmount: -75,
          originalAmount: 75,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(baseNow).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(newPendRes.status).toBe(200);

      // 2) Pending SETTLEMENT request on baseDebtId
      const pendSettleId = `tx-settle-exp7-${ts}`;
      const settleReqRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tok2}`).send({
        senderUserId: user2.id,
        senderUsername: u2Name,
        senderName: user2.name,
        targetUsername: u1Name,
        transaction: {
          id: pendSettleId,
          debtTransactionId: baseDebtId,
          originalTxId: baseDebtId,
          subType: 'SETTLEMENT',
          contactName: u1Name,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(baseNow).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(settleReqRes.status).toBe(200);

      // 3) Pending MODIFICATION request on modDebtId
      const modReqRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tok1}`).send({
        transactionId: modDebtId,
        actorUsername: u1Name,
        counterpartyUsername: u2Name,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 190,
        currency: 'USD',
        reason: 'Pending 7d test mod',
      });
      expect(modReqRes.status).toBe(200);

      // 4) Pending EXTENSION request on modDebtId
      const extDueDate = new Date(baseNow + 30 * 24 * 60 * 60 * 1000).toISOString();
      const extReqRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${tok2}`).send({
        transactionId: modDebtId,
        requestedBy: u2Name,
        counterpartyUsername: u1Name,
        actionType: 'REQUEST',
        newDueDate: extDueDate,
        reason: 'Pending 7d test ext',
      });
      expect(extReqRes.status).toBe(200);

      // At 6 days + 23 hours: ALL 4 pending requests & their pending notifications MUST still exist
      baseNow += 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;

      const u1RestoreBefore = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      const u2RestoreBefore = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user2.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok2}`);
      expect(u1RestoreBefore.status).toBe(200);
      expect(u2RestoreBefore.status).toBe(200);

      const u1TxsBefore: any[] = u1RestoreBefore.body.transactions || [];
      const u2TxsBefore: any[] = u2RestoreBefore.body.transactions || [];

      expect(u1TxsBefore.some((t) => t.id === pendNewId || t.originalTxId === pendNewId)).toBe(true);
      expect(u2TxsBefore.some((t) => t.id === pendNewId || t.originalTxId === pendNewId)).toBe(true);
      expect(u1TxsBefore.some((t) => t.id === pendSettleId || t.originalTxId === pendSettleId)).toBe(true);
      expect(u2TxsBefore.some((t) => t.id === pendSettleId || t.originalTxId === pendSettleId)).toBe(true);
      expect(u1TxsBefore.find((t) => t.id === modDebtId || t.originalTxId === modDebtId)?.pendingAmountModification?.status).toBe('PENDING');
      expect(u2TxsBefore.find((t) => t.id === modDebtId || t.originalTxId === modDebtId)?.pendingAmountModification?.status).toBe('PENDING');
      expect(u1TxsBefore.find((t) => t.id === modDebtId || t.originalTxId === modDebtId)?.pendingExtension?.status).toBe('PENDING');
      expect(u2TxsBefore.find((t) => t.id === modDebtId || t.originalTxId === modDebtId)?.pendingExtension?.status).toBe('PENDING');

      const u1NotifsBefore = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${tok1}`).send({ username: u1Name, userId: user1.id });
      const u2NotifsBefore = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${tok2}`).send({ username: u2Name, userId: user2.id });
      expect(u1NotifsBefore.status).toBe(200);
      expect(u2NotifsBefore.status).toBe(200);
      const countU1NotifsBefore = (u1NotifsBefore.body.notifications || []).length;
      const countU2NotifsBefore = (u2NotifsBefore.body.notifications || []).length;

      expect((u2NotifsBefore.body.notifications || []).some((n: any) => n.type === 'TRANSACTION_PENDING' && n.transactionId === pendNewId)).toBe(true);
      expect((u1NotifsBefore.body.notifications || []).some((n: any) => n.type === 'TRANSACTION_PENDING' && n.transactionId === pendSettleId)).toBe(true);
      expect((u2NotifsBefore.body.notifications || []).some((n: any) => n.type === 'DEBT_MODIFICATION_REQUESTED')).toBe(true);
      expect((u1NotifsBefore.body.notifications || []).some((n: any) => n.type === 'DEBT_EXTENSION_REQUESTED')).toBe(true);

      // Advance past 7 days (+2 hours -> 7d + 1h total)
      baseNow += 2 * 60 * 60 * 1000;

      // Poll notifications FIRST -> triggers cleanup silently with ZERO new notifications!
      const u1NotifsAfter = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${tok1}`).send({ username: u1Name, userId: user1.id });
      const u2NotifsAfter = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${tok2}`).send({ username: u2Name, userId: user2.id });
      expect(u1NotifsAfter.status).toBe(200);
      expect(u2NotifsAfter.status).toBe(200);
      const u1ListAfter: any[] = u1NotifsAfter.body.notifications || [];
      const u2ListAfter: any[] = u2NotifsAfter.body.notifications || [];

      expect(u1ListAfter.length).toBeLessThan(countU1NotifsBefore);
      expect(u2ListAfter.length).toBeLessThan(countU2NotifsBefore);
      expect(Array.isArray(u1NotifsAfter.body.deletedIds)).toBe(true);
      expect(Array.isArray(u2NotifsAfter.body.deletedIds)).toBe(true);
      expect((u1NotifsAfter.body.deletedIds || []).length).toBeGreaterThanOrEqual(2);
      expect((u2NotifsAfter.body.deletedIds || []).length).toBeGreaterThanOrEqual(2);
      expect(u2ListAfter.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === pendNewId)).toBe(false);
      expect(u1ListAfter.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === pendSettleId)).toBe(false);
      expect(u1ListAfter.some((n) => n.type === 'DEBT_SETTLEMENT_REQUESTED')).toBe(false);
      expect(u2ListAfter.some((n) => n.type === 'DEBT_MODIFICATION_REQUESTED')).toBe(false);
      expect(u1ListAfter.some((n) => n.type === 'DEBT_EXTENSION_REQUESTED')).toBe(false);
      // Confirm NO rejection/expiration/timeout notification was generated for either user
      expect(u1ListAfter.some((n) => n.type === 'TRANSACTION_REJECTED' || n.type === 'DEBT_MODIFICATION_REJECTED' || n.type === 'DEBT_EXTENSION_REJECTED' || n.type === 'DEBT_SETTLEMENT_REJECTED')).toBe(false);
      expect(u2ListAfter.some((n) => n.type === 'TRANSACTION_REJECTED' || n.type === 'DEBT_MODIFICATION_REJECTED' || n.type === 'DEBT_EXTENSION_REJECTED' || n.type === 'DEBT_SETTLEMENT_REJECTED')).toBe(false);

      // Restore ledgers for BOTH parties -> all 4 pending requests are completely removed from BOTH sides
      const u1RestoreAfter = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      const u2RestoreAfter = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user2.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok2}`);
      expect(u1RestoreAfter.status).toBe(200);
      expect(u2RestoreAfter.status).toBe(200);
      const u1TxsAfter: any[] = u1RestoreAfter.body.transactions || [];
      const u2TxsAfter: any[] = u2RestoreAfter.body.transactions || [];

      expect(u1TxsAfter.some((t) => t.id === pendNewId || t.originalTxId === pendNewId)).toBe(false);
      expect(u2TxsAfter.some((t) => t.id === pendNewId || t.originalTxId === pendNewId)).toBe(false);
      expect(u1TxsAfter.some((t) => t.id === pendSettleId || t.originalTxId === pendSettleId)).toBe(false);
      expect(u2TxsAfter.some((t) => t.id === pendSettleId || t.originalTxId === pendSettleId)).toBe(false);

      const u1BaseAfter = u1TxsAfter.find((t) => t.id === baseDebtId || t.originalTxId === baseDebtId);
      const u2BaseAfter = u2TxsAfter.find((t) => t.id === baseDebtId || t.originalTxId === baseDebtId);
      expect(u1BaseAfter).toBeDefined();
      expect(u2BaseAfter).toBeDefined();
      expect(u1BaseAfter.pendingSettlement).toBeUndefined();
      expect(u2BaseAfter.pendingSettlement).toBeUndefined();
      expect(u1BaseAfter.settled).not.toBe(true);
      expect(u1BaseAfter.originalAmount).toBe(200);
      expect(u1BaseAfter.remainingAmount).toBeUndefined();

      const u1ModAfter = u1TxsAfter.find((t) => t.id === modDebtId || t.originalTxId === modDebtId);
      const u2ModAfter = u2TxsAfter.find((t) => t.id === modDebtId || t.originalTxId === modDebtId);
      expect(u1ModAfter).toBeDefined();
      expect(u2ModAfter).toBeDefined();
      expect(u1ModAfter.pendingAmountModification).toBeUndefined();
      expect(u2ModAfter.pendingAmountModification).toBeUndefined();
      expect(u1ModAfter.pendingExtension).toBeUndefined();
      expect(u2ModAfter.pendingExtension).toBeUndefined();
      expect(u1ModAfter.originalAmount).toBe(150);
      expect(u1ModAfter.dueDate).toBe(baseDueDate);
      expect(u1ModAfter.amountModificationHistory || []).toHaveLength(0);
      expect(u1ModAfter.extensionHistory || []).toHaveLength(0);

      // Stale client backup attempting to push an expired pending request CANNOT resurrect it
      const stalePush = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok1}`).send({
        userId: user1.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: pendNewId,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -75,
            originalAmount: 75,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow - 8 * 24 * 60 * 60 * 1000).toISOString(),
            serverQuotaAt: new Date(baseNow - 8 * 24 * 60 * 60 * 1000).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        ],
      });
      expect(stalePush.status).toBe(200);

      const u1RestoreAfterPush = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      expect(u1RestoreAfterPush.status).toBe(200);
      expect((u1RestoreAfterPush.body.transactions || []).some((t: any) => t.id === pendNewId)).toBe(false);
    });

    it('5.2: Client pruneExpiredPendingRequests prunes >= 7 day pending requests cleanly and preserves confirmed/direct entries', () => {
      const now = baseNow;
      const oldIso = new Date(now - PENDING_TX_REQUEST_EXPIRATION_MS - 1000).toISOString();
      const freshIso = new Date(now - PENDING_TX_REQUEST_EXPIRATION_MS + 60 * 60 * 1000).toISOString();

      const res = pruneExpiredPendingRequests(
        [
          {
            id: 'tx_old_pend',
            contactName: '@peer',
            signedAmount: -30,
            originalAmount: 30,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: oldIso,
            status: 'PENDING_APPROVAL',
          },
          {
            id: 'tx_fresh_pend',
            contactName: '@peer',
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: freshIso,
            status: 'PENDING_APPROVAL',
          },
          {
            id: 'tx_old_confirmed_with_reqs',
            contactName: '@peer',
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: oldIso,
            status: 'CONFIRMED',
            pendingSettlement: {
              requestedBy: 'peer',
              requestedAmount: 50,
              status: 'PENDING',
              requestedAt: oldIso,
              settlementTxId: 'tx_old_settle_child',
            },
            pendingAmountModification: {
              requestedBy: 'me',
              requestedByRole: 'CREDITOR',
              previousAmount: 100,
              newAmount: 120,
              deltaAmount: 20,
              currency: 'USD',
              status: 'PENDING',
              requestedAt: oldIso,
            },
            pendingExtension: {
              requestedBy: 'peer',
              requestedByRole: 'DEBTOR',
              newDueDate: new Date(now + 10 * 24 * 3600 * 1000).toISOString(),
              status: 'PENDING',
              requestedAt: oldIso,
            },
          },
          {
            id: 'tx_old_settle_child',
            debtTransactionId: 'tx_old_confirmed_with_reqs',
            originalTxId: 'tx_old_confirmed_with_reqs',
            subType: 'SETTLEMENT',
            contactName: '@peer',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: oldIso,
            status: 'PENDING_APPROVAL',
          },
        ] as any[],
        now
      );

      expect(res.changed).toBe(true);
      expect(res.transactions.map((t) => t.id)).toEqual(['tx_fresh_pend', 'tx_old_confirmed_with_reqs']);
      const keptConfirmed = res.transactions.find((t) => t.id === 'tx_old_confirmed_with_reqs')!;
      expect(keptConfirmed.pendingSettlement).toBeUndefined();
      expect(keptConfirmed.pendingAmountModification).toBeUndefined();
      expect(keptConfirmed.pendingExtension).toBeUndefined();
    });

    it('5.3: Gmail login security alert template no longer includes the 2FA / App-lock advice bullet', () => {
      const arAlert = buildLoginSecurityAlertEmailContent('ahmad_dev', '203.0.113.10', true);
      const enAlert = buildLoginSecurityAlertEmailContent('ahmad_dev', '203.0.113.10', false);
      expect(arAlert.subject).toContain('تنبيه أمان');
      expect(enAlert.subject).toContain('Security Alert');
      for (const content of [arAlert.textBody, arAlert.htmlBody, enAlert.textBody, enAlert.htmlBody]) {
        expect(content).toContain('@ahmad_dev');
        expect(content).toContain('203.0.113.10');
        expect(content).not.toContain('فعّل الحماية الإضافية');
        expect(content).not.toContain('التحقق الثنائي (2FA) وقفل التطبيق لحماية بياناتك المالية');
        expect(content).not.toContain('تفعيل المصادقة الثنائية (2FA) وقفل التطبيق');
        expect(content).not.toContain('and enable 2FA');
      }
    });

    it('5.4: Exact 7d boundary, tx_mirror_ canonical stripping, and cross-device deletedIds notification purge work cleanly', () => {
      const now = baseNow;
      const justBefore7dIso = new Date(now - PENDING_TX_REQUEST_EXPIRATION_MS + 10_000).toISOString();
      const exact7dIso = new Date(now - PENDING_TX_REQUEST_EXPIRATION_MS).toISOString();

      const res = pruneExpiredPendingRequests(
        [
          {
            id: 'tx_just_before_7d',
            contactName: '@peer',
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: justBefore7dIso,
            serverQuotaAt: justBefore7dIso,
            status: 'PENDING_APPROVAL',
          },
          {
            id: 'tx_mirror_canon_7d',
            contactName: '@peer',
            signedAmount: 35,
            originalAmount: 35,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: exact7dIso,
            serverQuotaAt: exact7dIso,
            status: 'PENDING_APPROVAL',
          },
        ] as any[],
        now
      );

      expect(res.changed).toBe(true);
      expect(res.transactions.map((t) => t.id)).toEqual(['tx_just_before_7d']);
      expect(res.expiredPendingTxIds).toContain('tx_mirror_canon_7d');
      expect(res.expiredPendingTxIds).toContain('canon_7d');

      const origLS = (globalThis as any).localStorage;
      const mem = new Map<string, string>();
      (globalThis as any).localStorage = {
        getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
        setItem: (k: string, v: string) => { mem.set(k, String(v)); },
        removeItem: (k: string) => { mem.delete(k); },
        clear: () => { mem.clear(); },
        key: (i: number) => Array.from(mem.keys())[i] ?? null,
        get length() { return mem.size; },
      };

      try {
        const accId = 'acc_canon_test';
        notificationService.addNotification({
          id: 'txpend_canon_7d_1',
          type: 'TRANSACTION_PENDING',
          title: 'Pending',
          message: 'Pending canon',
          transactionId: 'canon_7d',
          createdAt: new Date(now).toISOString(),
        }, accId);
        notificationService.addNotification({
          id: 'txpend_keep_1',
          type: 'TRANSACTION_PENDING',
          title: 'Keep',
          message: 'Keep me',
          transactionId: 'tx_just_before_7d',
          createdAt: new Date(now).toISOString(),
        }, accId);

        notificationService.pruneExpiredPendingRequestNotifications(res, accId);
        const afterPrune = notificationService.getNotifications(accId);
        expect(afterPrune.map((n) => n.id)).toEqual(['txpend_keep_1']);

        // Cross-device server deletedIds removal (even when serverItems is empty or contains unrelated items)
        notificationService.mergeServerNotifications([], accId, ['txpend_keep_1']);
        expect(notificationService.getNotifications(accId)).toHaveLength(0);
      } finally {
        (globalThis as any).localStorage = origLS;
      }
    });

    it('5.5: Backdated historical tx.date does NOT prematurely expire a newly created pending request (serverQuotaAt / createdAt governs)', async () => {
      const ts = baseNow;
      const u1Name = `exp7_hist_a_${ts}`;
      const u2Name = `exp7_hist_b_${ts}`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Hist A', username: u1Name, email: `${u1Name}@example.com`, password: 'Expire7#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Hist B', username: u2Name, email: `${u2Name}@example.com`, password: 'Expire7#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      const v1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, username: u1Name });
      expect(v1.status).toBe(200);
      const cv1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, otp: await fetchTestOtp(user1.email, v1.body?.code) });
      expect(cv1.status).toBe(200);
      const v2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, username: u2Name });
      expect(v2.status).toBe(200);
      const cv2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, otp: await fetchTestOtp(user2.email, v2.body?.code) });
      expect(cv2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({ requestId: fr.body.request.id, action: 'ACCEPT', username: u2Name });
      expect(acc.status).toBe(200);

      // Transaction display date is 15 days in the past, while serverQuotaAt is NOW
      const histTxId = `tx_exp7_histdate_${ts}`;
      const historicalDateIso = new Date(baseNow - 15 * 24 * 60 * 60 * 1000).toISOString();
      const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id,
        senderUsername: u1Name,
        senderName: user1.name,
        targetUsername: u2Name,
        transaction: {
          id: histTxId,
          contactName: u2Name,
          targetUsername: u2Name,
          senderUsername: u1Name,
          signedAmount: -45,
          originalAmount: 45,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: historicalDateIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createRes.status).toBe(200);

      // Advance 2 days -> must STILL be pending on server and client!
      baseNow += 2 * 24 * 60 * 60 * 1000;
      const u1Res = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      const u2Res = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user2.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok2}`);
      expect(u1Res.status).toBe(200);
      expect(u2Res.status).toBe(200);
      expect((u1Res.body.transactions || []).some((t: any) => t.id === histTxId || t.originalTxId === histTxId)).toBe(true);
      expect((u2Res.body.transactions || []).some((t: any) => t.id === histTxId || t.originalTxId === histTxId)).toBe(true);

      const clientCheck = pruneExpiredPendingRequests(u1Res.body.transactions || [], baseNow);
      expect(clientCheck.transactions.some((t) => t.id === histTxId)).toBe(true);
    });

    it('5.6: Editing a pending tx on Day 2 refreshes txpend notification, yet still expires silently at Day 7 with deletedIds', async () => {
      const ts = baseNow;
      const u1Name = `exp7_edit_a_${ts}`;
      const u2Name = `exp7_edit_b_${ts}`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Edit7 A', username: u1Name, email: `${u1Name}@example.com`, password: 'Expire7#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Edit7 B', username: u2Name, email: `${u2Name}@example.com`, password: 'Expire7#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      const v1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, username: u1Name });
      expect(v1.status).toBe(200);
      const cv1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, otp: await fetchTestOtp(user1.email, v1.body?.code) });
      expect(cv1.status).toBe(200);
      const v2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, username: u2Name });
      expect(v2.status).toBe(200);
      const cv2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, otp: await fetchTestOtp(user2.email, v2.body?.code) });
      expect(cv2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({ requestId: fr.body.request.id, action: 'ACCEPT', username: u2Name });
      expect(acc.status).toBe(200);

      const editTxId = `tx_exp7_ed_${ts}`;
      const crEd = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id,
        senderUsername: u1Name,
        senderName: user1.name,
        targetUsername: u2Name,
        transaction: {
          id: editTxId,
          contactName: u2Name,
          targetUsername: u2Name,
          senderUsername: u1Name,
          signedAmount: -60,
          originalAmount: 60,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(baseNow).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crEd.status).toBe(200);

      // Day 2: edit pending tx (refreshes txpend_ notification on server)
      baseNow += 2 * 24 * 60 * 60 * 1000;
      const editRes = await request(app).post('/api/transactions/edit-pending').set('Authorization', `Bearer ${tok1}`).send({
        transactionId: editTxId,
        senderUsername: u1Name,
        newAmount: 80,
        newCurrency: 'USD',
        newNote: 'Day 2 edit',
      });
      expect(editRes.status).toBe(200);

      // Day 7 (+ 5 days + 5 minutes after Day 2 edit)
      baseNow += 5 * 24 * 60 * 60 * 1000 + 5 * 60 * 1000;

      const u2Notifs = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${tok2}`).send({ username: u2Name, userId: user2.id });
      expect(u2Notifs.status).toBe(200);
      const u2List: any[] = u2Notifs.body.notifications || [];
      expect(u2List.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === editTxId)).toBe(false);
      expect((u2Notifs.body.deletedIds || []).some((id: string) => String(id).startsWith('txpend_'))).toBe(true);

      const u1Restore = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      const u2Restore = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user2.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok2}`);
      expect(u1Restore.status).toBe(200);
      expect(u2Restore.status).toBe(200);
      expect((u1Restore.body.transactions || []).some((t: any) => t.id === editTxId || t.originalTxId === editTxId)).toBe(false);
      expect((u2Restore.body.transactions || []).some((t: any) => t.id === editTxId || t.originalTxId === editTxId)).toBe(false);
    });

    it('5.7: 7-day silent expiry frees peer pending slot (8 max), resists backup-merge resurrection, and preserves contact balances', async () => {
      const ts = baseNow;
      const u1Name = `exp7_slot_a_${ts}`;
      const u2Name = `exp7_slot_b_${ts}`;

      const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Slot7 A', username: u1Name, email: `${u1Name}@example.com`, password: 'Expire7#2026!',
      });
      const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Slot7 B', username: u2Name, email: `${u2Name}@example.com`, password: 'Expire7#2026!',
      });
      expect(r1.status).toBe(201);
      expect(r2.status).toBe(201);
      const user1 = r1.body.user;
      const user2 = r2.body.user;
      const tok1 = r1.body.token;
      const tok2 = r2.body.token;
      const v1 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, username: u1Name });
      expect(v1.status).toBe(200);
      const cv1 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, email: user1.email, otp: await fetchTestOtp(user1.email, v1.body?.code) });
      expect(cv1.status).toBe(200);
      const v2 = await request(app).post('/api/auth/send-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, username: u2Name });
      expect(v2.status).toBe(200);
      const cv2 = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok2}`).send({ userId: user2.id, email: user2.email, otp: await fetchTestOtp(user2.email, v2.body?.code) });
      expect(cv2.status).toBe(200);

      const seed1 = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok1}`).send({ userId: user1.id, walletCash: 50000 });
      expect(seed1.status).toBe(200);

      const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
      });
      expect(fr.status).toBe(200);
      expect(fr.body?.request?.id).toBeTruthy();
      const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).send({ requestId: fr.body.request.id, action: 'ACCEPT', username: u2Name });
      expect(acc.status).toBe(200);

      // Confirm 1 base debt (200 USD) so we verify contact netBalanceUSD stays exact
      const confId = `tx_exp7_conf_${ts}`;
      const crConf = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tok1}`).send({
        senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
        transaction: {
          id: confId, contactName: u2Name, targetUsername: u2Name, senderUsername: u1Name,
          signedAmount: -200, originalAmount: 200, originalCurrency: 'USD',
          category: 'Loan & Repayment', date: new Date(baseNow).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL',
        },
      });
      expect(crConf.status).toBe(200);
      const cfConf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tok2}`).send({
        responderUsername: u2Name, senderUsername: u1Name, actionType: 'CONFIRM', transactionId: confId, amount: 200, currency: 'USD',
      });
      expect(cfConf.status).toBe(200);

      // Fill all 8 peer pending slots (5 on day 1, +25h, 3 on day 2 so daily 7/24h cap stays clear)
      const slotIds: string[] = [];
      for (let i = 1; i <= 5; i++) {
        baseNow += 100;
        const pid = `tx_exp7_slot_${i}_${ts}`;
        slotIds.push(pid);
        const pRes = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
            transaction: {
              id: pid, contactName: u2Name, targetUsername: u2Name, senderUsername: u1Name,
              signedAmount: -10 * i, originalAmount: 10 * i, originalCurrency: 'USD',
              category: 'Loan & Repayment', date: new Date(baseNow).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL',
            },
          });
        expect(pRes.status).toBe(200);
      }

      baseNow += 25 * 60 * 60 * 1000;
      for (let i = 6; i <= 8; i++) {
        baseNow += 100;
        const pid = `tx_exp7_slot_${i}_${ts}`;
        slotIds.push(pid);
        const pRes = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
            transaction: {
              id: pid, contactName: u2Name, targetUsername: u2Name, senderUsername: u1Name,
              signedAmount: -10 * i, originalAmount: 10 * i, originalCurrency: 'USD',
              category: 'Loan & Repayment', date: new Date(baseNow).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL',
            },
          });
        expect(pRes.status).toBe(200);
      }

      // 9th pending request hits 8-pending-per-peer limit (429)
      const blocked9 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
          transaction: {
            id: `tx_exp7_slot9_blocked_${ts}`, contactName: u2Name, targetUsername: u2Name, senderUsername: u1Name,
            signedAmount: -10, originalAmount: 10, originalCurrency: 'USD',
            category: 'Loan & Repayment', date: new Date(baseNow).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL',
          },
        });
      expect(blocked9.status).toBe(429);
      expect(blocked9.body.pendingLimitReached).toBe(true);
      expect(blocked9.body.error).toBe(getPendingPeerLimitReachedMessage(true));
      expect(blocked9.body.error).not.toContain('٢٤');
      expect(blocked9.body.error).not.toContain('8');

      // Advance > 7 days -> all 8 expire silently!
      baseNow += PENDING_TX_REQUEST_EXPIRATION_MS + 60 * 1000;

      // Stale backup-merge attempt CANNOT resurrect any expired pending slot
      const staleMerge = await request(app).post('/api/sync/backup-merge').set('Authorization', `Bearer ${tok1}`).send({
        userId: user1.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: slotIds[0],
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date(baseNow - PENDING_TX_REQUEST_EXPIRATION_MS - 60000).toISOString(),
            serverQuotaAt: new Date(baseNow - PENDING_TX_REQUEST_EXPIRATION_MS - 60000).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        ],
      });
      expect(staleMerge.status).toBe(200);

      // Freed slot allows a new request to succeed (200)
      const unlocked = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          senderUserId: user1.id, senderUsername: u1Name, senderName: user1.name, targetUsername: u2Name,
          transaction: {
            id: `tx_exp7_slot_reopened_${ts}`, contactName: u2Name, targetUsername: u2Name, senderUsername: u1Name,
            signedAmount: -25, originalAmount: 25, originalCurrency: 'USD',
            category: 'Loan & Repayment', date: new Date(baseNow).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL',
          },
        });
      expect(unlocked.status).toBe(200);

      // Verify expired slots stay gone and contact netBalanceUSD matches confirmed debt (200 USD) exactly
      const u1Rest = await request(app).get(`/api/sync/restore?userId=${encodeURIComponent(user1.id)}&mode=ONLINE`).set('Authorization', `Bearer ${tok1}`);
      expect(u1Rest.status).toBe(200);
      const u1Txs: any[] = u1Rest.body.transactions || [];
      for (const oldPid of slotIds) {
        expect(u1Txs.some((t) => t.id === oldPid || t.originalTxId === oldPid)).toBe(false);
      }
      const contactU2 = { id: `c-online-${u2Name}`, name: `@${u2Name}`, username: u2Name, isFriend: true, isOnlineVerified: true } as any;
      const metrics = calculateContactDebtMetrics(contactU2, u1Txs, u1Name, user1.id);
      expect(metrics.netBalanceUSD).toBe(-200);
    });
  });
});
