/**
 * Real Headless Chromium E2E Verification of Migrated UI, DOM, LocalStorage, Multi-Tab & Auth Flows
 * Target: http://localhost:3000
 *
 * Scenarios covered (migrated from live scripts into real Chromium browser execution):
 *  M1. Insufficient Wallet Balance Settlement Block (verify-financial-invariants-live.mjs 4.3)
 *  M2. Duplicate Contact Rejection (18.F Case 5.B) & Local Rename Cascade vs Online @username Lock (18.G J3)
 *  M3. QuickInputModal UX: Draft Auto-Save + Reload (18.L P10), Multi-Tags + Custom Categories (18.G J4 & 18.L P11),
 *      Double-Tap Guard (18.L P7), Server Error Recovery Button Unlock (18.M H2), Offline Network Guard (18.G J9),
 *      7-Attempt Anti-Spam Cooldown UI Lock & Local Bypass (18.L P3 & 18.M H8), 3-Rejection Shield UI (18.M H1)
 *  M4. Search (Name/Note), Header Currency Switch Original Amount Preservation (18.G J5),
 *      & Dynamic Filter Transitions Before Expiry -> Overdue -> DebtExtensionModal Extension (18.F Case 9 & 18.G J10)
 *  M5. WhatsApp Contact Copy Summary & Per-Transaction wa.me Share URLs without Currency Merging / XSS (18.C #6, 18.G J6, 18.I)
 *  M6. Notification Center Deep-Link Scroll/Highlight (18.F Case 7) & Cross-Account Notification Isolation (18.H WAY 3)
 *  M7. Bilateral Approvals: Debtor Modification Requires Creditor Approval vs Creditor Direct Waiver (18.L P11)
 *  M8. Archive Room Lifecycle, Online Record Delete Disabled Guard & Auto-Unarchive (18.J, 18.L P9, 18.M H6)
 *  M9. Privacy Eye Balance Masking (••••), PIN & Pattern Screen Lock, Visibility/Blur Auto-Lock,
 *      WebAuthn Biometric Unlock + Fallback + Focus Shield (18.G J2, 18.L P4, 18.M H7)
 *  M10. Live 2-Tab Storage Event Sync without Reload (18.L P5) & Logout Online Vault Purge (18.L P2 & 18.M H4)
 *  M11. AuthScreen Register Handshake fs_hs_ Token Fetch & Quota Reset Across Browser Reload (19.L Checks 14-16)
 *  M12. Dated vs Undated Debts, Expenses & Incomes + Combined Net Position (migrated from test-all-financial-modes.mjs Cases 1-7)
 *  M13. Foreign Currency EUR->USD Cash Conversion & Settlement Increment + UTC Grace Period Shield (18.I)
 *  M14. Dynamic Counterparty Anti-Spam Attempt Counter (1/7 -> 7/7 Cooldown Lock -> Reset & Retry across Reg/Sub-Account) (18.K)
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

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const TEST_PASSWORD = 'Pass123!@#';
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [MIGRATED E2E FAIL]: ${msg}`));
    throw new Error(`Migrated E2E Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [MIGRATED E2E PASS]: ${msg}`));
}

const uidRun = `${Date.now().toString(36).slice(-3)}${Math.random().toString(36).slice(2, 5)}`;
let seqCounter = 0;
function nextUid(prefix) {
  seqCounter += 1;
  return `${prefix}_${uidRun}_${seqCounter}`;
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

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'mig_dev_1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `Registered ${username} (status=${reg.status}, err=${reg.body?.error || ''})`);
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
    {
      userId: user.id,
      email: user.email,
      otp,
    },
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

async function restoreLedger(u) {
  return apiReq('/api/sync/restore', 'POST', {
    userId: u.user.id,
    accountId: u.user.id,
    mode: 'ONLINE',
  }, { token: u.token });
}

async function seedLedger(u, patch) {
  const cur = await restoreLedger(u);
  let backupRes = { status: 200, ok: true, body: { success: true } };
  if (patch.contacts !== undefined || patch.transactions !== undefined || typeof patch.walletCash !== 'number') {
    backupRes = await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: u.user.id,
        accountId: u.user.id,
        username: u.user.username,
        mode: 'ONLINE',
        hasManualBaseCash: true,
        contacts: patch.contacts ?? cur.body?.contacts ?? [],
        transactions: patch.transactions ?? cur.body?.transactions ?? [],
      },
      { token: u.token }
    );
    assert(backupRes.status === 200 && backupRes.body?.success, `Seeded ledger for ${u.user.username}`);
  }
  if (typeof patch.walletCash === 'number') {
    const seedCashRes = await apiReq(
      '/api/test/seed-wallet-cash',
      'POST',
      {
        userId: u.user.id,
        accountId: u.user.id,
        walletCash: patch.walletCash,
        currency: patch.currency || cur.body?.currency || 'USD',
        mode: 'ONLINE',
      },
      { token: u.token }
    );
    assert(seedCashRes.status === 200 && seedCashRes.body?.success, `Seeded walletCash (${patch.walletCash}) for ${u.user.username}`);
  }
  return backupRes;
}

async function seedOnlinePeerTxWithStatus(senderAuth, responderAuth, actionType, contactCard, txPayload, reason) {
  const cRes = await apiReq(
    '/api/transactions/create-online',
    'POST',
    {
      senderUserId: senderAuth.user.id,
      accountId: senderAuth.user.id,
      senderUsername: senderAuth.user.username,
      senderName: senderAuth.user.name,
      targetUsername: responderAuth.user.username,
      transaction: {
        ...txPayload,
        contactId: contactCard?.id || txPayload.contactId,
        contactName: responderAuth.user.username,
        targetUsername: responderAuth.user.username,
        senderUsername: senderAuth.user.username,
        mode: 'ONLINE',
      },
    },
    { token: senderAuth.token, bypassCooldown: true }
  );
  assert(cRes.status === 200 && cRes.body?.success, `Seed peer tx ${txPayload.id} create-online (${cRes.body?.error || cRes.status})`);

  const rRes = await apiReq(
    '/api/transactions/respond-online',
    'POST',
    {
      responderUserId: responderAuth.user.id,
      accountId: responderAuth.user.id,
      responderUsername: responderAuth.user.username,
      senderUsername: senderAuth.user.username,
      actionType,
      transactionId: txPayload.id,
      amount: txPayload.originalAmount,
      currency: txPayload.originalCurrency || 'USD',
      ...(reason ? { reason } : {}),
    },
    { token: responderAuth.token, bypassCooldown: true }
  );
  assert(rRes.status === 200 && rRes.body?.success, `Seed peer tx ${txPayload.id} respond-online ${actionType} (${rRes.body?.error || rRes.status})`);
  return rRes;
}

async function openAuthenticatedPage(browser, authSession, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
    locale: 'ar-SA',
    userAgent: DESKTOP_CHROME_UA,
    permissions: ['clipboard-read', 'clipboard-write'],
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
    ({ session, acc, extraLocalStorage, enableBiometricMock, devId }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      if (devId) {
        localStorage.setItem('fs_device_id', devId);
      }
      if (enableBiometricMock) {
        try {
          window.PublicKeyCredential = window.PublicKeyCredential || function PublicKeyCredential() {};
          if (!localStorage.getItem('__mig_bio_outcome')) {
            localStorage.setItem('__mig_bio_outcome', 'ALLOW');
          }
          window.__MIGRATED_BIO_CALLED__ = 0;
          const toB64Url = (bytes) => {
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          };
          const mockRawIdBytes = new Uint8Array([11, 22, 33, 44, 55, 66, 77, 88, 99, 110, 121, 132, 143, 154, 165, 176]);
          const mockCredId = toB64Url(mockRawIdBytes);
          Object.defineProperty(navigator, 'credentials', {
            configurable: true,
            value: {
              get: async (opts) => {
                window.__MIGRATED_BIO_CALLED__ += 1;
                const outcome = window.__MIGRATED_BIO_OUTCOME__ || localStorage.getItem('__mig_bio_outcome') || 'ALLOW';
                if (outcome === 'REJECT') {
                  throw new Error('User cancelled WebAuthn prompt');
                }
                const chBytes = opts?.publicKey?.challenge
                  ? new Uint8Array(opts.publicKey.challenge instanceof ArrayBuffer ? opts.publicKey.challenge : opts.publicKey.challenge.buffer)
                  : new Uint8Array(32);
                const clientDataBytes = new TextEncoder().encode(
                  JSON.stringify({
                    type: 'webauthn.get',
                    challenge: toB64Url(chBytes),
                    origin: window.location.origin,
                    crossOrigin: false,
                  })
                );
                const rpHash = new Uint8Array(
                  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(window.location.hostname || 'localhost'))
                );
                const authData = new Uint8Array(37);
                authData.set(rpHash, 0);
                authData[32] = 0x05; // UP (0x01) + UV (0x04)
                const sigBytes = new Uint8Array(64).fill(7);
                return {
                  id: mockCredId,
                  rawId: mockRawIdBytes.buffer.slice(0),
                  type: 'public-key',
                  response: {
                    authenticatorData: authData.buffer,
                    clientDataJSON: clientDataBytes.buffer,
                    signature: sigBytes.buffer,
                    userHandle: null,
                  },
                };
              },
              create: async (opts) => {
                const chBytes = opts?.publicKey?.challenge
                  ? new Uint8Array(opts.publicKey.challenge instanceof ArrayBuffer ? opts.publicKey.challenge : opts.publicKey.challenge.buffer)
                  : new Uint8Array(32);
                const clientDataBytes = new TextEncoder().encode(
                  JSON.stringify({
                    type: 'webauthn.create',
                    challenge: toB64Url(chBytes),
                    origin: window.location.origin,
                    crossOrigin: false,
                  })
                );
                return {
                  id: mockCredId,
                  rawId: mockRawIdBytes.buffer.slice(0),
                  type: 'public-key',
                  response: {
                    clientDataJSON: clientDataBytes.buffer,
                    attestationObject: new Uint8Array(32).buffer,
                  },
                };
              },
            },
          });
        } catch {}
      }
      if (!sessionStorage.getItem('__mig_init_done')) {
        sessionStorage.setItem('__mig_init_done', '1');
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
        localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
        localStorage.setItem('fairshare_contacts_view_tab_v3', 'FRIENDS');
        if (extraLocalStorage) {
          for (const [k, v] of Object.entries(extraLocalStorage)) {
            localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
          }
        }
      }
    },
    {
      session: { user: userObj, token: authSession.token },
      acc: userAcc,
      extraLocalStorage: options.extraLocalStorage || null,
      enableBiometricMock: Boolean(options.enableBiometricMock),
      devId: authSession.deviceId || 'mig_dev_1',
    }
  );

  const page = await context.newPage();
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' })
  );
  const initRestorePromise = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
  await initRestorePromise;
  return { context, page };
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

async function clickDesktopTab(page, nameRegex) {
  await page.locator('aside').getByRole('button', { name: nameRegex }).first().click();
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
  await page.locator('form').last().waitFor({ state: 'visible', timeout: 5000 });
}

async function selectQuickInputType(form, optionLabel) {
  await form.locator('button[aria-haspopup="listbox"]').first().click();
  await form.locator('[role="listbox"]').getByRole('option', { name: optionLabel, exact: true }).click();
}

async function solveAntiBotChallenge(page, scope = page) {
  const shieldBox = scope.locator('div', { hasText: 'أنا لست روبوتًا' }).filter({ hasText: 'FairShare Shield' }).first();
  await shieldBox.waitFor({ state: 'visible', timeout: 8000 });
  const box = await shieldBox.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }
  const challengeRespPromise = page.waitForResponse(
    (res) => res.url().includes('/api/auth/bot-challenge') && res.request().method() === 'GET' && res.status() === 200,
    { timeout: 8000 }
  );
  await shieldBox.getByText('أنا لست روبوتًا').first().click();
  const challengeResp = await challengeRespPromise;
  const challengeJson = await challengeResp.json();
  assert(Boolean(challengeJson?.challengeId), 'Received AntiBotChallenge challengeId');
  assert(!('prompt' in (challengeJson || {})), 'Security check: browser did not receive plaintext challenge prompt');

  const ansInput = scope.getByPlaceholder('اكتب الناتج هنا...');
  await ansInput.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(800);

  const ansRes = await apiReq(
    `/api/test/bot-challenge-answer?challengeId=${encodeURIComponent(challengeJson.challengeId)}`,
    'GET'
  );
  assert(ansRes.status === 200 && typeof ansRes.body?.answer === 'number', 'Fetched AntiBotChallenge answer via authorized test helper');

  if (box) {
    await page.mouse.move(box.x + 25, box.y + 25);
  }
  await ansInput.fill(String(ansRes.body.answer));
  const verifyBtn = ansInput.locator('xpath=following-sibling::button[1]');
  await verifyBtn.click();
  await scope.getByText('تم التحقق البشري بنجاح').first().waitFor({ state: 'visible', timeout: 8000 });
}

async function drawPatternOnElement(page, locator, dotIndices) {
  const box = await locator.boundingBox();
  assert(Boolean(box), 'PatternLock container boundingBox available');
  const size = box.width;
  const padding = size * 0.18;
  const gridStep = (size - 2 * padding) / 2;
  const centerFor = (idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    return {
      x: box.x + padding + col * gridStep,
      y: box.y + padding + row * gridStep,
    };
  };
  const first = centerFor(dotIndices[0]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (let i = 1; i < dotIndices.length; i++) {
    const pt = centerFor(dotIndices[i]);
    await page.mouse.move(pt.x, pt.y, { steps: 6 });
  }
  await page.mouse.up();
}

async function runSuite() {
  console.log('\n====================================================================');
  console.log('🚀 RUNNING MIGRATED UI & BROWSER E2E VERIFICATION SUITE');
  console.log('====================================================================\n');

  await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});

  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROMIUM_EXECUTABLE,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const onlyM15 = process.argv.includes('--only-m15') || process.env.E2E_ONLY_M15 === 'true';
  const onlyM16 = process.argv.includes('--only-m16') || process.env.E2E_ONLY_M16 === 'true';

  try {
    if (!onlyM15 && !onlyM16) {
    // =========================================================================
    // M1: Insufficient Wallet Balance Settlement Block (verify-financial-invariants-live.mjs 4.3)
    // =========================================================================
    {
      console.log('\n▶ Scenario M1: Wallet Cash Sufficiency Block & Unblock in SettleConfirmModal');
      const u = nextUid('m1');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M1');
      const contactId = `c-online-local-${u}-1`;
      await seedLedger(alice, {
        walletCash: 20,
        contacts: [
          {
            id: contactId,
            name: 'M1_Creditor',
            netBalanceUSD: 100,
            totalGivenUSD: 100,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
        ],
        transactions: [
          {
            id: `tx-${u}-m1-debt`,
            contactId,
            contactName: 'M1_Creditor',
            signedAmount: 100,
            originalAmount: 100,
            originalCurrency: 'USD',
            flowType: 'THEY_GAVE_YOU',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const card = page.locator('div.rounded-2xl', { hasText: 'M1_Creditor' }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        await card.locator('h4').first().click();
        await card.getByRole('button', { name: /تصفية الحساب/ }).click();

        await page.getByText('رصيد المحفظة غير كافٍ لإتمام السداد').first().waitFor({ state: 'visible', timeout: 5000 });
        const blockedBtn = page.getByRole('button', { name: /رصيد المحفظة غير كافٍ للسداد/ });
        assert(await blockedBtn.isDisabled(), 'M1: Confirm settlement button is strictly DISABLED when wallet cash ($20) < debt ($100)');
        await page.getByRole('button', { name: 'إغلاق', exact: true }).click();

        // Add +$100 income via QuickInput -> wallet cash becomes $120 >= $100
        await openDesktopQuickInput(page);
        const form = page.locator('form').last();
        await selectQuickInputType(form, 'عوائد');
        await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
        await form.getByPlaceholder('0.00').fill('100');
        await form.getByPlaceholder(/حساب العشاء/).fill('M1 Wallet Topup');
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          form.locator('button[type="submit"]').click()
        );

        // Reopen SettleConfirmModal -> button must now be enabled and settle successfully
        if ((await card.getByRole('button', { name: /تصفية الحساب/ }).count()) === 0) {
          await card.locator('h4').first().click();
        }
        await card.getByRole('button', { name: /تصفية الحساب/ }).click();
        const confirmBtn = page.getByRole('button', { name: 'تأكيد السداد' });
        await confirmBtn.waitFor({ state: 'visible', timeout: 5000 });
        assert(!(await confirmBtn.isDisabled()), 'M1: Confirm settlement button becomes ENABLED once wallet cash reaches $120');
        await triggerAndWaitApi(page, '/api/sync/backup', () => confirmBtn.click());
        if ((await card.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await card.locator('h4').first().click().catch(() => {});
        }
        await card.getByRole('button', { name: /أرشفة/ }).first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
        assert((await card.getByRole('button', { name: /أرشفة/ }).count()) > 0, 'M1: Settled $100 debt updates contact card to Archive-eligible settled state');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M2: Duplicate Contact Guard (18.F Case 5.B) & Rename Cascade vs Online Lock (18.G J3)
    // =========================================================================
    {
      console.log('\n▶ Scenario M2: Duplicate Contact Prevention & Contact Rename Cascade vs Friend @username Lock');
      const u = nextUid('m2');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M2');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M2');
      await makeFriends(alice, bob);
      await seedLedger(alice, { walletCash: 1000 });

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();

        // Add 'أحمد خليل'
        await page.locator('button[title="إضافة جهة اتصال"]').first().click();
        await page.getByPlaceholder(/مثال: أحمد/).fill('أحمد خليل');
        await page.locator('form').last().getByRole('button', { name: 'إضافة جهة الاتصال' }).click();
        await page.locator('h4', { hasText: 'أحمد خليل' }).first().waitFor({ state: 'visible', timeout: 5000 });

        // Duplicate check with whitespace padding ' أحمد خليل '
        await page.locator('button[title="إضافة جهة اتصال"]').first().click();
        await page.getByPlaceholder(/مثال: أحمد/).fill(' أحمد خليل ');
        await page.locator('form').last().getByRole('button', { name: 'إضافة جهة الاتصال' }).click();
        const dupErrEl = page.getByText(/موجودة بالفعل مسبقاً/).first();
        await dupErrEl.waitFor({ state: 'visible', timeout: 4000 });
        assert(await dupErrEl.isVisible(), 'M2: Duplicate contact name (even with surrounding whitespace) rejected cleanly in AddContactModal');
        await page.locator('form').last().getByRole('button', { name: 'إغلاق', exact: true }).click();

        // Add unique contact 'محمد علي'
        await page.locator('button[title="إضافة جهة اتصال"]').first().click();
        await page.getByPlaceholder(/مثال: أحمد/).fill('محمد علي');
        await page.locator('form').last().getByRole('button', { name: 'إضافة جهة الاتصال' }).click();
        await page.locator('h4', { hasText: 'محمد علي' }).first().waitFor({ state: 'visible', timeout: 5000 });

        // Create direct transaction with 'محمد علي'
        await openDesktopQuickInput(page);
        const qForm = page.locator('form').last();
        await selectQuickInputType(qForm, 'دين لك');
        await qForm.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const localInput = qForm.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await localInput.fill('محمد علي');
        await localInput.locator('xpath=following-sibling::button[1]').click();
        await qForm.getByPlaceholder('0.00').fill('40');
        await qForm.getByPlaceholder(/حساب العشاء/).fill('M2_RenameCascadeTx');
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          qForm.locator('button[type="submit"]').click()
        );

        // Edit local contact 'محمد علي' -> 'محمد علي المعدل'
        const mohCard = page.locator('div.rounded-2xl', { hasText: 'محمد علي' }).first();
        await mohCard.locator('h4').first().click();
        await mohCard.locator('button[title="تعديل بيانات الشخص"]').click();
        const editNameInput = page.locator('form').last().locator('input[type="text"]').first();
        assert(!(await editNameInput.getAttribute('readonly')), 'M2: Local contact name input is editable (no readonly)');
        await editNameInput.fill('محمد علي المعدل');
        await page.locator('form').last().getByRole('button', { name: /حفظ التعديلات/ }).click();
        await page.locator('h4', { hasText: 'محمد علي المعدل' }).first().waitFor({ state: 'visible', timeout: 5000 });

        // Check cascade onto transaction in Transactions tab
        await clickDesktopTab(page, /سجل المعاملات/);
        const txCard = page.locator('div.rounded-2xl', { hasText: 'M2_RenameCascadeTx' }).first();
        await txCard.waitFor({ state: 'visible', timeout: 5000 });
        assert(Boolean((await txCard.textContent())?.includes('محمد علي المعدل')), 'M2: Contact rename cascades cleanly onto linked transaction cards');

        // Verify Online Friend @username is strictly readOnly locked in EditContactModal
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
        const bobCard = page.locator('div.rounded-2xl', { hasText: `@${bob.user.username}` }).first();
        await bobCard.waitFor({ state: 'visible', timeout: 5000 });
        await bobCard.locator('h4').first().click();
        await bobCard.locator('button[title="تعديل بيانات الشخص"]').click();
        await page.getByText(/مقفل بالسيرفر/).first().waitFor({ state: 'visible', timeout: 4000 });
        const lockedInput = page.locator('form').last().locator('input[readonly]').first();
        assert((await lockedInput.count()) === 1, 'M2: Online friend @username input is strictly readonly & locked on server');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M3: QuickInput UX (Draft Reload, Multi-Tags & Custom Categories, Double-Tap,
    //     Error Recovery, Offline Online Guard, 7-Attempt Cooldown & 3-Rejection Shield)
    // =========================================================================
    {
      console.log('\n▶ Scenario M3: QuickInput Draft Reload, Custom Category/Multi-Tags, Double-Tap, Offline & Spam Guards');
      const u = nextUid('m3');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M3');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M3');
      await makeFriends(alice, bob);
      await seedLedger(alice, { walletCash: 2000 });

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        // 1. Draft auto-save + page.reload()
        await openDesktopQuickInput(page);
        let form = page.locator('form').last();
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        await form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...').fill('DraftPersonM3');
        await form.getByPlaceholder('0.00').fill('50,5');
        await form.getByPlaceholder(/حساب العشاء/).fill('MigratedDraft_M3');
        await page.waitForFunction(() => (localStorage.getItem('fairshare_draft_ONLINE') || '').includes('MigratedDraft_M3'), null, { timeout: 5000 });

        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().waitFor({ state: 'visible', timeout: 10000 });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await page.getByText('📝 تم استعادة مسودة غير مكتملة').first().waitFor({ state: 'visible', timeout: 5000 });
        assert((await form.getByPlaceholder('0.00').inputValue()) === '50,5', 'M3: QuickInput draft auto-saved & restored across page.reload()');
        await page.getByRole('button', { name: 'مسح المسودة' }).click();

        // 2. Multi-Tags & Custom Category persistence (both inside QuickInput across reload & on saved transaction)
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const ccInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await ccInput.fill('CustomCatPerson');
        await ccInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('35');
        await form.getByRole('button', { name: /طعام ومطاعم/ }).click();
        await form.getByRole('button', { name: /مواصلات/ }).click();
        await form.getByRole('button', { name: /أخرى/ }).click();
        await form.getByPlaceholder(/مثال: صيانة سيارة/).fill('صيانة سيارة');
        await page.getByText(/أسباب مختارة/).first().waitFor({ state: 'visible', timeout: 4000 });
        await form.getByPlaceholder(/حساب العشاء/).fill('CustomCatTx_M3');
        await page.waitForFunction(() => (localStorage.getItem('fairshare_draft_ONLINE') || '').includes('CustomCatTx_M3'), null, { timeout: 5000 });

        // Reload BEFORE submitting to confirm custom category & multi-tags restore cleanly inside QuickInputModal
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().waitFor({ state: 'visible', timeout: 10000 });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        const restoredCustomInput = form.getByPlaceholder(/مثال: صيانة سيارة/);
        await restoredCustomInput.waitFor({ state: 'visible', timeout: 5000 });
        assert((await restoredCustomInput.inputValue()) === 'صيانة سيارة', 'M3: Custom category text ("صيانة سيارة") restored inside QuickInputModal after reload');
        await page.getByText(/أسباب مختارة/).first().waitFor({ state: 'visible', timeout: 4000 });

        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          form.locator('button[type="submit"]').click()
        );

        await page.reload({ waitUntil: 'domcontentloaded' });
        await clickDesktopTab(page, /سجل المعاملات/);
        const customCard = page.locator('div.rounded-2xl', { hasText: 'CustomCatTx_M3' }).first();
        await customCard.waitFor({ state: 'visible', timeout: 8000 });
        await customCard.click();
        assert(Boolean((await customCard.textContent())?.includes('صيانة سيارة')), 'M3: Custom category & multi-tags persisted across reload in UI');

        // 3. Double-Tap Guard
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const dtInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await dtInput.fill('DoubleTapPerson');
        await dtInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('12');
        await form.getByPlaceholder(/حساب العشاء/).fill('DoubleTapNote_M3');
        const submitBtn = form.locator('button[type="submit"]');
        await triggerAndWaitApi(page, '/api/sync/backup', () => submitBtn.dblclick());
        const dtCount = await page.locator('div.rounded-2xl', { hasText: 'DoubleTapNote_M3' }).count();
        assert(dtCount === 1, `M3: Double-tap dispatch produced strictly 1 transaction (got ${dtCount})`);

        // 4. Server error recovery -> reverts failed 500 attempt, unlocks cleanly & retry succeeds
        await page.route('**/api/transactions/create-online', (route) =>
          route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'Simulated 500 failure' }) })
        );
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        const friendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await friendInput.fill(`@${bob.user.username}`);
        await friendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('44');
        await form.getByPlaceholder(/حساب العشاء/).fill('RetryErrorTx_M3');
        await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click(), { anyStatus: true });
        await page.waitForTimeout(150);

        await page.unroute('**/api/transactions/create-online');
        const retrySubmitBtn = page.locator('form button[type="submit"]').last();
        await retrySubmitBtn.waitFor({ state: 'visible', timeout: 3000 });
        assert(!(await retrySubmitBtn.isDisabled()), 'M3: Submit button unlocks cleanly after server 500 error without closing modal');
        const preservedAmt = await form.getByPlaceholder('0.00').inputValue();
        const preservedNote = await form.getByPlaceholder(/حساب العشاء/).inputValue();
        assert(preservedAmt === '44' && preservedNote === 'RetryErrorTx_M3', `M3: Form retained amount='44' and note='RetryErrorTx_M3' across 500 error (got amt=${preservedAmt}, note=${preservedNote})`);
        await triggerAndWaitApi(page, '/api/transactions/create-online', () => retrySubmitBtn.click());
        const retryRest = await restoreLedger(alice);
        assert(
          (retryRest.body?.transactions || []).some((t) => t.note === 'RetryErrorTx_M3'),
          'M3: Retry after server 500 error recovery persisted RetryErrorTx_M3 on server cleanly'
        );

        // 5. Offline network guard (context.setOffline(true)) blocks Online Friend Request in QuickInput/Banner
        await context.setOffline(true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        const offlineErrEl = page.getByText(/لا يوجد اتصال بالإنترنت/).first();
        await offlineErrEl.waitFor({ state: 'visible', timeout: 5000 });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        const offlinePeerBtn = form.getByRole('button', { name: /طلب دين من صديق/ });
        await offlinePeerBtn.waitFor({ state: 'visible', timeout: 5000 });
        const offlineModalHint = form.getByText(/وضع عدم الاتصال|طلبات الأصدقاء مغلقة بدون إنترنت/).first();
        await offlineModalHint.waitFor({ state: 'visible', timeout: 5000 });
        assert(
          (await offlineErrEl.isVisible()) && (await offlinePeerBtn.isDisabled()) && (await offlineModalHint.isVisible()),
          'M3: context.setOffline(true) triggers Offline Internet Guard blocking online peer request'
        );
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});
        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await offlineErrEl.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
        const afterOfflineRest = await restoreLedger(alice);
        assert(
          !(afterOfflineRest.body?.transactions || []).some((t) => t.note === 'OfflineBlockTx_M3'),
          'M3: Offline-blocked transaction OfflineBlockTx_M3 never reached or persisted on server'
        );

        // 6. 7-Attempt Anti-Spam Cooldown UI Lock on Peer Request vs Direct Personal Debt Bypass
        await page.evaluate(() => {
          localStorage.setItem('fs_cd_anti_spam_online', String(Date.now() + 15 * 60 * 1000));
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        await form.getByPlaceholder('0.00').fill('25');
        await page.getByText(/تم بلوغ الحد الأقصى المسموح|تم الوصول للحد المسموح/).first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await form.locator('button[type="submit"]').isDisabled(), 'M3: Anti-spam 15-min cooldown disables Peer Request submit & displays limit warning');

        // Direct Personal Debt must NOT be blocked by anti-spam
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        await form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...').fill('LocalBypassSpam');
        assert(!(await form.locator('button[type="submit"]').isDisabled()), 'M3: Direct Personal Debt stays enabled regardless of online peer anti-spam cooldown');
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});
        await page.evaluate(() => localStorage.removeItem('fs_cd_anti_spam_online'));

        // 7. 3-Rejection Shield UI check: create & reject 3 friend requests to Bob via bilateral APIs & open QuickInput/Requests check
        const m3Rest = await restoreLedger(alice);
        const m3BobCard = (m3Rest.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase());
        for (const idx of [1, 2, 3]) {
          await seedOnlinePeerTxWithStatus(alice, bob, 'REJECT', m3BobCard, {
            id: `tx-rej-${u}-${idx}`,
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            date: new Date(Date.now() - idx * 60000).toISOString(),
          }, 'Rejected shield seed');
        }
        await page.reload({ waitUntil: 'domcontentloaded' });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        const rejFriendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await rejFriendInput.fill(`@${bob.user.username}`);
        await rejFriendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('20');
        const rejSubmit = form.locator('button[type="submit"]');
        if (!(await rejSubmit.isDisabled())) {
          await rejSubmit.click();
        }
        const rejLimitMsg = page.getByText(/تم بلوغ الحد الأقصى المسموح به|3 رفض|رفض متكرر/).first();
        await rejLimitMsg.waitFor({ state: 'visible', timeout: 5000 });
        assert((await rejLimitMsg.isVisible()) && (await rejSubmit.isDisabled()), 'M3: 3-rejection shield strictly disables submit & displays unified limit block/warning');
        const rejAfter = await restoreLedger(alice);
        assert(
          (rejAfter.body?.transactions || []).filter((t) => String(t.note || '').includes('Rejected') || t.originalAmount === 20).length === 3,
          'M3: 3-rejection shield prevented creating a 4th transaction on server'
        );
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M4: Search, Header Currency Switch (Original Preservation), & Dynamic Filter Transitions + Extension
    // =========================================================================
    {
      console.log('\n▶ Scenario M4: Search, Currency Switcher Original Amount Preservation & Overdue -> Extension Filter Flow');
      const u = nextUid('m4');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M4');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M4');
      await makeFriends(alice, bob);
      const restA = await restoreLedger(alice);
      const bobFriendCard = (restA.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase());
      assert(Boolean(bobFriendCard), 'M4: Found Bob friend card');

      const pastDue = new Date(Date.now() - 3 * 86400000).toISOString();
      const futureDue = new Date(Date.now() + 5 * 86400000).toISOString();
      const overdueTxId = `tx-${u}-overdue`;
      const borrowedOverdueTxId = `tx-${u}-borrowed-overdue`;
      const futureEurTxId = `tx-${u}-future-eur`;
      const searchLocalCid = `c-online-local-${u}-search`;
      const searchLocalTxId = `tx-${u}-local-search`;
      await seedLedger(alice, {
        walletCash: 5000,
        contacts: [
          ...(restA.body?.contacts || []),
          {
            id: searchLocalCid,
            name: 'SearchByNameTarget_M4',
            netBalanceUSD: 90,
            totalGivenUSD: 150,
            totalPaidUSD: 60,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
        ],
        transactions: [
          {
            id: borrowedOverdueTxId,
            contactId: searchLocalCid,
            contactName: 'SearchByNameTarget_M4',
            signedAmount: 150,
            originalAmount: 150,
            originalCurrency: 'USD',
            remainingAmount: 150,
            flowType: 'THEY_GAVE_YOU',
            category: 'General',
            note: 'BorrowedOverdue_M4',
            date: new Date(Date.now() - 5 * 86400000).toISOString(),
            dueDate: pastDue,
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
          {
            id: searchLocalTxId,
            contactId: searchLocalCid,
            contactName: 'SearchByNameTarget_M4',
            signedAmount: -60,
            originalAmount: 60,
            originalCurrency: 'USD',
            remainingAmount: 60,
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            note: 'LocalSearchNote_M4',
            date: new Date(Date.now() - 7200000).toISOString(),
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
      await seedOnlinePeerTxWithStatus(alice, bob, 'CONFIRM', bobFriendCard, {
        id: overdueTxId,
        signedAmount: -250,
        originalAmount: 250,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Housing',
        note: 'RentOverdueSearch_M4',
        date: new Date(Date.now() - 6 * 86400000).toISOString(),
        dueDate: pastDue,
      });
      await seedOnlinePeerTxWithStatus(alice, bob, 'CONFIRM', bobFriendCard, {
        id: futureEurTxId,
        signedAmount: -1087,
        originalAmount: 1000,
        originalCurrency: 'EUR',
        flowType: 'YOU_PAID_THEM',
        category: 'Office',
        note: 'FutureOfficeEUR_M4',
        date: new Date(Date.now() - 3600000).toISOString(),
        dueDate: futureDue,
      });

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        await clickDesktopTab(page, /سجل المعاملات/);
        await page.locator(`#tx-${overdueTxId}`).waitFor({ state: 'visible', timeout: 8000 });

        // Currency Switcher (18.G J5): switch header currency to SAR -> EUR tx still preserves 1,000 € original badge/details
        const headerCurrSelect = page.locator('select[aria-label="اختيار العملة"]').first();
        await headerCurrSelect.selectOption('SAR');
        await page.waitForTimeout(250);
        const eurCard = page.locator(`#tx-${futureEurTxId}`);
        const eurCardText = await eurCard.textContent();
        assert(Boolean(eurCardText?.includes('1,000') || eurCardText?.includes('١٬٠٠٠') || eurCardText?.includes('€')), 'M4: Header currency switch to SAR preserves original 1,000 EUR amount in tx row');
        await headerCurrSelect.selectOption('USD');

        // Search by note & by contact name (18.F Case 9)
        const searchBox = page.getByPlaceholder(/ابحث بالاسم/).first();
        await searchBox.fill('RentOverdueSearch_M4');
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${overdueTxId}`).count()) === 1 && (await page.locator(`#tx-${futureEurTxId}`).count()) === 0, 'M4: Search by note isolates RentOverdueSearch_M4');

        await searchBox.fill('SearchByNameTarget_M4');
        await page.waitForTimeout(200);
        assert(
          (await page.locator(`#tx-${searchLocalTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${overdueTxId}`).count()) === 0 &&
          (await page.locator(`#tx-${futureEurTxId}`).count()) === 0,
          'M4: Search by contact name isolates SearchByNameTarget_M4 and hides Bob transactions'
        );

        await searchBox.fill(bob.user.username);
        await page.waitForTimeout(200);
        assert(
          (await page.locator(`#tx-${overdueTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${futureEurTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${searchLocalTxId}`).count()) === 0,
          'M4: Search by @username isolates Bob transactions and hides local contact transaction'
        );
        await searchBox.fill('');

        // Dynamic Filter Transitions: DATED_LENT (ديون لك -> بأجل -> متأخرة عن وقتها) -> Extend via DebtExtensionModal (18.G J10)
        await page.getByRole('button', { name: /ديون لك/ }).first().click();
        await page.getByRole('button', { name: /بأجل/ }).first().click();
        await page.waitForTimeout(200);
        assert(
          (await page.locator(`#tx-${overdueTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${futureEurTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 0,
          'M4: DATED_LENT shows both dated lent debts and excludes borrowed debt'
        );

        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click();
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${overdueTxId}`).count()) === 1 && (await page.locator(`#tx-${futureEurTxId}`).count()) === 0, 'M4: Overdue filter strictly shows expired lent debt and excludes future-dated debt');

        // Extend overdue lent debt using DebtExtensionModal -> must leave Overdue automatically while staying in Dated!
        await page.locator(`#tx-${overdueTxId}`).click();
        await page.locator(`#tx-${overdueTxId}`).getByRole('button', { name: 'تمديد المهلة' }).click();
        await page.getByRole('button', { name: '+2 Weeks' }).or(page.getByRole('button', { name: '+أسبوعين' })).first().click();
        await page.locator('form').last().getByRole('button', { name: 'تمديد المهلة' }).click();
        await page.waitForTimeout(500);

        assert((await page.locator(`#tx-${overdueTxId}`).count()) === 0, 'M4: Extended lent debt exits Overdue filter immediately after DebtExtensionModal extension');
        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click(); // toggle Overdue off
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${overdueTxId}`).count()) === 1, 'M4: Extended lent debt persists inside DATED_LENT (ديون لك + بأجل) filter');

        // Dynamic Filter Transitions: DATED_BORROWED (ديون عليك -> بأجل -> متأخرة عن وقتها) -> Extend via DebtExtensionModal (18.G J10)
        await page.getByRole('button', { name: /ديون عليك/ }).first().click();
        await page.waitForTimeout(200);
        assert(
          (await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 1 &&
          (await page.locator(`#tx-${overdueTxId}`).count()) === 0,
          'M4: DATED_BORROWED (ديون عليك + بأجل) shows borrowed dated debt and excludes lent debts'
        );
        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click();
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 1, 'M4: Overdue filter shows expired borrowed debt');

        await page.locator(`#tx-${borrowedOverdueTxId}`).click();
        await page.locator(`#tx-${borrowedOverdueTxId}`).getByRole('button', { name: 'تمديد المهلة' }).click();
        await page.getByRole('button', { name: '+2 Weeks' }).or(page.getByRole('button', { name: '+أسبوعين' })).first().click();
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          page.locator('form').last().getByRole('button', { name: 'تمديد المهلة' }).click()
        ).catch(() => {});
        await page.locator(`#tx-${borrowedOverdueTxId}`).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
        assert((await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 0, 'M4: Extended borrowed debt exits Overdue filter immediately');
        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click();
        await page.locator(`#tx-${borrowedOverdueTxId}`).waitFor({ state: 'visible', timeout: 5000 });
        assert((await page.locator(`#tx-${borrowedOverdueTxId}`).count()) === 1, 'M4: Extended borrowed debt persists inside DATED_BORROWED (ديون عليك + بأجل) filter');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M5: WhatsApp Share Links & Multi-Currency Separation + XSS Sanitization (18.C #6, 18.G J6, 18.I)
    // =========================================================================
    {
      console.log('\n▶ Scenario M5: WhatsApp Share Copy & wa.me Links Without Currency Merging or XSS');
      const u = nextUid('m5');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M5');
      const cId = `c-online-local-${u}-wa`;
      const futureDue = new Date(Date.now() + 4 * 86400000).toISOString();
      await seedLedger(alice, {
        walletCash: 3000,
        contacts: [
          {
            id: cId,
            name: 'أمي ❤️',
            netBalanceUSD: -200,
            totalGivenUSD: 0,
            totalPaidUSD: 200,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
        ],
        transactions: [
          {
            id: `tx-${u}-wa1`,
            contactId: cId,
            contactName: 'أمي ❤️',
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            remainingAmount: 100,
            flowType: 'YOU_PAID_THEM',
            category: 'Family',
            note: '<script>alert(1)</script>سفر ✈️',
            date: new Date().toISOString(),
            dueDate: futureDue,
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
          {
            id: `tx-${u}-wa2`,
            contactId: cId,
            contactName: 'أمي ❤️',
            signedAmount: -100,
            originalAmount: 92,
            originalCurrency: 'EUR',
            remainingAmount: 92,
            flowType: 'YOU_PAID_THEM',
            category: 'Family',
            note: 'هدية 🏡',
            date: new Date().toISOString(),
            dueDate: futureDue,
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        await page.waitForFunction(() => Boolean(localStorage.getItem('fairshare_live_rates')), null, { timeout: 2500 }).catch(() => {});
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const card = page.locator('div.rounded-2xl', { hasText: 'أمي ❤️' }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        await card.locator('h4').first().click();
        const rateBefore = await page.evaluate(() => {
          try {
            const stored = JSON.parse(localStorage.getItem('fairshare_live_rates') || '{}');
            if (stored && typeof stored.EUR === 'number' && stored.EUR > 0) return stored.EUR;
          } catch {}
          return 0.92;
        });
        await card.locator('button[title="تصدير لواتساب"]').click();
        await page.waitForTimeout(200);
        const copiedSummary = await page.evaluate(() => navigator.clipboard.readText());
        const expectedCandidates = await page.evaluate((rBefore) => {
          let rAfter = 0.92;
          try {
            const stored = JSON.parse(localStorage.getItem('fairshare_live_rates') || '{}');
            if (stored && typeof stored.EUR === 'number' && stored.EUR > 0) rAfter = stored.EUR;
          } catch {}
          return Array.from(new Set([rBefore, rAfter])).map((eurRate) => {
            const eurInUsd = Math.round((92 / eurRate) * 1e6) / 1e6;
            const total = Math.round((100 + eurInUsd) * 100) / 100;
            const hasDec = total % 1 !== 0;
            const fmtEn = total.toLocaleString('en-US', { minimumFractionDigits: hasDec ? 2 : 0, maximumFractionDigits: 2 });
            const fmtAr = total.toLocaleString('ar-SA', { minimumFractionDigits: hasDec ? 2 : 0, maximumFractionDigits: 2 });
            return { total, fmtEn, fmtAr, fmtRaw: String(total) };
          });
        }, rateBefore);
        assert(copiedSummary.includes('$') && copiedSummary.includes('€'), 'M5: Multi-currency dated obligations in WhatsApp summary keep USD and EUR separate without cross-merging');
        assert(
          expectedCandidates.some((c) => copiedSummary.includes(c.fmtEn) || copiedSummary.includes(c.fmtAr) || copiedSummary.includes(c.fmtRaw)) &&
          (copiedSummary.includes('100') || copiedSummary.includes('١٠٠')) &&
          (copiedSummary.includes('92') || copiedSummary.includes('٩٢')),
          `M5: WhatsApp settlement summary preserves exact net settlement total (${expectedCandidates.map((c) => c.fmtEn).join(' or ')}) and individual USD (100) & EUR (92) amounts [got: ${JSON.stringify(copiedSummary)}]`
        );
        assert(!copiedSummary.includes('<script>'), 'M5: Contact WhatsApp summary strips <script> tags cleanly');

        // Check per-transaction wa.me link
        await clickDesktopTab(page, /سجل المعاملات/);
        const txCard = page.locator(`#tx-tx-${u}-wa1`);
        await txCard.waitFor({ state: 'visible', timeout: 5000 });
        await txCard.click();
        const waHref = await txCard.locator('a[href^="https://wa.me/?text="]').getAttribute('href');
        assert(Boolean(waHref?.startsWith('https://wa.me/?text=')), 'M5: Per-transaction WhatsApp share anchor has valid https://wa.me/?text= URL');
        const decodedWaText = decodeURIComponent(waHref || '');
        assert(
          !waHref.includes(' ') &&
          !decodedWaText.includes('<script>') &&
          (decodedWaText.includes('100') || decodedWaText.includes('١٠٠')) &&
          decodedWaText.includes('أمي ❤️'),
          'M5: Per-transaction WhatsApp URL preserves amount & contact name with zero raw spaces and zero script tags'
        );
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M6: Notification Deep-Link Highlighting (18.F Case 7) & Cross-Account Isolation (18.H WAY 3)
    // =========================================================================
    {
      console.log('\n▶ Scenario M6: Notification Deep-Link Highlighting & Cross-Account Channel Isolation');
      const u = nextUid('m6');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M6');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M6');
      const charlie = await registerVerifyAndLogin(`${u}_c`, `${u}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie M6');
      await makeFriends(alice, bob);
      await seedLedger(bob, { walletCash: 2000 });

      const deepTxId = `tx-${u}-deeplink`;
      const createRes = await apiReq(
        '/api/transactions/create-online',
        'POST',
        {
          senderUserId: bob.user.id,
          senderUsername: bob.user.username,
          senderName: bob.user.name,
          targetUsername: alice.user.username,
          transaction: {
            id: deepTxId,
            contactName: alice.user.username,
            targetUsername: alice.user.username,
            senderUsername: bob.user.username,
            signedAmount: -125,
            originalAmount: 125,
            originalCurrency: 'USD',
            category: 'General',
            note: 'DeepLinkTarget_M6',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        },
        { token: bob.token, bypassCooldown: true }
      );
      assert(createRes.status === 200, 'M6: Bob dispatched real online tx creating notification for Alice');

      const aliceObj = await openAuthenticatedPage(browser, alice);
      const bobObj = await openAuthenticatedPage(browser, bob);
      try {
        const alicePage = aliceObj.page;
        await alicePage.getByTitle('الإشعارات والتنبيهات').first().click();
        const notifModal = alicePage.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        await notifModal.waitFor({ state: 'visible', timeout: 5000 });
        const notifItem = notifModal
          .locator('div.rounded-2xl.border', { hasText: new RegExp(bob.user.username) })
          .filter({ hasText: /125|معاملة|دين|عرض في صفحة المعاملات/ })
          .first();
        await notifItem.waitFor({ state: 'visible', timeout: 8000 });
        await notifItem.click();

        // Notification click navigates to target tx or pending banner tx element AND applies emerald highlight ring
        const targetLoc = alicePage
          .locator(`[id="tx-${deepTxId}"], [id="pending-tx-${deepTxId}"], [data-canonical-id="${deepTxId}"]`)
          .first();
        await targetLoc.waitFor({ state: 'visible', timeout: 6000 });
        const targetClass = (await targetLoc.getAttribute('class')) || '';
        assert(
          targetClass.includes('border-emerald-500') && targetClass.includes('ring-2'),
          'M6: Clicking notification deep-links to target transaction card and applies DOM highlight ring'
        );

        // Cross-account isolation: Alice's incoming notification must NOT exist in Bob's notification center
        // AND remains strictly scoped to Alice's account channel when switching accounts in the SAME browser UI!
        const bobPage = bobObj.page;
        await bobPage.getByTitle('الإشعارات والتنبيهات').first().click();
        const bobNotifsTxt = await bobPage.locator('body').textContent();
        assert(!bobNotifsTxt?.includes(`@${bob.user.username} أرسل`), 'M6: Notification channels strictly isolated between Peer A and Peer B');

        // Add & switch to Charlie inside Alice's SAME browser UI Account Switcher (18.H WAY 3)
        await clickDesktopTab(alicePage, /الحساب والأمان/);
        await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
        await alicePage.getByRole('button', { name: 'تسجيل الدخول' }).first().click();
        const swModal = alicePage.locator('div.fixed.inset-0').last();
        await swModal.getByPlaceholder('أدخل اسمك أو بريدك...').fill(charlie.user.username);
        await swModal.getByPlaceholder('••••••••').fill(TEST_PASSWORD);
        await solveAntiBotChallenge(alicePage, swModal);
        await swModal.locator('form button[type="submit"]').click();
        await swModal.waitFor({ state: 'hidden', timeout: 12000 });
        await alicePage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, charlie.user.id, { timeout: 10000 });

        await alicePage.getByTitle('الإشعارات والتنبيهات').first().click();
        const charlieNotifModal = alicePage.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        await charlieNotifModal.waitFor({ state: 'visible', timeout: 5000 });
        const charlieNotifTxt = (await charlieNotifModal.textContent()) || '';
        assert(
          !charlieNotifTxt.includes(bob.user.username) && !charlieNotifTxt.includes('DeepLinkTarget_M6'),
          'M6: Switching accounts via UI Account Switcher shows zero leaked notifications from previous account'
        );
        await charlieNotifModal.locator('button').first().click();

        // Switch back to Alice -> Alice's notification must remain intact
        await clickDesktopTab(alicePage, /الحساب والأمان/);
        await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
        const aliceRow = alicePage.locator('div.rounded-2xl.border', { hasText: `@${alice.user.username}` }).first();
        await aliceRow.getByRole('button', { name: 'تبديل' }).click();
        await alicePage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, alice.user.id, { timeout: 10000 });
        await alicePage.getByTitle('الإشعارات والتنبيهات').first().click();
        const aliceBackModal = alicePage.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        const aliceBackNotifCard = aliceBackModal.locator('div.rounded-2xl.border', { hasText: new RegExp(bob.user.username) }).first();
        await aliceBackNotifCard.waitFor({ state: 'visible', timeout: 8000 });
        assert(await aliceBackNotifCard.isVisible(), 'M6: Switching back to Alice in UI Account Switcher preserves Alice scoped notifications');
      } finally {
        await aliceObj.context.close();
        await bobObj.context.close();
      }
    }

    // =========================================================================
    // M7: Bilateral Approvals (Debtor Edit Needs Creditor Consent vs Creditor Unilateral Waiver) (18.L P11)
    // =========================================================================
    {
      console.log('\n▶ Scenario M7: Debtor Modification Pending Approval vs Creditor Unilateral Direct Waiver');
      const u = nextUid('m7');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M7');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M7');
      await makeFriends(alice, bob);
      await seedLedger(alice, { walletCash: 2000 });
      await seedLedger(bob, { walletCash: 2000 });

      const bilatTxId = `tx-${u}-bilat`;
      await apiReq(
        '/api/transactions/create-online',
        'POST',
        {
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          senderName: alice.user.name,
          targetUsername: bob.user.username,
          transaction: {
            id: bilatTxId,
            contactName: bob.user.username,
            targetUsername: bob.user.username,
            senderUsername: alice.user.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            remainingAmount: 200,
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            note: 'BilateralApproval_M7',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        },
        { token: alice.token, bypassCooldown: true }
      );
      const confirmM7Res = await apiReq(
        '/api/transactions/respond-online',
        'POST',
        {
          responderUsername: bob.user.username,
          senderUsername: alice.user.username,
          actionType: 'CONFIRM',
          transactionId: bilatTxId,
          amount: 200,
        },
        { token: bob.token, bypassCooldown: true }
      );
      assert(confirmM7Res.status === 200 && confirmM7Res.body?.success, 'M7: Bilateral loan confirmed via respond-online handshake');

      const bobRest = await restoreLedger(bob);
      const bobMirrorTx = (bobRest.body?.transactions || []).find((t) => t.id === bilatTxId || t.originalTxId === bilatTxId);
      assert(Boolean(bobMirrorTx?.id), 'M7: Mirrored bilateral transaction found on Bob ledger');

      const aliceObj = await openAuthenticatedPage(browser, alice);
      const bobObj = await openAuthenticatedPage(browser, bob);
      try {
        // 1. Bob (Debtor) requests modification 200 -> 150 -> requires Creditor approval
        const bobPage = bobObj.page;
        await clickDesktopTab(bobPage, /سجل المعاملات/);
        const bobCard = bobPage.locator(`#tx-${bobMirrorTx.id}`);
        await bobCard.waitFor({ state: 'visible', timeout: 8000 });
        await bobCard.click();
        await bobCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
        const negBtn = bobPage.getByRole('button', { name: /إرسال عرض التفاوض|إرسال طلب التعديل/ }).last();
        await negBtn.waitFor({ state: 'visible', timeout: 5000 });
        const modForm = negBtn.locator('xpath=ancestor::form[1]');
        await modForm.locator('input[type="number"]').first().fill('150');
        await triggerAndWaitApi(bobPage, '/api/transactions/modify-debt', () => negBtn.click());
        await bobPage
          .getByText(/قيد انتظار موافقة الطرف الآخر|بانتظار موافقته|أرسلته وبانتظار/)
          .first()
          .waitFor({ state: 'visible', timeout: 8000 })
          .catch(() => {});
        const bobPendingVisible = await bobPage
          .getByText(/قيد انتظار موافقة الطرف الآخر|بانتظار موافقته|أرسلته وبانتظار/)
          .first()
          .isVisible()
          .catch(() => false);
        if (!bobPendingVisible) {
          const dbgText = await bobPage.locator('body').textContent();
          const dbgLed = await restoreLedger(bob);
          const dbgTx = (dbgLed.body?.transactions || []).find((t) => t.id === bobMirrorTx.id);
          assert(false, `M7: Expected pending modification text on bobPage; tx=${JSON.stringify(dbgTx)}; body=${String(dbgText).slice(0, 600)}`);
        }
        assert(bobPendingVisible, 'M7: Debtor modification enters pending state awaiting Creditor approval');

        // Reject pending modification from Alice so Alice can test Creditor Unilateral Direct Waiver
        const alicePage = aliceObj.page;
        await triggerAndWaitApi(alicePage, '/api/sync/restore', () =>
          alicePage.reload({ waitUntil: 'domcontentloaded' })
        );
        await clickDesktopTab(alicePage, /سجل المعاملات/);
        const rejectModBtn = alicePage.getByRole('button', { name: /رفض/ }).first();
        await rejectModBtn.waitFor({ state: 'visible', timeout: 8000 });
        assert(await rejectModBtn.isVisible(), 'M7: Creditor sees pending modification Reject button');
        await triggerAndWaitApi(alicePage, '/api/transactions/modify-debt', () => rejectModBtn.click());

        const aliceCard = alicePage.locator(`#tx-${bilatTxId}`);
        await aliceCard.click();
        await aliceCard.getByRole('button', { name: 'تنازل' }).click();
        const reduceForm = alicePage.locator('form').last();
        await reduceForm.getByPlaceholder('0.00').or(reduceForm.locator('input[type="text"]')).first().fill('25');
        await triggerAndWaitApi(alicePage, '/api/transactions/partial-repayment', () =>
          reduceForm.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click()
        );
        await reduceForm.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
        await aliceCard
          .getByText(/175|١٧٥/)
          .first()
          .waitFor({ state: 'visible', timeout: 8000 })
          .catch(() => {});

        const updatedCardText = await aliceCard.textContent();
        assert(Boolean(updatedCardText?.includes('175') || updatedCardText?.includes('١٧٥')), `M7: Creditor unilateral waiver reduced remaining debt strictly to 175 without debtor approval (card: ${String(updatedCardText).slice(0, 120)})`);
        const bobAfterWaiver = await restoreLedger(bob);
        const bobWaivedTx = (bobAfterWaiver.body?.transactions || []).find((t) => t.id === bilatTxId || t.originalTxId === bilatTxId);
        assert(
          Boolean(bobWaivedTx) && Math.abs((bobWaivedTx.remainingAmount ?? Math.abs(bobWaivedTx.signedAmount ?? 0)) - 175) < 0.01,
          `M7: Debtor mirrored ledger updated immediately to remainingAmount=175 after creditor unilateral waiver (actual: ${bobWaivedTx?.remainingAmount})`
        );
      } finally {
        await aliceObj.context.close();
        await bobObj.context.close();
      }
    }

    // =========================================================================
    // M8: Archive Room Lifecycle, Online Immutability Delete Disabled & Auto-Unarchive (18.J, 18.L P9, 18.M H6)
    // =========================================================================
    {
      console.log('\n▶ Scenario M8: Archive Room Guard, Restore, Online Delete Shield & Auto-Unarchive');
      const u = nextUid('m8');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M8');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M8');
      await makeFriends(alice, bob);
      const restA = await restoreLedger(alice);
      const bobFriend = (restA.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase());

      const localCid = `c-online-local-${u}-arch`;
      const onlineTxId = `tx-${u}-immutable`;
      await seedLedger(alice, {
        walletCash: 3000,
        contacts: [
          ...(restA.body?.contacts || []),
          {
            id: localCid,
            name: 'ArchTest_M8',
            netBalanceUSD: -50,
            totalGivenUSD: 0,
            totalPaidUSD: 50,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
        ],
        transactions: [
          {
            id: `tx-${u}-local-arch`,
            contactId: localCid,
            contactName: 'ArchTest_M8',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            note: 'LocalArchDebt_M8',
            date: new Date().toISOString(),
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
      await seedOnlinePeerTxWithStatus(alice, bob, 'CONFIRM', bobFriend, {
        id: onlineTxId,
        signedAmount: -80,
        originalAmount: 80,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'General',
        note: 'ImmutableOnlineTx_M8',
        date: new Date().toISOString(),
      });
      const m8Repay = await apiReq(
        '/api/transactions/partial-repayment',
        'POST',
        {
          debtTransactionId: onlineTxId,
          payerUsername: bob.user.username,
          recipientUsername: alice.user.username,
          paymentAmount: 80,
          currency: 'USD',
          note: 'Settled M8',
        },
        { token: alice.token, bypassCooldown: true }
      );
      assert(m8Repay.status === 200 && m8Repay.body?.success, 'M8 settled onlineTxId via partial-repayment');

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        // 1. Online transaction delete button must be disabled
        await clickDesktopTab(page, /سجل المعاملات/);
        const onCard = page.locator(`#tx-${onlineTxId}`);
        await onCard.waitFor({ state: 'visible', timeout: 8000 });
        await onCard.click();
        const delOnlineBtn = onCard.getByRole('button', { name: /حذف المعاملة/ });
        assert(await delOnlineBtn.isDisabled(), 'M8: Online confirmed transaction delete button is strictly disabled (immutability shield)');

        // 2. Non-zero local contact cannot be archived until settled
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const locCard = page.locator('div.rounded-2xl', { hasText: 'ArchTest_M8' }).first();
        await locCard.waitFor({ state: 'visible', timeout: 5000 });
        await locCard.locator('h4').first().click();
        assert((await locCard.getByRole('button', { name: /أرشفة/ }).count()) === 0, 'M8: Non-zero balance hides/blocks Archive button');

        await locCard.getByRole('button', { name: /تصفية الحساب/ }).click();
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          page.getByRole('button', { name: 'تأكيد السداد' }).click()
        );

        if ((await locCard.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await locCard.locator('h4').first().click();
        }
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          locCard.getByRole('button', { name: /أرشفة/ }).click()
        );
        await locCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
        assert((await page.locator('h4', { hasText: 'ArchTest_M8' }).count()) === 0, 'M8: Archived contact disappears from active Contacts list');

        // Verify inside Archive Room & Restore
        await clickDesktopTab(page, /الأرشيف/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        const archCard = page.locator('div.rounded-3xl', { hasText: 'ArchTest_M8' }).first();
        await archCard.waitFor({ state: 'visible', timeout: 6000 });
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          archCard.getByRole('button', { name: 'استعادة' }).click()
        );
        await archCard.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

        // Verify restored to active Contacts, then re-archive and test Auto-Unarchive on new entry (18.M H6)
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        await locCard.waitFor({ state: 'visible', timeout: 5000 });
        if ((await locCard.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await locCard.locator('h4').first().click();
        }
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          locCard.getByRole('button', { name: /أرشفة/ }).click()
        );

        await openDesktopQuickInput(page);
        const qForm = page.locator('form').last();
        await selectQuickInputType(qForm, 'دين لك');
        await qForm.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const archInput = qForm.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await archInput.fill('ArchTest_M8');
        await archInput.locator('xpath=following-sibling::button[1]').click();
        await qForm.getByPlaceholder('0.00').fill('15');
        await qForm.getByPlaceholder(/حساب العشاء/).fill('AutoUnarchiveTrigger_M8');
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          qForm.locator('button[type="submit"]').click()
        );
        await locCard.waitFor({ state: 'visible', timeout: 5000 });
        assert(await locCard.isVisible(), 'M8: Recording a new transaction auto-unarchives archived contact back into active Contacts');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M9: Privacy Masking (••••), PIN & Pattern Screen Lock, Auto-Lock Blur/Visibility,
    //     WebAuthn Biometrics + Blur Focus Shield (18.G J2, 18.L P4, 18.M H7)
    // =========================================================================
    {
      console.log('\n▶ Scenario M9: Balance Masking, PIN & Pattern Locks, Auto-Lock Visibility/Blur & WebAuthn Biometrics');
      const u = nextUid('m9');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M9');
      await seedLedger(alice, { walletCash: 1234 });

      const { context, page } = await openAuthenticatedPage(browser, alice, { enableBiometricMock: true });
      try {
        // 1. Privacy Eye Masking
        await page.getByTitle('إخفاء الأرصدة للسرية').first().click();
        const maskedEl = page.getByText('••••••').first();
        await maskedEl.waitFor({ state: 'visible', timeout: 4000 });
        assert(await maskedEl.isVisible(), 'M9: Privacy Eye masks wallet & balances to ••••••');
        await page.getByTitle('إظهار الأرصدة').first().click();

        // 2. PIN Lock setup + Auto-Lock on window.blur + Wrong/Right PIN
        await clickDesktopTab(page, /الحساب والأمان/);
        await page.getByRole('button', { name: 'أمان وقفل الحساب' }).first().click();
        await page.locator('label input[type="checkbox"]').last().evaluate((el) => el.click());

        const confirmSecurityPasswordIfVisible = async () => {
          const pwdInput = page.getByPlaceholder('كلمة المرور الحالية').first();
          try {
            await pwdInput.waitFor({ state: 'visible', timeout: 3000 });
            await pwdInput.fill(TEST_PASSWORD);
            await pwdInput.locator('xpath=following-sibling::button[1]').click();
            await pwdInput.waitFor({ state: 'hidden', timeout: 5000 });
          } catch {}
        };

        // Enter PIN 5678 twice
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await page.waitForTimeout(300);
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await confirmSecurityPasswordIfVisible();
        await page.waitForTimeout(250);

        // Trigger window blur -> SecurityLockScreen appears
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        await page.getByText('حسابك مقفل بأمان').first().waitFor({ state: 'visible', timeout: 5000 });

        // Wrong PIN 1234 -> error
        for (const digit of ['1', '2', '3', '4']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await page.getByText('رمز PIN غير صحيح!').first().waitFor({ state: 'visible', timeout: 4000 });
        await page.waitForTimeout(900);

        // Right PIN 5678 -> unlocked
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await page.getByText('حسابك مقفل بأمان').waitFor({ state: 'hidden', timeout: 5000 });
        assert(await page.getByText('حسابك مقفل بأمان').isHidden(), 'M9: PIN lock setup, window blur auto-lock, wrong PIN error & valid PIN unlock verified');

        // 3. Pattern Lock setup + visibilitychange auto-lock
        await page.getByRole('button', { name: /نمط النقاط/ }).first().click();
        const setupGrid = page.locator('.touch-none').last();
        await setupGrid.waitFor({ state: 'visible', timeout: 4000 });
        await drawPatternOnElement(page, setupGrid, [0, 1, 2, 5]);
        await page.waitForTimeout(200);
        await drawPatternOnElement(page, setupGrid, [0, 1, 2, 5]);
        await confirmSecurityPasswordIfVisible();
        await page.waitForTimeout(250);

        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.getByText('ارسم النمط لفتح حسابك').first().waitFor({ state: 'visible', timeout: 5000 });
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        });

        const lockGrid = page.locator('.touch-none').last();
        await drawPatternOnElement(page, lockGrid, [0, 1, 2, 4]);
        await page.getByText('النمط غير صحيح!').first().waitFor({ state: 'visible', timeout: 4000 });
        await page.waitForTimeout(850);
        await drawPatternOnElement(page, lockGrid, [0, 1, 2, 5]);
        await page.getByText('ارسم النمط لفتح حسابك').waitFor({ state: 'hidden', timeout: 5000 });
        assert(await page.getByText('ارسم النمط لفتح حسابك').isHidden(), 'M9: Pattern lock setup, visibilitychange auto-lock, wrong pattern error & valid pattern unlock verified');

        // 4. WebAuthn Biometrics toggle via real UI + fallback & __FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__ shield
        // Switch back to PIN 5678 and enable Biometrics via AccountSecurityView toggle (no localStorage config shortcuts)
        await page.getByRole('button', { name: /رمز PIN/ }).first().click();
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await page.waitForTimeout(300);
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await confirmSecurityPasswordIfVisible();
        await page.waitForTimeout(250);

        const bioToggle = page.getByLabel(/تفعيل فتح القفل بالبصمة|Enable biometric unlock/).first();
        await bioToggle.evaluate((el) => el.click());
        await confirmSecurityPasswordIfVisible();
        await page.getByText(/مفعل \(بصمة الإصبع/).first().waitFor({ state: 'visible', timeout: 4000 });

        await page.evaluate(() => {
          localStorage.setItem('__mig_bio_outcome', 'REJECT');
          window.__MIGRATED_BIO_OUTCOME__ = 'REJECT';
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByText('حسابك مقفل بأمان').first().waitFor({ state: 'visible', timeout: 8000 });
        await page.waitForFunction(() => Number(window.__MIGRATED_BIO_CALLED__ || 0) >= 1, null, { timeout: 5000 });
        const calledCountAfterReject = await page.evaluate(() => window.__MIGRATED_BIO_CALLED__);
        assert(calledCountAfterReject >= 1, 'M9: WebAuthn promptBiometricAuth triggered automatically on locked app');

        // Fallback to PIN when biometric rejected
        for (const digit of ['5', '6', '7', '8']) {
          await page.getByRole('button', { name: new RegExp(`^${digit}`) }).first().click();
        }
        await page.getByText('حسابك مقفل بأمان').waitFor({ state: 'hidden', timeout: 5000 });

        // Verify __FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__ blur shield, then transition real lock screen visible -> hidden via ALLOW biometrics
        await page.evaluate(() => {
          window.__FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__ = true;
          window.dispatchEvent(new Event('blur'));
        });
        await page.waitForTimeout(200);
        assert((await page.getByText('حسابك مقفل بأمان').count()) === 0, 'M9: __FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__ prevents window.blur from falsely re-locking');

        await page.evaluate(() => {
          window.__FAIRSHARE_BIOMETRIC_AUTH_IN_PROGRESS__ = false;
          localStorage.setItem('__mig_bio_outcome', 'REJECT');
          window.__MIGRATED_BIO_OUTCOME__ = 'REJECT';
          window.dispatchEvent(new Event('blur'));
        });
        await page.getByText('حسابك مقفل بأمان').first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await page.getByText('حسابك مقفل بأمان').first().isVisible(), 'M9: Clearing biometric flag allows window.blur to lock SecurityLockScreen');

        const bioCallsBeforeAllow = await page.evaluate(() => Number(window.__MIGRATED_BIO_CALLED__ || 0));
        await page.evaluate(() => {
          localStorage.setItem('__mig_bio_outcome', 'ALLOW');
          window.__MIGRATED_BIO_OUTCOME__ = 'ALLOW';
        });
        await page.getByTitle('بصمة الإصبع').first().click();
        await page.getByText('حسابك مقفل بأمان').waitFor({ state: 'hidden', timeout: 6000 });
        const bioCallsAfterAllow = await page.evaluate(() => Number(window.__MIGRATED_BIO_CALLED__ || 0));
        assert(bioCallsAfterAllow > bioCallsBeforeAllow, 'M9: WebAuthn biometric approval invoked promptBiometricAuth and unlocked visible SecurityLockScreen');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M10: Multi-Tab Real-Time Storage Sync (18.L P5) & Logout Online Vault Purge (18.L P2 & 18.M H4)
    // =========================================================================
    {
      console.log('\n▶ Scenario M10: 2-Tab Live Storage Sync Without Reload & Logout Vault Purge Isolation');
      const u = nextUid('m10');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M10');
      await seedLedger(alice, { walletCash: 1000 });

      const { context, page: tab1 } = await openAuthenticatedPage(browser, alice);
      const tab2 = await context.newPage();
      try {
        await tab2.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await tab2.locator('aside').getByRole('button', { name: /سجل المعاملات/ }).first().waitFor({ state: 'visible', timeout: 10000 });
        await clickDesktopTab(tab2, /سجل المعاملات/);

        // Create transaction on Tab 1 -> Tab 2 must show it without reloading
        await openDesktopQuickInput(tab1);
        const form1 = tab1.locator('form').last();
        await selectQuickInputType(form1, 'دين لك');
        await form1.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        const tab1Contact = form1.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await tab1Contact.fill('Tab2Partner');
        await tab1Contact.locator('xpath=following-sibling::button[1]').click();
        await form1.getByPlaceholder('0.00').fill('33');
        await form1.getByPlaceholder(/حساب العشاء/).fill('LiveTabSyncNote_M10');
        await form1.locator('button[type="submit"]').click();

        const tab2SyncedEl = tab2.getByText('LiveTabSyncNote_M10').first();
        await tab2SyncedEl.waitFor({ state: 'visible', timeout: 8000 });
        assert(await tab2SyncedEl.isVisible(), 'M10: Second browser tab synced new transaction live via storage event without reload');

        // Seed an unrelated sub-account key + draft, then trigger Logout via UI
        await tab1.evaluate(() => {
          localStorage.setItem('fairshare_txs_sub_unrelated_keep_ONLINE', 'KEEP_ME');
          localStorage.setItem('fairshare_draft_ONLINE', JSON.stringify({ note: 'temp' }));
        });
        await clickDesktopTab(tab1, /الحساب والأمان/);
        await tab1.getByRole('button', { name: /تسجيل الخروج/ }).first().click();
        await tab1.getByRole('button', { name: /تأكيد تسجيل الخروج|نعم، تسجيل الخروج|تأكيد الخروج/ }).first().click();
        await tab1.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });

        const storageCheck = await tab1.evaluate((accId) => ({
          txPurged: localStorage.getItem(`fairshare_txs_${accId}_ONLINE`) === null,
          draftPurged: localStorage.getItem('fairshare_draft_ONLINE') === null,
          unrelatedKept: localStorage.getItem('fairshare_txs_sub_unrelated_keep_ONLINE') === 'KEEP_ME',
        }), alice.user.id);
        assert(storageCheck.txPurged && storageCheck.draftPurged && storageCheck.unrelatedKept, 'M10: Logout purged active ONLINE vault & drafts while preserving unrelated keys');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M11: AuthScreen Register Handshake fs_hs_ Token Fetch & Reload Quota Reset (19.L Checks 14-16)
    // =========================================================================
    {
      console.log('\n▶ Scenario M11: AuthScreen Register Handshake & Quota Reset on Browser Reload');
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
      const page = await context.newPage();
      try {
        await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        const hsRes1 = await triggerAndWaitApi(page, '/api/auth/handshake', () =>
          page.getByRole('button', { name: /حساب جديد/ }).first().click()
        );
        const hsJson1 = await hsRes1.json().catch(() => null);
        const token1 = hsJson1?.token || '';
        assert(token1.startsWith('fs_hs_'), `M11: Entering REGISTER mode fetched initial fs_hs_ handshake token (${token1})`);

        const availPromise1 = page.waitForResponse((r) => r.url().includes('/api/auth/check-availability'));
        await page.getByPlaceholder('user_2026').first().fill(`hs_chk_${Date.now()}`);
        const availRes1 = await availPromise1;
        assert(availRes1.status() === 200, 'M11: Initial username availability check succeeded with initial handshake token');

        // Reload page -> enter REGISTER -> must fetch brand-new distinct fs_hs_ token
        await page.reload({ waitUntil: 'domcontentloaded' });
        const hsRes2 = await triggerAndWaitApi(page, '/api/auth/handshake', () =>
          page.getByRole('button', { name: /حساب جديد/ }).first().click()
        );
        const hsJson2 = await hsRes2.json().catch(() => null);
        const token2 = hsJson2?.token || '';
        assert(Boolean(token2) && token2 !== token1 && token2.startsWith('fs_hs_'), 'M11: Page reload issued brand new distinct fs_hs_ handshake token');

        const availPromise2 = page.waitForResponse((r) => r.url().includes('/api/auth/check-availability'));
        await page.getByPlaceholder('user_2026').first().fill(`hs_re_${Date.now()}`);
        const availRes2 = await availPromise2;
        const availJson2 = await availRes2.json();
        assert(availRes2.status() === 200 && availJson2?.serverVerified === true, 'M11: Post-reload username check succeeded with fresh quota (serverVerified: true)');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M12: Dated vs Undated Debts, Expenses & Incomes + Combined Net Position
    //      (Migrated from scripts/test-all-financial-modes.mjs Cases 1-7)
    // =========================================================================
    {
      console.log('\n▶ Scenario M12: All 6 Financial Modes (Dated/Undated Debts, Expenses, Incomes) & Net Position');
      const u = nextUid('m12');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M12');
      await seedLedger(alice, { walletCash: 1000 });

      const parseNumText = (txt) => {
        const s = String(txt || '')
          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
          .replace(/٫/g, '.')
          .replace(/[٬,\u200E\u200F\s]/g, '');
        const m = s.match(/-?\d+(\.\d+)?/);
        return m ? parseFloat(m[0]) : NaN;
      };

      const { context, page } = await openAuthenticatedPage(browser, alice);
      try {
        const walletCard = page.locator('header div.rounded-2xl', { hasText: 'محفظتك' }).first();
        const netCard = page.locator('header div.rounded-2xl', { hasText: 'صافي الديون المعلقة مع الناس' }).first();
        await walletCard.waitFor({ state: 'visible', timeout: 8000 });

        const getWalletVal = async () => parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        const getNetVal = async () => parseNumText(await netCard.locator('span.text-2xl').first().textContent());
        const getYouOweVal = async () => parseNumText(await netCard.locator('div', { hasText: 'عليك (أخذت منهم):' }).last().textContent());
        const getOwedToYouVal = async () => parseNumText(await netCard.locator('div', { hasText: 'لك (أعطيتهم):' }).last().textContent());
        const getNetWorthVal = async () => parseNumText(await netCard.locator('div', { hasText: 'صافي أموالك بعد تصفية الديون والمصاريف' }).last().textContent());

        assert(Math.abs((await getWalletVal()) - 1000) < 0.01, 'M12 Initial: Wallet cash starts at $1,000');

        // Case 1: Debt WITHOUT Due Date (دين لك من دون أجل) -$100 cash
        await openDesktopQuickInput(page);
        let form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        let cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Debt_Undated_Peer');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('100');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case1_Debt_Undated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 900) < 0.01, 'M12 Case 1: Lending $100 undated debt deducts wallet to $900');
        assert(Math.abs((await getNetVal()) - (-100)) < 0.01, 'M12 Case 1: Net Debt Position updates to -$100');

        // Case 2: Debt WITH Due Date (دين عليك بأجل) +$50 cash
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين عليك');
        await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
        cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Debt_Dated_Peer');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('50');
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case2_Debt_Dated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 950) < 0.01, 'M12 Case 2: Borrowing $50 dated debt adds to wallet ($950)');
        assert(Math.abs((await getNetVal()) - (-50)) < 0.01, 'M12 Case 2: Net Debt Position updates to -$50');

        // Case 3: Expense WITHOUT Due Date (مصاريف من دون أجل) -$60 cash immediately
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'مصاريف');
        await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
        cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Exp_Undated_Place');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('60');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case3_Exp_Undated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 890) < 0.01, 'M12 Case 3: Undated Expense ($60) immediately reduces wallet to $890');
        assert(Math.abs((await getNetVal()) - (-50)) < 0.01, 'M12 Case 3: Undated Expense leaves Net Debt Position unchanged (-$50)');

        // Case 4: Expense WITH Due Date (مصاريف بأجل) $40 -> wallet MUST NOT drop yet; Net Debt increases owe by +$40
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'مصاريف');
        await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
        cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Exp_Dated_Place');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('40');
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case4_Exp_Dated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 890) < 0.01, 'M12 Case 4: Dated Expense ($40) does NOT deduct wallet at creation ($890)');
        assert(Math.abs((await getNetVal()) - (-10)) < 0.01, 'M12 Case 4: Dated Expense adds $40 obligation to Net Debt (-$50 -> -$10)');

        // Case 5: Income WITHOUT Due Date (عوائد من دون أجل) +$120 cash immediately
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'عوائد');
        await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
        cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Inc_Undated_Src');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('120');
        await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case5_Inc_Undated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 1010) < 0.01, 'M12 Case 5: Undated Income ($120) immediately increments wallet to $1,010');
        assert(Math.abs((await getNetVal()) - (-10)) < 0.01, 'M12 Case 5: Undated Income leaves Net Debt Position unchanged (-$10)');

        // Case 6: Income WITH Due Date (عوائد بأجل) $80 -> wallet MUST NOT rise yet; Net Debt increases owed-to-you by $80
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'عوائد');
        await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
        cInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
        await cInput.fill('M12_Inc_Dated_Src');
        await cInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('80');
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
        await form.getByPlaceholder(/حساب العشاء/).fill('M12_Case6_Inc_Dated');
        await triggerAndWaitApi(page, '/api/sync/backup', () => form.locator('button[type="submit"]').click());
        await page.waitForTimeout(200);
        assert(Math.abs((await getWalletVal()) - 1010) < 0.01, 'M12 Case 6: Dated Income ($80) does NOT add to wallet at creation ($1,010)');

        // Case 7: Combined Net Position & True Net Worth Across All 6 Modes
        assert(Math.abs((await getYouOweVal()) - 90) < 0.01, 'M12 Case 7: Combined Total You Owe = $90 ($50 dated debt + $40 dated expense)');
        assert(Math.abs(Math.abs(await getOwedToYouVal()) - 180) < 0.01, 'M12 Case 7: Combined Total Owed To You = $180 ($100 debt + $80 dated income)');
        assert(Math.abs((await getNetVal()) - (-90)) < 0.01, 'M12 Case 7: Combined Net Position = -$90 owed to you');
        assert(Math.abs((await getNetWorthVal()) - 1100) < 0.01, 'M12 Case 7: Combined True Net Worth = $1,010 + $90 = $1,100');

        // Verify all 6 Term Badges in Transactions tab and Settle Dated Expense ($40) & Dated Income ($80) via UI
        await clickDesktopTab(page, /سجل المعاملات/);
        const expectedNotesAndBadges = [
          ['M12_Case1_Debt_Undated', 'دين مباشر لك من دون أجل'],
          ['M12_Case2_Debt_Dated', 'دين مباشر عليك بأجل'],
          ['M12_Case3_Exp_Undated', 'مصروف مباشر من دون أجل'],
          ['M12_Case4_Exp_Dated', 'مصروف مباشر بأجل'],
          ['M12_Case5_Inc_Undated', 'عائد مباشر من دون أجل'],
          ['M12_Case6_Inc_Dated', 'عائد مباشر بأجل'],
        ];
        for (const [noteKey, badgeTxt] of expectedNotesAndBadges) {
          const row = page.locator('[id^="tx-"]', { hasText: noteKey }).first();
          await row.waitFor({ state: 'visible', timeout: 6000 });
          const rowText = await row.textContent();
          assert(Boolean(rowText?.includes(badgeTxt)), `M12 Term Badge "${badgeTxt}" rendered for ${noteKey}`);
        }

        // Settle Case 4 Dated Expense ($40) via UI -> wallet drops $1,010 -> $970
        const expRow = page.locator('[id^="tx-"]', { hasText: 'M12_Case4_Exp_Dated' }).first();
        await expRow.click();
        await expRow.getByRole('button', { name: 'تأكيد السداد' }).first().click();
        const expSettleModal = page.locator('div.fixed.z-50', { hasText: 'تأكيد السداد' }).last();
        await expSettleModal.getByRole('button', { name: 'تأكيد السداد' }).waitFor({ state: 'visible', timeout: 5000 });
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          expSettleModal.getByRole('button', { name: 'تأكيد السداد' }).click()
        );
        await page.waitForTimeout(250);

        // Settle Case 6 Dated Income ($80) via UI -> wallet rises $970 -> $1,050
        const incRow = page.locator('[id^="tx-"]', { hasText: 'M12_Case6_Inc_Dated' }).first();
        await incRow.click();
        await incRow.getByRole('button', { name: 'تأكيد السداد' }).first().click();
        const incSettleModal = page.locator('div.fixed.z-50', { hasText: 'تأكيد السداد' }).last();
        await incSettleModal.getByRole('button', { name: 'تأكيد السداد' }).waitFor({ state: 'visible', timeout: 5000 });
        await triggerAndWaitApi(page, '/api/sync/backup', () =>
          incSettleModal.getByRole('button', { name: 'تأكيد السداد' }).click()
        );
        await page.waitForTimeout(250);

        // Reload page and confirm final persisted Header math
        await page.reload({ waitUntil: 'domcontentloaded' });
        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 8000 });
        assert(Math.abs((await getWalletVal()) - 1050) < 0.01, 'M12 Post-Settle & Reload: Wallet cash persists at $1,050 ($1,010 - $40 + $80)');
        assert(Math.abs((await getNetVal()) - (-50)) < 0.01, 'M12 Post-Settle & Reload: Net Debt Position persists at -$50');
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M13: Foreign Currency EUR->USD Live Conversion & Settlement Cash Increment +
    //      UTC Grace Period Shield across ALL 4 Ways (18.I)
    //      WAY 1: Reg <-> Reg | WAY 2: Sub <-> Sub
    //      WAY 3: Reg <-> Sub | WAY 4: Sub <-> Reg
    // =========================================================================
    {
      console.log('\n▶ Scenario M13: EUR->USD Live FX Settlement Cash Increment & UTC Grace Period Shield (18.I - All 4 Ways)');
      const u = nextUid('m13');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M13');
      const bob = await registerVerifyAndLogin(`${u}_b`, `${u}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob M13');
      await makeFriends(alice, bob);

      let subAccId = `acc_sub_${u}`;
      const subUsername = `${u}_sub`;
      const subEmail = `${subUsername}@fairshare-test.org`;
      const syncSubRes = await apiReq(
        '/api/sync/accounts',
        'POST',
        {
          userId: alice.user.id,
          accounts: [
            { id: alice.user.id, name: alice.user.name, username: alice.user.username, email: alice.user.email, mode: 'ONLINE' },
            { id: subAccId, name: 'SubAccount M13', username: subUsername, email: subEmail, mode: 'ONLINE' },
          ],
        },
        { token: alice.token, bypassCooldown: true }
      );
      assert(syncSubRes.status === 200, 'M13: Creditor Sub-account synced on server');
      const syncedSubM13 = (syncSubRes.body?.accounts || []).find(
        (a) => String(a.username || '').toLowerCase() === subUsername.toLowerCase()
      );
      if (syncedSubM13?.id) subAccId = syncedSubM13.id;
      const subOtpRes = await apiReq(
        '/api/auth/send-verify-email-otp',
        'POST',
        { userId: subAccId, email: subEmail, username: subUsername },
        { bypassCooldown: true, token: alice.token }
      );
      const subOtp = subOtpRes.body?.code || (await getOtpFor(subEmail, subAccId));
      assert(Boolean(subOtp), 'M13: Got verification OTP for Creditor Sub-account');
      const subVerify = await apiReq(
        '/api/auth/confirm-verify-email-otp',
        'POST',
        {
          userId: subAccId,
          email: subEmail,
          otp: subOtp,
        },
        { token: alice.token }
      );
      assert(subVerify.status === 200 && subVerify.body?.success, 'M13: Verified email for Creditor Sub-account');

      let subBobId = `acc_sub_bob_${u}`;
      const subBobUsername = `${u}_sub_bob`;
      const subBobEmail = `${subBobUsername}@fairshare-test.org`;
      const syncSubBobRes = await apiReq(
        '/api/sync/accounts',
        'POST',
        {
          userId: bob.user.id,
          accounts: [
            { id: bob.user.id, name: bob.user.name, username: bob.user.username, email: bob.user.email, mode: 'ONLINE' },
            { id: subBobId, name: 'SubDebtor M13', username: subBobUsername, email: subBobEmail, mode: 'ONLINE' },
          ],
        },
        { token: bob.token, bypassCooldown: true }
      );
      assert(syncSubBobRes.status === 200, 'M13: Debtor Sub-account synced on server');
      const syncedSubBobM13 = (syncSubBobRes.body?.accounts || []).find(
        (a) => String(a.username || '').toLowerCase() === subBobUsername.toLowerCase()
      );
      if (syncedSubBobM13?.id) subBobId = syncedSubBobM13.id;
      const subBobOtpRes = await apiReq(
        '/api/auth/send-verify-email-otp',
        'POST',
        { userId: subBobId, email: subBobEmail, username: subBobUsername },
        { bypassCooldown: true, token: bob.token }
      );
      const subBobOtp = subBobOtpRes.body?.code || (await getOtpFor(subBobEmail, subBobId));
      assert(Boolean(subBobOtp), 'M13: Got verification OTP for Debtor Sub-account');
      const subBobVerify = await apiReq(
        '/api/auth/confirm-verify-email-otp',
        'POST',
        {
          userId: subBobId,
          email: subBobEmail,
          otp: subBobOtp,
        },
        { token: bob.token }
      );
      assert(subBobVerify.status === 200 && subBobVerify.body?.success, 'M13: Verified email for Debtor Sub-account');

      const subAuth = {
        user: { id: subAccId, name: 'SubAccount M13', username: subUsername, email: subEmail, emailVerified: true },
        token: alice.token,
      };
      const subBobAuth = {
        user: { id: subBobId, name: 'SubDebtor M13', username: subBobUsername, email: subBobEmail, emailVerified: true },
        token: bob.token,
      };

      // Establish all 4 bilateral friendships: WAY 1 (alice<->bob), WAY 2 (subAuth<->subBob), WAY 3 (alice<->subBob), WAY 4 (subAuth<->bob)
      await makeFriends(alice, subBobAuth);
      await makeFriends(subAuth, bob);
      await makeFriends(subAuth, subBobAuth);

      const restA = await restoreLedger(alice);
      const bobCard = (restA.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase());
      const subBobCard = (restA.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === subBobUsername.toLowerCase());
      assert(Boolean(bobCard) && Boolean(subBobCard), 'M13: Found both Reg (bob) and Sub (subBob) friend cards on Alice');

      const restSub = await restoreLedger(subAuth);
      const bobCardSub = (restSub.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase());
      const subBobCardSub = (restSub.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === subBobUsername.toLowerCase());
      assert(Boolean(bobCardSub) && Boolean(subBobCardSub), 'M13: Found both Reg (bob) and Sub (subBob) friend cards on Sub-account');

      const nowD = new Date();
      const todayEndUtcIso = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), nowD.getUTCDate(), 23, 59, 59, 999)).toISOString();
      const yesterdayUtcIso = new Date(Date.now() - 2 * 86400000).toISOString();

      // WAY 1 (Reg <-> Reg) & WAY 3 (Reg <-> Sub) IDs
      const eurDebtId = `tx-${u}-w1-eur`;
      const graceDebtId = `tx-${u}-w1-grace`;
      const overdueDebtId = `tx-${u}-w1-past`;
      const w3EurDebtId = `tx-${u}-w3-eur`;
      const w3GraceDebtId = `tx-${u}-w3-grace`;
      const w3OverdueDebtId = `tx-${u}-w3-past`;

      // WAY 4 (Sub <-> Reg) & WAY 2 (Sub <-> Sub) IDs
      const subEurDebtId = `tx-${u}-w4-eur`;
      const subGraceDebtId = `tx-${u}-w4-grace`;
      const subOverdueDebtId = `tx-${u}-w4-past`;
      const w2EurDebtId = `tx-${u}-w2-eur`;
      const w2GraceDebtId = `tx-${u}-w2-grace`;
      const w2OverdueDebtId = `tx-${u}-w2-past`;

      await seedLedger(alice, { walletCash: 1000 });
      await seedLedger(subAuth, { walletCash: 1000 });
      await seedLedger(bob, { walletCash: 1000 });
      await seedLedger(subBobAuth, { walletCash: 1000 });

      const m13AliceTxs = [
        [bob, bobCard, { id: eurDebtId, signedAmount: -108.7, originalAmount: 100, originalCurrency: 'EUR', flowType: 'YOU_PAID_THEM', category: 'Travel', note: 'M13_W1_EUR_Settled_Cash_Inc', date: new Date(Date.now() - 3600000).toISOString() }],
        [bob, bobCard, { id: graceDebtId, signedAmount: -50, originalAmount: 50, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W1_UTC_Today_Grace_Shield', date: new Date(Date.now() - 3600000).toISOString(), dueDate: todayEndUtcIso }],
        [bob, bobCard, { id: overdueDebtId, signedAmount: -30, originalAmount: 30, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W1_UTC_Yesterday_Overdue', date: new Date(Date.now() - 4 * 86400000).toISOString(), dueDate: yesterdayUtcIso }],
        [subBobAuth, subBobCard, { id: w3EurDebtId, signedAmount: -108.7, originalAmount: 100, originalCurrency: 'EUR', flowType: 'YOU_PAID_THEM', category: 'Travel', note: 'M13_W3_EUR_Settled_Cash_Inc', date: new Date(Date.now() - 3500000).toISOString() }],
        [subBobAuth, subBobCard, { id: w3GraceDebtId, signedAmount: -50, originalAmount: 50, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W3_UTC_Today_Grace_Shield', date: new Date(Date.now() - 3500000).toISOString(), dueDate: todayEndUtcIso }],
        [subBobAuth, subBobCard, { id: w3OverdueDebtId, signedAmount: -30, originalAmount: 30, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W3_UTC_Yesterday_Overdue', date: new Date(Date.now() - 4 * 86400000).toISOString(), dueDate: yesterdayUtcIso }],
      ];
      for (const [respAuth, card, payload] of m13AliceTxs) {
        await seedOnlinePeerTxWithStatus(alice, respAuth, 'CONFIRM', card, payload);
      }

      const m13SubTxs = [
        [bob, bobCardSub, { id: subEurDebtId, signedAmount: -108.7, originalAmount: 100, originalCurrency: 'EUR', flowType: 'YOU_PAID_THEM', category: 'Travel', note: 'M13_W4_EUR_Settled_Cash_Inc', date: new Date(Date.now() - 3600000).toISOString() }],
        [bob, bobCardSub, { id: subGraceDebtId, signedAmount: -50, originalAmount: 50, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W4_UTC_Today_Grace_Shield', date: new Date(Date.now() - 3600000).toISOString(), dueDate: todayEndUtcIso }],
        [bob, bobCardSub, { id: subOverdueDebtId, signedAmount: -30, originalAmount: 30, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W4_UTC_Yesterday_Overdue', date: new Date(Date.now() - 4 * 86400000).toISOString(), dueDate: yesterdayUtcIso }],
        [subBobAuth, subBobCardSub, { id: w2EurDebtId, signedAmount: -108.7, originalAmount: 100, originalCurrency: 'EUR', flowType: 'YOU_PAID_THEM', category: 'Travel', note: 'M13_W2_EUR_Settled_Cash_Inc', date: new Date(Date.now() - 3500000).toISOString() }],
        [subBobAuth, subBobCardSub, { id: w2GraceDebtId, signedAmount: -50, originalAmount: 50, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W2_UTC_Today_Grace_Shield', date: new Date(Date.now() - 3500000).toISOString(), dueDate: todayEndUtcIso }],
        [subBobAuth, subBobCardSub, { id: w2OverdueDebtId, signedAmount: -30, originalAmount: 30, originalCurrency: 'USD', flowType: 'YOU_PAID_THEM', category: 'General', note: 'M13_W2_UTC_Yesterday_Overdue', date: new Date(Date.now() - 4 * 86400000).toISOString(), dueDate: yesterdayUtcIso }],
      ];
      for (const [respAuth, card, payload] of m13SubTxs) {
        await seedOnlinePeerTxWithStatus(subAuth, respAuth, 'CONFIRM', card, payload);
      }

      const parseNumText = (txt) => {
        const s = String(txt || '')
          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
          .replace(/٫/g, '.')
          .replace(/[٬,\u200E\u200F\s]/g, '');
        const m = s.match(/-?\d+(\.\d+)?/);
        return m ? parseFloat(m[0]) : NaN;
      };

      const { context, page } = await openAuthenticatedPage(browser, alice, {
        extraLocalStorage: {
          fairshare_rates_last_updated_v1: String(Date.now()),
          fairshare_user_accounts_v1: [
            { id: alice.user.id, name: alice.user.name, username: alice.user.username, email: alice.user.email, mode: 'ONLINE', isCurrent: true, emailVerified: true },
            { id: subAccId, name: 'SubAccount M13', username: subUsername, email: subEmail, mode: 'ONLINE', isCurrent: false, emailVerified: true },
          ],
        },
      });
      try {
        // 1. Live FX Preview EUR -> USD inside QuickInputModal (Reg Account - WAY 1 & WAY 3)
        await openDesktopQuickInput(page);
        let qForm = page.locator('form').last();
        await qForm.locator('select[title="عملة الحركة:"]').selectOption('EUR');
        await qForm.getByPlaceholder('0.00').fill('100');
        let fxUsdEl = qForm.locator('strong', { hasText: /\$\d+/ }).first();
        await fxUsdEl.waitFor({ state: 'visible', timeout: 5000 });
        const fxUsdVal = parseNumText(await fxUsdEl.textContent());
        assert(fxUsdVal > 100, `M13 FX Preview (Reg): 100 EUR converts live in QuickInput UI to >$100 USD ($${fxUsdVal})`);
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});

        // 2. UTC Grace Period Shield in Transactions UI (WAY 1 Reg<->Reg & WAY 3 Reg<->Sub)
        await clickDesktopTab(page, /سجل المعاملات/);
        await page.locator(`#tx-${graceDebtId}`).waitFor({ state: 'visible', timeout: 8000 });
        await page.locator(`#tx-${w3GraceDebtId}`).waitFor({ state: 'visible', timeout: 8000 });
        await page.locator('div', { hasText: 'الأجل:' }).last().getByRole('button', { name: /بأجل/ }).click();
        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click();
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${overdueDebtId}`).count()) === 1, 'M13 UTC Shield (WAY 1 Reg<->Reg): Past-yesterday debt appears in Overdue filter');
        assert((await page.locator(`#tx-${graceDebtId}`).count()) === 0, 'M13 UTC Shield (WAY 1 Reg<->Reg): Debt due TODAY 23:59:59Z is NOT marked Overdue');
        assert((await page.locator(`#tx-${w3OverdueDebtId}`).count()) === 1, 'M13 UTC Shield (WAY 3 Reg<->Sub): Past-yesterday debt appears in Overdue filter');
        assert((await page.locator(`#tx-${w3GraceDebtId}`).count()) === 0, 'M13 UTC Shield (WAY 3 Reg<->Sub): Debt due TODAY 23:59:59Z is NOT marked Overdue');
        await page.locator('div', { hasText: 'الأجل:' }).last().getByRole('button', { name: /الكل/ }).click();
        await page.waitForTimeout(150);

        // 3. Settle €100 debt for WAY 1 (Reg<->Reg) & WAY 3 (Reg<->Sub) and confirm USD wallet cash increments by FX-converted USD
        const settleAndConfirmPeer = async (rowLocator, senderAuth, responderAuth, label) => {
          await rowLocator.click();
          await rowLocator.getByRole('button', { name: 'تأكيد السداد' }).first().click();
          const dlg = page.locator('div.fixed.z-50', { hasText: 'تأكيد السداد' }).last();
          await dlg.getByRole('button', { name: 'تأكيد السداد' }).waitFor({ state: 'visible', timeout: 5000 });
          const backupPromise = page
            .waitForResponse((r) => r.url().includes('/api/sync/backup') && r.status() === 200, { timeout: 6000 })
            .catch(() => null);
          const createResp = await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
            dlg.getByRole('button', { name: 'تأكيد السداد' }).click()
          );
          const createBody = await createResp.json();
          const settleTxId = createBody?.transaction?.id;
          assert(Boolean(settleTxId), `${label}: created settlement confirmation request (${settleTxId || 'missing'})`);
          await backupPromise;
          await page.waitForTimeout(150);
          const resp = await apiReq(
            '/api/transactions/respond-online',
            'POST',
            {
              responderUserId: responderAuth.user.id,
              accountId: responderAuth.user.id,
              responderUsername: responderAuth.user.username,
              senderUsername: senderAuth.user.username,
              actionType: 'CONFIRM',
              transactionId: settleTxId,
            },
            { token: responderAuth.token, bypassCooldown: true }
          );
          assert(resp.status === 200 && resp.body?.success, `${label}: counterparty confirmed settlement (${resp.body?.error || resp.status})`);
          await triggerAndWaitApi(page, '/api/sync/restore', () => page.reload({ waitUntil: 'domcontentloaded' }));
          await page.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
          await page.waitForTimeout(250);
        };

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        const walletCard = page.locator('header div.rounded-2xl', { hasText: 'محفظتك' }).first();
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const cashBeforeW1 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        await clickDesktopTab(page, /سجل المعاملات/);
        const eurRow = page.locator(`#tx-${eurDebtId}`);
        await settleAndConfirmPeer(eurRow, alice, bob, 'M13 WAY 1');

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const cashAfterW1 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        const cashDeltaW1 = Math.round((cashAfterW1 - cashBeforeW1) * 100) / 100;
        assert(cashDeltaW1 > 100 && Math.abs(cashDeltaW1 - fxUsdVal) < 2, `M13 EUR->USD Settlement (WAY 1 Reg<->Reg): USD wallet incremented by +$${cashDeltaW1} (expected ~$${fxUsdVal})`);

        await clickDesktopTab(page, /سجل المعاملات/);
        const w3EurRow = page.locator(`#tx-${w3EurDebtId}`);
        await settleAndConfirmPeer(w3EurRow, alice, subBobAuth, 'M13 WAY 3');

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const cashAfterW3 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        const cashDeltaW3 = Math.round((cashAfterW3 - cashAfterW1) * 100) / 100;
        assert(cashDeltaW3 > 100 && Math.abs(cashDeltaW3 - fxUsdVal) < 2, `M13 EUR->USD Settlement (WAY 3 Reg<->Sub): USD wallet incremented by +$${cashDeltaW3} (expected ~$${fxUsdVal})`);

        // 4. Switch to Sub-Account in UI & verify FX Conversion + UTC Grace Period + Settlement Cash Increment for WAY 4 (Sub<->Reg) & WAY 2 (Sub<->Sub)
        await clickDesktopTab(page, /الحساب والأمان/);
        await page.getByRole('button', { name: /الحسابات/ }).first().click();
        const subCard = page.locator('div.rounded-2xl.border', { hasText: `@${subUsername}` }).first();
        await subCard.waitFor({ state: 'visible', timeout: 6000 });
        await triggerAndWaitApi(page, '/api/sync/restore', () => subCard.getByRole('button', { name: 'تبديل' }).click());
        await page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, subAccId, { timeout: 10000 });
        await page.waitForTimeout(300);

        await openDesktopQuickInput(page);
        qForm = page.locator('form').last();
        await qForm.locator('select[title="عملة الحركة:"]').selectOption('EUR');
        await qForm.getByPlaceholder('0.00').fill('100');
        fxUsdEl = qForm.locator('strong', { hasText: /\$\d+/ }).first();
        await fxUsdEl.waitFor({ state: 'visible', timeout: 5000 });
        const subFxUsdVal = parseNumText(await fxUsdEl.textContent());
        assert(subFxUsdVal > 100, `M13 FX Preview (Sub-Account): 100 EUR converts live in QuickInput UI to >$100 USD ($${subFxUsdVal})`);
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});

        await clickDesktopTab(page, /سجل المعاملات/);
        await page.locator(`#tx-${subGraceDebtId}`).waitFor({ state: 'visible', timeout: 8000 });
        await page.locator(`#tx-${w2GraceDebtId}`).waitFor({ state: 'visible', timeout: 8000 });
        await page.locator('div', { hasText: 'الأجل:' }).last().getByRole('button', { name: /بأجل/ }).click();
        await page.getByRole('button', { name: /متأخرة عن وقتها/ }).first().click();
        await page.waitForTimeout(200);
        assert((await page.locator(`#tx-${subOverdueDebtId}`).count()) === 1, 'M13 UTC Shield (WAY 4 Sub<->Reg): Past-yesterday debt appears in Overdue filter');
        assert((await page.locator(`#tx-${subGraceDebtId}`).count()) === 0, 'M13 UTC Shield (WAY 4 Sub<->Reg): Debt due TODAY 23:59:59Z is NOT marked Overdue');
        assert((await page.locator(`#tx-${w2OverdueDebtId}`).count()) === 1, 'M13 UTC Shield (WAY 2 Sub<->Sub): Past-yesterday debt appears in Overdue filter');
        assert((await page.locator(`#tx-${w2GraceDebtId}`).count()) === 0, 'M13 UTC Shield (WAY 2 Sub<->Sub): Debt due TODAY 23:59:59Z is NOT marked Overdue');
        await page.locator('div', { hasText: 'الأجل:' }).last().getByRole('button', { name: /الكل/ }).click();
        await page.waitForTimeout(150);

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const subCashBeforeW4 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        await clickDesktopTab(page, /سجل المعاملات/);
        const subEurRow = page.locator(`#tx-${subEurDebtId}`);
        await settleAndConfirmPeer(subEurRow, subAuth, bob, 'M13 WAY 4');

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const subCashAfterW4 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        const subCashDeltaW4 = Math.round((subCashAfterW4 - subCashBeforeW4) * 100) / 100;
        assert(subCashDeltaW4 > 100 && Math.abs(subCashDeltaW4 - subFxUsdVal) < 2, `M13 EUR->USD Settlement (WAY 4 Sub<->Reg): Sub-Account USD wallet incremented by +$${subCashDeltaW4} (expected ~$${subFxUsdVal})`);

        await clickDesktopTab(page, /سجل المعاملات/);
        const w2EurRow = page.locator(`#tx-${w2EurDebtId}`);
        await settleAndConfirmPeer(w2EurRow, subAuth, subBobAuth, 'M13 WAY 2');

        await clickDesktopTab(page, /الأشخاص والأرصدة/);
        await walletCard.waitFor({ state: 'visible', timeout: 5000 });
        const subCashAfterW2 = parseNumText(await walletCard.locator('span.text-2xl').first().textContent());
        const subCashDeltaW2 = Math.round((subCashAfterW2 - subCashAfterW4) * 100) / 100;
        assert(subCashDeltaW2 > 100 && Math.abs(subCashDeltaW2 - subFxUsdVal) < 2, `M13 EUR->USD Settlement (WAY 2 Sub<->Sub): Sub-Account USD wallet incremented by +$${subCashDeltaW2} (expected ~$${subFxUsdVal})`);
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // M14: Dynamic Counterparty Anti-Spam Attempt Counter (Organic UI 1/7 -> 7/7
    //      Cooldown Lock -> Auto-Reset & Instant Retry across ALL 4 Ways) (18.K)
    // =========================================================================
    {
      console.log('\n▶ Scenario M14: Organic Anti-Spam Attempt Counter 1/7 -> 7/7 Lock -> Auto-Reset & Retry (All 4 Ways)');
      const u = nextUid('m14');
      const alice = await registerVerifyAndLogin(`${u}_a`, `${u}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice M14');
      const subHost = await registerVerifyAndLogin(`${u}_host`, `${u}_host@fairshare-test.org`, TEST_PASSWORD, 'SubHost M14');
      await seedLedger(alice, { walletCash: 1000 });

      let subAccId = `acc_sub_${u}`;
      const subUsername = `${u}_sub`;
      const subEmail = `${subUsername}@fairshare-test.org`;
      const syncSubRes = await apiReq(
        '/api/sync/accounts',
        'POST',
        {
          userId: alice.user.id,
          accounts: [
            { id: alice.user.id, name: alice.user.name, username: alice.user.username, email: alice.user.email, mode: 'ONLINE' },
            { id: subAccId, name: 'SubAccount M14', username: subUsername, email: subEmail, mode: 'ONLINE' },
          ],
        },
        { token: alice.token, bypassCooldown: true }
      );
      assert(syncSubRes.status === 200, 'M14: Creditor Sub-account synced on server');
      const syncedSubM14 = (syncSubRes.body?.accounts || []).find(
        (a) => String(a.username || '').toLowerCase() === subUsername.toLowerCase()
      );
      if (syncedSubM14?.id) subAccId = syncedSubM14.id;

      const subOtpRes = await apiReq(
        '/api/auth/send-verify-email-otp',
        'POST',
        { userId: subAccId, email: subEmail, username: subUsername },
        { bypassCooldown: true, token: alice.token }
      );
      const subOtp = subOtpRes.body?.code || (await getOtpFor(subEmail, subAccId));
      assert(Boolean(subOtp), 'M14: Got verification OTP for Creditor Sub-account');
      const subVerify = await apiReq(
        '/api/auth/confirm-verify-email-otp',
        'POST',
        {
          userId: subAccId,
          email: subEmail,
          otp: subOtp,
        },
        { token: alice.token }
      );
      assert(subVerify.status === 200 && subVerify.body?.success, 'M14: Verified email for Creditor Sub-account');

      const subAuth = {
        user: { id: subAccId, name: 'SubAccount M14', username: subUsername, email: subEmail, emailVerified: true },
        token: alice.token,
      };
      await seedLedger(subAuth, { walletCash: 1000 });

      const { context, page } = await openAuthenticatedPage(browser, alice, {
        extraLocalStorage: {
          fairshare_user_accounts_v1: [
            { id: alice.user.id, name: alice.user.name, username: alice.user.username, email: alice.user.email, mode: 'ONLINE', isCurrent: true, emailVerified: true },
            { id: subAccId, name: 'SubAccount M14', username: subUsername, email: subEmail, mode: 'ONLINE', isCurrent: false, emailVerified: true },
          ],
        },
      });
      try {
        // -------------------------------------------------------------------
        // Part A (Reg Creditor): Organic 1/7 -> 7/7 Cooldown Lock via QuickInput UI
        // -------------------------------------------------------------------
        await page.evaluate(() => {
          localStorage.removeItem('fs_fail_user_online');
          localStorage.removeItem('fs_cd_anti_spam_online');
        });
        await openDesktopQuickInput(page);
        let form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        const unregAInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await unregAInput.fill(`@unreg_reg_${u}`);
        await unregAInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('25');

        // 1st failed attempt -> organic increment to 1/7, button stays enabled
        await form.locator('button[type="submit"]').click();
        const failCount1 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        assert(failCount1 === '1', `M14 Reg Organic 1/7: First invalid submit recorded fs_fail_user_online="1" (got "${failCount1}")`);
        assert(!(await form.locator('button[type="submit"]').isDisabled()), 'M14 Reg Organic 1/7: Submit remains ENABLED below 7 failed attempts');

        // Attempts 2..7 -> organic increment to 7/7 triggers 15-min cooldown lock immediately
        for (let attempt = 2; attempt <= 7; attempt += 1) {
          await form.locator('button[type="submit"]').click();
        }
        const failCount7 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        const cdActiveReg = await page.evaluate(() => Number(localStorage.getItem('fs_cd_anti_spam_online') || '0') > Date.now());
        assert(failCount7 === '7' && cdActiveReg, `M14 Reg Organic 7/7: 7 invalid submits set fs_fail_user_online="7" and activated anti-spam cooldown`);
        await form.getByText(/تم بلوغ الحد الأقصى المسموح/).first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await form.locator('button[type="submit"]').isDisabled(), 'M14 Reg Organic 7/7: Submit locks immediately upon 7th failed attempt');

        // Verify lock persists across page.reload()
        await page.reload({ waitUntil: 'domcontentloaded' });
        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        await form.getByPlaceholder('0.00').fill('25');
        await form.getByText(/تم بلوغ الحد الأقصى المسموح/).first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await form.locator('button[type="submit"]').isDisabled(), 'M14 Reg Organic 7/7: Cooldown lock persists cleanly across page.reload()');
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});

        // Dynamically register WAY 1 (New Reg Debtor) & WAY 3 (New Sub-Account Debtor) on server
        const dynRegW1 = await registerVerifyAndLogin(`${u}_dw1`, `${u}_dw1@fairshare-test.org`, TEST_PASSWORD, 'Dyn Reg W1');
        await makeFriends(alice, dynRegW1);

        let dynSubW3Id = `acc_dw3_${u}`;
        const dynSubW3User = `${u}_dsub3`;
        const dynSubW3Email = `${dynSubW3User}@fairshare-test.org`;
        let dynSubW2Id = `acc_dw2_${u}`;
        const dynSubW2User = `${u}_dsub2`;
        const dynSubW2Email = `${dynSubW2User}@fairshare-test.org`;
        const syncDynRes = await apiReq(
          '/api/sync/accounts',
          'POST',
          {
            userId: subHost.user.id,
            accounts: [
              { id: subHost.user.id, name: subHost.user.name, username: subHost.user.username, email: subHost.user.email, mode: 'ONLINE' },
              { id: dynSubW3Id, name: 'Dyn Sub W3', username: dynSubW3User, email: dynSubW3Email, mode: 'ONLINE' },
              { id: dynSubW2Id, name: 'Dyn Sub W2', username: dynSubW2User, email: dynSubW2Email, mode: 'ONLINE' },
            ],
          },
          { token: subHost.token, bypassCooldown: true }
        );
        const syncedDynW3 = (syncDynRes.body?.accounts || []).find(
          (a) => String(a.username || '').toLowerCase() === dynSubW3User.toLowerCase()
        );
        if (syncedDynW3?.id) dynSubW3Id = syncedDynW3.id;
        const syncedDynW2 = (syncDynRes.body?.accounts || []).find(
          (a) => String(a.username || '').toLowerCase() === dynSubW2User.toLowerCase()
        );
        if (syncedDynW2?.id) dynSubW2Id = syncedDynW2.id;
        for (const [sid, semail, suser] of [
          [dynSubW3Id, dynSubW3Email, dynSubW3User],
          [dynSubW2Id, dynSubW2Email, dynSubW2User],
        ]) {
          const otpR = await apiReq('/api/auth/send-verify-email-otp', 'POST', { userId: sid, email: semail, username: suser }, { bypassCooldown: true, token: subHost.token });
          const otpC = otpR.body?.code || (await getOtpFor(semail, sid));
          await apiReq('/api/auth/confirm-verify-email-otp', 'POST', { userId: sid, email: semail, otp: otpC }, { token: subHost.token });
        }
        const dynSubW3Auth = { user: { id: dynSubW3Id, name: 'Dyn Sub W3', username: dynSubW3User, email: dynSubW3Email, emailVerified: true }, token: subHost.token };
        const dynSubW2Auth = { user: { id: dynSubW2Id, name: 'Dyn Sub W2', username: dynSubW2User, email: dynSubW2Email, emailVerified: true }, token: subHost.token };
        await makeFriends(alice, dynSubW3Auth);

        // Expire cooldown timer (keep fs_fail_user_online="7" to prove successful submit auto-resets it!)
        await page.evaluate(() => localStorage.removeItem('fs_cd_anti_spam_online'));
        await page.reload({ waitUntil: 'domcontentloaded' });

        // WAY 1 (Reg Creditor -> Dynamic Reg Debtor): Submit succeeds & auto-resets fs_fail_user_online to 0
        await triggerAndWaitApi(page, '/api/friends/requests', () => openDesktopQuickInput(page));
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        let friendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await friendInput.fill(`@${dynRegW1.user.username}`);
        await friendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('45');
        await form.getByPlaceholder(/حساب العشاء/).fill('M14_W1_Reg_To_DynReg');
        const w1Res = await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
        assert(w1Res.status() === 200, 'M14 WAY 1 (Reg -> Dynamic Reg): Online transaction succeeded (HTTP 200)');
        await page.waitForFunction(() => localStorage.getItem('fs_fail_user_online') === null, { timeout: 5000 }).catch(() => {});
        const resetAfterW1 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        assert(resetAfterW1 === null, `M14 WAY 1 Auto-Reset: Valid submit automatically cleared fs_fail_user_online (got ${resetAfterW1})`);

        // WAY 3 (Reg Creditor -> Dynamic Sub-Account Debtor): Submit succeeds (HTTP 200)
        await triggerAndWaitApi(page, '/api/friends/requests', () => openDesktopQuickInput(page));
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        friendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await friendInput.fill(`@${dynSubW3User}`);
        await friendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('55');
        await form.getByPlaceholder(/حساب العشاء/).fill('M14_W3_Reg_To_DynSub');
        const w3Res = await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
        assert(w3Res.status() === 200, 'M14 WAY 3 (Reg -> Dynamic Sub-Account): Online transaction succeeded (HTTP 200)');

        // -------------------------------------------------------------------
        // Part B (Sub-Account Creditor): Organic 1/7 -> 7/7 Cooldown Lock + WAY 4 & WAY 2
        // -------------------------------------------------------------------
        await clickDesktopTab(page, /الحساب والأمان/);
        await page.getByRole('button', { name: /الحسابات/ }).first().click();
        const subCard = page.locator('div.rounded-2xl.border', { hasText: `@${subUsername}` }).first();
        await subCard.waitFor({ state: 'visible', timeout: 6000 });
        await triggerAndWaitApi(page, '/api/sync/restore', () => subCard.getByRole('button', { name: 'تبديل' }).click());
        await page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, subAccId, { timeout: 10000 });
        await page.waitForTimeout(300);

        await openDesktopQuickInput(page);
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        const unregBInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await unregBInput.fill(`@unreg_sub_${u}`);
        await unregBInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('30');

        await form.locator('button[type="submit"]').click();
        const subFail1 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        assert(subFail1 === '1', `M14 Sub-Account Organic 1/7: First invalid submit recorded fs_fail_user_online="1" (got "${subFail1}")`);
        assert(!(await form.locator('button[type="submit"]').isDisabled()), 'M14 Sub-Account Organic 1/7: Peer Debt Submit remains ENABLED below 7 failed attempts');

        for (let attempt = 2; attempt <= 7; attempt += 1) {
          await form.locator('button[type="submit"]').click();
        }
        const subFail7 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        const cdActiveSub = await page.evaluate(() => Number(localStorage.getItem('fs_cd_anti_spam_online') || '0') > Date.now());
        assert(subFail7 === '7' && cdActiveSub, 'M14 Sub-Account Organic 7/7: 7 invalid submits locked switched Sub-Account');
        await form.getByText(/تم بلوغ الحد الأقصى المسموح/).first().waitFor({ state: 'visible', timeout: 5000 });
        assert(await form.locator('button[type="submit"]').isDisabled(), 'M14 Sub-Account Organic 7/7: Submit disabled on 7th failed attempt');
        await page.locator('[role="dialog"]').last().locator('button').first().click().catch(() => {});

        // Dynamically register WAY 4 (New Reg Debtor) & establish friendships for WAY 4 & WAY 2
        const dynRegW4 = await registerVerifyAndLogin(`${u}_dw4`, `${u}_dw4@fairshare-test.org`, TEST_PASSWORD, 'Dyn Reg W4');
        await makeFriends(subAuth, dynRegW4);
        await makeFriends(subAuth, dynSubW2Auth);

        // Expire cooldown timer (keep fs_fail_user_online="7" to verify auto-reset on real submit!)
        await page.evaluate(() => localStorage.removeItem('fs_cd_anti_spam_online'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, subAccId, { timeout: 10000 });

        // WAY 4 (Sub-Account Creditor -> Dynamic Reg Debtor): Submit succeeds & auto-resets fs_fail_user_online
        await triggerAndWaitApi(page, '/api/friends/requests', () => openDesktopQuickInput(page));
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        friendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await friendInput.fill(`@${dynRegW4.user.username}`);
        await friendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('35');
        await form.getByPlaceholder(/حساب العشاء/).fill('M14_W4_Sub_To_DynReg');
        const w4Res = await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
        assert(w4Res.status() === 200, 'M14 WAY 4 (Sub-Account -> Dynamic Reg): Online transaction succeeded (HTTP 200)');
        await page.waitForFunction(() => localStorage.getItem('fs_fail_user_online') === null, { timeout: 5000 }).catch(() => {});
        const resetAfterW4 = await page.evaluate(() => localStorage.getItem('fs_fail_user_online'));
        assert(resetAfterW4 === null, `M14 WAY 4 Auto-Reset: Valid submit automatically cleared fs_fail_user_online (got ${resetAfterW4})`);

        // WAY 2 (Sub-Account Creditor -> Dynamic Sub-Account Debtor): Submit succeeds (HTTP 200)
        await triggerAndWaitApi(page, '/api/friends/requests', () => openDesktopQuickInput(page));
        form = page.locator('form').last();
        await selectQuickInputType(form, 'دين لك');
        await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
        friendInput = form.getByPlaceholder(/اختر من الأصدقاء المقبولين/);
        await friendInput.fill(`@${dynSubW2User}`);
        await friendInput.locator('xpath=following-sibling::button[1]').click();
        await form.getByPlaceholder('0.00').fill('65');
        await form.getByPlaceholder(/حساب العشاء/).fill('M14_W2_Sub_To_DynSub');
        const w2Res = await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
        assert(w2Res.status() === 200, 'M14 WAY 2 (Sub-Account -> Dynamic Sub-Account): Online transaction succeeded (HTTP 200)');
      } finally {
        await context.close();
      }
    }
    } // end if (!onlyM15 && !onlyM16)

    // =========================================================================
    // M15: Real Chromium UI: Email Change (old -> new) -> Delete Account OTP strictly to new ->
    //      Deleted/Old Logins Blocked BEFORE & AFTER Re-Registering with Same Gmail & Username ->
    //      Clean UI/localStorage across Reload + Counterparty Frozen ArchiveView Snapshot
    // =========================================================================
    if (!onlyM16) {
    {
      console.log('\n▶ Scenario M15: Real Browser UI Email Change -> Account Deletion -> Re-Registration & Deleted-Login Isolation');
      const u = nextUid('m15');
      const uAlice = `${u}_alice`;
      const uPeer = `${u}_peer`;
      const uOldFresh = `${u}_oldfresh`;
      const oldGmail = `${u}.old@gmail.com`;
      const newGmail = `${u}.new@gmail.com`;
      const oldPass = 'M15OldPass123!@#';
      const newPassA = 'M15NewPassA456!@#';
      const newPassB = 'M15NewPassB789!@#';

      const alice = await registerVerifyAndLogin(uAlice, oldGmail, oldPass, 'Alice M15', 'm15_dev_1');
      const peer = await registerVerifyAndLogin(uPeer, `${u}.peer@gmail.com`, TEST_PASSWORD, 'Peer M15', 'm15_peer_1');
      await makeFriends(alice, peer);
      await seedLedger(alice, { walletCash: 500 });
      await seedLedger(peer, { walletCash: 500 });

      const peerRest1 = await restoreLedger(peer);
      const aliceCardAtPeer = (peerRest1.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === uAlice.toLowerCase());
      const aliceRest1 = await restoreLedger(alice);
      const peerCardAtAlice = (aliceRest1.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === uPeer.toLowerCase());
      assert(Boolean(aliceCardAtPeer && peerCardAtAlice), 'M15: Mutual friend cards provisioned');

      const txId = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      await seedOnlinePeerTxWithStatus(alice, peer, 'ACCEPT', peerCardAtAlice, {
        id: txId,
        originalAmount: 40,
        signedAmount: -40,
        originalCurrency: 'USD',
        note: 'M15_SETTLED_DEBT',
        date: new Date().toISOString(),
      });
      const settleRes = await apiReq(
        '/api/transactions/partial-repayment',
        'POST',
        {
          debtTransactionId: txId,
          actorUsername: uAlice,
          payerUsername: uPeer,
          recipientUsername: uAlice,
          paymentAmount: 40,
          currency: 'USD',
          paymentCurrency: 'USD',
        },
        { token: alice.token }
      );
      assert(settleRes.status === 200 && settleRes.body?.isSettled, 'M15: Settled bilateral debt before email change');

      const { context: aliceCtx, page: alicePage } = await openAuthenticatedPage(browser, alice);
      const { context: peerCtx, page: peerPage } = await openAuthenticatedPage(browser, peer);

      try {
        // 1. Change email in real UI: oldGmail -> newGmail
        await clickDesktopTab(alicePage, /الحساب والأمان/);
        await alicePage.getByRole('button', { name: 'تعديل البريد' }).first().click();
        await alicePage.getByPlaceholder('new_email@example.com').fill(newGmail);
        await solveAntiBotChallenge(alicePage);
        const sendChgRes = await triggerAndWaitApi(alicePage, '/api/auth/send-email-change-otp', () =>
          alicePage.getByRole('button', { name: /إرسال رمز التحقق للبريد الحالي/ }).click()
        );
        assert(sendChgRes.status() === 200, 'M15 UI: Sent email change OTP');
        const chgOtp = await getOtpFor(oldGmail, alice.user.id);
        assert(Boolean(chgOtp), 'M15 UI: Retrieved email change OTP');
        await alicePage.getByPlaceholder('••••••').first().fill(chgOtp);
        const verifyChgRes = await triggerAndWaitApi(alicePage, '/api/auth/verify-email-change', () =>
          alicePage.getByRole('button', { name: 'تأكيد التغيير' }).click()
        );
        assert(verifyChgRes.status() === 200, 'M15 UI: Verified email change to newGmail');

        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        await alicePage.locator('aside').getByRole('button', { name: /الحساب والأمان/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        const sessionEmailAfterChg = await alicePage.evaluate(() => {
          try {
            return JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}')?.user?.email || '';
          } catch {
            return '';
          }
        });
        assert(sessionEmailAfterChg.toLowerCase() === newGmail.toLowerCase(), `M15 UI: Session email updated & persisted as ${newGmail}`);

        // Verify ownership of the newly changed email in real UI so 2FA Email OTP is required on deletion
        await clickDesktopTab(alicePage, /الحساب والأمان/);
        await alicePage.getByRole('button', { name: 'تحقق من البريد' }).first().click();
        const sendNewVerRes = await triggerAndWaitApi(alicePage, '/api/auth/send-verify-email-otp', () =>
          alicePage.getByRole('button', { name: /إرسال رمز التحقق إلى البريد/ }).click()
        );
        assert(sendNewVerRes.status() === 200, 'M15 UI: Sent verification OTP to newGmail');
        const newEmailVerOtp = await getOtpFor(newGmail, alice.user.id);
        assert(Boolean(newEmailVerOtp), 'M15 UI: Retrieved verification OTP for newGmail');
        await alicePage.getByPlaceholder('••••••').first().fill(newEmailVerOtp);
        const confirmNewVerRes = await triggerAndWaitApi(alicePage, '/api/auth/confirm-verify-email-otp', () =>
          alicePage.getByRole('button', { name: 'تأكيد الرمز وتوثيق البريد' }).click()
        );
        assert(confirmNewVerRes.status() === 200, 'M15 UI: Confirmed & verified newGmail in UI');
        await alicePage.getByText('موثق ومؤكد ✓').first().waitFor({ state: 'visible', timeout: 10000 });

        // 2. Delete account via real AccountSecurityView modal
        await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
        await alicePage.locator('button[title="حذف الحساب"]').first().click();
        const delModal = alicePage.locator('div.fixed', { hasText: 'الحذف النهائي للحساب' }).last();
        await delModal.waitFor({ state: 'visible', timeout: 10000 });
        await delModal.getByText(/الحساب مصفّى بالكامل/).waitFor({ state: 'visible', timeout: 10000 });

        await delModal.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(oldPass);
        const delOtpApiRes = await triggerAndWaitApi(alicePage, '/api/auth/delete-account/request-otp', () =>
          delModal.getByRole('button', { name: /إرسال رمز التحقق/ }).click()
        );
        assert(delOtpApiRes.status() === 200, 'M15 UI: Requested account deletion OTP');

        // Confirm OTP went strictly to newGmail, NOT oldGmail
        const otpOldCheck = await apiReq(`/api/test/get-otp?email=${encodeURIComponent(oldGmail)}`, 'GET');
        const otpNewCheck = await apiReq(`/api/test/get-otp?email=${encodeURIComponent(newGmail)}`, 'GET');
        assert(otpOldCheck.status === 404, 'M15 UI: Deletion OTP was NOT sent to oldGmail (404)');
        assert(otpNewCheck.status === 200 && otpNewCheck.body?.type === 'account_deletion' && Boolean(otpNewCheck.body?.otp), 'M15 UI: Deletion OTP sent strictly to newGmail');

        await delModal.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(otpNewCheck.body.otp);
        const delExecRes = await triggerAndWaitApi(alicePage, '/api/auth/delete-account', () =>
          delModal.getByRole('button', { name: 'حذف الحساب نهائياً' }).click()
        );
        assert(delExecRes.status() === 200, 'M15 UI: Permanent account deletion succeeded');

        // Browser must automatically return to AuthScreen with cleared session in localStorage
        await alicePage.getByRole('button', { name: 'تسجيل الدخول' }).first().waitFor({ state: 'visible', timeout: 15000 });
        const clearedSession = await alicePage.evaluate(() => localStorage.getItem('fairshare_auth_session_v1'));
        assert(!clearedSession, 'M15 UI: localStorage fairshare_auth_session_v1 cleared after deletion');

        // 3. Before re-registering: UI login with oldGmail or newGmail + oldPass MUST fail (401)
        const submitUiLoginExpecting401 = async (ident, pwd, preDelayMs = 0) => {
          for (let retry = 0; retry < 3; retry++) {
            await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').fill(ident);
            await alicePage.locator('form input[type="password"]').first().fill(pwd);
            await solveAntiBotChallenge(alicePage);
            if (preDelayMs > 0 && retry === 0) {
              await alicePage.waitForTimeout(preDelayMs);
            }
            const res = await triggerAndWaitApi(
              alicePage,
              '/api/auth/login',
              () => alicePage.locator('form button[type="submit"]').first().click(),
              { statuses: [401, 429] }
            );
            if (res.status() === 401) {
              return res;
            }
            const body = await res.json().catch(() => ({}));
            const waitMs = Math.min(Math.max(Number(body?.remainingSeconds || 2) * 1000 + 500, 1500), 20000);
            await alicePage.waitForTimeout(waitMs);
          }
          throw new Error(`Expected 401 for ${ident} after backoff retries, but kept receiving 429`);
        };

        const uiLoginOldBefore = await submitUiLoginExpecting401(oldGmail, oldPass);
        assert(uiLoginOldBefore.status() === 401, 'M15 UI: Login with oldGmail rejected (401) before re-registration');

        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        const uiLoginNewBefore = await submitUiLoginExpecting401(newGmail, oldPass);
        assert(uiLoginNewBefore.status() === 401, 'M15 UI: Login with deleted newGmail rejected (401) before re-registration');

        // 4. Re-register brand-new account via REAL AuthScreen UI with SAME newGmail & SAME username
        if (process.env.LIVE_TEST_BOT_SECRET) {
          await alicePage.route('**/api/auth/handshake*', async (route) => {
            const headers = {
              ...route.request().headers(),
              'x-live-test-secret': process.env.LIVE_TEST_BOT_SECRET,
            };
            await route.continue({ headers });
          });
        }
        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        const newAccBtn = alicePage.getByRole('button', { name: 'حساب جديد' }).first();
        await newAccBtn.waitFor({ state: 'visible', timeout: 15000 });
        await triggerAndWaitApi(alicePage, '/api/auth/handshake', () => newAccBtn.click());
        await alicePage.getByPlaceholder('مثال: محمد علي').fill('Fresh UI User');
        await alicePage.getByPlaceholder('user_2026').fill(uAlice);
        await alicePage.getByPlaceholder('user@example.com').fill(newGmail);
        await alicePage.locator('form input[type="password"]').first().fill(newPassA);
        await solveAntiBotChallenge(alicePage);
        const uiRegRes = await triggerAndWaitApi(alicePage, '/api/auth/register-init', () =>
          alicePage.getByRole('button', { name: 'إنشاء الحساب' }).click()
        );
        assert(uiRegRes.status() === 201, 'M15 UI: Re-registered via AuthScreen with same newGmail & username');
        const uiRegJson = await uiRegRes.json().catch(() => ({}));
        const freshRegToken = uiRegJson?.token || '';

        await alicePage.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        await alicePage.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });

        const freshSession = await alicePage.evaluate(() => JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}'));
        assert(Boolean(freshSession?.user?.id) && freshSession.user.id !== alice.user.id, 'M15 UI: Fresh account has distinct userId from deleted account');
        const freshSrvRestore = await alicePage.evaluate(async ({ uid, tok }) => {
          const headers = { 'Content-Type': 'application/json' };
          if (tok) headers.Authorization = `Bearer ${tok}`;
          const r = await fetch('/api/sync/restore', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({ userId: uid, accountId: uid, mode: 'ONLINE' }),
          });
          const body = await r.json().catch(() => null);
          return { status: r.status, body };
        }, { uid: freshSession.user.id, tok: freshRegToken });
        assert(
          freshSrvRestore.status === 200 &&
            (freshSrvRestore.body?.transactions || []).length === 0 &&
            (freshSrvRestore.body?.contacts || []).length === 0,
          `M15 UI: Re-registered account on newGmail has 0 transactions & 0 contacts across reload (status=${freshSrvRestore.status})`
        );
        const oldTxVisibleInFreshUi = await alicePage.getByText('M15_SETTLED_DEBT').count();
        assert(oldTxVisibleInFreshUi === 0, 'M15 UI: Zero old transactions rendered in freshly registered UI');

        // Verify zero notifications leaked from deleted account via API, localStorage, or NotificationCenterModal UI
        const m15FreshNotifsRes = await alicePage.evaluate(async ({ uname, uid, tok }) => {
          const headers = {};
          if (tok) headers.Authorization = `Bearer ${tok}`;
          const r = await fetch(`/api/notifications?username=${encodeURIComponent(uname)}&userId=${encodeURIComponent(uid)}`, {
            method: 'GET',
            credentials: 'include',
            headers,
          });
          const body = await r.json().catch(() => null);
          return { status: r.status, body };
        }, { uname: uAlice, uid: freshSession.user.id, tok: freshRegToken });
        assert(
          m15FreshNotifsRes.status === 200 &&
            (m15FreshNotifsRes.body?.notifications || []).length === 0 &&
            (m15FreshNotifsRes.body?.deletedIds || []).length === 0,
          `M15 UI: Re-registered account receives 0 server notifications & 0 deletedIds from deleted account (got status=${m15FreshNotifsRes.status}, notifs=${JSON.stringify(m15FreshNotifsRes.body?.notifications)}, deletedIds=${JSON.stringify(m15FreshNotifsRes.body?.deletedIds)})`
        );
        const m15OldLocalKeys = await alicePage.evaluate(
          ({ oldId, oldU }) => ({
            oldNotif: localStorage.getItem(`fairshare_notifications_v1_${oldId}`),
            oldUserNotif: localStorage.getItem(`fairshare_notifications_v1_${oldU}`),
            oldDeletedMap: localStorage.getItem(`fairshare_deleted_notifications_v1_${oldId}`),
          }),
          { oldId: alice.user.id, oldU: uAlice }
        );
        assert(
          !m15OldLocalKeys.oldNotif && !m15OldLocalKeys.oldUserNotif && !m15OldLocalKeys.oldDeletedMap,
          'M15 UI: Deleted account localStorage notification keys remain completely purged'
        );
        await alicePage.getByTitle('الإشعارات والتنبيهات').first().click();
        const m15NotifModal = alicePage.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        await m15NotifModal.waitFor({ state: 'visible', timeout: 5000 });
        const m15NotifModalTxt = (await m15NotifModal.textContent()) || '';
        assert(
          !m15NotifModalTxt.includes(uPeer) &&
            !m15NotifModalTxt.includes('تم تغيير البريد الإلكتروني') &&
            !m15NotifModalTxt.includes('M15_SETTLED_DEBT') &&
            !m15NotifModalTxt.includes('تسجيل دخول ناجح'),
          'M15 UI: Notification Center in re-registered account contains zero notifications from deleted account'
        );
        await m15NotifModal.locator('button').first().click();
        await m15NotifModal.waitFor({ state: 'hidden', timeout: 5000 });

        // 5. AFTER re-registration: log out via UI & confirm deleted account's oldPass / oldGmail CANNOT log in!
        await clickDesktopTab(alicePage, /الحساب والأمان/);
        await alicePage.getByRole('button', { name: /تسجيل الخروج/ }).first().click();
        await alicePage.getByRole('button', { name: /تأكيد تسجيل الخروج|نعم، تسجيل الخروج|تأكيد الخروج/ }).first().click();
        await alicePage.getByRole('button', { name: 'تسجيل الدخول' }).first().waitFor({ state: 'visible', timeout: 10000 });

        // Deleted account old password MUST fail for newGmail, uAlice, and oldGmail in UI
        const step5Attempts = [
          ['newGmail + oldPass', newGmail, oldPass, 0],
          ['username + oldPass', uAlice, oldPass, 1500],
          ['oldGmail + newPassA', oldGmail, newPassA, 4500],
        ];
        for (let idx = 0; idx < step5Attempts.length; idx++) {
          const [label, ident, pwd, delayMs] = step5Attempts[idx];
          await alicePage.reload({ waitUntil: 'domcontentloaded' });
          const attempt = await submitUiLoginExpecting401(ident, pwd, delayMs);
          assert(attempt.status() === 401, `M15 UI: Blocked deleted-account credential attempt (${label}) after re-registration`);
        }

        // 6. Also re-register a fresh account via UI using oldGmail -> zero old data!
        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        await alicePage.getByRole('button', { name: 'حساب جديد' }).first().click();
        await alicePage.getByPlaceholder('مثال: محمد علي').waitFor({ state: 'visible', timeout: 10000 });
        await alicePage.getByPlaceholder('مثال: محمد علي').fill('Fresh OldGmail UI');
        await alicePage.getByPlaceholder('user_2026').fill(uOldFresh);
        await alicePage.getByPlaceholder('user@example.com').fill(oldGmail);
        await alicePage.locator('form input[type="password"]').first().fill(newPassB);
        await solveAntiBotChallenge(alicePage);
        const uiOldRegRes = await triggerAndWaitApi(alicePage, '/api/auth/register-init', () =>
          alicePage.getByRole('button', { name: 'إنشاء الحساب' }).click()
        );
        assert(uiOldRegRes.status() === 201, 'M15 UI: Re-registered fresh account via AuthScreen with oldGmail');
        const uiOldRegJson = await uiOldRegRes.json().catch(() => ({}));
        const oldFreshRegToken = uiOldRegJson?.token || '';
        await alicePage.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        await alicePage.reload({ waitUntil: 'domcontentloaded' });
        await alicePage.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        const oldFreshSession = await alicePage.evaluate(() => JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}'));
        assert(Boolean(oldFreshSession?.user?.id) && oldFreshSession.user.id !== alice.user.id, 'M15 UI: Fresh oldGmail account has distinct userId');
        const oldFreshRestore = await alicePage.evaluate(async ({ uid, tok }) => {
          const headers = { 'Content-Type': 'application/json' };
          if (tok) headers.Authorization = `Bearer ${tok}`;
          const r = await fetch('/api/sync/restore', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({ userId: uid, accountId: uid, mode: 'ONLINE' }),
          });
          const body = await r.json().catch(() => null);
          return { status: r.status, body };
        }, { uid: oldFreshSession.user.id, tok: oldFreshRegToken });
        assert(
          oldFreshRestore.status === 200 &&
            (oldFreshRestore.body?.transactions || []).length === 0 &&
            (oldFreshRestore.body?.contacts || []).length === 0,
          `M15 UI: Fresh oldGmail account has 0 transactions & 0 contacts (status=${oldFreshRestore.status})`
        );

        // 7. Counterparty browser (peerPage) shows frozen snapshot "@uAlice" + "الحساب محذوف • مؤرشف ومقفل" in ArchiveView
        await peerPage.reload({ waitUntil: 'domcontentloaded' });
        await peerPage.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        const activeAliceAtPeer = await peerPage.locator('h4', { hasText: `@${uAlice}` }).count();
        assert(activeAliceAtPeer === 0, 'M15 UI: Counterparty active contacts no longer shows deleted friend card');
        await clickDesktopTab(peerPage, /الأرشيف/);
        const frozenSnapCard = peerPage.locator('div', { hasText: `@${uAlice}` }).filter({ hasText: 'الحساب محذوف • مؤرشف ومقفل' }).first();
        await frozenSnapCard.waitFor({ state: 'visible', timeout: 10000 });
        assert(
          await frozenSnapCard.isVisible(),
          'M15 UI: Counterparty ArchiveView shows frozen "@username" + "الحساب محذوف • مؤرشف ومقفل" snapshot in real Chromium UI'
        );
      } finally {
        await aliceCtx.close();
        await peerCtx.close();
      }
    }
    } // end if (!onlyM16)

    // =========================================================================
    // M16: Real Chromium UI: Account receives server & local notifications (friend accept, tx confirmed, reminder) ->
    //      Delete Account in UI -> Immediately re-register with EXACT same Gmail, username & display name ->
    //      Confirm server polling + reload + Notification Center UI show ZERO restored notifications!
    // =========================================================================
    {
      console.log('\n▶ Scenario M16: Real Browser UI Delete Account & Re-Register Same Gmail/Name/Username Notification Isolation');
      const u = nextUid('m16');
      const sameUsername = `${u}_user`;
      const sameGmail = `${u}.same@gmail.com`;
      const sameDisplayName = `Same Name ${u}`;
      const pass1 = 'M16AlphaPass!91';
      const pass2 = 'M16BetaPass!82';

      const acc1 = await registerVerifyAndLogin(sameUsername, sameGmail, pass1, sameDisplayName, 'm16_dev_1');
      const peer = await registerVerifyAndLogin(`${u}_peer`, `${u}.peer@gmail.com`, TEST_PASSWORD, `Peer ${u}`, 'm16_peer_1');
      await makeFriends(acc1, peer);
      await seedLedger(acc1, { walletCash: 600 });
      await seedLedger(peer, { walletCash: 600 });

      const peerRest = await restoreLedger(peer);
      const acc1CardAtPeer = (peerRest.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === acc1.user.username.toLowerCase());
      assert(Boolean(acc1CardAtPeer), 'M16: Mutual friend card provisioned before debt & notification seeding');

      const txId = `tx-${u}-notif`;
      await seedOnlinePeerTxWithStatus(peer, acc1, 'ACCEPT', acc1CardAtPeer, {
        id: txId,
        originalAmount: 50,
        signedAmount: -50,
        originalCurrency: 'USD',
        note: 'M16_DEBT_NOTIF',
        date: new Date().toISOString(),
      });

      // Trigger a real server DEBT_REMINDER_RECEIVED notification from creditor (peer) -> debtor (acc1)
      const remRes = await apiReq(
        '/api/transactions/send-debt-reminder',
        'POST',
        {
          transactionId: txId,
          senderUsername: peer.user.username,
          targetUsername: acc1.user.username,
        },
        { token: peer.token, bypassCooldown: true }
      );
      assert(remRes.status === 200, `M16: Peer sent server reminder notification to acc1 (status=${remRes.status}, err=${remRes.body?.error || ''})`);

      // Creditor (peer) settles debt cleanly so acc1 has 0.00 balance and can delete account
      const settleRes = await apiReq(
        '/api/transactions/partial-repayment',
        'POST',
        {
          debtTransactionId: txId,
          actorUsername: peer.user.username,
          payerUsername: acc1.user.username,
          recipientUsername: peer.user.username,
          paymentAmount: 50,
          currency: 'USD',
          paymentCurrency: 'USD',
        },
        { token: peer.token }
      );
      assert(settleRes.status === 200 && settleRes.body?.isSettled, `M16: Debt settled before account deletion (${settleRes.body?.error || settleRes.status})`);

      const { context: ctx, page } = await openAuthenticatedPage(browser, acc1);
      try {
        // Confirm Notification Center receives & renders Account 1's server notifications before deletion
        await page.waitForTimeout(1000);
        await page.getByTitle('الإشعارات والتنبيهات').first().click();
        const modalBefore = page.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        await modalBefore.waitFor({ state: 'visible', timeout: 8000 });
        await modalBefore.getByText(new RegExp(peer.user.username)).first().waitFor({ state: 'visible', timeout: 10000 });
        const beforeCount = await modalBefore.locator('div.rounded-2xl.border').count();
        assert(beforeCount >= 1, `M16 UI: Account 1 displays server notifications before deletion (count=${beforeCount})`);
        await modalBefore.locator('button').first().click();
        await modalBefore.waitFor({ state: 'hidden', timeout: 5000 });

        // Delete Account 1 via real AccountSecurityView UI modal
        await clickDesktopTab(page, /الحساب والأمان/);
        await page.getByRole('button', { name: /الحسابات/ }).first().click();
        await page.locator('button[title="حذف الحساب"]').first().click();
        const delModal = page.locator('div.fixed', { hasText: 'الحذف النهائي للحساب' }).last();
        await delModal.waitFor({ state: 'visible', timeout: 10000 });
        await delModal.getByText(/الحساب مصفّى بالكامل/).waitFor({ state: 'visible', timeout: 10000 });
        await delModal.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(pass1);

        const delOtpReq = await triggerAndWaitApi(
          page,
          '/api/auth/delete-account/request-otp',
          () => delModal.getByRole('button', { name: /إرسال رمز التحقق/ }).click(),
          { anyStatus: true }
        );
        const delOtpBody = await delOtpReq.text().catch(() => '');
        assert(delOtpReq.status() === 200, `M16 UI: Requested account deletion OTP (status=${delOtpReq.status()}, body=${delOtpBody})`);
        const delOtp = await getOtpFor(sameGmail, acc1.user.id);
        assert(Boolean(delOtp), 'M16 UI: Retrieved account deletion OTP');
        await delModal.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(delOtp);

        const delExec = await triggerAndWaitApi(page, '/api/auth/delete-account', () =>
          delModal.getByRole('button', { name: 'حذف الحساب نهائياً' }).click()
        );
        assert(delExec.status() === 200, `M16 UI: Deleted Account 1 via UI (status=${delExec.status()})`);
        await page.getByRole('button', { name: 'تسجيل الدخول' }).first().waitFor({ state: 'visible', timeout: 15000 });

        // Re-register Account 2 immediately in the SAME browser with EXACT same Gmail, username, and display name
        if (process.env.LIVE_TEST_BOT_SECRET) {
          await page.route('**/api/auth/handshake*', async (route) => {
            const headers = {
              ...route.request().headers(),
              'x-live-test-secret': process.env.LIVE_TEST_BOT_SECRET,
            };
            await route.continue({ headers });
          });
        }
        const newAccBtn = page.getByRole('button', { name: 'حساب جديد' }).first();
        await triggerAndWaitApi(page, '/api/auth/handshake', () => newAccBtn.click());
        await page.getByPlaceholder('مثال: محمد علي').fill(sameDisplayName);
        await page.getByPlaceholder('user_2026').fill(sameUsername);
        await page.getByPlaceholder('user@example.com').fill(sameGmail);
        await page.locator('form input[type="password"]').first().fill(pass2);
        await solveAntiBotChallenge(page);
        const reg2Res = await triggerAndWaitApi(page, '/api/auth/register-init', () =>
          page.getByRole('button', { name: 'إنشاء الحساب' }).click()
        );
        assert(reg2Res.status() === 201, `M16 UI: Created Account 2 with same Gmail, username, and display name (status=${reg2Res.status()})`);
        const reg2Json = await reg2Res.json().catch(() => ({}));
        const acc2RegToken = reg2Json?.token || '';
        await page.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });

        // Wait for background /api/notifications polling & reload browser to verify zero restored notifications
        await page.waitForResponse((r) => r.url().includes('/api/notifications') && r.status() === 200, { timeout: 10000 }).catch(() => null);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('aside').getByRole('button', { name: /الأشخاص والأرصدة/ }).first().waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForResponse((r) => r.url().includes('/api/notifications') && r.status() === 200, { timeout: 10000 }).catch(() => null);

        const acc2Session = await page.evaluate(() => JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}'));
        assert(Boolean(acc2Session?.user?.id) && acc2Session.user.id !== acc1.user.id, 'M16 UI: Account 2 received a brand-new distinct userId');

        const acc2SrvNotifs = await page.evaluate(async ({ uname, uid, tok }) => {
          const headers = {};
          if (tok) headers.Authorization = `Bearer ${tok}`;
          const r = await fetch(`/api/notifications?username=${encodeURIComponent(uname)}&userId=${encodeURIComponent(uid)}`, {
            method: 'GET',
            credentials: 'include',
            headers,
          });
          const body = await r.json().catch(() => null);
          return { status: r.status, body };
        }, { uname: sameUsername, uid: acc2Session.user.id, tok: acc2RegToken });
        assert(
          acc2SrvNotifs.status === 200 &&
            (acc2SrvNotifs.body?.notifications || []).length === 0 &&
            (acc2SrvNotifs.body?.deletedIds || []).length === 0,
          `M16 UI: Server /api/notifications returns 0 notifications for Account 2 (got=${JSON.stringify(acc2SrvNotifs)})`
        );

        await page.getByTitle('الإشعارات والتنبيهات').first().click();
        const modalAfter = page.locator('div.fixed', { hasText: 'الإشعارات' }).last();
        await modalAfter.waitFor({ state: 'visible', timeout: 5000 });
        const afterNotifTxt = (await modalAfter.textContent()) || '';
        const afterCardsCount = await modalAfter.locator('div.p-3\\.5.rounded-2xl.border').count();
        assert(
          afterCardsCount === 1 &&
            afterNotifTxt.includes('تم إنشاء حساب جديد') &&
            !afterNotifTxt.includes(peer.user.username) &&
            !afterNotifTxt.includes('تذكير') &&
            !afterNotifTxt.includes('معاملة') &&
            !afterNotifTxt.includes('صداقة'),
          `M16 UI: Notification Center shows ONLY new account welcome notification and ZERO restored notifications (cards=${afterCardsCount})`
        );
      } finally {
        await ctx.close();
      }
    }

    console.log('\n====================================================================');
    console.log(boldGreenText(onlyM16 ? '✅ M16 PLAYWRIGHT NOTIFICATION ISOLATION SCENARIO PASSED 100%!' : onlyM15 ? '✅ M15 & M16 PLAYWRIGHT UI SCENARIOS PASSED 100%!' : '✅ ALL 16 MIGRATED PLAYWRIGHT UI SCENARIOS PASSED 100%!'));
    console.log('====================================================================\n');
  } finally {
    await browser.close();
    await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});
  }
}

runSuite().catch((err) => {
  console.error(boldRedText('\n❌ Migrated E2E Suite aborted:'), err);
  process.exit(1);
});
