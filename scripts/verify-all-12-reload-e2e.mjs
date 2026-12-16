/**
 * Complete 12-Scenario Headless Chromium E2E Verification against http://localhost:3000
 * - Parallel Independent Units: Each scenario/unit runs with isolated users & contexts so NO test
 *   waits 15s for the previous test to start.
 * - Multi-Reload 15-Second Stability Window (`verifyMultiReload15s`): Every reload verification
 *   performs 6 real browser reloads spaced every 2.5s (2.5s, 5s, 7.5s, 10s, 12.5s, 15s) while keeping
 *   the page alive through live background pollLedger & syncFriends cycles, re-verifying ALL 6 domains
 *   (Wallet, People/Net, Transactions, Archive, Friends/Requests, Notifications) + UI + stale-backup
 *   anti-revert + retention/disappearance after EVERY single reload (Rounds 1..6)!
 * - ZERO uncaught console.error or pageerror across all parallel contexts.
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';
import zlib from 'node:zlib';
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

const BASE_URL = (process.env.E2E_BASE_URL || process.env.TEST_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const CHROMIUM_EXECUTABLE = fs.existsSync('/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell')
  ? '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell'
  : undefined;

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STABILITY_ROUNDS = Math.max(1, Number(process.env.E2E_STABILITY_ROUNDS || 6));
const STABILITY_INTERVAL_MS = Math.max(0, Number(process.env.E2E_STABILITY_INTERVAL_MS || 2500));
const RELOAD_WINDOW_MS = Number(process.env.E2E_RELOAD_WINDOW_MS || STABILITY_ROUNDS * STABILITY_INTERVAL_MS);
const CONCURRENCY = Math.max(1, Number(process.env.E2E_CONCURRENCY || (process.env.CI ? 3 : 4)));

const collectedErrors = [];

function trackPageErrors(page, label) {
  const state = { allowExpectedNetworkErrors: false };
  page.on('response', async (res) => {
    if (res.status() >= 400 && !state.allowExpectedNetworkErrors) {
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
        state.allowExpectedNetworkErrors &&
        /Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|409 \(Conflict\)|status of 409|NetworkError|fetch/i.test(txt)
      ) {
        return;
      }
      collectedErrors.push(`[console.error:${label}] ${txt}`);
    }
  });
  return state;
}

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [12-E2E FAIL]: ${msg}`));
    throw new Error(`12-E2E Assertion failed: ${msg}`);
  }
}

function pass(msg) {
  console.log(greenText(`✅ [12-E2E PASS]: ${msg}`));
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

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'e2e12_dev_1') {
  const reg = await apiReq('/api/auth/register-init', 'POST', { username, email, password, name });
  assert(reg.status === 200 || reg.status === 201, `API registered ${username} (status=${reg.status})`);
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

async function restoreLedger(auth) {
  return apiReq(
    '/api/sync/restore',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, username: auth.user.username, mode: 'ONLINE' },
    { token: auth.token }
  );
}

async function seedWalletCash(auth, walletCash = 5000, currency = 'USD') {
  const res = await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    {
      userId: auth.user.id,
      accountId: auth.user.id,
      walletCash,
      currency,
      mode: 'ONLINE',
    },
    { token: auth.token }
  );
  assert(res.status === 200 && res.body?.success === true, `Seeded ${walletCash} ${currency} walletCash for ${auth.user.username}`);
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
      if (devId) {
        localStorage.setItem('fs_device_id', devId);
      }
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
      devId: authSession.deviceId || 'r12_dev_1',
    }
  );

  const page = await context.newPage();
  const errorState = trackPageErrors(page, label);
  const initRestorePromise = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await initRestorePromise;
  return { context, page, errorState };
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

async function confirmCancelTransactionModal(page, openTriggerBtn, opts = {}) {
  await openTriggerBtn.click();
  const modal = page.locator('div[role="dialog"]').last();
  await modal.waitFor({ state: 'visible', timeout: 8000 });
  const checkbox = modal.locator('input[type="checkbox"]').first();
  if ((await checkbox.count()) > 0 && !(await checkbox.isChecked())) {
    await checkbox.check();
  }
  const resp = await triggerAndWaitApi(
    page,
    '/api/transactions/respond-online',
    () => modal.getByRole('button', { name: 'إلغاء المعاملة' }).first().click(),
    opts
  );
  await modal.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  return resp;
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

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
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

async function assertBilateralDeleteLocked(senderAuth, receiverAuth, senderTxId, label) {
  const sDel = await apiReq(
    '/api/transactions/delete-direct',
    'POST',
    { userId: senderAuth.user.id, accountId: senderAuth.user.id, username: senderAuth.user.username, transactionId: senderTxId },
    { token: senderAuth.token }
  );
  assert(sDel.status === 403, `${label}: Expected 403 deleting confirmed/settled mutual tx on ${senderAuth.user.username}, got ${sDel.status}`);

  const rRest = await restoreLedger(receiverAuth);
  const rTx = (rRest.body?.transactions || []).find(
    (t) => String(t.originalTxId || '') === String(senderTxId) || String(t.id) === `tx_mirror_${senderTxId}` || String(t.id) === String(senderTxId)
  );
  assert(Boolean(rTx?.id), `${label}: Mirror tx for ${senderTxId} found on ${receiverAuth.user.username}`);
  const rDel = await apiReq(
    '/api/transactions/delete-direct',
    'POST',
    { userId: receiverAuth.user.id, accountId: receiverAuth.user.id, username: receiverAuth.user.username, transactionId: rTx.id },
    { token: receiverAuth.token }
  );
  assert(rDel.status === 403, `${label}: Expected 403 deleting mirror mutual tx on ${receiverAuth.user.username}, got ${rDel.status}`);
}

/**
 * Multi-Reload 15-Second Stability Verifier (6 real reloads spaced every 2.5s = 15s total):
 * - Runs 6 real browser reloads at t = 2.5s, 5.0s, 7.5s, 10.0s, 12.5s, 15.0s.
 * - When `opts.auth` is passed:
 *   1) Optionally injects a stale (2020-01-01) /api/sync/backup payload before Round 1 to prove Anti-Revert.
 *   2) Captures ALL 6 domains on Round 1 and asserts ZERO oscillation across Rounds 1..6:
 *      Wallet + People/Net + Transactions (count/IDs/remaining/settled/status/dueDate/isArchived/pending*)
 *      + Archive + Friends/Requests + Notifications (IDs + unread count).
 *   3) Verifies explicit retention/disappearance (requiredTxIds, absentTxIds, absentContactIds, absentFriendUsernames).
 */
async function verifyMultiReload15s(page, verifyFn, label, opts = {}) {
  const options = typeof opts === 'number' ? { totalMs: opts } : (opts || {});
  const totalMs = options.totalMs ?? RELOAD_WINDOW_MS;
  const rounds = STABILITY_ROUNDS;

  const counterparties = Array.isArray(options.counterparties) ? options.counterparties : [];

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
      { token: targetAuth.token }
    );
    assert([200, 400, 409, 429].includes(staleRes.status), `${targetLabel}: stale backup attempt unexpected status=${staleRes.status}`);
  };

  if (options.auth && options.staleBackupAttempt) {
    await runStaleBackup(options.auth, options.staleBackupAttempt, label);
  }
  for (const cp of counterparties) {
    if (cp.auth && cp.staleBackupAttempt) {
      await runStaleBackup(cp.auth, cp.staleBackupAttempt, `${label} [peer:${cp.auth.user.username}]`);
    }
  }

  const startedAt = Date.now();
  const checkpointsMs = Array.from({ length: rounds }, (_, i) => Math.round((totalMs * (i + 1)) / rounds));
  let baseline = null;
  const cpBaselines = new Map();

  for (let idx = 0; idx < checkpointsMs.length; idx++) {
    const round = idx + 1;
    const targetMs = checkpointsMs[idx];
    const remaining = targetMs - (Date.now() - startedAt);
    if (remaining > 0) {
      await page.waitForTimeout(remaining);
    }
    const restoreWait = options.auth
      ? page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null)
      : Promise.resolve(null);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await restoreWait;

    let roundCtx = null;
    if (options.auth) {
      await waitForAuthenticatedShell(page);
      const [srv, notifs, friendInfo] = await Promise.all([
        restoreLedger(options.auth),
        getServerNotifs(options.auth),
        getServerFriends(options.auth),
      ]);
      const txs = srv.body?.transactions || [];
      const contacts = srv.body?.contacts || [];

      const txIdSet = new Set();
      for (const t of txs) {
        if (t.id) {
          txIdSet.add(String(t.id));
          txIdSet.add(String(t.id).replace(/^tx_mirror_/, ''));
        }
        if (t.originalTxId) txIdSet.add(String(t.originalTxId));
      }
      for (const reqId of options.requiredTxIds || []) {
        assert(txIdSet.has(String(reqId)), `${label} [round ${round}]: required tx ${reqId} missing`);
      }
      for (const absId of options.absentTxIds || []) {
        assert(!txIdSet.has(String(absId)), `${label} [round ${round}]: deleted/cancelled tx ${absId} resurrected`);
      }

      const contactIdSet = new Set(contacts.map((c) => String(c.id)));
      for (const reqCid of options.requiredContactIds || []) {
        assert(contactIdSet.has(String(reqCid)), `${label} [round ${round}]: required contact ${reqCid} missing`);
      }
      for (const absCid of options.absentContactIds || []) {
        assert(!contactIdSet.has(String(absCid)), `${label} [round ${round}]: deleted contact ${absCid} resurrected`);
      }

      const frSet = new Set(friendInfo.friends);
      for (const reqFr of options.requiredFriendUsernames || []) {
        assert(frSet.has(String(reqFr).toLowerCase()), `${label} [round ${round}]: friend @${reqFr} missing`);
      }
      for (const absFr of options.absentFriendUsernames || []) {
        assert(!frSet.has(String(absFr).toLowerCase()), `${label} [round ${round}]: unfriended @${absFr} resurrected`);
      }

      const activeContacts = contacts.filter((c) => c && !c.isArchived);
      const owedToMe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) > 0 ? Number(c.netBalanceUSD) : 0), 0));
      const iOwe = round2(activeContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) < 0 ? Math.abs(Number(c.netBalanceUSD)) : 0), 0));

      const snap = {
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
      };

      if (!baseline) {
        baseline = snap;
      } else {
        assert(Math.abs(snap.walletCash - baseline.walletCash) <= 0.01, `${label} [round ${round}]: walletCash oscillated (${snap.walletCash} vs ${baseline.walletCash})`);
        assert(snap.walletCurrency === baseline.walletCurrency, `${label} [round ${round}]: walletCurrency oscillated (${snap.walletCurrency} vs ${baseline.walletCurrency})`);
        assert(Math.abs(snap.owedToMe - baseline.owedToMe) <= 0.01, `${label} [round ${round}]: owedToMe oscillated (${snap.owedToMe} vs ${baseline.owedToMe})`);
        assert(Math.abs(snap.iOwe - baseline.iOwe) <= 0.01, `${label} [round ${round}]: iOwe oscillated (${snap.iOwe} vs ${baseline.iOwe})`);
        assert(JSON.stringify(snap.perPersonNet) === JSON.stringify(baseline.perPersonNet), `${label} [round ${round}]: perPersonNet oscillated`);
        assert(snap.txCount === baseline.txCount && JSON.stringify(snap.txStates) === JSON.stringify(baseline.txStates), `${label} [round ${round}]: txStates oscillated`);
        assert(JSON.stringify(snap.archivedContactIds) === JSON.stringify(baseline.archivedContactIds), `${label} [round ${round}]: archivedContactIds oscillated`);
        assert(JSON.stringify(snap.archivedTxIds) === JSON.stringify(baseline.archivedTxIds), `${label} [round ${round}]: archivedTxIds oscillated`);
        assert(JSON.stringify(snap.friendsSnapshot) === JSON.stringify(baseline.friendsSnapshot), `${label} [round ${round}]: friends/requests oscillated`);
        assert(JSON.stringify(snap.notifStates) === JSON.stringify(baseline.notifStates), `${label} [round ${round}]: notifications oscillated`);
        assert(snap.unreadNotifCount === baseline.unreadNotifCount, `${label} [round ${round}]: unreadNotifCount oscillated`);
      }

      roundCtx = { srv, notifs, friendInfo, snap };
    }

    for (const cp of counterparties) {
      if (!cp.auth) continue;
      if (cp.page) {
        const cpRestoreWait = cp.page
          .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
          .catch(() => null);
        await cp.page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(cp.page);
        await cpRestoreWait;
      }
      const [cpSrv, cpNotifs, cpFriendInfo] = await Promise.all([
        restoreLedger(cp.auth),
        getServerNotifs(cp.auth),
        getServerFriends(cp.auth),
      ]);
      const cpTxs = cpSrv.body?.transactions || [];
      const cpContacts = cpSrv.body?.contacts || [];
      const cpTxIdSet = new Set();
      for (const t of cpTxs) {
        if (t.id) {
          cpTxIdSet.add(String(t.id));
          cpTxIdSet.add(String(t.id).replace(/^tx_mirror_/, ''));
        }
        if (t.originalTxId) cpTxIdSet.add(String(t.originalTxId));
      }
      for (const reqId of cp.requiredTxIds || []) {
        assert(cpTxIdSet.has(String(reqId)), `${label} [peer:${cp.auth.user.username} round ${round}]: required tx ${reqId} missing`);
      }
      for (const absId of cp.absentTxIds || []) {
        assert(!cpTxIdSet.has(String(absId)), `${label} [peer:${cp.auth.user.username} round ${round}]: deleted/cancelled tx ${absId} resurrected`);
      }
      const cpFrSet = new Set(cpFriendInfo.friends);
      for (const reqFr of cp.requiredFriendUsernames || []) {
        assert(cpFrSet.has(String(reqFr).toLowerCase()), `${label} [peer:${cp.auth.user.username} round ${round}]: friend @${reqFr} missing`);
      }
      for (const absFr of cp.absentFriendUsernames || []) {
        assert(!cpFrSet.has(String(absFr).toLowerCase()), `${label} [peer:${cp.auth.user.username} round ${round}]: unfriended @${absFr} resurrected`);
      }
      const cpActiveContacts = cpContacts.filter((c) => c && !c.isArchived);
      const cpSnap = {
        walletCash: round2(cpSrv.body?.walletCash ?? 0),
        walletCurrency: String(cpSrv.body?.walletCurrency || 'USD'),
        owedToMe: round2(cpActiveContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) > 0 ? Number(c.netBalanceUSD) : 0), 0)),
        iOwe: round2(cpActiveContacts.reduce((acc, c) => acc + (Number(c.netBalanceUSD || 0) < 0 ? Math.abs(Number(c.netBalanceUSD)) : 0), 0)),
        perPersonNet: cpActiveContacts
          .map((c) => `${String(c.id)}:${String(c.username || c.name || '').replace(/^@+/, '').toLowerCase()}:${round2(Number(c.netBalanceUSD || 0))}`)
          .sort(),
        txCount: cpTxs.length,
        txStates: cpTxs
          .map((t) => `${t.id}:${round2(Number(t.remainingAmount ?? Math.abs(t.originalAmount ?? t.signedAmount ?? 0)))}:${Boolean(t.settled)}:${String(t.status || '')}:${String(t.dueDate || '')}:${Boolean(t.isArchived)}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`)
          .sort(),
        archivedContactIds: cpContacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
        archivedTxIds: cpTxs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort(),
        friendsSnapshot: cpFriendInfo,
        notifStates: cpNotifs.map((n) => `${String(n.id)}:${Boolean(n.read || n.isRead)}`).sort(),
        unreadNotifCount: cpNotifs.filter((n) => !n.read && !n.isRead).length,
      };
      const cpPrev = cpBaselines.get(cp.auth.user.username);
      if (!cpPrev) {
        cpBaselines.set(cp.auth.user.username, cpSnap);
      } else {
        assert(JSON.stringify(cpSnap) === JSON.stringify(cpPrev), `${label} [peer:${cp.auth.user.username} round ${round}]: counterparty 6-domain snapshot oscillated`);
      }
    }

    await verifyFn(round, roundCtx);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  assert(Date.now() - startedAt >= totalMs - 250, `${label}: elapsed ${elapsedSec}s < ${totalMs / 1000}s`);
  pass(`${label} [${rounds} reloads across ${elapsedSec}s]`);
}

