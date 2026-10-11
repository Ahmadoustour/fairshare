process.env.DISABLE_HMR = 'true';

import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import nodemailer from 'nodemailer';

const getDirname = (): string => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {}
  return process.cwd();
};
const __dirname: string = getDirname();

// Load local .env file variables if present
const envFilePath = path.join(__dirname, '.env');
if (fs.existsSync(envFilePath)) {
  try {
    const rawEnv = fs.readFileSync(envFilePath, 'utf-8');
    for (const rawLine of rawEnv.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx > 0) {
        const k = line.substring(0, eqIdx).trim();
        let v = line.substring(eqIdx + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (!process.env[k]) {
          process.env[k] = v;
        }
      }
    }
  } catch {
    // Ignore .env read errors
  }
}

const app = express();
const server = http.createServer(app);
const portArgIdx = process.argv.indexOf('--port');
const portFromArgs = portArgIdx !== -1 && process.argv[portArgIdx + 1] ? Number(process.argv[portArgIdx + 1]) : null;
const PORT = process.env.PORT ? Number(process.env.PORT) : (portFromArgs || 3000);

app.use((req, res, next) => {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try {
        req.body = JSON.parse(req.body);
      } catch {}
    }
    (req as any)._body = true;
    return next();
  }
  next();
});

app.use((req, res, next) => {
  if ((req as any)._body) {
    return next();
  }
  express.json({ limit: '20mb' })(req, res, next);
});

app.use((req, res, next) => {
  if ((req as any)._body) {
    return next();
  }
  express.urlencoded({ extended: true, limit: '20mb' })(req, res, next);
});

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-requested-with, x-forwarded-uri');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Normalization middleware for Vercel URL rewrites
app.use((req, res, next) => {
  let forwardedUri = (req.headers['x-forwarded-uri'] || 
                      req.headers['x-vercel-original-url'] || 
                      req.headers['x-matched-path']) as string | undefined;
  if (!forwardedUri && typeof req.url === 'string' && req.url.includes('__url=')) {
    try {
      const u = new URL(req.url, 'http://localhost');
      forwardedUri = u.searchParams.get('__url') || undefined;
    } catch {}
  }
  if (forwardedUri && (req.url === '/api' || req.url === '/' || req.url.startsWith('/api?'))) {
    req.url = forwardedUri;
  } else if (req.query && req.query.__url) {
    req.url = String(req.query.__url);
  }

  // Populate req.query from rewritten or direct URL search parameters
  try {
    const rawTarget = req.url || forwardedUri || '';
    if (rawTarget.includes('?')) {
      const parsed = new URL(rawTarget, 'http://localhost');
      req.query = req.query || {};
      for (const [k, v] of parsed.searchParams.entries()) {
        if (!req.query[k]) {
          req.query[k] = v;
        }
      }
    }
  } catch {}

  next();
});

import os from 'os';

const isVercel = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const ROOT_SERVER_DATA = path.join(process.cwd(), 'server-data');
const DATA_DIR = isVercel
  ? path.join(os.tmpdir(), 'fairshare-server-data')
  : fs.existsSync(ROOT_SERVER_DATA)
    ? ROOT_SERVER_DATA
    : path.join(__dirname, 'server-data');

try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[Storage] Warning initializing storage directory:', e);
}

const USERS_FILE = path.join(DATA_DIR, 'users.json');
const LEDGERS_FILE = path.join(DATA_DIR, 'ledgers.json');
const BUNDLED_USERS_FILE = fs.existsSync(path.join(ROOT_SERVER_DATA, 'users.json'))
  ? path.join(ROOT_SERVER_DATA, 'users.json')
  : path.join(__dirname, 'server-data', 'users.json');
const BUNDLED_LEDGERS_FILE = fs.existsSync(path.join(ROOT_SERVER_DATA, 'ledgers.json'))
  ? path.join(ROOT_SERVER_DATA, 'ledgers.json')
  : path.join(__dirname, 'server-data', 'ledgers.json');

interface ServerUser {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  createdAt: string;
  emailVerified?: boolean;
  walletCash?: number;
  preferredCurrency?: string;
  walletCurrency?: string;
  secondaryCurrency?: string;
}

interface ServerLedgerEntry {
  contacts: any[];
  transactions: any[];
  walletCash: number;
  currency?: string;
  walletCurrency?: string;
  secondaryCurrency?: string;
  updatedAt: string;
}

let memoryUsers: ServerUser[] | null = null;
let memoryLedgers: Record<string, ServerLedgerEntry> | null = null;

function getUsers(): ServerUser[] {
  if (Array.isArray(memoryUsers) && memoryUsers.length > 0) {
    return [...memoryUsers];
  }

  const usersMap = new Map<string, ServerUser>();

  // 1. Read directly from disk files first for authoritative source of truth
  const targetFiles = Array.from(new Set([
    USERS_FILE,
    path.join(ROOT_SERVER_DATA, 'users.json'),
    path.join(process.cwd(), 'api', 'server-data', 'users.json'),
    path.join(__dirname, 'server-data', 'users.json'),
  ]));

  for (const filePath of targetFiles) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const u of parsed) {
            if (u && (u.id || u.username || u.email)) {
              const uId = String(u.id || '').trim().toLowerCase();
              const uEmail = String(u.email || '').trim().toLowerCase();
              const uUser = String(u.username || '').trim().toLowerCase().replace(/^@+/, '');

              // Check if already in usersMap by ID, canonical email, or username
              let matchedKey: string | null = null;
              for (const [k, existing] of usersMap.entries()) {
                if (
                  (uId && existing.id && existing.id.toLowerCase() === uId) ||
                  (uEmail && existing.email && areEmailsEqual(existing.email, uEmail)) ||
                  (uUser && existing.username && existing.username.toLowerCase().replace(/^@+/, '') === uUser)
                ) {
                  matchedKey = k;
                  break;
                }
              }

              if (matchedKey) {
                const prev = usersMap.get(matchedKey)!;
                usersMap.set(matchedKey, {
                  ...u,
                  ...prev,
                  id: prev.id || u.id,
                  username: prev.username || u.username,
                  email: prev.email || u.email,
                  emailVerified: prev.emailVerified !== undefined ? prev.emailVerified : u.emailVerified,
                });
              } else {
                const primaryKey = uId ? `id:${uId}` : (uEmail ? `email:${canonicalizeEmail(uEmail)}` : `user:${uUser}`);
                usersMap.set(primaryKey, u);
              }
            }
          }
        }
      }
    } catch {}
  }

  const result = Array.from(usersMap.values());
  memoryUsers = result;
  return [...result];
}

function saveUsers(users: ServerUser[]) {
  // Strictly deduplicate users before saving to prevent any duplicates across ID, Email, or Username
  const uniqueUsers: ServerUser[] = [];
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  const seenUsernames = new Set<string>();

  for (const u of users) {
    if (!u) continue;
    const cleanId = String(u.id || '').trim().toLowerCase();
    const cleanEmail = String(u.email || '').trim().toLowerCase();
    const canonEmail = cleanEmail ? canonicalizeEmail(cleanEmail) : '';
    const cleanUser = String(u.username || '').trim().toLowerCase().replace(/^@+/, '');

    if (cleanId && seenIds.has(cleanId)) continue;
    if (canonEmail && seenEmails.has(canonEmail)) continue;
    if (cleanUser && seenUsernames.has(cleanUser)) continue;

    if (cleanId) seenIds.add(cleanId);
    if (canonEmail) seenEmails.add(canonEmail);
    if (cleanUser) seenUsernames.add(cleanUser);
    uniqueUsers.push(u);
  }

  memoryUsers = [...uniqueUsers];
  const payload = JSON.stringify(uniqueUsers, null, 2);

  const writeTarget = (filePath: string) => {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, payload, 'utf-8');
    } catch (err) {
      console.warn(`[Storage Warning] Failed to save users to ${filePath}:`, err);
    }
  };

  writeTarget(USERS_FILE);
  if (ROOT_SERVER_DATA) writeTarget(path.join(ROOT_SERVER_DATA, 'users.json'));
  writeTarget(path.join(process.cwd(), 'api', 'server-data', 'users.json'));
  writeTarget(path.join(__dirname, 'server-data', 'users.json'));
}

function getLedgers(): Record<string, ServerLedgerEntry> {
  if (memoryLedgers && Object.keys(memoryLedgers).length > 0) {
    return { ...memoryLedgers };
  }

  const targetFiles = [
    LEDGERS_FILE,
    BUNDLED_LEDGERS_FILE,
    path.join(ROOT_SERVER_DATA, 'ledgers.json'),
    path.join(process.cwd(), 'api', 'server-data', 'ledgers.json'),
    path.join(__dirname, 'server-data', 'ledgers.json'),
  ];

  for (const filePath of targetFiles) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const data = JSON.parse(raw);
        if (typeof data === 'object' && data !== null && Object.keys(data).length > 0) {
          memoryLedgers = data;
          return { ...memoryLedgers };
        }
      }
    } catch {}
  }

  memoryLedgers = memoryLedgers || {};
  return { ...memoryLedgers };
}

function saveLedgers(ledgers: Record<string, ServerLedgerEntry>) {
  memoryLedgers = { ...ledgers };
  const payload = JSON.stringify(ledgers, null, 2);

  const writeTarget = (filePath: string) => {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(filePath, payload, 'utf-8');
    } catch (err) {
      console.warn(`[Storage Warning] Failed to save ledgers to ${filePath}:`, err);
    }
  };

  writeTarget(LEDGERS_FILE);
  if (ROOT_SERVER_DATA) writeTarget(path.join(ROOT_SERVER_DATA, 'ledgers.json'));
  writeTarget(path.join(process.cwd(), 'api', 'server-data', 'ledgers.json'));
  writeTarget(path.join(__dirname, 'server-data', 'ledgers.json'));
}

// Email Transporter Config & OTP System
let cachedTransporter: any = null;

function getMailTransporter() {
  if (cachedTransporter && !isVercel) {
    return cachedTransporter;
  }

  const user = (
    process.env.SMTP_USER ||
    process.env.SMTP_USERNAME ||
    process.env.GMAIL_USER ||
    process.env.GMAIL_EMAIL ||
    process.env.EMAIL_USER ||
    process.env.MAIL_USER ||
    process.env.MAIL_USERNAME ||
    ''
  ).trim();

  const pass = (
    process.env.SMTP_PASS ||
    process.env.SMTP_PASSWORD ||
    process.env.GMAIL_PASS ||
    process.env.GMAIL_PASSWORD ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.EMAIL_PASS ||
    process.env.EMAIL_PASSWORD ||
    process.env.MAIL_PASS ||
    process.env.MAIL_PASSWORD ||
    ''
  ).replace(/\s+/g, '');

  if (!user || !pass) {
    return null;
  }

  const rawHost = (process.env.SMTP_HOST || process.env.GMAIL_HOST || '').trim();
  const host = rawHost || (user.includes('@gmail.com') ? 'smtp.gmail.com' : 'smtp.gmail.com');
  const isGmail = host.includes('gmail.com');
  const rawPort = process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : 0;
  const isSecure = process.env.SMTP_SECURE === 'true' || rawPort === 465 || (!rawPort && isGmail);
  const port = rawPort || (isSecure ? 465 : 587);

  if (isGmail && (!rawPort || rawPort === 465)) {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user, pass },
      tls: {
        rejectUnauthorized: false,
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 12000,
    });
    if (!isVercel) cachedTransporter = transporter;
    return transporter;
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: isSecure,
    pool: false,
    auth: { user, pass },
    tls: {
      rejectUnauthorized: false,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 12000,
  });
  if (!isVercel) cachedTransporter = transporter;
  return transporter;
}

interface PendingRegistration {
  userData: {
    id?: string;
    username: string;
    email: string;
    password: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
  };
  otp: string;
  expiresAt: number;
  lastSentAt: number;
}

interface PendingPasswordReset {
  userId: string;
  email: string;
  otp: string;
  expiresAt: number;
}

interface PendingEmailChange {
  userId: string;
  username?: string;
  oldEmail: string;
  newEmail: string;
  otp: string;
  expiresAt: number;
  isUnverifiedAccount?: boolean;
}

interface PendingEmailVerification {
  userId: string;
  email: string;
  otp: string;
  expiresAt: number;
}

const pendingRegistrations = new Map<string, PendingRegistration>();
const pendingPasswordResets = new Map<string, PendingPasswordReset>();
const pendingEmailChanges = new Map<string, PendingEmailChange>();
const pendingEmailVerifications = new Map<string, PendingEmailVerification>();

function canonicalizeEmail(email: string | undefined | null): string {
  if (!email) return '';
  const clean = String(email).trim().toLowerCase();
  if (!clean.includes('@')) return clean;

  const parts = clean.split('@');
  if (parts.length !== 2) return clean;

  let [local, domain] = parts;
  local = local.trim();
  domain = domain.trim();

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/[\._\-]/g, '').split('+')[0];
    domain = 'gmail.com';
  }

  return `${local}@${domain}`;
}

function areEmailsEqual(email1: string | undefined | null, email2: string | undefined | null): boolean {
  if (!email1 || !email2) return false;
  const c1 = String(email1).trim().toLowerCase();
  const c2 = String(email2).trim().toLowerCase();
  if (c1 === c2) return true;

  const canon1 = canonicalizeEmail(c1);
  const canon2 = canonicalizeEmail(c2);
  return Boolean(canon1 && canon2 && canon1 === canon2);
}

// Server-wide rate limiting to enforce strict 60s cooldown per user/email across all OTP sending actions
const otpRateLimits = new Map<string, number>();

function checkAndSetOtpRateLimit(identifiers: (string | undefined | null)[], cooldownSec = 60): { allowed: boolean; remainingSec: number } {
  const now = Date.now();
  let maxRemaining = 0;
  const cleanKeys: string[] = [];

  for (const id of identifiers) {
    if (!id) continue;
    const clean = String(id).trim().toLowerCase();
    if (!clean) continue;
    cleanKeys.push(clean);
    if (clean.includes('@')) {
      const canon = canonicalizeEmail(clean);
      if (canon && canon !== clean) cleanKeys.push(canon);
    }
  }

  for (const k of cleanKeys) {
    const last = otpRateLimits.get(k) || 0;
    const elapsed = (now - last) / 1000;
    if (elapsed < cooldownSec) {
      const rem = Math.ceil(cooldownSec - elapsed);
      if (rem > maxRemaining) maxRemaining = rem;
    }
  }

  if (maxRemaining > 0) {
    return { allowed: false, remainingSec: maxRemaining };
  }

  for (const k of cleanKeys) {
    otpRateLimits.set(k, now);
  }
  return { allowed: true, remainingSec: 0 };
}

const PENDING_REG_FILE = path.join(DATA_DIR, 'pending_registrations.json');

function getStoredPendingRegistrations(): Record<string, PendingRegistration> {
  try {
    if (fs.existsSync(PENDING_REG_FILE)) {
      return JSON.parse(fs.readFileSync(PENDING_REG_FILE, 'utf-8'));
    }
  } catch {}
  return {};
}

function saveStoredPendingRegistration(email: string, data: PendingRegistration) {
  try {
    const all = getStoredPendingRegistrations();
    all[email] = data;
    fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(all, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Storage Error] Failed to write pending registration:', err);
  }
}

function deleteStoredPendingRegistration(email: string) {
  try {
    const all = getStoredPendingRegistrations();
    delete all[email];
    fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(all, null, 2), 'utf-8');
  } catch {}
}

function cleanFromAddress(user: string, envFrom?: string): string {
  if (!envFrom || !envFrom.trim()) {
    return `"FairShare" <${user || 'noreply@fairshare.app'}>`;
  }
  let cleaned = envFrom.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned.includes('<') && cleaned.includes('@')) {
    return `"FairShare" <${cleaned}>`;
  }
  return cleaned;
}

