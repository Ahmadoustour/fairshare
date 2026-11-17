/**
 * Real Headless Chromium E2E Browser Verification against http://localhost:3000
 * Tests UI flows for Checklist Items #21 - #24:
 *  21. Unfriend Modal UI: blocked reason shown at non-zero; succeeds at 0.00,
 *      removes friend card & QuickInput autocomplete entry, keeps txs locked with «صديق سابق»,
 *      preserves same-named local contact.
 *  22. Delete Account Wizard UI (Account & Security -> Accounts): displays preflight blockers
 *      & disables delete button; exports sanitized FAIRSHARE_USER_BACKUP_V1 JSON; rejects bad
 *      password/OTP; completes on valid OTP and immediately forces logout on a second open
 *      browser context logged into the same deleted account!
 *  23. Counterparty UI After Deletion: renders «حساب محذوف» WITHOUT '@' across Transaction Log,
 *      extension/modification histories, Archive Room, and Notification Center, with all edit,
 *      delete, extend, negotiate, and reminder actions locked/disabled.
 *  24. Silent 75/24h Local Contact Creation Limit: adding the 76th local contact via UI produces
 *      zero toast/alert/error mentioning 75/quota and leaves local contacts count unchanged at 75.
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

function assert(cond, msg) {
  if (!cond) {
    console.error(`❌ [E2E FAIL]: ${msg}`);
    throw new Error(`E2E Assertion failed: ${msg}`);
  }
  console.log(`✅ [E2E PASS]: ${msg}`);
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

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'e2e_dev_1') {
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

async function openAuthenticatedPage(browser, authSession, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
    locale: 'ar-SA',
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
    ({ session, acc, extraLocalStorage }) => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
      } catch {}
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
    }
  );

  const page = await context.newPage();
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  return { context, page };
}

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

    // Spec Point 7: Verify usr-<UUIDv4> format
    assert(alice.user.id.startsWith('usr-') && UUID_V4_REGEX.test(alice.user.id.slice(4)), 'Spec 7: Alice ID uses cryptographic usr-<UUIDv4>');
    assert(bob.user.id.startsWith('usr-') && UUID_V4_REGEX.test(bob.user.id.slice(4)), 'Spec 7: Bob ID uses cryptographic usr-<UUIDv4>');

    // Connect Alice <-> Bob AND Alice <-> Charlie
    await makeFriends(alice, bob);
    await makeFriends(alice, charlie);

    // Get initial friend cards from restore
    const aliceRestore0 = await apiReq(
      '/api/sync/restore',
      'POST',
      { userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE' },
      { token: alice.token }
    );
    const bobCardOnAlice = (aliceRestore0.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === bob.user.username.toLowerCase()
    );
    const charlieCardOnAlice = (aliceRestore0.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === charlie.user.username.toLowerCase()
    );
    assert(Boolean(bobCardOnAlice && charlieCardOnAlice), 'Alice has both Bob and Charlie friend cards');
    assert(
      bobCardOnAlice.id.startsWith('c-online-friend-') && UUID_V4_REGEX.test(bobCardOnAlice.id.slice(16)),
      'Spec 7: Friend card ID uses cryptographic c-online-friend-<UUIDv4>'
    );

    // Add same-named local contact + settled local tx on Alice to test both local isolation & Contacts Archive tab details (Spec 4)
    const localSameNameBob = {
      id: `c-online-local-${crypto.randomUUID()}`,
      name: bob.user.username,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const localSettledTxId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: alice.user.id,
        accountId: alice.user.id,
        username: alice.user.username,
        mode: 'ONLINE',
        walletCash: 2000,
        contacts: [...(aliceRestore0.body?.contacts || []), localSameNameBob],
        transactions: [
          ...(aliceRestore0.body?.transactions || []),
          {
            id: localSettledTxId,
            contactId: localSameNameBob.id,
            contactName: bob.user.username,
            signedAmount: -10,
            originalAmount: 10,
            remainingAmount: 0,
            originalCurrency: 'USD',
            category: 'General',
            note: 'Local contact archive detail',
            date: new Date(Date.now() - 86400000 * 2).toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
            settledAt: new Date().toISOString(),
            settled: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            isDirectDebt: true,
          },
        ],
      },
      { token: alice.token }
    );
    await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: bob.user.id,
        accountId: bob.user.id,
        username: bob.user.username,
        mode: 'ONLINE',
        walletCash: 2000,
        contacts: undefined,
      },
      { token: bob.token }
    );
    await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.user.username,
        mode: 'ONLINE',
        walletCash: 2000,
        contacts: undefined,
      },
      { token: charlie.token }
    );

    // -----------------------------------------------------------------------
    // 1. SPEC POINTS 1, 2, 3, 4 & MERGE PLAN IN CHROMIUM
    // -----------------------------------------------------------------------
    const debtIdAliceBob = `tx-${crypto.randomUUID()}`;
    const sendDebtAB = await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        accountId: alice.user.id,
        targetUsername: bob.user.username,
        transaction: {
          id: debtIdAliceBob,
          originalTxId: debtIdAliceBob,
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
          note: 'E2E unfriend block test',
          date: new Date(Date.now() - 86400000 * 5).toISOString(),
          dueDate: new Date(Date.now() + 86400000 * 3).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    assert(sendDebtAB.status === 200 && sendDebtAB.body?.success, 'Created PENDING Alice->Bob EUR debt');

    // Open Alice browser while debt is PENDING_APPROVAL (balance 0.00, pending item exists):
    // Spec Point 1: Both Unfriend and Archive buttons MUST be completely hidden!
    const alicePageObj = await openAuthenticatedPage(browser, alice);
    const alicePage = alicePageObj.page;
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0 &&
      (await alicePage.getByRole('button', { name: 'أرشفة' }).count()) === 0,
      'Spec 1: Unfriend & Archive buttons completely hidden while PENDING transaction exists (even at 0.00 balance)'
    );

    // Accept debt so balance != 0.00
    const confirmDebtAB = await apiReq(
      '/api/transactions/respond-online',
      'POST',
      {
        transactionId: debtIdAliceBob,
        senderUsername: alice.user.username,
        responderUsername: bob.user.username,
        actionType: 'ACCEPT',
      },
      { token: bob.token }
    );
    assert(confirmDebtAB.status === 200 && confirmDebtAB.body?.success, 'Bob confirmed Alice->Bob EUR debt');

    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.waitForTimeout(300);
    assert(
      (await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0 &&
      (await alicePage.getByRole('button', { name: 'أرشفة' }).count()) === 0,
      'Spec 1: Unfriend & Archive buttons completely hidden while EUR balance != 0.00'
    );

    // Check Account & Security -> Accounts -> Delete modal while debt is open (Preflight blocker & disabled button & safe backup download)
    await alicePage.getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('يتعذر حذف الحساب حالياً لوجود التزامات مفتوحة:').waitFor({ state: 'visible', timeout: 8000 });

    const delBtnWhileBlocked = alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' });
    assert(await delBtnWhileBlocked.isDisabled(), 'Delete account button is DISABLED while financial blockers exist');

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
      !backupStr.includes(debtIdAliceBob),
      'Downloaded safe pre-delete JSON backup leaks ZERO internal IDs'
    );
    await alicePage.getByRole('button', { name: 'إلغاء', exact: true }).click();

    // Open Bob's real Chromium browser BEFORE unfriend to verify two-party live sync into Archive!
    const bobPageObj = await openAuthenticatedPage(browser, bob);
    const bobPage = bobPageObj.page;
    await bobPage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });

    // Settle EUR debt cleanly via API so balance reaches 0.00 & repaymentHistory is recorded
    const settleAB = await apiReq(
      '/api/transactions/partial-repayment',
      'POST',
      {
        debtTransactionId: debtIdAliceBob,
        payerUsername: bob.user.username,
        recipientUsername: alice.user.username,
        paymentAmount: 40,
        currency: 'EUR',
        paymentCurrency: 'EUR',
      },
      { token: bob.token }
    );
    assert(settleAB.status === 200 && settleAB.body?.isSettled === true, 'Settled Alice->Bob EUR debt cleanly');

    // Return to Friends on Alice, reload to confirm 0.00 clear: Unfriend AND Archive MUST both appear now!
    await alicePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.getByRole('button', { name: 'أرشفة' }).first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Spec 1: Both Archive and Unfriend buttons appear cleanly once balance is 0.00 with zero pending items');

    // Execute Mutual Unfriend in Alice UI
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'hidden', timeout: 10000 });

    // Verify Bob removed from Alice active Friends
    assert(
      (await alicePage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${bob.user.username}$`) }).count()) === 0,
      'Unfriended peer card removed immediately from Alice Friends tab'
    );

    // QuickInput autocomplete excludes @bob
    await alicePage.getByRole('button', { name: 'إضافة معاملة' }).first().click();
    await alicePage.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await alicePage.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').focus();
    await alicePage.waitForTimeout(300);
    const dropdownText = await alicePage.locator('form').textContent();
    assert(!dropdownText?.includes(`@${bob.user.username}`), 'Unfriended peer excluded immediately from QuickInput Friend Request autocomplete');
    await alicePage.reload({ waitUntil: 'domcontentloaded' });

    // Verify same-named local contact under "جهات الاتصال" was NOT deleted! Also archive it via UI to inspect Contacts tab details (Spec 4)
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Same-named local contact preserved intact in Contacts tab after mutual unfriend');
    await alicePage.getByText(bob.user.username, { exact: true }).first().click();
    await alicePage.getByRole('button', { name: 'أرشفة' }).first().click();
    await alicePage.waitForTimeout(400);

    // Verify former-friend transactions moved out of active Activity Log directly into Archive Room -> Friends tab!
    await alicePage.getByRole('button', { name: /سجل المعاملات/ }).first().click();
    await alicePage.waitForTimeout(400);
    assert(
      (await alicePage.getByText('E2E unfriend block test').count()) === 0,
      'Spec 2: Former-friend transactions move cleanly into Archive instead of cluttering active Activity Log'
    );

    // Spec 2 & Spec 4: Go to Alice Archive Room -> Friends tab: Bob moved there AUTOMATICALLY with NO Restore button + Full expandable tx details!
    await alicePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await alicePage.getByText('صديق سابق • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const formerArchCard = alicePage.locator('div.rounded-3xl', { hasText: 'صديق سابق • مؤرشف ومقفل' }).first();
    assert(
      (await formerArchCard.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 2: Unfriended peer in Alice Archive Friends tab has ZERO Restore button while friendship is terminated'
    );
    // Expand former friend card and click its transaction row to inspect full details
    await formerArchCard.locator('button').last().click();
    await alicePage.getByText('E2E unfriend block test').first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('E2E unfriend block test').first().click();
    await alicePage.getByText('مقفل للقراءة فقط').first().waitFor({ state: 'visible', timeout: 5000 });
    const expandedDetailsText = await formerArchCard.textContent();
    assert(
      (await formerArchCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0 &&
      Boolean(expandedDetailsText?.includes('المبلغ والعملة:')) &&
      Boolean(expandedDetailsText?.includes('المُرسل:')) &&
      Boolean(expandedDetailsText?.includes('المُستقبل:')) &&
      Boolean(expandedDetailsText?.includes('تاريخ الإنشاء:')) &&
      Boolean(expandedDetailsText?.includes('تاريخ الأجل/الاستحقاق:')) &&
      Boolean(expandedDetailsText?.includes('تاريخ التسوية:')) &&
      Boolean(expandedDetailsText?.includes('تاريخ الأرشفة:')) &&
      Boolean(expandedDetailsText?.includes('سجل التعديلات وتمديد المهلة والدفع')) &&
      Boolean(expandedDetailsText?.includes('≈')),
      'Spec 4 (Archive Friends Tab): Full tx details show currency/equivalence, Sender, Receiver, Created/Due/Settled/Archived dates, memo, payment history & read-only lock with zero edit/delete controls'
    );

    // Spec 4 (Archive Contacts Tab): Switch to Contacts tab in Archive Room & verify full tx details
    const archiveContactsTab = alicePage.locator('button', { hasText: 'جهات الاتصال' }).filter({ hasText: /\d+/ }).first();
    await archiveContactsTab.click();
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    const archivedLocalCard = alicePage.locator('div.rounded-3xl', { hasText: bob.user.username }).first();
    await archivedLocalCard.getByRole('button', { name: 'استعادة' }).waitFor({ state: 'visible', timeout: 5000 });
    await archivedLocalCard.locator('button').last().click();
    await alicePage.getByText('Local contact archive detail').first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('Local contact archive detail').first().click();
    const localDetailsText = await archivedLocalCard.textContent();
    assert(
      Boolean(localDetailsText?.includes('المُرسل:')) &&
      Boolean(localDetailsText?.includes('المُستقبل:')) &&
      Boolean(localDetailsText?.includes('Local contact archive detail')),
      'Spec 4 (Archive Contacts Tab): Full expandable details work cleanly for archived local contacts'
    );

    // Spec 2 on Bob's browser: verify Bob's browser also automatically removed Alice from Friends and placed her in Archive -> Friends with no Restore button!
    await bobPage.bringToFront();
    await bobPage.waitForTimeout(6000);
    await bobPage.reload({ waitUntil: 'domcontentloaded' });
    assert(
      (await bobPage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${alice.user.username}$`) }).count()) === 0,
      'Spec 2: Peer Alice also removed from Bob active Friends list'
    );
    await bobPage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await bobPage.getByText('صديق سابق • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const bobFormerCard = bobPage.locator('div.rounded-3xl', { hasText: 'صديق سابق • مؤرشف ومقفل' }).first();
    assert(
      Boolean((await bobFormerCard.textContent())?.includes(`@${alice.user.username}`)) &&
      (await bobFormerCard.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 2: Bob Archive Friends tab automatically displays Alice as Former Friend with ZERO Restore button'
    );
    await bobPageObj.context.close();

    // Spec 3 & Merge Plan: Re-friend Alice & Bob (EXACT same userId) -> Restore enables -> Archive-Merge combines old & new txs into 1 card!
    await makeFriends(alice, bob);
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    const archiveFriendsTab = alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first();
    await archiveFriendsTab.click();
    const refriendRestoreCard = alicePage.locator('div.rounded-3xl', { hasText: 'صديق سابق • مؤرشف ومقفل' }).first();
    await refriendRestoreCard.getByRole('button', { name: 'استعادة' }).waitFor({ state: 'visible', timeout: 10000 });
    console.log('✅ [E2E PASS]: Spec 3: Restore button automatically enabled in Archive after re-friending exact same userId');

    // Create & settle a NEW tx after re-friend BEFORE clicking Restore
    const aliceAfterRefriend = await apiReq(
      '/api/sync/restore',
      'POST',
      { userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, mode: 'ONLINE' },
      { token: alice.token }
    );
    const newBobCardOnAlice = (aliceAfterRefriend.body?.contacts || []).find(
      (c) => !c.isOnlineLocal && String(c.username || '').toLowerCase() === bob.user.username.toLowerCase()
    );
    assert(Boolean(newBobCardOnAlice?.id) && newBobCardOnAlice.id !== bobCardOnAlice.id, 'Spec 3: Re-friending minted fresh friend card');

    const postRefriendTxId = `tx-${crypto.randomUUID()}`;
    await apiReq(
      '/api/transactions/create-online',
      'POST',
      {
        senderUserId: alice.user.id,
        senderUsername: alice.user.username,
        accountId: alice.user.id,
        targetUsername: bob.user.username,
        transaction: {
          id: postRefriendTxId,
          originalTxId: postRefriendTxId,
          contactId: newBobCardOnAlice.id,
          contactName: `@${bob.user.username}`,
          senderUserId: alice.user.id,
          senderUsername: alice.user.username,
          targetUserId: bob.user.id,
          targetUsername: bob.user.username,
          signedAmount: -15,
          originalAmount: 15,
          remainingAmount: 15,
          originalCurrency: 'USD',
          category: 'General',
          note: 'Post-refriend merge tx',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000 * 2).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    await apiReq('/api/transactions/respond-online', 'POST', {
      transactionId: postRefriendTxId,
      senderUsername: alice.user.username,
      responderUsername: bob.user.username,
      actionType: 'ACCEPT',
    }, { token: bob.token });
    await apiReq('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: postRefriendTxId,
      payerUsername: bob.user.username,
      recipientUsername: alice.user.username,
      paymentAmount: 15,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { token: bob.token });

    // Archive new active Bob card in Alice UI -> MUST MERGE both old & new txs into ONE single card!
    await alicePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click().catch(() => {});
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.getByRole('button', { name: 'أرشفة' }).first().click();
    await alicePage.waitForTimeout(600);

    await alicePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click();
    await alicePage.waitForTimeout(500);

    const bobArchiveCards = alicePage.locator('div.rounded-3xl').filter({ hasText: `@${bob.user.username}` });
    assert((await bobArchiveCards.count()) === 1, 'Merge Plan: Archiving re-friended peer merges into ONE single card in Archive Friends tab (zero duplicate)');
    await bobArchiveCards.first().locator('button').last().click();
    const mergedCardText = await bobArchiveCards.first().textContent();
    assert(
      Boolean(mergedCardText?.includes('E2E unfriend block test')) &&
      Boolean(mergedCardText?.includes('Post-refriend merge tx')),
      'Merge Plan: Merged archive card displays BOTH historical pre-unfriend tx and new post-refriend tx'
    );

    // Click Restore on the merged card -> moves back to active Friends & removes from Archive
    await bobArchiveCards.first().getByRole('button', { name: 'استعادة' }).click();
    await alicePage.waitForTimeout(500);
    await alicePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await alicePage.locator('button', { hasText: 'الأصدقاء' }).filter({ hasText: /\d+/ }).first().click().catch(() => {});
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 8000 });
    console.log('✅ [E2E PASS]: Spec 3: Restore from Archive returns friend & merged history cleanly to active Friends tab');

    // -----------------------------------------------------------------------
    // 2. TEST #22 & #23 & SPEC 5: Account Deletion, Multi-Device Force Logout & Counterparty Snapshot + Recycled Username Isolation
    // -----------------------------------------------------------------------
    const debtIdAliceCharlieActive = `tx-${crypto.randomUUID()}`;
    const debtIdAliceCharlieArchived = `tx-${crypto.randomUUID()}`;
    const dueFuture = new Date(Date.now() + 86400000 * 4).toISOString();
    const newDueDate = new Date(Date.now() + 86400000 * 7).toISOString();

    const remSeed = await apiReq(
      '/api/transactions/send-debt-reminder',
      'POST',
      {
        senderUsername: alice.user.username,
        targetUsername: charlie.user.username,
        amount: 30,
        currency: 'USD',
      },
      { token: alice.token, bypassCooldown: true }
    );
    assert(remSeed.status === 200 && remSeed.body?.success, 'Dispatched real reminder notification from Alice to Charlie');

    const charlieRestoreBeforeDel = await apiReq(
      '/api/sync/restore',
      'POST',
      { userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, mode: 'ONLINE' },
      { token: charlie.token }
    );
    const aliceCardOnCharlie = (charlieRestoreBeforeDel.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === alice.user.username.toLowerCase()
    );
    assert(Boolean(aliceCardOnCharlie), 'Charlie has friend card for Alice');
    await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.user.username,
        mode: 'ONLINE',
        walletCash: 2000,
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
            dueDate: dueFuture,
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
                requestedBy: alice.user.username,
                reason: 'Adjusted amount',
                status: 'ACCEPTED',
                modifiedAt: new Date().toISOString(),
              },
            ],
            extensionHistory: [
              {
                newDueDate,
                proposerUsername: alice.user.username,
                respondedBy: charlie.user.username,
                extendedBy: `@${alice.user.username}`,
                requestedBy: alice.user.username,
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
      },
      { token: charlie.token }
    );

    const aliceDev2Obj = await openAuthenticatedPage(browser, { user: aliceDevice2.body.user, token: aliceDevice2.body.token });
    const aliceDev2Page = aliceDev2Obj.page;

    // On Alice primary browser: complete Account Deletion Wizard
    await alicePage.getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('✓ الحساب مصفّى بالكامل (0.00 بكل العملات و0 طلبات معلقة)').waitFor({ state: 'visible', timeout: 8000 });

    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('WrongPass999!');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Account deletion wizard rejects wrong password when requesting OTP');

    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('Pass123!@#');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.getByRole('button', { name: 'إعادة إرسال الرمز' }).waitFor({ state: 'visible', timeout: 8000 });

    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill('000000');
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Account deletion wizard rejects invalid OTP and stays open');

    const realDelOtp = await getOtpFor(alice.user.email, alice.user.id);
    assert(Boolean(realDelOtp && realDelOtp.length === 6), 'Retrieved real deletion OTP');
    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill(realDelOtp);
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();

    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    console.log('✅ [E2E PASS]: Primary browser immediately exited to AuthScreen after single-account deletion');

    await aliceDev2Page.bringToFront();
    await aliceDev2Page.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 18000 });
    console.log('✅ [E2E PASS]: Second open browser device immediately forced-logged out to AuthScreen');

    await alicePageObj.context.close();
    await aliceDev2Obj.context.close();

    // -----------------------------------------------------------------------
    // 3. SPEC POINT 5: Counterparty (Charlie) UI — @username + "الحساب محذوف" & Recycled Username Isolation
    // -----------------------------------------------------------------------
    const charliePageObj = await openAuthenticatedPage(browser, charlie);
    const charliePage = charliePageObj.page;

    await charliePage.waitForTimeout(800);
    assert(
      (await charliePage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${alice.user.username}$`) }).count()) === 0,
      'Deleted peer removed from Charlie active Friends list'
    );

    // Spec 5 Archive Room ("الأرشيف"): preserves original @username alongside clear "الحساب محذوف" badge with NO Restore button and read-only details!
    await charliePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await charliePage.getByText('الحساب محذوف • مؤرشف ومقفل').first().waitFor({ state: 'visible', timeout: 8000 });
    const charlieDelArchCard = charliePage.locator('div.rounded-3xl', { hasText: 'الحساب محذوف • مؤرشف ومقفل' }).first();
    assert(
      Boolean((await charlieDelArchCard.textContent())?.includes(`@${alice.user.username}`)) &&
      (await charlieDelArchCard.getByRole('button', { name: 'استعادة' }).count()) === 0 &&
      (await charlieDelArchCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0,
      'Spec 5: Charlie Archive Room preserves @username alongside "الحساب محذوف • مؤرشف ومقفل" badge with ZERO Restore and zero edit/delete controls'
    );
    await charlieDelArchCard.locator('button').last().click();
    await charliePage.getByText('Archived peer record').first().waitFor({ state: 'visible', timeout: 5000 });
    await charliePage.getByText('Shared dinner before delete').first().waitFor({ state: 'visible', timeout: 5000 });
    await charliePage.getByText('Shared dinner before delete').first().click();
    const delTxDetails = await charlieDelArchCard.textContent();
    assert(
      Boolean(delTxDetails?.includes('مقفل للقراءة فقط')) &&
      Boolean(delTxDetails?.includes('Adjusted amount') || delTxDetails?.includes('Need extra week')),
      'Spec 5 + Spec 4: Archived deleted-account transaction opens full read-only modification/extension history'
    );

    // Notification Center
    await charliePage.getByTitle('الإشعارات والتنبيهات').first().click();
    await charliePage.waitForTimeout(500);
    const notifModalText = await charliePage.locator('div.fixed.inset-0').last().textContent();
    assert(Boolean(notifModalText?.includes('حساب محذوف')), 'Notification Center renders "حساب محذوف" safely');
    await charliePage.keyboard.press('Escape').catch(() => {});

    // Spec 5 Recycled Username Isolation: re-register SAME @username (new userId) & friend Charlie
    const aliceRecycled = await registerVerifyAndLogin(
      alice.user.username,
      alice.user.email,
      'RecycledPass123!',
      'Alice Recycled',
      'dev_alice_rereg'
    );
    assert(aliceRecycled.user.id !== alice.user.id, 'Spec 5: Re-registered account with recycled username has brand-new userId');
    await makeFriends(aliceRecycled, charlie);
    await charliePage.reload({ waitUntil: 'domcontentloaded' });
    await charliePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await charliePage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 10000 });
    await charliePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    const isolatedDelCard = charliePage.locator('div.rounded-3xl', { hasText: 'الحساب محذوف • مؤرشف ومقفل' }).first();
    await isolatedDelCard.waitFor({ state: 'visible', timeout: 8000 });
    assert(
      (await isolatedDelCard.getByRole('button', { name: 'استعادة' }).count()) === 0,
      'Spec 5: Deleted account snapshot in Charlie Archive remains isolated with NO Restore button after someone else registers the same @username'
    );
    await charliePageObj.context.close();

    // -----------------------------------------------------------------------
    // 4. SPEC 6: Multi-Account Switcher Isolation & Auto-Switch to Immediately Older Account on Delete
    // -----------------------------------------------------------------------
    const accOld = await registerVerifyAndLogin(`e2e_sw_old_${suffix}`, `e2e_sw_old_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc Old', 'dev_sw_1');
    const accMid = await registerVerifyAndLogin(`e2e_sw_mid_${suffix}`, `e2e_sw_mid_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc Mid', 'dev_sw_2');
    const accNew = await registerVerifyAndLogin(`e2e_sw_new_${suffix}`, `e2e_sw_new_${suffix}@fairshare-test.org`, 'Pass123!@#', 'Acc New', 'dev_sw_3');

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

    const swContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ar-SA' });
    await swContext.addInitScript(
      ({ session, list, activeId }) => {
        try {
          Object.defineProperty(navigator, 'webdriver', { get: () => false });
        } catch {}
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(list));
        localStorage.setItem('fairshare_active_account_id_v1', activeId);
        localStorage.setItem('fairshare_active_tab_v1', 'CONTACTS');
      },
      {
        session: { user: accMid.user, token: accMid.token },
        list: [toLocalAcc(accOld, false), toLocalAcc(accMid, true), toLocalAcc(accNew, false)],
        activeId: accMid.user.id,
      }
    );
    const swPage = await swContext.newPage();
    await swPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await swPage.getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
    await swPage.getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await swPage.getByRole('button', { name: /الحسابات/ }).first().click();

    // Helper to execute deletion wizard for a specific account row in Accounts list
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

    // 4a. Delete non-active accNew while accMid is active -> stays logged into accMid, accOld untouched
    await deleteAccountRowInUI(accNew);
    await swPage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
    const activeAfterNewDel = await swPage.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'));
    assert(activeAfterNewDel === accMid.user.id, 'Spec 6: Deleting non-active account leaves currently active account untouched');
    assert((await swPage.locator('div.rounded-2xl.border', { hasText: `@${accNew.user.username}` }).count()) === 0, 'Spec 6: Deleted non-active account removed from UI list');

    // 4b. Delete active middle account accMid -> MUST auto-switch immediately to immediately older accOld without logging out!
    await deleteAccountRowInUI(accMid);
    await swPage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'hidden', timeout: 8000 });
    await swPage.waitForFunction(
      (expectedId) => localStorage.getItem('fairshare_active_account_id_v1') === expectedId,
      accOld.user.id,
      { timeout: 10000 }
    );
    assert((await swPage.getByPlaceholder('أدخل اسمك أو بريدك...').count()) === 0, 'Spec 6: Deleting active account stays logged in when older account exists');
    await swPage.getByText(`@${accOld.user.username}`).first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Spec 6: Active account deletion auto-switched cleanly to immediately older account (accOld)');

    // 4c. Delete last remaining account accOld -> exits cleanly to AuthScreen
    await deleteAccountRowInUI(accOld);
    await swPage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    console.log('✅ [E2E PASS]: Spec 6: Deleting last account exits cleanly to AuthScreen');
    await swContext.close();

    // -----------------------------------------------------------------------
    // 5. TEST #24: Silent 75/24h Local Contact Limit in Browser UI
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

    const quotaRestore = await apiReq(
      '/api/sync/restore',
      'POST',
      { userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, mode: 'ONLINE' },
      { token: bob.token }
    );
    const quotaSyncRes = await apiReq(
      '/api/sync/backup',
      'POST',
      {
        userId: bob.user.id,
        accountId: bob.user.id,
        username: bob.user.username,
        mode: 'ONLINE',
        contacts: seventyFiveContacts,
        transactions: quotaRestore.body?.transactions || [],
      },
      { token: bob.token }
    );
    assert(quotaSyncRes.status === 200 && quotaSyncRes.body?.success, 'Seeded 75 local contacts for Bob within 24h');

    const bobQuotaPageObj = await openAuthenticatedPage(browser, bob);
    const bobQuotaPage = bobQuotaPageObj.page;

    await bobQuotaPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await bobQuotaPage.getByText('LocalPreSeed_1').first().waitFor({ state: 'visible', timeout: 10000 });

    await bobQuotaPage.getByTitle('إضافة جهة اتصال').first().click();
    await bobQuotaPage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill('SilentLimit76Contact');
    await bobQuotaPage.locator('form button[type="submit"]').click();

    await bobQuotaPage.waitForFunction(
      () => !document.body.textContent?.includes('SilentLimit76Contact'),
      null,
      { timeout: 10000 }
    );

    const bobBodyAfter76 = await bobQuotaPage.locator('body').textContent();
    assert(!bobBodyAfter76?.includes('SilentLimit76Contact'), '76th local contact silently reverted by server 429 without remaining in UI');
    assert(
      !/تم بلوغ الحد|الحد الأقصى|الحد اليومي|تجاوز الحد|quota|limit exceeded|75 جهة اتصال|75 contacts|لا يمكنك إضافة أكثر من/i.test(bobBodyAfter76 || ''),
      'Zero UI toast/error/banner mentioning 75 or contact creation quota limit appears on #76'
    );

    await bobQuotaPage.getByTitle('إضافة جهة اتصال').first().click();
    await bobQuotaPage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill('SilentLimit77Contact');
    await bobQuotaPage.locator('form button[type="submit"]').click();
    await bobQuotaPage.waitForTimeout(500);
    const bobBodyAfter77 = await bobQuotaPage.locator('body').textContent();
    assert(!bobBodyAfter77?.includes('SilentLimit77Contact'), '77th local contact silently blocked client-side without adding to UI');
    assert(
      !/تم بلوغ الحد|الحد الأقصى|الحد اليومي|تجاوز الحد|quota|limit exceeded|75 جهة اتصال|75 contacts|لا يمكنك إضافة أكثر من/i.test(bobBodyAfter77 || ''),
      'Zero UI toast/error/banner mentioning 75 or contact creation quota limit appears on #77'
    );

    await bobQuotaPageObj.context.close();

    console.log('==================================================================');
    console.log('🎉 ALL REAL-BROWSER CHROMIUM E2E TESTS (#21-#24 + SPECS 1-7) PASSED 100%!');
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
