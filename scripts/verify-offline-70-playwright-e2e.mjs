/**
 * Real Headless Chromium Playwright E2E Verification for:
 *  - Scenarios 1..6 + 5-OfflineDelete (No Mix AND +3 Friend & +3 Online Direct UI Mix)
 *  - Scenarios 7A, 7B, 7C & 7D-OfflineDelete (70 Local Contacts + 70 Debts, No Mix AND +3/+3 Mix)
 *    including: Archive blocked while active debt exists -> Settle -> Archive x2 & Restore -> Delete variants
 *  - STRICT 3x Real Browser Reloads BEFORE restoring internet AND 3x Real Browser Reloads AFTER restoring internet
 *    on EVERY SINGLE TEST, asserting both rendered DOM balances/cards and server /api/sync/restore parity!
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

const STABILITY_ROUNDS = Number(process.env.PW_STABILITY_ROUNDS || 6);
const STABILITY_INTERVAL_MS = Number(process.env.PW_STABILITY_INTERVAL_MS || 2500);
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
    .replace(/٫/g, '.')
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

async function getServerFriendRequests(auth) {
  return apiReq(
    `/api/friends/requests?username=${encodeURIComponent(auth.user.username)}&userId=${encodeURIComponent(auth.user.id)}`,
    'GET',
    null,
    { token: auth.token }
  );
}

async function getServerNotifs(auth) {
  const res = await apiReq(`/api/notifications?username=${encodeURIComponent(auth.user.username)}`, 'GET', null, { token: auth.token });
  return res.body?.notifications || [];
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

    if (urlStr.startsWith('https://fonts.googleapis.com/') || urlStr.startsWith('https://fonts.gstatic.com/')) {
      await route.fulfill({
        status: 200,
        contentType: 'text/css; charset=utf-8',
        body: '',
      });
      return;
    }

    if (!isApi && req.method() === 'GET' && urlStr.startsWith(BASE_URL)) {
      let fetched = null;
      try {
        const resp = await route.fetch();
        const body = await resp.body();
        const headers = { ...resp.headers() };
        delete headers['content-encoding'];
        delete headers['content-length'];
        if (resp.status() === 200) {
          staticAssetCache.set(urlStr, { status: resp.status(), headers, body });
        }
        fetched = { status: resp.status(), headers, body };
      } catch {}
      if (fetched) {
        await route.fulfill(fetched).catch(() => {});
        return;
      }
    }
    await route.continue().catch(() => {});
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

/**
 * Runs 3 REAL Chromium `page.reload()` calls in sequence while offline.
 * Enforces anti-oscillation across all 3 offline reloads + per-ID retention/absence checks.
 */
async function verifyBrowserReloads3x(page, phaseLabel, isOnline, verifyRoundFn, opts = {}) {
  let baseline = null;
  for (let round = 1; round <= 3; round++) {
    if (isOnline && round > 1) {
      await page
        .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 2200 })
        .catch(() => null);
    }
    const restoreWait = isOnline
      ? page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null)
      : Promise.resolve(null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedShell(page);
    await restoreWait;
    await page.waitForTimeout(220);

    if (opts.userId) {
      const vaultSnap = await page.evaluate(async (uid) => {
        const { storageService } = await import('/src/services/storageService.ts');
        const txs = storageService.getTransactions(uid, 'ONLINE') || [];
        const contacts = storageService.getContacts(uid, 'ONLINE') || [];
        const cash = storageService.getWalletCash(uid, 'ONLINE');
        return {
          cash,
          txIds: txs.map((t) => String(t.id)),
          txState: txs
            .map((t) => `${t.id}:${String(t.status || 'CONFIRMED')}:${typeof t.remainingAmount === 'number' ? Math.round(t.remainingAmount * 100) / 100 : 'NA'}:${Boolean(t.settled)}:${Boolean(t.isArchived)}:${String(t.dueDate || '')}`)
            .sort(),
          contactIds: contacts.map((c) => String(c.id)),
          contactState: contacts.map((c) => `${c.id}:${Boolean(c.isArchived)}`).sort(),
        };
      }, opts.userId);

      const txIdSet = new Set(vaultSnap.txIds);
      const contactIdSet = new Set(vaultSnap.contactIds);
      for (const reqId of opts.expectedPresentTxIds || []) {
        assert(txIdSet.has(reqId), `${phaseLabel} Reload #${round}: vault keeps txId ${reqId}`);
      }
      for (const absId of opts.expectedAbsentTxIds || []) {
        assert(!txIdSet.has(absId), `${phaseLabel} Reload #${round}: vault omits deleted txId ${absId}`);
      }
      for (const reqCid of opts.expectedPresentContactIds || []) {
        assert(contactIdSet.has(reqCid), `${phaseLabel} Reload #${round}: vault keeps contactId ${reqCid}`);
      }
      for (const absCid of opts.expectedAbsentContactIds || []) {
        assert(!contactIdSet.has(absCid), `${phaseLabel} Reload #${round}: vault omits deleted contactId ${absCid}`);
      }

      if (!baseline) {
        baseline = vaultSnap;
      } else {
        assert(Math.abs(vaultSnap.cash - baseline.cash) <= 0.01, `${phaseLabel} Reload #${round}: offline wallet no oscillation`);
        assert(JSON.stringify(vaultSnap.txState) === JSON.stringify(baseline.txState), `${phaseLabel} Reload #${round}: offline txs state no oscillation`);
        assert(JSON.stringify(vaultSnap.contactState) === JSON.stringify(baseline.contactState), `${phaseLabel} Reload #${round}: offline contacts state no oscillation`);
      }
    }

    await verifyRoundFn(round);
  }
  console.log(greenText(`✅ [PW-OFFLINE-70 RELOAD-3X PASS]: ${phaseLabel} (3/3 browser reloads stable)`));
}

/**
 * Unified 15-second Anti-Oscillation + Anti-Revert + Disappearance/Retention Check in Real Chromium
 * (6 real reloads spaced every 2.5s = 15s total).
 * Checks ALL 6 domains on every single cycle (Rounds 1..6):
 *   1) Wallet (UI header + server walletCash)
 *   2) People (UI owedToYou/youOwe + server per-contact netBalanceUSD)
 *   3) Transactions (count + per-tx status, remainingAmount, settled, dueDate, isArchived, pending flags)
 *   4) Archive (archived contacts & txs IDs)
 *   5) Friends & Friend Requests (friends, incoming, outgoing)
 *   6) Notifications (count, sorted IDs & unread count)
 */
