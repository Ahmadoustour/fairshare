/**
 * FairShare - Friend Requests Anti-Revert & Bilateral Netting Lifecycle Tests
 * Covers:
 * 1. Sender CANCEL pending friend request + concurrent stale /api/sync/backup -> stays deleted/cancelled, never resurrects.
 * 2. Receiver REJECT settlement request + /api/transactions/delete-direct of settlement tx + /api/sync/backup -> settlement deleted, pendingSettlement cleared, confirmed parent debt intact.
 * 3. /api/transactions/edit-pending amount increase + walletCash update -> /api/sync/restore preserves increased originalAmount & remainingAmount.
 * 4. /api/transactions/modify-debt amount increase -> ACCEPT / REJECT / CANCEL (including tx_mirror_ IDs) -> /api/sync/restore preserves updated amounts, history, and cleared pendingAmountModification.
 * 5. /api/transactions/extend-debt (REQUEST->ACCEPT, REQUEST->REJECT, REQUEST->CANCEL, DIRECT_EXTEND) returns updated transaction and persists cleanly on restore.
 * 6. /api/debts/netting in non-USD (SAR) with omitted currency AND multi-currency (USD vs SAR) -> settles mutual debts without reverting, returns nettingRecord + updatedTransactions, clears pending refs.
 */

import request from 'supertest';
import { app } from '../api/index';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

async function registerVerifiedUser(prefix: string, name: string) {
  const uniq = `${prefix}_${String(Date.now()).slice(-6)}_${Math.random().toString(36).slice(2, 5)}`.slice(0, 24);
  const chRes = await request(app).get('/api/auth/bot-challenge');
  expect(chRes.status).toBe(200);
  const { challengeId, prompt } = chRes.body;
  const parts = String(prompt || '')
    .split('+')
    .map((n: string) => Number(n.trim()));
  const answer = parts[0] + parts[1];
  await new Promise((r) => setTimeout(r, 650));
  const verRes = await request(app).post('/api/auth/verify-bot-challenge').send({
    challengeId,
    answer,
    telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 650 },
  });
  expect(verRes.status).toBe(200);

  const regRes = await request(app)
    .post('/api/auth/register-init')
    .send({
      name,
      username: uniq,
      email: `${uniq}@gmail.com`,
      password: 'Password123!',
      botToken: verRes.body.token,
    });
  expect([200, 201]).toContain(regRes.status);
  const user = regRes.body.user;
  const token = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);

  return { ...user, token };
}

async function linkMutualFriends(
  sender: { username: string; id: string; name: string; token: string },
  target: { username: string; id: string; name: string; token: string }
) {
  const sendRes = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${sender.token}`)
    .send({
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    });
  expect(sendRes.status).toBe(200);

  const listRes = await request(app)
    .get(`/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`)
    .set('Authorization', `Bearer ${target.token}`);
  expect(listRes.status).toBe(200);

  const pendingReq = (listRes.body.incoming || []).find(
    (r: any) => String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() && r.status === 'PENDING'
  );
  expect(pendingReq).toBeDefined();

  const acceptRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${target.token}`)
    .send({
      requestId: pendingReq.id,
      action: 'ACCEPT',
      username: target.username,
      userId: target.id,
    });
  expect(acceptRes.status).toBe(200);
}

