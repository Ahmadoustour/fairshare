import fs from 'fs';

const users = JSON.parse(fs.readFileSync('server-data/users.json', 'utf-8'));
const ledgers = JSON.parse(fs.readFileSync('server-data/ledgers.json', 'utf-8'));

function canonicalizeEmail(email) {
  if (!email) return '';
  const clean = String(email).trim().toLowerCase();
  if (!clean.includes('@')) return clean;
  const parts = clean.split('@');
  if (parts.length !== 2) return clean;
  let [local, domain] = parts;
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/[\._\-]/g, '').split('+')[0];
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

function areEmailsEqual(e1, e2) {
  if (!e1 || !e2) return false;
  const c1 = String(e1).trim().toLowerCase();
  const c2 = String(e2).trim().toLowerCase();
  if (c1 === c2) return true;
  return canonicalizeEmail(c1) === canonicalizeEmail(c2);
}

function isEmailTakenOnServer(targetEmail, excludeUserId, excludeEmail, excludeUsername) {
  const cleanTarget = String(targetEmail || '').trim().toLowerCase();
  if (!cleanTarget || !cleanTarget.includes('@')) return { taken: false };

  const cleanExId = String(excludeUserId || '').trim().toLowerCase();
  const cleanExEmail = String(excludeEmail || '').trim().toLowerCase();
  const cleanExUser = String(excludeUsername || '').trim().toLowerCase().replace(/^@+/, '');

  if (cleanExEmail && areEmailsEqual(cleanExEmail, cleanTarget)) {
    return { taken: false };
  }

  // 1. Check users.json
  const myAccountsLedger = cleanExId
    ? (ledgers[`${cleanExId}_accounts_list`] || (cleanExUser ? ledgers[`${cleanExUser}_accounts_list`] : null))
    : (cleanExUser ? ledgers[`${cleanExUser}_accounts_list`] : null);
  const mySubAccountIds = new Set();
  const mySubAccountUsers = new Set();
  if (myAccountsLedger && Array.isArray(myAccountsLedger.transactions)) {
    for (const acc of myAccountsLedger.transactions) {
      if (acc && acc.id) mySubAccountIds.add(String(acc.id).toLowerCase());
      if (acc && acc.username) mySubAccountUsers.add(String(acc.username).toLowerCase().replace(/^@+/, ''));
    }
  }

  for (const u of users) {
    const uEmail = String(u.email || '').trim().toLowerCase();
    if (!uEmail || !areEmailsEqual(uEmail, cleanTarget)) continue;

    const uId = String(u.id || '').toLowerCase();
    const uUser = String(u.username || '').toLowerCase().replace(/^@+/, '');
    const isSameId = Boolean(cleanExId && uId === cleanExId);
    const isSameUsername = Boolean(cleanExUser && uUser && uUser === cleanExUser);
    const isPlaceholderSubAccount = ['acc_default', 'acc_main', 'acc_current'].includes(uId) && (!uUser || (cleanExUser && uUser === cleanExUser));
    const isMySubAccount = Boolean(
      (!cleanExEmail || isPlaceholderSubAccount) &&
      ((cleanExId && u.parentUserId && String(u.parentUserId).toLowerCase() === cleanExId) ||
       (uId && mySubAccountIds.has(uId)) ||
       (uUser && mySubAccountUsers.has(uUser)))
    );
    const isSameOwnEmail = Boolean(cleanExEmail && areEmailsEqual(uEmail, cleanExEmail));

    console.log('Step 1 match user:', u.id, u.username, { isSameId, isSameUsername, isPlaceholderSubAccount, isMySubAccount, isSameOwnEmail });
    if (!isSameId && !isSameUsername && !isMySubAccount && !isSameOwnEmail) {
      return { taken: true, reason: 'البريد مسجل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)' };
    }
  }

  // 2. Check ledgers.json
  try {
    const authUserById = new Map();
    const authUserByUsername = new Map();
    for (const u of users) {
      if (!u) continue;
      if (u.id) authUserById.set(String(u.id).trim().toLowerCase(), u);
      if (u.username) authUserByUsername.set(String(u.username).trim().toLowerCase().replace(/^@+/, ''), u);
    }

    for (const [key, entry] of Object.entries(ledgers)) {
      if (key.endsWith('_accounts_list') && entry && Array.isArray(entry.transactions)) {
        const ownerUserId = key.replace('_accounts_list', '').toLowerCase();
        for (const acc of entry.transactions) {
          if (!acc) continue;
          const accEmail = String(acc?.email || '').trim().toLowerCase();
          if (!accEmail || !areEmailsEqual(accEmail, cleanTarget)) continue;

          const accId = String(acc.id || '').trim().toLowerCase();
          const accUser = String(acc?.username || '').trim().toLowerCase().replace(/^@+/, '');

          const authMatch = (accId && authUserById.get(accId)) || (accUser && authUserByUsername.get(accUser));
          if (authMatch) {
            const authEmail = String(authMatch.email || '').trim().toLowerCase();
            const isStalePrev = Boolean(
              Array.isArray(authMatch.previousEmails) &&
              authMatch.previousEmails.some((pe) => areEmailsEqual(pe, accEmail))
            );
            console.log('Step 2 authMatch found:', { authEmail, accEmail, isStalePrev });
            if ((authEmail && !areEmailsEqual(authEmail, accEmail)) || isStalePrev) {
              console.log('Step 2 SKIPPED because authEmail !== accEmail or isStalePrev!');
              acc.email = authEmail;
              continue;
            }
          }

          const isSameId = Boolean(cleanExId && accId && accId === cleanExId);
          const isSameUsername = Boolean(cleanExUser && accUser && accUser === cleanExUser);
          const isPlaceholderAcc = (!accId || ['acc_default', 'acc_main', 'acc_current'].includes(accId)) && (!accUser || (cleanExUser && accUser === cleanExUser));
          const isSameOwnerAllowed = (!cleanExEmail || isPlaceholderAcc) && (Boolean(cleanExId && ownerUserId === cleanExId) || Boolean(cleanExUser && ownerUserId === cleanExUser));
          const isSameOwnEmail = Boolean(cleanExEmail && areEmailsEqual(accEmail, cleanExEmail));

          console.log('Step 2 ledger check:', { key, accId, accUser, isSameId, isSameUsername, isPlaceholderAcc, isSameOwnerAllowed, isSameOwnEmail });
          if (!isSameId && !isSameUsername && !isSameOwnerAllowed && !isSameOwnEmail) {
            return { taken: true, reason: 'مسجل في قائمة حسابات لحساب آخر بالسيرفر' };
          }
        }
      }
    }
  } catch (e) {
    console.error('Step 2 error:', e);
  }

  return { taken: false };
}

// Test with the bug2 email:
console.log('Result for bug2 email:');
const res = isEmailTakenOnServer('bug2_1793118718510@gmail.com', '', '', 'b2_1793118718510');
console.log('Result:', res);
