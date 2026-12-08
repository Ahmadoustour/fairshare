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

    assert(collectedErrors.length === 0, `Zero unexpected browser console/page errors (found ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
    console.log(boldGreenText('\n🎉 ALL PLAYWRIGHT ACCOUNT-DELETE & SAME-GMAIL/USERNAME RE-REGISTER NOTIFICATION ISOLATION TESTS PASSED!'));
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
