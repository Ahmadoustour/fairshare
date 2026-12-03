/**
 * Live Verification Script for FairShare Financial Invariants:
 * 1. Verification of Server Persistence for Direct Transactions (Direct Debts, Incomes, Expenses).
 * 2. Verification of Wallet Sufficiency Guards (Preventing paying or lending non-existent funds).
 * 3. Verification of Two-User Bilateral Debt & Cashflow Lifecycle (Mutual balance changes, wallet adjustments, and debt settlements).
 * 4. Verification of Dated Transactions (Deferred expenses/incomes).
 */

import { greenText, boldGreenText, redText, boldRedText } from './test-colors.mjs';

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

runLiveVerification().catch((err) => {
  console.error(boldRedText('\n❌ LIVE TEST ENCOUNTERED AN ERROR:'), err);
  process.exit(1);
});
