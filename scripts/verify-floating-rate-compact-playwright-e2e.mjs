/**
 * Real Headless Chromium Playwright E2E Verification for Compact FLOATING_MARKET_RATE Suite (+ Mixed Appendix):
 *  - Always runs on an isolated test-enabled server (E2E_FORCE_SPAWN_SERVER=true recommended / auto-spawned)
 *    with NODE_ENV=test, ENABLE_TEST_ENDPOINTS=true, LIVE_TEST_BOT_SECRET, and resets rates in `finally`.
 *  - Core FLOATING_MARKET_RATE Scope: Strictly 8 Direct + 8 Bilateral Requests = 16 core transactions
 *    across 2 simultaneous Chromium browser contexts (Owner starting in EUR wallet + Friend1 in USD wallet),
 *    plus Friend2 and local contacts Local1 & Local2:
 *      - All 8 Direct types (undated/dated Lend, Borrow, Expense, Income; non-USD EUR/SAR + zero-decimal LBP)
 *      - Offline queue + 3x offline reloads + optimistic delta -> reconnect /api/transactions/sync-direct-batch
 *      - All 8 Request types (undated/dated Lend, Borrow, Expense Request, Income Request)
 *      - Pending Edit >2x (3 edits) + Reject prepaid refund + Confirm under shifted FX rates
 *      - Header Wallet Currency Switch (EUR -> SAR -> EUR) under shifted live rates
 *      - Edit Direct + Delete Direct + Settle Direct + Multi-Currency SettleConfirmModal + Local Stage 1 Mutual Offset
 *      - >2 Bilateral Negotiations (3 rounds) + Creditor Waiver + Manual Reminder + Extension (Cancel/Reject/Accept)
 *      - Debtor Partial Repayment in SAR -> Creditor Confirm + Bilateral Netting UI ('تصفية المقاصة') + Settlement
 *      - Archive x2 -> Restore -> Mutual Unfriend -> 15s (6x 2.5s) Dual-Browser Anti-Oscillation Reload Check
 *  - Separate Appendix (outside 8+8 core count):
 *      - Direct FIXED_AT_CREATION vs FLOATING_MARKET_RATE comparison + Mixed (FIXED + FLOATING) Netting
 *        verified via REAL UI clicks for BOTH Bilateral Requests (/api/debts/netting) AND Direct (Stage 1 Offset)!
 *
 * Usage:
 *   E2E_FORCE_SPAWN_SERVER=true node scripts/verify-floating-rate-compact-playwright-e2e.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import { greenText, boldGreenText, redText } from './test-colors.mjs';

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
const BOT_SECRET = process.env.LIVE_TEST_BOT_SECRET || 'pw_floating_compact_secret_2026';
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
    console.error(redText(`❌ [PW-FLOAT FAIL]: ${msg}`));
    throw new Error(`Playwright Floating-Rate Compact Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PW-FLOAT PASS]: ${msg}`));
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

async function ensureIsolatedTestServer() {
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
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, body: data };
}

async function setTestRates(rates) {
  for (const [currency, rate] of Object.entries(rates)) {
    const r = await apiReq('/api/test/set-rate', 'POST', { currency, rate });
    assert(r.status === 200, `Set test rate ${currency}=${rate}`);
  }
}

async function getBotToken(userAgent = 'FairShare-Live-Bot/1.0') {
  const ch = await apiReq('/api/auth/bot-challenge', 'GET', null, { userAgent });
  assert(ch.status === 200 && Boolean(ch.body?.challengeId), `Fetched bot challenge`);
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
  assert(vr.status === 200 && Boolean(vr.body?.token), 'Verified bot challenge');
  return vr.body.token;
}

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'pw_flt_dev1') {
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

async function seedWalletCash(auth, walletCash, currency = 'USD') {
  const res = await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, walletCash, currency, walletCurrency: currency, mode: 'ONLINE' },
    { token: auth.token }
  );
  assert(res.status === 200 && res.body?.success === true, `Seeded ${walletCash} ${currency} for ${auth.user.username}`);
}

async function makeFriendsApi(uA, uB) {
  const send = await apiReq(
    '/api/friends/send-request',
    'POST',
    { senderUsername: uA.user.username, senderId: uA.user.id, senderName: uA.user.name, targetUsername: uB.user.username },
    { token: uA.token }
  );
  assert(send.status === 200, `Friend req ${uA.user.username} -> ${uB.user.username}`);
  const list = await apiReq(`/api/friends/requests?username=${encodeURIComponent(uB.user.username)}&userId=${encodeURIComponent(uB.user.id)}`, 'GET', null, { token: uB.token });
  const reqItem = (list.body?.incoming || []).find((r) => String(r.senderUsername || '').toLowerCase() === uA.user.username.toLowerCase() && r.status === 'PENDING');
  assert(Boolean(reqItem?.id), `Found friend req from ${uA.user.username}`);
  const acc = await apiReq('/api/friends/respond', 'POST', { requestId: reqItem.id, action: 'ACCEPT', username: uB.user.username, userId: uB.user.id }, { token: uB.token });
  assert(acc.status === 200 && acc.body?.success, `Accepted friendship ${uA.user.username} <-> ${uB.user.username}`);
}

async function restoreLedger(auth) {
  return apiReq('/api/sync/restore', 'POST', { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' }, { token: auth.token });
}

async function getServerNotifs(auth) {
  const res = await apiReq(`/api/notifications?username=${encodeURIComponent(auth.user.username)}`, 'GET', null, { token: auth.token });
  return res.body?.notifications || [];
}

async function getServerFriends(auth) {
  const res = await apiReq(`/api/friends/requests?username=${encodeURIComponent(auth.user.username)}&userId=${encodeURIComponent(auth.user.id)}`, 'GET', null, { token: auth.token });
  return {
    friends: (res.body?.friends || []).map((f) => String(f || '').replace(/^@+/, '').toLowerCase()).sort(),
    incoming: (res.body?.incoming || []).filter((r) => r && r.status === 'PENDING').map((r) => String(r.id)).sort(),
    outgoing: (res.body?.outgoing || []).filter((r) => r && r.status === 'PENDING').map((r) => String(r.id)).sort(),
  };
}

/**
 * Opens an isolated authenticated Chromium context with:
 * - Static asset caching so `page.reload()` works cleanly even during Offline simulation
 * - Injects `x-live-test-secret` + `x-bypass-cooldown` on same-origin `/api/` POST mutations
 *   so fast UI suites inside the isolated test server never flake on 13/min IP/user sliding windows
 */
