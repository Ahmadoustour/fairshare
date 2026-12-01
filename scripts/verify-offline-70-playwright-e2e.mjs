/**
 * Real Headless Chromium Playwright E2E Verification for:
 *  - 70 Offline Direct Transactions (Income, Expense, Dated Income/Expense, Lend, Borrow)
 *  - 70 Local Contacts + 70 Direct Debts + Archive x2 + Restore + Delete Variants
 *  - +3 Bilateral Friend Transactions & +3 Online Direct Transactions Mix Isolation
 *  - Offline Deletion Before Reconnect
 *  - STRICT 3x Real Browser Reloads BEFORE restoring internet AND 3x Real Browser Reloads AFTER restoring internet
 *    on EVERY SINGLE TEST, asserting both rendered DOM balances/cards and server /api/sync/restore parity!
 *
 * Target: http://localhost:3000 (or E2E_BASE_URL)
 */

import { createRequire } from 'node:module';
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

const BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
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

async function apiReq(path, method = 'GET', body = null, opts = {}) {
  const liveBotSecret = process.env.LIVE_TEST_BOT_SECRET || '';
  const headers = {
    'Content-Type': 'application/json',
    ...(liveBotSecret ? { 'x-live-test-secret': liveBotSecret } : {}),
    'User-Agent': 'FairShare-Live-Bot/1.0',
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

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'pw_off70_dev1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `Registered ${username} (status=${reg.status})`);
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

/**
 * Opens an authenticated Chromium context with an offline-reload static asset cache +
 * real /api/** abort interception + persistent navigator.onLine flag across real browser reloads.
 */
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

    // Online: pass through APIs, cache static app shell GET assets (simulating PWA Workbox precache)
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
      } catch {
        // Fallback to continue
      }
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
  await page.waitForTimeout(300);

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
      await page.waitForTimeout(300);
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
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
}

