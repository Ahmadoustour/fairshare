/**
 * Real Headless Chromium Playwright E2E Verification for:
 *  - Scenarios 1..6 + 5-OfflineDelete (No Mix AND +3 Friend & +3 Online Direct UI Mix)
 *  - Scenarios 7A..7E + 7D-OfflineDelete (70 Local Contacts + 70 Debts, No Mix AND +3/+3 Mix)
 *    including: Archive blocked while active debt exists -> Settle -> Archive x2 & Restore -> Delete variants
 *  - STRICT 3x Real Browser Reloads Offline BEFORE reconnect AND unified 15s (6x2.5s) Phase Stability Reloads AFTER every batched phase,
 *    asserting rendered DOM balances/cards + server /api/sync/restore + remaining amounts + friends/requests + notifications parity!
 *
 * Usage:
 *   node scripts/verify-offline-70-playwright-e2e.mjs
 *   node scripts/verify-offline-70-playwright-e2e.mjs --group=direct
 *   node scripts/verify-offline-70-playwright-e2e.mjs --group=contacts
 *   node scripts/verify-offline-70-playwright-e2e.mjs --filter=PW-3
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

const CLI_ARGS = process.argv.slice(2);
const GROUP_ARG = (CLI_ARGS.find((a) => a.startsWith('--group=')) || '').split('=')[1] || process.env.PW_GROUP || 'all';
const FILTER_ARG = (CLI_ARGS.find((a) => a.startsWith('--filter=')) || '').split('=')[1] || process.env.PW_FILTER || '';

let BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const BOT_SECRET = process.env.LIVE_TEST_BOT_SECRET || 'pw_offline70_secret';
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const TEST_PASSWORD = 'Pass123!@#';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const collectedErrors = [];

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [PW-OFFLINE-70 FAIL]: ${msg}`));
    throw new Error(`Playwright Offline-70 Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PW-OFFLINE-70 PASS]: ${msg}`));
}

const uidRun = `${Date.now().toString(36).slice(-3)}${Math.random().toString(36).slice(2, 5)}`;
let seqCounter = 0;
function nextUid(prefix) {
  seqCounter += 1;
  return `${prefix}_${uidRun}_${seqCounter}`;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function parseNumText(txt) {
  const s = String(txt || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[٬,\u200E\u200F\s]/g, '');
  const m = s.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
}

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
    } catch {
      // Base URL not reachable; spawn isolated test server
    }
  }

  const port = await getFreePort();
  BASE_URL = `http://127.0.0.1:${port}`;
  console.log(boldGreenText(`🚀 Auto-spawning isolated test server on ${BASE_URL} (NODE_ENV=test ENABLE_TEST_ENDPOINTS=true)...`));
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
  let answer = null;
  if (ch.body?.prompt) {
    const m = String(ch.body.prompt).match(/(\d+)\s*([+\-×])\s*(\d+)/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[3]);
      answer = m[2] === '+' ? a + b : m[2] === '-' ? a - b : a * b;
    }
  }
  if (answer === null) {
    const ansRes = await apiReq(`/api/test/bot-challenge-answer?challengeId=${encodeURIComponent(ch.body.challengeId)}`, 'GET');
    answer = ansRes.body?.answer;
  }
  assert(answer !== null && answer !== undefined, 'Solved bot challenge answer');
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
  assert(vr.status === 200 && Boolean(vr.body?.token), `Verified bot challenge (status=${vr.status})`);
  return vr.body.token;
}

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'pw_off70_dev1') {
  const botToken = await getBotToken();
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name, botToken });
  assert(reg.status === 200 || reg.status === 201, `Registered ${username} (status=${reg.status})`);
  const user = reg.body?.user;
  const regToken = reg.body?.token;
  assert(Boolean(user?.id), `Got user.id for ${username}`);

  const otpRes = await apiReq(
    '/api/auth/send-verification-otp',
    'POST',
    { userId: user.id, email: user.email, username: user.username },
    { bypassCooldown: true, token: regToken }
  );
  const otp = otpRes.body?.code || (await getOtpFor(user.email, user.id));
  assert(Boolean(otp), `Got verification OTP for ${username}`);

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

async function makeFriends(uA, uB) {
  const send = await apiReq(
    '/api/friends/send-request',
    'POST',
    {
      senderUsername: uA.user.username,
      senderId: uA.user.id,
      senderName: uA.user.name,
      targetUsername: uB.user.username,
    },
    { token: uA.token }
  );
  assert(send.status === 200 && send.body?.success, `Friend request ${uA.user.username} -> ${uB.user.username}`);

  const list = await apiReq(
    `/api/friends/requests?username=${encodeURIComponent(uB.user.username)}&userId=${encodeURIComponent(uB.user.id)}`,
    'GET',
    null,
    { token: uB.token }
  );
  const reqItem = (list.body?.incoming || []).find(
    (r) => String(r.senderUsername || '').toLowerCase() === uA.user.username.toLowerCase() && r.status === 'PENDING'
  );
  assert(Boolean(reqItem?.id), `Found pending friend request for ${uB.user.username}`);

  const accept = await apiReq(
    '/api/friends/respond',
    'POST',
    { requestId: reqItem.id, action: 'ACCEPT', username: uB.user.username, userId: uB.user.id },
    { token: uB.token }
  );
  assert(accept.status === 200 && accept.body?.success, `Friend request accepted by ${uB.user.username}`);
}

async function seedWalletCash(auth, walletCash = 25000, currency = 'USD') {
  const res = await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, walletCash, currency, mode: 'ONLINE' },
    { token: auth.token }
  );
  assert(res.status === 200 && res.body?.success === true, `Seeded ${walletCash} ${currency} walletCash for ${auth.user.username}`);
}

async function restoreLedger(auth) {
  return apiReq(
    '/api/sync/restore',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' },
    { token: auth.token }
  );
}

function trackPageErrors(page, label, offlineController) {
  page.on('pageerror', (err) => {
    collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text() || '';
      if (
        offlineController.allowNetworkErrors &&
        /Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|NetworkError|fetch/i.test(txt)
      ) {
        return;
      }
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });
}

async function openAuthenticatedOfflineCapablePage(browser, authSession, label) {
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
    ({ session, acc, devId }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      try {
        Object.defineProperty(Navigator.prototype, 'onLine', {
          configurable: true,
          get: () => {
            try {
              return sessionStorage.getItem('__pw_offline') !== '1';
            } catch {
              return true;
            }
          },
        });
      } catch {}
      if (devId) {
        localStorage.setItem('fs_device_id', devId);
      }
      if (!sessionStorage.getItem('__pw70_seeded')) {
        sessionStorage.setItem('__pw70_seeded', '1');
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
        localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        localStorage.setItem('fairshare_active_tab_v1', 'FEED');
        localStorage.setItem('fairshare_contacts_view_tab_v3', 'CONTACTS');
      }
    },
    {
      session: { user: userObj, token: authSession.token },
      acc: userAcc,
      devId: authSession.deviceId || 'pw_off70_dev1',
    }
  );

  const staticAssetCache = new Map();
  const offlineController = { isOffline: false, allowNetworkErrors: false };

  await context.route('**/*', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    const isApi = urlStr.includes('/api/');

    if (offlineController.isOffline) {
      if (isApi) {
        await route.abort('internetdisconnected');
        return;
      }
      if (req.method() === 'GET') {
        const cached = staticAssetCache.get(urlStr);
        if (cached) {
          await route.fulfill({
            status: cached.status,
            headers: cached.headers,
            body: cached.body,
          });
          return;
        }
      }
      await route.abort('internetdisconnected');
      return;
    }

    if (!isApi && req.method() === 'GET' && urlStr.startsWith(BASE_URL)) {
      try {
        const resp = await route.fetch();
        const body = await resp.body();
        const headers = { ...resp.headers() };
        delete headers['content-encoding'];
        delete headers['content-length'];
        if (resp.status() === 200) {
          staticAssetCache.set(urlStr, { status: resp.status(), headers, body });
        }
        await route.fulfill({ status: resp.status(), headers, body });
        return;
      } catch {}
    }
    await route.continue();
  });

  const page = await context.newPage();
  trackPageErrors(page, label, offlineController);

  const initRestorePromise = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await initRestorePromise;
  await page.waitForTimeout(200);

  const setOfflineMode = async (goOffline) => {
    if (goOffline) {
      offlineController.isOffline = true;
      offlineController.allowNetworkErrors = true;
      await page.evaluate(() => {
        sessionStorage.setItem('__pw_offline', '1');
        window.dispatchEvent(new Event('offline'));
      });
      await page.getByText(/طلبات الأصدقاء متوقفة مؤقتاً|وضع عدم الاتصال/).first().waitFor({ state: 'visible', timeout: 6000 });
    } else {
      offlineController.isOffline = false;
      await page.evaluate(() => {
        sessionStorage.removeItem('__pw_offline');
        window.dispatchEvent(new Event('online'));
      });
      await page.waitForTimeout(200);
      offlineController.allowNetworkErrors = false;
    }
  };

  return { context, page, setOfflineMode, offlineController };
}