async function verifyBrowserNoOscillation15s(page, auth, phaseLabel, extraRoundFn, opts = {}) {
  const sendStaleBackup = async (targetAuth, staleSpec) => {
    const staleIso = '2020-01-01T00:00:00.000Z';
    const staleRes = await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: targetAuth.user.id,
        accountId: targetAuth.user.id,
        username: targetAuth.user.username,
        mode: 'ONLINE',
        walletCash: staleSpec.walletCash ?? 999999,
        contacts: (staleSpec.contacts || []).map((c) => ({ ...c, updatedAt: staleIso })),
        transactions: (staleSpec.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
        clientUpdatedAt: staleIso,
      },
      { token: targetAuth.token }
    );
    assert([200, 400, 409, 429].includes(staleRes.status), `${phaseLabel}: stale backup attempt status=${staleRes.status}`);
  };
  if (opts.staleBackupAttempt) {
    await sendStaleBackup(auth, opts.staleBackupAttempt);
  }
  const extraPeers = Array.isArray(opts.extraPeers) ? opts.extraPeers.filter((p) => p && p.auth) : [];
  for (const ep of extraPeers) {
    if (ep.staleBackupAttempt) {
      await sendStaleBackup(ep.auth, ep.staleBackupAttempt);
    }
  }

  let baseline = null;
  const peerBaselines = new Map();
  for (let round = 1; round <= STABILITY_ROUNDS; round++) {
    if (STABILITY_INTERVAL_MS > 0) {
      await new Promise((r) => setTimeout(r, STABILITY_INTERVAL_MS));
    }
    const restoreWait = page
      .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
      .catch(() => null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedShell(page);
    await restoreWait;
    await page.waitForTimeout(220);

    const bal = await getDisplayedHeaderBalances(page);
    const [srv, frRes, notifs] = await Promise.all([
      restoreLedger(auth),
      getServerFriendRequests(auth),
      getServerNotifs(auth),
    ]);
    const txs = srv.body?.transactions || [];
    const contacts = srv.body?.contacts || [];
    const srvWallet = round2(Number(srv.body?.walletCash ?? 0));

    assert(Math.abs(bal.walletCash - srvWallet) <= 0.05, `${phaseLabel} #${round}: UI wallet (${bal.walletCash}) === server (${srvWallet})`);

    const txById = new Map();
    const txOrigSet = new Set();
    for (const t of txs) {
      if (t.id) {
        txById.set(String(t.id), t);
        txOrigSet.add(String(t.id).replace(/^tx_mirror_/, ''));
      }
      if (t.originalTxId) txOrigSet.add(String(t.originalTxId));
    }
    const contactById = new Map(contacts.map((c) => [String(c.id), c]));
    const archivedTxIds = txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort();
    const archivedContactIds = contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort();
    const archivedContactSet = new Set(archivedContactIds);
    const archivedTxSet = new Set(archivedTxIds);

    for (const reqId of opts.expectedPresentTxIds || []) {
      assert(txById.has(reqId) || txOrigSet.has(reqId), `${phaseLabel} #${round}: required tx ${reqId} present`);
    }
    for (const absId of opts.expectedAbsentTxIds || []) {
      assert(!txById.has(absId) && !txOrigSet.has(absId), `${phaseLabel} #${round}: deleted tx ${absId} absent`);
    }
    for (const sId of opts.expectedSettledTxIds || []) {
      const st = txById.get(sId);
      assert(Boolean(st) && Boolean(st.settled) && Number(st.remainingAmount || 0) === 0, `${phaseLabel} #${round}: tx ${sId} settled === true && remainingAmount === 0`);
    }
    for (const reqCid of opts.expectedPresentContactIds || []) {
      assert(contactById.has(reqCid), `${phaseLabel} #${round}: required contact ${reqCid} present`);
    }
    for (const absCid of opts.expectedAbsentContactIds || []) {
      assert(!contactById.has(absCid), `${phaseLabel} #${round}: deleted contact ${absCid} absent`);
    }
    for (const acId of opts.expectedArchivedContactIds || []) {
      assert(archivedContactSet.has(acId), `${phaseLabel} #${round}: archived contact ${acId} stays archived`);
    }
    for (const atId of opts.expectedArchivedTxIds || []) {
      assert(archivedTxSet.has(atId), `${phaseLabel} #${round}: archived tx ${atId} stays archived`);
    }
    if (opts.expectedArchivedCount !== undefined) {
      assert(archivedContactIds.length === opts.expectedArchivedCount, `${phaseLabel} #${round}: archived contact count (${archivedContactIds.length}) === ${opts.expectedArchivedCount}`);
    }
    if (opts.expectedDueDates) {
      const entries = opts.expectedDueDates instanceof Map ? Array.from(opts.expectedDueDates.entries()) : Object.entries(opts.expectedDueDates);
      for (const [txKey, expDue] of entries) {
        const matchedTx = txById.get(txKey) || txs.find((t) => t.id === txKey || t.originalTxId === txKey);
        assert(Boolean(matchedTx), `${phaseLabel} #${round}: expectedDueDates target tx ${txKey} exists`);
        assert(String(matchedTx.dueDate || '') === String(expDue || ''), `${phaseLabel} #${round}: tx ${txKey} dueDate === ${expDue}`);
      }
    }
    if (opts.expectedTxStatuses) {
      const entries = opts.expectedTxStatuses instanceof Map ? Array.from(opts.expectedTxStatuses.entries()) : Object.entries(opts.expectedTxStatuses);
      for (const [txKey, expStatus] of entries) {
        const matchedTx = txById.get(txKey) || txs.find((t) => t.id === txKey || t.originalTxId === txKey);
        assert(Boolean(matchedTx), `${phaseLabel} #${round}: expectedTxStatuses target tx ${txKey} exists`);
        assert(String(matchedTx.status || 'CONFIRMED') === String(expStatus), `${phaseLabel} #${round}: tx ${txKey} status === ${expStatus}`);
      }
    }
    if (typeof opts.expectedMinNotifs === 'number') {
      assert(notifs.length >= opts.expectedMinNotifs, `${phaseLabel} #${round}: notifications (${notifs.length}) >= ${opts.expectedMinNotifs}`);
    }
    if (typeof opts.expectedUnreadNotifCount === 'number') {
      const curUnread = notifs.filter((n) => !n.isRead && !n.read).length;
      assert(curUnread === opts.expectedUnreadNotifCount, `${phaseLabel} #${round}: unread notifications (${curUnread}) === ${opts.expectedUnreadNotifCount}`);
    }

    const perContactNet = contacts
      .map((c) => `${c.id || c.name}:${round2(Number(c.netBalanceUSD ?? 0))}:${Boolean(c.isArchived)}`)
      .sort();
    const txRemainingState = txs
      .map((t) => `${t.id}:${String(t.status || 'CONFIRMED')}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${Boolean(t.settled)}:${Boolean(t.isArchived)}:${String(t.dueDate || '')}:${Array.isArray(t.amountModificationHistory) ? t.amountModificationHistory.length : 0}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`)
      .sort();

    const friendsList = frRes.body?.friends || [];
    const incomingList = frRes.body?.incoming || [];
    const outgoingList = frRes.body?.outgoing || [];
    const friendUsernames = friendsList
      .map((f) => String(typeof f === 'string' ? f : (f.username || f.name || '')).trim().toLowerCase())
      .sort();
    const friendSet = new Set(friendUsernames);
    for (const reqFr of opts.expectedPresentFriendUsernames || []) {
      assert(friendSet.has(String(reqFr).toLowerCase()), `${phaseLabel} #${round}: friend @${reqFr} present`);
    }
    for (const absFr of opts.expectedAbsentFriendUsernames || []) {
      assert(!friendSet.has(String(absFr).toLowerCase()), `${phaseLabel} #${round}: unfriended @${absFr} absent`);
    }
    const incomingReqIds = incomingList.map((r) => String(r.id || '')).sort();
    const outgoingReqIds = outgoingList.map((r) => String(r.id || '')).sort();

    const snap = {
      walletCash: bal.walletCash,
      owedToYou: bal.owedToYou,
      youOwe: bal.youOwe,
      perContactNet,
      txCount: txs.length,
      txRemainingState,
      archivedTxIds,
      archivedContactIds,
      contactCount: contacts.length,
      friendsCount: friendsList.length,
      friendUsernames,
      incomingReqCount: incomingList.length,
      incomingReqIds,
      outgoingReqCount: outgoingList.length,
      outgoingReqIds,
      notifIds: notifs.map((n) => String(n.id || '')).sort(),
      notifUnreadCount: notifs.filter((n) => !n.isRead && !n.read).length,
    };

    if (!baseline) {
      baseline = snap;
    } else {
      assert(Math.abs(snap.walletCash - baseline.walletCash) <= 0.01, `${phaseLabel} #${round}: wallet no oscillation`);
      assert(Math.abs(snap.owedToYou - baseline.owedToYou) <= 0.01, `${phaseLabel} #${round}: owedToYou no oscillation`);
      assert(Math.abs(snap.youOwe - baseline.youOwe) <= 0.01, `${phaseLabel} #${round}: youOwe no oscillation`);
      assert(JSON.stringify(snap.perContactNet) === JSON.stringify(baseline.perContactNet), `${phaseLabel} #${round}: per-person balances no oscillation`);
      assert(snap.txCount === baseline.txCount, `${phaseLabel} #${round}: txCount no oscillation (${snap.txCount})`);
      assert(JSON.stringify(snap.txRemainingState) === JSON.stringify(baseline.txRemainingState), `${phaseLabel} #${round}: status/remainingAmount/settled/dueDate/history/pending no oscillation`);
      assert(JSON.stringify(snap.archivedTxIds) === JSON.stringify(baseline.archivedTxIds), `${phaseLabel} #${round}: archivedTxs no oscillation`);
      assert(JSON.stringify(snap.archivedContactIds) === JSON.stringify(baseline.archivedContactIds), `${phaseLabel} #${round}: archivedContacts no oscillation`);
      assert(snap.contactCount === baseline.contactCount, `${phaseLabel} #${round}: contactCount no oscillation`);
      assert(snap.friendsCount === baseline.friendsCount, `${phaseLabel} #${round}: friendsCount no oscillation`);
      assert(JSON.stringify(snap.friendUsernames) === JSON.stringify(baseline.friendUsernames), `${phaseLabel} #${round}: friendUsernames no oscillation`);
      assert(snap.incomingReqCount === baseline.incomingReqCount && snap.outgoingReqCount === baseline.outgoingReqCount, `${phaseLabel} #${round}: friendRequests count no oscillation`);
      assert(JSON.stringify(snap.incomingReqIds) === JSON.stringify(baseline.incomingReqIds) && JSON.stringify(snap.outgoingReqIds) === JSON.stringify(baseline.outgoingReqIds), `${phaseLabel} #${round}: friendRequests IDs no oscillation`);
      assert(JSON.stringify(snap.notifIds) === JSON.stringify(baseline.notifIds), `${phaseLabel} #${round}: notifications no oscillation`);
      assert(snap.notifUnreadCount === baseline.notifUnreadCount, `${phaseLabel} #${round}: unread notification count no oscillation`);
    }

    for (const ep of extraPeers) {
      const [pSrv, pFrRes, pNotifs] = await Promise.all([
        restoreLedger(ep.auth),
        getServerFriendRequests(ep.auth),
        getServerNotifs(ep.auth),
      ]);
      const pTxs = pSrv.body?.transactions || [];
      const pContacts = pSrv.body?.contacts || [];
      const pTxIdSet = new Set();
      for (const t of pTxs) {
        if (t.id) {
          pTxIdSet.add(String(t.id));
          pTxIdSet.add(String(t.id).replace(/^tx_mirror_/, ''));
        }
        if (t.originalTxId) pTxIdSet.add(String(t.originalTxId));
      }
      for (const reqId of ep.expectedPresentTxIds || []) {
        assert(pTxIdSet.has(String(reqId)), `${phaseLabel} [peer:${ep.auth.user.username} #${round}]: required tx ${reqId} present`);
      }
      for (const absId of ep.expectedAbsentTxIds || []) {
        assert(!pTxIdSet.has(String(absId)), `${phaseLabel} [peer:${ep.auth.user.username} #${round}]: deleted/isolated tx ${absId} absent`);
      }
      const pActiveContacts = pContacts.filter((c) => c && !c.isArchived);
      const pOwedToYou = round2(pActiveContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) > 0 ? Number(c.netBalanceUSD) : 0), 0));
      const pYouOwe = round2(pActiveContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) < 0 ? Math.abs(Number(c.netBalanceUSD)) : 0), 0));
      const pSnap = {
        walletCash: round2(Number(pSrv.body?.walletCash ?? 0)),
        owedToYou: pOwedToYou,
        youOwe: pYouOwe,
        perContactNet: pContacts.map((c) => `${c.id || c.name}:${round2(Number(c.netBalanceUSD ?? 0))}:${Boolean(c.isArchived)}`).sort(),
        txCount: pTxs.length,
        txRemainingState: pTxs
          .map((t) => `${t.id}:${String(t.status || 'CONFIRMED')}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${Boolean(t.settled)}:${Boolean(t.isArchived)}:${String(t.dueDate || '')}:${Array.isArray(t.amountModificationHistory) ? t.amountModificationHistory.length : 0}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`)
          .sort(),
        archivedTxIds: pTxs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort(),
        archivedContactIds: pContacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
        friendUsernames: (pFrRes.body?.friends || []).map((f) => String(typeof f === 'string' ? f : (f.username || f.name || '')).trim().toLowerCase()).sort(),
        incomingReqIds: (pFrRes.body?.incoming || []).map((r) => String(r.id || '')).sort(),
        outgoingReqIds: (pFrRes.body?.outgoing || []).map((r) => String(r.id || '')).sort(),
        notifIds: pNotifs.map((n) => String(n.id || '')).sort(),
        notifUnreadCount: pNotifs.filter((n) => !n.isRead && !n.read).length,
      };
      const pPrev = peerBaselines.get(ep.auth.user.username);
      if (!pPrev) {
        peerBaselines.set(ep.auth.user.username, pSnap);
      } else {
        assert(JSON.stringify(pSnap) === JSON.stringify(pPrev), `${phaseLabel} [peer:${ep.auth.user.username} #${round}]: 6-domain snapshot oscillated`);
      }
    }

    if (extraRoundFn) {
      await extraRoundFn(round, bal, srv);
    }
  }
  console.log(greenText(`✅ [PW-OFFLINE-70 15s STABILITY (${STABILITY_ROUNDS}x2.5s) PASS]: ${phaseLabel}`));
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
 * Adds ALL 8 literal bilateral friend types distributed across `friend` (6 txs) and `friend2` (3 txs)
 * so each friend pair stays under the 7/day/friend cap:
 *  Friend 1 (`friend`):
 *   1) Owner -> F1 YOU_PAID_THEM undated 30 (-30 cash, +30 owed)
 *   2) Owner -> F1 YOU_PAID_THEM dated 40 (-40 cash, +40 owed)
 *   3) F1 -> Owner YOU_PAID_THEM undated 20 (+20 cash, +20 iOwe)
 *   4) Owner -> F1 THEY_GAVE_YOU dated 15 (+15 cash, +15 iOwe)
 *   5) Owner -> F1 Request EXPENSE undated 10 (-10 cash)
 *   6) Owner -> F1 Request INCOME dated 25 (+25 owed on Header)
 *  Friend 2 (`friend2`, when present):
 *   7) Owner -> F2 THEY_GAVE_YOU undated 14 (+14 cash, +14 iOwe)
 *   8) Owner -> F2 Request EXPENSE dated 12 (+12 iOwe on Header)
 *   9) Owner -> F2 Request INCOME undated 18 (+18 cash)
 * Total Header impact on Owner (when both friends): -13 cash, +95 owedToYou, +61 youOwe.
 */
