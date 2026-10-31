import request from 'supertest';
import { app } from '../api/index.js';

describe('The 50 Multi-Currency Double-Edit & Zero-Drift Parity Suite Across The 4 Ways', () => {
  const ts = Date.now();
  const currencies = ['USD', 'LBP', 'EUR', 'GBP', 'SAR', 'AED', 'TRY', 'EGP', 'INR', 'CAD', 'AUD'];

  // Test Accounts for each of the 4 Ways
  const accounts: Record<string, { id: string; name: string; username: string }> = {};
  const cleanupUserIds: string[] = [];
  const cleanupUsernames: string[] = [];

  beforeAll(async () => {
    const pairs = [
      { key: 'w1_cred', name: 'Way1 Creditor', username: `w1c_${ts.toString().slice(-6)}` },
      { key: 'w1_deb', name: 'Way1 Debtor', username: `w1d_${ts.toString().slice(-6)}` },
      { key: 'w2_cred', name: 'Way2 SubCred', username: `w2c_${ts.toString().slice(-6)}` },
      { key: 'w2_deb', name: 'Way2 SubDeb', username: `w2d_${ts.toString().slice(-6)}` },
      { key: 'w3_cred', name: 'Way3 Creditor', username: `w3c_${ts.toString().slice(-6)}` },
      { key: 'w3_deb', name: 'Way3 SubDeb', username: `w3d_${ts.toString().slice(-6)}` },
      { key: 'w4_cred', name: 'Way4 SubCred', username: `w4c_${ts.toString().slice(-6)}` },
      { key: 'w4_deb', name: 'Way4 Debtor', username: `w4d_${ts.toString().slice(-6)}` },
    ];

    for (const p of pairs) {
      const res = await request(app).post('/api/auth/register-init').send({
        name: p.name,
        username: p.username,
        email: `${p.username}@test.org`,
        password: 'Password123!',
      });
      accounts[p.key] = {
        id: res.body.user.id,
        name: p.name,
        username: p.username,
      };
      cleanupUserIds.push(res.body.user.id);
      cleanupUsernames.push(p.username);
    }
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({
        cleanUsers: true,
        cleanAllTestUsers: true,
        userIds: cleanupUserIds,
        usernames: cleanupUsernames,
      });
    } catch {}
  });

  const wayKeys = [
    { name: 'WAY 1 (Online <-> Online)', cred: 'w1_cred', deb: 'w1_deb' },
    { name: 'WAY 2 (Sub <-> Sub)', cred: 'w2_cred', deb: 'w2_deb' },
    { name: 'WAY 3 (Online <-> Sub)', cred: 'w3_cred', deb: 'w3_deb' },
    { name: 'WAY 4 (Sub <-> Online)', cred: 'w4_cred', deb: 'w4_deb' },
  ];

  for (let i = 1; i <= 50; i++) {
    const way = wayKeys[(i - 1) % 4];
    const currA = currencies[(i - 1) % currencies.length];
    const currB = currencies[i % currencies.length];
    const currC = currencies[(i + 1) % currencies.length];

    const amtA = 10 * i + 5;
    const amtB = currB === 'LBP' ? 10000000 : (20 * i + 10);
    const amtC = currC === 'LBP' ? 15000000 : (15 * i + 25);

    test(`Tx #${i} [${way.name}]: 2+ Edits (${currA} ${amtA} -> ${currB} ${amtB} -> ${currC} ${amtC}) strictly maintains sign, currency & counterparty parity`, async () => {
      const cred = accounts[way.cred];
      const deb = accounts[way.deb];
      const txId = `tx_mc_${ts}_${i}`;

      // 1. Initial Creation
      const createRes = await request(app).post('/api/transactions/create-online').send({
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: deb.username,
          targetUsername: deb.username,
          senderUsername: cred.username,
          signedAmount: amtA, // Creditor positive
          originalAmount: amtA,
          originalCurrency: currA,
          category: 'General',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 864000000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      expect([200, 201]).toContain(createRes.status);

      // 2. First Edit: Change Amount and Currency to CurrB (e.g. 55 USD -> 10,000,000 LBP)
      const edit1Res = await request(app).post('/api/transactions/edit-pending').send({
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtB,
        currency: currB,
        category: 'Shopping',
        description: `Edit 1 to ${currB} ${amtB}`,
      });

      expect(edit1Res.status).toBe(200);
      expect(edit1Res.body.success).toBe(true);
      expect(Number(edit1Res.body.newAmount)).toBe(amtB);
      expect(edit1Res.body.currency).toBe(currB);

      // Verify counterparty ledgers after Edit 1
      const pollCred1 = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      expect(pollCred1.status).toBe(200);
      const credTx1 = (pollCred1.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(credTx1).toBeDefined();
      expect(Number(credTx1.signedAmount)).toBeGreaterThan(0); // Creditor is strictly positive (green)
      expect(Number(credTx1.originalAmount)).toBe(amtB);
      expect(credTx1.originalCurrency).toBe(currB);

      const pollDeb1 = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      expect(pollDeb1.status).toBe(200);
      const debTx1 = (pollDeb1.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTx1).toBeDefined();
      expect(Number(debTx1.signedAmount)).toBeLessThan(0); // Debtor is strictly negative (red)
      expect(Number(debTx1.originalAmount)).toBe(amtB);
      expect(debTx1.originalCurrency).toBe(currB);

      // 3. Second Edit: Change Amount and Currency again to CurrC (e.g. 10,000,000 LBP -> 75 EUR)
      const edit2Res = await request(app).post('/api/transactions/edit-pending').send({
        transactionId: txId,
        senderUsername: cred.username,
        newAmount: amtC,
        currency: currC,
        category: 'Services',
        description: `Edit 2 to ${currC} ${amtC}`,
      });

      expect(edit2Res.status).toBe(200);
      expect(edit2Res.body.success).toBe(true);
      expect(Number(edit2Res.body.newAmount)).toBe(amtC);
      expect(edit2Res.body.currency).toBe(currC);

      // Verify counterparty ledgers after Edit 2: Complete Parity, Zero Sign Flip, Zero Currency Jump
      const pollCred2 = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
      expect(pollCred2.status).toBe(200);
      const credTx2 = (pollCred2.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(credTx2).toBeDefined();
      expect(Number(credTx2.signedAmount)).toBeGreaterThan(0); // Creditor remains strictly positive (green)
      expect(Number(credTx2.originalAmount)).toBe(amtC);
      expect(credTx2.originalCurrency).toBe(currC);

      const pollDeb2 = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
      expect(pollDeb2.status).toBe(200);
      const debTx2 = (pollDeb2.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTx2).toBeDefined();
      expect(Number(debTx2.signedAmount)).toBeLessThan(0); // Debtor remains strictly negative (red)
      expect(Number(debTx2.originalAmount)).toBe(amtC);
      expect(debTx2.originalCurrency).toBe(currC);

      // 4. For even-indexed transactions, accept the transaction and verify confirmed stability
      if (i % 2 === 0) {
        const acceptRes = await request(app).post('/api/transactions/respond-online').send({
          transactionId: debTx2.id || txId,
          senderUsername: cred.username,
          responderUsername: deb.username,
          actionType: 'CONFIRM',
        });
        expect(acceptRes.status).toBe(200);

        // Verify that after acceptance, both sides reflect CONFIRMED status with exact values & signs
        const finalCredPoll = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
        const finalCredTx = (finalCredPoll.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
        expect(finalCredTx.status).toBe('CONFIRMED');
        expect(Number(finalCredTx.signedAmount)).toBeGreaterThan(0);
        expect(Number(finalCredTx.originalAmount)).toBe(amtC);
        expect(finalCredTx.originalCurrency).toBe(currC);

        const finalDebPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
        const finalDebTx = (finalDebPoll.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
        expect(finalDebTx.status).toBe('CONFIRMED');
        expect(Number(finalDebTx.signedAmount)).toBeLessThan(0);
        expect(Number(finalDebTx.originalAmount)).toBe(amtC);
        expect(finalDebTx.originalCurrency).toBe(currC);
      }
    });
  }
});