function validateEmail(email: string): { valid: boolean; error?: string } {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return { valid: false, error: 'البريد الإلكتروني مطلوب' };
  if (clean.length < 6 || clean.length > 128) {
    return { valid: false, error: 'طول البريد الإلكتروني غير صالح (بين 6 و 128 حرفاً)' };
  }
  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  if (!emailRegex.test(clean) || clean.includes('..')) {
    return { valid: false, error: 'صيغة البريد الإلكتروني غير صحيحة، يرجى كتابة بريد صالح (مثال: name@domain.com)' };
  }
  const parts = clean.split('@');
  if (parts.length !== 2) return { valid: false, error: 'صيغة البريد الإلكتروني غير صحيحة' };
  const [local, domain] = parts;
  if (!local || local.length > 64) return { valid: false, error: 'اسم صندوق البريد غير صالح' };
  if (!domain.includes('.') || domain.endsWith('.') || domain.startsWith('.')) {
    return { valid: false, error: 'نطاق البريد الإلكتروني غير صالح (مثال: gmail.com)' };
  }
  const tld = domain.split('.').pop();
  if (!tld || tld.length < 2 || !/^[a-zA-Z]{2,}$/.test(tld)) {
    return { valid: false, error: 'امتداد نطاق البريد غير صالح (مثال: .com)' };
  }
  return { valid: true };
}

function validateUsername(username: string): { valid: boolean; error?: string } {
  const clean = String(username || '').trim();
  if (!clean) return { valid: false, error: 'اسم المستخدم مطلوب' };
  if (clean.length < 3) return { valid: false, error: 'اسم المستخدم يجب أن يتكون من 3 أحرف على الأقل' };
  if (clean.length > 25) return { valid: false, error: 'اسم المستخدم يجب ألا يتجاوز 25 حرفاً' };
  if (!/^[a-zA-Z0-9._]+$/.test(clean)) {
    return { valid: false, error: 'اسم المستخدم يجب أن يحتوي على أحرف إنجليزية وأرقام ونقاط أو شرطة سفلية فقط بدون مسافات' };
  }
  if (!/^[a-zA-Z0-9]/.test(clean)) {
    return { valid: false, error: 'يجب أن يبدأ اسم المستخدم بحرف إنجليزي أو رقم' };
  }
  if (/[._]$/.test(clean)) {
    return { valid: false, error: 'لا يمكن أن ينتهي اسم المستخدم بنقطة أو شرطة سفلية' };
  }
  if (/\.\./.test(clean) || /__/.test(clean)) {
    return { valid: false, error: 'لا يمكن تكرار النقاط أو الشرطات المتتالية في اسم المستخدم' };
  }
  return { valid: true };
}

function validatePassword(password: string): { valid: boolean; error?: string } {
  const clean = String(password || '');
  if (!clean) return { valid: false, error: 'كلمة المرور مطلوبة' };
  if (clean.length < 8) return { valid: false, error: 'يجب أن تتكون كلمة المرور من 8 خانات على الأقل' };
  if (clean.length > 64) return { valid: false, error: 'كلمة المرور طويلة جداً (الحد الأقصى 64 خانة)' };
  if (!/[a-zA-Z]/.test(clean)) {
    return { valid: false, error: 'يجب أن تحتوي كلمة المرور على حرف إنجليزي واحد على الأقل' };
  }
  if (!/[0-9]/.test(clean)) {
    return { valid: false, error: 'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل' };
  }
  return { valid: true };
}

interface SendOtpResult {
  sent: boolean;
  error?: string;
}

async function sendEmailOtp(
  toEmail: string,
  subject: string,
  code: string,
  purposeAr: string,
  purposeEn: string
): Promise<SendOtpResult> {
  const cleanEmail = String(toEmail || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { sent: false, error: 'البريد الإلكتروني المستلم غير صالح' };
  }

  console.log(`[FairShare Mailer] Sending verification email to <${cleanEmail}>`);

  const transporter = getMailTransporter();
  if (!transporter) {
    return {
      sent: false,
      error: 'تعذر الاتصال بخادم البريد الإلكتروني. يرجى التأكد من ضبط متغيرات SMTP (SMTP_USER و SMTP_PASS).',
    };
  }

  try {
    const user = (process.env.SMTP_USER || process.env.GMAIL_USER || process.env.GMAIL_EMAIL || process.env.EMAIL_USER || '').trim();
    const fromAddr = cleanFromAddress(user, process.env.SMTP_FROM || process.env.GMAIL_FROM || process.env.EMAIL_FROM);
    const sendPromise = transporter.sendMail({
      from: fromAddr,
      replyTo: user,
      to: cleanEmail,
      subject,
      text: `${subject}\n\nرمز التحقق: ${code}\n\n${purposeAr}\n\n${purposeEn}`,
      html: `
        <div dir="rtl" style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #0B0E14; color: #F8FAFC; border-radius: 20px; overflow: hidden; border: 1px solid #1E293B;">
          <div style="background: linear-gradient(135deg, #059669, #0D9488); padding: 24px; text-align: center;">
            <h1 style="margin: 0; color: #FFFFFF; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">FairShare</h1>
            <p style="margin: 6px 0 0 0; color: #E6FFFA; font-size: 13px;">تطبيق إدارة المصاريف والديون الذكي</p>
          </div>
          <div style="padding: 28px 24px;">
            <h2 style="font-size: 18px; font-weight: 700; color: #F1F5F9; margin-top: 0;">${subject}</h2>
            <p style="font-size: 14px; color: #94A3B8; line-height: 1.6;">${purposeAr}</p>
            
            <div style="margin: 28px 0; background: #121622; border: 1px dashed #10B981; border-radius: 16px; padding: 20px; text-align: center;">
              <span style="font-family: monospace; font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #10B981;">${code}</span>
            </div>

            <p style="font-size: 12px; color: #64748B; line-height: 1.5; margin-bottom: 0;">
              • مدة صلاحية هذا الرمز هي 15 دقيقة.<br/>
              • لا تشارك هذا الرمز مع أي شخص لحماية أمان حسابك.<br/>
              • إذا لم تطلب هذا الإجراء، يمكنك تجاهل هذه الرسالة بأمان.
            </p>
          </div>
          <div style="background: #080A0F; padding: 14px; text-align: center; border-top: 1px solid #1E293B; font-size: 11px; color: #475569;">
            ${purposeEn}
          </div>
        </div>
      `,
    });

    // Guard against unhandled rejections if race times out first
    sendPromise.catch((err: any) => {
      console.warn('[FairShare SMTP Background Warning]', err?.message);
    });

    const timeoutPromise = new Promise<{ isTimeout: true }>((resolve) =>
      setTimeout(() => resolve({ isTimeout: true }), 12000)
    );

    const result = await Promise.race([sendPromise, timeoutPromise]);
    if (result && typeof result === 'object' && 'isTimeout' in result) {
      console.warn(`[FairShare SMTP] Mail dispatch to ${cleanEmail} timed out after 12s.`);
      cachedTransporter = null;
      return { sent: false, error: 'استغرق خادم البريد وقتاً أطول من المعتاد للاستجابة (مهلة 12 ثانية)' };
    }

    console.log(`[FairShare SMTP] Mail successfully delivered to ${cleanEmail}`);
    return { sent: true };
  } catch (err: any) {
    console.error(`[FairShare SMTP Error]`, err);
    cachedTransporter = null;
    let errorDetail = err?.message || 'تعذر إرسال البريد حالياً';
    if (err?.code === 'EAUTH' || err?.responseCode === 535) {
      errorDetail = 'خطأ في المصادقة (535): تأكد من صحة البريد وكلمة مرور التطبيقات (App Password) المكونة من 16 حرفاً من حساب Google';
    } else if (err?.code === 'ESOCKET' || err?.code === 'ETIMEDOUT') {
      errorDetail = 'تعذر الاتصال بمنفذ البريد: انتهت مهلة الاتصال بالخادم';
    }
    return { sent: false, error: errorDetail };
  }
}

// Public Firebase configuration endpoint (populated securely from environment variables)
app.get(['/api/config/firebase', '/config/firebase'], (_req, res) => {
  res.json({
    apiKey: process.env.FIREBASE_API_KEY || '',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
    appId: process.env.FIREBASE_APP_ID || '',
    measurementId: process.env.FIREBASE_MEASUREMENT_ID || '',
  });
});

// Comprehensive Server-Wide Email and Username Uniqueness Verification
function isEmailTakenOnServer(
  targetEmail: string,
  excludeUserId?: string,
  excludeEmail?: string,
  excludeUsername?: string
): { taken: boolean; reason?: string } {
  const cleanTarget = String(targetEmail || '').trim().toLowerCase();
  if (!cleanTarget || !cleanTarget.includes('@')) return { taken: false };

  const cleanExId = String(excludeUserId || '').trim().toLowerCase();
  const cleanExEmail = String(excludeEmail || '').trim().toLowerCase();

  // If the target email is explicitly the excluded email (the caller's own email), it is NOT taken
  if (cleanExEmail && areEmailsEqual(cleanExEmail, cleanTarget)) {
    return { taken: false };
  }

  // 1. Check users.json (registered accounts - both verified and unverified)
  const users = getUsers();
  for (const u of users) {
    const uEmail = String(u.email || '').trim().toLowerCase();
    if (!uEmail || !areEmailsEqual(uEmail, cleanTarget)) continue;

    // Strict account isolation: is this the EXACT same account by ID or own email?
    const isSameId = Boolean(cleanExId && u.id && u.id.toLowerCase() === cleanExId);
    const isSameOwnEmail = Boolean(cleanExEmail && areEmailsEqual(uEmail, cleanExEmail));

    if (!isSameId && !isSameOwnEmail) {
      return { taken: true, reason: 'البريد مسجل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)' };
    }
  }

  // 2. Check ledgers.json (sub-accounts synced to the server across all users in _accounts_list)
  try {
    const ledgers = getLedgers();
    for (const [key, entry] of Object.entries(ledgers)) {
      if (key.endsWith('_accounts_list') && entry && Array.isArray(entry.transactions)) {
        for (const acc of entry.transactions) {
          if (!acc) continue;
          const accEmail = String(acc?.email || '').trim().toLowerCase();
          if (!accEmail || !areEmailsEqual(accEmail, cleanTarget)) continue;

          // Check if this sub-account is the SAME account being edited
          const accId = String(acc.id || '').trim().toLowerCase();
          const isSameId = Boolean(cleanExId && accId && accId === cleanExId);
          const isSameOwnEmail = Boolean(cleanExEmail && areEmailsEqual(accEmail, cleanExEmail));

          if (!isSameId && !isSameOwnEmail) {
            return { taken: true, reason: 'مسجل في قائمة حسابات لحساب آخر بالسيرفر' };
          }
        }
      }
    }
  } catch {}

  // 3. Check pending registrations
  try {
    const storedPending = getStoredPendingRegistrations();
    for (const [pEmail, pData] of Object.entries(storedPending || {})) {
      const cleanPEmail = pEmail.toLowerCase().trim();
      const cleanDataEmail = String(pData?.userData?.email || '').toLowerCase().trim();
      if (areEmailsEqual(cleanPEmail, cleanTarget) || areEmailsEqual(cleanDataEmail, cleanTarget)) {
        if (pData?.expiresAt && Date.now() > pData.expiresAt) continue;
        const pId = String(pData?.userData?.id || '').trim().toLowerCase();
        const isSameId = Boolean(cleanExId && pId && pId === cleanExId);
        const isSameEmail = Boolean(cleanExEmail && areEmailsEqual(cleanExEmail, cleanTarget));
        if (isSameId || isSameEmail) continue;
        return { taken: true, reason: 'قيد التسجيل في السيرفر' };
      }
    }
  } catch {}

  // 4. Check active pending email changes
  try {
    for (const [, pChange] of pendingEmailChanges.entries()) {
      if (pChange && pChange.newEmail && areEmailsEqual(pChange.newEmail, cleanTarget)) {
        if (Date.now() > pChange.expiresAt) continue;
        const changeId = String(pChange.userId || '').trim().toLowerCase();
        const isSameId = Boolean(cleanExId && changeId && changeId === cleanExId);
        const isSameOld = Boolean(cleanExEmail && areEmailsEqual(pChange.oldEmail, cleanExEmail));
        const isSameNew = Boolean(cleanExEmail && areEmailsEqual(pChange.newEmail, cleanExEmail));
        if (isSameId || isSameOld || isSameNew) continue;
        return { taken: true, reason: 'طلب تغيير قيد الانتظار لحساب آخر' };
      }
    }
  } catch {}

  // 5. Check active pending email verifications
  try {
    for (const [, pVer] of pendingEmailVerifications.entries()) {
      if (pVer && pVer.email && areEmailsEqual(pVer.email, cleanTarget)) {
        if (Date.now() > pVer.expiresAt) continue;
        const verId = String(pVer.userId || '').trim().toLowerCase();
        const isSameId = Boolean(cleanExId && verId && verId === cleanExId);
        const isSameEmail = Boolean(cleanExEmail && areEmailsEqual(pVer.email, cleanExEmail));
        if (isSameId || isSameEmail) continue;
        return { taken: true, reason: 'طلب توثيق قيد الانتظار لحساب آخر' };
      }
    }
  } catch {}

  return { taken: false };
}

/**
 * Centrally and uniformly updates a user's email server-wide across users.json,
 * ledgers.json sub-accounts, pending_registrations.json, and in-memory caches.
 * Radically purges and unties the old email so it is immediately freed and never orphaned.
 */