async function add8LiteralBilateralFriendTxs(owner, friend, friend2, tag) {
  const baseMs = Date.now() - 60_000;
  const futureDue = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const ids = [];
  const f1Ids = [];
  const f2Ids = [];
  const dueDates = {};

  const sendAndConfirm = async (sender, receiver, id, payload, offsetMs, bucket) => {
    const cr = await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: sender.user.id,
        senderUsername: sender.username || sender.user.username,
        senderName: sender.user.name,
        targetUsername: receiver.user.username,
        transaction: {
          id,
          contactName: `@${receiver.user.username}`,
          mode: 'ONLINE',
          date: new Date(baseMs + offsetMs).toISOString(),
          note: id,
          ...payload,
        },
      },
      { token: sender.token, bypassCooldown: true }
    );
    assert(cr.status < 400, `Created bilateral friend tx ${id} (status=${cr.status})`);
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
    bucket.push(id);
    if (payload.dueDate) dueDates[id] = payload.dueDate;
  };

  await sendAndConfirm(owner, friend, `pw_fr1_${tag}`, {
    originalAmount: 30, signedAmount: -30, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'Loan & Repayment',
  }, 0, f1Ids);
  await sendAndConfirm(owner, friend, `pw_fr2_${tag}`, {
    originalAmount: 40, remainingAmount: 40, signedAmount: -40, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'Loan & Repayment', dueDate: futureDue,
  }, 5_000, f1Ids);
  await sendAndConfirm(friend, owner, `pw_fr3_${tag}`, {
    originalAmount: 20, signedAmount: -20, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'Loan & Repayment',
  }, 10_000, f1Ids);
  await sendAndConfirm(owner, friend, `pw_fr4_${tag}`, {
    originalAmount: 15, remainingAmount: 15, signedAmount: 15, originalCurrency: 'USD', flowType: 'THEY_GAVE_YOU', category: 'Loan & Repayment', dueDate: futureDue,
  }, 15_000, f1Ids);
  await sendAndConfirm(owner, friend, `pw_fr5_${tag}`, {
    originalAmount: 10, signedAmount: -10, originalCurrency: 'USD', flowType: 'EXPENSE', isDirectCashflow: false, isRequestCashflow: true, requestCashflowKind: 'EXPENSE', category: 'Groceries',
  }, 20_000, f1Ids);
  await sendAndConfirm(owner, friend, `pw_fr6_${tag}`, {
    originalAmount: 25, remainingAmount: 25, signedAmount: 25, originalCurrency: 'USD', flowType: 'INCOME', isDirectCashflow: false, isRequestCashflow: true, requestCashflowKind: 'INCOME', category: 'Salary & Bonus', dueDate: futureDue,
  }, 25_000, f1Ids);

  let extraWallet = 0;
  let extraIOwe = 0;
  if (friend2) {
    await sendAndConfirm(owner, friend2, `pw_fr7_${tag}`, {
      originalAmount: 14, signedAmount: 14, originalCurrency: 'USD', flowType: 'THEY_GAVE_YOU', category: 'Loan & Repayment',
    }, 28_000, f2Ids);
    await sendAndConfirm(owner, friend2, `pw_fr8_${tag}`, {
      originalAmount: 12, remainingAmount: 12, signedAmount: -12, originalCurrency: 'USD', flowType: 'EXPENSE', isDirectCashflow: false, isRequestCashflow: true, requestCashflowKind: 'EXPENSE', category: 'Groceries', dueDate: futureDue,
    }, 31_000, f2Ids);
    await sendAndConfirm(owner, friend2, `pw_fr9_${tag}`, {
      originalAmount: 18, signedAmount: 18, originalCurrency: 'USD', flowType: 'INCOME', isDirectCashflow: false, isRequestCashflow: true, requestCashflowKind: 'INCOME', category: 'Salary & Bonus',
    }, 34_000, f2Ids);
    extraWallet = 14 + 18;
    extraIOwe = 14 + 12;
  }

  return {
    friendTxIds: ids,
    f1Ids,
    f2Ids,
    dueDates,
    walletDelta: -45 + extraWallet,
    owedToOwnerDelta: 95,
    iOweDelta: 35 + extraIOwe,
  };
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

async function applyMixIfRequested(page, owner, friend, tag, friend2 = null) {
  if (!friend) {
    return { walletDelta: 0, owedToOwnerDelta: 0, iOweDelta: 0, markerText: null, friendTxIds: [], f1Ids: [], f2Ids: [], dueDates: {}, totalAddedCount: 0 };
  }
  const frRes = await add8LiteralBilateralFriendTxs(owner, friend, friend2, tag);
  const odRes = await add3OnlineDirectTxsViaUI(page, tag);
  return {
    walletDelta: round2(frRes.walletDelta + odRes.walletDelta),
    owedToOwnerDelta: round2(frRes.owedToOwnerDelta + odRes.owedToOwnerDelta),
    iOweDelta: round2(frRes.iOweDelta),
    markerText: odRes.markerText,
    friendTxIds: frRes.friendTxIds,
    f1Ids: frRes.f1Ids,
    f2Ids: frRes.f2Ids,
    dueDates: frRes.dueDates,
    totalAddedCount: frRes.friendTxIds.length + 3,
  };
}

/**
 * Verifies strict Rule 3 deletion lock (403 API on BOTH sender & receiver mirror + disabled UI delete button)
 * across ALL 8 literal bilateral friend transaction types when +Mix is active.
 */
async function verifyBilateralMixDeleteLock(browser, page, alice, peers, mixRes, name) {
  const peerList = Array.isArray(peers) ? peers.filter(Boolean) : [peers].filter(Boolean);
  if (!peerList.length || !mixRes?.friendTxIds?.length) return;

  const aliceSrv = await restoreLedger(alice);
  const peerSrvs = await Promise.all(peerList.map((p) => restoreLedger(p)));
  const aliceTxs = aliceSrv.body?.transactions || [];

  // 1) API 403 check on BOTH alice & receiving peer (tx.id & tx_mirror_...) across ALL 8 literal bilateral types
  for (const fid of mixRes.friendTxIds) {
    const aliceTx = aliceTxs.find((t) => t.id === fid || t.originalTxId === fid);
    let peerFound = null;
    let peerTx = null;
    for (let idx = 0; idx < peerList.length; idx++) {
      const found = (peerSrvs[idx].body?.transactions || []).find((t) => t.id === fid || t.originalTxId === fid);
      if (found) {
        peerFound = peerList[idx];
        peerTx = found;
        break;
      }
    }
    assert(Boolean(aliceTx?.id) && Boolean(peerTx?.id) && Boolean(peerFound), `${name}: Found bilateral tx ${fid} on both alice & peer`);

    const aRes = await apiReq(
      '/api/transactions/delete-direct',
      'POST',
      { userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: aliceTx.id },
      { token: alice.token }
    );
    assert(aRes.status === 403, `${name}: Confirmed bilateral ${aliceTx.id} locked (403) on alice`);

    const pRes = await apiReq(
      '/api/transactions/delete-direct',
      'POST',
      { userId: peerFound.user.id, accountId: peerFound.user.id, username: peerFound.user.username, transactionId: peerTx.id },
      { token: peerFound.token }
    );
    assert(pRes.status === 403, `${name}: Confirmed bilateral ${peerTx.id} locked (403) on peer ${peerFound.user.username}`);
  }

  // 2) UI disabled Delete button check on Alice's ledger across ALL 8 bilateral types
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForAuthenticatedShell(page);
  await clickDesktopTab(page, /سجل المعاملات/);
  for (const uiId of mixRes.friendTxIds) {
    const card = page.locator('div.rounded-2xl', { hasText: uiId }).first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await ensureTxCardExpanded(card);
    const delBtn = card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
    assert(await delBtn.isDisabled(), `${name}: UI delete button disabled on alice confirmed bilateral tx ${uiId}`);
  }

  // 3) UI disabled Delete button check on BOTH peers' mirror ledgers (Bob + Charlie)
  const peerBuckets = [
    { peer: peerList[0], txIds: mixRes.f1Ids || [] },
    ...(peerList[1] ? [{ peer: peerList[1], txIds: mixRes.f2Ids || [] }] : []),
  ];
  for (const { peer, txIds } of peerBuckets) {
    if (!peer || !txIds.length) continue;
    const { context: peerCtx, page: peerPage } = await openAuthenticatedOfflineCapablePage(
      browser,
      peer,
      `${name}-${peer.user.username}`
    );
    try {
      await clickDesktopTab(peerPage, /سجل المعاملات/);
      for (const uiId of txIds) {
        const card = peerPage.locator('div.rounded-2xl', { hasText: uiId }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        await ensureTxCardExpanded(card);
        const delBtn = card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
        assert(
          await delBtn.isDisabled(),
          `${name}: UI delete button disabled on peer ${peer.user.username} mirror tx ${uiId}`
        );
      }
    } finally {
      await peerCtx.close();
    }
  }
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
  if (kind === 'LEND') {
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
        ...(opts.withDueDate ? { dueDate: futureDue } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: opts.note || `دين لك ${id}`,
      },
    };
  }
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
      ...(opts.withDueDate ? { dueDate: futureDue } : {}),
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
      remainingAmount: amt,
      date: txIso,
      createdAt: txIso,
      updatedAt: txIso,
      offlinePendingSync: true,
      note: opts.note || `دين عليك ${id}`,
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
  await confirmBtn.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(180);
}

