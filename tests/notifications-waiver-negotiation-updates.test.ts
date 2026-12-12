import request from 'supertest';
import { app } from '../api/index.ts';
import {
  notificationService,
  isSettlementNotification,
  buildExtensionAppliedNotification,
  formatNotificationDateTime,
} from '../src/services/notificationService.ts';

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

describe('Extension Dates, Creditor Waiver (> $0.05 or Zero-Out), Negotiate Approval & System Notifications', () => {
  const ts = Date.now();
  const uCreditor = `cred_nwn_${ts}`;
  const uDebtor = `debt_nwn_${ts}`;
  let credUser: any;
  let debtUser: any;
  let credToken = '';
  let debtToken = '';

  beforeAll(async () => {
    const r1 = await request(app).post('/api/auth/register-init').send({
      username: uCreditor,
      email: `${uCreditor}@example.com`,
      password: 'Password123!',
      name: 'Creditor User',
    });
    const r2 = await request(app).post('/api/auth/register-init').send({
      username: uDebtor,
      email: `${uDebtor}@example.com`,
      password: 'Password123!',
      name: 'Debtor User',
    });
    credUser = r1.body.user || { id: uCreditor, username: uCreditor, name: 'Creditor User' };
    debtUser = r2.body.user || { id: uDebtor, username: uDebtor, name: 'Debtor User' };
    credToken = r1.body.token as string;
    debtToken = r2.body.token as string;

    for (const [uid, em, tok] of [
      [credUser.id, `${uCreditor}@example.com`, credToken],
      [debtUser.id, `${uDebtor}@example.com`, debtToken],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${credToken}`).send({
      senderUsername: uCreditor,
      targetUsername: uDebtor,
    });
    const reqs = await request(app).get(`/api/friends/requests?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const pending = (reqs.body.incoming || []).find((r: any) => r.senderUsername === uCreditor);
    if (pending) {
      await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${debtToken}`).send({
        requestId: pending.id,
        action: 'ACCEPT',
        username: uDebtor,
        userId: debtUser.id,
      });
    }
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${credToken}`).send({
      userId: credUser.id,
      walletCash: 1000,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtToken}`).send({
      userId: debtUser.id,
      walletCash: 1000,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
  });

  beforeEach(() => {
    localStorage.clear();
  });

  test('1. Friend request & accept notifications use exact user copy and go only to target recipient', async () => {
    const uA = `fr_a_${ts}`;
    const uB = `fr_b_${ts}`;
    const rA = await request(app).post('/api/auth/register-init').send({
      username: uA,
      email: `${uA}@example.com`,
      password: 'Password123!',
      name: 'User A',
    });
    const rB = await request(app).post('/api/auth/register-init').send({
      username: uB,
      email: `${uB}@example.com`,
      password: 'Password123!',
      name: 'User B',
    });
    const tokA = rA.body.token as string;
    const tokB = rB.body.token as string;
    for (const [uid, em, tok] of [[rA.body.user.id, `${uA}@example.com`, tokA], [rB.body.user.id, `${uB}@example.com`, tokB]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({
      senderUsername: uA,
      targetUsername: uB,
    });

    const bNotifs = await request(app).get(`/api/notifications?username=${uB}`).set('Authorization', `Bearer ${tokB}`);
    const aNotifsBefore = await request(app).get(`/api/notifications?username=${uA}`).set('Authorization', `Bearer ${tokA}`);
    const recvNotif = bNotifs.body.notifications.find((n: any) => n.type === 'FRIEND_REQUEST_RECEIVED');
    expect(recvNotif).toBeDefined();
    expect(recvNotif.message).toBe(`قام @${uA} بطلب صداقتك`);
    expect(aNotifsBefore.body.notifications.some((n: any) => n.type === 'FRIEND_REQUEST_RECEIVED')).toBe(false);

    const reqs = await request(app).get(`/api/friends/requests?username=${uB}`).set('Authorization', `Bearer ${tokB}`);
    const reqItem = reqs.body.incoming.find((r: any) => r.senderUsername === uA);
    expect(reqItem).toBeDefined();

    await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({
      requestId: reqItem.id,
      action: 'ACCEPT',
      username: uB,
    });

    const aNotifsAfter = await request(app).get(`/api/notifications?username=${uA}`).set('Authorization', `Bearer ${tokA}`);
    const bNotifsAfter = await request(app).get(`/api/notifications?username=${uB}`).set('Authorization', `Bearer ${tokB}`);
    const accNotif = aNotifsAfter.body.notifications.find((n: any) => n.type === 'FRIEND_REQUEST_ACCEPTED');
    expect(accNotif).toBeDefined();
    expect(accNotif.message).toBe(`وافق @${uB} على طلب صداقتك`);
    expect(bNotifsAfter.body.notifications.some((n: any) => n.type === 'FRIEND_REQUEST_ACCEPTED')).toBe(false);
  });

  test('2. Direct creditor extension & accepted debtor extension include old/new dates in notification copy', async () => {
    const txId = `tx_ext_dates_${ts}`;
    const due1 = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const due2 = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    const due3 = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString();

    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: txId,
        contactName: `@${uDebtor}`,
        signedAmount: -120,
        originalAmount: 120,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        dueDate: due1,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf1 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf1.status).toBe(200);

    // Direct extension by creditor
    const extDirect = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      requestedBy: uCreditor,
      counterpartyUsername: uDebtor,
      actionType: 'DIRECT_EXTEND',
      newDueDate: due2,
      reason: 'Creditor extended directly',
    });
    expect(extDirect.status).toBe(200);

    const debtPoll1 = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const extDirNotif = debtPoll1.body.notifications.find(
      (n: any) => n.transactionId === txId && n.type === 'DEBT_EXTENDED'
    );
    expect(extDirNotif).toBeDefined();
    expect(extDirNotif.title).toBe('تم تمديد مهلة المعاملة');
    expect(extDirNotif.message).toBe(
      `قام @${uCreditor} بتمديد مهلة المعاملة من ${formatNotificationDateTime(due1, true)} الى ${formatNotificationDateTime(due2, true)} بمبلغ (120 USD)`
    );

    // Debtor requests extension -> Creditor accepts
    await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      requestedBy: uDebtor,
      counterpartyUsername: uCreditor,
      actionType: 'REQUEST',
      newDueDate: due3,
      reason: 'Need one more week',
    });
    const extAccept = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      requestedBy: uCreditor,
      counterpartyUsername: uDebtor,
      actionType: 'ACCEPT',
    });
    expect(extAccept.status).toBe(200);

    const debtPoll2 = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const extAccNotif = debtPoll2.body.notifications.find(
      (n: any) => n.transactionId === txId && n.type === 'DEBT_EXTENSION_ACCEPTED'
    );
    expect(extAccNotif).toBeDefined();
    expect(extAccNotif.title).toBe('✅ تم قبول طلب تمديد مهلة');
    expect(extAccNotif.message).toBe(`وافق @${uCreditor} على طلب تمديد مهلة بمبلغ (120 USD).`);

    // Client helper parity check
    const helper = buildExtensionAppliedNotification({
      actorUsername: uCreditor,
      previousDueDate: due1,
      newDueDate: due2,
      amount: 120,
      currency: 'USD',
      isArabic: true,
    });
    expect(helper.title).toBe('تم تمديد مهلة المعاملة');
    expect(helper.message).toBe(extDirNotif.message);
  });

  test('3. Waiver/Reduction on debt & dated income: enforces >$0.05 USD or Full Zero-Out and notifies debtor/payer with DEBT_REDUCED', async () => {
    const txId = `tx_waiver_rules_${ts}`;
    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: txId,
        contactName: `@${uDebtor}`,
        signedAmount: -10,
        originalAmount: 10,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf2 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf2.status).toBe(200);

    // Reject partial reduction that reduces by exactly $0.05 USD (must be strictly > $0.05)
    const badReduceExact = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${credToken}`).send({
      debtTransactionId: txId,
      payerUsername: uCreditor,
      recipientUsername: uDebtor,
      paymentAmount: 0.05,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
    });
    expect(badReduceExact.status).toBe(400);

    // Reject partial reduction leaving exactly $0.05 USD remaining
    const badRemExact = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${credToken}`).send({
      debtTransactionId: txId,
      payerUsername: uCreditor,
      recipientUsername: uDebtor,
      paymentAmount: 9.95,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
    });
    expect(badRemExact.status).toBe(400);

    // Valid partial reduction: 10 USD -> 4 USD (waive 6 USD)
    const okPartial = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${credToken}`).send({
      debtTransactionId: txId,
      payerUsername: uCreditor,
      recipientUsername: uDebtor,
      paymentAmount: 6,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
    });
    expect(okPartial.status).toBe(200);
    expect(okPartial.body.remainingAmount).toBe(4);

    // Debtor receives DEBT_REDUCED notification; Creditor does NOT; and isSettlementNotification does NOT strip it
    const debtNotifs = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const credNotifs = await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`);
    const redNotif = debtNotifs.body.notifications.find(
      (n: any) => n.transactionId === txId && n.type === 'DEBT_REDUCED'
    );
    expect(redNotif).toBeDefined();
    expect(redNotif.title).toBe('تم تخفيض مبلغ المعاملة');
    expect(redNotif.message).toBe(`قام @${uCreditor} بتخفيض مبلغ المعاملة من 10 USD الى 4 USD`);
    expect(isSettlementNotification(redNotif)).toBe(false);
    expect(credNotifs.body.notifications.some((n: any) => n.transactionId === txId && n.type === 'DEBT_REDUCED')).toBe(false);

    // Dated income ("عائد بأجل") zero-out waiver
    const incTxId = `tx_dated_inc_waiver_${ts}`;
    const dueInc = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: incTxId,
        contactName: `@${uDebtor}`,
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Other',
        flowType: 'INCOME',
        requestCashflowKind: 'INCOME',
        isRequestCashflow: true,
        isDirectCashflow: false,
        dueDate: dueInc,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf3 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: incTxId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf3.status).toBe(200);

    const fullWaiveInc = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${credToken}`).send({
      debtTransactionId: incTxId,
      payerUsername: uCreditor,
      recipientUsername: uDebtor,
      paymentAmount: 50,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
    });
    expect(fullWaiveInc.status).toBe(200);
    expect(fullWaiveInc.body.remainingAmount).toBe(0);
    expect(fullWaiveInc.body.isSettled).toBe(true);

    const debtIncNotifs = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const incRedNotif = debtIncNotifs.body.notifications.find(
      (n: any) => n.transactionId === incTxId && n.type === 'DEBT_REDUCED'
    );
    expect(incRedNotif).toBeDefined();
    expect(incRedNotif.title).toBe('تم تخفيض مبلغ المعاملة');
    expect(incRedNotif.message).toBe(`قام @${uCreditor} بتخفيض مبلغ المعاملة من 50 USD الى 0 USD`);
  });

  test('4. Negotiate decrease with requireApproval=true sends PENDING request + unified notification instead of applying immediately', async () => {
    const txId = `tx_neg_req_${ts}`;
    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: txId,
        contactName: `@${uDebtor}`,
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf4 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf4.status).toBe(200);

    const negRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 150,
      currency: 'USD',
      reason: 'Negotiate decrease via Negotiate button',
      requireApproval: true,
      fromNegotiation: true,
    });
    expect(negRes.status).toBe(200);
    expect(negRes.body.appliedImmediately).toBe(false);
    expect(negRes.body.requiresApproval).toBe(true);

    const debtNotifs = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const modNotif = debtNotifs.body.notifications.find(
      (n: any) => n.transactionId === txId && n.type === 'DEBT_MODIFICATION_REQUESTED'
    );
    expect(modNotif).toBeDefined();
    expect(modNotif.title).toBe('📩 لديك طلب تعديل جديد');
    expect(modNotif.message).toBe(`أرسل لك @${uCreditor} طلب تعديل بمبلغ (150 USD) بانتظار موافقتك.`);
  });

  test('5. Manual Reminder notification uses exact requested Arabic copy and goes only to debtor', async () => {
    const txId = `tx_rem_copy_${ts}`;
    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: txId,
        contactName: `@${uDebtor}`,
        signedAmount: -85,
        originalAmount: 85,
        originalCurrency: 'SAR',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf5 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf5.status).toBe(200);

    const remRes = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${credToken}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: txId,
        senderUsername: uCreditor,
        targetUsername: uDebtor,
        amount: 85,
        currency: 'SAR',
      });
    expect(remRes.status).toBe(200);

    const debtNotifs = await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`);
    const credNotifs = await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`);
    const remNotif = debtNotifs.body.notifications.find(
      (n: any) => n.transactionId === txId && n.type === 'DEBT_REMINDER_RECEIVED'
    );
    expect(remNotif).toBeDefined();
    expect(remNotif.title).toBe('🔔 تذكير بموعد سداد الدين');
    expect(remNotif.message).toBe(
      `أذكركم لسداد المبلغ بقيمة 85 SAR ل@${uCreditor} في أسرع وقت ،وشكرا`
    );
    expect(credNotifs.body.notifications.some((n: any) => n.type === 'DEBT_REMINDER_RECEIVED' && n.transactionId === txId)).toBe(false);
  });

  test('6. ACCOUNT_SWITCHED is eliminated and notifications remain strictly isolated per account', () => {
    const accA = `acc_iso_a_${ts}`;
    const accB = `acc_iso_b_${ts}`;

    notificationService.addNotification(
      {
        type: 'ACCOUNT_SWITCHED' as any,
        title: '🔄 تم تبديل الحساب النشط',
        message: 'تم التبديل',
      },
      accA
    );
    notificationService.addNotification(
      {
        type: 'DEBT_REDUCED',
        title: 'تم تخفيض مبلغ المعاملة',
        message: `قام @${uCreditor} بتخفيض مبلغ المعاملة من 100 USD الى 60 USD`,
        meta: { previousAmount: 100, amount: 60, currency: 'USD', counterUsername: uCreditor },
      },
      accA
    );
    notificationService.addNotification(
      {
        type: 'SECURITY_PASSWORD_CHANGED',
        title: '🔐 تم تغيير كلمة المرور',
        message: 'تم تغيير كلمة مرور حسابك بنجاح، وتم تفعيل التجميد المؤقت للعمليات الحساسة.',
      },
      accB
    );

    const listA = notificationService.getNotifications(accA);
    const listB = notificationService.getNotifications(accB);
    expect(listA.some((n: any) => n.type === 'ACCOUNT_SWITCHED')).toBe(false);
    expect(listA.length).toBe(1);
    expect(listA[0].type).toBe('DEBT_REDUCED');
    expect(listB.length).toBe(1);
    expect(listB[0].type).toBe('SECURITY_PASSWORD_CHANGED');

    notificationService.clearAccountNotifications(accA);
    expect(notificationService.getNotifications(accA).length).toBe(0);
    expect(notificationService.getNotifications(accB).length).toBe(1);
  });

  test('7. Extension notifications (DIRECT_EXTEND, REQUEST, ACCEPT, REJECT) go strictly to recipient and never actor', async () => {
    const txId = `tx_ext_recip_only_${ts}`;
    const due1 = new Date(Date.now() + 4 * 24 * 3600 * 1000).toISOString();
    const due2 = new Date(Date.now() + 8 * 24 * 3600 * 1000).toISOString();
    const due3 = new Date(Date.now() + 12 * 24 * 3600 * 1000).toISOString();
    const due4 = new Date(Date.now() + 16 * 24 * 3600 * 1000).toISOString();

    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: txId,
        contactName: `@${uDebtor}`,
        signedAmount: -90,
        originalAmount: 90,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        dueDate: due1,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const conf7 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'CONFIRM',
    });
    expect(conf7.status).toBe(200);

    // 1) DIRECT_EXTEND by creditor (even if counterpartyUsername is erroneously set to uCreditor, fallback sends only to uDebtor)
    const dirRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      requestedBy: uCreditor,
      counterpartyUsername: uCreditor,
      actionType: 'DIRECT_EXTEND',
      newDueDate: due2,
    });
    expect(dirRes.status).toBe(200);

    let credN = (await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    let debtN = (await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    expect(credN.some((n: any) => n.type === 'DEBT_EXTENDED')).toBe(false);
    expect(debtN.some((n: any) => n.type === 'DEBT_EXTENDED')).toBe(true);

    // 2) REQUEST by debtor -> goes ONLY to creditor
    const reqRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      requestedBy: uDebtor,
      actionType: 'REQUEST',
      newDueDate: due3,
    });
    expect(reqRes.status).toBe(200);

    credN = (await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    debtN = (await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    expect(credN.some((n: any) => n.type === 'DEBT_EXTENSION_REQUESTED')).toBe(true);
    expect(debtN.some((n: any) => n.type === 'DEBT_EXTENSION_REQUESTED')).toBe(false);

    // 3) REJECT by creditor -> goes ONLY to debtor
    const rejRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      requestedBy: uCreditor,
      actionType: 'REJECT',
    });
    expect(rejRes.status).toBe(200);

    credN = (await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    debtN = (await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    expect(credN.some((n: any) => n.type === 'DEBT_EXTENSION_REJECTED')).toBe(false);
    expect(debtN.some((n: any) => n.type === 'DEBT_EXTENSION_REJECTED')).toBe(true);

    // 4) REQUEST + ACCEPT by creditor -> ACCEPT goes ONLY to debtor
    await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: txId,
      requestedBy: uDebtor,
      actionType: 'REQUEST',
      newDueDate: due4,
    });
    const accRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${credToken}`).send({
      transactionId: txId,
      requestedBy: uCreditor,
      actionType: 'ACCEPT',
    });
    expect(accRes.status).toBe(200);

    credN = (await request(app).get(`/api/notifications?username=${uCreditor}`).set('Authorization', `Bearer ${credToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    debtN = (await request(app).get(`/api/notifications?username=${uDebtor}`).set('Authorization', `Bearer ${debtToken}`)).body.notifications.filter(
      (n: any) => n.transactionId === txId
    );
    expect(credN.some((n: any) => n.type === 'DEBT_EXTENSION_ACCEPTED')).toBe(false);
    expect(debtN.some((n: any) => n.type === 'DEBT_EXTENSION_ACCEPTED')).toBe(true);
  });

  test('8. Negotiate/Modify never changes PENDING_APPROVAL or REJECTED amounts directly and updates both parties only upon ACCEPT', async () => {
    const test8Ip = { 'x-forwarded-for': '198.51.100.88' };
    // Part A: REJECTED transaction cannot be modified at all
    const rejTxId = `tx_rej_mod_block_${ts}`;
    await request(app).post('/api/transactions/create-online').set(test8Ip).set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: rejTxId,
        contactName: `@${uDebtor}`,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    const rejSetup = await request(app).post('/api/transactions/respond-online').set(test8Ip).set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: rejTxId,
      responderUsername: uDebtor,
      senderUsername: uCreditor,
      actionType: 'REJECT',
      reason: 'Rejected in test',
    });
    expect(rejSetup.status).toBe(200);
    const modRejTx = await request(app).post('/api/transactions/modify-debt').set(test8Ip).set('Authorization', `Bearer ${credToken}`).send({
      transactionId: rejTxId,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 80,
      currency: 'USD',
    });
    expect(modRejTx.status).toBe(400);

    // Part B: PENDING_APPROVAL transaction never modifies amount immediately (even creditor decrease without requireApproval flag)
    const pendTxId = `tx_pend_bilateral_${ts}`;
    await request(app).post('/api/transactions/create-online').set(test8Ip).set('Authorization', `Bearer ${credToken}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: credUser.id,
      senderUsername: uCreditor,
      senderName: credUser.name,
      targetUsername: uDebtor,
      transaction: {
        id: pendTxId,
        contactName: `@${uDebtor}`,
        signedAmount: -150,
        originalAmount: 150,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });

    const propPend = await request(app).post('/api/transactions/modify-debt').set(test8Ip).set('Authorization', `Bearer ${credToken}`).send({
      transactionId: pendTxId,
      actorUsername: uCreditor,
      counterpartyUsername: uDebtor,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 120,
      currency: 'USD',
    });
    expect(propPend.status).toBe(200);
    expect(propPend.body.appliedImmediately).toBe(false);
    expect(propPend.body.requiresApproval).toBe(true);

    // Before approval: BOTH parties still see 150 USD
    const credBefore = (await request(app).get(`/api/sync/pull?userId=${credUser.id}&mode=ONLINE`).set('Authorization', `Bearer ${credToken}`)).body.transactions.find(
      (t: any) => t.id === pendTxId || t.originalTxId === pendTxId
    );
    const debtBefore = (await request(app).get(`/api/sync/pull?userId=${debtUser.id}&mode=ONLINE`).set('Authorization', `Bearer ${debtToken}`)).body.transactions.find(
      (t: any) => t.id === pendTxId || t.originalTxId === pendTxId
    );
    expect(credBefore.originalAmount).toBe(150);
    expect(debtBefore.originalAmount).toBe(150);

    // Upon ACCEPT: BOTH parties update to 120 USD and CONFIRMED
    const accPend = await request(app).post('/api/transactions/modify-debt').set(test8Ip).set('Authorization', `Bearer ${debtToken}`).send({
      transactionId: pendTxId,
      actorUsername: uDebtor,
      counterpartyUsername: uCreditor,
      actionType: 'ACCEPT',
    });
    expect(accPend.status).toBe(200);

    const credAfter = (await request(app).get(`/api/sync/pull?userId=${credUser.id}&mode=ONLINE`).set('Authorization', `Bearer ${credToken}`)).body.transactions.find(
      (t: any) => t.id === pendTxId || t.originalTxId === pendTxId
    );
    const debtAfter = (await request(app).get(`/api/sync/pull?userId=${debtUser.id}&mode=ONLINE`).set('Authorization', `Bearer ${debtToken}`)).body.transactions.find(
      (t: any) => t.id === pendTxId || t.originalTxId === pendTxId
    );
    expect(credAfter.status).toBe('CONFIRMED');
    expect(debtAfter.status).toBe('CONFIRMED');
    expect(credAfter.originalAmount).toBe(120);
    expect(debtAfter.originalAmount).toBe(120);
    expect(credAfter.remainingAmount).toBe(120);
    expect(debtAfter.remainingAmount).toBe(120);
  });

  test('9. Creditor Waiver succeeds with $0 debtor wallet, touches zero wallets, reduces contacts netBalanceUSD on both sides, and supports partial & full zero-out across Debt & Dated Income', async () => {
    const test9Ip = { 'x-forwarded-for': '10.99.9.9' };
    const ts9 = `${ts}_w0`;
    const uC = `cred_w0_${ts9}`;
    const uD = `debt_w0_${ts9}`;
    const rC = await request(app).post('/api/auth/register-init').set(test9Ip).send({
      username: uC,
      email: `${uC}@example.com`,
      password: 'Password123!',
      name: 'Waive Cred',
    });
    const rD = await request(app).post('/api/auth/register-init').set(test9Ip).send({
      username: uD,
      email: `${uD}@example.com`,
      password: 'Password123!',
      name: 'Waive Debt',
    });
    const tokC = rC.body.token as string;
    const tokD = rD.body.token as string;
    const idC = rC.body.user.id as string;
    const idD = rD.body.user.id as string;

    for (const [uid, em, tok] of [
      [idC, `${uC}@example.com`, tokC],
      [idD, `${uD}@example.com`, tokD],
    ]) {
      const otp = await request(app).post('/api/auth/send-verification-otp').set(test9Ip).set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set(test9Ip).set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otp.body?.code });
    }
    await request(app).post('/api/friends/send-request').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({ senderUsername: uC, targetUsername: uD });
    const reqs = await request(app).get(`/api/friends/requests?username=${uD}`).set(test9Ip).set('Authorization', `Bearer ${tokD}`);
    const pend = (reqs.body.incoming || []).find((r: any) => r.senderUsername === uC);
    await request(app).post('/api/friends/respond').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ requestId: pend.id, action: 'ACCEPT', username: uD, userId: idD });

    await request(app).post('/api/test/seed-wallet-cash').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app).post('/api/test/seed-wallet-cash').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, walletCash: 0, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    // Create bilateral debt (100 USD) & dated income request (60 USD) -> debtor ends with 100 wallet (spend it down to $0 so debtor has literally $0 wallet!)
    const debtId = `tx_w_debt_${ts9}`;
    const datedIncId = `tx_w_dinc_${ts9}`;
    const due = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await request(app).post('/api/transactions/create-online').set(test9Ip).set('Authorization', `Bearer ${tokC}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: idC,
      senderUsername: uC,
      senderName: 'Waive Cred',
      targetUsername: uD,
      transaction: {
        id: debtId,
        contactName: `@${uD}`,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    expect(
      (await request(app).post('/api/transactions/respond-online').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ transactionId: debtId, responderUsername: uD, senderUsername: uC, actionType: 'CONFIRM' })).status
    ).toBe(200);

    // Spend debtor's 100 wallet to exact $0 via a direct local expense
    await request(app).post('/api/transactions/create-direct').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({
      userId: idD,
      accountId: idD,
      username: uD,
      transaction: {
        id: `tx_spend_zero_${ts9}`,
        contactName: 'Store',
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: true,
      },
    });

    await request(app).post('/api/transactions/create-online').set(test9Ip).set('Authorization', `Bearer ${tokC}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: idC,
      senderUsername: uC,
      senderName: 'Waive Cred',
      targetUsername: uD,
      transaction: {
        id: datedIncId,
        contactName: `@${uD}`,
        signedAmount: 60,
        originalAmount: 60,
        originalCurrency: 'USD',
        category: 'Services',
        flowType: 'INCOME',
        isDirectCashflow: false,
        isRequestCashflow: true,
        dueDate: due,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    expect(
      (await request(app).post('/api/transactions/respond-online').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ transactionId: datedIncId, responderUsername: uD, senderUsername: uC, actionType: 'CONFIRM' })).status
    ).toBe(200);

    // Pre-check: Cred wallet = 400, Debt wallet = 0, contacts netBalanceUSD = -160 / +160
    let snapC = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, accountId: idC, mode: 'ONLINE' });
    let snapD = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, accountId: idD, mode: 'ONLINE' });
    expect(Number(snapC.body.walletCash)).toBe(400);
    expect(Number(snapD.body.walletCash)).toBe(0);
    expect(snapC.body.contacts.find((c: any) => c.username === uD)?.netBalanceUSD).toBe(-160);
    expect(snapD.body.contacts.find((c: any) => c.username === uC)?.netBalanceUSD).toBe(160);

    // 1) Partial Waiver (100 -> 65, waive 35) with $0 debtor wallet!
    const partWaive = await request(app).post('/api/transactions/partial-repayment').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({
      debtTransactionId: debtId,
      payerUsername: uC,
      recipientUsername: uD,
      paymentAmount: 35,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uC,
      counterpartyUsername: uD,
    });
    expect(partWaive.status).toBe(200);
    expect(partWaive.body.remainingAmount).toBe(65);
    expect(partWaive.body.isSettled).toBe(false);

    snapC = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, accountId: idC, mode: 'ONLINE' });
    snapD = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, accountId: idD, mode: 'ONLINE' });
    expect(Number(snapC.body.walletCash)).toBe(400);
    expect(Number(snapD.body.walletCash)).toBe(0);
    expect(snapC.body.contacts.find((c: any) => c.username === uD)?.netBalanceUSD).toBe(-125);
    expect(snapD.body.contacts.find((c: any) => c.username === uC)?.netBalanceUSD).toBe(125);
    expect(snapC.body.transactions.find((t: any) => t.id === debtId)?.remainingAmount).toBe(65);
    expect(snapD.body.transactions.find((t: any) => (t.originalTxId || t.id) === debtId)?.remainingAmount).toBe(65);

    // 2) Full Waiver on remaining debt (65 -> 0) AND Full Waiver on dated INCOME (60 -> 0), both while debtor walletCash === 0
    const fullDebtWaive = await request(app).post('/api/transactions/partial-repayment').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({
      debtTransactionId: debtId,
      payerUsername: uC,
      recipientUsername: uD,
      paymentAmount: 65,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uC,
      counterpartyUsername: uD,
    });
    expect(fullDebtWaive.status).toBe(200);
    expect(fullDebtWaive.body.remainingAmount).toBe(0);
    expect(fullDebtWaive.body.isSettled).toBe(true);

    const fullIncWaive = await request(app).post('/api/transactions/partial-repayment').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({
      debtTransactionId: datedIncId,
      payerUsername: uC,
      recipientUsername: uD,
      paymentAmount: 60,
      currency: 'USD',
      isCreditorWaiver: true,
      actorUsername: uC,
      counterpartyUsername: uD,
    });
    expect(fullIncWaive.status).toBe(200);
    expect(fullIncWaive.body.remainingAmount).toBe(0);
    expect(fullIncWaive.body.isSettled).toBe(true);

    snapC = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, accountId: idC, mode: 'ONLINE' });
    snapD = await request(app).post('/api/sync/restore').set(test9Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, accountId: idD, mode: 'ONLINE' });
    expect(Number(snapC.body.walletCash)).toBe(400);
    expect(Number(snapD.body.walletCash)).toBe(0);
    expect(snapC.body.contacts.find((c: any) => c.username === uD)?.netBalanceUSD).toBe(0);
    expect(snapD.body.contacts.find((c: any) => c.username === uC)?.netBalanceUSD).toBe(0);
  });

  test('10. Negotiated reduction (modify-debt ACCEPT): Bilateral Debt requires debtor balance & refunds creditor wallet, while Dated Income skips wallet check & cash movement; both reduce contacts netBalanceUSD on both sides', async () => {
    const test10Ip = { 'x-forwarded-for': '10.99.10.10' };
    const ts10 = `${ts}_m0`;
    const uC = `cred_m0_${ts10}`;
    const uD = `debt_m0_${ts10}`;
    const rC = await request(app).post('/api/auth/register-init').set(test10Ip).send({
      username: uC,
      email: `${uC}@example.com`,
      password: 'Password123!',
      name: 'Mod Cred',
    });
    const rD = await request(app).post('/api/auth/register-init').set(test10Ip).send({
      username: uD,
      email: `${uD}@example.com`,
      password: 'Password123!',
      name: 'Mod Debt',
    });
    const tokC = rC.body.token as string;
    const tokD = rD.body.token as string;
    const idC = rC.body.user.id as string;
    const idD = rD.body.user.id as string;

    for (const [uid, em, tok] of [
      [idC, `${uC}@example.com`, tokC],
      [idD, `${uD}@example.com`, tokD],
    ]) {
      const otp = await request(app).post('/api/auth/send-verification-otp').set(test10Ip).set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set(test10Ip).set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otp.body?.code });
    }
    await request(app).post('/api/friends/send-request').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({ senderUsername: uC, targetUsername: uD });
    const reqs = await request(app).get(`/api/friends/requests?username=${uD}`).set(test10Ip).set('Authorization', `Bearer ${tokD}`);
    const pend = (reqs.body.incoming || []).find((r: any) => r.senderUsername === uC);
    await request(app).post('/api/friends/respond').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ requestId: pend.id, action: 'ACCEPT', username: uD, userId: idD });

    await request(app).post('/api/test/seed-wallet-cash').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app).post('/api/test/seed-wallet-cash').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, walletCash: 0, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    // Confirmed Debt 100 + Confirmed Dated Income 100
    const debtId = `tx_mod_debt_${ts10}`;
    const datedIncId = `tx_mod_dinc_${ts10}`;
    const due = new Date(Date.now() + 7 * 86_400_000).toISOString();

    await request(app).post('/api/transactions/create-online').set(test10Ip).set('Authorization', `Bearer ${tokC}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: idC,
      senderUsername: uC,
      senderName: 'Mod Cred',
      targetUsername: uD,
      transaction: {
        id: debtId,
        contactName: `@${uD}`,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    await request(app).post('/api/transactions/respond-online').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ transactionId: debtId, responderUsername: uD, senderUsername: uC, actionType: 'CONFIRM' });

    // Spend debtor's 100 wallet cash to $0 so both wallets test exact boundaries (Cred=400, Debt=0)
    await request(app).post('/api/transactions/create-direct').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({
      userId: idD,
      accountId: idD,
      username: uD,
      transaction: {
        id: `tx_mspend_${ts10}`,
        contactName: 'Store',
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: true,
      },
    });

    await request(app).post('/api/transactions/create-online').set(test10Ip).set('Authorization', `Bearer ${tokC}`).set('x-bypass-cooldown', 'true').send({
      senderUserId: idC,
      senderUsername: uC,
      senderName: 'Mod Cred',
      targetUsername: uD,
      transaction: {
        id: datedIncId,
        contactName: `@${uD}`,
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Services',
        flowType: 'INCOME',
        isDirectCashflow: false,
        isRequestCashflow: true,
        dueDate: due,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    });
    await request(app).post('/api/transactions/respond-online').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ transactionId: datedIncId, responderUsername: uD, senderUsername: uC, actionType: 'CONFIRM' });

    // Case A: Confirmed Dated Income reduction (100 -> 60) succeeds even when debtor wallet === $0, moves ZERO wallet cash, updates both copies to 60 & reduces contacts netBalanceUSD by 40 on BOTH sides!
    await request(app).post('/api/transactions/modify-debt').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({
      transactionId: datedIncId,
      actorUsername: uC,
      counterpartyUsername: uD,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 60,
      currency: 'USD',
      requireApproval: true,
    });
    const accDatedInc = await request(app).post('/api/transactions/modify-debt').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({
      transactionId: datedIncId,
      actorUsername: uD,
      counterpartyUsername: uC,
      actionType: 'ACCEPT',
    });
    expect(accDatedInc.status).toBe(200);

    let snapC = await request(app).post('/api/sync/restore').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, accountId: idC, mode: 'ONLINE' });
    let snapD = await request(app).post('/api/sync/restore').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, accountId: idD, mode: 'ONLINE' });
    expect(Number(snapC.body.walletCash)).toBe(400);
    expect(Number(snapD.body.walletCash)).toBe(0);
    expect(snapC.body.contacts.find((c: any) => c.username === uD)?.netBalanceUSD).toBe(-160); // 100 + 60
    expect(snapD.body.contacts.find((c: any) => c.username === uC)?.netBalanceUSD).toBe(160);

    // Case B: Confirmed Bilateral Debt reduction (100 -> 60) BLOCKS when debtor has $0 < $40...
    await request(app).post('/api/transactions/modify-debt').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({
      transactionId: debtId,
      actorUsername: uC,
      counterpartyUsername: uD,
      actionType: 'PROPOSE_OR_APPLY',
      newAmount: 60,
      currency: 'USD',
      requireApproval: true,
    });
    const blockedDebtMod = await request(app).post('/api/transactions/modify-debt').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({
      transactionId: debtId,
      actorUsername: uD,
      counterpartyUsername: uC,
      actionType: 'ACCEPT',
    });
    expect(blockedDebtMod.status).toBe(400);
    expect(blockedDebtMod.body.insufficientWalletCash).toBe(true);

    // ...and once debtor deposits $100 cash, ACCEPT succeeds: creditor wallet INCREASES +40 (400 -> 440), debtor wallet DECREASES -40 (100 -> 60), both copies = 60, and contacts netBalanceUSD decreases by 40 on BOTH sides (-160 -> -120 / +160 -> +120)!
    await request(app).post('/api/test/seed-wallet-cash').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, walletCash: 100, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    const accDebtMod = await request(app).post('/api/transactions/modify-debt').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({
      transactionId: debtId,
      actorUsername: uD,
      counterpartyUsername: uC,
      actionType: 'ACCEPT',
    });
    expect(accDebtMod.status).toBe(200);

    snapC = await request(app).post('/api/sync/restore').set(test10Ip).set('Authorization', `Bearer ${tokC}`).send({ userId: idC, accountId: idC, mode: 'ONLINE' });
    snapD = await request(app).post('/api/sync/restore').set(test10Ip).set('Authorization', `Bearer ${tokD}`).send({ userId: idD, accountId: idD, mode: 'ONLINE' });
    expect(Number(snapC.body.walletCash)).toBe(440);
    expect(Number(snapD.body.walletCash)).toBe(60);
    expect(snapC.body.contacts.find((c: any) => c.username === uD)?.netBalanceUSD).toBe(-120); // 60 + 60
    expect(snapD.body.contacts.find((c: any) => c.username === uC)?.netBalanceUSD).toBe(120);
    expect(snapC.body.transactions.find((t: any) => t.id === debtId)?.remainingAmount).toBe(60);
    expect(snapD.body.transactions.find((t: any) => (t.originalTxId || t.id) === debtId)?.remainingAmount).toBe(60);
  });
});
