/**
 * Real Headless Chromium Playwright E2E Verification for Online Bilateral Friends Network:
 *  - Simultaneous live browser contexts (Owner + Friend 1 in Chromium, plus Friend 2, Friend 3 & RejectPeer for multi-friend network isolation)
 *  - Strictly ONLINE (no offline disconnect) and NO direct deletion of confirmed friend debts
 *  - Friend Request Lifecycle via UI (Send, Reject, Accept, Notification routing check + 15s reload stability)
 *  - All bilateral transaction types (undated/dated Lend, Borrow, Expense Request, Income Request) + Pending Edit >2x (3 edits) + Reject + Confirm
 *  - >2 Bilateral Negotiations from BOTH parties (Creditor Propose -> Debtor Reject; Debtor Propose -> Creditor Accept; Debtor Propose -> Debtor Cancel)
 *  - Creditor-Only Waiver via UI DebtReductionModal (verify zero fake cash minted, notification ONLY on debtor)
 *  - Manual Repayment Reminder via UI (verify notification ONLY on debtor) & Deadline Extension Request/Accept via UI
 *  - Debtor Partial Settlement Claim ('طلب تأكيد السداد') -> Creditor Confirm, followed by Creditor Full Settlement & Multi-Friend isolation check
 *  - Archive x2 -> Restore (after net=0.00) -> Unfriend -> Final 15s Stability Check (6 real reloads spaced every 2.5s) across BOTH browsers!
 *
 * Usage:
 *   node scripts/verify-bilateral-friends-playwright-e2e.mjs
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import net from 'node:net';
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

let BASE_URL = (process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const BOT_SECRET = process.env.LIVE_TEST_BOT_SECRET || 'pw_bilateral_secret';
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
    console.error(redText(`❌ [PW-BILATERAL FAIL]: ${msg}`));
    throw new Error(`Playwright Bilateral Friends Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PW-BILATERAL PASS]: ${msg}`));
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
      LIVE_TEST_BOT_SECRET: BOT_SECRET,
      DISABLE_HMR: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let bootLogs = '';
  child.stdout?.on('data', (d) => {
    bootLogs += d.toString();
  });
  child.stderr?.on('data', (d) => {
    bootLogs += d.toString();
  });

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

async function getBotToken(userAgent = 'FairShare-Live-Bot/1.0') {
  const ch = await apiReq('/api/auth/bot-challenge', 'GET', null, { userAgent });
  assert(ch.status === 200 && Boolean(ch.body?.challengeId), `Fetched bot challenge (status=${ch.status})`);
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
  assert(vr.status === 200 && Boolean(vr.body?.token), `Verified bot challenge`);
  return vr.body.token;
}

async function getOtpFor(email, userId) {
  const q = new URLSearchParams();
  if (email) q.set('email', email);
  if (userId) q.set('userId', userId);
  const r = await apiReq(`/api/test/get-otp?${q.toString()}`, 'GET');
  return r.body?.otp;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'pw_bi_dev1') {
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

async function seedWalletCash(auth, walletCash = 25000, currency = 'USD') {
  const res = await apiReq(
    '/api/test/seed-wallet-cash',
    'POST',
    { userId: auth.user.id, accountId: auth.user.id, walletCash, currency, mode: 'ONLINE' },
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

async function openAuthenticatedOnlinePage(browser, authSession, label) {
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
      if (devId) localStorage.setItem('fs_device_id', devId);
      if (!sessionStorage.getItem('__pwbi_seeded')) {
        sessionStorage.setItem('__pwbi_seeded', '1');
        localStorage.setItem('fairshare_auth_session_v1', JSON.stringify(session));
        localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify([acc]));
        localStorage.setItem('fairshare_active_account_id_v1', acc.id);
        localStorage.setItem('fairshare_active_tab_v1', 'FEED');
        localStorage.setItem('fairshare_contacts_view_tab_v3', 'CONTACTS');
      }
    },
    { session: { user: userObj, token: authSession.token }, acc: userAcc, devId: authSession.deviceId || 'pw_bi_dev1' }
  );

  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const urlStr = req.url();
    if (urlStr.startsWith(BASE_URL)) {
      await route.continue({
        headers: {
          ...req.headers(),
          'x-live-test-secret': BOT_SECRET,
        },
      });
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  page.on('pageerror', (err) => collectedErrors.push(`[pageerror:${label}] ${err?.message || String(err)}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      collectedErrors.push(`[console.error:${label}] ${msg.text()}`);
    }
  });

  const initRestore = page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null);
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.locator('aside').getByText('سجل المعاملات').first().waitFor({ state: 'visible', timeout: 15000 });
  await initRestore;
  await page.waitForTimeout(200);
  return { context, page };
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

/**
 * 15s Concurrent Stability Verification across BOTH live browsers (6 reloads spaced every 2.5s = 15s total).
 * Checks ALL 6 domains on every single cycle (Rounds 1..6):
 *   1) Wallet, 2) People (owed/youOwe + per-person net), 3) Transactions (count/IDs/remaining/settled/status/dueDate/pending*),
 *   4) Archive (archivedContactIds + archivedTxIds), 5) Friends & Requests, 6) Notifications (IDs + unread).
 * Plus stale /api/sync/backup anti-revert attempt and explicit retention/disappearance checks.
 */
async function verifyDualBrowsersStability15s(phaseLabel, entries) {
  for (const ent of entries) {
    if (ent.staleBackupAttempt) {
      const staleIso = '2020-01-01T00:00:00.000Z';
      const staleRes = await apiReq(
        '/api/sync/backup',
        'POST',
        {
          userId: ent.auth.user.id,
          accountId: ent.auth.user.id,
          username: ent.auth.user.username,
          mode: 'ONLINE',
          walletCash: ent.staleBackupAttempt.walletCash ?? 999999,
          contacts: (ent.staleBackupAttempt.contacts || []).map((c) => ({ ...c, updatedAt: staleIso })),
          transactions: (ent.staleBackupAttempt.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
          clientUpdatedAt: staleIso,
        },
        { token: ent.auth.token }
      );
      assert([200, 400, 409, 429].includes(staleRes.status), `${phaseLabel} (${ent.auth.user.username}): stale backup attempt status=${staleRes.status}`);
    }
  }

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

      const txById = new Map();
      const txOrigSet = new Set();
      for (const t of txs) {
        if (t.id) {
          txById.set(String(t.id), t);
          txOrigSet.add(String(t.id).replace(/^tx_mirror_/, ''));
        }
        if (t.originalTxId) {
          txOrigSet.add(String(t.originalTxId));
          if (!txById.has(String(t.originalTxId))) txById.set(String(t.originalTxId), t);
        }
      }

      for (const reqId of ent.requiredTxIds || []) {
        assert(txById.has(reqId) || txOrigSet.has(reqId), `${phaseLabel} (${auth.user.username} #${round}): required tx ${reqId} present`);
      }
      for (const absId of ent.absentTxIds || []) {
        assert(!txById.has(absId) && !txOrigSet.has(absId), `${phaseLabel} (${auth.user.username} #${round}): deleted/cancelled tx ${absId} absent`);
      }
      if (ent.expectedTxStatuses) {
        for (const [txKey, expStatus] of Object.entries(ent.expectedTxStatuses)) {
          const found = txById.get(txKey);
          assert(Boolean(found) && String(found.status || 'CONFIRMED') === expStatus, `${phaseLabel} (${auth.user.username} #${round}): tx ${txKey} status === ${expStatus}`);
        }
      }
      if (ent.expectedDueDates) {
        for (const [txKey, expDue] of Object.entries(ent.expectedDueDates)) {
          const found = txById.get(txKey);
          assert(Boolean(found) && String(found.dueDate || '') === String(expDue || ''), `${phaseLabel} (${auth.user.username} #${round}): tx ${txKey} dueDate === ${expDue}`);
        }
      }
      for (const sId of ent.expectedSettledTxIds || []) {
        const found = txById.get(sId);
        assert(Boolean(found) && Boolean(found.settled) && Number(found.remainingAmount || 0) === 0, `${phaseLabel} (${auth.user.username} #${round}): tx ${sId} settled === true && remainingAmount === 0`);
      }

      const notifIdSet = new Set(notifs.map((n) => String(n.id)));
      for (const absNid of ent.absentNotifIds || []) {
        assert(!notifIdSet.has(String(absNid)), `${phaseLabel} (${auth.user.username} #${round}): deleted notif ${absNid} stayed absent`);
      }
      if (typeof ent.expectedUnreadNotifCount === 'number') {
        const curUnread = notifs.filter((n) => !n.read && !n.isRead).length;
        assert(curUnread === ent.expectedUnreadNotifCount, `${phaseLabel} (${auth.user.username} #${round}): unread notif count (${curUnread}) === ${ent.expectedUnreadNotifCount}`);
      }

      const archivedContactIds = contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort();
      const archivedTxIds = txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort();
      const archContactSet = new Set(archivedContactIds);
      for (const acId of ent.expectedArchivedContactIds || []) {
        assert(archContactSet.has(String(acId)), `${phaseLabel} (${auth.user.username} #${round}): archived contact ${acId} stayed archived`);
      }
      if (typeof ent.expectedArchivedContactCount === 'number') {
        assert(archivedContactIds.length === ent.expectedArchivedContactCount, `${phaseLabel} (${auth.user.username} #${round}): archived contact count (${archivedContactIds.length}) === ${ent.expectedArchivedContactCount}`);
      }

      const frSet = new Set(friendInfo.friends);
      for (const reqFr of ent.expectedPresentFriendUsernames || []) {
        assert(frSet.has(String(reqFr).toLowerCase()), `${phaseLabel} (${auth.user.username} #${round}): friend @${reqFr} present`);
      }
      for (const absFr of ent.absentFriendUsernames || []) {
        assert(!frSet.has(String(absFr).toLowerCase()), `${phaseLabel} (${auth.user.username} #${round}): unfriended @${absFr} absent`);
      }

      const snap = {
        walletCash: bal.walletCash,
        owedToYou: bal.owedToYou,
        youOwe: bal.youOwe,
        perPersonNet: contacts
          .filter((c) => c && !c.isArchived)
          .map((c) => `${String(c.username || c.name || '').replace(/^@+/, '').toLowerCase()}:${round2(Number(c.netBalanceUSD || 0))}`)
          .sort(),
        txStates: txs
          .map((t) => `${t.id}:${round2(Number(t.remainingAmount ?? Math.abs(t.originalAmount ?? t.signedAmount ?? 0)))}:${Boolean(t.settled)}:${String(t.status || '')}:${String(t.dueDate || '')}:${Boolean(t.isArchived)}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`)
          .sort(),
        archivedContactIds,
        archivedTxIds,
        friendsSnapshot: friendInfo,
        notifIds: notifs.map((n) => String(n.id)).sort(),
        unreadNotifCount: notifs.filter((n) => !n.read && !n.isRead).length,
      };
      const prev = baselines.get(auth.user.username);
      if (!prev) {
        baselines.set(auth.user.username, snap);
      } else {
        assert(Math.abs(snap.walletCash - prev.walletCash) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): wallet no oscillation (${snap.walletCash} === ${prev.walletCash})`);
        assert(Math.abs(snap.owedToYou - prev.owedToYou) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): owedToYou no oscillation (${snap.owedToYou} === ${prev.owedToYou})`);
        assert(Math.abs(snap.youOwe - prev.youOwe) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): youOwe no oscillation (${snap.youOwe} === ${prev.youOwe})`);
        assert(JSON.stringify(snap.perPersonNet) === JSON.stringify(prev.perPersonNet), `${phaseLabel} (${auth.user.username} #${round}): perPersonNet no oscillation`);
        assert(JSON.stringify(snap.txStates) === JSON.stringify(prev.txStates), `${phaseLabel} (${auth.user.username} #${round}): txStates (count/remaining/settled/status/dueDate/pending) no oscillation`);
        assert(JSON.stringify(snap.archivedContactIds) === JSON.stringify(prev.archivedContactIds), `${phaseLabel} (${auth.user.username} #${round}): archivedContactIds no oscillation`);
        assert(JSON.stringify(snap.archivedTxIds) === JSON.stringify(prev.archivedTxIds), `${phaseLabel} (${auth.user.username} #${round}): archivedTxIds no oscillation`);
        assert(JSON.stringify(snap.friendsSnapshot) === JSON.stringify(prev.friendsSnapshot), `${phaseLabel} (${auth.user.username} #${round}): friends/requests no oscillation`);
        assert(JSON.stringify(snap.notifIds) === JSON.stringify(prev.notifIds), `${phaseLabel} (${auth.user.username} #${round}): notifications no disappearance/oscillation`);
        assert(snap.unreadNotifCount === prev.unreadNotifCount, `${phaseLabel} (${auth.user.username} #${round}): unread notification count stable`);
      }
      if (verifyFn) {
        await verifyFn(round, bal, srv, notifs, friendInfo);
      }
    }
  }
  console.log(greenText(`✅ [PW-BILATERAL 15s STABILITY (${STABILITY_ROUNDS}x2.5s) PASS]: ${phaseLabel}`));
}