async function waitForAuthenticatedShell(page) {
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
}

async function clickDesktopTab(page, nameRegex) {
  await page.locator('aside').getByRole('button', { name: nameRegex }).first().click();
  if (nameRegex.source.includes('سجل المعاملات')) {
    await page.getByPlaceholder('ابحث بالاسم أو الملاحظة أو التصنيف...').waitFor({ state: 'visible', timeout: 8000 });
  } else if (nameRegex.source.includes('الأشخاص')) {
    await page.locator('header div.rounded-2xl', { hasText: 'محفظتك' }).first().waitFor({ state: 'visible', timeout: 8000 });
  }
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
}

async function getDisplayedHeaderBalances(page) {
  const walletCard = page.locator('header div.rounded-2xl', { hasText: 'محفظتك' }).first();
  if (!(await walletCard.isVisible().catch(() => false))) {
    await clickDesktopTab(page, /الأشخاص والأرصدة/);
  }
  const netCard = page.locator('header div.rounded-2xl', { hasText: 'صافي الديون المعلقة مع الناس' }).first();
  await walletCard.waitFor({ state: 'visible', timeout: 10000 });
  const walletCash = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
  const netDebt = parseNumText(await netCard.locator('span.text-2xl').first().textContent());
  const youOwe = Math.abs(parseNumText(await netCard.locator('div', { hasText: 'عليك (أخذت منهم):' }).last().textContent()));
  const owedToYou = Math.abs(parseNumText(await netCard.locator('div', { hasText: 'لك (أعطيتهم):' }).last().textContent()));
  return { walletCash, netDebt, youOwe, owedToYou };
}

async function triggerAndWaitApi(page, urlPart, triggerFn, opts = {}) {
  const expectedStatuses = opts.statuses || [200, 201];
  const respPromise = page.waitForResponse(
    (r) => r.url().includes(urlPart) && (opts.anyStatus || expectedStatuses.includes(r.status())),
    { timeout: opts.timeout || 15000 }
  );
  await triggerFn();
  return respPromise;
}

const ONLINE_STABILITY_ROUNDS = Number(process.env.PW_STABILITY_ROUNDS || 6);
const ONLINE_STABILITY_INTERVAL_MS = Number(process.env.PW_STABILITY_INTERVAL_MS || 2500);

/**
 * Runs REAL Chromium `page.reload()` calls in sequence, verifying UI DOM & assertions after EACH reload.
 * When `isOnline` is true, runs 6 reloads spaced every 2.5s (15 seconds total) and compares every round against
 * Round-1 baseline for: UI wallet/owed/iOwe, server txCount/settledCount/archived counts/remainingSum,
 * per-contact net balances, friends/friend-requests, and notifications.
 */
async function verifyBrowserReloads3x(page, phaseLabel, isOnline, verifyRoundFn, authSession = null) {
  const totalRounds = isOnline ? ONLINE_STABILITY_ROUNDS : 3;
  let baseline = null;

  for (let round = 1; round <= totalRounds; round++) {
    if (isOnline && round > 1) {
      await page.waitForTimeout(ONLINE_STABILITY_INTERVAL_MS);
    }
    const restoreWait = isOnline
      ? page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null)
      : Promise.resolve(null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedShell(page);
    await restoreWait;
    await page.waitForTimeout(220);

    let srv = null;
    if (isOnline && authSession) {
      const bal = await getDisplayedHeaderBalances(page);
      const [restRes, frRes, notifRes] = await Promise.all([
        restoreLedger(authSession),
        apiReq(
          `/api/friends/requests?username=${encodeURIComponent(authSession.user.username)}&userId=${encodeURIComponent(authSession.user.id)}`,
          'GET',
          null,
          { token: authSession.token }
        ),
        apiReq(
          `/api/notifications?username=${encodeURIComponent(authSession.user.username)}`,
          'GET',
          null,
          { token: authSession.token }
        ),
      ]);
      srv = restRes;
      assert(frRes.status === 200 && notifRes.status === 200, `${phaseLabel} #${round}: friends/notifs endpoints ok`);
      const txs = srv.body?.transactions || [];
      const contacts = srv.body?.contacts || [];
      let remainingSum = 0;
      const contactRemMap = new Map();
      for (const tx of txs) {
        if (!tx.settled && tx.status !== 'REJECTED') {
          const rem = Number(tx.remainingAmount ?? tx.originalAmount ?? Math.abs(tx.signedAmount || 0));
          remainingSum += rem;
          const ck = String(tx.contactId || tx.contactName || '');
          const sign = Number(tx.signedAmount || 0) >= 0 ? 1 : -1;
          contactRemMap.set(ck, round2((contactRemMap.get(ck) || 0) + sign * rem));
        }
      }
      const perContactDigest = contacts
        .map((c) => `${c.id}:${round2(contactRemMap.get(String(c.id)) ?? Number(c.netBalanceUSD || 0))}:${Boolean(c.isArchived)}`)
        .sort();
      const friendsDigest = (frRes.body?.friends || [])
        .map((f) => String(typeof f === 'string' ? f : f.username || f.id).toLowerCase())
        .sort();
      const pendingReqDigest = [
        ...(frRes.body?.incoming || []).map((x) => `in:${x.id}:${x.status}`),
        ...(frRes.body?.outgoing || []).map((x) => `out:${x.id}:${x.status}`),
      ].sort();
      const notifDigest = (notifRes.body?.notifications || []).map((n) => `${n.id}:${Boolean(n.read)}`).sort();

      const snap = {
        walletCash: bal.walletCash,
        owedToYou: bal.owedToYou,
        youOwe: bal.youOwe,
        txCount: txs.length,
        settledCount: txs.filter((t) => Boolean(t.settled)).length,
        archivedContacts: contacts.filter((c) => Boolean(c.isArchived)).length,
        archivedTxs: txs.filter((t) => Boolean(t.isArchived)).length,
        remainingSum: round2(remainingSum),
        perContactDigest: JSON.stringify(perContactDigest),
        friendsDigest: JSON.stringify(friendsDigest),
        pendingReqDigest: JSON.stringify(pendingReqDigest),
        notifDigest: JSON.stringify(notifDigest),
      };

      if (!baseline) {
        baseline = snap;
      } else {
        assert(Math.abs(snap.walletCash - baseline.walletCash) <= 0.01, `${phaseLabel} #${round}: UI wallet stable (${snap.walletCash} === ${baseline.walletCash})`);
        assert(Math.abs(snap.owedToYou - baseline.owedToYou) <= 0.01, `${phaseLabel} #${round}: UI owed stable (${snap.owedToYou} === ${baseline.owedToYou})`);
        assert(Math.abs(snap.youOwe - baseline.youOwe) <= 0.01, `${phaseLabel} #${round}: UI iOwe stable (${snap.youOwe} === ${baseline.youOwe})`);
        assert(snap.txCount === baseline.txCount, `${phaseLabel} #${round}: txCount stable (${snap.txCount})`);
        assert(snap.settledCount === baseline.settledCount, `${phaseLabel} #${round}: settledCount stable`);
        assert(snap.archivedContacts === baseline.archivedContacts, `${phaseLabel} #${round}: archivedContacts stable`);
        assert(snap.archivedTxs === baseline.archivedTxs, `${phaseLabel} #${round}: archivedTxs stable`);
        assert(Math.abs(snap.remainingSum - baseline.remainingSum) <= 0.02, `${phaseLabel} #${round}: remainingSum stable (${snap.remainingSum})`);
        assert(snap.perContactDigest === baseline.perContactDigest, `${phaseLabel} #${round}: per-contact balances stable`);
        assert(snap.friendsDigest === baseline.friendsDigest, `${phaseLabel} #${round}: friends list stable`);
        assert(snap.pendingReqDigest === baseline.pendingReqDigest, `${phaseLabel} #${round}: pending friend requests stable`);
        assert(snap.notifDigest === baseline.notifDigest, `${phaseLabel} #${round}: notifications stable`);
      }
    }

    await verifyRoundFn(round, srv);
  }
  console.log(greenText(`✅ [PW-OFFLINE-70 RELOAD-${totalRounds}X PASS]: ${phaseLabel} (${totalRounds}/${totalRounds} real browser reloads stable)`));
}

