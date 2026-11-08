import { isSelfAccountName, isSelfUsername } from '../src/utils/debtMatching';
import { UserAccount } from '../src/types';

describe('Self Username Prevention & Transaction Compatibility Invariants (Offline & Online)', () => {
  const offlineAccount: UserAccount = {
    id: 'acc_offline_123',
    name: 'أحمد',
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: '2026-11-01T10:00:00Z',
    mode: 'OFFLINE',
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

  describe('1. Account Display Name is Permitted (Offline & Online)', () => {
    it('Allows contact name matching account display name (e.g. friend sharing first name)', () => {
      // User whose account name is "أحمد" CAN create a contact named "أحمد"
      expect(isSelfAccountName('أحمد', offlineAccount)).toBe(false);
      expect(isSelfAccountName('أحمد مصطفى', onlineAccount)).toBe(false);
      expect(isSelfUsername('John Doe', { name: 'John Doe', username: 'johndoe99' })).toBe(false);
    });

    it('Allows other contact names', () => {
      expect(isSelfAccountName('خالد', offlineAccount)).toBe(false);
      expect(isSelfAccountName('محمد', offlineAccount)).toBe(false);
      expect(isSelfAccountName('سارة', offlineAccount)).toBe(false);
      expect(isSelfAccountName('Ali', offlineAccount)).toBe(false);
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

  describe('4. Transaction Self-Check Logic Isolation', () => {
    it('Allows transaction when target contact name matches account display name', () => {
      const myUserClean = 'ahmad_dev';
      const myIdClean = 'usr_online_456';
      const myEmailClean = 'ahmad.dev@gmail.com';
      const targetUserClean = 'أحمد مصطفى'.replace(/^@+/, '').trim().toLowerCase();

      // Check whether targetUserClean is considered a self-transaction
      const isBlocked = Boolean(
        (myUserClean && targetUserClean === myUserClean) ||
        (myIdClean && targetUserClean === myIdClean) ||
        (myEmailClean && targetUserClean === myEmailClean) ||
        (myEmailClean && targetUserClean === myEmailClean.split('@')[0])
      );

      // Transactions with friend who shares the account display name must NOT be blocked!
      expect(isBlocked).toBe(false);
    });

    it('Correctly blocks transaction when target matches username or email', () => {
      const myUserClean = 'ahmad_dev';
      const myIdClean = 'usr_online_456';
      const myEmailClean = 'ahmad.dev@gmail.com';

      const checkSelf = (target: string) => {
        const clean = target.replace(/^@+/, '').trim().toLowerCase();
        return Boolean(
          (myUserClean && clean === myUserClean) ||
          (myIdClean && clean === myIdClean) ||
          (myEmailClean && clean === myEmailClean) ||
          (myEmailClean && clean === myEmailClean.split('@')[0])
        );
      };

      expect(checkSelf('ahmad_dev')).toBe(true);
      expect(checkSelf('@ahmad_dev')).toBe(true);
      expect(checkSelf('AHMAD_DEV')).toBe(true);
      expect(checkSelf('ahmad.dev@gmail.com')).toBe(true);
      expect(checkSelf('usr_online_456')).toBe(true);
      expect(checkSelf('khalid')).toBe(false);
    });
  });
});
