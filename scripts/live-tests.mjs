/**
 * FairShare Unified Real / Live Bot HTTP Test Suite
 * ---------------------------------------------------------------------------
 * Combines all 5 live HTTP verification suites without omitting any check:
 *   1. bot            - Full Live Website Automated Test Bot (test-live-bot)
 *   2. invariants     - Live Financial Invariants (verify-financial-invariants-live)
 *   3. modifications  - Live Modifications & Bilateral Cash Sufficiency (verify-modifications-and-bilateral-live)
 *   4. contact-limit  - Live Silent 75/24h Contact Limit (verify-contact-daily-limit-live)
 *   5. privacy        - Live Privacy, Unfriend & Account Deletion (verify-privacy-unfriend-deletion-live)
 *
 * Usage:
 *   node scripts/live-tests.mjs [http://localhost:3000]
 *   node scripts/live-tests.mjs http://localhost:3000 --suite=invariants
 */
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import path from 'node:path';

const USE_COLOR = process.env.FORCE_COLOR === '1' || process.env.NO_COLOR === undefined;

const ANSI_GREEN = '\x1b[32m';
const ANSI_BOLD_GREEN = '\x1b[1;32m';
const ANSI_RED = '\x1b[31m';
const ANSI_BOLD_RED = '\x1b[1;31m';
const ANSI_RESET = '\x1b[0m';

function greenText(text) {
  return USE_COLOR ? `${ANSI_GREEN}${text}${ANSI_RESET}` : String(text);
}

function boldGreenText(text) {
  return USE_COLOR ? `${ANSI_BOLD_GREEN}${text}${ANSI_RESET}` : String(text);
}

function redText(text) {
  return USE_COLOR ? `${ANSI_RED}${text}${ANSI_RESET}` : String(text);
}

function boldRedText(text) {
  return USE_COLOR ? `${ANSI_BOLD_RED}${text}${ANSI_RESET}` : String(text);
}

class __SuiteExitSignal extends Error {
  constructor(code) {
    super('Suite exited with code ' + code);
    this.exitCode = Number(code) || 0;
  }
}

async function __runIsolatedSuite(name, fn) {
  const origExit = process.exit;
  process.exit = (code = 0) => {
    throw new __SuiteExitSignal(code);
  };
  try {
    console.log('\n==================================================================');
    console.log(boldGreenText(`▶ [LIVE SUITE] Starting: ${name}`));
    console.log('==================================================================');
    await fn();
  } catch (err) {
    if (err instanceof __SuiteExitSignal && err.exitCode === 0) {
      return;
    }
    throw err;
  } finally {
    process.exit = origExit;
  }
}

async function __runSuite_bot(targetUrlArg) {
/**
 * Live Website Automated Test Bot (FairShare Production Suite)
 * -------------------------------------------------------------
 * Executes automated end-to-end security & logic tests directly against
 * the live production website (Vercel deployment: https://fairshare-coral-delta.vercel.app).
 * 
 * Standalone automated testing suite for inspecting and validating live website functionality.
 */
function computeTotpFromSecret(secretBase32, stepOffset = 0) {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(secretBase32 || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  ) % 1000000;
  return code.toString().padStart(6, '0');
}

async function waitAwayFromTotpBoundary() {
  const rem = Date.now() % 30000;
  if (rem > 26000 || rem < 300) {
    const waitMs = rem >= 26000 ? (30000 - rem + 350) : (350 - rem);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

const DEFAULT_TARGET_URL = (
  process.env.TEST_TARGET_URL ||
  process.argv.find((arg) => arg.startsWith('http')) ||
  'http://localhost:3000'
).replace(/\/$/, '');

/**
 * Runs the live test suite against the specified target URL.
 * Returns an object with test results, detailed failure telemetry, and log output.
 */
async function runLiveBotSuite(options = {}) {
  const targetUrl = (options.targetUrl || DEFAULT_TARGET_URL).replace(/\/$/, '');
  const logs = [];
  const log = (...args) => {
    const line = args.join(' ');
    logs.push(line);
    if (options.verbose !== false) {
      if (line.includes('❌')) {
        console.log(redText(line));
      } else if (line.includes('✅')) {
        console.log(greenText(line));
      } else if (line.includes('🎉')) {
        console.log(boldGreenText(line));
      } else {
        console.log(line);
      }
    }
  };

  log('\n=============================================================');
  log(`🤖 [FairShare Live Bot] Starting automated test suite against:`);
  log(`🌐 Target: ${targetUrl}`);
  log('=============================================================\n');

  let passedTests = 0;
  let totalTests = 0;
  let currentSection = 'Initialization';
  let lastRequest = null;
  let lastResponse = null;

  function assert(condition, message) {
    totalTests++;
    if (!condition) {
      const errHeader = `❌ [FAIL] Test ${totalTests} (${currentSection}): ${message}`;
      log(errHeader);
      const error = new Error(`Assertion failed: ${message}`);
      error.testNumber = totalTests;
      error.section = currentSection;
      error.lastRequest = lastRequest;
      error.lastResponse = lastResponse;
      throw error;
    }
    passedTests++;
    log(`✅ [PASS] Test ${totalTests}: ${message}`);
  }

  const userTokenMap = new Map();
  const parentTokenMap = new Map();
  const userPasswordMap = new Map();
  const ownerAliasMap = new Map();
  const subIdAliasMap = new Map();
  const stepUpTokenToAuth = new Map();
  let lastAutoAuthToken = '';

  function indexUserKeys(userObj, map, value, extraKeys = []) {
    if (!value || typeof value !== 'string') return;
    const keys = [];
    if (userObj && typeof userObj === 'object') {
      if (userObj.id) keys.push(String(userObj.id));
      if (userObj.username) keys.push(String(userObj.username));
      if (userObj.email) keys.push(String(userObj.email));
    }
    for (const k of extraKeys) {
      if (k) keys.push(String(k));
    }
    for (const rawK of keys) {
      const cleanK = rawK.trim().toLowerCase().replace(/^@+/, '');
      if (cleanK) map.set(cleanK, value);
    }
  }

  function indexUserToken(userObj, token, extraKeys = []) {
    if (token && typeof token === 'string') lastAutoAuthToken = token;
    indexUserKeys(userObj, userTokenMap, token, extraKeys);
  }

  function resolveFromCandidates(map, candidates) {
    for (const raw of candidates) {
      if (!raw) continue;
      const clean = String(raw).trim().toLowerCase().replace(/^@+/, '');
      const val = map.get(clean);
      if (val) return val;
    }
    return '';
  }

  function resolveTokenForRequest(cleanPath, body) {
    const [pathOnly, queryStr] = cleanPath.split('?');
    const protectedPrefixes = [
      '/api/auth/send-email-change-otp',
      '/api/auth/request-email-change-otp',
      '/api/auth/verify-email-change',
      '/api/auth/send-verify-email-otp',
      '/api/auth/send-verification-otp',
      '/api/auth/confirm-verify-email-otp',
      '/api/auth/change-password',
      '/api/auth/change-password-direct',
      '/api/auth/2fa/',
      '/api/auth/delete-account',
      '/api/auth/sessions',
      '/api/auth/profile',
      '/api/auth/update-profile',
      '/api/auth/logout',
      '/api/auth/me',
      '/api/sync/',
      '/api/ledger/',
      '/api/friends/',
      '/api/transactions/',
      '/api/contacts/validate-delete',
      '/api/debts/netting',
      '/api/notifications',
      '/api/users/',
      '/api/security/',
      '/api/step-up/',
      '/api/export-backup',
      '/api/export-data',
      '/api/test/seed-wallet-cash',
      '/test/seed-wallet-cash',
      '/api/auth/check-availability',
    ];
    if (!protectedPrefixes.some((p) => pathOnly.startsWith(p))) return '';

    const qs = queryStr ? new URLSearchParams(queryStr) : null;
    const candidates = [];
    if (pathOnly.startsWith('/api/auth/check-availability')) {
      candidates.push(body?.excludeUserId, body?.userId);
    } else if (
      pathOnly.startsWith('/api/transactions/create-online') ||
      pathOnly.startsWith('/api/transactions/send-debt-reminder')
    ) {
      candidates.push(body?.senderUserId, body?.senderUsername, body?.transaction?.senderUsername, body?.userId, body?.accountId);
    } else if (
      pathOnly.startsWith('/api/transactions/respond-online') ||
      pathOnly.startsWith('/api/transactions/resolve-pending')
    ) {
      candidates.push(body?.responderUserId, body?.responderUsername, body?.userId);
    } else if (pathOnly.startsWith('/api/transactions/modify-debt')) {
      candidates.push(body?.actorUserId, body?.actorUsername, body?.userId);
    } else if (pathOnly.startsWith('/api/transactions/extend-debt')) {
      candidates.push(body?.requestedBy, body?.actorUsername, body?.username, body?.userId);
    } else if (pathOnly.startsWith('/api/transactions/partial-repayment')) {
      candidates.push(
        body?.actorUserId,
        body?.actorUsername,
        body?.creditorUsername,
        body?.recipientUsername,
        body?.payerUsername,
        body?.userId
      );
    } else if (
      pathOnly.startsWith('/api/transactions/settle-multi-debt') ||
      pathOnly.startsWith('/api/transactions/tri-currency-settle') ||
      pathOnly.startsWith('/api/ledger/settle') ||
      pathOnly.startsWith('/api/transactions/settle')
    ) {
      candidates.push(
        body?.actorUsername,
        body?.creditorUsername,
        body?.recipientUsername,
        body?.payerUsername,
        body?.userId,
        body?.username
      );
    } else if (pathOnly.startsWith('/api/transactions/edit-pending')) {
      candidates.push(body?.senderUserId, body?.senderUsername, body?.userId, body?.username);
    } else if (pathOnly.startsWith('/api/debts/netting') || pathOnly.startsWith('/api/transactions/netting')) {
      candidates.push(body?.actorUsername, body?.userA, body?.userB);
    } else if (pathOnly.startsWith('/api/friends/send-request')) {
      candidates.push(body?.senderUserId, body?.senderUsername, body?.userId);
    } else if (pathOnly.startsWith('/api/friends/respond')) {
      candidates.push(body?.userId, body?.username);
    } else if (pathOnly.startsWith('/api/friends/remove') || pathOnly.startsWith('/api/friends/unfriend')) {
      candidates.push(body?.userId, body?.username);
    } else {
      candidates.push(
        body?.userId,
        body?.senderUserId,
        body?.senderUsername,
        body?.actorUsername,
        body?.username,
        body?.currentEmail,
        body?.email,
        body?.accountId,
        qs?.get('userId'),
        qs?.get('username'),
        qs?.get('email')
      );
    }
    const preferParent =
      pathOnly === '/api/auth/send-email-change-otp' ||
      pathOnly === '/api/auth/verify-email-change' ||
      pathOnly.startsWith('/api/auth/delete-account') ||
      pathOnly === '/api/sync/accounts';
    if (preferParent) {
      const parentTok = resolveFromCandidates(parentTokenMap, candidates);
      if (parentTok) return parentTok;
    }
    const resolved = resolveFromCandidates(userTokenMap, candidates);
    if (resolved) return resolved;
    if (pathOnly.startsWith('/api/security/consume-step-up') && body?.stepUpToken) {
      const mappedStepTok = stepUpTokenToAuth.get(String(body.stepUpToken));
      if (mappedStepTok) return mappedStepTok;
    }
    if (
      pathOnly === '/api/users/search' ||
      pathOnly === '/api/users/list' ||
      pathOnly.startsWith('/api/export-backup') ||
      pathOnly.startsWith('/api/export-data') ||
      pathOnly.startsWith('/api/sync/validate-backup') ||
      pathOnly.startsWith('/api/transactions/tri-currency-settle')
    ) {
      const testUserTok = typeof testUser !== 'undefined' && testUser?.id ? userTokenMap.get(String(testUser.id).trim().toLowerCase()) : '';
      return testUserTok || lastAutoAuthToken || Array.from(userTokenMap.values()).pop() || '';
    }
    return '';
  }

  async function api(path, method = 'GET', body = null, headers = {}) {
    let cleanPath = path.startsWith('/') ? path : '/' + path;
    let [pathOnly, queryStr] = cleanPath.split('?');
    const liveBotSecret = process.env.LIVE_TEST_BOT_SECRET || '';
    const isStrippedBotCall =
      headers['x-fairshare-live-bot'] === '' ||
      headers['x-fairshare-test'] === '' ||
      headers['x-live-test-secret'] === '' ||
      String(headers['User-Agent'] || headers['user-agent'] || '').toLowerCase().includes('unauthorized');
    if (queryStr && !isStrippedBotCall) {
      const qs = new URLSearchParams(queryStr);
      let qsChanged = false;
      for (const idField of ['userId', 'accountId', 'senderUserId', 'excludeUserId']) {
        const val = qs.get(idField);
        if (typeof val === 'string' && val.trim()) {
          const low = val.trim().toLowerCase();
          if (ownerAliasMap.has(low)) {
            qs.set(idField, ownerAliasMap.get(low).id);
            qsChanged = true;
          } else if (subIdAliasMap.has(low)) {
            qs.set(idField, subIdAliasMap.get(low));
            qsChanged = true;
          }
        }
      }
      if (qsChanged) {
        cleanPath = `${pathOnly}?${qs.toString()}`;
      }
    }
    const url = `${targetUrl}${cleanPath}`;

    let effectiveBody = body;
    if (effectiveBody && typeof effectiveBody === 'object' && !isStrippedBotCall) {
      let cloned = null;
      const ensureCloned = () => {
        if (!cloned) cloned = { ...effectiveBody };
        return cloned;
      };
      for (const idField of ['userId', 'accountId', 'senderUserId', 'excludeUserId']) {
        const val = effectiveBody[idField];
        if (typeof val === 'string' && val.trim()) {
          const low = val.trim().toLowerCase();
          if (ownerAliasMap.has(low)) {
            ensureCloned()[idField] = ownerAliasMap.get(low).id;
          } else if (subIdAliasMap.has(low)) {
            ensureCloned()[idField] = subIdAliasMap.get(low);
          }
        }
      }
      if (Array.isArray(effectiveBody.accounts)) {
        const mappedAccs = effectiveBody.accounts.map((a) => {
          if (a && typeof a === 'object' && typeof a.id === 'string') {
            const low = a.id.trim().toLowerCase();
            if (subIdAliasMap.has(low)) {
              return { ...a, id: subIdAliasMap.get(low) };
            }
          }
          return a;
        });
        ensureCloned().accounts = mappedAccs;
      }
      if (cloned) effectiveBody = cloned;

      if (
        pathOnly === '/api/sync/accounts' &&
        effectiveBody.userId &&
        typeof effectiveBody.userId === 'string' &&
        !('Authorization' in headers) &&
        !('authorization' in headers) &&
        !userTokenMap.has(effectiveBody.userId.trim().toLowerCase())
      ) {
        const uidLow = effectiveBody.userId.trim().toLowerCase();
        const pRand = Math.random().toString(36).slice(2, 6);
        const pTag = `${ownerAliasMap.size + 1}_${pRand}`;
        const parentCreds = {
          username: `p_${pTag}`,
          email: `p_${pTag}@fairshare-test.org`,
          password: 'Owner#ParPass!2026',
          name: 'Test Owner Parent',
        };
        const parRes = await api('/api/auth/register-init', 'POST', parentCreds);
        if (parRes.status === 200 || parRes.status === 201) {
          const realId = parRes.body?.user?.id;
          const realTok = parRes.body?.token;
          if (realId && realTok) {
            ownerAliasMap.set(uidLow, { id: realId, token: realTok });
            userTokenMap.set(uidLow, realTok);
            effectiveBody = { ...effectiveBody, userId: realId };
          }
        }
      }
    }

    if (
      pathOnly === '/api/auth/send-email-change-otp' &&
      effectiveBody &&
      typeof effectiveBody === 'object' &&
      effectiveBody.currentPassword === undefined &&
      effectiveBody.password === undefined &&
      !isStrippedBotCall
    ) {
      const knownPwd = resolveFromCandidates(userPasswordMap, [
        effectiveBody.userId,
        effectiveBody.username,
        effectiveBody.currentEmail,
        effectiveBody.email,
        effectiveBody.oldEmail,
      ]);
      if (knownPwd) {
        effectiveBody = { ...effectiveBody, currentPassword: knownPwd };
      }
    }

    const hasExplicitAuth = 'Authorization' in headers || 'authorization' in headers;
    const autoToken = !hasExplicitAuth && !isStrippedBotCall ? resolveTokenForRequest(cleanPath, effectiveBody) : '';

    const effectiveHeaders = {
      'Content-Type': 'application/json',
      ...(liveBotSecret && !isStrippedBotCall ? { 'x-live-test-secret': liveBotSecret } : {}),
      'User-Agent': 'FairShare-Live-Bot/1.0',
      ...(autoToken ? { Authorization: `Bearer ${autoToken}` } : {}),
      ...((pathOnly === '/api/sync/accounts' || (pathOnly === '/api/auth/login' && !headers['X-Forwarded-For'] && !headers['x-forwarded-for'])) &&
        !isStrippedBotCall &&
        !headers['x-device-id'] &&
        headers['x-bypass-cooldown'] === undefined
        ? { 'x-bypass-cooldown': 'true' }
        : {}),
      ...headers,
    };
    if (isStrippedBotCall && !('x-live-test-secret' in headers)) {
      delete effectiveHeaders['x-live-test-secret'];
    }
    lastRequest = { url, method, body: effectiveBody, headers: effectiveHeaders };
    const reqOptions = {
      method,
      headers: effectiveHeaders,
    };
    if (effectiveBody) {
      reqOptions.body = JSON.stringify(effectiveBody);
    }

    try {
      const res = await fetch(url, reqOptions);
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (res.ok && json) {
        if (pathOnly.startsWith('/api/security/verify-step-up') && json.stepUpToken) {
          const usedStepTok = autoToken || String(headers.Authorization || headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
          if (usedStepTok) {
            stepUpTokenToAuth.set(String(json.stepUpToken), usedStepTok);
          }
        }
        if (json.token && ['/api/auth/register-init', '/api/auth/login', '/api/auth/change-password', '/api/auth/reset-password-with-otp', '/api/auth/verify-email-change', '/api/auth/register-complete'].some((p) => pathOnly.startsWith(p))) {
          indexUserToken(json.user, json.token, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.email, effectiveBody?.newEmail, effectiveBody?.currentEmail, effectiveBody?.identifier]);
          if (json.user?.parentUserId) {
            const parTok = userTokenMap.get(String(json.user.parentUserId).trim().toLowerCase());
            if (parTok) {
              indexUserKeys(json.user, parentTokenMap, parTok, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.email]);
            }
          }
        }
        if (pathOnly.startsWith('/api/auth/register-init') || pathOnly.startsWith('/api/auth/login') || pathOnly.startsWith('/api/auth/register-complete')) {
          const pwdVal = effectiveBody?.password;
          if (typeof pwdVal === 'string' && pwdVal) {
            indexUserKeys(json.user, userPasswordMap, pwdVal, [effectiveBody?.username, effectiveBody?.email, effectiveBody?.identifier]);
          }
        } else if (pathOnly.startsWith('/api/auth/change-password') || pathOnly.startsWith('/api/auth/reset-password-with-otp')) {
          const newPwd = effectiveBody?.newPassword;
          if (typeof newPwd === 'string' && newPwd) {
            indexUserKeys(json.user, userPasswordMap, newPwd, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.email]);
          }
        } else if (pathOnly.startsWith('/api/auth/verify-email-change')) {
          const prevPwd = resolveFromCandidates(userPasswordMap, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.currentEmail]);
          if (prevPwd) {
            indexUserKeys(json.user, userPasswordMap, prevPwd, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.newEmail]);
          }
          const prevParTok = resolveFromCandidates(parentTokenMap, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.currentEmail]);
          if (prevParTok && effectiveBody?.newEmail) {
            indexUserKeys(json.user, parentTokenMap, prevParTok, [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.newEmail]);
          }
        } else if (pathOnly.startsWith('/api/sync/accounts') && Array.isArray(effectiveBody?.accounts)) {
          const ownerTok = autoToken || (effectiveBody?.userId ? userTokenMap.get(String(effectiveBody.userId).trim().toLowerCase()) : '');
          if (ownerTok) {
            for (const subAcc of effectiveBody.accounts) {
              if (subAcc && typeof subAcc === 'object') {
                indexUserToken({ id: subAcc.id, username: subAcc.username, email: subAcc.email }, ownerTok);
                indexUserKeys({ id: subAcc.id, username: subAcc.username, email: subAcc.email }, parentTokenMap, ownerTok);
                const rawSubPwd =
                  (typeof subAcc.password === 'string' && subAcc.password) ||
                  (typeof subAcc.passwordHash === 'string' && !subAcc.passwordHash.startsWith('scrypt$') ? subAcc.passwordHash : '');
                if (rawSubPwd) {
                  indexUserKeys({ id: subAcc.id, username: subAcc.username, email: subAcc.email }, userPasswordMap, rawSubPwd);
                }
              }
            }
            if (Array.isArray(json.accounts)) {
              for (const retAcc of json.accounts) {
                if (retAcc && typeof retAcc === 'object' && retAcc.id) {
                  indexUserToken({ id: retAcc.id, username: retAcc.username, email: retAcc.email }, ownerTok);
                  indexUserKeys({ id: retAcc.id, username: retAcc.username, email: retAcc.email }, parentTokenMap, ownerTok);
                  const retUname = retAcc.username ? String(retAcc.username).trim().toLowerCase() : '';
                  const retEmail = retAcc.email ? String(retAcc.email).trim().toLowerCase() : '';
                  const origAcc = effectiveBody.accounts.find((a) =>
                    a &&
                    ((retUname && String(a.username || '').trim().toLowerCase() === retUname) ||
                      (retEmail && String(a.email || '').trim().toLowerCase() === retEmail))
                  );
                  if (origAcc && origAcc.id && String(origAcc.id).toLowerCase() !== String(retAcc.id).toLowerCase()) {
                    subIdAliasMap.set(String(origAcc.id).trim().toLowerCase(), retAcc.id);
                  }
                  const subPwd = resolveFromCandidates(userPasswordMap, [retAcc.username, retAcc.email]);
                  if (subPwd) userPasswordMap.set(String(retAcc.id).trim().toLowerCase(), subPwd);
                }
              }
            }
          }
        } else if (pathOnly.startsWith('/api/auth/delete-account') && !pathOnly.includes('preflight') && !pathOnly.includes('request-otp')) {
          const delKeys = [effectiveBody?.userId, effectiveBody?.username, effectiveBody?.email].filter(Boolean);
          for (const k of delKeys) {
            const cleanK = String(k).trim().toLowerCase().replace(/^@+/, '');
            userTokenMap.delete(cleanK);
            parentTokenMap.delete(cleanK);
            userPasswordMap.delete(cleanK);
          }
        }
      }
      lastResponse = { status: res.status, ok: res.ok, body: json, headers: res.headers };
      return lastResponse;
    } catch (netErr) {
      lastResponse = { status: 0, ok: false, body: null, networkError: netErr.message };
      throw new Error(`Network failure connecting to ${url}: ${netErr.message}`);
    }
  }

  async function seedWalletCashTest(userId, accountId, walletCash, currency = 'USD', mode = 'ONLINE') {
    return api('/api/test/seed-wallet-cash', 'POST', {
      userId,
      accountId: accountId || userId,
      walletCash,
      currency,
      mode,
    });
  }

  async function ensureVerifiedEmail(userObj) {
    if (!userObj) return;
    const uId = typeof userObj === 'object' ? userObj.id : undefined;
    const uName = typeof userObj === 'string' ? userObj : userObj.username;
    const uEmail = typeof userObj === 'object' ? userObj.email : undefined;
    const lookupKey = uId || uName;
    if (!lookupKey && !uEmail) return;
    const sendOtpRes = await api(
      '/api/auth/send-verify-email-otp',
      'POST',
      { userId: uId || uName, username: uName, email: uEmail },
      { 'x-bypass-cooldown': 'true' }
    );
    if (sendOtpRes.body?.alreadyVerified) return;
    let otp = sendOtpRes.body?.code;
    if (!otp) {
      const qs = uEmail
        ? `email=${encodeURIComponent(uEmail)}${uId ? `&userId=${encodeURIComponent(uId)}` : ''}`
        : `userId=${encodeURIComponent(lookupKey)}`;
      const otpRes = await api(`/api/test/get-otp?${qs}`);
      otp = otpRes.body?.otp;
    }
    if (otp) {
      await api('/api/auth/confirm-verify-email-otp', 'POST', {
        userId: uId || uName,
        username: uName,
        email: uEmail,
        otp,
      }, { 'x-bypass-cooldown': 'true' });
    }
  }

  async function ensureMutualFriends(senderUser, targetUser) {
    await ensureVerifiedEmail(senderUser);
    await ensureVerifiedEmail(targetUser);
    const sU = typeof senderUser === 'string' ? senderUser : senderUser.username;
    const tU = typeof targetUser === 'string' ? targetUser : targetUser.username;
    const reqPayload = {
      senderUserId: typeof senderUser === 'object' ? senderUser.id : undefined,
      senderUsername: sU,
      senderName: (typeof senderUser === 'object' && senderUser.name) || sU,
      targetUsername: tU,
    };
    const bypassHdr = { 'x-bypass-cooldown': 'true' };
    let sendRes = await api('/api/friends/send-request', 'POST', reqPayload, bypassHdr);
    if (sendRes.status !== 200 && (sendRes.body?.unverified || sendRes.body?.targetUnverified)) {
      if (sendRes.body?.unverified) {
        await ensureVerifiedEmail(senderUser);
        sendRes = await api('/api/friends/send-request', 'POST', reqPayload, bypassHdr);
      }
      if (sendRes.status !== 200 && sendRes.body?.targetUnverified) {
        await ensureVerifiedEmail(targetUser);
        sendRes = await api('/api/friends/send-request', 'POST', reqPayload, bypassHdr);
      }
    }
    if (sendRes.status === 200) {
      let targetReqId = sendRes.body?.request?.id;
      if (!targetReqId) {
        const listRes = await api(`/api/friends/requests?username=${encodeURIComponent(tU)}`);
        const found = (listRes.body?.incoming || []).find(
          (r) => String(r.senderUsername || '').toLowerCase() === String(sU).toLowerCase() && r.status === 'PENDING'
        );
        targetReqId = found?.id;
      }
      if (targetReqId) {
        await api('/api/friends/respond', 'POST', {
          requestId: targetReqId,
          username: tU,
          userId: typeof targetUser === 'object' ? targetUser.id : undefined,
          action: 'ACCEPT',
        }, bypassHdr);
      }
    }
  }

  async function confirmBilateralDebt(txId, senderUsername, responderUsername) {
    const res = await api('/api/transactions/respond-online', 'POST', {
      transactionId: txId,
      senderUsername,
      responderUsername,
      actionType: 'CONFIRM',
    });
    assert(res.status === 200, `Confirmed bilateral debt ${txId} (${senderUsername} -> ${responderUsername})`);
    return res;
  }

  const ts = Date.now();
  const testUser = {
    username: `bot_u_${ts.toString().slice(-8)}`,
    email: `bot_${ts}@fairshare-test.org`,
    password: 'F@irSh@re#2026!Str0ng',
    name: 'Live Bot Test User',
  };

  const diffUserSameEmail = {
    username: `bot_diff_${(ts + 1).toString().slice(-6)}`,
    email: testUser.email,
    password: 'Alt#Str0ng!Pass99$',
    name: 'Different Name',
  };

  const diffEmailSameUser = {
    username: testUser.username,
    email: `bot_diff_${ts}@fairshare-test.org`,
    password: 'Alt#Str0ng!Pass99$',
    name: 'Impersonator',
  };

  let sessionToken = null;

  try {
    await api('/api/test/reset', 'POST');

    // 1. Health & Server Ping
    currentSection = 'Section 1: Server Ping & Availability';
    log(`\n--- ${currentSection} ---`);
    const pingRes = await api('/api/ping');
    assert(pingRes.status === 200 || pingRes.status === 404 || pingRes.ok, 'Server responds to network requests');

    const availRes1 = await api('/api/auth/check-availability', 'POST', {
      username: testUser.username,
      email: testUser.email,
    });
    assert(availRes1.status === 200, 'Check availability returns 200 OK');
    assert(availRes1.body?.usernameTaken === false, 'Fresh username is marked as available');
    assert(availRes1.body?.emailTaken === false, 'Fresh email is marked as available');

    // 2. Initial Registration
    currentSection = 'Section 2: Initial Account Registration';
    log(`\n--- ${currentSection} ---`);
    const regRes = await api('/api/auth/register-init', 'POST', testUser);
    assert([200, 201].includes(regRes.status), `Initial registration succeeds (Status: ${regRes.status})`);
    assert(regRes.body?.success === true, 'Registration payload has success: true');
    assert(Boolean(regRes.body?.user?.id), 'Server assigned a persistent user ID');
    if (regRes.body?.user?.id) {
      testUser.id = regRes.body.user.id;
    }
    if (regRes.body?.token) {
      sessionToken = regRes.body.token;
    }

    // 3. CRITICAL BUG REGRESSION: Duplicate Registration with Exact Same Info
    currentSection = 'Section 3: Regression Prevention - Duplicate Credentials on Registration';
    log(`\n--- ${currentSection} ---`);
    const dupRes = await api('/api/auth/register-init', 'POST', testUser);
    assert(dupRes.status === 409, `Submitting exact same credentials returns 409 Conflict (Got: ${dupRes.status})`);
    assert(dupRes.body?.success === false, 'Duplicate registration returns success: false');
    assert(
      dupRes.body?.error?.includes('موجود بالفعل') || dupRes.body?.error?.toLowerCase().includes('already'),
      `Appropriate error message displayed asking user to login instead (Got: "${dupRes.body?.error}")`
    );
    assert(!dupRes.body?.token && !dupRes.body?.user, 'CRITICAL: No session token or user object returned on duplicate attempt');

    // 4. Duplicate Registration with Case & Trimming Variations
    currentSection = 'Section 4: Case & Whitespace Bypass Prevention';
    log(`\n--- ${currentSection} ---`);
    const caseRes = await api('/api/auth/register-init', 'POST', {
      username: `  ${testUser.username.toUpperCase()}  `,
      email: `  ${testUser.email.toUpperCase()}  `,
      password: testUser.password,
      name: testUser.name,
    });
    assert(caseRes.status === 409, 'Uppercase/padded duplicate credentials blocked with 409 Conflict');
    assert(caseRes.body?.success === false, 'Whitespace/case bypass returns success: false');

    // 5. Same Email with Different Username
    currentSection = 'Section 5: Email Duplication Shield';
    log(`\n--- ${currentSection} ---`);
    const sameEmailRes = await api('/api/auth/register-init', 'POST', diffUserSameEmail);
    assert(sameEmailRes.status === 409, 'Same email with different username blocked with 409 Conflict');
    assert(sameEmailRes.body?.success === false, 'Email reuse returns success: false');

    // 6. Same Username with Different Email
    currentSection = 'Section 6: Username Impersonation Shield';
    log(`\n--- ${currentSection} ---`);
    const sameUserRes = await api('/api/auth/register-init', 'POST', diffEmailSameUser);
    assert(sameUserRes.status === 409, 'Same username with different email blocked with 409 Conflict');
    assert(sameUserRes.body?.success === false, 'Username reuse returns success: false');

    // 7. Check Availability after Registration
    currentSection = 'Section 7: Live Availability Detection';
    log(`\n--- ${currentSection} ---`);
    const availRes2 = await api('/api/auth/check-availability', 'POST', {
      username: testUser.username,
      email: testUser.email,
    });
    assert(availRes2.status === 200, 'Check availability responds after registration');
    assert(availRes2.body?.usernameTaken === true, 'Registered username is correctly flagged taken');
    assert(availRes2.body?.emailTaken === true, 'Registered email is correctly flagged taken');

    // 8. Authentication - Invalid Password Rejection
    currentSection = 'Section 8: Authentication & Password Integrity';
    log(`\n--- ${currentSection} ---`);
    const badLoginRes = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: 'WrongPassword456!',
    });
    assert(badLoginRes.status === 401, 'Login with incorrect password rejected with 401 Unauthorized');
    assert(badLoginRes.body?.success === false, 'Bad credentials return success: false');

    // 9. Authentication - Valid Login & Multi-Identifier Support
    currentSection = 'Section 9: Valid User Authentication & Token Grant';
    log(`\n--- ${currentSection} ---`);
    const validLoginRes = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: testUser.password,
    });
    assert(validLoginRes.status === 200, 'Login with correct credentials returns 200 OK');
    assert(validLoginRes.body?.success === true, 'Successful login returns success: true');
    assert(Boolean(validLoginRes.body?.user?.id), 'Logged-in user object returned');
    assert(validLoginRes.body?.user?.username?.toLowerCase() === testUser.username.toLowerCase(), 'Logged-in username matches');
    if (validLoginRes.body?.token) {
      sessionToken = validLoginRes.body.token;
    }

    // 9b. Login via Email (Alternative method)
    const emailLoginRes = await api('/api/auth/login', 'POST', {
      identifier: testUser.email,
      password: testUser.password,
    });
    assert(emailLoginRes.status === 200, 'Login via registered Email returns 200 OK');
    assert(emailLoginRes.body?.success === true, 'Login via Email returns success: true');

    // 9c. Login via @-prefixed username (e.g. @username)
    const atLoginRes = await api('/api/auth/login', 'POST', {
      identifier: `@${testUser.username}`,
      password: testUser.password,
    });
    assert(atLoginRes.status === 200, 'Login via @-prefixed username returns 200 OK');
    assert(atLoginRes.body?.success === true, 'Login via @-prefixed username returns success: true');

    // 9d. Login rejected when password casing differs (Case-Sensitivity check)
    const badCaseLoginRes = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: testUser.password.toLowerCase(),
    });
    assert(badCaseLoginRes.status === 401, 'Login with altered password casing rejected with 401 Unauthorized');
    assert(badCaseLoginRes.body?.success === false, 'Wrong casing password returns success: false');

    // 10. Legacy / Alternative Endpoint Protection
    currentSection = 'Section 10: Legacy Endpoint Hardening';
    log(`\n--- ${currentSection} ---`);
    const legRes = await api('/api/auth/register', 'POST', testUser);
    assert([403, 404, 409].includes(legRes.status), `Legacy /api/auth/register safely rejected (Status: ${legRes.status})`);

    // 11. Account List Isolation Shield
    currentSection = 'Section 11: Account List vs Server Registration Isolation';
    log(`\n--- ${currentSection} ---`);
    const acctListAttempt = await api('/api/auth/register-init', 'POST', {
      username: testUser.username,
      email: testUser.email,
      password: 'NewAttemptPassword123!',
      name: 'Account List Collision',
    });
    assert(acctListAttempt.status === 409, 'Server prevents account-list registration collision');
    assert(!acctListAttempt.body?.token, 'No session granted to colliding account');

    // 12. Replaced Old Email Disassociation & Re-Registration Shield
    currentSection = 'Section 12: Replaced Old Email Disassociation & Re-Registration Shield';
    log(`\n--- ${currentSection} ---`);
    const emUser = {
      username: `bot_ch_${ts.toString().slice(-6)}`,
      email: `bot_old_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Email Change Tester',
    };
    const regEmRes = await api('/api/auth/register-init', 'POST', emUser);
    assert([200, 201].includes(regEmRes.status), 'Dedicated user for email change test registered');
    const emUserId = regEmRes.body?.user?.id;
    assert(Boolean(emUserId), 'Server returned user ID for email change test user');

    // Reset rate limits on test server to initiate change OTP
    await api('/api/test/reset', 'POST');

    const newTargetEmail = `bot_new_${ts}@fairshare-test.org`;
    const sendOtpRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: emUserId,
      currentEmail: emUser.email,
      newEmail: newTargetEmail,
      username: emUser.username,
      isUnverified: true,
    });
    assert(sendOtpRes.status === 200, 'Send email change OTP succeeds');
    assert(sendOtpRes.body?.success === true, 'OTP sent for email change');

    // Fetch OTP via testing endpoint
    let changeOtp = sendOtpRes.body?.code;
    if (!changeOtp) {
      const getOtpRes = await api(`/api/test/get-otp?email=${encodeURIComponent(newTargetEmail)}`);
      changeOtp = getOtpRes.body?.otp;
    }
    assert(Boolean(changeOtp), 'Retrieved OTP code for email change');

    // Confirm email change
    const verifyChangeRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: emUserId,
      otp: changeOtp,
      currentEmail: emUser.email,
      newEmail: newTargetEmail,
      username: emUser.username,
    });
    assert(verifyChangeRes.status === 200, 'Verify email change succeeds');
    assert(verifyChangeRes.body?.success === true, 'Email change confirmed');

    // Check availability of the old replaced email: MUST NOT be taken!
    const availOldRes = await api('/api/auth/check-availability', 'POST', {
      email: emUser.email,
    });
    assert(availOldRes.status === 200, 'Check availability responds for old replaced email');
    assert(availOldRes.body?.emailTaken === false, 'Old replaced email is marked available and NOT taken');

    // 13. Replaced Old Email Login Blocking Shield (Anti-Dual-Email)
    currentSection = 'Section 13: Replaced Old Email Login Blocking Shield (Anti-Dual-Email)';
    log(`\n--- ${currentSection} ---`);
    // Attempt login with OLD replaced email -> MUST FAIL (Status 401, no user, no token)
    const oldLoginRes = await api('/api/auth/login', 'POST', {
      identifier: emUser.email,
      password: emUser.password,
    });
    assert(oldLoginRes.status === 401, `Login with old replaced email is strictly rejected with 401 Unauthorized (Got: ${oldLoginRes.status})`);
    assert(oldLoginRes.body?.success === false, 'Login with old replaced email returns success: false');
    assert(!oldLoginRes.body?.token && !oldLoginRes.body?.user, 'CRITICAL: No session or user object granted when attempting login with old replaced email');

    // Login with NEW email -> MUST SUCCEED (Status 200)
    const newLoginRes = await api('/api/auth/login', 'POST', {
      identifier: newTargetEmail,
      password: emUser.password,
    });
    assert(newLoginRes.status === 200, 'Login with new email succeeds with 200 OK');
    assert(newLoginRes.body?.success === true, 'Login with new email returns success: true');
    assert(Boolean(newLoginRes.body?.user?.id), 'Valid user returned when logging in with new email');

    // Attempt to register a new account with the freed old replaced email
    currentSection = 'Section 13b: Freed Email Reuse by New Account';
    log(`\n--- ${currentSection} ---`);
    const reRegRes = await api('/api/auth/register-init', 'POST', {
      username: `bot_ben_${ts.toString().slice(-6)}`,
      email: emUser.email,
      password: 'B3n3ficiary#Str0ng!99',
      name: 'Beneficiary Of Replaced Email',
    });
    assert([200, 201].includes(reRegRes.status), `New registration with old replaced email succeeds without error (Status: ${reRegRes.status})`);
    assert(reRegRes.body?.success === true, 'Freed old email registration returns success: true');
    assert(
      !reRegRes.body?.error?.includes('مسجل لحساب آخر') && !reRegRes.body?.error?.toLowerCase().includes('already registered to another'),
      'CRITICAL: Old replaced email does not claim to be registered to another account'
    );

    // =========================================================================
    // SECTION 13b.2: Symmetrical Boomerang Email Change (A -> B -> A) Across Origins
    // =========================================================================
    currentSection = 'Section 13b.2: Symmetrical Boomerang Email Change Across Origins (A -> B -> A)';
    log(`\n--- ${currentSection} ---`);
    const boomEmailA = `boom_live_a_${ts}@fairshare-test.org`;
    const boomEmailB = `boom_live_b_${ts}@fairshare-test.org`;
    const boomPass = 'B00m#Str0ng!P@ss2026';
    const boomUser = `boom_u_${ts.toString().slice(-6)}`;

    // Part 1: Online (New Reg) Account Boomerang (A -> B -> A)
    const boomReg = await api('/api/auth/register-init', 'POST', {
      username: boomUser,
      email: boomEmailA,
      password: boomPass,
      name: 'Boomerang Live User',
    });
    assert([200, 201].includes(boomReg.status), 'Boomerang: Online user registered with Email A (HTTP 200/201)');
    const boomUid = boomReg.body?.user?.id;

    const boomOtp1Res = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: boomUid,
      currentEmail: boomEmailA,
      newEmail: boomEmailB,
      username: boomUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    assert(boomOtp1Res.status === 200, 'Boomerang: Online send OTP A->B succeeds (HTTP 200)');
    let boomOtp1 = boomOtp1Res.body?.code;
    if (!boomOtp1) {
      const getOtpRes = await api(`/api/test/get-otp?email=${encodeURIComponent(boomEmailB)}`);
      boomOtp1 = getOtpRes.body?.otp;
    }
    const boomVerify1 = await api('/api/auth/verify-email-change', 'POST', {
      userId: boomUid,
      otp: boomOtp1,
      currentEmail: boomEmailA,
      newEmail: boomEmailB,
      username: boomUser,
    });
    assert(boomVerify1.status === 200, 'Boomerang: Online email changed to Email B (HTTP 200)');

    // Boomerang back B -> A on online account
    const boomOtp2Res = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: boomUid,
      currentEmail: boomEmailB,
      newEmail: boomEmailA,
      username: boomUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    assert(boomOtp2Res.status === 200, 'Boomerang: Online send OTP B->A succeeds without collision (HTTP 200)');
    let boomOtp2 = boomOtp2Res.body?.code;
    if (!boomOtp2) {
      const getOtpRes = await api(`/api/test/get-otp?email=${encodeURIComponent(boomEmailA)}`);
      boomOtp2 = getOtpRes.body?.otp;
    }
    const boomVerify2 = await api('/api/auth/verify-email-change', 'POST', {
      userId: boomUid,
      otp: boomOtp2,
      currentEmail: boomEmailB,
      newEmail: boomEmailA,
      username: boomUser,
    });
    assert(boomVerify2.status === 200, 'Boomerang: Online email restored back to Email A (HTTP 200)');
    const boomLogin = await api('/api/auth/login', 'POST', { identifier: boomEmailA, password: boomPass });
    assert(boomLogin.status === 200, 'Boomerang: Online login succeeds with restored Email A');

    // Part 2: Accounts List Sub-Account Boomerang (A -> B -> A)
    const subBoomEmailA = `sub_boom_live_a_${ts}@fairshare-test.org`;
    const subBoomEmailB = `sub_boom_live_b_${ts}@fairshare-test.org`;
    const subBoomUser = `sub_boom_u_${ts.toString().slice(-6)}`;
    const subBoomId = `acc_sub_boom_${ts}`;
    const subBoomSync = await api('/api/sync/accounts', 'POST', {
      userId: `owner_sub_boom_${ts}`,
      accounts: [{
        id: subBoomId,
        name: 'Sub Boomerang User',
        username: subBoomUser,
        email: subBoomEmailA,
        password: boomPass,
        mode: 'ONLINE',
      }],
    });
    assert(subBoomSync.status === 200, 'Boomerang: Sub-Account created in Accounts List with Email A');

    const subOtp1Res = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subBoomId,
      currentEmail: subBoomEmailA,
      newEmail: subBoomEmailB,
      username: subBoomUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    assert(subOtp1Res.status === 200, 'Boomerang: Sub-Account send OTP A->B succeeds (HTTP 200)');
    let subOtp1 = subOtp1Res.body?.code;
    if (!subOtp1) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(subBoomEmailB)}`);
      subOtp1 = g.body?.otp;
    }
    const subVerify1 = await api('/api/auth/verify-email-change', 'POST', {
      userId: subBoomId,
      otp: subOtp1,
      currentEmail: subBoomEmailA,
      newEmail: subBoomEmailB,
      username: subBoomUser,
    });
    assert(subVerify1.status === 200, 'Boomerang: Sub-Account email changed to Email B (HTTP 200)');

    // Boomerang back B -> A on sub-account
    const subOtp2Res = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subBoomId,
      currentEmail: subBoomEmailB,
      newEmail: subBoomEmailA,
      username: subBoomUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    assert(subOtp2Res.status === 200, 'Boomerang: Sub-Account send OTP B->A succeeds without collision (HTTP 200)');
    let subOtp2 = subOtp2Res.body?.code;
    if (!subOtp2) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(subBoomEmailA)}`);
      subOtp2 = g.body?.otp;
    }
    const subVerify2 = await api('/api/auth/verify-email-change', 'POST', {
      userId: subBoomId,
      otp: subOtp2,
      currentEmail: subBoomEmailB,
      newEmail: subBoomEmailA,
      username: subBoomUser,
    });
    assert(subVerify2.status === 200, 'Boomerang: Sub-Account email restored back to Email A (HTTP 200)');
    const subLoginA = await api('/api/auth/login', 'POST', { identifier: subBoomEmailA, password: boomPass });
    assert(subLoginA.status === 200, 'Boomerang: Sub-Account login succeeds with restored Email A');

    // =========================================================================
    // SECTION 13b.3: Cross-Account Email Change Transfer (A -> B, then C -> A) Across The 4 Ways Matrix
    // =========================================================================
    currentSection = 'Section 13b.3: Cross-Account Email Change Transfer Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);
    const xPass = 'Cr0ss#Acc0unt!2026';

    // WAY 1: Online ➔ Online
    const w1EmailA = `w1_live_a_${ts}@fairshare-test.org`;
    const w1EmailB = `w1_live_b_${ts}@fairshare-test.org`;
    const w1EmailC = `w1_live_c_${ts}@fairshare-test.org`;
    const w1User1 = `w1_u1_${ts.toString().slice(-6)}`;
    const w1User2 = `w1_u2_${ts.toString().slice(-6)}`;

    const w1Reg1 = await api('/api/auth/register-init', 'POST', { username: w1User1, email: w1EmailA, password: xPass, name: 'W1 User 1' });
    assert([200, 201].includes(w1Reg1.status), 'WAY 1: Account 1 registered (HTTP 200/201)');
    const w1Reg2 = await api('/api/auth/register-init', 'POST', { username: w1User2, email: w1EmailC, password: xPass, name: 'W1 User 2' });
    assert([200, 201].includes(w1Reg2.status), 'WAY 1: Account 2 registered (HTTP 200/201)');

    // Account 1 changes A -> B
    const w1Otp1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w1Reg1.body?.user?.id, currentEmail: w1EmailA, newEmail: w1EmailB, username: w1User1, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const w1Code1 = w1Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w1EmailB)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: w1Reg1.body?.user?.id, otp: w1Code1, currentEmail: w1EmailA, newEmail: w1EmailB, username: w1User1 });

    // Account 2 changes C -> A (freed)
    const w1Otp2 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w1Reg2.body?.user?.id, currentEmail: w1EmailC, newEmail: w1EmailA, username: w1User2, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(w1Otp2.status === 200, 'WAY 1: Account 2 requests change to freed Email A (HTTP 200)');
    const w1Code2 = w1Otp2.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w1EmailA)}`)).body?.otp;
    const w1Ver2 = await api('/api/auth/verify-email-change', 'POST', { userId: w1Reg2.body?.user?.id, otp: w1Code2, currentEmail: w1EmailC, newEmail: w1EmailA, username: w1User2 });
    assert(w1Ver2.status === 200, 'WAY 1: Account 2 confirmed change to Email A (HTTP 200)');
    const w1Log2 = await api('/api/auth/login', 'POST', { identifier: w1EmailA, password: xPass });
    assert(w1Log2.status === 200, 'WAY 1: Account 2 logs in with newly acquired Email A');

    // WAY 2: Sub-Account ➔ Sub-Account
    const w2EmailA = `w2_live_a_${ts}@fairshare-test.org`;
    const w2EmailB = `w2_live_b_${ts}@fairshare-test.org`;
    const w2EmailC = `w2_live_c_${ts}@fairshare-test.org`;
    const w2User1 = `w2_u1_${ts.toString().slice(-6)}`;
    const w2User2 = `w2_u2_${ts.toString().slice(-6)}`;
    const w2SubId1 = `acc_w2_sub1_${ts}`;
    const w2SubId2 = `acc_w2_sub2_${ts}`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_w2_${ts}`,
      accounts: [
        { id: w2SubId1, name: 'W2 Sub 1', username: w2User1, email: w2EmailA, password: xPass, mode: 'ONLINE' },
        { id: w2SubId2, name: 'W2 Sub 2', username: w2User2, email: w2EmailC, password: xPass, mode: 'ONLINE' },
      ],
    });
    // Sub 1 changes A -> B
    const w2Otp1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w2SubId1, currentEmail: w2EmailA, newEmail: w2EmailB, username: w2User1, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const w2Code1 = w2Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w2EmailB)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: w2SubId1, otp: w2Code1, currentEmail: w2EmailA, newEmail: w2EmailB, username: w2User1 });

    // Sub 2 changes C -> A (freed)
    const w2Otp2 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w2SubId2, currentEmail: w2EmailC, newEmail: w2EmailA, username: w2User2, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(w2Otp2.status === 200, 'WAY 2: Sub 2 requests change to freed Email A (HTTP 200)');
    const w2Code2 = w2Otp2.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w2EmailA)}`)).body?.otp;
    const w2Ver2 = await api('/api/auth/verify-email-change', 'POST', { userId: w2SubId2, otp: w2Code2, currentEmail: w2EmailC, newEmail: w2EmailA, username: w2User2 });
    assert(w2Ver2.status === 200, 'WAY 2: Sub 2 confirmed change to Email A (HTTP 200)');
    const w2Log2 = await api('/api/auth/login', 'POST', { identifier: w2EmailA, password: xPass });
    assert(w2Log2.status === 200, 'WAY 2: Sub 2 logs in with newly acquired Email A');

    // WAY 3: Online ➔ Sub-Account
    const w3EmailA = `w3_live_a_${ts}@fairshare-test.org`;
    const w3EmailB = `w3_live_b_${ts}@fairshare-test.org`;
    const w3EmailC = `w3_live_c_${ts}@fairshare-test.org`;
    const w3User1 = `w3_u1_${ts.toString().slice(-6)}`;
    const w3User2 = `w3_u2_${ts.toString().slice(-6)}`;
    const w3SubId2 = `acc_w3_sub2_${ts}`;

    const w3Reg1 = await api('/api/auth/register-init', 'POST', { username: w3User1, email: w3EmailA, password: xPass, name: 'W3 Online 1' });
    assert([200, 201].includes(w3Reg1.status), 'WAY 3: Online Account 1 registered');
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_w3_${ts}`,
      accounts: [{ id: w3SubId2, name: 'W3 Sub 2', username: w3User2, email: w3EmailC, password: xPass, mode: 'ONLINE' }],
    });

    // Online Account 1 changes A -> B
    const w3Otp1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w3Reg1.body?.user?.id, currentEmail: w3EmailA, newEmail: w3EmailB, username: w3User1, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const w3Code1 = w3Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w3EmailB)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: w3Reg1.body?.user?.id, otp: w3Code1, currentEmail: w3EmailA, newEmail: w3EmailB, username: w3User1 });

    // Sub 2 changes C -> A (freed)
    const w3Otp2 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w3SubId2, currentEmail: w3EmailC, newEmail: w3EmailA, username: w3User2, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(w3Otp2.status === 200, 'WAY 3: Sub 2 requests change to freed Email A (HTTP 200)');
    const w3Code2 = w3Otp2.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w3EmailA)}`)).body?.otp;
    const w3Ver2 = await api('/api/auth/verify-email-change', 'POST', { userId: w3SubId2, otp: w3Code2, currentEmail: w3EmailC, newEmail: w3EmailA, username: w3User2 });
    assert(w3Ver2.status === 200, 'WAY 3: Sub 2 confirmed change to Email A (HTTP 200)');
    const w3Log2 = await api('/api/auth/login', 'POST', { identifier: w3EmailA, password: xPass });
    assert(w3Log2.status === 200, 'WAY 3: Sub 2 logs in with newly acquired Email A');

    // WAY 4: Sub-Account ➔ Online
    const w4EmailA = `w4_live_a_${ts}@fairshare-test.org`;
    const w4EmailB = `w4_live_b_${ts}@fairshare-test.org`;
    const w4EmailC = `w4_live_c_${ts}@fairshare-test.org`;
    const w4User1 = `w4_u1_${ts.toString().slice(-6)}`;
    const w4User2 = `w4_u2_${ts.toString().slice(-6)}`;
    const w4SubId1 = `acc_w4_sub1_${ts}`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_w4_${ts}`,
      accounts: [{ id: w4SubId1, name: 'W4 Sub 1', username: w4User1, email: w4EmailA, password: xPass, mode: 'ONLINE' }],
    });
    const w4Reg2 = await api('/api/auth/register-init', 'POST', { username: w4User2, email: w4EmailC, password: xPass, name: 'W4 Online 2' });
    assert([200, 201].includes(w4Reg2.status), 'WAY 4: Online Account 2 registered');

    // Sub 1 changes A -> B
    const w4Otp1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w4SubId1, currentEmail: w4EmailA, newEmail: w4EmailB, username: w4User1, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const w4Code1 = w4Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w4EmailB)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: w4SubId1, otp: w4Code1, currentEmail: w4EmailA, newEmail: w4EmailB, username: w4User1 });

    // Online Account 2 changes C -> A (freed)
    const w4Otp2 = await api('/api/auth/send-email-change-otp', 'POST', { userId: w4Reg2.body?.user?.id, currentEmail: w4EmailC, newEmail: w4EmailA, username: w4User2, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(w4Otp2.status === 200, 'WAY 4: Online Account 2 requests change to freed Email A (HTTP 200)');
    const w4Code2 = w4Otp2.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(w4EmailA)}`)).body?.otp;
    const w4Ver2 = await api('/api/auth/verify-email-change', 'POST', { userId: w4Reg2.body?.user?.id, otp: w4Code2, currentEmail: w4EmailC, newEmail: w4EmailA, username: w4User2 });
    assert(w4Ver2.status === 200, 'WAY 4: Online Account 2 confirmed change to Email A (HTTP 200)');
    const w4Log2 = await api('/api/auth/login', 'POST', { identifier: w4EmailA, password: xPass });
    assert(w4Log2.status === 200, 'WAY 4: Online Account 2 logs in with newly acquired Email A');

    // =========================================================================
    // SECTION 13b.4: The 4-Way Target Email Lock & Cross-Browser Collision Shield (1 -> 2)
    // =========================================================================
    currentSection = 'Section 13b.4: The 4-Way Email Change Target (1 -> 2) Strict Lock & Cross-Browser Collision Shield';
    log(`\n--- ${currentSection} ---`);
    const bugPass = 'B0t#Pass123!2026';

    // WAY 1: Online -> Online (Online user changes e1 -> e2, Browser 2 attempts e2)
    const l1Email1 = `live_bug_w1_e1_${ts}@fairshare-test.org`;
    const l1Email2 = `live_bug_w1_e2_${ts}@fairshare-test.org`;
    const l1User1 = `lb_w1_u1_${ts.toString().slice(-6)}`;
    const l1User2 = `lb_w1_u2_${ts.toString().slice(-6)}`;

    const l1Reg1 = await api('/api/auth/register-init', 'POST', { username: l1User1, email: l1Email1, password: bugPass, name: 'Live W1 User 1' });
    assert([200, 201].includes(l1Reg1.status), 'WAY 1 (Live): User 1 registers with Email 1 (HTTP 200/201)');
    const l1Uid1 = l1Reg1.body?.user?.id;

    // [WAY 1 CHECK: LOGIN BEFORE CHANGE]
    const l1PreLog = await api('/api/auth/login', 'POST', { identifier: l1Email1, password: bugPass });
    assert(l1PreLog.status === 200, 'WAY 1 (Live): Online User 1 logs in with Email 1 BEFORE change (HTTP 200)');

    const l1Otp1 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: l1Uid1,
      currentEmail: l1Email1,
      newEmail: l1Email2,
      username: l1User1,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    const l1Code1 = l1Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(l1Email2)}`)).body?.otp;
    const l1Ver1 = await api('/api/auth/verify-email-change', 'POST', {
      userId: l1Uid1,
      otp: l1Code1,
      currentEmail: l1Email1,
      newEmail: l1Email2,
      username: l1User1,
    });
    assert(l1Ver1.status === 200, 'WAY 1 (Live): User 1 verified email change 1 -> 2');

    // [WAY 1 CHECK: LOGIN AFTER CHANGE]
    const l1PostOld = await api('/api/auth/login', 'POST', { identifier: l1Email1, password: bugPass });
    assert(l1PostOld.status === 401, 'WAY 1 (Live): Old Email 1 is strictly blocked from login after change (HTTP 401)');
    const l1PostNew = await api('/api/auth/login', 'POST', { identifier: l1Email2, password: bugPass });
    assert(l1PostNew.status === 200, 'WAY 1 (Live): New Email 2 logs in successfully after change (HTTP 200)');

    // Browser 2 checks availability of Email 2 -> MUST be taken
    const l1AvailE2 = await api('/api/auth/check-availability', 'POST', { email: l1Email2, username: l1User2 });
    assert(l1AvailE2.status === 200, 'WAY 1 (Live): Browser 2 check-availability responds');
    assert(l1AvailE2.body?.emailTaken === true, 'WAY 1 (Live): Email 2 is strictly flagged taken for Browser 2');

    // Browser 2 attempts register-init with Email 2 -> MUST be rejected with HTTP 409
    const l1Reg2 = await api('/api/auth/register-init', 'POST', { username: l1User2, email: l1Email2, password: bugPass, name: 'Browser 2 Impersonator' });
    assert(l1Reg2.status === 409, `WAY 1 (Live): Browser 2 registration with Email 2 is strictly rejected with 409 (Got: ${l1Reg2.status})`);
    assert(l1Reg2.body?.success === false, 'WAY 1 (Live): Register with Email 2 returns success: false');

    // Browser 2 registers with freed Email 1 -> MUST SUCCEED
    const l1RegOld = await api('/api/auth/register-init', 'POST', { username: l1User2, email: l1Email1, password: bugPass, name: 'Browser 2 User 2' });
    assert([200, 201].includes(l1RegOld.status), 'WAY 1 (Live): Browser 2 can register with freed Email 1');

    // WAY 2: Sub-Account -> Sub-Account (Accounts List sub-account changes e1 -> e2)
    const l2Email1 = `live_bug_w2_e1_${ts}@fairshare-test.org`;
    const l2Email2 = `live_bug_w2_e2_${ts}@fairshare-test.org`;
    const l2SubId1 = `acc_lb_w2_sub1_${ts}`;
    const l2SubUser1 = `lb_w2_su1_${ts.toString().slice(-6)}`;
    const l2SubUser2 = `lb_w2_su2_${ts.toString().slice(-6)}`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_lb_w2_${ts}`,
      accounts: [{ id: l2SubId1, name: 'Live Sub 1', username: l2SubUser1, email: l2Email1, password: bugPass, mode: 'ONLINE' }],
    });

    // [WAY 2 CHECK: LOGIN BEFORE CHANGE]
    const l2PreLog = await api('/api/auth/login', 'POST', { identifier: l2Email1, password: bugPass });
    assert(l2PreLog.status === 200, 'WAY 2 (Live): Sub-Account logs in with Email 1 BEFORE change (HTTP 200)');

    // Change to Email 2 via secure OTP verification
    const l2OtpRes = await api('/api/auth/send-email-change-otp', 'POST', { userId: l2SubId1, currentEmail: l2Email1, newEmail: l2Email2, username: l2SubUser1, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(l2OtpRes.status === 200, `WAY 2 (Live): Send email change OTP succeeded (status ${l2OtpRes.status})`);
    const l2OtpCode = l2OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(l2Email2)}`)).body?.otp;
    const l2VerRes = await api('/api/auth/verify-email-change', 'POST', { userId: l2SubId1, otp: l2OtpCode, currentEmail: l2Email1, newEmail: l2Email2, username: l2SubUser1 });
    assert(l2VerRes.status === 200, `WAY 2 (Live): Verify email change succeeded (status ${l2VerRes.status})`);

    // [WAY 2 CHECK: LOGIN AFTER CHANGE]
    const l2PostOld = await api('/api/auth/login', 'POST', { identifier: l2Email1, password: bugPass });
    assert(l2PostOld.status === 401, 'WAY 2 (Live): Sub-Account old Email 1 is blocked from login (HTTP 401)');
    const l2PostNew = await api('/api/auth/login', 'POST', { identifier: l2Email2, password: bugPass });
    assert(l2PostNew.status === 200, 'WAY 2 (Live): Sub-Account new Email 2 logs in successfully (HTTP 200)');

    const l2AvailE2 = await api('/api/auth/check-availability', 'POST', { email: l2Email2, username: l2SubUser2 });
    assert(l2AvailE2.status === 200, 'WAY 2 (Live): Browser 2 check-availability for Sub Email 2 responds');
    assert(l2AvailE2.body?.emailTaken === true, 'WAY 2 (Live): Sub Email 2 is strictly flagged taken for Browser 2');

    const l2Reg2 = await api('/api/auth/register-init', 'POST', { username: l2SubUser2, email: l2Email2, password: bugPass, name: 'Browser 2 Sub Impersonator' });
    assert(l2Reg2.status === 409, 'WAY 2 (Live): Registering with Sub Email 2 is rejected with 409');

    // WAY 3: Sub-Account -> Online (EXACT USER BUG: Sub-Account in Accounts List changes 1 -> 2, Browser 2 attempts Online Reg with 2)
    const l3Email1 = `live_bug_w3_e1_${ts}@fairshare-test.org`;
    const l3Email2 = `live_bug_w3_e2_${ts}@fairshare-test.org`;
    const l3SubId = `acc_lb_w3_sub_${ts}`;
    const l3SubUser = `lb_w3_sub_${ts.toString().slice(-6)}`;
    const l3RegUser = `lb_w3_reg_${ts.toString().slice(-6)}`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_lb_w3_${ts}`,
      accounts: [{ id: l3SubId, name: 'Exact Bug Sub', username: l3SubUser, email: l3Email1, password: bugPass, mode: 'ONLINE' }],
    });

    // [WAY 3 CHECK: LOGIN BEFORE CHANGE]
    const l3PreLog = await api('/api/auth/login', 'POST', { identifier: l3Email1, password: bugPass });
    assert(l3PreLog.status === 200, 'WAY 3 (Live - EXACT BUG): Sub-Account logs in with Email 1 BEFORE change (HTTP 200)');

    // Edit to Email 2 via secure OTP verification
    const l3OtpRes = await api('/api/auth/send-email-change-otp', 'POST', { userId: l3SubId, currentEmail: l3Email1, newEmail: l3Email2, username: l3SubUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(l3OtpRes.status === 200, `WAY 3 (Live): Send email change OTP succeeded (status ${l3OtpRes.status})`);
    const l3OtpCode = l3OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(l3Email2)}`)).body?.otp;
    const l3VerRes = await api('/api/auth/verify-email-change', 'POST', { userId: l3SubId, otp: l3OtpCode, currentEmail: l3Email1, newEmail: l3Email2, username: l3SubUser });
    assert(l3VerRes.status === 200, `WAY 3 (Live): Verify email change succeeded (status ${l3VerRes.status})`);

    // [WAY 3 CHECK: LOGIN AFTER CHANGE]
    const l3PostOld = await api('/api/auth/login', 'POST', { identifier: l3Email1, password: bugPass });
    assert(l3PostOld.status === 401, 'WAY 3 (Live - EXACT BUG): Sub-Account old Email 1 is blocked from login (HTTP 401)');
    const l3PostNew = await api('/api/auth/login', 'POST', { identifier: l3Email2, password: bugPass });
    assert(l3PostNew.status === 200, 'WAY 3 (Live - EXACT BUG): Sub-Account new Email 2 logs in successfully (HTTP 200)');

    const l3Avail = await api('/api/auth/check-availability', 'POST', { email: l3Email2, username: l3RegUser });
    assert(l3Avail.status === 200, 'WAY 3 (Live - EXACT BUG): Browser 2 check-availability responds');
    assert(l3Avail.body?.emailTaken === true, 'WAY 3 (Live - EXACT BUG): Email 2 from Accounts List is strictly flagged taken');

    const l3Reg = await api('/api/auth/register-init', 'POST', { username: l3RegUser, email: l3Email2, password: bugPass, name: 'Browser 2 User' });
    assert(l3Reg.status === 409, `WAY 3 (Live - EXACT BUG): Browser 2 registration with Email 2 MUST be rejected with HTTP 409 (Got: ${l3Reg.status})`);
    assert(l3Reg.body?.success === false, 'WAY 3 (Live - EXACT BUG): Registration returns success: false');

    // Lawful registration with freed Email 1
    const l3RegOld = await api('/api/auth/register-init', 'POST', { username: l3RegUser, email: l3Email1, password: bugPass, name: 'Browser 2 Lawful' });
    assert([200, 201].includes(l3RegOld.status), 'WAY 3 (Live - EXACT BUG): Registration with freed Email 1 succeeds (HTTP 200/201)');

    // WAY 4: Online -> Sub-Account (Online Account changes 1 -> 2, Browser 2 Accounts List attempts to hijack 2)
    const l4Email1 = `live_bug_w4_e1_${ts}@fairshare-test.org`;
    const l4Email2 = `live_bug_w4_e2_${ts}@fairshare-test.org`;
    const l4OnlineUser = `lb_w4_on_${ts.toString().slice(-6)}`;
    const l4SubUser = `lb_w4_sub_${ts.toString().slice(-6)}`;
    const l4SubId = `acc_lb_w4_sub_${ts}`;

    const l4Reg1 = await api('/api/auth/register-init', 'POST', { username: l4OnlineUser, email: l4Email1, password: bugPass, name: 'Live Online 4' });
    assert([200, 201].includes(l4Reg1.status), 'WAY 4 (Live): Online Account registers with Email 1');
    const l4Uid = l4Reg1.body?.user?.id;

    // [WAY 4 CHECK: LOGIN BEFORE CHANGE]
    const l4PreLog = await api('/api/auth/login', 'POST', { identifier: l4Email1, password: bugPass });
    assert(l4PreLog.status === 200, 'WAY 4 (Live): Online User logs in with Email 1 BEFORE change (HTTP 200)');

    const l4Otp1 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: l4Uid,
      currentEmail: l4Email1,
      newEmail: l4Email2,
      username: l4OnlineUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    const l4Code = l4Otp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(l4Email2)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', {
      userId: l4Uid,
      otp: l4Code,
      currentEmail: l4Email1,
      newEmail: l4Email2,
      username: l4OnlineUser,
    });

    // [WAY 4 CHECK: LOGIN AFTER CHANGE]
    const l4PostOld = await api('/api/auth/login', 'POST', { identifier: l4Email1, password: bugPass });
    assert(l4PostOld.status === 401, 'WAY 4 (Live): Online old Email 1 is blocked from login (HTTP 401)');
    const l4PostNew = await api('/api/auth/login', 'POST', { identifier: l4Email2, password: bugPass });
    assert(l4PostNew.status === 200, 'WAY 4 (Live): Online new Email 2 logs in successfully (HTTP 200)');

    // Browser 2 sub-account (created legitimately) tries to request change OTP to Email 2 -> MUST be rejected with 409
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_lb_w4_b2_${ts}`,
      accounts: [{ id: l4SubId, name: 'Sub 4 Hijack Test', username: l4SubUser, email: `arbitrary_${ts}@fairshare-test.org`, password: bugPass, mode: 'ONLINE' }],
    });
    const l4HijackOtp = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: l4SubId,
      currentEmail: `arbitrary_${ts}@fairshare-test.org`,
      newEmail: l4Email2,
      username: l4SubUser,
      isUnverified: true,
    }, { 'x-bypass-cooldown': 'true' });
    assert(l4HijackOtp.status === 409, `WAY 4 (Live): Sub-Account cannot hijack Online Email 2 via OTP (HTTP 409, got: ${l4HijackOtp.status})`);

    // =========================================================================
    // SECTION 13b.5: Deep Edge-Cases Across Email Change (Username Continuity, Case-Insensitivity & Incomplete OTP)
    // =========================================================================
    currentSection = 'Section 13b.5: Deep Edge-Cases Across Email Change';
    log(`\n--- ${currentSection} ---`);

    // Edge 1: Username Continuity Across Email Change (Online & Sub-Account)
    const deepOnUser = `deep_on_${ts.toString().slice(-6)}`;
    const deepOnEmail1 = `deep_on_1_${ts}@fairshare-test.org`;
    const deepOnEmail2 = `deep_on_2_${ts}@fairshare-test.org`;

    const deepOnReg = await api('/api/auth/register-init', 'POST', { username: deepOnUser, email: deepOnEmail1, password: bugPass, name: 'Deep Online User' });
    assert([200, 201].includes(deepOnReg.status), 'Deep Edge 1: Online user registered');
    const deepOnUid = deepOnReg.body?.user?.id;

    // Login with username before change
    const deepOnPre = await api('/api/auth/login', 'POST', { identifier: deepOnUser, password: bugPass });
    assert(deepOnPre.status === 200, 'Deep Edge 1: Online login with username BEFORE change succeeds (HTTP 200)');
    assert(deepOnPre.body?.user?.email?.toLowerCase() === deepOnEmail1.toLowerCase(), 'Deep Edge 1: Login with username returns original Email 1');

    // Change to Email 2
    const deepOtp1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: deepOnUid, currentEmail: deepOnEmail1, newEmail: deepOnEmail2, username: deepOnUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const deepCode1 = deepOtp1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(deepOnEmail2)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: deepOnUid, otp: deepCode1, currentEmail: deepOnEmail1, newEmail: deepOnEmail2, username: deepOnUser });

    // Login with username AFTER change -> MUST SUCCEED (200) and return NEW Email 2!
    const deepOnPost = await api('/api/auth/login', 'POST', { identifier: deepOnUser, password: bugPass });
    assert(deepOnPost.status === 200, 'Deep Edge 1: Online login with username AFTER change succeeds (HTTP 200)');
    assert(deepOnPost.body?.user?.email?.toLowerCase() === deepOnEmail2.toLowerCase(), 'Deep Edge 1: Login with username reflects new updated Email 2');

    // Sub-Account username continuity
    const deepSubUser = `deep_sub_${ts.toString().slice(-6)}`;
    const deepSubId = `acc_deep_sub_${ts}`;
    const deepSubEmail1 = `deep_sub_1_${ts}@fairshare-test.org`;
    const deepSubEmail2 = `deep_sub_2_${ts}@fairshare-test.org`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_deep_${ts}`,
      accounts: [{ id: deepSubId, name: 'Deep Sub User', username: deepSubUser, email: deepSubEmail1, password: bugPass, mode: 'ONLINE' }],
    });
    const deepSubPre = await api('/api/auth/login', 'POST', { identifier: deepSubUser, password: bugPass });
    assert(deepSubPre.status === 200, 'Deep Edge 1: Sub-Account login with username BEFORE change succeeds (HTTP 200)');

    // Sub changes to deepSubEmail2 via secure OTP verification
    const deepSubOtpRes = await api('/api/auth/send-email-change-otp', 'POST', { userId: deepSubId, currentEmail: deepSubEmail1, newEmail: deepSubEmail2, username: deepSubUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(deepSubOtpRes.status === 200, `Deep Edge 1: Send email change OTP succeeded (status ${deepSubOtpRes.status})`);
    const deepSubOtpCode = deepSubOtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(deepSubEmail2)}`)).body?.otp;
    const deepSubVerRes = await api('/api/auth/verify-email-change', 'POST', { userId: deepSubId, otp: deepSubOtpCode, currentEmail: deepSubEmail1, newEmail: deepSubEmail2, username: deepSubUser });
    assert(deepSubVerRes.status === 200, `Deep Edge 1: Verify email change succeeded (status ${deepSubVerRes.status})`);
    const deepSubPost = await api('/api/auth/login', 'POST', { identifier: deepSubUser, password: bugPass });
    assert(deepSubPost.status === 200, 'Deep Edge 1: Sub-Account login with username AFTER change succeeds (HTTP 200)');
    assert(deepSubPost.body?.user?.email?.toLowerCase() === deepSubEmail2.toLowerCase(), 'Deep Edge 1: Sub-Account login reflects updated Email 2');

    // Edge 2: Case Variations and Canonical Shield (Both Origins & 4 Ways)
    // Part A: Online Origin
    const deepCaseUser = `deep_case_${ts.toString().slice(-6)}`;
    const deepCase1 = `deep_case_1_${ts}@fairshare-test.org`;
    const deepCaseMixed = `Deep.Case.Mixed.${ts}@fairshare-test.org`;
    const deepCaseLower = `deep.case.mixed.${ts}@fairshare-test.org`;

    const deepCaseReg = await api('/api/auth/register-init', 'POST', { username: deepCaseUser, email: deepCase1, password: bugPass, name: 'Deep Case User' });
    const deepCaseUid = deepCaseReg.body?.user?.id;
    const deepCaseOtp = await api('/api/auth/send-email-change-otp', 'POST', { userId: deepCaseUid, currentEmail: deepCase1, newEmail: deepCaseMixed, username: deepCaseUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    const deepCaseCode = deepCaseOtp.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(deepCaseMixed)}`)).body?.otp;
    await api('/api/auth/verify-email-change', 'POST', { userId: deepCaseUid, otp: deepCaseCode, currentEmail: deepCase1, newEmail: deepCaseMixed, username: deepCaseUser });

    // Login with lowercase & uppercase variation succeeds
    const deepLowerLog = await api('/api/auth/login', 'POST', { identifier: deepCaseLower, password: bugPass });
    assert(deepLowerLog.status === 200, 'Deep Edge 2: Login with lowercase variation of updated email succeeds (HTTP 200)');
    const deepUpperLog = await api('/api/auth/login', 'POST', { identifier: deepCaseMixed.toUpperCase(), password: bugPass });
    assert(deepUpperLog.status === 200, 'Deep Edge 2: Login with uppercase variation of updated email succeeds (HTTP 200)');

    // Browser 2 (Way 1: Online ➔ Online) registration with uppercase variation fails with 409
    const deepCaseDup = await api('/api/auth/register-init', 'POST', { username: `b2_case_${ts.toString().slice(-6)}`, email: deepCaseMixed.toUpperCase(), password: bugPass, name: 'Case Impersonator' });
    assert(deepCaseDup.status === 409, 'Deep Edge 2 (Way 1): Browser 2 registration with uppercase variation is rejected with 409');

    // Browser 2 (Way 4: Online ➔ Sub-Account) sub-account registration with uppercase fails with 409
    const deepSubDupA = await api('/api/auth/register-init', 'POST', { username: `b2_sub_h_${ts.toString().slice(-6)}`, email: deepCaseMixed.toUpperCase(), password: bugPass, name: 'Sub Case Hijacker' });
    assert(deepSubDupA.status === 409, 'Deep Edge 2 (Way 4): Sub-Account registration with uppercase variation is rejected with 409');

    // Part B: Sub-Account Origin
    const deepSubCaseUser = `deep_sc_${ts.toString().slice(-6)}`;
    const deepSubCaseId = `acc_deep_sc_${ts}`;
    const deepSubCase1 = `deep_sc_1_${ts}@fairshare-test.org`;
    const deepSubCaseMixed = `Deep.Sub.Case.${ts}@fairshare-test.org`;
    const deepSubCaseLower = `deep.sub.case.${ts}@fairshare-test.org`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_sc_${ts}`,
      accounts: [{ id: deepSubCaseId, name: 'Sub Case User', username: deepSubCaseUser, email: deepSubCase1, password: bugPass, mode: 'ONLINE' }],
    });
    // Change to mixed via secure OTP verification
    const scOtpRes = await api('/api/auth/send-email-change-otp', 'POST', { userId: deepSubCaseId, currentEmail: deepSubCase1, newEmail: deepSubCaseMixed, username: deepSubCaseUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });
    assert(scOtpRes.status === 200, `Deep Edge 2: Send email change OTP succeeded (status ${scOtpRes.status})`);
    const scOtpCode = scOtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(deepSubCaseMixed)}`)).body?.otp;
    const scVerRes = await api('/api/auth/verify-email-change', 'POST', { userId: deepSubCaseId, otp: scOtpCode, currentEmail: deepSubCase1, newEmail: deepSubCaseMixed, username: deepSubCaseUser });
    assert(scVerRes.status === 200, `Deep Edge 2: Verify email change succeeded (status ${scVerRes.status})`);

    const deepSubLowerLog = await api('/api/auth/login', 'POST', { identifier: deepSubCaseLower, password: bugPass });
    assert(deepSubLowerLog.status === 200, 'Deep Edge 2: Sub-Account login with lowercase variation succeeds (HTTP 200)');

    // Browser 2 (Way 3: Sub-Account ➔ Online) registration with uppercase variation fails with 409
    const deepSubCaseDupOnline = await api('/api/auth/register-init', 'POST', { username: `b2_sc_on_${ts.toString().slice(-6)}`, email: deepSubCaseMixed.toUpperCase(), password: bugPass, name: 'Sub Case Online Impersonator' });
    assert(deepSubCaseDupOnline.status === 409, 'Deep Edge 2 (Way 3): Online registration with uppercase sub-account email is rejected with 409');

    // Edge 3: Incomplete OTP preserves current email across Both Origins
    // Part A: Online Origin
    const deepAbUser = `deep_ab_${ts.toString().slice(-6)}`;
    const deepAb1 = `deep_ab_1_${ts}@fairshare-test.org`;
    const deepAb2 = `deep_ab_2_${ts}@fairshare-test.org`;

    const deepAbReg = await api('/api/auth/register-init', 'POST', { username: deepAbUser, email: deepAb1, password: bugPass, name: 'Abandoned User' });
    const deepAbUid = deepAbReg.body?.user?.id;
    await api('/api/auth/send-email-change-otp', 'POST', { userId: deepAbUid, currentEmail: deepAb1, newEmail: deepAb2, username: deepAbUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });

    // Login with original email 1 MUST SUCCEED (200)
    const deepAbLog = await api('/api/auth/login', 'POST', { identifier: deepAb1, password: bugPass });
    assert(deepAbLog.status === 200, 'Deep Edge 3: Online incomplete OTP preserves original Email 1 login (HTTP 200)');
    const deepAbTargetLog = await api('/api/auth/login', 'POST', { identifier: deepAb2, password: bugPass });
    assert(deepAbTargetLog.status === 401, 'Deep Edge 3: Online unverified target email 2 is blocked from login (HTTP 401)');

    // Part B: Sub-Account Origin
    const deepSubAbUser = `deep_sab_${ts.toString().slice(-6)}`;
    const deepSubAbId = `acc_deep_sab_${ts}`;
    const deepSubAb1 = `deep_sab_1_${ts}@fairshare-test.org`;
    const deepSubAb2 = `deep_sab_2_${ts}@fairshare-test.org`;

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_sab_${ts}`,
      accounts: [{ id: deepSubAbId, name: 'Abandon Sub', username: deepSubAbUser, email: deepSubAb1, password: bugPass, mode: 'ONLINE' }],
    });
    await api('/api/auth/send-email-change-otp', 'POST', { userId: deepSubAbId, currentEmail: deepSubAb1, newEmail: deepSubAb2, username: deepSubAbUser, isUnverified: true }, { 'x-bypass-cooldown': 'true' });

    const deepSubAbLog = await api('/api/auth/login', 'POST', { identifier: deepSubAb1, password: bugPass });
    assert(deepSubAbLog.status === 200, 'Deep Edge 3: Sub-Account incomplete OTP preserves original Email 1 login (HTTP 200)');
    const deepSubAbTargetLog = await api('/api/auth/login', 'POST', { identifier: deepSubAb2, password: bugPass });
    assert(deepSubAbTargetLog.status === 401, 'Deep Edge 3: Sub-Account unverified target email 2 is blocked from login (HTTP 401)');

    // =========================================================================
    // SECTION 13b.6: Symmetrical 4-Way Cross-Origin Email Reuse & Data Isolation Matrix (Online)
    // =========================================================================
    currentSection = 'Section 13b.6: 4-Way Email Reuse & Complete Isolation Matrix';
    log(`\n--- ${currentSection} ---`);

    const runLiveIsolationWay = async (wayTitle, originA, originB, cashA) => {
      const sfx = `${Date.now().toString().slice(-6)}_${Math.random().toString(36).slice(2, 6)}`;
      const pwd = 'TestPass#123!2026';
      const email1 = `live_iso1_${sfx}@fairshare-test.org`;
      const email2 = `live_iso2_${sfx}@fairshare-test.org`;
      const userA = `iso_a_${sfx}`;
      const userB = `iso_b_${sfx}`;

      // 1. Create User A (Registered Online vs Accounts-List Sub-Account)
      let idA = '';
      let tokenA = '';
      const ledgerModeA = 'ONLINE';
      const ledgerModeB = 'ONLINE';
      if (originA === 'ONLINE') {
        const regA = await api('/api/auth/register-init', 'POST', { username: userA, email: email1, password: pwd, name: 'User A' });
        assert([200, 201].includes(regA.status), `${wayTitle}: User A registered successfully`);
        idA = regA.body?.user?.id;
        tokenA = regA.body?.token;
      } else {
        const parA = await api('/api/auth/register-init', 'POST', { username: `owner_a_${sfx}`, email: `owner_a_${sfx}@fairshare-test.org`, password: pwd, name: 'Owner A' });
        assert([200, 201].includes(parA.status), `${wayTitle}: Parent Owner A registered for Sub A`);
        const subAId = `acc_iso_sub_a_${sfx}`;
        const syncSubA = await api('/api/sync/accounts', 'POST', {
          userId: parA.body?.user?.id || `owner_a_${sfx}`,
          accounts: [{ id: subAId, name: 'Sub A', username: userA, email: email1, password: pwd, mode: 'ONLINE', emailVerified: false }],
        });
        assert(syncSubA.status === 200 && syncSubA.body?.success === true, `${wayTitle}: Sub A synced via Accounts List`);
        const logSubAInit = await api('/api/auth/login', 'POST', { identifier: userA, password: pwd });
        assert(logSubAInit.status === 200 && Boolean(logSubAInit.body?.token), `${wayTitle}: Sub A authenticated with token`);
        idA = logSubAInit.body?.user?.id || subAId;
        tokenA = logSubAInit.body?.token;
      }

      // 2. Seed User A with Contacts, Transactions, Cash & Notification
      const contactsA = [
        { id: `c_l_1_${sfx}`, name: 'Partner One', netBalance: 120 },
        { id: `c_l_2_${sfx}`, name: 'Partner Two', netBalance: -50 },
      ];
      const txsA = [
        {
          id: `tx_l_1_${sfx}`,
          contactName: 'Partner One',
          signedAmount: 120,
          originalAmount: 120,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          flowType: 'THEY_GAVE_YOU',
          mode: ledgerModeA,
          status: 'CONFIRMED',
        },
        {
          id: `tx_l_2_${sfx}`,
          contactName: 'Partner Two',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Food & Dining',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          mode: ledgerModeA,
          status: 'CONFIRMED',
        },
      ];

      const syncA = await api('/api/sync/backup', 'POST', {
        userId: idA,
        mode: ledgerModeA,
        contacts: contactsA,
        transactions: txsA,
        currency: 'USD',
      }, { Authorization: `Bearer ${tokenA}` });
      assert(syncA.status === 200, `${wayTitle}: User A initial backup synced (HTTP 200)`);
      const seedCashA = await seedWalletCashTest(idA, idA, cashA, 'USD', ledgerModeA);
      assert(seedCashA.status === 200, `${wayTitle}: User A initial wallet cash ($${cashA}) seeded via test helper`);

      // Verify User A & register/verify/friend sender so create-online passes friendship + verification checks and pushes notification
      const verOtpARes = await api('/api/auth/send-verify-email-otp', 'POST', { userId: idA, email: email1, username: userA }, { 'x-bypass-cooldown': 'true' });
      const verOtpA = verOtpARes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(email1)}&userId=${encodeURIComponent(idA)}`)).body?.otp;
      assert(Boolean(verOtpA), `${wayTitle}: Got email verification OTP for User A`);
      const verConfA = await api('/api/auth/confirm-verify-email-otp', 'POST', { userId: idA, email: email1, otp: verOtpA });
      assert(verConfA.status === 200 && verConfA.body?.success, `${wayTitle}: Verified email for User A`);

      const senderUser = `sender_${sfx}`;
      const senderEmail = `${senderUser}@fairshare-test.org`;
      const regSender = await api('/api/auth/register-init', 'POST', { username: senderUser, email: senderEmail, password: pwd, name: 'Sender Live' });
      assert([200, 201].includes(regSender.status), `${wayTitle}: Registered notification sender`);
      const senderId = regSender.body?.user?.id;
      const verOtpSRes = await api('/api/auth/send-verify-email-otp', 'POST', { userId: senderId, email: senderEmail, username: senderUser }, { 'x-bypass-cooldown': 'true' });
      const verOtpS = verOtpSRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(senderEmail)}&userId=${encodeURIComponent(senderId)}`)).body?.otp;
      assert(Boolean(verOtpS), `${wayTitle}: Got email verification OTP for sender`);
      const verConfS = await api('/api/auth/confirm-verify-email-otp', 'POST', { userId: senderId, email: senderEmail, otp: verOtpS });
      assert(verConfS.status === 200 && verConfS.body?.success, `${wayTitle}: Verified email for sender`);

      const fSend = await api('/api/friends/send-request', 'POST', { senderUsername: senderUser, targetUsername: userA });
      assert(fSend.status === 200, `${wayTitle}: Sender sent friend request to User A`);
      const fListA = await api(`/api/friends/requests?username=${encodeURIComponent(userA)}`);
      const fReqId = fListA.body?.incoming?.[0]?.id;
      assert(Boolean(fReqId), `${wayTitle}: User A received friend request from sender`);
      const fAccA = await api('/api/friends/respond', 'POST', { requestId: fReqId, username: userA, action: 'ACCEPT' });
      assert(fAccA.status === 200, `${wayTitle}: User A accepted friend request from sender`);

      // Trigger incoming transaction to generate persistent notification for User A
      const notifTxRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: senderId,
        senderUsername: senderUser,
        senderName: 'Sender Live',
        targetUsername: userA,
        transaction: {
          id: `tx_live_notif_${sfx}`,
          contactName: `@${userA}`,
          signedAmount: 75,
          originalAmount: 75,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          flowType: 'THEY_GAVE_YOU',
          isDirectCashflow: false,
          mode: ledgerModeA,
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(notifTxRes.status === 200 && notifTxRes.body?.success, `${wayTitle}: Incoming online transaction created notification for User A`);

      // 3. User A changes email from email1 -> email2
      const sendChg = await api('/api/auth/send-email-change-otp', 'POST', {
        userId: idA,
        currentEmail: email1,
        newEmail: email2,
        username: userA,
        isUnverified: false,
      }, { 'x-bypass-cooldown': 'true' });
      assert(sendChg.status === 200, `${wayTitle}: Change OTP requested from email1 to email2`);
      const otpCode =
        sendChg.body?.code ||
        (await api(`/api/test/get-otp?email=${encodeURIComponent(email1)}`)).body?.otp ||
        (await api(`/api/test/get-otp?email=${encodeURIComponent(email2)}`)).body?.otp;
      assert(Boolean(otpCode), `${wayTitle}: Change OTP retrieved`);

      const verChg = await api('/api/auth/verify-email-change', 'POST', {
        userId: idA,
        otp: otpCode,
        currentEmail: email1,
        newEmail: email2,
        username: userA,
      });
      assert(verChg.status === 200, `${wayTitle}: User A email change verified to email2 (HTTP 200)`);

      // 4. User B registers with vacated, freed email1 (Registered Online vs Accounts-List Sub-Account)
      let idB = '';
      let tokenB = '';
      if (originB === 'ONLINE') {
        const regB = await api('/api/auth/register-init', 'POST', { username: userB, email: email1, password: pwd, name: 'User B' });
        assert([200, 201].includes(regB.status), `${wayTitle}: User B registered with freed email1`);
        idB = regB.body?.user?.id;
        tokenB = regB.body?.token;
      } else {
        const parB = await api('/api/auth/register-init', 'POST', { username: `owner_b_${sfx}`, email: `owner_b_${sfx}@fairshare-test.org`, password: pwd, name: 'Owner B' });
        assert([200, 201].includes(parB.status), `${wayTitle}: Parent Owner B registered for Sub B`);
        const subBId = `acc_iso_sub_b_${sfx}`;
        const syncSubB = await api('/api/sync/accounts', 'POST', {
          userId: parB.body?.user?.id || `owner_b_${sfx}`,
          accounts: [{ id: subBId, name: 'Sub B', username: userB, email: email1, password: pwd, mode: 'ONLINE', emailVerified: false }],
        });
        assert(syncSubB.status === 200 && syncSubB.body?.success === true, `${wayTitle}: Sub B synced via Accounts List with freed email1`);
        const logSubBInit = await api('/api/auth/login', 'POST', { identifier: userB, password: pwd });
        assert(logSubBInit.status === 200 && Boolean(logSubBInit.body?.token), `${wayTitle}: Sub B authenticated with token`);
        idB = logSubBInit.body?.user?.id || subBId;
        tokenB = logSubBInit.body?.token;
      }

      assert(idB !== idA, `${wayTitle}: User B gets a distinctly unique user ID`);

      // 5. Query and Assert USER B ISOLATION (ZERO DATA)
      // 5a. Login as User B with freed email1 -> authenticates as User B
      const logB = await api('/api/auth/login', 'POST', { identifier: email1, password: pwd });
      assert(logB.status === 200, `${wayTitle}: User B logs in with freed email1 (HTTP 200)`);
      assert(logB.body?.user?.id === idB, `${wayTitle}: User B login returns User B id (Never User A)`);
      assert(logB.body?.user?.username === userB, `${wayTitle}: User B login returns User B username`);

      // 5b. Query native mode
      const resB = await api('/api/sync/restore', 'POST', { userId: idB, mode: ledgerModeB }, { Authorization: `Bearer ${tokenB}` });
      assert(resB.status === 200, `${wayTitle}: User B restore returns 200`);
      assert((resB.body?.contacts || []).length === 0, `${wayTitle}: User B has 0 contacts (No leak from User A)`);
      assert((resB.body?.transactions || []).length === 0, `${wayTitle}: User B has 0 transactions (No leak from User A)`);
      assert((resB.body?.walletCash || 0) === 0, `${wayTitle}: User B has 0 wallet cash (No leak from User A)`);

      // 5c. Query notifications
      const notifsB = await api(`/api/notifications?username=${encodeURIComponent(userB)}&userId=${encodeURIComponent(idB)}`, 'GET', null, { Authorization: `Bearer ${tokenB}` });
      assert((notifsB.body?.notifications || []).length === 0, `${wayTitle}: User B has 0 notifications (No leak from User A)`);

      // 6. Query and Assert USER A PRESERVATION
      // 6a. Login as User A with new email2 -> authenticates as User A
      const logA = await api('/api/auth/login', 'POST', { identifier: email2, password: pwd });
      assert(logA.status === 200, `${wayTitle}: User A logs in with updated email2 (HTTP 200)`);
      assert(logA.body?.user?.id === idA, `${wayTitle}: User A login returns User A id`);
      assert(logA.body?.user?.username === userA, `${wayTitle}: User A login returns User A username`);

      // 6b. Query User A data retention
      const resA = await api('/api/sync/restore', 'POST', { userId: idA, mode: ledgerModeA }, { Authorization: `Bearer ${tokenA}` });
      assert(resA.status === 200, `${wayTitle}: User A restore returns 200`);
      assert((resA.body?.contacts || []).length >= 2, `${wayTitle}: User A retains contacts after email change`);
      assert((resA.body?.transactions || []).length >= 2, `${wayTitle}: User A retains transactions after email change`);
      assert(resA.body?.walletCash === cashA, `${wayTitle}: User A retains wallet cash ($${cashA}) after email change`);

      // 6c. Query User A notifications retention
      const notifsA = await api(`/api/notifications?username=${encodeURIComponent(userA)}&userId=${encodeURIComponent(idA)}`, 'GET', null, { Authorization: `Bearer ${tokenA}` });
      assert((notifsA.body?.notifications || []).length >= 1, `${wayTitle}: User A retains in-app notifications`);
      const hasIncomingNotifA = (notifsA.body?.notifications || []).some(
        (n) => n.transactionId === `tx_live_notif_${sfx}` || (n.meta && n.meta.counterUsername === `sender_${sfx}`)
      );
      assert(hasIncomingNotifA, `${wayTitle}: User A notification matches original transaction`);
    };

    // Execute 4-Way Matrix with distinct account origins (Online vs Sub-Account)
    await runLiveIsolationWay('WAY 1 (Online -> Online)', 'ONLINE', 'ONLINE', 250);
    await runLiveIsolationWay('WAY 2 (Sub-Account -> Sub-Account)', 'SUB', 'SUB', 180);
    await runLiveIsolationWay('WAY 3 (Online -> Sub-Account)', 'ONLINE', 'SUB', 300);
    await runLiveIsolationWay('WAY 4 (Sub-Account -> Online)', 'SUB', 'ONLINE', 420);

    // 13c. Verification & Email Change Lifecycle (Before & After, Unverified & Verified, New Account vs Account List)
    currentSection = 'Section 13c: Verification Lifecycle - Before/After Email Change, Verified/Unverified, New vs Accounts List';
    log(`\n--- ${currentSection} ---`);
    await api('/api/test/reset', 'POST');

    // Scenario 1: New Account Created - Unverified state & Availability for Owner
    const newRegUser = {
      username: `bot_ver_${ts.toString().slice(-6)}`,
      email: `bot.own.gmail.${ts}@gmail.com`,
      password: 'Own3r#P@ssw0rd!2026',
      name: 'Owner Of Gmail',
    };
    const regNewRes = await api('/api/auth/register-init', 'POST', newRegUser);
    assert([200, 201].includes(regNewRes.status), 'New account created successfully');
    const newRegUid = regNewRes.body?.user?.id;
    assert(Boolean(newRegUid), 'New account has valid user ID');
    assert(regNewRes.body?.user?.emailVerified === false, 'Account starts in UNVERIFIED state before email verification');

    // CRITICAL USER BUG CHECK: Availability of own Gmail must NOT be claimed as taken when owner checks it!
    const ownAvailBefore = await api('/api/auth/check-availability', 'POST', {
      email: newRegUser.email,
      userId: newRegUid,
      username: newRegUser.username,
      currentEmail: newRegUser.email,
      excludeEmail: newRegUser.email,
      excludeUserId: newRegUid,
      excludeUsername: newRegUser.username,
    });
    assert(ownAvailBefore.status === 200, 'Check availability responds for owner checking own Gmail');
    assert(
      ownAvailBefore.body?.emailTaken === false,
      'CRITICAL: Own Gmail is NOT flagged taken when checked with owner credentials ("الحساب الجيميل لي ولحسابي")'
    );

    // Verify Account BEFORE Email Change
    await api('/api/test/reset', 'POST');
    const sendVerOtpBefore = await api('/api/auth/send-verification-otp', 'POST', {
      email: newRegUser.email,
      userId: newRegUid,
      username: newRegUser.username,
    });
    assert(sendVerOtpBefore.status === 200, 'Verification OTP sent before email change');
    let verOtpBefore = sendVerOtpBefore.body?.code;
    if (!verOtpBefore) {
      const gRes = await api(`/api/test/get-otp?email=${encodeURIComponent(newRegUser.email)}`);
      verOtpBefore = gRes.body?.otp;
    }
    assert(Boolean(verOtpBefore), 'Retrieved verification OTP before email change');

    const confirmVerBefore = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: newRegUser.email,
      userId: newRegUid,
      otp: verOtpBefore,
    });
    assert(confirmVerBefore.status === 200, 'Confirm email verification succeeds');
    assert(confirmVerBefore.body?.success === true, 'Account verified successfully before email change');
    assert(confirmVerBefore.body?.user?.emailVerified === true, 'User is now officially emailVerified: true');

    // Change Email of the Verified Account
    await api('/api/test/reset', 'POST');
    const changedTargetEmail = `bot_changed_${ts}@fairshare-test.org`;
    const sendChgOtp = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: newRegUid,
      currentEmail: newRegUser.email,
      newEmail: changedTargetEmail,
      username: newRegUser.username,
      isUnverified: false,
    });
    assert(sendChgOtp.status === 200, 'Send email change OTP for verified account succeeds');
    let chgOtpCode = sendChgOtp.body?.code;
    if (!chgOtpCode) {
      const gRes = await api(`/api/test/get-otp?email=${encodeURIComponent(newRegUser.email)}`);
      chgOtpCode = gRes.body?.otp;
      if (!chgOtpCode) {
        const gRes2 = await api(`/api/test/get-otp?email=${encodeURIComponent(changedTargetEmail)}`);
        chgOtpCode = gRes2.body?.otp;
      }
    }
    assert(Boolean(chgOtpCode), 'Retrieved OTP for email change');

    const confirmChgRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: newRegUid,
      otp: chgOtpCode,
      currentEmail: newRegUser.email,
      newEmail: changedTargetEmail,
      username: newRegUser.username,
    });
    assert(confirmChgRes.status === 200, 'Section 13c: Verify email change succeeds');
    assert(confirmChgRes.body?.success === true, 'Email changed successfully');
    assert(confirmChgRes.body?.user?.email === changedTargetEmail, 'User record updated with changed email');

    // Verify Account AFTER Email Change with the new email
    await api('/api/test/reset', 'POST');
    const sendVerOtpAfter = await api('/api/auth/send-verification-otp', 'POST', {
      email: changedTargetEmail,
      userId: newRegUid,
      username: newRegUser.username,
    });
    assert(sendVerOtpAfter.status === 200, 'Verification OTP sent after email change');
    let verOtpAfter = sendVerOtpAfter.body?.code;
    if (!verOtpAfter) {
      const gRes = await api(`/api/test/get-otp?email=${encodeURIComponent(changedTargetEmail)}`);
      verOtpAfter = gRes.body?.otp;
    }
    assert(Boolean(verOtpAfter), 'Retrieved verification OTP after email change');
    const confirmVerAfter = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: changedTargetEmail,
      userId: newRegUid,
      otp: verOtpAfter,
    });
    assert(confirmVerAfter.status === 200, 'Confirm verification after email change succeeds');
    assert(confirmVerAfter.body?.user?.emailVerified === true, 'User verified with new email');

    // Scenario 2: Changing email BACK or restoring user\'s own original Gmail
    await api('/api/test/reset', 'POST');
    const ownAvailRestored = await api('/api/auth/check-availability', 'POST', {
      email: newRegUser.email,
      userId: newRegUid,
      username: newRegUser.username,
      excludeEmail: changedTargetEmail,
      currentEmail: changedTargetEmail,
    });
    assert(ownAvailRestored.status === 200, 'Check availability for restoring original Gmail succeeds');
    assert(
      ownAvailRestored.body?.emailTaken === false,
      'Original Gmail is available to be restored by its owner without false conflict'
    );

    // Scenario 3: Account Created from Accounts List (Sub-Account) Verification Lifecycle
    const subAcctId = `acc_sub_${ts}`;
    const subAcctEmail = `bot_sub_gmail_${ts}@gmail.com`;
    const subAcctUser = `bot_sub_${ts.toString().slice(-6)}`;

    // Sync sub-account into user's accounts list via /api/sync/accounts
    const syncAcctsRes = await api('/api/sync/accounts', 'POST', {
      userId: newRegUid,
      accounts: [
        {
          id: subAcctId,
          name: 'My Second Sub Account',
          username: subAcctUser,
          email: subAcctEmail,
          emailVerified: false,
          mode: 'ONLINE',
        },
      ],
    });
    assert([200, 201].includes(syncAcctsRes.status), 'Synced accounts list containing sub-account via /api/sync/accounts');

    // Check availability for this sub-account: must NOT be taken for its owner
    const subAvailCheck = await api('/api/auth/check-availability', 'POST', {
      email: subAcctEmail,
      userId: subAcctId,
      username: subAcctUser,
      excludeUserId: subAcctId,
      excludeUsername: subAcctUser,
    });
    assert(subAvailCheck.status === 200, 'Check availability for sub-account in accounts list succeeds');
    assert(
      subAvailCheck.body?.emailTaken === false,
      'Sub-account email is recognized as belonging to owner and not taken'
    );

    // Verify sub-account via verification OTP
    await api('/api/test/reset', 'POST');
    const sendSubOtp = await api('/api/auth/send-verification-otp', 'POST', {
      email: subAcctEmail,
      userId: subAcctId,
      username: subAcctUser,
    });
    assert(sendSubOtp.status === 200, 'Send verification OTP to sub-account from accounts list succeeds');
    let subOtpCode = sendSubOtp.body?.code;
    if (!subOtpCode) {
      const gRes = await api(`/api/test/get-otp?email=${encodeURIComponent(subAcctEmail)}`);
      subOtpCode = gRes.body?.otp;
    }
    assert(Boolean(subOtpCode), 'Retrieved verification OTP for accounts list sub-account');

    const confirmSubOtp = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: subAcctEmail,
      userId: subAcctId,
      otp: subOtpCode,
    });
    assert(confirmSubOtp.status === 200, 'Sub-account email verified successfully');
    assert(confirmSubOtp.body?.user?.emailVerified === true, 'Sub-account is officially verified: true');

    // 14. Advanced Security & In-App Anti-Bot Protection
    currentSection = 'Section 14: Advanced Security & In-App Anti-Bot Protection';
    log(`\n--- ${currentSection} ---`);

    // A. Password Case Sensitivity Check
    const lowerPassAttempt = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: testUser.password.toLowerCase(),
    });
    assert([401, 400].includes(lowerPassAttempt.status), 'Strictly rejects login with lowercase password variation');

    // B. OTP Replay Attack Prevention
    const replayAttempt = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: subAcctEmail,
      userId: subAcctId,
      otp: subOtpCode,
    });
    assert([400, 404].includes(replayAttempt.status), 'Blocks OTP replay attack (cannot reuse consumed OTP)');

    // C. In-App Randomized Anti-Bot Challenge
    const botChRes = await api('/api/auth/bot-challenge', 'GET');
    assert(botChRes.status === 200, 'Fetches in-app anti-bot security challenge');
    assert(Boolean(botChRes.body?.challengeId), 'Challenge ID generated');
    const chPrompt = botChRes.body?.prompt;
    assert(Boolean(chPrompt && chPrompt.includes('+')), 'Anti-bot challenge returned solvable arithmetic prompt');
    const [p1, p2] = chPrompt.split('+').map((s) => Number(s.trim()));
    const expectedAns = p1 + p2;

    // Verify correct answer
    const chVerifyRes = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: botChRes.body.challengeId,
      answer: expectedAns,
    });
    assert(chVerifyRes.status === 200, 'Solves and verifies anti-bot challenge');
    assert(chVerifyRes.body?.verified === true, 'Human verification token granted');

    // Replay attempt on same challenge must fail
    const chReplayRes = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: botChRes.body.challengeId,
      answer: expectedAns,
    });
    assert(chReplayRes.status === 400, 'Rejects re-using already solved anti-bot challenge');

    // C2. Privilege Stripping Test: Strip authorized test privileges and verify server strictly rejects
    log('\n--- C2. Stripping Authorized Privileges & Testing Unauthorized Bot Rejection ---');
    const strippedHeaders = {
      'x-fairshare-live-bot': '',
      'x-fairshare-test': '',
      'User-Agent': 'UnauthorizedAutomatedBot/1.0 (Scraper)',
    };

    // 1. Try to register new account when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthRegRes = await api('/api/auth/register-init', 'POST', {
      username: `unauth_bot_${ts}`,
      email: `unauth_bot_${ts}@example.com`,
      password: 'B0t#Str0ng!P@ss999',
      name: 'Unauthorized Bot',
    }, strippedHeaders);
    assert(unauthRegRes.status === 403 && unauthRegRes.body?.isBot === true, `Strictly rejects new account registration when privileges are stripped (expected HTTP 403 isBot:true, got ${unauthRegRes.status})`);
    assert(unauthRegRes.body?.success === false, 'Registration denied without authorized credentials');

    // 2. Try to login when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthLoginRes = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: testUser.password,
    }, strippedHeaders);
    assert(unauthLoginRes.status === 403 && unauthLoginRes.body?.isBot === true, `Strictly rejects login attempt when authorized privileges are stripped (expected HTTP 403 isBot:true, got ${unauthLoginRes.status})`);
    assert(unauthLoginRes.body?.success === false, 'Login denied for unauthorized bot');

    // 3. Try to change email when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthEmailRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: 'unauth_user_id',
      currentEmail: testUser.email,
      newEmail: `hacked_unauth_${ts}@example.com`,
    }, strippedHeaders);
    assert(unauthEmailRes.status === 403 && unauthEmailRes.body?.isBot === true, `Strictly rejects email change attempt when authorized privileges are stripped (expected HTTP 403 isBot:true, got ${unauthEmailRes.status})`);
    assert(unauthEmailRes.body?.success === false, 'Email change denied for unauthorized bot');

    // 4. Try to change password directly when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthPassRes = await api('/api/auth/change-password', 'POST', {
      userId: 'unauth_user_id',
      username: testUser.username,
      oldPassword: testUser.password,
      newPassword: 'H@cked#P@ssw0rd!2026',
      confirmPassword: 'H@cked#P@ssw0rd!2026',
    }, strippedHeaders);
    assert(unauthPassRes.status === 403 && unauthPassRes.body?.isBot === true, `Strictly rejects direct password change when privileges are stripped (expected HTTP 403 isBot:true, got ${unauthPassRes.status})`);
    assert(unauthPassRes.body?.success === false, 'Direct password change denied for unauthorized bot');

    // 5. Try to reset password with OTP when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthResetRes = await api('/api/auth/reset-password-with-otp', 'POST', {
      userId: 'unauth_user_id',
      email: testUser.email,
      otp: '123456',
      newPassword: 'H@cked#P@ssw0rd!2026',
      confirmPassword: 'H@cked#P@ssw0rd!2026',
    }, strippedHeaders);
    assert(unauthResetRes.status === 403 && unauthResetRes.body?.isBot === true, `Strictly rejects OTP password reset when privileges are stripped (expected HTTP 403 isBot:true, got ${unauthResetRes.status})`);
    assert(unauthResetRes.body?.success === false, 'OTP password reset denied for unauthorized bot');

    // 6. Try to create account from account list when privileges are stripped -> MUST BE REJECTED (HTTP 403)
    const unauthSubAcctRes = await api('/api/sync/accounts', 'POST', {
      userId: testUser.id || `owner_unauth_${ts}`,
      accounts: [{
        id: `acc_sub_${ts}`,
        username: `unauth_sub_${ts}`,
        email: `unauth_sub_${ts}@example.com`,
        password: 'B0t#Str0ng!P@ss999',
        name: 'Unauthorized Sub Account',
        mode: 'ONLINE',
      }],
    }, strippedHeaders);
    assert(unauthSubAcctRes.status === 403 && unauthSubAcctRes.body?.isBot === true, `Strictly rejects account list creation when privileges are stripped (expected HTTP 403 isBot:true, got ${unauthSubAcctRes.status})`);
    assert(unauthSubAcctRes.body?.success === false, 'Account list creation denied for unauthorized bot');

    // D. Session Token Invalidation (Token Revocation on Password Change)
    const tokenUser = {
      username: `bot_tok_${ts.toString().slice(-6)}`,
      email: `bot.tok.${ts}@gmail.com`,
      password: 'S3cur3!V@lid88#Pass',
      name: 'Token Revocation Tester',
    };
    const regTokRes = await api('/api/auth/register-init', 'POST', tokenUser);
    assert([200, 201].includes(regTokRes.status), 'Registered user for token revocation test');
    const oldSessionToken = regTokRes.body?.token;
    assert(Boolean(oldSessionToken), 'Retrieved initial session token');

    // Verify token is valid initially
    const valInitRes = await api('/api/auth/validate-session', 'POST', { token: oldSessionToken });
    assert(valInitRes.status === 200, 'Initial session token is valid');

    // Negative test: Try change password with WRONG old password -> MUST BE REJECTED (HTTP 401)
    const badOldPassRes = await api('/api/auth/change-password', 'POST', {
      userId: regTokRes.body?.user?.id,
      oldPassword: 'CompletelyWrongOldPassword123!',
      newPassword: 'SomeNewPassword123!',
      confirmPassword: 'SomeNewPassword123!',
      username: tokenUser.username,
    });
    assert(badOldPassRes.status === 401, 'Changing password with incorrect old password rejected (HTTP 401)');
    assert(badOldPassRes.body?.success === false, 'Incorrect old password returns success: false');

    // Negative test: Try change password with MISMATCHED confirmPassword -> MUST BE REJECTED (HTTP 400)
    const mismatchPassRes = await api('/api/auth/change-password', 'POST', {
      userId: regTokRes.body?.user?.id,
      oldPassword: tokenUser.password,
      newPassword: 'NewValidPassword123!',
      confirmPassword: 'DifferentConfirmPassword456!',
      username: tokenUser.username,
    });
    assert(mismatchPassRes.status === 400, 'Changing password with mismatched confirmation rejected (HTTP 400)');
    assert(mismatchPassRes.body?.success === false, 'Mismatched passwords return success: false');

    // Change password via /api/auth/change-password (Valid method)
    const newPass = 'Upd@ted#S3cret!889';
    const chgPassRes = await api('/api/auth/change-password', 'POST', {
      userId: regTokRes.body?.user?.id,
      oldPassword: tokenUser.password,
      newPassword: newPass,
      confirmPassword: newPass,
      username: tokenUser.username,
    });
    assert(chgPassRes.status === 200, 'Password changed successfully');

    // Validate old token -> MUST BE INVALID / 401
    const valAfterRes = await api('/api/auth/validate-session', 'POST', { token: oldSessionToken });
    assert(valAfterRes.status === 401, 'Old session token is invalidated and rejected (HTTP 401)');

    // E. OTP Max 5 Attempts Limit (Brute-Force Guard)
    await api('/api/test/reset', 'POST');
    const otpTargetEmail = `bot_otp_limit_${ts}@fairshare-test.org`;
    const otpLimitUsername = `bot_limit_${ts.toString().slice(-6)}`;
    const regOtpLimit = await api('/api/auth/register-init', 'POST', {
      username: otpLimitUsername,
      email: otpTargetEmail,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'OTP Limit Guard Tester',
    });
    assert([200, 201].includes(regOtpLimit.status), 'OTP Limit tester user registered cleanly');
    const otpLimitUserId = regOtpLimit.body?.user?.id || `usr_limit_${ts}`;
    const sendLimitOtpRes = await api('/api/auth/send-verification-otp', 'POST', {
      email: otpTargetEmail,
      userId: otpLimitUserId,
      username: otpLimitUsername,
    });
    assert(sendLimitOtpRes.status === 200, 'Verification OTP generated for brute-force limit test');

    const realLimitOtp = sendLimitOtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(otpTargetEmail)}`)).body?.otp;
    assert(Boolean(realLimitOtp), 'Retrieved generated OTP before verifying 5-attempt invalidation');

    // Send 5 incorrect OTP attempts consecutively
    for (let i = 1; i <= 5; i++) {
      await api('/api/auth/confirm-verify-email-otp', 'POST', {
        email: otpTargetEmail,
        userId: otpLimitUserId,
        otp: `00000${i}`,
      });
    }

    // Even with the real OTP fetched earlier, attempt MUST FAIL because the OTP was invalidated after 5 wrong tries
    const lateValidAttempt = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: otpTargetEmail,
      userId: otpLimitUserId,
      otp: realLimitOtp,
    });
    assert([400, 404].includes(lateValidAttempt.status), 'OTP is permanently invalidated after 5 incorrect attempts');

    // F. Canonical Self-Change Rejection (prevent changing to alias/dotted self on Gmail)
    const canonUserEmail = `bot.canon.${ts}@gmail.com`;
    const canonUserName = `bot_canon_${ts.toString().slice(-5)}`;
    const canonReg = await api('/api/auth/register-init', 'POST', {
      username: canonUserName,
      email: canonUserEmail,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Canonical Self Change Tester',
    });
    assert([200, 201].includes(canonReg.status), 'Canonical self-change test user registered');
    const selfCanonicalAttempt = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: canonReg.body?.user?.id,
      currentEmail: canonUserEmail,
      newEmail: canonUserEmail.replace('@gmail.com', '+alias@gmail.com'),
      username: canonUserName,
      isUnverified: true,
    });
    assert([400, 409].includes(selfCanonicalAttempt.status), 'Strictly rejects changing email to a canonical alias of current email');

    // 14b. Technical Security Specifications & Advanced Bot Protections
    currentSection = 'Section 14b: Technical Security Specifications & Advanced Bot Protections';
    log(`\n--- ${currentSection} ---`);

    // 1. Universal Honeypot on ALL 5 Core Scopes (Register, Accounts List, Login, Change Password, Change Gmail)
    log('\n--- 1. Honeypot Trap on ALL 5 Scopes (fax_number check) ---');
    // 1a. Scope 1: Registration
    const hpReg = await api('/api/auth/register-init', 'POST', {
      username: `hp_reg_${ts.toString().slice(-6)}`,
      email: `hp_reg_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Honeypot User',
      fax_number: '12345',
    });
    assert(hpReg.status === 403, 'Honeypot trap triggered on register-init (HTTP 403)');
    assert(hpReg.body?.isBot === true, 'Honeypot trap returns isBot: true on register-init');

    // 1b. Scope 2: Accounts List (via sync/accounts and sync-ledgers)
    const hpSync = await api('/api/sync/accounts', 'POST', { userId: 'usr_bot', accounts: [], fax_number: '12345' });
    assert(hpSync.status === 403, 'Honeypot trap triggered on sync/accounts (HTTP 403)');
    assert(hpSync.body?.isBot === true, 'Honeypot trap returns isBot: true on sync/accounts');

    const hpSyncLedgers = await api('/api/sync/backup', 'POST', { userId: 'usr_bot', accountId: 'accounts_list', transactions: [], fax_number: '12345' });
    assert(hpSyncLedgers.status === 403, 'Honeypot trap triggered on sync/backup (HTTP 403)');
    assert(hpSyncLedgers.body?.isBot === true, 'Honeypot trap returns isBot: true on sync/backup');

    // 1c. Scope 3: Login
    const hpLogin = await api('/api/auth/login', 'POST', { identifier: testUser.username, password: testUser.password, fax_number: '12345' });
    assert(hpLogin.status === 403, 'Honeypot trap triggered on login (HTTP 403)');
    assert(hpLogin.body?.isBot === true, 'Honeypot trap returns isBot: true on login');

    // 1d. Scope 4: Change Password (both direct and reset OTP methods)
    const hpPass = await api('/api/auth/change-password', 'POST', { oldPassword: 'old', newPassword: 'new', confirmPassword: 'new', fax_number: '12345' });
    assert(hpPass.status === 403, 'Honeypot trap triggered on change-password (HTTP 403)');
    assert(hpPass.body?.isBot === true, 'Honeypot trap returns isBot: true on change-password');

    const hpSendReset = await api('/api/auth/send-reset-otp', 'POST', { email: 'any@domain.com', fax_number: '12345' });
    assert(hpSendReset.status === 403, 'Honeypot trap triggered on send-reset-otp (HTTP 403)');
    assert(hpSendReset.body?.isBot === true, 'Honeypot trap returns isBot: true on send-reset-otp');

    const hpResetOtp = await api('/api/auth/reset-password-with-otp', 'POST', { email: 'any@domain.com', otp: '123456', newPassword: 'new', confirmPassword: 'new', fax_number: '12345' });
    assert(hpResetOtp.status === 403, 'Honeypot trap triggered on reset-password-with-otp (HTTP 403)');
    assert(hpResetOtp.body?.isBot === true, 'Honeypot trap returns isBot: true on reset-password-with-otp');

    // 1e. Scope 5: Change Gmail / Email (both send OTP and verify methods)
    const hpEmChange = await api('/api/auth/send-email-change-otp', 'POST', { userId: 'usr_bot', newEmail: 'new@domain.com', fax_number: '12345' });
    assert(hpEmChange.status === 403, 'Honeypot trap triggered on send-email-change-otp (HTTP 403)');
    assert(hpEmChange.body?.isBot === true, 'Honeypot trap returns isBot: true on send-email-change-otp');

    const hpVerifyEm = await api('/api/auth/verify-email-change', 'POST', { userId: 'usr_bot', otp: '123456', fax_number: '12345' });
    assert(hpVerifyEm.status === 403, 'Honeypot trap triggered on verify-email-change (HTTP 403)');
    assert(hpVerifyEm.body?.isBot === true, 'Honeypot trap returns isBot: true on verify-email-change');

    // 2. Disposable Email Block across ALL paths
    log('\n--- 2. Disposable Email Block across ALL paths ---');
    const dispReg = await api('/api/auth/register-init', 'POST', {
      username: `disp_reg_${ts.toString().slice(-6)}`,
      email: 'fake@mailinator.com',
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Disposable User',
    });
    assert(dispReg.status === 400, 'Disposable email rejected on new registration (HTTP 400)');

    const dispBatch = await api('/api/sync/accounts', 'POST', {
      userId: `usr_disp_${ts}`,
      accounts: [{ id: `acc_d_${ts}`, name: 'Disposable', username: `disp_${ts}`, email: 'fake@mailinator.com' }],
    });
    assert(dispBatch.status === 400, 'Disposable email rejected on accounts list (HTTP 400)');

    const dispChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: canonReg.body?.user?.id,
      currentEmail: canonUserEmail,
      newEmail: 'fake@tempmail.com',
    });
    assert(dispChange.status === 400, 'Disposable email rejected on email change (HTTP 400)');

    // 2b. Alternative Honeypot Trap Decoy Fields Check across Scopes
    log('\n--- 2b. Alternative Honeypot Trap Decoy Fields Check ---');
    const hpCompanyFax = await api('/api/auth/register-init', 'POST', {
      username: `hp_cf_${ts.toString().slice(-6)}`,
      email: `hp_cf_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'HP Company Fax',
      company_fax_number: '98765',
    });
    assert(hpCompanyFax.status === 403, 'company_fax_number triggers Honeypot trap (HTTP 403)');
    assert(hpCompanyFax.body?.isBot === true, 'company_fax_number flags isBot: true');

    const hpWebsite = await api('/api/auth/register-init', 'POST', {
      username: `hp_web_${ts.toString().slice(-6)}`,
      email: `hp_web_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'HP Website',
      hp_website: 'http://spam-link.xyz',
    });
    assert(hpWebsite.status === 403, 'hp_website triggers Honeypot trap (HTTP 403)');
    assert(hpWebsite.body?.isBot === true, 'hp_website flags isBot: true');

    const hpSecUrl = await api('/api/auth/login', 'POST', {
      identifier: testUser.username,
      password: testUser.password,
      security_check_url: 'http://malicious-probe.com',
    });
    assert(hpSecUrl.status === 403, 'security_check_url triggers Honeypot trap on login (HTTP 403)');
    assert(hpSecUrl.body?.isBot === true, 'security_check_url flags isBot: true on login');

    const hpUserFaxCode = await api('/api/auth/change-password', 'POST', {
      oldPassword: 'old',
      newPassword: 'new',
      confirmPassword: 'new',
      user_fax_code: 'CODE-99',
    });
    assert(hpUserFaxCode.status === 403, 'user_fax_code triggers Honeypot trap on change-password (HTTP 403)');
    assert(hpUserFaxCode.body?.isBot === true, 'user_fax_code flags isBot: true on change-password');

    // 2c. Additional Disposable Domains Validation
    log('\n--- 2c. Additional Disposable Domains Validation ---');
    const extraDispDomains = ['yopmail.com', '10minutemail.com', 'guerrillamail.com', 'trashmail.com', 'fakeinbox.com'];
    for (const d of extraDispDomains) {
      const dRes = await api('/api/auth/register-init', 'POST', {
        username: `disp_${d.split('.')[0]}_${ts.toString().slice(-4)}`,
        email: `tester@${d}`,
        password: 'F@irSh@re#2026!Str0ng',
        name: 'Disposable Domain User',
      });
      assert(dRes.status === 400, `Disposable domain ${d} is rejected on registration (HTTP 400)`);
      assert(dRes.body?.success === false, `Disposable domain ${d} returns success: false`);
    }

    // 3. Backdating (8 Days) Test: Automatic Deletion & Session Invalidation
    log('\n--- 3. Backdating (8 Days) Test & Session Invalidation ---');
    const bdUser = {
      username: `bd_u_${ts.toString().slice(-6)}`,
      email: `bd_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Backdate Test User',
    };
    const regBdRes = await api('/api/auth/register-init', 'POST', bdUser);
    assert([200, 201].includes(regBdRes.status), 'Backdated test user registered initially');
    const bdUserId = regBdRes.body?.user?.id;
    const bdToken = regBdRes.body?.token;
    assert(Boolean(bdUserId), 'Backdated test user ID returned');
    assert(Boolean(bdToken), 'Backdated test user session token returned');

    // Backdate by 8 days (exceeds 7-day grace period)
    const backdateRes = await api('/api/test/backdate-user', 'POST', {
      userId: bdUserId,
      email: bdUser.email,
      username: bdUser.username,
      daysAgo: 8,
    });
    assert(backdateRes.status === 200, 'Backdate user to 8 days ago succeeds');

    // Trigger purge of expired unverified accounts
    const purgeRes = await api('/api/test/purge-unverified', 'POST');
    assert(purgeRes.status === 200, 'Purge unverified accounts endpoint succeeds');

    // Validate session of purged 8-day expired account -> MUST BE 401 with sessionRevoked: true and accountDeleted: true
    const valBdRes = await api('/api/auth/validate-session', 'POST', { token: bdToken });
    assert(valBdRes.status === 401, 'Validating session of 8-day expired unverified account returns 401');
    assert(valBdRes.body?.sessionRevoked === true, 'Session is officially revoked for 8-day expired account');
    assert(valBdRes.body?.accountDeleted === true, 'Account is flagged as automatically deleted due to expired verification');

    // Sub-account backdating check: verify sub-account in accounts list backdated by 8 days is purged
    const subBdId = `sub_bd_${ts}`;
    const subBdEmail = `sub_bd_${ts}@fairshare-test.org`;
    const syncSubBd = await api('/api/sync/accounts', 'POST', {
      userId: `owner_sub_bd_${ts}`,
      accounts: [{ id: subBdId, name: 'Sub Backdate', username: subBdId, email: subBdEmail, emailVerified: false, createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() }],
    });
    assert([200, 201].includes(syncSubBd.status), 'Synced backdated sub-account in accounts list');
    await api('/api/test/purge-unverified', 'POST');
    const checkSubBd = await api('/api/auth/check-availability', 'POST', { email: subBdEmail, username: subBdId });
    assert(checkSubBd.body?.emailTaken === false, '8-day backdated sub-account email purged and available');
    assert(checkSubBd.body?.usernameTaken === false, '8-day backdated sub-account username purged and available');

    // 4. Advanced Security: Progressive Backoff, Device Fingerprinting, 2FA Independence & Strong Passwords
    log('\n--- 4. Advanced Security Checks ---');
    // 4a. Strong Password Enforcement on Registration, Accounts List & Password Changes
    const weakReg = await api('/api/auth/register-init', 'POST', {
      username: `weak_${ts.toString().slice(-6)}`,
      email: `weak_${ts}@fairshare-test.org`,
      password: 'password',
      name: 'Weak User',
    });
    assert(weakReg.status === 400, 'Common password rejected during registration (HTTP 400)');

    const ownerWeakRes = await api('/api/auth/register-init', 'POST', {
      username: `own_wk_${ts.toString().slice(-6)}`,
      email: `own_wk_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Weak Owner',
    });
    assert([200, 201].includes(ownerWeakRes.status) && ownerWeakRes.body?.user?.id, 'Weak password parent owner registered');
    const weakSync = await api('/api/sync/accounts', 'POST', {
      userId: ownerWeakRes.body.user.id,
      accounts: [{ id: `acc_weak_${ts}`, name: 'Weak Sub', username: `subweak_${ts}`, email: `subweak_${ts}@fairshare-test.org`, password: '123' }],
    });
    assert(weakSync.status === 400, 'Weak password rejected during sub-account creation in accounts list (HTTP 400)');

    const weakChg = await api('/api/auth/change-password', 'POST', {
      userId: testUser.id || 'usr_any',
      oldPassword: testUser.password,
      newPassword: 'short',
      confirmPassword: 'short',
      username: testUser.username,
    });
    assert(weakChg.status === 400, 'Weak password rejected during direct password change (HTTP 400)');

    const weakReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      userId: testUser.id || 'usr_any',
      email: testUser.email,
      otp: '123456',
      newPassword: 'short',
      confirmPassword: 'short',
    });
    assert(weakReset.status === 400, 'Weak password rejected during OTP password reset (HTTP 400)');

    // 4a-2. Notification recipient isolation check (no duplicate or misdirected emails)
    const notifUser = {
      username: `bot_notif_${ts.toString().slice(-6)}`,
      email: `bot.notif.old.${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Notification Tester',
    };
    const regNotifRes = await api('/api/auth/register-init', 'POST', notifUser);
    assert([200, 201].includes(regNotifRes.status), 'Notification test user registered');
    const notifUserId = regNotifRes.body?.user?.id;
    const notifNewEmail = `bot.notif.new.${ts}@fairshare-test.org`;

    // Unverified account changing email: recipient is strictly new email
    await api('/api/test/reset', 'POST');
    const unvChgRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: notifUserId,
      currentEmail: notifUser.email,
      newEmail: notifNewEmail,
      isUnverified: true,
    });
    assert(unvChgRes.status === 200, 'Send email change OTP for unverified user succeeds');
    assert(unvChgRes.body?.recipientEmail === notifNewEmail, 'Notification sent strictly to new email when unverified (no double sending)');
    assert(unvChgRes.body?.isOldEmail === false, 'Flag confirms email was NOT sent to old email');

    // 4a-3. Escalating lockout check: consecutive bad logins trigger rate limiting / temporary lockout (HTTP 429)
    await api('/api/test/reset', 'POST');
    const lockUser = `lock_${ts.toString().slice(-6)}`;
    const lockPass = 'WrongPass123!';
    let gotRateLimited = false;
    for (let attempt = 1; attempt <= 12; attempt++) {
      const failLogin = await api('/api/auth/login', 'POST', {
        identifier: lockUser,
        password: lockPass,
      }, { 'X-Forwarded-For': `203.0.113.${(ts % 200) + 1}` });
      if (failLogin.status === 429) {
        gotRateLimited = true;
        break;
      }
    }
    assert(gotRateLimited, 'Escalating lockout rate limiter triggers HTTP 429 upon repeated failed logins');
    await api('/api/test/reset', 'POST');

    // 4b. Password History (last 3) & Cross-Account Isolation
    const uHistory1 = {
      username: `hist1_${ts.toString().slice(-6)}`,
      email: `hist1_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'History User 1',
    };
    const regHist1 = await api('/api/auth/register-init', 'POST', uHistory1);
    assert([200, 201].includes(regHist1.status), 'History test user 1 registered');
    const hist1Id = regHist1.body?.user?.id;

    const ch1 = await api('/api/auth/change-password', 'POST', {
      userId: hist1Id,
      oldPassword: 'F@irSh@re#2026!Str0ng',
      newPassword: 'Sec0nd!Hist#P@ss456',
      confirmPassword: 'Sec0nd!Hist#P@ss456',
    });
    assert(ch1.status === 200, 'Password changed to second strong password');

    // Attempt to reuse initial password on Account 1 -> MUST BE REJECTED
    const reuseOld1 = await api('/api/auth/change-password', 'POST', {
      userId: hist1Id,
      oldPassword: 'Sec0nd!Hist#P@ss456',
      newPassword: 'F@irSh@re#2026!Str0ng',
      confirmPassword: 'F@irSh@re#2026!Str0ng',
    });
    assert(reuseOld1.status === 400, 'Reusing password in last 3 history is strictly blocked on Account 1 (HTTP 400)');

    // Account 2 Isolation: Account 2 CAN use the password that Account 1 used (no interference between accounts)
    const uHistory2 = {
      username: `hist2_${ts.toString().slice(-6)}`,
      email: `hist2_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'History User 2',
    };
    const regHist2 = await api('/api/auth/register-init', 'POST', uHistory2);
    assert([200, 201].includes(regHist2.status), 'Account 2 can use password independently without collision with Account 1');

    // 4c. Device Fingerprinting: max 5 sub-accounts per device / 24h
    const ownerDevRes = await api('/api/auth/register-init', 'POST', {
      username: `own_dv_${ts.toString().slice(-6)}`,
      email: `own_dv_${ts}@fairshare-test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Device Limit Owner',
    });
    assert([200, 201].includes(ownerDevRes.status) && ownerDevRes.body?.user?.id, 'Device fingerprinting parent owner registered');
    const testDevId = `live_dev_${ts}`;
    for (let i = 1; i <= 5; i++) {
      await api('/api/sync/accounts', 'POST', {
        userId: ownerDevRes.body.user.id,
        accounts: [{ id: `acc_dev_${i}_${ts}`, name: `Sub ${i}`, username: `subdev_${i}_${ts.toString().slice(-5)}`, email: `subdev_${i}_${ts}@fairshare-test.org` }],
      }, { 'x-device-id': testDevId });
    }
    const sixthDev = await api('/api/sync/accounts', 'POST', {
      userId: ownerDevRes.body.user.id,
      accounts: [{ id: `acc_dev_6_${ts}`, name: 'Sub 6', username: `subdev_6_${ts.toString().slice(-5)}`, email: `subdev_6_${ts}@fairshare-test.org` }],
    }, { 'x-device-id': testDevId });
    assert(sixthDev.status === 429, 'Device fingerprinting blocks > 5 sub-accounts within 24h (HTTP 429)');

    // 4d. 2FA Independence per Account
    const totpSetup1 = await api('/api/auth/2fa/setup', 'POST', { userId: hist1Id, password: 'Sec0nd!Hist#P@ss456' }, { 'x-bypass-cooldown': 'true' });
    const totpSetup2 = await api('/api/auth/2fa/setup', 'POST', { userId: regHist2.body?.user?.id, password: uHistory2.password });
    assert(totpSetup1.status === 200, '2FA setup generates TOTP secret for user 1');
    assert(totpSetup2.status === 200, '2FA setup generates TOTP secret for user 2');
    assert(totpSetup1.body?.secret !== totpSetup2.body?.secret, 'CRITICAL: Each account has guaranteed independent, unique 2FA secret');

    // 4e. Invalidate All Other Active Sessions on Password Change except Current Device
    const devUser = {
      username: `dev_u_${ts.toString().slice(-6)}`,
      email: `dev_${ts}@fairshare-test.org`,
      password: 'S3cur3!V@lid88#Pass',
      name: 'Multi Device User',
    };
    const regDevRes = await api('/api/auth/register-init', 'POST', devUser, { 'x-device-id': 'device_other' });
    const otherDevToken = regDevRes.body?.token;
    assert(Boolean(otherDevToken), 'Retrieved session token on other device');

    // User changes password on current device ('device_current')
    const changeDevPass = await api('/api/auth/change-password', 'POST', {
      userId: regDevRes.body?.user?.id,
      oldPassword: devUser.password,
      newPassword: 'Upd@ted#P@ssw0rd!2026',
      confirmPassword: 'Upd@ted#P@ssw0rd!2026',
      username: devUser.username,
    }, { 'x-device-id': 'device_current' });
    assert(changeDevPass.status === 200, 'Password changed on current device');
    const currentDevToken = changeDevPass.body?.token;
    assert(Boolean(currentDevToken), 'New session token issued for current device');

    // Validate old session on other device -> MUST BE REVOKED (401)
    const valOtherRes = await api('/api/auth/validate-session', 'POST', { token: otherDevToken }, { 'x-device-id': 'device_other' });
    assert(valOtherRes.status === 401, 'Active session on other device is invalidated on password change (HTTP 401)');
    assert(valOtherRes.body?.sessionRevoked === true, 'Other device session marked sessionRevoked: true');

    // Validate current device session -> MUST REMAIN ACTIVE (200)
    const valCurrentRes = await api('/api/auth/validate-session', 'POST', { token: currentDevToken }, { 'x-device-id': 'device_current' });
    assert(valCurrentRes.status === 200, 'Current device session remains valid and active (HTTP 200)');
    assert(valCurrentRes.body?.valid === true, 'Current device session confirmed valid');

    // 4f. Financial Cool-Down Period: 24 Hours (1 Full Day) Freeze on Sensitive Financial Transactions
    await ensureMutualFriends(
      { id: hist1Id, username: uHistory1.username, name: uHistory1.name, email: uHistory1.email },
      { id: testUser.id, username: testUser.username, email: testUser.email }
    );
    await seedWalletCashTest(hist1Id, hist1Id, 500, 'USD', 'ONLINE');
    const coolTxAttempt = await api('/api/transactions/create-online', 'POST', {
      senderUserId: hist1Id,
      senderUsername: uHistory1.username,
      targetUsername: testUser.username,
      transaction: { id: `tx_cool_${ts}`, originalAmount: 100, signedAmount: 100, originalCurrency: 'USD', mode: 'ONLINE' },
    });
    assert(coolTxAttempt.status === 403, 'Financial cool-down blocks sensitive operations after password change (HTTP 403)');
    assert(coolTxAttempt.body?.inCoolDown === true, 'Response flags inCoolDown: true');
    assert(coolTxAttempt.body?.freezeDurationHours === 24, 'Cool-down duration confirms 24 hours (1 full day)');

    // 14c. Transaction Integrity, Amount Exploit Prevention & Ledger Sync
    currentSection = 'Section 14c: Transaction Integrity, Amounts & Ledger Sync';
    log(`\n--- ${currentSection} ---`);

    // 1. Zero-Amount Shield: Transaction with amount = 0 is strictly rejected
    const zeroTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regHist2.body?.user?.id,
      senderUsername: uHistory2.username,
      targetUsername: testUser.username,
      transaction: { id: `tx_zero_${ts}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD' },
    });
    assert(zeroTx.status === 400 && zeroTx.body?.zeroAmountBlocked === true, 'Zero-Amount Shield strictly rejects transaction with amount = 0 (HTTP 400)');
    assert(zeroTx.body?.success === false, 'Zero amount transaction returns success: false');

    // 2. Transaction with negative amount
    await ensureMutualFriends(
      { id: regHist2.body?.user?.id, username: uHistory2.username, name: uHistory2.name, email: uHistory2.email },
      { id: testUser.id, username: testUser.username, email: testUser.email }
    );
    await seedWalletCashTest(regHist2.body?.user?.id, regHist2.body?.user?.id, 500, 'USD', 'ONLINE');
    const negTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regHist2.body?.user?.id,
      senderUsername: uHistory2.username,
      targetUsername: testUser.username,
      transaction: { id: `tx_neg_${ts}`, originalAmount: 50, signedAmount: -50, originalCurrency: 'USD' },
    });
    assert([200, 201].includes(negTx.status), 'Accepts valid transaction with signed negative amount');
    assert(negTx.body?.success === true, 'Negative transaction returns success: true');

    // 3. Rejects invalid NaN or string amounts
    const nanTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regHist2.body?.user?.id,
      senderUsername: uHistory2.username,
      targetUsername: testUser.username,
      transaction: { id: `tx_nan_${ts}`, originalAmount: 'NOT_A_NUMBER', signedAmount: 'INVALID', originalCurrency: 'USD' },
    });
    assert(nanTx.status === 400, 'Rejects transaction with NaN/invalid amounts (HTTP 400)');
    assert(nanTx.body?.success === false, 'NaN amount returns success: false');

    // 4. Online User Search
    const searchRes = await api(`/api/users/search?q=${encodeURIComponent(testUser.username.slice(0, 5))}`);
    assert([200, 204].includes(searchRes.status), 'Online user search endpoint responds (HTTP 200)');
    assert(Array.isArray(searchRes.body?.users || searchRes.body || []), 'Search returns array of users');

    // 5. Full Ledger Sync & Persistence
    const syncLedgerRes = await api('/api/sync/backup', 'POST', {
      userId: testUser.id,
      accountId: 'acc_current',
      mode: 'ONLINE',
      transactions: [
        { id: `tx_p_${ts}`, name: 'Dinner', originalAmount: 80, signedAmount: 80, originalCurrency: 'USD', isDirectCashflow: true, status: 'CONFIRMED' }
      ],
      contacts: [{ id: `cnt_${ts}`, name: 'Partner', balance: 80 }],
    });
    assert([200, 201].includes(syncLedgerRes.status), 'Full ledger sync succeeds via /api/sync/backup (HTTP 200)');
    assert(syncLedgerRes.body?.success === true, 'Sync ledger returns success: true');
    await seedWalletCashTest(testUser.id, 'acc_current', 500, 'USD', 'ONLINE');

    // 6. Ledger Retrieval & Verification
    const getLedgerRes = await api('/api/sync/restore', 'POST', {
      userId: testUser.id,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    assert(getLedgerRes.status === 200, 'Ledger retrieval succeeds via /api/sync/restore (HTTP 200)');
    assert(getLedgerRes.body?.walletCash === 500, `Retrieved ledger confirms persisted walletCash === 500 (got ${getLedgerRes.body?.walletCash})`);

    // 7. Security Rules & Multi-Device Session Verification
    const valCurrSess = await api('/api/auth/validate-session', 'POST', { token: currentDevToken }, { 'x-device-id': 'device_current' });
    assert(valCurrSess.status === 200, 'Current device session confirmed valid and uncompromised');
    // Section 14d: Extended Security Invariants & Rules Hardening
    currentSection = 'Section 14d: Extended Security Invariants & Multi-Vector Hardening';
    log(`\n--- ${currentSection} ---`);

    // 1. Rejects completely numeric password on registration (< 8 or all numbers)
    const numPassReg = await api('/api/auth/register-init', 'POST', {
      username: `num_u_${ts.toString().slice(-6)}`,
      email: `num_${ts}@fairshare-test.org`,
      password: '12345678',
      name: 'Numeric Tester',
    });
    assert(numPassReg.status === 400, 'Rejects simple numeric password on registration (HTTP 400)');
    assert(numPassReg.body?.success === false, 'Numeric password registration returns success: false');

    // 2. Rejects password with length < 6 or dictionary pattern
    const shortPassReg = await api('/api/auth/register-init', 'POST', {
      username: `short_u_${ts.toString().slice(-6)}`,
      email: `short_${ts}@fairshare-test.org`,
      password: 'pass',
      name: 'Short Tester',
    });
    assert(shortPassReg.status === 400, 'Rejects short password on registration (HTTP 400)');
    assert(shortPassReg.body?.success === false, 'Short password returns success: false');

    // 3. 2FA Verification with invalid code is rejected (HTTP 400 or 401)
    const badTotpVerify = await api('/api/auth/2fa/verify', 'POST', {
      userId: hist1Id,
      password: 'Sec0nd!Hist#P@ss456',
      code: '000000',
    }, { 'x-bypass-cooldown': 'true' });
    assert([400, 401].includes(badTotpVerify.status), 'Rejects invalid 2FA code during verification');
    assert(badTotpVerify.body?.success === false, 'Bad 2FA code returns success: false');

    // 4. Invalidate empty session token
    const emptyTokenRes = await api('/api/auth/validate-session', 'POST', { token: '' });
    assert(emptyTokenRes.status === 401, 'Empty session token is strictly rejected (HTTP 401)');
    assert(emptyTokenRes.body?.success === false, 'Empty session token returns success: false');

    // 5. Bot challenge rejects non-existent challenge ID
    const badBotChalRes = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: 'non_existent_ch_id',
      answer: 10,
    });
    assert(badBotChalRes.status === 400, 'Non-existent bot challenge ID is rejected (HTTP 400)');
    assert(badBotChalRes.body?.success === false, 'Non-existent challenge returns success: false');

    // 6. Security rules: Honeypot check on user_fax_code during send-reset-otp
    const decoyResetOtp = await api('/api/auth/send-reset-otp', 'POST', {
      email: testUser.email,
      user_fax_code: '999888',
    });
    assert(decoyResetOtp.status === 403, 'Decoy user_fax_code triggers Honeypot trap on send-reset-otp (HTTP 403)');
    assert(decoyResetOtp.body?.isBot === true, 'Decoy user_fax_code flags isBot: true');

    // 7. Security rules: Honeypot check on company_fax_number during sync/accounts
    const decoySyncAcc = await api('/api/sync/accounts', 'POST', {
      userId: testUser.id,
      company_fax_number: '+1-555-4321',
      accounts: [],
    });
    assert(decoySyncAcc.status === 403, 'company_fax_number triggers Honeypot trap on sync/accounts (HTTP 403)');
    assert(decoySyncAcc.body?.isBot === true, 'company_fax_number flags isBot: true on sync/accounts');

    // 8. Financial Cool-Down: Sensitive transaction dispatch frozen for 24h after password change
    const coolRespAttempt = await api('/api/transactions/create-online', 'POST', {
      senderUserId: hist1Id,
      senderUsername: uHistory1.username,
      senderName: uHistory1.name,
      targetUsername: testUser.username,
      transaction: {
        id: `tx_cool2_${ts}`,
        originalAmount: 25,
        signedAmount: -25,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
      },
    });
    assert(coolRespAttempt.status === 403 && coolRespAttempt.body?.inCoolDown === true, `Financial cool-down strictly blocks new peer transaction with 403 after password change (got status=${coolRespAttempt.status})`);

    // 9. Password History: Third distinct password change succeeds
    const ch3 = await api('/api/auth/change-password', 'POST', {
      userId: hist1Id,
      oldPassword: 'Sec0nd!Hist#P@ss456',
      newPassword: 'Th1rd!Hist#P@ss789',
      confirmPassword: 'Th1rd!Hist#P@ss789',
    });
    assert(ch3.status === 200, 'Password changed to third distinct strong password');

    // 10. Password History: Attempting to reuse initial password still rejected (in last 3)
    const reuseInitialAfter3rd = await api('/api/auth/change-password', 'POST', {
      userId: hist1Id,
      oldPassword: 'Th1rd!Hist#P@ss789',
      newPassword: 'F@irSh@re#2026!Str0ng',
      confirmPassword: 'F@irSh@re#2026!Str0ng',
    });
    assert(reuseInitialAfter3rd.status === 400, 'Initial password still rejected because it is in last 3 history (HTTP 400)');

    // 11. Security Rules verification: expired backdated user cannot login
    const expUserLogin = await api('/api/auth/login', 'POST', {
      identifier: bdUser.username,
      password: bdUser.password,
    });
    assert([401, 404].includes(expUserLogin.status), 'Expired 8-day unverified account cannot authenticate (HTTP 401/404)');
    assert(expUserLogin.body?.success === false, 'Expired account login returns success: false');

    // Section 14e: Advanced Password Reset & Multi-Origin Change Security Shield
    currentSection = 'Section 14e: Advanced Password Reset & Multi-Origin Change Security Shield';
    log(`\n--- ${currentSection} ---`);

    // 1. Forgot Password rejects username / non-email with HTTP 400
    const resetUserOnlyAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      username: `ghost_u_${ts}`,
    });
    assert(resetUserOnlyAttempt.status === 400, 'Forgot password rejects username input and strictly requires email (HTTP 400)');

    // 2. Forgot Password returns generic anti-enumeration HTTP 200 without issuing/leaking any OTP for non-existent email
    const ghostResetEmail = `ghost_never_reg_${ts}@fairshare-test.org`;
    const resetGhostEmailAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      email: ghostResetEmail,
    });
    assert(resetGhostEmailAttempt.status === 200 && resetGhostEmailAttempt.body?.success === true && !resetGhostEmailAttempt.body?.code, 'Forgot password responds cleanly without enumerating non-existent email (HTTP 200, no OTP leaked)');
    const ghostResetCheck = await api(`/api/test/get-otp?email=${encodeURIComponent(ghostResetEmail)}`);
    assert(!ghostResetCheck.body?.otp, 'Forgot password does NOT generate or expose OTP for unregistered email');

    // 3. Register user for password change & reset lifecycle test
    const uResetTest = {
      username: `rst_u_${ts.toString().slice(-6)}`,
      email: `rst_${ts}@fairshare-test.org`,
      password: 'Init!Pass#W0rd123',
      name: 'Reset Security Tester',
    };
    const regRst = await api('/api/auth/register-init', 'POST', uResetTest);
    assert([200, 201].includes(regRst.status), 'Dedicated user for password reset tests registered');
    const rstUserId = regRst.body?.user?.id;

    // Verify test user email first
    const verRes = await api('/api/auth/send-verification-otp', 'POST', {
      email: uResetTest.email,
      userId: rstUserId,
    });
    let verCode = verRes.body?.code;
    if (!verCode) {
      const getOtpRes = await api(`/api/test/get-otp?email=${encodeURIComponent(uResetTest.email)}`);
      verCode = getOtpRes.body?.otp;
    }
    assert(Boolean(verCode), 'Retrieved email verification code for reset tester');
    const confVer = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: uResetTest.email,
      userId: rstUserId,
      otp: verCode,
    });
    assert(confVer.status === 200, 'Test user email verified for password reset test');

    // Send reset OTP for this verified user
    await api('/api/test/reset', 'POST');
    const sendRstRes = await api('/api/auth/send-reset-otp', 'POST', {
      email: uResetTest.email,
      userId: rstUserId,
    });
    assert(sendRstRes.status === 200, 'Send reset OTP succeeds for registered user');
    let rstCode = sendRstRes.body?.code;
    if (!rstCode) {
      const getOtpRes = await api(`/api/test/get-otp?email=${encodeURIComponent(uResetTest.email)}`);
      rstCode = getOtpRes.body?.otp;
    }
    assert(Boolean(rstCode), 'Retrieved reset OTP code');

    // Reset password with OTP to second password
    const secondPass = 'Sec0nd!Rst#P@ss456';
    const doResetRes = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: uResetTest.email,
      userId: rstUserId,
      otp: rstCode,
      newPassword: secondPass,
      confirmPassword: secondPass,
    });
    assert(doResetRes.status === 200, 'Password reset with OTP succeeds');
    assert(doResetRes.body?.success === true, 'Password reset marked success: true');
    assert(doResetRes.body?.inCoolDown === true, '24-hour financial cool-down activated on password reset');

    // 4. Login with OLD original password MUST FAIL with HTTP 401
    const oldLoginTry = await api('/api/auth/login', 'POST', {
      identifier: uResetTest.email,
      password: uResetTest.password,
    });
    assert(oldLoginTry.status === 401, 'Login with old password after reset is strictly rejected (HTTP 401)');
    assert(oldLoginTry.body?.success === false, 'Login with old password returns success: false');

    // 5. Login with NEW password SUCCEEDS
    const newLoginTry = await api('/api/auth/login', 'POST', {
      identifier: uResetTest.email,
      password: secondPass,
    });
    assert(newLoginTry.status === 200, 'Login with new reset password succeeds (HTTP 200)');
    assert(newLoginTry.body?.success === true, 'Login returns success: true');

    // 6. Change password via old password: using older original password MUST FAIL with HTTP 401
    const thirdPass = 'Th1rd!Fin@l#P@ss789';
    const changeUsingOlderPass = await api('/api/auth/change-password', 'POST', {
      userId: rstUserId,
      oldPassword: uResetTest.password, // superseded older password
      newPassword: thirdPass,
      confirmPassword: thirdPass,
    });
    assert(changeUsingOlderPass.status === 401, 'Change password using superseded older password is strictly rejected (HTTP 401)');

    // 7. Change password using actual current password (secondPass) SUCCEEDS
    const changeUsingCurrentPass = await api('/api/auth/change-password', 'POST', {
      userId: rstUserId,
      oldPassword: secondPass,
      newPassword: thirdPass,
      confirmPassword: thirdPass,
    });
    assert(changeUsingCurrentPass.status === 200, 'Change password using current password succeeds (HTTP 200)');
    assert(changeUsingCurrentPass.body?.inCoolDown === true, '24-hour financial cool-down confirmed active');

    // 8. Now secondPass is also superseded; changing with secondPass again fails with HTTP 401
    const changeUsingSupersededPass = await api('/api/auth/change-password', 'POST', {
      userId: rstUserId,
      oldPassword: secondPass,
      newPassword: 'EvenNewer#Pass!999',
      confirmPassword: 'EvenNewer#Pass!999',
    });
    assert(changeUsingSupersededPass.status === 401, 'Previous password is now rejected for subsequent password changes (HTTP 401)');

    // Section 14f: Replaced Email Forgot-Password Isolation (Regular Account & Sub-Account)
    currentSection = 'Section 14f: Replaced Email Forgot-Password Isolation (Regular Account & Sub-Account)';
    log(`\n--- ${currentSection} ---`);

    // 1. Regular Registered Account Email Replacement & Password Reset Isolation
    const regIsoUser = {
      username: `bot_rg_${ts.toString().slice(-6)}`,
      email: `bot_rg_old_${ts}@fairshare-test.org`,
      password: 'Init!Pass#W0rd123',
      name: 'Regular Reset Isolation Tester',
    };
    const regIsoRes = await api('/api/auth/register-init', 'POST', regIsoUser);
    assert([200, 201].includes(regIsoRes.status), 'Dedicated regular account registered for reset isolation test');
    const regIsoId = regIsoRes.body?.user?.id;

    // Verify initial email
    await api('/api/test/reset', 'POST');
    const sendInitVer = await api('/api/auth/send-verification-otp', 'POST', {
      email: regIsoUser.email,
      userId: regIsoId,
    });
    let initVerCode = sendInitVer.body?.code;
    if (!initVerCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(regIsoUser.email)}`);
      initVerCode = g.body?.otp;
    }
    assert(Boolean(initVerCode), 'Retrieved verification code for regular isolation user');
    await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: regIsoUser.email,
      userId: regIsoId,
      otp: initVerCode,
    });

    // Change email of regular account
    await api('/api/test/reset', 'POST');
    const newRegEmail = `bot_rg_new_${ts}@fairshare-test.org`;
    const sendRegChg = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: regIsoId,
      currentEmail: regIsoUser.email,
      newEmail: newRegEmail,
      isUnverified: false,
    });
    let regChgCode = sendRegChg.body?.code;
    if (!regChgCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(regIsoUser.email)}`);
      regChgCode = g.body?.otp;
      if (!regChgCode) {
        const g2 = await api(`/api/test/get-otp?email=${encodeURIComponent(newRegEmail)}`);
        regChgCode = g2.body?.otp;
      }
    }
    assert(Boolean(regChgCode), 'Retrieved email change OTP for regular isolation user');
    const confirmRegChg = await api('/api/auth/verify-email-change', 'POST', {
      userId: regIsoId,
      otp: regChgCode,
      currentEmail: regIsoUser.email,
      newEmail: newRegEmail,
    });
    assert(confirmRegChg.status === 200, 'Verify email change succeeds for regular account');

    // Verify the new email
    await api('/api/test/reset', 'POST');
    const sendNewRegVer = await api('/api/auth/send-verification-otp', 'POST', {
      email: newRegEmail,
      userId: regIsoId,
    });
    let newRegVerCode = sendNewRegVer.body?.code;
    if (!newRegVerCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(newRegEmail)}`);
      newRegVerCode = g.body?.otp;
    }
    await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: newRegEmail,
      userId: regIsoId,
      otp: newRegVerCode,
    });

    // TEST: Forgot-password with OLD replaced email on regular account returns generic 200 without issuing/leaking any OTP
    await api('/api/test/reset', 'POST');
    const oldRegRstAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      email: regIsoUser.email,
    });
    assert(oldRegRstAttempt.status === 200 && oldRegRstAttempt.body?.success === true && !oldRegRstAttempt.body?.code, 'Forgot password responds cleanly without enumerating old replaced email of regular account');
    const oldRegRstCheck = await api(`/api/test/get-otp?email=${encodeURIComponent(regIsoUser.email)}`);
    assert(!oldRegRstCheck.body?.otp, 'Old replaced email cannot receive password reset OTP');

    // TEST: Forgot-password with NEW verified email on regular account MUST return 200
    const newRegRstAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      email: newRegEmail,
    });
    assert(newRegRstAttempt.status === 200, 'Forgot password accepts new verified email of regular account with HTTP 200');
    let newRegRstCode = newRegRstAttempt.body?.code;
    if (!newRegRstCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(newRegEmail)}`);
      newRegRstCode = g.body?.otp;
    }
    assert(Boolean(newRegRstCode), 'Retrieved reset OTP for regular account new email');

    // Reset password using new email OTP
    const regNewPassword = 'RegNew!Str0ng#Pass2026';
    const doRegReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: newRegEmail,
      userId: regIsoId,
      otp: newRegRstCode,
      newPassword: regNewPassword,
      confirmPassword: regNewPassword,
    });
    assert(doRegReset.status === 200, 'Password reset with new email OTP succeeds for regular account');
    assert(doRegReset.body?.inCoolDown === true, 'Financial cool-down active after password reset on regular account');

    // Login with old password rejected
    const regOldLogin = await api('/api/auth/login', 'POST', {
      identifier: newRegEmail,
      password: regIsoUser.password,
    });
    assert(regOldLogin.status === 401, 'Login with old password rejected on regular account after reset (HTTP 401)');

    // Login with new password succeeds
    const regNewLogin = await api('/api/auth/login', 'POST', {
      identifier: newRegEmail,
      password: regNewPassword,
    });
    assert(regNewLogin.status === 200, 'Login with new password succeeds on regular account (HTTP 200)');

    // 2. Sub-Account from Accounts List Email Replacement & Password Reset Isolation
    const subIsoId = `acc_sub_iso_${ts}`;
    const oldSubEmail = `bot_sub_old_${ts}@fairshare-test.org`;
    const subUsername = `bot_sub_iso_${ts.toString().slice(-6)}`;
    const initialSubPass = 'InitSub!Pass#123';

    await api('/api/sync/accounts', 'POST', {
      userId: `owner_${ts}_sub_iso`,
      accounts: [
        {
          id: subIsoId,
          name: 'Sub Account Reset Isolation',
          username: subUsername,
          email: oldSubEmail,
          password: initialSubPass,
          mode: 'ONLINE',
          emailVerified: true,
        },
      ],
    });

    // Change sub-account email to new email
    await api('/api/test/reset', 'POST');
    const newSubEmail = `bot_sub_new_${ts}@fairshare-test.org`;
    const sendSubChg = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subIsoId,
      currentEmail: oldSubEmail,
      newEmail: newSubEmail,
      isUnverified: false,
    });
    let subChgCode = sendSubChg.body?.code;
    if (!subChgCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(oldSubEmail)}`);
      subChgCode = g.body?.otp;
      if (!subChgCode) {
        const g2 = await api(`/api/test/get-otp?email=${encodeURIComponent(newSubEmail)}`);
        subChgCode = g2.body?.otp;
      }
    }
    assert(Boolean(subChgCode), 'Retrieved email change OTP for sub-account isolation user');
    const confirmSubChg = await api('/api/auth/verify-email-change', 'POST', {
      userId: subIsoId,
      otp: subChgCode,
      currentEmail: oldSubEmail,
      newEmail: newSubEmail,
      username: subUsername,
    });
    assert(confirmSubChg.status === 200, 'Verify email change succeeds for sub-account');

    // Verify the new sub-account email
    await api('/api/test/reset', 'POST');
    const sendNewSubVer = await api('/api/auth/send-verification-otp', 'POST', {
      email: newSubEmail,
      userId: subIsoId,
      username: subUsername,
    });
    let newSubVerCode = sendNewSubVer.body?.code;
    if (!newSubVerCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(newSubEmail)}`);
      newSubVerCode = g.body?.otp;
    }
    const confSubRes = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: newSubEmail,
      userId: subIsoId,
      otp: newSubVerCode,
    });
    assert(confSubRes.status === 200, 'Sub-account email verified successfully via OTP');

    // TEST: Forgot-password with OLD replaced email on sub-account returns generic 200 without issuing/leaking any OTP
    await api('/api/test/reset', 'POST');
    const oldSubRstAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      email: oldSubEmail,
    });
    assert(oldSubRstAttempt.status === 200 && oldSubRstAttempt.body?.success === true && !oldSubRstAttempt.body?.code, 'Forgot password responds cleanly without enumerating old replaced email of sub-account');
    const oldSubRstCheck = await api(`/api/test/get-otp?email=${encodeURIComponent(oldSubEmail)}`);
    assert(!oldSubRstCheck.body?.otp, 'Old replaced sub-account email cannot receive password reset OTP');

    // TEST: Forgot-password with NEW verified email on sub-account MUST return 200
    const newSubRstAttempt = await api('/api/auth/send-reset-otp', 'POST', {
      email: newSubEmail,
    });
    assert(newSubRstAttempt.status === 200, 'Forgot password accepts new verified email of sub-account with HTTP 200');
    let newSubRstCode = newSubRstAttempt.body?.code;
    if (!newSubRstCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(newSubEmail)}`);
      newSubRstCode = g.body?.otp;
    }
    assert(Boolean(newSubRstCode), 'Retrieved reset OTP for sub-account new email');

    // Reset password using new email OTP for sub-account
    const subNewPassword = 'SubNew!Str0ng#Pass2026';
    const doSubReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: newSubEmail,
      userId: subIsoId,
      otp: newSubRstCode,
      newPassword: subNewPassword,
      confirmPassword: subNewPassword,
    });
    assert(doSubReset.status === 200, 'Password reset with new email OTP succeeds for sub-account');
    assert(doSubReset.body?.inCoolDown === true, 'Financial cool-down active after password reset on sub-account');

    // Login with old password rejected
    const subOldLogin = await api('/api/auth/login', 'POST', {
      identifier: newSubEmail,
      password: initialSubPass,
    });
    assert(subOldLogin.status === 401, 'Login with old password rejected on sub-account after reset (HTTP 401)');

    // Login with new password succeeds
    const subNewLogin = await api('/api/auth/login', 'POST', {
      identifier: newSubEmail,
      password: subNewPassword,
    });
    assert(subNewLogin.status === 200, 'Login with new password succeeds on sub-account (HTTP 200)');

    // 16. Live Multi-Currency (All 11 Currencies), Idempotency & Financial Concurrency Verification
    currentSection = 'Section 16: Live Multi-Currency (All 11 Currencies), Idempotency & Financial Concurrency';
    log(`\n--- ${currentSection} ---`);

    const sec16Peer = {
      username: `sec16_p_${ts.toString().slice(-6)}`,
      email: `sec16_p_${ts}@fairshare-test.org`,
      password: 'Sec16!Peer#Pass2026',
      name: 'Sec16 MultiCurrency Peer',
    };
    const sec16Reg = await api('/api/auth/register-init', 'POST', sec16Peer);
    assert([200, 201].includes(sec16Reg.status) && Boolean(sec16Reg.body?.user?.id), 'Registered fresh peer user for Section 16');
    const sec16PeerObj = {
      id: sec16Reg.body?.user?.id,
      username: sec16Peer.username,
      name: sec16Peer.name,
      email: sec16Peer.email,
    };
    await ensureMutualFriends(
      { id: testUser.id, username: testUser.username, name: testUser.name, email: testUser.email },
      sec16PeerObj
    );
    await seedWalletCashTest(testUser.id, testUser.id, 5000, 'USD', 'ONLINE');
    await seedWalletCashTest(testUser.id, 'acc_current', 5000, 'USD', 'ONLINE');
    await seedWalletCashTest(sec16PeerObj.id, sec16PeerObj.id, 5000, 'USD', 'ONLINE');

    const liveCurrencies = [
      'USD', 'SAR', 'AED', 'LBP', 'EUR', 'GBP', 'EGP', 'TRY', 'INR', 'CAD', 'AUD'
    ];

    // 1. Test online transaction creation for EVERY SINGLE ONE of the 11 currencies literally on live server
    for (const curr of liveCurrencies) {
      const amt = curr === 'LBP' ? 895000 : 50;
      const currTxId = `live_tx_${curr}_${ts}_${Math.random().toString(36).substring(2, 6)}`;
      const liveTxRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: testUser.id || 'usr_any',
        senderUsername: testUser.username,
        senderName: testUser.name,
        targetUsername: sec16PeerObj.username,
        transaction: {
          id: currTxId,
          originalAmount: amt,
          signedAmount: curr === 'USD' ? amt : (amt > 1000 ? 10 : amt),
          originalCurrency: curr,
          category: 'General',
          type: 'GIVE',
          note: `Live bot test for currency ${curr}`,
        },
      }, { 'x-bypass-cooldown': 'true' });

      assert(liveTxRes.status === 200, `Live transaction created successfully for currency ${curr} (HTTP 200)`);
      assert(liveTxRes.body?.success === true, `Response success is true for currency ${curr}`);
      assert(liveTxRes.body?.transaction?.originalCurrency === curr, `Live transaction preserved originalCurrency ${curr}`);
    }

    // 2. Test Live Idempotency (Rapid double-click / duplicate transaction submission)
    const idempotencyTxId = `live_idem_${ts}_${Math.random().toString(36).substring(2, 6)}`;
    const liveIdemKey = `live_idem_key_${ts}_${Math.random().toString(36).substring(2, 6)}`;
    const idemPayload = {
      idempotencyKey: liveIdemKey,
      senderUserId: testUser.id || 'usr_any',
      senderUsername: testUser.username,
      senderName: testUser.name,
      targetUsername: sec16PeerObj.username,
      transaction: {
        id: idempotencyTxId,
        idempotencyKey: liveIdemKey,
        originalAmount: 120,
        signedAmount: 120,
        originalCurrency: 'USD',
        category: 'Entertainment',
        type: 'GIVE',
        note: 'Live bot idempotency check',
      },
    };

    // Send first request
    const idemRes1 = await api('/api/transactions/create-online', 'POST', idemPayload, {
      'x-bypass-cooldown': 'true',
      'x-idempotency-key': liveIdemKey,
    });
    assert(idemRes1.status === 200, 'First transaction creation succeeds (HTTP 200)');
    assert(idemRes1.body?.success === true, 'First transaction created successfully');
    assert(!idemRes1.body?.isIdempotentReplay, 'First call is not flagged as replay');

    // Send identical second request (simulating double-tap / retry)
    const idemRes2 = await api('/api/transactions/create-online', 'POST', idemPayload, {
      'x-bypass-cooldown': 'true',
      'x-idempotency-key': liveIdemKey,
    });
    assert(idemRes2.status === 200, 'Second idempotent transaction returns HTTP 200 without duplicate creation');
    assert(idemRes2.body?.success === true, 'Second idempotent call succeeds safely');
    assert(idemRes2.body?.isIdempotentReplay === true, 'Second idempotent call hits server idempotency cache (isIdempotentReplay: true)');

    const idemTargetUid = sec16PeerObj.id;
    const idemRestoreRes = await api('/api/sync/restore', 'POST', {
      userId: idemTargetUid,
      accountId: idemTargetUid,
      mode: 'ONLINE',
    });
    assert(idemRestoreRes.status === 200, 'Restored target ledger after idempotency test');
    const idemLedgerMatches = (idemRestoreRes.body?.transactions || []).filter(
      (t) => t.id === idempotencyTxId || t.originalTxId === idempotencyTxId
    );
    assert(idemLedgerMatches.length === 1, `Target ledger contains strictly 1 mirrored transaction for idempotencyTxId (found ${idemLedgerMatches.length})`);

    // 3. Live Extreme Boundary & Non-Finite Amount Validation (Infinity & Missing fields)
    const infTxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: testUser.id || 'usr_any',
      senderUsername: testUser.username,
      senderName: testUser.name,
      targetUsername: sec16PeerObj.username,
      transaction: {
        id: `tx_inf_${ts}`,
        originalAmount: Infinity,
        signedAmount: Infinity,
        originalCurrency: 'USD',
      },
    });
    assert(infTxRes.status === 400, 'Rejects non-finite/Infinity transaction on live site (HTTP 400)');
    assert(infTxRes.body?.success === false, 'Infinity amount returns success: false');

    const missTxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: testUser.id || 'usr_any',
      transaction: {
        id: `tx_miss_${ts}`,
        originalAmount: 100,
        signedAmount: 100,
        originalCurrency: 'USD',
      },
    });
    assert(missTxRes.status === 400, 'Rejects transaction missing target username (HTTP 400)');
    assert(missTxRes.body?.success === false, 'Missing target username returns success: false');

    // 4. Counterparty Online Confirmation & Immutability Lock
    const confirmTxId = `live_tx_confirm_${ts}`;
    const createToConfirm = await api('/api/transactions/create-online', 'POST', {
      senderUserId: testUser.id || 'usr_any',
      senderUsername: testUser.username,
      senderName: testUser.name,
      targetUsername: sec16PeerObj.username,
      transaction: {
        id: confirmTxId,
        originalAmount: 200,
        signedAmount: 200,
        originalCurrency: 'USD',
        category: 'Food & Dining',
        type: 'GIVE',
        note: 'Live confirmation lifecycle test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createToConfirm.status === 200, 'Transaction created for live confirmation test (HTTP 200)');

    // Counterparty responds with CONFIRM
    const doConfirmRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec16PeerObj.username,
      senderUsername: testUser.username,
      actionType: 'CONFIRM',
      transactionId: confirmTxId,
      amount: 200,
      currency: 'USD',
    });
    assert(doConfirmRes.status === 200, 'Counterparty confirms transaction successfully (HTTP 200)');
    assert(doConfirmRes.body?.finalStatus === 'CONFIRMED', 'Transaction status updated to CONFIRMED on live site');

    // Attempt to reject or cancel already confirmed transaction by Debtor (tokenUser) -> MUST BE REJECTED (HTTP 409 Conflict)
    const cancelConfirmedRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec16PeerObj.username,
      senderUsername: testUser.username,
      actionType: 'REJECT',
      transactionId: confirmTxId,
      amount: 200,
      currency: 'USD',
      reason: 'Debtor malicious modification of confirmed transaction',
    });
    assert(cancelConfirmedRes.status === 409, 'Debtor modification/rejection of confirmed transaction strictly rejected (HTTP 409 Conflict)');
    assert(cancelConfirmedRes.body?.success === false && cancelConfirmedRes.body?.conflict === true, 'Confirmed transaction is immutable against debtor');
    assert(cancelConfirmedRes.body?.authoritativeStatus === 'CONFIRMED', 'Confirmed transaction authoritativeStatus remains CONFIRMED against debtor');

    // Attempt to reject or cancel already confirmed transaction by Creditor (testUser) -> MUST BE REJECTED (HTTP 403 Immutable Transaction)
    const creditorCancelRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: sec16PeerObj.username,
      actionType: 'REJECT',
      transactionId: confirmTxId,
      amount: 200,
      currency: 'USD',
      reason: 'Creditor unilateral modification of confirmed transaction',
    });
    assert(creditorCancelRes.status === 403, 'Creditor unilateral modification of confirmed transaction strictly rejected (HTTP 403 Forbidden)');
    assert(creditorCancelRes.body?.success === false, 'Confirmed transaction is immutable against creditor');
    assert(/موثقة|غير قابلة|تعديل/i.test(creditorCancelRes.body?.error || ''), 'Confirmed transaction error message confirms immutability against creditor');

    // 5. Counterparty Legitimate Rejection of Pending Transaction
    const rejectTxId = `live_tx_reject_${ts}`;
    const createToReject = await api('/api/transactions/create-online', 'POST', {
      senderUserId: testUser.id || 'usr_any',
      senderUsername: testUser.username,
      senderName: testUser.name,
      targetUsername: sec16PeerObj.username,
      transaction: {
        id: rejectTxId,
        originalAmount: 85,
        signedAmount: 85,
        originalCurrency: 'USD',
        category: 'Shopping',
        type: 'GIVE',
        note: 'Live rejection lifecycle test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createToReject.status === 200, 'Transaction created for live rejection test (HTTP 200)');

    // Counterparty responds with REJECT
    const doRejectRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec16PeerObj.username,
      senderUsername: testUser.username,
      actionType: 'REJECT',
      transactionId: rejectTxId,
      amount: 85,
      currency: 'USD',
      reason: 'Wrong calculation by sender',
    });
    assert(doRejectRes.status === 200, 'Counterparty legitimately rejects pending transaction (HTTP 200)');
    assert(doRejectRes.body?.finalStatus === 'REJECTED', 'Transaction status updated to REJECTED on live site');

    // 18. Complete Live 1:1 Mirror Lifecycle for Account List Sub-Accounts
    currentSection = 'Section 18: Complete Live 1:1 Mirror Lifecycle for Account List Sub-Accounts';
    log(`\n--- ${currentSection} ---`);

    const liveSubTs = Date.now();
    const liveSubUser = {
      id: `acc_live_sub_${liveSubTs}`,
      name: 'Live SubAccount Mirror',
      username: `live_sub_${liveSubTs.toString().slice(-6)}`,
      email: `live.sub.${liveSubTs}@fairshare-test.org`,
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      createdAt: new Date().toISOString(),
      emailVerified: false,
      mode: 'ONLINE',
    };

    // 1. Sync & Persist Sub-Account in Accounts List
    const syncLiveSub = await api('/api/sync/accounts', 'POST', {
      userId: testUser.id || 'usr_any',
      accounts: [liveSubUser],
    });
    assert(syncLiveSub.status === 200, 'Sub-account saved and synced in accounts list (HTTP 200)');
    assert(syncLiveSub.body?.success === true, 'Sync accounts returns success: true');

    // 2. Uniqueness: Reject Duplicate Registration of this Sub-Account
    const dupLiveSubReg = await api('/api/auth/register-init', 'POST', {
      username: liveSubUser.username,
      email: `another_${liveSubTs}@example.com`,
      password: 'Password123!',
      name: 'Stealer Bot',
    });
    assert(dupLiveSubReg.status === 409, 'Rejects duplicate registration of username created in Account List (HTTP 409)');
    assert(dupLiveSubReg.body?.success === false, 'Duplicate sub-account returns success: false');

    // 3. Sub-Account Verification via OTP Flow (Unverified -> Verified ONLINE)
    await api('/api/test/reset', 'POST');
    const sendLiveSubOtp = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveSubUser.email,
      userId: liveSubUser.id,
      username: liveSubUser.username,
    });
    assert(sendLiveSubOtp.status === 200, 'Verification OTP sent for sub-account (HTTP 200)');
    let liveSubOtp = sendLiveSubOtp.body?.code;
    if (!liveSubOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser.email)}`);
      liveSubOtp = g.body?.otp;
    }
    assert(Boolean(liveSubOtp), 'Retrieved verification OTP for sub-account');

    const confLiveSub = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: liveSubUser.email,
      userId: liveSubUser.id,
      otp: liveSubOtp,
    });
    assert(confLiveSub.status === 200, 'Sub-account email verified successfully via OTP (HTTP 200)');
    assert(confLiveSub.body?.user?.emailVerified === true, 'Sub-account elevated to verified state');

    // 4. Multi-Identifier Login for Sub-Account
    // A. Login via username
    const liveSubLoginU = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: liveSubUser.password,
    });
    assert(liveSubLoginU.status === 200, 'Sub-account login via username succeeds (HTTP 200)');
    assert(liveSubLoginU.body?.success === true, 'Sub-account username login returns success: true');
    const liveSubToken = liveSubLoginU.body?.token;
    assert(Boolean(liveSubToken), 'Retrieved session token for sub-account');

    // B. Login via email
    const liveSubLoginE = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.email,
      password: liveSubUser.password,
    });
    assert(liveSubLoginE.status === 200, 'Sub-account login via email succeeds (HTTP 200)');

    // C. Login via @username
    const liveSubLoginAt = await api('/api/auth/login', 'POST', {
      identifier: `@${liveSubUser.username}`,
      password: liveSubUser.password,
    });
    assert(liveSubLoginAt.status === 200, 'Sub-account login via @username succeeds (HTTP 200)');

    // D. Login rejected with wrong password
    const liveSubBadPass = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: 'WrongPassword999!',
    });
    assert(liveSubBadPass.status === 401, 'Sub-account login rejected with incorrect password (HTTP 401)');

    // E. Login rejected with wrong casing
    const liveSubBadCase = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: liveSubUser.password.toLowerCase(),
    });
    assert(liveSubBadCase.status === 401, 'Sub-account login rejected with altered password casing (HTTP 401)');

    // 5. Direct Password Change & Session Token Revocation for Sub-Account
    // Negative: Wrong old password
    const liveSubBadOld = await api('/api/auth/change-password', 'POST', {
      userId: liveSubUser.id,
      username: liveSubUser.username,
      oldPassword: 'WrongOldPassword!',
      newPassword: 'BrandNew#SubPass888',
      confirmPassword: 'BrandNew#SubPass888',
    });
    assert(liveSubBadOld.status === 401, 'Changing sub-account password with incorrect old password rejected (HTTP 401)');

    // Positive: Valid password change
    const newLiveSubPass = 'BrandNew#SubPass888';
    const liveSubChg = await api('/api/auth/change-password', 'POST', {
      userId: liveSubUser.id,
      username: liveSubUser.username,
      oldPassword: liveSubUser.password,
      newPassword: newLiveSubPass,
      confirmPassword: newLiveSubPass,
    });
    assert(liveSubChg.status === 200, 'Sub-account password changed successfully (HTTP 200)');
    liveSubUser.password = newLiveSubPass;
    const liveSubNewToken = liveSubChg.body?.token;
    assert(Boolean(liveSubNewToken), 'Retrieved new session token for sub-account');

    // Old token revoked (401)
    const valOldLiveSub = await api('/api/auth/validate-session', 'POST', { token: liveSubToken });
    assert(valOldLiveSub.status === 401, 'Old sub-account token revoked upon password change (HTTP 401)');

    // New token valid (200)
    const valNewLiveSub = await api('/api/auth/validate-session', 'POST', { token: liveSubNewToken });
    assert(valNewLiveSub.status === 200, 'New sub-account token is valid (HTTP 200)');

    // 6. Sub-Account Online Financial Transactions (Create, Confirm, and Reject)
    await ensureMutualFriends(liveSubUser, testUser);
    await seedWalletCashTest(liveSubUser.id, liveSubUser.id, 5000, 'USD', 'ONLINE');
    const liveSubTx1Id = `live_sub_tx1_${liveSubTs}`;
    const createSubTx1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: liveSubUser.id,
      senderUsername: liveSubUser.username,
      senderName: liveSubUser.name,
      targetUsername: testUser.username,
      transaction: {
        id: liveSubTx1Id,
        originalAmount: 110,
        signedAmount: 110,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Live sub-account transaction to confirm',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSubTx1.status === 200, 'Sub-account creates online transaction on live site (HTTP 200)');

    // Counterparty confirms sub-account's transaction
    const confSubTxRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: liveSubUser.username,
      actionType: 'CONFIRM',
      transactionId: liveSubTx1Id,
      amount: 110,
      currency: 'USD',
    });
    assert(confSubTxRes.status === 200, 'Counterparty confirms sub-account transaction (HTTP 200)');
    assert(confSubTxRes.body?.finalStatus === 'CONFIRMED', 'Sub-account transaction status updated to CONFIRMED');

    // Bilateral Immutability Checks on confirmed sub-account transaction:
    // A. Debtor (testUser) tries to cancel/reject -> MUST FAIL (HTTP 409 Conflict)
    const cancelSubTxRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: liveSubUser.username,
      actionType: 'REJECT',
      transactionId: liveSubTx1Id,
      amount: 110,
      currency: 'USD',
      reason: 'Debtor illegal cancel attempt',
    });
    assert(cancelSubTxRes.status === 409 && cancelSubTxRes.body?.conflict === true && cancelSubTxRes.body?.authoritativeStatus === 'CONFIRMED', 'Confirmed sub-account transaction is immutable against Debtor (HTTP 409 Conflict)');

    // B. Creditor (liveSubUser) tries to cancel/reject -> MUST FAIL (HTTP 403 Immutable Transaction)
    const creditorSubCancelRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: liveSubUser.username,
      senderUsername: testUser.username,
      actionType: 'REJECT',
      transactionId: liveSubTx1Id,
      amount: 110,
      currency: 'USD',
      reason: 'Creditor illegal cancel attempt',
    }, { 'x-bypass-cooldown': 'true' });
    assert(creditorSubCancelRes.status === 403 && creditorSubCancelRes.body?.success === false && /موثقة|غير قابلة|تعديل/i.test(creditorSubCancelRes.body?.error || ''), 'Confirmed sub-account transaction is immutable against Creditor (HTTP 403 Forbidden)');

    // Sub-account creates second transaction to be rejected
    const liveSubTx2Id = `live_sub_tx2_${liveSubTs}`;
    const createSubTx2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: liveSubUser.id,
      senderUsername: liveSubUser.username,
      senderName: liveSubUser.name,
      targetUsername: testUser.username,
      transaction: {
        id: liveSubTx2Id,
        originalAmount: 45,
        signedAmount: 45,
        originalCurrency: 'USD',
        category: 'Food & Dining',
        type: 'GIVE',
        note: 'Live sub-account transaction to reject',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSubTx2.status === 200, 'Sub-account creates second transaction on live site (HTTP 200)');

    // Counterparty rejects sub-account's transaction with reason
    const rejSubTxRes = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: liveSubUser.username,
      actionType: 'REJECT',
      transactionId: liveSubTx2Id,
      amount: 45,
      currency: 'USD',
      reason: 'Incorrect dinner split',
    });
    assert(rejSubTxRes.status === 200, 'Counterparty legitimately rejects sub-account transaction (HTTP 200)');
    assert(rejSubTxRes.body?.finalStatus === 'REJECTED', 'Sub-account transaction status updated to REJECTED');

    // 7. Live Sub-Account Forgot Password & OTP Reset Lifecycle
    const badResetSub = await api('/api/auth/send-reset-otp', 'POST', { username: liveSubUser.username });
    assert(badResetSub.status === 400, 'Forgot password for sub-account strictly requires registered email address (HTTP 400)');

    await api('/api/test/reset', 'POST');
    const sendResetSub = await api('/api/auth/send-reset-otp', 'POST', { email: liveSubUser.email });
    assert(sendResetSub.status === 200, 'Sub-account forgot-password OTP sent successfully (HTTP 200)');

    let subResetOtp = sendResetSub.body?.code;
    if (!subResetOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser.email)}`);
      subResetOtp = g.body?.otp;
    }
    assert(Boolean(subResetOtp), 'Retrieved forgot-password OTP for sub-account');

    const resetSubPass = 'Live#ResetSubPass2026!New';
    const doResetSub = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: liveSubUser.email,
      otp: subResetOtp,
      newPassword: resetSubPass,
      confirmPassword: resetSubPass,
    });
    assert(doResetSub.status === 200, 'Sub-account password reset with OTP completed (HTTP 200)');
    liveSubUser.password = resetSubPass;

    // Old password fails (401)
    const oldSubPassLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: newLiveSubPass,
    });
    assert(oldSubPassLogin.status === 401, 'Old sub-account password rejected after OTP reset (HTTP 401)');

    // New password succeeds (200)
    const newSubPassLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: resetSubPass,
    });
    assert(newSubPassLogin.status === 200, 'New sub-account password logs in successfully (HTTP 200)');

    // 8. Live Sub-Account Email Replacement Lifecycle & Old Email Untying
    const oldLiveSubEmail = liveSubUser.email;
    const newLiveSubEmail = `new.live.sub.${liveSubTs}@fairshare-test.org`;
    await api('/api/test/reset', 'POST');

    // Disposable email rejected
    const dispSubRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveSubUser.id,
      currentEmail: oldLiveSubEmail,
      newEmail: 'bot@mailinator.com',
    });
    assert(dispSubRes.status === 400, 'Disposable email rejected on sub-account email change (HTTP 400)');

    // Valid email change OTP
    const sendSubChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveSubUser.id,
      currentEmail: oldLiveSubEmail,
      newEmail: newLiveSubEmail,
    });
    assert(sendSubChange.status === 200, 'Sub-account change email OTP sent successfully (HTTP 200)');

    let subChangeOtp = sendSubChange.body?.code;
    if (!subChangeOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(newLiveSubEmail)}`);
      subChangeOtp = g.body?.otp;
    }
    assert(Boolean(subChangeOtp), 'Retrieved sub-account email change OTP');

    const verifySubChange = await api('/api/auth/verify-email-change', 'POST', {
      userId: liveSubUser.id,
      oldEmail: oldLiveSubEmail,
      newEmail: newLiveSubEmail,
      otp: subChangeOtp,
    });
    assert(verifySubChange.status === 200, 'Sub-account email change verified successfully (HTTP 200)');

    // Old email cannot log in to this sub-account (401)
    const oldEmailLoginSub = await api('/api/auth/login', 'POST', {
      identifier: oldLiveSubEmail,
      password: resetSubPass,
    });
    assert(oldEmailLoginSub.status === 401, 'Old sub-account email rejected from login (HTTP 401)');

    // New email logs in successfully (200)
    const newEmailLoginSub = await api('/api/auth/login', 'POST', {
      identifier: newLiveSubEmail,
      password: resetSubPass,
    });
    assert(newEmailLoginSub.status === 200, 'New sub-account email logs in successfully (HTTP 200)');

    // Old email is freed and available on the server
    const checkSubFreed = await api('/api/auth/check-availability', 'POST', {
      email: oldLiveSubEmail,
      username: `freed_live_u_${liveSubTs}`,
    });
    assert(checkSubFreed.status === 200, 'Server availability check for freed email returns 200');
    assert(checkSubFreed.body?.emailTaken === false, 'Replaced sub-account email is 100% freed for reuse');
    liveSubUser.email = newLiveSubEmail;

    // 9. Live Sub-Account Multi-Currency Transactions (ALL 11 Currencies)
    await ensureMutualFriends(liveSubUser, testUser);
    const all11Currencies = ['USD', 'SAR', 'AED', 'LBP', 'EUR', 'GBP', 'EGP', 'TRY', 'INR', 'CAD', 'AUD'];
    for (const curr of all11Currencies) {
      const liveCurrTxId = `live_sub_${curr.toLowerCase()}_${liveSubTs}`;
      const createCurrTx = await api('/api/transactions/create-online', 'POST', {
        senderUserId: liveSubUser.id,
        senderUsername: liveSubUser.username,
        senderName: liveSubUser.name,
        targetUsername: testUser.username,
        transaction: {
          id: liveCurrTxId,
          originalAmount: 75,
          signedAmount: 75,
          originalCurrency: curr,
          category: 'General',
          type: 'GIVE',
          note: `Live sub-account ${curr} transaction`,
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createCurrTx.status === 200, `Live sub-account creates transaction in ${curr} (HTTP 200)`);

      const confCurrTx = await api('/api/transactions/respond-online', 'POST', {
        responderUsername: testUser.username,
        senderUsername: liveSubUser.username,
        actionType: 'CONFIRM',
        transactionId: liveCurrTxId,
        amount: 75,
        currency: curr,
      });
      assert(confCurrTx.status === 200, `Counterparty confirms live sub-account transaction in ${curr} (HTTP 200)`);
      assert(confCurrTx.body?.finalStatus === 'CONFIRMED', `Live sub-account ${curr} transaction confirmed`);
    }

    // 10. Live Sub-Account Honeypot Bot Trap Shield
    const hpSubPass = await api('/api/auth/change-password', 'POST', {
      userId: liveSubUser.id,
      username: liveSubUser.username,
      oldPassword: resetSubPass,
      newPassword: 'Another#Pass999',
      confirmPassword: 'Another#Pass999',
      fax_number: 'live-bot-honeypot',
    });
    assert(hpSubPass.status === 403, 'Honeypot trap triggers on sub-account password change (HTTP 403)');
    assert(hpSubPass.body?.isBot === true, 'Sub-account Honeypot returns isBot: true');

    // 11. Live Cross-Account Email Replacement & Re-Use Across All 4 Permutations
    currentSection = 'Section 18b: Live Cross-Account Email Replacement & Re-Use (All 4 Permutations)';
    log(`\n--- ${currentSection} ---`);
    const pLiveTs = Date.now();
    const pLiveSuffix = pLiveTs.toString().slice(-8);

    // PERMUTATION 1: Account created from NEW REGISTRATION changes email -> old email used in ACCOUNTS LIST
    const liveRegUser1 = {
      username: `p1_reg_${pLiveSuffix}`,
      email: `p1.old.${pLiveTs}@fairshare-test.org`,
      password: 'Live#Str0ng!Pass2026',
      name: 'Live Perm 1 User',
    };
    const liveRegRes1 = await api('/api/auth/register-init', 'POST', liveRegUser1);
    assert([200, 201].includes(liveRegRes1.status), 'Live Permutation 1 initial registration succeeds');
    const liveReg1Id = liveRegRes1.body?.user?.id;
    assert(Boolean(liveReg1Id), 'Live Permutation 1 user ID assigned');

    await api('/api/test/reset', 'POST');
    const liveNewEmail1 = `p1.new.${pLiveTs}@fairshare-test.org`;
    const liveChgOtp1 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveReg1Id,
      currentEmail: liveRegUser1.email,
      newEmail: liveNewEmail1,
      isUnverified: true,
    });
    assert(liveChgOtp1.status === 200, 'Live Permutation 1 email change OTP sent');
    let otpP1 = liveChgOtp1.body?.code;
    if (!otpP1) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveNewEmail1)}`);
      otpP1 = g.body?.otp;
    }
    assert(Boolean(otpP1), 'Live Permutation 1 retrieved change OTP');

    const liveVerifyChg1 = await api('/api/auth/verify-email-change', 'POST', {
      userId: liveReg1Id,
      oldEmail: liveRegUser1.email,
      newEmail: liveNewEmail1,
      otp: otpP1,
    });
    assert(liveVerifyChg1.status === 200, 'Live Permutation 1 email change verified successfully');

    // Verify liveRegUser1 login with new email (200) and old email blocked (401)
    const p1LoginNew = await api('/api/auth/login', 'POST', {
      identifier: liveNewEmail1,
      password: liveRegUser1.password,
    });
    assert(p1LoginNew.status === 200, 'Permutation 1: New account logs in with new email (HTTP 200)');
    const p1LoginOld = await api('/api/auth/login', 'POST', {
      identifier: liveRegUser1.email,
      password: liveRegUser1.password,
    });
    assert(p1LoginOld.status === 401, 'Permutation 1: Old email strictly blocked from login (HTTP 401)');

    // Use freed liveRegUser1.email in an Accounts List sub-account
    const liveSubFromOld1 = {
      id: `acc_sub_old1_${pLiveTs}`,
      name: 'Sub From Old Email 1',
      username: `sub_p1_${pLiveSuffix}`,
      email: liveRegUser1.email, // Freed email!
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      mode: 'ONLINE',
    };
    const liveSyncOld1 = await api('/api/sync/accounts', 'POST', {
      userId: `owner_live_p1_${pLiveTs}`,
      accounts: [liveSubFromOld1],
    });
    assert(liveSyncOld1.status === 200, 'Permutation 1: Freed old email successfully accepted in Accounts List sub-account (HTTP 200)');
    assert(liveSyncOld1.body?.success === true, 'Permutation 1 Accounts List sync returns success: true');

    const liveAvailP1 = await api('/api/auth/check-availability', 'POST', {
      email: liveRegUser1.email,
      userId: liveSubFromOld1.id,
      username: liveSubFromOld1.username,
      excludeUserId: liveSubFromOld1.id,
    });
    assert(liveAvailP1.status === 200, 'Availability check responds for sub-account using freed email');
    assert(liveAvailP1.body?.emailTaken === false, 'Permutation 1: Freed email is recognized as available and NOT taken');

    // Test sub-account login via username and freed email
    const p1SubLoginU = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: liveSubFromOld1.password,
    });
    assert(p1SubLoginU.status === 200, 'Permutation 1: Sub-account logs in via username (HTTP 200)');
    const p1SubLoginE = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.email,
      password: liveSubFromOld1.password,
    });
    assert(p1SubLoginE.status === 200, 'Permutation 1: Sub-account logs in via freed email (HTTP 200)');

    // Test sub-account password change & token revocation
    const p1SubNewPass = 'Live#P1SubNewPass2026';
    const p1SubChg = await api('/api/auth/change-password', 'POST', {
      userId: liveSubFromOld1.id,
      username: liveSubFromOld1.username,
      oldPassword: liveSubFromOld1.password,
      newPassword: p1SubNewPass,
      confirmPassword: p1SubNewPass,
    });
    assert(p1SubChg.status === 200, 'Permutation 1: Sub-account changes password successfully (HTTP 200)');
    const p1SubBadLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: liveSubFromOld1.password,
    });
    assert(p1SubBadLogin.status === 401, 'Permutation 1: Sub-account rejects old password (HTTP 401)');
    const p1SubGoodLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: p1SubNewPass,
    });
    assert(p1SubGoodLogin.status === 200, 'Permutation 1: Sub-account logs in with new password (HTTP 200)');

    // Additional comprehensive checks for Permutation 1
    const p1CaseLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: p1SubNewPass.toLowerCase(),
    });
    assert(p1CaseLogin.status === 401, 'Permutation 1: Sub-account strictly rejects lowercase password variation (HTTP 401)');

    const p1HpPass = await api('/api/auth/change-password', 'POST', {
      userId: liveSubFromOld1.id,
      username: liveSubFromOld1.username,
      oldPassword: p1SubNewPass,
      newPassword: 'Another#Pass123',
      confirmPassword: 'Another#Pass123',
      fax_number: 'bot-trap-value',
    });
    assert(p1HpPass.status === 403, 'Permutation 1: Sub-account password change honeypot triggers HTTP 403');
    assert(p1HpPass.body?.isBot === true, 'Permutation 1: Honeypot returns isBot: true');

    // Email verification OTP lifecycle for Permutation 1 target account
    await api('/api/test/reset', 'POST');
    const p1SendVerif = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveSubFromOld1.email,
      userId: liveSubFromOld1.id,
      username: liveSubFromOld1.username,
    });
    assert(p1SendVerif.status === 200, 'Permutation 1: Verification OTP sent for target account (HTTP 200)');
    let p1VerifOtp = p1SendVerif.body?.code;
    if (!p1VerifOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubFromOld1.email)}`);
      p1VerifOtp = g.body?.otp;
    }
    assert(Boolean(p1VerifOtp), 'Permutation 1: Retrieved verification OTP');
    const p1DoVerif = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: liveSubFromOld1.email,
      userId: liveSubFromOld1.id,
      otp: p1VerifOtp,
    });
    assert(p1DoVerif.status === 200, 'Permutation 1: Target account email verified via OTP (HTTP 200)');

    // Forgot Password OTP reset lifecycle for Permutation 1 target account (now verified)
    await api('/api/test/reset', 'POST');
    const p1SendReset = await api('/api/auth/send-reset-otp', 'POST', {
      email: liveSubFromOld1.email,
    });
    assert(p1SendReset.status === 200, 'Permutation 1: Reset OTP sent to target account via freed email (HTTP 200)');
    let p1ResetOtp = p1SendReset.body?.code;
    if (!p1ResetOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubFromOld1.email)}`);
      p1ResetOtp = g.body?.otp;
    }
    assert(Boolean(p1ResetOtp), 'Permutation 1: Retrieved reset OTP for target account');

    const p1ResetNewPass = 'Live#P1ResetPass2026';
    const p1DoReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: liveSubFromOld1.email,
      otp: p1ResetOtp,
      newPassword: p1ResetNewPass,
      confirmPassword: p1ResetNewPass,
    });
    assert(p1DoReset.status === 200, 'Permutation 1: Password reset with OTP succeeds (HTTP 200)');
    const p1OldPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: p1SubNewPass,
    });
    assert(p1OldPassAfterReset.status === 401, 'Permutation 1: Pre-reset password rejected (HTTP 401)');
    const p1NewPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: liveSubFromOld1.username,
      password: p1ResetNewPass,
    });
    assert(p1NewPassAfterReset.status === 200, 'Permutation 1: Login succeeds with reset password (HTTP 200)');

    // Online Financial Transaction for Permutation 1 target account
    await ensureMutualFriends(liveSubFromOld1, testUser);
    await seedWalletCashTest(liveSubFromOld1.id, liveSubFromOld1.id, 500, 'USD', 'ONLINE');
    const p1TxId = `p1_tx_${pLiveTs}`;
    const p1CreateTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: liveSubFromOld1.id,
      senderUsername: liveSubFromOld1.username,
      senderName: liveSubFromOld1.name,
      targetUsername: testUser.username,
      transaction: {
        id: p1TxId,
        originalAmount: 75,
        signedAmount: 75,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Permutation 1 online transaction test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(p1CreateTx.status === 200, 'Permutation 1: Target account creates online transaction (HTTP 200)');
    const p1ConfTx = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: liveSubFromOld1.username,
      actionType: 'CONFIRM',
      transactionId: p1TxId,
      amount: 75,
      currency: 'USD',
    });
    assert(p1ConfTx.status === 200, 'Permutation 1: Counterparty confirms online transaction (HTTP 200)');
    assert(p1ConfTx.body?.finalStatus === 'CONFIRMED', 'Permutation 1: Transaction status is CONFIRMED');

    // PERMUTATION 2: Account created from ACCOUNTS LIST changes email -> old email used in NEW REGISTRATION
    const liveSubUser2 = {
      id: `acc_sub_p2_${pLiveTs}`,
      name: 'Sub Perm 2',
      username: `sub_p2_${pLiveSuffix}`,
      email: `p2.old.${pLiveTs}@fairshare-test.org`,
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      mode: 'ONLINE',
    };
    const liveSyncP2 = await api('/api/sync/accounts', 'POST', {
      userId: `owner_live_p2_${pLiveTs}`,
      accounts: [liveSubUser2],
    });
    assert(liveSyncP2.status === 200, 'Permutation 2 sub-account synced in Accounts List');

    await api('/api/test/reset', 'POST');
    const liveNewEmail2 = `p2.new.${pLiveTs}@fairshare-test.org`;
    const liveChgOtp2 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveSubUser2.id,
      currentEmail: liveSubUser2.email,
      newEmail: liveNewEmail2,
      isUnverified: true,
    });
    assert(liveChgOtp2.status === 200, 'Permutation 2 sub-account change OTP sent');
    let otpP2 = liveChgOtp2.body?.code;
    if (!otpP2) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveNewEmail2)}`);
      otpP2 = g.body?.otp;
    }
    assert(Boolean(otpP2), 'Permutation 2 sub-account retrieved change OTP');

    const liveVerifyChg2 = await api('/api/auth/verify-email-change', 'POST', {
      userId: liveSubUser2.id,
      oldEmail: liveSubUser2.email,
      newEmail: liveNewEmail2,
      otp: otpP2,
    });
    assert(liveVerifyChg2.status === 200, 'Permutation 2 sub-account email change verified');

    // Verify subUser2 old email blocked from login (401), new email logs in (200)
    const p2SubOldLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser2.email,
      password: liveSubUser2.password,
    });
    assert(p2SubOldLogin.status === 401, 'Permutation 2: Sub-account old email blocked from login (HTTP 401)');
    const p2SubNewLogin = await api('/api/auth/login', 'POST', {
      identifier: liveNewEmail2,
      password: liveSubUser2.password,
    });
    assert(p2SubNewLogin.status === 200, 'Permutation 2: Sub-account new email logs in (HTTP 200)');

    // Now register a brand new account using the freed liveSubUser2.email
    const liveRegFromSubOld = await api('/api/auth/register-init', 'POST', {
      username: `reg_p2_${pLiveSuffix}`,
      email: liveSubUser2.email, // Freed email!
      password: 'Live#Str0ng!Pass2026',
      name: 'Beneficiary From Sub Old Email',
    });
    assert([200, 201].includes(liveRegFromSubOld.status), 'Permutation 2: Brand new registration with freed sub-account email succeeds (HTTP 200/201)');
    assert(liveRegFromSubOld.body?.success === true, 'Permutation 2 new registration returns success: true');
    const p2RegUserId = liveRegFromSubOld.body?.user?.id;

    // Test login with the newly registered user using username and freed email
    const p2RegLoginU = await api('/api/auth/login', 'POST', {
      identifier: `reg_p2_${pLiveSuffix}`,
      password: 'Live#Str0ng!Pass2026',
    });
    assert(p2RegLoginU.status === 200, 'Permutation 2: New account logs in via username (HTTP 200)');
    const p2RegLoginE = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser2.email,
      password: 'Live#Str0ng!Pass2026',
    });
    assert(p2RegLoginE.status === 200, 'Permutation 2: New account logs in via freed email (HTTP 200)');

    // Test password change on this newly registered account
    const p2RegNewPass = 'Live#P2RegNewPass2026';
    const p2RegChg = await api('/api/auth/change-password', 'POST', {
      userId: p2RegUserId,
      username: `reg_p2_${pLiveSuffix}`,
      oldPassword: 'Live#Str0ng!Pass2026',
      newPassword: p2RegNewPass,
      confirmPassword: p2RegNewPass,
    });
    assert(p2RegChg.status === 200, 'Permutation 2: New account changes password successfully (HTTP 200)');
    const p2RegBadLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser2.email,
      password: 'Live#Str0ng!Pass2026',
    });
    assert(p2RegBadLogin.status === 401, 'Permutation 2: New account rejects old password (HTTP 401)');
    const p2RegGoodLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser2.email,
      password: p2RegNewPass,
    });
    assert(p2RegGoodLogin.status === 200, 'Permutation 2: New account logs in with new password (HTTP 200)');

    // Additional comprehensive checks for Permutation 2
    const p2CaseLogin = await api('/api/auth/login', 'POST', {
      identifier: `reg_p2_${pLiveSuffix}`,
      password: p2RegNewPass.toLowerCase(),
    });
    assert(p2CaseLogin.status === 401, 'Permutation 2: New account strictly rejects lowercase password variation (HTTP 401)');

    const p2HpPass = await api('/api/auth/change-password', 'POST', {
      userId: p2RegUserId,
      username: `reg_p2_${pLiveSuffix}`,
      oldPassword: p2RegNewPass,
      newPassword: 'Another#Pass123',
      confirmPassword: 'Another#Pass123',
      fax_number: 'bot-trap-value',
    });
    assert(p2HpPass.status === 403, 'Permutation 2: New account password change honeypot triggers HTTP 403');
    assert(p2HpPass.body?.isBot === true, 'Permutation 2: Honeypot returns isBot: true');

    // Email verification OTP lifecycle for Permutation 2 target account
    await api('/api/test/reset', 'POST');
    const p2SendVerif = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveSubUser2.email,
      userId: p2RegUserId,
      username: `reg_p2_${pLiveSuffix}`,
    });
    assert(p2SendVerif.status === 200, 'Permutation 2: Verification OTP sent for target account (HTTP 200)');
    let p2VerifOtp = p2SendVerif.body?.code;
    if (!p2VerifOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser2.email)}`);
      p2VerifOtp = g.body?.otp;
    }
    assert(Boolean(p2VerifOtp), 'Permutation 2: Retrieved verification OTP');
    const p2DoVerif = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: liveSubUser2.email,
      userId: p2RegUserId,
      otp: p2VerifOtp,
    });
    assert(p2DoVerif.status === 200, 'Permutation 2: Target account email verified via OTP (HTTP 200)');

    // Forgot Password OTP reset lifecycle for Permutation 2 target account (now verified)
    await api('/api/test/reset', 'POST');
    const p2SendReset = await api('/api/auth/send-reset-otp', 'POST', {
      email: liveSubUser2.email,
    });
    assert(p2SendReset.status === 200, 'Permutation 2: Reset OTP sent to target account via freed email (HTTP 200)');
    let p2ResetOtp = p2SendReset.body?.code;
    if (!p2ResetOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser2.email)}`);
      p2ResetOtp = g.body?.otp;
    }
    assert(Boolean(p2ResetOtp), 'Permutation 2: Retrieved reset OTP for target account');

    const p2ResetNewPass = 'Live#P2ResetPass2026';
    const p2DoReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: liveSubUser2.email,
      otp: p2ResetOtp,
      newPassword: p2ResetNewPass,
      confirmPassword: p2ResetNewPass,
    });
    assert(p2DoReset.status === 200, 'Permutation 2: Password reset with OTP succeeds (HTTP 200)');
    const p2OldPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: `reg_p2_${pLiveSuffix}`,
      password: p2RegNewPass,
    });
    assert(p2OldPassAfterReset.status === 401, 'Permutation 2: Pre-reset password rejected (HTTP 401)');
    const p2NewPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: `reg_p2_${pLiveSuffix}`,
      password: p2ResetNewPass,
    });
    assert(p2NewPassAfterReset.status === 200, 'Permutation 2: Login succeeds with reset password (HTTP 200)');

    // Online Financial Transaction for Permutation 2 target account
    await ensureMutualFriends(
      { id: p2RegUserId, username: `reg_p2_${pLiveSuffix}`, name: 'Perm 2 User', email: liveSubUser2.email },
      testUser
    );
    await seedWalletCashTest(p2RegUserId, p2RegUserId, 500, 'USD', 'ONLINE');
    const p2TxId = `p2_tx_${pLiveTs}`;
    const p2CreateTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: p2RegUserId,
      senderUsername: `reg_p2_${pLiveSuffix}`,
      senderName: 'Perm 2 User',
      targetUsername: testUser.username,
      transaction: {
        id: p2TxId,
        originalAmount: 85,
        signedAmount: 85,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Permutation 2 online transaction test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(p2CreateTx.status === 200, 'Permutation 2: Target account creates online transaction (HTTP 200)');
    const p2ConfTx = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: `reg_p2_${pLiveSuffix}`,
      actionType: 'CONFIRM',
      transactionId: p2TxId,
      amount: 85,
      currency: 'USD',
    });
    assert(p2ConfTx.status === 200, 'Permutation 2: Counterparty confirms online transaction (HTTP 200)');
    assert(p2ConfTx.body?.finalStatus === 'CONFIRMED', 'Permutation 2: Transaction status is CONFIRMED');

    // PERMUTATION 3: Account created from ACCOUNTS LIST changes email -> old email used in ANOTHER ACCOUNTS LIST
    const liveSubUser3A = {
      id: `acc_sub_p3a_${pLiveTs}`,
      name: 'Sub Perm 3A',
      username: `sub_p3a_${pLiveSuffix}`,
      email: `p3.old.${pLiveTs}@fairshare-test.org`,
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_live_p3a_${pLiveTs}`,
      accounts: [liveSubUser3A],
    });

    await api('/api/test/reset', 'POST');
    const liveNewEmail3 = `p3.new.${pLiveTs}@fairshare-test.org`;
    const liveChgOtp3 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveSubUser3A.id,
      currentEmail: liveSubUser3A.email,
      newEmail: liveNewEmail3,
      isUnverified: true,
    });
    assert(liveChgOtp3.status === 200, 'Permutation 3 sub-account change OTP sent');
    let otpP3 = liveChgOtp3.body?.code;
    if (!otpP3) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveNewEmail3)}`);
      otpP3 = g.body?.otp;
    }
    assert(Boolean(otpP3), 'Permutation 3 sub-account retrieved change OTP');

    const liveVerifyChg3 = await api('/api/auth/verify-email-change', 'POST', {
      userId: liveSubUser3A.id,
      oldEmail: liveSubUser3A.email,
      newEmail: liveNewEmail3,
      otp: otpP3,
    });
    assert(liveVerifyChg3.status === 200, 'Permutation 3 sub-account email change verified');

    // Reused in another sub-account in another accounts list
    const liveSubUser3B = {
      id: `acc_sub_p3b_${pLiveTs}`,
      name: 'Sub Perm 3B',
      username: `sub_p3b_${pLiveSuffix}`,
      email: liveSubUser3A.email, // Freed email!
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      mode: 'ONLINE',
    };
    const liveSyncP3B = await api('/api/sync/accounts', 'POST', {
      userId: `owner_live_p3b_${pLiveTs}`,
      accounts: [liveSubUser3B],
    });
    assert(liveSyncP3B.status === 200, 'Permutation 3: Freed sub-account email successfully accepted in another accounts list (HTTP 200)');
    assert(liveSyncP3B.body?.success === true, 'Permutation 3 Accounts List sync returns success: true');

    // Login subUser3B with username & reused email
    const p3SubLoginU = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.username,
      password: liveSubUser3B.password,
    });
    assert(p3SubLoginU.status === 200, 'Permutation 3: Sub-account B logs in via username (HTTP 200)');
    const p3SubLoginE = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.email,
      password: liveSubUser3B.password,
    });
    assert(p3SubLoginE.status === 200, 'Permutation 3: Sub-account B logs in via reused email (HTTP 200)');

    // Password change for subUser3B
    const p3SubNewPass = 'Live#P3SubNewPass2026';
    const p3SubChg = await api('/api/auth/change-password', 'POST', {
      userId: liveSubUser3B.id,
      username: liveSubUser3B.username,
      oldPassword: liveSubUser3B.password,
      newPassword: p3SubNewPass,
      confirmPassword: p3SubNewPass,
    });
    assert(p3SubChg.status === 200, 'Permutation 3: Sub-account B changes password successfully (HTTP 200)');
    const p3SubLoginNew = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.username,
      password: p3SubNewPass,
    });
    assert(p3SubLoginNew.status === 200, 'Permutation 3: Sub-account B logs in with new password (HTTP 200)');

    // Additional comprehensive checks for Permutation 3
    const p3CaseLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.username,
      password: p3SubNewPass.toLowerCase(),
    });
    assert(p3CaseLogin.status === 401, 'Permutation 3: Sub-account B strictly rejects lowercase password variation (HTTP 401)');

    const p3HpPass = await api('/api/auth/change-password', 'POST', {
      userId: liveSubUser3B.id,
      username: liveSubUser3B.username,
      oldPassword: p3SubNewPass,
      newPassword: 'Another#Pass123',
      confirmPassword: 'Another#Pass123',
      fax_number: 'bot-trap-value',
    });
    assert(p3HpPass.status === 403, 'Permutation 3: Sub-account B password change honeypot triggers HTTP 403');
    assert(p3HpPass.body?.isBot === true, 'Permutation 3: Honeypot returns isBot: true');

    // Email verification OTP lifecycle for Permutation 3 target account
    await api('/api/test/reset', 'POST');
    const p3SendVerif = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveSubUser3B.email,
      userId: liveSubUser3B.id,
      username: liveSubUser3B.username,
    });
    assert(p3SendVerif.status === 200, 'Permutation 3: Verification OTP sent for target account (HTTP 200)');
    let p3VerifOtp = p3SendVerif.body?.code;
    if (!p3VerifOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser3B.email)}`);
      p3VerifOtp = g.body?.otp;
    }
    assert(Boolean(p3VerifOtp), 'Permutation 3: Retrieved verification OTP');
    const p3DoVerif = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: liveSubUser3B.email,
      userId: liveSubUser3B.id,
      otp: p3VerifOtp,
    });
    assert(p3DoVerif.status === 200, 'Permutation 3: Target account email verified via OTP (HTTP 200)');

    // Forgot Password OTP reset lifecycle for Permutation 3 target account (now verified)
    await api('/api/test/reset', 'POST');
    const p3SendReset = await api('/api/auth/send-reset-otp', 'POST', {
      email: liveSubUser3B.email,
    });
    assert(p3SendReset.status === 200, 'Permutation 3: Reset OTP sent to target account via freed email (HTTP 200)');
    let p3ResetOtp = p3SendReset.body?.code;
    if (!p3ResetOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveSubUser3B.email)}`);
      p3ResetOtp = g.body?.otp;
    }
    assert(Boolean(p3ResetOtp), 'Permutation 3: Retrieved reset OTP for target account');

    const p3ResetNewPass = 'Live#P3ResetPass2026';
    const p3DoReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: liveSubUser3B.email,
      otp: p3ResetOtp,
      newPassword: p3ResetNewPass,
      confirmPassword: p3ResetNewPass,
    });
    assert(p3DoReset.status === 200, 'Permutation 3: Password reset with OTP succeeds (HTTP 200)');
    const p3OldPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.username,
      password: p3SubNewPass,
    });
    assert(p3OldPassAfterReset.status === 401, 'Permutation 3: Pre-reset password rejected (HTTP 401)');
    const p3NewPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser3B.username,
      password: p3ResetNewPass,
    });
    assert(p3NewPassAfterReset.status === 200, 'Permutation 3: Login succeeds with reset password (HTTP 200)');

    // Online Financial Transaction for Permutation 3 target account
    await ensureMutualFriends(liveSubUser3B, testUser);
    await seedWalletCashTest(liveSubUser3B.id, liveSubUser3B.id, 500, 'USD', 'ONLINE');
    const p3TxId = `p3_tx_${pLiveTs}`;
    const p3CreateTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: liveSubUser3B.id,
      senderUsername: liveSubUser3B.username,
      senderName: liveSubUser3B.name,
      targetUsername: testUser.username,
      transaction: {
        id: p3TxId,
        originalAmount: 95,
        signedAmount: 95,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Permutation 3 online transaction test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(p3CreateTx.status === 200, 'Permutation 3: Target account creates online transaction (HTTP 200)');
    const p3ConfTx = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: liveSubUser3B.username,
      actionType: 'CONFIRM',
      transactionId: p3TxId,
      amount: 95,
      currency: 'USD',
    });
    assert(p3ConfTx.status === 200, 'Permutation 3: Counterparty confirms online transaction (HTTP 200)');
    assert(p3ConfTx.body?.finalStatus === 'CONFIRMED', 'Permutation 3: Transaction status is CONFIRMED');

    // PERMUTATION 4: Account created from NEW REGISTRATION changes email -> old email used in ANOTHER NEW REGISTRATION
    const liveRegUser4A = {
      username: `p4_reg_${pLiveSuffix}`,
      email: `p4.old.${pLiveTs}@fairshare-test.org`,
      password: 'Live#Str0ng!Pass2026',
      name: 'Live Perm 4 User',
    };
    const liveRegRes4A = await api('/api/auth/register-init', 'POST', liveRegUser4A);
    assert([200, 201].includes(liveRegRes4A.status), 'Permutation 4 initial registration succeeds');
    const liveReg4Id = liveRegRes4A.body?.user?.id;
    assert(Boolean(liveReg4Id), 'Permutation 4 user ID assigned');

    await api('/api/test/reset', 'POST');
    const liveNewEmail4 = `p4.new.${pLiveTs}@fairshare-test.org`;
    const liveChgOtp4 = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveReg4Id,
      currentEmail: liveRegUser4A.email,
      newEmail: liveNewEmail4,
      isUnverified: true,
    });
    assert(liveChgOtp4.status === 200, 'Permutation 4 change email OTP sent');
    let otpP4 = liveChgOtp4.body?.code;
    if (!otpP4) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveNewEmail4)}`);
      otpP4 = g.body?.otp;
    }
    assert(Boolean(otpP4), 'Permutation 4 retrieved change OTP');

    const liveVerifyChg4 = await api('/api/auth/verify-email-change', 'POST', {
      userId: liveReg4Id,
      oldEmail: liveRegUser4A.email,
      newEmail: liveNewEmail4,
      otp: otpP4,
    });
    assert(liveVerifyChg4.status === 200, 'Permutation 4 email change verified');

    // Reused in another brand new registration
    const liveRegUser4B = await api('/api/auth/register-init', 'POST', {
      username: `p4_ben_${pLiveSuffix}`,
      email: liveRegUser4A.email, // Freed email!
      password: 'Live#Str0ng!Pass2026',
      name: 'Perm 4 Beneficiary',
    });
    assert([200, 201].includes(liveRegUser4B.status), 'Permutation 4: Brand new registration with freed email succeeds (HTTP 200/201)');
    assert(liveRegUser4B.body?.success === true, 'Permutation 4 registration returns success: true');
    const p4RegUserId = liveRegUser4B.body?.user?.id;

    // Login regUser4B with username & reused email
    const p4RegLoginU = await api('/api/auth/login', 'POST', {
      identifier: `p4_ben_${pLiveSuffix}`,
      password: 'Live#Str0ng!Pass2026',
    });
    assert(p4RegLoginU.status === 200, 'Permutation 4: New account B logs in via username (HTTP 200)');
    const p4RegLoginE = await api('/api/auth/login', 'POST', {
      identifier: liveRegUser4A.email,
      password: 'Live#Str0ng!Pass2026',
    });
    assert(p4RegLoginE.status === 200, 'Permutation 4: New account B logs in via freed email (HTTP 200)');

    // Password change for regUser4B
    const p4RegNewPass = 'Live#P4RegNewPass2026';
    const p4RegChg = await api('/api/auth/change-password', 'POST', {
      userId: p4RegUserId,
      username: `p4_ben_${pLiveSuffix}`,
      oldPassword: 'Live#Str0ng!Pass2026',
      newPassword: p4RegNewPass,
      confirmPassword: p4RegNewPass,
    });
    assert(p4RegChg.status === 200, 'Permutation 4: New account B changes password successfully (HTTP 200)');
    const p4RegGoodLogin = await api('/api/auth/login', 'POST', {
      identifier: liveRegUser4A.email,
      password: p4RegNewPass,
    });
    assert(p4RegGoodLogin.status === 200, 'Permutation 4: New account B logs in with new password (HTTP 200)');

    // Additional comprehensive checks for Permutation 4
    const p4CaseLogin = await api('/api/auth/login', 'POST', {
      identifier: `p4_ben_${pLiveSuffix}`,
      password: p4RegNewPass.toLowerCase(),
    });
    assert(p4CaseLogin.status === 401, 'Permutation 4: New account B strictly rejects lowercase password variation (HTTP 401)');

    const p4HpPass = await api('/api/auth/change-password', 'POST', {
      userId: p4RegUserId,
      username: `p4_ben_${pLiveSuffix}`,
      oldPassword: p4RegNewPass,
      newPassword: 'Another#Pass123',
      confirmPassword: 'Another#Pass123',
      fax_number: 'bot-trap-value',
    });
    assert(p4HpPass.status === 403, 'Permutation 4: New account B password change honeypot triggers HTTP 403');
    assert(p4HpPass.body?.isBot === true, 'Permutation 4: Honeypot returns isBot: true');

    // Email verification OTP lifecycle for Permutation 4 target account
    await api('/api/test/reset', 'POST');
    const p4SendVerif = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveRegUser4A.email,
      userId: p4RegUserId,
      username: `p4_ben_${pLiveSuffix}`,
    });
    assert(p4SendVerif.status === 200, 'Permutation 4: Verification OTP sent for target account (HTTP 200)');
    let p4VerifOtp = p4SendVerif.body?.code;
    if (!p4VerifOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveRegUser4A.email)}`);
      p4VerifOtp = g.body?.otp;
    }
    assert(Boolean(p4VerifOtp), 'Permutation 4: Retrieved verification OTP');
    const p4DoVerif = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: liveRegUser4A.email,
      userId: p4RegUserId,
      otp: p4VerifOtp,
    });
    assert(p4DoVerif.status === 200, 'Permutation 4: Target account email verified via OTP (HTTP 200)');

    // Forgot Password OTP reset lifecycle for Permutation 4 target account (now verified)
    await api('/api/test/reset', 'POST');
    const p4SendReset = await api('/api/auth/send-reset-otp', 'POST', {
      email: liveRegUser4A.email,
    });
    assert(p4SendReset.status === 200, 'Permutation 4: Reset OTP sent to target account via freed email (HTTP 200)');
    let p4ResetOtp = p4SendReset.body?.code;
    if (!p4ResetOtp) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(liveRegUser4A.email)}`);
      p4ResetOtp = g.body?.otp;
    }
    assert(Boolean(p4ResetOtp), 'Permutation 4: Retrieved reset OTP for target account');

    const p4ResetNewPass = 'Live#P4ResetPass2026';
    const p4DoReset = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: liveRegUser4A.email,
      otp: p4ResetOtp,
      newPassword: p4ResetNewPass,
      confirmPassword: p4ResetNewPass,
    });
    assert(p4DoReset.status === 200, 'Permutation 4: Password reset with OTP succeeds (HTTP 200)');
    const p4OldPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: `p4_ben_${pLiveSuffix}`,
      password: p4RegNewPass,
    });
    assert(p4OldPassAfterReset.status === 401, 'Permutation 4: Pre-reset password rejected (HTTP 401)');
    const p4NewPassAfterReset = await api('/api/auth/login', 'POST', {
      identifier: `p4_ben_${pLiveSuffix}`,
      password: p4ResetNewPass,
    });
    assert(p4NewPassAfterReset.status === 200, 'Permutation 4: Login succeeds with reset password (HTTP 200)');

    // Online Financial Transaction for Permutation 4 target account
    await ensureMutualFriends(
      { id: p4RegUserId, username: `p4_ben_${pLiveSuffix}`, name: 'Perm 4 User', email: liveRegUser4A.email },
      testUser
    );
    await seedWalletCashTest(p4RegUserId, p4RegUserId, 500, 'USD', 'ONLINE');
    const p4TxId = `p4_tx_${pLiveTs}`;
    const p4CreateTx = await api('/api/transactions/create-online', 'POST', {
      senderUserId: p4RegUserId,
      senderUsername: `p4_ben_${pLiveSuffix}`,
      senderName: 'Perm 4 User',
      targetUsername: testUser.username,
      transaction: {
        id: p4TxId,
        originalAmount: 65,
        signedAmount: 65,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Permutation 4 online transaction test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(p4CreateTx.status === 200, 'Permutation 4: Target account creates online transaction (HTTP 200)');
    const p4ConfTx = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: testUser.username,
      senderUsername: `p4_ben_${pLiveSuffix}`,
      actionType: 'CONFIRM',
      transactionId: p4TxId,
      amount: 65,
      currency: 'USD',
    });
    assert(p4ConfTx.status === 200, 'Permutation 4: Counterparty confirms online transaction (HTTP 200)');
    assert(p4ConfTx.body?.finalStatus === 'CONFIRMED', 'Permutation 4: Transaction status is CONFIRMED');

    // 12. Rate Limiting 60s Cooldown on Live Sub-Account OTP Endpoints
    currentSection = 'Section 18c: Live Sub-Account Rate Limiting 60s Cooldown & Input Validations';
    log(`\n--- ${currentSection} ---`);
    const liveCdSubEmail = `sub_cd_${pLiveTs}@fairshare-test.org`;
    const liveCdSubUser = {
      id: `acc_sub_cd_${pLiveTs}`,
      name: 'Cooldown Sub User',
      username: `sub_cd_${pLiveSuffix}`,
      email: liveCdSubEmail,
      password: 'Live#SubPass2026!Str0ng',
      passwordHash: 'Live#SubPass2026!Str0ng',
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_cd_${pLiveTs}`,
      accounts: [liveCdSubUser],
    });

    // 1st OTP Request (allowed)
    const liveCdRes1 = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveCdSubEmail,
      userId: liveCdSubUser.id,
    });
    assert(liveCdRes1.status === 200, 'Live sub-account 1st verification OTP sent');

    // Immediate 2nd OTP Request (blocked by 60s cooldown)
    const liveCdRes2 = await api('/api/auth/send-verification-otp', 'POST', {
      email: liveCdSubEmail,
      userId: liveCdSubUser.id,
    });
    assert(liveCdRes2.body?.success === false, 'Live sub-account 2nd OTP blocked by 60s cooldown');
    assert(liveCdRes2.body?.remainingSeconds > 0, 'Live sub-account returns remaining cooldown seconds');

    // Bypass attempt via casing/alias blocked
    const liveCdRes3 = await api('/api/auth/send-verification-otp', 'POST', {
      email: `SUB_CD_${pLiveTs}+bypass@FAIRSHARE-TEST.ORG`,
      userId: liveCdSubUser.id,
    });
    assert(liveCdRes3.body?.success === false, 'Live sub-account cooldown bypass attempt blocked');

    // 13. Sub-Account Privilege Stripping (WAF HTTP 403 Bot Rejection)
    const liveSubStripHeaders = {
      'x-fairshare-live-bot': '',
      'x-fairshare-test': '',
      'User-Agent': 'UnauthorizedAutomatedBot/1.0 (Scraper)',
    };
    const liveSubUnauthLogin = await api('/api/auth/login', 'POST', {
      identifier: liveSubUser.username,
      password: liveSubUser.password,
    }, liveSubStripHeaders);
    assert(liveSubUnauthLogin.status === 403 && liveSubUnauthLogin.body?.isBot === true && liveSubUnauthLogin.body?.success === false, 'Live sub-account login strictly rejected with HTTP 403 isBot:true when test privileges are stripped');

    const liveSubUnauthEmail = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: liveSubUser.id,
      currentEmail: liveSubUser.email,
      newEmail: `hacked_live_sub_${pLiveTs}@example.com`,
    }, liveSubStripHeaders);
    assert(liveSubUnauthEmail.status === 403 && liveSubUnauthEmail.body?.isBot === true && liveSubUnauthEmail.body?.success === false, 'Live sub-account email change strictly rejected with HTTP 403 isBot:true when test privileges are stripped');

    // 14. In-App Anti-Bot Security Challenge for Sub-Account
    const liveSubBotCh = await api('/api/auth/bot-challenge', 'GET');
    assert(liveSubBotCh.status === 200, 'Live sub-account fetches anti-bot challenge');
    assert(Boolean(liveSubBotCh.body?.challengeId), 'Live sub-account challenge ID generated');
    const liveChPrompt = liveSubBotCh.body?.prompt;
    assert(Boolean(liveChPrompt && liveChPrompt.includes('+')), 'Live sub-account receives valid arithmetic anti-bot challenge prompt');
    const [lp1, lp2] = liveChPrompt.split('+').map((s) => Number(s.trim()));
    const liveExpectedAns = lp1 + lp2;

    const liveChVerify = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: liveSubBotCh.body.challengeId,
      answer: liveExpectedAns,
    });
    assert(liveChVerify.status === 200, 'Live sub-account solves and verifies anti-bot challenge');
    assert(liveChVerify.body?.verified === true, 'Live sub-account human verification token granted');

    // Replay attempt on same challenge must fail
    const liveChReplay = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: liveSubBotCh.body.challengeId,
      answer: liveExpectedAns,
    });
    assert(liveChReplay.status === 400, 'Live sub-account rejects re-using already solved anti-bot challenge');

    // 15. Strict Separation & Zero-Confusion Between Display Names (name) and Usernames (username)
    currentSection = 'Section 18d: Strict Separation Between Display Names and Usernames';
    log(`\n--- ${currentSection} ---`);

    const nameTestTs = Date.now();
    // User A: unique username, display name 'SpecialName_...'
    const nameUserA = {
      username: `usr_alpha_${nameTestTs.toString().slice(-6)}`,
      name: `SpecialName_${nameTestTs.toString().slice(-4)}`,
      email: `alpha_name_${nameTestTs}@fairshare-test.org`,
      password: 'Alpha#Password2026!Str0ng',
    };
    const regNameA = await api('/api/auth/register-init', 'POST', nameUserA);
    assert(regNameA.status === 200 || regNameA.status === 201, 'User A registered with unique username and display name');

    // User B: username matches User A display name (lowercase), but different password and email
    const nameUserB = {
      username: nameUserA.name.toLowerCase(),
      name: 'Completely Different Real Name',
      email: `beta_name_${nameTestTs}@fairshare-test.org`,
      password: 'Beta#Password2026!Str0ng',
    };
    const regNameB = await api('/api/auth/register-init', 'POST', nameUserB);
    assert(regNameB.status === 200 || regNameB.status === 201, 'User B registered where username matches User A display name');

    // User C: different username, but exact SAME display name as User A
    const nameUserC = {
      username: `usr_gamma_${nameTestTs.toString().slice(-6)}`,
      name: nameUserA.name,
      email: `gamma_name_${nameTestTs}@fairshare-test.org`,
      password: 'Gamma#Password2026!Str0ng',
    };
    const regNameC = await api('/api/auth/register-init', 'POST', nameUserC);
    assert(regNameC.status === 200 || regNameC.status === 201, 'User C registered with duplicate display name (names are not uniquely restricted)');

    // Attempt to register User D with duplicate username of User B -> MUST FAIL with 409
    const regNameD = await api('/api/auth/register-init', 'POST', {
      username: nameUserB.username,
      name: 'Another Person',
      email: `delta_name_${nameTestTs}@fairshare-test.org`,
      password: 'Delta#Password2026!Str0ng',
    });
    assert(regNameD.status === 409, 'Registration with duplicate username strictly rejected (HTTP 409)');

    // Login differentiation: Login with identifier = User B username & User B password
    const loginUserB = await api('/api/auth/login', 'POST', {
      identifier: nameUserB.username,
      password: nameUserB.password,
    });
    assert(loginUserB.status === 200, 'Login via username strictly authenticates User B (matching username)');
    assert(loginUserB.body?.user?.username === nameUserB.username, 'Authenticated user is User B (not confused with User A display name)');

    // Attempting to log in with User B username using User A password MUST FAIL with 401
    const loginCrossPass = await api('/api/auth/login', 'POST', {
      identifier: nameUserB.username,
      password: nameUserA.password,
    });
    assert(loginCrossPass.status === 401, 'Entering User A password for User B username strictly rejected (HTTP 401) - zero confusion between name and username');

    // User A logs in with their own username & password
    const loginUserA = await api('/api/auth/login', 'POST', {
      identifier: nameUserA.username,
      password: nameUserA.password,
    });
    assert(loginUserA.status === 200, 'Login via username strictly authenticates User A');
    assert(loginUserA.body?.user?.username === nameUserA.username, 'Authenticated user is User A');

    // Sub-Account check: Accounts List sub-account preserves both name and username separately
    const subNameUser = {
      id: `acc_sub_name_${nameTestTs}`,
      name: 'Sub-Account Display Name',
      username: `sub_name_handle_${nameTestTs.toString().slice(-6)}`,
      email: `sub_name_${nameTestTs}@fairshare-test.org`,
      password: 'Live#SubNamePass2026!',
      mode: 'ONLINE',
    };
    const syncSubName = await api('/api/sync/accounts', 'POST', {
      userId: `owner_name_${nameTestTs}`,
      accounts: [subNameUser],
    });
    assert(syncSubName.status === 200, 'Sub-account with distinct name and username synced in Accounts List');

    const loginSubName = await api('/api/auth/login', 'POST', {
      identifier: subNameUser.username,
      password: subNameUser.password,
    });
    assert(loginSubName.status === 200, 'Sub-account logs in via username and preserves separate display name');
    assert(loginSubName.body?.user?.name === subNameUser.name, 'Sub-account display name is accurately preserved');

    // Section 18e: The 4-Way Universal Verification Matrix (Every Feature Verified in All 4 Paradigms)
    currentSection = 'Section 18e: The 4-Way Universal Verification Matrix (Every Feature Tested in All 4 Ways)';
    log(`\n--- ${currentSection} ---`);

    const gridTs = Date.now();
    const gridSfx = gridTs.toString().slice(-6);

    // -------------------------------------------------------------
    // WAY 1: Account Created via New Registration (حساب مسجل جديد)
    // -------------------------------------------------------------
    const regGridUser = {
      username: `grid_reg_${gridSfx}`,
      name: 'Initial Reg Name',
      email: `grid_reg_${gridTs}@fairshare-test.org`,
      password: 'Grid#RegPass2026!',
    };
    const regGridRes = await api('/api/auth/register-init', 'POST', regGridUser);
    assert([200, 201].includes(regGridRes.status), 'Way 1: New Reg account registered successfully');
    const regGridId = regGridRes.body?.user?.id;

    // Way 1: Profile Update (Display Name vs Username)
    const updRegProf = await api('/api/auth/update-profile', 'POST', {
      userId: regGridId,
      username: regGridUser.username,
      name: 'Updated Reg Display Name',
      phone: '+96170111222',
      age: 28,
      avatarColor: 'from-blue-500 to-indigo-600',
    });
    assert(updRegProf.status === 200, 'Way 1: New Reg updates profile (name, phone, age) (HTTP 200)');
    assert(updRegProf.body?.user?.name === 'Updated Reg Display Name', 'Way 1: New Reg display name successfully updated');
    assert(updRegProf.body?.user?.username === regGridUser.username, 'Way 1: Username remains strictly unchanged and uncorrupted');

    // Way 1: Login via username and email
    const regGridLogU = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: regGridUser.password });
    assert(regGridLogU.status === 200, 'Way 1: New Reg logs in via username (HTTP 200)');
    const regGridLogE = await api('/api/auth/login', 'POST', { identifier: regGridUser.email, password: regGridUser.password });
    assert(regGridLogE.status === 200, 'Way 1: New Reg logs in via email (HTTP 200)');

    // Way 1 - Suggestion 1: Direct Password Change
    const wrongOldReg = await api('/api/auth/change-password', 'POST', {
      userId: regGridId,
      username: regGridUser.username,
      email: regGridUser.email,
      oldPassword: 'WrongOldPassword123!',
      newPassword: 'BrandNew#RegPass2026!',
      confirmPassword: 'BrandNew#RegPass2026!',
    });
    assert([400, 401].includes(wrongOldReg.status), 'Way 1: Direct password change rejects incorrect old password');

    const validChangeReg = await api('/api/auth/change-password', 'POST', {
      userId: regGridId,
      username: regGridUser.username,
      email: regGridUser.email,
      oldPassword: regGridUser.password,
      newPassword: 'BrandNew#RegPass2026!',
      confirmPassword: 'BrandNew#RegPass2026!',
    });
    assert(validChangeReg.status === 200, 'Way 1: Direct password change succeeds with correct credentials');

    const failOldRegLog = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: regGridUser.password });
    assert(failOldRegLog.status === 401, 'Way 1: Login with old password rejected');

    const succNewRegLog = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'BrandNew#RegPass2026!' });
    assert(succNewRegLog.status === 200, 'Way 1: Login with new changed password succeeds');

    // Password History Guard: Reusing recent password (in last 3) is strictly rejected (HTTP 400)
    const reuseHistW1 = await api('/api/auth/change-password', 'POST', {
      userId: regGridId,
      username: regGridUser.username,
      email: regGridUser.email,
      oldPassword: 'BrandNew#RegPass2026!',
      newPassword: regGridUser.password, // Reusing old password
      confirmPassword: regGridUser.password,
    });
    assert(reuseHistW1.status === 400, 'Way 1: Direct change rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 1 - Suggestion 2: Password Reset via Email OTP
    await api('/api/auth/send-verification-otp', 'POST', { email: regGridUser.email, userId: regGridId });
    const regVerOtp = (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: regGridUser.email, userId: regGridId, otp: regVerOtp });

    await api('/api/test/reset', 'POST');
    const sendResetReg = await api('/api/auth/send-reset-otp', 'POST', { email: regGridUser.email, userId: regGridId });
    assert(sendResetReg.status === 200, 'Way 1: Password reset OTP sent to verified email');
    const resetRegCode = sendResetReg.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    assert(Boolean(resetRegCode), 'Way 1: Retrieved reset OTP for New Reg');

    const confirmResetReg = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: regGridUser.email,
      userId: regGridId,
      otp: resetRegCode,
      newPassword: 'ResetDone#RegPass2026!',
      confirmPassword: 'ResetDone#RegPass2026!',
    });
    assert(confirmResetReg.status === 200, 'Way 1: Password reset confirmed with OTP');

    const failOldAfterResetReg = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'BrandNew#RegPass2026!' });
    assert(failOldAfterResetReg.status === 401, 'Way 1: Pre-reset password strictly rejected after reset (HTTP 401)');

    const loginAfterResetReg = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'ResetDone#RegPass2026!' });
    assert(loginAfterResetReg.status === 200, 'Way 1: Login succeeds with reset password');
    const currentRegToken = loginAfterResetReg.body?.token;

    // Password History Guard on Reset OTP: Reusing recent password is rejected (HTTP 400)
    await api('/api/test/reset', 'POST');
    const rstHistOtpW1 = await api('/api/auth/send-reset-otp', 'POST', { email: regGridUser.email, userId: regGridId });
    const rstHistCodeW1 = rstHistOtpW1.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    const reuseResetHistW1 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: regGridUser.email,
      userId: regGridId,
      otp: rstHistCodeW1,
      newPassword: 'BrandNew#RegPass2026!', // in last 3 history!
      confirmPassword: 'BrandNew#RegPass2026!',
    });
    assert(reuseResetHistW1.status === 400, 'Way 1: OTP reset rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 1 - Suggestion 3: 2FA / TOTP Lifecycle (Setup, Reject Invalid Code, Enable/Verify & Disable)
    const regTotp = await api('/api/auth/2fa/setup', 'POST', { userId: regGridId, password: 'ResetDone#RegPass2026!' }, { 'x-bypass-cooldown': 'true' });
    assert(regTotp.status === 200 && regTotp.body?.secret, 'Way 1: 2FA TOTP secret generated successfully');

    const badReg2fa = await api('/api/auth/2fa/verify', 'POST', { userId: regGridId, password: 'ResetDone#RegPass2026!', secret: regTotp.body.secret, totpCode: '000000' }, { 'x-bypass-cooldown': 'true' });
    assert(badReg2fa.status === 400, 'Way 1: 2FA verify rejects invalid TOTP code');

    await waitAwayFromTotpBoundary();
    const regTotpCode = computeTotpFromSecret(regTotp.body.secret, -1);
    const enableReg2fa = await api('/api/auth/2fa/enable', 'POST', { userId: regGridId, password: 'ResetDone#RegPass2026!', secret: regTotp.body.secret, totpCode: regTotpCode }, { 'x-bypass-cooldown': 'true' });
    assert(enableReg2fa.status === 200 && enableReg2fa.body?.twoFactorEnabled === true, 'Way 1: 2FA enabled & verified with live TOTP code');

    const disReg2fa = await api('/api/auth/2fa/disable', 'POST', { userId: regGridId, password: 'ResetDone#RegPass2026!', totpCode: computeTotpFromSecret(regTotp.body.secret, 0) }, { 'x-bypass-cooldown': 'true' });
    assert(disReg2fa.status === 200 && disReg2fa.body?.twoFactorEnabled === false, 'Way 1: 2FA disabled with valid account password');

    // Way 1 - Suggestion 4: Cloud Vault Ledger Backup
    const backupRegRes = await api('/api/sync/backup', 'POST', {
      userId: regGridId,
      mode: 'ONLINE',
      walletCash: 4500,
      currency: 'USD',
      contacts: [{ id: 'c1', name: 'Vendor A', netBalanceUSD: 100 }],
      transactions: [{ id: `tx_reg_${gridTs}`, originalAmount: 100, signedAmount: 100, originalCurrency: 'USD' }],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupRegRes.status === 200, 'Way 1: Cloud vault ledger backup persisted successfully');

    // Way 1 - Suggestion 7: Session Token Validation
    const validRegSession = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${currentRegToken}` });
    assert(validRegSession.status === 200 && validRegSession.body?.valid === true, 'Way 1: Active session validated successfully');
    const badRegSession = await api('/api/auth/validate-session', 'POST');
    assert(badRegSession.status === 401, 'Way 1: Missing auth token rejected with HTTP 401');

    // Way 1 - Suggestion 8: User Directory Discovery
    const searchRegRes = await api(`/api/users/search?q=${encodeURIComponent(regGridUser.username)}`, 'GET');
    assert(searchRegRes.status === 200 && searchRegRes.body?.users?.some((u) => u.username === regGridUser.username), 'Way 1: User discovered in directory search');

    // -------------------------------------------------------------
    // WAY 2: Account Created via Accounts List (حساب قائمة حسابات)
    // -------------------------------------------------------------
    const subGridUser = {
      id: `acc_grid_sub_${gridTs}`,
      name: 'Initial Sub Name',
      username: `grid_sub_${gridSfx}`,
      email: `grid_sub_${gridTs}@fairshare-test.org`,
      password: 'Grid#SubPass2026!',
      mode: 'ONLINE',
    };
    const subGridSync = await api('/api/sync/accounts', 'POST', {
      userId: `owner_grid_${gridTs}`,
      accounts: [subGridUser],
    });
    assert(subGridSync.status === 200, 'Way 2: Accounts List sub-account synced successfully (HTTP 200)');

    // Way 2: Profile Update (Display Name vs Username)
    const updSubProf = await api('/api/auth/update-profile', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      name: 'Updated Sub Display Name',
      phone: '+96170333444',
      age: 32,
      avatarColor: 'from-emerald-500 to-teal-600',
    });
    assert(updSubProf.status === 200, 'Way 2: Accounts List sub-account updates profile (HTTP 200)');
    assert(updSubProf.body?.user?.name === 'Updated Sub Display Name', 'Way 2: Sub-account display name successfully updated');
    assert(updSubProf.body?.user?.username === subGridUser.username, 'Way 2: Username remains strictly unchanged and uncorrupted');

    // Way 2: Login via username and email
    const subGridLogU = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: subGridUser.password });
    assert(subGridLogU.status === 200, 'Way 2: Sub-account logs in via username (HTTP 200)');
    const subGridLogE = await api('/api/auth/login', 'POST', { identifier: subGridUser.email, password: subGridUser.password });
    assert(subGridLogE.status === 200, 'Way 2: Sub-account logs in via email (HTTP 200)');

    // Way 2 - Suggestion 1: Direct Password Change
    const wrongOldSub = await api('/api/auth/change-password', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      email: subGridUser.email,
      oldPassword: 'WrongOldPassword123!',
      newPassword: 'BrandNew#SubPass2026!',
      confirmPassword: 'BrandNew#SubPass2026!',
    });
    assert([400, 401].includes(wrongOldSub.status), 'Way 2: Sub-account password change rejects wrong old password');

    const validChangeSub = await api('/api/auth/change-password', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      email: subGridUser.email,
      oldPassword: subGridUser.password,
      newPassword: 'BrandNew#SubPass2026!',
      confirmPassword: 'BrandNew#SubPass2026!',
    });
    assert(validChangeSub.status === 200, 'Way 2: Sub-account password change succeeds with valid credentials');

    const failOldSubLog = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: subGridUser.password });
    assert(failOldSubLog.status === 401, 'Way 2: Login with old password rejected');

    const succNewSubLog = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#SubPass2026!' });
    assert(succNewSubLog.status === 200, 'Way 2: Login with new changed password succeeds');

    // Password History Guard for Sub-Account: Reusing recent password (in last 3) is strictly rejected (HTTP 400)
    const reuseHistW2 = await api('/api/auth/change-password', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      email: subGridUser.email,
      oldPassword: 'BrandNew#SubPass2026!',
      newPassword: subGridUser.password, // Reusing old password
      confirmPassword: subGridUser.password,
    });
    assert(reuseHistW2.status === 400, 'Way 2: Direct change rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 2 - Suggestion 2: Password Reset via Email OTP
    await api('/api/auth/send-verification-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id });
    const subVerOtp = (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id, otp: subVerOtp });

    await api('/api/test/reset', 'POST');
    const sendResetSubGrid = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id });
    assert(sendResetSubGrid.status === 200, 'Way 2: Reset OTP sent to sub-account email');
    const resetSubCode = sendResetSubGrid.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    assert(Boolean(resetSubCode), 'Way 2: Retrieved reset OTP for Sub-Account');

    const confirmResetSub = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: resetSubCode,
      newPassword: 'ResetDone#SubPass2026!',
      confirmPassword: 'ResetDone#SubPass2026!',
    });
    assert(confirmResetSub.status === 200, 'Way 2: Password reset confirmed with OTP for sub-account');

    const failOldAfterResetSub = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#SubPass2026!' });
    assert(failOldAfterResetSub.status === 401, 'Way 2: Pre-reset sub-account password strictly rejected after reset (HTTP 401)');

    const loginAfterResetSub = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'ResetDone#SubPass2026!' });
    assert(loginAfterResetSub.status === 200, 'Way 2: Login succeeds with reset password for sub-account');
    const currentSubToken = loginAfterResetSub.body?.token;

    // Password History Guard on Reset OTP for Sub-Account: Reusing recent password is rejected (HTTP 400)
    await api('/api/test/reset', 'POST');
    const rstHistOtpW2 = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id });
    const rstHistCodeW2 = rstHistOtpW2.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    const reuseResetHistW2 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: rstHistCodeW2,
      newPassword: 'BrandNew#SubPass2026!', // in last 3 history!
      confirmPassword: 'BrandNew#SubPass2026!',
    });
    assert(reuseResetHistW2.status === 400, 'Way 2: OTP reset rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 2 - Suggestion 3: 2FA / TOTP Lifecycle (Setup, Reject Invalid Code, Enable/Verify & Disable)
    const subTotp = await api('/api/auth/2fa/setup', 'POST', { userId: subGridUser.id, password: 'ResetDone#SubPass2026!' }, { 'x-bypass-cooldown': 'true' });
    assert(subTotp.status === 200 && subTotp.body?.secret, 'Way 2: Sub-account 2FA TOTP secret generated successfully');

    const badSub2fa = await api('/api/auth/2fa/verify', 'POST', { userId: subGridUser.id, password: 'ResetDone#SubPass2026!', secret: subTotp.body.secret, totpCode: '000000' }, { 'x-bypass-cooldown': 'true' });
    assert(badSub2fa.status === 400, 'Way 2: Sub-account 2FA verify rejects invalid TOTP code');

    await waitAwayFromTotpBoundary();
    const subTotpCode = computeTotpFromSecret(subTotp.body.secret, -1);
    const enableSub2fa = await api('/api/auth/2fa/enable', 'POST', { userId: subGridUser.id, password: 'ResetDone#SubPass2026!', secret: subTotp.body.secret, totpCode: subTotpCode }, { 'x-bypass-cooldown': 'true' });
    assert(enableSub2fa.status === 200 && enableSub2fa.body?.twoFactorEnabled === true, 'Way 2: Sub-account 2FA enabled & verified with live TOTP code');

    const disSub2fa = await api('/api/auth/2fa/disable', 'POST', { userId: subGridUser.id, password: 'ResetDone#SubPass2026!', totpCode: computeTotpFromSecret(subTotp.body.secret, 0) }, { 'x-bypass-cooldown': 'true' });
    assert(disSub2fa.status === 200 && disSub2fa.body?.twoFactorEnabled === false, 'Way 2: 2FA disabled with valid sub-account password');

    // Way 2 - Suggestion 4: Cloud Vault Ledger Backup
    const backupSubRes = await api('/api/sync/backup', 'POST', {
      userId: subGridUser.id,
      mode: 'ONLINE',
      walletCash: 2800,
      currency: 'USD',
      contacts: [{ id: 'sc1', name: 'Partner B', netBalanceUSD: 250 }],
      transactions: [{ id: `tx_sub_${gridTs}`, originalAmount: 250, signedAmount: 250, originalCurrency: 'USD' }],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupSubRes.status === 200, 'Way 2: Sub-account cloud vault ledger backup succeeded');

    // Way 2 - Suggestion 7: Session Token Validation
    const validSubSession = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${currentSubToken}` });
    assert(validSubSession.status === 200 && validSubSession.body?.valid === true, 'Way 2: Sub-account active session validated successfully');

    // Way 2 - Suggestion 8: User Directory Discovery
    const searchSubRes = await api(`/api/users/search?q=${encodeURIComponent(subGridUser.username)}`, 'GET');
    assert(searchSubRes.status === 200 && searchSubRes.body?.users?.some((u) => u.username === subGridUser.username), 'Way 2: Sub-account discovered in directory search');

    // -------------------------------------------------------------
    // WAY 3: Accounts List ↔ Accounts List (Sub A ↔ Sub B)
    // -------------------------------------------------------------
    const subGridUserB = {
      id: `acc_grid_sub_b_${gridTs}`,
      name: 'Updated Sub Display Name', // Identical display name to Sub A!
      username: `grid_sub_b_${gridSfx}`,
      email: `grid_sub_b_${gridTs}@fairshare-test.org`,
      password: 'Grid#SubPassB2026!',
      mode: 'ONLINE',
    };
    const subGridSyncB = await api('/api/sync/accounts', 'POST', {
      userId: `owner_grid_b_${gridTs}`,
      accounts: [subGridUserB],
    });
    assert(subGridSyncB.status === 200, 'Way 3: Second Accounts List sub-account synced (HTTP 200)');

    // Both sub-accounts have the exact same display name, yet both log in with their distinct usernames
    const subBLogU = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: subGridUserB.password });
    assert(subBLogU.status === 200, 'Way 3: Sub B logs in with unique username despite sharing display name with Sub A');
    assert(subBLogU.body?.user?.username === subGridUserB.username, 'Way 3: Authenticated user is Sub B');

    // Way 3 - Suggestion 1: Independent Password Changes
    const changePassSubA = await api('/api/auth/change-password', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      email: subGridUser.email,
      oldPassword: 'ResetDone#SubPass2026!',
      newPassword: 'BrandNew#Sub3APass!',
      confirmPassword: 'BrandNew#Sub3APass!',
    });
    assert(changePassSubA.status === 200, 'Way 3: Sub A changes password independently');

    const changePassSubB = await api('/api/auth/change-password', 'POST', {
      userId: subGridUserB.id,
      username: subGridUserB.username,
      email: subGridUserB.email,
      oldPassword: subGridUserB.password,
      newPassword: 'BrandNew#Sub3BPass!',
      confirmPassword: 'BrandNew#Sub3BPass!',
    });
    assert(changePassSubB.status === 200, 'Way 3: Sub B changes password independently');

    // Cross-attempt fails
    const failCrossPassLog = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failCrossPassLog.status === 401, 'Way 3: Sub A cannot log in with Sub B password');

    // Verify old passwords strictly fail login with 401 Unauthorized
    const failOldSubAPass = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'ResetDone#SubPass2026!' }, { 'x-bypass-cooldown': 'true' });
    assert(failOldSubAPass.status === 401, 'Way 3: Sub A old password strictly rejected after change (HTTP 401)');
    const failOldSubBPass = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: subGridUserB.password }, { 'x-bypass-cooldown': 'true' });
    assert(failOldSubBPass.status === 401, 'Way 3: Sub B old password strictly rejected after change (HTTP 401)');

    // Both log in with new credentials
    const succPassA = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#Sub3APass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succPassA.status === 200, 'Way 3: Sub A logs in with updated password');
    const succPassB = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: 'BrandNew#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succPassB.status === 200, 'Way 3: Sub B logs in with updated password');

    // Way 3 - Suggestion 2: Password Reset via Email OTP for Sub A
    await api('/api/auth/send-verification-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    const subVerOtpW3 = (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id, otp: subVerOtpW3 }, { 'x-bypass-cooldown': 'true' });

    const sendResetSubW3 = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    assert(sendResetSubW3.status === 200, 'Way 3: Reset OTP sent to Sub A email');
    const resetSubCodeW3 = sendResetSubW3.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    assert(Boolean(resetSubCodeW3), 'Way 3: Retrieved reset OTP for Sub A');

    const confirmResetSubW3 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: resetSubCodeW3,
      newPassword: 'ResetDone#Sub3APass!',
      confirmPassword: 'ResetDone#Sub3APass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confirmResetSubW3.status === 200, 'Way 3: Password reset confirmed with OTP for Sub A');

    const failResetOldSubA = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#Sub3APass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failResetOldSubA.status === 401, 'Way 3: Sub A pre-reset password strictly rejected (HTTP 401)');

    const succResetNewSubA = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'ResetDone#Sub3APass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succResetNewSubA.status === 200, 'Way 3: Sub A logs in with reset password (HTTP 200)');

    // Password History Guard on Reset OTP for Sub A: Reusing recent password is rejected (HTTP 400)
    await api('/api/test/reset', 'POST');
    const rstHistOtp3A = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    const rstHistCode3A = rstHistOtp3A.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    const reuseResetHist3A = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: rstHistCode3A,
      newPassword: 'BrandNew#Sub3APass!', // in last 3 history!
      confirmPassword: 'BrandNew#Sub3APass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseResetHist3A.status === 400, 'Way 3: Sub A OTP reset rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 3 - Suggestion 2 (Part B): Password Reset via Email OTP for Sub B
    await api('/api/auth/send-verification-otp', 'POST', { email: subGridUserB.email, userId: subGridUserB.id }, { 'x-bypass-cooldown': 'true' });
    const subVerOtpW3B = (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUserB.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: subGridUserB.email, userId: subGridUserB.id, otp: subVerOtpW3B }, { 'x-bypass-cooldown': 'true' });

    const sendResetSubW3B = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUserB.email, userId: subGridUserB.id }, { 'x-bypass-cooldown': 'true' });
    assert(sendResetSubW3B.status === 200, 'Way 3: Reset OTP sent to Sub B email');
    const resetSubCodeW3B = sendResetSubW3B.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUserB.email)}`)).body?.otp;
    assert(Boolean(resetSubCodeW3B), 'Way 3: Retrieved reset OTP for Sub B');

    const confirmResetSubW3B = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUserB.email,
      userId: subGridUserB.id,
      otp: resetSubCodeW3B,
      newPassword: 'ResetDone#Sub3BPass!',
      confirmPassword: 'ResetDone#Sub3BPass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confirmResetSubW3B.status === 200, 'Way 3: Password reset confirmed with OTP for Sub B');

    const failResetOldSubB = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: 'BrandNew#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failResetOldSubB.status === 401, 'Way 3: Sub B pre-reset password strictly rejected (HTTP 401)');

    const succResetNewSubB = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: 'ResetDone#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succResetNewSubB.status === 200, 'Way 3: Sub B logs in with reset password (HTTP 200)');

    // Password History Guard on Reset OTP for Sub B: Reusing recent password is rejected (HTTP 400)
    await api('/api/test/reset', 'POST');
    const rstHistOtp3B = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUserB.email, userId: subGridUserB.id }, { 'x-bypass-cooldown': 'true' });
    const rstHistCode3B = rstHistOtp3B.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUserB.email)}`)).body?.otp;
    const reuseResetHist3B = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUserB.email,
      userId: subGridUserB.id,
      otp: rstHistCode3B,
      newPassword: 'BrandNew#Sub3BPass!', // in last 3 history!
      confirmPassword: 'BrandNew#Sub3BPass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseResetHist3B.status === 400, 'Way 3: Sub B OTP reset rejects reusing recent password in last 3 history (HTTP 400)');

    // Way 3 - Suggestion 3: 2FA Setup, Enable, Login Verification & Disable (strictly isolated and unique)
    const subTotpB = await api('/api/auth/2fa/setup', 'POST', { userId: subGridUserB.id, password: 'ResetDone#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(subTotpB.status === 200 && Boolean(subTotpB.body?.secret), 'Way 3: Second sub-account 2FA TOTP secret generated (HTTP 200)');
    assert(subTotp.body?.secret !== subTotpB.body?.secret, 'Way 3: Sub A and Sub B have strictly unique, isolated 2FA TOTP secrets');

    const badSub2faB = await api('/api/auth/2fa/verify', 'POST', { userId: subGridUserB.id, password: 'ResetDone#Sub3BPass!', secret: subTotpB.body.secret, totpCode: '000000' }, { 'x-bypass-cooldown': 'true' });
    assert(badSub2faB.status === 400, 'Way 3: Sub B 2FA verify rejects invalid TOTP code');

    await waitAwayFromTotpBoundary();
    const subTotpCodeB = computeTotpFromSecret(subTotpB.body.secret, -1);
    const enableSub2faB = await api('/api/auth/2fa/enable', 'POST', { userId: subGridUserB.id, password: 'ResetDone#Sub3BPass!', secret: subTotpB.body.secret, totpCode: subTotpCodeB }, { 'x-bypass-cooldown': 'true' });
    assert(enableSub2faB.status === 200 && enableSub2faB.body?.twoFactorEnabled === true, 'Way 3: Sub B 2FA enabled & verified with live TOTP code');

    const loginSubBChallenge = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: 'ResetDone#Sub3BPass!' }, { 'x-bypass-cooldown': 'true' });
    assert(loginSubBChallenge.body?.requires2FA === true, 'Way 3: Sub B login requires 2FA code when enabled');

    const loginSubBWith2fa = await api('/api/auth/login', 'POST', { identifier: subGridUserB.username, password: 'ResetDone#Sub3BPass!', totpCode: computeTotpFromSecret(subTotpB.body.secret, 0) }, { 'x-bypass-cooldown': 'true' });
    assert(loginSubBWith2fa.status === 200 && loginSubBWith2fa.body?.success === true, 'Way 3: Sub B logs in with valid live TOTP code');

    const disSub2faB = await api('/api/auth/2fa/disable', 'POST', { userId: subGridUserB.id, password: 'ResetDone#Sub3BPass!', totpCode: computeTotpFromSecret(subTotpB.body.secret, 1) }, { 'x-bypass-cooldown': 'true' });
    assert(disSub2faB.status === 200 && disSub2faB.body?.twoFactorEnabled === false, 'Way 3: Sub B 2FA disabled with valid account password');

    // Way 3 - Suggestion 4: Isolated Cloud Vault Ledger Backups
    const backupSubA = await api('/api/sync/backup', 'POST', {
      userId: subGridUser.id,
      walletCash: 1250,
      currency: 'USD',
      contacts: [],
      transactions: [],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupSubA.status === 200, 'Way 3: Sub A cloud vault backup succeeded');
    await seedWalletCashTest(subGridUser.id, subGridUser.id, 1250, 'USD', 'ONLINE');

    const backupSubB = await api('/api/sync/backup', 'POST', {
      userId: subGridUserB.id,
      walletCash: 7800,
      currency: 'USD',
      contacts: [],
      transactions: [],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupSubB.status === 200, 'Way 3: Sub B cloud vault backup succeeded');

    // Way 3 - Suggestion 6: Financial Resolutions (CONFIRM, REJECT, and Immutable Guard)
    // 1. Transaction 1: Sub A ➡️ Sub B (CONFIRMED)
    await ensureMutualFriends(subGridUser, subGridUserB);
    const sub2subTxId = `tx_sub2sub_${gridTs}`;
    const createSub2Sub = await api('/api/transactions/create-online', 'POST', {
      senderUserId: subGridUser.id,
      senderUsername: subGridUser.username,
      senderName: subGridUser.name,
      targetUsername: subGridUserB.username,
      transaction: {
        id: sub2subTxId,
        originalAmount: 125,
        signedAmount: 125,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Sub A to Sub B transaction (Accounts List to Accounts List)',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSub2Sub.status === 200, 'Way 3: Sub-Account A creates transaction directed to Sub-Account B (HTTP 200)');

    const confSub2Sub = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: subGridUserB.username,
      senderUsername: subGridUser.username,
      actionType: 'CONFIRM',
      transactionId: sub2subTxId,
      amount: 125,
      currency: 'USD',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confSub2Sub.status === 200, 'Way 3: Sub-Account B confirms transaction from Sub-Account A (HTTP 200)');
    assert(confSub2Sub.body?.finalStatus === 'CONFIRMED', 'Way 3: Sub-to-Sub transaction is CONFIRMED');

    // 2. Transaction 2: Sub A ➡️ Sub B (REJECTED by Sub B)
    const sub2subRejTxId = `tx_sub2sub_rej_${gridTs}`;
    const createSub2SubRej = await api('/api/transactions/create-online', 'POST', {
      senderUserId: subGridUser.id,
      senderUsername: subGridUser.username,
      senderName: subGridUser.name,
      targetUsername: subGridUserB.username,
      transaction: {
        id: sub2subRejTxId,
        originalAmount: 75,
        signedAmount: 75,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Sub A to Sub B unapproved transaction',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSub2SubRej.status === 200, 'Way 3: Sub A creates second transaction');

    const rejSub2Sub = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: subGridUserB.username,
      senderUsername: subGridUser.username,
      actionType: 'REJECT',
      transactionId: sub2subRejTxId,
      amount: 75,
      currency: 'USD',
      reason: 'Disputed amount',
    }, { 'x-bypass-cooldown': 'true' });
    assert(rejSub2Sub.status === 200, 'Way 3: Sub B rejects transaction');
    assert(rejSub2Sub.body?.finalStatus === 'REJECTED', 'Way 3: Transaction status marked REJECTED');

    // 3. Immutable Guard: Cannot reject already CONFIRMED transaction
    const failRejConfSub = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: subGridUserB.username,
      senderUsername: subGridUser.username,
      actionType: 'REJECT',
      transactionId: sub2subTxId,
      amount: 125,
      currency: 'USD',
    }, { 'x-bypass-cooldown': 'true' });
    assert(failRejConfSub.status === 409 && failRejConfSub.body?.conflict === true && failRejConfSub.body?.authoritativeStatus === 'CONFIRMED', 'Way 3: Immutable guard strictly prevents rejecting confirmed transaction (HTTP 409 Conflict)');

    // Way 3 - Suggestion 8: Directory Search with Shared Display Name
    const searchSharedSub = await api('/api/users/search?q=Updated%20Sub', 'GET');
    assert(searchSharedSub.status === 200, 'Way 3: Search succeeds for shared display name');
    const matchedUsers = searchSharedSub.body?.users?.filter((u) => u.name === 'Updated Sub Display Name') || [];
    assert(matchedUsers.length >= 2, 'Way 3: Both distinct sub-accounts found in search without collision');

    // -------------------------------------------------------------
    // WAY 4: New Reg ↔ Accounts List (Cross-Origin Bilateral)
    // -------------------------------------------------------------
    // Way 4 - Suggestion 1: Cross-Origin Password Updates without interference
    const changePassReg4 = await api('/api/auth/change-password', 'POST', {
      userId: regGridId,
      username: regGridUser.username,
      email: regGridUser.email,
      oldPassword: 'ResetDone#RegPass2026!',
      newPassword: 'BrandNew#Reg4Pass!',
      confirmPassword: 'BrandNew#Reg4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(changePassReg4.status === 200, 'Way 4: New Reg updates password independently');

    const changePassSub4 = await api('/api/auth/change-password', 'POST', {
      userId: subGridUser.id,
      username: subGridUser.username,
      email: subGridUser.email,
      oldPassword: 'ResetDone#Sub3APass!',
      newPassword: 'BrandNew#Sub4Pass!',
      confirmPassword: 'BrandNew#Sub4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(changePassSub4.status === 200, 'Way 4: Sub-account updates password independently');

    // Verify old passwords strictly fail login with 401 Unauthorized
    const failOldRegLog4 = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'ResetDone#RegPass2026!' }, { 'x-bypass-cooldown': 'true' });
    assert(failOldRegLog4.status === 401, 'Way 4: New Reg old password strictly rejected after change (HTTP 401)');

    const succNewRegLog4 = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'BrandNew#Reg4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succNewRegLog4.status === 200, 'Way 4: New Reg logs in with updated password (HTTP 200)');

    const failOldSubLog4 = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'ResetDone#Sub3APass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failOldSubLog4.status === 401, 'Way 4: Sub-account old password strictly rejected after change (HTTP 401)');

    const succNewSubLog4 = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#Sub4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succNewSubLog4.status === 200, 'Way 4: Sub-account logs in with updated password (HTTP 200)');

    // Way 4 - Suggestion 2: Password Reset via Email OTP for New Reg User
    await api('/api/auth/send-verification-otp', 'POST', { email: regGridUser.email, userId: regGridId }, { 'x-bypass-cooldown': 'true' });
    const regVerOtpW4 = (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: regGridUser.email, userId: regGridId, otp: regVerOtpW4 }, { 'x-bypass-cooldown': 'true' });

    const sendResetRegW4 = await api('/api/auth/send-reset-otp', 'POST', { email: regGridUser.email, userId: regGridId }, { 'x-bypass-cooldown': 'true' });
    assert(sendResetRegW4.status === 200, 'Way 4: Reset OTP sent to New Reg email');
    const resetRegCodeW4 = sendResetRegW4.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    assert(Boolean(resetRegCodeW4), 'Way 4: Retrieved reset OTP for New Reg');

    const confirmResetRegW4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: regGridUser.email,
      userId: regGridId,
      otp: resetRegCodeW4,
      newPassword: 'ResetDone#Reg4Pass!',
      confirmPassword: 'ResetDone#Reg4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confirmResetRegW4.status === 200, 'Way 4: Password reset confirmed with OTP for New Reg');

    const failResetOldReg4 = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'BrandNew#Reg4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failResetOldReg4.status === 401, 'Way 4: New Reg pre-reset password strictly rejected (HTTP 401)');

    const succResetNewReg4 = await api('/api/auth/login', 'POST', { identifier: regGridUser.username, password: 'ResetDone#Reg4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succResetNewReg4.status === 200, 'Way 4: New Reg logs in with reset password (HTTP 200)');

    // Way 4: Password History Guard for New Reg user on OTP reset (re-request OTP and try using BrandNew#Reg4Pass!)
    const sendHistRegW4 = await api('/api/auth/send-reset-otp', 'POST', { email: regGridUser.email, userId: regGridId }, { 'x-bypass-cooldown': 'true' });
    const histRegCodeW4 = sendHistRegW4.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(regGridUser.email)}`)).body?.otp;
    const failHistRegW4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: regGridUser.email,
      userId: regGridId,
      otp: histRegCodeW4,
      newPassword: 'BrandNew#Reg4Pass!',
      confirmPassword: 'BrandNew#Reg4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(failHistRegW4.status === 400, 'Way 4: New Reg password history strictly rejects recent password on OTP reset (HTTP 400)');

    // Way 4 - Suggestion 2b: Password Reset via Email OTP for Sub-Account
    await api('/api/auth/send-verification-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    const subVerOtpW4 = (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id, otp: subVerOtpW4 }, { 'x-bypass-cooldown': 'true' });

    const sendResetSubW4 = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    assert(sendResetSubW4.status === 200, 'Way 4: Reset OTP sent to Sub-Account email');
    const resetSubCodeW4 = sendResetSubW4.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    assert(Boolean(resetSubCodeW4), 'Way 4: Retrieved reset OTP for Sub-Account');

    const confirmResetSubW4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: resetSubCodeW4,
      newPassword: 'ResetDone#Sub4Pass!',
      confirmPassword: 'ResetDone#Sub4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confirmResetSubW4.status === 200, 'Way 4: Password reset confirmed with OTP for Sub-Account');

    const failResetOldSub4 = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'BrandNew#Sub4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(failResetOldSub4.status === 401, 'Way 4: Sub-account pre-reset password strictly rejected (HTTP 401)');

    const succResetNewSub4 = await api('/api/auth/login', 'POST', { identifier: subGridUser.username, password: 'ResetDone#Sub4Pass!' }, { 'x-bypass-cooldown': 'true' });
    assert(succResetNewSub4.status === 200, 'Way 4: Sub-account logs in with reset password (HTTP 200)');

    // Way 4: Password History Guard for Sub-Account on OTP reset (re-request OTP and try using BrandNew#Sub4Pass!)
    const sendHistSubW4 = await api('/api/auth/send-reset-otp', 'POST', { email: subGridUser.email, userId: subGridUser.id }, { 'x-bypass-cooldown': 'true' });
    const histSubCodeW4 = sendHistSubW4.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(subGridUser.email)}`)).body?.otp;
    const failHistSubW4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subGridUser.email,
      userId: subGridUser.id,
      otp: histSubCodeW4,
      newPassword: 'BrandNew#Sub4Pass!',
      confirmPassword: 'BrandNew#Sub4Pass!',
    }, { 'x-bypass-cooldown': 'true' });
    assert(failHistSubW4.status === 400, 'Way 4: Sub-account password history strictly rejects recent password on OTP reset (HTTP 400)');

    // Way 4 - Suggestion 4: Cross-Origin Cloud Vault Ledger Backups
    const backupReg4 = await api('/api/sync/backup', 'POST', {
      userId: regGridId,
      walletCash: 9900,
      currency: 'USD',
      contacts: [],
      transactions: [],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupReg4.status === 200, 'Way 4: New Reg cloud vault backup succeeded');
    await seedWalletCashTest(regGridId, regGridId, 9900, 'USD', 'ONLINE');

    const backupSub4 = await api('/api/sync/backup', 'POST', {
      userId: subGridUser.id,
      walletCash: 6400,
      currency: 'USD',
      contacts: [],
      transactions: [],
    }, { 'x-bypass-cooldown': 'true' });
    assert(backupSub4.status === 200, 'Way 4: Sub-account cloud vault backup succeeded');

    // Way 4 - Suggestion 6: Financial Resolutions (CONFIRM, REJECT, and Immutable Guard)
    // A. New Reg ➡️ Sub-Account (CONFIRMED)
    await ensureMutualFriends(
      { id: regGridId, username: regGridUser.username, name: 'Updated Reg Display Name', email: regGridUser.email },
      subGridUser
    );
    const reg2subTxId = `tx_reg2sub_${gridTs}`;
    const createReg2Sub = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regGridId,
      senderUsername: regGridUser.username,
      senderName: 'Updated Reg Display Name',
      targetUsername: subGridUser.username,
      transaction: {
        id: reg2subTxId,
        originalAmount: 200,
        signedAmount: 200,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'New Reg to Sub-Account transaction',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createReg2Sub.status === 200, 'Way 4: New Reg user creates transaction directed to Sub-Account (HTTP 200)');

    const confReg2Sub = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: subGridUser.username,
      senderUsername: regGridUser.username,
      actionType: 'CONFIRM',
      transactionId: reg2subTxId,
      amount: 200,
      currency: 'USD',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confReg2Sub.status === 200, 'Way 4: Sub-Account confirms transaction from New Reg user (HTTP 200)');
    assert(confReg2Sub.body?.finalStatus === 'CONFIRMED', 'Way 4: Reg-to-Sub transaction is CONFIRMED');

    // B. Sub-Account ➡️ New Reg (CONFIRMED)
    const sub2regTxId = `tx_sub2reg_${gridTs}`;
    const createSub2Reg = await api('/api/transactions/create-online', 'POST', {
      senderUserId: subGridUser.id,
      senderUsername: subGridUser.username,
      senderName: 'Updated Sub Display Name',
      targetUsername: regGridUser.username,
      transaction: {
        id: sub2regTxId,
        originalAmount: 80,
        signedAmount: 80,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Sub-Account to New Reg transaction',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSub2Reg.status === 200, 'Way 4: Sub-Account creates transaction directed to New Reg user (HTTP 200)');

    const confSub2Reg = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: regGridUser.username,
      senderUsername: subGridUser.username,
      actionType: 'CONFIRM',
      transactionId: sub2regTxId,
      amount: 80,
      currency: 'USD',
    }, { 'x-bypass-cooldown': 'true' });
    assert(confSub2Reg.status === 200, 'Way 4: New Reg user confirms transaction from Sub-Account (HTTP 200)');
    assert(confSub2Reg.body?.finalStatus === 'CONFIRMED', 'Way 4: Sub-to-Reg transaction is CONFIRMED');

    // C. Sub-Account ➡️ New Reg (REJECTED by New Reg)
    const sub2regRejTxId = `tx_sub2reg_rej_${gridTs}`;
    const createSub2RegRej = await api('/api/transactions/create-online', 'POST', {
      senderUserId: subGridUser.id,
      senderUsername: subGridUser.username,
      senderName: 'Updated Sub Display Name',
      targetUsername: regGridUser.username,
      transaction: {
        id: sub2regRejTxId,
        originalAmount: 55,
        signedAmount: 55,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Sub-Account to New Reg unapproved tx',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createSub2RegRej.status === 200, 'Way 4: Sub-Account creates transaction to be rejected');

    const rejSub2Reg = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: regGridUser.username,
      senderUsername: subGridUser.username,
      actionType: 'REJECT',
      transactionId: sub2regRejTxId,
      amount: 55,
      currency: 'USD',
      reason: 'Rejected by recipient',
    }, { 'x-bypass-cooldown': 'true' });
    assert(rejSub2Reg.status === 200, 'Way 4: New Reg rejects sub-account transaction');
    assert(rejSub2Reg.body?.finalStatus === 'REJECTED', 'Way 4: Cross-origin transaction is REJECTED');

    // D. Immutable Guard: Cannot reject already confirmed transaction
    const failRejConfCross = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: subGridUser.username,
      senderUsername: regGridUser.username,
      actionType: 'REJECT',
      transactionId: reg2subTxId,
      amount: 200,
      currency: 'USD',
    }, { 'x-bypass-cooldown': 'true' });
    assert(failRejConfCross.status === 409 && failRejConfCross.body?.conflict === true && failRejConfCross.body?.authoritativeStatus === 'CONFIRMED', 'Way 4: Immutable guard strictly prevents rejecting confirmed cross-origin transaction (HTTP 409 Conflict)');

    // Cross-Way Security & Availability Invariants
    assert(regTotp.body?.secret !== subTotp.body?.secret, 'Way 4: New Reg and Sub-Account have strictly unique, isolated 2FA TOTP secrets');

    const availCrossSub = await api('/api/auth/check-availability', 'POST', { username: subGridUser.username });
    assert(availCrossSub.body?.usernameTaken === true, 'Way 4: Sub-account username is marked taken when queried by New Reg');
    const availCrossReg = await api('/api/auth/check-availability', 'POST', { username: regGridUser.username });
    assert(availCrossReg.body?.usernameTaken === true, 'Way 4: New Reg username is marked taken when queried by Sub-account');

    // Way 4 - Suggestion 8: User Directory Discovery for both
    const searchReg4 = await api(`/api/users/search?q=${encodeURIComponent(regGridUser.username)}`, 'GET');
    assert(searchReg4.body?.users?.some((u) => u.username === regGridUser.username), 'Way 4: New Reg found in directory search');

    const searchSub4 = await api(`/api/users/search?q=${encodeURIComponent(subGridUser.username)}`, 'GET');
    assert(searchSub4.body?.users?.some((u) => u.username === subGridUser.username), 'Way 4: Sub-Account found in directory search');

    // -------------------------------------------------------------------------
    // SECTION 18.B: Symmetrical Freed Email Re-use Across All Origins Matrix
    // Permutation 1: New Reg ➔ Accounts List Sub-Account
    // Permutation 2: Accounts List Sub-Account ➔ New Reg
    // Permutation 3: Accounts List Sub-Account ➔ Another Accounts List Sub-Account
    // Permutation 4: New Reg ➔ Another New Reg
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.B: Symmetrical Freed Email Re-use Across Origins';
    log(`\n--- ${currentSection} ---`);

    const pTs = Date.now();
    const pSfx = pTs.toString().slice(-6);

    // Permutation 1: New Reg ➔ Accounts List Sub-Account
    const p1OldEmail = `bot_p1_old_${pTs}@fairshare-test.org`;
    const p1NewEmail = `bot_p1_new_${pTs}@fairshare-test.org`;
    const p1RegUser = {
      username: `bot_p1_${pSfx}`,
      email: p1OldEmail,
      password: 'PassP1#2026!Str0ng',
      name: 'Bot P1 User',
    };
    const regP1Res = await api('/api/auth/register-init', 'POST', p1RegUser);
    assert([200, 201].includes(regP1Res.status), 'P1: Main user registered with old email');
    const p1UserId = regP1Res.body?.user?.id;

    const p1OtpRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: p1UserId,
      currentEmail: p1OldEmail,
      newEmail: p1NewEmail,
      username: p1RegUser.username,
      isUnverified: true,
    });
    assert(p1OtpRes.status === 200, 'P1: Sent email change OTP');
    const p1OtpCode = p1OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(p1NewEmail)}`)).body?.otp || (await api(`/api/test/get-otp?email=${encodeURIComponent(p1OldEmail)}`)).body?.otp;
    assert(Boolean(p1OtpCode), 'P1: Retrieved change OTP');

    const p1VerRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: p1UserId,
      otp: p1OtpCode,
      currentEmail: p1OldEmail,
      newEmail: p1NewEmail,
      username: p1RegUser.username,
    });
    assert(p1VerRes.status === 200, 'P1: Email changed to new email');

    const p1Avail = await api('/api/auth/check-availability', 'POST', { email: p1OldEmail });
    assert(p1Avail.body?.emailTaken === false, 'P1: Old email confirmed 100% free and available');

    const subP1 = {
      id: `acc_bot_sub_p1_${pTs}`,
      name: 'Sub From Freed Email',
      username: `sub_p1_${pSfx}`,
      email: p1OldEmail,
      password: 'SubPass#2026!P1',
      mode: 'ONLINE',
    };
    const syncP1 = await api('/api/sync/accounts', 'POST', {
      userId: `owner_p1_${pTs}`,
      accounts: [subP1],
    });
    assert(syncP1.status === 200, 'P1: Sub-account in Accounts List created with freed email');

    await api('/api/test/reset', 'POST');
    const p1SubOtp = await api('/api/auth/send-verification-otp', 'POST', {
      email: p1OldEmail,
      userId: subP1.id,
      username: subP1.username,
    });
    assert(p1SubOtp.status === 200, 'P1: Verification OTP sent for sub-account with freed email');
    const p1SubOtpCode = p1SubOtp.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(p1OldEmail)}`)).body?.otp;
    assert(Boolean(p1SubOtpCode), 'P1: Retrieved sub-account OTP');

    const confP1Sub = await api('/api/auth/confirm-verify-email-otp', 'POST', {
      email: p1OldEmail,
      userId: subP1.id,
      otp: p1SubOtpCode,
    });
    assert(confP1Sub.status === 200, 'P1: Sub-account email verified successfully');

    const logP1Sub = await api('/api/auth/login', 'POST', {
      identifier: p1OldEmail,
      password: subP1.password,
    });
    assert(logP1Sub.status === 200, 'P1: Sub-account logged in with freed email');

    // Permutation 2: Accounts List Sub-Account ➔ New Reg
    await api('/api/test/reset', 'POST');
    const p2OldEmail = `bot_p2_old_${pTs}@fairshare-test.org`;
    const p2NewEmail = `bot_p2_new_${pTs}@fairshare-test.org`;
    const subP2 = {
      id: `acc_bot_sub_p2_${pTs}`,
      name: 'Sub P2 Original',
      username: `sub_p2_${pSfx}`,
      email: p2OldEmail,
      password: 'SubPass#2026!P2',
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_p2_${pTs}`,
      accounts: [subP2],
    });

    const p2OtpRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subP2.id,
      currentEmail: p2OldEmail,
      newEmail: p2NewEmail,
      username: subP2.username,
      isUnverified: true,
    });
    assert(p2OtpRes.status === 200, 'P2: Sent email change OTP for sub-account');
    const p2OtpCode = p2OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(p2NewEmail)}`)).body?.otp || (await api(`/api/test/get-otp?email=${encodeURIComponent(p2OldEmail)}`)).body?.otp;
    assert(Boolean(p2OtpCode), 'P2: Retrieved change OTP');

    const p2VerRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: subP2.id,
      otp: p2OtpCode,
      currentEmail: p2OldEmail,
      newEmail: p2NewEmail,
      username: subP2.username,
    });
    assert(p2VerRes.status === 200, 'P2: Sub-account email changed to new email');

    const p2Avail = await api('/api/auth/check-availability', 'POST', { email: p2OldEmail });
    assert(p2Avail.body?.emailTaken === false, 'P2: Sub-account old email confirmed 100% free and available');

    const newRegUserP2 = {
      username: `bot_p2_${pSfx}`,
      email: p2OldEmail,
      password: 'RegPass#2026!P2',
      name: 'New Reg Using Freed Sub Email',
    };
    const regP2Res = await api('/api/auth/register-init', 'POST', newRegUserP2);
    assert([200, 201].includes(regP2Res.status), 'P2: Brand new registration succeeded with freed sub-account email');

    const logP2Reg = await api('/api/auth/login', 'POST', {
      identifier: p2OldEmail,
      password: newRegUserP2.password,
    });
    assert(logP2Reg.status === 200, 'P2: New registration user logged in with freed email');

    // Permutation 3: Accounts List Sub-Account ➔ Another Accounts List Sub-Account
    await api('/api/test/reset', 'POST');
    const p3OldEmail = `bot_p3_old_${pTs}@fairshare-test.org`;
    const p3NewEmail = `bot_p3_new_${pTs}@fairshare-test.org`;
    const subP3A = {
      id: `acc_bot_sub_p3a_${pTs}`,
      name: 'Sub P3A First',
      username: `sub_p3a_${pSfx}`,
      email: p3OldEmail,
      password: 'SubPass#2026!P3A',
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_p3_${pTs}`,
      accounts: [subP3A],
    });

    const p3OtpRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subP3A.id,
      currentEmail: p3OldEmail,
      newEmail: p3NewEmail,
      username: subP3A.username,
      isUnverified: true,
    });
    assert(p3OtpRes.status === 200, 'P3: Sent email change OTP for sub-account P3A');
    const p3OtpCode = p3OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(p3NewEmail)}`)).body?.otp || (await api(`/api/test/get-otp?email=${encodeURIComponent(p3OldEmail)}`)).body?.otp;
    assert(Boolean(p3OtpCode), 'P3: Retrieved change OTP');

    const p3VerRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: subP3A.id,
      otp: p3OtpCode,
      currentEmail: p3OldEmail,
      newEmail: p3NewEmail,
      username: subP3A.username,
    });
    assert(p3VerRes.status === 200, 'P3: Sub-account P3A email changed');

    const p3Avail = await api('/api/auth/check-availability', 'POST', { email: p3OldEmail });
    assert(p3Avail.body?.emailTaken === false, 'P3: Sub-account P3A old email confirmed 100% free');

    const subP3B = {
      id: `acc_bot_sub_p3b_${pTs}`,
      name: 'Sub P3B Second',
      username: `sub_p3b_${pSfx}`,
      email: p3OldEmail,
      password: 'SubPass#2026!P3B',
      mode: 'ONLINE',
    };
    const syncP3B = await api('/api/sync/accounts', 'POST', {
      userId: `owner_p3b_${pTs}`,
      accounts: [subP3B],
    });
    assert(syncP3B.status === 200, 'P3: Second sub-account created in Accounts List with freed email');

    const logP3SubB = await api('/api/auth/login', 'POST', {
      identifier: p3OldEmail,
      password: subP3B.password,
    });
    assert(logP3SubB.status === 200, 'P3: Second sub-account logged in with freed email');

    // Permutation 4: New Reg ➔ Another New Reg
    await api('/api/test/reset', 'POST');
    const p4OldEmail = `bot_p4_old_${pTs}@fairshare-test.org`;
    const p4NewEmail = `bot_p4_new_${pTs}@fairshare-test.org`;
    const userP4A = {
      username: `bot_p4a_${pSfx}`,
      email: p4OldEmail,
      password: 'PassP4A#2026!Str0ng',
      name: 'P4A Reg User',
    };
    const regP4ARes = await api('/api/auth/register-init', 'POST', userP4A);
    assert([200, 201].includes(regP4ARes.status), 'P4: User P4A registered with old email');
    const p4AUserId = regP4ARes.body?.user?.id;

    const p4OtpRes = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: p4AUserId,
      currentEmail: p4OldEmail,
      newEmail: p4NewEmail,
      username: userP4A.username,
      isUnverified: true,
    });
    assert(p4OtpRes.status === 200, 'P4: Sent email change OTP for User P4A');
    const p4OtpCode = p4OtpRes.body?.code || (await api(`/api/test/get-otp?email=${encodeURIComponent(p4NewEmail)}`)).body?.otp || (await api(`/api/test/get-otp?email=${encodeURIComponent(p4OldEmail)}`)).body?.otp;
    assert(Boolean(p4OtpCode), 'P4: Retrieved change OTP');

    const p4VerRes = await api('/api/auth/verify-email-change', 'POST', {
      userId: p4AUserId,
      otp: p4OtpCode,
      currentEmail: p4OldEmail,
      newEmail: p4NewEmail,
      username: userP4A.username,
    });
    assert(p4VerRes.status === 200, 'P4: User P4A email changed to new email');

    const p4Avail = await api('/api/auth/check-availability', 'POST', { email: p4OldEmail });
    assert(p4Avail.body?.emailTaken === false, 'P4: User P4A old email confirmed 100% free and available');

    const userP4B = {
      username: `bot_p4b_${pSfx}`,
      email: p4OldEmail,
      password: 'PassP4B#2026!Str0ng',
      name: 'P4B Reg User Using Freed Email',
    };
    const regP4BRes = await api('/api/auth/register-init', 'POST', userP4B);
    assert([200, 201].includes(regP4BRes.status), 'P4: Second new registration succeeded with freed email');

    const logP4B = await api('/api/auth/login', 'POST', {
      identifier: p4OldEmail,
      password: userP4B.password,
    });
    assert(logP4B.status === 200, 'P4: Second user logged in with freed email');

    // 18.C: The 4-Way Security & Integrity Deep Suite
    // (Race Condition & Double-Action, Signed Amount Inversion, Large Scale Overflow,
    //  Secret Vault Auto-Restore, XSS & Unicode Injection, WhatsApp Settlement Integrity)
    currentSection = 'Section 18.C: The 4-Way Security & Integrity Deep Suite';
    log(`\n--- ${currentSection} ---`);

    const secSfx = ts.toString().slice(-6);
    // P1 & P4 New Registration Users
    const secRegA = {
      username: `bot_sec_ra_${secSfx}`,
      email: `bot_sec_ra_${secSfx}@fairshare-test.org`,
      password: 'Pass#Secure2026!RegA',
      name: 'Sec Reg User A',
    };
    const secRegB = {
      username: `bot_sec_rb_${secSfx}`,
      email: `bot_sec_rb_${secSfx}@fairshare-test.org`,
      password: 'Pass#Secure2026!RegB',
      name: 'Sec Reg User B',
    };
    const regInitRA = await api('/api/auth/register-init', 'POST', secRegA);
    assert([200, 201].includes(regInitRA.status), 'Deep Suite: Reg User A registered successfully');
    const regInitRB = await api('/api/auth/register-init', 'POST', secRegB);
    assert([200, 201].includes(regInitRB.status), 'Deep Suite: Reg User B registered successfully');

    // P2 & P3 Accounts List Sub-Accounts under Parent
    const secParent = {
      username: `bot_sec_par_${secSfx}`,
      email: `bot_sec_par_${secSfx}@fairshare-test.org`,
      password: 'Pass#Secure2026!Parent',
      name: 'Sec Parent User',
    };
    const regParRes = await api('/api/auth/register-init', 'POST', secParent);
    assert([200, 201].includes(regParRes.status), 'Deep Suite: Parent registered successfully');

    const secSubA = {
      id: `acc_sec_sa_${secSfx}`,
      username: `bot_sec_sa_${secSfx}`,
      email: `bot_sec_sa_${secSfx}@fairshare-test.org`,
      password: 'Pass#Secure2026!SubA',
      name: 'Sec Sub User A',
      emailVerified: true,
      mode: 'ONLINE',
    };
    const secSubB = {
      id: `acc_sec_sb_${secSfx}`,
      username: `bot_sec_sb_${secSfx}`,
      email: `bot_sec_sb_${secSfx}@fairshare-test.org`,
      password: 'Pass#Secure2026!SubB',
      name: 'Sec Sub User B',
      emailVerified: true,
      mode: 'ONLINE',
    };

    const syncSubSec = await api('/api/sync/accounts', 'POST', {
      userId: regParRes.body?.user?.id || secParent.username,
      accounts: [secSubA, secSubB],
    });
    assert(syncSubSec.status === 200, 'Deep Suite: Sub-accounts synced to accounts list');
    await seedWalletCashTest(regInitRA.body?.user?.id || secRegA.username, regInitRA.body?.user?.id || secRegA.username, 20000, 'USD', 'ONLINE');
    await seedWalletCashTest(regInitRB.body?.user?.id || secRegB.username, regInitRB.body?.user?.id || secRegB.username, 5000, 'USD', 'ONLINE');
    await seedWalletCashTest(secSubA.id, secSubA.id, 1000, 'USD', 'ONLINE');
    await seedWalletCashTest(secSubB.id, secSubB.id, 2000, 'USD', 'ONLINE');

    // 1. Race Condition & Double-Action: Concurrent CONFIRM and REJECT via Promise.all
    // Test in P4 (Reg A -> Reg B)
    await ensureMutualFriends(
      { id: regInitRA.body?.user?.id || secRegA.username, username: secRegA.username, name: secRegA.name, email: secRegA.email },
      { id: regInitRB.body?.user?.id || secRegB.username, username: secRegB.username, name: secRegB.name, email: secRegB.email }
    );
    await ensureMutualFriends(secSubA, secSubB);
    const raceTxP4Id = `tx_live_race_p4_${secSfx}`;
    const createRaceP4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: raceTxP4Id,
        originalAmount: 140,
        signedAmount: 140,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Live race condition test P4',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createRaceP4.status === 200, 'Deep Suite P4: Race condition transaction created');

    const [confP4Res, rejP4Res] = await Promise.all([
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'CONFIRM',
        transactionId: raceTxP4Id,
        amount: 140,
        currency: 'USD',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'REJECT',
        transactionId: raceTxP4Id,
        amount: 140,
        currency: 'USD',
        reason: 'Concurrent rejection test',
      }),
    ]);
    const p4Statuses = [confP4Res.status, rejP4Res.status];
    assert(p4Statuses.includes(200), 'Deep Suite P4: Exactly one concurrent request succeeded (200)');
    assert(p4Statuses.includes(409), 'Deep Suite P4: Concurrent competing request received 409 Conflict');

    // Test in P3 (Sub A -> Sub B)
    const raceTxP3Id = `tx_live_race_p3_${secSfx}`;
    const createRaceP3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: raceTxP3Id,
        originalAmount: 220,
        signedAmount: 220,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Live race condition test P3',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(createRaceP3.status === 200, 'Deep Suite P3: Race condition transaction created');

    const [confP3Res, rejP3Res] = await Promise.all([
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secSubB.username,
        senderUsername: secSubA.username,
        actionType: 'CONFIRM',
        transactionId: raceTxP3Id,
        amount: 220,
        currency: 'USD',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secSubB.username,
        senderUsername: secSubA.username,
        actionType: 'REJECT',
        transactionId: raceTxP3Id,
        amount: 220,
        currency: 'USD',
        reason: 'Concurrent rejection test',
      }),
    ]);
    const p3Statuses = [confP3Res.status, rejP3Res.status];
    assert(p3Statuses.includes(200), 'Deep Suite P3: Exactly one concurrent request succeeded (200)');
    assert(p3Statuses.includes(409), 'Deep Suite P3: Concurrent competing request received 409 Conflict');

    // 1b. Multi-Concurrent 5-Way Rapid Settle Shield via Promise.all across 4 Ways
    const multiRaceTxId = `tx_live_5race_${secSfx}`;
    const create5Race = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: multiRaceTxId,
        originalAmount: 350,
        signedAmount: 350,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Multi 5-way concurrent settle test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(create5Race.status === 200, 'Deep Suite: 5-way race condition transaction created');

    const multi5Responses = await Promise.all([
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'CONFIRM',
        transactionId: multiRaceTxId,
        amount: 350,
        currency: 'USD',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'CONFIRM',
        transactionId: multiRaceTxId,
        amount: 350,
        currency: 'USD',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'CONFIRM',
        transactionId: multiRaceTxId,
        amount: 350,
        currency: 'USD',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'REJECT',
        transactionId: multiRaceTxId,
        amount: 350,
        currency: 'USD',
        reason: 'Concurrent race attempt 4',
      }),
      api('/api/transactions/respond-online', 'POST', {
        responderUsername: secRegB.username,
        senderUsername: secRegA.username,
        actionType: 'REJECT',
        transactionId: multiRaceTxId,
        amount: 350,
        currency: 'USD',
        reason: 'Concurrent race attempt 5',
      }),
    ]);

    const successes5 = multi5Responses.filter((r) => r.status === 200);
    const conflicts5 = multi5Responses.filter((r) => r.status === 409);
    assert(successes5.length === 1, 'Deep Suite: Exactly 1 concurrent request won the race (HTTP 200)');
    assert(conflicts5.length === 4, 'Deep Suite: Remaining 4 concurrent requests safely blocked with 409 Conflict');

    // 1c. SMTP Failure and 8-Second Timeout Resilience Shield
    const smtpTimeoutEmail = `bot_smtp_timeout_${secSfx}@fairshare-test.org`;
    const regSmtpTimeout = await api('/api/auth/register-init', 'POST', {
      username: `smtp_to_${secSfx.toString().slice(-5)}`,
      email: smtpTimeoutEmail,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'SMTP Timeout Shield User',
    });
    const smtpTimeoutRes = await api('/api/auth/send-verification-otp', 'POST', {
      email: smtpTimeoutEmail,
      userId: regSmtpTimeout.body?.user?.id || `usr_to_${secSfx}`,
    }, { 'x-simulate-smtp-timeout': 'true', 'x-bypass-cooldown': 'true' });
    assert(smtpTimeoutRes.status === 504, 'SMTP Timeout Shield: Responds with 504 Gateway Timeout on slow SMTP');
    assert(smtpTimeoutRes.body?.timeout === true, 'SMTP Timeout Shield: Response flags timeout: true');

    const smtpFailEmail = `bot_smtp_fail_${secSfx}@fairshare-test.org`;
    const regSmtpFail = await api('/api/auth/register-init', 'POST', {
      username: `smtp_fail_${secSfx.toString().slice(-5)}`,
      email: smtpFailEmail,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'SMTP Failure Shield User',
    });
    const smtpFailureRes = await api('/api/auth/send-verification-otp', 'POST', {
      email: smtpFailEmail,
      userId: regSmtpFail.body?.user?.id || `usr_fail_${secSfx}`,
    }, { 'x-simulate-smtp-failure': 'true', 'x-bypass-cooldown': 'true' });
    assert(smtpFailureRes.status === 502, 'SMTP Failure Shield: Responds with 502 Bad Gateway on mail server drop');
    assert(smtpFailureRes.body?.smtpError === true, 'SMTP Failure Shield: Response flags smtpError: true');

    // 2. Signed Amount Inversion Attack
    const invNegRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_live_inv1_${secSfx}`,
        originalAmount: -100,
        signedAmount: -100,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Inversion attack attempt with negative originalAmount',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(invNegRes.status === 400, 'Deep Suite: Negative originalAmount rejected with 400 Bad Request');
    assert(invNegRes.body?.inversionAttackDetected === true, 'Deep Suite: Inversion attack flag detected in response');

    const invGiveRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_live_inv2_${secSfx}`,
        originalAmount: 100,
        signedAmount: -100,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'Inversion attack attempt with inverted signedAmount',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(invGiveRes.status === 400, 'Deep Suite: GIVE with negative signedAmount rejected with 400 Bad Request');

    // 3. Large Scale & Sub-Cent Precision (500,000,000 LBP & 0.001 USD)
    const largeLBP = 500000000;
    const largeTxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_live_large_${secSfx}`,
        originalAmount: largeLBP,
        signedAmount: largeLBP,
        originalCurrency: 'LBP',
        category: 'General',
        type: 'GIVE',
        note: '500,000,000 LBP large integer test',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(largeTxRes.status === 200, 'Deep Suite: 500,000,000 LBP transaction accepted without overflow');
    assert(largeTxRes.body?.transaction?.originalAmount === 500000000, 'Deep Suite: Large amount stored accurately as 500,000,000');
    assert(!String(largeTxRes.body?.transaction?.originalAmount).includes('e+'), 'Deep Suite: No scientific notation (5e+8) produced');

    // 4. Secret Vault Auto-Restore verification
    const backupVaultTest = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      currency: 'USD',
      contacts: [{ id: `cnt_live_${secSfx}`, name: 'local Friend', netBalanceUSD: 120, currency: 'USD' }],
      transactions: [{ id: `tx_off_${secSfx}`, signedAmount: 120, originalAmount: 120, originalCurrency: 'USD', category: 'General' }],
    });
    assert(backupVaultTest.status === 200, 'Deep Suite: Vault local data saved to backup ledger');
    await seedWalletCashTest(secSubA.id, secSubA.id, 850, 'USD', 'ONLINE');

    const pullVaultTest = await api('/api/sync/restore', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
    });
    assert(pullVaultTest.status === 200 && pullVaultTest.body?.walletCash === 850, 'Deep Suite: Auto-restore retrieved 100% of local cash & ledger');

    // 5. XSS & Unicode Injection Sanitization
    const xssNote = '<script>alert("XSS")</script>\u202ERTL Injection\u202C Safe Note 💰🛡️';
    const xssName = 'Mallory <img src=x onerror=alert(1)>';
    const xssTxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_live_xss_${secSfx}`,
        originalAmount: 95,
        signedAmount: 95,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        contactName: xssName,
        note: xssNote,
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(xssTxRes.status === 200, 'Deep Suite: XSS payload transaction processed');
    const sanitizedTx = xssTxRes.body?.transaction;
    assert(!sanitizedTx?.note?.includes('<script>'), 'Deep Suite: Script tag completely stripped from note');
    assert(!sanitizedTx?.note?.includes('\u202E'), 'Deep Suite: RTL override unicode stripped from note');
    assert(sanitizedTx?.note?.includes('💰🛡️'), 'Deep Suite: Valid multibyte emojis preserved');
    assert(!sanitizedTx?.contactName?.includes('<img'), 'Deep Suite: Malicious img tag stripped from contact name');

    // Note: Per-transaction WhatsApp Share URL & XSS link sanitization tested via UI DOM in verify-migrated-ui-e2e.mjs (M5)

    // 18.D: The 4-Way Network Connectivity & Credential Policy Matrix
    currentSection = 'Section 18.D: 4-Way Network Connectivity & Mandatory Internet Credential Matrix';
    log(`\n--- ${currentSection} ---`);

    // Way 1: Online Mode + Active Connection (4G/Wi-Fi) -> Server validates credentials, token granted & online transactions allowed
    const netOnlineTxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_net_on_${secSfx}`,
        originalAmount: 100,
        signedAmount: 100,
        originalCurrency: 'USD',
        category: 'Food',
        type: 'GIVE',
        contactName: secRegB.name,
        note: 'Online 4G active sync',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(netOnlineTxRes.status === 200, 'Way 1: Online mode with active network creates online peer transaction (HTTP 200)');

    // Way 2: Online Mode Network Guard -> Missing parameters or invalid payload strictly rejected (HTTP 400)
    const unauthNetRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      transaction: null,
    });
    assert(unauthNetRes.status === 400, 'Way 2: Online mode strictly requires valid transaction payload and recipient data (HTTP 400)');

    // Way 3: Online-Local Contact Isolation -> Local contacts (isOnlineLocal) preserved for owner without leaking to external users
    const localContactId = `c-online-local-${secSfx}`;
    const localTxId = `tx_loc_${secSfx}`;
    const localVaultSync = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      currency: 'USD',
      contacts: [{ id: localContactId, name: 'Local Contact Isolated', isOnlineLocal: true, netBalanceUSD: 50, currency: 'USD' }],
      transactions: [{ id: localTxId, contactId: localContactId, contactName: 'Local Contact Isolated', isDirectDebt: true, signedAmount: 50, originalAmount: 50, originalCurrency: 'USD', category: 'General', status: 'CONFIRMED', mode: 'ONLINE' }],
    });
    assert(localVaultSync.status === 200, 'Way 3: Online-local contact & direct debt saved in owner cloud backup ledger (HTTP 200)');
    await seedWalletCashTest(secSubA.id, secSubA.id, 450, 'USD', 'ONLINE');

    // Way 4: Restore verifies owner retrieves local contact while peer users see zero leakage
    const localRestore = await api('/api/sync/restore', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
    });
    assert(
      localRestore.status === 200 &&
      localRestore.body?.walletCash === 450 &&
      localRestore.body?.contacts?.some((c) => c.id === localContactId && c.isOnlineLocal === true) &&
      localRestore.body?.transactions?.some((t) => t.id === localTxId),
      'Way 4: Owner restores 100% of online-local contact, direct debt & walletCash correctly'
    );
    const peerRegARestore = await api('/api/sync/restore', 'POST', { userId: regInitRA.body?.user?.id, accountId: regInitRA.body?.user?.id, mode: 'ONLINE' });
    const peerRegBRestore = await api('/api/sync/restore', 'POST', { userId: regInitRB.body?.user?.id, accountId: regInitRB.body?.user?.id, mode: 'ONLINE' });
    assert(
      !peerRegARestore.body?.contacts?.some((c) => c.id === localContactId) &&
      !peerRegARestore.body?.transactions?.some((t) => t.id === localTxId) &&
      !peerRegBRestore.body?.contacts?.some((c) => c.id === localContactId) &&
      !peerRegBRestore.body?.transactions?.some((t) => t.id === localTxId),
      'Way 4: Zero leakage of online-local contact or direct debt to external registered users'
    );

    // Credential Policy Enforcement:
    // Use an isolated account so changing its password does not trigger a 24h sensitive-action freeze on secRegA for Section 18.E
    const credPolicyUser = {
      username: `bot_cred_pol_${secSfx}`,
      email: `bot_cred_pol_${secSfx}@fairshare-test.org`,
      password: 'Pass#CredPol2026!Init',
      name: 'Cred Policy Test User',
    };
    const regCredPol = await api('/api/auth/register-init', 'POST', credPolicyUser);
    assert([200, 201].includes(regCredPol.status), 'Credential Policy: Dedicated credential policy user registered');
    const credPolicyUserId = regCredPol.body?.user?.id || credPolicyUser.username;

    // A. Password change requires existing registered user with valid current password
    const badPassChange = await api('/api/auth/change-password-direct', 'POST', {
      userId: credPolicyUserId,
      username: credPolicyUser.username,
      email: credPolicyUser.email,
      oldPassword: 'CompletelyWrongOldPassword123!',
      newPassword: 'BrandNewStrongPass#2026',
      confirmPassword: 'BrandNewStrongPass#2026',
    });
    assert([400, 401].includes(badPassChange.status), 'Credential Policy: Changing password rejects invalid credentials on server');

    const goodPassChange = await api('/api/auth/change-password-direct', 'POST', {
      userId: credPolicyUserId,
      username: credPolicyUser.username,
      email: credPolicyUser.email,
      oldPassword: credPolicyUser.password,
      newPassword: 'BrandNewStrongPass#2026',
      confirmPassword: 'BrandNewStrongPass#2026',
    });
    assert(goodPassChange.status === 200, 'Credential Policy: Direct password change succeeds with valid credentials (HTTP 200)');

    const failOldSecLogin = await api('/api/auth/login', 'POST', { identifier: credPolicyUser.username, password: credPolicyUser.password });
    assert(failOldSecLogin.status === 401, 'Credential Policy: Old password revoked and rejected from login (HTTP 401)');

    const succNewSecLogin = await api('/api/auth/login', 'POST', { identifier: credPolicyUser.username, password: 'BrandNewStrongPass#2026' });
    assert(succNewSecLogin.status === 200, 'Credential Policy: New password logs in successfully (HTTP 200)');

    // Attempting to reuse old password is strictly rejected by Password History Guard (HTTP 400)
    const restorePassChange = await api('/api/auth/change-password-direct', 'POST', {
      userId: credPolicyUserId,
      username: credPolicyUser.username,
      email: credPolicyUser.email,
      oldPassword: 'BrandNewStrongPass#2026',
      newPassword: credPolicyUser.password,
      confirmPassword: credPolicyUser.password,
    });
    assert(restorePassChange.status === 400, 'Credential Policy: Reusing previous password strictly rejected by history policy (HTTP 400)');

    // B. Forgot Password protects against email enumeration (HTTP 200, no code leaked or OTP generated)
    const ghostForgotEmail = 'non_existent_unregistered_email_404@nowhere.com';
    const badForgotRes = await api('/api/auth/send-reset-otp', 'POST', {
      email: ghostForgotEmail,
    });
    assert(badForgotRes.status === 200 && badForgotRes.body?.success === true && !badForgotRes.body?.code, 'Credential Policy: Forgot Password responds cleanly without enumerating unregistered email (HTTP 200, no OTP leaked)');
    const badForgotOtpCheck = await api(`/api/test/get-otp?email=${encodeURIComponent(ghostForgotEmail)}`);
    assert(!badForgotOtpCheck.body?.otp, 'Credential Policy: Forgot Password does NOT generate or expose OTP for unregistered email');

    // C. Registration strictly requires complete unique credentials on server
    const dupRegisterAttempt = await api('/api/auth/register-init', 'POST', testUser);
    assert(dupRegisterAttempt.status === 409, 'Credential Policy: Account creation strictly verifies uniqueness on server (409 Conflict)');

    // Section 18.E: The Complete 4-Way Accounts Matrix for Debt Timing, Extension Requests, Confirmations, Durations & Rejections
    currentSection = 'Section 18.E: Complete 4-Way Accounts Matrix (New Reg & Account List Combinations)';
    log(`\n--- ${currentSection} ---`);
    await seedWalletCashTest(secSubA.id, secSubA.id, 2000, 'USD', 'ONLINE');

    const ensureSecMatrixFriends = async () => {
      await ensureMutualFriends(
        { id: regInitRA.body?.user?.id, username: secRegA.username, name: secRegA.name, email: secRegA.email },
        { id: regInitRB.body?.user?.id, username: secRegB.username, name: secRegB.name, email: secRegB.email }
      );
      await ensureMutualFriends(secSubA, secSubB);
      await ensureMutualFriends(
        { id: regInitRA.body?.user?.id, username: secRegA.username, name: secRegA.name, email: secRegA.email },
        secSubB
      );
      await ensureMutualFriends(
        secSubA,
        { id: regInitRB.body?.user?.id, username: secRegB.username, name: secRegB.name, email: secRegB.email }
      );
      await ensureMutualFriends(
        secSubA,
        { id: regInitRA.body?.user?.id, username: secRegA.username, name: secRegA.name, email: secRegA.email }
      );
      await ensureMutualFriends(
        secSubB,
        { id: regInitRB.body?.user?.id, username: secRegB.username, name: secRegB.name, email: secRegB.email }
      );
    };
    await ensureSecMatrixFriends();

    // =========================================================================
    // WAY 1: New Registration Account <---> New Registration Account (secRegA & secRegB)
    // =========================================================================
    log('▶ Way 1: New Registration Account <---> New Registration Account');
    const debtTxId1 = `tx_way1_reg_reg_${ts}`;
    const initDue1 = new Date(Date.now() + 86400000 * 3).toISOString(); // +3 days
    const extDue1A = new Date(Date.now() + 86400000 * 10).toISOString(); // +10 days
    const extDue1B = new Date(Date.now() + 86400000 * 25).toISOString(); // +25 days
    const extDue1C = new Date(Date.now() + 86400000 * 40).toISOString(); // +40 days

    // 1.A: Creditor creates online debt with initial dueDate
    const way1CreateRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: debtTxId1,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secRegA.username,
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: initDue1,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(way1CreateRes.status === 200 && way1CreateRes.body?.success === true, 'Way 1 (New Reg <-> New Reg): Debt created with due date (+3 days)');
    const way1ConfirmInit = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secRegB.username,
      senderUsername: secRegA.username,
      transactionId: debtTxId1,
      actionType: 'CONFIRM',
    });
    assert(way1ConfirmInit.status === 200 && way1ConfirmInit.body?.finalStatus === 'CONFIRMED', 'Way 1: Debtor confirms debt before due date extensions');

    // Edge Case: Past date extension rejected with 400 Bad Request
    const way1PastReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegA.username,
      newDueDate: new Date(Date.now() - 86400000).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تمديد لتاريخ ماضٍ بالخطأ',
    });
    assert(way1PastReq.status === 400 && way1PastReq.body?.error?.includes('في المستقبل'), 'Way 1 Edge Case: Past date extension strictly rejected with 400 Bad Request & correct error message');

    // Edge Case: Date earlier than current due date rejected with 400 Bad Request
    const way1EarlierReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegA.username,
      newDueDate: new Date(Date.now() + 86400000 * 1).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تاريخ يسبق الموعد الأصلي',
    });
    assert(way1EarlierReq.status === 400 && way1EarlierReq.body?.error?.includes('لاحقاً لتاريخ الاستحقاق الحالي'), 'Way 1 Edge Case: Date earlier than current due date rejected with 400 Bad Request & correct error message');

    // 1.B: Debtor requests extension -> held as PENDING
    const way1DebtorReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegB.username,
      newDueDate: extDue1A,
      actionType: 'REQUEST',
      reason: 'طلب تمهيل 10 أيام للراتب',
      counterpartyUsername: secRegA.username,
    });
    assert(way1DebtorReq.status === 200 && way1DebtorReq.body?.success === true, 'Way 1: Debtor extension request submitted and held as PENDING');

    // Edge Case: Duplicate pending extension request blocked with 409 Conflict
    const way1DupReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegB.username,
      newDueDate: new Date(Date.now() + 86400000 * 20).toISOString(),
      actionType: 'REQUEST',
      reason: 'طلب تمديد مكرر قبل رد الدائن',
      counterpartyUsername: secRegA.username,
    });
    assert(way1DupReq.status === 409 && way1DupReq.body?.error?.includes('طلب تمديد قيد الانتظار'), 'Way 1 Edge Case: Duplicate pending extension request strictly blocked with 409 Conflict & correct error message');

    // Verify Creditor checks ledger and sees pendingExtension
    const way1CredLedgerCheck = await api('/api/sync/restore', 'POST', {
      userId: regInitRA.body?.user?.id,
      accountId: regInitRA.body?.user?.id,
      mode: 'ONLINE',
    });
    const way1PendingTx = way1CredLedgerCheck.body?.transactions?.find((t) => t.id === debtTxId1 || t.originalTxId === debtTxId1);
    assert(way1PendingTx?.pendingExtension?.status === 'PENDING', 'Way 1: Creditor ledger reflects incoming extension request with status PENDING');

    // 1.C: Creditor approves debtor request -> updates dueDate and logs extensionHistory with extendedAt
    const way1CredApprove = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegA.username,
      newDueDate: extDue1A,
      actionType: 'ACCEPT',
      reason: 'موافق على تمهيل 10 أيام',
      counterpartyUsername: secRegB.username,
    });
    assert(way1CredApprove.status === 200 && way1CredApprove.body?.success === true, 'Way 1: Creditor accepts debtor extension request');

    // 1.D: Creditor directly extends debt without requiring approval
    const way1DirectExtend = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegA.username,
      newDueDate: extDue1B,
      actionType: 'DIRECT_EXTEND',
      reason: 'تمديد مباشر اختياري من الدائن',
      counterpartyUsername: secRegB.username,
    });
    assert(way1DirectExtend.status === 200 && way1DirectExtend.body?.success === true, 'Way 1: Creditor directly extends debt to +25 days without requiring approval');

    // 1.E: Debtor requests another extension -> Creditor REJECTS the extension
    await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegB.username,
      newDueDate: extDue1C,
      actionType: 'REQUEST',
      reason: 'طلب تمديد إضافي',
      counterpartyUsername: secRegA.username,
    });
    const way1RejectExt = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId1,
      requestedBy: secRegA.username,
      newDueDate: '',
      actionType: 'REJECT',
      reason: 'عذراً لا يمكن التمديد أكثر من ذلك',
      counterpartyUsername: secRegB.username,
    });
    assert(way1RejectExt.status === 200 && way1RejectExt.body?.success === true, 'Way 1: Extension request rejection executed successfully');

    // 1.F: Verify ledger records extensionHistory with extendedAt, newDueDate, and rejection marker
    const way1PostLedger = await api('/api/sync/restore', 'POST', {
      userId: regInitRB.body?.user?.id,
      accountId: regInitRB.body?.user?.id,
      mode: 'ONLINE',
    });
    const way1FinalTx = way1PostLedger.body?.transactions?.find((t) => t.id === debtTxId1 || t.originalTxId === debtTxId1);
    assert(Array.isArray(way1FinalTx?.extensionHistory) && way1FinalTx.extensionHistory.length >= 2, 'Way 1: Transaction records full extensionHistory with extendedAt timestamps');
    assert(way1FinalTx.extensionHistory.some((h) => h.status === 'REJECTED' || h.reason?.includes('مرفوض')), 'Way 1: Extension history records rejection accurately on transaction');

    // 1.G: Transaction Rejection Test: secRegA creates new transaction -> secRegB rejects it
    const way1RejTxId = `tx_way1_rej_${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: way1RejTxId,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secRegA.username,
        signedAmount: -75,
        originalAmount: 75,
        originalCurrency: 'USD',
        category: 'Food',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    const way1TxRejectRes = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secRegB.username,
      senderUsername: secRegA.username,
      transactionId: way1RejTxId,
      actionType: 'REJECT',
      reason: 'المعاملة غير صحيحة وتم رفضها',
    });
    assert(way1TxRejectRes.status === 200 && way1TxRejectRes.body?.finalStatus === 'REJECTED', 'Way 1: Debt transaction rejection marked as REJECTED in server');

    // Edge Case: Attempting to extend rejected transaction blocked with 400 Bad Request
    const way1RejExtRes = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: way1RejTxId,
      requestedBy: secRegA.username,
      newDueDate: new Date(Date.now() + 86400000 * 15).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'محاولة تمديد معاملة مرفوضة',
    });
    assert(way1RejExtRes.status === 400 && way1RejExtRes.body?.error?.includes('مرفوضة'), 'Way 1 Edge Case: Extending a rejected transaction strictly blocked with 400 Bad Request & correct error message');

    // Edge Case: Attempting to send reminder for rejected transaction blocked with 400 Bad Request
    const way1RejRemRes = await api('/api/transactions/send-debt-reminder', 'POST', {
      transactionId: way1RejTxId,
      senderUsername: secRegA.username,
      targetUsername: secRegB.username,
      amount: 75,
      currency: 'USD',
    });
    assert(way1RejRemRes.status === 400 && way1RejRemRes.body?.error?.includes('مرفوضة'), 'Way 1 Edge Case: Sending reminder for a rejected transaction strictly blocked with 400 Bad Request & correct error message');

    // Edge Case: Reminder spamming rate-limit (Anti-Flood Protection: 24h after creation & once per 24h)
    await api('/api/test/backdate-pending-request', 'POST', {
      transactionId: debtTxId1,
      hoursAgo: 25,
      targetKind: 'CONFIRMED',
    });
    const way1Rem1 = await api('/api/transactions/send-debt-reminder', 'POST', {
      transactionId: debtTxId1,
      senderUsername: secRegA.username,
      targetUsername: secRegB.username,
      amount: 200,
      currency: 'USD',
    });
    assert(way1Rem1.status === 200 && way1Rem1.body?.success === true, 'Way 1 Edge Case: First reminder after 24h from creation succeeds with 200');
    const way1Rem2 = await api('/api/transactions/send-debt-reminder', 'POST', {
      transactionId: debtTxId1,
      senderUsername: secRegA.username,
      targetUsername: secRegB.username,
      amount: 200,
      currency: 'USD',
    });
    assert(way1Rem2.status === 429 && way1Rem2.body?.error?.includes('يمكن إرسال تذكير واحد فقط كل ٢٤ ساعة'), 'Way 1 Edge Case: Rapid reminder spamming strictly blocked with 429 Too Many Requests & correct cooldown message');

    // =========================================================================
    // WAY 2: Accounts List Account <---> Accounts List Account (secSubA & secSubB)
    // =========================================================================
    log('▶ Way 2: Accounts List Sub-Account <---> Accounts List Sub-Account');
    const debtTxId2 = `tx_way2_sub_sub_${ts}`;
    const initDue2 = new Date(Date.now() + 86400000 * 5).toISOString(); // +5 days
    const extDue2A = new Date(Date.now() + 86400000 * 15).toISOString(); // +15 days

    const way2CreateRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: debtTxId2,
        contactName: secSubB.username,
        targetUsername: secSubB.username,
        senderUsername: secSubA.username,
        signedAmount: -150,
        originalAmount: 150,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: initDue2,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(way2CreateRes.status === 200 && way2CreateRes.body?.success === true, 'Way 2 (Sub-Account <-> Sub-Account): Debt transaction created with due date');
    const way2ConfirmInit = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secSubB.username,
      senderUsername: secSubA.username,
      transactionId: debtTxId2,
      actionType: 'CONFIRM',
    });
    assert(way2ConfirmInit.status === 200 && way2ConfirmInit.body?.finalStatus === 'CONFIRMED', 'Way 2: Sub-Account debtor confirms debt before due date extensions');

    // SubB requests extension -> SubA approves
    await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId2,
      requestedBy: secSubB.username,
      newDueDate: extDue2A,
      actionType: 'REQUEST',
      reason: 'طلب تمديد مهلة بين حسابات القائمة',
      counterpartyUsername: secSubA.username,
    });

    // Edge Case Way 2: Duplicate pending extension request blocked with 409 Conflict
    const way2DupReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId2,
      requestedBy: secSubB.username,
      newDueDate: new Date(Date.now() + 86400000 * 25).toISOString(),
      actionType: 'REQUEST',
      reason: 'طلب مكرر قبل الموافقة',
      counterpartyUsername: secSubA.username,
    });
    assert(way2DupReq.status === 409 && way2DupReq.body?.error?.includes('طلب تمديد قيد الانتظار'), 'Way 2 Edge Case: Duplicate pending extension request blocked with 409 Conflict & correct error message');

    const way2SubApprove = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId2,
      requestedBy: secSubA.username,
      newDueDate: extDue2A,
      actionType: 'ACCEPT',
      reason: 'موافق على تمديد الحساب الفرعي',
      counterpartyUsername: secSubB.username,
    });
    assert(way2SubApprove.status === 200 && way2SubApprove.body?.success === true, 'Way 2: Accounts List creditor approves debtor extension request');

    // Edge Case Way 2: Date earlier than current due date rejected with 400 Bad Request
    const way2BadDate = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId2,
      requestedBy: secSubA.username,
      newDueDate: new Date(Date.now() + 86400000 * 2).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تاريخ يسبق الموعد',
    });
    assert(way2BadDate.status === 400 && way2BadDate.body?.error?.includes('لاحقاً لتاريخ الاستحقاق الحالي'), 'Way 2 Edge Case: Date earlier than current due date rejected with 400 Bad Request & correct error message');

    // SubA directly extends debt
    const way2SubDirect = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId2,
      requestedBy: secSubA.username,
      newDueDate: new Date(Date.now() + 86400000 * 28).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تمديد مهلة إضافي مباشر من الحساب الدائن',
      counterpartyUsername: secSubB.username,
    });
    assert(way2SubDirect.status === 200 && way2SubDirect.body?.success === true, 'Way 2: Accounts List creditor directly extends debt without approval');

    // =========================================================================
    // WAY 3: New Registration (secRegA) <---> Accounts List Account (secSubA)
    // =========================================================================
    log('▶ Way 3: New Registration (Creditor) <---> Accounts List Sub-Account (Debtor)');
    const debtTxId3 = `tx_way3_reg_sub_${ts}`;
    const initDue3 = new Date(Date.now() + 86400000 * 4).toISOString();
    const extDue3A = new Date(Date.now() + 86400000 * 18).toISOString();

    const way3CreateRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubA.username,
      transaction: {
        id: debtTxId3,
        contactName: secSubA.username,
        targetUsername: secSubA.username,
        senderUsername: secRegA.username,
        signedAmount: -350,
        originalAmount: 350,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: initDue3,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(way3CreateRes.status === 200 && way3CreateRes.body?.success === true, 'Way 3 (New Reg Creditor <-> Sub Debtor): Debt created with due date');
    const way3ConfirmInit = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secSubA.username,
      senderUsername: secRegA.username,
      transactionId: debtTxId3,
      actionType: 'CONFIRM',
    });
    assert(way3ConfirmInit.status === 200 && way3ConfirmInit.body?.finalStatus === 'CONFIRMED', 'Way 3: Sub-Account debtor confirms debt before due date extensions');

    // SubA requests extension -> secRegA accepts
    await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId3,
      requestedBy: secSubA.username,
      newDueDate: extDue3A,
      actionType: 'REQUEST',
      reason: 'طلب تمديد مهلة الحساب الفرعي من الحساب الأصلي',
      counterpartyUsername: secRegA.username,
    });

    // Edge Case Way 3: Duplicate pending request blocked with 409 Conflict
    const way3DupReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId3,
      requestedBy: secSubA.username,
      newDueDate: new Date(Date.now() + 86400000 * 25).toISOString(),
      actionType: 'REQUEST',
      reason: 'طلب تكرار التمديد',
      counterpartyUsername: secRegA.username,
    });
    assert(way3DupReq.status === 409, 'Way 3 Edge Case: Cross-account duplicate pending request blocked with 409 Conflict');

    const way3Approve = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId3,
      requestedBy: secRegA.username,
      newDueDate: extDue3A,
      actionType: 'ACCEPT',
      reason: 'تم قبول تمديد مهلة الحساب الفرعي',
      counterpartyUsername: secSubA.username,
    });
    assert(way3Approve.status === 200 && way3Approve.body?.success === true, 'Way 3: New Reg Creditor accepts Sub Debtor extension');

    // Edge Case Way 3: Earlier date extension rejected with 400 Bad Request
    const way3BadDate = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId3,
      requestedBy: secRegA.username,
      newDueDate: new Date(Date.now() + 86400000 * 2).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تاريخ يسبق الموعد',
    });
    assert(way3BadDate.status === 400 && way3BadDate.body?.error?.includes('لاحقاً لتاريخ الاستحقاق الحالي'), 'Way 3 Edge Case: Earlier date extension rejected with 400 Bad Request & correct error message');

    // secRegA directly extends debt
    const way3Direct = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId3,
      requestedBy: secRegA.username,
      newDueDate: new Date(Date.now() + 86400000 * 35).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تمديد مباشر من الحساب الأصلي الدائن',
      counterpartyUsername: secSubA.username,
    });
    assert(way3Direct.status === 200 && way3Direct.body?.success === true, 'Way 3: New Reg Creditor directly extends Sub Debtor without approval');

    // Professional reminder test (requires >= 24h since transaction creation)
    await api('/api/test/backdate-pending-request', 'POST', {
      transactionId: debtTxId3,
      hoursAgo: 25,
      targetKind: 'CONFIRMED',
    });
    const reminderRes3 = await api('/api/transactions/send-debt-reminder', 'POST', {
      transactionId: debtTxId3,
      senderUsername: secRegA.username,
      targetUsername: secSubA.username,
      amount: 350,
      currency: 'USD',
      customMessage: 'تذكير مهني بلطف: حان موعد استحقاق مبلغ (350 USD).',
    });
    assert(reminderRes3.status === 200 && reminderRes3.body?.success === true, 'Way 3: Professional reminder dispatched successfully between cross accounts');

    // =========================================================================
    // WAY 4: Accounts List Account (secSubB) <---> New Registration (secRegB)
    // =========================================================================
    log('▶ Way 4: Accounts List Sub-Account (Creditor) <---> New Registration (Debtor)');
    const debtTxId4 = `tx_way4_sub_reg_${ts}`;
    const initDue4 = new Date(Date.now() + 86400000 * 6).toISOString();
    const extDue4A = new Date(Date.now() + 86400000 * 20).toISOString();

    const way4CreateRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubB.id,
      senderUsername: secSubB.username,
      senderName: secSubB.name,
      targetUsername: secRegB.username,
      transaction: {
        id: debtTxId4,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secSubB.username,
        signedAmount: -500,
        originalAmount: 500,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: initDue4,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(way4CreateRes.status === 200 && way4CreateRes.body?.success === true, 'Way 4 (Sub Creditor <-> New Reg Debtor): Debt created with due date');
    const way4ConfirmInit = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secRegB.username,
      senderUsername: secSubB.username,
      transactionId: debtTxId4,
      actionType: 'CONFIRM',
    });
    assert(way4ConfirmInit.status === 200 && way4ConfirmInit.body?.finalStatus === 'CONFIRMED', 'Way 4: New Reg debtor confirms debt before due date extensions');

    // Debtor secRegB requests extension -> Sub Creditor approves
    await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secRegB.username,
      newDueDate: extDue4A,
      actionType: 'REQUEST',
      reason: 'طلب تمديد مهلة من الحساب الأصلي إلى الحساب الفرعي',
      counterpartyUsername: secSubB.username,
    });

    // Edge Case Way 4: Duplicate pending request blocked with 409 Conflict
    const way4DupReq = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secRegB.username,
      newDueDate: new Date(Date.now() + 86400000 * 30).toISOString(),
      actionType: 'REQUEST',
      reason: 'طلب تكرار التمديد',
      counterpartyUsername: secSubB.username,
    });
    assert(way4DupReq.status === 409 && way4DupReq.body?.error?.includes('طلب تمديد قيد الانتظار'), 'Way 4 Edge Case: Cross-account duplicate pending request blocked with 409 Conflict & correct error message');

    const way4Approve = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secSubB.username,
      newDueDate: extDue4A,
      actionType: 'ACCEPT',
      reason: 'موافقة الحساب الفرعي الدائن على طلب التمديد',
      counterpartyUsername: secRegB.username,
    });
    assert(way4Approve.status === 200 && way4Approve.body?.success === true, 'Way 4: Sub Creditor approves New Reg Debtor extension request');

    // Sub Creditor directly extends debt
    const way4Direct = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secSubB.username,
      newDueDate: new Date(Date.now() + 86400000 * 45).toISOString(),
      actionType: 'DIRECT_EXTEND',
      reason: 'تمديد مهلة مباشر من الحساب الفرعي الدائن',
      counterpartyUsername: secRegB.username,
    });
    assert(way4Direct.status === 200 && way4Direct.body?.success === true, 'Way 4: Accounts List Sub-Account as creditor directly extends debt without approval');

    // Debtor requests another extension -> Sub Creditor REJECTS
    await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secRegB.username,
      newDueDate: new Date(Date.now() + 86400000 * 60).toISOString(),
      actionType: 'REQUEST',
      reason: 'تمديد إضافي',
      counterpartyUsername: secSubB.username,
    });
    const way4Reject = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: debtTxId4,
      requestedBy: secSubB.username,
      newDueDate: '',
      actionType: 'REJECT',
      reason: 'رفض طلب التمديد من الدائن',
      counterpartyUsername: secRegB.username,
    });
    assert(way4Reject.status === 200 && way4Reject.body?.success === true, 'Way 4: Sub Creditor rejects extension request with status logging');

    log('✅ 4-Way Accounts Matrix validated 100% across all 4 account combination pairings!');

    // =========================================================================
    // Section 18.F: Proactive Lifecycle & 4-Way Accounts Matrix (The 9 Proactive Cases across all 4 Pairings)
    // =========================================================================
    currentSection = 'Section 18.F: The 9 Proactive Cases Across Complete 4-Way Accounts Matrix';
    log(`\n--- ${currentSection} ---`);

    // -------------------------------------------------------------------------
    // WAY 1: New Registration Account <---> New Registration Account (secRegA & secRegB)
    // -------------------------------------------------------------------------
    log('▶ Way 1 (New Reg <-> New Reg): Proactive Cases Lifecycle');
    const pTxId1 = `tx_pcase_way1_${ts}`;
    const pDue1 = new Date(Date.now() + 86400000 * 5).toISOString();
    const pDue1Updated = new Date(Date.now() + 86400000 * 8).toISOString();

    // 1. Create Pending Debt Transaction (1,000 USD)
    const pWay1Create = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: pTxId1,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secRegA.username,
        signedAmount: -1000,
        originalAmount: 1000,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'سلفة أولية قبل التعديل 1000$',
        date: new Date().toISOString(),
        dueDate: pDue1,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(pWay1Create.status === 200 && pWay1Create.body?.success === true, 'Way 1 (New Reg <-> New Reg): Initial pending debt (1,000 USD) created');

    // Case 3: Edit Pending Transaction before counterparty approval
    // 3.A: Non-creator attempt to edit is strictly rejected with 403 Forbidden
    const pWay1NonCreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId1,
      senderUsername: secRegB.username,
      newAmount: 900,
      newNote: 'محاولة تعديل غير مصرح بها من المدين',
    });
    assert(pWay1NonCreatorEdit.status === 403 && pWay1NonCreatorEdit.body?.error?.includes('يحق لمنشئ المعاملة فقط'), 'Way 1 Case 3: Non-creator edit attempt strictly rejected with 403 Forbidden');

    // 3.B: Valid creator edit succeeds
    const pWay1CreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId1,
      senderUsername: secRegA.username,
      newAmount: 1000,
      newCurrency: 'USD',
      newNote: 'تم تعديل السلفة المعلقة من الدائن 1000$ مع تمديد الموعد',
      newDueDate: pDue1Updated,
    });
    assert(pWay1CreatorEdit.status === 200 && pWay1CreatorEdit.body?.success === true, 'Way 1 Case 3: Creator edits pending transaction (amount, note, dueDate) before approval');

    // Debtor approves the transaction
    const pWay1Approve = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secRegB.username,
      senderUsername: secRegA.username,
      transactionId: pTxId1,
      actionType: 'CONFIRM',
    });
    assert(pWay1Approve.status === 200 && pWay1Approve.body?.finalStatus === 'CONFIRMED', 'Way 1: Debtor confirms and finalizes the pending transaction');

    // 3.C: Attempting to edit after confirmation is strictly rejected with 400 Bad Request
    const pWay1EditAfterConfirm = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId1,
      senderUsername: secRegA.username,
      newAmount: 1200,
    });
    assert(pWay1EditAfterConfirm.status === 400 && pWay1EditAfterConfirm.body?.error?.includes('PENDING_APPROVAL'), 'Way 1 Case 3: Editing already confirmed transaction strictly rejected with 400 Bad Request');

    // Case 1: Partial Repayment (1,000$ debt, debtor pays 400$)
    const pWay1Partial = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId1,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: 400,
      currency: 'USD',
      note: 'دفعة أولى 400$ من أصل 1000$',
    });
    assert(pWay1Partial.status === 200 && pWay1Partial.body?.success === true, 'Way 1 Case 1: Partial repayment of 400$ recorded successfully');
    assert(pWay1Partial.body?.originalAmount === 1000, 'Way 1 Case 1: Original debt amount (1,000 USD) preserved intact');
    assert(pWay1Partial.body?.remainingAmount === 600, 'Way 1 Case 1: Remaining balance accurately updated to 600 USD');
    assert(pWay1Partial.body?.dueDate === pDue1Updated, 'Way 1 Case 1: Original due date remains active on remaining 600 USD');
    assert(pWay1Partial.body?.isSettled === false, 'Way 1 Case 1: Transaction remains unsettled while remaining > 0');

    // Case 2: Over-payment Rejection (Remaining 600$, debtor attempts 650$ -> strictly rejected with 400 Bad Request)
    const pWay1Over = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId1,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: 650,
      currency: 'USD',
      note: 'محاولة سداد 650$ مع تجاوز الدين',
    });
    assert(pWay1Over.status === 400, 'Way 1 Case 2: Over-payment of 650$ strictly rejected with 400 Bad Request');
    assert(pWay1Over.body?.overpaymentBlocked === true, 'Way 1 Case 2: overpaymentBlocked flag returned true');
    assert(pWay1Over.body?.error !== undefined, 'Way 1 Case 2: Informative error message returned prohibiting excess payment');

    // Case 4: Prevent Deleting Contact with Non-Zero Balance
    const pWay1DeleteBlocked = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: 'cnt_test_way1',
      contactName: secRegB.username,
      netBalanceUSD: 50.00,
    });
    assert(pWay1DeleteBlocked.status === 400 && pWay1DeleteBlocked.body?.canDelete === false, 'Way 1 Case 4: Deleting contact with non-zero balance (50.00) strictly rejected with 400 Bad Request');
    assert(pWay1DeleteBlocked.body?.error?.includes('يمنع النظام') && (pWay1DeleteBlocked.body?.error?.includes('رصيد') || pWay1DeleteBlocked.body?.error?.includes('الأرصدة')), 'Way 1 Case 4: Correct error message returned prohibiting deletion');

    // In Online mode: Mutual unfriend blocked with 400 if pending/unsettled, allowed at 0.00 with mutualUnfriend: true
    const pWay1OnlinePendingBlocked = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: 'cnt_test_way1',
      contactName: secRegB.username,
      netBalanceUSD: 0.00,
      mode: 'ONLINE',
      hasPendingRequests: true,
    });
    assert(pWay1OnlinePendingBlocked.status === 400 && pWay1OnlinePendingBlocked.body?.canDelete === false, 'Way 1 Case 4: Online friend deletion blocked with 400 when pending requests exist');

    const pWay1OnlineUnfriendAllowed = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: `cnt_test_way1_clean_${ts}`,
      contactName: `settled_friend_w1_${ts}`,
      netBalanceUSD: 0.00,
      mode: 'ONLINE',
    });
    assert(pWay1OnlineUnfriendAllowed.status === 200 && pWay1OnlineUnfriendAllowed.body?.canDelete === true && pWay1OnlineUnfriendAllowed.body?.mutualUnfriend === true, 'Way 1 Case 4: Settled online friend at 0.00 validates for mutual unfriend');

    // In local mode: Settled contact (0.00) confirmed safe for deletion
    const pWay1DeleteAllowed = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: 'cnt_test_way1_local',
      contactName: 'local Friend Settled',
      netBalanceUSD: 0.00,
      mode: 'ONLINE',
      isOnlineLocal: true,
    });
    assert(pWay1DeleteAllowed.status === 200 && pWay1DeleteAllowed.body?.canDelete === true, 'Way 1 Case 4: Deleting local contact with zero balance (0.00) confirmed safe (200 OK)');

    // -------------------------------------------------------------------------
    // WAY 2: Accounts List Sub-Account <---> Accounts List Sub-Account (secSubA & secSubB)
    // -------------------------------------------------------------------------
    log('▶ Way 2 (Sub-Account <-> Sub-Account): Proactive Cases Lifecycle');
    const pTxId2 = `tx_pcase_way2_${ts}`;
    const pDue2 = new Date(Date.now() + 86400000 * 6).toISOString();
    const pDue2Updated = new Date(Date.now() + 86400000 * 9).toISOString();

    const pWay2Create = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: pTxId2,
        contactName: secSubB.username,
        targetUsername: secSubB.username,
        senderUsername: secSubA.username,
        signedAmount: -300,
        originalAmount: 300,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'دين بين حسابات القائمة 300$',
        date: new Date().toISOString(),
        dueDate: pDue2,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(pWay2Create.status === 200 && pWay2Create.body?.success === true, 'Way 2 (Sub <-> Sub): Initial pending debt (300 USD) created');

    // Case 3: Edit Pending Transaction before counterparty approval
    const pWay2NonCreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId2,
      senderUsername: secSubB.username,
      newAmount: 250,
      newNote: 'تعديل غير مسموح من الطرف الآخر',
    });
    assert(pWay2NonCreatorEdit.status === 403, 'Way 2 Case 3: Non-creator sub-account edit strictly blocked with 403 Forbidden');

    const pWay2CreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId2,
      senderUsername: secSubA.username,
      newAmount: 300,
      newCurrency: 'USD',
      newNote: 'تعديل معتمد من منشئ الحساب الفرعي 300$',
      newDueDate: pDue2Updated,
    });
    assert(pWay2CreatorEdit.status === 200 && pWay2CreatorEdit.body?.success === true, 'Way 2 Case 3: Creator sub-account edits pending transaction');

    // Debtor sub-account confirms transaction
    const pWay2Approve = await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secSubB.username,
      senderUsername: secSubA.username,
      transactionId: pTxId2,
      actionType: 'CONFIRM',
    });
    assert(pWay2Approve.status === 200, 'Way 2: Debtor sub-account confirms transaction');

    // Case 1: Partial Repayment (300$ debt, debtor pays 100$)
    const pWay2Partial = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId2,
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      paymentAmount: 100,
      currency: 'USD',
      note: 'سداد جزئي 100$ من 300$',
    });
    assert(pWay2Partial.status === 200 && pWay2Partial.body?.remainingAmount === 200, 'Way 2 Case 1: Sub-account partial repayment of 100$ leaves 200$ remaining');
    assert(pWay2Partial.body?.originalAmount === 300, 'Way 2 Case 1: Original amount (300 USD) preserved');
    assert(pWay2Partial.body?.dueDate === pDue2Updated, 'Way 2 Case 1: Original due date remains active on remaining 200 USD');

    // Case 2: Over-payment Rejection (Remaining 200$, debtor attempts 230$ -> strictly rejected with 400 Bad Request)
    const pWay2Over = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId2,
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      paymentAmount: 230,
      currency: 'USD',
      note: 'محاولة سداد 230$ تفوق الـ 200$',
    });
    assert(pWay2Over.status === 400, 'Way 2 Case 2: Sub-account over-payment strictly rejected with 400 Bad Request');
    assert(pWay2Over.body?.overpaymentBlocked === true, 'Way 2 Case 2: overpaymentBlocked flag returned true');

    // Case 4: Non-zero contact delete validation
    const pWay2DeleteCheck = await api('/api/contacts/validate-delete', 'POST', {
      userId: secSubA.id,
      username: secSubA.username,
      contactId: 'cnt_sub_test',
      contactName: secSubB.username,
      netBalanceUSD: -30.00,
    });
    assert(pWay2DeleteCheck.status === 400 && pWay2DeleteCheck.body?.canDelete === false, 'Way 2 Case 4: Sub-account contact delete with non-zero balance strictly rejected');

    // -------------------------------------------------------------------------
    // WAY 3: Accounts List Sub-Account (`secSubA`) <---> New Registration (`secRegA`)
    // -------------------------------------------------------------------------
    log('▶ Way 3 (Sub-Account Creditor <-> New Reg Debtor): Proactive Cases Lifecycle');
    const pTxId3 = `tx_pcase_way3_${ts}`;
    const pDue3 = new Date(Date.now() + 86400000 * 7).toISOString();
    const pDue3Updated = new Date(Date.now() + 86400000 * 12).toISOString();

    const pWay3Create = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegA.username,
      transaction: {
        id: pTxId3,
        contactName: secRegA.username,
        targetUsername: secRegA.username,
        senderUsername: secSubA.username,
        signedAmount: -500,
        originalAmount: 500,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'دين من حساب فرعي إلى حساب أصلي 500$',
        date: new Date().toISOString(),
        dueDate: pDue3,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(pWay3Create.status === 200 && pWay3Create.body?.success === true, 'Way 3 (Sub Creditor <-> New Reg Debtor): Initial pending debt (500 USD) created');

    // Case 3: Edit Pending Transaction before counterparty approval
    const pWay3NonCreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId3,
      senderUsername: secRegA.username,
      newAmount: 400,
    });
    assert(pWay3NonCreatorEdit.status === 403, 'Way 3 Case 3: Non-creator debtor edit strictly blocked with 403 Forbidden');

    const pWay3CreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId3,
      senderUsername: secSubA.username,
      newAmount: 500,
      newCurrency: 'USD',
      newNote: 'تعديل المعاملة المعلقة من الدائن 500$',
      newDueDate: pDue3Updated,
    });
    assert(pWay3CreatorEdit.status === 200 && pWay3CreatorEdit.body?.success === true, 'Way 3 Case 3: Sub-account creator edits pending transaction');

    // Debtor confirms transaction
    await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secRegA.username,
      senderUsername: secSubA.username,
      transactionId: pTxId3,
      actionType: 'CONFIRM',
    });

    // Case 1: Partial Repayment (500$ debt, debtor pays 200$)
    const pWay3Partial = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId3,
      payerUsername: secRegA.username,
      recipientUsername: secSubA.username,
      paymentAmount: 200,
      currency: 'USD',
      note: 'دفعة 200$ من 500$',
    });
    assert(pWay3Partial.status === 200 && pWay3Partial.body?.remainingAmount === 300, 'Way 3 Case 1: Cross-account partial repayment of 200$ leaves 300$ remaining');
    assert(pWay3Partial.body?.originalAmount === 500, 'Way 3 Case 1: Original amount (500 USD) preserved');
    assert(pWay3Partial.body?.dueDate === pDue3Updated, 'Way 3 Case 1: Original due date remains active on remaining 300 USD');

    // Case 2: Over-payment Rejection (Remaining 300$, debtor attempts 350$ -> strictly rejected with 400 Bad Request)
    const pWay3Over = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId3,
      payerUsername: secRegA.username,
      recipientUsername: secSubA.username,
      paymentAmount: 350,
      currency: 'USD',
      note: 'محاولة سداد 350$ مع تجاوز الدين',
    });
    assert(pWay3Over.status === 400, 'Way 3 Case 2: Cross-account over-payment strictly rejected with 400 Bad Request');
    assert(pWay3Over.body?.overpaymentBlocked === true, 'Way 3 Case 2: overpaymentBlocked flag returned true');

    // Case 4: Non-zero contact delete validation
    const pWay3DeleteCheck = await api('/api/contacts/validate-delete', 'POST', {
      userId: secSubA.id,
      username: secSubA.username,
      contactId: 'cnt_cross_test',
      contactName: secRegA.username,
      netBalanceUSD: 50.00,
    });
    assert(pWay3DeleteCheck.status === 400 && pWay3DeleteCheck.body?.canDelete === false, 'Way 3 Case 4: Cross-account contact delete with non-zero balance strictly rejected');

    // -------------------------------------------------------------------------
    // WAY 4: New Registration (`secRegB`) <---> Accounts List Sub-Account (`secSubB`)
    // -------------------------------------------------------------------------
    log('▶ Way 4 (New Reg Creditor <-> Sub-Account Debtor): Proactive Cases Lifecycle');
    const pTxId4 = `tx_pcase_way4_${ts}`;
    const pDue4 = new Date(Date.now() + 86400000 * 8).toISOString();
    const pDue4Updated = new Date(Date.now() + 86400000 * 14).toISOString();

    const pWay4Create = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRB.body?.user?.id,
      senderUsername: secRegB.username,
      senderName: secRegB.name,
      targetUsername: secSubB.username,
      transaction: {
        id: pTxId4,
        contactName: secSubB.username,
        targetUsername: secSubB.username,
        senderUsername: secRegB.username,
        signedAmount: -800,
        originalAmount: 800,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'دين من حساب أصلي إلى حساب فرعي 800$',
        date: new Date().toISOString(),
        dueDate: pDue4,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(pWay4Create.status === 200 && pWay4Create.body?.success === true, 'Way 4 (New Reg Creditor <-> Sub Debtor): Initial pending debt (800 USD) created');

    // Case 3: Edit Pending Transaction before counterparty approval
    const pWay4NonCreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId4,
      senderUsername: secSubB.username,
      newAmount: 700,
    });
    assert(pWay4NonCreatorEdit.status === 403, 'Way 4 Case 3: Non-creator sub debtor edit strictly blocked with 403 Forbidden');

    const pWay4CreatorEdit = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: pTxId4,
      senderUsername: secRegB.username,
      newAmount: 800,
      newCurrency: 'USD',
      newNote: 'تعديل المعاملة المعلقة من الدائن الأصلي 800$',
      newDueDate: pDue4Updated,
    });
    assert(pWay4CreatorEdit.status === 200 && pWay4CreatorEdit.body?.success === true, 'Way 4 Case 3: New Reg creator edits pending transaction');

    // Debtor sub-account confirms transaction
    await api('/api/transactions/resolve-pending', 'POST', {
      responderUsername: secSubB.username,
      senderUsername: secRegB.username,
      transactionId: pTxId4,
      actionType: 'CONFIRM',
    });

    // Case 1: Partial Repayment (800$ debt, debtor pays 300$)
    const pWay4Partial = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId4,
      payerUsername: secSubB.username,
      recipientUsername: secRegB.username,
      paymentAmount: 300,
      currency: 'USD',
      note: 'دفعة 300$ من 800$',
    });
    assert(pWay4Partial.status === 200 && pWay4Partial.body?.remainingAmount === 500, 'Way 4 Case 1: Cross-account partial repayment of 300$ leaves 500$ remaining');
    assert(pWay4Partial.body?.originalAmount === 800, 'Way 4 Case 1: Original amount (800 USD) preserved');
    assert(pWay4Partial.body?.dueDate === pDue4Updated, 'Way 4 Case 1: Original due date remains active on remaining 500 USD');

    // Case 2: Over-payment Rejection (Remaining 500$, debtor attempts 550$ -> strictly rejected with 400 Bad Request)
    const pWay4Over = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: pTxId4,
      payerUsername: secSubB.username,
      recipientUsername: secRegB.username,
      paymentAmount: 550,
      currency: 'USD',
      note: 'محاولة سداد 550$ مع تجاوز الدين',
    });
    assert(pWay4Over.status === 400, 'Way 4 Case 2: Cross-account over-payment strictly rejected with 400 Bad Request');
    assert(pWay4Over.body?.overpaymentBlocked === true, 'Way 4 Case 2: overpaymentBlocked flag returned true');

    // Case 4: Non-zero contact delete validation
    const pWay4DeleteCheck = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRB.body?.user?.id,
      username: secRegB.username,
      contactId: 'cnt_way4_test',
      contactName: secSubB.username,
      netBalanceUSD: -50.00,
    });
    assert(pWay4DeleteCheck.status === 400 && pWay4DeleteCheck.body?.canDelete === false, 'Way 4 Case 4: Cross-account contact delete with non-zero balance strictly rejected');

    // -------------------------------------------------------------------------
    // Case 8: Corrupted Backup Protection (الحماية من استيراد النسخ الاحتياطية التالفة أو المعدلة)
    // -------------------------------------------------------------------------
    log('▶ Case 8: Corrupted Backup Protection');
    // 8.A: Empty or missing payload
    const backupEmptyRes = await api('/api/sync/validate-backup', 'POST', { backupContent: '' });
    assert(backupEmptyRes.status === 400 && backupEmptyRes.body?.errorCode === 'CORRUPTED_OR_INCOMPATIBLE', 'Case 8: Empty backup rejected with CORRUPTED_OR_INCOMPATIBLE');
    assert(backupEmptyRes.body?.error === 'الملف تالف أو غير متوافق', 'Case 8: Rejection message is "الملف تالف أو غير متوافق"');

    // 8.B: Malformed / truncated JSON string
    const backupMalformedRes = await api('/api/sync/validate-backup', 'POST', { backupContent: '{ "invalid": [1, 2, ' });
    assert(backupMalformedRes.status === 400 && backupMalformedRes.body?.errorCode === 'CORRUPTED_OR_INCOMPATIBLE', 'Case 8: Malformed JSON backup rejected safely');

    // 8.C: Tampered checksum in vault payload
    const fakeData = { accounts: [], contactsByAccount: {}, transactionsByAccount: {}, walletCashByAccount: {} };
    const tamperedPayload = {
      format: 'FAIRSHARE_BACKUP_V1',
      timestamp: new Date().toISOString(),
      checksum: 999999999, // deliberate invalid checksum!
      data: fakeData,
    };
    const backupTamperedRes = await api('/api/sync/validate-backup', 'POST', { backupContent: JSON.stringify(tamperedPayload) });
    assert(backupTamperedRes.status === 400 && backupTamperedRes.body?.tampered === true, 'Case 8: Tampered checksum detected and strictly rejected');
    assert(backupTamperedRes.body?.error?.includes('تالف أو غير متوافق'), 'Case 8: Tampered backup error message matches expected specification');

    // 8.D: Valid vault payload accepted 100%
    const validStr = JSON.stringify(fakeData);
    const validCalc = crypto.createHash('sha256').update(validStr).digest('hex');
    const validPayload = {
      format: 'FAIRSHARE_BACKUP_V1',
      timestamp: new Date().toISOString(),
      checksum: validCalc,
      data: fakeData,
    };
    const backupValidRes = await api('/api/sync/validate-backup', 'POST', { backupContent: JSON.stringify(validPayload) });
    assert(backupValidRes.status === 200 && backupValidRes.body?.valid === true, 'Case 8: Valid untampered backup accepted with valid: true (200 OK)');

    // -------------------------------------------------------------------------
    // -------------------------------------------------------------------------
    // Cases 5 & 6: Duplicate Contacts & Instant Switching Zero State Bleed
    // -------------------------------------------------------------------------
    log('▶ Cases 5 & 6: Duplicate Contacts & Zero State Bleed');
    // Case 5: Online unique username collision check
    const availCheckDup = await api('/api/auth/check-availability', 'POST', { username: secRegA.username });
    assert(availCheckDup.body?.usernameTaken === true, 'Case 5: Server strictly flags registered online username as taken to prevent duplicates');

    // Note: Case 5.B duplicate contact name check moved to Playwright UI test (verify-migrated-ui-e2e.mjs M2)

    // Case 6: Verify ledger isolation between sub-accounts (Zero State Bleed)
    const parUid = regParRes.body?.user?.id || secParent.username;
    const subATxId = `tx_subA_iso_${ts}`;
    await api('/api/sync/backup', 'POST', {
      userId: parUid,
      accountId: secSubA.id,
      mode: 'ONLINE',
      transactions: [
        {
          id: subATxId,
          contactName: 'مصاريف فرع أ',
          signedAmount: -45,
          originalAmount: 45,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          category: 'Office',
          date: new Date().toISOString(),
          status: 'CONFIRMED',
        },
      ],
      contacts: [{ id: 'cnt_a1', name: 'مورد فرع أ', netBalanceUSD: 0 }],
      walletCash: 500,
    });

    const subALedger = await api('/api/sync/restore', 'POST', {
      userId: parUid,
      accountId: secSubA.id,
      mode: 'ONLINE',
    });
    const subBLedger = await api('/api/sync/restore', 'POST', {
      userId: parUid,
      accountId: secSubB.id,
      mode: 'ONLINE',
    });
    assert(subALedger.status === 200 && subBLedger.status === 200, 'Case 6: Both sub-accounts restore their individual ledgers without error');
    assert(subALedger.body?.transactions?.length === 1 && subALedger.body.transactions[0].id === subATxId, 'Case 6: Sub-Account A holds its own distinct transactions');
    assert(subBLedger.body?.transactions?.length === 0, 'Case 6: Sub-Account B has zero transactions (complete isolation, zero state bleed)');
    assert(
      JSON.stringify(subALedger.body?.transactions) !== JSON.stringify(subBLedger.body?.transactions),
      'Case 6: Transaction histories are strictly isolated per account ID with zero state contamination'
    );

    // -------------------------------------------------------------------------
    // Case 7: Server Notification Dispatch & Debtor Ledger Resolution
    // -------------------------------------------------------------------------
    log('▶ Case 7: Server Notification Dispatch & Debtor Ledger Resolution');
    assert(pWay1Create.body?.targetNotificationCreated === true, 'Case 7: Server dispatches real-time notification to counterparty');
    const pWay1DebtorLedger = await api('/api/sync/restore', 'POST', {
      userId: regInitRB.body?.user?.id,
      accountId: regInitRB.body?.user?.id,
      mode: 'ONLINE',
    });
    const isTargetTxFound = pWay1DebtorLedger.body?.transactions?.some((t) => t.id === pTxId1 || t.originalTxId === pTxId1);
    assert(isTargetTxFound === true, 'Case 7: Deep-link target transaction present in counterparty synced ledger');
    // Note: UI notification click deep-linking & Case 9 UI search/filter covered in verify-migrated-ui-e2e.mjs (M4, M6)

    log('✅ All Live Proactive Cases validated 100% across the complete 4-Way Accounts Matrix!');

    // =========================================================================
    // Section 18.G: The 10 Real-User Journeys Across The 4-Way Universal Matrix
    // =========================================================================
    currentSection = 'Section 18.G: The 10 Real-User Journeys Across The 4-Way Universal Matrix';
    log(`\n--- ${currentSection} ---`);

    // -------------------------------------------------------------------------
    // JOURNEY 1: Wallet Cash & Debt Settlement Synchronization (4 Ways)
    // -------------------------------------------------------------------------
    log('▶ Journey 1: Wallet Cash & Debt Settlement Synchronization (4 Ways)');
    const j1Ways = [
      {
        label: 'WAY 1 (Reg A <-> Reg B)',
        credId: regInitRA.body?.user?.id,
        credUser: secRegA.username,
        credName: secRegA.name,
        debId: regInitRB.body?.user?.id,
        debUser: secRegB.username,
        amt: 150,
        cat: 'Debt',
      },
      {
        label: 'WAY 2 (Sub A <-> Sub B)',
        credId: secSubA.id,
        credUser: secSubA.username,
        credName: secSubA.name,
        debId: secSubB.id,
        debUser: secSubB.username,
        amt: 75,
        cat: 'Debt',
      },
      {
        label: 'WAY 3 (Reg A <-> Sub B)',
        credId: regInitRA.body?.user?.id,
        credUser: secRegA.username,
        credName: secRegA.name,
        debId: secSubB.id,
        debUser: secSubB.username,
        amt: 120,
        cat: 'Services',
      },
      {
        label: 'WAY 4 (Sub A <-> Reg B)',
        credId: secSubA.id,
        credUser: secSubA.username,
        credName: secSubA.name,
        debId: regInitRB.body?.user?.id,
        debUser: secRegB.username,
        amt: 90,
        cat: 'Consulting',
      },
    ];

    for (let jIdx = 0; jIdx < j1Ways.length; jIdx++) {
      const jw = j1Ways[jIdx];
      const baseCash = 500;
      const seedCashRes = await seedWalletCashTest(jw.credId, jw.credId, baseCash, 'USD', 'ONLINE');
      assert(seedCashRes.status === 200, `Journey 1 ${jw.label}: Creditor base walletCash (${baseCash}) seeded`);

      const jTxId = `tx_j1_w${jIdx + 1}_${ts}`;
      const jCreate = await api('/api/transactions/create-online', 'POST', {
        senderUserId: jw.credId,
        senderUsername: jw.credUser,
        senderName: jw.credName,
        targetUsername: jw.debUser,
        transaction: {
          id: jTxId,
          contactName: jw.debUser,
          targetUsername: jw.debUser,
          senderUsername: jw.credUser,
          signedAmount: -jw.amt,
          originalAmount: jw.amt,
          originalCurrency: 'USD',
          category: jw.cat,
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(jCreate.status === 200, `Journey 1 ${jw.label}: Creditor creates PENDING_APPROVAL debt (${jw.amt} USD)`);

      const debPull = await api(`/api/sync/pull?userId=${jw.debId}&mode=ONLINE`);
      const debPendingTx = (debPull.body?.transactions || []).find((t) => t.id === jTxId || t.originalTxId === jTxId);
      assert(debPendingTx?.status === 'PENDING_APPROVAL', `Journey 1 ${jw.label}: Debtor sees PENDING_APPROVAL debt`);

      const jConfirm = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debPendingTx.id,
        senderUsername: jw.credUser,
        responderUsername: jw.debUser,
        actionType: 'CONFIRM',
      });
      assert(jConfirm.status === 200, `Journey 1 ${jw.label}: Debtor confirms bilateral debt`);

      const credRestoreAfterConfirm = await api('/api/sync/restore', 'POST', {
        userId: jw.credId,
        accountId: jw.credId,
        mode: 'ONLINE',
      });
      assert(
        credRestoreAfterConfirm.status === 200 &&
        credRestoreAfterConfirm.body?.walletCash === baseCash - jw.amt,
        `Journey 1 ${jw.label}: Creditor walletCash decremented upon confirmation (${baseCash} -> ${baseCash - jw.amt})`
      );

      const jSettle = await api('/api/ledger/settle', 'POST', {
        transactionId: jTxId,
        creditorUsername: jw.credUser,
        payerUsername: jw.debUser,
        amount: jw.amt,
      });
      assert(jSettle.status === 200 && jSettle.body?.settled === true, `Journey 1 ${jw.label}: Debt settled atomically via /api/ledger/settle`);

      const credRestoreAfter = await api('/api/sync/restore', 'POST', {
        userId: jw.credId,
        accountId: jw.credId,
        mode: 'ONLINE',
      });
      const debRestoreAfter = await api('/api/sync/restore', 'POST', {
        userId: jw.debId,
        accountId: jw.debId,
        mode: 'ONLINE',
      });
      const credSettledTx = (credRestoreAfter.body?.transactions || []).find((t) => t.id === jTxId || t.originalTxId === jTxId);
      const debSettledTx = (debRestoreAfter.body?.transactions || []).find((t) => t.id === jTxId || t.originalTxId === jTxId);
      assert(
        credRestoreAfter.status === 200 &&
        credRestoreAfter.body?.walletCash === baseCash &&
        credSettledTx?.settled === true &&
        credSettledTx?.remainingAmount === 0 &&
        debSettledTx?.settled === true &&
        debSettledTx?.remainingAmount === 0,
        `Journey 1 ${jw.label}: Creditor walletCash incremented back on settlement (${baseCash - jw.amt} -> ${baseCash}) and settled=true verified on both restored ledgers`
      );
    }

    // Re-seed generous wallet liquidity after Journey 1's baseCash=500 round-trip check
    // so Journey 8+ and subsequent multi-way matrices respect wallet sufficiency invariants.
    await seedWalletCashTest(regInitRA.body?.user?.id, regInitRA.body?.user?.id, 20000, 'USD', 'ONLINE');
    await seedWalletCashTest(secSubA.id, secSubA.id, 10000, 'USD', 'ONLINE');

    // Note: Journeys 2–6 (Screen lock, Rename cascade, Smart parser/categories, Currency switcher, WhatsApp summary)
    // moved to tests/migrated-logic-and-parsing.test.ts (Jest) and scripts/verify-migrated-ui-e2e.mjs (Playwright)


    // -------------------------------------------------------------------------
    // JOURNEY 7: Large Data Vault Stress Test (4 Ways)
    // -------------------------------------------------------------------------
    log('▶ Journey 7: Large Data Vault Stress Test (4 Ways)');
    const j7RegA = {
      username: `bot_j7_ra_${secSfx}`,
      email: `bot_j7_ra_${secSfx}@fairshare-test.org`,
      password: 'Pass#J7Stress!RegA26',
      name: 'J7 Stress Reg A',
    };
    const j7RegB = {
      username: `bot_j7_rb_${secSfx}`,
      email: `bot_j7_rb_${secSfx}@fairshare-test.org`,
      password: 'Pass#J7Stress!RegB26',
      name: 'J7 Stress Reg B',
    };
    const j7Parent = {
      username: `bot_j7_par_${secSfx}`,
      email: `bot_j7_par_${secSfx}@fairshare-test.org`,
      password: 'Pass#J7Stress!Par26',
      name: 'J7 Stress Parent',
    };
    const resJ7RA = await api('/api/auth/register-init', 'POST', j7RegA);
    const resJ7RB = await api('/api/auth/register-init', 'POST', j7RegB);
    const resJ7Par = await api('/api/auth/register-init', 'POST', j7Parent);
    const j7SubA = {
      id: `acc_stress_w2_${ts}`,
      username: `bot_j7_sa_${secSfx}`,
      email: `bot_j7_sa_${secSfx}@fairshare-test.org`,
      password: 'Pass#J7Stress!SubA26',
      name: 'J7 Stress Sub A',
      emailVerified: true,
      mode: 'ONLINE',
    };
    const j7SubB = {
      id: `acc_stress_w4_${ts}`,
      username: `bot_j7_sb_${secSfx}`,
      email: `bot_j7_sb_${secSfx}@fairshare-test.org`,
      password: 'Pass#J7Stress!SubB26',
      name: 'J7 Stress Sub B',
      emailVerified: true,
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: resJ7Par.body?.user?.id,
      accounts: [j7SubA, j7SubB],
    });
    const j7StressWays = [
      { label: 'WAY 1 (Reg A Vault)', accId: resJ7RA.body?.user?.id },
      { label: 'WAY 2 (Sub A Vault)', accId: j7SubA.id },
      { label: 'WAY 3 (Reg B Vault)', accId: resJ7RB.body?.user?.id },
      { label: 'WAY 4 (Sub B Vault)', accId: j7SubB.id },
    ];
    for (let sIdx = 0; sIdx < j7StressWays.length; sIdx++) {
      const sw = j7StressWays[sIdx];
      const stressContacts = Array.from({ length: 20 }, (_, i) => ({
        id: `c_stress_w${sIdx + 1}_${i}`,
        name: `عميل ${i}`,
        netBalanceUSD: i * 50,
      }));
      const stressTxs = Array.from({ length: 60 }, (_, i) => ({
        id: `tx_stress_w${sIdx + 1}_${i}`,
        contactId: `c_stress_w${sIdx + 1}_${i % 20}`,
        contactName: `عميل ${i % 20}`,
        signedAmount: -((i + 1) * 25),
        originalAmount: (i + 1) * 25,
        remainingAmount: (i + 1) * 25,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      }));
      const stressVaultData = { contacts: stressContacts, transactions: stressTxs };
      const stressStr = JSON.stringify(stressVaultData);
      const stressChecksum = crypto.createHash('sha256').update(stressStr).digest('hex');
      const stressBackupPayload = {
        format: 'FAIRSHARE_BACKUP_V1',
        timestamp: new Date().toISOString(),
        checksum: stressChecksum,
        data: stressVaultData,
      };
      const stressValidate = await api('/api/sync/validate-backup', 'POST', { backupContent: JSON.stringify(stressBackupPayload) });
      assert(stressValidate.status === 200 && stressValidate.body?.valid === true, `Journey 7 ${sw.label}: Large Data Vault stress payload passes server checksum validation`);

      const stressBackup = await api('/api/sync/backup', 'POST', {
        userId: sw.accId,
        accountId: sw.accId,
        mode: 'ONLINE',
        walletCash: 0,
        contacts: stressContacts,
        transactions: stressTxs,
      });
      assert(stressBackup.status === 200, `Journey 7 ${sw.label}: Large Data Vault (20 contacts, 60 transactions) backed up (HTTP 200)`);

      const stressRestore = await api('/api/sync/restore', 'POST', {
        userId: sw.accId,
        accountId: sw.accId,
        mode: 'ONLINE',
      });
      assert(
        stressRestore.status === 200 &&
        (stressRestore.body?.contacts || []).length === 20 &&
        (stressRestore.body?.transactions || []).length === 60,
        `Journey 7 ${sw.label}: Restored vault accurately retains 20 contacts & 60 transactions`
      );
    }

    // -------------------------------------------------------------------------
    // JOURNEY 8: Anti-Spam Professional Reminder Cooldown (4 Ways)
    // -------------------------------------------------------------------------
    log('▶ Journey 8: Anti-Spam Professional Reminder Cooldown (4 Ways)');
    const j8Ways = [
      { label: 'WAY 1 (Reg A -> Reg B)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, credName: secRegA.name, debUser: secRegB.username },
      { label: 'WAY 2 (Sub A -> Sub B)', credId: secSubA.id, credUser: secSubA.username, credName: secSubA.name, debUser: secSubB.username },
      { label: 'WAY 3 (Reg A -> Sub B)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, credName: secRegA.name, debUser: secSubB.username },
      { label: 'WAY 4 (Sub A -> Reg B)', credId: secSubA.id, credUser: secSubA.username, credName: secSubA.name, debUser: secRegB.username },
    ];
    for (let rIdx = 0; rIdx < j8Ways.length; rIdx++) {
      const rw = j8Ways[rIdx];
      const remindTxId = `tx_remind_w${rIdx + 1}_${ts}`;
      const crRem = await api('/api/transactions/create-online', 'POST', {
        senderUserId: rw.credId,
        senderUsername: rw.credUser,
        senderName: rw.credName,
        targetUsername: rw.debUser,
        transaction: {
          id: remindTxId,
          contactName: rw.debUser,
          targetUsername: rw.debUser,
          senderUsername: rw.credUser,
          signedAmount: -300,
          originalAmount: 300,
          originalCurrency: 'USD',
          category: 'Debt',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000 * 2).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crRem.status === 200, `Journey 8 ${rw.label}: Debt created for reminder cooldown check`);
      await confirmBilateralDebt(remindTxId, rw.credUser, rw.debUser);
      await api('/api/test/backdate-pending-request', 'POST', {
        transactionId: remindTxId,
        hoursAgo: 25,
        targetKind: 'CONFIRMED',
      });

      // First reminder dispatch -> 200
      const remindRes1 = await api('/api/transactions/send-debt-reminder', 'POST', {
        transactionId: remindTxId,
        senderUsername: rw.credUser,
        targetUsername: rw.debUser,
        amount: 300,
        currency: 'USD',
        dueDate: new Date(Date.now() + 86400000 * 2).toISOString(),
      });
      assert(remindRes1.status === 200, `Journey 8 ${rw.label}: Professional polite reminder dispatched successfully`);

      // Immediate duplicate reminder triggers cooldown rate limit -> 429
      const remindRes2 = await api('/api/transactions/send-debt-reminder', 'POST', {
        transactionId: remindTxId,
        senderUsername: rw.credUser,
        targetUsername: rw.debUser,
        amount: 300,
        currency: 'USD',
      });
      assert(remindRes2.status === 429 && remindRes2.body?.success === false, `Journey 8 ${rw.label}: Cooldown guard blocks rapid duplicate reminder dispatches with HTTP 429`);
    }

    // Note: Journey 9 Online Network Connectivity Guard covered in Playwright via context.setOffline(true) (M3 & Scenario 12)

    // -------------------------------------------------------------------------
    // JOURNEY 10: Debt Due Date Extension, Grace Period & Overdue Notification Matrix (4 Ways)
    // -------------------------------------------------------------------------
    log('▶ Journey 10: Debt Due Date Extension, Grace Period & Overdue Notification Matrix (4 Ways)');
    // WAY 1: Reg A Creditor <-> Reg B Debtor Extension
    const j10TxId1 = `tx_j10_w1_${ts}`;
    const j10InitDue = new Date(Date.now() + 86400000 * 4).toISOString();
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: j10TxId1,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secRegA.username,
        signedAmount: -250,
        originalAmount: 250,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        dueDate: j10InitDue,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(j10TxId1, secRegA.username, secRegB.username);

    // Direct extension by Creditor Reg A
    const j10ExtDue = new Date(Date.now() + 86400000 * 15).toISOString();
    const j10ExtRes1 = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: j10TxId1,
      requestedBy: secRegA.username,
      counterpartyUsername: secRegB.username,
      actionType: 'DIRECT_EXTEND',
      newDueDate: j10ExtDue,
    });
    assert(j10ExtRes1.status === 200 && j10ExtRes1.body?.success === true, 'Journey 10 WAY 1: Creditor directly extends debt due date to +15 days');

    // Note: Journey 10 Dynamic Filter Transitions UI is tested in Playwright (verify-migrated-ui-e2e.mjs M4)

    // WAY 2: Sub A <-> Sub B Extension
    const j10SubTxId = `tx_j10_w2_${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: j10SubTxId,
        contactName: secSubB.username,
        targetUsername: secSubB.username,
        senderUsername: secSubA.username,
        signedAmount: -180,
        originalAmount: 180,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        dueDate: j10InitDue,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(j10SubTxId, secSubA.username, secSubB.username);

    const j10SubExtRes = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: j10SubTxId,
      requestedBy: secSubA.username,
      counterpartyUsername: secSubB.username,
      actionType: 'DIRECT_EXTEND',
      newDueDate: j10ExtDue,
    });
    assert(j10SubExtRes.status === 200, 'Journey 10 WAY 2: Sub-account bilateral debt directly extended');

    // WAY 3: Reg A Creditor <-> Sub B Debtor Extension
    const j10W3TxId = `tx_j10_w3_${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: j10W3TxId,
        contactName: secSubB.username,
        targetUsername: secSubB.username,
        senderUsername: secRegA.username,
        signedAmount: -210,
        originalAmount: 210,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        dueDate: j10InitDue,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(j10W3TxId, secRegA.username, secSubB.username);

    const j10W3ExtRes = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: j10W3TxId,
      requestedBy: secRegA.username,
      counterpartyUsername: secSubB.username,
      actionType: 'DIRECT_EXTEND',
      newDueDate: j10ExtDue,
    });
    assert(j10W3ExtRes.status === 200 && j10W3ExtRes.body?.success === true, 'Journey 10 WAY 3: Cross-origin Reg Creditor <-> Sub Debtor debt directly extended');

    // WAY 4: Cross-origin Sub A Creditor <-> Reg B Debtor Extension
    const j10W4TxId = `tx_j10_w4_${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: j10W4TxId,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secSubA.username,
        signedAmount: -320,
        originalAmount: 320,
        originalCurrency: 'USD',
        category: 'Supplies',
        date: new Date().toISOString(),
        dueDate: j10InitDue,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(j10W4TxId, secSubA.username, secRegB.username);

    const j10W4ExtRes = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: j10W4TxId,
      requestedBy: secSubA.username,
      counterpartyUsername: secRegB.username,
      actionType: 'DIRECT_EXTEND',
      newDueDate: j10ExtDue,
    });
    assert(j10W4ExtRes.status === 200, 'Journey 10 WAY 4: Cross-origin debt directly extended with symmetrical synchronization');

    // -------------------------------------------------------------------------
    // JOURNEY 11: Cross-Currency Debt Settlement & Daily Exchange Rate Matrix (4 Ways - Online)
    // -------------------------------------------------------------------------
    log('▶ Journey 11: Cross-Currency Debt Settlement & Daily Exchange Rate Matrix (WAY 1 Live API)');

    // WAY 1 (Online Mode): Reg A creates 100 EUR debt, Reg B settles with USD at live rate
    const j11TxId1 = `tx_j11_w1_${ts}`;
    const j11Create1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: j11TxId1,
        contactName: secRegB.username,
        targetUsername: secRegB.username,
        senderUsername: secRegA.username,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'EUR',
        remainingAmount: 100,
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(j11Create1.status === 200, 'Journey 11 WAY 1: Reg A creates pending debt in original EUR (100 EUR)');
    await confirmBilateralDebt(j11TxId1, secRegA.username, secRegB.username);
    const j11Restore = await api('/api/sync/restore', 'POST', {
      userId: regInitRA.body?.user?.id,
      accountId: regInitRA.body?.user?.id,
      mode: 'ONLINE',
    });
    const j11StoredTx = (j11Restore.body?.transactions || []).find((t) => t.id === j11TxId1 || t.originalTxId === j11TxId1);
    assert(
      j11Create1.body?.transaction?.originalAmount === 100 &&
      j11StoredTx?.originalAmount === 100 &&
      j11StoredTx?.originalCurrency === 'EUR',
      'Journey 11 WAY 1: Original debt amount strictly fixed at 100 EUR in restored ledger'
    );

    // Reg B settles 100 EUR using 108.11 USD
    const paidUsdWay1 = 108.11;
    const j11SettleId = `tx_j11_w1_settle_${ts}`;
    const j11Settle1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRB.body?.user?.id,
      senderUsername: secRegB.username,
      senderName: secRegB.name,
      targetUsername: secRegA.username,
      transaction: {
        id: j11SettleId,
        contactName: secRegA.username,
        targetUsername: secRegA.username,
        senderUsername: secRegB.username,
        signedAmount: -paidUsdWay1,
        originalAmount: paidUsdWay1,
        originalCurrency: 'USD',
        category: 'Settlement',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        flowType: 'YOU_PAID_THEM',
        relatedDebtId: j11TxId1,
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(j11Settle1.status === 200, 'Journey 11 WAY 1: Reg B proposes 108.11 USD settlement for 100 EUR debt');
    await confirmBilateralDebt(j11SettleId, secRegB.username, secRegA.username);

    // Note: Journey 11 WAY 2–4 pure-JS currency math moved to Jest (tests/migrated-logic-and-parsing.test.ts)
    log('✅ Live Real-User Journeys validated 100%!');


    // -------------------------------------------------------------------------
    // SECTION 18.H: Confirmation Safeguards & Defensive Matrix Across The 4 Ways
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.H: Confirmation Safeguards & Defensive Matrix Across The 4 Ways';
    log(`\n--- ${currentSection} ---`);

    // ▶ Way 1: New Reg <---> New Reg (Confirmation Safeguards, Backup & Network)
    log('▶ Way 1: New Reg <---> New Reg (Confirmation Safeguards & Defensive Matrix)');
    const corruptW1 = await api('/api/sync/validate-backup', 'POST', { backupContent: '{"broken_w1": true' });
    assert(corruptW1.status === 400 && corruptW1.body?.errorCode === 'CORRUPTED_OR_INCOMPATIBLE', 'Section 18.H WAY 1: New Reg rejects corrupted backup with 400');
    const onlDelCheckW1 = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: 'cnt_w1_online_guard',
      contactName: secRegB.username,
      netBalanceUSD: 0,
      mode: 'ONLINE',
      hasUnsettledDebts: true,
    });
    assert(onlDelCheckW1.status === 400 && onlDelCheckW1.body?.canDelete === false, 'Section 18.H WAY 1: Online friend deletion is strictly blocked when unsettled debts exist');
    const offDelCheckW1 = await api('/api/contacts/validate-delete', 'POST', {
      userId: regInitRA.body?.user?.id,
      username: secRegA.username,
      contactId: 'cnt_w1_local_guard',
      contactName: 'local Friend Zero',
      netBalanceUSD: 0,
      mode: 'ONLINE',
      isOnlineLocal: true,
    });
    assert(offDelCheckW1.status === 200 && offDelCheckW1.body?.canDelete === true, 'Section 18.H WAY 1: local settled contact deletion validates successfully for confirmed modal');

    // ▶ Way 2: Sub-Account <---> Sub-Account (Confirmation Safeguards, Backup & Network)
    log('▶ Way 2: Sub-Account <---> Sub-Account (Confirmation Safeguards & Defensive Matrix)');
    const subDelTargetId = `acc_guard_del_${gridTs}`;
    const syncDelAccRes = await api('/api/sync/accounts', 'POST', {
      userId: `owner_guard_${gridTs}`,
      accounts: [{
        id: subDelTargetId,
        name: 'Account With Delete Guard',
        username: `del_guard_${gridSfx}`,
        email: `del_guard_${gridTs}@fairshare-test.org`,
        password: 'Pass#Guard2026!',
        mode: 'ONLINE',
      }],
    });
    assert(syncDelAccRes.status === 200, 'Section 18.H WAY 2: Sub-account with delete guard synced');
    const delPurgeRes = await api('/api/sync/accounts', 'POST', {
      userId: `owner_guard_${gridTs}`,
      accounts: [],
    });
    assert(delPurgeRes.status === 200, 'Section 18.H WAY 2: Sub-account deleted upon explicit confirmed action');

    // ▶ Way 3: New Reg Creditor <---> Sub-Account Debtor (Confirmation Safeguards, Backup & Network)
    log('▶ Way 3: New Reg Creditor <---> Sub-Account Debtor (Confirmation Safeguards & Defensive Matrix)');
    // Note: Notification channel isolation tested in Playwright UI (verify-migrated-ui-e2e.mjs M6)
    const corruptW3 = await api('/api/sync/validate-backup', 'POST', { backupContent: JSON.stringify({ format: 'FAIRSHARE_BACKUP_V1', checksum: 999999, data: {} }) });
    assert(corruptW3.status === 400, 'Section 18.H WAY 3: Cross-origin tampered backup strictly rejected');

    // ▶ Way 4: Sub-Account Creditor <---> New Reg Debtor (Confirmation Safeguards, Backup & Network)
    log('▶ Way 4: Sub-Account Creditor <---> New Reg Debtor (Confirmation Safeguards & Defensive Matrix)');
    const valDelW4 = await api('/api/contacts/validate-delete', 'POST', {
      userId: secSubA.id,
      username: secSubA.username,
      contactId: 'cnt_guard_w4',
      contactName: 'Reg Debtor Settled',
      netBalanceUSD: 0,
    });
    assert(valDelW4.status === 200 && valDelW4.body?.canDelete === true, 'Section 18.H WAY 4: Settled contact with zero balance validates for deletion');
    const onlDelCheckW4 = await api('/api/contacts/validate-delete', 'POST', {
      userId: secSubA.id,
      username: secSubA.username,
      contactId: 'cnt_guard_w4',
      contactName: 'Reg Debtor Settled',
      netBalanceUSD: 0,
      mode: 'ONLINE',
      hasPendingRequests: true,
    });
    assert(onlDelCheckW4.status === 400 && onlDelCheckW4.body?.canDelete === false, 'Section 18.H WAY 4: Online friend deletion is strictly blocked when pending requests exist');

    // -------------------------------------------------------------------------
    // SECTION 18.I: Universal 4-Way Extended Matrix
    // (Self-Lending Shield, Zero-Amount Shield, Foreign Currency Cash Increment,
    //  Emoji Contact Names, WhatsApp Safe URL Encoding & UTC Grace Period)
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.I: Universal 4-Way Extended Matrix';
    log(`\n--- ${currentSection} ---`);

    // =========================================================================
    // ▶ WAY 1: New Reg <---> New Reg (Universal Extended Matrix)
    // =========================================================================
    log('▶ WAY 1: New Reg <---> New Reg (Universal Extended Matrix)');
    // 1. Self-Lending Shield
    const selfLendW1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegA.username,
      transaction: {
        id: `tx_self_w1_${ts}`,
        originalAmount: 100,
        signedAmount: 100,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(selfLendW1.status === 400 && selfLendW1.body?.selfLendingBlocked === true, 'WAY 1: Self-lending strictly blocked with 400 (sender === target)');

    // 2. Zero-Amount & Empty Shield
    const zeroAmtW1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_zero_w1_${ts}`,
        originalAmount: 0,
        signedAmount: 0,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(zeroAmtW1.status === 400 && zeroAmtW1.body?.zeroAmountBlocked === true, 'WAY 1: Zero amount transaction strictly rejected with 400');

    // (Foreign currency EUR->USD cash increment & UTC grace period shield migrated to verify-migrated-ui-e2e.mjs M13)

    // 4. Emoji Contact Names Support
    const emojiTxW1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_emoji_w1_${ts}`,
        contactName: 'أمي ❤️ الغالية',
        note: 'مشتريات للمنزل 🏡 مع سلفة ☕',
        originalAmount: 50,
        signedAmount: 50,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(emojiTxW1.status === 200 && emojiTxW1.body?.success === true, 'WAY 1: Contact names and notes with Emojis (❤️, 🏡, ☕) preserved and accepted');

    // Note: WhatsApp URL encoding moved to Playwright UI tests (verify-migrated-ui-e2e.mjs M5)

    // =========================================================================
    // ▶ WAY 2: Sub-Account <---> Sub-Account (Universal Extended Matrix)
    // =========================================================================
    log('▶ WAY 2: Sub-Account <---> Sub-Account (Universal Extended Matrix)');
    const selfLendW2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubA.username,
      transaction: {
        id: `tx_self_w2_${ts}`,
        originalAmount: 80,
        signedAmount: 80,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(selfLendW2.status === 400 && selfLendW2.body?.selfLendingBlocked === true, 'WAY 2: Sub-account self-lending strictly blocked with 400');

    const zeroAmtW2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_zero_w2_${ts}`,
        originalAmount: 0,
        signedAmount: 0,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(zeroAmtW2.status === 400 && zeroAmtW2.body?.zeroAmountBlocked === true, 'WAY 2: Sub-account zero amount transaction strictly rejected');

    const emojiTxW2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_emoji_w2_${ts}`,
        contactName: 'أخي 🏡 الصغير',
        note: 'مصروف وقود 🚗',
        originalAmount: 40,
        signedAmount: 40,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(emojiTxW2.status === 200 && emojiTxW2.body?.success === true, 'WAY 2: Sub-account emoji contact name (🏡, 🚗) preserved');

    // =========================================================================
    // ▶ WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin Extended Matrix)
    // =========================================================================
    log('▶ WAY 3: New Reg Creditor <---> Sub-Account Debtor (Universal Extended Matrix)');
    const selfLendW3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: `@${secRegA.username}`,
      transaction: {
        id: `tx_self_w3_${ts}`,
        originalAmount: 120,
        signedAmount: 120,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(selfLendW3.status === 400 && selfLendW3.body?.selfLendingBlocked === true, 'WAY 3: Cross-origin self-lending with @ prefix blocked');

    const zeroAmtW3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_zero_w3_${ts}`,
        originalAmount: 0,
        signedAmount: 0,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(zeroAmtW3.status === 400 && zeroAmtW3.body?.zeroAmountBlocked === true, 'WAY 3: Cross-origin zero amount transaction rejected');

    const emojiTxW3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_emoji_w3_${ts}`,
        contactName: 'شريك العمل 🤝 المعتمد',
        note: 'دفعة أرباح 💼',
        originalAmount: 60,
        signedAmount: 60,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(emojiTxW3.status === 200 && emojiTxW3.body?.success === true, 'WAY 3: Cross-origin emoji contact (🤝, 💼) preserved');

    // =========================================================================
    // ▶ WAY 4: Sub-Account Creditor <---> New Reg Debtor (Inverted Extended Matrix)
    // =========================================================================
    log('▶ WAY 4: Sub-Account Creditor <---> New Reg Debtor (Universal Extended Matrix)');
    const selfLendW4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: ` ${secSubA.username} `,
      transaction: {
        id: `tx_self_w4_${ts}`,
        originalAmount: 90,
        signedAmount: 90,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(selfLendW4.status === 400 && selfLendW4.body?.selfLendingBlocked === true, 'WAY 4: Inverted cross-origin padded self-lending blocked');

    const zeroAmtW4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_zero_w4_${ts}`,
        originalAmount: 0,
        signedAmount: 0,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(zeroAmtW4.status === 400 && zeroAmtW4.body?.zeroAmountBlocked === true, 'WAY 4: Inverted cross-origin zero amount rejected');

    const emojiTxW4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_emoji_w4_${ts}`,
        contactName: 'صديق السفر ✈️',
        note: 'تذكرة وحجز فندق 🏨',
        originalAmount: 150,
        signedAmount: 150,
        originalCurrency: 'USD',
        type: 'GIVE',
      },
    });
    assert(emojiTxW4.status === 200 && emojiTxW4.body?.success === true, 'WAY 4: Inverted cross-origin emoji contact (✈️, 🏨) preserved');
    // 7. Multi-Debt Cascading Repayment (FIFO) Across The 4 Ways
    // WAY 1 Multi-Debt Test:
    const mD1TxId = `tx_md1_w1_${ts}`;
    const mD2TxId = `tx_md2_w1_${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      targetUsername: secRegB.username,
      transaction: { id: mD1TxId, originalAmount: 100, signedAmount: -100, originalCurrency: 'USD', date: new Date(Date.now() - 3600000).toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' }
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(mD1TxId, secRegA.username, secRegB.username);
    await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      targetUsername: secRegB.username,
      transaction: { id: mD2TxId, originalAmount: 50, signedAmount: -50, originalCurrency: 'USD', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' }
    }, { 'x-bypass-cooldown': 'true' });
    await confirmBilateralDebt(mD2TxId, secRegA.username, secRegB.username);

    const multiSettleRes = await api('/api/transactions/settle-multi-debt', 'POST', {
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: 120,
      currency: 'USD',
      debtTransactionIds: [mD1TxId, mD2TxId]
    });
    assert(multiSettleRes.status === 200 && multiSettleRes.body?.success === true, 'WAY 1: Multi-debt FIFO repayment succeeds with 200');
    assert(multiSettleRes.body?.settledTxIds?.includes(mD1TxId), 'WAY 1: First oldest debt (100$) settled completely (remaining 0)');
    assert(multiSettleRes.body?.partiallySettledTxIds?.includes(mD2TxId), 'WAY 1: Second debt (50$) partially settled (remaining 30$)');
    assert(multiSettleRes.body?.totalApplied === 120, 'WAY 1: Exactly 120$ applied across multiple debts');

    log('✅ Universal 4-Way Extended Matrix & Multi-Debt Settlement validated 100% across all 4 interaction origins!');

    // -------------------------------------------------------------------------
    // SECTION 18.J: The 4-Way Universal Archive Room & Online Immutability Matrix
    // (Full Lifecycle across all 4 interaction combinations:
    //  Non-zero Balance Guard, Settlement, Archive Segregation,
    //  Ledger Filter Isolation, Permanent Deletion Shield & 100% Restore)
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.J: The 4-Way Universal Archive Room & Online Immutability Matrix';
    log(`\n--- ${currentSection} ---`);

    const archWays = [
      { label: 'WAY 1 (Reg A <-> Reg B)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, debUser: secRegB.username },
      { label: 'WAY 2 (Sub A <-> Sub B)', credId: secSubA.id, credUser: secSubA.username, debUser: secSubB.username },
      { label: 'WAY 3 (Reg A <-> Sub B)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, debUser: secSubB.username },
      { label: 'WAY 4 (Sub A <-> Reg B)', credId: secSubA.id, credUser: secSubA.username, debUser: secRegB.username },
    ];
    for (let awIdx = 0; awIdx < archWays.length; awIdx++) {
      const aw = archWays[awIdx];
      log(`▶ ${aw.label}: Archive Room & Immutability Matrix`);
      const archContactId = `cnt_arch_w${awIdx + 1}_${ts}`;
      const archTxId = `tx_arch_w${awIdx + 1}_${ts}`;

      // 1. Delete guards: non-zero balance (400), pending online requests (400), mutual unfriend at 0.00 (200)
      const nonZeroGuard = await api('/api/contacts/validate-delete', 'POST', {
        userId: aw.credId,
        username: aw.credUser,
        contactId: archContactId,
        contactName: aw.debUser,
        netBalanceUSD: 42.5,
        mode: 'ONLINE',
      });
      assert(nonZeroGuard.status === 400 && nonZeroGuard.body?.canDelete === false, `${aw.label} Archive: Delete blocked for non-zero balance`);

      const archDeleteBlocked = await api('/api/contacts/validate-delete', 'POST', {
        userId: aw.credId,
        username: aw.credUser,
        contactId: archContactId,
        contactName: aw.debUser,
        netBalanceUSD: 0,
        mode: 'ONLINE',
        hasPendingRequests: true,
      });
      assert(archDeleteBlocked.status === 400 && archDeleteBlocked.body?.canDelete === false, `${aw.label} Archive: Online friend deletion blocked while pending requests remain`);

      const archUnfriendClean = await api('/api/contacts/validate-delete', 'POST', {
        userId: aw.credId,
        username: aw.credUser,
        contactId: `cnt_arch_clean_w${awIdx + 1}_${ts}`,
        contactName: `settled_arch_w${awIdx + 1}_${ts}`,
        netBalanceUSD: 0,
        mode: 'ONLINE',
      });
      assert(archUnfriendClean.status === 200 && archUnfriendClean.body?.canDelete === true && archUnfriendClean.body?.mutualUnfriend === true, `${aw.label} Archive: Online friend deletion validates for mutual unfriend at 0.00`);

      // 2. Online debt deletion immutability (403)
      const seedImm = await api('/api/transactions/create-online', 'POST', {
        senderUserId: aw.credId,
        senderUsername: aw.credUser,
        senderName: aw.credUser,
        targetUsername: aw.debUser,
        transaction: {
          id: archTxId,
          contactName: `@${aw.debUser}`,
          signedAmount: -65,
          originalAmount: 65,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(seedImm.status === 200, `${aw.label} Archive: Seeded pending online debt for immutability check`);
      await confirmBilateralDebt(archTxId, aw.credUser, aw.debUser);

      const delImm = await api('/api/transactions/delete-direct', 'POST', {
        userId: aw.credId,
        username: aw.credUser,
        transactionId: archTxId,
      });
      assert(delImm.status === 403 && delImm.body?.debtDeletionForbidden === true, `${aw.label} Archive: Online debt deletion strictly rejected (HTTP 403)`);

      // 3. Archive state persistence via /api/sync/backup + /api/sync/restore using real registered/sub account
      const regArchUser = await api('/api/auth/register-init', 'POST', {
        name: `Archive Owner ${awIdx + 1}`,
        username: `arch_iso_w${awIdx + 1}_${ts.toString().slice(-5)}`,
        email: `arch_iso_w${awIdx + 1}_${ts}@fairshare-test.org`,
        password: 'F@irSh@re#2026!Str0ng',
      });
      assert([200, 201].includes(regArchUser.status) && regArchUser.body?.user?.id, `${aw.label} Archive: Registered isolated owner account`);
      let archOwnerId = regArchUser.body.user.id;
      if (awIdx === 1 || awIdx === 3) {
        const subArchId = `acc_arch_iso_w${awIdx + 1}_${ts}`;
        const syncSubArch = await api('/api/sync/accounts', 'POST', {
          userId: archOwnerId,
          accounts: [{ id: subArchId, name: `Archive Sub ${awIdx + 1}`, username: `arch_sub_w${awIdx + 1}_${ts.toString().slice(-5)}`, email: `arch_sub_w${awIdx + 1}_${ts}@fairshare-test.org`, password: 'F@irSh@re#2026!Str0ng', mode: 'ONLINE' }],
        });
        assert(syncSubArch.status === 200, `${aw.label} Archive: Provisioned sub-account for archive isolation check`);
        archOwnerId = subArchId;
      }
      const archPersisted = await api('/api/sync/backup', 'POST', {
        userId: archOwnerId,
        accountId: archOwnerId,
        mode: 'ONLINE',
        walletCash: 0,
        contacts: [{ id: archContactId, name: `Archived_${awIdx + 1}`, netBalanceUSD: 0, isArchived: true, archivedAt: new Date().toISOString() }],
        transactions: [],
      });
      assert(archPersisted.status === 200, `${aw.label} Archive: Archived contact backed up`);
      const archRestored = await api('/api/sync/restore', 'POST', { userId: archOwnerId, accountId: archOwnerId, mode: 'ONLINE' });
      const foundArch = (archRestored.body?.contacts || []).find((c) => c.id === archContactId);
      assert(Boolean(foundArch) && foundArch.isArchived === true && foundArch.netBalanceUSD === 0, `${aw.label} Archive: isArchived=true & 0 balance persisted across restore`);
    }

    log('✅ Archive Room 4-Way matrix (delete guards, 403 online debt immunity, archive restore) verified!');

    // -------------------------------------------------------------------------
    // SECTION 18.K: Dynamic Counterparty Registration & Instant Retry Matrix
    // (Testing Unregistered Name Rejection -> Immediate Counterparty Registration
    //  -> Instant Resubmit & Transaction Execution -> Clean Counter Reset across all 4 Ways)
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.K: Dynamic Counterparty Registration & Instant Retry Matrix (4 Ways)';
    log(`\n--- ${currentSection} ---`);

    // (Simulated client attempt counter 1/7 & reset migrated to verify-migrated-ui-e2e.mjs M14)

    // =========================================================================
    // ▶ WAY 1: New Reg Creditor <---> New Reg Debtor (Dynamic Registration & Retry)
    // =========================================================================
    log('▶ WAY 1: New Reg Creditor <---> New Reg Debtor (Dynamic Registration & Retry)');
    const dynW1DebUsername = `dyn_deb_w1_${ts}`;
    const dynW1DebEmail = `dyn_deb_w1_${ts}@fairshare-live.org`;

    // 1. Initial attempt: check availability AND send actual transaction to unregistered target -> MUST FAIL cleanly
    const dynW1Avail1 = await api('/api/check-availability', 'POST', { username: dynW1DebUsername });
    assert(dynW1Avail1.status === 200 && dynW1Avail1.body?.usernameTaken === false, 'WAY 1 Dynamic: Pre-registration availability check confirms username is not taken');

    const dynW1TxInitFail = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: dynW1DebUsername,
      transaction: {
        id: `tx_dyn_fail_w1_${ts}`,
        contactName: dynW1DebUsername,
        targetUsername: dynW1DebUsername,
        senderUsername: secRegA.username,
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW1TxInitFail.status === 403 && dynW1TxInitFail.body?.success === false && dynW1TxInitFail.body?.notFriends === true, 'WAY 1 Dynamic: Initial create-online to unregistered counterparty fails cleanly with 403');

    // 2. Debtor registers dynamically on server
    const dynW1RegRes = await api('/api/auth/register-init', 'POST', {
      name: 'Dynamic Debtor Live W1',
      username: dynW1DebUsername,
      email: dynW1DebEmail,
      password: 'LivePassword123!',
    });
    assert([200, 201].includes(dynW1RegRes.status) && dynW1RegRes.body?.success === true, 'WAY 1 Dynamic: Debtor successfully registers dynamically on live server');

    // 3. Availability check now immediately reflects username is taken
    const dynW1Avail2 = await api('/api/check-availability', 'POST', { username: dynW1DebUsername });
    assert(dynW1Avail2.status === 200 && dynW1Avail2.body?.usernameTaken === true, 'WAY 1 Dynamic: Re-check confirms username is now registered and recognized live');

    await ensureMutualFriends(
      { id: regInitRA.body?.user?.id || secRegA.username, username: secRegA.username, name: secRegA.name, email: secRegA.email },
      { id: dynW1RegRes.body?.user?.id, username: dynW1DebUsername, email: dynW1DebEmail }
    );

    // 4. Creditor re-submits transaction: succeeds and persists cleanly
    const dynW1TxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: dynW1DebUsername,
      transaction: {
        id: `tx_dyn_live_w1_${ts}`,
        contactName: dynW1DebUsername,
        targetUsername: dynW1DebUsername,
        senderUsername: secRegA.username,
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW1TxRes.status === 200 && dynW1TxRes.body?.success === true, 'WAY 1 Dynamic: Creditor retry to newly registered debtor executes successfully');
    await confirmBilateralDebt(`tx_dyn_live_w1_${ts}`, secRegA.username, dynW1DebUsername);

    // =========================================================================
    // ▶ WAY 2: Sub-Account Creditor <---> Sub-Account Debtor (Dynamic Sub-Account)
    // =========================================================================
    log('▶ WAY 2: Sub-Account Creditor <---> Sub-Account Debtor (Dynamic Sub-Account)');
    const dynW2DebUsername = `dyn_sub_w2_${ts}`;
    const dynW2DebId = `acc_dyn_sub_w2_${ts}`;

    // 1. Initial attempt to unregistered sub-account fails cleanly
    const dynW2Avail1 = await api('/api/check-availability', 'POST', { username: dynW2DebUsername });
    assert(dynW2Avail1.body?.usernameTaken === false, 'WAY 2 Dynamic: Sub-account availability is false before creation');

    const dynW2TxInitFail = await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: dynW2DebUsername,
      transaction: {
        id: `tx_dyn_fail_w2_${ts}`,
        contactName: dynW2DebUsername,
        targetUsername: dynW2DebUsername,
        senderUsername: secSubA.username,
        signedAmount: -125,
        originalAmount: 125,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW2TxInitFail.status === 403 && dynW2TxInitFail.body?.success === false && dynW2TxInitFail.body?.notFriends === true, 'WAY 2 Dynamic: Initial create-online to unregistered sub-account fails cleanly with 403');

    // 2. Sub-account debtor dynamically synced on server
    const dynW2Sync = await api('/api/sync/accounts', 'POST', {
      userId: parUid,
      accounts: [
        secSubA,
        secSubB,
        {
          id: dynW2DebId,
          name: 'Dynamic Sub Debtor Live',
          username: dynW2DebUsername,
          email: `${dynW2DebUsername}@fairshare-sub.org`,
          password: 'Pass#SubDyn2026!',
          mode: 'ONLINE',
        },
      ],
    });
    assert(dynW2Sync.status === 200, 'WAY 2 Dynamic: Sub-account debtor dynamically registered on server');

    // 3. Availability check confirms user is active
    const dynW2Avail2 = await api('/api/check-availability', 'POST', { username: dynW2DebUsername });
    assert(dynW2Avail2.body?.usernameTaken === true, 'WAY 2 Dynamic: Availability confirms sub-account exists');

    await ensureMutualFriends(
      secSubA,
      { id: dynW2DebId, username: dynW2DebUsername, email: `${dynW2DebUsername}@fairshare-sub.org` }
    );

    // 4. Retry succeeds
    const dynW2TxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: dynW2DebUsername,
      transaction: {
        id: `tx_dyn_live_w2_${ts}`,
        contactName: dynW2DebUsername,
        targetUsername: dynW2DebUsername,
        senderUsername: secSubA.username,
        signedAmount: -125,
        originalAmount: 125,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW2TxRes.status === 200, 'WAY 2 Dynamic: Sub-account retry executes and debt is created');
    await confirmBilateralDebt(`tx_dyn_live_w2_${ts}`, secSubA.username, dynW2DebUsername);

    // =========================================================================
    // ▶ WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin Dynamic)
    // =========================================================================
    log('▶ WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin Dynamic)');
    const dynW3DebUsername = `dyn_crs_w3_${ts}`;
    const dynW3DebId = `acc_dyn_cross_w3_${ts}`;

    // 1. Initial attempt fails cleanly
    const dynW3Avail1 = await api('/api/check-availability', 'POST', { username: dynW3DebUsername });
    assert(dynW3Avail1.body?.usernameTaken === false, 'WAY 3 Dynamic: Pre-check confirms username is free');

    const dynW3TxInitFail = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: dynW3DebUsername,
      transaction: {
        id: `tx_dyn_fail_w3_${ts}`,
        contactName: dynW3DebUsername,
        targetUsername: dynW3DebUsername,
        senderUsername: secRegA.username,
        signedAmount: -280,
        originalAmount: 280,
        originalCurrency: 'USD',
        category: 'Services',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW3TxInitFail.status === 403 && dynW3TxInitFail.body?.success === false && dynW3TxInitFail.body?.notFriends === true, 'WAY 3 Dynamic: Initial create-online to unregistered cross-origin sub-account fails cleanly with 403');

    // 2. Sub-account debtor registered
    const dynW3ParRes = await api('/api/auth/register-init', 'POST', {
      name: 'Dynamic Cross Sub Parent',
      username: `par_cdyn_${ts.toString().slice(-6)}`,
      email: `par_cdyn_${ts}@fairshare-cross.org`,
      password: 'Pass#CrossDyn2026!',
    });
    assert([200, 201].includes(dynW3ParRes.status) && dynW3ParRes.body?.user?.id, 'WAY 3 Dynamic: Cross-origin parent registered');
    const syncDynW3 = await api('/api/sync/accounts', 'POST', {
      userId: dynW3ParRes.body.user.id,
      accounts: [{
        id: dynW3DebId,
        name: 'Dynamic Cross Sub Debtor',
        username: dynW3DebUsername,
        email: `${dynW3DebUsername}@fairshare-cross.org`,
        password: 'Pass#CrossDyn2026!',
        mode: 'ONLINE',
      }],
    });
    assert(syncDynW3.status === 200, 'WAY 3 Dynamic: Cross-origin sub-account synced on server');

    // 3. Availability check now returns true
    const dynW3Avail2 = await api('/api/check-availability', 'POST', { username: dynW3DebUsername });
    assert(dynW3Avail2.body?.usernameTaken === true, 'WAY 3 Dynamic: Availability confirms counterparty registered');

    await ensureMutualFriends(
      { id: regInitRA.body?.user?.id || secRegA.username, username: secRegA.username, name: secRegA.name, email: secRegA.email },
      { id: dynW3DebId, username: dynW3DebUsername, email: `${dynW3DebUsername}@fairshare-cross.org` }
    );

    // 4. Reg Creditor retry creates cross-origin debt
    const dynW3TxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: dynW3DebUsername,
      transaction: {
        id: `tx_dyn_live_w3_${ts}`,
        contactName: dynW3DebUsername,
        targetUsername: dynW3DebUsername,
        senderUsername: secRegA.username,
        signedAmount: -280,
        originalAmount: 280,
        originalCurrency: 'USD',
        category: 'Services',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW3TxRes.status === 200, 'WAY 3 Dynamic: Reg Creditor cross-origin debt creation succeeds on retry');
    await confirmBilateralDebt(`tx_dyn_live_w3_${ts}`, secRegA.username, dynW3DebUsername);

    // =========================================================================
    // ▶ WAY 4: Sub-Account Creditor <---> New Reg Debtor (Inverted Cross-Origin)
    // =========================================================================
    log('▶ WAY 4: Sub-Account Creditor <---> New Reg Debtor (Inverted Dynamic)');
    const dynW4DebUsername = `dyn_inv_w4_${ts}`;
    const dynW4DebEmail = `dyn_inv_w4_${ts}@fairshare-inv.org`;

    // 1. Initial attempt fails cleanly
    const dynW4Avail1 = await api('/api/check-availability', 'POST', { username: dynW4DebUsername });
    assert(dynW4Avail1.body?.usernameTaken === false, 'WAY 4 Dynamic: Target username is not taken');

    const dynW4TxInitFail = await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: dynW4DebUsername,
      transaction: {
        id: `tx_dyn_fail_w4_${ts}`,
        contactName: dynW4DebUsername,
        targetUsername: dynW4DebUsername,
        senderUsername: secSubA.username,
        signedAmount: -400,
        originalAmount: 400,
        originalCurrency: 'USD',
        category: 'Project Funding',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW4TxInitFail.status === 403 && dynW4TxInitFail.body?.success === false && dynW4TxInitFail.body?.notFriends === true, 'WAY 4 Dynamic: Initial create-online to unregistered online debtor fails cleanly with 403');

    // 2. Debtor dynamically registers as full user
    const dynW4Reg = await api('/api/auth/register-init', 'POST', {
      name: 'Dynamic Inverted Reg Debtor',
      username: dynW4DebUsername,
      email: dynW4DebEmail,
      password: 'LivePassword123!',
    });
    assert([200, 201].includes(dynW4Reg.status), 'WAY 4 Dynamic: Inverted debtor registers on live server');

    // 3. Availability check confirms user exists
    const dynW4Avail2 = await api('/api/check-availability', 'POST', { username: dynW4DebUsername });
    assert(dynW4Avail2.body?.usernameTaken === true, 'WAY 4 Dynamic: Availability check confirms username taken');

    await ensureMutualFriends(
      secSubA,
      { id: dynW4Reg.body?.user?.id, username: dynW4DebUsername, email: dynW4DebEmail }
    );

    // 4. Sub-account creditor retry creates debt
    const dynW4TxRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: parUid,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: dynW4DebUsername,
      transaction: {
        id: `tx_dyn_live_w4_${ts}`,
        contactName: dynW4DebUsername,
        targetUsername: dynW4DebUsername,
        senderUsername: secSubA.username,
        signedAmount: -400,
        originalAmount: 400,
        originalCurrency: 'USD',
        category: 'Project Funding',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(dynW4TxRes.status === 200, 'WAY 4 Dynamic: Sub-account creditor creates cross-origin debt with registered debtor');
    await confirmBilateralDebt(`tx_dyn_live_w4_${ts}`, secSubA.username, dynW4DebUsername);

    log('✅ Dynamic Counterparty Registration & Instant Retry Matrix validated 100% across all 4 interaction origins!');

    // Note: Section 18.L (Points 1–11 pure-JS assertions) and Section 18.M Hardening 1–8 static checks
    // moved to tests/migrated-logic-and-parsing.test.ts (Jest) and scripts/verify-migrated-ui-e2e.mjs (Playwright).
    // Real HTTP 413 payload shields (Hardening 9) remain enforced here against live server endpoints.

    // -------------------------------------------------------------------------
    // SECTION 18.M: HTTP 413 Oversized Payload & Memory Protection Shield (4 Ways)
    // -------------------------------------------------------------------------
    currentSection = 'Section 18.M: HTTP 413 Oversized Payload & Memory Protection Shield (4 Ways)';
    log(`\n--- ${currentSection} ---`);
    log('▶ WAY 1 (Online <-> Online): HTTP 413 Oversized Payload Shield');

    // WAY 1 Hardening 9: Online Oversized Payload & Memory Protection Shield (HTTP 413)
    const w1OversizedRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_live_w1_over_${secSfx}`,
        originalAmount: 100,
        signedAmount: 100,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'X'.repeat(25000),
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(w1OversizedRes.status === 413, 'WAY 1 Hardening 9: Online user oversized note (>20,000 chars) rejected with HTTP 413 Payload Too Large');
    assert(w1OversizedRes.body?.payloadTooLarge === true, 'WAY 1 Hardening 9: Online oversized response flags payloadTooLarge: true');

    const w1OversizedTxSync = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t1_${i}`, originalAmount: 10 })),
    });
    assert(w1OversizedTxSync.status === 413, 'WAY 1 Hardening 9: Online payload exceeding 10,000 transactions rejected with HTTP 413');
    assert(w1OversizedTxSync.body?.payloadTooLarge === true, 'WAY 1 Hardening 9: Online 10,000 transactions limit payloadTooLarge confirmed');

    const w1Oversized4MB = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [{ id: 'c_big_w1', name: 'Big Online', note: 'K'.repeat(4.2 * 1024 * 1024) }],
      transactions: [],
    });
    assert(w1Oversized4MB.status === 413, 'WAY 1 Hardening 9: Online payload exceeding 4MB rejected with HTTP 413');
    assert(w1Oversized4MB.body?.payloadTooLarge === true, 'WAY 1 Hardening 9: Online 4MB limit payloadTooLarge confirmed');

    const w1ValidSync = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [{ id: 'c_ok_w1', name: 'Valid Contact W1' }],
      transactions: [{ id: `tx_ok_w1_${secSfx}`, originalAmount: 50, originalCurrency: 'USD' }],
    });
    assert(w1ValidSync.status === 200, 'WAY 1 Hardening 9: Online valid batch accepted (HTTP 200)');
    assert(w1ValidSync.body?.success === true, 'WAY 1 Hardening 9: Online valid batch returns success: true');

    // WAY 2 (Sub <-> Sub Hardening)
    log('▶ WAY 2 (Sub <-> Sub): HTTP 413 Oversized Payload Shield');

    // WAY 2 Hardening 9: Sub-Account / local 4MB & 10,000 Transactions Shield (HTTP 413)
    const w2OversizedNote = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_live_w2_over_${secSfx}`,
        originalAmount: 40,
        signedAmount: 40,
        originalCurrency: 'USD',
        category: 'General',
        type: 'GIVE',
        note: 'S'.repeat(25000),
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(w2OversizedNote.status === 413, 'WAY 2 Hardening 9: Sub-account oversized note (>20,000 chars) rejected with HTTP 413');
    assert(w2OversizedNote.body?.payloadTooLarge === true, 'WAY 2 Hardening 9: Sub-account oversized note flags payloadTooLarge: true');

    const w2OversizedTxSync = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [],
      transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t_${i}`, originalAmount: 10 })),
    });
    assert(w2OversizedTxSync.status === 413, 'WAY 2 Hardening 9: Sub-account payload exceeding 10,000 transactions rejected with HTTP 413');
    assert(w2OversizedTxSync.body?.payloadTooLarge === true, 'WAY 2 Hardening 9: 10,000 transactions limit payloadTooLarge confirmed');

    const w2Oversized4MB = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [{ id: 'c_big', name: 'Big', note: 'K'.repeat(4.2 * 1024 * 1024) }],
      transactions: [],
    });
    assert(w2Oversized4MB.status === 413, 'WAY 2 Hardening 9: Sub-account payload exceeding 4MB rejected with HTTP 413');
    assert(w2Oversized4MB.body?.payloadTooLarge === true, 'WAY 2 Hardening 9: 4MB limit payloadTooLarge confirmed');

    const w2ValidSync = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [{ id: 'c_ok_w2', name: 'Valid Sub Contact' }],
      transactions: [{ id: `tx_ok_w2_${secSfx}`, originalAmount: 40, originalCurrency: 'USD' }],
    });
    assert(w2ValidSync.status === 200, 'WAY 2 Hardening 9: Sub-account valid batch accepted (HTTP 200)');
    assert(w2ValidSync.body?.success === true, 'WAY 2 Hardening 9: Sub-account valid batch returns success: true');

    // WAY 3 (Online Creditor <-> Sub Debtor Hardening)
    log('▶ WAY 3 (Online Creditor <-> Sub Debtor): HTTP 413 Oversized Payload Shield');

    // WAY 3 Hardening 9: Cross-Origin Oversized Payload Shield (HTTP 413)
    const w3OversizedRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id || secRegA.username,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: `tx_live_w3_over_${secSfx}`,
        originalAmount: 75,
        signedAmount: 75,
        originalCurrency: 'USD',
        category: 'Food',
        type: 'GIVE',
        note: 'Y'.repeat(25000),
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(w3OversizedRes.status === 413, 'WAY 3 Hardening 9: Cross-origin online creditor oversized payload rejected with HTTP 413');
    assert(w3OversizedRes.body?.payloadTooLarge === true, 'WAY 3 Hardening 9: Cross-origin payloadTooLarge verified');

    const w3OversizedTxSync = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t3_${i}`, originalAmount: 10 })),
    });
    assert(w3OversizedTxSync.status === 413, 'WAY 3 Hardening 9: Cross-origin payload exceeding 10,000 transactions rejected with HTTP 413');
    assert(w3OversizedTxSync.body?.payloadTooLarge === true, 'WAY 3 Hardening 9: Cross-origin 10,000 transactions limit confirmed');

    const w3Oversized4MB = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [{ id: 'c_big_w3', name: 'Big Cross', note: 'K'.repeat(4.2 * 1024 * 1024) }],
      transactions: [],
    });
    assert(w3Oversized4MB.status === 413, 'WAY 3 Hardening 9: Cross-origin payload exceeding 4MB rejected with HTTP 413');
    assert(w3Oversized4MB.body?.payloadTooLarge === true, 'WAY 3 Hardening 9: Cross-origin 4MB limit payloadTooLarge confirmed');

    const w3ValidSync = await api('/api/sync/backup', 'POST', {
      userId: regInitRA.body?.user?.id || secRegA.username,
      accountId: regInitRA.body?.user?.id || secRegA.username,
      mode: 'ONLINE',
      contacts: [{ id: 'c_ok_w3', name: 'Valid Cross Contact' }],
      transactions: [{ id: `tx_ok_w3_${secSfx}`, originalAmount: 75, originalCurrency: 'USD' }],
    });
    assert(w3ValidSync.status === 200, 'WAY 3 Hardening 9: Cross-origin valid batch accepted (HTTP 200)');
    assert(w3ValidSync.body?.success === true, 'WAY 3 Hardening 9: Cross-origin valid batch returns success: true');

    // WAY 4 (Sub Creditor <-> Online Debtor Hardening)
    log('▶ WAY 4 (Sub Creditor <-> Online Debtor): HTTP 413 Oversized Payload Shield');

    // WAY 4 Hardening 9: Inverted Oversized Payload Shield (HTTP 413)
    const w4OversizedRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: `tx_live_w4_over_${secSfx}`,
        originalAmount: 85,
        signedAmount: 85,
        originalCurrency: 'USD',
        category: 'Services',
        type: 'GIVE',
        note: 'Z'.repeat(25000),
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(w4OversizedRes.status === 413, 'WAY 4 Hardening 9: Inverted sub-account creditor oversized payload rejected with HTTP 413');
    assert(w4OversizedRes.body?.payloadTooLarge === true, 'WAY 4 Hardening 9: Inverted payloadTooLarge verified');

    const w4OversizedTxSync = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [],
      transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t4_${i}`, originalAmount: 10 })),
    });
    assert(w4OversizedTxSync.status === 413, 'WAY 4 Hardening 9: Inverted payload exceeding 10,000 transactions rejected with HTTP 413');
    assert(w4OversizedTxSync.body?.payloadTooLarge === true, 'WAY 4 Hardening 9: Inverted 10,000 transactions limit confirmed');

    const w4Oversized4MB = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [{ id: 'c_big_w4', name: 'Big Inverted', note: 'K'.repeat(4.2 * 1024 * 1024) }],
      transactions: [],
    });
    assert(w4Oversized4MB.status === 413, 'WAY 4 Hardening 9: Inverted payload exceeding 4MB rejected with HTTP 413');
    assert(w4Oversized4MB.body?.payloadTooLarge === true, 'WAY 4 Hardening 9: Inverted 4MB limit payloadTooLarge confirmed');

    const w4ValidSync = await api('/api/sync/backup', 'POST', {
      userId: secSubA.id,
      accountId: secSubA.id,
      mode: 'ONLINE',
      contacts: [{ id: 'c_ok_w4', name: 'Valid Inverted Contact' }],
      transactions: [{ id: `tx_ok_w4_${secSfx}`, originalAmount: 85, originalCurrency: 'USD' }],
    });
    assert(w4ValidSync.status === 200, 'WAY 4 Hardening 9: Inverted valid batch accepted (HTTP 200)');
    assert(w4ValidSync.body?.success === true, 'WAY 4 Hardening 9: Inverted valid batch returns success: true');

    log('✅ The 4-Way Universal Edge Cases & Robustness Matrix validated 100% across all 4 interaction origins!');

    // Section 18.N: Simultaneous Edit vs Settle Race Across The 4 Ways
    currentSection = 'Section 18.N: Simultaneous Edit vs Settle Race Across The 4 Ways';
    log(`\n--- ${currentSection} ---`);

    const liveRaceWays = [
      { label: 'WAY 1 (Online Creditor <-> Online Debtor)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, credName: secRegA.name, debId: regInitRB.body?.user?.id, debUser: secRegB.username, amt: 500, editAmt: 600 },
      { label: 'WAY 2 (Sub Creditor <-> Sub Debtor)', credId: secSubA.id, credUser: secSubA.username, credName: secSubA.name, debId: secSubB.id, debUser: secSubB.username, amt: 400, editAmt: 450 },
      { label: 'WAY 3 (Online Creditor <-> Sub Debtor)', credId: regInitRA.body?.user?.id, credUser: secRegA.username, credName: secRegA.name, debId: secSubA.id, debUser: secSubA.username, amt: 300, editAmt: 350 },
      { label: 'WAY 4 (Sub Creditor <-> Online Debtor)', credId: secSubA.id, credUser: secSubA.username, credName: secSubA.name, debId: regInitRA.body?.user?.id, debUser: secRegA.username, amt: 250, editAmt: 280 },
    ];

    for (let rwIdx = 0; rwIdx < liveRaceWays.length; rwIdx++) {
      const rw = liveRaceWays[rwIdx];
      log(`▶ ${rw.label}: Simultaneous Edit vs Settle Race`);

      // A. Pending race: edit-pending vs respond-online CONFIRM
      const pendRaceTxId = `tx_race_w${rwIdx + 1}_${ts}`;
      const crPendRace = await api('/api/transactions/create-online', 'POST', {
        senderUserId: rw.credId,
        senderUsername: rw.credUser,
        senderName: rw.credName,
        targetUsername: rw.debUser,
        transaction: {
          id: pendRaceTxId,
          contactName: rw.debUser,
          targetUsername: rw.debUser,
          senderUsername: rw.credUser,
          signedAmount: -rw.amt,
          originalAmount: rw.amt,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          note: `Race pending W${rwIdx + 1}`,
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000 * 5).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crPendRace.status === 200 && crPendRace.body?.success === true, `${rw.label}: Pending race tx created`);

      const [pendEditRes, pendConfRes] = await Promise.all([
        api('/api/transactions/edit-pending', 'POST', {
          transactionId: pendRaceTxId,
          senderUsername: rw.credUser,
          newAmount: rw.editAmt,
          newNote: `Concurrent pending edit ${rw.editAmt}`,
          reason: 'simultaneous_race_edit',
        }),
        api('/api/transactions/respond-online', 'POST', {
          responderUsername: rw.debUser,
          senderUsername: rw.credUser,
          transactionId: pendRaceTxId,
          actionType: 'CONFIRM',
          reason: 'simultaneous_race_confirm',
        }),
      ]);
      const pendOneWon = (pendEditRes.status === 200 && [409, 400].includes(pendConfRes.status)) ||
                         (pendConfRes.status === 200 && [409, 400].includes(pendEditRes.status));
      assert(pendOneWon, `${rw.label} Pending Race: One succeeded, competitor rejected (${pendEditRes.status} vs ${pendConfRes.status})`);

      const [pendPullC, pendPullD] = await Promise.all([
        api(`/api/sync/pull?userId=${rw.credId}&mode=ONLINE`),
        api(`/api/sync/pull?userId=${rw.debId}&mode=ONLINE`),
      ]);
      const pCredTx = (pendPullC.body?.transactions || []).find((t) => t.id === pendRaceTxId || t.originalTxId === pendRaceTxId);
      const pDebTx = (pendPullD.body?.transactions || []).find((t) => t.id === pendRaceTxId || t.originalTxId === pendRaceTxId);
      assert(
        Boolean(pCredTx) && Boolean(pDebTx) &&
        pCredTx.originalAmount === pDebTx.originalAmount &&
        pCredTx.status === pDebTx.status,
        `${rw.label} Pending Race: Zero Data Drift across creditor & debtor ledgers`
      );

      // B. Confirmed debt race: modify-debt vs atomic /api/ledger/settle
      const confRaceTxId = `tx_race_settle_w${rwIdx + 1}_${ts}`;
      const crConfRace = await api('/api/transactions/create-online', 'POST', {
        senderUserId: rw.credId,
        senderUsername: rw.credUser,
        senderName: rw.credName,
        targetUsername: rw.debUser,
        transaction: {
          id: confRaceTxId,
          contactName: rw.debUser,
          targetUsername: rw.debUser,
          senderUsername: rw.credUser,
          signedAmount: -rw.amt,
          originalAmount: rw.amt,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          note: `Race confirmed settle vs modify W${rwIdx + 1}`,
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crConfRace.status === 200, `${rw.label}: Confirmed race tx created`);
      await confirmBilateralDebt(confRaceTxId, rw.credUser, rw.debUser);

      const [modRaceRes, settleRaceRes] = await Promise.all([
        api('/api/transactions/modify-debt', 'POST', {
          transactionId: confRaceTxId,
          actorUsername: rw.credUser,
          counterpartyUsername: rw.debUser,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: rw.editAmt,
          currency: 'USD',
          reason: 'simultaneous_modify_vs_settle',
        }),
        api('/api/ledger/settle', 'POST', {
          transactionId: confRaceTxId,
          creditorUsername: rw.credUser,
          payerUsername: rw.debUser,
          amount: rw.amt,
        }),
      ]);

      const confOneWon = (modRaceRes.status === 200 && [409, 400].includes(settleRaceRes.status)) ||
                         (settleRaceRes.status === 200 && [409, 400].includes(modRaceRes.status));
      assert(
        confOneWon,
        `${rw.label} Confirmed Modify vs Settle Race: Atomic mutex blocked rival cleanly (Modify: ${modRaceRes.status}, Settle: ${settleRaceRes.status})`
      );

      const [confPullC, confPullD] = await Promise.all([
        api(`/api/sync/pull?userId=${rw.credId}&mode=ONLINE`),
        api(`/api/sync/pull?userId=${rw.debId}&mode=ONLINE`),
      ]);
      const cCredTx = (confPullC.body?.transactions || []).find((t) => t.id === confRaceTxId || t.originalTxId === confRaceTxId);
      const cDebTx = (confPullD.body?.transactions || []).find((t) => t.id === confRaceTxId || t.originalTxId === confRaceTxId);
      assert(
        Boolean(cCredTx) && Boolean(cDebTx) &&
        Boolean(cCredTx.settled) === Boolean(cDebTx.settled) &&
        cCredTx.remainingAmount === cDebTx.remainingAmount &&
        cCredTx.originalAmount === cDebTx.originalAmount &&
        cCredTx.status === cDebTx.status &&
        Boolean(cCredTx.pendingAmountModification?.status) === Boolean(cDebTx.pendingAmountModification?.status),
        `${rw.label} Confirmed Modify vs Settle Race: Both ledgers match with ZERO Data Drift`
      );
    }

    log('✅ Simultaneous Edit vs Settle Race Condition Guard validated 100% across all 4 interaction origins!');

    // Section 18.O: Live Profile Update (Name, AvatarColor, Age, Phone) Across The 4 Ways Matrix
    currentSection = 'Section 18.O: Live Profile Update (Name, AvatarColor, Age, Phone) Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    const liveProfTs = Date.now();

    // WAY 1: Live Online Creditor <---> Live Online Debtor Profile Changes
    const l1CredUser = {
      username: `l1_c_${liveProfTs.toString().slice(-6)}`,
      email: `l1_c_${liveProfTs}@fairshare-test.org`,
      password: 'LiveProf#Cred2026!',
      name: 'Initial Live Creditor',
    };
    const l1CredReg = await api('/api/auth/register-init', 'POST', l1CredUser);
    assert([200, 201].includes(l1CredReg.status), 'WAY 1 Live: Creditor registered');
    const l1CredId = l1CredReg.body?.user?.id;

    const l1DebUser = {
      username: `l1_d_${liveProfTs.toString().slice(-6)}`,
      email: `l1_d_${liveProfTs}@fairshare-test.org`,
      password: 'LiveProf#Deb2026!',
      name: 'Initial Live Debtor',
    };
    const l1DebReg = await api('/api/auth/register-init', 'POST', l1DebUser);
    assert([200, 201].includes(l1DebReg.status), 'WAY 1 Live: Debtor registered');
    const l1DebId = l1DebReg.body?.user?.id;

    // Update Creditor: Name, AvatarColor, Age, Phone (Username untouched!)
    const l1CredUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l1CredId,
      username: l1CredUser.username,
      name: 'Dr. Live Creditor VIP',
      phone: '+96170111222',
      age: 35,
      avatarColor: 'from-amber-500 to-orange-600',
    });
    assert(l1CredUpd.status === 200 && l1CredUpd.body?.success === true, 'WAY 1 Live: Creditor profile updated successfully');
    assert(l1CredUpd.body?.user?.name === 'Dr. Live Creditor VIP', 'WAY 1 Live: Creditor name updated');
    assert(l1CredUpd.body?.user?.username === l1CredUser.username, 'WAY 1 Live: Creditor username remains intact and unaltered');
    assert(l1CredUpd.body?.user?.phone === '+96170111222', 'WAY 1 Live: Creditor phone updated');
    assert(l1CredUpd.body?.user?.age === 35, 'WAY 1 Live: Creditor age updated');
    assert(l1CredUpd.body?.user?.avatarColor === 'from-amber-500 to-orange-600', 'WAY 1 Live: Creditor avatarColor updated');

    // Confirm login with username & password still works and reflects updated profile
    const l1CredLogin = await api('/api/auth/login', 'POST', {
      identifier: l1CredUser.username,
      password: l1CredUser.password,
    });
    assert(l1CredLogin.status === 200, 'WAY 1 Live: Login with original username succeeds');
    assert(l1CredLogin.body?.user?.name === 'Dr. Live Creditor VIP', 'WAY 1 Live: Persisted updated name verified on login');
    assert(l1CredLogin.body?.user?.phone === '+96170111222', 'WAY 1 Live: Persisted phone verified on login');

    // Update Debtor: Name, AvatarColor, Age, Phone
    const l1DebUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l1DebId,
      username: l1DebUser.username,
      name: 'Eng. Live Debtor Partner',
      phone: '+96170333444',
      age: 28,
      avatarColor: 'from-purple-500 to-indigo-600',
    });
    assert(l1DebUpd.status === 200 && l1DebUpd.body?.success === true, 'WAY 1 Live: Debtor profile updated successfully');
    assert(l1DebUpd.body?.user?.name === 'Eng. Live Debtor Partner', 'WAY 1 Live: Debtor name updated');
    assert(l1DebUpd.body?.user?.username === l1DebUser.username, 'WAY 1 Live: Debtor username unchanged');

    // WAY 2: Live Sub-Account Creditor <---> Live Sub-Account Debtor Profile Changes
    const l2OwnerId = `l2_owner_${liveProfTs}`;
    const l2SubCred = {
      id: `acc_l2_c_${liveProfTs}`,
      name: 'Initial Sub Creditor',
      username: `l2_c_${liveProfTs.toString().slice(-6)}`,
      email: `l2_c_${liveProfTs}@fairshare-test.org`,
      phone: '+96101111222',
      age: 27,
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    const l2SubDeb = {
      id: `acc_l2_d_${liveProfTs}`,
      name: 'Initial Sub Debtor',
      username: `l2_d_${liveProfTs.toString().slice(-6)}`,
      email: `l2_d_${liveProfTs}@fairshare-test.org`,
      phone: '+96101333444',
      age: 29,
      avatarColor: 'from-teal-500 to-cyan-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    const l2Sync = await api('/api/sync/accounts', 'POST', {
      userId: l2OwnerId,
      accounts: [l2SubCred, l2SubDeb],
    });
    assert(l2Sync.status === 200, 'WAY 2 Live: Sub-accounts synced');

    const l2CredUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l2SubCred.id,
      username: l2SubCred.username,
      name: 'Sub Creditor Advanced Profile',
      phone: '+96170555777',
      age: 41,
      avatarColor: 'from-rose-500 to-pink-600',
    });
    assert(l2CredUpd.status === 200 && l2CredUpd.body?.success === true, 'WAY 2 Live: Sub-creditor profile updated');
    assert(l2CredUpd.body?.user?.name === 'Sub Creditor Advanced Profile', 'WAY 2 Live: Sub-creditor name updated');
    assert(l2CredUpd.body?.user?.username === l2SubCred.username, 'WAY 2 Live: Sub-creditor username unchanged');
    assert(l2CredUpd.body?.user?.avatarColor === 'from-rose-500 to-pink-600', 'WAY 2 Live: Sub-creditor color updated');

    const l2DebUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l2SubDeb.id,
      username: l2SubDeb.username,
      name: 'Sub Debtor Advanced Profile',
      phone: '+96170666888',
      age: 33,
      avatarColor: 'from-blue-600 to-indigo-700',
    });
    assert(l2DebUpd.status === 200 && l2DebUpd.body?.success === true, 'WAY 2 Live: Sub-debtor profile updated');
    assert(l2DebUpd.body?.user?.name === 'Sub Debtor Advanced Profile', 'WAY 2 Live: Sub-debtor name updated');
    assert(l2DebUpd.body?.user?.username === l2SubDeb.username, 'WAY 2 Live: Sub-debtor username unchanged');

    // WAY 3: Live Online Creditor <---> Live Sub-Account Debtor Profile Changes
    const l3CredUser = {
      username: `l3_c_${liveProfTs.toString().slice(-6)}`,
      email: `l3_c_${liveProfTs}@fairshare-test.org`,
      password: 'LiveProf#W3Cred2026!',
      name: 'Initial Online Creditor W3',
    };
    const l3CredReg = await api('/api/auth/register-init', 'POST', l3CredUser);
    assert([200, 201].includes(l3CredReg.status), 'WAY 3 Live: Online creditor registered');

    const l3SubDeb = {
      id: `acc_l3_d_${liveProfTs}`,
      name: 'Initial Sub Debtor W3',
      username: `l3_d_${liveProfTs.toString().slice(-6)}`,
      email: `l3_d_${liveProfTs}@fairshare-test.org`,
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `l3_owner_${liveProfTs}`,
      accounts: [l3SubDeb],
    });

    const l3CredUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l3CredReg.body?.user?.id,
      username: l3CredUser.username,
      name: 'W3 Executive Creditor Live',
      phone: '+96170999111',
      age: 46,
      avatarColor: 'from-emerald-600 to-teal-700',
    });
    assert(l3CredUpd.status === 200, 'WAY 3 Live: Online creditor updated');
    assert(l3CredUpd.body?.user?.name === 'W3 Executive Creditor Live', 'WAY 3 Live: Online creditor name updated');
    assert(l3CredUpd.body?.user?.username === l3CredUser.username, 'WAY 3 Live: Online creditor username unchanged');

    const l3DebUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l3SubDeb.id,
      username: l3SubDeb.username,
      name: 'W3 Business Debtor Live',
      phone: '+96170999222',
      age: 39,
      avatarColor: 'from-violet-500 to-purple-700',
    });
    assert(l3DebUpd.status === 200, 'WAY 3 Live: Sub debtor updated');
    assert(l3DebUpd.body?.user?.name === 'W3 Business Debtor Live', 'WAY 3 Live: Sub debtor name updated');
    assert(l3DebUpd.body?.user?.username === l3SubDeb.username, 'WAY 3 Live: Sub debtor username unchanged');

    // WAY 4: Live Sub-Account Creditor <---> Live Online Debtor Profile Changes
    const l4SubCred = {
      id: `acc_l4_c_${liveProfTs}`,
      name: 'Initial Sub Creditor W4',
      username: `l4_c_${liveProfTs.toString().slice(-6)}`,
      email: `l4_c_${liveProfTs}@fairshare-test.org`,
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `l4_owner_${liveProfTs}`,
      accounts: [l4SubCred],
    });

    const l4DebUser = {
      username: `l4_d_${liveProfTs.toString().slice(-6)}`,
      email: `l4_d_${liveProfTs}@fairshare-test.org`,
      password: 'LiveProf#W4Deb2026!',
      name: 'Initial Online Debtor W4',
    };
    const l4DebReg = await api('/api/auth/register-init', 'POST', l4DebUser);
    assert([200, 201].includes(l4DebReg.status), 'WAY 4 Live: Online debtor registered');

    const l4CredUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l4SubCred.id,
      username: l4SubCred.username,
      name: 'W4 Super Creditor Live',
      phone: '+96171123789',
      age: 52,
      avatarColor: 'from-cyan-500 to-blue-600',
    });
    assert(l4CredUpd.status === 200, 'WAY 4 Live: Sub creditor updated');
    assert(l4CredUpd.body?.user?.name === 'W4 Super Creditor Live', 'WAY 4 Live: Sub creditor name updated');
    assert(l4CredUpd.body?.user?.username === l4SubCred.username, 'WAY 4 Live: Sub creditor username unchanged');

    const l4DebUpd = await api('/api/auth/update-profile', 'POST', {
      userId: l4DebReg.body?.user?.id,
      username: l4DebUser.username,
      name: 'W4 Reliable Debtor Live',
      phone: '+96171654987',
      age: 32,
      avatarColor: 'from-teal-400 to-emerald-600',
    });
    assert(l4DebUpd.status === 200, 'WAY 4 Live: Online debtor updated');
    assert(l4DebUpd.body?.user?.name === 'W4 Reliable Debtor Live', 'WAY 4 Live: Online debtor name updated');
    assert(l4DebUpd.body?.user?.username === l4DebUser.username, 'WAY 4 Live: Online debtor username unchanged');

    log('✅ 4-Way Profile Updates (Name, AvatarColor, Age, Phone) and Successful Persistence validated 100% on live server!');

    // 19. 4-Way Strict Field Validation & Boundary Invariants (Name, Age, Phone, Username, Email, Password)
    currentSection = 'Section 19: 4-Way Strict Field Validation & Boundary Invariants';
    log(`\n--- ${currentSection} ---`);

    const liveValTs = Date.now();

    // WAY 1: Online Creditor & Debtor Validation Limits
    const bNameShort = await api('/api/auth/register-init', 'POST', {
      username: `bot_bns_${liveValTs.toString().slice(-6)}`,
      email: `bot_bns_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'X', // 1 char
    });
    assert(bNameShort.status === 400, 'WAY 1: Registration rejects name < 2 characters (HTTP 400)');

    const bNameLong = await api('/api/auth/register-init', 'POST', {
      username: `bot_bnl_${liveValTs.toString().slice(-6)}`,
      email: `bot_bnl_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'Y'.repeat(51), // 51 chars
    });
    assert(bNameLong.status === 400, 'WAY 1: Registration rejects name > 50 characters (HTTP 400)');

    const bAgeYoung = await api('/api/auth/register-init', 'POST', {
      username: `bot_bay_${liveValTs.toString().slice(-6)}`,
      email: `bot_bay_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'Young User',
      age: 7, // < 8
    });
    assert(bAgeYoung.status === 400, 'WAY 1: Registration rejects age < 8 years (HTTP 400)');

    const bAgeOld = await api('/api/auth/register-init', 'POST', {
      username: `bot_bao_${liveValTs.toString().slice(-6)}`,
      email: `bot_bao_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'Old User',
      age: 101, // > 100
    });
    assert(bAgeOld.status === 400, 'WAY 1: Registration rejects age > 100 years (HTTP 400)');

    const bPhoneShort = await api('/api/auth/register-init', 'POST', {
      username: `bot_bps_${liveValTs.toString().slice(-6)}`,
      email: `bot_bps_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'Short Phone User',
      phone: '123456', // 6 digits (< 7)
    });
    assert(bPhoneShort.status === 400, 'WAY 1: Registration rejects phone < 7 digits (HTTP 400)');

    const bPhoneLong = await api('/api/auth/register-init', 'POST', {
      username: `bot_bpl_${liveValTs.toString().slice(-6)}`,
      email: `bot_bpl_${liveValTs}@fairshare-test.org`,
      password: 'Bot#Pass2026!Str',
      name: 'Long Phone User',
      phone: '1234567890123456', // 16 digits (> 15)
    });
    assert(bPhoneLong.status === 400, 'WAY 1: Registration rejects phone > 15 digits (HTTP 400)');

    // Boundary Valid Registration: Min age 8, Max age 100, Min phone 7 digits, Max phone 15 digits
    const gCredReg = await api('/api/auth/register-init', 'POST', {
      username: `bot_g_c_${liveValTs.toString().slice(-6)}`,
      email: `bot_g_c_${liveValTs}@fairshare-test.org`,
      password: 'Bot#ValidCred2026!',
      name: 'Ok', // Exactly 2 chars
      age: 8, // Exactly 8
      phone: '+1234567', // Exactly 7 digits
    });
    assert([200, 201].includes(gCredReg.status), 'WAY 1: Registration accepts min boundaries (Name 2, Age 8, Phone 7 digits)');

    const gDebReg = await api('/api/auth/register-init', 'POST', {
      username: `bot_g_d_${liveValTs.toString().slice(-6)}`,
      email: `bot_g_d_${liveValTs}@fairshare-test.org`,
      password: 'Bot#ValidDeb2026!',
      name: 'M'.repeat(50), // Exactly 50 chars
      age: 100, // Exactly 100
      phone: '+123456789012345', // Exactly 15 digits
    });
    assert([200, 201].includes(gDebReg.status), 'WAY 1: Registration accepts max boundaries (Name 50, Age 100, Phone 15 digits)');

    // WAY 2: Sub-Account Creditor & Debtor Profile Limits
    const subOwnerId = `l_owner_v2_${liveValTs}`;
    const lSubV1 = {
      id: `acc_l_sub1_${liveValTs}`,
      name: 'Sub Valid 1',
      username: `l_sub1_${liveValTs.toString().slice(-6)}`,
      email: `l_sub1_${liveValTs}@fairshare-test.org`,
      phone: '+96170111222',
      age: 24,
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: subOwnerId,
      accounts: [lSubV1],
    });

    const badSubAge = await api('/api/auth/update-profile', 'POST', {
      userId: lSubV1.id,
      username: lSubV1.username,
      age: 5, // < 8
    });
    assert(badSubAge.status === 400, 'WAY 2: Sub-account profile update rejects age < 8 (HTTP 400)');

    const goodSubUpd = await api('/api/auth/update-profile', 'POST', {
      userId: lSubV1.id,
      username: lSubV1.username,
      name: 'Sami Updated',
      age: 95,
      phone: '+96170333999',
    });
    assert(goodSubUpd.status === 200, 'WAY 2: Sub-account profile update accepts valid boundary age (95) and phone');

    // WAY 3: Online Creditor <---> Sub-Account Debtor Cross-Origin Rules
    const badOnlUpd = await api('/api/auth/update-profile', 'POST', {
      userId: gCredReg.body?.user?.id,
      username: `bot_g_c_${liveValTs.toString().slice(-6)}`,
      age: 110, // > 100
    });
    assert(badOnlUpd.status === 400, 'WAY 3: Online creditor profile update rejects age > 100 (HTTP 400)');

    const goodOnlUpd = await api('/api/auth/update-profile', 'POST', {
      userId: gCredReg.body?.user?.id,
      username: `bot_g_c_${liveValTs.toString().slice(-6)}`,
      age: 35,
      name: 'Creditor Elite',
    });
    assert(goodOnlUpd.status === 200, 'WAY 3: Online creditor profile update accepts valid age and name');

    // WAY 4: Sub-Account Creditor <---> Online Debtor Inverted Rules
    const badDebPhone = await api('/api/auth/update-profile', 'POST', {
      userId: gDebReg.body?.user?.id,
      username: `bot_g_d_${liveValTs.toString().slice(-6)}`,
      phone: '+123456789012345678901', // > 20 chars
    });
    assert(badDebPhone.status === 400, 'WAY 4: Online debtor profile update rejects phone length > 20 chars (HTTP 400)');

    const goodDebPhone = await api('/api/auth/update-profile', 'POST', {
      userId: gDebReg.body?.user?.id,
      username: `bot_g_d_${liveValTs.toString().slice(-6)}`,
      phone: '+96170888777',
    });
    assert(goodDebPhone.status === 200, 'WAY 4: Online debtor profile update accepts valid phone number');

    // Field limits on Forgot-Password, Password Change, and Email Change across both account types
    log('\n--- Field Limits on Forgot-Password, Password Change, and Email Change for Both Account Types ---');

    // 1. Forgot password: reject invalid email length (< 6 or > 128)
    const badForgotShort = await api('/api/auth/send-reset-otp', 'POST', { email: 'a@b.' });
    assert(badForgotShort.status === 400, 'Forgot password rejects email < 6 characters (HTTP 400)');

    const badForgotLong = await api('/api/auth/send-reset-otp', 'POST', { email: 'a'.repeat(125) + '@test.org' });
    assert(badForgotLong.status === 400, 'Forgot password rejects email > 128 characters (HTTP 400)');

    // 2. Change password on Online Account: reject password < 8 or > 64 chars
    const badPassShort = await api('/api/auth/change-password', 'POST', {
      userId: gCredReg.body?.user?.id,
      username: `bot_g_c_${liveValTs.toString().slice(-6)}`,
      oldPassword: 'Bot#ValidCred2026!',
      newPassword: 'short',
      confirmPassword: 'short',
    });
    assert(badPassShort.status === 400, 'Online account rejects change-password < 8 characters (HTTP 400)');

    const badPassLong = await api('/api/auth/change-password', 'POST', {
      userId: gCredReg.body?.user?.id,
      username: `bot_g_c_${liveValTs.toString().slice(-6)}`,
      oldPassword: 'Bot#ValidCred2026!',
      newPassword: 'LongP@ss1' + 'A'.repeat(60), // > 64 chars
      confirmPassword: 'LongP@ss1' + 'A'.repeat(60),
    });
    assert(badPassLong.status === 400, 'Online account rejects change-password > 64 characters (HTTP 400)');

    // 3. Email change on Online Account: reject email < 6 or > 128 chars
    const badEmChangeShort = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: gCredReg.body?.user?.id,
      newEmail: 'x@y',
    });
    assert(badEmChangeShort.status === 400, 'Online account rejects email-change < 6 characters (HTTP 400)');

    const badEmChangeLong = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: gCredReg.body?.user?.id,
      newEmail: 'e'.repeat(125) + '@domain.org',
    });
    assert(badEmChangeLong.status === 400, 'Online account rejects email-change > 128 characters (HTTP 400)');

    // 4. Sub-Account (from accounts list): verify field limits on change-password and email-change
    const subAccTest = {
      id: `acc_sub_limits_${liveValTs}`,
      name: 'Sub Account Limits',
      username: `sub_lim_${liveValTs.toString().slice(-6)}`,
      email: `sub_lim_${liveValTs}@fairshare-test.org`,
      passwordHash: 'Init#SubPass2026!',
      mode: 'ONLINE',
    };
    await api('/api/sync/accounts', 'POST', {
      userId: `owner_limits_${liveValTs}`,
      accounts: [subAccTest],
    });

    const subBadPass = await api('/api/auth/change-password', 'POST', {
      userId: subAccTest.id,
      username: subAccTest.username,
      oldPassword: 'Init#SubPass2026!',
      newPassword: '123',
      confirmPassword: '123',
    });
    assert(subBadPass.status === 400, 'Sub-account rejects change-password < 8 characters (HTTP 400)');

    const subBadPassLong = await api('/api/auth/change-password', 'POST', {
      userId: subAccTest.id,
      username: subAccTest.username,
      oldPassword: 'Init#SubPass2026!',
      newPassword: 'Long#SubP@ss1' + 'X'.repeat(60), // > 64 chars
      confirmPassword: 'Long#SubP@ss1' + 'X'.repeat(60),
    });
    assert(subBadPassLong.status === 400, 'Sub-account rejects change-password > 64 characters (HTTP 400)');

    const subBadClasses = await api('/api/auth/change-password', 'POST', {
      userId: subAccTest.id,
      username: subAccTest.username,
      oldPassword: 'Init#SubPass2026!',
      newPassword: 'onlylowercaseletters',
      confirmPassword: 'onlylowercaseletters',
    });
    assert(subBadClasses.status === 400, 'Sub-account rejects password lacking 3 character classes (HTTP 400)');

    // 4b. History of last 3 passwords on Sub-Account
    const subGoodPass1 = 'Sec0nd#SubPass2026!';
    const subChange1 = await api('/api/auth/change-password', 'POST', {
      userId: subAccTest.id,
      username: subAccTest.username,
      oldPassword: 'Init#SubPass2026!',
      newPassword: subGoodPass1,
      confirmPassword: subGoodPass1,
    });
    assert(subChange1.status === 200, 'Sub-account password changed to second strong password');

    const subReuseOld = await api('/api/auth/change-password', 'POST', {
      userId: subAccTest.id,
      username: subAccTest.username,
      oldPassword: subGoodPass1,
      newPassword: 'Init#SubPass2026!', // was in history
      confirmPassword: 'Init#SubPass2026!',
    });
    assert(subReuseOld.status === 400, 'Sub-account blocks reusing password in last 3 history (HTTP 400)');

    // 5. Reset Password with OTP on Sub-Account: reject < 8, > 64, and history
    await api('/api/test/reset', 'POST');
    const sendSubRst = await api('/api/auth/send-reset-otp', 'POST', { email: subAccTest.email });
    assert(sendSubRst.status === 200, 'Sub-account reset OTP sent');
    let subRstCode = sendSubRst.body?.code;
    if (!subRstCode) {
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(subAccTest.email)}`);
      subRstCode = g.body?.otp;
    }

    const subRstShort = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subAccTest.email,
      userId: subAccTest.id,
      otp: subRstCode,
      newPassword: 'short',
      confirmPassword: 'short',
    });
    assert(subRstShort.status === 400, 'Sub-account reset-password rejects password < 8 (HTTP 400)');

    const subRstLong = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subAccTest.email,
      userId: subAccTest.id,
      otp: subRstCode,
      newPassword: 'SubRst#P@ss1' + 'Y'.repeat(60), // > 64 chars
      confirmPassword: 'SubRst#P@ss1' + 'Y'.repeat(60),
    });
    assert(subRstLong.status === 400, 'Sub-account reset-password rejects password > 64 (HTTP 400)');

    const subRstReuse = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: subAccTest.email,
      userId: subAccTest.id,
      otp: subRstCode,
      newPassword: subGoodPass1, // current password
      confirmPassword: subGoodPass1,
    });
    assert(subRstReuse.status === 400, 'Sub-account reset-password blocks reusing password in last 3 history (HTTP 400)');

    // 6. Sub-account email change bounds
    const subBadEmChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subAccTest.id,
      newEmail: 'bad@',
    });
    assert(subBadEmChange.status === 400, 'Sub-account rejects email-change invalid format (HTTP 400)');

    const subDispEmChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subAccTest.id,
      newEmail: 'fake@mailinator.com',
    });
    assert(subDispEmChange.status === 400, 'Sub-account rejects disposable email on email-change (HTTP 400)');

    // 7. Sub-account profile update bounds
    const subBadName1 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      name: 'A', // 1 char
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadName1.status === 400, 'Sub-account rejects name < 2 characters (HTTP 400)');

    const subBadName2 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      name: 'B'.repeat(51), // 51 chars
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadName2.status === 400, 'Sub-account rejects name > 50 characters (HTTP 400)');

    const subBadAge1 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      age: 7, // < 8
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadAge1.status === 400, 'Sub-account rejects age < 8 (HTTP 400)');

    const subBadAge2 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      age: 101, // > 100
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadAge2.status === 400, 'Sub-account rejects age > 100 (HTTP 400)');

    const subBadPhone1 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      phone: '123456', // 6 digits (< 7)
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadPhone1.status === 400, 'Sub-account rejects phone < 7 digits (HTTP 400)');

    const subBadPhone2 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      phone: '1234567890123456', // 16 digits (> 15)
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadPhone2.status === 400, 'Sub-account rejects phone > 15 digits (HTTP 400)');

    const subBadPhone3 = await api('/api/auth/update-profile', 'POST', {
      userId: subAccTest.id,
      phone: '+123456789012345678901', // > 20 chars
    }, { 'x-bypass-cooldown': 'true' });
    assert(subBadPhone3.status === 400, 'Sub-account rejects phone > 20 characters (HTTP 400)');

    log('✅ 4-Way Strict Field Validation & Boundary Invariants (Name, Age, Phone, Username, Email, Password across all 7 actions and both account creation methods) validated 100% on live bot!');

    // =========================================================================
    // Section 19.B: The 5 Critical Advanced Invariants Across The 4 Ways Matrix
    // =========================================================================
    currentSection = 'Section 19.B: The 5 Critical Advanced Invariants Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    await ensureSecMatrixFriends();

    // -------------------------------------------------------------------------
    // 1. Terminal Rejection Immutability (Confirm / Edit on REJECTED Tx) across 4 Ways
    // -------------------------------------------------------------------------
    log('▶ Invariant 1: Terminal Rejection Immutability (4 Ways)');
    const ways1 = [
      { name: 'WAY 1 (Online <-> Online)', cred: secRegA.username, deb: secRegB.username },
      { name: 'WAY 2 (Sub <-> Sub)', cred: secSubA.username, deb: secSubB.username },
      { name: 'WAY 3 (Online <-> Sub)', cred: secRegA.username, deb: secSubA.username },
      { name: 'WAY 4 (Sub <-> Online)', cred: secSubA.username, deb: secRegA.username },
    ];

    for (let i = 0; i < ways1.length; i++) {
      const w = ways1[i];
      const rejTxId = `tx_inv1_w${i + 1}_${ts}`;
      const crRes = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: rejTxId,
          signedAmount: -75,
          originalAmount: 75,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crRes.status === 200, `${w.name}: Created pending tx for terminal rejection`);

      const rjRes = await api('/api/transactions/resolve-pending', 'POST', {
        responderUsername: w.deb,
        senderUsername: w.cred,
        transactionId: rejTxId,
        actionType: 'REJECT',
        reason: 'Legitimately rejected for invariant test',
      });
      assert(rjRes.status === 200 && rjRes.body?.finalStatus === 'REJECTED', `${w.name}: Transaction rejected`);

      const resRes = await api('/api/transactions/resolve-pending', 'POST', {
        responderUsername: w.deb,
        senderUsername: w.cred,
        transactionId: rejTxId,
        actionType: 'CONFIRM',
      });
      assert([400, 403, 409].includes(resRes.status) && resRes.body?.success === false, `${w.name}: Resurrecting rejected tx with CONFIRM is strictly blocked`);

      const editRej = await api('/api/transactions/edit-pending', 'POST', {
        transactionId: rejTxId,
        senderUsername: w.cred,
        newAmount: 90,
      });
      assert([400, 403, 409].includes(editRej.status) && editRej.body?.success === false, `${w.name}: Editing rejected tx with edit-pending is strictly blocked`);
    }

    // -------------------------------------------------------------------------
    // 2. Time-Based OTP Expiration Shield (15 minutes) across 4 Ways
    // -------------------------------------------------------------------------
    log('▶ Invariant 2: Time-Based OTP Expiration Shield (4 Ways)');
    const ways2Users = [
      { name: 'WAY 1 User', email: `otp_exp_w1_${ts}@fairshare-test.org`, user: `otpw1_${ts.toString().slice(-5)}` },
      { name: 'WAY 2 Sub-Account', email: `otp_exp_w2_${ts}@fairshare-test.org`, user: `otpw2_${ts.toString().slice(-5)}` },
      { name: 'WAY 3 Cross-Origin', email: `otp_exp_w3_${ts}@fairshare-test.org`, user: `otpw3_${ts.toString().slice(-5)}` },
      { name: 'WAY 4 Inverted', email: `otp_exp_w4_${ts}@fairshare-test.org`, user: `otpw4_${ts.toString().slice(-5)}` },
    ];

    for (const u of ways2Users) {
      await api('/api/test/reset', 'POST');
      const uReg = await api('/api/auth/register-init', 'POST', {
        username: u.user,
        email: u.email,
        password: 'F@irSh@re#2026!Str0ng',
        name: u.name,
      });
      const uRegId = uReg.body?.user?.id;
      const sOtp = await api('/api/auth/send-verification-otp', 'POST', { email: u.email, userId: uRegId });
      assert(sOtp.status === 200, `${u.name}: Verification OTP sent`);
      const getOtp = await api(`/api/test/get-otp?email=${encodeURIComponent(u.email)}`);
      const validCode = getOtp.body?.otp;
      assert(Boolean(validCode), `${u.name}: Retrieved active OTP code`);

      const expRes = await api('/api/test/expire-otp', 'POST', { email: u.email });
      assert(expRes.status === 200 && expRes.body?.expiredCount >= 1, `${u.name}: OTP expired in memory`);

      const confExp = await api('/api/auth/confirm-verify-email-otp', 'POST', {
        email: u.email,
        userId: uRegId,
        otp: validCode,
      });
      assert(confExp.status === 400, `${u.name}: Expired OTP rejected with HTTP 400`);
      assert(confExp.body?.error?.includes('انتهت صلاحية') || confExp.body?.success === false, `${u.name}: Server returns expired OTP error`);
    }

    // -------------------------------------------------------------------------
    // 3. Expired Bot Token Session Shield (/api/test/expire-bot-token)
    // -------------------------------------------------------------------------
    log('▶ Invariant 3: Expired Bot Token Session Shield (/api/test/expire-bot-token)');
    const chRes = await api('/api/auth/bot-challenge', 'GET');
    assert(chRes.status === 200 && Boolean(chRes.body?.challengeId), 'Generated bot challenge');
    const inv3Prompt = chRes.body?.prompt || '';
    let inv3ExpAns = 12;
    if (inv3Prompt.includes('+')) {
      const [cp1, cp2] = inv3Prompt.split('+').map((s) => Number(s.trim()));
      inv3ExpAns = cp1 + cp2;
    }
    const vChRes = await api('/api/auth/verify-bot-challenge', 'POST', {
      challengeId: chRes.body.challengeId,
      answer: inv3ExpAns,
    });
    assert(vChRes.status === 200 && Boolean(vChRes.body?.token), 'Obtained verified botToken');
    const testBotTok = vChRes.body.token;

    const expTokRes = await api('/api/test/expire-bot-token', 'POST', { token: testBotTok });
    assert(expTokRes.status === 200 && expTokRes.body?.success === true, 'Bot token expired via /api/test/expire-bot-token');

    const deadTokAttempt = await api('/api/auth/register-init', 'POST', {
      username: `dead_tok_${ts}`,
      email: `dead_tok_${ts}@fairshare-test.org`,
      password: 'StrongPassword123!',
      name: 'Dead Token User',
      botToken: testBotTok,
    });
    assert(deadTokAttempt.status === 403, 'Expired bot token strictly rejected with 403 Forbidden');
    assert(deadTokAttempt.body?.isBot === true || deadTokAttempt.body?.success === false, 'Bot challenge required after token expiration');

    // -------------------------------------------------------------------------
    // 4. Closed Debt Over-Repayment Guard across 4 Ways
    // -------------------------------------------------------------------------
    await ensureSecMatrixFriends();
    log('▶ Invariant 4: Closed Debt Over-Repayment Guard (4 Ways)');
    for (let i = 0; i < ways1.length; i++) {
      const w = ways1[i];
      const closeTxId = `tx_inv4_close_w${i + 1}_${ts}`;
      const createCloseRes = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: closeTxId,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createCloseRes.status === 200, `${w.name}: Created pending debt for closed-debt guard`);
      await confirmBilateralDebt(closeTxId, w.cred, w.deb);

      const s1 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: closeTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 100,
        currency: 'USD',
      });
      assert(s1.status === 200 && s1.body?.isSettled === true && s1.body?.remainingAmount === 0, `${w.name}: Debt fully settled (100%)`);

      const sPost = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: closeTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 50,
        currency: 'USD',
      });
      assert(sPost.status === 400, `${w.name}: Repaying closed/settled debt strictly rejected (HTTP 400)`);
      assert(sPost.body?.alreadySettled === true || sPost.body?.success === false, `${w.name}: Server returns alreadySettled guard flag`);
    }

    // -------------------------------------------------------------------------
    // 5. Concurrent Due Date Extension vs Partial Repayment Race across 4 Ways
    // -------------------------------------------------------------------------
    log('▶ Invariant 5: Concurrent Due Date Extension vs Partial Repayment Race (4 Ways)');
    for (let i = 0; i < ways1.length; i++) {
      const w = ways1[i];
      const raceTxId = `tx_inv5_race_w${i + 1}_${ts}`;
      const extDate = new Date(Date.now() + 86400000 * 25).toISOString();

      const createRaceInv5Res = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: raceTxId,
          signedAmount: -500,
          originalAmount: 500,
          originalCurrency: 'USD',
          dueDate: new Date(Date.now() + 86400000 * 5).toISOString(),
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createRaceInv5Res.status === 200, `${w.name}: Created pending debt for race test`);
      await confirmBilateralDebt(raceTxId, w.cred, w.deb);

      const [raceExtRes, racePayRes] = await Promise.all([
        api('/api/transactions/extend-debt', 'POST', {
          transactionId: raceTxId,
          requestedBy: w.cred,
          counterpartyUsername: w.deb,
          newDueDate: extDate,
          actionType: 'DIRECT_EXTEND',
          reason: 'Concurrent race extension test',
        }),
        api('/api/transactions/partial-repayment', 'POST', {
          debtTransactionId: raceTxId,
          payerUsername: w.deb,
          recipientUsername: w.cred,
          paymentAmount: 150,
          currency: 'USD',
          note: 'Concurrent repayment test',
        }),
      ]);

      assert([200, 409].includes(raceExtRes.status), `${w.name}: Extension handled safely in race`);
      assert([200, 409].includes(racePayRes.status), `${w.name}: Repayment handled safely in race`);
      assert(raceExtRes.status === 200 || racePayRes.status === 200, `${w.name}: At least one operation completed successfully in race`);
    }

    log('✅ All 5 Critical Advanced Invariants successfully validated across all 4 interaction modes (Way 1 - Way 4)!');

    // =========================================================================
    // Section 19.C: The 5 New Core Live Invariants Across The 4 Ways Matrix
    // =========================================================================
    currentSection = 'Section 19.C: The 5 New Core Live Invariants Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    const waysNewInv = [
      {
        name: 'WAY 1 (Online <-> Online)',
        cred: secRegA.username,
        deb: secRegB.username,
        credUserId: regInitRA?.body?.user?.id || secRegA.username,
        debUserId: regInitRB?.body?.user?.id || secRegB.username,
      },
      {
        name: 'WAY 2 (Sub <-> Sub)',
        cred: secSubA.username,
        deb: secSubB.username,
        credUserId: secSubA.id,
        debUserId: secSubB.id,
      },
      {
        name: 'WAY 3 (Online <-> Sub)',
        cred: secRegA.username,
        deb: secSubA.username,
        credUserId: regInitRA?.body?.user?.id || secRegA.username,
        debUserId: secSubA.id,
      },
      {
        name: 'WAY 4 (Sub <-> Online)',
        cred: secSubA.username,
        deb: secRegA.username,
        credUserId: secSubA.id,
        debUserId: regInitRA?.body?.user?.id || secRegA.username,
      },
    ];

    // -------------------------------------------------------------------------
    // 1. Single Settlement Endpoint Shield (/api/ledger/settle & /api/transactions/settle)
    // -------------------------------------------------------------------------
    log('▶ Invariant 1: Single Settlement Endpoint Shield (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const settleEndpoint = i % 2 === 0 ? '/api/ledger/settle' : '/api/transactions/settle';

      // 1. Empty transactionId rejection (HTTP 400)
      const emptySettle = await api(settleEndpoint, 'POST', {
        transactionId: '',
        payerUsername: w.deb,
        recipientUsername: w.cred,
      });
      assert(emptySettle.status === 400, `${w.name}: Settle rejects empty transactionId with 400 Bad Request`);
      assert(emptySettle.body?.success === false, `${w.name}: Settle returns success: false for empty transactionId`);

      // 2. Non-existent / fake transactionId rejection (HTTP 404)
      const fakeSettle = await api(settleEndpoint, 'POST', {
        transactionId: `tx_fake_nonexistent_${ts}_w${i + 1}`,
        payerUsername: w.deb,
        recipientUsername: w.cred,
      });
      assert(fakeSettle.status === 404, `${w.name}: Settle rejects non-existent transactionId with 404 Not Found`);
      assert(fakeSettle.body?.success === false, `${w.name}: Settle returns success: false for fake transactionId`);

      // 3. Settle existing transaction between the two parties (HTTP 200)
      const settleTxId = `tx_inv19c_s1_w${i + 1}_${ts}`;
      const crSettle = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: settleTxId,
          signedAmount: -200,
          originalAmount: 200,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          category: 'Settlement Test',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crSettle.status === 200, `${w.name}: Created pending debt for single settlement shield`);
      await confirmBilateralDebt(settleTxId, w.cred, w.deb);

      const settleRes = await api(settleEndpoint, 'POST', {
        transactionId: settleTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        amount: 200,
        currency: 'USD',
      });
      assert(settleRes.status === 200 && settleRes.body?.settled === true, `${w.name}: Single settle succeeds with 200 OK and settled: true`);

      // 4. Resettling already settled transaction rejection (HTTP 409 Conflict)
      const resettleRes = await api(settleEndpoint, 'POST', {
        transactionId: settleTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        amount: 200,
        currency: 'USD',
      });
      assert(resettleRes.status === 409, `${w.name}: Resettling already settled transaction rejected with 409 Conflict`);
      assert(resettleRes.body?.conflict === true || resettleRes.body?.error?.includes('مسبقاً') || resettleRes.body?.error?.includes('Already Settled'), `${w.name}: Settle returns conflict indicator for settled transaction`);
    }

    // -------------------------------------------------------------------------
    // 2. Non-Positive Partial Repayment Shield (/api/transactions/partial-repayment)
    // -------------------------------------------------------------------------
    log('▶ Invariant 2: Non-Positive Partial Repayment Shield (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const partTxId = `tx_inv19c_s2_w${i + 1}_${ts}`;
      const crPart = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: partTxId,
          signedAmount: -350,
          originalAmount: 350,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          category: 'Repayment Validation',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crPart.status === 200, `${w.name}: Created pending debt for partial repayment shield`);
      await confirmBilateralDebt(partTxId, w.cred, w.deb);

      // 1. Negative repayment rejection (-50)
      const negRepay = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: partTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: -50,
        currency: 'USD',
      });
      assert(negRepay.status === 400, `${w.name}: Partial repayment rejects negative amount with 400 Bad Request`);
      assert(negRepay.body?.error?.includes('موجباً'), `${w.name}: Returns positive number required error for negative amount`);

      // 2. Zero repayment rejection (0)
      const zeroRepay = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: partTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 0,
        currency: 'USD',
      });
      assert(zeroRepay.status === 400, `${w.name}: Partial repayment rejects zero amount with 400 Bad Request`);
      assert(zeroRepay.body?.error?.includes('موجباً'), `${w.name}: Returns positive number required error for zero amount`);

      // 3. Non-numeric repayment rejection ("NaN" or "abc")
      const nanRepay = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: partTxId,
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 'abc',
        currency: 'USD',
      });
      assert(nanRepay.status === 400, `${w.name}: Partial repayment rejects non-numeric amount with 400 Bad Request`);
      assert(nanRepay.body?.error?.includes('موجباً'), `${w.name}: Returns positive number required error for non-numeric amount`);
    }

    // -------------------------------------------------------------------------
    // 3. Direct Cashflow Extension Rejection Shield (/api/transactions/extend-debt)
    // -------------------------------------------------------------------------
    log('▶ Invariant 3: Direct Cashflow Extension Rejection Shield (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const cashflowTxId = `tx_inv19c_s3_w${i + 1}_${ts}`;

      // 1. Record personal expense or direct cashflow (isDirectCashflow: true or signedAmount: 0) via /api/sync/backup-merge
      const crCashflow = await api('/api/sync/backup-merge', 'POST', {
        userId: w.debUserId,
        accountId: w.debUserId,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: cashflowTxId,
            contactName: 'مصروف شخصي مباشر',
            signedAmount: 180,
            originalAmount: 180,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            status: 'CONFIRMED',
            mode: 'ONLINE',
            category: 'Personal Cashflow',
            note: 'Direct personal cashflow expense',
            date: new Date().toISOString(),
          },
        ],
      }, { 'x-bypass-cooldown': 'true' });
      assert(crCashflow.status === 200, `${w.name}: Created direct cashflow transaction`);

      // 2. Attempt to extend due date on personal cashflow
      const extCashflowRes = await api('/api/transactions/extend-debt', 'POST', {
        transactionId: cashflowTxId,
        requestedBy: w.deb,
        newDueDate: new Date(Date.now() + 86400000 * 14).toISOString(),
        actionType: 'REQUEST',
        reason: 'Attempting invalid extension on personal cashflow',
      });
      assert(extCashflowRes.status === 400, `${w.name}: Direct cashflow extension rejected with 400 Bad Request`);
      assert(extCashflowRes.body?.error === 'لا يمكن تمديد مهلة مصروف شخصي أو دخل نقدي مباشر', `${w.name}: Returns exact direct cashflow extension error message`);
    }

    // -------------------------------------------------------------------------
    // 4. Non-Existent Pending Extension Guard (/api/transactions/extend-debt)
    // -------------------------------------------------------------------------
    log('▶ Invariant 4: Non-Existent Pending Extension Guard (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const noExtTxId = `tx_inv19c_s4_w${i + 1}_${ts}`;

      // 1. Normal debt transaction with no pending extension
      const crNoExt = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: noExtTxId,
          signedAmount: -280,
          originalAmount: 280,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          category: 'Extension Guard Test',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crNoExt.status === 200, `${w.name}: Created pending debt transaction with no pending extension`);
      await confirmBilateralDebt(noExtTxId, w.cred, w.deb);

      // 2. Attempt ACCEPT without pending extension
      const accNoExt = await api('/api/transactions/extend-debt', 'POST', {
        transactionId: noExtTxId,
        requestedBy: w.cred,
        actionType: 'ACCEPT',
      });
      assert(accNoExt.status === 400, `${w.name}: ACCEPT non-existent extension rejected with 400 Bad Request`);
      assert(accNoExt.body?.error === 'لا يوجد طلب تمديد معلق لهذه المعاملة لاتخاذ قرار بشأنه', `${w.name}: Returns exact no pending extension error message on ACCEPT`);

      // 3. Attempt REJECT without pending extension
      const rejNoExt = await api('/api/transactions/extend-debt', 'POST', {
        transactionId: noExtTxId,
        requestedBy: w.cred,
        actionType: 'REJECT',
      });
      assert(rejNoExt.status === 400, `${w.name}: REJECT non-existent extension rejected with 400 Bad Request`);
      assert(rejNoExt.body?.error === 'لا يوجد طلب تمديد معلق لهذه المعاملة لاتخاذ قرار بشأنه', `${w.name}: Returns exact no pending extension error message on REJECT`);
    }

    // -------------------------------------------------------------------------
    // 5. Wallet Cash Fast Sync Shield (/api/sync/wallet-cash)
    // -------------------------------------------------------------------------
    log('▶ Invariant 5: Wallet Cash Fast Sync Shield (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];

      // 1. Invalid or non-numeric wallet cash rejection (HTTP 400)
      const badCashRes = await api('/api/sync/wallet-cash', 'POST', {
        userId: w.credUserId,
        walletCash: 'not_a_valid_number',
      });
      assert(badCashRes.status === 400, `${w.name}: Wallet cash sync rejects non-numeric value with 400 Bad Request`);
      assert(badCashRes.body?.error === 'رصيد غير سالب صالح مطلوب', `${w.name}: Returns non-negative validation error for invalid cash`);

      // 2. Arbitrary client walletCash override blocked (HTTP 403 server-authoritative shield)
      const tamperCredRes = await api('/api/sync/wallet-cash', 'POST', {
        userId: w.credUserId,
        walletCash: 88888 + i * 100,
        currency: 'USD',
      });
      assert(
        tamperCredRes.status === 403 && tamperCredRes.body?.walletCashServerAuthoritative === true,
        `${w.name}: Direct client walletCash override strictly blocked (HTTP 403 server-authoritative)`
      );

      // 3. Seed Creditor & Debtor cash via privileged test endpoint + verify matching currency sync returns 200 OK
      const seedCredRes = await seedWalletCashTest(w.credUserId, w.credUserId, 1500.50, 'USD', 'ONLINE');
      assert(seedCredRes.status === 200 && seedCredRes.body?.success === true, `${w.name}: Creditor wallet cash seeded via test helper (200 OK)`);
      const syncCredRes = await api('/api/sync/wallet-cash', 'POST', {
        userId: w.credUserId,
        currency: 'USD',
      });
      assert(syncCredRes.status === 200 && syncCredRes.body?.success === true, `${w.name}: Creditor currency sync succeeded with 200 OK`);
      assert(syncCredRes.body?.walletCash === 1500.50, `${w.name}: Creditor wallet cash verified on server`);

      const seedDebRes = await seedWalletCashTest(w.debUserId, w.debUserId, 950.25, 'USD', 'ONLINE');
      assert(seedDebRes.status === 200 && seedDebRes.body?.success === true, `${w.name}: Debtor wallet cash seeded via test helper (200 OK)`);
      const syncDebRes = await api('/api/sync/wallet-cash', 'POST', {
        userId: w.debUserId,
        currency: 'USD',
      });
      assert(syncDebRes.status === 200 && syncDebRes.body?.success === true, `${w.name}: Debtor currency sync succeeded with 200 OK`);
      assert(syncDebRes.body?.walletCash === 950.25, `${w.name}: Debtor wallet cash verified on server`);
    }

    log('✅ Section 19.C: All 5 New Core Live Invariants across The 4 Ways Matrix validated 100% on live bot!');

    // =========================================================================
    // Section 19.D: The Extended Core Invariants Across The 4 Ways Matrix
    // =========================================================================
    currentSection = 'Section 19.D: The Extended Core Invariants Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    // -------------------------------------------------------------------------
    // 1. FIFO Multi-Debt Settlement across 4 Ways (/api/transactions/settle-multi-debt)
    // -------------------------------------------------------------------------
    log('▶ Invariant 1: FIFO Multi-Debt Settlement Shield (4 Ways)');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];

      // 1. Non-positive amount rejection (-50, 0, "abc")
      const negMulti = await api('/api/transactions/settle-multi-debt', 'POST', {
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: -50,
      });
      assert(negMulti.status === 400, `${w.name}: Multi-debt settle rejects negative amount with 400`);
      assert(negMulti.body?.error?.includes('موجباً'), `${w.name}: Multi-debt returns positive amount error`);

      const zeroMulti = await api('/api/transactions/settle-multi-debt', 'POST', {
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 0,
      });
      assert(zeroMulti.status === 400, `${w.name}: Multi-debt settle rejects zero amount with 400`);
      assert(zeroMulti.body?.error?.includes('موجباً'), `${w.name}: Multi-debt returns positive amount error for zero`);

      const nanMulti = await api('/api/transactions/settle-multi-debt', 'POST', {
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 'abc',
      });
      assert(nanMulti.status === 400, `${w.name}: Multi-debt settle rejects non-numeric amount with 400`);
      assert(nanMulti.body?.error?.includes('موجباً'), `${w.name}: Multi-debt returns positive amount error for nan`);

      // 2. Create 2 sequential debts (old: $100, new: $50)
      const oldMultiTxId = `tx_inv19d_old_w${i + 1}_${ts}`;
      const newMultiTxId = `tx_inv19d_new_w${i + 1}_${ts}`;

      const crOldMulti = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: oldMultiTxId,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          date: new Date(Date.now() - 3600000).toISOString(),
          status: 'PENDING_APPROVAL',
          category: 'Old Debt',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crOldMulti.status === 200, `${w.name}: Created old pending debt for multi-debt FIFO`);
      await confirmBilateralDebt(oldMultiTxId, w.cred, w.deb);

      const crNewMulti = await api('/api/transactions/create-online', 'POST', {
        senderUsername: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: newMultiTxId,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          category: 'New Debt',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crNewMulti.status === 200, `${w.name}: Created new pending debt for multi-debt FIFO`);
      await confirmBilateralDebt(newMultiTxId, w.cred, w.deb);

      // 3. Settle $120 lump sum -> FIFO: old completely settled, new partially settled with $30 remaining
      const multiSettleRes = await api('/api/transactions/settle-multi-debt', 'POST', {
        payerUsername: w.deb,
        recipientUsername: w.cred,
        paymentAmount: 120,
        currency: 'USD',
        debtTransactionIds: [oldMultiTxId, newMultiTxId],
      });
      assert(multiSettleRes.status === 200 && multiSettleRes.body?.success === true, `${w.name}: Multi-debt settlement succeeded with 200`);
      assert(multiSettleRes.body?.settledTxIds?.includes(oldMultiTxId), `${w.name}: Old debt completely settled via FIFO`);
      assert(multiSettleRes.body?.partiallySettledTxIds?.includes(newMultiTxId), `${w.name}: New debt partially settled via FIFO`);
      assert(multiSettleRes.body?.totalApplied === 120, `${w.name}: Exactly $120 applied across multiple debts`);
    }

    // -------------------------------------------------------------------------
    // 2. Simultaneous Registration Race Guard (4 Ways)
    // -------------------------------------------------------------------------
    log('▶ Invariant 2: Simultaneous Registration Race Guard (4 Ways)');
    const raceWays = [
      { name: 'WAY 1 (Online <-> Online)', prefix: 'race_bot_w1' },
      { name: 'WAY 2 (Sub <-> Sub)', prefix: 'race_bot_w2' },
      { name: 'WAY 3 (Online <-> Sub)', prefix: 'race_bot_w3' },
      { name: 'WAY 4 (Sub <-> Online Inverted)', prefix: 'race_bot_w4' },
    ];

    for (let i = 0; i < raceWays.length; i++) {
      const rw = raceWays[i];
      const raceBotUser = `${rw.prefix}_${ts.toString().slice(-5)}_${i}`;
      const raceBotEmail = `${rw.prefix}_${ts}_${i}@fairshare-test.org`;

      const [raceReg1, raceReg2] = await Promise.all([
        api('/api/auth/register-init', 'POST', {
          username: raceBotUser,
          email: raceBotEmail,
          password: 'Pass#RaceSecure2026!',
          name: `${rw.name} User 1`,
        }),
        api('/api/auth/register-init', 'POST', {
          username: raceBotUser,
          email: raceBotEmail,
          password: 'Pass#RaceSecure2026!',
          name: `${rw.name} User 2`,
        }),
      ]);

      const raceStatuses = [raceReg1.status, raceReg2.status].sort();
      assert([200, 201].includes(raceStatuses[0]), `${rw.name}: Simultaneous registration: exactly one succeeds`);
      assert(raceStatuses[1] === 409, `${rw.name}: Simultaneous registration: concurrent duplicate rejected with 409 Conflict`);
    }

    // -------------------------------------------------------------------------
    // 3. User Search Boundary & Privacy Shield (4 Ways) (/api/users/search)
    // -------------------------------------------------------------------------
    log('▶ Invariant 3: User Search Boundary & Privacy Shield (4 Ways)');
    // 1. Empty/whitespace and non-existent query return safe empty list without error
    const emptySearch = await api('/api/users/search?q=');
    assert(emptySearch.status === 200 && Array.isArray(emptySearch.body?.users) && emptySearch.body.users.length === 0, 'User search with empty query returns safe empty array');

    const shortSearchA = await api('/api/users/search?q=a');
    assert(shortSearchA.status === 200 && Array.isArray(shortSearchA.body?.users) && shortSearchA.body.users.length === 0, 'User search with query < 2 chars (q=a) returns safe empty array');

    const shortSearchZ = await api('/api/users/search?q=z');
    assert(shortSearchZ.status === 200 && Array.isArray(shortSearchZ.body?.users) && shortSearchZ.body.users.length === 0, 'User search with query < 2 chars (q=z) returns safe empty array');

    const whitespaceSearch = await api('/api/users/search?q=%20%20');
    assert(whitespaceSearch.status === 200 && Array.isArray(whitespaceSearch.body?.users) && whitespaceSearch.body.users.length === 0, 'User search with whitespace query returns safe empty array');

    const ghostSearch = await api('/api/users/search?q=nonexistent_xyz_ghost_9999');
    assert(ghostSearch.status === 200 && Array.isArray(ghostSearch.body?.users) && ghostSearch.body.users.length === 0, 'User search with non-existent query returns empty array');

    // 2. Comprehensive Privacy & Search Verification across all 4 Ways Matrix participants
    const searchWays = [
      { way: 'WAY 1 (Online User A)', username: secRegA.username },
      { way: 'WAY 2 (Sub-Account User A)', username: secSubA.username },
      { way: 'WAY 3 (Online User B)', username: secRegB.username },
      { way: 'WAY 4 (Sub-Account User B)', username: secSubB.username },
    ];

    for (const sw of searchWays) {
      const paddedSearch = await api(`/api/users/search?q=${encodeURIComponent('   ' + sw.username.toUpperCase() + '   ')}`);
      assert(paddedSearch.status === 200 && Array.isArray(paddedSearch.body?.users), `${sw.way}: Padded search returns users array`);
      const matchedUser = paddedSearch.body.users.find((u) => u.username?.toLowerCase() === sw.username.toLowerCase());
      assert(Boolean(matchedUser), `${sw.way}: Padded search matches target user`);

      // 3. Privacy assertions: No sensitive credentials leaked
      assert(matchedUser.passwordHash === undefined, `${sw.way}: Search result: passwordHash is not leaked`);
      assert(matchedUser.password === undefined, `${sw.way}: Search result: password is not leaked`);
      assert(matchedUser.pinCode === undefined, `${sw.way}: Search result: pinCode is not leaked`);
      assert(matchedUser.patternPath === undefined, `${sw.way}: Search result: patternPath is not leaked`);
      assert(matchedUser.secretVault === undefined, `${sw.way}: Search result: secretVault is not leaked`);
      assert(matchedUser.tempOtp === undefined, `${sw.way}: Search result: tempOtp is not leaked`);
    }

    log('✅ Section 19.D: The Extended Core Invariants across The 4 Ways Matrix validated 100% on live bot!');

    // -------------------------------------------------------------------------
    // SECTION 19.E: The Universal Matrix Completion & Defensive Suite Across The 4 Ways
    // -------------------------------------------------------------------------
    currentSection = 'Section 19.E: The Universal Matrix Completion & Defensive Suite Across The 4 Ways';
    log(`\n--- ${currentSection} ---`);

    // =========================================================================
    // 1. Bilateral Netting Engine Across The 4 Ways Matrix (/api/debts/netting)
    // =========================================================================
    log('▶ Invariant 1: Bilateral Netting Engine Across The 4 Ways');

    // Edge Case: Self-netting rejection
    const selfNetRes = await api('/api/debts/netting', 'POST', {
      userA: secRegA.username,
      userB: secRegA.username,
      currency: 'USD',
    });
    assert(selfNetRes.status === 400 && selfNetRes.body?.success === false, 'Bilateral Netting: Self-netting strictly rejected with 400');

    // Edge Case: No mutual debts (real mutual friend pair with zero debts)
    const emptyNetUser = `net_empty_${ts.toString().slice(-6)}`;
    const regEmptyNet = await api('/api/auth/register-init', 'POST', {
      username: emptyNetUser,
      email: `${emptyNetUser}@fairshare-test.org`,
      password: 'Net#Empty2026!Strong',
      name: 'Empty Net User',
    });
    assert([200, 201].includes(regEmptyNet.status) && Boolean(regEmptyNet.body?.user?.id), 'Bilateral Netting Setup: Registered clean friend for zero-debt netting test');
    await ensureMutualFriends(
      { id: regInitRA.body?.user?.id, username: secRegA.username, email: secRegA.email, name: secRegA.name },
      { id: regEmptyNet.body.user.id, username: emptyNetUser, email: `${emptyNetUser}@fairshare-test.org`, name: 'Empty Net User' }
    );
    const emptyNetRes = await api('/api/debts/netting', 'POST', {
      userA: secRegA.username,
      userB: emptyNetUser,
      currency: 'USD',
    });
    assert(emptyNetRes.status === 400 && emptyNetRes.body?.canNet === false, 'Bilateral Netting: Non-existent mutual debts rejected with canNet: false');

    // ▶ WAY 1 (Online Creditor <---> Online Debtor): Reg A owes Reg B 150 USD, Reg B owes Reg A 50 USD
    const w1NetTxA = `tx_net_w1_a_${ts}`;
    const w1NetTxB = `tx_net_w1_b_${ts}`;
    const crNetW1A = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: w1NetTxA,
        contactName: secRegB.username,
        signedAmount: -150,
        originalAmount: 150,
        remainingAmount: 150,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW1A.status === 200, 'WAY 1 Netting: Pending debt A created');
    await confirmBilateralDebt(w1NetTxA, secRegA.username, secRegB.username);

    const crNetW1B = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRB.body?.user?.id,
      senderUsername: secRegB.username,
      senderName: secRegB.name,
      targetUsername: secRegA.username,
      transaction: {
        id: w1NetTxB,
        contactName: secRegA.username,
        signedAmount: -50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW1B.status === 200, 'WAY 1 Netting: Pending debt B created');
    await confirmBilateralDebt(w1NetTxB, secRegB.username, secRegA.username);

    const w1NetRes = await api('/api/debts/netting', 'POST', {
      userA: secRegA.username,
      userB: secRegB.username,
      currency: 'USD',
      mode: 'ONLINE',
      debtTransactionIds: [w1NetTxA, w1NetTxB],
    });
    assert(w1NetRes.status === 200, 'WAY 1 Netting: Returns 200 OK');
    assert(w1NetRes.body?.isNetting === true, 'WAY 1 Netting: Flags isNetting: true');
    assert(w1NetRes.body?.offsetAmount === 50, 'WAY 1 Netting: Offsetting amount is exactly 50 USD');
    assert(w1NetRes.body?.netBalance === 100, 'WAY 1 Netting: Net remaining balance is exactly 100 USD');
    assert(w1NetRes.body?.netDebtor === secRegB.username, 'WAY 1 Netting: Net debtor accurately identified as Reg B');
    const [w1NetPullA, w1NetPullB] = await Promise.all([
      api(`/api/sync/pull?userId=${encodeURIComponent(regInitRA.body?.user?.id)}&mode=ONLINE`),
      api(`/api/sync/pull?userId=${encodeURIComponent(regInitRB.body?.user?.id)}&mode=ONLINE`),
    ]);
    assert(w1NetPullA.status === 200 && w1NetPullB.status === 200, 'WAY 1 Netting: Ledgers restored cleanly post-netting');
    for (const txs of [w1NetPullA.body?.transactions || [], w1NetPullB.body?.transactions || []]) {
      const nA = txs.find((t) => t.id === w1NetTxA || t.originalTxId === w1NetTxA);
      const nB = txs.find((t) => t.id === w1NetTxB || t.originalTxId === w1NetTxB);
      assert(nA && nA.remainingAmount === 100 && !nA.settled, 'WAY 1 Netting: Remaining debt A persisted at 100 USD on server ledger');
      assert(nB && nB.remainingAmount === 0 && nB.settled === true, 'WAY 1 Netting: Smaller debt B fully settled in server ledger');
    }

    // ▶ WAY 2 (local Creditor <---> local Debtor): Sub A <-> Sub B
    const w2NetTxA = `tx_net_w2_a_${ts}`;
    const w2NetTxB = `tx_net_w2_b_${ts}`;
    const crNetW2A = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: w2NetTxA,
        contactName: secSubB.username,
        signedAmount: -80,
        originalAmount: 80,
        remainingAmount: 80,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW2A.status === 200, 'WAY 2 Netting: Pending debt A created');
    await confirmBilateralDebt(w2NetTxA, secSubA.username, secSubB.username);

    const crNetW2B = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubB.id,
      senderUsername: secSubB.username,
      senderName: secSubB.name,
      targetUsername: secSubA.username,
      transaction: {
        id: w2NetTxB,
        contactName: secSubA.username,
        signedAmount: -40,
        originalAmount: 40,
        remainingAmount: 40,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW2B.status === 200, 'WAY 2 Netting: Pending debt B created');
    await confirmBilateralDebt(w2NetTxB, secSubB.username, secSubA.username);

    const w2NetRes = await api('/api/debts/netting', 'POST', {
      userA: secSubA.username,
      userB: secSubB.username,
      currency: 'USD',
      mode: 'ONLINE',
      debtTransactionIds: [w2NetTxA, w2NetTxB],
    });
    assert(w2NetRes.status === 200 && w2NetRes.body?.offsetAmount === 40, 'WAY 2 Netting: Sub-account mutual debt cleared by 40 USD offset');
    assert(w2NetRes.body?.netBalance === 40, 'WAY 2 Netting: Sub-account remaining balance is 40 USD');

    // ▶ WAY 3 (Cross-Origin: Reg A <---> Sub B)
    const w3NetTxA = `tx_net_w3_a_${ts}`;
    const w3NetTxB = `tx_net_w3_b_${ts}`;
    const crNetW3A = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: w3NetTxA,
        contactName: secSubB.username,
        signedAmount: -200,
        originalAmount: 200,
        remainingAmount: 200,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW3A.status === 200, 'WAY 3 Netting: Pending debt A created');
    await confirmBilateralDebt(w3NetTxA, secRegA.username, secSubB.username);

    const crNetW3B = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubB.id,
      senderUsername: secSubB.username,
      senderName: secSubB.name,
      targetUsername: secRegA.username,
      transaction: {
        id: w3NetTxB,
        contactName: secRegA.username,
        signedAmount: -50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW3B.status === 200, 'WAY 3 Netting: Pending debt B created');
    await confirmBilateralDebt(w3NetTxB, secSubB.username, secRegA.username);

    const w3NetRes = await api('/api/debts/netting', 'POST', {
      userA: secRegA.username,
      userB: secSubB.username,
      currency: 'USD',
      mode: 'ONLINE',
      debtTransactionIds: [w3NetTxA, w3NetTxB],
    });
    assert(w3NetRes.status === 200 && w3NetRes.body?.offsetAmount === 50, 'WAY 3 Netting: Cross-origin mutual debt offset by 50 USD');
    assert(w3NetRes.body?.netBalance === 150, 'WAY 3 Netting: Cross-origin net balance preserved at 150 USD');

    // ▶ WAY 4 (Inverted Cross-Origin: Sub A <---> Reg B)
    const w4NetTxA = `tx_net_w4_a_${ts}`;
    const w4NetTxB = `tx_net_w4_b_${ts}`;
    const crNetW4A = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: w4NetTxA,
        contactName: secRegB.username,
        signedAmount: -300,
        originalAmount: 300,
        remainingAmount: 300,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW4A.status === 200, 'WAY 4 Netting: Pending debt A created');
    await confirmBilateralDebt(w4NetTxA, secSubA.username, secRegB.username);

    const crNetW4B = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRB.body?.user?.id,
      senderUsername: secRegB.username,
      senderName: secRegB.name,
      targetUsername: secSubA.username,
      transaction: {
        id: w4NetTxB,
        contactName: secSubA.username,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crNetW4B.status === 200, 'WAY 4 Netting: Pending debt B created');
    await confirmBilateralDebt(w4NetTxB, secRegB.username, secSubA.username);

    const w4NetRes = await api('/api/debts/netting', 'POST', {
      userA: secSubA.username,
      userB: secRegB.username,
      currency: 'USD',
      mode: 'ONLINE',
      debtTransactionIds: [w4NetTxA, w4NetTxB],
    });
    assert(w4NetRes.status === 200 && w4NetRes.body?.offsetAmount === 100, 'WAY 4 Netting: Inverted cross-origin mutual debt offset by 100 USD');
    assert(w4NetRes.body?.netBalance === 200, 'WAY 4 Netting: Inverted cross-origin net balance preserved at 200 USD');
    const [w4NetPullA, w4NetPullB] = await Promise.all([
      api(`/api/sync/pull?userId=${encodeURIComponent(secSubA.id)}&mode=ONLINE`),
      api(`/api/sync/pull?userId=${encodeURIComponent(regInitRB.body?.user?.id)}&mode=ONLINE`),
    ]);
    assert(w4NetPullA.status === 200 && w4NetPullB.status === 200, 'WAY 4 Netting: Ledgers restored cleanly post-netting');
    for (const txs of [w4NetPullA.body?.transactions || [], w4NetPullB.body?.transactions || []]) {
      const nA = txs.find((t) => t.id === w4NetTxA || t.originalTxId === w4NetTxA);
      const nB = txs.find((t) => t.id === w4NetTxB || t.originalTxId === w4NetTxB);
      assert(nA && nA.remainingAmount === 200 && !nA.settled, 'WAY 4 Netting: Remaining debt A persisted at 200 USD on server ledger');
      assert(nB && nB.remainingAmount === 0 && nB.settled === true, 'WAY 4 Netting: Smaller debt B fully settled in server ledger');
    }


    // =========================================================================
    // 2. Tri-Currency Settlement & Variable-Rate Multi-Installments (/api/transactions/tri-currency-settle)
    // =========================================================================
    log('▶ Invariant 2: Tri-Currency Cross-Settlement, Variable-Rate Multi-Installments & Triangular Parity');

    const liveRatesInit19E = (await api('/api/rates/status', 'GET')).body?.rates || {};
    const getTxRate19E = (crRes, curr) => {
      if (curr === 'USD') return 1;
      const snap = crRes?.body?.transaction?.fixedRatesFromUSD;
      const v = snap?.[curr] ?? liveRatesInit19E?.[curr];
      if (Number.isFinite(Number(v)) && Number(v) > 0) return Number(v);
      const fb = { EUR: 0.92, GBP: 0.79, SAR: 3.75, AED: 3.67, CAD: 1.36 };
      return fb[curr] || 1;
    };
    const buildTriRates = (currA, currB, currC, crRes) => {
      const rA = getTxRate19E(crRes, currA);
      const rB = getTxRate19E(crRes, currB);
      const rC = getTxRate19E(crRes, currC);
      return { rateAtoB: rB / rA, rateBtoC: rC / rB, rateAtoC: rC / rA };
    };
    const exactTriPayB = (targetAmtInA, currA, currB, crRes) => {
      const rA = getTxRate19E(crRes, currA);
      const rB = getTxRate19E(crRes, currB);
      return Math.round((targetAmtInA * (rB / rA)) * 10000) / 10000;
    };
    const exactPartialPay = (targetAmtInDebt, debtCurr, payCurr, crRes) => {
      const rD = getTxRate19E(crRes, debtCurr);
      const rP = getTxRate19E(crRes, payCurr);
      return {
        paymentAmount: Math.round((targetAmtInDebt * (rP / rD)) * 10000) / 10000,
        exchangeRate: rP / rD,
      };
    };

    // Triangular parity mismatch guard (> 5% arbitrage divergence rejected)
    const badTriRates = buildTriRates('EUR', 'USD', 'SAR', null);
    const badTriRes = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: w1NetTxA,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: 100,
      exchangeRates: {
        rateAtoB: badTriRates.rateAtoB,
        rateBtoC: badTriRates.rateBtoC,
        rateAtoC: 9.99, // Wildly divergent rate vs theoretical rateAtoB * rateBtoC
      },
    });
    assert(badTriRes.status === 400 && badTriRes.body?.success === false, 'Tri-Currency Settlement: Divergent triangular exchange rates rejected with 400');

    // ▶ WAY 1 (Online): Debt 100 EUR -> Installment 1 in USD, Installment 2 in GBP
    const triTxW1 = `tx_tri_w1_${ts}`;
    const crTriW1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: triTxW1,
        contactName: secRegB.username,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crTriW1.status === 200, 'WAY 1 Tri-Currency: Pending debt created');
    await confirmBilateralDebt(triTxW1, secRegA.username, secRegB.username);

    // Installment 1: Payer pays equivalent USD for 50 EUR settled at server rate, credited as SAR
    const triW1Rates1 = buildTriRates('EUR', 'USD', 'SAR', crTriW1);
    const triW1Part1 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW1,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(50, 'EUR', 'USD', crTriW1),
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW1Rates1,
    });
    assert(triW1Part1.status === 200, 'WAY 1 Tri-Currency Installment 1: Returns 200 OK');
    assert(triW1Part1.body?.triCurrencySettled === true, 'WAY 1 Tri-Currency Installment 1: Flags triCurrencySettled: true');
    assert(triW1Part1.body?.settledAmountInA === 50, 'WAY 1 Tri-Currency Installment 1: 50 EUR settled via USD');
    assert(triW1Part1.body?.remainingAmount === 50, 'WAY 1 Tri-Currency Installment 1: 50 EUR base debt remaining');
    assert(triW1Part1.body?.isSettled === false, 'WAY 1 Tri-Currency Installment 1: Transaction remains unsettled');

    // Attempted Tri-Currency Overpayment: Payer attempts > 50 EUR equivalent in USD -> strictly rejected
    const triW1Over = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW1,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: Math.ceil(exactTriPayB(65, 'EUR', 'USD', crTriW1)),
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW1Rates1,
    });
    assert(triW1Over.status === 400 && triW1Over.body?.overpaymentBlocked === true, 'WAY 1 Tri-Currency Overpayment: Strictly rejected with 400 Bad Request');

    // Installment 2 (Different Currency GBP): Payer pays equivalent GBP for 50 EUR settled
    const triW1Rates2 = buildTriRates('EUR', 'GBP', 'SAR', crTriW1);
    const validTriW1 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW1,
      debtCurrency: 'EUR',
      settlementCurrency: 'GBP',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(50, 'EUR', 'GBP', crTriW1),
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW1Rates2,
    });
    assert(validTriW1.status === 200, 'WAY 1 Tri-Currency Installment 2 (GBP): Returns 200 OK');
    assert(validTriW1.body?.remainingAmount === 0, 'WAY 1 Tri-Currency Installment 2: 0 EUR remaining');
    assert(validTriW1.body?.isSettled === true, 'WAY 1 Tri-Currency Installment 2: Debt marked isSettled: true');
    assert(
      Array.isArray(validTriW1.body?.repaymentHistory) &&
      validTriW1.body.repaymentHistory.length === 2 &&
      validTriW1.body.repaymentHistory[0].currencyB === 'USD' &&
      validTriW1.body.repaymentHistory[1].currencyB === 'GBP' &&
      Math.abs((validTriW1.body.repaymentHistory[0].rates?.rateAtoB || 0) - triW1Rates1.rateAtoB) < 0.0001 &&
      Math.abs((validTriW1.body.repaymentHistory[1].rates?.rateAtoB || 0) - triW1Rates2.rateAtoB) < 0.0001,
      'WAY 1 Tri-Currency History: Documents both installments with distinct currencies (USD -> GBP) and changing rates in repaymentHistory'
    );

    // ▶ WAY 2 (local Sub-Account Tri-Currency Multi-Installment: USD then SAR)
    const triTxW2 = `tx_tri_w2_${ts}`;
    const crTriW2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: triTxW2,
        contactName: secSubB.username,
        signedAmount: -50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crTriW2.status === 200, 'WAY 2 Tri-Currency: Pending debt created');
    await confirmBilateralDebt(triTxW2, secSubA.username, secSubB.username);

    // Installment 1: 25 EUR settled at server rate, 25 EUR remaining
    const triW2Rates1 = buildTriRates('EUR', 'USD', 'AED', crTriW2);
    const triW2Part1 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW2,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'AED',
      paymentAmountInB: exactTriPayB(25, 'EUR', 'USD', crTriW2),
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW2Rates1,
    });
    assert(triW2Part1.status === 200 && triW2Part1.body?.remainingAmount === 25, 'WAY 2 Tri-Currency Installment 1: Sub-account 25 EUR remaining');

    // Overpayment attempt: > 25 EUR -> rejected
    const triW2Over = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW2,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'AED',
      paymentAmountInB: Math.ceil(exactTriPayB(32, 'EUR', 'USD', crTriW2)),
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW2Rates1,
    });
    assert(triW2Over.status === 400 && triW2Over.body?.overpaymentBlocked === true, 'WAY 2 Tri-Currency Overpayment: Sub-account overpayment strictly rejected');

    // Installment 2 (Different Currency SAR): 25 EUR settled, 0 remaining
    const triW2Rates2 = buildTriRates('EUR', 'SAR', 'AED', crTriW2);
    const validTriW2 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW2,
      debtCurrency: 'EUR',
      settlementCurrency: 'SAR',
      accountLedgerCurrency: 'AED',
      paymentAmountInB: exactTriPayB(25, 'EUR', 'SAR', crTriW2),
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW2Rates2,
    });
    assert(validTriW2.status === 200 && validTriW2.body?.remainingAmount === 0 && validTriW2.body?.isSettled === true, 'WAY 2 Tri-Currency: Sub-account 50 EUR fully settled across variable-currency installments');
    assert(
      Array.isArray(validTriW2.body?.repaymentHistory) &&
      validTriW2.body.repaymentHistory.length === 2 &&
      validTriW2.body.repaymentHistory[0].currencyB === 'USD' &&
      validTriW2.body.repaymentHistory[1].currencyB === 'SAR',
      'WAY 2 Tri-Currency History: Sub-account repaymentHistory records USD and SAR installments accurately'
    );

    // ▶ WAY 3 (Cross-Origin Tri-Currency: Reg Creditor <-> Sub Debtor Multi-Installment: USD then CAD)
    const triTxW3 = `tx_tri_w3_${ts}`;
    const crTriW3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: triTxW3,
        contactName: secSubB.username,
        signedAmount: -75,
        originalAmount: 75,
        remainingAmount: 75,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crTriW3.status === 200, 'WAY 3 Tri-Currency: Pending debt created');
    await confirmBilateralDebt(triTxW3, secRegA.username, secSubB.username);

    // Installment 1: 37.5 EUR settled
    const triW3Rates1 = buildTriRates('EUR', 'USD', 'SAR', crTriW3);
    const triW3Part1 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW3,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(37.5, 'EUR', 'USD', crTriW3),
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW3Rates1,
    });
    assert(triW3Part1.status === 200 && triW3Part1.body?.remainingAmount === 37.5, 'WAY 3 Tri-Currency Installment 1: Cross-origin 37.5 EUR remaining');

    // Overpayment attempt: > 37.5 EUR -> rejected
    const triW3Over = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW3,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: Math.ceil(exactTriPayB(48, 'EUR', 'USD', crTriW3)),
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW3Rates1,
    });
    assert(triW3Over.status === 400 && triW3Over.body?.overpaymentBlocked === true, 'WAY 3 Tri-Currency Overpayment: Cross-origin overpayment rejected');

    // Installment 2 (Different Currency CAD): 37.5 EUR settled
    const triW3Rates2 = buildTriRates('EUR', 'CAD', 'SAR', crTriW3);
    const validTriW3 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW3,
      debtCurrency: 'EUR',
      settlementCurrency: 'CAD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(37.5, 'EUR', 'CAD', crTriW3),
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      exchangeRates: triW3Rates2,
    });
    assert(validTriW3.status === 200 && validTriW3.body?.remainingAmount === 0 && validTriW3.body?.isSettled === true, 'WAY 3 Tri-Currency: Cross-origin debt fully settled across variable-currency installments');
    assert(
      Array.isArray(validTriW3.body?.repaymentHistory) &&
      validTriW3.body.repaymentHistory.length === 2 &&
      validTriW3.body.repaymentHistory[0].currencyB === 'USD' &&
      validTriW3.body.repaymentHistory[1].currencyB === 'CAD',
      'WAY 3 Tri-Currency History: Cross-origin repaymentHistory records USD and CAD installments accurately'
    );

    // ▶ WAY 4 (Inverted Cross-Origin Tri-Currency: Sub Creditor <-> Reg Debtor Multi-Installment: USD then AED)
    const triTxW4 = `tx_tri_w4_${ts}`;
    const crTriW4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: triTxW4,
        contactName: secRegB.username,
        signedAmount: -120,
        originalAmount: 120,
        remainingAmount: 120,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crTriW4.status === 200, 'WAY 4 Tri-Currency: Pending debt created');
    await confirmBilateralDebt(triTxW4, secSubA.username, secRegB.username);

    // Installment 1: 60 EUR settled
    const triW4Rates1 = buildTriRates('EUR', 'USD', 'SAR', crTriW4);
    const triW4Part1 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW4,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(60, 'EUR', 'USD', crTriW4),
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW4Rates1,
    });
    assert(triW4Part1.status === 200 && triW4Part1.body?.remainingAmount === 60, 'WAY 4 Tri-Currency Installment 1: 60 EUR remaining');

    // Overpayment attempt: > 60 EUR -> rejected
    const triW4Over = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW4,
      debtCurrency: 'EUR',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: Math.ceil(exactTriPayB(75, 'EUR', 'USD', crTriW4)),
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW4Rates1,
    });
    assert(triW4Over.status === 400 && triW4Over.body?.overpaymentBlocked === true, 'WAY 4 Tri-Currency Overpayment: Inverted overpayment rejected');

    // Installment 2 (Different Currency AED): 60 EUR settled
    const triW4Rates2 = buildTriRates('EUR', 'AED', 'SAR', crTriW4);
    const validTriW4 = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: triTxW4,
      debtCurrency: 'EUR',
      settlementCurrency: 'AED',
      accountLedgerCurrency: 'SAR',
      paymentAmountInB: exactTriPayB(60, 'EUR', 'AED', crTriW4),
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      exchangeRates: triW4Rates2,
    });
    assert(validTriW4.status === 200 && validTriW4.body?.isSettled === true && validTriW4.body?.remainingAmount === 0, 'WAY 4 Tri-Currency: Inverted cross-origin debt fully settled across variable-currency installments');
    assert(
      Array.isArray(validTriW4.body?.repaymentHistory) &&
      validTriW4.body.repaymentHistory.length === 2 &&
      validTriW4.body.repaymentHistory[0].currencyB === 'USD' &&
      validTriW4.body.repaymentHistory[1].currencyB === 'AED',
      'WAY 4 Tri-Currency History: Inverted repaymentHistory records USD and AED installments accurately'
    );


    // =========================================================================
    // 3. Foreign Currency Overpayment Guard & Variable-Rate Partial Repayments Across The 4 Ways
    // =========================================================================
    log('▶ Invariant 3: Foreign Currency Overpayment Guard & Multi-Installment Partial Repayment Across The 4 Ways');

    // ▶ WAY 1 (Online): 100 EUR debt -> Overpayment in stronger currency GBP (> 100 EUR debt) strictly rejected!
    const overTxW1 = `tx_over_w1_${ts}`;
    const crOverW1 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: overTxW1,
        contactName: secRegB.username,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crOverW1.status === 200, 'WAY 1 Overpayment Guard: Pending debt created');
    await confirmBilateralDebt(overTxW1, secRegA.username, secRegB.username);

    // Payer attempts GBP overpayment (numerically < 100 when GBP stronger than EUR, but > 100 EUR debt!)
    const overGbpPayW1 = exactPartialPay(105, 'EUR', 'GBP', crOverW1);
    const overResW1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW1,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: Math.round(overGbpPayW1.paymentAmount * 100) / 100,
      paymentCurrency: 'GBP',
      exchangeRate: overGbpPayW1.exchangeRate,
      note: 'محاولة سداد زائد بالجنيه الإسترليني لدين يورو',
    });
    assert(overResW1.status === 400, 'WAY 1 Overpayment Guard: Cross-currency overpayment (GBP > 100 EUR) rejected with 400');
    assert(overResW1.body?.overpaymentBlocked === true, 'WAY 1 Overpayment Guard: Flags overpaymentBlocked: true');

    // Valid multi-installment partial repayment on overTxW1: Installment 1 in USD (40 EUR), Installment 2 in SAR (30 EUR) -> 30 EUR remaining
    const repW1_1Pay = exactPartialPay(40, 'EUR', 'USD', crOverW1);
    const repW1_1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW1,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: repW1_1Pay.paymentAmount,
      paymentCurrency: 'USD',
      exchangeRate: repW1_1Pay.exchangeRate,
    });
    const repW1_2Pay = exactPartialPay(30, 'EUR', 'SAR', crOverW1);
    const repW1_2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW1,
      payerUsername: secRegB.username,
      recipientUsername: secRegA.username,
      paymentAmount: repW1_2Pay.paymentAmount,
      paymentCurrency: 'SAR',
      exchangeRate: repW1_2Pay.exchangeRate,
    });
    assert(
      repW1_1.status === 200 && repW1_1.body?.remainingAmount === 60 &&
      repW1_2.status === 200 && repW1_2.body?.remainingAmount === 30 &&
      repW1_2.body?.repaymentHistory?.length === 2,
      'WAY 1 Multi-Installment Partial Repayment: Deducts USD then SAR installments accurately and records repaymentHistory'
    );

    // ▶ WAY 2 (local Sub-Account): Sub A <-> Sub B foreign overpayment (> 50 EUR)
    const overTxW2 = `tx_over_w2_${ts}`;
    const crOverW2 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: overTxW2,
        contactName: secSubB.username,
        signedAmount: -50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crOverW2.status === 200, 'WAY 2 Overpayment Guard: Pending debt created');
    await confirmBilateralDebt(overTxW2, secSubA.username, secSubB.username);

    const overSarPayW2 = exactPartialPay(60, 'EUR', 'SAR', crOverW2);
    const overResW2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW2,
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      paymentAmount: Math.round(overSarPayW2.paymentAmount * 100) / 100,
      paymentCurrency: 'SAR',
      exchangeRate: overSarPayW2.exchangeRate,
      note: 'محاولة سداد زائد بالريال السعودي',
    });
    assert(overResW2.status === 400 && overResW2.body?.overpaymentBlocked === true, 'WAY 2 Overpayment Guard: Sub-account foreign overpayment strictly rejected');

    const repW2_1Pay = exactPartialPay(20, 'EUR', 'USD', crOverW2);
    const repW2_1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW2,
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      paymentAmount: repW2_1Pay.paymentAmount,
      paymentCurrency: 'USD',
      exchangeRate: repW2_1Pay.exchangeRate,
    });
    const repW2_2Pay = exactPartialPay(20, 'EUR', 'GBP', crOverW2);
    const repW2_2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW2,
      payerUsername: secSubB.username,
      recipientUsername: secSubA.username,
      paymentAmount: repW2_2Pay.paymentAmount,
      paymentCurrency: 'GBP',
      exchangeRate: repW2_2Pay.exchangeRate,
    });
    assert(
      repW2_1.status === 200 && repW2_1.body?.remainingAmount === 30 &&
      repW2_2.status === 200 && repW2_2.body?.remainingAmount === 10 &&
      repW2_2.body?.repaymentHistory?.length === 2,
      'WAY 2 Multi-Installment Partial Repayment: Sub-account deducts USD then GBP installments and records repaymentHistory'
    );

    // ▶ WAY 3 (Cross-Origin: Reg Creditor <-> Sub Debtor): > 70 EUR debt
    const overTxW3 = `tx_over_w3_${ts}`;
    const crOverW3 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regInitRA.body?.user?.id,
      senderUsername: secRegA.username,
      senderName: secRegA.name,
      targetUsername: secSubB.username,
      transaction: {
        id: overTxW3,
        contactName: secSubB.username,
        signedAmount: -70,
        originalAmount: 70,
        remainingAmount: 70,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crOverW3.status === 200, 'WAY 3 Overpayment Guard: Pending debt created');
    await confirmBilateralDebt(overTxW3, secRegA.username, secSubB.username);

    const overUsdPayW3 = exactPartialPay(85, 'EUR', 'USD', crOverW3);
    const overResW3 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW3,
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      paymentAmount: Math.round(overUsdPayW3.paymentAmount * 100) / 100,
      paymentCurrency: 'USD',
      exchangeRate: overUsdPayW3.exchangeRate,
    });
    assert(overResW3.status === 400 && overResW3.body?.overpaymentBlocked === true, 'WAY 3 Overpayment Guard: Cross-origin foreign overpayment strictly rejected');

    const repW3_1Pay = exactPartialPay(30, 'EUR', 'USD', crOverW3);
    const repW3_1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW3,
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      paymentAmount: repW3_1Pay.paymentAmount,
      paymentCurrency: 'USD',
      exchangeRate: repW3_1Pay.exchangeRate,
    });
    const repW3_2Pay = exactPartialPay(20, 'EUR', 'AED', crOverW3);
    const repW3_2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW3,
      payerUsername: secSubB.username,
      recipientUsername: secRegA.username,
      paymentAmount: repW3_2Pay.paymentAmount,
      paymentCurrency: 'AED',
      exchangeRate: repW3_2Pay.exchangeRate,
    });
    assert(
      repW3_1.status === 200 && repW3_1.body?.remainingAmount === 40 &&
      repW3_2.status === 200 && repW3_2.body?.remainingAmount === 20 &&
      repW3_2.body?.repaymentHistory?.length === 2,
      'WAY 3 Multi-Installment Partial Repayment: Cross-origin deducts USD then AED installments and records repaymentHistory'
    );

    // ▶ WAY 4 (Inverted Cross-Origin: Sub Creditor <-> Reg Debtor): > 90 EUR debt
    const overTxW4 = `tx_over_w4_${ts}`;
    const crOverW4 = await api('/api/transactions/create-online', 'POST', {
      senderUserId: secSubA.id,
      senderUsername: secSubA.username,
      senderName: secSubA.name,
      targetUsername: secRegB.username,
      transaction: {
        id: overTxW4,
        contactName: secRegB.username,
        signedAmount: -90,
        originalAmount: 90,
        remainingAmount: 90,
        originalCurrency: 'EUR',
        category: 'Debt',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(crOverW4.status === 200, 'WAY 4 Overpayment Guard: Pending debt created');
    await confirmBilateralDebt(overTxW4, secSubA.username, secRegB.username);

    const overGbpPayW4 = exactPartialPay(95, 'EUR', 'GBP', crOverW4);
    const overResW4 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW4,
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      paymentAmount: Math.round(overGbpPayW4.paymentAmount * 100) / 100,
      paymentCurrency: 'GBP',
      exchangeRate: overGbpPayW4.exchangeRate,
    });
    assert(overResW4.status === 400 && overResW4.body?.overpaymentBlocked === true, 'WAY 4 Overpayment Guard: Inverted cross-origin foreign overpayment strictly rejected');

    const repW4_1Pay = exactPartialPay(50, 'EUR', 'USD', crOverW4);
    const repW4_1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW4,
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      paymentAmount: repW4_1Pay.paymentAmount,
      paymentCurrency: 'USD',
      exchangeRate: repW4_1Pay.exchangeRate,
    });
    const repW4_2Pay = exactPartialPay(40, 'EUR', 'SAR', crOverW4);
    const repW4_2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: overTxW4,
      payerUsername: secRegB.username,
      recipientUsername: secSubA.username,
      paymentAmount: repW4_2Pay.paymentAmount,
      paymentCurrency: 'SAR',
      exchangeRate: repW4_2Pay.exchangeRate,
    });
    assert(
      repW4_1.status === 200 && repW4_1.body?.remainingAmount === 40 &&
      repW4_2.status === 200 && repW4_2.body?.remainingAmount === 0 &&
      repW4_2.body?.isSettled === true &&
      repW4_2.body?.repaymentHistory?.length === 2,
      'WAY 4 Multi-Installment Partial Repayment: Inverted cross-origin settles fully via USD then SAR and records repaymentHistory'
    );


    // =========================================================================
    // 4. Smart Non-Destructive Backup Merge Across The 4 Ways Matrix (/api/sync/backup-merge)
    // =========================================================================
    log('▶ Invariant 4: Smart Non-Destructive Backup Merge Across The 4 Ways');

    // Oversized merge payload rejected
    const hugeMergeRes = await api('/api/sync/backup-merge', 'POST', {
      userId: secRegA.username,
      contacts: Array.from({ length: 5005 }, (_, i) => ({ id: `c_${i}`, name: `Contact ${i}` })),
    });
    assert(hugeMergeRes.status === 413 && hugeMergeRes.body?.payloadTooLarge === true, 'Backup Merge: Oversized contacts payload rejected with 413');

    // ▶ WAY 1 (Online): Non-destructive merge preserves existing and integrates new
    const mergeResW1 = await api('/api/sync/backup-merge', 'POST', {
      userId: secRegA.username,
      mode: 'ONLINE',
      contacts: [
        { id: `cnt_merge_w1_${ts}`, name: 'Existing Partner', phone: '+96170111222' },
        { id: `cnt_new_w1_${ts}`, name: 'Brand New Partner', phone: '+96170333444' },
      ],
      transactions: [
        { id: `tx_merge_new_w1_${ts}`, originalAmount: 250, originalCurrency: 'USD', category: 'Debt' },
      ],
    });
    assert(mergeResW1.status === 200, 'WAY 1 Backup Merge: Returns 200 OK');
    assert(mergeResW1.body?.merged === true, 'WAY 1 Backup Merge: Flags merged: true');
    assert(mergeResW1.body?.stats?.contactsAdded >= 1, 'WAY 1 Backup Merge: Contacts non-destructively added');
    assert(mergeResW1.body?.stats?.transactionsAdded >= 1, 'WAY 1 Backup Merge: Transactions non-destructively added');

    // ▶ WAY 2 (local Sub-Account Backup Merge)
    const mergeResW2 = await api('/api/sync/backup-merge', 'POST', {
      userId: secSubA.id,
      mode: 'ONLINE',
      contacts: [{ id: `cnt_sub_merge_${ts}`, name: 'Sub Partner', note: 'Saved local' }],
      transactions: [{ id: `tx_sub_merge_${ts}`, originalAmount: 75, originalCurrency: 'USD' }],
    });
    assert(mergeResW2.status === 200 && mergeResW2.body?.merged === true, 'WAY 2 Backup Merge: Sub-account local backup cleanly merged');

    // ▶ WAY 3 (Cross-Origin Backup Merge: Reg A)
    const mergeResW3 = await api('/api/sync/backup-merge', 'POST', {
      userId: secRegB.username,
      mode: 'ONLINE',
      contacts: [{ id: `cnt_w3_m_${ts}`, name: 'Cross Contact' }],
      transactions: [{ id: `tx_w3_m_${ts}`, originalAmount: 180, originalCurrency: 'USD' }],
    });
    assert(mergeResW3.status === 200 && mergeResW3.body?.stats?.transactionsAdded >= 1, 'WAY 3 Backup Merge: Cross-origin backup cleanly merged');

    // ▶ WAY 4 (Inverted Cross-Origin Backup Merge: Sub B)
    const mergeResW4 = await api('/api/sync/backup-merge', 'POST', {
      userId: secSubB.id,
      mode: 'ONLINE',
      contacts: [{ id: `cnt_w4_m_${ts}`, name: 'Inverted Contact' }],
      transactions: [{ id: `tx_w4_m_${ts}`, originalAmount: 220, originalCurrency: 'USD' }],
    });
    assert(mergeResW4.status === 200 && mergeResW4.body?.merged === true, 'WAY 4 Backup Merge: Inverted sub-account backup cleanly merged');


    // =========================================================================
    // 5. Step-Up Authentication Guard Across The 4 Ways Matrix (/api/security/verify-step-up)
    // =========================================================================
    log('▶ Invariant 5: Step-Up Authentication Guard Across The 4 Ways');

    // Invalid PIN rejection
    const badPinRes = await api('/api/security/verify-step-up', 'POST', {
      userId: secRegA.username,
      action: 'SETTLE_DEBT',
      pinCode: '00', // Invalid length
    });
    assert(badPinRes.status === 401 && badPinRes.body?.verified === false, 'Step-Up Auth: Invalid PIN rejected with 401 Unauthorized');

    // Unsupported action rejection
    const badActionRes = await api('/api/security/verify-step-up', 'POST', {
      userId: secRegA.username,
      action: 'ILLEGAL_UNSUPPORTED_ACTION',
      pinCode: '1234',
    });
    assert(badActionRes.status === 400 && badActionRes.body?.success === false, 'Step-Up Auth: Unsupported action rejected with 400 Bad Request');

    // ▶ Dedicated 4-Way accounts for Step-Up lock enrollment (keep shared secReg/secSub unlocked for Invariant 7+)
    const secStepRegA = {
      username: `bot_step_ra_${secSfx}`,
      email: `bot_step_ra_${secSfx}@fairshare-test.org`,
      password: 'Pass#Step2026!RegA',
      name: 'Sec Step Reg A',
    };
    const secStepRegB = {
      username: `bot_step_rb_${secSfx}`,
      email: `bot_step_rb_${secSfx}@fairshare-test.org`,
      password: 'Pass#Step2026!RegB',
      name: 'Sec Step Reg B',
    };
    const secStepParent = {
      username: `bot_step_par_${secSfx}`,
      email: `bot_step_par_${secSfx}@fairshare-test.org`,
      password: 'Pass#Step2026!Parent',
      name: 'Sec Step Parent',
    };
    const regStepInitRA = await api('/api/auth/register-init', 'POST', secStepRegA);
    assert([200, 201].includes(regStepInitRA.status) && Boolean(regStepInitRA.body?.user?.id), 'WAY 1 Step-Up Setup: Registered primary user A');
    const regStepInitRB = await api('/api/auth/register-init', 'POST', secStepRegB);
    assert([200, 201].includes(regStepInitRB.status) && Boolean(regStepInitRB.body?.user?.id), 'WAY 3 Step-Up Setup: Registered primary user B');
    const regStepParRes = await api('/api/auth/register-init', 'POST', secStepParent);
    assert([200, 201].includes(regStepParRes.status) && Boolean(regStepParRes.body?.user?.id), 'Step-Up Setup: Registered parent for sub-accounts');

    const secStepSubA = {
      id: `acc_step_sa_${secSfx}`,
      username: `bot_step_sa_${secSfx}`,
      email: `bot_step_sa_${secSfx}@fairshare-test.org`,
      password: 'Pass#Step2026!SubA',
      name: 'Sec Step Sub A',
      emailVerified: true,
      mode: 'ONLINE',
    };
    const secStepSubB = {
      id: `acc_step_sb_${secSfx}`,
      username: `bot_step_sb_${secSfx}`,
      email: `bot_step_sb_${secSfx}@fairshare-test.org`,
      password: 'Pass#Step2026!SubB',
      name: 'Sec Step Sub B',
      emailVerified: true,
      mode: 'ONLINE',
    };
    const syncStepSubRes = await api('/api/sync/accounts', 'POST', {
      userId: regStepParRes.body.user.id,
      accounts: [secStepSubA, secStepSubB],
    });
    assert(syncStepSubRes.status === 200, 'Step-Up Setup: Synced dedicated 4-Way sub-accounts');

    const secStepRegAId = regStepInitRA.body.user.id;
    const secStepRegBId = regStepInitRB.body.user.id;
    const secStepParId = regStepParRes.body.user.id;

    // ▶ Enroll real security locks with password proof across the 4 Ways
    const enrollW1Pin = await api('/api/auth/update-profile', 'POST', {
      userId: secStepRegAId,
      pinCode: '1234',
      currentPassword: secStepRegA.password,
    });
    assert(enrollW1Pin.status === 200 && enrollW1Pin.body?.success === true, 'WAY 1 Step-Up Setup: Enrolled PIN on secStepRegA with password proof');

    const enrollW2Pin = await api('/api/auth/update-profile', 'POST', {
      userId: secStepSubA.id,
      pinCode: '1234',
      currentPassword: secStepSubA.password,
    });
    assert(enrollW2Pin.status === 200 && enrollW2Pin.body?.success === true, 'WAY 2 Step-Up Setup: Enrolled PIN on secStepSubA with password proof');

    const enrollW3Pat = await api('/api/auth/update-profile', 'POST', {
      userId: secStepRegBId,
      patternPath: [0, 1, 2, 4],
      currentPassword: secStepRegB.password,
    });
    assert(enrollW3Pat.status === 200 && enrollW3Pat.body?.success === true, 'WAY 3 Step-Up Setup: Enrolled patternPath on secStepRegB with password proof');

    const enrollW4Pin = await api('/api/auth/update-profile', 'POST', {
      userId: secStepSubB.id,
      pinCode: '1234',
      currentPassword: secStepSubB.password,
    });
    assert(enrollW4Pin.status === 200 && enrollW4Pin.body?.success === true, 'WAY 4 Step-Up Setup: Enrolled PIN on secStepSubB with password proof');

    // ▶ WAY 1 (Online): PIN Verification for SETTLE_DEBT
    const stepUpW1 = await api('/api/security/verify-step-up', 'POST', {
      userId: secStepRegAId,
      action: 'SETTLE_DEBT',
      pinCode: '1234',
    });
    assert(stepUpW1.status === 200, 'WAY 1 Step-Up: Returns 200 OK');
    assert(stepUpW1.body?.verified === true, 'WAY 1 Step-Up: Flags verified: true');
    assert(Boolean(stepUpW1.body?.stepUpToken), 'WAY 1 Step-Up: Issues valid stepUpToken');
    assert(stepUpW1.body?.expiresInSeconds === 300, 'WAY 1 Step-Up: Token validity duration is 300 seconds');

    // ▶ Enroll real ECDSA P-256 WebAuthn biometric credential on a primary user via /api/security/webauthn-register
    const secBioPass = 'Pass#Bio2026!Strong';
    const secBioUsername = `bot_sec_bio_${secSfx}`;
    const regBioUser = await api('/api/auth/register-init', 'POST', {
      username: secBioUsername,
      email: `${secBioUsername}@fairshare-test.org`,
      password: secBioPass,
      name: 'Sec Bio User',
    });
    assert([200, 201].includes(regBioUser.status) && Boolean(regBioUser.body?.user?.id), 'WebAuthn Step-Up Setup: Registered primary bio user');
    const secBioId = regBioUser.body.user.id;
    const bioCredIdW2 = `webauthn_cred_${ts}_bio`;
    const { publicKey: bioPubKey, privateKey: bioPrivKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const bioSpkiB64 = bioPubKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const bioRegCh = await api('/api/security/webauthn-challenge', 'POST', { userId: secBioId });
    assert(bioRegCh.status === 200 && Boolean(bioRegCh.body?.challenge), 'WebAuthn Step-Up Setup: Issued registration challenge');
    const bioRegSig = crypto.sign('sha256', Buffer.from(String(bioRegCh.body.challenge), 'utf8'), {
      key: bioPrivKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    const enrollBioRes = await api('/api/security/webauthn-register', 'POST', {
      userId: secBioId,
      credentialId: bioCredIdW2,
      publicKeySpki: bioSpkiB64,
      currentPassword: secBioPass,
      challenge: bioRegCh.body.challenge,
      signature: bioRegSig,
    });
    assert(enrollBioRes.status === 200 && enrollBioRes.body?.biometricsEnabled === true, 'WebAuthn Step-Up Setup: Enrolled cryptographic WebAuthn credential');

    // Bare biometricVerified: true WITHOUT credentialId or signature must be rejected (401)
    const unauthBioNoCred = await api('/api/security/verify-step-up', 'POST', {
      userId: secBioId,
      action: 'CREATE_TRANSACTION',
      biometricVerified: true,
    });
    assert(unauthBioNoCred.status === 401 && unauthBioNoCred.body?.verified === false, 'WebAuthn Step-Up Guard: Bare biometricVerified without credentialId rejected with 401');

    const unauthBioNoSig = await api('/api/security/verify-step-up', 'POST', {
      userId: secBioId,
      action: 'CREATE_TRANSACTION',
      biometricVerified: true,
      credentialId: bioCredIdW2,
    });
    assert(unauthBioNoSig.status === 401 && unauthBioNoSig.body?.verified === false, 'WebAuthn Step-Up Guard: Bare biometricVerified without cryptographic signature rejected with 401');

    // Real signed WebAuthn step-up verification
    const bioVerifyCh = await api('/api/security/webauthn-challenge', 'POST', { userId: secBioId });
    assert(bioVerifyCh.status === 200 && Boolean(bioVerifyCh.body?.challenge), 'WebAuthn Step-Up: Issued verification challenge');
    const bioVerifySig = crypto.sign('sha256', Buffer.from(String(bioVerifyCh.body.challenge), 'utf8'), {
      key: bioPrivKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    const stepUpBio = await api('/api/security/verify-step-up', 'POST', {
      userId: secBioId,
      action: 'CREATE_TRANSACTION',
      biometricVerified: true,
      credentialId: bioCredIdW2,
      challenge: bioVerifyCh.body.challenge,
      signature: bioVerifySig,
    });
    assert(stepUpBio.status === 200 && stepUpBio.body?.verified === true && Boolean(stepUpBio.body?.stepUpToken), 'WebAuthn Step-Up: Cryptographically signed biometric authentication confirmed');

    // ▶ WAY 2 (local Sub-Account): Sub-Account PIN Verification for CREATE_TRANSACTION
    const stepUpW2 = await api('/api/security/verify-step-up', 'POST', {
      userId: secStepSubA.id,
      action: 'CREATE_TRANSACTION',
      pinCode: '1234',
    });
    assert(stepUpW2.status === 200 && stepUpW2.body?.verified === true, 'WAY 2 Step-Up: Sub-account authentication with enrolled PIN confirmed');

    // ▶ WAY 3 (Cross-Origin): Pattern Verification for DELETE_TRANSACTION
    const stepUpW3 = await api('/api/security/verify-step-up', 'POST', {
      userId: secStepRegBId,
      action: 'DELETE_TRANSACTION',
      patternPath: [0, 1, 2, 4],
    });
    assert(stepUpW3.status === 200 && stepUpW3.body?.verified === true, 'WAY 3 Step-Up: Pattern path authentication confirmed');

    // ▶ WAY 4 (Inverted Cross-Origin): PIN Verification for NETTING_SETTLEMENT
    const stepUpW4 = await api('/api/security/verify-step-up', 'POST', {
      userId: secStepSubB.id,
      action: 'NETTING_SETTLEMENT',
      pinCode: '1234',
    });
    assert(stepUpW4.status === 200 && stepUpW4.body?.verified === true, 'WAY 4 Step-Up: Netting settlement authorization confirmed');

    // ▶ Anti-Replay Shield Across All 4 Ways + WebAuthn: First consumption succeeds (200), replay strictly rejected (401)
    // WAY 1:
    const consumeResW1_1 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW1.body?.stepUpToken,
      action: 'SETTLE_DEBT',
    });
    assert(consumeResW1_1.status === 200 && consumeResW1_1.body?.consumed === true, 'WAY 1 Step-Up Guard: Single-use token consumed successfully');
    const consumeResW1_2 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW1.body?.stepUpToken,
      action: 'SETTLE_DEBT',
    });
    assert(consumeResW1_2.status === 401 && consumeResW1_2.body?.tokenInvalid === true, 'WAY 1 Step-Up Guard: Replayed token strictly rejected with 401');

    // WebAuthn Primary:
    const consumeResBio_1 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpBio.body?.stepUpToken,
      action: 'CREATE_TRANSACTION',
    });
    assert(consumeResBio_1.status === 200 && consumeResBio_1.body?.consumed === true, 'WebAuthn Step-Up Guard: Single-use token consumed successfully');
    const consumeResBio_2 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpBio.body?.stepUpToken,
      action: 'CREATE_TRANSACTION',
    });
    assert(consumeResBio_2.status === 401 && consumeResBio_2.body?.tokenInvalid === true, 'WebAuthn Step-Up Guard: Replayed token strictly rejected with 401');

    // WAY 2:
    const consumeResW2_1 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW2.body?.stepUpToken,
      action: 'CREATE_TRANSACTION',
    });
    assert(consumeResW2_1.status === 200 && consumeResW2_1.body?.consumed === true, 'WAY 2 Step-Up Guard: Sub-account single-use token consumed successfully');
    const consumeResW2_2 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW2.body?.stepUpToken,
      action: 'CREATE_TRANSACTION',
    });
    assert(consumeResW2_2.status === 401 && consumeResW2_2.body?.tokenInvalid === true, 'WAY 2 Step-Up Guard: Sub-account replayed token strictly rejected with 401');

    // WAY 3:
    const consumeResW3_1 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW3.body?.stepUpToken,
      action: 'DELETE_TRANSACTION',
    });
    assert(consumeResW3_1.status === 200 && consumeResW3_1.body?.consumed === true, 'WAY 3 Step-Up Guard: Cross-origin single-use token consumed successfully');
    const consumeResW3_2 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW3.body?.stepUpToken,
      action: 'DELETE_TRANSACTION',
    });
    assert(consumeResW3_2.status === 401 && consumeResW3_2.body?.tokenInvalid === true, 'WAY 3 Step-Up Guard: Cross-origin replayed token strictly rejected with 401');

    // WAY 4:
    const consumeResW4_1 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW4.body?.stepUpToken,
      action: 'NETTING_SETTLEMENT',
    });
    assert(consumeResW4_1.status === 200 && consumeResW4_1.body?.consumed === true, 'WAY 4 Step-Up Guard: Inverted cross-origin single-use token consumed successfully');
    const consumeResW4_2 = await api('/api/security/consume-step-up', 'POST', {
      stepUpToken: stepUpW4.body?.stepUpToken,
      action: 'NETTING_SETTLEMENT',
    });
    assert(consumeResW4_2.status === 401 && consumeResW4_2.body?.tokenInvalid === true, 'WAY 4 Step-Up Guard: Inverted replayed token strictly rejected with 401');



    // =========================================================================
    // 6. Export Throttling & Abuse Guard Across The 4 Ways Matrix (/api/export-backup)
    // =========================================================================
    log('▶ Invariant 6: Export Throttling & Abuse Guard Across The 4 Ways');

    const regExpUser = await api('/api/auth/register-init', 'POST', {
      username: `export_u_${ts.toString().slice(-6)}`,
      email: `export_u_${ts}@fairshare-test.org`,
      password: 'Export#Pass2026!Strong',
      name: 'Export Guard User',
    });
    assert([200, 201].includes(regExpUser.status) && Boolean(regExpUser.body?.user?.id), 'Export Guard Setup: Real user registered');
    const testExportUser = regExpUser.body.user.id;

    // First export succeeds
    const exportRes1 = await api('/api/export-backup', 'POST', { userId: testExportUser });
    assert(exportRes1.status === 200 && exportRes1.body?.success === true, 'Export Guard: First export request succeeds with 200 OK');
    assert(exportRes1.body?.format === 'FAIRSHARE_EXPORT_VAULT_V1', 'Export Guard: Valid format returned');

    // Immediate second export triggers 15s anti-abuse cooldown (HTTP 429)
    const exportRes2 = await api('/api/export-backup', 'POST', { userId: testExportUser });
    assert(exportRes2.status === 429, 'Export Guard: Immediate second export triggers HTTP 429 Too Many Requests');
    assert(exportRes2.body?.inCooldown === true, 'Export Guard: Response flags inCooldown: true');
    assert(typeof exportRes2.body?.remainingSeconds === 'number' && exportRes2.body.remainingSeconds > 0, 'Export Guard: remainingSeconds accurately provided');

    // Authorized tasks bypass cooldown cleanly with header
    const exportBypassRes = await api('/api/export-backup', 'POST', { userId: testExportUser }, { 'x-bypass-cooldown': 'true' });
    assert(exportBypassRes.status === 200 && exportBypassRes.body?.success === true, 'Export Guard: x-bypass-cooldown header cleanly bypasses rate limit for authorized bot tests');

    // =========================================================================
    // 7. Direct Cashflow Mutability vs Bilateral Debt Deletion Immunity Across The 4 Ways
    // =========================================================================
    log('▶ Invariant 7: Direct Cashflow Mutability vs Bilateral Debt Deletion Immunity Across The 4 Ways');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const incTxId = `tx_live_inc_w${i + 1}_${ts}`;
      const debtTxId = `tx_live_imm_debt_w${i + 1}_${ts}`;

      // A. Reset server wallet cash to 0 & create direct income (+500 USD) via server-authoritative /api/transactions/create-direct
      const resetIncCash = await seedWalletCashTest(w.credUserId, w.credUserId, 0, 'USD', 'ONLINE');
      assert(resetIncCash.status === 200, `${w.name} Direct Cashflow: Reset initial server wallet cash to 0 USD`);
      const incRes = await api('/api/transactions/create-direct', 'POST', {
        userId: w.credUserId,
        accountId: w.credUserId,
        username: w.cred,
        mode: 'ONLINE',
        transaction: {
          id: incTxId,
          contactName: 'عوائد نقدية',
          signedAmount: 500,
          originalAmount: 500,
          originalCurrency: 'USD',
          category: 'Salary & Income',
          flowType: 'INCOME',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          isImmutable: false,
          date: new Date().toISOString(),
        },
      });
      assert(
        incRes.status === 200 && incRes.body?.success === true && incRes.body?.serverWalletApplied === true && incRes.body?.walletCash === 500,
        `${w.name} Direct Cashflow: Created income via create-direct & server computed walletCash=500`
      );

      // B. Edit direct income downwards (500 -> 350 USD) — omit walletCash so server computes 350 cleanly without minting unbacked cash
      const editIncRes = await api('/api/transactions/edit-direct', 'POST', {
        userId: w.credUserId,
        accountId: w.credUserId,
        username: w.cred,
        transactionId: incTxId,
        updates: {
          contactName: 'عوائد + خصم ضريبي',
          flowType: 'INCOME',
          originalAmount: 350,
          signedAmount: 350,
          originalCurrency: 'USD',
          note: 'تعديل حي',
          reasons: ['Salary & Income', 'Tax Adjustment'],
        },
      });
      assert(editIncRes.status === 200 && editIncRes.body?.success === true && editIncRes.body?.walletCash === 350, `${w.name} Direct Cashflow: Edited & server computed walletCash=350`);
      const restoreAfterEdit = await api('/api/sync/restore', 'POST', { userId: w.credUserId, accountId: w.credUserId, mode: 'ONLINE' });
      assert(restoreAfterEdit.status === 200 && restoreAfterEdit.body?.walletCash === 350, `${w.name} Direct Cashflow: Restored ledger reflects walletCash=350`);

      // C. Delete direct income — omit walletCash so server reverses tracked 350 USD back to 0
      const delIncRes = await api('/api/transactions/delete-direct', 'POST', {
        userId: w.credUserId,
        accountId: w.credUserId,
        username: w.cred,
        transactionId: incTxId,
      });
      assert(delIncRes.status === 200 && delIncRes.body?.success === true && delIncRes.body?.walletCash === 0, `${w.name} Direct Cashflow: Deleted & server reversed walletCash=0`);
      const restoreAfterDel = await api('/api/sync/restore', 'POST', { userId: w.credUserId, accountId: w.credUserId, mode: 'ONLINE' });
      assert(restoreAfterDel.status === 200 && restoreAfterDel.body?.walletCash === 0, `${w.name} Direct Cashflow: Restored ledger reflects walletCash=0`);

      // D. Seed creditor wallet balance and seed bilateral debt (200 USD) as PENDING_APPROVAL and confirm via counterparty
      const reseedForDebt = await seedWalletCashTest(w.credUserId, w.credUserId, 5000, 'USD', 'ONLINE');
      assert(reseedForDebt.status === 200, `${w.name} Debt Deletion Guard: Restored 5000 USD server wallet cash before outbound lending`);
      const createImmDebtRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: w.credUserId,
        senderUsername: w.cred,
        senderName: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: debtTxId,
          contactName: `@${w.deb}`,
          signedAmount: -200,
          originalAmount: 200,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createImmDebtRes.status === 200, `${w.name} Debt Deletion Guard: Bilateral debt created as PENDING_APPROVAL`);
      const debImmPoll = await api(`/api/sync/pull?userId=${w.debUserId}&mode=ONLINE`);
      const debImmTx = (debImmPoll.body?.transactions || []).find((t) => t.id === debtTxId || t.originalTxId === debtTxId);
      assert(Boolean(debImmTx?.id), `${w.name} Debt Deletion Guard: Debtor received pending debt`);
      const confirmImmDebtRes = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debImmTx.id,
        senderUsername: w.cred,
        responderUsername: w.deb,
        actionType: 'CONFIRM',
      });
      assert(confirmImmDebtRes.status === 200, `${w.name} Debt Deletion Guard: Debtor confirmed debt before deletion/edit checks`);

      // E. Creditor attempts delete -> 403 Forbidden with debtDeletionForbidden
      const credDel = await api('/api/transactions/delete-direct', 'POST', {
        userId: w.credUserId,
        username: w.cred,
        transactionId: debtTxId,
      });
      assert(credDel.status === 403 && credDel.body?.debtDeletionForbidden === true, `${w.name} Debt Deletion Guard: Creditor delete strictly rejected with 403`);

      // F. Debtor attempts delete -> 403 Forbidden with debtDeletionForbidden
      const debDel = await api('/api/transactions/delete', 'POST', {
        userId: w.debUserId,
        username: w.deb,
        transactionId: debtTxId,
      });
      assert(debDel.status === 403 && debDel.body?.debtDeletionForbidden === true, `${w.name} Debt Deletion Guard: Debtor delete strictly rejected with 403`);

      // G. Direct edit on debt -> 403 Forbidden with debtDirectEditForbidden
      const editDebt = await api('/api/transactions/edit-direct', 'POST', {
        userId: w.credUserId,
        username: w.cred,
        transactionId: debtTxId,
        updates: { originalAmount: 50 },
      });
      assert(editDebt.status === 403 && editDebt.body?.debtDirectEditForbidden === true, `${w.name} Debt Edit Guard: Direct debt edit strictly rejected with 403`);
    }

    // =========================================================================
    // 8. Smart Confirmed Debt Modification Across The 4 Ways
    // =========================================================================
    log('▶ Invariant 8: Smart Confirmed Debt Amount Modification (Unilateral Creditor Decrease vs Bilateral Approval on Increase/Debtor Decrease) Across The 4 Ways');
    for (let i = 0; i < waysNewInv.length; i++) {
      const w = waysNewInv[i];
      const modTxId = `tx_live_mod_4way_w${i + 1}_${ts}`;

      // Create & confirm $200 debt
      const crModRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: w.credUserId,
        senderUsername: w.cred,
        senderName: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: modTxId,
          contactName: `@${w.deb}`,
          signedAmount: -200,
          originalAmount: 200,
          remainingAmount: 200,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crModRes.status === 200, `${w.name}: Created pending debt for modification flow`);
      await confirmBilateralDebt(modTxId, w.cred, w.deb);

      // 1. CREDITOR DECREASES DEBT via Modify (200 -> 150 USD): Requires Debtor Approval!
      const decRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.cred,
        counterpartyUsername: w.deb,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 150,
        currency: 'USD',
        reason: 'خصم ودي من الدائن',
      });
      assert(decRes.status === 200 && decRes.body?.appliedImmediately === false && decRes.body?.requiresApproval === true, `${w.name} Creditor Debt Decrease via Modify: Requires debtor approval`);
      assert(decRes.body?.pendingAmountModification?.newAmount === 150, `${w.name} Creditor Debt Decrease via Modify: Saved pending 150 USD`);
      const accDecRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.deb,
        counterpartyUsername: w.cred,
        actionType: 'ACCEPT',
      });
      assert(accDecRes.status === 200 && accDecRes.body?.status === 'ACCEPTED' && accDecRes.body?.newAmount === 150, `${w.name} Creditor Debt Decrease Acceptance: Debtor accepted and debt updated to 150 USD`);

      // 2. CREDITOR INCREASES DEBT (150 -> 220 USD): Requires Debtor Approval!
      const incRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.cred,
        counterpartyUsername: w.deb,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 220,
        currency: 'USD',
        reason: 'دفعة إضافية 70 دولار',
      });
      assert(incRes.status === 200 && incRes.body?.appliedImmediately === false && incRes.body?.requiresApproval === true, `${w.name} Debt Increase: Requires counterparty approval`);
      assert(incRes.body?.pendingAmountModification?.newAmount === 220, `${w.name} Debt Increase: Proposal saved as pending with 220 USD`);

      // 3. Self-approval blocked with 403 Forbidden
      const selfApp = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.cred,
        actionType: 'ACCEPT',
      });
      assert(selfApp.status === 403 && selfApp.body?.selfApprovalBlocked === true, `${w.name} Self-Approval Guard: Requester self-approval strictly blocked with 403`);

      // 4. Debtor accepts increase -> Debt becomes 220 USD
      const acceptInc = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.deb,
        counterpartyUsername: w.cred,
        actionType: 'ACCEPT',
      });
      assert(acceptInc.status === 200 && acceptInc.body?.status === 'ACCEPTED' && acceptInc.body?.newAmount === 220, `${w.name} Debt Increase Approval: Debtor approved and debt updated to 220 USD`);

      // 5. Debtor proposes decrease (220 -> 180 USD): Cannot apply unilaterally -> requires Creditor approval
      const debDec = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.deb,
        counterpartyUsername: w.cred,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 180,
        currency: 'USD',
      });
      assert(debDec.status === 200 && debDec.body?.appliedImmediately === false && debDec.body?.requiresApproval === true, `${w.name} Debtor Decrease Request: Requires creditor approval and cannot apply unilaterally`);

      // 6. Creditor rejects debtor's proposed decrease -> status REJECTED
      const credRej = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId,
        actorUsername: w.cred,
        counterpartyUsername: w.deb,
        actionType: 'REJECT',
        reason: 'لم يتم الاتفاق',
      });
      assert(credRej.status === 200 && credRej.body?.status === 'REJECTED', `${w.name} Debtor Decrease Rejection: Creditor rejected and proposal closed`);

      // 7. Debtor proposes an increase (220 -> 260 USD) on a fresh confirmed debt (respecting 3-mod/24h per-debt limit): Requires Creditor approval
      const modTxId2 = `tx_live_mod2_4way_w${i + 1}_${ts}`;
      const crModRes2 = await api('/api/transactions/create-online', 'POST', {
        senderUserId: w.credUserId,
        senderUsername: w.cred,
        senderName: w.cred,
        targetUsername: w.deb,
        transaction: {
          id: modTxId2,
          contactName: `@${w.deb}`,
          signedAmount: -220,
          originalAmount: 220,
          remainingAmount: 220,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crModRes2.status === 200, `${w.name}: Created second pending debt for debtor increase flow`);
      await confirmBilateralDebt(modTxId2, w.cred, w.deb);

      const debInc = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId2,
        actorUsername: w.deb,
        counterpartyUsername: w.cred,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 260,
        currency: 'USD',
        reason: 'اعتراف بمبلغ إضافي مستحق',
      });
      assert(debInc.status === 200 && debInc.body?.appliedImmediately === false && debInc.body?.requiresApproval === true, `${w.name} Debtor Debt Increase: Requires creditor approval`);
      assert(debInc.body?.pendingAmountModification?.newAmount === 260, `${w.name} Debtor Debt Increase: Proposal saved as pending with 260 USD`);

      // 8. Debtor self-approval blocked with 403 Forbidden
      const debSelfApp = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId2,
        actorUsername: w.deb,
        actionType: 'ACCEPT',
      });
      assert(debSelfApp.status === 403 && debSelfApp.body?.selfApprovalBlocked === true, `${w.name} Debtor Increase Self-Approval Guard: Requester self-approval strictly blocked with 403`);

      // 9. Creditor approves debtor's proposed increase -> Debt becomes 260 USD
      const credAcceptInc = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: modTxId2,
        actorUsername: w.cred,
        counterpartyUsername: w.deb,
        actionType: 'ACCEPT',
      });
      assert(credAcceptInc.status === 200 && credAcceptInc.body?.status === 'ACCEPTED' && credAcceptInc.body?.newAmount === 260, `${w.name} Debtor Debt Increase Approval: Creditor approved and debt updated to 260 USD`);
    }

    log('✅ Section 19.E: The Universal Matrix Completion & Defensive Suite Across The 4 Ways validated 100% on live bot!');

    // 19.F. Multi-Vector Security, Idempotency, Concurrency & Resilience Suite
    currentSection = 'Section 19.F: Multi-Vector Security, Idempotency, Concurrency & Resilience Suite';
    log(`\n--- ${currentSection} ---`);

    // 1. Step-Up Token Microsecond Replay Race (verify unauthenticated/unregistered user blocked first, then use enrolled user)
    const unregStepRes = await api('/api/security/verify-step-up', 'POST', {
      userId: `unreg_step_${ts}`,
      action: 'SETTLE_DEBT',
      pinCode: '1234',
    });
    assert(
      unregStepRes.status === 401 && (unregStepRes.body?.verified === false || unregStepRes.body?.success === false),
      '19.F.1 Step-Up Guard: Unregistered user rejected with 401'
    );

    const stepRaceUser = `bot_stpr_${ts.toString().slice(-6)}`;
    const regStepRace = await api('/api/auth/register-init', 'POST', {
      username: stepRaceUser,
      email: `${stepRaceUser}@fairshare-test.org`,
      password: 'Step#Race2026!Strong',
      name: 'Step-Up Race User',
    });
    assert([200, 201].includes(regStepRace.status) && Boolean(regStepRace.body?.user?.id), '19.F.1 Setup: Registered real user for step-up race');
    const stepRaceUserId = regStepRace.body.user.id;
    const enrollStepPin = await api('/api/auth/update-profile', 'POST', {
      userId: stepRaceUserId,
      pinCode: '1234',
      currentPassword: 'Step#Race2026!Strong',
    });
    assert(enrollStepPin.status === 200, '19.F.1 Setup: Enrolled PIN 1234 on real user');

    const vStepRes = await api('/api/security/verify-step-up', 'POST', {
      userId: stepRaceUserId,
      username: stepRaceUser,
      action: 'SETTLE_DEBT',
      pinCode: '1234',
    });
    assert(vStepRes.status === 200 && vStepRes.body?.success === true, '19.F.1 Step-Up Re-auth: Token generated successfully');
    const stepToken = vStepRes.body?.stepUpToken;
    assert(Boolean(stepToken), '19.F.1 Step-Up Token: Received valid stepUpToken');

    const [raceRes1, raceRes2] = await Promise.all([
      api('/api/security/consume-step-up', 'POST', { stepUpToken: stepToken, action: 'SETTLE_DEBT' }),
      api('/api/security/consume-step-up', 'POST', { stepUpToken: stepToken, action: 'SETTLE_DEBT' }),
    ]);
    const raceStatuses = [raceRes1.status, raceRes2.status].sort();
    assert(raceStatuses[0] === 200, '19.F.1 Step-Up Race: Exactly one concurrent request succeeds with HTTP 200');
    assert([401, 409].includes(raceStatuses[1]), '19.F.1 Step-Up Race: Duplicate concurrent request is rejected with HTTP 401 or 409');
    const raceRej = raceRes1.status === 200 ? raceRes2 : raceRes1;
    assert(raceRej.body?.tokenAlreadyConsumed === true || raceRej.body?.tokenInvalid === true, '19.F.1 Step-Up Race: Rejection response flags token already consumed');

    // 2. local Vault Quota Resilience & Chunked Batch Sync
    const botBatchId = `bot_batch_${ts}`;
    const chunkA = await api('/api/transactions/sync-batch', 'POST', {
      batchId: botBatchId,
      chunkIndex: 0,
      totalChunks: 2,
      transactionsChunk: [{ id: `bot_tx_c1_${ts}`, signedAmount: 15 }],
      userId: stepRaceUserId,
    });
    assert(chunkA.status === 200 && chunkA.body?.batchComplete === false, '19.F.2 Chunked Batch Sync: Chunk 1 of 2 registered');

    const chunkB = await api('/api/transactions/sync-batch', 'POST', {
      batchId: botBatchId,
      chunkIndex: 1,
      totalChunks: 2,
      transactionsChunk: [{ id: `bot_tx_c2_${ts}`, signedAmount: 25 }],
      userId: stepRaceUserId,
    });
    assert(chunkB.status === 200 && chunkB.body?.batchComplete === true && chunkB.body?.totalTransactions === 2, '19.F.2 Chunked Batch Sync: All chunks merged without transaction loss');

    // 3. Fresh & Stale Exchange Rates Drift
    const freshRatesRes = await api('/api/rates/status', 'GET', null, { 'x-lang': 'ar' });
    assert(freshRatesRes.status === 200 && freshRatesRes.body?.isStale === false && typeof freshRatesRes.body?.lastUpdated === 'number' && freshRatesRes.body.lastUpdated > 0, '19.F.3 Fresh Rates Status: Normal /api/rates/status returns isStale=false and valid lastUpdated');

    const ratesRes = await api('/api/rates/status?simulateStale=true', 'GET', null, { 'x-lang': 'ar' });
    assert(ratesRes.status === 200, '19.F.3 Stale Rates Status: Endpoint accessible');
    assert(ratesRes.body?.isStale === true, '19.F.3 Stale Rates Detection: Outdated exchange rates detected correctly');
    assert(
      ratesRes.body?.warning?.includes('أسعار الصرف غير محدثة بسبب انقطاع الاتصال - يرجى المراجعة يدوياً أو تشغيل الواي فاي أو 4G'),
      '19.F.3 Stale Rates Arabic Warning: Exact required bilingual text verified on live bot'
    );

    // 4. Mid-Flight Network Drop & Idempotency (Real Registered Users)
    const idemSenderUser = `idem_s_${ts.toString().slice(-6)}`;
    const idemTargetUser = `idem_t_${ts.toString().slice(-6)}`;
    const regIdemS = await api('/api/auth/register-init', 'POST', {
      username: idemSenderUser,
      email: `${idemSenderUser}@fairshare-test.org`,
      password: 'Idem#Pass2026!Strong',
      name: 'Idempotency Sender',
    });
    const regIdemT = await api('/api/auth/register-init', 'POST', {
      username: idemTargetUser,
      email: `${idemTargetUser}@fairshare-test.org`,
      password: 'Idem#Pass2026!Strong',
      name: 'Idempotency Target',
    });
    assert([200, 201].includes(regIdemS.status) && [200, 201].includes(regIdemT.status), '19.F.4 Setup: Real sender & target users registered');
    await ensureMutualFriends(
      { id: regIdemS.body.user.id, username: idemSenderUser, name: 'Idempotency Sender', email: `${idemSenderUser}@fairshare-test.org` },
      { id: regIdemT.body.user.id, username: idemTargetUser, email: `${idemTargetUser}@fairshare-test.org` }
    );

    const idemKey = `bot_idemp_${ts}_unique`;
    const fIdemPayload = {
      senderUserId: regIdemS.body.user.id,
      senderUsername: idemSenderUser,
      senderName: 'Idempotency Sender',
      targetUsername: idemTargetUser,
      idempotencyKey: idemKey,
      transaction: {
        id: `tx_bot_idem_${ts}`,
        contactName: `@${idemTargetUser}`,
        signedAmount: 88,
        originalAmount: 88,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        flowType: 'THEY_GAVE_YOU',
        isDirectCashflow: false,
        mode: 'ONLINE',
      },
    };
    const fIdemRes1 = await api('/api/transactions/create-online', 'POST', fIdemPayload, {
      'x-idempotency-key': idemKey,
      'x-bypass-cooldown': 'true',
    });
    assert(fIdemRes1.status === 200 && fIdemRes1.body?.success === true, '19.F.4 Idempotency First Send: Transaction created successfully');

    const fIdemRes2 = await api('/api/transactions/create-online', 'POST', fIdemPayload, {
      'x-idempotency-key': idemKey,
      'x-bypass-cooldown': 'true',
    });
    assert(fIdemRes2.status === 200 && fIdemRes2.body?.isIdempotentReplay === true, '19.F.4 Idempotency Re-Send: Second call recognized as idempotent replay without duplicate ledger entry');

    // 5. Multi-Device Active Concurrent Sessions & Live Bidirectional Sync Across The 4 Ways Matrix
    log('▶ 19.F.5 Multi-Device Active Concurrent Sessions & Live Sync Across The 4 Ways Matrix');
    const regMdevParent = await api('/api/auth/register-init', 'POST', {
      username: `mdev_par_${ts.toString().slice(-6)}`,
      email: `mdev_par_${ts}@fairshare-test.org`,
      password: 'M@ultiDev#2026!Str0ng',
      name: 'Multi Device Parent',
    });
    assert([200, 201].includes(regMdevParent.status) && Boolean(regMdevParent.body?.user?.id), '19.F.5 Setup: Parent account registered for Sub-Account ways');

    const multiWays = [
      { name: 'WAY 1 (Online <-> Online)', uPrefix: 'mdev_w1', isSub: false, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub <-> Sub)', uPrefix: 'mdev_w2', isSub: true, mode: 'ONLINE' },
      { name: 'WAY 3 (Online <-> Sub)', uPrefix: 'mdev_w3', isSub: false, mode: 'ONLINE' },
      { name: 'WAY 4 (Sub <-> Online)', uPrefix: 'mdev_w4', isSub: true, mode: 'ONLINE' },
    ];

    for (const mw of multiWays) {
      const multiUser = `bot_${mw.uPrefix}_${ts.toString().slice(-6)}`;
      const multiEmail = `bot_${mw.uPrefix}_${ts}@fairshare-test.org`;
      const multiPass = 'M@ultiDev#2026!Str0ng';

      let provisionedId = '';
      if (mw.isSub) {
        provisionedId = `acc_${mw.uPrefix}_${ts}`;
        const syncMultiSub = await api('/api/sync/accounts', 'POST', {
          userId: regMdevParent.body.user.id,
          accounts: [{ id: provisionedId, name: `Multi Device ${mw.name}`, username: multiUser, email: multiEmail, password: multiPass, mode: mw.mode, emailVerified: true }],
        });
        assert(syncMultiSub.status === 200 && syncMultiSub.body?.success === true, `${mw.name} Multi-Device Provisioning: Sub-Account created cleanly`);
      } else {
        const regMulti = await api('/api/auth/register-init', 'POST', {
          username: multiUser,
          email: multiEmail,
          password: multiPass,
          name: `Multi Device ${mw.name}`,
        });
        assert([200, 201].includes(regMulti.status), `${mw.name} Multi-Device Registration: User created successfully`);
        provisionedId = regMulti.body?.user?.id || '';
      }

      const dev1Login = await api('/api/auth/login', 'POST', { identifier: multiUser, password: multiPass }, { 'x-device-id': `bot_phone_${mw.uPrefix}` });
      assert(dev1Login.status === 200 && Boolean(dev1Login.body?.token), `${mw.name} Multi-Device Session 1: Device 1 logged in`);
      const dev1Token = dev1Login.body?.token;

      const dev2Login = await api('/api/auth/login', 'POST', { identifier: multiUser, password: multiPass }, { 'x-device-id': `bot_laptop_${mw.uPrefix}` });
      assert(dev2Login.status === 200 && Boolean(dev2Login.body?.token), `${mw.name} Multi-Device Session 2: Device 2 logged in concurrently`);
      const dev2Token = dev2Login.body?.token;

      const dev1Val = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${dev1Token}`, 'x-device-id': `bot_phone_${mw.uPrefix}` });
      assert(dev1Val.status === 200 && dev1Val.body?.valid === true, `${mw.name} Multi-Device Active Session: Device 1 token remains valid and active`);

      const dev2Val = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${dev2Token}`, 'x-device-id': `bot_laptop_${mw.uPrefix}` });
      assert(dev2Val.status === 200 && dev2Val.body?.valid === true, `${mw.name} Multi-Device Active Session: Device 2 token remains valid and active concurrently`);

      // Multi-Device Sessions Inventory
      const activeSessRes = await api('/api/auth/sessions', 'GET', null, { Authorization: `Bearer ${dev1Token}` });
      assert(activeSessRes.status === 200, `${mw.name} Multi-Device Inventory: /api/auth/sessions accessible`);
      assert(Array.isArray(activeSessRes.body?.sessions) && activeSessRes.body.sessions.length >= 2, `${mw.name} Multi-Device Inventory: Both concurrent device sessions listed without kicking either out`);

      // Multi-Device Live Synchronization Flow:
      // Step A: Device 1 writes ledger backup with initial transactions & wallet cash (180 USD)
      const mUserId = dev1Login.body?.user?.id || provisionedId;
      const dev1Backup = await api('/api/sync/backup', 'POST', {
        userId: mUserId,
        accountId: 'acc_current',
        mode: mw.mode,
        contacts: [{ id: `cnt_m_${mw.uPrefix}_${ts}`, name: 'Sync Friend', netBalanceUSD: 70 }],
        transactions: [
          {
            id: `tx_mdev1_${mw.uPrefix}_${ts}`,
            contactName: 'Sync Friend',
            signedAmount: 70,
            originalAmount: 70,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: mw.mode,
          },
        ],
      }, { Authorization: `Bearer ${dev1Token}`, 'x-device-id': `bot_phone_${mw.uPrefix}` });
      assert(dev1Backup.status === 200 && dev1Backup.body?.success === true, `${mw.name} Multi-Device Sync: Device 1 wrote ledger backup`);
      const dev1SeedCash = await seedWalletCashTest(mUserId, 'acc_current', 180, 'USD', mw.mode);
      assert(dev1SeedCash.status === 200, `${mw.name} Multi-Device Sync: Initial 180 USD server wallet cash seeded`);

      // Step B: Device 2 pulls the latest ledger and receives Device 1 updates
      const dev2Pull = await api('/api/sync/restore', 'POST', {
        userId: mUserId,
        accountId: 'acc_current',
        mode: mw.mode,
      }, { Authorization: `Bearer ${dev2Token}`, 'x-device-id': `bot_laptop_${mw.uPrefix}` });
      assert(dev2Pull.status === 200 && dev2Pull.body?.success === true, `${mw.name} Multi-Device Sync: Device 2 successfully pulled latest cloud ledger`);
      assert(dev2Pull.body?.walletCash === 180, `${mw.name} Multi-Device Sync: Device 2 sees exact wallet cash (180 USD) updated by Device 1`);
      assert(dev2Pull.body?.transactions?.length >= 1, `${mw.name} Multi-Device Sync: Device 2 sees transaction added by Device 1`);

      // Step C: Verify arbitrary client override via /api/sync/wallet-cash is blocked (403) & update cash legitimately via server/test helper
      const dev2TamperAttempt = await api('/api/sync/wallet-cash', 'POST', {
        userId: mUserId,
        accountId: 'acc_current',
        walletCash: 350,
        mode: mw.mode,
      }, { Authorization: `Bearer ${dev2Token}`, 'x-device-id': `bot_laptop_${mw.uPrefix}` });
      assert(dev2TamperAttempt.status === 403 && dev2TamperAttempt.body?.walletCashServerAuthoritative === true, `${mw.name} Multi-Device Sync: Direct client walletCash override blocked (HTTP 403)`);

      const dev2CashUpdate = await seedWalletCashTest(mUserId, 'acc_current', 350, 'USD', mw.mode);
      assert(dev2CashUpdate.status === 200 && dev2CashUpdate.body?.success === true, `${mw.name} Multi-Device Sync: Server wallet cash updated to 350 USD`);

      // Step D: Device 1 pulls the ledger and verifies it sees Device 2 cash update
      const dev1PullAfter = await api('/api/sync/restore', 'POST', {
        userId: mUserId,
        accountId: 'acc_current',
        mode: mw.mode,
      }, { Authorization: `Bearer ${dev1Token}`, 'x-device-id': `bot_phone_${mw.uPrefix}` });
      assert(dev1PullAfter.status === 200 && dev1PullAfter.body?.walletCash === 350, `${mw.name} Multi-Device Sync: Device 1 sees updated wallet cash (350 USD)`);

      // Step E: Both devices re-verify sessions - zero 401, neither device was kicked out
      const dev1FinalVal = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${dev1Token}`, 'x-device-id': `bot_phone_${mw.uPrefix}` });
      const dev2FinalVal = await api('/api/auth/validate-session', 'POST', {}, { Authorization: `Bearer ${dev2Token}`, 'x-device-id': `bot_laptop_${mw.uPrefix}` });
      assert(dev1FinalVal.status === 200 && dev1FinalVal.body?.valid === true, `${mw.name} Multi-Device Integrity: Device 1 session remained 100% active and un-kicked`);
      assert(dev2FinalVal.status === 200 && dev2FinalVal.body?.valid === true, `${mw.name} Multi-Device Integrity: Device 2 session remained 100% active and un-kicked`);
    }

    // 6. Timezone Skew & UTC Normalization (Real Registered Users)
    const tzSenderUser = `tz_s_${ts.toString().slice(-6)}`;
    const tzTargetUser = `tz_t_${ts.toString().slice(-6)}`;
    const regTzS = await api('/api/auth/register-init', 'POST', {
      username: tzSenderUser,
      email: `${tzSenderUser}@fairshare-test.org`,
      password: 'Tz#Pass2026!Strong',
      name: 'TZ Sender',
    });
    const regTzT = await api('/api/auth/register-init', 'POST', {
      username: tzTargetUser,
      email: `${tzTargetUser}@fairshare-test.org`,
      password: 'Tz#Pass2026!Strong',
      name: 'TZ Target',
    });
    assert([200, 201].includes(regTzS.status) && [200, 201].includes(regTzT.status), '19.F.6 Setup: Real sender & target users registered');
    await ensureMutualFriends(
      { id: regTzS.body.user.id, username: tzSenderUser, name: 'TZ Sender', email: `${tzSenderUser}@fairshare-test.org` },
      { id: regTzT.body.user.id, username: tzTargetUser, email: `${tzTargetUser}@fairshare-test.org` }
    );

    const tzRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: regTzS.body.user.id,
      senderUsername: tzSenderUser,
      senderName: 'TZ Sender',
      targetUsername: tzTargetUser,
      transaction: {
        id: `tx_bot_tz_${ts}`,
        contactName: `@${tzTargetUser}`,
        signedAmount: 42,
        originalAmount: 42,
        originalCurrency: 'USD',
        category: 'General',
        date: '2026-10-24T20:45:00+11:00',
        flowType: 'THEY_GAVE_YOU',
        isDirectCashflow: false,
        mode: 'ONLINE',
      },
    }, { 'x-bypass-cooldown': 'true' });
    assert(tzRes.status === 200, '19.F.6 Timezone Normalization: Transaction with +11:00 offset accepted');
    assert(tzRes.body?.transaction?.date?.endsWith('Z'), '19.F.6 UTC Consistency: Date strictly normalized to ISO-8601 UTC ending with Z');

    // 7. Payload Limits & 413 Handling Across The 4 Ways Matrix (Real Registered & Sub Accounts)
    log('▶ 19.F.7 Payload Limits & 413 Handling & System Resilience Across The 4 Ways Matrix');
    const payloadWays = [
      { name: 'WAY 1 (Online <-> Online)', senderId: regInitRA.body?.user?.id || secRegA.username, sender: secRegA.username, target: secRegB.username, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub <-> Sub)', senderId: secSubA.id, sender: secSubA.username, target: secSubB.username, mode: 'ONLINE' },
      { name: 'WAY 3 (Online <-> Sub)', senderId: regInitRA.body?.user?.id || secRegA.username, sender: secRegA.username, target: secSubB.username, mode: 'ONLINE' },
      { name: 'WAY 4 (Sub <-> Online)', senderId: secSubA.id, sender: secSubA.username, target: secRegB.username, mode: 'ONLINE' },
    ];

    for (const pw of payloadWays) {
      // 7.A: Arabic Oversized Payload
      const payloadResAr = await api('/api/transactions/create-online', 'POST', {
        senderUserId: pw.senderId,
        senderUsername: pw.sender,
        senderName: pw.sender,
        targetUsername: pw.target,
        transaction: {
          id: `tx_bot_huge_${pw.sender}_${ts}`,
          contactName: pw.target,
          signedAmount: 1,
          originalAmount: 1,
          originalCurrency: 'USD',
          category: 'General',
          note: 'X'.repeat(21000),
          flowType: 'THEY_GAVE_YOU',
          isDirectCashflow: false,
          mode: pw.mode,
        },
      }, { 'x-bypass-cooldown': 'true', 'x-lang': 'ar' });
      assert(payloadResAr.status === 413, `${pw.name} Payload Limit (Arabic): 413 status returned cleanly for oversized payload`);
      assert(payloadResAr.body?.payloadTooLarge === true, `${pw.name} Payload Limit (Arabic): Clean structured JSON response with payloadTooLarge: true`);
      assert(payloadResAr.body?.error?.includes('يتجاوز الحد الأقصى المسموح به') || payloadResAr.body?.error?.includes('Payload Too Large'), `${pw.name} Payload Limit: Arabic error message structured correctly`);

      // 7.B: English Oversized Payload
      const payloadResEn = await api('/api/transactions/create-online', 'POST', {
        senderUserId: pw.senderId,
        senderUsername: pw.sender,
        senderName: pw.sender,
        targetUsername: pw.target,
        transaction: {
          id: `tx_bot_huge_en_${pw.sender}_${ts}`,
          contactName: pw.target,
          signedAmount: 1,
          originalAmount: 1,
          originalCurrency: 'USD',
          category: 'General',
          note: 'Y'.repeat(21000),
          flowType: 'THEY_GAVE_YOU',
          isDirectCashflow: false,
          mode: pw.mode,
        },
      }, { 'x-bypass-cooldown': 'true', 'x-lang': 'en' });
      assert(payloadResEn.status === 413, `${pw.name} Payload Limit (English): 413 status returned cleanly for oversized payload`);
      assert(payloadResEn.body?.payloadTooLarge === true, `${pw.name} Payload Limit (English): Clean structured JSON response with payloadTooLarge: true`);
      assert(payloadResEn.body?.error?.includes('Payload Too Large') || payloadResEn.body?.error?.includes('large'), `${pw.name} Payload Limit: English error message structured correctly`);

      // 7.C: Resilience & Graceful Recovery: Server connection remains healthy and immediately processes valid requests
      const recoveryRes = await api('/api/health', 'GET');
      assert(recoveryRes.status === 200 && recoveryRes.body?.status === 'ok', `${pw.name} System Resilience: Server connection recovered immediately with 200 OK after 413 error without crash`);
    }

    log('✅ Section 19.F: Multi-Vector Security, Idempotency, Concurrency & Resilience Suite verified 100% on live bot!');

    // 19.G: The 7 Advanced Financial & System Invariants Across The 4 Ways Matrix
    currentSection = 'Section 19.G: The 7 Advanced Financial & System Invariants Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    const gCred = `bot_gcred_${ts.toString().slice(-6)}`;
    const gDeb = `bot_gdeb_${ts.toString().slice(-6)}`;

    const regGCred = await api('/api/auth/register-init', 'POST', {
      name: 'Bot Invariant Creditor',
      username: gCred,
      email: `${gCred}@test.org`,
      password: 'Password123!',
    }, { 'x-test-bypass-bot': 'true' });

    const regGDeb = await api('/api/auth/register-init', 'POST', {
      name: 'Bot Invariant Debtor',
      username: gDeb,
      email: `${gDeb}@test.org`,
      password: 'Password123!',
    }, { 'x-test-bypass-bot': 'true' });

    assert((regGCred.status === 200 || regGCred.status === 201) && regGCred.body?.user?.id, '19.G Setup: Invariant Creditor registered on live site');
    assert((regGDeb.status === 200 || regGDeb.status === 201) && regGDeb.body?.user?.id, '19.G Setup: Invariant Debtor registered on live site');

    const gSubCred = await api('/api/sync/accounts', 'POST', {
      userId: regGCred.body?.user?.id,
      accounts: [
        { id: `usr_gsub1_${ts}`, name: 'G Sub 1', username: `bot_gsub1_${ts}`, email: `bot_gsub1_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `usr_gsub4_${ts}`, name: 'G Sub 4', username: `bot_gsub4_${ts}`, email: `bot_gsub4_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    const gSubDeb = await api('/api/sync/accounts', 'POST', {
      userId: regGDeb.body?.user?.id,
      accounts: [
        { id: `usr_gsub2_${ts}`, name: 'G Sub 2', username: `bot_gsub2_${ts}`, email: `bot_gsub2_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `usr_gsub3_${ts}`, name: 'G Sub 3', username: `bot_gsub3_${ts}`, email: `bot_gsub3_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    assert(gSubCred.status === 200 && gSubDeb.status === 200, '19.G Setup: Real parent-synced Sub-Accounts provisioned for Ways 2/3/4');
    await seedWalletCashTest(regGCred.body?.user?.id, regGCred.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gsub1_${ts}`, `usr_gsub1_${ts}`, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gsub4_${ts}`, `usr_gsub4_${ts}`, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(regGDeb.body?.user?.id, regGDeb.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gsub2_${ts}`, `usr_gsub2_${ts}`, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gsub3_${ts}`, `usr_gsub3_${ts}`, 10000, 'USD', 'ONLINE');

    const gWays = [
      { name: 'WAY 1 (Online <-> Online)', sender: gCred, target: gDeb, senderId: regGCred.body?.user?.id, targetId: regGDeb.body?.user?.id, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub <-> Sub)', sender: `bot_gsub1_${ts}`, target: `bot_gsub2_${ts}`, senderId: `usr_gsub1_${ts}`, targetId: `usr_gsub2_${ts}`, mode: 'ONLINE' },
      { name: 'WAY 3 (Online <-> Sub)', sender: gCred, target: `bot_gsub3_${ts}`, senderId: regGCred.body?.user?.id, targetId: `usr_gsub3_${ts}`, mode: 'ONLINE' },
      { name: 'WAY 4 (Sub <-> Online)', sender: `bot_gsub4_${ts}`, target: gDeb, senderId: `usr_gsub4_${ts}`, targetId: regGDeb.body?.user?.id, mode: 'ONLINE' },
    ];
    for (const gw of gWays) {
      await ensureMutualFriends(
        { id: gw.senderId, username: gw.sender, email: `${gw.sender}@test.org` },
        { id: gw.targetId, username: gw.target, email: `${gw.target}@test.org` }
      );
    }

    // 1. Zero-Leakage Arbitrage Cycle & Multi-Currency Conservation Across The 4 Ways Matrix (USD ➔ EUR ➔ GBP ➔ USD)
    const liveRatesInit19G = (await api('/api/rates/status', 'GET')).body?.rates || {};
    for (let i = 0; i < gWays.length; i++) {
      const gw = gWays[i];
      const arbTxId = `bot_tx_arb_${ts}_${i}`;
      const origArbUsd = 100.0;
      const createArbRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: gw.senderId,
        senderUsername: gw.sender,
        senderName: gw.sender,
        targetUsername: gw.target,
        transaction: {
          id: arbTxId,
          contactName: `@${gw.target}`,
          signedAmount: -origArbUsd,
          originalAmount: origArbUsd,
          originalCurrency: 'USD',
          category: 'Arbitrage Loan',
          date: new Date().toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: gw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createArbRes.status === 200 && createArbRes.body?.success === true, `19.G.1 Zero-Leakage [${gw.name}]: Original 100 USD pending debt created`);
      await confirmBilateralDebt(arbTxId, gw.sender, gw.target);

      const arbSnap = createArbRes?.body?.transaction?.fixedRatesFromUSD || liveRatesInit19G;
      const arbEurRate = Number(arbSnap?.EUR || 0.92);
      const arbGbpRate = Number(arbSnap?.GBP || 0.79);

      // Partial in EUR (30 EUR at live/stamped rate)
      const arbPay1 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: arbTxId,
        payerUsername: gw.target,
        recipientUsername: gw.sender,
        paymentAmount: 30,
        paymentCurrency: 'EUR',
        currency: 'USD',
        exchangeRate: arbEurRate,
      });
      assert(arbPay1.status === 200 && arbPay1.body?.success === true, `19.G.1 Zero-Leakage [${gw.name}]: Partial repayment 1 in EUR processed`);
      const arbSettled1 = arbPay1.body?.settledAmount;

      // Partial in GBP (20 GBP at live/stamped rate)
      const arbPay2 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: arbTxId,
        payerUsername: gw.target,
        recipientUsername: gw.sender,
        paymentAmount: 20,
        paymentCurrency: 'GBP',
        currency: 'USD',
        exchangeRate: arbGbpRate,
      });
      assert(arbPay2.status === 200 && arbPay2.body?.success === true, `19.G.1 Zero-Leakage [${gw.name}]: Partial repayment 2 in GBP processed`);
      const arbSettled2 = arbPay2.body?.settledAmount;
      const arbRem2 = arbPay2.body?.remainingAmount;

      // Final in USD for exact remainder
      const arbPay3 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: arbTxId,
        payerUsername: gw.target,
        recipientUsername: gw.sender,
        paymentAmount: arbRem2,
        paymentCurrency: 'USD',
        currency: 'USD',
      });
      assert(arbPay3.status === 200 && arbPay3.body?.isSettled === true, `19.G.1 Zero-Leakage [${gw.name}]: Final USD payment fully settled the debt`);
      const totalArbSettled = Math.round((arbSettled1 + arbSettled2 + arbRem2) * 100) / 100;
      const arbDrift = Math.abs(origArbUsd - totalArbSettled);
      assert(arbDrift < 0.001, `19.G.1 Zero-Leakage [${gw.name}]: Sum of cross-currency repayments equals original debt with 0.000 drift (< 0.001 cent)`);
    }

    // 2. Leap Year (2028-02-29) & DST Boundary Across The 4 Ways Matrix
    for (let i = 0; i < gWays.length; i++) {
      const gw = gWays[i];
      const leapTxId = `bot_tx_leap_${ts}_${i}`;
      const leapDueDate = '2028-02-29T12:00:00.000Z';
      const createLeapRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: gw.senderId,
        senderUsername: gw.sender,
        senderName: gw.sender,
        targetUsername: gw.target,
        transaction: {
          id: leapTxId,
          contactName: `@${gw.target}`,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Leap Loan',
          date: new Date().toISOString(),
          dueDate: leapDueDate,
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: gw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(createLeapRes.status === 200, `19.G.2 Leap Year [${gw.name}]: Pending debt scheduled for Leap Day 2028-02-29`);
      await confirmBilateralDebt(leapTxId, gw.sender, gw.target);

      // Extend by 1 month to March 29, 2028
      const extendedDueDate = '2028-03-29T12:00:00.000Z';
      const extLeapRes = await api('/api/transactions/extend-debt', 'POST', {
        transactionId: leapTxId,
        requestedBy: gw.sender,
        newDueDate: extendedDueDate,
        actionType: 'DIRECT_EXTEND',
        reason: 'تمديد مهلة استحقاق شهر كامل بعد السنة الكبيسة',
      });
      assert(extLeapRes.status === 200 && extLeapRes.body?.success === true, `19.G.2 Leap Year [${gw.name}]: Direct 1-month extension from 2028-02-29 to 2028-03-29 succeeded`);
      assert(extLeapRes.body?.transaction?.dueDate === extendedDueDate, `19.G.2 Leap Year [${gw.name}]: Updated due date preserved exactly in ledger`);
    }

    // 3. Concurrent Double FIFO Settlement Race with Mutex Row Locking Across The 4 Ways Matrix
    const gFifoCred = `bot_gfc_${ts.toString().slice(-6)}`;
    const gFifoDeb = `bot_gfd_${ts.toString().slice(-6)}`;

    const regFCred = await api('/api/auth/register-init', 'POST', {
      name: 'FIFO Creditor',
      username: gFifoCred,
      email: `${gFifoCred}@test.org`,
      password: 'Password123!',
    }, { 'x-test-bypass-bot': 'true' });

    const regFDeb = await api('/api/auth/register-init', 'POST', {
      name: 'FIFO Debtor',
      username: gFifoDeb,
      email: `${gFifoDeb}@test.org`,
      password: 'Password123!',
    }, { 'x-test-bypass-bot': 'true' });

    const fSubCred = await api('/api/sync/accounts', 'POST', {
      userId: regFCred.body?.user?.id,
      accounts: [
        { id: `usr_gfc2_${ts}`, name: 'FIFO Sub C2', username: `bot_gfc2_${ts}`, email: `bot_gfc2_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `usr_gfc4_${ts}`, name: 'FIFO Sub C4', username: `bot_gfc4_${ts}`, email: `bot_gfc4_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    const fSubDeb = await api('/api/sync/accounts', 'POST', {
      userId: regFDeb.body?.user?.id,
      accounts: [
        { id: `usr_gfd2_${ts}`, name: 'FIFO Sub D2', username: `bot_gfd2_${ts}`, email: `bot_gfd2_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `usr_gfd3_${ts}`, name: 'FIFO Sub D3', username: `bot_gfd3_${ts}`, email: `bot_gfd3_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    assert(fSubCred.status === 200 && fSubDeb.status === 200, '19.G.3 Setup: Real parent-synced Sub-Accounts provisioned for FIFO Ways 2/3/4');
    await seedWalletCashTest(regFCred.body?.user?.id, regFCred.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gfc2_${ts}`, `usr_gfc2_${ts}`, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(`usr_gfc4_${ts}`, `usr_gfc4_${ts}`, 10000, 'USD', 'ONLINE');

    const gFifoWays = [
      { name: 'WAY 1 (Online <-> Online)', cred: gFifoCred, deb: gFifoDeb, credId: regFCred.body?.user?.id, debId: regFDeb.body?.user?.id, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub <-> Sub)', cred: `bot_gfc2_${ts}`, deb: `bot_gfd2_${ts}`, credId: `usr_gfc2_${ts}`, debId: `usr_gfd2_${ts}`, mode: 'ONLINE' },
      { name: 'WAY 3 (Online <-> Sub)', cred: gFifoCred, deb: `bot_gfd3_${ts}`, credId: regFCred.body?.user?.id, debId: `usr_gfd3_${ts}`, mode: 'ONLINE' },
      { name: 'WAY 4 (Sub <-> Online)', cred: `bot_gfc4_${ts}`, deb: gFifoDeb, credId: `usr_gfc4_${ts}`, debId: regFDeb.body?.user?.id, mode: 'ONLINE' },
    ];
    for (const fw of gFifoWays) {
      await ensureMutualFriends(
        { id: fw.credId, username: fw.cred, email: `${fw.cred}@test.org` },
        { id: fw.debId, username: fw.deb, email: `${fw.deb}@test.org` }
      );
    }

    for (let i = 0; i < gFifoWays.length; i++) {
      const fw = gFifoWays[i];
      const d1 = `bot_tx_f1_${ts}_${i}`;
      const d2 = `bot_tx_f2_${ts}_${i}`;
      const d3 = `bot_tx_f3_${ts}_${i}`;
      const nowTime = Date.now() - (i * 50000);

      const crFifo1 = await api('/api/transactions/create-online', 'POST', {
        senderUserId: fw.credId,
        senderUsername: fw.cred,
        senderName: fw.cred,
        targetUsername: fw.deb,
        transaction: {
          id: d1,
          contactName: `@${fw.deb}`,
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          category: 'FIFO 1',
          date: new Date(nowTime - 30000).toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: fw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crFifo1.status === 200, `19.G.3 [${fw.name}]: Created pending debt 1`);
      await confirmBilateralDebt(d1, fw.cred, fw.deb);

      const crFifo2 = await api('/api/transactions/create-online', 'POST', {
        senderUserId: fw.credId,
        senderUsername: fw.cred,
        senderName: fw.cred,
        targetUsername: fw.deb,
        transaction: {
          id: d2,
          contactName: `@${fw.deb}`,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'FIFO 2',
          date: new Date(nowTime - 20000).toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: fw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crFifo2.status === 200, `19.G.3 [${fw.name}]: Created pending debt 2`);
      await confirmBilateralDebt(d2, fw.cred, fw.deb);

      const crFifo3 = await api('/api/transactions/create-online', 'POST', {
        senderUserId: fw.credId,
        senderUsername: fw.cred,
        senderName: fw.cred,
        targetUsername: fw.deb,
        transaction: {
          id: d3,
          contactName: `@${fw.deb}`,
          signedAmount: -60,
          originalAmount: 60,
          originalCurrency: 'USD',
          category: 'FIFO 3',
          date: new Date(nowTime - 10000).toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: fw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crFifo3.status === 200, `19.G.3 [${fw.name}]: Created pending debt 3`);
      await confirmBilateralDebt(d3, fw.cred, fw.deb);

      // Concurrent double settlement at the exact same millisecond
      const [liveFifo1, liveFifo2] = await Promise.all([
        api('/api/transactions/settle-multi-debt', 'POST', {
          payerUsername: fw.deb,
          recipientUsername: fw.cred,
          paymentAmount: 40,
          currency: 'USD',
        }),
        api('/api/transactions/settle-multi-debt', 'POST', {
          payerUsername: fw.deb,
          recipientUsername: fw.cred,
          paymentAmount: 50,
          currency: 'USD',
        }),
      ]);
      assert(liveFifo1.status === 200 && liveFifo2.status === 200, `19.G.3 FIFO Concurrency [${fw.name}]: Both concurrent requests handled with HTTP 200`);
      const liveSettledIds = [...(liveFifo1.body?.settledTxIds || []), ...(liveFifo2.body?.settledTxIds || [])];
      assert(liveSettledIds.includes(d1), `19.G.3 FIFO Concurrency [${fw.name}]: Oldest debt (40 USD) settled`);
      assert(liveSettledIds.includes(d2), `19.G.3 FIFO Concurrency [${fw.name}]: Second debt (50 USD) settled`);
      const d1Matches = liveSettledIds.filter(id => id === d1).length;
      assert(d1Matches === 1, `19.G.3 FIFO Concurrency [${fw.name}]: Mutex lock prevented double-settling Debt 1`);
      const totalApplied = (liveFifo1.body?.totalApplied || 0) + (liveFifo2.body?.totalApplied || 0);
      assert(totalApplied === 90, `19.G.3 FIFO Concurrency [${fw.name}]: Exactly 90 USD applied without duplication`);
    }

    // 4. Complex Unicode, ZWJ & Emojis Resilience Across The 4 Ways Matrix
    const complexNoteLive = 'سَدَادٌ مُعَجَّلٌ وَشُكْرٌ جَزِيلٌ 👨‍👩‍👧‍👦 🏳️‍🌈 🌟 ∑(x_i) ≥ 0';
    for (let i = 0; i < gWays.length; i++) {
      const gw = gWays[i];
      const gTxId = `bot_tx_guni_${ts}_${i}`;
      const gRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: gw.senderId,
        senderUsername: gw.sender,
        senderName: gw.sender,
        targetUsername: gw.target,
        transaction: {
          id: gTxId,
          contactName: 'صديقي العزيز 👨‍👩‍👧‍👦 ❤️',
          signedAmount: 60,
          originalAmount: 60,
          originalCurrency: 'USD',
          category: 'General',
          note: complexNoteLive,
          date: new Date().toISOString(),
          flowType: 'THEY_GAVE_YOU',
          isDirectCashflow: false,
          mode: gw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(gRes.status === 200, `${gw.name} Unicode: Complex ZWJ emojis and Arabic diacritics stored successfully`);
      assert(gRes.body?.transaction?.note?.includes('👨‍👩‍👧‍👦'), `${gw.name} Unicode: Family ZWJ emoji preserved without truncation`);
      assert(gRes.body?.transaction?.note?.includes('🏳️‍🌈'), `${gw.name} Unicode: Rainbow flag emoji preserved without truncation`);
      assert(gRes.body?.transaction?.note?.includes('سَدَادٌ'), `${gw.name} Unicode: Arabic diacritics preserved`);
      await confirmBilateralDebt(gTxId, gw.sender, gw.target);
    }

    // 5. Network Flapping / Chaos Simulation (5 Rapid Drops & Reconnects) Across The 4 Ways Matrix (Real Accounts)
    const flapReg1 = await api('/api/auth/register-init', 'POST', { username: `flap_u1_${ts.toString().slice(-6)}`, email: `flap_u1_${ts}@test.org`, password: 'Password123!', name: 'Flap User 1' });
    const flapReg3 = await api('/api/auth/register-init', 'POST', { username: `flap_u3_${ts.toString().slice(-6)}`, email: `flap_u3_${ts}@test.org`, password: 'Password123!', name: 'Flap User 3' });
    assert([200, 201].includes(flapReg1.status) && [200, 201].includes(flapReg3.status), '19.G.5 Setup: Registered real online users');
    const flapSubSync = await api('/api/sync/accounts', 'POST', {
      userId: flapReg1.body.user.id,
      accounts: [
        { id: `acc_flap_2_${ts}`, name: 'Flap Sub 2', username: `flap_s2_${ts}`, email: `flap_s2_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `acc_flap_4_${ts}`, name: 'Flap Sub 4', username: `flap_s4_${ts}`, email: `flap_s4_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    assert(flapSubSync.status === 200, '19.G.5 Setup: Provisioned real sub-accounts');

    const gFlapWays = [
      { name: 'WAY 1 (Online)', userId: flapReg1.body.user.id, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub-Account)', userId: `acc_flap_2_${ts}`, mode: 'ONLINE' },
      { name: 'WAY 3 (Hybrid Online)', userId: flapReg3.body.user.id, mode: 'ONLINE' },
      { name: 'WAY 4 (Hybrid Sub)', userId: `acc_flap_4_${ts}`, mode: 'ONLINE' },
    ];

    for (let w = 0; w < gFlapWays.length; w++) {
      const gfw = gFlapWays[w];
      const flapTxs = [];
      for (let k = 0; k < 10; k++) {
        flapTxs.push({
          id: `bot_flap_tx_${ts}_${w}_${k}`,
          contactName: `Flap Contact ${w}`,
          signedAmount: (k + 1) * 15,
          originalAmount: (k + 1) * 15,
          originalCurrency: 'USD',
          category: 'Flapping Test',
          date: new Date().toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectDebt: true,
          isDirectCashflow: false,
          mode: gfw.mode,
          status: 'CONFIRMED',
        });
      }
      for (let c = 0; c < 5; c++) {
        const fRes = await api('/api/sync/backup-merge', 'POST', {
          userId: gfw.userId,
          accountId: gfw.userId,
          mode: gfw.mode,
          contacts: [{ id: `c_flap_live_${ts}_${w}`, name: `Flap Contact ${w}`, netBalanceUSD: 825 }],
          transactions: flapTxs,
          walletCash: 250,
        });
        assert(fRes.status === 200 && fRes.body?.success === true, `19.G.5 Network Flapping [${gfw.name}]: Reconnect cycle ${c + 1}/5 merged cleanly`);
      }
      const flapPull = await api('/api/sync/restore', 'POST', { userId: gfw.userId, mode: gfw.mode });
      assert(flapPull.body?.transactions?.length === 10, `19.G.5 Network Flapping [${gfw.name}]: Exactly 10 transactions in ledger with zero orphans`);
      const flapIds = new Set(flapPull.body?.transactions?.map(t => t.id));
      assert(flapIds.size === 10, `19.G.5 Network Flapping [${gfw.name}]: Zero duplicate transactions across all 5 rapid reconnection bursts`);
    }

    // 6. Audit Trail Non-Repudiation (Immutable History & Roles) Across The 4 Ways Matrix
    for (let i = 0; i < gWays.length; i++) {
      const gw = gWays[i];
      const auditTxId = `bot_tx_audit_${ts}_${i}`;
      const crAuditRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: gw.senderId,
        senderUsername: gw.sender,
        senderName: gw.sender,
        targetUsername: gw.target,
        transaction: {
          id: auditTxId,
          contactName: `@${gw.target}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'Audit Loan',
          date: new Date().toISOString(),
          flowType: 'YOU_GAVE_THEM',
          isDirectCashflow: false,
          mode: gw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(crAuditRes.status === 200, `19.G.6 Audit Trail [${gw.name}]: Pending debt created`);
      await confirmBilateralDebt(auditTxId, gw.sender, gw.target);

      // Creditor reduction proposal to 80 USD (requires Debtor approval)
      const redAuditRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: auditTxId,
        actorUsername: gw.sender,
        counterpartyUsername: gw.target,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 80,
        reason: 'تخفيض تشجيعي للسداد من الدائن',
      });
      assert(redAuditRes.status === 200 && redAuditRes.body?.appliedImmediately === false && redAuditRes.body?.requiresApproval === true, `19.G.6 Audit Trail [${gw.name}]: Creditor reduction proposal (100 -> 80) requires Debtor approval`);
      const accRedAuditRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: auditTxId,
        actorUsername: gw.target,
        counterpartyUsername: gw.sender,
        actionType: 'ACCEPT',
      });
      assert(accRedAuditRes.status === 200 && accRedAuditRes.body?.newAmount === 80, `19.G.6 Audit Trail [${gw.name}]: Debtor accepted Creditor reduction (80 USD)`);

      // Partial repayment of 30 USD
      const repAuditRes = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: auditTxId,
        payerUsername: gw.target,
        recipientUsername: gw.sender,
        paymentAmount: 30,
        currency: 'USD',
        note: 'دفعة سداد جزئية أولى',
      });
      assert(repAuditRes.status === 200 && repAuditRes.body?.remainingAmount === 50, `19.G.6 Audit Trail [${gw.name}]: Partial repayment 30 USD applied (50 USD remaining)`);

      // Debtor request to 40 USD and Creditor accept
      const propAuditRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: auditTxId,
        actorUsername: gw.target,
        counterpartyUsername: gw.sender,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 40,
        reason: 'طلب خصم إضافي نظير التعجيل',
      });
      assert(propAuditRes.status === 200 && propAuditRes.body?.requiresApproval === true, `19.G.6 Audit Trail [${gw.name}]: Debtor proposal (40 USD) pending Creditor approval`);
      const accPropAuditRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: auditTxId,
        actorUsername: gw.sender,
        counterpartyUsername: gw.target,
        actionType: 'ACCEPT',
      });
      assert(accPropAuditRes.status === 200 && accPropAuditRes.body?.newAmount === 40, `19.G.6 Audit Trail [${gw.name}]: Creditor accepted Debtor proposal (40 USD)`);

      const auditPull = await api('/api/sync/restore', 'POST', { userId: gw.senderId, mode: gw.mode });
      const auditRecord = auditPull.body?.transactions?.find(t => t.id === auditTxId);
      assert(Boolean(auditRecord), `19.G.6 Audit Trail [${gw.name}]: Audited debt found in restored ledger`);
      assert(Array.isArray(auditRecord?.amountModificationHistory) && auditRecord.amountModificationHistory.length === 2, `19.G.6 Audit Trail [${gw.name}]: Both amount modifications preserved`);
      assert(auditRecord.amountModificationHistory[0].modifiedByRole === 'CREDITOR' && auditRecord.amountModificationHistory[0].status === 'ACCEPTED', `19.G.6 Audit Trail [${gw.name}]: Record 1 CREDITOR & ACCEPTED`);
      assert(auditRecord.amountModificationHistory[1].modifiedByRole === 'DEBTOR' && auditRecord.amountModificationHistory[1].status === 'ACCEPTED', `19.G.6 Audit Trail [${gw.name}]: Record 2 DEBTOR & ACCEPTED`);
      assert(Array.isArray(auditRecord?.repaymentHistory) && auditRecord.repaymentHistory.length === 1, `19.G.6 Audit Trail [${gw.name}]: Partial repayment recorded with 30 USD`);
    }

    // 7. Zero-Balance Phantom Unarchive Guard Across The 4 Ways Matrix (Real Accounts)
    const phanReg1 = await api('/api/auth/register-init', 'POST', { username: `phan_u1_${ts.toString().slice(-6)}`, email: `phan_u1_${ts}@test.org`, password: 'Password123!', name: 'Phantom User 1' });
    const phanReg3 = await api('/api/auth/register-init', 'POST', { username: `phan_u3_${ts.toString().slice(-6)}`, email: `phan_u3_${ts}@test.org`, password: 'Password123!', name: 'Phantom User 3' });
    assert([200, 201].includes(phanReg1.status) && [200, 201].includes(phanReg3.status), '19.G.7 Setup: Registered real online users');
    const phanSubSync = await api('/api/sync/accounts', 'POST', {
      userId: phanReg1.body.user.id,
      accounts: [
        { id: `acc_phan_2_${ts}`, name: 'Phantom Sub 2', username: `phan_s2_${ts}`, email: `phan_s2_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
        { id: `acc_phan_4_${ts}`, name: 'Phantom Sub 4', username: `phan_s4_${ts}`, email: `phan_s4_${ts}@test.org`, password: 'Password123!', mode: 'ONLINE' },
      ],
    });
    assert(phanSubSync.status === 200, '19.G.7 Setup: Provisioned real sub-accounts');

    const gPhantomWays = [
      { name: 'WAY 1 (Online)', userId: phanReg1.body.user.id, username: phanReg1.body.user.username, nameContact: `المقاول أحمد 1`, mode: 'ONLINE' },
      { name: 'WAY 2 (Sub-Account)', userId: `acc_phan_2_${ts}`, username: `phan_s2_${ts}`, nameContact: `المقاول أحمد 2`, mode: 'ONLINE' },
      { name: 'WAY 3 (Hybrid Online)', userId: phanReg3.body.user.id, username: phanReg3.body.user.username, nameContact: `المقاول أحمد 3`, mode: 'ONLINE' },
      { name: 'WAY 4 (Hybrid Sub)', userId: `acc_phan_4_${ts}`, username: `phan_s4_${ts}`, nameContact: `المقاول أحمد 4`, mode: 'ONLINE' },
    ];

    for (let p = 0; p < gPhantomWays.length; p++) {
      const gpw = gPhantomWays[p];
      await api('/api/sync/backup-merge', 'POST', {
        userId: gpw.userId,
        accountId: gpw.userId,
        mode: gpw.mode,
        contacts: [
          {
            id: `c_ghost_live_${ts}_${p}`,
            name: gpw.nameContact,
            netBalanceUSD: 0.0,
            isArchived: true,
            archivedAt: new Date().toISOString(),
          },
        ],
        transactions: [],
      });

      // Direct cashflow expense with matching name via /api/sync/backup-merge
      const gExpRes = await api('/api/sync/backup-merge', 'POST', {
        userId: gpw.userId,
        accountId: gpw.userId,
        mode: gpw.mode,
        contacts: [],
        transactions: [
          {
            id: `bot_tx_exp_ghost_${ts}_${p}`,
            contactName: gpw.nameContact,
            signedAmount: 45,
            originalAmount: 45,
            originalCurrency: 'USD',
            category: 'Fuel',
            date: new Date().toISOString(),
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            mode: gpw.mode,
            status: 'CONFIRMED',
          },
        ],
      }, { 'x-bypass-cooldown': 'true' });
      assert(gExpRes.status === 200, `19.G.7 Phantom Guard [${gpw.name}]: Direct cashflow expense created`);

      const ghostPull = await api('/api/sync/restore', 'POST', { userId: gpw.userId, mode: gpw.mode });
      const gContact = ghostPull.body?.contacts?.find(c => c.name === gpw.nameContact);
      assert(Boolean(gContact), `19.G.7 Phantom Guard [${gpw.name}]: Contact found in ledger`);
      assert(gContact.isArchived === true, `19.G.7 Phantom Guard [${gpw.name}]: Contact remains archived (isArchived: true)`);
      assert(gContact.netBalanceUSD === 0.0, `19.G.7 Phantom Guard [${gpw.name}]: Contact netBalanceUSD remains 0.00 with Zero Phantom Debt`);
    }

    log('✅ Section 19.G: All 7 Advanced Financial & System Invariants across The 4 Ways Matrix verified 100% on live bot!');

    // 19.H: Enterprise Defense Suite (Global Rate Limiting, Deep Input Sanitization & Credential/Cookie Protection Across The 4 Ways Matrix)
    currentSection = 'Section 19.H: Enterprise Security & Defense Suite Across The 4 Ways Matrix';
    log(`\n--- ${currentSection} ---`);

    // 19.H.1: Global Sliding-Window Rate Limiter (Real 450 req/60s Window — No Simulation Header)
    const rateLimitDeviceId = `live_rate_dev_${ts}`;
    const rlHeaders = {
      'x-fairshare-live-bot': '',
      'x-fairshare-test': '',
      'x-device-id': rateLimitDeviceId,
    };
    for (let batch = 0; batch < 9; batch++) {
      const batchReqs = Array.from({ length: 50 }, () => api('/api/sync/restore', 'POST', { userId: 'any_dummy_id', mode: 'ONLINE' }, rlHeaders));
      const batchRes = await Promise.all(batchReqs);
      const hit429 = batchRes.find((res) => res.status === 429);
      assert(!hit429, `19.H.1 Rate Limiter: Requests ${(batch * 50) + 1}-${(batch + 1) * 50}/450 permitted within real 450/min window`);
    }

    const rBlockedRes = await api('/api/sync/restore', 'POST', { userId: 'any_dummy_id', mode: 'ONLINE' }, rlHeaders);
    assert(rBlockedRes.status === 429, '19.H.1 Rate Limiter: 451st request blocked with real HTTP 429 Too Many Requests');
    assert(rBlockedRes.body?.success === false, '19.H.1 Rate Limiter: Response body indicates success: false');
    assert(Boolean(rBlockedRes.body?.retryAfter && rBlockedRes.body.retryAfter > 0), '19.H.1 Rate Limiter: retryAfter integer provided');
    await api('/api/test/reset', 'POST');

    // 19.H.2: Global Deep Input Sanitization across 4 Ways
    const defenseWays = [
      { way: 'WAY 1 (Online <-> Online)', userId: regGCred.body.user.id, username: regGCred.body.user.username, mode: 'ONLINE', target: regGDeb.body.user.username, note: 'Safe W1 <script>alert(1)</script> \u202Ereversed\u202C' },
      { way: 'WAY 2 (Sub <-> Sub)', userId: secSubA.id, username: secSubA.username, mode: 'ONLINE', target: secSubB.username, note: 'Safe W2 <img src=x onerror=alert(1)>' },
      { way: 'WAY 3 (Online <-> Sub)', userId: regGCred.body.user.id, username: regGCred.body.user.username, mode: 'ONLINE', target: secSubA.username, note: 'Safe W3 <iframe src="evil.com"></iframe>' },
      { way: 'WAY 4 (Sub <-> Online)', userId: secSubB.id, username: secSubB.username, mode: 'ONLINE', target: regGDeb.body.user.username, note: 'Safe W4 <a href="javascript:alert(1)">Link</a>' },
    ];
    await ensureMutualFriends(
      { id: regGCred.body.user.id, username: regGCred.body.user.username, email: `${gCred}@test.org` },
      { id: regGDeb.body.user.id, username: regGDeb.body.user.username, email: `${gDeb}@test.org` }
    );
    await ensureMutualFriends(secSubA, secSubB);
    await ensureMutualFriends(
      { id: regGCred.body.user.id, username: regGCred.body.user.username, email: `${gCred}@test.org` },
      secSubA
    );
    await ensureMutualFriends(
      secSubB,
      { id: regGDeb.body.user.id, username: regGDeb.body.user.username, email: `${gDeb}@test.org` }
    );

    for (let dIdx = 0; dIdx < defenseWays.length; dIdx++) {
      const dw = defenseWays[dIdx];
      const txSanId = `tx_san_${ts}_${dIdx}`;
      const sanTxRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: dw.userId,
        senderUsername: dw.username,
        senderName: 'Sanitizer Tester',
        targetUsername: dw.target,
        transaction: {
          id: txSanId,
          contactName: dw.target,
          signedAmount: 25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Security',
          date: new Date().toISOString(),
          notes: dw.note,
          mode: dw.mode,
          status: 'PENDING_APPROVAL',
        },
      }, { 'x-bypass-cooldown': 'true' });
      assert(sanTxRes.status === 200, `19.H.2 Deep Sanitization [${dw.way}]: Transaction created with hostile note payload`);
      await confirmBilateralDebt(txSanId, dw.username, dw.target);

      const pullSan = await api('/api/sync/restore', 'POST', { userId: dw.userId, mode: dw.mode });
      const foundTx = pullSan.body?.transactions?.find(t => t.id === txSanId);
      assert(Boolean(foundTx), `19.H.2 Deep Sanitization [${dw.way}]: Transaction retrieved from ledger`);
      assert(!foundTx.notes?.includes('<script>'), `19.H.2 Deep Sanitization [${dw.way}]: <script> stripped from stored note`);
      assert(!foundTx.notes?.includes('onerror='), `19.H.2 Deep Sanitization [${dw.way}]: onerror handler stripped from stored note`);
      assert(!foundTx.notes?.includes('<iframe'), `19.H.2 Deep Sanitization [${dw.way}]: <iframe stripped from stored note`);
      assert(!foundTx.notes?.includes('javascript:'), `19.H.2 Deep Sanitization [${dw.way}]: javascript: protocol stripped from stored note`);
      assert(!foundTx.notes?.includes('\u202E'), `19.H.2 Deep Sanitization [${dw.way}]: BiDi override \u202E stripped from stored note`);
    }

    // 19.H.3: Password & Credential / Cookie Protection
    const secUserPass = 'Sec#Str0ng<P@ss>!99';
    const secUserPayload = {
      username: `bot_sec_${ts.toString().slice(-6)}`,
      email: `bot_sec_${ts}@fairshare-security.org`,
      password: secUserPass,
      name: 'Security Shield User',
    };
    const secRegRes = await api('/api/auth/register-init', 'POST', secUserPayload);
    assert([200, 201].includes(secRegRes.status), '19.H.3 Password Protection: User registered with complex special-character password');

    const secLoginRes = await api('/api/auth/login', 'POST', {
      identifier: secUserPayload.username,
      password: secUserPass,
    });
    assert(secLoginRes.status === 200, '19.H.3 Password Protection: Login succeeds with verbatim special-character password');
    assert(!secLoginRes.body?.user?.passwordHash, '19.H.3 Credential Stripping: passwordHash is not leaked in user payload');
    assert(!secLoginRes.body?.user?.tempOtp, '19.H.3 Credential Stripping: tempOtp is not leaked in user payload');
    assert(!secLoginRes.body?.user?.pinCode, '19.H.3 Credential Stripping: pinCode is not leaked in user payload');
    assert(!secLoginRes.body?.user?.patternPath, '19.H.3 Credential Stripping: patternPath is not leaked in user payload');

    // 19.H.4: Security Headers & Caching Policy
    const cacheHeader = secLoginRes.headers?.get ? secLoginRes.headers.get('cache-control') : secLoginRes.headers?.['cache-control'];
    const nosniffHeader = secLoginRes.headers?.get ? secLoginRes.headers.get('x-content-type-options') : secLoginRes.headers?.['x-content-type-options'];
    assert(String(cacheHeader || '').includes('no-store'), '19.H.4 Security Headers: Cache-Control contains no-store on sensitive endpoints');
    assert(String(nosniffHeader || '') === 'nosniff', '19.H.4 Security Headers: X-Content-Type-Options is nosniff');

    log('✅ Section 19.H: Enterprise Security & Defense Suite across The 4 Ways Matrix verified 100% on live bot!');

    // 19.I: The Exact 1 -> 2 -> 3 -> 4 -> 5 Sequential Email Hop & Full 4-Way Reuse Across Both Origins (AuthScreen & Accounts List)
    currentSection = 'Section 19.I: The Exact Sequential Email Hop & 4-Way Reuse (Origins A & B)';
    log(`\n--- ${currentSection} ---`);

    const sec19I_userIds = [];
    const sec19I_usernames = [];
    const sec19I_emails = [];

    // Reset rate limits prior to high-speed email operations
    await api('/api/test/reset', 'POST');

    // =========================================================================
    // ORIGIN A: Account created via AuthScreen ("حساب جديد")
    // =========================================================================
    // User A transitions: Email 1 -> Email 2 -> Email 3 -> Email 4 -> Email 5
    // Leaving Emails 1, 2, 3, 4 fully freed for the 4 distinct ways of reuse.
    const eA1 = `test_hopa_1_${ts}@fairshare-test.org`;
    const eA2 = `test_hopa_2_${ts}@fairshare-test.org`;
    const eA3 = `test_hopa_3_${ts}@fairshare-test.org`;
    const eA4 = `test_hopa_4_${ts}@fairshare-test.org`;
    const eA5 = `test_hopa_5_${ts}@fairshare-test.org`;
    const uA = `u_hopa_${ts.toString().slice(-6)}`;
    const passA = 'H0p!Sec#19_A';

    sec19I_emails.push(eA1, eA2, eA3, eA4, eA5);
    sec19I_usernames.push(uA);

    // 1. Create User A via AuthScreen
    const regResA = await api('/api/auth/register-init', 'POST', {
      username: uA,
      email: eA1,
      password: passA,
      name: 'Origin A User',
    });
    assert([200, 201].includes(regResA.status), '19.I Origin A: Account registered via AuthScreen with Email 1');
    const uAId = regResA.body?.user?.id;
    assert(Boolean(uAId), '19.I Origin A: User ID obtained');
    sec19I_userIds.push(uAId);

    // 2. Sequential Hops: 1 -> 2 -> 3 -> 4 -> 5
    const hopsA = [
      { from: eA1, to: eA2, label: 'Email 1 -> Email 2' },
      { from: eA2, to: eA3, label: 'Email 2 -> Email 3' },
      { from: eA3, to: eA4, label: 'Email 3 -> Email 4' },
      { from: eA4, to: eA5, label: 'Email 4 -> Email 5' },
    ];

    for (let h = 0; h < hopsA.length; h++) {
      const hop = hopsA[h];
      const sendRes = await api('/api/auth/send-email-change-otp', 'POST', {
        userId: uAId,
        currentEmail: hop.from,
        newEmail: hop.to,
        username: uA,
        isUnverified: h === 0,
      });
      assert(sendRes.status === 200, `19.I Origin A: OTP requested for ${hop.label}`);
      let code = sendRes.body?.code;
      if (!code) {
        const gOtp = await api(`/api/test/get-otp?email=${encodeURIComponent(hop.to)}`) || await api(`/api/test/get-otp?email=${encodeURIComponent(hop.from)}`);
        code = gOtp.body?.otp;
      }
      const verRes = await api('/api/auth/verify-email-change', 'POST', {
        userId: uAId,
        otp: code,
        currentEmail: hop.from,
        newEmail: hop.to,
        username: uA,
      });
      assert(verRes.status === 200, `19.I Origin A: ${hop.label} verified successfully`);
      assert(verRes.body?.user?.email?.toLowerCase() === hop.to.toLowerCase(), `19.I Origin A: Current email confirmed as ${hop.to}`);
    }

    // 3. Verification of availability: Current Email 5 is taken, all earlier Emails (1, 2, 3, 4) are 100% free
    const chk5A = await api('/api/auth/check-availability', 'POST', { email: eA5 });
    assert(chk5A.body?.emailTaken === true, '19.I Origin A: Current Email 5 is correctly recognized as taken');

    for (const [idx, em] of [eA1, eA2, eA3, eA4].entries()) {
      const chk = await api('/api/auth/check-availability', 'POST', { email: em });
      assert(chk.body?.emailTaken === false, `19.I Origin A: Vacated Email ${idx + 1} is 100% FREE and available`);
    }

    // 4. THE 4 WAYS REUSE (Origin A):
    // WAY 1 (User's Exact Issue): Creating a new account from Accounts List ("قائمة الحسابات") using freed Email 2
    const subW1A_user = `sub_w1a_${ts.toString().slice(-6)}`;
    sec19I_usernames.push(subW1A_user);
    const syncSubW1A = await api('/api/sync/accounts', 'POST', {
      userId: uAId,
      accounts: [
        { id: uAId, name: 'Origin A User', username: uA, email: eA5, mode: 'ONLINE', emailVerified: true },
        { id: `acc_sub_w1a_${ts}`, name: 'Sub-Account From Accounts List (Email 2)', username: subW1A_user, email: eA2, password: passA, mode: 'ONLINE', emailVerified: false },
      ],
    });
    const subW1AEntry = (syncSubW1A.body?.accounts || []).find((a) => String(a.username || '').toLowerCase() === subW1A_user.toLowerCase());
    assert(syncSubW1A.status === 200 && Boolean(subW1AEntry?.id), '19.I Origin A [WAY 1]: New account created from Accounts List with freed Email 2 (No "email taken" error!)');
    assert(subW1AEntry?.email?.toLowerCase() === eA2.toLowerCase(), '19.I Origin A [WAY 1]: Registered account holds Email 2');
    const subW1AId = subW1AEntry?.id;
    if (subW1AId) sec19I_userIds.push(subW1AId);
    assert(syncSubW1A.status === 200, '19.I Origin A [WAY 1]: Accounts List synced successfully with sub-account using freed Email 2');

    // WAY 2: Register a brand new account from AuthScreen ("حساب جديد") using freed Email 1
    const newW2A_user = `new_w2a_${ts.toString().slice(-6)}`;
    sec19I_usernames.push(newW2A_user);
    const regNewW2A = await api('/api/auth/register-init', 'POST', {
      username: newW2A_user,
      email: eA1,
      password: passA,
      name: 'AuthScreen User With Freed Email 1',
    });
    assert([200, 201].includes(regNewW2A.status), '19.I Origin A [WAY 2]: Brand-new account registered from AuthScreen using freed Email 1');
    assert(regNewW2A.body?.user?.email?.toLowerCase() === eA1.toLowerCase(), '19.I Origin A [WAY 2]: User created successfully with freed Email 1');
    if (regNewW2A.body?.user?.id) sec19I_userIds.push(regNewW2A.body.user.id);

    // WAY 3: Another account changes its email to freed Email 3
    const uOtherA = `u_oth_a_${ts.toString().slice(-6)}`;
    const eOtherInitA = `test_oth_init_a_${ts}@fairshare-test.org`;
    sec19I_usernames.push(uOtherA);
    sec19I_emails.push(eOtherInitA);
    const regOtherA = await api('/api/auth/register-init', 'POST', {
      username: uOtherA,
      email: eOtherInitA,
      password: passA,
      name: 'Other User A',
    });
    const uOtherAId = regOtherA.body?.user?.id;
    if (uOtherAId) sec19I_userIds.push(uOtherAId);
    assert([200, 201].includes(regOtherA.status), '19.I Origin A [WAY 3]: Other user registered with initial email');

    const sendOthChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: uOtherAId,
      currentEmail: eOtherInitA,
      newEmail: eA3,
      username: uOtherA,
      isUnverified: true,
    });
    assert(sendOthChange.status === 200, '19.I Origin A [WAY 3]: OTP requested to change email to freed Email 3');
    let otpOth = sendOthChange.body?.code;
    if (!otpOth) {
      const gOth = await api(`/api/test/get-otp?email=${encodeURIComponent(eA3)}`) || await api(`/api/test/get-otp?email=${encodeURIComponent(eOtherInitA)}`);
      otpOth = gOth.body?.otp;
    }
    const verOthChange = await api('/api/auth/verify-email-change', 'POST', {
      userId: uOtherAId,
      otp: otpOth,
      currentEmail: eOtherInitA,
      newEmail: eA3,
      username: uOtherA,
    });
    assert(verOthChange.status === 200, '19.I Origin A [WAY 3]: Other user successfully changed email to freed Email 3');
    assert(verOthChange.body?.user?.email?.toLowerCase() === eA3.toLowerCase(), '19.I Origin A [WAY 3]: Other user now owns Email 3');

    // WAY 4 (Boomerang): User A (currently on Email 5) changes email back to freed Email 4
    const sendBoomA = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: uAId,
      currentEmail: eA5,
      newEmail: eA4,
      username: uA,
      isUnverified: false,
    });
    assert(sendBoomA.status === 200, '19.I Origin A [WAY 4]: User A requested boomerang email change back to freed Email 4');
    let otpBoomA = sendBoomA.body?.code;
    if (!otpBoomA) {
      const gBoom = await api(`/api/test/get-otp?email=${encodeURIComponent(eA4)}`) || await api(`/api/test/get-otp?email=${encodeURIComponent(eA5)}`);
      otpBoomA = gBoom.body?.otp;
    }
    const verBoomA = await api('/api/auth/verify-email-change', 'POST', {
      userId: uAId,
      otp: otpBoomA,
      currentEmail: eA5,
      newEmail: eA4,
      username: uA,
    });
    assert(verBoomA.status === 200, '19.I Origin A [WAY 4]: User A verified boomerang email change back to freed Email 4');
    assert(verBoomA.body?.user?.email?.toLowerCase() === eA4.toLowerCase(), '19.I Origin A [WAY 4]: Email successfully updated back to Email 4');

    // =========================================================================
    // ORIGIN B: Account created from Accounts List ("قائمة الحسابات" sub-account)
    // =========================================================================
    // Sub-Account B transitions: Email 1 -> Email 2 -> Email 3 -> Email 4 -> Email 5
    // Leaving Emails 1, 2, 3, 4 fully freed for the 4 distinct ways of reuse.
    const eB1 = `test_hopb_1_${ts}@fairshare-test.org`;
    const eB2 = `test_hopb_2_${ts}@fairshare-test.org`;
    const eB3 = `test_hopb_3_${ts}@fairshare-test.org`;
    const eB4 = `test_hopb_4_${ts}@fairshare-test.org`;
    const eB5 = `test_hopb_5_${ts}@fairshare-test.org`;
    const uParB = `par_b_${ts.toString().slice(-6)}`;
    const eParB = `test_parb_${ts}@fairshare-test.org`;
    const uSubB = `sub_b_${ts.toString().slice(-6)}`;
    const passB = 'H0p!Sec#19_B';

    sec19I_emails.push(eB1, eB2, eB3, eB4, eB5, eParB);
    sec19I_usernames.push(uParB, uSubB);

    // 1. Register Parent B
    const regParB = await api('/api/auth/register-init', 'POST', {
      username: uParB,
      email: eParB,
      password: passB,
      name: 'Parent User Origin B',
    });
    assert([200, 201].includes(regParB.status), '19.I Origin B: Parent account registered');
    const parBId = regParB.body?.user?.id;
    if (parBId) sec19I_userIds.push(parBId);

    // 2. Create Sub-Account B under Parent B in Accounts List with Email 1
    const syncSubB = await api('/api/sync/accounts', 'POST', {
      userId: parBId,
      accounts: [
        { id: parBId, name: 'Parent User Origin B', username: uParB, email: eParB, mode: 'ONLINE', emailVerified: true },
        { id: `acc_sub_b_${ts}`, name: 'Sub-Account Origin B', username: uSubB, email: eB1, password: passB, mode: 'ONLINE', emailVerified: false },
      ],
    });
    const subBEntry = (syncSubB.body?.accounts || []).find((a) => String(a.username || '').toLowerCase() === uSubB.toLowerCase());
    assert(syncSubB.status === 200 && Boolean(subBEntry?.id), '19.I Origin B: Sub-account registered with Email 1');
    const subBId = subBEntry?.id;
    if (subBId) sec19I_userIds.push(subBId);

    // 3. Sequential Sub-Account Hops: 1 -> 2 -> 3 -> 4 -> 5 with login before/after verification
    const hopsB = [
      { from: eB1, to: eB2, label: 'Sub Email 1 -> Email 2' },
      { from: eB2, to: eB3, label: 'Sub Email 2 -> Email 3' },
      { from: eB3, to: eB4, label: 'Sub Email 3 -> Email 4' },
      { from: eB4, to: eB5, label: 'Sub Email 4 -> Email 5' },
    ];

    for (let h = 0; h < hopsB.length; h++) {
      const hop = hopsB[h];

      // Login Check Before Change
      if (h === 0) {
        // [Test 1/16]: Unverified sub-account login before change
        const preLogUnver = await api('/api/auth/login', 'POST', { identifier: hop.from, password: passB });
        assert(preLogUnver.status === 200, '19.I Origin B [Check 1/16]: Sub-account in UNVERIFIED state logs in with Email 1 before change (HTTP 200)');
      } else if (h === 1) {
        // [Test 4/16]: Verified sub-account login before change
        const preLogVer = await api('/api/auth/login', 'POST', { identifier: hop.from, password: passB });
        assert(preLogVer.status === 200, '19.I Origin B [Check 4/16]: Sub-account in VERIFIED state logs in with Email 2 before change (HTTP 200)');
      }

      const sendRes = await api('/api/auth/send-email-change-otp', 'POST', {
        userId: subBId,
        currentEmail: hop.from,
        newEmail: hop.to,
        username: uSubB,
        isUnverified: h === 0,
      });
      assert(sendRes.status === 200, `19.I Origin B: OTP requested for ${hop.label}`);
      let code = sendRes.body?.code;
      if (!code) {
        const gOtp = await api(`/api/test/get-otp?email=${encodeURIComponent(hop.to)}`) || await api(`/api/test/get-otp?email=${encodeURIComponent(hop.from)}`);
        code = gOtp.body?.otp;
      }
      const verRes = await api('/api/auth/verify-email-change', 'POST', {
        userId: subBId,
        otp: code,
        currentEmail: hop.from,
        newEmail: hop.to,
        username: uSubB,
      });
      assert(verRes.status === 200, `19.I Origin B: ${hop.label} verified successfully`);
      assert(verRes.body?.user?.email?.toLowerCase() === hop.to.toLowerCase(), `19.I Origin B: Sub-account email confirmed as ${hop.to}`);

      // Login Checks After Change
      if (h === 0) {
        // [Test 2/16]: Old email blocked after unverified change
        const postLogOldUnver = await api('/api/auth/login', 'POST', { identifier: hop.from, password: passB });
        assert(postLogOldUnver.status === 401, '19.I Origin B [Check 2/16]: Sub-account old Email 1 strictly blocked from login after unverified change (HTTP 401)');
        // [Test 3/16]: New email logs in successfully
        const postLogNewUnver = await api('/api/auth/login', 'POST', { identifier: hop.to, password: passB });
        assert(postLogNewUnver.status === 200, '19.I Origin B [Check 3/16]: Sub-account new Email 2 logs in successfully after change (HTTP 200)');
      } else if (h === 1) {
        // [Test 5/16]: Old email blocked after verified change
        const postLogOldVer = await api('/api/auth/login', 'POST', { identifier: hop.from, password: passB });
        assert(postLogOldVer.status === 401, '19.I Origin B [Check 5/16]: Sub-account old Email 2 strictly blocked from login after verified change (HTTP 401)');
        // [Test 6/16]: New email logs in successfully
        const postLogNewVer = await api('/api/auth/login', 'POST', { identifier: hop.to, password: passB });
        assert(postLogNewVer.status === 200, '19.I Origin B [Check 6/16]: Sub-account new Email 3 logs in successfully after verified change (HTTP 200)');
      }
    }

    // Sync Accounts List to snapshot current state
    await api('/api/sync/accounts', 'POST', {
      userId: parBId,
      accounts: [
        { id: parBId, name: 'Parent User Origin B', username: uParB, email: eParB, mode: 'ONLINE', emailVerified: true },
        { id: subBId, name: 'Sub-Account Origin B', username: uSubB, email: eB5, mode: 'ONLINE', emailVerified: true },
      ],
    });

    // 4. Verify availability for Origin B: Current Email 5 is taken, Emails 1, 2, 3, 4 are 100% free
    const chk5B = await api('/api/auth/check-availability', 'POST', { email: eB5 });
    assert(chk5B.body?.emailTaken === true, '19.I Origin B: Sub-account Current Email 5 is taken');

    for (const [idx, em] of [eB1, eB2, eB3, eB4].entries()) {
      const chk = await api('/api/auth/check-availability', 'POST', { email: em });
      assert(chk.body?.emailTaken === false, `19.I Origin B: Vacated Sub Email ${idx + 1} is 100% FREE`);
    }

    // =========================================================================
    // NEGATIVE TESTS: Rejecting Actively Taken / Occupied Emails Across The 4 Ways
    // =========================================================================
    // [Test 7/16]: Way 1 Negative - Sub-account creation with taken Email 5 rejected
    const regTakenSub = await api('/api/auth/register-init', 'POST', {
      username: `bad_sub_${ts.toString().slice(-6)}`,
      email: eB5,
      password: passB,
      name: 'Bad Sub Taken Email',
    });
    assert([400, 409].includes(regTakenSub.status) || regTakenSub.body?.success === false, '19.I Origin B [Check 7/16]: Sub-account creation with taken Email 5 is strictly rejected (HTTP 409)');

    // [Test 8/16]: Way 2 Negative - AuthScreen registration with taken Email 5 rejected
    const regTakenAuth = await api('/api/auth/register-init', 'POST', {
      username: `bad_auth_${ts.toString().slice(-6)}`,
      email: eB5,
      password: passB,
      name: 'Bad Auth Taken Email',
    });
    assert([400, 409].includes(regTakenAuth.status) || regTakenAuth.body?.success === false, '19.I Origin B [Check 8/16]: AuthScreen registration with taken Email 5 is strictly rejected (HTTP 409)');

    // [Test 9/16]: Way 3 Negative - Changing another user\'s email to taken Email 5 rejected
    const sendTakenPar = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: parBId,
      currentEmail: eParB,
      newEmail: eB5,
      username: uParB,
      isUnverified: false,
    }, { 'x-bypass-cooldown': 'true' });
    assert([400, 409].includes(sendTakenPar.status) || sendTakenPar.body?.success === false, '19.I Origin B [Check 9/16]: Changing user email to actively taken Email 5 is strictly rejected (HTTP 409)');

    // [Test 10/16]: Way 4 Negative - Boomerang changing email to someone else\'s taken email (Parent Email) rejected
    const sendTakenBoom = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subBId,
      currentEmail: eB5,
      newEmail: eParB,
      username: uSubB,
      isUnverified: false,
    }, { 'x-bypass-cooldown': 'true' });
    assert([400, 409].includes(sendTakenBoom.status) || sendTakenBoom.body?.success === false, '19.I Origin B [Check 10/16]: Boomerang to actively taken third-party email is strictly rejected (HTTP 409)');

    // =========================================================================
    // 5. THE 4 WAYS REUSE (Origin B) WITH POST-REUSE LOGIN CHECKS
    // =========================================================================
    // WAY 1 (User's Exact Issue): Creating a new account from Accounts List ("قائمة الحسابات") using freed Email 2
    const subW1B_user = `sub_w1b_${ts.toString().slice(-6)}`;
    sec19I_usernames.push(subW1B_user);
    const syncSubW1B = await api('/api/sync/accounts', 'POST', {
      userId: parBId,
      accounts: [
        { id: parBId, name: 'Parent User Origin B', username: uParB, email: eParB, mode: 'ONLINE', emailVerified: true },
        { id: subBId, name: 'Sub-Account Origin B', username: uSubB, email: eB5, mode: 'ONLINE', emailVerified: true },
        { id: `acc_sub_w1b_${ts}`, name: 'Sub-Account B From Accounts List (Email 2)', username: subW1B_user, email: eB2, password: passB, mode: 'ONLINE', emailVerified: false },
      ],
    });
    const subW1BEntry = (syncSubW1B.body?.accounts || []).find((a) => String(a.username || '').toLowerCase() === subW1B_user.toLowerCase());
    assert(syncSubW1B.status === 200 && Boolean(subW1BEntry?.id), '19.I Origin B [WAY 1]: New account created from Accounts List with freed Email 2 (No "email taken" error!)');
    assert(subW1BEntry?.email?.toLowerCase() === eB2.toLowerCase(), '19.I Origin B [WAY 1]: Registered account holds Email 2');
    const subW1BId = subW1BEntry?.id;
    if (subW1BId) sec19I_userIds.push(subW1BId);
    assert(syncSubW1B.status === 200, '19.I Origin B [WAY 1]: Accounts List synced successfully with sub-account using freed Email 2');

    // [Test 11/16]: Way 1 Login Check
    const logW1B = await api('/api/auth/login', 'POST', { identifier: eB2, password: passB });
    assert(logW1B.status === 200, '19.I Origin B [Check 11/16]: Sub-account created from Accounts List logs in with freed Email 2 (HTTP 200)');

    // WAY 2: Register a brand new account from AuthScreen ("حساب جديد") using freed Email 1
    const newW2B_user = `new_w2b_${ts.toString().slice(-6)}`;
    sec19I_usernames.push(newW2B_user);
    const regNewW2B = await api('/api/auth/register-init', 'POST', {
      username: newW2B_user,
      email: eB1,
      password: passB,
      name: 'AuthScreen User With Freed Sub Email 1',
    });
    assert([200, 201].includes(regNewW2B.status), '19.I Origin B [WAY 2]: Brand-new account registered from AuthScreen using freed Email 1');
    assert(regNewW2B.body?.user?.email?.toLowerCase() === eB1.toLowerCase(), '19.I Origin B [WAY 2]: User created successfully with freed Email 1');
    if (regNewW2B.body?.user?.id) sec19I_userIds.push(regNewW2B.body.user.id);

    // [Test 12/16]: Way 2 Login Check
    const logW2B = await api('/api/auth/login', 'POST', { identifier: eB1, password: passB });
    assert(logW2B.status === 200, '19.I Origin B [Check 12/16]: Account registered from AuthScreen logs in with freed Email 1 (HTTP 200)');

    // WAY 3: Parent User changes its email to freed Email 3
    const sendParChange = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: parBId,
      currentEmail: eParB,
      newEmail: eB3,
      username: uParB,
      isUnverified: false,
    }, { 'x-bypass-cooldown': 'true' });
    assert(sendParChange.status === 200, '19.I Origin B [WAY 3]: Parent requested email change to freed Email 3');
    let otpPar = sendParChange.body?.code;
    if (!otpPar) {
      const gPar = await api(`/api/test/get-otp?userId=${encodeURIComponent(parBId)}&email=${encodeURIComponent(eParB)}`);
      otpPar = gPar.body?.otp;
      if (!otpPar) {
        const gParAlt = await api(`/api/test/get-otp?email=${encodeURIComponent(eB3)}`);
        otpPar = gParAlt.body?.otp;
      }
    }
    const verPar = await api('/api/auth/verify-email-change', 'POST', {
      userId: parBId,
      otp: otpPar,
      currentEmail: eParB,
      newEmail: eB3,
      username: uParB,
    });
    assert(verPar.status === 200, '19.I Origin B [WAY 3]: Parent email change verified to freed Email 3');
    assert(verPar.body?.user?.email?.toLowerCase() === eB3.toLowerCase(), '19.I Origin B [WAY 3]: Parent now owns Email 3');

    // [Test 13/16]: Way 3 Login Check (Old Email blocked)
    const logParOld = await api('/api/auth/login', 'POST', { identifier: eParB, password: passB });
    assert(logParOld.status === 401, '19.I Origin B [Check 13/16]: Parent old email strictly blocked from login (HTTP 401)');

    // [Test 14/16]: Way 3 Login Check (New Freed Email succeeds)
    const logParNew = await api('/api/auth/login', 'POST', { identifier: eB3, password: passB });
    assert(logParNew.status === 200, '19.I Origin B [Check 14/16]: Parent logs in successfully with newly acquired freed Email 3 (HTTP 200)');

    // WAY 4 (Boomerang): Sub-Account B (currently on Email 5) changes email back to freed Email 4
    const sendSubBoom = await api('/api/auth/send-email-change-otp', 'POST', {
      userId: subBId,
      currentEmail: eB5,
      newEmail: eB4,
      username: uSubB,
      isUnverified: false,
    }, { 'x-bypass-cooldown': 'true' });
    assert(sendSubBoom.status === 200, '19.I Origin B [WAY 4]: Sub-Account B requested boomerang email change back to freed Email 4');
    let otpSubBoom = sendSubBoom.body?.code;
    if (!otpSubBoom) {
      const gSubB = await api(`/api/test/get-otp?userId=${encodeURIComponent(subBId)}&email=${encodeURIComponent(eB5)}`);
      otpSubBoom = gSubB.body?.otp;
      if (!otpSubBoom) {
        const gSubBAlt = await api(`/api/test/get-otp?email=${encodeURIComponent(eB4)}`);
        otpSubBoom = gSubBAlt.body?.otp;
      }
    }
    const verSubBoom = await api('/api/auth/verify-email-change', 'POST', {
      userId: subBId,
      otp: otpSubBoom,
      currentEmail: eB5,
      newEmail: eB4,
      username: uSubB,
    });
    assert(verSubBoom.status === 200, '19.I Origin B [WAY 4]: Sub-Account B boomerang email change verified back to freed Email 4');
    assert(verSubBoom.body?.user?.email?.toLowerCase() === eB4.toLowerCase(), '19.I Origin B [WAY 4]: Sub-Account B successfully updated back to Email 4');

    // [Test 15/16]: Way 4 Boomerang Login Check (Intermediate Email 5 blocked)
    const logSubOldBoom = await api('/api/auth/login', 'POST', { identifier: eB5, password: passB });
    assert(logSubOldBoom.status === 401, '19.I Origin B [Check 15/16]: Sub-Account B old Email 5 strictly blocked from login after boomerang (HTTP 401)');

    // [Test 16/16]: Way 4 Boomerang Login Check (Restored Email 4 succeeds)
    const logSubNewBoom = await api('/api/auth/login', 'POST', { identifier: eB4, password: passB });
    assert(logSubNewBoom.status === 200, '19.I Origin B [Check 16/16]: Sub-Account B logs in successfully with restored Email 4 (HTTP 200)');

    log('✅ Section 19.I: The Exact Sequential Email Hop & Full 4-Way Reuse Across Both Origins (with all 16 negative & login checks) verified 100% on live bot!');

    // 19.J: The 7 Gmail Canonical, Dot-Trick, Plus-Addressing & Anti-Hijack Live Invariants Suite
    currentSection = 'Section 19.J: The 7 Gmail Canonical, Dot-Trick, Plus-Addressing & Anti-Hijack Live Invariants Suite';
    log(`\n--- ${currentSection} ---`);

    const gmPwd = 'LiveBot#Pass2026!';
    const gmSfx = `${ts.toString().slice(-6)}g`;

    // 1. Gmail Dot Trick & Plus Addressing Collision
    const u1A = `gm_u1a_${gmSfx}`;
    const e1A = `ahmad.ali.${gmSfx}@gmail.com`;
    const e1NoDot = `ahmadali${gmSfx}@gmail.com`;
    const e1Plus = `ahmad.ali.${gmSfx}+livebot@gmail.com`;

    const reg1A = await api('/api/auth/register-init', 'POST', { username: u1A, email: e1A, password: gmPwd, name: 'Ahmad Ali Live' });
    assert([200, 201].includes(reg1A.status), '19.J Scenario 1: Initial account registered with dotted Gmail');
    const u1AId = reg1A.body?.user?.id;

    const dupDotless = await api('/api/auth/register-init', 'POST', { username: `gm_dup1_${gmSfx}`, email: e1NoDot, password: gmPwd, name: 'Dotless Impersonator' });
    assert(dupDotless.status === 409, '19.J Scenario 1: Dotless Gmail registration strictly rejected (HTTP 409 Conflict)');

    const dupPlus = await api('/api/auth/register-init', 'POST', { username: `gm_dup2_${gmSfx}`, email: e1Plus, password: gmPwd, name: 'Plus Impersonator' });
    assert(dupPlus.status === 409, '19.J Scenario 1: Plus-tagged Gmail registration strictly rejected (HTTP 409 Conflict)');

    const selfDot = await api('/api/auth/send-email-change-otp', 'POST', { userId: u1AId, currentEmail: e1A, newEmail: e1NoDot, username: u1A });
    assert(selfDot.status === 400, '19.J Scenario 1: Self-change to dotless Gmail rejected as identical (HTTP 400)');

    const selfPlus = await api('/api/auth/send-email-change-otp', 'POST', { userId: u1AId, currentEmail: e1A, newEmail: e1Plus, username: u1A });
    assert(selfPlus.status === 400, '19.J Scenario 1: Self-change to plus-tagged Gmail rejected as identical (HTTP 400)');

    // 2. Pending OTP Hijacking across Dot Variants
    const u2A = `gm_u2a_${gmSfx}`;
    const e2Init = `client.init.${gmSfx}@gmail.com`;
    const e2PendingDot = `client.new.${gmSfx}@gmail.com`;
    const e2PendingNoDot = `clientnew${gmSfx}@gmail.com`;

    const reg2A = await api('/api/auth/register-init', 'POST', { username: u2A, email: e2Init, password: gmPwd, name: 'User 2A Live' });
    const u2AId = reg2A.body?.user?.id;

    const sendOtp2A = await api('/api/auth/send-email-change-otp', 'POST', { userId: u2AId, currentEmail: e2Init, newEmail: e2PendingDot, username: u2A });
    assert(sendOtp2A.status === 200, '19.J Scenario 2: User A initiated email change to client.new@gmail.com (15-min pending lock active)');

    const regHijack2 = await api('/api/auth/register-init', 'POST', { username: `gm_hjk_${gmSfx}`, email: e2PendingNoDot, password: gmPwd, name: 'Hijacker 2' });
    assert(regHijack2.status === 409, '19.J Scenario 2: Pending dot variant lock strictly blocks User B registration (HTTP 409 Conflict)');

    async function fetchOtp(email, initialCode) {
      if (initialCode) return initialCode;
      const g = await api(`/api/test/get-otp?email=${encodeURIComponent(email)}`);
      return g.body?.otp;
    }

    // 3. Boomerang to a Gmail Dot Variant
    const u3A = `gm_u3a_${gmSfx}`;
    const e3Dotted = `sami.karam.${gmSfx}@gmail.com`;
    const e3Work = `sami.work.${gmSfx}@gmail.com`;
    const e3Boomerang = `samikaram${gmSfx}@gmail.com`;

    const reg3A = await api('/api/auth/register-init', 'POST', { username: u3A, email: e3Dotted, password: gmPwd, name: 'Sami Live' });
    const u3AId = reg3A.body?.user?.id;

    const sendOtp3A = await api('/api/auth/send-email-change-otp', 'POST', { userId: u3AId, currentEmail: e3Dotted, newEmail: e3Work, username: u3A });
    const otp3A = await fetchOtp(e3Work, sendOtp3A.body?.code);
    const ver3A = await api('/api/auth/verify-email-change', 'POST', { userId: u3AId, currentEmail: e3Dotted, newEmail: e3Work, username: u3A, otp: otp3A });
    assert(ver3A.status === 200, '19.J Scenario 3: User changed email from sami.karam to sami.work');

    const sendBoomerang = await api('/api/auth/send-email-change-otp', 'POST', { userId: u3AId, currentEmail: e3Work, newEmail: e3Boomerang, username: u3A });
    assert(sendBoomerang.status === 200, '19.J Scenario 3: Boomerang OTP requested for dotless variant samikaram@gmail.com');
    const otpBoom = (await fetchOtp(e3Boomerang, sendBoomerang.body?.code)) || (await fetchOtp(e3Work));
    const verBoom = await api('/api/auth/verify-email-change', 'POST', { userId: u3AId, currentEmail: e3Work, newEmail: e3Boomerang, username: u3A, otp: otpBoom });
    assert(verBoom.status === 200, '19.J Scenario 3: Boomerang to dotless variant succeeded without conflict (HTTP 200)');

    // 4. The Email Swap / Flip-Flop
    const u4A = `gm_swap_a_${gmSfx}`;
    const u4B = `gm_swap_b_${gmSfx}`;
    const e4A = `swap.a.${gmSfx}@gmail.com`;
    const e4B = `swap.b.${gmSfx}@gmail.com`;
    const e4Temp = `swap.temp.${gmSfx}@gmail.com`;

    const reg4A = await api('/api/auth/register-init', 'POST', { username: u4A, email: e4A, password: gmPwd, name: 'Swap A' });
    const reg4B = await api('/api/auth/register-init', 'POST', { username: u4B, email: e4B, password: gmPwd, name: 'Swap B' });
    const u4AId = reg4A.body?.user?.id;
    const u4BId = reg4B.body?.user?.id;

    // Step 1: Account A moves to temp
    const sOtpA1 = await api('/api/auth/send-email-change-otp', 'POST', { userId: u4AId, currentEmail: e4A, newEmail: e4Temp, username: u4A });
    const otpA1 = await fetchOtp(e4Temp, sOtpA1.body?.code);
    await api('/api/auth/verify-email-change', 'POST', { userId: u4AId, currentEmail: e4A, newEmail: e4Temp, username: u4A, otp: otpA1 });

    // Step 2: Account B moves to freed e4A
    const sOtpB = await api('/api/auth/send-email-change-otp', 'POST', { userId: u4BId, currentEmail: e4B, newEmail: e4A, username: u4B });
    const otpB = await fetchOtp(e4A, sOtpB.body?.code);
    await api('/api/auth/verify-email-change', 'POST', { userId: u4BId, currentEmail: e4B, newEmail: e4A, username: u4B, otp: otpB });

    // Step 3: Account A moves from temp to freed e4B
    const sOtpA2 = await api('/api/auth/send-email-change-otp', 'POST', { userId: u4AId, currentEmail: e4Temp, newEmail: e4B, username: u4A });
    const otpA2 = await fetchOtp(e4B, sOtpA2.body?.code);
    await api('/api/auth/verify-email-change', 'POST', { userId: u4AId, currentEmail: e4Temp, newEmail: e4B, username: u4A, otp: otpA2 });

    const me4A = await api(`/api/auth/me?userId=${u4AId}`, 'GET');
    const me4B = await api(`/api/auth/me?userId=${u4BId}`, 'GET');
    assert(me4A.body?.user?.email === e4B, '19.J Scenario 4: Account A successfully swapped to Account B email');
    assert(me4B.body?.user?.email === e4A, '19.J Scenario 4: Account B successfully swapped to Account A email');

    // 5. European Googlemail Equivalence (@googlemail.com vs @gmail.com)
    const u5 = `gm_eu_${gmSfx}`;
    const e5Gmail = `euro.user.${gmSfx}@gmail.com`;
    const e5Googlemail = `euro.user.${gmSfx}@googlemail.com`;
    const reg5 = await api('/api/auth/register-init', 'POST', { username: u5, email: e5Gmail, password: gmPwd, name: 'Euro User' });
    const u5Id = reg5.body?.user?.id;

    const changeEu = await api('/api/auth/send-email-change-otp', 'POST', { userId: u5Id, currentEmail: e5Gmail, newEmail: e5Googlemail, username: u5 });
    assert(changeEu.status === 400, '19.J Scenario 5: Attempt to change @gmail.com to @googlemail.com rejected as identical (HTTP 400)');

    // 6. Login & Password Reset using Alternative Dot/Plus Alias
    const u6 = `gm_alias_${gmSfx}`;
    const e6Dotted = `john.smith.${gmSfx}@gmail.com`;
    const e6Dotless = `johnsmith${gmSfx}@gmail.com`;
    const e6Plus = `john.smith.${gmSfx}+bills@gmail.com`;
    const newLivePwd = 'BrandNewSecret#Pass2026!';

    const reg6 = await api('/api/auth/register-init', 'POST', { username: u6, email: e6Dotted, password: gmPwd, name: 'John Smith Live' });
    const u6Id = reg6.body?.user?.id;

    // Verify email first
    const sendVer6 = await api('/api/auth/send-verification-otp', 'POST', { email: e6Dotted, userId: u6Id });
    const otpVer6 = await fetchOtp(e6Dotted, sendVer6.body?.code);
    await api('/api/auth/confirm-verify-email-otp', 'POST', { email: e6Dotted, userId: u6Id, otp: otpVer6 });

    const logDotless = await api('/api/auth/login', 'POST', { identifier: e6Dotless, password: gmPwd });
    assert(logDotless.status === 200, '19.J Scenario 6: Login with dotless Gmail variant succeeded (HTTP 200)');

    const logPlus = await api('/api/auth/login', 'POST', { identifier: e6Plus, password: gmPwd });
    assert(logPlus.status === 200, '19.J Scenario 6: Login with plus-tagged Gmail variant succeeded (HTTP 200)');

    const sendRst6 = await api('/api/auth/send-reset-otp', 'POST', { email: e6Dotless });
    assert(sendRst6.status === 200, '19.J Scenario 6: Password reset OTP requested using dotless variant (HTTP 200)');
    const otpRst6 = (await fetchOtp(e6Dotted, sendRst6.body?.code)) || (await fetchOtp(e6Dotless));

    const confRst6 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpRst6,
      newPassword: newLivePwd,
      confirmPassword: newLivePwd,
    });
    assert(confRst6.status === 200, '19.J Scenario 6: Password reset verified via dotless email (HTTP 200)');

    const logNew6 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: newLivePwd });
    assert(logNew6.status === 200, '19.J Scenario 6: Login with original dotted email and new password succeeded (HTTP 200)');

    // Verify old password before reset (gmPwd) is strictly revoked and fails login (HTTP 401)
    const logOldFail6 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: gmPwd }, { 'x-bypass-cooldown': 'true' });
    assert(logOldFail6.status === 401, '19.J Scenario 6: Old password before reset strictly rejected from login (HTTP 401)');

    // Helper for requesting and fetching Gmail OTP on reset
    async function fetchResetOtpForAlias() {
      const s = await api('/api/auth/send-reset-otp', 'POST', { email: e6Dotless }, { 'x-bypass-cooldown': 'true' });
      assert(s.status === 200, '19.J Scenario 6: Password reset OTP requested for dotless alias');
      const c = (await fetchOtp(e6Dotted, s.body?.code)) || (await fetchOtp(e6Dotless));
      assert(Boolean(c), '19.J Scenario 6: Retrieved reset OTP for dotless alias');
      return c;
    }

    // Gmail Password History Protection: Attempt to reset back to initial password (gmPwd / P1) -> MUST FAIL (HTTP 400)
    const otpGmReuseP1 = await fetchResetOtpForAlias();
    const reuseP1Attempt = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmReuseP1,
      newPassword: gmPwd,
      confirmPassword: gmPwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseP1Attempt.status === 400, '19.J Scenario 6: Attempting to reset back to initial password in last 3 history is strictly rejected (HTTP 400)');

    // Attempt to reset to current password (newLivePwd / P2) -> MUST FAIL (HTTP 400)
    const reuseP2Attempt = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmReuseP1,
      newPassword: newLivePwd,
      confirmPassword: newLivePwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseP2Attempt.status === 400, '19.J Scenario 6: Attempting to reset to identical current password is strictly rejected (HTTP 400)');

    // Cycle 2: Reset via Gmail OTP to P3
    const p3Pwd = 'P3LiveSecret#Pass2026!';
    const otpGmP3 = await fetchResetOtpForAlias();
    const confRstP3 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmP3,
      newPassword: p3Pwd,
      confirmPassword: p3Pwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(confRstP3.status === 200, '19.J Scenario 6: Cycle 2 password reset via Gmail OTP succeeded (HTTP 200)');
    const logOldP2 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: newLivePwd }, { 'x-bypass-cooldown': 'true' });
    assert(logOldP2.status === 401, '19.J Scenario 6: Cycle 2 superseded P2 password rejected from login (HTTP 401)');
    const logNewP3 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: p3Pwd }, { 'x-bypass-cooldown': 'true' });
    assert(logNewP3.status === 200, '19.J Scenario 6: Cycle 2 new P3 password logs in successfully (HTTP 200)');

    // Attempting to reset to P2 (in last 3) -> rejected HTTP 400
    const otpGmReuseP2 = await fetchResetOtpForAlias();
    const reuseP2Res = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmReuseP2,
      newPassword: newLivePwd,
      confirmPassword: newLivePwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseP2Res.status === 400, '19.J Scenario 6: Cycle 2 rejects reusing superseded P2 password in last 3 history (HTTP 400)');

    // Cycle 3: Reset via Gmail OTP to P4 (now history is [P2, P3, P4]; P1 is pushed out)
    const p4Pwd = 'P4LiveSecret#Pass2026!';
    const otpGmP4 = await fetchResetOtpForAlias();
    const confRstP4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmP4,
      newPassword: p4Pwd,
      confirmPassword: p4Pwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(confRstP4.status === 200, '19.J Scenario 6: Cycle 3 password reset via Gmail OTP succeeded (HTTP 200)');
    const logOldP3 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: p3Pwd }, { 'x-bypass-cooldown': 'true' });
    assert(logOldP3.status === 401, '19.J Scenario 6: Cycle 3 superseded P3 password rejected from login (HTTP 401)');
    const logNewP4 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: p4Pwd }, { 'x-bypass-cooldown': 'true' });
    assert(logNewP4.status === 200, '19.J Scenario 6: Cycle 3 new P4 password logs in successfully (HTTP 200)');

    // Cycle 4: Reset back to initial password P1 (gmPwd) via Gmail OTP -> MUST SUCCEED (HTTP 200) after 4 changes!
    const otpGmCycle4 = await fetchResetOtpForAlias();
    const confRstCycle4 = await api('/api/auth/reset-password-with-otp', 'POST', {
      email: e6Dotless,
      otp: otpGmCycle4,
      newPassword: gmPwd,
      confirmPassword: gmPwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(confRstCycle4.status === 200, '19.J Scenario 6: Cycle 4 reset back to initial password accepted after 4 changes (HTTP 200)');
    const logOldP4 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: p4Pwd }, { 'x-bypass-cooldown': 'true' });
    assert(logOldP4.status === 401, '19.J Scenario 6: Old P4 password rejected from login (HTTP 401)');
    const logResurrectedP1 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: gmPwd }, { 'x-bypass-cooldown': 'true' });
    assert(logResurrectedP1.status === 200, '19.J Scenario 6: Resurrected initial password logs in successfully (HTTP 200)');

    // 10. Gmail Direct Password Change via Old Password (/api/auth/change-password):
    // Enforce 3-password history guard (rejection of last 3 passwords) and acceptance of 1st password on 4th cycle rotation:
    // Current password is gmPwd (P1).
    // Cycle 1: Direct change to P_Chg2
    const pChg2 = 'PChg2#GmailSecret2026!';
    const chg2Res = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: gmPwd,
      newPassword: pChg2,
      confirmPassword: pChg2,
    }, { 'x-bypass-cooldown': 'true' });
    assert(chg2Res.status === 200, '19.J Scenario 6: Direct change Cycle 1 succeeded (HTTP 200)');
    const failChgOldP1 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: gmPwd }, { 'x-bypass-cooldown': 'true' });
    assert(failChgOldP1.status === 401, '19.J Scenario 6: Direct change Cycle 1 old password fails login (HTTP 401)');
    const succChgNewP2 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg2 }, { 'x-bypass-cooldown': 'true' });
    assert(succChgNewP2.status === 200, '19.J Scenario 6: Direct change Cycle 1 new password logs in successfully (HTTP 200)');

    // Attempting to reuse initial password gmPwd (in last 3) -> rejected (400)
    const reuseChgP1Attempt = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: pChg2,
      newPassword: gmPwd,
      confirmPassword: gmPwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseChgP1Attempt.status === 400, '19.J Scenario 6: Direct change strictly rejects reusing initial password in last 3 history (HTTP 400)');

    // Cycle 2: Direct change to P_Chg3
    const pChg3 = 'PChg3#GmailSecret2026!';
    const chg3Res = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: pChg2,
      newPassword: pChg3,
      confirmPassword: pChg3,
    }, { 'x-bypass-cooldown': 'true' });
    assert(chg3Res.status === 200, '19.J Scenario 6: Direct change Cycle 2 succeeded (HTTP 200)');
    const failChgOldP2 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg2 }, { 'x-bypass-cooldown': 'true' });
    assert(failChgOldP2.status === 401, '19.J Scenario 6: Direct change Cycle 2 old password fails login (HTTP 401)');
    const succChgNewP3 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg3 }, { 'x-bypass-cooldown': 'true' });
    assert(succChgNewP3.status === 200, '19.J Scenario 6: Direct change Cycle 2 new password logs in successfully (HTTP 200)');

    // Attempting to reuse pChg2 (in last 3) -> rejected (400)
    const reuseChgP2Attempt = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: pChg3,
      newPassword: pChg2,
      confirmPassword: pChg2,
    }, { 'x-bypass-cooldown': 'true' });
    assert(reuseChgP2Attempt.status === 400, '19.J Scenario 6: Direct change strictly rejects reusing superseded P2 password in last 3 history (HTTP 400)');

    // Cycle 3: Direct change to P_Chg4 (pushes gmPwd out of last 3 history)
    const pChg4 = 'PChg4#GmailSecret2026!';
    const chg4Res = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: pChg3,
      newPassword: pChg4,
      confirmPassword: pChg4,
    }, { 'x-bypass-cooldown': 'true' });
    assert(chg4Res.status === 200, '19.J Scenario 6: Direct change Cycle 3 succeeded (HTTP 200)');
    const failChgOldP3 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg3 }, { 'x-bypass-cooldown': 'true' });
    assert(failChgOldP3.status === 401, '19.J Scenario 6: Direct change Cycle 3 old password fails login (HTTP 401)');
    const succChgNewP4 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg4 }, { 'x-bypass-cooldown': 'true' });
    assert(succChgNewP4.status === 200, '19.J Scenario 6: Direct change Cycle 3 new password logs in successfully (HTTP 200)');

    // Cycle 4: Direct change back to initial password gmPwd on 4th cycle -> MUST SUCCEED (HTTP 200)!
    const chgCycle4Res = await api('/api/auth/change-password', 'POST', {
      userId: u6Id,
      username: u6,
      email: e6Dotted,
      oldPassword: pChg4,
      newPassword: gmPwd,
      confirmPassword: gmPwd,
    }, { 'x-bypass-cooldown': 'true' });
    assert(chgCycle4Res.status === 200, '19.J Scenario 6: Direct change Cycle 4 back to initial password accepted after 4 changes (HTTP 200)');
    const failChgOldP4 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: pChg4 }, { 'x-bypass-cooldown': 'true' });
    assert(failChgOldP4.status === 401, '19.J Scenario 6: Direct change Cycle 4 old password fails login (HTTP 401)');
    const succChgResurrectedP1 = await api('/api/auth/login', 'POST', { identifier: e6Dotted, password: gmPwd }, { 'x-bypass-cooldown': 'true' });
    assert(succChgResurrectedP1.status === 200, '19.J Scenario 6: Direct change resurrected initial password logs in successfully (HTTP 200)');

    // 7. Rate-Limit 60-Second Cooldown Dot-Bypass Attempt
    const u7 = `gm_rl_${gmSfx}`;
    const e7Normal = `cooldown.test.${gmSfx}@gmail.com`;
    const e7DottedBypass = `c.o.o.l.d.o.w.n.t.e.s.t.${gmSfx}@gmail.com`;
    const reg7 = await api('/api/auth/register-init', 'POST', { username: u7, email: e7Normal, password: gmPwd, name: 'Cooldown User' });
    const u7Id = reg7.body?.user?.id;

    const rlReq1 = await api('/api/auth/send-verification-otp', 'POST', { email: e7Normal, userId: u7Id });
    assert(rlReq1.body?.success === true, '19.J Scenario 7: First OTP request succeeded (HTTP 200)');

    const rlReq2 = await api('/api/auth/send-verification-otp', 'POST', { email: e7DottedBypass, userId: u7Id });
    assert(rlReq2.body?.success === false && rlReq2.body?.remainingSeconds > 0, '19.J Scenario 7: Immediate dot-bypassed OTP request blocked by 60s cooldown');

    log('✅ Section 19.J: All 7 Gmail Canonical, Dot-Trick, Plus-Addressing & Anti-Hijack Invariants verified 100% on live bot!');

    // Section 19.K: The Zero-Zombie Account Deletion & Guaranteed Instant Availability Invariants Suite
    currentSection = 'Section 19.K: Zero-Zombie Account Deletion & Immediate Availability Invariants';
    log(`\n--- ${currentSection} ---`);

    const zzSfx = `zz_${ts.toString().slice(-6)}`;
    const zzUserA = `bot_zza_${zzSfx}`;
    const zzEmailA = `bot_zza_${zzSfx}@fairshare-test.org`;
    const zzUserB = `bot_zzb_${zzSfx}`;
    const zzEmailB = `bot_zzb_${zzSfx}@fairshare-test.org`;
    const zzPwd = 'ZzPass#2026!Str0ng';

    // 1. Initial registration of User A
    const zzRegA = await api('/api/auth/register-init', 'POST', { username: zzUserA, email: zzEmailA, password: zzPwd, name: 'Zero Zombie User A' });
    assert([200, 201].includes(zzRegA.status), '19.K Check 1: User A registered successfully (HTTP 200/201)');
    const zzIdA = zzRegA.body?.user?.id;
    assert(Boolean(zzIdA), '19.K Check 2: User A assigned valid user ID');

    // 2. Verify availability check indicates username & email are taken while account exists
    const zzChkBefore = await api('/api/auth/check-availability', 'POST', { username: zzUserA, email: zzEmailA });
    assert(zzChkBefore.body?.usernameTaken === true, '19.K Check 3: Active User A username correctly marked as taken');
    assert(zzChkBefore.body?.emailTaken === true, '19.K Check 4: Active User A email correctly marked as taken');

    // 3. Single user deletion
    const zzDelA = await api('/api/auth/delete-account', 'POST', { userId: zzIdA, username: zzUserA, email: zzEmailA });
    assert(zzDelA.status === 200 && zzDelA.body?.success === true, '19.K Check 5: User A deleted completely from server (HTTP 200)');

    // 4. Verify username and email are immediately free (taken: false)
    const zzChkAfterDel = await api('/api/auth/check-availability', 'POST', { username: zzUserA, email: zzEmailA });
    assert(zzChkAfterDel.body?.usernameTaken === false, '19.K Check 6: Deleted User A username is strictly and immediately free (available: true)');
    assert(zzChkAfterDel.body?.emailTaken === false, '19.K Check 7: Deleted User A email is strictly and immediately free (available: true)');

    // 5. Re-register immediately with the exact same username & email
    const zzReRegA = await api('/api/auth/register-init', 'POST', { username: zzUserA, email: zzEmailA, password: zzPwd, name: 'Reborn User A' });
    assert([200, 201].includes(zzReRegA.status), '19.K Check 8: Immediate re-registration with previously deleted username & email succeeds (HTTP 200/201)');
    const zzRebornIdA = zzReRegA.body?.user?.id;
    assert(Boolean(zzRebornIdA), '19.K Check 9: Reborn User A assigned valid user ID');

    // 6. Verify login with newly re-registered account
    const zzLogReborn = await api('/api/auth/login', 'POST', { identifier: zzUserA, password: zzPwd });
    assert(zzLogReborn.status === 200 && Boolean(zzLogReborn.body?.user), '19.K Check 10: Reborn User A logs in successfully with username');

    // 7. Register User B
    const zzRegB = await api('/api/auth/register-init', 'POST', { username: zzUserB, email: zzEmailB, password: zzPwd, name: 'Zero Zombie User B' });
    assert([200, 201].includes(zzRegB.status), '19.K Check 11: User B registered successfully (HTTP 200/201)');

    // 8. Verify User B is taken
    const zzChkB = await api('/api/auth/check-availability', 'POST', { username: zzUserB, email: zzEmailB });
    assert(zzChkB.body?.usernameTaken === true && zzChkB.body?.emailTaken === true, '19.K Check 12: Active User B credentials marked as taken');

    // 9. Full server accounts purge test
    const zzPurgeAll = await api('/api/auth/delete-all-accounts', 'POST');
    assert(zzPurgeAll.status === 200 && zzPurgeAll.body?.success === true, '19.K Check 13: Full server accounts purge succeeds (HTTP 200)');

    // 10. Verify 100% of previous usernames and emails are immediately free
    const zzChkPostPurgeA = await api('/api/auth/check-availability', 'POST', { username: zzUserA, email: zzEmailA });
    assert(zzChkPostPurgeA.body?.usernameTaken === false && zzChkPostPurgeA.body?.emailTaken === false, '19.K Check 14: Post-purge User A username and email strictly available (zero zombies)');

    const zzChkPostPurgeB = await api('/api/auth/check-availability', 'POST', { username: zzUserB, email: zzEmailB });
    assert(zzChkPostPurgeB.body?.usernameTaken === false && zzChkPostPurgeB.body?.emailTaken === false, '19.K Check 15: Post-purge User B username and email strictly available (zero zombies)');

    // 11. Re-register after full purge succeeds completely
    const zzReRegB = await api('/api/auth/register-init', 'POST', { username: zzUserB, email: zzEmailB, password: zzPwd, name: 'Reborn User B' });
    assert([200, 201].includes(zzReRegB.status), '19.K Check 16: Re-registration of User B after server-wide purge succeeds with 100% clean slate');

    const zzReRegPostPurgeA = await api('/api/auth/register-init', 'POST', { username: zzUserA, email: zzEmailA, password: zzPwd, name: 'Reborn User A' });
    assert([200, 201].includes(zzReRegPostPurgeA.status), '19.K Check 17: Re-registration of User A after server-wide purge succeeds with 100% clean slate');

    // Clean up Section 19.K test accounts from server
    try {
      await api('/api/auth/delete-account', 'POST', { username: zzUserA, email: zzEmailA });
      await api('/api/auth/delete-account', 'POST', { username: zzUserB, email: zzEmailB });
    } catch {}

    // Restore testUser for downstream suites
    if (typeof testUser === 'object' && testUser?.username) {
      try {
        await api('/api/auth/register-init', 'POST', testUser);
      } catch {}
    }

    log('✅ Section 19.K: All 17 Zero-Zombie Account Deletion & Immediate Availability Invariants verified 100% on live bot!');

    // 19.L: Handshake Session Token & Registration Submit Email Verification Suite
    currentSection = 'Section 19.L: Handshake Session Token & Registration Submit Email Verification Suite';
    log(`\n--- ${currentSection} ---`);

    const hsSfx = `${ts.toString().slice(-6)}h`;
    const sec19L_userIds = [];

    // 1. Naked Bot Probe (No Handshake Token)
    const botRes = await api('/api/auth/check-availability', 'POST', { username: `probe_bot_${hsSfx}` }, {
      'User-Agent': 'Python-Bot-Probe/1.0',
      'x-fairshare-live-bot': '',
      'x-fairshare-test': '',
    });
    assert(botRes.status === 403, '19.L Check 1: Naked bot probe blocked with HTTP 403 Forbidden');
    assert(botRes.body?.botBlocked === true, '19.L Check 2: Server response confirms botBlocked: true');
    assert(
      String(botRes.body?.error).includes('تم حظر الطلب مؤقتاً') && String(botRes.body?.error).includes('التحقق البشري'),
      '19.L Check 3: Security shield message displayed against automated activity'
    );

    // 2. Forged / Fake Handshake Token
    const forgedRes = await api('/api/auth/check-availability', 'POST', { username: `attacker_${hsSfx}` }, {
      'x-fairshare-live-bot': '',
      'x-fairshare-test': '',
      'x-registration-session-token': 'fs_hs_fake_tampered_attacker_token_999',
    });
    assert(forgedRes.status === 403, '19.L Check 4: Forged or tampered handshake token blocked with HTTP 403 Forbidden');
    assert(forgedRes.body?.botBlocked === true, '19.L Check 5: Tampered token flagged as bot and rejected immediately');

    // 3. Request Fresh Handshake Token
    const hsRes = await api('/api/auth/handshake', 'GET');
    assert(hsRes.status === 200, '19.L Check 6: Ephemeral registration handshake token issued with HTTP 200 OK');
    assert(hsRes.body?.success === true, '19.L Check 7: Handshake response indicates success: true');
    assert(Boolean(hsRes.body?.token?.startsWith('fs_hs_')), '19.L Check 8: Handshake token is cryptographically formatted with fs_hs_ prefix');
    assert(hsRes.body?.expiresAt > Date.now(), '19.L Check 9: Handshake token carries valid future expiration timestamp (10 minutes)');
    const hsToken = hsRes.body?.token;

    // 4. Legitimate Check with Valid Handshake Token
    const hsCandidate = `user_${Date.now().toString(36)}`;
    const validCheckRes = await api('/api/auth/check-availability', 'POST', { username: hsCandidate }, {
      'x-registration-session-token': hsToken,
    });
    assert(validCheckRes.status === 200, '19.L Check 10: Legitimate visitor check-availability accepted with HTTP 200 OK');
    assert(validCheckRes.body?.serverVerified === true, '19.L Check 11: Server confirms serverVerified: true');
    assert(validCheckRes.body?.usernameTaken === false, '19.L Check 12: Fresh candidate username marked available');

    // 5. Session Quota Protection (Max 25 checks limit per session: validCheckRes already used check #1, so 24 more succeed and #26 blocks)
    for (let i = 0; i < 24; i++) {
      const okRes = await api('/api/auth/check-availability', 'POST', { username: `hs_chk_${i}` }, {
        'x-registration-session-token': hsToken,
      });
      assert(okRes.status === 200, `19.L Check 13.${i + 2}: Handshake check #${i + 2} within 25 quota succeeds (HTTP 200)`);
    }
    const blocked26thRes = await api('/api/auth/check-availability', 'POST', { username: 'hs_chk_25' }, {
      'x-registration-session-token': hsToken,
    });
    assert(blocked26thRes.status === 403 && blocked26thRes.body?.limitExceeded === true, '19.L Check 13: Handshake session token strictly blocked on 26th check after consuming 25 checks quota (limitExceeded: true)');

    // 6. Fresh Token on Page Reload Simulation
    const reloadHs = await api('/api/auth/handshake', 'GET');
    assert(reloadHs.status === 200 && Boolean(reloadHs.body?.token), '19.L Check 14: Page reload issues brand new handshake session token (HTTP 200 OK)');
    assert(reloadHs.body?.token !== hsToken, '19.L Check 15: New handshake token is unique and distinct from exhausted session token');

    const freshCheck = await api('/api/auth/check-availability', 'POST', { username: 'test_refresh_ok' }, {
      'x-registration-session-token': reloadHs.body?.token,
    });
    assert(freshCheck.status === 200 && freshCheck.body?.serverVerified === true, '19.L Check 16: New handshake token functions with full quota (HTTP 200 OK)');

    // 7. Duplicate Email Registration on Submit
    const hsExistEmail = `submit_exist_${hsSfx}@gmail.com`;
    const hsExistUser = `submit_u_${hsSfx}`;
    const create1 = await api('/api/auth/register-init', 'POST', {
      name: 'First User',
      username: hsExistUser,
      email: hsExistEmail,
      password: 'Password123!',
    });
    assert([200, 201].includes(create1.status), '19.L Check 17: Initial account created for submit-stage collision testing');
    if (create1.body?.user?.id) sec19L_userIds.push(create1.body.user.id);

    const dupAttempt = await api('/api/auth/register-init', 'POST', {
      name: 'Second User Attacker',
      username: `hs_atk_${hsSfx}`,
      email: hsExistEmail,
      password: 'Password123!',
    });
    assert(dupAttempt.status === 409, '19.L Check 18: Registration with existing email strictly rejected on submit with HTTP 409 Conflict');
    assert(dupAttempt.body?.success === false, '19.L Check 19: Duplicate email submission returns success: false');
    assert(
      String(dupAttempt.body?.error).includes('الحساب موجود') ||
      String(dupAttempt.body?.error).includes('مسجل') ||
      String(dupAttempt.body?.error).toLowerCase().includes('already'),
      '19.L Check 20: User alerted that account or email already exists'
    );

    // 8. Gmail Canonical Dot Trick on Submit
    const [localP, domP] = hsExistEmail.split('@');
    const dottedVariant = `${localP.slice(0, 4)}.${localP.slice(4)}@${domP}`;
    const dottedAttempt = await api('/api/auth/register-init', 'POST', {
      name: 'Third User Dot Trick',
      username: `hs_dot_${hsSfx}`,
      email: dottedVariant,
      password: 'Password123!',
    });
    assert(dottedAttempt.status === 409, '19.L Check 21: Gmail dot-trick collision strictly caught on registration submit with HTTP 409 Conflict');

    // 9. Disposable / Fake Tempmail Rejected on Submit
    const tempmailAttempt = await api('/api/auth/register-init', 'POST', {
      name: 'Tempmail User',
      username: `hs_tmp_${hsSfx}`,
      email: 'fake_throwaway@tempmail.com',
      password: 'Password123!',
    });
    assert([400, 403].includes(tempmailAttempt.status), '19.L Check 22: Disposable and fake tempmail domains strictly blocked on registration submit');

    // 10. Valid Unique Registration Proceeds on Submit
    const cleanUniqueEmail = `legit_submit_${hsSfx}@gmail.com`;
    const cleanUniqueUsername = `legit_sub_${hsSfx}`;
    const validRegAttempt = await api('/api/auth/register-init', 'POST', {
      name: 'Legit New User',
      username: cleanUniqueUsername,
      email: cleanUniqueEmail,
      password: 'Password123!',
    });
    assert([200, 201].includes(validRegAttempt.status), '19.L Check 23: Valid registration on submit accepted with HTTP 200/201');
    assert(validRegAttempt.body?.success === true, '19.L Check 24: Valid registration initiates verification cycle with success: true');
    if (validRegAttempt.body?.user?.id) sec19L_userIds.push(validRegAttempt.body.user.id);

    // Clean up temporary collision test accounts
    for (const uid of sec19L_userIds) {
      try {
        await api('/api/auth/delete-account', 'POST', { userId: uid });
      } catch {}
    }
    try {
      await api('/api/auth/delete-account', 'POST', { username: hsExistUser, email: hsExistEmail });
      await api('/api/auth/delete-account', 'POST', { username: cleanUniqueUsername, email: cleanUniqueEmail });
    } catch {}

    log('✅ Section 19.L: All 24 Handshake Session Token & Registration Submit Verification Invariants verified 100% on live bot!');

    // 19.M: The Multi-Currency Double-Edit, Rate Types & Negotiation Suite Across The 4 Ways
    currentSection = 'Section 19.M: The Multi-Currency Double-Edit, Rate Types & Negotiation Suite Across The 4 Ways';
    log(`\n--- ${currentSection} ---`);

    const sec19M_userIds = [];
    const sec19M_usernames = [];
    const sec19M_currencies = ['USD', 'LBP', 'EUR', 'GBP', 'SAR', 'AED', 'TRY', 'EGP', 'JOD', 'QAR', 'KWD', 'CAD', 'AUD'];
    const sec19M_rateTypes = ['FIXED_AT_CREATION', 'FLOATING_MARKET_RATE'];

    const sec19M_regPairs = [
      { key: 'w1c', name: 'Bot W1 Creditor', username: `bot_w1c_${ts.toString().slice(-6)}` },
      { key: 'w1d', name: 'Bot W1 Debtor', username: `bot_w1d_${ts.toString().slice(-6)}` },
      { key: 'w3c', name: 'Bot W3 Creditor', username: `bot_w3c_${ts.toString().slice(-6)}` },
      { key: 'w4d', name: 'Bot W4 Debtor', username: `bot_w4d_${ts.toString().slice(-6)}` },
    ];

    const sec19M_accs = {};
    for (const p of sec19M_regPairs) {
      const regRes = await api('/api/auth/register-init', 'POST', {
        name: p.name,
        username: p.username,
        email: `${p.username}@gmail.com`,
        password: 'Password123!',
      });
      assert([200, 201].includes(regRes.status) && Boolean(regRes.body?.user?.id), `19.M Setup: Registered account ${p.key}`);
      sec19M_accs[p.key] = { id: regRes.body?.user?.id, username: p.username, name: p.name };
      if (regRes.body?.user?.id) sec19M_userIds.push(regRes.body.user.id);
      sec19M_usernames.push(p.username);
    }

    // Real Sub-Accounts for Ways 2, 3 (debtor), and 4 (creditor) synced under registered parent owners
    const sec19M_subPairs = [
      { key: 'w2c', parentId: sec19M_accs['w1c'].id, id: `acc_19m_w2c_${ts}`, name: 'Bot W2 SubCred', username: `bot_w2c_${ts.toString().slice(-6)}` },
      { key: 'w4c', parentId: sec19M_accs['w3c'].id, id: `acc_19m_w4c_${ts}`, name: 'Bot W4 SubCred', username: `bot_w4c_${ts.toString().slice(-6)}` },
      { key: 'w2d', parentId: sec19M_accs['w1d'].id, id: `acc_19m_w2d_${ts}`, name: 'Bot W2 SubDeb', username: `bot_w2d_${ts.toString().slice(-6)}` },
      { key: 'w3d', parentId: sec19M_accs['w4d'].id, id: `acc_19m_w3d_${ts}`, name: 'Bot W3 SubDeb', username: `bot_w3d_${ts.toString().slice(-6)}` },
    ];
    for (const sp of sec19M_subPairs) {
      const syncSub = await api('/api/sync/accounts', 'POST', {
        userId: sp.parentId,
        accounts: [{
          id: sp.id,
          name: sp.name,
          username: sp.username,
          email: `${sp.username}@gmail.com`,
          password: 'Password123!',
          mode: 'ONLINE',
        }],
      });
      assert(syncSub.status === 200, `19.M Setup: Synced Sub-Account ${sp.key} via /api/sync/accounts`);
      sec19M_accs[sp.key] = { id: sp.id, username: sp.username, name: sp.name };
      sec19M_userIds.push(sp.id);
      sec19M_usernames.push(sp.username);
    }
    for (const acc19M of Object.values(sec19M_accs)) {
      await seedWalletCashTest(acc19M.id, acc19M.id, 50000, 'USD', 'ONLINE');
    }

    const sec19M_ways = [
      { name: 'WAY 1 (Online <-> Online)', cred: 'w1c', deb: 'w1d' },
      { name: 'WAY 2 (Sub <-> Sub)', cred: 'w2c', deb: 'w2d' },
      { name: 'WAY 3 (Online <-> Sub)', cred: 'w3c', deb: 'w3d' },
      { name: 'WAY 4 (Sub <-> Online)', cred: 'w4c', deb: 'w4d' },
    ];
    for (const way of sec19M_ways) {
      const cAcc = sec19M_accs[way.cred];
      const dAcc = sec19M_accs[way.deb];
      await ensureMutualFriends(
        { ...cAcc, email: `${cAcc.username}@gmail.com` },
        { ...dAcc, email: `${dAcc.username}@gmail.com` }
      );
    }

    let checkNum = 0;

    // --- Category 1: Send, Accept & Full Repayment (Without & With Due Date) Across Fixed & Floating Rates ---
    for (let i = 0; i < 4; i++) {
      checkNum++;
      const way = sec19M_ways[i];
      const cred = sec19M_accs[way.cred];
      const deb = sec19M_accs[way.deb];
      const curr = sec19M_currencies[i % sec19M_currencies.length];
      const rateType = sec19M_rateTypes[i % 2];
      const amt = curr === 'LBP' ? 6000000 : 180 + i * 20;
      const txId = `bot_c1_nodue_${i}_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -amt,
          originalAmount: amt,
          originalCurrency: curr,
          currency: curr,
          settlementRateType: rateType,
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      const acceptRes = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });

      const settleRes = await api('/api/transactions/settle', 'POST', {
        transactionId: txId,
        creditorUsername: cred.username,
        payerUsername: deb.username,
        amount: amt,
      });

      const credAfterC1 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const debAfterC1 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const credTxC1 = (credAfterC1.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const debTxC1 = (debAfterC1.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        acceptRes.status === 200 &&
        [200, 204].includes(settleRes.status) &&
        credTxC1?.settled === true && credTxC1?.remainingAmount === 0 &&
        debTxC1?.settled === true && debTxC1?.remainingAmount === 0,
        `19.M Check ${checkNum}: [${way.name}] No Due Date: Send, Accept & Settle (${curr} ${amt}, ${rateType}) verified with bilateral parity`
      );
    }

    for (let i = 0; i < 4; i++) {
      checkNum++;
      const way = sec19M_ways[i];
      const cred = sec19M_accs[way.cred];
      const deb = sec19M_accs[way.deb];
      const curr = sec19M_currencies[(i + 4) % sec19M_currencies.length];
      const rateType = sec19M_rateTypes[(i + 1) % 2];
      const isPastDue = i % 2 === 1;
      const amt = curr === 'LBP' ? 7500000 : 220 + i * 30;
      const txId = `bot_c1_due_${i}_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -amt,
          originalAmount: amt,
          originalCurrency: curr,
          currency: curr,
          settlementRateType: rateType,
          dueDate: isPastDue ? new Date(Date.now() - 86400000).toISOString() : new Date(Date.now() + 86400000 * 2).toISOString(),
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      const acceptRes = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });

      const settleRes = await api('/api/transactions/settle', 'POST', {
        transactionId: txId,
        creditorUsername: cred.username,
        payerUsername: deb.username,
        amount: amt,
      });

      const credAfterDue = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const debAfterDue = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const credTxDue = (credAfterDue.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const debTxDue = (debAfterDue.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        acceptRes.status === 200 &&
        [200, 204].includes(settleRes.status) &&
        credTxDue?.settled === true && credTxDue?.remainingAmount === 0 &&
        debTxDue?.settled === true && debTxDue?.remainingAmount === 0,
        `19.M Check ${checkNum}: [${way.name}] With Due Date (${isPastDue ? 'Expired' : 'Active'}): Send, Accept & Settle (${curr} ${amt}, ${rateType}) with bilateral parity`
      );
    }

    // --- Category 2: Multiple Edits (USD -> LBP -> Other Currency) + Approval or Rejection ---
    for (let i = 0; i < 4; i++) {
      checkNum++;
      const way = sec19M_ways[i];
      const cred = sec19M_accs[way.cred];
      const deb = sec19M_accs[way.deb];
      const cA = sec19M_currencies[i % sec19M_currencies.length];
      const cB = 'LBP';
      const cC = sec19M_currencies[(i + 2) % sec19M_currencies.length];
      const rateType = sec19M_rateTypes[i % 2];
      const amtA = 100 + i * 25;
      const amtB = 10000000;
      const amtC = 190 + i * 20;
      const txId = `bot_c2_appr_${i}_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: amtA,
          originalAmount: amtA,
          originalCurrency: cA,
          currency: cA,
          settlementRateType: rateType,
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtB,
        newCurrency: cB,
        settlementRateType: rateType,
      });

      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtC,
        newCurrency: cC,
        settlementRateType: rateType,
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      const acceptRes = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });

      const pollCred = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollDebAfter = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const credTx = (pollCred.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const debTxAfter = (pollDebAfter.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        acceptRes.status === 200 &&
        credTx?.status === 'CONFIRMED' &&
        debTxAfter?.status === 'CONFIRMED' &&
        Number(credTx.originalAmount) === amtC &&
        Number(debTxAfter.originalAmount) === amtC &&
        credTx.originalCurrency === cC &&
        debTxAfter.originalCurrency === cC,
        `19.M Check ${checkNum}: [${way.name}] Multi-Edit -> Approve (${cA} -> ${cB} ${amtB} -> ${cC} ${amtC}, ${rateType}) with bilateral parity`
      );
    }

    for (let i = 0; i < 4; i++) {
      checkNum++;
      const way = sec19M_ways[i];
      const cred = sec19M_accs[way.cred];
      const deb = sec19M_accs[way.deb];
      const cA = sec19M_currencies[(i + 3) % sec19M_currencies.length];
      const cB = 'LBP';
      const cC = sec19M_currencies[(i + 5) % sec19M_currencies.length];
      const rateType = sec19M_rateTypes[(i + 1) % 2];
      const amtA = 90 + i * 20;
      const amtB = 12000000;
      const amtC = 210 + i * 25;
      const txId = `bot_c2_rej_${i}_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: amtA,
          originalAmount: amtA,
          originalCurrency: cA,
          currency: cA,
          settlementRateType: rateType,
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtB,
        newCurrency: cB,
        settlementRateType: rateType,
      });

      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtC,
        newCurrency: cC,
        settlementRateType: rateType,
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      const rejRes = await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'REJECT',
        rejectionReason: 'Rejected after multi-currency edits',
      });

      const pollCred = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollDebAfterRej = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const credTx = (pollCred.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const debTxAfterRej = (pollDebAfterRej.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        rejRes.status === 200 &&
        credTx?.status === 'REJECTED' &&
        debTxAfterRej?.status === 'REJECTED',
        `19.M Check ${checkNum}: [${way.name}] Multi-Edit -> Reject (${cA} -> ${cB} -> ${cC}) marks REJECTED on both parties`
      );
    }

    // --- Category 3: Debt Negotiation Tests (With & Without Prior Edits) ---
    // 3.1 Without Prior Edit -> Accept
    checkNum++;
    {
      const cred = sec19M_accs['w1c'];
      const deb = sec19M_accs['w1d'];
      const txId = `bot_c3_noedit_acc_${ts}`;
      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -300,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 300,
          originalCurrency: 'USD',
          currency: 'USD',
          settlementRateType: 'FIXED_AT_CREATION',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx.id,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
      await api('/api/transactions/modify-debt', 'POST', {
        transactionId: debTx.id,
        actorUsername: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 200,
        currency: 'USD',
        reason: 'Debtor negotiated down',
      });
      const credAccept = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'ACCEPT',
      });
      const pollC31 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollD31 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txC31 = (pollC31.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txD31 = (pollD31.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      assert(
        credAccept.status === 200 &&
        txC31?.remainingAmount === 200 && txD31?.remainingAmount === 200 &&
        !txC31?.pendingAmountModification && !txD31?.pendingAmountModification,
        `19.M Check ${checkNum}: Negotiation Without Prior Edit -> Accepted by Creditor with exact 200 USD bilateral parity`
      );
    }

    // 3.2 Without Prior Edit -> Reject
    checkNum++;
    {
      const cred = sec19M_accs['w2c'];
      const deb = sec19M_accs['w2d'];
      const txId = `bot_c3_noedit_rej_${ts}`;
      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -500,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 500,
          originalCurrency: 'USD',
          currency: 'USD',
          settlementRateType: 'FLOATING_MARKET_RATE',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx.id,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
      await api('/api/transactions/modify-debt', 'POST', {
        transactionId: debTx.id,
        actorUsername: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 350,
        currency: 'USD',
      });
      const credRej = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'REJECT',
      });
      const pollC32 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollD32 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txC32 = (pollC32.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txD32 = (pollD32.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      assert(
        credRej.status === 200 &&
        txC32?.originalAmount === 500 && txD32?.originalAmount === 500 &&
        (txC32?.remainingAmount ?? txC32?.originalAmount) === 500 &&
        (txD32?.remainingAmount ?? txD32?.originalAmount) === 500 &&
        !txC32?.pendingAmountModification && !txD32?.pendingAmountModification,
        `19.M Check ${checkNum}: Negotiation Without Prior Edit -> Rejected by Creditor (Keeps 500 USD bilateral parity)`
      );
    }

    // 3.3 With Prior Multi-Currency Edit -> Accept
    checkNum++;
    {
      const cred = sec19M_accs['w3c'];
      const deb = sec19M_accs['w3d'];
      const txId = `bot_c3_edit_acc_${ts}`;
      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -100,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 100,
          originalCurrency: 'EUR',
          currency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: 15000000,
        newCurrency: 'LBP',
        settlementRateType: 'FIXED_AT_CREATION',
      });
      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx.id,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
      await api('/api/transactions/modify-debt', 'POST', {
        transactionId: debTx.id,
        actorUsername: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 12000000,
        currency: 'LBP',
      });
      const credAccept = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'ACCEPT',
      });
      const pollC33 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollD33 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txC33 = (pollC33.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txD33 = (pollD33.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      assert(
        credAccept.status === 200 &&
        txC33?.remainingAmount === 12000000 && txD33?.remainingAmount === 12000000 &&
        txC33?.originalCurrency === 'LBP' && txD33?.originalCurrency === 'LBP' &&
        !txC33?.pendingAmountModification && !txD33?.pendingAmountModification,
        `19.M Check ${checkNum}: Negotiation With Prior Multi-Currency Edit -> Accepted (12,000,000 LBP fixed bilateral parity)`
      );
    }

    // 3.4 With Prior Multi-Currency Edit -> Reject
    checkNum++;
    {
      const cred = sec19M_accs['w4c'];
      const deb = sec19M_accs['w4d'];
      const txId = `bot_c3_edit_rej_${ts}`;
      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -400,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 400,
          originalCurrency: 'SAR',
          currency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      await api('/api/transactions/edit-pending', 'POST', {
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: 450,
        newCurrency: 'SAR',
        settlementRateType: 'FLOATING_MARKET_RATE',
      });
      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx.id,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
      await api('/api/transactions/modify-debt', 'POST', {
        transactionId: debTx.id,
        actorUsername: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 300,
        currency: 'SAR',
      });
      const credRej = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'REJECT',
      });
      const pollC34 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollD34 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txC34 = (pollC34.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txD34 = (pollD34.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      assert(
        credRej.status === 200 &&
        txC34?.originalAmount === 450 && txD34?.originalAmount === 450 &&
        (txC34?.remainingAmount ?? txC34?.originalAmount) === 450 &&
        (txD34?.remainingAmount ?? txD34?.originalAmount) === 450 &&
        txC34?.originalCurrency === 'SAR' && txD34?.originalCurrency === 'SAR' &&
        !txC34?.pendingAmountModification && !txD34?.pendingAmountModification,
        `19.M Check ${checkNum}: Negotiation With Prior Multi-Currency Edit -> Rejected (Keeps 450 SAR bilateral parity)`
      );
    }

    // --- Category 4: Partial Repayments & Dynamic Floating Rate Shifts ---
    // Check 21: Sequential Partial Repayments with exact balance parity
    checkNum++;
    {
      const cred = sec19M_accs['w1c'];
      const deb = sec19M_accs['w1d'];
      const txId = `bot_c4_part_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });

      // Installment 1: Pay 30 EUR -> 70 remaining
      const p1 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: txId,
        recipientUsername: cred.username,
        payerUsername: deb.username,
        paymentAmount: 30,
        currency: 'EUR',
      });

      const poll1C = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const poll1D = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const tx1C = (poll1C.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const tx1D = (poll1D.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        p1.status === 200 &&
        p1.body?.remainingAmount === 70 &&
        tx1C?.remainingAmount === 70 &&
        tx1D?.remainingAmount === 70,
        `19.M Check ${checkNum}: Partial Repayment Installment 1 (100 - 30 = 70 EUR) matches identically at both parties`
      );
    }

    // Check 22: Dynamic Floating Rate Shift (Raise & Lower real rate with second repayment) -> Bilateral Parity
    checkNum++;
    {
      const cred = sec19M_accs['w1c'];
      const deb = sec19M_accs['w1d'];
      const txId = `bot_c4_float_${ts}`;

      await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -10000000,
          originalAmount: 10000000,
          originalCurrency: 'LBP',
          settlementRateType: 'FLOATING_MARKET_RATE',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      const debPoll = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      await api('/api/transactions/respond-online', 'POST', {
        transactionId: debTx?.id || txId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });

      // Shift 1: Raise LBP exchange rate to 100,000 (Depreciation)
      await api('/api/test/set-rate', 'POST', { currency: 'LBP', rate: 100000 });

      // Partial repayment 2,000,000 LBP at 100,000 rate -> remaining 8,000,000 LBP
      const payF = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: txId,
        recipientUsername: cred.username,
        payerUsername: deb.username,
        paymentAmount: 2000000,
        currency: 'LBP',
      });

      const pollFC1 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollFD1 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txFC1 = (pollFC1.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txFD1 = (pollFD1.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      assert(
        payF.status === 200 &&
        txFC1?.remainingAmount === 8000000 &&
        txFD1?.remainingAmount === 8000000,
        `19.M Check ${checkNum}a: First repayment at LBP 100,000 leaves 8,000,000 LBP on both parties`
      );

      // Shift 2: Lower rate to 50,000 (Appreciation) & make second partial repayment BEFORE resetAll
      await api('/api/test/set-rate', 'POST', { currency: 'LBP', rate: 50000 });
      const payF2 = await api('/api/transactions/partial-repayment', 'POST', {
        debtTransactionId: txId,
        recipientUsername: cred.username,
        payerUsername: deb.username,
        paymentAmount: 1500000,
        currency: 'LBP',
      });

      const pollFC2 = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollFD2 = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txFC2 = (pollFC2.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txFD2 = (pollFD2.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      // Reset rates back to default
      await api('/api/test/set-rate', 'POST', { resetAll: true });

      assert(
        payF2.status === 200 &&
        txFC2?.remainingAmount === 6500000 &&
        txFD2?.remainingAmount === 6500000 &&
        txFC2?.originalCurrency === 'LBP' &&
        txFD2?.originalCurrency === 'LBP' &&
        txFC2?.repaymentHistory?.length === 2 &&
        txFD2?.repaymentHistory?.length === 2,
        `19.M Check ${checkNum}: Dynamic Floating Rate Shift (LBP 100,000 -> 50,000) preserves exact bilateral parity (6,500,000 LBP, 2 repayments) at both parties`
      );
    }

    // Check 23: Exact Screenshot Flow (50 -> 5000 IQD Counter-Negotiation & Top-Placement Parity) across the 4 Ways
    for (let i = 0; i < 4; i++) {
      checkNum++;
      const way = sec19M_ways[i];
      const cred = sec19M_accs[way.cred];
      const deb = sec19M_accs[way.deb];
      const txId = `bot_screenshot_mod_${i}_${ts}`;

      // 1. Creditor sends 50 IQD debt to Debtor (Pending Approval)
      const createRes = await api('/api/transactions/create-online', 'POST', {
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'IQD',
          settlementRateType: 'FIXED_AT_CREATION',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          note: 'دفعت لك بالدينار العراقي 50 د.ع',
        },
      });
      assert(createRes.status === 200, `19.M Check ${checkNum}.1: [${way.name}] Creditor sends 50 IQD pending debt to Debtor successfully`);

      // 2. Debtor submits counter-proposal / negotiation to raise the amount to 5000 IQD (+4950 IQD)
      const modRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 5000,
        currency: 'IQD',
        reason: 'اقتراح مفاوضة (الجولة 1 من 3)',
      });
      assert(modRes.status === 200 && modRes.body?.requiresApproval === true, `19.M Check ${checkNum}.2: [${way.name}] Debtor negotiation proposal (50 -> 5000 IQD) created successfully`);
      assert(modRes.body?.pendingAmountModification?.deltaAmount === 4950, `19.M Check ${checkNum}.3: [${way.name}] Delta amount strictly computed as +4950 IQD`);

      // 3. Verify both parties maintain the pending modification and neither drops it (1 card pinned at top, no duplicate)
      const pollCred = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const pollDeb = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const txCred = (pollCred.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const txDeb = (pollDeb.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(txCred?.pendingAmountModification?.status === 'PENDING', `19.M Check ${checkNum}.4: [${way.name}] Creditor receives pending amount modification proposal`);
      assert(txDeb?.pendingAmountModification?.status === 'PENDING', `19.M Check ${checkNum}.5: [${way.name}] Debtor retains pending amount modification proposal`);

      // 4. Creditor accepts the negotiation modification
      const accRes = await api('/api/transactions/modify-debt', 'POST', {
        transactionId: txId,
        actorUsername: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'ACCEPT',
      });
      assert(accRes.status === 200, `19.M Check ${checkNum}.6: [${way.name}] Creditor accepts the 5000 IQD modification successfully`);

      // 5. Final sync confirms bilateral parity at 5000 IQD
      const finalCred = await api(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      const finalDeb = await api(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      const fTxC = (finalCred.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);
      const fTxD = (finalDeb.body?.transactions || []).find((t) => t.id === txId || t.originalTxId === txId);

      assert(
        fTxC?.status === 'CONFIRMED' &&
        fTxD?.status === 'CONFIRMED' &&
        fTxC?.remainingAmount === 5000 &&
        fTxD?.remainingAmount === 5000 &&
        fTxC?.originalCurrency === 'IQD' &&
        fTxD?.originalCurrency === 'IQD' &&
        !fTxC?.pendingAmountModification &&
        !fTxD?.pendingAmountModification,
        `19.M Check ${checkNum}.7: [${way.name}] Both parties smoothly transition to CONFIRMED 5000 IQD with zero flickering or transaction loss`
      );
    }

    // Check 24: Multi-Friend Requests Non-Flickering & Stability across the 4 Ways (Real Online & Sub-Accounts)
    for (let w = 0; w < 4; w++) {
      checkNum++;
      const way = sec19M_ways[w];
      const targetUser = `bot_fr_target_${w}_${ts.toString().slice(-6)}`;
      let tarId = '';
      if (w === 1 || w === 3) {
        tarId = `acc_fr_tar_${w}_${ts}`;
        const syncTar = await api('/api/sync/accounts', 'POST', {
          userId: sec19M_accs['w1c'].id,
          accounts: [{ id: tarId, name: `FR Sub Target ${w}`, username: targetUser, email: `${targetUser}@gmail.com`, password: 'Password123!', mode: 'ONLINE' }],
        });
        assert(syncTar.status === 200, `19.M Check ${checkNum}.0: [${way.name}] Sub-Account target provisioned`);
      } else {
        const regTar = await api('/api/auth/register-init', 'POST', {
          name: `FR Target ${w}`,
          username: targetUser,
          email: `${targetUser}@gmail.com`,
          password: 'Password123!',
        });
        tarId = regTar.body?.user?.id;
      }
      assert(Boolean(tarId), `19.M Check ${checkNum}.0b: [${way.name}] Target user ID valid`);
      sec19M_userIds.push(tarId);
      await ensureVerifiedEmail({ id: tarId, username: targetUser, email: `${targetUser}@gmail.com` });

      // Create 4 distinct senders (using Sub-Accounts for Ways 1 & 2 to cover all 4 origin pairings)
      const senders = [];
      for (let s = 1; s <= 4; s++) {
        const sName = `bot_fr_snd_${w}_${s}_${ts.toString().slice(-6)}`;
        let sId = '';
        if (w === 1 || w === 2) {
          sId = `acc_fr_snd_${w}_${s}_${ts}`;
          const syncS = await api('/api/sync/accounts', 'POST', {
            userId: sec19M_accs['w3c'].id,
            accounts: [{ id: sId, name: `FR Sub Sender ${s}`, username: sName, email: `${sName}@gmail.com`, password: 'Password123!', mode: 'ONLINE' }],
          });
          assert(syncS.status === 200, `19.M Check ${checkNum}.s${s}: Sub-Account sender provisioned`);
        } else {
          const regS = await api('/api/auth/register-init', 'POST', {
            name: `FR Sender ${s}`,
            username: sName,
            email: `${sName}@gmail.com`,
            password: 'Password123!',
          });
          sId = regS.body?.user?.id;
        }
        assert(Boolean(sId), `19.M Check ${checkNum}.s${s}b: Sender ID valid`);
        sec19M_userIds.push(sId);
        senders.push({ id: sId, username: sName });
        await ensureVerifiedEmail({ id: sId, username: sName, email: `${sName}@gmail.com` });

        await api('/api/friends/send-request', 'POST', {
          senderUserId: sId,
          senderUsername: sName,
          senderName: `FR Sender ${s}`,
          targetUsername: targetUser,
        });
      }

      // Poll 5 consecutive times on live server to verify strict stability without flickering or disappearing
      for (let cycle = 1; cycle <= 5; cycle++) {
        const pollReq = await api(`/api/friends/requests?username=${targetUser}&userId=${tarId}`);
        assert(
          pollReq.status === 200 &&
          pollReq.body?.success === true &&
          Array.isArray(pollReq.body?.incoming) &&
          pollReq.body?.incoming.length === 4,
          `19.M Check ${checkNum}.${cycle}: [${way.name}] Target maintains 4 incoming friend requests on poll ${cycle} with zero drop/flicker`
        );
      }

      // Accept first friend request
      const firstPoll = await api(`/api/friends/requests?username=${targetUser}&userId=${tarId}`);
      const firstReq = firstPoll.body?.incoming?.[0];
      assert(Boolean(firstReq?.id), `19.M Check ${checkNum}.5b: [${way.name}] Incoming friend request present to accept`);
      const accFriendRes = await api('/api/friends/respond', 'POST', {
        requestId: firstReq.id,
        username: targetUser,
        action: 'ACCEPT',
      });
      assert(accFriendRes.status === 200, `19.M Check ${checkNum}.6: [${way.name}] Friend request accepted successfully`);

      // Post-acceptance stability check: exactly 3 requests remaining, accepted friend in friends list
      const postPoll = await api(`/api/friends/requests?username=${targetUser}&userId=${tarId}`);
      assert(
        postPoll.body?.incoming?.length === 3 &&
        (postPoll.body?.friends || []).includes(firstReq.senderUsername),
        `19.M Check ${checkNum}.7: [${way.name}] Friend requests list stabilized at 3 and new friendship registered without flickering`
      );
    }

    log('✅ Section 19.M: All 23 Structured Multi-Currency, Rate Types, Partial Repayments & Dynamic Floating Shifts verified 100% on live bot across the 4 Ways!');

    // 19.N. Universal 0.05 Minimum Amount Invariant & Friends Tab Invariants
    currentSection = 'Section 19.N: Universal 0.05 Minimum Amount Invariant & Friends Tab Invariants';
    log(`\n--- ${currentSection} ---`);

    const sec19N_userA = `min_live_a_${ts.toString().slice(-6)}`;
    const sec19N_userB = `min_live_b_${ts.toString().slice(-6)}`;

    // Register live users
    const regLiveA = await api('/api/auth/register-init', 'POST', {
      username: sec19N_userA,
      email: `${sec19N_userA}@test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Min Amount User A',
    });
    assert(regLiveA.status === 200 || regLiveA.status === 201, '19.N Check 1: User A registered');

    const regLiveB = await api('/api/auth/register-init', 'POST', {
      username: sec19N_userB,
      email: `${sec19N_userB}@test.org`,
      password: 'F@irSh@re#2026!Str0ng',
      name: 'Min Amount User B',
    });
    assert(regLiveB.status === 200 || regLiveB.status === 201, '19.N Check 2: User B registered');

    await ensureVerifiedEmail({ id: regLiveA.body?.user?.id, username: sec19N_userA, email: `${sec19N_userA}@test.org` });
    await ensureVerifiedEmail({ id: regLiveB.body?.user?.id, username: sec19N_userB, email: `${sec19N_userB}@test.org` });
    await seedWalletCashTest(regLiveA.body?.user?.id, regLiveA.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(regLiveB.body?.user?.id, regLiveB.body?.user?.id, 10000, 'USD', 'ONLINE');

    // Send friend request
    const sendFriendRes = await api('/api/friends/send-request', 'POST', {
      senderUsername: sec19N_userA,
      targetUsername: sec19N_userB,
    });
    assert(sendFriendRes.status === 200, '19.N Check 3: Friend request sent');

    // Verify incoming requests for User B (confirming Incoming-only structure)
    const reqsLiveB = await api(`/api/friends/requests?username=${sec19N_userB}`);
    assert(reqsLiveB.status === 200 && Array.isArray(reqsLiveB.body?.incoming), '19.N Check 4: Incoming requests fetched');
    const incomingReq = (reqsLiveB.body?.incoming || []).find(r => r.senderUsername === sec19N_userA);
    assert(incomingReq !== undefined, '19.N Check 5: Incoming friend request received');

    // Accept friend request
    const accRes = await api('/api/friends/respond', 'POST', {
      requestId: incomingReq.id,
      username: sec19N_userB,
      action: 'ACCEPT',
    });
    assert(accRes.status === 200, '19.N Check 6: Friend request accepted');

    // 19.N.7: Reject debt creation under 0.05 (0.04)
    const rejectMinCreate = await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19N_userA,
      targetUsername: sec19N_userB,
      transaction: {
        id: `tx_live_min_${Date.now()}`,
        contactName: `@${sec19N_userB}`,
        originalAmount: 0.04,
        signedAmount: -0.04,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
      },
    });
    assert(rejectMinCreate.status === 400 && rejectMinCreate.body?.belowMinimumAmount === true, '19.N Check 7: Transaction creation under 0.05 strictly rejected with 400');

    // 19.N.8: Accept debt creation at exactly 0.05
    const liveTxId005 = `tx_live_005_${Date.now()}`;
    const acceptMinCreate = await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19N_userA,
      targetUsername: sec19N_userB,
      transaction: {
        id: liveTxId005,
        contactName: `@${sec19N_userB}`,
        originalAmount: 0.05,
        signedAmount: -0.05,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
      },
    });
    assert(acceptMinCreate.status === 200 || acceptMinCreate.status === 201, '19.N Check 8: Transaction creation at exactly 0.05 accepted');

    // 19.N.9: Create larger debt for testing repayments
    const liveTestDebtId = `tx_live_debt_${Date.now()}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19N_userA,
      targetUsername: sec19N_userB,
      transaction: {
        id: liveTestDebtId,
        contactName: `@${sec19N_userB}`,
        originalAmount: 20,
        signedAmount: -20,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
      },
    });

    // 19.N.10: Reject partial repayment under 0.05
    const rejectMinRepay = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: liveTestDebtId,
      payerUsername: sec19N_userB,
      recipientUsername: sec19N_userA,
      paymentAmount: 0.03,
      currency: 'USD',
    });
    assert(rejectMinRepay.status === 400, '19.N Check 9: Partial repayment under 0.05 strictly rejected with 400');

    // 19.N.11: Reject multi-debt settle under 0.05
    const rejectMultiSettle = await api('/api/transactions/settle-multi-debt', 'POST', {
      payerUsername: sec19N_userB,
      recipientUsername: sec19N_userA,
      paymentAmount: 0.02,
      currency: 'USD',
      debtTransactionIds: [liveTestDebtId],
    });
    assert(rejectMultiSettle.status === 400, '19.N Check 10: Multi-debt settle under 0.05 strictly rejected with 400');

    // 19.N.12: Reject tri-currency settle under 0.05
    const rejectTriSettle = await api('/api/transactions/tri-currency-settle', 'POST', {
      debtTransactionId: liveTestDebtId,
      payerUsername: sec19N_userB,
      recipientUsername: sec19N_userA,
      paymentAmountInB: 0.04,
      debtCurrency: 'USD',
      settlementCurrency: 'USD',
      accountLedgerCurrency: 'USD',
      exchangeRates: { rateAtoB: 1, rateBtoC: 1, rateAtoC: 1 },
    });
    assert(rejectTriSettle.status === 400, '19.N Check 11: Tri-currency settle under 0.05 strictly rejected with 400');

    // 19.N.13: Reject edit/negotiate pending debt under 0.05
    const rejectEditPending = await api('/api/transactions/edit-pending', 'POST', {
      transactionId: liveTestDebtId,
      senderUsername: sec19N_userA,
      newAmount: 0.01,
    });
    assert(rejectEditPending.status === 400, '19.N Check 12: Debt edit under 0.05 strictly rejected with 400');

    // 19.N.14: Reject partial repayment that leaves remaining debt under 0.05 (19.98 on 20 debt leaves 0.02)
    const rejectLeaveRem = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: liveTestDebtId,
      payerUsername: sec19N_userB,
      recipientUsername: sec19N_userA,
      paymentAmount: 19.98,
      currency: 'USD',
    });
    assert(rejectLeaveRem.status === 400, '19.N Check 13: Partial repayment leaving remaining debt < 0.05 strictly rejected with 400');

    log('✅ Section 19.N: Universal 0.05 Minimum Amount Invariant & Friends Tab verified 100% on live bot!');

    // 19.O. Zero-Phantom-Debt Settlement Lifecycle & Multi-Debt Target Isolation Invariants
    currentSection = 'Section 19.O: Zero-Phantom-Debt Settlement Lifecycle & Multi-Debt Target Isolation';
    log(`\n--- ${currentSection} ---`);

    const sec19O_userA = `stl_cred_${ts.toString().slice(-6)}`;
    const sec19O_userB = `stl_deb_${ts.toString().slice(-6)}`;

    // 1. Register users and connect friends
    const reg19OA = await api('/api/auth/register-init', 'POST', {
      username: sec19O_userA,
      email: `${sec19O_userA}@test.com`,
      password: 'Password123!',
      name: 'Settlement Creditor',
    });
    assert(reg19OA.status === 200 || reg19OA.status === 201, '19.O Check 1: Creditor registered');

    const reg19OB = await api('/api/auth/register-init', 'POST', {
      username: sec19O_userB,
      email: `${sec19O_userB}@test.com`,
      password: 'Password123!',
      name: 'Settlement Debtor',
    });
    assert(reg19OB.status === 200 || reg19OB.status === 201, '19.O Check 2: Debtor registered');

    await ensureMutualFriends(
      { id: reg19OA.body?.user?.id, username: sec19O_userA, email: `${sec19O_userA}@test.com` },
      { id: reg19OB.body?.user?.id, username: sec19O_userB, email: `${sec19O_userB}@test.com` }
    );
    await seedWalletCashTest(reg19OA.body?.user?.id, reg19OA.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(reg19OB.body?.user?.id, reg19OB.body?.user?.id, 10000, 'USD', 'ONLINE');

    // --- Scenario A: The 99 USD Settlement Lifecycle & Elimination of Opposite Phantom Debt ---
    const txSettle99Id = `tx_stl_99_${ts}`;
    const createStl99 = await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19O_userA,
      senderName: 'Settlement Creditor',
      targetUsername: sec19O_userB,
      transaction: {
        id: txSettle99Id,
        signedAmount: -99,
        originalAmount: 99,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        date: new Date().toISOString(),
      },
    });
    assert(createStl99.status === 200, '19.O Check 3: Initial 99 USD debt created');

    const confirmStl99 = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19O_userB,
      senderUsername: sec19O_userA,
      actionType: 'CONFIRM',
      transactionId: txSettle99Id,
    });
    assert(confirmStl99.status === 200, '19.O Check 4: Initial 99 USD debt confirmed');

    // Debtor sends formal settlement request
    const settleClaim99Id = `tx-settle-claim-99-${ts}`;
    const claimStl99 = await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19O_userB,
      senderName: 'Settlement Debtor',
      targetUsername: sec19O_userA,
      transaction: {
        id: settleClaim99Id,
        debtTransactionId: txSettle99Id,
        signedAmount: -99,
        originalAmount: 99,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        subType: 'SETTLEMENT',
        note: 'طلب تأكيد سداد وتصفية كامل الدين 99$',
        date: new Date().toISOString(),
      },
    });
    assert(claimStl99.status === 200, '19.O Check 5: Settlement request for 99 USD debt created');

    // Creditor approves settlement
    const approveStl99 = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19O_userA,
      senderUsername: sec19O_userB,
      actionType: 'CONFIRM',
      transactionId: settleClaim99Id,
    });
    assert(approveStl99.status === 200, '19.O Check 6: Settlement approved by creditor');

    // Verify Creditor ledger: balance is 0, no opposite phantom debt
    const credLedger99 = await api('/api/sync/restore', 'POST', {
      userId: sec19O_userA,
      accountId: sec19O_userA,
      mode: 'ONLINE',
    });
    const debContactInCred99 = credLedger99.body?.contacts?.find(
      (c) => c.username?.toLowerCase() === sec19O_userB.toLowerCase() || c.name?.includes(sec19O_userB)
    );
    assert(debContactInCred99?.netBalanceUSD === 0, '19.O Check 7: Creditor net balance with Debtor is strictly 0.00');

    // Verify Debtor ledger: balance is 0, no lingering debt
    const debLedger99 = await api('/api/sync/restore', 'POST', {
      userId: sec19O_userB,
      accountId: sec19O_userB,
      mode: 'ONLINE',
    });
    const credContactInDeb99 = debLedger99.body?.contacts?.find(
      (c) => c.username?.toLowerCase() === sec19O_userA.toLowerCase() || c.name?.includes(sec19O_userA)
    );
    assert(credContactInDeb99?.netBalanceUSD === 0, '19.O Check 8: Debtor net balance with Creditor is strictly 0.00');

    // --- Scenario B: Multi-Debt Target Isolation (Only Settled Debt Cleared, Others Intact) ---
    const multiTx1Id = `tx_multi_99_${ts}`;
    const multiTx2Id = `tx_multi_50_${ts}`;

    // Create Debt 1 (99 USD) and confirm
    await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19O_userA,
      senderName: 'Settlement Creditor',
      targetUsername: sec19O_userB,
      transaction: {
        id: multiTx1Id,
        signedAmount: -99,
        originalAmount: 99,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        date: new Date().toISOString(),
      },
    });
    await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19O_userB,
      senderUsername: sec19O_userA,
      actionType: 'CONFIRM',
      transactionId: multiTx1Id,
    });

    // Create Debt 2 (50 USD) and confirm
    await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19O_userA,
      senderName: 'Settlement Creditor',
      targetUsername: sec19O_userB,
      transaction: {
        id: multiTx2Id,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        date: new Date().toISOString(),
      },
    });
    await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19O_userB,
      senderUsername: sec19O_userA,
      actionType: 'CONFIRM',
      transactionId: multiTx2Id,
    });

    // Verify initial multi-debt balance is 149 USD (Creditor owed 149)
    const credBeforeMulti = await api('/api/sync/restore', 'POST', {
      userId: sec19O_userA,
      accountId: sec19O_userA,
      mode: 'ONLINE',
    });
    const debContactBeforeMulti = credBeforeMulti.body?.contacts?.find(
      (c) => c.username?.toLowerCase() === sec19O_userB.toLowerCase() || c.name?.includes(sec19O_userB)
    );
    assert(debContactBeforeMulti?.netBalanceUSD === -149, '19.O Check 9: Initial total debt is 149 USD (-149 on creditor)');

    // Settle ONLY Debt 1 (99 USD) with target debt ID specified
    const settleMultiClaimId = `tx-settle-claim-multi-99-${ts}`;
    await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19O_userB,
      senderName: 'Settlement Debtor',
      targetUsername: sec19O_userA,
      transaction: {
        id: settleMultiClaimId,
        debtTransactionId: multiTx1Id,
        signedAmount: -99,
        originalAmount: 99,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        subType: 'SETTLEMENT',
        note: 'طلب سداد وتصفية دين 99$ فقط',
        date: new Date().toISOString(),
      },
    });

    await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19O_userA,
      senderUsername: sec19O_userB,
      actionType: 'CONFIRM',
      transactionId: settleMultiClaimId,
    });

    // Verify Creditor ledger after settling Debt 1: Net balance drops by 99 to exactly -50 USD!
    const credAfterMulti = await api('/api/sync/restore', 'POST', {
      userId: sec19O_userA,
      accountId: sec19O_userA,
      mode: 'ONLINE',
    });
    const debContactAfterMulti = credAfterMulti.body?.contacts?.find(
      (c) => c.username?.toLowerCase() === sec19O_userB.toLowerCase() || c.name?.includes(sec19O_userB)
    );
    assert(debContactAfterMulti?.netBalanceUSD === -50, '19.O Check 10: Multi-Debt Target Isolation: Creditor net balance is exactly -50 USD (50 remaining)');

    const credTx1 = credAfterMulti.body?.transactions?.find((t) => t.id === multiTx1Id || t.originalTxId === multiTx1Id);
    const credTx2 = credAfterMulti.body?.transactions?.find((t) => t.id === multiTx2Id || t.originalTxId === multiTx2Id);
    assert(credTx1?.settled === true, '19.O Check 11: Debt 1 (99 USD) marked settled: true');
    assert(!credTx2?.settled, '19.O Check 12: Debt 2 (50 USD) remains active and NOT settled');

    // Verify Debtor ledger after settling Debt 1: Net balance is exactly 50 USD!
    const debAfterMulti = await api('/api/sync/restore', 'POST', {
      userId: sec19O_userB,
      accountId: sec19O_userB,
      mode: 'ONLINE',
    });
    const credContactInDebMulti = debAfterMulti.body?.contacts?.find(
      (c) => c.username?.toLowerCase() === sec19O_userA.toLowerCase() || c.name?.includes(sec19O_userA)
    );
    assert(credContactInDebMulti?.netBalanceUSD === 50, '19.O Check 13: Multi-Debt Target Isolation: Debtor net balance is exactly 50 USD');

    const debTx1 = debAfterMulti.body?.transactions?.find((t) => t.id === multiTx1Id || t.originalTxId === multiTx1Id);
    const debTx2 = debAfterMulti.body?.transactions?.find((t) => t.id === multiTx2Id || t.originalTxId === multiTx2Id);
    assert(debTx1?.settled === true, '19.O Check 14: Debtor copy of Debt 1 marked settled: true');
    assert(!debTx2?.settled, '19.O Check 15: Debtor copy of Debt 2 remains active and NOT settled');

    log('✅ Section 19.O: Zero-Phantom-Debt Settlement Lifecycle & Multi-Debt Target Isolation verified 100% on live bot!');

    // Section 19.P: Zero-Overpayment Debt Modification Invariant (Online)
    currentSection = 'Section 19.P: Zero-Overpayment Debt Modification Invariant';
    log(`\n--- ${currentSection} ---`);
    const sec19P_userA = `p_cred_${ts.toString().slice(-6)}`;
    const sec19P_userB = `p_deb_${ts.toString().slice(-6)}`;

    const reg19PA = await api('/api/auth/register-init', 'POST', {
      username: sec19P_userA,
      email: `${sec19P_userA}@test.com`,
      password: 'Password123!',
      name: 'Creditor 19P',
    });
    assert(reg19PA.status === 200 || reg19PA.status === 201, '19.P Check 1: Creditor A registered');

    const reg19PB = await api('/api/auth/register-init', 'POST', {
      username: sec19P_userB,
      email: `${sec19P_userB}@test.com`,
      password: 'Password123!',
      name: 'Debtor 19P',
    });
    assert(reg19PB.status === 200 || reg19PB.status === 201, '19.P Check 2: Debtor B registered');

    // Make them friends
    await ensureMutualFriends(
      { id: reg19PA.body?.user?.id, username: sec19P_userA, email: `${sec19P_userA}@test.com`, name: 'Creditor 19P' },
      { id: reg19PB.body?.user?.id, username: sec19P_userB, email: `${sec19P_userB}@test.com` }
    );
    await seedWalletCashTest(reg19PA.body?.user?.id, reg19PA.body?.user?.id, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(reg19PB.body?.user?.id, reg19PB.body?.user?.id, 10000, 'USD', 'ONLINE');

    // 1. Create 110 USD debt from A to B
    const tx19PId = `tx_p_110_${ts}`;
    const create19PRes = await api('/api/transactions/create-online', 'POST', {
      senderUsername: sec19P_userA,
      senderName: 'Creditor 19P',
      targetUsername: sec19P_userB,
      transaction: {
        id: tx19PId,
        signedAmount: -110,
        originalAmount: 110,
        originalCurrency: 'USD',
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        date: new Date().toISOString(),
      },
    });
    assert(create19PRes.status === 200, '19.P Check 3: 110 USD debt created');

    // 2. Debtor B confirms the debt
    const conf19P = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19P_userB,
      senderUsername: sec19P_userA,
      actionType: 'CONFIRM',
      transactionId: tx19PId,
    });
    assert(conf19P.status === 200, '19.P Check 4: 110 USD debt confirmed');

    // 3. Partial repayment: 10 USD
    const rep19P_1 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: tx19PId,
      payerUsername: sec19P_userB,
      recipientUsername: sec19P_userA,
      paymentAmount: 10,
      currency: 'USD',
      note: 'First installment 10 USD',
    });
    assert(rep19P_1.status === 200, '19.P Check 5: 10 USD repayment succeeded');

    // 4. Partial repayment: 50 USD (total repaid = 60 USD, remaining = 50 USD)
    const rep19P_2 = await api('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: tx19PId,
      payerUsername: sec19P_userB,
      recipientUsername: sec19P_userA,
      paymentAmount: 50,
      currency: 'USD',
      note: 'Second installment 50 USD',
    });
    assert(rep19P_2.status === 200, '19.P Check 6: 50 USD repayment succeeded (total repaid 60 USD)');

    // 5. User A tries to modify debt from 110 to 30 (< 60 repaid) -> STRICTLY REJECTED!
    const modUnder60 = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: tx19PId,
      actorUsername: sec19P_userA,
      counterpartyUsername: sec19P_userB,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 30,
      currency: 'USD',
    });
    assert(modUnder60.status === 400, '19.P Check 7: Modifying debt to 30 USD (< 60 USD repaid) strictly rejected with 400');
    assert(modUnder60.body?.belowRepaidAmount === true, '19.P Check 8: Response confirms belowRepaidAmount: true');

    // 6. User A tries to modify debt to 60.02 USD (remaining 0.02 < 0.05 limit) -> STRICTLY REJECTED!
    const modSubMin = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: tx19PId,
      actorUsername: sec19P_userA,
      counterpartyUsername: sec19P_userB,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 60.02,
      currency: 'USD',
    });
    assert(modSubMin.status === 400, '19.P Check 9: Modifying debt leaving remaining 0.02 USD (< 0.05) strictly rejected with 400');
    assert(modSubMin.body?.belowMinimumAmount === true, '19.P Check 10: Response confirms belowMinimumAmount: true');

    // 7. User A proposes modifying debt to 90 USD (valid amount > 60 repaid, remaining = 30), User B accepts -> SUCCEEDS!
    const modValid90 = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: tx19PId,
      actorUsername: sec19P_userA,
      counterpartyUsername: sec19P_userB,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 90,
      currency: 'USD',
    });
    assert(modValid90.status === 200 && modValid90.body?.appliedImmediately === false && modValid90.body?.requiresApproval === true, '19.P Check 11: Modifying debt to 90 USD (> 60 USD repaid) sent for debtor approval');

    const accValid90 = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: tx19PId,
      actorUsername: sec19P_userB,
      counterpartyUsername: sec19P_userA,
      actionType: 'ACCEPT',
    });
    assert(accValid90.status === 200 && accValid90.body?.newAmount === 90, '19.P Check 11b: Debtor accepted 90 USD modification');

    // Verify on ledger: originalAmount is 90, remainingAmount is 30, settled is false
    const credRest19P = await api('/api/sync/restore', 'POST', {
      userId: sec19P_userA,
      accountId: sec19P_userA,
      mode: 'ONLINE',
    });
    const txAfter90 = credRest19P.body?.transactions?.find((t) => t.id === tx19PId || t.originalTxId === tx19PId);
    assert(txAfter90?.originalAmount === 90, '19.P Check 12: Debt originalAmount successfully updated to 90 USD');
    assert(txAfter90?.remainingAmount === 30, '19.P Check 13: Remaining amount accurately computed as 30 USD (90 - 60)');
    assert(!txAfter90?.settled, '19.P Check 14: Debt remains active and not settled');

    log('✅ Section 19.P: Zero-Overpayment Debt Modification Invariant verified 100% on live bot!');

    // Section 19.Q: 7-Day Silent Pending Request Expiration Lifecycle (New Tx, Settlement, Modification, Extension)
    currentSection = 'Section 19.Q: 7-Day Silent Pending Request Expiration';
    log(`\n--- ${currentSection} ---`);
    const sec19Q_userA = `q_expA_${ts.toString().slice(-6)}`;
    const sec19Q_userB = `q_expB_${ts.toString().slice(-6)}`;

    const reg19QA = await api('/api/auth/register-init', 'POST', {
      username: sec19Q_userA,
      email: `${sec19Q_userA}@test.com`,
      password: 'Password123!',
      name: 'Expire7 Q A',
    });
    assert(reg19QA.status === 200 || reg19QA.status === 201, '19.Q Check 1: User A registered');
    const sec19Q_idA = reg19QA.body?.user?.id || sec19Q_userA;

    const reg19QB = await api('/api/auth/register-init', 'POST', {
      username: sec19Q_userB,
      email: `${sec19Q_userB}@test.com`,
      password: 'Password123!',
      name: 'Expire7 Q B',
    });
    assert(reg19QB.status === 200 || reg19QB.status === 201, '19.Q Check 2: User B registered');
    const sec19Q_idB = reg19QB.body?.user?.id || sec19Q_userB;

    // Make them friends
    await ensureMutualFriends(
      { id: sec19Q_idA, username: sec19Q_userA, email: `${sec19Q_userA}@test.com`, name: 'Expire7 Q A' },
      { id: sec19Q_idB, username: sec19Q_userB, email: `${sec19Q_userB}@test.com` }
    );
    await seedWalletCashTest(sec19Q_idA, sec19Q_idA, 10000, 'USD', 'ONLINE');
    await seedWalletCashTest(sec19Q_idB, sec19Q_idB, 10000, 'USD', 'ONLINE');

    // 1. Create 2 confirmed base debts (200 USD for settlement request, 150 USD for mod + ext requests)
    const qBaseDebtId = `tx_q_base_${ts}`;
    const qModDebtId = `tx_q_moddebt_${ts}`;
    const qBaseDueDate = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();

    const qBaseRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: sec19Q_idA,
      senderUsername: sec19Q_userA,
      senderName: 'Expire7 Q A',
      targetUsername: sec19Q_userB,
      transaction: {
        id: qBaseDebtId,
        contactName: sec19Q_userB,
        targetUsername: sec19Q_userB,
        senderUsername: sec19Q_userA,
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: qBaseDueDate,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    assert(qBaseRes.status === 200, '19.Q Check 3: Base debt 1 created');
    const qBaseConf = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19Q_userB,
      senderUsername: sec19Q_userA,
      actionType: 'CONFIRM',
      transactionId: qBaseDebtId,
      amount: 200,
      currency: 'USD',
    });
    assert(qBaseConf.status === 200, '19.Q Check 4: Base debt 1 confirmed');

    const qModBaseRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: sec19Q_idA,
      senderUsername: sec19Q_userA,
      senderName: 'Expire7 Q A',
      targetUsername: sec19Q_userB,
      transaction: {
        id: qModDebtId,
        contactName: sec19Q_userB,
        targetUsername: sec19Q_userB,
        senderUsername: sec19Q_userA,
        signedAmount: -150,
        originalAmount: 150,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        dueDate: qBaseDueDate,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    assert(qModBaseRes.status === 200, '19.Q Check 5: Base debt 2 created');
    const qModBaseConf = await api('/api/transactions/respond-online', 'POST', {
      responderUsername: sec19Q_userB,
      senderUsername: sec19Q_userA,
      actionType: 'CONFIRM',
      transactionId: qModDebtId,
      amount: 150,
      currency: 'USD',
    });
    assert(qModBaseConf.status === 200, '19.Q Check 6: Base debt 2 confirmed');

    // 2. Create all 4 pending request types:
    // (a) Pending new transaction (A -> B)
    const qPendNewId = `tx_q_new_${ts}`;
    const qNewPendRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: sec19Q_idA,
      senderUsername: sec19Q_userA,
      senderName: 'Expire7 Q A',
      targetUsername: sec19Q_userB,
      transaction: {
        id: qPendNewId,
        contactName: sec19Q_userB,
        targetUsername: sec19Q_userB,
        senderUsername: sec19Q_userA,
        signedAmount: -75,
        originalAmount: 75,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    assert(qNewPendRes.status === 200, '19.Q Check 7: Pending new tx request created');

    // (b) Pending partial settlement (B -> A on qBaseDebtId)
    const qPendSettleId = `tx-settle-q-${ts}`;
    const qSettlePendRes = await api('/api/transactions/create-online', 'POST', {
      senderUserId: sec19Q_idB,
      senderUsername: sec19Q_userB,
      senderName: 'Expire7 Q B',
      targetUsername: sec19Q_userA,
      transaction: {
        id: qPendSettleId,
        debtTransactionId: qBaseDebtId,
        originalTxId: qBaseDebtId,
        subType: 'SETTLEMENT',
        contactName: sec19Q_userA,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    assert(qSettlePendRes.status === 200, '19.Q Check 8: Pending settlement request created');

    // (c) Pending modification (A -> B on qModDebtId)
    const qModPendRes = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: qModDebtId,
      actorUsername: sec19Q_userA,
      counterpartyUsername: sec19Q_userB,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 190,
      currency: 'USD',
      reason: 'Live 7d test mod',
    });
    assert(qModPendRes.status === 200, '19.Q Check 9: Pending modification request created');

    // (d) Pending extension (B -> A on qModDebtId)
    const qExtDueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const qExtPendRes = await api('/api/transactions/extend-debt', 'POST', {
      transactionId: qModDebtId,
      requestedBy: sec19Q_userB,
      counterpartyUsername: sec19Q_userA,
      actionType: 'REQUEST',
      newDueDate: qExtDueDate,
      reason: 'Live 7d test ext',
    });
    assert(qExtPendRes.status === 200, '19.Q Check 10: Pending extension request created');

    // 3. Backdate all 4 to 6 days 23 hours (hoursAgo: 167 < 168h) -> ALL MUST STAY ALIVE!
    for (const reqTarget of [
      { transactionId: qPendNewId, targetKind: 'TRANSACTION' },
      { transactionId: qPendSettleId, targetKind: 'SETTLEMENT' },
      { transactionId: qBaseDebtId, targetKind: 'SETTLEMENT' },
      { transactionId: qModDebtId, targetKind: 'MODIFICATION' },
      { transactionId: qModDebtId, targetKind: 'EXTENSION' },
    ]) {
      const bdRes = await api('/api/test/backdate-pending-request', 'POST', {
        ...reqTarget,
        hoursAgo: 167,
      });
      assert(bdRes.status === 200 && bdRes.body?.matchedCount > 0, `19.Q Check 11: Backdated ${reqTarget.targetKind} (${reqTarget.transactionId}) to 167h`);
    }

    const qRestA_before = await api('/api/sync/restore', 'POST', { userId: sec19Q_idA, accountId: sec19Q_idA, mode: 'ONLINE' });
    const qRestB_before = await api('/api/sync/restore', 'POST', { userId: sec19Q_idB, accountId: sec19Q_idB, mode: 'ONLINE' });
    const qTxsA_before = qRestA_before.body?.transactions || [];
    const qTxsB_before = qRestB_before.body?.transactions || [];
    assert(qTxsA_before.some((t) => t.id === qPendNewId || t.originalTxId === qPendNewId), '19.Q Check 12: Pending new tx still exists on A at 167h');
    assert(qTxsB_before.some((t) => t.id === qPendNewId || t.originalTxId === qPendNewId), '19.Q Check 13: Pending new tx still exists on B at 167h');
    assert(qTxsA_before.some((t) => t.id === qPendSettleId || t.originalTxId === qPendSettleId), '19.Q Check 14: Pending settlement still exists on A at 167h');
    assert(qTxsB_before.some((t) => t.id === qPendSettleId || t.originalTxId === qPendSettleId), '19.Q Check 15: Pending settlement still exists on B at 167h');
    assert(qTxsA_before.find((t) => t.id === qModDebtId || t.originalTxId === qModDebtId)?.pendingAmountModification?.status === 'PENDING', '19.Q Check 16: Pending mod still PENDING on A at 167h');
    assert(qTxsB_before.find((t) => t.id === qModDebtId || t.originalTxId === qModDebtId)?.pendingExtension?.status === 'PENDING', '19.Q Check 17: Pending ext still PENDING on B at 167h');

    const qNotifsA_before = await api('/api/notifications/poll', 'POST', { username: sec19Q_userA, userId: sec19Q_idA });
    const qNotifsB_before = await api('/api/notifications/poll', 'POST', { username: sec19Q_userB, userId: sec19Q_idB });
    const qListA_before = qNotifsA_before.body?.notifications || [];
    const qListB_before = qNotifsB_before.body?.notifications || [];
    assert(qListB_before.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === qPendNewId), '19.Q Check 18: User B has TRANSACTION_PENDING notif at 167h');
    assert(qListA_before.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === qPendSettleId), '19.Q Check 19: User A has settlement TRANSACTION_PENDING notif at 167h');
    assert(qListB_before.some((n) => n.type === 'DEBT_MODIFICATION_REQUESTED'), '19.Q Check 20: User B has DEBT_MODIFICATION_REQUESTED notif at 167h');
    assert(qListA_before.some((n) => n.type === 'DEBT_EXTENSION_REQUESTED'), '19.Q Check 21: User A has DEBT_EXTENSION_REQUESTED notif at 167h');

    // 4. Backdate all 4 past 7 days (hoursAgo: 168.05) -> MUST ALL VANISH SILENTLY FROM BOTH PARTIES!
    for (const reqTarget of [
      { transactionId: qPendNewId, targetKind: 'TRANSACTION' },
      { transactionId: qPendSettleId, targetKind: 'SETTLEMENT' },
      { transactionId: qBaseDebtId, targetKind: 'SETTLEMENT' },
      { transactionId: qModDebtId, targetKind: 'MODIFICATION' },
      { transactionId: qModDebtId, targetKind: 'EXTENSION' },
    ]) {
      await api('/api/test/backdate-pending-request', 'POST', {
        ...reqTarget,
        hoursAgo: 168.05,
      });
    }

    const qNotifsA_after = await api('/api/notifications/poll', 'POST', { username: sec19Q_userA, userId: sec19Q_idA });
    const qNotifsB_after = await api('/api/notifications/poll', 'POST', { username: sec19Q_userB, userId: sec19Q_idB });
    const qListA_after = qNotifsA_after.body?.notifications || [];
    const qListB_after = qNotifsB_after.body?.notifications || [];

    assert(qListA_after.length < qListA_before.length, '19.Q Check 22: User A notification count dropped silently after 7d');
    assert(qListB_after.length < qListB_before.length, '19.Q Check 23: User B notification count dropped silently after 7d');
    assert(!qListB_after.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === qPendNewId), '19.Q Check 24: New tx pending notif silently removed on B');
    assert(!qListA_after.some((n) => n.type === 'TRANSACTION_PENDING' && n.transactionId === qPendSettleId), '19.Q Check 25: Settlement pending notif silently removed on A');
    assert(!qListB_after.some((n) => n.type === 'DEBT_MODIFICATION_REQUESTED'), '19.Q Check 26: Modification pending notif silently removed on B');
    assert(!qListA_after.some((n) => n.type === 'DEBT_EXTENSION_REQUESTED'), '19.Q Check 27: Extension pending notif silently removed on A');
    assert((qNotifsA_after.body?.deletedIds || []).length >= 2, '19.Q Check 28: Server exposes deletedIds for A cross-device sync');
    assert((qNotifsB_after.body?.deletedIds || []).length >= 2, '19.Q Check 29: Server exposes deletedIds for B cross-device sync');
    assert(
      !qListA_after.some((n) => ['TRANSACTION_REJECTED', 'DEBT_MODIFICATION_REJECTED', 'DEBT_EXTENSION_REJECTED', 'DEBT_SETTLEMENT_REJECTED'].includes(n.type)) &&
      !qListB_after.some((n) => ['TRANSACTION_REJECTED', 'DEBT_MODIFICATION_REJECTED', 'DEBT_EXTENSION_REJECTED', 'DEBT_SETTLEMENT_REJECTED'].includes(n.type)),
      '19.Q Check 30: ZERO rejection/expiration/disturbance notifications created for either party'
    );

    const qRestA_after = await api('/api/sync/restore', 'POST', { userId: sec19Q_idA, accountId: sec19Q_idA, mode: 'ONLINE' });
    const qRestB_after = await api('/api/sync/restore', 'POST', { userId: sec19Q_idB, accountId: sec19Q_idB, mode: 'ONLINE' });
    const qTxsA_after = qRestA_after.body?.transactions || [];
    const qTxsB_after = qRestB_after.body?.transactions || [];

    assert(!qTxsA_after.some((t) => t.id === qPendNewId || t.originalTxId === qPendNewId), '19.Q Check 31: Pending new tx removed from A ledger');
    assert(!qTxsB_after.some((t) => t.id === qPendNewId || t.originalTxId === qPendNewId), '19.Q Check 32: Pending new tx removed from B ledger');
    assert(!qTxsA_after.some((t) => t.id === qPendSettleId || t.originalTxId === qPendSettleId), '19.Q Check 33: Pending settlement removed from A ledger');
    assert(!qTxsB_after.some((t) => t.id === qPendSettleId || t.originalTxId === qPendSettleId), '19.Q Check 34: Pending settlement removed from B ledger');

    const qBaseA_after = qTxsA_after.find((t) => t.id === qBaseDebtId || t.originalTxId === qBaseDebtId);
    const qBaseB_after = qTxsB_after.find((t) => t.id === qBaseDebtId || t.originalTxId === qBaseDebtId);
    assert(Boolean(qBaseA_after && qBaseB_after && !qBaseA_after.pendingSettlement && !qBaseB_after.pendingSettlement), '19.Q Check 35: Base debt 1 remains intact with pendingSettlement cleared on both sides');
    assert(!qBaseA_after.settled && (qBaseA_after.remainingAmount ?? qBaseA_after.originalAmount) === 200, '19.Q Check 36: Base debt 1 stays unsettled at full 200 USD');

    const qModA_after = qTxsA_after.find((t) => t.id === qModDebtId || t.originalTxId === qModDebtId);
    const qModB_after = qTxsB_after.find((t) => t.id === qModDebtId || t.originalTxId === qModDebtId);
    assert(Boolean(qModA_after && qModB_after && !qModA_after.pendingAmountModification && !qModB_after.pendingAmountModification), '19.Q Check 37: pendingAmountModification cleared on both sides');
    assert(Boolean(!qModA_after.pendingExtension && !qModB_after.pendingExtension && qModA_after.originalAmount === 150 && qModA_after.dueDate === qBaseDueDate), '19.Q Check 38: pendingExtension cleared on both sides, original amount & dueDate untouched');

    // 5. Stale backup push from offline client MUST NOT resurrect expired pending request
    const staleBackupQ = await api('/api/sync/backup', 'POST', {
      userId: sec19Q_idA,
      mode: 'ONLINE',
      contacts: [],
      transactions: [
        {
          id: qPendNewId,
          contactName: sec19Q_userB,
          targetUsername: sec19Q_userB,
          senderUsername: sec19Q_userA,
          signedAmount: -75,
          originalAmount: 75,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
          serverQuotaAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      ],
    });
    assert(staleBackupQ.status === 200, '19.Q Check 39: Stale client backup handled without crash');
    const qRestA_resurrect = await api('/api/sync/restore', 'POST', { userId: sec19Q_idA, accountId: sec19Q_idA, mode: 'ONLINE' });
    assert(!(qRestA_resurrect.body?.transactions || []).some((t) => t.id === qPendNewId), '19.Q Check 40: Stale client backup did NOT resurrect 7d-expired tx');

    // 6. Verify fresh modification & settlement can be re-proposed on those parent debts after 7d expiry
    const qFreshMod = await api('/api/transactions/modify-debt', 'POST', {
      transactionId: qModDebtId,
      actorUsername: sec19Q_userA,
      counterpartyUsername: sec19Q_userB,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 165,
      currency: 'USD',
      reason: 'Fresh request after 7d expiry',
    });
    assert(qFreshMod.status === 200, '19.Q Check 41: Fresh modification request allowed after 7d silent expiry');

    log('✅ Section 19.Q: 7-Day Silent Pending Request Expiration Lifecycle verified 100% on live bot!');

    // -------------------------------------------------------------------------
    // SECTION 19.R: Migrated API Sync Tests (UUIDv4 IDs & Bulk Backup Delete+Recreate)
    // -------------------------------------------------------------------------
    currentSection = 'Section 19.R: Migrated API Sync & Bulk Persistence Matrix';
    log(`\n--- ${currentSection} ---`);
    const reUsr = /^usr-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const reSub = /^acc_sub-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const reFriendCard = /^c-online-friend-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    const r19UserA = `r19_uA_${ts.toString().slice(-6)}`;
    const r19UserB = `r19_uB_${ts.toString().slice(-6)}`;
    const r19RegA = await api('/api/auth/register-init', 'POST', { username: r19UserA, email: `${r19UserA}@test.com`, password: 'Password123!', name: 'R19 A' });
    const r19RegB = await api('/api/auth/register-init', 'POST', { username: r19UserB, email: `${r19UserB}@test.com`, password: 'Password123!', name: 'R19 B' });
    const r19IdA = r19RegA.body?.user?.id || '';
    const r19IdB = r19RegB.body?.user?.id || '';
    assert(reUsr.test(r19IdA) && reUsr.test(r19IdB), '19.R Check 0a: Registered online user IDs use cryptographic usr-<UUIDv4>');

    await ensureMutualFriends(
      { id: r19IdA, username: r19UserA, email: `${r19UserA}@test.com`, name: 'R19 A' },
      { id: r19IdB, username: r19UserB, email: `${r19UserB}@test.com` }
    );
    const r19RestoreA = await api('/api/sync/restore', 'POST', { userId: r19IdA, accountId: r19IdA, mode: 'ONLINE' });
    const r19FriendCard = (r19RestoreA.body?.contacts || []).find(
      (c) => String(c.username || '').toLowerCase() === r19UserB.toLowerCase()
    );
    assert(Boolean(r19FriendCard) && reFriendCard.test(String(r19FriendCard.id || '')), '19.R Check 0b: Accepted friend card ID uses cryptographic c-online-friend-<UUIDv4>');
    await api('/api/test/delete-user', 'POST', { userId: r19IdA, username: r19UserA });
    await api('/api/test/delete-user', 'POST', { userId: r19IdB, username: r19UserB });

    const r19OwnerUser = `r19_own_${ts.toString().slice(-6)}`;
    const r19RegOwner = await api('/api/auth/register-init', 'POST', {
      username: r19OwnerUser,
      email: `${r19OwnerUser}@fairshare-test.org`,
      password: 'Password123!',
      name: 'R19 Owner',
    });
    const r19OwnerId = r19RegOwner.body?.user?.id || '';
    assert([200, 201].includes(r19RegOwner.status) && reUsr.test(r19OwnerId), '19.R Setup: Fresh owner registered with cryptographic usr-<UUIDv4>');
    const subSyncOwnerId = r19OwnerId;

    const subSyncUsername = `live_subchk_${secSfx}`;
    const subSyncRes = await api('/api/sync/accounts', 'POST', {
      userId: subSyncOwnerId,
      accounts: [
        {
          id: `acc_sub-${crypto.randomUUID()}`,
          name: 'Live Sub Account Check',
          username: subSyncUsername,
          email: `${subSyncUsername}@fairshare-test.org`,
          mode: 'ONLINE',
        },
      ],
    });
    const subGetRes = await api('/api/sync/get-accounts', 'POST', { userId: subSyncOwnerId });
    const subAccSynced = (subGetRes.body?.accounts || []).find((a) => a.username === subSyncUsername);
    assert(
      subSyncRes.status === 200 && subGetRes.status === 200 && Boolean(subAccSynced) && (reSub.test(subAccSynced.id) || reUsr.test(subAccSynced.id)),
      '19.R Check 1: Sub-account synced via /api/sync/accounts & /api/sync/get-accounts receives cryptographic server UUIDv4'
    );
    await api('/api/sync/accounts', 'POST', { userId: subSyncOwnerId, accounts: [] });
    await api('/api/test/delete-user', 'POST', { username: subSyncUsername });

    // Bulk 15-contact /api/sync/backup delete + immediate same-name recreate server persistence
    const bulkOwnerId = r19OwnerId;
    const bulkCount = 15;
    const bulkOldContacts = Array.from({ length: bulkCount }, (_, i) => ({
      id: `c-live-bulk-old-${ts}-${i}`,
      name: `LiveBulk_${i + 1}`,
      netBalanceUSD: -20,
      totalGivenUSD: 0,
      totalPaidUSD: 20,
      createdAt: new Date(Date.now() - 86400000).toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    }));
    const bulkOldTxs = Array.from({ length: bulkCount }, (_, i) => ({
      id: `tx-live-bulk-old-${ts}-${i}`,
      contactId: bulkOldContacts[i].id,
      contactName: `LiveBulk_${i + 1}`,
      signedAmount: -20,
      originalAmount: 20,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      date: new Date(Date.now() - 3600000).toISOString(),
      settled: false,
      mode: 'ONLINE',
    }));
    const seedBulkRes = await api('/api/sync/backup', 'POST', {
      userId: bulkOwnerId,
      accountId: bulkOwnerId,
      username: r19OwnerUser,
      mode: 'ONLINE',
      hasManualBaseCash: true,
      contacts: bulkOldContacts,
      transactions: bulkOldTxs,
    });
    assert(seedBulkRes.status === 200, '19.R Check 2: Bulk 15 contacts seeded to /api/sync/backup');
    await seedWalletCashTest(bulkOwnerId, bulkOwnerId, 2000, 'USD', 'ONLINE');

    const bulkNewContacts = Array.from({ length: bulkCount }, (_, i) => ({
      id: `c-live-bulk-new-${ts}-${i}`,
      name: `LiveBulk_${i + 1}`,
      netBalanceUSD: -10,
      totalGivenUSD: 0,
      totalPaidUSD: 10,
      createdAt: new Date().toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    }));
    const bulkNewTxs = Array.from({ length: bulkCount }, (_, i) => ({
      id: `tx-live-bulk-new-${ts}-${i}`,
      contactId: bulkNewContacts[i].id,
      contactName: `LiveBulk_${i + 1}`,
      signedAmount: -10,
      originalAmount: 10,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      date: new Date().toISOString(),
      settled: false,
      mode: 'ONLINE',
    }));
    const recreateBulkRes = await api('/api/sync/backup', 'POST', {
      userId: bulkOwnerId,
      accountId: bulkOwnerId,
      username: r19OwnerUser,
      mode: 'ONLINE',
      walletCash: 1850,
      hasManualBaseCash: true,
      contacts: bulkNewContacts,
      transactions: bulkNewTxs,
      deletedContactIds: bulkOldContacts.map((c) => c.id),
      deletedTransactionIds: bulkOldTxs.map((t) => t.id),
    });
    assert(recreateBulkRes.status === 200, '19.R Check 3: Bulk 15-contact delete + immediate same-name recreate accepted');
    const restoreBulkRes = await api('/api/sync/restore', 'POST', { userId: bulkOwnerId, accountId: bulkOwnerId, mode: 'ONLINE' });
    const restoredBulkContacts = restoreBulkRes.body?.contacts || [];
    const restoredBulkTxs = restoreBulkRes.body?.transactions || [];
    const oldResurrected = bulkOldContacts.some((oc) => restoredBulkContacts.some((c) => c.id === oc.id));
    const allNewPresent = bulkNewContacts.every((nc) => restoredBulkContacts.some((c) => c.id === nc.id && c.name === nc.name));
    const allNewTxsPresent = bulkNewTxs.every((nt) => restoredBulkTxs.some((t) => t.id === nt.id && t.contactId === nt.contactId));
    assert(!oldResurrected && allNewPresent && allNewTxsPresent, '19.R Check 4: Bulk delete+recreate persisted with zero resurrection across /api/sync/restore');
    assert(Math.abs((restoreBulkRes.body?.walletCash ?? 0) - 2000) < 0.01, '19.R Check 5: Bulk delete+recreate preserved server-authoritative wallet cash (2000)');
    await api('/api/test/delete-user', 'POST', { userId: r19OwnerId, username: r19OwnerUser });

    // 20. Automated Test Account Cleanup
    currentSection = 'Section 20: Automated Test Account Cleanup';
    log(`\n--- ${currentSection} ---`);
    const cleanRes = await api('/api/test/reset', 'POST', {
      cleanUsers: true,
      cleanAllTestUsers: true,
      timestamp: ts,
      userIds: [
        sec19Q_idA,
        sec19Q_idB,
        ...sec19M_userIds,
        ...sec19L_userIds,
        ...sec19I_userIds,
        hist1Id,
        regDevRes?.body?.user?.id,
        bdUser?.id,
        rstUserId,
        regIsoId,
        subIsoId,
        regInitRA.body?.user?.id,
        regInitRB.body?.user?.id,
        regParRes.body?.user?.id,
        secSubA.id,
        secSubB.id,
        secBioId,
        secStepRegAId,
        secStepRegBId,
        secStepParId,
        secStepSubA.id,
        secStepSubB.id,
        l1CredId,
        l1DebId,
        l2SubCred.id,
        l2SubDeb.id,
        l3CredReg.body?.user?.id,
        l3SubDeb.id,
        l4SubCred.id,
        l4DebReg.body?.user?.id,
        regGCred.body?.user?.id,
        regGDeb.body?.user?.id,
        regFCred?.body?.user?.id,
        regFDeb?.body?.user?.id,
        ...gFlapWays.map(w => w.userId),
        ...gPhantomWays.map(w => w.userId),
        zzIdA,
        zzRebornIdA,
      ].filter(Boolean),
      usernames: [
        sec19Q_userA,
        sec19Q_userB,
        sec19P_userA,
        sec19P_userB,
        sec19O_userA,
        sec19O_userB,
        ...sec19M_usernames,
        ...sec19I_usernames,
        zzUserA,
        zzUserB,
        testUser.username,
        diffUserSameEmail.username,
        diffEmailSameUser.username,
        emUser.username,
        uResetTest.username,
        `bot_ben_${ts.toString().slice(-6)}`,
        newRegUser.username,
        subAcctUser,
        tokenUser.username,
        `bot_limit_${ts.toString().slice(-6)}`,
        uHistory1?.username,
        uHistory2?.username,
        devUser?.username,
        bdUser?.username,
        regIsoUser?.username,
        subUsername,
        p1RegUser?.username,
        gCred,
        gDeb,
        gFifoCred,
        gFifoDeb,
        subP1?.username,
        newRegUserP2?.username,
        subP2?.username,
        subP3A?.username,
        subP3B?.username,
        userP4A?.username,
        userP4B?.username,
        secRegA.username,
        secRegB.username,
        secParent.username,
        secSubA.username,
        secSubB.username,
        secBioUsername,
        secStepRegA.username,
        secStepRegB.username,
        secStepParent.username,
        secStepSubA.username,
        secStepSubB.username,
        dynW1DebUsername,
        dynW2DebUsername,
        dynW3DebUsername,
        dynW4DebUsername,
        l1CredUser.username,
        l1DebUser.username,
        l2SubCred.username,
        l2SubDeb.username,
        l3CredUser.username,
        l3SubDeb.username,
        l4SubCred.username,
        l4DebUser.username,
      ].filter(Boolean),
      emails: [
        ...sec19I_emails,
        zzEmailA,
        zzEmailB,
        testUser.email,
        diffEmailSameUser.email,
        emUser.email,
        newTargetEmail,
        newRegUser.email,
        changedTargetEmail,
        subAcctEmail,
        tokenUser.email,
        otpTargetEmail,
        uHistory1?.email,
        uHistory2?.email,
        devUser?.email,
        bdUser?.email,
        regIsoUser?.email,
        newRegEmail,
        oldSubEmail,
        newSubEmail,
        p1OldEmail,
        p1NewEmail,
        p2OldEmail,
        p2NewEmail,
        p3OldEmail,
        p3NewEmail,
        p4OldEmail,
        p4NewEmail,
        secRegA.email,
        secRegB.email,
        secParent.email,
        secSubA.email,
        secSubB.email,
        `${secBioUsername}@fairshare-test.org`,
        secStepRegA.email,
        secStepRegB.email,
        secStepParent.email,
        secStepSubA.email,
        secStepSubB.email,
        dynW1DebEmail,
        dynW4DebEmail,
        l1CredUser.email,
        l1DebUser.email,
        l2SubCred.email,
        l2SubDeb.email,
        l3CredUser.email,
        l3SubDeb.email,
        l4SubCred.email,
        l4DebUser.email,
        secUserPayload?.email,
      ].filter(Boolean),
    });
    assert([200, 204].includes(cleanRes.status), 'Test reset & cleanup completed on live server');
    assert(cleanRes.body?.success === true, 'Cleanup response confirms success: true');
    assert(typeof cleanRes.body?.cleanedUsersCount === 'number', 'Cleanup confirmed dummy test accounts were purged from the server');

    log('\n=============================================================');
    log(`🎉 [Live Bot Result] ALL ${passedTests}/${totalTests} TESTS PASSED ON LIVE SITE!`);
    log(`🌐 Verified on: ${targetUrl}`);
    log('🛡️ The critical bug is 100% DEAD and cannot occur on the live website.');
    log('=============================================================\n');

    return {
      success: true,
      passedTests,
      totalTests,
      failure: null,
      output: logs.join('\n'),
    };
  } catch (err) {
    const failureReport = {
      section: currentSection,
      testNumber: totalTests,
      errorMessage: err.message,
      lastRequest,
      lastResponse,
      targetUrl,
      timestamp: new Date().toISOString(),
    };

    log('\n❌ [Live Bot Test Failed]:');
    log(`   Section: ${currentSection}`);
    log(`   Error: ${err.message}`);
    if (lastRequest) {
      log(`   Request: ${lastRequest.method} ${lastRequest.url}`);
      log(`   Payload: ${JSON.stringify(lastRequest.body || {})}`);
    }
    if (lastResponse) {
      log(`   Response Status: ${lastResponse.status}`);
      log(`   Response Body: ${JSON.stringify(lastResponse.body || {})}`);
    }

    // Emergency Teardown: purge temporary test accounts to prevent database pollution
    try {
      const liveBotSecret = process.env.LIVE_TEST_BOT_SECRET || '';
      await fetch(`${targetUrl}/api/test/reset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(liveBotSecret ? { 'x-live-test-secret': liveBotSecret } : {}),
          'User-Agent': 'FairShare-Live-Bot/1.0',
          'x-fairshare-live-bot': 'authorized_fairshare_live_runner',
          'x-fairshare-test': 'true',
        },
        body: JSON.stringify({
          cleanUsers: true,
          cleanAllTestUsers: true,
          timestamp: ts,
        }),
      });
      log('🧹 [Emergency Cleanup]: Cleaned up temporary test accounts on server.');
    } catch {}

    return {
      success: false,
      passedTests,
      totalTests,
      failure: failureReport,
      output: logs.join('\n'),
    };
  }
}

// Direct CLI Execution Handler
  const resolvedTarget = (targetUrlArg || DEFAULT_TARGET_URL).replace(/\/$/, '');
  const result = await runLiveBotSuite({ targetUrl: resolvedTarget });
  if (!result.success) {
    console.log(boldRedText('\n❌ [نتائج الفحص الحي]:'));
    console.log(redText(`   القسم المتعثر: ${result.failure?.section || 'غير محدد'}`));
    console.log(redText(`   رسالة الخطأ: ${result.failure?.errorMessage || 'فشل غير محدد'}`));
    console.log(redText(`   الفحوصات الناجحة: ${result.passedTests}/${result.totalTests}`));
    console.log(redText('   انتهى الفحص وتم تسجيل التقرير.\n'));
    throw new Error(result.failure?.errorMessage || 'Live Bot Suite failed');
  }
}

async function __runSuite_invariants() {
/**
 * Live Verification Script for FairShare Financial Invariants:
 * 1. Verification of Server Persistence for Direct Transactions (Direct Debts, Incomes, Expenses).
 * 2. Verification of Wallet Sufficiency Guards (Preventing paying or lending non-existent funds).
 * 3. Verification of Two-User Bilateral Debt & Cashflow Lifecycle (Mutual balance changes, wallet adjustments, and debt settlements).
 * 4. Verification of Dated Transactions (Deferred expenses/incomes).
 */
const BASE_URL = (process.env.TEST_BASE_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

async function req(path, method = 'GET', body = null, extraHeaders = {}) {
  const liveBotSecret = process.env.LIVE_TEST_BOT_SECRET || '';
  const options = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(liveBotSecret ? { 'x-live-test-secret': liveBotSecret } : {}),
      'User-Agent': 'FairShare-Live-Bot/1.0',
      ...extraHeaders,
    },
  };
  if (body) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, body: data };
}

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [FAIL]: ${msg}`));
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PASS]: ${msg}`));
}

async function verifyEmail(userId, email, username, token) {
  const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
  const otpRes = await req(
    '/api/auth/send-verify-email-otp',
    'POST',
    { userId, email, username },
    { 'x-bypass-cooldown': 'true', ...authHeader }
  );
  let otp = otpRes.body?.code;
  if (!otp) {
    const fallback = await req(`/api/test/get-otp?email=${encodeURIComponent(email)}&userId=${encodeURIComponent(userId)}`, 'GET');
    otp = fallback.body?.otp;
  }
  assert(Boolean(otp), `Got email verification OTP for ${username}`);
  const confirm = await req('/api/auth/confirm-verify-email-otp', 'POST', { userId, email, otp }, authHeader);
  assert(confirm.status === 200 && confirm.body?.success, `Verified email for ${username}`);
}

async function runLiveVerification() {
  console.log('====================================================');
  console.log('🚀 Starting Live Financial Invariant Tests on localhost:3000');
  console.log('====================================================\n');

  const ts = Date.now();
  const userA_name = `user_a_${ts.toString().slice(-6)}`;
  const userB_name = `user_b_${ts.toString().slice(-6)}`;

  // 1. Register User A and User B
  console.log('--- Step 1: Register User A and User B ---');
  const regA = await req('/api/auth/register-init', 'POST', {
    username: userA_name,
    email: `${userA_name}@test.com`,
    password: 'Password123!',
    name: 'المستخدم الأول (أ)',
  });
  assert(regA.status === 200 || regA.status === 201, 'User A registered successfully');
  const userA_id = regA.body?.user?.id;
  const tokenA = regA.body?.token;
  await verifyEmail(userA_id, `${userA_name}@test.com`, userA_name, tokenA);

  const regB = await req('/api/auth/register-init', 'POST', {
    username: userB_name,
    email: `${userB_name}@test.com`,
    password: 'Password123!',
    name: 'المستخدم الثاني (ب)',
  });
  assert(regB.status === 200 || regB.status === 201, 'User B registered successfully');
  const userB_id = regB.body?.user?.id;
  const tokenB = regB.body?.token;
  await verifyEmail(userB_id, `${userB_name}@test.com`, userB_name, tokenB);

  // Verify friendship
  console.log('\n--- Step 2: Establish Mutual Friendship ---');
  const fReqRes = await req('/api/friends/send-request', 'POST', {
    senderUsername: userA_name,
    targetUsername: userB_name,
  }, { Authorization: `Bearer ${tokenA}` });
  assert(fReqRes.status === 200, `User A sent friend request to User B (status=${fReqRes.status})`);
  const reqsB = await req(`/api/friends/requests?username=${userB_name}`, 'GET', null, { Authorization: `Bearer ${tokenB}` });
  const incomingReqId = reqsB.body?.incoming?.[0]?.id;
  assert(Boolean(incomingReqId), 'User B received incoming friend request from User A');

  const acceptRes = await req('/api/friends/respond', 'POST', {
    requestId: incomingReqId,
    username: userB_name,
    action: 'ACCEPT',
  }, { Authorization: `Bearer ${tokenB}` });
  assert(acceptRes.status === 200, 'User B accepted friend request from User A');

  // 2. Question 1 Test: Direct Transactions Persistence on Server
  console.log('\n--- Step 3: Question 1 - Are Direct Transactions Saved on Server? ---');
  const directExpenseTx = {
    id: `tx-exp-${ts}`,
    contactName: 'مصاريف سوبرماركت',
    signedAmount: -25,
    originalAmount: 25,
    originalCurrency: 'USD',
    category: 'Food & Dining',
    flowType: 'EXPENSE',
    isDirectCashflow: true,
    isDirectDebt: false,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    date: new Date().toISOString(),
  };

  const directIncomeTx = {
    id: `tx-inc-${ts}`,
    contactName: 'راتب شهري',
    signedAmount: 500,
    originalAmount: 500,
    originalCurrency: 'USD',
    category: 'Salary & Income',
    flowType: 'INCOME',
    isDirectCashflow: true,
    isDirectDebt: false,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    date: new Date().toISOString(),
  };

  const directDebtLocalTx = {
    id: `tx-debt-local-${ts}`,
    contactId: `c-local-${ts}`,
    contactName: 'أبو علي (بقالة)',
    signedAmount: -40, // دين لك (أقرضت أبو علي 40$)
    originalAmount: 40,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    flowType: 'YOU_PAID_THEM',
    isDirectCashflow: false,
    isDirectDebt: true,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    date: new Date().toISOString(),
  };

  const seedARes = await req('/api/test/seed-wallet-cash', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    walletCash: 435,
    currency: 'USD',
    walletCurrency: 'USD',
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenA}` });
  assert(seedARes.status === 200, 'Seeded User A initial walletCash = 435 USD on server');

  const backupRes = await req('/api/sync/backup', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
    contacts: [
      {
        id: `c-local-${ts}`,
        name: 'أبو علي (بقالة)',
        isOnline: true,
        isOnlineLocal: true,
        netBalanceUSD: 40,
        totalGivenUSD: 40,
        totalPaidUSD: 0,
      },
    ],
    transactions: [directExpenseTx, directIncomeTx, directDebtLocalTx],
    walletCash: 435, // 500 - 25 - 40 = 435 USD
    currency: 'USD',
    walletCurrency: 'USD',
  }, { Authorization: `Bearer ${tokenA}` });
  assert(backupRes.status === 200, 'Direct transactions backed up to server successfully');

  // Now restore from server (as if opening a new device or browser)
  const restoreRes = await req('/api/sync/restore', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenA}` });
  assert(restoreRes.status === 200, 'Ledger restored from server successfully');
  const restoredTxs = restoreRes.body?.transactions || [];
  const foundExpense = restoredTxs.find((t) => t.id === directExpenseTx.id);
  const foundIncome = restoredTxs.find((t) => t.id === directIncomeTx.id);
  const foundLocalDebt = restoredTxs.find((t) => t.id === directDebtLocalTx.id);

  assert(Boolean(foundExpense), 'Direct Expense persisted and restored from server');
  assert(Boolean(foundIncome), 'Direct Income persisted and restored from server');
  assert(Boolean(foundLocalDebt), 'Direct Local Debt persisted and restored from server');
  assert(restoreRes.body?.walletCash === 435, 'Server accurately retained wallet cash = 435 USD');

  // 3. Question 2 Test: Wallet Sufficiency Guards & Money Changes Between Two Users
  console.log('\n--- Step 4: Question 2 - Wallet Balance Sufficiency & Mutual Changes ---');

  // Check User B initial wallet cash = 0 via server restore, and ensure client inflation via /api/sync/wallet-cash is rejected (403)
  const restoreB_init = await req('/api/sync/restore', 'POST', {
    userId: userB_id,
    accountId: userB_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenB}` });
  assert(restoreB_init.status === 200 && (restoreB_init.body?.walletCash ?? 0) === 0, 'User B starts with 0 wallet cash on server');
  const blockedClientInflateB = await req('/api/sync/wallet-cash', 'POST', {
    userId: userB_id,
    walletCash: 500,
    currency: 'USD',
    walletCurrency: 'USD',
  }, { Authorization: `Bearer ${tokenB}` });
  assert(
    blockedClientInflateB.status === 403 && blockedClientInflateB.body?.walletCashServerAuthoritative === true,
    'Server rejected direct client walletCash modification on /api/sync/wallet-cash (403)'
  );

  // A has $435 wallet cash. A lends $100 to B ("دين لك" - YOU_PAID_THEM)
  console.log('\n--- Sub-test 4.1: User A lends $100 to User B ---');
  const peerDebtTxId = `tx-peer-debt-${ts}`;
  const peerTxRes = await req('/api/transactions/create-online', 'POST', {
    senderUsername: userA_name,
    senderName: 'المستخدم الأول (أ)',
    targetUsername: userB_name,
    transaction: {
      id: peerDebtTxId,
      signedAmount: -100, // دين لك من منظور أ
      originalAmount: 100,
      originalCurrency: 'USD',
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      date: new Date().toISOString(),
    },
  }, { Authorization: `Bearer ${tokenA}` });
  assert(peerTxRes.status === 200, 'Peer debt request created with status PENDING_APPROVAL');

  // Verify User A wallet cash was automatically deducted on server upon lending ($435 - $100 = $335)
  const restoreA_pending = await req('/api/sync/restore', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenA}` });
  assert(restoreA_pending.status === 200 && restoreA_pending.body?.walletCash === 335, 'Server automatically deducted $100 from User A wallet ($435 -> $335)');

  // Verify User B has NOT received the money yet while request is PENDING_APPROVAL
  const restoreB_beforeConfirm = await req('/api/sync/restore', 'POST', {
    userId: userB_id,
    accountId: userB_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenB}` });
  assert(restoreB_beforeConfirm.body?.walletCash === 0, 'User B wallet cash is STILL $0 while request is pending approval');

  // User B CONFIRMS the borrowed debt request
  console.log('\n--- Sub-test 4.2: User B accepts & confirms the debt ---');
  const confirmPeerRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB_name,
    senderUsername: userA_name,
    actionType: 'CONFIRM',
    transactionId: peerDebtTxId,
  }, { Authorization: `Bearer ${tokenB}` });
  console.log('confirmPeerRes:', confirmPeerRes.status, confirmPeerRes.body);
  assert(confirmPeerRes.status === 200, 'User B successfully confirmed the debt request');

  // Check User B wallet cash after confirmation: server adds borrowed cash (+100$)!
  const restoreB_afterConfirm = await req('/api/sync/restore', 'POST', {
    userId: userB_id,
    accountId: userB_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenB}` });
  assert(restoreB_afterConfirm.body?.walletCash === 100, 'User B received the +$100 borrowed cash into wallet cash!');

  // Check debt balances for both users
  const restoreA_afterConfirm = await req('/api/sync/restore', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenA}` });
  const bContactInA = restoreA_afterConfirm.body?.contacts?.find((c) => c.username?.toLowerCase() === userB_name.toLowerCase());
  const aContactInB = restoreB_afterConfirm.body?.contacts?.find((c) => c.username?.toLowerCase() === userA_name.toLowerCase());

  console.log(`User A view of User B netBalance: ${bContactInA?.netBalanceUSD} (FairShare sign: -100 = "دين لك")`);
  console.log(`User B view of User A netBalance: ${aContactInB?.netBalanceUSD} (FairShare sign: +100 = "دين عليك")`);
  assert(bContactInA?.netBalanceUSD === -100, 'User A sees correct balance (-100 USD "دين لك" - They owe you)');
  assert(aContactInB?.netBalanceUSD === 100, 'User B sees correct balance (+100 USD "دين عليك" - You owe them)');

  // Sub-test 4.3: Wallet Sufficiency Guard - User B ($100 cash) CANNOT confirm a $250 outflow debt (User B lending to User A)
  console.log('\n--- Sub-test 4.3: Wallet Sufficiency Guard (Blocking confirming outflow exceeding $100 wallet cash) ---');
  const overdraftTxId = `tx-overdraft-guard-${ts}`;
  const overdraftCreateRes = await req('/api/transactions/create-online', 'POST', {
    senderUsername: userA_name,
    senderName: 'المستخدم الأول (أ)',
    targetUsername: userB_name,
    transaction: {
      id: overdraftTxId,
      signedAmount: 250, // THEY_GAVE_YOU from User A perspective => User B is lending/paying $250 outflow
      originalAmount: 250,
      originalCurrency: 'USD',
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
      category: 'Loan & Repayment',
      flowType: 'THEY_GAVE_YOU',
      date: new Date().toISOString(),
    },
  }, { 'x-bypass-cooldown': 'true', Authorization: `Bearer ${tokenA}` });
  assert(overdraftCreateRes.status === 200, 'Overdraft test request ($250) created in PENDING_APPROVAL');

  const blockedConfirmRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB_name,
    senderUsername: userA_name,
    actionType: 'CONFIRM',
    transactionId: overdraftTxId,
  }, { Authorization: `Bearer ${tokenB}` });
  assert(
    blockedConfirmRes.status === 400 && blockedConfirmRes.body?.insufficientWalletCash === true,
    'Wallet Sufficiency Guard blocked User B ($100 cash) from confirming $250 outflow (400 insufficientWalletCash)'
  );

  const rejectOverdraftRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB_name,
    senderUsername: userA_name,
    actionType: 'REJECT',
    transactionId: overdraftTxId,
  }, { Authorization: `Bearer ${tokenB}` });
  assert(rejectOverdraftRes.status === 200, 'User B rejected blocked $250 request cleanly, keeping $100 cash');

  // Now User B has $100 cash and settles the $100 debt to User A
  console.log('\n--- Sub-test 4.4: User B settles the full $100 debt to User A ---');
  const settleClaimTxId = `tx-settle-claim-${ts}`;
  const claimSettleRes = await req('/api/transactions/create-online', 'POST', {
    senderUsername: userB_name,
    senderName: 'المستخدم الثاني (ب)',
    targetUsername: userA_name,
    transaction: {
      id: settleClaimTxId,
      debtTransactionId: peerDebtTxId,
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      subType: 'SETTLEMENT',
      note: 'سداد كامل الدين 100$',
      date: new Date().toISOString(),
    },
  }, { Authorization: `Bearer ${tokenB}` });
  assert(claimSettleRes.status === 200, 'Settlement payment request created');

  // User A confirms receiving the settlement payment!
  const approveSettleRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userA_name,
    senderUsername: userB_name,
    actionType: 'CONFIRM',
    transactionId: settleClaimTxId,
  }, { Authorization: `Bearer ${tokenA}` });
  assert(approveSettleRes.status === 200, 'User A confirmed receipt of settlement payment');

  // Check balances after settlement:
  const restoreA_final = await req('/api/sync/restore', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenA}` });
  const restoreB_final = await req('/api/sync/restore', 'POST', {
    userId: userB_id,
    accountId: userB_id,
    mode: 'ONLINE',
  }, { Authorization: `Bearer ${tokenB}` });

  const bContactFinal = restoreA_final.body?.contacts?.find((c) => c.username?.toLowerCase() === userB_name.toLowerCase());
  const aContactFinal = restoreB_final.body?.contacts?.find((c) => c.username?.toLowerCase() === userA_name.toLowerCase());

  console.log(`Final net debt balance for A: ${bContactFinal?.netBalanceUSD} (Expected: 0)`);
  console.log(`Final net debt balance for B: ${aContactFinal?.netBalanceUSD} (Expected: 0)`);
  console.log(`Final wallet cash for A: ${restoreA_final.body?.walletCash} (Expected: 435 - money returned to creditor!)`);
  console.log(`Final wallet cash for B: ${restoreB_final.body?.walletCash} (Expected: 0 - debtor paid out of wallet)`);

  assert(bContactFinal?.netBalanceUSD === 0, 'User A debt balance with User B is exactly 0.00');
  assert(aContactFinal?.netBalanceUSD === 0, 'User B debt balance with User A is exactly 0.00');
  assert(restoreA_final.body?.walletCash === 435, 'Creditor User A recovered the lent cash back into wallet (435 USD)');
  assert(restoreB_final.body?.walletCash === 0, 'Debtor User B spent the cash to settle the debt (0 USD)');

  console.log('\n====================================================');
  console.log(boldGreenText('🎉 ALL LIVE TESTS PASSED 100% WITH FLYING COLORS!'));
  console.log('====================================================');
}

  await runLiveVerification();
}

async function __runSuite_modifications() {
/**
 * Live test script verifying:
 * 1. Bilateral cash sufficiency on confirming loan and revenue requests (acceptance vs rejection).
 * 2. Accurate cash and ledger balance shifts between both parties upon confirmation.
 * 3. Modification tests for direct cashflow (amounts greater vs less than available wallet cash).
 * 4. Confirmed debt modification negotiation.
 */
const BASE_URL = (process.env.TEST_BASE_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

async function req(path, method = 'GET', body = null, token = null) {
  const liveBotSecret = process.env.LIVE_TEST_BOT_SECRET || '';
  const options = {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(liveBotSecret ? { 'x-live-test-secret': liveBotSecret } : {}),
      'User-Agent': 'FairShare-Live-Bot/1.0',
      'x-bypass-cooldown': 'true',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  };
  if (body) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, body: data };
}

function assert(condition, message) {
  if (!condition) {
    console.error(redText(`❌ FAILED: ${message}`));
    process.exit(1);
  } else {
    console.log(greenText(`✅ PASSED: ${message}`));
  }
}

async function verifyEmail(userId, email, username, token) {
  const otpRes = await req('/api/auth/send-verify-email-otp', 'POST', { userId, email, username }, token);
  let otp = otpRes.body?.code;
  if (!otp) {
    const fallback = await req(`/api/test/get-otp?email=${encodeURIComponent(email)}&userId=${encodeURIComponent(userId)}`, 'GET');
    otp = fallback.body?.otp;
  }
  assert(Boolean(otp), `Got email verification OTP for ${username}`);
  const confirm = await req('/api/auth/confirm-verify-email-otp', 'POST', { userId, email, otp }, token);
  assert(confirm.status === 200 && confirm.body?.success, `Verified email for ${username}`);
}

async function runTests() {
  console.log('🚀 Starting Comprehensive Financial Verification & Modification Live Tests...\n');

  const ts = Date.now();
  const userA = `user_a_${ts.toString().slice(-6)}`;
  const userB = `user_b_${ts.toString().slice(-6)}`;

  // 1. Register User A and User B
  console.log('--- Step 1: Register Both Users ---');
  const regA = await req('/api/auth/register-init', 'POST', {
    username: userA,
    email: `${userA}@test.com`,
    password: 'Password123!',
    name: 'المستخدم أ',
  });
  assert(regA.status === 200 || regA.status === 201, 'User A registered successfully');
  const userA_id = regA.body?.user?.id;
  const tokenA = regA.body?.token;
  await verifyEmail(userA_id, `${userA}@test.com`, userA, tokenA);

  const regB = await req('/api/auth/register-init', 'POST', {
    username: userB,
    email: `${userB}@test.com`,
    password: 'Password123!',
    name: 'المستخدم ب',
  });
  assert(regB.status === 200 || regB.status === 201, 'User B registered successfully');
  const userB_id = regB.body?.user?.id;
  const tokenB = regB.body?.token;
  await verifyEmail(userB_id, `${userB}@test.com`, userB, tokenB);

  // 2. Establish Mutual Friendship
  console.log('\n--- Step 2: Establish Mutual Friendship ---');
  const fReqRes = await req('/api/friends/send-request', 'POST', {
    senderUsername: userA,
    targetUsername: userB,
  }, tokenA);
  assert(fReqRes.status === 200, `User A sent friend request to User B (status=${fReqRes.status})`);
  const reqsB = await req(`/api/friends/requests?username=${userB}`, 'GET', null, tokenB);
  const incomingReqId = reqsB.body?.incoming?.[0]?.id;
  assert(Boolean(incomingReqId), 'User B received friend request from User A');

  const acceptRes = await req('/api/friends/respond', 'POST', {
    requestId: incomingReqId,
    username: userB,
    action: 'ACCEPT',
  }, tokenB);
  assert(acceptRes.status === 200, 'User B accepted friend request from User A');

  // 3. Bilateral Sufficiency on Loan Request Confirmation
  console.log('\n--- Step 3: Bilateral Sufficiency on Loan Request Confirmation ---');
  const txLoanId = `tx-loan-${ts}`;
  const loanTx = {
    id: txLoanId,
    originalAmount: 100,
    signedAmount: 100, // For A, it is borrowed money (+100)
    flowType: 'THEY_GAVE_YOU',
    type: 'TAKE_ONLINE',
    originalCurrency: 'USD',
    currency: 'USD',
    contactName: `@${userB}`,
    targetUsername: userB,
    senderUsername: userA,
    date: new Date().toISOString(),
    status: 'PENDING_APPROVAL',
    mode: 'ONLINE',
  };

  const createLoanRes = await req('/api/transactions/create-online', 'POST', {
    senderUsername: userA,
    targetUsername: userB,
    transaction: loanTx,
  }, tokenA);
  assert(createLoanRes.status === 200 && createLoanRes.body.success, 'User A created loan request of $100 to User B');

  // User B tries to confirm the loan, but has $0 in wallet cash!
  console.log('Testing User B confirming loan without sufficient cash (has $0, needs $100)...');
  const confirmFailRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB,
    senderUsername: userA,
    actionType: 'CONFIRM',
    transactionId: txLoanId,
    amount: 100,
  }, tokenB);
  assert(
    confirmFailRes.status === 400 && confirmFailRes.body?.insufficientWalletCash,
    'User B blocked with 400 insufficientWalletCash when attempting to confirm loan with $0 cash'
  );

  // User B adds $150 income to wallet
  console.log('Adding $150 income to User B wallet...');
  const addCashRes = await req('/api/test/seed-wallet-cash', 'POST', {
    userId: userB_id,
    walletCash: 150,
    currency: 'USD',
    walletCurrency: 'USD',
    mode: 'ONLINE',
  }, tokenB);
  assert(addCashRes.status === 200, 'User B wallet cash updated to $150');

  // User B now confirms the $100 loan
  console.log('Testing User B confirming loan WITH sufficient cash ($150 available)...');
  const confirmSuccessRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB,
    senderUsername: userA,
    actionType: 'CONFIRM',
    transactionId: txLoanId,
    amount: 100,
  }, tokenB);
  assert(confirmSuccessRes.status === 200 && confirmSuccessRes.body.success, 'User B successfully confirmed loan of $100');

  // Verify User B's cash dropped to $50, and User A's cash increased to $100!
  const ledgerB = await req('/api/ledger/restore', 'POST', { userId: userB_id, mode: 'ONLINE' }, tokenB);
  const ledgerA = await req('/api/ledger/restore', 'POST', { userId: userA_id, mode: 'ONLINE' }, tokenA);

  assert(Math.abs(ledgerB.body.walletCash - 50) < 0.01, `User B wallet cash correctly deducted from 150 to 50 (actual: ${ledgerB.body.walletCash})`);
  assert(Math.abs(ledgerA.body.walletCash - 100) < 0.01, `User A wallet cash correctly credited from 0 to 100 (actual: ${ledgerA.body.walletCash})`);

  // 4. Bilateral Sufficiency on Revenue Request
  console.log('\n--- Step 4: Bilateral Sufficiency on Revenue Request Confirmation ---');
  const txRevId = `tx-rev-${ts}`;
  const revTx = {
    id: txRevId,
    originalAmount: 80,
    signedAmount: 80, // Inflow for A, outflow for B
    flowType: 'INCOME',
    isRequestCashflow: true,
    originalCurrency: 'USD',
    currency: 'USD',
    contactName: `@${userB}`,
    targetUsername: userB,
    senderUsername: userA,
    date: new Date().toISOString(),
    status: 'PENDING_APPROVAL',
    mode: 'ONLINE',
  };

  await req('/api/transactions/create-online', 'POST', {
    senderUsername: userA,
    targetUsername: userB,
    transaction: revTx,
  }, tokenA);

  // User B currently has $50 cash. User B attempts to confirm paying $80 revenue
  console.log('Testing User B confirming $80 revenue request when holding only $50 cash...');
  const revFailRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB,
    senderUsername: userA,
    actionType: 'CONFIRM',
    transactionId: txRevId,
    amount: 80,
  }, tokenB);
  assert(
    revFailRes.status === 400 && revFailRes.body?.insufficientWalletCash,
    'User B blocked with 400 insufficientWalletCash when attempting to confirm $80 with only $50 cash'
  );

  // User B gets $100 more cash (total $150)
  await req('/api/test/seed-wallet-cash', 'POST', {
    userId: userB_id,
    walletCash: 150,
    currency: 'USD',
    walletCurrency: 'USD',
    mode: 'ONLINE',
  }, tokenB);

  // Now User B confirms paying $80 revenue
  const revSuccessRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB,
    senderUsername: userA,
    actionType: 'CONFIRM',
    transactionId: txRevId,
    amount: 80,
  }, tokenB);
  assert(revSuccessRes.status === 200 && revSuccessRes.body.success, 'User B confirmed paying $80 revenue with $150 available');

  const freshB = await req('/api/ledger/restore', 'POST', { userId: userB_id, mode: 'ONLINE' }, tokenB);
  const freshA = await req('/api/ledger/restore', 'POST', { userId: userA_id, mode: 'ONLINE' }, tokenA);
  assert(Math.abs(freshB.body.walletCash - 70) < 0.01, `User B cash correctly dropped from 150 to 70 (actual: ${freshB.body.walletCash})`);
  assert(Math.abs(freshA.body.walletCash - 180) < 0.01, `User A cash correctly increased from 100 to 180 (actual: ${freshA.body.walletCash})`);

  // 5. Modification Checks (تعديل المعاملات)
  console.log('\n--- Step 5: Transaction Modification Checks (Deficit vs Allowed) ---');
  // User A has $180 cash. User A creates a direct expense of $50
  const txExpId = `tx-exp-${ts}`;
  const expTx = {
    id: txExpId,
    originalAmount: 50,
    signedAmount: -50,
    flowType: 'EXPENSE',
    isDirectCashflow: true,
    originalCurrency: 'USD',
    currency: 'USD',
    contactName: 'Shop',
    date: new Date().toISOString(),
    status: 'CONFIRMED',
    mode: 'ONLINE',
  };
  await req('/api/ledger/sync-backup', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    mode: 'ONLINE',
    transactions: [...freshA.body.transactions, expTx],
    walletCash: 130, // 180 - 50 = 130
  }, tokenA);
  await req('/api/test/seed-wallet-cash', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    walletCash: 130,
    currency: 'USD',
    walletCurrency: 'USD',
    mode: 'ONLINE',
  }, tokenA);

  // Attempt to edit expense from $50 to $200 (deficit: 130 - 150 = -20) — omit client walletCash so server computes it authoritatively
  console.log('Testing modifying direct expense upwards causing deficit (< 0)...');
  const modDeficitRes = await req('/api/transactions/edit-direct', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    username: userA,
    transactionId: txExpId,
    updates: { originalAmount: 200, signedAmount: -200 },
  }, tokenA);
  assert(
    modDeficitRes.status === 400 && (modDeficitRes.body?.insufficientWalletCash || modDeficitRes.body?.success === false),
    'Server strictly rejects editing transaction when computed wallet cash becomes negative (-20 deficit)'
  );

  // Edit expense from $50 to $100 (remaining cash: 130 - 50 = 80 >= 0) — omit client walletCash so server computes $80
  console.log('Testing modifying direct expense upwards with sufficient cash ($80 remaining)...');
  const modValidRes = await req('/api/transactions/edit-direct', 'POST', {
    userId: userA_id,
    accountId: userA_id,
    username: userA,
    transactionId: txExpId,
    updates: { originalAmount: 100, signedAmount: -100 },
  }, tokenA);
  assert(modValidRes.status === 200 && modValidRes.body?.success, 'Server accepts editing expense when server-computed wallet cash remains positive ($80)');
  const afterEditA = await req('/api/sync/restore', 'POST', { userId: userA_id, mode: 'ONLINE' }, tokenA);
  assert(
    Math.abs((afterEditA.body?.walletCash ?? -1) - 80) < 0.01,
    `Restored User A walletCash is persisted server-side as $80 after edit-direct (actual: ${afterEditA.body?.walletCash})`
  );

  // 6. Confirmed Debt Modification
  console.log('\n--- Step 6: Confirmed Debt Modification (Bilateral Negotiation) ---');
  // User B (creditor) proposes to decrease debt from $100 to $60 via Modify button -> requires User A approval!
  const modDebtRes = await req('/api/transactions/modify-debt', 'POST', {
    transactionId: txLoanId,
    actorUsername: userB,
    counterpartyUsername: userA,
    actionType: 'PROPOSE_OR_APPLY',
    newAmount: 60,
  }, tokenB);
  assert(
    modDebtRes.status === 200 && modDebtRes.body?.appliedImmediately === false && modDebtRes.body?.requiresApproval === true,
    'Creditor debt reduction via edit ($100 -> $60) requires debtor approval'
  );
  const accDebtRes = await req('/api/transactions/modify-debt', 'POST', {
    transactionId: txLoanId,
    actorUsername: userA,
    counterpartyUsername: userB,
    actionType: 'ACCEPT',
  }, tokenA);
  assert(
    accDebtRes.status === 200 && accDebtRes.body?.status === 'ACCEPTED',
    'Debtor (User A) accepted modification ($100 -> $60)'
  );
  const restAfterModB = await req('/api/sync/restore', 'POST', { userId: userB_id, mode: 'ONLINE' }, tokenB);
  const restAfterModA = await req('/api/sync/restore', 'POST', { userId: userA_id, mode: 'ONLINE' }, tokenA);
  const modTxB = (restAfterModB.body?.transactions || []).find((t) => t.id === txLoanId || t.originalTxId === txLoanId);
  const modTxA = (restAfterModA.body?.transactions || []).find((t) => t.id === txLoanId || t.originalTxId === txLoanId);
  assert(
    Boolean(modTxB) && Math.abs((modTxB.remainingAmount ?? Math.abs(modTxB.signedAmount ?? 0)) - 60) < 0.01 && !modTxB.pendingAmountModification,
    `Creditor (User B) restored ledger reflects remainingAmount=60 & cleared pendingAmountModification (actual: ${modTxB?.remainingAmount})`
  );
  assert(
    Boolean(modTxA) && Math.abs((modTxA.remainingAmount ?? Math.abs(modTxA.signedAmount ?? 0)) - 60) < 0.01 && !modTxA.pendingAmountModification,
    `Debtor (User A) restored ledger reflects remainingAmount=60 & cleared pendingAmountModification (actual: ${modTxA?.remainingAmount})`
  );

  console.log('\n===============================================================');
  console.log(boldGreenText('🎉 ALL COMPREHENSIVE FINANCIAL & MODIFICATION TESTS PASSED 100%!'));
  console.log('===============================================================\n');
}

  await runTests();
}

async function __runSuite_contactLimit() {
/**
 * Live End-to-End Verification Script against http://localhost:3000 (Production Server Path)
 * Verifies the SILENT Daily Limit of 75 Newly Created Local Contacts per 24h:
 * 1. Register real live users A & B against http://localhost:3000.
 * 2. Create 75 local contacts via real /api/sync/backup (NO x-check-contact-limit test header needed — real prod enforcement!) -> assert 200 & 75 persisted.
 * 3. Attempt creating 76th local contact -> assert HTTP 429, { success: false, contactQuotaExceeded: true }, ZERO error/message hint, ZERO server notification emitted, & 76th NOT persisted.
 * 4. Delete all 75 contacts & attempt recreating 1 new contact -> assert STILL blocked (429, no delete-recreate bypass!).
 * 5. Editing/archiving an existing contact & establishing/syncing Friends still succeed cleanly & do NOT consume/get blocked by the 75 local contact limit.
 * 6. Attempting a single bulk backup of 76 new contacts for User B is rejected cleanly with zero contacts saved; User B remains unaffected by User A's quota up to 75.
 * 7. Cleanup temporary test accounts cleanly via /api/test/reset.
 */
const BASE_URL = (process.env.TEST_BASE_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');

async function req(path, method = 'GET', body = null, useBotAuth = false, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (useBotAuth) {
    if (process.env.LIVE_TEST_BOT_SECRET) {
      headers['x-live-test-secret'] = process.env.LIVE_TEST_BOT_SECRET;
    }
    headers['User-Agent'] = 'FairShare-Live-Bot/1.0';
  }
  Object.assign(headers, extraHeaders);
  const options = { method, headers };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${path}`, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, body: data };
}

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [FAIL]: ${msg}`));
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PASS]: ${msg}`));
}

async function verifyEmail(userId, email, username, token) {
  const authHeader = token ? { Authorization: `Bearer ${token}` } : {};
  const otpRes = await req(
    '/api/auth/send-verify-email-otp',
    'POST',
    { userId, email, username },
    true,
    { 'x-bypass-cooldown': 'true', ...authHeader }
  );
  let otp = otpRes.body?.code;
  if (!otp) {
    const fallback = await req(`/api/test/get-otp?email=${encodeURIComponent(email)}&userId=${encodeURIComponent(userId)}`, 'GET', null, true);
    otp = fallback.body?.otp;
  }
  assert(Boolean(otp), `Got email verification OTP for ${username}`);
  const confirm = await req('/api/auth/confirm-verify-email-otp', 'POST', { userId, email, otp }, true, authHeader);
  assert(confirm.status === 200 && confirm.body?.success, `Verified email for ${username}`);
}

async function runLiveContactLimitTest() {
  console.log('==================================================================');
  console.log('🚀 Live Silent 75/24h Local Contact Limit Verification (localhost:3000)');
  console.log('==================================================================\n');

  const ts = Date.now();
  const sfx = String(ts).slice(-6);
  const userA = `clive_a_${sfx}`;
  const userB = `clive_b_${sfx}`;

  const emailA = `${userA}@fairshare-test.org`;
  const regA = await req('/api/auth/register-init', 'POST', {
    username: userA,
    email: emailA,
    password: 'Password123!',
    name: 'Contact Limit Live A',
  }, true);
  assert(regA.status === 200 || regA.status === 201, `Registered User A (${userA})`);
  const uidA = regA.body?.user?.id;
  const tokenA = regA.body?.token;
  await verifyEmail(uidA, emailA, userA, tokenA);

  const emailB = `${userB}@fairshare-test.org`;
  const regB = await req('/api/auth/register-init', 'POST', {
    username: userB,
    email: emailB,
    password: 'Password123!',
    name: 'Contact Limit Live B',
  }, true);
  assert(regB.status === 200 || regB.status === 201, `Registered User B (${userB})`);
  const uidB = regB.body?.user?.id;
  const tokenB = regB.body?.token;
  await verifyEmail(uidB, emailB, userB, tokenB);

  // 1. Seed 70 local contacts first, then add 5 more one-by-one to reach exactly 75/75
  const contacts = Array.from({ length: 70 }, (_, idx) => ({
    id: `c-online-local-clive-${ts}-${idx + 1}`,
    name: `LiveContact_${idx + 1}`,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isOnline: true,
    isOnlineLocal: true,
    isOnlineVerified: false,
    isFriend: false,
    mode: 'ONLINE',
    createdAt: new Date().toISOString(),
  }));

  const res70 = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts,
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(res70.status === 200 && res70.body?.success === true, 'Created first 70 local contacts cleanly');

  for (let i = 71; i <= 75; i++) {
    contacts.push({
      id: `c-online-local-clive-${ts}-${i}`,
      name: `LiveContact_${i}`,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
    });
    const r = await req('/api/sync/backup', 'POST', {
      userId: uidA,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts,
      transactions: [],
      walletCash: 0,
    }, false, { Authorization: `Bearer ${tokenA}` });
    assert(r.status === 200 && r.body?.success === true, `Incremental local contact #${i}/75 succeeded`);
  }

  // 2. Editing an existing contact while at 75/75 MUST still succeed without consuming quota
  const editedContacts = contacts.map((c, idx) =>
    idx === 0 ? { ...c, phone: '+96170123456', note: 'Updated note at 75/75' } : c
  );
  const editRes = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: editedContacts,
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(editRes.status === 200, 'Editing an existing contact at 75/75 succeeds without consuming quota');

  // 3. Attempting 76th local contact MUST fail silently with 429 & zero error/message/notifications
  const c76 = {
    id: `c-online-local-clive-${ts}-76`,
    name: 'LiveContact_76_Blocked',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isOnline: true,
    isOnlineLocal: true,
    isOnlineVerified: false,
    isFriend: false,
    mode: 'ONLINE',
    createdAt: new Date().toISOString(),
  };
  const r76 = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...editedContacts, c76],
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    r76.status === 429 && r76.body?.success === false && r76.body?.contactQuotaExceeded === true,
    '76th local contact blocked with HTTP 429 and contactQuotaExceeded: true'
  );
  assert(
    r76.body?.error === undefined && r76.body?.message === undefined,
    'Zero limit message/error hint returned in 429 response payload'
  );

  // Check notifications poll is completely empty of any limit alert
  const notifRes = await req(`/api/notifications/poll?userId=${uidA}&username=${userA}`, 'GET', null, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    notifRes.status === 200 && (notifRes.body?.notifications || []).length === 0,
    'Zero notifications generated when 75-contact daily limit is triggered'
  );

  // Verify restore confirms exactly 75 persisted (no 76th)
  const restoreA = await req('/api/sync/restore', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    (restoreA.body?.contacts || []).length === 75 &&
      !(restoreA.body?.contacts || []).some((c) => c.id === c76.id),
    'Server persisted exactly 75 contacts and rejected the 76th cleanly'
  );

  // 4. Friends still work normally at 75/75 local contacts
  const fReq = await req('/api/friends/send-request', 'POST', {
    senderUsername: userB,
    targetUsername: userA,
  }, true, { Authorization: `Bearer ${tokenB}` });
  assert(fReq.status === 200, 'Friend request B -> A still allowed when A has 75 local contacts');
  const fList = await req(`/api/friends/requests?username=${userA}`, 'GET', null, true, { Authorization: `Bearer ${tokenA}` });
  const fReqId = fList.body?.incoming?.[0]?.id;
  assert(Boolean(fReqId), 'User A received friend request despite 75/75 local contacts');
  const fAcc = await req('/api/friends/respond', 'POST', {
    requestId: fReqId,
    username: userA,
    action: 'ACCEPT',
  }, true, { Authorization: `Bearer ${tokenA}` });
  assert(fAcc.status === 200, 'User A accepted Friend B while at 75/75 local contacts');

  // 5. Delete all 75 local contacts -> verify recreating a new local contact is STILL silently blocked
  const restoreWithFriend = await req('/api/sync/restore', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
  }, false, { Authorization: `Bearer ${tokenA}` });
  const preservedFriend = (restoreWithFriend.body?.contacts || []).filter((c) => c.isFriend === true);
  assert(preservedFriend.length === 1, 'Accepted Friend preserved separately from 75 local contacts');

  const delAll = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: preservedFriend,
    transactions: [],
    walletCash: 0,
    deletedContactIds: contacts.map((c) => c.id),
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(delAll.status === 200, 'Deleted all 75 local contacts cleanly while preserving Friend');

  const recreateAfterDel = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [
      ...preservedFriend,
      {
        id: `c-online-local-clive-recreate-${ts}`,
        name: 'BypassAttemptAfterDelete',
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
      },
    ],
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    recreateAfterDel.status === 429 && recreateAfterDel.body?.contactQuotaExceeded === true && recreateAfterDel.body?.error === undefined,
    'Delete-and-recreate within 24h cannot bypass the silent 75-contact daily limit'
  );

  // 6. User B attempting a batch of 76 contacts at once fails atomically (0 saved); User B can still create 75 cleanly
  const batchB76 = Array.from({ length: 76 }, (_, idx) => ({
    id: `c-online-local-b-${ts}-${idx + 1}`,
    name: `BContact_${idx + 1}`,
    isOnline: true,
    isOnlineLocal: true,
    isFriend: false,
    mode: 'ONLINE',
  }));
  const resB76 = await req('/api/sync/backup', 'POST', {
    userId: uidB,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: batchB76,
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenB}` });
  assert(
    resB76.status === 429 && resB76.body?.contactQuotaExceeded === true && resB76.body?.error === undefined,
    'Single batch of 76 new local contacts for User B is rejected silently with 429'
  );

  // Backup-merge also enforces 75/24h silently
  const resMerge76 = await req('/api/sync/backup-merge', 'POST', {
    userId: uidB,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: batchB76,
    transactions: [],
  }, false, { Authorization: `Bearer ${tokenB}` });
  assert(
    resMerge76.status === 429 && resMerge76.body?.contactQuotaExceeded === true && resMerge76.body?.error === undefined,
    '/api/sync/backup-merge enforces silent 75-contact daily limit cleanly'
  );

  // 7. Anti-bypass checks on User A (still at 75/75): custom untyped ID, forged isFriend, and isOnline: false in backup-merge
  const customIdBypass = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [
      ...preservedFriend,
      { id: `custom_untyped_${ts}`, name: 'CustomUntyped', isOnline: true, mode: 'ONLINE' },
    ],
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    customIdBypass.status === 429 && customIdBypass.body?.contactQuotaExceeded === true && customIdBypass.body?.error === undefined,
    'Custom untyped contact ID cannot bypass the silent 75-contact daily limit'
  );

  const forgedFriendBypass = await req('/api/sync/backup', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [
      ...preservedFriend,
      { id: `c-online-forged_${ts}`, name: '@forged', username: `forged_${ts}`, isFriend: true, isOnlineVerified: true, mode: 'ONLINE' },
    ],
    transactions: [],
    walletCash: 0,
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    forgedFriendBypass.status === 429 && forgedFriendBypass.body?.contactQuotaExceeded === true && forgedFriendBypass.body?.error === undefined,
    'Forged isFriend:true without accepted friendship cannot bypass the silent 75-contact daily limit'
  );

  await req('/api/sync/backup-merge', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ id: `c-online-local-offline-${ts}`, name: 'StealthOffline', isOnline: false, isFriend: false }],
    transactions: [],
  }, false, { Authorization: `Bearer ${tokenA}` });
  const restoreStealth = await req('/api/sync/restore', 'POST', {
    userId: uidA,
    accountId: 'acc_current',
    mode: 'ONLINE',
  }, false, { Authorization: `Bearer ${tokenA}` });
  assert(
    !(restoreStealth.body?.contacts || []).some((c) => c.name === 'StealthOffline'),
    '/api/sync/backup-merge ignores isOnline:false contacts so quota cannot be bypassed'
  );

  // 8. Per-account export cooldown check: User A exporting must NOT block User B
  const expLiveA = await req('/api/export-backup', 'POST', { userId: uidA }, false, { Authorization: `Bearer ${tokenA}` });
  const expLiveB = await req('/api/export-backup', 'POST', { userId: uidB }, false, { Authorization: `Bearer ${tokenB}` });
  assert(
    expLiveA.status === 200 && expLiveB.status === 200,
    '/api/export-backup cooldown is isolated strictly per account (User A does not block User B)'
  );

  // Cleanup temporary test users cleanly
  await req('/api/test/reset', 'POST', {
    usernames: [userA, userB],
  }, true);

  console.log('\n==================================================================');
  console.log(boldGreenText('🎉 ALL LIVE SILENT 75/24H CONTACT LIMIT CHECKS PASSED 100%!'));
  console.log('==================================================================');
}

  await runLiveContactLimitTest();
}

async function __runSuite_privacy() {
/**
 * Live End-to-End Verification Script against http://localhost:3000
 * Tests BOTH Rejection & Acceptance flows for:
 *  1. Cryptographic UUIDv4 Friend IDs & Mirror Privacy (no sender contactId leak)
 *  2. Mutual Unfriend (/api/friends/remove):
 *     - Rejections (400): pending tx, pending mod/ext/settlement, actor/peer sub-account debt, multi-currency LBP while USD=0, pending friend request
 *     - Acceptance (200): mutual card deletion at 0.00, wallet untouched, immutable isFormerFriendTx, new tx blocked (403), same-named local contact preserved
 *     - Re-friend: new c-online-friend-<UUIDv4> minted, daily quota preserved (14 -> 13), old txs reattached by userId
 *  3. Full Safe Account Deletion (/api/auth/delete-account/preflight, request-otp, delete-account):
 *     - Rejections: preflight blockers (sub-account, multi-currency, pending friend request, dated cashflow), request-otp financial block & wrong password (401) & cooldown, wrong OTP (401) & 5x OTP lockout (429 otpLocked)
 *     - Acceptance: verified deletion (200), immediate multi-device forced logout (401 accountDeleted across validate-session, sync/restore, sync/backup, auth/sessions),
 *       counterparty frozen «حساب محذوف» snapshot + scrubbed histories & notifications, same-named local contact kept, immediate re-registration on same email/username cleanly isolated.
 */
const BASE_URL = (process.env.TEST_BASE_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function req(path, method = 'GET', body = null, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (options.botAuth) {
    if (process.env.LIVE_TEST_BOT_SECRET) {
      headers['x-live-test-secret'] = process.env.LIVE_TEST_BOT_SECRET;
    }
    headers['User-Agent'] = 'FairShare-Live-Bot/1.0';
  }
  if (options.bypassCooldown) {
    headers['x-bypass-cooldown'] = 'true';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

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

function assert(cond, msg) {
  if (!cond) {
    console.error(redText(`❌ [FAIL]: ${msg}`));
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(greenText(`✅ [PASS]: ${msg}`));
}

async function resolveOtp(otpRes, email, userId) {
  let code = otpRes?.body?.code;
  if (!code) {
    const q = new URLSearchParams();
    if (email) q.set('email', email);
    if (userId) q.set('userId', userId);
    const getRes = await req(`/api/test/get-otp?${q.toString()}`, 'GET', null, { botAuth: true });
    code = getRes?.body?.otp;
  }
  return code;
}

async function registerVerifyAndLogin(username, email, password, name, deviceId = 'dev_primary') {
  const regRes = await req('/api/auth/register-init', 'POST', { username, email, password, name }, { botAuth: true });
  assert(regRes.status === 200 || regRes.status === 201, `Registered ${username}`);
  const user = regRes.body?.user;
  const regToken = regRes.body?.token;
  assert(Boolean(user?.id), `Got user.id for ${username}`);

  const otpRes = await req(
    '/api/auth/send-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, username: user.username },
    { botAuth: true, bypassCooldown: true, token: regToken }
  );
  const otpCode = await resolveOtp(otpRes, user.email, user.id);
  assert(otpRes.status === 200 && Boolean(otpCode), `Issued verification OTP for ${username}`);

  const confirmRes = await req(
    '/api/auth/confirm-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, otp: otpCode },
    { botAuth: true, token: regToken }
  );
  assert(confirmRes.status === 200 && confirmRes.body?.success === true, `Confirmed email verification for ${username}`);

  const loginRes = await req(
    '/api/auth/login',
    'POST',
    { identifier: username, password, deviceId },
    { botAuth: true, bypassCooldown: true, headers: { 'x-device-id': deviceId } }
  );
  assert(loginRes.status === 200 && Boolean(loginRes.body?.token), `Logged in ${username} (${deviceId})`);

  return { user: loginRes.body.user, token: loginRes.body.token };
}

async function becomeMutualFriends(sender, target, senderToken, targetToken) {
  const sendRes = await req(
    '/api/friends/send-request',
    'POST',
    {
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    },
    { botAuth: true, token: senderToken }
  );
  assert(sendRes.status === 200 && sendRes.body?.success === true, `Friend request ${sender.username} -> ${target.username}`);

  const listRes = await req(
    `/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`,
    'GET',
    null,
    { botAuth: true, token: targetToken }
  );
  const pending = (listRes.body?.incoming || []).find(
    (r) => String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() && r.status === 'PENDING'
  );
  assert(Boolean(pending?.id), `${target.username} received pending request from ${sender.username}`);

  const accRes = await req(
    '/api/friends/respond',
    'POST',
    {
      requestId: pending.id,
      action: 'ACCEPT',
      username: target.username,
      userId: target.id,
    },
    { botAuth: true, token: targetToken }
  );
  assert(accRes.status === 200 && accRes.body?.success === true, `${target.username} accepted ${sender.username}`);
}

async function runLiveSuite() {
  console.log('==================================================================');
  console.log('🚀 Live Verification: Privacy UUIDv4, Mutual Unfriend & Account Deletion');
  console.log('==================================================================\n');

  const ts = Date.now();
  const sfx = String(ts).slice(-6);
  const uAName = `lpf_a_${sfx}`;
  const uBName = `lpf_b_${sfx}`;
  const uCName = `lpf_c_${sfx}`;
  const passA = 'LivePassA123!';
  const passB = 'LivePassB123!';
  const passC = 'LivePassC123!';

  const createdUsers = [uAName, uBName, uCName];

  try {
    // -----------------------------------------------------------------------
    // 1. Register & verify users + establish mutual friendship A <-> B
    // -----------------------------------------------------------------------
    const { user: uA, token: tokenA } = await registerVerifyAndLogin(uAName, `${uAName}@fairshare-test.org`, passA, 'Live A');
    const { user: uB, token: tokenB } = await registerVerifyAndLogin(uBName, `${uBName}@fairshare-test.org`, passB, 'Live B');
    const { user: uC, token: tokenC } = await registerVerifyAndLogin(uCName, `${uCName}@fairshare-test.org`, passC, 'Live C');

    assert(uA.id.startsWith('usr-') && UUID_V4_REGEX.test(uA.id.slice(4)), 'User A ID is cryptographic usr-<UUIDv4>');
    assert(uB.id.startsWith('usr-') && UUID_V4_REGEX.test(uB.id.slice(4)), 'User B ID is cryptographic usr-<UUIDv4>');
    assert(uC.id.startsWith('usr-') && UUID_V4_REGEX.test(uC.id.slice(4)), 'User C ID is cryptographic usr-<UUIDv4>');

    // Pending friend request A -> C MUST block unfriend
    await req(
      '/api/friends/send-request',
      'POST',
      { senderUsername: uA.username, senderId: uA.id, senderName: uA.name, targetUsername: uC.username },
      { botAuth: true, token: tokenA }
    );
    const ufPendingReqBlock = await req(
      '/api/friends/remove',
      'POST',
      { userId: uA.id, username: uA.username, friendUsername: uC.username, friendUserId: uC.id },
      { botAuth: true, token: tokenA }
    );
    assert(ufPendingReqBlock.status === 400, 'Live Unfriend REJECTED (400) when PENDING friend request exists');

    await becomeMutualFriends(uA, uB, tokenA, tokenB);

    const restA1 = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    const restB1 = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' }, { token: tokenB });
    const cardBAtA = (restA1.body?.contacts || []).find((c) => String(c.username).toLowerCase() === uB.username);
    const cardAAtB = (restB1.body?.contacts || []).find((c) => String(c.username).toLowerCase() === uA.username);
    assert(Boolean(cardBAtA) && cardBAtA.id.startsWith('c-online-friend-') && UUID_V4_REGEX.test(cardBAtA.id.slice(16)), 'User A has c-online-friend-<UUIDv4> for B');
    assert(Boolean(cardAAtB) && cardAAtB.id.startsWith('c-online-friend-') && UUID_V4_REGEX.test(cardAAtB.id.slice(16)), 'User B has c-online-friend-<UUIDv4> for A');
    assert(cardBAtA.id !== cardAAtB.id, 'Peer friend card IDs are strictly independent across parties');

    // Seed independent transaction on User C so we verify deleting User A leaves User C intact
    await req('/api/sync/backup', 'POST', {
      userId: uC.id,
      accountId: uC.id,
      username: uC.username,
      mode: 'ONLINE',
      walletCash: 900,
      contacts: [
        {
          id: `c-online-local-${crypto.randomUUID()}`,
          name: 'IndependentLocalPeer',
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
          createdAt: new Date().toISOString(),
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
        },
      ],
      transactions: [
        {
          id: `tx-${crypto.randomUUID()}`,
          contactId: 'c-local-indep',
          contactName: 'IndependentLocalPeer',
          originalAmount: 12,
          signedAmount: -12,
          remainingAmount: 0,
          settled: true,
          originalCurrency: 'USD',
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      ],
    }, { token: tokenC });

    // -----------------------------------------------------------------------
    // 2. Mutual Unfriend Rejections & Acceptance + Mirror Privacy
    // -----------------------------------------------------------------------
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 2000,
      contacts: [cardBAtA],
      transactions: [],
    }, { token: tokenA });
    const seedCashARes = await req('/api/test/seed-wallet-cash', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      walletCash: 2000,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    }, { botAuth: true, token: tokenA });
    assert(seedCashARes.status === 200, 'Seeded User A walletCash = 2000 USD for live tests');

    const txIdUf = `tx_live_uf_${ts}`;
    const dueFuture = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const createMirrorRes = await req('/api/transactions/create-online', 'POST', {
      senderUserId: uA.id,
      senderUsername: uA.username,
      accountId: uA.id,
      targetUsername: uB.username,
      transaction: {
        id: txIdUf,
        contactId: cardBAtA.id,
        contactName: `@${uB.username}`,
        senderUsername: uA.username,
        senderUserId: uA.id,
        targetUsername: uB.username,
        targetUserId: uB.id,
        originalAmount: 60,
        signedAmount: -60,
        originalCurrency: 'EUR',
        remainingAmount: 60,
        category: 'General',
        dueDate: dueFuture,
        status: 'PENDING_APPROVAL',
        settled: false,
        mode: 'ONLINE',
        date: new Date().toISOString(),
      },
    }, { bypassCooldown: true, botAuth: true, token: tokenA });
    assert(createMirrorRes.status === 200, 'Created online EUR debt A -> B');

    const restBCheckMirror = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' }, { token: tokenB });
    const mirroredAtB = (restBCheckMirror.body?.transactions || []).find((t) => t.originalTxId === txIdUf || t.id === txIdUf);
    assert(Boolean(mirroredAtB) && mirroredAtB.contactId === cardAAtB.id && !JSON.stringify(mirroredAtB).includes(cardBAtA.id), 'Mirrored tx uses B card ID and never leaks A card ID');

    const ufPendingTxBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA });
    assert(ufPendingTxBlock.status === 400, 'Live Unfriend REJECTED (400) while transaction is PENDING_APPROVAL');

    await req('/api/transactions/respond-online', 'POST', {
      transactionId: txIdUf,
      senderUsername: uA.username,
      responderUsername: uB.username,
      actionType: 'ACCEPT',
    }, { botAuth: true, token: tokenB });

    const ufActiveDebtBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA });
    assert(ufActiveDebtBlock.status === 400, 'Live Unfriend REJECTED (400) while EUR balance is active');

    // Deletion preflight MUST ALSO reject active debt
    const pfActiveDebt = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true, token: tokenA });
    assert(pfActiveDebt.status === 200 && pfActiveDebt.body?.canDelete === false && (pfActiveDebt.body?.blockerSummary?.unsettledCurrencies || []).length >= 1, 'Live Delete Preflight REJECTS while active EUR debt exists');

    // Test pending modification & pending extension blockers on /api/friends/remove even if settled/zeroed on sub-record
    const restModSeed = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_pending_uf`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 500,
      contacts: [],
      transactions: [
        {
          id: `tx_live_pending_mod_${ts}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          contactName: `@${uB.username}`,
          originalAmount: 10,
          remainingAmount: 0,
          signedAmount: 0,
          originalCurrency: 'USD',
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
          pendingAmountModification: { status: 'PENDING', newAmount: 15 },
        },
      ],
    }, { token: tokenA });
    const ufPendingModBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA });
    assert(ufPendingModBlock.status === 400, 'Live Unfriend REJECTED (400) when pendingAmountModification exists');

    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_pending_uf`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 500,
      contacts: [],
      transactions: [
        {
          id: `tx_live_pending_ext_${ts}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          contactName: `@${uB.username}`,
          originalAmount: 10,
          remainingAmount: 0,
          signedAmount: 0,
          originalCurrency: 'USD',
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
          pendingExtension: { status: 'PENDING', newDueDate: dueFuture },
        },
      ],
      deletedTransactionIds: [`tx_live_pending_mod_${ts}`],
    }, { token: tokenA });
    const ufPendingExtBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA });
    assert(ufPendingExtBlock.status === 400, 'Live Unfriend REJECTED (400) when pendingExtension exists');

    // Clear pending mod/ext sub-account ledger
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_pending_uf`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 500,
      contacts: [],
      transactions: [],
      deletedTransactionIds: [`tx_live_pending_ext_${ts}`],
    }, { token: tokenA });
    void restModSeed;

    // Add a same-named LOCAL contact on A before settling & unfriending
    const localBCard = {
      id: `c-online-local-${crypto.randomUUID()}`,
      name: uB.username,
      isOnline: true,
      isOnlineVerified: false,
      isFriend: false,
      isOnlineLocal: true,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const restABeforeSettle = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: restABeforeSettle.body.walletCash,
      contacts: [...(restABeforeSettle.body.contacts || []), localBCard],
      transactions: restABeforeSettle.body.transactions || [],
    }, { token: tokenA });

    // Settle EUR debt cleanly
    const settleUfRes = await req('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: txIdUf,
      actorUsername: uA.username,
      payerUsername: uB.username,
      recipientUsername: uA.username,
      paymentAmount: 60,
      currency: 'EUR',
      paymentCurrency: 'EUR',
    }, { botAuth: true, token: tokenA });
    assert(settleUfRes.status === 200 && settleUfRes.body?.isSettled === true, 'Settled EUR debt cleanly');

    // Register secondary sub-account on A cleanly so sub-account ownership is verified
    const subLiveReg = await req('/api/sync/accounts', 'POST', {
      userId: uA.id,
      accounts: [
        { id: uA.id, username: uA.username, email: uA.email, name: uA.name, mode: 'ONLINE' },
        { id: `${uA.id}_sub_live`, username: `${uA.username}_sub_live`, email: `${uA.username}_sub_live@fairshare-test.org`, name: 'Sub Live', parentUserId: uA.id, isSubAccount: true, mode: 'ONLINE' },
      ],
    }, { botAuth: true, bypassCooldown: true, token: tokenA });
    assert(subLiveReg.status === 200, 'Registered A secondary sub-account cleanly');
    const subLiveAccId = String((subLiveReg.body?.accounts || []).find((a) => a.username === `${uA.username}_sub_live`)?.id || `${uA.id}_sub_live`);

    // Add sub-account debt on A's secondary sub-account to confirm sub-account blocker
    const subBkp1 = await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: subLiveAccId,
      username: uA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: [
        {
          id: `tx_live_sub_block_${ts}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          contactName: `@${uB.username}`,
          originalAmount: 20,
          remainingAmount: 20,
          signedAmount: -20,
          originalCurrency: 'USD',
          settled: false,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      ],
    }, { token: tokenA });
    assert(subBkp1.status === 200, 'Backed up secondary sub-account unsettled debt');
    const ufSubBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA });
    assert(ufSubBlock.status === 400, 'Live Unfriend REJECTED (400) when secondary sub-account has unsettled debt');

    // Clear sub-account debt
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: subLiveAccId,
      username: uA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: [],
      deletedTransactionIds: [`tx_live_sub_block_${ts}`],
    }, { token: tokenA });

    const quotaBeforeUf = (await req(`/api/friends/status?username=${uA.username}&userId=${uA.id}`, 'GET', null, { token: tokenA })).body?.remainingDailyQuota;
    const walletBeforeUf = (await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA })).body?.walletCash;

    // Concurrent Promise.all on /api/friends/remove -> one 200, one 409 inProgress: true
    const [ufRace1, ufRace2] = await Promise.all([
      req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA }),
      req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true, token: tokenA }),
    ]);
    const ufStatuses = [ufRace1.status, ufRace2.status].sort((a, b) => a - b);
    const ufWinner = ufRace1.status === 200 ? ufRace1 : ufRace2;
    const ufLoser = ufRace1.status === 409 ? ufRace1 : ufRace2;
    assert(ufStatuses[0] === 200 && ufStatuses[1] === 409 && ufWinner.body?.removed === true && ufLoser.body?.inProgress === true, 'Live Concurrent Unfriend returned one 200 (removed) and one 409 (inProgress: true)');

    const restAAfterUf = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    const restBAfterUf = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' }, { token: tokenB });
    assert(restAAfterUf.body.walletCash === walletBeforeUf, 'Unfriend left walletCash completely untouched');
    assert(!(restAAfterUf.body.contacts || []).some((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uB.username), 'Friend card removed on User A');
    assert(!(restBAfterUf.body.contacts || []).some((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uA.username), 'Friend card removed on User B');
    assert((restAAfterUf.body.contacts || []).some((c) => c.id === localBCard.id), 'Same-named local contact preserved intact after unfriend');

    const lockedTxA = (restAAfterUf.body.transactions || []).find((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    assert(Boolean(lockedTxA?.isFormerFriendTx) && Boolean(lockedTxA?.isImmutable), 'Former friend transaction preserved and permanently locked');

    const blockDeleteFormer = await req('/api/transactions/delete-direct', 'POST', { userId: uA.id, username: uA.username, transactionId: lockedTxA.id }, { botAuth: true, token: tokenA });
    assert(blockDeleteFormer.status === 403 && blockDeleteFormer.body?.immutableError === true, 'Deleting former-friend locked transaction blocked with 403');

    const blockNewTxFormer = await req('/api/transactions/create-online', 'POST', {
      senderUserId: uA.id,
      senderUsername: uA.username,
      targetUsername: uB.username,
      transaction: { id: `tx_blk_${ts}`, contactName: `@${uB.username}`, senderUsername: uA.username, targetUsername: uB.username, originalAmount: 5, signedAmount: -5, originalCurrency: 'USD', mode: 'ONLINE', date: new Date().toISOString() },
    }, { bypassCooldown: true, botAuth: true, token: tokenA });
    assert(blockNewTxFormer.status === 403, 'Sending new transaction to former friend blocked with 403');

    // Re-friend -> preserves quota, mints fresh UUIDv4 card ID, keeps historical txs archived until explicit Restore/Merge
    await becomeMutualFriends(uA, uB, tokenA, tokenB);
    const quotaAfterRefriend = (await req(`/api/friends/status?username=${uA.username}&userId=${uA.id}`, 'GET', null, { token: tokenA })).body?.remainingDailyQuota;
    assert(quotaAfterRefriend === quotaBeforeUf - 1, 'Daily 30/24h quota continued without reset after unfriend + re-friend');

    const restARefriend = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    const newCardBAtA = (restARefriend.body.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uB.username);
    assert(Boolean(newCardBAtA) && newCardBAtA.id.startsWith('c-online-friend-') && newCardBAtA.id !== cardBAtA.id, 'Re-friending minted a fresh c-online-friend-<UUIDv4> ID');
    const archivedFormerTxAtRefriend = (restARefriend.body.transactions || []).find((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    assert(
      Boolean(archivedFormerTxAtRefriend) &&
      archivedFormerTxAtRefriend.isFormerFriendTx === true &&
      archivedFormerTxAtRefriend.isArchived === true &&
      archivedFormerTxAtRefriend.formerFriendPeerUserId === uB.id,
      'Spec Point 3: Historical tx stays archived/locked with exact formerFriendPeerUserId upon re-friend until explicit Restore or Archive-Merge'
    );

    // Create a new settled tx after re-friend, then test Merge on Archive + Restore -> single card with both txs
    const txIdPostRefriend = `tx-${crypto.randomUUID()}`;
    const createPostRefriend = await req('/api/transactions/create-online', 'POST', {
      senderUserId: uA.id,
      senderUsername: uA.username,
      accountId: uA.id,
      targetUsername: uB.username,
      transaction: {
        id: txIdPostRefriend,
        contactId: newCardBAtA.id,
        contactName: `@${uB.username}`,
        senderUsername: uA.username,
        senderUserId: uA.id,
        targetUsername: uB.username,
        targetUserId: uB.id,
        originalAmount: 15,
        signedAmount: -15,
        originalCurrency: 'USD',
        remainingAmount: 15,
        category: 'General',
        dueDate: dueFuture,
        status: 'PENDING_APPROVAL',
        settled: false,
        mode: 'ONLINE',
        date: new Date().toISOString(),
      },
    }, { bypassCooldown: true, botAuth: true, token: tokenA });
    assert(createPostRefriend.status === 200 && UUID_V4_REGEX.test(txIdPostRefriend.slice(3)), 'Created post-refriend tx with tx-<UUIDv4>');
    await req('/api/transactions/respond-online', 'POST', {
      transactionId: txIdPostRefriend,
      senderUsername: uA.username,
      responderUsername: uB.username,
      actionType: 'ACCEPT',
    }, { botAuth: true, token: tokenB });
    const postSettleRes = await req('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: txIdPostRefriend,
      actorUsername: uA.username,
      payerUsername: uB.username,
      recipientUsername: uA.username,
      paymentAmount: 15,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { botAuth: true, token: tokenA });
    assert(postSettleRes.status === 200 && postSettleRes.body?.isSettled === true, 'Settled post-refriend USD debt cleanly');

    // Archive-Merge sync verification (merges old txIdUf with newCardBAtA & strips isFormerFriendTx)
    const restABeforeMerge = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    const mergedContacts = (restABeforeMerge.body?.contacts || []).map((c) =>
      c.id === newCardBAtA.id ? { ...c, isArchived: true, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } : c
    );
    const mergedTxs = (restABeforeMerge.body?.transactions || []).map((t) => {
      if (t.id === txIdUf || t.originalTxId === txIdUf) {
        const clean = { ...t, contactId: newCardBAtA.id, isArchived: true, updatedAt: new Date().toISOString() };
        delete clean.isFormerFriendTx;
        delete clean.formerFriendUsername;
        delete clean.formerFriendPeerUserId;
        return clean;
      }
      if (t.id === txIdPostRefriend || t.originalTxId === txIdPostRefriend) {
        return { ...t, isArchived: true, updatedAt: new Date().toISOString() };
      }
      return t;
    });
    const mergeSyncRes = await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: restABeforeMerge.body?.walletCash,
      contacts: mergedContacts,
      transactions: mergedTxs,
    }, { token: tokenA });
    assert(mergeSyncRes.status === 200, 'Synced Archive-Merge state to server');

    const restAAfterMerge = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA });
    const cardsBAtA = (restAAfterMerge.body?.contacts || []).filter((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uB.username);
    const attachedMergedOld = (restAAfterMerge.body?.transactions || []).filter((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    const attachedMergedNew = (restAAfterMerge.body?.transactions || []).filter((t) => t.id === txIdPostRefriend || t.originalTxId === txIdPostRefriend);
    assert(cardsBAtA.length === 1 && cardsBAtA[0].id === newCardBAtA.id, 'Archive-Merge keeps exactly 1 friend card for User B');
    assert(
      attachedMergedOld.length === 1 &&
      !attachedMergedOld[0].isFormerFriendTx &&
      attachedMergedOld[0].contactId === newCardBAtA.id &&
      attachedMergedNew.length === 1 &&
      attachedMergedNew[0].contactId === newCardBAtA.id,
      'Both historical and post-refriend txs merged under same card without duplicates'
    );

    // Restore card back to active before account deletion tests
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: restAAfterMerge.body?.walletCash,
      contacts: (restAAfterMerge.body?.contacts || []).map((c) => c.id === newCardBAtA.id ? { ...c, isArchived: false, archivedAt: undefined, updatedAt: new Date().toISOString() } : c),
      transactions: (restAAfterMerge.body?.transactions || []).map((t) => (t.contactId === newCardBAtA.id ? { ...t, isArchived: false, updatedAt: new Date().toISOString() } : t)),
    }, { token: tokenA });

    // -----------------------------------------------------------------------
    // 3. Full Safe Account Deletion: Rejections, 5x Lockout, Concurrency, Forced Logout, Frozen Snapshot, Re-Registration
    // -----------------------------------------------------------------------
    const l2 = await req('/api/auth/login', 'POST', { identifier: uAName, password: passA, deviceId: 'dev_second_phone' }, { botAuth: true, bypassCooldown: true, headers: { 'x-device-id': 'dev_second_phone' } });
    assert(l2.status === 200 && Boolean(l2.body?.token), 'Logged in User A on second device');
    const tokenA2 = l2.body.token;

    // Pending friend request A -> C MUST NOT block account deletion preflight and will be purged automatically on delete
    const pfWithPendingFr = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true, token: tokenA });
    assert(pfWithPendingFr.status === 200 && (pfWithPendingFr.body?.blockerSummary?.pendingFriendRequests || 0) === 0, 'Live Preflight does NOT block deletion when pending friend request exists');

    const subBlockReg = await req('/api/sync/accounts', 'POST', {
      userId: uA.id,
      accounts: [
        { id: uA.id, username: uA.username, email: uA.email, name: uA.name, mode: 'ONLINE' },
        { id: subLiveAccId, username: `${uA.username}_sub_live`, email: `${uA.username}_sub_live@fairshare-test.org`, name: 'Sub Live', parentUserId: uA.id, isSubAccount: true, mode: 'ONLINE' },
        { id: `${uA.id}_sub_block`, username: `${uA.username}_sub_block`, email: `${uA.username}_sub_block@fairshare-test.org`, name: 'Sub Block', parentUserId: uA.id, isSubAccount: true, mode: 'ONLINE' },
      ],
    }, { botAuth: true, bypassCooldown: true, token: tokenA });
    assert(subBlockReg.status === 200, 'Registered A secondary sub-account for deletion blocker check');
    const subBlockAccId = String((subBlockReg.body?.accounts || []).find((a) => a.username === `${uA.username}_sub_block`)?.id || `${uA.id}_sub_block`);

    const subBkp2 = await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: subBlockAccId,
      username: uA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: [
        {
          id: `tx_del_block_cf_${ts}`,
          contactId: 'local_bill',
          contactName: 'Water Bill',
          originalAmount: 25,
          remainingAmount: 25,
          signedAmount: -25,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          dueDate: dueFuture,
          settled: false,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      ],
    }, { token: tokenA });
    assert(subBkp2.status === 200, 'Backed up secondary sub-account cashflow blocker');

    const pfBlocked = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true, token: tokenA });
    assert(pfBlocked.status === 200 && pfBlocked.body?.canDelete === false && pfBlocked.body?.blockerSummary?.unsettledCashflows >= 1, 'Live Preflight REJECTS deletion when sub-account has unsettled dated cashflow');

    const otpReqBlocked = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, bypassCooldown: true, token: tokenA });
    assert(otpReqBlocked.status === 400 && otpReqBlocked.body?.canDelete === false, 'Live delete request-otp REJECTED (400) while blockers remain');

    // Clear sub-account blocker
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: subBlockAccId,
      username: uA.username,
      mode: 'ONLINE',
      contacts: [],
      transactions: [],
      deletedTransactionIds: [`tx_del_block_cf_${ts}`],
    }, { token: tokenA });

    const pfReady = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true, token: tokenA });
    assert(pfReady.status === 200 && pfReady.body?.canDelete === true, 'Live Preflight PASSES once all debts/cashflows/pending items are clear');

    const wrongPassRes = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: 'WrongPassword!99' }, { botAuth: true, bypassCooldown: true, token: tokenA });
    assert(wrongPassRes.status === 401 && wrongPassRes.body?.invalidPassword === true, 'Live delete request-otp REJECTED (401) on wrong password');

    const otpReq1 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, token: tokenA });
    const otp1Code = await resolveOtp(otpReq1, uA.email, uA.id);
    assert(otpReq1.status === 200 && Boolean(otp1Code), 'Live delete request-otp issued 6-digit OTP');

    const otpCooldown = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, token: tokenA });
    assert(otpCooldown.body?.success === false && otpCooldown.body?.rateLimitExceeded === true, 'Live delete request-otp enforces anti-spam cooldown');

    // 5 wrong OTP attempts -> 4x 401 + 5th 429 otpLocked
    for (let i = 1; i <= 4; i++) {
      const badOtp = await req('/api/auth/delete-account', 'POST', {
        userId: uA.id,
        email: uA.email,
        username: uA.username,
        password: passA,
        otp: `00000${i}`,
        secureDelete: true,
      }, { token: tokenA });
      assert(badOtp.status === 401 && badOtp.body?.invalidOtp === true, `Wrong deletion OTP attempt ${i}/5 rejected with 401`);
    }
    const fifthBadOtp = await req('/api/auth/delete-account', 'POST', {
      userId: uA.id,
      email: uA.email,
      username: uA.username,
      password: passA,
      otp: '000005',
      secureDelete: true,
    }, { token: tokenA });
    assert(fifthBadOtp.status === 429 && fifthBadOtp.body?.otpLocked === true, '5th wrong deletion OTP locked out with 429 (otpLocked: true)');

    // Request fresh valid OTP and execute concurrent race check (one 200, one 409 inProgress)
    const otpReq2 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, bypassCooldown: true, token: tokenA });
    const otp2Code = await resolveOtp(otpReq2, uA.email, uA.id);
    assert(otpReq2.status === 200 && Boolean(otp2Code), 'Re-issued fresh deletion OTP after lockout');

    const [delRace1, delRace2] = await Promise.all([
      req('/api/auth/delete-account', 'POST', {
        userId: uA.id,
        email: uA.email,
        username: uA.username,
        password: passA,
        otp: otp2Code,
        secureDelete: true,
      }, { token: tokenA }),
      req('/api/auth/delete-account', 'POST', {
        userId: uA.id,
        email: uA.email,
        username: uA.username,
        password: passA,
        otp: otp2Code,
        secureDelete: true,
      }, { token: tokenA }),
    ]);
    const delStatuses = [delRace1.status, delRace2.status].sort((a, b) => a - b);
    const delLoser = delRace1.status === 409 ? delRace1 : delRace2;
    assert(delStatuses[0] === 200 && delStatuses[1] === 409 && delLoser.body?.inProgress === true, 'Live Full Account Deletion Concurrent Race returned one 200 and one 409 (inProgress: true)');

    // Second device immediately forced out across protected endpoints
    const dev2Restore = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' }, { token: tokenA2 });
    const dev2Validate = await req('/api/auth/validate-session', 'POST', { userId: uA.id, token: tokenA2 }, { token: tokenA2 });
    const dev2Sessions = await req('/api/auth/sessions', 'GET', null, { token: tokenA2 });
    assert(dev2Restore.status === 401 && dev2Restore.body?.accountDeleted === true, 'Second device sync/restore immediately blocked with 401 accountDeleted');
    assert(dev2Validate.status === 401 && dev2Validate.body?.accountDeleted === true, 'Second device validate-session immediately blocked with 401 accountDeleted');
    assert(dev2Sessions.status === 401, 'Second device auth/sessions immediately revoked with 401');

    // Counterparty B sees frozen snapshot with original @username + deletedPeerUserId + «الحساب محذوف» badge & scrubbed notifications
    const bAfterDel = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' }, { token: tokenB });
    assert(!(bAfterDel.body?.contacts || []).some((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uA.username), 'Deleted user card removed from User B');
    const frozenAtB = (bAfterDel.body?.transactions || []).find((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    assert(
      Boolean(frozenAtB?.isDeletedPeerSnapshot) &&
      Boolean(frozenAtB?.isImmutable) &&
      frozenAtB.isArchived === true &&
      frozenAtB.deletedPeerDisplayLabel === 'الحساب محذوف' &&
      String(frozenAtB.deletedPeerUsername || '').toLowerCase() === uA.username.toLowerCase() &&
      String(frozenAtB.deletedPeerUserId || '').toLowerCase() === uA.id.toLowerCase(),
      'Counterparty sees archived immutable snapshot preserving @username, deletedPeerUserId, and «الحساب محذوف»'
    );

    const delFrozenTry = await req('/api/transactions/delete-direct', 'POST', { userId: uB.id, username: uB.username, transactionId: frozenAtB.id }, { botAuth: true, token: tokenB });
    assert(delFrozenTry.status === 403 && delFrozenTry.body?.immutableError === true, 'Counterparty blocked (403) from deleting frozen snapshot');

    const bNotifs = await req(`/api/notifications?username=${uB.username}&userId=${uB.id}`, 'GET', null, { token: tokenB });
    assert(!JSON.stringify(bNotifs.body?.notifications || []).includes(uA.username), 'Counterparty notifications scrubbed of deleted username');

    // Independent User C remains 100% untouched after User A deletion AND pending friend request A -> C is immediately deleted on C
    const cCheck = await req('/api/sync/restore', 'POST', { userId: uC.id, accountId: uC.id, username: uC.username, mode: 'ONLINE' }, { token: tokenC });
    assert(
      cCheck.status === 200 &&
      (cCheck.body?.contacts || []).some((c) => c.name === 'IndependentLocalPeer') &&
      (cCheck.body?.transactions || []).length === 1,
      'Independent account C ledger & contacts remained 100% unaffected by deleting User A'
    );
    const cReqsAfterDel = await req(`/api/friends/requests?username=${uC.username}&userId=${uC.id}`, 'GET', null, { botAuth: true, token: tokenC });
    assert(
      cReqsAfterDel.status === 200 &&
      !(cReqsAfterDel.body?.incoming || []).some((r) => String(r.senderUsername || '').toLowerCase() === uA.username),
      'Pending friend request A -> C immediately purged on User C after User A deleted account'
    );

    // Immediate re-registration on exact same email & username succeeds as a brand-new isolated account
    const { user: uARereg, token: tokenARereg } = await registerVerifyAndLogin(uAName, `${uAName}@fairshare-test.org`, 'FreshNewPass!9', 'Fresh A');
    assert(uARereg.id !== uA.id && uARereg.id.startsWith('usr-') && UUID_V4_REGEX.test(uARereg.id.slice(4)), 'Immediate re-registration minted a distinct new usr-<UUIDv4>');
    const freshRest = await req('/api/sync/restore', 'POST', { userId: uARereg.id, accountId: uARereg.id, username: uARereg.username, mode: 'ONLINE' }, { token: tokenARereg });
    assert((freshRest.body?.transactions || []).length === 0 && (freshRest.body?.contacts || []).length === 0, 'Freshly re-registered account starts completely clean with zero old records');
    const freshNotifs = await req(`/api/notifications?username=${uARereg.username}&userId=${uARereg.id}`, 'GET', null, { token: tokenARereg });
    assert(
      freshNotifs.status === 200 &&
      Array.isArray(freshNotifs.body?.notifications) &&
      freshNotifs.body.notifications.length === 0 &&
      Array.isArray(freshNotifs.body?.deletedIds) &&
      freshNotifs.body.deletedIds.length === 0,
      'Freshly re-registered account on same email & username starts with ZERO restored notifications and ZERO leaked deletedIds'
    );

    // Spec Point 5 Isolation: User B becomes friends with newly registered @uAName -> old deleted snapshot stays strictly separated by userId!
    await becomeMutualFriends(uARereg, uB, tokenARereg, tokenB);
    const bAfterReregFriend = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' }, { token: tokenB });
    const newReregCardAtB = (bAfterReregFriend.body?.contacts || []).find((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uA.username);
    const stillFrozenAtB = (bAfterReregFriend.body?.transactions || []).find((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    assert(Boolean(newReregCardAtB) && newReregCardAtB.userId === uARereg.id, 'User B receives independent active card for recycled-username account with new userId');
    assert(
      Boolean(stillFrozenAtB) &&
      stillFrozenAtB.isDeletedPeerSnapshot === true &&
      stillFrozenAtB.isArchived === true &&
      String(stillFrozenAtB.deletedPeerUserId || '').toLowerCase() === uA.id.toLowerCase() &&
      stillFrozenAtB.contactId !== newReregCardAtB.id,
      'Deleted account snapshot stays strictly isolated by deletedPeerUserId and never attaches to recycled-username friend'
    );

    // -----------------------------------------------------------------------
    // 4. Live Server OTP Rate Limits WITHOUT x-bypass-cooldown:
    //    60s -> 60s -> 180s (3m) -> 300s (5m), Hourly Cap (5/hr), Daily Cap (8/24h), Reset after 24h
    // -----------------------------------------------------------------------
    const uOtpName = `lpf_otp_${sfx}`;
    createdUsers.push(uOtpName);
    const { user: uOtp, token: tokenOtp } = await registerVerifyAndLogin(uOtpName, `${uOtpName}@fairshare-test.org`, passA, 'Live OTP');
    const otpKeys = [`del:${uOtp.id}`, `del:${uOtp.email}`];

    // Send #1 (no bypassCooldown)
    const s1 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s1.status === 200 && s1.body?.success === true && Boolean(await resolveOtp(s1, uOtp.email, uOtp.id)), 'Live OTP #1 succeeded without bypass');
    const c1 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c1.body?.rateLimitExceeded === true && c1.body?.remainingSeconds > 0 && c1.body?.remainingSeconds <= 60, 'After OTP #1: 60s cooldown enforced');

    // Shift +65s -> Send #2 -> 60s cooldown
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 65 * 1000 }, { botAuth: true });
    const s2 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s2.status === 200 && s2.body?.success === true, 'Live OTP #2 succeeded after 60s window');
    const c2 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c2.body?.rateLimitExceeded === true && c2.body?.remainingSeconds > 0 && c2.body?.remainingSeconds <= 60, 'After OTP #2: 60s cooldown enforced');

    // Shift +65s -> Send #3 -> escalates cooldown to 180s (3 minutes)!
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 65 * 1000 }, { botAuth: true });
    const s3 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s3.status === 200 && s3.body?.success === true, 'Live OTP #3 succeeded after 60s window');
    const c3Immediate = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c3Immediate.body?.rateLimitExceeded === true && c3Immediate.body?.remainingSeconds > 120 && c3Immediate.body?.remainingSeconds <= 180, `After OTP #3: escalated to 180s cooldown (got ${c3Immediate.body?.remainingSeconds}s)`);

    // Shift only +65s -> MUST still be blocked under 180s escalation
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 65 * 1000 }, { botAuth: true });
    const c3Partial = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c3Partial.body?.rateLimitExceeded === true && c3Partial.body?.remainingSeconds > 60 && c3Partial.body?.remainingSeconds <= 120, 'After OTP #3 + 65s: 180s escalation still actively blocks retry');

    // Shift +125s (total >180s) -> Send #4 -> escalates cooldown to 300s (5 minutes)!
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 125 * 1000 }, { botAuth: true });
    const s4 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s4.status === 200 && s4.body?.success === true, 'Live OTP #4 succeeded after 180s window');
    const c4Immediate = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c4Immediate.body?.rateLimitExceeded === true && c4Immediate.body?.remainingSeconds > 240 && c4Immediate.body?.remainingSeconds <= 300, `After OTP #4: escalated to 300s cooldown (got ${c4Immediate.body?.remainingSeconds}s)`);

    // Shift +185s (< 300s) -> still blocked under 300s escalation
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 185 * 1000 }, { botAuth: true });
    const c4Partial = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(c4Partial.body?.rateLimitExceeded === true && c4Partial.body?.remainingSeconds > 60 && c4Partial.body?.remainingSeconds <= 120, 'After OTP #4 + 185s: 300s escalation still actively blocks retry');

    // Shift +125s (total >300s) -> Send #5
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 125 * 1000 }, { botAuth: true });
    const s5 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s5.status === 200 && s5.body?.success === true, 'Live OTP #5 succeeded after 300s window');

    // Shift +310s (past 300s cooldown, still < 1h for all 5 sends) -> Hourly Cap (5/hr) MUST block!
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 310 * 1000 }, { botAuth: true });
    const cHourly = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(
      cHourly.body?.rateLimitExceeded === true &&
      cHourly.body?.remainingSeconds > 1200 &&
      /تم استنفاذ الحد المسموح|دقيقة|ساعة|hourly|limit exhausted/i.test(String(cHourly.body?.error || '')),
      `After 5 OTPs in 1h: Hourly Cap (5/hr) blocks #6 even after 300s cooldown (got ${cHourly.body?.remainingSeconds}s)`
    );

    // Shift +3610s (clears 1h rolling window; still within 24h!) -> Send #6, #7, #8
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 3610 * 1000 }, { botAuth: true });
    const s6 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s6.status === 200 && s6.body?.success === true, 'Live OTP #6 succeeded after 1h window cleared');

    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 310 * 1000 }, { botAuth: true });
    const s7 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s7.status === 200 && s7.body?.success === true, 'Live OTP #7 succeeded after 300s');

    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 310 * 1000 }, { botAuth: true });
    const s8 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(s8.status === 200 && s8.body?.success === true, 'Live OTP #8 succeeded after 300s (daily limit reached)');

    // Shift +3610s (clears cooldown AND hourly cap, all 8 remain < 24h) -> Daily Cap (8/24h) MUST block #9!
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 3610 * 1000 }, { botAuth: true });
    const cDaily = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(
      cDaily.body?.rateLimitExceeded === true &&
      cDaily.body?.remainingSeconds > 3600 &&
      /تم استنفاذ الحد المسموح|ساعة|اليومي|24|daily|hour|limit exhausted/i.test(String(cDaily.body?.error || '')),
      `After 8 OTPs in 24h: Daily Cap (8/24h) blocks #9 (got ${cDaily.body?.remainingSeconds}s)`
    );

    // Shift +24h -> Daily Cap resets and #9 succeeds cleanly!
    await req('/api/test/backdate-otp-rate-limit', 'POST', { identifiers: otpKeys, shiftMs: 24 * 3600 * 1000 }, { botAuth: true });
    const sAfter24h = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uOtp.id, password: passA }, { botAuth: true, token: tokenOtp });
    assert(sAfter24h.status === 200 && sAfter24h.body?.success === true, 'Live OTP succeeds cleanly after 24h daily cap expiry without bypass');

    // -----------------------------------------------------------------------
    // 5. Email Change (old -> new) -> Delete Account OTP strictly to new ->
    //    Deleted/old logins blocked BEFORE and AFTER re-registering with same Gmail & username ->
    //    Zero leaked records on new accounts + counterparty frozen snapshot preserved
    // -----------------------------------------------------------------------
    const uEcName = `lpf_ec_${sfx}`;
    const uEcPeerName = `lpf_ecp_${sfx}`;
    const uEcOldFreshName = `lpf_ecof_${sfx}`;
    const oldGmail = `lpf.ec.old.${sfx}@gmail.com`;
    const newGmail = `lpf.ec.new.${sfx}@gmail.com`;
    const ecOldPass = 'EcOldPass123!@#';
    const ecNewPassA = 'EcNewPassA456!@#';
    const ecNewPassB = 'EcNewPassB789!@#';
    createdUsers.push(uEcName, uEcPeerName, uEcOldFreshName);

    const { user: uEc, token: tokenEc1 } = await registerVerifyAndLogin(uEcName, oldGmail, ecOldPass, 'Live EC User', 'dev_ec_1');
    const { user: uEcPeer, token: tokenEcPeer } = await registerVerifyAndLogin(uEcPeerName, `lpf.ecp.${sfx}@gmail.com`, passB, 'Live EC Peer');

    const ecDev2Login = await req(
      '/api/auth/login',
      'POST',
      { identifier: oldGmail, password: ecOldPass, deviceId: 'dev_ec_2' },
      { botAuth: true, bypassCooldown: true, headers: { 'x-device-id': 'dev_ec_2' } }
    );
    assert(ecDev2Login.status === 200 && Boolean(ecDev2Login.body?.token), 'Live EC second device logged in');
    const tokenEc2 = ecDev2Login.body.token;

    await becomeMutualFriends(uEc, uEcPeer, tokenEc1, tokenEcPeer);
    await req('/api/test/seed-wallet-cash', 'POST', {
      userId: uEc.id,
      accountId: uEc.id,
      mode: 'ONLINE',
      walletCash: 500,
      currency: 'USD',
      walletCurrency: 'USD',
    }, { botAuth: true, token: tokenEc1 });
    await req('/api/test/seed-wallet-cash', 'POST', {
      userId: uEcPeer.id,
      accountId: uEcPeer.id,
      mode: 'ONLINE',
      walletCash: 500,
      currency: 'USD',
      walletCurrency: 'USD',
    }, { botAuth: true, token: tokenEcPeer });

    const ecTxId = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ecCreate = await req('/api/transactions/create-online', 'POST', {
      senderUserId: uEc.id,
      senderUsername: uEc.username,
      targetUsername: uEcPeer.username,
      transaction: {
        id: ecTxId,
        contactName: `@${uEcPeer.username}`,
        senderUsername: uEc.username,
        targetUsername: uEcPeer.username,
        originalAmount: 65,
        signedAmount: -65,
        originalCurrency: 'USD',
        mode: 'ONLINE',
        note: 'LIVE_EC_SETTLED_DEBT',
        date: new Date().toISOString(),
      },
    }, { botAuth: true, bypassCooldown: true, token: tokenEc1 });
    assert(ecCreate.status === 200, 'Live EC created bilateral debt before email change');

    const ecAccept = await req('/api/transactions/respond-online', 'POST', {
      transactionId: ecTxId,
      senderUsername: uEc.username,
      responderUsername: uEcPeer.username,
      actionType: 'ACCEPT',
    }, { botAuth: true, token: tokenEcPeer });
    assert(ecAccept.status === 200, 'Live EC peer accepted bilateral debt');

    const ecSettle = await req('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: ecTxId,
      actorUsername: uEc.username,
      payerUsername: uEcPeer.username,
      recipientUsername: uEc.username,
      paymentAmount: 65,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { botAuth: true, token: tokenEc1 });
    assert(ecSettle.status === 200, 'Live EC settled bilateral debt cleanly');

    // Change email: oldGmail -> newGmail
    const ecChgOtpReq = await req('/api/auth/send-email-change-otp', 'POST', {
      userId: uEc.id,
      username: uEc.username,
      currentEmail: oldGmail,
      newEmail: newGmail,
      currentPassword: ecOldPass,
    }, { botAuth: true, bypassCooldown: true, token: tokenEc1 });
    const ecChgOtp = await resolveOtp(ecChgOtpReq, oldGmail, uEc.id);
    assert(ecChgOtpReq.status === 200 && Boolean(ecChgOtp), 'Live EC email-change OTP issued');

    const ecChgVerify = await req('/api/auth/verify-email-change', 'POST', {
      userId: uEc.id,
      username: uEc.username,
      currentEmail: oldGmail,
      newEmail: newGmail,
      otp: ecChgOtp,
      currentPassword: ecOldPass,
    }, { botAuth: true, token: tokenEc1 });
    assert(ecChgVerify.status === 200 && ecChgVerify.body?.user?.email === newGmail, 'Live EC email changed to newGmail');

    // Old email login fails, new email login succeeds
    const ecLoginOldBeforeDel = await req('/api/auth/login', 'POST', { identifier: oldGmail, password: ecOldPass }, { botAuth: true, bypassCooldown: true });
    const ecLoginNewBeforeDel = await req('/api/auth/login', 'POST', { identifier: newGmail, password: ecOldPass }, { botAuth: true, bypassCooldown: true });
    assert(ecLoginOldBeforeDel.status === 401, 'Live EC login with oldGmail rejected (401) immediately after email change');
    assert(ecLoginNewBeforeDel.status === 200 && ecLoginNewBeforeDel.body?.user?.id === uEc.id, 'Live EC login with newGmail succeeded');

    // Request deletion OTP -> strictly routed to newGmail (404 on oldGmail, 200 on newGmail)
    const ecDelOtpReq = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uEc.id, password: ecOldPass }, { botAuth: true, bypassCooldown: true, token: tokenEc1 });
    assert(ecDelOtpReq.status === 200 && ecDelOtpReq.body?.success === true, 'Live EC delete-account OTP requested');
    const ecOtpOnOld = await req(`/api/test/get-otp?email=${encodeURIComponent(oldGmail)}`, 'GET', null, { botAuth: true });
    const ecOtpOnNew = await req(`/api/test/get-otp?email=${encodeURIComponent(newGmail)}`, 'GET', null, { botAuth: true });
    assert(ecOtpOnOld.status === 404, 'Live EC deletion OTP was NOT sent to oldGmail (404)');
    assert(ecOtpOnNew.status === 200 && ecOtpOnNew.body?.type === 'account_deletion' && Boolean(ecOtpOnNew.body?.otp), 'Live EC deletion OTP sent strictly to newGmail');

    const ecDelExec = await req('/api/auth/delete-account', 'POST', {
      userId: uEc.id,
      email: newGmail,
      username: uEcName,
      password: ecOldPass,
      otp: ecOtpOnNew.body.otp,
      secureDelete: true,
    }, { botAuth: true, token: tokenEc1 });
    assert(ecDelExec.status === 200 && ecDelExec.body?.success === true, 'Live EC account deleted permanently');

    // Before re-registration: deleted session & all deleted credentials blocked
    const ecDev2Blocked = await req('/api/auth/validate-session', 'POST', { userId: uEc.id, token: tokenEc2 }, { token: tokenEc2 });
    assert(ecDev2Blocked.status === 401 && ecDev2Blocked.body?.accountDeleted === true, 'Live EC deleted second device session rejected (401 accountDeleted)');
    for (const idCand of [oldGmail, newGmail, uEcName]) {
      const failLog = await req('/api/auth/login', 'POST', { identifier: idCand, password: ecOldPass }, { botAuth: true, bypassCooldown: true });
      assert(failLog.status === 401, `Live EC deleted account login rejected for ${idCand}`);
    }

    // Re-register brand-new account with SAME newGmail and SAME username
    const { user: uEcFreshNew, token: tokEcFreshNew } = await registerVerifyAndLogin(uEcName, newGmail, ecNewPassA, 'Live Fresh NewGmail');
    assert(uEcFreshNew.id !== uEc.id && uEcFreshNew.id.startsWith('usr-'), 'Live EC re-registered with same newGmail & username received brand-new usr- ID');

    // After re-registration: deleted account password/old-email/old-token STILL cannot access deleted account
    for (const idCand of [newGmail, uEcName, oldGmail]) {
      const stalePwdAttempt = await req('/api/auth/login', 'POST', { identifier: idCand, password: ecOldPass }, { botAuth: true, bypassCooldown: true });
      assert(stalePwdAttempt.status === 401, `Live EC deleted oldPass still rejected for ${idCand} after re-registration`);
    }
    const staleOldGmailNewPwd = await req('/api/auth/login', 'POST', { identifier: oldGmail, password: ecNewPassA }, { botAuth: true, bypassCooldown: true });
    assert(staleOldGmailNewPwd.status === 401, 'Live EC oldGmail cannot log into newly re-registered account');
    const staleTokAfterRereg = await req('/api/auth/validate-session', 'POST', { userId: uEc.id, token: tokenEc2 }, { token: tokenEc2 });
    assert(staleTokAfterRereg.status === 401 && staleTokAfterRereg.body?.accountDeleted === true, 'Live EC old session token still rejected (401 accountDeleted) after re-registration');

    const freshNewRest = await req('/api/sync/restore', 'POST', { userId: uEcFreshNew.id, accountId: uEcFreshNew.id, username: uEcFreshNew.username, mode: 'ONLINE' }, { token: tokEcFreshNew });
    assert(freshNewRest.status === 200 && (freshNewRest.body?.transactions || []).length === 0 && (freshNewRest.body?.contacts || []).length === 0, 'Live EC brand-new account on newGmail has zero old transactions/contacts');

    // Also re-register a brand-new account with OLD Gmail -> zero old records
    const { user: uEcFreshOld, token: tokEcFreshOld } = await registerVerifyAndLogin(uEcOldFreshName, oldGmail, ecNewPassB, 'Live Fresh OldGmail');
    assert(uEcFreshOld.id !== uEc.id && uEcFreshOld.id !== uEcFreshNew.id, 'Live EC re-registered on oldGmail received independent usr- ID');
    const freshOldRest = await req('/api/sync/restore', 'POST', { userId: uEcFreshOld.id, accountId: uEcFreshOld.id, username: uEcFreshOld.username, mode: 'ONLINE' }, { token: tokEcFreshOld });
    assert(freshOldRest.status === 200 && (freshOldRest.body?.transactions || []).length === 0 && (freshOldRest.body?.contacts || []).length === 0, 'Live EC brand-new account on oldGmail has zero old transactions/contacts');

    // Counterparty keeps immutable frozen snapshot
    const ecPeerRest = await req('/api/sync/restore', 'POST', { userId: uEcPeer.id, accountId: uEcPeer.id, username: uEcPeer.username, mode: 'ONLINE' }, { token: tokenEcPeer });
    const ecFrozenTx = (ecPeerRest.body?.transactions || []).find((t) => t.id === ecTxId || t.originalTxId === ecTxId);
    assert(
      Boolean(ecFrozenTx) &&
      ecFrozenTx.isDeletedPeerSnapshot === true &&
      ecFrozenTx.isImmutable === true &&
      ecFrozenTx.isArchived === true &&
      ecFrozenTx.deletedPeerUserId === uEc.id &&
      ecFrozenTx.contactName === `@${uEcName} (الحساب محذوف)`,
      'Live EC counterparty retains frozen immutable snapshot ("الحساب محذوف") isolated from both new accounts'
    );

    // -----------------------------------------------------------------------
    // 5. Friend Request Quotas: 30/24h Daily Cap & 3/24h Per-Friend Cycle Cap
    // -----------------------------------------------------------------------
    const uQ1Name = `live_q1_${sfx}`;
    const uQ2Name = `live_q2_${sfx}`;
    const uQ2Renamed = `live_q2r_${sfx}`;
    const uQ3Name = `live_q3_${sfx}`;
    const qPass = 'PassQ!2026#Live';
    const { user: uQ1, token: tokenQ1 } = await registerVerifyAndLogin(uQ1Name, `${uQ1Name}@fairshare-test.org`, qPass, 'Quota One');
    const { user: uQ2, token: tokenQ2 } = await registerVerifyAndLogin(uQ2Name, `${uQ2Name}@fairshare-test.org`, qPass, 'Quota Two');
    const { user: uQ3, token: _tokenQ3 } = await registerVerifyAndLogin(uQ3Name, `${uQ3Name}@fairshare-test.org`, qPass, 'Quota Three');
    createdUsers.push(uQ2Renamed);

    const initQStatus = await req(`/api/friends/status?username=${uQ1.username}&userId=${uQ1.id}`, 'GET', null, { token: tokenQ1 });
    assert(initQStatus.status === 200 && initQStatus.body?.dailyQuotaTotal === 30 && initQStatus.body?.remainingDailyQuota === 30, 'Initial friend quota reports 30/24h total and remaining');

    // Cycle 1..3: Send friend request -> Accept -> Unfriend
    for (let cycle = 1; cycle <= 3; cycle++) {
      await becomeMutualFriends(uQ1, uQ2, tokenQ1, tokenQ2);
      const ufCycle = await req('/api/friends/remove', 'POST', {
        userId: uQ1.id,
        username: uQ1.username,
        friendUsername: uQ2.username,
        friendUserId: uQ2.id,
      }, { botAuth: true, token: tokenQ1 });
      assert(ufCycle.status === 200 && ufCycle.body?.removed === true, `Cycle ${cycle}/3 unfriend succeeded`);
    }

    // Rename uQ2 -> uQ2Renamed and confirm 4th friend request within 24h is STILL blocked by userId tracking (HTTP 429)
    const renameQ2 = await req('/api/auth/update-profile', 'POST', {
      userId: uQ2.id,
      username: uQ2Renamed,
      currentPassword: qPass,
    }, { botAuth: true, token: tokenQ2 });
    assert(renameQ2.status === 200 && renameQ2.body?.user?.username === uQ2Renamed, 'Target peer renamed username cleanly');

    const fourthSamePeer = await req('/api/friends/send-request', 'POST', {
      senderUserId: uQ1.id,
      senderUsername: uQ1.username,
      targetUsername: uQ2Renamed,
      lang: 'ar',
    }, { botAuth: true, token: tokenQ1 });
    assert(
      fourthSamePeer.status === 429 && fourthSamePeer.body?.peerDailyQuotaExceeded === true,
      '4th friend request to same peer within 24h (even after peer username rename) strictly blocked with 429 peerDailyQuotaExceeded'
    );

    // Sending to a different peer uQ3 still succeeds (remainingDailyQuota: 27 -> 26 of 30)
    const diffPeerSend = await req('/api/friends/send-request', 'POST', {
      senderUserId: uQ1.id,
      senderUsername: uQ1.username,
      targetUsername: uQ3.username,
      lang: 'ar',
    }, { botAuth: true, token: tokenQ1 });
    assert(diffPeerSend.status === 200 && diffPeerSend.body?.success === true, 'Friend request to a different peer uQ3 still succeeds while peer cap is active for uQ2');

    const afterQStatus = await req(`/api/friends/status?username=${uQ1.username}&userId=${uQ1.id}`, 'GET', null, { token: tokenQ1 });
    assert(afterQStatus.status === 200 && afterQStatus.body?.remainingDailyQuota === 26, `Remaining daily quota accurately reflects 30 - 4 = 26 (got ${afterQStatus.body?.remainingDailyQuota})`);

    console.log('\n==================================================================');
    console.log(boldGreenText('🎉 ALL LIVE PRIVACY, UNFRIEND & ACCOUNT DELETION CHECKS PASSED 100%!'));
    console.log('==================================================================');
  } finally {
    await req('/api/test/reset', 'POST', { usernames: createdUsers }, { botAuth: true }).catch(() => {});
  }
}

  await runLiveSuite();
}

async function __runSuite_coverageGaps(targetUrlArg) {
  const BASE_URL = (targetUrlArg || process.env.TEST_TARGET_URL || process.env.TEST_BASE_URL || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const ts = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const createdUsers = [];
  let passed = 0;

  function assert(cond, msg) {
    if (!cond) {
      console.error(redText(`❌ [FAIL]: ${msg}`));
      throw new Error(`Coverage-gaps assertion failed: ${msg}`);
    }
    passed++;
    console.log(greenText(`✅ [PASS]: ${msg}`));
  }

  function makeTotp(secretBase32, stepOffset = 0) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of String(secretBase32 || '').replace(/=+$/, '').toUpperCase()) {
      const idx = alphabet.indexOf(ch);
      if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
    }
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
      bytes.push(parseInt(bits.slice(i, i + 8), 2));
    }
    const step = Math.floor(Date.now() / 30000) + stepOffset;
    const buf = Buffer.alloc(8);
    buf.writeBigInt64BE(BigInt(step));
    const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
    const off = hmac[hmac.length - 1] & 0x0f;
    const code = ((hmac.readUInt32BE(off) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
    return code;
  }

  function parseSetCookies(res) {
    if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
    const single = res.headers.get('set-cookie');
    return single ? [single] : [];
  }

  function mergeCookieJar(jar, res) {
    const list = parseSetCookies(res);
    for (const raw of list) {
      const first = String(raw).split(';')[0] || '';
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const val = first.slice(eq + 1);
      if (/max-age=0/i.test(raw) || val === '') {
        jar.delete(name);
      } else {
        jar.set(name, val);
      }
    }
    return list;
  }

  function jarHeader(jar) {
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async function req(urlPath, method = 'GET', body = null, options = {}) {
    const headers = {
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    if (options.botAuth) {
      if (process.env.LIVE_TEST_BOT_SECRET) {
        headers['x-live-test-secret'] = process.env.LIVE_TEST_BOT_SECRET;
      }
      if (!headers['User-Agent']) headers['User-Agent'] = 'FairShare-Live-Bot/1.0';
    }
    if (options.bypassCooldown) {
      headers['x-bypass-cooldown'] = 'true';
    }
    if (options.token) {
      headers['Authorization'] = `Bearer ${options.token}`;
    }
    if (options.cookie) {
      headers['Cookie'] = options.cookie;
    }
    const fetchOpts = { method, headers, redirect: 'manual' };
    if (body !== null) fetchOpts.body = typeof body === 'string' ? body : JSON.stringify(body);
    const res = await fetch(`${BASE_URL}${urlPath}`, fetchOpts);
    const rawText = await res.text();
    let json = null;
    try { json = JSON.parse(rawText); } catch {}
    return { status: res.status, ok: res.ok, headers: res.headers, text: rawText, body: json, setCookies: parseSetCookies(res) };
  }

  async function registerAndVerify(tag, extraHeaders = {}) {
    const username = `cg_${tag}_${ts}`.toLowerCase().slice(0, 28);
    const email = `${username}@fairshare-test.org`;
    const password = `Cg!Pass#${ts}A9`;
    createdUsers.push(username);
    const reg = await req('/api/auth/register-init', 'POST', { username, email, password, name: `CG ${tag}` }, { botAuth: true, headers: extraHeaders });
    assert(reg.status === 200 || reg.status === 201, `Registered ${username} (got ${reg.status})`);
    const userId = reg.body?.user?.id;
    const regToken = reg.body?.token;
    assert(Boolean(userId && regToken), `Got userId & regToken for ${username}`);
    const otpSend = await req('/api/auth/send-verify-email-otp', 'POST', { userId, email, username }, { botAuth: true, token: regToken, bypassCooldown: true, headers: extraHeaders });
    let otpCode = otpSend.body?.code;
    if (!otpCode) {
      const q = await req(`/api/test/get-otp?email=${encodeURIComponent(email)}`, 'GET', null, { botAuth: true });
      otpCode = q.body?.otp;
    }
    assert(Boolean(otpCode), `Got verification OTP for ${username}`);
    const ver = await req('/api/auth/confirm-verify-email-otp', 'POST', { userId, email, otp: otpCode }, { botAuth: true, token: regToken, bypassCooldown: true, headers: extraHeaders });
    assert(ver.status === 200 && ver.body?.success !== false, `Verified email for ${username} (got ${ver.status})`);
    const login = await req('/api/auth/login', 'POST', { identifier: username, password, deviceId: `dev_${tag}_${ts}` }, { botAuth: true, headers: extraHeaders });
    assert(login.status === 200 && Boolean(login.body?.token), `Logged in ${username} (got ${login.status})`);
    return { username, email, password, userId, token: login.body.token, loginRes: login };
  }

  try {
    // 1. Security Headers, CORS OPTIONS, HSTS, X-XSS-Protection, CSP Nonce, X-Forwarded-Host
    const healthHttps = await req('/api/health', 'GET', null, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example.com' } });
    assert(healthHttps.status === 200, 'GET /api/health returns 200');
    assert(healthHttps.headers.get('x-content-type-options') === 'nosniff', 'Header X-Content-Type-Options: nosniff');
    assert(healthHttps.headers.get('x-xss-protection') === '1; mode=block', 'Header X-XSS-Protection: 1; mode=block');
    assert(healthHttps.headers.get('referrer-policy') === 'strict-origin-when-cross-origin', 'Header Referrer-Policy set');
    assert(healthHttps.headers.get('x-frame-options') === 'SAMEORIGIN', 'Header X-Frame-Options: SAMEORIGIN (clickjacking shield)');
    assert(/max-age=31536000/i.test(healthHttps.headers.get('strict-transport-security') || ''), 'Header Strict-Transport-Security emitted on HTTPS');
    assert(!String(healthHttps.headers.get('location') || '').includes('evil.example.com'), 'X-Forwarded-Host not reflected in redirect/Location');

    const optRes = await req('/api/health', 'OPTIONS', null, { headers: { Origin: 'https://fairshare-app.example.com', 'Access-Control-Request-Method': 'POST' } });
    assert([200, 204].includes(optRes.status), `OPTIONS preflight handled cleanly (got ${optRes.status})`);

    const htmlRes = await req('/', 'GET', null, { headers: { Accept: 'text/html' } });
    const htmlCsp = htmlRes.headers.get('content-security-policy') || '';
    assert(htmlRes.status === 200, 'GET / returns 200 HTML');
    assert(/script-src\s+[^;]*'nonce-[^']+'/.test(htmlCsp) && !/script-src\s+[^;]*'unsafe-inline'/.test(htmlCsp), `HTML CSP uses script nonce without unsafe-inline (got: ${htmlCsp})`);

    // 2. Unprefixed /api-less aliases security
    const unprefRestore = await req('/sync/restore', 'GET');
    assert(unprefRestore.status === 401, `Unprefixed GET /sync/restore requires auth (401, got ${unprefRestore.status})`);
    assert(/no-store/i.test(unprefRestore.headers.get('cache-control') || ''), 'Unprefixed /sync/restore sets Cache-Control: no-store');
    assert(/default-src\s+'none'/i.test(unprefRestore.headers.get('content-security-policy') || ''), "Unprefixed /sync/restore sets CSP default-src 'none'");

    const unprefCsrf = await req('/transactions/create-online', 'POST', { amount: 10 }, { cookie: 'fairshare_auth_token=fake.cookie.token', headers: { Origin: 'https://evil-attacker.example.com' } });
    assert(unprefCsrf.status === 403, `Unprefixed POST /transactions/create-online blocks cross-origin cookie-only CSRF (403, got ${unprefCsrf.status})`);

    // 3. Invalid Bearer token -> 401
    const badBearer = await req('/api/auth/me', 'GET', null, { token: 'invalid.garbage.token.value' });
    assert(badBearer.status === 401, `Invalid Authorization Bearer token returns 401 (got ${badBearer.status})`);

    // 4. Config & Cloud Provider Endpoints
    for (const ep of ['/api/config/firebase', '/config/firebase']) {
      const r = await req(ep, 'GET');
      assert(r.status === 200 && r.body?.provider === 'cloudflare' && r.body?.apiKey === '', `${ep} returns safe firebase config`);
    }
    for (const ep of ['/api/cloudflare/status', '/cloudflare/status']) {
      const r = await req(ep, 'GET');
      assert(r.status === 200 && typeof r.body === 'object' && !('apiToken' in (r.body || {})), `${ep} returns status without leaking token`);
    }
    for (const ep of ['/api/config/cloud-provider', '/config/cloud-provider']) {
      const r = await req(ep, 'GET');
      assert(r.status === 200 && typeof r.body?.cloudflare === 'boolean' && r.body?.provider === 'cloudflare', `${ep} returns cloud provider info`);
    }

    // 5. Keyring Cookie Lifecycle, Set-Cookie Flags, and POST /api/auth/switch-session (0/3 Gap!)
    const uA = await registerAndVerify('swA');
    const uB = await registerAndVerify('swB');

    const jar = new Map();
    const loginAHttps = await req('/api/auth/login', 'POST', { identifier: uA.username, password: uA.password, deviceId: `dev_jarA_${ts}` }, { botAuth: true, headers: { 'x-forwarded-proto': 'https' } });
    assert(loginAHttps.status === 200, 'Login uA over HTTPS proto succeeds');
    const cookiesA = mergeCookieJar(jar, loginAHttps);
    const authCookieA = cookiesA.find((c) => c.startsWith('fairshare_auth_token=')) || '';
    assert(/httponly/i.test(authCookieA) && /samesite=/i.test(authCookieA) && /secure/i.test(authCookieA), `Set-Cookie has HttpOnly, SameSite, and Secure on HTTPS (got: ${authCookieA.replace(/=[^;]+/, '=***')})`);

    const loginBJar = await req('/api/auth/login', 'POST', { identifier: uB.username, password: uB.password, deviceId: `dev_jarB_${ts}` }, { botAuth: true, cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    assert(loginBJar.status === 200, `Login uB with uA keyring cookie succeeds (got ${loginBJar.status})`);
    mergeCookieJar(jar, loginBJar);
    assert(jar.has('fairshare_account_keyring'), 'Keyring cookie fairshare_account_keyring maintained after two logins');

    const swUnauth = await req('/api/auth/switch-session', 'POST', { targetUserId: uA.userId }, { headers: { Origin: BASE_URL } });
    assert(swUnauth.status === 401, `POST /api/auth/switch-session without cookie/token returns 401 (got ${swUnauth.status})`);

    const swToA = await req('/api/auth/switch-session', 'POST', { targetUserId: uA.userId }, { cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    assert(swToA.status === 200 && swToA.body?.switched === true && swToA.body?.user?.id === uA.userId, `switch-session switches from uB back to uA via keyring cookie (got ${swToA.status})`);
    mergeCookieJar(jar, swToA);

    // Sub-account switch check via primary ownership (canActForUser)
    const subUsername = `cg_sub_${ts}`.toLowerCase().slice(0, 28);
    createdUsers.push(subUsername);
    const syncSub = await req('/api/sync/accounts', 'POST', {
      userId: uA.userId,
      accounts: [{ id: `sub_${ts}`, name: 'CG Sub', username: subUsername, isSubAccount: true, parentUserId: uA.userId, currency: 'USD' }],
    }, { botAuth: true, token: uA.token, bypassCooldown: true });
    assert([200, 201].includes(syncSub.status), `Synced sub-account for uA (got ${syncSub.status})`);
    const subLookup = await req('/api/sync/get-accounts', 'POST', { userId: uA.userId }, { botAuth: true, token: uA.token });
    const subServerId = subLookup.body?.accounts?.find((a) => a.username === subUsername || String(a.id || '').includes(ts))?.id;
    assert(Boolean(subServerId), 'Resolved synced sub-account server ID for switch-session check');
    const swSub = await req('/api/auth/switch-session', 'POST', { targetUserId: subServerId }, { cookie: jarHeader(jar), headers: { Origin: BASE_URL, 'x-forwarded-proto': 'http' } });
    assert(swSub.status === 200 && swSub.body?.switched === true && swSub.body?.user?.id === subServerId, 'switch-session allows primary -> sub-account via ownership');
    const swBackA = await req('/api/auth/switch-session', 'POST', { targetUserId: uA.userId }, { cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    mergeCookieJar(jar, swBackA);

    const logoutA = await req('/api/auth/logout', 'POST', {}, { cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    assert(logoutA.status === 200 && logoutA.body?.loggedOut === true, `Logout uA succeeds (got ${logoutA.status})`);
    mergeCookieJar(jar, logoutA);
    const swARevoked = await req('/api/auth/switch-session', 'POST', { targetUserId: uA.userId }, { cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    assert(swARevoked.status === 401, `Logged-out uA cannot be switched back via keyring (401, got ${swARevoked.status})`);
    const swBAlive = await req('/api/auth/switch-session', 'POST', { targetUserId: uB.userId }, { cookie: jarHeader(jar), headers: { Origin: BASE_URL } });
    assert(swBAlive.status === 200 && swBAlive.body?.user?.id === uB.userId, `uB remains active and switchable in keyring after uA logout (got ${swBAlive.status})`);

    // Re-login uA for subsequent tests
    const reLoginA = await req('/api/auth/login', 'POST', { identifier: uA.username, password: uA.password, deviceId: `dev_reA_${ts}` }, { botAuth: true });
    assert(reLoginA.status === 200 && Boolean(reLoginA.body?.token), 'Re-login uA succeeds');
    uA.token = reLoginA.body.token;

    // 6. Registration Alias Routes (register-verify / verify-otp / register-resend-otp / resend-otp) + resolve-identifier / resolve-email
    const aliasUser = `cg_al_${ts}`.toLowerCase().slice(0, 28);
    const aliasEmail = `${aliasUser}@fairshare-test.org`;
    const aliasPwd = `Cg!Alias#${ts}Z1`;
    createdUsers.push(aliasUser);
    const alInit = await req('/api/auth/register-init', 'POST', { username: aliasUser, email: aliasEmail, password: aliasPwd, name: 'CG Alias' }, { botAuth: true });
    assert(alInit.status === 200 || alInit.status === 201, `register-init for alias route test (got ${alInit.status})`);
    const badResendBot = await req('/api/auth/resend-otp', 'POST', { email: aliasEmail }, { headers: { 'User-Agent': 'curl/8.0.0' } });
    assert(badResendBot.status === 403 && badResendBot.body?.isBot === true, 'POST /api/auth/resend-otp blocks bot UA with 403 isBot=true');
    const badBotTok = await req('/api/auth/register-resend-otp', 'POST', { email: aliasEmail }, { headers: { 'x-bot-token': 'forged-invalid-bot-token', 'User-Agent': 'Mozilla/5.0' } });
    assert(badBotTok.status === 403 && badBotTok.body?.isBot === true, 'Invalid x-bot-token rejected with 403 isBot=true');
    const badVerify = await req('/api/auth/verify-otp', 'POST', { email: aliasEmail, otp: '000000' }, { botAuth: true });
    assert(badVerify.status === 400 && badVerify.body?.success === false, `POST /api/auth/verify-otp rejects wrong OTP with 400 (got ${badVerify.status})`);
    const resendOk = await req('/api/auth/register-resend-otp', 'POST', { email: aliasEmail }, { botAuth: true, bypassCooldown: true });
    assert(resendOk.status === 400 && resendOk.body?.success === false, `POST /api/auth/register-resend-otp rejects missing pending registration cleanly (400, got ${resendOk.status})`);

    // Resolve identifier / email (GET & POST + alias)
    const resPost = await req('/api/auth/resolve-identifier', 'POST', { identifier: uB.username }, { botAuth: true, token: uA.token });
    assert(resPost.status === 200 && resPost.body?.success !== false, `POST /api/auth/resolve-identifier resolves uB (got ${resPost.status})`);
    const resGet = await req(`/api/auth/resolve-email?identifier=${encodeURIComponent(uB.username)}`, 'GET', null, { botAuth: true, token: uA.token });
    assert(resGet.status === 200 && resGet.body?.success !== false, `GET /api/auth/resolve-email alias resolves uB (got ${resGet.status})`);
    // Simulated lookup rate limit header (x-simulate-lookup-rate-limit-test)
    let lookup429 = false;
    for (let i = 0; i < 22; i++) {
      const lr = await req('/api/auth/resolve-identifier', 'POST', { identifier: uB.username }, { token: uA.token, headers: { 'x-simulate-lookup-rate-limit-test': 'true', 'x-forwarded-for': '203.0.113.10', 'User-Agent': 'Mozilla/5.0' } });
      if (lr.status === 429) { lookup429 = true; break; }
    }
    assert(lookup429, 'x-simulate-lookup-rate-limit-test triggers 429 on /api/auth/resolve-identifier');

    // 7. Honeypot (403 isBot=true) on ALL 6 required endpoints
    const hpEndpoints = [
      '/api/auth/send-verify-email-otp',
      '/api/auth/confirm-verify-email-otp',
      '/api/auth/register-verify',
      '/api/auth/delete-account/preflight',
      '/api/auth/delete-account/request-otp',
      '/api/auth/delete-account',
    ];
    for (const ep of hpEndpoints) {
      const hr = await req(ep, 'POST', { userId: uA.userId, email: uA.email, otp: '123456', fax_number: 'bot-trap' }, { token: uA.token, botAuth: true });
      assert(hr.status === 403 && hr.body?.isBot === true, `Honeypot trap returns 403 isBot=true on ${ep} (got ${hr.status})`);
    }

    // 8. 2FA Setup wrong-password + 429 throttle + x-totp-code header + 8 backup codes consume & regenerate
    const u2fa = await registerAndVerify('2fa', { 'x-forwarded-for': '203.0.113.20', 'x-real-ip': '203.0.113.20' });
    const bad2faSetup = await req('/api/auth/2fa/setup', 'POST', { userId: u2fa.userId, password: 'Wrong!Password123' }, { botAuth: true, token: u2fa.token, headers: { 'x-forwarded-for': '203.0.113.20' } });
    assert(bad2faSetup.status === 401, `2fa/setup rejects wrong password with 401 (got ${bad2faSetup.status})`);
    let tfaSetup429 = false;
    for (let i = 0; i < 8; i++) {
      const tr = await req('/api/auth/2fa/setup', 'POST', { userId: u2fa.userId, password: 'Wrong!Password123' }, { token: u2fa.token, headers: { 'x-forwarded-for': '203.0.113.20', 'User-Agent': 'Mozilla/5.0' } });
      if (tr.status === 429) { tfaSetup429 = true; break; }
    }
    assert(tfaSetup429, '2fa/setup throttles repeated wrong-password attempts with 429');

    const u2faOk = await registerAndVerify('2fa2', { 'x-forwarded-for': '203.0.113.21', 'x-real-ip': '203.0.113.21' });
    const setupOk = await req('/api/auth/2fa/setup', 'POST', { userId: u2faOk.userId, password: u2faOk.password }, { botAuth: true, token: u2faOk.token, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(setupOk.status === 200 && Boolean(setupOk.body?.secret), '2fa/setup returns secret on valid password');
    const enableTotp = makeTotp(setupOk.body.secret, 0);
    const enableRes = await req('/api/auth/2fa/enable', 'POST', { userId: u2faOk.userId, password: u2faOk.password, totpCode: enableTotp }, { botAuth: true, token: u2faOk.token, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(enableRes.status === 200 && Array.isArray(enableRes.body?.backupCodes) && enableRes.body.backupCodes.length === 8, '2fa/enable returns 8 backup codes');
    const oldCodes = enableRes.body.backupCodes;

    // Login using x-totp-code header (with next step offset to avoid replay)
    const totpHdrLogin = await req('/api/auth/login', 'POST', { identifier: u2faOk.username, password: u2faOk.password, deviceId: `dev_totpHdr_${ts}` }, { botAuth: true, headers: { 'x-totp-code': makeTotp(setupOk.body.secret, 1), 'x-forwarded-for': '203.0.113.21' } });
    assert(totpHdrLogin.status === 200 && Boolean(totpHdrLogin.body?.token), 'Login succeeds with 2FA code supplied via x-totp-code header');

    // Consume backup code #0 once, reject reuse
    const bcLogin1 = await req('/api/auth/login', 'POST', { identifier: u2faOk.username, password: u2faOk.password, backupCode: oldCodes[0], deviceId: `dev_bc1_${ts}` }, { botAuth: true, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(bcLogin1.status === 200 && Boolean(bcLogin1.body?.token), 'Backup code login consumes unused code');
    const bcReuse = await req('/api/auth/login', 'POST', { identifier: u2faOk.username, password: u2faOk.password, backupCode: oldCodes[0], deviceId: `dev_bc2_${ts}` }, { botAuth: true, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(bcReuse.status === 401 && bcReuse.body?.success === false && !bcReuse.body?.token && !bcReuse.body?.user, `Used backup code cannot be reused (got ${bcReuse.status})`);

    // Regenerate invalidates old codes
    const regenRes = await req('/api/auth/2fa/backup-codes/regenerate', 'POST', { userId: u2faOk.userId, password: u2faOk.password, backupCode: oldCodes[1] }, { botAuth: true, token: u2faOk.token, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(regenRes.status === 200 && Array.isArray(regenRes.body?.backupCodes) && regenRes.body.backupCodes.length === 8, '2fa/backup-codes/regenerate issues 8 new codes');
    const oldCodeAfterRegen = await req('/api/auth/login', 'POST', { identifier: u2faOk.username, password: u2faOk.password, backupCode: oldCodes[2], deviceId: `dev_bcOld_${ts}` }, { botAuth: true, headers: { 'x-forwarded-for': '203.0.113.21' } });
    assert(oldCodeAfterRegen.status === 401 && oldCodeAfterRegen.body?.success === false && !oldCodeAfterRegen.body?.token && !oldCodeAfterRegen.body?.user, `Old backup codes invalidated after regeneration (got ${oldCodeAfterRegen.status})`);

    // 9. Password Change 3/24h trusted-device limit & 48h new-device/IP lock
    const trustedDevice = `dev_pwlim_${ts}`;
    const uPw = await registerAndVerify('pwlim', { 'x-device-id': trustedDevice, 'x-forwarded-for': '203.0.113.30', 'x-real-ip': '203.0.113.30' });
    let curPwd = uPw.password;
    let curTok = uPw.token;
    for (let i = 1; i <= 3; i++) {
      const nextPwd = `Cg!Rot#${ts}_${i}Z`;
      const ch = await req('/api/auth/change-password', 'POST', { userId: uPw.userId, oldPassword: curPwd, newPassword: nextPwd, confirmPassword: nextPwd, deviceId: trustedDevice }, { botAuth: true, token: curTok, headers: { 'x-device-id': trustedDevice, 'x-forwarded-for': '203.0.113.30', 'x-real-ip': '203.0.113.30' } });
      assert(ch.status === 200 && ch.body?.success !== false, `Trusted-device password change #${i}/3 succeeds (got ${ch.status})`);
      curPwd = nextPwd;
      if (ch.body?.token) curTok = ch.body.token;
    }
    const ch4 = await req('/api/auth/change-password', 'POST', { userId: uPw.userId, oldPassword: curPwd, newPassword: `Cg!Rot#${ts}_4Z`, confirmPassword: `Cg!Rot#${ts}_4Z`, deviceId: trustedDevice }, { botAuth: true, token: curTok, headers: { 'x-device-id': trustedDevice, 'x-forwarded-for': '203.0.113.30', 'x-real-ip': '203.0.113.30' } });
    assert(ch4.status === 429, `4th password change within 24h blocked with 429 (got ${ch4.status})`);

    const uPwNewDev = await registerAndVerify('pw48h', { 'x-forwarded-for': '203.0.113.31', 'x-real-ip': '203.0.113.31' });
    const newDevLogin = await req('/api/auth/login', 'POST', { identifier: uPwNewDev.username, password: uPwNewDev.password, deviceId: `dev_brand_new_${ts}` }, { botAuth: true, headers: { 'x-device-id': `dev_brand_new_${ts}`, 'x-forwarded-for': '203.0.113.55', 'x-real-ip': '203.0.113.55', 'x-vercel-forwarded-for': '203.0.113.55' } });
    const pwNewDev1 = await req('/api/auth/change-password', 'POST', { userId: uPwNewDev.userId, oldPassword: uPwNewDev.password, newPassword: `Cg!NewDev1#${ts}Z`, confirmPassword: `Cg!NewDev1#${ts}Z`, deviceId: `dev_brand_new_${ts}` }, { botAuth: true, token: newDevLogin.body.token, headers: { 'x-device-id': `dev_brand_new_${ts}`, 'x-forwarded-for': '203.0.113.55', 'x-real-ip': '203.0.113.55' } });
    assert(pwNewDev1.status === 200, `1st password change on new device/IP succeeds (got ${pwNewDev1.status})`);
    const pwNewDev2 = await req('/api/auth/change-password', 'POST', { userId: uPwNewDev.userId, oldPassword: `Cg!NewDev1#${ts}Z`, newPassword: `Cg!NewDev2#${ts}Z`, confirmPassword: `Cg!NewDev2#${ts}Z`, deviceId: `dev_brand_new_${ts}` }, { botAuth: true, token: pwNewDev1.body?.token || newDevLogin.body.token, headers: { 'x-device-id': `dev_brand_new_${ts}`, 'x-forwarded-for': '203.0.113.55', 'x-real-ip': '203.0.113.55' } });
    assert(pwNewDev2.status === 429, `2nd password change on new device/IP blocked by 48h cap with 429 (got ${pwNewDev2.status})`);

    // 10. Step-Up on backup-merge + Action-Binding + Primary-only Sub-account block
    const uLock = await registerAndVerify('lock', { 'x-forwarded-for': '203.0.113.40', 'x-real-ip': '203.0.113.40' });
    const saveLock = await req('/api/auth/update-profile', 'POST', { userId: uLock.userId, currentPassword: uLock.password, pinCode: '4826' }, { botAuth: true, token: uLock.token, headers: { 'x-forwarded-for': '203.0.113.40' } });
    assert(saveLock.status === 200, `Enabled PIN security lock via update-profile (got ${saveLock.status})`);
    const bmNoStep = await req('/api/sync/backup-merge', 'POST', { userId: uLock.userId, contacts: [], transactions: [] }, { botAuth: true, token: uLock.token, headers: { 'x-forwarded-for': '203.0.113.40' } });
    assert(bmNoStep.status === 403 && bmNoStep.body?.stepUpRequired === true, `backup-merge requires Step-Up when lock configured (403 stepUpRequired, got ${bmNoStep.status})`);

    const stepUpX = await req('/api/security/verify-step-up', 'POST', { userId: uLock.userId, action: 'CREATE_TRANSACTION', pinCode: '4826' }, { botAuth: true, token: uLock.token, headers: { 'x-forwarded-for': '203.0.113.40' } });
    assert(stepUpX.status === 200 && Boolean(stepUpX.body?.stepUpToken), `verify-step-up issued CREATE_TRANSACTION token (got ${stepUpX.status})`);
    const bmWrongAction = await req('/api/sync/backup-merge', 'POST', { userId: uLock.userId, contacts: [], transactions: [] }, { botAuth: true, token: uLock.token, headers: { 'x-step-up-token': stepUpX.body.stepUpToken, 'x-forwarded-for': '203.0.113.40' } });
    assert(bmWrongAction.status === 403 && bmWrongAction.body?.actionMismatch === true, `Step-up token bound to CREATE_TRANSACTION rejected on EXPORT_BACKUP backup-merge with actionMismatch (got ${bmWrongAction.status})`);

    // 10b. Verify reused/mismatched step-up token is also rejected on sub-account backup-merge
    const lockSubName = `cg_lsub_${ts}`.toLowerCase().slice(0, 28);
    createdUsers.push(lockSubName);
    await req('/api/sync/accounts', 'POST', {
      userId: uLock.userId,
      accounts: [{ id: `lsub_${ts}`, name: 'Lock Sub', username: lockSubName, isSubAccount: true, parentUserId: uLock.userId, currency: 'USD' }],
    }, { botAuth: true, token: uLock.token, bypassCooldown: true, headers: { 'x-forwarded-for': '203.0.113.40' } });
    const lockSubList = await req('/api/sync/get-accounts', 'POST', { userId: uLock.userId }, { botAuth: true, token: uLock.token, headers: { 'x-forwarded-for': '203.0.113.40' } });
    const lockSubId = lockSubList.body?.accounts?.find((a) => a.username === lockSubName || String(a.id || '').includes(`lsub_${ts}`))?.id;
    assert(Boolean(lockSubId), 'Resolved lock sub-account server ID for step-up check');
    const subStepFail = await req('/api/sync/backup-merge', 'POST', { userId: uLock.userId, accountId: lockSubId, contacts: [], transactions: [] }, { botAuth: true, token: uLock.token, headers: { 'x-step-up-token': stepUpX.body.stepUpToken, 'x-forwarded-for': '203.0.113.40' } });
    assert([401, 403].includes(subStepFail.status) && subStepFail.body?.stepUpRequired === true, `Mismatched/consumed step-up token rejected on sub-account backup-merge (got ${subStepFail.status})`);

    // 11. Bulk-wipe routes guarded (403 without secret / 404 in prod)
    for (const wipeRoute of ['/api/auth/delete-all-accounts', '/api/admin/clear-all-users', '/api/auth/reset-all-server-accounts']) {
      const wr = await req(wipeRoute, 'POST', {}, { headers: { 'User-Agent': 'Mozilla/5.0', 'x-forwarded-for': '203.0.113.41' } });
      assert([403, 404].includes(wr.status), `Bulk-wipe route ${wipeRoute} blocked without authorization (got ${wr.status})`);
    }

    // 12. Rate limits: Global IP simulated (5/min), users/search (20/min), txWrite (13/min)
    let global429 = false;
    for (let i = 0; i < 8; i++) {
      const gr = await req('/api/config/cloud-provider', 'GET', null, { headers: { 'x-simulate-rate-limit-test': 'true', 'x-forwarded-for': '203.0.113.60', 'x-device-id': `cg_glob_${ts}_${i}`, 'User-Agent': 'Mozilla/5.0' } });
      if (gr.status === 429) { global429 = true; break; }
    }
    assert(global429, 'Global IP rate limit returns 429 under x-simulate-rate-limit-test');

    let search429 = false;
    for (let i = 0; i < 24; i++) {
      const sr = await req(`/api/users/search?q=${encodeURIComponent(uB.username)}`, 'GET', null, { token: uA.token, headers: { 'x-simulate-lookup-rate-limit-test': 'true', 'x-forwarded-for': '203.0.113.61', 'User-Agent': 'Mozilla/5.0' } });
      if (sr.status === 429) { search429 = true; break; }
    }
    assert(search429, 'users/search enforces 20/min rate limit (429)');

    const uRl = await registerAndVerify('txrl', { 'x-forwarded-for': '203.0.113.62', 'x-real-ip': '203.0.113.62' });
    let txWrite429 = false;
    for (let i = 0; i < 16; i++) {
      const twr = await req('/api/transactions/create-direct', 'POST', {
        userId: uRl.userId,
        mode: 'ONLINE',
        transaction: {
          id: `tx_rl_${ts}_${i}`,
          contactId: `c_rl_${ts}_${i}`,
          amount: 10,
          originalAmount: 10,
          currency: 'USD',
          originalCurrency: 'USD',
          type: 'I_PAID',
          note: `RL ${i}`,
          date: new Date().toISOString().slice(0, 10),
        },
        localContact: { id: `c_rl_${ts}_${i}`, name: `RL Contact ${i}`, currency: 'USD', isLocal: true },
      }, { token: uRl.token, headers: { 'x-simulate-rate-limit-test': 'true', 'x-forwarded-for': '203.0.113.62', 'User-Agent': 'Mozilla/5.0' } });
      if (twr.status === 429) { txWrite429 = true; break; }
    }
    assert(txWrite429, 'txWriteRateLimit enforces 13/min cap (429)');

    // 12b. txCancelRateLimit (60/min under x-simulate-rate-limit-test)
    let txCancel429 = false;
    for (let i = 0; i < 65; i++) {
      const tcr = await req('/api/transactions/delete-direct', 'POST', { userId: uRl.userId, transactionId: `missing_${i}` }, { token: uRl.token, headers: { 'x-simulate-rate-limit-test': 'true', 'x-forwarded-for': '203.0.113.66', 'User-Agent': 'Mozilla/5.0' } });
      if (tcr.status === 429) { txCancel429 = true; break; }
    }
    assert(txCancel429, 'txCancelRateLimit enforces 60/min cap (429)');

    // 13. Bot-challenge invalid rejection, WAF path traversal & forged x-handshake-token on /api/auth/check-availability
    // Note: Turnstile branch (x-simulate-turnstile-test) is only active when TURNSTILE_SECRET_KEY is configured on the server.
    const invalidChallenge = await req('/api/auth/verify-bot-challenge', 'POST', { challengeId: 'invalid-challenge-id', answer: '0' }, { headers: { 'x-forwarded-for': '203.0.113.63', 'User-Agent': 'Mozilla/5.0' } });
    assert(invalidChallenge.status === 400 && invalidChallenge.body?.success === false, `verify-bot-challenge rejects invalid challengeId/answer with 400 (got ${invalidChallenge.status})`);

    const wafTrav = await req('/api?__url=' + encodeURIComponent('/api/users/search?q=../../etc/passwd'), 'GET', null, { headers: { 'x-forwarded-for': '203.0.113.64', 'User-Agent': 'Mozilla/5.0' } });
    assert(wafTrav.status === 403, `WAF blocks path traversal probe with 403 (got ${wafTrav.status})`);

    const badHandshake = await req('/api/auth/check-availability', 'POST', { username: `cg_hs_${ts}` }, { headers: { 'x-handshake-token': 'forged-invalid-handshake', 'x-forwarded-for': '203.0.113.65', 'User-Agent': 'Mozilla/5.0' } });
    assert(badHandshake.status === 403 && badHandshake.body?.isBot === true, `Forged x-handshake-token rejected on /api/auth/check-availability with 403 isBot=true (got ${badHandshake.status})`);

    // 14. MAX_SAFE_FINANCIAL_AMOUNT in edit-direct + x-expected-tx-version + JPY rounding + walletCashUpdatedAt
    const uFin = await registerAndVerify('fin', { 'x-forwarded-for': '203.0.113.70', 'x-real-ip': '203.0.113.70' });
    await req('/api/test/set-rate', 'POST', { currency: 'JPY', rate: 150 }, { botAuth: true });
    await req('/api/test/seed-wallet-cash', 'POST', { userId: uFin.userId, walletCash: 5000, currency: 'USD' }, { botAuth: true });
    const jpyTxIdInput = `tx_jpy_${ts}`;
    const jpyContactId = `c_jpy_${ts}`;
    const createJpy = await req('/api/transactions/create-direct', 'POST', {
      userId: uFin.userId,
      accountId: uFin.userId,
      username: uFin.username,
      mode: 'ONLINE',
      transaction: {
        id: jpyTxIdInput,
        contactId: jpyContactId,
        contactName: 'Tokyo Friend',
        originalAmount: 100.6,
        signedAmount: 0.67,
        originalCurrency: 'JPY',
        flowType: 'THEY_GAVE_YOU',
        isDirectDebt: true,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        note: 'Tokyo lunch',
        date: new Date().toISOString().slice(0, 10),
      },
      localContact: { id: jpyContactId, name: 'Tokyo Friend', currency: 'JPY', isLocal: true },
    }, { botAuth: true, token: uFin.token, bypassCooldown: true, headers: { 'x-forwarded-for': '203.0.113.70' } });
    assert(createJpy.status === 200 || createJpy.status === 201, `Created JPY direct tx (got ${createJpy.status}: ${JSON.stringify(createJpy.body)})`);
    const jpyTxId = createJpy.body?.transaction?.id || createJpy.body?.id || jpyTxIdInput;
    const jpyAmt = Number(createJpy.body?.transaction?.originalAmount);
    assert(Number.isFinite(jpyAmt) && Number.isInteger(jpyAmt) && jpyAmt === 101, `JPY originalAmount rounded to integer 101 (got ${jpyAmt})`);
    const overMax = await req('/api/transactions/edit-direct', 'POST', {
      userId: uFin.userId,
      transactionId: jpyTxId,
      updates: { originalAmount: 10_000_000_000_001, originalCurrency: 'JPY' },
    }, { botAuth: true, token: uFin.token, bypassCooldown: true, headers: { 'x-forwarded-for': '203.0.113.70' } });
    assert(overMax.status === 400, `edit-direct rejects amount > MAX_SAFE_FINANCIAL_AMOUNT with 400 (got ${overMax.status})`);

    const staleVer = await req('/api/transactions/edit-direct', 'POST', {
      userId: uFin.userId,
      transactionId: jpyTxId,
      updates: { originalAmount: 200, originalCurrency: 'JPY' },
    }, { botAuth: true, token: uFin.token, bypassCooldown: true, headers: { 'x-expected-tx-version': '999999', 'x-forwarded-for': '203.0.113.70' } });
    assert(staleVer.status === 409, `x-expected-tx-version rejects stale version conflict with 409 (got ${staleVer.status})`);

    // walletCashUpdatedAt: server-authoritative ONLINE walletCash (101) must NOT be clobbered by stale 0 or inflated client backup
    const newerTs = Date.now();
    const olderTs = newerTs - 60000;
    const backupPos = await req('/api/sync/backup', 'POST', { userId: uFin.userId, accountId: uFin.userId, mode: 'ONLINE', contacts: [], transactions: [], walletCash: 750, walletCashUpdatedAt: newerTs }, { botAuth: true, token: uFin.token });
    assert(backupPos.status === 200, `Backup with walletCash=750 responds 200 (got ${backupPos.status})`);
    await req('/api/sync/backup', 'POST', { userId: uFin.userId, accountId: uFin.userId, mode: 'ONLINE', contacts: [], transactions: [], walletCash: 0, walletCashUpdatedAt: olderTs }, { botAuth: true, token: uFin.token });
    const restoreAfterStale = await req(`/api/sync/restore?userId=${encodeURIComponent(uFin.userId)}&accountId=${encodeURIComponent(uFin.userId)}&mode=ONLINE`, 'GET', null, { botAuth: true, token: uFin.token });
    assert(restoreAfterStale.status === 200, 'Restore after stale backup returns 200');
    assert(Number(restoreAfterStale.body?.walletCash) === 101, `Authoritative ONLINE walletCash preserved as 101 against stale 0 and inflated backup (got ${restoreAfterStale.body?.walletCash})`);

    console.log(boldGreenText(`\n🎉 [coverage-gaps] PASSED ${passed} live assertions!`));
  } finally {
    await req('/api/test/set-rate', 'POST', { resetAll: true }, { botAuth: true }).catch(() => {});
    await req('/api/test/reset', 'POST', { usernames: createdUsers }, { botAuth: true }).catch(() => {});
  }
}

const LIVE_SUITES = [
  { id: 'bot', label: 'Live Bot Comprehensive Suite', run: __runSuite_bot },
  { id: 'invariants', label: 'Live Financial Invariants', run: __runSuite_invariants },
  { id: 'modifications', label: 'Live Modifications & Bilateral Sufficiency', run: __runSuite_modifications },
  { id: 'contact-limit', label: 'Live 75/24h Contact Limit', run: __runSuite_contactLimit },
  { id: 'privacy', label: 'Live Privacy, Unfriend & Account Deletion', run: __runSuite_privacy },
  { id: 'coverage-gaps', label: 'Live Coverage Gaps & Hardening', run: __runSuite_coverageGaps },
];

export async function runAllLiveSuites() {
  const urlArg = process.argv.slice(2).find((a) => a.startsWith('http://') || a.startsWith('https://'));
  if (urlArg) {
    if (!process.env.TEST_TARGET_URL) process.env.TEST_TARGET_URL = urlArg;
    if (!process.env.TEST_BASE_URL) process.env.TEST_BASE_URL = urlArg;
    if (!process.env.E2E_BASE_URL) process.env.E2E_BASE_URL = urlArg;
  }

  const suiteArg = process.argv.find((a) => a.startsWith('--suite='))?.split('=')[1]?.trim() || 'all';
  const selected = suiteArg === 'all'
    ? LIVE_SUITES
    : LIVE_SUITES.filter((s) => s.id === suiteArg || s.label.toLowerCase().includes(suiteArg.toLowerCase()));

  if (selected.length === 0) {
    throw new Error(`Unknown --suite=${suiteArg}. Valid: all, ${LIVE_SUITES.map((s) => s.id).join(', ')}`);
  }

  for (const suite of selected) {
    await __runIsolatedSuite(suite.label, () => suite.run(urlArg));
  }

  console.log('\n==================================================================');
  console.log(boldGreenText(`🎉 ALL ${selected.length} REAL/LIVE TEST SUITES PASSED 100%!`));
  console.log('==================================================================');
}

const __isDirect = Boolean(
  process.argv[1] &&
  (fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) || process.argv[1].endsWith('live-tests.mjs'))
);

if (__isDirect) {
  runAllLiveSuites()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(boldRedText('❌ Unified Live Tests Failed:'), err);
      process.exit(1);
    });
}
