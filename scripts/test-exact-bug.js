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

async function testSubAccountEmailCheck() {
  const ts = Date.now();
  const email2 = `exact_bug_${ts}@gmail.com`;

  // 1. Sync accounts list with sub-account having email2
  console.log('1. Saving accounts list with email:', email2);
  const syncRes = await post('/api/sync/accounts', {
    userId: `user_p_${ts}`,
    accounts: [
      {
        id: `sub_${ts}`,
        username: `subuser_${ts}`,
        email: email2,
        emailVerified: false,
      }
    ]
  });
  console.log('syncRes:', syncRes.status);

  // 2. Check availability of email2 without any userId (like Browser 2)
  console.log('2. Check availability of email2 from Browser 2:');
  const checkRes = await post('/api/auth/check-availability', {
    email: email2,
    username: `newuser_${ts}`,
  });
  console.log('checkRes:', checkRes.status, checkRes.body);

  // 3. Register with email2 from Browser 2:
  console.log('3. Register-init from Browser 2:');
  const regRes = await post('/api/auth/register-init', {
    username: `newuser_${ts}`,
    email: email2,
    password: 'Password123!',
    name: 'Browser 2 User',
  });
  console.log('regRes:', regRes.status, regRes.body);
}

testSubAccountEmailCheck().catch(console.error);
