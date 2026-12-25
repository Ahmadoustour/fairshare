/**
 * Shared client-side authentication validation helpers.
 * Consolidates email, username, and password validation across AuthScreen and AccountSecurityView.
 */

import { asciiToLowerCase } from './canonicalEmail';

export function isValidEmailFormat(val: string): boolean {
  const raw = String(val || '').trim();
  if (!raw || raw.length < 6 || raw.length > 128) return false;
  if (raw.includes('..')) return false;
  const regex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  if (!regex.test(raw)) return false;
  const parts = raw.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64) return false;
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return false;
  const tld = domain.split('.').pop();
  return Boolean(tld && tld.length >= 2 && /^[a-zA-Z]{2,}$/.test(tld));
}

export const DISPOSABLE_EMAIL_DOMAIN_PATTERNS = [
  'tempmail', 'temp-mail', 'yopmail', 'mailinator', '10minutemail', 'guerrillamail',
  'sharklasers', 'trashmail', 'dispostable', 'getairmail', 'mytemp.email', 'fakemail',
  'mohmal', 'throwawaymail', 'crazymailing', 'nada.ltd', 'inboxkitten', 'burnermail',
];

export const TRUSTED_EMAIL_DOMAINS_CLIENT: ReadonlySet<string> = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'yahoo.com', 'icloud.com', 'proton.me', 'protonmail.com',
]);

export function isDisposableEmailClient(email: string): boolean {
  const clean = asciiToLowerCase(String(email || '').trim());
  const domain = (clean.split('@')[1] || '').trim();
  if (!domain || TRUSTED_EMAIL_DOMAINS_CLIENT.has(domain)) return false;
  return DISPOSABLE_EMAIL_DOMAIN_PATTERNS.some((pattern) => domain.includes(pattern));
}

export function validateUsernameFormat(
  val: string,
  isArabic: boolean = true
): { valid: boolean; message: string | null } {
  const clean = String(val || '').trim();
  if (!clean) return { valid: false, message: null };
  if (clean.length < 3) {
    return {
      valid: false,
      message: isArabic ? 'يجب أن يتكون اسم المستخدم من 3 أحرف على الأقل' : 'Username must be at least 3 characters',
    };
  }
  if (clean.length > 25) {
    return {
      valid: false,
      message: isArabic ? 'اسم المستخدم يجب ألا يتجاوز 25 حرفاً' : 'Username must not exceed 25 characters',
    };
  }
  if (!/^[a-zA-Z0-9._]+$/.test(clean)) {
    return {
      valid: false,
      message: isArabic
        ? 'اسم المستخدم: أحرف إنجليزية وأرقام ونقاط أو شرطة سفلية فقط بدون مسافات'
        : 'Username: English letters, numbers, dots, or underscores only without spaces',
    };
  }
  if (!/^[a-zA-Z0-9]/.test(clean)) {
    return {
      valid: false,
      message: isArabic ? 'يجب أن يبدأ اسم المستخدم بحرف إنجليزي أو رقم' : 'Username must start with an English letter or number',
    };
  }
  if (/[._]$/.test(clean)) {
    return {
      valid: false,
      message: isArabic ? 'لا يمكن أن ينتهي اسم المستخدم بنقطة أو شرطة سفلية' : 'Username cannot end with a dot or underscore',
    };
  }
  if (/\.\./.test(clean) || /__/.test(clean)) {
    return {
      valid: false,
      message: isArabic ? 'لا يمكن تكرار النقاط أو الشرطات المتتالية' : 'Consecutive dots or underscores are not allowed',
    };
  }
  return { valid: true, message: null };
}

export interface PasswordValidationResult {
  valid: boolean;
  message: string | null;
  hasMinLength: boolean;
  hasMaxLength: boolean;
  hasLower: boolean;
  hasUpper: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
  classCount: number;
  has3Types: boolean;
  noUserOrEmail: boolean;
}

export function validatePasswordClient(
  pwd: string,
  uName?: string,
  uEmail?: string,
  isArabic: boolean = true
): PasswordValidationResult {
  const clean = String(pwd || '');
  const hasMinLength = clean.length >= 8;
  const hasMaxLength = clean.length <= 64;
  const hasLower = /[a-z]/.test(clean);
  const hasUpper = /[A-Z]/.test(clean);
  const hasNumber = /[0-9]/.test(clean);
  const hasSymbol = /[\p{P}\p{S} ]/u.test(clean);
  const classCount = (hasLower ? 1 : 0) + (hasUpper ? 1 : 0) + (hasNumber ? 1 : 0) + (hasSymbol ? 1 : 0);
  const has3Types = classCount >= 3;

  const lower = clean.normalize('NFKC').toLowerCase();
  const uNorm = (uName || '').trim().normalize('NFKC').toLowerCase();
  const uClean = uNorm.replace(/[^a-z0-9]/g, '');
  const eNorm = uEmail && uEmail.includes('@')
    ? uEmail.split('@')[0].trim().normalize('NFKC').toLowerCase()
    : '';
  const eClean = eNorm.replace(/[^a-z0-9]/g, '');
  const containsUsername = Boolean((uNorm.length >= 3 && lower.includes(uNorm)) || (uClean.length >= 3 && lower.includes(uClean)));
  const containsEmail = Boolean((eNorm.length >= 3 && lower.includes(eNorm)) || (eClean.length >= 3 && lower.includes(eClean)));
  const noUserOrEmail = !containsUsername && !containsEmail;

  const base = {
    hasMinLength,
    hasMaxLength,
    hasLower,
    hasUpper,
    hasNumber,
    hasSymbol,
    classCount,
    has3Types,
    noUserOrEmail,
  };

  if (!clean) {
    return { ...base, valid: false, message: isArabic ? 'كلمة المرور مطلوبة' : 'Password is required' };
  }
  if (!hasMinLength) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'يجب أن لا تقل كلمة المرور عن 8 خانات'
        : 'Password must be at least 8 characters',
    };
  }
  if (!hasMaxLength) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'كلمة المرور طويلة جداً (الحد الأقصى 64 خانة)'
        : 'Password is too long (maximum 64 characters)',
    };
  }
  if (!/[a-zA-Z]/.test(clean)) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'يجب أن تحتوي كلمة المرور على حرف إنجليزي واحد على الأقل'
        : 'Password must contain at least one English letter',
    };
  }
  if (!hasNumber) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل'
        : 'Password must contain at least one number',
    };
  }
  if (!has3Types) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'يجب أن تحتوي كلمة المرور على 3 أنواع من: أحرف كبيرة، صغيرة، أرقام، رموز'
        : 'Password must contain at least 3 character classes (uppercase, lowercase, numbers, symbols)',
    };
  }
  if (containsUsername) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'لا يجوز تضمين اسم المستخدم كجزء من كلمة المرور'
        : 'Cannot include username in password',
    };
  }
  if (containsEmail) {
    return {
      ...base,
      valid: false,
      message: isArabic
        ? 'لا يجوز تضمين البريد الإلكتروني كجزء من كلمة المرور'
        : 'Cannot include email in password',
    };
  }

  return { ...base, valid: true, message: null };
}

export function normalizeOtpDigits(val: string, maxLength: number = 6): string {
  const mapped = String(val || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0))
    .replace(/[\uFF10-\uFF19]/g, (c) => String(c.charCodeAt(0) - 0xFF10));
  return mapped.replace(/\D/g, '').slice(0, maxLength);
}

export function formatOtpCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `00:${s < 10 ? '0' : ''}${s}`;
}