async function waitForAuthenticatedShell(page) {
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
}

async function seedAcceptedOnlineDebt(sender, receiver, amount, note, opts = {}) {
  const restSender = await restoreLedger(sender);
  const receiverCardOnSender = (restSender.body?.contacts || []).find(
    (c) => !c.isOnlineLocal && String(c.username || '').toLowerCase() === receiver.user.username.toLowerCase()
  );
  assert(Boolean(receiverCardOnSender?.id), `Found friend card for ${receiver.user.username} on ${sender.user.username}`);
  const txId = `tx-${crypto.randomUUID()}`;
  const currency = opts.currency || 'USD';
  await apiReq('/api/transactions/create-online', 'POST', {
    senderUserId: sender.user.id,
    senderUsername: sender.user.username,
    accountId: sender.user.id,
    targetUsername: receiver.user.username,
    transaction: {
      id: txId,
      originalTxId: txId,
      contactId: receiverCardOnSender.id,
      contactName: `@${receiver.user.username}`,
      senderUserId: sender.user.id,
      senderUsername: sender.user.username,
      targetUserId: receiver.user.id,
      targetUsername: receiver.user.username,
      signedAmount: -Math.abs(amount),
      originalAmount: Math.abs(amount),
      remainingAmount: Math.abs(amount),
      originalCurrency: currency,
      category: 'General',
      note,
      date: new Date().toISOString(),
      ...(opts.dueDate ? { dueDate: opts.dueDate } : {}),
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
      settled: false,
    },
  }, { token: sender.token, bypassCooldown: true });

  await apiReq('/api/transactions/respond-online', 'POST', {
    transactionId: txId,
    senderUsername: sender.user.username,
    responderUsername: receiver.user.username,
    actionType: 'ACCEPT',
  }, { token: receiver.token });

  return txId;
}