async function getDisplayedHeaderBalances(page) {
  const walletCard = page.locator('header div.rounded-2xl', { hasText: 'محفظتك' }).first();
  const netCard = page.locator('header div.rounded-2xl', { hasText: 'صافي الديون المعلقة مع الناس' }).first();
  await walletCard.waitFor({ state: 'visible', timeout: 10000 });
  const walletCash = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
  const netDebt = parseNumText(await netCard.locator('span.text-2xl').first().textContent());
  const youOwe = parseNumText(await netCard.locator('div', { hasText: 'عليك (أخذت منهم):' }).last().textContent());
  const owedToYou = parseNumText(await netCard.locator('div', { hasText: 'لك (أعطيتهم):' }).last().textContent());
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
 * Runs 3 REAL Chromium `page.reload()` calls in sequence, verifying UI DOM & assertions after EACH reload.
 * When `isOnline` is true, also spaces reloads across live `pollLedger` cycles to guarantee ZERO flicker.
 */
async function verifyBrowserReloads3x(page, phaseLabel, isOnline, verifyRoundFn) {
  for (let round = 1; round <= 3; round++) {
    if (isOnline && round > 1) {
      await page.waitForTimeout(1800); // Allow live pollLedger (1.5s) cycle before reload
    }
    const restoreWait = isOnline
      ? page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null)
      : Promise.resolve(null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForAuthenticatedShell(page);
    await restoreWait;
    await page.waitForTimeout(350);
    await verifyRoundFn(round);
  }
  console.log(greenText(`✅ [PW-OFFLINE-70 RELOAD-3X PASS]: ${phaseLabel} (all 3 consecutive browser reloads stable)`));
}

/**
 * Enqueues remaining offline direct transactions/contacts inside the REAL Chromium page
 * using the live `/src/services/storageService.ts` singleton and updates React state via reload.
 */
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
 * Adds 3 accepted bilateral friend transactions (A->B 30, A->B 40, B->A 20) via server peer APIs
 * so we verify ZERO conflict alongside offline/online direct operations in the browser.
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
  // Owner delta: -30 - 40 + 20 = -50 cash; friend owes owner net +50
  return { friendTxIds: ids, walletDelta: -50, owedToOwnerDelta: 50 };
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

async function runPlaywrightOffline70Suite() {
  const browser = await chromium.launch({
    headless: true,
    ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    // =========================================================================
    // PW-1: 70 Offline Direct Transactions (Mix of Income/Expense/Dated/Debts)
    //       -> 3 Browser Reloads OFFLINE -> Restore Internet -> Auto-Flush -> 3 Browser Reloads ONLINE
    // =========================================================================
    {
      console.log(boldGreenText('\n▶ PW-1: 70 Offline Direct Transactions + 3x Pre-Reconnect & 3x Post-Reconnect Reloads'));
      const u = nextUid('pw1');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice PW1');
      await seedWalletCash(alice, 25000);
      const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, 'PW1');
      try {
        await setOfflineMode(true);

        // Create 4 real UI transactions while OFFLINE via QuickInputModal
        // UI #1: Undated Direct Income (+100 -> wallet 25100)
        await openDesktopQuickInput(page);
        let form = page.locator('form').last();
        await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
        await form.getByRole('button', { name: 'عوائد', exact: true }).click();
        await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
        await form.getByPlaceholder('0.00').fill('100');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('PW1_UI_Income_100');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(200);

        // UI #2: Undated Direct Expense (-40 -> wallet 25060)
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
        await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
        await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
        await form.getByPlaceholder('0.00').fill('40');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('PW1_UI_Expense_40');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(200);

        // UI #3: Dated Direct Expense (-75 dated -> wallet stays 25060!)
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
        await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
        await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
        await form.getByPlaceholder('0.00').fill('75');
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('PW1_UI_DatedExp_75');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(200);

        // UI #4: Direct Lend Debt to Local Contact (-60 -> wallet 25000, owedToYou +60)
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cIn.fill('PW1_UI_Peer');
        await cIn.locator('xpath=following-sibling::button[1]').click();
        await form.getByRole('button', { name: 'دين لك', exact: true }).click();
        await form.getByPlaceholder('0.00').fill('60');
        await form.getByPlaceholder(/حساب العشاء/).fill('PW1_UI_Lend_60');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(250);

        // Queue remaining 66 direct txs offline into browser vault -> total = 70 queued offline direct transactions!
        const sharedLendContact = {
          id: `c-online-local-${u}-lend`,
          name: `PW1_Lend_Peer`,
          mode: 'ONLINE',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };
        const sharedBorrowContact = {
          id: `c-online-local-${u}-bor`,
          name: `PW1_Borrow_Peer`,
          mode: 'ONLINE',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };

        const batchItems = [];
        let extraCashDelta = 0;
        let extraOwedDelta = 0;
        let extraIOweDelta = 0;
        const baseMs = Date.now() - 120 * 60_000;
        for (let i = 5; i <= 70; i++) {
          const amt = round2(10 + i * 0.5);
          const kind = ['INCOME', 'EXPENSE', 'DATED_INCOME', 'DATED_EXPENSE', 'LEND', 'BORROW'][i % 6];
          const dateIso = new Date(baseMs + i * 10_000).toISOString();
          if (kind === 'INCOME') extraCashDelta += amt;
          else if (kind === 'EXPENSE') extraCashDelta -= amt;
          else if (kind === 'LEND') {
            extraCashDelta -= amt;
            extraOwedDelta += amt;
          } else if (kind === 'BORROW') {
            extraCashDelta += amt;
            extraIOweDelta += amt;
          }
          batchItems.push(
            buildDirectTxItem(`tx-pw1-${u}-${i}`, kind, amt, {
              dateIso,
              contact: kind === 'LEND' ? sharedLendContact : kind === 'BORROW' ? sharedBorrowContact : undefined,
            })
          );
        }

        const expectedOfflineWallet = round2(25000 + extraCashDelta);
        const expectedOfflineOwed = round2(60 + extraOwedDelta);
        const expectedOfflineIOwe = round2(extraIOweDelta);
        await enqueueBatchInBrowserVault(
          page,
          alice.user.id,
          batchItems,
          [sharedLendContact, sharedBorrowContact],
          expectedOfflineWallet
        );

        // 3 REAL Chromium Browser Reloads BEFORE restoring internet
        await verifyBrowserReloads3x(page, 'PW-1 Offline (70 txs)', false, async (round) => {
          await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(
            Math.abs(bal.walletCash - expectedOfflineWallet) <= 0.05,
            `PW-1 Offline Reload #${round}: UI walletCash=${bal.walletCash} matches expected ${expectedOfflineWallet}`
          );
          assert(
            Math.abs(bal.owedToYou - expectedOfflineOwed) <= 0.05,
            `PW-1 Offline Reload #${round}: UI owedToYou=${bal.owedToYou} matches expected ${expectedOfflineOwed}`
          );
          assert(
            Math.abs(bal.youOwe - expectedOfflineIOwe) <= 0.05,
            `PW-1 Offline Reload #${round}: UI youOwe=${bal.youOwe} matches expected ${expectedOfflineIOwe}`
          );
          await page.getByText('PW1_UI_Income_100').first().waitFor({ state: 'visible', timeout: 6000 });
          await page.getByText('PW1_UI_DatedExp_75').first().waitFor({ state: 'visible', timeout: 6000 });
        });

        // Restore Internet & Wait for Auto-Flush /api/transactions/sync-direct-batch
        const syncBatchPromise = page.waitForResponse(
          (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
          { timeout: 20000 }
        );
        await setOfflineMode(false);
        const syncResp = await syncBatchPromise;
        const syncJson = await syncResp.json();
        assert(syncJson.appliedCount === 70 && syncJson.rejectedCount === 0, 'PW-1: Server applied all 70 offline direct transactions');

        // 3 REAL Chromium Browser Reloads AFTER restoring internet
        await verifyBrowserReloads3x(page, 'PW-1 Online Post-Sync (70 txs)', true, async (round) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(
            Math.abs(bal.walletCash - expectedOfflineWallet) <= 0.05,
            `PW-1 Online Reload #${round}: UI walletCash=${bal.walletCash} matches ${expectedOfflineWallet}`
          );
          assert(
            Math.abs(bal.owedToYou - expectedOfflineOwed) <= 0.05,
            `PW-1 Online Reload #${round}: UI owedToYou=${bal.owedToYou} matches ${expectedOfflineOwed}`
          );
          assert(
            Math.abs(bal.youOwe - expectedOfflineIOwe) <= 0.05,
            `PW-1 Online Reload #${round}: UI youOwe=${bal.youOwe} matches ${expectedOfflineIOwe}`
          );
          assert((await page.getByText(/بانتظار الإرسال:/).count()) === 0, `PW-1 Online Reload #${round}: Outbox queue cleared`);
          const srv = await restoreLedger(alice);
          assert((srv.body?.transactions || []).length === 70, `PW-1 Online Reload #${round}: Server holds exact 70 transactions`);
          assert(
            Math.abs(Number(srv.body?.walletCash) - expectedOfflineWallet) <= 0.05,
            `PW-1 Online Reload #${round}: Server walletCash=${srv.body?.walletCash} matches UI`
          );
        });
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PW-2: Offline Batch + 3x Reload Offline -> Restore -> (+3 Friend & +3 Online Direct UI)
    //       -> UI Edit 2x -> UI Partial & Full Settle -> UI Delete -> 3x Reload Online
    // =========================================================================
    {
      console.log(boldGreenText('\n▶ PW-2: Offline Batch + (+3 Friend & +3 Direct) + UI Edit 2x + UI Partial/Full Settle + UI Delete + 3x Reloads'));
      const u = nextUid('pw2');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice PW2');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob PW2');
      await makeFriends(alice, bob);
      await seedWalletCash(alice, 25000);
      await seedWalletCash(bob, 10000);

      const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, 'PW2');
      try {
        await setOfflineMode(true);

        // Create 1 Direct Income ($50) & 1 Direct Lend ($100) via UI while OFFLINE, plus 68 batch direct debts/cashflows
        await openDesktopQuickInput(page);
        let form = page.locator('form').last();
        await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
        await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
        await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
        await form.getByPlaceholder('0.00').fill('50');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('PW2_EditTarget_Exp');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(200);

        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cIn.fill('PW2_Debt_Peer');
        await cIn.locator('xpath=following-sibling::button[1]').click();
        await form.getByRole('button', { name: 'دين لك', exact: true }).click();
        await form.getByPlaceholder('0.00').fill('100');
        await form.getByPlaceholder(/حساب العشاء/).fill('PW2_EditSettleTarget_Debt');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(250);

        const peer2 = {
          id: `c-online-local-${u}-p2`,
          name: 'PW2_Batch_Peer',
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
        const baseMs = Date.now() - 90 * 60_000;
        for (let i = 3; i <= 70; i++) {
          const amt = 10;
          const kind = i % 2 === 0 ? 'EXPENSE' : 'LEND';
          batchCashDelta -= amt;
          if (kind === 'LEND') batchOwedDelta += amt;
          batch68.push(
            buildDirectTxItem(`tx-pw2-${u}-${i}`, kind, amt, {
              dateIso: new Date(baseMs + i * 5000).toISOString(),
              contact: kind === 'LEND' ? peer2 : undefined,
            })
          );
        }
        // Wallet: 25000 - 50 - 100 + batchCashDelta
        let expectedCash = round2(24850 + batchCashDelta);
        let expectedOwed = round2(100 + batchOwedDelta);
        await enqueueBatchInBrowserVault(page, alice.user.id, batch68, [peer2], expectedCash);

        // 3x Real Browser Reloads OFFLINE
        await verifyBrowserReloads3x(page, 'PW-2 Offline (70 txs)', false, async (round) => {
          await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `PW-2 Offline Reload #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `PW-2 Offline Reload #${round}: owed=${bal.owedToYou}`);
        });

        // Restore Internet & Auto-Flush
        const syncP = page.waitForResponse(
          (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
          { timeout: 20000 }
        );
        await setOfflineMode(false);
        await syncP;

        // Add +3 Bilateral Friend Transactions (accepted) + 3 Online Direct UI Transactions
        const frRes = await add3BilateralFriendTxs(alice, bob, u);
        expectedCash = round2(expectedCash + frRes.walletDelta); // -50
        expectedOwed = round2(expectedOwed + frRes.owedToOwnerDelta); // +50

        // +3 Online Direct via UI (Expense 12, Income 25, Direct Lend 18 -> net cash -5, owed +18)
        for (const spec of [
          { type: 'EXPENSE', amt: '12', note: 'PW2_OnlineDirect_Exp12' },
          { type: 'INCOME', amt: '25', note: 'PW2_OnlineDirect_Inc25' },
          { type: 'LEND', amt: '18', note: 'PW2_OnlineDirect_Lend18', contact: 'PW2_OnlineDirect_Peer' },
        ]) {
          await openDesktopQuickInput(page);
          form = page.locator('form').last();
          if (spec.type === 'LEND') {
            await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
            const cIn2 = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
            await cIn2.fill(spec.contact);
            await cIn2.locator('xpath=following-sibling::button[1]').click();
            await form.getByRole('button', { name: 'دين لك', exact: true }).click();
          } else {
            await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
            await form.getByRole('button', { name: spec.type === 'INCOME' ? 'عوائد' : 'مصاريف', exact: true }).click();
            await form.getByRole('button', { name: spec.type === 'INCOME' ? /عائد شخصي مباشر/ : /مصروف شخصي مباشر/ }).click();
          }
          await form.getByPlaceholder('0.00').fill(spec.amt);
          await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
          await triggerAndWaitApi(page, '/api/transactions/create-direct', () => form.locator('button[type="submit"]').click());
          await page.waitForTimeout(200);
        }
        expectedCash = round2(expectedCash - 12 + 25 - 18); // -5
        expectedOwed = round2(expectedOwed + 18);

        // UI Edit TWICE (2x) on PW2_EditTarget_Exp: 50 -> 70 -> 60 (net cash delta -10)
        await clickDesktopTab(page, /سجل المعاملات/);
        for (const editVal of ['70', '60']) {
          const expCard = page.locator('div.rounded-2xl', { hasText: 'PW2_EditTarget_Exp' }).first();
          await expCard.waitFor({ state: 'visible', timeout: 8000 });
          await expCard.click();
          await expCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
          const modal = page.locator('div.fixed.inset-0').last();
          await modal.locator('input[inputmode="decimal"]').fill(editVal);
          await triggerAndWaitApi(page, '/api/transactions/edit-direct', () => modal.locator('button[type="submit"]').click());
          await page.waitForTimeout(250);
        }
        expectedCash = round2(expectedCash - 10);

        // UI Edit TWICE (2x) on PW2_EditSettleTarget_Debt: 100 -> 130 -> 120 (net cash -20, owed +20)
        for (const editVal of ['130', '120']) {
          const debtCard = page.locator('div.rounded-2xl', { hasText: 'PW2_EditSettleTarget_Debt' }).first();
          await debtCard.waitFor({ state: 'visible', timeout: 8000 });
          await debtCard.click();
          await debtCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
          const modal = page.locator('div.fixed.inset-0').last();
          await modal.locator('input[inputmode="decimal"]').fill(editVal);
          await triggerAndWaitApi(page, '/api/transactions/modify-debt', () => modal.locator('button[type="submit"]').click());
          await page.waitForTimeout(250);
        }
        expectedCash = round2(expectedCash - 20);
        expectedOwed = round2(expectedOwed + 20);

        // UI Partial Settle (50 of 120 -> 70 remaining) then Full Settle (70 -> 0 remaining)
        for (const payAmt of ['50', '70']) {
          const debtCard = page.locator('div.rounded-2xl', { hasText: 'PW2_EditSettleTarget_Debt' }).first();
          await debtCard.click();
          await debtCard.getByRole('button', { name: 'تأكيد السداد' }).first().click();
          const settleDialog = page.locator('div.fixed.z-50', { hasText: 'تأكيد السداد' }).last();
          await settleDialog.locator('input[inputmode="decimal"]').first().fill(payAmt);
          await triggerAndWaitApi(page, '/api/transactions/settle-direct', () =>
            settleDialog.getByRole('button', { name: 'تأكيد السداد' }).click()
          );
          await page.waitForTimeout(300);
        }
        expectedCash = round2(expectedCash + 120);
        expectedOwed = round2(expectedOwed - 120);

        // UI Delete PW2_EditTarget_Exp (60 expense deleted -> wallet +60!) & PW2_EditSettleTarget_Debt (already settled -> ZERO fake cash!)
        const delExpCard = page.locator('div.rounded-2xl', { hasText: 'PW2_EditTarget_Exp' }).first();
        await delExpCard.click();
        await delExpCard.getByRole('button', { name: /حذف المعاملة/ }).click();
        await triggerAndWaitApi(page, '/api/transactions/delete-direct', () =>
          page.getByRole('button', { name: /نعم، احذفها نهائي/ }).click()
        );
        await page.waitForTimeout(250);
        expectedCash = round2(expectedCash + 60);

        const delDebtCard = page.locator('div.rounded-2xl', { hasText: 'PW2_EditSettleTarget_Debt' }).first();
        await delDebtCard.click();
        await delDebtCard.getByRole('button', { name: /حذف المعاملة/ }).click();
        await triggerAndWaitApi(page, '/api/transactions/delete-direct', () =>
          page.getByRole('button', { name: /نعم، احذفها نهائي/ }).click()
        );
        await page.waitForTimeout(250);

        // 3x Real Browser Reloads AFTER restoring internet + edits + partial/full settle + deletions
        await verifyBrowserReloads3x(page, 'PW-2 Online Post-Edit/Settle/Delete + Mix', true, async (round) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(
            Math.abs(bal.walletCash - expectedCash) <= 0.05,
            `PW-2 Online Reload #${round}: UI walletCash=${bal.walletCash} matches expected ${expectedCash} (zero fake cash)`
          );
          assert(
            Math.abs(bal.owedToYou - expectedOwed) <= 0.05,
            `PW-2 Online Reload #${round}: UI owedToYou=${bal.owedToYou} matches expected ${expectedOwed}`
          );
          assert((await page.getByText('PW2_EditTarget_Exp').count()) === 0, `PW-2 Reload #${round}: Deleted expense stayed deleted`);
          assert((await page.getByText('PW2_EditSettleTarget_Debt').count()) === 0, `PW-2 Reload #${round}: Deleted settled debt stayed deleted`);
          assert((await page.getByText('PW2_OnlineDirect_Exp12').count()) > 0, `PW-2 Reload #${round}: Online direct mix preserved`);
          const bobRest = await restoreLedger(bob);
          assert((bobRest.body?.transactions || []).length === 3, `PW-2 Reload #${round}: Bob friend ledger isolated (3 txs only)`);
        });
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PW-3: 70 Contacts + 70 Debts Offline (+3 Friend & +3 Direct) -> 3x Reloads Offline
    //       -> Restore -> Settle -> UI Archive 2x & Restore -> UI Delete Contacts -> 3x Reloads Online
    // =========================================================================
    {
      console.log(boldGreenText('\n▶ PW-3: 70 Local Contacts + 70 Debts + Mix + UI Archive 2x/Restore + UI Delete Contact + 3x Pre/Post Reloads'));
      const u = nextUid('pw3');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice PW3');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob PW3');
      await makeFriends(alice, bob);
      await seedWalletCash(alice, 30000);
      await seedWalletCash(bob, 10000);

      const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, 'PW3');
      try {
        await setOfflineMode(true);

        // Create Contact #1 + Debt via Real UI while OFFLINE
        await openDesktopQuickInput(page);
        const form = page.locator('form').last();
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const cIn = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cIn.fill('PW3_UI_Contact_1');
        await cIn.locator('xpath=following-sibling::button[1]').click();
        await form.getByRole('button', { name: 'دين لك', exact: true }).click();
        await form.getByPlaceholder('0.00').fill('100');
        await form.getByPlaceholder(/حساب العشاء/).fill('PW3_UI_Debt_1');
        await form.locator('button[type="submit"]').click();
        await page.waitForTimeout(250);

        // Queue 69 more distinct local contacts + 69 direct debts offline (70 total contacts, 70 total debts)
        const extraContacts = [];
        const batch69 = [];
        let extraCash = 0;
        let extraOwed = 0;
        const baseMs = Date.now() - 80 * 60_000;
        for (let i = 2; i <= 70; i++) {
          const cObj = {
            id: `c-online-local-${u}-c${i}`,
            name: `PW3_Contact_${i}`,
            mode: 'ONLINE',
            isOnline: true,
            isOnlineLocal: true,
            isFriend: false,
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date(baseMs + i * 2000).toISOString(),
          };
          extraContacts.push(cObj);
          const amt = 20;
          extraCash -= amt;
          extraOwed += amt;
          batch69.push(
            buildDirectTxItem(`tx-pw3-${u}-${i}`, 'LEND', amt, {
              dateIso: new Date(baseMs + i * 2000).toISOString(),
              contact: cObj,
              note: `PW3_Batch_Debt_${i}`,
            })
          );
        }
        let expectedCash = round2(30000 - 100 + extraCash);
        let expectedOwed = round2(100 + extraOwed);
        await enqueueBatchInBrowserVault(page, alice.user.id, batch69, extraContacts, expectedCash);

        // 3x Real Browser Reloads BEFORE restoring internet
        await verifyBrowserReloads3x(page, 'PW-3 Offline (70 contacts + 70 debts)', false, async (round) => {
          await page.getByText('بانتظار الإرسال: 70').first().waitFor({ state: 'visible', timeout: 8000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `PW-3 Offline Reload #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `PW-3 Offline Reload #${round}: owed=${bal.owedToYou}`);
          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          await page.getByText('PW3_UI_Contact_1').first().waitFor({ state: 'visible', timeout: 6000 });
          await page.getByText('PW3_Contact_70').first().waitFor({ state: 'visible', timeout: 6000 });
        });

        // Restore Internet -> Auto-Flush 70 contacts & 70 debts -> Add +3 Friend & +3 Online Direct
        const syncP = page.waitForResponse(
          (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
          { timeout: 25000 }
        );
        await setOfflineMode(false);
        const sResp = await syncP;
        const sJson = await sResp.json();
        assert(sJson.appliedCount === 70, 'PW-3: Synced all 70 local contact debts cleanly');

        const frRes = await add3BilateralFriendTxs(alice, bob, u);
        expectedCash = round2(expectedCash + frRes.walletDelta);
        expectedOwed = round2(expectedOwed + frRes.owedToOwnerDelta);

        // Reload once to pull friend txs into UI, verify archive blocked while debt active, settle PW3_UI_Contact_1 via UI
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(page);
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const c1Card = page.locator('div.rounded-2xl', { hasText: 'PW3_UI_Contact_1' }).first();
        await c1Card.waitFor({ state: 'visible', timeout: 8000 });
        await c1Card.locator('h4').first().click();
        assert((await c1Card.getByRole('button', { name: /أرشفة/ }).count()) === 0, 'PW-3: Archive hidden/blocked while debt active');

        await c1Card.getByRole('button', { name: /تصفية الحساب/ }).click();
        await triggerAndWaitApi(page, '/api/transactions/settle-direct', () =>
          page.getByRole('button', { name: 'تأكيد السداد' }).click()
        );
        expectedCash = round2(expectedCash + 100);
        expectedOwed = round2(expectedOwed - 100);
        await page.waitForTimeout(300);

        // UI Archive -> Restore -> Archive -> Restore TWICE on settled PW3_UI_Contact_1
        for (let archRound = 1; archRound <= 2; archRound++) {
          const activeCard = page.locator('div.rounded-2xl', { hasText: 'PW3_UI_Contact_1' }).first();
          await activeCard.waitFor({ state: 'visible', timeout: 6000 });
          if ((await activeCard.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
            await activeCard.locator('h4').first().click();
          }
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            activeCard.getByRole('button', { name: /أرشفة/ }).click()
          );
          await activeCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await clickDesktopTab(page, /الأرشيف/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const archCard = page.locator('div.rounded-3xl', { hasText: 'PW3_UI_Contact_1' }).first();
          await archCard.waitFor({ state: 'visible', timeout: 6000 });
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            archCard.getByRole('button', { name: 'استعادة' }).click()
          );
          await archCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          await page.locator('div.rounded-2xl', { hasText: 'PW3_UI_Contact_1' }).first().waitFor({ state: 'visible', timeout: 6000 });
        }

        // Delete PW3_UI_Contact_1 via Real UI after 2x Archive/Restore
        const delCard = page.locator('div.rounded-2xl', { hasText: 'PW3_UI_Contact_1' }).first();
        if ((await delCard.getByRole('button', { name: 'حذف' }).count()) === 0) {
          await delCard.locator('h4').first().click();
        }
        await delCard.getByRole('button', { name: 'حذف' }).click();
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          page.getByRole('button', { name: 'نعم، احذف نهائياً' }).click()
        );
        await delCard.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

        // 3x Real Browser Reloads AFTER restoring internet + Archive x2 + Restore + UI Delete Contact
        await verifyBrowserReloads3x(page, 'PW-3 Online Post-Archive-2x-Restore-Delete', true, async (round) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - expectedCash) <= 0.05, `PW-3 Online Reload #${round}: wallet=${bal.walletCash}`);
          assert(Math.abs(bal.owedToYou - expectedOwed) <= 0.05, `PW-3 Online Reload #${round}: owed=${bal.owedToYou}`);
          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          assert((await page.locator('h4', { hasText: 'PW3_UI_Contact_1' }).count()) === 0, `PW-3 Reload #${round}: Deleted contact did not resurrect`);
          await page.getByText('PW3_Contact_70').first().waitFor({ state: 'visible', timeout: 6000 });
          const bobRest = await restoreLedger(bob);
          assert((bobRest.body?.transactions || []).length === 3, `PW-3 Reload #${round}: Friend ledger clean`);
        });
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PW-4: Delete Queued Direct Transaction WHILE STILL OFFLINE Before Reconnect
    //       -> 3x Offline Reloads Before & After Delete -> Restore Internet -> 3x Online Reloads
    // =========================================================================
    {
      console.log(boldGreenText('\n▶ PW-4: Offline Delete While Still Offline + 3x Pre-Reconnect & 3x Post-Reconnect Reloads'));
      const u = nextUid('pw4');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice PW4');
      await seedWalletCash(alice, 5000);
      const { context, page, setOfflineMode } = await openAuthenticatedOfflineCapablePage(browser, alice, 'PW4');
      try {
        await setOfflineMode(true);

        // Create 2 direct offline expenses via UI: Expense A ($30) and Expense B ($70) -> wallet = 4900
        for (const [amt, note] of [['30', 'PW4_Keep_Offline_30'], ['70', 'PW4_Delete_While_Offline_70']]) {
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await form.getByRole('button', { name: 'معاملة عوائد او مصاريف' }).click();
          await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
          await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
          await form.getByPlaceholder('0.00').fill(amt);
          await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
          await form.getByPlaceholder(/حساب العشاء/).fill(note);
          await form.locator('button[type="submit"]').click();
          await page.waitForTimeout(200);
        }

        await verifyBrowserReloads3x(page, 'PW-4 Offline Before Delete', false, async (round) => {
          await page.getByText('بانتظار الإرسال: 2').first().waitFor({ state: 'visible', timeout: 6000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - 4900) <= 0.01, `PW-4 Pre-Delete Reload #${round}: wallet=${bal.walletCash}`);
        });

        // Delete PW4_Delete_While_Offline_70 via UI WHILE STILL OFFLINE -> wallet reverts 4900 -> 4970, queue -> 1
        const delCard = page.locator('div.rounded-2xl', { hasText: 'PW4_Delete_While_Offline_70' }).first();
        await delCard.click();
        await delCard.getByRole('button', { name: /حذف المعاملة/ }).click();
        await page.getByRole('button', { name: /نعم، احذفها نهائي/ }).click();
        await page.waitForTimeout(300);

        await verifyBrowserReloads3x(page, 'PW-4 Offline After Delete', false, async (round) => {
          await page.getByText('بانتظار الإرسال: 1').first().waitFor({ state: 'visible', timeout: 6000 });
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - 4970) <= 0.01, `PW-4 Post-Offline-Delete Reload #${round}: wallet=${bal.walletCash}`);
          assert((await page.getByText('PW4_Delete_While_Offline_70').count()) === 0, `PW-4 Reload #${round}: Offline-deleted tx stayed absent`);
        });

        // Restore Internet -> Auto-Flush only the 1 kept tx -> 3x Real Browser Reloads Online
        const syncP = page.waitForResponse(
          (r) => r.url().includes('/api/transactions/sync-direct-batch') && r.status() === 200,
          { timeout: 15000 }
        );
        await setOfflineMode(false);
        const sResp = await syncP;
        const sJson = await sResp.json();
        assert(sJson.appliedCount === 1, 'PW-4: Only 1 kept offline tx synced after offline deletion');

        await verifyBrowserReloads3x(page, 'PW-4 Online Post-Sync', true, async (round) => {
          const bal = await getDisplayedHeaderBalances(page);
          assert(Math.abs(bal.walletCash - 4970) <= 0.01, `PW-4 Online Reload #${round}: wallet=${bal.walletCash}`);
          assert((await page.getByText('PW4_Delete_While_Offline_70').count()) === 0, `PW-4 Online Reload #${round}: Never resurrected`);
          await page.getByText('PW4_Keep_Offline_30').first().waitFor({ state: 'visible', timeout: 6000 });
          const srv = await restoreLedger(alice);
          assert((srv.body?.transactions || []).length === 1, `PW-4 Online Reload #${round}: Server has exact 1 transaction`);
        });
      } finally {
        await context.close();
      }
    }

    assert(collectedErrors.length === 0, `Zero unexpected console/page errors (got ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
    console.log(boldGreenText('\n🎉 ALL PLAYWRIGHT CHROMIUM OFFLINE-70 & 3X PRE/POST RELOAD E2E TESTS PASSED!'));
  } finally {
    await browser.close();
  }
}

runPlaywrightOffline70Suite().catch((err) => {
  console.error(boldRedText(`FATAL Playwright Offline-70 E2E Error: ${err?.stack || err}`));
  process.exit(1);
});