async function selectQuickInputType(form, optionLabel) {
  await form.locator('button[aria-haspopup="listbox"]').first().click();
  await form.locator('[role="listbox"]').getByRole('option', { name: optionLabel, exact: true }).click();
}

async function createBilateralTxViaUI(page, spec) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  if (spec.kind === 'EXPENSE_REQ' || spec.kind === 'INCOME_REQ') {
    await selectQuickInputType(form, spec.kind === 'INCOME_REQ' ? 'عوائد' : 'مصاريف');
    await form.getByRole('button', { name: spec.kind === 'INCOME_REQ' ? /طلب عائد من صديق/ : /طلب سداد المصروف/ }).click();
    if (spec.dated) {
      if (spec.dueInput) {
        await form.locator('input[type="datetime-local"]').first().fill(spec.dueInput);
      } else {
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
      }
    } else {
      await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
    }
  } else {
    await selectQuickInputType(form, spec.flow === 'BORROW' ? 'دين عليك' : 'دين لك');
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
    if (spec.dated) {
      if (spec.dueInput) {
        await form.locator('input[type="datetime-local"]').first().fill(spec.dueInput);
      } else {
        await form.getByRole('button', { name: '+أسبوع', exact: true }).click();
      }
    } else {
      await form.getByRole('button', { name: 'بدون أجل', exact: true }).click();
    }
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
    await form.getByRole('button', { name: /سعر الصرف وقت السداد الفعلي/ }).click();
  } else if (spec.ratePolicy === 'FIXED_AT_CREATION') {
    await form.getByRole('button', { name: /تثبيت المقابل بسعر اليوم/ }).click();
  }
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
  await page.waitForTimeout(180);
}

async function ensureFeedCardExpanded(page, noteText) {
  await clickDesktopTab(page, /سجل المعاملات/);
  const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
  await card.waitFor({ state: 'visible', timeout: 10000 });
  const btn = card.getByRole('button', { name: /طلب تعديل المعاملة|تأكيد السداد|طلب تأكيد السداد|تمديد المهلة|طلب تمديد المهلة|تنازل|تذكير/ }).first();
  if ((await btn.count()) === 0) {
    await card.locator('> div').first().click();
    await btn.waitFor({ state: 'visible', timeout: 6000 });
  }
  return card;
}

async function deleteRejectedTxViaUI(page, noteText, label) {
  await clickDesktopTab(page, /سجل المعاملات/);
  const card = page.locator('div.rounded-2xl', { hasText: noteText }).first();
  await card.waitFor({ state: 'visible', timeout: 10000 });
  if ((await card.getByRole('button', { name: 'حذف المعاملة' }).count()) === 0) {
    await card.locator('> div').first().click();
  }
  const delBtn = card.getByRole('button', { name: 'حذف المعاملة' }).first();
  await delBtn.waitFor({ state: 'visible', timeout: 8000 });
  assert(!(await delBtn.isDisabled()), `${label}: UI delete button MUST be enabled on cancelled/rejected tx ${noteText}`);
  await delBtn.click();
  const confirmBtn = page.getByRole('button', { name: /نعم، احذفها نهائي|نعم، احذف المعاملة/ }).first();
  await confirmBtn.waitFor({ state: 'visible', timeout: 6000 });
  await triggerAndWaitApi(page, '/api/transactions/delete-direct', () => confirmBtn.click());
  await page.waitForTimeout(150);
}

