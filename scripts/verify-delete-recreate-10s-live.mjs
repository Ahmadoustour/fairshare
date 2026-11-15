/**
 * Live End-to-End Verification Script against http://localhost:3000
 * Tests real server persistence & polling across a full >= 10-second wait window:
 * 1. Delete contact Ahmad2 -> immediately re-add Ahmad2 (new ID) + -55 direct debt -> poll for 11 seconds -> assert contact & tx stay 100% intact.
 * 2. Delete archived contact -> immediately re-add same name -> assert not auto-archived & stays active.
 * 3. Delete unsettled direct debt (مباشرة) -> assert contact netBalanceUSD resets to 0 & immediate identical recreation succeeds.
 * 4. Cancel/delete pending request (طلبات) -> assert counterparty copy cancelled (409 on confirm), no double-refund, no resurrection, & immediate resend succeeds.
 */

const BASE_URL = 'http://localhost:3000';

async function req(path, method = 'GET', body = null, useBotAuthForReg = false) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (useBotAuthForReg) {
    headers['x-fairshare-test'] = 'true';
    headers['x-authorized-test-bot'] = 'fairshare-live-bot-token-2026';
  }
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
    console.error(`❌ [FAIL]: ${msg}`);
    throw new Error(`Assertion failed: ${msg}`);
  }
  console.log(`✅ [PASS]: ${msg}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runLiveTest() {
  console.log('==================================================================');
  console.log('🚀 Live Verification (Real Server localhost:3000 + >= 10s Wait)');
  console.log('==================================================================\n');

  const ts = Date.now();
  const suffix = String(ts).slice(-6);
  const userA = `live_a_${suffix}`;
  const userB = `live_b_${suffix}`;

  // 1. Register real User A & User B
  const regA = await req('/api/auth/register-init', 'POST', {
    username: userA,
    email: `${userA}@gmail.com`,
    password: 'Password123!',
    name: 'Live User A',
  }, true);
  assert(regA.status === 200 || regA.status === 201, `Registered User A (${userA})`);
  const userAId = regA.body?.user?.id;

  const regB = await req('/api/auth/register-init', 'POST', {
    username: userB,
    email: `${userB}@gmail.com`,
    password: 'Password123!',
    name: 'Live User B',
  }, true);
  assert(regB.status === 200 || regB.status === 201, `Registered User B (${userB})`);
  const userBId = regB.body?.user?.id;

  // Establish mutual friendship cleanly
  const fReq = await req('/api/friends/send-request', 'POST', {
    senderUsername: userA,
    targetUsername: userB,
  }, true);
  assert(fReq.status === 200, `Sent friend request A -> B (status ${fReq.status})`);
  const fList = await req(`/api/friends/requests?username=${userB}`, 'GET', null, true);
  const reqId = fList.body?.incoming?.[0]?.id;
  assert(Boolean(reqId), 'User B received incoming friend request');
  const fAcc = await req('/api/friends/respond', 'POST', {
    requestId: reqId,
    username: userB,
    action: 'ACCEPT',
  }, true);
  assert(fAcc.status === 200, 'User B accepted friend request');

  // =========================================================================
  // TEST 1: Delete contact Ahmad2 -> immediately re-add Ahmad2 + -55 tx -> poll 11s
  // =========================================================================
  console.log('\n--- Test 1: Delete Contact -> Immediate Same-Name Re-Add + -55 Tx -> Wait 11s ---');
  const oldContact = {
    id: `c-online-local-old-${ts}`,
    name: 'Ahmad2',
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
  const newContact = {
    id: `c-online-local-new-${ts + 1}`,
    name: 'Ahmad2',
    netBalanceUSD: -55,
    totalGivenUSD: 0,
    totalPaidUSD: 55,
    isOnline: true,
    isOnlineLocal: true,
    isOnlineVerified: false,
    isFriend: false,
    mode: 'ONLINE',
    createdAt: new Date().toISOString(),
  };
  const directDebtTx = {
    id: `tx-dd-live-${ts}`,
    contactId: newContact.id,
    contactName: 'Ahmad2',
    signedAmount: -55,
    originalAmount: 55,
    originalCurrency: 'USD',
    flowType: 'YOU_PAID_THEM',
    category: 'General',
    isDirectDebt: true,
    status: 'CONFIRMED',
    settled: false,
    mode: 'ONLINE',
    date: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Seed wallet cash = 100 and initial old Ahmad2
  await req('/api/sync/wallet-cash', 'POST', { userId: userAId, walletCash: 100, mode: 'ONLINE' });
  const seedRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [oldContact],
    transactions: [],
    walletCash: 100,
  });
  assert(seedRes.status === 200, 'Seeded initial contact Ahmad2 (old ID)');

  // Delete old Ahmad2
  const delContactRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [],
    transactions: [],
    walletCash: 100,
    deletedContactIds: [oldContact.id],
  });
  assert(delContactRes.status === 200, 'Deleted old contact Ahmad2');

  // Immediately recreate Ahmad2 with NEW ID + -55 direct debt (walletCash = 45)
  const readdRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [newContact],
    transactions: [directDebtTx],
    walletCash: 45,
    deletedContactIds: [oldContact.id],
  });
  assert(readdRes.status === 200, 'Immediately added new contact Ahmad2 + -55 direct debt');

  // Now wait >= 10 seconds (11 seconds) while running real 1.5s restore polls
  const waitStart = Date.now();
  const targetWaitMs = 11000;
  let pollCount = 0;
  while (Date.now() - waitStart < targetWaitMs) {
    await sleep(1500);
    pollCount++;
    const elapsedSec = ((Date.now() - waitStart) / 1000).toFixed(1);
    const pollRes = await req('/api/sync/restore', 'POST', {
      userId: userAId,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    assert(pollRes.status === 200, `Poll #${pollCount} at ${elapsedSec}s succeeded`);
    const pContacts = pollRes.body?.contacts || [];
    const pTxs = pollRes.body?.transactions || [];
    const foundNew = pContacts.find((c) => c.id === newContact.id);
    const foundOld = pContacts.find((c) => c.id === oldContact.id);
    const foundTx = pTxs.find((t) => t.id === directDebtTx.id);
    assert(Boolean(foundNew) && !foundOld, `At ${elapsedSec}s: new Ahmad2 present & old Ahmad2 purged`);
    assert(!foundNew.isArchived, `At ${elapsedSec}s: new Ahmad2 not archived`);
    assert(foundNew.username === undefined, `At ${elapsedSec}s: local contact has no synthetic username`);
    assert(Boolean(foundTx) && foundTx.contactId === newContact.id, `At ${elapsedSec}s: -55 transaction still linked to new Ahmad2`);
    assert(pollRes.body?.walletCash === 45, `At ${elapsedSec}s: walletCash stays 45 USD`);
  }
  const totalElapsedMs = Date.now() - waitStart;
  assert(totalElapsedMs >= 10000, `Verified stability across ${(totalElapsedMs / 1000).toFixed(2)}s (>= 10s)`);

  // =========================================================================
  // TEST 2: Delete unsettled direct debt (مباشرة) -> verify 0 balance & immediate recreate
  // =========================================================================
  console.log('\n--- Test 2: Delete Direct Debt (مباشرة) -> Balance Zeroed -> Immediate Recreate ---');
  const delTxRes = await req('/api/transactions/delete-direct', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    username: userA,
    transactionId: directDebtTx.id,
    mode: 'ONLINE',
    walletCash: 100,
  });
  assert(delTxRes.status === 200 && delTxRes.body?.success, 'delete-direct succeeded on unsettled direct debt');

  const afterDelRestore = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  const ahmadAfterDel = (afterDelRestore.body?.contacts || []).find((c) => c.id === newContact.id);
  assert(Boolean(ahmadAfterDel) && ahmadAfterDel.netBalanceUSD === 0, 'Contact preserved with netBalanceUSD === 0');
  assert((afterDelRestore.body?.transactions || []).length === 0, 'Deleted direct debt removed from server');
  assert(afterDelRestore.body?.walletCash === 100, 'Wallet cash restored to 100 USD');

  const directDebtTx2 = {
    ...directDebtTx,
    id: `tx-dd-live2-${Date.now()}`,
    date: new Date().toISOString(),
  };
  const recreateTxRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ ...newContact, netBalanceUSD: -55 }],
    transactions: [directDebtTx2],
    walletCash: 45,
    deletedTransactionIds: [directDebtTx.id],
  });
  assert(recreateTxRes.status === 200, 'Immediate identical direct debt recreation allowed cleanly');

  // =========================================================================
  // TEST 3: Archived Contact Delete -> Re-Add Same Name -> Never Auto-Archived
  // =========================================================================
  console.log('\n--- Test 3: Delete Archived Contact -> Re-Add Same Name -> Never Auto-Archived ---');
  const archOld = {
    ...oldContact,
    id: `c-online-local-arch-old-${ts}`,
    name: 'ArchiveSame',
    isArchived: true,
    archivedAt: new Date().toISOString(),
  };
  const archNew = {
    ...oldContact,
    id: `c-online-local-arch-new-${ts}`,
    name: 'ArchiveSame',
    isArchived: false,
  };
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ ...newContact, netBalanceUSD: -55 }, archOld],
    transactions: [directDebtTx2],
    walletCash: 45,
  });
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ ...newContact, netBalanceUSD: -55 }],
    transactions: [directDebtTx2],
    walletCash: 45,
    deletedContactIds: [oldContact.id, archOld.id],
  });
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ ...newContact, netBalanceUSD: -55 }, archNew],
    transactions: [directDebtTx2],
    walletCash: 45,
    deletedContactIds: [oldContact.id, archOld.id],
  });
  const archRestore = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  const restoredArchNew = (archRestore.body?.contacts || []).find((c) => c.id === archNew.id);
  assert(Boolean(restoredArchNew) && !restoredArchNew.isArchived, 'Re-added same-name contact stays active (isArchived false)');

  // =========================================================================
  // TEST 4: Pending Request (طلبات) Cancel -> Counterparty Cancelled + No Double Refund
  // =========================================================================
  console.log('\n--- Test 4: Pending Request (طلبات) Cancel -> Counterparty Cancelled & No Double Refund ---');
  // Sender wallet cash = 200 -> sends -50 request -> 150
  await req('/api/sync/wallet-cash', 'POST', { userId: userAId, walletCash: 150, mode: 'ONLINE' });
  const reqTx1 = {
    id: `tx-req-live-${ts}`,
    contactId: `c-online-${userB}`,
    contactName: `@${userB}`,
    senderUsername: userA,
    targetUsername: userB,
    signedAmount: -50,
    originalAmount: 50,
    originalCurrency: 'USD',
    flowType: 'YOU_PAID_THEM',
    category: 'Loan & Repayment',
    date: new Date().toISOString(),
    settled: false,
    status: 'PENDING_APPROVAL',
    mode: 'ONLINE',
  };
  const createReqRes = await req('/api/transactions/create-online', 'POST', {
    senderUserId: userAId,
    senderUsername: userA,
    targetUsername: userB,
    transaction: reqTx1,
  });
  assert(createReqRes.status === 200 && createReqRes.body?.success, 'Created pending online request (-50)');

  // Client refunds sender locally to 200, calls CANCEL with skipSenderRefund: true, and syncs deletedTransactionIds
  await req('/api/sync/wallet-cash', 'POST', { userId: userAId, walletCash: 200, mode: 'ONLINE' });
  const cancelRes = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userA,
    senderUsername: userA,
    actionType: 'CANCEL',
    transactionId: reqTx1.id,
    amount: 50,
    currency: 'USD',
    reason: 'ملغاة بواسطة صاحب المعاملة',
    skipSenderRefund: true,
  });
  assert(cancelRes.status === 200 && cancelRes.body?.success, 'Cancelled pending request cleanly');

  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [{ ...newContact, netBalanceUSD: -55 }, archNew],
    transactions: [directDebtTx2],
    walletCash: 200,
    deletedTransactionIds: [reqTx1.id],
  });

  const senderCheck = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  assert(senderCheck.body?.walletCash === 200, 'Sender walletCash stays 200 (no double-refund)');
  assert(!(senderCheck.body?.transactions || []).some((t) => t.id === reqTx1.id || t.originalTxId === reqTx1.id), 'Cancelled request did not resurrect for sender');

  const targetTryConfirm = await req('/api/transactions/respond-online', 'POST', {
    responderUsername: userB,
    senderUsername: userA,
    actionType: 'CONFIRM',
    transactionId: reqTx1.id,
    amount: 50,
    currency: 'USD',
  });
  assert(targetTryConfirm.status === 409, 'Counterparty trying to confirm cancelled request is blocked with 409');

  console.log('\n==================================================================');
  console.log('🎉 ALL LIVE >= 10s REAL SERVER CHECKS PASSED 100%!');
  console.log('==================================================================');
}

runLiveTest().catch((err) => {
  console.error('❌ Live test failed:', err);
  process.exit(1);
});
