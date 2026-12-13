/**
 * Real Headless Chromium Playwright E2E Verification:
 *   "Deleting an account and immediately creating a new account with the EXACT SAME Gmail and username
 *    NEVER restores notifications from the deleted account (neither from server nor localStorage/stale browser caches)."
 *
 * Covers:
 *  - Scenario A (Same Browser Full UI Lifecycle):
 *      Register Acc1 via UI AuthScreen -> accumulate Peer friend request, transaction, reminder, password change,
 *      and deleted notification tombstone -> inspect UI NotificationCenterModal -> Settle & Delete Acc1 via UI
 *      AccountSecurityView deletion modal (password + email OTP) -> Immediately re-register Acc2 via UI AuthScreen
 *      with EXACT SAME Gmail & username -> Verify /api/notifications + UI NotificationCenterModal + 3x reload persistence
 *      contain ZERO notifications and ZERO deletedIds from Acc1.
 *  - Scenario B (Multi-Context Forced Logout + Dormant Stale-Device Cache Eviction):
 *      Device 1 & Device 2 both hold AccX (with cached notifications) -> Delete AccX on Device 2 -> Device 1 hits
 *      forced logout and purges AccX notifications -> Register/Login AccY (same Gmail & username) on dormant
 *      Device 3 that still holds obsolete AccX localStorage vault & notifications -> Verify AccX vault & notifications
 *      are evicted, AccY's new userId takes over cleanly, and 0 AccX notifications appear before or after reloads.
 *  - Scenario C (Same Gmail ONLY + Different Username in Chrome UI):
 *      Register Acc1(u1, sameGmail) -> accumulate notifications & server tombstone -> Delete via UI
 *      -> Re-register Acc2(u2_diff, sameGmail) via UI -> 0 old notifications, 0 deletedIds, 0 tombstone suppression.
 *  - Scenario D (Same Username ONLY + Different Gmail in Chrome UI):
 *      Register Acc1(sameUser, gmail1) -> accumulate notifications & server tombstone -> Delete via UI
 *      -> Re-register Acc2(sameUser, gmail2_diff) via UI -> 0 old notifications, 0 deletedIds, 0 tombstone suppression.
 *  - Scenario E (Change Email oldGmail -> newGmail BEFORE Deletion, then Re-register in Chrome UI):
 *      Register Acc1(uChg, oldGmail) -> verify -> accumulate pre-change notifications -> Change email in Chrome UI
 *      (oldGmail -> newGmail) verifying SECURITY_EMAIL_CHANGED alert -> accumulate post-change notifications & tombstone
 *      -> Delete via UI (OTP sent to newGmail) -> Re-register via UI with (newGmail + uChg) AND (oldGmail + uAlt)
 *      -> Verify 0 old notifications (pre/post-change or SECURITY_EMAIL_CHANGED) & 0 deletedIds in UI + server + reloads.
 *
 * Usage:
 *   node scripts/verify-account-delete-rereg-notifications-playwright-e2e.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import { greenText, boldGreenText, redText, boldRedText } from './test-colors.mjs';

const require = createRequire(import.meta.url);
function loadChromium() {
  const candidates = [
    'playwright',
    'playwright-core',
    '/usr/local/share/bun-global/node_modules/playwright',
    '/usr/local/share/bun-global/node_modules/playwright-core',
    '/root/.npm/_npx/e41f203b7505f1fb/node_modules/playwright',
  ];
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod?.chromium) return mod.chromium;
    } catch {}
  }
  throw new Error('Could not locate playwright or playwright-core module');
}
const chromium = loadChromium();

let BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const BOT_SECRET = process.env.LIVE_TEST_BOT_SECRET || 'pw_rereg_notif_secret';
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const TEST_PASSWORD = 'Pass123!@#';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const collectedErrors = [];

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [PW-REREG-NOTIF FAIL]: ${msg}`));
    throw new Error(`Playwright Rereg Notifications Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PW-REREG-NOTIF PASS]: ${msg}`));
}

const uidRun = `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 5)}`;

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3099;
      srv.close(() => resolve(port));
    });
  });
}

async function ensureTestEnabledServer() {
  if (process.env.E2E_FORCE_SPAWN_SERVER !== 'true') {
    try {
      const probe = await fetch(`${BASE_URL}/api/test/get-otp?email=probe@example.com`, {
        headers: {
          'x-live-test-secret': BOT_SECRET,
          'User-Agent': 'FairShare-Live-Bot/1.0',
        },
      });
      if (probe.status !== 403 && probe.status !== 404) {
        return { spawnedChild: null };
      }
    } catch {}
  }

  const port = await getFreePort();
  BASE_URL = `http://127.0.0.1:${port}`;
  console.log(boldGreenText(`🚀 Spawning isolated test server on ${BASE_URL} (NODE_ENV=test ENABLE_TEST_ENDPOINTS=true)...`));
  const tsxBin = fs.existsSync('./node_modules/.bin/tsx') ? './node_modules/.bin/tsx' : 'tsx';
  const child = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'test',
      ENABLE_TEST_ENDPOINTS: 'true',
      LIVE_TEST_BOT_SECRET: BOT_SECRET,
      DISABLE_HMR: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let bootLogs = '';
  child.stdout?.on('data', (d) => {
    bootLogs += d.toString();
  });
  child.stderr?.on('data', (d) => {
    bootLogs += d.toString();
  });

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Spawned server exited prematurely (${child.exitCode}): ${bootLogs}`);
    }
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.status === 200) {
        console.log(greenText(`✅ Isolated test server ready at ${BASE_URL}`));
        return { spawnedChild: child };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGKILL');
  throw new Error(`Timed out waiting for spawned test server at ${BASE_URL}: ${bootLogs}`);
}

async function apiReq(path, method = 'GET', body = null, opts = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'x-live-test-secret': BOT_SECRET,
    'User-Agent': opts.userAgent || 'FairShare-Live-Bot/1.0',
    ...(opts.bypassCooldown ? { 'x-bypass-cooldown': 'true' } : {}),
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.headers || {}),
  };
  const fetchOpts = { method, headers };
  if (body) fetchOpts.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${path}`, fetchOpts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, body: data };
}

async function getBotToken(userAgent = 'FairShare-Live-Bot/1.0') {
  const ch = await apiReq('/api/auth/bot-challenge', 'GET', null, { userAgent });
  assert(ch.status === 200 && Boolean(ch.body?.challengeId), `Fetched bot challenge (status=${ch.status})`);
  const ansRes = await apiReq(`/api/test/bot-challenge-answer?challengeId=${encodeURIComponent(ch.body.challengeId)}`, 'GET');
  const answer = ansRes.body?.answer;
  assert(answer !== undefined && answer !== null, `Resolved bot challenge answer`);
  await new Promise((r) => setTimeout(r, 660));
  const vr = await apiReq(
    '/api/auth/verify-bot-challenge',
    'POST',
    {
      challengeId: ch.body.challengeId,
      answer: String(answer),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    },
    { userAgent }
  );
  assert(vr.status === 200 && Boolean(vr.body?.token), `Verified bot challenge`);
  return vr.body.token;
}

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'pw_rereg_dev') {
  const botToken = await getBotToken();
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name, botToken });
  assert(reg.status === 200 || reg.status === 201, `Registered ${username}`);
  const user = reg.body?.user;
  const regToken = reg.body?.token;

  const otpRes = await apiReq(
    '/api/auth/send-verification-otp',
    'POST',
    { userId: user.id, email: user.email, username: user.username },
    { bypassCooldown: true, token: regToken }
  );
  const otp = otpRes.body?.code || (await getOtpFor(user.email, user.id));
  const confirm = await apiReq(
    '/api/auth/confirm-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, otp },
    { token: regToken }
  );
  assert(confirm.status === 200 && confirm.body?.success, `Verified email for ${username}`);

  const login = await apiReq(
    '/api/auth/login',
    'POST',
    { identifier: username, password, deviceId },
    { bypassCooldown: true, headers: { 'x-device-id': deviceId } }
  );
  assert(login.status === 200 && Boolean(login.body?.token), `Logged in ${username}`);
  return { user: login.body.user, token: login.body.token, deviceId };
}

async function solveAntiBotInUI(page, formContainer = null) {
  const scope = formContainer || page;
  const challengePromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/bot-challenge') && r.status() === 200,
    { timeout: 15000 }
  );
  await scope.getByText('أنا لست روبوتًا').first().click();
  const challengeResp = await challengePromise;
  const challengeJson = await challengeResp.json();
  assert(Boolean(challengeJson?.challengeId), `UI AntiBotChallenge fetched challengeId`);

  const ansRes = await apiReq(
    `/api/test/bot-challenge-answer?challengeId=${encodeURIComponent(challengeJson.challengeId)}`,
    'GET'
  );
  const answer = String(ansRes.body?.answer ?? '');
  assert(answer.length > 0, `UI AntiBotChallenge answer fetched`);

  // Respect human telemetry minimum elapsed delay (>= 650ms)
  await page.waitForTimeout(750);
  const ansInput = scope.getByPlaceholder('اكتب الناتج هنا...').first();
  await ansInput.fill(answer);
  const verifyPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/verify-bot-challenge') && r.status() === 200,
    { timeout: 15000 }
  );
  await scope.getByRole('button', { name: 'تأكيد', exact: true }).first().click();
  const verifyResp = await verifyPromise;
  const verifyJson = await verifyResp.json();
  assert(Boolean(verifyJson?.success && verifyJson?.token), `UI AntiBotChallenge passed`);
}

async function attachPageLogging(page, label, { allowExpected401 = false } = {}) {
  page.on('pageerror', (err) => {
    collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (allowExpected401 && txt.includes('401')) return;
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });
}

async function setupApiRoute(context) {
  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    if (urlStr.startsWith(BASE_URL)) {
      await route.continue({
        headers: {
          ...req.headers(),
          'x-live-test-secret': BOT_SECRET,
          'x-bypass-cooldown': 'true',
        },
      });
      return;
    }
    await route.continue();
  });
}

async function createCleanContext(browser, label, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'ar-SA',
    userAgent: DESKTOP_CHROME_UA,
  });
  await context.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    } catch {}
  });
  await setupApiRoute(context);
  const page = await context.newPage();
  await attachPageLogging(page, label, opts);
  return { context, page };
}

async function createAuthenticatedContext(browser, authSession, label, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'ar-SA',
    userAgent: DESKTOP_CHROME_UA,
  });

  const userObj = authSession.user;
  const userAcc = {
    id: userObj.id,
    name: userObj.name || userObj.username,
    username: userObj.username,
    email: userObj.email,
    phone: userObj.phone || '',
    avatarColor: userObj.avatarColor || 'from-emerald-500 to-teal-600',
    createdAt: userObj.createdAt || new Date().toISOString(),
    mode: 'ONLINE',
    isCurrent: true,
    emailVerified: Boolean(userObj.emailVerified),
  };

  if (authSession.token) {
    await context.addCookies([
      {
        name: 'fairshare_auth_token',
        value: authSession.token,
        url: BASE_URL,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }

  await context.addInitScript(
    ({ session, acc, devId, extraNotifs, extraAccounts }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      if (devId) localStorage.setItem('fs_device_id', devId);
      if (!sessionStorage.getItem('__pw_rereg_seeded')) {
        sessionStorage.setItem('__pw_rereg_seeded', '1');
        if (session) {
          localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        } else {
          localStorage.removeItem('fairshare_auth_session_v1');
        }
        const accountsList = Array.isArray(extraAccounts) ? extraAccounts : (acc ? [acc] : []);
        if (accountsList.length > 0) {
          localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(accountsList));
          if (acc?.id) localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        }
        if (extraNotifs && typeof extraNotifs === 'object') {
          for (const [k, v] of Object.entries(extraNotifs)) {
            localStorage.setItem(k, JSON.stringify(v));
          }
        }
        localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
      }
    },
    {
      session: authSession.noSession ? null : { user: userObj, token: authSession.token },
      acc: userAcc,
      devId: authSession.deviceId || 'pw_rereg_dev',
      extraNotifs: opts.extraNotifs || null,
      extraAccounts: opts.extraAccounts || null,
    }
  );

  await setupApiRoute(context);
  const page = await context.newPage();
  await attachPageLogging(page, label, opts);
  return { context, page };
}

async function openNotificationModalAndInspect(page) {
  const bellBtn = page.getByRole('button', { name: 'الإشعارات والتنبيهات' }).first();
  await bellBtn.waitFor({ state: 'visible', timeout: 15000 });
  await bellBtn.click();

  const modalHeading = page.getByRole('heading', { name: 'الإشعارات' }).first();
  await modalHeading.waitFor({ state: 'visible', timeout: 10000 });

  const modalRoot = page.locator('div.fixed.inset-0', { has: modalHeading }).last();
  const deleteButtons = modalRoot.locator('button[title="حذف هذا الإشعار"]');
  const count = await deleteButtons.count();
  const texts = [];
  for (let i = 0; i < count; i++) {
    const card = deleteButtons.nth(i).locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
    texts.push((await card.innerText()).trim());
  }
  // Close modal cleanly
  await modalRoot.locator('button', { has: page.locator('svg.lucide-x') }).first().click().catch(async () => {
    await page.keyboard.press('Escape');
  });
  await modalHeading.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  return { count, texts };
}

async function registerViaUI(page, { name, username, email, password }) {
  await page.getByRole('button', { name: 'حساب جديد' }).first().click();
  await page.getByPlaceholder('مثال: محمد علي').first().fill(name);
  await page.getByPlaceholder('user_2026').first().fill(username);
  await page.getByPlaceholder('user@example.com').first().fill(email);
  await page.getByPlaceholder('••••••••').first().fill(password);

  await solveAntiBotInUI(page);

  const regRespPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/register-init') && r.request().method() === 'POST',
    { timeout: 15000 }
  );
  await page.getByRole('button', { name: 'إنشاء الحساب' }).first().click();
  const regResp = await regRespPromise;
  assert(regResp.status() === 200 || regResp.status() === 201, `UI registration succeeded for @${username} (status=${regResp.status()})`);
  const regBody = await regResp.json();

  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(500);
  return regBody;
}

async function deleteActiveAccountViaUI(page, accountUser, password) {
  await page.locator('aside').getByRole('button', { name: /الحساب والأمان/ }).first().click();
  await page.getByRole('button', { name: /الحسابات \(/ }).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.getByRole('button', { name: /الحسابات \(/ }).first().click();

  const preflightPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/delete-account/preflight'),
    { timeout: 15000 }
  );
  await page.locator('button[title="حذف الحساب"]').first().click();
  const preflightResp = await preflightPromise;
  assert(preflightResp.status() === 200, `Delete account preflight succeeded`);

  await page.getByRole('heading', { name: 'الحذف النهائي للحساب' }).waitFor({ state: 'visible', timeout: 10000 });
  await page.getByText('✓ الحساب مصفّى بالكامل').waitFor({ state: 'visible', timeout: 10000 });

  await page.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(password);

  const sendOtpBtn = page.getByRole('button', { name: /إرسال رمز التحقق/ }).first();
  if (await sendOtpBtn.isVisible().catch(() => false)) {
    const otpReqPromise = page.waitForResponse(
      (r) => r.url().includes('/api/auth/delete-account/request-otp'),
      { timeout: 15000 }
    );
    await sendOtpBtn.click();
    const otpReqResp = await otpReqPromise;
    assert(otpReqResp.status() === 200, `Delete account OTP request succeeded`);
    const delOtp = await getOtpFor(accountUser.email, accountUser.id);
    assert(Boolean(delOtp), `Retrieved deletion OTP for ${accountUser.email}`);
    await page.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(String(delOtp));
  }

  const delRespPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/delete-account') && !r.url().includes('preflight') && !r.url().includes('request-otp'),
    { timeout: 15000 }
  );
  await page.getByRole('button', { name: 'حذف الحساب نهائياً' }).first().click();
  const delResp = await delRespPromise;
  assert(delResp.status() === 200, `UI delete-account completed with HTTP 200`);

  // Must return cleanly to AuthScreen!
  await page.getByRole('button', { name: 'حساب جديد' }).first().waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(300);
}

async function verifyAccEmailViaApi(acc, token) {
  const evOtpReq = await apiReq(
    '/api/auth/send-verification-otp',
    'POST',
    { userId: acc.id, email: acc.email, username: acc.username },
    { bypassCooldown: true, token }
  );
  const evOtp = evOtpReq.body?.code || (await getOtpFor(acc.email, acc.id));
  const evConfirm = await apiReq(
    '/api/auth/confirm-verify-email-otp',
    'POST',
    { userId: acc.id, email: acc.email, otp: evOtp },
    { token }
  );
  assert(evConfirm.status === 200 && evConfirm.body?.success, `Acc email verified (${acc.email})`);
}

async function accumulateNotificationsAndSettle({ page, acc, accToken, peerAuth, markerTag }) {
  const frSend = await apiReq(
    '/api/friends/send-request',
    'POST',
    {
      senderUsername: peerAuth.user.username,
      senderId: peerAuth.user.id,
      senderName: peerAuth.user.name,
      targetUsername: acc.username,
    },
    { token: peerAuth.token }
  );
  assert(frSend.status === 200 && frSend.body?.success, `[${markerTag}] Peer sent friend request -> @${acc.username}`);

  const frList = await apiReq(`/api/friends/requests?username=${acc.username}&userId=${acc.id}`, 'GET', null, { token: accToken });
  const frReq = (frList.body?.incoming || []).find((r) => String(r.senderUsername || '').toLowerCase() === peerAuth.user.username);
  assert(Boolean(frReq?.id), `[${markerTag}] @${acc.username} received friend request`);

  const frAccept = await apiReq(
    '/api/friends/respond',
    'POST',
    { requestId: frReq.id, action: 'ACCEPT', username: acc.username, userId: acc.id },
    { token: accToken }
  );
  assert(frAccept.status === 200 && frAccept.body?.success, `[${markerTag}] @${acc.username} accepted friend request`);

  await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    { userId: peerAuth.user.id, accountId: peerAuth.user.id, walletCash: 5000, currency: 'USD', mode: 'ONLINE' },
    { token: peerAuth.token }
  );

  const txId = `tx-${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();
  const dueIso = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const txRes = await apiReq(
    '/api/transactions/create-online',
    'POST',
    {
      senderUsername: peerAuth.user.username,
      senderUserId: peerAuth.user.id,
      accountId: peerAuth.user.id,
      targetUsername: acc.username,
      transaction: {
        id: txId,
        contactName: `@${acc.username}`,
        senderUsername: peerAuth.user.username,
        senderUserId: peerAuth.user.id,
        targetUsername: acc.username,
        targetUserId: acc.id,
        originalAmount: 90,
        originalCurrency: 'USD',
        signedAmount: -90,
        remainingAmount: 90,
        category: 'General',
        status: 'PENDING_APPROVAL',
        settled: false,
        date: nowIso,
        dueDate: dueIso,
        note: `دين إشعارات ${markerTag}`,
        mode: 'ONLINE',
      },
    },
    { token: peerAuth.token, bypassCooldown: true }
  );
  assert(txRes.status === 200 && txRes.body?.success, `[${markerTag}] Peer created debt tx -> @${acc.username}`);

  const confirmTxRes = await apiReq(
    '/api/transactions/respond-online',
    'POST',
    {
      transactionId: txId,
      senderUsername: peerAuth.user.username,
      responderUsername: acc.username,
      actionType: 'ACCEPT',
    },
    { token: accToken }
  );
  assert(confirmTxRes.status === 200 && confirmTxRes.body?.success, `[${markerTag}] @${acc.username} confirmed debt tx`);

  const remRes = await apiReq(
    '/api/transactions/send-debt-reminder',
    'POST',
    { transactionId: txId, senderUsername: peerAuth.user.username, targetUsername: acc.username },
    { token: peerAuth.token, bypassCooldown: true }
  );
  assert(remRes.status === 200 && remRes.body?.success, `[${markerTag}] Peer sent reminder to @${acc.username}`);

  const serverNotifsBefore = await apiReq(`/api/notifications?username=${acc.username}&userId=${acc.id}`, 'GET', null, { token: accToken });
  const serverList = serverNotifsBefore.body?.notifications || [];
  assert(serverList.length >= 2, `[${markerTag}] @${acc.username} has >= 2 server notifications (got ${serverList.length})`);

  const tombstonedNotifId = serverList[0].id;
  const delNotifRes = await apiReq(
    '/api/notifications/delete',
    'POST',
    { username: acc.username, userId: acc.id, notificationId: tombstonedNotifId },
    { token: accToken }
  );
  assert(delNotifRes.status === 200 && delNotifRes.body?.success, `[${markerTag}] Created server deletedIds tombstone (${tombstonedNotifId})`);

  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(1000);

  await page.evaluate(({ uid, tag }) => {
    const k = `fairshare_notifications_v1_${uid}`;
    const existing = JSON.parse(localStorage.getItem(k) || '[]');
    existing.unshift({
      id: `local_sec_${tag}_${Date.now()}`,
      type: 'SECURITY_PASSWORD_CHANGED',
      title: `🔐 تنبيه قديم ${tag}`,
      message: `OLD_MARKER_${tag}`,
      createdAt: new Date().toISOString(),
      read: false,
    });
    localStorage.setItem(k, JSON.stringify(existing));
    window.dispatchEvent(new Event('fairshare_notifications_updated'));
  }, { uid: acc.id, tag: markerTag });

  const uiBefore = await openNotificationModalAndInspect(page);
  assert(
    uiBefore.count >= 2 && uiBefore.texts.some((t) => t.includes(peerAuth.user.username) || t.includes('تم تغيير كلمة المرور') || t.includes('تذكير')),
    `[${markerTag}] UI NotificationCenterModal renders notifications before deletion (count=${uiBefore.count})`
  );

  const settleRes = await apiReq(
    '/api/transactions/partial-repayment',
    'POST',
    {
      debtTransactionId: txId,
      actorUsername: peerAuth.user.username,
      payerUsername: acc.username,
      recipientUsername: peerAuth.user.username,
      paymentAmount: 90,
      currency: 'USD',
      paymentCurrency: 'USD',
    },
    { token: peerAuth.token }
  );
  assert(settleRes.status === 200 && settleRes.body?.isSettled === true, `[${markerTag}] Settled debt so account has 0.00 balance`);

  return { tombstonedNotifId, txId };
}

async function changeEmailViaUI(page, acc, oldEmail, newEmail) {
  await page.locator('aside').getByRole('button', { name: /الحساب والأمان/ }).first().click();
  await page.getByRole('button', { name: 'تعديل البريد' }).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.getByRole('button', { name: 'تعديل البريد' }).first().click();

  const newEmailInput = page.getByPlaceholder('new_email@example.com').first();
  await newEmailInput.waitFor({ state: 'visible', timeout: 10000 });
  await newEmailInput.fill(newEmail);

  const emailForm = page.locator('form', { has: newEmailInput }).first();
  await solveAntiBotInUI(page, emailForm);

  const sendOtpPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/send-email-change-otp') && r.request().method() === 'POST',
    { timeout: 15000 }
  );
  await emailForm.getByRole('button', { name: /إرسال رمز التحقق/ }).first().click();
  const sendOtpResp = await sendOtpPromise;
  assert(sendOtpResp.status() === 200, `UI send-email-change-otp succeeded (${oldEmail} -> ${newEmail})`);

  const otpInput = page.getByPlaceholder('••••••').first();
  await otpInput.waitFor({ state: 'visible', timeout: 10000 });
  const otpCode = await getOtpFor(oldEmail, acc.id);
  assert(Boolean(otpCode), `Fetched email-change OTP for ${oldEmail} (${acc.id})`);
  await otpInput.fill(String(otpCode));

  const verifyPromise = page.waitForResponse(
    (r) => r.url().includes('/api/auth/verify-email-change') && r.request().method() === 'POST',
    { timeout: 15000 }
  );
  await page.getByRole('button', { name: 'تأكيد التغيير' }).first().click();
  const verifyResp = await verifyPromise;
  assert(verifyResp.status() === 200, `UI verify-email-change succeeded (${newEmail})`);
  const verifyBody = await verifyResp.json();
  assert(
    String(verifyBody?.user?.email || '').toLowerCase() === newEmail.toLowerCase(),
    `Server updated user email cleanly to ${newEmail}`
  );
  await page.waitForTimeout(400);
  return verifyBody.user;
}

async function run() {
  const { spawnedChild } = await ensureTestEnabledServer();
  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROMIUM_EXECUTABLE,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    // =========================================================================
    // SCENARIO A: SAME BROWSER FULL UI LIFECYCLE
    // Register Acc1 via UI -> Peer + Tx + Reminder + Security + Deleted Tombstone
    // -> Delete Acc1 via UI -> Re-register EXACT same Gmail + username via UI
    // -> Inspect NotificationCenterModal + /api/notifications + 3x Reloads
    // =========================================================================
    console.log(boldGreenText('\n▶ SCENARIO A: Same-Browser UI Register -> Notifications -> Delete -> Exact Same Gmail+Username Re-register'));

    const sharedUsernameA = `rereg_ui_${uidRun}`;
    const sharedGmailA = `rereg.ui.${uidRun}@gmail.com`;
    const peerUsernameA = `rereg_peer_${uidRun}`;
    const peerGmailA = `rereg.peer.${uidRun}@gmail.com`;

    const { context: ctxA, page: pageA } = await createCleanContext(browser, 'ScenarioA');
    await pageA.goto(BASE_URL, { waitUntil: 'networkidle' });

    const reg1Body = await registerViaUI(pageA, {
      name: 'أحمد الاختبار',
      username: sharedUsernameA,
      email: sharedGmailA,
      password: TEST_PASSWORD,
    });
    const acc1 = reg1Body.user;
    const acc1Token = reg1Body.token;
    assert(acc1.id?.startsWith('usr-'), `Acc1 created with UUIDv4 id (${acc1.id})`);

    // Verify Acc1 email so full delete-account OTP path is active
    const evOtpReq = await apiReq(
      '/api/auth/send-verification-otp',
      'POST',
      { userId: acc1.id, email: acc1.email, username: acc1.username },
      { bypassCooldown: true, token: acc1Token }
    );
    const evOtp = evOtpReq.body?.code || (await getOtpFor(acc1.email, acc1.id));
    const evConfirm = await apiReq(
      '/api/auth/confirm-verify-email-otp',
      'POST',
      { userId: acc1.id, email: acc1.email, otp: evOtp },
      { token: acc1Token }
    );
    assert(evConfirm.status === 200 && evConfirm.body?.success, `Acc1 email verified`);

    // Create Peer account & generate rich bilateral notifications for Acc1
    const peerAuth = await registerVerifyAndLogin(peerUsernameA, peerGmailA, TEST_PASSWORD, 'Peer Notify', 'pw_peer_dev');

    // Peer sends friend request -> generates FRIEND_REQUEST_RECEIVED notification on Acc1
    const frSend = await apiReq(
      '/api/friends/send-request',
      'POST',
      {
        senderUsername: peerAuth.user.username,
        senderId: peerAuth.user.id,
        senderName: peerAuth.user.name,
        targetUsername: acc1.username,
      },
      { token: peerAuth.token }
    );
    assert(frSend.status === 200 && frSend.body?.success, `Peer sent friend request to Acc1`);

    const frList = await apiReq(`/api/friends/requests?username=${acc1.username}&userId=${acc1.id}`, 'GET', null, { token: acc1Token });
    const frReq = (frList.body?.incoming || []).find((r) => String(r.senderUsername || '').toLowerCase() === peerAuth.user.username);
    assert(Boolean(frReq?.id), `Acc1 received friend request from Peer`);

    const frAccept = await apiReq(
      '/api/friends/respond',
      'POST',
      { requestId: frReq.id, action: 'ACCEPT', username: acc1.username, userId: acc1.id },
      { token: acc1Token }
    );
    assert(frAccept.status === 200 && frAccept.body?.success, `Acc1 accepted Peer friend request`);

    // Seed wallet cash on Peer so Peer can lend 120 USD
    await apiReq(
      '/api/test/seed-wallet-cash',
      'POST',
      { userId: peerAuth.user.id, accountId: peerAuth.user.id, walletCash: 5000, currency: 'USD', mode: 'ONLINE' },
      { token: peerAuth.token }
    );

    // Peer sends a debt transaction to Acc1 -> generates TRANSACTION_PENDING on Acc1
    const txIdA = `tx-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const dueIso = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const txRes = await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUsername: peerAuth.user.username,
        senderUserId: peerAuth.user.id,
        accountId: peerAuth.user.id,
        targetUsername: acc1.username,
        transaction: {
          id: txIdA,
          contactName: `@${acc1.username}`,
          senderUsername: peerAuth.user.username,
          senderUserId: peerAuth.user.id,
          targetUsername: acc1.username,
          targetUserId: acc1.id,
          originalAmount: 120,
          originalCurrency: 'USD',
          signedAmount: -120,
          remainingAmount: 120,
          category: 'General',
          status: 'PENDING_APPROVAL',
          settled: false,
          date: nowIso,
          dueDate: dueIso,
          note: `دين تجريبي للإشعارات ${uidRun}`,
          mode: 'ONLINE',
        },
      },
      { token: peerAuth.token, bypassCooldown: true }
    );
    assert(txRes.status === 200 && txRes.body?.success, `Peer created debt transaction -> Acc1 (status=${txRes.status})`);

    // Acc1 confirms the transaction -> generates TRANSACTION_CONFIRMED notifications
    const confirmTxRes = await apiReq(
      '/api/transactions/respond-online',
      'POST',
      {
        transactionId: txIdA,
        senderUsername: peerAuth.user.username,
        responderUsername: acc1.username,
        actionType: 'ACCEPT',
      },
      { token: acc1Token }
    );
    assert(confirmTxRes.status === 200 && confirmTxRes.body?.success, `Acc1 confirmed debt tx`);

    // Peer sends a reminder to Acc1 -> generates DEBT_REMINDER_RECEIVED notification on Acc1
    const remRes = await apiReq(
      '/api/transactions/send-debt-reminder',
      'POST',
      { transactionId: txIdA, senderUsername: peerAuth.user.username, targetUsername: acc1.username },
      { token: peerAuth.token, bypassCooldown: true }
    );
    assert(remRes.status === 200 && remRes.body?.success, `Peer sent reminder notification to Acc1`);

    // Also add a notification on Acc1's local storage + delete one notification so deletedIdsByUser has a tombstone on server!
    const acc1ServerNotifsBefore = await apiReq(`/api/notifications?username=${acc1.username}&userId=${acc1.id}`, 'GET', null, { token: acc1Token });
    const serverList1 = acc1ServerNotifsBefore.body?.notifications || [];
    assert(serverList1.length >= 2, `Acc1 has >= 2 server notifications before deletion (got ${serverList1.length})`);

    // Delete ONE server notification on Acc1 so deletedIdsByUser contains a tombstone on server too
    const notifToTombstone = serverList1[0].id;
    const delNotifRes = await apiReq(
      '/api/notifications/delete',
      'POST',
      { username: acc1.username, userId: acc1.id, notificationId: notifToTombstone },
      { token: acc1Token }
    );
    assert(delNotifRes.status === 200 && delNotifRes.body?.success, `Created server deletedIds tombstone (${notifToTombstone}) on Acc1`);

    // Reload Page A to sync all verified status & server notifications into UI NotificationCenterModal
    await pageA.reload({ waitUntil: 'networkidle' });
    await pageA.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageA.waitForTimeout(1200);

    // Inject an extra client notification (simulating password/security local alert) under acc1.id
    await pageA.evaluate((uid) => {
      const k = `fairshare_notifications_v1_${uid}`;
      const existing = JSON.parse(localStorage.getItem(k) || '[]');
      existing.unshift({
        id: 'local_sec_acc1_' + Date.now(),
        type: 'SECURITY_PASSWORD_CHANGED',
        title: '🔐 تنبيه قديم للحساب المحذوف',
        message: 'OLD_ACC1_SECRET_MARKER_NOTIF',
        createdAt: new Date().toISOString(),
        read: false,
      });
      localStorage.setItem(k, JSON.stringify(existing));
      window.dispatchEvent(new Event('fairshare_notifications_updated'));
    }, acc1.id);

    const uiBefore = await openNotificationModalAndInspect(pageA);
    assert(
      uiBefore.count >= 2 && uiBefore.texts.some((t) => t.includes(peerUsernameA) || t.includes('تم تغيير كلمة المرور') || t.includes('تذكير')),
      `Acc1 UI NotificationCenterModal renders notifications before deletion (count=${uiBefore.count})`
    );

    // Settle the debt on Peer side (creditor settles) & unfriend Peer so Acc1 has 0 open blockers for deletion
    const settleRes = await apiReq(
      '/api/transactions/partial-repayment',
      'POST',
      {
        debtTransactionId: txIdA,
        actorUsername: peerAuth.user.username,
        payerUsername: acc1.username,
        recipientUsername: peerAuth.user.username,
        paymentAmount: 120,
        currency: 'USD',
        paymentCurrency: 'USD',
      },
      { token: peerAuth.token }
    );
    assert(settleRes.status === 200 && settleRes.body?.isSettled === true, `Creditor Peer settled debt so Acc1 has 0.00 balance`);

    // Delete Acc1 through the REAL UI Delete Account modal!
    await deleteActiveAccountViaUI(pageA, acc1, TEST_PASSWORD);

    // Verify localStorage has NO notifications left under acc1.id / username after UI deletion
    const lsAfterDeleteA = await pageA.evaluate(({ id1, uname1 }) => {
      return {
        byId: localStorage.getItem(`fairshare_notifications_v1_${id1}`),
        byUname: localStorage.getItem(`fairshare_notifications_v1_${uname1}`),
        delById: localStorage.getItem(`fairshare_deleted_notifications_v1_${id1}`),
        delByUname: localStorage.getItem(`fairshare_deleted_notifications_v1_${uname1}`),
      };
    }, { id1: acc1.id, uname1: acc1.username });
    assert(
      !lsAfterDeleteA.byId && !lsAfterDeleteA.byUname && !lsAfterDeleteA.delById && !lsAfterDeleteA.delByUname,
      `localStorage has ZERO Acc1 notifications or deletedIds tombstones after UI deletion`
    );

    // IMMEDIATELY re-register in the SAME browser UI with the EXACT SAME Gmail and EXACT SAME username!
    const reg2Body = await registerViaUI(pageA, {
      name: 'أحمد الجديد',
      username: sharedUsernameA,
      email: sharedGmailA,
      password: 'NewFreshPass!9',
    });
    const acc2 = reg2Body.user;
    const acc2Token = reg2Body.token;
    assert(acc2.id !== acc1.id && acc2.id?.startsWith('usr-'), `Acc2 minted distinct userId (${acc2.id} !== ${acc1.id}) on exact same Gmail & username`);

    // Wait 3.5 seconds so ALL background pollers (syncFriends, pollLedger, syncWithServer) run cleanly
    await pageA.waitForTimeout(3500);

    // Server /api/notifications MUST have 0 notifications and 0 deletedIds for Acc2!
    const serverNotifsAfterRereg = await apiReq(`/api/notifications?username=${acc2.username}&userId=${acc2.id}`, 'GET', null, { token: acc2Token });
    assert(
      serverNotifsAfterRereg.status === 200 &&
      (serverNotifsAfterRereg.body?.notifications || []).length === 0 &&
      (serverNotifsAfterRereg.body?.deletedIds || []).length === 0,
      `Server /api/notifications has 0 restored notifications and 0 deletedIds for Acc2 (same Gmail + username)`
    );

    // Inspect UI NotificationCenterModal on Acc2 -> MUST have ONLY the 1 fresh ACCOUNT_CREATED notification!
    const uiAfterRereg = await openNotificationModalAndInspect(pageA);
    assert(
      uiAfterRereg.count === 1 &&
      uiAfterRereg.texts[0].includes('تم إنشاء حساب جديد') &&
      !uiAfterRereg.texts.join('\n').includes(peerUsernameA) &&
      !uiAfterRereg.texts.join('\n').includes('كلمة المرور') &&
      !uiAfterRereg.texts.join('\n').includes('تذكير') &&
      !uiAfterRereg.texts.join('\n').includes('OLD_ACC1'),
      `Acc2 UI NotificationCenterModal shows ONLY the 1 brand-new ACCOUNT_CREATED welcome notification (count=${uiAfterRereg.count})`
    );

    // Reload browser 3 times to verify ZERO delayed restoration after page reloads!
    for (let r = 1; r <= 3; r++) {
      await pageA.reload({ waitUntil: 'networkidle' });
      await pageA.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await pageA.waitForTimeout(1000);
      const uiReload = await openNotificationModalAndInspect(pageA);
      assert(
        uiReload.count === 1 && uiReload.texts[0].includes('تم إنشاء حساب جديد'),
        `Reload #${r}/3 preserves strictly clean notifications (count=${uiReload.count}) with zero Acc1 resurrection`
      );
    }

    await ctxA.close();

    // =========================================================================
    // SCENARIO B: MULTI-CONTEXT FORCED LOGOUT & STALE LOCAL CACHE COLLISION
    // 1) Device 1 & Device 2 hold AccX + rich notifications
    // 2) Device 2 deletes AccX -> Device 1 forced logout purges AccX notifications
    // 3) Dormant Device 3 still has obsolete AccX in fairshare_user_accounts_v1
    //    AND cached fairshare_notifications_v1_${accX.id} -> Logs into re-registered
    //    AccY (same Gmail & username) -> Obsolete AccX + notifications evicted!
    // =========================================================================
    console.log(boldGreenText('\n▶ SCENARIO B: Multi-Context Forced Logout + Dormant Stale Cache Eviction (Same Gmail & Username)'));

    const sharedUsernameB = `rereg_mc_${uidRun}`;
    const sharedGmailB = `rereg.mc.${uidRun}@gmail.com`;
    const peerUsernameB = `rereg_mcp_${uidRun}`;
    const peerGmailB = `rereg.mcp.${uidRun}@gmail.com`;

    const accXAuth = await registerVerifyAndLogin(sharedUsernameB, sharedGmailB, TEST_PASSWORD, 'MultiCtx One', 'mc_dev1');
    const peerBAuth = await registerVerifyAndLogin(peerUsernameB, peerGmailB, TEST_PASSWORD, 'MultiCtx Peer', 'mc_peer_dev');

    // Generate friend request + reminder notifications on AccX
    await apiReq(
      '/api/friends/send-request',
      'POST',
      { senderUsername: peerBAuth.user.username, senderId: peerBAuth.user.id, senderName: peerBAuth.user.name, targetUsername: accXAuth.user.username },
      { token: peerBAuth.token }
    );
    const frListB = await apiReq(`/api/friends/requests?username=${accXAuth.user.username}&userId=${accXAuth.user.id}`, 'GET', null, { token: accXAuth.token });
    const frReqB = (frListB.body?.incoming || []).find((r) => String(r.senderUsername || '').toLowerCase() === peerBAuth.user.username);
    assert(Boolean(frReqB?.id), `AccX received friend request from PeerB`);

    const accXNotifsBefore = await apiReq(`/api/notifications?username=${accXAuth.user.username}&userId=${accXAuth.user.id}`, 'GET', null, { token: accXAuth.token });
    assert((accXNotifsBefore.body?.notifications || []).length >= 1, `AccX has >= 1 server notification before deletion`);

    // Device 1: Active authenticated context viewing AccX
    const { context: dev1Ctx, page: dev1Page } = await createAuthenticatedContext(browser, accXAuth, 'Device1_ForcedLogout', {
      allowExpected401: true,
    });
    await dev1Page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await dev1Page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await dev1Page.waitForTimeout(1500);

    const dev1NotifsBefore = await openNotificationModalAndInspect(dev1Page);
    assert(dev1NotifsBefore.count >= 1, `Device 1 UI displays AccX notification(s) before deletion (count=${dev1NotifsBefore.count})`);

    // Device 2: Delete AccX directly via API (simulating another device deleting the account)
    const delOtpReqX = await apiReq(
      '/api/auth/delete-account/request-otp',
      'POST',
      { userId: accXAuth.user.id, password: TEST_PASSWORD },
      { token: accXAuth.token, bypassCooldown: true }
    );
    const delOtpX = delOtpReqX.body?.otp || (await getOtpFor(accXAuth.user.email, accXAuth.user.id));
    const delExecX = await apiReq(
      '/api/auth/delete-account',
      'POST',
      { userId: accXAuth.user.id, password: TEST_PASSWORD, otp: delOtpX },
      { token: accXAuth.token }
    );
    assert(delExecX.status === 200 && delExecX.body?.success, `Device 2 permanently deleted AccX`);

    // Device 1 triggers sync/session check (reload triggers /api/sync/restore -> 401 -> forcedLogoutHandlerRef)
    await dev1Page.reload({ waitUntil: 'domcontentloaded' });
    await dev1Page.getByRole('button', { name: 'حساب جديد' }).first().waitFor({ state: 'visible', timeout: 20000 });
    await dev1Page.waitForTimeout(300);
    const dev1LsAfterForceLogout = await dev1Page.evaluate(({ idX, unameX }) => {
      return {
        byId: localStorage.getItem(`fairshare_notifications_v1_${idX}`),
        byUname: localStorage.getItem(`fairshare_notifications_v1_${unameX}`),
      };
    }, { idX: accXAuth.user.id, unameX: accXAuth.user.username });
    assert(
      !dev1LsAfterForceLogout.byId && !dev1LsAfterForceLogout.byUname,
      `Device 1 forced logout purged all AccX cached notifications from localStorage`
    );
    await dev1Ctx.close();

    // Re-register AccY with the EXACT SAME Gmail and username via API
    const accYAuth = await registerVerifyAndLogin(sharedUsernameB, sharedGmailB, 'FreshYPass!8', 'MultiCtx Two', 'mc_dev3');
    assert(accYAuth.user.id !== accXAuth.user.id, `AccY minted distinct userId (${accYAuth.user.id} !== ${accXAuth.user.id})`);

    // Device 3 (Dormant Stale Cache Simulation):
    // Browser had AccX in fairshare_user_accounts_v1 AND cached stale notifications under accXAuth.user.id,
    // and now signs into AccY (same Gmail & username) through the UI!
    const { context: dev3Ctx, page: dev3Page } = await createAuthenticatedContext(
      browser,
      {
        noSession: true,
        user: accXAuth.user,
        deviceId: 'mc_dev3',
      },
      'Device3_StaleCacheCollision',
      {
        extraAccounts: [
          {
            id: accXAuth.user.id,
            name: accXAuth.user.name,
            username: accXAuth.user.username,
            email: accXAuth.user.email,
            avatarColor: 'from-emerald-500 to-teal-600',
            createdAt: accXAuth.user.createdAt,
            mode: 'ONLINE',
            isCurrent: false,
            emailVerified: true,
          },
        ],
        extraNotifs: {
          [`fairshare_notifications_v1_${accXAuth.user.id}`]: [
            {
              id: 'stale_cached_accX_notif',
              type: 'FRIEND_REQUEST_RECEIVED',
              title: 'STALE_ACC_X_LEAKED_NOTIFICATION',
              message: `طلب صداقة قديم من @${peerUsernameB}`,
              createdAt: new Date().toISOString(),
              read: false,
            },
          ],
          [`fairshare_notifications_v1_${sharedUsernameB}`]: [
            {
              id: 'stale_cached_uname_notif',
              type: 'SECURITY_PASSWORD_CHANGED',
              title: 'STALE_UNAME_LEAKED_NOTIFICATION',
              message: 'STALE_USERNAME_KEY_LEAK',
              createdAt: new Date().toISOString(),
              read: false,
            },
          ],
        },
      }
    );

    await dev3Page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await dev3Page.getByPlaceholder('أدخل اسمك أو بريدك...').first().waitFor({ state: 'visible', timeout: 15000 });
    await dev3Page.getByPlaceholder('أدخل اسمك أو بريدك...').first().fill(sharedUsernameB);
    await dev3Page.getByPlaceholder('••••••••').first().fill('FreshYPass!8');
    await solveAntiBotInUI(dev3Page);

    const loginYRespPromise = dev3Page.waitForResponse(
      (r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST',
      { timeout: 15000 }
    );
    await dev3Page.getByRole('button', { name: 'تسجيل الدخول' }).last().click();
    const loginYResp = await loginYRespPromise;
    assert(loginYResp.status() === 200, `Device 3 UI login as AccY succeeded`);

    await dev3Page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await dev3Page.waitForTimeout(2000);

    // Check localStorage on Device 3: stale accXAuth.user.id & sharedUsernameB notifications must be evicted and activeId must be accY.id!
    const dev3LsState = await dev3Page.evaluate(({ oldId, uname, newId }) => {
      const activeId = localStorage.getItem('fairshare_active_account_id_v1');
      const oldNotifs = localStorage.getItem(`fairshare_notifications_v1_${oldId}`);
      const unameNotifs = localStorage.getItem(`fairshare_notifications_v1_${uname}`);
      const newNotifs = JSON.parse(localStorage.getItem(`fairshare_notifications_v1_${newId}`) || '[]');
      return { activeId, oldNotifs, unameNotifs, newNotifs };
    }, { oldId: accXAuth.user.id, uname: sharedUsernameB, newId: accYAuth.user.id });

    assert(
      dev3LsState.activeId === accYAuth.user.id &&
      !dev3LsState.oldNotifs &&
      !dev3LsState.unameNotifs,
      `Device 3 evicted obsolete AccX (${accXAuth.user.id}) notifications and activated AccY (${accYAuth.user.id})`
    );

    // Also verify UI Accounts tab shows Accounts (1), not duplicated stale AccX + AccY!
    await dev3Page.locator('aside').getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await dev3Page.getByRole('button', { name: 'الحسابات (1)' }).first().waitFor({ state: 'visible', timeout: 10000 });
    assert(true, `Device 3 UI Accounts tab shows exactly الحسابات (1) (stale AccX replaced by AccY)`);

    const dev3UiNotifs = await openNotificationModalAndInspect(dev3Page);
    assert(
      !dev3UiNotifs.texts.join('\n').includes('STALE_ACC_X_LEAKED_NOTIFICATION') &&
      !dev3UiNotifs.texts.join('\n').includes(peerUsernameB),
      `Device 3 UI NotificationCenterModal shows ZERO leaked notifications from deleted AccX`
    );

    // Reload Device 3 to ensure persistence stays strictly clean
    await dev3Page.reload({ waitUntil: 'domcontentloaded' });
    await dev3Page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await dev3Page.waitForTimeout(1000);
    const dev3UiReload = await openNotificationModalAndInspect(dev3Page);
    assert(
      !dev3UiReload.texts.join('\n').includes('STALE_ACC_X_LEAKED_NOTIFICATION') &&
      !dev3UiReload.texts.join('\n').includes(peerUsernameB),
      `Device 3 after reload still shows ZERO leaked notifications from deleted AccX`
    );

    await dev3Ctx.close();

    // =========================================================================
    // SCENARIO C: SAME GMAIL ONLY + DIFFERENT USERNAME IN CHROME UI
    // Register Acc1(u1, sameGmail) -> Notifications + tombstone -> Delete via UI
    // -> Re-register Acc2(u2_diff, sameGmail) -> 0 old notifs, 0 deletedIds,
    // and tombstoned notif ID is NOT suppressed if reused.
    // =========================================================================
    console.log(boldGreenText('\n▶ SCENARIO C: Chrome UI Same Gmail ONLY + Different Username'));

    const sharedGmailC = `same.gmail.only.${uidRun}@gmail.com`;
    const userC1 = `c_user1_${uidRun}`;
    const userC2 = `c_user2_diff_${uidRun}`;
    const peerUsernameC = `c_peer_${uidRun}`;
    const peerGmailC = `c.peer.${uidRun}@gmail.com`;

    const peerAuthC = await registerVerifyAndLogin(peerUsernameC, peerGmailC, TEST_PASSWORD, 'Peer C', 'pw_peer_c');
    const { context: ctxC, page: pageC } = await createCleanContext(browser, 'ScenarioC');
    await pageC.goto(BASE_URL, { waitUntil: 'networkidle' });

    const regC1 = await registerViaUI(pageC, {
      name: 'حساب جيميل مشترك 1',
      username: userC1,
      email: sharedGmailC,
      password: TEST_PASSWORD,
    });
    const accC1 = regC1.user;
    const accC1Token = regC1.token;
    await verifyAccEmailViaApi(accC1, accC1Token);

    const { tombstonedNotifId: tombC } = await accumulateNotificationsAndSettle({
      page: pageC,
      acc: accC1,
      accToken: accC1Token,
      peerAuth: peerAuthC,
      markerTag: 'SCEN_C',
    });

    await deleteActiveAccountViaUI(pageC, accC1, TEST_PASSWORD);

    const regC2 = await registerViaUI(pageC, {
      name: 'حساب جيميل مشترك 2',
      username: userC2,
      email: sharedGmailC,
      password: 'NewPassC!9',
    });
    const accC2 = regC2.user;
    const accC2Token = regC2.token;
    assert(accC2.id !== accC1.id && accC2.username === userC2, `AccC2 created with same Gmail & distinct username (${accC2.id}, @${accC2.username})`);

    await pageC.waitForTimeout(3000);

    const serverC2 = await apiReq(`/api/notifications?username=${accC2.username}&userId=${accC2.id}`, 'GET', null, { token: accC2Token });
    assert(
      serverC2.status === 200 &&
      (serverC2.body?.notifications || []).length === 0 &&
      (serverC2.body?.deletedIds || []).length === 0,
      `Scenario C: Server /api/notifications has 0 restored notifications & 0 deletedIds for same-Gmail/diff-username AccC2`
    );

    const uiC2 = await openNotificationModalAndInspect(pageC);
    assert(
      uiC2.count === 1 &&
      uiC2.texts[0].includes('تم إنشاء حساب جديد') &&
      !uiC2.texts.join('\n').includes(peerUsernameC) &&
      !uiC2.texts.join('\n').includes('OLD_MARKER_SCEN_C'),
      `Scenario C: Chrome UI NotificationCenterModal shows ONLY 1 welcome notification (count=${uiC2.count})`
    );

    // Reload twice to prove no delayed resurrection
    for (let r = 1; r <= 2; r++) {
      await pageC.reload({ waitUntil: 'networkidle' });
      await pageC.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await pageC.waitForTimeout(800);
      const uiCReload = await openNotificationModalAndInspect(pageC);
      assert(uiCReload.count === 1 && uiCReload.texts[0].includes('تم إنشاء حساب جديد'), `Scenario C reload #${r}/2 stays clean`);
    }

    // Verify AccC2 has NO inherited deletedIds in localStorage and receives real new peer notifications cleanly in UI!
    const accC2DelLs = await pageC.evaluate(({ id2, u2 }) => ({
      delById: localStorage.getItem(`fairshare_deleted_notifications_v1_${id2}`),
      delByU: localStorage.getItem(`fairshare_deleted_notifications_v1_${u2}`),
    }), { id2: accC2.id, u2: accC2.username });
    assert(
      (!accC2DelLs.delById || JSON.parse(accC2DelLs.delById).length === 0) &&
      (!accC2DelLs.delByU || JSON.parse(accC2DelLs.delByU).length === 0),
      `Scenario C: AccC2 localStorage has ZERO inherited deletedIds tombstones (${tombC} not carried over)`
    );

    await verifyAccEmailViaApi(accC2, accC2Token);
    const freshFrC = await apiReq(
      '/api/friends/send-request',
      'POST',
      {
        senderUsername: peerAuthC.user.username,
        senderId: peerAuthC.user.id,
        senderName: peerAuthC.user.name,
        targetUsername: accC2.username,
      },
      { token: peerAuthC.token }
    );
    assert(freshFrC.status === 200 && freshFrC.body?.success, `Scenario C: Fresh peer friend request sent to AccC2`);
    await pageC.reload({ waitUntil: 'networkidle' });
    await pageC.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageC.waitForTimeout(1200);
    const uiC2Fresh = await openNotificationModalAndInspect(pageC);
    assert(
      uiC2Fresh.count === 2 &&
      uiC2Fresh.texts.join('\n').includes(peerUsernameC) &&
      !uiC2Fresh.texts.join('\n').includes('OLD_MARKER_SCEN_C'),
      `Scenario C: Chrome UI displays ONLY AccC2's fresh notification + welcome (count=${uiC2Fresh.count})`
    );

    await ctxC.close();

    // =========================================================================
    // SCENARIO D: SAME USERNAME ONLY + DIFFERENT GMAIL IN CHROME UI
    // Register Acc1(sameUser, g1) -> Notifications + tombstone -> Delete via UI
    // -> Re-register Acc2(sameUser, g2_diff) -> 0 old notifs, 0 deletedIds,
    // and tombstoned notif ID is NOT suppressed if reused.
    // =========================================================================
    console.log(boldGreenText('\n▶ SCENARIO D: Chrome UI Same Username ONLY + Different Gmail'));

    const sharedUsernameD = `same_user_${uidRun}`;
    const gmailD1 = `d.first.${uidRun}@gmail.com`;
    const gmailD2 = `d.second.diff.${uidRun}@gmail.com`;
    const peerUsernameD = `d_peer_${uidRun}`;
    const peerGmailD = `d.peer.${uidRun}@gmail.com`;

    const peerAuthD = await registerVerifyAndLogin(peerUsernameD, peerGmailD, TEST_PASSWORD, 'Peer D', 'pw_peer_d');
    const { context: ctxD, page: pageD } = await createCleanContext(browser, 'ScenarioD');
    await pageD.goto(BASE_URL, { waitUntil: 'networkidle' });

    const regD1 = await registerViaUI(pageD, {
      name: 'حساب يوزر مشترك 1',
      username: sharedUsernameD,
      email: gmailD1,
      password: TEST_PASSWORD,
    });
    const accD1 = regD1.user;
    const accD1Token = regD1.token;
    await verifyAccEmailViaApi(accD1, accD1Token);

    const { tombstonedNotifId: tombD } = await accumulateNotificationsAndSettle({
      page: pageD,
      acc: accD1,
      accToken: accD1Token,
      peerAuth: peerAuthD,
      markerTag: 'SCEN_D',
    });

    await deleteActiveAccountViaUI(pageD, accD1, TEST_PASSWORD);

    const regD2 = await registerViaUI(pageD, {
      name: 'حساب يوزر مشترك 2',
      username: sharedUsernameD,
      email: gmailD2,
      password: 'NewPassD!9',
    });
    const accD2 = regD2.user;
    const accD2Token = regD2.token;
    assert(accD2.id !== accD1.id && accD2.email.toLowerCase() === gmailD2.toLowerCase(), `AccD2 created with same username & distinct Gmail (${accD2.id}, ${accD2.email})`);

    await pageD.waitForTimeout(3000);

    const serverD2 = await apiReq(`/api/notifications?username=${accD2.username}&userId=${accD2.id}`, 'GET', null, { token: accD2Token });
    assert(
      serverD2.status === 200 &&
      (serverD2.body?.notifications || []).length === 0 &&
      (serverD2.body?.deletedIds || []).length === 0,
      `Scenario D: Server /api/notifications has 0 restored notifications & 0 deletedIds for same-username/diff-Gmail AccD2`
    );

    const uiD2 = await openNotificationModalAndInspect(pageD);
    assert(
      uiD2.count === 1 &&
      uiD2.texts[0].includes('تم إنشاء حساب جديد') &&
      !uiD2.texts.join('\n').includes(peerUsernameD) &&
      !uiD2.texts.join('\n').includes('OLD_MARKER_SCEN_D'),
      `Scenario D: Chrome UI NotificationCenterModal shows ONLY 1 welcome notification (count=${uiD2.count})`
    );

    for (let r = 1; r <= 2; r++) {
      await pageD.reload({ waitUntil: 'networkidle' });
      await pageD.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await pageD.waitForTimeout(800);
      const uiDReload = await openNotificationModalAndInspect(pageD);
      assert(uiDReload.count === 1 && uiDReload.texts[0].includes('تم إنشاء حساب جديد'), `Scenario D reload #${r}/2 stays clean`);
    }

    const accD2DelLs = await pageD.evaluate(({ id2, u2 }) => ({
      delById: localStorage.getItem(`fairshare_deleted_notifications_v1_${id2}`),
      delByU: localStorage.getItem(`fairshare_deleted_notifications_v1_${u2}`),
    }), { id2: accD2.id, u2: accD2.username });
    assert(
      (!accD2DelLs.delById || JSON.parse(accD2DelLs.delById).length === 0) &&
      (!accD2DelLs.delByU || JSON.parse(accD2DelLs.delByU).length === 0),
      `Scenario D: AccD2 localStorage has ZERO inherited deletedIds tombstones (${tombD} not carried over)`
    );

    await verifyAccEmailViaApi(accD2, accD2Token);
    const freshFrD = await apiReq(
      '/api/friends/send-request',
      'POST',
      {
        senderUsername: peerAuthD.user.username,
        senderId: peerAuthD.user.id,
        senderName: peerAuthD.user.name,
        targetUsername: accD2.username,
      },
      { token: peerAuthD.token }
    );
    assert(freshFrD.status === 200 && freshFrD.body?.success, `Scenario D: Fresh peer friend request sent to AccD2`);
    await pageD.reload({ waitUntil: 'networkidle' });
    await pageD.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageD.waitForTimeout(1200);
    const uiD2Fresh = await openNotificationModalAndInspect(pageD);
    assert(
      uiD2Fresh.count === 2 &&
      uiD2Fresh.texts.join('\n').includes(peerUsernameD) &&
      !uiD2Fresh.texts.join('\n').includes('OLD_MARKER_SCEN_D'),
      `Scenario D: Chrome UI displays ONLY AccD2's fresh notification + welcome (count=${uiD2Fresh.count})`
    );

    await ctxD.close();

    // =========================================================================
    // SCENARIO E: CHANGE EMAIL (oldGmail -> newGmail) BEFORE DELETION IN CHROME UI
    // Register AccE1(uE, oldGmail) -> verify -> pre-change notifs -> change email in UI
    // -> confirm SECURITY_EMAIL_CHANGED + post-change notif & tombstone -> delete via UI
    // -> Re-register via UI with (newGmail + uE) AND (oldGmail + uE_alt)
    // -> Verify ZERO old pre-change, SECURITY_EMAIL_CHANGED, or post-change notifications!
    // =========================================================================
    console.log(boldGreenText('\n▶ SCENARIO E: Chrome UI Email Change (oldGmail -> newGmail) -> Delete -> Re-register Paths'));

    const userE = `echg_u_${uidRun}`;
    const userEAlt = `echg_alt_${uidRun}`;
    const oldGmailE = `echg.old.${uidRun}@gmail.com`;
    const newGmailE = `echg.new.${uidRun}@gmail.com`;
    const peerUsernameE = `echg_peer_${uidRun}`;
    const peerGmailE = `echg.peer.${uidRun}@gmail.com`;

    const peerAuthE = await registerVerifyAndLogin(peerUsernameE, peerGmailE, TEST_PASSWORD, 'Peer E', 'pw_peer_e');
    const { context: ctxE, page: pageE } = await createCleanContext(browser, 'ScenarioE');
    await pageE.goto(BASE_URL, { waitUntil: 'networkidle' });

    const regE1 = await registerViaUI(pageE, {
      name: 'تغيير البريد قبل الحذف',
      username: userE,
      email: oldGmailE,
      password: TEST_PASSWORD,
    });
    const accE1 = regE1.user;
    const accE1Token = regE1.token;
    await verifyAccEmailViaApi(accE1, accE1Token);

    // Accumulate pre-change notifications & settle debt
    await accumulateNotificationsAndSettle({
      page: pageE,
      acc: accE1,
      accToken: accE1Token,
      peerAuth: peerAuthE,
      markerTag: 'SCEN_E_PRE',
    });

    // Change email in Chrome UI: oldGmailE -> newGmailE
    const updatedUserE = await changeEmailViaUI(pageE, accE1, oldGmailE, newGmailE);
    accE1.email = updatedUserE.email;
    await verifyAccEmailViaApi({ ...accE1, email: newGmailE }, accE1Token);

    // Also generate a REAL post-change server notification under accE1 (after email changed to newGmailE)
    const peerUsernameE2 = `echg_p2_${uidRun}`;
    const peerGmailE2 = `echg.p2.${uidRun}@gmail.com`;
    const peerAuthE2 = await registerVerifyAndLogin(peerUsernameE2, peerGmailE2, TEST_PASSWORD, 'Peer E2', 'pw_peer_e2');
    const postChgFr = await apiReq(
      '/api/friends/send-request',
      'POST',
      {
        senderUsername: peerAuthE2.user.username,
        senderId: peerAuthE2.user.id,
        senderName: peerAuthE2.user.name,
        targetUsername: accE1.username,
      },
      { token: peerAuthE2.token }
    );
    assert(postChgFr.status === 200 && postChgFr.body?.success, `Generated post-email-change friend request notification to AccE1 (${peerUsernameE2})`);

    await pageE.reload({ waitUntil: 'networkidle' });
    await pageE.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageE.waitForTimeout(1200);
    const uiEBeforeDelete = await openNotificationModalAndInspect(pageE);
    const uiETextBefore = uiEBeforeDelete.texts.join('\n');
    assert(
      uiETextBefore.includes('تم تغيير البريد الإلكتروني') && uiETextBefore.includes(peerUsernameE2),
      `Scenario E: UI displays BOTH SECURITY_EMAIL_CHANGED & post-change friend request (${peerUsernameE2}) before deletion (count=${uiEBeforeDelete.count})`
    );

    // Delete AccE1 via UI (must fetch OTP for newGmailE)
    await deleteActiveAccountViaUI(pageE, { ...accE1, email: newGmailE }, TEST_PASSWORD);

    // Path E1: Re-register via UI with newGmailE + same userE
    const regE2 = await registerViaUI(pageE, {
      name: 'إعادة تسجيل بالبريد الجديد ونفس الاسم',
      username: userE,
      email: newGmailE,
      password: 'NewPassE2!9',
    });
    const accE2 = regE2.user;
    const accE2Token = regE2.token;
    assert(accE2.id !== accE1.id, `Path E1 (newGmail + sameUser) minted fresh userId (${accE2.id})`);

    await pageE.waitForTimeout(3000);
    const serverE2 = await apiReq(`/api/notifications?username=${accE2.username}&userId=${accE2.id}`, 'GET', null, { token: accE2Token });
    assert(
      serverE2.status === 200 &&
      (serverE2.body?.notifications || []).length === 0 &&
      (serverE2.body?.deletedIds || []).length === 0,
      `Path E1: Server /api/notifications has 0 old notifications & 0 deletedIds`
    );

    const uiE2 = await openNotificationModalAndInspect(pageE);
    const uiE2Txt = uiE2.texts.join('\n');
    assert(
      uiE2.count === 1 &&
      uiE2.texts[0].includes('تم إنشاء حساب جديد') &&
      !uiE2Txt.includes('تم تغيير البريد الإلكتروني') &&
      !uiE2Txt.includes(peerUsernameE2) &&
      !uiE2Txt.includes('OLD_MARKER_SCEN_E_PRE') &&
      !uiE2Txt.includes(peerUsernameE),
      `Path E1: Chrome UI NotificationCenterModal shows ONLY 1 welcome notification (count=${uiE2.count})`
    );

    await pageE.reload({ waitUntil: 'networkidle' });
    await pageE.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageE.waitForTimeout(800);
    const uiE2Reload = await openNotificationModalAndInspect(pageE);
    assert(uiE2Reload.count === 1 && uiE2Reload.texts[0].includes('تم إنشاء حساب جديد'), `Path E1 reload stays clean`);

    // Delete AccE2 via UI so we can test Path E2 (oldGmailE + userEAlt) cleanly in Chrome
    await deleteActiveAccountViaUI(pageE, accE2, 'NewPassE2!9');

    // Path E2: Re-register via UI with oldGmailE + new username userEAlt
    const regE3 = await registerViaUI(pageE, {
      name: 'إعادة تسجيل بالبريد القديم واسم آخر',
      username: userEAlt,
      email: oldGmailE,
      password: 'NewPassE3!9',
    });
    const accE3 = regE3.user;
    const accE3Token = regE3.token;
    assert(accE3.id !== accE1.id && accE3.id !== accE2.id, `Path E2 (oldGmail + newUser) minted fresh userId (${accE3.id})`);

    await pageE.waitForTimeout(3000);
    const serverE3 = await apiReq(`/api/notifications?username=${accE3.username}&userId=${accE3.id}`, 'GET', null, { token: accE3Token });
    assert(
      serverE3.status === 200 &&
      (serverE3.body?.notifications || []).length === 0 &&
      (serverE3.body?.deletedIds || []).length === 0,
      `Path E2: Server /api/notifications has 0 old notifications & 0 deletedIds`
    );

    const uiE3 = await openNotificationModalAndInspect(pageE);
    const uiE3Txt = uiE3.texts.join('\n');
    assert(
      uiE3.count === 1 &&
      uiE3.texts[0].includes('تم إنشاء حساب جديد') &&
      !uiE3Txt.includes('تم تغيير البريد الإلكتروني') &&
      !uiE3Txt.includes(peerUsernameE2) &&
      !uiE3Txt.includes('OLD_MARKER_SCEN_E_PRE') &&
      !uiE3Txt.includes(peerUsernameE),
      `Path E2: Chrome UI NotificationCenterModal shows ONLY 1 welcome notification (count=${uiE3.count})`
    );

    await pageE.reload({ waitUntil: 'networkidle' });
    await pageE.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await pageE.waitForTimeout(800);
    const uiE3Reload = await openNotificationModalAndInspect(pageE);
    assert(uiE3Reload.count === 1 && uiE3Reload.texts[0].includes('تم إنشاء حساب جديد'), `Path E2 reload stays clean`);

    await ctxE.close();

    assert(collectedErrors.length === 0, `Zero unexpected browser console/page errors (found ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
    console.log(boldGreenText('\n🎉 ALL PLAYWRIGHT ACCOUNT-DELETE & GMAIL/USERNAME/EMAIL-CHANGE RE-REGISTER NOTIFICATION ISOLATION TESTS PASSED!'));
  } finally {
    await browser.close().catch(() => {});
    if (spawnedChild && spawnedChild.pid) {
      try {
        process.kill(-spawnedChild.pid, 'SIGTERM');
      } catch {
        try {
          spawnedChild.kill('SIGKILL');
        } catch {}
      }
    }
  }
}

run().catch((err) => {
  console.error(boldRedText('\n💥 PLAYWRIGHT ACCOUNT-DELETE/REREG NOTIFICATION TEST FAILED:'), err);
  process.exit(1);
});
