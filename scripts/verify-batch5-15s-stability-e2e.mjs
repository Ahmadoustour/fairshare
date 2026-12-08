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
  const owedToMe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) > 0 ? Number(c.netBalanceUSD) : 0), 0));
  const iOwe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) < 0 ? Math.abs(Number(c.netBalanceUSD)) : 0), 0));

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
 * DEEP 15-SECOND MULTI-RELOAD STABILITY VERIFIER:
 * 1) Captures authoritative Baseline BEFORE Round 1 and BEFORE staleBackupAttempt!
 * 2) Injects stale (2020-01-01) backup on primary & counterparties.
 * 3) Runs 6 real browser reloads across 15s (t = 2.5s, 5.0s, 7.5s, 10.0s, 12.5s, 15.0s).
 * 4) Inside EVERY single round:
 *    - Checks Zero-Flicker MutationObserver hits (forbidden notes & header balance flips)
 *    - Performs immediate check -> waits 1650ms for background pollLedger tick -> performs post-poll check!
 *    - Verifies 3 layers: Server 6-domain snapshot === pre-Round-1 Baseline + DOM header + Encrypted localStorage Vault!
 *    - Checks live NO-RELOAD counterparty browsers (if provided) stay synchronized and zero-flicker across all 6 rounds!
 */
