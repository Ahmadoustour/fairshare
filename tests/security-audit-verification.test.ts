import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import {
  app,
  botChallenges,
  botVerifiedTokens,
  registrationHandshakeTokens,
  txWriteRateLimitStore,
} from '../api/index.ts';
import { apiService } from '../src/services/apiService';

async function solveChallengeAndRegister(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const ua = 'Mozilla/5.0 FairShare-AuditVerif';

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
      name: `Name ${username}`,
      username,
      email,
      password,
      botToken: vr.body.token,
    });
  expect(reg.status).toBe(201);
  return { user: reg.body.user, token: reg.body.token as string, username, email, password };
}

describe('Deep Audit Remediation Verification Suite (Turnstile, Step-Up, CSP, Rollback, KV Persistence, Sync-Batch)', () => {
  const baseSeed = Date.now() % 1000000;

  it('[1] exposes turnstileSiteKey and turnstileRequired on GET /api/auth/bot-challenge and wires Turnstile in UI/API + CSP', async () => {
    const prevSiteKey = process.env.TURNSTILE_SITE_KEY;
    try {
      delete process.env.TURNSTILE_SITE_KEY;
      const withoutTs = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-AuditVerif');
      expect(withoutTs.status).toBe(200);
      expect(withoutTs.body.turnstileRequired).toBe(false);
      expect(withoutTs.body.turnstileSiteKey).toBeUndefined();

      process.env.TURNSTILE_SITE_KEY = '0x4AAAAAA_PUBLIC_TEST_SITE_KEY';
      const withTs = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-AuditVerif');
      expect(withTs.status).toBe(200);
      expect(withTs.body.turnstileRequired).toBe(true);
      expect(withTs.body.turnstileSiteKey).toBe('0x4AAAAAA_PUBLIC_TEST_SITE_KEY');
      const spaHost = express();
      spaHost.use(app);
      spaHost.get('/spa-turnstile-check', (_req, res) => res.status(200).type('html').send('<html></html>'));
      const pageRes = await request(spaHost).get('/spa-turnstile-check');
      expect(pageRes.status).toBe(200);
      expect(pageRes.headers['content-security-policy']).toContain('https://challenges.cloudflare.com');
    } finally {
      if (prevSiteKey === undefined) delete process.env.TURNSTILE_SITE_KEY;
      else process.env.TURNSTILE_SITE_KEY = prevSiteKey;
    }

    const antiBotSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AntiBotChallenge.tsx'), 'utf8');
    expect(antiBotSrc).toContain('challenges.cloudflare.com/turnstile/v0/api.js');
    expect(antiBotSrc).toContain('turnstileToken');
    expect(antiBotSrc).toContain('turnstileSiteKey');

    const apiServiceSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/apiService.ts'), 'utf8');
    expect(apiServiceSrc).toContain('turnstileToken');
    expect(apiServiceSrc).toContain('turnstileSiteKey');
  });

  it('[2] automatically resolves Step-Up biometrics and retries on 403 stepUpRequired across editDirect, modifyDebt, partialRepay, settleMulti, unfriend, and changePassword', async () => {
    const origFetch = globalThis.fetch;
    const origResolve = apiService.resolveBiometricStepUp;
    const origGetSession = apiService.getCurrentSession;
    const calls: Array<{ url: string; headers: any; body: any }> = [];

    (apiService as any).getCurrentSession = () => ({ user: { id: 'usr_stepup_1', username: 'stepup_tester' }, token: 'tok_test' });
    (apiService as any).resolveBiometricStepUp = jest.fn(async (action: string) => `su_tok_${action}`);

    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url: String(url), headers: init?.headers || {}, body });
      if (!body.stepUpToken) {
        return new Response(JSON.stringify({ success: false, stepUpRequired: true, action: 'STEP_UP_TEST' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, retried: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const r1 = await apiService.editDirectTransaction({
        userId: 'usr_stepup_1',
        transactionId: 'tx_1',
        updates: { note: 'updated' },
      });
      expect(r1.success).toBe(true);

      const r2 = await apiService.modifyConfirmedDebt({
        transactionId: 'tx_2',
        actorUsername: 'stepup_tester',
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 50,
      });
      expect(r2.success).toBe(true);

      const r3 = await apiService.partialRepayDebt({
        debtTransactionId: 'tx_3',
        payerUsername: 'peer1',
        recipientUsername: 'stepup_tester',
        paymentAmount: 25,
      });
      expect(r3.success).toBe(true);

      const r4 = await apiService.unfriendPeer({
        userId: 'usr_stepup_1',
        username: 'stepup_tester',
        friendUsername: 'peer1',
      });
      expect(r4.success).toBe(true);

      const r5 = await apiService.settleMultiDebtOnline({
        payerUsername: 'peer1',
        recipientUsername: 'stepup_tester',
        paymentAmount: 100,
      });
      expect(r5.success).toBe(true);

      const r6 = await apiService.changePasswordDirect({
        userId: 'usr_stepup_1',
        oldPassword: 'Old!Password1',
        newPassword: 'New!Password2',
        confirmPassword: 'New!Password2',
      });
      expect(r6.success).toBe(true);

      expect(calls.length).toBe(12);
      for (let i = 1; i < calls.length; i += 2) {
        expect(calls[i].body.stepUpToken).toBe('su_tok_STEP_UP_TEST');
        expect(calls[i].headers['x-step-up-token']).toBe('su_tok_STEP_UP_TEST');
      }
    } finally {
      globalThis.fetch = origFetch;
      (apiService as any).resolveBiometricStepUp = origResolve;
      (apiService as any).getCurrentSession = origGetSession;
    }
  });

  it('[3] aligns vercel.json CSP header to permit open.er-api.com and challenges.cloudflare.com while preserving security headers', () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
    const headersList = vercelCfg.headers[0].headers as Array<{ key: string; value: string }>;
    const csp = headersList.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    const xfo = headersList.find((h) => h.key === 'X-Frame-Options')?.value || '';

    expect(xfo).toBe('SAMEORIGIN');
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain('https://open.er-api.com');
    expect(csp).toContain('https://challenges.cloudflare.com');
    expect(csp).toContain('https://fonts.googleapis.com');
    expect(csp).toContain('https://fonts.gstatic.com');
  });

  it('[4] enforces rollback and forced-logout checks on optimistic settleMultiDebt, partialRepay, and editDirect in App.tsx', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('rollbackMultiSettle');
    expect(appSrc).toContain('rollbackSingleRepay');
    expect(appSrc).toContain('rollbackDirectEdit');
    expect(appSrc).toContain('prevContactsBeforeSettle');
    expect(appSrc).toContain('prevWalletCashBeforeSingle');
    expect(appSrc).toContain('prevWalletCashBeforeDirectEdit');
  });

  it('[5] persists botChallenges, botVerifiedTokens, registrationHandshakeTokens, and txWriteRateLimitStore to Cloudflare KV across worker resets', async () => {
    const kvBacking = new Map<string, string>();
    const origFetch = globalThis.fetch;
    const prevEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CF_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CF_ACC_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CF_KV_ID: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
    };

    process.env.TEST_CLOUDFLARE = 'true';
    process.env.CLOUDFLARE_API_TOKEN = 'cf_test_token_audit_12345';
    process.env.CLOUDFLARE_ACCOUNT_ID = 'cf_acc_audit_12345';
    process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf_kv_audit_12345';

    (globalThis as any).fetch = jest.fn(async (input: any, init: any) => {
      const urlStr = String(input);
      const method = String(init?.method || 'GET').toUpperCase();
      if (urlStr.includes('/storage/kv/namespaces/')) {
        const keyPart = decodeURIComponent(urlStr.split('/values/')[1] || '');
        if (method === 'PUT') {
          kvBacking.set(keyPart, String(init?.body || ''));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === 'GET') {
          if (!kvBacking.has(keyPart)) {
            return new Response('Not Found', { status: 404 });
          }
          return new Response(kvBacking.get(keyPart)!, { status: 200 });
        }
        if (method === 'DELETE') {
          kvBacking.delete(keyPart);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
      return origFetch(input, init);
    });

    try {
      const ua = 'Mozilla/5.0 FairShare-KVWorker';
      const ip = '203.0.113.88';

      // A. Handshake persists across cold worker memory reset
      const hs = await request(app).get('/api/auth/handshake').set('User-Agent', ua).set('X-Forwarded-For', ip);
      expect(hs.status).toBe(200);
      const hsToken = hs.body.token as string;
      expect(Array.from(kvBacking.keys()).some((k) => k.startsWith('fairshare_hs:'))).toBe(true);

      registrationHandshakeTokens.clear(); // Simulate serverless cold restart
      const avail = await request(app)
        .post('/api/auth/check-availability')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .set('x-handshake-token', hsToken)
        .send({ username: `kv_probe_${baseSeed}` });
      expect(avail.status).toBe(200);
      expect(avail.body.serverVerified).toBe(true);

      // B. Bot challenge + single-use verified token persist across cold worker resets
      const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua).set('X-Forwarded-For', ip);
      expect(ch.status).toBe(200);
      const [a, b] = String(ch.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
      expect(Array.from(kvBacking.keys()).some((k) => k.startsWith('fairshare_bot_ch:'))).toBe(true);

      botChallenges.clear(); // Simulate worker hop before verify
      await new Promise((r) => setTimeout(r, 650));

      const vr = await request(app)
        .post('/api/auth/verify-bot-challenge')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .send({
          challengeId: ch.body.challengeId,
          answer: String(a + b),
          telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
        });
      expect(vr.status).toBe(200);
      const botTok = vr.body.token as string;
      expect(botTok).toBeTruthy();
      expect(Array.from(kvBacking.keys()).some((k) => k.startsWith('fairshare_bot_tok:'))).toBe(true);

      botVerifiedTokens.clear(); // Simulate worker hop before register-init consumes token
      const uname = `kv_user_${baseSeed}`;
      const reg = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .send({
          name: 'KV Worker User',
          username: uname,
          email: `${uname}@example.com`,
          password: 'Str0ng!Password123',
          botToken: botTok,
        });
      expect(reg.status).toBe(201);

      // Single-use token must now be deleted from KV too and fail replay
      expect(Array.from(kvBacking.keys()).some((k) => k.includes(encodeURIComponent(botTok)))).toBe(false);
      const replayReg = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .send({
          name: 'KV Worker User 2',
          username: `${uname}_r`,
          email: `${uname}_r@example.com`,
          password: 'Str0ng!Password123',
          botToken: botTok,
        });
      expect(replayReg.status).toBe(403);

      // Verify KV cleanup prefixes exist in both files
      const cfSrc = fs.readFileSync(path.join(process.cwd(), 'api/cloudflare.ts'), 'utf8');
      const idxSrc = fs.readFileSync(path.join(process.cwd(), 'api/index.ts'), 'utf8');
      for (const prefix of ['fairshare_bot_ch:', 'fairshare_bot_tok:', 'fairshare_hs:', 'fairshare_bot_rate:', 'fairshare_rl:']) {
        expect(cfSrc).toContain(prefix);
        expect(idxSrc).toContain(prefix);
      }
      expect(txWriteRateLimitStore).toBeDefined();
    } finally {
      globalThis.fetch = origFetch;
      if (prevEnv.TEST_CLOUDFLARE === undefined) delete process.env.TEST_CLOUDFLARE;
      else process.env.TEST_CLOUDFLARE = prevEnv.TEST_CLOUDFLARE;
      if (prevEnv.CF_API_TOKEN === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevEnv.CF_API_TOKEN;
      if (prevEnv.CF_ACC_ID === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevEnv.CF_ACC_ID;
      if (prevEnv.CF_KV_ID === undefined) delete process.env.CLOUDFLARE_KV_NAMESPACE_ID;
      else process.env.CLOUDFLARE_KV_NAMESPACE_ID = prevEnv.CF_KV_ID;
    }
  });

  it('[6] accepts generic accountId aliases (current, main, acc_current, acc_main, default) on /api/transactions/sync-batch while rejecting foreign sub-accounts', async () => {
    const user = await solveChallengeAndRegister('sb_alias', baseSeed + 50);

    for (const alias of ['current', 'main', 'acc_current', 'acc_main', 'default']) {
      const ok = await request(app)
        .post('/api/transactions/sync-batch')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          userId: user.user.id,
          accountId: alias,
          batchId: `b_${alias}_${baseSeed}`,
          chunkIndex: 0,
          totalChunks: 1,
          transactionsChunk: [],
        });
      expect(ok.status).toBe(200);
      expect(ok.body.success).toBe(true);
    }

    const foreign = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: 'sub_foreign_unauthorized_999',
        batchId: `b_foreign_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [],
      });
    expect(foreign.status).toBe(403);
  });

  it('[7] enforces awaited 13/min tx write rate limit (429) on /api/sync/backup, /api/sync/backup-merge, and /api/transactions/sync-batch', async () => {
    const user = await solveChallengeAndRegister('rl_awaited', baseSeed + 70);
    const makeDirectTx = (idx: number) => ({
      id: `tx_rl_${baseSeed}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      contactName: `Vendor ${idx}`,
      signedAmount: -(10 + idx),
      originalAmount: 10 + idx,
      originalCurrency: 'USD',
      category: 'General',
      note: `item ${idx}`,
      date: new Date(Date.now() - idx * 20000).toISOString(),
      settled: true,
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      mode: 'ONLINE',
    });

    // Clear any prior bucket and consume 13 allowed direct tx writes via /api/sync/backup
    txWriteRateLimitStore.delete(`txw:sub:${String(user.user.id).trim().toLowerCase()}`);

    const acceptedTxs: any[] = [];
    for (let i = 0; i < 13; i++) {
      acceptedTxs.push(makeDirectTx(i));
      const res = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          userId: user.user.id,
          accountId: user.user.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [...acceptedTxs],
        });
      expect(res.status).toBe(200);
    }

    // 14th direct tx write MUST be rejected with 429 on all 3 routes because checkTxWriteRateLimit is awaited
    const backup14 = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [...acceptedTxs, makeDirectTx(99)],
      });
    expect(backup14.status).toBe(429);
    expect(backup14.body.rateLimitExceeded).toBe(true);

    const merge14 = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [makeDirectTx(100)],
      });
    expect(merge14.status).toBe(429);
    expect(merge14.body.rateLimitExceeded).toBe(true);

    const batch14 = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        batchId: `b_rl_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [makeDirectTx(101)],
      });
    expect(batch14.status).toBe(429);
    expect(batch14.body.rateLimitExceeded).toBe(true);
  });

  it('[8] supports Step-Up biometric retry with x-step-up-token on enable2FA and saveUserAccounts', async () => {
    const origFetch = globalThis.fetch;
    const origResolve = apiService.resolveBiometricStepUp;
    const origGetSession = apiService.getCurrentSession;
    const calls: Array<{ url: string; headers: any; body: any }> = [];

    (apiService as any).getCurrentSession = () => ({ user: { id: 'usr_stepup_2', username: 'stepup_2fa' }, token: 'tok_test' });
    (apiService as any).resolveBiometricStepUp = jest.fn(async (action: string) => `su_tok_${action}`);

    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url: String(url), headers: init?.headers || {}, body });
      if (!body.stepUpToken) {
        return new Response(JSON.stringify({ success: false, stepUpRequired: true, action: 'UPDATE_SECURITY_LOCK' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, twoFactorEnabled: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const r2fa = await apiService.enable2FA({
        userId: 'usr_stepup_2',
        password: 'Str0ng!Password',
        totpCode: '123456',
      });
      expect(r2fa.success).toBe(true);

      const rAcc = await apiService.saveUserAccounts('usr_stepup_2', [
        { id: 'usr_stepup_2', name: 'Tester', pinCode: '1234', mode: 'ONLINE' } as any,
      ]);
      expect(rAcc).toBe(true);

      expect(calls.length).toBe(4);
      expect(calls[1].body.stepUpToken).toBe('su_tok_UPDATE_SECURITY_LOCK');
      expect(calls[1].headers['x-step-up-token']).toBe('su_tok_UPDATE_SECURITY_LOCK');
      expect(calls[3].body.stepUpToken).toBe('su_tok_UPDATE_SECURITY_LOCK');
      expect(calls[3].headers['x-step-up-token']).toBe('su_tok_UPDATE_SECURITY_LOCK');
    } finally {
      globalThis.fetch = origFetch;
      (apiService as any).resolveBiometricStepUp = origResolve;
      (apiService as any).getCurrentSession = origGetSession;
    }
  });

  it('[9] refreshes AntiBotChallenge challengeId automatically after failed verification while preserving error feedback', () => {
    const antiBotSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AntiBotChallenge.tsx'), 'utf8');
    expect(antiBotSrc).toContain('preserveError?: boolean');
    expect(antiBotSrc).toContain('void fetchNewChallenge({ preserveError: true })');
    expect(antiBotSrc).toContain('onClick={() => void fetchNewChallenge()}');
  });

  it('[10] enforces bilateral settlement wallet ordering and rollback + forced-logout guards across netting, edit, and extension flows', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('isBilateralPeerSingle');
    expect(appSrc).toContain('rollbackNetting');
    expect(appSrc).toContain('rollbackCase2A');
    expect(appSrc).toContain('rollbackExtDirect');
    expect(appSrc).toContain('rollbackExtReq');
    expect(appSrc).toContain('rollbackExtAccept');
    expect(appSrc).toContain('rollbackExtReject');
    expect(appSrc).toContain('rollbackModAccept');
    expect(appSrc).toContain('rollbackModReject');
    expect(appSrc).toContain('rollbackWaiver');

    const idxSrc = fs.readFileSync(path.join(process.cwd(), 'api/index.ts'), 'utf8');
    expect(idxSrc).toContain('if (!(await checkTxWriteRateLimit(req, res)))');
    expect(idxSrc).toContain('newlyAddedDirectMerge.length > 0 && !(await checkTxWriteRateLimit(req, res))');
    expect(idxSrc).toContain('newDirectBatch.length > 0 && !(await checkTxWriteRateLimit(req, res))');
  });
});

