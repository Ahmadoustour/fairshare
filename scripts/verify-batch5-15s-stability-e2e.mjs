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

function toAmountRegex(val) {
  const raw = String(val || '').trim();
  const eastern = raw
    .replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)])
    .replace(/\./g, '٫');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return eastern === raw ? new RegExp(esc(raw)) : new RegExp(`${esc(raw)}|${esc(eastern)}`);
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
    noBypassCooldownOnCreateOnline: Boolean(opts.noBypassCooldownOnCreateOnline),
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
        ...(!(controller.noBypassCooldownOnCreateOnline && urlStr.includes('/api/transactions/create-online'))
          ? { 'x-bypass-cooldown': 'true' }
          : {}),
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

async function reloadAndWaitRestore(page, opts = {}) {
  let navCommitted = false;
  const postReloadReqs = new Set();
  const onFrameNav = (frame) => {
    if (frame === page.mainFrame()) navCommitted = true;
  };
  const onReq = (req) => {
    if (navCommitted && req.url().includes('/api/sync/restore')) {
      postReloadReqs.add(req);
    }
  };
  page.on('framenavigated', onFrameNav);
  page.on('request', onReq);
  const restorePromise = page
    .waitForResponse(
      (r) => postReloadReqs.has(r.request()) && r.status() === 200,
      { timeout: opts.timeout || 20000 }
    )
    .catch(() => null);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedShell(page);
    await restorePromise;
    await page.waitForTimeout(150);
  } finally {
    page.off('framenavigated', onFrameNav);
    page.off('request', onReq);
  }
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
  const [resp] = await Promise.all([
    respPromise,
    Promise.resolve().then(() => triggerFn()),
  ]);
  return resp;
}

async function injectOnceHtmlTransientError(page, controller, urlPart, opts = {}) {
  const status = opts.status || 502;
  const matchFn = opts.matchFn || null;
  let hits = 0;
  let active = true;
  if (controller) controller.allowExpectedNetworkErrors = true;
  const handler = async (route) => {
    const req = route.request();
    const urlStr = req.url();
    const urlMatches = Array.isArray(urlPart) ? urlPart.some((p) => urlStr.includes(p)) : urlStr.includes(urlPart);
    if (active && hits === 0 && urlMatches && (!matchFn || matchFn(req))) {
      hits += 1;
      await route.fulfill({
        status,
        contentType: 'text/html; charset=utf-8',
        body: `<html><body><h1>${status} Bad Gateway</h1><p>Upstream timeout</p></body></html>`,
      });
      return;
    }
    await route.fallback().catch(() => {});
  };
  await page.route('**/*', handler);
  return {
    get hits() {
      return hits;
    },
    cleanup: async () => {
      active = false;
      await page.unroute('**/*', handler).catch(() => {});
      if (controller) controller.allowExpectedNetworkErrors = false;
    },
  };
}

async function injectMultiShotHtmlTransientError(page, controller, urlPart, opts = {}) {
  const status = opts.status || 503;
  const maxHits = opts.maxHits || 2;
  const matchFn = opts.matchFn || null;
  let hits = 0;
  let active = true;
  if (controller) controller.allowExpectedNetworkErrors = true;
  const handler = async (route) => {
    const req = route.request();
    const urlStr = req.url();
    const urlMatches = Array.isArray(urlPart) ? urlPart.some((p) => urlStr.includes(p)) : urlStr.includes(urlPart);
    if (active && hits < maxHits && urlMatches && (!matchFn || matchFn(req))) {
      hits += 1;
      await route.fulfill({
        status,
        contentType: 'text/html; charset=utf-8',
        body: `<html><body><h1>${status} Service Unavailable</h1></body></html>`,
      });
      return;
    }
    await route.fallback().catch(() => {});
  };
  await page.route('**/*', handler);
  return {
    get hits() {
      return hits;
    },
    cleanup: async () => {
      active = false;
      await page.unroute('**/*', handler).catch(() => {});
      if (controller) controller.allowExpectedNetworkErrors = false;
    },
  };
}

async function assertPoliteToast(page, tag, opts = {}) {
  const expectedPattern =
    opts instanceof RegExp
      ? opts
      : opts.expectedPattern || /مشغول|غير مستقر|تعذر|حاول|متزامنة|استعادة|التراجع|busy|unavailable|try again/i;
  if (opts?.injector && opts?.expectedHits) {
    const deadline = Date.now() + 8000;
    while (opts.injector.hits < opts.expectedHits && Date.now() < deadline) {
      await page.waitForTimeout(50);
    }
  }
  await page.waitForFunction(
    (reSrc) => {
      const sp = document.querySelector('div.fixed.top-4.z-50 span');
      const txt = (sp?.textContent || '').trim();
      if (!txt || txt.startsWith('✓')) return false;
      return new RegExp(reSrc, 'i').test(txt);
    },
    expectedPattern.source,
    { timeout: 8000 }
  );
  const msg = ((await page.locator('div.fixed.top-4.z-50 span').first().textContent()) || '').trim();
  assert(msg.length > 0, `${tag}: expected visible polite toast message`);
  assert(expectedPattern.test(msg), `${tag}: toast text "${msg}" did not look polite/expected`);
  const lower = msg.toLowerCase();
  for (const bad of ['<!doctype', '<html', 'bad gateway', 'service unavailable', 'distributed lock', 'syntaxerror', 'unexpected token', 'econn', 'vercel', '502', '503', '504']) {
    assert(!lower.includes(bad), `${tag}: raw/technical error "${bad}" leaked in toast: "${msg}"`);
  }
  return msg;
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

async function confirmCancelTransactionModal(page, opts = {}) {
  const isEn = opts.lang === 'en';
  const modal = page.locator('div[role="dialog"]').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });
  const expectedTitle = isEn ? 'Cancel Transaction' : 'إلغاء المعاملة';
  const expectedCheckboxLabel = isEn
    ? 'Are you sure you want to cancel and withdraw this request permanently?'
    : 'هل أنت متأكد من إلغاء وسحب هذا الطلب نهائياً؟';
  const expectedSpinText = isEn ? 'Checking & cancelling...' : 'جاري التحقق والإلغاء...';
  const expectedCloseLabel = isEn ? 'Close' : 'إغلاق';

  await modal.locator('h3', { hasText: expectedTitle }).first().waitFor({ state: 'visible', timeout: 5000 });
  assert((await modal.locator('.animate-spin').count()) === 0, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): must not spin on open`);
  if (opts.forbiddenSummaryText) {
    const summaryTxt = (await modal.textContent()) || '';
    assert(
      !summaryTxt.includes(opts.forbiddenSummaryText),
      `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): summary must only show counterparty and amount without note/date leakage (found "${opts.forbiddenSummaryText}")`
    );
  }
  const confirmBtn = modal.getByRole('button', { name: expectedTitle }).first();
  const closeBtn = modal.getByRole('button', { name: expectedCloseLabel, exact: true }).last();
  await confirmBtn.waitFor({ state: 'visible', timeout: 5000 });
  await closeBtn.waitFor({ state: 'visible', timeout: 5000 });
  assert(await confirmBtn.isDisabled(), `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): confirm button must be disabled pre-checkbox`);
  assert((await closeBtn.locator('.animate-spin').count()) === 0, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): Close button must not spin on open`);
  assert(((await closeBtn.textContent()) || '').trim() === expectedCloseLabel, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): unexpected Close label`);
  await modal.locator('label', { hasText: expectedCheckboxLabel }).first().waitFor({ state: 'visible', timeout: 5000 });

  if (opts.closeOnly) {
    await closeBtn.click();
    await modal.waitFor({ state: 'hidden', timeout: 5000 });
    return null;
  }

  const cb = modal.locator('input[type="checkbox"]').first();
  if (!(await cb.isChecked())) {
    await cb.check();
  }
  assert(await confirmBtn.isEnabled(), `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): confirm button must enable after checkbox`);
  assert((await modal.locator('.animate-spin').count()) === 0, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): no spinner before confirm click`);

  let resp;
  if (opts.verifyInFlightUi) {
    let held = false;
    let releaseHold;
    const holdPromise = new Promise((res) => { releaseHold = res; });
    const holdHandler = async (route) => {
      if (!held && route.request().url().includes('/api/transactions/respond-online')) {
        held = true;
        await holdPromise;
      }
      await route.fallback().catch(() => {});
    };
    await page.route('**/api/transactions/respond-online*', holdHandler);
    try {
      const apiPromise = triggerAndWaitApi(
        page,
        '/api/transactions/respond-online',
        () => confirmBtn.click(),
        { anyStatus: opts.anyStatus, statuses: opts.statuses, timeout: opts.timeout }
      );
      const spinningBtn = modal.locator('button', { hasText: expectedSpinText }).first();
      await spinningBtn.waitFor({ state: 'visible', timeout: 5000 });
      assert((await spinningBtn.locator('.animate-spin').count()) === 1, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): confirm button must spin while cancelling`);
      assert((await closeBtn.locator('.animate-spin').count()) === 0, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): Close button must stay static without spinner`);
      assert(((await closeBtn.textContent()) || '').trim() === expectedCloseLabel, `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): Close text must stay static while cancelling`);
      assert(await closeBtn.isDisabled(), `CancelTransactionModal (${isEn ? 'EN' : 'AR'}): Close button should be disabled during submit`);
      releaseHold();
      resp = await apiPromise;
    } finally {
      if (releaseHold) releaseHold();
      await page.unroute('**/api/transactions/respond-online*', holdHandler).catch(() => {});
    }
  } else {
    resp = await triggerAndWaitApi(
      page,
      '/api/transactions/respond-online',
      () => confirmBtn.click(),
      { anyStatus: opts.anyStatus, statuses: opts.statuses, timeout: opts.timeout }
    );
  }

  if (!opts.anyStatus) {
    await modal.waitFor({ state: 'hidden', timeout: 8000 });
  }
  return resp;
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
  const card = page.locator('div[id^="tx-"].rounded-2xl', { hasText: noteText }).first();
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

async function deleteDirectTxUI(page, noteText, isOnline = true, opts = {}) {
  const card = await ensureFeedCardExpanded(page, noteText);
  await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().click();
  const confirmBtn = page.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
  if (isOnline) {
    await triggerAndWaitApi(page, '/api/transactions/delete-direct', () => confirmBtn.click(), opts);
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
    const txDetails = txs.map((t) => ({
      id: String(t.id || ''),
      originalTxId: String(t.originalTxId || ''),
      note: String(t.note || ''),
      status: String(t.status || ''),
      settled: Boolean(t.settled),
      originalAmount: Number(t.originalAmount ?? 0),
      remainingAmount: Number(t.remainingAmount ?? Math.abs(t.originalAmount ?? t.signedAmount ?? 0)),
      dueDate: String(t.dueDate || ''),
      amountModificationHistory: Array.isArray(t.amountModificationHistory) ? t.amountModificationHistory : [],
      extensionHistory: Array.isArray(t.extensionHistory) ? t.extensionHistory : [],
      pendingAmountModification: t.pendingAmountModification || null,
      pendingExtension: t.pendingExtension || null,
      pendingSettlement: t.pendingSettlement || null,
      repaymentHistory: Array.isArray(t.repaymentHistory) ? t.repaymentHistory : [],
      subType: String(t.subType || ''),
    }));
    return {
      cash: Math.round((Number(cash) || 0) * 100) / 100,
      txIds: txs.map((t) => String(t.id)),
      txOrigIds: txs.map((t) => String(t.originalTxId || '')).filter(Boolean),
      contactIds: contacts.map((c) => String(c.id)),
      txDetails,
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
    const checkPeopleThisRound = true;
    const targetMs = checkpointsMs[idx];
    const remaining = targetMs - (Date.now() - startedAt);
    if (remaining > 0) await page.waitForTimeout(remaining);

    let roundCleanup = null;
    if (typeof opts.onBeforeRound === 'function') {
      roundCleanup = await opts.onBeforeRound(round);
    }

    let navCommitted = false;
    const postReloadRestoreReqs = new Set();
    const onFrameNav = (frame) => {
      if (frame === page.mainFrame()) navCommitted = true;
    };
    const onReqTrack = (req) => {
      if (navCommitted && req.url().includes('/api/sync/restore')) {
        postReloadRestoreReqs.add(req);
      }
    };
    if (opts.auth) {
      page.on('framenavigated', onFrameNav);
      page.on('request', onReqTrack);
    }
    const restoreWait = opts.auth
      ? page.waitForResponse((r) => postReloadRestoreReqs.has(r.request()) && r.status() === 200, { timeout: 25000 }).catch(() => null)
      : Promise.resolve(null);
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.evaluate(() => {
        if (window.__fsFlickerLog) {
          window.__fsFlickerLog.activeMonitor = true;
        }
      }).catch(() => {});
      await restoreWait;
    } finally {
      if (opts.auth) {
        page.off('framenavigated', onFrameNav);
        page.off('request', onReqTrack);
      }
      if (roundCleanup && typeof roundCleanup.cleanup === 'function') {
        await roundCleanup.cleanup();
      }
    }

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
        if (cp.requiredNotes?.length) {
          await cp.page.waitForFunction(
            (notes) => notes.every((n) => (document.body?.textContent || '').includes(n)),
            cp.requiredNotes,
            { timeout: 5000 }
          ).catch(() => {});
        }
        const cpBodyTxt = await cp.page.evaluate(() => document.body?.textContent || '');
        for (const n of cp.absentNotes || []) {
          assert(!cpBodyTxt.includes(n), `${label} [peer:${cp.auth.user.username} round ${round}]: deleted/expired note ${n} still visible or flickered back`);
        }
        for (const n of cp.requiredNotes || []) {
          assert(cpBodyTxt.includes(n), `${label} [peer:${cp.auth.user.username} round ${round}]: required note ${n} disappeared`);
        }
      }
      if (cp.page && cp.auth && !cp.skipVaultCheck) {
        const cpVault = await captureVaultSnapshot(cp.page, cp.auth.user.id);
        if (!cp.skipVaultCashCheck) {
          assert(
            Math.abs(cpVault.cash - prevSnap.walletCash) <= 0.1,
            `${label} [peer:${cp.auth.user.username} round ${round}]: Vault cash=${cpVault.cash} vs baseline=${prevSnap.walletCash}`
          );
        }
        const cpVTxSet = new Set([...cpVault.txIds, ...cpVault.txOrigIds]);
        const cpVCidSet = new Set(cpVault.contactIds);
        for (const reqId of cp.requiredTxIds || []) {
          assert(cpVTxSet.has(String(reqId)), `${label} [peer:${cp.auth.user.username} round ${round}]: Vault missing required tx ${reqId}`);
        }
        for (const absId of cp.absentTxIds || []) {
          assert(!cpVTxSet.has(String(absId)), `${label} [peer:${cp.auth.user.username} round ${round}]: Vault resurrected deleted tx ${absId}`);
        }
        for (const absCid of cp.absentContactIds || []) {
          assert(!cpVCidSet.has(String(absCid)), `${label} [peer:${cp.auth.user.username} round ${round}]: Vault resurrected deleted contact ${absCid}`);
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
        if (lp.requiredNotes?.length) {
          await lp.page.waitForFunction(
            (notes) => notes.every((n) => (document.body?.textContent || '').includes(n)),
            lp.requiredNotes,
            { timeout: 5000 }
          ).catch(() => {});
        }
        const bodyTxt = await lp.page.evaluate(() => document.body?.textContent || '');
        for (const n of lp.absentNotes || []) {
          assert(!bodyTxt.includes(n), `${label} [live-no-reload round ${round}]: deleted note ${n} still visible or flickered back`);
        }
        for (const n of lp.requiredNotes || []) {
          assert(bodyTxt.includes(n), `${label} [live-no-reload round ${round}]: required note ${n} disappeared`);
        }
      }
      if (lp.auth && !lp.skipVaultCheck) {
        const lpVault = await captureVaultSnapshot(lp.page, lp.auth.user.id);
        if (!lp.skipVaultCashCheck && lp.expectedWalletCash !== undefined) {
          assert(
            Math.abs(lpVault.cash - lp.expectedWalletCash) <= (lp.cashTolerance ?? 0.25),
            `${label} [live-no-reload round ${round}]: Vault cash=${lpVault.cash} vs expected=${lp.expectedWalletCash}`
          );
        }
        const lpVTxSet = new Set([...lpVault.txIds, ...lpVault.txOrigIds]);
        const lpVCidSet = new Set(lpVault.contactIds);
        for (const reqId of lp.requiredTxIds || []) {
          assert(lpVTxSet.has(String(reqId)), `${label} [live-no-reload round ${round}]: Vault missing required tx ${reqId}`);
        }
        for (const absId of lp.absentTxIds || []) {
          assert(!lpVTxSet.has(String(absId)), `${label} [live-no-reload round ${round}]: Vault resurrected deleted tx ${absId}`);
        }
        for (const absCid of lp.absentContactIds || []) {
          assert(!lpVCidSet.has(String(absCid)), `${label} [live-no-reload round ${round}]: Vault resurrected deleted contact ${absCid}`);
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
  const remaining = [...units];
  const total = units.length;
  let completed = 0;
  let fxBusy = false;
  const failures = [];
  const workers = Array.from({ length: Math.min(limit, units.length) }, async () => {
    while (remaining.length > 0) {
      const idx = remaining.findIndex((u) => !u.mutatesGlobalFx || !fxBusy);
      if (idx === -1) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      const [unit] = remaining.splice(idx, 1);
      if (unit.mutatesGlobalFx) fxBusy = true;
      const num = ++completed;
      console.log(boldGreenText(`\n▶ [START ${num}/${total}] ${unit.name}`));
      try {
        await unit.run();
        pass(`UNIT COMPLETE: ${unit.name}`);
      } catch (err) {
        console.error(boldRedText(`❌ [UNIT FAILED] ${unit.name}: ${err?.stack || err?.message || err}`));
        failures.push({ name: unit.name, err });
      } finally {
        if (unit.mutatesGlobalFx) fxBusy = false;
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
            // Expected cash: 5000 + 120 (IncU) - 50 (ExpU) - 100 (LendU) - 40 (LendD) + 70 (BorU) + 60 (BorD) = 5060 (dated IncD/ExpD wait until settled)
            // Now also settle DirExpD (-30) and collect DirIncD (+80) via UI -> cash moves 5060 - 30 + 80 = 5110, owedToMe 220 -> 140, youOwe 160 -> 130!
            for (const setNote of [`${uid}_DirExpD`, `${uid}_DirIncD`]) {
              const sCard = await ensureFeedCardExpanded(aliceObj.page, setNote);
              await sCard.getByRole('button', { name: 'تأكيد السداد' }).click();
              const sModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () =>
                sModal.getByRole('button', { name: 'تأكيد السداد' }).click()
              );
              await sModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              await aliceObj.page.waitForTimeout(80);
            }

            const srv = await restoreLedger(alice);
            const ids = specs.map((sp) => {
              const t = (srv.body?.transactions || []).find((x) => x.note === sp.note);
              assert(Boolean(t?.id), `U2: created ${sp.note}`);
              return t.id;
            });
            assert(srv.body?.transactions?.find((x) => x.note === `${uid}_DirExpD`)?.settled === true, 'U2: DirExpD settled');
            assert(srv.body?.transactions?.find((x) => x.note === `${uid}_DirIncD`)?.settled === true, 'U2: DirIncD collected');

            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await aliceObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U2: 8 direct types + dated expense/income settlement persisted with exact cash/debts across 15s', {
              auth: alice,
              requiredTxIds: ids,
              expectedWalletCash: 5110,
              expectedOwedToMe: 140,
              expectedYouOwe: 130,
              expectedPeerBalances: [
                { match: 'LocalU2_A', tab: 'LOCAL', expectedNet: 140 },
                { match: 'LocalU2_B', tab: 'LOCAL', expectedNet: -130 },
                { match: 'عوائد نقدية', tab: 'LOCAL', expectedNet: 0 },
                { match: 'مصاريف نقدية', tab: 'LOCAL', expectedNet: 0 },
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
            for (let i = 0; i < specs.length; i++) {
              const sp = specs[i];
              const banner = bobObj.page.locator('main div.rounded-2xl', { hasText: sp.note }).first();
              await banner.waitFor({ state: 'visible', timeout: 10000 });
              const injU3Resp = i === 0 ? await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/respond-online', { status: 502 }) : null;
              try {
                await banner.getByRole('button', { name: 'قبول', exact: true }).click();
                await confirmVerificationModal(bobObj.page, 'CONFIRM');
              } finally {
                if (injU3Resp) {
                  assert(injU3Resp.hits === 1, `U3: expected 1 injected 502 HTML hit on respond-online CONFIRM, got ${injU3Resp.hits}`);
                  await injU3Resp.cleanup();
                }
              }
              await bobObj.page.waitForTimeout(100);
            }

            const srvB = await restoreLedger(bob);
            const confirmedIds = specs.map((sp) => {
              const t = (srvB.body?.transactions || []).find((x) => String(x.note || '').includes(sp.note));
              assert(Boolean(t?.id) && t.status === 'CONFIRMED', `U3: ${sp.note} confirmed on Bob`);
              return t.originalTxId || t.id;
            });
            // Idempotency / duplicate CONFIRM replay protection on confirmed App1
            bobObj.controller.allowExpectedNetworkErrors = true;
            const dupConfirmRes = await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username,
              senderUsername: alice.user.username,
              actionType: 'CONFIRM',
              transactionId: confirmedIds[0],
            }, { token: bob.token });
            bobObj.controller.allowExpectedNetworkErrors = false;
            assert([200, 400, 409].includes(dupConfirmRes.status), `U3: duplicate CONFIRM handled safely (${dupConfirmRes.status})`);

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

            // Lock/transient 2-shot 503 HTML failure + surgical rollback check on a fresh pending tx without touching App1..App5
            const lockRollNote = `${uid}_LockRoll`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, amount: '15', note: lockRollNote, friendUsername: bob.user.username });
            const lockRollSrvA = await restoreLedger(alice);
            const lockRollTx = (lockRollSrvA.body?.transactions || []).find((t) => t.note === lockRollNote);
            assert(Boolean(lockRollTx?.id), `U3: created ${lockRollNote}`);
            const lockRollId = lockRollTx.originalTxId || lockRollTx.id;
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const lockBanner = bobObj.page.locator('main div.rounded-2xl', { hasText: lockRollNote }).first();
            await lockBanner.waitFor({ state: 'visible', timeout: 10000 });
            const injU3TwoShot = await injectMultiShotHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/respond-online', { status: 503, maxHits: 2 });
            try {
              await lockBanner.getByRole('button', { name: 'قبول', exact: true }).click();
              const modalU3 = bobObj.page.locator('div.fixed.inset-0').last();
              await modalU3.waitFor({ state: 'visible', timeout: 8000 });
              const cbU3 = modalU3.locator('input[type="checkbox"]').first();
              if ((await cbU3.count()) > 0 && !(await cbU3.isChecked())) await cbU3.check();
              await triggerAndWaitApi(bobObj.page, '/api/transactions/respond-online', () => modalU3.getByRole('button', { name: 'الموافقة على الطلب' }).click(), { anyStatus: true });
              await assertPoliteToast(bobObj.page, 'U3 respond-online 2-shot 503 rollback', { injector: injU3TwoShot, expectedHits: 2 });
            } finally {
              assert(injU3TwoShot.hits === 2, `U3: expected 2 injected 503 HTML hits on respond-online surgical rollback, got ${injU3TwoShot.hits}`);
              await injU3TwoShot.cleanup();
            }
            await bobObj.page.waitForTimeout(350);
            const afterRollB = await restoreLedger(bob);
            assert(Math.abs(Number(afterRollB.body?.walletCash) - 5090) <= 0.02, `U3: Bob cash after 503 surgical rollback stayed 5090, got ${afterRollB.body?.walletCash}`);
            const lockRollAfterB = (afterRollB.body?.transactions || []).find((t) => t.id === lockRollId || t.originalTxId === lockRollId);
            assert(lockRollAfterB?.status === 'PENDING_APPROVAL', `U3: ${lockRollNote} rolled back to PENDING_APPROVAL after 2-shot 503`);
            const bobVaultRoll = await captureVaultSnapshot(bobObj.page, bob.user.id);
            const bobVaultRollTx = bobVaultRoll.txDetails.find((t) => t.id === lockRollId || t.originalTxId === lockRollId || t.note === lockRollNote);
            assert(bobVaultRollTx?.status === 'PENDING_APPROVAL', `U3: Bob Vault rolled back ${lockRollNote} to PENDING_APPROVAL (got ${bobVaultRollTx?.status})`);

            // Alice cancels LockRoll and both parties delete it cleanly so absent check across 6 rounds verifies clean deletion + App1..App5 stability
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const cancBannerA = aliceObj.page.locator('main div.rounded-2xl', { hasText: lockRollNote }).first();
            await cancBannerA.waitFor({ state: 'visible', timeout: 10000 });
            await cancBannerA.getByRole('button', { name: 'إلغاء الطلب' }).click();
            await confirmCancelTransactionModal(aliceObj.page, { verifyInFlightUi: true });
            await bobObj.page.waitForFunction((n) => !(document.body?.textContent || '').includes(n) || !Array.from(document.querySelectorAll('main div.rounded-2xl')).some((el) => (el.textContent || '').includes(n) && (el.textContent || '').includes('قبول')), lockRollNote, { timeout: 10000 }).catch(() => {});
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await deleteDirectTxUI(aliceObj.page, lockRollNote, true);
            await deleteDirectTxUI(bobObj.page, lockRollNote, true);
            await aliceObj.page.waitForFunction((n) => !(document.body?.textContent || '').includes(n), lockRollNote, { timeout: 10000 });

            let u3RestoreInj = null;
            // Alice cash: 5000 - 50 (App1) - 60 (App2) + 30 (App3) - 20 (App4) + 10 (App5) = 4910
            // Bob cash:   5000 + 50 (App1) + 60 (App2) - 30 (App3) + 20 (App4) - 10 (App5) = 5090
            await verifyDeepBatch15s(bobObj.page, async (round) => {
              if ((round === 1 || round === 4) && u3RestoreInj) {
                assert(u3RestoreInj.hits === 1, `U3 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u3RestoreInj.hits}`);
                u3RestoreInj = null;
              }
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await bobObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
              const bobBodyTxt = await bobObj.page.evaluate(() => document.body?.textContent || '');
              assert(!bobBodyTxt.includes(lockRollNote), `U3 [round ${round}]: deleted cancelled tx ${lockRollNote} appeared in Bob DOM`);
              const [sA, sB, vB, vA] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
              ]);
              assert(!vB.txIds.includes(lockRollId) && !vB.txOrigIds.includes(lockRollId), `U3 [round ${round}]: Bob Vault contains deleted ${lockRollNote}`);
              assert(!vA.txIds.includes(lockRollId) && !vA.txOrigIds.includes(lockRollId), `U3 [round ${round}]: Alice live Vault contains deleted ${lockRollNote}`);
              for (let i = 0; i < confirmedIds.length; i++) {
                const cid = confirmedIds[i];
                const matchesA = (sA.body?.transactions || []).filter((t) => (t.id === cid || t.originalTxId === cid) && t.subType !== 'SETTLEMENT');
                const matchesB = (sB.body?.transactions || []).filter((t) => (t.id === cid || t.originalTxId === cid) && t.subType !== 'SETTLEMENT');
                assert(matchesA.length === 1 && matchesB.length === 1, `U3 [round ${round}]: duplicate tx copies detected for ${specs[i].note} (A=${matchesA.length}, B=${matchesB.length})`);
                assert(matchesA[0].status === 'CONFIRMED' && matchesB[0].status === 'CONFIRMED', `U3 [round ${round}]: ${specs[i].note} status parity broken`);
                const expSettled = i >= 3;
                assert(Boolean(matchesA[0].settled) === expSettled && Boolean(matchesB[0].settled) === expSettled, `U3 [round ${round}]: ${specs[i].note} settled parity mismatch (A=${matchesA[0].settled}, B=${matchesB[0].settled}, exp=${expSettled})`);
                const remA = Number(matchesA[0].remainingAmount ?? matchesA[0].originalAmount);
                const remB = Number(matchesB[0].remainingAmount ?? matchesB[0].originalAmount);
                assert(Math.abs(remA - remB) <= 0.01, `U3 [round ${round}]: ${specs[i].note} remaining mismatch A=${remA} B=${remB}`);
                const vTxA = vA.txDetails.find((t) => (t.id === cid || t.originalTxId === cid) && t.subType !== 'SETTLEMENT');
                const vTxB = vB.txDetails.find((t) => (t.id === cid || t.originalTxId === cid) && t.subType !== 'SETTLEMENT');
                assert(vTxA?.status === 'CONFIRMED' && vTxB?.status === 'CONFIRMED', `U3 [round ${round}]: Vault status mismatch for ${specs[i].note}`);
              }
            }, 'U3: 5 confirmed requests stable + surgical 503 lock protection across 15s', {
              onBeforeRound: async (round) => {
                if (round === 1) {
                  u3RestoreInj = await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/sync/restore', { status: 503 });
                  return u3RestoreInj;
                }
                if (round === 4) {
                  u3RestoreInj = await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/sync/restore', { status: 502 });
                  return u3RestoreInj;
                }
                return null;
              },
              auth: bob,
              requiredTxIds: confirmedIds,
              absentTxIds: [lockRollId],
              absentNotes: [lockRollNote],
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
                  absentTxIds: [lockRollId],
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
                  auth: alice,
                  requiredTxIds: confirmedIds,
                  absentTxIds: [lockRollId],
                  absentNotes: [lockRollNote],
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
          const aliceTab2Obj = await openAuthenticatedPage(browser, alice, `${uid}-a2`, { injectTestHeaders: false });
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
            // 2-shot 503 HTML surgical rollback on Rej1 REJECT -> polite toast + Vault & Server keep PENDING_APPROVAL -> then proceed cleanly
            {
              const cardFail = bobObj.page.locator('main div.rounded-2xl', { hasText: notes[0] }).first();
              await cardFail.waitFor({ state: 'visible', timeout: 8000 });
              const injU4RejFail = await injectMultiShotHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/respond-online', { status: 503, maxHits: 2 });
              try {
                await cardFail.getByRole('button', { name: 'رفض', exact: true }).click();
                const rejModal = bobObj.page.locator('div.fixed.inset-0').last();
                await rejModal.waitFor({ state: 'visible', timeout: 8000 });
                const cbRej = rejModal.locator('input[type="checkbox"]').first();
                if ((await cbRej.count()) > 0 && !(await cbRej.isChecked())) await cbRej.check();
                await triggerAndWaitApi(bobObj.page, '/api/transactions/respond-online', () => rejModal.getByRole('button', { name: /رفض الطلب|تأكيد الرفض/ }).first().click(), { anyStatus: true });
                await assertPoliteToast(bobObj.page, 'U4 respond-online REJECT 2-shot 503 rollback', { injector: injU4RejFail, expectedHits: 2 });
              } finally {
                assert(injU4RejFail.hits === 2, `U4: expected 2 injected 503 HTML hits on respond-online REJECT rollback, got ${injU4RejFail.hits}`);
                await injU4RejFail.cleanup();
              }
              const openRejModal = bobObj.page.locator('div.fixed.inset-0').last();
              if (await openRejModal.isVisible().catch(() => false)) {
                await openRejModal.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
                await openRejModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
              }
              await bobObj.page.waitForTimeout(300);
              const srvRejRoll = await restoreLedger(bob);
              const txRejRoll = (srvRejRoll.body?.transactions || []).find((t) => String(t.note || '').includes(notes[0]));
              assert(txRejRoll?.status === 'PENDING_APPROVAL', `U4: Rej1 stayed PENDING_APPROVAL on Server after 2-shot 503 REJECT rollback (got ${txRejRoll?.status})`);
              const vBobRejRoll = await captureVaultSnapshot(bobObj.page, bob.user.id);
              const vRejRollTx = vBobRejRoll.txDetails.find((t) => String(t.note || '').includes(notes[0]));
              assert(vRejRollTx?.status === 'PENDING_APPROVAL', `U4: Bob Vault rolled back Rej1 to PENDING_APPROVAL (got ${vRejRollTx?.status})`);
            }
            for (let i = 0; i < notes.length; i++) {
              const n = notes[i];
              const card = bobObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              const injU4 = i === 0 ? await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/respond-online', { status: 503 }) : null;
              try {
                await card.getByRole('button', { name: 'رفض', exact: true }).click();
                await confirmVerificationModal(bobObj.page, 'REJECT');
              } finally {
                if (injU4) {
                  assert(injU4.hits === 1, `U4: expected 1 injected 503 HTML hit on respond-online REJECT, got ${injU4.hits}`);
                  await injU4.cleanup();
                }
              }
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

            // Delete all 5 rejected copies on BOTH Alice & Bob manually via UI, proving 2-shot 503 surgical delete rollback + 1-shot 502 retry on Rej1!
            const srvPreDel = await restoreLedger(alice);
            const rejIds = notes.map((n) => {
              const t = (srvPreDel.body?.transactions || []).find((x) => x.note === n);
              assert(Boolean(t?.id) && t.status === 'REJECTED', `U4: ${n} is REJECTED`);
              return t.id;
            });

            const injU4DelFail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/delete-direct', { status: 503, maxHits: 2 });
            try {
              await deleteDirectTxUI(aliceObj.page, notes[0], true, { anyStatus: true });
              await assertPoliteToast(aliceObj.page, 'U4 delete-direct 2-shot 503 rollback', { injector: injU4DelFail, expectedHits: 2 });
            } finally {
              assert(injU4DelFail.hits === 2, `U4: expected 2 injected 503 HTML hits on delete-direct surgical rollback, got ${injU4DelFail.hits}`);
              await injU4DelFail.cleanup();
            }
            const openU4DelModal = aliceObj.page.locator('div.fixed.inset-0 [role="dialog"]').last();
            if (await openU4DelModal.isVisible().catch(() => false)) {
              await openU4DelModal.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
              await openU4DelModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            }
            await aliceObj.page.waitForTimeout(350);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            await aliceObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 });
            const vaultAfterDelRoll = await captureVaultSnapshot(aliceObj.page, alice.user.id);
            assert(vaultAfterDelRoll.txIds.includes(rejIds[0]) || vaultAfterDelRoll.txOrigIds.includes(rejIds[0]), 'U4: surgical delete rollback restored Rej1 in Encrypted Vault');

            for (let i = 0; i < notes.length; i++) {
              const n = notes[i];
              const injU4DelRetry = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/delete-direct', { status: 502 }) : null;
              try {
                await deleteDirectTxUI(aliceObj.page, n, true);
              } finally {
                if (injU4DelRetry) {
                  assert(injU4DelRetry.hits === 1, `U4: expected 1 injected 502 HTML retry hit on delete-direct, got ${injU4DelRetry.hits}`);
                  await injU4DelRetry.cleanup();
                }
              }
            }
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            for (const n of notes) {
              await deleteDirectTxUI(bobObj.page, n, true);
            }
            await aliceTab2Obj.page.waitForFunction(
              (arr) => arr.every((x) => !(document.body?.textContent || '').includes(x)),
              notes,
              { timeout: 15000 }
            ).catch(() => {});

            let u4RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u4RestoreInj) {
                assert(u4RestoreInj.hits === 1, `U4 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u4RestoreInj.hits}`);
                u4RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              const [domA, domB, sA, sB, vA, vB, vA2] = await Promise.all([
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(aliceTab2Obj.page, alice.user.id),
              ]);
              assert(Math.abs(Number(sA.body?.walletCash) - 5000) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - 5000) <= 0.02, `U4 [round ${round}]: walletCash parity failed A=${sA.body?.walletCash} B=${sB.body?.walletCash}`);
              for (const n of notes) {
                assert(!domA.includes(n) && !domB.includes(n), `U4 [round ${round}]: rejected/deleted note ${n} appeared in DOM`);
              }
              const vSetA = new Set([...vA.txIds, ...vA.txOrigIds]);
              const vSetB = new Set([...vB.txIds, ...vB.txOrigIds]);
              const vSetA2 = new Set([...vA2.txIds, ...vA2.txOrigIds]);
              for (const rid of rejIds) {
                assert(!(sA.body?.transactions || []).some((t) => t.id === rid || t.originalTxId === rid), `U4 [round ${round}]: Alice resurrected rejected tx ${rid}`);
                assert(!(sB.body?.transactions || []).some((t) => t.id === rid || t.originalTxId === rid), `U4 [round ${round}]: Bob resurrected rejected tx ${rid}`);
                assert(!vSetA.has(rid) && !vSetB.has(rid) && !vSetA2.has(rid), `U4 [round ${round}]: Vault resurrected rejected tx ${rid}`);
              }
            }, 'U4: 5 rejected & manually UI-deleted txs on both parties never returned across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u4RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u4RestoreInj;
                }
                if (round === 5) {
                  u4RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u4RestoreInj;
                }
                return null;
              },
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
                  absentNotes: notes,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceTab2Obj.page,
                  auth: alice,
                  absentTxIds: rejIds,
                  absentNotes: notes,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await aliceTab2Obj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 5: Batch 8 Sender Cancellations/Withdrawals + Notification Checks + 409 Race -> 15s
      // =======================================================================
      {
        id: 'U5',
        name: 'U5: Cancel 8 pending bilateral requests (all types) + server notifications + 409 conflict notif guard + 503 failure guard -> 15s',
        run: async () => {
          const uid = nextUid('u5');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U5', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U5', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            const specs = [
              { kind: 'DEBT', flow: 'LEND', dated: false, amount: '30', note: `${uid}_Canc1` },
              { kind: 'DEBT', flow: 'LEND', dated: true, amount: '35', note: `${uid}_Canc2` },
              { kind: 'DEBT', flow: 'BORROW', dated: false, amount: '40', note: `${uid}_Canc3` },
              { kind: 'DEBT', flow: 'BORROW', dated: true, amount: '45', note: `${uid}_Canc4` },
              { kind: 'EXPENSE_REQ', dated: false, amount: '15', note: `${uid}_Canc5` },
              { kind: 'EXPENSE_REQ', dated: true, amount: '20', note: `${uid}_Canc6` },
              { kind: 'INCOME_REQ', dated: false, amount: '25', note: `${uid}_Canc7` },
              { kind: 'INCOME_REQ', dated: true, amount: '30', note: `${uid}_Canc8` },
            ];
            for (const sp of specs) {
              await createBilateralViaUI(aliceObj.page, { ...sp, friendUsername: bob.user.username });
            }
            const preSrv = await restoreLedger(alice);
            const cancIds = specs.map((sp) => preSrv.body.transactions.find((t) => t.note === sp.note).id);

            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            // Assert CancelTransactionModal AR/EN labels, no-spin on opening trigger button & modal open, summary party+amount only, disabled pre-checkbox, Close static without network call
            {
              const firstBannerAr = aliceObj.page.locator('main div.rounded-2xl', { hasText: specs[0].note }).first();
              await firstBannerAr.waitFor({ state: 'visible', timeout: 8000 });
              const openBtnAr = firstBannerAr.getByRole('button', { name: 'إلغاء الطلب' });
              assert((await openBtnAr.locator('.animate-spin').count()) === 0, 'U5: Cancel trigger button must never spin before click (AR)');
              await openBtnAr.click();
              assert((await openBtnAr.locator('.animate-spin').count()) === 0, 'U5: Cancel trigger button must not spin after opening modal (AR)');
              await confirmCancelTransactionModal(aliceObj.page, { lang: 'ar', closeOnly: true, forbiddenSummaryText: specs[0].note });

              const langToggleBtn = aliceObj.page.locator('header button[title="Switch Language / تغيير اللغة"]').first();
              await langToggleBtn.click();
              const firstBannerEn = aliceObj.page.locator('main div.rounded-2xl', { hasText: specs[0].note }).first();
              await firstBannerEn.waitFor({ state: 'visible', timeout: 8000 });
              const openBtnEn = firstBannerEn.getByRole('button', { name: 'Cancel Request' });
              assert((await openBtnEn.locator('.animate-spin').count()) === 0, 'U5: Cancel trigger button must never spin before click (EN)');
              await openBtnEn.click();
              await confirmCancelTransactionModal(aliceObj.page, { lang: 'en', closeOnly: true, forbiddenSummaryText: specs[0].note });
              await langToggleBtn.click();
            }

            // Cancel all 8 sequentially via UI (with 1-shot 502 HTML retry on Canc1 and in-flight UI verification on Canc2 EN & Canc3 AR)
            for (let i = 0; i < specs.length; i++) {
              const sp = specs[i];
              const banner = aliceObj.page.locator('main div.rounded-2xl', { hasText: sp.note }).first();
              await banner.waitFor({ state: 'visible', timeout: 8000 });
              if (i === 1) {
                const langToggleBtn = aliceObj.page.locator('header button[title="Switch Language / تغيير اللغة"]').first();
                await langToggleBtn.click();
                await banner.getByRole('button', { name: 'Cancel Request' }).click();
                await confirmCancelTransactionModal(aliceObj.page, { lang: 'en', verifyInFlightUi: true, forbiddenSummaryText: sp.note });
                await langToggleBtn.click();
              } else {
                const injU5a = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/respond-online', { status: 502 }) : null;
                try {
                  await banner.getByRole('button', { name: 'إلغاء الطلب' }).click();
                  await confirmCancelTransactionModal(aliceObj.page, { lang: 'ar', verifyInFlightUi: i === 2, forbiddenSummaryText: sp.note });
                } finally {
                  if (injU5a) {
                    assert(injU5a.hits === 1, `U5: expected 1 injected 502 HTML hit on respond-online CANCEL, got ${injU5a.hits}`);
                    await injU5a.cleanup();
                  }
                }
              }
              await aliceObj.page.waitForTimeout(60);
            }

            // Duplicate CANCEL replay check on Canc1 (no double refund)
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const dupCancelRes = await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username,
              senderUsername: alice.user.username,
              actionType: 'CANCEL',
              transactionId: cancIds[0],
            }, { token: alice.token });
            aliceObj.controller.allowExpectedNetworkErrors = false;
            assert([200, 400, 404, 409].includes(dupCancelRes.status), `U5: duplicate CANCEL handled safely (${dupCancelRes.status})`);

            // Verify exact 5000 cash (zero double refund!), confirm Bob live UI cleared pending state, then delete all 8 cancelled copies via UI on BOTH Alice & Bob!
            const afterCancA = await restoreLedger(alice);
            assert(Math.abs((afterCancA.body?.walletCash ?? 0) - 5000) <= 0.02, `U5: exact refund walletCash=5000, got ${afterCancA.body?.walletCash}`);

            await bobObj.page.waitForFunction(
              () =>
                !Array.from(document.querySelectorAll('main button')).some((b) =>
                  /قبول|رفض|إلغاء الطلب/.test(b.textContent || '')
                ),
              null,
              { timeout: 10000 }
            );
            for (let i = 0; i < specs.length; i++) {
              const sp = specs[i];
              const injU5b = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/delete-direct', { status: 503 }) : null;
              try {
                await deleteDirectTxUI(aliceObj.page, sp.note, true);
              } finally {
                if (injU5b) {
                  assert(injU5b.hits === 1, `U5: expected 1 injected 503 HTML hit on delete-direct, got ${injU5b.hits}`);
                  await injU5b.cleanup();
                }
              }
              await deleteDirectTxUI(bobObj.page, sp.note, true);
            }

            // Atomic failure protection on sender CANCEL: 2-shot 503 HTML leaves modal OPEN with error, no phantom refund (4975 stays 4975), then clean confirm inside still-open modal refunds to 5000!
            const cancFailNote = `${uid}_CancFailRetry`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, amount: '25', note: cancFailNote, friendUsername: bob.user.username });
            const srvCancFail = await restoreLedger(alice);
            const cancFailId = srvCancFail.body.transactions.find((t) => t.note === cancFailNote).id;
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const crBanner = aliceObj.page.locator('main div.rounded-2xl', { hasText: cancFailNote }).first();
            await crBanner.waitFor({ state: 'visible', timeout: 8000 });
            const injU5TwoShot = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/respond-online', { status: 503, maxHits: 2 });
            try {
              await crBanner.getByRole('button', { name: 'إلغاء الطلب' }).click();
              await confirmCancelTransactionModal(aliceObj.page, { anyStatus: true });
              await assertPoliteToast(aliceObj.page, 'U5 cancel 2-shot 503 atomic lock', { injector: injU5TwoShot, expectedHits: 2 });
            } finally {
              assert(injU5TwoShot.hits === 2, `U5: expected 2 injected 503 HTML hits on CANCEL failure guard, got ${injU5TwoShot.hits}`);
              await injU5TwoShot.cleanup();
            }
            const errCancelModal = aliceObj.page.locator('div[role="dialog"]').last();
            await errCancelModal.waitFor({ state: 'visible', timeout: 5000 });
            assert((await errCancelModal.locator('.animate-spin').count()) === 0, 'U5: CancelTransactionModal spinner must stop after 503 failure');
            const errCancelCloseBtn = errCancelModal.getByRole('button', { name: 'إغلاق', exact: true }).last();
            assert(await errCancelCloseBtn.isEnabled(), 'U5: Close button must re-enable after 503 failure');
            const afterCrFailA = await restoreLedger(alice);
            assert(Math.abs(Number(afterCrFailA.body?.walletCash) - 4975) <= 0.02, `U5: Alice cash remained 4975 after 503 CANCEL failure, got ${afterCrFailA.body?.walletCash}`);
            const aliceVaultCr = await captureVaultSnapshot(aliceObj.page, alice.user.id);
            assert(Math.abs(aliceVaultCr.cash - 4975) <= 0.1, `U5: Alice Vault cash remained 4975 with zero optimistic refund (got ${aliceVaultCr.cash})`);
            // Retry directly inside the still-open modal -> 200 refunds cleanly to 5000, then delete on both
            const retryConfirmBtn = errCancelModal.getByRole('button', { name: 'إلغاء المعاملة' }).first();
            assert(await retryConfirmBtn.isEnabled(), 'U5: Retry confirm button inside still-open modal must remain enabled');
            const retryResp = await triggerAndWaitApi(aliceObj.page, '/api/transactions/respond-online', () => retryConfirmBtn.click());
            assert(retryResp.status() === 200, `U5: retry CANCEL inside still-open modal expected 200, got ${retryResp.status()}`);
            await errCancelModal.waitFor({ state: 'hidden', timeout: 8000 });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await deleteDirectTxUI(aliceObj.page, cancFailNote, true);
            await deleteDirectTxUI(bobObj.page, cancFailNote, true);

            const allCancIds = [...cancIds, cancFailId];
            const allCancNotes = [...specs.map((s) => s.note), cancFailNote];

            // Explicit Server Notification Assertions:
            // 1. Bob received cancellation notification(s) from Alice for cancelled requests; Alice NEVER self-notified.
            const [notifsA, notifsB] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            const bobCancNotifs = notifsB.filter(
              (n) =>
                n &&
                (n.meta?.isCancellation === true || String(n.title || '').includes('إلغاء')) &&
                (!n.transactionId || allCancIds.includes(n.transactionId))
            );
            assert(bobCancNotifs.length >= 1, `U5: Bob expected server cancellation notifications, got ${bobCancNotifs.length}`);
            const aliceSelfCancNotifs = notifsA.filter(
              (n) => n && n.meta?.isCancellation === true
            );
            assert(aliceSelfCancNotifs.length === 0, `U5: Sender Alice must NEVER self-notify on cancellation (got ${aliceSelfCancNotifs.length})`);

            // 2. 409 Conflict Notification Guard: Bob CONFIRM vs Alice CANCEL race -> only winning action notifies counterparty, 409 loser never notifies!
            const raceTxId = `tx-${crypto.randomUUID()}`;
            const raceNote = `${uid}_CancRaceNotif`;
            const preRaceNotifsA = await getServerNotifs(alice);
            const preRaceNotifsB = await getServerNotifs(bob);
            const raceCreate = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id,
              senderUsername: alice.user.username,
              senderName: alice.user.name,
              targetUsername: bob.user.username,
              transaction: {
                id: raceTxId,
                contactName: `@${bob.user.username}`,
                signedAmount: -20,
                originalAmount: 20,
                remainingAmount: 20,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
                note: raceNote,
              },
            }, { token: alice.token, bypassCooldown: true });
            assert(raceCreate.status === 200 || raceCreate.status === 201, `U5: create raceTx status=${raceCreate.status}`);

            aliceObj.controller.allowExpectedNetworkErrors = true;
            bobObj.controller.allowExpectedNetworkErrors = true;
            const [resBobConfirm, resAliceCancel] = await Promise.all([
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: raceTxId,
              }, { token: bob.token }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username,
                senderUsername: alice.user.username,
                targetUsername: bob.user.username,
                actionType: 'CANCEL',
                transactionId: raceTxId,
              }, { token: alice.token }),
            ]);
            aliceObj.controller.allowExpectedNetworkErrors = false;
            bobObj.controller.allowExpectedNetworkErrors = false;
            const raceStatuses = [resBobConfirm.status, resAliceCancel.status].sort((a, b) => a - b);
            assert(raceStatuses[0] === 200 && raceStatuses[1] === 409, `U5: CONFIRM vs CANCEL race expected [200,409], got ${JSON.stringify(raceStatuses)}`);

            const [postRaceNotifsA, postRaceNotifsB] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            const raceNotifsA = postRaceNotifsA.filter((n) => n && n.transactionId === raceTxId && !preRaceNotifsA.some((p) => p.id === n.id));
            const raceNotifsB = postRaceNotifsB.filter((n) => n && n.transactionId === raceTxId && !preRaceNotifsB.some((p) => p.id === n.id));
            if (resBobConfirm.status === 200) {
              assert(raceNotifsA.some((n) => n.type === 'TRANSACTION_CONFIRMED'), `U5: CONFIRM winner must notify Alice (got ${JSON.stringify(raceNotifsA)})`);
              assert(!raceNotifsB.some((n) => n.meta?.isCancellation), `U5: 409 CANCEL loser must NOT notify Bob`);
              // Settle the won 20 USD debt cleanly back to 5000/5000 so net=0
              const settleBack = await apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: raceTxId,
                actorUsername: alice.user.username,
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 20,
                paymentCurrency: 'USD',
                currency: 'USD',
              }, { token: alice.token });
              assert(settleBack.status === 200, `U5: settleBack raceTx failed (${settleBack.status})`);
            } else {
              assert(raceNotifsB.some((n) => n.meta?.isCancellation === true), `U5: CANCEL winner must notify Bob (got ${JSON.stringify(raceNotifsB)})`);
              assert(!raceNotifsA.some((n) => n.type === 'TRANSACTION_CONFIRMED'), `U5: 409 CONFIRM loser must NOT notify Alice`);
            }

            await bobLiveObj.page.waitForFunction(
              (arr) => arr.every((x) => !(document.body?.textContent || '').includes(x)),
              allCancNotes,
              { timeout: 15000 }
            ).catch(() => {});

            let u5RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u5RestoreInj) {
                assert(u5RestoreInj.hits === 1, `U5 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u5RestoreInj.hits}`);
                u5RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              const [domA, domB, domBLive, sA, sB, vA, vB, vBLive] = await Promise.all([
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
              ]);
              assert(Math.abs(Number(sA.body?.walletCash) - 5000) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - 5000) <= 0.02, `U5 [round ${round}]: walletCash parity failed A=${sA.body?.walletCash} B=${sB.body?.walletCash}`);
              for (const n of allCancNotes) {
                assert(!domA.includes(n) && !domB.includes(n) && !domBLive.includes(n), `U5 [round ${round}]: cancelled/deleted note ${n} appeared in DOM`);
              }
              const vSetA = new Set([...vA.txIds, ...vA.txOrigIds]);
              const vSetB = new Set([...vB.txIds, ...vB.txOrigIds]);
              const vSetBLive = new Set([...vBLive.txIds, ...vBLive.txOrigIds]);
              for (const cid of allCancIds) {
                assert(!(sA.body?.transactions || []).some((t) => t.id === cid || t.originalTxId === cid), `U5 [round ${round}]: Alice resurrected cancelled tx ${cid}`);
                assert(!(sB.body?.transactions || []).some((t) => t.id === cid || t.originalTxId === cid), `U5 [round ${round}]: Bob resurrected cancelled tx ${cid}`);
                assert(!vSetA.has(cid) && !vSetB.has(cid) && !vSetBLive.has(cid), `U5 [round ${round}]: Vault resurrected cancelled tx ${cid}`);
              }
            }, 'U5: 8 cancelled requests + server notifications + 409 conflict guard + 503 failure guard across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u5RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u5RestoreInj;
                }
                if (round === 5) {
                  u5RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u5RestoreInj;
                }
                return null;
              },
              auth: alice,
              absentTxIds: allCancIds,
              absentNotes: allCancNotes,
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
                  page: bobObj.page,
                  absentTxIds: allCancIds,
                  absentNotes: allCancNotes,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  absentTxIds: allCancIds,
                  absentNotes: allCancNotes,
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
            await bobLiveObj.context.close();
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
            const preDelCash = Number(preSrv.body?.walletCash);
            const delIds = notes.map((n) => preSrv.body.transactions.find((t) => t.note === n).id);
            const keepId = preSrv.body.transactions.find((t) => t.note === `${uid}_KeepMe`).id;

            // 2-shot 503 HTML failure on Del1 delete -> surgical rollback restores Del1 & exact preDelCash + polite toast
            const injU6Fail = await injectMultiShotHtmlTransientError(dev1Obj.page, dev1Obj.controller, '/api/transactions/delete-direct', { status: 503, maxHits: 2 });
            try {
              await deleteDirectTxUI(dev1Obj.page, notes[0], true, { anyStatus: true });
              await assertPoliteToast(dev1Obj.page, 'U6 delete-direct 2-shot 503 surgical rollback', { injector: injU6Fail, expectedHits: 2 });
            } finally {
              assert(injU6Fail.hits === 2, `U6: expected 2 injected 503 HTML hits on delete-direct surgical rollback, got ${injU6Fail.hits}`);
              await injU6Fail.cleanup();
            }
            const openU6DelModal = dev1Obj.page.locator('div.fixed.inset-0 [role="dialog"]').last();
            if (await openU6DelModal.isVisible().catch(() => false)) {
              await openU6DelModal.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
              await openU6DelModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            }
            await dev1Obj.page.waitForTimeout(350);
            const vAfterFail = await captureVaultSnapshot(dev1Obj.page, alice.user.id);
            assert(vAfterFail.txIds.includes(delIds[0]) && Math.abs(vAfterFail.cash - preDelCash) <= 0.1, `U6: surgical delete rollback restored ${notes[0]} & cash=${preDelCash} (vaultCash=${vAfterFail.cash})`);

            for (let i = 0; i < notes.length; i++) {
              const n = notes[i];
              const injU6 = i === 0 ? await injectOnceHtmlTransientError(dev1Obj.page, dev1Obj.controller, '/api/transactions/delete-direct', { status: 504 }) : null;
              try {
                await deleteDirectTxUI(dev1Obj.page, n, true);
              } finally {
                if (injU6) {
                  assert(injU6.hits === 1, `U6: expected 1 injected 504 HTML hit on delete-direct, got ${injU6.hits}`);
                  await injU6.cleanup();
                }
              }
            }

            // Wait for device 2 live sync drop without reload
            await dev2Obj.page.waitForFunction(
              (arr) => arr.every((x) => !(document.body.textContent || '').includes(x)),
              notes,
              { timeout: 15000 }
            );

            let u6RestoreInj = null;
            // Expected cash = 5000 - 50 (5 confirmed friend debts * 10) + 100 (KeepMe) = 5050; Bob = 5000 + 50 = 5050
            await verifyDeepBatch15s(dev1Obj.page, async (round) => {
              if ((round === 2 || round === 5) && u6RestoreInj) {
                assert(u6RestoreInj.hits === 1, `U6 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u6RestoreInj.hits}`);
                u6RestoreInj = null;
              }
              await clickDesktopTab(dev1Obj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await dev1Obj.page.getByText(`${uid}_KeepMe`).first().waitFor({ state: 'visible', timeout: 8000 });
              const [domA, domB, sA, sB, vA1, vA2, vB] = await Promise.all([
                dev1Obj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(dev1Obj.page, alice.user.id),
                captureVaultSnapshot(dev2Obj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
              ]);
              for (const n of notes) {
                assert(!domA.includes(n) && !domB.includes(n), `U6 [round ${round}]: deleted note ${n} appeared in DOM`);
              }
              const vSet1 = new Set([...vA1.txIds, ...vA1.txOrigIds]);
              const vSet2 = new Set([...vA2.txIds, ...vA2.txOrigIds]);
              const vSetB = new Set([...vB.txIds, ...vB.txOrigIds]);
              for (const did of delIds) {
                assert(!(sA.body?.transactions || []).some((t) => t.id === did || t.originalTxId === did), `U6 [round ${round}]: deleted tx ${did} resurrected on Alice`);
                assert(!(sB.body?.transactions || []).some((t) => t.id === did || t.originalTxId === did), `U6 [round ${round}]: deleted tx ${did} appeared on Bob`);
                assert(!vSet1.has(did) && !vSet2.has(did) && !vSetB.has(did), `U6 [round ${round}]: Vault resurrected deleted tx ${did}`);
              }
              for (const lid of lockedIds) {
                const mA = (sA.body?.transactions || []).filter((t) => (t.id === lid || t.originalTxId === lid) && t.subType !== 'SETTLEMENT');
                const mB = (sB.body?.transactions || []).filter((t) => (t.id === lid || t.originalTxId === lid) && t.subType !== 'SETTLEMENT');
                assert(mA.length === 1 && mB.length === 1 && mA[0].status === 'CONFIRMED' && mB[0].status === 'CONFIRMED', `U6 [round ${round}]: locked tx ${lid} missing or duplicated (A=${mA.length}, B=${mB.length})`);
                assert(vSet1.has(lid) && vSet2.has(lid) && vSetB.has(lid), `U6 [round ${round}]: Vault missing locked tx ${lid}`);
              }
              assert(vSet1.has(keepId) && vSet2.has(keepId), `U6 [round ${round}]: Vault missing KeepMe ${keepId}`);
            }, 'U6: 5 deleted direct txs absent, 5 confirmed friend txs locked (403+disabled) & KeepMe intact across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u6RestoreInj = await injectOnceHtmlTransientError(dev1Obj.page, dev1Obj.controller, '/api/sync/restore', { status: 503 });
                  return u6RestoreInj;
                }
                if (round === 5) {
                  u6RestoreInj = await injectOnceHtmlTransientError(dev1Obj.page, dev1Obj.controller, '/api/sync/restore', { status: 502 });
                  return u6RestoreInj;
                }
                return null;
              },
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
                  absentNotes: notes,
                  requiredNotes: lockedNotes,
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
                  auth: alice,
                  requiredTxIds: [keepId, ...lockedIds],
                  absentTxIds: delIds,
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
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-bob-live`);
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
                const injDirectMod = (idx === 0 && st.amt === '30') ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 502 }) : null;
                try {
                  await triggerAndWaitApi(aliceObj.page, ['/api/transactions/edit-direct', '/api/transactions/modify-debt'], () =>
                    modal.locator('button[type="submit"]').click()
                  );
                } finally {
                  if (injDirectMod) {
                    assert(injDirectMod.hits === 1, `U8: expected 1 injected 502 HTML hit on direct-debt modify-debt, got ${injDirectMod.hits}`);
                    await injDirectMod.cleanup();
                  }
                }
                await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
                curNote = st.note;
                await aliceObj.page.waitForTimeout(80);
              }
            }

            // 5 Pending friend requests -> 2-shot 503 surgical rollback on EP1 + edit all 5 via PendingOnlineBanner (`edit-pending`: 10..14 -> 25)
            const pendNotes = [`${uid}_EP1`, `${uid}_EP2`, `${uid}_EP3`, `${uid}_EP4`, `${uid}_EP5`];
            for (let i = 0; i < pendNotes.length; i++) {
              await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: String(10 + i), note: pendNotes[i] });
            }
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);

            // 2-shot 503 HTML surgical rollback on EP1 edit-pending -> polite toast + Vault & Server preserved at 10
            {
              const ep1BannerFail = aliceObj.page.locator('main div.rounded-2xl', { hasText: pendNotes[0] }).first();
              await ep1BannerFail.waitFor({ state: 'visible', timeout: 8000 });
              await ep1BannerFail.getByRole('button', { name: 'تعديل' }).click();
              const modalFail = aliceObj.page.locator('div.fixed.inset-0').last();
              await modalFail.locator('input[inputmode="decimal"], input[type="number"]').first().fill('25');
              const injU8Fail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/edit-pending', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-pending', () =>
                  modalFail.locator('button[type="submit"]').click(), { anyStatus: true }
                );
                await assertPoliteToast(aliceObj.page, 'U8 edit-pending 2-shot 503 surgical rollback', { injector: injU8Fail, expectedHits: 2 });
              } finally {
                assert(injU8Fail.hits === 2, `U8: expected 2 injected 503 HTML hits on edit-pending rollback, got ${injU8Fail.hits}`);
                await injU8Fail.cleanup();
              }
              if (await modalFail.isVisible().catch(() => false)) {
                await modalFail.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
                await modalFail.waitFor({ state: 'hidden', timeout: 6000 });
              }
              await aliceObj.page.waitForTimeout(300);
              const vAfterEpFail = await captureVaultSnapshot(aliceObj.page, alice.user.id);
              const vEp1 = vAfterEpFail.txDetails.find((t) => t.note === pendNotes[0]);
              assert(Math.abs(Number(vEp1?.originalAmount) - 10) <= 0.01 && (vEp1?.amountModificationHistory || []).length === 0, `U8: Vault rolled EP1 back to 10 with 0 mod history (got amt=${vEp1?.originalAmount}, hist=${(vEp1?.amountModificationHistory || []).length})`);
            }

            for (let i = 0; i < pendNotes.length; i++) {
              const pn = pendNotes[i];
              const pBanner = aliceObj.page.locator('main div.rounded-2xl', { hasText: pn }).first();
              await pBanner.waitFor({ state: 'visible', timeout: 8000 });
              await pBanner.getByRole('button', { name: 'تعديل' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('25');
              const injU8 = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/edit-pending', { status: 502 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-pending', () =>
                  modal.locator('button[type="submit"]').click()
                );
              } finally {
                if (injU8) {
                  assert(injU8.hits === 1, `U8: expected 1 injected 502 HTML hit on edit-pending, got ${injU8.hits}`);
                  await injU8.cleanup();
                }
              }
              await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              await aliceObj.page.waitForTimeout(80);
            }

            // Direct cash impact: 5000 -50 (ED1) +50 (ED2) -50 (ED3) +23 (ED4 INCOME anti-minting cap) -50 (ED5 dated debt) = 4923; Pending 5*25 = -125 -> 4798!
            const [srvAPreIdemp, bobNotifsAfterEdit] = await Promise.all([restoreLedger(alice), getServerNotifs(bob)]);
            // Idempotency replay checks using exact modId fingerprints (edit-pending + edit-direct on EXPENSE ED3 + modify-debt on DEBT ED1) -> zero double history/deduction
            const ed1Tx = srvAPreIdemp.body.transactions.find((t) => t.note === editedDirNotes[0]);
            const ed3Tx = srvAPreIdemp.body.transactions.find((t) => t.note === editedDirNotes[2]);
            const ep2Tx = srvAPreIdemp.body.transactions.find((t) => t.note === pendNotes[1]);
            const ed1LastModId = (ed1Tx?.amountModificationHistory || []).slice(-1)[0]?.modId;
            const ed3LastModId = (ed3Tx?.amountModificationHistory || []).slice(-1)[0]?.modId;
            const ep2LastModId = (ep2Tx?.amountModificationHistory || []).slice(-1)[0]?.modId;
            if (ed3LastModId) {
              const ed3HistBefore = (ed3Tx?.amountModificationHistory || []).length;
              const ed3Replay = await apiReq('/api/transactions/edit-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: ed3Tx.id,
                updates: { originalAmount: 50, note: ed3Tx.note }, modId: ed3LastModId,
              }, { token: alice.token });
              assert(ed3Replay.status === 200, `U8: edit-direct modId replay returned 200 (got ${ed3Replay.status})`);
              const ed3Post = (await restoreLedger(alice)).body.transactions.find((t) => t.id === ed3Tx.id);
              assert((ed3Post?.amountModificationHistory || []).length === ed3HistBefore, `U8: edit-direct replay did not duplicate history (${ed3HistBefore} -> ${(ed3Post?.amountModificationHistory || []).length})`);
            }
            if (ed1LastModId) {
              const ed1HistBefore = (ed1Tx?.amountModificationHistory || []).length;
              const ed1Replay = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: ed1Tx.id, actorUsername: alice.user.username,
                actionType: 'PROPOSE_OR_APPLY', newAmount: 50, currency: 'USD', modId: ed1LastModId,
              }, { token: alice.token });
              assert(ed1Replay.status === 200, `U8: direct-debt modify-debt modId replay returned 200 (got ${ed1Replay.status})`);
              const ed1Post = (await restoreLedger(alice)).body.transactions.find((t) => t.id === ed1Tx.id);
              assert((ed1Post?.amountModificationHistory || []).length === ed1HistBefore, `U8: direct-debt modify-debt replay did not duplicate history (${ed1HistBefore} -> ${(ed1Post?.amountModificationHistory || []).length})`);
            }
            if (ep2LastModId) {
              const ep2HistBefore = (ep2Tx?.amountModificationHistory || []).length;
              const ep2Replay = await apiReq('/api/transactions/edit-pending', 'POST', {
                senderUsername: alice.user.username, targetUsername: bob.user.username, transactionId: ep2Tx.id,
                newAmount: 25, modId: ep2LastModId,
              }, { token: alice.token, bypassCooldown: true });
              assert(ep2Replay.status === 200, `U8: edit-pending modId replay returned 200 (got ${ep2Replay.status})`);
              const ep2Post = (await restoreLedger(alice)).body.transactions.find((t) => t.id === ep2Tx.id);
              assert((ep2Post?.amountModificationHistory || []).length === ep2HistBefore, `U8: edit-pending replay did not duplicate history (${ep2HistBefore} -> ${(ep2Post?.amountModificationHistory || []).length})`);
            }

            const srvA = await restoreLedger(alice);
            const ed5OrigDue = srvA.body.transactions.find((t) => t.note === editedDirNotes[4])?.dueDate;
            assert(Boolean(ed5OrigDue), 'U8: dated direct debt ED5 preserved dueDate');
            const updatedPendingNotifs = bobNotifsAfterEdit.filter(
              (n) => !n.read && !n.isRead && (Number(n.amount) === 25 || String(n.message || '').includes('25'))
            );
            assert(updatedPendingNotifs.length >= 5, `U8: Bob received 5 unread updated notifications for edit-pending (got ${updatedPendingNotifs.length})`);
            const allIds = [...editedDirNotes, ...pendNotes].map((n) => srvA.body.transactions.find((t) => t.note === n).id);
            let u8RestoreInj = null;
            await bobLiveObj.page.waitForFunction(
              (arr) => arr.every((x) => (document.body?.textContent || '').includes(x)),
              pendNotes,
              { timeout: 15000 }
            ).catch(() => {});

            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u8RestoreInj) {
                assert(u8RestoreInj.hits === 1, `U8 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u8RestoreInj.hits}`);
                u8RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              const [s, sb, vA, vB, vBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
              ]);
              for (let di = 0; di < editedDirNotes.length; di++) {
                const n = editedDirNotes[di];
                const matchingDir = s.body.transactions.filter((t) => t.note === n);
                const vDir = vA.txDetails.find((t) => t.note === n);
                assert(
                  matchingDir.length === 1 &&
                  Math.abs(Number(matchingDir[0]?.originalAmount) - 50) <= 0.01 &&
                  (matchingDir[0]?.amountModificationHistory || []).length === 3 &&
                  Math.abs(Number(vDir?.originalAmount) - 50) <= 0.01 &&
                  (vDir?.amountModificationHistory || []).length === 3,
                  `U8 [round ${round}]: direct ${n} count=${matchingDir.length} amt=${matchingDir[0]?.originalAmount} hist=${(matchingDir[0]?.amountModificationHistory || []).length} vaultHist=${(vDir?.amountModificationHistory || []).length}`
                );
                if (di === 0 || di === 1 || di === 4) {
                  assert(
                    Math.abs(Number(matchingDir[0]?.remainingAmount) - 50) <= 0.01 &&
                    Math.abs(Number(vDir?.remainingAmount) - 50) <= 0.01,
                    `U8 [round ${round}]: direct debt ${n} remainingAmount=50 (srv=${matchingDir[0]?.remainingAmount}, vault=${vDir?.remainingAmount})`
                  );
                }
                if (di === 4) {
                  assert(matchingDir[0]?.dueDate === ed5OrigDue && vDir?.dueDate === ed5OrigDue, `U8 [round ${round}]: ED5 dueDate parity broken`);
                }
                const dirDomCard = aliceObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
                await dirDomCard.waitFor({ state: 'visible', timeout: 8000 });
                const dirDomTxt = await dirDomCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(dirDomTxt.includes('50'), `U8 [round ${round}]: Alice DOM direct card ${n} shows edited 50 (got: ${dirDomTxt})`);
              }
              const modSig = (tx) => JSON.stringify((tx?.amountModificationHistory || []).map((m) => [m.modId || '', Number(m.previousAmount || 0), Number(m.newAmount || 0), m.status || '']));
              for (const n of pendNotes) {
                const matchesA = s.body.transactions.filter((t) => t.note === n);
                assert(matchesA.length === 1, `U8 [round ${round}]: Alice pending ${n} duplicate check count=${matchesA.length}`);
                const txA = matchesA[0];
                const matchesB = sb.body.transactions.filter((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(n));
                assert(matchesB.length === 1, `U8 [round ${round}]: Bob pending ${n} duplicate check count=${matchesB.length}`);
                const txB = matchesB[0];
                const vTxA = vA.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxB = vB.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxLive = vBLive.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                assert(Math.abs(Number(txA?.originalAmount) - 25) <= 0.01 && Math.abs(Number(txB?.originalAmount) - 25) <= 0.01 && Math.abs(Number(txA?.remainingAmount) - 25) <= 0.01 && Math.abs(Number(txB?.remainingAmount) - 25) <= 0.01, `U8 [round ${round}]: pending ${n} server orig/rem=25`);
                assert(Math.abs(Number(vTxA?.originalAmount) - 25) <= 0.01 && Math.abs(Number(vTxB?.originalAmount) - 25) <= 0.01 && Math.abs(Number(vTxLive?.originalAmount) - 25) <= 0.01 && Math.abs(Number(vTxA?.remainingAmount) - 25) <= 0.01 && Math.abs(Number(vTxB?.remainingAmount) - 25) <= 0.01 && Math.abs(Number(vTxLive?.remainingAmount) - 25) <= 0.01, `U8 [round ${round}]: pending ${n} Vault orig/rem=25`);
                assert(modSig(txA) === modSig(txB) && modSig(txA) === modSig(vTxA) && modSig(txA) === modSig(vTxB) && modSig(txA) === modSig(vTxLive), `U8 [round ${round}]: ${n} amountModificationHistory parity mismatch across Server/Vault`);
                const bobCard = bobObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
                await bobCard.waitFor({ state: 'visible', timeout: 8000 });
                const bobCardTxt = await bobCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(bobCardTxt.includes('25'), `U8 [round ${round}]: Bob DOM pending card for ${n} shows edited amount 25 (got: ${bobCardTxt})`);
                const bobLiveCard = bobLiveObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
                await bobLiveCard.waitFor({ state: 'visible', timeout: 8000 });
                const bobLiveTxt = await bobLiveCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(bobLiveTxt.includes('25'), `U8 [round ${round}]: Bob live no-reload DOM pending card for ${n} shows edited amount 25 (got: ${bobLiveTxt})`);
                const aliceCard = aliceObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
                await aliceCard.waitFor({ state: 'visible', timeout: 8000 });
                const aliceCardTxt = await aliceCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(aliceCardTxt.includes('25'), `U8 [round ${round}]: Alice DOM pending card for ${n} shows edited amount 25`);
              }
            }, 'U8: 5 direct edits (3x amt+note) + 5 pending edits + idempotency + 503 surgical rollback + notif updates persisted across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u8RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u8RestoreInj;
                }
                if (round === 5) {
                  u8RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u8RestoreInj;
                }
                return null;
              },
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
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: allIds.slice(5),
                  requiredNotes: pendNotes,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await bobLiveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 9: Batch 5 Bilateral Negotiations + Debtor Reduction + Creditor Direct Reduction -> 15s
      // =======================================================================
      {
        id: 'U9',
        name: 'U9: Bilateral negotiations (accept/reject/withdraw + debtor reduction + creditor direct reduction) via UI -> 15s',
        run: async () => {
          const uid = nextUid('u9');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U9', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U9', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            const notes = [`${uid}_Neg1`, `${uid}_Neg2`, `${uid}_Neg3`, `${uid}_Neg4`, `${uid}_Neg5`, `${uid}_Neg6`, `${uid}_Neg7`];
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

            // Creditor (Alice) proposes increases on Neg1 (70, Bob accepts), Neg3 (72, Bob rejects), Neg5 (74, Alice withdraws)
            for (const [idx, amtStr] of [[0, '70'], [2, '72'], [4, '74']]) {
              const card = await ensureFeedCardExpanded(aliceObj.page, notes[idx]);
              await card.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[type="number"]').fill(amtStr);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Creditor (Alice) proposes reduction on Neg7 (50 -> 30): ALWAYS requires Bob approval (only Waive "تنازل" reduces unilaterally)!
            const card7 = await ensureFeedCardExpanded(aliceObj.page, notes[6]);
            await card7.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
            const m7 = aliceObj.page.locator('div.fixed.inset-0').last();
            await m7.locator('input[type="number"]').fill('30');
            const dirRedRes = await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () =>
              m7.locator('button[type="submit"]').click()
            );
            const dirRedBody = await dirRedRes.json().catch(() => null);
            assert(dirRedRes.status() === 200 && dirRedBody?.appliedImmediately === false && dirRedBody?.requiresApproval === true, `U9: creditor reduction via edit requires approval (status=${dirRedRes.status()}, body=${JSON.stringify(dirRedBody)})`);
            await aliceObj.page.waitForTimeout(80);

            // Debtor (Bob) proposes increases on Neg2 (71, Alice accepts) and Neg4 (73, Alice rejects), PLUS debtor reduction on Neg6 (35, Alice accepts)
            for (const [idx, amtStr] of [[1, '71'], [3, '73'], [5, '35']]) {
              const card = await ensureFeedCardExpanded(bobObj.page, notes[idx]);
              await card.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const modal = bobObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[type="number"]').fill(amtStr);
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
              await bobObj.page.waitForTimeout(80);
            }

            // Withdraw #5 (74) on Alice UI
            const cancBanner = aliceObj.page.locator('main div.rounded-2xl', { hasText: toAmountRegex('74') }).first();
            await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () =>
              cancBanner.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click()
            );

            // Bob reloads & Accepts #1 (70), Rejects #3 (72), and Accepts #7 creditor reduction (30 -> refunds Alice +20, deducts Bob -20)
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const [hdrText, amtStr, act] of [
              ['طلب منك زيادة مبلغ الدين', '70', 'قبول'],
              ['طلب منك زيادة مبلغ الدين', '72', 'رفض'],
              ['طلب منك تخفيض مبلغ الدين', '30', 'قبول'],
            ]) {
              const b = bobObj.page.locator('main div.rounded-2xl', { hasText: hdrText }).filter({ hasText: toAmountRegex(amtStr) }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              await bobObj.page.waitForTimeout(80);
            }

            // Alice reloads & Accepts #2 (71), Rejects #4 (73), and Accepts #6 reduction (35 -> refunds Alice +15, deducts Bob -15)
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            // 2-shot 503 HTML surgical rollback on modify-debt ACCEPT (`71`) -> polite toast + Vault & Server kept pending mod intact
            {
              const bFail = aliceObj.page.locator('main div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: '71' }).first();
              await bFail.waitFor({ state: 'visible', timeout: 8000 });
              const injU9Fail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => bFail.getByRole('button', { name: 'قبول', exact: true }).click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U9 modify-debt ACCEPT 2-shot 503 surgical rollback', { injector: injU9Fail, expectedHits: 2 });
              } finally {
                assert(injU9Fail.hits === 2, `U9: expected 2 injected 503 HTML hits on modify-debt rollback, got ${injU9Fail.hits}`);
                await injU9Fail.cleanup();
              }
              await aliceObj.page.waitForTimeout(300);
              const vAfterU9Fail = await captureVaultSnapshot(aliceObj.page, alice.user.id);
              const neg2Vault = vAfterU9Fail.txDetails.find((t) => t.note === notes[1]);
              assert(Math.abs(Number(neg2Vault?.originalAmount) - 50) <= 0.01 && Number(neg2Vault?.pendingAmountModification?.newAmount) === 71, `U9: Vault rolled Neg2 back to 50 with pending mod 71 (got amt=${neg2Vault?.originalAmount}, pending=${neg2Vault?.pendingAmountModification?.newAmount})`);
            }

            const u9AcceptSteps = [
              ['طلب منك زيادة مبلغ الدين', '71', 'قبول'],
              ['طلب منك زيادة مبلغ الدين', '73', 'رفض'],
              ['طلب منك تخفيض مبلغ الدين', '35', 'قبول'],
            ];
            for (let i = 0; i < u9AcceptSteps.length; i++) {
              const [hdrText, amtStr, act] = u9AcceptSteps[i];
              const b = aliceObj.page.locator('main div.rounded-2xl', { hasText: hdrText }).filter({ hasText: amtStr }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              const injU9 = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 503 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              } finally {
                if (injU9) {
                  assert(injU9.hits === 1, `U9: expected 1 injected 503 HTML hit on modify-debt ACCEPT, got ${injU9.hits}`);
                  await injU9.cleanup();
                }
              }
              await aliceObj.page.waitForTimeout(80);
            }

            // Wait for Bob's open browser pollLedger tick to receive Alice's acceptance (5000 + 350 + 20 + 21 - 15 - 20 = 5356) before Baseline
            await bobObj.page.waitForFunction(
              () => {
                const card = Array.from(document.querySelectorAll('header div.rounded-2xl')).find((el) => /محفظتك|الرصيد المتاح|المحفظة/.test(el.textContent || ''));
                const txt = (card?.querySelector('span.text-2xl')?.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٬,\s]/g, '');
                return txt.includes('5356');
              },
              null,
              { timeout: 10000 }
            ).catch(() => {});
            await bobObj.page.waitForTimeout(300);

            // Expected owed: 70 + 71 + 50 + 50 + 50 + 35 + 30 = 356; Alice cash = 5000 - 350 - 20 - 21 + 15 + 20 = 4644; Bob cash = 5356
            const srvAPreIdemp = await restoreLedger(alice);
            const txIds = notes.map((n) => srvAPreIdemp.body.transactions.find((t) => t.note === n).id);
            // Idempotency replay on Neg1 using exact modId from amountModificationHistory -> no duplicate history or deduction
            const neg1PreTx = srvAPreIdemp.body.transactions.find((t) => t.id === txIds[0]);
            const neg1ModId = (neg1PreTx?.amountModificationHistory || []).slice(-1)[0]?.modId;
            if (neg1ModId) {
              const neg1HistLenBefore = (neg1PreTx?.amountModificationHistory || []).length;
              const neg1Replay = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: txIds[0], actorUsername: alice.user.username, counterpartyUsername: bob.user.username,
                actionType: 'PROPOSE_OR_APPLY', newAmount: 70, currency: 'USD', modId: neg1ModId,
              }, { token: alice.token });
              assert(neg1Replay.status === 200, `U9: modify-debt modId replay returned 200 (got ${neg1Replay.status})`);
              const neg1PostTx = (await restoreLedger(alice)).body.transactions.find((t) => t.id === txIds[0]);
              assert((neg1PostTx?.amountModificationHistory || []).length === neg1HistLenBefore, `U9: modId replay did not duplicate history (${neg1HistLenBefore} -> ${(neg1PostTx?.amountModificationHistory || []).length})`);
            }

            let u9RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u9RestoreInj) {
                assert(u9RestoreInj.hits === 1, `U9 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u9RestoreInj.hits}`);
                u9RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              const [s, sb, vA, vB, vBLive, domA, domB, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              for (const dt of [domA, domB, domBLive]) {
                assert(!/طلب منك زيادة مبلغ الدين|طلب منك تخفيض مبلغ الدين|سحب وإلغاء طلب التعديل/.test(dt), `U9 [round ${round}]: lingering pending modification banner in DOM`);
              }
              const expectedAmts = [70, 71, 50, 50, 50, 35, 30];
              const modSig = (tx) => JSON.stringify((tx?.amountModificationHistory || []).map((m) => [m.modId || '', Number(m.previousAmount || 0), Number(m.newAmount || 0), m.status || '']));
              for (let i = 0; i < notes.length; i++) {
                const txA = s.body.transactions.find((t) => t.note === notes[i]);
                const txB = sb.body.transactions.find((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(notes[i]));
                const vTxA = vA.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxB = vB.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxL = vBLive.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                assert(Math.abs(Number(txA?.originalAmount) - expectedAmts[i]) <= 0.01 && Math.abs(Number(txA?.remainingAmount ?? txA?.originalAmount) - expectedAmts[i]) <= 0.01, `U9 [round ${round}] Alice: ${notes[i]}=${txA?.originalAmount}/${txA?.remainingAmount ?? txA?.originalAmount} vs ${expectedAmts[i]}`);
                assert(Math.abs(Number(txB?.originalAmount) - expectedAmts[i]) <= 0.01 && Math.abs(Number(txB?.remainingAmount ?? txB?.originalAmount) - expectedAmts[i]) <= 0.01, `U9 [round ${round}] Bob: ${notes[i]}=${txB?.originalAmount}/${txB?.remainingAmount ?? txB?.originalAmount} vs ${expectedAmts[i]}`);
                assert(Math.abs(Number(vTxA?.originalAmount) - expectedAmts[i]) <= 0.01 && Math.abs(Number(vTxB?.originalAmount) - expectedAmts[i]) <= 0.01 && Math.abs(Number(vTxL?.originalAmount) - expectedAmts[i]) <= 0.01, `U9 [round ${round}] Vault: ${notes[i]} mismatch vs ${expectedAmts[i]}`);
                assert(!txA?.pendingAmountModification && !txB?.pendingAmountModification && !vTxA?.pendingAmountModification && !vTxB?.pendingAmountModification, `U9 [round ${round}]: ${notes[i]} lingering pendingAmountModification`);
                assert(modSig(txA) === modSig(txB) && modSig(txA) === modSig(vTxA) && modSig(txA) === modSig(vTxB) && modSig(txA) === modSig(vTxL), `U9 [round ${round}]: ${notes[i]} amountModificationHistory mismatch across Server/Vault`);
                for (const [pLabel, pg] of [['Alice', aliceObj.page], ['Bob', bobObj.page], ['BobLive', bobLiveObj.page]]) {
                  const pCard = pg.locator('main div.rounded-2xl', { hasText: notes[i] }).first();
                  await pCard.waitFor({ state: 'visible', timeout: 8000 });
                  const pTxt = await pCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                  assert(pTxt.includes(String(expectedAmts[i])), `U9 [round ${round}] ${pLabel} DOM: ${notes[i]} card missing ${expectedAmts[i]} (got: ${pTxt})`);
                }
              }
            }, 'U9: 7 negotiations (accept/reject/withdraw/debtor reduction/creditor reduction approval) + idempotency + 503 rollback stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u9RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u9RestoreInj;
                }
                if (round === 5) {
                  u9RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u9RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: txIds,
              expectedWalletCash: 4644,
              expectedOwedToMe: 356,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 356 },
              ],
              staleBackupAttempt: { walletCash: 4650, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: txIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5356,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 356,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -356 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: txIds,
                  requiredNotes: notes,
                  expectedWalletCash: 5356,
                  expectedHeaderOwedToMe: 0,
                  expectedHeaderYouOwe: 356,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 356,
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await bobLiveObj.context.close();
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
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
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

            // Negative extension guards: debtor calling DIRECT_EXTEND -> 403; earlier/same newDueDate -> 400; settled debt -> 400
            bobObj.controller.allowExpectedNetworkErrors = true;
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const debtorDirectExt = await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: txIds[0],
              actionType: 'DIRECT_EXTEND',
              requestedBy: bob.user.username,
              counterpartyUsername: alice.user.username,
              newDueDate: new Date(Date.now() + 21 * 86400000).toISOString(),
            }, { token: bob.token });
            assert(debtorDirectExt.status === 403, `U10: debtor DIRECT_EXTEND rejected 403 (got ${debtorDirectExt.status})`);

            const earlierExt = await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: txIds[0],
              actionType: 'DIRECT_EXTEND',
              requestedBy: alice.user.username,
              counterpartyUsername: bob.user.username,
              newDueDate: new Date(Date.now() + 3 * 86400000).toISOString(),
            }, { token: alice.token });
            assert(earlierExt.status === 400, `U10: earlier newDueDate than current dueDate rejected 400 (got ${earlierExt.status})`);

            const settledExtId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
              transaction: { id: settledExtId, contactId: `c-local-${uid}`, contactName: 'TempSettledExt', signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', isDirectDebt: true, mode: 'ONLINE', date: new Date().toISOString(), dueDate: dueIso, note: `${uid}_SettledExt` },
            }, { token: alice.token });
            await apiReq('/api/transactions/settle-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
              settlements: [{ transactionId: settledExtId, debtAmount: 10 }],
            }, { token: alice.token });
            const settledExtRes = await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: settledExtId,
              actionType: 'DIRECT_EXTEND',
              requestedBy: alice.user.username,
              counterpartyUsername: 'TempSettledExt',
              newDueDate: new Date(Date.now() + 21 * 86400000).toISOString(),
            }, { token: alice.token });
            assert(settledExtRes.status === 400, `U10: extending settled debt rejected 400 (got ${settledExtRes.status})`);
            await apiReq('/api/transactions/delete-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE', transactionId: settledExtId,
            }, { token: alice.token });
            bobObj.controller.allowExpectedNetworkErrors = false;
            aliceObj.controller.allowExpectedNetworkErrors = false;

            const preUiExtSnap = await restoreLedger(bob);
            const ext1TsBeforeReq = (preUiExtSnap.body.transactions.find((t) => t.id === txIds[0] || t.originalTxId === txIds[0])?.extensionTimestamps || []).length;
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            for (let ni = 0; ni < notes.length; ni++) {
              const n = notes[ni];
              const card = await ensureFeedCardExpanded(bobObj.page, n);
              await card.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
              const modal = bobObj.page.locator('div.fixed.inset-0').last();
              await modal.getByRole('button', { name: '+أسبوع', exact: true }).click();
              const injReq = ni === 0 ? await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/extend-debt', { status: 502 }) : null;
              try {
                await triggerAndWaitApi(bobObj.page, '/api/transactions/extend-debt', () => modal.locator('button[type="submit"]').click());
              } finally {
                if (injReq) {
                  assert(injReq.hits === 1, `U10: expected 1 injected 502 HTML hit on extend-debt REQUEST, got ${injReq.hits}`);
                  await injReq.cleanup();
                }
              }
              await bobObj.page.waitForTimeout(80);
            }

            // Withdraw #5 on Bob UI
            const bCanc = bobObj.page.locator('main div.rounded-2xl', { hasText: 'طلب تمديد مهلة الدين' }).last();
            await bCanc.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(bobObj.page, '/api/transactions/extend-debt', () =>
              bCanc.getByRole('button', { name: 'سحب وإلغاء طلب التمديد' }).click()
            );

            // Alice reloads (waiting for server restore) & tests 2-shot 503 surgical rollback, then Accepts 2 + Rejects 2
            await reloadAndWaitRestore(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            // 2-shot 503 HTML surgical rollback on extend-debt ACCEPT -> polite toast + Vault & Server keep dueDate & PENDING pendingExtension
            {
              const bExtFail = aliceObj.page.locator('main div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
              await bExtFail.waitFor({ state: 'visible', timeout: 8000 });
              const injU10Fail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/extend-debt', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/extend-debt', () => bExtFail.getByRole('button', { name: 'قبول', exact: true }).click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U10 extend-debt ACCEPT 2-shot 503 surgical rollback', { injector: injU10Fail, expectedHits: 2 });
              } finally {
                assert(injU10Fail.hits === 2, `U10: expected 2 injected 503 HTML hits on extend-debt rollback, got ${injU10Fail.hits}`);
                await injU10Fail.cleanup();
              }
              await aliceObj.page.waitForTimeout(300);
              const [vAfterU10Fail, srvAfterU10Fail] = await Promise.all([
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                restoreLedger(alice),
              ]);
              const pendExtVault = vAfterU10Fail.txDetails.filter((t) => notes.includes(t.note) && t.pendingExtension?.status === 'PENDING');
              const pendExtSrv = (srvAfterU10Fail.body?.transactions || []).filter((t) => notes.includes(t.note) && t.pendingExtension?.status === 'PENDING');
              assert(pendExtVault.length === 4 && pendExtSrv.length === 4, `U10: Vault/Server rolled back pendingExtension cleanly (vault=${pendExtVault.length}, srv=${pendExtSrv.length}, vaultIds=${pendExtVault.map((t) => `${t.note}:${t.id}`).join(',')})`);
            }

            const u10Actions = ['قبول', 'قبول', 'رفض', 'رفض'];
            for (let i = 0; i < u10Actions.length; i++) {
              const act = u10Actions[i];
              const b = aliceObj.page.locator('main div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              const injU10 = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/extend-debt', { status: 502 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/extend-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              } finally {
                if (injU10) {
                  assert(injU10.hits === 1, `U10: expected 1 injected 502 HTML hit on extend-debt ACCEPT, got ${injU10.hits}`);
                  await injU10.cleanup();
                }
              }
              await aliceObj.page.waitForTimeout(80);
            }

            // Creditor (Alice) direct extension (`DIRECT_EXTEND`) on Ext3 WITHOUT Bob approval!
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const ext3Card = await ensureFeedCardExpanded(aliceObj.page, notes[2]);
            await ext3Card.getByRole('button', { name: 'تمديد المهلة', exact: true }).click();
            const ext3Modal = aliceObj.page.locator('div.fixed.inset-0').last();
            await ext3Modal.getByRole('button', { name: '+شهر', exact: true }).click();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/extend-debt', () =>
              ext3Modal.locator('button[type="submit"]').click()
            );
            await ext3Modal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Idempotency replay check on DIRECT_EXTEND with identical x-idempotency-key / extId -> zero double extensionHistory
            {
              const preExtIdemp = (await restoreLedger(alice)).body.transactions.find((t) => t.id === txIds[2]);
              const histBefore = (preExtIdemp?.extensionHistory || []).length;
              const fixedExtKey = `${uid}_ext3_idemp`;
              const extraDue = new Date(new Date(preExtIdemp.dueDate).getTime() + 3 * 86400000).toISOString();
              const rExt1 = await apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: txIds[2], actionType: 'DIRECT_EXTEND', requestedBy: alice.user.username, counterpartyUsername: bob.user.username,
                newDueDate: extraDue, reason: 'Idempotent extend check', extId: fixedExtKey,
              }, { token: alice.token, headers: { 'x-idempotency-key': fixedExtKey } });
              const rExt2 = await apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: txIds[2], actionType: 'DIRECT_EXTEND', requestedBy: alice.user.username, counterpartyUsername: bob.user.username,
                newDueDate: extraDue, reason: 'Idempotent extend check', extId: fixedExtKey,
              }, { token: alice.token, headers: { 'x-idempotency-key': fixedExtKey } });
              assert(rExt1.status === 200 && rExt2.status === 200 && rExt2.body?.isIdempotentReplay === true, `U10: extend-debt idempotent replay expected 200+isIdempotentReplay (got ${rExt1.status}, ${rExt2.status}, replay=${rExt2.body?.isIdempotentReplay})`);
              const postExtIdemp = (await restoreLedger(alice)).body.transactions.find((t) => t.id === txIds[2]);
              assert((postExtIdemp?.extensionHistory || []).length === histBefore + 1, `U10: extend-debt replay did not double extensionHistory (${histBefore} -> ${(postExtIdemp?.extensionHistory || []).length})`);
            }

            // Extend dated local direct debt (25 USD), dated direct EXPENSE (15 USD), dated direct INCOME (18 USD), & dated bilateral EXPENSE_REQ (22 USD) + INCOME_REQ (20 USD)
            const localExtNote = `${uid}_LocExtDebt`;
            const dirExpExtNote = `${uid}_DirExpExt`;
            const dirIncExtNote = `${uid}_DirIncExt`;
            const bilExpExtNote = `${uid}_BilExpExt`;
            const bilIncExtNote = `${uid}_BilIncExt`;
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: true, contactName: 'LocalExtU10', amount: '25', note: localExtNote });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: true, amount: '15', note: dirExpExtNote });
            await createDirectViaUI(aliceObj.page, { kind: 'INCOME', dated: true, amount: '18', note: dirIncExtNote });
            await createBilateralViaUI(aliceObj.page, { kind: 'EXPENSE_REQ', dated: true, friendUsername: bob.user.username, amount: '22', note: bilExpExtNote });
            await createBilateralViaUI(aliceObj.page, { kind: 'INCOME_REQ', dated: true, friendUsername: bob.user.username, amount: '20', note: bilIncExtNote });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const bNote of [bilExpExtNote, bilIncExtNote]) {
              const bBan = bobObj.page.locator('main div.rounded-2xl', { hasText: bNote }).first();
              await bBan.waitFor({ state: 'visible', timeout: 8000 });
              await bBan.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(80);
            }

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const preExtSnap = await restoreLedger(alice);
            const origDueLoc = preExtSnap.body.transactions.find((t) => t.note === localExtNote)?.dueDate;
            const origDueExp = preExtSnap.body.transactions.find((t) => t.note === dirExpExtNote)?.dueDate;
            const origDueInc = preExtSnap.body.transactions.find((t) => t.note === dirIncExtNote)?.dueDate;
            const origDueBilExp = preExtSnap.body.transactions.find((t) => t.note === bilExpExtNote)?.dueDate;
            const origDueBilInc = preExtSnap.body.transactions.find((t) => t.note === bilIncExtNote)?.dueDate;

            for (const [extN, preset] of [
              [localExtNote, '+أسبوعين'],
              [dirExpExtNote, '+أسبوعين'],
              [dirIncExtNote, '+أسبوعين'],
              [bilIncExtNote, '+أسبوعين'],
            ]) {
              const ec = await ensureFeedCardExpanded(aliceObj.page, extN);
              await ec.getByRole('button', { name: 'تمديد المهلة', exact: true }).click();
              const em = aliceObj.page.locator('div.fixed.inset-0').last();
              await em.getByRole('button', { name: preset, exact: true }).click();
              await triggerAndWaitApi(aliceObj.page, ['/api/transactions/extend-debt', '/api/transactions/edit-direct', '/api/sync/backup'], () =>
                em.locator('button[type="submit"]').click()
              );
              await em.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
            }
            // For bilExpExtNote (Alice owes Bob), Bob is the creditor -> Bob directly extends dueDate via UI!
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            const beCard = await ensureFeedCardExpanded(bobObj.page, bilExpExtNote);
            await beCard.getByRole('button', { name: 'تمديد المهلة', exact: true }).click();
            const bem = bobObj.page.locator('div.fixed.inset-0').last();
            await bem.getByRole('button', { name: '+أسبوعين', exact: true }).click();
            await triggerAndWaitApi(bobObj.page, '/api/transactions/extend-debt', () => bem.locator('button[type="submit"]').click());
            await bem.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
            await aliceObj.page.waitForTimeout(1600);

            const postPreA = await restoreLedger(alice);
            const bilExpId = postPreA.body.transactions.find((t) => t.note === bilExpExtNote).id;
            const bilIncId = postPreA.body.transactions.find((t) => t.note === bilIncExtNote).id;
            const allExtReqIds = [...txIds, bilExpId, bilIncId];

            let u10RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u10RestoreInj) {
                assert(u10RestoreInj.hits === 1, `U10 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u10RestoreInj.hits}`);
                u10RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              await Promise.all([
                aliceObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobLiveObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
              ]);
              const [s, sb, vA, vB, vBLive, domA, domB, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              for (const dt of [domA, domB, domBLive]) {
                assert(!/طلب تمديد مهلة الدين|طلب منك تمديد مهلة الدين|سحب وإلغاء طلب التمديد/.test(dt), `U10 [round ${round}]: lingering pending extension banner in DOM`);
              }
              // Ext1, Ext2 (approved request) + Ext3 (creditor DIRECT_EXTEND) = 3 extended out of 5 original dueIso!
              const extA = s.body.transactions.filter((t) => notes.includes(t.note) && t.dueDate !== dueIso).length;
              const extB = sb.body.transactions.filter((t) => notes.some((n) => String(t.note || '').includes(n)) && t.dueDate !== dueIso).length;
              assert(extA === 3 && extB === 3, `U10 [round ${round}]: expected 3 extended dueDates on both sides, got Alice=${extA}, Bob=${extB}`);
              const extSig = (tx) => JSON.stringify((tx?.extensionHistory || []).map((e) => [e.newDueDate || '', e.status || '']));
              for (let ni = 0; ni < notes.length; ni++) {
                const n = notes[ni];
                const txA = s.body.transactions.find((t) => t.note === n);
                const txB = sb.body.transactions.find((t) => t.id === txA?.id || t.originalTxId === txA?.id || String(t.note || '').includes(n));
                const vTxA = vA.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxB = vB.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                const vTxL = vBLive.txDetails.find((t) => t.id === txA?.id || t.originalTxId === txA?.id);
                if (ni === 0) {
                  assert(
                    (txA?.extensionTimestamps || []).length === ext1TsBeforeReq + 1 &&
                    (txB?.extensionTimestamps || []).length === ext1TsBeforeReq + 1,
                    `U10 [round ${round}]: Ext1 502 retry did not double extensionTimestamps (before=${ext1TsBeforeReq}, A=${(txA?.extensionTimestamps || []).length}, B=${(txB?.extensionTimestamps || []).length})`
                  );
                }
                assert(txA?.dueDate && txA.dueDate === txB?.dueDate && txA.dueDate === vTxA?.dueDate && txA.dueDate === vTxB?.dueDate && txA.dueDate === vTxL?.dueDate, `U10 [round ${round}]: dueDate synced across Server & Vault for ${n} (A=${txA?.dueDate}, B=${txB?.dueDate}, VA=${vTxA?.dueDate}, VB=${vTxB?.dueDate})`);
                assert(txA?.pendingExtension?.status !== 'PENDING' && txB?.pendingExtension?.status !== 'PENDING' && vTxA?.pendingExtension?.status !== 'PENDING' && vTxB?.pendingExtension?.status !== 'PENDING', `U10 [round ${round}]: ${n} lingering PENDING pendingExtension`);
                assert((txA?.pendingExtension?.status || null) === (txB?.pendingExtension?.status || null), `U10 [round ${round}]: ${n} pendingExtension status mismatch (A=${txA?.pendingExtension?.status}, B=${txB?.pendingExtension?.status})`);
                assert(extSig(txA) === extSig(txB) && extSig(txA) === extSig(vTxA) && extSig(txA) === extSig(vTxB) && extSig(txA) === extSig(vTxL), `U10 [round ${round}]: ${n} extensionHistory parity mismatch across Server/Vault`);
                assert(Math.abs(Number(txA?.remainingAmount ?? txA?.originalAmount) - 40) <= 0.01 && Math.abs(Number(txB?.remainingAmount ?? txB?.originalAmount) - 40) <= 0.01 && Math.abs(Number(vTxA?.remainingAmount ?? vTxA?.originalAmount) - 40) <= 0.01 && Math.abs(Number(vTxB?.remainingAmount ?? vTxB?.originalAmount) - 40) <= 0.01, `U10 [round ${round}]: ${n} amount untouched`);
                assert(domA.includes(n) && domB.includes(n) && domBLive.includes(n), `U10 [round ${round}]: ${n} missing in DOM`);
              }
              const sLocExt = s.body.transactions.find((t) => t.note === localExtNote);
              const vLocExt = vA.txDetails.find((t) => t.note === localExtNote);
              assert(sLocExt?.dueDate && sLocExt.dueDate !== origDueLoc && vLocExt?.dueDate === sLocExt.dueDate, `U10 [round ${round}]: local dated debt dueDate extended & synced in Vault`);
              const sDirExpExt = s.body.transactions.find((t) => t.note === dirExpExtNote);
              const vDirExpExt = vA.txDetails.find((t) => t.note === dirExpExtNote);
              assert(sDirExpExt?.dueDate && sDirExpExt.dueDate !== origDueExp && vDirExpExt?.dueDate === sDirExpExt.dueDate, `U10 [round ${round}]: dated direct EXPENSE dueDate extended & synced in Vault`);
              const sDirIncExt = s.body.transactions.find((t) => t.note === dirIncExtNote);
              const vDirIncExt = vA.txDetails.find((t) => t.note === dirIncExtNote);
              assert(sDirIncExt?.dueDate && sDirIncExt.dueDate !== origDueInc && vDirIncExt?.dueDate === sDirIncExt.dueDate, `U10 [round ${round}]: dated direct INCOME dueDate extended & synced in Vault`);
              const bilEA = s.body.transactions.find((t) => t.note === bilExpExtNote);
              const bilEB = sb.body.transactions.find((t) => t.id === bilEA?.id || t.originalTxId === bilEA?.id || String(t.note || '').includes(bilExpExtNote));
              const vBilEA = vA.txDetails.find((t) => t.id === bilEA?.id || t.originalTxId === bilEA?.id);
              const vBilEB = vB.txDetails.find((t) => t.id === bilEA?.id || t.originalTxId === bilEA?.id);
              const vBilEL = vBLive.txDetails.find((t) => t.id === bilEA?.id || t.originalTxId === bilEA?.id);
              assert(bilEA?.dueDate && bilEA.dueDate !== origDueBilExp && bilEA.dueDate === bilEB?.dueDate && bilEA.dueDate === vBilEA?.dueDate && bilEA.dueDate === vBilEB?.dueDate && bilEA.dueDate === vBilEL?.dueDate && extSig(bilEA) === extSig(bilEB) && extSig(bilEA) === extSig(vBilEA) && extSig(bilEA) === extSig(vBilEB), `U10 [round ${round}]: dated bilateral EXPENSE_REQ dueDate & history synced across Server/Vault`);
              const bilA = s.body.transactions.find((t) => t.note === bilIncExtNote);
              const bilB = sb.body.transactions.find((t) => t.id === bilA?.id || t.originalTxId === bilA?.id || String(t.note || '').includes(bilIncExtNote));
              const vBilA = vA.txDetails.find((t) => t.id === bilA?.id || t.originalTxId === bilA?.id);
              const vBilB = vB.txDetails.find((t) => t.id === bilA?.id || t.originalTxId === bilA?.id);
              const vBilL = vBLive.txDetails.find((t) => t.id === bilA?.id || t.originalTxId === bilA?.id);
              assert(bilA?.dueDate && bilA.dueDate !== origDueBilInc && bilA.dueDate === bilB?.dueDate && bilA.dueDate === vBilA?.dueDate && bilA.dueDate === vBilB?.dueDate && bilA.dueDate === vBilL?.dueDate && extSig(bilA) === extSig(bilB) && extSig(bilA) === extSig(vBilA) && extSig(bilA) === extSig(vBilB), `U10 [round ${round}]: dated bilateral INCOME_REQ dueDate & history synced across Server/Vault`);
            }, 'U10: 5 extensions + creditor direct extend + idempotency + 503 surgical rollback + local/bilateral EXPENSE/INCOME extensions stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u10RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u10RestoreInj;
                }
                if (round === 5) {
                  u10RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u10RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: allExtReqIds,
              // Alice: 5000 -200 (5 Ext) -25 (local dated debt) = 4775 (dated EXPENSE/INCOME do not move wallet until settled!)
              expectedWalletCash: 4775,
              expectedHeaderOwedToMe: 263, // 200 Bob + 25 Local + 20 BilIncExt + 18 DirIncExt
              expectedHeaderYouOwe: 37,   // 15 DirExpExt + 22 BilExpExt
              expectedContactsOwedToMe: 241, // Bob net (200 + 20 - 22 = 198) + Local (25) + عوائد نقدية (18)
              expectedContactsYouOwe: 15,   // 15 DirExpExt (مصاريف نقدية)
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 198 },
                { match: 'LocalExtU10', tab: 'LOCAL', expectedNet: 25 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: allExtReqIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5200,
                  expectedHeaderOwedToMe: 22,
                  expectedHeaderYouOwe: 220,
                  expectedContactsOwedToMe: 0,
                  expectedContactsYouOwe: 198,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -198 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: allExtReqIds,
                  requiredNotes: [...notes, bilExpExtNote, bilIncExtNote],
                  expectedWalletCash: 5200,
                  expectedHeaderOwedToMe: 22,
                  expectedHeaderYouOwe: 220,
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await bobLiveObj.context.close();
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
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            // 5 Direct debts (distinct amounts 20..24 = 110 total) for FIFO settle (`تصفية الحساب`)
            const fifoNotes = [`${uid}_Fifo1`, `${uid}_Fifo2`, `${uid}_Fifo3`, `${uid}_Fifo4`, `${uid}_Fifo5`];
            const fifoAmts = ['20', '21', '22', '23', '24'];
            for (let i = 0; i < fifoNotes.length; i++) {
              await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'FifoPeerU11', amount: fifoAmts[i], note: fifoNotes[i] });
            }
            // Partial repay $5 on ALL 5 direct debts (110 -> 85 total) via UI (direct single settle calls /api/transactions/settle-direct)
            for (let i = 0; i < fifoNotes.length; i++) {
              const fn = fifoNotes[i];
              const fCard = await ensureFeedCardExpanded(aliceObj.page, fn);
              await fCard.getByRole('button', { name: 'تأكيد السداد' }).click();
              const pModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await pModal.locator('input[type="number"]').fill('5');
              const injU11 = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/settle-direct', { status: 503 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => pModal.getByRole('button', { name: 'تأكيد السداد' }).click());
              } finally {
                if (injU11) {
                  assert(injU11.hits === 1, `U11: expected 1 injected 503 HTML hit on settle-direct, got ${injU11.hits}`);
                  await injU11.cleanup();
                }
              }
              await pModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              await aliceObj.page.waitForTimeout(80);
            }

            // Idempotency key check on Fifo1 settle-direct (replaying exact repaymentId does NOT double deduct or duplicate repaymentHistory)
            {
              const preFifoIdemp = await restoreLedger(alice);
              const f1Tx = preFifoIdemp.body.transactions.find((t) => t.note === fifoNotes[0]);
              const f1RepId = f1Tx?.repaymentHistory?.[0]?.repaymentId;
              assert(Boolean(f1RepId) && Math.abs(Number(f1Tx.remainingAmount) - 15) <= 0.01, `U11: Fifo1 partial repay persisted at 15 with repaymentId=${f1RepId}`);
              const f1Replay = await apiReq('/api/transactions/settle-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                settlements: [{ transactionId: f1Tx.id, debtAmount: 5, clientRepaymentId: f1RepId }],
              }, { token: alice.token, headers: { 'x-idempotency-key': f1RepId } });
              assert(f1Replay.status === 200, `U11: settle-direct idempotency replay returned 200 (got ${f1Replay.status})`);
              const postFifoIdemp = await restoreLedger(alice);
              const f1Post = postFifoIdemp.body.transactions.find((t) => t.id === f1Tx.id);
              assert(Math.abs(Number(f1Post.remainingAmount) - 15) <= 0.01 && (f1Post.repaymentHistory || []).length === 1 && Math.abs(Number(postFifoIdemp.body.walletCash) - Number(preFifoIdemp.body.walletCash)) <= 0.01, `U11: settle-direct replay caused zero duplicate repayment/cash delta (rem=${f1Post.remainingAmount}, hist=${(f1Post.repaymentHistory || []).length})`);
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

            // Unified Operation Queue test (`QueueDir` $60): two back-to-back partial settles ($15 + $20) + idempotency check + immediate amount edit ($60 -> $80 => rem=45)
            const queueDirNote = `${uid}_QueueDir`;
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'QueuePeerU11', amount: '60', note: queueDirNote });
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const qAmt of ['15', '20']) {
              const qCard = await ensureFeedCardExpanded(aliceObj.page, queueDirNote);
              await qCard.getByRole('button', { name: 'تأكيد السداد' }).click();
              const qModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await qModal.locator('input[type="number"]').fill(qAmt);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => qModal.getByRole('button', { name: 'تأكيد السداد' }).click());
              await qModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
            }
            // Immediate edit in unified queue right after consecutive settlements ($60 -> $80 => remaining $45)
            {
              const qCardEdit = await ensureFeedCardExpanded(aliceObj.page, queueDirNote);
              await qCardEdit.getByRole('button', { name: 'تعديل المعاملة' }).click();
              const qEditModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await qEditModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('80');
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => qEditModal.locator('button[type="submit"]').click());
              await qEditModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
            }
            const preQIdemp = await restoreLedger(alice);
            const qDirTx = preQIdemp.body.transactions.find((t) => t.note === queueDirNote);
            assert(Boolean(qDirTx?.id) && (qDirTx.repaymentHistory || []).length === 2 && Math.abs(Number(qDirTx.originalAmount) - 80) <= 0.01 && Math.abs(Number(qDirTx.remainingAmount) - 45) <= 0.01, `U11: unified queue back-to-back settles + modify left orig=80, rem=45, repLen=2 (got orig=${qDirTx?.originalAmount}, rem=${qDirTx?.remainingAmount}, hist=${(qDirTx?.repaymentHistory || []).length})`);
            const qFirstRepId = qDirTx.repaymentHistory[0]?.repaymentId;
            if (qFirstRepId) {
              const qReplay = await apiReq('/api/transactions/settle-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                settlements: [{ transactionId: qDirTx.id, debtAmount: 15, clientRepaymentId: qFirstRepId }],
              }, { token: alice.token, headers: { 'x-idempotency-key': qFirstRepId } });
              assert(qReplay.status === 200, `U11: QueueDir settle replay returned 200 (got ${qReplay.status})`);
              const qAfterRep = (await restoreLedger(alice)).body.transactions.find((t) => t.id === qDirTx.id);
              assert(Math.abs(Number(qAfterRep.remainingAmount) - 45) <= 0.01 && (qAfterRep.repaymentHistory || []).length === 2, `U11: QueueDir idempotency replay did not double repay`);
            }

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
            const preSettleSnapU11 = await restoreLedger(alice);

            await Promise.all([
              aliceObj.page.reload({ waitUntil: 'domcontentloaded' }),
              bobObj.page.reload({ waitUntil: 'domcontentloaded' }),
            ]);
            await Promise.all([
              waitForAuthenticatedShell(aliceObj.page),
              waitForAuthenticatedShell(bobObj.page),
            ]);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);

            const claimPlan = [
              { note: peerNotes[0], amt: '10', outcome: 'CONFIRM', testRollback: true, retryAccept502: true },
              { note: peerNotes[0], amt: '20', outcome: 'CONFIRM' },
              { note: peerNotes[1], amt: '10', outcome: 'CONFIRM', retryCreate502: true },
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
              const injCreate = step.retryCreate502 ? await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/transactions/create-online', { status: 502 }) : null;
              try {
                await triggerAndWaitApi(bobObj.page, '/api/transactions/create-online', () => m.getByRole('button', { name: 'طلب تأكيد السداد' }).click());
              } finally {
                if (injCreate) {
                  assert(injCreate.hits === 1, `U11: expected 1 injected 502 HTML hit on settlement claim create-online, got ${injCreate.hits}`);
                  await injCreate.cleanup();
                }
              }

              if (step.outcome === 'CANCEL') {
                const bCancClaim = bobObj.page.locator('main div.rounded-2xl', { has: bobObj.page.getByRole('button', { name: 'إلغاء الطلب' }) }).first();
                await bCancClaim.waitFor({ state: 'visible', timeout: 8000 });
                await bCancClaim.getByRole('button', { name: 'إلغاء الطلب' }).click();
                await confirmCancelTransactionModal(bobObj.page, { verifyInFlightUi: true });
              } else {
                if (step.testRollback) {
                  const sBanFail = aliceObj.page.locator('main div.rounded-2xl', { hasText: new RegExp(`${bob.user.name}|${bob.user.username}`) }).filter({ hasText: 'طلب منك سداد الدين' }).filter({ hasText: step.amt }).first();
                  await sBanFail.waitFor({ state: 'visible', timeout: 10000 });
                  const injRoll = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/respond-online', { status: 503, maxHits: 2 });
                  try {
                    await sBanFail.getByRole('button', { name: 'قبول', exact: true }).click();
                    const rollMod = aliceObj.page.locator('div.fixed.inset-0').last();
                    await rollMod.waitFor({ state: 'visible', timeout: 8000 });
                    const cbRoll = rollMod.locator('input[type="checkbox"]').first();
                    if ((await cbRoll.count()) > 0 && !(await cbRoll.isChecked())) await cbRoll.check();
                    await triggerAndWaitApi(aliceObj.page, '/api/transactions/respond-online', () => rollMod.getByRole('button', { name: 'الموافقة على الطلب' }).click(), { anyStatus: true });
                    await assertPoliteToast(aliceObj.page, 'U11 settlement CONFIRM 2-shot 503 rollback', { injector: injRoll, expectedHits: 2 });
                  } finally {
                    assert(injRoll.hits === 2, `U11: expected 2 injected 503 HTML hits on settlement CONFIRM rollback, got ${injRoll.hits}`);
                    await injRoll.cleanup();
                  }
                  const openRollMod = aliceObj.page.locator('div.fixed.inset-0').last();
                  if (await openRollMod.isVisible().catch(() => false)) {
                    await openRollMod.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
                    await openRollMod.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
                  }
                  await aliceObj.page.waitForTimeout(300);
                  const [srvRollA, vRollA] = await Promise.all([restoreLedger(alice), captureVaultSnapshot(aliceObj.page, alice.user.id)]);
                  const ps1SrvRoll = srvRollA.body.transactions.find((t) => t.id === peerTxIds[0] && t.subType !== 'SETTLEMENT');
                  const ps1VaultRoll = vRollA.txDetails.find((t) => t.id === peerTxIds[0] && t.subType !== 'SETTLEMENT');
                  const ps1SrvRem = Number(ps1SrvRoll?.remainingAmount ?? ps1SrvRoll?.originalAmount ?? 0);
                  const ps1VaultRem = Number(ps1VaultRoll?.remainingAmount ?? ps1VaultRoll?.originalAmount ?? 0);
                  assert(Math.abs(Number(srvRollA.body.walletCash) - 4805) <= 0.02 && Math.abs(ps1SrvRem - 30) <= 0.01 && Math.abs(ps1VaultRem - 30) <= 0.01 && ps1SrvRoll?.settled === false && Math.abs(Number(vRollA.cash) - 4805) <= 0.02, `U11: settlement 2-shot 503 rollback kept wallet=4805 and PS1=30 across Server & Vault (srvCash=${srvRollA.body.walletCash}, vaultCash=${vRollA.cash}, ps1Srv=${ps1SrvRem}/${ps1SrvRoll?.settled}, ps1Vault=${ps1VaultRem}/${ps1VaultRoll?.settled})`);
                }
                const sBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: new RegExp(`${bob.user.name}|${bob.user.username}`) }).filter({ hasText: 'طلب منك سداد الدين' }).filter({ hasText: step.amt }).first();
                await sBan.waitFor({ state: 'visible', timeout: 10000 });
                const injAcc502 = step.retryAccept502 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/respond-online', { status: 502 }) : null;
                try {
                  await sBan.getByRole('button', { name: step.outcome === 'CONFIRM' ? 'قبول' : 'رفض', exact: true }).click();
                  await confirmVerificationModal(aliceObj.page, step.outcome);
                } finally {
                  if (injAcc502) {
                    assert(injAcc502.hits === 1, `U11: expected 1 injected 502 HTML hit on settlement CONFIRM, got ${injAcc502.hits}`);
                    await injAcc502.cleanup();
                  }
                }
                // Wait for Bob's live poll to clear the resolved outgoing settlement claim before sending the next claim
                await bobObj.page.waitForFunction(
                  () => !Array.from(document.querySelectorAll('main button')).some((b) => (b.textContent || '').includes('إلغاء الطلب')),
                  null,
                  { timeout: 10000 }
                );
              }
              await bobObj.page.waitForTimeout(100);
            }

            // Idempotency check on settled bilateral PS1 repaymentId + duplicate CONFIRM safety
            {
              const ps1Pre = (await restoreLedger(alice)).body.transactions.find((t) => t.id === peerTxIds[0] && t.subType !== 'SETTLEMENT');
              const ps1RepId = ps1Pre?.repaymentHistory?.[0]?.repaymentId;
              assert((ps1Pre?.repaymentHistory || []).length === 2, `U11: PS1 has 2 repaymentHistory entries before idemp check (got ${(ps1Pre?.repaymentHistory || []).length})`);
              if (ps1RepId) {
                const prRep = await apiReq('/api/transactions/partial-repayment', 'POST', {
                  debtTransactionId: peerTxIds[0], transactionId: peerTxIds[0], paymentAmount: 10, currency: 'USD',
                  actorUsername: alice.user.username, counterpartyUsername: bob.user.username, clientRepaymentId: ps1RepId,
                }, { token: alice.token, headers: { 'x-idempotency-key': ps1RepId } });
                assert(prRep.status === 200, `U11: PS1 partial-repayment idempotent replay returned 200 (got ${prRep.status})`);
                const ps1Post = (await restoreLedger(alice)).body.transactions.find((t) => t.id === peerTxIds[0] && t.subType !== 'SETTLEMENT');
                assert((ps1Post?.repaymentHistory || []).length === 2 && ps1Post?.settled === true, `U11: PS1 replay did not duplicate repaymentHistory`);
              }
            }

            await bobLiveObj.page.waitForFunction(
              (notesArr) => notesArr.every((n) => (document.body?.textContent || '').includes(n)),
              peerNotes,
              { timeout: 15000 }
            ).catch(() => {});

            // Expected Alice cash: 5000 - 110 (fifo) + 110 (fifo settled) - 60 (QueueDir) + 35 (QueueDir settles) - 20 (QueueDir edit 60->80) - 150 (5*30) + 60 (2*30 settled) = 4865!
            // Expected Alice owed: 45 (QueueDir) + 90 (PS3..PS5) = 135!
            let u11RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u11RestoreInj) {
                assert(u11RestoreInj.hits === 1, `U11 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u11RestoreInj.hits}`);
                u11RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              await Promise.all([
                aliceObj.page.getByText(peerNotes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobObj.page.getByText(peerNotes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobLiveObj.page.getByText(peerNotes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
              ]);
              const [s, sb, vA, vB, vBLive, domA, domB, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              for (const dt of [domA, domB, domBLive]) {
                assert(!/طلب منك سداد الدين|طلب منك الموافقة على سداد الدين/.test(dt), `U11 [round ${round}]: lingering pending settlement banner in DOM`);
              }
              for (const fn of fifoNotes) {
                const fMatches = s.body.transactions.filter((t) => t.note === fn);
                const vf = vA.txDetails.find((t) => t.note === fn);
                assert(fMatches.length === 1 && fMatches[0]?.settled === true && Math.abs(Number(fMatches[0]?.remainingAmount ?? 0)) <= 0.01 && vf?.settled === true, `U11 [round ${round}]: FIFO ${fn} single & settled in Server+Vault (count=${fMatches.length})`);
              }
              const qSrv = s.body.transactions.filter((t) => t.note === queueDirNote);
              const qVault = vA.txDetails.find((t) => t.note === queueDirNote);
              assert(
                qSrv.length === 1 &&
                Math.abs(Number(qSrv[0].originalAmount) - 80) <= 0.01 &&
                Math.abs(Number(qSrv[0].remainingAmount) - 45) <= 0.01 &&
                (qSrv[0].repaymentHistory || []).length === 2 &&
                (qSrv[0].amountModificationHistory || []).length >= 1 &&
                Math.abs(Number(qVault?.originalAmount) - 80) <= 0.01 &&
                Math.abs(Number(qVault?.remainingAmount) - 45) <= 0.01 &&
                (qVault?.repaymentHistory || []).length === 2,
                `U11 [round ${round}]: QueueDir unified-queue state parity (orig=${qSrv[0]?.originalAmount}, rem=${qSrv[0]?.remainingAmount}, rep=${(qSrv[0]?.repaymentHistory || []).length})`
              );
              const qCardDom = aliceObj.page.locator('main div.rounded-2xl', { hasText: queueDirNote }).first();
              await qCardDom.waitFor({ state: 'visible', timeout: 8000 });
              const qCardTxt = await qCardDom.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
              assert(qCardTxt.includes('45') && qCardTxt.includes('80'), `U11 [round ${round}]: Alice DOM QueueDir shows 80/45 (got: ${qCardTxt})`);

              const repSig = (tx) => JSON.stringify((tx?.repaymentHistory || []).map((r) => [r.repaymentId || '', round2(Number(r.amount || 0))]));
              const isNonSettleU11 = (t, tid) =>
                (t.id === tid || t.originalTxId === tid) &&
                t.subType !== 'SETTLEMENT' &&
                t.subType !== 'FULL_SETTLEMENT' &&
                !String(t.id || '').startsWith('tx-settle-') &&
                !t.debtTransactionId;
              for (let idx = 0; idx < 2; idx++) {
                const txA = s.body.transactions.find((t) => isNonSettleU11(t, peerTxIds[idx]));
                const txB = sb.body.transactions.find((t) => isNonSettleU11(t, peerTxIds[idx]));
                const vTxA = vA.txDetails.find((t) => isNonSettleU11(t, peerTxIds[idx]));
                const vTxB = vB.txDetails.find((t) => isNonSettleU11(t, peerTxIds[idx]));
                const vTxL = vBLive.txDetails.find((t) => isNonSettleU11(t, peerTxIds[idx]));
                assert(txA?.settled === true && txB?.settled === true && vTxA?.settled === true && vTxB?.settled === true && vTxL?.settled === true, `U11 [round ${round}]: ${peerNotes[idx]} settled across Server & all 3 Vaults`);
                assert((txA?.repaymentHistory || []).length === 2 && repSig(txA) === repSig(txB) && repSig(txA) === repSig(vTxA) && repSig(txA) === repSig(vTxB) && repSig(txA) === repSig(vTxL), `U11 [round ${round}]: ${peerNotes[idx]} repaymentHistory parity across Server & Vaults`);
              }
              for (let idx = 2; idx <= 4; idx++) {
                const unNote = peerNotes[idx];
                const unTid = peerTxIds[idx];
                const txA = s.body.transactions.find((t) => isNonSettleU11(t, unTid));
                const txB = sb.body.transactions.find((t) => isNonSettleU11(t, unTid));
                const vTxA = vA.txDetails.find((t) => isNonSettleU11(t, unTid));
                const vTxB = vB.txDetails.find((t) => isNonSettleU11(t, unTid));
                const vTxL = vBLive.txDetails.find((t) => isNonSettleU11(t, unTid));
                assert(!txA?.settled && Math.abs(Number(txA?.remainingAmount ?? txA?.originalAmount) - 30) <= 0.01 && !txA?.pendingSettlement, `U11 [round ${round}] Alice: rejected/cancelled claim did not alter ${unNote}`);
                assert(!txB?.settled && Math.abs(Number(txB?.remainingAmount ?? txB?.originalAmount) - 30) <= 0.01 && !txB?.pendingSettlement, `U11 [round ${round}] Bob: rejected/cancelled claim did not alter ${unNote}`);
                assert(Math.abs(Number(vTxA?.remainingAmount ?? vTxA?.originalAmount) - 30) <= 0.01 && Math.abs(Number(vTxB?.remainingAmount ?? vTxB?.originalAmount) - 30) <= 0.01 && Math.abs(Number(vTxL?.remainingAmount ?? vTxL?.originalAmount) - 30) <= 0.01, `U11 [round ${round}] Vaults: ${unNote} stayed 30`);
              }
            }, 'U11: 5 partial+FIFO settles + unified queue + idempotency + 503 rollback + partial-then-full settlement claims stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u11RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u11RestoreInj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await apiReq('/api/sync/backup', 'POST', {
                    userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                    walletCash: 4805,
                    transactions: (preSettleSnapU11.body?.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
                    clientUpdatedAt: staleIso,
                  }, { token: alice.token, bypassCooldown: true });
                }
                if (round === 5) {
                  u11RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u11RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: [...peerTxIds, qDirTx.id],
              expectedWalletCash: 4865,
              expectedHeaderOwedToMe: 135,
              expectedHeaderYouOwe: 0,
              expectedContactsOwedToMe: 135,
              expectedContactsYouOwe: 0,
              expectedPeerBalances: [
                { match: 'FifoPeerU11', tab: 'LOCAL', expectedNet: 0 },
                { match: 'QueuePeerU11', tab: 'LOCAL', expectedNet: 45 },
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 90 },
              ],
              staleBackupAttempt: { walletCash: 4805, transactions: preSettleSnapU11.body?.transactions || [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: peerTxIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: 5090,
                  expectedHeaderOwedToMe: 0,
                  expectedHeaderYouOwe: 90,
                  expectedContactsOwedToMe: 0,
                  expectedContactsYouOwe: 90,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -90 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: peerTxIds,
                  requiredNotes: peerNotes,
                  expectedWalletCash: 5090,
                  expectedHeaderOwedToMe: 0,
                  expectedHeaderYouOwe: 90,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -90 },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await bobLiveObj.context.close();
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
            await apiReq('/api/test/backdate-pending-request', 'POST', {
              transactionId: tid,
              hoursAgo: 25,
              targetKind: 'CONFIRMED',
            });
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

          const preWaiveSnapU12 = await restoreLedger(alice);
          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            // 2-shot 503 HTML surgical rollback test on Creditor Waiver (`partial-repayment` isCreditorWaiver=true) on W1 -> polite toast + Vault & Server preserved at 40
            {
              const cardRoll = await ensureFeedCardExpanded(aliceObj.page, notes[0]);
              await cardRoll.getByRole('button', { name: 'تنازل' }).click();
              const wmRoll = aliceObj.page.locator('div.fixed.inset-0').last();
              await wmRoll.locator('input[type="number"], input[inputmode="decimal"]').first().fill('10');
              const injWaiveRoll = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/partial-repayment', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => wmRoll.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U12 partial-repayment waiver 2-shot 503 rollback', { injector: injWaiveRoll, expectedHits: 2 });
              } finally {
                assert(injWaiveRoll.hits === 2, `U12: expected 2 injected 503 HTML hits on waiver rollback, got ${injWaiveRoll.hits}`);
                await injWaiveRoll.cleanup();
              }
              if (await wmRoll.isVisible().catch(() => false)) {
                await wmRoll.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
                await wmRoll.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
              }
              await aliceObj.page.waitForTimeout(300);
              const [srvW1Roll, vW1Roll] = await Promise.all([restoreLedger(alice), captureVaultSnapshot(aliceObj.page, alice.user.id)]);
              const w1S = srvW1Roll.body.transactions.find((t) => t.id === txIds[0] && t.subType !== 'SETTLEMENT');
              const w1V = vW1Roll.txDetails.find((t) => t.id === txIds[0] && t.subType !== 'SETTLEMENT');
              assert(Math.abs(Number(w1S?.remainingAmount ?? w1S?.originalAmount) - 40) <= 0.01 && Math.abs(Number(w1V?.remainingAmount ?? w1V?.originalAmount) - 40) <= 0.01 && Math.abs(Number(srvW1Roll.body.walletCash) - 4850) <= 0.02, `U12: waiver 2-shot 503 rollback kept W1=40 & cash=4850 across Server & Vault`);
            }

            // Waive $10 on all 5 (40 -> 30 each; total 150) + send 5 reminders
            // Layer 502 HTML transient error on W1 partial-repayment, 2-shot 503 HTML persistent-error polite UI test on W2 reminder, and 1-shot 503 HTML on W1 reminder
            for (let i = 0; i < notes.length; i++) {
              const n = notes[i];
              const card = await ensureFeedCardExpanded(aliceObj.page, n);
              await card.getByRole('button', { name: 'تنازل' }).click();
              const wm = aliceObj.page.locator('div.fixed.inset-0').last();
              await wm.locator('input[type="number"], input[inputmode="decimal"]').first().fill('10');
              const injWaive = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/partial-repayment', { status: 502 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => wm.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());
              } finally {
                if (injWaive) {
                  assert(injWaive.hits === 1, `U12: expected 1 injected 502 HTML hit on partial-repayment W1, got ${injWaive.hits}`);
                  await injWaive.cleanup();
                }
              }
              await aliceObj.page.waitForTimeout(80);

              const rCard = await ensureFeedCardExpanded(aliceObj.page, n);
              if (i === 1) {
                // 2-shot 503 HTML triggers initial attempt + automatic 1x retry both failing -> polite Arabic message + no raw HTML in DOM + button re-enabled -> then clean retry succeeds
                const injRem2 = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/send-debt-reminder', { status: 503, maxHits: 2 });
                try {
                  await rCard.getByRole('button', { name: 'تذكير' }).click();
                  await aliceObj.page.waitForFunction(
                    () => /الخدمة مشغولة|تعذر إرسال التذكير|حاول مرة أخرى|خادم|غير متاح/i.test(document.body?.textContent || ''),
                    null,
                    { timeout: 6000 }
                  );
                  const errBody = await aliceObj.page.evaluate(() => document.body?.textContent || '');
                  assert(!errBody.includes('<html') && !errBody.includes('Bad Gateway') && !errBody.includes('Service Unavailable'), 'U12: raw HTML leaked into UI on 503 failure');
                  assert(injRem2.hits === 2, `U12: expected 2 injected 503 HTML hits (initial+retry) on W2 reminder, got ${injRem2.hits}`);
                } finally {
                  await injRem2.cleanup();
                }
                assert(!(await rCard.getByRole('button', { name: 'تذكير' }).isDisabled()), 'U12: W2 reminder button remained enabled after transient 503 failure');
                await aliceObj.page.waitForTimeout(1100);
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/send-debt-reminder', () => rCard.getByRole('button', { name: 'تذكير' }).click());
              } else {
                const injRem1 = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/send-debt-reminder', { status: 503 }) : null;
                try {
                  await triggerAndWaitApi(aliceObj.page, '/api/transactions/send-debt-reminder', () => rCard.getByRole('button', { name: 'تذكير' }).click());
                } finally {
                  if (injRem1) {
                    assert(injRem1.hits === 1, `U12: expected 1 injected 503 HTML hit on send-debt-reminder W1, got ${injRem1.hits}`);
                    await injRem1.cleanup();
                  }
                }
              }
              await rCard.getByRole('button', { name: 'تذكير' }).waitFor({ state: 'visible', timeout: 4000 });
              assert(await rCard.getByRole('button', { name: 'تذكير' }).isDisabled(), `U12: reminder button disabled immediately after sending on ${n}`);
              await aliceObj.page.waitForTimeout(80);
            }
            const w1Srv = (await restoreLedger(alice)).body?.transactions?.find((t) => (t.id === txIds[0] || String(t.note || '').startsWith(notes[0])) && t.subType !== 'SETTLEMENT');
            assert(Boolean(w1Srv?.id), `U12: found server tx for ${notes[0]}`);
            // Idempotency key check on W1 waiver (`clientRepaymentId` + `x-idempotency-key`) -> zero double reduction
            {
              const w1RepId = w1Srv.repaymentHistory?.[0]?.repaymentId;
              assert(Boolean(w1RepId) && Math.abs(Number(w1Srv.remainingAmount) - 30) <= 0.01, `U12: W1 has waiver repaymentId=${w1RepId} & rem=30`);
              const w1Replay = await apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: w1Srv.id, transactionId: w1Srv.id, paymentAmount: 10, currency: 'USD',
                isCreditorWaiver: true, actorUsername: alice.user.username, counterpartyUsername: bob.user.username, clientRepaymentId: w1RepId,
              }, { token: alice.token, headers: { 'x-idempotency-key': w1RepId } });
              assert(w1Replay.status === 200, `U12: W1 waiver idempotent replay returned 200 (got ${w1Replay.status})`);
              const w1PostIdemp = (await restoreLedger(alice)).body.transactions.find((t) => t.id === w1Srv.id && t.subType !== 'SETTLEMENT');
              assert(Math.abs(Number(w1PostIdemp.remainingAmount) - 30) <= 0.01 && (w1PostIdemp.repaymentHistory || []).length === (w1Srv.repaymentHistory || []).length, `U12: W1 waiver replay did not double reduce`);
            }
            const repRemRes = await apiReq('/api/transactions/send-debt-reminder', 'POST', {
              transactionId: w1Srv.id, senderUsername: alice.user.username, targetUsername: bob.user.username, amount: 30, currency: 'USD',
            }, { token: alice.token });
            assert(repRemRes.status === 429, `U12: repeat reminder blocked by cooldown with 429 (got ${repRemRes.status})`);

            // 3-reminder cap removed: bypassing 24h cooldown allows 2nd, 3rd, and 4th+ reminders, while UI stays disabled under 24h cooldown!
            for (const remNum of [2, 3, 4]) {
              const remExh = await apiReq('/api/transactions/send-debt-reminder', 'POST', {
                transactionId: w1Srv.id, senderUsername: alice.user.username, targetUsername: bob.user.username, amount: 30, currency: 'USD',
              }, { token: alice.token, bypassCooldown: true });
              assert(remExh.status === 200, `U12: reminder #${remNum} succeeded without 3-limit cap (got ${remExh.status})`);
            }
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const r1MaxCard = await ensureFeedCardExpanded(aliceObj.page, notes[0]);
            assert(await r1MaxCard.getByRole('button', { name: 'تذكير' }).isDisabled(), 'U12: reminder button remains disabled during 24h cooldown after 4 reminders');

            // Bilateral Netting (`تصفية المقاصة`): 2-shot 503 surgical rollback -> 150 vs 50 -> 100 owed to Alice! Zero fake cash! + 1-shot 502 retry + idempotency key replay
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const bCard = aliceObj.page.locator('div.rounded-2xl', { hasText: bob.user.username }).first();
            await bCard.waitFor({ state: 'visible', timeout: 8000 });
            if ((await bCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) await bCard.locator('h4').first().click();
            await bCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
            const nmRoll = aliceObj.page.locator('div.fixed.inset-0').last();
            const injNetRoll = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/debts/netting', { status: 503, maxHits: 2 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/debts/netting', () => nmRoll.getByRole('button', { name: /إجراء المقاصة/ }).click(), { anyStatus: true });
              await assertPoliteToast(aliceObj.page, 'U12 netting 2-shot 503 surgical rollback', { injector: injNetRoll, expectedHits: 2 });
            } finally {
              assert(injNetRoll.hits === 2, `U12: expected 2 injected 503 HTML hits on netting rollback, got ${injNetRoll.hits}`);
              await injNetRoll.cleanup();
            }
            if (await nmRoll.isVisible().catch(() => false)) {
              await nmRoll.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
              await nmRoll.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            }
            await aliceObj.page.waitForTimeout(300);
            const [srvNetRoll, vNetRoll] = await Promise.all([restoreLedger(alice), captureVaultSnapshot(aliceObj.page, alice.user.id)]);
            const oppRollS = srvNetRoll.body.transactions.find((t) => t.id === oppId || t.originalTxId === oppId);
            const oppRollV = vNetRoll.txDetails.find((t) => t.id === oppId || t.originalTxId === oppId);
            assert(oppRollS?.settled === false && oppRollV?.settled === false, `U12: netting 2-shot 503 rollback kept Opp50 unsettled across Server & Vault`);

            if ((await bCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) await bCard.locator('h4').first().click();
            await bCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
            const nm = aliceObj.page.locator('div.fixed.inset-0').last();
            let capturedNetKey = '';
            const onNetReq = (req) => {
              if (req.url().includes('/api/debts/netting')) {
                const hdrs = req.headers();
                if (hdrs['x-idempotency-key']) capturedNetKey = hdrs['x-idempotency-key'];
              }
            };
            aliceObj.page.on('request', onNetReq);
            const injNet = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/debts/netting', { status: 502 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/debts/netting', () => nm.getByRole('button', { name: /إجراء المقاصة/ }).click());
            } finally {
              aliceObj.page.off('request', onNetReq);
              assert(injNet.hits === 1, `U12: expected 1 injected 502 HTML hit on /api/debts/netting, got ${injNet.hits}`);
              await injNet.cleanup();
            }
            if (capturedNetKey) {
              const netReplay = await apiReq('/api/debts/netting', 'POST', {
                userA: alice.user.username, userB: bob.user.username, currency: 'USD', mode: 'ONLINE',
                debtTransactionIds: [oppId, ...txIds], clientNettingId: capturedNetKey,
              }, { token: alice.token, headers: { 'x-idempotency-key': capturedNetKey } });
              assert(netReplay.status === 200 && netReplay.body?.isIdempotentReplay === true, `U12: netting idempotency replay expected 200+isIdempotentReplay (got ${netReplay.status}, replay=${netReplay.body?.isIdempotentReplay})`);
            }

            // Verify notifications ONLY on Bob (debtor), zero fake cash on either side (Alice=5000-200+50=4850, Bob=5000+200-50=5150)
            const [aNotifs, bNotifs] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            assert(bNotifs.filter((n) => n.type === 'DEBT_REDUCED').length >= 5, 'U12: Bob received 5 DEBT_REDUCED notifs');
            // Server collapses repeated DEBT_REMINDER_RECEIVED notifications per transactionId (1 latest reminder notif per each of the 5 debts)
            assert(bNotifs.filter((n) => n.type === 'DEBT_REMINDER_RECEIVED').length >= 5, 'U12: Bob received reminder notifications for all 5 debts');
            assert(!aNotifs.some((n) => n.type === 'DEBT_REDUCED' || n.type === 'DEBT_REMINDER_RECEIVED'), 'U12: Alice got 0 debtor-only notifs');
            await bobLiveObj.page.waitForTimeout(1600);

            let u12P1Inj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u12P1Inj) {
                assert(u12P1Inj.hits === 1, `U12 P1 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u12P1Inj.hits}`);
                u12P1Inj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              await Promise.all([
                aliceObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
                bobLiveObj.page.getByText(notes[0]).first().waitFor({ state: 'visible', timeout: 8000 }),
              ]);
              const [b, sA, sB, vA, vB, vBLive] = await Promise.all([
                getDisplayedHeaderBalances(aliceObj.page),
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
              ]);
              assert(Math.abs(b.owedToYou - 100) <= 0.1 && Math.abs(b.youOwe) <= 0.1, `U12 [round ${round}]: post-netting owed=${b.owedToYou}, iOwe=${b.youOwe}`);
              const w1PostA = (sA.body?.transactions || []).find((t) => (t.id === w1Srv.id || t.note === notes[0]) && t.subType !== 'SETTLEMENT');
              const w1PostB = (sB.body?.transactions || []).find((t) => (t.id === w1Srv.id || t.originalTxId === w1Srv.id) && t.subType !== 'SETTLEMENT');
              const w2PostA = (sA.body?.transactions || []).find((t) => (t.id === txIds[1] || t.note === notes[1]) && t.subType !== 'SETTLEMENT');
              const w2PostB = (sB.body?.transactions || []).find((t) => (t.id === txIds[1] || t.originalTxId === txIds[1]) && t.subType !== 'SETTLEMENT');
              assert((w1PostA?.reminderCount || 0) === 4, `U12 [round ${round}]: reminderCount=4 persisted on ${notes[0]} (got ${w1PostA?.reminderCount})`);
              assert(w1PostA?.settled === true && w1PostB?.settled === true && Math.abs(Number(w1PostA?.remainingAmount ?? 0)) <= 0.01 && Math.abs(Number(w1PostB?.remainingAmount ?? 0)) <= 0.01, `U12 [round ${round}]: W1 FIFO-settled by 50 netting both sides (A=${w1PostA?.remainingAmount}, B=${w1PostB?.remainingAmount})`);
              assert(Math.abs(Number(w2PostA?.remainingAmount ?? 0) - 10) <= 0.01 && Math.abs(Number(w2PostB?.remainingAmount ?? 0) - 10) <= 0.01, `U12 [round ${round}]: W2 remaining=10 after 10 waiver + 20 FIFO netting both sides (A=${w2PostA?.remainingAmount}, B=${w2PostB?.remainingAmount})`);
              const repSig = (tx) => JSON.stringify((tx?.repaymentHistory || []).map((r) => [r.repaymentId || '', round2(Number(r.amount || 0))]));
              let sumRemA = 0;
              let sumRemB = 0;
              for (const tid of txIds) {
                const tA = (sA.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
                const tB = (sB.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
                const vTA = vA.txDetails.find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
                const vTB = vB.txDetails.find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
                const vTL = vBLive.txDetails.find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
                const rA = Number(tA?.remainingAmount ?? 0);
                const rB = Number(tB?.remainingAmount ?? 0);
                sumRemA += rA;
                sumRemB += rB;
                assert(Math.abs(rA - rB) <= 0.01 && Math.abs(rA - Number(vTA?.remainingAmount ?? 0)) <= 0.01 && Math.abs(rA - Number(vTB?.remainingAmount ?? 0)) <= 0.01 && Math.abs(rA - Number(vTL?.remainingAmount ?? 0)) <= 0.01, `U12 [round ${round}]: ${tid} remaining parity across Server & Vaults`);
                assert(Boolean(tA?.settled) === Boolean(tB?.settled) && Boolean(tA?.settled) === Boolean(vTA?.settled) && Boolean(tA?.settled) === Boolean(vTB?.settled) && Boolean(tA?.settled) === Boolean(vTL?.settled), `U12 [round ${round}]: ${tid} settled parity across Server & Vaults`);
                assert(repSig(tA) === repSig(tB) && repSig(tA) === repSig(vTA) && repSig(tA) === repSig(vTB) && repSig(tA) === repSig(vTL), `U12 [round ${round}]: ${tid} repaymentHistory parity across Server & Vaults`);
              }
              assert(Math.abs(sumRemA - 100) <= 0.02 && Math.abs(sumRemB - 100) <= 0.02, `U12 [round ${round}]: post-netting W1..W5 sum=100 (A=${sumRemA}, B=${sumRemB})`);
              const oppA = (sA.body?.transactions || []).find((t) => (t.id === oppId || t.originalTxId === oppId) && t.subType !== 'SETTLEMENT');
              const oppB = (sB.body?.transactions || []).find((t) => (t.id === oppId || t.originalTxId === oppId) && t.subType !== 'SETTLEMENT');
              const vOppA = vA.txDetails.find((t) => (t.id === oppId || t.originalTxId === oppId) && t.subType !== 'SETTLEMENT');
              const vOppB = vB.txDetails.find((t) => (t.id === oppId || t.originalTxId === oppId) && t.subType !== 'SETTLEMENT');
              const vOppL = vBLive.txDetails.find((t) => (t.id === oppId || t.originalTxId === oppId) && t.subType !== 'SETTLEMENT');
              assert(oppA?.settled === true && oppB?.settled === true && vOppA?.settled === true && vOppB?.settled === true && vOppL?.settled === true, `U12 [round ${round}]: Opp50 settled across Server & all 3 Vaults`);
            }, 'U12: 5 waivers + 5+3 reminders + netting + idempotency + 503 rollback stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u12P1Inj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u12P1Inj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await apiReq('/api/sync/backup', 'POST', {
                    userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                    walletCash: 5000,
                    transactions: (preWaiveSnapU12.body?.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
                    clientUpdatedAt: staleIso,
                  }, { token: alice.token, bypassCooldown: true });
                }
                if (round === 5) {
                  u12P1Inj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u12P1Inj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: [...txIds, oppId],
              expectedWalletCash: 4850,
              expectedOwedToMe: 100,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 100 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: preWaiveSnapU12.body?.transactions || [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: [...txIds, oppId],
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
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: [...txIds, oppId],
                  requiredNotes: [...notes, `${uid}_Opp50`],
                  expectedWalletCash: 5150,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 100,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -100 },
                  ],
                },
              ],
            });

            // Phase 2 of U12: Equal-offset netting (100 vs 100) triggered from BOB's UI -> both sides settled (0), zero fake cash!
            const eqId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
              transaction: { id: eqId, contactName: `@${alice.user.username}`, signedAmount: -100, originalAmount: 100, remainingAmount: 100, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Eq100` },
            }, { token: bob.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: eqId,
            }, { token: alice.token });

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /الأشخاص والأرصدة/);
            await bobObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const aCardOnBob = bobObj.page.locator('div.rounded-2xl', { hasText: alice.user.username }).first();
            await aCardOnBob.waitFor({ state: 'visible', timeout: 8000 });
            if ((await aCardOnBob.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) await aCardOnBob.locator('h4').first().click();
            await aCardOnBob.getByRole('button', { name: 'تصفية المقاصة' }).click();
            const nmBob = bobObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(bobObj.page, '/api/debts/netting', () => nmBob.getByRole('button', { name: /إجراء المقاصة/ }).click());
            await aliceObj.page.waitForTimeout(1800);
            await bobLiveObj.page.waitForTimeout(1800);

            let u12P2Inj = null;
            await verifyDeepBatch15s(bobObj.page, async (round) => {
              if ((round === 2 || round === 5) && u12P2Inj) {
                assert(u12P2Inj.hits === 1, `U12 P2 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u12P2Inj.hits}`);
                u12P2Inj = null;
              }
              const [sA, sB, vA, vB, vBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
              ]);
              for (const sid of [...txIds, oppId, eqId]) {
                const tA = (sA.body?.transactions || []).find((t) => (t.id === sid || t.originalTxId === sid) && t.subType !== 'SETTLEMENT');
                const tB = (sB.body?.transactions || []).find((t) => (t.id === sid || t.originalTxId === sid) && t.subType !== 'SETTLEMENT');
                const vTA = vA.txDetails.find((t) => (t.id === sid || t.originalTxId === sid) && t.subType !== 'SETTLEMENT');
                const vTB = vB.txDetails.find((t) => (t.id === sid || t.originalTxId === sid) && t.subType !== 'SETTLEMENT');
                const vTL = vBLive.txDetails.find((t) => (t.id === sid || t.originalTxId === sid) && t.subType !== 'SETTLEMENT');
                assert(tA?.settled === true && tB?.settled === true && vTA?.settled === true && vTB?.settled === true && vTL?.settled === true && Math.abs(Number(tA?.remainingAmount ?? 0)) <= 0.01 && Math.abs(Number(tB?.remainingAmount ?? 0)) <= 0.01, `U12 P2 [round ${round}]: ${sid} fully settled across Server & all 3 Vaults`);
              }
            }, 'U12 Phase 2: Bob-triggered equal-offset (100 vs 100) netting -> مسوّى (0) both sides across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u12P2Inj = await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/sync/restore', { status: 503 });
                  return u12P2Inj;
                }
                if (round === 5) {
                  u12P2Inj = await injectOnceHtmlTransientError(bobObj.page, bobObj.controller, '/api/sync/restore', { status: 502 });
                  return u12P2Inj;
                }
                return null;
              },
              auth: bob,
              requiredTxIds: [...txIds, oppId, eqId],
              expectedWalletCash: 5050,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 5150, transactions: [] },
              counterparties: [
                {
                  auth: alice,
                  requiredTxIds: [...txIds, oppId, eqId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 4950,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceObj.page,
                  auth: alice,
                  requiredTxIds: [...txIds, oppId, eqId],
                  requiredNotes: [...notes, `${uid}_Eq100`],
                  expectedWalletCash: 4950,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: [...txIds, oppId, eqId],
                  requiredNotes: [...notes, `${uid}_Eq100`],
                  expectedWalletCash: 5050,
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
            await bobLiveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 13: Batch 5 Multi-Currency & FX (FIXED vs FLOATING, USD/EUR/SAR/LBP) -> 15s
      // =======================================================================
      {
        id: 'U13',
        mutatesGlobalFx: true,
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
            // Add bilateral EUR floating + fixed pair AND dated EXPENSE_REQ + dated INCOME_REQ for mixed netting test!
            const bilIdA = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: bilIdA, contactName: `@${bob.user.username}`, signedAmount: -42, originalAmount: 42, remainingAmount: 42, originalCurrency: 'EUR', settlementRateType: 'FLOATING_MARKET_RATE', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilEurA` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: bilIdA,
            }, { token: bob.token });
            const bilFixIdA = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: bilFixIdA, contactName: `@${bob.user.username}`, signedAmount: -46, originalAmount: 46, remainingAmount: 46, originalCurrency: 'EUR', settlementRateType: 'FIXED_AT_CREATION', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilEurFix` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: bilFixIdA,
            }, { token: bob.token });
            const bilIdB = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
              transaction: { id: bilIdB, contactName: `@${alice.user.username}`, signedAmount: -46, originalAmount: 46, remainingAmount: 46, originalCurrency: 'EUR', settlementRateType: 'FLOATING_MARKET_RATE', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilEurB` },
            }, { token: bob.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: bilIdB,
            }, { token: alice.token });
            // Add confirmed bilateral dated EXPENSE_REQ ($21 USD, Alice owes Bob) & dated INCOME_REQ ($10 USD, Bob owes Alice)
            const datedExpId = `tx-${crypto.randomUUID()}`;
            const datedIncId = `tx-${crypto.randomUUID()}`;
            const datedDueIso = new Date(Date.now() + 7 * 86400000).toISOString();
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: datedExpId, contactName: `@${bob.user.username}`, signedAmount: -21, originalAmount: 21, remainingAmount: 21, originalCurrency: 'USD', category: 'Other', flowType: 'EXPENSE', isRequestCashflow: true, isDirectCashflow: false, requestCashflowKind: 'EXPENSE', dueDate: datedDueIso, mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilDatedExp` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: datedExpId,
            }, { token: bob.token });
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: datedIncId, contactName: `@${bob.user.username}`, signedAmount: 10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', isRequestCashflow: true, isDirectCashflow: false, requestCashflowKind: 'INCOME', dueDate: datedDueIso, mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BilDatedInc` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: datedIncId,
            }, { token: bob.token });
            // Bob cash: 5000 + 45.65 (BilEurA 42@0.92) + 50 (BilEurFix 46@0.92) - 50 (BilEurB 46@0.92) = 5045.65 (dated EXPENSE_REQ & INCOME_REQ moved 0!)
            const [preNetA, preNetB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
            assert(Math.abs(Number(preNetB.body?.walletCash) - 5045.65) <= 0.4, `U13: dated cashflows moved 0 wallet on acceptance (Bob=${preNetB.body?.walletCash})`);
            assert(Math.abs(Number(preNetA.body?.walletCash) - 4743.2) <= 0.6, `U13: Alice wallet unaffected by dated cashflow acceptance (${preNetA.body?.walletCash})`);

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

            // Partial repayment on FxEurFix via UI + bilateral netting on Bob mixed USD + EUR (fixed & floating) + dated EXPENSE_REQ & INCOME_REQ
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

            // After netting @ EUR=1.05 (fixed @ 0.92):
            // Receivables (USD): BilEurA (42/1.05=40) + BilEurFix (46/0.92=50) + BilDatedInc (10) = 100 USD
            // Payables (USD): BilEurB (46/1.05=43.81) + BilDatedExp (21) = 64.81 USD -> consumes BilEurA (40 -> settled) + 24.81 USD of BilEurFix (remaining = 50 - 24.81 = 25.19 USD = 23.17 EUR fixed!) + BilDatedInc (10 USD) = 35.19 USD!
            // Alice total owedToMe = FxPeer1 (138.57) + FxPeer2 (100) + Bob (35.19) = 273.76 USD; Alice cash = 4743.2 + 50 (FxEurFix repay) = 4793.2 USD
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [s, sb] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              const eurFix = s.body.transactions.find((t) => t.note === `${uid}_FxEurFix`);
              const eurFlt = s.body.transactions.find((t) => t.note === `${uid}_FxEurFlt`);
              const lbpExp = s.body.transactions.find((t) => t.note === `${uid}_FxLbpExp`);
              const bilA = s.body.transactions.find((t) => t.id === bilIdA || t.originalTxId === bilIdA);
              const bilFxA = s.body.transactions.find((t) => t.id === bilFixIdA || t.originalTxId === bilFixIdA);
              const bilFxB = sb.body.transactions.find((t) => t.id === bilFixIdA || t.originalTxId === bilFixIdA);
              const bilB = s.body.transactions.find((t) => t.id === bilIdB || t.originalTxId === bilIdB);
              const dExp = s.body.transactions.find((t) => t.id === datedExpId || t.originalTxId === datedExpId);
              const dInc = s.body.transactions.find((t) => t.id === datedIncId || t.originalTxId === datedIncId);
              assert(eurFix?.originalCurrency === 'EUR' && Number(eurFix?.originalAmount) === 92 && Math.abs(Number(eurFix?.remainingAmount) - 46) <= 0.1, 'U13: EUR fixed partially repaid 92->46');
              assert(eurFlt?.originalCurrency === 'EUR' && Number(eurFlt?.remainingAmount) === 93 && !eurFlt?.settled, 'U13: EUR floating intact at 93 EUR');
              assert(lbpExp?.originalCurrency === 'LBP' && Number(lbpExp?.originalAmount) === 900000, 'U13: LBP zero-decimal preserved');
              assert(bilA?.settled === true && bilB?.settled === true && dExp?.settled === true, 'U13: floating FX pair & dated EXPENSE_REQ settled via FIFO netting');
              assert(Math.abs(Number(bilFxA?.remainingAmount) - 23.17) <= 0.2 && Math.abs(Number(bilFxB?.remainingAmount) - 23.17) <= 0.2, `U13: fixed FX EUR debt partially netted using locked 0.92 rate to 23.17 EUR on Alice (${bilFxA?.remainingAmount}) & Bob (${bilFxB?.remainingAmount})`);
              assert(dInc?.settled !== true && Math.abs(Number(dInc?.remainingAmount ?? dInc?.originalAmount) - 10) <= 0.01, 'U13: dated INCOME_REQ preserved cleanly at 10 USD post-netting');
            }, 'U13: 5 multi-currency FX txs + rate shift + wallet switch + repay + mixed FX (fixed+floating)/dated EXPENSE+INCOME netting stable across 15s', {
              auth: alice,
              requiredTxIds: ids,
              expectedWalletCash: 4793.2,
              cashTolerance: 0.6,
              expectedOwedToMe: 273.76,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: 'FxPeer1', tab: 'LOCAL', expectedNet: 138.57, tolerance: 0.4 },
                { match: 'FxPeer2', tab: 'LOCAL', expectedNet: 100, tolerance: 0.35 },
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 35.19, tolerance: 0.5 },
              ],
              staleBackupAttempt: { walletCash: 9999, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: [bilIdA, bilFixIdA, bilIdB, datedExpId, datedIncId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5045.65,
                  cashTolerance: 0.5,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 35.19,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -35.19, tolerance: 0.5 },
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
            // Opposing debts archive-guard (net 0: +40 / -40) on BOTH local contact & online friend (`peers[0]`):
            // Can NOT archive while unsettled opposing debts exist even when net = 0 -> must net first -> then archive!
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OppLocU15', amount: '40', note: `${uid}_OppLoc1` });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'OppLocU15', amount: '40', note: `${uid}_OppLoc2` });
            const oppFrIdA = `tx-${crypto.randomUUID()}`;
            const oppFrIdB = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: peers[0].user.username,
              transaction: { id: oppFrIdA, contactName: `@${peers[0].user.username}`, signedAmount: -40, originalAmount: 40, remainingAmount: 40, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_OppFrA` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: peers[0].user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: oppFrIdA,
            }, { token: peers[0].token });
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: peers[0].user.id, senderUsername: peers[0].user.username, senderName: peers[0].user.name, targetUsername: alice.user.username,
              transaction: { id: oppFrIdB, contactName: `@${alice.user.username}`, signedAmount: -40, originalAmount: 40, remainingAmount: 40, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_OppFrB` },
            }, { token: peers[0].token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: peers[0].user.username, actionType: 'CONFIRM', transactionId: oppFrIdB,
            }, { token: alice.token });

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            // Check OppLocU15: net = 0, but 'أرشفة' hidden and 'تصفية المقاصة' required first!
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const oppLocCard = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: 'OppLocU15' }) }).first();
            await oppLocCard.waitFor({ state: 'visible', timeout: 8000 });
            await oppLocCard.click();
            assert((await oppLocCard.getByRole('button', { name: 'أرشفة' }).count()) === 0, 'U15: OppLocU15 (+40/-40 net 0) cannot archive before netting');
            await oppLocCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
            await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () =>
              aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: /إجراء المقاصة/ }).click()
            );
            // Check peers[0]: net = 0, but 'أرشفة' hidden before netting -> net first!
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const oppP0Card = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${peers[0].user.username}` }) }).first();
            await oppP0Card.waitFor({ state: 'visible', timeout: 8000 });
            await oppP0Card.click();
            assert((await oppP0Card.getByRole('button', { name: 'أرشفة' }).count()) === 0, 'U15: Friend peers[0] (+40/-40 net 0) cannot archive before netting');
            await oppP0Card.getByRole('button', { name: 'تصفية المقاصة' }).click();
            await triggerAndWaitApi(aliceObj.page, '/api/debts/netting', () =>
              aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: /إجراء المقاصة/ }).click()
            );

            // Archive x2 & Restore x2 for all 5 >60KB local contacts via UI + archive OppLocU15
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            if ((await oppLocCard.getByRole('button', { name: 'أرشفة' }).count()) === 0) await oppLocCard.click();
            await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => oppLocCard.getByRole('button', { name: 'أرشفة' }).click());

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

            // Archive & Restore all 5 zero-balance friends via UI (and also archive Alice on peers[0] UI to test bilateral auto-unarchive on BOTH!)
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of peers) {
              const fc = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${p.user.username}` }) }).first();
              await fc.waitFor({ state: 'visible', timeout: 8000 });
              await fc.click();
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => fc.getByRole('button', { name: 'أرشفة' }).click());
              await aliceObj.page.waitForTimeout(60);
            }
            // Archive Alice inside p0Obj too!
            await p0Obj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(p0Obj.page);
            await clickDesktopTab(p0Obj.page, /الأشخاص والأرصدة/);
            await p0Obj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const aliceOnP0 = p0Obj.page.locator('div.rounded-2xl').filter({ has: p0Obj.page.locator('h4', { hasText: `@${alice.user.username}` }) }).first();
            await aliceOnP0.waitFor({ state: 'visible', timeout: 8000 });
            await aliceOnP0.click();
            await triggerAndWaitApi(p0Obj.page, '/api/sync/backup', () => aliceOnP0.getByRole('button', { name: 'أرشفة' }).click());

            // Restore peers[1..4] manually from Archive Room, leaving peers[0] AND OppLocU15 ARCHIVED to test auto-unarchive!
            await clickDesktopTab(aliceObj.page, /الأرشيف/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of peers.slice(1)) {
              const af = aliceObj.page.locator('div.rounded-3xl', { hasText: `@${p.user.username}` }).first();
              await af.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => af.getByRole('button', { name: 'استعادة' }).click());
              await aliceObj.page.waitForTimeout(60);
            }

            // Auto-Unarchive test:
            // 1) Alice sends new bilateral request ($15 LEND) to archived peers[0] -> peers[0] auto-unarchives on Alice AND on peers[0]!
            // 2) Alice records new direct debt ($25 LEND) typing archived local contact `OppLocU15` -> OppLocU15 auto-unarchives without duplication!
            const autoBilNote = `${uid}_AutoUnarchBil`;
            const autoLocNote = `${uid}_AutoUnarchLoc`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: peers[0].user.username, amount: '15', note: autoBilNote });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OppLocU15', amount: '25', note: autoLocNote });
            await p0Obj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(p0Obj.page);
            await clickDesktopTab(p0Obj.page, /سجل المعاملات/);
            const autoP0Ban = p0Obj.page.locator('main div.rounded-2xl', { hasText: autoBilNote }).first();
            await autoP0Ban.waitFor({ state: 'visible', timeout: 8000 });
            await autoP0Ban.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(p0Obj.page, 'CONFIRM');

            // Unfriend Guard on peers[1]: active pending request MUST block unfriend in UI & Server, then cancel -> unfriend peers[1..4] -> re-friend peers[1] -> new confirmed bilateral debt ($30 LEND) after re-friending!
            const blkUnfNote = `${uid}_BlockUnfriend`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: peers[1].user.username, amount: '12', note: blkUnfNote });
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const p1BlockedCard = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${peers[1].user.username}` }) }).first();
            await p1BlockedCard.waitFor({ state: 'visible', timeout: 8000 });
            await p1BlockedCard.click();
            assert((await p1BlockedCard.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0, 'U15: Unfriend button hidden while pending request exists');
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const srvUnfBlk = await apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[1].user.username }, { token: alice.token });
            assert(srvUnfBlk.status === 400 || srvUnfBlk.status === 409, `U15: server blocked unfriend during active pending request (${srvUnfBlk.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const blkCancBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: blkUnfNote }).first();
            await blkCancBan.waitFor({ state: 'visible', timeout: 8000 });
            await blkCancBan.getByRole('button', { name: 'إلغاء الطلب' }).click();
            await confirmCancelTransactionModal(aliceObj.page);

            // Unfriend Guard matrix on peers[2]: non-zero EUR debt, PENDING_MODIFICATION, PENDING_EXTENSION, PENDING_SETTLEMENT -> all blocked 400!
            const p2BlkId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: peers[2].user.username,
              transaction: { id: p2BlkId, contactName: `@${peers[2].user.username}`, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'EUR', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_P2UnfGuard` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: peers[2].user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: p2BlkId,
            }, { token: peers[2].token });

            aliceObj.controller.allowExpectedNetworkErrors = true;
            const unfEurDebt = await apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[2].user.username }, { token: alice.token });
            assert(unfEurDebt.status === 400 && (unfEurDebt.body?.blockers || []).some((b) => b.type === 'UNSETTLED_DEBT' || b.type === 'NON_ZERO_BALANCE'), `U15: server blocked unfriend on unsettled EUR debt (${JSON.stringify(unfEurDebt.body)})`);

            await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: p2BlkId, actorUsername: peers[2].user.username, counterpartyUsername: alice.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 12, currency: 'EUR',
            }, { token: peers[2].token });
            const unfModBlk = await apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[2].user.username }, { token: alice.token });
            assert(unfModBlk.status === 400 && (unfModBlk.body?.blockers || []).some((b) => b.type === 'PENDING_MODIFICATION'), `U15: server blocked unfriend on PENDING_MODIFICATION (${JSON.stringify(unfModBlk.body)})`);
            await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: p2BlkId, actorUsername: peers[2].user.username, counterpartyUsername: alice.user.username, actionType: 'CANCEL',
            }, { token: peers[2].token });

            await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: p2BlkId, actionType: 'REQUEST', requestedBy: peers[2].user.username, counterpartyUsername: alice.user.username, newDueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
            }, { token: peers[2].token });
            const unfExtBlk = await apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[2].user.username }, { token: alice.token });
            assert(unfExtBlk.status === 400 && (unfExtBlk.body?.blockers || []).some((b) => b.type === 'PENDING_EXTENSION'), `U15: server blocked unfriend on PENDING_EXTENSION (${JSON.stringify(unfExtBlk.body)})`);
            await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: p2BlkId, actionType: 'CANCEL', requestedBy: peers[2].user.username, counterpartyUsername: alice.user.username,
            }, { token: peers[2].token });

            const p2SetClaimId = `tx-settle-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: peers[2].user.id, senderUsername: peers[2].user.username, senderName: peers[2].user.name, targetUsername: alice.user.username,
              transaction: { id: p2SetClaimId, contactName: `@${alice.user.username}`, subType: 'SETTLEMENT', debtTransactionId: p2BlkId, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'EUR', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_P2SetClaim` },
            }, { token: peers[2].token, bypassCooldown: true });
            const unfSetBlk = await apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[2].user.username }, { token: alice.token });
            assert(unfSetBlk.status === 400 && (unfSetBlk.body?.blockers || []).some((b) => b.type === 'PENDING_APPROVAL' || b.type === 'PENDING_SETTLEMENT'), `U15: server blocked unfriend on pending settlement claim (${JSON.stringify(unfSetBlk.body)})`);
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: peers[2].user.username, actionType: 'CONFIRM', transactionId: p2SetClaimId,
            }, { token: alice.token });
            aliceObj.controller.allowExpectedNetworkErrors = false;

            // Concurrent Unfriend race on peers[3] -> expect [200, 409]
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const raceUnf = await Promise.all([
              apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[3].user.username }, { token: alice.token }),
              apiReq('/api/friends/remove', 'POST', { username: alice.user.username, friendUsername: peers[3].user.username }, { token: alice.token }),
            ]);
            const unfStatuses = raceUnf.map((r) => r.status).sort((a, b) => a - b);
            assert(unfStatuses[0] === 200 && unfStatuses[1] === 409, `U15: concurrent unfriend race expected [200, 409], got ${JSON.stringify(unfStatuses)}`);
            aliceObj.controller.allowExpectedNetworkErrors = false;

            // Unfriend peers[1], peers[2], peers[4] cleanly via UI (peers[3] already unfriended by race; keep peers[0] active with 15 USD auto-unarchived balance!)
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const p of [peers[1], peers[2], peers[4]]) {
              const fc = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${p.user.username}` }) }).first();
              await fc.waitFor({ state: 'visible', timeout: 8000 });
              await fc.click();
              await fc.getByRole('button', { name: 'إلغاء الصداقة' }).click();
              await triggerAndWaitApi(aliceObj.page, '/api/friends/remove', () =>
                aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click()
              );
              await aliceObj.page.waitForTimeout(80);
            }

            // Re-friend peers[1] -> verify zero-duplicate friend card -> create NEW confirmed bilateral debt ($30 LEND) after re-friending!
            await makeFriends(alice, peers[1]);
            const reFrNote = `${uid}_PostRefriend`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: peers[1].user.username, amount: '30', note: reFrNote });
            const reFrId = (await restoreLedger(alice)).body.transactions.find((t) => t.note === reFrNote).id;
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: peers[1].user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: reFrId,
            }, { token: peers[1].token });

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            for (const rp of peers.slice(0, 2)) {
              const dupCount = await aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${rp.user.username}` }) }).count();
              assert(dupCount === 1, `U15: zero-duplicate check for @${rp.user.username} (count=${dupCount})`);
            }

            // Verify >60KB avatars survived Archive/Restore x2 & OppLocU15 auto-unarchived without duplication, then delete local5
            const midSrv = await restoreLedger(alice);
            for (const lc of local5) {
              const c = midSrv.body.contacts.find((x) => x.id === lc.id);
              assert(c && !c.isArchived && (c.avatarImage || '').length > 60000, `U15: ${lc.name} survived x2 archive/restore with >60KB avatar`);
            }
            const oppLocDupCount = midSrv.body.contacts.filter((x) => x.name === 'OppLocU15').length;
            assert(oppLocDupCount === 1 && midSrv.body.contacts.find((x) => x.name === 'OppLocU15')?.isArchived === false, `U15: OppLocU15 auto-unarchived cleanly without duplication (count=${oppLocDupCount})`);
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

            // Alice: 5000 -15 (peers[0]) -25 (OppLocU15) -30 (peers[1]) = 4930; owedToMe = 70
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
              await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
              for (const rp of peers.slice(0, 2)) {
                const cnt = await aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: `@${rp.user.username}` }) }).count();
                assert(cnt === 1, `U15: @${rp.user.username} zero-duplicate count=${cnt}`);
              }
            }, 'U15: Opposing-debt archive guard + auto-unarchive (friend & local) + unfriend guard + re-friend confirmed debt stable across 15s', {
              auth: alice,
              absentContactIds: local5.map((x) => x.id),
              requiredFriendUsernames: peers.slice(0, 2).map((p) => p.user.username),
              absentFriendUsernames: peers.slice(2).map((p) => p.user.username),
              expectedWalletCash: 4930,
              expectedOwedToMe: 70,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: peers[0].user.username, altMatch: peers[0].user.name, tab: 'FRIENDS', expectedNet: 15 },
                { match: peers[1].user.username, altMatch: peers[1].user.name, tab: 'FRIENDS', expectedNet: 30 },
                { match: 'OppLocU15', tab: 'LOCAL', expectedNet: 25 },
                ...peers.slice(2).map((p) => ({ match: p.user.username, altMatch: p.user.name, tab: 'FRIENDS', absent: true })),
              ],
              staleBackupAttempt: { walletCash: 5000, contacts: local5.map((x) => ({ ...x, isArchived: true })) },
              counterparties: [
                {
                  auth: peers[0],
                  page: p0Obj.page,
                  requiredFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5015,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 15,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -15 }],
                },
                {
                  auth: peers[1],
                  requiredFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5030,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 30,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -30 }],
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
                ...peers.slice(3).map((p) => ({
                  auth: p,
                  absentFriendUsernames: [alice.user.username],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [{ match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', absent: true }],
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
          const aliceLiveObj = await openAuthenticatedPage(browser, alice, `${uid}-a-live`);
          const s0Obj = await openAuthenticatedPage(browser, senders[0], `${uid}-s0`);
          const s3Obj = await openAuthenticatedPage(browser, senders[3], `${uid}-s3`);
          let aliceLiveClosed = false;
          try {
            // Test Deep-Link by clicking a notification item (opens FriendRequestsModal), close, then open Notif center to mark read & delete 5
            const preNotifs = await getServerNotifs(alice);
            assert(preNotifs.length >= 5, `U16: expected >=5 notifications, got ${preNotifs.length}`);
            const preNotifIds = new Set(preNotifs.map((n) => String(n.id)));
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
                const injNotif = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/notifications/delete', { status: 502 }) : null;
                try {
                  await triggerAndWaitApi(aliceObj.page, '/api/notifications/delete', () => delBtn.click());
                } finally {
                  if (injNotif) {
                    assert(injNotif.hits === 1, `U16: expected 1 injected 502 HTML hit on notifications/delete, got ${injNotif.hits}`);
                    await injNotif.cleanup();
                  }
                }
                await aliceObj.page.waitForTimeout(80);
              }
            }
            await nModal.locator('button').first().click();
            await nModal.waitFor({ state: 'hidden', timeout: 5000 });

            const postNotifs = await getServerNotifs(alice);
            assert(postNotifs.length <= preNotifs.length - 5, 'U16: 5 notifications deleted');
            const postNotifIdSet = new Set(postNotifs.map((n) => String(n.id)));
            const deletedNotifIds = Array.from(preNotifIds).filter((nid) => !postNotifIdSet.has(nid));
            assert(deletedNotifIds.length >= 5, `U16: expected >=5 deleted notif ids, got ${deletedNotifIds.length}`);

            // Accept 3, Reject 2 via FriendRequestsModal UI (first verify 2-shot 503 HTML polite non-technical toast on /api/friends/respond)
            await aliceObj.page.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
            const fModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await fModal.waitFor({ state: 'visible', timeout: 8000 });
            {
              const s0 = senders[0];
              const reqCardFail = fModal.locator('div.rounded-2xl', { hasText: `@${s0.user.username}` }).first();
              await reqCardFail.waitFor({ state: 'visible', timeout: 8000 });
              const injFrFail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/friends/respond', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/friends/respond', () => reqCardFail.getByRole('button', { name: 'قبول الصداقة' }).click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U16 friends/respond 2-shot 503 polite error', { injector: injFrFail, expectedHits: 2 });
              } finally {
                assert(injFrFail.hits === 2, `U16: expected 2 injected 503 HTML hits on friends/respond fail test, got ${injFrFail.hits}`);
                await injFrFail.cleanup();
              }
              await reqCardFail.waitFor({ state: 'visible', timeout: 5000 });
              const frCheckAfterFail = await getServerFriends(alice);
              assert(!frCheckAfterFail.friends.includes(s0.user.username.toLowerCase()), 'U16: sender0 remained pending after 2-shot 503 respond failure');
            }
            for (let i = 0; i < 3; i++) {
              const s = senders[i];
              const reqCard = fModal.locator('div.rounded-2xl', { hasText: `@${s.user.username}` }).first();
              await reqCard.waitFor({ state: 'visible', timeout: 8000 });
              const injFr = i === 0 ? await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/friends/respond', { status: 503 }) : null;
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/friends/respond', () => reqCard.getByRole('button', { name: 'قبول الصداقة' }).click());
              } finally {
                if (injFr) {
                  assert(injFr.hits === 1, `U16: expected 1 injected 503 HTML hit on friends/respond ACCEPT, got ${injFr.hits}`);
                  await injFr.cleanup();
                }
              }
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

            let u16RestoreInj = null;
            let u16NotifInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 1 || round === 4) && u16RestoreInj) {
                assert(u16RestoreInj.hits === 1, `U16 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u16RestoreInj.hits}`);
                u16RestoreInj = null;
              }
              if (round === 2 && u16NotifInj) {
                assert(u16NotifInj.hits === 1, `U16 [round ${round}]: expected 1 injected HTML hit on /api/notifications, got ${u16NotifInj.hits}`);
                u16NotifInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const pn of preDelNotes) {
                await aliceObj.page.getByText(pn).first().waitFor({ state: 'visible', timeout: 8000 });
              }
              const [frA, srvA, frS0, frS3, curNotifsA, vA, vALive, vS0, vS3] = await Promise.all([
                getServerFriends(alice),
                restoreLedger(alice),
                getServerFriends(senders[0]),
                getServerFriends(senders[3]),
                getServerNotifs(alice),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(aliceLiveObj.page, alice.user.id),
                captureVaultSnapshot(s0Obj.page, senders[0].user.id),
                captureVaultSnapshot(s3Obj.page, senders[3].user.id),
              ]);
              for (const s of senders.slice(0, 3)) {
                assert(frA.friends.includes(s.user.username.toLowerCase()), `U16 [round ${round}]: accepted friend ${s.user.username} missing`);
              }
              for (const s of senders.slice(3)) {
                assert(!frA.friends.includes(s.user.username.toLowerCase()), `U16 [round ${round}]: rejected friend ${s.user.username} appeared`);
              }
              assert(frS0.friends.includes(alice.user.username.toLowerCase()), `U16 [round ${round}]: sender0 missing Alice`);
              assert(!frS3.friends.includes(alice.user.username.toLowerCase()), `U16 [round ${round}]: sender3 unexpectedly friended Alice`);
              const curNotifIdSet = new Set(curNotifsA.map((n) => String(n.id)));
              for (const dnid of deletedNotifIds) {
                assert(!curNotifIdSet.has(dnid), `U16 [round ${round}]: deleted notification ${dnid} resurrected`);
              }
              for (const pn of preDelNotes) {
                assert((srvA.body?.transactions || []).some((t) => t.note === pn), `U16 [round ${round}]: preDel tx ${pn} missing`);
                assert(vA.txDetails.some((t) => t.note === pn), `U16 [round ${round}]: Vault missing preDel tx ${pn}`);
                assert(vALive.txDetails.some((t) => t.note === pn), `U16 [round ${round}]: Live Vault missing preDel tx ${pn}`);
                assert(!vS0.txDetails.some((t) => t.note === pn) && !vS3.txDetails.some((t) => t.note === pn), `U16 [round ${round}]: preDel tx ${pn} leaked to sender Vault`);
              }
            }, 'U16: 3 accepted + 2 rejected friends & 5 deleted notifs + 5 txs stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 1) {
                  u16RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u16RestoreInj;
                }
                if (round === 2) {
                  u16NotifInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/notifications', { status: 503 });
                  return u16NotifInj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await apiReq('/api/sync/backup', 'POST', {
                    userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                    walletCash: 5000, transactions: [], clientUpdatedAt: staleIso,
                  }, { token: alice.token, bypassCooldown: true });
                }
                if (round === 4) {
                  u16RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u16RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredNotes: preDelNotes,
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
              liveNoReloadPages: [
                {
                  page: aliceLiveObj.page,
                  auth: alice,
                  requiredNotes: preDelNotes,
                  expectedWalletCash: 4940,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    ...senders.slice(0, 3).map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', expectedNet: 0 })),
                    ...senders.slice(3).map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', absent: true })),
                  ],
                },
              ],
            });

            await aliceLiveObj.context.close();
            aliceLiveClosed = true;

            // Account deletion (first test 503 HTML polite toast on delete-account, then delete cleanly) & immediate re-registration with exact same Gmail & username -> 0 old notifications & 0 old transactions!
            await clickDesktopTab(aliceObj.page, /الحساب والأمان/);
            await aliceObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            await aliceObj.page.locator('div.rounded-2xl.border', { hasText: `@${alice.user.username}` }).first().getByTitle('حذف الحساب').click();
            await aliceObj.page.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(TEST_PASSWORD);
            await aliceObj.page.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
            await aliceObj.page.waitForTimeout(300);
            const delOtp = await getOtpFor(alice.user.email, alice.user.id);
            await aliceObj.page.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(delOtp);
            const injDelAccFail = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/auth/delete-account', { status: 503 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/auth/delete-account', () =>
                aliceObj.page.getByRole('button', { name: 'حذف الحساب نهائياً' }).click(),
                { anyStatus: true }
              );
              await assertPoliteToast(aliceObj.page, 'U16 delete-account 503 polite error', { injector: injDelAccFail, expectedHits: 1 });
            } finally {
              assert(injDelAccFail.hits === 1, `U16: expected 1 injected 503 HTML hit on delete-account, got ${injDelAccFail.hits}`);
              await injDelAccFail.cleanup();
            }
            const preConfirmStillAlive = await restoreLedger(alice);
            assert(preConfirmStillAlive.status === 200, 'U16: account remained intact after failed 503 delete-account');
            await triggerAndWaitApi(aliceObj.page, '/api/auth/delete-account', () =>
              aliceObj.page.getByRole('button', { name: 'حذف الحساب نهائياً' }).click()
            );

            // Re-register exact same username & email -> verify 0 notifications, 0 transactions, 0 friends across 15s (on both alice2, live tab, and former senders)!
            const alice2 = await registerVerifyAndLogin(alice.user.username, alice.user.email, TEST_PASSWORD, 'Alice Rereg U16', `${uid}_d2`);
            const alice2Obj = await openAuthenticatedPage(browser, alice2, `${uid}-rereg`);
            const alice2LiveObj = await openAuthenticatedPage(browser, alice2, `${uid}-rereg-live`);
            try {
              await s0Obj.page.bringToFront().catch(() => {});
              const s0SyncWait = s0Obj.page
                .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 6000 })
                .catch(() => null);
              await s0Obj.page.evaluate(() => window.dispatchEvent(new Event('focus'))).catch(() => {});
              await s0SyncWait;
              await s0Obj.page
                .waitForFunction(
                  (u) => !Array.from(document.querySelectorAll('div.rounded-2xl h4')).some((el) => (el.textContent || '').toLowerCase().includes(u)),
                  alice.user.username.toLowerCase(),
                  { timeout: 6000 }
                )
                .catch(() => {});
              await alice2Obj.page.bringToFront().catch(() => {});
              let u16ReregRestoreInj = null;
              await verifyDeepBatch15s(alice2Obj.page, async (round) => {
                if ((round === 2 || round === 5) && u16ReregRestoreInj) {
                  assert(u16ReregRestoreInj.hits === 1, `U16 rereg [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u16ReregRestoreInj.hits}`);
                  u16ReregRestoreInj = null;
                }
                const [reregNotifs, reregSrv, reregFriends, vA2, vA2Live, vS0] = await Promise.all([
                  getServerNotifs(alice2),
                  restoreLedger(alice2),
                  getServerFriends(alice2),
                  captureVaultSnapshot(alice2Obj.page, alice2.user.id),
                  captureVaultSnapshot(alice2LiveObj.page, alice2.user.id),
                  captureVaultSnapshot(s0Obj.page, senders[0].user.id),
                ]);
                assert(reregNotifs.length === 0, `U16 [round ${round}]: expected 0 notifications after account delete+rereg, got ${reregNotifs.length}`);
                assert((reregSrv.body?.transactions || []).length === 0, `U16 [round ${round}]: expected 0 transactions after account delete+rereg, got ${(reregSrv.body?.transactions || []).length}`);
                assert(reregFriends.friends.length === 0, `U16 [round ${round}]: expected 0 friends after account delete+rereg, got ${reregFriends.friends.length}`);
                assert(vA2.txIds.length === 0 && vA2.contactIds.length === 0 && vA2.cash === 0, `U16 [round ${round}]: rereg Vault not clean`);
                assert(vA2Live.txIds.length === 0 && vA2Live.contactIds.length === 0 && vA2Live.cash === 0, `U16 [round ${round}]: rereg Live Vault not clean`);
                assert(!vS0.contactIds.some((cid) => cid.toLowerCase().includes(alice.user.username.toLowerCase())), `U16 [round ${round}]: deleted Alice still in sender0 Vault`);
              }, 'U16: re-registered account stays completely clean (0 txs/notifs/friends) across 15s', {
                onBeforeRound: async (round) => {
                  if (round === 2) {
                    u16ReregRestoreInj = await injectOnceHtmlTransientError(alice2Obj.page, alice2Obj.controller, '/api/sync/restore', { status: 503 });
                    return u16ReregRestoreInj;
                  }
                  if (round === 3) {
                    const staleIso = '2020-01-01T00:00:00.000Z';
                    await apiReq('/api/sync/backup', 'POST', {
                      userId: alice2.user.id, accountId: alice2.user.id, username: alice2.user.username, mode: 'ONLINE',
                      walletCash: 4940,
                      transactions: [
                        ...preDelNotes.map((n, idx) => ({
                          id: `stale_u16_peer_${idx}`,
                          contactId: `c-online-friend-${senders[0].user.id}`,
                          contactName: `@${senders[0].user.username}`,
                          senderUserId: alice2.user.id,
                          senderUsername: alice2.user.username,
                          targetUserId: senders[0].user.id,
                          targetUsername: senders[0].user.username,
                          signedAmount: -10,
                          originalAmount: 10,
                          remainingAmount: 10,
                          originalCurrency: 'USD',
                          flowType: 'YOU_PAID_THEM',
                          mode: 'ONLINE',
                          status: 'CONFIRMED',
                          date: staleIso,
                          note: n,
                          updatedAt: staleIso,
                        })),
                        {
                          id: 'stale_u16_offline_direct',
                          contactId: 'c-direct-cashflow',
                          contactName: 'مصاريف نقدية',
                          signedAmount: -25,
                          originalAmount: 25,
                          remainingAmount: 25,
                          originalCurrency: 'USD',
                          flowType: 'EXPENSE',
                          isDirectCashflow: true,
                          offlinePendingSync: true,
                          mode: 'ONLINE',
                          status: 'CONFIRMED',
                          date: staleIso,
                          note: preDelNotes[0] || `${uid}_StaleDirect`,
                          updatedAt: staleIso,
                        },
                      ],
                      clientUpdatedAt: staleIso,
                    }, { token: alice2.token, bypassCooldown: true });
                  }
                  if (round === 5) {
                    u16ReregRestoreInj = await injectOnceHtmlTransientError(alice2Obj.page, alice2Obj.controller, '/api/sync/restore', { status: 502 });
                    return u16ReregRestoreInj;
                  }
                  return null;
                },
                auth: alice2,
                absentNotes: preDelNotes,
                absentFriendUsernames: senders.map((s) => s.user.username),
                expectedWalletCash: 0,
                expectedOwedToMe: 0,
                expectedYouOwe: 0,
                expectedPeerBalances: senders.map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', absent: true })),
                staleBackupAttempt: { walletCash: 4940, transactions: [] },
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
                liveNoReloadPages: [
                  {
                    page: alice2LiveObj.page,
                    auth: alice2,
                    absentNotes: preDelNotes,
                    expectedWalletCash: 0,
                    expectedOwedToMe: 0,
                    expectedYouOwe: 0,
                    expectedPeerBalances: senders.map((s) => ({ match: s.user.username, altMatch: s.user.name, tab: 'FRIENDS', absent: true })),
                  },
                ],
              });
            } finally {
              await alice2Obj.context.close();
              await alice2LiveObj.context.close();
            }
          } finally {
            await aliceObj.context.close();
            if (!aliceLiveClosed) await aliceLiveObj.context.close().catch(() => {});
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

            // Create 5 INCOME + local direct debts (LEND 40->edit 50 + BORROW 15->settle 15) + EXPENSE 10->delete + archive local contact + currency switch USD->EUR->USD inside acc_sub-!
            const notesSub = [`${uid}_S1`, `${uid}_S2`, `${uid}_S3`, `${uid}_S4`, `${uid}_S5`];
            for (let i = 0; i < notesSub.length; i++) {
              await createDirectViaUI(accAObj.page, { kind: 'INCOME', dated: false, amount: String(20 + i), note: notesSub[i] });
            }
            const subLendNote = `${uid}_SubLend`;
            const subBorNote = `${uid}_SubBor`;
            const subDelNote = `${uid}_SubDel`;
            await createDirectViaUI(accAObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'SubLocalU17', amount: '40', note: subLendNote });
            await createDirectViaUI(accAObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'SubLocalU17', amount: '15', note: subBorNote });
            await createDirectViaUI(accAObj.page, { kind: 'EXPENSE', dated: false, amount: '10', note: subDelNote });

            const seCard = await ensureFeedCardExpanded(accAObj.page, subLendNote);
            await seCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const seModal = accAObj.page.locator('div.fixed.inset-0').last();
            await seModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('50');
            await triggerAndWaitApi(accAObj.page, '/api/transactions/modify-debt', () => seModal.locator('button[type="submit"]').click());
            await seModal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            const sbCard = await ensureFeedCardExpanded(accAObj.page, subBorNote);
            await sbCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const sbModal = accAObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(accAObj.page, '/api/transactions/settle-direct', () => sbModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await sbModal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            await deleteDirectTxUI(accAObj.page, subDelNote, true);

            // Add & archive a local zero-balance contact inside acc_sub-, and toggle sub-account currency USD -> EUR -> USD!
            await clickDesktopTab(accAObj.page, /الأشخاص والأرصدة/);
            await accAObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await accAObj.page.locator('button[title="إضافة جهة اتصال"]').first().click();
            const subAddCModal = accAObj.page.locator('div.fixed.inset-0').last();
            await subAddCModal.locator('input[type="text"]').first().fill('SubArchU17');
            await subAddCModal.locator('button[type="submit"]').click();
            await subAddCModal.waitFor({ state: 'hidden', timeout: 8000 });
            const subArchCard = accAObj.page.locator('div.rounded-2xl').filter({ has: accAObj.page.locator('h4', { hasText: 'SubArchU17' }) }).first();
            await subArchCard.waitFor({ state: 'visible', timeout: 8000 });
            await subArchCard.click();
            await triggerAndWaitApi(accAObj.page, '/api/sync/backup', () => subArchCard.getByRole('button', { name: 'أرشفة' }).click());

            const subCurrSel = accAObj.page.locator('select[title="تغيير عملة المحفظة"]').first();
            await subCurrSel.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(accAObj.page, '/api/sync/wallet-cash', () => subCurrSel.selectOption('EUR'));
            await accAObj.page.waitForTimeout(120);
            await triggerAndWaitApi(accAObj.page, '/api/sync/wallet-cash', () => subCurrSel.selectOption('USD'));

            // Switch BACK to Main account via UI, verify Main balance, then switch BACK to acc_sub- via UI!
            await clickDesktopTab(accAObj.page, /الحساب والأمان/);
            await accAObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            const mainRowBack = accAObj.page.locator('div.rounded-2xl.border', { hasText: `@${accA.user.username}` }).first();
            await mainRowBack.waitFor({ state: 'visible', timeout: 8000 });
            await mainRowBack.locator('button').first().click();
            await accAObj.page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, accA.user.id, { timeout: 10000 });
            await waitForAuthenticatedShell(accAObj.page);
            const mainDomBack = await getDisplayedHeaderBalances(accAObj.page, true);
            assert(Math.abs(mainDomBack.walletCash - 4985) <= 0.15, `U17 switch back Main: wallet=${mainDomBack.walletCash} vs 4985`);

            await clickDesktopTab(accAObj.page, /الحساب والأمان/);
            await accAObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            const subRowBack = accAObj.page.locator('div.rounded-2xl.border', { hasText: `@${subUsername}` }).first();
            await subRowBack.waitFor({ state: 'visible', timeout: 8000 });
            await subRowBack.locator('button').first().click();
            await accAObj.page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, actualSubId, { timeout: 10000 });
            await waitForAuthenticatedShell(accAObj.page);

            const subAuth = { token: accA.token, user: { ...accA.user, id: actualSubId, username: subUsername, name: 'Sub U17' } };
            await verifyDeepBatch15s(accAObj.page, async () => {
              const [sMainBundle, sSub] = await Promise.all([
                captureServerSnapshot(accA),
                restoreLedger(subAuth),
              ]);
              assert(notesSub.every((n) => (sSub.body?.transactions || []).some((t) => t.note === n)), `U17: sub-account kept all 5 txs (got ${(sSub.body?.transactions || []).map((t) => t.note).join(',')})`);
              assert((sSub.body?.transactions || []).some((t) => t.note === subLendNote && Number(t.originalAmount) === 50), 'U17: sub-account edited debt kept');
              assert((sSub.body?.transactions || []).some((t) => t.note === subBorNote && t.settled === true), 'U17: sub-account settled borrow kept');
              assert(!(sSub.body?.transactions || []).some((t) => t.note === subDelNote), 'U17: sub-account deleted expense gone');
              assert((sSub.body?.contacts || []).some((c) => c.name === 'SubArchU17' && c.isArchived === true), 'U17: sub-account archived contact preserved');
              assert(!notesA.some((n) => (sSub.body?.transactions || []).some((t) => t.note === n)), 'U17: zero main->sub leakage');
              assert(!notesSub.some((n) => (sMainBundle.srv.body?.transactions || []).some((t) => t.note === n)), 'U17: zero sub->main leakage');
              assert(Math.abs(sMainBundle.snap.walletCash - 4985) <= 0.1, `U17: main walletCash=4985 intact (got ${sMainBundle.snap.walletCash})`);
              assert(Math.abs(sMainBundle.snap.owedToMe - 15) <= 0.1 && Math.abs(sMainBundle.snap.iOwe) <= 0.1, `U17: main owedToMe=15, iOwe=0 intact (got ${sMainBundle.snap.owedToMe}/${sMainBundle.snap.iOwe})`);
            }, 'U17: Cross-tab edit/settle/delete + acc_sub- debts/archive/currency/round-trip switch isolation stable across 15s', {
              auth: subAuth,
              skipVaultCheck: true,
              requiredNotes: [...notesSub, subLendNote, subBorNote],
              absentNotes: [...notesA, subDelNote],
              expectedWalletCash: 60,
              expectedOwedToMe: 50,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: 'LocalU17', tab: 'LOCAL', absent: true },
                { match: 'SubLocalU17', tab: 'LOCAL', expectedNet: 50 },
              ],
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
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-bob-live`);
          try {
            const postExpSrv = await restoreLedger(alice);
            for (const eid of [...expiredNewIds, settleClaimId]) {
              assert(!(postExpSrv.body?.transactions || []).some((t) => t.id === eid), `U18: 8-day pending tx ${eid} silently expired`);
            }
            const expModTx = (postExpSrv.body?.transactions || []).find((t) => t.id === expDebtIds[1]);
            const expExtTx = (postExpSrv.body?.transactions || []).find((t) => t.id === expDebtIds[2]);
            assert(!expModTx?.pendingAmountModification, 'U18: 8-day pending modification silently expired');
            assert(!expExtTx?.pendingExtension, 'U18: 8-day pending extension silently expired');

            // Configure PIN (1357) via AccountSecurityView UI + verify 503 HTML polite toast on account profile update (/api/auth/update-profile)
            aliceObj.controller.allow403Or409 = true;
            await clickDesktopTab(aliceObj.page, /الحساب والأمان/);
            {
              await aliceObj.page.getByRole('button', { name: 'تعديل البيانات' }).first().click();
              const injProf503 = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/auth/update-profile', { status: 503 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/auth/update-profile', () =>
                  aliceObj.page.getByRole('button', { name: 'حفظ التغييرات' }).click(),
                  { anyStatus: true }
                );
                await assertPoliteToast(aliceObj.page, 'U18 account update-profile 503 polite error', { injector: injProf503, expectedHits: 1 });
              } finally {
                assert(injProf503.hits === 1, `U18: expected 1 injected 503 HTML hit on update-profile, got ${injProf503.hits}`);
                await injProf503.cleanup();
              }
              await aliceObj.page.getByRole('button', { name: 'إلغاء' }).first().click().catch(() => {});
            }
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

            // Verify PENDING_UNLOAD_BACKUP recovery: abort /api/sync/backup while adding a zero-balance contact, wait for retry loop to persist fairshare_pending_unload_backup_v1, trigger beforeunload, then reload online & verify server recovery!
            aliceObj.controller.allowExpectedNetworkErrors = true;
            await aliceObj.page.route('**/api/sync/backup', (route) => route.abort('failed'));
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await aliceObj.page.locator('button[title="إضافة جهة اتصال"]').first().click();
            const addCModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await addCModal.locator('input[type="text"]').first().fill(`${uid}_UnloadPeer`);
            await addCModal.locator('button[type="submit"]').click();
            await addCModal.waitFor({ state: 'hidden', timeout: 8000 });
            await aliceObj.page.waitForFunction(
              () => {
                window.dispatchEvent(new Event('beforeunload'));
                return Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1'));
              },
              null,
              { timeout: 6000 }
            );
            const hasUnloadBackup = await aliceObj.page.evaluate(() => Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1')));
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

            // Go OFFLINE -> create 7 direct txs (5 expenses + 2 direct debts on OffPeerU18) -> verify edit & settle guards -> delete ONLY 3 expenses (Off3, Off6, Off7) while KEEPING Off4+Off5 direct debts through 3x reloads & Step-Up flush!
            // Also create & delete offline local contact `OffDelContactU18` while still offline (`canDeleteOfflineLocalContactSafely`)!
            await aliceObj.setOfflineMode(true);
            const offNotes = [`${uid}_Off1`, `${uid}_Off2`, `${uid}_Off3`, `${uid}_Off4`, `${uid}_Off5`, `${uid}_Off6`, `${uid}_Off7`];
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '20', note: offNotes[0], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '21', note: offNotes[1], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '22', note: offNotes[2], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '25', note: offNotes[5], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '26', note: offNotes[6], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffPeerU18', amount: '23', note: offNotes[3], isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffPeerU18', amount: '24', note: offNotes[4], isOffline: true });

            // Create and delete an offline local contact `OffDelContactU18` cleanly while still offline (created with offlinePendingSync via offline direct debt -> delete its temp debt -> delete contact offline!)
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffDelContactU18', amount: '10', note: `${uid}_OffDelTemp`, isOffline: true });
            await deleteDirectTxUI(aliceObj.page, `${uid}_OffDelTemp`, false);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const offDelCCard = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: 'OffDelContactU18' }) }).first();
            await offDelCCard.waitFor({ state: 'visible', timeout: 8000 });
            await offDelCCard.click();
            await offDelCCard.getByRole('button', { name: 'حذف' }).click();
            await aliceObj.page.locator('div.fixed.inset-0').last().getByRole('button', { name: /نعم، احذف نهائياً|حذف نهائياً|تأكيد الحذف/ }).last().click();
            await offDelCCard.waitFor({ state: 'detached', timeout: 8000 });
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);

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

            // Delete 3 txs (Off3, Off6, Off7) while OFFLINE, keeping Off1, Off2 (expenses) AND Off4, Off5 (direct debts on OffPeerU18)!
            for (const dn of [offNotes[2], offNotes[5], offNotes[6]]) {
              await deleteDirectTxUI(aliceObj.page, dn, false);
            }

            // Verify fairshare_offline_direct_outbox_v1 is populated before 3x offline reloads
            const hasOutbox = await aliceObj.page.evaluate(() => Boolean(localStorage.getItem('fairshare_offline_direct_outbox_v1')));
            assert(hasOutbox, 'U18: fairshare_offline_direct_outbox_v1 populated during offline batch');

            // 3x Real Browser Reloads WHILE STILL OFFLINE (unlock SecurityLockScreen with PIN 1357 each reload)
            const expectedOfflineWallet = baseOnlineWallet - 20 - 21 - 23 - 24;
            for (let r = 1; r <= 3; r++) {
              await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
              await unlockPinIfLocked(aliceObj.page, '1357');
              await waitForAuthenticatedShell(aliceObj.page);
              await aliceObj.page.waitForTimeout(200);
              const bal = await getDisplayedHeaderBalances(aliceObj.page);
              assert(Math.abs(bal.walletCash - expectedOfflineWallet) <= 0.1, `U18 Offline Reload #${r}: wallet=${bal.walletCash} vs ${expectedOfflineWallet}`);
            }

            // Reconnect -> verify non-interference between offline outbox & deferred auto-backup even under 2-shot 503 HTML on sync-direct-batch, then flush cleanly with 1-shot 503 HTML retry!
            aliceObj.controller.allow403Or409 = true;
            const injBatch2Shot = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/sync-direct-batch', {
              status: 503,
              maxHits: 2,
              matchFn: (req) => {
                const hdrs = req.headers();
                const post = req.postData() || '';
                return Boolean(hdrs['x-step-up-token'] || post.includes('stepUpToken'));
              },
            });
            try {
              await aliceObj.setOfflineMode(false);
              aliceObj.controller.allowExpectedNetworkErrors = true;
              const stepModal1 = aliceObj.page.locator('div.fixed.inset-0', { hasText: /تأكيد الأمان لمزامنة المعاملات المباشرة|تأكيد الهوية|رمز PIN|Security Check/ }).last();
              await stepModal1.waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
              if ((await stepModal1.count()) > 0 && (await stepModal1.isVisible().catch(() => false))) {
                for (const d of ['1', '3', '5', '7']) {
                  await stepModal1.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
                }
              }
              const deadline2Shot = Date.now() + 8000;
              while (injBatch2Shot.hits < 2 && Date.now() < deadline2Shot) {
                await aliceObj.page.waitForTimeout(60);
              }
              assert(injBatch2Shot.hits === 2, `U18: expected 2 injected 503 HTML hits on sync-direct-batch fail test, got ${injBatch2Shot.hits}`);
              await aliceObj.page.waitForTimeout(250);
            } finally {
              await injBatch2Shot.cleanup();
            }
            await aliceObj.page.waitForTimeout(350);
            const outboxAfterFail = await aliceObj.page.evaluate(async (uidVal) => {
              const { storageService } = await import('/src/services/storageService.ts');
              return {
                len: storageService.getOfflineDirectOutbox(uidVal).length,
                cash: storageService.getWalletCash(uidVal, 'ONLINE'),
              };
            }, alice.user.id);
            assert(outboxAfterFail.len >= 4 && Math.abs(outboxAfterFail.cash - expectedOfflineWallet) <= 0.1, `U18: deferred backup did NOT clobber outbox/cash after 2-shot 503 sync-direct-batch failure (len=${outboxAfterFail.len}, cash=${outboxAfterFail.cash})`);

            // Now trigger flush via PendingOnlineBanner button (or reload) with 1-shot 503 HTML retry -> succeeds cleanly!
            const injStepBatch = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/sync-direct-batch', {
              status: 503,
              matchFn: (req) => {
                const hdrs = req.headers();
                const post = req.postData() || '';
                return Boolean(hdrs['x-step-up-token'] || post.includes('stepUpToken'));
              },
            });
            try {
              const batchP = aliceObj.page.waitForResponse((r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200, { timeout: 25000 });
              const syncBannerBtn = aliceObj.page.getByRole('button', { name: /مزامنة الآن|إرسال الآن|مزامنة المعاملات/ }).first();
              if ((await syncBannerBtn.count()) > 0 && (await syncBannerBtn.isVisible().catch(() => false))) {
                await syncBannerBtn.click();
              } else {
                await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
                await unlockPinIfLocked(aliceObj.page, '1357');
              }
              const stepModal = aliceObj.page.locator('div.fixed.inset-0', { hasText: /تأكيد الأمان لمزامنة المعاملات المباشرة|تأكيد الهوية|رمز PIN|Security Check/ }).last();
              await stepModal.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
              if ((await stepModal.count()) > 0 && (await stepModal.isVisible().catch(() => false))) {
                for (const d of ['1', '3', '5', '7']) {
                  await stepModal.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
                }
              }
              await batchP;
              assert(injStepBatch.hits === 1, `U18: expected 1 injected 503 HTML hit on step-up sync-direct-batch, got ${injStepBatch.hits}`);
              await aliceObj.page.waitForTimeout(200);
            } finally {
              await injStepBatch.cleanup();
            }
            aliceObj.controller.allow403Or409 = false;
            await aliceObj.page.waitForTimeout(500);

            const postRec = await restoreLedger(alice);
            const keptIds = [offNotes[0], offNotes[1], offNotes[3], offNotes[4]].map((n) => postRec.body.transactions.find((t) => t.note === n).id);

            let u18RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 1 || round === 4) && u18RestoreInj) {
                assert(u18RestoreInj.hits === 1, `U18 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u18RestoreInj.hits}`);
                u18RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const kn of [offNotes[0], offNotes[1], offNotes[3], offNotes[4]]) {
                await aliceObj.page.getByText(kn).first().waitFor({ state: 'visible', timeout: 8000 });
              }
              const [s, sb, vA, vB, vBLive, outboxLenA] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(async (uidVal) => {
                  const { storageService } = await import('/src/services/storageService.ts');
                  return storageService.getOfflineDirectOutbox(uidVal).length;
                }, alice.user.id),
              ]);
              assert(outboxLenA === 0, `U18 [round ${round}]: offline outbox not empty (${outboxLenA})`);
              for (const kid of keptIds) {
                const mA = (s.body?.transactions || []).filter((t) => t.id === kid);
                assert(mA.length === 1, `U18 [round ${round}]: kept offline tx ${kid} duplicate count=${mA.length}`);
                assert(vA.txDetails.some((t) => t.id === kid), `U18 [round ${round}]: Vault missing kept offline tx ${kid}`);
              }
              assert((s.body?.contacts || []).some((c) => c.name === `${uid}_UnloadPeer`), `U18 [round ${round}]: UnloadPeer stayed persisted online`);
              assert(!(s.body?.contacts || []).some((c) => c.name === 'OffDelContactU18'), `U18 [round ${round}]: offline-deleted local contact never resurrected after reconnect`);
              assert(!vA.contactIds.some((cid) => cid.includes('OffDelContactU18')), `U18 [round ${round}]: Vault resurrected OffDelContactU18`);
              const setA = s.body.transactions.find((t) => t.id === expDebtIds[0] || t.originalTxId === expDebtIds[0]);
              const setB = sb.body.transactions.find((t) => t.id === expDebtIds[0] || t.originalTxId === expDebtIds[0]);
              assert(!setA?.pendingSettlement && !setB?.pendingSettlement, `U18 [round ${round}]: expired settleClaim stayed cleared on Server`);
              const modA = s.body.transactions.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const modB = sb.body.transactions.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const vModA = vA.txDetails.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const vModB = vB.txDetails.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              const vModBL = vBLive.txDetails.find((t) => t.id === expDebtIds[1] || t.originalTxId === expDebtIds[1]);
              assert(Math.abs(Number(modA?.originalAmount) - 20) <= 0.01 && Math.abs(Number(modB?.originalAmount) - 20) <= 0.01 && !modA?.pendingAmountModification && !modB?.pendingAmountModification, `U18 [round ${round}]: expired mod kept original $20 on both Alice & Bob`);
              assert(Math.abs(Number(vModA?.originalAmount) - 20) <= 0.01 && Math.abs(Number(vModB?.originalAmount) - 20) <= 0.01 && Math.abs(Number(vModBL?.originalAmount) - 20) <= 0.01 && !vModA?.pendingAmountModification && !vModB?.pendingAmountModification, `U18 [round ${round}]: Vault expired mod kept $20`);
              const extA = s.body.transactions.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              const extB = sb.body.transactions.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              const vExtA = vA.txDetails.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              const vExtB = vB.txDetails.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              const vExtBL = vBLive.txDetails.find((t) => t.id === expDebtIds[2] || t.originalTxId === expDebtIds[2]);
              assert(extA?.dueDate === dueIso && extB?.dueDate === dueIso && !extA?.pendingExtension && !extB?.pendingExtension, `U18 [round ${round}]: expired ext kept original dueDate on both Alice & Bob`);
              assert(vExtA?.dueDate === dueIso && vExtB?.dueDate === dueIso && vExtBL?.dueDate === dueIso && !vExtA?.pendingExtension && !vExtB?.pendingExtension && !vExtBL?.pendingExtension, `U18 [round ${round}]: Vault expired ext kept original dueDate across primary & live`);
            }, 'U18: Offline expenses+direct debts/offline-contact-delete (edit/settle-guard/3x-reloads/UNLOAD_BACKUP/Step-Up/flush) + 7d 4-kind expiry stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 1) {
                  u18RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u18RestoreInj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await apiReq('/api/sync/backup', 'POST', {
                    userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                    walletCash: 5000,
                    transactions: (postRec.body?.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
                    clientUpdatedAt: staleIso,
                  }, { token: alice.token, bypassCooldown: true });
                }
                if (round === 4) {
                  u18RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u18RestoreInj;
                }
                return null;
              },
              auth: alice,
              pinCode: '1357',
              requiredTxIds: keptIds,
              absentTxIds: [...expiredNewIds, settleClaimId],
              absentNotes: [offNotes[2], offNotes[5], offNotes[6], ...expiredNewNotes, `${uid}_SettleClaim`],
              expectedWalletCash: expectedOfflineWallet,
              expectedOwedToMe: 107,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 60 },
                { match: `${uid}_UnloadPeer`, tab: 'LOCAL', expectedNet: 0 },
                { match: 'OffPeerU18', tab: 'LOCAL', expectedNet: 47 },
                { match: 'OffDelContactU18', tab: 'LOCAL', absent: true },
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
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: expDebtIds,
                  absentTxIds: [...expiredNewIds, settleClaimId],
                  absentNotes: [...expiredNewNotes, `${uid}_SettleClaim`],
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
            await bobLiveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 19: Creditor Direct Settle, Bilateral FIFO, Cross-Currency Settle, Dated Bilateral Cashflows & Guards -> 15s
      // =======================================================================
      {
        id: 'U19',
        mutatesGlobalFx: true,
        name: 'U19: Creditor direct settle + bilateral FIFO + cross-currency FX + dated bilateral cashflows + settle/delete guards -> 15s',
        run: async () => {
          const uid = nextUid('u19');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U19', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U19', `${uid}_d2`);
          const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie U19', `${uid}_d3`);
          await makeFriends(alice, bob);
          await makeFriends(alice, charlie);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await seedWalletCash(charlie, 30);
          await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 0.92 }).catch(() => {});

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const charlieObj = await openAuthenticatedPage(browser, charlie, `${uid}-c`);
          try {
            // 1. Seed 5 bilateral USD debts Alice -> Bob: D1(40), D2(30), D3(30), D4(25), D5(35) = 160 USD
            const dSpecs = [
              { amt: 40, note: `${uid}_DirCred` },
              { amt: 30, note: `${uid}_FifoBob1` },
              { amt: 30, note: `${uid}_FifoBob2` },
              { amt: 25, note: `${uid}_FifoAlice1` },
              { amt: 35, note: `${uid}_FifoAlice2` },
            ];
            const dIds = [];
            for (const ds of dSpecs) {
              const tid = `tx-${crypto.randomUUID()}`;
              dIds.push(tid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -ds.amt, originalAmount: ds.amt, remainingAmount: ds.amt, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: ds.note },
              }, { token: alice.token });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: tid,
              }, { token: bob.token });
            }

            // Creditor Alice initiates settlement confirmation on D1 (40 -> 15 partial -> 25 full) and Bob approves each!
            await reloadAndWaitRestore(aliceObj.page);
            for (const payAmt of ['15', '25']) {
              const c1 = await ensureFeedCardExpanded(aliceObj.page, dSpecs[0].note);
              await c1.getByRole('button', { name: 'تأكيد السداد' }).click();
              const m1 = aliceObj.page.locator('div.fixed.inset-0').last();
              await m1.locator('input[type="number"]').fill(payAmt);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () => m1.getByRole('button', { name: 'تأكيد السداد' }).click());
              await m1.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

              await reloadAndWaitRestore(bobObj.page);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              const d1BobBan = bobObj.page
                .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
                .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
                .filter({ hasText: toAmountRegex(payAmt) })
                .first();
              await d1BobBan.waitFor({ state: 'visible', timeout: 15000 });
              await d1BobBan.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');

              await reloadAndWaitRestore(aliceObj.page);
            }

            // Bob sends bulk FIFO claim (`تصفية الحساب` from Friends tab -> pays 60 for D2+D3), Alice approves
            // First settle D4+D5? No, settle 60 via Bob claim: D2(30)+D3(30)+D4+D5 = 120 open -> Bob edits amount to 60 in SettleConfirmModal!
            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /الأشخاص والأرصدة/);
            await bobObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const aliceCardOnBob = bobObj.page.locator('div.rounded-2xl', { hasText: alice.user.username }).first();
            await aliceCardOnBob.waitFor({ state: 'visible', timeout: 8000 });
            if ((await aliceCardOnBob.getByRole('button', { name: 'تصفية الحساب' }).count()) === 0) await aliceCardOnBob.locator('h4').first().click();
            await aliceCardOnBob.getByRole('button', { name: 'تصفية الحساب' }).click();
            const bobFifoModal = bobObj.page.locator('div.fixed.inset-0').last();
            await bobFifoModal.locator('input[type="number"]').fill('60');
            await triggerAndWaitApi(bobObj.page, '/api/transactions/create-online', () =>
              bobFifoModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
            );
            await bobFifoModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const claimBanner = aliceObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${bob.user.name}|${bob.user.username}`) })
              .filter({ hasText: 'طلب منك سداد الدين' })
              .filter({ hasText: toAmountRegex('60') })
              .first();
            await claimBanner.waitFor({ state: 'visible', timeout: 15000 });
            await claimBanner.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(aliceObj.page, 'CONFIRM');
            await reloadAndWaitRestore(aliceObj.page);

            // Alice (creditor) initiates FIFO `طلب تصفية الحساب` for the remaining D4+D5 (60 USD) -> Bob approves!
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            const bobCardOnAlice = aliceObj.page.locator('div.rounded-2xl', { hasText: bob.user.username }).first();
            await bobCardOnAlice.waitFor({ state: 'visible', timeout: 8000 });
            if ((await bobCardOnAlice.getByRole('button', { name: 'تصفية الحساب' }).count()) === 0) await bobCardOnAlice.locator('h4').first().click();
            await bobCardOnAlice.getByRole('button', { name: 'تصفية الحساب' }).click();
            const aliceFifoModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () =>
              aliceFifoModal.getByRole('button', { name: 'تأكيد السداد' }).click()
            );
            await aliceFifoModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const aliceFifoBanOnBob = bobObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
              .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
              .filter({ hasText: toAmountRegex('60') })
              .first();
            await aliceFifoBanOnBob.waitFor({ state: 'visible', timeout: 15000 });
            await aliceFifoBanOnBob.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(bobObj.page, 'CONFIRM');

            // 2. Cross-currency EUR bilateral debts paid in USD: Fixed (92 EUR @ 0.92 = 100 USD) + Floating (92 EUR @ 1.15 after shift = 80 USD)
            const fxFixId = `tx-${crypto.randomUUID()}`;
            const fxFltId = `tx-${crypto.randomUUID()}`;
            for (const fx of [
              { id: fxFixId, policy: 'FIXED_AT_CREATION', note: `${uid}_CrossFix` },
              { id: fxFltId, policy: 'FLOATING_MARKET_RATE', note: `${uid}_CrossFlt` },
            ]) {
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: fx.id, contactName: `@${bob.user.username}`, signedAmount: -92, originalAmount: 92, remainingAmount: 92, originalCurrency: 'EUR', settlementRateType: fx.policy, category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: fx.note },
              }, { token: alice.token });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: fx.id,
              }, { token: bob.token });
            }
            // Shift EUR rate from 0.92 -> 1.15
            await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 1.15 });
            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /الأشخاص والأرصدة/);
            await triggerAndWaitApi(bobObj.page, '/api/rates/status', () =>
              bobObj.page.locator('button[title="تحديث السعر الحي"]').first().click()
            ).catch(() => {});

            // Bob pays CrossFix in USD (=100 USD) and CrossFlt in USD (=80 USD) -> Alice accepts both
            for (const [fxNote, expectedUsd] of [[`${uid}_CrossFix`, '100'], [`${uid}_CrossFlt`, '80']]) {
              const fxCard = await ensureFeedCardExpanded(bobObj.page, fxNote);
              await fxCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
              const fxModal = bobObj.page.locator('div.fixed.inset-0').last();
              await fxModal.locator('select[title="اختر عملة السداد"]').selectOption('USD');
              await bobObj.page.waitForTimeout(100);
              const convertedPayVal = await fxModal.locator('input[type="number"]').inputValue();
              assert(Math.abs(Number(convertedPayVal) - Number(expectedUsd)) <= 0.25, `U19: ${fxNote} USD input=${convertedPayVal} vs ${expectedUsd}`);
              await triggerAndWaitApi(bobObj.page, '/api/transactions/create-online', () =>
                fxModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
              );
              await fxModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

              await reloadAndWaitRestore(aliceObj.page);
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              const fxBanner = aliceObj.page
                .locator('main div.rounded-2xl', { hasText: new RegExp(`${bob.user.name}|${bob.user.username}`) })
                .filter({ hasText: 'طلب منك سداد الدين' })
                .filter({ hasText: toAmountRegex(expectedUsd) })
                .first();
              await fxBanner.waitFor({ state: 'visible', timeout: 15000 });
              await fxBanner.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(aliceObj.page, 'CONFIRM');
              await reloadAndWaitRestore(bobObj.page);
              await clickDesktopTab(bobObj.page, /الأشخاص والأرصدة/);
              await triggerAndWaitApi(bobObj.page, '/api/rates/status', () =>
                bobObj.page.locator('button[title="تحديث السعر الحي"]').first().click()
              ).catch(() => {});
            }

            // 2b. Creditor (Alice) DIRECT cross-currency settle (`تأكيد السداد`) on Fixed (46 EUR -> 50 USD) & Floating (46 EUR @ 1.15 = 40 USD)!
            await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 0.92 });
            const dirFxFixId = `tx-${crypto.randomUUID()}`;
            const dirFxFltId = `tx-${crypto.randomUUID()}`;
            for (const dfx of [
              { id: dirFxFixId, policy: 'FIXED_AT_CREATION', note: `${uid}_CrossDirFix` },
              { id: dirFxFltId, policy: 'FLOATING_MARKET_RATE', note: `${uid}_CrossDirFlt` },
            ]) {
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
                transaction: { id: dfx.id, contactName: `@${bob.user.username}`, signedAmount: -46, originalAmount: 46, remainingAmount: 46, originalCurrency: 'EUR', settlementRateType: dfx.policy, category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: dfx.note },
              }, { token: alice.token });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: dfx.id,
              }, { token: bob.token });
            }
            // Shift EUR 0.92 -> 1.15 -> Alice wallet syncs rates and directly settles both EUR debts in USD!
            await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 1.15 });
            await reloadAndWaitRestore(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await triggerAndWaitApi(aliceObj.page, '/api/rates/status', () =>
              aliceObj.page.locator('button[title="تحديث السعر الحي"]').first().click()
            ).catch(() => {});
            for (const [dfxNote, expectedUsd] of [[`${uid}_CrossDirFix`, '50'], [`${uid}_CrossDirFlt`, '40']]) {
              const cDirFx = await ensureFeedCardExpanded(aliceObj.page, dfxNote);
              await cDirFx.getByRole('button', { name: 'تأكيد السداد' }).click();
              const mDirFx = aliceObj.page.locator('div.fixed.inset-0').last();
              await mDirFx.locator('select[title="اختر عملة السداد"]').selectOption('USD');
              await aliceObj.page.waitForTimeout(100);
              const val = await mDirFx.locator('input[type="number"]').inputValue();
              assert(Math.abs(Number(val) - Number(expectedUsd)) <= 0.25, `U19 direct cross-FX: ${dfxNote} USD input=${val} vs ${expectedUsd}`);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () =>
                mDirFx.getByRole('button', { name: 'تأكيد السداد' }).click()
              );
              await mDirFx.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

              await reloadAndWaitRestore(bobObj.page);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              const dfxBobBan = bobObj.page
                .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
                .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
                .filter({ hasText: toAmountRegex(expectedUsd) })
                .first();
              await dfxBobBan.waitFor({ state: 'visible', timeout: 15000 });
              await dfxBobBan.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');

              await reloadAndWaitRestore(aliceObj.page);
              await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
              await triggerAndWaitApi(aliceObj.page, '/api/rates/status', () =>
                aliceObj.page.locator('button[title="تحديث السعر الحي"]').first().click()
              ).catch(() => {});
            }

            // 2c. Multi-currency bilateral FIFO (`settle-multi-debt` across USD + EUR) -> net cash 0 (-10 - 8 + 18)
            const mfUsdId = `tx-${crypto.randomUUID()}`;
            const mfEurId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: mfUsdId, contactName: `@${bob.user.username}`, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_MultiFifoUsd` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: mfUsdId,
            }, { token: bob.token });
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: mfEurId, contactName: `@${bob.user.username}`, signedAmount: -8, originalAmount: 9.2, remainingAmount: 9.2, originalCurrency: 'EUR', settlementRateType: 'FLOATING_MARKET_RATE', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_MultiFifoEur` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: mfEurId,
            }, { token: bob.token });
            const mfIdemKey = `mf_idem_${uid}_${crypto.randomUUID()}`;
            const mfRes = await apiReq('/api/transactions/settle-multi-debt', 'POST', {
              payerUsername: bob.user.username, recipientUsername: alice.user.username, paymentAmount: 18, paymentCurrency: 'USD', debtTransactionIds: [mfUsdId, mfEurId], idempotencyKey: mfIdemKey,
            }, { token: alice.token });
            assert(mfRes.status === 200 && mfRes.body?.settledTxIds?.length >= 2, `U19: multi-currency FIFO settled USD+EUR (${JSON.stringify(mfRes.body)})`);
            // Immediate idempotent replay must return 200 with isIdempotentReplay=true without double settlement!
            const mfReplay = await apiReq('/api/transactions/settle-multi-debt', 'POST', {
              payerUsername: bob.user.username, recipientUsername: alice.user.username, paymentAmount: 18, paymentCurrency: 'USD', debtTransactionIds: [mfUsdId, mfEurId], idempotencyKey: mfIdemKey,
            }, { token: alice.token });
            assert(mfReplay.status === 200 && mfReplay.body?.isIdempotentReplay === true, `U19: settle-multi-debt idempotency replay expected 200 & isIdempotentReplay=true (got ${mfReplay.status}, ${JSON.stringify(mfReplay.body)})`);

            // 2d. Zero-decimal LBP minimum (1 LBP vs 0.5 LBP) in SettleConfirmModal + partial-repayment + settle-multi-debt
            const lbpId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: lbpId, contactName: `@${bob.user.username}`, signedAmount: -1.12, originalAmount: 100000, remainingAmount: 100000, originalCurrency: 'LBP', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_LbpZeroDec` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: lbpId,
            }, { token: bob.token });
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const lbpSubPr = await apiReq('/api/transactions/partial-repayment', 'POST', {
              debtTransactionId: lbpId, actorUsername: alice.user.username, payerUsername: bob.user.username, recipientUsername: alice.user.username, paymentAmount: 0.5, paymentCurrency: 'LBP', currency: 'LBP',
            }, { token: alice.token });
            assert(lbpSubPr.status === 400 && lbpSubPr.body?.belowMinimumAmount, `U19: partial-repayment rejected 0.5 LBP (${lbpSubPr.status})`);
            const lbpSubMulti = await apiReq('/api/transactions/settle-multi-debt', 'POST', {
              payerUsername: bob.user.username, recipientUsername: alice.user.username, paymentAmount: 0.5, paymentCurrency: 'LBP', debtTransactionIds: [lbpId],
            }, { token: alice.token });
            assert(lbpSubMulti.status === 400 && lbpSubMulti.body?.belowMinimumAmount, `U19: settle-multi-debt rejected 0.5 LBP (${lbpSubMulti.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;

            await reloadAndWaitRestore(aliceObj.page);
            const lbpCard = await ensureFeedCardExpanded(aliceObj.page, `${uid}_LbpZeroDec`);
            await lbpCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const lbpModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await lbpModal.locator('input[type="number"]').fill('0.5');
            await lbpModal.getByText(/الحد الأدنى للسداد هو 1 LBP/).first().waitFor({ state: 'visible', timeout: 5000 });
            assert(await lbpModal.locator('button').last().isDisabled(), 'U19: SettleConfirmModal disabled for 0.5 LBP');
            await lbpModal.locator('input[type="number"]').fill('100000');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () => lbpModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await lbpModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const lbpBobBan = bobObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
              .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
              .first();
            await lbpBobBan.waitFor({ state: 'visible', timeout: 15000 });
            await lbpBobBan.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(bobObj.page, 'CONFIRM');
            await reloadAndWaitRestore(aliceObj.page);

            // 3. Dated bilateral EXPENSE_REQ (45 USD, Alice owes Bob) & INCOME_REQ (55 USD, Bob owes Alice)
            const bilDatedExpNote = `${uid}_BilDatedExp`;
            const bilDatedIncNote = `${uid}_BilDatedInc`;
            await createBilateralViaUI(aliceObj.page, { kind: 'EXPENSE_REQ', dated: true, friendUsername: bob.user.username, amount: '45', note: bilDatedExpNote });
            await createBilateralViaUI(aliceObj.page, { kind: 'INCOME_REQ', dated: true, friendUsername: bob.user.username, amount: '55', note: bilDatedIncNote });
            const preAccA = await restoreLedger(alice);
            const preAccB = await restoreLedger(bob);
            const cashBeforeDatedAcceptA = Number(preAccA.body.walletCash);
            const cashBeforeDatedAcceptB = Number(preAccB.body.walletCash);

            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const dn of [bilDatedExpNote, bilDatedIncNote]) {
              const bBan = bobObj.page.locator('main div.rounded-2xl', { hasText: dn }).first();
              await bBan.waitFor({ state: 'visible', timeout: 12000 });
              await bBan.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(100);
            }
            const [postAccA, postAccB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
            assert(Math.abs(Number(postAccA.body.walletCash) - cashBeforeDatedAcceptA) <= 0.02, 'U19: dated bilateral acceptance moved 0 Alice cash');
            assert(Math.abs(Number(postAccB.body.walletCash) - cashBeforeDatedAcceptB) <= 0.02, 'U19: dated bilateral acceptance moved 0 Bob cash');

            // Alice settles dated EXPENSE_REQ (claim -> Bob approves) AND collects dated INCOME_REQ directly (`تأكيد السداد`)!
            await reloadAndWaitRestore(aliceObj.page);
            const expCard = await ensureFeedCardExpanded(aliceObj.page, bilDatedExpNote);
            await expCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
            const expModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () => expModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click());
            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const expSettleBan = bobObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
              .filter({ hasText: 'طلب منك سداد الدين' })
              .filter({ hasText: toAmountRegex('45') })
              .first();
            await expSettleBan.waitFor({ state: 'visible', timeout: 15000 });
            await expSettleBan.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(bobObj.page, 'CONFIRM');

            await reloadAndWaitRestore(aliceObj.page);
            const incCard = await ensureFeedCardExpanded(aliceObj.page, bilDatedIncNote);
            await incCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const incModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () => incModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await incModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
            await reloadAndWaitRestore(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const incSettleBan = bobObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
              .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
              .filter({ hasText: toAmountRegex('55') })
              .first();
            await incSettleBan.waitFor({ state: 'visible', timeout: 15000 });
            await incSettleBan.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(bobObj.page, 'CONFIRM');

            // 4. Guards on Charlie (wallet=30 initially):
            // Create confirmed 50 USD debt Alice -> Charlie (Charlie wallet becomes 30+50=80), then Charlie takes direct BORROW 30 on LocalBorGuard (+30 -> 110) + spends 90? No: let's add +40 INCOME -> +30 BORROW -> -130 EXPENSE => net wallet = 30+50+40+30-130 = 20 USD!
            // With wallet = 20, deleting BOTH direct INCOME(40) AND unsettled direct BORROW(30) are blocked in UI & server!
            const chDebtId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
              transaction: { id: chDebtId, contactName: `@${charlie.user.username}`, signedAmount: -50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_GuardDebt` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: charlie.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: chDebtId,
            }, { token: charlie.token });
            await createDirectViaUI(charlieObj.page, { kind: 'INCOME', dated: false, amount: '40', note: `${uid}_GuardInc40` });
            await createDirectViaUI(charlieObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocalBorGuard', amount: '30', note: `${uid}_GuardBor30` });
            await createDirectViaUI(charlieObj.page, { kind: 'EXPENSE', dated: false, amount: '130', note: `${uid}_GuardExp130` });

            await reloadAndWaitRestore(charlieObj.page);
            // Guard 4a: Delete INCOME 40 AND direct BORROW 30 blocked when wallet=20 (< 40 and < 30)
            for (const gNote of [`${uid}_GuardInc40`, `${uid}_GuardBor30`]) {
              const gCard = await ensureFeedCardExpanded(charlieObj.page, gNote);
              await gCard.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().click();
              const delGuardModal = charlieObj.page.locator('div.fixed.inset-0').last();
              await delGuardModal.getByText(/لا يمكن حذف هذه/).waitFor({ state: 'visible', timeout: 5000 });
              assert((await delGuardModal.getByRole('button', { name: /تأكيد الحذف/ }).count()) === 0, `U19: confirm delete hidden when negative-cash blocked (${gNote})`);
              await delGuardModal.getByRole('button', { name: /فهمت ذلك/ }).click();
              await delGuardModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            }
            const chPostGuards = await restoreLedger(charlie);
            const guardIncId = chPostGuards.body.transactions.find((t) => t.note === `${uid}_GuardInc40`).id;
            const guardBorId = chPostGuards.body.transactions.find((t) => t.note === `${uid}_GuardBor30`).id;
            charlieObj.controller.allowExpectedNetworkErrors = true;
            for (const gid of [guardIncId, guardBorId]) {
              const srvDelNeg = await apiReq('/api/transactions/delete-direct', 'POST', {
                userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, transactionId: gid,
              }, { token: charlie.token });
              assert(srvDelNeg.status === 400 || srvDelNeg.status === 403, `U19: server blocked negative-cash delete for ${gid} (${srvDelNeg.status})`);
            }

            // Guard 4a-extra: Partially-settled direct BORROW deletion negative-cash guard vs allowed deletion (net Charlie wallet remains 20!)
            const chPartBorId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, mode: 'ONLINE',
              transaction: { id: chPartBorId, contactId: `c-local-${uid}-pb`, contactName: 'LocalPartBorGuard', signedAmount: 20, originalAmount: 20, remainingAmount: 20, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'THEY_GAVE_YOU', isDirectDebt: true, mode: 'ONLINE', date: new Date().toISOString(), note: `${uid}_PartBor20` },
            }, { token: charlie.token }); // 20+20=40
            const chTempExpId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, mode: 'ONLINE',
              transaction: { id: chTempExpId, contactId: 'c-direct-cashflow', contactName: 'مصاريف نقدية', signedAmount: -30, originalAmount: 30, originalCurrency: 'USD', category: 'Other', flowType: 'EXPENSE', isDirectCashflow: true, mode: 'ONLINE', date: new Date().toISOString(), note: `${uid}_TempExp30` },
            }, { token: charlie.token }); // 40-30=10
            await apiReq('/api/transactions/settle-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, mode: 'ONLINE',
              settlements: [{ transactionId: chPartBorId, debtAmount: 5 }],
            }, { token: charlie.token }); // 10-5=5, remaining=15
            const srvDelPartBlk = await apiReq('/api/transactions/delete-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, transactionId: chPartBorId, mode: 'ONLINE',
            }, { token: charlie.token });
            assert(srvDelPartBlk.status === 400, `U19: partially-settled direct BORROW delete blocked when cash 5 < remaining 15 (got ${srvDelPartBlk.status})`);
            // Add +30 INCOME (cash 5+30=35 >= 15) -> deleting partially-settled BORROW succeeds (cash 35-15=20, zero trace!)
            await apiReq('/api/transactions/create-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, mode: 'ONLINE',
              transaction: { id: `tx-${crypto.randomUUID()}`, contactId: 'c-direct-cashflow', contactName: 'عوائد نقدية', signedAmount: 30, originalAmount: 30, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', isDirectCashflow: true, mode: 'ONLINE', date: new Date().toISOString(), note: `${uid}_TempInc30` },
            }, { token: charlie.token });
            const srvDelPartOk = await apiReq('/api/transactions/delete-direct', 'POST', {
              userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, transactionId: chPartBorId, mode: 'ONLINE',
            }, { token: charlie.token });
            assert(srvDelPartOk.status === 200 && Math.abs(Number(srvDelPartOk.body?.walletCash) - 20) <= 0.05, `U19: partially-settled direct BORROW deleted once cash >= remaining (${JSON.stringify(srvDelPartOk.body)})`);
            await reloadAndWaitRestore(charlieObj.page);

            // Guard 4b: Overpayment, <0.05 paid, <0.05 remaining, insufficient wallet in SettleConfirmModal
            const chCard = await ensureFeedCardExpanded(charlieObj.page, `${uid}_GuardDebt`);
            await chCard.getByRole('button', { name: /تأكيد السداد|طلب تأكيد السداد/ }).first().click().catch(async () => {
              await chCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
            });
            const sm = charlieObj.page.locator('div.fixed.inset-0').last();
            const smIn = sm.locator('input[type="number"]');
            // Insufficient wallet (50 > 20)
            await charlieObj.page.getByText(/رصيد المحفظة غير كافٍ/).first().waitFor({ state: 'visible', timeout: 5000 });
            assert(await sm.locator('button').last().isDisabled(), 'U19: settle disabled on insufficient wallet (50 > 20)');
            // Overpayment (60 > 50)
            await smIn.fill('60');
            await charlieObj.page.getByText(/أكبر من قيمة الدين المتبقي/).first().waitFor({ state: 'visible', timeout: 5000 });
            assert(await sm.locator('button').last().isDisabled(), 'U19: settle disabled on overpayment');
            // Below 0.05 min (0.02)
            await smIn.fill('0.02');
            await charlieObj.page.getByText(/الحد الأدنى للسداد هو 0\.05/).first().waitFor({ state: 'visible', timeout: 5000 });
            assert(await sm.locator('button').last().isDisabled(), 'U19: settle disabled below 0.05');
            // Remaining below 0.05 (49.98 -> rem 0.02)
            await smIn.fill('49.98');
            await charlieObj.page.getByText(/المتبقي بعد السداد الجزئي.*أقل من 0\.05/).first().waitFor({ state: 'visible', timeout: 5000 });
            assert(await sm.locator('button').last().isDisabled(), 'U19: settle disabled when remaining < 0.05');
            // Cancel modal and close
            await sm.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
            await sm.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

            // Guard 4c: Duplicate pending settlement claim blocked + 3 settlement claims / 24h limit enforced!
            for (let attempt = 1; attempt <= 3; attempt++) {
              const cOpen = await ensureFeedCardExpanded(charlieObj.page, `${uid}_GuardDebt`);
              await cOpen.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
              const cm = charlieObj.page.locator('div.fixed.inset-0').last();
              await cm.locator('input[type="number"]').fill('5');
              await triggerAndWaitApi(charlieObj.page, '/api/transactions/create-online', () =>
                cm.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
              );
              await cm.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

              if (attempt === 1) {
                // Attempt duplicate settlement claim while #1 is still PENDING_APPROVAL!
                const dupBtn = (await ensureFeedCardExpanded(charlieObj.page, `${uid}_GuardDebt`)).getByRole('button', { name: /طلب تأكيد السداد|قيد الانتظار/ }).first();
                const dupDisabled = await dupBtn.isDisabled().catch(() => false);
                const srvDup = await apiReq('/api/transactions/create-online', 'POST', {
                  senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: alice.user.username,
                  transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${alice.user.username}`, subType: 'SETTLEMENT', debtTransactionId: chDebtId, signedAmount: -5, originalAmount: 5, remainingAmount: 5, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_DupSettle` },
                }, { token: charlie.token });
                assert(dupDisabled || [400, 409, 429].includes(srvDup.status), `U19: duplicate pending settlement blocked (uiDisabled=${dupDisabled}, srvStatus=${srvDup.status})`);
              }

              // Alice rejects claim
              await reloadAndWaitRestore(aliceObj.page);
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              const cBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: new RegExp(`${charlie.user.name}|${charlie.user.username}`) }).filter({ hasText: 'طلب منك سداد الدين' }).first();
              await cBan.waitFor({ state: 'visible', timeout: 12000 });
              await cBan.getByRole('button', { name: 'رفض', exact: true }).click();
              await confirmVerificationModal(aliceObj.page, 'REJECT');
              await reloadAndWaitRestore(charlieObj.page);
            }

            // 4th claim within 24h must be blocked in UI + Server (429)!
            const card4th = await ensureFeedCardExpanded(charlieObj.page, `${uid}_GuardDebt`);
            await card4th.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
            const m4 = charlieObj.page.locator('div.fixed.inset-0').last();
            await m4.locator('input[type="number"]').fill('5');
            assert(await m4.locator('button').last().isDisabled(), 'U19: 4th settlement claim disabled by 3/24h limit in UI');
            await m4.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
            await m4.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            const srv4th = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: alice.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${alice.user.username}`, subType: 'SETTLEMENT', debtTransactionId: chDebtId, signedAmount: -5, originalAmount: 5, remainingAmount: 5, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_4thClaim` },
            }, { token: charlie.token });
            assert(srv4th.status === 429, `U19: 4th settlement claim rejected by server 429 (got ${srv4th.status})`);
            charlieObj.controller.allowExpectedNetworkErrors = false;

            // Clean remaining balances check:
            // Alice: 4940 -100 (2 direct cross-FX loans) +90 (50 Fixed + 40 Floating direct settles) -18 (multi-FIFO) +18 (multi-FIFO) -1.12 +1.12 (LBP) = 4930; owed=50 (Charlie)
            // Bob:   5010 +100 -90 +18 -18 +1.12 -1.12 = 5020; owed=0, youOwe=0
            // Charlie: 20; youOwe=50
            await bobObj.page.waitForTimeout(1600);
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              const [sA, sB, sC] = await Promise.all([restoreLedger(alice), restoreLedger(bob), restoreLedger(charlie)]);
              for (const id of [...dIds, fxFixId, fxFltId, dirFxFixId, dirFxFltId, mfUsdId, mfEurId, lbpId]) {
                const isNonSettleMatch = (t) =>
                  (t.id === id || t.originalTxId === id) &&
                  t.subType !== 'SETTLEMENT' &&
                  t.subType !== 'FULL_SETTLEMENT' &&
                  !String(t.id || '').startsWith('tx-settle-') &&
                  !t.debtTransactionId;
                const mA = sA.body.transactions.filter(isNonSettleMatch);
                const mB = sB.body.transactions.filter(isNonSettleMatch);
                assert(mA.length === 1 && mA[0]?.settled === true, `U19 [round ${round}] Alice: ${id} single & settled (count=${mA.length})`);
                assert(mB.length === 1 && mB[0]?.settled === true, `U19 [round ${round}] Bob: ${id} single & settled (count=${mB.length})`);
              }
              assert(sA.body.transactions.find((t) => t.note === bilDatedExpNote)?.settled === true, `U19 [round ${round}]: dated EXPENSE_REQ settled`);
              assert(sA.body.transactions.find((t) => t.note === bilDatedIncNote)?.settled === true, `U19 [round ${round}]: dated INCOME_REQ collected`);
              const chDebtC = sC.body.transactions.find(
                (t) =>
                  (t.id === chDebtId || t.originalTxId === chDebtId) &&
                  t.subType !== 'SETTLEMENT' &&
                  t.subType !== 'FULL_SETTLEMENT' &&
                  !String(t.id || '').startsWith('tx-settle-') &&
                  !t.debtTransactionId
              );
              assert(
                !chDebtC?.settled &&
                  Math.abs(Number(chDebtC?.remainingAmount ?? chDebtC?.originalAmount) - 50) <= 0.01,
                `U19 [round ${round}]: Charlie 50 USD debt untouched by blocked claims`
              );
            }, 'U19: Creditor direct settle + bilateral FIFO + cross-currency FX (claim & direct) + LBP zero-dec + dated bilateral + guards stable across 15s', {
              auth: alice,
              requiredTxIds: [...dIds, fxFixId, fxFltId, dirFxFixId, dirFxFltId, mfUsdId, mfEurId, lbpId, chDebtId],
              expectedWalletCash: 4930,
              cashTolerance: 0.5,
              expectedOwedToMe: 50,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                { match: charlie.user.username, altMatch: charlie.user.name, tab: 'FRIENDS', expectedNet: 50 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: [...dIds, fxFixId, fxFltId, dirFxFixId, dirFxFltId, mfUsdId, mfEurId, lbpId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5020,
                  cashTolerance: 0.5,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
                {
                  auth: charlie,
                  page: charlieObj.page,
                  requiredTxIds: [chDebtId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 20,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 80,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -50 },
                    { match: 'LocalBorGuard', tab: 'LOCAL', expectedNet: -30 },
                  ],
                },
              ],
            });
          } finally {
            await apiReq('/api/test/set-rate', 'POST', { resetAll: true }).catch(() => {});
            await aliceObj.context.close();
            await bobObj.context.close();
            await charlieObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 20: Pre-Accept Negotiate, 3 Counter-Neg Limit, Wallet Increase Block, Partial-Paid Edits, Dated Cashflow Mod, 3 Pending Edits/24h, Waivers -> 15s
      // =======================================================================
      {
        id: 'U20',
        name: 'U20: Pre-accept negotiate + 3 counter-rounds/24h + wallet increase guard + partial-paid edit bounds + dated mod + 3 pending-edits/24h + bilateral/reversed/local waivers -> 15s',
        run: async () => {
          const uid = nextUid('u20');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U20', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U20', `${uid}_d2`);
          const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie U20', `${uid}_d3`);
          await makeFriends(alice, bob);
          await makeFriends(alice, charlie);
          await makeFriends(bob, charlie);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await seedWalletCash(charlie, 40);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          const charlieObj = await openAuthenticatedPage(browser, charlie, `${uid}-c`);
          try {
            // 1. Pre-accept negotiation (`مفاوضة` on INCOMING_PENDING): Alice lends Bob 80 -> Bob negotiates 65 -> Alice accepts!
            const preNegNote = `${uid}_PreNeg`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: '80', note: preNegNote });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const preNegBan = bobObj.page.locator('main div.rounded-2xl', { hasText: preNegNote }).first();
            await preNegBan.waitFor({ state: 'visible', timeout: 8000 });
            await preNegBan.getByRole('button', { name: 'مفاوضة', exact: true }).click();
            const preNegModal = bobObj.page.locator('div.fixed.inset-0').last();
            await preNegModal.locator('input[type="number"]').fill('65');
            await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () =>
              preNegModal.locator('button[type="submit"]').click()
            );

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const accPreBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: '65' }).first();
            await accPreBan.waitFor({ state: 'visible', timeout: 8000 });
            const injU20Retry = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 502 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () =>
                accPreBan.getByRole('button', { name: 'قبول', exact: true }).click()
              );
            } finally {
              assert(injU20Retry.hits === 1, `U20: expected 1 injected 502 HTML hit on PreNeg ACCEPT, got ${injU20Retry.hits}`);
              await injU20Retry.cleanup();
            }
            // Alice: 5000 - 80 + 15 = 4935; Bob: 5000 + 65 = 5065

            // 2. 3 counter-negotiations / 24h limit + insufficient wallet accept block on Charlie
            const cntId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
              transaction: { id: cntId, contactName: `@${charlie.user.username}`, signedAmount: -20, originalAmount: 20, remainingAmount: 20, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Counter3` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: charlie.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: cntId,
            }, { token: charlie.token });
            // Alice = 4915; Charlie = 60

            // Round 1: Charlie -> 22
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            const cCard = await ensureFeedCardExpanded(charlieObj.page, `${uid}_Counter3`);
            await cCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
            const cM1 = charlieObj.page.locator('div.fixed.inset-0').last();
            await cM1.locator('input[type="number"]').fill('22');
            await triggerAndWaitApi(charlieObj.page, '/api/transactions/modify-debt', () => cM1.locator('button[type="submit"]').click());

            // Round 2: Alice counter-negotiates from INCOMING_MODIFICATION (`مفاوضة`) without rejecting -> 25
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const aModBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: '22' }).first();
            await aModBan.waitFor({ state: 'visible', timeout: 8000 });
            await aModBan.getByRole('button', { name: 'مفاوضة', exact: true }).click();
            const aM2 = aliceObj.page.locator('div.fixed.inset-0').last();
            await aM2.locator('input[type="number"]').fill('25');
            const r2Res = await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => aM2.locator('button[type="submit"]').click());
            const r2Body = await r2Res.json().catch(() => null);
            const srvChAfterR2 = await restoreLedger(charlie);
            const srvChTxR2 = srvChAfterR2.body.transactions.find((t) => t.id === cntId || t.originalTxId === cntId);
            assert(
              Number(srvChTxR2?.pendingAmountModification?.newAmount) === 25,
              `U20 Round 2: Charlie server pending mod expected 25, got=${JSON.stringify(srvChTxR2?.pendingAmountModification)} r2Body=${JSON.stringify(r2Body)}`
            );

            // Round 3: Charlie counter-negotiates from INCOMING_MODIFICATION -> 23
            const chReloadRestore = charlieObj.page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 10000 }).catch(() => null);
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await chReloadRestore;
            await waitForAuthenticatedShell(charlieObj.page);
            await clickDesktopTab(charlieObj.page, /سجل المعاملات/);
            const cModBan = charlieObj.page.locator('main div.rounded-2xl', { hasText: '25' }).first();
            await cModBan.waitFor({ state: 'visible', timeout: 8000 });
            await cModBan.getByRole('button', { name: 'مفاوضة', exact: true }).click();
            const cM3 = charlieObj.page.locator('div.fixed.inset-0').last();
            await cM3.locator('input[type="number"]').fill('23');
            await triggerAndWaitApi(charlieObj.page, '/api/transactions/modify-debt', () => cM3.locator('button[type="submit"]').click());

            // Now 3/24h rounds reached -> Alice sees disabled `مفاوضة` + 4th server attempt rejected 429; Alice clicks `قبول` (23 -> Alice 4912, Charlie 63)!
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const aModBan3 = aliceObj.page.locator('main div.rounded-2xl', { hasText: '23' }).first();
            await aModBan3.waitFor({ state: 'visible', timeout: 8000 });
            assert(await aModBan3.getByRole('button', { name: 'مفاوضة', exact: true }).isDisabled(), 'U20: 4th counter-negotiation disabled by 3/24h limit');
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const srv4thNeg = await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: cntId, actorUsername: alice.user.username, counterpartyUsername: charlie.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 24, currency: 'USD', fromNegotiation: true,
            }, { token: alice.token });
            assert(srv4thNeg.status === 429 || srv4thNeg.status === 400, `U20: 4th negotiation rejected by server (status=${srv4thNeg.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;
            // 2-shot 503 HTML surgical rollback on Counter3 ACCEPT (`23`) -> polite toast + Vault keeps Counter3 at 20 with pending 23 intact -> clean accept
            {
              const injU20Fail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => aModBan3.getByRole('button', { name: 'قبول', exact: true }).click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U20 modify-debt ACCEPT 2-shot 503 surgical rollback', { injector: injU20Fail, expectedHits: 2 });
              } finally {
                assert(injU20Fail.hits === 2, `U20: expected 2 injected 503 HTML hits on modify-debt rollback, got ${injU20Fail.hits}`);
                await injU20Fail.cleanup();
              }
              await aliceObj.page.waitForTimeout(300);
              const vAfterU20Fail = await captureVaultSnapshot(aliceObj.page, alice.user.id);
              const cntVault = vAfterU20Fail.txDetails.find((t) => t.id === cntId || t.originalTxId === cntId);
              assert(Math.abs(Number(cntVault?.originalAmount) - 20) <= 0.01 && Number(cntVault?.pendingAmountModification?.newAmount) === 23, `U20: Vault rolled Counter3 back to 20 with pending mod 23 (got amt=${cntVault?.originalAmount}, pending=${cntVault?.pendingAmountModification?.newAmount})`);
            }
            const aModBan3Retry = aliceObj.page.locator('main div.rounded-2xl', { hasText: '23' }).first();
            await aModBan3Retry.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => aModBan3Retry.getByRole('button', { name: 'قبول', exact: true }).click());

            // 2b. Insufficient wallet block accepting increase: Charlie lends Bob 10 (Charlie=53), Charlie spends 48 direct Expense (Charlie=5), Bob requests 30 (+20 > 5) -> Charlie Accept disabled + 400!
            const chLenId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: bob.user.username,
              transaction: { id: chLenId, contactName: `@${bob.user.username}`, signedAmount: -10, originalAmount: 10, remainingAmount: 10, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_ChLen` },
            }, { token: charlie.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: charlie.user.username, actionType: 'CONFIRM', transactionId: chLenId,
            }, { token: bob.token });
            // Bob=5065+10=5075; Charlie=63-10=53 -> spend 48 EXPENSE -> Charlie=5
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            await createDirectViaUI(charlieObj.page, { kind: 'EXPENSE', dated: false, amount: '48', note: `${uid}_ChSpend48` });
            await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: chLenId, actorUsername: bob.user.username, counterpartyUsername: charlie.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 30, currency: 'USD',
            }, { token: bob.token });
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            await clickDesktopTab(charlieObj.page, /سجل المعاملات/);
            const chIncBan = charlieObj.page.locator('main div.rounded-2xl', { hasText: '30' }).first();
            await chIncBan.waitFor({ state: 'visible', timeout: 8000 });
            assert(await chIncBan.getByRole('button', { name: 'قبول', exact: true }).isDisabled(), 'U20: Charlie Accept disabled when increase +20 > wallet 5');
            charlieObj.controller.allowExpectedNetworkErrors = true;
            const chSrvInc = await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: chLenId, actorUsername: charlie.user.username, counterpartyUsername: bob.user.username, actionType: 'ACCEPT',
            }, { token: charlie.token });
            assert(chSrvInc.status === 400 && chSrvInc.body?.insufficientWalletCash, `U20: server blocked insufficient wallet increase accept (${chSrvInc.status})`);
            charlieObj.controller.allowExpectedNetworkErrors = false;
            await triggerAndWaitApi(charlieObj.page, '/api/transactions/modify-debt', () => chIncBan.getByRole('button', { name: 'رفض', exact: true }).click());

            // 2c. Insufficient wallet block on debtor reduction: Alice lends Charlie 20 (chRedId), Charlie spends 20 (Charlie=5 < 15 needed for 20->5)
            const chRedNote = `${uid}_RedBlock`;
            const chRedId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
              transaction: { id: chRedId, contactName: `@${charlie.user.username}`, signedAmount: -20, originalAmount: 20, remainingAmount: 20, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: chRedNote },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: charlie.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: chRedId,
            }, { token: charlie.token });
            // Alice: 4912 - 20 = 4892; Charlie: 5 + 20 = 25 -> spend 20 EXPENSE -> Charlie = 5
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            await createDirectViaUI(charlieObj.page, { kind: 'EXPENSE', dated: false, amount: '20', note: `${uid}_ChSpend20` });

            // Charlie (debtor, wallet 5) proposes reduction 20 -> 5 (delta -15); Alice clicking Accept hits server 400 insufficientWalletCash (debtor outflow)
            const chRedCard = await ensureFeedCardExpanded(charlieObj.page, chRedNote);
            await chRedCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
            const chRedM = charlieObj.page.locator('div.fixed.inset-0').last();
            await chRedM.locator('input[type="number"]').fill('5');
            await triggerAndWaitApi(charlieObj.page, '/api/transactions/modify-debt', () => chRedM.locator('button[type="submit"]').click());

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            const aRedBan = aliceObj.page.locator('main div.rounded-2xl', { hasText: '5 USD' }).filter({ hasText: charlie.user.username }).first();
            await aRedBan.waitFor({ state: 'visible', timeout: 8000 });
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const aSrvRed = await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: chRedId, actorUsername: alice.user.username, counterpartyUsername: charlie.user.username, actionType: 'ACCEPT',
            }, { token: alice.token });
            assert(aSrvRed.status === 400 && aSrvRed.body?.insufficientWalletCash, `U20: server blocked accepting debtor reduction with debtor wallet 5 < 15 (${aSrvRed.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => aRedBan.getByRole('button', { name: 'رفض', exact: true }).click());

            // Creditor sends reduction proposal (requireApproval) -> Debtor (Charlie, wallet 5) sees disabled Accept in UI + server 400
            await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: chRedId, actorUsername: alice.user.username, counterpartyUsername: charlie.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 5, currency: 'USD', requireApproval: true,
            }, { token: alice.token });
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            await clickDesktopTab(charlieObj.page, /سجل المعاملات/);
            const chDecBan = charlieObj.page.locator('main div.rounded-2xl', { hasText: '5 USD' }).filter({ hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) }).first();
            await chDecBan.waitFor({ state: 'visible', timeout: 8000 });
            assert(await chDecBan.getByRole('button', { name: 'قبول', exact: true }).isDisabled(), 'U20: Charlie Accept disabled when debtor reduction -15 > wallet 5');
            charlieObj.controller.allowExpectedNetworkErrors = true;
            const chSrvDec = await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: chRedId, actorUsername: charlie.user.username, counterpartyUsername: alice.user.username, actionType: 'ACCEPT',
            }, { token: charlie.token });
            assert(chSrvDec.status === 400 && chSrvDec.body?.insufficientWalletCash, `U20: server blocked debtor reduction accept (${chSrvDec.status})`);
            charlieObj.controller.allowExpectedNetworkErrors = false;
            await triggerAndWaitApi(charlieObj.page, '/api/transactions/modify-debt', () => chDecBan.getByRole('button', { name: 'رفض', exact: true }).click());

            // 3. Partial-settled debt edit up/down + bounds (`100` with `40` paid -> edit 120 -> rem 80 -> direct reduce 70 -> rem 30)
            const partNote = `${uid}_PartEdit`;
            const partId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: partId, contactName: `@${bob.user.username}`, signedAmount: -100, originalAmount: 100, remainingAmount: 100, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: partNote },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: partId,
            }, { token: bob.token });
            // Alice: 4912 - 100 = 4812; Bob: 5075 + 100 = 5175 -> Alice directly settles 40 (Alice=4852, Bob=5135, rem=60)
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const pCard = await ensureFeedCardExpanded(aliceObj.page, partNote);
            await pCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const pSettleM = aliceObj.page.locator('div.fixed.inset-0').last();
            await pSettleM.locator('input[type="number"]').fill('40');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/create-online', () => pSettleM.getByRole('button', { name: 'تأكيد السداد' }).click());
            await pSettleM.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const partBobBan = bobObj.page
              .locator('main div.rounded-2xl', { hasText: new RegExp(`${alice.user.name}|${alice.user.username}`) })
              .filter({ hasText: 'طلب منك الموافقة على سداد الدين' })
              .filter({ hasText: toAmountRegex('40') })
              .first();
            await partBobBan.waitFor({ state: 'visible', timeout: 10000 });
            await partBobBan.getByRole('button', { name: 'قبول', exact: true }).click();
            await confirmVerificationModal(bobObj.page, 'CONFIRM');

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);

            // Bounds check inside NegotiateDebtModal (< 40 and 40.02 leaving < 0.05) then propose 120
            const pCard2 = await ensureFeedCardExpanded(aliceObj.page, partNote);
            await pCard2.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
            const negBoundsM = aliceObj.page.locator('div.fixed.inset-0').last();
            await negBoundsM.locator('input[type="number"]').fill('30');
            await negBoundsM.getByText(/المبلغ أقل من المبلغ المسدد/).waitFor({ state: 'visible', timeout: 5000 });
            assert(await negBoundsM.locator('button[type="submit"]').isDisabled(), 'U20: edit < repaid amount (30 < 40) disabled');
            await negBoundsM.locator('input[type="number"]').fill('40.02');
            await negBoundsM.locator('button[type="submit"]').click();
            await negBoundsM.getByText(/أقل من الحد الأدنى 0\.05/).waitFor({ state: 'visible', timeout: 5000 });
            await negBoundsM.locator('input[type="number"]').fill('120');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => negBoundsM.locator('button[type="submit"]').click());

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const pUpBan = bobObj.page.locator('main div.rounded-2xl', { hasText: toAmountRegex('120') }).first();
            await pUpBan.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => pUpBan.getByRole('button', { name: 'قبول', exact: true }).click());
            // Alice: 4852 - 20 = 4832; Bob: 5135 + 20 = 5155; rem=80

            // Now Alice proposes reduction 120 -> 70 (requires Bob approval -> when Bob accepts: rem = 30, Alice +50 -> 4882, Bob -50 -> 5105)
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const pCard3 = await ensureFeedCardExpanded(aliceObj.page, partNote);
            await pCard3.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
            const pDownM = aliceObj.page.locator('div.fixed.inset-0').last();
            await pDownM.locator('input[type="number"]').fill('70');
            const pDownRes = await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => pDownM.locator('button[type="submit"]').click());
            const pDownBody = await pDownRes.json().catch(() => null);
            assert(pDownRes.status() === 200 && pDownBody?.appliedImmediately === false && pDownBody?.requiresApproval === true, `U20: creditor reduction 120->70 via edit requires approval (${pDownRes.status()})`);

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const pDownBan = bobObj.page.locator('main div.rounded-2xl', { hasText: toAmountRegex('70 USD') }).first();
            await pDownBan.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => pDownBan.getByRole('button', { name: 'قبول', exact: true }).click());

            // 4. Dated bilateral EXPENSE_REQ (40 -> 55) and INCOME_REQ (60 -> 45 decrease ALSO requires mutual approval!)
            const dExpModNote = `${uid}_ModDatedExp`;
            const dIncModNote = `${uid}_ModDatedInc`;
            await createBilateralViaUI(aliceObj.page, { kind: 'EXPENSE_REQ', dated: true, friendUsername: bob.user.username, amount: '40', note: dExpModNote });
            await createBilateralViaUI(aliceObj.page, { kind: 'INCOME_REQ', dated: true, friendUsername: bob.user.username, amount: '60', note: dIncModNote });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const dn of [dExpModNote, dIncModNote]) {
              const ban = bobObj.page.locator('main div.rounded-2xl', { hasText: dn }).first();
              await ban.waitFor({ state: 'visible', timeout: 8000 });
              await ban.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(80);
            }
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            for (const [dn, targetAmt] of [[dExpModNote, '55'], [dIncModNote, '45']]) {
              const dc = await ensureFeedCardExpanded(aliceObj.page, dn);
              await dc.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const dm = aliceObj.page.locator('div.fixed.inset-0').last();
              await dm.locator('input[type="number"]').fill(targetAmt);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => dm.locator('button[type="submit"]').click());
            }
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const [hdr, amtStr] of [['طلب منك زيادة مبلغ المعاملة بأجل', '55'], ['طلب منك تخفيض مبلغ المعاملة بأجل', '45']]) {
              const b = bobObj.page.locator('main div.rounded-2xl', { hasText: hdr }).filter({ hasText: toAmountRegex(amtStr) }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: 'قبول', exact: true }).click());
            }

            // 5. 3 pending edits (`edit-pending`) / 24h limit + direct currency/dueDate edit + INCOME<->EXPENSE flip block
            const pendLimNote = `${uid}_PendLim`;
            await createBilateralViaUI(aliceObj.page, { kind: 'EXPENSE_REQ', dated: false, friendUsername: bob.user.username, amount: '10', note: pendLimNote });
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const editVal of ['11', '12', '13']) {
              const pb = aliceObj.page.locator('main div.rounded-2xl', { hasText: pendLimNote }).first();
              await pb.waitFor({ state: 'visible', timeout: 8000 });
              await pb.getByRole('button', { name: 'تعديل', exact: true }).click();
              const pm = aliceObj.page.locator('div.fixed.inset-0').last();
              await pm.locator('input[inputmode="decimal"], input[type="number"]').first().fill(editVal);
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-pending', () => pm.locator('button[type="submit"]').click());
              await aliceObj.page.waitForTimeout(1200);
            }
            const pb4 = aliceObj.page.locator('main div.rounded-2xl', { hasText: pendLimNote }).first();
            assert(await pb4.getByRole('button', { name: 'تعديل', exact: true }).isDisabled(), 'U20: 4th pending edit disabled in UI');
            const pendLimId = (await restoreLedger(alice)).body.transactions.find((t) => t.note === pendLimNote).id;
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const srv4thPend = await apiReq('/api/transactions/edit-pending', 'POST', {
              senderUsername: alice.user.username, targetUsername: bob.user.username, transactionId: pendLimId, newAmount: 14,
            }, { token: alice.token, bypassCooldown: true });
            assert(srv4thPend.status === 400 && srv4thPend.body?.pendingEditLimitReached, `U20: 4th pending edit rejected 400 (${srv4thPend.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;
            // Cancel pending request -> refunds Alice 13 -> Alice back to 4832
            await pb4.getByRole('button', { name: 'إلغاء الطلب' }).click();
            await confirmCancelTransactionModal(aliceObj.page);

            // 5b. Concurrent 409 Conflict race between edit-pending and respond-online!
            const racePendId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: racePendId, contactName: `@${bob.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 25, originalAmount: 25, remainingAmount: 25, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_EditRespondRace` },
            }, { token: alice.token, bypassCooldown: true });
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const erRace = await Promise.all([
              apiReq('/api/transactions/edit-pending', 'POST', {
                senderUsername: alice.user.username, targetUsername: bob.user.username, transactionId: racePendId, newAmount: 27,
              }, { token: alice.token, bypassCooldown: true }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username, senderUsername: alice.user.username, actionType: 'CANCEL', transactionId: racePendId,
              }, { token: alice.token }),
            ]);
            const erStatuses = erRace.map((r) => r.status).sort((a, b) => a - b);
            assert(erStatuses[0] === 200 && [400, 404, 409].includes(erStatuses[1]), `U20: edit-pending vs respond-online race expected [200, 400/404/409], got ${JSON.stringify(erStatuses)}`);
            // If edit-pending won, cancel the pending tx cleanly so zero residue remains
            if (erRace[0].status === 200 && erRace[1].status !== 200) {
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username, senderUsername: alice.user.username, actionType: 'CANCEL', transactionId: racePendId,
              }, { token: alice.token });
            }
            aliceObj.controller.allowExpectedNetworkErrors = false;

            // Direct dated EXPENSE (20 USD -> edit currency to 10 EUR in UI + edit dueDate + block INCOME flip)
            const dirEditNote = `${uid}_DirEdit`;
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: true, amount: '20', note: dirEditNote });
            const deCard = await ensureFeedCardExpanded(aliceObj.page, dirEditNote);
            await deCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const deModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await deModal.locator('select').first().selectOption('EUR');
            await deModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('10');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/edit-direct', () => deModal.locator('button[type="submit"]').click());
            const dirEditId = (await restoreLedger(alice)).body.transactions.find((t) => t.note === dirEditNote).id;
            const newDueForDir = new Date(Date.now() + 14 * 86400000).toISOString();
            const dirDueRes = await apiReq('/api/transactions/edit-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: dirEditId, updates: { dueDate: newDueForDir },
            }, { token: alice.token });
            assert(dirDueRes.status === 200, `U20: edit-direct dueDate update succeeded (${dirDueRes.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const srvFlip = await apiReq('/api/transactions/edit-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: dirEditId, updates: { flowType: 'INCOME' },
            }, { token: alice.token });
            assert(srvFlip.status === 400, `U20: edit-direct INCOME<->EXPENSE flip blocked 400 (${srvFlip.status})`);
            aliceObj.controller.allowExpectedNetworkErrors = false;

            // 6. Waivers (zero fake cash!): Alice bilateral waiver 90 -> Bob reversed waiver 75 -> Local partial 20 on 50 & full on 35
            const wAId = `tx-${crypto.randomUUID()}`;
            const wBId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: wAId, contactName: `@${bob.user.username}`, signedAmount: -90, originalAmount: 90, remainingAmount: 90, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_WaiveA` },
            }, { token: alice.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: wAId,
            }, { token: bob.token });
            // Bob sends LEND 75 to Alice (reversed creditor role: Bob waives Alice!)
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
              transaction: { id: wBId, contactName: `@${alice.user.username}`, signedAmount: -75, originalAmount: 75, remainingAmount: 75, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_WaiveB` },
            }, { token: bob.token });
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: wBId,
            }, { token: alice.token });
            // Net cash move from wAId & wBId: Alice 4832 - 90 + 75 = 4817; Bob 5155 + 90 - 75 = 5170!

            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const wACard = await ensureFeedCardExpanded(aliceObj.page, `${uid}_WaiveA`);
            await wACard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const wAM = aliceObj.page.locator('div.fixed.inset-0').last();
            await wAM.locator('input[inputmode="decimal"], input[type="text"]').first().fill('90');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => wAM.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            const wBCard = await ensureFeedCardExpanded(bobObj.page, `${uid}_WaiveB`);
            await wBCard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const wBM = bobObj.page.locator('div.fixed.inset-0').last();
            await wBM.locator('input[inputmode="decimal"], input[type="text"]').first().fill('75');
            await triggerAndWaitApi(bobObj.page, '/api/transactions/partial-repayment', () => wBM.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

            // Local partial waiver (50 - 20 = 30) & local full waiver (35 -> 0): Alice spends 50 + 35 = 85 -> 4817 - 85 = 4732!
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalWaiveU20', amount: '50', note: `${uid}_LocWaivePart` });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalWaiveU20', amount: '35', note: `${uid}_LocWaiveFull` });
            const lwpCard = await ensureFeedCardExpanded(aliceObj.page, `${uid}_LocWaivePart`);
            await lwpCard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const lwpM = aliceObj.page.locator('div.fixed.inset-0').last();
            await lwpM.locator('input[inputmode="decimal"]').fill('20');
            await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => lwpM.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());

            const lwfCard = await ensureFeedCardExpanded(aliceObj.page, `${uid}_LocWaiveFull`);
            await lwfCard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const lwfM = aliceObj.page.locator('div.fixed.inset-0').last();
            await lwfM.locator('input[inputmode="decimal"], input[type="text"]').first().fill('35');
            await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => lwfM.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

            // 6b. Debtor-initiated BORROW (THEY_GAVE_YOU 30 USD: Alice -> Bob) -> Bob accepts -> Bob (creditor) waives full 30!
            // + Partial (20) & Full (30) waiver on confirmed dated INCOME_REQ (50 USD, Alice -> Bob)!
            const borWaiveId = `tx-${crypto.randomUUID()}`;
            const borWaiveNote = `${uid}_BorWaive30`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, friendUsername: bob.user.username, amount: '30', note: borWaiveNote });
            const datIncWaiveId = `tx-${crypto.randomUUID()}`;
            const datIncWaiveNote = `${uid}_DatIncWaive50`;
            await createBilateralViaUI(aliceObj.page, { kind: 'INCOME_REQ', dated: true, friendUsername: bob.user.username, amount: '50', note: datIncWaiveNote });

            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const n of [borWaiveNote, datIncWaiveNote]) {
              const ban = bobObj.page.locator('main div.rounded-2xl', { hasText: n }).first();
              await ban.waitFor({ state: 'visible', timeout: 8000 });
              await ban.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(80);
            }
            // Bob (creditor on BORROW) waives full 30 via UI -> 0 cash move! (Alice +30 -> 4742, Bob -30 -> 5140)
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            const bwCard = await ensureFeedCardExpanded(bobObj.page, borWaiveNote);
            await bwCard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const bwM = bobObj.page.locator('div.fixed.inset-0').last();
            await bwM.locator('input[inputmode="decimal"], input[type="text"]').first().fill('30');
            await triggerAndWaitApi(bobObj.page, '/api/transactions/partial-repayment', () => bwM.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

            // Alice (creditor on dated INCOME_REQ 50) partially waives 20 (50 -> 30) then full waives 30 -> 0 cash move!
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            const diwCard1 = await ensureFeedCardExpanded(aliceObj.page, datIncWaiveNote);
            await diwCard1.getByRole('button', { name: 'تنازل', exact: true }).click();
            const diwM1 = aliceObj.page.locator('div.fixed.inset-0').last();
            await diwM1.locator('input[inputmode="decimal"]').fill('20');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => diwM1.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());

            const diwCard2 = await ensureFeedCardExpanded(aliceObj.page, datIncWaiveNote);
            await diwCard2.getByRole('button', { name: 'تنازل', exact: true }).click();
            const diwM2 = aliceObj.page.locator('div.fixed.inset-0').last();
            await diwM2.locator('input[inputmode="decimal"], input[type="text"]').first().fill('30');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => diwM2.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

            // Wait for pollLedger sync on Bob/Charlie
            await bobObj.page.waitForTimeout(1600);
            const preVerifyA = await restoreLedger(alice);
            const dirEditTx = preVerifyA.body.transactions.find((t) => t.id === dirEditId);
            const dirEditExpUsd = round2(Math.abs(Number(dirEditTx?.signedAmount || 0)));
            const findMainByNotePrefix = (txs, prefix) => (txs || []).find((t) => t.subType !== 'SETTLEMENT' && (t.note === prefix || String(t.note || '').startsWith(`${prefix} `)));
            const preNegTxPre = findMainByNotePrefix(preVerifyA.body.transactions, preNegNote);
            const preNegId = preNegTxPre.id;
            const partTxPre = preVerifyA.body.transactions.find((t) => t.id === partId);
            const preNegModId = (preNegTxPre?.amountModificationHistory || []).slice(-1)[0]?.modId;
            const partModId = (partTxPre?.amountModificationHistory || []).slice(-1)[0]?.modId;
            if (preNegModId) {
              const pnHistBefore = (preNegTxPre?.amountModificationHistory || []).length;
              const pnReplay = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: preNegId, actorUsername: alice.user.username, counterpartyUsername: bob.user.username,
                actionType: 'PROPOSE_OR_APPLY', newAmount: 65, currency: 'USD', modId: preNegModId,
              }, { token: alice.token });
              assert(pnReplay.status === 200, `U20: PreNeg modId replay returned 200 (got ${pnReplay.status})`);
              const pnPost = findMainByNotePrefix((await restoreLedger(alice)).body.transactions, preNegNote);
              assert((pnPost?.amountModificationHistory || []).length === pnHistBefore, `U20: PreNeg replay did not duplicate history (${pnHistBefore} -> ${(pnPost?.amountModificationHistory || []).length})`);
            }
            if (partModId) {
              const partHistBefore = (partTxPre?.amountModificationHistory || []).length;
              const partReplay = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: partId, actorUsername: alice.user.username, counterpartyUsername: bob.user.username,
                actionType: 'PROPOSE_OR_APPLY', newAmount: 70, currency: 'USD', modId: partModId,
              }, { token: alice.token });
              assert(partReplay.status === 200, `U20: PartEdit modId replay returned 200 (got ${partReplay.status})`);
              const partPost = (await restoreLedger(alice)).body.transactions.find((t) => t.id === partId);
              assert((partPost?.amountModificationHistory || []).length === partHistBefore, `U20: PartEdit replay did not duplicate history (${partHistBefore} -> ${(partPost?.amountModificationHistory || []).length})`);
            }
            const dExpModId = findMainByNotePrefix(preVerifyA.body.transactions, dExpModNote).id;
            const dIncModId = findMainByNotePrefix(preVerifyA.body.transactions, dIncModNote).id;
            const borWaiveSrvId = findMainByNotePrefix(preVerifyA.body.transactions, borWaiveNote).id;
            const datIncWaiveSrvId = findMainByNotePrefix(preVerifyA.body.transactions, datIncWaiveNote).id;
            const allAliceIds = [preNegId, cntId, chRedId, partId, dExpModId, dIncModId, wAId, wBId, borWaiveSrvId, datIncWaiveSrvId];

            // Alice final net:
            // - Bob: PreNeg (+65) + Part (+30 rem) - dExpMod (55) + dIncMod (+45) + WaiveA (0) + WaiveB (0) + BorWaive(0) + DatIncWaive(0) => net with Bob = +85!
            // - Charlie: Counter3 (+23) + RedBlock (+20) = +43
            // - LocalWaiveU20: LocWaivePart (+30) + LocWaiveFull (0) => +30
            // - Dated direct EXPENSE: -dirEditExpUsd (EUR 10)
            // Header owed = 65 + 30 + 45 + 43 + 30 = 213; Header youOwe = 55 + dirEditExpUsd
            let u20RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u20RestoreInj) {
                assert(u20RestoreInj.hits === 1, `U20 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u20RestoreInj.hits}`);
                u20RestoreInj = null;
              }
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobObj.page, /سجل المعاملات/);
              await clickDesktopTab(bobLiveObj.page, /سجل المعاملات/);
              const [sA, sB, sC, vA, vB, vC, vBLive, domA, domB, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                restoreLedger(charlie),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(charlieObj.page, charlie.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              for (const dt of [domA, domB, domBLive]) {
                assert(!/طلب منك زيادة|طلب منك تخفيض|سحب وإلغاء طلب التعديل/.test(dt), `U20 [round ${round}]: lingering pending modification banner in DOM`);
              }
              const modSig = (tx) => JSON.stringify((tx?.amountModificationHistory || []).map((m) => [m.modId || '', Number(m.previousAmount || 0), Number(m.newAmount || 0), m.status || '']));
              const findByAlias = (list, tid) => (list || []).find((t) => t.subType !== 'SETTLEMENT' && (t.id === tid || t.originalTxId === tid));
              const pnA = findByAlias(sA.body.transactions, preNegId);
              const pnB = findByAlias(sB.body.transactions, preNegId);
              const vPnA = findByAlias(vA.txDetails, preNegId);
              const vPnB = findByAlias(vB.txDetails, preNegId);
              const vPnL = findByAlias(vBLive.txDetails, preNegId);
              assert(Math.abs(Number(pnA?.remainingAmount) - 65) <= 0.01 && Math.abs(Number(pnB?.remainingAmount) - 65) <= 0.01 && Math.abs(Number(vPnA?.remainingAmount) - 65) <= 0.01 && Math.abs(Number(vPnB?.remainingAmount) - 65) <= 0.01 && Math.abs(Number(vPnL?.remainingAmount) - 65) <= 0.01, `U20 [round ${round}]: PreNeg=65 Server & Vault both sides`);
              assert(!pnA?.pendingAmountModification && !pnB?.pendingAmountModification && !vPnA?.pendingAmountModification && !vPnB?.pendingAmountModification, `U20 [round ${round}]: PreNeg no lingering pendingAmountModification`);
              assert(modSig(pnA) === modSig(pnB) && modSig(pnA) === modSig(vPnA) && modSig(pnA) === modSig(vPnB) && modSig(pnA) === modSig(vPnL), `U20 [round ${round}]: PreNeg mod history mismatch across Server/Vault`);
              for (const [lbl, pg] of [['Alice', aliceObj.page], ['Bob', bobObj.page], ['BobLive', bobLiveObj.page]]) {
                const pnCard = pg.locator('main div.rounded-2xl', { hasText: preNegNote }).first();
                await pnCard.waitFor({ state: 'visible', timeout: 8000 });
                const pnTxt = await pnCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(pnTxt.includes('65'), `U20 [round ${round}] ${lbl} DOM: PreNeg card shows 65 (got: ${pnTxt})`);
                const partCard = pg.locator('main div.rounded-2xl', { hasText: partNote }).first();
                await partCard.waitFor({ state: 'visible', timeout: 8000 });
                const partTxt = await partCard.evaluate((el) => (el.textContent || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
                assert(partTxt.includes('70') && partTxt.includes('30'), `U20 [round ${round}] ${lbl} DOM: PartEdit card shows 70/30 (got: ${partTxt})`);
              }
              const cntA = findByAlias(sA.body.transactions, cntId);
              const cntC = findByAlias(sC.body.transactions, cntId);
              const vCntA = findByAlias(vA.txDetails, cntId);
              const vCntC = findByAlias(vC.txDetails, cntId);
              assert(Math.abs(Number(cntA?.remainingAmount) - 23) <= 0.01 && Math.abs(Number(cntC?.remainingAmount) - 23) <= 0.01 && Math.abs(Number(vCntA?.remainingAmount) - 23) <= 0.01 && Math.abs(Number(vCntC?.remainingAmount) - 23) <= 0.01, `U20 [round ${round}]: Counter3=23 Server & Vault`);
              assert(modSig(cntA) === modSig(cntC) && modSig(cntA) === modSig(vCntA) && modSig(cntA) === modSig(vCntC), `U20 [round ${round}]: Counter3 mod history mismatch`);
              const chRedA = findByAlias(sA.body.transactions, chRedId);
              const chRedC = findByAlias(sC.body.transactions, chRedId);
              assert(Math.abs(Number(chRedA?.remainingAmount ?? chRedA?.originalAmount) - 20) <= 0.01 && Math.abs(Number(chRedC?.remainingAmount ?? chRedC?.originalAmount) - 20) <= 0.01, `U20 [round ${round}]: RedBlock=20 untouched`);
              const pA = findByAlias(sA.body.transactions, partId);
              const pB = findByAlias(sB.body.transactions, partId);
              const vPA = findByAlias(vA.txDetails, partId);
              const vPB = findByAlias(vB.txDetails, partId);
              const vPL = findByAlias(vBLive.txDetails, partId);
              assert(Math.abs(Number(pA?.originalAmount) - 70) <= 0.01 && Math.abs(Number(pA?.remainingAmount) - 30) <= 0.01, `U20 [round ${round}] Alice: PartEdit=70 rem=30`);
              assert(Math.abs(Number(pB?.originalAmount) - 70) <= 0.01 && Math.abs(Number(pB?.remainingAmount) - 30) <= 0.01, `U20 [round ${round}] Bob: PartEdit=70 rem=30`);
              assert(Math.abs(Number(vPA?.originalAmount) - 70) <= 0.01 && Math.abs(Number(vPA?.remainingAmount) - 30) <= 0.01 && Math.abs(Number(vPB?.originalAmount) - 70) <= 0.01 && Math.abs(Number(vPB?.remainingAmount) - 30) <= 0.01 && Math.abs(Number(vPL?.originalAmount) - 70) <= 0.01 && Math.abs(Number(vPL?.remainingAmount) - 30) <= 0.01, `U20 [round ${round}] Vault: PartEdit=70 rem=30`);
              assert(!pA?.pendingAmountModification && !pB?.pendingAmountModification && !vPA?.pendingAmountModification && !vPB?.pendingAmountModification, `U20 [round ${round}]: PartEdit no lingering pendingAmountModification`);
              assert(modSig(pA) === modSig(pB) && modSig(pA) === modSig(vPA) && modSig(pA) === modSig(vPB) && modSig(pA) === modSig(vPL), `U20 [round ${round}]: PartEdit mod history mismatch across Server/Vault`);
              const rA = sA.body.transactions.find((t) => t.id === racePendId);
              const rB = sB.body.transactions.find((t) => t.id === racePendId || t.originalTxId === racePendId);
              if (rA || rB) {
                assert(rA && rB && rA.status === rB.status && rA.status !== 'PENDING_APPROVAL', `U20 [round ${round}]: EditRespondRace split-brain A=${rA?.status} B=${rB?.status}`);
              }
              const deA = findByAlias(sA.body.transactions, dExpModId);
              const deB = findByAlias(sB.body.transactions, dExpModId);
              const vDeA = findByAlias(vA.txDetails, dExpModId);
              const vDeL = findByAlias(vBLive.txDetails, dExpModId);
              const diA = findByAlias(sA.body.transactions, dIncModId);
              const diB = findByAlias(sB.body.transactions, dIncModId);
              const vDiA = findByAlias(vA.txDetails, dIncModId);
              const vDiL = findByAlias(vBLive.txDetails, dIncModId);
              assert(Math.abs(Number(deA?.originalAmount) - 55) <= 0.01 && Math.abs(Number(deB?.originalAmount) - 55) <= 0.01 && Math.abs(Number(vDeA?.originalAmount) - 55) <= 0.01 && Math.abs(Number(vDeL?.originalAmount) - 55) <= 0.01 && Boolean(deA?.dueDate) && deA.dueDate === deB?.dueDate && deA.dueDate === vDeA?.dueDate && deA.dueDate === vDeL?.dueDate && modSig(deA) === modSig(deB) && modSig(deA) === modSig(vDeL), `U20 [round ${round}]: dated EXPENSE_REQ=55 + dueDate + history parity across Server/Vault`);
              assert(Math.abs(Number(diA?.originalAmount) - 45) <= 0.01 && Math.abs(Number(diB?.originalAmount) - 45) <= 0.01 && Math.abs(Number(vDiA?.originalAmount) - 45) <= 0.01 && Math.abs(Number(vDiL?.originalAmount) - 45) <= 0.01 && Boolean(diA?.dueDate) && diA.dueDate === diB?.dueDate && diA.dueDate === vDiA?.dueDate && diA.dueDate === vDiL?.dueDate && modSig(diA) === modSig(diB) && modSig(diA) === modSig(vDiL), `U20 [round ${round}]: dated INCOME_REQ=45 + dueDate + history parity across Server/Vault`);
              assert(sA.body.transactions.find((t) => t.id === wAId)?.settled === true && sB.body.transactions.find((t) => t.id === wAId || t.originalTxId === wAId)?.settled === true, `U20 [round ${round}]: WaiveA settled both sides`);
              assert(sA.body.transactions.find((t) => t.id === wBId || t.originalTxId === wBId)?.settled === true && sB.body.transactions.find((t) => t.id === wBId)?.settled === true, `U20 [round ${round}]: WaiveB settled both sides`);
              assert(sA.body.transactions.find((t) => t.id === borWaiveSrvId || t.originalTxId === borWaiveSrvId)?.settled === true && sB.body.transactions.find((t) => t.id === borWaiveSrvId || t.originalTxId === borWaiveSrvId)?.settled === true, `U20 [round ${round}]: BORROW waiver settled both sides`);
              assert(sA.body.transactions.find((t) => t.id === datIncWaiveSrvId || t.originalTxId === datIncWaiveSrvId)?.settled === true && sB.body.transactions.find((t) => t.id === datIncWaiveSrvId || t.originalTxId === datIncWaiveSrvId)?.settled === true, `U20 [round ${round}]: dated INCOME_REQ partial+full waiver settled both sides`);
              const locPart = sA.body.transactions.find((t) => t.subType !== 'SETTLEMENT' && String(t.note || '').includes(`${uid}_LocWaivePart`));
              assert(Math.abs(Number(locPart?.remainingAmount) - 30) <= 0.01, `U20 [round ${round}]: local partial waive=30 (got=${locPart?.remainingAmount})`);
              const locFull = sA.body.transactions.find((t) => t.subType !== 'SETTLEMENT' && String(t.note || '').includes(`${uid}_LocWaiveFull`));
              assert(locFull?.settled === true, `U20 [round ${round}]: local full waive settled`);
              const vDirEd = vA.txDetails.find((t) => t.id === dirEditId);
              assert(sA.body.transactions.find((t) => t.id === dirEditId)?.originalCurrency === 'EUR' && sA.body.transactions.find((t) => t.id === dirEditId)?.dueDate === newDueForDir && vDirEd?.dueDate === newDueForDir, `U20 [round ${round}]: direct currency & dueDate edited across Server & Vault`);
            }, 'U20: Pre-accept negotiate, counter-rounds 3/24h, wallet blocks, partial-paid edit, dated mod, 3 pending edits/24h, race, idempotency, 503 rollback & waivers stable across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u20RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u20RestoreInj;
                }
                if (round === 5) {
                  u20RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u20RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: allAliceIds,
              expectedWalletCash: 4792,
              cashTolerance: 0.4,
              expectedHeaderOwedToMe: 213,
              expectedHeaderYouOwe: round2(55 + dirEditExpUsd),
              expectedContactsOwedToMe: 158, // Bob net (+85) + Charlie (+43) + LocalWaiveU20 (+30)
              expectedContactsYouOwe: round2(dirEditExpUsd),
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 85 },
                { match: charlie.user.username, altMatch: charlie.user.name, tab: 'FRIENDS', expectedNet: 43 },
                { match: 'LocalWaiveU20', tab: 'LOCAL', expectedNet: 30 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: [preNegId, partId, chLenId, dExpModId, dIncModId, wAId, wBId, borWaiveSrvId, datIncWaiveSrvId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5090,
                  expectedHeaderOwedToMe: 55,  // 55 (dExpMod)
                  expectedHeaderYouOwe: 150,   // 65 (PreNeg) + 30 (Part) + 45 (dIncMod) + 10 (ChLen)
                  expectedContactsOwedToMe: 0,
                  expectedContactsYouOwe: 95,  // Alice (+85) + Charlie (+10)
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -85 },
                    { match: charlie.user.username, altMatch: charlie.user.name, tab: 'FRIENDS', expectedNet: -10 },
                  ],
                },
                {
                  auth: charlie,
                  page: charlieObj.page,
                  requiredTxIds: [cntId, chRedId, chLenId],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5,
                  expectedOwedToMe: 10,
                  expectedYouOwe: 43,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -43 },
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 10 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: [preNegId, partId, dExpModId, dIncModId],
                  requiredNotes: [preNegNote, partNote, dExpModNote, dIncModNote],
                  expectedWalletCash: 5090,
                  expectedHeaderOwedToMe: 55,
                  expectedHeaderYouOwe: 150,
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await bobLiveObj.context.close();
            await charlieObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 21: Reversed Roles (Bob->Alice), Bilateral FX (Fixed vs Floating), Quotas/Limits (Wallet/10s/8-Pending/3-Rejections + Recovery), & Reversed 7-Day Expiry -> 15s
      // =======================================================================
      {
        id: 'U21',
        mutatesGlobalFx: true,
        name: 'U21: Reversed roles (Bob->Alice + both-side manual delete) + bilateral FX (Fixed vs Floating) + wallet/10s/8-pending/3-rejection limits & recovery + reversed 7d expiry -> 15s',
        run: async () => {
          const uid = nextUid('u21');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U21', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U21', `${uid}_d2`);
          const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie U21', `${uid}_d3`);
          const dave = await registerVerifyAndLogin(`${uid}_d`, `${uid}_d@fairshare-test.org`, TEST_PASSWORD, 'Dave U21', `${uid}_d4`);
          await makeFriends(alice, bob);
          await makeFriends(alice, charlie);
          await makeFriends(alice, dave);
          await makeFriends(bob, dave);
          await makeFriends(charlie, dave);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await seedWalletCash(charlie, 5000);
          await seedWalletCash(dave, 30);
          await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 0.92 }).catch(() => {});

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`, { noBypassCooldownOnCreateOnline: true });
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`, { noBypassCooldownOnCreateOnline: true });
          const charlieObj = await openAuthenticatedPage(browser, charlie, `${uid}-c`, { noBypassCooldownOnCreateOnline: true });
          const daveObj = await openAuthenticatedPage(browser, dave, `${uid}-d`, { noBypassCooldownOnCreateOnline: true });
          try {
            // 1. Reversed roles Bob -> Alice: BORROW(35 accept), EXPENSE_REQ(25 accept), INCOME_REQ(15 accept)
            // + Reversed Rejected BORROW(40) + Cancelled EXPENSE_REQ(20) + Rejected INCOME_REQ(30) manually deleted on BOTH Bob & Alice!
            const revBorAccNote = `${uid}_RevBorAcc`;
            const revExpAccNote = `${uid}_RevExpAcc`;
            const revIncAccNote = `${uid}_RevIncAcc`;
            const revBorRejNote = `${uid}_RevBorRej`;
            const revExpCanNote = `${uid}_RevExpCan`;
            const revIncRejNote = `${uid}_RevIncRej`;

            await createBilateralViaUI(bobObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, friendUsername: alice.user.username, amount: '35', note: revBorAccNote });
            await createBilateralViaUI(bobObj.page, { kind: 'EXPENSE_REQ', dated: false, friendUsername: alice.user.username, amount: '25', note: revExpAccNote });
            await createBilateralViaUI(bobObj.page, { kind: 'INCOME_REQ', dated: false, friendUsername: alice.user.username, amount: '15', note: revIncAccNote });
            await createBilateralViaUI(bobObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, friendUsername: alice.user.username, amount: '40', note: revBorRejNote });
            await createBilateralViaUI(bobObj.page, { kind: 'EXPENSE_REQ', dated: false, friendUsername: alice.user.username, amount: '20', note: revExpCanNote });
            await createBilateralViaUI(bobObj.page, { kind: 'INCOME_REQ', dated: false, friendUsername: alice.user.username, amount: '30', note: revIncRejNote });

            // Bob cancels RevExpCan in UI
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            const bobCanBan = bobObj.page.locator('main div.rounded-2xl', { hasText: revExpCanNote }).first();
            await bobCanBan.waitFor({ state: 'visible', timeout: 8000 });
            await bobCanBan.getByRole('button', { name: 'إلغاء الطلب' }).click();
            await confirmCancelTransactionModal(bobObj.page);

            // Alice reloads & accepts 3, rejects 2
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
            for (const an of [revBorAccNote, revExpAccNote, revIncAccNote]) {
              const b = aliceObj.page.locator('main div.rounded-2xl', { hasText: an }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await b.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(aliceObj.page, 'CONFIRM');
              await aliceObj.page.waitForTimeout(80);
            }
            for (const rn of [revBorRejNote, revIncRejNote]) {
              const b = aliceObj.page.locator('main div.rounded-2xl', { hasText: rn }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await b.getByRole('button', { name: 'رفض', exact: true }).click();
              await confirmVerificationModal(aliceObj.page, 'REJECT');
              await aliceObj.page.waitForTimeout(80);
            }

            // BOTH Alice & Bob manually delete the 3 rejected/cancelled copies via UI
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            for (const dn of [revBorRejNote, revExpCanNote, revIncRejNote]) {
              await deleteDirectTxUI(aliceObj.page, dn, true);
              await deleteDirectTxUI(bobObj.page, dn, true);
            }
            // Cash: Alice = 5000 - 35 + 25 - 15 = 4975; Bob = 5000 + 35 - 25 + 15 = 5025; Alice owedToMe = 35

            // 2. Bilateral EUR Fixed (0.92) vs Floating (0.92 -> 0.80): UI creation -> rate shift -> live USD verification -> settle
            const fxFixNote = `${uid}_U21FxFix`;
            const fxFltNote = `${uid}_U21FxFlt`;
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: '92', currency: 'EUR', ratePolicy: 'FIXED_AT_CREATION', note: fxFixNote });
            await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: '92', currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', note: fxFltNote });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const fn of [fxFixNote, fxFltNote]) {
              const b = bobObj.page.locator('main div.rounded-2xl', { hasText: fn }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await b.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(bobObj.page, 'CONFIRM');
              await bobObj.page.waitForTimeout(80);
            }
            // Shift EUR rate 0.92 -> 0.80 (92 EUR at 0.80 = 115 USD, fixed remains 100 USD)
            await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rate: 0.80 });
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /الأشخاص والأرصدة/);
            await triggerAndWaitApi(bobObj.page, '/api/rates/status', () =>
              bobObj.page.locator('button[title="تحديث السعر الحي"]').first().click()
            ).catch(() => {});

            for (const [fxNote, expectedUsd] of [[fxFixNote, '100'], [fxFltNote, '115']]) {
              const fxCard = await ensureFeedCardExpanded(bobObj.page, fxNote);
              await fxCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
              const fxModal = bobObj.page.locator('div.fixed.inset-0').last();
              await fxModal.locator('select[title="اختر عملة السداد"]').selectOption('USD');
              await bobObj.page.waitForTimeout(100);
              const convertedPayVal = await fxModal.locator('input[type="number"]').inputValue();
              assert(Math.abs(Number(convertedPayVal) - Number(expectedUsd)) <= 0.3, `U21: ${fxNote} USD input=${convertedPayVal} vs ${expectedUsd}`);
              await triggerAndWaitApi(bobObj.page, '/api/transactions/create-online', () =>
                fxModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
              );
              await fxModal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

              await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
              await waitForAuthenticatedShell(aliceObj.page);
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              const fxBanner = aliceObj.page.locator('main div.rounded-2xl', { hasText: 'طلب منك سداد الدين' }).first();
              await fxBanner.waitFor({ state: 'visible', timeout: 10000 });
              await fxBanner.getByRole('button', { name: 'قبول', exact: true }).click();
              await confirmVerificationModal(aliceObj.page, 'CONFIRM');
              await bobObj.page.waitForFunction(
                () => !Array.from(document.querySelectorAll('main button')).some((b) => (b.textContent || '').includes('إلغاء الطلب')),
                null,
                { timeout: 10000 }
              ).catch(() => {});
            }
            // Cash: Alice 4975 - 200 + 100 + 115 = 4990; Bob 5025 + 200 - 100 - 115 = 5010

            // 3. Reversed-role 7-day silent expiry (Bob->Alice pending BORROW + debtor mod + Bob-created debts with pending mod/ext/settlement)
            const revExpNewId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
              transaction: { id: revExpNewId, contactName: `@${alice.user.username}`, signedAmount: 28, originalAmount: 28, remainingAmount: 28, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'THEY_GAVE_YOU', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_RevExp8d` },
            }, { token: bob.token, bypassCooldown: true });
            await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: revExpNewId, targetKind: 'TRANSACTION', daysAgo: 8 }, { token: bob.token });

            const dueIso21 = new Date(Date.now() + 14 * 86400000).toISOString();
            const revDebtConfigs = [
              { amt: 40, note: `${uid}_RevBobMod` },
              { amt: 20, note: `${uid}_RevBobExt` },
              { amt: 15, note: `${uid}_RevBobSet` },
            ];
            const revDebtIds = [];
            for (const cfg of revDebtConfigs) {
              const tid = `tx-${crypto.randomUUID()}`;
              revDebtIds.push(tid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: alice.user.username,
                transaction: { id: tid, contactName: `@${alice.user.username}`, signedAmount: -cfg.amt, originalAmount: cfg.amt, remainingAmount: cfg.amt, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), dueDate: dueIso21, note: cfg.note },
              }, { token: bob.token, bypassCooldown: true });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username, senderUsername: bob.user.username, actionType: 'CONFIRM', transactionId: tid,
              }, { token: alice.token });
            }
            // Bob-created 75 USD confirmed -> Bob: 5010 - 75 = 4935; Alice: 4990 + 75 = 5065; Alice net with Bob = +35 - 75 = -40!
            // Backdate pending debtor mod, pending ext, and pending settlement claim on those 3 Bob-created debts
            await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: revDebtIds[0], actorUsername: alice.user.username, counterpartyUsername: bob.user.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 55, reason: 'old debtor mod',
            }, { token: alice.token });
            await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: revDebtIds[0], targetKind: 'MODIFICATION', daysAgo: 8 }, { token: alice.token });

            await apiReq('/api/transactions/extend-debt', 'POST', {
              transactionId: revDebtIds[1], actionType: 'REQUEST', requestedBy: alice.user.username, counterpartyUsername: bob.user.username, newDueDate: new Date(Date.now() + 21 * 86400000).toISOString(), reason: 'old debtor ext',
            }, { token: alice.token });
            await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: revDebtIds[1], targetKind: 'EXTENSION', daysAgo: 8 }, { token: alice.token });

            const revExpSetClaimId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: revExpSetClaimId, contactName: `@${bob.user.username}`, subType: 'SETTLEMENT', debtTransactionId: revDebtIds[2], signedAmount: -15, originalAmount: 15, remainingAmount: 15, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_RevSetClaim` },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: revExpSetClaimId, targetKind: 'SETTLEMENT', daysAgo: 8 }, { token: alice.token });

            // 4. Wallet sufficiency guard on Dave (wallet = 30 USD): block sending & accepting LEND / undated EXPENSE_REQ
            await daveObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(daveObj.page);
            for (const guardKind of ['LEND', 'EXPENSE_REQ']) {
              await openDesktopQuickInput(daveObj.page);
              const gForm = daveObj.page.locator('form').last();
              if (guardKind === 'EXPENSE_REQ') {
                await selectQuickInputType(gForm, 'مصاريف');
                await gForm.getByRole('button', { name: /طلب سداد المصروف/ }).click();
              } else {
                await selectQuickInputType(gForm, 'دين لك');
                await gForm.getByRole('button', { name: /طلب دين من صديق/ }).click();
              }
              await gForm.getByRole('button', { name: 'بدون أجل', exact: true }).click();
              const fIn = gForm.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
              await fIn.click();
              await fIn.fill(alice.user.username);
              await gForm.locator('button', { hasText: `@${alice.user.username}` }).first().click();
              await gForm.getByPlaceholder('0.00').fill('50');
              await gForm.getByPlaceholder(/حساب العشاء/).fill(`${uid}_Guard_${guardKind}`);
              await gForm.locator('button[type="submit"]').click();
              await gForm.getByText(/رصيد المحفظة غير كافٍ/).first().waitFor({ state: 'visible', timeout: 6000 });
              await daveObj.page.locator('div[role="dialog"]').last().locator('button').first().click().catch(() => {});
            }
            // Server guard + accepting LEND (Alice sends BORROW 50) & undated INCOME_REQ 50 (Dave would pay 50 > 30)
            daveObj.controller.allowExpectedNetworkErrors = true;
            const daveSrvSend = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: dave.user.id, senderUsername: dave.user.username, senderName: dave.user.name, targetUsername: alice.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${alice.user.username}`, signedAmount: -50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_SrvGuardLend` },
            }, { token: dave.token, bypassCooldown: false });
            assert(daveSrvSend.status === 400 && daveSrvSend.body?.insufficientWalletCash, `U21: server blocked Dave LEND 50 > 30 (${daveSrvSend.status})`);

            const aliceBorToDaveId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: dave.user.username,
              transaction: { id: aliceBorToDaveId, contactName: `@${dave.user.username}`, signedAmount: 50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'THEY_GAVE_YOU', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_AliceBorDave50` },
            }, { token: alice.token, bypassCooldown: true });
            const daveAcceptBor = await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: dave.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: aliceBorToDaveId,
            }, { token: dave.token });
            assert(daveAcceptBor.status === 400 && daveAcceptBor.body?.insufficientWalletCash, `U21: server blocked Dave accepting BORROW 50 > 30 (${daveAcceptBor.status})`);

            const aliceIncToDaveId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: dave.user.username,
              transaction: { id: aliceIncToDaveId, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_AliceIncDave50` },
            }, { token: alice.token, bypassCooldown: true });
            const daveAcceptInc = await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: dave.user.username, senderUsername: alice.user.username, actionType: 'CONFIRM', transactionId: aliceIncToDaveId,
            }, { token: dave.token });
            assert(daveAcceptInc.status === 400 && daveAcceptInc.body?.insufficientWalletCash, `U21: server blocked Dave accepting INCOME_REQ 50 > 30 (${daveAcceptInc.status})`);
            daveObj.controller.allowExpectedNetworkErrors = false;
            // Cancel those 2 test requests so Alice/Dave have zero noise
            for (const cid of [aliceBorToDaveId, aliceIncToDaveId]) {
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username, senderUsername: alice.user.username, actionType: 'CANCEL', transactionId: cid,
              }, { token: alice.token });
            }

            // 5. 10s duplicate guard (on direct tx) + 8 pending/peer limit + slot recovery (Alice -> Charlie via INCOME_REQ so wallet=5065 untouched)
            const dupDirTxId = `tx-${crypto.randomUUID()}`;
            const dupFirstRes = await apiReq('/api/transactions/create-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
              transaction: { id: dupDirTxId, contactId: 'c-direct-cashflow', contactName: 'مصاريف نقدية', signedAmount: -7, originalAmount: 7, originalCurrency: 'USD', category: 'Other', flowType: 'EXPENSE', isDirectCashflow: true, mode: 'ONLINE', date: new Date().toISOString(), note: `${uid}_DupCheck7` },
            }, { token: alice.token, bypassCooldown: false });
            assert(dupFirstRes.status === 200 || dupFirstRes.status === 201, `U21: initial direct tx for 10s dup check succeeded (${dupFirstRes.status})`);
            const dupSecondRes = await apiReq('/api/transactions/create-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
              transaction: { id: `tx-${crypto.randomUUID()}`, contactId: 'c-direct-cashflow', contactName: 'مصاريف نقدية', signedAmount: -7, originalAmount: 7, originalCurrency: 'USD', category: 'Other', flowType: 'EXPENSE', isDirectCashflow: true, mode: 'ONLINE', date: new Date().toISOString(), note: `${uid}_DupCheck7` },
            }, { token: alice.token, bypassCooldown: false });
            assert(dupSecondRes.status === 429 && dupSecondRes.body?.duplicateBlocked, `U21: 10s duplicate blocked 429 (${dupSecondRes.status})`);
            await apiReq('/api/transactions/delete-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: dupDirTxId, mode: 'ONLINE',
            }, { token: alice.token });

            const p8Ids = [];
            for (let i = 1; i <= 8; i++) {
              const pid = `tx-${crypto.randomUUID()}`;
              p8Ids.push(pid);
              const res = await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
                transaction: { id: pid, contactName: `@${charlie.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 10 + i, originalAmount: 10 + i, remainingAmount: 10 + i, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Pend_${i}` },
              }, { token: alice.token, bypassCooldown: false });
              assert(res.status === 200 || res.status === 201, `U21: pending #${i} created (${res.status})`);
            }
            // 9th pending request must be blocked (UI + Server 429 pendingLimitReached)
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            await openDesktopQuickInput(aliceObj.page);
            const f9 = aliceObj.page.locator('form').last();
            await selectQuickInputType(f9, 'عوائد');
            await f9.getByRole('button', { name: /طلب عائد من صديق/ }).click();
            const f9In = f9.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
            await f9In.click();
            await f9In.fill(charlie.user.username);
            await f9.locator('button', { hasText: `@${charlie.user.username}` }).first().click();
            await f9.getByPlaceholder('0.00').fill('19');
            await f9.getByPlaceholder(/حساب العشاء/).fill(`${uid}_Pend_9`);
            await f9.getByText(/طلبات معلّقة كثيرة|الحد الأقصى/).first().waitFor({ state: 'visible', timeout: 6000 });
            assert(await f9.locator('button[type="submit"]').isDisabled(), 'U21: 9th pending submit disabled in UI');
            await aliceObj.page.locator('div[role="dialog"]').last().locator('button').first().click().catch(() => {});

            const srv9 = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${charlie.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 19, originalAmount: 19, remainingAmount: 19, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Pend_9` },
            }, { token: alice.token, bypassCooldown: false });
            assert(srv9.status === 429 && srv9.body?.pendingLimitReached, `U21: 9th pending/peer blocked 429 (${srv9.status})`);

            // Cancel #8 -> recovers slot -> replacement #9 succeeds -> cancel remaining pending requests cleanly
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: alice.user.username, senderUsername: alice.user.username, actionType: 'CANCEL', transactionId: p8Ids[7],
            }, { token: alice.token });
            const repId = `tx-${crypto.randomUUID()}`;
            const srvRep = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: charlie.user.username,
              transaction: { id: repId, contactName: `@${charlie.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 19, originalAmount: 19, remainingAmount: 19, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_Pend_Rep9` },
            }, { token: alice.token, bypassCooldown: false });
            assert(srvRep.status === 200 || srvRep.status === 201, `U21: replacement after slot release succeeded (${srvRep.status})`);
            for (const cid of [...p8Ids.slice(0, 7), repId]) {
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username, senderUsername: alice.user.username, actionType: 'CANCEL', transactionId: cid,
              }, { token: alice.token });
            }

            // 6. 3-Consecutive Rejections Shield + Recovery Path 1 (Charlie->Dave confirm prePend) + Recovery Path 2 (Bob->Dave >24h backdate)
            const cRejIds = [];
            for (let i = 1; i <= 3; i++) {
              const rid = `tx-${crypto.randomUUID()}`;
              cRejIds.push(rid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: dave.user.username,
                transaction: { id: rid, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 2 + i, originalAmount: 2 + i, remainingAmount: 2 + i, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_CRej_${i}` },
              }, { token: charlie.token, bypassCooldown: false });
            }
            const prePendId = `tx-${crypto.randomUUID()}`;
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: dave.user.username,
              transaction: { id: prePendId, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 2, originalAmount: 2, remainingAmount: 2, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_CPrePend` },
            }, { token: charlie.token, bypassCooldown: false });
            for (const rid of cRejIds) {
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: dave.user.username, senderUsername: charlie.user.username, actionType: 'REJECT', transactionId: rid,
              }, { token: dave.token });
            }
            // Verify UI + Server 3-rejection shield on Charlie->Dave
            await charlieObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(charlieObj.page);
            await openDesktopQuickInput(charlieObj.page);
            const chShForm = charlieObj.page.locator('form').last();
            await selectQuickInputType(chShForm, 'عوائد');
            await chShForm.getByRole('button', { name: /طلب عائد من صديق/ }).click();
            const chFIn = chShForm.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
            await chFIn.click();
            await chFIn.fill(dave.user.username);
            await chShForm.locator('button', { hasText: `@${dave.user.username}` }).first().click();
            await chShForm.getByPlaceholder('0.00').fill('9');
            await chShForm.getByPlaceholder(/حساب العشاء/).fill(`${uid}_ShieldBlk1`);
            await chShForm.getByText(/الحد الأقصى/).first().waitFor({ state: 'visible', timeout: 6000 });
            assert(await chShForm.locator('button[type="submit"]').isDisabled(), 'U21: 3-rejection shield submit disabled in UI');
            await charlieObj.page.locator('div[role="dialog"]').last().locator('button').first().click().catch(() => {});

            const shSrv1 = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: dave.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 9, originalAmount: 9, remainingAmount: 9, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_ShieldBlk1` },
            }, { token: charlie.token, bypassCooldown: false });
            assert(shSrv1.status === 429 && shSrv1.body?.rejectionShieldActive, `U21: 3-rejection shield fired (${shSrv1.status})`);

            // Recovery Path 1: Dave confirms prePendId -> Charlie unblocked!
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: dave.user.username, senderUsername: charlie.user.username, actionType: 'CONFIRM', transactionId: prePendId,
            }, { token: dave.token });
            const chUnblockRes = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: charlie.user.id, senderUsername: charlie.user.username, senderName: charlie.user.name, targetUsername: dave.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 9, originalAmount: 9, remainingAmount: 9, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_AfterConfirmUnblock` },
            }, { token: charlie.token, bypassCooldown: false });
            assert(chUnblockRes.status === 200 || chUnblockRes.status === 201, `U21: accept unlocked 3-rejection shield (${chUnblockRes.status})`);

            // Recovery Path 2 (>24h expiry): Bob sends Dave 3 requests -> Dave rejects all 3 -> Bob blocked 429 -> backdate 25h -> Bob unblocked!
            const bRejIds = [];
            for (let i = 1; i <= 3; i++) {
              const rid = `tx-${crypto.randomUUID()}`;
              bRejIds.push(rid);
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: dave.user.username,
                transaction: { id: rid, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 2 + i, originalAmount: 2 + i, remainingAmount: 2 + i, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BRej_${i}` },
              }, { token: bob.token, bypassCooldown: false });
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: dave.user.username, senderUsername: bob.user.username, actionType: 'REJECT', transactionId: rid,
              }, { token: dave.token });
            }
            const bShieldBlk = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: dave.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 9, originalAmount: 9, remainingAmount: 9, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BShieldBlk` },
            }, { token: bob.token, bypassCooldown: false });
            assert(bShieldBlk.status === 429 && bShieldBlk.body?.rejectionShieldActive, `U21: Bob->Dave 3-rejection shield fired (${bShieldBlk.status})`);

            for (const rid of bRejIds) {
              await apiReq('/api/test/backdate-pending-request', 'POST', { transactionId: rid, targetKind: 'REJECTED', hoursAgo: 25 }, { token: bob.token });
            }
            const bAfter24hId = `tx-${crypto.randomUUID()}`;
            const bAfter24hRes = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id, senderUsername: bob.user.username, senderName: bob.user.name, targetUsername: dave.user.username,
              transaction: { id: bAfter24hId, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 9, originalAmount: 9, remainingAmount: 9, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_BAfter24h` },
            }, { token: bob.token, bypassCooldown: false });
            assert(bAfter24hRes.status === 200 || bAfter24hRes.status === 201, `U21: >24h expiry unlocked 3-rejection shield (${bAfter24hRes.status})`);
            await apiReq('/api/transactions/respond-online', 'POST', {
              responderUsername: bob.user.username, senderUsername: bob.user.username, actionType: 'CANCEL', transactionId: bAfter24hId,
            }, { token: bob.token });

            // 7. Global 40 online requests / 24h quota check on isolated user Eve
            const eve = await registerVerifyAndLogin(`${uid}_e`, `${uid}_e@fairshare-test.org`, TEST_PASSWORD, 'Eve U21', `${uid}_d5`);
            await makeFriends(eve, dave);
            for (let g = 1; g <= 40; g++) {
              const gid = `tx-${crypto.randomUUID()}`;
              const gRes = await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: eve.user.id, senderUsername: eve.user.username, senderName: eve.user.name, targetUsername: dave.user.username,
                transaction: { id: gid, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 1 + (g % 5), originalAmount: 1 + (g % 5), remainingAmount: 1 + (g % 5), originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_GlobalQ_${g}` },
              }, { token: eve.token, bypassCooldown: false });
              assert(gRes.status === 200 || gRes.status === 201, `U21: Eve global quota #${g}/40 created (${gRes.status})`);
              await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: eve.user.username, senderUsername: eve.user.username, actionType: 'CANCEL', transactionId: gid,
              }, { token: eve.token });
            }
            const g41Res = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: eve.user.id, senderUsername: eve.user.username, senderName: eve.user.name, targetUsername: dave.user.username,
              transaction: { id: `tx-${crypto.randomUUID()}`, contactName: `@${dave.user.username}`, isRequestCashflow: true, requestCashflowKind: 'INCOME', signedAmount: 5, originalAmount: 5, remainingAmount: 5, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_GlobalQ_41` },
            }, { token: eve.token, bypassCooldown: false });
            assert(g41Res.status === 429 && g41Res.body?.globalQuotaExceeded, `U21: 41st online request within 24h blocked 429 globalQuotaExceeded (got ${g41Res.status})`);

            // Re-sync live EUR rate on pages before 15s check
            await aliceObj.page.waitForTimeout(1500);
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const [sA, sB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
              assert(!(sA.body.transactions || []).some((t) => t.id === revExpNewId || t.id === revExpSetClaimId), 'U21: reversed 8d pending tx & settlement expired');
              assert(!(sB.body.transactions || []).some((t) => t.id === revExpNewId || t.id === revExpSetClaimId), 'U21 Bob: reversed 8d pending tx & settlement expired');
              const mA = (sA.body.transactions || []).find((t) => t.id === revDebtIds[0] || t.originalTxId === revDebtIds[0]);
              const eA = (sA.body.transactions || []).find((t) => t.id === revDebtIds[1] || t.originalTxId === revDebtIds[1]);
              assert(!mA?.pendingAmountModification && Math.abs(Number(mA?.originalAmount) - 40) <= 0.01, 'U21: reversed 8d mod expired cleanly');
              assert(!eA?.pendingExtension && eA?.dueDate === dueIso21, 'U21: reversed 8d ext expired cleanly');
              assert((sA.body.transactions || []).some((t) => t.note === fxFixNote && t.settled === true), 'U21: FxFix settled');
              assert((sA.body.transactions || []).some((t) => t.note === fxFltNote && t.settled === true), 'U21: FxFlt settled');
            }, 'U21: Reversed roles, bilateral FX Fixed vs Floating, quotas/limits & reversed 7d expiry stable across 15s', {
              auth: alice,
              requiredNotes: [revBorAccNote, revExpAccNote, revIncAccNote, fxFixNote, fxFltNote, `${uid}_RevBobMod`, `${uid}_RevBobExt`, `${uid}_RevBobSet`],
              absentTxIds: [revExpNewId, revExpSetClaimId],
              absentNotes: [revBorRejNote, revExpCanNote, revIncRejNote, `${uid}_RevExp8d`, `${uid}_RevSetClaim`],
              expectedWalletCash: 5065,
              cashTolerance: 0.4,
              expectedHeaderOwedToMe: 35,
              expectedHeaderYouOwe: 75,
              expectedContactsOwedToMe: 0,
              expectedContactsYouOwe: 40,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: -40 },
              ],
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: revDebtIds,
                  absentTxIds: [revExpNewId, revExpSetClaimId],
                  absentNotes: [revBorRejNote, revExpCanNote, revIncRejNote, `${uid}_RevExp8d`, `${uid}_RevSetClaim`],
                  staleBackupAttempt: true,
                  expectedWalletCash: 4935,
                  cashTolerance: 0.4,
                  expectedHeaderOwedToMe: 75,
                  expectedHeaderYouOwe: 35,
                  expectedContactsOwedToMe: 40,
                  expectedContactsYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 40 },
                  ],
                },
              ],
            });
          } finally {
            await apiReq('/api/test/set-rate', 'POST', { resetAll: true }).catch(() => {});
            await aliceObj.context.close();
            await bobObj.context.close();
            await charlieObj.context.close();
            await daveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 22: Offline REJECTED Batch Quarantine + Wallet Refund + Full LOCAL Lifecycle & Server LOCAL Partition Isolation -> 15s
      // =======================================================================
      {
        id: 'U22',
        name: 'U22: Offline REJECTED quarantine + wallet refund + full LOCAL lifecycle (create/edit/settle/delete/archive-restore) + server LOCAL partition isolation -> 15s',
        run: async () => {
          const uid = nextUid('u22');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U22', `${uid}_d1`);
          await seedWalletCash(alice, 5000);
          const aliceObj = await openAuthenticatedPage(browser, alice, uid, { offlineCapable: true });
          try {
            // 1. Setup PIN (1357) for StepUpBatchSyncModal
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
            const pinPromise = aliceObj.page.waitForResponse((r) => r.url().includes('/api/auth/update-profile'), { timeout: 10000 }).catch(() => null);
            for (const d of ['1', '3', '5', '7']) {
              await aliceObj.page.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
            }
            const pinResp = await pinPromise;
            if (pinResp && pinResp.status() !== 200) {
              const pwIn = aliceObj.page.getByPlaceholder('كلمة المرور الحالية');
              await pwIn.waitFor({ state: 'visible', timeout: 6000 });
              await pwIn.fill(TEST_PASSWORD);
              await triggerAndWaitApi(aliceObj.page, '/api/auth/update-profile', () => aliceObj.page.getByRole('button', { name: 'تأكيد', exact: true }).click());
            }
            aliceObj.controller.allow403Or409 = false;
            await aliceObj.page.getByText(/مفعل \(رمز PIN\)/).first().waitFor({ state: 'visible', timeout: 8000 });

            // Online reload once so lazy SecurityLockScreen chunk is cached before going offline
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await unlockPinIfLocked(aliceObj.page, '1357');
            await waitForAuthenticatedShell(aliceObj.page);

            // 2. Go OFFLINE -> create 2 valid direct txs + inject 1 rejectable offline op -> reload offline -> Step-Up reconnect -> verify partial REJECTED quarantine + wallet refund!
            await aliceObj.setOfflineMode(true);
            const keep1Note = `${uid}_QuarKeepExp30`;
            const keep2Note = `${uid}_QuarKeepDebt40`;
            const rejNote = `${uid}_QuarReject55`;
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '30', note: keep1Note, isOffline: true });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'OffLocalU22', amount: '40', note: keep2Note, isOffline: true });

            const rejOpId = `op_rej_${Date.now()}`;
            const rejTxId = `tx_rej_${Date.now()}`;
            await aliceObj.page.evaluate(async ({ uidVal, opId, txId, noteVal }) => {
              const { storageService } = await import('/src/services/storageService.ts');
              const existingTxs = storageService.getTransactions(uidVal, 'ONLINE') || [];
              const rejTx = {
                id: txId,
                contactId: 'c-direct-cashflow',
                contactName: 'مصاريف نقدية',
                signedAmount: -55,
                originalAmount: 55,
                remainingAmount: 55,
                originalCurrency: 'USD',
                category: 'Other',
                flowType: 'EXPENSE',
                isRequestCashflow: true,
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
                note: noteVal,
                offlinePendingSync: true,
              };
              storageService.saveTransactions([rejTx, ...existingTxs], uidVal, 'ONLINE');
              storageService.saveWalletCash(4875, uidVal, 'ONLINE');
              const curSettings = storageService.getSettings(uidVal, 'ONLINE');
              storageService.saveSettings({ ...curSettings, currentWalletCash: 4875 }, uidVal, 'ONLINE');
              storageService.enqueueOfflineDirectOp({
                opId,
                userId: uidVal,
                accountId: uidVal,
                createdAt: new Date().toISOString(),
                transaction: rejTx,
              });
            }, { uidVal: alice.user.id, opId: rejOpId, txId: rejTxId, noteVal: rejNote });
            await aliceObj.page.waitForTimeout(200);

            // Reload while still offline to boot clean from storageService with 4875 & [Keep1, Keep2, RejTx]
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await unlockPinIfLocked(aliceObj.page, '1357');
            await waitForAuthenticatedShell(aliceObj.page);

            // Reconnect -> 1) Wrong Step-Up PIN (9999) rejected & keeps outbox intact -> 2) Correct PIN (1357) under 2-shot 503 HTML keeps outbox/wallet intact without deferred auto-backup clobber -> 3) Clean flush under 1-shot 503 HTML retry applies APPLIED + REJECTED!
            aliceObj.controller.allow403Or409 = true;
            aliceObj.controller.allowExpectedNetworkErrors = true;
            await aliceObj.setOfflineMode(false);
            aliceObj.controller.allowExpectedNetworkErrors = true;
            const stepM = aliceObj.page.locator('div.fixed.inset-0', { hasText: /تأكيد الأمان لمزامنة المعاملات المباشرة|تأكيد الهوية|رمز PIN|Security Check/ }).last();
            await stepM.waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
            if ((await stepM.count()) > 0 && (await stepM.isVisible().catch(() => false))) {
              for (const d of ['9', '9', '9', '9']) {
                await stepM.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
              }
              await stepM.getByText(/رمز الحماية.*غير صحيحة|رمز PIN غير صحيح/).first().waitFor({ state: 'visible', timeout: 6000 });
              const outboxAfterWrong = await aliceObj.page.evaluate(async (uidVal) => {
                const { storageService } = await import('/src/services/storageService.ts');
                return storageService.getOfflineDirectOutbox(uidVal).length;
              }, alice.user.id);
              assert(outboxAfterWrong >= 2, `U22: wrong Step-Up PIN left outbox queued (${outboxAfterWrong})`);
              await aliceObj.page.waitForTimeout(750);

              // Test 2-shot 503 HTML failure on sync-direct-batch: deferred backup must NOT clobber outbox or walletCash (4875)
              const injU22Batch2 = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/sync-direct-batch', {
                status: 503,
                maxHits: 2,
                matchFn: (req) => {
                  const hdrs = req.headers();
                  const post = req.postData() || '';
                  return Boolean(hdrs['x-step-up-token'] || post.includes('stepUpToken'));
                },
              });
              try {
                for (const d of ['1', '3', '5', '7']) {
                  await stepM.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
                }
                const dl2 = Date.now() + 8000;
                while (injU22Batch2.hits < 2 && Date.now() < dl2) {
                  await aliceObj.page.waitForTimeout(60);
                }
                assert(injU22Batch2.hits === 2, `U22: expected 2 injected 503 HTML hits on sync-direct-batch fail test, got ${injU22Batch2.hits}`);
              } finally {
                await injU22Batch2.cleanup();
              }
              await aliceObj.page.waitForTimeout(350);
              const postFailOutboxState = await aliceObj.page.evaluate(async (uidVal) => {
                const { storageService } = await import('/src/services/storageService.ts');
                return {
                  len: storageService.getOfflineDirectOutbox(uidVal).length,
                  cash: storageService.getWalletCash(uidVal, 'ONLINE'),
                };
              }, alice.user.id);
              assert(postFailOutboxState.len >= 3 && Math.abs(postFailOutboxState.cash - 4875) <= 0.1, `U22: deferred backup did NOT clobber outbox/cash after 2-shot 503 sync-direct-batch failure (len=${postFailOutboxState.len}, cash=${postFailOutboxState.cash})`);
            }

            // Now flush via PendingOnlineBanner (or reload) with 1-shot 503 HTML retry -> succeeds cleanly!
            const injU22Batch1 = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/sync-direct-batch', {
              status: 503,
              matchFn: (req) => {
                const hdrs = req.headers();
                const post = req.postData() || '';
                return Boolean(hdrs['x-step-up-token'] || post.includes('stepUpToken'));
              },
            });
            let batchResp = null;
            try {
              const batchRespP = aliceObj.page
                .waitForResponse((r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200, { timeout: 25000 })
                .catch((err) => ({ __err: err }));
              const syncNowBtn = aliceObj.page.getByRole('button', { name: /مزامنة الآن|إرسال الآن|مزامنة المعاملات/ }).first();
              if ((await syncNowBtn.count()) > 0 && (await syncNowBtn.isVisible().catch(() => false))) {
                await syncNowBtn.click();
              } else {
                await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
                await unlockPinIfLocked(aliceObj.page, '1357');
              }
              const stepMRetry = aliceObj.page.locator('div.fixed.inset-0', { hasText: /تأكيد الأمان لمزامنة المعاملات المباشرة|تأكيد الهوية|رمز PIN|Security Check/ }).last();
              await stepMRetry.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
              if ((await stepMRetry.count()) > 0 && (await stepMRetry.isVisible().catch(() => false))) {
                for (const d of ['1', '3', '5', '7']) {
                  await stepMRetry.locator('button', { hasText: new RegExp(`^${d}`) }).first().click();
                }
              }
              batchResp = await batchRespP;
              if (batchResp && '__err' in batchResp) throw batchResp.__err;
              assert(injU22Batch1.hits === 1, `U22: expected 1 injected 503 HTML hit on clean sync-direct-batch retry, got ${injU22Batch1.hits}`);
            } finally {
              await injU22Batch1.cleanup();
            }
            aliceObj.controller.allowExpectedNetworkErrors = false;
            aliceObj.controller.allow403Or409 = false;
            const batchJson = await batchResp.json();
            assert(batchJson.appliedCount >= 2 && batchJson.rejectedCount >= 1, `U22: expected >=2 APPLIED & >=1 REJECTED (got ${JSON.stringify({ applied: batchJson.appliedCount, rejected: batchJson.rejectedCount })})`);
            const rejResult = (batchJson.results || []).find((r) => r.txId === rejTxId || r.opId === rejOpId);
            assert(rejResult?.status === 'REJECTED' && rejResult?.reasonCode === 'DIRECT_ONLY_REQUIRED', `U22: expected REJECTED DIRECT_ONLY_REQUIRED (got ${JSON.stringify(rejResult)})`);

            await aliceObj.page.waitForTimeout(400);
            const qState = await aliceObj.page.evaluate(async (uidVal) => {
              const { storageService } = await import('/src/services/storageService.ts');
              return {
                quarantine: storageService.getOfflineDirectQuarantine(uidVal),
                outbox: storageService.getOfflineDirectOutbox(uidVal),
                cash: storageService.getWalletCash(uidVal, 'ONLINE'),
                unloadKey: localStorage.getItem('fairshare_pending_unload_backup_v1'),
              };
            }, alice.user.id);
            assert(qState.quarantine.some((q) => q.transaction?.id === rejTxId || q.opId === rejOpId), 'U22: rejected op quarantined in fairshare_offline_direct_quarantine_v1');
            assert(qState.outbox.length === 0, `U22: outbox cleared after sync (len=${qState.outbox.length})`);
            assert(Math.abs(qState.cash - 4930) <= 0.1, `U22: walletCash cleanly refunded 55 -> 4930 (got ${qState.cash})`);
            assert(!qState.unloadKey, 'U22: no lingering fairshare_pending_unload_backup_v1 after sync');

            // Disable PIN lock via AccountSecurityView before Step 3 direct-online UI lifecycle (so normal non-stepUp transactions run freely)
            aliceObj.controller.allow403Or409 = true;
            await clickDesktopTab(aliceObj.page, /الحساب والأمان/);
            await aliceObj.page.getByRole('button', { name: /أمان وقفل الحساب/ }).first().click();
            const offLockRow = aliceObj.page.locator('div.flex.items-center.justify-between', { has: aliceObj.page.locator('h4', { hasText: 'قفل التطبيق' }) }).first();
            await offLockRow.waitFor({ state: 'visible', timeout: 8000 });
            await offLockRow.locator('label').first().click();
            const offPwIn = aliceObj.page.getByPlaceholder('كلمة المرور الحالية');
            await offPwIn.waitFor({ state: 'visible', timeout: 8000 });
            await offPwIn.fill(TEST_PASSWORD);
            await triggerAndWaitApi(aliceObj.page, '/api/auth/update-profile', () => aliceObj.page.getByRole('button', { name: 'تأكيد', exact: true }).click());
            aliceObj.controller.allow403Or409 = false;
            await aliceObj.page.getByText(/غير مفعل|معطل/).first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});

            // 3. Full LOCAL lifecycle via UI (no friends needed): BORROW 25 -> dated INCOME 60 collect -> edit LEND 40->55 -> partial settle 15 -> full settle BORROW 25 -> archive & restore contact -> delete EXPENSE 10
            const locBorNote = `${uid}_LocBor25`;
            const locDatIncNote = `${uid}_LocDatInc60`;
            const locDelExpNote = `${uid}_LocDelExp10`;

            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocFlowU22', amount: '25', note: locBorNote });
            await createDirectViaUI(aliceObj.page, { kind: 'INCOME', dated: true, amount: '60', note: locDatIncNote });
            // Collect dated INCOME 60 -> 4930 + 25 + 60 = 5015
            const diCard = await ensureFeedCardExpanded(aliceObj.page, locDatIncNote);
            await diCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const diModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => diModal.getByRole('button', { name: 'تأكيد السداد' }).click());
            await diModal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Test 2-shot 503 HTML polite toast + rollback on OffLocalU22 modify-debt (40 -> 99 rolled back to 40), then clean edit OffLocalU22 debt 40 -> 55 (5015 - 15 = 5000)
            {
              const k2FailCard = await ensureFeedCardExpanded(aliceObj.page, keep2Note);
              await k2FailCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
              const k2FailModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await k2FailModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('99');
              const injU22ModFail = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => k2FailModal.locator('button[type="submit"]').click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U22 modify-debt 2-shot 503 polite rollback', { injector: injU22ModFail, expectedHits: 2 });
                assert(injU22ModFail.hits === 2, `U22: expected 2 injected 503 HTML hits on modify-debt fail test, got ${injU22ModFail.hits}`);
              } finally {
                await injU22ModFail.cleanup();
              }
              if (await k2FailModal.isVisible().catch(() => false)) {
                await k2FailModal.getByRole('button', { name: 'إغلاق', exact: true }).last().click();
                await k2FailModal.waitFor({ state: 'hidden', timeout: 6000 });
              }
              await aliceObj.page.waitForTimeout(250);
              const vAfterModFail = await captureVaultSnapshot(aliceObj.page, alice.user.id);
              const k2VaultFail = vAfterModFail.txDetails.find((t) => t.note === keep2Note);
              assert(Math.abs(Number(k2VaultFail?.originalAmount) - 40) <= 0.01, `U22: Vault rolled OffLocalU22 back to 40 after 2-shot 503 (got ${k2VaultFail?.originalAmount})`);
            }
            const k2Card = await ensureFeedCardExpanded(aliceObj.page, keep2Note);
            await k2Card.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const k2Modal = aliceObj.page.locator('div.fixed.inset-0').last();
            await k2Modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('55');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => k2Modal.locator('button[type="submit"]').click());
            await k2Modal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Partial settle OffLocalU22 15 USD -> 5000 + 15 = 5015, rem = 40
            const k2SetCard = await ensureFeedCardExpanded(aliceObj.page, keep2Note);
            await k2SetCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const k2SetM = aliceObj.page.locator('div.fixed.inset-0').last();
            await k2SetM.locator('input[type="number"]').fill('15');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => k2SetM.getByRole('button', { name: 'تأكيد السداد' }).click());
            await k2SetM.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Full settle LocBor25 (25 USD -> 5015 - 25 = 4990, LocFlowU22 settled 0)
            const lbCard = await ensureFeedCardExpanded(aliceObj.page, locBorNote);
            await lbCard.getByRole('button', { name: 'تأكيد السداد' }).click();
            const lbM = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => lbM.getByRole('button', { name: 'تأكيد السداد' }).click());
            await lbM.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Archive LocFlowU22 then Restore from ArchiveView + 1-shot 502 HTML retry test on /api/sync/backup
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const lfCard = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: 'LocFlowU22' }) }).first();
            await lfCard.waitFor({ state: 'visible', timeout: 8000 });
            await lfCard.click();
            const injU22Arch = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/backup', { status: 502 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => lfCard.getByRole('button', { name: 'أرشفة' }).click());
            } finally {
              assert(injU22Arch.hits === 1, `U22: expected 1 injected 502 HTML hit on archive /api/sync/backup, got ${injU22Arch.hits}`);
              await injU22Arch.cleanup();
            }
            await clickDesktopTab(aliceObj.page, /الأرشيف/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const archRow = aliceObj.page.locator('div.rounded-3xl', { hasText: 'LocFlowU22' }).first();
            await archRow.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => archRow.getByRole('button', { name: 'استعادة' }).click());

            // Create & delete local direct EXPENSE 10 -> 4990
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '10', note: locDelExpNote });
            await deleteDirectTxUI(aliceObj.page, locDelExpNote, true);

            // 4. Server `mode: 'LOCAL'` Partition Isolation check (create-direct + sync-direct-batch + settle-direct with mode:'LOCAL')
            const locPartExpId = `tx_locpart_${crypto.randomUUID()}`;
            const locPartDebtId = `tx_locpart_${crypto.randomUUID()}`;
            const lpCreate = await apiReq('/api/transactions/create-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'LOCAL',
              transaction: { id: locPartExpId, contactId: 'c-direct-cashflow', contactName: 'عوائد نقدية', signedAmount: 200, originalAmount: 200, originalCurrency: 'USD', category: 'Other', flowType: 'INCOME', isDirectCashflow: true, mode: 'LOCAL', date: new Date().toISOString(), note: `${uid}_LocalPartitionOnly` },
            }, { token: alice.token });
            assert(lpCreate.status === 200 || lpCreate.status === 201, `U22: mode=LOCAL create-direct succeeded (${lpCreate.status})`);

            const lpBatch = await apiReq('/api/transactions/sync-direct-batch', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'LOCAL',
              items: [{
                opId: `op_lp_${Date.now()}`, accountId: alice.user.id, createdAt: new Date().toISOString(),
                transaction: { id: locPartDebtId, contactId: 'c-locpart-1', contactName: 'LocalPartPeer', signedAmount: -77, originalAmount: 77, remainingAmount: 77, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', isDirectDebt: true, mode: 'LOCAL', date: new Date().toISOString(), note: `${uid}_LocalPartDebt` },
              }],
            }, { token: alice.token });
            assert(lpBatch.status === 200 && lpBatch.body?.appliedCount === 1, `U22: mode=LOCAL sync-direct-batch applied (${lpBatch.status})`);

            const lpSettle = await apiReq('/api/transactions/settle-direct', 'POST', {
              userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'LOCAL',
              settlements: [{ transactionId: locPartDebtId, debtAmount: 77 }],
            }, { token: alice.token });
            assert(lpSettle.status === 200 && lpSettle.body?.settledCount === 1, `U22: mode=LOCAL settle-direct succeeded (${lpSettle.status})`);

            const keep2Id = (await restoreLedger(alice)).body.transactions.find((t) => t.note === keep2Note).id;
            const aliceTab2Obj = await openAuthenticatedPage(browser, alice, `${uid}-live`);
            try {
              let u22RestoreInj = null;
              await verifyDeepBatch15s(aliceObj.page, async (round) => {
                if ((round === 2 || round === 5) && u22RestoreInj) {
                  assert(u22RestoreInj.hits === 1, `U22 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u22RestoreInj.hits}`);
                  u22RestoreInj = null;
                }
                const [s, vA, vLive, domLive, outboxLenA, quarantineNow] = await Promise.all([
                  restoreLedger(alice),
                  captureVaultSnapshot(aliceObj.page, alice.user.id),
                  captureVaultSnapshot(aliceTab2Obj.page, alice.user.id),
                  aliceTab2Obj.page.evaluate(() => document.body?.textContent || ''),
                  aliceObj.page.evaluate(async (uidVal) => {
                    const { storageService } = await import('/src/services/storageService.ts');
                    return storageService.getOfflineDirectOutbox(uidVal).length;
                  }, alice.user.id),
                  aliceObj.page.evaluate(async (uidVal) => {
                    const { storageService } = await import('/src/services/storageService.ts');
                    return storageService.getOfflineDirectQuarantine(uidVal);
                  }, alice.user.id),
                ]);
                const txs = s.body?.transactions || [];
                assert(outboxLenA === 0, `U22 [round ${round}]: offline outbox not empty (${outboxLenA})`);
                assert(!txs.some((t) => t.id === locPartExpId || t.id === locPartDebtId || String(t.note || '').includes(`${uid}_LocalPartitionOnly`)), `U22 [round ${round}]: mode=LOCAL txs isolated from ONLINE ledger`);
                assert(!txs.some((t) => t.id === rejTxId) && !vA.txDetails.some((t) => t.id === rejTxId) && !vLive.txDetails.some((t) => t.id === rejTxId), `U22 [round ${round}]: rejected offline tx never resurrected in Server or Vault`);
                assert(!domLive.includes(rejNote), `U22 [round ${round}]: live DOM never showed rejected note`);
                const k2 = txs.find((t) => t.id === keep2Id);
                const vK2 = vA.txDetails.find((t) => t.id === keep2Id);
                const vK2L = vLive.txDetails.find((t) => t.id === keep2Id);
                assert(Math.abs(Number(k2?.originalAmount) - 55) <= 0.01 && Math.abs(Number(k2?.remainingAmount) - 40) <= 0.01, `U22 [round ${round}]: OffLocalU22 debt=55 rem=40 (got ${k2?.originalAmount}/${k2?.remainingAmount})`);
                assert(Math.abs(Number(vK2?.originalAmount) - 55) <= 0.01 && Math.abs(Number(vK2?.remainingAmount) - 40) <= 0.01 && Math.abs(Number(vK2L?.originalAmount) - 55) <= 0.01 && Math.abs(Number(vK2L?.remainingAmount) - 40) <= 0.01, `U22 [round ${round}]: Vault OffLocalU22 debt=55 rem=40 across primary & live tab`);
                assert((k2?.amountModificationHistory || []).length === 1 && (vK2?.amountModificationHistory || []).length === 1 && (vK2L?.amountModificationHistory || []).length === 1, `U22 [round ${round}]: OffLocalU22 modHistory parity across Server & Vaults`);
                assert((k2?.repaymentHistory || []).length === 1 && (vK2?.repaymentHistory || []).length === 1 && (vK2L?.repaymentHistory || []).length === 1, `U22 [round ${round}]: OffLocalU22 repaymentHistory parity across Server & Vaults`);
                const restoredC = (s.body?.contacts || []).find((c) => c.name === 'LocFlowU22');
                assert(restoredC && !restoredC.isArchived, `U22 [round ${round}]: LocFlowU22 restored from archive`);
                assert(quarantineNow.some((q) => q.transaction?.id === rejTxId), `U22 [round ${round}]: offline quarantine persisted across reloads`);
              }, 'U22: Offline REJECTED quarantine + wallet refund + full LOCAL lifecycle + server LOCAL partition isolation stable across 15s', {
                onBeforeRound: async (round) => {
                  if (round === 2) {
                    u22RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                    return u22RestoreInj;
                  }
                  if (round === 3) {
                    const staleIso = '2020-01-01T00:00:00.000Z';
                    const curSrv = await restoreLedger(alice);
                    await apiReq('/api/sync/backup', 'POST', {
                      userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                      walletCash: 4875,
                      contacts: (curSrv.body?.contacts || []).map((c) => (c.name === 'LocFlowU22' ? { ...c, isArchived: true, updatedAt: staleIso } : { ...c, updatedAt: staleIso })),
                      transactions: [
                        ...(curSrv.body?.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
                        { id: rejTxId, contactId: 'c-direct-cashflow', contactName: 'مصاريف نقدية', signedAmount: -55, originalAmount: 55, remainingAmount: 55, originalCurrency: 'USD', category: 'Other', flowType: 'EXPENSE', isRequestCashflow: true, mode: 'ONLINE', status: 'PENDING_APPROVAL', date: staleIso, updatedAt: staleIso, note: rejNote },
                      ],
                      clientUpdatedAt: staleIso,
                    }, { token: alice.token, bypassCooldown: true });
                  }
                  if (round === 5) {
                    u22RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                    return u22RestoreInj;
                  }
                  return null;
                },
                auth: alice,
                requiredNotes: [keep1Note, keep2Note, locBorNote, locDatIncNote],
                absentTxIds: [rejTxId, locPartExpId, locPartDebtId],
                absentNotes: [rejNote, locDelExpNote, `${uid}_LocalPartitionOnly`, `${uid}_LocalPartDebt`],
                expectedWalletCash: 4990,
                expectedOwedToMe: 40,
                expectedYouOwe: 0,
                expectedPeerBalances: [
                  { match: 'OffLocalU22', tab: 'LOCAL', expectedNet: 40 },
                  { match: 'LocFlowU22', tab: 'LOCAL', expectedNet: 0 },
                ],
                staleBackupAttempt: { walletCash: 5000, transactions: [] },
                liveNoReloadPages: [
                  {
                    page: aliceTab2Obj.page,
                    auth: alice,
                    requiredTxIds: [keep2Id],
                    absentTxIds: [rejTxId, locPartExpId, locPartDebtId],
                    requiredNotes: [keep1Note, keep2Note, locBorNote, locDatIncNote],
                    absentNotes: [rejNote, locDelExpNote, `${uid}_LocalPartitionOnly`, `${uid}_LocalPartDebt`],
                    expectedWalletCash: 4990,
                    expectedOwedToMe: 40,
                    expectedYouOwe: 0,
                    expectedPeerBalances: [
                      { match: 'OffLocalU22', tab: 'LOCAL', expectedNet: 40 },
                      { match: 'LocFlowU22', tab: 'LOCAL', expectedNet: 0 },
                    ],
                  },
                ],
              });
            } finally {
              await aliceTab2Obj.context.close();
            }
          } finally {
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 23: Two-Party Pending Conflict Races (Accept vs Cancel, Accept vs Reject, Edit-Pending vs Accept) -> 15s
      // =======================================================================
      {
        id: 'U23',
        name: 'U23: Two-party pending races (Accept vs Cancel, Accept vs Reject, Edit-Pending vs Accept) -> zero discrepancy both parties across 15s',
        run: async () => {
          const uid = nextUid('u23');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U23', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U23', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const aliceTab2Obj = await openAuthenticatedPage(browser, alice, `${uid}-a-live`);
          const bobTab2Obj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            const noteAC = `${uid}_AccVsCanc`;
            const noteAR = `${uid}_AccVsRej`;
            const noteEA = `${uid}_EditVsAcc`;
            const noteUiAC = `${uid}_UiAccVsCanc`;
            const idAC = `tx-${crypto.randomUUID()}`;
            const idAR = `tx-${crypto.randomUUID()}`;
            const idEA = `tx-${crypto.randomUUID()}`;
            const idUiAC = `tx-${crypto.randomUUID()}`;

            for (const [tid, n] of [
              [idAC, noteAC],
              [idAR, noteAR],
              [idEA, noteEA],
              [idUiAC, noteUiAC],
            ]) {
              const cr = await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id,
                senderUsername: alice.user.username,
                senderName: alice.user.name,
                targetUsername: bob.user.username,
                transaction: {
                  id: tid,
                  contactName: `@${bob.user.username}`,
                  signedAmount: -40,
                  originalAmount: 40,
                  remainingAmount: 40,
                  originalCurrency: 'USD',
                  category: 'Loan & Repayment',
                  flowType: 'YOU_PAID_THEM',
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                  date: new Date().toISOString(),
                  note: n,
                },
              }, { token: alice.token, bypassCooldown: true });
              assert(cr.status === 200 || cr.status === 201, `U23: create ${n} failed (${cr.status})`);
            }

            aliceObj.controller.allowExpectedNetworkErrors = true;
            bobObj.controller.allowExpectedNetworkErrors = true;

            // Race 1: Bob CONFIRM vs Alice CANCEL
            const race1 = await Promise.all([
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: idAC,
              }, { token: bob.token }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username,
                senderUsername: alice.user.username,
                actionType: 'CANCEL',
                transactionId: idAC,
              }, { token: alice.token }),
            ]);
            const r1Sorted = race1.map((r) => r.status).sort((a, b) => a - b);
            assert(r1Sorted[0] === 200 && [400, 404, 409].includes(r1Sorted[1]), `U23 Race1 Confirm vs Cancel expected [200,400/404/409], got ${JSON.stringify(r1Sorted)}`);
            const r1Loser = race1.find((r) => r.status !== 200);
            assert(typeof r1Loser?.body?.error === 'string' && r1Loser.body.error.trim().length > 0, `U23 Race1 losing response must carry clear error (got ${JSON.stringify(r1Loser?.body)})`);

            // Race 1B (Browser UI): Bob VerificationConfirmModal CONFIRM vs Alice CancelTransactionModal CANCEL
            await Promise.all([reloadAndWaitRestore(aliceObj.page), reloadAndWaitRestore(bobObj.page)]);
            await Promise.all([clickDesktopTab(aliceObj.page, /سجل المعاملات/), clickDesktopTab(bobObj.page, /سجل المعاملات/)]);
            const uiBanA = aliceObj.page.locator('main div.rounded-2xl', { hasText: noteUiAC }).first();
            const uiBanB = bobObj.page.locator('main div.rounded-2xl', { hasText: noteUiAC }).first();
            await Promise.all([uiBanA.waitFor({ state: 'visible', timeout: 8000 }), uiBanB.waitFor({ state: 'visible', timeout: 8000 })]);

            const openCancBtnA = uiBanA.getByRole('button', { name: 'إلغاء الطلب' });
            const openAccBtnB = uiBanB.getByRole('button', { name: 'قبول', exact: true });
            assert((await openCancBtnA.locator('.animate-spin').count()) === 0, 'U23 Race1B: Alice cancel trigger button must not spin before click');
            assert((await openAccBtnB.locator('.animate-spin').count()) === 0, 'U23 Race1B: Bob accept trigger button must not spin before click');
            await openCancBtnA.click();
            await openAccBtnB.click();

            const cancelModalA = aliceObj.page.locator('div[role="dialog"]').last();
            const acceptModalB = bobObj.page.locator('div.fixed.inset-0').last();
            await Promise.all([cancelModalA.waitFor({ state: 'visible', timeout: 8000 }), acceptModalB.waitFor({ state: 'visible', timeout: 8000 })]);
            assert((await cancelModalA.locator('.animate-spin').count()) === 0, 'U23 Race1B: CancelTransactionModal must not spin on open');
            assert((await openCancBtnA.locator('.animate-spin').count()) === 0, 'U23 Race1B: Trigger button must not spin after modal open');

            const uiConfirmCancelBtnA = cancelModalA.getByRole('button', { name: 'إلغاء المعاملة' }).first();
            assert(await uiConfirmCancelBtnA.isDisabled(), 'U23 Race1B: CancelTransactionModal submit must be disabled pre-checkbox');
            const cbCancA = cancelModalA.locator('input[type="checkbox"]').first();
            if (!(await cbCancA.isChecked())) await cbCancA.check();
            assert(await uiConfirmCancelBtnA.isEnabled(), 'U23 Race1B: CancelTransactionModal submit must enable after checkbox');

            const cbAccB = acceptModalB.locator('input[type="checkbox"]').first();
            if ((await cbAccB.count()) > 0 && !(await cbAccB.isChecked())) await cbAccB.check();
            const uiConfirmAccBtnB = acceptModalB.getByRole('button', { name: 'الموافقة على الطلب' }).first();

            const [uiRaceRespA, uiRaceRespB] = await Promise.all([
              triggerAndWaitApi(aliceObj.page, '/api/transactions/respond-online', () => uiConfirmCancelBtnA.click(), { anyStatus: true }),
              triggerAndWaitApi(bobObj.page, '/api/transactions/respond-online', () => uiConfirmAccBtnB.click(), { anyStatus: true }),
            ]);
            const r1bSorted = [uiRaceRespA.status(), uiRaceRespB.status()].sort((a, b) => a - b);
            assert(r1bSorted[0] === 200 && [400, 404, 409].includes(r1bSorted[1]), `U23 Race1B UI Confirm vs CancelTransactionModal expected [200,400/404/409], got ${JSON.stringify(r1bSorted)}`);
            await aliceObj.page.waitForFunction(() => !document.querySelector('[role="dialog"] .animate-spin'), null, { timeout: 5000 }).catch(() => {});
            assert((await cancelModalA.locator('.animate-spin').count()) === 0, 'U23 Race1B: Alice CancelTransactionModal spinner must stop after response');
            await aliceObj.page.waitForTimeout(300);

            // Race 2: Bob CONFIRM vs Bob REJECT
            const race2 = await Promise.all([
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: idAR,
              }, { token: bob.token }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'REJECT',
                transactionId: idAR,
              }, { token: bob.token }),
            ]);
            const r2Sorted = race2.map((r) => r.status).sort((a, b) => a - b);
            assert(r2Sorted[0] === 200 && [400, 404, 409].includes(r2Sorted[1]), `U23 Race2 Confirm vs Reject expected [200,400/404/409], got ${JSON.stringify(r2Sorted)}`);
            const r2Loser = race2.find((r) => r.status !== 200);
            assert(typeof r2Loser?.body?.error === 'string' && r2Loser.body.error.trim().length > 0, `U23 Race2 losing response must carry clear error (got ${JSON.stringify(r2Loser?.body)})`);

            // Race 3: Alice edit-pending (40 -> 55) vs Bob CONFIRM
            const race3 = await Promise.all([
              apiReq('/api/transactions/edit-pending', 'POST', {
                senderUsername: alice.user.username,
                transactionId: idEA,
                updates: { originalAmount: 55, remainingAmount: 55, signedAmount: -55 },
              }, { token: alice.token }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: idEA,
              }, { token: bob.token }),
            ]);
            const r3Sorted = race3.map((r) => r.status).sort((a, b) => a - b);
            assert(r3Sorted[0] === 200 && [400, 404, 409].includes(r3Sorted[1]), `U23 Race3 Edit vs Confirm expected [200,400/404/409], got ${JSON.stringify(r3Sorted)}`);
            const r3Loser = race3.find((r) => r.status !== 200);
            assert(typeof r3Loser?.body?.error === 'string' && r3Loser.body.error.trim().length > 0, `U23 Race3 losing response must carry clear error (got ${JSON.stringify(r3Loser?.body)})`);

            // If edit-pending won Race 3 before CONFIRM arrived, Bob confirms the edited 55 USD pending tx cleanly
            const preCheckA = await restoreLedger(alice);
            const tEaMid = (preCheckA.body?.transactions || []).find((t) => t.id === idEA);
            if (tEaMid?.status === 'PENDING_APPROVAL') {
              const confEdited = await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: idEA,
              }, { token: bob.token });
              assert(confEdited.status === 200, `U23: Bob follow-up confirm of edited pending tx failed (${confEdited.status})`);
            }

            aliceObj.controller.allowExpectedNetworkErrors = false;
            bobObj.controller.allowExpectedNetworkErrors = false;

            const [initA, initB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
            const effRem = (t) => Number(t?.remainingAmount ?? t?.originalAmount);
            const expectedOutcome = new Map();
            const confirmedIds = [];
            const absentIds = [];
            const confirmedNotes = [];
            const absentNotes = [];
            let expOwedA = 0;
            for (const [tid, n] of [
              [idAC, noteAC],
              [idUiAC, noteUiAC],
              [idAR, noteAR],
              [idEA, noteEA],
            ]) {
              const tA = (initA.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              const tB = (initB.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              if (!tA && !tB) {
                expectedOutcome.set(tid, { status: 'ABSENT', origAmt: 0, remAmt: null });
                absentIds.push(tid);
                absentNotes.push(n);
              } else {
                assert(Boolean(tA) && Boolean(tB), `U23 pre-15s split-brain on ${n}: A=${Boolean(tA)} B=${Boolean(tB)}`);
                assert(tA.status === tB.status && (tA.status === 'CONFIRMED' || tA.status === 'REJECTED'), `U23 pre-15s ${n} status mismatch A=${tA.status} B=${tB.status}`);
                assert(Math.abs(Number(tA.originalAmount) - Number(tB.originalAmount)) <= 0.01, `U23 pre-15s ${n} origAmt mismatch A=${tA.originalAmount} B=${tB.originalAmount}`);
                const remVal = tA.status === 'CONFIRMED' ? effRem(tA) : null;
                if (tA.status === 'CONFIRMED') {
                  assert(Math.abs(effRem(tA) - effRem(tB)) <= 0.01, `U23 pre-15s ${n} remAmt mismatch A=${effRem(tA)} B=${effRem(tB)}`);
                  confirmedIds.push(tid);
                  confirmedNotes.push(n);
                  expOwedA = round2(expOwedA + effRem(tA));
                }
                expectedOutcome.set(tid, { status: tA.status, origAmt: Number(tA.originalAmount), remAmt: remVal });
              }
            }

            const expCashA = round2(5000 - expOwedA);
            const expCashB = round2(5000 + expOwedA);
            assert(Math.abs(Number(initA.body?.walletCash) - expCashA) <= 0.02, `U23 pre-15s Alice cash=${initA.body?.walletCash} vs ${expCashA}`);
            assert(Math.abs(Number(initB.body?.walletCash) - expCashB) <= 0.02, `U23 pre-15s Bob cash=${initB.body?.walletCash} vs ${expCashB}`);

            for (const pg of [aliceObj.page, bobObj.page, aliceTab2Obj.page, bobTab2Obj.page]) {
              await reloadAndWaitRestore(pg);
            }
            await aliceObj.page.waitForTimeout(400);

            let u23RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u23RestoreInj) {
                assert(u23RestoreInj.hits === 1, `U23 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u23RestoreInj.hits}`);
                u23RestoreInj = null;
              }
              const [sA, sB, vA, vB, vALive, vBLive, domALive, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(aliceTab2Obj.page, alice.user.id),
                captureVaultSnapshot(bobTab2Obj.page, bob.user.id),
                aliceTab2Obj.page.evaluate(() => document.body?.textContent || ''),
                bobTab2Obj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              const findByAlias = (list, tid) => (list || []).filter((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              for (const [tid, exp] of expectedOutcome.entries()) {
                const mA = findByAlias(sA.body?.transactions, tid);
                const mB = findByAlias(sB.body?.transactions, tid);
                const mvA = findByAlias(vA.txDetails, tid);
                const mvB = findByAlias(vB.txDetails, tid);
                const mvAL = findByAlias(vALive.txDetails, tid);
                const mvBL = findByAlias(vBLive.txDetails, tid);
                if (exp.status === 'ABSENT') {
                  assert(mA.length === 0 && mB.length === 0 && mvA.length === 0 && mvB.length === 0 && mvAL.length === 0 && mvBL.length === 0, `U23 [round ${round}]: absent tx ${tid} resurrected (A=${mA.length}, B=${mB.length}, VA=${mvA.length}, VB=${mvB.length}, VAL=${mvAL.length}, VBL=${mvBL.length})`);
                } else {
                  assert(mA.length === 1 && mB.length === 1 && mvA.length === 1 && mvB.length === 1 && mvAL.length === 1 && mvBL.length === 1, `U23 [round ${round}]: tx ${tid} duplicate/missing across Server & Vaults`);
                  for (const [lbl, rec] of [['SrvA', mA[0]], ['SrvB', mB[0]], ['VA', mvA[0]], ['VB', mvB[0]], ['VALive', mvAL[0]], ['VBLive', mvBL[0]]]) {
                    assert(rec.status === exp.status, `U23 [round ${round}] ${lbl}: status drift on ${tid} got ${rec.status} vs ${exp.status}`);
                    assert(Math.abs(Number(rec.originalAmount) - exp.origAmt) <= 0.01, `U23 [round ${round}] ${lbl}: origAmt drift on ${tid}`);
                    if (exp.status === 'CONFIRMED' && exp.remAmt !== null) {
                      assert(Math.abs(effRem(rec) - exp.remAmt) <= 0.01, `U23 [round ${round}] ${lbl}: remAmt drift on ${tid} got ${effRem(rec)} vs ${exp.remAmt}`);
                    }
                  }
                }
              }
              for (const absN of absentNotes) {
                assert(!domALive.includes(absN) && !domBLive.includes(absN), `U23 [round ${round}]: live no-reload DOM leaked absent note ${absN}`);
              }
              assert(Math.abs(Number(sA.body?.walletCash) - expCashA) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - expCashB) <= 0.02, `U23 [round ${round}]: Server walletCash parity broken A=${sA.body?.walletCash} B=${sB.body?.walletCash}`);
              assert(Math.abs(vA.cash - expCashA) <= 0.1 && Math.abs(vALive.cash - expCashA) <= 0.1 && Math.abs(vB.cash - expCashB) <= 0.1 && Math.abs(vBLive.cash - expCashB) <= 0.1, `U23 [round ${round}]: Vault walletCash parity broken across 4 browsers`);
            }, 'U23: Two-party pending conflict races (Confirm vs Cancel/Reject/Edit) identical across both parties for 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u23RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u23RestoreInj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await Promise.all([
                    apiReq('/api/sync/backup', 'POST', {
                      userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                      walletCash: 4880,
                      transactions: (initA.body?.transactions || []).map((t) => ({ ...t, status: 'PENDING_APPROVAL', updatedAt: staleIso })),
                      clientUpdatedAt: staleIso,
                    }, { token: alice.token, bypassCooldown: true }),
                    apiReq('/api/sync/backup', 'POST', {
                      userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, mode: 'ONLINE',
                      walletCash: 5120,
                      transactions: (initB.body?.transactions || []).map((t) => ({ ...t, status: 'PENDING_APPROVAL', updatedAt: staleIso })),
                      clientUpdatedAt: staleIso,
                    }, { token: bob.token, bypassCooldown: true }),
                  ]);
                }
                if (round === 5) {
                  u23RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u23RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: confirmedIds,
              absentTxIds: absentIds,
              requiredNotes: confirmedNotes,
              absentNotes,
              expectedWalletCash: expCashA,
              expectedOwedToMe: expOwedA,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
              ],
              staleBackupAttempt: { walletCash: 4999, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: confirmedIds,
                  absentTxIds: absentIds,
                  requiredNotes: confirmedNotes,
                  absentNotes,
                  staleBackupAttempt: true,
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceTab2Obj.page,
                  auth: alice,
                  requiredTxIds: confirmedIds,
                  absentTxIds: absentIds,
                  requiredNotes: confirmedNotes,
                  absentNotes,
                  expectedWalletCash: expCashA,
                  expectedOwedToMe: expOwedA,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
                  ],
                },
                {
                  page: bobTab2Obj.page,
                  auth: bob,
                  requiredTxIds: confirmedIds,
                  absentTxIds: absentIds,
                  requiredNotes: confirmedNotes,
                  absentNotes,
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await aliceTab2Obj.context.close();
            await bobTab2Obj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 24: Concurrent Double Modification, Accept-1st vs 2nd, Mutual Mod Race, Mod vs Waiver & Sequential UI Queue -> 15s
      // =======================================================================
      {
        id: 'U24',
        name: 'U24: Double modification races, Accept-1st vs 2nd, Mod vs Waiver/Extension, 503 surgical rollback & Sequential UI Queue -> 15s',
        run: async () => {
          const uid = nextUid('u24');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U24', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U24', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const aliceLiveObj = await openAuthenticatedPage(browser, alice, `${uid}-a-live`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            const effRem = (t) => Number(t?.remainingAmount ?? t?.originalAmount);
            const dueIso = new Date(Date.now() + 7 * 86400000).toISOString();
            const extRaceDueIso = new Date(Date.now() + 14 * 86400000).toISOString();
            const idDblMod = `tx-${crypto.randomUUID()}`;
            const idMutMod = `tx-${crypto.randomUUID()}`;
            const idModWaive = `tx-${crypto.randomUUID()}`;
            const idModExt = `tx-${crypto.randomUUID()}`;
            const idUiQueue = `tx-${crypto.randomUUID()}`;

            const noteDblMod = `${uid}_DblMod`;
            const noteMutMod = `${uid}_MutMod`;
            const noteModWaive = `${uid}_ModVsWaiveRace`;
            const noteModExt = `${uid}_ModVsExtRace`;
            const noteUiQueue = `${uid}_UiQueueTx`;

            for (const [tid, n, amt, due] of [
              [idDblMod, noteDblMod, 100, null],
              [idMutMod, noteMutMod, 100, null],
              [idModWaive, noteModWaive, 100, null],
              [idModExt, noteModExt, 100, dueIso],
              [idUiQueue, noteUiQueue, 80, dueIso],
            ]) {
              await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id,
                senderUsername: alice.user.username,
                senderName: alice.user.name,
                targetUsername: bob.user.username,
                transaction: {
                  id: tid,
                  contactName: `@${bob.user.username}`,
                  signedAmount: -amt,
                  originalAmount: amt,
                  remainingAmount: amt,
                  originalCurrency: 'USD',
                  category: 'Loan & Repayment',
                  flowType: 'YOU_PAID_THEM',
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                  date: new Date().toISOString(),
                  ...(due ? { dueDate: due } : {}),
                  note: n,
                },
              }, { token: alice.token, bypassCooldown: true });
              const cRes = await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: tid,
              }, { token: bob.token });
              assert(cRes.status === 200, `U24: confirm ${n} failed (${cRes.status})`);
            }

            aliceObj.controller.allowExpectedNetworkErrors = true;
            bobObj.controller.allowExpectedNetworkErrors = true;

            // 1. Concurrent Double Modification proposals on idDblMod (120 from Alice vs 130 from Bob) -> only 1 wins!
            const dblProp = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idDblMod,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: alice.user.username,
                counterpartyUsername: bob.user.username,
                newAmount: 120,
                currency: 'USD',
              }, { token: alice.token }),
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idDblMod,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: bob.user.username,
                counterpartyUsername: alice.user.username,
                newAmount: 130,
                currency: 'USD',
              }, { token: bob.token }),
            ]);
            const dblSorted = dblProp.map((r) => r.status).sort((a, b) => a - b);
            assert(dblSorted[0] === 200 && [400, 409].includes(dblSorted[1]), `U24 DoubleMod PROPOSE race expected [200,400/409], got ${JSON.stringify(dblSorted)}`);
            const dblLoser = dblProp.find((r) => r.status !== 200);
            assert(typeof dblLoser?.body?.error === 'string' && dblLoser.body.error.trim().length > 0, `U24 DoubleMod loser must carry clear error (got ${JSON.stringify(dblLoser?.body)})`);

            // Identify winner and race ACCEPT (by counterparty) vs a 2nd PROPOSE (140 by initiator)!
            const midDblA = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idDblMod);
            assert(Boolean(midDblA?.pendingAmountModification), 'U24: expected winning pendingAmountModification on DblMod');
            const winInitiator = midDblA.pendingAmountModification.requestedBy;
            const winAccepterAuth = winInitiator === alice.user.username ? bob : alice;
            const winInitiatorAuth = winInitiator === alice.user.username ? alice : bob;

            const accVsSecond = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idDblMod,
                actionType: 'ACCEPT',
                actorUsername: winAccepterAuth.user.username,
                counterpartyUsername: winInitiatorAuth.user.username,
                modId: midDblA.pendingAmountModification.modId,
              }, { token: winAccepterAuth.token }),
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idDblMod,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: winInitiatorAuth.user.username,
                counterpartyUsername: winAccepterAuth.user.username,
                newAmount: 140,
                currency: 'USD',
              }, { token: winInitiatorAuth.token }),
            ]);
            const accSorted = accVsSecond.map((r) => r.status).sort((a, b) => a - b);
            assert(accSorted[0] === 200 && [400, 409].includes(accSorted[1]), `U24 Accept-1st vs 2nd PROPOSE expected [200,400/409], got ${JSON.stringify(accSorted)}`);
            const accLoser = accVsSecond.find((r) => r.status !== 200);
            assert(typeof accLoser?.body?.error === 'string' && accLoser.body.error.trim().length > 0, `U24 Accept-1st vs 2nd loser must carry clear error (got ${JSON.stringify(accLoser?.body)})`);
            // Ensure no unresolved pending mod remains on DblMod
            const postDblA = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idDblMod);
            if (postDblA?.pendingAmountModification) {
              const pBy = postDblA.pendingAmountModification.requestedBy;
              const recAuth = pBy === alice.user.username ? bob : alice;
              await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idDblMod,
                actionType: 'REJECT',
                actorUsername: recAuth.user.username,
                counterpartyUsername: pBy,
                modId: postDblA.pendingAmountModification.modId,
              }, { token: recAuth.token });
            }

            // 2. Mutual Modification Race (125 vs 85) -> 1 wins, then counterparty ACCEPTs it!
            const mutRace = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idMutMod,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: alice.user.username,
                counterpartyUsername: bob.user.username,
                newAmount: 125,
                currency: 'USD',
              }, { token: alice.token }),
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idMutMod,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: bob.user.username,
                counterpartyUsername: alice.user.username,
                newAmount: 85,
                currency: 'USD',
              }, { token: bob.token }),
            ]);
            const mutSorted = mutRace.map((r) => r.status).sort((a, b) => a - b);
            assert(mutSorted[0] === 200 && [400, 409].includes(mutSorted[1]), `U24 MutualMod race expected [200,400/409], got ${JSON.stringify(mutSorted)}`);
            const mutLoser = mutRace.find((r) => r.status !== 200);
            assert(typeof mutLoser?.body?.error === 'string' && mutLoser.body.error.trim().length > 0, `U24 MutualMod loser must carry clear error (got ${JSON.stringify(mutLoser?.body)})`);
            const midMut = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idMutMod);
            const mutRecAuth = midMut.pendingAmountModification.requestedBy === alice.user.username ? bob : alice;
            const mutInit = midMut.pendingAmountModification.requestedBy;
            const mutAcc = await apiReq('/api/transactions/modify-debt', 'POST', {
              transactionId: idMutMod,
              actionType: 'ACCEPT',
              actorUsername: mutRecAuth.user.username,
              counterpartyUsername: mutInit,
              modId: midMut.pendingAmountModification.modId,
            }, { token: mutRecAuth.token });
            assert(mutAcc.status === 200, `U24: MutualMod accept failed (${mutAcc.status})`);

            // 3. Mod vs Creditor Partial Waiver race (Bob PROPOSE_OR_APPLY 120 vs Alice partial-repayment isCreditorWaiver=true 30)
            const modVsWaive = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idModWaive,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: bob.user.username,
                counterpartyUsername: alice.user.username,
                newAmount: 120,
                currency: 'USD',
              }, { token: bob.token }),
              apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: idModWaive,
                actorUsername: alice.user.username,
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 30,
                paymentCurrency: 'USD',
                currency: 'USD',
                isCreditorWaiver: true,
              }, { token: alice.token }),
            ]);
            assert(modVsWaive.some((r) => r.status === 200), `U24 ModVsWaive race expected at least one 200, got ${JSON.stringify(modVsWaive.map((r) => r.status))}`);
            for (const loser of modVsWaive.filter((r) => r.status !== 200)) {
              assert(typeof loser?.body?.error === 'string' && loser.body.error.trim().length > 0, `U24 ModVsWaive loser must carry clear error (got ${JSON.stringify(loser?.body)})`);
            }
            const midModWaive = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idModWaive);
            if (midModWaive?.pendingAmountModification) {
              const mwBy = midModWaive.pendingAmountModification.requestedBy;
              const mwRecAuth = mwBy === alice.user.username ? bob : alice;
              const mwAcc = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idModWaive,
                actionType: 'ACCEPT',
                actorUsername: mwRecAuth.user.username,
                counterpartyUsername: mwBy,
                modId: midModWaive.pendingAmountModification.modId,
              }, { token: mwRecAuth.token });
              assert(mwAcc.status === 200, `U24: ModVsWaive pending mod accept failed (${mwAcc.status})`);
            }

            // 3b. Concurrent Modification (Alice PROPOSE 115) vs Extension (Bob REQUEST +7d) race on dated idModExt!
            const modVsExt = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idModExt,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: alice.user.username,
                counterpartyUsername: bob.user.username,
                newAmount: 115,
                currency: 'USD',
              }, { token: alice.token }),
              apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: idModExt,
                actionType: 'REQUEST',
                requestedBy: bob.user.username,
                counterpartyUsername: alice.user.username,
                newDueDate: extRaceDueIso,
                reason: 'race ext',
              }, { token: bob.token }),
            ]);
            assert(modVsExt.some((r) => r.status === 200), `U24 ModVsExt race expected at least one 200, got ${JSON.stringify(modVsExt.map((r) => r.status))}`);
            for (const loser of modVsExt.filter((r) => r.status !== 200)) {
              assert(typeof loser?.body?.error === 'string' && loser.body.error.trim().length > 0, `U24 ModVsExt loser must carry clear error (got ${JSON.stringify(loser?.body)})`);
            }
            // Resolve any winning pending modification / pending extension cleanly so both sides converge without dangling requests
            const midModExt = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idModExt);
            if (midModExt?.pendingAmountModification) {
              const modRes = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idModExt,
                actionType: 'ACCEPT',
                actorUsername: bob.user.username,
                counterpartyUsername: alice.user.username,
                modId: midModExt.pendingAmountModification.modId,
              }, { token: bob.token });
              assert(modRes.status === 200, `U24: ModVsExt mod accept failed (${modRes.status})`);
            }
            const midModExt2 = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idModExt);
            if (midModExt2?.pendingExtension) {
              const extRes = await apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: idModExt,
                actionType: 'ACCEPT',
                actorUsername: alice.user.username,
                counterpartyUsername: bob.user.username,
                extId: midModExt2.pendingExtension.extId,
              }, { token: alice.token });
              assert(extRes.status === 200, `U24: ModVsExt ext accept failed (${extRes.status})`);
            }

            aliceObj.controller.allowExpectedNetworkErrors = false;
            bobObj.controller.allowExpectedNetworkErrors = false;

            // 4. Surgical Rollback Protection on UiQueueTx (2-shot 503 HTML on modify-debt 80->95 rolls back to 80 + polite toast), then Sequential UI Unified Queue: Alice waives 20 AND immediately extends dueDate (+أسبوع) with 1-shot 502 HTML on waive!
            await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(aliceObj.page);
            {
              const uqRollCard = await ensureFeedCardExpanded(aliceObj.page, noteUiQueue);
              await uqRollCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
              const uqRollModal = aliceObj.page.locator('div.fixed.inset-0').last();
              await uqRollModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('95');
              const injUqMod2 = await injectMultiShotHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/modify-debt', { status: 503, maxHits: 2 });
              try {
                await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => uqRollModal.locator('button[type="submit"]').click(), { anyStatus: true });
                await assertPoliteToast(aliceObj.page, 'U24 modify-debt 2-shot 503 surgical rollback', { injector: injUqMod2, expectedHits: 2 });
                assert(injUqMod2.hits === 2, `U24: expected 2 injected 503 HTML hits on UiQueueTx modify rollback, got ${injUqMod2.hits}`);
              } finally {
                await injUqMod2.cleanup();
              }
              await uqRollModal.waitFor({ state: 'visible', timeout: 5000 });
              assert((await uqRollModal.locator('.animate-spin').count()) === 0, 'U24: EditTransactionModal spinner must stop after 503 failure');
              const uqRollCloseBtn = uqRollModal.getByRole('button', { name: 'إغلاق', exact: true }).last();
              assert(await uqRollCloseBtn.isEnabled(), 'U24: EditTransactionModal Close button must re-enable after 503 failure');
              await uqRollCloseBtn.click();
              await uqRollModal.waitFor({ state: 'hidden', timeout: 6000 });
              await aliceObj.page.waitForTimeout(250);
              const [srvRoll, vRoll] = await Promise.all([
                restoreLedger(alice),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
              ]);
              const srUq = (srvRoll.body?.transactions || []).find((t) => t.id === idUiQueue);
              const vrUq = vRoll.txDetails.find((t) => t.id === idUiQueue);
              assert(Math.abs(Number(srUq?.originalAmount) - 80) <= 0.01 && Math.abs(effRem(srUq) - 80) <= 0.01 && !srUq?.pendingAmountModification, `U24: Server rolled UiQueueTx back to 80 after 2-shot 503`);
              assert(Math.abs(Number(vrUq?.originalAmount) - 80) <= 0.01 && Math.abs(Number(vrUq?.remainingAmount) - 80) <= 0.01 && !vrUq?.pendingAmountModification, `U24: Vault rolled UiQueueTx back to 80 after 2-shot 503`);
            }

            const uqCard = await ensureFeedCardExpanded(aliceObj.page, noteUiQueue);
            await uqCard.getByRole('button', { name: 'تنازل', exact: true }).click();
            const uqWaiveModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await uqWaiveModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('20');
            const injUq = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/transactions/partial-repayment', { status: 502 });
            try {
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/partial-repayment', () => uqWaiveModal.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());
              assert(injUq.hits === 1, `U24: expected 1 injected 502 HTML hit on UiQueueTx waive, got ${injUq.hits}`);
            } finally {
              await injUq.cleanup();
            }
            await uqWaiveModal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            const uqCardExt = await ensureFeedCardExpanded(aliceObj.page, noteUiQueue);
            await uqCardExt.getByRole('button', { name: 'تمديد المهلة', exact: true }).click();
            const uqExtModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await uqExtModal.getByRole('button', { name: '+أسبوع', exact: true }).click();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/extend-debt', () => uqExtModal.locator('button[type="submit"]').click());
            await uqExtModal.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

            // Reload Bob & both liveNoReload pages once before capturing pre-Round-1 baseline
            for (const pg of [bobObj.page, aliceLiveObj.page, bobLiveObj.page]) {
              await reloadAndWaitRestore(pg);
            }
            await bobObj.page.waitForTimeout(400);

            // Snapshot exact converged values for every tx across both Alice & Bob before 15s loop!
            const [preA, preB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
            const expectedById = new Map();
            let expOwedA = 0;
            const trackedIds = [idDblMod, idMutMod, idModWaive, idModExt, idUiQueue];
            for (const tid of trackedIds) {
              const tA = (preA.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              const tB = (preB.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              assert(Boolean(tA) && Boolean(tB), `U24 pre-15s missing tx ${tid}`);
              assert(Math.abs(Number(tA.originalAmount) - Number(tB.originalAmount)) <= 0.01, `U24 pre-15s origAmt mismatch on ${tid} A=${tA.originalAmount} B=${tB.originalAmount}`);
              assert(Math.abs(effRem(tA) - effRem(tB)) <= 0.01, `U24 pre-15s remAmt mismatch on ${tid} A=${effRem(tA)} B=${effRem(tB)}`);
              assert(Boolean(tA.pendingAmountModification) === Boolean(tB.pendingAmountModification), `U24 pre-15s pendingMod mismatch on ${tid}`);
              assert((tA.amountModificationHistory || []).length === (tB.amountModificationHistory || []).length, `U24 pre-15s modHistory mismatch on ${tid}`);
              assert((tA.dueDate || null) === (tB.dueDate || null), `U24 pre-15s dueDate mismatch on ${tid} A=${tA.dueDate} B=${tB.dueDate}`);
              assert((tA.extensionHistory || []).length === (tB.extensionHistory || []).length, `U24 pre-15s extHistory mismatch on ${tid}`);
              expectedById.set(tid, {
                origAmt: Number(tA.originalAmount),
                remAmt: effRem(tA),
                dueDate: tA.dueDate || null,
                hasPendingMod: Boolean(tA.pendingAmountModification),
                histLen: (tA.amountModificationHistory || []).length,
                extHistLen: (tA.extensionHistory || []).length,
                modSig: JSON.stringify((tA.amountModificationHistory || []).map((m) => [m.modId || '', Number(m.previousAmount || 0), Number(m.newAmount || 0), m.status || ''])),
              });
              expOwedA = round2(expOwedA + effRem(tA));
            }
            const uqSpec = expectedById.get(idUiQueue);
            assert(Math.abs(uqSpec.origAmt - 80) <= 0.01 && Math.abs(uqSpec.remAmt - 60) <= 0.01 && uqSpec.dueDate && uqSpec.dueDate !== dueIso, `U24: UiQueueTx expected orig=80 rem=60 & extended dueDate (got orig=${uqSpec.origAmt} rem=${uqSpec.remAmt} due=${uqSpec.dueDate})`);

            const expCashA = round2(Number(preA.body?.walletCash));
            const expCashB = round2(Number(preB.body?.walletCash));
            assert(Math.abs(expCashA + expCashB - 10000) <= 0.05, `U24: total money conservation failed A=${expCashA} B=${expCashB}`);

            let u24RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u24RestoreInj) {
                assert(u24RestoreInj.hits === 1, `U24 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u24RestoreInj.hits}`);
                u24RestoreInj = null;
              }
              const [sA, sB, vA, vB, vALive, vBLive, domA, domB, domALive, domBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(aliceLiveObj.page, alice.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
                aliceObj.page.evaluate(() => document.body?.textContent || ''),
                bobObj.page.evaluate(() => document.body?.textContent || ''),
                aliceLiveObj.page.evaluate(() => document.body?.textContent || ''),
                bobLiveObj.page.evaluate(() => document.body?.textContent || ''),
              ]);
              for (const [dLbl, dTxt] of [['AliceDOM', domA], ['BobDOM', domB], ['AliceLiveDOM', domALive], ['BobLiveDOM', domBLive]]) {
                assert(!/طلب منك زيادة|طلب منك تخفيض|سحب وإلغاء طلب التعديل/.test(dTxt), `U24 [round ${round}] ${dLbl}: lingering pending modification banner in DOM`);
              }
              const modSigOf = (tx) => JSON.stringify((tx?.amountModificationHistory || []).map((m) => [m.modId || '', Number(m.previousAmount || 0), Number(m.newAmount || 0), m.status || '']));
              const findAlias = (list, tid) => (list || []).filter((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT');
              for (const [tid, exp] of expectedById.entries()) {
                const sources = [
                  ['SrvA', findAlias(sA.body?.transactions, tid)],
                  ['SrvB', findAlias(sB.body?.transactions, tid)],
                  ['VaultA', findAlias(vA.txDetails, tid)],
                  ['VaultB', findAlias(vB.txDetails, tid)],
                  ['VaultALive', findAlias(vALive.txDetails, tid)],
                  ['VaultBLive', findAlias(vBLive.txDetails, tid)],
                ];
                for (const [lbl, arr] of sources) {
                  assert(arr.length === 1, `U24 [round ${round}] ${lbl}: tx ${tid} duplicate/missing count=${arr.length}`);
                  const rec = arr[0];
                  assert(Math.abs(Number(rec.originalAmount) - exp.origAmt) <= 0.01, `U24 [round ${round}] ${lbl}: ${tid} origAmt drift ${rec.originalAmount} vs ${exp.origAmt}`);
                  assert(Math.abs(effRem(rec) - exp.remAmt) <= 0.01, `U24 [round ${round}] ${lbl}: ${tid} remAmt drift ${effRem(rec)} vs ${exp.remAmt}`);
                  assert((rec.dueDate || null) === exp.dueDate, `U24 [round ${round}] ${lbl}: ${tid} dueDate drift ${rec.dueDate} vs ${exp.dueDate}`);
                  assert(Boolean(rec.pendingAmountModification) === exp.hasPendingMod, `U24 [round ${round}] ${lbl}: ${tid} pendingMod drift`);
                  assert((rec.amountModificationHistory || []).length === exp.histLen && modSigOf(rec) === exp.modSig, `U24 [round ${round}] ${lbl}: ${tid} modHistory drift`);
                  assert((rec.extensionHistory || []).length === exp.extHistLen, `U24 [round ${round}] ${lbl}: ${tid} extHistory drift`);
                }
              }
              assert(Math.abs(Number(sA.body?.walletCash) - expCashA) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - expCashB) <= 0.02, `U24 [round ${round}]: Server walletCash parity broken A=${sA.body?.walletCash} B=${sB.body?.walletCash}`);
              assert(Math.abs(vA.cash - expCashA) <= 0.1 && Math.abs(vALive.cash - expCashA) <= 0.1 && Math.abs(vB.cash - expCashB) <= 0.1 && Math.abs(vBLive.cash - expCashB) <= 0.1, `U24 [round ${round}]: Vault walletCash parity broken across 4 browsers`);
            }, 'U24: Double mod races, Accept-1st vs 2nd, Mod vs Waiver/Extension, 503 surgical rollback & sequential UI queue zero split-brain across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u24RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u24RestoreInj;
                }
                if (round === 3) {
                  const staleIso = '2020-01-01T00:00:00.000Z';
                  await Promise.all([
                    apiReq('/api/sync/backup', 'POST', {
                      userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE',
                      walletCash: 4995,
                      transactions: (preA.body?.transactions || []).map((t) =>
                        t.id === idUiQueue ? { ...t, originalAmount: 80, remainingAmount: 80, dueDate: dueIso, updatedAt: staleIso } : { ...t, updatedAt: staleIso }
                      ),
                      clientUpdatedAt: staleIso,
                    }, { token: alice.token, bypassCooldown: true }),
                    apiReq('/api/sync/backup', 'POST', {
                      userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, mode: 'ONLINE',
                      walletCash: 5005,
                      transactions: (preB.body?.transactions || []).map((t) =>
                        (t.id === idUiQueue || t.originalTxId === idUiQueue) ? { ...t, originalAmount: 80, remainingAmount: 80, dueDate: dueIso, updatedAt: staleIso } : { ...t, updatedAt: staleIso }
                      ),
                      clientUpdatedAt: staleIso,
                    }, { token: bob.token, bypassCooldown: true }),
                  ]);
                }
                if (round === 5) {
                  u24RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u24RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: trackedIds,
              requiredNotes: [noteDblMod, noteMutMod, noteModWaive, noteModExt, noteUiQueue],
              expectedWalletCash: expCashA,
              expectedOwedToMe: expOwedA,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
              ],
              staleBackupAttempt: { walletCash: 4995, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: trackedIds,
                  requiredNotes: [noteDblMod, noteMutMod, noteModWaive, noteModExt, noteUiQueue],
                  staleBackupAttempt: true,
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceLiveObj.page,
                  auth: alice,
                  requiredTxIds: trackedIds,
                  requiredNotes: [noteDblMod, noteMutMod, noteModWaive, noteModExt, noteUiQueue],
                  expectedWalletCash: expCashA,
                  expectedOwedToMe: expOwedA,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
                  ],
                },
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: trackedIds,
                  requiredNotes: [noteDblMod, noteMutMod, noteModWaive, noteModExt, noteUiQueue],
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await aliceLiveObj.context.close();
            await bobLiveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 25: Concurrency Races Batch 1 (Repayment vs Waiver, Multi-Settle vs Edit/Waiver/Extend, Settle Claim Accept vs Cancel) -> 15s
      // =======================================================================
      {
        id: 'U25',
        name: 'U25: Repayment vs Waiver, Multi-Settle vs Edit/Waiver/Extend, Settle Claim Accept vs Cancel + 15s parity',
        run: async () => {
          const uid = nextUid('u25');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U25', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U25', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-a`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          const aliceLiveObj = await openAuthenticatedPage(browser, alice, `${uid}-a-live`);
          const bobLiveObj = await openAuthenticatedPage(browser, bob, `${uid}-b-live`);
          try {
            const effRem = (t) => Number(t?.remainingAmount ?? t?.originalAmount ?? 0);
            const dueIso = new Date(Date.now() + 7 * 86400000).toISOString();
            const extRaceDueIso = new Date(Date.now() + 14 * 86400000).toISOString();

            const createConfirmedDebt = async (tid, note, amt, due = null) => {
              const cr = await apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id,
                senderUsername: alice.user.username,
                senderName: alice.user.name,
                targetUsername: bob.user.username,
                transaction: {
                  id: tid,
                  contactName: `@${bob.user.username}`,
                  signedAmount: -amt,
                  originalAmount: amt,
                  remainingAmount: amt,
                  originalCurrency: 'USD',
                  category: 'Loan & Repayment',
                  flowType: 'YOU_PAID_THEM',
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                  date: new Date().toISOString(),
                  ...(due ? { dueDate: due } : {}),
                  note,
                },
              }, { token: alice.token, bypassCooldown: true });
              assert(cr.status === 200 || cr.status === 201, `U25: create ${note} failed (${cr.status})`);
              const cf = await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: alice.user.username,
                actionType: 'CONFIRM',
                transactionId: tid,
              }, { token: bob.token });
              assert(cf.status === 200, `U25: confirm ${note} failed (${cf.status})`);
            };

            const idRepVsWaive = `tx-${crypto.randomUUID()}`;
            const idMultiA = `tx-${crypto.randomUUID()}`;
            const idMultiB = `tx-${crypto.randomUUID()}`;
            const idMultiC = `tx-${crypto.randomUUID()}`;
            const idMultiD = `tx-${crypto.randomUUID()}`;
            const idMultiE = `tx-${crypto.randomUUID()}`;
            const idSettleClaimDebt = `tx-${crypto.randomUUID()}`;

            const noteRepVsWaive = `${uid}_RepVsWaive`;
            const noteMultiA = `${uid}_MultiA`;
            const noteMultiB = `${uid}_MultiB`;
            const noteMultiC = `${uid}_MultiC`;
            const noteMultiD = `${uid}_MultiD`;
            const noteMultiE = `${uid}_MultiE`;
            const noteSettleClaimDebt = `${uid}_SettleClaimDebt`;

            await createConfirmedDebt(idRepVsWaive, noteRepVsWaive, 100);
            await createConfirmedDebt(idMultiA, noteMultiA, 60, dueIso);
            await createConfirmedDebt(idMultiB, noteMultiB, 40, dueIso);
            await createConfirmedDebt(idMultiC, noteMultiC, 50, dueIso);
            await createConfirmedDebt(idMultiD, noteMultiD, 50, dueIso);
            await createConfirmedDebt(idMultiE, noteMultiE, 50, dueIso);
            await createConfirmedDebt(idSettleClaimDebt, noteSettleClaimDebt, 80);

            aliceObj.controller.allowExpectedNetworkErrors = true;
            bobObj.controller.allowExpectedNetworkErrors = true;

            // Race 1: Repayment vs Creditor Waiver on idRepVsWaive (100 USD)
            const repVsWaiveRes = await Promise.all([
              apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: idRepVsWaive,
                actorUsername: alice.user.username,
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 100,
                paymentCurrency: 'USD',
                currency: 'USD',
                isCreditorWaiver: false,
                clientRepaymentId: `rep_race_${uid}_1`,
              }, { token: alice.token }),
              apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: idRepVsWaive,
                actorUsername: alice.user.username,
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 100,
                paymentCurrency: 'USD',
                currency: 'USD',
                isCreditorWaiver: true,
                clientRepaymentId: `rep_race_${uid}_2`,
              }, { token: alice.token }),
            ]);
            const r1Sorted = repVsWaiveRes.map((r) => r.status).sort((a, b) => a - b);
            assert(r1Sorted[0] === 200 && [400, 409].includes(r1Sorted[1]), `U25 Race 1 (Repayment vs Waiver) expected [200,400/409], got ${JSON.stringify(r1Sorted)}`);
            const r1Loser = repVsWaiveRes.find((r) => r.status !== 200);
            assert(typeof r1Loser?.body?.error === 'string' && r1Loser.body.error.trim().length > 0, `U25 Race 1 loser must carry clear error`);

            // Race 2a: Individual Debt Edit (modify-debt) vs FIFO Multi-Debt Settle (settle-multi-debt) on [idMultiA, idMultiB]
            const modVsMultiRes = await Promise.all([
              apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idMultiA,
                actionType: 'PROPOSE_OR_APPLY',
                actorUsername: bob.user.username,
                counterpartyUsername: alice.user.username,
                newAmount: 80,
                currency: 'USD',
              }, { token: bob.token }),
              apiReq('/api/transactions/settle-multi-debt', 'POST', {
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 100,
                paymentCurrency: 'USD',
                debtTransactionIds: [idMultiA, idMultiB],
              }, { token: alice.token }),
            ]);
            assert(modVsMultiRes.some((r) => r.status === 200), `U25 Race 2a (Edit vs Multi-Settle) expected at least one 200, got ${JSON.stringify(modVsMultiRes.map((r) => r.status))}`);
            for (const loser of modVsMultiRes.filter((r) => r.status !== 200)) {
              assert([400, 409].includes(loser.status) && typeof loser?.body?.error === 'string' && loser.body.error.trim().length > 0, `U25 Race 2a loser must be 400/409 with error (got ${loser.status})`);
            }
            const midMultiA = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idMultiA);
            if (midMultiA?.pendingAmountModification) {
              const accMod = await apiReq('/api/transactions/modify-debt', 'POST', {
                transactionId: idMultiA,
                actionType: 'ACCEPT',
                actorUsername: alice.user.username,
                counterpartyUsername: bob.user.username,
                modId: midMultiA.pendingAmountModification.modId,
              }, { token: alice.token });
              assert(accMod.status === 200, `U25 Race 2a pending mod resolve failed (${accMod.status})`);
            }

            // Race 2b: Individual Debt Waiver vs FIFO Multi-Debt Settle on [idMultiC, idMultiD]
            const waiveVsMultiRes = await Promise.all([
              apiReq('/api/transactions/partial-repayment', 'POST', {
                debtTransactionId: idMultiC,
                actorUsername: alice.user.username,
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 20,
                paymentCurrency: 'USD',
                currency: 'USD',
                isCreditorWaiver: true,
                clientRepaymentId: `rep_multi_waive_${uid}`,
              }, { token: alice.token }),
              apiReq('/api/transactions/settle-multi-debt', 'POST', {
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 100,
                paymentCurrency: 'USD',
                debtTransactionIds: [idMultiC, idMultiD],
              }, { token: alice.token }),
            ]);
            assert(waiveVsMultiRes.some((r) => r.status === 200), `U25 Race 2b (Waiver vs Multi-Settle) expected at least one 200, got ${JSON.stringify(waiveVsMultiRes.map((r) => r.status))}`);
            for (const loser of waiveVsMultiRes.filter((r) => r.status !== 200)) {
              assert([400, 409].includes(loser.status) && typeof loser?.body?.error === 'string' && loser.body.error.trim().length > 0, `U25 Race 2b loser must be 400/409 with error (got ${loser.status})`);
            }

            // Race 2c: Individual Debt Extension vs FIFO Multi-Debt Settle on [idMultiE]
            const extVsMultiRes = await Promise.all([
              apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: idMultiE,
                actionType: 'REQUEST',
                requestedBy: bob.user.username,
                counterpartyUsername: alice.user.username,
                newDueDate: extRaceDueIso,
                reason: 'race multi ext',
              }, { token: bob.token }),
              apiReq('/api/transactions/settle-multi-debt', 'POST', {
                payerUsername: bob.user.username,
                recipientUsername: alice.user.username,
                paymentAmount: 50,
                paymentCurrency: 'USD',
                debtTransactionIds: [idMultiE],
              }, { token: alice.token }),
            ]);
            assert(extVsMultiRes.some((r) => r.status === 200), `U25 Race 2c (Extend vs Multi-Settle) expected at least one 200, got ${JSON.stringify(extVsMultiRes.map((r) => r.status))}`);
            for (const loser of extVsMultiRes.filter((r) => r.status !== 200)) {
              assert([400, 409].includes(loser.status) && typeof loser?.body?.error === 'string' && loser.body.error.trim().length > 0, `U25 Race 2c loser must be 400/409 with error (got ${loser.status})`);
            }
            const midMultiE = (await restoreLedger(alice)).body.transactions.find((t) => t.id === idMultiE);
            if (midMultiE?.pendingExtension) {
              const accExt = await apiReq('/api/transactions/extend-debt', 'POST', {
                transactionId: idMultiE,
                actionType: 'ACCEPT',
                requestedBy: alice.user.username,
                counterpartyUsername: bob.user.username,
                extId: midMultiE.pendingExtension.extId,
              }, { token: alice.token });
              assert(accExt.status === 200, `U25 Race 2c pending ext resolve failed (${accExt.status})`);
            }

            // Race 3: Accepting a Settlement Claim (Alice CONFIRM) vs Cancelling/Withdrawing it (Bob CANCEL) concurrently!
            const idSettleClaim = `tx-settle-${crypto.randomUUID()}`;
            const noteSettleClaim = `${uid}_SettleClaimRace`;
            const claimCreate = await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: bob.user.id,
              senderUsername: bob.user.username,
              senderName: bob.user.name,
              targetUsername: alice.user.username,
              transaction: {
                id: idSettleClaim,
                debtTransactionId: idSettleClaimDebt,
                settledDebtIds: [idSettleClaimDebt],
                contactName: `@${alice.user.username}`,
                signedAmount: -80,
                originalAmount: 80,
                remainingAmount: 80,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                subType: 'SETTLEMENT',
                isSettlementClaim: true,
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                settled: false,
                date: new Date().toISOString(),
                note: noteSettleClaim,
              },
            }, { token: bob.token, bypassCooldown: true });
            assert(claimCreate.status === 200 || claimCreate.status === 201, `U25 Race 3 create settlement claim failed (${claimCreate.status})`);

            const [preClaimNotifsA, preClaimNotifsB] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            const settleRaceRes = await Promise.all([
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username,
                senderUsername: bob.user.username,
                actionType: 'CONFIRM',
                transactionId: idSettleClaim,
              }, { token: alice.token }),
              apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: bob.user.username,
                senderUsername: bob.user.username,
                targetUsername: alice.user.username,
                actionType: 'CANCEL',
                transactionId: idSettleClaim,
              }, { token: bob.token }),
            ]);
            const r3Sorted = settleRaceRes.map((r) => r.status).sort((a, b) => a - b);
            assert(r3Sorted[0] === 200 && r3Sorted[1] === 409, `U25 Race 3 (Settle Claim CONFIRM vs CANCEL) expected [200,409], got ${JSON.stringify(r3Sorted)}`);
            const r3Loser = settleRaceRes.find((r) => r.status !== 200);
            assert(r3Loser?.body?.conflict === true && typeof r3Loser?.body?.error === 'string' && r3Loser.body.error.trim().length > 0, `U25 Race 3 409 loser must carry conflict + clear error`);

            const [postClaimNotifsA, postClaimNotifsB] = await Promise.all([getServerNotifs(alice), getServerNotifs(bob)]);
            const newClaimNotifsA = postClaimNotifsA.filter((n) => n && n.transactionId === idSettleClaim && !preClaimNotifsA.some((p) => p.id === n.id));
            const newClaimNotifsB = postClaimNotifsB.filter((n) => n && n.transactionId === idSettleClaim && !preClaimNotifsB.some((p) => p.id === n.id));
            if (settleRaceRes[0].status === 200) {
              assert(newClaimNotifsB.some((n) => n.type === 'TRANSACTION_CONFIRMED'), `U25 Race 3 CONFIRM winner must notify Bob`);
              assert(!newClaimNotifsA.some((n) => n.meta?.isCancellation), `U25 Race 3 409 CANCEL loser must NOT notify Alice`);
            } else {
              assert(newClaimNotifsA.some((n) => n.meta?.isCancellation === true), `U25 Race 3 CANCEL winner must notify Alice`);
              assert(!newClaimNotifsB.some((n) => n.type === 'TRANSACTION_CONFIRMED'), `U25 Race 3 409 CONFIRM loser must NOT notify Bob`);
            }

            aliceObj.controller.allowExpectedNetworkErrors = false;
            bobObj.controller.allowExpectedNetworkErrors = false;

            for (const pg of [aliceObj.page, bobObj.page, aliceLiveObj.page, bobLiveObj.page]) {
              await reloadAndWaitRestore(pg);
            }

            const [preA, preB] = await Promise.all([restoreLedger(alice), restoreLedger(bob)]);
            const trackedIds = [idRepVsWaive, idMultiA, idMultiB, idMultiC, idMultiD, idMultiE, idSettleClaimDebt];
            const expectedById = new Map();
            let expOwedA = 0;
            for (const tid of trackedIds) {
              const tA = (preA.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT' && t.subType !== 'FULL_SETTLEMENT');
              const tB = (preB.body?.transactions || []).find((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT' && t.subType !== 'FULL_SETTLEMENT');
              assert(Boolean(tA) && Boolean(tB), `U25 pre-15s missing tx ${tid}`);
              assert(Math.abs(Number(tA.originalAmount) - Number(tB.originalAmount)) <= 0.01, `U25 pre-15s origAmt mismatch on ${tid}`);
              assert(Math.abs(effRem(tA) - effRem(tB)) <= 0.01, `U25 pre-15s remAmt mismatch on ${tid}`);
              assert(Boolean(tA.settled) === Boolean(tB.settled), `U25 pre-15s settled mismatch on ${tid}`);
              assert(!tA.pendingAmountModification && !tB.pendingAmountModification, `U25 pre-15s unresolved pendingMod on ${tid}`);
              assert(!tA.pendingExtension && !tB.pendingExtension, `U25 pre-15s unresolved pendingExt on ${tid}`);
              assert(!tA.pendingSettlement && !tB.pendingSettlement, `U25 pre-15s unresolved pendingSettlement on ${tid}`);
              expectedById.set(tid, {
                origAmt: Number(tA.originalAmount),
                remAmt: effRem(tA),
                settled: Boolean(tA.settled),
              });
              if (!tA.settled) expOwedA = round2(expOwedA + effRem(tA));
            }
            const expCashA = round2(Number(preA.body?.walletCash));
            const expCashB = round2(Number(preB.body?.walletCash));
            assert(Math.abs(expCashA + expCashB - 10000) <= 0.05, `U25: money conservation failed A=${expCashA} B=${expCashB}`);

            let u25RestoreInj = null;
            await verifyDeepBatch15s(aliceObj.page, async (round) => {
              if ((round === 2 || round === 5) && u25RestoreInj) {
                assert(u25RestoreInj.hits === 1, `U25 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u25RestoreInj.hits}`);
                u25RestoreInj = null;
              }
              const [sA, sB, vA, vB, vALive, vBLive] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceObj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
                captureVaultSnapshot(aliceLiveObj.page, alice.user.id),
                captureVaultSnapshot(bobLiveObj.page, bob.user.id),
              ]);
              const findAlias = (list, tid) => (list || []).filter((t) => (t.id === tid || t.originalTxId === tid) && t.subType !== 'SETTLEMENT' && t.subType !== 'FULL_SETTLEMENT');
              for (const [tid, exp] of expectedById.entries()) {
                for (const [lbl, arr] of [
                  ['SrvA', findAlias(sA.body?.transactions, tid)],
                  ['SrvB', findAlias(sB.body?.transactions, tid)],
                  ['VaultA', findAlias(vA.txDetails, tid)],
                  ['VaultB', findAlias(vB.txDetails, tid)],
                  ['VaultALive', findAlias(vALive.txDetails, tid)],
                  ['VaultBLive', findAlias(vBLive.txDetails, tid)],
                ]) {
                  assert(arr.length === 1, `U25 [round ${round}] ${lbl}: tx ${tid} count=${arr.length}`);
                  assert(Math.abs(Number(arr[0].originalAmount) - exp.origAmt) <= 0.01 && Math.abs(effRem(arr[0]) - exp.remAmt) <= 0.01 && Boolean(arr[0].settled) === exp.settled, `U25 [round ${round}] ${lbl}: ${tid} state drift`);
                }
              }
              assert(Math.abs(Number(sA.body?.walletCash) - expCashA) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - expCashB) <= 0.02, `U25 [round ${round}]: server walletCash drift`);
              assert(Math.abs(vA.cash - expCashA) <= 0.1 && Math.abs(vB.cash - expCashB) <= 0.1 && Math.abs(vALive.cash - expCashA) <= 0.1 && Math.abs(vBLive.cash - expCashB) <= 0.1, `U25 [round ${round}]: vault walletCash drift`);
            }, 'U25: Concurrency Races Batch 1 (Repayment vs Waiver, Multi-Settle races, Settle Claim Confirm vs Cancel) across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u25RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 503 });
                  return u25RestoreInj;
                }
                if (round === 5) {
                  u25RestoreInj = await injectOnceHtmlTransientError(aliceObj.page, aliceObj.controller, '/api/sync/restore', { status: 502 });
                  return u25RestoreInj;
                }
                return null;
              },
              auth: alice,
              requiredTxIds: trackedIds,
              expectedWalletCash: expCashA,
              expectedOwedToMe: expOwedA,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
              ],
              staleBackupAttempt: { walletCash: 4999, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  requiredTxIds: trackedIds,
                  staleBackupAttempt: true,
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceLiveObj.page,
                  auth: alice,
                  requiredTxIds: trackedIds,
                  expectedWalletCash: expCashA,
                  expectedOwedToMe: expOwedA,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: expOwedA },
                  ],
                },
                {
                  page: bobLiveObj.page,
                  auth: bob,
                  requiredTxIds: trackedIds,
                  expectedWalletCash: expCashB,
                  expectedOwedToMe: 0,
                  expectedYouOwe: expOwedA,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: -expOwedA },
                  ],
                },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
            await aliceLiveObj.context.close();
            await bobLiveObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 26: Concurrency Races Batch 2 (Account Deletion vs Active Tx, Same-User 2-Tab UI Race) + Offline/Timeout/429 Browser UI Tests -> 15s
      // =======================================================================
      {
        id: 'U26',
        name: 'U26: Account Deletion vs Active Tx, Same-User Two-Tab Race, and Offline/Timeout/429 Browser UI Guard -> 15s',
        run: async () => {
          const uid = nextUid('u26');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U26', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U26', `${uid}_d2`);
          const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie U26', `${uid}_d3`);
          await makeFriends(alice, bob);
          await makeFriends(alice, charlie);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);
          await seedWalletCash(charlie, 5000);

          const aliceTab1Obj = await openAuthenticatedPage(browser, alice, `${uid}-a1`, { offlineCapable: true });
          const aliceTab2Obj = await openAuthenticatedPage(browser, alice, `${uid}-a2`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-b`);
          try {
            // Race 4: Account Deletion vs Concurrent Active Transaction (charlie delete-account vs alice create-online to charlie)
            const delOtpRes = await apiReq('/api/auth/delete-account/request-otp', 'POST', {
              userId: charlie.user.id,
              email: charlie.user.email,
              username: charlie.user.username,
              password: TEST_PASSWORD,
            }, { token: charlie.token, bypassCooldown: true });
            assert(delOtpRes.status === 200 && delOtpRes.body?.success, `U26 Race 4 request deletion OTP failed (${delOtpRes.status})`);
            const delOtp = delOtpRes.body?.code || (await getOtpFor(charlie.user.email, charlie.user.id));
            assert(Boolean(delOtp), 'U26 Race 4: got deletion OTP for charlie');

            const raceDelTxId = `tx-${crypto.randomUUID()}`;
            const raceDelNote = `${uid}_DelRaceTx`;
            aliceTab1Obj.controller.allowExpectedNetworkErrors = true;
            const [resDelAcc, resCreateDuringDel] = await Promise.all([
              apiReq('/api/auth/delete-account', 'POST', {
                userId: charlie.user.id,
                email: charlie.user.email,
                username: charlie.user.username,
                password: TEST_PASSWORD,
                otp: delOtp,
                secureDelete: true,
              }, { token: charlie.token }),
              apiReq('/api/transactions/create-online', 'POST', {
                senderUserId: alice.user.id,
                senderUsername: alice.user.username,
                senderName: alice.user.name,
                targetUsername: charlie.user.username,
                transaction: {
                  id: raceDelTxId,
                  contactName: `@${charlie.user.username}`,
                  signedAmount: -30,
                  originalAmount: 30,
                  remainingAmount: 30,
                  originalCurrency: 'USD',
                  category: 'Loan & Repayment',
                  flowType: 'YOU_PAID_THEM',
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                  date: new Date().toISOString(),
                  note: raceDelNote,
                },
              }, { token: alice.token, bypassCooldown: true }),
            ]);
            aliceTab1Obj.controller.allowExpectedNetworkErrors = false;
            assert(
              !(resDelAcc.status === 200 && (resCreateDuringDel.status === 200 || resCreateDuringDel.status === 201)),
              `U26 Race 4: NEVER both succeed (del=${resDelAcc.status}, create=${resCreateDuringDel.status})`
            );
            assert(resDelAcc.status === 200 || resCreateDuringDel.status === 200 || resCreateDuringDel.status === 201, `U26 Race 4 expected one winner`);

            if (resDelAcc.status === 200) {
              assert([401, 403, 409].includes(resCreateDuringDel.status), `U26 Race 4 create-online during deletion expected 401/403/409, got ${resCreateDuringDel.status}`);
              const charlieAfterDel = await restoreLedger(charlie);
              assert(charlieAfterDel.status === 401 || charlieAfterDel.status === 403, `U26 Race 4 deleted charlie token must be revoked (${charlieAfterDel.status})`);
              const aliceAfterDel = await restoreLedger(alice);
              assert(Math.abs(Number(aliceAfterDel.body?.walletCash) - 5000) <= 0.02, `U26 Race 4 Alice cash stayed 5000 (got ${aliceAfterDel.body?.walletCash})`);
              assert(!(aliceAfterDel.body?.transactions || []).some((t) => t.id === raceDelTxId), `U26 Race 4: no orphan tx created for deleted charlie`);
            } else {
              assert([400, 409].includes(resDelAcc.status), `U26 Race 4 delete-account blocked by active tx expected 400/409, got ${resDelAcc.status}`);
              // Cancel & clean the winning pending tx so Alice remains clean at 5000 before 15s checks
              const cxl = await apiReq('/api/transactions/respond-online', 'POST', {
                responderUsername: alice.user.username,
                senderUsername: alice.user.username,
                targetUsername: charlie.user.username,
                actionType: 'CANCEL',
                transactionId: raceDelTxId,
              }, { token: alice.token });
              assert(cxl.status === 200, `U26 Race 4 cleanup cancel failed (${cxl.status})`);
            }

            // Race 5: Same-User Two-Tab Concurrent UI Race (Tab 1 & Tab 2 open CancelTransactionModal on same tx and submit simultaneously)
            const twoTabNote = `${uid}_TwoTabRace`;
            await createBilateralViaUI(aliceTab1Obj.page, { kind: 'DEBT', flow: 'LEND', dated: false, amount: '40', note: twoTabNote, friendUsername: bob.user.username });
            await Promise.all([reloadAndWaitRestore(aliceTab1Obj.page), reloadAndWaitRestore(aliceTab2Obj.page)]);
            await clickDesktopTab(aliceTab1Obj.page, /سجل المعاملات/);
            await clickDesktopTab(aliceTab2Obj.page, /سجل المعاملات/);

            const openAndPrepCancelModal = async (page) => {
              const banner = page.locator('main div.rounded-2xl', { hasText: twoTabNote }).first();
              await banner.waitFor({ state: 'visible', timeout: 8000 });
              await banner.getByRole('button', { name: 'إلغاء الطلب' }).click();
              const modal = page.locator('div[role="dialog"]').last();
              await modal.waitFor({ state: 'visible', timeout: 8000 });
              await modal.locator('input[type="checkbox"]').first().check();
              return modal.getByRole('button', { name: 'إلغاء المعاملة' }).first();
            };

            const [tab1ConfirmBtn, tab2ConfirmBtn] = await Promise.all([
              openAndPrepCancelModal(aliceTab1Obj.page),
              openAndPrepCancelModal(aliceTab2Obj.page),
            ]);

            aliceTab1Obj.controller.allowExpectedNetworkErrors = true;
            aliceTab2Obj.controller.allowExpectedNetworkErrors = true;
            const [rTab1, rTab2] = await Promise.all([
              triggerAndWaitApi(aliceTab1Obj.page, '/api/transactions/respond-online', () => tab1ConfirmBtn.click(), { anyStatus: true }),
              triggerAndWaitApi(aliceTab2Obj.page, '/api/transactions/respond-online', () => tab2ConfirmBtn.click(), { anyStatus: true }),
            ]);

            const twoTabStatuses = [rTab1.status(), rTab2.status()].sort((a, b) => a - b);
            assert(twoTabStatuses[0] === 200 && twoTabStatuses[1] === 409, `U26 Race 5 (Same-User 2-Tab UI Race) expected [200,409], got ${JSON.stringify(twoTabStatuses)}`);

            // Both tabs converge to identical Vault/DOM state (5000 cash, no lingering pending banner)
            await Promise.all([
              aliceTab1Obj.page.locator('div[role="dialog"]').waitFor({ state: 'hidden', timeout: 6000 }),
              aliceTab2Obj.page.locator('div[role="dialog"]').waitFor({ state: 'hidden', timeout: 6000 }),
            ]);
            await aliceTab1Obj.page.waitForTimeout(100);
            await aliceTab2Obj.page.waitForTimeout(100);
            aliceTab1Obj.controller.allowExpectedNetworkErrors = false;
            aliceTab2Obj.controller.allowExpectedNetworkErrors = false;
            const [vTwo1, vTwo2, srvTwo] = await Promise.all([
              captureVaultSnapshot(aliceTab1Obj.page, alice.user.id),
              captureVaultSnapshot(aliceTab2Obj.page, alice.user.id),
              restoreLedger(alice),
            ]);
            assert(Math.abs(Number(srvTwo.body?.walletCash) - 5000) <= 0.02, `U26 Race 5 server cash=5000 (got ${srvTwo.body?.walletCash})`);
            assert(Math.abs(vTwo1.cash - 5000) <= 0.1 && Math.abs(vTwo2.cash - 5000) <= 0.1, `U26 Race 5 both tabs converged to 5000 (T1=${vTwo1.cash}, T2=${vTwo2.cash})`);
            await reloadAndWaitRestore(bobObj.page);
            await deleteDirectTxUI(aliceTab1Obj.page, twoTabNote, true);
            await deleteDirectTxUI(bobObj.page, twoTabNote, true);

            // Browser UI Guard Tests on CancelTransactionModal (Offline, 429, Timeout) using uiErrNote
            const uiErrNote = `${uid}_UiErrGuard`;
            await createBilateralViaUI(aliceTab1Obj.page, { kind: 'DEBT', flow: 'LEND', dated: false, amount: '30', note: uiErrNote, friendUsername: bob.user.username });
            await clickDesktopTab(aliceTab1Obj.page, /سجل المعاملات/);

            // (A) Complete Offline UI Test (ONLINE mode): immediate stop before network call, polite error inside modal, no spin, no vault mutation
            {
              const errBanner = aliceTab1Obj.page.locator('main div.rounded-2xl', { hasText: uiErrNote }).first();
              await errBanner.waitFor({ state: 'visible', timeout: 8000 });
              await errBanner.getByRole('button', { name: 'إلغاء الطلب' }).click();
              const modal = aliceTab1Obj.page.locator('div[role="dialog"]').last();
              await modal.waitFor({ state: 'visible', timeout: 8000 });
              await modal.locator('input[type="checkbox"]').first().check();

              let offlineNetworkHits = 0;
              const onOffReq = (req) => {
                if (req.url().includes('/api/transactions/')) offlineNetworkHits += 1;
              };
              aliceTab1Obj.page.on('request', onOffReq);
              await aliceTab1Obj.setOfflineMode(true);
              try {
                await modal.getByRole('button', { name: 'إلغاء المعاملة' }).first().click();
                await modal.getByText(/لا يوجد اتصال بالإنترنت|No internet connection/i).first().waitFor({ state: 'visible', timeout: 5000 });
                assert(offlineNetworkHits === 0, `U26 Offline UI: expected 0 network calls to /api/transactions/, got ${offlineNetworkHits}`);
                assert((await modal.locator('.animate-spin').count()) === 0, 'U26 Offline UI: spinner must stay 0');
                const closeBtn = modal.getByRole('button', { name: 'إغلاق', exact: true }).last();
                assert(await closeBtn.isEnabled(), 'U26 Offline UI: Close button must stay enabled');
                const vOff = await captureVaultSnapshot(aliceTab1Obj.page, alice.user.id);
                assert(Math.abs(vOff.cash - 4970) <= 0.1, `U26 Offline UI: Vault cash remained 4970 (got ${vOff.cash})`);
                await closeBtn.click();
                await modal.waitFor({ state: 'hidden', timeout: 5000 });
              } finally {
                aliceTab1Obj.page.off('request', onOffReq);
                await aliceTab1Obj.setOfflineMode(false);
              }
            }

            // (B) HTTP 429 UI Test: stops immediately with zero retries, modal stays open with rate-limit error, no spin, no vault/server change
            {
              const errBanner = aliceTab1Obj.page.locator('main div.rounded-2xl', { hasText: uiErrNote }).first();
              await errBanner.waitFor({ state: 'visible', timeout: 8000 });
              await errBanner.getByRole('button', { name: 'إلغاء الطلب' }).click();
              const modal = aliceTab1Obj.page.locator('div[role="dialog"]').last();
              await modal.waitFor({ state: 'visible', timeout: 8000 });
              await modal.locator('input[type="checkbox"]').first().check();

              let hits429 = 0;
              const handler429 = async (route) => {
                if (route.request().url().includes('/api/transactions/respond-online')) {
                  hits429 += 1;
                  await route.fulfill({
                    status: 429,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: false, rateLimitExceeded: true, error: 'Too many requests' }),
                  });
                  return;
                }
                await route.fallback().catch(() => {});
              };
              aliceTab1Obj.controller.allowExpectedNetworkErrors = true;
              await aliceTab1Obj.page.route('**/api/transactions/respond-online*', handler429);
              try {
                const resp429 = await triggerAndWaitApi(
                  aliceTab1Obj.page,
                  '/api/transactions/respond-online',
                  () => modal.getByRole('button', { name: 'إلغاء المعاملة' }).first().click(),
                  { statuses: [429] }
                );
                assert(resp429.status() === 429, `U26 429 UI: expected status 429`);
                await modal.getByText(/تم تجاوز حد الطلبات|Too many requests/i).first().waitFor({ state: 'visible', timeout: 5000 });
                await aliceTab1Obj.page.waitForTimeout(450);
                assert(hits429 === 1, `U26 429 UI: must NEVER retry on 429 (hits=${hits429})`);
                assert((await modal.locator('.animate-spin').count()) === 0, 'U26 429 UI: spinner must stop on 429');
                const closeBtn = modal.getByRole('button', { name: 'إغلاق', exact: true }).last();
                assert(await closeBtn.isEnabled(), 'U26 429 UI: Close button must re-enable');
                const [srv429, v429] = await Promise.all([restoreLedger(alice), captureVaultSnapshot(aliceTab1Obj.page, alice.user.id)]);
                assert(Math.abs(Number(srv429.body?.walletCash) - 4970) <= 0.02 && Math.abs(v429.cash - 4970) <= 0.1, `U26 429 UI: cash stayed 4970`);
                await closeBtn.click();
                await modal.waitFor({ state: 'hidden', timeout: 5000 });
              } finally {
                await aliceTab1Obj.page.unroute('**/api/transactions/respond-online*', handler429).catch(() => {});
                aliceTab1Obj.controller.allowExpectedNetworkErrors = false;
              }
            }

            // (C) Timeout UI Test (~20s AbortController): spinner spins during wait, stops cleanly on timeout, modal stays open with timeout message, clean retry succeeds
            {
              const errBanner = aliceTab1Obj.page.locator('main div.rounded-2xl', { hasText: uiErrNote }).first();
              await errBanner.waitFor({ state: 'visible', timeout: 8000 });
              await errBanner.getByRole('button', { name: 'إلغاء الطلب' }).click();
              const modal = aliceTab1Obj.page.locator('div[role="dialog"]').last();
              await modal.waitFor({ state: 'visible', timeout: 8000 });
              await modal.locator('input[type="checkbox"]').first().check();

              let releaseTimeoutHold;
              const timeoutHoldPromise = new Promise((res) => { releaseTimeoutHold = res; });
              let heldTimeoutOnce = false;
              const handlerTimeout = async (route) => {
                if (!heldTimeoutOnce && route.request().url().includes('/api/transactions/respond-online')) {
                  heldTimeoutOnce = true;
                  await timeoutHoldPromise;
                  await route.abort('timedout').catch(() => {});
                  return;
                }
                await route.fallback().catch(() => {});
              };
              aliceTab1Obj.controller.allowExpectedNetworkErrors = true;
              await aliceTab1Obj.page.route('**/api/transactions/respond-online*', handlerTimeout);
              try {
                await modal.getByRole('button', { name: 'إلغاء المعاملة' }).first().click();
                const spinBtn = modal.locator('button', { hasText: 'جاري التحقق والإلغاء...' }).first();
                await spinBtn.waitFor({ state: 'visible', timeout: 5000 });
                assert((await spinBtn.locator('.animate-spin').count()) === 1, 'U26 Timeout UI: confirm button must spin while waiting');
                const closeBtn = modal.getByRole('button', { name: 'إغلاق', exact: true }).last();
                assert(await closeBtn.isDisabled(), 'U26 Timeout UI: Close must be disabled during request');

                await modal.getByText(/انتهت مهلة انتظار رد السيرفر|انتهت مهلة الاتصال|timed out/i).first().waitFor({ state: 'visible', timeout: 26000 });
                assert((await modal.locator('.animate-spin').count()) === 0, 'U26 Timeout UI: spinner must stop on timeout');
                assert(await closeBtn.isEnabled(), 'U26 Timeout UI: Close must re-enable on timeout');
                const [srvTo, vTo] = await Promise.all([restoreLedger(alice), captureVaultSnapshot(aliceTab1Obj.page, alice.user.id)]);
                assert(Math.abs(Number(srvTo.body?.walletCash) - 4970) <= 0.02 && Math.abs(vTo.cash - 4970) <= 0.1, `U26 Timeout UI: cash stayed 4970 with zero phantom refund`);
              } finally {
                if (releaseTimeoutHold) releaseTimeoutHold();
                await aliceTab1Obj.page.unroute('**/api/transactions/respond-online*', handlerTimeout).catch(() => {});
                aliceTab1Obj.controller.allowExpectedNetworkErrors = false;
              }

              // Retry cleanly inside the still-open modal -> 200 refunds to 5000, then clean delete on Alice & Bob
              const retryBtn = modal.getByRole('button', { name: 'إلغاء المعاملة' }).first();
              const retryResp = await triggerAndWaitApi(aliceTab1Obj.page, '/api/transactions/respond-online', () => retryBtn.click());
              assert(retryResp.status() === 200, `U26 post-timeout retry expected 200, got ${retryResp.status()}`);
              await modal.waitFor({ state: 'hidden', timeout: 8000 });
            }

            await reloadAndWaitRestore(bobObj.page);
            await deleteDirectTxUI(aliceTab1Obj.page, uiErrNote, true);
            await deleteDirectTxUI(bobObj.page, uiErrNote, true);
            await reloadAndWaitRestore(aliceTab2Obj.page);

            let u26RestoreInj = null;
            await verifyDeepBatch15s(aliceTab1Obj.page, async (round) => {
              if ((round === 2 || round === 5) && u26RestoreInj) {
                assert(u26RestoreInj.hits === 1, `U26 [round ${round}]: expected 1 injected HTML hit on /api/sync/restore, got ${u26RestoreInj.hits}`);
                u26RestoreInj = null;
              }
              const [sA, sB, vA1, vA2, vB] = await Promise.all([
                restoreLedger(alice),
                restoreLedger(bob),
                captureVaultSnapshot(aliceTab1Obj.page, alice.user.id),
                captureVaultSnapshot(aliceTab2Obj.page, alice.user.id),
                captureVaultSnapshot(bobObj.page, bob.user.id),
              ]);
              assert(Math.abs(Number(sA.body?.walletCash) - 5000) <= 0.02 && Math.abs(Number(sB.body?.walletCash) - 5000) <= 0.02, `U26 [round ${round}]: Server walletCash parity failed`);
              assert(Math.abs(vA1.cash - 5000) <= 0.1 && Math.abs(vA2.cash - 5000) <= 0.1 && Math.abs(vB.cash - 5000) <= 0.1, `U26 [round ${round}]: Vault walletCash parity failed`);
            }, 'U26: Account Deletion vs Tx, Same-User 2-Tab Race, and Offline/429/Timeout UI Guard across 15s', {
              onBeforeRound: async (round) => {
                if (round === 2) {
                  u26RestoreInj = await injectOnceHtmlTransientError(aliceTab1Obj.page, aliceTab1Obj.controller, '/api/sync/restore', { status: 503 });
                  return u26RestoreInj;
                }
                if (round === 5) {
                  u26RestoreInj = await injectOnceHtmlTransientError(aliceTab1Obj.page, aliceTab1Obj.controller, '/api/sync/restore', { status: 502 });
                  return u26RestoreInj;
                }
                return null;
              },
              auth: alice,
              absentNotes: [twoTabNote, uiErrNote],
              expectedWalletCash: 5000,
              expectedOwedToMe: 0,
              expectedYouOwe: 0,
              expectedPeerBalances: [
                { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
              ],
              staleBackupAttempt: { walletCash: 4930, transactions: [] },
              counterparties: [
                {
                  auth: bob,
                  page: bobObj.page,
                  absentNotes: [twoTabNote, uiErrNote],
                  staleBackupAttempt: true,
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: alice.user.username, altMatch: alice.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
              liveNoReloadPages: [
                {
                  page: aliceTab2Obj.page,
                  auth: alice,
                  absentNotes: [twoTabNote, uiErrNote],
                  expectedWalletCash: 5000,
                  expectedOwedToMe: 0,
                  expectedYouOwe: 0,
                  expectedPeerBalances: [
                    { match: bob.user.username, altMatch: bob.user.name, tab: 'FRIENDS', expectedNet: 0 },
                  ],
                },
              ],
            });
          } finally {
            await aliceTab1Obj.context.close();
            await aliceTab2Obj.context.close();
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
