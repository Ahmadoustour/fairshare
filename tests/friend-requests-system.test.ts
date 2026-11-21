import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index.ts';
import { FriendRequestsModal } from '../src/components/FriendRequestsModal';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

describe('Friend Requests & Social Security Invariants Suite', () => {
  const ts = Date.now();
  const testUser1 = `ufr1_${ts}`;
  const testUser2 = `ufr2_${ts}`;

  beforeAll(async () => {
    await request(app).post('/api/test/reset');

    // Register User 1 using register-init
    await request(app).post('/api/auth/register-init').send({
      username: testUser1,
      email: `${testUser1}@example.com`,
      password: 'Password123!',
      name: 'User One',
    });

    // Register User 2 using register-init
    await request(app).post('/api/auth/register-init').send({
      username: testUser2,
      email: `${testUser2}@example.com`,
      password: 'Password123!',
      name: 'User Two',
    });
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset');
  });

  test('1. Self-request prevention: sending friend request to oneself returns 400', async () => {
    const res = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: testUser1,
        targetUsername: testUser1,
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('2. Anti-enumeration honeypot: sending to non-existent user returns fake 200 OK without leaking existence', async () => {
    const fakeUser = `ghost_user_${Date.now()}`;
    const res = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: testUser1,
        targetUsername: fakeUser,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.fakeSuccess).toBe(true);
  });

  test('3. Ghost counter & ban penalty: 5 fake username attempts trigger 24h ban (HTTP 429)', async () => {
    const spammer = `spammer_user_${Date.now()}`;

    // Send 4 fake requests
    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post('/api/friends/send-request')
        .send({
          senderUsername: spammer,
          targetUsername: `phantom_${i}_${Date.now()}`,
        });
      expect(res.status).toBe(200);
      expect(res.body.fakeSuccess).toBe(true);
    }

    // 5th fake request triggers ban
    const fifthRes = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: spammer,
        targetUsername: `phantom_5_${Date.now()}`,
      });
    expect(fifthRes.status).toBe(200);
    expect(fifthRes.body.fakeSuccess).toBe(true);

    // 6th request is blocked with HTTP 429
    const blockedRes = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: spammer,
        targetUsername: testUser2,
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.success).toBe(false);
    expect(blockedRes.body.isBanned).toBe(true);
    expect(blockedRes.body.bannedRemainingMinutes).toBeGreaterThan(0);
  });

  test('4. Legitimate Friend Request Lifecycle: User 1 sends to User 2 with 48h TTL', async () => {
    const res = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: testUser1,
        senderName: 'User One',
        targetUsername: testUser2,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.request).toBeDefined();
    expect(res.body.request.status).toBe('PENDING');

    // Verify 48h expiration timestamp is ~48 hours in the future
    const createdTime = new Date(res.body.request.createdAt).getTime();
    const expireTime = new Date(res.body.request.expiresAt).getTime();
    const diffHours = (expireTime - createdTime) / (1000 * 60 * 60);
    expect(Math.round(diffHours)).toBe(48);

    // Fetch incoming requests for User 2
    const incomingRes = await request(app)
      .get(`/api/friends/requests?username=${testUser2}`)
      .send();

    expect(incomingRes.status).toBe(200);
    expect(incomingRes.body.incoming.length).toBeGreaterThanOrEqual(1);
    const reqItem = incomingRes.body.incoming.find((r: any) => r.senderUsername === testUser1);
    expect(reqItem).toBeDefined();

    // Prevent duplicate pending request
    const duplicateRes = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: testUser1,
        targetUsername: testUser2,
      });

    expect(duplicateRes.status).toBe(409);
    expect(duplicateRes.body.duplicatePending).toBe(true);
  });

  test('5. Acceptance creates mutual verified friendship', async () => {
    const incomingRes = await request(app)
      .get(`/api/friends/requests?username=${testUser2}`)
      .send();

    const reqItem = incomingRes.body.incoming.find((r: any) => r.senderUsername === testUser1);
    expect(reqItem).toBeDefined();

    const acceptRes = await request(app)
      .post('/api/friends/respond')
      .send({
        requestId: reqItem.id,
        action: 'ACCEPT',
        username: testUser2,
      });

    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.success).toBe(true);
    expect(acceptRes.body.action).toBe('ACCEPTED');
    expect(acceptRes.body.friendContact).toBeDefined();
    expect(acceptRes.body.friendContact.username).toBe(testUser1);

    // After acceptance, pending request is cleared from incoming
    const incomingAfter = await request(app)
      .get(`/api/friends/requests?username=${testUser2}`)
      .send();
    expect(incomingAfter.body.incoming.find((r: any) => r.id === reqItem.id)).toBeUndefined();
  });

  test('6. Daily Quota: Enforces 15 daily requests limit', async () => {
    const quotaUser = `quota_user_${Date.now()}`;
    const targetBase = `t_${Date.now()}`;

    // Register target users
    for (let i = 1; i <= 16; i++) {
      await request(app).post('/api/auth/register-init').send({
        username: `${targetBase}_${i}`,
        email: `${targetBase}_${i}@example.com`,
        password: 'Password123!',
        name: `Target ${i}`,
      });
    }

    // Send 15 valid requests
    for (let i = 1; i <= 15; i++) {
      const res = await request(app)
        .post('/api/friends/send-request')
        .send({
          senderUsername: quotaUser,
          targetUsername: `${targetBase}_${i}`,
        });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    }

    // 16th request must exceed daily quota and return HTTP 429
    const exceededRes = await request(app)
      .post('/api/friends/send-request')
      .send({
        senderUsername: quotaUser,
        targetUsername: `${targetBase}_16`,
      });

    expect(exceededRes.status).toBe(429);
    expect(exceededRes.body.dailyQuotaExceeded).toBe(true);
  });

  test('7. Incoming Friend Request pushes persistent server notification ("قام أحد بطلب صداقتك") and persists until explicit user deletion', async () => {
    const suffix = String(Date.now()).slice(-8);
    const sender = `nfsnd_${suffix}`;
    const receiver = `nfrcv_${suffix}`;

    const reg1 = await request(app).post('/api/auth/register-init').send({
      username: sender,
      email: `${sender}@example.com`,
      password: 'Password123!',
      name: 'Sender User',
    });
    const reg2 = await request(app).post('/api/auth/register-init').send({
      username: receiver,
      email: `${receiver}@example.com`,
      password: 'Password123!',
      name: 'Receiver User',
    });
    expect([200, 201]).toContain(reg1.status);
    expect([200, 201]).toContain(reg2.status);

    const sendRes = await request(app).post('/api/friends/send-request').send({
      senderUsername: sender,
      targetUsername: receiver,
    });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);

    // Recipient fetches persistent server notifications
    const notifRes = await request(app).get(`/api/notifications?username=${receiver}`);
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.success).toBe(true);
    const friendNotif = notifRes.body.notifications.find(
      (n: any) => n.type === 'FRIEND_REQUEST_RECEIVED' && n.meta?.counterUsername === sender
    );
    expect(friendNotif).toBeDefined();
    expect(friendNotif.title).toBe('قام أحد بطلب صداقتك');

    // Marking as read does NOT delete the notification
    await request(app).post('/api/notifications/read').send({
      username: receiver,
      notificationId: friendNotif.id,
    });
    const afterReadRes = await request(app).get(`/api/notifications?username=${receiver}`);
    expect(afterReadRes.body.notifications.some((n: any) => n.id === friendNotif.id)).toBe(true);

    // Explicit deletion removes it from the server permanently
    const delRes = await request(app).post('/api/notifications/delete').send({
      username: receiver,
      notificationId: friendNotif.id,
    });
    expect(delRes.status).toBe(200);
    const afterDelRes = await request(app).get(`/api/notifications?username=${receiver}`);
    expect(afterDelRes.body.notifications.some((n: any) => n.id === friendNotif.id)).toBe(false);
  });

  test('8. Self-transactions are strictly rejected with HTTP 400', async () => {
    const selfRes = await request(app).post('/api/transactions/create-online').send({
      senderUsername: testUser1,
      targetUsername: testUser1,
      transaction: {
        id: `tx-self-${Date.now()}`,
        contactName: `@${testUser1}`,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        settled: false,
        flowType: 'YOU_PAID_THEM',
      },
    });
    expect(selfRes.status).toBe(400);
    expect(selfRes.body.success).toBe(false);
  });

  test('9. Sent tab elimination invariant: FriendRequestsModal strictly exposes only Incoming & Send tabs (no Sent tab)', async () => {
    const res = await request(app).get(`/api/friends/requests?username=${testUser2}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.incoming)).toBe(true);
    expect(Array.isArray(res.body.friends)).toBe(true);

    // Render real FriendRequestsModal component in AR and EN to prove Sent tab does not exist in UI
    const htmlAr = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'ar',
        currentUsername: testUser2,
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(htmlAr).toContain('الواردة');
    expect(htmlAr).toContain('إرسال طلب');
    expect(htmlAr).not.toContain('المرسلة');

    const htmlEn = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'en',
        currentUsername: testUser2,
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(htmlEn).toContain('Incoming');
    expect(htmlEn).toContain('Send Request');
    expect(htmlEn).not.toContain('Sent Requests');
  });

  test('10. Friend peer transactions strictly enforce minimum 0.05 limit (< 0.05 rejected)', async () => {
    const belowMinRes = await request(app).post('/api/transactions/create-online').send({
      senderUsername: testUser1,
      targetUsername: testUser2,
      transaction: {
        id: `tx-min-${Date.now()}`,
        contactName: `@${testUser2}`,
        signedAmount: -0.04,
        originalAmount: 0.04,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
      },
    });
    expect(belowMinRes.status).toBe(400);
    expect(belowMinRes.body.success).toBe(false);
  });

  test('11. Unverified sender cannot send a friend request (HTTP 403 unverified)', async () => {
    const res = await request(app)
      .post('/api/friends/send-request')
      .set('x-strip-test-privileges', 'true')
      .send({
        senderUsername: testUser1,
        targetUsername: testUser2,
      });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.unverified).toBe(true);
    expect(res.body.error).toContain('توثيق حسابك');
  });

  test('12. Cannot send a friend request to an unverified recipient (HTTP 400 targetUnverified)', async () => {
    // Register verified sender
    const verifiedSender = `ver_sender_${Date.now()}`;
    const regRes = await request(app).post('/api/auth/register-init').send({
      username: verifiedSender,
      email: `${verifiedSender}@example.com`,
      password: 'Password123!',
      name: 'Verified Sender',
    });
    expect([200, 201]).toContain(regRes.status);

    // Send OTP and verify sender's email
    const otpRes = await request(app).post('/api/auth/send-verification-otp').send({
      email: `${verifiedSender}@example.com`,
      userId: regRes.body.user.id,
    });
    const otpCode = otpRes.body?.code;
    if (otpCode) {
      await request(app).post('/api/auth/confirm-verify-email-otp').send({
        userId: regRes.body.user.id,
        email: `${verifiedSender}@example.com`,
        otp: otpCode,
      });
    }

    // Attempt sending to unverified testUser2
    const res = await request(app)
      .post('/api/friends/send-request')
      .set('x-strip-test-privileges', 'true')
      .send({
        senderUsername: verifiedSender,
        senderUserId: regRes.body.user.id,
        targetUsername: testUser2,
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.targetUnverified).toBe(true);
    expect(res.body.error).toContain('غير موثق بعد');
  });

  test('13. Unverified user requesting friend requests list receives unverified notice and empty list', async () => {
    const res = await request(app)
      .get(`/api/friends/requests?username=${testUser1}`)
      .set('x-strip-test-privileges', 'true');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.unverified).toBe(true);
    expect(res.body.incoming).toEqual([]);
    expect(res.body.friends).toEqual([]);
  });

  test('14. Unverified user cannot accept a friend request (HTTP 403 unverified)', async () => {
    const senderUnv = `fr_snd14_${Date.now()}`;
    await request(app).post('/api/auth/register-init').send({
      username: senderUnv,
      email: `${senderUnv}@example.com`,
      password: 'Password123!',
      name: 'Sender 14',
    });
    const sendRes = await request(app).post('/api/friends/send-request').send({
      senderUsername: senderUnv,
      targetUsername: testUser2,
    });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);

    const requestsRes = await request(app).get(`/api/friends/requests?username=${testUser2}`);
    const reqItem = (requestsRes.body?.incoming || []).find(
      (r: any) => String(r.senderUsername || '').toLowerCase() === senderUnv
    );
    expect(reqItem).toBeDefined();

    const res = await request(app)
      .post('/api/friends/respond')
      .set('x-strip-test-privileges', 'true')
      .send({
        requestId: reqItem.id,
        action: 'ACCEPT',
        username: testUser2,
        lang: 'ar',
      });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.unverified).toBe(true);
    expect(res.body.error).toMatch(/توثيق حسابك|verifying your account/i);
  });
});

