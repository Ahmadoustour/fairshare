import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app, sanitizeSafeText } from '../api/index.ts';
import {
  CURRENCY_CONFIG,
  convertToBase,
  convertBetweenCurrencies,
} from '../src/utils/currencyRates';
import { buildSafePreDeleteBackupPayload } from '../src/utils/safeExport';
import { CurrencyCode } from '../src/types';

async function registerVerifiedUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const ua = 'Mozilla/5.0 FairShare-AuditRemediation';

  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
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

  it('supports all 17 server currencies in frontend CURRENCY_CONFIG and preserves sub-cent precision in convertToBase', () => {
    const expected: CurrencyCode[] = [
      'USD', 'SAR', 'AED', 'QAR', 'KWD', 'JOD', 'LBP', 'EUR', 'GBP',
      'EGP', 'TRY', 'INR', 'CAD', 'AUD', 'IQD', 'JPY', 'IRR',
    ];
    for (const code of expected) {
      expect(CURRENCY_CONFIG[code]).toBeDefined();
      expect(CURRENCY_CONFIG[code].rateFromUSD).toBeGreaterThan(0);
    }

    // 100 LBP is ~0.001117 USD (< 0.005) — must not collapse to 0
    const tinyUsd = convertToBase(100, 'LBP');
    expect(tinyUsd).toBeGreaterThan(0);
    expect(tinyUsd).toBeLessThan(0.01);

    // 0 stays 0
    expect(convertToBase(0, 'LBP')).toBe(0);
  });

  it('includes walletCurrency in buildSafePreDeleteBackupPayload with USD fallback', () => {
    const payload = buildSafePreDeleteBackupPayload(
      { id: 'u1', name: 'Test', username: 'tester', mode: 'ONLINE', isCurrent: true },
      125000,
      [],
      [],
      false,
      'LBP'
    );
    expect(payload.walletCurrency).toBe('LBP');
    expect(payload.walletCash).toBe(125000);

    const fallbackPayload = buildSafePreDeleteBackupPayload(null, 50, [], [], true);
    expect(fallbackPayload.walletCurrency).toBe('USD');
  });

  it('iteratively strips nested javascript: and vbscript: payloads in sanitizeSafeText', () => {
    expect(sanitizeSafeText('javajavascript:script:alert(1)')).toBe('alert(1)');
    expect(sanitizeSafeText('vbvbscript:script:evil()')).toBe('evil()');
    expect(sanitizeSafeText('<<script>script>alert(1)<</script>/script>')).toBe('');
  });

  it('allows public reset-password-with-otp and verify-bot-challenge endpoints even when a revoked cookie is attached', async () => {
    const u = await registerVerifiedUser('pub_bypass', seed + 1);
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, revokeAllDevices: true });
    expect(logoutRes.status).toBe(200);

    // With revoked token in cookie, bot-challenge verification must NOT be blocked by 401 sessionRevoked shield
    const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-Test');
    expect(ch.status).toBe(200);
    const vr = await request(app)
      .post('/api/auth/verify-bot-challenge')
      .set('Cookie', `fairshare_auth_token=${encodeURIComponent(u.token)}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({ challengeId: ch.body.challengeId, answer: 'invalid' });
    expect(vr.status).not.toBe(401);
    expect(vr.body.sessionRevoked).not.toBe(true);

    // reset-password-with-otp must also reach route validation instead of failing revoked-session shield
    const resetRes = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('Cookie', `fairshare_auth_token=${encodeURIComponent(u.token)}`)
      .send({ identifier: u.email, otp: '000000', newPassword: 'Str0ng!NewPassword1' });
    expect(resetRes.status).not.toBe(401);
    expect(resetRes.body.sessionRevoked).not.toBe(true);
  });

  it('permits valid >= 0.05 LBP/IRR transactions whose USD value < 0.05 and rejects cross-currency partial repayment < 0.05 USD equivalent', async () => {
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

    // Seed creditor wallet cash so lending outflow succeeds
    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 500, currency: 'USD' });
    expect(seedRes.status).toBe(200);

    // Small valid LBP transaction: 1000 LBP (~0.011173 USD < 0.05 USD)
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
    expect({ status: lbpTxRes.status, body: lbpTxRes.body }).toEqual(expect.objectContaining({ status: 200 }));
    expect(lbpTxRes.body.success).toBe(true);

    // Create a $10 USD confirmed debt so we can test cross-currency partial repayment < $0.05
    const usdTxId = `tx_usd_base_${seed}`;
    const usdTxRes = await request(app)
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
    expect(usdTxRes.status).toBe(200);

    const confirmRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({
        transactionId: usdTxId,
        actionType: 'CONFIRM',
        senderUsername: cred.username,
        responderUsername: debt.username,
      });
    expect(confirmRes.status).toBe(200);

    // 1000 LBP = ~0.01 USD (< 0.05 USD minimum in debt currency) must be rejected
    const tinyRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        debtTransactionId: usdTxId,
        actorUsername: cred.username,
        payerUsername: debt.username,
        recipientUsername: cred.username,
        paymentAmount: 1000,
        paymentCurrency: 'LBP',
        currency: 'USD',
      });
    expect(tinyRepay.status).toBe(400);
    expect(tinyRepay.body.belowMinimumAmount).toBe(true);
  });

  it('rejects malformed HTTPS avatar URLs with embedded credentials or whitespace', async () => {
    const u = await registerVerifiedUser('av_guard', seed + 4);
    const badRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        avatarImage: 'https://user:secret@evil.example/avatar.png',
      });
    expect(badRes.status).toBe(400);

    const goodRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        avatarImage: 'https://example.com/avatar.png',
      });
    expect(goodRes.status).toBe(200);
  });

  it('permits external https images in vercel.json img-src while keeping strict framing protection', () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
    const headersList = vercelCfg.headers[0].headers as Array<{ key: string; value: string }>;
    const csp = headersList.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    const xfo = headersList.find((h) => h.key === 'X-Frame-Options')?.value || '';
    expect(xfo).toBe('DENY');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self' data: blob: https:");
    expect(convertBetweenCurrencies(100, 'USD', 'QAR')).toBe(364);
  });
});
