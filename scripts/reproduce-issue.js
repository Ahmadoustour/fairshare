import http from 'http';

function post(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: 'localhost',
      port: 3000,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
    }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch (e) {
          resolve({ status: res.statusCode, raw });
        }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function get(path) {
  return new Promise((resolve, reject) => {
    http.get({
      hostname: 'localhost',
      port: 3000,
      path,
    }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch (e) {
          resolve({ status: res.statusCode, raw });
        }
      });
    }).on('error', reject);
  });
}

async function run() {
  const ts = Date.now();
  const email1 = `diag1_${ts}@gmail.com`;
  const email2 = `diag2_${ts}@gmail.com`;
  const user1 = `diaguser1_${ts}`;
  const user2 = `diaguser2_${ts}`;

  console.log('--- Step 1: User A creates account via accounts list with email1 ---');
  // Account created in accounts list via register-init (from handleCreateNewAccount in AccountSecurityView)
  const reg1 = await post('/api/auth/register-init', {
    username: user1,
    email: email1,
    password: 'Password123!',
    name: 'Diag User 1',
  });
  console.log('reg1:', reg1.status, reg1.body?.success, reg1.body?.user?.id);
  const userAId = reg1.body?.user?.id;

  console.log('--- Step 2: User A changes email to email2 ---');
  // Request email change OTP
  const changeOtpRes = await post('/api/auth/send-email-change-otp', {
    userId: userAId,
    currentEmail: email1,
    newEmail: email2,
    username: user1,
    isUnverified: true,
  });
  console.log('changeOtpRes:', changeOtpRes.status, changeOtpRes.body?.success, changeOtpRes.body?.error);

  const otpData = await get(`/api/test/get-otp?email=${encodeURIComponent(email2)}&userId=${encodeURIComponent(userAId)}`);
  console.log('otpData:', otpData.body);
  const otp = otpData.body?.otp;

  // Verify email change
  const verifyRes = await post('/api/auth/verify-email-change', {
    userId: userAId,
    currentEmail: email1,
    newEmail: email2,
    username: user1,
    otp,
  });
  console.log('verifyRes:', verifyRes.status, verifyRes.body?.success, verifyRes.body?.user?.email);

  // Client also syncs accounts list (App.tsx syncUserAccounts)
  const syncRes = await post('/api/sync/accounts', {
    userId: userAId,
    accounts: [
      {
        id: userAId,
        username: user1,
        email: email2,
        name: 'Diag User 1',
        mode: 'ONLINE',
        emailVerified: true,
      }
    ]
  });
  console.log('syncRes:', syncRes.status, syncRes.body);

  console.log('--- Step 3: Check availability of email2 from Browser 2 ---');
  const checkAvail = await post('/api/auth/check-availability', {
    email: email2,
    username: user2,
  });
  console.log('checkAvail from Browser 2:', checkAvail.status, checkAvail.body);

  console.log('--- Step 4: Browser 2 attempts to create new account via accounts list with email2 ---');
  const reg2 = await post('/api/auth/register-init', {
    username: user2,
    email: email2,
    password: 'Password123!',
    name: 'Diag User 2',
  });
  console.log('reg2 from Browser 2:', reg2.status, reg2.body);

  console.log('\n--- SCENARIO B: Sub-account created in Accounts List with email1 (without register-init), then email changed to email2 ---');
  const subEmail1 = `sub_diag1_${ts}@gmail.com`;
  const subEmail2 = `sub_diag2_${ts}@gmail.com`;
  const subUser1 = `sub_diaguser1_${ts}`;
  const subId = `acc_sub_${ts}`;

  const parentId = `parent_${ts}`;
  const syncSub = await post('/api/sync/accounts', {
    userId: parentId,
    accounts: [
      {
        id: subId,
        username: subUser1,
        email: subEmail1,
        name: 'Sub Account 1',
        mode: 'OFFLINE',
        emailVerified: false,
      }
    ]
  });
  console.log('syncSub 1:', syncSub.status);

  // Now sub-account email changed to subEmail2 in accounts list
  const syncSub2 = await post('/api/sync/accounts', {
    userId: parentId,
    accounts: [
      {
        id: subId,
        username: subUser1,
        email: subEmail2,
        name: 'Sub Account 1',
        mode: 'OFFLINE',
        emailVerified: false,
      }
    ]
  });
  console.log('syncSub 2 (changed to email2):', syncSub2.status);

  const checkSubAvail = await post('/api/auth/check-availability', {
    email: subEmail2,
    username: `other_${ts}`,
  });
  console.log('checkSubAvail from Browser 2:', checkSubAvail.status, checkSubAvail.body);

  const regSubOther = await post('/api/auth/register-init', {
    username: `other_${ts}`,
    email: subEmail2,
    password: 'Password123!',
    name: 'Other User',
  });
  console.log('regSubOther from Browser 2:', regSubOther.status, regSubOther.body);
}

run().catch(console.error);
