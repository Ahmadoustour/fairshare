import request from 'supertest';
import { app } from '../api/index.ts';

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
});