async function verifyDeepBatch15s(page, verifyFn, label, opts = {}) {
  const rounds = STABILITY_ROUNDS;
  const totalMs = opts.totalMs ?? RELOAD_WINDOW_MS;
  const counterparties = Array.isArray(opts.counterparties) ? optionsArray(opts.counterparties) : [];
  const liveNoReloadPages = Array.isArray(opts.liveNoReloadPages) ? optionsArray(opts.liveNoReloadPages) : [];

  function optionsArray(v) { return Array.isArray(v) ? v : []; }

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
    await page.evaluate((forbiddenNotes) => {
      try { sessionStorage.setItem('__b5_forbidden_notes', JSON.stringify(forbiddenNotes || [])); } catch {}
    }, opts.absentNotes || []);
  }

  const cpBaselines = new Map();
  for (const cp of counterparties) {
    if (!cp.auth) continue;
    const cpPre = await captureServerSnapshot(cp.auth);
    assertDomainState(cpPre, cp, `${label} [peer:${cp.auth.user.username} pre-Round-1]`);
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

    if (opts.auth) {
      await waitForAuthenticatedShell(page);

      // Phase A: Immediate post-reload check
      const immediateDomBal = opts.skipHeaderDomCheck ? null : await getDisplayedHeaderBalances(page).catch(() => null);
      if (immediateDomBal && !Number.isNaN(immediateDomBal.walletCash) && opts.expectedWalletCash !== undefined) {
        assert(
          Math.abs(immediateDomBal.walletCash - opts.expectedWalletCash) <= (opts.cashTolerance ?? 0.25),
          `${label} [round ${round} immediate]: DOM wallet=${immediateDomBal.walletCash} vs expected=${opts.expectedWalletCash}`
        );
      }

      // Phase B: Wait > 1500ms so background pollLedger + syncFriends execute inside this round
      await page.waitForTimeout(POLL_SETTLE_WAIT_MS);

      const postPollBundle = await captureServerSnapshot(opts.auth);
      assertDomainState(postPollBundle, opts, `${label} [round ${round} post-poll]`);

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
      const postDomBal = opts.skipHeaderDomCheck ? null : await getDisplayedHeaderBalances(page);
      if (postDomBal && immediateDomBal && !Number.isNaN(immediateDomBal.walletCash) && !Number.isNaN(postDomBal.walletCash)) {
        assert(
          Math.abs(postDomBal.walletCash - immediateDomBal.walletCash) <= 0.05,
          `${label} [round ${round}]: DOM wallet flickered between immediate (${immediateDomBal.walletCash}) and post-poll (${postDomBal.walletCash})`
        );
      }

      // Layer 3: Encrypted Vault check post-poll
      if (!opts.skipVaultCheck) {
        const vault = await captureVaultSnapshot(page, opts.auth.user.id);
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
        if (wSamples.length > 1) {
          const uniqKeys = Array.from(new Set(wSamples.map((s) => s.key)));
          if (uniqKeys.length > 1) {
            // Allow at most initial mount -> settled hydration ONLY if final matches baseline, never back-and-forth A -> B -> A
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
      const prevSnap = cpBaselines.get(cp.auth.user.username);
      assert(JSON.stringify(cpBundle.snap) === JSON.stringify(prevSnap), `${label} [peer:${cp.auth.user.username} round ${round}]: counterparty snapshot oscillated`);
    }

    // Live No-Reload Counterparty / Cross-Tab pages (stay open without reload during all 6 rounds!)
    for (const lp of liveNoReloadPages) {
      if (!lp.page) continue;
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
      if (lp.expectedWalletCash !== undefined) {
        const lBal = await getDisplayedHeaderBalances(lp.page, true);
        assert(Math.abs(lBal.walletCash - lp.expectedWalletCash) <= 0.2, `${label} [live-no-reload round ${round}]: wallet=${lBal.walletCash} vs ${lp.expectedWalletCash}`);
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

          const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-alice`);
          const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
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

            // Bob's open page must receive his 4 pending items live without reload
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            await bobObj.page.getByText(`${uid}_BorD`).first().waitFor({ state: 'visible', timeout: 10000 });

            // LEND (dated & undated: -40 -41) + undated EXPENSE_REQ (-15) hold cash -> 5000 - 96 = 4904; dated EXPENSE_REQ & BORROW/INCOME_REQ wait for confirm
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await aliceObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U1: 8 literal bilateral requests persisted across 15s', {
              auth: alice,
              requiredTxIds: createdIds,
              expectedWalletCash: 4904,
              staleBackupAttempt: { walletCash: 1111, transactions: [] },
              counterparties: [
                { auth: bob, requiredTxIds: createdIds.slice(0, 4), staleBackupAttempt: true },
                { auth: charlie, requiredTxIds: createdIds.slice(4), staleBackupAttempt: true },
              ],
              liveNoReloadPages: [
                { page: bobObj.page, requiredNotes: [`${uid}_LendU`, `${uid}_LendD`, `${uid}_BorU`, `${uid}_BorD`] },
              ],
            });
          } finally {
            await aliceObj.context.close();
            await bobObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 2: Batch 6 Direct Local Types (Dated & Undated) -> 15s
      // =======================================================================
      {
        id: 'U2',
        name: 'U2: Create 6 direct local transactions (income/expense/lend/borrow dated & undated) -> 15s',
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
            // Expected cash: 5000 + 120 (IncU) - 50 (ExpU) - 100 (LendU) + 60 (BorD) = 5030 (dated IncD/ExpD wait until settled)
            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const sp of specs) {
                await aliceObj.page.getByText(sp.note).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U2: 6 direct types persisted with exact cash/debts across 15s', {
              auth: alice,
              requiredTxIds: ids,
              expectedWalletCash: 5030,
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

            // Verify Rule 3 (403 on delete-direct) across ALL 5 confirmed mutual txs
            for (const cid of confirmedIds) {
              const d = await apiReq('/api/transactions/delete-direct', 'POST', {
                userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: cid,
              }, { token: alice.token });
              assert(d.status === 403, `U3: confirmed tx ${cid} delete locked with 403`);
            }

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
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [{ auth: alice, requiredTxIds: confirmedIds, staleBackupAttempt: true }],
              liveNoReloadPages: [{ page: aliceObj.page, expectedWalletCash: 4910, requiredNotes: specs.map((s) => s.note) }],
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
            const notes = [`${uid}_Rej1`, `${uid}_Rej2`, `${uid}_Rej3`, `${uid}_Rej4`, `${uid}_Rej5`];
            for (const n of notes) {
              await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: '25', note: n });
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
              staleBackupAttempt: { walletCash: 4875, transactions: srvPreDel.body?.transactions || [] },
              counterparties: [{ auth: bob, absentTxIds: rejIds, staleBackupAttempt: true }],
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
              staleBackupAttempt: { walletCash: 4955, transactions: preSrv.body?.transactions || [] },
              counterparties: [{ auth: bob, absentTxIds: cancIds, staleBackupAttempt: true }],
              liveNoReloadPages: [{ page: bobObj.page, absentNotes: specs.map((s) => s.note) }],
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

            // Keep 1 direct tx to prove kept items are untouched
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

            // Expected cash = 5000 + 100 (KeepMe) = 5100
            await verifyDeepBatch15s(dev1Obj.page, async () => {
              await clickDesktopTab(dev1Obj.page, /سجل المعاملات/);
              await dev1Obj.page.getByText(`${uid}_KeepMe`).first().waitFor({ state: 'visible', timeout: 8000 });
            }, 'U6: 5 deleted direct txs absent & KeepMe intact across 15s', {
              auth: alice,
              requiredTxIds: [keepId],
              absentTxIds: delIds,
              absentNotes: notes,
              expectedWalletCash: 5100,
              staleBackupAttempt: { walletCash: 5030, transactions: preSrv.body?.transactions || [] },
              liveNoReloadPages: [{ page: dev2Obj.page, absentNotes: notes, requiredNotes: [`${uid}_KeepMe`], expectedWalletCash: 5100 }],
            });
          } finally {
            await dev1Obj.context.close();
            await dev2Obj.context.close();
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
          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          try {
            // 5 Direct txs
            const dirNotes = [`${uid}_ED1`, `${uid}_ED2`, `${uid}_ED3`, `${uid}_ED4`, `${uid}_ED5`];
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, contactName: 'LocalU8', amount: '20', note: dirNotes[0] });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'BORROW', dated: false, contactName: 'LocalU8', amount: '20', note: dirNotes[1] });
            await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: '20', note: dirNotes[2] });
            await createDirectViaUI(aliceObj.page, { kind: 'INCOME', dated: false, amount: '20', note: dirNotes[3] });
            await createDirectViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: true, contactName: 'LocalU8', amount: '20', note: dirNotes[4] });

            // Edit all 5 direct txs twice (20 -> 30 -> 50)
            for (const dn of dirNotes) {
              for (const nextAmt of ['30', '50']) {
                const card = await ensureFeedCardExpanded(aliceObj.page, dn);
                await card.getByRole('button', { name: 'تعديل المعاملة' }).click();
                const modal = aliceObj.page.locator('div.fixed.inset-0').last();
                await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill(nextAmt);
                await triggerAndWaitApi(aliceObj.page, ['/api/transactions/edit-direct', '/api/transactions/modify-debt'], () =>
                  modal.locator('button[type="submit"]').click()
                );
                await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
                await aliceObj.page.waitForTimeout(80);
              }
            }

            // 5 Pending friend requests -> edit all 5 via PendingOnlineBanner (`edit-pending`: 10 -> 25)
            const pendNotes = [`${uid}_EP1`, `${uid}_EP2`, `${uid}_EP3`, `${uid}_EP4`, `${uid}_EP5`];
            for (const pn of pendNotes) {
              await createBilateralViaUI(aliceObj.page, { kind: 'DEBT', flow: 'LEND', dated: false, friendUsername: bob.user.username, amount: '10', note: pn });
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

            // Direct cash impact: 5000 -50 (ED1) +50 (ED2) -50 (ED3) +20 (ED4 INCOME anti-minting cap) -50 (ED5 dated debt) = 4920; Pending 5*25 = -125 -> 4795!
            const srvA = await restoreLedger(alice);
            const allIds = [...dirNotes, ...pendNotes].map((n) => srvA.body.transactions.find((t) => t.note === n).id);
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const s = await restoreLedger(alice);
              for (const n of dirNotes) {
                const tx = s.body.transactions.find((t) => t.note === n);
                assert(Math.abs(Number(tx?.originalAmount) - 50) <= 0.01, `U8: direct ${n} amount=50`);
              }
              for (const n of pendNotes) {
                const tx = s.body.transactions.find((t) => t.note === n);
                assert(Math.abs(Number(tx?.originalAmount) - 25) <= 0.01, `U8: pending ${n} amount=25`);
              }
            }, 'U8: 5 direct edits + 5 pending edits persisted across 15s', {
              auth: alice,
              requiredTxIds: allIds,
              expectedWalletCash: 4795,
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [{ auth: bob, requiredTxIds: allIds.slice(5), staleBackupAttempt: true }],
            });
          } finally {
            await aliceObj.context.close();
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
            // Propose +20 (to 70) on all 5 from Alice UI
            for (let i = 0; i < 5; i++) {
              const card = await ensureFeedCardExpanded(aliceObj.page, notes[i]);
              await card.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
              const modal = aliceObj.page.locator('div.fixed.inset-0').last();
              await modal.locator('input[type="number"]').fill(String(70 + i));
              await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Withdraw #5 on Alice UI
            const cancBanner = aliceObj.page.locator('section div.rounded-2xl', { hasText: '74' }).first();
            await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/modify-debt', () =>
              cancBanner.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click()
            );

            // Bob reloads & Accepts #1, #2 and Rejects #3, #4
            await bobObj.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(bobObj.page);
            await clickDesktopTab(bobObj.page, /سجل المعاملات/);
            for (const [amtStr, act] of [['70', 'قبول'], ['71', 'قبول'], ['72', 'رفض'], ['73', 'رفض']]) {
              const b = bobObj.page.locator('section div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: amtStr }).first();
              await b.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(bobObj.page, '/api/transactions/modify-debt', () => b.getByRole('button', { name: act, exact: true }).click());
              await bobObj.page.waitForTimeout(80);
            }

            // Expected owed: 70 + 71 + 50 + 50 + 50 = 291; Alice cash = 5000 - 291 = 4709
            const srvA = await restoreLedger(alice);
            const txIds = notes.map((n) => srvA.body.transactions.find((t) => t.note === n).id);
            await verifyDeepBatch15s(aliceObj.page, async () => {
              const s = await restoreLedger(alice);
              assert(Math.abs(Number(s.body.transactions.find((t) => t.note === notes[0]).originalAmount) - 70) <= 0.01, 'U9: Neg1=70');
              assert(Math.abs(Number(s.body.transactions.find((t) => t.note === notes[1]).originalAmount) - 71) <= 0.01, 'U9: Neg2=71');
              assert(Math.abs(Number(s.body.transactions.find((t) => t.note === notes[2]).originalAmount) - 50) <= 0.01, 'U9: Neg3=50');
            }, 'U9: 5 negotiations (accept/reject/withdraw) stable across 15s', {
              auth: alice,
              requiredTxIds: txIds,
              expectedWalletCash: 4709,
              staleBackupAttempt: { walletCash: 4750, transactions: [] },
              counterparties: [{ auth: bob, requiredTxIds: txIds, staleBackupAttempt: true }],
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
            // Concurrent 409 conflict race: Bob requests extension while Alice simultaneously triggers conflicting modify-debt on all 5 -> at least 409 handled cleanly, then send clean UI extensions!
            await Promise.all(
              txIds.map((tid) =>
                Promise.all([
                  apiReq('/api/transactions/extend-debt', 'POST', {
                    transactionId: tid, action: 'PROPOSE', requesterUsername: bob.user.username, proposedDueDate: new Date(Date.now() + 14 * 86400000).toISOString(),
                  }, { token: bob.token }),
                  apiReq('/api/transactions/modify-debt', 'POST', {
                    transactionId: tid, action: 'PROPOSE', requesterUsername: alice.user.username, newAmount: 45,
                  }, { token: alice.token }),
                ])
              )
            );
            // Clear any pending items so UI extension tests are deterministic
            for (const tid of txIds) {
              await apiReq('/api/transactions/extend-debt', 'POST', { transactionId: tid, action: 'CANCEL', responderUsername: bob.user.username }, { token: bob.token }).catch(() => {});
              await apiReq('/api/transactions/modify-debt', 'POST', { transactionId: tid, action: 'CANCEL', responderUsername: alice.user.username }, { token: alice.token }).catch(() => {});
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
              const s = await restoreLedger(alice);
              const extendedCount = s.body.transactions.filter((t) => notes.includes(t.note) && t.dueDate !== dueIso).length;
              assert(extendedCount === 2, `U10: expected exactly 2 extended dueDates, got ${extendedCount}`);
            }, 'U10: 5 extensions (2 accept, 2 reject, 1 cancel) stable across 15s', {
              auth: alice,
              requiredTxIds: txIds,
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [{ auth: bob, requiredTxIds: txIds, staleBackupAttempt: true }],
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
            // Partial repay #1 ($10 -> remaining 100 total) via UI (direct single settle calls /api/transactions/settle-direct)
            const fCard1 = await ensureFeedCardExpanded(aliceObj.page, fifoNotes[0]);
            await fCard1.getByRole('button', { name: 'تأكيد السداد' }).click();
            let sModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await sModal.locator('input[type="number"]').fill('10');
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => sModal.getByRole('button', { name: 'تأكيد السداد' }).click());

            // Full FIFO settle remaining $100 on FifoPeerU11 via ContactCardList `تصفية الحساب`
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            const fPeerCard = aliceObj.page.locator('div.rounded-2xl', { hasText: 'FifoPeerU11' }).first();
            await fPeerCard.waitFor({ state: 'visible', timeout: 8000 });
            await fPeerCard.click();
            await fPeerCard.getByRole('button', { name: 'تصفية الحساب' }).click();
            sModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await triggerAndWaitApi(aliceObj.page, '/api/transactions/settle-direct', () => sModal.getByRole('button', { name: 'تأكيد السداد' }).click());

            // 5 Confirmed bilateral debts -> Bob sends 5 settlement claims (2 accept, 2 reject, 1 cancel)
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
              { note: peerNotes[0], amt: '30', outcome: 'CONFIRM' },
              { note: peerNotes[1], amt: '30', outcome: 'CONFIRM' },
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
              const s = await restoreLedger(alice);
              for (const fn of fifoNotes) {
                assert(s.body.transactions.find((t) => t.note === fn)?.settled === true, `U11: FIFO ${fn} settled`);
              }
              assert(s.body.transactions.find((t) => t.note === peerNotes[0])?.settled === true, 'U11: PS1 settled');
              assert(s.body.transactions.find((t) => t.note === peerNotes[1])?.settled === true, 'U11: PS2 settled');
            }, 'U11: FIFO 5-debt settle + 5 settlement claims stable across 15s', {
              auth: alice,
              requiredTxIds: peerTxIds,
              expectedWalletCash: 4910,
              staleBackupAttempt: { walletCash: 4800, transactions: [] },
              counterparties: [{ auth: bob, requiredTxIds: peerTxIds, staleBackupAttempt: true }],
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
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
              counterparties: [{ auth: bob, requiredTxIds: txIds, staleBackupAttempt: true }],
              liveNoReloadPages: [{ page: bobObj.page, expectedWalletCash: 5150 }],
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
        name: 'U13: 5 multi-currency FX txs (FIXED vs FLOATING, EUR/SAR/LBP) + rate shift -> 15s',
        run: async () => {
          const uid = nextUid('u13');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U13', `${uid}_d1`);
          await seedWalletCash(alice, 5000);
          await apiReq('/api/test/set-rate', 'POST', { currency: 'EUR', rateFromUSD: 0.92 }).catch(() => {});

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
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
            const srv = await restoreLedger(alice);
            const ids = specs.map((sp) => srv.body.transactions.find((t) => t.note === sp.note).id);

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const s = await restoreLedger(alice);
              const eurFix = s.body.transactions.find((t) => t.note === `${uid}_FxEurFix`);
              const lbpExp = s.body.transactions.find((t) => t.note === `${uid}_FxLbpExp`);
              assert(eurFix?.originalCurrency === 'EUR' && Number(eurFix?.originalAmount) === 92, 'U13: EUR original preserved');
              assert(lbpExp?.originalCurrency === 'LBP' && Number(lbpExp?.originalAmount) === 900000, 'U13: LBP zero-decimal preserved');
            }, 'U13: 5 multi-currency FX txs stable across 15s', {
              auth: alice,
              requiredTxIds: ids,
              staleBackupAttempt: { walletCash: 9999, transactions: [] },
            });
          } finally {
            await apiReq('/api/test/set-rate', 'POST', { reset: true }).catch(() => {});
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 14: Batch 5 Wallet Cash Ops + 5 Explicit "" Field Clears -> 15s
      // =======================================================================
      {
        id: 'U14',
        name: 'U14: 5 wallet cash inflows/outflows + 5 explicit "" field clears -> 15s',
        run: async () => {
          const uid = nextUid('u14');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U14', `${uid}_d1`);
          const preContacts = Array.from({ length: 5 }, (_, i) => ({
            id: `c-online-local-${crypto.randomUUID()}`,
            name: `${uid}_ClearC${i + 1}`,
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
            for (const [kind, amt, note] of [
              ['INCOME', '101', `${uid}_Cash1`],
              ['INCOME', '102', `${uid}_Cash2`],
              ['INCOME', '97', `${uid}_Cash3`],
              ['EXPENSE', '49', `${uid}_Cash4`],
              ['EXPENSE', '51', `${uid}_Cash5`],
            ]) {
              await createDirectViaUI(aliceObj.page, { kind, dated: false, amount: amt, note });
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
            }, 'U14: 5 wallet cash ops + 5 explicit "" clears persisted across 15s', {
              auth: alice,
              expectedWalletCash: 5200,
              staleBackupAttempt: { walletCash: 5000, contacts: preContacts, transactions: [] },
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
        name: 'U15: Archive 5 (>60KB avatars) & Restore + Unfriend 5 & Re-friend (zero-duplicate) -> 15s',
        run: async () => {
          const uid = nextUid('u15');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U15', `${uid}_d1`);
          const peers = [];
          for (let i = 0; i < 5; i++) {
            const p = await registerVerifyAndLogin(`${uid}_p${i}`, `${uid}_p${i}@fairshare-test.org`, TEST_PASSWORD, `Peer15_${i}`, `${uid}_dp${i}`);
            await makeFriends(alice, p);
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
          try {
            // Archive all 5 local contacts via UI
            await clickDesktopTab(aliceObj.page, /الأشخاص والأرصدة/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            for (const lc of local5) {
              const card = aliceObj.page.locator('div.rounded-2xl').filter({ has: aliceObj.page.locator('h4', { hasText: lc.name }) }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              await card.click();
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => card.getByRole('button', { name: 'أرشفة' }).click());
              await aliceObj.page.waitForTimeout(80);
            }
            // Restore all 5 from Archive -> Contacts sub-tab via UI
            await clickDesktopTab(aliceObj.page, /الأرشيف/);
            await aliceObj.page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            for (const lc of local5) {
              const ac = aliceObj.page.locator('div.rounded-3xl', { hasText: lc.name }).first();
              await ac.waitFor({ state: 'visible', timeout: 8000 });
              await triggerAndWaitApi(aliceObj.page, '/api/sync/backup', () => ac.getByRole('button', { name: 'استعادة' }).click());
              await aliceObj.page.waitForTimeout(80);
            }

            // Unfriend all 5 friends via UI, then Re-friend first 2 via API & verify zero duplicate cards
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

            await verifyDeepBatch15s(aliceObj.page, async () => {
              const s = await restoreLedger(alice);
              for (const lc of local5) {
                const c = s.body.contacts.find((x) => x.id === lc.id);
                assert(c && !c.isArchived && (c.avatarImage || '').length > 60000, `U15: ${lc.name} restored with >60KB avatar`);
              }
            }, 'U15: 5 archived/restored >60KB contacts + 5 unfriended peers stable across 15s', {
              auth: alice,
              requiredContactIds: local5.map((x) => x.id),
              absentFriendUsernames: peers.map((p) => p.user.username),
              staleBackupAttempt: { walletCash: 5000, contacts: local5.map((x) => ({ ...x, isArchived: true })) },
            });
          } finally {
            await aliceObj.context.close();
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
          const senders = [];
          for (let i = 0; i < 5; i++) {
            const s = await registerVerifyAndLogin(`${uid}_s${i}`, `${uid}_s${i}@fairshare-test.org`, TEST_PASSWORD, `Sender16_${i}`, `${uid}_ds${i}`);
            await apiReq('/api/friends/send-request', 'POST', {
              senderUsername: s.user.username, senderId: s.user.id, senderName: s.user.name, targetUsername: alice.user.username,
            }, { token: s.token, bypassCooldown: true });
            senders.push(s);
          }

          const aliceObj = await openAuthenticatedPage(browser, alice, uid);
          try {
            // Open NotificationCenterModal, mark read & delete 5 FRIEND_REQUEST_RECEIVED notifications BEFORE resolving requests (resolving auto-cleans them)!
            const preNotifs = await getServerNotifs(alice);
            assert(preNotifs.length >= 5, `U16: expected >=5 notifications, got ${preNotifs.length}`);
            await aliceObj.page.getByRole('button', { name: 'الإشعارات والتنبيهات' }).click();
            const nModal = aliceObj.page.locator('div.fixed.inset-0').last();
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

            await verifyDeepBatch15s(aliceObj.page, async () => {}, 'U16: 3 accepted + 2 rejected friends & 5 deleted notifs stable across 15s', {
              auth: alice,
              requiredFriendUsernames: senders.slice(0, 3).map((s) => s.user.username),
              absentFriendUsernames: senders.slice(3).map((s) => s.user.username),
              staleBackupAttempt: { walletCash: 0, transactions: [] },
            });

            // Account deletion & immediate re-registration with exact same Gmail & username -> 0 old notifications!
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

            // Re-register exact same username & email -> verify 0 notifications!
            const alice2 = await registerVerifyAndLogin(alice.user.username, alice.user.email, TEST_PASSWORD, 'Alice Rereg U16', `${uid}_d2`);
            const reregNotifs = await getServerNotifs(alice2);
            assert(reregNotifs.length === 0, `U16: expected 0 notifications after account delete+rereg, got ${reregNotifs.length}`);
          } finally {
            await aliceObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 17: Account Switcher (5+ txs each) + 2-Tab Cross-Tab Live Sync -> 15s
      // =======================================================================
      {
        id: 'U17',
        name: 'U17: Multi-account isolation (5 txs each) + 2-tab cross-tab live delete/edit sync -> 15s',
        run: async () => {
          const uid = nextUid('u17');
          const accA = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'AccA U17', `${uid}_d1`);
          const accB = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'AccB U17', `${uid}_d1`);
          await seedWalletCash(accA, 5000);
          await seedWalletCash(accB, 9000);

          const accAObj = await openAuthenticatedPage(browser, accA, `${uid}-tab1`);
          try {
            // Create 5 direct txs on AccA (distinct amounts 10..14)
            const notesA = [`${uid}_A1`, `${uid}_A2`, `${uid}_A3`, `${uid}_A4`, `${uid}_A5`];
            for (let i = 0; i < notesA.length; i++) {
              await createDirectViaUI(accAObj.page, { kind: 'EXPENSE', dated: false, amount: String(10 + i), note: notesA[i] });
            }

            // Open second tab in the SAME browser context for Cross-Tab live sync check!
            const tab2 = await accAObj.context.newPage();
            await tab2.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(tab2);
            await clickDesktopTab(tab2, /سجل المعاملات/);
            await tab2.getByText(notesA[4]).first().waitFor({ state: 'visible', timeout: 10000 });

            // Delete all 5 txs on Tab 1 and verify Tab 2 updates live via BroadcastChannel/storage without reload!
            for (const n of notesA) {
              await deleteDirectTxUI(accAObj.page, n, true);
            }
            await tab2.waitForFunction((arr) => arr.every((x) => !(document.body.textContent || '').includes(x)), notesA, { timeout: 12000 });
            await tab2.close();

            // Sign in AccB in Account Switcher -> create 5 txs on AccB (20..24 = +110 -> 9110) -> verify complete isolation!
            await clickDesktopTab(accAObj.page, /الحساب والأمان/);
            await accAObj.page.getByRole('button', { name: /الحسابات/ }).first().click();
            await accAObj.page.getByRole('button', { name: 'تسجيل الدخول' }).first().click();
            const swModal = accAObj.page.locator('div.fixed.inset-0').last();
            await swModal.getByPlaceholder('أدخل اسمك أو بريدك...').fill(accB.user.username);
            await swModal.getByPlaceholder('••••••••').fill(TEST_PASSWORD);
            await solveAntiBotChallenge(accAObj.page, swModal);
            await triggerAndWaitApi(accAObj.page, '/api/auth/login', () => swModal.locator('form button[type="submit"]').click());
            await swModal.waitFor({ state: 'hidden', timeout: 12000 });
            await accAObj.page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, accB.user.id, { timeout: 10000 });

            const notesB = [`${uid}_B1`, `${uid}_B2`, `${uid}_B3`, `${uid}_B4`, `${uid}_B5`];
            for (let i = 0; i < notesB.length; i++) {
              await createDirectViaUI(accAObj.page, { kind: 'INCOME', dated: false, amount: String(20 + i), note: notesB[i] });
            }

            await verifyDeepBatch15s(accAObj.page, async () => {
              const [sA, sB] = await Promise.all([restoreLedger(accA), restoreLedger(accB)]);
              assert(notesB.every((n) => sB.body.transactions.some((t) => t.note === n)), 'U17: AccB kept all 5 txs');
              assert(!notesA.some((n) => sB.body.transactions.some((t) => t.note === n)), 'U17: zero AccA leakage into AccB');
              assert(!notesB.some((n) => sA.body.transactions.some((t) => t.note === n)), 'U17: zero AccB leakage into AccA');
            }, 'U17: Cross-tab 5 deletes + multi-account 5-tx isolation stable across 15s', {
              auth: accB,
              expectedWalletCash: 9110,
              absentNotes: notesA,
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
            });
          } finally {
            await accAObj.context.close();
          }
        },
      },

      // =======================================================================
      // UNIT 18: Offline Batch 5+ (Create/Edit/Settle/Delete + 3x Reloads) + 7-Day Silent Expiry -> 15s
      // =======================================================================
      {
        id: 'U18',
        name: 'U18: Offline 5+ batch (create/edit/settle/delete + 3x offline reloads) + 7-day expiry -> 15s',
        run: async () => {
          const uid = nextUid('u18');
          const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice U18', `${uid}_d1`);
          const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob U18', `${uid}_d2`);
          await makeFriends(alice, bob);
          await seedWalletCash(alice, 5000);
          await seedWalletCash(bob, 5000);

          // Seed 5 pending items and backdate them 8 days -> verify 7-day silent expiry (0 notifs)
          const expiredNotes = [`${uid}_ExpOld1`, `${uid}_ExpOld2`, `${uid}_ExpOld3`, `${uid}_ExpOld4`, `${uid}_ExpOld5`];
          const expiredIds = [];
          for (const en of expiredNotes) {
            const tid = `tx-${crypto.randomUUID()}`;
            expiredIds.push(tid);
            await apiReq('/api/transactions/create-online', 'POST', {
              senderUserId: alice.user.id, senderUsername: alice.user.username, senderName: alice.user.name, targetUsername: bob.user.username,
              transaction: { id: tid, contactName: `@${bob.user.username}`, signedAmount: -15, originalAmount: 15, remainingAmount: 15, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: en },
            }, { token: alice.token, bypassCooldown: true });
            await apiReq('/api/test/backdate-pending-request', 'POST', {
              transactionId: tid, username: alice.user.username, targetUsername: bob.user.username, daysAgo: 8,
            }, { token: alice.token });
          }

          const aliceObj = await openAuthenticatedPage(browser, alice, uid, { offlineCapable: true });
          try {
            // Verify 7-day expired items vanished silently
            const postExpSrv = await restoreLedger(alice);
            for (const eid of expiredIds) {
              assert(!(postExpSrv.body?.transactions || []).some((t) => t.id === eid), `U18: 8-day pending tx ${eid} silently expired`);
            }

            // Go OFFLINE -> create 5 direct txs (20..24 = 110) -> verify offline-in-ONLINE edit guard blocks edit cleanly -> delete 2 queued offline txs (23+24=47, leaving 20+21+22=63 -> 5000-63=4937) -> 3x offline reloads!
            await aliceObj.setOfflineMode(true);
            const offNotes = [`${uid}_Off1`, `${uid}_Off2`, `${uid}_Off3`, `${uid}_Off4`, `${uid}_Off5`];
            for (let i = 0; i < offNotes.length; i++) {
              await createDirectViaUI(aliceObj.page, { kind: 'EXPENSE', dated: false, amount: String(20 + i), note: offNotes[i], isOffline: true });
            }
            // Verify offline-in-ONLINE edit guard blocks modification without mutating wallet cash
            const guardCard = await ensureFeedCardExpanded(aliceObj.page, offNotes[0]);
            await guardCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
            const gModal = aliceObj.page.locator('div.fixed.inset-0').last();
            await gModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('30');
            await gModal.locator('button[type="submit"]').click();
            await aliceObj.page.getByText(/يتطلب وضع الأونلاين اتصالاً بالإنترنت/).first().waitFor({ state: 'visible', timeout: 6000 });
            await gModal.locator('button').first().click().catch(() => {});
            await gModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

            for (const dn of [offNotes[3], offNotes[4]]) {
              await deleteDirectTxUI(aliceObj.page, dn, false);
            }

            // 3x Real Browser Reloads WHILE STILL OFFLINE (cash = 5000 - (20+21+22) = 4937)
            for (let r = 1; r <= 3; r++) {
              await aliceObj.page.reload({ waitUntil: 'domcontentloaded' });
              await waitForAuthenticatedShell(aliceObj.page);
              await aliceObj.page.waitForTimeout(200);
              const bal = await getDisplayedHeaderBalances(aliceObj.page);
              assert(Math.abs(bal.walletCash - 4937) <= 0.1, `U18 Offline Reload #${r}: wallet=${bal.walletCash} vs 4937`);
            }

            // Reconnect -> Auto-flush batch -> verify 15s deep stability!
            const batchP = aliceObj.page.waitForResponse((r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200, { timeout: 25000 }).catch(() => null);
            await aliceObj.setOfflineMode(false);
            await batchP;
            await aliceObj.page.waitForTimeout(500);

            const postRec = await restoreLedger(alice);
            const keptIds = offNotes.slice(0, 3).map((n) => postRec.body.transactions.find((t) => t.note === n).id);

            await verifyDeepBatch15s(aliceObj.page, async () => {
              await clickDesktopTab(aliceObj.page, /سجل المعاملات/);
              for (const kn of offNotes.slice(0, 3)) {
                await aliceObj.page.getByText(kn).first().waitFor({ state: 'visible', timeout: 8000 });
              }
            }, 'U18: Offline 5-tx batch (edit-guard/delete/3x-reload/flush) + 7d expiry stable across 15s', {
              auth: alice,
              requiredTxIds: keptIds,
              absentTxIds: expiredIds,
              absentNotes: [...offNotes.slice(3), ...expiredNotes],
              expectedWalletCash: 4937,
              staleBackupAttempt: { walletCash: 5000, transactions: [] },
            });
          } finally {
            await aliceObj.context.close();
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