describe('Friend Requests Anti-Revert & Bilateral Netting Lifecycle', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  test('1. Sender CANCEL pending friend request + immediate stale /api/sync/backup never resurrects on /api/sync/restore', async () => {
    const sender = await registerVerifiedUser('ar_can_s', 'Cancel Sender');
    const receiver = await registerVerifiedUser('ar_can_r', 'Cancel Receiver');
    await linkMutualFriends(sender, receiver);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ userId: sender.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const txId = `tx_cancel_res_${Date.now()}`;
    const staleTx = {
      id: txId,
      contactId: `c-online-${receiver.username}`,
      contactName: `@${receiver.username}`,
      senderUsername: sender.username,
      targetUsername: receiver.username,
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: new Date().toISOString(),
      settled: false,
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: sender.id,
        senderUsername: sender.username,
        targetUsername: receiver.username,
        transaction: staleTx,
      });
    expect(createRes.status).toBe(200);

    // Sender cancels the pending request
    const cancelRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        responderUsername: sender.username,
        senderUsername: sender.username,
        actionType: 'CANCEL',
        transactionId: txId,
        amount: 100,
        currency: 'USD',
      });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.success).toBe(true);
    expect(typeof cancelRes.body.walletCash).toBe('number');

    // Simulate a racing stale /api/sync/backup from sender still containing the old PENDING_APPROVAL tx
    const staleBackupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: sender.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [staleTx],
        walletCash: 400,
      });
    expect(staleBackupRes.status).toBe(200);

    // Also verify receiver's mirror copy transitioned to REJECTED (canceledBy sender) and stays REJECTED even after a stale receiver backup
    const receiverRestoreMid = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ userId: receiver.id, accountId: receiver.id, mode: 'ONLINE' });
    expect(receiverRestoreMid.status).toBe(200);
    const recvTxMid = (receiverRestoreMid.body.transactions || []).find(
      (t: any) => t.id === txId || t.id === `tx_mirror_${txId}` || t.originalTxId === txId
    );
    expect(recvTxMid).toBeDefined();
    expect(recvTxMid.status).toBe('REJECTED');
    expect(String(recvTxMid.canceledBy || '').toLowerCase()).toBe(sender.username.toLowerCase());

    const staleReceiverBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({
        userId: receiver.id,
        accountId: receiver.id,
        mode: 'ONLINE',
        contacts: receiverRestoreMid.body.contacts || [],
        transactions: [{ ...recvTxMid, status: 'PENDING_APPROVAL', canceledBy: undefined, rejectedBy: undefined }],
        walletCash: receiverRestoreMid.body.walletCash ?? 0,
      });
    expect(staleReceiverBackup.status).toBe(200);

    const receiverRestoreAfter = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ userId: receiver.id, accountId: receiver.id, mode: 'ONLINE' });
    const recvTxAfter = (receiverRestoreAfter.body.transactions || []).find(
      (t: any) => t.id === txId || t.id === `tx_mirror_${txId}` || t.originalTxId === txId
    );
    expect(recvTxAfter?.status).toBe('REJECTED');

    const senderRestore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ userId: sender.id, accountId: sender.id, mode: 'ONLINE' });
    expect(senderRestore.status).toBe(200);
    expect(
      (senderRestore.body.transactions || []).some(
        (t: any) => t.id === txId || t.id === `tx_mirror_${txId}` || t.originalTxId === txId
      )
    ).toBe(false);
    expect(senderRestore.body.deletedTransactionIds || []).toContain(txId);
  });

  test('2. Receiver REJECT settlement request + delete-direct of settlement tx + backup leaves confirmed parent debt intact and strips pendingSettlement', async () => {
    const lender = await registerVerifiedUser('ar_set_l', 'Settlement Lender');
    const borrower = await registerVerifiedUser('ar_set_b', 'Settlement Borrower');
    await linkMutualFriends(lender, borrower);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({ userId: lender.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ userId: borrower.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const ts = Date.now();
    const debtId = `tx_parent_debt_${ts}`;
    const settleId = `tx-settle-${ts}`;
    const nowIso = new Date().toISOString();

    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${lender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: lender.id,
        senderUsername: lender.username,
        targetUsername: borrower.username,
        transaction: {
          id: debtId,
          contactId: `c-online-${borrower.username}`,
          contactName: `@${borrower.username}`,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          signedAmount: -150,
          originalAmount: 150,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: nowIso,
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });

    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        responderUsername: borrower.username,
        senderUsername: lender.username,
        actionType: 'CONFIRM',
        transactionId: debtId,
        amount: 150,
        currency: 'USD',
      });

    // Borrower submits settlement request pointing originalTxId -> debtId
    const createSettle = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${borrower.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: borrower.id,
        senderUsername: borrower.username,
        targetUsername: lender.username,
        transaction: {
          id: settleId,
          originalTxId: debtId,
          debtTransactionId: debtId,
          subType: 'SETTLEMENT',
          contactId: `c-online-${lender.username}`,
          contactName: `@${lender.username}`,
          senderUsername: borrower.username,
          targetUsername: lender.username,
          signedAmount: -150,
          originalAmount: 150,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          note: 'طلب تأكيد سداد',
          date: nowIso,
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(createSettle.status).toBe(200);

    // Lender rejects the settlement request
    const rejectSettle = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        responderUsername: lender.username,
        senderUsername: borrower.username,
        actionType: 'REJECT',
        transactionId: settleId,
        amount: 150,
        currency: 'USD',
      });
    expect(rejectSettle.status).toBe(200);

    // Borrower calls delete-direct on the rejected settlement tx
    const delRes = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        userId: borrower.id,
        accountId: borrower.id,
        username: borrower.username,
        transactionId: settleId,
      });
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);

    // Stale backup tries to re-include the deleted settlement tx and dangling pendingSettlement
    const bRestoreBefore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ userId: borrower.id, accountId: borrower.id, mode: 'ONLINE' });
    const staleParent = (bRestoreBefore.body.transactions || []).find(
      (t: any) => t.id === debtId || t.originalTxId === debtId
    );
    expect(staleParent).toBeDefined();

    const staleBackup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        userId: borrower.id,
        accountId: borrower.id,
        mode: 'ONLINE',
        contacts: bRestoreBefore.body.contacts || [],
        transactions: [
          {
            ...staleParent,
            pendingSettlement: {
              settlementTxId: settleId,
              amount: 150,
              currency: 'USD',
              requestedBy: borrower.username,
              requestedAt: nowIso,
              status: 'PENDING',
            },
          },
          {
            id: settleId,
            originalTxId: debtId,
            subType: 'SETTLEMENT',
            senderUsername: borrower.username,
            targetUsername: lender.username,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: nowIso,
            status: 'REJECTED',
            settled: false,
            mode: 'ONLINE',
          },
        ],
        walletCash: 500,
      });
    expect(staleBackup.status).toBe(200);

    // Verify restore on BOTH sides: settlement tx is gone, pendingSettlement is stripped, parent debt stays CONFIRMED
    const [bAfter, lAfter] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${borrower.token}`).send({ userId: borrower.id, accountId: borrower.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${lender.token}`).send({ userId: lender.id, accountId: lender.id, mode: 'ONLINE' }),
    ]);

    const bSettlement = (bAfter.body.transactions || []).find((t: any) => t.id === settleId);
    expect(bSettlement).toBeUndefined();

    const bParent = (bAfter.body.transactions || []).find((t: any) => t.id === debtId || t.originalTxId === debtId);
    expect(bParent).toBeDefined();
    expect(bParent.status).toBe('CONFIRMED');
    expect(bParent.settled).toBe(false);
    expect(bParent.pendingSettlement).toBeUndefined();

    const lParent = (lAfter.body.transactions || []).find((t: any) => t.id === debtId || t.originalTxId === debtId);
    expect(lParent).toBeDefined();
    expect(lParent.status).toBe('CONFIRMED');
    expect(lParent.settled).toBe(false);
    expect(lParent.pendingSettlement).toBeUndefined();
  });

  test('3. /api/transactions/edit-pending amount increase returns updated transaction + walletCash and persists on restore', async () => {
    const sender = await registerVerifiedUser('ar_ep_s', 'Edit Pending Sender');
    const receiver = await registerVerifiedUser('ar_ep_r', 'Edit Pending Receiver');
    await linkMutualFriends(sender, receiver);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ userId: sender.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const txId = `tx_ep_${Date.now()}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: sender.id,
        senderUsername: sender.username,
        targetUsername: receiver.username,
        transaction: {
          id: txId,
          contactId: `c-online-${receiver.username}`,
          contactName: `@${receiver.username}`,
          senderUsername: sender.username,
          targetUsername: receiver.username,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(createRes.status).toBe(200);

    const editRes = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        senderUserId: sender.id,
        senderUsername: sender.username,
        transactionId: txId,
        newAmount: 185,
        newCurrency: 'USD',
        newNote: 'مبلغ محدث بالزيادة',
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.success).toBe(true);
    expect(editRes.body.transaction).toBeDefined();
    expect(editRes.body.transaction.originalAmount).toBe(185);
    expect(editRes.body.transaction.remainingAmount ?? editRes.body.transaction.originalAmount).toBe(185);
    expect(typeof editRes.body.walletCash).toBe('number');
    expect(editRes.body.walletCash).toBe(315);

    const [sRestore, rRestore] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sender.token}`).send({ userId: sender.id, accountId: sender.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${receiver.token}`).send({ userId: receiver.id, accountId: receiver.id, mode: 'ONLINE' }),
    ]);

    const sTx = (sRestore.body.transactions || []).find((t: any) => t.id === txId);
    const rTx = (rRestore.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(sTx?.originalAmount).toBe(185);
    expect(sTx?.remainingAmount ?? sTx?.originalAmount).toBe(185);
    expect(rTx?.originalAmount).toBe(185);
    expect(rTx?.remainingAmount ?? rTx?.originalAmount).toBe(185);
    expect(sRestore.body.walletCash).toBe(315);
  });

  test('4. /api/transactions/modify-debt amount increase (ACCEPT, REJECT, CANCEL including tx_mirror_ IDs) persists cleanly on restore', async () => {
    const lender = await registerVerifiedUser('ar_mod_l', 'Mod Lender');
    const borrower = await registerVerifiedUser('ar_mod_b', 'Mod Borrower');
    await linkMutualFriends(lender, borrower);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({ userId: lender.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ userId: borrower.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const txId = `tx_mod_${Date.now()}`;
    const mirrorId = `tx_mirror_${txId}`;

    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${lender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: lender.id,
        senderUsername: lender.username,
        targetUsername: borrower.username,
        transaction: {
          id: txId,
          contactId: `c-online-${borrower.username}`,
          contactName: `@${borrower.username}`,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });

    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        responderUsername: borrower.username,
        senderUsername: lender.username,
        actionType: 'CONFIRM',
        transactionId: txId,
        amount: 100,
        currency: 'USD',
      });

    // 4a: Lender increases debt 100 -> 140 via mirror alias ID, Borrower ACCEPTS via mirror alias
    const propAccept = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        actorUsername: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 140,
        currency: 'USD',
        reason: 'زيادة متفق عليها',
      });
    expect(propAccept.status).toBe(200);
    expect(propAccept.body.requiresApproval).toBe(true);
    expect(propAccept.body.transaction?.pendingAmountModification?.status).toBe('PENDING');

    const acceptMod = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: mirrorId,
        actorUsername: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'ACCEPT',
      });
    expect(acceptMod.status).toBe(200);
    expect(acceptMod.body.transaction?.originalAmount).toBe(140);
    expect(acceptMod.body.transaction?.remainingAmount).toBe(140);
    expect(acceptMod.body.transaction?.pendingAmountModification).toBeUndefined();

    // 4b: Lender proposes 140 -> 175, Lender CANCELs own proposal
    const propCancel = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        actorUsername: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 175,
        currency: 'USD',
        reason: 'تعديل ملغى',
      });
    expect(propCancel.status).toBe(200);

    const cancelMod = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: mirrorId,
        actorUsername: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'CANCEL',
      });
    expect(cancelMod.status).toBe(200);
    expect(cancelMod.body.transaction?.pendingAmountModification).toBeUndefined();
    expect(cancelMod.body.transaction?.originalAmount).toBe(140);

    // 4c: Lender proposes 140 -> 190, Borrower REJECTs via mirror alias
    const propReject = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        actorUsername: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 190,
        currency: 'USD',
        reason: 'زيادة مرفوضة',
      });
    expect(propReject.status).toBe(200);

    const rejectMod = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: mirrorId,
        actorUsername: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'REJECT',
      });
    expect(rejectMod.status).toBe(200);
    expect(rejectMod.body.transaction?.pendingAmountModification).toBeUndefined();

    // Verify restore preserves 140 amount, cleared pendingAmountModification, and all 3 statuses
    const [lRes, bRes] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${lender.token}`).send({ userId: lender.id, accountId: lender.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${borrower.token}`).send({ userId: borrower.id, accountId: borrower.id, mode: 'ONLINE' }),
    ]);

    const lTx = (lRes.body.transactions || []).find((t: any) => t.id === txId);
    const bTx = (bRes.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(lTx?.originalAmount).toBe(140);
    expect(lTx?.remainingAmount).toBe(140);
    expect(lTx?.pendingAmountModification).toBeUndefined();
    expect(bTx?.originalAmount).toBe(140);
    expect(bTx?.remainingAmount).toBe(140);
    expect(bTx?.pendingAmountModification).toBeUndefined();
    expect((lTx?.amountModificationHistory || []).map((m: any) => m.status)).toEqual([
      'ACCEPTED',
      'REJECTED',
      'REJECTED',
    ]);
    expect(lTx?.amountModificationHistory?.[1]?.reason).toContain('إلغاء');
  });

  test('5. /api/transactions/extend-debt (REQUEST->ACCEPT, REQUEST->REJECT, REQUEST->CANCEL, DIRECT_EXTEND) returns updated transaction & persists', async () => {
    const lender = await registerVerifiedUser('ar_ext_l', 'Ext Lender');
    const borrower = await registerVerifiedUser('ar_ext_b', 'Ext Borrower');
    await linkMutualFriends(lender, borrower);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({ userId: lender.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ userId: borrower.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const txId = `tx_ext_${Date.now()}`;
    const due0 = new Date(Date.now() + 2 * 86400000).toISOString();

    const createExtRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${lender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: lender.id,
        senderUsername: lender.username,
        targetUsername: borrower.username,
        transaction: {
          id: txId,
          contactId: `c-online-${borrower.username}`,
          contactName: `@${borrower.username}`,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          dueDate: due0,
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(createExtRes.status).toBe(200);

    const confExtRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        responderUsername: borrower.username,
        senderUsername: lender.username,
        actionType: 'CONFIRM',
        transactionId: txId,
      });
    expect(confExtRes.status).toBe(200);

    // 5a: REQUEST -> CANCEL
    const due1 = new Date(Date.now() + 5 * 86400000).toISOString();
    const req1 = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: txId,
        requestedBy: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'REQUEST',
        newDueDate: due1,
        reason: 'سألغي لاحقاً',
      });
    expect(req1.status).toBe(200);
    expect(req1.body.transaction?.pendingExtension?.status).toBe('PENDING');

    const can1 = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: txId,
        requestedBy: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'CANCEL',
      });
    expect(can1.status).toBe(200);
    expect(can1.body.transaction?.pendingExtension).toBeUndefined();

    // 5b: REQUEST -> REJECT
    const due2 = new Date(Date.now() + 6 * 86400000).toISOString();
    await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: txId,
        requestedBy: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'REQUEST',
        newDueDate: due2,
        reason: 'طلب مرفوض',
      });

    const rej2 = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        requestedBy: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'REJECT',
      });
    expect(rej2.status).toBe(200);
    expect(rej2.body.transaction?.pendingExtension).toBeUndefined();

    // 5c: REQUEST -> ACCEPT
    const due3 = new Date(Date.now() + 10 * 86400000).toISOString();
    await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({
        transactionId: txId,
        requestedBy: borrower.username,
        counterpartyUsername: lender.username,
        actionType: 'REQUEST',
        newDueDate: due3,
        reason: 'طلب مقبول',
      });

    const acc3 = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        requestedBy: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'ACCEPT',
      });
    expect(acc3.status).toBe(200);
    expect(acc3.body.transaction?.pendingExtension).toBeUndefined();
    expect(acc3.body.transaction?.dueDate).toBe(due3);

    // 5d: DIRECT_EXTEND
    const due4 = new Date(Date.now() + 15 * 86400000).toISOString();
    const dir4 = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${lender.token}`)
      .send({
        transactionId: txId,
        requestedBy: lender.username,
        counterpartyUsername: borrower.username,
        actionType: 'DIRECT_EXTEND',
        newDueDate: due4,
        reason: 'تمديد مباشر',
      });
    expect(dir4.status).toBe(200);
    expect(dir4.body.transaction?.dueDate).toBe(due4);

    // Restore on both sides verifies persistence and cleared pendingExtension
    const [lAfter, bAfter] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${lender.token}`).send({ userId: lender.id, accountId: lender.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${borrower.token}`).send({ userId: borrower.id, accountId: borrower.id, mode: 'ONLINE' }),
    ]);
    const lTx = (lAfter.body.transactions || []).find((t: any) => t.id === txId);
    const bTx = (bAfter.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(lTx?.dueDate).toBe(due4);
    expect(bTx?.dueDate).toBe(due4);
    expect(lTx?.pendingExtension).toBeUndefined();
    expect(bTx?.pendingExtension).toBeUndefined();
  });

  test('6. /api/debts/netting supports non-USD (SAR) with omitted currency AND multi-currency (USD vs SAR) without reverting', async () => {
    // Part A: Single non-USD currency (SAR) with omitted currency parameter
    const u1 = await registerVerifiedUser('ar_net1_a', 'Netting SAR A');
    const u2 = await registerVerifiedUser('ar_net1_b', 'Netting SAR B');
    await linkMutualFriends(u1, u2);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ userId: u1.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ userId: u2.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });

    const ts = Date.now();
    const sarAtoB = `tx_net_sar1_${ts}`; // u1 lent u2 300 SAR -> u2 owes u1 300 SAR
    const sarBtoA = `tx_net_sar2_${ts}`; // u2 lent u1 200 SAR -> u1 owes u2 200 SAR

    const cr1 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${u1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: u1.id,
        senderUsername: u1.username,
        targetUsername: u2.username,
        transaction: {
          id: sarAtoB,
          contactId: `c-online-${u2.username}`,
          contactName: `@${u2.username}`,
          senderUsername: u1.username,
          targetUsername: u2.username,
          signedAmount: -300,
          originalAmount: 300,
          originalCurrency: 'SAR',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(cr1.status).toBe(200);
    const cf1 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        responderUsername: u2.username,
        senderUsername: u1.username,
        actionType: 'CONFIRM',
        transactionId: sarAtoB,
      });
    expect(cf1.status).toBe(200);

    const cr2 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${u2.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: u2.id,
        senderUsername: u2.username,
        targetUsername: u1.username,
        transaction: {
          id: sarBtoA,
          contactId: `c-online-${u1.username}`,
          contactName: `@${u1.username}`,
          senderUsername: u2.username,
          targetUsername: u1.username,
          signedAmount: -200,
          originalAmount: 200,
          originalCurrency: 'SAR',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(cr2.status).toBe(200);
    const cf2 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        responderUsername: u1.username,
        senderUsername: u2.username,
        actionType: 'CONFIRM',
        transactionId: sarBtoA,
      });
    expect(cf2.status).toBe(200);

    // Omit currency (auto-detect SAR)
    const netSarRes = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        userA: u1.username,
        userB: u2.username,
        mode: 'ONLINE',
      });
    expect(netSarRes.status).toBe(200);
    expect(netSarRes.body.success).toBe(true);
    expect(netSarRes.body.isNetting).toBe(true);
    expect(netSarRes.body.currency).toBe('SAR');
    expect(netSarRes.body.offsetAmount).toBe(200);
    expect(netSarRes.body.nettingRecord).toBeDefined();
    expect(netSarRes.body.nettingRecord.isNetting).toBe(true);
    expect(Array.isArray(netSarRes.body.updatedTransactions)).toBe(true);
    expect(netSarRes.body.updatedTransactions.length).toBeGreaterThanOrEqual(2);

    const u1AfterSar = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ userId: u1.id, accountId: u1.id, mode: 'ONLINE' });
    const d1After = (u1AfterSar.body.transactions || []).find((t: any) => t.id === sarAtoB);
    const d2After = (u1AfterSar.body.transactions || []).find((t: any) => t.id === sarBtoA || t.originalTxId === sarBtoA);
    expect(d1After?.remainingAmount).toBe(100);
    expect(d1After?.settled).toBe(false);
    expect(d2After?.remainingAmount).toBe(0);
    expect(d2After?.settled).toBe(true);
    expect((u1AfterSar.body.transactions || []).some((t: any) => t.isNetting === true)).toBe(true);

    // Part B: Multi-currency mutual debts (100 USD vs 187.5 SAR -> ~50 USD offset)
    const m1 = await registerVerifiedUser('ar_net2_a', 'Netting Multi A');
    const m2 = await registerVerifiedUser('ar_net2_b', 'Netting Multi B');
    await linkMutualFriends(m1, m2);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${m1.token}`)
      .send({ userId: m1.id, walletCash: 2000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${m2.token}`)
      .send({ userId: m2.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });

    const usdDebt = `tx_net_musd_${ts}`; // m1 lent m2 100 USD
    const sarDebt = `tx_net_msar_${ts}`; // m2 lent m1 187.5 SAR (50 USD)

    const mcr1 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${m1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: m1.id,
        senderUsername: m1.username,
        targetUsername: m2.username,
        transaction: {
          id: usdDebt,
          contactId: `c-online-${m2.username}`,
          contactName: `@${m2.username}`,
          senderUsername: m1.username,
          targetUsername: m2.username,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(mcr1.status).toBe(200);
    const mcf1 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${m2.token}`)
      .send({
        responderUsername: m2.username,
        senderUsername: m1.username,
        actionType: 'CONFIRM',
        transactionId: usdDebt,
      });
    expect(mcf1.status).toBe(200);

    const mcr2 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${m2.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: m2.id,
        senderUsername: m2.username,
        targetUsername: m1.username,
        transaction: {
          id: sarDebt,
          contactId: `c-online-${m1.username}`,
          contactName: `@${m1.username}`,
          senderUsername: m2.username,
          targetUsername: m1.username,
          signedAmount: -187.5,
          originalAmount: 187.5,
          originalCurrency: 'SAR',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(mcr2.status).toBe(200);
    const mcf2 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${m1.token}`)
      .send({
        responderUsername: m1.username,
        senderUsername: m2.username,
        actionType: 'CONFIRM',
        transactionId: sarDebt,
      });
    expect(mcf2.status).toBe(200);

    const multiNetRes = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${m1.token}`)
      .send({
        userA: m1.username,
        userB: m2.username,
        currency: 'MULTI',
        mode: 'ONLINE',
      });
    expect(multiNetRes.status).toBe(200);
    expect(multiNetRes.body.success).toBe(true);
    expect(multiNetRes.body.isNetting).toBe(true);
    expect(multiNetRes.body.offsetAmount).toBe(50);

    const [m1After, m2After] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${m1.token}`).send({ userId: m1.id, accountId: m1.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${m2.token}`).send({ userId: m2.id, accountId: m2.id, mode: 'ONLINE' }),
    ]);

    const m1Usd = (m1After.body.transactions || []).find((t: any) => t.id === usdDebt);
    const m1Sar = (m1After.body.transactions || []).find((t: any) => t.id === sarDebt || t.originalTxId === sarDebt);
    const m2Usd = (m2After.body.transactions || []).find((t: any) => t.id === usdDebt || t.originalTxId === usdDebt);
    const m2Sar = (m2After.body.transactions || []).find((t: any) => t.id === sarDebt);

    expect(m1Usd?.remainingAmount).toBe(50);
    expect(m1Usd?.settled).toBe(false);
    expect(m2Usd?.remainingAmount).toBe(50);
    expect(m2Usd?.settled).toBe(false);
    expect(m1Sar?.remainingAmount).toBe(0);
    expect(m1Sar?.settled).toBe(true);
    expect(m2Sar?.remainingAmount).toBe(0);
    expect(m2Sar?.settled).toBe(true);
  });
});
