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

  const tokensByUsername = new Map<string, string>();
  const authFor = (username: string) => `Bearer ${tokensByUsername.get(username.toLowerCase()) || ''}`;

  const registerUser = async (username: string, name: string, verified: boolean) => {
    const email = `${username}@example.com`;
    const reg = await request(app).post('/api/auth/register-init').send({
      username,
      email,
      password: 'Password123!',
      name,
    });
    expect([200, 201]).toContain(reg.status);
    const user = reg.body.user;
    const token = reg.body.token as string;
    if (token) tokensByUsername.set(username.toLowerCase(), token);
    if (verified && user?.id) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({
          email,
          userId: user.id,
        });
      const code = otpRes.body?.code;
      expect(code).toBeTruthy();
      const conf = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${token}`)
        .send({
          userId: user.id,
          email,
          otp: code,
        });
      expect(conf.status).toBe(200);
    }
    return user;
  };

  beforeAll(async () => {
    await request(app).post('/api/test/reset');

    // Register & verify User 1 and User 2 cleanly
    await registerUser(testUser1, 'User One', true);
    await registerUser(testUser2, 'User Two', true);
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset');
  });

  test('1. Self-request prevention: sending friend request to oneself returns 400', async () => {
    const res = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(testUser1))
      .send({
        senderUsername: testUser1,
        targetUsername: testUser1,
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('2. Anti-enumeration honeypot: sending to non-existent user returns uniform 200 OK without leaking existence', async () => {
    const fakeUser = `ghost_user_${Date.now()}`;
    const res = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(testUser1))
      .send({
        senderUsername: testUser1,
        targetUsername: fakeUser,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.request).toBeDefined();
    expect(res.body.fakeSuccess).toBeUndefined();
  });

  test('3. Ghost counter & ban penalty: 5 fake username attempts trigger 24h ban (HTTP 429)', async () => {
    const spammer = `spm_${String(Date.now()).slice(-10)}`;
    await registerUser(spammer, 'Spammer User', true);

    // Send 4 fake requests
    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', authFor(spammer))
        .send({
          senderUsername: spammer,
          targetUsername: `phantom_${i}_${Date.now()}`,
        });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.fakeSuccess).toBeUndefined();
    }

    // 5th fake request triggers ban
    const fifthRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(spammer))
      .send({
        senderUsername: spammer,
        targetUsername: `phantom_5_${Date.now()}`,
      });
    expect(fifthRes.status).toBe(200);
    expect(fifthRes.body.success).toBe(true);
    expect(fifthRes.body.fakeSuccess).toBeUndefined();

    // 6th request is blocked with HTTP 429
    const blockedRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(spammer))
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
      .set('Authorization', authFor(testUser1))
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
      .set('Authorization', authFor(testUser2))
      .send();

    expect(incomingRes.status).toBe(200);
    expect(incomingRes.body.incoming.length).toBeGreaterThanOrEqual(1);
    const reqItem = incomingRes.body.incoming.find((r: any) => r.senderUsername === testUser1);
    expect(reqItem).toBeDefined();

    // Prevent duplicate pending request
    const duplicateRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(testUser1))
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
      .set('Authorization', authFor(testUser2))
      .send();

    const reqItem = incomingRes.body.incoming.find((r: any) => r.senderUsername === testUser1);
    expect(reqItem).toBeDefined();

    const acceptRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', authFor(testUser2))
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
      .set('Authorization', authFor(testUser2))
      .send();
    expect(incomingAfter.body.incoming.find((r: any) => r.id === reqItem.id)).toBeUndefined();
  });

  test('6. Daily Quota: Enforces 30 daily requests limit', async () => {
    const quotaUser = `quota_user_${Date.now()}`;
    await registerUser(quotaUser, 'Quota User', true);
    const targetBase = `t_${Date.now()}`;

    // Register and verify target users
    for (let i = 1; i <= 31; i++) {
      await registerUser(`${targetBase}_${i}`, `Target ${i}`, true);
    }

    // Send 30 valid requests
    for (let i = 1; i <= 30; i++) {
      const res = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', authFor(quotaUser))
        .send({
          senderUsername: quotaUser,
          targetUsername: `${targetBase}_${i}`,
        });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    }

    // 31st request must exceed daily quota and return HTTP 429
    const exceededRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(quotaUser))
      .send({
        senderUsername: quotaUser,
        targetUsername: `${targetBase}_31`,
      });

    expect(exceededRes.status).toBe(429);
    expect(exceededRes.body.dailyQuotaExceeded).toBe(true);
  });

  test('7. Incoming Friend Request pushes persistent server notification ("قام أحد بطلب صداقتك") and persists until explicit user deletion', async () => {
    const suffix = String(Date.now()).slice(-8);
    const sender = `nfsnd_${suffix}`;
    const receiver = `nfrcv_${suffix}`;

    await registerUser(sender, 'Sender User', true);
    await registerUser(receiver, 'Receiver User', true);

    const sendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(sender))
      .send({
        senderUsername: sender,
        targetUsername: receiver,
      });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);

    // Recipient fetches persistent server notifications
    const notifRes = await request(app).get(`/api/notifications?username=${receiver}`).set('Authorization', authFor(receiver));
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.success).toBe(true);
    const friendNotif = notifRes.body.notifications.find(
      (n: any) => n.type === 'FRIEND_REQUEST_RECEIVED' && n.meta?.counterUsername === sender
    );
    expect(friendNotif).toBeDefined();
    expect(friendNotif.title).toBe('قام أحد بطلب صداقتك');

    // Marking as read does NOT delete the notification
    await request(app).post('/api/notifications/read').set('Authorization', authFor(receiver)).send({
      username: receiver,
      notificationId: friendNotif.id,
    });
    const afterReadRes = await request(app).get(`/api/notifications?username=${receiver}`).set('Authorization', authFor(receiver));
    expect(afterReadRes.body.notifications.some((n: any) => n.id === friendNotif.id)).toBe(true);

    // Explicit deletion removes it from the server permanently
    const delRes = await request(app).post('/api/notifications/delete').set('Authorization', authFor(receiver)).send({
      username: receiver,
      notificationId: friendNotif.id,
    });
    expect(delRes.status).toBe(200);
    const afterDelRes = await request(app).get(`/api/notifications?username=${receiver}`).set('Authorization', authFor(receiver));
    expect(afterDelRes.body.notifications.some((n: any) => n.id === friendNotif.id)).toBe(false);
  });

  test('8. Self-transactions are strictly rejected with HTTP 400', async () => {
    const selfRes = await request(app).post('/api/transactions/create-online').set('Authorization', authFor(testUser1)).send({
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
    const res = await request(app).get(`/api/friends/requests?username=${testUser2}`).set('Authorization', authFor(testUser2));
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
    const belowMinRes = await request(app).post('/api/transactions/create-online').set('Authorization', authFor(testUser1)).send({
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
    const unverifiedSender = `unv_s11_${Date.now()}`;
    await registerUser(unverifiedSender, 'Unverified Sender 11', false);

    const res = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(unverifiedSender))
      .send({
        senderUsername: unverifiedSender,
        targetUsername: testUser2,
      });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.unverified).toBe(true);
    expect(res.body.error).toContain('توثيق حسابك');
  });

  test('12. Sending a friend request to an unverified recipient hides verification state (anti-enumeration 200) and never delivers request', async () => {
    const verifiedSender = `ver_sender_${Date.now()}`;
    const regUser = await registerUser(verifiedSender, 'Verified Sender', true);
    const unverifiedTarget = `unv_t12_${Date.now()}`;
    await registerUser(unverifiedTarget, 'Unverified Target 12', false);

    // Attempt sending to unverified recipient
    const res = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(verifiedSender))
      .send({
        senderUsername: verifiedSender,
        senderUserId: regUser.id,
        targetUsername: unverifiedTarget,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.targetUnverified).toBeUndefined();
    expect(res.body.request).toBeDefined();

    const targetReqs = await request(app)
      .get(`/api/friends/requests?username=${unverifiedTarget}`)
      .set('Authorization', authFor(unverifiedTarget));
    expect(targetReqs.status).toBe(200);
    expect(targetReqs.body.incoming).toEqual([]);
  });

  test('13. Unverified user requesting friend requests list receives unverified notice and empty list', async () => {
    const unverifiedUser = `unv_u13_${Date.now()}`;
    await registerUser(unverifiedUser, 'Unverified 13', false);

    const res = await request(app)
      .get(`/api/friends/requests?username=${unverifiedUser}`)
      .set('Authorization', authFor(unverifiedUser));

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.unverified).toBe(true);
    expect(res.body.incoming).toEqual([]);
    expect(res.body.friends).toEqual([]);
  });

  test('14. Unverified user cannot accept a friend request (HTTP 403 unverified)', async () => {
    const verifiedSender = `fr_ver14_${Date.now()}`;
    await registerUser(verifiedSender, 'Verified Sender 14', true);
    const recVerified = `fr_rcv14_${Date.now()}`;
    await registerUser(recVerified, 'Recipient 14', true);

    const sendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(verifiedSender))
      .send({
        senderUsername: verifiedSender,
        targetUsername: recVerified,
      });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);

    const requestsRes = await request(app)
      .get(`/api/friends/requests?username=${recVerified}`)
      .set('Authorization', authFor(recVerified));
    const reqItem = (requestsRes.body?.incoming || []).find(
      (r: any) => String(r.senderUsername || '').toLowerCase() === verifiedSender
    );
    expect(reqItem).toBeDefined();

    // Mark the actual target recipient unverified so ACCEPT hits the responder email-verification guard
    const unverifyRes = await request(app).post('/api/test/backdate-user').send({
      username: recVerified,
      daysAgo: 0,
    });
    expect(unverifyRes.status).toBe(200);

    const res = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', authFor(recVerified))
      .send({
        requestId: reqItem.id,
        action: 'ACCEPT',
        username: recVerified,
        lang: 'ar',
      });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.unverified).toBe(true);
    expect(res.body.error).toMatch(/توثيق حسابك|verifying your account/i);
  });

  test('15. Sender cannot cancel a pending friend request (HTTP 403), recipient only ACCEPT/REJECT, and UI has no cancel button', async () => {
    const sender15 = `fr_snd15_${Date.now()}`;
    const target15 = `fr_tgt15_${Date.now()}`;
    await registerUser(sender15, 'Sender 15', true);
    await registerUser(target15, 'Target 15', true);

    const sendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', authFor(sender15))
      .send({
        senderUsername: sender15,
        targetUsername: target15,
      });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);
    const reqId = sendRes.body.request?.id;
    expect(reqId).toBeDefined();

    // Sender attempting CANCEL must be rejected with 403
    const senderCancelRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', authFor(sender15))
      .send({
        requestId: reqId,
        action: 'CANCEL',
        username: sender15,
        lang: 'ar',
      });
    expect(senderCancelRes.status).toBe(403);
    expect(senderCancelRes.body.success).toBe(false);

    // Recipient attempting invalid action CANCEL must be rejected with 400
    const targetCancelRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', authFor(target15))
      .send({
        requestId: reqId,
        action: 'CANCEL',
        username: target15,
        lang: 'ar',
      });
    expect(targetCancelRes.status).toBe(400);
    expect(targetCancelRes.body.success).toBe(false);

    // Pending request remains intact in target's incoming list
    const incomingAfter = await request(app)
      .get(`/api/friends/requests?username=${target15}`)
      .set('Authorization', authFor(target15));
    expect(incomingAfter.status).toBe(200);
    expect((incomingAfter.body.incoming || []).some((r: any) => r.id === reqId && r.status === 'PENDING')).toBe(true);

    // UI FriendRequestsModal never renders outgoing cancel buttons
    const htmlAr = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'ar',
        currentUsername: sender15,
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(htmlAr).not.toContain('إلغاء الطلب');
    const htmlEn = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'en',
        currentUsername: sender15,
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(htmlEn).not.toContain('Cancel Request');
  });
});