async function deleteBatchDirectTxsOfflineUI(page, notes) {
  await clickDesktopTab(page, /سجل المعاملات/);
  for (const noteText of notes) {
    const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
    await card.waitFor({ state: 'visible', timeout: 8000 });
    await ensureTxCardExpanded(card);
    await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().click();
    const confirmBtn = page.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
    await confirmBtn.click();
    await confirmBtn.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await card.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(70);
  }
}

/**
 * Shared Playwright runner covering Scenarios 1..6 + 5-OfflineDelete (with and without Mix).
 */
async function runPlaywrightDirectScenario(browser, cfg) {
  const { name, tag, actionMode, withMix } = cfg;
  console.log(boldGreenText(`\n▶ ${name}`));
  const u = nextUid(tag);
  const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, `Alice ${tag}`);
  const bob = withMix
    ? await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, `Bob ${tag}`)
    : null;
  const charlie = withMix
    ? await registerVerifyAndLogin(`${u}_c`, `${u}_c@fairshare-test.org`, TEST_PASSWORD, `Charlie ${tag}`)
    : null;
  if (bob) {
    await makeFriends(alice, bob);
    await seedWalletCash(bob, 10000);
  }
  if (charlie) {
    await makeFriends(alice, charlie);
    await seedWalletCash(charlie, 10000);
  }
  await seedWalletCash(alice, 25000);

  const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, name);
  try {
    await setOfflineMode(true);

    // Build 2 real UI offline transactions FIRST: Expense ($50) & Direct Lend ($100)
    // Plus 68 queued batch items covering ALL 6 direct types (+ dueDate on half of LEND & BORROW)!
    const expNote = `${tag}_UI_Exp_50`;
    const debtNote = `${tag}_UI_Debt_100`;
    await createUiDirectExpenseOffline(page, '50', expNote);
    await createUiDirectDebtOffline(page, `${tag}_DebtPeer`, '100', debtNote, 'دين لك');

    const uiIds = await page.evaluate(
      async ({ uid, expN, debtN }) => {
        const { storageService } = await import('/src/services/storageService.ts');
        const txs = storageService.getTransactions(uid, 'ONLINE') || [];
        return {
          expId: txs.find((t) => String(t.note || '').includes(expN))?.id || '',
          debtId: txs.find((t) => String(t.note || '').includes(debtN))?.id || '',
        };
      },
      { uid: alice.user.id, expN: expNote, debtN: debtNote }
    );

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
      const kind = ['INCOME', 'EXPENSE', 'DATED_INCOME', 'DATED_EXPENSE', 'LEND', 'BORROW'][i % 6];
      const withDueDate = (kind === 'LEND' || kind === 'BORROW') && (i % 4 === 0 || i % 4 === 1);
      const dateIso = new Date(baseMs + i * 5000).toISOString();
      if (kind === 'INCOME') batchCashDelta += amt;
      else if (kind === 'EXPENSE') batchCashDelta -= amt;
      else if (kind === 'DATED_INCOME') batchOwedDelta += amt;
      else if (kind === 'DATED_EXPENSE') batchIOweDelta += amt;
      else if (kind === 'LEND') {
        batchCashDelta -= amt;
        batchOwedDelta += amt;
      } else if (kind === 'BORROW') {
        batchCashDelta += amt;
        batchIOweDelta += amt;
      }
      batch68.push(
        buildDirectTxItem(`tx-${tag}-${u}-${i}`, kind, amt, {
          dateIso,
          withDueDate,
          contact: kind === 'LEND' ? peerBatch : kind === 'BORROW' ? peerBorrowBatch : undefined,
          note: `${tag}_Batch_${String(i).padStart(2, '0')}_tx`,
        })
      );
    }

    let expectedCash = round2(25000 - 50 - 100 + batchCashDelta);
    let expectedOwed = round2(100 + batchOwedDelta);
    let expectedIOwe = round2(batchIOweDelta);
    const all70Ids = new Set([uiIds.expId, uiIds.debtId, ...batch68.map((x) => x.transaction.id)].filter(Boolean));

    await enqueueBatchInBrowserVault(page, alice.user.id, batch68, [peerBatch, peerBorrowBatch], expectedCash);

    // STRICT 3x Real Browser Reloads BEFORE restoring internet
    await verifyBrowserReloads3x(
      page,
      `${name} Pre-Reconnect Offline (70 txs)`,
      false,
      async (round) => {
        await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Offline #${round}: wallet=${bal.walletCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Offline #${round}: owed=${bal.owedToYou}`);
        assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Offline #${round}: iOwe=${bal.youOwe}`);
        await clickDesktopTab(page, /سجل المعاملات/);
        await page.getByText(expNote).first().waitFor({ state: 'visible', timeout: 6000 });
        await page.getByText(debtNote).first().waitFor({ state: 'visible', timeout: 6000 });
      },
      { userId: alice.user.id, expectedPresentTxIds: all70Ids }
    );

    let expectedSyncCount = 70;
    let keptTxIds = new Set(all70Ids);
    let deletedOfflineTxIds = new Set();
    let deletedOfflineTxObjs = [];

    if (actionMode === 'OFFLINE_DELETE') {
      // Capture pre-delete offline tx snapshots so post-reconnect staleBackupAttempt can attempt resurrection
      const preOffDelExpObj = await page.evaluate(
        async ({ uid, expN }) => {
          const { storageService } = await import('/src/services/storageService.ts');
          return (storageService.getTransactions(uid, 'ONLINE') || []).find((t) => String(t.note || '').includes(expN)) || null;
        },
        { uid: alice.user.id, expN: expNote }
      );
      // Delete UI Expense ($50) + first 34 batch items (all 6 types!) via REAL UI clicks while STILL offline -> 35 remaining!
      const delItems = batch68.slice(0, 34);
      deletedOfflineTxObjs = [preOffDelExpObj, ...delItems.map((x) => x.transaction)].filter(Boolean);
      const delNotes = [expNote, ...delItems.map((x) => x.transaction.note)];
      await deleteBatchDirectTxsOfflineUI(page, delNotes);

      expectedCash = round2(expectedCash + 50);
      for (const di of delItems) {
        const t = di.transaction;
        const amt = Number(t.originalAmount || 0);
        if (t.flowType === 'INCOME' && t.isDirectCashflow && !t.dueDate) {
          expectedCash -= amt;
        } else if (t.flowType === 'EXPENSE' && t.isDirectCashflow && !t.dueDate) {
          expectedCash += amt;
        } else if (t.flowType === 'INCOME' && t.isDirectCashflow && t.dueDate) {
          expectedOwed -= amt;
        } else if (t.flowType === 'EXPENSE' && t.isDirectCashflow && t.dueDate) {
          expectedIOwe -= amt;
        } else if (t.flowType === 'YOU_PAID_THEM' && t.isDirectDebt) {
          expectedCash += amt;
          expectedOwed -= amt;
        } else if (t.flowType === 'THEY_GAVE_YOU' && t.isDirectDebt) {
          expectedCash -= amt;
          expectedIOwe -= amt;
        }
      }
      expectedCash = round2(expectedCash);
      expectedOwed = round2(expectedOwed);
      expectedIOwe = round2(expectedIOwe);
      expectedSyncCount = 35;

      deletedOfflineTxIds = new Set([uiIds.expId, ...delItems.map((x) => x.transaction.id)].filter(Boolean));
      keptTxIds = new Set(Array.from(all70Ids).filter((id) => !deletedOfflineTxIds.has(id)));

      // 3x MORE Real Browser Reloads Offline AFTER Real UI Offline Deletion, STILL BEFORE internet restores
      await verifyBrowserReloads3x(
        page,
        `${name} Post-OfflineDelete Offline (35 remaining)`,
        false,
        async (round) => {
          await page.getByText('بانتظار الإرسال: 35').first().waitFor({ state: 'visible', timeout: 8000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Post-OffDel #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Post-OffDel #${round}: owed=${bal.owedToYou}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} Post-OffDel #${round}: iOwe=${bal.youOwe}`);
          await clickDesktopTab(page, /سجل المعاملات/);
          assert((await page.getByText(expNote).count()) === 0, `${name} Post-OffDel #${round}: deleted UI tx stayed absent`);
          assert((await page.getByText(delItems[0].transaction.note).count()) === 0, `${name} Post-OffDel #${round}: deleted batch tx stayed absent`);
        },
        {
          userId: alice.user.id,
          expectedPresentTxIds: keptTxIds,
          expectedAbsentTxIds: deletedOfflineTxIds,
        }
      );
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

    // Immediate post-reconnect stability check
    const immediateBal = await getDisplayedHeaderBalances(page);
    assert(Math.abs(immediateBal.walletCash - expectedCash) <= 0.05, `${name} Immediate Reconnect: wallet=${immediateBal.walletCash} === ${expectedCash}`);
    assert(Math.abs(immediateBal.owedToYou - expectedOwed) <= 0.05, `${name} Immediate Reconnect: owed=${immediateBal.owedToYou} === ${expectedOwed}`);
    assert(Math.abs(immediateBal.youOwe - expectedIOwe) <= 0.05, `${name} Immediate Reconnect: iOwe=${immediateBal.youOwe} === ${expectedIOwe}`);

    // Optional Expanded Bilateral Friend (ALL 8 literal types across Bob + Charlie) + 3 Online Direct Mix
    const mixRes = await applyMixIfRequested(page, alice, bob, `${tag}_${u}`, charlie);
    if (bob) {
      await verifyBilateralMixDeleteLock(browser, page, alice, [bob, charlie], mixRes, name);
    }
    expectedCash = round2(expectedCash + mixRes.walletDelta);
    expectedOwed = round2(expectedOwed + mixRes.owedToOwnerDelta);
    expectedIOwe = round2(expectedIOwe + mixRes.iOweDelta);
    const expectedS1Ids = new Set([...keptTxIds, ...mixRes.friendTxIds]);

    const directExtraPeers = bob
      ? [
          { auth: bob, expectedPresentTxIds: mixRes.f1Ids, expectedAbsentTxIds: keptTxIds, staleBackupAttempt: { walletCash: 29999 } },
          ...(charlie ? [{ auth: charlie, expectedPresentTxIds: mixRes.f2Ids, expectedAbsentTxIds: keptTxIds, staleBackupAttempt: { walletCash: 29999 } }] : []),
        ]
      : [];

    // Batched Stage 1: 15s (6x2.5s) verification right after sync (+ Mix when present) + staleBackupAttempt anti-revert check
    const stage1Count = expectedSyncCount + (bob ? mixRes.totalAddedCount : 0);
    await verifyBrowserNoOscillation15s(
      page,
      alice,
      `${name} Stage 1: Post-Sync (+Mix=${Boolean(bob)})`,
      async (round, bal, srv) => {
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S1 #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S1 #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
        assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} S1 #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);
        assert((await page.getByText(/بانتظار الإرسال:/).count()) === 0, `${name} S1 #${round}: Queue cleared`);
        if (actionMode === 'OFFLINE_DELETE') {
          await clickDesktopTab(page, /سجل المعاملات/);
          assert((await page.getByText(expNote).count()) === 0, `${name} S1 #${round}: Offline deleted exp stayed absent in UI`);
        }
        if (mixRes.markerText) {
          await clickDesktopTab(page, /سجل المعاملات/);
          await page.getByText(mixRes.markerText).first().waitFor({ state: 'visible', timeout: 8000 });
        }
        assert((srv.body?.transactions || []).length === stage1Count, `${name} S1 #${round}: Server tx count=${(srv.body?.transactions || []).length} === ${stage1Count}`);
        if (bob) {
          const bobSrv = await restoreLedger(bob);
          assert((bobSrv.body?.transactions || []).length === mixRes.f1Ids.length, `${name} S1 #${round}: Bob ledger isolated (${mixRes.f1Ids.length} txs)`);
        }
        if (charlie) {
          const charlieSrv = await restoreLedger(charlie);
          assert((charlieSrv.body?.transactions || []).length === mixRes.f2Ids.length, `${name} S1 #${round}: Charlie ledger isolated (${mixRes.f2Ids.length} txs)`);
        }
      },
      {
        extraPeers: directExtraPeers,
        expectedPresentTxIds: expectedS1Ids,
        expectedAbsentTxIds: deletedOfflineTxIds,
        expectedDueDates: mixRes.dueDates,
        ...(bob ? { expectedMinNotifs: mixRes.friendTxIds.length } : {}),
        staleBackupAttempt: {
          walletCash: 25000,
          transactions: actionMode === 'OFFLINE_DELETE' ? deletedOfflineTxObjs : batch68.slice(0, 3).map((x) => x.transaction),
        },
      }
    );

    // Post-Reconnect Scenario Actions via Real UI
    let deletedSettledDebt = false;
    let deletedExp = false;

    if (actionMode === 'EDIT_3X' || actionMode === 'EDIT_PARTIAL_FULL' || actionMode === 'EDIT_SETTLE_DELETE') {
      const preEditSrv = await restoreLedger(alice);
      const preEditExpTx = (preEditSrv.body?.transactions || []).find((t) => String(t.note || '').includes(expNote));
      const preEditDebtTx = (preEditSrv.body?.transactions || []).find((t) => String(t.note || '').includes(debtNote));

      // Edit 3x (>2 edits!): Expense 50 -> 60 -> 70 -> 60 (net -10 cash) & Direct debt 100 -> 115 -> 130 -> 120 (net -20 cash, +20 owed)
      await editDirectTxThreeTimesUI(page, expNote, '/api/transactions/edit-direct', ['60', '70', '60']);
      expectedCash = round2(expectedCash - 10);
      await editDirectTxThreeTimesUI(page, debtNote, '/api/transactions/modify-debt', ['115', '130', '120']);
      expectedCash = round2(expectedCash - 20);
      expectedOwed = round2(expectedOwed + 20);

      // Batched Stage 2: 15s (6x2.5s) verification after 3x Edits (+ staleBackupAttempt)
      await verifyBrowserNoOscillation15s(
        page,
        alice,
        `${name} Stage 2: Post-Edit-3X`,
        async (round, bal, srv) => {
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S2 #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S2 #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
          const srvTxs = srv.body?.transactions || [];
          const srvExp = srvTxs.find((t) => String(t.note || '').includes(expNote));
          const srvDebt = srvTxs.find((t) => String(t.note || '').includes(debtNote));
          assert((srvExp?.amountModificationHistory || []).length >= 3, `${name} S2 #${round}: Exp has >=3 edits`);
          assert((srvDebt?.amountModificationHistory || []).length >= 3, `${name} S2 #${round}: Debt has >=3 edits`);
        },
        {
          extraPeers: directExtraPeers,
          expectedPresentTxIds: expectedS1Ids,
          staleBackupAttempt: {
            walletCash: 25000,
            transactions: [preEditExpTx, preEditDebtTx].filter(Boolean),
          },
        }
      );
    }

    if (actionMode === 'EDIT_PARTIAL_FULL' || actionMode === 'EDIT_SETTLE_DELETE') {
      const preSettleSrv = await restoreLedger(alice);
      const preSettleDebtTx = (preSettleSrv.body?.transactions || []).find((t) => String(t.note || '').includes(debtNote));
      await settleDirectDebtPartiallyThenFullyUI(page, debtNote, '50', '70');
      expectedCash = round2(expectedCash + 120);
      expectedOwed = round2(expectedOwed - 120);

      // Batched Stage 3: 15s (6x2.5s) verification after Partial + Full Settlement (+ staleBackupAttempt)
      await verifyBrowserNoOscillation15s(
        page,
        alice,
        `${name} Stage 3: Post-Partial+Full-Settle`,
        async (round, bal) => {
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S3 #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S3 #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
        },
        {
          extraPeers: directExtraPeers,
          expectedPresentTxIds: expectedS1Ids,
          expectedSettledTxIds: [uiIds.debtId].filter(Boolean),
          staleBackupAttempt: {
            walletCash: 25000,
            transactions: [preSettleDebtTx].filter(Boolean),
          },
        }
      );
    } else if (actionMode === 'SETTLE_ONLY') {
      const preSettleSrv = await restoreLedger(alice);
      const preSettleDebtTx = (preSettleSrv.body?.transactions || []).find((t) => String(t.note || '').includes(debtNote));
      await settleDirectDebtPartiallyThenFullyUI(page, debtNote, '40', '60');
      expectedCash = round2(expectedCash + 100);
      expectedOwed = round2(expectedOwed - 100);

      await verifyBrowserNoOscillation15s(
        page,
        alice,
        `${name} Stage 3: Post-Partial+Full-Settle`,
        async (round, bal) => {
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S3 #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S3 #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
        },
        {
          extraPeers: directExtraPeers,
          expectedPresentTxIds: expectedS1Ids,
          expectedSettledTxIds: [uiIds.debtId].filter(Boolean),
          staleBackupAttempt: {
            walletCash: 25000,
            transactions: [preSettleDebtTx].filter(Boolean),
          },
        }
      );
    }

    if (actionMode === 'DELETE_ONLY' || actionMode === 'EDIT_SETTLE_DELETE') {
      if (actionMode === 'DELETE_ONLY') {
        await deleteDirectTxUI(page, expNote, true);
        expectedCash = round2(expectedCash + 50);
        deletedExp = true;
        await deleteDirectTxUI(page, debtNote, true);
        expectedCash = round2(expectedCash + 100);
        expectedOwed = round2(expectedOwed - 100);
        deletedSettledDebt = true;
      } else {
        await deleteDirectTxUI(page, expNote, true);
        expectedCash = round2(expectedCash + 60);
        deletedExp = true;
        await deleteDirectTxUI(page, debtNote, true);
        deletedSettledDebt = true;
      }

      const deletedPostIds = new Set([uiIds.expId, uiIds.debtId].filter(Boolean));
      const keptAfterPostDel = new Set(Array.from(expectedS1Ids).filter((id) => !deletedPostIds.has(id)));
      const expectedServerCount =
        expectedSyncCount +
        (bob ? mixRes.totalAddedCount : 0) -
        (deletedExp ? 1 : 0) -
        (deletedSettledDebt ? 1 : 0);

      // Batched Stage 4: 15s (6x2.5s) verification after Deletion + Stale Backup Anti-Revert Check
      await verifyBrowserNoOscillation15s(
        page,
        alice,
        `${name} Stage 4: Post-Delete`,
        async (round, bal, srv) => {
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S4 #${round}: UI wallet=${bal.walletCash} === ${expectedCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S4 #${round}: UI owed=${bal.owedToYou} === ${expectedOwed}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} S4 #${round}: UI iOwe=${bal.youOwe} === ${expectedIOwe}`);
          await clickDesktopTab(page, /سجل المعاملات/);
          assert((await page.getByText(expNote).count()) === 0, `${name} S4 #${round}: Deleted exp stayed gone`);
          assert((await page.getByText(debtNote).count()) === 0, `${name} S4 #${round}: Deleted debt stayed gone`);
          assert((srv.body?.transactions || []).length === expectedServerCount, `${name} S4 #${round}: Server tx count=${(srv.body?.transactions || []).length} === ${expectedServerCount}`);
        },
        {
          extraPeers: directExtraPeers,
          expectedPresentTxIds: keptAfterPostDel,
          expectedAbsentTxIds: deletedPostIds,
          staleBackupAttempt: {
            walletCash: 25000 + 8888,
            transactions: batch68.slice(0, 5).map((x) => x.transaction),
          },
        }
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
  const charlie = withMix
    ? await registerVerifyAndLogin(`${u}_c`, `${u}_c@fairshare-test.org`, TEST_PASSWORD, `Charlie ${tag}`)
    : null;
  if (bob) {
    await makeFriends(alice, bob);
    await seedWalletCash(bob, 10000);
  }
  if (charlie) {
    await makeFriends(alice, charlie);
    await seedWalletCash(charlie, 10000);
  }
  await seedWalletCash(alice, 30000);

  const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, name);
  try {
    await setOfflineMode(true);

    // Create Contact #1 + Debt ($100) via real UI while OFFLINE
    const c1Name = `${tag}_UI_Contact_1`;
    const c1DebtNote = `${tag}_UI_Debt_1`;
    await createUiDirectDebtOffline(page, c1Name, '100', c1DebtNote, 'دين لك');

    const c1Ids = await page.evaluate(
      async ({ uid, cName, dNote }) => {
        const { storageService } = await import('/src/services/storageService.ts');
        const c = (storageService.getContacts(uid, 'ONLINE') || []).find((x) => x.name === cName);
        const t = (storageService.getTransactions(uid, 'ONLINE') || []).find((x) => String(x.note || '').includes(dNote));
        return { contactId: c?.id || '', debtId: t?.id || '' };
      },
      { uid: alice.user.id, cName: c1Name, dNote: c1DebtNote }
    );
    assert(Boolean(c1Ids.contactId) && Boolean(c1Ids.debtId), `${name}: Captured UI offline contactId & debtId`);

    // Queue 69 distinct local contacts + 69 debts in the past (total = 70 contacts & 70 debts; half with dueDate!)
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
        buildDirectTxItem(`tx-${tag}-${u}-${i}`, 'LEND', amt, {
          dateIso: new Date(baseMs + i * 2000).toISOString(),
          withDueDate: i % 2 === 0,
          contact: cObj,
          note: `${tag}_BatchDebt_${String(i).padStart(2, '0')}_tx`,
        })
      );
    }

    const all70ContactIds = new Set([c1Ids.contactId, ...extraContacts.map((c) => c.id)]);
    const all70DebtIds = new Set([c1Ids.debtId, ...batch69.map((b) => b.transaction.id)]);
    const remaining69ContactIds = new Set(extraContacts.map((c) => c.id));
    const remaining69DebtIds = new Set(batch69.map((b) => b.transaction.id));

    let expectedCash = round2(30000 - 100 + extraCash);
    let expectedOwed = round2(100 + extraOwed);
    await enqueueBatchInBrowserVault(page, alice.user.id, batch69, extraContacts, expectedCash);

    // STRICT 3x Real Browser Reloads OFFLINE BEFORE restoring internet
    await verifyBrowserReloads3x(
      page,
      `${name} Pre-Reconnect Offline (70 contacts + 70 debts)`,
      false,
      async (round) => {
        await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
        const bal = await getDisplayedHeaderBalances(page);
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} Offline #${round}: wallet=${bal.walletCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} Offline #${round}: owed=${bal.owedToYou}`);
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        await page.getByText(c1Name).first().waitFor({ state: 'visible', timeout: 6000 });
        await page.getByText(`${tag}_Contact_70`).first().waitFor({ state: 'visible', timeout: 6000 });
      },
      {
        userId: alice.user.id,
        expectedPresentTxIds: all70DebtIds,
        expectedPresentContactIds: all70ContactIds,
      }
    );

    let expectedSyncCount = 70;
    let offlineContactDeleted = false;
    let c1PreDeleteObjs = null;
    if (variant === 'OFFLINE_DELETE_CONTACT_DEBT') {
      c1PreDeleteObjs = await page.evaluate(
        async ({ uid, cId, dId }) => {
          const { storageService } = await import('/src/services/storageService.ts');
          return {
            contact: (storageService.getContacts(uid, 'ONLINE') || []).find((c) => c.id === cId) || null,
            tx: (storageService.getTransactions(uid, 'ONLINE') || []).find((t) => t.id === dId) || null,
          };
        },
        { uid: alice.user.id, cId: c1Ids.contactId, dId: c1Ids.debtId }
      );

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
      await verifyBrowserReloads3x(
        page,
        `${name} Post-OfflineDelete Offline (69 queued, contact removed)`,
        false,
        async (round) => {
          await page.getByText('بانتظار الإرسال: 69').first().waitFor({ state: 'visible', timeout: 8000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} OffDel #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} OffDel #${round}: owed=${bal.owedToYou}`);
          await clickDesktopTab(page, /سجل المعاملات/);
          assert((await page.getByText(c1DebtNote).count()) === 0, `${name} OffDel #${round}: offline deleted debt stayed gone`);
          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} OffDel #${round}: offline deleted contact stayed gone`);
        },
        {
          userId: alice.user.id,
          expectedPresentTxIds: remaining69DebtIds,
          expectedAbsentTxIds: [c1Ids.debtId],
          expectedPresentContactIds: remaining69ContactIds,
          expectedAbsentContactIds: [c1Ids.contactId],
        }
      );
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

    // Immediate post-reconnect stability check
    const immediateContactBal = await getDisplayedHeaderBalances(page);
    assert(Math.abs(immediateContactBal.walletCash - expectedCash) <= 0.05, `${name} Immediate Reconnect: wallet=${immediateContactBal.walletCash} === ${expectedCash}`);
    assert(Math.abs(immediateContactBal.owedToYou - expectedOwed) <= 0.05, `${name} Immediate Reconnect: owed=${immediateContactBal.owedToYou} === ${expectedOwed}`);

    // Add ALL 8 literal Bilateral Friend types (Bob + Charlie) & +3 Online Direct Mix if configured
    const mixRes = await applyMixIfRequested(page, alice, bob, `${tag}_${u}`, charlie);
    if (bob) {
      await verifyBilateralMixDeleteLock(browser, page, alice, [bob, charlie], mixRes, name);
    }
    expectedCash = round2(expectedCash + mixRes.walletDelta);
    expectedOwed = round2(expectedOwed + mixRes.owedToOwnerDelta);
    const expectedIOwe = round2(mixRes.iOweDelta);
    const activeContactIdsNow = offlineContactDeleted ? remaining69ContactIds : all70ContactIds;
    const activeDebtIdsNow = offlineContactDeleted ? remaining69DebtIds : all70DebtIds;
    const stage1PresentTxIds = new Set([...activeDebtIdsNow, ...mixRes.friendTxIds]);

    const contactsExtraPeers = bob
      ? [
          { auth: bob, expectedPresentTxIds: mixRes.f1Ids, expectedAbsentTxIds: all70DebtIds, staleBackupAttempt: { walletCash: 29999 } },
          ...(charlie ? [{ auth: charlie, expectedPresentTxIds: mixRes.f2Ids, expectedAbsentTxIds: all70DebtIds, staleBackupAttempt: { walletCash: 29999 } }] : []),
        ]
      : [];

    // Batched Stage 1: 15s (6x2.5s) verification after Contacts sync (+ Mix when present)
    const stage1Count = expectedSyncCount + (bob ? mixRes.totalAddedCount : 0);
    await verifyBrowserNoOscillation15s(
      page,
      alice,
      `${name} Stage 1: Post-Sync (+Mix=${Boolean(bob)})`,
      async (round, bal, srv) => {
        assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S1 #${round}: wallet=${bal.walletCash}`);
        assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S1 #${round}: owed=${bal.owedToYou}`);
        assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} S1 #${round}: iOwe=${bal.youOwe}`);
        assert((srv.body?.transactions || []).length === stage1Count, `${name} S1 #${round}: Server tx count=${stage1Count}`);
        if (bob) {
          const bobRest = await restoreLedger(bob);
          assert((bobRest.body?.transactions || []).length === mixRes.f1Ids.length, `${name} S1 #${round}: Bob ledger clean (${mixRes.f1Ids.length} txs)`);
        }
        if (charlie) {
          const charlieRest = await restoreLedger(charlie);
          assert((charlieRest.body?.transactions || []).length === mixRes.f2Ids.length, `${name} S1 #${round}: Charlie ledger clean (${mixRes.f2Ids.length} txs)`);
        }
      },
      {
        extraPeers: contactsExtraPeers,
        expectedPresentTxIds: stage1PresentTxIds,
        expectedAbsentTxIds: offlineContactDeleted ? [c1Ids.debtId] : [],
        expectedPresentContactIds: activeContactIdsNow,
        expectedAbsentContactIds: offlineContactDeleted ? [c1Ids.contactId] : [],
        expectedDueDates: mixRes.dueDates,
        ...(bob ? { expectedMinNotifs: mixRes.friendTxIds.length } : {}),
        staleBackupAttempt: {
          walletCash: 30000,
          contacts: offlineContactDeleted ? [c1PreDeleteObjs?.contact].filter(Boolean) : extraContacts.slice(0, 3),
          transactions: offlineContactDeleted ? [c1PreDeleteObjs?.tx].filter(Boolean) : batch69.slice(0, 3).map((b) => b.transaction),
        },
      }
    );

    if (variant !== 'OFFLINE_DELETE_CONTACT_DEBT') {
      // Edit 3x (>2 edits!) on c1DebtNote if configured (100 -> 115 -> 130 -> 120)
      let settledAmt = 100;
      if (cfg.editBeforeSettle) {
        const preEdit70Srv = await restoreLedger(alice);
        const preEdit70Debt = (preEdit70Srv.body?.transactions || []).find((t) => String(t.note || '').includes(c1DebtNote));
        await editDirectTxThreeTimesUI(page, c1DebtNote, '/api/transactions/modify-debt', ['115', '130', '120']);
        expectedCash = round2(expectedCash - 20);
        expectedOwed = round2(expectedOwed + 20);
        settledAmt = 120;

        // Batched Stage 2: 15s (6x2.5s) verification after 3x Edits (+ staleBackupAttempt)
        await verifyBrowserNoOscillation15s(
          page,
          alice,
          `${name} Stage 2: Post-Edit-3X`,
          async (round, bal, srv) => {
            assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S2 #${round}: wallet=${bal.walletCash}`);
            assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S2 #${round}: owed=${bal.owedToYou}`);
            const srvDebt = (srv.body?.transactions || []).find((t) => String(t.note || '').includes(c1DebtNote));
            assert((srvDebt?.amountModificationHistory || []).length >= 3, `${name} S2 #${round}: c1Debt has >=3 edits`);
          },
          {
            extraPeers: contactsExtraPeers,
            expectedPresentTxIds: stage1PresentTxIds,
            expectedPresentContactIds: all70ContactIds,
            staleBackupAttempt: {
              walletCash: 30000,
              transactions: [preEdit70Debt].filter(Boolean),
            },
          }
        );
      }

      await clickDesktopTab(page, /الأشخاص والأرصدة/);
      await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const c1Card = page.locator('div.rounded-2xl', { hasText: c1Name }).first();
      await c1Card.waitFor({ state: 'visible', timeout: 8000 });
      await c1Card.locator('h4').first().click();
      assert((await c1Card.getByRole('button', { name: /أرشفة/ }).count()) === 0, `${name}: Archive blocked while debt active`);
      assert((await c1Card.getByRole('button', { name: 'حذف' }).count()) === 0, `${name}: Delete blocked while debt active`);

      let expectedFinalTxCount = stage1Count;
      let txsAlreadyDeleted = false;

      if (variant === 'DELETE_TX_BEFORE_ARCHIVE') {
        // Delete c1DebtNote via UI + delete remaining 69 active debts so ALL 70 contacts have 0 active debt BEFORE Archive #1!
        await deleteDirectTxUI(page, c1DebtNote, true);
        expectedCash = round2(expectedCash + settledAmt);
        expectedOwed = round2(expectedOwed - settledAmt);
        for (const b of batch69) {
          const dRes = await apiReq(
            '/api/transactions/delete-direct',
            'POST',
            { userId: alice.user.id, accountId: alice.user.id, transactionId: b.transaction.id },
            { token: alice.token }
          );
          assert(dRes.status === 200, `${name}: Deleted active debt ${b.transaction.id} before archive`);
        }
        expectedCash = round2(expectedCash + 69 * 20);
        expectedOwed = round2(expectedOwed - 69 * 20);
        expectedFinalTxCount -= 70;
        txsAlreadyDeleted = true;

        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);

        // PW-7E MANDATORY 15s (6x2.5s) Cycle right after deleting active txs BEFORE starting Archive #1!
        await verifyBrowserNoOscillation15s(
          page,
          alice,
          `${name} Stage 3 (PW-7E): Post-Delete-Before-Archive`,
          async (round, bal, srv) => {
            assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S3-7E #${round}: wallet=${bal.walletCash}`);
            assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S3-7E #${round}: owed=${bal.owedToYou}`);
            assert((srv.body?.transactions || []).length === expectedFinalTxCount, `${name} S3-7E #${round}: Server tx count=${expectedFinalTxCount}`);
          },
          {
            extraPeers: contactsExtraPeers,
            expectedPresentTxIds: mixRes.friendTxIds,
            expectedAbsentTxIds: all70DebtIds,
            expectedPresentContactIds: all70ContactIds,
            expectedArchivedCount: 0,
            staleBackupAttempt: {
              walletCash: 30000,
              contacts: extraContacts.slice(0, 5),
              transactions: batch69.slice(0, 5).map((b) => b.transaction),
            },
          }
        );
      } else {
        // Settle c1DebtNote / c1Card via UI, then settle remaining 69 debts partially then fully in batch so ALL 70 debts have settled===true && remainingAmount===0!
        if (cfg.settleMode === 'PARTIAL_FULL') {
          const partAmt = settledAmt === 120 ? '50' : '40';
          const remAmt = settledAmt === 120 ? '70' : '60';
          await settleDirectDebtPartiallyThenFullyUI(page, c1DebtNote, partAmt, remAmt);
          expectedCash = round2(expectedCash + settledAmt);
          expectedOwed = round2(expectedOwed - settledAmt);
        } else {
          await c1Card.getByRole('button', { name: /تصفية الحساب/ }).click();
          await triggerAndWaitApi(page, '/api/transactions/settle-direct', () =>
            page.getByRole('button', { name: 'تأكيد السداد' }).click()
          );
          expectedCash = round2(expectedCash + settledAmt);
          expectedOwed = round2(expectedOwed - settledAmt);
        }
        const sPartRes = await apiReq(
          '/api/transactions/settle-direct',
          'POST',
          {
            userId: alice.user.id,
            accountId: alice.user.id,
            settlements: batch69.map((b) => ({
              transactionId: b.transaction.id,
              debtAmount: 8,
              paymentAmount: 8,
              paymentCurrency: 'USD',
            })),
          },
          { token: alice.token }
        );
        assert(sPartRes.status === 200 && sPartRes.body?.settledCount === 69, `${name}: Partially settled remaining 69 contact debts`);
        const sFullRes = await apiReq(
          '/api/transactions/settle-direct',
          'POST',
          {
            userId: alice.user.id,
            accountId: alice.user.id,
            settlements: batch69.map((b) => ({
              transactionId: b.transaction.id,
              debtAmount: 12,
              paymentAmount: 12,
              paymentCurrency: 'USD',
            })),
          },
          { token: alice.token }
        );
        assert(sFullRes.status === 200 && sFullRes.body?.settledCount === 69, `${name}: Fully settled remaining 69 contact debts`);
        expectedCash = round2(expectedCash + 69 * 20);
        expectedOwed = round2(expectedOwed - 69 * 20);

        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);

        // Batched Stage 3: 15s (6x2.5s) verification asserting settled===true && remainingAmount===0 on ALL 70 debts!
        await verifyBrowserNoOscillation15s(
          page,
          alice,
          `${name} Stage 3: Post-Settle-All-70`,
          async (round, bal) => {
            assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S3 #${round}: wallet=${bal.walletCash}`);
            assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S3 #${round}: owed=${bal.owedToYou}`);
          },
          {
            extraPeers: contactsExtraPeers,
            expectedPresentTxIds: stage1PresentTxIds,
            expectedSettledTxIds: all70DebtIds,
            expectedPresentContactIds: all70ContactIds,
            expectedArchivedCount: 0,
            staleBackupAttempt: {
              walletCash: 30000,
              contacts: extraContacts.slice(0, 5),
              transactions: batch69.slice(0, 5).map((b) => b.transaction),
            },
          }
        );
      }

      // Archive -> Restore -> Archive -> Restore TWICE across ALL 70 contacts!
      // c1Name is archived/restored via REAL UI clicks, and remaining 69 contacts synced via /api/sync/backup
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

        const preArchSrv = await restoreLedger(alice);
        const archIso = new Date(Date.now() + archRound * 4000).toISOString();
        const archAllContacts = (preArchSrv.body?.contacts || []).map((c) =>
          all70ContactIds.has(c.id) ? { ...c, isArchived: true, archivedAt: archIso, updatedAt: archIso, unarchivedAt: undefined } : c
        );
        const archAllTxs = (preArchSrv.body?.transactions || []).map((t) =>
          all70DebtIds.has(t.id) ? { ...t, isArchived: true, archivedAt: archIso, updatedAt: archIso, unarchivedAt: undefined } : t
        );
        const batchArchRes = await apiReq(
          '/api/sync/backup',
          'POST',
          {
            userId: alice.user.id,
            accountId: alice.user.id,
            username: alice.user.username,
            mode: 'ONLINE',
            contacts: archAllContacts,
            transactions: archAllTxs,
          },
          { token: alice.token, bypassCooldown: true }
        );
        assert(batchArchRes.status === 200, `${name} Arch Round #${archRound}: Archived all 70 contacts`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);

        if (archRound === 1) {
          await verifyBrowserNoOscillation15s(
            page,
            alice,
            `${name} Stage 4A: All 70 Archived (15s)`,
            async (r) => {
              await clickDesktopTab(page, /الأشخاص والأرصدة/);
              await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} Arch #${r}: ${c1Name} stays out of active list`);
              assert((await page.locator('h4', { hasText: `${tag}_Contact_70` }).count()) === 0, `${name} Arch #${r}: Contact_70 stays out of active list`);
              await clickDesktopTab(page, /الأرشيف/);
              await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              await page.locator('div.rounded-3xl', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
              await page.locator('div.rounded-3xl', { hasText: `${tag}_Contact_70` }).first().waitFor({ state: 'visible', timeout: 6000 });
            },
            {
              extraPeers: contactsExtraPeers,
              expectedArchivedContactIds: all70ContactIds,
              expectedArchivedCount: 70,
              expectedArchivedTxIds: txsAlreadyDeleted ? [] : all70DebtIds,
              expectedSettledTxIds: txsAlreadyDeleted ? [] : all70DebtIds,
              expectedAbsentTxIds: txsAlreadyDeleted ? all70DebtIds : [],
              staleBackupAttempt: {
                walletCash: 30000,
                contacts: extraContacts.slice(0, 5),
                transactions: txsAlreadyDeleted ? [] : batch69.slice(0, 5).map((b) => b.transaction),
              },
            }
          );
        }

        // Restore c1Name via UI, then unarchive contacts 2..70
        await clickDesktopTab(page, /الأرشيف/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const archCard = page.locator('div.rounded-3xl', { hasText: c1Name }).first();
        await archCard.waitFor({ state: 'visible', timeout: 6000 });
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          archCard.getByRole('button', { name: 'استعادة' }).click()
        );
        await archCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

        const preUnarchSrv = await restoreLedger(alice);
        const unarchIso = new Date(Date.now() + archRound * 4000 + 2000).toISOString();
        const unarchAllContacts = (preUnarchSrv.body?.contacts || []).map((c) => {
          if (!all70ContactIds.has(c.id)) return c;
          const cp = { ...c, isArchived: false, unarchivedAt: unarchIso, updatedAt: unarchIso };
          delete cp.archivedAt;
          return cp;
        });
        const unarchAllTxs = (preUnarchSrv.body?.transactions || []).map((t) => {
          if (!all70DebtIds.has(t.id)) return t;
          const cp = { ...t, isArchived: false, unarchivedAt: unarchIso, updatedAt: unarchIso };
          delete cp.archivedAt;
          return cp;
        });
        const batchUnarchRes = await apiReq(
          '/api/sync/backup',
          'POST',
          {
            userId: alice.user.id,
            accountId: alice.user.id,
            username: alice.user.username,
            mode: 'ONLINE',
            contacts: unarchAllContacts,
            transactions: unarchAllTxs,
          },
          { token: alice.token, bypassCooldown: true }
        );
        assert(batchUnarchRes.status === 200, `${name} Restore Round #${archRound}: Restored all 70 contacts`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);

        if (archRound === 2) {
          await verifyBrowserNoOscillation15s(
            page,
            alice,
            `${name} Stage 4B: All 70 Restored x2 (15s)`,
            async (r) => {
              await clickDesktopTab(page, /الأرشيف/);
              await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              assert((await page.locator('div.rounded-3xl', { hasText: c1Name }).count()) === 0, `${name} Restore #${r}: ${c1Name} stays out of archive`);
              assert((await page.locator('div.rounded-3xl', { hasText: `${tag}_Contact_70` }).count()) === 0, `${name} Restore #${r}: Contact_70 stays out of archive`);
              await clickDesktopTab(page, /الأشخاص والأرصدة/);
              await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              await page.locator('div.rounded-2xl', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
              await page.locator('div.rounded-2xl', { hasText: `${tag}_Contact_70` }).first().waitFor({ state: 'visible', timeout: 6000 });
            },
            {
              extraPeers: contactsExtraPeers,
              expectedPresentContactIds: all70ContactIds,
              expectedArchivedCount: 0,
              expectedSettledTxIds: txsAlreadyDeleted ? [] : all70DebtIds,
              expectedAbsentTxIds: txsAlreadyDeleted ? all70DebtIds : [],
              staleBackupAttempt: {
                walletCash: 30000,
                contacts: archAllContacts.slice(0, 5),
                transactions: txsAlreadyDeleted ? [] : archAllTxs.slice(0, 5),
              },
            }
          );
        }
      }

      // 5. Post-Restore Deletion Variants (All 70 txs / contacts!)
      let contactsDeletedAll = false;
      if (!txsAlreadyDeleted && (variant === 'DELETE_TX_ONLY' || variant === 'DELETE_TX_THEN_CONTACT')) {
        await deleteDirectTxUI(page, c1DebtNote, true);
        for (const b of batch69) {
          const dRes = await apiReq(
            '/api/transactions/delete-direct',
            'POST',
            { userId: alice.user.id, accountId: alice.user.id, transactionId: b.transaction.id },
            { token: alice.token }
          );
          assert(dRes.status === 200, `${name}: Deleted settled debt ${b.transaction.id}`);
        }
        expectedFinalTxCount -= 70;
        txsAlreadyDeleted = true;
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

        const preDelSrv = await restoreLedger(alice);
        const remainingContactsAfterAll = (preDelSrv.body?.contacts || []).filter((c) => !all70ContactIds.has(c.id));
        const remainingTxsAfterAll = (preDelSrv.body?.transactions || []).filter((t) => !all70DebtIds.has(t.id));
        const delAllContactsRes = await apiReq(
          '/api/sync/backup',
          'POST',
          {
            userId: alice.user.id,
            accountId: alice.user.id,
            username: alice.user.username,
            mode: 'ONLINE',
            contacts: remainingContactsAfterAll,
            transactions: remainingTxsAfterAll,
            deletedContactIds: Array.from(all70ContactIds),
            deletedTransactionIds: Array.from(all70DebtIds),
          },
          { token: alice.token, bypassCooldown: true }
        );
        assert(delAllContactsRes.status === 200, `${name}: Deleted all 70 contacts cleanly`);
        contactsDeletedAll = true;
        if (!txsAlreadyDeleted) {
          expectedFinalTxCount -= 70;
          txsAlreadyDeleted = true;
        }
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);
      }

      // Batched Stage 5: 15s (6x2.5s) verification after Post-Restore Deletion (+ Stale Backup Check)
      await verifyBrowserNoOscillation15s(
        page,
        alice,
        `${name} Stage 5: Post-Delete (All 70)`,
        async (round, bal, srv) => {
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `${name} S5 #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `${name} S5 #${round}: owed=${bal.owedToYou}`);
          assert(Math.abs(bal.youOwe - expectedIOwe) <= 0.05, `${name} S5 #${round}: iOwe=${bal.youOwe}`);

          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          if (contactsDeletedAll) {
            assert((await page.locator('h4', { hasText: c1Name }).count()) === 0, `${name} S5 #${round}: Deleted contact 1 stayed absent`);
            assert((await page.locator('h4', { hasText: `${tag}_Contact_70` }).count()) === 0, `${name} S5 #${round}: Deleted contact 70 stayed absent`);
          } else {
            await page.locator('h4', { hasText: c1Name }).first().waitFor({ state: 'visible', timeout: 6000 });
            await page.getByText(`${tag}_Contact_70`).first().waitFor({ state: 'visible', timeout: 6000 });
          }
          if (txsAlreadyDeleted) {
            await clickDesktopTab(page, /سجل المعاملات/);
            assert((await page.getByText(c1DebtNote).count()) === 0, `${name} S5 #${round}: Deleted debt stayed absent`);
          }
          assert((srv.body?.transactions || []).length === expectedFinalTxCount, `${name} S5 #${round}: Server tx count === ${expectedFinalTxCount}`);
        },
        {
          extraPeers: contactsExtraPeers,
          expectedPresentTxIds: mixRes.friendTxIds,
          expectedAbsentTxIds: txsAlreadyDeleted ? all70DebtIds : [],
          expectedPresentContactIds: contactsDeletedAll ? [] : all70ContactIds,
          expectedAbsentContactIds: contactsDeletedAll ? all70ContactIds : [],
          expectedArchivedCount: 0,
          staleBackupAttempt: {
            walletCash: 30000 + 5000,
            contacts: extraContacts,
            transactions: batch69.map((b) => b.transaction),
          },
        }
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
      { id: 'PW-1', tag: 'pw1', name: 'PW-1 (No Mix): 70 Offline Direct Txs + 15s Stability', actionMode: 'CREATE_ONLY', withMix: false },
      { id: 'PW-1B', tag: 'pw1b', name: 'PW-1B (+3/+3 Mix): 70 Offline Direct Txs + Mix + 15s Stability', actionMode: 'CREATE_ONLY', withMix: true },
      { id: 'PW-2', tag: 'pw2', name: 'PW-2 (No Mix): 70 Offline Direct -> UI Edit 3x + 15s Stability', actionMode: 'EDIT_3X', withMix: false },
      { id: 'PW-2B', tag: 'pw2b', name: 'PW-2B (+3/+3 Mix): 70 Offline Direct + Mix -> UI Edit 3x + 15s Stability', actionMode: 'EDIT_3X', withMix: true },
      { id: 'PW-3', tag: 'pw3', name: 'PW-3 (No Mix): 70 Offline Direct -> Edit 3x -> Partial & Full Settle + 15s Stability', actionMode: 'EDIT_PARTIAL_FULL', withMix: false },
      { id: 'PW-3B', tag: 'pw3b', name: 'PW-3B (+3/+3 Mix): 70 Offline Direct + Mix -> Edit 3x -> Partial & Full Settle + 15s Stability', actionMode: 'EDIT_PARTIAL_FULL', withMix: true },
      { id: 'PW-4', tag: 'pw4', name: 'PW-4 (No Mix): 70 Offline Direct -> Partial & Full Settle Only + 15s Stability', actionMode: 'SETTLE_ONLY', withMix: false },
      { id: 'PW-4B', tag: 'pw4b', name: 'PW-4B (+3/+3 Mix): 70 Offline Direct + Mix -> Partial & Full Settle Only + 15s Stability', actionMode: 'SETTLE_ONLY', withMix: true },
      { id: 'PW-5', tag: 'pw5', name: 'PW-5 (No Mix): 70 Offline Direct -> UI Delete + 15s Stability', actionMode: 'DELETE_ONLY', withMix: false },
      { id: 'PW-5B', tag: 'pw5b', name: 'PW-5B (+3/+3 Mix): 70 Offline Direct + Mix -> UI Delete + 15s Stability', actionMode: 'DELETE_ONLY', withMix: true },
      { id: 'PW-5-OfflineDelete', tag: 'pw5od', name: 'PW-5-OfflineDelete (No Mix): Delete Queued Direct Txs While Still Offline + 15s Stability', actionMode: 'OFFLINE_DELETE', withMix: false },
      { id: 'PW-5B-OfflineDelete', tag: 'pw5bod', name: 'PW-5B-OfflineDelete (+3/+3 Mix): Delete Queued Direct Txs While Still Offline + Mix + 15s Stability', actionMode: 'OFFLINE_DELETE', withMix: true },
      { id: 'PW-6', tag: 'pw6', name: 'PW-6 (No Mix): Edit 3x -> Partial/Full Settle -> Delete Settled (Zero Fake Cash) + 15s Stability', actionMode: 'EDIT_SETTLE_DELETE', withMix: false },
      { id: 'PW-6B', tag: 'pw6b', name: 'PW-6B (+3/+3 Mix): Edit 3x -> Partial/Full Settle -> Delete Settled + Mix + 15s Stability', actionMode: 'EDIT_SETTLE_DELETE', withMix: true },
    ];

    const contactScenarios = [
      { id: 'PW-7A', tag: 'pw7a', name: 'PW-7A (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete Contact + 15s Stability', variant: 'DELETE_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7A-Mix', tag: 'pw7am', name: 'PW-7A-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete Contact + 15s Stability', variant: 'DELETE_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7B', tag: 'pw7b', name: 'PW-7B (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Account Settle -> Archive x2/Restore -> Delete TX ONLY + 15s Stability', variant: 'DELETE_TX_ONLY', editBeforeSettle: true, settleMode: 'CARD_SETTLE_ACCOUNT', withMix: false },
      { id: 'PW-7B-Mix', tag: 'pw7bm', name: 'PW-7B-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Account Settle -> Archive x2/Restore -> Delete TX ONLY + 15s Stability', variant: 'DELETE_TX_ONLY', editBeforeSettle: true, settleMode: 'CARD_SETTLE_ACCOUNT', withMix: true },
      { id: 'PW-7C', tag: 'pw7c', name: 'PW-7C (No Mix): 70 Contacts + 70 Debts -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete TX then Delete Contact + 15s Stability', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7C-Mix', tag: 'pw7cm', name: 'PW-7C-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Edit 3x -> Partial+Full Settle -> Archive x2/Restore -> Delete TX then Contact + 15s Stability', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: true, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7D-SettleOnly', tag: 'pw7ds', name: 'PW-7D-SettleOnly (No Mix): 70 Contacts + 70 Debts -> Partial+Full Settle Only -> Archive x2/Restore -> Delete TX then Contact + 15s Stability', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: false, settleMode: 'PARTIAL_FULL', withMix: false },
      { id: 'PW-7D-SettleOnly-Mix', tag: 'pw7dsm', name: 'PW-7D-SettleOnly-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Partial+Full Settle Only -> Archive x2/Restore -> Delete TX then Contact + 15s Stability', variant: 'DELETE_TX_THEN_CONTACT', editBeforeSettle: false, settleMode: 'PARTIAL_FULL', withMix: true },
      { id: 'PW-7E', tag: 'pw7e', name: 'PW-7E (No Mix): 70 Contacts + 70 Debts -> Delete Active TX -> Archive x2/Restore -> Delete Contact + 15s Stability', variant: 'DELETE_TX_BEFORE_ARCHIVE', editBeforeSettle: false, withMix: false },
      { id: 'PW-7E-Mix', tag: 'pw7em', name: 'PW-7E-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Delete Active TX -> Archive x2/Restore -> Delete Contact + 15s Stability', variant: 'DELETE_TX_BEFORE_ARCHIVE', editBeforeSettle: false, withMix: true },
      { id: 'PW-7E-OfflineDelete', tag: 'pw7eod', name: 'PW-7E-OfflineDelete (No Mix): 70 Contacts + 70 Debts -> Offline Delete Debt & Contact + 15s Stability', variant: 'OFFLINE_DELETE_CONTACT_DEBT', editBeforeSettle: false, withMix: false },
      { id: 'PW-7E-OfflineDelete-Mix', tag: 'pw7eodm', name: 'PW-7E-OfflineDelete-Mix (+3/+3 Mix): 70 Contacts + 70 Debts + Mix -> Offline Delete Debt & Contact + 15s Stability', variant: 'OFFLINE_DELETE_CONTACT_DEBT', editBeforeSettle: false, withMix: true },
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
