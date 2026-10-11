/**
 * API Service for FairShare Server
 * Handles User Registration with OTP Verification, Login, Profile Updates (Email/Password),
 * and Server Backup/Sync.
 * 
 * STRICT PRIVACY RULE:
 * Lock credentials (PIN code, Pattern path, and biometric keys) are NEVER sent
 * to the server. They are stored strictly local to the device in hardware/localStorage.
 */

import { Contact, Transaction, AppSyncMode, UserAccount, CurrencyCode } from '../types';
import {
  saveLedgerToFirestore,
  getLedgerFromFirestore,
  saveUserToFirestore,
  getUserFromFirestore,
  saveAccountsToFirestore,
  getAccountsFromFirestore,
  isFirebaseConfigured,
  firebaseRegisterUser,
  firebaseLoginUser,
  firebaseUpdatePassword,
  firebaseForceSetPassword,
  firebaseUpdateEmail,
  searchUsersInFirestore,
  checkFirebaseAvailability,
} from './firebase';
import { safeString } from '../utils/safeString';
import { canonicalizeEmail, areEmailsEqual } from '../utils/canonicalEmail';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  createdAt: string;
  emailVerified?: boolean;
  walletCash?: number;
  preferredCurrency?: CurrencyCode;
  walletCurrency?: CurrencyCode;
  secondaryCurrency?: CurrencyCode;
}

export interface AuthResponse {
  success: boolean;
  user?: AuthUser;
  token?: string;
  message?: string;
  error?: string;
  email?: string;
  emailSent?: boolean;
  smtpError?: string;
  otp?: string;
}

export function normalizeAuthResponse(data: any): AuthResponse {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'استجابة غير صالحة من السيرفر' };
  }
  const isSuccess = Boolean(data.success);
  let errorMsg: string | undefined = undefined;
  if (!isSuccess) {
    if (data.error) {
      errorMsg = safeString(data.error);
    } else if (data.message) {
      errorMsg = safeString(data.message);
    } else if (data.code) {
      errorMsg = safeString(data);
    } else {
      errorMsg = safeString(data, 'حدث خطأ في معالجة الطلب');
    }
  }
  return {
    ...data,
    success: isSuccess,
    error: errorMsg,
    message: data.message ? safeString(data.message) : undefined,
    otp: data.otp ? String(data.otp) : undefined,
  };
}

const CREDENTIALS_KEY = 'fairshare_user_credentials_v1';
const USERS_REGISTRY_KEY = 'fairshare_registered_users_registry_v2';

export interface StoredUserRecord {
  user: AuthUser;
  password?: string;
  savedAt: string;
}

export function saveRegisteredUser(user: AuthUser, password?: string) {
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    const registry: Record<string, StoredUserRecord> = raw ? JSON.parse(raw) : {};
    
    registry[user.id] = {
      user: { ...user },
      password: password || registry[user.id]?.password,
      savedAt: new Date().toISOString(),
    };
    
    localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
    
    if (password) {
      saveLocalCredential(user.username, password, user);
      saveLocalCredential(user.email, password, user);
      if (user.phone) saveLocalCredential(user.phone, password, user);
    }
  } catch {}
}

export function getRegisteredUsersList(): StoredUserRecord[] {
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Object.values(parsed);
  } catch {
    return [];
  }
}

export function findLocalRegisteredUser(identifier: string): StoredUserRecord | null {
  if (!identifier) return null;
  const rawId = identifier.trim();
  const cleanId = rawId.toLowerCase();
  const cleanIdNoAt = cleanId.replace(/^@+/, '');
  const all = getRegisteredUsersList();
  
  for (const record of all) {
    const u = record.user;
    if (!u) continue;
    if (u.id === cleanId) return record;
    if (u.username && (u.username.toLowerCase() === cleanId || u.username.toLowerCase().replace(/^@+/, '') === cleanIdNoAt)) return record;
    if (u.email && (u.email.toLowerCase() === cleanId || areEmailsEqual(u.email, rawId))) return record;
    if (u.phone && (u.phone.trim() === rawId || u.phone.trim().toLowerCase() === cleanId)) return record;
    if (u.name && u.name.trim().toLowerCase() === cleanId) return record;
  }
  return null;
}

export function removeRegisteredUser(identifier: string) {
  if (!identifier) return;
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (!raw) return;
    const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
    const cleanId = identifier.trim().toLowerCase().replace(/^@+/, '');
    for (const [key, val] of Object.entries(registry)) {
      if (
        key.toLowerCase() === cleanId ||
        val.user?.id?.toLowerCase() === cleanId ||
        val.user?.email?.toLowerCase() === cleanId ||
        val.user?.username?.toLowerCase().replace(/^@+/, '') === cleanId
      ) {
        delete registry[key];
      }
    }
    localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
  } catch {}
}

export function removeLocalCredential(identifier: string) {
  if (!identifier) return;
  try {
    const creds = JSON.parse(localStorage.getItem(CREDENTIALS_KEY) || '{}');
    const cleanId = identifier.trim().toLowerCase().replace(/^@+/, '');
    delete creds[cleanId];
    delete creds[identifier.trim().toLowerCase()];
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
  } catch {}
}

export function freeEmailFromLocalRegistries(oldEmail: string, newEmail?: string, userId?: string) {
  if (!oldEmail) return;
  const cleanOld = oldEmail.trim().toLowerCase();
  const cleanNew = newEmail ? newEmail.trim().toLowerCase() : '';
  const cleanUid = userId ? userId.trim().toLowerCase() : '';

  removeLocalCredential(cleanOld);
  removeRegisteredUser(cleanOld);

  // Clean up inside USERS_REGISTRY_KEY
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
      let changed = false;
      for (const [key, val] of Object.entries(registry)) {
        if (!val?.user) continue;
        if (areEmailsEqual(val.user.email, cleanOld)) {
          if (cleanNew && (key.toLowerCase() === cleanUid || val.user.id?.toLowerCase() === cleanUid)) {
            val.user.email = cleanNew;
            changed = true;
          } else {
            delete registry[key];
            changed = true;
          }
        }
      }
      if (changed) {
        localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
      }
    }
  } catch {}

  // Clean up in accounts list in localStorage
  try {
    const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
    if (rawAccs) {
      const accs = JSON.parse(rawAccs);
      if (Array.isArray(accs)) {
        let accsChanged = false;
        for (const a of accs) {
          if (a && areEmailsEqual(a.email, cleanOld)) {
            if (cleanNew && a.id?.toLowerCase() === cleanUid) {
              a.email = cleanNew;
              accsChanged = true;
            } else if (!cleanUid || a.id?.toLowerCase() === cleanUid) {
              a.email = cleanNew || '';
              accsChanged = true;
            }
          }
        }
        if (accsChanged) {
          localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(accs));
        }
      }
    }
  } catch {}
}