async function enqueueBatchInBrowserVault(page, userId, items, seedContacts, nextWalletCash) {
  await page.evaluate(
    async ({ uid, batchItems, contactsList, walletVal }) => {
      const { storageService } = await import('/src/services/storageService.ts');
      const existingTxs = storageService.getTransactions(uid, 'ONLINE');
      const existingContacts = storageService.getContacts(uid, 'ONLINE');
      const contactById = new Map(existingContacts.map((c) => [c.id, c]));
      for (const c of contactsList) {
        if (!contactById.has(c.id)) contactById.set(c.id, c);
      }
      const addedTxs = [];
      for (const it of batchItems) {
        storageService.enqueueOfflineDirectOp({
          opId: it.opId,
          userId: uid,
          accountId: uid,
          createdAt: it.transaction.date,
          transaction: it.transaction,
          ...(it.localContact ? { localContact: it.localContact } : {}),
        });
        addedTxs.push(it.transaction);
      }
      storageService.saveContacts(Array.from(contactById.values()), uid, 'ONLINE');
      storageService.saveTransactions([...addedTxs, ...existingTxs], uid, 'ONLINE');
      storageService.saveWalletCash(walletVal, uid, 'ONLINE');
    },
    { uid: userId, batchItems: items, contactsList: seedContacts, walletVal: nextWalletCash }
  );
}

/**
 * Adds 3 accepted bilateral friend transactions (A->B 30, A->B 40, B->A 20)
 * Net owner impact: -50 cash, +50 owedToOwner.
 */
async function add3BilateralFriendTxs(owner, friend, tag) {
  const baseMs = Date.now() - 60_000;
  const ids = [];

  const sendAndConfirm = async (sender, receiver, id, amt, offsetMs) => {
    const cr = await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: sender.user.id,
        senderUsername: sender.user.username,
        senderName: sender.user.name,
        targetUsername: receiver.user.username,
        transaction: {
          id,
          contactName: receiver.user.username,
          originalAmount: amt,
          signedAmount: -amt,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          mode: 'ONLINE',
          date: new Date(baseMs + offsetMs).toISOString(),
        },
      },
      { token: sender.token, bypassCooldown: true }
    );
    assert(cr.status < 400, `Created bilateral friend tx ${id}`);
    const cf = await apiReq(
      '/api/transactions/respond-online',
      'POST',
      {
        responderUsername: receiver.user.username,
        senderUsername: sender.user.username,
        actionType: 'CONFIRM',
        transactionId: id,
      },
      { token: receiver.token, bypassCooldown: true }
    );
    assert(cf.status === 200 && cf.body?.success, `Confirmed bilateral friend tx ${id}`);
    ids.push(id);
  };

  await sendAndConfirm(owner, friend, `pw_fr1_${tag}`, 30, 0);
  await sendAndConfirm(owner, friend, `pw_fr2_${tag}`, 40, 10_000);
  await sendAndConfirm(friend, owner, `pw_fr3_${tag}`, 20, 20_000);
  // Gross header impact: owedToYou +70 (30+40), youOwe +20, cash -50 (net owed +50)
  return { friendTxIds: ids, walletDelta: -50, owedToOwnerDelta: 70, iOweDelta: 20 };
}

/**
 * Adds +3 Online Direct transactions directly via UI QuickInputModal:
 * - Expense 12 (-12 cash)
 * - Income 25 (+25 cash)
 * - Direct Lend 18 (-18 cash, +18 owedToOwner)
 * Net impact: -5 walletCash, +18 owedToOwner
 */
async function add3OnlineDirectTxsViaUI(page, tag) {
  for (const spec of [
    { type: 'EXPENSE', amt: '12', note: `OnlineMix_Exp12_${tag}` },
    { type: 'INCOME', amt: '25', note: `OnlineMix_Inc25_${tag}` },
    { type: 'LEND', amt: '18', note: `OnlineMix_Lend18_${tag}`, contact: `OnlineMix_Peer_${tag}` },
  ]) {
    await openDesktopQuickInput(page);
    const form = page.locator('form').last();
    if (spec.type === 'LEND') {
      await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
      const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
      await cIn.fill(spec.contact);
      await cIn.locator('xpath=following-sibling::button[1]').click();
      await form.getByRole('button', { name: 'دين لك', exact: true }).click();
    } else {
      await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
      await form.getByRole('button', { name: spec.type === 'INCOME' ? 'عوائد' : 'مصاريف', exact: true }).click();
      await form.getByRole('button', { name: spec.type === 'INCOME' ? /عائد شخصي مباشر/ : /مصروف شخصي مباشر/ }).click();
      await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
    }
    await form.getByPlaceholder('0.00').fill(spec.amt);
    await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
    await triggerAndWaitApi(page, '/api/transactions/create-direct', () => form.locator('button[type="submit"]').click());
    await page.waitForTimeout(120);
  }
  return {
    walletDelta: -5,
    owedToOwnerDelta: 18,
    markerText: `OnlineMix_Exp12_${tag}`,
  };
}

async function applyMixIfRequested(page, owner, friend, tag) {
  if (!friend) {
    return { walletDelta: 0, owedToOwnerDelta: 0, iOweDelta: 0, markerText: null };
  }
  const frRes = await add3BilateralFriendTxs(owner, friend, tag);
  const odRes = await add3OnlineDirectTxsViaUI(page, tag);
  return {
    walletDelta: round2(frRes.walletDelta + odRes.walletDelta), // -55
    owedToOwnerDelta: round2(frRes.owedToOwnerDelta + odRes.owedToOwnerDelta), // +88 (30+40+18)
    iOweDelta: round2(frRes.iOweDelta), // +20
    markerText: odRes.markerText,
  };
}

