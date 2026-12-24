/**
 * Email Canonicalization Utility
 * Normalizes email addresses, with full Google/Gmail inbox unification:
 * - Case insensitive (lowercase)
 * - Leading and trailing whitespace trimmed
 * - In Gmail & Googlemail: all dots are ignored (e.g. user.name@gmail.com == username@gmail.com)
 * - In Gmail & Googlemail: plus addressing / tags are ignored (e.g. user+tag@gmail.com == user@gmail.com)
 * - googlemail.com is unified to gmail.com
 */

export function asciiToLowerCase(str: string): string {
  return str.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

export function canonicalizeEmail(email: string | undefined | null): string {
  if (!email) return '';
  const clean = asciiToLowerCase(String(email).trim());
  if (!clean.includes('@')) return clean;

  const parts = clean.split('@');
  if (parts.length !== 2) return clean;

  let [local, domain] = parts;
  local = local.trim();
  domain = domain.trim();

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.split('+')[0].replace(/\./g, '');
    domain = 'gmail.com';
  }

  return `${local}@${domain}`;
}

export function areEmailsEqual(email1: string | undefined | null, email2: string | undefined | null): boolean {
  if (!email1 || !email2) return false;
  const c1 = asciiToLowerCase(String(email1).trim());
  const c2 = asciiToLowerCase(String(email2).trim());
  if (c1 === c2) return true;

  const canon1 = canonicalizeEmail(c1);
  const canon2 = canonicalizeEmail(c2);
  return Boolean(canon1 && canon2 && canon1 === canon2);
}