function updateUserEmailServerWide(
  targetUserId: string,
  newEmail: string,
  options?: {
    username?: string;
    oldEmail?: string;
    isVerified?: boolean;
    name?: string;
    passwordHash?: string;
  }
): { success: boolean; error?: string; user?: ServerUser } {
  const cleanTargetNew = String(newEmail || '').trim().toLowerCase();
  if (!cleanTargetNew || !cleanTargetNew.includes('@')) {
    return { success: false, error: 'البريد الإلكتروني الجديد غير صالح' };
  }

  const cleanUserId = String(targetUserId || '').trim().toLowerCase();
  let cleanOld = String(options?.oldEmail || '').trim().toLowerCase();
  const cleanUser = String(options?.username || '').trim().toLowerCase().replace(/^@+/, '');

  let users = getUsers();

  // If cleanOld was not provided, discover it from the existing user record
  if (!cleanOld) {
    const existingUser = users.find((u) =>
      (cleanUserId && u.id && u.id.toLowerCase() === cleanUserId) ||
      (cleanUser && u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanUser)
    );
    if (existingUser?.email) {
      cleanOld = String(existingUser.email).trim().toLowerCase();
    }
  }

  // 1. Strict Duplicate Check: ensure cleanTargetNew is not taken by another user
  const takenCheck = isEmailTakenOnServer(cleanTargetNew, cleanUserId, cleanOld, cleanUser);
  if (takenCheck.taken) {
    return {
      success: false,
      error: 'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)',
    };
  }

  // Double check directly against users.json
  const collisionUser = users.find((u) =>
    u && u.email && areEmailsEqual(u.email, cleanTargetNew) &&
    !(
      (cleanUserId && u.id && u.id.toLowerCase() === cleanUserId) ||
      (cleanOld && areEmailsEqual(u.email, cleanOld))
    )
  );
  if (collisionUser) {
    return {
      success: false,
      error: 'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)',
    };
  }

  // 2. Locate or create target user and update email to cleanTargetNew
  let targetUser: ServerUser | undefined;
  for (const u of users) {
    const isTarget = Boolean(
      (cleanUserId && u.id && u.id.toLowerCase() === cleanUserId) ||
      (cleanUser && u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanUser) ||
      (cleanOld && u.email && areEmailsEqual(u.email, cleanOld)) ||
      (targetUserId && u.id && u.id.toLowerCase() === targetUserId.toLowerCase())
    );
    if (isTarget) {
      if (!cleanOld && u.email && !areEmailsEqual(u.email, cleanTargetNew)) {
        cleanOld = String(u.email).trim().toLowerCase();
      }
      u.email = cleanTargetNew;
      if (options?.isVerified !== undefined) u.emailVerified = options.isVerified;
      if (options?.name && !u.name) u.name = options.name;
      if (cleanUser && !u.username) u.username = cleanUser;
      if (options?.passwordHash && !u.passwordHash) u.passwordHash = options.passwordHash;
      targetUser = u;
      break;
    }
  }

  if (!targetUser) {
    targetUser = {
      id: cleanUserId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      username: cleanUser || cleanTargetNew.split('@')[0],
      email: cleanTargetNew,
      passwordHash: options?.passwordHash || '',
      name: options?.name || cleanUser || 'User',
      createdAt: new Date().toISOString(),
      emailVerified: options?.isVerified ?? false,
    };
    users.unshift(targetUser);
  }

  // RADICAL PURGE OF cleanOld FROM users.json:
  // If cleanOld exists, NO user in users.json should retain cleanOld!
  if (cleanOld && !areEmailsEqual(cleanOld, cleanTargetNew)) {
    users = users.filter((u) => {
      if (u === targetUser) return true;
      if (u.email && areEmailsEqual(u.email, cleanOld)) {
        // Any record matching cleanOld is either a duplicate of this account or an orphan; purge it
        return false;
      }
      return true;
    });
  }

  // Deduplicate and save to disk
  saveUsers(users);

  // 3. RADICAL PURGE OF cleanOld FROM ledgers.json AND ALL _accounts_list
  try {
    const ledgers = getLedgers();
    let ledgersChanged = false;

    for (const [key, entry] of Object.entries(ledgers)) {
      if (!entry) continue;

      // Clean _accounts_list
      if (key.endsWith('_accounts_list') && Array.isArray(entry.transactions)) {
        for (const acc of entry.transactions) {
          if (!acc) continue;
          const matchAcc = Boolean(
            (cleanUserId && acc.id && acc.id.toLowerCase() === cleanUserId) ||
            (cleanUser && acc.username && acc.username.toLowerCase().replace(/^@+/, '') === cleanUser) ||
            (cleanOld && acc.email && areEmailsEqual(acc.email, cleanOld))
          );
          if (matchAcc) {
            acc.email = cleanTargetNew;
            if (options?.isVerified !== undefined) {
              acc.emailVerified = options.isVerified;
            }
            ledgersChanged = true;
          }
        }
      }

      // Clean contacts in any ledger
      if (Array.isArray(entry.contacts)) {
        for (const c of entry.contacts) {
          if (c && cleanOld && c.email && areEmailsEqual(c.email, cleanOld)) {
            c.email = cleanTargetNew;
            ledgersChanged = true;
          }
        }
      }

      // Clean transactions in any ledger
      if (Array.isArray(entry.transactions) && !key.endsWith('_accounts_list')) {
        for (const t of entry.transactions) {
          if (!t) continue;
          if (cleanOld && t.payerEmail && areEmailsEqual(t.payerEmail, cleanOld)) {
            t.payerEmail = cleanTargetNew;
            ledgersChanged = true;
          }
          if (cleanOld && t.debtorEmail && areEmailsEqual(t.debtorEmail, cleanOld)) {
            t.debtorEmail = cleanTargetNew;
            ledgersChanged = true;
          }
        }
      }
    }

    // Re-key any ledger entries containing cleanOld so the old email is completely detached
    if (cleanOld && !areEmailsEqual(cleanOld, cleanTargetNew)) {
      for (const key of Object.keys(ledgers)) {
        if (key.includes(cleanOld)) {
          const newKey = key.split(cleanOld).join(cleanTargetNew);
          ledgers[newKey] = ledgers[key];
          delete ledgers[key];
          ledgersChanged = true;
        }
      }
    }

    if (ledgersChanged) {
      saveLedgers(ledgers);
    }
  } catch {}

  // 4. RADICAL PURGE OF cleanOld FROM pending_registrations.json
  try {
    const pAll = getStoredPendingRegistrations();
    let pChanged = false;
    if (cleanOld && pAll[cleanOld]) {
      delete pAll[cleanOld];
      pChanged = true;
    }
    for (const [k, pv] of Object.entries(pAll)) {
      if (cleanOld && areEmailsEqual(k, cleanOld)) {
        delete pAll[k];
        pChanged = true;
      } else if (pv?.userData) {
        if (
          (cleanOld && areEmailsEqual(pv.userData.email, cleanOld)) ||
          (cleanUserId && pv.userData.id && pv.userData.id.toLowerCase() === cleanUserId) ||
          (cleanUser && pv.userData.username && pv.userData.username.toLowerCase().replace(/^@+/, '') === cleanUser)
        ) {
          pv.userData.email = cleanTargetNew;
          pChanged = true;
        }
      }
    }
    if (pChanged) {
      fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(pAll, null, 2), 'utf-8');
    }
  } catch {}

  // 5. Clean up active OTP maps for old and new email
  if (cleanUserId) {
    pendingEmailChanges.delete(cleanUserId);
    pendingEmailVerifications.delete(cleanUserId);
    pendingPasswordResets.delete(cleanUserId);
  }
  if (cleanOld) {
    pendingEmailChanges.delete(cleanOld);
    pendingEmailVerifications.delete(cleanOld);
    pendingPasswordResets.delete(cleanOld);
    pendingRegistrations.delete(cleanOld);
    deleteStoredPendingRegistration(cleanOld);
  }
  pendingEmailChanges.delete(cleanTargetNew);
  pendingEmailVerifications.delete(cleanTargetNew);
  deleteStoredPendingRegistration(cleanTargetNew);

  return { success: true, user: targetUser };
}

function isUsernameTakenOnServer(
  targetUsername: string,
  excludeUserId?: string,
  excludeUsername?: string
): { taken: boolean; reason?: string } {
  const cleanTarget = String(targetUsername || '').trim().toLowerCase().replace(/^@+/, '');
  if (!cleanTarget) return { taken: false };

  const cleanExId = String(excludeUserId || '').trim().toLowerCase();
  const cleanExUser = String(excludeUsername || '').trim().toLowerCase().replace(/^@+/, '');

  // 1. Check users.json
  const users = getUsers();
  for (const u of users) {
    const uName = String(u.username || '').trim().toLowerCase().replace(/^@+/, '');
    if (!uName || uName !== cleanTarget) continue;

    const isSameId = cleanExId && u.id && u.id.toLowerCase() === cleanExId;
    const isSameUser = cleanExUser && uName === cleanExUser;

    if (!isSameId && !isSameUser) {
      return { taken: true, reason: 'اسم المستخدم مسجل لحساب آخر' };
    }
  }

  // 2. Check ledgers.json sub-accounts
  try {
    const ledgers = getLedgers();
    for (const [key, entry] of Object.entries(ledgers)) {
      if (key.endsWith('_accounts_list') && entry && Array.isArray(entry.transactions)) {
        const ownerUserId = key.replace('_accounts_list', '').toLowerCase();
        for (const acc of entry.transactions) {
          const accUser = String(acc?.username || '').trim().toLowerCase().replace(/^@+/, '');
          if (!accUser || accUser !== cleanTarget) continue;

          const isSameId = Boolean(cleanExId && acc.id && acc.id.toLowerCase() === cleanExId);
          const isSameUser = Boolean(cleanExUser && accUser === cleanExUser);

          if (!isSameId && !isSameUser) {
            return { taken: true, reason: 'اسم المستخدم مسجل في أحد الحسابات' };
          }
        }
      }
    }
  } catch {}

  // 3. Check pending registrations
  try {
    const storedPending = getStoredPendingRegistrations();
    for (const [, pData] of Object.entries(storedPending || {})) {
      const pUser = String(pData?.userData?.username || '').toLowerCase().trim().replace(/^@+/, '');
      if (pUser === cleanTarget) {
        if (cleanExUser && cleanExUser === cleanTarget) continue;
        return { taken: true, reason: 'اسم المستخدم قيد التسجيل' };
      }
    }
  } catch {}

  return { taken: false };
}

// 0. CHECK USERNAME & EMAIL AVAILABILITY (Real-time live verification)
app.all(['/api/auth/check-availability', '/auth/check-availability'], (req, res) => {
  try {
    let rawUsername = '';
    let rawEmail = '';
    let rawUserId = '';

    if (req.body && typeof req.body === 'object') {
      if (req.body.username !== undefined) rawUsername = String(req.body.username);
      if (req.body.email !== undefined) rawEmail = String(req.body.email);
      if (req.body.userId !== undefined) rawUserId = String(req.body.userId);
      if (req.body.excludeUserId !== undefined) rawUserId = String(req.body.excludeUserId);
    }
    let rawExcludeEmail = '';
    if (req.body?.excludeEmail) rawExcludeEmail = String(req.body.excludeEmail);
    if (!rawExcludeEmail && req.body?.currentEmail) rawExcludeEmail = String(req.body.currentEmail);
    if (!rawExcludeEmail && req.query?.excludeEmail !== undefined) rawExcludeEmail = String(req.query.excludeEmail);
    if (!rawExcludeEmail && req.query?.currentEmail !== undefined) rawExcludeEmail = String(req.query.currentEmail);

    if (!rawUsername && req.query?.username !== undefined) rawUsername = String(req.query.username);
    if (!rawEmail && req.query?.email !== undefined) rawEmail = String(req.query.email);
    if (!rawUserId && req.query?.userId !== undefined) rawUserId = String(req.query.userId);
    if (!rawUserId && req.query?.excludeUserId !== undefined) rawUserId = String(req.query.excludeUserId);

    // Deep search in originalUrl / url for rewritten query strings (Vercel / Cloud Run proxy support)
    for (const urlTarget of [req.originalUrl, req.url].filter(Boolean)) {
      try {
        const u = new URL(urlTarget, 'http://localhost');
        if (!rawUsername && u.searchParams.get('username')) rawUsername = u.searchParams.get('username')!;
        if (!rawEmail && u.searchParams.get('email')) rawEmail = u.searchParams.get('email')!;
        if (!rawUserId && u.searchParams.get('userId')) rawUserId = u.searchParams.get('userId')!;
        if (!rawUserId && u.searchParams.get('excludeUserId')) rawUserId = u.searchParams.get('excludeUserId')!;
        if (!rawExcludeEmail && u.searchParams.get('excludeEmail')) rawExcludeEmail = u.searchParams.get('excludeEmail')!;
        if (!rawExcludeEmail && u.searchParams.get('currentEmail')) rawExcludeEmail = u.searchParams.get('currentEmail')!;
        const internalUrl = u.searchParams.get('__url');
        if (internalUrl) {
          const u2 = new URL(internalUrl, 'http://localhost');
          if (!rawUsername && u2.searchParams.get('username')) rawUsername = u2.searchParams.get('username')!;
          if (!rawEmail && u2.searchParams.get('email')) rawEmail = u2.searchParams.get('email')!;
          if (!rawUserId && u2.searchParams.get('userId')) rawUserId = u2.searchParams.get('userId')!;
          if (!rawUserId && u2.searchParams.get('excludeUserId')) rawUserId = u2.searchParams.get('excludeUserId')!;
          if (!rawExcludeEmail && u2.searchParams.get('excludeEmail')) rawExcludeEmail = u2.searchParams.get('excludeEmail')!;
          if (!rawExcludeEmail && u2.searchParams.get('currentEmail')) rawExcludeEmail = u2.searchParams.get('currentEmail')!;
        }
      } catch {}
    }

    const cleanUsername = rawUsername.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = rawEmail.trim().toLowerCase();
    const cleanUserId = rawUserId.trim().toLowerCase();
    const cleanExcludeEmail = rawExcludeEmail.trim().toLowerCase();

    if (!cleanUsername && !cleanEmail) {
      return res.status(400).json({
        success: false,
        error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني للتحقق من توفره بالسيرفر',
        serverVerified: false,
        usernameTaken: false,
        emailTaken: false,
      });
    }

    let rawExcludeUsername = '';
    if (req.body?.excludeUsername) rawExcludeUsername = String(req.body.excludeUsername);
    if (!rawExcludeUsername && req.body?.currentUsername) rawExcludeUsername = String(req.body.currentUsername);
    if (!rawExcludeUsername && req.query?.excludeUsername !== undefined) rawExcludeUsername = String(req.query.excludeUsername);
    if (!rawExcludeUsername && req.query?.currentUsername !== undefined) rawExcludeUsername = String(req.query.currentUsername);
    const cleanExcludeUsername = rawExcludeUsername.trim().toLowerCase().replace(/^@+/, '');

    const usernameCheck = cleanUsername ? isUsernameTakenOnServer(cleanUsername, cleanUserId, cleanExcludeUsername) : { taken: false };
    const emailCheck = cleanEmail ? isEmailTakenOnServer(cleanEmail, cleanUserId, cleanExcludeEmail, cleanUsername) : { taken: false };

    return res.json({
      success: true,
      username: cleanUsername,
      usernameChecked: Boolean(cleanUsername),
      usernameTaken: Boolean(usernameCheck.taken),
      email: cleanEmail,
      emailChecked: Boolean(cleanEmail),
      emailTaken: Boolean(emailCheck.taken),
      serverVerified: true,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'خطأ أثناء التحقق من السيرفر',
      username: '',
      usernameChecked: false,
      usernameTaken: false,
      email: '',
      emailChecked: false,
      emailTaken: false,
      serverVerified: false,
    });
  }
});

// 1. REGISTER ROUTE (Direct registration with immediate login access)
app.post(['/api/auth/register-init', '/auth/register-init', '/api/auth/register', '/auth/register', '/api/register', '/register'], async (req, res) => {
  try {
    const { username, email, password, name, phone, age, avatarColor } = req.body || {};

    if (!username || !email || !password || !name) {
      return res.status(400).json({
        success: false,
        error: 'جميع الحقول الأساسية مطلوبة (اسم المستخدم، البريد، كلمة المرور، والاسم)',
      });
    }

    const userVal = validateUsername(username);
    if (!userVal.valid) {
      return res.status(400).json({ success: false, error: userVal.error });
    }

    const emailVal = validateEmail(email);
    if (!emailVal.valid) {
      return res.status(400).json({ success: false, error: emailVal.error });
    }

    const passVal = validatePassword(password);
    if (!passVal.valid) {
      return res.status(400).json({ success: false, error: passVal.error });
    }

    const cleanUsername = String(username).trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = String(email).trim().toLowerCase();

    const users = getUsers();
    const storedPending = getStoredPendingRegistrations();
    const pendingList = Object.values(storedPending || {});

    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    const explicitId = String(req.body.id || req.body.userId || '').trim();

    // Check if this user or credentials already exist on the server
    let existingUser = explicitId ? users.find((u) => u.id.toLowerCase() === explicitId.toLowerCase()) : undefined;
    if (!existingUser && cleanUsername) {
      existingUser = users.find((u) =>
        (u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanUsername) ||
        (u.email && areEmailsEqual(u.email, cleanEmail))
      );
    }

    if (existingUser) {
      return res.status(409).json({
        success: false,
        error: isAr ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.',
      });
    }

    // Strict Username Uniqueness Check: impossible for two users to ever share or re-register the same username!
    const userCheck = isUsernameTakenOnServer(cleanUsername, explicitId);
    if (userCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.',
      });
    }

    // Strict Email Uniqueness Check: impossible for two accounts to share the same email
    const emailCheck = isEmailTakenOnServer(cleanEmail, explicitId, undefined, cleanUsername);
    if (emailCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.',
      });
    }

    // Direct User Creation & Instant Access
    const newUser: ServerUser = {
      id: explicitId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      username: cleanUsername,
      email: cleanEmail,
      passwordHash: String(password).trim(),
      name: String(name).trim(),
      phone: phone ? String(phone).trim() : undefined,
      age: age ? parseInt(String(age), 10) : undefined,
      avatarColor: avatarColor || 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      emailVerified: false,
    };

    users.push(newUser);
    saveUsers(users);

    const safeUser = { ...newUser };
    delete (safeUser as any).passwordHash;
    const token = `tok_${newUser.id}_${Date.now()}`;

    return res.status(201).json({
      success: true,
      user: safeUser,
      token,
      message: isAr ? 'تم إنشاء الحساب بنجاح والدخول مباشرة!' : 'Account created successfully and signed in directly!',
    });
  } catch (err: any) {
    console.error('[Register Catch Error]', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'حدث خطأ غير متوقع أثناء معالجة طلب التسجيل',
    });
  }
});

