/**
 * Comprehensive Batch-5+ & Deep 15-Second (6x 2.5s Reload) Stability E2E Suite
 *
 * Covers ALL 18 Units (5+ transactions/entities per action, concurrent/rapid UI & API execution,
 * followed by a Deep 3-Layer 15-Second Stability Check):
 *   - Pre-Round-1 authoritative Baseline (catches regressions before Round 1!)
 *   - Zero-Flicker MutationObserver inside the browser (catches transient DOM oscillation)
 *   - 6 real browser reloads every 2.5s (2.5s..15.0s), checking BOTH immediate post-reload AND
 *     post-pollLedger (~1.65s) inside every single round!
 *   - 3-Layer Parity on every round: Server (/api/sync/restore + notifications + friends)
 *     + DOM (Header balances, feed cards, archive, notifs) + Encrypted localStorage Vault
 *   - Stale Backup (2020-01-01) injection on primary & counterparties before Round 1
 *   - Live No-Reload Counterparty observation during the 15s window on bilateral units
 *
 * Usage:
 *   node scripts/verify-batch5-15s-stability-e2e.mjs
 *   E2E_FORCE_SPAWN_SERVER=true node scripts/verify-batch5-15s-stability-e2e.mjs
 *   node scripts/verify-batch5-15s-stability-e2e.mjs --filter=U6
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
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
const FILTER_ARG = (CLI_ARGS.find((a) => a.startsWith('--filter=')) || '').split('=')[1] || process.env.PW_FILTER || '';

let BASE_URL = (process.env.E2E_BASE_URL || process.env.TEST_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const BOT_SECRET = process.env.LIVE_TEST_BOT_SECRET || 'pw_batch5_deep15s_secret_2026';
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TEST_PASSWORD = 'Pass123!@#';

const STABILITY_ROUNDS = Math.max(1, Number(process.env.E2E_STABILITY_ROUNDS || 6));
const STABILITY_INTERVAL_MS = Math.max(0, Number(process.env.E2E_STABILITY_INTERVAL_MS || 2500));
const RELOAD_WINDOW_MS = Number(process.env.E2E_RELOAD_WINDOW_MS || STABILITY_ROUNDS * STABILITY_INTERVAL_MS);
const POLL_SETTLE_WAIT_MS = Math.max(400, Number(process.env.E2E_POLL_WAIT_MS || 1650));
const CONCURRENCY = Math.max(1, Number(process.env.E2E_CONCURRENCY || (process.env.CI ? 2 : 3)));

const collectedErrors = [];

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [B5-15S FAIL]: ${msg}`));
    throw new Error(`Batch5-15s Assertion failed: ${msg}`);
  }
}

function pass(msg) {
  console.log(greenText(`✅ [B5-15S PASS]: ${msg}`));
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseNumText(txt) {
  const s = String(txt || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/[٬,\u200E\u200F\s]/g, '');
  const m = s.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
}

const uidRun = `${Date.now().toString(36).slice(-3)}${Math.random().toString(36).slice(2, 5)}`;
let seqCounter = 0;
function nextUid(prefix) {
  seqCounter += 1;
  return `${prefix}_${uidRun}_${seqCounter}`;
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
    } catch {}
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
      MAIL_MODE: 'mock',
      LIVE_TEST_BOT_SECRET: BOT_SECRET,
      DISABLE_HMR: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let bootLogs = '';
  child.stdout?.on('data', (d) => { bootLogs += d.toString(); });
  child.stderr?.on('data', (d) => { bootLogs += d.toString(); });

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
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, ok: res.ok, body: data };
}

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'b5_dev_1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `Registered ${username} (status=${reg.status}, err=${reg.body?.error})`);
  const user = reg.body?.user;
  const regToken = reg.body?.token;
  assert(Boolean(user?.id), `Got user.id for ${username}`);

  const otpRes = await apiReq(
    '/api/auth/send-verify-email-otp',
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
  assert(login.status === 200 && Boolean(login.body?.token), `Logged in ${username} (${deviceId})`);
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
    { token: uA.token, bypassCooldown: true }
  );
  assert(send.status === 200 && send.body?.success, `Friend req ${uA.user.username} -> ${uB.user.username}`);

  const list = await apiReq(
    `/api/friends/requests?username=${encodeURIComponent(uB.user.username)}&userId=${encodeURIComponent(uB.user.id)}`,
    'GET',
    null,
    { token: uB.token }
  );
  const reqItem = (list.body?.incoming || []).find(
    (r) => String(r.senderUsername || '').toLowerCase() === uA.user.username.toLowerCase() && r.status === 'PENDING'
  );
  assert(Boolean(reqItem?.id), `Found pending friend req for ${uB.user.username}`);

  const accept = await apiReq(
    '/api/friends/respond',
    'POST',
    { requestId: reqItem.id, action: 'ACCEPT', username: uB.user.username, userId: uB.user.id },
    { token: uB.token }
  );
  assert(accept.status === 200 && accept.body?.success, `Friend req accepted by ${uB.user.username}`);
}

async function seedWalletCash(auth, walletCash = 20000, currency = 'USD') {
  const res = await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, walletCash, currency, mode: 'ONLINE' },
    { token: auth.token }
  );
  assert(res.status === 200 && res.body?.success === true, `Seeded ${walletCash} ${currency} for ${auth.user.username}`);
}

async function restoreLedger(auth) {
  return apiReq(
    '/api/sync/restore',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' },
    { token: auth.token }
  );
}

async function getServerNotifs(auth) {
  const res = await apiReq(`/api/notifications?username=${encodeURIComponent(auth.user.username)}`, 'GET', null, { token: auth.token });
  return res.body?.notifications || [];
}

async function getServerFriends(auth) {
  const res = await apiReq(
    `/api/friends/requests?username=${encodeURIComponent(auth.user.username)}&userId=${encodeURIComponent(auth.user.id)}`,
    'GET',
    null,
    { token: auth.token }
  );
  return {
    friends: (res.body?.friends || []).map((f) => String(f || '').replace(/^@+/, '').toLowerCase()).sort(),
    incoming: (res.body?.incoming || []).filter((r) => r && r.status === 'PENDING').map((r) => String(r.id)).sort(),
    outgoing: (res.body?.outgoing || []).filter((r) => r && r.status === 'PENDING').map((r) => String(r.id)).sort(),
  };
}

function trackPageErrors(page, label, controller) {
  page.on('response', async (res) => {
    if (res.status() >= 400 && !controller.allowExpectedNetworkErrors) {
      let bodyText = '';
      try { bodyText = await res.text(); } catch {}
      console.error(`[HTTP ${res.status()}:${label}] ${res.url()} -> ${bodyText}`);
    }
  });
  page.on('pageerror', (err) => {
    if (!controller.allowExpectedNetworkErrors) {
      collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text() || '';
      if (
        controller.allowExpectedNetworkErrors &&
        /Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|409 \(Conflict\)|403 \(Forbidden\)|status of 409|status of 403|NetworkError|fetch/i.test(txt)
      ) {
        return;
      }
      if (/status of 403|403 \(Forbidden\)|status of 409|409 \(Conflict\)/i.test(txt) && controller.allow403Or409) {
        return;
      }
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });
}

/**
 * Opens an authenticated page with:
 *  - Optional `bypassRateLimits` header injection (`x-live-test-secret` + `x-bypass-cooldown`)
 *  - Optional `offlineCapable` static asset caching & `navigator.onLine` toggle
 *  - Zero-Flicker MutationObserver watching header balances & absent notes
 */
async function openAuthenticatedPage(browser, authSession, label, opts = {}) {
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
    ({ session, acc, devId, seedTab }) => {
      try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch {}
      try {
        Object.defineProperty(Navigator.prototype, 'onLine', {
          configurable: true,
          get: () => {
            try { return sessionStorage.getItem('__b5_offline') !== '1'; } catch { return true; }
          },
        });
      } catch {}
      if (devId) localStorage.setItem('fs_device_id', devId);
      if (!sessionStorage.getItem('__b5_seeded')) {
        sessionStorage.setItem('__b5_seeded', '1');
        if (!localStorage.getItem('fairshare_auth_session_v1')) {
          localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
          localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
          localStorage.setItem('fairshare_active_account_id_v1', acc.id);
          localStorage.setItem('fairshare_active_tab_v1', seedTab || 'CONTACTS');
          localStorage.setItem('fairshare_contacts_view_tab_v3', 'FRIENDS');
        }
      }

      // Zero-Flicker Observer: tracks header balance & forbidden text appearances from t=0 after every reload
      window.__fsFlickerLog = {
        walletSamples: [],
        forbiddenHits: [],
        activeMonitor: false,
      };
      const parseNum = (s) => {
        const clean = String(s || '')
          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
          .replace(/٫/g, '.')
          .replace(/[٬,\u200E\u200F\s]/g, '');
        const m = clean.match(/-?\d+(\.\d+)?/);
        return m ? parseFloat(m[0]) : null;
      };
      const sampleHeader = () => {
        try {
          if (!window.__fsFlickerLog?.activeMonitor) return;
          const h = document.querySelector('header');
          if (!h) return;
          const cards = h.querySelectorAll('div.rounded-2xl');
          let wallet = null;
          let owed = null;
          let iOwe = null;
          cards.forEach((c) => {
            const txt = c.textContent || '';
            if (txt.includes('محفظتك') || txt.includes('الرصيد المتاح') || txt.includes('المحفظة')) {
              const sp = c.querySelector('span.text-2xl');
              if (sp) wallet = parseNum(sp.textContent);
            }
            if (txt.includes('صافي الديون المعلقة')) {
              const divs = Array.from(c.querySelectorAll('div'));
              for (const d of divs) {
                const dt = d.textContent || '';
                if (dt.includes('لك (أعطيتهم):')) owed = Math.abs(parseNum(dt.split(':').pop()) ?? 0);
                if (dt.includes('عليك (أخذت منهم):')) iOwe = Math.abs(parseNum(dt.split(':').pop()) ?? 0);
              }
            }
          });
          if (wallet !== null) {
            const arr = window.__fsFlickerLog.walletSamples;
            const last = arr[arr.length - 1];
            const key = `${wallet}|${owed}|${iOwe}`;
            if (!last || last.key !== key) {
              arr.push({ key, wallet, owed, iOwe, t: performance.now() });
            }
          }
          const forbidden = JSON.parse(sessionStorage.getItem('__b5_forbidden_notes') || '[]');
          if (Array.isArray(forbidden) && forbidden.length > 0) {
            const bodyTxt = document.body?.textContent || '';
            for (const fn of forbidden) {
              if (fn && bodyTxt.includes(fn)) {
                window.__fsFlickerLog.forbiddenHits.push({ note: fn, t: performance.now() });
              }
            }
          }
        } catch {}
      };
      const startObserver = () => {
        try {
          const obs = new MutationObserver(() => sampleHeader());
          obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        } catch {}
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObserver);
      } else {
        startObserver();
      }
    },
    {
      session: { user: userObj, token: authSession.token },
      acc: userAcc,
      devId: authSession.deviceId || 'b5_dev_1',
      seedTab: opts.seedTab || 'CONTACTS',
    }
  );

  const staticAssetCache = new Map();
  const controller = {
    isOffline: false,
    allowExpectedNetworkErrors: false,
    allow403Or409: false,
    injectTestHeaders: opts.injectTestHeaders !== false,
  };

  await context.route('**/*', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    const isApi = urlStr.includes('/api/');

    if (controller.isOffline) {
      if (isApi) {
        await route.abort('internetdisconnected');
        return;
      }
      if (req.method() === 'GET') {
        const cached = staticAssetCache.get(urlStr);
        if (cached) {
          await route.fulfill({ status: cached.status, headers: cached.headers, body: cached.body });
          return;
        }
      }
      await route.abort('internetdisconnected');
      return;
    }

    if (urlStr.startsWith('https://fonts.googleapis.com/') || urlStr.startsWith('https://fonts.gstatic.com/')) {
      await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' });
      return;
    }

    if (isApi && controller.injectTestHeaders) {
      const headers = {
        ...req.headers(),
        'x-live-test-secret': BOT_SECRET,
        'x-bypass-cooldown': 'true',
      };
      await route.continue({ headers }).catch(() => {});
      return;
    }

    if (opts.offlineCapable && !isApi && req.method() === 'GET' && urlStr.startsWith(BASE_URL)) {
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
  trackPageErrors(page, label, controller);
  const initRestorePromise = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await waitForAuthenticatedShell(page);
  await initRestorePromise;
  await page.waitForTimeout(200);

  const setOfflineMode = async (offline) => {
    controller.isOffline = offline;
    controller.allowExpectedNetworkErrors = offline;
    await page.evaluate((off) => {
      if (off) sessionStorage.setItem('__b5_offline', '1');
      else sessionStorage.removeItem('__b5_offline');
      window.dispatchEvent(new Event(off ? 'offline' : 'online'));
    }, offline);
    await context.setOffline(offline);
    await page.waitForTimeout(150);
  };

  return { context, page, controller, setOfflineMode };
}

async function waitForAuthenticatedShell(page) {
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
}

async function unlockPinIfLocked(page, pinCode) {
  if (!pinCode) return;
  const lockHeading = page.getByText('حسابك مقفل بأمان').first();
  await lockHeading.waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
  for (let attempt = 0; attempt < 2; attempt++) {
    const isLocked = await lockHeading.isVisible().catch(() => false);
    if (!isLocked) {
      await page.waitForTimeout(350);
      if (!(await lockHeading.isVisible().catch(() => false))) break;
    }
    for (const d of String(pinCode)) {
      await page.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
      await page.waitForTimeout(45);
    }
    await page.locator('aside').waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);
  }
}

async function triggerAndWaitApi(page, urlPart, triggerFn, opts = {}) {
  const expectedStatuses = opts.statuses || [200, 201];
  const matchesUrl = (u) =>
    Array.isArray(urlPart)
      ? urlPart.some((p) => u.includes(p))
      : urlPart instanceof RegExp
      ? urlPart.test(u)
      : u.includes(urlPart);
  const respPromise = page
    .waitForResponse(
      (r) => matchesUrl(r.url()) && (opts.anyStatus || expectedStatuses.includes(r.status())),
      { timeout: opts.timeout || 15000 }
    )
    .catch((err) => {
      throw new Error(`triggerAndWaitApi(${JSON.stringify(urlPart)}) failed: ${err?.message || err}`);
    });
  await triggerFn();
  return respPromise;
}

async function clickDesktopTab(page, nameRegex) {
  await page.locator('aside').getByRole('button', { name: nameRegex }).first().click();
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
}

async function selectQuickInputType(form, optionLabel) {
  await form.locator('button[aria-haspopup="listbox"]').first().click();
  await form.locator('[role="listbox"]').getByRole('option', { name: optionLabel, exact: true }).click();
}

async function confirmVerificationModal(page, actionType = 'CONFIRM') {
  const modal = page.locator('div.fixed.inset-0').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });
  const cb = modal.locator('input[type="checkbox"]').first();
  if ((await cb.count()) > 0 && !(await cb.isChecked())) {
    await cb.check();
  }
  const btnName = actionType === 'CONFIRM' ? 'الموافقة على الطلب' : 'رفض الطلب';
  await triggerAndWaitApi(page, '/api/transactions/respond-online', () =>
    modal.getByRole('button', { name: btnName }).click()
  );
}

async function getDisplayedHeaderBalances(page, ensureContactsTab = true) {
  const walletCard = page.locator('header div.rounded-2xl', { hasText: /محفظتك|الرصيد المتاح|المحفظة/ }).first();
  if (ensureContactsTab && (await walletCard.count()) === 0) {
    await clickDesktopTab(page, /الأشخاص والأرصدة/);
  }
  const netCard = page.locator('header div.rounded-2xl', { hasText: 'صافي الديون المعلقة' }).first();
  await walletCard.waitFor({ state: 'visible', timeout: 10000 });
  const walletCash = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
  const netDebt = parseNumText(await netCard.locator('span.text-2xl').first().textContent());
  const youOwe = Math.abs(parseNumText(await netCard.locator('div', { hasText: 'عليك (أخذت منهم):' }).last().textContent()));
  const owedToYou = Math.abs(parseNumText(await netCard.locator('div', { hasText: 'لك (أعطيتهم):' }).last().textContent()));
  return { walletCash, netDebt, youOwe, owedToYou };
}

async function ensureFeedCardExpanded(page, noteText) {
  await clickDesktopTab(page, /سجل المعاملات/);
  const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
  await card.waitFor({ state: 'visible', timeout: 10000 });
  const btn = card.getByRole('button', {
    name: /تعديل المعاملة|طلب تعديل المعاملة|تأكيد السداد|طلب تأكيد السداد|تمديد المهلة|طلب تمديد المهلة|تنازل|تذكير|حذف المعاملة|إلغاء وحذف/,
  }).first();
  if ((await btn.count()) === 0) {
    await card.locator('> div').first().click();
    await page.waitForTimeout(140);
  }
  return card;
}

async function createBilateralViaUI(page, spec) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  if (spec.kind === 'EXPENSE_REQ' || spec.kind === 'INCOME_REQ') {
    await selectQuickInputType(form, spec.kind === 'INCOME_REQ' ? 'عوائد' : 'مصاريف');
    await form.getByRole('button', { name: spec.kind === 'INCOME_REQ' ? /طلب عائد من صديق/ : /طلب سداد المصروف/ }).click();
  } else {
    await selectQuickInputType(form, spec.flow === 'BORROW' ? 'دين عليك' : 'دين لك');
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
  }
  if (spec.dated) {
    await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
  } else {
    await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
  }
  if (spec.currency) {
    const curSel = form.locator('select').first();
    if ((await curSel.count()) > 0) await curSel.selectOption(spec.currency);
  }
  if (spec.ratePolicy) {
    await form.getByRole('button', { name: spec.ratePolicy === 'FLOATING_MARKET_RATE' ? /سعر الصرف وقت السداد الفعلي/ : /تثبيت المقابل بسعر اليوم/ }).first().click().catch(() => {});
  }
  const friendIn = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
  await friendIn.click();
  await friendIn.fill(spec.friendUsername);
  await form.locator('button', { hasText: `@${spec.friendUsername}` }).first().click();
  await form.getByPlaceholder('0.00').fill(String(spec.amount));
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  const resp = await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
    form.locator('button[type="submit"]').click()
  );
  assert(resp.status() === 200 || resp.status() === 201, `createBilateralViaUI ${spec.note} status=${resp.status()}`);
  await page.waitForTimeout(80);
}