export function saveLocalCredential(identifier: string, password: string, user?: Partial<AuthUser>) {
  try {
    const creds = JSON.parse(localStorage.getItem(CREDENTIALS_KEY) || '{}');
    const cleanId = identifier.trim().toLowerCase().replace(/^@+/, '');
    creds[cleanId] = password;
    if (user?.id) creds[user.id.trim().toLowerCase()] = password;
    if (user?.email) creds[user.email.trim().toLowerCase()] = password;
    if (user?.username) creds[user.username.trim().toLowerCase().replace(/^@+/, '')] = password;
    if (user?.phone) creds[user.phone.trim().toLowerCase()] = password;
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
  } catch {}
}

export function getLocalCredential(identifier: string): string | null {
  if (!identifier) return null;
  try {
    const creds = JSON.parse(localStorage.getItem(CREDENTIALS_KEY) || '{}');
    const cleanId = identifier.trim().toLowerCase().replace(/^@+/, '');
    if (creds[cleanId]) return creds[cleanId];
    if (creds[identifier.trim().toLowerCase()]) return creds[identifier.trim().toLowerCase()];

    // Persistent fallback: check USERS_REGISTRY_KEY
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
      if (registry[cleanId]?.password) return registry[cleanId].password!;
      if (registry[identifier]?.password) return registry[identifier].password!;
      for (const rec of Object.values(registry)) {
        if (
          rec.password &&
          (rec.user?.id?.toLowerCase() === cleanId ||
           rec.user?.email?.toLowerCase() === cleanId ||
           areEmailsEqual(rec.user?.email || '', identifier) ||
           rec.user?.username?.toLowerCase().replace(/^@+/, '') === cleanId)
        ) {
          return rec.password;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface SyncResponse {
  success: boolean;
  message?: string;
  hasData?: boolean;
  contacts?: Contact[];
  transactions?: Transaction[];
  walletCash?: number;
  currency?: CurrencyCode;
  walletCurrency?: CurrencyCode;
  secondaryCurrency?: CurrencyCode;
  updatedAt?: string;
  error?: string;
}

const AUTH_STORAGE_KEY = 'fairshare_auth_session_v1';

export const apiService = {
  getCurrentSession(): { user: AuthUser; token: string } | null {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  },

  saveSession(user: AuthUser, token: string) {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ user, token }));
    saveUserToFirestore(user).catch(() => {});
  },

  updateSessionUser(updates: Partial<AuthUser>) {
    const current = this.getCurrentSession();
    if (current) {
      const updatedUser = { ...current.user, ...updates };
      this.saveSession(updatedUser, current.token);
      return updatedUser;
    }
    return null;
  },

  async refreshSessionUser(): Promise<AuthUser | null> {
    const current = this.getCurrentSession();
    if (!current?.user?.id) return null;
    try {
      if (isFirebaseConfigured()) {
        const fbUser = await getUserFromFirestore(current.user.id);
        if (fbUser) {
          const merged: AuthUser = {
            ...current.user,
            ...fbUser,
            emailVerified: Boolean(fbUser.emailVerified || current.user.emailVerified),
          };
          this.saveSession(merged, current.token);
          return merged;
        }
      }
    } catch (e) {
      console.warn('[refreshSessionUser warning]', e);
    }
    return current.user;
  },

  clearSession() {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  },

  /**
   * Resolves an identifier (Username or Email) to full user record & associated email
   */
  async resolveIdentifier(identifier: string): Promise<{ success: boolean; email?: string; username?: string; user?: AuthUser } | null> {
    if (!identifier) return null;
    const rawId = identifier.trim();
    const cleanId = rawId.toLowerCase();
    const cleanIdNoAt = cleanId.replace(/^@+/, '');

    // 1. Check local storage registry
    const local = findLocalRegisteredUser(cleanId);
    if (local?.user?.email) {
      return { success: true, email: local.user.email, username: local.user.username, user: local.user };
    }

    // 2. Query server identifier resolver
    try {
      const res = await fetch(`/api/auth/resolve-identifier?identifier=${encodeURIComponent(rawId)}`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.email) {
          return { success: true, email: data.email, username: data.username, user: data };
        }
      }
    } catch {}

    // 3. Check Firebase Firestore if configured
    if (isFirebaseConfigured() && !cleanId.includes('@')) {
      try {
        const { getDbInstance } = await import('./firebase');
        const db = getDbInstance();
        if (db) {
          const { collection, query, where, getDocs } = await import('firebase/firestore');
          const usersRef = collection(db, 'fairshare_users');
          const q = query(usersRef, where('username', '==', cleanIdNoAt));
          const snap = await getDocs(q);
          if (!snap.empty) {
            const d = snap.docs[0].data();
            if (d && d.email) {
              return { success: true, email: d.email, username: d.username, user: d as any };
            }
          }
        }
      } catch {}
    }

    return null;
  },

  /**
   * Real-time availability check for username and email (Ultra-fast & Comprehensive)
   */
  async checkAvailability(
    params: {
      username?: string;
      email?: string;
      userId?: string;
      excludeUserId?: string;
      currentEmail?: string;
      excludeEmail?: string;
    },
    signal?: AbortSignal
  ): Promise<{ usernameTaken: boolean; emailTaken: boolean; serverVerified: boolean }> {
    let usernameTaken = false;
    let emailTaken = false;
    let serverVerified = false;

    const cleanUser = params.username ? params.username.trim().toLowerCase().replace(/^@+/, '') : '';
    const cleanEmail = params.email ? params.email.trim().toLowerCase() : '';
    const cleanUserId = (params.userId || params.excludeUserId || '').trim().toLowerCase();
    const cleanExEmail = (params.excludeEmail || params.currentEmail || '').trim().toLowerCase();

    if (!cleanUser && !cleanEmail) {
      return { usernameTaken: false, emailTaken: false, serverVerified: false };
    }

    // If caller explicitly excludes this email (e.g. restoring own email), it's available
    if (cleanEmail && cleanExEmail && areEmailsEqual(cleanEmail, cleanExEmail)) {
      emailTaken = false;
    }

    // 1. Instant optimistic check against local storage accounts (only if no server check can be performed)
    let localUserTaken = false;
    let localEmailTaken = false;

    if (cleanUser) {
      const allRegUsers = getRegisteredUsersList();
      if (allRegUsers.some((rec) => {
        if (!rec?.user?.username) return false;
        const rUser = rec.user.username.trim().toLowerCase().replace(/^@+/, '');
        const rId = String(rec.user.id || '').trim().toLowerCase();
        if (cleanUserId && rId === cleanUserId) return false;
        return rUser === cleanUser;
      })) {
        localUserTaken = true;
      }
      try {
        const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
        if (Array.isArray(localAccounts) && localAccounts.some((a: any) => {
          const aUser = (a?.username || '').trim().toLowerCase().replace(/^@+/, '');
          const aId = String(a?.id || '').trim().toLowerCase();
          return Boolean(aUser && aUser === cleanUser && (!cleanUserId || aId !== cleanUserId));
        })) {
          localUserTaken = true;
        }
      } catch {}
    }

    if (cleanEmail && (!cleanExEmail || !areEmailsEqual(cleanEmail, cleanExEmail))) {
      const localRec = findLocalRegisteredUser(cleanEmail);
      if (localRec && (!cleanUserId || (localRec.user.id.toLowerCase() !== cleanUserId && localRec.user.username.toLowerCase().replace(/^@+/, '') !== cleanUser))) {
        localEmailTaken = true;
      }
      const allRegUsers = getRegisteredUsersList();
      if (allRegUsers.some((rec) => {
        if (!rec?.user) return false;
        const rEmail = (rec.user.email || '').toLowerCase();
        const rId = String(rec.user.id || '').toLowerCase();
        const rUser = (rec.user.username || '').toLowerCase().replace(/^@+/, '');
        const isSame = Boolean(
          (cleanUserId && rId === cleanUserId) ||
          (cleanUser && rUser === cleanUser) ||
          (cleanExEmail && areEmailsEqual(rEmail, cleanExEmail))
        );
        return areEmailsEqual(rEmail, cleanEmail) && !isSame;
      })) {
        localEmailTaken = true;
      }
      try {
        const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
        if (Array.isArray(localAccounts) && localAccounts.some((a: any) => {
          const aEmail = (a?.email || '').toLowerCase();
          const aId = String(a?.id || '').toLowerCase();
          const aUser = (a?.username || '').toLowerCase().replace(/^@+/, '');
          const isSame = Boolean(
            (cleanUserId && aId === cleanUserId) ||
            (cleanUser && aUser === cleanUser) ||
            (cleanExEmail && areEmailsEqual(aEmail, cleanExEmail))
          );
          return areEmailsEqual(aEmail, cleanEmail) && !isSame;
        })) {
          localEmailTaken = true;
        }
      } catch {}
    }

    // 2. Direct fast fetch to server endpoint with 2.5s timeout and caller signal support (AUTHORITATIVE)
    try {
      const q = new URLSearchParams();
      if (cleanUser) q.set('username', cleanUser);
      if (cleanEmail) q.set('email', cleanEmail);
      if (cleanUserId) q.set('userId', cleanUserId);
      if (cleanExEmail) q.set('excludeEmail', cleanExEmail);

      const controller = new AbortController();
      const internalTimeout = setTimeout(() => controller.abort(), 2500);

      // Listen to external caller abort signal if provided
      if (signal) {
        signal.addEventListener('abort', () => controller.abort(), { once: true });
      }

      const res = await fetch(`/api/auth/check-availability?${q.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Cache-Control': 'no-cache',
        },
        body: JSON.stringify({
          username: cleanUser,
          email: cleanEmail,
          userId: cleanUserId,
          excludeEmail: cleanExEmail,
          currentEmail: cleanExEmail,
        }),
        signal: controller.signal,
      });
      clearTimeout(internalTimeout);

      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.serverVerified) {
          let verifiedThisCall = true;
          if (cleanUser) {
            if (data.usernameChecked) {
              usernameTaken = Boolean(data.usernameTaken);
              if (!data.usernameTaken) {
                // Server confirms username is free: purge any stale local cache
                removeRegisteredUser(cleanUser);
                localUserTaken = false;
              }
            } else {
              verifiedThisCall = false;
            }
          }
          if (cleanEmail) {
            if (data.emailChecked) {
              emailTaken = Boolean(data.emailTaken);
              if (!data.emailTaken) {
                // Server confirms email is free: purge any stale local cache
                removeRegisteredUser(cleanEmail);
                localEmailTaken = false;
              }
            } else {
              verifiedThisCall = false;
            }
          }
          if (verifiedThisCall) {
            serverVerified = true;
          }
        }
      }
    } catch {}

    // Strict local duplicate enforcement: if local check confirmed taken by another account, enforce it
    if (localEmailTaken && (!cleanExEmail || !areEmailsEqual(cleanEmail, cleanExEmail))) {
      emailTaken = true;
    }
    if (localUserTaken) {
      usernameTaken = true;
    }

    // 3. Fallback to Firebase ONLY if server check could not be completed
    if (!serverVerified && isFirebaseConfigured() && (!usernameTaken || !emailTaken)) {
      try {
        const fbPromise = checkFirebaseAvailability({
          username: !usernameTaken ? cleanUser : undefined,
          email: !emailTaken ? cleanEmail : undefined,
          userId: cleanUserId || undefined,
          excludeUserId: cleanUserId || undefined,
          currentEmail: cleanExEmail || undefined,
          excludeEmail: cleanExEmail || undefined,
        });
        const timeoutPromise = new Promise<{ usernameTaken: boolean; emailTaken: boolean }>((r) =>
          setTimeout(() => r({ usernameTaken: false, emailTaken: false }), 2000)
        );
        const fbRes = await Promise.race([fbPromise, timeoutPromise]);
        if (fbRes.usernameTaken) {
          usernameTaken = true;
          serverVerified = true;
        }
        if (fbRes.emailTaken) {
          emailTaken = true;
          serverVerified = true;
        }
      } catch {}
    }

    // 4. Cached active session check: only check if querying against someone OTHER than the active user
    const current = this.getCurrentSession();
    const isCurrentSessionUser = Boolean(
      (cleanUserId && current?.user?.id?.toLowerCase() === cleanUserId) ||
      (cleanUser && current?.user?.username?.toLowerCase().replace(/^@+/, '') === cleanUser) ||
      (cleanExEmail && current?.user?.email && areEmailsEqual(current.user.email, cleanExEmail))
    );
    if (!isCurrentSessionUser) {
      if (cleanUser && current?.user?.username && current.user.username.toLowerCase().replace(/^@+/, '') === cleanUser) {
        usernameTaken = true;
        serverVerified = true;
      }
      if (cleanEmail && current?.user?.email && areEmailsEqual(current.user.email, cleanEmail) && (!cleanExEmail || !areEmailsEqual(cleanEmail, cleanExEmail))) {
        emailTaken = true;
        serverVerified = true;
      }
    }

    return { usernameTaken, emailTaken, serverVerified };
  },

  /**
   * Helper to fetch with automatic background retry (resolves cold starts & temporary 502/503 hiccups)
   */
  async _fetchWithRetry(
    url: string,
    options: RequestInit,
    retries = 2,
    delayMs = 600
  ): Promise<{ ok: boolean; status: number; text: string; data: any }> {
    let lastError: any = null;
    let lastStatus = 0;
    let lastText = '';

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, options);
        lastStatus = res.status;
        const text = await res.text();
        lastText = text;

        let data: any = null;
        try {
          data = JSON.parse(text);
        } catch {}

        // If response is valid JSON or standard client error (4xx), return immediately
        if (data && typeof data === 'object') {
          return { ok: res.ok, status: res.status, text, data };
        }

        if (res.ok) {
          return { ok: true, status: res.status, text, data };
        }

        // If status >= 500 (e.g. cold start, proxy gateway timeout), wait and retry
        if (res.status >= 500 && attempt < retries) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }

        return { ok: false, status: res.status, text, data };
      } catch (err: any) {
        lastError = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
      }
    }

    return {
      ok: false,
      status: lastStatus,
      text: lastText || lastError?.message || '',
      data: null,
    };
  },

  /**
   * 1. Register: Registers account in Firebase (or server) and enables immediate login access
   */
  async registerInit(params: {
    username: string;
    email: string;
    password: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
  }): Promise<AuthResponse> {
    const cleanUser = params.username.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = params.email.trim().toLowerCase();
    const cleanParams = {
      ...params,
      username: cleanUser,
      email: cleanEmail,
      name: params.name.trim(),
    };

    // 1. Fast local check against known duplicates
    const allReg = getRegisteredUsersList();
    const localUserMatch = allReg.find((r) => r?.user?.username && r.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser);
    const localEmailMatch = allReg.find((r) => r?.user?.email && areEmailsEqual(r.user.email, cleanEmail));
    if (localUserMatch || localEmailMatch) {
      return {
        success: false,
        error: 'Account already exists. Please login instead.',
      };
    }

    // 2. Direct fast registration on Server (authoritative check & storage in users.json)
    try {
      const controller = new AbortController();
      const timerId = setTimeout(() => controller.abort(), 6000);

      const res = await fetch('/api/auth/register-init', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(cleanParams),
        signal: controller.signal,
      });

      clearTimeout(timerId);

      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      if (data && typeof data === 'object') {
        const normalized = normalizeAuthResponse(data);
        if (normalized.success && normalized.user && normalized.token) {
          this.saveSession(normalized.user, normalized.token);
          saveRegisteredUser(normalized.user, cleanParams.password);
          saveLocalCredential(cleanParams.username, cleanParams.password, normalized.user);
          saveLocalCredential(cleanParams.email, cleanParams.password, normalized.user);
          if (cleanParams.phone) saveLocalCredential(cleanParams.phone, cleanParams.password, normalized.user);

          // Non-blocking Firebase registration in background if configured
          if (isFirebaseConfigured()) {
            firebaseRegisterUser(
              cleanParams.email,
              cleanParams.password,
              cleanParams.name,
              cleanParams.username,
              cleanParams.phone,
              cleanParams.age,
              cleanParams.avatarColor,
              normalized.user.id
            ).catch(() => {});
          }

          return normalized;
        }

        return normalized;
      }
    } catch (err: any) {
      console.warn('[AuthService] registerInit direct attempt failed:', err);
    }

    // 3. Fallback to Firebase if server was unreachable
    if (isFirebaseConfigured()) {
      try {
        const fbRes = await firebaseRegisterUser(
          cleanParams.email,
          cleanParams.password,
          cleanParams.name,
          cleanParams.username,
          cleanParams.phone,
          cleanParams.age,
          cleanParams.avatarColor
        );
        if (fbRes.success && fbRes.user) {
          const token = `fb_tok_${fbRes.user.id}_${Date.now()}`;
          this.saveSession(fbRes.user, token);
          saveRegisteredUser(fbRes.user, cleanParams.password);
          saveLocalCredential(cleanParams.username, cleanParams.password, fbRes.user);
          saveLocalCredential(cleanParams.email, cleanParams.password, fbRes.user);

          return {
            success: true,
            user: fbRes.user,
            token,
            message: 'تم إنشاء الحساب بنجاح والدخول مباشرة!',
          };
        } else if (fbRes.error) {
          return { success: false, error: fbRes.error };
        }
      } catch (fbErr: any) {
        console.warn('[Firebase Register Catch]', fbErr);
      }
    }

    return {
      success: false,
      error: 'تعذر إتمام عملية التسجيل. يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً.',
    };
  },

  /**
   * Send Email Verification OTP (6-digit code via Gmail SMTP)
   */
  async sendVerifyEmailOtp(userId: string, email?: string, username?: string): Promise<{ success: boolean; message?: string; error?: string }> {
    const cleanUserId = String(userId || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim().toLowerCase().replace(/^@+/, '');

    const endpoints = ['/api/auth/send-verify-email-otp', '/auth/send-verify-email-otp'];
    for (const endpoint of endpoints) {
      try {
        const result = await this._fetchWithRetry(
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: JSON.stringify({ userId: cleanUserId, email: cleanEmail, username: cleanUsername }),
          },
          1,
          800
        );

        if (result.status === 404) {
          continue;
        }

        if (result.data && typeof result.data === 'object') {
          return {
            success: Boolean(result.data.success),
            message: result.data.message ? safeString(result.data.message) : undefined,
            error: result.data.error ? safeString(result.data.error) : (result.data.success ? undefined : 'تعذر إرسال رمز التحقق'),
          };
        }

        if (!result.ok) {
          const errMsg = result.data?.error || result.text || `خطأ في استجابة الخادم (${result.status})`;
          return { success: false, error: safeString(errMsg) };
        }
      } catch (err: any) {
        console.warn(`[Auth] sendVerifyEmailOtp attempt on ${endpoint} failed:`, err);
      }
    }

    return { success: false, error: 'تعذر إرسال رمز التحقق، يرجى المحاولة بعد قليل' };
  },

  /**
   * Confirm Email Verification OTP (6-digit code) and mark verified in session & Firestore
   */
  async confirmVerifyEmailOtp(userId: string, otp: string, email?: string, username?: string): Promise<AuthResponse> {
    const endpoints = ['/api/auth/confirm-verify-email-otp', '/auth/confirm-verify-email-otp'];
    const cleanUsername = String(username || '').trim().toLowerCase().replace(/^@+/, '');
    for (const endpoint of endpoints) {
      try {
        const result = await this._fetchWithRetry(
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: JSON.stringify({ userId, otp, email, username: cleanUsername }),
          },
          1,
          800
        );

        if (result.status === 404) continue;

        if (result.data && typeof result.data === 'object') {
          const data = result.data;
          if (data && data.success && data.user) {
            const currentSession = this.getCurrentSession();
            const updatedUser: AuthUser = {
              ...(currentSession?.user || {}),
              ...data.user,
              emailVerified: true,
            };
            const currentTok = currentSession?.token || `tok_${data.user.id || userId}`;
            this.saveSession(updatedUser, currentTok);

            // Also ensure Firestore & Firebase Auth login credentials have emailVerified = true
            if (isFirebaseConfigured() && updatedUser.id) {
              saveUserToFirestore({
                id: updatedUser.id,
                username: updatedUser.username,
                email: updatedUser.email,
                name: updatedUser.name,
                phone: updatedUser.phone,
                age: updatedUser.age,
                avatarColor: updatedUser.avatarColor,
                emailVerified: true,
              }).catch((e) => console.warn('[Firestore emailVerified sync warning]', e));
              const pass = getLocalCredential(userId) || getLocalCredential(updatedUser.email) || (updatedUser.username ? getLocalCredential(updatedUser.username) : undefined);
              firebaseUpdateEmail(updatedUser.email, pass || undefined, email).catch(() => {});
            }

            return {
              success: true,
              message: safeString(data.message) || 'تم توثيق وتأكيد البريد الإلكتروني بنجاح ✓',
              user: updatedUser,
            };
          }
          return normalizeAuthResponse(data);
        }
      } catch (err: any) {
        console.warn(`[Auth] confirmVerifyEmailOtp error on ${endpoint}:`, err);
      }
    }
    return { success: false, error: 'تعذر الاتصال بالسيرفر لتأكيد الرمز' };
  },

  /**
   * 2. Register Step 2: Verify OTP received in user's email and activate account
   */
  async registerVerify(params: {
    email: string;
    otp: string;
  }): Promise<AuthResponse> {
    const cleanEmail = params.email.trim().toLowerCase();
    const cleanOtp = params.otp.trim();

    const endpoints = ['/api/auth/register-verify', '/api/auth/verify-otp', '/auth/register-verify'];

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: JSON.stringify({ email: cleanEmail, otp: cleanOtp }),
        });

        if (res.status === 404) continue;

        const text = await res.text();
        let data: any = null;
        try {
          data = JSON.parse(text);
        } catch {}

        if (data && typeof data === 'object') {
          const normalized = normalizeAuthResponse(data);
          if (normalized.success && normalized.user && normalized.token) {
            this.saveSession(normalized.user, normalized.token);
          }
          return normalized;
        }
      } catch (err: any) {
        console.warn('[AuthService] registerVerify attempt failed:', err);
      }
    }

    return {
      success: false,
      error: 'تعذر التحقق من رمز التأكيد، يرجى التأكد من اتصال الإنترنت والمحاولة ثانية.',
    };
  },

  /**
   * 3. Register: Resend OTP to user's email
   */
  async registerResendOtp(email: string): Promise<AuthResponse> {
    const cleanEmail = email.trim().toLowerCase();
    const endpoints = ['/api/auth/register-resend-otp', '/api/auth/resend-otp', '/auth/register-resend-otp'];

    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
            },
            body: JSON.stringify({ email: cleanEmail }),
          });

          if (res.status === 404) break;

          const text = await res.text();
          let data: any = null;
          try {
            data = JSON.parse(text);
          } catch {}

          if (data && typeof data === 'object') {
            return normalizeAuthResponse(data);
          }

          if (attempt === 0 && res.status >= 500) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
        } catch (err: any) {
          console.warn(`[AuthService] registerResendOtp attempt ${attempt + 1} failed:`, err);
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
        }
      }
    }

    return {
      success: false,
      error: 'تعذر إعادة إرسال رمز التحقق حالياً. يرجى التأكد من اتصال الإنترنت والمحاولة بعد قليل.',
    };
  },


  /**
   * Login: Signs in via Server endpoint (fast and authoritative) with safe Firebase and offline fallbacks
   */
  async login(params: {
    identifier: string;
    password: string;
  }): Promise<AuthResponse> {
    const cleanId = params.identifier.trim().toLowerCase();
    let targetEmail = cleanId.includes('@') ? cleanId : '';

    // If identifier is a username, resolve its associated email in advance for Firebase Auth
    if (!targetEmail) {
      try {
        const resolved = await this.resolveIdentifier(cleanId);
        if (resolved?.email && resolved.email.includes('@')) {
          targetEmail = resolved.email.toLowerCase().trim();
        }
      } catch {}
    }

    // 1. Call server auth endpoint FIRST (authoritative source of truth, fast and handles usernames & emails)
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      if (res.ok && data && data.success && data.user && data.token) {
        const normalized = normalizeAuthResponse(data);
        if (normalized.user && normalized.token) {
          saveRegisteredUser(normalized.user, params.password);
          this.saveSession(normalized.user, normalized.token);
        }
        // Non-blocking Firebase sync in background if configured and user has email
        if (isFirebaseConfigured()) {
          const fbTargetEmail = normalized.user?.email || targetEmail;
          if (fbTargetEmail && fbTargetEmail.includes('@')) {
            firebaseLoginUser(fbTargetEmail, params.password).catch(() => {});
          }
        }
        return normalized;
      }

      // Check local user registry if server rejected or user is not found on server
      const localRecord = findLocalRegisteredUser(cleanId);
      const cleanPass = params.password.trim();
      const localPass = localRecord?.password || getLocalCredential(cleanId);

      if (localRecord?.user && localPass && (localPass === cleanPass || localPass === params.password)) {
        const token = `tok_loc_${localRecord.user.id}_${Date.now()}`;
        this.saveSession(localRecord.user, token);
        saveRegisteredUser(localRecord.user, cleanPass);

        // Re-sync user to server in background so server also learns about this user!
        fetch('/api/auth/sync-credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: localRecord.user.username,
            password: cleanPass,
            user: localRecord.user,
          }),
        }).catch(() => {});

        return {
          success: true,
          user: localRecord.user,
          token,
          message: 'تم تسجيل الدخول بنجاح!',
        };
      }

      if (data && typeof data === 'object') {
        // If server explicitly returned 401, check if Firebase has credentials for this account
        if (res.status === 401 && isFirebaseConfigured()) {
          try {
            const fbRes = await firebaseLoginUser(targetEmail || cleanId, params.password);
            if (fbRes.success && fbRes.user) {
              const token = `fb_tok_${fbRes.user.id}_${Date.now()}`;
              this.saveSession(fbRes.user, token);
              saveRegisteredUser(fbRes.user, params.password);
              return { success: true, user: fbRes.user, token };
            }
          } catch {}
        }
        return normalizeAuthResponse(data);
      }
    } catch (err: any) {
      console.warn('[Auth] Server login fetch error or timeout:', err);
    }

    // 2. If server was unreachable or timed out, check local user registry
    const cleanPass = params.password.trim();
    const localRecord = findLocalRegisteredUser(cleanId);
    const localPass = localRecord?.password || getLocalCredential(cleanId);

    if (localRecord?.user && localPass && (localPass === cleanPass || localPass === params.password)) {
      const token = `tok_loc_${localRecord.user.id}_${Date.now()}`;
      this.saveSession(localRecord.user, token);
      saveRegisteredUser(localRecord.user, cleanPass);
      return {
        success: true,
        user: localRecord.user,
        token,
        message: 'تم تسجيل الدخول بنجاح!',
      };
    }

    // 3. Try Firebase fallback if configured
    if (isFirebaseConfigured()) {
      try {
        const fbRes = await firebaseLoginUser(targetEmail || cleanId, params.password);
        if (fbRes.success && fbRes.user) {
          const token = `fb_tok_${fbRes.user.id}_${Date.now()}`;
          this.saveSession(fbRes.user, token);
          saveRegisteredUser(fbRes.user, params.password);
          return {
            success: true,
            user: fbRes.user,
            token,
          };
        } else if (fbRes.error && fbRes.error !== 'FIREBASE_REQUIRES_EMAIL') {
          return {
            success: false,
            error: fbRes.error,
          };
        }
      } catch (fbErr: any) {
        console.warn('[Firebase Login Warning]', fbErr);
      }
    }

    return {
      success: false,
      error: 'اسم المستخدم أو كلمة المرور غير صحيحة، أو تعذر الاتصال بالسيرفر',
    };
  },

  /**
   * Helper to ensure local credential cache has updated password
   */
  updateLocalStoredPassword(userId: string, newPass: string, email?: string, username?: string) {
    saveLocalCredential(userId, newPass, { id: userId, email, username });
  },

  /**
   * Change Password Method 1: With Old Password
   */
  async changePasswordDirect(params: {
    userId: string;
    oldPassword: string;
    newPassword: string;
    confirmPassword: string;
    email?: string;
    username?: string;
  }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/change-password-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const serverRes = await res.json();
      if (serverRes && serverRes.success) {
        saveLocalCredential(params.userId, params.newPassword, {
          id: params.userId,
          email: params.email,
          username: params.username,
        });

        if (isFirebaseConfigured()) {
          firebaseForceSetPassword(params.newPassword).catch(() => {});
        }

        return {
          ...serverRes,
          success: true,
          message: serverRes.message ? safeString(serverRes.message) : 'تم تغيير كلمة المرور بنجاح ✓',
        };
      }

      return {
        success: false,
        error: serverRes?.error ? safeString(serverRes.error) : 'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة ثانية',
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر الاتصال بالسيرفر لتغيير كلمة المرور' };
    }
  },

  /**
   * Change Password Method 2 Step 1: Send Reset OTP to registered email
   */
  async sendPasswordResetOtp(params: {
    userId?: string;
    email?: string;
    username?: string;
  }): Promise<{ success: boolean; message?: string; error?: string; email?: string; code?: string }> {
    try {
      const res = await fetch('/api/auth/send-reset-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر إرسال رمز الاستعادة، يرجى التحقق من اتصال الإنترنت' };
    }
  },

  /**
   * Change Password Method 2 Step 2: Confirm OTP and set new password
   */
  async resetPasswordWithOtp(params: {
    userId?: string;
    email?: string;
    username?: string;
    otp: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/reset-password-with-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();

      if (data && data.success) {
        saveLocalCredential(params.userId || params.email || '', params.newPassword, {
          id: params.userId,
          email: params.email,
          username: params.username,
        });

        if (isFirebaseConfigured()) {
          firebaseForceSetPassword(params.newPassword).catch(() => {});
        }

        return {
          ...data,
          success: true,
          message: data.message ? safeString(data.message) : 'تم إعادة تعيين كلمة المرور بنجاح ✓',
        };
      }

      return {
        ...data,
        success: false,
        error: data?.error ? safeString(data.error) : 'رمز التحقق غير صحيح أو انتهت صلاحيته',
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر إعادة تعيين كلمة المرور' };
    }
  },

  /**
   * Change Email Step 1: Send OTP to current (old) email or new email (if unverified)
   */
  async sendEmailChangeOtp(params: {
    userId: string;
    newEmail: string;
    currentEmail?: string;
    username?: string;
    name?: string;
    isUnverified?: boolean;
    lang?: string;
  }): Promise<{ success: boolean; message?: string; error?: string; currentEmail?: string; code?: string; isUnverified?: boolean }> {
    try {
      const session = this.getCurrentSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-lang': params.lang || 'ar',
      };
      if (session?.token) {
        headers['Authorization'] = `Bearer ${session.token}`;
      }

      const res = await fetch('/api/auth/send-email-change-otp', {
        method: 'POST',
        headers,
        body: JSON.stringify(params),
      });
      const data = await res.json();
      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر إرسال رمز التحقق' };
    }
  },

  /**
   * Change Email Step 2: Verify OTP and update email in database and session
   */
  async verifyEmailChange(params: {
    userId: string;
    otp: string;
    currentEmail?: string;
    username?: string;
    newEmail?: string;
    lang?: string;
  }): Promise<{ success: boolean; user?: AuthUser; message?: string; error?: string }> {
    try {
      const session = this.getCurrentSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-lang': params.lang || 'ar',
      };
      if (session?.token) {
        headers['Authorization'] = `Bearer ${session.token}`;
      }

      const res = await fetch('/api/auth/verify-email-change', {
        method: 'POST',
        headers,
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (res.ok && data.success && data.user) {
        this.updateSessionUser({ email: data.user.email, emailVerified: Boolean(data.user.emailVerified) });

        const cleanOldEmail = (params.currentEmail || '').trim().toLowerCase();

        // Update credentials store with new email and detach old email
        const existingPass =
          getLocalCredential(params.userId) ||
          (data.user.username ? getLocalCredential(data.user.username) : null) ||
          (params.newEmail ? getLocalCredential(params.newEmail) : null) ||
          (cleanOldEmail ? getLocalCredential(cleanOldEmail) : null);

        if (cleanOldEmail) {
          removeLocalCredential(cleanOldEmail);
        }

        if (existingPass) {
          saveLocalCredential(data.user.email, existingPass, data.user);
          if (data.user.username) saveLocalCredential(data.user.username, existingPass, data.user);
          if (data.user.id) saveLocalCredential(data.user.id, existingPass, data.user);
          if (params.userId) saveLocalCredential(params.userId, existingPass, data.user);
        }

        // Update local registered users registry and detach old email
        try {
          const raw = localStorage.getItem(USERS_REGISTRY_KEY);
          if (raw) {
            const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
            for (const [key, val] of Object.entries(registry)) {
              if (
                val.user?.id === data.user.id ||
                (data.user.username && val.user?.username?.toLowerCase().replace(/^@+/, '') === data.user.username.toLowerCase().replace(/^@+/, '')) ||
                (cleanOldEmail && val.user?.email && areEmailsEqual(val.user.email, cleanOldEmail))
              ) {
                val.user.email = data.user.email;
                if (data.user.emailVerified !== undefined) {
                  val.user.emailVerified = data.user.emailVerified;
                }
              }
              if (cleanOldEmail && (key.toLowerCase() === cleanOldEmail || areEmailsEqual(key, cleanOldEmail))) {
                delete registry[key];
              }
            }
            localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
          }
        } catch {}

        saveRegisteredUser(data.user, existingPass || undefined);

        // Sync to Firestore & Firebase Auth (real login method)
        saveUserToFirestore(data.user).catch(() => {});
        if (isFirebaseConfigured()) {
          try {
            await firebaseUpdateEmail(data.user.email, existingPass || undefined, params.currentEmail);
          } catch (e) {
            console.warn('[Firebase email update error]', e);
          }
        }
      }
      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر التحقق من الرمز' };
    }
  },

  /**
   * Updates user profile (Name, Phone, Age, AvatarColor) and syncs across Server, Firestore, and Session
   */
  async updateProfile(params: {
    userId: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
    email?: string;
    username?: string;
  }): Promise<{ success: boolean; user?: AuthUser; message?: string; error?: string }> {
    // 1. Update session in memory and localStorage immediately
    const updatedFields: Partial<AuthUser> = {
      name: params.name.trim(),
      phone: params.phone?.trim() || undefined,
      age: params.age,
      avatarColor: params.avatarColor,
    };
    this.updateSessionUser(updatedFields);

    // 2. Save to Firebase Firestore if configured
    const current = this.getCurrentSession();
    if (current?.user) {
      saveUserToFirestore({
        ...current.user,
        ...updatedFields,
      }).catch((e) => console.warn('[Firestore update profile warning]', e));
    }

    // 4. Save to Server database
    try {
      const res = await fetch('/api/auth/update-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (data && data.success && data.user) {
        this.updateSessionUser(data.user);
        return {
          success: true,
          user: data.user,
          message: data.message ? safeString(data.message) : 'تم حفظ البيانات بنجاح ✓',
        };
      }
      return {
        success: true,
        user: current?.user,
        message: 'تم حفظ البيانات بنجاح ✓',
      };
    } catch {
      return {
        success: true,
        user: current?.user,
        message: 'تم حفظ البيانات بنجاح ✓',
      };
    }
  },

  /**
   * Syncs contacts and transactions to the server and Firebase Firestore cloud database.
   * STRICT: PIN code and pattern are excluded!
   */
  async backupLedger(params: {
    userId: string;
    accountId: string;
    mode: AppSyncMode;
    contacts: Contact[];
    transactions: Transaction[];
    walletCash: number;
    currency?: CurrencyCode;
    walletCurrency?: CurrencyCode;
    secondaryCurrency?: CurrencyCode;
  }): Promise<SyncResponse> {
    try {
      // Direct backup to Firebase Firestore cloud database
      saveLedgerToFirestore(params.userId, params.accountId, params.mode, {
        contacts: params.contacts,
        transactions: params.transactions,
        walletCash: params.walletCash,
      }).catch((err) => console.warn('[Backup] Firestore async error:', err));

      const res = await fetch('/api/sync/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر مزامنة السجلات مع السيرفر' };
    }
  },

  /**
   * Directly syncs wallet cash balance and currencies to server in real time
   */
  async syncWalletCash(params: {
    userId: string;
    walletCash: number;
    currency?: CurrencyCode;
    walletCurrency?: CurrencyCode;
    secondaryCurrency?: CurrencyCode;
  }): Promise<boolean> {
    try {
      const res = await fetch('/api/sync/wallet-cash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      return Boolean(data?.success);
    } catch {
      return false;
    }
  },

  async restoreLedger(params: {
    userId: string;
    accountId: string;
    mode: AppSyncMode;
  }): Promise<SyncResponse> {
    try {
      const res = await fetch('/api/sync/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (data && data.success && data.hasData) {
        return data;
      }

      // Fallback: If server has no records yet, try Firebase Firestore cloud database!
      const firestoreData = await getLedgerFromFirestore(params.userId, params.accountId, params.mode);
      if (firestoreData && (firestoreData.contacts?.length > 0 || firestoreData.transactions?.length > 0 || typeof firestoreData.walletCash === 'number')) {
        return {
          success: true,
          hasData: true,
          contacts: firestoreData.contacts,
          transactions: firestoreData.transactions,
          walletCash: firestoreData.walletCash,
          currency: firestoreData.currency as any,
          walletCurrency: firestoreData.walletCurrency as any,
          secondaryCurrency: firestoreData.secondaryCurrency as any,
          updatedAt: firestoreData.updatedAt,
        };
      }

      return data;
    } catch (err: any) {
      // In case server fetch fails (offline or server error), try Firestore directly
      try {
        const firestoreData = await getLedgerFromFirestore(params.userId, params.accountId, params.mode);
        if (firestoreData) {
          return {
            success: true,
            hasData: true,
            contacts: firestoreData.contacts,
            transactions: firestoreData.transactions,
            walletCash: firestoreData.walletCash,
            currency: firestoreData.currency as any,
            walletCurrency: firestoreData.walletCurrency as any,
            secondaryCurrency: firestoreData.secondaryCurrency as any,
            updatedAt: firestoreData.updatedAt,
          };
        }
      } catch {}
      return { success: false, error: 'تعذر استرجاع السجلات من السيرفر' };
    }
  },

  /**
   * Search registered users by username for online transactions
   */
  async searchUsers(query: string): Promise<{ id: string; username: string; name: string; avatarColor?: string }[]> {
    try {
      const res = await fetch(`/api/users/search?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.users) && data.users.length > 0) {
        return data.users;
      }
    } catch {}

    // Direct Firestore search fallback (ideal for Vercel deployment)
    try {
      return await searchUsersInFirestore(query);
    } catch {
      return [];
    }
  },

  /**
   * Create an online transaction and dispatch email notification to counterparty
   */
  async createOnlineTransaction(params: {
    senderUserId: string;
    senderUsername: string;
    senderName: string;
    targetUsername: string;
    transaction: any;
  }): Promise<{ success: boolean; targetUserFound?: boolean; emailSent?: boolean; message?: string }> {
    try {
      const res = await fetch('/api/transactions/create-online', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: 'تعذر إرسال إشعار المعاملة أونلاين' };
    }
  },

  /**
   * Confirm or reject an online transaction with mutual verification
   */
  async respondOnlineTransaction(params: {
    responderUsername: string;
    senderUsername: string;
    actionType: 'CONFIRM' | 'REJECT';
    transactionId: string;
    amount?: number;
    currency?: string;
    reason?: string;
  }): Promise<{ success: boolean; message?: string; finalStatus?: string }> {
    try {
      const res = await fetch('/api/transactions/respond-online', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: 'تعذر إرسال تأكيد المعاملة' };
    }
  },

  /**
   * Saves and syncs user accounts (profiles) list across Server and Firebase Firestore
   */
  async saveUserAccounts(userId: string, accounts: UserAccount[]): Promise<boolean> {
    if (!userId || !Array.isArray(accounts)) return false;

    // 1. Save to Firebase Firestore if configured
    saveAccountsToFirestore(userId, accounts).catch((e) =>
      console.warn('[Firestore save accounts warning]', e)
    );

    // 2. Save to Server database
    try {
      const res = await fetch('/api/sync/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, accounts }),
      });
      const data = await res.json();
      return Boolean(data?.success);
    } catch {
      return false;
    }
  },

  /**
   * Retrieves user accounts (profiles) list from Server or Firebase Firestore
   */
  async getUserAccounts(userId: string): Promise<UserAccount[] | null> {
    if (!userId) return null;

    // 1. Try server
    try {
      const res = await fetch('/api/sync/get-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();
      if (data && data.success && data.hasData && Array.isArray(data.accounts) && data.accounts.length > 0) {
        return data.accounts;
      }
    } catch {}

    // 2. Try Firestore fallback
    try {
      const fbAccounts = await getAccountsFromFirestore(userId);
      if (fbAccounts && Array.isArray(fbAccounts) && fbAccounts.length > 0) {
        return fbAccounts;
      }
    } catch {}

    return null;
  },
};
