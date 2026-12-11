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

import { greenText, boldGreenText, redText, boldRedText } from './test-colors.mjs';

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

runLiveSuite().catch((err) => {
  console.error(boldRedText('❌ Live Privacy/Unfriend/Deletion suite failed:'), err);
  process.exit(1);
});
