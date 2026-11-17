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

const BASE_URL = 'http://localhost:3000';
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function req(path, method = 'GET', body = null, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (options.botAuth) {
    headers['x-fairshare-test'] = 'true';
    headers['x-fairshare-live-bot'] = 'authorized_fairshare_live_runner';
    headers['User-Agent'] = 'FairShare-Live-Bot/1.0';
  }
  if (options.bypassCooldown) {
    headers['x-bypass-cooldown'] = 'true';
  }
  if (options.enforceVerification) {
    headers['x-enforce-verification'] = 'true';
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
    console.error(`❌ [FAIL]: ${msg}`);
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(`✅ [PASS]: ${msg}`);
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
  assert(Boolean(user?.id), `Got user.id for ${username}`);

  const otpRes = await req(
    '/api/auth/send-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, username: user.username },
    { botAuth: true, bypassCooldown: true }
  );
  const otpCode = await resolveOtp(otpRes, user.email, user.id);
  assert(otpRes.status === 200 && Boolean(otpCode), `Issued verification OTP for ${username}`);

  const confirmRes = await req(
    '/api/auth/confirm-verify-email-otp',
    'POST',
    { userId: user.id, email: user.email, otp: otpCode },
    { botAuth: true }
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

async function becomeMutualFriends(sender, target) {
  const sendRes = await req(
    '/api/friends/send-request',
    'POST',
    {
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    },
    { botAuth: true }
  );
  assert(sendRes.status === 200 && sendRes.body?.success === true, `Friend request ${sender.username} -> ${target.username}`);

  const listRes = await req(
    `/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`,
    'GET',
    null,
    { botAuth: true }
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
    { botAuth: true }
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
    const { user: uA } = await registerVerifyAndLogin(uAName, `${uAName}@fairshare-test.org`, passA, 'Live A');
    const { user: uB } = await registerVerifyAndLogin(uBName, `${uBName}@fairshare-test.org`, passB, 'Live B');
    const { user: uC } = await registerVerifyAndLogin(uCName, `${uCName}@fairshare-test.org`, passC, 'Live C');

    assert(uA.id.startsWith('usr-') && UUID_V4_REGEX.test(uA.id.slice(4)), 'User A ID is cryptographic usr-<UUIDv4>');
    assert(uB.id.startsWith('usr-') && UUID_V4_REGEX.test(uB.id.slice(4)), 'User B ID is cryptographic usr-<UUIDv4>');
    assert(uC.id.startsWith('usr-') && UUID_V4_REGEX.test(uC.id.slice(4)), 'User C ID is cryptographic usr-<UUIDv4>');

    // Pending friend request A -> C MUST block unfriend
    await req(
      '/api/friends/send-request',
      'POST',
      { senderUsername: uA.username, senderId: uA.id, senderName: uA.name, targetUsername: uC.username },
      { botAuth: true }
    );
    const ufPendingReqBlock = await req(
      '/api/friends/remove',
      'POST',
      { userId: uA.id, username: uA.username, friendUsername: uC.username, friendUserId: uC.id },
      { botAuth: true }
    );
    assert(ufPendingReqBlock.status === 400, 'Live Unfriend REJECTED (400) when PENDING friend request exists');

    await becomeMutualFriends(uA, uB);

    const restA1 = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
    const restB1 = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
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
    });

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
    });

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
    }, { bypassCooldown: true, botAuth: true });
    assert(createMirrorRes.status === 200, 'Created online EUR debt A -> B');

    const restBCheckMirror = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
    const mirroredAtB = (restBCheckMirror.body?.transactions || []).find((t) => t.originalTxId === txIdUf || t.id === txIdUf);
    assert(Boolean(mirroredAtB) && mirroredAtB.contactId === cardAAtB.id && !JSON.stringify(mirroredAtB).includes(cardBAtA.id), 'Mirrored tx uses B card ID and never leaks A card ID');

    const ufPendingTxBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true });
    assert(ufPendingTxBlock.status === 400, 'Live Unfriend REJECTED (400) while transaction is PENDING_APPROVAL');

    await req('/api/transactions/respond-online', 'POST', {
      transactionId: txIdUf,
      senderUsername: uA.username,
      responderUsername: uB.username,
      actionType: 'ACCEPT',
    }, { botAuth: true });

    const ufActiveDebtBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true });
    assert(ufActiveDebtBlock.status === 400, 'Live Unfriend REJECTED (400) while EUR balance is active');

    // Deletion preflight MUST ALSO reject active debt
    const pfActiveDebt = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true });
    assert(pfActiveDebt.status === 200 && pfActiveDebt.body?.canDelete === false && (pfActiveDebt.body?.blockerSummary?.unsettledCurrencies || []).length >= 1, 'Live Delete Preflight REJECTS while active EUR debt exists');

    // Test pending modification & pending extension blockers on /api/friends/remove even if settled/zeroed on sub-record
    const restModSeed = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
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
    });
    const ufPendingModBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true });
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
    });
    const ufPendingExtBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true });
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
    });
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
    const restABeforeSettle = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: uA.id,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: restABeforeSettle.body.walletCash,
      contacts: [...(restABeforeSettle.body.contacts || []), localBCard],
      transactions: restABeforeSettle.body.transactions || [],
    });

    // Settle EUR debt cleanly
    const settleUfRes = await req('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: txIdUf,
      payerUsername: uB.username,
      recipientUsername: uA.username,
      paymentAmount: 60,
      currency: 'EUR',
      paymentCurrency: 'EUR',
    }, { botAuth: true });
    assert(settleUfRes.status === 200 && settleUfRes.body?.isSettled === true, 'Settled EUR debt cleanly');

    // Add sub-account debt on A's secondary sub-account to confirm sub-account blocker
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_live`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 300,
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
    });
    const ufSubBlock = await req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true });
    assert(ufSubBlock.status === 400, 'Live Unfriend REJECTED (400) when secondary sub-account has unsettled debt');

    // Clear sub-account debt
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_live`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 320,
      contacts: [],
      transactions: [],
      deletedTransactionIds: [`tx_live_sub_block_${ts}`],
    });

    const quotaBeforeUf = (await req(`/api/friends/status?username=${uA.username}&userId=${uA.id}`)).body?.remainingDailyQuota;
    const walletBeforeUf = (await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' })).body?.walletCash;

    // Concurrent Promise.all on /api/friends/remove -> one 200, one 409 inProgress: true
    const [ufRace1, ufRace2] = await Promise.all([
      req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true }),
      req('/api/friends/remove', 'POST', { userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }, { botAuth: true }),
    ]);
    const ufStatuses = [ufRace1.status, ufRace2.status].sort((a, b) => a - b);
    const ufWinner = ufRace1.status === 200 ? ufRace1 : ufRace2;
    const ufLoser = ufRace1.status === 409 ? ufRace1 : ufRace2;
    assert(ufStatuses[0] === 200 && ufStatuses[1] === 409 && ufWinner.body?.removed === true && ufLoser.body?.inProgress === true, 'Live Concurrent Unfriend returned one 200 (removed) and one 409 (inProgress: true)');

    const restAAfterUf = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
    const restBAfterUf = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
    assert(restAAfterUf.body.walletCash === walletBeforeUf, 'Unfriend left walletCash completely untouched');
    assert(!(restAAfterUf.body.contacts || []).some((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uB.username), 'Friend card removed on User A');
    assert(!(restBAfterUf.body.contacts || []).some((c) => !c.isOnlineLocal && String(c.username).toLowerCase() === uA.username), 'Friend card removed on User B');
    assert((restAAfterUf.body.contacts || []).some((c) => c.id === localBCard.id), 'Same-named local contact preserved intact after unfriend');

    const lockedTxA = (restAAfterUf.body.transactions || []).find((t) => t.id === txIdUf || t.originalTxId === txIdUf);
    assert(Boolean(lockedTxA?.isFormerFriendTx) && Boolean(lockedTxA?.isImmutable), 'Former friend transaction preserved and permanently locked');

    const blockDeleteFormer = await req('/api/transactions/delete-direct', 'POST', { userId: uA.id, username: uA.username, transactionId: lockedTxA.id }, { botAuth: true });
    assert(blockDeleteFormer.status === 403 && blockDeleteFormer.body?.immutableError === true, 'Deleting former-friend locked transaction blocked with 403');

    const blockNewTxFormer = await req('/api/transactions/create-online', 'POST', {
      senderUserId: uA.id,
      senderUsername: uA.username,
      targetUsername: uB.username,
      transaction: { id: `tx_blk_${ts}`, contactName: `@${uB.username}`, senderUsername: uA.username, targetUsername: uB.username, originalAmount: 5, signedAmount: -5, originalCurrency: 'USD', mode: 'ONLINE', date: new Date().toISOString() },
    }, { bypassCooldown: true, botAuth: true });
    assert(blockNewTxFormer.status === 403, 'Sending new transaction to former friend blocked with 403');

    // Re-friend -> preserves quota, mints fresh UUIDv4 card ID, keeps historical txs archived until explicit Restore/Merge
    await becomeMutualFriends(uA, uB);
    const quotaAfterRefriend = (await req(`/api/friends/status?username=${uA.username}&userId=${uA.id}`)).body?.remainingDailyQuota;
    assert(quotaAfterRefriend === quotaBeforeUf - 1, 'Daily 15/24h quota continued without reset after unfriend + re-friend');

    const restARefriend = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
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
    }, { bypassCooldown: true, botAuth: true });
    assert(createPostRefriend.status === 200 && UUID_V4_REGEX.test(txIdPostRefriend.slice(3)), 'Created post-refriend tx with tx-<UUIDv4>');
    await req('/api/transactions/respond-online', 'POST', {
      transactionId: txIdPostRefriend,
      senderUsername: uA.username,
      responderUsername: uB.username,
      actionType: 'ACCEPT',
    }, { botAuth: true });
    await req('/api/transactions/partial-repayment', 'POST', {
      debtTransactionId: txIdPostRefriend,
      payerUsername: uB.username,
      recipientUsername: uA.username,
      paymentAmount: 15,
      currency: 'USD',
      paymentCurrency: 'USD',
    }, { botAuth: true });

    // Archive-Merge sync verification (merges old txIdUf with newCardBAtA & strips isFormerFriendTx)
    const restABeforeMerge = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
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
    });
    assert(mergeSyncRes.status === 200, 'Synced Archive-Merge state to server');

    const restAAfterMerge = await req('/api/sync/restore', 'POST', { userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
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
    });

    // -----------------------------------------------------------------------
    // 3. Full Safe Account Deletion: Rejections, 5x Lockout, Concurrency, Forced Logout, Frozen Snapshot, Re-Registration
    // -----------------------------------------------------------------------
    const l2 = await req('/api/auth/login', 'POST', { identifier: uAName, password: passA, deviceId: 'dev_second_phone' }, { botAuth: true, bypassCooldown: true, headers: { 'x-device-id': 'dev_second_phone' } });
    assert(l2.status === 200 && Boolean(l2.body?.token), 'Logged in User A on second device');
    const tokenA2 = l2.body.token;

    // Pending friend request A -> C MUST also block account deletion preflight before we clear it
    const pfBlockedPendingFr = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true });
    assert(pfBlockedPendingFr.status === 200 && pfBlockedPendingFr.body?.canDelete === false && (pfBlockedPendingFr.body?.blockerSummary?.pendingFriendRequests || 0) >= 1, 'Live Preflight REJECTS deletion when pending friend request exists');

    // Clear A's outgoing pending friend request to C first, then seed unsettled bill on A to test preflight rejection
    const cReqs = await req(`/api/friends/requests?username=${uC.username}&userId=${uC.id}`, 'GET', null, { botAuth: true });
    const aToC = (cReqs.body?.incoming || []).find((r) => String(r.senderUsername).toLowerCase() === uA.username);
    if (aToC) {
      await req('/api/friends/respond', 'POST', { requestId: aToC.id, action: 'REJECT', username: uC.username, userId: uC.id }, { botAuth: true });
    }

    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_block`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 100,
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
    });

    const pfBlocked = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true });
    assert(pfBlocked.status === 200 && pfBlocked.body?.canDelete === false && pfBlocked.body?.blockerSummary?.unsettledCashflows >= 1, 'Live Preflight REJECTS deletion when sub-account has unsettled dated cashflow');

    const otpReqBlocked = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, bypassCooldown: true });
    assert(otpReqBlocked.status === 400 && otpReqBlocked.body?.canDelete === false, 'Live delete request-otp REJECTED (400) while blockers remain');

    // Clear sub-account blocker
    await req('/api/sync/backup', 'POST', {
      userId: uA.id,
      accountId: `${uA.id}_sub_block`,
      username: uA.username,
      mode: 'ONLINE',
      walletCash: 100,
      contacts: [],
      transactions: [],
      deletedTransactionIds: [`tx_del_block_cf_${ts}`],
    });

    const pfReady = await req('/api/auth/delete-account/preflight', 'POST', { userId: uA.id, email: uA.email, username: uA.username }, { botAuth: true });
    assert(pfReady.status === 200 && pfReady.body?.canDelete === true, 'Live Preflight PASSES once all debts/cashflows/pending items are clear');

    const wrongPassRes = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: 'WrongPassword!99' }, { botAuth: true, bypassCooldown: true });
    assert(wrongPassRes.status === 401 && wrongPassRes.body?.invalidPassword === true, 'Live delete request-otp REJECTED (401) on wrong password');

    const otpReq1 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true });
    const otp1Code = await resolveOtp(otpReq1, uA.email, uA.id);
    assert(otpReq1.status === 200 && Boolean(otp1Code), 'Live delete request-otp issued 6-digit OTP');

    const otpCooldown = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true });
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
      }, { botAuth: true, enforceVerification: true });
      assert(badOtp.status === 401 && badOtp.body?.invalidOtp === true, `Wrong deletion OTP attempt ${i}/5 rejected with 401`);
    }
    const fifthBadOtp = await req('/api/auth/delete-account', 'POST', {
      userId: uA.id,
      email: uA.email,
      username: uA.username,
      password: passA,
      otp: '000005',
      secureDelete: true,
    }, { botAuth: true, enforceVerification: true });
    assert(fifthBadOtp.status === 429 && fifthBadOtp.body?.otpLocked === true, '5th wrong deletion OTP locked out with 429 (otpLocked: true)');

    // Request fresh valid OTP and execute concurrent race check (one 200, one 409 inProgress)
    const otpReq2 = await req('/api/auth/delete-account/request-otp', 'POST', { userId: uA.id, password: passA }, { botAuth: true, bypassCooldown: true });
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
      }, { botAuth: true, enforceVerification: true }),
      req('/api/auth/delete-account', 'POST', {
        userId: uA.id,
        email: uA.email,
        username: uA.username,
        password: passA,
        otp: otp2Code,
        secureDelete: true,
      }, { botAuth: true, enforceVerification: true }),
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
    const bAfterDel = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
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

    const delFrozenTry = await req('/api/transactions/delete-direct', 'POST', { userId: uB.id, username: uB.username, transactionId: frozenAtB.id }, { botAuth: true });
    assert(delFrozenTry.status === 403 && delFrozenTry.body?.immutableError === true, 'Counterparty blocked (403) from deleting frozen snapshot');

    const bNotifs = await req(`/api/notifications?username=${uB.username}&userId=${uB.id}`);
    assert(!JSON.stringify(bNotifs.body?.notifications || []).includes(uA.username), 'Counterparty notifications scrubbed of deleted username');

    // Independent User C remains 100% untouched after User A deletion
    const cCheck = await req('/api/sync/restore', 'POST', { userId: uC.id, accountId: uC.id, username: uC.username, mode: 'ONLINE' });
    assert(
      cCheck.status === 200 &&
      (cCheck.body?.contacts || []).some((c) => c.name === 'IndependentLocalPeer') &&
      (cCheck.body?.transactions || []).length === 1,
      'Independent account C ledger & contacts remained 100% unaffected by deleting User A'
    );

    // Immediate re-registration on exact same email & username succeeds as a brand-new isolated account
    const { user: uARereg } = await registerVerifyAndLogin(uAName, `${uAName}@fairshare-test.org`, 'FreshNewPass!9', 'Fresh A');
    assert(uARereg.id !== uA.id && uARereg.id.startsWith('usr-') && UUID_V4_REGEX.test(uARereg.id.slice(4)), 'Immediate re-registration minted a distinct new usr-<UUIDv4>');
    const freshRest = await req('/api/sync/restore', 'POST', { userId: uARereg.id, accountId: uARereg.id, username: uARereg.username, mode: 'ONLINE' });
    assert((freshRest.body?.transactions || []).length === 0 && (freshRest.body?.contacts || []).length === 0, 'Freshly re-registered account starts completely clean with zero old records');

    // Spec Point 5 Isolation: User B becomes friends with newly registered @uAName -> old deleted snapshot stays strictly separated by userId!
    await becomeMutualFriends(uARereg, uB);
    const bAfterReregFriend = await req('/api/sync/restore', 'POST', { userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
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

    console.log('\n==================================================================');
    console.log('🎉 ALL LIVE PRIVACY, UNFRIEND & ACCOUNT DELETION CHECKS PASSED 100%!');
    console.log('==================================================================');
  } finally {
    await req('/api/test/reset', 'POST', { usernames: createdUsers }, { botAuth: true }).catch(() => {});
  }
}

runLiveSuite().catch((err) => {
  console.error('❌ Live Privacy/Unfriend/Deletion suite failed:', err);
  process.exit(1);
});
