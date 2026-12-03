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

async function reloadAndWaitRestore(page) {
  const restoreWait = page
    .waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 })
    .catch(() => null);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForAuthenticatedShell(page);
  await restoreWait;
  await page.waitForTimeout(200);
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
  const btnName = actionType === 'REJECT' ? 'نعم، رفض القيد نهائياً' : 'نعم، أؤكد واعتمد السجل';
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

async function getFriendRequestsState(auth) {
  const res = await apiReq(
    `/api/friends/requests?username=${encodeURIComponent(auth.user.username)}&userId=${encodeURIComponent(auth.user.id)}`,
    'GET',
    null,
    { token: auth.token }
  );
  return {
    incoming: res.body?.incoming || [],
    outgoing: res.body?.outgoing || [],
  };
}

/**
 * 15s Concurrent Stability Verification across BOTH live browsers (6 reloads spaced every 2.5s = 15s total).
 * Fails immediately if ANY value, tx, remaining balance, friend, friend request, archive state, or notification oscillates or disappears!
 */
async function verifyDualBrowsersStability15s(phaseLabel, entries) {
  const baselines = new Map();
  for (let round = 1; round <= STABILITY_ROUNDS; round++) {
    if (round > 1) {
      await new Promise((r) => setTimeout(r, STABILITY_INTERVAL_MS));
    }
    for (const ent of entries) {
      const { page, auth, verifyFn } = ent;
      const restoreWait = page.waitForResponse((r) => r.url().includes('/api/sync/restore') && r.status() === 200, { timeout: 15000 }).catch(() => null);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAuthenticatedShell(page);
      await restoreWait;
      await page.waitForTimeout(220);

      const bal = await getDisplayedHeaderBalances(page);
      const [srv, notifs, reqState] = await Promise.all([
        restoreLedger(auth),
        getServerNotifs(auth),
        getFriendRequestsState(auth),
      ]);
      const txs = srv.body?.transactions || [];
      const contacts = srv.body?.contacts || [];
      const remainingSum = round2(
        txs
          .filter((t) => t && !t.settled && t.status !== 'REJECTED' && !t.isDirectCashflow)
          .reduce((acc, t) => acc + Math.abs(Number(t.remainingAmount ?? t.signedAmount ?? 0)), 0)
      );
      const perContactDigest = JSON.stringify(
        contacts
          .map((c) => ({
            n: String(c.username || c.name || '').toLowerCase().replace(/^@+/, ''),
            net: round2(Number(c.netBalanceUSD || 0)),
            arch: Boolean(c.isArchived),
          }))
          .sort((a, b) => a.n.localeCompare(b.n))
      );
      const friendsSorted = JSON.stringify(
        contacts
          .filter((c) => Boolean(c.isFriend || c.isVerifiedFriend || String(c.name || '').startsWith('@')))
          .map((c) => String(c.username || c.name || '').toLowerCase().replace(/^@+/, ''))
          .sort()
      );
      const pendingReqDigest = JSON.stringify({
        in: reqState.incoming.map((r) => `${r.id}:${r.status}`).sort(),
        out: reqState.outgoing.map((r) => `${r.id}:${r.status}`).sort(),
      });
      const notifDigest = JSON.stringify(
        notifs
          .map((n) => ({ id: String(n.id), read: Boolean(n.read) }))
          .sort((a, b) => a.id.localeCompare(b.id))
      );

      const snap = {
        walletCash: bal.walletCash,
        owedToYou: bal.owedToYou,
        youOwe: bal.youOwe,
        txCount: txs.length,
        settledCount: txs.filter((t) => Boolean(t.settled)).length,
        remainingSum,
        perContactDigest,
        archivedContactCount: contacts.filter((c) => Boolean(c.isArchived)).length,
        archivedTxCount: txs.filter((t) => Boolean(t.isArchived)).length,
        friendsSorted,
        pendingReqDigest,
        notifDigest,
      };
      const prev = baselines.get(auth.user.username);
      if (!prev) {
        baselines.set(auth.user.username, snap);
      } else {
        assert(Math.abs(snap.walletCash - prev.walletCash) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): wallet no oscillation (${snap.walletCash} === ${prev.walletCash})`);
        assert(Math.abs(snap.owedToYou - prev.owedToYou) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): owedToYou no oscillation (${snap.owedToYou} === ${prev.owedToYou})`);
        assert(Math.abs(snap.youOwe - prev.youOwe) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): youOwe no oscillation (${snap.youOwe} === ${prev.youOwe})`);
        assert(Math.abs(snap.remainingSum - prev.remainingSum) <= 0.01, `${phaseLabel} (${auth.user.username} #${round}): remainingSum no oscillation (${snap.remainingSum} === ${prev.remainingSum})`);
        assert(snap.perContactDigest === prev.perContactDigest, `${phaseLabel} (${auth.user.username} #${round}): perContactDigest stable`);
        assert(snap.txCount === prev.txCount, `${phaseLabel} (${auth.user.username} #${round}): txCount no oscillation (${snap.txCount} === ${prev.txCount})`);
        assert(snap.settledCount === prev.settledCount, `${phaseLabel} (${auth.user.username} #${round}): settledCount no oscillation`);
        assert(snap.archivedContactCount === prev.archivedContactCount, `${phaseLabel} (${auth.user.username} #${round}): archivedContactCount no oscillation`);
        assert(snap.archivedTxCount === prev.archivedTxCount, `${phaseLabel} (${auth.user.username} #${round}): archivedTxCount no oscillation`);
        assert(snap.friendsSorted === prev.friendsSorted, `${phaseLabel} (${auth.user.username} #${round}): friends list stable`);
        assert(snap.pendingReqDigest === prev.pendingReqDigest, `${phaseLabel} (${auth.user.username} #${round}): friend requests stable`);
        assert(snap.notifDigest === prev.notifDigest, `${phaseLabel} (${auth.user.username} #${round}): notifications no disappearance/oscillation`);
      }
      if (verifyFn) {
        await verifyFn(round, bal, srv, notifs);
      }
    }
  }
  console.log(greenText(`✅ [PW-BILATERAL 15s STABILITY (${STABILITY_ROUNDS}x2.5s) PASS]: ${phaseLabel}`));
}

