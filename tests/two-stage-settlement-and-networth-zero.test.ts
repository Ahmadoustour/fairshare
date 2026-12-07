import request from 'supertest';
import { app } from '../api/index.ts';
import { calculateContactDebtMetrics, getNormalizedSignedAmount } from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

describe('Two-Stage Settlement & Zero Net Worth Residual Invariants', () => {
  const myUsername = 'myuser';
  const peerContact: Contact = {
    id: 'contact_samir',
    name: 'سمير',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isOnlineVerified: true,
    createdAt: new Date().toISOString(),
  };

  it('1. Calculates contact debt metrics accurately with 0 balance when all debts are settled', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_1',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'General',
        date: new Date().toISOString(),
      },
      {
        id: 'tx_2',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 20,
        originalAmount: 20,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'General',
        date: new Date().toISOString(),
      },
    ];

    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(0);
    expect(metrics.totalGivenUSD).toBe(0);
    expect(metrics.totalPaidUSD).toBe(0);
  });

  it('2. Includes dated expenses and dated returns in debt metrics until settled', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_dated_exp',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -30,
        originalAmount: 30,
        originalCurrency: 'USD',
        remainingAmount: 30,
        settled: false,
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        dueDate: '2026-12-01',
        date: new Date().toISOString(),
      },
      {
        id: 'tx_dated_inc',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        remainingAmount: 50,
        settled: false,
        category: 'Salary',
        flowType: 'INCOME',
        isDirectCashflow: true,
        dueDate: '2026-12-05',
        date: new Date().toISOString(),
      },
    ];

    // tx_dated_exp: You owe 30 (+30 in net balance)
    // tx_dated_inc: They owe you 50 (-50 in net balance)
    // Net: 30 - 50 = -20 (They owe you 20)
    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(-20);
    expect(metrics.totalGivenUSD).toBe(30);
    expect(metrics.totalPaidUSD).toBe(50);
  });

  it('3. Once dated obligations and debts are settled, metrics return 0 with no residual', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_dated_exp',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -20,
        originalAmount: 20,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        dueDate: '2026-12-01',
        date: new Date().toISOString(),
      },
    ];

    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(0);
  });

  it('4. Bilateral netting endpoint validates existence of mutual opposing debts', async () => {
    const uniq = `${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 6)}`;
    const netX = `net_x_${uniq}`;
    const netY = `net_y_${uniq}`;
    const regX = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Net X', username: netX, email: `${netX}@fairshare-test.org`, password: 'Password123!',
    });
    const regY = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Net Y', username: netY, email: `${netY}@fairshare-test.org`, password: 'Password123!',
    });
    expect([200, 201]).toContain(regX.status);
    expect([200, 201]).toContain(regY.status);
    const tokX = regX.body.token as string;
    const tokY = regY.body.token as string;
    for (const [uid, em, tok] of [
      [regX.body.user.id, `${netX}@fairshare-test.org`, tokX],
      [regY.body.user.id, `${netY}@fairshare-test.org`, tokY],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
      expect(otpRes.status).toBe(200);
      expect(otpRes.body?.code).toBeTruthy();
      const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
      expect(verRes.status).toBe(200);
    }
    const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokX}`).send({
      senderUserId: regX.body.user.id, senderUsername: netX, targetUsername: netY,
    });
    expect(fr.status).toBe(200);
    expect(fr.body?.request?.id).toBeTruthy();
    const frAcc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokY}`).send({
      requestId: fr.body.request.id, username: netY, action: 'ACCEPT',
    });
    expect(frAcc.status).toBe(200);

    // When no mutual opposing debts exist between users, endpoint accurately returns 400 with informative message
    const res = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${tokX}`)
      .send({
        userA: netX,
        userB: netY,
        currency: 'USD',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.canNet).toBe(false);
    expect(res.body.error).toContain('المقاصة');
  });

  it('5. Settlement request collision prevention rejects duplicate settlement requests between same friends', async () => {
    const uniq = `${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 6)}`;
    const colA = `col_a_${uniq}`;
    const colB = `col_b_${uniq}`;

    const regColA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'User Col A', username: colA, email: `${colA}@fairshare-test.org`, password: 'Password123!',
    });
    expect([200, 201]).toContain(regColA.status);
    const regColB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'User Col B', username: colB, email: `${colB}@fairshare-test.org`, password: 'Password123!',
    });
    expect([200, 201]).toContain(regColB.status);

    const uidColA = regColA.body.user.id;
    const uidColB = regColB.body.user.id;
    const tokColA = regColA.body.token as string;
    const tokColB = regColB.body.token as string;
    for (const [uid, em, tok] of [
      [uidColA, `${colA}@fairshare-test.org`, tokColA],
      [uidColB, `${colB}@fairshare-test.org`, tokColB],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).set('x-bypass-cooldown', 'true').send({ email: em, userId: uid });
      expect(otpRes.status).toBe(200);
      const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
      expect(verRes.status).toBe(200);
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    }
    const frCol = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokColA}`).send({
      senderUserId: uidColA, senderUsername: colA, senderName: 'User Col A', targetUsername: colB,
    });
    expect(frCol.status).toBe(200);
    expect(frCol.body.fakeSuccess).toBeFalsy();
    if (!frCol.body?.autoAccepted) {
      expect(frCol.body?.request?.id).toBeTruthy();
      const accCol = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokColB}`).send({
        requestId: frCol.body.request.id, username: colB, action: 'ACCEPT',
      });
      expect(accCol.status).toBe(200);
    }

    // Create & confirm parent debt so settlement has a valid debtTransactionId
    const parentDebtId = `tx-col-debt-${uniq}`;
    const debtCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokColB}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidColB,
        senderUsername: colB,
        senderName: 'User Col B',
        targetUsername: colA,
        transaction: {
          id: parentDebtId,
          contactName: `@${colA}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
    expect(debtCreate.status).toBe(200);
    const debtConf = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokColA}`)
      .send({
        responderUsername: colA,
        senderUsername: colB,
        actionType: 'CONFIRM',
        transactionId: parentDebtId,
        amount: 100,
        currency: 'USD',
      });
    expect(debtConf.status).toBe(200);

    const tx1 = {
      id: `tx-settle-test-1-${uniq}`,
      debtTransactionId: parentDebtId,
      subType: 'SETTLEMENT',
      mode: 'ONLINE',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const res1 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokColA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidColA,
        senderUsername: colA,
        senderName: 'User Col A',
        targetUsername: colB,
        transaction: tx1,
      });

    expect(res1.status).toBe(200);
    expect(res1.body.success).toBe(true);

    // 2nd settlement request between the same peers MUST unconditionally be blocked with 409 Conflict
    const tx2 = {
      id: `tx-settle-test-2-${uniq}`,
      debtTransactionId: parentDebtId,
      subType: 'SETTLEMENT',
      mode: 'ONLINE',
      signedAmount: -30,
      originalAmount: 30,
      originalCurrency: 'USD',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const res2 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokColB}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidColB,
        senderUsername: colB,
        senderName: 'User Col B',
        targetUsername: colA,
        transaction: tx2,
      });

    expect(res2.status).toBe(409);
    expect(res2.body.conflict).toBe(true);
    expect(res2.body.error).toContain('طلب سداد معلق بالفعل');
  });

  it('6. Blocks sending new debt or expense transactions while a settlement is pending between the same friends, but allows third parties', async () => {
    const uniq = `${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 6)}`;
    const friendA = `fa_${uniq}`;
    const friendB = `fb_${uniq}`;
    const friendC = `fc_${uniq}`;

    const regA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Friend A', username: friendA, email: `${friendA}@example.com`, password: 'Password123!',
    });
    const regB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Friend B', username: friendB, email: `${friendB}@example.com`, password: 'Password123!',
    });
    const regC = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Friend C', username: friendC, email: `${friendC}@example.com`, password: 'Password123!',
    });
    const uidA = regA.body.user.id;
    const uidB = regB.body.user.id;
    const uidC = regC.body.user.id;
    const tokA = regA.body.token as string;
    const tokB = regB.body.token as string;
    const tokC = regC.body.token as string;
    for (const [uid, em, tok] of [
      [uidA, `${friendA}@example.com`, tokA],
      [uidB, `${friendB}@example.com`, tokB],
      [uidC, `${friendC}@example.com`, tokC],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      expect(otpRes.status).toBe(200);
      expect(otpRes.body?.code).toBeTruthy();
      const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
      expect(verRes.status).toBe(200);
      const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedRes.status).toBe(200);
    }
    const frAB = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({ senderUserId: uidA, senderUsername: friendA, targetUsername: friendB });
    expect(frAB.status).toBe(200);
    expect(frAB.body?.request?.id).toBeTruthy();
    const accAB = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({ requestId: frAB.body.request.id, username: friendB, action: 'ACCEPT' });
    expect(accAB.status).toBe(200);
    const frAC = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokC}`).send({ senderUserId: uidC, senderUsername: friendC, targetUsername: friendA });
    expect(frAC.status).toBe(200);
    expect(frAC.body?.request?.id).toBeTruthy();
    const accAC = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokA}`).send({ requestId: frAC.body.request.id, username: friendA, action: 'ACCEPT' });
    expect(accAC.status).toBe(200);

    // Create & confirm parent debt from B to A ($75 lent by B)
    const parentDebtBlkId = `tx-blk-debt-${uniq}`;
    const blkDebtCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokB}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidB,
        senderUsername: friendB,
        senderName: 'Friend B',
        targetUsername: friendA,
        transaction: {
          id: parentDebtBlkId,
          contactName: `@${friendA}`,
          signedAmount: -75,
          originalAmount: 75,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
    expect(blkDebtCreate.status).toBe(200);
    const blkDebtConf = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        responderUsername: friendA,
        senderUsername: friendB,
        actionType: 'CONFIRM',
        transactionId: parentDebtBlkId,
        amount: 75,
        currency: 'USD',
      });
    expect(blkDebtConf.status).toBe(200);

    // 1. Friend A sends a settlement request to Friend B
    const settleTx = {
      id: `tx-settle-blk-${uniq}`,
      debtTransactionId: parentDebtBlkId,
      subType: 'SETTLEMENT',
      signedAmount: -75,
      originalAmount: 75,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const resSettle = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidA,
        senderUsername: friendA,
        senderName: 'Friend A',
        targetUsername: friendB,
        transaction: settleTx,
      });

    expect(resSettle.status).toBe(200);

    // 2. Friend B tries to send a NEW debt request to Friend A while settlement is pending: MUST be blocked with 409
    const newDebtTx = {
      id: `tx-debt-blocked-${uniq}`,
      signedAmount: 25,
      originalAmount: 25,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'طلب دين جديد بانتظار الاعتماد',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
      isDirectCashflow: false,
    };

    const resNewDebt = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokB}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidB,
        senderUsername: friendB,
        senderName: 'Friend B',
        targetUsername: friendA,
        transaction: newDebtTx,
      });

    expect(resNewDebt.status).toBe(409);
    expect(resNewDebt.body.conflict).toBe(true);
    expect(resNewDebt.body.error).toContain('يوجد طلب تصفية وسداد معلق حالياً');

    // 3. Third-party friend C can still send a transaction to Friend A without any block (Strict Peer Isolation)
    const thirdPartyTx = {
      id: `tx-c-to-a-${uniq}`,
      signedAmount: 40,
      originalAmount: 40,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'معاملة مع صديق ثالث',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const resThirdParty = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokC}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidC,
        senderUsername: friendC,
        senderName: 'Friend C',
        targetUsername: friendA,
        transaction: thirdPartyTx,
      });

    expect(resThirdParty.status).toBe(200);
    expect(resThirdParty.body.success).toBe(true);
  });

  it('7. Rejection preserves REJECTED state with reason, and Confirmation records repayment history and settles debt', async () => {
    const uniq = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const userX = `usr_x_${uniq}`;
    const userY = `usr_y_${uniq}`;

    const regX = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'User X',
      username: userX,
      email: `${userX}@example.com`,
      password: 'Password123!',
    });
    const regY = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'User Y',
      username: userY,
      email: `${userY}@example.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regX.status);
    expect([200, 201]).toContain(regY.status);
    const tokX = regX.body.token as string;
    const tokY = regY.body.token as string;
    for (const [uid, em, tok] of [
      [regX.body.user.id, `${userX}@example.com`, tokX],
      [regY.body.user.id, `${userY}@example.com`, tokY],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      expect(otpRes.status).toBe(200);
      expect(otpRes.body?.code).toBeTruthy();
      const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
      expect(verRes.status).toBe(200);
      const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedRes.status).toBe(200);
    }
    const frXY = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokX}`).send({ senderUserId: regX.body.user.id, senderUsername: userX, targetUsername: userY });
    expect(frXY.status).toBe(200);
    expect(frXY.body?.request?.id).toBeTruthy();
    const accXY = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokY}`).send({ requestId: frXY.body.request.id, username: userY, action: 'ACCEPT' });
    expect(accXY.status).toBe(200);

    // Create & confirm original debt from X to Y ($100 lent by X)
    const debtId = `tx_debt_orig_${uniq}`;
    const debtCreateRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokX}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: regX.body.user.id,
        senderUsername: userX,
        senderName: 'User X',
        targetUsername: userY,
        transaction: {
          id: debtId,
          contactName: `@${userY}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
    expect(debtCreateRes.status).toBe(200);

    const debtConfirmRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokY}`)
      .send({
        responderUsername: userY,
        senderUsername: userX,
        actionType: 'CONFIRM',
        transactionId: debtId,
        amount: 100,
        currency: 'USD',
      });
    expect(debtConfirmRes.status).toBe(200);

    // Case 1: Send settlement request and REJECT it
    const settleReqId1 = `tx-settle-rej-${uniq}`;
    const createSettle1 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokY}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: regY.body.user.id,
        senderUsername: userY,
        senderName: 'User Y',
        targetUsername: userX,
        transaction: {
          id: settleReqId1,
          debtTransactionId: debtId,
          subType: 'SETTLEMENT',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'طلب تأكيد سداد وتصفية كامل الدين',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      });
    expect(createSettle1.status).toBe(200);

    const rejectRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokX}`)
      .send({
        responderUsername: userX,
        senderUsername: userY,
        actionType: 'REJECT',
        transactionId: settleReqId1,
        reason: 'المبلغ غير مطابق للاتفاق',
      });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.finalStatus).toBe('REJECTED');

    // Case 2: Send 2nd settlement request and CONFIRM it -> debt settled + repaymentHistory recorded
    const settleReqId2 = `tx-settle-acc-${uniq}`;
    const createSettle2 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokY}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: regY.body.user.id,
        senderUsername: userY,
        senderName: 'User Y',
        targetUsername: userX,
        transaction: {
          id: settleReqId2,
          debtTransactionId: debtId,
          subType: 'SETTLEMENT',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'طلب تأكيد سداد وتصفية كامل الدين',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      });
    expect(createSettle2.status).toBe(200);

    const confirmSettleRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokX}`)
      .send({
        responderUsername: userX,
        senderUsername: userY,
        actionType: 'CONFIRM',
        transactionId: settleReqId2,
        amount: 100,
        currency: 'USD',
      });
    expect(confirmSettleRes.status).toBe(200);
    expect(confirmSettleRes.body.finalStatus).toBe('CONFIRMED');

    const restoreX = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokX}`)
      .send({ userId: regX.body.user.id, mode: 'ONLINE' });
    expect(restoreX.status).toBe(200);
    const settledDebt = (restoreX.body.transactions || []).find((t: any) => t.id === debtId || t.originalTxId === debtId);
    expect(settledDebt).toBeDefined();
    expect(settledDebt.settled).toBe(true);
    expect(settledDebt.remainingAmount).toBe(0);
    expect(Array.isArray(settledDebt.repaymentHistory)).toBe(true);
    expect(settledDebt.repaymentHistory.length).toBeGreaterThanOrEqual(1);
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  it('8. Deferred expenses and returns remain in active debts and NEVER enter cashflow until collected or paid', () => {
    // Contact with deferred expense (-30) and deferred return (+60)
    const deferredTxs: Transaction[] = [
      {
        id: 'tx_def_exp',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -30,
        originalAmount: 30,
        originalCurrency: 'USD',
        remainingAmount: 30,
        settled: false,
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        dueDate: '2026-01-01', // Expired timer in the past!
        date: new Date().toISOString(),
      },
      {
        id: 'tx_def_inc',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 60,
        originalAmount: 60,
        originalCurrency: 'USD',
        remainingAmount: 60,
        settled: false,
        category: 'Consulting',
        flowType: 'INCOME',
        isDirectCashflow: true,
        dueDate: '2026-01-01', // Expired timer in the past!
        date: new Date().toISOString(),
      },
    ];

    // While unsettled, metrics show them in debts:
    // Deferred expense (30) -> you owe 30 (totalGivenUSD: 30)
    // Deferred return (60) -> they owe you 60 (totalPaidUSD: 60)
    // Net: 30 - 60 = -30 (They owe you 30)
    const metricsBefore = calculateContactDebtMetrics(peerContact, deferredTxs, myUsername);
    expect(metricsBefore.netBalanceUSD).toBe(-30);
    expect(metricsBefore.totalGivenUSD).toBe(30);
    expect(metricsBefore.totalPaidUSD).toBe(60);

    // After settlement (actual collection & payment confirmation):
    const settledTxs = deferredTxs.map(t => ({ ...t, settled: true, remainingAmount: 0 }));
    const metricsAfter = calculateContactDebtMetrics(peerContact, settledTxs, myUsername);
    expect(metricsAfter.netBalanceUSD).toBe(0);
    expect(metricsAfter.totalGivenUSD).toBe(0);
    expect(metricsAfter.totalPaidUSD).toBe(0);

    // Scenario: Coexistence with another regular debt (e.g. $50 you owe)
    // When only the $30 expense is settled, the $50 debt strictly remains!
    const regularDebt: Transaction = {
      id: 'tx_other_debt_50',
      contactId: 'contact_samir',
      contactName: 'سمير',
      signedAmount: 50,
      originalAmount: 50,
      originalCurrency: 'USD',
      remainingAmount: 50,
      settled: false,
      category: 'General',
      date: new Date().toISOString(),
    };

    const mixedTxs = [
      { ...deferredTxs[0], settled: true, remainingAmount: 0 }, // $30 expense settled
      deferredTxs[1], // $60 return still unsettled
      regularDebt, // $50 debt still unsettled
    ];

    const mixedMetrics = calculateContactDebtMetrics(peerContact, mixedTxs, myUsername);
    // Debts you owe: regularDebt ($50) -> totalGivenUSD is 50, NOT zero!
    // Debts owed to you: deferredTxs[1] ($60) -> totalPaidUSD is 60!
    // Net: 50 - 60 = -10 (They owe you 10)
    expect(mixedMetrics.totalGivenUSD).toBe(50);
    expect(mixedMetrics.totalPaidUSD).toBe(60);
    expect(mixedMetrics.netBalanceUSD).toBe(-10);
  });

  it('9. Mirror partial settlement request maps debtTransactionId to creditor debt ID and respond-online returns updatedDebts with remainingAmount', async () => {
    const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const credUser = `mc_${uniq}`;
    const debUser = `md_${uniq}`;

    const regC = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Mirror Cred',
      username: credUser,
      email: `${credUser}@example.com`,
      password: 'Password123!',
    });
    const regD = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Mirror Deb',
      username: debUser,
      email: `${debUser}@example.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regC.status);
    expect([200, 201]).toContain(regD.status);
    const tokC = regC.body.token as string;
    const tokD = regD.body.token as string;
    const uidC = regC.body.user.id as string;
    const uidD = regD.body.user.id as string;

    for (const [uid, em, tok] of [
      [uidC, `${credUser}@example.com`, tokC],
      [uidD, `${debUser}@example.com`, tokD],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    }

    const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokC}`).send({ senderUserId: uidC, senderUsername: credUser, targetUsername: debUser });
    await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokD}`).send({ requestId: fr.body.request.id, username: debUser, action: 'ACCEPT' });

    const origDebtId = `tx_mir_debt_${uniq}`;
    const createDebtRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokC}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidC,
        senderUsername: credUser,
        senderName: 'Mirror Cred',
        targetUsername: debUser,
        transaction: {
          id: origDebtId,
          contactName: `@${debUser}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
    expect(createDebtRes.status).toBe(200);

    const confDebtRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokD}`)
      .send({
        responderUsername: debUser,
        senderUsername: credUser,
        actionType: 'CONFIRM',
        transactionId: origDebtId,
        amount: 100,
        currency: 'USD',
      });
    expect(confDebtRes.status).toBe(200);

    // Fetch debtor's mirror copy (has random tx_mirror_... id !== origDebtId)
    const debRestore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokD}`)
      .send({ userId: uidD, mode: 'ONLINE' });
    const debMirrorDebt = (debRestore.body.transactions || []).find((t: any) => t.originalTxId === origDebtId);
    expect(debMirrorDebt).toBeDefined();
    expect(debMirrorDebt.id).not.toBe(origDebtId);

    // Debtor submits $40 partial settlement referencing debtor's mirror ID
    const settleId = `tx-settle-mir-${uniq}`;
    const createSettleRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokD}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: uidD,
        senderUsername: debUser,
        senderName: 'Mirror Deb',
        targetUsername: credUser,
        transaction: {
          id: settleId,
          originalTxId: origDebtId,
          debtTransactionId: debMirrorDebt.id,
          settledDebtIds: [debMirrorDebt.id, origDebtId, 'tx_bogus_foreign_999'],
          subType: 'SETTLEMENT',
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'طلب تأكيد سداد جزئي بقيمة 40 USD',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
        },
      });
    expect(createSettleRes.status).toBe(200);

    // Creditor's mirrored settlement request must resolve debtTransactionId to origDebtId and strip foreign IDs
    const credRestorePre = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokC}`)
      .send({ userId: uidC, mode: 'ONLINE' });
    const credSettleMirror = (credRestorePre.body.transactions || []).find((t: any) => t.originalTxId === settleId);
    expect(credSettleMirror).toBeDefined();
    expect(credSettleMirror.debtTransactionId).toBe(origDebtId);
    expect(Array.isArray(credSettleMirror.settledDebtIds)).toBe(true);
    expect(credSettleMirror.settledDebtIds).toContain(origDebtId);
    expect(credSettleMirror.settledDebtIds).toContain(debMirrorDebt.id);
    expect(credSettleMirror.settledDebtIds).not.toContain('tx_bogus_foreign_999');

    // Creditor confirms $40 settlement -> response must include updatedDebts with remainingAmount = 60
    const confirmSettleRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokC}`)
      .send({
        responderUsername: credUser,
        senderUsername: debUser,
        actionType: 'CONFIRM',
        transactionId: credSettleMirror.id,
        amount: 40,
        currency: 'USD',
      });
    expect(confirmSettleRes.status).toBe(200);
    expect(Array.isArray(confirmSettleRes.body.updatedDebts)).toBe(true);
    const updatedCredDebt = confirmSettleRes.body.updatedDebts.find((d: any) => d.id === origDebtId);
    expect(updatedCredDebt).toBeDefined();
    expect(updatedCredDebt.remainingAmount).toBe(60);
    expect(updatedCredDebt.settled).toBe(false);
  });
});