async function runPlaywrightBilateralFriendsSuite() {
  const { spawnedChild } = await ensureTestEnabledServer();
  const browser = await chromium.launch({
    headless: true,
    ...(CHROMIUM_EXECUTABLE ? { executablePath: CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const tag = 'bifu';
    const uid = nextUid(tag);
    console.log(boldGreenText(`\n▶ Launching Bilateral Friends Online Network Browser E2E (${uid})`));

    // Register & verify multi-friend network: Owner + F1 (live browser), F2, F3, F4, RejPeer, CancelFrPeer
    const owner = await registerVerifyAndLogin(`${uid}_own`, `${uid}_own@fairshare-test.org`, TEST_PASSWORD, 'Owner Net');
    const f1 = await registerVerifyAndLogin(`${uid}_f1`, `${uid}_f1@fairshare-test.org`, TEST_PASSWORD, 'Friend One');
    const f2 = await registerVerifyAndLogin(`${uid}_f2`, `${uid}_f2@fairshare-test.org`, TEST_PASSWORD, 'Friend Two');
    const f3 = await registerVerifyAndLogin(`${uid}_f3`, `${uid}_f3@fairshare-test.org`, TEST_PASSWORD, 'Friend Three');
    const f4 = await registerVerifyAndLogin(`${uid}_f4`, `${uid}_f4@fairshare-test.org`, TEST_PASSWORD, 'Friend Four');
    const rejPeer = await registerVerifyAndLogin(`${uid}_rej`, `${uid}_rej@fairshare-test.org`, TEST_PASSWORD, 'Reject Peer');
    const cancelFrPeer = await registerVerifyAndLogin(`${uid}_cfr`, `${uid}_cfr@fairshare-test.org`, TEST_PASSWORD, 'Cancel Friend Req Peer');

    await Promise.all([
      seedWalletCash(owner, 30_000),
      seedWalletCash(f1, 20_000),
      seedWalletCash(f2, 15_000),
      seedWalletCash(f3, 15_000),
      seedWalletCash(f4, 10_000),
      seedWalletCash(rejPeer, 5_000),
      seedWalletCash(cancelFrPeer, 5_000),
    ]);

    // Connect F2, F3 & F4 via API (+ F1 <-> F3 so F1 can test 4 of the 8 cancel types), while F1, CancelFrPeer & RejPeer are handled through REAL UI!
    await makeFriendsApi(owner, f2);
    await makeFriendsApi(owner, f3);
    await makeFriendsApi(owner, f4);
    await makeFriendsApi(f1, f3);

    const ownerSess = await openAuthenticatedOnlinePage(browser, owner, 'Owner');
    const f1Sess = await openAuthenticatedOnlinePage(browser, f1, 'Friend1');

    try {
      const ownPage = ownerSess.page;
      const f1Page = f1Sess.page;

      // =========================================================================
      // PHASE 1: Real UI Friend Requests (Send, No-Sender-Cancel Invariant, Reject, Accept, Notification Check) + 15s Stability
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 1: UI Friend Requests (Send, No-Sender-Cancel, Reject, Accept) + Notification Routing + 15s Stability'));
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      await ownPage.getByRole('button', { name: /إرسال طلب/ }).click();

      const frInput = ownPage.getByPlaceholder('username');

      // 1a. Send friend request to cancelFrPeer and verify UI exposes NO outgoing cancel button & sender API CANCEL returns 403
      await frInput.fill(cancelFrPeer.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      await ownPage.waitForTimeout(200);
      assert((await ownPage.getByRole('button', { name: 'إلغاء الطلب' }).count()) === 0, 'FriendRequestsModal must NOT expose an outgoing cancel button');
      assert((await ownPage.getByRole('button', { name: /المرسلة/ }).count()) === 0, 'FriendRequestsModal must NOT expose a Sent tab');
      const cancelFrList = await apiReq(`/api/friends/requests?username=${encodeURIComponent(cancelFrPeer.user.username)}&userId=${encodeURIComponent(cancelFrPeer.user.id)}`, 'GET', null, { token: cancelFrPeer.token });
      const pendingToCancelFr = (cancelFrList.body?.incoming || []).find((r) => r && r.status === 'PENDING' && String(r.senderUsername || '').toLowerCase() === owner.user.username.toLowerCase());
      assert(Boolean(pendingToCancelFr?.id), 'Pending friend request delivered to cancelFrPeer incoming');
      const senderCancelAttempt = await apiReq('/api/friends/respond', 'POST', {
        requestId: pendingToCancelFr.id, action: 'CANCEL', username: owner.user.username, userId: owner.user.id,
      }, { token: owner.token });
      assert(senderCancelAttempt.status === 403, `Sender CANCEL on friend request must be rejected with 403 (got ${senderCancelAttempt.status})`);
      const cancelFrInfoAfter = await getServerFriends(cancelFrPeer);
      assert(cancelFrInfoAfter.incoming.includes(String(pendingToCancelFr.id)) && !cancelFrInfoAfter.friends.includes(String(owner.user.username || '').replace(/^@+/, '').toLowerCase()), 'Pending friend request remains intact in cancelFrPeer incoming and not accepted');

      // 1b. Send friend request to RejectPeer & reject from RejectPeer API
      await frInput.fill(rejPeer.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      const rejList = await apiReq(`/api/friends/requests?username=${encodeURIComponent(rejPeer.user.username)}&userId=${encodeURIComponent(rejPeer.user.id)}`, 'GET', null, { token: rejPeer.token });
      const rejReqItem = (rejList.body?.incoming || []).find((r) => String(r.senderUsername || '').toLowerCase() === owner.user.username.toLowerCase());
      assert(Boolean(rejReqItem?.id), 'RejectPeer received incoming friend request');
      await apiReq('/api/friends/respond', 'POST', { requestId: rejReqItem.id, action: 'REJECT', username: rejPeer.user.username, userId: rejPeer.user.id }, { token: rejPeer.token });

      // 1c. Send friend request to F1 via UI
      await frInput.fill(f1.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      await ownPage.keyboard.press('Escape');
      await ownPage.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      // Verify F1 receives incoming request & notification BEFORE accepting
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const [ownNotifsBeforeAcc, f1NotifsBeforeAcc] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      assert(f1NotifsBeforeAcc.some((n) => n.type === 'FRIEND_REQUEST_RECEIVED'), 'F1 received incoming friend request notification');
      assert(!ownNotifsBeforeAcc.some((n) => n.type === 'FRIEND_REQUEST_RECEIVED'), 'Owner did NOT receive incoming friend request notification sent by Owner');

      await clickDesktopTab(f1Page, /الأشخاص والأرصدة/);
      await f1Page.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      const acceptFrBtn = f1Page.getByRole('button', { name: 'قبول الصداقة' }).first();
      await acceptFrBtn.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/friends/respond', () => acceptFrBtn.click());
      await f1Page.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      const f1AccIdsBefore = new Set(f1NotifsBeforeAcc.filter((n) => n.type === 'FRIEND_REQUEST_ACCEPTED').map((n) => String(n.id)));
      const [ownNotifsP1, f1NotifsP1] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      const f1UserLower = f1.user.username.toLowerCase();
      const ownUserLower = owner.user.username.toLowerCase();
      assert(
        ownNotifsP1.some((n) => n.type === 'FRIEND_REQUEST_ACCEPTED' && (String(n.meta?.counterUsername || '').toLowerCase() === f1UserLower || String(n.message || '').toLowerCase().includes(f1UserLower))),
        'Owner received FRIEND_REQUEST_ACCEPTED notification'
      );
      assert(
        !f1NotifsP1.some((n) => n.type === 'FRIEND_REQUEST_ACCEPTED' && (!f1AccIdsBefore.has(String(n.id)) || String(n.meta?.counterUsername || '').toLowerCase() === ownUserLower || String(n.message || '').toLowerCase().includes(ownUserLower))),
        'F1 did NOT receive acceptance notification meant for Owner'
      );

      const [p1OwnSrv, p1F1Srv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      await verifyDualBrowsersStability15s('Phase 1 (Friends Network Established)', [
        {
          page: ownPage,
          auth: owner,
          expectedPresentFriendUsernames: [f1.user.username, f2.user.username, f3.user.username, f4.user.username],
          absentFriendUsernames: [rejPeer.user.username, cancelFrPeer.user.username],
          staleBackupAttempt: {
            walletCash: 11111,
            contacts: (p1OwnSrv.body?.contacts || []).slice(0, 1),
            transactions: [],
          },
          verifyFn: async (_r, bal, srv) => {
            assert(Math.abs(bal.walletCash - 30000) <= 0.05, 'Owner Phase1 wallet=30000');
            const contacts = srv.body?.contacts || [];
            assert(contacts.some((c) => String(c.username || c.name).includes(f1.user.username)), 'Owner has F1');
            assert(contacts.some((c) => String(c.username || c.name).includes(f2.user.username)), 'Owner has F2');
            assert(contacts.some((c) => String(c.username || c.name).includes(f3.user.username)), 'Owner has F3');
            assert(!contacts.some((c) => String(c.username || c.name).includes(rejPeer.user.username)), 'Owner does NOT have RejPeer');
            assert(!contacts.some((c) => String(c.username || c.name).includes(cancelFrPeer.user.username)), 'Owner does NOT have CancelFrPeer');
          },
        },
        {
          page: f1Page,
          auth: f1,
          expectedPresentFriendUsernames: [owner.user.username, f3.user.username],
          staleBackupAttempt: {
            walletCash: 22222,
            contacts: (p1F1Srv.body?.contacts || []).slice(0, 1),
            transactions: [],
          },
          verifyFn: async (_r, bal, srv) => {
            assert(Math.abs(bal.walletCash - 20000) <= 0.05, 'F1 Phase1 wallet=20000');
            assert((srv.body?.contacts || []).some((c) => String(c.username || c.name).includes(owner.user.username)), 'F1 has Owner');
          },
        },
      ]);

      // =========================================================================
      // PHASE 2: ALL 8 Literal Bilateral Cancel + Delete -> ALL 8 Literal Bilateral Confirmed + UI/API 403 Delete Lock
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 2: All 8 Literal Bilateral Cancellations/Deletions + All 8 Confirmed + EUR FX + Delete Lock + 15s Stability'));

      // 2a. Send ALL 8 literal bilateral pending types (4 Owner -> F4, 4 F1 -> F3), cancel all 8 via UI, delete mirror copies, verify 15s stability
      const ownCancSpecs = [
        { kind: 'DEBT', flow: 'LEND', dated: false, peer: f4, note: `${uid}_Canc8_LendU` },
        { kind: 'DEBT', flow: 'LEND', dated: true, peer: f4, note: `${uid}_Canc8_LendD` },
        { kind: 'DEBT', flow: 'BORROW', dated: false, peer: f4, note: `${uid}_Canc8_BorU` },
        { kind: 'DEBT', flow: 'BORROW', dated: true, peer: f4, note: `${uid}_Canc8_BorD` },
      ];
      const f1CancSpecs = [
        { kind: 'EXPENSE_REQ', dated: false, peer: f3, note: `${uid}_Canc8_ExpU` },
        { kind: 'EXPENSE_REQ', dated: true, peer: f3, note: `${uid}_Canc8_ExpD` },
        { kind: 'INCOME_REQ', dated: false, peer: f3, note: `${uid}_Canc8_IncU` },
        { kind: 'INCOME_REQ', dated: true, peer: f3, note: `${uid}_Canc8_IncD` },
      ];
      for (const cs of ownCancSpecs) {
        await createBilateralTxViaUI(ownPage, { ...cs, friendUsername: cs.peer.user.username, amount: '10' });
      }
      for (const cs of f1CancSpecs) {
        await createBilateralTxViaUI(f1Page, { ...cs, friendUsername: cs.peer.user.username, amount: '10' });
      }
      const [preCancOwnSrv, preCancF1Srv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      const ownCancIds = ownCancSpecs.map((cs) => {
        const found = (preCancOwnSrv.body?.transactions || []).find((t) => String(t.note || '') === cs.note);
        assert(Boolean(found?.id), `Found pending tx id for ${cs.note}`);
        return { id: found.id, peer: cs.peer, note: cs.note };
      });
      const f1CancIds = f1CancSpecs.map((cs) => {
        const found = (preCancF1Srv.body?.transactions || []).find((t) => String(t.note || '') === cs.note);
        assert(Boolean(found?.id), `Found pending tx id for ${cs.note}`);
        return { id: found.id, peer: cs.peer, note: cs.note };
      });

      await clickDesktopTab(ownPage, /سجل المعاملات/);
      for (const cs of ownCancSpecs) {
        const cancBanner = ownPage.locator('main div.rounded-2xl', { hasText: cs.note }).first();
        await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
        await confirmCancelTransactionModal(ownPage, cancBanner.getByRole('button', { name: 'إلغاء الطلب' }));
        await ownPage.waitForTimeout(100);
      }
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      for (const cs of f1CancSpecs) {
        const cancBanner = f1Page.locator('main div.rounded-2xl', { hasText: cs.note }).first();
        await cancBanner.waitFor({ state: 'visible', timeout: 8000 });
        await confirmCancelTransactionModal(f1Page, cancBanner.getByRole('button', { name: 'إلغاء الطلب' }));
        await f1Page.waitForTimeout(100);
      }

      // Verify senders ALSO retain their cancelled REJECTED copies with canceledBy until explicitly deleted, then delete sender copies via REAL UI clicks & peer mirrors via API (200 OK)
      const [postCancOwnSrv, postCancF1Srv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      for (const item of ownCancIds) {
        const ownCopy = (postCancOwnSrv.body?.transactions || []).find((t) => t.id === item.id);
        assert(Boolean(ownCopy) && ownCopy.status === 'REJECTED', `Owner kept cancelled copy ${item.note} as REJECTED`);
        await deleteRejectedTxViaUI(ownPage, item.note, `Owner Phase2A ${item.note}`);
      }
      for (const item of f1CancIds) {
        const f1Copy = (postCancF1Srv.body?.transactions || []).find((t) => t.id === item.id);
        assert(Boolean(f1Copy) && f1Copy.status === 'REJECTED', `F1 kept cancelled copy ${item.note} as REJECTED`);
        await deleteRejectedTxViaUI(f1Page, item.note, `F1 Phase2A ${item.note}`);
      }
      for (const item of [...ownCancIds, ...f1CancIds]) {
        const peerSrv = await restoreLedger(item.peer);
        const mirrorTx = (peerSrv.body?.transactions || []).find((t) => t.id === item.id || t.originalTxId === item.id);
        if (mirrorTx) {
          assert(mirrorTx.status === 'REJECTED' || mirrorTx.status === 'CANCELLED', `Peer copy of ${item.note} marked ${mirrorTx.status}`);
          const dRes = await apiReq('/api/transactions/delete-direct', 'POST', {
            userId: item.peer.user.id, accountId: item.peer.user.id, username: item.peer.user.username, transactionId: mirrorTx.id,
          }, { token: item.peer.token });
          assert(dRes.status === 200, `Peer deleted cancelled/rejected mirror ${mirrorTx.id} (status=200)`);
        }
      }

      await verifyDualBrowsersStability15s('Phase 2A (All 8 Literal Cancelled & Deleted Cleanly)', [
        {
          page: ownPage,
          auth: owner,
          absentTxIds: ownCancIds.map((x) => x.id),
          staleBackupAttempt: {
            walletCash: 29960,
            contacts: preCancOwnSrv.body?.contacts || [],
            transactions: preCancOwnSrv.body?.transactions || [],
          },
          verifyFn: async (round, bal) => {
            assert(Math.abs(bal.walletCash - 30000) <= 0.05, `Owner Phase2A #${round} wallet=30000 after cancels`);
            const f4Srv = await restoreLedger(f4);
            assert((f4Srv.body?.transactions || []).length === 0, `F4 #${round}: all 4 cancelled/deleted mirrors stayed absent`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          absentTxIds: f1CancIds.map((x) => x.id),
          staleBackupAttempt: {
            walletCash: 19960,
            contacts: preCancF1Srv.body?.contacts || [],
            transactions: preCancF1Srv.body?.transactions || [],
          },
          verifyFn: async (round, bal) => {
            assert(Math.abs(bal.walletCash - 20000) <= 0.05, `F1 Phase2A #${round} wallet=20000 after cancels`);
            const f3Srv = await restoreLedger(f3);
            assert((f3Srv.body?.transactions || []).length === 0, `F3 #${round}: all 4 cancelled/deleted mirrors stayed absent`);
          },
        },
      ]);

      const mainDebtNote = `${uid}_MainLend`;
      const datedDebtNote = `${uid}_DatedLend`;
      const borNote = `${uid}_Borrow30`;
      const waiveFullNote = `${uid}_WaiveFull25`;
      const expNote = `${uid}_ExpReq15`;
      const incNote = `${uid}_IncReq10`;
      const rejTxNote = `${uid}_RejectTx55`;
      const eurDebtNote = `${uid}_EurLend46`;
      const datedExpNote = `${uid}_DatedExp20`;
      const f2BorDatedNote = `${uid}_F2_BorDated15`;
      const f3IncDatedNote = `${uid}_F3_IncDated12`;

      // Create rejTxNote on F1 -> Owner and have Owner REJECT it via UI (saves Owner txWrite slot & tests UI reject on ownPage)
      await createBilateralTxViaUI(f1Page, { kind: 'DEBT', flow: 'LEND', friendUsername: owner.user.username, amount: '55', note: rejTxNote });
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownRejCard = ownPage.locator('main div.rounded-2xl', { hasText: rejTxNote }).first();
      await ownRejCard.waitFor({ state: 'visible', timeout: 8000 });
      await ownRejCard.getByRole('button', { name: 'رفض', exact: true }).click();
      await confirmVerificationModal(ownPage, 'REJECT');

      // Delete the REJECTED copy on BOTH Owner and F1 via REAL UI clicks (Rule 3) and assert!
      const [ownAfterRejSrv, f1AfterRejSrv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      const ownRejRec = (ownAfterRejSrv.body?.transactions || []).find((t) => String(t.note || '').includes(rejTxNote));
      const f1RejRec = (f1AfterRejSrv.body?.transactions || []).find((t) => String(t.note || '').includes(rejTxNote));
      assert(Boolean(ownRejRec?.id) && Boolean(f1RejRec?.id), 'Located rejected bilateral tx copies on both Owner and F1');
      await deleteRejectedTxViaUI(ownPage, rejTxNote, 'Owner Phase2B Rejected');
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await deleteRejectedTxViaUI(f1Page, rejTxNote, 'F1 Phase2B Rejected');

      // Create mainDebtNote and edit pending 3x (>2 edits!) via PendingOnlineBanner on ownPage (100 -> 110 -> 120 -> 125)
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '100', note: mainDebtNote });
      for (const nextAmt of ['110', '120', '125']) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const pendingCard = ownPage.locator('main div.rounded-2xl', { hasText: mainDebtNote }).first();
        await pendingCard.waitFor({ state: 'visible', timeout: 8000 });
        await pendingCard.getByRole('button', { name: 'تعديل' }).click();
        const modal = ownPage.locator('div.fixed.inset-0').last();
        await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill(nextAmt);
        await triggerAndWaitApi(ownPage, '/api/transactions/edit-pending', () => modal.locator('button[type="submit"]').click());
        await ownPage.waitForTimeout(180);
      }

      // Create remaining Owner -> F1 forms (total 7 requests <= MAX_DAILY_ONLINE_REQUESTS_PER_PEER=7)
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '80', dated: true, note: datedDebtNote });
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', friendUsername: f1.user.username, amount: '30', ratePolicy: 'FLOATING_MARKET_RATE', note: borNote });
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '25', note: waiveFullNote });
      await createBilateralTxViaUI(ownPage, { kind: 'EXPENSE_REQ', friendUsername: f1.user.username, amount: '15', note: expNote });
      await createBilateralTxViaUI(ownPage, { kind: 'INCOME_REQ', friendUsername: f1.user.username, amount: '10', note: incNote });

      // Complete ALL 8 literal confirmed bilateral types via UI using F2 (Borrow Dated 15) & F3 (Income Request Dated 12)!
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', dated: true, friendUsername: f2.user.username, amount: '15', note: f2BorDatedNote });
      await createBilateralTxViaUI(ownPage, { kind: 'INCOME_REQ', dated: true, friendUsername: f3.user.username, amount: '12', note: f3IncDatedNote });

      // F1 -> Owner via F1 UI: Multi-currency EUR debt (46 EUR FX FIXED_AT_CREATION) + Dated Expense Request (20 USD)
      await createBilateralTxViaUI(f1Page, { kind: 'DEBT', flow: 'LEND', friendUsername: owner.user.username, currency: 'EUR', ratePolicy: 'FIXED_AT_CREATION', amount: '46', note: eurDebtNote });
      await createBilateralTxViaUI(f1Page, { kind: 'EXPENSE_REQ', friendUsername: owner.user.username, amount: '20', dated: true, note: datedExpNote });

      // Multi-friend isolation: Owner <-> F2 (+200 lend), Owner <-> F3 (-50 borrow) confirmed via API, plus F2 confirms f2BorDatedNote & F3 confirms f3IncDatedNote
      const f2TxId = `tx_pw_f2_${uid}`;
      const f3TxId = `tx_pw_f3_${uid}`;
      await apiReq('/api/transactions/create-online', 'POST', {
        senderUserId: owner.user.id, senderUsername: owner.user.username, senderName: owner.user.name, targetUsername: f2.user.username,
        transaction: { id: f2TxId, contactName: `@${f2.user.username}`, signedAmount: -200, originalAmount: 200, remainingAmount: 200, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'YOU_PAID_THEM', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_F2_Lend200` },
      }, { token: owner.token, bypassCooldown: true });
      await apiReq('/api/transactions/respond-online', 'POST', { responderUsername: f2.user.username, senderUsername: owner.user.username, actionType: 'CONFIRM', transactionId: f2TxId }, { token: f2.token });

      await apiReq('/api/transactions/create-online', 'POST', {
        senderUserId: owner.user.id, senderUsername: owner.user.username, senderName: owner.user.name, targetUsername: f3.user.username,
        transaction: { id: f3TxId, contactName: `@${f3.user.username}`, signedAmount: 50, originalAmount: 50, remainingAmount: 50, originalCurrency: 'USD', category: 'Loan & Repayment', flowType: 'THEY_GAVE_YOU', mode: 'ONLINE', status: 'PENDING_APPROVAL', date: new Date().toISOString(), note: `${uid}_F3_Bor50` },
      }, { token: owner.token, bypassCooldown: true });
      await apiReq('/api/transactions/respond-online', 'POST', { responderUsername: f3.user.username, senderUsername: owner.user.username, actionType: 'CONFIRM', transactionId: f3TxId }, { token: f3.token });

      const f2PreSrv = await restoreLedger(f2);
      const f2BorTx = (f2PreSrv.body?.transactions || []).find((t) => String(t.note || '').includes(f2BorDatedNote));
      assert(Boolean(f2BorTx?.id), 'F2 received Borrow Dated pending tx');
      await apiReq('/api/transactions/respond-online', 'POST', { responderUsername: f2.user.username, senderUsername: owner.user.username, actionType: 'CONFIRM', transactionId: f2BorTx.originalTxId || f2BorTx.id }, { token: f2.token });

      const f3PreSrv = await restoreLedger(f3);
      const f3IncTx = (f3PreSrv.body?.transactions || []).find((t) => String(t.note || '').includes(f3IncDatedNote));
      assert(Boolean(f3IncTx?.id), 'F3 received Income Request Dated pending tx');
      await apiReq('/api/transactions/respond-online', 'POST', { responderUsername: f3.user.username, senderUsername: owner.user.username, actionType: 'CONFIRM', transactionId: f3IncTx.originalTxId || f3IncTx.id }, { token: f3.token });

      // F1 reloads and confirms all 6 pending transactions from Owner via UI PendingOnlineBanner!
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      for (const noteTxt of [mainDebtNote, datedDebtNote, borNote, waiveFullNote]) {
        const c = f1Page.locator('main div.rounded-2xl', { hasText: noteTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        await c.getByRole('button', { name: 'قبول', exact: true }).click();
        await confirmVerificationModal(f1Page, 'CONFIRM');
        await f1Page.waitForTimeout(140);
      }
      for (const noteTxt of [expNote, incNote]) {
        const c = f1Page.locator('main div.rounded-2xl', { hasText: noteTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        await c.getByRole('button', { name: 'قبول', exact: true }).click();
        await confirmVerificationModal(f1Page, 'CONFIRM');
        await f1Page.waitForTimeout(140);
      }

      // Owner reloads and confirms EUR debt + Dated Expense Request from F1 via UI!
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownEurCard = ownPage.locator('main div.rounded-2xl', { hasText: eurDebtNote }).first();
      await ownEurCard.waitFor({ state: 'visible', timeout: 8000 });
      await ownEurCard.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');
      await ownPage.waitForTimeout(140);

      const ownDatedExpCard = ownPage.locator('main div.rounded-2xl', { hasText: datedExpNote }).first();
      await ownDatedExpCard.waitFor({ state: 'visible', timeout: 8000 });
      await ownDatedExpCard.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');
      await ownPage.waitForTimeout(160);

      // Verify Rule 3 deletion lock (403 API on BOTH sides + UI disabled Delete button on BOTH browsers) across ALL 8 confirmed literal types!
      const p2OwnerSrv = await restoreLedger(owner);
      const p2F1Srv = await restoreLedger(f1);
      const eurTxRec = (p2OwnerSrv.body?.transactions || []).find((t) => String(t.note || '').includes(eurDebtNote));
      assert(Boolean(eurTxRec) && eurTxRec.originalCurrency === 'EUR' && eurTxRec.status === 'CONFIRMED', 'Confirmed 46 EUR debt found on Owner ledger');
      const eurUsd = round2(Math.abs(Number(eurTxRec.signedAmount || 50)));

      for (const [labelPeer, peerObj] of [['F1', f1], ['F2', f2], ['F3', f3]]) {
        const peerSnap = labelPeer === 'F1' ? p2F1Srv : await restoreLedger(peerObj);
        const confirmedOwnNotes = labelPeer === 'F1'
          ? [mainDebtNote, datedDebtNote, borNote, waiveFullNote, expNote, incNote, eurDebtNote, datedExpNote]
          : labelPeer === 'F2'
            ? [f2BorDatedNote]
            : [f3IncDatedNote];
        for (const nTxt of confirmedOwnNotes) {
          const oTx = (p2OwnerSrv.body?.transactions || []).find((t) => String(t.note || '').includes(nTxt));
          const pTx = (peerSnap.body?.transactions || []).find((t) => String(t.note || '').includes(nTxt));
          assert(Boolean(oTx?.id) && Boolean(pTx?.id), `Confirmed ${nTxt} exists on Owner and ${labelPeer}`);
          const oDel = await apiReq('/api/transactions/delete-direct', 'POST', { userId: owner.user.id, accountId: owner.user.id, username: owner.user.username, transactionId: oTx.id }, { token: owner.token });
          const pDel = await apiReq('/api/transactions/delete-direct', 'POST', { userId: peerObj.user.id, accountId: peerObj.user.id, username: peerObj.user.username, transactionId: pTx.id }, { token: peerObj.token });
          assert(oDel.status === 403 && pDel.status === 403, `Confirmed bilateral ${nTxt} delete locked (403) on BOTH Owner and ${labelPeer}`);
        }
      }

      // Check UI disabled Delete button across confirmed types on BOTH ownPage and f1Page
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      for (const uiNote of [mainDebtNote, datedDebtNote, borNote, waiveFullNote, eurDebtNote, expNote, incNote, f2BorDatedNote, f3IncDatedNote, datedExpNote]) {
        const card = ownPage.locator('div.rounded-2xl', { hasText: uiNote }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
          await card.locator('> div').first().click();
        }
        const delBtn = card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
        assert(await delBtn.isDisabled(), `Owner UI delete button disabled on confirmed bilateral tx ${uiNote}`);
      }
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      for (const uiNote of [mainDebtNote, datedDebtNote, borNote, waiveFullNote, eurDebtNote, expNote, incNote, datedExpNote]) {
        const card = f1Page.locator('div.rounded-2xl', { hasText: uiNote }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
          await card.locator('> div').first().click();
        }
        const delBtn = card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
        assert(await delBtn.isDisabled(), `F1 UI delete button disabled on confirmed bilateral mirror ${uiNote}`);
      }

      // Also verify UI disabled Delete button in real browser pages for F2 and F3!
      for (const [peerLabel, peerAuth, peerNotes] of [
        ['Friend2', f2, [f2BorDatedNote]],
        ['Friend3', f3, [f3IncDatedNote]],
      ]) {
        const peerSess = await openAuthenticatedOnlinePage(browser, peerAuth, peerLabel);
        try {
          await clickDesktopTab(peerSess.page, /سجل المعاملات/);
          for (const uiNote of peerNotes) {
            const card = peerSess.page.locator('div.rounded-2xl', { hasText: uiNote }).first();
            await card.waitFor({ state: 'visible', timeout: 8000 });
            if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
              await card.locator('> div').first().click();
            }
            const delBtn = card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first();
            assert(await delBtn.isDisabled(), `${peerLabel} UI delete button disabled on confirmed bilateral mirror ${uiNote}`);
          }
        } finally {
          await peerSess.context.close().catch(() => {});
        }
      }

      const datedTxMapOwn = {};
      for (const dNote of [datedDebtNote, datedExpNote, f2BorDatedNote, f3IncDatedNote]) {
        const dTx = (p2OwnerSrv.body?.transactions || []).find((t) => String(t.note || '').includes(dNote));
        if (dTx?.id && dTx?.dueDate) datedTxMapOwn[dTx.id] = dTx.dueDate;
      }
      const datedTxMapF1 = {};
      for (const dNote of [datedDebtNote, datedExpNote]) {
        const dTx = (p2F1Srv.body?.transactions || []).find((t) => String(t.note || '').includes(dNote));
        if (dTx?.id && dTx?.dueDate) datedTxMapF1[dTx.id] = dTx.dueDate;
      }

      // Expected balances after Phase 2:
      // Owner cash: 30000 - 125 - 80 + 30 - 25 - 15 + 10 + eurUsd - 200 + 50 + 15 (f2BorDated) = 29660 + eurUsd
      // Owner owedToYou: 125 + 80 + 25 + 20 (datedExp) + 200 (F2) + 12 (f3IncDated) = 462
      // Owner youOwe: 30 + eurUsd + 50 (F3) + 15 (f2BorDated) = 95 + eurUsd
      // F1 cash: 20000 + 125 + 80 - 30 + 25 + 15 - 10 - eurUsd = 20205 - eurUsd
      // F1 owedToYou: 30 + eurUsd; F1 youOwe: 125 + 80 + 25 + 20 = 250
      const p2OwnCashExp = round2(29660 + eurUsd);
      const p2OwnOwedExp = 462;
      const p2OwnIoweExp = round2(95 + eurUsd);
      const p2F1CashExp = round2(20205 - eurUsd);
      const p2F1OwedExp = round2(30 + eurUsd);
      const p2F1IoweExp = 250;

      await verifyDualBrowsersStability15s('Phase 2B (All 8 Literal Confirmed + EUR FX + 3x Edit + Delete Lock)', [
        {
          page: ownPage,
          auth: owner,
          expectedDueDates: datedTxMapOwn,
          absentTxIds: [...ownCancIds.map((x) => x.id), ...(ownRejRec?.id ? [ownRejRec.id] : [])],
          staleBackupAttempt: {
            walletCash: 30000,
            contacts: p2OwnerSrv.body?.contacts || [],
            transactions: ownRejRec ? [ownRejRec] : [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p2OwnCashExp) <= 0.1, `Owner Phase2B wallet=${bal.walletCash} === ${p2OwnCashExp}`);
            assert(Math.abs(bal.owedToYou - p2OwnOwedExp) <= 0.1, `Owner Phase2B owed=${bal.owedToYou} === ${p2OwnOwedExp}`);
            assert(Math.abs(bal.youOwe - p2OwnIoweExp) <= 0.1, `Owner Phase2B iOwe=${bal.youOwe} === ${p2OwnIoweExp}`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          expectedDueDates: datedTxMapF1,
          absentTxIds: [...f1CancIds.map((x) => x.id), ...(f1RejRec?.id ? [f1RejRec.id] : [])],
          staleBackupAttempt: {
            walletCash: 20000,
            contacts: p2F1Srv.body?.contacts || [],
            transactions: f1RejRec ? [f1RejRec] : [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p2F1CashExp) <= 0.1, `F1 Phase2B wallet=${bal.walletCash} === ${p2F1CashExp}`);
            assert(Math.abs(bal.owedToYou - p2F1OwedExp) <= 0.1, `F1 Phase2B owed=${bal.owedToYou} === ${p2F1OwedExp}`);
            assert(Math.abs(bal.youOwe - p2F1IoweExp) <= 0.1, `F1 Phase2B iOwe=${bal.youOwe} === ${p2F1IoweExp}`);
          },
        },
      ]);

      // =========================================================================
      // PHASE 3: >2 Bilateral Negotiations (Both Sides) + Partial & Full Waiver + Manual Reminder + Extension (Cancel/Reject/Accept)
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 3: >2 Bilateral Negotiations + Partial/Full Waiver + Reminder + Extension (Cancel/Reject/Accept) + 15s Stability'));
      // Round 1: Owner (Creditor) proposes 140 on mainDebtNote -> F1 rejects
      const credMainCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await credMainCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      let negModal = ownPage.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('140');
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      const f1Mod1Banner = f1Page.locator('main div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: '140' }).first();
      await f1Mod1Banner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => f1Mod1Banner.getByRole('button', { name: 'رفض', exact: true }).click());

      // Round 2: F1 (Debtor) proposes 130 -> Owner accepts
      const f1MainCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1MainCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('130');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownMod2Banner = ownPage.locator('main div.rounded-2xl', { hasText: 'طلب منك زيادة مبلغ الدين' }).filter({ hasText: '130' }).first();
      await ownMod2Banner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => ownMod2Banner.getByRole('button', { name: 'قبول', exact: true }).click());

      // Round 3 (>2 edits!): F1 proposes 150, then withdraws ('سحب وإلغاء طلب التعديل')
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const f1MainCard3 = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1MainCard3.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('150');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());
      const f1CancelMod = f1Page.locator('main div.rounded-2xl', { hasText: 'طلب زيادة مبلغ الدين' }).filter({ hasText: '150' }).first();
      await f1CancelMod.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => f1CancelMod.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click());

      // Creditor Partial Waiver on mainDebtNote (130 -> 100, waive 30) via UI DebtReductionModal
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      const credWaiveCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await credWaiveCard.getByRole('button', { name: 'تنازل' }).click();
      const waiveModal = ownPage.locator('div.fixed.inset-0').last();
      await waiveModal.locator('input[type="number"], input[inputmode="decimal"]').first().fill('30');
      await triggerAndWaitApi(ownPage, '/api/transactions/partial-repayment', () => waiveModal.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());

      // Creditor FULL Waiver on waiveFullNote (25 -> 0) via UI DebtReductionModal
      const credFullWaiveCard = await ensureFeedCardExpanded(ownPage, waiveFullNote);
      await credFullWaiveCard.getByRole('button', { name: 'تنازل' }).click();
      const fullWaiveModal = ownPage.locator('div.fixed.inset-0').last();
      await fullWaiveModal.locator('input[type="number"], input[inputmode="decimal"]').first().fill('25');
      await triggerAndWaitApi(ownPage, '/api/transactions/partial-repayment', () => fullWaiveModal.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

      // Creditor sends Manual Reminder on mainDebtNote (requires >= 24h since creation)
      const ownPreRemSnap = await restoreLedger(owner);
      const mainDebtTx = (ownPreRemSnap.body?.transactions || []).find((t) => String(t.note || '').includes(mainDebtNote));
      assert(Boolean(mainDebtTx?.id), 'Located mainDebtNote tx before reminder backdate');
      const mainBackdateRes = await apiReq('/api/test/backdate-pending-request', 'POST', {
        transactionId: mainDebtTx.originalTxId || mainDebtTx.id,
        hoursAgo: 25,
        targetKind: 'CONFIRMED',
      });
      assert(mainBackdateRes.status === 200 && mainBackdateRes.body?.success === true, `Backdated mainDebtNote tx by 25h (matched=${mainBackdateRes.body?.matchedCount})`);
      await triggerAndWaitApi(ownPage, '/api/sync/restore', () => ownPage.reload({ waitUntil: 'domcontentloaded' }));
      await waitForAuthenticatedShell(ownPage);
      await ownPage.waitForTimeout(150);
      const credRemCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await triggerAndWaitApi(ownPage, '/api/transactions/send-debt-reminder', () => credRemCard.getByRole('button', { name: 'تذكير' }).click());

      // Extension Lifecycle on datedDebtNote via UI:
      // Step 3a: Debtor requests extension -> Debtor withdraws ('سحب وإلغاء طلب التمديد')
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const f1ExtCardCancel = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1ExtCardCancel.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      let extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+3 أيام', exact: true }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());
      const f1ExtCancelBanner = f1Page.locator('main div.rounded-2xl', { hasText: 'طلب تمديد مهلة الدين' }).first();
      await f1ExtCancelBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => f1ExtCancelBanner.getByRole('button', { name: 'سحب وإلغاء طلب التمديد' }).click());

      // Step 3b: Debtor requests extension -> Creditor REJECTS ('رفض التمديد')
      const f1ExtCardRej = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1ExtCardRej.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+أسبوع', exact: true }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtRejBanner = ownPage.locator('main div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
      await ownExtRejBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtRejBanner.getByRole('button', { name: 'رفض', exact: true }).click());

      // Step 3c: Debtor requests extension -> Creditor ACCEPTS ('قبول')
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      const f1ExtCardAcc = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1ExtCardAcc.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+شهر', exact: true }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());

      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtAccBanner = ownPage.locator('main div.rounded-2xl', { hasText: 'طلب منك تمديد مهلة الدين' }).first();
      await ownExtAccBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtAccBanner.getByRole('button', { name: 'قبول', exact: true }).click());

      // Verify notifications routing (Waiver & Reminder delivered ONLY to Debtor F1, NOT Creditor Owner!)
      const [ownNotifsP3, f1NotifsP3] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      assert(f1NotifsP3.some((n) => n.type === 'DEBT_REDUCED'), 'F1 (Debtor) received DEBT_REDUCED notification');
      assert(!ownNotifsP3.some((n) => n.type === 'DEBT_REDUCED'), 'Owner (Creditor) did NOT receive DEBT_REDUCED notification');
      assert(f1NotifsP3.some((n) => n.type === 'DEBT_REMINDER_RECEIVED'), 'F1 (Debtor) received manual DEBT_REMINDER_RECEIVED');
      assert(!ownNotifsP3.some((n) => n.type === 'DEBT_REMINDER_RECEIVED'), 'Owner (Creditor) did NOT receive manual DEBT_REMINDER_RECEIVED');

      // Refresh expected dueDates after Step 3c (+1 month extension ACCEPTED on datedDebtNote)
      const [p3OwnSrv, p3F1Srv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      const ownExtTx = (p3OwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(datedDebtNote));
      const f1ExtTx = (p3F1Srv.body?.transactions || []).find((t) => String(t.note || '').includes(datedDebtNote));
      assert(Boolean(ownExtTx?.dueDate) && ownExtTx.dueDate !== datedTxMapOwn[ownExtTx.id], 'Phase 3: datedDebtNote dueDate advanced after +1 month extension ACCEPT');
      assert(Boolean(f1ExtTx?.dueDate) && f1ExtTx.dueDate === ownExtTx.dueDate, 'Phase 3: F1 mirror dueDate synced with accepted +1 month extension');
      datedTxMapOwn[ownExtTx.id] = ownExtTx.dueDate;
      datedTxMapF1[f1ExtTx.id] = f1ExtTx.dueDate;

      // Net change in Phase 3: mainDebtNote became 130 (+5), then 30 waived -> 100! waiveFullNote (25) -> 0!
      const p3OwnCashExp = round2(p2OwnCashExp - 5);
      const p3OwnOwedExp = 412; // 462 + 5 - 30 - 25 = 412 (includes 12 from f3IncDated)
      const p3OwnIoweExp = p2OwnIoweExp;
      const p3F1CashExp = round2(p2F1CashExp + 5);
      const p3F1OwedExp = p2F1OwedExp;
      const p3F1IoweExp = 200; // 250 + 5 - 30 - 25 = 200

      await verifyDualBrowsersStability15s('Phase 3 (Negotiations + Partial/Full Waiver + Reminder + Extension Cancel/Reject/Accept)', [
        {
          page: ownPage,
          auth: owner,
          expectedDueDates: datedTxMapOwn,
          staleBackupAttempt: {
            walletCash: p2OwnCashExp,
            contacts: p2OwnerSrv.body?.contacts || [],
            transactions: p2OwnerSrv.body?.transactions?.slice(0, 6) || [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p3OwnCashExp) <= 0.1, `Owner Phase3 wallet=${bal.walletCash} === ${p3OwnCashExp}`);
            assert(Math.abs(bal.owedToYou - p3OwnOwedExp) <= 0.1, `Owner Phase3 owed=${bal.owedToYou} === ${p3OwnOwedExp}`);
            assert(Math.abs(bal.youOwe - p3OwnIoweExp) <= 0.1, `Owner Phase3 iOwe=${bal.youOwe} === ${p3OwnIoweExp}`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          expectedDueDates: datedTxMapF1,
          staleBackupAttempt: {
            walletCash: p2F1CashExp,
            contacts: p2F1Srv.body?.contacts || [],
            transactions: p2F1Srv.body?.transactions?.slice(0, 6) || [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p3F1CashExp) <= 0.1, `F1 Phase3 wallet=${bal.walletCash} === ${p3F1CashExp}`);
            assert(Math.abs(bal.owedToYou - p3F1OwedExp) <= 0.1, `F1 Phase3 owed=${bal.owedToYou} === ${p3F1OwedExp}`);
            assert(Math.abs(bal.youOwe - p3F1IoweExp) <= 0.1, `F1 Phase3 iOwe=${bal.youOwe} === ${p3F1IoweExp}`);
          },
        },
      ]);

      // =========================================================================
      // PHASE 4: Settlement Cancel -> Partial Settle -> Bilateral Netting UI -> Remaining Settle -> NotificationCenterModal UI -> Archive x2 -> Unfriend -> Re-friend
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 4: Settlement Claim/Cancel + Bilateral Netting + Notifications UI + Archive/Restore + Unfriend/Re-friend + 15s Stability'));

      // 4a. Debtor F1 submits a settlement claim (25 USD) then withdraws/cancels it via UI ('إلغاء وسحب طلب السداد')
      const f1SettleCancelCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1SettleCancelCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
      let f1SettleModal = f1Page.locator('div.fixed.inset-0').last();
      await f1SettleModal.locator('input[type="number"]').fill('25');
      await triggerAndWaitApi(f1Page, '/api/transactions/create-online', () => f1SettleModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click());
      const f1SettleOutBanner = f1Page.locator('main div.rounded-2xl', { has: f1Page.getByRole('button', { name: 'إلغاء الطلب' }) }).first();
      await f1SettleOutBanner.waitFor({ state: 'visible', timeout: 8000 });
      await confirmCancelTransactionModal(f1Page, f1SettleOutBanner.getByRole('button', { name: 'إلغاء الطلب' }));

      // 4b. Debtor F1 sends confirmed partial settlement claim (40 USD) on mainDebtNote (100 -> 60) via UI
      const f1SettleCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1SettleCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
      f1SettleModal = f1Page.locator('div.fixed.inset-0').last();
      await f1SettleModal.locator('input[type="number"]').fill('40');
      await triggerAndWaitApi(f1Page, '/api/transactions/create-online', () => f1SettleModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click());

      // Owner confirms F1's 40 USD settlement claim via UI PendingOnlineBanner
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const settleClaimBanner = ownPage
        .locator('main div.rounded-2xl', { hasText: new RegExp(`${f1.user.name}|${f1.user.username}`) })
        .filter({ hasText: 'طلب منك سداد الدين' })
        .filter({ hasText: '40' })
        .first();
      await settleClaimBanner.waitFor({ state: 'visible', timeout: 8000 });
      await settleClaimBanner.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');

      // 4c. Bilateral Netting ('تصفية المقاصة') via Owner UI on F1 contact card!
      // Opposing active debts between Owner & F1: Owner owed (60 main + 80 dated + 20 datedExp = 160), Owner owes (30 bor + eurUsd)
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const netF1Card = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await netF1Card.waitFor({ state: 'visible', timeout: 8000 });
      if ((await netF1Card.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await netF1Card.locator('h4').first().click();
      }
      await netF1Card.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const netModal = ownPage.locator('div.fixed.inset-0').last();
      await netModal.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/debts/netting', () => netModal.getByRole('button', { name: /إجراء المقاصة/ }).click());
      await ownPage.waitForTimeout(200);

      // 4d. Settle any remaining active Owner <-> F1 debts (160 - (30 + eurUsd) = 130 - eurUsd total!) via UI
      await ownPage.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(ownPage);
      for (const noteTxt of [mainDebtNote, datedDebtNote, datedExpNote]) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const card = ownPage.locator('div.rounded-2xl', { hasText: noteTxt }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await card.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).count()) === 0) {
          await card.locator('> div').first().click();
          await ownPage.waitForTimeout(150);
        }
        const settleBtn = card.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ });
        if ((await settleBtn.count()) > 0 && (await settleBtn.first().isVisible().catch(() => false))) {
          await settleBtn.first().click();
          const modal = ownPage.locator('div.fixed.inset-0').last();
          const settleRespPromise = ownPage.waitForResponse(
            (r) =>
              (r.url().includes('/api/transactions/create-online') || r.url().includes('/api/transactions/partial-repayment')) &&
              [200, 201].includes(r.status()),
            { timeout: 15000 }
          );
          await modal.getByRole('button', { name: /طلب تأكيد السداد|تأكيد السداد/ }).click();
          const settleResp = await settleRespPromise;
          if (settleResp.url().includes('/api/transactions/create-online')) {
            const settleBody = await settleResp.json().catch(() => null);
            const preSettleRest = settleBody?.transaction?.id ? null : await restoreLedger(owner);
            const settleId =
              settleBody?.transaction?.id ||
              (preSettleRest?.body?.transactions || []).find((t) => String(t.id || '').startsWith('tx-settle-') && t.status === 'PENDING_APPROVAL')?.id;
            assert(Boolean(settleId), `4d: Created pending settlement tx for ${noteTxt}`);
            const f1AccSettle = await apiReq('/api/transactions/respond-online', 'POST', {
              transactionId: settleId,
              senderUsername: owner.user.username,
              responderUsername: f1.user.username,
              actionType: 'ACCEPT',
            }, { token: f1.token });
            assert(f1AccSettle.status === 200 && f1AccSettle.body?.success, `4d: F1 accepted settlement for ${noteTxt} (${f1AccSettle.status})`);
            await ownPage.reload({ waitUntil: 'domcontentloaded' });
            await waitForAuthenticatedShell(ownPage);
          } else {
            await ownPage.waitForTimeout(160);
          }
        }
      }

      // Check post-settlement wallet before Notification Center & Archive:
      // Net cash transfer from F1 -> Owner in Phase 4 = 40 (partial claim) + (160 - 30 - eurUsd) = 170 - eurUsd!
      const p4OwnCashExp = round2(p3OwnCashExp + 170 - eurUsd);
      const p4F1CashExp = round2(p3F1CashExp - 170 + eurUsd);

      // Verify Rule 3 deletion lock (403 API on BOTH sides + UI disabled Delete button) on SETTLED mutual txs!
      const [p4SettleOwnSrv, p4SettleF1Srv] = await Promise.all([restoreLedger(owner), restoreLedger(f1)]);
      const settledNotesToLockCheck = [mainDebtNote, datedDebtNote, waiveFullNote, borNote, eurDebtNote, datedExpNote];
      const settledOwnIds = [];
      const settledF1Ids = [];
      for (const sNote of settledNotesToLockCheck) {
        const ot = (p4SettleOwnSrv.body?.transactions || []).find((t) => String(t.note || '').includes(sNote));
        const ft = (p4SettleF1Srv.body?.transactions || []).find((t) => String(t.note || '').includes(sNote));
        if (ot?.id && ot.settled) {
          settledOwnIds.push(ot.id);
          const dRes = await apiReq('/api/transactions/delete-direct', 'POST', { userId: owner.user.id, accountId: owner.user.id, username: owner.user.username, transactionId: ot.id }, { token: owner.token });
          assert(dRes.status === 403, `Settled bilateral ${sNote} (${ot.id}) delete locked (403) on Owner`);
        }
        if (ft?.id && ft.settled) {
          settledF1Ids.push(ft.id);
          const dRes = await apiReq('/api/transactions/delete-direct', 'POST', { userId: f1.user.id, accountId: f1.user.id, username: f1.user.username, transactionId: ft.id }, { token: f1.token });
          assert(dRes.status === 403, `Settled bilateral ${sNote} (${ft.id}) delete locked (403) on F1`);
        }
      }
      assert(settledOwnIds.length >= 4 && settledF1Ids.length >= 4, 'Verified 403 delete lock on >=4 settled mutual txs on both sides');

      // Check disabled UI delete button on ALL settled Owner<->F1 bilateral txs on BOTH browsers
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      for (const sUiNote of settledNotesToLockCheck) {
        const card = ownPage.locator('div.rounded-2xl', { hasText: sUiNote }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
          await card.locator('> div').first().click();
        }
        assert(await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), `Owner UI delete disabled on settled ${sUiNote}`);
      }
      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      for (const sUiNote of settledNotesToLockCheck) {
        const card = f1Page.locator('div.rounded-2xl', { hasText: sUiNote }).first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).count()) === 0) {
          await card.locator('> div').first().click();
        }
        assert(await card.getByRole('button', { name: /حذف المعاملة|إلغاء وحذف/ }).first().isDisabled(), `F1 UI delete disabled on settled mirror ${sUiNote}`);
      }

      // 4e. NotificationCenterModal UI on BOTH Owner & Friend 1 (capture deleted notif IDs, mark read, delete one notification, close)
      const [preDelOwnNotifs, preDelF1Notifs] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      for (const npage of [ownPage, f1Page]) {
        const notifSyncPromise = npage
          .waitForResponse(
            (r) =>
              r.url().includes('/api/notifications') &&
              !r.url().includes('/read') &&
              !r.url().includes('/delete') &&
              r.status() === 200,
            { timeout: 10000 }
          )
          .catch(() => null);
        await npage.reload({ waitUntil: 'domcontentloaded' });
        await waitForAuthenticatedShell(npage);
        await notifSyncPromise;
        await npage.waitForTimeout(150);
        await npage.getByRole('button', { name: 'الإشعارات والتنبيهات' }).click();
        const notifModal = npage.locator('div.fixed.inset-0').last();
        await notifModal.waitFor({ state: 'visible', timeout: 8000 });
        const delBtns = notifModal.locator('button[title="حذف هذا الإشعار"]');
        assert((await delBtns.count()) >= 1, 'NotificationCenterModal displays real notifications');
        const markReadBtn = notifModal.locator('button[title="تحديد الكل كمقروء"]');
        if ((await markReadBtn.count()) > 0) {
          await triggerAndWaitApi(npage, '/api/notifications/read', () => markReadBtn.click());
          await npage.waitForTimeout(120);
        }
        await triggerAndWaitApi(npage, '/api/notifications/delete', () => delBtns.first().click());
        await npage.keyboard.press('Escape');
        const closeX = notifModal.locator('button').first();
        if (await notifModal.isVisible().catch(() => false)) {
          await closeX.click().catch(() => {});
        }
      }
      const [postDelOwnNotifs, postDelF1Notifs] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      const postDelOwnIds = new Set(postDelOwnNotifs.map((n) => String(n.id)));
      const postDelF1Ids = new Set(postDelF1Notifs.map((n) => String(n.id)));
      const deletedOwnNotifIds = preDelOwnNotifs.filter((n) => !postDelOwnIds.has(String(n.id))).map((n) => String(n.id));
      const deletedF1NotifIds = preDelF1Notifs.filter((n) => !postDelF1Ids.has(String(n.id))).map((n) => String(n.id));
      assert(deletedOwnNotifIds.length >= 1 && deletedF1NotifIds.length >= 1, 'Captured deleted notification IDs on both Owner & F1');

      // Stage 4A: 15s (6x2.5s) Stability Check after Partial+Full Settle, Netting, Notifications Read/Delete & Settled Lock (+ Stale Backup Anti-Revert)
      await verifyDualBrowsersStability15s('Phase 4A (Settle + Netting + Notifications Read/Delete)', [
        {
          page: ownPage,
          auth: owner,
          expectedSettledTxIds: settledOwnIds,
          absentNotifIds: deletedOwnNotifIds,
          staleBackupAttempt: {
            walletCash: p2OwnCashExp,
            transactions: p2OwnerSrv.body?.transactions?.slice(0, 4) || [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p4OwnCashExp) <= 0.15, `Owner P4A wallet=${bal.walletCash} === ${p4OwnCashExp}`);
            assert(Math.abs(bal.owedToYou - 212) <= 0.05, `Owner P4A owed=${bal.owedToYou} === 212`);
            assert(Math.abs(bal.youOwe - 65) <= 0.05, `Owner P4A iOwe=${bal.youOwe} === 65`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          expectedSettledTxIds: settledF1Ids,
          absentNotifIds: deletedF1NotifIds,
          staleBackupAttempt: {
            walletCash: p2F1CashExp,
            transactions: p2F1Srv.body?.transactions?.slice(0, 4) || [],
          },
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - p4F1CashExp) <= 0.15, `F1 P4A wallet=${bal.walletCash} === ${p4F1CashExp}`);
            assert(Math.abs(bal.owedToYou) <= 0.05 && Math.abs(bal.youOwe) <= 0.05, 'F1 P4A zero debt');
          },
        },
      ]);

      // 4f. Archive #1 -> 15s stability -> Restore #1 -> Archive #2 -> Restore #2 -> 15s stability!
      const f1CardPreArch = (p4SettleOwnSrv.body?.contacts || []).find((c) => String(c.username || '').toLowerCase() === f1.user.username.toLowerCase());
      assert(Boolean(f1CardPreArch?.id), 'Located F1 contact ID before archive');

      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const f1ArchCard1 = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await f1ArchCard1.waitFor({ state: 'visible', timeout: 8000 });
      if ((await f1ArchCard1.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
        await f1ArchCard1.locator('h4').first().click();
      }
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => f1ArchCard1.getByRole('button', { name: /أرشفة/ }).click());

      await verifyDualBrowsersStability15s('Phase 4B (Archive #1 Verified Over 15s)', [
        {
          page: ownPage,
          auth: owner,
          expectedArchivedContactIds: [f1CardPreArch.id],
          expectedArchivedContactCount: 1,
          staleBackupAttempt: {
            walletCash: p4OwnCashExp,
            contacts: [{ ...f1CardPreArch, isArchived: false }],
          },
          verifyFn: async (_r) => {
            await clickDesktopTab(ownPage, /الأرشيف/);
            await ownPage.locator('div.rounded-3xl', { hasText: f1.user.username }).first().waitFor({ state: 'visible', timeout: 6000 });
          },
        },
        { page: f1Page, auth: f1 },
      ]);

      await clickDesktopTab(ownPage, /الأرشيف/);
      const archF1Restore1 = ownPage.locator('div.rounded-3xl', { hasText: f1.user.username }).first();
      await archF1Restore1.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => archF1Restore1.getByRole('button', { name: 'استعادة' }).click());

      // Round 2 Archive & Restore
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const f1ArchCard2 = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await f1ArchCard2.waitFor({ state: 'visible', timeout: 8000 });
      if ((await f1ArchCard2.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
        await f1ArchCard2.locator('h4').first().click();
      }
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => f1ArchCard2.getByRole('button', { name: /أرشفة/ }).click());
      await clickDesktopTab(ownPage, /الأرشيف/);
      const archF1Restore2 = ownPage.locator('div.rounded-3xl', { hasText: f1.user.username }).first();
      await archF1Restore2.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/sync/backup', () => archF1Restore2.getByRole('button', { name: 'استعادة' }).click());

      await verifyDualBrowsersStability15s('Phase 4C (Restored x2 Verified Over 15s)', [
        {
          page: ownPage,
          auth: owner,
          expectedArchivedContactCount: 0,
          staleBackupAttempt: {
            walletCash: p4OwnCashExp,
            contacts: [{ ...f1CardPreArch, isArchived: true }],
          },
        },
        { page: f1Page, auth: f1 },
      ]);

      // 4g. Mutual Unfriend F1 cleanly via Owner UI -> 15s stability -> Re-friend F1 via UI -> 15s stability!
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /الأصدقاء/ }).first().click();
      const ufCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await ufCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0) {
        await ufCard.locator('h4').first().click();
      }
      await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).click();
      await triggerAndWaitApi(ownPage, '/api/friends/remove', () => ownPage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click());

      await verifyDualBrowsersStability15s('Phase 4D (Mutual Unfriend Verified Over 15s)', [
        {
          page: ownPage,
          auth: owner,
          absentFriendUsernames: [f1.user.username],
          expectedPresentFriendUsernames: [f2.user.username, f3.user.username, f4.user.username],
          staleBackupAttempt: {
            walletCash: p4OwnCashExp,
            contacts: [f1CardPreArch],
          },
        },
        {
          page: f1Page,
          auth: f1,
          absentFriendUsernames: [owner.user.username],
          staleBackupAttempt: {
            walletCash: p4F1CashExp,
            contacts: (p4SettleF1Srv.body?.contacts || []).slice(0, 1),
          },
        },
      ]);

      // Re-friend F1 via UI after unfriend!
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      await ownPage.getByRole('button', { name: /إرسال طلب/ }).click();
      await ownPage.getByPlaceholder('username').fill(f1.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      await ownPage.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      await f1Page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(f1Page);
      await clickDesktopTab(f1Page, /الأشخاص والأرصدة/);
      await f1Page.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      const reAccBtn = f1Page.getByRole('button', { name: 'قبول الصداقة' }).first();
      await reAccBtn.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/friends/respond', () => reAccBtn.click());
      await f1Page.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      await verifyDualBrowsersStability15s('Phase 4E (Re-friend & Final Network Stability Over 15s)', [
        {
          page: ownPage,
          auth: owner,
          expectedSettledTxIds: settledOwnIds,
          absentNotifIds: deletedOwnNotifIds,
          expectedPresentFriendUsernames: [f1.user.username, f2.user.username, f3.user.username, f4.user.username],
          staleBackupAttempt: {
            walletCash: p2OwnCashExp,
            contacts: p2OwnerSrv.body?.contacts || [],
            transactions: p2OwnerSrv.body?.transactions?.slice(0, 4) || [],
          },
          verifyFn: async (_r, bal, srv, _n, friendInfo) => {
            assert(Math.abs(bal.walletCash - p4OwnCashExp) <= 0.15, `Owner Final wallet=${bal.walletCash} === ${p4OwnCashExp}`);
            assert(Math.abs(bal.owedToYou - 212) <= 0.05, `Owner Final owed=${bal.owedToYou} === 212 (F2 + F3 preserved)`);
            assert(Math.abs(bal.youOwe - 65) <= 0.05, `Owner Final iOwe=${bal.youOwe} === 65 (F3 + F2 preserved)`);
            const contacts = srv.body?.contacts || [];
            assert(contacts.some((c) => String(c.username || c.name).includes(f1.user.username)), 'F1 restored as verified friend');
            assert(contacts.some((c) => String(c.username || c.name).includes(f2.user.username)), 'F2 intact after F1 unfriend/re-friend');
            assert(contacts.some((c) => String(c.username || c.name).includes(f3.user.username)), 'F3 intact after F1 unfriend/re-friend');
            assert(friendInfo.friends.includes(f1.user.username.toLowerCase()), 'F1 present in Owner server friends list after re-friend');
          },
        },
        {
          page: f1Page,
          auth: f1,
          expectedSettledTxIds: settledF1Ids,
          absentNotifIds: deletedF1NotifIds,
          expectedPresentFriendUsernames: [owner.user.username],
          staleBackupAttempt: {
            walletCash: p2F1CashExp,
            contacts: p2F1Srv.body?.contacts || [],
            transactions: p2F1Srv.body?.transactions?.slice(0, 4) || [],
          },
          verifyFn: async (_r, bal, _srv, notifs, friendInfo) => {
            assert(Math.abs(bal.walletCash - p4F1CashExp) <= 0.15, `F1 Final wallet=${bal.walletCash} === ${p4F1CashExp}`);
            assert(Math.abs(bal.owedToYou) <= 0.05, `F1 Final owed=0`);
            assert(Math.abs(bal.youOwe) <= 0.05, `F1 Final iOwe=0`);
            assert(friendInfo.friends.includes(owner.user.username.toLowerCase()), 'Owner present in F1 server friends list after re-friend');
            assert(notifs.every((n) => n.read || n.type === 'FRIEND_REQUEST_RECEIVED'), 'F1 read notifications persisted after reload');
          },
        },
      ]);

      assert(collectedErrors.length === 0, `Zero console/page errors (got ${collectedErrors.length}: ${collectedErrors.join(' | ')})`);
      console.log(boldGreenText('\n🎉 ALL BILATERAL FRIENDS ONLINE NETWORK PLAYWRIGHT E2E CHECKS PASSED!'));
    } finally {
      await ownerSess.context.close().catch(() => {});
      await f1Sess.context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
    if (spawnedChild?.pid) {
      try {
        process.kill(-spawnedChild.pid, 'SIGKILL');
      } catch {
        try {
          spawnedChild.kill('SIGKILL');
        } catch {}
      }
    }
  }
}

runPlaywrightBilateralFriendsSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(boldRedText(`FATAL Playwright Bilateral Friends E2E Error: ${err?.stack || err}`));
    process.exit(1);
  });