async function createDirectViaUI(page, spec) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  if (spec.kind === 'EXPENSE' || spec.kind === 'INCOME') {
    await selectQuickInputType(form, spec.kind === 'INCOME' ? 'عوائد' : 'مصاريف');
    await form.getByRole('button', { name: spec.kind === 'INCOME' ? /عائد شخصي مباشر/ : /مصروف شخصي مباشر/ }).click();
    if (spec.dated) {
      await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
    } else {
      await form.getByRole('button', { name: 'بدون أجل', exact: true }).click().catch(() => {});
    }
  } else {
    await selectQuickInputType(form, spec.flow === 'BORROW' ? 'دين عليك' : 'دين لك');
    await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
    if (spec.dated) {
      await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
    } else {
      await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
    }
    const contactIn = form.getByPlaceholder(/اختر أو اكتب اسم جهة الاتصال/);
    await contactIn.click();
    await contactIn.fill(spec.contactName);
    const existingOpt = form.locator('button', { hasText: spec.contactName }).first();
    if ((await existingOpt.count()) > 0 && (await existingOpt.isVisible().catch(() => false))) {
      await existingOpt.click();
    }
  }
  if (spec.currency) {
    const curSel = form.locator('select').first();
    if ((await curSel.count()) > 0) await curSel.selectOption(spec.currency);
  }
  if (spec.ratePolicy) {
    await form.getByRole('button', { name: spec.ratePolicy === 'FLOATING_MARKET_RATE' ? /سعر الصرف وقت السداد الفعلي/ : /تثبيت المقابل بسعر اليوم/ }).first().click().catch(() => {});
  }
  await form.getByPlaceholder('0.00').fill(String(spec.amount));
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  const dialog = page.locator('div[role="dialog"]').last();
  if (spec.isOffline) {
    await form.locator('button[type="submit"]').click();
  } else {
    const resp = await triggerAndWaitApi(
      page,
      ['/api/transactions/create-direct', '/api/sync/backup'],
      () => form.locator('button[type="submit"]').click()
    );
    assert(resp.status() === 200 || resp.status() === 201, `createDirectViaUI ${spec.note} status=${resp.status()}`);
  }
  await dialog.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(80);
}

async function deleteDirectTxUI(page, noteText, isOnline = true) {
  const card = await ensureFeedCardExpanded(page, noteText);
  await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().click();
  const confirmBtn = page.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
  if (isOnline) {
    await triggerAndWaitApi(page, '/api/transactions/delete-direct', () => confirmBtn.click());
  } else {
    await confirmBtn.click();
  }
  await page.waitForTimeout(80);
}

function buildLargeDataUrl(minBytes = 70000) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const dim = Math.max(160, Math.ceil(Math.sqrt(minBytes / 3)) + 10);
  const raw = Buffer.alloc(dim * (1 + dim * 3));
  for (let y = 0; y < dim; y++) {
    const rowOff = y * (1 + dim * 3);
    raw[rowOff] = 0;
    for (let x = 0; x < dim; x++) {
      const pxOff = rowOff + 1 + x * 3;
      raw[pxOff] = (x * 73 + y * 139) & 0xff;
      raw[pxOff + 1] = 185;
      raw[pxOff + 2] = 129;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dim, 0);
  ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = zlib.deflateSync(raw, { level: 0 });
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

async function solveAntiBotChallenge(page, scope = page) {
  const shieldBox = scope.locator('div', { hasText: 'أنا لست روبوتًا' }).filter({ hasText: 'FairShare Shield' }).first();
  await shieldBox.waitFor({ state: 'visible', timeout: 8000 });
  const box = await shieldBox.boundingBox();
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const challengeRespPromise = page.waitForResponse(
    (res) => res.url().includes('/api/auth/bot-challenge') && res.request().method() === 'GET' && res.status() === 200,
    { timeout: 8000 }
  );
  await shieldBox.getByText('أنا لست روبوتًا').first().click();
  const challengeResp = await challengeRespPromise;
  const challengeJson = await challengeResp.json();
  assert(Boolean(challengeJson?.challengeId), 'Received AntiBotChallenge challengeId');
  const ansInput = scope.getByPlaceholder('اكتب الناتج هنا...');
  await ansInput.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(700);
  const ansRes = await apiReq(`/api/test/bot-challenge-answer?challengeId=${encodeURIComponent(challengeJson.challengeId)}`, 'GET');
  assert(ansRes.status === 200 && typeof ansRes.body?.answer === 'number', 'Fetched AntiBotChallenge answer');
  await ansInput.fill(String(ansRes.body.answer));
  await ansInput.locator('xpath=following-sibling::button[1]').click();
  await scope.getByText('تم التحقق البشري بنجاح').first().waitFor({ state: 'visible', timeout: 8000 });
}

/**
 * Capture canonical 3-layer snapshot (Server 6 domains + Encrypted Vault) for an auth session & page
 */
async function captureServerSnapshot(auth) {
  const [srv, notifs, friendInfo] = await Promise.all([
    restoreLedger(auth),
    getServerNotifs(auth),
    getServerFriends(auth),
  ]);
  const txs = srv.body?.transactions || [];
  const contacts = srv.body?.contacts || [];
  const activeContacts = contacts.filter((c) => c && !c.isArchived);
  // FairShare sign convention: contact.netBalanceUSD < 0 => OWES_YOU (لك), > 0 => YOU_OWE (عليك)
  const owedToMe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) < -0.005 ? Math.abs(Number(c.netBalanceUSD)) : 0), 0));
  const iOwe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) > 0.005 ? Number(c.netBalanceUSD) : 0), 0));

  const peerNetMap = new Map();
  for (const c of activeContacts) {
    const humanSignedNet = round2(-(Number(c.netBalanceUSD || 0))); // + = لك (owed to me), - = عليك (I owe)
    const keys = [
      String(c.username || '').trim().toLowerCase().replace(/^@+/, ''),
      String(c.name || '').trim().toLowerCase().replace(/^@+/, ''),
    ].filter(Boolean);
    for (const k of keys) {
      peerNetMap.set(k, humanSignedNet);
    }
  }

  const txIdSet = new Set();
  for (const t of txs) {
    if (t.id) {
      txIdSet.add(String(t.id));
      txIdSet.add(String(t.id).replace(/^tx_mirror_/, ''));
    }
    if (t.originalTxId) txIdSet.add(String(t.originalTxId));
  }

  return {
    srv,
    notifs,
    friendInfo,
    txIdSet,
    contactIdSet: new Set(contacts.map((c) => String(c.id))),
    peerNetMap,
    snap: {
      walletCash: round2(srv.body?.walletCash ?? 0),
      walletCurrency: String(srv.body?.walletCurrency || 'USD'),
      owedToMe,
      iOwe,
      perPersonNet: activeContacts
        .map((c) => `${String(c.id)}:${String(c.username || c.name || '').replace(/^@+/, '').toLowerCase()}:${round2(Number(c.netBalanceUSD || 0))}`)
        .sort(),
      txCount: txs.length,
      txStates: txs
        .map(
          (t) =>
            `${t.id}:${round2(Number(t.remainingAmount ?? Math.abs(t.originalAmount ?? t.signedAmount ?? 0)))}:${Boolean(t.settled)}:${String(t.status || '')}:${String(t.dueDate || '')}:${Boolean(t.isArchived)}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`
        )
        .sort(),
      archivedContactIds: contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
      archivedTxIds: txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort(),
      friendsSnapshot: friendInfo,
      notifStates: notifs.map((n) => `${String(n.id)}:${Boolean(n.read || n.isRead)}`).sort(),
      unreadNotifCount: notifs.filter((n) => !n.read && !n.isRead).length,
    },
  };
}

async function captureVaultSnapshot(page, userId) {
  return page.evaluate(async (uid) => {
    const { storageService } = await import('/src/services/storageService.ts');
    const txs = storageService.getTransactions(uid, 'ONLINE') || [];
    const contacts = storageService.getContacts(uid, 'ONLINE') || [];
    const cash = storageService.getWalletCash(uid, 'ONLINE');
    return {
      cash: Math.round((Number(cash) || 0) * 100) / 100,
      txIds: txs.map((t) => String(t.id)),
      txOrigIds: txs.map((t) => String(t.originalTxId || '')).filter(Boolean),
      contactIds: contacts.map((c) => String(c.id)),
    };
  }, userId);
}

/**
 * Verifies person/friend net balance cards in the DOM under "الأشخاص والأرصدة".
 * expectedNet convention: > 0 means "لك" (they owe you), < 0 means "عليك" (you owe them), 0 means "مسوّى".
 */
async function verifyPeerBalancesInDom(page, peerSpecs, tag) {
  if (!page || !Array.isArray(peerSpecs) || peerSpecs.length === 0) return;
  await clickDesktopTab(page, /الأشخاص والأرصدة/);
  const byTab = new Map();
  for (const sp of peerSpecs) {
    const t = sp.tab === 'LOCAL' ? 'LOCAL' : 'FRIENDS';
    if (!byTab.has(t)) byTab.set(t, []);
    byTab.get(t).push(sp);
  }
  for (const [tabKey, specs] of byTab.entries()) {
    const btnRegex = tabKey === 'LOCAL' ? /جهات الاتصال/ : /الأصدقاء/;
    await page.getByRole('button', { name: btnRegex }).first().click();
    await page.waitForTimeout(100);
    for (const sp of specs) {
      const candidates = (Array.isArray(sp.match) ? sp.match : [sp.match, sp.altMatch].filter(Boolean))
        .map((s) => String(s || '').trim())
        .filter(Boolean);
      const normCandidates = candidates.map((c) => c.replace(/^@+/, '').toLowerCase());
      const matchingCardData = await page.evaluate((cands) => {
        const cards = Array.from(document.querySelectorAll('div.rounded-2xl'));
        const hits = [];
        for (const card of cards) {
          const h4 = card.querySelector('h4');
          if (!h4) continue;
          const h4Text = (h4.textContent || '').trim().toLowerCase();
          const titleText = (h4.querySelector('span')?.textContent || h4Text).trim().toLowerCase();
          const matched = cands.some((c) =>
            titleText === c ||
            titleText === `@${c}` ||
            titleText.includes(`(@${c})`) ||
            h4Text.includes(`(@${c})`) ||
            new RegExp(`(^|[\\s(@])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s)@])`).test(titleText)
          );
          if (!matched) continue;
          const badge = card.querySelector('div.font-mono.whitespace-nowrap');
          hits.push({
            h4: h4.textContent || '',
            badge: badge ? (badge.textContent || '').trim() : '',
          });
        }
        return hits;
      }, normCandidates);

      if (sp.absent) {
        assert(
          matchingCardData.length === 0,
          `${tag}: expected absent ${tabKey} card for ${candidates.join('/')}, found ${matchingCardData.length}`
        );
        continue;
      }

      assert(
        matchingCardData.length === 1,
        `${tag}: expected exactly 1 ${tabKey} card for ${candidates.join('/')}, found ${matchingCardData.length}`
      );
      const badgeTxt = matchingCardData[0].badge;
      let actualNet = NaN;
      if (/مسوّى|Settled/i.test(badgeTxt)) {
        actualNet = 0;
      } else if (/لك|owes you/i.test(badgeTxt)) {
        actualNet = Math.abs(parseNumText(badgeTxt));
      } else if (/عليك|you owe/i.test(badgeTxt)) {
        actualNet = -Math.abs(parseNumText(badgeTxt));
      }
      const tol = sp.tolerance ?? 0.25;
      assert(
        !Number.isNaN(actualNet) && Math.abs(actualNet - Number(sp.expectedNet ?? 0)) <= tol,
        `${tag}: People card [${candidates[0]}] expected net=${sp.expectedNet} (+لك/-عليك), got DOM "${badgeTxt}" (parsed=${actualNet})`
      );
    }
  }
}

async function assertEntityBalances(bundle, page, spec, tag, opts = {}) {
  const tol = spec.cashTolerance ?? spec.tolerance ?? 0.25;
  if (bundle?.snap) {
    if (spec.expectedWalletCash !== undefined) {
      assert(
        Math.abs(bundle.snap.walletCash - spec.expectedWalletCash) <= tol,
        `${tag}: server walletCash=${bundle.snap.walletCash} vs expected=${spec.expectedWalletCash}`
      );
    }
    const expSrvOwed = spec.expectedContactsOwedToMe ?? spec.expectedOwedToMe;
    if (expSrvOwed !== undefined) {
      assert(
        Math.abs(bundle.snap.owedToMe - expSrvOwed) <= tol,
        `${tag}: server owedToMe=${bundle.snap.owedToMe} vs expected=${expSrvOwed}`
      );
    }
    const expSrvYouOwe = spec.expectedContactsYouOwe ?? spec.expectedYouOwe;
    if (expSrvYouOwe !== undefined) {
      assert(
        Math.abs(bundle.snap.iOwe - expSrvYouOwe) <= tol,
        `${tag}: server iOwe=${bundle.snap.iOwe} vs expected=${expSrvYouOwe}`
      );
    }
    if (Array.isArray(spec.expectedPeerBalances)) {
      for (const pb of spec.expectedPeerBalances) {
        if (pb.domOnly) continue;
        const cands = (Array.isArray(pb.match) ? pb.match : [pb.match, pb.altMatch].filter(Boolean))
          .map((s) => String(s || '').trim().toLowerCase().replace(/^@+/, ''))
          .filter(Boolean);
        if (pb.absent) {
          if (pb.tab !== 'LOCAL') {
            for (const c of cands) {
              assert(!bundle.friendInfo.friends.includes(c), `${tag}: server friend @${c} should be absent`);
            }
          }
          continue;
        }
        let srvNet;
        for (const c of cands) {
          if (bundle.peerNetMap.has(c)) {
            srvNet = bundle.peerNetMap.get(c);
            break;
          }
        }
        if (srvNet === undefined && Number(pb.expectedNet ?? 0) === 0 && pb.allowMissingZero) {
          srvNet = 0;
        }
        assert(
          srvNet !== undefined && Math.abs(srvNet - Number(pb.expectedNet ?? 0)) <= (pb.tolerance ?? tol),
          `${tag}: server peer [${cands[0]}] net=${srvNet} vs expected=${pb.expectedNet}`
        );
      }
    }
  }

  if (page && !spec.skipHeaderDomCheck) {
    const needHeaderCheck =
      spec.expectedWalletCash !== undefined ||
      spec.expectedHeaderOwedToMe !== undefined ||
      spec.expectedOwedToMe !== undefined ||
      spec.expectedHeaderYouOwe !== undefined ||
      spec.expectedYouOwe !== undefined;
    if (needHeaderCheck) {
      const domBal = await getDisplayedHeaderBalances(page, opts.ensureContactsTab ?? false);
      if (spec.expectedWalletCash !== undefined) {
        assert(
          Math.abs(domBal.walletCash - spec.expectedWalletCash) <= tol,
          `${tag}: DOM walletCash=${domBal.walletCash} vs expected=${spec.expectedWalletCash}`
        );
      }
      const expHdrOwed = spec.expectedHeaderOwedToMe ?? spec.expectedOwedToMe;
      if (expHdrOwed !== undefined) {
        assert(
          Math.abs(domBal.owedToYou - expHdrOwed) <= tol,
          `${tag}: DOM Header لك=${domBal.owedToYou} vs expected=${expHdrOwed}`
        );
      }
      const expHdrYouOwe = spec.expectedHeaderYouOwe ?? spec.expectedYouOwe;
      if (expHdrYouOwe !== undefined) {
        assert(
          Math.abs(domBal.youOwe - expHdrYouOwe) <= tol,
          `${tag}: DOM Header عليك=${domBal.youOwe} vs expected=${expHdrYouOwe}`
        );
      }
      if (expHdrOwed !== undefined && expHdrYouOwe !== undefined && !Number.isNaN(domBal.netDebt)) {
        const expNetDebt = round2(expHdrYouOwe - expHdrOwed);
        assert(
          Math.abs(domBal.netDebt - expNetDebt) <= tol,
          `${tag}: DOM Header صافي الديون المعلقة=${domBal.netDebt} vs expected=${expNetDebt}`
        );
      }
    }
  }

  if (page && opts.checkPeopleCards && Array.isArray(spec.expectedPeerBalances) && spec.expectedPeerBalances.length > 0) {
    await verifyPeerBalancesInDom(page, spec.expectedPeerBalances, tag);
  }
}

/**
 * DEEP 15-SECOND MULTI-RELOAD STABILITY VERIFIER:
 * 1) Captures authoritative Baseline BEFORE Round 1 and BEFORE staleBackupAttempt!
 * 2) Injects stale (2020-01-01) backup on primary & counterparties.
 * 3) Runs 6 real browser reloads across 15s (t = 2.5s, 5.0s, 7.5s, 10.0s, 12.5s, 15.0s).
 * 4) Inside EVERY single round:
 *    - Checks Zero-Flicker MutationObserver hits (forbidden notes & header balance flips)
 *    - Performs immediate check -> waits 1650ms for background pollLedger tick -> performs post-poll check!
 *    - Verifies 3 layers: Server 6-domain snapshot === pre-Round-1 Baseline + DOM header + People cards + Encrypted Vault!
 *    - Checks counterparty browsers/servers AND live NO-RELOAD counterparty pages across all 6 rounds!
 */
