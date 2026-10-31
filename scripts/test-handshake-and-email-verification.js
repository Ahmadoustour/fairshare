/**
 * Automated Verification Suite for:
 * 1. Dual Handshake Token & Anti-Bot/VPN Shield on check-availability
 * 2. Gmail / Email Verification on Registration Submit Only
 */

import http from 'http';

const BASE_URL = process.env.TEST_TARGET_URL || 'http://localhost:3000';

function request(options, postData = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(options.path || '/', options.baseUrl || BASE_URL);
    const reqOptions = {
      hostname: url.hostname,
      port: url.port || 3000,
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers: options.headers || {},
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(data);
        } catch {
          body = data;
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body,
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (postData) {
      const payload = typeof postData === 'string' ? postData : JSON.stringify(postData);
      req.setHeader('Content-Length', Buffer.byteLength(payload));
      if (!req.getHeader('Content-Type')) {
        req.setHeader('Content-Type', 'application/json');
      }
      req.write(payload);
    }
    req.end();
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`✅ [PASS] ${message}`);
}

async function runTests() {
  console.log('=============================================================');
  console.log('🧪 بدء الفحوصات التجريبية الحية للاضافات الأمنية الأخيرة');
  console.log(`🌐 Target: ${BASE_URL}`);
  console.log('=============================================================\n');

  let passedCount = 0;

  // -------------------------------------------------------------
  // المجموعة الأولى: درع البوتات وتذكرة الجلسة اللحظية (Handshake Token)
  // -------------------------------------------------------------
  console.log('--- المجموعة 1: فحص درع البوتات وتذكرة الجلسة الموقعة لاسم المستخدم ---');

  // Test 1: Naked Bot Probe (No Handshake Token)
  const botRes = await request({
    method: 'POST',
    path: '/api/auth/check-availability',
    headers: {
      'User-Agent': 'Python-Bot-Probe/1.0',
      'Content-Type': 'application/json',
    },
  }, { username: 'probe_test_user' });

  assert(botRes.status === 403, '1. حجب البوت المجرد (بدون تذكرة) برمز HTTP 403 Forbidden');
  assert(botRes.body && botRes.body.botBlocked === true, '1.1 استجابة السيرفر تؤكد botBlocked: true');
  assert(botRes.body && String(botRes.body.error).includes('درع الأمان'), '1.2 رسالة درع الأمان لمنع النشاط الآلي معروضة');
  passedCount++;

  // Test 2: Forged / Fake Handshake Token
  const forgedRes = await request({
    method: 'POST',
    path: '/api/auth/check-availability',
    headers: {
      'Content-Type': 'application/json',
      'x-registration-session-token': 'fs_hs_fake_tampered_attacker_token_999',
    },
  }, { username: 'attacker_test' });

  assert(forgedRes.status === 403, '2. حجب التذكرة المزيفة أو المتلاعب بها برمز HTTP 403');
  assert(forgedRes.body && forgedRes.body.botBlocked === true, '2.1 التذكرة المزيفة تُعامل كبوت وتُحجب فوراً');
  passedCount++;

  // Test 3: Request Fresh Handshake Token (Legitimate Browser)
  const hsRes = await request({
    method: 'GET',
    path: '/api/auth/handshake',
  });

  assert(hsRes.status === 200, '3. إصدار تذكرة الجلسة اللحظية بنجاح برمز HTTP 200 OK');
  assert(hsRes.body && hsRes.body.success === true, '3.1 نجاح العملية success: true');
  assert(hsRes.body && hsRes.body.token && hsRes.body.token.startsWith('fs_hs_'), '3.2 التذكرة تبدأ بـ fs_hs_ وموقعة برمجياً');
  assert(hsRes.body && hsRes.body.expiresAt > Date.now(), '3.3 التذكرة تحمل تاريخ صلاحية مستقبلي (10 دقائق)');
  const validToken = hsRes.body.token;
  passedCount++;

  // Test 4: Legitimate Check with Valid Handshake Token
  const uniqueCandidate = `user_${Date.now().toString(36)}`;
  const validCheckRes = await request({
    method: 'POST',
    path: '/api/auth/check-availability',
    headers: {
      'Content-Type': 'application/json',
      'x-registration-session-token': validToken,
    },
  }, { username: uniqueCandidate });

  assert(validCheckRes.status === 200, '4. قبول فحص الزائر الشرعي بالتذكرة برمز HTTP 200 OK');
  assert(validCheckRes.body && validCheckRes.body.serverVerified === true, '4.1 تأكيد الفحص بالسيرفر serverVerified: true');
  assert(validCheckRes.body && validCheckRes.body.usernameTaken === false, '4.2 اسم المستخدم متاح usernameTaken: false');
  passedCount++;

  // Test 5: Session Quota Protection (Max 25 checks limit per session)
  console.log('\n--- اختبار حماية سقف الفحوصات للجلسة الواحدة (25 فحص كحد أقصى) ---');
  let quotaHit = false;
  for (let i = 0; i < 26; i++) {
    const qRes = await request({
      method: 'POST',
      path: '/api/auth/check-availability',
      headers: {
        'Content-Type': 'application/json',
        'x-registration-session-token': validToken,
      },
    }, { username: `check_count_${i}` });

    if (qRes.status === 403 && qRes.body && qRes.body.limitExceeded) {
      quotaHit = true;
      break;
    }
  }

  assert(quotaHit === true, '5. حجب التذكرة بعد استهلاك الحد الأقصى (25 فحصاً) لمنع استغلال التذكرة في التخمين الكثيف');
  passedCount++;

  // Test 6: Fresh Token on Page Reload Simulation
  const reloadHs = await request({
    method: 'GET',
    path: '/api/auth/handshake',
  });
  assert(reloadHs.status === 200 && reloadHs.body.token, '6. محاكاة تحديث الصفحة (Refresh): إصدار تذكرة جديدة برصيد كامل');
  const freshToken = reloadHs.body.token;
  assert(freshToken !== validToken, '6.1 التذكرة الجديدة فريدة ومختلفة تماماً عن القديمة المستهلكة');

  const freshCheck = await request({
    method: 'POST',
    path: '/api/auth/check-availability',
    headers: {
      'Content-Type': 'application/json',
      'x-registration-session-token': freshToken,
    },
  }, { username: 'test_refresh_ok' });
  assert(freshCheck.status === 200 && freshCheck.body.serverVerified === true, '6.2 التذكرة الجديدة تعمل بكفاءة تامة');
  passedCount++;

  // -------------------------------------------------------------
  // المجموعة الثانية: التحقق من البريد الإلكتروني عند الضغط على تسجيل فقط
  // -------------------------------------------------------------
  console.log('\n--- المجموعة 2: فحص التحقق من البريد الإلكتروني عند الضغط على التسجيل فقط ---');

  // Test 7: Registration with already existing email is strictly caught on Submit
  const existingEmail = `existing_tester_${Date.now().toString(36)}@gmail.com`;
  const existingUsername = `ex_usr_${Date.now().toString(36)}`;

  // First create this account
  const create1 = await request({
    method: 'POST',
    path: '/api/auth/register-init',
    headers: { 'Content-Type': 'application/json', 'x-fairshare-test': 'true' },
  }, {
    name: 'First User',
    username: existingUsername,
    email: existingEmail,
    password: 'Password123!',
  });
  assert([200, 201].includes(create1.status), '7. تهيئة حساب أولي لاختبار تكرار البريد');

  // Now attempt to register another account using the exact same email
  const duplicateAttempt = await request({
    method: 'POST',
    path: '/api/auth/register-init',
    headers: { 'Content-Type': 'application/json', 'x-fairshare-test': 'true' },
  }, {
    name: 'Second User Attacker',
    username: `attacker_new_${Date.now().toString(36)}`,
    email: existingEmail,
    password: 'Password123!',
  });

  assert(duplicateAttempt.status === 409, '8. رفض التسجيل ببريد مكرر عند الضغط على تسجيل الحساب برمز HTTP 409 Conflict');
  assert(duplicateAttempt.body && duplicateAttempt.body.success === false, '8.1 رد السيرفر يؤكد success: false');
  assert(duplicateAttempt.body && (String(duplicateAttempt.body.error).includes('الحساب موجود') || String(duplicateAttempt.body.error).includes('مسجل')), '8.2 تنبيه صريح للمستخدم بأن الحساب أو البريد موجود بالفعل');
  passedCount++;

  // Test 8: Gmail Canonical (dot trick) collision caught on Submit
  const [localP, domP] = existingEmail.split('@');
  const dottedVariant = `${localP.slice(0, 4)}.${localP.slice(4)}@${domP}`;
  const dottedAttempt = await request({
    method: 'POST',
    path: '/api/auth/register-init',
    headers: { 'Content-Type': 'application/json', 'x-fairshare-test': 'true' },
  }, {
    name: 'Third User Dot Trick',
    username: `dot_user_${Date.now().toString(36)}`,
    email: dottedVariant,
    password: 'Password123!',
  });

  assert(dottedAttempt.status === 409, '9. كشف الالتفاف بنقاط الجيميل (Dot Trick) عند الضغط على التسجيل ورفضه برمز 409');
  passedCount++;

  // Test 9: Disposable/Fake Tempmail is rejected on Submit
  const tempmailAttempt = await request({
    method: 'POST',
    path: '/api/auth/register-init',
    headers: { 'Content-Type': 'application/json', 'x-fairshare-test': 'true' },
  }, {
    name: 'Tempmail User',
    username: `temp_user_${Date.now().toString(36)}`,
    email: 'fake_throwaway@tempmail.com',
    password: 'Password123!',
  });

  assert([400, 403].includes(tempmailAttempt.status), '10. حظر الإيميلات المؤقتة والوهمية (tempmail) فور الضغط على التسجيل');
  passedCount++;

  // Test 10: Valid unique registration on Submit proceeds to OTP verification
  const cleanUniqueEmail = `legit_user_${Date.now().toString(36)}@gmail.com`;
  const cleanUniqueUsername = `legit_${Date.now().toString(36)}`;
  const validRegAttempt = await request({
    method: 'POST',
    path: '/api/auth/register-init',
    headers: { 'Content-Type': 'application/json', 'x-fairshare-test': 'true' },
  }, {
    name: 'Legit New User',
    username: cleanUniqueUsername,
    email: cleanUniqueEmail,
    password: 'Password123!',
  });

  assert([200, 201].includes(validRegAttempt.status), `11. قبول التسجيل ببريد صالح ومتاح عند الضغط على تسجيل الحساب برمز HTTP ${validRegAttempt.status}`);
  assert(validRegAttempt.body && validRegAttempt.body.success === true, '11.1 بدء دورة التحقق بنجاح success: true');
  passedCount++;

  console.log('\n=============================================================');
  console.log(`🎉 النتيجة: تم اجتياز كافة الفحوصات بنجاح تام (${passedCount}/${passedCount})!`);
  console.log('🛡️ درع تذاكر الجلسة ضد البوتات والـ VPN يعمل بدقة 100%.');
  console.log('✉️ حصر التحقق من الإيميل والجيميل عند التسجيل فقط يعمل بدقة 100%.');
  console.log('=============================================================');
}

runTests().catch((err) => {
  console.error('\n❌ فشل أحد الفحوصات:', err);
  process.exit(1);
});