function buildDirectTxItem(id, kind, amt, opts = {}) {
  const txIso = opts.dateIso || new Date().toISOString();
  const futureDue = new Date(Date.now() + 7 * 86_400_000).toISOString();
  if (kind === 'INCOME' || kind === 'DATED_INCOME') {
    const isDated = kind === 'DATED_INCOME';
    return {
      opId: id,
      transaction: {
        id,
        contactId: 'c-cashflow',
        contactName: isDated ? 'عائد بأجل' : 'عائد مباشر',
        signedAmount: amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Salary & Bonus',
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: false,
        ...(isDated ? { dueDate: futureDue, remainingAmount: amt } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: !isDated,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: opts.note || `دخل ${id}`,
      },
    };
  }
  if (kind === 'EXPENSE' || kind === 'DATED_EXPENSE') {
    const isDated = kind === 'DATED_EXPENSE';
    return {
      opId: id,
      transaction: {
        id,
        contactId: 'c-cashflow',
        contactName: isDated ? 'مصروف بأجل' : 'مصروف مباشر',
        signedAmount: -amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Groceries',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: false,
        ...(isDated ? { dueDate: futureDue, remainingAmount: amt } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: !isDated,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: opts.note || `مصروف ${id}`,
      },
    };
  }
  const c = opts.contact;
  if (kind === 'LEND' || kind === 'DATED_LEND') {
    const isDated = kind === 'DATED_LEND';
    return {
      opId: id,
      localContact: c,
      transaction: {
        id,
        contactId: c.id,
        contactName: c.name,
        signedAmount: -amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        isDirectCashflow: false,
        isRequestCashflow: false,
        ...(isDated ? { dueDate: futureDue } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: opts.note || (isDated ? `دين لك بأجل ${id}` : `دين لك ${id}`),
      },
    };
  }
  const isDatedBorrow = kind === 'DATED_BORROW';
  return {
    opId: id,
    localContact: c,
    transaction: {
      id,
      contactId: c.id,
      contactName: c.name,
      signedAmount: amt,
      originalAmount: amt,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'THEY_GAVE_YOU',
      isDirectDebt: true,
      isDirectCashflow: false,
      isRequestCashflow: false,
      ...(isDatedBorrow ? { dueDate: futureDue } : {}),
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
      remainingAmount: amt,
      date: txIso,
      createdAt: txIso,
      updatedAt: txIso,
      offlinePendingSync: true,
      note: opts.note || (isDatedBorrow ? `دين عليك بأجل ${id}` : `دين عليك ${id}`),
    },
  };
}

async function createUiDirectExpenseOffline(page, amt, note) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
  await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
  await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
  await form.getByPlaceholder('0.00').fill(String(amt));
  await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
  await form.getByPlaceholder(/حساب العشاء/).fill(note);
  await form.locator('button[type="submit"]').click();
  await page.waitForTimeout(150);
}

async function createUiDirectDebtOffline(page, contactName, amt, note, flowLabel = 'دين لك') {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
  const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
  await cIn.fill(contactName);
  await cIn.locator('xpath=following-sibling::button[1]').click();
  await form.getByRole('button', { name: flowLabel, exact: true }).click();
  await form.getByPlaceholder('0.00').fill(String(amt));
  await form.getByPlaceholder(/حساب العشاء/).fill(note);
  await form.locator('button[type="submit"]').click();
  await page.waitForTimeout(180);
}

async function ensureTxCardExpanded(card) {
  const actionBtn = card.getByRole('button', { name: /تعديل المعاملة|تأكيد السداد|حذف المعاملة|إلغاء وحذف/ }).first();
  if ((await actionBtn.count()) === 0) {
    await card.locator('> div').first().click();
    await actionBtn.waitFor({ state: 'visible', timeout: 6000 });
  }
}

async function editDirectTxThreeTimesUI(page, noteText, endpointPath, values) {
  await clickDesktopTab(page, /سجل المعاملات/);
  for (const v of values) {
    const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await ensureTxCardExpanded(card);
    await card.getByRole('button', { name: 'تعديل المعاملة' }).first().click();
    const modal = page.locator('div.fixed.inset-0').last();
    await modal.locator('input[inputmode="decimal"]').fill(String(v));
    await triggerAndWaitApi(page, endpointPath, () => modal.locator('button[type="submit"]').click());
    await page.waitForTimeout(220);
  }
}

async function settleDirectDebtPartiallyThenFullyUI(page, noteText, partAmt, remAmt) {
  await clickDesktopTab(page, /سجل المعاملات/);
  for (const payAmt of [partAmt, remAmt]) {
    const debtCard = page.locator('div.rounded-2xl', { hasText: noteText }).first();
    await debtCard.waitFor({ state: 'visible', timeout: 8000 });
    await ensureTxCardExpanded(debtCard);
    await debtCard.getByRole('button', { name: 'تأكيد السداد' }).first().click();
    const settleDialog = page.locator('div.fixed.z-50', { hasText: 'تأكيد السداد' }).last();
    await settleDialog.locator('input[type="number"], input[inputmode="decimal"]').first().fill(String(payAmt));
    await triggerAndWaitApi(page, '/api/transactions/settle-direct', () =>
      settleDialog.getByRole('button', { name: 'تأكيد السداد' }).click()
    );
    await page.waitForTimeout(220);
  }
}

async function deleteDirectTxUI(page, noteText, isOnline) {
  await clickDesktopTab(page, /سجل المعاملات/);
  const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
  await card.waitFor({ state: 'visible', timeout: 8000 });
  await ensureTxCardExpanded(card);
  await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().click();
  const confirmBtn = page.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
  if (isOnline) {
    await triggerAndWaitApi(page, '/api/transactions/delete-direct', () => confirmBtn.click());
  } else {
    await confirmBtn.click();
  }
  await page.waitForTimeout(220);
}

/**
 * Shared Playwright runner covering Scenarios 1..6 + 5-OfflineDelete (with and without +3 friend & +3 direct Mix).
 */
async function runPlaywrightDirectScenario(browser, cfg) {
  const { name, tag, actionMode, withMix } = cfg;
  console.log(boldGreenText(`\n▶ ${name}`));
  const u = nextUid(tag);
  const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, `Alice ${tag}`);
  const bob = withMix
    ? await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, `Bob ${tag}`)
    : null;
  if (bob) {
    await makeFriends(alice, bob);
    await seedWalletCash(bob, 10000);
  }
  await seedWalletCash(alice, 25000);

  const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, name);
  try {
    await setOfflineMode(true);

    // Build 2 real UI offline transactions FIRST: Expense ($50) & Direct Lend ($100)
    // Plus 68 queued batch items stamped slightly in the past so the 2 UI items stay cleanly at the top!
    const expNote = `${tag}_UI_Exp_50`;
    const debtNote = `${tag}_UI_Debt_100`;
    await createUiDirectExpenseOffline(page, '50', expNote);
    await createUiDirectDebtOffline(page, `${tag}_DebtPeer`, '100', debtNote, 'دين لك');

    const peerBatch = {
      id: `c-online-local-${u}-b`,
      name: `${tag}_Batch_Peer`,
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
    };
    const peerBorrowBatch = {
      id: `c-online-local-${u}-bor`,
      name: `${tag}_Batch_BorrowPeer`,
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
    };

    const batch68 = [];
    let batchCashDelta = 0;
    let batchOwedDelta = 0;
    let batchIOweDelta = 0;
    const baseMs = Date.now() - 120 * 60_000;

    for (let i = 3; i <= 70; i++) {
      const amt = round2(10 + (i % 15));
      const kind =
        actionMode === 'CREATE_ONLY'
          ? ['INCOME', 'EXPENSE', 'DATED_INCOME', 'DATED_EXPENSE', 'LEND', 'BORROW', 'DATED_LEND', 'DATED_BORROW'][i % 8]
          : i % 2 === 0
          ? 'EXPENSE'
          : (i % 4 === 1 ? 'DATED_LEND' : 'LEND');
      const dateIso = new Date(baseMs + i * 5000).toISOString();
      if (kind === 'INCOME') batchCashDelta += amt;
      else if (kind === 'EXPENSE') batchCashDelta -= amt;
      else if (kind === 'DATED_INCOME') batchOwedDelta += amt;
      else if (kind === 'DATED_EXPENSE') batchIOweDelta += amt;
      else if (kind === 'LEND' || kind === 'DATED_LEND') {
        batchCashDelta -= amt;
        batchOwedDelta += amt;
      } else if (kind === 'BORROW' || kind === 'DATED_BORROW') {
        batchCashDelta += amt;
        batchIOweDelta += amt;
      }
      batch68.push(
        buildDirectTxItem(`tx-${tag}-${u}-${i}`, kind, amt, {
          dateIso,
          contact: (kind === 'LEND' || kind === 'DATED_LEND') ? peerBatch : (kind === 'BORROW' || kind === 'DATED_BORROW') ? peerBorrowBatch : undefined,
          note: `${tag}_Batch_${i}`,
        })
      );
    }

    let expectedCash = round2(25000 - 50 - 100 + batchCashDelta);
    let expectedOwed = round2(100 + batchOwedDelta);
    let expectedIOwe = round2(batchIOweDelta);

    await enqueueBatchInBrowserVault(page, alice.user.id, batch68, [peerBatch, peerBorrowBatch], expectedCash);

    // STRICT 3x Real Browser Reloads BEFORE restoring internet
    await verifyBrowserReloads3x(page, `${name} Pre-Reconnect Offline (70 txs)`, false, async (round) => {
      await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
      const bal = await getDisplayedHeaderBalances(page);
      assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Offline #${round}: wallet=${bal.walletCash}`);
      assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Offline #${round}: owed=${bal.owedToYou}`);
      assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Offline #${round}: iOwe=${bal.youOwe}`);
      await clickDesktopTab(page, /سجل المعاملات/);
      await page.getByText(expNote).first().waitFor({ state: 'visible', timeout: 6000 });
      await page.getByText(debtNote).first().waitFor({ state: 'visible', timeout: 6000 });
    });

    let expectedSyncCount = 70;
    if (actionMode === 'OFFLINE_DELETE') {
      // Delete the UI offline Expense ($50) via real UI while STILL offline -> wallet +50, queue -> 69
      await deleteDirectTxUI(page, expNote, false);
      expectedCash = round2(expectedCash + 50);

      // Also delete 34 more batch items in offline outbox while STILL offline -> queue -> 35 remaining
      const delItems = batch68.slice(0, 34);
      let delCashReverse = 0;
      let delOwedReverse = 0;
      for (const di of delItems) {
        delCashReverse -= Number(di.transaction.signedAmount || 0);
        if (di.transaction.isDirectDebt && Number(di.transaction.signedAmount) < 0) {
          delOwedReverse += Number(di.transaction.originalAmount || 0);
        }
      }
      expectedCash = round2(expectedCash + delCashReverse);
      expectedOwed = round2(expectedOwed - delOwedReverse);
      expectedSyncCount = 35;

      await page.evaluate(
        async ({ uid, delIds, nextCash }) => {
          const { storageService } = await import('/src/services/storageService.ts');
          const idSet = new Set(delIds);
          storageService.removeOfflineDirectOps(uid, delIds);
          for (const id of delIds) storageService.trackDeletedTransactionKey(id, uid);
          const kept = storageService.getTransactions(uid, 'ONLINE').filter((t) => !idSet.has(t.id));
          storageService.saveTransactions(kept, uid, 'ONLINE');
          storageService.saveWalletCash(nextCash, uid, 'ONLINE');
        },
        { uid: alice.user.id, delIds: delItems.map((x) => x.opId), nextCash: expectedCash }
      );

      // 3x MORE Real Browser Reloads Offline AFTER Offline Deletion, STILL BEFORE internet restores
      await verifyBrowserReloads3x(page, `${name} Post-OfflineDelete Offline (35 remaining)`, false, async (round) => {
        await page.getByText('بانتظار الإرسال: 35').first().waitFor({ state: 'visible', timeout: 8000 });
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Post-OffDel #${round}: wallet=${bal.walletCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Post-OffDel #${round}: owed=${bal.owedToYou}`);
        await clickDesktopTab(page, /سجل المعاملات/);
        assert((await page.getByText(expNote).count()) === 0, `${name} Post-OffDel #${round}: deleted tx stayed absent`);
      });
    }

    // Restore Internet -> Auto-Flush queued direct operations
    const syncP = page.waitForResponse(
      (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
      { timeout: 25000 }
    );
    await setOfflineMode(false);
    const syncResp = await syncP;
    const syncJson = await syncResp.json();
    assert(
      syncJson.appliedCount === expectedSyncCount && syncJson.rejectedCount === 0,
      `${name}: Server applied exact ${expectedSyncCount} queued txs`
    );

    // Immediate post-reconnect stability check (BEFORE mix/edits/settles/deletes)
    const immediateBal = await getDisplayedHeaderBalances(page);
    assert(Math.abs(immediateBal.walletCash - expectedCash) <= 0.05, `${name} Immediate Reconnect: wallet=${immediateBal.walletCash} === ${expectedCash}`);
    assert(Math.abs(immediateBal.owedToYou - expectedOwed) <= 0.05, `${name} Immediate Reconnect: owed=${immediateBal.owedToYou} === ${expectedOwed}`);
    assert(Math.abs(immediateBal.youOwe - expectedIOwe) <= 0.05, `${name} Immediate Reconnect: iOwe=${immediateBal.youOwe} === ${expectedIOwe}`);

    // Optional +3 Bilateral Friend & +3 Online Direct Mix
    const mixRes = await applyMixIfRequested(page, alice, bob, `${tag}_${u}`);
    expectedCash = round2(expectedCash + mixRes.walletDelta);
    expectedOwed = round2(expectedOwed + mixRes.owedToOwnerDelta);
    expectedIOwe = round2(expectedIOwe + mixRes.iOweDelta);

    // Unified 15s (6x2.5s) Stability Check AFTER Sync + Mix
    const postSyncExpectedCount = expectedSyncCount + (bob ? 6 : 0);
    await verifyBrowserReloads3x(
      page,
      `${name} Post-Sync${bob ? '+Mix' : ''} 15s Stability`,
      true,
      async (round, srv) => {
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Sync #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Sync #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
        assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Sync #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);
        assert((await page.getByText(/بانتظار الإرسال:/).count()) === 0, `${name} Sync #${round}: Queue cleared`);
        if (mixRes.markerText) {
          await clickDesktopTab(page, /سجل المعاملات/);
          await page.getByText(mixRes.markerText).first().waitFor({ state: 'visible', timeout: 8000 });
        }
        assert((srv?.body?.transactions || []).length === postSyncExpectedCount, `${name} Sync #${round}: Server tx count=${(srv?.body?.transactions || []).length} === ${postSyncExpectedCount}`);
        if (bob && round === 1) {
          const bobSrv = await restoreLedger(bob);
          assert((bobSrv.body?.transactions || []).length === 3, `${name} Sync #${round}: Friend ledger isolated (3 txs)`);
        }
      },
      alice
    );

    // Post-Reconnect Scenario Actions via Real UI (with 15s stability check after EACH batched phase!)
    let deletedSettledDebt = false;
    let deletedExp = false;

    if (actionMode === 'EDIT_3X' || actionMode === 'EDIT_PARTIAL_FULL' || actionMode === 'EDIT_SETTLE_DELETE') {
      // Edit 3x (>2 edits): UI expense 50 -> 70 -> 60 -> 65 (net -15 cash) & direct debt 100 -> 130 -> 120 -> 125 (net -25 cash, +25 owed)
      await editDirectTxThreeTimesUI(page, expNote, '/api/transactions/edit-direct', ['70', '60', '65']);
      expectedCash = round2(expectedCash - 15);
      await editDirectTxThreeTimesUI(page, debtNote, '/api/transactions/modify-debt', ['130', '120', '125']);
      expectedCash = round2(expectedCash - 25);
      expectedOwed = round2(expectedOwed + 25);

      await verifyBrowserReloads3x(
        page,
        `${name} Post-Edit-3x 15s Stability`,
        true,
        async (round, srv) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Edit3x #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Edit3x #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Edit3x #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);
          assert((srv?.body?.transactions || []).length === postSyncExpectedCount, `${name} Edit3x #${round}: Server tx count=${postSyncExpectedCount}`);
        },
        alice
      );
    }

    if (actionMode === 'EDIT_PARTIAL_FULL' || actionMode === 'SETTLE_ONLY' || actionMode === 'EDIT_SETTLE_DELETE') {
      if (actionMode === 'EDIT_PARTIAL_FULL' || actionMode === 'EDIT_SETTLE_DELETE') {
        await settleDirectDebtPartiallyThenFullyUI(page, debtNote, '55', '70');
        expectedCash = round2(expectedCash + 125);
        expectedOwed = round2(expectedOwed - 125);
      } else {
        await settleDirectDebtPartiallyThenFullyUI(page, debtNote, '40', '60');
        expectedCash = round2(expectedCash + 100);
        expectedOwed = round2(expectedOwed - 100);
      }

      await verifyBrowserReloads3x(
        page,
        `${name} Post-Partial&Full-Settle 15s Stability`,
        true,
        async (round, srv) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Settle #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Settle #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Settle #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);
          assert((srv?.body?.transactions || []).length === postSyncExpectedCount, `${name} Settle #${round}: Server tx count=${postSyncExpectedCount}`);
        },
        alice
      );
    }

    if (actionMode === 'DELETE_ONLY' || actionMode === 'EDIT_SETTLE_DELETE') {
      if (actionMode === 'DELETE_ONLY') {
        // Unsettled delete reverts cash & owed balances cleanly
        await deleteDirectTxUI(page, expNote, true);
        expectedCash = round2(expectedCash + 50);
        deletedExp = true;

        await deleteDirectTxUI(page, debtNote, true);
        expectedCash = round2(expectedCash + 100);
        expectedOwed = round2(expectedOwed - 100);
        deletedSettledDebt = true;
      } else {
        // Deleting settled debt MUST produce ZERO fake cash; deleting 65 expense refunds +65
        await deleteDirectTxUI(page, expNote, true);
        expectedCash = round2(expectedCash + 65);
        deletedExp = true;

        await deleteDirectTxUI(page, debtNote, true);
        deletedSettledDebt = true;
      }

      const expectedServerCount =
        expectedSyncCount +
        (bob ? 6 : 0) -
        (deletedExp ? 1 : 0) -
        (deletedSettledDebt ? 1 : 0);

      await verifyBrowserReloads3x(
        page,
        `${name} Post-Delete 15s Stability`,
        true,
        async (round, srv) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Delete #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Delete #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Delete #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);

          await clickDesktopTab(page, /سجل المعاملات/);
          assert((await page.getByText(expNote).count()) === 0, `${name} #${round}: Deleted exp stayed gone`);
          assert((await page.getByText(debtNote).count()) === 0, `${name} #${round}: Deleted debt stayed gone`);
          if (mixRes.markerText) {
            await page.getByText(mixRes.markerText).first().waitFor({ state: 'visible', timeout: 8000 });
          }

          assert(
            (srv?.body?.transactions || []).length === expectedServerCount,
            `${name} Delete #${round}: Server tx count=${(srv?.body?.transactions || []).length} === ${expectedServerCount}`
          );
          if (bob && round === 1) {
            const bobSrv = await restoreLedger(bob);
            assert((bobSrv.body?.transactions || []).length === 3, `${name} Delete #${round}: Friend ledger isolated (3 txs)`);
          }
        },
        alice
      );
    }
  } finally {
    await context.close();
  }
}