async function openAuthenticatedBrowserSession(browser, authSession, label, initialPrefs = {}) {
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
    ({ session, acc, devId, prefs }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      if (devId) localStorage.setItem('fs_device_id', devId);
      if (!sessionStorage.getItem('__pwflt_seeded')) {
        sessionStorage.setItem('__pwflt_seeded', '1');
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
        localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        localStorage.setItem('fairshare_active_tab_v1', 'FEED');
        localStorage.setItem('fairshare_contacts_view_tab_v3', 'CONTACTS');
        if (prefs.currency || prefs.walletCurrency) {
          const settingsKey = `fairshare_settings_v1_${acc.id}_ONLINE`;
          localStorage.setItem(settingsKey, JSON.stringify({
            currency: prefs.currency || 'USD',
            walletCurrency: prefs.walletCurrency || prefs.currency || 'USD',
            secondaryCurrency: prefs.secondaryCurrency || 'USD',
            language: 'ar',
            theme: 'dark',
          }));
        }
      }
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
    },
    { session: { user: userObj, token: authSession.token }, acc: userAcc, devId: authSession.deviceId, prefs: initialPrefs }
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
          await route.fulfill({ status: cached.status, headers: cached.headers, body: cached.body });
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

    if (isApi && urlStr.startsWith(BASE_URL)) {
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

  const page = await context.newPage();
  page.on('pageerror', (err) => {
    if (!offlineController.allowNetworkErrors) {
      collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`);
    }
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (
        offlineController.allowNetworkErrors &&
        (txt.includes('ERR_INTERNET_DISCONNECTED') || txt.includes('Failed to fetch') || txt.includes('NetworkError'))
      ) {
        return;
      }
      if (txt.includes('409') || txt.includes('400') || txt.includes('403')) return;
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });

  const initRestore = page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await initRestore;
  await page.waitForTimeout(250);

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
      await page.waitForTimeout(250);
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

async function triggerAndWaitApi(page, urlPart, triggerFn, opts = {}) {
  const expectedStatuses = opts.statuses || [200, 201];
  const respPromise = page.waitForResponse(
    (r) => r.url().includes(urlPart) && (opts.anyStatus || expectedStatuses.includes(r.status())),
    { timeout: opts.timeout || 15000 }
  );
  respPromise.catch(() => {});
  await triggerFn();
  return respPromise;
}

async function confirmVerificationModal(page, actionType = 'CONFIRM') {
  const modal = page.locator('div.fixed.inset-0').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });
  const checkbox = modal.locator('input[type="checkbox"]').first();
  if ((await checkbox.count()) > 0 && !(await checkbox.isChecked())) {
    await checkbox.check();
  }
  const btnName = actionType === 'REJECT' ? 'رفض الطلب' : 'الموافقة على الطلب';
  await triggerAndWaitApi(page, '/api/transactions/respond-online', () => modal.getByRole('button', { name: btnName }).click());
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

async function selectQuickInputType(form, optionLabel) {
  await form.locator('button[aria-haspopup="listbox"]').first().click();
  await form.locator('[role="listbox"]').getByRole('option', { name: optionLabel, exact: true }).click();
}

async function createDirectTxViaUI(page, spec, opts = {}) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  if (spec.kind === 'EXPENSE' || spec.kind === 'INCOME') {
    await selectQuickInputType(form, spec.kind === 'INCOME' ? 'عوائد' : 'مصاريف');
    const directCfBtn = form.getByRole('button', { name: spec.kind === 'INCOME' ? /عائد شخصي مباشر/ : /مصروف شخصي مباشر/ });
    if (await directCfBtn.isVisible().catch(() => false)) {
      await directCfBtn.click();
    }
    if (spec.contactName) {
      const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
      if (await cIn.isVisible().catch(() => false)) {
        await cIn.fill(spec.contactName);
        await cIn.locator('xpath=following-sibling::button[1]').click().catch(() => {});
      }
    }
  } else {
    await selectQuickInputType(form, spec.flow === 'BORROW' ? 'دين عليك' : 'دين لك');
    const directDebtBtn = form.getByRole('button', { name: /دين شخصي مباشر/ });
    if (await directDebtBtn.isVisible().catch(() => false)) {
      await directDebtBtn.click();
    }
    const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
    await cIn.fill(spec.contactName);
    await cIn.locator('xpath=following-sibling::button[1]').click();
  }

  if (spec.dated) {
    await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
  } else {
    await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
  }

  if (spec.currency) {
    await form.locator('select').first().selectOption(spec.currency);
  }
  await form.getByPlaceholder('0.00').fill(String(spec.amount));
  if (spec.ratePolicy === 'FLOATING_MARKET_RATE') {
    const fltBtn = form.getByRole('button', { name: /سعر الصرف وقت السداد الفعلي/ });
    if (await fltBtn.isVisible().catch(() => false)) await fltBtn.click();
  } else if (spec.ratePolicy === 'FIXED_AT_CREATION') {
    const fixBtn = form.getByRole('button', { name: /تثبيت المقابل بسعر اليوم/ });
    if (await fixBtn.isVisible().catch(() => false)) await fixBtn.click();
  }
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  if (opts.offline) {
    await form.locator('button[type="submit"]').click();
  } else {
    await triggerAndWaitApi(page, '/api/transactions/create-direct', () => form.locator('button[type="submit"]').click());
  }
  await page.waitForTimeout(180);
}

async function createBilateralTxViaUI(page, spec) {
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

  const friendIn = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
  await friendIn.click();
  await friendIn.fill(spec.friendUsername);
  await form.locator('button', { hasText: `@${spec.friendUsername}` }).first().click();

  if (spec.currency) {
    await form.locator('select').first().selectOption(spec.currency);
  }
  await form.getByPlaceholder('0.00').fill(String(spec.amount));
  if (spec.ratePolicy === 'FLOATING_MARKET_RATE') {
    const fltBtn = form.getByRole('button', { name: /سعر الصرف وقت السداد الفعلي/ });
    if (await fltBtn.isVisible().catch(() => false)) await fltBtn.click();
  } else if (spec.ratePolicy === 'FIXED_AT_CREATION') {
    const fixBtn = form.getByRole('button', { name: /تثبيت المقابل بسعر اليوم/ });
    if (await fixBtn.isVisible().catch(() => false)) await fixBtn.click();
  }
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
  await page.waitForTimeout(180);
}

async function ensureFeedCardExpanded(page, noteText) {
  await clickDesktopTab(page, /سجل المعاملات/);
  const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
  await card.waitFor({ state: 'visible', timeout: 10000 });
  const btn = card.getByRole('button', { name: /تعديل المعاملة|طلب تعديل المعاملة|تأكيد السداد|طلب تأكيد السداد|تمديد المهلة|طلب تمديد المهلة|تنازل|تذكير|حذف المعاملة/ }).first();
  if ((await btn.count()) === 0) {
    await card.locator('> div').first().click();
    await btn.waitFor({ state: 'visible', timeout: 6000 });
  }
  return card;
}

async function verifyDualBrowsersStability15s(phaseLabel, entries) {
  const baselines = new Map();
  for (let round = 1; round <= STABILITY_ROUNDS; round++) {
    if (STABILITY_INTERVAL_MS > 0) {
      await new Promise((r) => setTimeout(r, STABILITY_INTERVAL_MS));
    }
    for (const ent of entries) {
      const { page, auth, verifyFn } = ent;
      const restoreWait = page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(page);
      await restoreWait;
      await page.waitForTimeout(240);

      const bal = await getDisplayedHeaderBalances(page);
      const [srv, notifs, friendInfo] = await Promise.all([
        restoreLedger(auth),
        getServerNotifs(auth),
        getServerFriends(auth),
      ]);
      const txs = srv.body?.transactions || [];
      const contacts = srv.body?.contacts || [];

      const snap = {
        walletCash: bal.walletCash,
        owedToYou: bal.owedToYou,
        youOwe: bal.youOwe,
        perPersonNet: contacts
          .filter((c) => c && !c.isArchived)
          .map((c) => `${String(c.username || c.name || '').replace(/^@+/, '').toLowerCase()}:${round2(Number(c.netBalanceUSD || 0))}`)
          .sort(),
        txStates: txs
          .map((t) => `${t.id}:${round2(Number(t.remainingAmount ?? Math.abs(t.originalAmount ?? t.signedAmount ?? 0)))}:${Boolean(t.settled)}:${String(t.status || '')}:${String(t.dueDate || '')}:${Boolean(t.isArchived)}`)
          .sort(),
        archivedContactIds: contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
        friendsSnapshot: friendInfo,
        notifIds: notifs.map((n) => String(n.id)).sort(),
      };

      const prev = baselines.get(auth.user.username);
      if (!prev) {
        baselines.set(auth.user.username, snap);
      } else {
        assert(Math.abs(snap.walletCash - prev.walletCash) <= 0.1, `${phaseLabel} (${auth.user.username} #${round}): wallet stable (${snap.walletCash})`);
        assert(Math.abs(snap.owedToYou - prev.owedToYou) <= 0.1, `${phaseLabel} (${auth.user.username} #${round}): owedToYou stable (${snap.owedToYou})`);
        assert(Math.abs(snap.youOwe - prev.youOwe) <= 0.1, `${phaseLabel} (${auth.user.username} #${round}): youOwe stable (${snap.youOwe})`);
        assert(JSON.stringify(snap.perPersonNet) === JSON.stringify(prev.perPersonNet), `${phaseLabel} (${auth.user.username} #${round}): perPersonNet no oscillation`);
        assert(JSON.stringify(snap.txStates) === JSON.stringify(prev.txStates), `${phaseLabel} (${auth.user.username} #${round}): txStates no oscillation`);
        assert(JSON.stringify(snap.archivedContactIds) === JSON.stringify(prev.archivedContactIds), `${phaseLabel} (${auth.user.username} #${round}): archived contacts no oscillation`);
        assert(JSON.stringify(snap.friendsSnapshot) === JSON.stringify(prev.friendsSnapshot), `${phaseLabel} (${auth.user.username} #${round}): friends/requests no oscillation`);
        assert(JSON.stringify(snap.notifIds) === JSON.stringify(prev.notifIds), `${phaseLabel} (${auth.user.username} #${round}): notifications no disappearance`);
      }
      if (verifyFn) {
        await verifyFn(round, bal, srv, notifs, friendInfo);
      }
    }
  }
  console.log(greenText(`✅ [PW-FLOAT 15s STABILITY (${STABILITY_ROUNDS}x2.5s) PASS]: ${phaseLabel}`));
}

async function runCompactFloatingPlaywrightSuite() {
  const { spawnedChild } = await ensureIsolatedTestServer();
  const browser = await chromium.launch({
    headless: true,
    ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const uid = nextUid('flt');
    console.log(boldGreenText(`\n▶ Launching Compact FLOATING_MARKET_RATE Browser E2E (${uid})`));

    await setTestRates({ EUR: 0.92, SAR: 3.75, LBP: 89500 });

    const owner = await registerVerifyAndLogin(`${uid}_own`, `${uid}_own@fltpw.org`, TEST_PASSWORD, 'Floating Owner');
    const f1 = await registerVerifyAndLogin(`${uid}_f1`, `${uid}_f1@fltpw.org`, TEST_PASSWORD, 'Floating Friend1');
    const f2 = await registerVerifyAndLogin(`${uid}_f2`, `${uid}_f2@fltpw.org`, TEST_PASSWORD, 'Floating Friend2');

    await makeFriendsApi(owner, f1);
    await makeFriendsApi(owner, f2);

    // Owner starts in non-USD EUR wallet (10,000 EUR); Friend1 & Friend2 start in USD (5,000 USD)
    await Promise.all([
      seedWalletCash(owner, 10_000, 'EUR'),
      seedWalletCash(f1, 5_000, 'USD'),
      seedWalletCash(f2, 5_000, 'USD'),
    ]);

    const ownerSess = await openAuthenticatedBrowserSession(browser, owner, 'Owner', {
      currency: 'EUR',
      walletCurrency: 'EUR',
      secondaryCurrency: 'SAR',
    });
    const f1Sess = await openAuthenticatedBrowserSession(browser, f1, 'Friend1', {
      currency: 'USD',
      walletCurrency: 'USD',
      secondaryCurrency: 'EUR',
    });

    try {
      const ownPage = ownerSess.page;
      const f1Page = f1Sess.page;

      const local1Name = `LocalOne_${uid}`;
      const local2Name = `LocalTwo_${uid}`;

      // =========================================================================
      // CORE 8 DIRECT TRANSACTIONS (D1..D8) INCLUDING OFFLINE D7 + 3x RELOADS
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 1: Creating 8 Core Direct FLOATING_MARKET_RATE Transactions (D1..D8, including Offline D7 + 3x Reloads)'));

      const d1Note = `${uid}_D1_Lend92EUR`;
      const d2Note = `${uid}_D2_Bor150SAR`;
      const d3Note = `${uid}_D3_ExpDated46EUR`;
      const d4Note = `${uid}_D4_IncDated89500LBP`;
      const d5Note = `${uid}_D5_ExpUndated20EUR`;
      const d6Note = `${uid}_D6_IncUndated37_5SAR`;
      const d7Note = `${uid}_D7_OffLend50EUR`;
      const d8Note = `${uid}_D8_Bor75SAR`;

      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', contactName: local1Name, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '92', note: d1Note });
      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', contactName: local1Name, currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '150', note: d2Note });
      await createDirectTxViaUI(ownPage, { kind: 'EXPENSE', contactName: local2Name, dated: true, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '46', note: d3Note });
      await createDirectTxViaUI(ownPage, { kind: 'INCOME', contactName: local2Name, dated: true, currency: 'LBP', ratePolicy: 'FLOATING_MARKET_RATE', amount: '89500', note: d4Note });
      await createDirectTxViaUI(ownPage, { kind: 'EXPENSE', contactName: local2Name, dated: false, currency: 'EUR', amount: '20', note: d5Note });
      await createDirectTxViaUI(ownPage, { kind: 'INCOME', contactName: local2Name, dated: false, currency: 'SAR', amount: '37.5', note: d6Note });

      const preOffBal = await getDisplayedHeaderBalances(ownPage);
      assert(Math.abs(preOffBal.walletCash - 9934.0) <= 0.2, `Owner EUR wallet before offline D7 = ${preOffBal.walletCash} (expected 9934.0)`);

      // D7: Offline queue -> 3 real offline reloads -> reconnect sync-direct-batch!
      await ownerSess.setOfflineMode(true);
      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', contactName: local2Name, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '50', note: d7Note }, { offline: true });
      for (let offR = 1; offR <= 3; offR++) {
        await ownPage.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(ownPage);
        const offBal = await getDisplayedHeaderBalances(ownPage);
        assert(Math.abs(offBal.walletCash - 9884.0) <= 0.2, `Offline reload #${offR} kept optimistic wallet 9884.0 EUR (${offBal.walletCash})`);
      }

      const syncWait = ownPage.waitForResponse((r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200, { timeout: 15000 });
      await ownerSess.setOfflineMode(false);
      await syncWait;
      await ownPage.waitForTimeout(300);

      // D8: Direct Borrow 75 SAR
      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', contactName: local2Name, currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '75', note: d8Note });

      const afterD8Bal = await getDisplayedHeaderBalances(ownPage);
      // 9884.0 + (75 / 3.75 * 0.92 = 18.4 EUR) = 9902.4 EUR
      assert(Math.abs(afterD8Bal.walletCash - 9902.4) <= 0.25, `Owner EUR wallet after 8 Direct txs = ${afterD8Bal.walletCash} (expected 9902.4)`);

      // =========================================================================
      // CORE 8 BILATERAL REQUESTS (R1..R8) + PENDING EDIT >2x (3x) BEFORE SHIFT
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 2: Creating 8 Core Bilateral Requests (R1..R8) + 3x Pending Edits on R1'));

      const r1Note = `${uid}_R1_Lend46to60EUR`;
      const r2Note = `${uid}_R2_LendDated150SAR`;
      const r3Note = `${uid}_R3_Bor46EUR`;
      const r4Note = `${uid}_R4_F1BorDated100kLBP`;
      const r5Note = `${uid}_R5_ExpRej20EUR`;
      const r6Note = `${uid}_R6_F2ExpDated150SAR`;
      const r7Note = `${uid}_R7_F2Inc46EUR`;
      const r8Note = `${uid}_R8_F2IncDated375SAR`;

      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '46', note: r1Note });
      // Pending Edit >2x (3 edits): 46 -> 50 -> 55 -> 60 EUR
      for (const nextAmt of ['50', '55', '60']) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const pendingCard = ownPage.locator('section div.rounded-2xl', { hasText: r1Note }).first();
        await pendingCard.waitFor({ state: 'visible', timeout: 8000 });
        await pendingCard.getByRole('button', { name: 'تعديل' }).click();
        const modal = ownPage.locator('div.fixed.inset-0').last();
        await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill(nextAmt);
        await triggerAndWaitApi(ownPage, '/api/transactions/edit-pending', () => modal.locator('button[type="submit"]').click());
        await ownPage.waitForTimeout(160);
      }

      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, dated: true, currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '150', note: r2Note });
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', friendUsername: f1.user.username, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '46', note: r3Note });
      await createBilateralTxViaUI(f1Page, { kind: 'DEBT', flow: 'LEND', friendUsername: owner.user.username, dated: true, currency: 'LBP', ratePolicy: 'FLOATING_MARKET_RATE', amount: '100000', note: r4Note });
      await createBilateralTxViaUI(ownPage, { kind: 'EXPENSE_REQ', friendUsername: f1.user.username, dated: false, currency: 'EUR', amount: '20', note: r5Note });

      await createBilateralTxViaUI(ownPage, { kind: 'EXPENSE_REQ', friendUsername: f2.user.username, dated: true, currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '150', note: r6Note });
      await createBilateralTxViaUI(ownPage, { kind: 'INCOME_REQ', friendUsername: f2.user.username, dated: false, currency: 'EUR', amount: '46', note: r7Note });
      await createBilateralTxViaUI(ownPage, { kind: 'INCOME_REQ', friendUsername: f2.user.username, dated: true, currency: 'SAR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '375', note: r8Note });

      // =========================================================================
      // STEP 3: SHIFT MARKET RATES (EUR 0.92->0.50, SAR 3.75->7.50, LBP 89500->100000)
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 3: Shifting Market Rates (EUR=0.50, SAR=7.50, LBP=100000) & Confirming/Rejecting via UI'));
      await setTestRates({ EUR: 0.50, SAR: 7.50, LBP: 100000 });
      const ratesStatus = await apiReq('/api/rates/status', 'GET');
      assert(
        ratesStatus.status === 200 &&
          Math.abs(Number(ratesStatus.body?.rates?.EUR) - 0.50) < 0.001 &&
          Math.abs(Number(ratesStatus.body?.rates?.SAR) - 7.50) < 0.001 &&
          Math.abs(Number(ratesStatus.body?.rates?.LBP) - 100000) < 1,
        `/api/rates/status returned shifted live rates (EUR=${ratesStatus.body?.rates?.EUR}, SAR=${ratesStatus.body?.rates?.SAR}, LBP=${ratesStatus.body?.rates?.LBP})`
      );

      // Verify Header 'تحديث السعر الحي' updates browser cache + ExchangeRatesRevision LIVE before reload!
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.locator('header select').nth(2).selectOption('SAR');
      await triggerAndWaitApi(ownPage, '/api/rates/status', () =>
        ownPage.locator('header button[title="تحديث السعر الحي"]').first().click()
      );
      await ownPage.locator('header', { hasText: /٧٫٥|7\.5/ }).first().waitFor({ state: 'visible', timeout: 8000 });

      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      for (const nTxt of [r1Note, r2Note, r3Note]) {
        const c = f1Page.locator('section div.rounded-2xl', { hasText: nTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        await c.getByRole('button', { name: 'قبول', exact: true }).click();
        await confirmVerificationModal(f1Page, 'CONFIRM');
        await f1Page.waitForTimeout(140);
      }

      // F1 rejects R5 (Owner refunded exact 20 EUR prepaid + both-party notifications verified!)
      const ownPreR5Snap = await restoreLedger(owner);
      const cashOwnBeforeR5Rej = Number(ownPreR5Snap.body?.walletCash);
      const r5TxObj = (ownPreR5Snap.body?.transactions || []).find((t) => String(t.note || '').includes(r5Note));
      assert(Boolean(r5TxObj?.id), 'Found R5 transaction before reject');
      const r5Banner = f1Page.locator('section div.rounded-2xl', { hasText: r5Note }).first();
      await r5Banner.waitFor({ state: 'visible', timeout: 8000 });
      await r5Banner.getByRole('button', { name: 'رفض', exact: true }).click();
      await confirmVerificationModal(f1Page, 'REJECT');
      const ownPostR5Snap = await restoreLedger(owner);
      assert(
        Math.abs(Number(ownPostR5Snap.body?.walletCash) - (cashOwnBeforeR5Rej + 20)) <= 0.25,
        `R5 reject refunded exact 20 EUR to Owner (${ownPostR5Snap.body?.walletCash})`
      );
      const [ownR5Notifs, f1R5Notifs] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      const r5IdRef = r5TxObj.originalTxId || r5TxObj.id;
      assert(
        ownR5Notifs.some((n) => n.type === 'TRANSACTION_REJECTED' && n.transactionId === r5IdRef),
        'Owner received TRANSACTION_REJECTED notification for R5'
      );
      assert(
        !ownR5Notifs.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === r5IdRef) &&
          !f1R5Notifs.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === r5IdRef),
        'Both Owner and Friend1 pending notifications cleared after R5 rejection'
      );

      // Owner reloads & confirms R4 (100,000 LBP = 1 USD = 0.50 EUR at live rate)
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const r4Banner = ownPage.locator('section div.rounded-2xl', { hasText: r4Note }).first();
      await r4Banner.waitFor({ state: 'visible', timeout: 8000 });
      await r4Banner.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');

      // Friend2 confirms R6, R7, R8 via server/peer response
      const f2Snap = await restoreLedger(f2);
      for (const noteKey of [r6Note, r7Note, r8Note]) {
        const txF2 = (f2Snap.body?.transactions || []).find((t) => String(t.note || '').includes(noteKey));
        assert(Boolean(txF2?.id), `Friend2 received ${noteKey}`);
        await apiReq('/api/transactions/respond-online', 'POST', {
          responderUserId: f2.user.id,
          responderUsername: f2.user.username,
          senderUsername: owner.user.username,
          transactionId: txF2.originalTxId || txF2.id,
          actionType: 'CONFIRM',
        }, { token: f2.token, bypassCooldown: true });
      }

      // Reload Owner so Friend2 confirmations (including R7 +46 EUR) reflect cleanly before wallet currency switch!
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);

      // =========================================================================
      // STEP 4: WALLET CURRENCY SWITCH IN HEADER UI (EUR -> SAR -> EUR) & DIRECT LIFECYCLE
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 4: Header Wallet Currency Switch (EUR -> SAR -> EUR) + Direct Edit/Delete/Settle + Stage 1 Offset'));
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      const eurBalBeforeSwitch = (await getDisplayedHeaderBalances(ownPage)).walletCash;
      const walletSelect = ownPage.locator('header select[title*="تغيير عملة المحفظة"]');
      await triggerAndWaitApi(ownPage, '/api/sync/wallet-cash', () => walletSelect.selectOption('SAR'));
      await ownPage.waitForTimeout(200);
      const sarBalAfterSwitch = (await getDisplayedHeaderBalances(ownPage)).walletCash;
      // 1 EUR = 15 SAR at EUR=0.50, SAR=7.50!
      assert(Math.abs(sarBalAfterSwitch - eurBalBeforeSwitch * 15) <= 5, `Wallet switched EUR->SAR at shifted rate: ${eurBalBeforeSwitch} EUR -> ${sarBalAfterSwitch} SAR`);
      await triggerAndWaitApi(ownPage, '/api/sync/wallet-cash', () => walletSelect.selectOption('EUR'));
      await ownPage.waitForTimeout(200);
      const eurBalRestored = (await getDisplayedHeaderBalances(ownPage)).walletCash;
      assert(Math.abs(eurBalRestored - eurBalBeforeSwitch) <= 2, `Wallet restored SAR->EUR cleanly: ${eurBalRestored} EUR`);
      const secRateText = await ownPage.locator('header div', { hasText: '1 USD =' }).last().textContent();
      assert(String(secRateText || '').includes('٧٫٥') || String(secRateText || '').includes('7.5'), `Header secondary rate reflects shifted SAR=7.50 (${secRateText})`);

      // Direct D5 UI edit increase (20 -> 35 EUR) then decrease (35 -> 25 EUR) then UI delete
      const d5Card = await ensureFeedCardExpanded(ownPage, d5Note);
      await d5Card.getByRole('button', { name: 'تعديل المعاملة' }).first().click();
      let d5EditModal = ownPage.locator('div.fixed.inset-0').last();
      await d5EditModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('35');
      await triggerAndWaitApi(ownPage, '/api/transactions/edit-direct', () => d5EditModal.locator('button[type="submit"]').click());
      await ownPage.waitForTimeout(160);

      const d5CardDec = await ensureFeedCardExpanded(ownPage, d5Note);
      await d5CardDec.getByRole('button', { name: 'تعديل المعاملة' }).first().click();
      d5EditModal = ownPage.locator('div.fixed.inset-0').last();
      await d5EditModal.locator('input[inputmode="decimal"], input[type="number"]').first().fill('25');
      const d5DecResp = await triggerAndWaitApi(ownPage, '/api/transactions/edit-direct', () => d5EditModal.locator('button[type="submit"]').click());
      const d5DecJson = await d5DecResp.json();
      assert(d5DecJson?.success === true, 'D5 edit-direct decrease (35 -> 25 EUR) succeeded in UI');
      await ownPage.waitForTimeout(160);

      const d5DelCard = await ensureFeedCardExpanded(ownPage, d5Note);
      await d5DelCard.getByRole('button', { name: 'حذف المعاملة' }).first().click();
      const d5DelConfirm = ownPage.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
      await triggerAndWaitApi(ownPage, '/api/transactions/delete-direct', () => d5DelConfirm.click());

      // Local1 Stage 1 Mutual Offset (D1 92 EUR = 184 USD vs D2 150 SAR = 20 USD) via UI 'تصفية المقاصة'
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const l1Card = ownPage.locator('div.rounded-2xl', { hasText: local1Name }).first();
      await l1Card.waitFor({ state: 'visible', timeout: 8000 });
      if ((await l1Card.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await l1Card.locator('h4').first().click();
      }
      await l1Card.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const l1NetModal = ownPage.locator('div.fixed.inset-0').last();
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => l1NetModal.getByRole('button', { name: /إجراء المقاصة/ }).click());
      await ownPage.waitForTimeout(220);
      const l1PostNet = await restoreLedger(owner);
      const d1AfterNet = (l1PostNet.body?.transactions || []).find((t) => String(t.note || '').includes(d1Note));
      const d2AfterNet = (l1PostNet.body?.transactions || []).find((t) => String(t.note || '').includes(d2Note));
      assert(d2AfterNet?.settled === true && Number(d2AfterNet?.remainingAmount) === 0, 'Local1 Stage 1 offset settled D2 (150 SAR)');
      assert(d1AfterNet?.settled === false && Math.abs(Number(d1AfterNet?.remainingAmount) - 82) <= 0.5, `Local1 Stage 1 offset reduced D1 to 82 EUR (${d1AfterNet?.remainingAmount})`);

      // Mark D3 overdue (past dueDate) to test overdue UI badge/filter + settle D3 in different currency (SAR)!
      const preD3Snap = await restoreLedger(owner);
      const d3Obj = (preD3Snap.body?.transactions || []).find((t) => String(t.note || '').includes(d3Note));
      assert(Boolean(d3Obj?.id), 'Found D3 transaction before overdue edit');
      const overdueD3Res = await apiReq(
        '/api/transactions/edit-direct',
        'POST',
        {
          userId: owner.user.id,
          accountId: owner.user.id,
          username: owner.user.username,
          transactionId: d3Obj.id,
          updates: { dueDate: new Date(Date.now() - 2 * 86400000).toISOString() },
          modId: `mod_d3_overdue_${uid}`,
        },
        { token: owner.token, bypassCooldown: true }
      );
      assert(overdueD3Res.status === 200, 'Updated D3 dueDate to overdue (-2 days)');
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const datedFilterBtn = ownPage.getByRole('button', { name: /بأجل/ }).first();
      await datedFilterBtn.click();
      const overdueFilterBtn = ownPage.getByRole('button', { name: /متأخرة عن وقتها/ }).first();
      await overdueFilterBtn.click();
      await ownPage.locator('div.rounded-2xl', { hasText: d3Note }).first().waitFor({ state: 'visible', timeout: 8000 });
      await datedFilterBtn.locator('xpath=preceding-sibling::button[2]').click();

      // Settle D1 remaining 82 EUR + D3 overdue in SAR + Local2 direct items via UI settle-direct
      for (const sNote of [d1Note, d3Note, d4Note, d7Note, d8Note]) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const card = ownPage.locator('div.rounded-2xl', { hasText: sNote }).first();
        if ((await card.count()) === 0) continue;
        if ((await card.getByRole('button', { name: 'تأكيد السداد' }).count()) === 0) {
          await card.locator('> div').first().click();
          await ownPage.waitForTimeout(120);
        }
        const sBtn = card.getByRole('button', { name: 'تأكيد السداد' }).first();
        if (await sBtn.isVisible().catch(() => false)) {
          await sBtn.click();
          const modal = ownPage.locator('div.fixed.inset-0').last();
          if (sNote === d3Note) {
            await modal.locator('select').first().selectOption('SAR');
            await ownPage.waitForTimeout(120);
          }
          await triggerAndWaitApi(ownPage, '/api/transactions/settle-direct', () => modal.getByRole('button', { name: 'تأكيد السداد' }).click());
          await ownPage.waitForTimeout(140);
        }
      }
      const postD3SettleSnap = await restoreLedger(owner);
      const d3SettledObj = (postD3SettleSnap.body?.transactions || []).find((t) => String(t.note || '').includes(d3Note));
      assert(
        d3SettledObj?.settled === true && d3SettledObj?.repaymentHistory?.[0]?.paymentCurrency === 'SAR',
        `D3 overdue expense settled in different currency SAR (${d3SettledObj?.repaymentHistory?.[0]?.paymentCurrency})`
      );

      // =========================================================================
      // STEP 5: BILATERAL LIFECYCLE ON F1 (REMINDER, WAIVER, PARTIAL SAR->EUR, >2x NEGOTIATIONS, EXTENSION, NETTING UI, ARCHIVE x2, UNFRIEND)
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 5: Bilateral Waiver, Reminder, Cross-Currency Partial (SAR->EUR), >2x Negotiations, Extension, Netting & Archive/Unfriend'));

      // Reminder (requires >= 24h since creation) + Creditor Waiver (10 EUR) on R1 via UI
      const ownPreRemR1 = await restoreLedger(owner);
      const r1RemTxObj = (ownPreRemR1.body?.transactions || []).find((t) => String(t.note || '').includes(r1Note));
      assert(Boolean(r1RemTxObj?.id), 'Found R1 transaction before reminder backdate');
      const r1BackdateRes = await apiReq('/api/test/backdate-pending-request', 'POST', {
        transactionId: r1RemTxObj.originalTxId || r1RemTxObj.id,
        hoursAgo: 25,
        targetKind: 'CONFIRMED',
      });
      assert(r1BackdateRes.status === 200 && r1BackdateRes.body?.success === true, `Backdated R1 tx by 25h (matched=${r1BackdateRes.body?.matchedCount})`);
      await triggerAndWaitApi(ownPage, '/api/sync/restore', () => ownPage.reload({ waitUntil: 'domcontentloaded' }));
      await waitForAuthenticatedShell(ownPage);
      await ownPage.waitForTimeout(150);
      const r1RemCard = await ensureFeedCardExpanded(ownPage, r1Note);
      await triggerAndWaitApi(ownPage, '/api/transactions/send-debt-reminder', () => r1RemCard.getByRole('button', { name: 'تذكير' }).click());

      const r1WaiveCard = await ensureFeedCardExpanded(ownPage, r1Note);
      await r1WaiveCard.getByRole('button', { name: 'تنازل' }).click();
      const waiveModal = ownPage.locator('div.fixed.inset-0').last();
      await waiveModal.locator('input[type="number"], input[inputmode="decimal"]').first().fill('10');
      await triggerAndWaitApi(ownPage, '/api/transactions/partial-repayment', () => waiveModal.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());

      // Debtor F1 Partial Claim in SAR (300 SAR = 20 EUR @ 0.50/7.50 -> 50 -> 30 EUR) via UI SettleConfirmModal
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const f1PartCard = await ensureFeedCardExpanded(f1Page, r1Note);
      await f1PartCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
      const f1ClaimModal = f1Page.locator('div.fixed.inset-0').last();
      await f1ClaimModal.locator('select').first().selectOption('SAR');
      await f1ClaimModal.locator('input[type="number"]').fill('300');
      await triggerAndWaitApi(f1Page, '/api/transactions/create-online', () => f1ClaimModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const claimBanner = ownPage.locator('section div.rounded-2xl', { hasText: f1.user.username }).filter({ hasText: /سداد|300/ }).first();
      await claimBanner.waitFor({ state: 'visible', timeout: 8000 });
      await claimBanner.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');

      // >2 Negotiations (3 rounds) on R2 via UI
      const r2CardOwn = await ensureFeedCardExpanded(ownPage, r2Note);
      await r2CardOwn.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      let negModal = ownPage.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('180');
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      const f1ModRej = f1Page.locator('section div.rounded-2xl', { hasText: 'طلب منك' }).filter({ hasText: '180' }).first();
      await f1ModRej.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => f1ModRej.getByRole('button', { name: 'رفض', exact: true }).click());

      const r2CardF1 = await ensureFeedCardExpanded(f1Page, r2Note);
      await r2CardF1.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('225');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownModAcc = ownPage.locator('section div.rounded-2xl', { hasText: 'طلب منك' }).filter({ hasText: '225' }).first();
      await ownModAcc.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => ownModAcc.getByRole('button', { name: 'قبول', exact: true }).click());

      const r2CardF1_3 = await ensureFeedCardExpanded(f1Page, r2Note);
      await r2CardF1_3.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('300');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());
      const f1CancelMod = f1Page.locator('section div.rounded-2xl', { hasText: '300' }).filter({ has: f1Page.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }) }).first();
      await f1CancelMod.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => f1CancelMod.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click());

      // Verify 24h 3-round negotiation cap disables 4th attempt directly on R2 card button
      const r2CapCheck = await ensureFeedCardExpanded(f1Page, r2Note);
      const capBtn = r2CapCheck.getByRole('button', { name: 'طلب تعديل المعاملة' });
      assert(await capBtn.isDisabled(), '24h 3-round negotiation cap disables طلب تعديل المعاملة button on R2');
      const capTitle = await capBtn.getAttribute('title');
      assert(Boolean(capTitle && (capTitle.includes('٢٤ ساعة') || capTitle.includes('24'))), `Negotiation 24h cap tooltip displayed (${capTitle})`);

      // Extension Cancel -> Reject -> Accept on R2 via UI
      const r2ExtCancel = await ensureFeedCardExpanded(f1Page, r2Note);
      await r2ExtCancel.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      let extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+3 أيام' }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());
      const extBanner = f1Page.locator('section div.rounded-2xl', { hasText: 'طلب تمديد مهلة الدين' }).first();
      await extBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extBanner.getByRole('button', { name: 'سحب وإلغاء طلب التمديد' }).click());

      // Second extension request -> Owner rejects via UI ('رفض')
      const r2ExtRej = await ensureFeedCardExpanded(f1Page, r2Note);
      await r2ExtRej.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+3 أيام' }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtRej = ownPage.locator('section div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
      await ownExtRej.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtRej.getByRole('button', { name: 'رفض', exact: true }).click());

      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const r2ExtAcc = await ensureFeedCardExpanded(f1Page, r2Note);
      await r2ExtAcc.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+أسبوع', exact: true }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtAcc = ownPage.locator('section div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
      await ownExtAcc.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtAcc.getByRole('button', { name: 'قبول', exact: true }).click());

      // Bilateral Netting UI ('تصفية المقاصة') Owner <-> Friend1 (90 USD offset at shifted live rates!)
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const f1NetCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await f1NetCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await f1NetCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await f1NetCard.locator('h4').first().click();
      }
      await f1NetCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const f1NetModal = ownPage.locator('div.fixed.inset-0').last();
      const netResp = await triggerAndWaitApi(ownPage, '/api/debts/netting', () => f1NetModal.getByRole('button', { name: /إجراء المقاصة/ }).click());
      const netJson = await netResp.json();
      assert(Math.abs(netJson.offsetAmount - 90) <= 1 && Math.abs(netJson.netBalance - 3) <= 1, `Bilateral floating netting UI offset=${netJson.offsetAmount} USD, net=${netJson.netBalance} USD`);

      // Settle remaining F1 open balance + Friend2 R6/R8 cleanly so F1 net=0.00 before Archive x2 & Unfriend
      const f1PostNet = await restoreLedger(f1);
      for (const remTx of (f1PostNet.body?.transactions || [])) {
        if (!remTx.settled && remTx.status === 'CONFIRMED' && Number(remTx.remainingAmount ?? remTx.originalAmount ?? 0) > 0) {
          if (remTx.senderUsername === owner.user.username || remTx.targetUsername === owner.user.username) {
            const setRes = await apiReq(
              '/api/ledger/settle',
              'POST',
              { transactionId: remTx.id, payerUsername: owner.user.username },
              { token: f1.token, bypassCooldown: true }
            );
            assert(setRes.status === 200 && setRes.body?.success !== false, `Settled post-net F1 remainder ${remTx.id}`);
          }
        }
      }

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);

      // Archive x2 -> Restore F1 via UI -> Mutual Unfriend F1 via UI
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      for (let archRound = 1; archRound <= 2; archRound++) {
        const f1ArchCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
        await f1ArchCard.waitFor({ state: 'visible', timeout: 8000 });
        if ((await f1ArchCard.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await f1ArchCard.locator('h4').first().click();
        }
        await triggerAndWaitApi(ownPage, '/api/sync/backup', () => f1ArchCard.getByRole('button', { name: /أرشفة/ }).click());
        await clickDesktopTab(ownPage, /الأرشيف/);
        const archRestore = ownPage.locator('div.rounded-3xl', { hasText: f1.user.username }).first();
        await archRestore.waitFor({ state: 'visible', timeout: 8000 });
        await triggerAndWaitApi(ownPage, '/api/sync/backup', () => archRestore.getByRole('button', { name: 'استعادة' }).click());
        await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
        await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      }

      const ufCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await ufCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0) {
        await ufCard.locator('h4').first().click();
      }
      await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).click();
      await triggerAndWaitApi(ownPage, '/api/friends/remove', () => ownPage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click());

      // Verify R7 auto-settled on confirm, settle R6 via tri-currency-settle & R8 via settle-multi-debt + concurrent 409 check BEFORE final 15s check!
      const preF2SettleSnap = await restoreLedger(owner);
      const r6Tx = (preF2SettleSnap.body?.transactions || []).find((t) => String(t.note || '').includes(r6Note));
      const r7Tx = (preF2SettleSnap.body?.transactions || []).find((t) => String(t.note || '').includes(r7Note));
      const r8Tx = (preF2SettleSnap.body?.transactions || []).find((t) => String(t.note || '').includes(r8Note));
      assert(r7Tx?.settled === true, 'R7 undated income settled immediately upon Friend2 confirmation');
      const r6TriRes = await apiReq(
        '/api/transactions/tri-currency-settle',
        'POST',
        {
          debtTransactionId: r6Tx.originalTxId || r6Tx.id,
          debtCurrency: 'SAR',
          settlementCurrency: 'USD',
          accountLedgerCurrency: 'EUR',
          paymentAmountInB: 20,
          exchangeRates: { rateAtoB: 1 / 7.5, rateBtoC: 0.5, rateAtoC: 0.5 / 7.5 },
          payerUsername: owner.user.username,
        },
        { token: f2.token, bypassCooldown: true }
      );
      assert(r6TriRes.status === 200, 'R6 settled via tri-currency-settle (SAR->USD->EUR)');
      const [r8A, r8B] = await Promise.all([
        apiReq(
          '/api/transactions/settle-multi-debt',
          'POST',
          {
            payerUsername: f2.user.username,
            recipientUsername: owner.user.username,
            paymentAmount: 50,
            currency: 'USD',
            paymentCurrency: 'USD',
            debtTransactionIds: [r8Tx.originalTxId || r8Tx.id],
          },
          { token: owner.token, bypassCooldown: true }
        ),
        apiReq(
          '/api/ledger/settle',
          'POST',
          { transactionId: r8Tx.originalTxId || r8Tx.id, payerUsername: f2.user.username },
          { token: owner.token, bypassCooldown: true }
        ),
      ]);
      assert(JSON.stringify([r8A.status, r8B.status].sort()) === JSON.stringify([200, 409]), `R8 concurrent settle enforced 200+409 (${r8A.status}, ${r8B.status})`);

      // =========================================================================
      // STEP 6: 15-SECOND DUAL-BROWSER ANTI-OSCILLATION CHECK (6x REAL RELOADS ON COMPLETE CORE 16 FINAL STATE)
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 6: Running 15s (6x 2.5s) Real Chromium Reload Anti-Oscillation Check'));
      await verifyDualBrowsersStability15s('Core 8+8 Floating-Rate Final State', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (round, _bal, srv) => {
            const contacts = srv.body?.contacts || [];
            const f2Contact = contacts.find((c) => String(c.username || c.name || '').toLowerCase().includes(f2.user.username.toLowerCase()));
            const l1Contact = contacts.find((c) => String(c.name || '').includes(local1Name));
            assert(Math.abs(Number(f2Contact?.netBalanceUSD || 0)) <= 0.1, `Core 15s (#${round}): Friend2 settled net=0.00 (${f2Contact?.netBalanceUSD})`);
            assert(Math.abs(Number(l1Contact?.netBalanceUSD || 0)) <= 0.1, `Core 15s (#${round}): Local1 settled net=0.00 (${l1Contact?.netBalanceUSD})`);
            const f1Immutable = (srv.body?.transactions || []).filter((t) => String(t.note || '').includes(r1Note) || String(t.note || '').includes(r2Note) || String(t.note || '').includes(r3Note));
            assert(f1Immutable.length >= 2 && f1Immutable.every((t) => t.isImmutable || t.isFormerFriendTx), `Core 15s (#${round}): Friend1 unfriended history immutable`);
          },
        },
        { page: f1Page, auth: f1 },
      ]);

      // =========================================================================
      // STEP 7: SEPARATE APPENDIX (OUTSIDE 8+8 CORE) — COMPARISON + MIXED NETTING FOR BOTH REQUESTS AND DIRECT!
      // =========================================================================
      console.log(boldGreenText('\n▶ Step 7: Separate Appendix — Direct Comparison & Mixed (FIXED + FLOATING) Netting for BOTH Requests AND Direct in Chromium'));
      await setTestRates({ EUR: 0.92 });
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);

      const appPeer = await registerVerifyAndLogin(`${uid}_app`, `${uid}_app@fltpw.org`, TEST_PASSWORD, 'Appendix Peer');
      await seedWalletCash(appPeer, 5_000, 'USD');
      await makeFriendsApi(owner, appPeer);
      const localMixName = `LocalMix_${uid}`;

      const appReqFixNote = `${uid}_AppReqFix92`;
      const appReqFltNote = `${uid}_AppReqFlt92`;
      const appDirFixNote = `${uid}_AppDirFix92`;
      const appDirFltNote = `${uid}_AppDirFlt92`;

      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: appPeer.user.username, currency: 'EUR', ratePolicy: 'FIXED_AT_CREATION', amount: '92', note: appReqFixNote });
      await apiReq('/api/transactions/create-online', 'POST', {
        senderUserId: appPeer.user.id,
        senderUsername: appPeer.user.username,
        targetUsername: owner.user.username,
        transaction: {
          id: `tx_app_req_flt_${uid}`,
          contactId: `c-online-${owner.user.username}`,
          contactName: `@${owner.user.username}`,
          senderUsername: appPeer.user.username,
          targetUsername: owner.user.username,
          signedAmount: -100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
          note: appReqFltNote,
        },
      }, { token: appPeer.token, bypassCooldown: true });

      const appPeerPre = await restoreLedger(appPeer);
      const appReqFixTx = (appPeerPre.body?.transactions || []).find((t) => String(t.note || '').includes(appReqFixNote));
      assert(Boolean(appReqFixTx?.id), 'Appendix Peer received FIXED request');
      await apiReq('/api/transactions/respond-online', 'POST', {
        responderUserId: appPeer.user.id,
        responderUsername: appPeer.user.username,
        senderUsername: owner.user.username,
        transactionId: appReqFixTx.originalTxId || appReqFixTx.id,
        actionType: 'CONFIRM',
      }, { token: appPeer.token, bypassCooldown: true });

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const appFltCardBanner = ownPage.locator('section div.rounded-2xl', { hasText: appReqFltNote }).first();
      await appFltCardBanner.waitFor({ state: 'visible', timeout: 8000 });
      await appFltCardBanner.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');

      // Also create Direct Mixed pair (1 FIXED 92 EUR + 1 FLOATING 92 EUR) on LocalMix via UI
      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', contactName: localMixName, currency: 'EUR', ratePolicy: 'FIXED_AT_CREATION', amount: '92', note: appDirFixNote });
      await createDirectTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', contactName: localMixName, currency: 'EUR', ratePolicy: 'FLOATING_MARKET_RATE', amount: '92', note: appDirFltNote });

      // Shift EUR: 0.92 -> 0.50!
      await setTestRates({ EUR: 0.50 });
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);

      // 1) Mixed Request Netting via UI on AppPeer -> server returns 100 USD offset, 84 USD net, remaining 42 EUR!
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const appPeerCard = ownPage.locator('div.rounded-2xl', { hasText: appPeer.user.username }).first();
      await appPeerCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await appPeerCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await appPeerCard.locator('h4').first().click();
      }
      await appPeerCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const appPeerNetModal = ownPage.locator('div.fixed.inset-0').last();
      const appReqNetResp = await triggerAndWaitApi(ownPage, '/api/debts/netting', () => appPeerNetModal.getByRole('button', { name: /إجراء المقاصة/ }).click());
      const appReqNetJson = await appReqNetResp.json();
      assert(
        Math.abs(appReqNetJson.offsetAmount - 100) <= 1 && Math.abs(appReqNetJson.netBalance - 84) <= 1,
        `Appendix Mixed Request Netting UI offset=${appReqNetJson.offsetAmount} USD (100), net=${appReqNetJson.netBalance} USD (84)`
      );

      // 2) Pre-Netting Direct Comparison UI check + Mixed Direct Netting via UI on LocalMix ('تصفية المقاصة')
      await ownPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
      const localMixCard = ownPage.locator('div.rounded-2xl', { hasText: localMixName }).first();
      await localMixCard.waitFor({ state: 'visible', timeout: 8000 });
      const localMixPreTxt = String((await localMixCard.textContent()) || '');
      const localMixBalVal = parseNumText(localMixPreTxt.includes('عليك') ? localMixPreTxt.split('عليك').pop() : localMixPreTxt);
      assert(localMixBalVal >= 41.5 && localMixBalVal <= 42.5, `Appendix Direct Comparison UI shows 42 EUR (84 USD) divergence before netting (${localMixPreTxt})`);
      if ((await localMixCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await localMixCard.locator('h4').first().click();
      }
      await localMixCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const localMixNetModal = ownPage.locator('div.fixed.inset-0').last();
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => localMixNetModal.getByRole('button', { name: /إجراء المقاصة/ }).click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      const finalOwnSrv = await restoreLedger(owner);
      const fReqFix = (finalOwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(appReqFixNote));
      const fReqFlt = (finalOwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(appReqFltNote));
      const fDirFix = (finalOwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(appDirFixNote));
      const fDirFlt = (finalOwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(appDirFltNote));

      assert(fReqFix?.settled === true && Number(fReqFix?.remainingAmount) === 0, 'Appendix Mixed Request FIXED settled to 0');
      assert(fReqFlt?.settled === false && Math.abs(Number(fReqFlt?.remainingAmount) - 42) <= 0.5, `Appendix Mixed Request FLOATING left 42 EUR (${fReqFlt?.remainingAmount})`);
      assert(fDirFix?.settled === true && Number(fDirFix?.remainingAmount) === 0, 'Appendix Mixed Direct FIXED settled to 0');
      assert(fDirFlt?.settled === false && Math.abs(Number(fDirFlt?.remainingAmount) - 42) <= 0.5, `Appendix Mixed Direct FLOATING left 42 EUR (${fDirFlt?.remainingAmount})`);

      assert(collectedErrors.length === 0, `Zero browser console/page errors (got ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
      console.log(boldGreenText('\n🎉 ALL COMPACT FLOATING-RATE PLAYWRIGHT E2E + MIXED APPENDIX CHECKS PASSED 100%!'));
    } finally {
      await ownerSess.context.close().catch(() => {});
      await f1Sess.context.close().catch(() => {});
    }
  } finally {
    await apiReq('/api/test/set-rate', 'POST', { resetAll: true }).catch(() => {});
    await browser.close().catch(() => {});
    if (spawnedChild && spawnedChild.exitCode === null) {
      try { process.kill(-spawnedChild.pid, 'SIGKILL'); } catch {}
      try { spawnedChild.kill('SIGKILL'); } catch {}
    }
  }
}

runCompactFloatingPlaywrightSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