async function verifyDeepBatch15s(page, verifyFn, label, opts = {}) {
  const rounds = STABILITY_ROUNDS;
  const totalMs = opts.totalMs ?? RELOAD_WINDOW_MS;
  const counterparties = Array.isArray(opts.counterparties) ? opts.counterparties : [];
  const liveNoReloadPages = Array.isArray(opts.liveNoReloadPages) ? opts.liveNoReloadPages : [];

  const assertDomainState = (bundle, metaOpts, tag) => {
    for (const reqId of metaOpts.requiredTxIds || []) {
      assert(bundle.txIdSet.has(String(reqId)), `${tag}: required tx ${reqId} missing`);
    }
    for (const absId of metaOpts.absentTxIds || []) {
      assert(!bundle.txIdSet.has(String(absId)), `${tag}: deleted/cancelled tx ${absId} resurrected`);
    }
    for (const reqCid of metaOpts.requiredContactIds || []) {
      assert(bundle.contactIdSet.has(String(reqCid)), `${tag}: required contact ${reqCid} missing`);
    }
    for (const absCid of metaOpts.absentContactIds || []) {
      assert(!bundle.contactIdSet.has(String(absCid)), `${tag}: deleted contact ${absCid} resurrected`);
    }
    const frSet = new Set(bundle.friendInfo.friends);
    for (const reqFr of metaOpts.requiredFriendUsernames || []) {
      assert(frSet.has(String(reqFr).toLowerCase()), `${tag}: friend @${reqFr} missing`);
    }
    for (const absFr of metaOpts.absentFriendUsernames || []) {
      assert(!frSet.has(String(absFr).toLowerCase()), `${tag}: unfriended @${absFr} resurrected`);
    }
  };

  // 1) Pre-Round-1 Authoritative Baseline BEFORE staleBackupAttempt & BEFORE Reload #1!
  let preBaseline = null;
  if (opts.auth) {
    await page.waitForTimeout(250);
    preBaseline = await captureServerSnapshot(opts.auth);
    assertDomainState(preBaseline, opts, `${label} [pre-Round-1]`);
    await assertEntityBalances(preBaseline, page, opts, `${label} [pre-Round-1]`, {
      ensureContactsTab: !opts.skipHeaderDomCheck,
      checkPeopleCards: !opts.skipPeopleCardsCheck,
    });
    await page.evaluate((forbiddenNotes) => {
      try { sessionStorage.setItem('__b5_forbidden_notes', JSON.stringify(forbiddenNotes || [])); } catch {}
    }, opts.absentNotes || []);
  }

  const cpBaselines = new Map();
  for (const cp of counterparties) {
    if (!cp.auth) continue;
    const cpPre = await captureServerSnapshot(cp.auth);
    assertDomainState(cpPre, cp, `${label} [peer:${cp.auth.user.username} pre-Round-1]`);
    await assertEntityBalances(cpPre, cp.page || null, cp, `${label} [peer:${cp.auth.user.username} pre-Round-1]`, {
      ensureContactsTab: Boolean(cp.page && !cp.skipHeaderDomCheck),
      checkPeopleCards: Boolean(cp.page && !cp.skipPeopleCardsCheck),
    });
    cpBaselines.set(cp.auth.user.username, cpPre.snap);
  }

  // 2) Stale Backup Anti-Revert Injection
  const runStaleBackup = async (targetAuth, staleSpec, targetLabel) => {
    if (!targetAuth || !staleSpec) return;
    const staleIso = '2020-01-01T00:00:00.000Z';
    const preSrv = await restoreLedger(targetAuth);
    const stalePayload = typeof staleSpec === 'object' ? staleSpec : {};
    const staleRes = await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: targetAuth.user.id,
        accountId: targetAuth.user.id,
        username: targetAuth.user.username,
        mode: 'ONLINE',
        walletCash: stalePayload.walletCash ?? 999999,
        contacts: (stalePayload.contacts || preSrv.body?.contacts || []).map((c) => ({ ...c, updatedAt: staleIso })),
        transactions: (stalePayload.transactions || preSrv.body?.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
        clientUpdatedAt: staleIso,
      },
      { token: targetAuth.token, bypassCooldown: true }
    );
    assert([200, 400, 409, 429].includes(staleRes.status), `${targetLabel}: stale backup status=${staleRes.status}`);
  };

  if (opts.auth && opts.staleBackupAttempt) {
    await runStaleBackup(opts.auth, opts.staleBackupAttempt, label);
  }
  for (const cp of counterparties) {
    if (cp.auth && cp.staleBackupAttempt) {
      await runStaleBackup(cp.auth, cp.staleBackupAttempt, `${label} [peer:${cp.auth.user.username}]`);
    }
  }

  // Enable Zero-Flicker MutationObserver
  await page.evaluate(() => {
    if (window.__fsFlickerLog) {
      window.__fsFlickerLog.walletSamples = [];
      window.__fsFlickerLog.forbiddenHits = [];
      window.__fsFlickerLog.activeMonitor = true;
    }
  }).catch(() => {});

  const startedAt = Date.now();
  const checkpointsMs = Array.from({ length: rounds }, (_, i) => Math.round((totalMs * (i + 1)) / rounds));

  for (let idx = 0; idx < checkpointsMs.length; idx++) {
    const round = idx + 1;
    const checkPeopleThisRound = round === 1 || round === rounds;
    const targetMs = checkpointsMs[idx];
    const remaining = targetMs - (Date.now() - startedAt);
    if (remaining > 0) await page.waitForTimeout(remaining);

    const restoreWait = opts.auth
      ? page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null)
      : Promise.resolve(null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      if (window.__fsFlickerLog) {
        window.__fsFlickerLog.activeMonitor = true;
      }
    }).catch(() => {});
    await restoreWait;

    if (opts.pinCode) {
      await unlockPinIfLocked(page, opts.pinCode);
    }

    if (opts.auth) {
      await waitForAuthenticatedShell(page);

      // Phase A: Immediate post-reload check
      const immediateDomBal = opts.skipHeaderDomCheck ? null : await getDisplayedHeaderBalances(page, true).catch(() => null);
      if (immediateDomBal && !Number.isNaN(immediateDomBal.walletCash)) {
        const tol = opts.cashTolerance ?? 0.25;
        if (opts.expectedWalletCash !== undefined) {
          assert(
            Math.abs(immediateDomBal.walletCash - opts.expectedWalletCash) <= tol,
            `${label} [round ${round} immediate]: DOM wallet=${immediateDomBal.walletCash} vs expected=${opts.expectedWalletCash}`
          );
        }
        const expImmOwed = opts.expectedHeaderOwedToMe ?? opts.expectedOwedToMe;
        if (expImmOwed !== undefined && !Number.isNaN(immediateDomBal.owedToYou)) {
          assert(
            Math.abs(immediateDomBal.owedToYou - expImmOwed) <= tol,
            `${label} [round ${round} immediate]: DOM لك=${immediateDomBal.owedToYou} vs expected=${expImmOwed}`
          );
        }
        const expImmYouOwe = opts.expectedHeaderYouOwe ?? opts.expectedYouOwe;
        if (expImmYouOwe !== undefined && !Number.isNaN(immediateDomBal.youOwe)) {
          assert(
            Math.abs(immediateDomBal.youOwe - expImmYouOwe) <= tol,
            `${label} [round ${round} immediate]: DOM عليك=${immediateDomBal.youOwe} vs expected=${expImmYouOwe}`
          );
        }
        if (expImmOwed !== undefined && expImmYouOwe !== undefined && !Number.isNaN(immediateDomBal.netDebt)) {
          const expImmNet = round2(expImmYouOwe - expImmOwed);
          assert(
            Math.abs(immediateDomBal.netDebt - expImmNet) <= tol,
            `${label} [round ${round} immediate]: DOM صافي الديون المعلقة=${immediateDomBal.netDebt} vs expected=${expImmNet}`
          );
        }
      }

      // Phase B: Wait > 1500ms so background pollLedger + syncFriends execute inside this round
      await page.waitForTimeout(POLL_SETTLE_WAIT_MS);

      const postPollBundle = await captureServerSnapshot(opts.auth);
      assertDomainState(postPollBundle, opts, `${label} [round ${round} post-poll]`);
      await assertEntityBalances(postPollBundle, page, opts, `${label} [round ${round} post-poll]`, {
        ensureContactsTab: !opts.skipHeaderDomCheck,
        checkPeopleCards: checkPeopleThisRound && !opts.skipPeopleCardsCheck,
      });

      // Compare against PRE-ROUND-1 Baseline!
      const bSnap = preBaseline.snap;
      const cSnap = postPollBundle.snap;
      assert(Math.abs(cSnap.walletCash - bSnap.walletCash) <= 0.02, `${label} [round ${round}]: walletCash oscillated (${cSnap.walletCash} vs baseline ${bSnap.walletCash})`);
      assert(cSnap.walletCurrency === bSnap.walletCurrency, `${label} [round ${round}]: walletCurrency oscillated`);
      assert(Math.abs(cSnap.owedToMe - bSnap.owedToMe) <= 0.02, `${label} [round ${round}]: owedToMe oscillated (${cSnap.owedToMe} vs ${bSnap.owedToMe})`);
      assert(Math.abs(cSnap.iOwe - bSnap.iOwe) <= 0.02, `${label} [round ${round}]: iOwe oscillated (${cSnap.iOwe} vs ${bSnap.iOwe})`);
      assert(JSON.stringify(cSnap.perPersonNet) === JSON.stringify(bSnap.perPersonNet), `${label} [round ${round}]: perPersonNet oscillated`);
      assert(cSnap.txCount === bSnap.txCount && JSON.stringify(cSnap.txStates) === JSON.stringify(bSnap.txStates), `${label} [round ${round}]: txStates oscillated`);
      assert(JSON.stringify(cSnap.archivedContactIds) === JSON.stringify(bSnap.archivedContactIds), `${label} [round ${round}]: archivedContactIds oscillated`);
      assert(JSON.stringify(cSnap.archivedTxIds) === JSON.stringify(bSnap.archivedTxIds), `${label} [round ${round}]: archivedTxIds oscillated`);
      assert(JSON.stringify(cSnap.friendsSnapshot) === JSON.stringify(bSnap.friendsSnapshot), `${label} [round ${round}]: friends oscillated`);
      assert(JSON.stringify(cSnap.notifStates) === JSON.stringify(bSnap.notifStates), `${label} [round ${round}]: notifications oscillated`);

      // Layer 2: DOM check post-poll
      const postDomBal = opts.skipHeaderDomCheck ? null : await getDisplayedHeaderBalances(page, true);
      if (postDomBal && immediateDomBal && !Number.isNaN(immediateDomBal.walletCash) && !Number.isNaN(postDomBal.walletCash)) {
        assert(
          Math.abs(postDomBal.walletCash - immediateDomBal.walletCash) <= 0.05,
          `${label} [round ${round}]: DOM wallet flickered between immediate (${immediateDomBal.walletCash}) and post-poll (${postDomBal.walletCash})`
        );
      }

      // Layer 3: Encrypted Vault check post-poll
      if (!opts.skipVaultCheck) {
        const vault = await captureVaultSnapshot(page, opts.auth.user.id);
        if (!opts.skipVaultCashCheck) {
          assert(
            Math.abs(vault.cash - bSnap.walletCash) <= 0.1,
            `${label} [round ${round}]: Vault cash=${vault.cash} vs baseline=${bSnap.walletCash}`
          );
        }
        const vTxSet = new Set([...vault.txIds, ...vault.txOrigIds]);
        const vCidSet = new Set(vault.contactIds);
        for (const reqId of opts.requiredTxIds || []) {
          assert(vTxSet.has(String(reqId)), `${label} [round ${round}]: Vault missing required tx ${reqId}`);
        }
        for (const absId of opts.absentTxIds || []) {
          assert(!vTxSet.has(String(absId)), `${label} [round ${round}]: Vault resurrected deleted tx ${absId}`);
        }
        for (const absCid of opts.absentContactIds || []) {
          assert(!vCidSet.has(String(absCid)), `${label} [round ${round}]: Vault resurrected deleted contact ${absCid}`);
        }
      }

      // Zero-Flicker Observer assertion
      const flickerReport = await page.evaluate(() => window.__fsFlickerLog || null).catch(() => null);
      if (flickerReport) {
        assert(
          (flickerReport.forbiddenHits || []).length === 0,
          `${label} [round ${round}]: Transient DOM flicker showed forbidden deleted/cancelled note: ${JSON.stringify(flickerReport.forbiddenHits)}`
        );
        const wSamples = flickerReport.walletSamples || [];
        if (wSamples.length > 0 && !opts.skipHeaderDomCheck && opts.expectedWalletCash !== undefined) {
          const tol = opts.cashTolerance ?? 0.25;
          const lastW = wSamples[wSamples.length - 1].wallet;
          assert(
            Math.abs(lastW - opts.expectedWalletCash) <= tol,
            `${label} [round ${round}]: MutationObserver final wallet=${lastW} vs expected=${opts.expectedWalletCash}`
          );
          let lockedToExpected = false;
          for (const smp of wSamples) {
            if (Math.abs(smp.wallet - opts.expectedWalletCash) <= tol) {
              lockedToExpected = true;
            } else if (lockedToExpected) {
              assert(false, `${label} [round ${round}]: Header balance flickered away from expected (${opts.expectedWalletCash}) to ${smp.wallet}: ${JSON.stringify(wSamples)}`);
            }
          }
        }
        if (wSamples.length > 1) {
          const uniqKeys = Array.from(new Set(wSamples.map((s) => s.key)));
          if (uniqKeys.length > 1) {
            const seen = new Set();
            for (let si = 0; si < wSamples.length; si++) {
              const k = wSamples[si].key;
              if (si > 0 && k !== wSamples[si - 1].key && seen.has(k)) {
                assert(false, `${label} [round ${round}]: A->B->A balance oscillation detected in MutationObserver: ${JSON.stringify(wSamples)}`);
              }
              seen.add(k);
            }
          }
        }
      }
    }

    // Counterparties (reloaded or server-checked)
    for (const cp of counterparties) {
      if (!cp.auth) continue;
      if (cp.page) {
        const cpWait = cp.page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null);
        await cp.page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(cp.page);
        await cpWait;
        await cp.page.waitForTimeout(300);
      }
      const cpBundle = await captureServerSnapshot(cp.auth);
      assertDomainState(cpBundle, cp, `${label} [peer:${cp.auth.user.username} round ${round}]`);
      await assertEntityBalances(cpBundle, cp.page || null, cp, `${label} [peer:${cp.auth.user.username} round ${round}]`, {
        ensureContactsTab: Boolean(cp.page && !cp.skipHeaderDomCheck),
        checkPeopleCards: Boolean(cp.page && checkPeopleThisRound && !cp.skipPeopleCardsCheck),
      });
      const prevSnap = cpBaselines.get(cp.auth.user.username);
      assert(JSON.stringify(cpBundle.snap) === JSON.stringify(prevSnap), `${label} [peer:${cp.auth.user.username} round ${round}]: counterparty snapshot oscillated`);
      if (cp.page && (cp.absentNotes?.length || cp.requiredNotes?.length)) {
        await clickDesktopTab(cp.page, /سجل المعاملات/);
        const cpBodyTxt = await cp.page.evaluate(() => document.body?.textContent || '');
        for (const n of cp.absentNotes || []) {
          assert(!cpBodyTxt.includes(n), `${label} [peer:${cp.auth.user.username} round ${round}]: deleted/expired note ${n} still visible or flickered back`);
        }
        for (const n of cp.requiredNotes || []) {
          assert(cpBodyTxt.includes(n), `${label} [peer:${cp.auth.user.username} round ${round}]: required note ${n} disappeared`);
        }
      }
    }

    // Live No-Reload Counterparty / Cross-Tab pages (stay open without reload during all 6 rounds!)
    for (const lp of liveNoReloadPages) {
      if (!lp.page) continue;
      const needHeaderLp =
        lp.expectedWalletCash !== undefined ||
        lp.expectedHeaderOwedToMe !== undefined ||
        lp.expectedOwedToMe !== undefined ||
        lp.expectedHeaderYouOwe !== undefined ||
        lp.expectedYouOwe !== undefined;
      if (needHeaderLp) {
        const lBal = await getDisplayedHeaderBalances(lp.page, true);
        const lTol = lp.cashTolerance ?? lp.tolerance ?? 0.25;
        if (lp.expectedWalletCash !== undefined) {
          assert(Math.abs(lBal.walletCash - lp.expectedWalletCash) <= lTol, `${label} [live-no-reload round ${round}]: wallet=${lBal.walletCash} vs ${lp.expectedWalletCash}`);
        }
        const expLpOwed = lp.expectedHeaderOwedToMe ?? lp.expectedOwedToMe;
        if (expLpOwed !== undefined) {
          assert(Math.abs(lBal.owedToYou - expLpOwed) <= lTol, `${label} [live-no-reload round ${round}]: لك=${lBal.owedToYou} vs ${expLpOwed}`);
        }
        const expLpYouOwe = lp.expectedHeaderYouOwe ?? lp.expectedYouOwe;
        if (expLpYouOwe !== undefined) {
          assert(Math.abs(lBal.youOwe - expLpYouOwe) <= lTol, `${label} [live-no-reload round ${round}]: عليك=${lBal.youOwe} vs ${expLpYouOwe}`);
        }
        if (expLpOwed !== undefined && expLpYouOwe !== undefined && !Number.isNaN(lBal.netDebt)) {
          const expLpNet = round2(expLpYouOwe - expLpOwed);
          assert(Math.abs(lBal.netDebt - expLpNet) <= lTol, `${label} [live-no-reload round ${round}]: صافي الديون المعلقة=${lBal.netDebt} vs ${expLpNet}`);
        }
      }
      if (checkPeopleThisRound && Array.isArray(lp.expectedPeerBalances) && lp.expectedPeerBalances.length > 0) {
        await verifyPeerBalancesInDom(lp.page, lp.expectedPeerBalances, `${label} [live-no-reload round ${round}]`);
      }
      if (lp.absentNotes?.length || lp.requiredNotes?.length) {
        await clickDesktopTab(lp.page, /سجل المعاملات/);
        const bodyTxt = await lp.page.evaluate(() => document.body?.textContent || '');
        for (const n of lp.absentNotes || []) {
          assert(!bodyTxt.includes(n), `${label} [live-no-reload round ${round}]: deleted note ${n} still visible or flickered back`);
        }
        for (const n of lp.requiredNotes || []) {
          assert(bodyTxt.includes(n), `${label} [live-no-reload round ${round}]: required note ${n} disappeared`);
        }
      }
    }

    if (typeof verifyFn === 'function') {
      await verifyFn(round);
    }
  }

  // Ensure full 15s window elapsed
  const elapsedMs = Date.now() - startedAt;
  if (elapsedMs < totalMs - 200) {
    await page.waitForTimeout(totalMs - elapsedMs);
  }
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  pass(`${label} [${rounds} reloads + post-poll checks across ${elapsedSec}s]`);
}

async function runWithConcurrency(units, limit) {
  let cursor = 0;
  const failures = [];
  const workers = Array.from({ length: Math.min(limit, units.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= units.length) break;
      const unit = units[idx];
      console.log(boldGreenText(`\n▶ [START ${idx + 1}/${units.length}] ${unit.name}`));
      try {
        await unit.run();
        pass(`UNIT COMPLETE: ${unit.name}`);
      } catch (err) {
        console.error(boldRedText(`❌ [UNIT FAILED] ${unit.name}: ${err?.message || err}`));
        failures.push({ name: unit.name, err });
      }
    }
  });
  await Promise.all(workers);
  if (failures.length > 0) {
    const summary = failures.map((f) => `- ${f.name}: ${f.err?.message || f.err}`).join('\n');
    throw new Error(`${failures.length} unit(s) failed:\n${summary}`);
  }
}

