import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const TARGET_URL = (process.env.SKELETON_TEST_URL || process.env.TEST_TARGET_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    return await import('/usr/local/share/bun-global/node_modules/playwright/index.mjs');
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function buildSeedScript({
  userId = 'u_skel_1',
  username = 'skel_user',
  email = 'skel@example.com',
  emailVerified = true,
  lang = 'ar',
  theme = 'dark',
  walletCash = 0,
  contacts = [],
  transactions = [],
  extraAccounts = [],
  corruptContactsCipher = false,
  hangIndexedDb = false,
  mockTurnstileMode = 'none',
  notifications = [],
} = {}) {
  const acc = {
    id: userId,
    name: 'Skel User',
    username,
    email,
    emailVerified,
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: new Date().toISOString(),
    mode: 'ONLINE',
    isCurrent: true,
  };
  const user = {
    id: userId,
    username,
    name: 'Skel User',
    email,
    emailVerified,
    walletCash,
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: acc.createdAt,
  };
  const settings = {
    language: lang,
    theme,
    currency: 'USD',
    walletCurrency: 'USD',
    secondaryCurrency: 'LBP',
    currentWalletCash: walletCash,
    hasManualBaseCash: walletCash > 0,
    security: {
      isEnabled: false,
      method: 'none',
      biometricsEnabled: false,
      hideBalances: false,
    },
  };

  return {
    acc,
    user,
    settings,
    accounts: [acc, ...extraAccounts],
    contacts,
    transactions,
    corruptContactsCipher,
    hangIndexedDb,
    mockTurnstileMode,
    notifications,
  };
}

function seedInitScript(data) {
  if (!data) return;
  if (data.hangIndexedDb && typeof window.indexedDB !== 'undefined') {
    try {
      window.indexedDB.open = () => new Promise(() => {});
    } catch {}
    try {
      Object.defineProperty(window.indexedDB, 'open', {
        configurable: true,
        value: () => ({}),
      });
    } catch {}
  }

  if (data.mockTurnstileMode === 'delayed-iframe') {
    window.turnstile = {
      render(container, opts) {
        setTimeout(() => {
          const iframe = document.createElement('iframe');
          iframe.title = 'mock-turnstile';
          iframe.width = '300';
          iframe.height = '65';
          container.appendChild(iframe);
          if (typeof opts?.callback === 'function') {
            opts.callback('mock_ts_token_123');
          }
        }, 250);
        return 'mock_wid_1';
      },
      remove() {},
    };
  }

  if (!window.sessionStorage.getItem('__skel_seeded__')) {
    window.sessionStorage.setItem('__skel_seeded__', '1');
    localStorage.clear();
    if (data.user) {
      localStorage.setItem('fairshare_auth_session_v1', JSON.stringify({ user: data.user }));
      localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(data.accounts));
      localStorage.setItem('fairshare_active_account_id_v1', data.acc.id);
      localStorage.setItem(`fairshare_settings_${data.acc.id}_ONLINE`, JSON.stringify(data.settings));
      localStorage.setItem('fairshare_settings_acc_current_ONLINE', JSON.stringify(data.settings));
      localStorage.setItem('fairshare_clean_settings_v1', JSON.stringify(data.settings));
      localStorage.setItem(`fairshare_wallet_cash_${data.acc.id}_ONLINE`, JSON.stringify(data.settings.currentWalletCash));
      if (data.corruptContactsCipher) {
        localStorage.setItem(`fairshare_contacts_${data.acc.id}_ONLINE`, 'fs_aes_v1:bad_iv:bad_cipher');
      } else {
        localStorage.setItem(`fairshare_contacts_${data.acc.id}_ONLINE`, JSON.stringify(data.contacts));
      }
      localStorage.setItem(`fairshare_txs_${data.acc.id}_ONLINE`, JSON.stringify(data.transactions));
      if (Array.isArray(data.notifications) && data.notifications.length > 0) {
        localStorage.setItem(`fairshare_notifications_${data.acc.id}`, JSON.stringify(data.notifications));
      }
    }
  }
}

