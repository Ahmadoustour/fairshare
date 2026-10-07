/**
 * API Service for FairShare Server
 * Handles User Registration with OTP Verification, Login, Profile Updates (Email/Password),
 * and Server Backup/Sync.
 * 
 * STRICT PRIVACY RULE:
 * Lock credentials (PIN code, Pattern path, and biometric keys) are NEVER sent
 * to the server. They are stored strictly local to the device in hardware/localStorage.
 */

import { Contact, Transaction, AppSyncMode } from '../types';
import {
  saveLedgerToFirestore,
  getLedgerFromFirestore,
  saveUserToFirestore,
  getUserFromFirestore,
  isFirebaseConfigured,
  firebaseRegisterUser,
  firebaseLoginUser,
  firebaseUpdatePassword,
  searchUsersInFirestore,
} from './firebase';
import { safeString } from '../utils/safeString';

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

export interface SyncResponse {
  success: boolean;
  message?: string;
  hasData?: boolean;
  contacts?: Contact[];
  transactions?: Transaction[];
  walletCash?: number;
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
   * Real-time availability check for username and email
   */
  async checkAvailability(params: {
    username?: string;
    email?: string;
  }): Promise<{ usernameTaken: boolean; emailTaken: boolean }> {
    try {
      const q = new URLSearchParams();
      if (params.username) q.set('username', params.username.trim());
      if (params.email) q.set('email', params.email.trim());
      const res = await fetch(`/api/auth/check-availability?${q.toString()}`);
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          return {
            usernameTaken: !!data.usernameTaken,
            emailTaken: !!data.emailTaken,
          };
        }
      }
    } catch {}

    // Fallback check against cached session
    const current = this.getCurrentSession();
    let usernameTaken = false;
    let emailTaken = false;
    if (params.username && current?.user?.username?.toLowerCase() === params.username.toLowerCase().trim()) {
      usernameTaken = true;
    }
    if (params.email && current?.user?.email?.toLowerCase() === params.email.toLowerCase().trim()) {
      emailTaken = true;
    }
    return { usernameTaken, emailTaken };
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
    const cleanParams = {
      ...params,
      username: params.username.trim().toLowerCase(),
      email: params.email.trim().toLowerCase(),
      name: params.name.trim(),
    };

    // 1. If Firebase is configured (default), register directly with Firebase Auth & Firestore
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

          // Synchronize with server in background if available
          fetch('/api/auth/register-init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cleanParams),
          }).catch(() => {});

          return {
            success: true,
            user: fbRes.user,
            token,
            message: 'تم إنشاء الحساب بنجاح عبر فايربيز والدخول مباشرة!',
          };
        } else if (fbRes.error) {
          return {
            success: false,
            error: fbRes.error,
          };
        }
      } catch (fbErr: any) {
        console.warn('[Firebase Register Catch]', fbErr);
      }
    }

    const endpoints = ['/api/auth/register-init', '/api/auth/register', '/auth/register-init'];

    for (const endpoint of endpoints) {
      try {
        const controller = new AbortController();
        const timerId = setTimeout(() => controller.abort(), 8000);

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: JSON.stringify(cleanParams),
          signal: controller.signal,
        });

        clearTimeout(timerId);

        if (res.status === 404) {
          continue;
        }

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
        console.warn('[AuthService] registerInit network attempt failed:', err);
      }
    }

    return {
      success: false,
      error: 'تعذر إتمام عملية التسجيل. يرجى التحقق من اتصال الإنترنت أو إعدادات فايربيز.',
    };
  },

  /**
   * Send Email Verification OTP (6-digit code via Gmail SMTP)
   */
  async sendVerifyEmailOtp(userId: string, email?: string): Promise<{ success: boolean; message?: string; error?: string }> {
    const cleanUserId = String(userId || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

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
            body: JSON.stringify({ userId: cleanUserId, email: cleanEmail }),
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
  async confirmVerifyEmailOtp(userId: string, otp: string, email?: string): Promise<AuthResponse> {
    const endpoints = ['/api/auth/confirm-verify-email-otp', '/auth/confirm-verify-email-otp'];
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
            body: JSON.stringify({ userId, otp, email }),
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

            // Also ensure Firestore user record has emailVerified = true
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
            try {
              const usersKey = 'fairshare_local_users_v1';
              const localUsers = JSON.parse(localStorage.getItem(usersKey) || '[]');
              if (!localUsers.some((u: any) => u.id === normalized.user!.id)) {
                localUsers.push(normalized.user);
                localStorage.setItem(usersKey, JSON.stringify(localUsers));
              }
            } catch {}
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
   * Login: Signs in via Firebase Auth or Server
   */
  async login(params: {
    identifier: string;
    password: string;
  }): Promise<AuthResponse> {
    const cleanId = params.identifier.trim().toLowerCase();

    // 1. Try Firebase Login first if configured
    if (isFirebaseConfigured()) {
      try {
        const fbRes = await firebaseLoginUser(cleanId, params.password);
        if (fbRes.success && fbRes.user) {
          const token = `fb_tok_${fbRes.user.id}_${Date.now()}`;
          this.saveSession(fbRes.user, token);
          return {
            success: true,
            user: fbRes.user,
            token,
          };
        } else if (fbRes.error) {
          return {
            success: false,
            error: fbRes.error,
          };
        }
      } catch (fbErr: any) {
        console.warn('[Firebase Login Warning]', fbErr);
      }
    }

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      if (res.ok && data && data.success && data.user && data.token) {
        const normalized = normalizeAuthResponse(data);
        if (normalized.user && normalized.token) {
          this.saveSession(normalized.user, normalized.token);
        }
        return normalized;
      }
      if (data && typeof data === 'object') {
        return normalizeAuthResponse(data);
      }
    } catch (err: any) {
      console.warn('[Auth] Server login unreachable:', err);
    }

    const current = this.getCurrentSession();
    if (
      current &&
      (current.user.username.toLowerCase() === cleanId ||
        current.user.email.toLowerCase() === cleanId)
    ) {
      return {
        success: true,
        user: current.user,
        token: current.token,
      };
    }

    // Fallback: Check local user registry for offline/serverless logins
    try {
      const usersKey = 'fairshare_local_users_v1';
      const localUsers = JSON.parse(localStorage.getItem(usersKey) || '[]');
      const match = localUsers.find(
        (u: any) =>
          (u.username?.toLowerCase() === cleanId || u.email?.toLowerCase() === cleanId) &&
          u.password === params.password
      );
      if (match) {
        const safeUser: AuthUser = {
          id: match.id,
          username: match.username,
          email: match.email,
          name: match.name,
          phone: match.phone,
          age: match.age,
          avatarColor: match.avatarColor,
          createdAt: match.createdAt,
        };
        this.saveSession(safeUser, `tok_${safeUser.id}`);
        saveUserToFirestore(safeUser).catch(() => {});
        return {
          success: true,
          user: safeUser,
          token: `tok_${safeUser.id}`,
        };
      }
    } catch {}

    return {
      success: false,
      error: 'اسم المستخدم أو كلمة المرور غير صحيحة (أو تعذر الوصول للسيرفر)',
    };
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
    let firebaseSuccess = false;

    // 1. If Firebase Auth is configured, attempt Firebase password update
    if (isFirebaseConfigured()) {
      try {
        const fbRes = await firebaseUpdatePassword(params.oldPassword, params.newPassword);
        if (fbRes.success) {
          firebaseSuccess = true;
        } else if (fbRes.error && (fbRes.error.includes('كلمة المرور القديمة') || fbRes.error.includes('ضعيفة'))) {
          return { success: false, error: fbRes.error };
        }
      } catch (err: any) {
        console.warn('[Firebase Change Password Warning]', err);
      }
    }

    // 2. Update local storage registry fallback
    try {
      const usersKey = 'fairshare_local_users_v1';
      const localUsers = JSON.parse(localStorage.getItem(usersKey) || '[]');
      const cleanEmail = params.email?.trim().toLowerCase();
      const cleanUser = params.username?.trim().toLowerCase();
      const matchIdx = localUsers.findIndex(
        (u: any) =>
          (params.userId && u.id === params.userId) ||
          (cleanEmail && u.email?.toLowerCase() === cleanEmail) ||
          (cleanUser && u.username?.toLowerCase() === cleanUser)
      );
      if (matchIdx !== -1) {
        if (!firebaseSuccess && localUsers[matchIdx].password && localUsers[matchIdx].password !== params.oldPassword) {
          return { success: false, error: 'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة ثانية' };
        }
        localUsers[matchIdx].password = params.newPassword;
        localStorage.setItem(usersKey, JSON.stringify(localUsers));
      }
    } catch {}

    // 3. Update server
    try {
      const res = await fetch('/api/auth/change-password-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (data && data.success) {
        return {
          ...data,
          success: true,
          message: data.message ? safeString(data.message) : 'تم تغيير كلمة المرور بنجاح ✓',
        };
      }
      if (firebaseSuccess) {
        return { success: true, message: 'تم تغيير كلمة المرور بنجاح ✓' };
      }
      return {
        success: false,
        error: data?.error ? safeString(data.error) : 'تعذر تغيير كلمة المرور',
      };
    } catch (err: any) {
      if (firebaseSuccess) {
        return { success: true, message: 'تم تغيير كلمة المرور بنجاح ✓' };
      }
      return { success: false, error: 'تعذر الاتصال بالسيرفر' };
    }
  },

  /**
   * Change Password Method 2 Step 1: Send Reset OTP to registered email
   */
  async sendPasswordResetOtp(params: {
    userId?: string;
    email?: string;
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
      return { success: false, error: 'تعذر إرسال رمز الاستعادة' };
    }
  },

  /**
   * Change Password Method 2 Step 2: Confirm OTP and set new password
   */
  async resetPasswordWithOtp(params: {
    userId?: string;
    email?: string;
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
      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'تعذر إعادة تعيين كلمة المرور' };
    }
  },

  /**
   * Change Email Step 1: Send OTP to current (old) email for ownership verification
   */
  async sendEmailChangeOtp(params: {
    userId: string;
    newEmail: string;
  }): Promise<{ success: boolean; message?: string; error?: string; currentEmail?: string; code?: string }> {
    try {
      const res = await fetch('/api/auth/send-email-change-otp', {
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
      return { success: false, error: 'تعذر إرسال رمز التحقق' };
    }
  },

  /**
   * Change Email Step 2: Verify OTP and update email in database and session
   */
  async verifyEmailChange(params: {
    userId: string;
    otp: string;
  }): Promise<{ success: boolean; user?: AuthUser; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/verify-email-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (res.ok && data.success && data.user) {
        this.updateSessionUser({ email: data.user.email, emailVerified: Boolean(data.user.emailVerified) });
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
      if (firestoreData && (firestoreData.contacts?.length > 0 || firestoreData.transactions?.length > 0)) {
        return {
          success: true,
          hasData: true,
          contacts: firestoreData.contacts,
          transactions: firestoreData.transactions,
          walletCash: firestoreData.walletCash,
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
  }): Promise<{ success: boolean; message?: string }> {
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
};