async function main() {
  const { spawnedChild } = await ensureTestEnabledServer();
  const browser = await chromium.launch({
    headless: true,
    ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const allUnits = [
      // =======================================================================
      // UNIT 1: Batch 8 Literal Online Bilateral Types (Dated & Undated) -> 15s
      // =======================================================================
      {
        id: 'U1',
        name: 'U1: Create 8 literal bilateral online request types (dated/undated) + live peer + 15s',
        run: async () => {
          const uid = nextUid('u1');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U1', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U1', `${uid}_d2`);
          const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie U1', `${uid}_d3`);
          await makeFriends(alice, bob);
          await makeFriends(alice, charlie);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await seedWalletCash(charlie, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-alice`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
          const charlieObj = await openAuthenticatedPage(browser, charlie, `${uid}-charlie`);
          try {
            const specs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, peer: bob, amount: '40', note: `${uid}_LendU` },
              { kind: 'DEBT', flow: 'LEND', dated: true, peer: bob, amount: '41', note: `${uid}_LendD` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, peer: bob, amount: '42', note: `${uid}_BorU` },
              { kind: 'DEBT', flow: 'BORROW', dated: true, peer: bob, amount: '43', note: `${uid}_BorD` },
              { kind: 'EXPENSE_REQ', dated: false, peer: charlie, amount: '15', note: `${uid}_ExpU` },
              { kind: 'EXPENSE_REQ', dated: true, peer: charlie, amount: '16', note: `${uid}_ExpD` },
              { kind: 'INCOME_REQ', dated: false, peer: charlie, amount: '17', note: `${uid}_IncU` },
              { kind: 'INCOME_REQ', dated: true, peer: charlie, amount: '18', note: `${uid}_IncD` },
            ];
            for (const sp of specs) {
              await createBilateralViaUI(aliceObj.page, { ...sp, friendUsername: sp.peer.user.username });
            }

            const srvA = await restoreLedger(alice);
            const createdIds = specs.map((sp) => {
              const found = (srvA.body?.transactions || []).find((t) => t.note === sp.note);
              assert(Boolean(found?.id), `U1: created tx ${sp.note}`);
              return found.id;
            });

            // Bob's and Charlie's open pages must receive their 4 pending items live without reload
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            await bobObj.page.getByText(`${uid}_BorD`).first().waitFor({ state: 'visible', timeout: 10000 });
            await clickDesktopTab(charlieObj.page, /سجل المعاملات/);
            await charlieObj.page.getByText(`${uid}_IncD`).first().waitFor({ state: 'visible', timeout: 10000 });

            // LEND (dated & undated: -40 -41) + undated EXPENSE_REQ (-15) hold cash -> 5000 - 96 = 4904; pending requests add 0 confirmed People debt on ALL 3 parties
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await aliceObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U1: 8 literal bilateral requests persisted across 15s', {
              auth: alice,
              requiredTxIds: createdIds,
              expectedWalletCash: 4904,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                { match: charlie.user.username, altMatch: charlie.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 1111, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  requiredTxIds: createdIds.slice(0, 4),
                  absentTxIds: createdIds.slice(4),
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0, allowMissingZero: true }],
                },
                {
                  auth: charlie,
                  requiredTxIds: createdIds.slice(4),
                  absentTxIds: createdIds.slice(0, 4),
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0, allowMissingZero: true }],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobObj.page,
                  requiredNotes: [`${uid}_LendU`, `${uid}_LendD`, `${uid}_BorU`, `${uid}_BorD`],
                  absentNotes: [`${uid}_ExpU`, `${uid}_ExpD`, `${uid}_IncU`, `${uid}_IncD`],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 }],
                },
                {
                  page: charlieObj.page,
                  requiredNotes: [`${uid}_ExpU`, `${uid}_ExpD`, `${uid}_IncU`, `${uid}_IncD`],
                  absentNotes: [`${uid}_LendU`, `${uid}_LendD`, `${uid}_BorU`, `${uid}_BorD`],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 }],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await charlieObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 2: Batch 6 Direct Local Types (Dated & Undated) -> 15s
      // =======================================================================
      {
        id: 'U2',
        name: 'U2: Create all 8 literal direct local transactions (income/expense/lend/borrow dated & undated) -> 15s',
        run: async () => {
          const uid = nextUid('u2');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U2', `${uid}_d1`);
          await seedWalletCash(alice, 5000);
          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          try {
            const specs = [
              { kind: 'INCOME', dated: false, amount: '120', note: `${uid}_DirIncU` },
              { kind: 'INCOME', dated: true, amount: '80', note: `${uid}_DirIncD` },
              { kind: 'EXPENSE', dated: false, amount: '50', note: `${uid}_DirExpU` },
              { kind: 'EXPENSE', dated: true, amount: '30', note: `${uid}_DirExpD` },
              { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalU2_A', amount: '100', note: `${uid}_DirLendU` },
              { kind: 'DEBT', flow: 'LEND', dated: true, contactName: 'LocalU2_A', amount: '40', note: `${uid}_DirLendD` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocalU2_B', amount: '70', note: `${uid}_DirBorU` },
              { kind: 'DEBT', flow: 'BORROW', dated: true, contactName: 'LocalU2_B', amount: '60', note: `${uid}_DirBorD` },
            ];
            for (const sp of specs) {
              await createDirectViaUI(aliceObj.page, sp);
            }
            const srv = await restoreLedger(alice);
            const ids = specs.map((sp) => {
              const t = (srv.body?.transactions || []).find((x) => x.note === sp.note);
              assert(Boolean(t?.id), `U2: created ${sp.note}`);
              return t.id;
            });
            // Expected cash: 5000 + 120 (IncU) - 50 (ExpU) - 100 (LendU) - 40 (LendD) + 70 (BorU) + 60 (BorD) = 5060 (dated IncD/ExpD wait until settled)
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await aliceObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U2: 8 direct types persisted with exact cash/debts across 15s', {
              auth: alice,
              requiredTxIds: ids,
              expectedWalletCash: 5060,
              expectedOwedToMe: 220,
              expectedYouOwe: 160,
              expectedPeerBalances: [
                { match: 'LocalU2_A', tab: 'LOCAL', expectedNet: 140 },
                { match: 'LocalU2_B', tab: 'LOCAL', expectedNet: -130 },
                { match: 'عوائد نقدية', tab: 'LOCAL', expectedNet: 80 },
                { match: 'مصاريف نقدية', tab: 'LOCAL', expectedNet: -30 },
              ],
              staleBackupAttempt: { walletCash: 8888, transactions: [] },
            });
          } finally {
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 3: Batch 5 Concurrent Approvals (Confirm 5 pending requests + Rule 3 lock) -> 15s
      // =======================================================================
      {
        id: 'U3',
        name: 'U3: Approve/Confirm 5 mixed pending requests via UI + 403 delete lock + 15s',
        run: async () => {
          const uid = nextUid('u3');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U3', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U3', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            const specs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, amount: '50', note: `${uid}_App1` },
              { kind: 'DEBT', flow: 'LEND', dated: true, amount: '60', note: `${uid}_App2` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, amount: '30', note: `${uid}_App3` },
              { kind: 'EXPENSE_REQ', dated: false, amount: '20', note: `${uid}_App4` },
              { kind: 'INCOME_REQ', dated: false, amount: '10', note: `${uid}_App5` },
            ];
            for (const sp of specs) {
              await createBilateralViaUI(aliceObj.page, { ...sp, friendUsername: bob.user.username });
            }

            // Bob opens Feed & approves ALL 5 consecutively via UI while Alice stays open live!
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const sp of specs) {
              const banner = bobObj.page.locator('section div.rounded-2xl', { hasText: sp.note }).first();
              await banner.waitFor({ state: 'visible', timeout: 10000 });
              await banner.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(100);
            }

            const srvB = await restoreLedger(bob);
            const confirmedIds = specs.map((sp) => {
              const t = (srvB.body?.transactions || []).find((x) => String(x.note || '').includes(sp.note));
              assert(Boolean(t?.id) && t.status === 'CONFIRMED', `U3: ${sp.note} confirmed on Bob`);
              return t.originalTxId || t.id;
            });

            // Verify Rule 3 (403 on delete-direct + disabled UI delete button) across ALL 5 confirmed mutual txs
            for (let i = 0; i < confirmedIds.length; i++) {
              const cid = confirmedIds[i];
              const cardB = await ensureFeedCardExpanded(bobObj.page, specs[i].note);
              const delBtnB = cardB.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
              assert(await delBtnB.isDisabled(), `U3: confirmed tx ${specs[i].note} delete button is disabled in UI`);
              const d = await apiReq('/api/transactions/delete-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: cid,
              }, { token: alice.token });
              assert(d.status === 403, `U3: confirmed tx ${cid} delete locked with 403`);
            }

            // Wait for Alice's live no-reload page to receive all 5 confirmed transactions via pollLedger before starting 15s window
            await aliceObj.page.waitForFunction(
              () => {
                const txt = document.body?.textContent || '';
                return !txt.includes('بانتظار رد الطرف الآخر');
              },
              null,
              { timeout: 15000 }
            ).catch(() => {});
            await aliceObj.page.waitForTimeout(1650);

            // Alice cash: 5000 - 50 (App1) - 60 (App2) + 30 (App3) - 20 (App4) + 10 (App5) = 4910
            // Bob cash:   5000 + 50 (App1) + 60 (App2) - 30 (App3) + 20 (App4) - 10 (App5) = 5090
            await verifyDeepBatch15s(bobObj.page, async () => {
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await bobObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U3: 5 confirmed requests stable across 15s', {
              auth: bob,
              requiredTxIds: confirmedIds,
              expectedWalletCash: 5090,
              expectedHeaderOwedToMe: 30,
              expectedHeaderYouOwe: 110,
              expectedContactsOwedToMe: 0,
              expectedContactsYouOwe: 80,
              expectedPeerBalances: [
                { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -80 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: alice,
                  requiredTxIds: confirmedIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 4910,
                  expectedHeaderOwedToMe: 110,
                  expectedHeaderYouOwe: 30,
                  expectedContactsOwedToMe: 80,
                  expectedContactsYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 80 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceObj.page,
                  expectedWalletCash: 4910,
                  expectedHeaderOwedToMe: 110,
                  expectedHeaderYouOwe: 30,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 80 },
                  ],
                  requiredNotes: specs.map((s) => s.note),
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 4: Batch 5 Rejections + Delete Rejected Copies + 3-Rejection Shield -> 15s
      // =======================================================================
      {
        id: 'U4',
        name: 'U4: Reject 5 pending requests via UI + cash refund + 3-rejection shield + 15s',
        run: async () => {
          const uid = nextUid('u4');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U4', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U4', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`, { injectTestHeaders: false });
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`, { injectTestHeaders: false });
          try {
            const rejSpecs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, amount: '25', note: `${uid}_Rej1` },
              { kind: 'DEBT', flow: 'LEND', dated: true, amount: '26', note: `${uid}_Rej2` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, amount: '27', note: `${uid}_Rej3` },
              { kind: 'EXPENSE_REQ', dated: false, amount: '28', note: `${uid}_Rej4` },
              { kind: 'INCOME_REQ', dated: false, amount: '29', note: `${uid}_Rej5` },
            ];
            const notes = rejSpecs.map((s) => s.note);
            for (const sp of rejSpecs) {
              await createBilateralViaUI(aliceObj.page, { ...sp, friendUsername: bob.user.username });
            }

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const n of notes) {
              const card = bobObj.page.locator('section div.rounded-2xl', { hasText: n }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              await card.getByRole('button', { name: 'رفض', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'REJECT');
              await bobObj.page.waitForTimeout(100);
            }

            // Reload Alice so client sees the 5 REJECTED transactions & verify 3-rejection shield blocks 6th new request!
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await openDesktopQuickInput(aliceObj.page);
            const form6 = aliceObj.page.locator('form').last();
            await selectQuickInputType(form6, 'دين لك');
            await form6.getByRole('button', { name: /طلب دين من صديق/ }).click();
            const fIn = form6.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
            await fIn.click();
            await fIn.fill(bob.user.username);
            await form6.locator('button', { hasText: `@${bob.user.username}` }).first().click();
            await form6.getByPlaceholder('0.00').fill('10');
            await form6.getByPlaceholder(/حساب العشاء/).fill(`${uid}_Blocked6th`);
            await aliceObj.page.waitForTimeout(200);
            const submit6 = form6.locator('button[type="submit"]');
            assert(await submit6.isDisabled(), 'U4: 3-rejection shield disables 6th request submit button in UI');
            // Also verify server-side 3-rejection shield rejects direct API attempt for 6th request
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const srvShieldResp = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${bob.user.username}`, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Blocked6th` },
            }, { token: alice.token });
            aliceObj.controller.allowExpectedNetworkErrors = false;
            assert([400, 403, 429].includes(srvShieldResp.status), `U4: server-side 3-rejection shield blocked 6th request (status=${srvShieldResp.status})`);
            const srvAfterShield = await restoreLedger(alice);
            assert(
              !(srvAfterShield.body?.transactions || []).some((t) => t.note === `${uid}_Blocked6th`),
              'U4: 3-rejection shield blocked 6th request after 5 rejections'
            );

            // Clear draft & close QuickInputModal cleanly via header X button
            await aliceObj.page.evaluate(() => { try { localStorage.removeItem('fairshare_draft_ONLINE'); } catch {} });
            const modalDialog = aliceObj.page.locator('div[role="dialog"]').last();
            await modalDialog.locator('button').first().click();
            await modalDialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

            // Delete all 5 rejected copies on Alice via UI & Bob via API -> 15s check
            const srvPreDel = await restoreLedger(alice);
            const rejIds = notes.map((n) => {
              const t = (srvPreDel.body?.transactions || []).find((x) => x.note === n);
              assert(Boolean(t?.id) && t.status === 'REJECTED', `U4: ${n} is REJECTED`);
              return t.id;
            });
            for (const n of notes) {
              await deleteDirectTxUI(aliceObj.page, n, true);
            }
            const srvB = await restoreLedger(bob);
            for (const rid of rejIds) {
              const m = (srvB.body?.transactions || []).find((t) => t.id === rid || t.originalTxId === rid);
              if (m) {
                const dr = await apiReq('/api/transactions/delete-direct', 'POST', {
                  userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, transactionId: m.id,
                }, { token: bob.token });
                assert(dr.status === 200, `U4: Bob deleted rejected mirror ${m.id}`);
              }
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {}, 'U4: 5 rejected & deleted txs never returned (cash=5000) across 15s', {
              auth: alice,
              absentTxIds: rejIds,
              absentNotes: notes,
              expectedWalletCash: 5000,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 4875, transactions: srvPreDel.body?.transactions || [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  absentTxIds: rejIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 5: Batch 5 Sender Cancellations/Withdrawals (No Double Refund) -> 15s
      // =======================================================================
      {
        id: 'U5',
        name: 'U5: Cancel 5 pending bilateral requests by sender via UI + delete + live peer clear + 15s',
        run: async () => {
          const uid = nextUid('u5');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U5', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U5', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            const specs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, amount: '30', note: `${uid}_Canc1` },
              { kind: 'DEBT', flow: 'LEND', dated: true, amount: '35', note: `${uid}_Canc2` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, amount: '40', note: `${uid}_Canc3` },
              { kind: 'EXPENSE_REQ', dated: false, amount: '15', note: `${uid}_Canc4` },
              { kind: 'INCOME_REQ', dated: false, amount: '20', note: `${uid}_Canc5` },
            ];
            for (const sp of specs) {
              await createBilateralViaUI(aliceObj.page, { ...sp, friendUsername: bob.user.username });
            }
            const preSrv = await restoreLedger(alice);
            const cancIds = specs.map((sp) => preSrv.body.transactions.find((t) => t.note === sp.note).id);

            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const sp of specs) {
              const banner = aliceObj.page.locator('section div.rounded-2xl', { hasText: sp.note }).first();
              await banner.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/respond-online', () =>
                banner.getByRole('button', { name: 'إلغاء الطلب' }).click()
              );
              await aliceObj.page.waitForTimeout(80);
            }

            // Verify exact 5000 cash (zero double refund!) and delete the 5 cancelled records cleanly
            const afterCancA = await restoreLedger(alice);
            assert(Math.abs((afterCancA.body?.walletCash ?? 0) - 5000) <= 0.02, `U5: exact refund walletCash=5000, got ${afterCancA.body?.walletCash}`);

            for (const sp of specs) {
              await deleteDirectTxUI(aliceObj.page, sp.note, true);
            }
            const afterCancB = await restoreLedger(bob);
            for (const cid of cancIds) {
              const m = (afterCancB.body?.transactions || []).find((t) => t.id === cid || t.originalTxId === cid);
              if (m) {
                await apiReq('/api/transactions/delete-direct', 'POST', {
                  userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, transactionId: m.id,
                }, { token: bob.token });
              }
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {}, 'U5: 5 cancelled requests refunded & cleared across 15s', {
              auth: alice,
              absentTxIds: cancIds,
              absentNotes: specs.map((s) => s.note),
              expectedWalletCash: 5000,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 4955, transactions: preSrv.body?.transactions || [] },
              counterparties: [
                {
                  auth: bob,
                  absentTxIds: cancIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0, allowMissingZero: true },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobObj.page,
                  absentNotes: specs.map((s) => s.note),
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 6: Batch 5 Online Direct Deletes + Live Cross-Device Drop -> 15s
      // =======================================================================
      {
        id: 'U6',
        name: 'U6: Delete 5 online direct txs via UI + live device-2 no-reload drop + 15s',
        run: async () => {
          const uid = nextUid('u6');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U6', `${uid}_d1`);
          const dev2 = await apiReq('/api/auth/login', 'POST', { identifier: alice.user.username, password: TEST_PASSWORD, deviceId: `${uid}_d2` }, { bypassCooldown: true, headers: { 'x-device-id': `${uid}_d2` } });
          await seedWalletCash(alice, 5000);

          const dev1Obj = await openAuthenticatedPage(browser, alice, `${uid}-dev1`);
          const dev2Obj = await openAuthenticatedPage(browser, { user: alice.user, token: dev2.body.token, deviceId: `${uid}_d2` }, `${uid}-dev2`);
          try {
            const notes = [`${uid}_Del1`, `${uid}_Del2`, `${uid}_Del3`, `${uid}_Del4`, `${uid}_Del5`];
            await createDirectViaUI(dev1Obj.page, { kind: 'EXPENSE', dated: false, amount: '10', note: notes[0] });
            await createDirectViaUI(dev1Obj.page, { kind: 'EXPENSE', dated: false, amount: '20', note: notes[1] });
            await createDirectViaUI(dev1Obj.page, { kind: 'INCOME', dated: false, amount: '50', note: notes[2] });
            await createDirectViaUI(dev1Obj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalU6', amount: '30', note: notes[3] });
            await createDirectViaUI(dev1Obj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocalU6_B', amount: '40', note: notes[4] });
            // Settle notes[4] before deleting so U6 deletes direct expense + income + active debt + settled debt
            const settleCard = await ensureFeedCardExpanded(dev1Obj.page, notes[4]);
            await settleCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const settleM = dev1Obj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(dev1Obj.page, '/api/transactions/settle-direct', () => settleM.getByRole('button', { name: 'تأكيد السداد' }).click());
            await settleM.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U6', `${uid}_d3`);
            await makeFriends(alice, bob);
            await seedWalletCash(bob, 5000);
            const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
            const lockedNotes = [`${uid}_Lock1`, `${uid}_Lock2`, `${uid}_Lock3`, `${uid}_Lock4`, `${uid}_Lock5`];
            const lockedIds = [];
            for (const ln of lockedNotes) {
              const tid = `tx-${crypto.randomUUID()}`;
              lockedIds.push(tid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: ln },
              }, { token: alice.token, bypassCooldown: true });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
              }, { token: bob.token });
            }
            await dev1Obj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(dev1Obj.page);
            dev1Obj.controller.allow403Or409 = true;
            for (let i = 0; i < lockedNotes.length; i++) {
              const lCard = await ensureFeedCardExpanded(dev1Obj.page, lockedNotes[i]);
              const delBtn = lCard.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
              assert(await delBtn.isDisabled(), `U6: confirmed friend tx ${lockedNotes[i]} delete button is disabled in UI`);
              const delApi = await apiReq('/api/transactions/delete-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: lockedIds[i],
              }, { token: alice.token });
              assert(delApi.status === 403, `U6: confirmed friend tx ${lockedIds[i]} delete blocked with 403`);
            }
            dev1Obj.controller.allow403Or409 = false;

            // Keep 1 direct tx to prove kept items are untouched (5000 - 50 locked + 100 KeepMe = 5050)
            await createDirectViaUI(dev1Obj.page, { kind: 'INCOME', dated: false, amount: '100', note: `${uid}_KeepMe` });

            await clickDesktopTab(dev2Obj.page, /سجل المعاملات/);
            await dev2Obj.page.getByText(notes[4]).first().waitFor({ state: 'visible', timeout: 15000 });

            const preSrv = await restoreLedger(alice);
            const delIds = notes.map((n) => preSrv.body.transactions.find((t) => t.note === n).id);
            const keepId = preSrv.body.transactions.find((t) => t.note === `${uid}_KeepMe`).id;

            for (const n of notes) {
              await deleteDirectTxUI(dev1Obj.page, n, true);
            }

            // Wait for device 2 live sync drop without reload
            await dev2Obj.page.waitForFunction(
              (arr) => arr.every((x) => !(document.body.textContent || '').includes(x)),
              notes,
              { timeout: 15000 }
            );

            // Expected cash = 5000 - 50 (5 confirmed friend debts * 10) + 100 (KeepMe) = 5050; Bob = 5000 + 50 = 5050
            await verifyDeepBatch15s(dev1Obj.page, async () => {
              await clickDesktopTab(dev1Obj.page, /سجل المعاملات/);
              await dev1Obj.page.getByText(`${uid}_KeepMe`).first().waitFor({ state: 'visible', timeout: 8000 });
            }, 'U6: 5 deleted direct txs absent, 5 confirmed friend txs locked (403+disabled) & KeepMe intact across 15s', {
              auth: alice,
              requiredTxIds: [keepId, ...lockedIds],
              absentTxIds: delIds,
              absentNotes: notes,
              expectedWalletCash: 5050,
              expectedOwedToMe: 50,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 50 },
                { match: 'LocalU6', tab: 'LOCAL', expectedNet: 0 },
                { match: 'LocalU6_B', tab: 'LOCAL', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 5030, transactions: preSrv.body?.transactions || [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: lockedIds,
                  absentTxIds: delIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5050,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 50,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -50 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: dev2Obj.page,
                  absentNotes: notes,
                  requiredNotes: [`${uid}_KeepMe`, ...lockedNotes],
                  expectedWalletCash: 5050,
                  expectedOwedToMe: 50,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 50 },
                  ],
                },
              ],
            });
          } finally {
            await dev1Obj.context.close();
            await dev2Obj.context.close();
            if (typeof bobObj !== 'undefined') await bobObj.context.close().catch(() => {});
          }
        },
      },

      // =======================================================================
      // UNIT 7: Batch 5 Delete -> Immediate Same-Name/Amount Recreate -> 15s
      // =======================================================================
      {
        id: 'U7',
        name: 'U7: Delete 5 direct txs & 5 local contacts -> immediate same-name recreate -> 15s',
        run: async () => {
          const uid = nextUid('u7');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U7', `${uid}_d1`);
          await seedWalletCash(alice, 5000);
          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          try {
            const items = Array.from({ length: 5 }, (_, i) => ({
              contact: `${uid}_Peer${i + 1}`,
              note: `${uid}_RecNote${i + 1}`,
              amount: String(20 + i * 5),
            }));
            for (const it of items) {
              await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: it.contact, amount: it.amount, note: it.note });
            }
            const preSrv = await restoreLedger(alice);
            const oldTxIds = items.map((it) => preSrv.body.transactions.find((t) => t.note === it.note).id);

            for (const it of items) {
              await deleteDirectTxUI(aliceObj.page, it.note, true);
            }
            // Delete the 5 local contacts via UI too
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            for (const it of items) {
              const cCard = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: it.contact }) }).first();
              await cCard.waitFor({ state: 'visible', timeout: 8000 });
              await cCard.click();
              await cCard.getByRole('button', { name: 'حذف' }).click();
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () =>
                aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: /حذف نهائياً|نعم|تأكيد الحذف|حذف/ }).last().click()
              );
            }
            const oldContactIds = preSrv.body.contacts.filter((c) => items.some((it) => it.contact === c.name)).map((c) => c.id);

            // Immediate recreate of exact same 5 contacts & notes/amounts!
            for (const it of items) {
              await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: it.contact, amount: it.amount, note: it.note });
            }
            const postRecSrv = await restoreLedger(alice);
            const newTxIds = items.map((it) => {
              const matches = (postRecSrv.body?.transactions || []).filter((t) => t.note === it.note);
              assert(matches.length === 1 && !oldTxIds.includes(matches[0].id), `U7: recreated ${it.note} cleanly with fresh ID`);
              return matches[0].id;
            });

            // 5000 - (20+25+30+35+40 = 150) = 4850
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const it of items) {
                await aliceObj.page.getByText(it.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U7: 5 recreated txs & contacts intact and old IDs absent across 15s', {
              auth: alice,
              requiredTxIds: newTxIds,
              absentTxIds: oldTxIds,
              absentContactIds: oldContactIds,
              expectedWalletCash: 4850,
              expectedOwedToMe: 150,
              expectedYouOwe: 0,
              expectedPeerBalances: items.map((it) => ({ match: it.contact, tab: 'LOCAL', expectedNet: Number(it.amount) })),
              staleBackupAttempt: { walletCash: 5000, transactions: preSrv.body?.transactions || [], contacts: preSrv.body?.contacts || [] },
            });
          } finally {
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 8: Batch 5 Direct Edits + Batch 5 Pending Edits (`edit-pending`) -> 15s
      // =======================================================================
      {
        id: 'U8',
        name: 'U8: Edit 5 direct txs (2x each) + Edit 5 pending friend requests via UI -> 15s',
        run: async () => {
          const uid = nextUid('u8');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U8', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U8', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
          try {
            // 5 Direct txs (distinct amounts 20..24 avoid 10s duplicate guard)
            const dirNotes = [`${uid}_ED1`, `${uid}_ED2`, `${uid}_ED3`, `${uid}_ED4`, `${uid}_ED5`];
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalU8', amount: '20', note: dirNotes[0] });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocalU8', amount: '21', note: dirNotes[1] });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '22', note: dirNotes[2] });
            await createDirectViaUI(aliceObj.page, { kind: 'INCOME', dated: false, amount: '23', note: dirNotes[3] });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: true, contactName: 'LocalU8', amount: '24', note: dirNotes[4] });

            // Edit all 5 direct txs 3 times each (changing amount + note + reason)
            const editedDirNotes = dirNotes.map((n) => `${n}_v3`);
            for (let idx = 0; idx < dirNotes.length; idx++) {
              const baseNote = dirNotes[idx];
              const steps = [
                { amt: '30', note: `${baseNote}_v1` },
                { amt: '40', note: `${baseNote}_v2` },
                { amt: '50', note: `${baseNote}_v3` },
              ];
              let curNote = baseNote;
              for (const st of steps) {
                const card = await ensureFeedCardExpanded(aliceObj.page, curNote);
                await card.getByRole('button', { name: 'تعديل المعاملة' }).click();
                const modal = aliceObj.page.locator('div.fixed.inset-0').last();
                await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill(st.amt);
                await modal.locator('input[type="text"]').last().fill(st.note);
                await triggerAndWaitApi(aliceObj.page, ['/api/transactions/edit-direct', '/api/transactions/modify-debt'], () =>
                  modal.locator('button[type="submit"]').click()
                );
                await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
                curNote = st.note;
                await aliceObj.page.waitForTimeout(80);
              }
            }

            // 5 Pending friend requests -> edit all 5 via PendingOnlineBanner (`edit-pending`: 10..14 -> 25)
            const pendNotes = [`${uid}_EP1`, `${uid}_EP2`, `${uid}_EP3`, `${uid}_EP4`, `${uid}_EP5`];
            for (let i = 0; i < pendNotes.length; i++) {
              await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: String(10 + i), note: pendNotes[i] });
            }
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const pn of pendNotes) {
              const pBanner = aliceObj.page.locator('section div.rounded-2xl', { hasText: pn }).first();
              await pBanner.waitFor({ state: 'visible', timeout: 8000 });
              await pBanner.getByRole('button', { name: 'تعديل' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('25');
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-pending', () =>
                modal.locator('button[type="submit"]').click()
              );
              await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              await aliceObj.page.waitForTimeout(80);
            }

            // Direct cash impact: 5000 -50 (ED1) +50 (ED2) -50 (ED3) +23 (ED4 INCOME anti-minting cap) -50 (ED5 dated debt) = 4923; Pending 5*25 = -125 -> 4798!
            const [srvA, bobNotifsAfterEdit] = await Promise.all([restoreLedger(alice), getServerNotifs(bob)]);
            const updatedPendingNotifs = bobNotifsAfterEdit.filter(
              (n) => !n.read && !n.isRead && (Number(n.amount) === 25 || String(n.message || '').includes('25'))
            );
            assert(updatedPendingNotifs.length >= 5, `U8: Bob received 5 unread updated notifications for edit-pending (got ${updatedPendingNotifs.length})`);
            const allIds = [...editedDirNotes, ...pendNotes].map((n) => srvA.body.transactions.find((t) => t.note === n).id);
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              for (const n of editedDirNotes) {
                const tx = s.body.transactions.find((t) => t.note === n);
                assert(Math.abs(Number(tx?.originalAmount) - 50) <= 0.01, `U8: direct ${n} amount=50`);
              }
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              for (const n of pendNotes) {
                const txA = s.body.transactions.find((t) => t.note === n);
                const txB = sb.body.transactions.find((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(n));
                assert(Math.abs(Number(txA?.originalAmount) - 25) <= 0.01, `U8: Alice pending ${n} amount=25`);
                assert(Math.abs(Number(txB?.originalAmount) - 25) <= 0.01, `U8: Bob pending ${n} amount=25`);
                const bobCard = bobObj.page.locator('section div.rounded-2xl', { hasText: n }).first();
                await bobCard.waitFor({ state: 'visible', timeout: 8000 });
                const bobCardTxt = await bobCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(bobCardTxt.includes('25'), `U8: Bob DOM pending card for ${n} shows edited amount 25 (got: ${bobCardTxt})`);
              }
            }, 'U8: 5 direct edits (3x amt+note) + 5 pending edits + notif updates persisted across 15s', {
              auth: alice,
              requiredTxIds: allIds,
              expectedWalletCash: 4798,
              expectedHeaderOwedToMe: 100,
              expectedHeaderYouOwe: 50,
              expectedContactsOwedToMe: 50,
              expectedContactsYouOwe: 0,
              expectedPeerBalances: [
                { match: 'LocalU8', tab: 'LOCAL', expectedNet: 50 },
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: allIds.slice(5),
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0, allowMissingZero: true },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 9: Batch 5 Bilateral Negotiations (`modify-debt`: accept/reject/withdraw) -> 15s
      // =======================================================================
      {
        id: 'U9',
        name: 'U9: 5 bilateral negotiations (2 accept, 2 reject, 1 withdraw) via UI -> 15s',
        run: async () => {
          const uid = nextUid('u9');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U9', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U9', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            const notes = [`${uid}_Neg1`, `${uid}_Neg2`, `${uid}_Neg3`, `${uid}_Neg4`, `${uid}_Neg5`];
            for (const n of notes) {
              const tid = `tx-${crypto.randomUUID()}`;
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: n },
              }, { token: alice.token, bypassCooldown: true });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
              }, { token: bob.token });
            }

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);

            // Creditor (Alice) proposes on Neg1 (70, Bob accepts), Neg3 (72, Bob rejects), Neg5 (74, Alice withdraws)
            for (const [idx, amtStr] of [[0, '70'], [2, '72'], [4, '74']]) {
              const card = await ensureFeedCardExpanded(aliceObj.page, notes[idx]);
              await card.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[type="number"]').fill(amtStr);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Debtor (Bob) proposes on Neg2 (71, Alice accepts) and Neg4 (73, Alice rejects)
            for (const [idx, amtStr] of [[1, '71'], [3, '73']]) {
              const card = await ensureFeedCardExpanded(bobObj.page, notes[idx]);
              await card.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const modal = bobObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[type="number"]').fill(amtStr);
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
              await bobObj.page.waitForTimeout(80);
            }

            // Withdraw #5 (74) on Alice UI
            const cancBanner = aliceObj.page.locator('section div.rounded-2xl', { hasText: '74' }).first();
            await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () =>
              cancBanner.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click()
            );

            // Bob reloads & Accepts #1 (70) and Rejects #3 (72)
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const [amtStr, act] of [['70', 'قبول'], ['72', 'رفض']]) {
              const b = bobObj.page.locator('section div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: amtStr }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              await bobObj.page.waitForTimeout(80);
            }

            // Alice reloads & Accepts #2 (71) and Rejects #4 (73)
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const [amtStr, act] of [['71', 'قبول'], ['73', 'رفض']]) {
              const b = aliceObj.page.locator('section div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: amtStr }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Wait for Bob's open browser pollLedger tick to receive Alice's acceptance of #2 (71 -> 5291) before Baseline
            await bobObj.page.waitForFunction(
              () => {
                const card = Array.from(document.querySelectorAll('header div.rounded-2xl')).find((el) => /محفظتك|الرصيد المتاح|المحفظة/.test(el.textContent || ''));
                const txt = (card?.querySelector('span.text-2xl')?.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٬,\s]/g, '');
                return txt.includes('5291');
              },
              null,
              { timeout: 10000 }
            ).catch(() => {});
            await bobObj.page.waitForTimeout(300);

            // Expected owed: 70 + 71 + 50 + 50 + 50 = 291; Alice cash = 5000 - 291 = 4709
            const srvA = await restoreLedger(alice);
            const txIds = notes.map((n) => srvA.body.transactions.find((t) => t.note === n).id);
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              const expectedAmts = [70, 71, 50, 50, 50];
              for (let i = 0; i < notes.length; i++) {
                const txA = s.body.transactions.find((t) => t.note === notes[i]);
                const txB = sb.body.transactions.find((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(notes[i]));
                assert(Math.abs(Number(txA?.originalAmount) - expectedAmts[i]) <= 0.01, `U9 Alice: ${notes[i]}=${txA?.originalAmount} vs ${expectedAmts[i]}`);
                assert(Math.abs(Number(txB?.originalAmount) - expectedAmts[i]) <= 0.01, `U9 Bob: ${notes[i]}=${txB?.originalAmount} vs ${expectedAmts[i]}`);
              }
            }, 'U9: 5 mixed-direction negotiations (accept/reject/withdraw) stable across 15s', {
              auth: alice,
              requiredTxIds: txIds,
              expectedWalletCash: 4709,
              expectedOwedToMe: 291,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 291 },
              ],
              staleBackupAttempt: { walletCash: 4750, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: txIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5291,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 291,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -291 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 10: Batch 5 Extensions + 5 Concurrent 409 Conflict Races -> 15s
      // =======================================================================
      {
        id: 'U10',
        name: 'U10: 5 extensions (accept/reject/withdraw) + 5 concurrent 409 conflict races -> 15s',
        run: async () => {
          const uid = nextUid('u10');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U10', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U10', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const dueIso = new Date(Date.now() + 7 * 86400000).toISOString();
          const notes = [`${uid}_Ext1`, `${uid}_Ext2`, `${uid}_Ext3`, `${uid}_Ext4`, `${uid}_Ext5`];
          const txIds = [];
          for (const n of notes) {
            const tid = `tx-${crypto.randomUUID()}`;
            txIds.push(tid);
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -40, originalAmount: 40, remainingAmount: 40, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), dueDate: dueIso, note: n },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
            }, { token: bob.token });
          }

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            // Concurrent 409 conflict race: Bob and Alice simultaneously fire conflicting extend-debt REQUEST calls on all 5 -> assert [200, 409] on every tx!
            const raceResults = await Promise.all(
              txIds.map((tid) =>
                Promise.all([
                  apiReq('/api/transactions/extend-debt', 'POST', {
                    transactionId: tid,
                    actionType: 'REQUEST',
                    requestedBy: bob.user.username,
                    counterpartyUsername: alice.user.username,
                    newDueDate: new Date(Date.now() + 14 * 86400000).toISOString(),
                    reason: 'Bob concurrent race',
                  }, { token: bob.token }),
                  apiReq('/api/transactions/extend-debt', 'POST', {
                    transactionId: tid,
                    actionType: 'REQUEST',
                    requestedBy: alice.user.username,
                    counterpartyUsername: bob.user.username,
                    newDueDate: new Date(Date.now() + 21 * 86400000).toISOString(),
                    reason: 'Alice concurrent race',
                  }, { token: alice.token }),
                ])
              )
            );
            for (let ri = 0; ri < raceResults.length; ri++) {
              const statuses = raceResults[ri].map((r) => r.status).sort((a, b) => a - b);
              assert(statuses[0] === 200 && statuses[1] === 409, `U10: concurrent race #${ri + 1} expected [200, 409], got ${JSON.stringify(statuses)}`);
            }
            // Clear pending extensions cleanly from whichever party won each race
            for (let ri = 0; ri < txIds.length; ri++) {
              const tid = txIds[ri];
              const winnerAuth = raceResults[ri][0].status === 200 ? bob : alice;
              const loserAuth = winnerAuth === bob ? alice : bob;
              const cRes = await apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: tid,
                actionType: 'CANCEL',
                requestedBy: winnerAuth.user.username,
                counterpartyUsername: loserAuth.user.username,
              }, { token: winnerAuth.token });
              assert(cRes.status === 200, `U10: cleared race pending extension on ${tid}`);
            }

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            for (const n of notes) {
              const card = await ensureFeedCardExpanded(bobObj.page, n);
              await card.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
              const modal = bobObj.page.locator('div.fixed.inset-0').last();
              await modal.getByRole('button', { name: '+أسبوع', exact: true }).click();
              await triggerAndWaitApi(bobObj.page, '/api/transactions/extend-debt', () => modal.locator('button[type="submit"]').click());
              await bobObj.page.waitForTimeout(80);
            }

            // Withdraw #5 on Bob UI
            const bCanc = bobObj.page.locator('section div.rounded-2xl', { hasText: 'طلب تمديد مهلة الدين' }).last();
            await bCanc.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(bobObj.page, '/api/transactions/extend-debt', () =>
              bCanc.getByRole('button', { name: 'سحب وإلغاء طلب التمديد' }).click()
            );

            // Alice reloads & Accepts 2 + Rejects 2
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const act of ['قبول', 'قبول', 'رفض', 'رفض']) {
              const b = aliceObj.page.locator('section div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/extend-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              await aliceObj.page.waitForTimeout(80);
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              const extA = s.body.transactions.filter((t) => notes.includes(t.note) && t.dueDate !== dueIso).length;
              const extB = sb.body.transactions.filter((t) => notes.some((n) => String(t.note || '').includes(n)) && t.dueDate !== dueIso).length;
              assert(extA === 2 && extB === 2, `U10: expected 2 extended dueDates on both sides, got Alice=${extA}, Bob=${extB}`);
              for (const n of notes) {
                const txA = s.body.transactions.find((t) => t.note === n);
                const txB = sb.body.transactions.find((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(n));
                assert(txA?.dueDate && txA.dueDate === txB?.dueDate, `U10: dueDate synced for ${n} (Alice=${txA?.dueDate}, Bob=${txB?.dueDate})`);
                assert(Math.abs(Number(txA?.remainingAmount) - 40) <= 0.01 && Math.abs(Number(txB?.remainingAmount) - 40) <= 0.01, `U10: ${n} amount untouched`);
              }
            }, 'U10: 5 extensions (2 accept, 2 reject, 1 cancel) stable across 15s', {
              auth: alice,
              requiredTxIds: txIds,
              expectedWalletCash: 4800,
              expectedOwedToMe: 200,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 200 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: txIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5200,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 200,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -200 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 11: Batch 5 Partial + Full Repayment + 5 Settlement Claims + FIFO Settle -> 15s
      // =======================================================================
      {
        id: 'U11',
        name: 'U11: 5 partial/full repayments + 5 settlement claims (accept/reject/cancel) + FIFO settle -> 15s',
        run: async () => {
          const uid = nextUid('u11');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U11', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U11', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            // 5 Direct debts (distinct amounts 20..24 = 110 total) for FIFO settle (`تصفية الحساب`)
            const fifoNotes = [`${uid}_Fifo1`, `${uid}_Fifo2`, `${uid}_Fifo3`, `${uid}_Fifo4`, `${uid}_Fifo5`];
            const fifoAmts = ['20', '21', '22', '23', '24'];
            for (let i = 0; i < fifoNotes.length; i++) {
              await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'FifoPeerU11', amount: fifoAmts[i], note: fifoNotes[i] });
            }
            // Partial repay $5 on ALL 5 direct debts (110 -> 85 total) via UI (direct single settle calls /api/transactions/settle-direct)
            for (const fn of fifoNotes) {
              const fCard = await ensureFeedCardExpanded(aliceObj.page, fn);
              await fCard.getByRole('button', { name: 'تأكيد السداد' }).click();
              const pModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await pModal.locator('input[type="number"]').fill('5');
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => pModal.getByRole('button', { name: 'تأكيد السداد' }).click());
              await pModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              await aliceObj.page.waitForTimeout(80);
            }

            // Full FIFO settle remaining $85 across all 5 debts on FifoPeerU11 via ContactCardList `تصفية الحساب`
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const fPeerCard = aliceObj.page.locator('div.rounded-2xl', { hasText: 'FifoPeerU11' }).first();
            await fPeerCard.waitFor({ state: 'visible', timeout: 8000 });
            await fPeerCard.click();
            await fPeerCard.getByRole('button', { name: 'تصفية الحساب' }).click();
            const fifoModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => fifoModal.getByRole('button', { name: 'تأكيد السداد' }).click());

            // 5 Confirmed bilateral debts -> Bob sends partial then full settlement claims (PS1 & PS2 partial $10 -> full $20; PS3 & PS4 rejected; PS5 cancelled)
            const peerNotes = [`${uid}_PS1`, `${uid}_PS2`, `${uid}_PS3`, `${uid}_PS4`, `${uid}_PS5`];
            const peerTxIds = [];
            for (const pn of peerNotes) {
              const tid = `tx-${crypto.randomUUID()}`;
              peerTxIds.push(tid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -30, originalAmount: 30, remainingAmount: 30, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: pn },
              }, { token: alice.token, bypassCooldown: true });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
              }, { token: bob.token });
            }

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);

            const claimPlan = [
              { note: peerNotes[0], amt: '10', outcome: 'CONFIRM' },
              { note: peerNotes[0], amt: '20', outcome: 'CONFIRM' },
              { note: peerNotes[1], amt: '10', outcome: 'CONFIRM' },
              { note: peerNotes[1], amt: '20', outcome: 'CONFIRM' },
              { note: peerNotes[2], amt: '12', outcome: 'REJECT' },
              { note: peerNotes[3], amt: '13', outcome: 'REJECT' },
              { note: peerNotes[4], amt: '14', outcome: 'CANCEL' },
            ];

            for (const step of claimPlan) {
              const c = await ensureFeedCardExpanded(bobObj.page, step.note);
              await c.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
              const m = bobObj.page.locator('div.fixed.inset-0').last();
              await m.locator('input[type="number"]').fill(step.amt);
              await triggerAndWaitApi(bobObj.page, '/api/transactions/create-online', () => m.getByRole('button', { name: 'طلب تأكيد السداد' }).click());

              if (step.outcome === 'CANCEL') {
                const bCancClaim = bobObj.page.locator('section div.rounded-2xl', { hasText: 'طلب سداد دين' }).first();
                await bCancClaim.waitFor({ state: 'visible', timeout: 8000 });
                await triggerAndWaitApi(bobObj.page, '/api/transactions/respond-online', () =>
                  bCancClaim.getByRole('button', { name: 'إلغاء الطلب' }).click()
                );
              } else {
                const sBan = aliceObj.page.locator('section div.rounded-2xl', { hasText: bob.user.username }).filter({ hasText: step.amt }).first();
                await sBan.waitFor({ state: 'visible', timeout: 10000 });
                await sBan.getByRole('button', { name: step.outcome === 'CONFIRM' ? 'قبول' : 'رفض', exact: true }).click();
                await confirmVerificationModal(aliceObj.page, step.outcome);
                // Wait for Bob's live poll to clear the resolved outgoing settlement claim before sending the next claim
                await bobObj.page.waitForFunction(
                  () => !(document.body.textContent || '').includes('طلب سداد دين'),
                  null,
                  { timeout: 10000 }
                );
              }
              await bobObj.page.waitForTimeout(100);
            }

            // Expected Alice cash: 5000 - 110 (fifo) + 110 (fifo settled) - 150 (5*30) + 60 (2*30 settled) = 4910!
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              for (const fn of fifoNotes) {
                assert(s.body.transactions.find((t) => t.note === fn)?.settled === true, `U11: FIFO ${fn} settled`);
              }
              assert(s.body.transactions.find((t) => t.note === peerNotes[0])?.settled === true, 'U11: PS1 settled on Alice');
              assert(s.body.transactions.find((t) => t.note === peerNotes[1])?.settled === true, 'U11: PS2 settled on Alice');
              assert(sb.body.transactions.find((t) => String(t.note || '').includes(peerNotes[0]))?.settled === true, 'U11: PS1 settled on Bob');
              assert(sb.body.transactions.find((t) => String(t.note || '').includes(peerNotes[1]))?.settled === true, 'U11: PS2 settled on Bob');
              for (let idx = 2; idx <= 4; idx++) {
                const unNote = peerNotes[idx];
                const unTid = peerTxIds[idx];
                const txA = s.body.transactions.find((t) => (t.id === unTid || t.originalTxId === unTid) && t.subType !== 'SETTLEMENT');
                const txB = sb.body.transactions.find((t) => (t.id === unTid || t.originalTxId === unTid) && t.subType !== 'SETTLEMENT');
                assert(!txA?.settled && Math.abs(Number(txA?.remainingAmount) - 30) <= 0.01, `U11 Alice: rejected/cancelled claim did not alter ${unNote}`);
                assert(!txB?.settled && Math.abs(Number(txB?.remainingAmount) - 30) <= 0.01, `U11 Bob: rejected/cancelled claim did not alter ${unNote}`);
              }
            }, 'U11: 5 partial+FIFO settles + partial-then-full settlement claims stable across 15s', {
              auth: alice,
              requiredTxIds: peerTxIds,
              expectedWalletCash: 4910,
              expectedOwedToMe: 90,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: 'FifoPeerU11', tab: 'LOCAL', expectedNet: 0 },
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 90 },
              ],
              staleBackupAttempt: { walletCash: 4800, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: peerTxIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5090,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 90,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -90 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 12: Batch 5 Waivers + Bilateral Netting + 5 Reminders -> 15s
      // =======================================================================
      {
        id: 'U12',
        name: 'U12: 5 creditor waivers (zero fake cash) + bilateral netting + 5 reminders -> 15s',
        run: async () => {
          const uid = nextUid('u12');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U12', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U12', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const notes = [`${uid}_W1`, `${uid}_W2`, `${uid}_W3`, `${uid}_W4`, `${uid}_W5`];
          const txIds = [];
          for (const n of notes) {
            const tid = `tx-${crypto.randomUUID()}`;
            txIds.push(tid);
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -40, originalAmount: 40, remainingAmount: 40, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: n },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
            }, { token: bob.token });
          }
          // Opposing debt from Bob -> Alice ($50) for Bilateral Netting
          const oppId = `tx-${crypto.randomUUID()}`;
          await apiReq('/api/transactions/create-online', 'POST', {
            senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
            transaction: { id: oppId, contactName: `@${alice.user.username}`, signedAmount: -50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Opp50` },
          }, { token: bob.token, bypassCooldown: true });
          await apiReq('/api/transactions/respond-online', 'POST', {
            responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: oppId,
          }, { token: alice.token });

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            // Waive $10 on all 5 (40 -> 30 each; total 150) + send 5 reminders
            for (const n of notes) {
              const card = await ensureFeedCardExpanded(aliceObj.page, n);
              await card.getByRole('button', { name: 'تنازل' }).click();
              const wm = aliceObj.page.locator('div.fixed.inset-0').last();
              await wm.getByRole('button', { name: 'تخفيض جزء من الدين' }).click();
              await wm.locator('input[type="number"], input[inputmode="decimal"]').first().fill('10');
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => wm.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());
              await aliceObj.page.waitForTimeout(80);

              const rCard = await ensureFeedCardExpanded(aliceObj.page, n);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/send-debt-reminder', () => rCard.getByRole('button', { name: 'تذكير' }).click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Bilateral Netting (`تصفية المقاصة`): 150 vs 50 -> 100 owed to Alice! Zero fake cash!
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const bCard = aliceObj.page.locator('div.rounded-2xl', { hasText: bob.user.username }).first();
            await bCard.waitFor({ state: 'visible', timeout: 8000 });
            if ((await bCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) await bCard.locator('h4').first().click();
            await bCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
            const nm = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/debts/netting', () => nm.getByRole('button', { name: /إجراء المقاصة/ }).click());

            // Verify notifications ONLY on Bob (debtor), zero fake cash on either side (Alice=5000-200+50=4850, Bob=5000+200-50=5150)
            const [aNotifs, bNotifs] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            assert(bNotifs.filter((n) => n.type === 'DEBT_REDUCED').length >= 5, 'U12: Bob received 5 DEBT_REDUCED notifs');
            assert(bNotifs.filter((n) => n.type === 'DEBT_REMINDER_RECEIVED').length >= 5, 'U12: Bob received 5 reminders');
            assert(!aNotifs.some((n) => n.type === 'DEBT_REDUCED' || n.type === 'DEBT_REMINDER_RECEIVED'), 'U12: Alice got 0 debtor-only notifs');

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const b = await getDisplayedHeaderBalances(aliceObj.page);
              assert(Math.abs(b.owedToYou - 100) <= 0.1 && Math.abs(b.youOwe) <= 0.1, `U12: post-netting owed=${b.owedToYou}, iOwe=${b.youOwe}`);
            }, 'U12: 5 waivers + 5 reminders + netting stable across 15s', {
              auth: alice,
              requiredTxIds: txIds,
              expectedWalletCash: 4850,
              expectedOwedToMe: 100,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 100 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  requiredTxIds: txIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5150,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 100,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -100 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobObj.page,
                  expectedWalletCash: 5150,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 100,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -100 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 13: Batch 5 Multi-Currency & FX (FIXED vs FLOATING, USD/EUR/SAR/LBP) -> 15s
      // =======================================================================
      {
        id: 'U13',
        name: 'U13: 5 multi-currency FX txs + live rate shift + wallet switch + repay + netting -> 15s',
        run: async () => {
          const uid = nextUid('u13');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U13', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U13', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 0.92 }).catch(() => {});
          await apiReq('/api/test/set-rate', 'POST', { currency: 'SAR', rate: 3.75 }).catch(() => {});

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
          try {
            const specs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'FxPeer1', currency: 'EUR', ratePolicy: 'FIXED_AT_CREATION', amount: '92', note: `${uid}_FxEurFix` },
              { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'FxPeer1', currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '93', note: `${uid}_FxEurFlt` },
              { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'FxPeer2', currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '375', note: `${uid}_FxSarFlt` },
              { kind: 'EXPENSE', dated: false, currency: 'LBP', amount: '900000', note: `${uid}_FxLbpExp` },
              { kind: 'INCOME', dated: false, currency: 'USD', amount: '100', note: `${uid}_FxUsdInc` },
            ];
            for (const sp of specs) {
              await createDirectViaUI(aliceObj.page, sp);
            }
            // Add bilateral EUR floating pair for netting test
            const bilIdA = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: bilIdA, contactName: `@${bob.user.username}`, signedAmount: -92, originalAmount: 92, remainingAmount: 92, originalCurrency: 'EUR', settlementRateType: 'FLOATING_MARKET_RATE', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilEurA` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: bilIdA,
            }, { token: bob.token });
            const bilIdB = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
              transaction: { id: bilIdB, contactName: `@${alice.user.username}`, signedAmount: -46, originalAmount: 46, remainingAmount: 46, originalCurrency: 'EUR', settlementRateType: 'FLOATING_MARKET_RATE', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilEurB` },
            }, { token: bob.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: bilIdB,
            }, { token: alice.token });

            // Shift live exchange rate mid-test! (EUR: 0.92 -> 1.05) + refresh rates + switch wallet currency USD -> EUR -> USD
            await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 1.05 });
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            const walletCurrSel = aliceObj.page.locator('select[title="تغيير عملة المحفظة"]').first();
            await walletCurrSel.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/sync/wallet-cash', () => walletCurrSel.selectOption('EUR'));
            await aliceObj.page.waitForTimeout(150);
            await triggerAndWaitApi(aliceObj.page, '/api/sync/wallet-cash', () => walletCurrSel.selectOption('USD'));
            await aliceObj.page.waitForTimeout(150);

            // Partial repayment on FxEurFix via UI + bilateral netting on Bob FX pair
            const fixCard = await ensureFeedCardExpanded(aliceObj.page, `${uid}_FxEurFix`);
            await fixCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const repModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await repModal.locator('input[type="number"]').fill('46');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => repModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await repModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const bCard = aliceObj.page.locator('div.rounded-2xl', { hasText: bob.user.username }).first();
            await bCard.waitFor({ state: 'visible', timeout: 8000 });
            if ((await bCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) await bCard.locator('h4').first().click();
            await bCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
            const netModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/debts/netting', () => netModal.getByRole('button', { name: /إجراء المقاصة/ }).click());

            const srv = await restoreLedger(alice);
            const ids = specs.map((sp) => srv.body.transactions.find((t) => t.note === sp.note).id);

            // Sync live exchange rates in Bob's open tab and wait for pollLedger to sync bilateral netting before Baseline
            await triggerAndWaitApi(bobObj.page, '/api/rates/status', () =>
              bobObj.page.locator('button[title="تحديث السعر الحي"]').first().click(),
            );
            await bobObj.page.waitForTimeout(1800);

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              const eurFix = s.body.transactions.find((t) => t.note === `${uid}_FxEurFix`);
              const eurFlt = s.body.transactions.find((t) => t.note === `${uid}_FxEurFlt`);
              const lbpExp = s.body.transactions.find((t) => t.note === `${uid}_FxLbpExp`);
              const bilAA = s.body.transactions.find((t) => t.id === bilIdA || t.originalTxId === bilIdA);
              const bilAB = sb.body.transactions.find((t) => t.id === bilIdA || t.originalTxId === bilIdA);
              const bilB = s.body.transactions.find((t) => t.id === bilIdB || t.originalTxId === bilIdB);
              assert(eurFix?.originalCurrency === 'EUR' && Number(eurFix?.originalAmount) === 92 && Math.abs(Number(eurFix?.remainingAmount) - 46) <= 0.1, 'U13: EUR fixed partially repaid 92->46');
              assert(eurFlt?.originalCurrency === 'EUR' && Number(eurFlt?.remainingAmount) === 93 && !eurFlt?.settled, 'U13: EUR floating intact at 93 EUR');
              assert(lbpExp?.originalCurrency === 'LBP' && Number(lbpExp?.originalAmount) === 900000, 'U13: LBP zero-decimal preserved');
              assert(Math.abs(Number(bilAA?.remainingAmount) - 46) <= 0.1 && Math.abs(Number(bilAB?.remainingAmount) - 46) <= 0.1, 'U13: bilateral EUR netting left 46 EUR on Alice & Bob');
              assert(bilB?.settled === true, 'U13: opposing FX bilateral debt settled via netting');
            }, 'U13: 5 multi-currency FX txs + rate shift + wallet switch + repay + netting stable across 15s', {
              auth: alice,
              requiredTxIds: ids,
              expectedWalletCash: 4788.85,
              cashTolerance: 0.5,
              expectedOwedToMe: 282.38,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: 'FxPeer1', tab: 'LOCAL', expectedNet: 138.57, tolerance: 0.4 },
                { match: 'FxPeer2', tab: 'LOCAL', expectedNet: 100, tolerance: 0.35 },
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 43.81, tolerance: 0.4 },
              ],
              staleBackupAttempt: { walletCash: 9999, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: [bilIdA, bilIdB],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5050,
                  cashTolerance: 0.35,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 43.81,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -43.81, tolerance: 0.4 },
                  ],
                },
              ],
            });
          } finally {
            await apiReq('/api/test/set-rate', 'POST', { resetAll: true }).catch(() => {});
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 14: Batch 5 Wallet Cash Ops + 5 Explicit "" Field Clears -> 15s
      // =======================================================================
      {
        id: 'U14',
        name: 'U14: 5 wallet cash inflows/outflows + 5 explicit "" clears (5 txs & 5 contacts) -> 15s',
        run: async () => {
          const uid = nextUid('u14');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U14', `${uid}_d1`);
          const preContacts = Array.from({ length: 5 }, (_, i) => ({
            id: `c-online-local-${crypto.randomUUID()}`,
            name: `${uid}_ClearC${i + 1}`,
            email: `clearc${i + 1}@example.com`,
            phone: `+9617000000${i}`,
            notes: `ClearNote${i}`,
            avatarImage: buildLargeDataUrl(1024),
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          }));
          await apiReq('/api/sync/backup', 'POST', {
            userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
            walletCash: 5000, hasManualBaseCash: true, contacts: preContacts, transactions: [],
          }, { token: alice.token });
          await seedWalletCash(alice, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          try {
            // 5 Wallet cash movements (3 inflows + 2 outflows = +300 - 100 = +200 -> 5200, distinct amounts avoid 10s dup-guard)
            const cashSpecs = [
              ['INCOME', '101', `${uid}_Cash1`],
              ['INCOME', '102', `${uid}_Cash2`],
              ['INCOME', '97', `${uid}_Cash3`],
              ['EXPENSE', '49', `${uid}_Cash4`],
              ['EXPENSE', '51', `${uid}_Cash5`],
            ];
            for (const [kind, amt, note] of cashSpecs) {
              await createDirectViaUI(aliceObj.page, { kind, dated: false, amount: amt, note });
            }
            const preTxSrv = await restoreLedger(alice);
            const cashTxIds = cashSpecs.map(([, , note]) => preTxSrv.body.transactions.find((t) => t.note === note).id);

            // Explicit "" clear of note & reasons on all 5 transactions via UI
            for (const [, , note] of cashSpecs) {
              const txCard = await ensureFeedCardExpanded(aliceObj.page, note);
              await txCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              // Remove any selected reason chip & clear note input to ""
              while ((await modal.locator('button', { hasText: '×' }).count()) > 0) {
                await modal.locator('button', { hasText: '×' }).first().click();
              }
              await modal.locator('input[type="text"]').last().fill('');
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-direct', () => modal.locator('button[type="submit"]').click());
              await modal.waitFor({ state: 'hidden', timeout: 8000 });
              await aliceObj.page.waitForTimeout(60);
            }

            // Explicit "" clear on all 5 contacts via UI
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            for (const c of preContacts) {
              const card = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: c.name }) }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              await card.click();
              await card.getByRole('button', { name: 'تعديل' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.getByRole('button', { name: /إزالة الصورة واستخدام اللون/ }).click();
              await modal.locator('input[type="tel"]').fill('');
              await modal.locator('input[placeholder*="صديق، زميل عمل"]').fill('');
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => modal.locator('button[type="submit"]').click());
              await modal.waitFor({ state: 'hidden', timeout: 8000 });
              await aliceObj.page.waitForTimeout(80);
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const s = await restoreLedger(alice);
              for (const c of preContacts) {
                const found = s.body.contacts.find((x) => x.id === c.id);
                assert(found && found.phone === '' && (found.notes ?? '') === '' && (found.avatarImage ?? '') === '', `U14: ${c.name} fields stayed cleared`);
              }
              for (const tid of cashTxIds) {
                const tx = s.body.transactions.find((x) => x.id === tid);
                assert(tx && (tx.note ?? '') === '', `U14: tx ${tid} cleared note stayed ""`);
              }
            }, 'U14: 5 wallet cash ops + 5 explicit "" clears (txs & contacts) persisted across 15s', {
              auth: alice,
              requiredTxIds: cashTxIds,
              expectedWalletCash: 5200,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: preContacts.map((c) => ({ match: c.name, tab: 'LOCAL', expectedNet: 0 })),
              staleBackupAttempt: { walletCash: 5000, contacts: preContacts, transactions: preTxSrv.body?.transactions || [] },
            });
          } finally {
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 15: Batch 5 Archive x2 / Restore + 5 Unfriend / Re-friend -> 15s
      // =======================================================================
      {
        id: 'U15',
        name: 'U15: Archive x2/Restore x2 (5 >60KB contacts + 5 friends) + Unfriend 5 & Re-friend + Delete 5 -> 15s',
        run: async () => {
          const uid = nextUid('u15');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U15', `${uid}_d1`);
          const peers = [];
          for (let i = 0; i < 5; i++) {
            const p = await registerVerifyAndLogin(`${uid}_p${i}`, `${uid}_p${i}@fairshare-test.org`, TEST_PASSWORD, `Peer15_${i}`, `${uid}_dp${i}`);
            await makeFriends(alice, p);
            await seedWalletCash(p, 5000);
            peers.push(p);
          }
          const bigAvatar = buildLargeDataUrl(70000);
          const local5 = Array.from({ length: 5 }, (_, i) => ({
            id: `c-online-local-${crypto.randomUUID()}`,
            name: `${uid}_BigLoc${i}`,
            avatarImage: bigAvatar,
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          }));
          const preSrv = await restoreLedger(alice);
          await apiReq('/api/sync/backup', 'POST', {
            userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
            walletCash: 5000, hasManualBaseCash: true,
            contacts: [...(preSrv.body?.contacts || []), ...local5], transactions: [],
          }, { token: alice.token });
          await seedWalletCash(alice, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          const p0Obj = await openAuthenticatedPage(browser, peers[0], `${uid}-p0`);
          const p2Obj = await openAuthenticatedPage(browser, peers[2], `${uid}-p2`);
          try {
            // Archive x2 & Restore x2 for all 5 >60KB local contacts via UI
            for (let cycle = 1; cycle <= 2; cycle++) {
              await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
              await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              for (const lc of local5) {
                const card = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: lc.name }) }).first();
                await card.waitFor({ state: 'visible', timeout: 8000 });
                await card.click();
                await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => card.getByRole('button', { name: 'أرشفة' }).click());
                await aliceObj.page.waitForTimeout(60);
              }
              await clickDesktopTab(aliceObj.page, /الأرشيف/);
              await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
              for (const lc of local5) {
                const ac = aliceObj.page.locator('div.rounded-3xl', { hasText: lc.name }).first();
                await ac.waitFor({ state: 'visible', timeout: 8000 });
                await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => ac.getByRole('button', { name: 'استعادة' }).click());
                await aliceObj.page.waitForTimeout(60);
              }
            }

            // Archive & Restore all 5 zero-balance friends via UI
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of peers) {
              const fc = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${p.user.username}` }) }).first();
              await fc.waitFor({ state: 'visible', timeout: 8000 });
              await fc.click();
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => fc.getByRole('button', { name: 'أرشفة' }).click());
              await aliceObj.page.waitForTimeout(60);
            }
            await clickDesktopTab(aliceObj.page, /الأرشيف/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of peers) {
              const af = aliceObj.page.locator('div.rounded-3xl', { hasText: `@${p.user.username}` }).first();
              await af.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => af.getByRole('button', { name: 'استعادة' }).click());
              await aliceObj.page.waitForTimeout(60);
            }

            // Unfriend all 5 friends via UI -> Re-friend first 2 via API -> verify ZERO duplicate cards!
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of peers) {
              const fc = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${p.user.username}` }) }).first();
              await fc.waitFor({ state: 'visible', timeout: 8000 });
              await fc.click();
              await fc.getByRole('button', { name: 'إلغاء الصداقة' }).click();
              await triggerAndWaitApi(aliceObj.page, '/api/friends/remove', () =>
                aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click()
              );
              await aliceObj.page.waitForTimeout(80);
            }

            // Re-friend first 2 peers & verify zero-duplicate friend card rendering
            for (const rp of peers.slice(0, 2)) {
              await makeFriends(alice, rp);
            }
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const rp of peers.slice(0, 2)) {
              const dupCount = await aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${rp.user.username}` }) }).count();
              assert(dupCount === 1, `U15: zero-duplicate check for re-friended @${rp.user.username} (count=${dupCount})`);
            }

            // Verify >60KB avatars survived Archive/Restore x2, then delete the 5 local contacts via UI
            const midSrv = await restoreLedger(alice);
            for (const lc of local5) {
              const c = midSrv.body.contacts.find((x) => x.id === lc.id);
              assert(c && !c.isArchived && (c.avatarImage || '').length > 60000, `U15: ${lc.name} survived x2 archive/restore with >60KB avatar`);
            }
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            for (const lc of local5) {
              const card = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: lc.name }) }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              await card.click();
              await card.getByRole('button', { name: 'حذف' }).click();
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () =>
                aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: /حذف نهائياً|نعم|تأكيد الحذف|حذف/ }).last().click()
              );
              await aliceObj.page.waitForTimeout(60);
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
              await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
              for (const rp of peers.slice(0, 2)) {
                const cnt = await aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${rp.user.username}` }) }).count();
                assert(cnt === 1, `U15: re-friended @${rp.user.username} zero-duplicate count=${cnt}`);
              }
            }, 'U15: Archive x2/Restore x2 + Unfriend 5/Re-friend 2 + Delete 5 local contacts stable across 15s', {
              auth: alice,
              absentContactIds: local5.map((x) => x.id),
              requiredFriendUsernames: peers.slice(0, 2).map((p) => p.user.username),
              absentFriendUsernames: peers.slice(2).map((p) => p.user.username),
              expectedWalletCash: 5000,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                ...peers.slice(0, 2).map((p) => ({ match: p.user.username, altMatch: p.user.name, tab: 'FRIENDS', expectedNet: 0 })),
                ...peers.slice(2).map((p) => ({ match: p.user.username, altMatch: p.user.name, tab: 'FRIENDS', absent: true })),
              ],
              staleBackupAttempt: { walletCash: 5000, contacts: local5.map((x) => ({ ...x, isArchived: true })) },
              counterparties: [
                {
                  auth: peers[0],
                  page: p0Obj.page,
                  requiredFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 }],
                },
                {
                  auth: peers[2],
                  page: p2Obj.page,
                  absentFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', absent: true }],
                },
                ...peers.filter((_, idx) => idx !== 0 && idx !== 2).map((p, idx) => ({
                  auth: p,
                  ...(idx === 0 ? { requiredFriendUsernames: [alice.user.username] } : { absentFriendUsernames: [alice.user.username] }),
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    idx === 0
                      ? { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 }
                      : { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', absent: true },
                  ],
                })),
              ],
            });
          } finally {
            await aliceObj.context.close();
            await p0Obj.context.close();
            await p2Obj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 16: Batch 5 Friend Requests + 5 Notifications Read/Delete + Account Delete Rereg -> 15s
      // =======================================================================
      {
        id: 'U16',
        name: 'U16: 5 friend requests (3 accept, 2 reject) + 5 notifs read/delete + account delete/rereg -> 15s',
        run: async () => {
          const uid = nextUid('u16');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U16', `${uid}_d1`);
          await seedWalletCash(alice, 5000);
          const senders = [];
          for (let i = 0; i < 5; i++) {
            const s = await registerVerifyAndLogin(`${uid}_s${i}`, `${uid}_s${i}@fairshare-test.org`, TEST_PASSWORD, `Sender16_${i}`, `${uid}_ds${i}`);
            await seedWalletCash(s, 5000);
            await apiReq('/api/friends/send-request', 'POST', {
              senderUsername: s.user.username, senderId: s.user.id, senderName: s.user.name, targetUsername: alice.user.username,
            }, { token: s.token, bypassCooldown: true });
            senders.push(s);
          }

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          const s0Obj = await openAuthenticatedPage(browser, senders[0], `${uid}-s0`);
          const s3Obj = await openAuthenticatedPage(browser, senders[3], `${uid}-s3`);
          try {
            // Test Deep-Link by clicking a notification item (opens FriendRequestsModal), close, then open Notif center to mark read & delete 5
            const preNotifs = await getServerNotifs(alice);
            assert(preNotifs.length >= 5, `U16: expected >=5 notifications, got ${preNotifs.length}`);
            await aliceObj.page.getByRole('button', { name: 'الإشعارات والتنبيهات' }).click();
            let nModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await nModal.waitFor({ state: 'visible', timeout: 8000 });
            await nModal.locator('div.rounded-2xl', { hasText: /طلب صداقتك|طلب صداقة|صداق/ }).first().click();
            const deepFriendModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await deepFriendModal.getByText(/طلبات الصداقة/).first().waitFor({ state: 'visible', timeout: 8000 });
            await deepFriendModal.locator('button').first().click();
            await deepFriendModal.waitFor({ state: 'hidden', timeout: 5000 });

            // Re-open NotificationCenterModal, mark all read & delete 5 notifications BEFORE resolving requests
            await aliceObj.page.getByRole('button', { name: 'الإشعارات والتنبيهات' }).click();
            nModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await nModal.waitFor({ state: 'visible', timeout: 8000 });
            const markBtn = nModal.locator('button[title="تحديد الكل كمقروء"]');
            if ((await markBtn.count()) > 0) {
              await triggerAndWaitApi(aliceObj.page, '/api/notifications/read', () => markBtn.click());
            }
            for (let i = 0; i < 5; i++) {
              const delBtn = nModal.locator('button[title="حذف هذا الإشعار"]').first();
              if ((await delBtn.count()) > 0) {
                await triggerAndWaitApi(aliceObj.page, '/api/notifications/delete', () => delBtn.click());
                await aliceObj.page.waitForTimeout(80);
              }
            }
            await nModal.locator('button').first().click();
            await nModal.waitFor({ state: 'hidden', timeout: 5000 });

            const postNotifs = await getServerNotifs(alice);
            assert(postNotifs.length <= preNotifs.length - 5, 'U16: 5 notifications deleted');

            // Accept 3, Reject 2 via FriendRequestsModal UI
            await aliceObj.page.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
            const fModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await fModal.waitFor({ state: 'visible', timeout: 8000 });
            for (const s of senders.slice(0, 3)) {
              const reqCard = fModal.locator('div.rounded-2xl', { hasText: `@${s.user.username}` }).first();
              await reqCard.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/friends/respond', () => reqCard.getByRole('button', { name: 'قبول الصداقة' }).click());
              await aliceObj.page.waitForTimeout(100);
            }
            for (const s of senders.slice(3)) {
              const reqCard = fModal.locator('div.rounded-2xl', { hasText: `@${s.user.username}` }).first();
              await reqCard.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/friends/respond', () => reqCard.getByRole('button', { name: 'تجاهل' }).click());
              await aliceObj.page.waitForTimeout(100);
            }
            await fModal.locator('button').first().click();
            await fModal.waitFor({ state: 'hidden', timeout: 5000 });

            // Create 5 transactions before 15s check & account deletion
            const preDelNotes = Array.from({ length: 5 }, (_, i) => `${uid}_PreDelTx${i}`);
            for (let i = 0; i < 5; i++) {
              await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: String(10 + i), note: preDelNotes[i] });
            }

            await verifyDeepBatch15s(aliceObj.page, async () => {}, 'U16: 3 accepted + 2 rejected friends & 5 deleted notifs + 5 txs stable across 15s', {
              auth: alice,
              requiredFriendUsernames: senders.slice(0, 3).map((s) => s.user.username),
              absentFriendUsernames: senders.slice(3).map((s) => s.user.username),
              expectedWalletCash: 4940,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                ...senders.slice(0, 3).map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', expectedNet: 0 })),
                ...senders.slice(3).map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', absent: true })),
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: senders[0],
                  page: s0Obj.page,
                  requiredFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 }],
                },
                {
                  auth: senders[3],
                  page: s3Obj.page,
                  absentFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', absent: true }],
                },
                ...[senders[1], senders[2], senders[4]].map((s, idx) => ({
                  auth: s,
                  ...(idx < 2 ? { requiredFriendUsernames: [alice.user.username] } : { absentFriendUsernames: [alice.user.username] }),
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                })),
              ],
            });

            // Account deletion & immediate re-registration with exact same Gmail & username -> 0 old notifications & 0 old transactions!
            await clickDesktopTab(aliceObj.page, /الحساب والأمان/);
            await aliceObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            await aliceObj.page.locator('div.rounded-2xl.border', { hasText: `@${alice.user.username}` }).first().getByTitle('حذف الحساب').click();
            await aliceObj.page.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(TEST_PASSWORD);
            await aliceObj.page.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
            await aliceObj.page.waitForTimeout(300);
            const delOtp = await getOtpFor(alice.user.email, alice.user.id);
            await aliceObj.page.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(delOtp);
            await triggerAndWaitApi(aliceObj.page, '/api/auth/delete-account', () =>
              aliceObj.page.getByRole('button', { name: 'حذف الحساب نهائياً' }).click()
            );

            // Re-register exact same username & email -> verify 0 notifications, 0 transactions, 0 friends across 15s (on both alice2 and former senders)!
            const alice2 = await registerVerifyAndLogin(alice.user.username, alice.user.email, TEST_PASSWORD, 'Alice Rereg U16', `${uid}_d2`);
            const alice2Obj = await openAuthenticatedPage(browser, alice2, `${uid}-rereg`);
            try {
              await verifyDeepBatch15s(alice2Obj.page, async () => {
                const [reregNotifs, reregSrv, reregFriends] = await Promise.all([
                  getServerNotifs(alice2),
                  restoreLedger(alice2),
                  getServerFriends(alice2),
                ]);
                assert(reregNotifs.length === 0, `U16: expected 0 notifications after account delete+rereg, got ${reregNotifs.length}`);
                assert((reregSrv.body?.transactions || []).length === 0, `U16: expected 0 transactions after account delete+rereg, got ${(reregSrv.body?.transactions || []).length}`);
                assert(reregFriends.friends.length === 0, `U16: expected 0 friends after account delete+rereg, got ${reregFriends.friends.length}`);
              }, 'U16: re-registered account stays completely clean (0 txs/notifs/friends) across 15s', {
                auth: alice2,
                absentNotes: preDelNotes,
                absentFriendUsernames: senders.map((s) => s.user.username),
                expectedWalletCash: 0,
                expectedOwedToMe: 0,
                expectedYouOwe: 0,
                expectedPeerBalances: senders.map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', absent: true })),
                counterparties: [
                  {
                    auth: senders[0],
                    page: s0Obj.page,
                    absentFriendUsernames: [alice.user.username],
                    expectedWalletCash: 5000,
                    expectedOwedToMe: 0,
                    expectedYouOwe: 0,
                    expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', absent: true }],
                  },
                  ...senders.slice(1).map((s) => ({
                    auth: s,
                    absentFriendUsernames: [alice.user.username],
                    expectedWalletCash: 5000,
                    expectedOwedToMe: 0,
                    expectedYouOwe: 0,
                  })),
                ],
              });
            } finally {
              await alice2Obj.context.close();
            }
          } finally {
            await aliceObj.context.close();
            await s0Obj.context.close();
            await s3Obj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 17: Account Switcher (5+ txs each) + 2-Tab Cross-Tab Live Sync -> 15s
      // =======================================================================
      {
        id: 'U17',
        name: 'U17: Sub-account acc_sub- isolation (5 txs each) + 2-tab cross-tab edit/settle/delete sync -> 15s',
        run: async () => {
          const uid = nextUid('u17');
          const accA = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'AccA U17', `${uid}_d1`);
          await seedWalletCash(accA, 5000);

          const subId = `acc_sub-${uid}`;
          const subUsername = `${uid}_sub`;
          const syncSub = await apiReq('/api/sync/accounts', 'POST', {
            userId: accA.user.id,
            accounts: [{ id: subId, username: subUsername, name: 'Sub U17', mode: 'ONLINE' }],
          }, { token: accA.token, bypassCooldown: true, headers: { 'x-device-id': `${uid}_d1` } });
          assert(syncSub.status === 200, `U17: synced sub-account ${subId}`);
          const actualSubId = (syncSub.body?.accounts || []).find((a) => a.username === subUsername)?.id || subId;

          const accAObj = await openAuthenticatedPage(browser, accA, `${uid}-tab1`);
          try {
            // Create 5 direct debts on Main accA (amounts 10..14)
            const notesA = [`${uid}_A1`, `${uid}_A2`, `${uid}_A3`, `${uid}_A4`, `${uid}_A5`];
            for (let i = 0; i < notesA.length; i++) {
              await createDirectViaUI(accAObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalU17', amount: String(10 + i), note: notesA[i] });
            }

            // Open second tab in the SAME browser context for Cross-Tab live edit + settle + delete sync!
            const tab2 = await accAObj.context.newPage();
            await tab2.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(tab2);
            await clickDesktopTab(tab2, /سجل المعاملات/);
            await tab2.getByText(notesA[4]).first().waitFor({ state: 'visible', timeout: 10000 });

            // Tab 1: Edit A1 (10 -> 15), Settle A2 (11), Delete A3, A4, A5!
            const eCard = await ensureFeedCardExpanded(accAObj.page, notesA[0]);
            await eCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const eModal = accAObj.page.locator('div.fixed.inset-0').last();
            await eModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('15');
            await triggerAndWaitApi(accAObj.page, '/api/transactions/modify-debt', () => eModal.locator('button[type="submit"]').click());
            await eModal.waitFor({ state: 'hidden', timeout: 8000 });

            const sCard = await ensureFeedCardExpanded(accAObj.page, notesA[1]);
            await sCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const sModal = accAObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(accAObj.page, '/api/transactions/settle-direct', () => sModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await sModal.waitFor({ state: 'hidden', timeout: 8000 });

            for (const dn of notesA.slice(2)) {
              await deleteDirectTxUI(accAObj.page, dn, true);
            }
            // Verify Tab 2 reflects live: deleted A3..A5 disappearance + A1 edited amount (15) + A2 settled status without reload
            await tab2.waitForFunction(
              ({ deletedArr, editNote, settleNote }) => {
                const norm = (s) => String(s || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
                const bodyTxt = norm(document.body.textContent || '');
                const deletedGone = deletedArr.every((x) => !bodyTxt.includes(x));
                const cards = Array.from(document.querySelectorAll('div.rounded-2xl'));
                const editCards = cards.filter((c) => norm(c.textContent || '').includes(editNote));
                const settleCards = cards.filter((c) => norm(c.textContent || '').includes(settleNote));
                const editOk = editCards.some((c) => norm(c.textContent || '').includes('15'));
                const settleOk = settleCards.some((c) => /مسدد بالكامل|تم السداد|Settled in full/.test(c.textContent || ''));
                return deletedGone && editOk && settleOk;
              },
              { deletedArr: notesA.slice(2), editNote: notesA[0], settleNote: notesA[1] },
              { timeout: 15000 }
            );
            const tab2Bal = await getDisplayedHeaderBalances(tab2, true);
            assert(Math.abs(tab2Bal.walletCash - 4985) <= 0.15, `U17 Tab2: walletCash=${tab2Bal.walletCash} vs 4985`);
            assert(Math.abs(tab2Bal.owedToYou - 15) <= 0.15 && Math.abs(tab2Bal.youOwe) <= 0.15, `U17 Tab2: owed=${tab2Bal.owedToYou}, youOwe=${tab2Bal.youOwe}`);
            await tab2.close();

            // Inject/Sync sub-account into UI accounts list & switch to `acc_sub-` via AccountSecurityView!
            await accAObj.page.evaluate(async ({ sid, su, pid }) => {
              const { storageService } = await import('/src/services/storageService.ts');
              const existing = storageService.getAccounts();
              if (!existing.some((a) => a.id === sid)) {
                storageService.saveAccounts([
                  ...existing,
                  { id: sid, name: 'Sub U17', username: su, parentUserId: pid, mode: 'ONLINE', createdAt: new Date().toISOString() },
                ]);
              }
            }, { sid: actualSubId, su: subUsername, pid: accA.user.id });
            await accAObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(accAObj.page);
            await clickDesktopTab(accAObj.page, /الحساب والأمان/);
            await accAObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            const subRow = accAObj.page.locator('div.rounded-2xl.border', { hasText: `@${subUsername}` }).first();
            await subRow.waitFor({ state: 'visible', timeout: 8000 });
            await subRow.locator('button').first().click();
            await accAObj.page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, actualSubId, { timeout: 10000 });

            // Create 5 txs inside sub-account `acc_sub-` (amounts 20..24 = +110 cash) -> verify strict isolation!
            const notesSub = [`${uid}_S1`, `${uid}_S2`, `${uid}_S3`, `${uid}_S4`, `${uid}_S5`];
            for (let i = 0; i < notesSub.length; i++) {
              await createDirectViaUI(accAObj.page, { kind: 'INCOME', dated: false, amount: String(20 + i), note: notesSub[i] });
            }

            const subAuth = { token: accA.token, user: { ...accA.user, id: actualSubId, username: subUsername, name: 'Sub U17' } };
            await verifyDeepBatch15s(accAObj.page, async () => {
              const [sMainBundle, sSub] = await Promise.all([
                captureServerSnapshot(accA),
                restoreLedger(subAuth),
              ]);
              assert(notesSub.every((n) => (sSub.body?.transactions || []).some((t) => t.note === n)), `U17: sub-account kept all 5 txs (got ${(sSub.body?.transactions || []).map((t) => t.note).join(',')})`);
              assert(!notesA.some((n) => (sSub.body?.transactions || []).some((t) => t.note === n)), 'U17: zero main->sub leakage');
              assert(!notesSub.some((n) => (sMainBundle.srv.body?.transactions || []).some((t) => t.note === n)), 'U17: zero sub->main leakage');
              assert(Math.abs(sMainBundle.snap.walletCash - 4985) <= 0.1, `U17: main walletCash=4985 intact (got ${sMainBundle.snap.walletCash})`);
              assert(Math.abs(sMainBundle.snap.owedToMe - 15) <= 0.1 && Math.abs(sMainBundle.snap.iOwe) <= 0.1, `U17: main owedToMe=15, iOwe=0 intact (got ${sMainBundle.snap.owedToMe}/${sMainBundle.snap.iOwe})`);
            }, 'U17: Cross-tab edit/settle/delete + acc_sub- 5-tx isolation stable across 15s', {
              auth: subAuth,
              skipVaultCheck: true,
              requiredNotes: notesSub,
              absentNotes: notesA,
              expectedWalletCash: 110,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [{ match: 'LocalU17', tab: 'LOCAL', absent: true }],
              staleBackupAttempt: { walletCash: 9999, transactions: [] },
            });
          } finally {
            await accAObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 18: Offline Batch 5+ (Create/Edit-Guard/Settle/Delete + 3x Reloads + Step-Up + UNLOAD_BACKUP) + 7-Day Silent Expiry (4 kinds) -> 15s
      // =======================================================================
      {
        id: 'U18',
        name: 'U18: Offline 5+ batch (create/settle/delete/3x-reloads/Step-Up) + 7-day expiry (4 pending kinds) -> 15s',
        run: async () => {
          const uid = nextUid('u18');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U18', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U18', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          // Seed 5+ pending items across ALL 4 kinds (2 new requests + 1 settlement claim + 1 modification + 1 extension) and backdate 8 days
          const expiredNewNotes = [`${uid}_ExpNew1`, `${uid}_ExpNew2`];
          const expiredNewIds = [];
          for (const en of expiredNewNotes) {
            const tid = `tx-${crypto.randomUUID()}`;
            expiredNewIds.push(tid);
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -15, originalAmount: 15, remainingAmount: 15, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: en },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: tid, targetKind: 'TRANSACTION', daysAgo: 8 }, { token: alice.token });
          }

          // 3 Confirmed debts to hold pending settlement claim, pending modification, and pending extension (all backdated 8 days!)
          const dueIso = new Date(Date.now() + 14 * 86400000).toISOString();
          const expDebtIds = [];
          for (const en of [`${uid}_ExpSettle`, `${uid}_ExpMod`, `${uid}_ExpExt`]) {
            const tid = `tx-${crypto.randomUUID()}`;
            expDebtIds.push(tid);
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -20, originalAmount: 20, remainingAmount: 20, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), dueDate: dueIso, note: en },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
            }, { token: bob.token });
          }
          // Pending Settlement claim
          const settleClaimId = `tx-${crypto.randomUUID()}`;
          await apiReq('/api/transactions/create-online', 'POST', {
            senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
            transaction: { id: settleClaimId, contactName: `@${alice.user.username}`, subType: 'SETTLEMENT', debtTransactionId: expDebtIds[0], signedAmount: -20, originalAmount: 20, remainingAmount: 20, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_SettleClaim` },
          }, { token: bob.token, bypassCooldown: true });
          await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: settleClaimId, targetKind: 'SETTLEMENT', daysAgo: 8 }, { token: bob.token });
          // Pending Modification
          await apiReq('/api/transactions/modify-debt', 'POST', {
            transactionId: expDebtIds[1], actorUsername: alice.user.username, counterpartyUsername: bob.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 35, reason: 'old mod',
          }, { token: alice.token });
          await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: expDebtIds[1], targetKind: 'MODIFICATION', daysAgo: 8 }, { token: alice.token });
          // Pending Extension
          await apiReq('/api/transactions/extend-debt', 'POST', {
            transactionId: expDebtIds[2], actionType: 'REQUEST', requestedBy: bob.user.username, counterpartyUsername: alice.user.username, newDueDate: new Date(Date.now() + 21 * 86400000).toISOString(), reason: 'old ext',
          }, { token: bob.token });
          await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: expDebtIds[2], targetKind: 'EXTENSION', daysAgo: 8 }, { token: alice.token });

          const aliceObj = await openAuthenticatedPage(browser, alice, uid, { offlineCapable: true });
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
          try {
            const postExpSrv = await restoreLedger(alice);
            for (const eid of [...expiredNewIds, settleClaimId]) {
              assert(!(postExpSrv.body?.transactions || []).some((t) => t.id === eid), `U18: 8-day pending tx ${eid} silently expired`);
            }
            const expModTx = (postExpSrv.body?.transactions || []).find((t) => t.id === expDebtIds[1]);
            const expExtTx = (postExpSrv.body?.transactions || []).find((t) => t.id === expDebtIds[2]);
            assert(!expModTx?.pendingAmountModification, 'U18: 8-day pending modification silently expired');
            assert(!expExtTx?.pendingExtension, 'U18: 8-day pending extension silently expired');

            // Configure PIN (1357) via AccountSecurityView UI so both client pinHash & server hasPinCode are populated!
            aliceObj.controller.allow403Or409 = true;
            await clickDesktopTab(aliceObj.page, /الحساب والأمان/);
            await aliceObj.page.getByRole('button', { name: /أمان وقفل الحساب/ }).first().click();
            const lockRow = aliceObj.page.locator('div.flex.items-center.justify-between', { has: aliceObj.page.locator('h4', { hasText: 'قفل التطبيق' }) }).first();
            await lockRow.waitFor({ state: 'visible', timeout: 8000 });
            await lockRow.locator('label').first().click();
            await aliceObj.page.getByText(/أدخل رمز PIN الجديد/).first().waitFor({ state: 'visible', timeout: 8000 });
            for (const d of ['1', '3', '5', '7']) {
              await aliceObj.page.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
            }
            await aliceObj.page.getByText(/أعد إدخال رمز PIN للتأكيد/).first().waitFor({ state: 'visible', timeout: 8000 });
            const pinUpdatePromise = aliceObj.page
              .waitForResponse((r) => r.url().includes('/api/auth/update-profile'), { timeout: 10000 })
              .catch(() => null);
            for (const d of ['1', '3', '5', '7']) {
              await aliceObj.page.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
            }
            const firstPinResp = await pinUpdatePromise;
            if (firstPinResp && firstPinResp.status() !== 200) {
              const pwInput = aliceObj.page.getByPlaceholder('كلمة المرور الحالية');
              await pwInput.waitFor({ state: 'visible', timeout: 6000 });
              await pwInput.fill(TEST_PASSWORD);
              await triggerAndWaitApi(aliceObj.page, '/api/auth/update-profile', () =>
                aliceObj.page.getByRole('button', { name: 'تأكيد', exact: true }).click()
              );
            }
            aliceObj.controller.allow403Or409 = false;
            await aliceObj.page.getByText(/مفعل \(رمز PIN\)/).first().waitFor({ state: 'visible', timeout: 8000 });

            // Verify PENDING_UNLOAD_BACKUP recovery: abort /api/sync/backup once while adding a zero-balance contact, trigger beforeunload, verify fairshare_pending_unload_backup_v1 is saved, then reload online & verify server recovery!
            aliceObj.controller.allowExpectedNetworkErrors = true;
            await aliceObj.page.route('**/api/sync/backup', (route) => route.abort('failed'));
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await aliceObj.page.getByRole('button', { name: /إضافة جهة اتصال/ }).first().click();
            const addCModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await addCModal.locator('input[type="text"]').first().fill(`${uid}_UnloadPeer`);
            await addCModal.locator('button[type="submit"]').click();
            await addCModal.waitFor({ state: 'hidden', timeout: 8000 });
            await aliceObj.page.waitForTimeout(300);
            const hasUnloadBackup = await aliceObj.page.evaluate(() => {
              window.dispatchEvent(new Event('beforeunload'));
              return Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1'));
            });
            assert(hasUnloadBackup, 'U18: PENDING_UNLOAD_BACKUP stored on failed backup / unload');
            await aliceObj.page.unroute('**/api/sync/backup');
            aliceObj.controller.allowExpectedNetworkErrors = false;
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await unlockPinIfLocked(aliceObj.page, '1357');
            await waitForAuthenticatedShell(aliceObj.page);
            await aliceObj.page.waitForTimeout(1200);
            const postUnloadSrv = await restoreLedger(alice);
            assert((postUnloadSrv.body?.contacts || []).some((c) => c.name === `${uid}_UnloadPeer`), 'U18: PENDING_UNLOAD_BACKUP flushed to server on recovery');
            const baseOnlineWallet = Number(postUnloadSrv.body?.walletCash);
            assert(Math.abs(baseOnlineWallet - 4940) <= 0.1, `U18: expected post-expiry+unload walletCash=4940 (refunded expired $30), got ${baseOnlineWallet}`);

            // Go OFFLINE -> create 7 direct txs (5 expenses + 2 direct debts) -> verify edit & settle guards -> delete 5 (Off3..Off7) while OFFLINE -> verify offline direct outbox -> 3x offline reloads!
            await aliceObj.setOfflineMode(true);
            const offNotes = [`${uid}_Off1`, `${uid}_Off2`, `${uid}_Off3`, `${uid}_Off4`, `${uid}_Off5`, `${uid}_Off6`, `${uid}_Off7`];
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '20', note: offNotes[0], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '21', note: offNotes[1], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '22', note: offNotes[2], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '25', note: offNotes[5], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '26', note: offNotes[6], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffPeerU18', amount: '23', note: offNotes[3], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffPeerU18', amount: '24', note: offNotes[4], isOffline: true });

            // Verify offline-in-ONLINE edit guard blocks modification cleanly
            const guardCard = await ensureFeedCardExpanded(aliceObj.page, offNotes[0]);
            await guardCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const gModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await gModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('30');
            await gModal.locator('button[type="submit"]').click();
            await aliceObj.page.getByText(/يتطلب وضع الأونلاين اتصالاً بالإنترنت/).first().waitFor({ state: 'visible', timeout: 6000 });
            await gModal.locator('button').first().click().catch(() => {});
            await gModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

            // Verify offline-in-ONLINE settle guard blocks unilateral settlement while offline
            const offSettleCard = await ensureFeedCardExpanded(aliceObj.page, offNotes[3]);
            await offSettleCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const osModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await osModal.getByRole('button', { name: 'تأكيد السداد' }).click();
            await aliceObj.page.getByText(/تتطلب اتصالاً بالإنترنت|يتطلب وضع الأونلاين اتصالاً بالإنترنت/).first().waitFor({ state: 'visible', timeout: 6000 });
            await osModal.locator('button').first().click().catch(() => {});
            await osModal.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});

            // Delete 5 txs (Off3..Off7) while OFFLINE (cancelling queued offline direct ops)!
            for (const dn of [offNotes[2], offNotes[3], offNotes[4], offNotes[5], offNotes[6]]) {
              await deleteDirectTxUI(aliceObj.page, dn, false);
            }

            // Verify fairshare_offline_direct_outbox_v1 is populated before 3x offline reloads
            const hasOutbox = await aliceObj.page.evaluate(() => Boolean(localStorage.getItem('fairshare_offline_direct_outbox_v1')));
            assert(hasOutbox, 'U18: fairshare_offline_direct_outbox_v1 populated during offline batch');

            // 3x Real Browser Reloads WHILE STILL OFFLINE (unlock SecurityLockScreen with PIN 1357 each reload)
            const expectedOfflineWallet = baseOnlineWallet - 20 - 21;
            for (let r = 1; r <= 3; r++) {
              await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
              await unlockPinIfLocked(aliceObj.page, '1357');
              await waitForAuthenticatedShell(aliceObj.page);
              await aliceObj.page.waitForTimeout(200);
              const bal = await getDisplayedHeaderBalances(aliceObj.page);
              assert(Math.abs(bal.walletCash - expectedOfflineWallet) <= 0.1, `U18 Offline Reload #${r}: wallet=${bal.walletCash} vs ${expectedOfflineWallet}`);
            }

            // Reconnect -> StepUpBatchSyncModal opens -> enter PIN 1357 -> sync-direct-batch flushes!
            aliceObj.controller.allow403Or409 = true;
            const batchP = aliceObj.page.waitForResponse((r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200, { timeout: 25000 });
            await aliceObj.setOfflineMode(false);
            const stepModal = aliceObj.page.locator('div.fixed.inset-0', { hasText: /تأكيد الأمان لمزامنة المعاملات المباشرة|تأكيد الهوية|رمز PIN|Security Check/ }).last();
            await stepModal.waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
            if ((await stepModal.count()) > 0 && (await stepModal.isVisible().catch(() => false))) {
              for (const d of ['1', '3', '5', '7']) {
                await stepModal.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
              }
            }
            await batchP;
            aliceObj.controller.allow403Or409 = false;
            await aliceObj.page.waitForTimeout(500);

            const postRec = await restoreLedger(alice);
            const keptIds = [offNotes[0], offNotes[1]].map((n) => postRec.body.transactions.find((t) => t.note === n).id);

            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const kn of [offNotes[0], offNotes[1]]) {
                await aliceObj.page.getByText(kn).first().waitFor({ state: 'visible', timeout: 8000 });
              }
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              assert((s.body?.contacts || []).some((c) => c.name === `${uid}_UnloadPeer`), 'U18: UnloadPeer stayed persisted online');
              const modA = s.body.transactions.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const modB = sb.body.transactions.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const extA = s.body.transactions.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              const extB = sb.body.transactions.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              assert(Math.abs(Number(modA?.originalAmount) - 20) <= 0.01 && Math.abs(Number(modB?.originalAmount) - 20) <= 0.01, 'U18: expired mod kept original $20 on both Alice & Bob');
              assert(extA?.dueDate === dueIso && extB?.dueDate === dueIso, 'U18: expired ext kept original dueDate on both Alice & Bob');
            }, 'U18: Offline 7-create/5-delete batch (edit/settle-guard/3x-reloads/UNLOAD_BACKUP/Step-Up/flush) + 7d 4-kind expiry stable across 15s', {
              auth: alice,
              pinCode: '1357',
              requiredTxIds: keptIds,
              absentTxIds: [...expiredNewIds, settleClaimId],
              absentNotes: [offNotes[2], offNotes[3], offNotes[4], offNotes[5], offNotes[6], ...expiredNewNotes, `${uid}_SettleClaim`],
              expectedWalletCash: expectedOfflineWallet,
              expectedOwedToMe: 60,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 60 },
                { match: `${uid}_UnloadPeer`, tab: 'LOCAL', expectedNet: 0 },
                { match: 'OffPeerU18', tab: 'LOCAL', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: expDebtIds,
                  absentTxIds: [...expiredNewIds, settleClaimId],
                  absentNotes: [...expiredNewNotes, `${uid}_SettleClaim`],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5060,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 60,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -60 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },
    ];

    const filterIds = FILTER_ARG ? FILTER_ARG.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
    const units = filterIds.length > 0
      ? allUnits.filter((u) => filterIds.some((f) => u.id.toLowerCase() === f || (!/^u\d+$/.test(f) && u.name.toLowerCase().includes(f))))
      : allUnits;

    assert(units.length > 0, `No units matched filter="${FILTER_ARG}"`);

    const started = Date.now();
    await runWithConcurrency(units, CONCURRENCY);

    assert(
      collectedErrors.length === 0,
      `Zero console.error/pageerror expected, got ${collectedErrors.length}:\n${collectedErrors.join('\n')}`
    );

    const totalSec = ((Date.now() - started) / 1000).toFixed(1);
    console.log('==================================================================');
    console.log(boldGreenText(`🎉 ALL ${units.length} DEEP BATCH-5+ UNITS (6x RELOADS + ZERO-FLICKER + POST-POLL OVER ${RELOAD_WINDOW_MS / 1000}s EACH) PASSED IN ${totalSec}s!`));
    console.log('==================================================================');
  } finally {
    await browser.close();
    await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});
    if (spawnedChild) {
      try { process.kill(-spawnedChild.pid, 'SIGKILL'); } catch { try { spawnedChild.kill('SIGKILL'); } catch {} }
    }
  }
}

main().catch((err) => {
  console.error(boldRedText('❌ Batch-5+ 15s Stability E2E Failed:'), err);
  if (collectedErrors.length > 0) {
    console.error('Captured console/page errors:\n' + collectedErrors.join('\n'));
  }
  process.exit(1);
});
