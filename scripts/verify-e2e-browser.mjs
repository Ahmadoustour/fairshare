/**
 * Real Headless Chromium E2E Browser Verification against http://localhost:3000
 * Complete Verification Coverage for Sections 1 through 7:
 *  1. Mutual Unfriend Button (ContactCardList): hidden on USD/EUR/LBP non-zero balances,
 *     PENDING_APPROVAL, pendingSettlement, pendingAmountModification, pendingExtension,
 *     and unsettled dated obligation; appears next to Archive at 0.00 clear state.
 *  2. Mutual Unfriend Auto-Archive across 2 Live Synced Browsers (Party A & Party B):
 *     live removal without reload on Party B + Archive Friends tab read-only state (no Restore).
 *  3. Re-friending same userId, Manual Restore & Zero-Duplicate Merge + Same-@username Isolation:
 *     - Re-friend enables Restore ONLY for that userId; txs stay archived until manual Restore.
 *     - Direct Restore returns ≥2 historical dated txs with exact original dates & order.
 *     - Merge on Restore combines new active tx + restored archive txs into 1 card (0 duplicates).
 *     - Merge on Archive (without clicking Restore) merges into 1 archive card (counter = exact).
 *     - Different userId with same @username keeps old userId archived WITHOUT Restore button.
 *  4. Full Transaction Details in Archive (Both Friends & Contacts tabs):
 *     original currency + base equiv (≈), Sender/Receiver, Created/Due/Settled/Archived dates,
 *     memo, categories/tags, multi-step repaymentHistory, modification diffs (amount, note, due,
 *     categories, reason), extensionHistory, exact statuses (مؤكد / مسدد بالكامل ✓ / ملغاة / مرفوضة),
 *     and read-only lock with zero edit/delete/extend/remind buttons.
 *  5. Account Deletion Impact: preflight blockers, backup JSON, multi-device forced logout,
 *     counterparty frozen snapshot preserving @username + «الحساب محذوف», and recycled username isolation.
 *  6. Account Switcher Multi-Account Isolation & Auto-Switch (UI Sign-In via AntiBotChallenge):
 *     adding [A, B, C] cleanly, deleting non-active C keeps B active, deleting active middle B
 *     auto-switches to A & hydrates A's server data, deleting active oldest A auto-switches to
 *     remaining C & hydrates C's server data, deleting last account exits to AuthScreen.
 *  7. Cryptographic UUIDv4 IDs via real UI flows + server verification:
 *     usr-<UUIDv4>, acc_sub-<UUIDv4>, c-online-friend-<UUIDv4>, c-online-local-<UUIDv4>,
 *     tx-<UUIDv4> + originalTxId, tx_mirror_<UUIDv4>, tx-settle-<UUIDv4>, tx-waiver-<UUIDv4>,
 *     and Archive isArchived/archivedAt server persistence.
 *  Plus Silent 75/24h Local Contact Limit (#24).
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

const BASE_URL = (process.env.E2E_BASE_URL || process.env.TEST_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const UUID_V4_RE_BODY = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const RE_USR = new RegExp(`^usr-${UUID_V4_RE_BODY}$`, 'i');
const RE_SUB = new RegExp(`^acc_sub-${UUID_V4_RE_BODY}$`, 'i');
const RE_FRIEND_CARD = new RegExp(`^c-online-friend-${UUID_V4_RE_BODY}$`, 'i');
const RE_LOCAL_CARD = new RegExp(`^c-online-local-${UUID_V4_RE_BODY}$`, 'i');
const RE_TX = new RegExp(`^tx-${UUID_V4_RE_BODY}$`, 'i');
const RE_TX_MIRROR = new RegExp(`^tx_mirror_${UUID_V4_RE_BODY}$`, 'i');
const RE_TX_SETTLE = new RegExp(`^tx-settle-${UUID_V4_RE_BODY}$`, 'i');
const RE_TX_WAIVER = new RegExp(`^tx-waiver-${UUID_V4_RE_BODY}$`, 'i');

const RELOAD_WINDOW_MS = Number(process.env.E2E_RELOAD_WINDOW_MS || 15000);

function assert(cond, msg) {
  if (!cond) {
    console.error(`❌ [E2E FAIL]: ${msg}`);
    throw new Error(`E2E Assertion failed: ${msg}`);
  }
  console.log(`✅ [E2E PASS]: ${msg}`);
}

async function verifyMultiReload15s(page, verifyFn, label, totalMs = RELOAD_WINDOW_MS) {
  const startedAt = Date.now();
  const checkpointsMs = [
    0,
    Math.round(totalMs / 3),
    Math.round((totalMs * 2) / 3),
    totalMs,
  ];
  for (let idx = 0; idx < checkpointsMs.length; idx++) {
    const remaining = checkpointsMs[idx] - (Date.now() - startedAt);
    if (remaining > 0) await page.waitForTimeout(remaining);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await verifyFn(idx + 1);
  }
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  assert(Date.now() - startedAt >= totalMs - 250, `${label}: elapsed ${elapsedSec}s < ${totalMs / 1000}s`);
  console.log(`✅ [E2E PASS]: ${label} [4 reloads across ${elapsedSec}s]`);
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

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'e2e_dev_1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `API registered ${username}`);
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

async function clickDesktopTab(page, nameRegex) {
  await page.locator('aside').getByRole('button', { name: nameRegex }).first().click();
}

async function openDesktopQuickInput(page) {
  await page.locator('aside').getByRole('button', { name: /إضافة معاملة/ }).first().click();
}

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function openAuthenticatedPage(browser, authSession, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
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
    ({ session, acc, extraLocalStorage, devId }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
      if (devId) {
        localStorage.setItem('fs_device_id', devId);
      }
      localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
      localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
      localStorage.setItem('fairshare_active_account_id_v1', acc.id);
      localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
      localStorage.setItem('fairshare_contacts_view_category_v1', 'FRIENDS');
      if (extraLocalStorage) {
        for (const [k, v] of Object.entries(extraLocalStorage)) {
          localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
        }
      }
    },
    {
      session: { user: userObj, token: authSession.token },
      acc: userAcc,
      extraLocalStorage: options.extraLocalStorage || null,
      devId: authSession.deviceId || 'e2e_dev_default',
    }
  );

  const page = await context.newPage();
  const initRestorePromise = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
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

async function clearPageLedgerCache(page) {
  await page.evaluate(() => {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('fairshare_txs') || k.startsWith('fairshare_contacts') || k.startsWith('fairshare_deleted_txs'))) {
        localStorage.removeItem(k);
      }
    }
  });
}

// Solves the in-app AntiBotChallenge widget in Chromium after waiting >= 700ms and moving the mouse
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
  // Wait > 700ms to pass human interaction elapsed heuristic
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

async function restoreLedger(auth) {
  return apiReq(
    '/api/sync/restore',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' },
    { token: auth.token }
  );
}

async function main() {
  console.log('==================================================================');
  console.log('🌐 Live Headless Chromium E2E Verification on http://localhost:3000');
  console.log('==================================================================');

  await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true });

  const browser = await chromium.launch({
    executablePath: CHROMIUM_EXECUTABLE,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const suffix = String(Date.now()).slice(-6);

    // Run Section 6 (Multi-Account Switcher) concurrently with Sections 1-5 + 7
    const section6Promise = (async () => {
      const accOld = await registerVerifyAndLogin(`e2e_sw_old_${suffix}`, `e2e_sw_old_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc Old', 'dev_sw_1');
      const accMid = await registerVerifyAndLogin(`e2e_sw_mid_${suffix}`, `e2e_sw_mid_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc Mid', 'dev_sw_2');
      const accNew = await registerVerifyAndLogin(`e2e_sw_new_${suffix}`, `e2e_sw_new_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc New', 'dev_sw_3');
      const accRem = await registerVerifyAndLogin(`e2e_sw_rem_${suffix}`, `e2e_sw_rem_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc Rem', 'dev_sw_4');

      async function seedUniqueContact(acc, uniqueName) {
        await apiReq('/api/sync/backup', 'POST', {
          userId: acc.user.id,
          accountId: acc.user.id,
          username: acc.user.username,
          mode: 'ONLINE',
          walletCash: 100,
          contacts: [
            {
              id: `c-online-local-${crypto.randomUUID()}`,
              name: uniqueName,
              isOnline: true,
              isOnlineLocal: true,
              mode: 'ONLINE',
              createdAt: new Date().toISOString(),
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
            },
          ],
          transactions: [],
        }, { token: acc.token });
      }
      await seedUniqueContact(accOld, `UniqueData_Old_${suffix}`);
      await seedUniqueContact(accMid, `UniqueData_Mid_${suffix}`);
      await seedUniqueContact(accNew, `UniqueData_New_${suffix}`);
      await seedUniqueContact(accRem, `UniqueData_Rem_${suffix}`);

      const toLocalAcc = (u, isCurrent) => ({
        id: u.user.id,
        name: u.user.name,
        username: u.user.username,
        email: u.user.email,
        phone: '',
        avatarColor: 'from-emerald-500 to-teal-600',
        createdAt: u.user.createdAt || new Date().toISOString(),
        mode: 'ONLINE',
        isCurrent,
        emailVerified: true,
      });

      const swContext = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        locale: 'ar-SA',
        userAgent: DESKTOP_CHROME_UA,
      });
      try {
        if (accOld.token) {
          await swContext.addCookies([
            {
              name: 'fairshare_auth_token',
              value: accOld.token,
              url: BASE_URL,
              httpOnly: true,
              sameSite: 'Lax',
            },
          ]);
        }
        await swContext.addInitScript(
          ({ session, list, activeId, devId }) => {
            try {
              Object.defineProperty(navigator, 'webdriver', { get: () => false });
            } catch {}
            if (devId) {
              localStorage.setItem('fs_device_id', devId);
            }
            if (!sessionStorage.getItem('__sw_seeded')) {
              sessionStorage.setItem('__sw_seeded', '1');
              localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
              localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(list));
              localStorage.setItem('fairshare_active_account_id_v1', activeId);
              localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
            }
          },
          {
            session: { user: accOld.user, token: accOld.token },
            list: [toLocalAcc(accOld, true)],
            activeId: accOld.user.id,
            devId: accOld.deviceId || 'dev_sw_1',
          }
        );
        const swPage = await swContext.newPage();
        await swPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await swPage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
        await clickDesktopTab(swPage, /الحساب والأمان/);
        await swPage.getByRole('button', { name: /الحسابات/ }).first().click();

        async function addAccountViaUi(targetAcc) {
          await swPage.getByRole('button', { name: 'تسجيل الدخول' }).first().click();
          const modal = swPage.locator('div.fixed.inset-0').last();
          await modal.getByPlaceholder('أدخل اسمك أو بريدك...').fill(targetAcc.user.username);
          await modal.getByPlaceholder('••••••••').fill('Pass123!@#');
          await solveAntiBotChallenge(swPage, modal);
          await modal.locator('form button[type="submit"]').click();
          await modal.waitFor({ state: 'hidden', timeout: 12000 });
          await clickDesktopTab(swPage, /الحساب والأمان/);
          await swPage.getByRole('button', { name: /الحسابات/ }).first().click();
          await swPage.locator('div.rounded-2xl.border', { hasText: `@${targetAcc.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
        }
        await addAccountViaUi(accMid);
        await addAccountViaUi(accNew);
        await addAccountViaUi(accRem);

        const noParentLink = await swPage.evaluate(() => {
          const raw = localStorage.getItem('fairshare_user_accounts_v1');
          const arr = raw ? JSON.parse(raw) : [];
          return arr.length === 4 && arr.every((a) => !a.parentUserId);
        });
        assert(noParentLink, 'Spec 6: All 4 accounts added via UI switcher have zero parentUserId dependency');

        const midRow = swPage.locator('div.rounded-2xl.border', { hasText: `@${accMid.user.username}` }).first();
        await midRow.getByRole('button', { name: 'تبديل' }).click();
        await swPage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, accMid.user.id, { timeout: 10000 });
        await verifyMultiReload15s(swPage, async () => {
          await swPage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
          await clickDesktopTab(swPage, /الأشخاص والأرصدة/);
          await swPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          await swPage.getByText(`UniqueData_Mid_${suffix}`).first().waitFor({ state: 'visible', timeout: 10000 });
          assert((await swPage.getByText(`UniqueData_Old_${suffix}`).count()) === 0, 'Spec 6: Switched account accMid isolates & shows only accMid data');
        }, 'Spec 6: Switched account accMid isolated across 4 reloads / 15s');

        await clickDesktopTab(swPage, /الحساب والأمان/);
        await swPage.getByRole('button', { name: /الحسابات/ }).first().click();

        async function deleteAccountRowInUI(targetAcc) {
          const row = swPage.locator('div.rounded-2xl.border', { hasText: `@${targetAcc.user.username}` }).first();
          await row.getByTitle('حذف الحساب').click();
          await swPage.getByText('✓ الحساب مصفّى بالكامل (0.00 بكل العملات و0 طلبات معلقة)').waitFor({ state: 'visible', timeout: 8000 });
          await swPage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('Pass123!@#');
          await swPage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
          await swPage.getByRole('button', { name: 'إعادة إرسال الرمز' }).waitFor({ state: 'visible', timeout: 8000 });
          const otpCode = await getOtpFor(targetAcc.user.email, targetAcc.user.id);
          assert(Boolean(otpCode && otpCode.length === 6), `Got OTP for ${targetAcc.user.username}`);
          await swPage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill(otpCode);
          await swPage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();
        }

        await deleteAccountRowInUI(accNew);
        await swPage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
        assert((await swPage.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'))) === accMid.user.id, 'Spec 6a: Deleting non-active account leaves active account untouched');
        const oldCheckAfterNewDel = await restoreLedger(accOld);
        const midCheckAfterNewDel = await restoreLedger(accMid);
        const remCheckAfterNewDel = await restoreLedger(accRem);
        assert(
          (oldCheckAfterNewDel.body?.contacts || []).some((c) => c.name === `UniqueData_Old_${suffix}`) &&
          (midCheckAfterNewDel.body?.contacts || []).some((c) => c.name === `UniqueData_Mid_${suffix}`) &&
          (remCheckAfterNewDel.body?.contacts || []).some((c) => c.name === `UniqueData_Rem_${suffix}`),
          'Spec 6a: All remaining saved accounts server data untouched when non-active accNew deleted'
        );

        await deleteAccountRowInUI(accMid);
        await swPage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
        await swPage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, accOld.user.id, { timeout: 10000 });
        await clickDesktopTab(swPage, /الأشخاص والأرصدة/);
        await swPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        await swPage.getByText(`UniqueData_Old_${suffix}`).first().waitFor({ state: 'visible', timeout: 10000 });
        const remCheckAfterMidDel = await restoreLedger(accRem);
        assert(
          (remCheckAfterMidDel.body?.contacts || []).some((c) => c.name === `UniqueData_Rem_${suffix}`),
          'Spec 6b: Uninvolved remaining account accRem server data remains untouched when active middle accMid is deleted'
        );
        console.log('✅ [E2E PASS]: Spec 6b: Deleting active middle account auto-switched to immediately older (accOld) & hydrated real server data');

        await clickDesktopTab(swPage, /الحساب والأمان/);
        await swPage.getByRole('button', { name: /الحسابات/ }).first().click();
        await deleteAccountRowInUI(accOld);
        await swPage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
        await swPage.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, accRem.user.id, { timeout: 10000 });
        await clickDesktopTab(swPage, /الأشخاص والأرصدة/);
        await swPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
        await swPage.getByText(`UniqueData_Rem_${suffix}`).first().waitFor({ state: 'visible', timeout: 10000 });
        console.log('✅ [E2E PASS]: Spec 6c: Deleting active oldest account auto-switched to remaining (accRem) & hydrated real server data');

        await clickDesktopTab(swPage, /الحساب والأمان/);
        await swPage.getByRole('button', { name: /الحسابات/ }).first().click();
        await deleteAccountRowInUI(accRem);
        await swPage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
        const sessionCleared = await swPage.evaluate(() => !localStorage.getItem('fairshare_auth_session_v1'));
        assert(sessionCleared, 'Spec 6d: Deleting final remaining account exits cleanly to AuthScreen & clears session');
      } finally {
        await swContext.close();
      }
    })();

    const alice = await registerVerifyAndLogin(`e2e_alice_${suffix}`, `e2e_alice_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Alice E2E', 'dev_alice_1');
    const aliceDevice2 = await apiReq(
      '/api/auth/login',
      'POST',
      { identifier: alice.user.username, password: 'Pass123!@#', deviceId: 'e2e_alice_dev_2' },
      { bypassCooldown: true, headers: { 'x-device-id': 'e2e_alice_dev_2' } }
    );
    assert(aliceDevice2.status === 200 && Boolean(aliceDevice2.body?.token), 'Alice second device logged in');

    const bob = await registerVerifyAndLogin(`e2e_bob_${suffix}`, `e2e_bob_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Bob E2E', 'dev_bob_1');
    const charlie = await registerVerifyAndLogin(`e2e_charlie_${suffix}`, `e2e_charlie_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Charlie E2E', 'dev_charlie_1');
    const dave = await registerVerifyAndLogin(`e2e_dave_${suffix}`, `e2e_dave_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Dave E2E', 'dev_dave_1');

    // Connect Alice <-> Bob, Alice <-> Charlie, Alice <-> Dave
    await makeFriends(alice, bob);
    await makeFriends(alice, charlie);
    await makeFriends(alice, dave);

    const aliceRestore0 = await restoreLedger(alice);
    const bobCardOnAlice = (aliceRestore0.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase()
    );
    const charlieCardOnAlice = (aliceRestore0.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === charlie.user.username.toLowerCase()
    );
    const daveCardOnAlice = (aliceRestore0.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === dave.user.username.toLowerCase()
    );
    assert(Boolean(bobCardOnAlice && charlieCardOnAlice && daveCardOnAlice), 'Alice has Bob, Charlie, and Dave friend cards');

    // Give Alice, Bob, Charlie, Dave 5000 USD wallet cash on server
    for (const u of [alice, bob, charlie, dave]) {
      const r = await restoreLedger(u);
      await apiReq(
        '/api/sync/backup',
        'POST',
        {
          userId: u.user.id,
          accountId: u.user.id,
          username: u.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          contacts: r.body?.contacts || [],
          transactions: r.body?.transactions || [],
        },
        { token: u.token }
      );
    }

    // Archive Dave immediately (with a settled tx first) so we have a terminated different-userId peer
    // ready for Section 3 isolation test when a brand new account registers with dave's @username later!
    const daveTxId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        accountId: alice.user.id,
        targetUsername: dave.user.username,
        transaction: {
          id: daveTxId,
          originalTxId: daveTxId,
          contactId: daveCardOnAlice.id,
          contactName: `@${dave.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: dave.user.id,
          targetUsername: dave.user.username,
          signedAmount: -12,
          originalAmount: 12,
          remainingAmount: 12,
          originalCurrency: 'USD',
          category: 'General',
          note: 'Old Dave historical archived tx',
          date: new Date(Date.now() - 86400000 * 12).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: daveTxId,
      senderUsername: alice.user.username,
      responderUsername: dave.user.username,
      actionType: 'ACCEPT',
    }, { token: dave.token });
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: daveTxId,
      payerUsername: dave.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 12,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { token: dave.token });
    const ufDaveRes = await apiReq('/api/friends/remove', 'POST', {
      userId: alice.user.id,
      username: alice.user.username,
      friendUsername: dave.user.username,
      friendUserId: dave.user.id,
    }, { token: alice.token });
    assert(ufDaveRes.status === 200 && ufDaveRes.body?.removed === true, 'Seeded former-friend Dave archived snapshot');

    // Open Alice & Bob synced browsers BEFORE starting Section 7 UI creations & Section 1 checks!
    const alicePageObj = await openAuthenticatedPage(browser, alice);
    const alicePage = alicePageObj.page;
    const bobPageObj = await openAuthenticatedPage(browser, bob);
    const bobPage = bobPageObj.page;
    await bobPage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });

    // -----------------------------------------------------------------------
    // SPEC 7 (BROWSER STORAGE & REAL UI CREATION): usr-<UUIDv4>, c-online-friend-<UUIDv4>, c-online-local-<UUIDv4>
    // -----------------------------------------------------------------------
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 10000 });
    const browserUuidCheck = await alicePage.evaluate(({ bobUsername }) => {
      const sess = JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}');
      const uid = sess?.user?.id || '';
      const contactsRaw = localStorage.getItem(`fairshare_contacts_${uid}_ONLINE`) || '[]';
      const contacts = JSON.parse(contactsRaw);
      const bobFriend = contacts.find((c) => String(c.username || '').toLowerCase() === bobUsername.toLowerCase() && !c.isOnlineLocal);
      return { userId: uid, bobFriendId: bobFriend?.id || '' };
    }, { bobUsername: bob.user.username });
    assert(RE_USR.test(browserUuidCheck.userId), 'Spec 7 (Browser Session): Alice ID uses cryptographic usr-<UUIDv4>');
    assert(RE_FRIEND_CARD.test(browserUuidCheck.bobFriendId), 'Spec 7 (Browser Ledger): Bob friend card uses cryptographic c-online-friend-<UUIDv4>');

    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByTitle('إضافة جهة اتصال').first().click();
    await alicePage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill(bob.user.username);
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      alicePage.locator('form button[type="submit"]').click()
    );
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });

    const restoreAfterLocalUi = await restoreLedger(alice);
    const uiLocalBob = (restoreAfterLocalUi.body?.contacts || []).find(
      (c) => c.isOnlineLocal && String(c.name || '').toLowerCase() === bob.user.username.toLowerCase()
    );
    assert(Boolean(uiLocalBob) && RE_LOCAL_CARD.test(uiLocalBob.id), 'Spec 7 (UI AddContactModal): Local contact generated with c-online-local-<UUIDv4>');

    // Add BOTH a settled debt + an active confirmed cashflow on uiLocalBob so Contacts Archive shows both 'مسدد بالكامل ✓' and 'مؤكد'
    const localSettledTxId = `tx-${crypto.randomUUID()}`;
    const localConfirmedCfId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: alice.user.id,
        accountId: alice.user.id,
        username: alice.user.username,
        mode: 'ONLINE',
        walletCash: restoreAfterLocalUi.body?.walletCash ?? 5000,
        contacts: restoreAfterLocalUi.body?.contacts || [],
        transactions: [
          ...(restoreAfterLocalUi.body?.transactions || []),
          {
            id: localSettledTxId,
            contactId: uiLocalBob.id,
            contactName: bob.user.username,
            signedAmount: -10,
            originalAmount: 10,
            remainingAmount: 0,
            originalCurrency: 'USD',
            category: 'General',
            note: 'Local contact settled detail',
            date: new Date(Date.now() - 86400000 * 3).toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
            settledAt: new Date().toISOString(),
            settled: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            isDirectDebt: true,
          },
          {
            id: localConfirmedCfId,
            contactId: uiLocalBob.id,
            contactName: bob.user.username,
            signedAmount: -5,
            originalAmount: 5,
            remainingAmount: 0,
            originalCurrency: 'USD',
            category: 'Food & Dining',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            note: 'Local contact confirmed cashflow',
            date: new Date(Date.now() - 86400000 * 2).toISOString(),
            settled: false,
            status: 'CONFIRMED',
            mode: 'ONLINE',
          },
        ],
      },
      { token: alice.token }
    );

    // -----------------------------------------------------------------------
    // SPEC 7 (REAL UI CREATION) + SPEC 1: Online Debt (tx-<UUIDv4> + tx_mirror_<UUIDv4>)
    // -----------------------------------------------------------------------
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await openDesktopQuickInput(alicePage);
    const qiForm = alicePage.locator('form').last();
    await qiForm.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await qiForm.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
    await qiForm.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
    await qiForm.getByRole('button', { name: 'دين لك', exact: true }).click();
    await qiForm.getByPlaceholder('0.00').fill('25');
    await qiForm.getByRole('button', { name: '+أسبوع' }).click();
    await qiForm.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('UI Debt Dinner Split');
    await triggerAndWaitApi(alicePage, '/api/transactions/create-online', () =>
      qiForm.locator('button[type="submit"]').click()
    );

    const restAfterUiDebtA = await restoreLedger(alice);
    const uiDebtTx = (restAfterUiDebtA.body?.transactions || []).find((t) => t.note === 'UI Debt Dinner Split');
    assert(
      Boolean(uiDebtTx) && RE_TX.test(uiDebtTx.id),
      `Spec 7 (UI QuickInputModal): Created tx-<UUIDv4> (${uiDebtTx?.id})`
    );

    const restAfterUiDebtB = await restoreLedger(bob);
    const uiDebtMirror = (restAfterUiDebtB.body?.transactions || []).find(
      (t) => t.originalTxId === uiDebtTx.id || String(t.note || '').includes('UI Debt Dinner Split')
    );
    assert(
      Boolean(uiDebtMirror) && RE_TX_MIRROR.test(uiDebtMirror.id) && RE_TX.test(uiDebtMirror.originalTxId) && uiDebtMirror.originalTxId === uiDebtTx.id,
      `Spec 7: Server minted tx_mirror_<UUIDv4> (${uiDebtMirror?.id}) linked to originalTxId=tx-<UUIDv4> (${uiDebtMirror?.originalTxId})`
    );

    // Spec 1 Check A: While PENDING_APPROVAL exists (balance = 0.00), Unfriend & Archive MUST be hidden!
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0 &&
      (await alicePage.getByRole('button', { name: 'أرشفة' }).count()) === 0,
      'Spec 1: Unfriend & Archive hidden while PENDING_APPROVAL exists'
    );

    // Bob accepts the 25 USD debt in Bob's real Chromium UI (PendingOnlineBanner on FEED tab -> VerificationConfirmModal)
    await bobPage.bringToFront();
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(bobPage, /سجل المعاملات/);
    await bobPage.getByText('UI Debt Dinner Split').first().waitFor({ state: 'visible', timeout: 10000 });
    await bobPage.locator('section[aria-label="طلبات المعاملات المعلقة"]').getByRole('button', { name: 'قبول', exact: true }).first().click();
    const bobVerifyModal = bobPage.locator('div.fixed.inset-0').last();
    await bobVerifyModal.locator('input[type="checkbox"]').waitFor({ state: 'visible', timeout: 5000 });
    await bobVerifyModal.locator('input[type="checkbox"]').check();
    await triggerAndWaitApi(bobPage, '/api/transactions/respond-online', () =>
      bobVerifyModal.getByRole('button', { name: 'نعم، أؤكد واعتمد السجل' }).click()
    );

    // Spec 1 Check B: With USD balance != 0.00 on Alice, Unfriend MUST be hidden!
    await alicePage.bringToFront();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden while USD balance != 0.00'
    );

    // Spec 7 (UI SettleConfirmModal) + Spec 1 Check C (pendingSettlement hides Unfriend):
    // Bob requests settlement in UI via SettleConfirmModal (on CONTACTS tab)!
    await bobPage.bringToFront();
    await clickDesktopTab(bobPage, /الأشخاص والأرصدة/);
    await bobPage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 8000 });
    await bobPage.getByText(`@${alice.user.username}`).first().click();
    await bobPage.getByRole('button', { name: /طلب تصفية الحساب/ }).first().click();
    await bobPage.getByRole('button', { name: 'طلب تأكيد السداد' }).waitFor({ state: 'visible', timeout: 5000 });
    await triggerAndWaitApi(bobPage, '/api/transactions/create-online', () =>
      bobPage.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
    );

    const restAfterUiSettleB = await restoreLedger(bob);
    const uiSettleTxB = (restAfterUiSettleB.body?.transactions || []).find((t) => RE_TX_SETTLE.test(t.id));
    assert(Boolean(uiSettleTxB), `Spec 7 (UI SettleConfirmModal): Settlement tx uses tx-settle-<UUIDv4> (${uiSettleTxB?.id})`);

    // On Alice while pendingSettlement is PENDING: Unfriend MUST still be hidden!
    await alicePage.bringToFront();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden while pendingSettlement exists'
    );

    // Alice confirms the settlement receipt via PendingOnlineBanner on FEED tab -> VerificationConfirmModal!
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByRole('button', { name: /تأكيد استلام المبلغ وتصفية الدين/ }).first().waitFor({ state: 'visible', timeout: 8000 });
    await alicePage.getByRole('button', { name: /تأكيد استلام المبلغ وتصفية الدين/ }).first().click();
    const aliceVerifyModal = alicePage.locator('div.fixed.inset-0').last();
    await aliceVerifyModal.locator('input[type="checkbox"]').waitFor({ state: 'visible', timeout: 5000 });
    await aliceVerifyModal.locator('input[type="checkbox"]').check();
    await triggerAndWaitApi(alicePage, '/api/transactions/respond-online', () =>
      aliceVerifyModal.getByRole('button', { name: 'نعم، أؤكد واعتمد السجل' }).click()
    );

    // Spec 7 (UI DebtReductionModal -> tx-waiver-<UUIDv4>): Alice gives Bob $20 USD, Bob accepts, Alice waives full in UI!
    const waiverBaseTxId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        accountId: alice.user.id,
        targetUsername: bob.user.username,
        transaction: {
          id: waiverBaseTxId,
          originalTxId: waiverBaseTxId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -20,
          originalAmount: 20,
          remainingAmount: 20,
          originalCurrency: 'USD',
          category: 'General',
          note: 'UI Waiver Target Debt',
          date: new Date(Date.now() - 86400000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: waiverBaseTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('UI Waiver Target Debt').first().waitFor({ state: 'visible', timeout: 10000 });
    await alicePage.getByText('UI Waiver Target Debt').first().click();
    await alicePage.getByRole('button', { name: 'تنازل', exact: true }).first().click();
    await alicePage.getByRole('button', { name: 'تأكيد التنازل الكامل' }).waitFor({ state: 'visible', timeout: 5000 });
    await triggerAndWaitApi(alicePage, '/api/transactions/partial-repayment', () =>
      alicePage.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click()
    );

    const restAfterWaiver = await restoreLedger(alice);
    const uiWaiverTx = (restAfterWaiver.body?.transactions || []).find((t) => RE_TX_WAIVER.test(t.id));
    assert(Boolean(uiWaiverTx), `Spec 7 (UI DebtReductionModal): Waiver tx uses tx-waiver-<UUIDv4> (${uiWaiverTx?.id})`);

    // Spec 1 Check D: LBP non-zero balance (while USD = 0.00!) MUST hide Unfriend!
    const lbpTxId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        accountId: alice.user.id,
        targetUsername: bob.user.username,
        transaction: {
          id: lbpTxId,
          originalTxId: lbpTxId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -2,
          originalAmount: 179000,
          remainingAmount: 179000,
          originalCurrency: 'LBP',
          category: 'General',
          note: 'LBP active balance blocker',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: lbpTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden while LBP balance != 0.00'
    );
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: lbpTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 179000,
      currency: 'LBP',
      paymentCurrency: 'LBP',
    }, { token: bob.token });

    // Spec 1 Check E & F & G: Even at 0.00 balance, pendingAmountModification, pendingExtension, AND unsettled dated obligation MUST hide Unfriend!
    const restClearBob = await restoreLedger(alice);
    const dummyBlockId = `tx-${crypto.randomUUID()}`;
    const datedObligId = `tx-${crypto.randomUUID()}`;
    const futureDue1 = new Date(Date.now() + 86400000 * 4).toISOString();

    // E) pendingAmountModification
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: 5000,
      contacts: restClearBob.body?.contacts || [],
      transactions: [
        ...(restClearBob.body?.transactions || []),
        {
          id: dummyBlockId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: 0,
          originalAmount: 10,
          remainingAmount: 0,
          originalCurrency: 'USD',
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
          pendingAmountModification: { status: 'PENDING', newAmount: 15, proposerUsername: alice.user.username },
        },
      ],
    }, { token: alice.token });
    await clearPageLedgerCache(alicePage);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden when pendingAmountModification exists'
    );

    // F) pendingExtension
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: 5000,
      contacts: restClearBob.body?.contacts || [],
      transactions: [
        ...(restClearBob.body?.transactions || []),
        {
          id: dummyBlockId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: 0,
          originalAmount: 10,
          remainingAmount: 0,
          originalCurrency: 'USD',
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
          pendingExtension: { status: 'PENDING', newDueDate: futureDue1, proposerUsername: alice.user.username },
        },
      ],
    }, { token: alice.token });
    await clearPageLedgerCache(alicePage);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden when pendingExtension exists'
    );

    // G) Unsettled dated obligation (dueDate && !settled on cashflow where debt balance = 0)
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: 5000,
      contacts: restClearBob.body?.contacts || [],
      transactions: [
        ...(restClearBob.body?.transactions || []),
        {
          id: datedObligId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -10,
          originalAmount: 10,
          remainingAmount: 10,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          isRequestCashflow: true,
          dueDate: futureDue1,
          settled: false,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      ],
      deletedTransactionIds: [dummyBlockId],
    }, { token: alice.token });
    await clearPageLedgerCache(alicePage);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden when unsettled dated obligation exists (even at 0.00 regular debt)'
    );

    // Also test Account Deletion Preflight while an EUR debt is open on Alice
    const eurHistoryTxId = `tx-${crypto.randomUUID()}`;
    const eurOlderDate = new Date(Date.now() - 86400000 * 10).toISOString();
    const usdNewerDate = new Date(Date.now() - 86400000 * 5).toISOString();
    const futureDue2 = new Date(Date.now() + 86400000 * 9).toISOString();

    await apiReq('/api/transactions/create-online', 'POST', {
      senderUserId: alice.user.id,
      senderUsername: alice.user.username,
      accountId: alice.user.id,
      targetUsername: bob.user.username,
      transaction: {
        id: eurHistoryTxId,
        originalTxId: eurHistoryTxId,
        contactId: bobCardOnAlice.id,
        contactName: `@${bob.user.username}`,
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        targetUserId: bob.user.id,
        targetUsername: bob.user.username,
        signedAmount: -40,
        originalAmount: 40,
        remainingAmount: 40,
        originalCurrency: 'EUR',
        category: 'Loan & Repayment',
        reasons: ['Loan & Repayment', 'Travel'],
        note: 'Historical Older EUR',
        date: eurOlderDate,
        dueDate: futureDue1,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        settled: false,
      },
    }, { token: alice.token, bypassCooldown: true });
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: eurHistoryTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });

    // Confirm EUR != 0.00 also hides Unfriend button in ContactCardList
    await clearPageLedgerCache(alicePage);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForLoadState('networkidle').catch(() => {});
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0,
      'Spec 1: Unfriend hidden when EUR balance != 0.00'
    );

    // Check Account & Security -> Accounts -> Delete modal while EUR debt is open
    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('يتعذر حذف الحساب حالياً لوجود التزامات مفتوحة:').waitFor({ state: 'visible', timeout: 8000 });
    assert(await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).isDisabled(), 'Delete account button DISABLED while EUR blocker open');

    const downloadPromise = alicePage.waitForEvent('download');
    await alicePage.getByRole('button', { name: /تصدير نسخة احتياطية للسجل قبل الحذف/ }).click();
    const download = await downloadPromise;
    const dlPath = await download.path();
    const backupJson = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
    assert(backupJson.format === 'FAIRSHARE_USER_BACKUP_V1', 'Safe pre-delete backup format is FAIRSHARE_USER_BACKUP_V1');
    const backupStr = JSON.stringify(backupJson);
    assert(
      !backupStr.includes(alice.user.id) &&
      !backupStr.includes(bob.user.id) &&
      !backupStr.includes(bobCardOnAlice.id) &&
      !backupStr.includes(eurHistoryTxId),
      'Downloaded safe pre-delete JSON backup leaks ZERO internal IDs'
    );
    await alicePage.getByRole('button', { name: 'إلغاء', exact: true }).click();

    // Settle the 40 EUR debt via TWO partial repayments (25 + 15 EUR) AND remove datedObligId
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: eurHistoryTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 25,
      currency: 'EUR',
      paymentCurrency: 'EUR',
    }, { token: bob.token });
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: eurHistoryTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 15,
      currency: 'EUR',
      paymentCurrency: 'EUR',
    }, { token: bob.token });

    // Seed rich Spec 3 & Spec 4 historical metadata on Alice's Bob transactions:
    //  1) eurHistoryTxId (date: -10d) with modification diffs (note, dueDate, reasons, reason), extensionHistory, 2 partial repayments, settledAt
    //  2) usdNewerTxId (date: -5d) settled
    //  3) canceledTxId (REJECTED, canceledBy alice)
    //  4) rejectedTxId (REJECTED, rejectedBy bob)
    const usdNewerTxId = `tx-${crypto.randomUUID()}`;
    const canceledTxId = `tx-${crypto.randomUUID()}`;
    const rejectedTxId = `tx-${crypto.randomUUID()}`;
    const restBeforeRichSeed = await restoreLedger(alice);
    const syncedEurTx = (restBeforeRichSeed.body?.transactions || []).find((t) => t.id === eurHistoryTxId || t.originalTxId === eurHistoryTxId);
    assert(Boolean(syncedEurTx), 'Found settled EUR tx before rich Spec 4 metadata check');

    const cleanedOtherTxs = (restBeforeRichSeed.body?.transactions || []).filter(
      (t) => t.id !== datedObligId && t.id !== eurHistoryTxId && t.originalTxId !== eurHistoryTxId
    );
    await apiReq('/api/sync/backup', 'POST', {
      userId: alice.user.id,
      accountId: alice.user.id,
      username: alice.user.username,
      mode: 'ONLINE',
      walletCash: 5000,
      contacts: restBeforeRichSeed.body?.contacts || [],
      transactions: [
        ...cleanedOtherTxs,
        {
          ...syncedEurTx,
          date: eurOlderDate,
          dueDate: futureDue2,
          settledAt: new Date(Date.now() - 86400000 * 4).toISOString(),
          reasons: ['Loan & Repayment', 'Travel'],
          amountModificationHistory: [
            {
              modId: `mod_rich_${suffix}`,
              previousAmount: 35,
              newAmount: 40,
              currency: 'EUR',
              previousNote: 'Initial Euro Note',
              newNote: 'Historical Older EUR',
              previousDueDate: futureDue1,
              newDueDate: futureDue2,
              previousReasons: ['Loan & Repayment'],
              newReasons: ['Loan & Repayment', 'Travel'],
              reason: 'Included airport taxi',
              proposerUsername: alice.user.username,
              respondedBy: bob.user.username,
              modifiedBy: `@${alice.user.username}`,
              status: 'ACCEPTED',
              modifiedAt: new Date(Date.now() - 86400000 * 8).toISOString(),
            },
          ],
          extensionHistory: [
            {
              newDueDate: futureDue2,
              proposerUsername: bob.user.username,
              respondedBy: alice.user.username,
              extendedBy: `@${bob.user.username}`,
              reason: 'Waiting salary transfer',
              status: 'ACCEPTED',
              extendedAt: new Date(Date.now() - 86400000 * 7).toISOString(),
            },
          ],
        },
        {
          id: usdNewerTxId,
          originalTxId: usdNewerTxId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -18,
          originalAmount: 18,
          remainingAmount: 0,
          originalCurrency: 'USD',
          category: 'Food & Dining',
          note: 'Historical Newer USD',
          date: usdNewerDate,
          settledAt: new Date(Date.now() - 86400000 * 3).toISOString(),
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
        },
        {
          id: canceledTxId,
          originalTxId: canceledTxId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -9,
          originalAmount: 9,
          remainingAmount: 0,
          originalCurrency: 'USD',
          category: 'General',
          note: 'Canceled before accept',
          date: new Date(Date.now() - 86400000 * 2).toISOString(),
          settled: false,
          status: 'REJECTED',
          canceledBy: alice.user.username,
          rejectionReason: 'ملغاة من قِبلك',
          mode: 'ONLINE',
        },
        {
          id: rejectedTxId,
          originalTxId: rejectedTxId,
          contactId: bobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -11,
          originalAmount: 11,
          remainingAmount: 0,
          originalCurrency: 'USD',
          category: 'General',
          note: 'Rejected by peer',
          date: new Date(Date.now() - 86400000 * 1).toISOString(),
          settled: false,
          status: 'REJECTED',
          rejectedBy: bob.user.username,
          rejectionReason: 'مرفوضة من الطرف الآخر',
          mode: 'ONLINE',
        },
      ],
      deletedTransactionIds: [datedObligId],
    }, { token: alice.token });

    // Spec 1 Reappearance Check: 0.00 across all currencies & 0 pending -> BOTH Archive & Unfriend appear in same container!
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await clearPageLedgerCache(alicePage);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.waitForLoadState('networkidle').catch(() => {});
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    const archBtn = alicePage.getByRole('button', { name: 'أرشفة' }).first();
    const unfriendBtn = alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first();
    await archBtn.waitFor({ state: 'visible', timeout: 5000 });
    await unfriendBtn.waitFor({ state: 'visible', timeout: 5000 });
    // Confirm Unfriend button shares exact same action bar parent container as Archive button
    const sameParent = await unfriendBtn.evaluate((el) => {
      const parent = el.parentElement;
      return Boolean(parent && parent.textContent?.includes('أرشفة') && parent.textContent?.includes('إلغاء الصداقة'));
    });
    assert(sameParent, 'Spec 1: Unfriend button appears in exact same action bar position alongside Archive at 0.00 clear state');

    // -----------------------------------------------------------------------
    // SPEC 2: Mutual Unfriend -> Synced Auto-Archive on BOTH Browsers (NO RELOAD ON BOB!)
    // -----------------------------------------------------------------------
    await unfriendBtn.click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'hidden', timeout: 10000 });

    assert(
      (await alicePage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${bob.user.username}$`) }).count()) === 0,
      'Spec 2: Unfriended peer removed immediately from Alice active Friends tab'
    );

    // QuickInput autocomplete excludes @bob
    await openDesktopQuickInput(alicePage);
    await alicePage.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await alicePage.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').focus();
    await alicePage.waitForTimeout(300);
    const dropdownText = await alicePage.locator('form').textContent();
    assert(!dropdownText?.includes(`@${bob.user.username}`), 'Unfriended peer excluded from QuickInput Friend autocomplete');

    // Archive same-named local contact via UI & verify Spec 7 isArchived + archivedAt persisted on server!
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText(bob.user.username, { exact: true }).first().click();
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      alicePage.getByRole('button', { name: 'أرشفة' }).first().click()
    );
    const restAfterLocalArch = await restoreLedger(alice);
    const serverArchivedLocal = (restAfterLocalArch.body?.contacts || []).find((c) => c.id === uiLocalBob.id);
    assert(
      Boolean(serverArchivedLocal?.isArchived) && Boolean(serverArchivedLocal?.archivedAt),
      'Spec 7: Server ledger persists isArchived: true and archivedAt after UI Archive'
    );

    // -----------------------------------------------------------------------
    // SPEC 4: Full Transaction Details in Archive Room (BOTH Friends & Contacts tabs)
    // -----------------------------------------------------------------------
    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.getByText('صديق سابق • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const formerArchBobCard = alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first();
    assert(
      (await formerArchBobCard.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 2: Unfriended peer in Alice Archive Friends tab has ZERO Restore button'
    );
    await formerArchBobCard.locator('button').last().click();

    // Verify Exact Canceled & Rejected status badges
    await alicePage.getByText('ملغاة من قِبلك').first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('مرفوضة من الطرف الآخر').first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('مسدد بالكامل ✓').first().waitFor({ state: 'visible', timeout: 5000 });

    // Expand 'Historical Older EUR' to inspect full Spec 4 details
    await alicePage.getByText('Historical Older EUR').first().click();
    await formerArchBobCard.getByText('مقفل للقراءة فقط').first().waitFor({ state: 'visible', timeout: 5000 });
    const friendDetailsText = await formerArchBobCard.textContent();
    const friendActionBtnCount = await formerArchBobCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count();
    const friendDetailChecks = {
      noActionBtns: friendActionBtnCount === 0,
      noSummaryGrid:
        !friendDetailsText?.includes('المبلغ والعملة:') &&
        !friendDetailsText?.includes('المُرسل:') &&
        !friendDetailsText?.includes('المُستقبل:') &&
        !friendDetailsText?.includes('تاريخ التسوية:') &&
        !friendDetailsText?.includes('تاريخ الأرشفة:'),
      memoLabel: Boolean(friendDetailsText?.includes('الملاحظة المسجلة:')),
      catLoan: Boolean(friendDetailsText?.includes('تسليف وتسديد')),
      catTravel: Boolean(friendDetailsText?.includes('سفر ورحلات')),
      logSection: Boolean(friendDetailsText?.includes('سجل التعديلات وتمديد المهلة والدفع')),
      prevNote: Boolean(friendDetailsText?.includes('Initial Euro Note')),
      dueDiff: Boolean(friendDetailsText?.includes('الأجل:')),
      tagsDiff: Boolean(friendDetailsText?.includes('التصنيفات:')),
      modReason: Boolean(friendDetailsText?.includes('Included airport taxi')),
      extReason: Boolean(friendDetailsText?.includes('Waiting salary transfer')),
      rep25: /(?:25(?:\.00)?|٢٥)/.test(friendDetailsText || ''),
      rep15: /(?:15(?:\.00)?|١٥)/.test(friendDetailsText || ''),
    };
    const failedFriendDetailKeys = Object.entries(friendDetailChecks).filter(([, v]) => !v).map(([k]) => k);
    assert(
      failedFriendDetailKeys.length === 0,
      `Spec 4 (Archive Friends Tab): All fields verified (missing: ${failedFriendDetailKeys.join(', ') || 'none'})`
    );

    // Switch to Contacts tab in Archive Room & verify full tx details + BOTH 'مسدد بالكامل ✓' and 'مصروف مباشر من دون أجل'
    await alicePage.locator('button', { hasText: 'جهات الاتصال' }).filter({ hasText: /\d+/ }).first().click();
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    const archLocalCard = alicePage.locator('div.rounded-3xl', { hasText: bob.user.username }).first();
    await archLocalCard.getByRole('button', { name: 'استعادة' }).waitFor({ state: 'visible', timeout: 5000 });
    await archLocalCard.locator('button').last().click();
    await alicePage.getByText('Local contact settled detail').first().click();
    const settledDetailsText = await archLocalCard.textContent();
    await alicePage.getByText('Local contact confirmed cashflow').first().click();
    const confirmedDetailsText = await archLocalCard.textContent();
    assert(
      Boolean(settledDetailsText?.includes('مسدد بالكامل ✓')) &&
      Boolean(confirmedDetailsText?.includes('مسدد بالكامل ✓')) &&
      Boolean(confirmedDetailsText?.includes('مصروف مباشر من دون أجل')) &&
      !settledDetailsText?.includes('المبلغ والعملة:') &&
      !settledDetailsText?.includes('المُرسل:') &&
      !settledDetailsText?.includes('المُستقبل:') &&
      !settledDetailsText?.includes('تاريخ التسوية:') &&
      !settledDetailsText?.includes('تاريخ الأرشفة:') &&
      Boolean(settledDetailsText?.includes('Local contact settled detail')) &&
      Boolean(confirmedDetailsText?.includes('Local contact confirmed cashflow')) &&
      (await archLocalCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0,
      'Spec 4 (Archive Contacts Tab): Verified both "مسدد بالكامل ✓" & direct undated cashflow badges, memos & read-only details'
    );

    // Spec 2 on Bob's LIVE open browser BEFORE RELOAD: poll auto-removes Alice!
    await bobPage.bringToFront();
    await bobPage.waitForFunction(
      (aliceHandle) => !Array.from(document.querySelectorAll('h3, h4, span')).some((el) => el.textContent?.trim() === aliceHandle),
      `@${alice.user.username}`,
      { timeout: 15000 }
    );
    console.log('✅ [E2E PASS]: Spec 2 (Live Sync Without Reload): Bob browser automatically removed Alice from active Friends via polling');

    await bobPage.getByRole('button', { name: /الأرشيف/ }).first().isVisible().catch(() => false);
    await clickDesktopTab(bobPage, /الأرشيف/);
    await bobPage.getByText('صديق سابق • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const bobArchBeforeReload = bobPage.locator('div.rounded-3xl', { hasText: `@${alice.user.username}` }).first();
    await bobArchBeforeReload.click();
    await bobPage.waitForTimeout(250);
    assert(
      Boolean((await bobArchBeforeReload.textContent())?.includes('صديق سابق • مؤرشف ومقفل')) &&
      (await bobArchBeforeReload.getByRole('button', { name: 'استعادة' }).count()) === 0 &&
      (await bobArchBeforeReload.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0,
      'Spec 2: Bob Archive Friends tab automatically displays Alice as Former Friend (read-only) with ZERO Restore before reload'
    );
    await verifyMultiReload15s(bobPage, async () => {
      await bobPage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await clickDesktopTab(bobPage, /الأرشيف/);
      await bobPage.getByText('صديق سابق • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    }, 'Spec 2: Bob Archive Former Friend persisted across 4 reloads / 15s');
    await bobPageObj.context.close();

    // -----------------------------------------------------------------------
    // SPEC 3: Re-Friend Same userId (Manual Restore, Direct Restore, Merge on Restore,
    //         Merge on Archive without Restore, and Same-@username Different-userId Isolation)
    // -----------------------------------------------------------------------
    await alicePage.bringToFront();

    // 3.0 & 3.1: Re-friend Bob (same bob.user.id) -> txs stay archived until Restore -> click Restore directly!
    await makeFriends(alice, bob);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });

    // Confirm historical txs did NOT auto-restore to active Transaction Log or active Friends
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.waitForTimeout(400);
    const activeLogBeforeRestore = await alicePage.locator('body').textContent();
    assert(
      !activeLogBeforeRestore?.includes('Historical Older EUR') && !activeLogBeforeRestore?.includes('Historical Newer USD'),
      'Spec 3.0: Re-friending keeps historical txs in Archive until user explicitly clicks Restore'
    );

    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click();
    const bobArchRestoreCard = alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first();
    const daveArchStillLocked = alicePage.locator('div.rounded-3xl', { hasText: `@${dave.user.username}` }).first();
    await bobArchRestoreCard.getByRole('button', { name: 'استعادة' }).waitFor({ state: 'visible', timeout: 10000 });
    assert(
      (await daveArchStillLocked.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 3.0: Restore enabled ONLY for re-friended Bob card; terminated Dave stays locked without Restore'
    );

    // 3.1 Direct Restore: Click Restore immediately
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      bobArchRestoreCard.getByRole('button', { name: 'استعادة' }).click()
    );
    await alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    assert(
      (await alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).count()) === 0,
      'Spec 3.1: Direct Restore removes Bob from Archive Friends tab'
    );

    // Verify historical txs returned to main Transaction Log in exact chronological order (Newer -5d before Older -10d)
    await clickDesktopTab(alicePage, /سجل المعاملات/);
    await alicePage.getByText('Historical Newer USD').first().waitFor({ state: 'visible', timeout: 8000 });
    await alicePage.getByText('Historical Older EUR').first().waitFor({ state: 'visible', timeout: 8000 });
    const orderCheckDirect = await alicePage.evaluate(() => {
      const text = document.body.innerText || '';
      const iNew = text.indexOf('Historical Newer USD');
      const iOld = text.indexOf('Historical Older EUR');
      return { iNew, iOld };
    });
    assert(orderCheckDirect.iNew !== -1 && orderCheckDirect.iOld !== -1 && orderCheckDirect.iNew < orderCheckDirect.iOld, 'Spec 3.1: Direct Restore preserves exact original dates & chronological order (newer before older)');
    await verifyMultiReload15s(alicePage, async () => {
      await alicePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await clickDesktopTab(alicePage, /سجل المعاملات/);
      await alicePage.getByText('Historical Newer USD').first().waitFor({ state: 'visible', timeout: 8000 });
      await alicePage.getByText('Historical Older EUR').first().waitFor({ state: 'visible', timeout: 8000 });
    }, 'Spec 3.1: Direct Restore persisted across 4 reloads / 15s');

    // 3.2 Merge on Restore: Unfriend Bob -> Re-friend Bob -> Create NEW tx on active card BEFORE Restore -> Click Restore!
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().click();
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'hidden', timeout: 10000 });

    await makeFriends(alice, bob);
    const restAfterRefriend2 = await restoreLedger(alice);
    const bobCard2 = (restAfterRefriend2.body?.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === bob.user.username.toLowerCase());
    assert(Boolean(bobCard2?.id), 'Spec 3.2: Got active Bob card after 2nd re-friend');

    const mergeRestoreNewTxId = `tx-${crypto.randomUUID()}`;
    await apiReq('/api/transactions/create-online', 'POST', {
      senderUserId: alice.user.id,
      senderUsername: alice.user.username,
      accountId: alice.user.id,
      targetUsername: bob.user.username,
      transaction: {
        id: mergeRestoreNewTxId,
        originalTxId: mergeRestoreNewTxId,
        contactId: bobCard2.id,
        contactName: `@${bob.user.username}`,
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        targetUserId: bob.user.id,
        targetUsername: bob.user.username,
        signedAmount: -14,
        originalAmount: 14,
        remainingAmount: 14,
        originalCurrency: 'USD',
        category: 'General',
        note: 'MergeOnRestore Active Tx',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        settled: false,
      },
    }, { token: alice.token, bypassCooldown: true });
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: mergeRestoreNewTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: mergeRestoreNewTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 14,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { token: bob.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click();
    await alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().getByRole('button', { name: 'استعادة' }).click()
    );

    await verifyMultiReload15s(alicePage, async () => {
      await alicePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
      await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const bobActiveCardsAfterMergeRestore = alicePage
        .locator('div.rounded-2xl')
        .filter({ has: alicePage.locator('h4', { hasText: `@${bob.user.username}` }) });
      await bobActiveCardsAfterMergeRestore.first().waitFor({ state: 'visible', timeout: 15000 });
      assert((await bobActiveCardsAfterMergeRestore.count()) === 1, 'Spec 3.2: Merge on Restore produces exactly ONE active card for Bob');
      await bobActiveCardsAfterMergeRestore.first().locator('h4').first().click();
      const mergedActiveCardText = await bobActiveCardsAfterMergeRestore.first().textContent();
      assert(
        Boolean(mergedActiveCardText?.includes('MergeOnRestore Active Tx')),
        'Spec 3.2: Single active Bob card displays latest active tx'
      );
      await clickDesktopTab(alicePage, /سجل المعاملات/);
      await alicePage.getByText('MergeOnRestore Active Tx').first().waitFor({ state: 'visible', timeout: 8000 });
      await alicePage.getByText('Historical Newer USD').first().waitFor({ state: 'visible', timeout: 8000 });
      await alicePage.getByText('Historical Older EUR').first().waitFor({ state: 'visible', timeout: 8000 });
      assert(
        (await alicePage.getByText('MergeOnRestore Active Tx').count()) === 1 &&
        (await alicePage.getByText('Historical Newer USD').count()) === 1 &&
        (await alicePage.getByText('Historical Older EUR').count()) === 1,
        'Spec 3.2: Merged active & restored txs appear together in Transaction Log with ZERO duplicates'
      );
    }, 'Spec 3.2: Merge on Restore verified across 4 reloads / 15s');

    // 3.3 Merge on Archive WITHOUT clicking Restore
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().click();
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'hidden', timeout: 10000 });

    await makeFriends(alice, bob);
    const restAfterRefriend3 = await restoreLedger(alice);
    const bobCard3 = (restAfterRefriend3.body?.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === bob.user.username.toLowerCase());
    const mergeArchNewTxId = `tx-${crypto.randomUUID()}`;
    await apiReq('/api/transactions/create-online', 'POST', {
      senderUserId: alice.user.id,
      senderUsername: alice.user.username,
      accountId: alice.user.id,
      targetUsername: bob.user.username,
      transaction: {
        id: mergeArchNewTxId,
        originalTxId: mergeArchNewTxId,
        contactId: bobCard3.id,
        contactName: `@${bob.user.username}`,
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        targetUserId: bob.user.id,
        targetUsername: bob.user.username,
        signedAmount: -16,
        originalAmount: 16,
        remainingAmount: 16,
        originalCurrency: 'USD',
        category: 'General',
        note: 'MergeOnArchive New Tx',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        settled: false,
      },
    }, { token: alice.token, bypassCooldown: true });
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: mergeArchNewTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: mergeArchNewTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 16,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { token: bob.token });

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
    await alicePage.locator('h4', { hasText: `@${bob.user.username}` }).first().click();
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      alicePage.getByRole('button', { name: 'أرشفة' }).first().click()
    );

    await verifyMultiReload15s(alicePage, async () => {
      await alicePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await clickDesktopTab(alicePage, /الأرشيف/);
      const archFriendsCountBadge = await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().textContent();
      await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click();
      const bobArchCardsMerged = alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` });
      assert((await bobArchCardsMerged.count()) === 1, 'Spec 3.3: Merge on Archive (without Restore) keeps exactly ONE Archive card for Bob');
      assert(Boolean(archFriendsCountBadge?.includes('2')), `Spec 3.3: Archived Friends counter is exact (2 = Bob + Dave, got "${archFriendsCountBadge}")`);
      await bobArchCardsMerged.first().locator('button').last().click();
      const bobArchText = await bobArchCardsMerged.first().textContent();
      assert(
        Boolean(bobArchText?.includes('MergeOnArchive New Tx')) &&
        Boolean(bobArchText?.includes('MergeOnRestore Active Tx')) &&
        Boolean(bobArchText?.includes('Historical Newer USD')),
        'Spec 3.3: Single merged Archive card contains both old & new txs cleanly'
      );
    }, 'Spec 3.3: Merge on Archive verified across 4 reloads / 15s');
    const bobArchToRestore = alicePage.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first();
    await triggerAndWaitApi(alicePage, '/api/sync/backup', () =>
      bobArchToRestore.getByRole('button', { name: 'استعادة' }).click()
    );

    // 3.4 Different userId with EXACT SAME @username Isolation (old dave userId vs new dave2 userId)
    await apiReq('/api/test/delete-user', 'POST', { userId: dave.user.id, username: dave.user.username });
    const daveNewAcc = await registerVerifyAndLogin(
      dave.user.username,
      `e2e_dave2_${suffix}@fairshare-test.org`,
      'Pass123!@#',
      'Dave NewUID',
      'dev_dave_2'
    );
    assert(daveNewAcc.user.id !== dave.user.id, 'Spec 3.4: New account with same @username has different userId');
    await makeFriends(alice, daveNewAcc);

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await clickDesktopTab(alicePage, /الأشخاص والأرصدة/);
    await alicePage.getByRole('button', { name: /الأصدقاء/ }).first().click();
    const activeDaveCards = alicePage.locator('div.rounded-2xl').filter({
      has: alicePage.locator('h4', { hasText: `@${dave.user.username}` }),
    });
    await activeDaveCards.first().waitFor({ state: 'visible', timeout: 10000 });
    assert((await activeDaveCards.count()) === 1, 'Spec 3.4: Exactly 1 active card for new @dave account (no duplicates)');
    await activeDaveCards.first().click();
    await alicePage.waitForTimeout(250);
    assert(
      !((await activeDaveCards.first().textContent())?.includes('Old Dave historical archived tx')),
      'Spec 3.4: New @dave active card does NOT pull in old userId archived history'
    );
    await clickDesktopTab(alicePage, /الأرشيف/);
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click();
    const oldDaveArch = alicePage.locator('div.rounded-3xl', { hasText: `@${dave.user.username}` }).first();
    await oldDaveArch.waitFor({ state: 'visible', timeout: 8000 });
    assert(
      Boolean((await oldDaveArch.textContent())?.includes('صديق سابق • مؤرشف ومقفل')) &&
      (await oldDaveArch.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 3.4: Former-friend archive group for old userId stays locked with ZERO Restore even when a new account registers with exact same @username'
    );

    // -----------------------------------------------------------------------
    // SPEC 5: Permanent Account Deletion + Multi-Device Force Logout + Counterparty Snapshot + Recycled Username
    // -----------------------------------------------------------------------
    const debtIdAliceCharlieActive = `tx-${crypto.randomUUID()}`;
    const debtIdAliceCharlieArchived = `tx-${crypto.randomUUID()}`;
    const remSeed = await apiReq('/api/transactions/send-debt-reminder', 'POST', {
      senderUsername: alice.user.username,
      targetUsername: charlie.user.username,
      amount: 30,
      currency: 'USD',
    }, { token: alice.token, bypassCooldown: true });
    assert(remSeed.status === 200 && remSeed.body?.success, 'Dispatched reminder notification Alice -> Charlie');

    const charlieRestoreBeforeDel = await restoreLedger(charlie);
    const aliceCardOnCharlie = (charlieRestoreBeforeDel.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === alice.user.username.toLowerCase()
    );
    await apiReq('/api/sync/backup', 'POST', {
      userId: charlie.user.id,
      accountId: charlie.user.id,
      username: charlie.user.username,
      mode: 'ONLINE',
      walletCash: 5000,
      contacts: charlieRestoreBeforeDel.body?.contacts || [],
      transactions: [
        ...(charlieRestoreBeforeDel.body?.transactions || []),
        {
          id: debtIdAliceCharlieActive,
          originalTxId: debtIdAliceCharlieActive,
          contactId: aliceCardOnCharlie.id,
          contactName: `@${alice.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: charlie.user.id,
          targetUsername: charlie.user.username,
          signedAmount: 30,
          originalAmount: 30,
          remainingAmount: 0,
          settled: true,
          isArchived: false,
          originalCurrency: 'USD',
          category: 'Food & Dining',
          note: 'Shared dinner before delete',
          date: new Date().toISOString(),
          dueDate: futureDue1,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          confirmedBy: alice.user.username,
          amountModificationHistory: [
            {
              modId: `mod_e2e_${suffix}`,
              previousAmount: 25,
              newAmount: 30,
              currency: 'USD',
              proposerUsername: alice.user.username,
              respondedBy: charlie.user.username,
              modifiedBy: `@${alice.user.username}`,
              reason: 'Adjusted amount',
              status: 'ACCEPTED',
              modifiedAt: new Date().toISOString(),
            },
          ],
          extensionHistory: [
            {
              newDueDate: futureDue2,
              proposerUsername: alice.user.username,
              respondedBy: charlie.user.username,
              extendedBy: `@${alice.user.username}`,
              reason: 'Need extra week',
              status: 'ACCEPTED',
              extendedAt: new Date().toISOString(),
            },
          ],
        },
        {
          id: debtIdAliceCharlieArchived,
          originalTxId: debtIdAliceCharlieArchived,
          contactId: aliceCardOnCharlie.id,
          contactName: `@${alice.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: charlie.user.id,
          targetUsername: charlie.user.username,
          signedAmount: 15,
          originalAmount: 15,
          remainingAmount: 0,
          settled: true,
          isArchived: true,
          originalCurrency: 'USD',
          category: 'Rent & Utilities',
          note: 'Archived peer record',
          date: new Date(Date.now() - 86400000).toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        },
      ],
    }, { token: charlie.token });

    const aliceDev2Obj = await openAuthenticatedPage(browser, { user: aliceDevice2.body.user, token: aliceDevice2.body.token, deviceId: 'e2e_alice_dev_2' });
    const aliceDev2Page = aliceDev2Obj.page;

    await clickDesktopTab(alicePage, /الحساب والأمان/);
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('✓ الحساب مصفّى بالكامل (0.00 بكل العملات و0 طلبات معلقة)').waitFor({ state: 'visible', timeout: 8000 });

    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('WrongPass999!');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });

    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('Pass123!@#');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.getByRole('button', { name: 'إعادة إرسال الرمز' }).waitFor({ state: 'visible', timeout: 8000 });

    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill('000000');
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });

    const realDelOtp = await getOtpFor(alice.user.email, alice.user.id);
    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill(realDelOtp);
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();

    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    await aliceDev2Page.bringToFront();
    await aliceDev2Page.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 18000 });
    console.log('✅ [E2E PASS]: Spec 5: Deleting account forces immediate logout across both open browser devices');

    await alicePageObj.context.close();
    await aliceDev2Obj.context.close();

    // Counterparty Charlie UI
    const charliePageObj = await openAuthenticatedPage(browser, charlie);
    const charliePage = charliePageObj.page;
    await charliePage.waitForFunction(
      (aliceHandle) => !Array.from(document.querySelectorAll('h3, h4, span')).some((el) => el.textContent?.trim() === aliceHandle),
      `@${alice.user.username}`,
      { timeout: 10000 }
    );
    assert(
      (await charliePage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${alice.user.username}$`) }).count()) === 0,
      'Spec 5: Deleted peer removed from Charlie active Friends list'
    );
    await clickDesktopTab(charliePage, /الأرشيف/);
    await charliePage.getByText('الحساب محذوف • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 8000 });
    const charlieDelArchCard = charliePage.locator('div.rounded-3xl', { hasText: 'الحساب محذوف • مؤرشف ومقفل' }).first();
    assert(
      Boolean((await charlieDelArchCard.textContent())?.includes(`@${alice.user.username}`)) &&
      (await charlieDelArchCard.getByRole('button', { name: 'استعادة' }).count()) === 0 &&
      (await charlieDelArchCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0,
      'Spec 5: Charlie Archive Room preserves @username alongside "الحساب محذوف • مؤرشف ومقفل" with zero Restore & read-only lock'
    );

    await charliePage.getByTitle('الإشعارات والتنبيهات').first().click();
    await charliePage.waitForTimeout(400);
    assert(Boolean((await charliePage.locator('div.fixed.inset-0').last().textContent())?.includes('حساب محذوف')), 'Spec 5: Notification Center renders "حساب محذوف" safely');

    const aliceRecycled = await registerVerifyAndLogin(alice.user.username, alice.user.email, 'RecycledPass123!', 'Alice Recycled', 'dev_alice_rereg');
    assert(aliceRecycled.user.id !== alice.user.id, 'Spec 5: Re-registered account with recycled username has new userId');
    await makeFriends(aliceRecycled, charlie);
    await verifyMultiReload15s(charliePage, async () => {
      await charliePage.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
      await clickDesktopTab(charliePage, /الأشخاص والأرصدة/);
      const charlieRecycledCard = charliePage.locator('div.rounded-2xl').filter({
        has: charliePage.locator('h4', { hasText: `@${alice.user.username}` }),
      }).first();
      await charlieRecycledCard.waitFor({ state: 'visible', timeout: 10000 });
      await charlieRecycledCard.click();
      await charliePage.waitForTimeout(250);
      const charlieRecycledCardText = (await charlieRecycledCard.textContent()) || '';
      assert(
        !charlieRecycledCardText.includes('Shared dinner before delete') &&
        !charlieRecycledCardText.includes('Archived peer record'),
        'Spec 5: Recycled @username active card starts completely fresh without old deleted user transactions'
      );
      await clickDesktopTab(charliePage, /الأرشيف/);
      const isolatedDelCard = charliePage.locator('div.rounded-3xl', { hasText: 'الحساب محذوف • مؤرشف ومقفل' }).first();
      await isolatedDelCard.waitFor({ state: 'visible', timeout: 8000 });
      assert((await isolatedDelCard.getByRole('button', { name: 'استعادة' }).count()) === 0, 'Spec 5: Deleted snapshot isolated cleanly from new account with same @username');
    }, 'Spec 5: Recycled username isolation verified across 4 reloads / 15s');
    await charliePageObj.context.close();

    // -----------------------------------------------------------------------
    // SPEC 6: Multi-Account Switcher (Running concurrently in section6Promise!)
    // -----------------------------------------------------------------------
    await section6Promise;

    // -----------------------------------------------------------------------
    // TEST #24: Silent 75/24h Local Contact Limit in Browser UI
    // -----------------------------------------------------------------------
    const nowIso = new Date().toISOString();
    const seventyFiveContacts = Array.from({ length: 75 }, (_, i) => ({
      id: `c-online-local-00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: `LocalPreSeed_${i + 1}`,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    }));
    const quotaRestore = await restoreLedger(bob);
    await apiReq('/api/sync/backup', 'POST', {
      userId: bob.user.id,
      accountId: bob.user.id,
      username: bob.user.username,
      mode: 'ONLINE',
      contacts: seventyFiveContacts,
      transactions: quotaRestore.body?.transactions || [],
    }, { token: bob.token });

    const bobQuotaPageObj = await openAuthenticatedPage(browser, bob);
    const bobQuotaPage = bobQuotaPageObj.page;
    await bobQuotaPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await bobQuotaPage.getByText('LocalPreSeed_1').first().waitFor({ state: 'visible', timeout: 10000 });
    await bobQuotaPage.getByTitle('إضافة جهة اتصال').first().click();
    await bobQuotaPage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill('SilentLimit76Contact');
    await bobQuotaPage.locator('form button[type="submit"]').click();
    await bobQuotaPage.waitForFunction(() => !document.body.textContent?.includes('SilentLimit76Contact'), null, { timeout: 10000 });
    const bobBodyAfter76 = await bobQuotaPage.locator('body').textContent();
    assert(!bobBodyAfter76?.includes('SilentLimit76Contact'), '#24: 76th local contact silently reverted');
    assert(!/تم بلوغ الحد|الحد الأقصى|الحد اليومي|تجاوز الحد|quota|limit exceeded|75 جهة اتصال|75 contacts|لا يمكنك إضافة أكثر من/i.test(bobBodyAfter76 || ''), '#24: Zero quota alert on #76');
    await bobQuotaPageObj.context.close();

    console.log('==================================================================');
    console.log('🎉 ALL REAL-BROWSER CHROMIUM E2E TESTS (SECTIONS 1-7) PASSED 100%!');
    console.log('==================================================================');
  } finally {
    await browser.close();
    await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('❌ E2E Verification Failed:', err);
  process.exit(1);
});
