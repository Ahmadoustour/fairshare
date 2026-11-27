import request from 'supertest';
import { app } from '../api/index.ts';
import {
  isFriendContact,
  isLocalContact,
  deduplicateContactsForCategory,
  filterContactsForTab,
  resolveCategoryAfterContactCreation,
} from '../src/utils/debtMatching.ts';
import { Contact } from '../src/types/index.ts';

describe('Contact Creation -> Contacts Section Isolation (Zero Leakage into Friends)', () => {
  const ts = Date.now();

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  test('1. Creating a local contact via backup + accepting a friend with the SAME name keeps both isolated in CONTACTS vs FRIENDS', async () => {
    const ownerUsername = `ciso_owner_${ts}`;
    const peerUsername = `ali_${ts}`;

    const regOwner = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Owner User',
        username: ownerUsername,
        email: `${ownerUsername}@gmail.com`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regOwner.status);

    const regPeer = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Peer Ali',
        username: peerUsername,
        email: `${peerUsername}@gmail.com`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regOwner.status);
    expect([200, 201]).toContain(regPeer.status);

    const ownerId = regOwner.body.user.id;
    const peerId = regPeer.body.user.id;
    const ownerTok = regOwner.body.token as string;
    const peerTok = regPeer.body.token as string;
    for (const [uid, em, tok] of [[ownerId, `${ownerUsername}@gmail.com`, ownerTok], [peerId, `${peerUsername}@gmail.com`, peerTok]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }
    const localContact: Contact = {
      id: `c-online-local-iso-${ts}`,
      name: peerUsername,
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
    };

    expect(resolveCategoryAfterContactCreation(localContact)).toBe('CONTACTS');
    expect(isLocalContact(localContact)).toBe(true);
    expect(isFriendContact(localContact)).toBe(false);

    // 1. Backup newly created local contact to server
    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${ownerTok}`)
      .send({
        userId: ownerId,
        accountId: ownerId,
        mode: 'ONLINE',
        contacts: [localContact],
        transactions: [],
      });
    expect(backupRes.status).toBe(200);

    // 2. Peer becomes a verified friend (ACCEPT)
    const frRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${peerTok}`)
      .send({
        senderUsername: peerUsername,
        targetUsername: ownerUsername,
      });
    expect([200, 201]).toContain(frRes.status);

    const listRes = await request(app).get(`/api/friends/requests?username=${ownerUsername}`).set('Authorization', `Bearer ${ownerTok}`);
    const reqId = listRes.body?.incoming?.[0]?.id;
    expect(reqId).toBeDefined();

    const acceptRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${ownerTok}`)
      .send({
        requestId: reqId,
        username: ownerUsername,
        action: 'ACCEPT',
      });
    expect(acceptRes.status).toBe(200);

    // 3. Restore ledger: local contact MUST STILL be a local contact, and verified friend MUST be separate
    const restoreRes = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${ownerTok}`)
      .send({ userId: ownerId, accountId: ownerId, mode: 'ONLINE' });
    expect(restoreRes.status).toBe(200);

    const restoredContacts: Contact[] = restoreRes.body.contacts || [];
    const restoredLocal = restoredContacts.find((c) => c.id === localContact.id);
    const restoredFriend = restoredContacts.find((c) => c.isFriend === true && c.username === peerUsername);

    expect(restoredLocal).toBeDefined();
    expect(restoredLocal!.isOnlineLocal).toBe(true);
    expect(restoredLocal!.isFriend).toBe(false);
    expect(isLocalContact(restoredLocal!)).toBe(true);
    expect(isFriendContact(restoredLocal!)).toBe(false);

    expect(restoredFriend).toBeDefined();
    expect(restoredFriend!.id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(isFriendContact(restoredFriend!)).toBe(true);
    expect(isLocalContact(restoredFriend!)).toBe(false);

    const deduped = deduplicateContactsForCategory(restoredContacts, [], ownerUsername);
    expect(filterContactsForTab(deduped, 'CONTACTS').map((c) => c.id)).toEqual([localContact.id]);
    expect(filterContactsForTab(deduped, 'FRIENDS').map((c) => c.id)).toEqual([restoredFriend!.id]);
  });

  test('2. Receiving an online tx or backup-merge from a sender sharing a local contact name NEVER converts local contact into a friend', async () => {
    const targetUsername = `ciso_tgt_${ts}`;
    const senderUsername = `omar_${ts}`;

    const regTarget = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Target User',
        username: targetUsername,
        email: `${targetUsername}@gmail.com`,
        password: 'Password123!',
      });
    const regSender = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Omar Sender',
        username: senderUsername,
        email: `${senderUsername}@gmail.com`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regTarget.status);
    expect([200, 201]).toContain(regSender.status);

    const targetId = regTarget.body.user.id;
    const senderId = regSender.body.user.id;
    const targetTok = regTarget.body.token as string;
    const senderTok = regSender.body.token as string;
    for (const [uid, em, tok] of [[targetId, `${targetUsername}@gmail.com`, targetTok], [senderId, `${senderUsername}@gmail.com`, senderTok]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }
    const frT2 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${senderTok}`).send({ senderUserId: senderId, senderUsername, targetUsername });
    if (frT2.body?.request?.id) {
      await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${targetTok}`).send({ requestId: frT2.body.request.id, username: targetUsername, action: 'ACCEPT' });
    }
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${senderTok}`).send({
      userId: senderId,
      walletCash: 200,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    const personalContact: Contact = {
      id: `c-online-local-omar-${ts}`,
      name: senderUsername,
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
    };

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${targetTok}`)
      .send({
        userId: targetId,
        accountId: targetId,
        mode: 'ONLINE',
        contacts: [personalContact],
        transactions: [],
      });
    expect(backupRes.status).toBe(200);

    // Sender sends an online transaction request to Target
    const createTxRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${senderTok}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: senderId,
        senderUsername,
        senderName: 'Omar Sender',
        targetUsername,
        transaction: {
          id: `tx_ciso_${ts}`,
          contactName: `@${targetUsername}`,
          signedAmount: -35,
          originalAmount: 35,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createTxRes.status).toBe(200);

    // Also run backup-merge with a friend object that has the same name
    const mergeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${targetTok}`)
      .send({
        userId: targetId,
        accountId: targetId,
        mode: 'ONLINE',
        contacts: [
          {
            id: `c-online-${senderUsername}`,
            name: senderUsername,
            username: senderUsername,
            isOnline: true,
            isOnlineVerified: true,
            isFriend: true,
            isOnlineLocal: false,
            mode: 'ONLINE',
          },
        ],
        transactions: [],
      });
    expect(mergeRes.status).toBe(200);

    const restoreRes = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${targetTok}`)
      .send({ userId: targetId, accountId: targetId, mode: 'ONLINE' });
    expect(restoreRes.status).toBe(200);

    const contacts: Contact[] = restoreRes.body.contacts || [];
    const localAfter = contacts.find((c) => c.id === personalContact.id);
    const friendAfter = contacts.find((c) => c.isFriend === true && c.username === senderUsername);

    expect(localAfter).toBeDefined();
    expect(localAfter!.username).toBeUndefined();
    expect(localAfter!.isOnlineLocal).toBe(true);
    expect(localAfter!.isFriend).toBe(false);
    expect(isLocalContact(localAfter!)).toBe(true);
    expect(isFriendContact(localAfter!)).toBe(false);

    expect(friendAfter).toBeDefined();
    expect(friendAfter!.id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(isFriendContact(friendAfter!)).toBe(true);
  });

  test('3. Bidirectional Friend Acceptance (Sender & Accepter): neither party ever sees the accepted friend inside CONTACTS', async () => {
    const shortTs = String(ts).slice(-7);
    const senderUsername = `bsend_${shortTs}`;
    const accepterUsername = `bacc_${shortTs}`;

    const regSender = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Sender User',
        username: senderUsername,
        email: `${senderUsername}@gmail.com`,
        password: 'Password123!',
      });
    const regAccepter = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Accepter User',
        username: accepterUsername,
        email: `${accepterUsername}@gmail.com`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regSender.status);
    expect([200, 201]).toContain(regAccepter.status);

    const senderId = regSender.body.user.id;
    const accepterId = regAccepter.body.user.id;
    const senderTok = regSender.body.token as string;
    const accepterTok = regAccepter.body.token as string;
    for (const [uid, em, tok] of [[senderId, `${senderUsername}@gmail.com`, senderTok], [accepterId, `${accepterUsername}@gmail.com`, accepterTok]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    // Sender previously created AND deleted a local contact with the accepter's plain name
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${senderTok}`)
      .send({
        userId: senderId,
        accountId: senderId,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        deletedContactIds: [`c-online-local-old-${ts}`, accepterUsername],
      });

    // Accepter already has a personal local contact with the sender's plain name
    const accepterLocal: Contact = {
      id: `c-online-local-acc-${ts}`,
      name: senderUsername,
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
    };
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${accepterTok}`)
      .send({
        userId: accepterId,
        accountId: accepterId,
        mode: 'ONLINE',
        contacts: [accepterLocal],
        transactions: [],
      });

    // Sender sends friend request -> Accepter accepts
    const sendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${senderTok}`)
      .send({ senderUsername, senderUserId: senderId, targetUsername: accepterUsername });
    expect([200, 201]).toContain(sendRes.status);

    const reqListRes = await request(app).get(`/api/friends/requests?username=${accepterUsername}`).set('Authorization', `Bearer ${accepterTok}`);
    const reqId = reqListRes.body?.incoming?.[0]?.id;
    expect(reqId).toBeDefined();

    const acceptRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${accepterTok}`)
      .send({ requestId: reqId, username: accepterUsername, userId: accepterId, action: 'ACCEPT' });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.friendContact).toBeDefined();
    expect(acceptRes.body.friendContact.isFriend).toBe(true);
    expect(acceptRes.body.friendContact.isOnlineLocal).toBe(false);
    expect(isFriendContact(acceptRes.body.friendContact)).toBe(true);
    expect(isLocalContact(acceptRes.body.friendContact)).toBe(false);
    expect(resolveCategoryAfterContactCreation(acceptRes.body.friendContact)).toBe('FRIENDS');

    // Simulate Sender flushing a stale local backup that does NOT yet include accepter as friend + retains old deleted local name
    const staleBackupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${senderTok}`)
      .send({
        userId: senderId,
        accountId: senderId,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        deletedContactIds: [`c-online-local-old-${ts}`, accepterUsername],
      });
    expect(staleBackupRes.status).toBe(200);

    // Restore BOTH Sender and Accepter ledgers
    const [restoreSender, restoreAccepter] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${senderTok}`).send({ userId: senderId, accountId: senderId, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${accepterTok}`).send({ userId: accepterId, accountId: accepterId, mode: 'ONLINE' }),
    ]);

    expect(restoreSender.status).toBe(200);
    expect(restoreAccepter.status).toBe(200);

    const senderContacts: Contact[] = restoreSender.body.contacts || [];
    const senderFriendCard = senderContacts.find((c) => c.isFriend === true && c.username === accepterUsername);
    expect(senderFriendCard).toBeDefined();
    expect(senderFriendCard!.id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(senderFriendCard!.isFriend).toBe(true);
    expect(senderFriendCard!.isOnlineLocal).toBe(false);
    expect(isFriendContact(senderFriendCard!)).toBe(true);
    expect(isLocalContact(senderFriendCard!)).toBe(false);

    const senderDeduped = deduplicateContactsForCategory(senderContacts, [], senderUsername);
    expect(filterContactsForTab(senderDeduped, 'FRIENDS').map((c) => c.id)).toContain(senderFriendCard!.id);
    expect(filterContactsForTab(senderDeduped, 'CONTACTS').map((c) => c.id)).not.toContain(senderFriendCard!.id);

    const accepterContacts: Contact[] = restoreAccepter.body.contacts || [];
    const accepterFriendCard = accepterContacts.find((c) => c.isFriend === true && c.username === senderUsername);
    expect(accepterFriendCard).toBeDefined();
    expect(accepterFriendCard!.id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(accepterFriendCard!.id).not.toBe(senderFriendCard!.id);
    expect(accepterFriendCard!.isFriend).toBe(true);
    expect(accepterFriendCard!.isOnlineLocal).toBe(false);
    expect(isFriendContact(accepterFriendCard!)).toBe(true);

    const accepterDeduped = deduplicateContactsForCategory(accepterContacts, [], accepterUsername);
    expect(filterContactsForTab(accepterDeduped, 'FRIENDS').map((c) => c.id)).toEqual([accepterFriendCard!.id]);
    expect(filterContactsForTab(accepterDeduped, 'CONTACTS').map((c) => c.id)).toEqual([accepterLocal.id]);
  });

  test('4. Mutual Auto-Accept preserves local contacts in CONTACTS while registering verified friends in FRIENDS on BOTH sides', async () => {
    const userA = `mut_a_${ts}`;
    const userB = `mut_b_${ts}`;

    const regA = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({ name: 'User A', username: userA, email: `${userA}@gmail.com`, password: 'Password123!' });
    const regB = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({ name: 'User B', username: userB, email: `${userB}@gmail.com`, password: 'Password123!' });
    expect([200, 201]).toContain(regA.status);
    expect([200, 201]).toContain(regB.status);

    const idA = regA.body.user.id;
    const idB = regB.body.user.id;
    const tokA = regA.body.token as string;
    const tokB = regB.body.token as string;
    for (const [uid, em, tok] of [[idA, `${userA}@gmail.com`, tokA], [idB, `${userB}@gmail.com`, tokB]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    // Both A and B have local contacts sharing the peer's name before becoming friends
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokA}`).send({
      userId: idA,
      accountId: idA,
      mode: 'ONLINE',
      contacts: [{ id: `c-online-local-a-${ts}`, name: userB, isOnline: true, isOnlineLocal: true, isFriend: false, isOnlineVerified: false, mode: 'ONLINE', netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() }],
      transactions: [],
    });
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokB}`).send({
      userId: idB,
      accountId: idB,
      mode: 'ONLINE',
      contacts: [{ id: `c-online-local-b-${ts}`, name: userA, isOnline: true, isOnlineLocal: true, isFriend: false, isOnlineVerified: false, mode: 'ONLINE', netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() }],
      transactions: [],
    });

    // A -> B request
    const r1 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({ senderUsername: userA, senderUserId: idA, targetUsername: userB });
    expect([200, 201]).toContain(r1.status);

    // B -> A triggers mutual autoAccepted
    const r2 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokB}`).send({ senderUsername: userB, senderUserId: idB, targetUsername: userA });
    expect(r2.status).toBe(200);
    expect(r2.body.autoAccepted).toBe(true);

    const [resA, resB] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: idA, accountId: idA, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: idB, accountId: idB, mode: 'ONLINE' }),
    ]);

    const aFriends = filterContactsForTab(deduplicateContactsForCategory(resA.body.contacts || [], [], userA), 'FRIENDS');
    const aContacts = filterContactsForTab(deduplicateContactsForCategory(resA.body.contacts || [], [], userA), 'CONTACTS');
    expect(aFriends).toHaveLength(1);
    expect(aFriends[0].id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(aFriends[0].username).toBe(userB);
    expect(aFriends[0].isFriend).toBe(true);
    expect(aFriends[0].isOnlineLocal).toBe(false);
    expect(aContacts.map((c) => c.id)).toEqual([`c-online-local-a-${ts}`]);

    const bFriends = filterContactsForTab(deduplicateContactsForCategory(resB.body.contacts || [], [], userB), 'FRIENDS');
    const bContacts = filterContactsForTab(deduplicateContactsForCategory(resB.body.contacts || [], [], userB), 'CONTACTS');
    expect(bFriends).toHaveLength(1);
    expect(bFriends[0].id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);
    expect(bFriends[0].id).not.toBe(aFriends[0].id);
    expect(bFriends[0].username).toBe(userA);
    expect(bFriends[0].isFriend).toBe(true);
    expect(bFriends[0].isOnlineLocal).toBe(false);
    expect(bContacts.map((c) => c.id)).toEqual([`c-online-local-b-${ts}`]);
  });
});