/**
 * Shared Playwright runner covering Scenario 7 (70 Local Contacts + 70 Debts + Lifecycle + Archive x2 + Restore + Delete variants)
 */
async function runPlaywright70ContactsScenario(browser, cfg) {
  const { name, tag, variant, withMix } = cfg;
  console.log(boldGreenText(`\n▶ ${name}`));
  const u = nextUid(tag);
  const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, `Alice ${tag}`);
  const bob = withMix
    ? await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, `Bob ${tag}`)
    : null;
  if (bob) {
    await makeFriends(alice, bob);
    await seedWalletCash(bob, 10000);
  }
  await seedWalletCash(alice, 30000);

  const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, name);
  try {
    await setOfflineMode(true);

    // Create Contact #1 + Debt ($100) via real UI while OFFLINE
    const c1Name = `${tag}_UI_Contact_1`;
    const c1DebtNote = `${tag}_UI_Debt_1`;
    await createUiDirectDebtOffline(page, c1Name, '100', c1DebtNote, 'دين لك');

    // Queue 69 distinct local contacts + 69 debts in the past (total = 70 contacts & 70 debts)
    const extraContacts = [];
    const batch69 = [];
    let extraCash = 0;
    let extraOwed = 0;
    const baseMs = Date.now() - 90 * 60_000;
    for (let i = 2; i <= 70; i++) {
      const cObj = {
        id: `c-online-local-${u}-c${i}`,
        name: `${tag}_Contact_${i}`,
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        offlinePendingSync: true,
        createdAt: new Date(baseMs + i * 2000).toISOString(),
      };
      extraContacts.push(cObj);
      const amt = 20;
      extraCash -= amt;
      extraOwed += amt;
      batch69.push(
        buildDirectTxItem(`tx-${tag}-${u}-${i}`, i % 2 === 0 ? 'DATED_LEND' : 'LEND', amt, {
          dateIso: new Date(baseMs + i * 2000).toISOString(),
          contact: cObj,
          note: `${tag}_BatchDebt_${i}`,
        })
      );
    }

    let expectedCash = round2(30000 - 100 + extraCash);
    let expectedOwed = round2(100 + extraOwed);
    await enqueueBatchInBrowserVault(page, alice.user.id, batch69, extraContacts, expectedCash);

    // STRICT 3x Real Browser Reloads OFFLINE BEFORE restoring internet
    await verifyBrowserReloads3x(page, `${name} Pre-Reconnect Offline (70 contacts + 70 debts)`, false, async (round) => {
      await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
      const bal = await getDisplayedHeaderBalances(page);
      assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Offline #${round}: wallet=${bal.walletCash}`);
      assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Offline #${round}: owed=${bal.owedToYou}`);
      await clickDesktopTab(page, /الأشخاص والأرصدة/);
      await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      await page.getByText(c1Name).first().waitFor({ state: 'visible', timeout: 6000 });
      await page.getByText(`${tag}_Contact_70`).first().waitFor({ state: 'visible', timeout: 6000 });
    });

    let expectedSyncCount = 70;
    let offlineContactDeleted = false;
    if (variant === 'OFFLINE_DELETE_CONTACT_DEBT') {
      // Verify active-debt offline contacts cannot be archived or deleted before clearing debts
      await clickDesktopTab(page, /الأشخاص والأرصدة/);
      await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const c2Card = page.locator('div.rounded-2xl', { hasText: `${tag}_Contact_2` }).first();
      await c2Card.waitFor({ state: 'visible', timeout: 6000 });
      await c2Card.locator('h4').first().click();
      assert((await c2Card.getByRole('button', { name: /أرشفة/ }).count()) === 0, `${name}: Offline Archive blocked while debt active`);
      assert((await c2Card.getByRole('button', { name: 'حذف' }).count()) === 0, `${name}: Offline Delete blocked while debt active`);

      // Delete the offline contact debt c1DebtNote via UI WHILE STILL OFFLINE
      await deleteDirectTxUI(page, c1DebtNote, false);
      expectedCash = round2(expectedCash + 100);
      expectedOwed = round2(expectedOwed - 100);
      expectedSyncCount = 69;

      // Now delete the emptied unsynced offline-only local contact c1Name via real UI WHILE STILL OFFLINE
      await clickDesktopTab(page, /الأشخاص والأرصدة/);
      await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const c1DelCard = page.locator('div.rounded-2xl', { hasText: c1Name }).first();
      await c1DelCard.waitFor({ state: 'visible', timeout: 6000 });
      if ((await c1DelCard.getByRole('button', { name: 'حذف' }).count()) === 0) {
        await c1DelCard.locator('h4').first().click();
      }
      await c1DelCard.getByRole('button', { name: 'حذف' }).click();
      await page.getByRole('button', { name: 'نعم، احذف نهائياً' }).click();
      await c1DelCard.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
      offlineContactDeleted = true;

      // 3x Real Browser Reloads Offline AFTER deleting offline debt + emptied offline contact, STILL BEFORE internet restores
      await verifyBrowserReloads3x(page, `${name} Post-OfflineDelete Offline (69 queued, contact removed)`, false, async (round) => {
        await page.getByText('بانتظار الإرسال: 69').first().waitFor({ state: 'visible', timeout: 8000 });
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} OffDel #${round}: wallet=${bal.walletCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} OffDel #${round}: owed=${bal.owedToYou}`);
        await clickDesktopTab(page, /سجل المعاملات/);
        assert((await page.getByText(c1DebtNote).count()) === 0, `${name} OffDel #${round}: offline deleted debt stayed gone`);
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} OffDel #${round}: offline deleted contact stayed gone`);
      });
    }

    // Restore Internet -> Auto-Flush
    const syncP = page.waitForResponse(
      (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
      { timeout: 25000 }
    );
    await setOfflineMode(false);
    const sResp = await syncP;
    const sJson = await sResp.json();
    assert(sJson.appliedCount === expectedSyncCount, `${name}: Synced exact ${expectedSyncCount} contact debts cleanly`);

    // Immediate post-reconnect stability check (BEFORE mix/edits/settles/deletes)
    const immediateContactBal = await getDisplayedHeaderBalances(page);
    assert(Math.abs(immediateContactBal.walletCash - expectedCash) <= 0.05, `${name} Immediate Reconnect: wallet=${immediateContactBal.walletCash} === ${expectedCash}`);
    assert(Math.abs(immediateContactBal.owedToYou - expectedOwed) <= 0.05, `${name} Immediate Reconnect: owed=${immediateContactBal.owedToYou} === ${expectedOwed}`);

    // Add +3 Bilateral Friend & +3 Online Direct Mix if configured
    const mixRes = await applyMixIfRequested(page, alice, bob, `${tag}_${u}`);
    expectedCash = round2(expectedCash + mixRes.walletDelta);
    expectedOwed = round2(expectedOwed + mixRes.owedToOwnerDelta);
    const expectedIOwe = round2(mixRes.iOweDelta);

    let expectedFinalTxCount = expectedSyncCount + (bob ? 6 : 0);
    let contactShouldStayAbsent = offlineContactDeleted;
    let debtShouldStayAbsent = variant === 'OFFLINE_DELETE_CONTACT_DEBT';

    // Unified 15s (6x2.5s) Stability Check AFTER Sync + Mix
    await verifyBrowserReloads3x(
      page,
      `${name} Post-Sync${bob ? '+Mix' : ''} 15s Stability`,
      true,
      async (round, srv) => {
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Sync #${round}: wallet=${bal.walletCash} === ${expectedCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Sync #${round}: owed=${bal.owedToYou} === ${expectedOwed}`);
        assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Sync #${round}: iOwe=${bal.youOwe} === ${expectedIOwe}`);
        assert((srv?.body?.transactions || []).length === expectedFinalTxCount, `${name} Sync #${round}: Server txCount=${expectedFinalTxCount}`);
      },
      alice
    );

    if (variant !== 'OFFLINE_DELETE_CONTACT_DEBT') {
      // Edit 3x (>2 edits) on c1DebtNote if configured for this variant (100 -> 130 -> 120 -> 125)
      let settledAmt = 100;
      if (cfg.editBeforeSettle) {
        await editDirectTxThreeTimesUI(page, c1DebtNote, '/api/transactions/modify-debt', ['130', '120', '125']);
        expectedCash = round2(expectedCash - 25);
        expectedOwed = round2(expectedOwed + 25);
        settledAmt = 125;

        await verifyBrowserReloads3x(
          page,
          `${name} Post-Edit-3x 15s Stability`,
          true,
          async (round, srv) => {
            const bal = await getDisplayedHeaderBalances(page);
            assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Edit3x #${round}: wallet=${bal.walletCash}`);
            assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Edit3x #${round}: owed=${bal.owedToYou}`);
            assert((srv?.body?.transactions || []).length === expectedFinalTxCount, `${name} Edit3x #${round}: Server txCount=${expectedFinalTxCount}`);
          },
          alice
        );
      }

      await clickDesktopTab(page, /الأشخاص والأرصدة/);
      await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const c1Card = page.locator('div.rounded-2xl', { hasText: c1Name }).first();
      await c1Card.waitFor({ state: 'visible', timeout: 8000 });
      await c1Card.locator('h4').first().click();
      assert((await c1Card.getByRole('button', { name: /أرشفة/ }).count()) === 0, `${name}: Archive blocked while debt active`);
      assert((await c1Card.getByRole('button', { name: 'حذف' }).count()) === 0, `${name}: Delete blocked while debt active`);

      if (variant === 'DELETE_TX_BEFORE_ARCHIVE') {
        // Delete active debt directly first (brings contact to 0.00 before Archive x2 / Restore -> Delete Contact)
        await deleteDirectTxUI(page, c1DebtNote, true);
        expectedCash = round2(expectedCash + settledAmt);
        expectedOwed = round2(expectedOwed - settledAmt);
        expectedFinalTxCount -= 1;
        debtShouldStayAbsent = true;
      } else if (cfg.settleMode === 'PARTIAL_FULL') {
        // Partial + Full settlement via UI debt card (55 + 70 for 125, or 40 + 60 for 100)
        const partAmt = settledAmt === 125 ? '55' : '40';
        const remAmt = settledAmt === 125 ? '70' : '60';
        await settleDirectDebtPartiallyThenFullyUI(page, c1DebtNote, partAmt, remAmt);
        expectedCash = round2(expectedCash + settledAmt);
        expectedOwed = round2(expectedOwed - settledAmt);
        await page.waitForTimeout(220);
      } else {
        // Settle contact account via UI contact card button
        await c1Card.getByRole('button', { name: /تصفية الحساب/ }).click();
        await triggerAndWaitApi(page, '/api/transactions/settle-direct', () =>
          page.getByRole('button', { name: 'تأكيد السداد' }).click()
        );
        expectedCash = round2(expectedCash + settledAmt);
        expectedOwed = round2(expectedOwed - settledAmt);
        await page.waitForTimeout(220);
      }

      await verifyBrowserReloads3x(
        page,
        `${name} Post-${variant === 'DELETE_TX_BEFORE_ARCHIVE' ? 'PreArchiveDelete' : 'Settle'} 15s Stability`,
        true,
        async (round, srv) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} SettlePhase #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} SettlePhase #${round}: owed=${bal.owedToYou}`);
          assert((srv?.body?.transactions || []).length === expectedFinalTxCount, `${name} SettlePhase #${round}: Server txCount=${expectedFinalTxCount}`);
        },
        alice
      );

      // Archive -> Restore -> Archive -> Restore TWICE via real UI (with 15s 6x2.5s stability checks on BOTH Archive #1/#2 and Restore #1/#2)!
      for (let archRound = 1; archRound <= 2; archRound++) {
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const activeCard = page.locator('div.rounded-2xl', { hasText: c1Name }).first();
        await activeCard.waitFor({ state: 'visible', timeout: 6000 });
        if ((await activeCard.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await activeCard.locator('h4').first().click();
        }
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          activeCard.getByRole('button', { name: /أرشفة/ }).click()
        );
        await activeCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

        await verifyBrowserReloads3x(
          page,
          `${name} Archived #${archRound} 15s Stability`,
          true,
          async (r) => {
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} Arch#${archRound} Reload #${r}: archived contact stays out of active list`);
            await clickDesktopTab(page, /الأرشيف/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.locator('div.rounded-3xl', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
          },
          alice
        );

        await clickDesktopTab(page, /الأرشيف/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const archCard = page.locator('div.rounded-3xl', { hasText: c1Name }).first();
        await archCard.waitFor({ state: 'visible', timeout: 6000 });
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          archCard.getByRole('button', { name: 'استعادة' }).click()
        );
        await archCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

        await verifyBrowserReloads3x(
          page,
          `${name} Restored #${archRound} 15s Stability`,
          true,
          async (r) => {
            await clickDesktopTab(page, /الأرشيف/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            assert((await page.locator('div.rounded-3xl', { hasText: c1Name }).count()) === 0, `${name} Restore#${archRound} Reload #${r}: restored contact stays out of archive`);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.locator('div.rounded-2xl', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
          },
          alice
        );
      }

      if (variant === 'DELETE_TX_ONLY' || variant === 'DELETE_TX_THEN_CONTACT') {
        await deleteDirectTxUI(page, c1DebtNote, true);
        expectedFinalTxCount -= 1;
        debtShouldStayAbsent = true;
      }

      if (variant === 'DELETE_CONTACT' || variant === 'DELETE_TX_THEN_CONTACT' || variant === 'DELETE_TX_BEFORE_ARCHIVE') {
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const delCard = page.locator('div.rounded-2xl', { hasText: c1Name }).first();
        await delCard.waitFor({ state: 'visible', timeout: 6000 });
        if ((await delCard.getByRole('button', { name: 'حذف' }).count()) === 0) {
          await delCard.locator('h4').first().click();
        }
        await delCard.getByRole('button', { name: 'حذف' }).click();
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          page.getByRole('button', { name: 'نعم، احذف نهائياً' }).click()
        );
        await delCard.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
        contactShouldStayAbsent = true;
        if (!debtShouldStayAbsent) {
          expectedFinalTxCount -= 1;
          debtShouldStayAbsent = true;
        }
      }

      // Final 15s (6x2.5s) Stability Check AFTER Post-Restore Deletions
      await verifyBrowserReloads3x(
        page,
        `${name} Post-Delete 15s Stability`,
        true,
        async (round, srv) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Online #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Online #${round}: owed=${bal.owedToYou}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Online #${round}: iOwe=${bal.youOwe}`);

          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          await page.getByText(`${tag}_Contact_70`).first().waitFor({ state: 'visible', timeout: 6000 });
          if (contactShouldStayAbsent) {
            assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} #${round}: Deleted contact stayed absent`);
          } else {
            await page.locator('h4', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
          }

          if (debtShouldStayAbsent) {
            await clickDesktopTab(page, /سجل المعاملات/);
            assert((await page.getByText(c1DebtNote).count()) === 0, `${name} #${round}: Deleted debt stayed absent`);
          }

          assert(
            (srv?.body?.transactions || []).length === expectedFinalTxCount,
            `${name} #${round}: Server tx count=${(srv?.body?.transactions || []).length} === ${expectedFinalTxCount}`
          );
          if (contactShouldStayAbsent) {
            const srvContacts = srv?.body?.contacts || [];
            assert(!srvContacts.some((c) => c?.name === c1Name), `${name} #${round}: Deleted contact stayed absent in server ledger`);
          }
          if (bob && round === 1) {
            const bobRest = await restoreLedger(bob);
            assert((bobRest.body?.transactions || []).length === 3, `${name} #${round}: Friend ledger clean (3 txs)`);
          }
        },
        alice
      );
    }
  } finally {
    await context.close();
  }
}

