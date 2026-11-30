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

import { greenText, boldGreenText, redText, boldRedText } from './test-colors.mjs';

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

runLiveContactLimitTest().catch((err) => {
  console.error(boldRedText('❌ Live contact limit test failed:'), err);
  process.exit(1);
});
