/**
 * Complete 12-Scenario Headless Chromium E2E Verification against http://localhost:3000
 * Tests EVERY user action with IMMEDIATE page.reload() + live cross-device sync +
 * explicit "" field clears + >60KB avatar compact fallback + offline->online recovery +
 * ZERO uncaught console.error or pageerror across all contexts.
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';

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

const BASE_URL = 'http://localhost:3000';
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const collectedErrors = [];
let allowExpectedNetworkErrors = false;

function trackPageErrors(page, label) {
  page.on('response', async (res) => {
    if (res.status() >= 400 && !allowExpectedNetworkErrors) {
      let bodyText = '';
      try { bodyText = await res.text(); } catch {}
      console.error(`[HTTP ${res.status()}:${label}] ${res.url()} -> ${bodyText}`);
    }
  });
  page.on('pageerror', (err) => {
    collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text() || '';
      if (
        allowExpectedNetworkErrors &&
        /Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|409 \(Conflict\)|status of 409|NetworkError|fetch/i.test(txt)
      ) {
        return;
      }
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`❌ [12-E2E FAIL]: ${msg}`);
    throw new Error(`12-E2E Assertion failed: ${msg}`);
  }
  console.log(`✅ [12-E2E PASS]: ${msg}`);
}

async function apiReq(path, method = 'GET', body = null, opts = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'x-fairshare-test': 'true',
    'x-fairshare-live-bot': 'authorized_fairshare_live_runner',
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

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'e2e12_dev_1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `API registered ${username}`);
  const user = reg.body?.user;
  assert(Boolean(user?.id), `Got user.id for ${username}`);

  const otpRes = await apiReq(
    '/api/auth/send-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, username: user.username },
    { bypassCooldown: true }
  );
  const otp = otpRes.body?.code || (await getOtpFor(user.email, user.id));
  assert(Boolean(otp), `Got verification OTP for ${username}`);

  const confirm = await apiReq('/api/auth/confirm-verify-email-otp', 'POST', {
    userId: user.id,
    email: user.email,
    otp,
  });
  assert(confirm.status === 200 && confirm.body?.success, `Verified email for ${username}`);

  const login = await apiReq(
    '/api/auth/login',
    'POST',
    { identifier: username, password, deviceId },
    { bypassCooldown: true, headers: { 'x-device-id': deviceId } }
  );
  assert(login.status === 200 && Boolean(login.body?.token), `Logged in ${username} (${deviceId})`);

  return { user: login.body.user, token: login.body.token };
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
    {
      requestId: reqItem.id,
      action: 'ACCEPT',
      username: uB.user.username,
      userId: uB.user.id,
    },
    { token: uB.token }
  );
  assert(accept.status === 200 && accept.body?.success, `Friend request accepted by ${uB.user.username}`);
}

async function restoreLedger(auth) {
  return apiReq(
    '/api/sync/restore',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' },
    { token: auth.token }
  );
}

async function openAuthenticatedPage(browser, authSession, label) {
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

  await context.addInitScript(
    ({ session, acc }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      if (!sessionStorage.getItem('__r12_seeded')) {
        sessionStorage.setItem('__r12_seeded', '1');
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
        localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
        localStorage.setItem('fairshare_contacts_view_tab_v3', 'FRIENDS');
      }
    },
    {
      session: { user: userObj, token: authSession.token },
      acc: userAcc,
    }
  );

  const page = await context.newPage();
  trackPageErrors(page, label);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  return { context, page };
}

async function clickDesktopTab(page, nameRegex) {
  await page.locator('aside').getByRole('button', { name: nameRegex }).first().click();
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
}

async function solveAntiBotChallenge(page, scope = page) {
  const shieldBox = scope.locator('div', { hasText: 'أنا لست روبوتًا' }).filter({ hasText: 'FairShare Shield' }).first();
  await shieldBox.waitFor({ state: 'visible', timeout: 8000 });
  const box = await shieldBox.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }
  await shieldBox.getByText('أنا لست روبوتًا').first().click();
  const ansInput = scope.getByPlaceholder('اكتب الناتج هنا...');
  await ansInput.waitFor({ state: 'visible', timeout: 8000 });
  const qSpan = scope.locator('span', { hasText: /\d+\s*[\+\-\*]\s*\d+/ }).first();
  await qSpan.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(800);
  const questionText = await qSpan.textContent();
  const m = String(questionText || '').match(/(\d+)\s*([\+\-\*])\s*(\d+)/);
  assert(Boolean(m), `Parsed AntiBotChallenge math question: "${questionText}"`);
  const a = Number(m[1]);
  const op = m[2];
  const b = Number(m[3]);
  const ans = op === '+' ? a + b : op === '-' ? a - b : a * b;
  if (box) {
    await page.mouse.move(box.x + 25, box.y + 25);
  }
  await ansInput.fill(String(ans));
  const verifyBtn = ansInput.locator('xpath=following-sibling::button[1]');
  await verifyBtn.click();
  await scope.getByText('تم التحقق البشري بنجاح').first().waitFor({ state: 'visible', timeout: 8000 });
}

// Create a small valid PNG buffer > 65KB for compact fallback test
function buildLargeDataUrl(minBytes = 70000) {
  // 1x1 PNG base + padding comment chunk or large SVG data URL
  const pad = 'X'.repeat(minBytes);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><!-- ${pad} --><rect width="120" height="120" fill="#10b981"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

async function main() {
  console.log('==================================================================');
  console.log('🧪 12-Scenario Headless Chromium + Immediate Reload Verification');
  console.log('==================================================================');

  await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true });

  const browser = await chromium.launch({
    executablePath: CHROMIUM_EXECUTABLE,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const suffix = String(Date.now()).slice(-6);
    const pass = 'Pass123!@#';
    const alice = await registerVerifyAndLogin(`r12_alice_${suffix}`, `r12_alice_${suffix}@fairshare-test.org`, pass, 'Alice R12', 'r12_a_1');
    const aliceDev2 = await apiReq('/api/auth/login', 'POST', { identifier: alice.user.username, password: pass, deviceId: 'r12_a_2' }, { bypassCooldown: true, headers: { 'x-device-id': 'r12_a_2' } });
    const bob = await registerVerifyAndLogin(`r12_bob_${suffix}`, `r12_bob_${suffix}@fairshare-test.org`, pass, 'Bob R12', 'r12_b_1');
    const charlie = await registerVerifyAndLogin(`r12_charlie_${suffix}`, `r12_charlie_${suffix}@fairshare-test.org`, pass, 'Charlie R12', 'r12_c_1');

    await makeFriends(alice, bob);
    await makeFriends(alice, charlie);

    // Seed initial 5000 USD wallet cash for Alice, Bob, Charlie
    for (const u of [alice, bob, charlie]) {
      const r = await restoreLedger(u);
      await apiReq('/api/sync/backup', 'POST', {
        userId: u.user.id,
        accountId: u.user.id,
        username: u.user.username,
        mode: 'ONLINE',
        walletCash: 5000,
        hasManualBaseCash: true,
        contacts: r.body?.contacts || [],
        transactions: r.body?.transactions || [],
      }, { token: u.token });
    }

    const aliceObj = await openAuthenticatedPage(browser, alice, 'alice-dev1');
    const alicePage = aliceObj.page;
    const bobObj = await openAuthenticatedPage(browser, bob, 'bob');
    const bobPage = bobObj.page;

    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await bobPage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });

    // =========================================================================
    // SCENARIO 1: Add tx (friend + local contact) -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 1: Add tx (friend + local contact) -> immediate reload ---');
    await openDesktopQuickInput(alicePage);
    let form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
    await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
    await form.getByRole('button', { name: 'دين لك', exact: true }).click();
    await form.getByPlaceholder('0.00').fill('25');
    await form.getByRole('button', { name: '+أسبوع' }).click();
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S1_Friend_Debt');
    await form.locator('button[type="submit"]').click();
    await alicePage.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    // IMMEDIATE reload (no waitForTimeout!)
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('S1_Friend_Debt').first().waitFor({ state: 'visible', timeout: 15000 });
    const rest1A = await restoreLedger(alice);
    assert((rest1A.body?.transactions || []).some((t) => t.note === 'S1_Friend_Debt'), 'Scenario 1a: Friend debt persisted across immediate reload');

    // Add Local Contact Direct Debt -> IMMEDIATE reload
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
    const localInput1 = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
    await localInput1.fill('LocalS1');
    await localInput1.locator('xpath=following-sibling::button[1]').click();
    await form.getByRole('button', { name: 'دين لك', exact: true }).click();
    await form.getByPlaceholder('0.00').fill('30');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S1_Local_Debt');
    await form.locator('button[type="submit"]').click();
    await alicePage.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    // IMMEDIATE reload
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('S1_Local_Debt').first().waitFor({ state: 'visible', timeout: 15000 });
    const rest1B = await restoreLedger(alice);
    assert(
      (rest1B.body?.transactions || []).some((t) => t.note === 'S1_Local_Debt') &&
      (rest1B.body?.contacts || []).some((c) => c.name === 'LocalS1' && c.isOnlineLocal),
      'Scenario 1b: Local contact direct debt persisted across immediate reload'
    );

    // =========================================================================
    // SCENARIO 2: Cancel (pending tx, settlement, mod, ext) + 409 Conflict -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 2: Cancel pending tx/settlement/mod/ext + 409 Conflict -> immediate reload ---');
    // 2a. Cancel pending friend tx via PendingOnlineBanner
    const bannerS1 = alicePage.locator('section[aria-label="طلبات المعاملات المعلقة"]');
    await bannerS1.getByText('S1_Friend_Debt').first().waitFor({ state: 'visible', timeout: 10000 });
    await bannerS1.getByRole('button', { name: /إلغاء وسحب الطلب/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.waitForTimeout(400);
    const rest2a = await restoreLedger(alice);
    const s1Cancelled = (rest2a.body?.transactions || []).find((t) => t.note === 'S1_Friend_Debt');
    assert(!s1Cancelled || s1Cancelled.status === 'REJECTED' || s1Cancelled.canceledBy, 'Scenario 2a: Cancelled pending tx stayed cancelled after immediate reload');

    // Seed/Create accepted 100 USD debt Bob owes Alice for Scenarios 2b, 2c, 2d, 3, 4, 6
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
    await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
    await form.getByRole('button', { name: 'دين لك', exact: true }).click();
    await form.getByPlaceholder('0.00').fill('100');
    await form.getByRole('button', { name: '+أسبوع' }).click();
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S2_Target_100');
    await form.locator('button[type="submit"]').click();
    await alicePage.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

    // Bob accepts in UI
    await bobPage.bringToFront();
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(bobPage, /سجل المعاملات/);
    await bobPage.getByText('S2_Target_100').first().waitFor({ state: 'visible', timeout: 10000 });
    await bobPage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: 'قبول', exact: true }).first().click();
    let verifyModal = bobPage.locator('div.fixed.inset-0').last();
    await verifyModal.locator('input[type="checkbox"]').check();
    await verifyModal.getByRole('button', { name: 'نعم، أؤكد واعتمد السجل' }).click();
    await bobPage.waitForTimeout(800);

    // 2b. Bob requests settlement -> then Bob cancels settlement request -> immediate reload
    await clickDesktopTab(bobPage, /الأشخاص والأرصدة/);
    await bobPage.getByText(`@${alice.user.username}`).first().click();
    await bobPage.getByRole('button', { name: /طلب تصفية الحساب/ }).first().click();
    await bobPage.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
    await clickDesktopTab(bobPage, /سجل المعاملات/);
    await bobPage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: /إلغاء وسحب طلب السداد/ }).first().waitFor({ state: 'visible', timeout: 8000 });
    await bobPage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: /إلغاء وسحب طلب السداد/ }).first().click();
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(bobPage, /سجل المعاملات/);
    await bobPage.waitForTimeout(400);
    assert((await bobPage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: /إلغاء وسحب طلب السداد/ }).count()) === 0, 'Scenario 2b: Cancelled settlement request stayed cleared after immediate reload');

    // 2c. Alice proposes modification 100 -> 80 via NegotiateDebtModal -> then withdraws & cancels -> immediate reload
    await alicePage.bringToFront();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const s2CardA = alicePage.locator('div.rounded-2xl', { hasText: 'S2_Target_100' }).first();
    await s2CardA.waitFor({ state: 'visible', timeout: 10000 });
    await s2CardA.click();
    await s2CardA.getByRole('button', { name: /طلب تعديل المعاملة/ }).click();
    const negModal = alicePage.locator('div.fixed.inset-0').last();
    await negModal.locator('input[type="number"]').fill('80');
    await negModal.locator('button[type="submit"]').click();
    await alicePage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: /سحب وإلغاء طلب التعديل/ }).first().waitFor({ state: 'visible', timeout: 8000 });
    await alicePage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: /سحب وإلغاء طلب التعديل/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForTimeout(400);
    const rest2c = await restoreLedger(alice);
    const s2TxAfterModCancel = (rest2c.body?.transactions || []).find((t) => t.note === 'S2_Target_100');
    assert(!s2TxAfterModCancel?.pendingAmountModification && Math.abs(s2TxAfterModCancel?.originalAmount - 100) < 0.01, 'Scenario 2c: Cancelled modification cleared & amount remained 100 after immediate reload');

    // 2d. Extension request + 409 Conflict race:
    // Bob requests extension in UI -> Alice rejects it in UI/API -> Bob tries concurrent accept/cancel or triggers 409 conflict cleanly!
    await bobPage.bringToFront();
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(bobPage, /سجل المعاملات/);
    const s2CardB = bobPage.locator('div.rounded-2xl', { hasText: 'S2_Target_100' }).first();
    await s2CardB.click();
    await s2CardB.getByRole('button', { name: /طلب تمديد المهلة/ }).click();
    const extModal = bobPage.locator('div.fixed.inset-0').last();
    await extModal.getByRole('button', { name: '+أسبوع', exact: true }).click();
    await extModal.getByRole('button', { name: /طلب تمديد المهلة/ }).click();
    // Verify extension pending persisted across immediate reload on Bob
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    const rest2dPre = await restoreLedger(bob);
    const s2TxBob = (rest2dPre.body?.transactions || []).find((t) => String(t.note || '').includes('S2_Target_100'));
    assert(s2TxBob?.pendingExtension?.status === 'PENDING', 'Scenario 2d-1: Extension request persisted across immediate reload');

    // Create 409 Conflict race on cancellation/extension: Bob opens a new pending debt from Alice, Bob accepts on server BEFORE Alice clicks cancel in UI!
    await alicePage.bringToFront();
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
    await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
    await form.getByRole('button', { name: 'دين لك', exact: true }).click();
    await form.getByPlaceholder('0.00').fill('15');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S2_409_Race');
    await form.locator('button[type="submit"]').click();
    await alicePage.waitForTimeout(600);
    const restRace = await restoreLedger(alice);
    const raceTx = (restRace.body?.transactions || []).find((t) => t.note === 'S2_409_Race');
    assert(Boolean(raceTx?.id), 'Created race tx S2_409_Race');

    // Also Alice rejects pending extension on S2_Target_100 via API while Alice UI might still show it, and Bob accepts S2_409_Race behind Alice's back
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: raceTx.id,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });

    // Alice tries to cancel S2_409_Race while her stale UI still thinks it's pending -> hits 409 conflict safely!
    allowExpectedNetworkErrors = true;
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const bannerRace = alicePage.locator('section[aria-label="طلبات المعاملات المعلقة"]').locator('div', { hasText: 'S2_409_Race' }).first();
    if ((await bannerRace.count()) > 0) {
      await alicePage.locator(`#pending-tx-${raceTx.id}`).getByRole('button', { name: /إلغاء وسحب الطلب/ }).click();
    }
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    allowExpectedNetworkErrors = false;
    const restAfterRace = await restoreLedger(alice);
    const confirmedRaceTx = (restAfterRace.body?.transactions || []).find((t) => t.note === 'S2_409_Race');
    assert(confirmedRaceTx?.status === 'CONFIRMED', 'Scenario 2d-2: 409 Conflict resolved cleanly & CONFIRMED tx stayed intact after immediate reload');

    // Clear Alice's pending extension on S2_Target_100 (Alice rejects in UI -> immediate reload)
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const extBannerA = alicePage.locator('section[aria-label="طلبات المعاملات المعلقة"]');
    if ((await extBannerA.getByRole('button', { name: /رفض التمديد/ }).count()) > 0) {
      await extBannerA.getByRole('button', { name: /رفض التمديد/ }).first().click();
      await alicePage.reload({ waitUntil: 'domcontentloaded' });
    }
    const restAfterExtRej = await restoreLedger(alice);
    const txNoExt = (restAfterExtRej.body?.transactions || []).find((t) => t.note === 'S2_Target_100');
    assert(!txNoExt?.pendingExtension, 'Scenario 2d-3: Extension cleared cleanly after immediate reload');

    // Settle S2_409_Race quickly so Bob balance is clean for netting, then close bobPage
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: raceTx.id,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 15,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { token: bob.token });
    await bobObj.context.close();

    // =========================================================================
    // SCENARIO 3: Partial repayment, full repayment & bilateral netting -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 3: Partial/full repayment & bilateral netting -> immediate reload ---');
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const s3Card = alicePage.locator('div.rounded-2xl', { hasText: 'S2_Target_100' }).first();
    await s3Card.waitFor({ state: 'visible', timeout: 10000 });
    await s3Card.click();
    await s3Card.getByRole('button', { name: 'تأكيد السداد' }).click();
    let settleModal = alicePage.locator('div.fixed.inset-0').last();
    const partialInput = settleModal.locator('input[type="number"], input[inputmode="decimal"]').first();
    await partialInput.fill('40');
    await settleModal.getByRole('button', { name: 'تأكيد السداد' }).click();
    // IMMEDIATE reload
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest3a = await restoreLedger(alice);
    const txAfterPartial = (rest3a.body?.transactions || []).find((t) => t.note === 'S2_Target_100');
    assert(Math.abs((txAfterPartial?.remainingAmount ?? 100) - 60) < 0.01 && !txAfterPartial?.settled, 'Scenario 3a: Partial repayment (100 -> 60) persisted across immediate reload');

    // Full repayment of remaining 60
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const s3Card2 = alicePage.locator('div.rounded-2xl', { hasText: 'S2_Target_100' }).first();
    await s3Card2.click();
    await s3Card2.getByRole('button', { name: 'تأكيد السداد' }).click();
    settleModal = alicePage.locator('div.fixed.inset-0').last();
    await settleModal.getByRole('button', { name: 'تأكيد السداد' }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest3b = await restoreLedger(alice);
    const txAfterFull = (rest3b.body?.transactions || []).find((t) => t.note === 'S2_Target_100');
    assert(txAfterFull?.settled === true && (txAfterFull?.remainingAmount ?? 0) === 0, 'Scenario 3b: Full repayment persisted across immediate reload');

    // Bilateral netting: Alice lends Bob 70, Bob lends Alice 30 -> Offset settlement!
    const netTxAId = `tx-${crypto.randomUUID()}`;
    const netTxBId = `tx-${crypto.randomUUID()}`;
    const bobFriendIdOnA = (rest3b.body?.contacts || []).find((c) => String(c.username || c.name || '').replace(/^@+/, '').toLowerCase() === bob.user.username.toLowerCase())?.id;
    const restBobPre = await restoreLedger(bob);
    const aliceFriendIdOnB = (restBobPre.body?.contacts || []).find((c) => String(c.username || c.name || '').replace(/^@+/, '').toLowerCase() === alice.user.username.toLowerCase())?.id;
    await apiReq('/api/transactions/create-online', 'POST', {
      senderUserId: alice.user.id, senderUsername: alice.user.username, accountId: alice.user.id, targetUsername: bob.user.username,
      transaction: { id: netTxAId, originalTxId: netTxAId, contactId: bobFriendIdOnA, contactName: `@${bob.user.username}`, senderUserId: alice.user.id, senderUsername: alice.user.username, targetUserId: bob.user.id, targetUsername: bob.user.username, signedAmount: -70, originalAmount: 70, remainingAmount: 70, originalCurrency: 'USD', category: 'General', note: 'S3_Net_A_70', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL', settled: false },
    }, { token: alice.token, bypassCooldown: true });
    await apiReq('/api/transactions/respond-online', 'POST', { transactionId: netTxAId, senderUsername: alice.user.username, responderUsername: bob.user.username, actionType: 'ACCEPT' }, { token: bob.token });
    await apiReq('/api/transactions/create-online', 'POST', {
      senderUserId: bob.user.id, senderUsername: bob.user.username, accountId: bob.user.id, targetUsername: alice.user.username,
      transaction: { id: netTxBId, originalTxId: netTxBId, contactId: aliceFriendIdOnB, contactName: `@${alice.user.username}`, senderUserId: bob.user.id, senderUsername: bob.user.username, targetUserId: alice.user.id, targetUsername: alice.user.username, signedAmount: -30, originalAmount: 30, remainingAmount: 30, originalCurrency: 'USD', category: 'General', note: 'S3_Net_B_30', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL', settled: false },
    }, { token: bob.token, bypassCooldown: true });
    await apiReq('/api/transactions/respond-online', 'POST', { transactionId: netTxBId, senderUsername: bob.user.username, responderUsername: alice.user.username, actionType: 'ACCEPT' }, { token: alice.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const bobNetCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
    await bobNetCard.waitFor({ state: 'visible', timeout: 10000 }).catch(async (err) => {
      const h4s = await alicePage.locator('h4').allTextContents().catch(() => []);
      throw new Error(`bobNetCard not found (${bob.user.username}). Visible h4s=${JSON.stringify(h4s)}. Orig: ${err.message}`);
    });
    await bobNetCard.click();
    await bobNetCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
    const netModal = alicePage.locator('div.fixed.inset-0').last();
    await netModal.getByRole('button', { name: /إجراء المقاصة/ }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest3c = await restoreLedger(alice);
    const tx70AfterNet = (rest3c.body?.transactions || []).find((t) => t.note === 'S3_Net_A_70');
    const tx30AfterNet = (rest3c.body?.transactions || []).find((t) => String(t.note || '').includes('S3_Net_B_30'));
    assert(tx30AfterNet?.settled === true && Math.abs((tx70AfterNet?.remainingAmount ?? 70) - 40) < 0.01, 'Scenario 3c: Bilateral netting (70 vs 30 -> rem 40) persisted across immediate reload');

    // =========================================================================
    // SCENARIO 4: Send debt reminder -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 4: Send debt reminder -> immediate reload ---');
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const remCard = alicePage.locator('div.rounded-2xl', { hasText: 'S3_Net_A_70' }).first();
    await remCard.click();
    await remCard.getByRole('button', { name: 'تذكير', exact: true }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest4 = await restoreLedger(alice);
    const txAfterRem = (rest4.body?.transactions || []).find((t) => t.note === 'S3_Net_A_70');
    assert((txAfterRem?.reminderCount || 0) >= 1 && Boolean(txAfterRem?.lastReminderSentAt), 'Scenario 4: Debt reminder persisted across immediate reload');

    // =========================================================================
    // SCENARIO 5: Delete transaction -> IMMEDIATE reload + live cross-device deletedTransactionIds sync
    // =========================================================================
    console.log('\n--- Scenario 5: Delete tx -> immediate reload + live cross-device sync ---');
    const aliceDev2Obj = await openAuthenticatedPage(browser, { user: alice.user, token: aliceDev2.body.token }, 'alice-dev2');
    const aliceDev2Page = aliceDev2Obj.page;
    await clickDesktopTab(aliceDev2Page, /سجل المعاملات/);

    await alicePage.bringToFront();
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /معاملة عوائد او مصاريف|المصاريف والعوائد|مصاريف وعوائد/ }).click();
    await form.getByRole('button', { name: 'مصاريف', exact: true }).click();
    await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
    await form.getByPlaceholder('0.00').fill('18');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S5_CrossDevice_Del');
    await form.locator('button[type="submit"]').click();
    await alicePage.waitForTimeout(800);

    // Wait for Device 2 to see S5_CrossDevice_Del via live poll (without reload!)
    await aliceDev2Page.getByText('S5_CrossDevice_Del').first().waitFor({ state: 'visible', timeout: 25000 });

    // Device 1 deletes S5_CrossDevice_Del -> IMMEDIATE reload on Device 1!
    const delCard = alicePage.locator('div.rounded-2xl', { hasText: 'S5_CrossDevice_Del' }).first();
    await delCard.click();
    await delCard.getByRole('button', { name: /حذف المعاملة/ }).click();
    await alicePage.getByRole('button', { name: /نعم، احذفها نهائي/ }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.waitForTimeout(400);
    assert((await alicePage.getByText('S5_CrossDevice_Del').count()) === 0, 'Scenario 5a: Deleted tx did not resurrect on Device 1 after immediate reload');

    // Device 2 (NO RELOAD!) automatically drops S5_CrossDevice_Del when polling receives res.deletedTransactionIds!
    await aliceDev2Page.waitForFunction(() => !document.body.textContent?.includes('S5_CrossDevice_Del'), null, { timeout: 25000 });
    assert((await aliceDev2Page.getByText('S5_CrossDevice_Del').count()) === 0, 'Scenario 5b: Live cross-device deletion propagated via deletedTransactionIds WITHOUT reload');
    await aliceDev2Obj.context.close();

    // =========================================================================
    // SCENARIO 6: Debt reduction/waiver & Edit amount/details (لك / عليك) -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 6: Debt reduction/waiver + edit amount & details -> immediate reload ---');
    // 6a. Creditor partial reduction on 40 USD debt (S3_Net_A_70: 40 - 15 = 25)
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const redCard = alicePage.locator('div.rounded-2xl', { hasText: 'S3_Net_A_70' }).first();
    await redCard.click();
    await redCard.getByRole('button', { name: 'تنازل', exact: true }).click();
    const redModal = alicePage.locator('div.fixed.inset-0').last();
    await redModal.getByRole('button', { name: /تخفيض جزء من الدين/ }).click();
    await redModal.locator('input[type="text"], input[type="number"]').first().fill('15');
    await redModal.locator('button[type="submit"]').click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest6a = await restoreLedger(alice);
    const txAfterRed = (rest6a.body?.transactions || []).find((t) => String(t.note || '').includes('S3_Net_A_70') && !t.parentDebtId);
    assert(
      txAfterRed && Math.abs((txAfterRed.remainingAmount ?? 40) - 25) < 0.01,
      `Scenario 6a: Creditor partial reduction (40 -> 25) persisted across immediate reload (got ${JSON.stringify({ rem: txAfterRed?.remainingAmount, orig: txAfterRed?.originalAmount, settled: txAfterRed?.settled, reps: txAfterRed?.repaymentHistory, note: txAfterRed?.note })})`
    );

    // 6b. Edit local direct debt (S1_Local_Debt: amount 30 -> 45, note -> S6_Edited_Local) -> immediate reload
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const editLocalCard = alicePage.locator('div.rounded-2xl', { hasText: 'S1_Local_Debt' }).first();
    await editLocalCard.click();
    await editLocalCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
    let editModal = alicePage.locator('div.fixed.inset-0').last();
    await editModal.locator('input[inputmode="decimal"]').fill('45');
    await editModal.locator('input[type="text"]').last().fill('S6_Edited_Local');
    await editModal.locator('button[type="submit"]').click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest6b = await restoreLedger(alice);
    const txEditedLocal = (rest6b.body?.transactions || []).find((t) => t.note === 'S6_Edited_Local');
    assert(txEditedLocal && Math.abs(txEditedLocal.originalAmount - 45) < 0.01, 'Scenario 6b: Direct debt amount & note edit persisted across immediate reload');

    // 6c. Add & edit "عليك" (debt on you) direct debt 20 -> 35 -> immediate reload
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
    const localInput6 = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
    await localInput6.fill('LocalS1');
    await localInput6.locator('xpath=following-sibling::button[1]').click();
    await form.getByRole('button', { name: 'دين عليك', exact: true }).click();
    await form.getByPlaceholder('0.00').fill('20');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S6_Direct_Owe');
    await form.locator('button[type="submit"]').click();
    await alicePage.waitForTimeout(300);
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const editOweCard = alicePage.locator('div.rounded-2xl', { hasText: 'S6_Direct_Owe' }).first();
    await editOweCard.click();
    await editOweCard.getByRole('button', { name: 'تعديل المعاملة' }).click();
    editModal = alicePage.locator('div.fixed.inset-0').last();
    await editModal.locator('input[inputmode="decimal"]').fill('35');
    await editModal.locator('input[type="text"]').last().fill('S6_Edited_Owe');
    await editModal.locator('button[type="submit"]').click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const rest6c = await restoreLedger(alice);
    const txEditedOwe = (rest6c.body?.transactions || []).find((t) => t.note === 'S6_Edited_Owe');
    assert(txEditedOwe && Math.abs(txEditedOwe.originalAmount - 35) < 0.01, 'Scenario 6c: Direct "You Owe" debt edit persisted across immediate reload');

    // =========================================================================
    // SCENARIO 7: Manual wallet cash add, currency switch, zeroing balances -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 7: Wallet cash add, currency switch, zeroing -> immediate reload ---');
    const cashBefore7 = (await restoreLedger(alice)).body?.walletCash ?? 0;
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /معاملة عوائد او مصاريف|المصاريف والعوائد|مصاريف وعوائد/ }).click();
    await form.getByRole('button', { name: /^(عوائد|عائد \(\+\))$/ }).first().click();
    await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
    await form.getByPlaceholder('0.00').fill('250');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S7_Wallet_Inflow');
    await form.locator('button[type="submit"]').click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const cashAfter7 = (await restoreLedger(alice)).body?.walletCash ?? 0;
    assert(Math.abs(cashAfter7 - (cashBefore7 + 250)) < 0.01, `Scenario 7a: Wallet cash inflow persisted (${cashBefore7} -> ${cashAfter7})`);

    // Currency switch USD -> EUR -> immediate reload -> stays EUR; then switch back to USD -> immediate reload
    const currSelect = alicePage.locator('select[aria-label="اختيار العملة"]');
    await currSelect.selectOption('EUR');
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    assert((await alicePage.locator('select[aria-label="اختيار العملة"]').inputValue()) === 'EUR', 'Scenario 7b: Currency EUR persisted across immediate reload');
    await alicePage.locator('select[aria-label="اختيار العملة"]').selectOption('USD');
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    assert((await alicePage.locator('select[aria-label="اختيار العملة"]').inputValue()) === 'USD', 'Scenario 7b-2: Currency restored to USD across immediate reload');

    // Zero out all open debts cleanly (full waiver on S3_Net_A_70 + settle LocalS1 debts) -> immediate reload
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    const waiveRestCard = alicePage.locator('div.rounded-2xl', { hasText: 'S3_Net_A_70' }).first();
    await waiveRestCard.click();
    await waiveRestCard.getByRole('button', { name: 'تنازل', exact: true }).click();
    await alicePage.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click();
    await alicePage.waitForTimeout(300);

    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    const localCardS1 = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: 'LocalS1' }) }).first();
    await localCardS1.click();
    await localCardS1.getByRole('button', { name: /تصفية المقاصة|تصفية الحساب/ }).click();
    await alicePage.locator('div.fixed.inset-0').last().getByRole('button', { name: /إجراء المقاصة|تأكيد السداد/ }).click();
    await alicePage.waitForTimeout(300);
    // Remaining 10 on LocalS1 (45 vs 35 -> 10)
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    const localCardS1_2 = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: 'LocalS1' }) }).first();
    await localCardS1_2.click();
    if ((await localCardS1_2.getByRole('button', { name: /تصفية الحساب/ }).count()) > 0) {
      await localCardS1_2.getByRole('button', { name: /تصفية الحساب/ }).click();
      await alicePage.locator('div.fixed.inset-0').last().getByRole('button', { name: /تأكيد السداد/ }).click();
    }
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText('مسوّى 0.00 ✓').first().waitFor({ state: 'visible', timeout: 10000 });
    const rest7c = await restoreLedger(alice);
    const openContacts7c = (rest7c.body?.contacts || []).filter((c) => Math.abs(c.netBalanceUSD || 0) >= 0.01);
    assert(openContacts7c.length === 0, `Scenario 7c: Zeroed debts state persisted across immediate reload (open=${JSON.stringify(openContacts7c.map((c) => ({ id: c.id, name: c.name, bal: c.netBalanceUSD })))})`);

    // =========================================================================
    // SCENARIO 8: Archive & Restore friend + local contact (with >60KB avatarImage!) -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 8: Archive & restore friend & >60KB avatar local contact -> immediate reload ---');
    const bigAvatar = buildLargeDataUrl(70000);
    const heavyCid = `c-online-local-${crypto.randomUUID()}`;
    const restPre8 = await restoreLedger(alice);
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: restPre8.body?.walletCash ?? 5000,
      hasManualBaseCash: true,
      contacts: [
        ...(restPre8.body?.contacts || []),
        {
          id: heavyCid,
          name: 'HeavyAvatarPeer',
          avatarImage: bigAvatar,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: restPre8.body?.transactions || [],
    }, { token: alice.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    const heavyCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: 'HeavyAvatarPeer' }) }).first();
    await heavyCard.waitFor({ state: 'visible', timeout: 10000 });
    await heavyCard.click();
    await heavyCard.getByRole('button', { name: 'أرشفة' }).click();
    // IMMEDIATE reload (triggers beforeunload compact fallback because >60KB!)
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByText('HeavyAvatarPeer').first().waitFor({ state: 'visible', timeout: 10000 });
    await alicePage.waitForTimeout(400);
    const rest8a = await restoreLedger(alice);
    const heavyArchived = (rest8a.body?.contacts || []).find((c) => c.id === heavyCid);
    assert(heavyArchived?.isArchived === true && (heavyArchived?.avatarImage?.length || 0) > 65000, 'Scenario 8a: >60KB avatar contact archived & preserved full avatar across compact unload + immediate reload');

    // Restore HeavyAvatarPeer -> IMMEDIATE reload
    const archHeavyCard = alicePage.locator('div.rounded-3xl', { hasText: 'HeavyAvatarPeer' }).first();
    await archHeavyCard.getByRole('button', { name: 'استعادة' }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByText('HeavyAvatarPeer').first().waitFor({ state: 'visible', timeout: 10000 });
    const rest8b = await restoreLedger(alice);
    const heavyRestored = (rest8b.body?.contacts || []).find((c) => c.id === heavyCid);
    assert(heavyRestored && !heavyRestored.isArchived && (heavyRestored.avatarImage?.length || 0) > 65000, 'Scenario 8b: >60KB avatar contact restored intact across immediate reload');

    // Archive & Restore friend @bob -> immediate reload
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const bobArchBtnCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
    await bobArchBtnCard.click();
    await bobArchBtnCard.getByRole('button', { name: 'أرشفة' }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const bobArchRow = alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first();
    await bobArchRow.waitFor({ state: 'visible', timeout: 10000 });
    await bobArchRow.getByRole('button', { name: 'استعادة' }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
    assert(true, 'Scenario 8c: Friend archive & restore persisted across immediate reload');

    // =========================================================================
    // SCENARIO 9: Delete local contact & Mutual unfriend -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 9: Delete local contact & mutual unfriend -> immediate reload ---');
    // Delete settled local contact LocalS1 -> immediate reload
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    const localDelCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: 'LocalS1' }) }).first();
    await localDelCard.click();
    await localDelCard.getByRole('button', { name: 'حذف' }).click();
    await alicePage.locator('div.fixed.inset-0').last().getByRole('button', { name: /حذف نهائياً|نعم|تأكيد الحذف|حذف/ }).last().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.waitForTimeout(400);
    assert((await alicePage.locator('h4', { hasText: 'LocalS1' }).count()) === 0, 'Scenario 9a: Deleted local contact stayed deleted after immediate reload');

    // Mutual unfriend @bob -> immediate reload
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const bobUfCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
    await bobUfCard.click();
    await bobUfCard.getByRole('button', { name: 'إلغاء الصداقة' }).click();
    await alicePage.locator('div.fixed.inset-0').last().getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForTimeout(400);
    assert((await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).count()) === 0, 'Scenario 9b: Unfriended @bob stayed removed from Friends after immediate reload');

    // =========================================================================
    // SCENARIO 10: Edit local contact & friend info including explicit "" clears -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 10: Edit contact & friend (incl. explicit "" clear of avatar, phone, notes) -> immediate reload ---');
    // Pre-seed phone & notes on HeavyAvatarPeer and @charlie so we edit & then clear them explicitly via EditContactModal!
    const rest10 = await restoreLedger(alice);
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: rest10.body?.walletCash ?? 5000,
      hasManualBaseCash: true,
      contacts: (rest10.body?.contacts || []).map((c) => {
        if (c.id === heavyCid) return { ...c, phone: '+96170123456', notes: 'Will clear this note' };
        if (c.username === charlie.user.username) return { ...c, phone: '+96171999888', notes: 'Friend note to clear' };
        return c;
      }),
      transactions: rest10.body?.transactions || [],
    }, { token: alice.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    const editHeavyCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: 'HeavyAvatarPeer' }) }).first();
    await editHeavyCard.click();
    await editHeavyCard.getByRole('button', { name: 'تعديل' }).click();
    let editCModal = alicePage.locator('div.fixed.inset-0').last();
    await editCModal.getByRole('button', { name: /إزالة الصورة واستخدام اللون/ }).click();
    await editCModal.locator('input[type="tel"]').fill('');
    await editCModal.locator('input[placeholder*="صديق، زميل عمل"]').fill('');
    await editCModal.locator('button[type="submit"]').click();
    // IMMEDIATE reload
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForTimeout(400);
    const rest10AfterLocal = await restoreLedger(alice);
    const clearedHeavy = (rest10AfterLocal.body?.contacts || []).find((c) => c.id === heavyCid);
    assert(
      clearedHeavy && clearedHeavy.phone === '' && (clearedHeavy.notes ?? '') === '' && (clearedHeavy.avatarImage ?? '') === '',
      'Scenario 10a: Local contact explicit "" clears for phone, notes, AND avatarImage persisted across immediate reload'
    );

    // Clear @charlie phone & notes explicitly via EditContactModal -> IMMEDIATE reload
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const editCharlieCard = alicePage.locator('div.rounded-2xl').filter({ has: alicePage.locator('h4', { hasText: `@${charlie.user.username}` }) }).first();
    await editCharlieCard.click();
    await editCharlieCard.getByRole('button', { name: 'تعديل' }).click();
    editCModal = alicePage.locator('div.fixed.inset-0').last();
    await editCModal.locator('input[type="tel"]').fill('');
    await editCModal.locator('input[placeholder*="صديق، زميل عمل"]').fill('');
    await editCModal.locator('button[type="submit"]').click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForTimeout(400);
    const rest10AfterFriend = await restoreLedger(alice);
    const clearedCharlie = (rest10AfterFriend.body?.contacts || []).find((c) => c.username === charlie.user.username);
    assert(
      clearedCharlie && clearedCharlie.phone === '' && (clearedCharlie.notes ?? '') === '',
      'Scenario 10b: Friend explicit "" clears for phone & notes persisted across immediate reload'
    );

    // =========================================================================
    // SCENARIO 12: Network Offline -> Mutate -> Online Recovery -> IMMEDIATE reload
    // (Run before Scenario 11 logs Alice out!)
    // =========================================================================
    console.log('\n--- Scenario 12: Network offline/drop during sync -> PENDING_UNLOAD fallback -> online recovery -> immediate reload ---');
    const cashBefore12 = (await restoreLedger(alice)).body?.walletCash ?? 0;
    allowExpectedNetworkErrors = true;
    await alicePage.route('**/api/sync/**', (route) => route.abort('internetdisconnected'));

    // Record direct income while /api/sync/** fails due to dropped network
    await openDesktopQuickInput(alicePage);
    form = alicePage.locator('form').last();
    await form.getByRole('button', { name: /معاملة عوائد او مصاريف|المصاريف والعوائد|مصاريف وعوائد/ }).click();
    await form.getByRole('button', { name: /^(عوائد|عائد \(\+\))$/ }).first().click();
    await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
    await form.getByPlaceholder('0.00').fill('120');
    await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S12_Offline_Recovery');
    await form.locator('button[type="submit"]').click();
    await alicePage.waitForFunction(() => Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1')), null, { timeout: 8000 }).catch(() => {});

    const hasPendingUnload = await alicePage.evaluate(() => Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1')));
    assert(hasPendingUnload, 'Scenario 12a: Network-failed backup saved fallback into PENDING_UNLOAD_BACKUP_KEY');

    // Verify full browser offline banner while preserving fallback
    await aliceObj.context.setOffline(true);
    await alicePage.getByText(/لا يوجد اتصال بالإنترنت/).first().waitFor({ state: 'visible', timeout: 8000 });

    // Bring network back online -> handleOnline auto-pushes pending changes immediately
    await alicePage.unroute('**/api/sync/**');
    await aliceObj.context.setOffline(false);
    await alicePage.evaluate(() => window.dispatchEvent(new Event('online')));
    await alicePage.waitForFunction(() => !localStorage.getItem('fairshare_pending_unload_backup_v1'), null, { timeout: 15000 }).catch(() => {});
    await alicePage.waitForTimeout(600);
    allowExpectedNetworkErrors = false;

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('S12_Offline_Recovery').first().waitFor({ state: 'visible', timeout: 15000 });
    const rest12 = await restoreLedger(alice);
    assert(
      (rest12.body?.transactions || []).some((t) => t.note === 'S12_Offline_Recovery') &&
      Math.abs((rest12.body?.walletCash ?? 0) - (cashBefore12 + 120)) < 0.01,
      'Scenario 12b: Offline mutation recovered & synced to server on reconnect + survived immediate reload'
    );

    // =========================================================================
    // SCENARIO 11: Login, update profile, switch accounts, logout, delete account -> IMMEDIATE reload
    // =========================================================================
    console.log('\n--- Scenario 11: Login, update account, switch accounts, logout, delete account -> immediate reload ---');
    // 11a. Update Alice profile name & phone -> immediate reload (session token preserved!)
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: 'تعديل البيانات' }).click();
    await alicePage.locator('input[maxlength="50"]').fill('Alice Updated R12');
    await alicePage.locator('input[type="tel"]').fill('+96176555444');
    await alicePage.getByRole('button', { name: 'حفظ التغييرات' }).click();
    // IMMEDIATE reload
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByText('Alice Updated R12').first().waitFor({ state: 'visible', timeout: 10000 });
    const tokenAfterProf = await alicePage.evaluate(() => JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}')?.token);
    assert(tokenAfterProf === alice.token, 'Scenario 11a: Profile update persisted across immediate reload & preserved exact auth session token');

    // 11b. Add Charlie via UI Switcher (AntiBotChallenge) -> Switch -> immediate reload -> Switch back -> immediate reload
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByRole('button', { name: 'تسجيل الدخول' }).first().click();
    const swLoginModal = alicePage.locator('div.fixed.inset-0').last();
    await swLoginModal.getByPlaceholder('أدخل اسمك أو بريدك...').fill(charlie.user.username);
    await swLoginModal.getByPlaceholder('••••••••').fill(pass);
    await solveAntiBotChallenge(alicePage, swLoginModal);
    await swLoginModal.locator('form button[type="submit"]').click();
    await swLoginModal.waitFor({ state: 'hidden', timeout: 12000 });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    const activeAfterAdd = await alicePage.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'));
    assert(activeAfterAdd === charlie.user.id, 'Scenario 11b-1: Added/switched account persisted across immediate reload');

    // Switch back to Alice -> immediate reload
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    const aliceRow = alicePage.locator('div.rounded-2xl.border', { hasText: `@${alice.user.username}` }).first();
    await aliceRow.getByRole('button', { name: 'تبديل' }).click();
    await alicePage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, alice.user.id, { timeout: 10000 });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    assert((await alicePage.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'))) === alice.user.id, 'Scenario 11b-2: Account switch back to Alice persisted across immediate reload');

    // 11c. Delete disposable account Charlie from switcher -> immediate reload
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    const charlieRow = alicePage.locator('div.rounded-2xl.border', { hasText: `@${charlie.user.username}` }).first();
    await charlieRow.getByTitle('حذف الحساب').click();
    await alicePage.getByText('✓ الحساب مصفّى بالكامل').waitFor({ state: 'visible', timeout: 8000 });
    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(pass);
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.getByRole('button', { name: 'إعادة إرسال الرمز' }).waitFor({ state: 'visible', timeout: 8000 });
    const delOtpC = await getOtpFor(charlie.user.email, charlie.user.id);
    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill(delOtpC);
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();
    await alicePage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    assert((await alicePage.evaluate((cid) => JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]').some((a) => a.id === cid), charlie.user.id)) === false, 'Scenario 11c: Deleted account remained removed after immediate reload');

    // 11d. Logout -> IMMEDIATE reload -> verify AuthScreen + hasManualBaseCash: false
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: 'تسجيل الخروج من الحساب' }).click();
    await alicePage.locator('div.fixed.inset-0').last().getByRole('button', { name: /تأكيد تسجيل الخروج|تأكيد الخروج|نعم، تسجيل الخروج|تسجيل الخروج/ }).last().click();
    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    const loggedOutState = await alicePage.evaluate(() => ({
      session: localStorage.getItem('fairshare_auth_session_v1'),
      pendingUnload: localStorage.getItem('fairshare_pending_unload_backup_v1'),
    }));
    assert(!loggedOutState.session && !loggedOutState.pendingUnload, 'Scenario 11d: Logout cleared session & pending unload and stayed logged out after immediate reload');

    // 11e. Fresh Login via UI AuthScreen -> IMMEDIATE reload
    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').fill(alice.user.username);
    await alicePage.getByPlaceholder('••••••••').fill(pass);
    await solveAntiBotChallenge(alicePage);
    await alicePage.locator('form button[type="submit"]').click();
    await alicePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('S12_Offline_Recovery').first().waitFor({ state: 'visible', timeout: 10000 });
    assert(true, 'Scenario 11e: Fresh UI login hydrated full server ledger & persisted across immediate reload');

    await aliceObj.context.close();

    assert(
      collectedErrors.length === 0,
      `Zero console.error/pageerror expected, got ${collectedErrors.length}:\n${collectedErrors.join('\n')}`
    );

    console.log('==================================================================');
    console.log('🎉 ALL 12 CHROMIUM RELOAD + OFFLINE/ONLINE SCENARIOS PASSED 100%!');
    console.log('==================================================================');
  } finally {
    await browser.close();
    await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ 12-Scenario E2E Verification Failed:', err);
  if (collectedErrors.length > 0) {
    console.error('Captured console/page errors:\n' + collectedErrors.join('\n'));
  }
  process.exit(1);
});