async function runPlaywrightOffline70Suite() {
  const { spawnedChild } = await ensureTestEnabledServer();
  const browser = await chromium.launch({
    headless: true,
    ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const directScenarios = [
      { id: 'PW-1', tag: 'pw1', name: 'PW-1 (No Mix): 70 Offline Direct Txs + 15s Phase Reloads', actionMode: 'CREATE_ONLY', withMix: false },
      { id: 'PW-1B', tag: 'pw1b', name: 'PW-1B (+3/+3 Mix): 70 Offline Direct Txs + Mix + 15s Phase Reloads', actionMode: 'CREATE_ONLY', withMix: true },
      { id: 'PW-2', tag: 'pw2', name: 'PW-2 (No Mix): 70 Offline Direct -> UI Edit 3x + 15s Phase Reloads', actionMode: 'EDIT_3X', withMix: false },
      { id: 'PW-2B', tag: 'pw2b', name: 'PW-2B (+3/+3 Mix): 70 Offline Direct + Mix -> UI Edit 3x + 15s Phase Reloads', actionMode: 'EDIT_3X', withMix: true },
      { id: 'PW-3', tag: 'pw3', name: 'PW-3 (No Mix): 70 Offline Direct -> Edit 3x -> Partial & Full Settle + 15s Phase Reloads', actionMode: 'EDIT_PARTIAL_FULL', withMix: false },
      { id: 'PW-3B', tag: 'pw3b', name: 'PW-3B (+3/+3 Mix): 70 Offline Direct + Mix -> Edit 3x -> Partial & Full Settle + 15s Phase Reloads', actionMode: 'EDIT_PARTIAL_FULL', withMix: true },
      { id: 'PW-4', tag: 'pw4', name: 'PW-4 (No Mix): 70 Offline Direct -> Partial & Full Settle Only + 15s Phase Reloads', actionMode: 'SETTLE_ONLY', withMix: false },
      { id: 'PW-4B', tag: 'pw4b', name: 'PW-4B (+3/+3 Mix): 70 Offline Direct + Mix -> Partial & Full Settle Only + 15s Phase Reloads', actionMode: 'SETTLE_ONLY', withMix: true },
      { id: 'PW-5', tag: 'pw5', name: 'PW-5 (No Mix): 70 Offline Direct -> UI Delete + 15s Phase Reloads', actionMode: 'DELETE_ONLY', withMix: false },
      { id: 'PW-5B', tag: 'pw5b', name: 'PW-5B (+3/+3 Mix): 70 Offline Direct + Mix -> UI Delete + 15s Phase Reloads', actionMode: 'DELETE_ONLY', withMix: true },
      { id: 'PW-5-OfflineDelete', tag: 'pw5od', name: 'PW-5-OfflineDelete (No Mix): Delete Queued Direct Txs While Still Offline + 15s Phase Reloads', actionMode: 'OFFLINE_DELETE', withMix: false },
      { id: 'PW-5B-OfflineDelete', tag: 'pw5bod', name: 'PW-5B-OfflineDelete (+3/+3 Mix): Delete Queued Direct Txs While Still Offline + Mix + 15s Phase Reloads', actionMode: 'OFFLINE_DELETE', withMix: true },
      { id: 'PW-6', tag: 'pw6', name: 'PW-6 (No Mix): Edit 3x -> Partial/Full Settle -> Delete Settled (Zero Fake Cash) + 15s Phase Reloads', actionMode: 'EDIT_SETTLE_DELETE', withMix: false },
      { id: 'PW-6B', tag: 'pw6b', name: 'PW-6B (+3/+3 Mix): Edit 3x -> Partial/Full Settle -> Delete Settled + Mix + 15s Phase Reloads', actionMode: 'EDIT_SETTLE_DELETE', withMix: true },
    ];

    const contactScenarios = [
      { id: 'PW-7A', tag: 'pw7a', name: 'PW-7A (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete Contact + 15s Phase Reloads', variant: 'DELETE_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7A-Mix', tag: 'pw7am', name: 'PW-7A-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete Contact + 15s Phase Reloads', variant: 'DELETE_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7B', tag: 'pw7b', name: 'PW-7B (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Account Settle -> Archive x2/Restore -> Delete TX ONLY + 15s Phase Reloads', variant: 'DELETE_TX_ONLY', editBeforeSettle: true, settleMode: 'CARD_SETTLE_ACCOUNT', withMix: false },
      { id: 'PW-7B-Mix', tag: 'pw7bm', name: 'PW-7B-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Account Settle -> Archive x2/Restore -> Delete TX ONLY + 15s Phase Reloads', variant: 'DELETE_TX_ONLY', editBeforeSettle: true, settleMode: 'CARD_SETTLE_ACCOUNT', withMix: true },
      { id: 'PW-7C', tag: 'pw7c', name: 'PW-7C (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete TX then Delete Contact + 15s Phase Reloads', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7C-Mix', tag: 'pw7cm', name: 'PW-7C-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete TX then Contact + 15s Phase Reloads', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7D-SettleOnly', tag: 'pw7ds', name: 'PW-7D-SettleOnly (No Mix): 70 Contacts + 70 Debts -> Partial+Full Settle Only -> Archive x2/Restore -> Delete TX then Contact + 15s Phase Reloads', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: false, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7D-SettleOnly-Mix', tag: 'pw7dsm', name: 'PW-7D-SettleOnly-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Partial+Full Settle Only -> Archive x2/Restore -> Delete TX then Contact + 15s Phase Reloads', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: false, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7E', tag: 'pw7e', name: 'PW-7E (No Mix): 70 Contacts + 70 Debts -> Delete Active TX -> Archive x2/Restore -> Delete Contact + 15s Phase Reloads', variant: 'DELETE_TX_BEFORE_ARCHIVE', editBeforeSettle: false, withMix: false },
      { id: 'PW-7E-Mix', tag: 'pw7em', name: 'PW-7E-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Delete Active TX -> Archive x2/Restore -> Delete Contact + 15s Phase Reloads', variant: 'DELETE_TX_BEFORE_ARCHIVE', editBeforeSettle: false, withMix: true },
      { id: 'PW-7D-OfflineDelete', tag: 'pw7d', name: 'PW-7D-OfflineDelete (No Mix): 70 Contacts + 70 Debts -> Offline Delete Debt & Contact While Still Offline + 15s Phase Reloads', variant: 'OFFLINE_DELETE_CONTACT_DEBT', editBeforeSettle: false, withMix: false },
      { id: 'PW-7D-OfflineDelete-Mix', tag: 'pw7dm', name: 'PW-7D-OfflineDelete-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Offline Delete Debt & Contact + 15s Phase Reloads', variant: 'OFFLINE_DELETE_CONTACT_DEBT', editBeforeSettle: false, withMix: true },
    ];

    const filterRe = FILTER_ARG ? new RegExp(FILTER_ARG, 'i') : null;
    if (GROUP_ARG === 'all' || GROUP_ARG === 'direct') {
      for (const s of directScenarios) {
        if (filterRe && !filterRe.test(s.id) && !filterRe.test(s.name)) continue;
        await runPlaywrightDirectScenario(browser, s);
      }
    }
    if (GROUP_ARG === 'all' || GROUP_ARG === 'contacts') {
      for (const s of contactScenarios) {
        if (filterRe && !filterRe.test(s.id) && !filterRe.test(s.name)) continue;
        await runPlaywright70ContactsScenario(browser, s);
      }
    }

    assert(collectedErrors.length === 0, `Zero unexpected console/page errors (got ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
    console.log(boldGreenText(`\n🎉 ALL SELECTED PLAYWRIGHT CHROMIUM OFFLINE-70 TESTS PASSED! (group=${GROUP_ARG}${FILTER_ARG ? `, filter=${FILTER_ARG}` : ''})`));
  } finally {
    await browser.close().catch(() => {});
    if (spawnedChild?.pid) {
      try {
        process.kill(-spawnedChild.pid, 'SIGKILL');
      } catch {
        try {
          spawnedChild.kill('SIGKILL');
        } catch {}
      }
    }
  }
}

runPlaywrightOffline70Suite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(boldRedText(`FATAL Playwright Offline-70 E2E Error: ${err?.stack || err}`));
    process.exit(1);
  });
