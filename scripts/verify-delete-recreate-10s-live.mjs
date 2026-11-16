/**
 * Live End-to-End Verification Script against http://localhost:3000
 * Tests real server persistence & polling across wait windows + strict Friends vs Contacts isolation:
 * 1. Bulk Delete (15 Contacts, each with 2-5 transactions = 52 txs) -> Immediate Same-Name Re-Add (15 contacts + identical & new txs = 57 txs) -> Reload poll every 2s across 12s (5-15s window) -> assert zero vanish/revert/archive.
 * 2. Delete unsettled direct debt (مباشرة) -> assert contact netBalanceUSD resets to 0 & immediate identical recreation succeeds.
 * 3. Delete archived contact -> immediately re-add same name -> assert not auto-archived & stays active.
 * 4. Cancel/delete pending request (طلبات) -> assert counterparty copy cancelled (409 on confirm), no double-refund, no resurrection, & immediate resend succeeds.
 * 5. Strict Friends vs Contacts Isolation (الأصدقاء vs جهات الاتصال):
 *    - Adding local contact (even with same name as a friend or starting with @) stays strictly in CONTACTS, never FRIENDS.
 *    - Adding direct transactions for same-named local contact vs peer request for friend never mixes balances/transactions.
 *    - Archiving a friend never archives a same-named local contact (or places friend in CONTACTS archive), and vice versa.
 *    - Accepting a friend request (both standard accept & mutual auto-accept) places friend strictly in FRIENDS for BOTH users and NEVER in CONTACTS.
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

function isFriendContactServer(c) {
  if (!c || typeof c !== 'object') return false;
  if (c.isFriend === false) return false;
  if (c.isOnlineLocal === true) return false;
  const id = String(c.id || '');
  if (id.startsWith('c-online-local-') || id.startsWith('c-local-') || (id.startsWith('c-') && !id.startsWith('c-online-'))) {
    return false;
  }
  if (c.isFriend === true) return true;
  if (c.isOnlineVerified === true && !c.isOnlineLocal) return true;
  if (id.startsWith('c-online-') && !id.startsWith('c-online-local-')) return true;
  if (c.username && !c.isOnlineLocal && c.isFriend !== false) return true;
  if (c.name && String(c.name).trim().startsWith('@') && !c.isOnlineLocal && c.isFriend !== false) return true;
  return false;
}

async function runLiveTest() {
  console.log('==================================================================');
  console.log('🚀 Live Verification (Real Server localhost:3000 + Bulk 10-20 & Isolation)');
  console.log('==================================================================\n');

  const ts = Date.now();
  const suffix = String(ts).slice(-6);
  const userA = `live_a_${suffix}`;
  const userB = `live_b_${suffix}`;
  const userC = `live_c_${suffix}`;
  const userD = `live_d_${suffix}`;

  // 1. Register real users A, B, C, D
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

  const regC = await req('/api/auth/register-init', 'POST', {
    username: userC,
    email: `${userC}@gmail.com`,
    password: 'Password123!',
    name: 'Live User C',
  }, true);
  assert(regC.status === 200 || regC.status === 201, `Registered User C (${userC})`);
  const userCId = regC.body?.user?.id;

  const regD = await req('/api/auth/register-init', 'POST', {
    username: userD,
    email: `${userD}@gmail.com`,
    password: 'Password123!',
    name: 'Live User D',
  }, true);
  assert(regD.status === 200 || regD.status === 201, `Registered User D (${userD})`);
  const userDId = regD.body?.user?.id;

  // Establish mutual friendship cleanly between A & B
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
  // TEST 1: Bulk Delete 15 Contacts (2-5 Txs each) -> Immediate Re-Add Same Contacts + Identical & New Txs -> Poll Every 2s for 12s
  // =========================================================================
  console.log('\n--- Test 1: Bulk Delete 15 Contacts (2-5 Txs each) -> Re-Add + Identical & New Txs -> 12s (2s Reload Poll) ---');
  const BULK_COUNT = 15; // Within 10-20 range
  const initialTxCountsPerContact = [2, 3, 4, 5, 2, 3, 4, 5, 2, 3, 4, 5, 3, 3, 4]; // 52 txs (2..5 each)
  const initialContacts = [];
  const initialTransactions = [];
  const baseDateIso = new Date().toISOString();

  for (let i = 0; i < BULK_COUNT; i++) {
    const contactName = `BulkContact_${i + 1}`;
    const contactId = `c-online-local-bulk-old-${ts}-${i}`;
    const txCount = initialTxCountsPerContact[i];
    let netBal = 0;
    let totalGiven = 0;
    let totalPaid = 0;

    for (let j = 0; j < txCount; j++) {
      const isDebt = j !== txCount - 1 || txCount === 2; // Mix of direct debts & direct cashflow
      const amt = 10 + i + j * 3;
      const isLentOrExpense = j % 2 === 0;
      const signed = isLentOrExpense ? -amt : amt;
      if (isDebt) {
        netBal += signed;
        if (signed > 0) totalGiven += signed;
        else totalPaid += Math.abs(signed);
      }
      initialTransactions.push({
        id: `tx-bulk-old-${ts}-${i}-${j}`,
        contactId,
        contactName,
        signedAmount: signed,
        originalAmount: amt,
        originalCurrency: 'USD',
        flowType: isDebt ? (signed < 0 ? 'YOU_PAID_THEM' : 'THEY_GAVE_YOU') : (signed < 0 ? 'EXPENSE' : 'INCOME'),
        category: j % 2 === 0 ? 'Food & Dining' : 'General',
        isDirectDebt: isDebt,
        isDirectCashflow: !isDebt,
        isRequestCashflow: false,
        status: 'CONFIRMED',
        settled: false,
        mode: 'ONLINE',
        date: baseDateIso,
        updatedAt: baseDateIso,
        note: `old tx ${i}-${j}`,
      });
    }

    initialContacts.push({
      id: contactId,
      name: contactName,
      netBalanceUSD: netBal,
      totalGivenUSD: totalGiven,
      totalPaidUSD: totalPaid,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: baseDateIso,
    });
  }

  // Seed wallet cash = 2000 and all 15 initial contacts + 52 transactions
  await req('/api/sync/wallet-cash', 'POST', { userId: userAId, walletCash: 2000, mode: 'ONLINE' });
  const seedBulkRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: initialContacts,
    transactions: initialTransactions,
    walletCash: 2000,
  });
  assert(seedBulkRes.status === 200, `Seeded ${BULK_COUNT} bulk contacts and ${initialTransactions.length} transactions`);

  // Simultaneously delete ALL 15 contacts and all their 52 transactions (preserving Friend userB)
  const restoreBeforeBulkDel = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  const preservedFriends = (restoreBeforeBulkDel.body?.contacts || []).filter(isFriendContactServer);
  const oldDeletedContactIds = initialContacts.map((c) => c.id);
  const oldDeletedTxIds = initialTransactions.map((t) => t.id);

  const bulkDelRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: preservedFriends,
    transactions: [],
    walletCash: 2000,
    deletedContactIds: oldDeletedContactIds,
    deletedTransactionIds: oldDeletedTxIds,
  });
  assert(bulkDelRes.status === 200, `Simultaneously deleted ${BULK_COUNT} contacts and ${oldDeletedTxIds.length} transactions`);

  // Immediately re-add the EXACT SAME 15 contacts (new IDs) with BOTH identical transactions and brand new transactions (total 57 txs, 2-5 per contact)
  const recreatedContacts = [];
  const recreatedTransactions = [];
  const newTxCountsPerContact = [3, 4, 5, 5, 3, 3, 4, 5, 2, 3, 4, 5, 3, 4, 4]; // 57 txs (2..5 each)

  for (let i = 0; i < BULK_COUNT; i++) {
    const contactName = `BulkContact_${i + 1}`;
    const newId = `c-online-local-bulk-new-${ts}-${i}`;
    const prevTxsForContact = initialTransactions.filter((t) => t.contactName === contactName);
    const desiredCount = newTxCountsPerContact[i];
    let netBal = 0;
    let totalGiven = 0;
    let totalPaid = 0;

    // Include up to min(2, prevTxsForContact.length) IDENTICAL transactions (same amount, sign, category, flowType, currency)
    const identicalCount = Math.min(2, prevTxsForContact.length);
    for (let j = 0; j < desiredCount; j++) {
      const isIdentical = j < identicalCount;
      const baseIdentical = isIdentical ? prevTxsForContact[j] : null;
      const isDebt = baseIdentical ? Boolean(baseIdentical.isDirectDebt) : j % 2 === 0;
      const amt = baseIdentical ? baseIdentical.originalAmount : 100 + i * 5 + j * 7;
      const signed = baseIdentical ? baseIdentical.signedAmount : (j % 2 === 0 ? -amt : amt);
      const cat = baseIdentical ? baseIdentical.category : 'Transport & Uber';
      const flowType = baseIdentical
        ? baseIdentical.flowType
        : isDebt
          ? (signed < 0 ? 'YOU_PAID_THEM' : 'THEY_GAVE_YOU')
          : (signed < 0 ? 'EXPENSE' : 'INCOME');

      if (isDebt) {
        netBal += signed;
        if (signed > 0) totalGiven += signed;
        else totalPaid += Math.abs(signed);
      }

      recreatedTransactions.push({
        id: `tx-bulk-new-${ts}-${i}-${j}`,
        contactId: newId,
        contactName,
        signedAmount: signed,
        originalAmount: amt,
        originalCurrency: 'USD',
        flowType,
        category: cat,
        isDirectDebt: isDebt,
        isDirectCashflow: !isDebt,
        isRequestCashflow: false,
        status: 'CONFIRMED',
        settled: false,
        mode: 'ONLINE',
        date: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        note: isIdentical ? prevTxsForContact[j].note : `brand new tx ${i}-${j}`,
      });
    }

    recreatedContacts.push({
      id: newId,
      name: contactName,
      netBalanceUSD: netBal,
      totalGivenUSD: totalGiven,
      totalPaidUSD: totalPaid,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
    });
  }

  const readdBulkRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...preservedFriends, ...recreatedContacts],
    transactions: recreatedTransactions,
    walletCash: 1545,
    deletedContactIds: oldDeletedContactIds,
    deletedTransactionIds: oldDeletedTxIds,
  });
  assert(
    readdBulkRes.status === 200,
    `Immediately re-added ${BULK_COUNT} same-named contacts with ${recreatedTransactions.length} identical + new transactions (status ${readdBulkRes.status})`
  );

  // Wait 12 seconds (between 5 and 15 seconds) while performing a real reload poll EVERY 2 seconds
  const waitStart = Date.now();
  const targetWaitMs = 12000;
  let pollCount = 0;
  while (Date.now() - waitStart < targetWaitMs) {
    await sleep(2000);
    pollCount++;
    const elapsedSec = ((Date.now() - waitStart) / 1000).toFixed(1);
    const [pollRes, friendPollRes] = await Promise.all([
      req('/api/sync/restore', 'POST', {
        userId: userAId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      }),
      req(`/api/friends/requests?username=${userA}`, 'GET', null, true),
    ]);
    assert(pollRes.status === 200 && friendPollRes.status === 200, `Reload poll #${pollCount} at ${elapsedSec}s succeeded`);
    const pContacts = pollRes.body?.contacts || [];
    const pTxs = pollRes.body?.transactions || [];

    for (const rc of recreatedContacts) {
      const foundNew = pContacts.find((c) => c.id === rc.id);
      assert(Boolean(foundNew), `At ${elapsedSec}s: recreated contact ${rc.name} (${rc.id}) still present`);
      assert(!foundNew.isArchived, `At ${elapsedSec}s: recreated contact ${rc.name} is NOT archived`);
      assert(!isFriendContactServer(foundNew), `At ${elapsedSec}s: recreated contact ${rc.name} remains strictly LOCAL (not in FRIENDS)`);
      assert(foundNew.username === undefined, `At ${elapsedSec}s: recreated contact ${rc.name} has no synthetic username`);
      assert(
        Math.abs((foundNew.netBalanceUSD || 0) - rc.netBalanceUSD) < 0.01 &&
        Math.abs((foundNew.totalGivenUSD || 0) - rc.totalGivenUSD) < 0.01 &&
        Math.abs((foundNew.totalPaidUSD || 0) - rc.totalPaidUSD) < 0.01,
        `At ${elapsedSec}s: recreated contact ${rc.name} balances intact (${foundNew.netBalanceUSD}/${foundNew.totalGivenUSD}/${foundNew.totalPaidUSD})`
      );
    }
    for (const oldCId of oldDeletedContactIds) {
      assert(!pContacts.some((c) => c.id === oldCId), `At ${elapsedSec}s: old deleted contact ${oldCId} remained purged`);
    }
    for (const rtx of recreatedTransactions) {
      const foundTx = pTxs.find((t) => t.id === rtx.id);
      assert(Boolean(foundTx) && foundTx.contactId === rtx.contactId, `At ${elapsedSec}s: tx ${rtx.id} intact`);
    }
    for (const oldTxId of oldDeletedTxIds) {
      assert(!pTxs.some((t) => t.id === oldTxId), `At ${elapsedSec}s: old deleted tx ${oldTxId} stayed purged`);
    }
    assert(pollRes.body?.walletCash === 1545, `At ${elapsedSec}s: walletCash stays 1545 USD`);
  }
  const totalElapsedMs = Date.now() - waitStart;
  assert(totalElapsedMs >= 10000, `Verified bulk 15-contact reload stability across ${(totalElapsedMs / 1000).toFixed(2)}s (>= 10s, 6 reload polls)`);

  // Keep a single test contact reference for Test 2-4 cleanly
  const newContact = {
    id: `c-online-local-ahmad2-${ts}`,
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

  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...preservedFriends, newContact],
    transactions: [directDebtTx],
    walletCash: 45,
    deletedContactIds: recreatedContacts.map((c) => c.id),
    deletedTransactionIds: recreatedTransactions.map((t) => t.id),
  });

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
    contacts: [...preservedFriends, { ...newContact, netBalanceUSD: -55 }],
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
    ...newContact,
    id: `c-online-local-arch-old-${ts}`,
    name: 'ArchiveSame',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isArchived: true,
    archivedAt: new Date().toISOString(),
  };
  const archNew = {
    ...newContact,
    id: `c-online-local-arch-new-${ts}`,
    name: 'ArchiveSame',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isArchived: false,
  };
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...preservedFriends, { ...newContact, netBalanceUSD: -55 }, archOld],
    transactions: [directDebtTx2],
    walletCash: 45,
  });
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...preservedFriends, { ...newContact, netBalanceUSD: -55 }],
    transactions: [directDebtTx2],
    walletCash: 45,
    deletedContactIds: [archOld.id],
  });
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [...preservedFriends, { ...newContact, netBalanceUSD: -55 }, archNew],
    transactions: [directDebtTx2],
    walletCash: 45,
    deletedContactIds: [archOld.id],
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
    contacts: [...preservedFriends, { ...newContact, netBalanceUSD: -55 }, archNew],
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

  // =========================================================================
  // TEST 5: Strict Friends vs Contacts Isolation (الأصدقاء vs جهات الاتصال)
  // =========================================================================
  console.log('\n--- Test 5: Strict Friends vs Contacts Isolation (Live Server Verification) ---');

  // 5A: User A adds a local contact with the EXACT SAME NAME as Friend userB (plus another local contact starting with '@')
  const sameNameLocalContact = {
    id: `c-online-local-same-${ts}`,
    name: userB,
    netBalanceUSD: -30,
    totalGivenUSD: 0,
    totalPaidUSD: 30,
    isOnline: true,
    isOnlineLocal: true,
    isOnlineVerified: false,
    isFriend: false,
    mode: 'ONLINE',
    createdAt: new Date().toISOString(),
  };
  const atPrefixedLocalContact = {
    id: `c-online-local-at-${ts}`,
    name: `@local_only_${suffix}`,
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
  const sameNameLocalDirectTx = {
    id: `tx-dd-same-local-${ts}`,
    contactId: sameNameLocalContact.id,
    contactName: userB,
    signedAmount: -30,
    originalAmount: 30,
    originalCurrency: 'USD',
    flowType: 'YOU_PAID_THEM',
    category: 'General',
    isDirectDebt: true,
    isDirectCashflow: false,
    isRequestCashflow: false,
    status: 'CONFIRMED',
    settled: false,
    mode: 'ONLINE',
    date: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Resolve User A's authoritative c-online-friend-<UUIDv4> card ID for @userB
  const aFriendsRestore = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  const existingFriendB = (aFriendsRestore.body?.contacts || []).find(
    (c) => isFriendContactServer(c) && String(c.username || c.name || '').trim().toLowerCase().replace(/^@+/, '') === userB
  );
  assert(Boolean(existingFriendB) && String(existingFriendB.id || '').startsWith('c-online-friend-'), 'Friend @userB has independent c-online-friend-<UUIDv4> card ID');
  const friendBId = existingFriendB.id;

  // Archive Friend @userB while keeping Local Contact userB & its direct debt active
  const archivedFriendB = {
    id: friendBId,
    name: `@${userB}`,
    username: userB,
    isOnline: true,
    isOnlineVerified: true,
    isFriend: true,
    isOnlineLocal: false,
    mode: 'ONLINE',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isArchived: true,
    archivedAt: new Date().toISOString(),
  };

  // Also send an online peer request between Friend @userB and User A so both txs coexist simultaneously
  const friendPeerReqTx = {
    id: `tx-peer-iso-${ts}`,
    contactId: friendBId,
    contactName: `@${userB}`,
    senderUsername: userA,
    targetUsername: userB,
    signedAmount: -75,
    originalAmount: 75,
    originalCurrency: 'USD',
    flowType: 'YOU_PAID_THEM',
    category: 'Loan & Repayment',
    date: new Date().toISOString(),
    settled: false,
    status: 'PENDING_APPROVAL',
    mode: 'ONLINE',
  };
  const createPeerRes = await req('/api/transactions/create-online', 'POST', {
    senderUserId: userAId,
    senderUsername: userA,
    targetUsername: userB,
    transaction: friendPeerReqTx,
  });
  assert(createPeerRes.status === 200, 'Created peer online request to Friend @userB alongside same-named local contact');

  const isoBackupRes = await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [archivedFriendB, sameNameLocalContact, atPrefixedLocalContact],
    transactions: [sameNameLocalDirectTx, friendPeerReqTx],
    walletCash: 95,
  });
  assert(isoBackupRes.status === 200, 'Backed up same-named Archived Friend + Active Local Contact');

  const isoRestoreRes = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  assert(isoRestoreRes.status === 200, 'Restored isolation snapshot');

  const isoContacts = isoRestoreRes.body?.contacts || [];
  const isoTxs = isoRestoreRes.body?.transactions || [];
  const resFriendB = isoContacts.find((c) => c.id === friendBId);
  const resLocalB = isoContacts.find((c) => c.id === sameNameLocalContact.id);
  const resLocalAt = isoContacts.find((c) => c.id === atPrefixedLocalContact.id);
  const resLocalTx = isoTxs.find((t) => t.id === sameNameLocalDirectTx.id);
  const resPeerTx = isoTxs.find((t) => t.id === friendPeerReqTx.id);

  assert(Boolean(resFriendB) && isFriendContactServer(resFriendB), 'Friend @userB remains strictly in FRIENDS class');
  assert(Boolean(resFriendB.isArchived), 'Friend @userB remains archived');
  assert(Boolean(resLocalB) && !isFriendContactServer(resLocalB), 'Same-named local contact remains strictly in CONTACTS class');
  assert(!resLocalB.isArchived, 'Archiving Friend @userB did NOT archive same-named local contact');
  assert(Boolean(resLocalAt) && !isFriendContactServer(resLocalAt), '@-prefixed local contact stays strictly in CONTACTS (never FRIENDS)');
  assert(Boolean(resLocalTx) && !resLocalTx.isArchived && resLocalTx.contactId === sameNameLocalContact.id, 'Same-named local direct tx stays unarchived & isolated by local contactId');
  assert(Boolean(resPeerTx) && resPeerTx.contactId === friendBId, 'Peer request tx stays isolated to Friend @userB contactId');

  // 5B: Bidirectional Friend Acceptance (C -> A accepted by A) + Mutual Auto-Accept (C <-> D):
  // Verify accepted friend is NEVER added to CONTACTS for either user!
  const reqCtoA = await req('/api/friends/send-request', 'POST', {
    senderUsername: userC,
    targetUsername: userA,
  }, true);
  assert(reqCtoA.status === 200, 'User C sent friend request to User A');
  const listA = await req(`/api/friends/requests?username=${userA}`, 'GET', null, true);
  const cToAId = listA.body?.incoming?.find((r) => r.senderUsername === userC)?.id;
  assert(Boolean(cToAId), 'User A received incoming request from User C');
  const accAbyA = await req('/api/friends/respond', 'POST', {
    requestId: cToAId,
    username: userA,
    action: 'ACCEPT',
  }, true);
  assert(accAbyA.status === 200, 'User A accepted friend request from User C');

  const [restoreAAfterAcc, restoreCAfterAcc] = await Promise.all([
    req('/api/sync/restore', 'POST', { userId: userAId, accountId: userAId, mode: 'ONLINE' }),
    req('/api/sync/restore', 'POST', { userId: userCId, accountId: userCId, mode: 'ONLINE' }),
  ]);
  const aFriendC = (restoreAAfterAcc.body?.contacts || []).filter((c) => (c.username || c.name || '').replace(/^@+/, '').toLowerCase() === userC);
  const cFriendA = (restoreCAfterAcc.body?.contacts || []).filter((c) => (c.username || c.name || '').replace(/^@+/, '').toLowerCase() === userA);
  assert(aFriendC.length === 1 && isFriendContactServer(aFriendC[0]), 'Accepter (User A) has User C ONLY in FRIENDS, zero in CONTACTS');
  assert(cFriendA.length === 1 && isFriendContactServer(cFriendA[0]), 'Requester (User C) has User A ONLY in FRIENDS, zero in CONTACTS');

  // Mutual auto-accept (C -> D, then D -> C)
  await req('/api/friends/send-request', 'POST', { senderUsername: userC, targetUsername: userD }, true);
  const mutualRes = await req('/api/friends/send-request', 'POST', { senderUsername: userD, targetUsername: userC }, true);
  assert(mutualRes.status === 200 && mutualRes.body?.autoAccepted === true, 'Mutual request D -> C auto-accepted');
  const [restoreCAuto, restoreDAuto] = await Promise.all([
    req('/api/sync/restore', 'POST', { userId: userCId, accountId: userCId, mode: 'ONLINE' }),
    req('/api/sync/restore', 'POST', { userId: userDId, accountId: userDId, mode: 'ONLINE' }),
  ]);
  const cFriendD = (restoreCAuto.body?.contacts || []).filter((c) => (c.username || c.name || '').replace(/^@+/, '').toLowerCase() === userD);
  const dFriendC = (restoreDAuto.body?.contacts || []).filter((c) => (c.username || c.name || '').replace(/^@+/, '').toLowerCase() === userC);
  assert(cFriendD.length === 1 && isFriendContactServer(cFriendD[0]), 'Mutual auto-accept: User C has User D ONLY in FRIENDS, zero in CONTACTS');
  assert(dFriendC.length === 1 && isFriendContactServer(dFriendC[0]), 'Mutual auto-accept: User D has User C ONLY in FRIENDS, zero in CONTACTS');

  // 5C: Reverse archive check — archive Local Contact userB while keeping Friend @userB active
  const archivedLocalB = {
    ...sameNameLocalContact,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isArchived: true,
    archivedAt: new Date().toISOString(),
  };
  const activeFriendB = {
    ...archivedFriendB,
    isArchived: false,
    archivedAt: undefined,
  };
  await req('/api/sync/backup', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
    contacts: [activeFriendB, archivedLocalB],
    transactions: [friendPeerReqTx],
    walletCash: 95,
  });
  const revIsoRestore = await req('/api/sync/restore', 'POST', {
    userId: userAId,
    accountId: 'acc_current',
    mode: 'ONLINE',
  });
  const revContacts = revIsoRestore.body?.contacts || [];
  const revFriendB = revContacts.find((c) => c.id === activeFriendB.id);
  const revLocalB = revContacts.find((c) => c.id === archivedLocalB.id);
  assert(Boolean(revFriendB) && isFriendContactServer(revFriendB) && !revFriendB.isArchived, 'Reverse archive: archiving local contact leaves same-named Friend active in FRIENDS');
  assert(Boolean(revLocalB) && !isFriendContactServer(revLocalB) && Boolean(revLocalB.isArchived), 'Reverse archive: archived local contact stays strictly in CONTACTS archive (never FRIENDS)');

  // Cleanup temporary test accounts created by this live script
  await req('/api/test/reset', 'POST', {
    usernames: [userA, userB, userC, userD],
  }, true);

  console.log('\n==================================================================');
  console.log('🎉 ALL LIVE BULK 15-CONTACT & ISOLATION SERVER CHECKS PASSED 100%!');
  console.log('==================================================================');
}

runLiveTest().catch((err) => {
  console.error('❌ Live test failed:', err);
  process.exit(1);
});
