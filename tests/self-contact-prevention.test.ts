import request from 'supertest';
import { app } from '../api/index.ts';
import { isSelfAccountName, isSelfUsername } from '../src/utils/debtMatching';
import { UserAccount } from '../src/types';

describe('Self Username Prevention & Transaction Compatibility Invariants (Online)', () => {
  const localAccount: UserAccount = {
    id: 'acc_local_123',
    name: 'أحمد',
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: '2026-11-01T10:00:00Z',
    mode: 'ONLINE',
    isCurrent: true,
  };

  const onlineAccount: UserAccount = {
    id: 'usr_online_456',
    name: 'أحمد مصطفى',
    username: 'ahmad_dev',
    email: 'ahmad.dev@gmail.com',
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: '2026-11-01T10:00:00Z',
    mode: 'ONLINE',
    isCurrent: true,
    emailVerified: true,
  };

  describe('1. Account Display Name is Permitted', () => {
    it('Allows contact name matching account display name (e.g. friend sharing first name)', () => {
      // User whose account name is "أحمد" CAN create a contact named "أحمد"
      expect(isSelfAccountName('أحمد', localAccount)).toBe(false);
      expect(isSelfAccountName('أحمد مصطفى', onlineAccount)).toBe(false);
      expect(isSelfUsername('John Doe', { name: 'John Doe', username: 'johndoe99' })).toBe(false);
    });

    it('Allows other contact names', () => {
      expect(isSelfAccountName('خالد', localAccount)).toBe(false);
      expect(isSelfAccountName('محمد', localAccount)).toBe(false);
      expect(isSelfAccountName('سارة', localAccount)).toBe(false);
      expect(isSelfAccountName('Ali', localAccount)).toBe(false);
    });
  });

  describe('2. Username / Email / ID Shield is Strictly Enforced', () => {
    it('Blocks contact name matching online username (with and without @, case-insensitive)', () => {
      expect(isSelfAccountName('ahmad_dev', onlineAccount)).toBe(true);
      expect(isSelfAccountName('@ahmad_dev', onlineAccount)).toBe(true);
      expect(isSelfAccountName('AHMAD_DEV', onlineAccount)).toBe(true);
    });

    it('Blocks contact name matching online email and email prefix', () => {
      expect(isSelfAccountName('ahmad.dev@gmail.com', onlineAccount)).toBe(true);
      expect(isSelfAccountName('ahmad.dev', onlineAccount)).toBe(true);
      expect(isSelfAccountName('@ahmad.dev', onlineAccount)).toBe(true);
    });

    it('Blocks contact name matching online user ID', () => {
      expect(isSelfAccountName('usr_online_456', onlineAccount)).toBe(true);
      expect(isSelfAccountName('USR_ONLINE_456', onlineAccount)).toBe(true);
    });

    it('Allows unrelated contact names in online mode', () => {
      expect(isSelfAccountName('khalid_tech', onlineAccount)).toBe(false);
      expect(isSelfAccountName('خالد مصطفى', onlineAccount)).toBe(false);
      expect(isSelfAccountName('dev_ahmad', onlineAccount)).toBe(false);
    });
  });

  describe('3. Combined AuthUser and ActiveAccount Multi-Source Protection', () => {
    it('Protects when activeAccount and authUser have complementary username fields', () => {
      const active = { id: 'acc_active_1', name: 'أحمد التاجر', mode: 'ONLINE' as const };
      const auth = { id: 'usr_server_99', username: 'trader_ahmed', email: 'trader@company.com' };

      // Display name is permitted
      expect(isSelfAccountName('أحمد التاجر', active, auth)).toBe(false);

      // Username / email / id are blocked
      expect(isSelfAccountName('trader_ahmed', active, auth)).toBe(true);
      expect(isSelfAccountName('@trader_ahmed', active, auth)).toBe(true);
      expect(isSelfAccountName('trader@company.com', active, auth)).toBe(true);
      expect(isSelfAccountName('trader', active, auth)).toBe(true);
      expect(isSelfAccountName('usr_server_99', active, auth)).toBe(true);
      expect(isSelfAccountName('عميل جديد', active, auth)).toBe(false);
    });
  });

  describe('4. Transaction Self-Check Logic & Backend Enforcement', () => {
    it('Allows transaction with a friend who shares account display name, via production validator and API', async () => {
      const ts = Date.now();
      const callerU = `ahmad_dev_${ts}`;
      const peerU = `peer_ahmad_${ts}`;

      // Production helper allows display name match when username differs
      expect(
        isSelfUsername('أحمد مصطفى', {
          name: 'أحمد مصطفى',
          username: callerU,
          id: `usr_${ts}`,
          email: 'ahmad.dev@gmail.com',
        })
      ).toBe(false);
      expect(isSelfAccountName('أحمد مصطفى', onlineAccount)).toBe(false);

      const regCaller = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'أحمد مصطفى',
        username: callerU,
        email: `${callerU}@example.com`,
        password: 'Password123!',
      });
      const regPeer = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'أحمد مصطفى',
        username: peerU,
        email: `${peerU}@example.com`,
        password: 'Password123!',
      });
      expect(regCaller.status).toBe(201);
      expect(regPeer.status).toBe(201);

      const tokCaller = regCaller.body.token as string;
      const tokPeer = regPeer.body.token as string;

      for (const [u, tok] of [[regCaller.body.user, tokCaller], [regPeer.body.user, tokPeer]] as const) {
        const otp = await request(app)
          .post('/api/auth/send-verify-email-otp')
          .set('Authorization', `Bearer ${tok}`)
          .set('x-bypass-cooldown', 'true')
          .send({ userId: u.id, email: u.email, username: u.username });
        await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${tok}`)
          .send({ userId: u.id, email: u.email, otp: otp.body.code });
      }
      await request(app).post('/api/friends/request').set('Authorization', `Bearer ${tokCaller}`).send({
        senderUsername: callerU,
        targetUsername: peerU,
      });
      const reqList = await request(app)
        .get(`/api/friends/requests?username=${peerU}`)
        .set('Authorization', `Bearer ${tokPeer}`);
      const freqId = reqList.body?.incoming?.[0]?.id;
      expect(freqId).toBeTruthy();
      await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokPeer}`).send({
        requestId: freqId,
        responderUsername: peerU,
        action: 'ACCEPT',
      });

      const seedRes = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${tokCaller}`)
        .send({
          userId: regCaller.body.user.id,
          walletCash: 100,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });
      expect(seedRes.status).toBe(200);

      const okRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokCaller}`).send({
        senderUserId: regCaller.body.user.id,
        senderUsername: callerU,
        senderName: 'أحمد مصطفى',
        targetUsername: peerU,
        transaction: {
          id: `tx_ok_${ts}`,
          contactName: 'أحمد مصطفى',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(okRes.status).toBe(200);
      expect(okRes.body.success).toBe(true);
    });

    it('Correctly blocks self-transactions matching username, @username, email, or userId in production helper and backend API', async () => {
      const ts = Date.now();
      const callerU = `self_blk_${ts}`;
      const regCaller = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'Self Block Tester',
        username: callerU,
        email: `${callerU}@example.com`,
        password: 'Password123!',
      });
      expect(regCaller.status).toBe(201);
      const uid = regCaller.body.user.id;
      const tokCaller = regCaller.body.token as string;
      const selfProfile = {
        name: 'Self Block Tester',
        username: callerU,
        id: uid,
        email: `${callerU}@example.com`,
      };

      // Production validator checks
      expect(isSelfUsername(callerU, selfProfile)).toBe(true);
      expect(isSelfUsername(`@${callerU.toUpperCase()}`, selfProfile)).toBe(true);
      expect(isSelfUsername(`${callerU}@example.com`, selfProfile)).toBe(true);
      expect(isSelfUsername(uid, selfProfile)).toBe(true);
      expect(isSelfUsername(`other_${ts}`, selfProfile)).toBe(false);

      // Real backend /api/transactions/create-online self-lending shield
      for (const selfTarget of [callerU, `@${callerU}`, callerU.toUpperCase()]) {
        const res = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokCaller}`).send({
          senderUserId: uid,
          senderUsername: callerU,
          senderName: 'Self Block Tester',
          targetUsername: selfTarget,
          transaction: {
            id: `tx_self_${ts}_${Math.random()}`,
            contactName: `@${callerU}`,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(res.status).toBe(400);
        expect(res.body.selfLendingBlocked).toBe(true);
      }
    });
  });
});