// 2. SEND VERIFICATION OTP FOR ALREADY LOGGED IN USER (Verify email post-login with 6-digit OTP)
app.post(['/api/auth/send-verify-email-otp', '/auth/send-verify-email-otp'], async (req, res) => {
  try {
    const { userId, email, username } = req.body || {};
    if (!userId && !email) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم أو البريد الإلكتروني مطلوب' });
    }

    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    const users = getUsers();
    const cleanUserId = String(userId || '').trim().toLowerCase();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || req.body?.user?.username || '').trim().toLowerCase().replace(/^@+/, '');

    let user = users.find(
      (u) =>
        (cleanUserId && (u.id.toLowerCase() === cleanUserId || (u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanUserId))) ||
        (cleanUsername && u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanUsername) ||
        (cleanEmail && u.email?.toLowerCase() === cleanEmail)
    );

    const targetEmail = (cleanEmail || user?.email || '').trim().toLowerCase();

    if (!targetEmail || !targetEmail.includes('@')) {
      return res.status(400).json({ success: false, error: isAr ? 'عنوان البريد الإلكتروني غير صالح' : 'Invalid email address' });
    }

    // Check if another different user has this email
    const effectiveUserId = user?.id || userId || cleanUserId || '';
    const effectiveUsername = user?.username || cleanUsername || '';

    // Clear any previous pending verification for this user or targetEmail so it does not conflict
    pendingEmailVerifications.delete(targetEmail);
    if (effectiveUserId) pendingEmailVerifications.delete(effectiveUserId);
    if (cleanUserId) pendingEmailVerifications.delete(cleanUserId);

    const emailCheck = isEmailTakenOnServer(targetEmail, effectiveUserId, targetEmail, effectiveUsername);
    if (emailCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr
          ? 'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر، لا يمكن توثيقه لهذا الحساب.'
          : 'This email is already registered to another account on the server',
      });
    }

    if (user?.emailVerified && user.email?.toLowerCase() === targetEmail) {
      return res.json({ success: true, message: isAr ? 'البريد الإلكتروني موثق ومؤكد بالفعل ✓' : 'Email is already verified ✓' });
    }

    const rateLimit = checkAndSetOtpRateLimit([userId, cleanUserId, cleanEmail, targetEmail, cleanUsername, user?.id]);
    if (!rateLimit.allowed) {
      return res.status(200).json({
        success: false,
        error: isAr
          ? `يرجى الانتظار ${rateLimit.remainingSec} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${rateLimit.remainingSec}s before requesting a new code`,
        remainingSeconds: rateLimit.remainingSec,
      });
    }

    // If user is not yet in users.json (e.g. offline account now verifying email), register them
    if (!user) {
      user = {
        id: userId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        username: cleanUsername || targetEmail.split('@')[0],
        email: targetEmail,
        passwordHash: '',
        name: req.body?.name || cleanUsername || targetEmail.split('@')[0],
        createdAt: new Date().toISOString(),
        emailVerified: false,
      };
      users.push(user);
      saveUsers(users);
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    // Store under userId, cleanUserId, and targetEmail to ensure rock-solid lookup
    const pendingData = {
      userId: user.id || userId || cleanUserId || targetEmail,
      username: cleanUsername || user.username || '',
      email: targetEmail,
      otp,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };

    if (user.id) pendingEmailVerifications.set(user.id, pendingData);
    if (cleanUserId && cleanUserId !== user.id) pendingEmailVerifications.set(cleanUserId, pendingData);
    pendingEmailVerifications.set(targetEmail, pendingData);

    const mailRes = await sendEmailOtp(
      targetEmail,
      `${otp} هو رمز تأكيد بريدك في FairShare`,
      otp,
      'طلب تأكيد البريد الإلكتروني لحسابك في FairShare. استخدم رمز التحقق التالي لتأكيد ملكية البريد:',
      'Please use the 6-digit code above to verify your email address.'
    );

    if (!mailRes.sent) {
      return res.status(400).json({
        success: false,
        error: mailRes.error ? `تعذر إرسال رمز التحقق: ${mailRes.error}` : (isAr ? 'تعذر إرسال رمز التحقق عبر البريد حالياً، يرجى المحاولة بعد قليل.' : 'Could not send verification code via email, please try again.'),
      });
    }

    return res.json({
      success: true,
      message: isAr
        ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح (يرجى مراجعة صندوق الوارد ومجلد Spam)'
        : '6-digit verification code sent to your email successfully (check Inbox and Spam)',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في معالجة طلب التأكيد' });
  }
});

// 3. CONFIRM EMAIL VERIFICATION OTP (After user enters 6-digit OTP inside app)
app.post(['/api/auth/confirm-verify-email-otp', '/auth/confirm-verify-email-otp'], (req, res) => {
  try {
    const { userId, email, otp } = req.body || {};
    if ((!userId && !email) || !otp) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم ورمز التحقق مطلوبان' });
    }

    const cleanOtp = String(otp).trim();
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    
    // Look up by userId or email
    let pending = (userId && pendingEmailVerifications.get(userId)) || (cleanEmail && pendingEmailVerifications.get(cleanEmail));

    if (!pending) {
      return res.status(400).json({
        success: false,
        error: 'طلب التحقق غير موجود أو انتهت صلاحيته، يرجى طلب رمز جديد',
      });
    }

    if (Date.now() > pending.expiresAt) {
      if (userId) pendingEmailVerifications.delete(userId);
      if (cleanEmail) pendingEmailVerifications.delete(cleanEmail);
      if (pending.email) pendingEmailVerifications.delete(pending.email);
      return res.status(400).json({
        success: false,
        error: 'انتهت صلاحية رمز التحقق (15 دقيقة)، يرجى طلب رمز جديد',
      });
    }

    if (pending.otp.trim() !== cleanOtp) {
      return res.status(400).json({
        success: false,
        error: 'رمز التحقق غير صحيح، يرجى التأكد من الرمز المكون من 6 أرقام وإعادة المحاولة',
      });
    }

    // Clean up pending
    if (userId) pendingEmailVerifications.delete(userId);
    if (cleanEmail) pendingEmailVerifications.delete(cleanEmail);
    if (pending.email) pendingEmailVerifications.delete(pending.email);

    const verifiedEmail = cleanEmail || pending.email;
    const effectiveUserId = userId || pending.userId || '';
    const emailCheck = isEmailTakenOnServer(verifiedEmail, effectiveUserId);
    if (emailCheck.taken) {
      return res.status(409).json({
        success: false,
        error: 'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر، لا يمكن توثيقه لهذا الحساب.',
      });
    }

    const users = getUsers();
    const user = users.find((u) => (userId && u.id === userId) || (cleanEmail && u.email?.toLowerCase() === cleanEmail) || (pending && u.email?.toLowerCase() === pending.email.toLowerCase()));

    const updResult = updateUserEmailServerWide(effectiveUserId, verifiedEmail, {
      username: user?.username || verifiedEmail.split('@')[0],
      oldEmail: user?.email,
      isVerified: true,
      name: user?.name || verifiedEmail.split('@')[0],
    });

    if (!updResult.success || !updResult.user) {
      return res.status(409).json({
        success: false,
        error: updResult.error || 'عذراً، تعذر توثيق البريد الإلكتروني',
      });
    }

    const safeUser = { ...updResult.user };
    delete (safeUser as any).passwordHash;

    return res.json({
      success: true,
      user: safeUser,
      message: 'تم تأكيد وتوثيق البريد الإلكتروني بنجاح ✓',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في تأكيد الرمز' });
  }
});

// 4. LEGACY REGISTER VERIFY OTP ROUTE (for backward compatibility)
app.post(['/api/auth/register-verify', '/auth/register-verify', '/api/auth/verify-otp', '/auth/verify-otp'], (req, res) => {
  try {
    const { email, otp } = req.body || {};

    if (!email || !otp) {
      return res.status(400).json({
        success: false,
        error: 'البريد الإلكتروني ورمز التحقق مطلوبان',
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanOtp = String(otp).trim();

    let pending = pendingRegistrations.get(cleanEmail);
    if (!pending) {
      pending = getStoredPendingRegistrations()[cleanEmail];
    }

    if (!pending) {
      return res.status(400).json({
        success: false,
        error: 'طلب التحقق غير موجود أو انتهت صلاحيته، يرجى إعادة المحاولة من جديد',
      });
    }

    if (Date.now() > pending.expiresAt) {
      pendingRegistrations.delete(cleanEmail);
      deleteStoredPendingRegistration(cleanEmail);
      return res.status(400).json({
        success: false,
        error: 'انتهت صلاحية رمز التحقق (15 دقيقة)، يرجى طلب رمز جديد',
      });
    }

    if (pending.otp.trim() !== cleanOtp) {
      console.log(`[Auth Verify Failed] Email: ${cleanEmail} | Received: "${cleanOtp}" | Expected: "${pending.otp}"`);
      return res.status(400).json({
        success: false,
        error: 'رمز التحقق غير صحيح، يرجى التأكد من الرمز وإعادة المحاولة',
      });
    }

    // Success: Create the actual user
    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;
    const users = getUsers();
    const cleanPendingUser = (pending.userData.username || '').toLowerCase().trim().replace(/^@+/, '');
    const cleanPendingEmail = (pending.userData.email || '').toLowerCase().trim();

    const userCheck = isUsernameTakenOnServer(cleanPendingUser);
    if (userCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.',
      });
    }

    const emailCheck = isEmailTakenOnServer(cleanPendingEmail);
    if (emailCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.',
      });
    }

    const newUser: ServerUser = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      username: cleanPendingUser,
      email: cleanPendingEmail,
      passwordHash: pending.userData.password,
      name: pending.userData.name,
      phone: pending.userData.phone,
      age: pending.userData.age,
      avatarColor: pending.userData.avatarColor,
      createdAt: new Date().toISOString(),
      emailVerified: true,
    };

    users.push(newUser);
    saveUsers(users);
    pendingRegistrations.delete(cleanEmail);
    deleteStoredPendingRegistration(cleanEmail);

    const safeUser = { ...newUser };
    delete (safeUser as any).passwordHash;

    return res.status(201).json({
      success: true,
      user: safeUser,
      token: `tok_${newUser.id}_${Date.now()}`,
      message: 'تم التحقق من البريد الإلكتروني وإنشاء الحساب بنجاح!',
    });
  } catch (err: any) {
    console.error('[Register Verify Error]', err);
    return res.status(200).json({
      success: false,
      error: err?.message || 'حدث خطأ في التحقق من الرمز، يرجى المحاولة ثانية',
    });
  }
});

// 3. REGISTER RESEND OTP ROUTE
app.post(['/api/auth/register-resend-otp', '/auth/register-resend-otp', '/api/auth/resend-otp', '/auth/resend-otp'], async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ success: false, error: 'البريد الإلكتروني مطلوب' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    let pending = pendingRegistrations.get(cleanEmail);
    if (!pending) {
      pending = getStoredPendingRegistrations()[cleanEmail];
    }

    if (!pending) {
      return res.status(400).json({
        success: false,
        error: 'لا يوجد طلب تسجيل معلق لهذا البريد، يرجى ملء بيانات التسجيل أولاً',
      });
    }

    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;
    const rateLimit = checkAndSetOtpRateLimit([cleanEmail]);
    if (!rateLimit.allowed) {
      return res.status(200).json({
        success: false,
        error: isAr
          ? `يرجى الانتظار ${rateLimit.remainingSec} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${rateLimit.remainingSec}s before requesting a new code`,
        remainingSeconds: rateLimit.remainingSec,
      });
    }

    const now = Date.now();
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    pending.otp = otp;
    pending.expiresAt = now + 15 * 60 * 1000;
    pending.lastSentAt = now;
    pendingRegistrations.set(cleanEmail, pending);
    saveStoredPendingRegistration(cleanEmail, pending);

    const mailRes = await sendEmailOtp(
      cleanEmail,
      `${otp} هو رمز التحقق الجديد الخاص بك في FairShare`,
      otp,
      'تم إنشاء رمز تحقق جديد بناءً على طلبك لتأكيد حسابك:',
      'A new verification code was generated per your request.'
    );

    if (!mailRes.sent) {
      return res.status(200).json({
        success: false,
        error: `تعذر إعادة إرسال رمز التحقق إلى بريدك الإلكتروني. ${mailRes.error ? `السبب: ${mailRes.error}` : 'يرجى المحاولة لاحقاً'}`,
      });
    }

    return res.json({
      success: true,
      emailSent: true,
      message: 'تمت إعادة إرسال رمز التحقق إلى بريدك الإلكتروني بنجاح (يرجى مراجعة الوارد وSpam)',
    });
  } catch (err: any) {
    console.error('[Register Resend Error]', err);
    return res.status(200).json({
      success: false,
      error: err?.message || 'حدث خطأ في إعادة إرسال رمز التحقق',
    });
  }
});