async function main() {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const results = [];

  async function runTest(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS  ${name}`);
    } catch (err) {
      results.push({ name, ok: false, error: err?.message || String(err) });
      console.error(`FAIL  ${name}: ${err?.message || err}`);
    }
  }

  // 1. Boot skeleton + CSP check on delayed JS bundle
  await runTest('1. Boot skeleton renders immediately with zero CSP errors', async () => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const page = await ctx.newPage();
    const cspErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /content security policy|csp/i.test(msg.text())) {
        cspErrors.push(msg.text());
      }
    });
    await page.route('**/src/main.tsx*', async (route) => {
      await delay(500);
      await route.continue();
    });
    await page.goto(TARGET_URL, { waitUntil: 'commit' });
    await page.waitForSelector('[aria-label="Loading FairShare"]', { state: 'attached', timeout: 3000 });
    await page.waitForSelector('button', { timeout: 10000 });
    const bootStillVisible = await page.locator('[aria-label="Loading FairShare"]').count();
    assert.equal(bootStillVisible, 0, 'Boot skeleton should disappear after React mounts');
    assert.equal(cspErrors.length, 0, `CSP errors found: ${cspErrors.join(' | ')}`);
    await ctx.close();
  });

  // 2. Hung IndexedDB does not stall bootstrap forever
  await runTest('2. Hung indexedDB.open times out cleanly and mounts React', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      try {
        Object.defineProperty(window.indexedDB, 'open', {
          configurable: true,
          value: () => ({}),
        });
      } catch {}
    });
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button', { timeout: 7000 });
    assert.equal(await page.locator('[aria-label="Loading FairShare"]').count(), 0);
    await ctx.close();
  });

  // 3. Corrupt fs_aes_v1 vault ciphertext never loops forever
  await runTest('3. Corrupt fs_aes_v1 contacts ciphertext exits skeleton cleanly', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(
      seedInitScript,
      buildSeedScript({ corruptContactsCipher: true })
    );
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header', { timeout: 10000 });
    await delay(1000);
    const contactSkel = await page.locator('[aria-label="Loading contacts"]').count();
    assert.equal(contactSkel, 0, 'Contacts skeleton should not remain stuck on corrupt ciphertext');
    await ctx.close();
  });

  // 4. HeaderBalanceSkeleton visible and > 0px width on 360px Arabic mobile
  await runTest('4. HeaderBalanceSkeleton never crushes to 0px on 360px Arabic mobile', async () => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
    const page = await ctx.newPage();
    let releaseRestore;
    const restoreHeld = new Promise((r) => { releaseRestore = r; });
    await page.route('**/api/sync/restore*', async (route) => {
      await restoreHeld;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(
      seedInitScript,
      buildSeedScript({ lang: 'ar', walletCash: 0, contacts: [], transactions: [] })
    );
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header .animate-pulse', { timeout: 10000 });
    const widths = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('header span.animate-pulse')).map((el) => {
        const rect = el.getBoundingClientRect();
        return { w: rect.width, h: rect.height, cls: el.className };
      });
    });
    assert.ok(widths.length >= 6, `Expected >= 6 balance skeletons, got ${widths.length}`);
    for (const item of widths) {
      assert.ok(item.w >= 30, `Header skeleton crushed too narrow (${item.w}px): ${item.cls}`);
      assert.ok(item.h >= 10, `Header skeleton height too small (${item.h}px): ${item.cls}`);
    }
    releaseRestore();
    await delay(500);
    await ctx.close();
  });

  // 5. Cached walletCash=500 is NOT hidden behind balance skeleton during slow restore
  await runTest('5. Cached walletCash=500 stays visible during slow restore', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await delay(3000);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 500 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(
      seedInitScript,
      buildSeedScript({ lang: 'en', walletCash: 500, contacts: [], transactions: [] })
    );
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header', { timeout: 10000 });
    await delay(400);
    const headerText = await page.locator('header').innerText();
    assert.ok(headerText.includes('500'), `Expected cached balance 500 to stay visible, got: ${headerText}`);
    await ctx.close();
  });

  // 6. Accessibility: no nested role="status" + aria-label + prefers-reduced-motion
  await runTest('6. Skeletons have aria-label, no nested role="status", and respect reduced motion', async () => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await delay(4000);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(
      seedInitScript,
      buildSeedScript({ lang: 'en', walletCash: 0 })
    );
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[role="status"]', { timeout: 10000 });
    const a11yReport = await page.evaluate(() => {
      const statuses = Array.from(document.querySelectorAll('[role="status"]'));
      const nested = statuses.filter((el) => el.parentElement?.closest('[role="status"]')).length;
      const unlabeled = statuses.filter((el) => !el.getAttribute('aria-label') && !el.querySelector('.sr-only')).length;
      const pulsingAnims = Array.from(document.querySelectorAll('.animate-pulse')).map(
        (el) => getComputedStyle(el).animationName
      );
      return { count: statuses.length, nested, unlabeled, pulsingAnims };
    });
    assert.ok(a11yReport.count > 0, 'Expected at least one role="status" skeleton');
    assert.equal(a11yReport.nested, 0, 'Found nested role="status" elements');
    assert.equal(a11yReport.unlabeled, 0, 'Found unlabeled role="status" skeletons');
    for (const anim of a11yReport.pulsingAnims) {
      assert.equal(anim, 'none', `Expected reduced-motion to disable animate-pulse, got ${anim}`);
    }
    await ctx.close();
  });

  // 7. NotificationCenterModal shows empty state when notifications are empty even during slow restore
  await runTest('7. NotificationCenterModal shows empty state immediately instead of stuck skeleton', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await delay(5000);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(seedInitScript, buildSeedScript({ lang: 'en' }));
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Notifications & Alerts').click();
    await page.getByText('No notifications right now').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[aria-label="Loading notifications"]').count(), 0);
    await ctx.close();
  });

  // 8. Unverified account banner visible even when /api/auth/me is slow/failing
  await runTest('8. Unverified account banner stays visible when server check fails', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/me*', async (route) => {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false }) });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(seedInitScript, buildSeedScript({ lang: 'en', emailVerified: false }));
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByText('Account Not Verified Yet').waitFor({ timeout: 8000 });
    await ctx.close();
  });

  // 9. AccountSecurityView shows single real account instead of 2 fake skeletons
  await runTest('9. AccountSecurityView never hides a single real account behind skeletons', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await page.route('**/api/sync/restore*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/sync/get-accounts*', async (route) => {
      await delay(3000);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, accounts: [] }) });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.addInitScript(seedInitScript, buildSeedScript({ lang: 'en' }));
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.locator('aside button').filter({ hasText: /Account|Security/i }).first().click();
    await page.getByText('@skel_user').first().waitFor({ timeout: 8000 });
    assert.equal(await page.locator('[aria-label="Loading saved accounts"]').count(), 0);
    await ctx.close();
  });

  // 10. FriendRequestsModal partial failure (status fails -> Retry works)
  await runTest('10. FriendRequestsModal handles status failure with Retry recovery', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    let statusCalls = 0;
    await page.route('**/api/sync/restore*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, contacts: [], transactions: [], walletCash: 0 }),
      });
    });
    await page.route('**/api/auth/validate-session*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });
    await page.route('**/api/friends/requests*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, incoming: [], friends: [] }),
      });
    });
    await page.route('**/api/friends/status*', async (route) => {
      statusCalls += 1;
      if (statusCalls === 1) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false }) });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, remainingDailyQuota: 30, dailyQuotaTotal: 30, isBanned: false, emailVerified: true }),
        });
      }
    });
    await page.addInitScript(seedInitScript, buildSeedScript({ lang: 'en' }));
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Friend Requests/i }).first().click();
    await page.getByRole('button', { name: /Send Request/i }).waitFor({ timeout: 8000 });
    await page.getByRole('button', { name: /Send Request/i }).click();
    await page.getByText('Failed to check sending status. Please try again.').waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Retry' }).click();
    await page.locator('input[placeholder*="username" i]').waitFor({ timeout: 5000 });
    await ctx.close();
  });

  // 11. Built dist/index.html CSS matches dist/sw.js precache
  await runTest('11. dist/index.html CSS asset exists and is precached in dist/sw.js', async () => {
    const htmlPath = path.resolve('dist/index.html');
    const swPath = path.resolve('dist/sw.js');
    assert.ok(fs.existsSync(htmlPath), 'dist/index.html missing (run npm run build)');
    assert.ok(fs.existsSync(swPath), 'dist/sw.js missing (run npm run build)');
    const html = fs.readFileSync(htmlPath, 'utf8');
    const sw = fs.readFileSync(swPath, 'utf8');
    const cssMatches = html.match(/\/assets\/[^"']+\.css/g) || [];
    assert.ok(cssMatches.length > 0, 'No CSS asset found in dist/index.html');
    for (const cssUrl of cssMatches) {
      const rel = cssUrl.replace(/^\//, '');
      assert.ok(fs.existsSync(path.resolve('dist', rel)), `Missing built CSS file: dist/${rel}`);
      assert.ok(sw.includes(rel), `CSS file not precached in dist/sw.js: ${rel}`);
    }
    assert.ok(sw.includes('index.html'), 'index.html not precached in dist/sw.js');
  });

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSkeleton E2E Summary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