function createUnitId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 7)}_${String(Date.now()).slice(-4)}`;
}

async function runWithConcurrency(tasks, concurrency) {
  const errors = [];
  let cursor = 0;

  async function worker(workerIdx) {
    while (true) {
      const idx = cursor++;
      if (idx >= tasks.length) return;
      const task = tasks[idx];
      console.log(`🚀 [Worker ${workerIdx + 1}] Starting ${task.name}`);
      try {
        await task.run();
      } catch (err) {
        console.error(redText(`❌ [Worker ${workerIdx + 1}] Failed ${task.name}:`), err?.message || err);
        errors.push({ name: task.name, error: err });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, (_, i) => worker(i)));
  if (errors.length > 0) {
    const summary = errors.map((e) => `- ${e.name}: ${e.error?.message || e.error}`).join('\n');
    throw new Error(`${errors.length} parallel reload unit(s) failed:\n${summary}`);
  }
}

async function main() {
  console.log('==================================================================');
  console.log(`🧪 Parallel Multi-Reload (${STABILITY_ROUNDS}x over ${RELOAD_WINDOW_MS / 1000}s) E2E Verification`);
  console.log(`   Concurrency: ${CONCURRENCY} parallel workers | Target: ${BASE_URL}`);
  console.log('==================================================================');

  await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true });

  const browser = await chromium.launch({
    executablePath: CHROMIUM_EXECUTABLE,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  const TEST_PASSWORD = 'Pass123!@#';

  const units = [
    // =========================================================================
    // UNIT 1A: Add online friend debt -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 1a: Online friend debt create',
      run: async () => {
        const uid = createUnitId('s1a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 1a', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 1a', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByText(`@${bob.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
          await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
          await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
          await form.getByPlaceholder('0.00').fill('25');
          await form.getByRole('button', { name: '+أسبوع' }).click();
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S1_Friend_Debt');
          await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
            form.locator('button[type="submit"]').click()
          );
          await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          const pre1a = await restoreLedger(alice);
          const tx1a = (pre1a.body?.transactions || []).find((t) => t.note === 'S1_Friend_Debt');
          assert(Boolean(tx1a?.id), 'S1a: Created tx1a found');

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /سجل المعاملات/);
            await page.getByText('S1_Friend_Debt').first().waitFor({ state: 'visible', timeout: 15000 });
            const rest = await restoreLedger(alice);
            assert((rest.body?.transactions || []).some((t) => t.id === tx1a.id && t.note === 'S1_Friend_Debt'), `S1a round ${round}: Friend debt missing`);
          }, 'Scenario 1a: Friend debt persisted across 6 reloads / 15s', {
            auth: alice,
            requiredTxIds: [tx1a.id],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, requiredTxIds: [tx1a.id], staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 1B: Add local contact direct debt -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 1b: Local contact direct debt create',
      run: async () => {
        const uid = createUnitId('s1b');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 1b', `${uid}_d1`);
        await seedWalletCash(alice);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          const localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('LocalS1');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('30');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S1_Local_Debt');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );
          await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /سجل المعاملات/);
            await page.getByText('S1_Local_Debt').first().waitFor({ state: 'visible', timeout: 15000 });
            const rest = await restoreLedger(alice);
            assert(
              (rest.body?.transactions || []).some((t) => t.note === 'S1_Local_Debt') &&
              (rest.body?.contacts || []).some((c) => c.name === 'LocalS1' && c.isOnlineLocal),
              `S1b round ${round}: Local direct debt missing`
            );
          }, 'Scenario 1b: Local contact direct debt persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 2A: Cancel pending friend tx -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 2a: Cancel pending friend tx',
      run: async () => {
        const uid = createUnitId('s2a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 2a', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 2a', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
          await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
          await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
          await form.getByPlaceholder('0.00').fill('25');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S2a_Cancel_Pending');
          await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
            form.locator('button[type="submit"]').click()
          );
          await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await clickDesktopTab(page, /سجل المعاملات/);
          const banner = page.locator('main div.rounded-2xl', { hasText: 'S2a_Cancel_Pending' }).first();
          await banner.waitFor({ state: 'visible', timeout: 10000 });
          await confirmCancelTransactionModal(page, banner.getByRole('button', { name: /إلغاء الطلب/ }).first());

          // Rule 3 check: Cancelled/Rejected mutual tx permits immediate 200 deletion & stays absent on both parties
          const pre2aAlice = await restoreLedger(alice);
          const cancelledTxA = (pre2aAlice.body?.transactions || []).find((t) => t.note === 'S2a_Cancel_Pending');
          const absent2aIds = [];
          if (cancelledTxA?.id) {
            absent2aIds.push(cancelledTxA.id);
            const delA = await apiReq(
              '/api/transactions/delete-direct',
              'POST',
              { userId: alice.user.id, accountId: alice.user.id, username: alice.user.username, transactionId: cancelledTxA.id },
              { token: alice.token }
            );
            assert(delA.status === 200, `S2a: Expected 200 deleting cancelled mutual tx on Alice, got ${delA.status}`);
          }
          const pre2aBob = await restoreLedger(bob);
          const cancelledTxB = (pre2aBob.body?.transactions || []).find(
            (t) => t.note === 'S2a_Cancel_Pending' || (cancelledTxA?.id && String(t.originalTxId || '') === cancelledTxA.id)
          );
          if (cancelledTxB?.id) {
            const delB = await apiReq(
              '/api/transactions/delete-direct',
              'POST',
              { userId: bob.user.id, accountId: bob.user.id, username: bob.user.username, transactionId: cancelledTxB.id },
              { token: bob.token }
            );
            assert(delB.status === 200, `S2a: Expected 200 deleting cancelled mirror tx on Bob, got ${delB.status}`);
          }

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /سجل المعاملات/);
            await page.waitForTimeout(300);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S2a_Cancel_Pending');
            assert(!tx, `S2a round ${round}: Cancelled & deleted pending tx resurrected`);
            assert(Math.abs((rest.body?.walletCash ?? 0) - 5000) < 0.01, `S2a round ${round}: Wallet cash double-refunded (${rest.body?.walletCash})`);
          }, 'Scenario 2a: Cancelled pending tx deleted (200), stayed absent & no double refund across 6 reloads / 15s', {
            auth: alice,
            absentTxIds: absent2aIds,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, absentTxIds: absent2aIds, staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 2B: Cancel pending settlement request -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 2b: Cancel pending settlement',
      run: async () => {
        const uid = createUnitId('s2b');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 2b', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 2b', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedWalletCash(bob);
        await seedAcceptedOnlineDebt(alice, bob, 100, 'S2b_Settle_Debt');

        const bobObj = await openAuthenticatedPage(browser, bob, uid);
        const bobPage = bobObj.page;
        try {
          await bobPage.getByText(`@${alice.user.username}`).first().waitFor({ state: 'visible', timeout: 15000 });
          await bobPage.getByText(`@${alice.user.username}`).first().click();
          await bobPage.getByRole('button', { name: /طلب تصفية الحساب/ }).first().click();
          await triggerAndWaitApi(bobPage, '/api/transactions/create-online', () =>
            bobPage.getByRole('button', { name: 'طلب تأكيد السداد' }).click()
          );
          await clickDesktopTab(bobPage, /سجل المعاملات/);
          await bobPage.locator('main div.rounded-2xl').getByRole('button', { name: /إلغاء الطلب/ }).first().waitFor({ state: 'visible', timeout: 8000 });
          await confirmCancelTransactionModal(
            bobPage,
            bobPage.locator('main div.rounded-2xl').getByRole('button', { name: /إلغاء الطلب/ }).first()
          );

          await verifyMultiReload15s(bobPage, async (round) => {
            await waitForAuthenticatedShell(bobPage);
            await clickDesktopTab(bobPage, /سجل المعاملات/);
            await bobPage.waitForTimeout(300);
            assert(
              (await bobPage.locator('main div.rounded-2xl').getByRole('button', { name: /إلغاء الطلب/ }).count()) === 0,
              `S2b round ${round}: Cancelled settlement reappeared`
            );
          }, 'Scenario 2b: Cancelled settlement stayed cleared across 6 reloads / 15s', {
            auth: bob,
            staleBackupAttempt: true,
            counterparties: [{ auth: alice, staleBackupAttempt: true }],
          });
        } finally {
          await bobObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 2C: Propose modification & withdraw -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 2c: Cancel modification proposal',
      run: async () => {
        const uid = createUnitId('s2c');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 2c', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 2c', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedAcceptedOnlineDebt(alice, bob, 100, 'S2c_Mod_Debt');

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await clickDesktopTab(page, /سجل المعاملات/);
          const card = page.locator('div.rounded-2xl', { hasText: 'S2c_Mod_Debt' }).first();
          await card.waitFor({ state: 'visible', timeout: 10000 });
          await card.click();
          await card.getByRole('button', { name: /طلب تعديل المعاملة/ }).click();
          const negModal = page.locator('div.fixed.inset-0').last();
          await negModal.locator('input[type="number"]').fill('80');
          await triggerAndWaitApi(page, '/api/transactions/modify-debt', () =>
            negModal.locator('button[type="submit"]').click()
          );
          await page.locator('main div.rounded-2xl').getByRole('button', { name: /سحب وإلغاء طلب التعديل/ }).first().waitFor({ state: 'visible', timeout: 8000 });
          await triggerAndWaitApi(page, '/api/transactions/modify-debt', () =>
            page.locator('main div.rounded-2xl').getByRole('button', { name: /سحب وإلغاء طلب التعديل/ }).first().click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await page.waitForTimeout(300);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S2c_Mod_Debt');
            assert(!tx?.pendingAmountModification && Math.abs((tx?.originalAmount ?? 0) - 100) < 0.01, `S2c round ${round}: Modification not cleanly cleared`);
          }, 'Scenario 2c: Cancelled modification stayed cleared & 100 intact across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 2D: Extension request + 409 conflict race + reject -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 2d: Extension request + 409 Conflict race',
      run: async () => {
        const uid = createUnitId('s2d');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 2d', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 2d', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedWalletCash(bob);
        const due = new Date(Date.now() + 86400000 * 7).toISOString();
        await seedAcceptedOnlineDebt(alice, bob, 100, 'S2d_Ext_Debt', { dueDate: due });

        const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
        const bobPage = bobObj.page;
        const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-alice`);
        const alicePage = aliceObj.page;

        try {
          await clickDesktopTab(bobPage, /سجل المعاملات/);
          const cardB = bobPage.locator('div.rounded-2xl', { hasText: 'S2d_Ext_Debt' }).first();
          await cardB.waitFor({ state: 'visible', timeout: 10000 });
          await cardB.click();
          await cardB.getByRole('button', { name: /طلب تمديد المهلة/ }).click();
          const extModal = bobPage.locator('div.fixed.inset-0').last();
          await extModal.getByRole('button', { name: '+أسبوع', exact: true }).click();
          await triggerAndWaitApi(bobPage, '/api/transactions/extend-debt', () =>
            extModal.getByRole('button', { name: /طلب تمديد المهلة/ }).click()
          );

          await verifyMultiReload15s(bobPage, async (round) => {
            await waitForAuthenticatedShell(bobPage);
            const rest = await restoreLedger(bob);
            const tx = (rest.body?.transactions || []).find((t) => String(t.note || '').includes('S2d_Ext_Debt'));
            assert(tx?.pendingExtension?.status === 'PENDING', `S2d-1 round ${round}: Extension missing`);
          }, 'Scenario 2d-1: Extension request persisted across 6 reloads / 15s', {
            auth: bob,
            staleBackupAttempt: true,
            counterparties: [{ auth: alice, staleBackupAttempt: true }],
          });

          await bobObj.context.close();

          // 409 Conflict race
          await alicePage.bringToFront();
          await openDesktopQuickInput(alicePage);
          const form = alicePage.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
          await form.getByPlaceholder('اختر من الأصدقاء المقبولين (@username)...').click();
          await form.getByRole('button', { name: new RegExp(`@${bob.user.username}`) }).first().click();
          await form.getByPlaceholder('0.00').fill('15');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S2_409_Race');
          await triggerAndWaitApi(alicePage, '/api/transactions/create-online', () =>
            form.locator('button[type="submit"]').click()
          );

          const restRace = await restoreLedger(alice);
          const raceTx = (restRace.body?.transactions || []).find((t) => t.note === 'S2_409_Race');
          assert(Boolean(raceTx?.id), 'S2d-2: Created race tx S2_409_Race');

          await apiReq('/api/transactions/respond-online', 'POST', {
            transactionId: raceTx.id,
            senderUsername: alice.user.username,
            responderUsername: bob.user.username,
            actionType: 'ACCEPT',
          }, { token: bob.token });

          aliceObj.errorState.allowExpectedNetworkErrors = true;
          await clickDesktopTab(alicePage, /سجل المعاملات/);
          const pendingRaceCard = alicePage.locator(`#tx-${raceTx.id}`);
          await pendingRaceCard.waitFor({ state: 'visible', timeout: 10000 });
          const raceCancelRes = await confirmCancelTransactionModal(
            alicePage,
            pendingRaceCard.getByRole('button', { name: /إلغاء الطلب/ }),
            { anyStatus: true }
          );
          assert(raceCancelRes.status() === 409, `S2d-2: Expected 409 Conflict when withdrawing already accepted tx, got ${raceCancelRes.status()}`);

          await verifyMultiReload15s(alicePage, async (round) => {
            await waitForAuthenticatedShell(alicePage);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S2_409_Race');
            assert(tx?.status === 'CONFIRMED', `S2d-2 round ${round}: Race tx lost CONFIRMED status`);
          }, 'Scenario 2d-2: 409 Conflict resolved & CONFIRMED tx intact across 6 reloads / 15s', {
            auth: alice,
            requiredTxIds: [raceTx.id],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, requiredTxIds: [raceTx.id], staleBackupAttempt: true }],
          });
          await alicePage.waitForTimeout(200);
          aliceObj.errorState.allowExpectedNetworkErrors = false;

          await clickDesktopTab(alicePage, /سجل المعاملات/);
          const extBannerA = alicePage.locator('main div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
          const rejectExtBtn = extBannerA.getByRole('button', { name: 'رفض', exact: true }).first();
          await rejectExtBtn.waitFor({ state: 'visible', timeout: 10000 });
          await triggerAndWaitApi(alicePage, '/api/transactions/extend-debt', () => rejectExtBtn.click());
          await verifyMultiReload15s(alicePage, async (round) => {
            await waitForAuthenticatedShell(alicePage);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S2d_Ext_Debt');
            assert(!tx?.pendingExtension, `S2d-3 round ${round}: Rejected extension reappeared`);
          }, 'Scenario 2d-3: Rejected extension stayed cleared across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });
        } finally {
          await bobObj.context.close().catch(() => {});
          await aliceObj.context.close().catch(() => {});
        }
      },
    },

    // =========================================================================
    // UNIT 3AB: Partial repayment (100->60) & Full repayment (60->0) -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 3a+3b: Partial & full repayment',
      run: async () => {
        const uid = createUnitId('s3ab');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 3ab', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 3ab', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedWalletCash(bob);
        await seedAcceptedOnlineDebt(alice, bob, 100, 'S3_Target_100');

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await clickDesktopTab(page, /سجل المعاملات/);
          const card1 = page.locator('div.rounded-2xl', { hasText: 'S3_Target_100' }).first();
          await card1.waitFor({ state: 'visible', timeout: 10000 });
          if ((await card1.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).count()) === 0) {
            await card1.locator('> div').first().click();
          }
          await card1.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).click();
          let modal = page.locator('div.fixed.inset-0').last();
          await modal.locator('input[type="number"], input[inputmode="decimal"]').first().fill('40');
          const settle1Resp = await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
            modal.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).click()
          );
          const settle1Body = await settle1Resp.json().catch(() => null);
          const pre3aPendingRest = settle1Body?.transaction?.id ? null : await restoreLedger(alice);
          const settle1Id =
            settle1Body?.transaction?.id ||
            (pre3aPendingRest?.body?.transactions || []).find((t) => String(t.id || '').startsWith('tx-settle-') && t.status === 'PENDING_APPROVAL')?.id;
          assert(Boolean(settle1Id), 'S3a: Created pending partial settlement tx');
          const accept1 = await apiReq('/api/transactions/respond-online', 'POST', {
            transactionId: settle1Id,
            senderUsername: alice.user.username,
            responderUsername: bob.user.username,
            actionType: 'ACCEPT',
          }, { token: bob.token });
          assert(accept1.status === 200 && accept1.body?.success, `S3a: Bob accepted partial settlement (${accept1.status})`);

          await page.reload({ waitUntil: 'domcontentloaded' });
          await waitForAuthenticatedShell(page);

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S3_Target_100');
            assert(Math.abs((tx?.remainingAmount ?? 100) - 60) < 0.01 && !tx?.settled, `S3a round ${round}: Partial repayment 60 reverted`);
          }, 'Scenario 3a: Partial repayment (100->60) persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });

          await clickDesktopTab(page, /سجل المعاملات/);
          const card2 = page.locator('div.rounded-2xl', { hasText: 'S3_Target_100' }).first();
          await card2.waitFor({ state: 'visible', timeout: 10000 });
          if ((await card2.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).count()) === 0) {
            await card2.locator('> div').first().click();
          }
          await card2.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).click();
          modal = page.locator('div.fixed.inset-0').last();
          const settle2Resp = await triggerAndWaitApi(page, '/api/transactions/create-online', () =>
            modal.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).click()
          );
          const settle2Body = await settle2Resp.json().catch(() => null);
          const pre3bPendingRest = settle2Body?.transaction?.id ? null : await restoreLedger(alice);
          const settle2Id =
            settle2Body?.transaction?.id ||
            (pre3bPendingRest?.body?.transactions || []).find((t) => String(t.id || '').startsWith('tx-settle-') && t.status === 'PENDING_APPROVAL')?.id;
          assert(Boolean(settle2Id), 'S3b: Created pending full settlement tx');
          const accept2 = await apiReq('/api/transactions/respond-online', 'POST', {
            transactionId: settle2Id,
            senderUsername: alice.user.username,
            responderUsername: bob.user.username,
            actionType: 'ACCEPT',
          }, { token: bob.token });
          assert(accept2.status === 200 && accept2.body?.success, `S3b: Bob accepted full settlement (${accept2.status})`);

          await page.reload({ waitUntil: 'domcontentloaded' });
          await waitForAuthenticatedShell(page);
          await clickDesktopTab(page, /سجل المعاملات/);

          // Rule 3 check: Settled bilateral tx locked (403 on BOTH parties + disabled Delete button in UI)
          const pre3b = await restoreLedger(alice);
          const settledTx3 = (pre3b.body?.transactions || []).find((t) => t.note === 'S3_Target_100' && t.settled);
          assert(Boolean(settledTx3?.id), 'S3b: Settled S3_Target_100 found');
          await assertBilateralDeleteLocked(alice, bob, settledTx3.id, 'S3b settled');
          const delLockCard3b = page.locator('div.rounded-2xl', { hasText: 'S3_Target_100' }).first();
          const delLockBtn3b = delLockCard3b.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
          if ((await delLockBtn3b.count()) === 0 || !(await delLockBtn3b.isVisible().catch(() => false))) {
            await delLockCard3b.locator('> div').first().click();
          }
          await delLockBtn3b.waitFor({ state: 'visible', timeout: 10000 });
          assert(await delLockBtn3b.isDisabled(), 'S3b: UI Delete button disabled on settled mutual tx');

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S3_Target_100');
            assert(tx?.settled === true && (tx?.remainingAmount ?? 0) === 0, `S3b round ${round}: Full repayment reverted`);
          }, 'Scenario 3b: Full repayment (60->0) & 403 delete lock persisted across 6 reloads / 15s', {
            auth: alice,
            requiredTxIds: [settledTx3.id],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, requiredTxIds: [settledTx3.id], staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 3C+4: Bilateral netting (70 vs 30 -> 40) & Debt reminder -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 3c+4: Bilateral netting & debt reminder',
      run: async () => {
        const uid = createUnitId('s3c4');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 3c4', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 3c4', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedWalletCash(bob);
        await seedAcceptedOnlineDebt(alice, bob, 70, 'S3_Net_A_70');
        await seedAcceptedOnlineDebt(bob, alice, 30, 'S3_Net_B_30');

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          const bobCard = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
          await bobCard.waitFor({ state: 'visible', timeout: 10000 });
          await bobCard.click();
          await bobCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
          await triggerAndWaitApi(page, '/api/debts/netting', () =>
            page.locator('div.fixed.inset-0').last().getByRole('button', { name: /إجراء المقاصة/ }).click()
          );

          const pre3c = await restoreLedger(alice);
          const tx3c70 = (pre3c.body?.transactions || []).find((t) => t.note === 'S3_Net_A_70');
          const tx3c30 = (pre3c.body?.transactions || []).find((t) => String(t.note || '').includes('S3_Net_B_30'));
          assert(Boolean(tx3c70?.id) && Boolean(tx3c30?.id), 'S3c: Netted txs found');
          await assertBilateralDeleteLocked(alice, bob, tx3c70.id, 'S3c confirmed remaining 40');
          await assertBilateralDeleteLocked(bob, alice, String(tx3c30.originalTxId || tx3c30.id).replace(/^tx_mirror_/, ''), 'S3c settled netted 30');

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx70 = (rest.body?.transactions || []).find((t) => t.note === 'S3_Net_A_70');
            const tx30 = (rest.body?.transactions || []).find((t) => String(t.note || '').includes('S3_Net_B_30'));
            assert(tx30?.settled === true && Math.abs((tx70?.remainingAmount ?? 70) - 40) < 0.01, `S3c round ${round}: Netting reverted`);
          }, 'Scenario 3c: Bilateral netting (70 vs 30 -> 40) persisted across 6 reloads / 15s', {
            auth: alice,
            requiredTxIds: [tx3c70.id, tx3c30.id],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, requiredTxIds: [tx3c70.id], staleBackupAttempt: true }],
          });

          // Scenario 4: Send reminder on remaining 40 debt (requires >= 24h since creation)
          const s4BackdateRes = await apiReq('/api/test/backdate-pending-request', 'POST', {
            transactionId: tx3c70.originalTxId || tx3c70.id,
            hoursAgo: 25,
            targetKind: 'CONFIRMED',
          });
          assert(s4BackdateRes.status === 200 && s4BackdateRes.body?.success === true, `S4: Backdated tx3c70 by 25h (matched=${s4BackdateRes.body?.matchedCount})`);
          await triggerAndWaitApi(page, '/api/sync/restore', () => page.reload({ waitUntil: 'domcontentloaded' }));
          await waitForAuthenticatedShell(page);
          await page.waitForTimeout(150);
          await clickDesktopTab(page, /سجل المعاملات/);
          const remCard = page.locator('div.rounded-2xl', { hasText: 'S3_Net_A_70' }).first();
          await remCard.waitFor({ state: 'visible', timeout: 10000 });
          await remCard.click();
          assert(await remCard.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), 'S3c/S4: UI Delete button disabled on confirmed mutual tx');
          await triggerAndWaitApi(page, '/api/transactions/send-debt-reminder', () =>
            remCard.getByRole('button', { name: 'تذكير', exact: true }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S3_Net_A_70');
            assert((tx?.reminderCount || 0) >= 1 && Boolean(tx?.lastReminderSentAt), `S4 round ${round}: Debt reminder lost`);
          }, 'Scenario 4: Debt reminder persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 5: Delete tx -> 6 reloads across 15s + live cross-device deletedTransactionIds sync
    // =========================================================================
    {
      name: 'Scenario 5: Delete tx & live cross-device sync',
      run: async () => {
        const uid = createUnitId('s5');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 5', `${uid}_d1`);
        const dev2 = await apiReq('/api/auth/login', 'POST', { identifier: alice.user.username, password: TEST_PASSWORD, deviceId: `${uid}_d2` }, { bypassCooldown: true, headers: { 'x-device-id': `${uid}_d2` } });
        await seedWalletCash(alice);

        const dev1Obj = await openAuthenticatedPage(browser, alice, `${uid}-dev1`);
        const dev2Obj = await openAuthenticatedPage(browser, { user: alice.user, token: dev2.body.token, deviceId: `${uid}_d2` }, `${uid}-dev2`);
        const page1 = dev1Obj.page;
        const page2 = dev2Obj.page;
        try {
          await clickDesktopTab(page2, /سجل المعاملات/);
          await openDesktopQuickInput(page1);
          const form = page1.locator('form').last();
          await selectQuickInputType(form, 'مصاريف');
          await form.getByRole('button', { name: /مصروف شخصي مباشر/ }).click();
          await form.getByPlaceholder('0.00').fill('18');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S5_CrossDevice_Del');
          await triggerAndWaitApi(page1, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );

          await page2.getByText('S5_CrossDevice_Del').first().waitFor({ state: 'visible', timeout: 25000 });
          const pre5 = await restoreLedger(alice);
          const delTx5 = (pre5.body?.transactions || []).find((t) => t.note === 'S5_CrossDevice_Del');
          assert(Boolean(delTx5?.id), 'S5: Created S5_CrossDevice_Del found');

          await clickDesktopTab(page1, /سجل المعاملات/);
          const delCard = page1.locator('div.rounded-2xl', { hasText: 'S5_CrossDevice_Del' }).first();
          await delCard.click();
          await delCard.getByRole('button', { name: /حذف المعاملة/ }).click();
          await triggerAndWaitApi(page1, '/api/transactions/delete-direct', () =>
            page1.getByRole('button', { name: /نعم، احذفها نهائي/ }).click()
          );

          // Live drop on Device 2 without reload + 6 reloads across 15s on Device 1 simultaneously
          await Promise.all([
            verifyMultiReload15s(page1, async (round) => {
              await waitForAuthenticatedShell(page1);
              await clickDesktopTab(page1, /سجل المعاملات/);
              await page1.waitForTimeout(300);
              assert((await page1.getByText('S5_CrossDevice_Del').count()) === 0, `S5a round ${round}: Deleted tx resurrected on Device 1`);
            }, 'Scenario 5a: Deleted tx never resurrected across 6 reloads / 15s', {
              auth: alice,
              absentTxIds: [delTx5.id],
              staleBackupAttempt: true,
            }),
            (async () => {
              await page2.waitForFunction(() => !document.body.textContent?.includes('S5_CrossDevice_Del'), null, { timeout: 25000 });
              assert((await page2.getByText('S5_CrossDevice_Del').count()) === 0, 'S5b: Device 2 still showed deleted tx');
              pass('Scenario 5b: Live cross-device deletion propagated via deletedTransactionIds WITHOUT reload');
            })(),
          ]);
        } finally {
          await dev1Obj.context.close();
          await dev2Obj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 6A: Creditor partial reduction/waiver -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 6a: Debt partial reduction/waiver',
      run: async () => {
        const uid = createUnitId('s6a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 6a', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 6a', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        await seedAcceptedOnlineDebt(alice, bob, 40, 'S6a_Waiver_Target');

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await clickDesktopTab(page, /سجل المعاملات/);
          const redCard = page.locator('div.rounded-2xl', { hasText: 'S6a_Waiver_Target' }).first();
          await redCard.waitFor({ state: 'visible', timeout: 10000 });
          await redCard.click();
          await redCard.getByRole('button', { name: 'تنازل', exact: true }).click();
          const redModal = page.locator('div.fixed.inset-0').last();
          await redModal.locator('input[type="text"], input[type="number"]').first().fill('15');
          await triggerAndWaitApi(page, '/api/transactions/partial-repayment', () =>
            redModal.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => String(t.note || '').includes('S6a_Waiver_Target') && !t.parentDebtId);
            assert(tx && Math.abs((tx.remainingAmount ?? 40) - 25) < 0.01, `S6a round ${round}: Reduction 40->25 reverted`);
          }, 'Scenario 6a: Creditor partial reduction (40->25) persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 6BC: Edit local direct debt ("لك" & "عليك") -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 6b+6c: Edit direct debts (owed & owing)',
      run: async () => {
        const uid = createUnitId('s6bc');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 6bc', `${uid}_d1`);
        await seedWalletCash(alice);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          // Create & edit "لك"
          await openDesktopQuickInput(page);
          let form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          let localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('LocalEditPeer');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('30');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S6_Local_Lend');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );

          await clickDesktopTab(page, /سجل المعاملات/);
          const card1 = page.locator('div.rounded-2xl', { hasText: 'S6_Local_Lend' }).first();
          await card1.waitFor({ state: 'visible', timeout: 10000 });
          await card1.click();
          await card1.getByRole('button', { name: 'تعديل المعاملة' }).click();
          let editModal = page.locator('div.fixed.inset-0').last();
          await editModal.locator('input[inputmode="decimal"]').fill('45');
          await editModal.locator('input[type="text"]').last().fill('S6_Edited_Local');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            editModal.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S6_Edited_Local');
            assert(tx && Math.abs(tx.originalAmount - 45) < 0.01, `S6b round ${round}: Edited lend debt reverted`);
          }, 'Scenario 6b: Direct lend debt edit persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });

          // Create & edit "عليك"
          await openDesktopQuickInput(page);
          form = page.locator('form').last();
          await selectQuickInputType(form, 'دين عليك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('LocalEditPeer');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('20');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S6_Direct_Owe');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );

          await clickDesktopTab(page, /سجل المعاملات/);
          const card2 = page.locator('div.rounded-2xl', { hasText: 'S6_Direct_Owe' }).first();
          await card2.waitFor({ state: 'visible', timeout: 10000 });
          await card2.click();
          await card2.getByRole('button', { name: 'تعديل المعاملة' }).click();
          editModal = page.locator('div.fixed.inset-0').last();
          await editModal.locator('input[inputmode="decimal"]').fill('35');
          await editModal.locator('input[type="text"]').last().fill('S6_Edited_Owe');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            editModal.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            const tx = (rest.body?.transactions || []).find((t) => t.note === 'S6_Edited_Owe');
            assert(tx && Math.abs(tx.originalAmount - 35) < 0.01, `S6c round ${round}: Edited owe debt reverted`);
          }, 'Scenario 6c: Direct owe debt edit persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 7A: Wallet cash inflow -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 7a: Wallet cash inflow',
      run: async () => {
        const uid = createUnitId('s7a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 7a', `${uid}_d1`);
        await seedWalletCash(alice, 5000);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'عوائد');
          await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
          await form.getByPlaceholder('0.00').fill('250');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S7_Wallet_Inflow');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const cash = (await restoreLedger(alice)).body?.walletCash ?? 0;
            assert(Math.abs(cash - 5250) < 0.01, `S7a round ${round}: Expected 5250 walletCash, got ${cash}`);
          }, 'Scenario 7a: Wallet cash inflow persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 7B: Currency switch USD -> EUR -> USD -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 7b: Currency preference switch',
      run: async () => {
        const uid = createUnitId('s7b');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 7b', `${uid}_d1`);
        await seedWalletCash(alice);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await triggerAndWaitApi(page, '/api/sync/wallet-cash', () =>
            page.locator('select[aria-label="اختيار العملة"]').selectOption('EUR')
          );
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            assert((await page.locator('select[aria-label="اختيار العملة"]').inputValue()) === 'EUR', `S7b-1 round ${round}: EUR reverted`);
          }, 'Scenario 7b-1: Currency EUR persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });

          await triggerAndWaitApi(page, '/api/sync/wallet-cash', () =>
            page.locator('select[aria-label="اختيار العملة"]').selectOption('USD')
          );
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            assert((await page.locator('select[aria-label="اختيار العملة"]').inputValue()) === 'USD', `S7b-2 round ${round}: USD reverted`);
          }, 'Scenario 7b-2: Currency restored to USD across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 7C: Zero out open debts -> Rule 3 403/UI lock -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 7c: Zeroing all open debts',
      run: async () => {
        const uid = createUnitId('s7c');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 7c', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 7c', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);
        const openDebtId = await seedAcceptedOnlineDebt(alice, bob, 25, 'S7c_Open_Debt');

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await clickDesktopTab(page, /سجل المعاملات/);
          const waiveCard = page.locator('div.rounded-2xl', { hasText: 'S7c_Open_Debt' }).first();
          await waiveCard.waitFor({ state: 'visible', timeout: 10000 });
          if ((await waiveCard.getByRole('button', { name: 'تنازل', exact: true }).count()) === 0) {
            await waiveCard.locator('> div').first().click();
          }
          await waiveCard.getByRole('button', { name: 'تنازل', exact: true }).click();
          const fullWaiveModal7c = page.locator('div.fixed.inset-0').last();
          await fullWaiveModal7c.locator('input[inputmode="decimal"], input[type="text"], input[type="number"]').first().fill('25');
          await triggerAndWaitApi(page, '/api/transactions/partial-repayment', () =>
            page.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click()
          );

          await assertBilateralDeleteLocked(alice, bob, openDebtId, 'S7c waived/settled');
          const lockedCard7c = page.locator('div.rounded-2xl', { hasText: 'S7c_Open_Debt' }).first();
          const delLockBtn7c = lockedCard7c.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
          if ((await delLockBtn7c.count()) === 0 || !(await delLockBtn7c.isVisible().catch(() => false))) {
            await lockedCard7c.locator('> div').first().click();
          }
          await delLockBtn7c.waitFor({ state: 'visible', timeout: 10000 });
          assert(await delLockBtn7c.isDisabled(), 'S7c: UI Delete button disabled on waived settled mutual tx');

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByText('مسوّى 0.00 ✓').first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const openContacts = (rest.body?.contacts || []).filter((c) => Math.abs(c.netBalanceUSD || 0) >= 0.01);
            assert(openContacts.length === 0, `S7c round ${round}: Zeroed debt reopened`);
          }, 'Scenario 7c: Zeroed debts state & 403 delete lock persisted across 6 reloads / 15s', {
            auth: alice,
            requiredTxIds: [openDebtId],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, requiredTxIds: [openDebtId], staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 8AB: >60KB avatar local contact Archive & Restore -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 8a+8b: >60KB avatar local contact Archive & Restore',
      run: async () => {
        const uid = createUnitId('s8ab');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 8ab', `${uid}_d1`);
        const bigAvatar = buildLargeDataUrl(70000);
        const heavyCid = `c-online-local-${crypto.randomUUID()}`;
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: [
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
          transactions: [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const heavyCard = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: 'HeavyAvatarPeer' }) }).first();
          await heavyCard.waitFor({ state: 'visible', timeout: 10000 });
          await heavyCard.click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            heavyCard.getByRole('button', { name: 'أرشفة' }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأرشيف/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.getByText('HeavyAvatarPeer').first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const heavy = (rest.body?.contacts || []).find((c) => c.id === heavyCid);
            assert(heavy?.isArchived === true && (heavy?.avatarImage?.length || 0) > 65000, `S8a round ${round}: Heavy archive/avatar corrupted`);
          }, 'Scenario 8a: >60KB avatar contact archived intact across 6 reloads / 15s', {
            auth: alice,
            requiredContactIds: [heavyCid],
            staleBackupAttempt: true,
          });

          const archCard = page.locator('div.rounded-3xl', { hasText: 'HeavyAvatarPeer' }).first();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            archCard.getByRole('button', { name: 'استعادة' }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.getByText('HeavyAvatarPeer').first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const heavy = (rest.body?.contacts || []).find((c) => c.id === heavyCid);
            assert(heavy && !heavy.isArchived && (heavy.avatarImage?.length || 0) > 65000, `S8b round ${round}: Heavy restore/avatar corrupted`);
          }, 'Scenario 8b: >60KB avatar contact restored intact across 6 reloads / 15s', {
            auth: alice,
            requiredContactIds: [heavyCid],
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 8C: Friend Archive & Restore -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 8c: Friend Archive & Restore',
      run: async () => {
        const uid = createUnitId('s8c');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 8c', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 8c', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          const bobCard = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
          await bobCard.waitFor({ state: 'visible', timeout: 10000 });
          await bobCard.click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            bobCard.getByRole('button', { name: 'أرشفة' }).click()
          );

          await verifyMultiReload15s(page, async () => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأرشيف/);
            await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            await page.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
          }, 'Scenario 8c-1: Friend archived intact across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });

          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            page.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().getByRole('button', { name: 'استعادة' }).click()
          );

          await verifyMultiReload15s(page, async () => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            await page.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
          }, 'Scenario 8c-2: Friend restored intact across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 9A: Delete local contact -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 9a: Delete local contact',
      run: async () => {
        const uid = createUnitId('s9a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 9a', `${uid}_d1`);
        const localDelCid = `c-online-local-${crypto.randomUUID()}`;
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: [
            {
              id: localDelCid,
              name: 'LocalDelPeer',
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
              createdAt: new Date().toISOString(),
              isOnline: true,
              isOnlineLocal: true,
              mode: 'ONLINE',
            },
          ],
          transactions: [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const card = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: 'LocalDelPeer' }) }).first();
          await card.waitFor({ state: 'visible', timeout: 10000 });
          await card.click();
          await card.getByRole('button', { name: 'حذف' }).click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            page.locator('div.fixed.inset-0').last().getByRole('button', { name: /حذف نهائياً|نعم|تأكيد الحذف|حذف/ }).last().click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.waitForTimeout(300);
            assert((await page.locator('h4', { hasText: 'LocalDelPeer' }).count()) === 0, `S9a round ${round}: Deleted local contact resurrected`);
          }, 'Scenario 9a: Deleted local contact stayed deleted across 6 reloads / 15s', {
            auth: alice,
            absentContactIds: [localDelCid],
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 9B: Mutual unfriend -> 6 reloads across 15s
    // =========================================================================
    {
      name: 'Scenario 9b: Mutual unfriend',
      run: async () => {
        const uid = createUnitId('s9b');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 9b', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 9b', `${uid}_d2`);
        await makeFriends(alice, bob);
        await seedWalletCash(alice);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          const card = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
          await card.waitFor({ state: 'visible', timeout: 10000 });
          await card.click();
          await card.getByRole('button', { name: 'إلغاء الصداقة' }).click();
          await triggerAndWaitApi(page, '/api/friends/remove', () =>
            page.locator('div.fixed.inset-0').last().getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            await page.waitForTimeout(300);
            assert((await page.locator('h4', { hasText: `@${bob.user.username}` }).count()) === 0, `S9b round ${round}: Unfriended peer resurrected`);
          }, 'Scenario 9b: Unfriended peer stayed removed across 6 reloads / 15s', {
            auth: alice,
            absentFriendUsernames: [bob.user.username],
            staleBackupAttempt: true,
            counterparties: [{ auth: bob, absentFriendUsernames: [alice.user.username], staleBackupAttempt: true }],
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 10A: Edit local contact explicit "" clears (avatar, phone, notes) -> 6 reloads / 15s
    // =========================================================================
    {
      name: 'Scenario 10a: Local contact explicit "" clears',
      run: async () => {
        const uid = createUnitId('s10a');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 10a', `${uid}_d1`);
        const cid = `c-online-local-${crypto.randomUUID()}`;
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: [
            {
              id: cid,
              name: 'ClearLocalPeer',
              avatarImage: buildLargeDataUrl(1024),
              phone: '+96170123456',
              notes: 'Will clear this note',
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
              createdAt: new Date().toISOString(),
              isOnline: true,
              isOnlineLocal: true,
              mode: 'ONLINE',
            },
          ],
          transactions: [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const card = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: 'ClearLocalPeer' }) }).first();
          await card.waitFor({ state: 'visible', timeout: 10000 });
          await card.click();
          await card.getByRole('button', { name: 'تعديل' }).click();
          const modal = page.locator('div.fixed.inset-0').last();
          await modal.getByRole('button', { name: /إزالة الصورة واستخدام اللون/ }).click();
          await modal.locator('input[type="tel"]').fill('');
          await modal.locator('input[placeholder*="صديق، زميل عمل"]').fill('');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            modal.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await page.waitForTimeout(300);
            const rest = await restoreLedger(alice);
            const cleared = (rest.body?.contacts || []).find((c) => c.id === cid);
            assert(
              cleared && cleared.phone === '' && (cleared.notes ?? '') === '' && (cleared.avatarImage ?? '') === '',
              `S10a round ${round}: Cleared local contact fields reverted`
            );
          }, 'Scenario 10a: Local contact explicit "" clears persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 10B: Edit friend explicit "" clears (phone, notes) -> 6 reloads / 15s
    // =========================================================================
    {
      name: 'Scenario 10b: Friend explicit "" clears',
      run: async () => {
        const uid = createUnitId('s10b');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 10b', `${uid}_d1`);
        const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie 10b', `${uid}_d2`);
        await makeFriends(alice, charlie);
        const restPre = await restoreLedger(alice);
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: (restPre.body?.contacts || []).map((c) =>
            c.username === charlie.user.username ? { ...c, phone: '+96171999888', notes: 'Friend note to clear' } : c
          ),
          transactions: restPre.body?.transactions || [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          const card = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: `@${charlie.user.username}` }) }).first();
          await card.waitFor({ state: 'visible', timeout: 10000 });
          await card.click();
          await card.getByRole('button', { name: 'تعديل' }).click();
          const modal = page.locator('div.fixed.inset-0').last();
          await modal.locator('input[type="tel"]').fill('');
          await modal.locator('input[placeholder*="صديق، زميل عمل"]').fill('');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            modal.locator('button[type="submit"]').click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await page.waitForTimeout(300);
            const rest = await restoreLedger(alice);
            const cleared = (rest.body?.contacts || []).find((c) => c.username === charlie.user.username);
            assert(cleared && cleared.phone === '' && (cleared.notes ?? '') === '', `S10b round ${round}: Friend cleared fields reverted`);
          }, 'Scenario 10b: Friend explicit "" clears persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 11: Update account, switch accounts, delete account, logout, fresh login -> 6 reloads / 15s each
    // =========================================================================
    {
      name: 'Scenario 11: Profile, Switcher, Delete account, Logout, Login',
      run: async () => {
        const uid = createUnitId('s11');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 11', `${uid}_d1`);
        const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie 11', `${uid}_d2`);
        await seedWalletCash(alice, 777);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          // 11a. Update profile
          await clickDesktopTab(page, /الحساب والأمان/);
          await page.getByRole('button', { name: 'تعديل البيانات' }).click();
          await page.locator('input[maxlength="50"]').fill('Alice Updated R12');
          await page.locator('input[type="tel"]').fill('+96176555444');
          await triggerAndWaitApi(page, '/api/auth/update-profile', () =>
            page.getByRole('button', { name: 'حفظ التغييرات' }).click()
          );
          await page.getByRole('button', { name: 'تعديل البيانات' }).waitFor({ state: 'visible', timeout: 8000 });
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الحساب والأمان/);
            await page.getByText('Alice Updated R12').first().waitFor({ state: 'visible', timeout: 10000 });
            const sess = await page.evaluate(() => JSON.parse(localStorage.getItem('fairshare_auth_session_v1') || '{}'));
            assert(sess?.user?.id === alice.user.id && !sess?.token, `S11a round ${round}: Session state mismatch or token leaked to localStorage`);
          }, 'Scenario 11a: Profile update persisted across 6 reloads / 15s', { auth: alice, staleBackupAttempt: true });

          // 11b-1. Add & switch to Charlie
          await page.getByRole('button', { name: /الحسابات/ }).first().click();
          await page.getByRole('button', { name: 'تسجيل الدخول' }).first().click();
          const swModal = page.locator('div.fixed.inset-0').last();
          await swModal.getByPlaceholder('أدخل اسمك أو بريدك...').fill(charlie.user.username);
          await swModal.getByPlaceholder('••••••••').fill(TEST_PASSWORD);
          await solveAntiBotChallenge(page, swModal);
          await triggerAndWaitApi(page, '/api/auth/login', () =>
            swModal.locator('form button[type="submit"]').click()
          );
          await swModal.waitFor({ state: 'hidden', timeout: 12000 });
          await page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, charlie.user.id, { timeout: 10000 });
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            assert((await page.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'))) === charlie.user.id, `S11b-1 round ${round}: Active account reverted`);
          }, 'Scenario 11b-1: Added/switched account persisted across 6 reloads / 15s', { auth: charlie, staleBackupAttempt: true });

          // 11b-2. Switch back to Alice
          await clickDesktopTab(page, /الحساب والأمان/);
          await page.getByRole('button', { name: /الحسابات/ }).first().click();
          await page.locator('div.rounded-2xl.border', { hasText: `@${alice.user.username}` }).first().getByRole('button', { name: 'تبديل' }).click();
          await page.waitForFunction((id) => localStorage.getItem('fairshare_active_account_id_v1') === id, alice.user.id, { timeout: 10000 });
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            assert((await page.evaluate(() => localStorage.getItem('fairshare_active_account_id_v1'))) === alice.user.id, `S11b-2 round ${round}: Switched back account reverted`);
          }, 'Scenario 11b-2: Switched back to Alice persisted across 6 reloads / 15s', { auth: alice, staleBackupAttempt: true });

          // 11c. Delete disposable account Charlie
          await clickDesktopTab(page, /الحساب والأمان/);
          await page.getByRole('button', { name: /الحسابات/ }).first().click();
          await page.locator('div.rounded-2xl.border', { hasText: `@${charlie.user.username}` }).first().getByTitle('حذف الحساب').click();
          await page.getByText('✓ الحساب مصفّى بالكامل').waitFor({ state: 'visible', timeout: 8000 });
          await page.getByPlaceholder('أدخل كلمة المرور للتأكيد').fill(TEST_PASSWORD);
          await page.getByRole('button', { name: 'إرسال رمز التحقق' }).click();
          const delResendBtn = page.getByRole('button', { name: /إعادة إرسال الرمز\s*\(\d{2}:\d{2}\)/ });
          await delResendBtn.waitFor({ state: 'visible', timeout: 8000 });
          assert(await delResendBtn.isDisabled(), 'S11c: Resend Code button must remain disabled while countdown is active');
          await page.getByText('لم يصلك رمز التحقق؟').waitFor({ state: 'visible', timeout: 3000 });
          const delOtp = await getOtpFor(charlie.user.email, charlie.user.id);
          await page.getByPlaceholder('أدخل رمز التحقق المكون من 6 أرقام').fill(delOtp);
          await triggerAndWaitApi(page, '/api/auth/delete-account', () =>
            page.getByRole('button', { name: 'حذف الحساب نهائياً' }).click()
          );
          await page.getByText('الحذف النهائي للحساب').waitFor({ state: 'hidden', timeout: 8000 });
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الحساب والأمان/);
            await page.getByRole('button', { name: /الحسابات/ }).first().click();
            const stillPresentInUi = await page.locator('div.rounded-2xl.border', { hasText: `@${charlie.user.username}` }).count();
            const encryptedAccounts = await page.evaluate(() => (localStorage.getItem('fairshare_user_accounts_v1') || '').startsWith('fs_aes_v1:'));
            assert(stillPresentInUi === 0 && encryptedAccounts, `S11c round ${round}: Deleted account reappeared or account list unencrypted`);
          }, 'Scenario 11c: Deleted account stayed removed across 6 reloads / 15s', { auth: alice, staleBackupAttempt: true });

          // 11d. Logout
          await clickDesktopTab(page, /الحساب والأمان/);
          await page.getByRole('button', { name: 'تسجيل الخروج من الحساب' }).click();
          await page.locator('div.fixed.inset-0').last().getByRole('button', { name: /تأكيد تسجيل الخروج|تأكيد الخروج|نعم، تسجيل الخروج|تسجيل الخروج/ }).last().click();
          await page.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
          await verifyMultiReload15s(page, async (round) => {
            await page.getByPlaceholder('أدخل اسمك أو بريدك...').waitFor({ state: 'visible', timeout: 10000 });
            const st = await page.evaluate(() => ({
              session: localStorage.getItem('fairshare_auth_session_v1'),
              pending: localStorage.getItem('fairshare_pending_unload_backup_v1'),
            }));
            assert(!st.session && !st.pending, `S11d round ${round}: Session resurrected after logout`);
          }, 'Scenario 11d: Logout stayed logged out across 6 reloads / 15s');

          // 11e. Fresh UI Login
          await page.getByPlaceholder('أدخل اسمك أو بريدك...').fill(alice.user.username);
          await page.getByPlaceholder('••••••••').fill(TEST_PASSWORD);
          await solveAntiBotChallenge(page);
          const loginRespPromise = page
            .waitForResponse(
              (r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST',
              { timeout: 15000 }
            )
            .catch(() => null);
          await triggerAndWaitApi(page, '/api/sync/restore', () =>
            page.locator('form button[type="submit"]').click()
          );
          const loginResp = await loginRespPromise;
          if (loginResp) {
            const loginJson = await loginResp.json().catch(() => null);
            if (loginJson?.token) {
              alice.token = loginJson.token;
            }
          }
          await waitForAuthenticatedShell(page);
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            const rest = await restoreLedger(alice);
            assert(Math.abs((rest.body?.walletCash ?? 0) - 777) < 0.01, `S11e round ${round}: Fresh login ledger hydration failed`);
          }, 'Scenario 11e: Fresh UI login persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 12: Offline/network drop -> PENDING_UNLOAD fallback -> Online recovery -> 6 reloads / 15s
    // =========================================================================
    {
      name: 'Scenario 12: Offline fallback -> Online recovery',
      run: async () => {
        const uid = createUnitId('s12');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 12', `${uid}_d1`);
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          aliceObj.errorState.allowExpectedNetworkErrors = true;
          await page.route('**/api/sync/**', (route) => route.abort('internetdisconnected'));

          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'عوائد');
          await form.getByRole('button', { name: /عائد شخصي مباشر/ }).click();
          await form.getByPlaceholder('0.00').fill('120');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S12_Offline_Recovery');
          await form.locator('button[type="submit"]').click();
          await page.waitForFunction(() => Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1')), null, { timeout: 8000 }).catch(() => {});

          const hasPending = await page.evaluate(() => Boolean(localStorage.getItem('fairshare_pending_unload_backup_v1')));
          assert(hasPending, 'Scenario 12a: Network-failed backup saved fallback into PENDING_UNLOAD_BACKUP_KEY');
          pass('Scenario 12a: Network-failed backup queued into PENDING_UNLOAD_BACKUP_KEY');

          await aliceObj.context.setOffline(true);
          await page.getByText(/لا يوجد اتصال بالإنترنت/).first().waitFor({ state: 'visible', timeout: 8000 });

          await page.unroute('**/api/sync/**');
          await aliceObj.context.setOffline(false);
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            page.evaluate(() => window.dispatchEvent(new Event('online')))
          ).catch(() => {});
          await page.waitForFunction(() => !localStorage.getItem('fairshare_pending_unload_backup_v1'), null, { timeout: 15000 });
          await page.waitForTimeout(500);
          aliceObj.errorState.allowExpectedNetworkErrors = false;

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /سجل المعاملات/);
            await page.getByText('S12_Offline_Recovery').first().waitFor({ state: 'visible', timeout: 15000 });
            const rest = await restoreLedger(alice);
            assert(
              (rest.body?.transactions || []).some((t) => t.note === 'S12_Offline_Recovery') &&
              Math.abs((rest.body?.walletCash ?? 0) - 5120) < 0.01,
              `S12b round ${round}: Offline recovery reverted`
            );
          }, 'Scenario 12b: Offline mutation recovered & persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 13: Bulk 15-contact delete -> immediate same-name re-add -> 6 reloads / 15s
    // (Migrated from verify-delete-recreate-10s-live.mjs Test 1 into real Chromium!)
    // =========================================================================
    {
      name: 'Scenario 13: Bulk 15-contact delete -> immediate same-name re-add',
      run: async () => {
        const uid = createUnitId('s13');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 13', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 13', `${uid}_d2`);
        await makeFriends(alice, bob);
        const restInit = await restoreLedger(alice);
        const preservedFriends = (restInit.body?.contacts || []).filter((c) => !c.isOnlineLocal);

        const BULK_COUNT = 15;
        const oldContacts = [];
        const oldTxs = [];
        for (let i = 0; i < BULK_COUNT; i++) {
          const cid = `c-online-local-bulk-old-${uid}-${i}`;
          const txCount = 2 + (i % 3);
          oldContacts.push({
            id: cid,
            name: `BulkContact_${i + 1}`,
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date(Date.now() - 86400000).toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          });
          for (let j = 0; j < txCount; j++) {
            oldTxs.push({
              id: `tx-bulk-old-${uid}-${i}-${j}`,
              contactId: cid,
              contactName: `BulkContact_${i + 1}`,
              signedAmount: -10,
              originalAmount: 10,
              originalCurrency: 'USD',
              remainingAmount: 0,
              flowType: 'YOU_PAID_THEM',
              category: 'General',
              date: new Date(Date.now() - 3600000 * (j + 1)).toISOString(),
              settled: true,
              mode: 'ONLINE',
            });
          }
        }
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 2000,
          hasManualBaseCash: true,
          contacts: [...preservedFriends, ...oldContacts],
          transactions: oldTxs,
        }, { token: alice.token });
        await seedWalletCash(alice, 2000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          await page.locator('h4', { hasText: 'BulkContact_15' }).first().waitFor({ state: 'visible', timeout: 10000 });

          // Bulk delete all 15 settled contacts via real UI DeleteConfirmModal
          for (let i = 0; i < BULK_COUNT; i++) {
            const cName = `BulkContact_${i + 1}`;
            const card = page.locator('div.rounded-2xl', { has: page.locator('h4 > span', { hasText: new RegExp(`^${cName}$`) }) }).first();
            await card.scrollIntoViewIfNeeded();
            await card.locator('h4').first().click();
            await card.getByRole('button', { name: 'حذف' }).click();
            await triggerAndWaitApi(page, '/api/sync/backup', () =>
              page.getByRole('button', { name: 'نعم، احذف نهائياً' }).click()
            );
            await card.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
          }

          // Immediately re-add all 15 contacts with exact same names:
          // - First 12 via QuickInputModal with direct debt (respects server 13 tx/min anti-spam guard)
          // - Remaining 3 via AddContactModal so all 15 bulk same-name contacts recreate immediately in UI
          const BULK_TX_COUNT = 12;
          for (let i = 0; i < BULK_COUNT; i++) {
            const cName = `BulkContact_${i + 1}`;
            if (i < BULK_TX_COUNT) {
              await openDesktopQuickInput(page);
              const form = page.locator('form').last();
              await selectQuickInputType(form, 'دين لك');
              await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
              const localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
              await localInput.fill(cName);
              await localInput.locator('xpath=following-sibling::button[1]').click();
              await form.getByPlaceholder('0.00').fill('10');
              await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill(`S13_Recreated_${i + 1}`);
              await triggerAndWaitApi(page, '/api/sync/backup', () =>
                form.locator('button[type="submit"]').click()
              );
              await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            } else {
              await page.locator('button[title="إضافة جهة اتصال"]').first().click();
              const form = page.locator('form').last();
              await form.getByPlaceholder('مثال: أحمد، محمد، زميل العمل...').fill(cName);
              await triggerAndWaitApi(page, '/api/sync/backup', () =>
                form.locator('button[type="submit"]').click()
              );
              await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
            }
          }

          const expectedWallet = 2000 - BULK_TX_COUNT * 10;
          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.locator('h4', { hasText: 'BulkContact_1' }).first().waitFor({ state: 'visible', timeout: 10000 });
            await page.locator('h4', { hasText: 'BulkContact_15' }).first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const sContacts = rest.body?.contacts || [];
            const sTxs = rest.body?.transactions || [];
            for (let i = 0; i < BULK_COUNT; i++) {
              const name = `BulkContact_${i + 1}`;
              const oldId = oldContacts[i].id;
              const found = sContacts.find((c) => c.name === name && c.id !== oldId);
              assert(Boolean(found) && !found.isArchived && found.isOnlineLocal && !found.username, `S13 round ${round}: Recreated ${name} missing/corrupted`);
              assert(!sContacts.some((c) => c.id === oldId), `S13 round ${round}: Old deleted ${oldId} resurrected`);
              if (i < BULK_TX_COUNT) {
                assert(sTxs.some((t) => t.note === `S13_Recreated_${i + 1}`), `S13 round ${round}: Recreated tx for ${name} missing`);
              }
            }
            assert(Math.abs((rest.body?.walletCash ?? 0) - expectedWallet) < 0.01, `S13 round ${round}: Wallet cash mismatch (got ${rest.body?.walletCash})`);
          }, 'Scenario 13: Bulk 15-contact UI delete & immediate same-name re-add persisted across 6 reloads / 15s', {
            auth: alice,
            absentContactIds: oldContacts.map((c) => c.id),
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 14: Delete direct debt -> balance zeroed -> immediate identical recreate -> 6 reloads / 15s
    // (Migrated from verify-delete-recreate-10s-live.mjs Test 2 into real Chromium UI!)
    // =========================================================================
    {
      name: 'Scenario 14: Delete direct debt -> balance zeroed -> immediate recreate',
      run: async () => {
        const uid = createUnitId('s14');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 14', `${uid}_d1`);
        await seedWalletCash(alice, 5000);
        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          // 1. Add direct debt 55 USD in UI
          await openDesktopQuickInput(page);
          let form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          let localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('AhmadDirect14');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('55');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S14_Direct_Recreate');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );

          // 2. Delete direct debt in UI -> verify contact balance zeroed & cash restored
          await clickDesktopTab(page, /سجل المعاملات/);
          const delCard = page.locator('div.rounded-2xl', { hasText: 'S14_Direct_Recreate' }).first();
          await delCard.waitFor({ state: 'visible', timeout: 10000 });
          await delCard.click();
          await delCard.getByRole('button', { name: /إلغاء وحذف|حذف المعاملة/ }).click();
          await triggerAndWaitApi(page, '/api/transactions/delete-direct', () =>
            page.getByRole('button', { name: /نعم، احذفها نهائي/ }).click()
          );

          // 3. Immediately recreate identical direct debt in UI -> verify 6 reloads / 15s
          await openDesktopQuickInput(page);
          form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('AhmadDirect14');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('55');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S14_Direct_Recreate');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );
          await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /سجل المعاملات/);
            await page.getByText('S14_Direct_Recreate').first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const activeTxs = (rest.body?.transactions || []).filter((t) => t.note === 'S14_Direct_Recreate');
            assert(activeTxs.length === 1 && Math.abs((rest.body?.walletCash ?? 0) - 4945) < 0.01, `S14 round ${round}: Recreated direct debt state invalid`);
          }, 'Scenario 14: Delete direct debt -> immediate recreate persisted across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 15: Delete archived contact -> re-add same name -> never auto-archived -> 6 reloads / 15s
    // (Migrated from verify-delete-recreate-10s-live.mjs Test 3 into real Chromium UI!)
    // =========================================================================
    {
      name: 'Scenario 15: Delete archived contact -> re-add same name stays active',
      run: async () => {
        const uid = createUnitId('s15');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 15', `${uid}_d1`);
        const archOldId = `c-online-local-arch-old-${uid}`;
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: [
            {
              id: archOldId,
              name: 'ArchiveSame15',
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
              createdAt: new Date(Date.now() - 86400000).toISOString(),
              isArchived: true,
              archivedAt: new Date(Date.now() - 3600000).toISOString(),
              isOnline: true,
              isOnlineLocal: true,
              mode: 'ONLINE',
            },
          ],
          transactions: [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          // Confirm archived contact is visible in Archive Room, restore it via UI, then delete it via real UI modal
          await clickDesktopTab(page, /الأرشيف/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const archCard = page.locator('div.rounded-3xl', { hasText: 'ArchiveSame15' }).first();
          await archCard.waitFor({ state: 'visible', timeout: 10000 });
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            archCard.getByRole('button', { name: /استعادة/ }).click()
          );
          await archCard.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const activeCard = page.locator('div.rounded-2xl', { has: page.locator('h4 > span', { hasText: /^ArchiveSame15$/ }) }).first();
          await activeCard.waitFor({ state: 'visible', timeout: 8000 });
          await activeCard.locator('h4').first().click();
          await activeCard.getByRole('button', { name: 'حذف' }).click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            page.getByRole('button', { name: 'نعم، احذف نهائياً' }).click()
          );
          await activeCard.waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});

          // Immediately re-add a new contact with the exact same name ArchiveSame15 in UI
          await openDesktopQuickInput(page);
          const form = page.locator('form').last();
          await selectQuickInputType(form, 'دين لك');
          await form.getByRole('button', { name: /دين شخصي مباشر/ }).click();
          const localInput = form.getByPlaceholder('اختر أو اكتب اسم جهة الاتصال...');
          await localInput.fill('ArchiveSame15');
          await localInput.locator('xpath=following-sibling::button[1]').click();
          await form.getByPlaceholder('0.00').fill('15');
          await form.getByPlaceholder(/حساب العشاء، تاكسي المطار/).fill('S15_Fresh_SameName');
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            form.locator('button[type="submit"]').click()
          );
          await page.locator('form').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.locator('h4', { hasText: 'ArchiveSame15' }).first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const activeNew = (rest.body?.contacts || []).find((c) => c.name === 'ArchiveSame15' && c.id !== archOldId);
            assert(Boolean(activeNew) && !activeNew.isArchived, `S15 round ${round}: Re-added same-name contact auto-archived or missing`);
          }, 'Scenario 15: Deleted archived contact re-added with same name never auto-archived across 6 reloads / 15s', {
            auth: alice,
            absentContactIds: [archOldId],
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 16: Strict Friends vs Same-Name & @-Prefixed Local Isolation + Reverse Archive -> 6 reloads / 15s
    // (Migrated from verify-delete-recreate-10s-live.mjs Test 5 into real Chromium UI!)
    // =========================================================================
    {
      name: 'Scenario 16: Friends vs same-name & @-prefixed local isolation',
      run: async () => {
        const uid = createUnitId('s16');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 16', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 16', `${uid}_d2`);
        await makeFriends(alice, bob);
        const restInit = await restoreLedger(alice);

        const sameNameLocalId = `c-online-local-same-${uid}`;
        const atLocalId = `c-online-local-at-${uid}`;
        const atLocalName = `@local_only_${uid}`;
        await apiReq('/api/sync/backup', 'POST', {
          userId: alice.user.id,
          accountId: alice.user.id,
          username: alice.user.username,
          mode: 'ONLINE',
          walletCash: 5000,
          hasManualBaseCash: true,
          contacts: [
            ...(restInit.body?.contacts || []),
            {
              id: sameNameLocalId,
              name: bob.user.username,
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
              createdAt: new Date().toISOString(),
              isOnline: true,
              isOnlineLocal: true,
              isOnlineVerified: false,
              isFriend: false,
              mode: 'ONLINE',
            },
            {
              id: atLocalId,
              name: atLocalName,
              netBalanceUSD: 0,
              totalGivenUSD: 0,
              totalPaidUSD: 0,
              createdAt: new Date().toISOString(),
              isOnline: true,
              isOnlineLocal: true,
              isOnlineVerified: false,
              isFriend: false,
              mode: 'ONLINE',
            },
          ],
          transactions: [],
        }, { token: alice.token });
        await seedWalletCash(alice, 5000);

        const aliceObj = await openAuthenticatedPage(browser, alice, uid);
        const page = aliceObj.page;
        try {
          // 16A: Archive Friend @bob -> local same-name bob & @local_only stay active in Contacts!
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          const friendCard = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: `@${bob.user.username}` }) }).first();
          await friendCard.waitFor({ state: 'visible', timeout: 10000 });
          await friendCard.click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            friendCard.getByRole('button', { name: 'أرشفة' }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
            await page.locator('h4', { hasText: bob.user.username }).first().waitFor({ state: 'visible', timeout: 10000 });
            await page.locator('h4', { hasText: atLocalName }).first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const f = (rest.body?.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === bob.user.username.toLowerCase());
            const lSame = (rest.body?.contacts || []).find((c) => c.id === sameNameLocalId);
            const lAt = (rest.body?.contacts || []).find((c) => c.id === atLocalId);
            assert(Boolean(f?.isArchived) && !lSame?.isArchived && !lAt?.isArchived && lAt?.isOnlineLocal, `S16a round ${round}: Isolation broken on friend archive`);
          }, 'Scenario 16a: Archiving Friend leaves same-name & @-prefixed local contacts active across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });

          // Restore Friend @bob, then 16B: Reverse archive -> archive local same-name bob -> Friend @bob stays active in FRIENDS!
          await clickDesktopTab(page, /الأرشيف/);
          await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            page.locator('div.rounded-3xl', { hasText: `@${bob.user.username}` }).first().getByRole('button', { name: 'استعادة' }).click()
          );

          await clickDesktopTab(page, /الأشخاص والأرصدة/);
          await page.getByRole('button', { name: /جهات الاتصال/ }).first().click();
          const localSameCard = page.locator('div.rounded-2xl').filter({ has: page.locator('h4', { hasText: bob.user.username }) }).first();
          await localSameCard.waitFor({ state: 'visible', timeout: 10000 });
          await localSameCard.click();
          await triggerAndWaitApi(page, '/api/sync/backup', () =>
            localSameCard.getByRole('button', { name: 'أرشفة' }).click()
          );

          await verifyMultiReload15s(page, async (round) => {
            await waitForAuthenticatedShell(page);
            await clickDesktopTab(page, /الأشخاص والأرصدة/);
            await page.getByRole('button', { name: /الأصدقاء/ }).first().click();
            await page.locator('h4', { hasText: `@${bob.user.username}` }).first().waitFor({ state: 'visible', timeout: 10000 });
            const rest = await restoreLedger(alice);
            const f = (rest.body?.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === bob.user.username.toLowerCase());
            const lSame = (rest.body?.contacts || []).find((c) => c.id === sameNameLocalId);
            assert(Boolean(f) && !f.isArchived && Boolean(lSame?.isArchived) && lSame?.isOnlineLocal, `S16b round ${round}: Reverse archive isolation broken`);
          }, 'Scenario 16b: Reverse archive keeps Friend active & local archived strictly isolated across 6 reloads / 15s', {
            auth: alice,
            staleBackupAttempt: true,
          });
        } finally {
          await aliceObj.context.close();
        }
      },
    },

    // =========================================================================
    // UNIT 17: ALL 8 Literal Bilateral Request Types (Cancel+Delete & Confirmed 403/UI Lock on BOTH sides)
    // =========================================================================
    {
      name: 'Scenario 17: All 8 literal bilateral request types (cancel/delete & confirmed lock on both sides)',
      run: async () => {
        const uid = createUnitId('s17');
        const alice = await registerVerifyAndLogin(`${uid}_a`, `${uid}_a@fairshare-test.org`, TEST_PASSWORD, 'Alice 17', `${uid}_d1`);
        const bob = await registerVerifyAndLogin(`${uid}_b`, `${uid}_b@fairshare-test.org`, TEST_PASSWORD, 'Bob 17', `${uid}_d2`);
        const charlie = await registerVerifyAndLogin(`${uid}_c`, `${uid}_c@fairshare-test.org`, TEST_PASSWORD, 'Charlie 17', `${uid}_d3`);
        await makeFriends(alice, bob);
        await makeFriends(alice, charlie);
        await makeFriends(bob, charlie);
        await seedWalletCash(alice, 10000);
        await seedWalletCash(bob, 10000);
        await seedWalletCash(charlie, 10000);

        const aliceObj = await openAuthenticatedPage(browser, alice, `${uid}-alice`);
        const bobObj = await openAuthenticatedPage(browser, bob, `${uid}-bob`);
        const alicePage = aliceObj.page;
        const bobPage = bobObj.page;

        const createBilateralViaUI = async (targetPage, spec) => {
          await openDesktopQuickInput(targetPage);
          const form = targetPage.locator('form').last();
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
          await form.getByPlaceholder('0.00').fill(String(spec.amount));
          await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
          await triggerAndWaitApi(targetPage, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
          await targetPage.waitForTimeout(120);
        };

        try {
          // Part A: Bob creates 4 pending types to Charlie -> cancels all 4 via UI -> deletes on Bob UI & Charlie API -> 15s check
          const bobCancSpecs = [
            { kind: 'DEBT', flow: 'LEND', dated: false, note: `${uid}_Canc_LendU` },
            { kind: 'DEBT', flow: 'BORROW', dated: true, note: `${uid}_Canc_BorD` },
            { kind: 'EXPENSE_REQ', dated: false, note: `${uid}_Canc_ExpU` },
            { kind: 'INCOME_REQ', dated: true, note: `${uid}_Canc_IncD` },
          ];
          for (const sp of bobCancSpecs) {
            await createBilateralViaUI(bobPage, { ...sp, friendUsername: charlie.user.username, amount: '12' });
          }
          const preBobCanc = await restoreLedger(bob);
          const bobCancIds = bobCancSpecs.map((sp) => {
            const tx = (preBobCanc.body?.transactions || []).find((t) => t.note === sp.note);
            assert(Boolean(tx?.id), `S17A: Found pending tx ${sp.note}`);
            return tx.id;
          });
          await clickDesktopTab(bobPage, /سجل المعاملات/);
          for (const sp of bobCancSpecs) {
            const cancBanner = bobPage.locator('main div.rounded-2xl', { hasText: sp.note }).first();
            await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
            await confirmCancelTransactionModal(bobPage, cancBanner.getByRole('button', { name: 'إلغاء الطلب' }));
            await bobPage.waitForTimeout(100);
          }
          for (const sp of bobCancSpecs) {
            const card = bobPage.locator('div.rounded-2xl', { hasText: sp.note }).first();
            await card.waitFor({ state: 'visible', timeout: 8000 });
            if ((await card.getByRole('button', { name: 'حذف المعاملة' }).count()) === 0) {
              await card.locator('> div').first().click();
            }
            const delBtn = card.getByRole('button', { name: 'حذف المعاملة' }).first();
            assert(!(await delBtn.isDisabled()), `S17A: Cancelled tx ${sp.note} delete button enabled in UI`);
            await delBtn.click();
            await triggerAndWaitApi(bobPage, '/api/transactions/delete-direct', () =>
              bobPage.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first().click()
            );
          }
          const preCharCanc = await restoreLedger(charlie);
          for (const tid of bobCancIds) {
            const m = (preCharCanc.body?.transactions || []).find((t) => t.id === tid || t.originalTxId === tid);
            if (m) {
              const dr = await apiReq('/api/transactions/delete-direct', 'POST', { userId: charlie.user.id, accountId: charlie.user.id, username: charlie.user.username, transactionId: m.id }, { token: charlie.token });
              assert(dr.status === 200, `S17A: Charlie deleted cancelled mirror ${m.id}`);
            }
          }
          await verifyMultiReload15s(bobPage, async () => {
            await waitForAuthenticatedShell(bobPage);
          }, 'Scenario 17a: Cancelled & deleted bilateral batch stayed absent on both parties across 15s', {
            auth: bob,
            absentTxIds: bobCancIds,
            staleBackupAttempt: true,
            counterparties: [{ auth: charlie, absentTxIds: bobCancIds, staleBackupAttempt: true }],
          });

          // Part B: Alice creates ALL 8 literal bilateral types (4 to Bob, 4 to Charlie to stay under 7/peer/24h cap)
          const all8Specs = [
            { kind: 'DEBT', flow: 'LEND', dated: false, peer: bob, note: `${uid}_8_LendU`, amt: '41' },
            { kind: 'DEBT', flow: 'LEND', dated: true, peer: bob, note: `${uid}_8_LendD`, amt: '42' },
            { kind: 'DEBT', flow: 'BORROW', dated: false, peer: bob, note: `${uid}_8_BorU`, amt: '43' },
            { kind: 'DEBT', flow: 'BORROW', dated: true, peer: bob, note: `${uid}_8_BorD`, amt: '44' },
            { kind: 'EXPENSE_REQ', dated: false, peer: charlie, note: `${uid}_8_ExpU`, amt: '15' },
            { kind: 'EXPENSE_REQ', dated: true, peer: charlie, note: `${uid}_8_ExpD`, amt: '16' },
            { kind: 'INCOME_REQ', dated: false, peer: charlie, note: `${uid}_8_IncU`, amt: '17' },
            { kind: 'INCOME_REQ', dated: true, peer: charlie, note: `${uid}_8_IncD`, amt: '18' },
          ];
          for (const sp of all8Specs) {
            await createBilateralViaUI(alicePage, { ...sp, friendUsername: sp.peer.user.username, amount: sp.amt });
          }

          // Bob confirms Bob's 4 via UI; Charlie confirms Charlie's 4 via API
          await bobPage.reload({ waitUntil: 'domcontentloaded' });
          await waitForAuthenticatedShell(bobPage);
          await clickDesktopTab(bobPage, /سجل المعاملات/);
          for (const sp of all8Specs.filter((x) => x.peer === bob)) {
            const card = bobPage.locator('main div.rounded-2xl', { hasText: sp.note }).first();
            await card.waitFor({ state: 'visible', timeout: 10000 });
            await card.getByRole('button', { name: 'قبول', exact: true }).click();
            const modal = bobPage.locator('div.fixed.inset-0').last();
            await modal.waitFor({ state: 'visible', timeout: 8000 });
            const cb = modal.locator('input[type="checkbox"]').first();
            if ((await cb.count()) > 0 && !(await cb.isChecked())) await cb.check();
            await triggerAndWaitApi(bobPage, '/api/transactions/respond-online', () =>
              modal.getByRole('button', { name: 'الموافقة على الطلب' }).click()
            );
          }

          const preAlice8 = await restoreLedger(alice);
          const all8Ids = all8Specs.map((sp) => {
            const tx = (preAlice8.body?.transactions || []).find((t) => t.note === sp.note);
            assert(Boolean(tx?.id), `S17B: Located tx id for ${sp.note}`);
            return { id: tx.id, peer: sp.peer, note: sp.note };
          });
          for (const item of all8Ids.filter((x) => x.peer === charlie)) {
            const cf = await apiReq('/api/transactions/respond-online', 'POST', {
              transactionId: item.id,
              senderUsername: alice.user.username,
              responderUsername: charlie.user.username,
              actionType: 'CONFIRM',
            }, { token: charlie.token });
            assert(cf.status === 200, `S17B: Charlie confirmed ${item.note}`);
          }

          // Rule 3 check: 403 API on BOTH sides across ALL 8 types + disabled UI delete button on Alice (all 8), Bob (Bob's 4), AND Charlie (Charlie's 4)
          for (const item of all8Ids) {
            await assertBilateralDeleteLocked(alice, item.peer, item.id, `S17B ${item.note}`);
          }
          await alicePage.reload({ waitUntil: 'domcontentloaded' });
          await waitForAuthenticatedShell(alicePage);
          await clickDesktopTab(alicePage, /سجل المعاملات/);
          for (const item of all8Ids) {
            const card = alicePage.locator('div.rounded-2xl', { hasText: item.note }).first();
            await card.waitFor({ state: 'visible', timeout: 8000 });
            if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
              await card.locator('> div').first().click();
            }
            assert(await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), `S17B: Alice UI delete disabled on ${item.note}`);
          }
          await bobPage.reload({ waitUntil: 'domcontentloaded' });
          await waitForAuthenticatedShell(bobPage);
          await clickDesktopTab(bobPage, /سجل المعاملات/);
          for (const item of all8Ids.filter((x) => x.peer === bob)) {
            const card = bobPage.locator('div.rounded-2xl', { hasText: item.note }).first();
            await card.waitFor({ state: 'visible', timeout: 8000 });
            if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
              await card.locator('> div').first().click();
            }
            assert(await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), `S17B: Bob UI delete disabled on mirror ${item.note}`);
          }

          const charlieObj = await openAuthenticatedPage(browser, charlie, `${uid}-charlie`);
          const charliePage = charlieObj.page;
          try {
            await clickDesktopTab(charliePage, /سجل المعاملات/);
            for (const item of all8Ids.filter((x) => x.peer === charlie)) {
              const card = charliePage.locator('div.rounded-2xl', { hasText: item.note }).first();
              await card.waitFor({ state: 'visible', timeout: 8000 });
              if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
                await card.locator('> div').first().click();
              }
              assert(await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), `S17B: Charlie UI delete disabled on mirror ${item.note}`);
            }

            await verifyMultiReload15s(alicePage, async () => {
              await waitForAuthenticatedShell(alicePage);
            }, 'Scenario 17b: All 8 literal bilateral types confirmed & locked across 6 triple reloads / 15s', {
              auth: alice,
              requiredTxIds: all8Ids.map((x) => x.id),
              staleBackupAttempt: true,
              counterparties: [
                { auth: bob, page: bobPage, requiredTxIds: all8Ids.filter((x) => x.peer === bob).map((x) => x.id), staleBackupAttempt: true },
                { auth: charlie, page: charliePage, requiredTxIds: all8Ids.filter((x) => x.peer === charlie).map((x) => x.id), staleBackupAttempt: true },
              ],
            });
          } finally {
            await charlieObj.context.close().catch(() => {});
          }
        } finally {
          await aliceObj.context.close().catch(() => {});
          await bobObj.context.close().catch(() => {});
        }
      },
    },
  ];

  try {
    const started = Date.now();
    await runWithConcurrency(units, CONCURRENCY);

    assert(
      collectedErrors.length === 0,
      `Zero console.error/pageerror expected, got ${collectedErrors.length}:\n${collectedErrors.join('\n')}`
    );

    const totalSec = ((Date.now() - started) / 1000).toFixed(1);
    console.log('==================================================================');
    console.log(boldGreenText(`🎉 ALL ${units.length} PARALLEL UNITS (${STABILITY_ROUNDS}x RELOADS OVER ${RELOAD_WINDOW_MS / 1000}s EACH) PASSED IN ${totalSec}s!`));
    console.log('==================================================================');
  } finally {
    await browser.close();
    await apiReq('/api/test/reset', 'POST', { cleanAllTestUsers: true, cleanUsers: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(boldRedText('❌ 12-Scenario E2E Verification Failed:'), err);
  if (collectedErrors.length > 0) {
    console.error('Captured console/page errors:\n' + collectedErrors.join('\n'));
  }
  process.exit(1);
});