// 4. LOGIN ROUTE
app.post(['/api/auth/login', '/auth/login'], (req, res) => {
  try {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور',
      });
    }

    const rawId = String(identifier).trim();
    const cleanId = rawId.toLowerCase();
    const cleanIdNoAt = cleanId.replace(/^@+/, '');
    const cleanPass = String(password).trim();

    const users = getUsers();
    const user = users.find(
      (u) =>
        Boolean(
          u &&
          ((u.username && (u.username.toLowerCase() === cleanId || u.username.toLowerCase() === cleanIdNoAt)) ||
           (u.email && u.email.toLowerCase() === cleanId) ||
           (u.phone && (u.phone.trim() === rawId || u.phone.trim() === cleanId)) ||
           (u.name && u.name.trim().toLowerCase() === cleanId)) &&
          (u.passwordHash === cleanPass || u.passwordHash === String(password))
        )
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'اسم المستخدم أو البريد الإلكتروني أو كلمة المرور غير صحيحة',
      });
    }

    const safeUser = { ...user };
    delete (safeUser as any).passwordHash;

    // Attach saved currency preferences from ledgers if not present on user
    const ledgers = getLedgers();
    const userLedgerKeys = Object.keys(ledgers).filter((k) => k.startsWith(`${user.id}_`));
    let latestLedger: ServerLedgerEntry | undefined;
    for (const k of userLedgerKeys) {
      const l = ledgers[k];
      if (!latestLedger || (l.updatedAt && l.updatedAt > (latestLedger.updatedAt || ''))) {
        latestLedger = l;
      }
    }

    if (typeof user.walletCash === 'number') {
      safeUser.walletCash = user.walletCash;
    } else if (latestLedger && typeof latestLedger.walletCash === 'number') {
      safeUser.walletCash = latestLedger.walletCash;
    }

    if (latestLedger) {
      if (!safeUser.preferredCurrency && latestLedger.currency) {
        safeUser.preferredCurrency = latestLedger.currency;
      }
      if (!safeUser.walletCurrency && (latestLedger.walletCurrency || latestLedger.currency)) {
        safeUser.walletCurrency = latestLedger.walletCurrency || latestLedger.currency;
      }
      if (!safeUser.secondaryCurrency && latestLedger.secondaryCurrency) {
        safeUser.secondaryCurrency = latestLedger.secondaryCurrency;
      }
    }

    return res.json({
      success: true,
      user: safeUser,
      token: `tok_${user.id}_${Date.now()}`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// SYNC CREDENTIALS (Sync updated password to server lambda memory)
app.post(['/api/auth/sync-credentials', '/auth/sync-credentials'], (req, res) => {
  try {
    const { identifier, password, user: reqUser } = req.body || {};
    if (!identifier || !password) {
      return res.status(400).json({ success: false });
    }
    const cleanId = String(identifier).trim().toLowerCase().replace(/^@+/, '');
    const cleanPass = String(password).trim();
    const users = getUsers();
    let matched = false;

    for (const u of users) {
      if (
        (reqUser && reqUser.id && u.id === reqUser.id) ||
        (cleanId && u.id && u.id.toLowerCase() === cleanId) ||
        (cleanId && u.username && u.username.toLowerCase().replace(/^@+/, '') === cleanId) ||
        (cleanId.includes('@') && u.email && areEmailsEqual(u.email, cleanId))
      ) {
        u.passwordHash = cleanPass;
        if (reqUser) {
          if (reqUser.name) u.name = reqUser.name;
          if (reqUser.phone) u.phone = reqUser.phone;
          if (reqUser.age) u.age = reqUser.age;
          if (reqUser.avatarColor) u.avatarColor = reqUser.avatarColor;
          if (reqUser.emailVerified) u.emailVerified = true;
          if (reqUser.email && (!u.email || !areEmailsEqual(reqUser.email, u.email))) {
            const eCheck = isEmailTakenOnServer(reqUser.email, u.id, u.email, u.username);
            if (!eCheck.taken) {
              updateUserEmailServerWide(u.id, reqUser.email, {
                username: u.username,
                oldEmail: u.email,
                isVerified: Boolean(reqUser.emailVerified),
              });
            }
          }
        }
        matched = true;
      }
    }

    if (!matched) {
      const candidateUsername = reqUser?.username ? String(reqUser.username).trim().toLowerCase().replace(/^@+/, '') : (cleanId.includes('@') ? cleanId.split('@')[0] : cleanId);
      const candidateEmail = reqUser?.email ? String(reqUser.email).trim().toLowerCase() : (cleanId.includes('@') ? cleanId : '');

      if (candidateUsername) {
        const uCheck = isUsernameTakenOnServer(candidateUsername, reqUser?.id);
        if (uCheck.taken) {
          return res.status(409).json({ success: false, error: 'اسم المستخدم مسجل مسبقاً' });
        }
      }
      if (candidateEmail) {
        const eCheck = isEmailTakenOnServer(candidateEmail, reqUser?.id, undefined, candidateUsername);
        if (eCheck.taken) {
          return res.status(409).json({ success: false, error: 'البريد الإلكتروني مسجل مسبقاً' });
        }
      }

      const newUser: ServerUser = {
        id: reqUser?.id || (cleanId.includes('@') ? `usr_${Date.now()}` : cleanId),
        username: candidateUsername,
        email: candidateEmail,
        passwordHash: cleanPass,
        name: reqUser?.name || 'User',
        phone: reqUser?.phone,
        age: reqUser?.age,
        avatarColor: reqUser?.avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: reqUser?.createdAt || new Date().toISOString(),
        emailVerified: Boolean(reqUser?.emailVerified),
      };
      users.push(newUser);
    }

    saveUsers(users);

    // Also update in pending registrations if present
    try {
      if (cleanId.includes('@')) {
        const pAll = getStoredPendingRegistrations();
        if (pAll[cleanId]?.userData) {
          pAll[cleanId].userData.password = cleanPass;
          fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(pAll, null, 2), 'utf-8');
        }
      }
    } catch {}

    return res.json({ success: true, updated: true });
  } catch {
    return res.status(500).json({ success: false });
  }
});

// 5. CHANGE PASSWORD - METHOD 1 (Direct with Old Password)
app.post(['/api/auth/change-password-direct', '/auth/change-password-direct'], (req, res) => {
  try {
    const { userId, email, username, oldPassword, newPassword, confirmPassword } = req.body;

    if (!oldPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({
        success: false,
        error: 'جميع الحقول مطلوبة (كلمة المرور الحالية، كلمة المرور الجديدة، وتأكيدها)',
      });
    }

    const cleanOld = String(oldPassword).trim();
    const cleanNew = String(newPassword).trim();
    const cleanConfirm = String(confirmPassword).trim();

    if (cleanNew !== cleanConfirm) {
      return res.status(400).json({
        success: false,
        error: 'كلمتا المرور الجديدة والتأكيد غير متطابقتين',
      });
    }

    if (cleanNew.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل',
      });
    }

    if (cleanNew === cleanOld) {
      return res.status(400).json({
        success: false,
        error: 'كلمة المرور الجديدة مطابقة لكلمة المرور القديمة! يرجى اختيار كلمة مرور مختلفة',
      });
    }

    const users = getUsers();
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanUsername = username ? String(username).trim().toLowerCase() : '';

    const matchedUsers = users.filter((u) =>
      (userId && u.id === userId) ||
      (cleanEmail && u.email && u.email.toLowerCase() === cleanEmail) ||
      (cleanUsername && u.username && u.username.toLowerCase() === cleanUsername)
    );

    if (matchedUsers.length === 0) {
      // User not yet in local users list (e.g. Firebase Auth user or fresh instance)
      const createdUser: ServerUser = {
        id: userId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        username: cleanUsername || (cleanEmail ? cleanEmail.split('@')[0] : 'user'),
        email: cleanEmail || '',
        passwordHash: cleanNew,
        name: cleanUsername || 'User',
        createdAt: new Date().toISOString(),
        emailVerified: true,
      };
      users.push(createdUser);
      saveUsers(users);
      return res.json({
        success: true,
        message: 'تم تغيير كلمة المرور بنجاح ✓',
      });
    }

    // Verify old password: if any matched record has a passwordHash, check it against cleanOld
    const hasExistingHash = matchedUsers.some((u) => Boolean(u.passwordHash));
    if (hasExistingHash) {
      let passwordMatches = matchedUsers.some((u) => u.passwordHash === cleanOld);
      if (!passwordMatches && cleanEmail) {
        try {
          const pAll = getStoredPendingRegistrations();
          if (pAll[cleanEmail]?.userData?.password === cleanOld) {
            passwordMatches = true;
          }
        } catch {}
      }
      if (!passwordMatches) {
        return res.status(401).json({
          success: false,
          error: 'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة ثانية',
        });
      }
    }

    for (const u of matchedUsers) {
      u.passwordHash = cleanNew;
    }
    saveUsers(users);

    // Also update pending registrations if present
    try {
      if (cleanEmail) {
        const pAll = getStoredPendingRegistrations();
        if (pAll[cleanEmail]?.userData) {
          pAll[cleanEmail].userData.password = cleanNew;
          fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(pAll, null, 2), 'utf-8');
        }
      }
    } catch {}

    return res.json({
      success: true,
      message: 'تم تغيير كلمة المرور بنجاح ✓',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// 6. CHANGE PASSWORD - METHOD 2 (Forgot Old Password -> Send OTP to Email)
app.post(['/api/auth/send-reset-otp', '/auth/send-reset-otp', '/api/auth/request-password-reset-otp', '/auth/request-password-reset-otp'], async (req, res) => {
  try {
    const { userId, email, username } = req.body;
    const users = getUsers();
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanUsername = username ? String(username).trim().toLowerCase() : '';
    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    let user = users.find((u) =>
      (userId && u.id === userId) ||
      (cleanEmail && u.email && u.email.toLowerCase() === cleanEmail) ||
      (cleanUsername && u.username && u.username.toLowerCase() === cleanUsername)
    );

    if (!user) {
      if (cleanEmail && cleanEmail.includes('@')) {
        user = {
          id: userId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          username: cleanUsername || cleanEmail.split('@')[0],
          email: cleanEmail,
          passwordHash: '',
          name: cleanUsername || 'User',
          createdAt: new Date().toISOString(),
        };
        users.push(user);
        saveUsers(users);
      } else {
        return res.status(404).json({
          success: false,
          error: isAr ? 'لم يتم العثور على حساب مرتبط بهذا البريد أو المعرف' : 'Account not found for this email or identifier',
        });
      }
    }

    const rateLimit = checkAndSetOtpRateLimit([userId, cleanEmail, cleanUsername, user?.id]);
    if (!rateLimit.allowed) {
      return res.status(200).json({
        success: false,
        error: isAr
          ? `يرجى الانتظار ${rateLimit.remainingSec} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${rateLimit.remainingSec}s before requesting a new code`,
        remainingSeconds: rateLimit.remainingSec,
      });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const targetEmail = (user.email || cleanEmail).toLowerCase();
    const resetData: PendingPasswordReset = {
      userId: user.id,
      email: targetEmail,
      otp,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };

    if (user.id) pendingPasswordResets.set(user.id, resetData);
    if (userId) pendingPasswordResets.set(userId, resetData);
    if (targetEmail) pendingPasswordResets.set(targetEmail, resetData);
    if (cleanEmail) pendingPasswordResets.set(cleanEmail, resetData);

    const mailRes = await sendEmailOtp(
      targetEmail,
      `${otp} هو رمز استعادة كلمة المرور في FairShare`,
      otp,
      'لقد طلبت إعادة تعيين كلمة المرور الخاصة بحسابك. استخدم رمز التحقق التالي للمتابعة:',
      'Password reset request. Use the verification code above to set a new password.'
    );

    if (!mailRes.sent) {
      return res.status(200).json({
        success: false,
        error: `تعذر إرسال رمز استعادة كلمة المرور إلى بريدك الإلكتروني. ${mailRes.error ? `السبب: ${mailRes.error}` : 'يرجى المحاولة لاحقاً'}`,
      });
    }

    return res.json({
      success: true,
      emailSent: true,
      message: 'تم إرسال رمز استعادة كلمة المرور إلى بريدك الإلكتروني بنجاح (تفقد الوارد ومجلد Spam)',
      email: targetEmail,
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'خطأ في معالجة طلب الاستعادة' });
  }
});

// 7. CHANGE PASSWORD - METHOD 2 (Confirm OTP & Set New Password)
app.post(['/api/auth/reset-password-with-otp', '/auth/reset-password-with-otp'], (req, res) => {
  try {
    const { userId, email, username, otp, newPassword, confirmPassword } = req.body;

    if ((!userId && !email) || !otp || !newPassword || !confirmPassword) {
      return res.status(400).json({
        success: false,
        error: 'جميع الحقول مطلوبة (الرمز، كلمة المرور الجديدة، وتأكيدها)',
      });
    }

    const cleanOtp = String(otp).trim();
    const cleanNew = String(newPassword).trim();
    const cleanConfirm = String(confirmPassword).trim();
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanUsername = username ? String(username).trim().toLowerCase() : '';

    if (cleanNew !== cleanConfirm) {
      return res.status(400).json({
        success: false,
        error: 'كلمتا المرور الجديدة والتأكيد غير متطابقتين',
      });
    }

    if (cleanNew.length < 6) {
      return res.status(400).json({
        success: false,
        error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل',
      });
    }

    let pending = (userId ? pendingPasswordResets.get(userId) : undefined) ||
                  (cleanEmail ? pendingPasswordResets.get(cleanEmail) : undefined);

    if (!pending) {
      for (const [key, val] of pendingPasswordResets.entries()) {
        if (
          (cleanEmail && val.email?.toLowerCase() === cleanEmail) ||
          (userId && val.userId === userId) ||
          (key.toLowerCase() === cleanEmail) ||
          (key === userId)
        ) {
          pending = val;
          break;
        }
      }
    }

    if (!pending) {
      return res.status(400).json({
        success: false,
        error: 'طلب استعادة كلمة المرور غير موجود أو انتهت صلاحيته',
      });
    }

    if (Date.now() > pending.expiresAt) {
      if (pending.userId) pendingPasswordResets.delete(pending.userId);
      if (cleanEmail) pendingPasswordResets.delete(cleanEmail);
      return res.status(400).json({
        success: false,
        error: 'انتهت صلاحية رمز الاستعادة (15 دقيقة)، يرجى طلب رمز جديد',
      });
    }

    if (pending.otp.trim() !== cleanOtp) {
      return res.status(400).json({
        success: false,
        error: 'رمز التحقق غير صحيح، يرجى التأكد وإعادة المحاولة',
      });
    }

    const targetEmail = (cleanEmail || pending.email || '').toLowerCase();
    const users = getUsers();
    let updatedAny = false;

    for (const u of users) {
      const idMatch = Boolean(userId && u.id === userId);
      const emailMatch = Boolean(targetEmail && u.email && u.email.toLowerCase() === targetEmail);
      const userMatch = Boolean(cleanUsername && u.username && u.username.toLowerCase() === cleanUsername);
      if (idMatch || emailMatch || userMatch) {
        u.passwordHash = cleanNew;
        updatedAny = true;
      }
    }

    if (!updatedAny) {
      const newUser: ServerUser = {
        id: userId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        username: cleanUsername || (targetEmail ? targetEmail.split('@')[0] : 'user'),
        email: targetEmail,
        passwordHash: cleanNew,
        name: cleanUsername || 'User',
        createdAt: new Date().toISOString(),
        emailVerified: true,
      };
      users.push(newUser);
    }

    saveUsers(users);

    // Also update pending registrations if present
    try {
      if (targetEmail) {
        const pAll = getStoredPendingRegistrations();
        if (pAll[targetEmail]?.userData) {
          pAll[targetEmail].userData.password = cleanNew;
          fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(pAll, null, 2), 'utf-8');
        }
      }
    } catch {}

    if (pending.userId) pendingPasswordResets.delete(pending.userId);
    if (userId) pendingPasswordResets.delete(userId);
    if (cleanEmail) pendingPasswordResets.delete(cleanEmail);
    if (pending.email) pendingPasswordResets.delete(pending.email.toLowerCase());

    return res.json({
      success: true,
      message: 'تم إعادة تعيين كلمة المرور بنجاح ✓',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// 8. CHANGE EMAIL - SEND OTP TO CURRENT (OLD) EMAIL OR TO NEW EMAIL IF UNVERIFIED
app.post(['/api/auth/send-email-change-otp', '/auth/send-email-change-otp', '/api/auth/request-email-change-otp', '/auth/request-email-change-otp'], async (req, res) => {
  try {
    const { userId, newEmail, isUnverified } = req.body || {};
    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    if (!newEmail) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'البريد الإلكتروني الجديد مطلوب' : 'New email is required',
      });
    }

    const cleanNewEmail = String(newEmail).trim().toLowerCase();
    if (!cleanNewEmail.includes('@') || !cleanNewEmail.includes('.')) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'صيغة البريد الإلكتروني الجديد غير صحيحة (مثال: user@example.com)' : 'Invalid new email format',
      });
    }

    const users = getUsers();
    const cleanUserId = String(userId || '').trim().toLowerCase();
    const currentEmail = String(req.body.currentEmail || req.body.email || '').trim().toLowerCase();
    const currentUsername = String(req.body.username || '').trim().toLowerCase().replace(/^@+/, '');

    // Strict 60s cooldown rate limit check per user/email
    const rateLimit = checkAndSetOtpRateLimit([userId, cleanUserId, currentEmail, cleanNewEmail]);
    if (!rateLimit.allowed) {
      return res.status(200).json({
        success: false,
        error: isAr
          ? `يرجى الانتظار ${rateLimit.remainingSec} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${rateLimit.remainingSec}s before requesting a new code`,
        remainingSeconds: rateLimit.remainingSec,
      });
    }

    // 1. Check if new email is identical to current email
    if (currentEmail && areEmailsEqual(cleanNewEmail, currentEmail)) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي!' : 'New email is identical to current email!',
      });
    }

    // 2. Strict Duplicate Email Check: Is new email already registered to ANY other account on the server?
    const emailCheck = isEmailTakenOnServer(cleanNewEmail, cleanUserId, currentEmail, currentUsername);
    if (emailCheck.taken) {
      return res.status(409).json({
        success: false,
        error: isAr
          ? 'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر. يرجى استخدام بريد إلكتروني مختلف.'
          : 'This email is already registered to another account on the server, please use a different email.',
      });
    }

    // Check directly across all registered users in users.json to ensure no cross-account collisions
    const existingWithNewEmail = users.find((u) => u && u.email && areEmailsEqual(u.email, cleanNewEmail));
    if (existingWithNewEmail) {
      const isCaller = Boolean(
        (cleanUserId && existingWithNewEmail.id && existingWithNewEmail.id.toLowerCase() === cleanUserId) ||
        (currentEmail && existingWithNewEmail.email && areEmailsEqual(existingWithNewEmail.email, currentEmail))
      );

      if (!isCaller) {
        return res.status(409).json({
          success: false,
          error: isAr
            ? 'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر. يرجى استخدام بريد إلكتروني مختلف.'
            : 'This email is already registered to another account on the server, please use a different email.',
        });
      } else {
        return res.status(400).json({
          success: false,
          error: isAr ? 'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي!' : 'New email is identical to current email!',
        });
      }
    }

    // 3. Locate current user on server strictly by ID, current verified email, or username
    let user = cleanUserId ? users.find((u) => u.id && u.id.toLowerCase() === cleanUserId) : undefined;
    if (!user && currentEmail) {
      user = users.find((u) => u.email && areEmailsEqual(u.email, currentEmail));
    }
    if (!user && currentUsername) {
      user = users.find((u) => u.username && u.username.toLowerCase().replace(/^@+/, '') === currentUsername);
    }

    // If user is not yet saved in server-data (e.g. offline session, local registration, or server restart),
    // automatically sync/register them into server users list so the request NEVER fails with 'المستخدم غير موجود'!
    if (!user) {
      const effectiveId = userId || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      user = {
        id: effectiveId,
        username: currentUsername || (currentEmail ? currentEmail.split('@')[0] : `user_${Date.now()}`),
        email: currentEmail || `${cleanUserId || 'user'}@example.com`,
        passwordHash: '',
        name: req.body.name || currentUsername || 'User',
        createdAt: new Date().toISOString(),
        emailVerified: isUnverified !== undefined ? !Boolean(isUnverified) : true,
      };
      users.push(user);
      saveUsers(users);
    }

    if (user.email && areEmailsEqual(user.email, cleanNewEmail)) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي!' : 'New email is identical to current email!',
      });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const changeKey = user.id || userId;

    // Respect client verification state:
    // If client states unverified is false (account IS verified), honor it!
    const accountIsUnverified = isUnverified !== undefined
      ? Boolean(isUnverified)
      : !Boolean(user.emailVerified);

    if (!accountIsUnverified) {
      if (!user.emailVerified) {
        user.emailVerified = true;
        saveUsers(users);
      }
      if (currentEmail && user.email.toLowerCase() !== currentEmail) {
        user.email = currentEmail;
        saveUsers(users);
      }
    }

    const effectiveOldEmail = currentEmail || user.email;

    const pendingData: PendingEmailChange = {
      userId: changeKey,
      username: user.username || currentUsername,
      oldEmail: effectiveOldEmail,
      newEmail: cleanNewEmail,
      otp,
      expiresAt: Date.now() + 15 * 60 * 1000,
      isUnverifiedAccount: accountIsUnverified,
    };

    pendingEmailChanges.set(changeKey, pendingData);

    // Also store under cleanUserId, currentEmail, and cleanNewEmail as aliases for bulletproof OTP lookup
    if (cleanUserId && cleanUserId !== changeKey) {
      pendingEmailChanges.set(cleanUserId, pendingData);
    }
    if (currentEmail) {
      pendingEmailChanges.set(currentEmail, pendingData);
    }
    pendingEmailChanges.set(cleanNewEmail, pendingData);

    // For verified accounts: OTP MUST BE SENT TO OLD/CURRENT EMAIL for security!
    // For unverified accounts: OTP is sent to the new email.
    const isVerifiedAccount = !accountIsUnverified;
    const recipientEmail = isVerifiedAccount ? effectiveOldEmail : cleanNewEmail;

    const emailSubject = isVerifiedAccount
      ? `${otp} هو رمز أمان الموافقة على تغيير بريدك الإلكتروني في FairShare`
      : `${otp} هو رمز تأكيد بريدك الإلكتروني الجديد في FairShare`;

    const emailHtmlNotice = isVerifiedAccount
      ? `لقد تم طلب تغيير البريد الإلكتروني لحسابك إلى (${cleanNewEmail}). لدواعي الأمان وتأكيد الموافقة على هذا التغيير من بريدك الحالي الموثق، أدخل رمز التحقق التالي:`
      : `لقد تم طلب تغيير أو توثيق البريد الإلكتروني لحسابك إلى (${cleanNewEmail}). لتأكيد ملكية هذا البريد وتوثيق حسابك به، أدخل رمز التحقق التالي:`;

    const emailTextNotice = isVerifiedAccount
      ? `Security code to change your email to (${cleanNewEmail}): ${otp}. Enter this code from your current verified email to authorize changing your email address.`
      : `Email verification code for your new email (${cleanNewEmail}): ${otp}. Enter this code to verify and activate your account with this email.`;

    const mailResult = await sendEmailOtp(
      recipientEmail,
      emailSubject,
      otp,
      emailHtmlNotice,
      emailTextNotice
    );

    if (!mailResult.sent) {
      return res.status(200).json({
        success: false,
        error: isAr
          ? (isVerifiedAccount
              ? `تعذر إرسال رمز الأمان إلى بريدك الحالي (${recipientEmail}). ${mailResult.error ? `السبب: ${mailResult.error}` : 'يرجى المحاولة لاحقاً'}`
              : `تعذر إرسال رمز التحقق إلى بريدك الإلكتروني الجديد (${recipientEmail}). ${mailResult.error ? `السبب: ${mailResult.error}` : 'يرجى المحاولة لاحقاً'}`)
          : `Failed to send verification code to (${recipientEmail}). ${mailResult.error ? `Reason: ${mailResult.error}` : 'Please try again later'}`,
      });
    }

    return res.json({
      success: true,
      emailSent: true,
      message: isAr
        ? (isVerifiedAccount
            ? `تم إرسال رمز الأمان إلى بريدك الحالي الموثق (${effectiveOldEmail}) للموافقة على التغيير (تفقد الوارد ومجلد Spam)`
            : `تم إرسال رمز التحقق إلى بريدك الجديد (${cleanNewEmail}) بنجاح (تفقد الوارد ومجلد Spam)`)
        : (isVerifiedAccount
            ? `Security code sent to your current verified email (${effectiveOldEmail}) to authorize change (check Inbox & Spam)`
            : `Verification code sent to your new email (${cleanNewEmail}) successfully (check Inbox & Spam)`),
      currentEmail: effectiveOldEmail,
      recipientEmail,
      isOldEmail: isVerifiedAccount,
      isUnverified: accountIsUnverified,
    });
  } catch (err: any) {
    return res.status(200).json({ success: false, error: err?.message || 'خطأ في معالجة طلب تغيير البريد' });
  }
});

