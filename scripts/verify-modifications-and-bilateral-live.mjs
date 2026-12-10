/**
 * Live test script verifying:
 * 1. Bilateral cash sufficiency on confirming loan and revenue requests (acceptance vs rejection).
 * 2. Accurate cash and ledger balance shifts between both parties upon confirmation.
 * 3. Modification tests for direct cashflow (amounts greater vs less than available wallet cash).
 * 4. Confirmed debt modification negotiation.
 */

import { greenText, boldGreenText, redText, boldRedText } from './test-colors.mjs';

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

runTests().catch((err) => {
  console.error(boldRedText('❌ Fatal test error:'), err);
  process.exit(1);
});
