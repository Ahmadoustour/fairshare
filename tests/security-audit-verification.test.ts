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
import {
  BotChallengeControllerDeps,
  BotChallengeStatePatch,
  runBotChallengeFetch,
  runBotChallengeVerification,
} from '../src/utils/botChallengeController';
import {
  executeOptimisticMutationWithRollback,
  isBilateralPeerDebtTransaction,
} from '../src/utils/optimisticSync';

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
  const token = reg.body.token as string;
  const userId = reg.body.user?.id as string;

  const otpSend = await request(app)
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ email, userId });
  expect(otpSend.status).toBe(200);
  const otpFetch = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(email)}`);
  const otpCode = otpSend.body?.code || otpFetch.body?.otp;
  expect(otpCode).toBeTruthy();
  const otpConf = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId, otp: otpCode });
  expect(otpConf.status).toBe(200);

  return { user: reg.body.user, token, username, email, password };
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
      // Verify AntiBotChallenge controller surfaces turnstileSiteKey and apiService.verifyBotChallenge forwards turnstileToken
      let fetchedState: BotChallengeStatePatch = {};
      const deps: BotChallengeControllerDeps = {
        lang: 'en',
        requireServerToken: true,
        patchState: (p) => { fetchedState = { ...fetchedState, ...p }; },
        resetTurnstileWidget: () => {},
        setOpenedAt: () => {},
        getOpenedAt: () => Date.now() - 1000,
        setInteractionCount: () => {},
        getInteractionCount: () => 2,
        onVerified: () => {},
        getBotChallenge: async () => withTs.body,
        verifyBotChallenge: async () => ({ success: false }),
      };
      await runBotChallengeFetch(deps);
      expect(fetchedState.turnstileSiteKey).toBe('0x4AAAAAA_PUBLIC_TEST_SITE_KEY');
      expect(fetchedState.challengeId).toBe(withTs.body.challengeId);

      // Verify apiService.verifyBotChallenge sends turnstileToken in payload
      const origFetch = globalThis.fetch;
      let capturedVerifyPayload: any = null;
      (globalThis as any).fetch = jest.fn(async (_u: any, init: any) => {
        capturedVerifyPayload = init?.body ? JSON.parse(String(init.body)) : null;
        return new Response(JSON.stringify({ success: true, verified: true, token: 'tok_ts_ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      try {
        const verifyRes = await apiService.verifyBotChallenge(
          withTs.body.challengeId,
          10,
          { elapsedMs: 900, isTrusted: true, isHeadless: false },
          'cf_turnstile_sample_token'
        );
        expect(verifyRes.success).toBe(true);
        expect(capturedVerifyPayload?.turnstileToken).toBe('cf_turnstile_sample_token');
        expect(capturedVerifyPayload?.challengeId).toBe(withTs.body.challengeId);
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      if (prevSiteKey === undefined) delete process.env.TURNSTILE_SITE_KEY;
      else process.env.TURNSTILE_SITE_KEY = prevSiteKey;
    }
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

  it('[3] aligns vercel.json CSP header and live Express security headers to permit open.er-api.com and challenges.cloudflare.com', async () => {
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

    // Verify live Express runtime security headers on non-API SPA routes
    const spaHost = express();
    spaHost.use(app);
    spaHost.get('/spa-csp-verify', (_req, res) => res.status(200).type('html').send('<html></html>'));
    const res = await request(spaHost).get('/spa-csp-verify');
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('https://challenges.cloudflare.com');
    expect(res.headers['content-security-policy']).toContain('https://fonts.googleapis.com');
    expect(res.headers['content-security-policy']).toContain('https://fonts.gstatic.com');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'self'");
  });

  it('[4] enforces rollback and forced-logout behavior across optimistic settleMultiDebt, partialRepay, and editDirect failures', async () => {
    // 1. Real server endpoints reject invalid/unauthenticated payloads without mutating ledger
    const unauthMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .send({ payerUsername: 'ghost_p', recipientUsername: 'ghost_r', paymentAmount: 10 });
    expect(unauthMulti.status).toBe(401);

    const unauthPartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .send({ debtTransactionId: 'tx_none', payerUsername: 'ghost_p', recipientUsername: 'ghost_r', paymentAmount: 10 });
    expect(unauthPartial.status).toBe(401);

    const unauthEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .send({ userId: 'ghost_u', transactionId: 'tx_none', updates: { originalAmount: 50 } });
    expect(unauthEdit.status).toBe(401);

    // 2. Shared client optimistic handler executes rollback on server error / networkError and force-logout on revocation
    for (const flowLabel of ['settleMultiDebt', 'partialRepay', 'editDirect'] as const) {
      let state = { contacts: ['c1'], txs: ['t1_optimistic'], walletCash: 750 };
      const preSnap = { contacts: ['c1'], txs: ['t1_orig'], walletCash: 900 };
      let rolledBackErr: string | undefined;
      let forcedLogoutErr: string | undefined;

      // Rejection / error -> full rollback
      const errOut = await executeOptimisticMutationWithRollback({
        mutate: async () => ({ success: false, networkError: true, error: `${flowLabel} failed` }),
        onForceLogout: (err) => { forcedLogoutErr = err; },
        onRollback: (err) => {
          rolledBackErr = err;
          state = { ...preSnap };
        },
        onCommit: () => { throw new Error('Must not commit failed optimistic mutation'); },
      });
      expect(errOut.kind).toBe('ROLLBACK');
      expect(rolledBackErr).toBe(`${flowLabel} failed`);
      expect(state).toEqual(preSnap);
      expect(forcedLogoutErr).toBeUndefined();

      // Session revocation -> forced logout, no commit/rollback loop
      const revOut = await executeOptimisticMutationWithRollback({
        mutate: async () => ({ success: false, sessionRevoked: true, error: `${flowLabel} revoked` }),
        onForceLogout: (err) => { forcedLogoutErr = err; },
        onRollback: () => { throw new Error('Must not rollback instead of forced logout'); },
        onCommit: () => { throw new Error('Must not commit on sessionRevoked'); },
      });
      expect(revOut.kind).toBe('FORCE_LOGOUT');
      expect(forcedLogoutErr).toBe(`${flowLabel} revoked`);
    }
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

      // C. txWriteRateLimitStore persists to fairshare_rl: in Cloudflare KV and survives cold memory clear
      txWriteRateLimitStore.clear();
      const kvUserKey = `txw:sub:${String(reg.body.user.id).trim().toLowerCase()}`;
      for (let idx = 0; idx < 13; idx++) {
        const wRes = await request(app)
          .post('/api/transactions/sync-batch')
          .set('Authorization', `Bearer ${reg.body.token}`)
          .set('User-Agent', ua)
          .set('X-Forwarded-For', ip)
          .send({
            userId: reg.body.user.id,
            accountId: reg.body.user.id,
            batchId: `kv_rl_${baseSeed}_${idx}`,
            chunkIndex: 0,
            totalChunks: 1,
            transactionsChunk: [{
              id: `tx_kv_rl_${baseSeed}_${idx}`,
              contactName: `Vendor ${idx}`,
              signedAmount: -5,
              originalAmount: 5,
              originalCurrency: 'USD',
              category: 'General',
              date: new Date().toISOString(),
              settled: true,
              flowType: 'EXPENSE',
              isDirectCashflow: true,
              mode: 'ONLINE',
            }],
          });
        expect(wRes.status).toBe(200);
      }
      expect(Array.from(kvBacking.keys()).some((k) => k.startsWith('fairshare_rl:'))).toBe(true);
      txWriteRateLimitStore.delete(kvUserKey); // Simulate cold worker memory reset before 14th write
      const blockedAfterRestart = await request(app)
        .post('/api/transactions/sync-batch')
        .set('Authorization', `Bearer ${reg.body.token}`)
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .send({
          userId: reg.body.user.id,
          accountId: reg.body.user.id,
          batchId: `kv_rl_${baseSeed}_14`,
          chunkIndex: 0,
          totalChunks: 1,
          transactionsChunk: [{
            id: `tx_kv_rl_${baseSeed}_14`,
            contactName: 'Vendor 14',
            signedAmount: -5,
            originalAmount: 5,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            settled: true,
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            mode: 'ONLINE',
          }],
        });
      expect(blockedAfterRestart.status).toBe(429);
      expect(blockedAfterRestart.body.rateLimitExceeded).toBe(true);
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

  it('[9] refreshes AntiBotChallenge challengeId automatically after failed verification while preserving error feedback', async () => {
    let fetchCount = 0;
    let clockMs = 10_000;
    let openedAt = 0;
    let interactions = 2;
    let resetCalls = 0;
    const verifiedCalls: Array<{ ok: boolean; token?: string }> = [];
    const uiState: BotChallengeStatePatch = {
      challengeId: 'ch_initial_1',
      question: '2 + 3',
      userAnswer: '99',
      turnstileToken: 'ts_old',
      errorMsg: null,
      isVerified: false,
      isBotDetected: false,
      loading: false,
    };

    const deps: BotChallengeControllerDeps = {
      lang: 'en',
      requireServerToken: true,
      now: () => clockMs,
      isNavigatorOffline: () => false,
      isWebDriverHeadless: () => false,
      patchState: (patch) => Object.assign(uiState, patch),
      resetTurnstileWidget: () => {
        resetCalls += 1;
        uiState.turnstileToken = '';
      },
      setOpenedAt: (ts) => { openedAt = ts; },
      getOpenedAt: () => openedAt,
      setInteractionCount: (c) => { interactions = c; },
      getInteractionCount: () => interactions,
      onVerified: (ok, token) => verifiedCalls.push({ ok, token }),
      getBotChallenge: async () => {
        fetchCount += 1;
        return {
          challengeId: `ch_refreshed_${fetchCount}`,
          questionEn: `What is ${fetchCount} + 5?`,
        };
      },
      verifyBotChallenge: async () => ({
        success: false,
        error: 'Incorrect math challenge answer',
      }),
    };

    openedAt = clockMs - 1200;
    const verifiedOk = await runBotChallengeVerification(deps, {
      userAnswer: uiState.userAnswer!,
      challengeId: uiState.challengeId!,
      localAnswer: null,
      turnstileSiteKey: '',
      turnstileToken: uiState.turnstileToken!,
      isEventTrusted: true,
    });

    expect(verifiedOk).toBe(false);
    expect(verifiedCalls).toEqual([{ ok: false, token: undefined }]);
    expect(fetchCount).toBe(1);
    expect(resetCalls).toBe(1);
    // New challengeId fetched, input & turnstile reset, while error feedback is preserved
    expect(uiState.challengeId).toBe('ch_refreshed_1');
    expect(uiState.userAnswer).toBe('');
    expect(uiState.turnstileToken).toBe('');
    expect(uiState.errorMsg).toBeTruthy();

    // Manual refresh (default preserveError=false) clears previous errorMsg
    await runBotChallengeFetch(deps);
    expect(fetchCount).toBe(2);
    expect(uiState.challengeId).toBe('ch_refreshed_2');
    expect(uiState.errorMsg).toBeNull();
    expect(uiState.isBotDetected).toBe(false);
  });

  it('[10] enforces bilateral settlement wallet ordering and rollback + forced-logout guards across netting, edit, and extension flows', async () => {
    // 1. Client bilateral detector & rollback/forced-logout guard across netting, Case 2A modification, mod accept/reject, extension, and waiver
    expect(isBilateralPeerDebtTransaction({
      id: 'tx_peer_1',
      contactName: '@alice',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'Loan',
      date: new Date().toISOString(),
      targetUsername: 'alice',
    })).toBe(true);
    expect(isBilateralPeerDebtTransaction({
      id: 'tx_direct_1',
      contactId: 'c-online-local-1',
      contactName: 'Local Vendor',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'General',
      date: new Date().toISOString(),
      isDirectDebt: true,
    })).toBe(false);

    // Case 2A requires immediate application: if server responds requiresApproval=true, client must roll back optimistic state
    let modRolledBack = false;
    const case2aOut = await executeOptimisticMutationWithRollback({
      mutate: async () => ({ success: true, requiresApproval: true, appliedImmediately: false }),
      requireAppliedImmediately: true,
      onForceLogout: () => { throw new Error('Unexpected force logout'); },
      onRollback: () => { modRolledBack = true; },
      onCommit: () => { throw new Error('Case 2A must roll back when approval is required'); },
    });
    expect(case2aOut.kind).toBe('ROLLBACK');
    expect(modRolledBack).toBe(true);

    // Netting, Extension, Modification & Waiver all roll back on rejection and force-logout on accountDeleted/sessionRevoked
    for (const op of ['netting', 'modAccept', 'modReject', 'extDirect', 'extReq', 'extAccept', 'extReject', 'waiver']) {
      let rb = false;
      let fl = false;
      const r1 = await executeOptimisticMutationWithRollback({
        mutate: async () => ({ success: false, error: `${op} rejected` }),
        onForceLogout: () => { fl = true; },
        onRollback: () => { rb = true; },
        onCommit: () => { throw new Error(`${op} committed unexpectedly`); },
      });
      expect(r1.kind).toBe('ROLLBACK');
      expect(rb).toBe(true);
      expect(fl).toBe(false);

      rb = false;
      const r2 = await executeOptimisticMutationWithRollback({
        mutate: async () => ({ success: false, accountDeleted: true, error: `${op} deleted` }),
        onForceLogout: () => { fl = true; },
        onRollback: () => { rb = true; },
        onCommit: () => { throw new Error(`${op} committed unexpectedly`); },
      });
      expect(r2.kind).toBe('FORCE_LOGOUT');
      expect(fl).toBe(true);
      expect(rb).toBe(false);
    }

    // 2. Server bilateral settlement ordering: debtor balance check & debit strictly precede creditor wallet credit
    const creditor = await solveChallengeAndRegister('bil_cred', baseSeed + 90);
    const debtor = await solveChallengeAndRegister('bil_deb', baseSeed + 91);
    const outsider = await solveChallengeAndRegister('bil_out', baseSeed + 92);

    // Make creditor and debtor friends
    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ senderUserId: creditor.user.id, senderUsername: creditor.username, targetUsername: debtor.username });
    expect(fr.status).toBe(200);
    const acceptFr = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ userId: debtor.user.id, username: debtor.username, requestId: fr.body.request?.id, senderUsername: creditor.username, action: 'ACCEPT' });
    expect(acceptFr.status).toBe(200);

    // Seed creditor=200 USD, debtor=10 USD (insufficient to repay 80 USD debt)
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${creditor.token}`).send({ userId: creditor.user.id, walletCash: 200, currency: 'USD' });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtor.token}`).send({ userId: debtor.user.id, walletCash: 10, currency: 'USD' });

    const debtId = `tx_bil_${baseSeed}`;
    const crDebt = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: debtId,
          contactName: debtor.username,
          flowType: 'YOU_PAID_THEM',
          signedAmount: -80,
          originalAmount: 80,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(crDebt.status).toBe(200);

    const confDebt = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        responderUserId: debtor.user.id,
        responderUsername: debtor.username,
        senderUsername: creditor.username,
        transactionId: debtId,
        actionType: 'CONFIRM',
      });
    expect(confDebt.status).toBe(200);
    // Creditor had 200 -> lent 80 -> 120; Debtor had 10 -> borrowed 80 -> 90; now drain debtor to 10 USD so 80 repayment fails
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtor.token}`).send({ userId: debtor.user.id, walletCash: 10, currency: 'USD' });

    // Debtor cannot settle directly without creditor approval (403)
    const debtorDirectRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: debtId,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 80,
        currency: 'USD',
      });
    expect(debtorDirectRepay.status).toBe(403);
    expect(debtorDirectRepay.body.debtorDirectSettleForbidden).toBe(true);

    // Creditor records partial repayment while debtor has only 10 USD -> fails BEFORE crediting creditor
    const failRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtId,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 80,
        currency: 'USD',
      });
    expect(failRepay.status).toBe(400);
    expect(failRepay.body.insufficientWalletCash).toBe(true);

    // Verify creditor wallet was NOT credited (stays 120) and debtor stayed 10
    const credRestAfterFail = await request(app).get('/api/sync/restore').set('Authorization', `Bearer ${creditor.token}`).query({ userId: creditor.user.id, mode: 'ONLINE' });
    const debRestAfterFail = await request(app).get('/api/sync/restore').set('Authorization', `Bearer ${debtor.token}`).query({ userId: debtor.user.id, mode: 'ONLINE' });
    expect(credRestAfterFail.body.walletCash).toBe(120);
    expect(debRestAfterFail.body.walletCash).toBe(10);

    // Outsider cannot invoke netting or extension on peer debt
    const unauthNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ userA: creditor.username, userB: debtor.username, mode: 'ONLINE', debtTransactionIds: [debtId] });
    expect(unauthNet.status).toBe(403);

    const unauthExt = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({ transactionId: debtId, requestedBy: outsider.username, actionType: 'DIRECT_EXTEND', newDueDate: new Date(Date.now() + 86400000).toISOString() });
    expect(unauthExt.status).toBe(403);

    // Seed sufficient debtor funds (100 USD) and verify atomic debtor debit -> creditor credit on partial-repayment
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtor.token}`).send({ userId: debtor.user.id, walletCash: 100, currency: 'USD' });
    const okRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtId,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 80,
        currency: 'USD',
      });
    expect(okRepay.status).toBe(200);
    expect(okRepay.body.success).toBe(true);

    const credRestAfterOk = await request(app).get('/api/sync/restore').set('Authorization', `Bearer ${creditor.token}`).query({ userId: creditor.user.id, mode: 'ONLINE' });
    const debRestAfterOk = await request(app).get('/api/sync/restore').set('Authorization', `Bearer ${debtor.token}`).query({ userId: debtor.user.id, mode: 'ONLINE' });
    expect(credRestAfterOk.body.walletCash).toBe(200);
    expect(debRestAfterOk.body.walletCash).toBe(20);
  });
});

