import request from 'supertest';
import { app } from '../api/index.ts';
import {
  notificationService,
  isSettlementNotification,
  buildUnifiedRequestNotification,
  buildUnifiedDeadlineNotification,
} from '../src/services/notificationService.ts';
import {
  getPendingEditCountInLast24Hours,
  getTimeUntilNextPendingEditSlot,
} from '../src/utils/debtMatching.ts';
import { Transaction } from '../src/types/index.ts';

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

describe('Unified Notifications & Silent 3-Edit/24h Pending Limit Suite', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('1. Unified Request & Deadline Copy Builders', () => {
    test('builds unified acceptance copy strictly WITHOUT "وتم تطبيقه بنجاح"', () => {
      const kinds = [
        'NEW_TRANSACTION',
        'MODIFICATION',
        'PARTIAL_SETTLEMENT',
        'FULL_SETTLEMENT',
        'EXTENSION',
      ] as const;

      for (const kind of kinds) {
        const inc = buildUnifiedRequestNotification({
          kind,
          phase: 'INCOMING',
          actorUsername: 'ahmad',
          amount: 120,
          currency: 'USD',
          isArabic: true,
        });
        expect(inc.message).toContain('أرسل لك @ahmad');
        expect(inc.message).toContain('بمبلغ (120 USD)');
        expect(inc.message).toContain('بانتظار موافقتك.');

        const acc = buildUnifiedRequestNotification({
          kind,
          phase: 'ACCEPTED',
          actorUsername: 'sami',
          amount: 120,
          currency: 'USD',
          isArabic: true,
        });
        expect(acc.message).toContain('وافق @sami على');
        expect(acc.message).toContain('بمبلغ (120 USD)');
        expect(acc.message).not.toContain('وتم تطبيقه بنجاح');

        const rej = buildUnifiedRequestNotification({
          kind,
          phase: 'REJECTED',
          actorUsername: 'sami',
          amount: 120,
          currency: 'USD',
          isArabic: true,
        });
        expect(rej.message).toContain('رفض @sami');
        expect(rej.message).toContain('بمبلغ (120 USD)');
      }
    });

    test('builds unified 4-stage deadline titles & messages in Arabic and English', () => {
      const week = buildUnifiedDeadlineNotification({
        stage: 'WEEK',
        txKindLabelAr: 'سداد الدين',
        txKindLabelEn: 'debt payment',
        contactName: 'Omar',
        amount: 200,
        currency: 'SAR',
        isArabic: true,
      });
      expect(week.title).toBe('⏳ متبقي أسبوع على موعد الاستحقاق');
      expect(week.message).toContain('يتبقى أسبوع على موعد سداد الدين مع Omar بمبلغ (200 SAR)');

      const day = buildUnifiedDeadlineNotification({
        stage: 'DAY',
        txKindLabelAr: 'استحقاق الدين',
        txKindLabelEn: 'debt due',
        contactName: 'Sami',
        amount: 50,
        currency: 'USD',
        isArabic: true,
      });
      expect(day.title).toBe('⏳ متبقي يوم واحد على موعد الاستحقاق');
      expect(day.message).toContain('يتبقى يوم واحد على موعد استحقاق الدين مع Sami بمبلغ (50 USD)');

      const hour = buildUnifiedDeadlineNotification({
        stage: 'HOUR',
        txKindLabelAr: 'سداد المصروف',
        txKindLabelEn: 'expense payment',
        includeParty: false,
        amount: 75,
        currency: 'EUR',
        isArabic: true,
      });
      expect(hour.title).toBe('⏰ متبقي ساعة واحدة على موعد الاستحقاق');
      expect(hour.message).toBe('تذكير: يتبقى ساعة واحدة على موعد سداد المصروف بمبلغ (75 EUR).');

      const expired = buildUnifiedDeadlineNotification({
        stage: 'EXPIRED',
        txKindLabelAr: 'استلام العائد',
        txKindLabelEn: 'expected income',
        includeParty: false,
        amount: 300,
        currency: 'USD',
        isArabic: false,
      });
      expect(expired.title).toBe('🚨 Due Date Expired');
      expect(expired.message).toContain('300 USD');
    });
  });

  describe('2. Settlement Request Notification Unblocking', () => {
    test('allows PARTIAL_SETTLEMENT and FULL_SETTLEMENT request notifications while blocking legacy TRANSACTION_SETTLED', () => {
      expect(
        isSettlementNotification({
          type: 'TRANSACTION_SETTLED',
          title: 'تم السداد',
          message: 'تم تصفية الدين',
        })
      ).toBe(true);

      expect(
        isSettlementNotification({
          type: 'DEBT_SETTLEMENT_REQUESTED',
          title: '📩 لديك طلب سداد جزئي جديد',
          message: 'أرسل لك @omar طلب سداد جزئي بمبلغ (40 USD) بانتظار موافقتك.',
          meta: { requestKind: 'PARTIAL_SETTLEMENT' },
        })
      ).toBe(false);

      expect(
        isSettlementNotification({
          type: 'DEBT_SETTLEMENT_ACCEPTED',
          title: '✅ تم قبول طلب سداد كلي',
          message: 'وافق @sami على طلب سداد كلي بمبلغ (100 USD).',
          meta: { requestKind: 'FULL_SETTLEMENT' },
        })
      ).toBe(false);

      // Even without meta, unified text with "طلب سداد جزئي"/"طلب سداد كلي" is not blocked
      expect(
        isSettlementNotification({
          type: 'TRANSACTION_PENDING',
          title: '📩 لديك طلب سداد كلي جديد',
          message: 'أرسل لك @omar طلب سداد كلي بمبلغ (100 USD) بانتظار موافقتك.',
        })
      ).toBe(false);
    });
  });

  describe('3. Deadline Stages, Short-Term Gating, Late Opens & Pruning', () => {
    test('undated Direct transactions emit ZERO notifications; dated Direct debt/cashflow emit deadline alerts', () => {
      const accId = `acc_direct_rules_${Date.now()}`;
      const now = Date.now();
      const in5Days = new Date(now + 5 * 24 * 3600 * 1000).toISOString();
      const created20DaysAgo = new Date(now - 20 * 24 * 3600 * 1000).toISOString();

      const txs: Transaction[] = [
        {
          id: 'tx_direct_undated_expense',
          contactName: 'My Account',
          signedAmount: -30,
          originalAmount: 30,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'Food & Dining',
          date: created20DaysAgo,
        },
        {
          id: 'tx_direct_undated_debt',
          contactName: 'Karim',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          isDirectDebt: true,
          category: 'Loan & Repayment',
          date: created20DaysAgo,
        },
        {
          id: 'tx_direct_dated_debt',
          contactName: 'Tariq',
          signedAmount: 85,
          originalAmount: 85,
          originalCurrency: 'USD',
          isDirectDebt: true,
          settled: false,
          category: 'Loan & Repayment',
          date: created20DaysAgo,
          createdAt: created20DaysAgo,
          dueDate: in5Days,
        },
        {
          id: 'tx_direct_dated_expense',
          contactName: 'حسابي',
          signedAmount: -45,
          originalAmount: 45,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          settled: false,
          category: 'Rent & Utilities',
          date: created20DaysAgo,
          createdAt: created20DaysAgo,
          dueDate: in5Days,
        },
      ];

      notificationService.checkDebtDeadlines(txs, accId, 'user1', true);
      const notifs = notificationService.getNotifications(accId);
      expect(notifs.length).toBe(2);
      expect(notifs.find((n) => n.transactionId === 'tx_direct_undated_expense')).toBeUndefined();
      expect(notifs.find((n) => n.transactionId === 'tx_direct_undated_debt')).toBeUndefined();

      const datedDebtNotif = notifs.find((n) => n.transactionId === 'tx_direct_dated_debt');
      expect(datedDebtNotif?.type).toBe('DEBT_DUE_SOON');
      expect(datedDebtNotif?.meta?.deadlineStage).toBe('WEEK');
      expect(datedDebtNotif?.meta?.isDirect).toBe(true);
      expect(datedDebtNotif?.message).toContain('سداد الدين مع Tariq بمبلغ (85 USD)');

      const datedExpNotif = notifs.find((n) => n.transactionId === 'tx_direct_dated_expense');
      expect(datedExpNotif?.type).toBe('DEBT_DUE_SOON');
      expect(datedExpNotif?.meta?.deadlineStage).toBe('WEEK');
      expect(datedExpNotif?.message).toContain('سداد المصروف بمبلغ (45 USD)');
    });

    test('short 20-hour deadline skips WEEK and DAY stages, firing ONLY HOUR when <=1h and EXPIRED once at <=0', () => {
      const accId = `acc_short_20h_${Date.now()}`;
      const baseCreated = Date.now();
      const dueIn20Hours = new Date(baseCreated + 20 * 3600 * 1000).toISOString();

      // Created just now with 20h total duration:
      // Remaining is 20h -> stage evaluated is DAY, but totalTermMs is 20h (< 24h) -> SKIPPED!
      const tx20h: Transaction = {
        id: 'tx_20h_term',
        contactName: 'Nabil',
        signedAmount: -60,
        originalAmount: 60,
        originalCurrency: 'USD',
        status: 'CONFIRMED',
        settled: false,
        category: 'Loan & Repayment',
        date: new Date(baseCreated).toISOString(),
        createdAt: new Date(baseCreated).toISOString(),
        dueDate: dueIn20Hours,
      };

      notificationService.checkDebtDeadlines([tx20h], accId, 'user1', true);
      expect(notificationService.getNotifications(accId).length).toBe(0);

      // Now simulate opening the app 19.5h later (totalTermMs is still 20h, remaining is 30 mins -> HOUR stage!)
      const created19h30mAgo = new Date(Date.now() - 19.5 * 3600 * 1000).toISOString();
      const dueIn30m = new Date(Date.now() + 0.5 * 3600 * 1000).toISOString();
      const txAt30m: Transaction = {
        ...tx20h,
        date: created19h30mAgo,
        createdAt: created19h30mAgo,
        dueDate: dueIn30m,
      };
      notificationService.checkDebtDeadlines([txAt30m], accId, 'user1', true);
      const afterHour = notificationService.getNotifications(accId);
      expect(afterHour.length).toBe(1);
      expect(afterHour[0].meta?.deadlineStage).toBe('HOUR');
      expect(afterHour[0].title).toBe('⏰ متبقي ساعة واحدة على موعد الاستحقاق');
    });

    test('late app open on a 10-day debt (<1h remaining) emits ONLY HOUR stage (non-retroactive) and EXPIRED fires once', () => {
      const accId = `acc_late_open_${Date.now()}`;
      const now = Date.now();
      const created10DaysAgo = new Date(now - 10 * 24 * 3600 * 1000).toISOString();
      const dueIn40Mins = new Date(now + 40 * 60 * 1000).toISOString();

      const tx: Transaction = {
        id: 'tx_late_open',
        contactName: 'Laila',
        signedAmount: 110,
        originalAmount: 110,
        originalCurrency: 'USD',
        status: 'CONFIRMED',
        settled: false,
        category: 'Loan & Repayment',
        date: created10DaysAgo,
        createdAt: created10DaysAgo,
        dueDate: dueIn40Mins,
      };

      notificationService.checkDebtDeadlines([tx], accId, 'user1', true);
      const firstPass = notificationService.getNotifications(accId);
      expect(firstPass.length).toBe(1);
      expect(firstPass[0].meta?.deadlineStage).toBe('HOUR');

      // Re-running does not duplicate
      notificationService.checkDebtDeadlines([tx], accId, 'user1', true);
      expect(notificationService.getNotifications(accId).length).toBe(1);

      // Once expired, fires EXPIRED once
      const expiredTx: Transaction = {
        ...tx,
        dueDate: new Date(now - 5 * 60 * 1000).toISOString(),
      };
      notificationService.checkDebtDeadlines([expiredTx], accId, 'user1', true);
      const expiredPass = notificationService.getNotifications(accId).filter((n) => n.type === 'DEBT_EXPIRED');
      expect(expiredPass.length).toBe(1);

      // Running again next day does NOT repeat EXPIRED
      notificationService.checkDebtDeadlines([expiredTx], accId, 'user1', true);
      expect(notificationService.getNotifications(accId).filter((n) => n.type === 'DEBT_EXPIRED').length).toBe(1);
    });

    test('settling or extending dueDate prunes stale deadline alerts and runs new deadline cleanly', () => {
      const accId = `acc_prune_ext_${Date.now()}`;
      const now = Date.now();
      const created14DaysAgo = new Date(now - 14 * 24 * 3600 * 1000).toISOString();
      const oldDueIn2Hours = new Date(now + 2 * 3600 * 1000).toISOString();

      const tx: Transaction = {
        id: 'tx_ext_prune',
        contactName: 'Ziad',
        signedAmount: -90,
        originalAmount: 90,
        originalCurrency: 'USD',
        status: 'CONFIRMED',
        settled: false,
        category: 'Loan & Repayment',
        date: created14DaysAgo,
        createdAt: created14DaysAgo,
        dueDate: oldDueIn2Hours,
      };

      notificationService.checkDebtDeadlines([tx], accId, 'user1', true);
      expect(notificationService.getNotifications(accId).length).toBe(1);
      expect(notificationService.getNotifications(accId)[0].meta?.dueDate).toBe(oldDueIn2Hours);

      // Extend dueDate by 10 days -> old DAY alert is pruned, WEEK alert for new dueDate triggers cleanly
      const newDueIn6Days = new Date(now + 6 * 24 * 3600 * 1000).toISOString();
      const extendedTx: Transaction = {
        ...tx,
        dueDate: newDueIn6Days,
        extensionHistory: [
          {
            extendedBy: 'user1',
            previousDueDate: oldDueIn2Hours,
            newDueDate: newDueIn6Days,
            extendedAt: new Date(now - 2 * 24 * 3600 * 1000).toISOString(),
            status: 'ACCEPTED',
          },
        ],
      };

      notificationService.checkDebtDeadlines([extendedTx], accId, 'user1', true);
      const afterExt = notificationService.getNotifications(accId);
      expect(afterExt.length).toBe(1);
      expect(afterExt[0].meta?.dueDate).toBe(newDueIn6Days);
      expect(afterExt[0].meta?.deadlineStage).toBe('WEEK');

      // Settling in full prunes all remaining deadline alerts
      const settledTx: Transaction = { ...extendedTx, settled: true, remainingAmount: 0 };
      notificationService.checkDebtDeadlines([settledTx], accId, 'user1', true);
      expect(notificationService.getNotifications(accId).length).toBe(0);
    });
  });

  describe('4. Server Endpoints: Unified Request Notifications & Pending Edit Limit (3 / 24h)', () => {
    const ts = Date.now();
    const uSender = `unif_s_${ts}`;
    const uReceiver = `unif_r_${ts}`;
    let senderObj: any;
    let receiverObj: any;
    let senderToken = '';
    let receiverToken = '';

    beforeAll(async () => {
      const rA = await request(app).post('/api/auth/register-init').send({
        name: 'Unified Sender',
        username: uSender,
        email: `${uSender}@fairshare-test.org`,
        password: 'Password123!',
      });
      const rB = await request(app).post('/api/auth/register-init').send({
        name: 'Unified Receiver',
        username: uReceiver,
        email: `${uReceiver}@fairshare-test.org`,
        password: 'Password123!',
      });
      senderObj = rA.body.user;
      receiverObj = rB.body.user;
      senderToken = rA.body.token as string;
      receiverToken = rB.body.token as string;

      for (const [uid, em, tok] of [[senderObj.id, `${uSender}@fairshare-test.org`, senderToken], [receiverObj.id, `${uReceiver}@fairshare-test.org`, receiverToken]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
      }

      const frRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${senderToken}`).send({
        senderUsername: uSender,
        targetUsername: uReceiver,
      });
      expect(frRes.status).toBe(200);
      const reqList = await request(app).get(`/api/friends/requests?username=${uReceiver}`).set('Authorization', `Bearer ${receiverToken}`);
      const rId = frRes.body?.request?.id || reqList.body.incoming[0]?.id;
      expect(rId).toBeTruthy();
      const accRes = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${receiverToken}`).send({
        requestId: rId,
        username: uReceiver,
        action: 'ACCEPT',
      });
      expect(accRes.status).toBe(200);

      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${senderToken}`).send({
        userId: senderObj.id,
        walletCash: 500,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });
    });

    test('new tx, modification, and extension emit unified notifications ONLY to target recipient without "وتم تطبيقه بنجاح"', async () => {
      const txId = `tx_unif_flow_${ts}`;
      const due1 = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();

      // 1) Create Request
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uReceiver,
          transaction: {
            id: txId,
            contactName: `@${uReceiver}`,
            signedAmount: -100,
            originalAmount: 100,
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
      expect(createRes.status).toBe(200);

      // Receiver got incoming notification; sender did NOT get self-notification
      const recvPoll1 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
      });
      const pendNotif = recvPoll1.body.notifications.find((n: any) => n.id === `txpend_${txId}`);
      expect(pendNotif).toBeDefined();
      expect(pendNotif.message).toBe(
        `أرسل لك @${uSender} معاملة مالية جديدة بمبلغ (100 USD) بانتظار موافقتك.`
      );

      // 2) Receiver confirms -> ONLY sender gets acceptance without "وتم تطبيقه بنجاح"
      const confRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${receiverToken}`).send({
        responderUsername: uReceiver,
        senderUsername: uSender,
        actionType: 'CONFIRM',
        transactionId: txId,
        amount: 100,
        currency: 'USD',
      });
      expect(confRes.status).toBe(200);

      const sendPoll1 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${senderToken}`).send({
        username: uSender,
        userId: senderObj.id,
      });
      const accNotif = sendPoll1.body.notifications.find(
        (n: any) => n.transactionId === txId && n.type === 'TRANSACTION_CONFIRMED'
      );
      expect(accNotif).toBeDefined();
      expect(accNotif.message).toBe(`وافق @${uReceiver} على معاملة مالية جديدة بمبلغ (100 USD).`);
      expect(accNotif.message).not.toContain('وتم تطبيقه بنجاح');

      // 3) Sender requests modification (increase 100 -> 140) -> ONLY receiver gets MODIFICATION incoming
      const modReq = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${senderToken}`).send({
        transactionId: txId,
        actorUsername: uSender,
        counterpartyUsername: uReceiver,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 140,
        currency: 'USD',
        reason: 'Additional item',
      });
      expect(modReq.status).toBe(200);

      const recvPoll2 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
      });
      const modNotif = recvPoll2.body.notifications.find(
        (n: any) => n.transactionId === txId && n.type === 'DEBT_MODIFICATION_REQUESTED'
      );
      expect(modNotif).toBeDefined();
      expect(modNotif.message).toBe(`أرسل لك @${uSender} طلب تعديل بمبلغ (140 USD) بانتظار موافقتك.`);

      // Receiver rejects modification -> ONLY sender gets REJECTED
      const modRej = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${receiverToken}`).send({
        transactionId: txId,
        actorUsername: uReceiver,
        counterpartyUsername: uSender,
        actionType: 'REJECT',
      });
      expect(modRej.status).toBe(200);

      const sendPoll2 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${senderToken}`).send({
        username: uSender,
        userId: senderObj.id,
      });
      const modRejNotif = sendPoll2.body.notifications.find(
        (n: any) => n.transactionId === txId && n.type === 'DEBT_MODIFICATION_REJECTED'
      );
      expect(modRejNotif).toBeDefined();
      expect(modRejNotif.message).toBe(`رفض @${uReceiver} طلب تعديل بمبلغ (140 USD).`);

      // 4) Debtor requests extension -> Creditor accepts -> ONLY Debtor gets EXTENSION ACCEPTED without "وتم تطبيقه بنجاح"
      const due2 = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();
      const extReq = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${receiverToken}`).send({
        transactionId: txId,
        requestedBy: uReceiver,
        counterpartyUsername: uSender,
        actionType: 'REQUEST',
        newDueDate: due2,
        reason: 'Need extra week',
      });
      expect(extReq.status).toBe(200);

      const sendPoll3 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${senderToken}`).send({
        username: uSender,
        userId: senderObj.id,
      });
      const extReqNotif = sendPoll3.body.notifications.find(
        (n: any) => n.transactionId === txId && n.type === 'DEBT_EXTENSION_REQUESTED'
      );
      expect(extReqNotif).toBeDefined();
      expect(extReqNotif.message).toBe(`أرسل لك @${uReceiver} طلب تمديد مهلة بمبلغ (100 USD) بانتظار موافقتك.`);

      const extAcc = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${senderToken}`).send({
        transactionId: txId,
        requestedBy: uSender,
        counterpartyUsername: uReceiver,
        actionType: 'ACCEPT',
      });
      expect(extAcc.status).toBe(200);

      const recvPoll3 = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
      });
      const extAccNotif = recvPoll3.body.notifications.find(
        (n: any) => n.transactionId === txId && n.type === 'DEBT_EXTENSION_ACCEPTED'
      );
      expect(extAccNotif).toBeDefined();
      expect(extAccNotif.title).toBe('✅ تم قبول طلب تمديد مهلة');
      expect(extAccNotif.message).toBe(`وافق @${uSender} على طلب تمديد مهلة بمبلغ (100 USD).`);
      expect(extAccNotif.message).not.toContain('وتم تطبيقه بنجاح');
    });

    test('editing pending tx updates txpend notification in place, resets read=false, and silently blocks 4th edit in 24h', async () => {
      const txId = `tx_pend_lim_${ts}`;

      await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uReceiver,
          transaction: {
            id: txId,
            contactName: `@${uReceiver}`,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });

      // Receiver marks the pending notification as read
      await request(app).post('/api/notifications/read').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
        notificationId: `txpend_${txId}`,
      });
      const pollBefore = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
      });
      const beforeItem = pollBefore.body.notifications.find((n: any) => n.id === `txpend_${txId}`);
      expect(beforeItem?.read).toBe(true);

      // Edits 1, 2, 3 succeed
      const amounts = [60, 70, 80];
      for (const amt of amounts) {
        const res = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${senderToken}`)
          .send({
            transactionId: txId,
            senderUsername: uSender,
            newAmount: amt,
            newCurrency: 'USD',
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      // Check receiver notification: still 1 notification, updated to 80 USD, and reset to read=false!
      const pollAfter = await request(app).post('/api/notifications/poll').set('Authorization', `Bearer ${receiverToken}`).send({
        username: uReceiver,
        userId: receiverObj.id,
      });
      const matching = pollAfter.body.notifications.filter((n: any) => n.id === `txpend_${txId}`);
      expect(matching.length).toBe(1);
      expect(matching[0].meta?.amount).toBe(80);
      expect(matching[0].read).toBe(false);
      expect(matching[0].message).toBe(
        `أرسل لك @${uSender} معاملة مالية جديدة بمبلغ (80 USD) بانتظار موافقتك.`
      );

      // 4th edit within 24h MUST be rejected with 400 pendingEditLimitReached
      const res4 = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          transactionId: txId,
          senderUsername: uSender,
          newAmount: 90,
          newCurrency: 'USD',
        });
      expect(res4.status).toBe(400);
      expect(res4.body.pendingEditLimitReached).toBe(true);
    });
  });

  describe('5. Client Rolling 24h Pending Edit Counter Helpers', () => {
    test('counts only edits inside rolling 24h window and computes remaining cooldown accurately', () => {
      const now = Date.now();
      const tx: Partial<Transaction> = {
        id: 'tx_roll',
        contactName: 'Test',
        signedAmount: -10,
        category: 'General',
        date: new Date(now).toISOString(),
        pendingEditTimestamps: [
          new Date(now - 26 * 3600 * 1000).toISOString(), // expired (>24h)
          new Date(now - 20 * 3600 * 1000).toISOString(), // active
          new Date(now - 2 * 3600 * 1000).toISOString(), // active
        ],
      };

      expect(getPendingEditCountInLast24Hours(tx as Transaction, now)).toBe(2);

      const txFull: Partial<Transaction> = {
        ...tx,
        pendingEditTimestamps: [
          ...(tx.pendingEditTimestamps || []),
          new Date(now - 10 * 60 * 1000).toISOString(),
        ],
      };
      expect(getPendingEditCountInLast24Hours(txFull as Transaction, now)).toBe(3);
      const waitAr = getTimeUntilNextPendingEditSlot(txFull as Transaction, true, now);
      expect(waitAr).toContain('ساعة');
    });

    test('mergeServerNotifications deduplicates client & server request notifications across differing IDs', () => {
      const accId = `acc_merge_dedup_${Date.now()}`;
      const extCopy = buildUnifiedRequestNotification({
        kind: 'EXTENSION',
        phase: 'ACCEPTED',
        actorUsername: 'sami',
        amount: 100,
        currency: 'USD',
        isArabic: true,
      });
      notificationService.addNotification(
        {
          id: 'local_ext_acc_1',
          type: 'DEBT_EXTENSION_ACCEPTED',
          title: extCopy.title,
          message: extCopy.message,
          transactionId: 'tx_shared_ext_1',
          meta: { amount: 100, currency: 'USD', requestKind: 'EXTENSION' },
        },
        accId
      );

      notificationService.mergeServerNotifications(
        [
          {
            id: 'ext_tx_shared_ext_1_ACCEPT_999',
            type: 'DEBT_EXTENSION_ACCEPTED',
            title: extCopy.title,
            message: extCopy.message,
            transactionId: 'tx_shared_ext_1',
            createdAt: new Date().toISOString(),
            read: false,
            meta: { amount: 100, currency: 'USD', requestKind: 'EXTENSION' },
          },
        ],
        accId
      );

      const list = notificationService.getNotifications(accId);
      expect(list.filter((n) => n.transactionId === 'tx_shared_ext_1').length).toBe(1);
    });
  });
});
