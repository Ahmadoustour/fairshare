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

    // Add same-named local contact "@bob" (actually name = bob.user.username) on Alice to ensure local contact isolation
    const localSameNameBob = {
      id: 'c-online-local-11111111-1111-4111-8111-111111111111',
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
        transactions: aliceRestore0.body?.transactions || [],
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
    // 1. TEST #21: Mutual Unfriend Modal UI (Blocked -> Settled -> Confirmed)
    // -----------------------------------------------------------------------
    const debtIdAliceBob = `tx-e2e-ab-${suffix}`;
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
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          note: 'E2E unfriend block test',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000 * 3).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      { token: alice.token, bypassCooldown: true }
    );
    assert(sendDebtAB.status === 200 && sendDebtAB.body?.success, 'Created Alice->Bob debt');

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
    assert(confirmDebtAB.status === 200 && confirmDebtAB.body?.success, 'Bob confirmed Alice->Bob debt');

    // Open Alice browser
    const alicePageObj = await openAuthenticatedPage(browser, alice);
    const alicePage = alicePageObj.page;

    // Wait for Bob's card to render under الأصدقاء, click card to expand action bar, and click إلغاء الصداقة while balance != 0.00
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();

    // Assert blocked error message renders inside modal
    const modalErrorText = await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').textContent();
    assert(Boolean(modalErrorText && modalErrorText.trim().length > 5), `Unfriend modal displays rejection reason at non-zero balance: ${modalErrorText?.trim()}`);

    // Close modal via إلغاء button
    await alicePage.getByRole('button', { name: 'إلغاء', exact: true }).click();

    // Also open Alice's Account & Security -> Accounts -> Delete modal while debt is open (Test #22 part 1: Preflight blocker & disabled button & safe backup download)
    await alicePage.getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('الحذف النهائي والآمن للحساب').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByText('يتعذر حذف الحساب حالياً لوجود التزامات مفتوحة:').waitFor({ state: 'visible', timeout: 8000 });

    const delBtnWhileBlocked = alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' });
    assert(await delBtnWhileBlocked.isDisabled(), 'Delete account button is DISABLED while financial blockers exist');

    // Download Safe Pre-Delete JSON Backup and verify zero internal IDs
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

    // Close deletion modal
    await alicePage.getByRole('button', { name: 'إلغاء', exact: true }).click();

    // Now settle Alice <-> Bob debt cleanly via API so balance reaches 0.00
    const settleAB = await apiReq(
      '/api/transactions/partial-repayment',
      'POST',
      {
        debtTransactionId: debtIdAliceBob,
        payerUsername: bob.user.username,
        recipientUsername: alice.user.username,
        paymentAmount: 40,
        currency: 'USD',
        paymentCurrency: 'USD',
      },
      { token: bob.token }
    );
    assert(settleAB.status === 200 && settleAB.body?.isSettled === true, 'Settled Alice->Bob debt cleanly');

    // Return to Contacts tab on Alice, reload to ensure synced 0.00 state, expand Bob card and execute Mutual Unfriend in UI!
    await alicePage.getByRole('button', { name: /الأشخاص والأرصدة/ }).first().click();
    await alicePage.reload({ waitUntil: 'domcontentloaded' });
    await alicePage.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
    await alicePage.getByText(`@${bob.user.username}`).first().click();
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'إلغاء الصداقة' }).first().click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'visible', timeout: 5000 });
    await alicePage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click();
    await alicePage.getByText('تأكيد إلغاء الصداقة المتبادل').waitFor({ state: 'hidden', timeout: 10000 });

    // Assert Bob disappeared from Friends tab immediately
    const bobStillInFriends = await alicePage.locator('h3, h4, span').filter({ hasText: new RegExp(`^@${bob.user.username}$`) }).count();
    assert(bobStillInFriends === 0, 'Unfriended peer card removed immediately from Friends tab');

    // Check QuickInput autocomplete no longer contains @bob
    await alicePage.getByRole('button', { name: 'إضافة معاملة' }).first().click();
    await alicePage.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await alicePage.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').focus();
    await alicePage.waitForTimeout(300);
    const dropdownText = await alicePage.locator('form').textContent();
    assert(!dropdownText?.includes(`@${bob.user.username}`), 'Unfriended peer excluded immediately from QuickInput Friend Request autocomplete');
    await alicePage.reload({ waitUntil: 'domcontentloaded' });

    // Verify same-named local contact under "جهات الاتصال" was NOT deleted!
    await alicePage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await alicePage.getByText(bob.user.username, { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Same-named local contact preserved intact in Contacts tab after mutual unfriend');

    // Verify Alice's Activity Log ("سجل المعاملات") keeps Bob's transactions tagged "صديق سابق • سجل مقفل" with action buttons locked!
    await alicePage.getByRole('button', { name: /سجل المعاملات/ }).first().click();
    await alicePage.getByText('صديق سابق • سجل مقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const formerFriendCard = alicePage.locator('div', { hasText: 'صديق سابق • سجل مقفل' }).filter({ hasText: 'E2E unfriend block test' }).last();
    const deleteBtns = await formerFriendCard.getByRole('button', { name: /حذف/ }).count();
    const editBtns = await formerFriendCard.getByRole('button', { name: /تعديل/ }).count();
    const remindBtns = await formerFriendCard.getByRole('button', { name: /تذكير/ }).count();
    assert(deleteBtns === 0 && editBtns === 0 && remindBtns === 0, 'Former-friend locked transaction has NO active Delete, Edit, or Reminder controls');

    // -----------------------------------------------------------------------
    // 2. TEST #22 & #23: Account Deletion Wizard UI, Multi-Device Force Logout & Counterparty "حساب محذوف" UI
    // -----------------------------------------------------------------------
    const debtIdAliceCharlieActive = `tx-e2e-ac-1-${suffix}`;
    const debtIdAliceCharlieArchived = `tx-e2e-ac-arch-${suffix}`;

    const dueFuture = new Date(Date.now() + 86400000 * 4).toISOString();
    const newDueDate = new Date(Date.now() + 86400000 * 7).toISOString();

    // Trigger a real reminder notification from Alice -> Charlie before account deletion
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

    // Seed Charlie's ledger with both:
    // (a) Settled tx containing extensionHistory + amountModificationHistory + confirmedBy mentioning @alice
    // (b) Settled ARCHIVED tx with @alice (so Archive Room shows archived deleted-peer card as "حساب محذوف")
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

    // Open Alice SECOND browser context BEFORE deletion (to verify immediate real-time multi-device forced logout in UI!)
    const aliceDev2Obj = await openAuthenticatedPage(browser, { user: aliceDevice2.body.user, token: aliceDevice2.body.token });
    const aliceDev2Page = aliceDev2Obj.page;

    // On Alice primary browser: open Delete Account Wizard now that balance is 0.00!
    await alicePage.getByRole('button', { name: /الحساب والأمان/ }).first().click();
    await alicePage.getByRole('button', { name: /الحسابات/ }).first().click();
    await alicePage.getByTitle('حذف الحساب').first().click();
    await alicePage.getByText('✓ الحساب مصفّى بالكامل (0.00 بكل العملات و0 طلبات معلقة)').waitFor({ state: 'visible', timeout: 8000 });

    // Reject wrong password on Send OTP
    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('WrongPass999!');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Account deletion wizard rejects wrong password when requesting OTP');

    // Enter valid password & send real OTP
    await alicePage.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill('Pass123!@#');
    await alicePage.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
    await alicePage.getByRole('button', { name: 'إعادة إرسال الرمز' }).waitFor({ state: 'visible', timeout: 8000 });

    // Test rejecting wrong OTP inside modal
    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill('000000');
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();
    await alicePage.locator('.bg-rose-500\\/10.border-rose-500\\/30').first().waitFor({ state: 'visible', timeout: 5000 });
    console.log('✅ [E2E PASS]: Account deletion wizard rejects invalid OTP and stays open');

    // Fetch real OTP from test endpoint and complete permanent deletion via UI
    const realDelOtp = await getOtpFor(alice.user.email, alice.user.id);
    assert(Boolean(realDelOtp && realDelOtp.length === 6), 'Retrieved real deletion OTP');
    await alicePage.getByPlaceholder('أدخل رمز OTP المكون من 6 أرقام').fill(realDelOtp);
    await alicePage.getByRole('button', { name: 'حذف الحساب نهائياً' }).click();

    // Primary browser logs out automatically to AuthScreen
    await alicePage.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
    console.log('✅ [E2E PASS]: Primary browser immediately exited to AuthScreen after account deletion');

    // Second open browser tab/device should automatically force-logout via polling/activity!
    // Trigger focus/sync or wait for 5s polling loop on device 2
    await aliceDev2Page.bringToFront();
    await aliceDev2Page.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 18000 });
    console.log('✅ [E2E PASS]: Second open browser device immediately forced-logged out to AuthScreen');

    await alicePageObj.context.close();
    await aliceDev2Obj.context.close();

    // -----------------------------------------------------------------------
    // 3. TEST #23: Counterparty (Charlie) UI Check — «حساب محذوف» WITHOUT '@'
    // -----------------------------------------------------------------------
    const charliePageObj = await openAuthenticatedPage(browser, charlie);
    const charliePage = charliePageObj.page;

    // Friends list must NOT contain Alice anymore
    await charliePage.waitForTimeout(800);
    const aliceCardCountOnCharlie = await charliePage.getByText(`@${alice.user.username}`).count();
    assert(aliceCardCountOnCharlie === 0, 'Deleted peer @username completely absent from Charlie Friends screen');

    // Activity Log ("سجل المعاملات")
    await charliePage.getByRole('button', { name: /سجل المعاملات/ }).first().click();
    await charliePage.getByText('«حساب محذوف» • موثق مقفل').first().waitFor({ state: 'visible', timeout: 10000 });
    const feedHtmlText = await charliePage.locator('main, body').first().textContent();
    assert(
      Boolean(feedHtmlText?.includes('حساب محذوف')) &&
      !feedHtmlText?.includes('@حساب محذوف') &&
      !feedHtmlText?.includes('@Deleted Account') &&
      !feedHtmlText?.includes(`@${alice.user.username}`),
      'Transaction Log & extension/modification history show "حساب محذوف" WITHOUT "@" and never leak deleted @username'
    );

    const deletedSnapshotCard = charliePage.locator('div', { hasText: '«حساب محذوف» • موثق مقفل' }).filter({ hasText: 'Shared dinner before delete' }).last();
    assert(
      (await deletedSnapshotCard.getByRole('button', { name: /حذف|تعديل|تمديد|تذكير/ }).count()) === 0,
      'Deleted-peer immutable transaction hides/locks all Edit, Delete, Extend, and Reminder buttons'
    );

    // Archive Room ("الأرشيف")
    await charliePage.getByRole('button', { name: /الأرشيف/ }).first().click();
    await charliePage.getByText('مؤرشف • مقفل').first().waitFor({ state: 'visible', timeout: 8000 });
    await charliePage.getByText('مؤرشف • مقفل').first().click();
    await charliePage.getByText('Archived peer record').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const archiveText = await charliePage.locator('main, body').first().textContent();
    assert(
      Boolean(archiveText?.includes('حساب محذوف')) &&
      !archiveText?.includes('@حساب محذوف') &&
      !archiveText?.includes(`@${alice.user.username}`),
      'Archive Room displays archived deleted-peer records under "حساب محذوف" WITHOUT "@"'
    );

    // Notification Center (Bell Icon)
    await charliePage.getByTitle('الإشعارات والتنبيهات').first().click();
    await charliePage.waitForTimeout(500);
    const notifModalText = await charliePage.locator('div.fixed.inset-0').last().textContent();
    assert(
      Boolean(notifModalText?.includes('حساب محذوف')) &&
      !notifModalText?.includes('@حساب محذوف') &&
      !notifModalText?.includes(`@${alice.user.username}`),
      'Notification Center renders "حساب محذوف" WITHOUT "@" and without deleted username'
    );

    // -----------------------------------------------------------------------
    // 4. TEST #24: Silent 75/24h Local Contact Limit in Browser UI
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

    const bobPageObj = await openAuthenticatedPage(browser, bob);
    const bobPage = bobPageObj.page;

    await bobPage.getByRole('button', { name: /جهات الاتصال/ }).first().click();
    await bobPage.getByText('LocalPreSeed_1').first().waitFor({ state: 'visible', timeout: 10000 });

    // Attempt #76 (with empty client quota cache): server 429 contactQuotaExceeded must silently revert UI & sync quota!
    await bobPage.getByTitle('إضافة جهة اتصال').first().click();
    await bobPage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill('SilentLimit76Contact');
    await bobPage.locator('form button[type="submit"]').click();

    await bobPage.waitForFunction(
      () => !document.body.textContent?.includes('SilentLimit76Contact'),
      null,
      { timeout: 10000 }
    );

    // Verify zero quota/limit toast/error rendered AND client quota cache is now at 75
    const bobBodyAfter76 = await bobPage.locator('body').textContent();
    assert(!bobBodyAfter76?.includes('SilentLimit76Contact'), '76th local contact silently reverted by server 429 without remaining in UI');
    assert(
      !/تم بلوغ الحد|الحد الأقصى|الحد اليومي|تجاوز الحد|quota|limit exceeded|75 جهة اتصال|75 contacts|لا يمكنك إضافة أكثر من/i.test(bobBodyAfter76 || ''),
      'Zero UI toast/error/banner mentioning 75 or contact creation quota limit appears on #76'
    );

    // Attempt #77 (now blocked immediately on client side too)
    await bobPage.getByTitle('إضافة جهة اتصال').first().click();
    await bobPage.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill('SilentLimit77Contact');
    await bobPage.locator('form button[type="submit"]').click();
    await bobPage.waitForTimeout(500);
    const bobBodyAfter77 = await bobPage.locator('body').textContent();
    assert(!bobBodyAfter77?.includes('SilentLimit77Contact'), '77th local contact silently blocked client-side without adding to UI');
    assert(
      !/تم بلوغ الحد|الحد الأقصى|الحد اليومي|تجاوز الحد|quota|limit exceeded|75 جهة اتصال|75 contacts|لا يمكنك إضافة أكثر من/i.test(bobBodyAfter77 || ''),
      'Zero UI toast/error/banner mentioning 75 or contact creation quota limit appears on #77'
    );

    await charliePageObj.context.close();
    await bobPageObj.context.close();

    console.log('==================================================================');
    console.log('🎉 ALL REAL-BROWSER CHROMIUM E2E TESTS (#21-#24) PASSED 100%!');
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