async function createBilateralTxViaUI(page, spec) {
  await openDesktopQuickInput(page);
  const form = page.locator('form').last();
  if (spec.kind === 'EXPENSE_REQ' || spec.kind === 'INCOME_REQ') {
    await form.getByRole('button', { name: 'معاملة عوائد او مصاريف', exact: true }).click();
    await form.getByRole('button', { name: spec.kind === 'INCOME_REQ' ? 'عوائد' : 'مصاريف', exact: true }).click();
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
    await form.getByRole('button', { name: 'معاملة دين', exact: true }).click();
    await form.getByRole('button', { name: /طلب دين من صديق/ }).click();
    await form.getByRole('button', { name: spec.flow === 'BORROW' ? 'دين عليك' : 'دين لك', exact: true }).click();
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

  await form.getByPlaceholder('0.00').fill(String(spec.amount));
  await form.getByPlaceholder(/حساب العشاء/).fill(spec.note);
  await triggerAndWaitApi(page, '/api/transactions/create-online', () => form.locator('button[type="submit"]').click());
  await page.waitForTimeout(160);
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

    // Register & verify multi-friend network: Owner + F1 (live browser), F2, F3, RejPeer, CancelPeer
    const owner = await registerVerifyAndLogin(`${uid}_own`, `${uid}_own@fairshare-test.org`, TEST_PASSWORD, 'Owner Net');
    const f1 = await registerVerifyAndLogin(`${uid}_f1`, `${uid}_f1@fairshare-test.org`, TEST_PASSWORD, 'Friend One');
    const f2 = await registerVerifyAndLogin(`${uid}_f2`, `${uid}_f2@fairshare-test.org`, TEST_PASSWORD, 'Friend Two');
    const f3 = await registerVerifyAndLogin(`${uid}_f3`, `${uid}_f3@fairshare-test.org`, TEST_PASSWORD, 'Friend Three');
    const rejPeer = await registerVerifyAndLogin(`${uid}_rej`, `${uid}_rej@fairshare-test.org`, TEST_PASSWORD, 'Reject Peer');
    const cancelPeer = await registerVerifyAndLogin(`${uid}_cnc`, `${uid}_cnc@fairshare-test.org`, TEST_PASSWORD, 'Cancel Peer');

    await Promise.all([
      seedWalletCash(owner, 30_000),
      seedWalletCash(f1, 20_000),
      seedWalletCash(f2, 15_000),
      seedWalletCash(f3, 15_000),
      seedWalletCash(rejPeer, 5_000),
      seedWalletCash(cancelPeer, 5_000),
    ]);

    // Connect F2 & F3 via API, while F1, CancelPeer & RejPeer are handled through REAL UI!
    await makeFriendsApi(owner, f2);
    await makeFriendsApi(owner, f3);

    const ownerSess = await openAuthenticatedOnlinePage(browser, owner, 'Owner');
    const f1Sess = await openAuthenticatedOnlinePage(browser, f1, 'Friend1');

    try {
      const ownPage = ownerSess.page;
      const f1Page = f1Sess.page;

      // =========================================================================
      // PHASE 1: Real UI Friend Requests (Send, Sender Cancel Before Accept, Reject, Accept, Notification Check) + 15s Stability
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 1: UI Friend Requests (Cancel Before Accept + Reject + Accept) + Notification Routing + 15s Stability'));
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      await ownPage.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      await ownPage.getByRole('button', { name: /إرسال طلب/ }).click();

      const frInput = ownPage.getByPlaceholder('username');

      // 1a. Send friend request to CancelPeer -> Cancel BEFORE accept via UI ('إلغاء الطلب')
      await frInput.fill(cancelPeer.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      const cncReqStateBefore = await getFriendRequestsState(cancelPeer);
      assert(
        cncReqStateBefore.incoming.some((r) => String(r.senderUsername || '').toLowerCase() === owner.user.username.toLowerCase()),
        'CancelPeer received incoming friend request before cancellation'
      );
      const cncOutRow = ownPage.locator('div.rounded-xl', { hasText: `@${cancelPeer.user.username}` }).first();
      await cncOutRow.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/friends/cancel', () => cncOutRow.getByRole('button', { name: 'إلغاء الطلب' }).click());
      const [cncReqStateAfter, cncNotifsAfterCancel] = await Promise.all([
        getFriendRequestsState(cancelPeer),
        getServerNotifs(cancelPeer),
      ]);
      assert(cncReqStateAfter.incoming.length === 0, 'CancelPeer incoming friend request cleared after sender UI cancel');
      assert(!cncNotifsAfterCancel.some((n) => n.type === 'FRIEND_REQUEST_RECEIVED'), 'CancelPeer friend request notification cleared after cancel');

      // 1b. Send friend request to RejectPeer & dismiss from RejectPeer API
      await frInput.fill(rejPeer.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      const rejReqState = await getFriendRequestsState(rejPeer);
      const rejReqItem = rejReqState.incoming.find((r) => String(r.senderUsername || '').toLowerCase() === owner.user.username.toLowerCase());
      assert(Boolean(rejReqItem?.id), 'RejectPeer received incoming friend request');
      await apiReq('/api/friends/respond', 'POST', { requestId: rejReqItem.id, action: 'REJECT', username: rejPeer.user.username, userId: rejPeer.user.id }, { token: rejPeer.token });

      // 1c. Send friend request to F1 via UI
      await frInput.fill(f1.user.username);
      await triggerAndWaitApi(ownPage, '/api/friends/send-request', () => ownPage.getByRole('button', { name: 'إرسال طلب الصداقة' }).click());
      await ownPage.keyboard.press('Escape');
      await ownPage.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      // Verify F1 receives incoming request & notification BEFORE accepting
      await reloadAndWaitRestore(f1Page);
      const [ownNotifsBeforeAcc, f1NotifsBeforeAcc] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      assert(f1NotifsBeforeAcc.some((n) => n.type === 'FRIEND_REQUEST_RECEIVED'), 'F1 received incoming friend request notification');
      assert(!ownNotifsBeforeAcc.some((n) => n.type === 'FRIEND_REQUEST_RECEIVED'), 'Owner did NOT receive incoming friend request notification sent by Owner');

      await clickDesktopTab(f1Page, /الأشخاص والأرصدة/);
      await f1Page.getByRole('button', { name: /طلبات الصداقة/ }).first().click();
      const acceptFrBtn = f1Page.getByRole('button', { name: 'قبول الصداقة' }).first();
      await acceptFrBtn.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/friends/respond', () => acceptFrBtn.click());
      await f1Page.getByRole('button', { name: /إلغاء/ }).last().click().catch(() => {});

      // Notification check: Owner got acceptance notif, F1 did NOT receive acceptance notif meant for Owner
      const [ownNotifsP1, f1NotifsP1] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      assert(ownNotifsP1.some((n) => n.type === 'FRIEND_REQUEST_ACCEPTED'), 'Owner received FRIEND_REQUEST_ACCEPTED notification');
      assert(!f1NotifsP1.some((n) => n.type === 'FRIEND_REQUEST_ACCEPTED'), 'F1 did NOT receive acceptance notification meant for Owner');

      await verifyDualBrowsersStability15s('Phase 1 (Friends Network Established)', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (_r, bal, srv) => {
            assert(Math.abs(bal.walletCash - 30000) <= 0.05, 'Owner Phase1 wallet=30000');
            const contacts = srv.body?.contacts || [];
            assert(contacts.some((c) => String(c.username || c.name).includes(f1.user.username)), 'Owner has F1');
            assert(contacts.some((c) => String(c.username || c.name).includes(f2.user.username)), 'Owner has F2');
            assert(contacts.some((c) => String(c.username || c.name).includes(f3.user.username)), 'Owner has F3');
            assert(!contacts.some((c) => String(c.username || c.name).includes(rejPeer.user.username)), 'Owner does NOT have RejPeer');
            assert(!contacts.some((c) => String(c.username || c.name).includes(cancelPeer.user.username)), 'Owner does NOT have CancelPeer');
          },
        },
        {
          page: f1Page,
          auth: f1,
          verifyFn: async (_r, bal, srv) => {
            assert(Math.abs(bal.walletCash - 20000) <= 0.05, 'F1 Phase1 wallet=20000');
            assert((srv.body?.contacts || []).some((c) => String(c.username || c.name).includes(owner.user.username)), 'F1 has Owner');
          },
        },
      ]);

      // =========================================================================
      // PHASE 2: Bilateral Txs (All Forms) + Pending Edit >2x (3 edits) + Reject + Confirm + Multi-Friend Isolation
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 2: Bilateral Txs (All Forms) + Pending Edit 3x + Multi-Friend Isolation + 15s Stability'));
      const mainDebtNote = `${uid}_MainLend`;
      const datedDebtNote = `${uid}_DatedLend`;
      const borNote = `${uid}_Borrow30`;
      const expNote = `${uid}_ExpReq15`;
      const incNote = `${uid}_IncReq10`;
      const rejTxNote = `${uid}_RejectTx55`;
      const waiveFullNote = `${uid}_WaiveFull25`;

      // Create rejTxNote first and have F1 reject it via UI
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '55', note: rejTxNote });
      await reloadAndWaitRestore(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      const f1RejCard = f1Page.locator('section div.rounded-2xl', { hasText: rejTxNote }).first();
      await f1RejCard.waitFor({ state: 'visible', timeout: 8000 });
      await f1RejCard.getByRole('button', { name: 'رفض', exact: true }).click();
      await confirmVerificationModal(f1Page, 'REJECT');

      // Create mainDebtNote and edit pending 3x (>2 edits!) via PendingOnlineBanner on ownPage (100 -> 110 -> 120 -> 125)
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '100', note: mainDebtNote });
      for (const nextAmt of ['110', '120', '125']) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const pendingCard = ownPage.locator('section div.rounded-2xl', { hasText: mainDebtNote }).first();
        await pendingCard.waitFor({ state: 'visible', timeout: 8000 });
        await pendingCard.getByRole('button', { name: 'تعديل' }).click();
        const modal = ownPage.locator('div.fixed.inset-0').last();
        await modal.locator('input[inputmode="decimal"], input[type="number"]').first().fill(nextAmt);
        await triggerAndWaitApi(ownPage, '/api/transactions/edit-pending', () => modal.locator('button[type="submit"]').click());
        await ownPage.waitForTimeout(180);
      }

      // Create remaining 4 bilateral forms with F1 (5 pending total <= MAX_PENDING_REQUESTS_PER_PEER=5)
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '80', dated: true, note: datedDebtNote });
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'BORROW', friendUsername: f1.user.username, amount: '30', note: borNote });
      await createBilateralTxViaUI(ownPage, { kind: 'EXPENSE_REQ', friendUsername: f1.user.username, amount: '15', note: expNote });
      await createBilateralTxViaUI(ownPage, { kind: 'INCOME_REQ', friendUsername: f1.user.username, amount: '10', note: incNote });

      // Multi-friend isolation: Owner <-> F2 (+200 lend), Owner <-> F3 (-50 borrow) confirmed via API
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

      // F1 reloads and confirms all 5 pending transactions via UI PendingOnlineBanner!
      await reloadAndWaitRestore(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);

      for (const noteTxt of [mainDebtNote, datedDebtNote, borNote]) {
        const c = f1Page.locator('section div.rounded-2xl', { hasText: noteTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        await c.getByRole('button', { name: 'قبول', exact: true }).click();
        await confirmVerificationModal(f1Page, 'CONFIRM');
        await f1Page.waitForTimeout(120);
      }
      for (const noteTxt of [expNote, incNote]) {
        const c = f1Page.locator('section div.rounded-2xl', { hasText: noteTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        await c.getByRole('button', { name: /قبول واعتماد المعاملة/ }).click();
        await confirmVerificationModal(f1Page, 'CONFIRM');
        await f1Page.waitForTimeout(120);
      }

      // Resolve canonical IDs of mainDebtNote & datedDebtNote for deterministic PendingOnlineBanner selection
      const phase2Srv = await restoreLedger(owner);
      const phase2Txs = phase2Srv.body?.transactions || [];
      const mainCanonicalId = (() => {
        const m = phase2Txs.find((t) => String(t?.note || '').includes(mainDebtNote));
        return m ? (m.originalTxId || m.id) : '';
      })();
      const datedCanonicalId = (() => {
        const m = phase2Txs.find((t) => String(t?.note || '').includes(datedDebtNote));
        return m ? (m.originalTxId || m.id) : '';
      })();
      assert(Boolean(mainCanonicalId && datedCanonicalId), `Resolved canonical IDs (${mainCanonicalId}, ${datedCanonicalId})`);

      await verifyDualBrowsersStability15s('Phase 2 (All Forms Created & Confirmed + 3x Pending Edit)', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 29670) <= 0.05, `Owner Phase2 wallet=${bal.walletCash} === 29670`);
            assert(Math.abs(bal.owedToYou - 405) <= 0.05, `Owner Phase2 owed=${bal.owedToYou} === 405`);
            assert(Math.abs(bal.youOwe - 80) <= 0.05, `Owner Phase2 iOwe=${bal.youOwe} === 80`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 20180) <= 0.05, `F1 Phase2 wallet=${bal.walletCash} === 20180`);
            assert(Math.abs(bal.owedToYou - 30) <= 0.05, `F1 Phase2 owed=${bal.owedToYou} === 30`);
            assert(Math.abs(bal.youOwe - 205) <= 0.05, `F1 Phase2 iOwe=${bal.youOwe} === 205`);
          },
        },
      ]);

      // =========================================================================
      // PHASE 3: >2 Negotiations (Counter-Proposal + 24h Limit + Cancel) + Partial & Full Waiver + Reminder + Extension Reject/Accept + Notifications Modal
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 3: >2 Negotiations (Counter + Limit 24h + Cancel) + Partial/Full Waiver + Reminder + Extension Reject/Accept + Notification Center + 15s Stability'));

      // Round 1: Owner (Creditor) proposes 140 on mainDebtNote
      const credMainCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await credMainCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      let negModal = ownPage.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('140');
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      // Round 2 (Counter-Proposal via UI 'مفاوضة'!): F1 reloads, sees PendingOnlineBanner by data-canonical-id, clicks 'مفاوضة' -> proposes 135!
      await reloadAndWaitRestore(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      const f1Mod1Banner = f1Page.locator(`section div.rounded-2xl[data-canonical-id="${mainCanonicalId}"]`).first();
      await f1Mod1Banner.waitFor({ state: 'visible', timeout: 8000 });
      await f1Mod1Banner.getByRole('button', { name: 'مفاوضة', exact: true }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('135');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      // Owner reloads, locates 135 counter-proposal banner, and clicks 'رفض' (Reject)
      await reloadAndWaitRestore(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownCounterBanner = ownPage.locator(`section div.rounded-2xl[data-canonical-id="${mainCanonicalId}"]`).first();
      await ownCounterBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => ownCounterBanner.getByRole('button', { name: 'رفض', exact: true }).click());

      // Round 3 (>2 edits!): F1 proposes 130 -> Owner accepts (125 -> 130)
      await reloadAndWaitRestore(f1Page);
      const f1MainCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1MainCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('130');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());

      await reloadAndWaitRestore(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownMod3Banner = ownPage.locator(`section div.rounded-2xl[data-canonical-id="${mainCanonicalId}"]`).first();
      await ownMod3Banner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/modify-debt', () => ownMod3Banner.getByRole('button', { name: 'قبول', exact: true }).click());

      // 24h 3-Round Negotiation Limit Enforcement Check via UI card on F1!
      await reloadAndWaitRestore(f1Page);
      const f1LimitCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      const limitModBtn = f1LimitCard.getByRole('button', { name: 'طلب تعديل المعاملة' });
      assert(await limitModBtn.isDisabled(), 'Feed card negotiation button disabled after 3 negotiation rounds within 24h');
      assert(
        (await f1LimitCard.getByText(/تم بلوغ الحد الأقصى|الحد الأقصى/).count()) > 0 ||
          String((await limitModBtn.getAttribute('title')) || '').includes('٢٤ ساعة'),
        'Feed card shows 24h 3-round negotiation limit message/title'
      );

      // Outgoing Modification Withdraw/Cancel ('سحب وإلغاء طلب التعديل') on datedDebtNote
      const f1DatedModCard = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1DatedModCard.getByRole('button', { name: 'طلب تعديل المعاملة' }).click();
      negModal = f1Page.locator('div.fixed.inset-0').last();
      await negModal.locator('input[type="number"]').fill('90');
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => negModal.locator('button[type="submit"]').click());
      const f1CancelMod = f1Page.locator(`section div.rounded-2xl[data-canonical-id="${datedCanonicalId}"]`).first();
      await f1CancelMod.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/transactions/modify-debt', () => f1CancelMod.getByRole('button', { name: 'سحب وإلغاء طلب التعديل' }).click());

      // Partial Waiver on mainDebtNote (130 -> 100, waive 30) via UI DebtReductionModal
      await reloadAndWaitRestore(ownPage);
      const credWaiveCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await credWaiveCard.getByRole('button', { name: 'تنازل' }).click();
      const waiveModal = ownPage.locator('div.fixed.inset-0').last();
      await waiveModal.getByRole('button', { name: /تخفيض جزء من الدين/ }).click();
      await waiveModal.locator('input[type="number"], input[inputmode="decimal"]').first().fill('30');
      await triggerAndWaitApi(ownPage, '/api/transactions/partial-repayment', () => waiveModal.getByRole('button', { name: 'تأكيد تخفيض الدين' }).click());

      // Full Waiver ('تنازل كامل') on a small dedicated F1 loan waiveFullNote (25 USD) via UI DebtReductionModal
      await createBilateralTxViaUI(ownPage, { kind: 'DEBT', flow: 'LEND', friendUsername: f1.user.username, amount: '25', note: waiveFullNote });
      await reloadAndWaitRestore(f1Page);
      await clickDesktopTab(f1Page, /سجل المعاملات/);
      const f1WaiveFullReq = f1Page.locator('section div.rounded-2xl', { hasText: waiveFullNote }).first();
      await f1WaiveFullReq.waitFor({ state: 'visible', timeout: 8000 });
      await f1WaiveFullReq.getByRole('button', { name: 'قبول', exact: true }).click();
      await confirmVerificationModal(f1Page, 'CONFIRM');

      await reloadAndWaitRestore(ownPage);
      const credFullWaiveCard = await ensureFeedCardExpanded(ownPage, waiveFullNote);
      await credFullWaiveCard.getByRole('button', { name: 'تنازل' }).click();
      const fullWaiveModal = ownPage.locator('div.fixed.inset-0').last();
      await fullWaiveModal.getByRole('button', { name: /تنازل كامل/ }).click();
      await triggerAndWaitApi(ownPage, '/api/transactions/partial-repayment', () => fullWaiveModal.getByRole('button', { name: 'تأكيد التنازل الكامل' }).click());

      // Creditor sends Manual Reminder on mainDebtNote
      const credRemCard = await ensureFeedCardExpanded(ownPage, mainDebtNote);
      await triggerAndWaitApi(ownPage, '/api/transactions/send-debt-reminder', () => credRemCard.getByRole('button', { name: 'تذكير' }).click());

      // Extension REJECT -> Extension ACCEPT on datedDebtNote via UI
      await reloadAndWaitRestore(f1Page);
      const f1ExtCard1 = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1ExtCard1.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      let extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+أسبوع' }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());

      await reloadAndWaitRestore(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtRejBanner = ownPage.locator(`section div.rounded-2xl[data-canonical-id="${datedCanonicalId}"]`).first();
      await ownExtRejBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtRejBanner.getByRole('button', { name: 'رفض التمديد' }).click());

      await reloadAndWaitRestore(f1Page);
      const f1ExtCard2 = await ensureFeedCardExpanded(f1Page, datedDebtNote);
      await f1ExtCard2.getByRole('button', { name: 'طلب تمديد المهلة' }).click();
      extModal = f1Page.locator('div.fixed.inset-0').last();
      await extModal.getByRole('button', { name: '+أسبوع' }).click();
      await triggerAndWaitApi(f1Page, '/api/transactions/extend-debt', () => extModal.locator('button[type="submit"]').click());

      await reloadAndWaitRestore(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const ownExtAccBanner = ownPage.locator(`section div.rounded-2xl[data-canonical-id="${datedCanonicalId}"]`).first();
      await ownExtAccBanner.waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(ownPage, '/api/transactions/extend-debt', () => ownExtAccBanner.getByRole('button', { name: 'موافقة على التمديد' }).click());

      // Verify notifications routing (Waiver & Reminder delivered ONLY to Debtor F1, NOT Creditor Owner!)
      const [ownNotifsP3, f1NotifsP3] = await Promise.all([getServerNotifs(owner), getServerNotifs(f1)]);
      assert(f1NotifsP3.some((n) => n.type === 'DEBT_REDUCED'), 'F1 (Debtor) received DEBT_REDUCED notification');
      assert(!ownNotifsP3.some((n) => n.type === 'DEBT_REDUCED'), 'Owner (Creditor) did NOT receive DEBT_REDUCED notification');
      assert(f1NotifsP3.some((n) => n.type === 'DEBT_REMINDER_RECEIVED'), 'F1 (Debtor) received manual DEBT_REMINDER_RECEIVED');
      assert(!ownNotifsP3.some((n) => n.type === 'DEBT_REMINDER_RECEIVED'), 'Owner (Creditor) did NOT receive manual DEBT_REMINDER_RECEIVED');

      // Test NotificationCenterModal UI on BOTH browsers: delete one notification & mark all read!
      const deletedF1NotifBeforeCount = f1NotifsP3.length;
      await f1Page.locator('button[title="الإشعارات والتنبيهات"]').first().click();
      const f1NotifModal = f1Page.locator('div.fixed.inset-0').last();
      await f1NotifModal.getByText('مركز الإشعارات والتنبيهات').waitFor({ state: 'visible', timeout: 8000 });
      await triggerAndWaitApi(f1Page, '/api/notifications/delete', () => f1NotifModal.locator('button[title="حذف هذا الإشعار"]').first().click());
      const f1MarkReadBtn = f1NotifModal.locator('button[title="تحديد الكل كمقروء"]').first();
      if ((await f1MarkReadBtn.count()) > 0) {
        await triggerAndWaitApi(f1Page, '/api/notifications/read', () => f1MarkReadBtn.click());
      }
      await f1Page.keyboard.press('Escape');
      if (await f1NotifModal.getByText('مركز الإشعارات والتنبيهات').isVisible().catch(() => false)) {
        await f1NotifModal.locator('button').first().click().catch(() => {});
      }

      await ownPage.locator('button[title="الإشعارات والتنبيهات"]').first().click();
      const ownNotifModal = ownPage.locator('div.fixed.inset-0').last();
      await ownNotifModal.getByText('مركز الإشعارات والتنبيهات').waitFor({ state: 'visible', timeout: 8000 });
      const ownDelNotifBtn = ownNotifModal.locator('button[title="حذف هذا الإشعار"]').first();
      if ((await ownDelNotifBtn.count()) > 0) {
        await triggerAndWaitApi(ownPage, '/api/notifications/delete', () => ownDelNotifBtn.click());
      }
      const ownMarkReadBtn = ownNotifModal.locator('button[title="تحديد الكل كمقروء"]').first();
      if ((await ownMarkReadBtn.count()) > 0) {
        await triggerAndWaitApi(ownPage, '/api/notifications/read', () => ownMarkReadBtn.click());
      }
      await ownPage.keyboard.press('Escape');
      if (await ownNotifModal.getByText('مركز الإشعارات والتنبيهات').isVisible().catch(() => false)) {
        await ownNotifModal.locator('button').first().click().catch(() => {});
      }

      const f1NotifsAfterCenter = await getServerNotifs(f1);
      assert(f1NotifsAfterCenter.length === deletedF1NotifBeforeCount - 1, `F1 notification deleted via UI (${f1NotifsAfterCenter.length} === ${deletedF1NotifBeforeCount - 1})`);
      assert(f1NotifsAfterCenter.every((n) => Boolean(n.read)), 'F1 all remaining notifications marked read via UI');

      // Net cash & debts after Phase 3 (including waiveFullNote 25 USD lend -> full waiver with zero fake cash):
      // Owner cash: 29670 - 5 - 25 = 29640. owedToYou: 380 (100 main + 80 dated + 200 F2); youOwe: 80 (30 F1 borNote + 50 F3).
      // F1 cash: 20180 + 5 + 25 = 20210. owedToYou: 30; youOwe: 180.
      await verifyDualBrowsersStability15s('Phase 3 (Negotiations + Waivers + Reminder + Extension + Notification Center)', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 29640) <= 0.05, `Owner Phase3 wallet=${bal.walletCash} === 29640`);
            assert(Math.abs(bal.owedToYou - 380) <= 0.05, `Owner Phase3 owed=${bal.owedToYou} === 380`);
            assert(Math.abs(bal.youOwe - 80) <= 0.05, `Owner Phase3 iOwe=${bal.youOwe} === 80`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          verifyFn: async (_r, bal, _srv, notifs) => {
            assert(Math.abs(bal.walletCash - 20210) <= 0.05, `F1 Phase3 wallet=${bal.walletCash} === 20210`);
            assert(Math.abs(bal.owedToYou - 30) <= 0.05, `F1 Phase3 owed=${bal.owedToYou} === 30`);
            assert(Math.abs(bal.youOwe - 180) <= 0.05, `F1 Phase3 iOwe=${bal.youOwe} === 180`);
            assert(notifs.every((n) => Boolean(n.read)), 'F1 notifications remain read across reload');
          },
        },
      ]);

      // =========================================================================
      // PHASE 4: Settlement Claim -> Bilateral Netting ('تصفية المقاصة') -> Full Settlement -> Archive #1/#2 -> Restore #1/#2 -> Unfriend
      // =========================================================================
      console.log(boldGreenText('\n▶ Phase 4: Settlement Claim -> Bilateral Netting -> Full Settle -> Archive/Restore 2x -> Unfriend + 15s Stability'));
      // 1. Debtor F1 sends partial settlement claim (40 USD) on mainDebtNote (100 -> 60) via UI
      const f1SettleCard = await ensureFeedCardExpanded(f1Page, mainDebtNote);
      await f1SettleCard.getByRole('button', { name: 'طلب تأكيد السداد' }).click();
      const f1SettleModal = f1Page.locator('div.fixed.inset-0').last();
      await f1SettleModal.locator('input[type="number"]').fill('40');
      await triggerAndWaitApi(f1Page, '/api/transactions/create-online', () => f1SettleModal.getByRole('button', { name: 'طلب تأكيد السداد' }).click());

      // Owner confirms F1's 40 USD settlement claim via UI PendingOnlineBanner
      await reloadAndWaitRestore(ownPage);
      await clickDesktopTab(ownPage, /سجل المعاملات/);
      const settleClaimBanner = ownPage.locator('section div.rounded-2xl', { hasText: f1.user.username }).filter({ hasText: /سداد|40/ }).first();
      await settleClaimBanner.waitFor({ state: 'visible', timeout: 8000 });
      await settleClaimBanner.getByRole('button', { name: /تأكيد استلام المبلغ وتصفية الدين/ }).click();
      await confirmVerificationModal(ownPage, 'CONFIRM');

      // 2. Bilateral Netting ('تصفية المقاصة') via Owner UI ContactCardList + SettleConfirmModal (offsets 30 USD borNote vs 60 USD mainDebtNote, ZERO cash change!)
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      const f1NetCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await f1NetCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await f1NetCard.getByRole('button', { name: 'تصفية المقاصة' }).count()) === 0) {
        await f1NetCard.locator('h4').first().click();
      }
      await f1NetCard.getByRole('button', { name: 'تصفية المقاصة' }).click();
      const netModal = ownPage.locator('div.fixed.inset-0').last();
      await netModal.getByRole('button', { name: /إجراء المقاصة/ }).click();
      await ownPage.waitForResponse((r) => r.url().includes('/api/debts/netting') && r.status() === 200, { timeout: 15000 }).catch(() => null);
      await ownPage.waitForTimeout(250);

      // 3. Owner settles remaining F1 open debts (mainDebtNote 30 + datedDebtNote 80 = 110 USD) via UI
      await reloadAndWaitRestore(ownPage);
      for (const noteTxt of [mainDebtNote, datedDebtNote]) {
        await clickDesktopTab(ownPage, /سجل المعاملات/);
        const c = ownPage.locator('div.rounded-2xl', { hasText: noteTxt }).first();
        await c.waitFor({ state: 'visible', timeout: 8000 });
        if ((await c.getByRole('button', { name: 'تأكيد السداد' }).count()) === 0) {
          await c.locator('> div').first().click();
        }
        if ((await c.getByRole('button', { name: 'تأكيد السداد' }).count()) > 0) {
          await c.getByRole('button', { name: 'تأكيد السداد' }).click();
          const modal = ownPage.locator('div.fixed.inset-0').last();
          await triggerAndWaitApi(ownPage, '/api/ledger/settle', () => modal.getByRole('button', { name: 'تأكيد السداد' }).click());
          await ownPage.waitForTimeout(160);
        }
      }

      // Sync both browsers after all F1 debts reach 0.00
      await verifyDualBrowsersStability15s('Phase 4a (Claim + Netting + Full Settlement)', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 29790) <= 0.05, `Owner PostSettle wallet=${bal.walletCash} === 29790`);
            assert(Math.abs(bal.owedToYou - 200) <= 0.05, `Owner PostSettle owed=${bal.owedToYou} === 200`);
            assert(Math.abs(bal.youOwe - 50) <= 0.05, `Owner PostSettle iOwe=${bal.youOwe} === 50`);
          },
        },
        {
          page: f1Page,
          auth: f1,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 20060) <= 0.05, `F1 PostSettle wallet=${bal.walletCash} === 20060`);
            assert(Math.abs(bal.owedToYou) <= 0.01, `F1 PostSettle owed=0`);
            assert(Math.abs(bal.youOwe) <= 0.01, `F1 PostSettle iOwe=0`);
          },
        },
      ]);

      // 4. Archive #1 -> 15s Stability -> Restore #1 -> 15s Stability -> Archive #2 -> 15s Stability -> Restore #2 -> 15s Stability
      for (let archR = 1; archR <= 2; archR++) {
        await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
        const f1Card = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
        await f1Card.waitFor({ state: 'visible', timeout: 8000 });
        if ((await f1Card.getByRole('button', { name: /أرشفة/ }).count()) === 0) {
          await f1Card.locator('h4').first().click();
        }
        await triggerAndWaitApi(ownPage, '/api/sync/backup', () => f1Card.getByRole('button', { name: /أرشفة/ }).click());
        await verifyDualBrowsersStability15s(`Phase 4 Archive #${archR}`, [
          {
            page: ownPage,
            auth: owner,
            verifyFn: async (_r, _b, srv) => {
              const c = (srv.body?.contacts || []).find((x) => String(x.username || x.name).includes(f1.user.username));
              assert(Boolean(c?.isArchived), `Owner Archive #${archR}: F1 isArchived=true`);
            },
          },
          { page: f1Page, auth: f1 },
        ]);

        await clickDesktopTab(ownPage, /الأرشيف/);
        const archF1Card = ownPage.locator('div.rounded-3xl', { hasText: f1.user.username }).first();
        await archF1Card.waitFor({ state: 'visible', timeout: 8000 });
        await triggerAndWaitApi(ownPage, '/api/sync/backup', () => archF1Card.getByRole('button', { name: 'استعادة' }).click());
        await verifyDualBrowsersStability15s(`Phase 4 Restore #${archR}`, [
          {
            page: ownPage,
            auth: owner,
            verifyFn: async (_r, _b, srv) => {
              const c = (srv.body?.contacts || []).find((x) => String(x.username || x.name).includes(f1.user.username));
              assert(Boolean(c) && !c.isArchived, `Owner Restore #${archR}: F1 isArchived=false`);
            },
          },
          { page: f1Page, auth: f1 },
        ]);
      }

      // 5. Mutual Unfriend F1 cleanly via Owner UI
      await clickDesktopTab(ownPage, /الأشخاص والأرصدة/);
      const ufCard = ownPage.locator('div.rounded-2xl', { hasText: f1.user.username }).first();
      await ufCard.waitFor({ state: 'visible', timeout: 8000 });
      if ((await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).count()) === 0) {
        await ufCard.locator('h4').first().click();
      }
      await ufCard.getByRole('button', { name: 'إلغاء الصداقة' }).click();
      await triggerAndWaitApi(ownPage, '/api/friends/remove', () => ownPage.getByRole('button', { name: 'تأكيد إلغاء الصداقة' }).click());

      // Expected Final Balances after Phase 4:
      // Owner cash: 29790; owedToYou = 200 (F2 only); youOwe = 50 (F3 only)!
      // F1 cash: 20060; owedToYou = 0; youOwe = 0!
      await verifyDualBrowsersStability15s('Phase 4 Final (Post-Unfriend + Multi-Friend Isolation)', [
        {
          page: ownPage,
          auth: owner,
          verifyFn: async (_r, bal, srv) => {
            assert(Math.abs(bal.walletCash - 29790) <= 0.05, `Owner Final wallet=${bal.walletCash} === 29790`);
            assert(Math.abs(bal.owedToYou - 200) <= 0.05, `Owner Final owed=${bal.owedToYou} === 200 (F2 preserved)`);
            assert(Math.abs(bal.youOwe - 50) <= 0.05, `Owner Final iOwe=${bal.youOwe} === 50 (F3 preserved)`);
            const contacts = srv.body?.contacts || [];
            assert(contacts.some((c) => String(c.username || c.name).includes(f2.user.username)), 'F2 intact after F1 unfriend');
            assert(contacts.some((c) => String(c.username || c.name).includes(f3.user.username)), 'F3 intact after F1 unfriend');
          },
        },
        {
          page: f1Page,
          auth: f1,
          verifyFn: async (_r, bal) => {
            assert(Math.abs(bal.walletCash - 20060) <= 0.05, `F1 Final wallet=${bal.walletCash} === 20060`);
            assert(Math.abs(bal.owedToYou) <= 0.01, `F1 Final owed=0`);
            assert(Math.abs(bal.youOwe) <= 0.01, `F1 Final iOwe=0`);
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