// 9. CHANGE EMAIL - VERIFY OTP & UPDATE
app.post(['/api/auth/verify-email-change', '/auth/verify-email-change'], (req, res) => {
  try {
    const { userId, otp } = req.body;
    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    if (!otp) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'رمز التحقق مطلوب' : 'Verification OTP is required',
      });
    }

    const cleanOtp = String(otp).trim();
    const cleanUserId = String(userId || '').trim().toLowerCase();
    const currentEmail = String(req.body.currentEmail || req.body.email || '').trim().toLowerCase();
    const currentUsername = String(req.body.username || '').trim().toLowerCase().replace(/^@+/, '');

    let pending = cleanUserId ? pendingEmailChanges.get(cleanUserId) : undefined;
    if (!pending && currentEmail) {
      pending = pendingEmailChanges.get(currentEmail);
    }
    if (!pending) {
      for (const [key, val] of pendingEmailChanges.entries()) {
        if (
          key === userId ||
          val.userId === userId ||
          (cleanUserId && (key.toLowerCase() === cleanUserId || val.userId.toLowerCase() === cleanUserId)) ||
          (currentEmail && (val.oldEmail.toLowerCase() === currentEmail || val.newEmail.toLowerCase() === currentEmail)) ||
          (req.body.newEmail && val.newEmail.toLowerCase() === String(req.body.newEmail).trim().toLowerCase())
        ) {
          pending = val;
          break;
        }
      }
    }

    if (!pending) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'طلب تغيير البريد غير موجود أو انتهت صلاحيته' : 'Email change request not found or expired',
      });
    }

    if (Date.now() > pending.expiresAt) {
      pendingEmailChanges.delete(pending.userId);
      return res.status(400).json({
        success: false,
        error: isAr ? 'انتهت صلاحية رمز التحقق (15 دقيقة)، يرجى طلب رمز جديد' : 'Verification code expired (15 mins), please request a new code',
      });
    }

    if (pending.otp !== cleanOtp) {
      return res.status(400).json({
        success: false,
        error: isAr ? 'رمز التحقق غير صحيح، يرجى التأكد وإعادة المحاولة' : 'Invalid verification code, please check and try again',
      });
    }

    const targetNewEmail = pending.newEmail.trim().toLowerCase();
    const cleanOldEmail = pending.oldEmail.trim().toLowerCase();
    const targetUserId = pending.userId || cleanUserId;
    const targetUsername = pending.username || currentUsername;

    // Use unified server-wide email updater to atomically update and synchronize
    const updateResult = updateUserEmailServerWide(targetUserId, targetNewEmail, {
      username: targetUsername,
      oldEmail: cleanOldEmail,
      isVerified: pending.isUnverifiedAccount ? true : false,
      name: req.body?.name || targetUsername,
    });

    if (!updateResult.success || !updateResult.user) {
      return res.status(409).json({
        success: false,
        error: updateResult.error || (isAr
          ? 'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر'
          : 'This email is already registered to another account on the server'),
      });
    }

    pendingEmailChanges.delete(pending.userId);
    if (cleanUserId) pendingEmailChanges.delete(cleanUserId);
    if (currentEmail) pendingEmailChanges.delete(currentEmail);
    pendingEmailChanges.delete(targetNewEmail);
    pendingEmailChanges.delete(cleanOldEmail);

    const safeUser = { ...updateResult.user };
    delete (safeUser as any).passwordHash;

    return res.json({
      success: true,
      user: safeUser,
      message: isAr
        ? (!pending.isUnverifiedAccount
            ? `تم تغيير البريد الإلكتروني بنجاح إلى (${pending.newEmail}). الحساب الآن غير موثق بالبريد الجديد، يمكنك توثيق بريدك الجديد من خلال طلب رمز التحقق.`
            : `تم تأكيد وتحديث البريد الإلكتروني بنجاح وأصبح حسابك موثقاً بالبريد الجديد ✓`)
        : (!pending.isUnverifiedAccount
            ? `Email updated to (${pending.newEmail}). The account is now unverified with the new email; you can verify it anytime.`
            : `Email verified and updated successfully! Your account is permanently verified ✓`),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// 10. UPDATE PROFILE (Name, Phone, Age, AvatarColor)
app.post(['/api/auth/update-profile', '/auth/update-profile'], (req, res) => {
  try {
    const { userId, email, username, name, phone, age, avatarColor } = req.body || {};
    if (!userId && !email && !username) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم أو البريد أو اسم المستخدم مطلوب' });
    }

    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanUsername = username ? String(username).trim().toLowerCase() : '';

    const isAr = (req.body?.lang || req.query?.lang || req.headers['x-lang'] || req.headers['accept-language'] || '').toString().toLowerCase().startsWith('en') ? false : true;

    const users = getUsers();
    let userIdx = users.findIndex(
      (u) =>
        (userId && u.id === userId) ||
        (cleanEmail && u.email?.toLowerCase() === cleanEmail)
    );

    if (userIdx === -1 && cleanUsername) {
      userIdx = users.findIndex((u) => u.username?.toLowerCase() === cleanUsername);
    }

    if (userIdx !== -1 && cleanUsername) {
      const cleanU = cleanUsername.replace(/^@+/, '');
      const conflict = users.find((u, idx) => idx !== userIdx && (u.username || '').toLowerCase().trim().replace(/^@+/, '') === cleanU);
      if (conflict) {
        return res.status(409).json({
          success: false,
          error: isAr
            ? 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم مستخدم آخر'
            : 'This username is already taken on the server, please choose another username',
        });
      }
    }

    if (userIdx === -1) {
      const cleanU = cleanUsername ? cleanUsername.replace(/^@+/, '') : '';
      if (cleanU && users.some((u) => (u.username || '').toLowerCase().trim().replace(/^@+/, '') === cleanU)) {
        return res.status(409).json({
          success: false,
          error: isAr
            ? 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم مستخدم آخر'
            : 'This username is already taken on the server, please choose another username',
        });
      }

      if (cleanEmail) {
        const emailCheck = isEmailTakenOnServer(cleanEmail, userId);
        if (emailCheck.taken) {
          return res.status(409).json({
            success: false,
            error: isAr
              ? 'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر'
              : 'This email is already registered to another account on the server',
          });
        }
      }

      // Upsert user if missing
      const newUser: ServerUser = {
        id: userId || `u_${Date.now()}`,
        username: cleanU || (cleanEmail ? cleanEmail.split('@')[0] : 'user'),
        email: cleanEmail || '',
        passwordHash: '',
        name: name ? String(name).trim() : cleanU || 'User',
        phone: phone ? String(phone).trim() : undefined,
        age: age ? Number(age) : undefined,
        avatarColor: avatarColor ? String(avatarColor) : undefined,
        createdAt: new Date().toISOString(),
      };
      users.push(newUser);
      saveUsers(users);
      const safeUser = { ...newUser };
      delete (safeUser as any).passwordHash;
      return res.json({ success: true, user: safeUser, message: isAr ? 'تم تحديث البيانات بنجاح ✓' : 'Profile updated successfully ✓' });
    }

    if (cleanUsername) {
      users[userIdx].username = cleanUsername.replace(/^@+/, '');
    }
    if (cleanEmail && (!users[userIdx].email || !areEmailsEqual(cleanEmail, users[userIdx].email))) {
      const emailCheck = isEmailTakenOnServer(cleanEmail, userId || users[userIdx].id, users[userIdx].email, cleanUsername);
      if (emailCheck.taken) {
        return res.status(409).json({
          success: false,
          error: isAr
            ? 'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر (سواء كان موثقاً أم لا)'
            : 'This email is already registered to another account on the server',
        });
      }
      const upd = updateUserEmailServerWide(users[userIdx].id || userId, cleanEmail, {
        username: cleanUsername || users[userIdx].username,
        oldEmail: users[userIdx].email,
        isVerified: false,
        name: name ? String(name).trim() : undefined,
      });
      if (!upd.success) {
        return res.status(409).json({
          success: false,
          error: upd.error || 'خطأ في تحديث البريد الإلكتروني',
        });
      }
      users[userIdx].email = cleanEmail;
      if (upd.user) {
        users[userIdx] = { ...users[userIdx], ...upd.user };
      }
    }
    if (name) users[userIdx].name = String(name).trim();
    if (phone !== undefined) users[userIdx].phone = phone ? String(phone).trim() : undefined;
    if (age !== undefined) users[userIdx].age = age ? Number(age) : undefined;
    if (avatarColor) users[userIdx].avatarColor = String(avatarColor);

    saveUsers(users);

    const safeUser = { ...users[userIdx] };
    delete (safeUser as any).passwordHash;

    return res.json({
      success: true,
      user: safeUser,
      message: 'تم تحديث البيانات بنجاح ✓',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في السيرفر' });
  }
});

// DELETE ACCOUNT FROM SERVER
app.post(['/api/auth/delete-account', '/auth/delete-account'], (req, res) => {
  try {
    const { userId, email, username } = req.body || {};
    const cleanId = String(userId || '').trim().toLowerCase();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUser = String(username || '').trim().toLowerCase().replace(/^@+/, '');

    if (!cleanId && !cleanEmail && !cleanUser) {
      return res.status(400).json({ success: false, error: 'المعرف أو البريد مطلوب' });
    }

    const users = getUsers();
    const remainingUsers = users.filter((u) => {
      const uId = String(u.id || '').toLowerCase();
      const uEmail = String(u.email || '').toLowerCase();
      const uUser = String(u.username || '').toLowerCase().replace(/^@+/, '');

      const matchId = cleanId && uId === cleanId;
      const matchEmail = cleanEmail && areEmailsEqual(uEmail, cleanEmail);
      const matchUser = cleanUser && uUser === cleanUser;

      return !(matchId || matchEmail || matchUser);
    });

    saveUsers(remainingUsers);

    // Also remove from pending registrations
    try {
      const pAll = getStoredPendingRegistrations();
      let pChanged = false;
      for (const [key, val] of Object.entries(pAll)) {
        if (
          areEmailsEqual(key, cleanEmail) ||
          (cleanEmail && val.userData?.email && areEmailsEqual(val.userData.email, cleanEmail)) ||
          (cleanId && val.userData?.id && String(val.userData.id).toLowerCase() === cleanId) ||
          (cleanUser && val.userData?.username && String(val.userData.username).toLowerCase().replace(/^@+/, '') === cleanUser)
        ) {
          delete pAll[key];
          pChanged = true;
        }
      }
      if (pChanged) {
        fs.writeFileSync(PENDING_REG_FILE, JSON.stringify(pAll, null, 2), 'utf-8');
      }
    } catch {}

    // Clean rate limits and pending caches
    if (cleanEmail) {
      pendingRegistrations.delete(cleanEmail);
      pendingEmailVerifications.delete(cleanEmail);
      pendingPasswordResets.delete(cleanEmail);
      pendingEmailChanges.delete(cleanEmail);
    }
    if (cleanId) {
      pendingEmailVerifications.delete(cleanId);
      pendingPasswordResets.delete(cleanId);
      pendingEmailChanges.delete(cleanId);
    }

    return res.json({ success: true, message: 'تم حذف الحساب بالكامل من السيرفر ✓' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في السيرفر' });
  }
});

// 3. BACKUP / SYNC TO SERVER
// Explicit requirement: Transactions, Contacts, Net Debts, and Wallet Balance are synced to the server to prevent loss.
// Security lock (PIN / Pattern) is NEVER transferred or stored here!
app.post(['/api/sync/backup', '/sync/backup'], (req, res) => {
  try {
    const { userId, accountId, mode, contacts, transactions, walletCash, currency, walletCurrency, secondaryCurrency } = req.body;

    if (!userId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم مطلوب' });
    }

    const currentMode = mode || 'OFFLINE';
    const altMode = currentMode === 'ONLINE' ? 'OFFLINE' : 'ONLINE';
    const safeAccountId = accountId || userId;
    const ledgerKey = `${userId}_${safeAccountId}_${currentMode}`;
    const altKey = `${userId}_${safeAccountId}_${altMode}`;

    const ledgers = getLedgers();
    const existing = ledgers[ledgerKey] || ledgers[altKey];

    const users = getUsers();
    const uIdx = users.findIndex((u) => u.id === userId);
    const user = uIdx !== -1 ? users[uIdx] : undefined;

    const finalCurrency = currency || existing?.currency || user?.preferredCurrency || 'USD';
    const finalWalletCurrency = walletCurrency || existing?.walletCurrency || user?.walletCurrency || finalCurrency;
    const finalSecondaryCurrency = secondaryCurrency || existing?.secondaryCurrency || user?.secondaryCurrency || (finalCurrency === 'USD' ? 'LBP' : 'USD');
    const finalWalletCash = typeof walletCash === 'number'
      ? walletCash
      : (typeof existing?.walletCash === 'number' ? existing.walletCash : (typeof user?.walletCash === 'number' ? user.walletCash : 0));

    const nowIso = new Date().toISOString();

    ledgers[ledgerKey] = {
      contacts: Array.isArray(contacts) ? contacts : [],
      transactions: Array.isArray(transactions) ? transactions : [],
      walletCash: finalWalletCash,
      currency: finalCurrency,
      walletCurrency: finalWalletCurrency,
      secondaryCurrency: finalSecondaryCurrency,
      updatedAt: nowIso,
    };

    // Keep balance and currency UNIFIED across both OFFLINE and ONLINE modes on the server!
    if (ledgers[altKey]) {
      ledgers[altKey].walletCash = finalWalletCash;
      ledgers[altKey].currency = finalCurrency;
      ledgers[altKey].walletCurrency = finalWalletCurrency;
      ledgers[altKey].secondaryCurrency = finalSecondaryCurrency;
    }

    // Mirror to canonical user keys if accountId is different, so new browser logins find it immediately
    if (safeAccountId !== userId) {
      const canonicalKey = `${userId}_${userId}_${currentMode}`;
      const canonicalAltKey = `${userId}_${userId}_${altMode}`;
      ledgers[canonicalKey] = {
        contacts: Array.isArray(contacts) ? contacts : [],
        transactions: Array.isArray(transactions) ? transactions : [],
        walletCash: finalWalletCash,
        currency: finalCurrency,
        walletCurrency: finalWalletCurrency,
        secondaryCurrency: finalSecondaryCurrency,
        updatedAt: nowIso,
      };
      if (ledgers[canonicalAltKey]) {
        ledgers[canonicalAltKey].walletCash = finalWalletCash;
        ledgers[canonicalAltKey].currency = finalCurrency;
        ledgers[canonicalAltKey].walletCurrency = finalWalletCurrency;
        ledgers[canonicalAltKey].secondaryCurrency = finalSecondaryCurrency;
      }
    }

    // Unify walletCash and currency across ALL ledgers belonging to this user
    for (const key of Object.keys(ledgers)) {
      if (key.startsWith(`${userId}_`) && !key.endsWith('_accounts_list')) {
        ledgers[key].walletCash = finalWalletCash;
        ledgers[key].currency = finalCurrency;
        ledgers[key].walletCurrency = finalWalletCurrency;
        ledgers[key].secondaryCurrency = finalSecondaryCurrency;
      }
    }

    saveLedgers(ledgers);

    // Also persist wallet cash and preferred currency to user profile
    if (uIdx !== -1) {
      users[uIdx].walletCash = finalWalletCash;
      users[uIdx].preferredCurrency = finalCurrency;
      users[uIdx].walletCurrency = finalWalletCurrency;
      users[uIdx].secondaryCurrency = finalSecondaryCurrency;
      saveUsers(users);
    }

    return res.json({
      success: true,
      message: 'تمت مزامنة المعاملات وجهات الاتصال والرصيد والعملة مع السيرفر بنجاح لحمايتها من الضياع',
      walletCash: finalWalletCash,
      updatedAt: ledgers[ledgerKey].updatedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في المزامنة' });
  }
});

// 3.1 DIRECT WALLET CASH SYNC (Ultra-fast synchronization of pocket cash balance)
app.post(['/api/sync/wallet-cash', '/sync/wallet-cash'], (req, res) => {
  try {
    const { userId, walletCash, currency, walletCurrency, secondaryCurrency } = req.body || {};
    if (!userId || typeof walletCash !== 'number') {
      return res.status(400).json({ success: false, error: 'معرف المستخدم والرصيد مطلوبان' });
    }

    const users = getUsers();
    const uIdx = users.findIndex((u) => u.id === userId);
    const user = uIdx !== -1 ? users[uIdx] : undefined;
    if (uIdx !== -1) {
      users[uIdx].walletCash = walletCash;
      if (currency) users[uIdx].preferredCurrency = currency;
      if (walletCurrency) users[uIdx].walletCurrency = walletCurrency;
      if (secondaryCurrency) users[uIdx].secondaryCurrency = secondaryCurrency;
      saveUsers(users);
    }

    const ledgers = getLedgers();
    let updatedAny = false;
    for (const key of Object.keys(ledgers)) {
      if (key.startsWith(`${userId}_`) && !key.endsWith('_accounts_list')) {
        ledgers[key].walletCash = walletCash;
        if (currency) ledgers[key].currency = currency;
        if (walletCurrency) ledgers[key].walletCurrency = walletCurrency;
        if (secondaryCurrency) ledgers[key].secondaryCurrency = secondaryCurrency;
        updatedAny = true;
      }
    }
    if (!updatedAny) {
      const nowIso = new Date().toISOString();
      const defaultEntry = {
        contacts: [],
        transactions: [],
        walletCash,
        currency: currency || user?.preferredCurrency || 'USD',
        walletCurrency: walletCurrency || user?.walletCurrency || currency || 'USD',
        secondaryCurrency: secondaryCurrency || user?.secondaryCurrency || 'LBP',
        updatedAt: nowIso,
      };
      ledgers[`${userId}_${userId}_ONLINE`] = { ...defaultEntry };
      ledgers[`${userId}_${userId}_OFFLINE`] = { ...defaultEntry };
    }
    saveLedgers(ledgers);

    return res.json({ success: true, walletCash });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في تحديث الرصيد' });
  }
});

// 4. RESTORE / PULL FROM SERVER
app.post(['/api/sync/restore', '/sync/restore'], (req, res) => {
  try {
    const { userId, accountId, mode } = req.body;

    if (!userId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم مطلوب' });
    }

    const currentMode = mode || 'OFFLINE';
    const altMode = currentMode === 'ONLINE' ? 'OFFLINE' : 'ONLINE';
    const safeAccountId = accountId || userId;
    const ledgerKey = `${userId}_${safeAccountId}_${currentMode}`;
    const altKey = `${userId}_${safeAccountId}_${altMode}`;

    const ledgers = getLedgers();
    let entry = ledgers[ledgerKey];

    // Fallback 1: Check the alternate mode if this specific mode has no entry
    if (!entry && ledgers[altKey]) {
      entry = ledgers[altKey];
    }

    // Fallback 2: Check canonical userId keys
    if (!entry) {
      entry = ledgers[`${userId}_${userId}_${currentMode}`] || ledgers[`${userId}_${userId}_${altMode}`];
    }

    // Fallback 3: Check common default account IDs like acc_current or acc_main
    if (!entry) {
      entry =
        ledgers[`${userId}_acc_current_${currentMode}`] ||
        ledgers[`${userId}_acc_current_${altMode}`] ||
        ledgers[`${userId}_acc_main_${currentMode}`] ||
        ledgers[`${userId}_acc_main_${altMode}`];
    }

    // Fallback 4: If entry is still empty or missing, find any ledger key for this user that has data
    if (!entry || (!entry.contacts?.length && !entry.transactions?.length)) {
      const candidateKeys = Object.keys(ledgers).filter(
        (k) => k.startsWith(`${userId}_`) && !k.endsWith('_accounts_list')
      );
      // Candidates with actual data
      const withData = candidateKeys.filter(
        (k) => (ledgers[k]?.transactions?.length > 0 || ledgers[k]?.contacts?.length > 0)
      );
      if (withData.length > 0) {
        const modeCandidates = withData.filter((k) => k.endsWith(`_${currentMode}`));
        const pickList = modeCandidates.length > 0 ? modeCandidates : withData;
        pickList.sort((a, b) => {
          const timeA = ledgers[a]?.updatedAt || '';
          const timeB = ledgers[b]?.updatedAt || '';
          return timeB.localeCompare(timeA);
        });
        if (pickList.length > 0) {
          entry = ledgers[pickList[0]];
        }
      }
    }

    const users = getUsers();
    const user = users.find((u) => u.id === userId);

    // Determine final wallet cash: either from entry, user profile, or any user ledger
    let finalWalletCash = typeof entry?.walletCash === 'number'
      ? entry.walletCash
      : (typeof user?.walletCash === 'number' ? user.walletCash : 0);

    if (finalWalletCash === 0 && typeof user?.walletCash === 'number') {
      finalWalletCash = user.walletCash;
    }
    if (finalWalletCash === 0) {
      for (const k of Object.keys(ledgers)) {
        if (k.startsWith(`${userId}_`) && typeof ledgers[k]?.walletCash === 'number' && ledgers[k].walletCash !== 0) {
          finalWalletCash = ledgers[k].walletCash;
          break;
        }
      }
    }

    const finalCurrency = entry?.currency || user?.preferredCurrency || 'USD';
    const finalWalletCurrency = entry?.walletCurrency || user?.walletCurrency || finalCurrency;
    const finalSecondaryCurrency = entry?.secondaryCurrency || user?.secondaryCurrency || (finalCurrency === 'USD' ? 'LBP' : 'USD');

    if (!entry) {
      return res.json({
        success: true,
        hasData: false,
        contacts: [],
        transactions: [],
        walletCash: finalWalletCash,
        currency: finalCurrency,
        walletCurrency: finalWalletCurrency,
        secondaryCurrency: finalSecondaryCurrency,
      });
    }

    return res.json({
      success: true,
      hasData: true,
      contacts: entry.contacts || [],
      transactions: entry.transactions || [],
      walletCash: finalWalletCash,
      currency: finalCurrency,
      walletCurrency: finalWalletCurrency,
      secondaryCurrency: finalSecondaryCurrency,
      updatedAt: entry.updatedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في استرجاع البيانات' });
  }
});

// 5. USER ACCOUNTS SYNC (Sync sub-accounts list to server database & central users ledger)
app.post(['/api/sync/accounts', '/sync/accounts'], (req, res) => {
  try {
    const { userId, accounts } = req.body || {};
    if (!userId || !Array.isArray(accounts)) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم وقائمة الحسابات مطلوبة' });
    }

    // CRITICAL: Validate and synchronize each account into central users.json registry
    try {
      const users = getUsers();
      let usersChanged = false;
      const sanitizedAccounts: any[] = [];

      for (const acc of accounts) {
        if (!acc || !acc.id) continue;
        const accId = String(acc.id).trim().toLowerCase();
        let accUser = String(acc.username || '').trim().toLowerCase().replace(/^@+/, '');
        let accEmail = String(acc.email || '').trim().toLowerCase();

        let existing = users.find((u) => {
          if (!u) return false;
          const uId = String(u.id || '').trim().toLowerCase();
          return uId === accId;
        });

        if (existing) {
          if (acc.name && existing.name !== acc.name) { existing.name = acc.name; usersChanged = true; }

          if (accUser && existing.username !== accUser) {
            const uCheck = isUsernameTakenOnServer(accUser, existing.id, existing.username);
            if (!uCheck.taken) {
              existing.username = accUser;
              usersChanged = true;
            } else {
              // Revert to legal existing username
              accUser = existing.username;
              acc.username = existing.username;
            }
          }

          if (accEmail && !areEmailsEqual(existing.email, accEmail)) {
            // Check if accEmail is already taken by ANY other account
            const emailCheck = isEmailTakenOnServer(accEmail, existing.id, existing.email, existing.username);
            if (!emailCheck.taken) {
              const oldEmailToPurge = existing.email;
              const upd = updateUserEmailServerWide(existing.id, accEmail, {
                username: accUser || existing.username,
                oldEmail: oldEmailToPurge,
                name: acc.name || existing.name,
                isVerified: Boolean(acc.emailVerified),
              });
              if (upd.success && upd.user) {
                existing = upd.user;
                usersChanged = true;
              }
            } else {
              // Revert to existing email if taken
              accEmail = existing.email;
              acc.email = existing.email;
            }
          }

          if (acc.phone && existing.phone !== acc.phone) { existing.phone = acc.phone; usersChanged = true; }
          if (acc.age !== undefined && existing.age !== acc.age) { existing.age = acc.age; usersChanged = true; }
          if (acc.avatarColor && existing.avatarColor !== acc.avatarColor) { existing.avatarColor = acc.avatarColor; usersChanged = true; }
          if (acc.emailVerified !== undefined && existing.emailVerified !== acc.emailVerified) { existing.emailVerified = acc.emailVerified; usersChanged = true; }
          sanitizedAccounts.push(acc);
        } else if (accEmail || accUser) {
          const emailCheck = accEmail ? isEmailTakenOnServer(accEmail, accId) : { taken: false };
          const userCheck = accUser ? isUsernameTakenOnServer(accUser, accId) : { taken: false };
          if (!emailCheck.taken && !userCheck.taken) {
            const newUser: ServerUser = {
              id: acc.id,
              username: accUser || (accEmail ? accEmail.split('@')[0] : `user_${Date.now()}`),
              email: accEmail,
              passwordHash: '',
              name: acc.name || 'User',
              phone: acc.phone,
              age: acc.age,
              avatarColor: acc.avatarColor || 'from-emerald-500 to-teal-600',
              createdAt: acc.createdAt || new Date().toISOString(),
              emailVerified: Boolean(acc.emailVerified),
            };
            users.push(newUser);
            usersChanged = true;
            sanitizedAccounts.push(acc);
          } else {
            // If email or username taken, do not allow illegal sub-account to be synced as-is
            console.warn('[Sync Accounts] Rejected duplicate sub-account email/username:', accEmail, accUser);
          }
        } else {
          sanitizedAccounts.push(acc);
        }
      }

      if (usersChanged) {
        saveUsers(users);
      }

      const ledgers = getLedgers();
      const accountsKey = `${userId}_accounts_list`;
      ledgers[accountsKey] = {
        contacts: [],
        transactions: sanitizedAccounts,
        walletCash: 0,
        updatedAt: new Date().toISOString(),
      };
      saveLedgers(ledgers);
    } catch (e) {
      console.warn('[Sync accounts to users error]', e);
    }

    return res.json({ success: true, message: 'تم حفظ ومزامنة الحسابات مع السيرفر بنجاح ✓' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في حفظ الحسابات' });
  }
});

// RESOLVE IDENTIFIER (Username or Email -> User Profile & Associated Email for Login)
app.all(['/api/auth/resolve-identifier', '/auth/resolve-identifier', '/api/auth/resolve-email', '/auth/resolve-email'], (req, res) => {
  try {
    const rawId = String(req.body?.identifier || req.query?.identifier || req.body?.username || req.query?.username || '').trim();
    if (!rawId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم أو البريد الإلكتروني مطلوب' });
    }
    const cleanId = rawId.toLowerCase();
    const cleanIdNoAt = cleanId.replace(/^@+/, '');

    const users = getUsers();
    let matched = users.find((u) => {
      if (!u) return false;
      const uUser = String(u.username || '').toLowerCase().replace(/^@+/, '');
      const uEmail = String(u.email || '').toLowerCase();
      const uId = String(u.id || '').toLowerCase();
      const uPhone = String(u.phone || '').trim().toLowerCase();
      return uUser === cleanIdNoAt || areEmailsEqual(uEmail, cleanId) || uId === cleanId || uPhone === cleanId;
    });

    if (!matched) {
      // Also check ledgers.json sub-accounts
      try {
        const ledgers = getLedgers();
        for (const [key, entry] of Object.entries(ledgers)) {
          if (key.endsWith('_accounts_list') && entry && Array.isArray(entry.transactions)) {
            for (const acc of entry.transactions) {
              if (!acc) continue;
              const aUser = String(acc.username || '').toLowerCase().replace(/^@+/, '');
              const aEmail = String(acc.email || '').toLowerCase();
              const aId = String(acc.id || '').toLowerCase();
              if (aUser === cleanIdNoAt || areEmailsEqual(aEmail, cleanId) || aId === cleanId) {
                matched = {
                  id: acc.id,
                  username: acc.username || aUser,
                  email: acc.email || '',
                  passwordHash: '',
                  name: acc.name,
                  phone: acc.phone,
                  age: acc.age,
                  avatarColor: acc.avatarColor,
                  createdAt: acc.createdAt || new Date().toISOString(),
                  emailVerified: Boolean(acc.emailVerified || acc.mode === 'ONLINE'),
                };
                break;
              }
            }
          }
          if (matched) break;
        }
      } catch {}
    }

    if (!matched) {
      return res.status(404).json({ success: false, error: 'لم يتم العثور على حساب بهذا المعرف' });
    }

    return res.json({
      success: true,
      id: matched.id,
      username: matched.username,
      email: matched.email,
      name: matched.name,
      emailVerified: Boolean(matched.emailVerified),
      avatarColor: matched.avatarColor,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في معالجة الطلب' });
  }
});

// 6. GET USER ACCOUNTS LIST
app.post(['/api/sync/get-accounts', '/sync/get-accounts'], (req, res) => {
  try {
    const { userId } = req.body || {};
    if (!userId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم مطلوب' });
    }

    const ledgers = getLedgers();
    const accountsKey = `${userId}_accounts_list`;
    const entry = ledgers[accountsKey];

    if (!entry || !Array.isArray(entry.transactions) || entry.transactions.length === 0) {
      return res.json({ success: true, hasData: false, accounts: [] });
    }

    return res.json({
      success: true,
      hasData: true,
      accounts: entry.transactions,
      updatedAt: entry.updatedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطأ في جلب الحسابات' });
  }
});

// 5. SEARCH USERS BY USERNAME (For online transactions)
app.get(['/api/users/search', '/users/search'], (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase().replace(/^@/, '');
    if (!q) {
      return res.json({ success: true, users: [] });
    }

    const users = getUsers();
    const matches = users
      .filter(
        (u) =>
          u.username.toLowerCase().includes(q) ||
          u.name.toLowerCase().includes(q)
      )
      .slice(0, 10)
      .map((u) => ({
        id: u.id,
        username: u.username,
        name: u.name,
        avatarColor: u.avatarColor || 'from-emerald-500 to-teal-600',
      }));

    return res.json({ success: true, users: matches });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في البحث' });
  }
});

// 6. ONLINE TRANSACTION CREATION & REAL RECIPIENT NOTIFICATION
app.post(['/api/transactions/create-online', '/transactions/create-online'], async (req, res) => {
  try {
    const { senderUserId, senderUsername, senderName, targetUsername, transaction } = req.body;

    if (!senderUsername || !targetUsername || !transaction) {
      return res.status(400).json({
        success: false,
        error: 'بيانات المعاملة واسم المستخدم للمرسل والمستلم مطلوبة',
      });
    }

    const cleanTargetUser = String(targetUsername).trim().toLowerCase().replace(/^@/, '');
    const cleanSenderUser = String(senderUsername).trim().toLowerCase().replace(/^@/, '');

    const users = getUsers();
    const targetUser = users.find((u) => u.username.toLowerCase() === cleanTargetUser);
    const sender = users.find((u) => u.id === senderUserId || u.username.toLowerCase() === cleanSenderUser);

    let emailDispatched = false;

    if (targetUser && targetUser.email) {
      const amountVal = Math.abs(transaction.originalAmount || transaction.signedAmount || 0);
      const curr = transaction.originalCurrency || 'USD';
      const actionText =
        transaction.signedAmount > 0
          ? 'استلام / دفعة لصالحك'
          : 'دين / دفعة عليك';

      const emailResult = await sendEmailOtp(
        targetUser.email,
        `إشعار معاملة جديدة على FairShare من @${cleanSenderUser}`,
        `#${transaction.id.slice(-6)}`,
        `قام المستخدم @${cleanSenderUser} (${senderName || sender?.name || 'صديقك'}) بإضافة معاملة مالية جديدة معك:
        المبلغ: ${amountVal} ${curr} (${actionText})
        الحالة الحالية: بانتظار موافقتك وتأكيدك.
        يرجى فتح تطبيق FairShare لمراجعة المعاملة وتأكيد صحتها رسمياً أو رفضها.`,
        `New transaction request from @${cleanSenderUser} for ${amountVal} ${curr}. Please review and confirm in FairShare.`
      );

      emailDispatched = emailResult.sent;
    }

    // Mirror to target user's online ledger in server
    if (targetUser) {
      const ledgers = getLedgers();
      const targetOnlineKeys = new Set<string>([
        `${targetUser.id}_${targetUser.id}_ONLINE`,
        `${targetUser.id}_acc_current_ONLINE`,
        `${targetUser.id}_acc_main_ONLINE`,
      ]);

      // Also include any existing online ledger keys for this target user
      for (const k of Object.keys(ledgers)) {
        if (k.startsWith(`${targetUser.id}_`) && k.endsWith('_ONLINE') && !k.endsWith('_accounts_list')) {
          targetOnlineKeys.add(k);
        }
      }

      // Invert signed amount for the counterparty
      const mirroredTx = {
        ...transaction,
        id: `tx_mirror_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        originalTxId: transaction.id,
        contactName: senderName || `@${cleanSenderUser}`,
        senderUsername: cleanSenderUser,
        targetUsername: cleanTargetUser,
        signedAmount: -transaction.signedAmount,
        status: 'PENDING_APPROVAL',
        isImmutable: false,
        note: transaction.note ? `[من @${cleanSenderUser}] ${transaction.note}` : `[معاملة من @${cleanSenderUser}]`,
      };

      const nowIso = new Date().toISOString();

      for (const targetKey of targetOnlineKeys) {
        const targetEntry = ledgers[targetKey] || {
          contacts: [],
          transactions: [],
          walletCash: typeof targetUser.walletCash === 'number' ? targetUser.walletCash : 0,
          currency: targetUser.preferredCurrency || 'USD',
          walletCurrency: targetUser.walletCurrency || targetUser.preferredCurrency || 'USD',
          secondaryCurrency: targetUser.secondaryCurrency || 'LBP',
          updatedAt: nowIso,
        };

        if (!Array.isArray(targetEntry.contacts)) targetEntry.contacts = [];
        if (!Array.isArray(targetEntry.transactions)) targetEntry.transactions = [];

        // Ensure sender is in target user's contacts
        const existingContact = targetEntry.contacts.find((c: any) =>
          c.name?.toLowerCase() === (senderName || cleanSenderUser).toLowerCase() ||
          (cleanSenderUser && c.name?.toLowerCase().includes(cleanSenderUser.toLowerCase()))
        );

        if (!existingContact) {
          targetEntry.contacts.push({
            id: `cnt_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            name: senderName || `@${cleanSenderUser}`,
            phone: sender?.phone || '',
            netBalanceUSD: 0,
            currency: transaction.originalCurrency || 'USD',
            avatarColor: sender?.avatarColor || 'from-emerald-500 to-teal-600',
            createdAt: nowIso,
            isOnlineVerified: true,
          });
        }

        // Avoid duplicate mirrored txs
        if (!targetEntry.transactions.some((t: any) => t.id === mirroredTx.id || t.originalTxId === transaction.id)) {
          targetEntry.transactions.unshift(mirroredTx);
        }
        targetEntry.updatedAt = nowIso;
        ledgers[targetKey] = targetEntry;
      }

      saveLedgers(ledgers);
    }

    return res.json({
      success: true,
      targetUserFound: !!targetUser,
      targetEmail: targetUser ? targetUser.email : null,
      emailSent: emailDispatched,
      message: targetUser
        ? `تم إرسال إشعار المعاملة إلى بريد @${cleanTargetUser} وإضافتها إلى حسابه بانتظار موافقته!`
        : `تم تسجيل المعاملة بنجاح (المعرف @${cleanTargetUser} غير مسجل حالياً بالسيرفر)`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في معالجة المعاملة أونلاين' });
  }
});

// 7. ONLINE TRANSACTION CONFIRMATION / REJECTION NOTIFICATION
app.post(['/api/transactions/respond-online', '/transactions/respond-online'], async (req, res) => {
  try {
    const { responderUsername, senderUsername, actionType, transactionId, amount, currency, reason } = req.body;

    if (!responderUsername || !senderUsername || !actionType) {
      return res.status(400).json({ success: false, error: 'بيانات الرد غير مكتملة' });
    }

    const cleanSender = String(senderUsername).trim().toLowerCase().replace(/^@/, '');
    const cleanResponder = String(responderUsername).trim().toLowerCase().replace(/^@/, '');

    const users = getUsers();
    const senderUser = users.find((u) => u.username.toLowerCase() === cleanSender);
    const responderUser = users.find((u) => u.username.toLowerCase() === cleanResponder);

    const isConfirmed = actionType === 'CONFIRM';
    const finalStatus = isConfirmed ? 'CONFIRMED' : 'REJECTED';

    // 1. Update ledgers in server storage for both users immediately
    const ledgers = getLedgers();

    const updateLedgerTransaction = (userObj: ServerUser | undefined, isSender: boolean) => {
      if (!userObj) return;
      for (const [key, entry] of Object.entries(ledgers)) {
        if (!key.startsWith(`${userObj.id}_`) || !Array.isArray(entry.transactions)) continue;
        let matched = false;
        for (const tx of entry.transactions) {
          const isMatch =
            tx.id === transactionId ||
            tx.originalTxId === transactionId ||
            (transactionId && tx.id && (tx.id.includes(transactionId) || transactionId.includes(tx.id)));

          if (isMatch) {
            tx.status = finalStatus;
            tx.confirmedBy = cleanResponder;
            tx.isImmutable = isConfirmed;
            if (reason) tx.rejectionReason = reason;
            matched = true;

            // If confirmed, update the netBalanceUSD of the related contact
            if (isConfirmed && Array.isArray(entry.contacts)) {
              const counterName = isSender ? cleanResponder : cleanSender;
              const contact = entry.contacts.find((c: any) =>
                c.name?.toLowerCase().includes(counterName) ||
                (c.name && counterName.includes(c.name.toLowerCase()))
              );
              if (contact) {
                contact.netBalanceUSD = (contact.netBalanceUSD || 0) + (tx.signedAmount || 0);
                if (tx.signedAmount > 0) {
                  contact.totalGivenUSD = (contact.totalGivenUSD || 0) + tx.signedAmount;
                } else if (tx.signedAmount < 0) {
                  contact.totalPaidUSD = (contact.totalPaidUSD || 0) + Math.abs(tx.signedAmount);
                }
              }
            }
          }
        }
        if (matched) {
          entry.updatedAt = new Date().toISOString();
        }
      }
    };

    updateLedgerTransaction(responderUser, false);
    updateLedgerTransaction(senderUser, true);
    saveLedgers(ledgers);

    // 2. Send email notification to sender if registered
    if (senderUser && senderUser.email) {
      await sendEmailOtp(
        senderUser.email,
        isConfirmed
          ? `✓ تم تأكيد المعاملة المالية رسمياً بواسطة @${cleanResponder}`
          : `✕ تم رفض المعاملة المالية بواسطة @${cleanResponder}`,
        isConfirmed ? 'مؤكدة رسمياً' : 'مرفوضة',
        isConfirmed
          ? `قام @${cleanResponder} بمراجعة المعاملة المالية معك (${amount || ''} ${currency || ''}) وتأكيد صحتها رسمياً! أصبحت المعاملة موثقة في السيرفر وغير قابلة للحذف.`
          : `قام @${cleanResponder} برفض المعاملة المالية رقم (${transactionId || ''})${reason ? `، والسبب: "${reason}"` : ''}.`,
        `Transaction response from @${cleanResponder}: ${actionType}`
      );
    }

    return res.json({
      success: true,
      finalStatus,
      message: isConfirmed
        ? `تم توثيق المعاملة وتحديث السجلات رسمياً للمستخدمين @${cleanSender} و @${cleanResponder}`
        : `تم تسجيل رفض المعاملة وتحديث السجلات`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في معالجة الرد' });
  }
});

// Server Diagnostics & SMTP Debugger
app.get(['/api/debug', '/api/debug/smtp', '/debug'], async (_req, res) => {
  const envCheck = {
    has_SMTP_USER: Boolean(process.env.SMTP_USER || process.env.GMAIL_USER),
    SMTP_USER_preview: (process.env.SMTP_USER || process.env.GMAIL_USER || '').slice(0, 4) + '***',
    has_SMTP_PASS: Boolean(process.env.SMTP_PASS || process.env.GMAIL_PASS || process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASSWORD),
    SMTP_PASS_length: (process.env.SMTP_PASS || process.env.GMAIL_PASS || process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASSWORD || '').length,
    has_SMTP_FROM: Boolean(process.env.SMTP_FROM || process.env.GMAIL_FROM),
    node_version: process.version,
    is_vercel: Boolean(process.env.VERCEL),
  };

  let smtpVerifyResult = 'not_tested';
  let smtpVerifyError: any = null;

  try {
    const transporter = getMailTransporter();
    if (!transporter) {
      smtpVerifyResult = 'transporter_is_null_missing_credentials';
    } else {
      await transporter.verify();
      smtpVerifyResult = 'verified_successfully';
    }
  } catch (err: any) {
    smtpVerifyResult = 'failed';
    smtpVerifyError = {
      message: err?.message,
      code: err?.code,
      responseCode: err?.responseCode,
    };
  }

  res.json({
    status: 'debug_info',
    timestamp: new Date().toISOString(),
    environment: envCheck,
    smtp: {
      result: smtpVerifyResult,
      error: smtpVerifyError,
    },
  });
});

// Server Health check
app.get(['/api/health', '/health', '/api'], (_req, res) => {
  res.json({ status: 'ok', serverTime: new Date().toISOString() });
});

// Catch-all for unmatched API routes to ensure JSON is returned and never Vite HTML
app.all(['/api', '/api/*', '/auth', '/auth/*'], (req, res) => {
  res.status(404).json({
    success: false,
    error: `المسار المطلوب ${req.method} ${req.originalUrl || req.url} غير موجود في السيرفر`,
  });
});

// Global error handler to always return JSON and never crash with HTML 500
app.use((err: any, _req: any, res: any, next: any) => {
  console.error('[FairShare Unhandled Error]', err);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(200).json({
    success: false,
    error: err?.message || 'حدث خطأ في معالجة الطلب في السيرفر',
  });
});

// Vercel Serverless Function Handler
export default function handler(req: any, res: any) {
  try {
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        try {
          req.body = JSON.parse(req.body);
        } catch {}
      }
      req._body = true;
    }

    let originalUrl = 
      req.query?.__url ||
      req.headers['x-forwarded-uri'] ||
      req.headers['x-vercel-original-url'] ||
      req.headers['x-matched-path'];

    if (!originalUrl && typeof req.url === 'string' && req.url.includes('__url=')) {
      try {
        const u = new URL(req.url, 'http://localhost');
        originalUrl = u.searchParams.get('__url');
      } catch {}
    }

    if (originalUrl) {
      req.url = String(originalUrl);
    }

    return new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve(undefined);
        }
      };

      res.on('finish', done);
      res.on('close', done);
      res.on('error', done);

      if (res.writableEnded || res.finished) {
        return done();
      }

      try {
        app(req, res);
      } catch (err: any) {
        console.error('[Vercel Express Execution Error]', err);
        if (!res.headersSent) {
          try {
            res.status(500).json({ success: false, error: err?.message || 'Server error' });
          } catch {}
        }
        done();
      }
    });
  } catch (err: any) {
    console.error('[Vercel Handler Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: err?.message || 'Server error' });
    }
  }
}

export { app };
