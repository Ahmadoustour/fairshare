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

import { safeString } from '../utils/safeString';
import { canonicalizeEmail, areEmailsEqual } from '../utils/canonicalEmail';

export function getOrCreateDeviceId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      let devId = window.localStorage.getItem('fs_device_id');
      if (!devId) {
        devId = `dev_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`;
        window.localStorage.setItem('fs_device_id', devId);
      }
      return devId;
    }
  } catch {}
  return 'dev_web_client';
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  avatarImage?: string;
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
    const cleanUid = String(user.id || '').trim().toLowerCase();
    const cleanUname = String(user.username || '').trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = String(user.email || '').trim().toLowerCase();

    // Purge any stale keys/emails belonging to this exact user before saving updated record
    for (const [key, val] of Object.entries(registry)) {
      if (!val?.user) continue;
      const rUid = String(val.user.id || '').trim().toLowerCase();
      const rUname = String(val.user.username || '').trim().toLowerCase().replace(/^@+/, '');
      if ((cleanUid && (key.toLowerCase() === cleanUid || rUid === cleanUid)) || (cleanUname && rUname && rUname === cleanUname)) {
        const oldE = String(val.user.email || '').trim().toLowerCase();
        if (oldE && cleanEmail && !areEmailsEqual(oldE, cleanEmail)) {
          removeLocalCredential(oldE);
        }
        if (key !== user.id) {
          if (!password && val.password) {
            password = val.password;
          }
          delete registry[key];
        }
      }
    }

    registry[user.id] = {
      user: { ...user },
      password: password || registry[user.id]?.password,
      savedAt: new Date().toISOString(),
    };

    localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
    if (user.email) {
      unretireEmailLocally(user.email);
    }

    if (password) {
      saveLocalCredential(user.username, password, user);
      saveLocalCredential(user.email, password, user);
      if (user.phone) saveLocalCredential(user.phone, password, user);
    }
  } catch {}
}

export function reconcileLocalUserRegistries(
  authoritativeProfiles?: Array<Partial<AuthUser | UserAccount> | null | undefined>
) {
  try {
    const authById = new Map<string, string>();
    const authByUser = new Map<string, string>();

    const registerAuth = (p?: Partial<AuthUser | UserAccount> | null) => {
      if (!p) return;
      const pid = String(p.id || '').trim().toLowerCase();
      const puname = String(p.username || '').trim().toLowerCase().replace(/^@+/, '');
      const pemail = String(p.email || '').trim().toLowerCase();
      if (pemail && pemail.includes('@')) {
        if (pid) authById.set(pid, pemail);
        if (puname) authByUser.set(puname, pemail);
      }
    };

    try {
      const rawSess = localStorage.getItem('fairshare_auth_session_v1');
      if (rawSess) {
        const parsedSess = JSON.parse(rawSess);
        registerAuth(parsedSess?.user);
      }
    } catch {}

    if (Array.isArray(authoritativeProfiles)) {
      for (const p of authoritativeProfiles) registerAuth(p);
    }

    // 1. Deduplicate & heal USERS_REGISTRY_KEY so one user never retains older intermediate emails
    const rawReg = localStorage.getItem(USERS_REGISTRY_KEY);
    if (rawReg) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(rawReg);
      const bestById = new Map<string, { key: string; rec: StoredUserRecord }>();
      let regChanged = false;

      for (const [key, rec] of Object.entries(registry)) {
        if (!rec?.user) continue;
        const rId = String(rec.user.id || '').trim().toLowerCase();
        const rUser = String(rec.user.username || '').trim().toLowerCase().replace(/^@+/, '');
        const authEmail = (rId ? authById.get(rId) : undefined) || (rUser ? authByUser.get(rUser) : undefined);

        if (authEmail && rec.user.email && !areEmailsEqual(rec.user.email, authEmail)) {
          removeLocalCredential(rec.user.email);
          rec.user.email = authEmail;
          regChanged = true;
        }

        const identityKey = rId || (rUser ? `u:${rUser}` : key);
        const prev = bestById.get(identityKey);
        if (!prev) {
          bestById.set(identityKey, { key: rec.user.id || key, rec });
          if (rec.user.id && key !== rec.user.id) {
            regChanged = true;
          }
        } else {
          const prevTime = prev.rec.savedAt || '';
          const curTime = rec.savedAt || '';
          const pickCurrent = curTime >= prevTime;
          const loser = pickCurrent ? prev.rec : rec;
          const winner = pickCurrent ? rec : prev.rec;
          if (loser.user?.email && winner.user?.email && !areEmailsEqual(loser.user.email, winner.user.email)) {
            removeLocalCredential(loser.user.email);
          }
          if (!winner.password && loser.password) {
            winner.password = loser.password;
          }
          bestById.set(identityKey, { key: winner.user.id || prev.key, rec: winner });
          regChanged = true;
        }
      }

      if (regChanged) {
        const cleaned: Record<string, StoredUserRecord> = {};
        for (const { key, rec } of bestById.values()) {
          cleaned[key] = rec;
        }
        localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(cleaned));
      }
    }

    // 2. Reconcile fairshare_user_accounts_v1 against authoritative session/profiles
    if (authById.size > 0 || authByUser.size > 0) {
      const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
      if (rawAccs) {
        const accs = JSON.parse(rawAccs);
        if (Array.isArray(accs)) {
          let accsChanged = false;
          for (const a of accs) {
            if (!a) continue;
            const aId = String(a.id || '').trim().toLowerCase();
            const aUser = String(a.username || '').trim().toLowerCase().replace(/^@+/, '');
            const authEmail = (aId ? authById.get(aId) : undefined) || (aUser ? authByUser.get(aUser) : undefined);
            if (authEmail && a.email && !areEmailsEqual(a.email, authEmail)) {
              removeLocalCredential(a.email);
              a.email = authEmail;
              accsChanged = true;
            }
          }
          if (accsChanged) {
            localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(accs));
          }
        }
      }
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
  const isEmailInput = cleanId.includes('@');

  // Strict check: if this email was retired, never return a matching record for it
  if (isEmailInput && isEmailRetiredLocally(cleanId)) {
    return null;
  }

  const all = getRegisteredUsersList();
  
  for (const record of all) {
    const u = record.user;
    if (!u) continue;
    if (isEmailInput) {
      if (u.email && areEmailsEqual(u.email, rawId) && !isEmailRetiredLocally(u.email)) {
        return record;
      }
      continue;
    }
    if (u.id === cleanId) return record;
    if (u.username && (u.username.toLowerCase() === cleanId || u.username.toLowerCase().replace(/^@+/, '') === cleanIdNoAt)) return record;
    if (u.phone && (u.phone.trim() === rawId || u.phone.trim().toLowerCase() === cleanId)) return record;
    if (u.name && u.name.trim().toLowerCase() === cleanId) return record;
  }

  // Also search local user accounts list
  try {
    const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
    if (Array.isArray(localAccounts)) {
      for (const a of localAccounts) {
        if (!a) continue;
        const aUser = (a.username || '').trim().toLowerCase().replace(/^@+/, '');
        const aEmail = (a.email || '').trim().toLowerCase();
        const aId = String(a.id || '').trim().toLowerCase();
        if (isEmailInput) {
          if (aEmail && areEmailsEqual(aEmail, rawId) && !isEmailRetiredLocally(aEmail)) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
        } else {
          if (aId === cleanId) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
          if (aUser && (aUser === cleanId || aUser === cleanIdNoAt)) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
        }
      }
    }
  } catch {}

  return null;
}

export function removeRegisteredUser(identifier: string) {
  if (!identifier) return;
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (!raw) return;
    const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
    const cleanId = identifier.trim().toLowerCase().replace(/^@+/, '');
    const isEmail = cleanId.includes('@');
    for (const [key, val] of Object.entries(registry)) {
      if (
        key.toLowerCase() === cleanId ||
        (isEmail && key.includes('@') && areEmailsEqual(key, cleanId)) ||
        val.user?.id?.toLowerCase() === cleanId ||
        val.user?.email?.toLowerCase() === cleanId ||
        (isEmail && val.user?.email && areEmailsEqual(val.user.email, cleanId)) ||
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
    if (cleanId.includes('@')) {
      for (const k of Object.keys(creds)) {
        if (k.includes('@') && areEmailsEqual(k, cleanId)) {
          delete creds[k];
        }
      }
    }
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(creds));
  } catch {}
}

export function unretireEmailLocally(email: string) {
  if (!email || !email.includes('@')) return;
  try {
    const clean = email.trim().toLowerCase();
    const raw = localStorage.getItem('fairshare_retired_emails_v1');
    if (raw) {
      const retired = JSON.parse(raw);
      delete retired[clean];
      for (const [k, v] of Object.entries(retired)) {
        if (areEmailsEqual(k, clean) || ((v as any)?.oldEmail && areEmailsEqual((v as any).oldEmail, clean))) {
          delete retired[k];
        }
      }
      localStorage.setItem('fairshare_retired_emails_v1', JSON.stringify(retired));
    }
  } catch {}
}

export function isEmailRetiredLocally(email: string): boolean {
  if (!email || !email.includes('@')) return false;
  // Freed emails are 100% reusable by new accounts and never locked out
  return false;
}

export function freeEmailFromLocalRegistries(oldEmail: string, newEmail?: string, userId?: string, username?: string) {
  const cleanOld = (oldEmail || '').trim().toLowerCase();
  const cleanNew = newEmail ? newEmail.trim().toLowerCase() : '';
  const cleanUid = userId ? userId.trim().toLowerCase() : '';
  const cleanUname = username ? username.trim().toLowerCase().replace(/^@+/, '') : '';

  if (!cleanOld && !cleanUid && !cleanUname) return;

  // 1. Fully release oldEmail and newEmail from any local retired registers
  if (cleanOld) {
    unretireEmailLocally(cleanOld);
    removeLocalCredential(cleanOld);
  }
  if (cleanNew) {
    unretireEmailLocally(cleanNew);
  }

  // 2. Clean up inside USERS_REGISTRY_KEY (both target user's previous emails and any orphan holding cleanOld)
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
      let changed = false;
      for (const [key, val] of Object.entries(registry)) {
        if (!val?.user) continue;
        const rUid = String(val.user.id || '').trim().toLowerCase();
        const rUname = String(val.user.username || '').trim().toLowerCase().replace(/^@+/, '');
        const rEmail = String(val.user.email || '').trim().toLowerCase();
        const isTargetUser = Boolean(
          (cleanUid && (key.toLowerCase() === cleanUid || rUid === cleanUid)) ||
          (cleanUname && rUname && rUname === cleanUname)
        );

        if (isTargetUser) {
          if (rEmail && (!cleanNew || !areEmailsEqual(rEmail, cleanNew))) {
            removeLocalCredential(rEmail);
            unretireEmailLocally(rEmail);
          }
          if (cleanNew) {
            val.user.email = cleanNew;
            changed = true;
          }
          if (key.includes('@') && (!cleanNew || !areEmailsEqual(key, cleanNew))) {
            const targetKey = val.user.id || cleanNew;
            if (targetKey && targetKey !== key) {
              registry[targetKey] = val;
            }
            delete registry[key];
            changed = true;
          }
        } else if (
          cleanOld &&
          ((rEmail && areEmailsEqual(rEmail, cleanOld)) || (key.includes('@') && areEmailsEqual(key, cleanOld)))
        ) {
          delete registry[key];
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
      }
    }
  } catch {}

  // 3. Clean up in accounts list in localStorage
  try {
    const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
    if (rawAccs) {
      const accs = JSON.parse(rawAccs);
      if (Array.isArray(accs)) {
        let accsChanged = false;
        for (const a of accs) {
          if (!a) continue;
          const aId = String(a.id || '').trim().toLowerCase();
          const aUser = String(a.username || '').trim().toLowerCase().replace(/^@+/, '');
          const aEmail = String(a.email || '').trim().toLowerCase();
          const isTargetAcc = Boolean(
            (cleanUid && aId === cleanUid) ||
            (cleanUname && aUser && aUser === cleanUname)
          );

          if (isTargetAcc) {
            if (aEmail && (!cleanNew || !areEmailsEqual(aEmail, cleanNew))) {
              removeLocalCredential(aEmail);
              unretireEmailLocally(aEmail);
            }
            if (a.email !== (cleanNew || a.email)) {
              a.email = cleanNew || '';
              accsChanged = true;
            }
          } else if (cleanOld && aEmail && areEmailsEqual(aEmail, cleanOld)) {
            a.email = '';
            accsChanged = true;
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

export const inFlightStepUpTokens = new Set<string>();
export const consumedStepUpTokensLocal = new Set<string>();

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
      // 1. Query Server API (Authoritative Cloudflare Edge store)
      const res = await fetch(`/api/auth/me?userId=${encodeURIComponent(current.user.id)}`, {
        headers: {
          Authorization: `Bearer ${current.token}`,
          'x-user-id': current.user.id,
        },
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.user) {
          const merged: AuthUser = {
            ...current.user,
            ...data.user,
            emailVerified: Boolean(data.user.emailVerified || current.user.emailVerified),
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

  forceLogoutAndPurgeClient() {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.clear();
        window.sessionStorage.clear();
      }
    } catch {}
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
      currentUsername?: string;
      excludeUsername?: string;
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

    const cleanExUser = (params.excludeUsername || params.currentUsername || '').trim().toLowerCase().replace(/^@+/, '');

    if (!cleanUser && !cleanEmail) {
      return { usernameTaken: false, emailTaken: false, serverVerified: false };
    }

    // If caller explicitly excludes this email (e.g. restoring own email), it's available
    if (cleanEmail && cleanExEmail && areEmailsEqual(cleanEmail, cleanExEmail)) {
      emailTaken = false;
    }

    reconcileLocalUserRegistries();

    // 1. Instant optimistic check against local storage accounts & registries
    let localUserTaken = false;
    let localEmailTaken = false;

    if (cleanUser && (!cleanExUser || cleanUser !== cleanExUser)) {
      const allRegUsers = getRegisteredUsersList();
      if (allRegUsers.some((rec) => {
        if (!rec?.user?.username) return false;
        const rUser = rec.user.username.trim().toLowerCase().replace(/^@+/, '');
        const rId = String(rec.user.id || '').trim().toLowerCase();
        if (cleanUserId && rId === cleanUserId) return false;
        if (cleanExUser && rUser === cleanExUser) return false;
        return rUser === cleanUser;
      })) {
        localUserTaken = true;
      }
      try {
        const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
        if (Array.isArray(localAccounts) && localAccounts.some((a: any) => {
          const aUser = (a?.username || '').trim().toLowerCase().replace(/^@+/, '');
          const aId = String(a?.id || '').trim().toLowerCase();
          if (cleanUserId && aId === cleanUserId) return false;
          if (cleanExUser && aUser === cleanExUser) return false;
          return Boolean(aUser && aUser === cleanUser);
        })) {
          localUserTaken = true;
        }
      } catch {}
      const localRecU = findLocalRegisteredUser(cleanUser);
      if (localRecU && (!cleanUserId || String(localRecU.user.id || '').toLowerCase() !== cleanUserId)) {
        localUserTaken = true;
      }
    }

    if (cleanEmail && (!cleanExEmail || !areEmailsEqual(cleanEmail, cleanExEmail))) {
      const allRegUsers = getRegisteredUsersList();
      if (allRegUsers.some((rec) => {
        if (!rec?.user?.email) return false;
        const rEmail = (rec.user.email || '').toLowerCase();
        const rId = String(rec.user.id || '').toLowerCase();
        const rUser = (rec.user.username || '').toLowerCase().replace(/^@+/, '');
        if (cleanUserId && rId === cleanUserId) return false;
        if (cleanUser && rUser === cleanUser) return false;
        return areEmailsEqual(rEmail, cleanEmail);
      })) {
        localEmailTaken = true;
      }
      try {
        const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
        if (Array.isArray(localAccounts) && localAccounts.some((a: any) => {
          const aEmail = (a?.email || '').toLowerCase();
          const aId = String(a?.id || '').trim().toLowerCase();
          const aUser = (a?.username || '').trim().toLowerCase().replace(/^@+/, '');
          if (cleanUserId && aId === cleanUserId) return false;
          if (cleanUser && aUser === cleanUser) return false;
          return areEmailsEqual(aEmail, cleanEmail);
        })) {
          localEmailTaken = true;
        }
      } catch {}
      const localRecE = findLocalRegisteredUser(cleanEmail);
      if (localRecE && (!cleanUserId || String(localRecE.user.id || '').toLowerCase() !== cleanUserId)) {
        const recUser = (localRecE.user.username || '').toLowerCase().replace(/^@+/, '');
        if (!cleanUser || recUser !== cleanUser) {
          localEmailTaken = true;
        }
      }
    }

    // 2. Direct fast fetch to server endpoint with 2.5s timeout and caller signal support (AUTHORITATIVE)
    try {
      const q = new URLSearchParams();
      if (cleanUser) q.set('username', cleanUser);
      if (cleanEmail) q.set('email', cleanEmail);
      if (cleanUserId) q.set('userId', cleanUserId);
      if (cleanExEmail) q.set('excludeEmail', cleanExEmail);
      if (cleanExUser) q.set('excludeUsername', cleanExUser);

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
          excludeUserId: cleanUserId,
          excludeEmail: cleanExEmail,
          currentEmail: cleanExEmail,
          excludeUsername: cleanExUser || undefined,
          currentUsername: cleanExUser || undefined,
        }),
        signal: controller.signal,
      });
      clearTimeout(internalTimeout);

      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.serverVerified) {
          if (cleanUser && data.usernameChecked && data.usernameTaken) {
            usernameTaken = true;
          }
          if (cleanEmail && data.emailChecked && data.emailTaken) {
            emailTaken = true;
          }
          // Self-heal stale local email caches if authoritative server confirms the email is 100% free!
          if (cleanEmail && data.emailChecked && data.emailTaken === false && localEmailTaken) {
            const curSess = this.getCurrentSession();
            if (!curSess?.user?.email || !areEmailsEqual(curSess.user.email, cleanEmail)) {
              freeEmailFromLocalRegistries(cleanEmail);
              localEmailTaken = false;
            }
          }
          serverVerified = true;
        }
      }
    } catch {}

    // Offline fallback local duplicate enforcement: only enforce localEmailTaken when server could not verify or also confirmed
    if (!serverVerified && localEmailTaken && (!cleanExEmail || !areEmailsEqual(cleanEmail, cleanExEmail))) {
      emailTaken = true;
    }
    if (!serverVerified && localUserTaken) {
      usernameTaken = true;
    }

    // 4. Cached active session check: ensure active account credentials cannot be hijacked for new registration
    const current = this.getCurrentSession();
    const isSelfEditing = Boolean(
      (cleanUserId && current?.user?.id && current.user.id.toLowerCase() === cleanUserId) ||
      (cleanExEmail && current?.user?.email && areEmailsEqual(current.user.email, cleanExEmail))
    );

    if (!isSelfEditing && current?.user) {
      if (cleanUser && current.user.username && current.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser) {
        usernameTaken = true;
        serverVerified = true;
      }
      if (cleanEmail && current.user.email && areEmailsEqual(current.user.email, cleanEmail)) {
        emailTaken = true;
        serverVerified = true;
      }
    }

    return { usernameTaken, emailTaken, serverVerified };
  },

  /**
   * Verifies a locally-matched email against the authoritative server and heals local registries
   * if the email was already freed (e.g. after a multi-step 1 -> 2 -> 3 email change).
   */
  async healStaleLocalEmailIfFreedOnServer(candidateEmail: string): Promise<boolean> {
    const clean = (candidateEmail || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) return false;

    reconcileLocalUserRegistries();

    try {
      // First refresh active session user if its cached email collides with candidateEmail
      const curSess = this.getCurrentSession();
      if (curSess?.user?.id && curSess.user.email && areEmailsEqual(curSess.user.email, clean)) {
        const fresh = await this.refreshSessionUser();
        if (fresh?.email && !areEmailsEqual(fresh.email, clean)) {
          freeEmailFromLocalRegistries(clean, fresh.email, fresh.id, fresh.username);
          saveRegisteredUser(fresh);
        }
      }

      const q = new URLSearchParams({ email: clean });
      const res = await fetch(`/api/auth/check-availability?${q.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Cache-Control': 'no-cache',
        },
        body: JSON.stringify({ email: clean }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (data && data.success && data.serverVerified && data.emailChecked && data.emailTaken === false) {
        freeEmailFromLocalRegistries(clean);
        return true;
      }
    } catch {}
    return false;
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
   * 1. Register: Registers account in Cloudflare KV storage (or server) and enables immediate login access
   */
  async registerInit(params: {
    username: string;
    email: string;
    password: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
    fax_number?: string;
    botToken?: string;
  }): Promise<AuthResponse> {
    const cleanUser = params.username.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = params.email.trim().toLowerCase();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'يتطلب إنشاء حساب جديد اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لحجز المعرفات والمزامنة بالسيرفر',
      };
    }
    const cleanParams = {
      ...params,
      username: cleanUser,
      email: cleanEmail,
      name: params.name.trim(),
    };

    reconcileLocalUserRegistries();

    // 1. Fast local check against known duplicates across all accounts and registries (with server-authoritative self-healing)
    const evaluateLocalDuplicates = () => {
      const allReg = getRegisteredUsersList();
      const localUserMatch = allReg.find((r) => r?.user?.username && r.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser);
      const localEmailMatch = allReg.find((r) => r?.user?.email && areEmailsEqual(r.user.email, cleanEmail));

      let accUserMatch = false;
      let accEmailMatch = false;
      try {
        const localAccounts = JSON.parse(localStorage.getItem('fairshare_user_accounts_v1') || '[]');
        if (Array.isArray(localAccounts)) {
          accUserMatch = localAccounts.some((a: any) => {
            const u1 = (a?.username || '').trim().toLowerCase().replace(/^@+/, '');
            const n1 = (a?.name || '').trim().toLowerCase().replace(/^@+/, '');
            return Boolean((u1 && u1 === cleanUser) || (n1 && n1 === cleanUser));
          });
          accEmailMatch = localAccounts.some((a: any) => a?.email && areEmailsEqual(a.email, cleanEmail));
        }
      } catch {}

      const localRecU = findLocalRegisteredUser(cleanUser);
      const localRecE = findLocalRegisteredUser(cleanEmail);

      const activeSession = this.getCurrentSession();
      const sessionUserMatch = Boolean(activeSession?.user?.username && activeSession.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser);
      const sessionEmailMatch = Boolean(activeSession?.user?.email && areEmailsEqual(activeSession.user.email, cleanEmail));

      return {
        userDup: Boolean(localUserMatch || accUserMatch || localRecU || sessionUserMatch),
        emailDup: Boolean(localEmailMatch || accEmailMatch || localRecE || sessionEmailMatch),
      };
    };

    let dupState = evaluateLocalDuplicates();
    if (dupState.emailDup && !dupState.userDup) {
      const healed = await this.healStaleLocalEmailIfFreedOnServer(cleanEmail);
      if (healed) {
        dupState = evaluateLocalDuplicates();
      }
    }

    if (dupState.userDup || dupState.emailDup) {
      return {
        success: false,
        error: 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.',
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
          'x-device-id': getOrCreateDeviceId(),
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

      if (!res.ok) {
        return {
          success: false,
          error: data?.error ? safeString(data.error) : (data?.message ? safeString(data.message) : 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'),
        };
      }

      if (data && typeof data === 'object') {
        const normalized = normalizeAuthResponse(data);
        if (normalized.success && normalized.user && normalized.token) {
          this.saveSession(normalized.user, normalized.token);
          saveRegisteredUser(normalized.user, cleanParams.password);
          saveLocalCredential(cleanParams.username, cleanParams.password, normalized.user);
          saveLocalCredential(cleanParams.email, cleanParams.password, normalized.user);
          if (cleanParams.phone) saveLocalCredential(cleanParams.phone, cleanParams.password, normalized.user);

          return normalized;
        }

        return normalized;
      }
    } catch (err: any) {
      console.warn('[AuthService] registerInit direct attempt failed:', err);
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
   * Confirm Email Verification OTP (6-digit code) and mark verified in session & cloud storage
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
   * Login: Signs in via Server endpoint (fast and authoritative) with safe cloud and offline fallbacks
   */
  async login(params: {
    identifier: string;
    password: string;
    fax_number?: string;
    botToken?: string;
  }): Promise<AuthResponse> {
    const cleanId = params.identifier.trim().toLowerCase();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'يتطلب تسجيل الدخول اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) للمصادقة مع السيرفر',
      };
    }

    let targetEmail = cleanId.includes('@') ? cleanId : '';

    // If identifier is a username, resolve its associated email in advance for authentication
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
        headers: {
          'Content-Type': 'application/json',
          'x-device-id': getOrCreateDeviceId(),
        },
        body: JSON.stringify(params),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      // If server explicitly reported this email as retired/revoked, stop immediately
      if (data && data.retiredEmail) {
        if (cleanId.includes('@')) {
          freeEmailFromLocalRegistries(cleanId, data.newEmail);
        }
        return normalizeAuthResponse(data);
      }

      // If Honeypot triggered or bot challenge failed, reject immediately
      if (res.status === 403 || data?.isBot) {
        return normalizeAuthResponse(data || { success: false, error: 'تم حظر الطلب بواسطة نظام الحماية' });
      }

      if (res.ok && data && data.success && data.user && data.token) {
        const normalized = normalizeAuthResponse(data);
        if (normalized.user && normalized.token) {
          saveRegisteredUser(normalized.user, params.password);
          this.saveSession(normalized.user, normalized.token);
          if (cleanId.includes('@')) {
            unretireEmailLocally(cleanId);
          }
        }
        return normalized;
      }

      // Check local user registry if server rejected or user is not found on server (only for non-retired identifiers)
      if (!cleanId.includes('@') || !isEmailRetiredLocally(cleanId)) {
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
      }

      if (data && typeof data === 'object') {
        return normalizeAuthResponse(data);
      }
    } catch (err: any) {
      console.warn('[Auth] Server login fetch error or timeout:', err);
    }

    // 2. If server was unreachable or timed out, check local user registry (only if non-retired)
    if (!cleanId.includes('@') || !isEmailRetiredLocally(cleanId)) {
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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'يتطلب تغيير كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لتحديث أمان الحساب بالسيرفر',
      };
    }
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
      return {
        success: false,
        error: 'تعذر الاتصال بالسيرفر. يتطلب تغيير كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi)',
      };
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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'يتطلب إرسال رمز استعادة كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi)',
      };
    }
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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'يتطلب تغيير أو تعيين كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لتحديث السيرفر',
      };
    }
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

      const cleanOldEmail = (params.currentEmail || '').trim().toLowerCase();
      const cleanReqUid = (params.userId || '').trim().toLowerCase();
      const cleanReqUname = (params.username || '').trim().toLowerCase().replace(/^@+/, '');

      // Collect any prior email stored in session, local accounts, or registry BEFORE updating
      const priorLocalEmails = new Set<string>();
      if (cleanOldEmail) priorLocalEmails.add(cleanOldEmail);
      if (
        session?.user?.email &&
        ((cleanReqUid && session.user.id?.toLowerCase() === cleanReqUid) ||
         (cleanReqUname && session.user.username?.toLowerCase().replace(/^@+/, '') === cleanReqUname))
      ) {
        priorLocalEmails.add(session.user.email.trim().toLowerCase());
      }
      try {
        const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
        if (rawAccs) {
          const parsedAccs = JSON.parse(rawAccs);
          if (Array.isArray(parsedAccs)) {
            for (const a of parsedAccs) {
              if (
                a?.email &&
                ((cleanReqUid && String(a.id || '').toLowerCase() === cleanReqUid) ||
                 (cleanReqUname && String(a.username || '').toLowerCase().replace(/^@+/, '') === cleanReqUname))
              ) {
                priorLocalEmails.add(String(a.email).trim().toLowerCase());
              }
            }
          }
        }
      } catch {}

      let existingPass =
        getLocalCredential(params.userId) ||
        (params.username ? getLocalCredential(params.username) : null) ||
        (params.newEmail ? getLocalCredential(params.newEmail) : null) ||
        (cleanOldEmail ? getLocalCredential(cleanOldEmail) : null);
      if (!existingPass) {
        for (const pe of priorLocalEmails) {
          const found = getLocalCredential(pe);
          if (found) {
            existingPass = found;
            break;
          }
        }
      }

      const res = await fetch('/api/auth/verify-email-change', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...params,
          currentPassword: existingPass || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success && data.user) {
        if (data.retiredOldEmail) {
          priorLocalEmails.add(String(data.retiredOldEmail).trim().toLowerCase());
        }
        this.updateSessionUser({ email: data.user.email, emailVerified: Boolean(data.user.emailVerified) });

        // Purge ALL previous emails held by this user completely from local registries & accounts
        if (priorLocalEmails.size > 0) {
          for (const oldE of priorLocalEmails) {
            if (oldE && !areEmailsEqual(oldE, data.user.email)) {
              freeEmailFromLocalRegistries(oldE, data.user.email, data.user.id, data.user.username);
            }
          }
        } else {
          freeEmailFromLocalRegistries('', data.user.email, data.user.id, data.user.username);
        }

        // Keep emailVerified and mode synchronized on the local account entry immediately
        try {
          const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
          if (rawAccs) {
            const parsedAccs = JSON.parse(rawAccs);
            if (Array.isArray(parsedAccs)) {
              let changedAccs = false;
              for (const a of parsedAccs) {
                if (
                  a &&
                  ((data.user.id && String(a.id || '').toLowerCase() === String(data.user.id).toLowerCase()) ||
                   (cleanReqUid && String(a.id || '').toLowerCase() === cleanReqUid))
                ) {
                  a.email = data.user.email;
                  a.emailVerified = Boolean(data.user.emailVerified);
                  a.mode = data.user.emailVerified ? 'ONLINE' : 'OFFLINE';
                  changedAccs = true;
                }
              }
              if (changedAccs) {
                localStorage.setItem('fairshare_user_accounts_v1', JSON.stringify(parsedAccs));
              }
            }
          }
        } catch {}

        if (existingPass) {
          saveLocalCredential(data.user.email, existingPass, data.user);
          if (data.user.username) saveLocalCredential(data.user.username, existingPass, data.user);
          if (data.user.id) saveLocalCredential(data.user.id, existingPass, data.user);
          if (params.userId) saveLocalCredential(params.userId, existingPass, data.user);
        }

        // Update local registered users registry and detach all old emails
        try {
          const raw = localStorage.getItem(USERS_REGISTRY_KEY);
          if (raw) {
            const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
            for (const [key, val] of Object.entries(registry)) {
              const matchesOld = Array.from(priorLocalEmails).some(
                (oldE) => oldE && !areEmailsEqual(oldE, data.user.email) && val.user?.email && areEmailsEqual(val.user.email, oldE)
              );
              if (
                val.user?.id === data.user.id ||
                (data.user.username && val.user?.username?.toLowerCase().replace(/^@+/, '') === data.user.username.toLowerCase().replace(/^@+/, '')) ||
                matchesOld
              ) {
                val.user.email = data.user.email;
                if (data.user.emailVerified !== undefined) {
                  val.user.emailVerified = data.user.emailVerified;
                }
              }
              if (
                key.includes('@') &&
                Array.from(priorLocalEmails).some((oldE) => oldE && !areEmailsEqual(oldE, data.user.email) && areEmailsEqual(key, oldE))
              ) {
                delete registry[key];
              }
            }
            localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
          }
        } catch {}

        saveRegisteredUser(data.user, existingPass || undefined);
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
   * Updates user profile (Name, Phone, Age, AvatarColor) and syncs across Server and Session
   */
  async updateProfile(params: {
    userId: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
    avatarImage?: string | null;
    email?: string;
    username?: string;
  }): Promise<{ success: boolean; user?: AuthUser; message?: string; error?: string }> {
    if (params.avatarImage !== undefined && typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تغيير صورة البروفايل اتصالاً نشطاً بالشبكة لحفظها في السيرفر.',
      };
    }

    const current = this.getCurrentSession();

    // Save to Server database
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

      if (params.avatarImage !== undefined) {
        return {
          success: false,
          error: data?.error || 'تعذر حفظ صورة البروفايل في السيرفر',
        };
      }

      // For standard profile text updates, update session
      const updatedFields: Partial<AuthUser> = {
        name: params.name.trim(),
        phone: params.phone?.trim() || undefined,
        age: params.age,
        avatarColor: params.avatarColor,
      };
      this.updateSessionUser(updatedFields);

      return {
        success: true,
        user: current?.user,
        message: 'تم حفظ البيانات بنجاح ✓',
      };
    } catch {
      if (params.avatarImage !== undefined) {
        return {
          success: false,
          error: 'فشل الاتصال بالسيرفر. يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً.',
        };
      }
      return {
        success: true,
        user: current?.user,
        message: 'تم حفظ البيانات بنجاح ✓',
      };
    }
  },

  /**
   * Syncs contacts and transactions to the server and Cloudflare Edge KV cloud database.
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
      return data;
    } catch (err: any) {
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

    return [];
  },

  /**
   * Create an online transaction and dispatch email notification to counterparty
   */
  /**
   * Pre-flight size check for payloads to avoid network waste and 413 crashes
   */
  checkPayloadSize(data: any, limitBytes: number = 5 * 1024 * 1024, isArabic: boolean = true): { valid: boolean; size: number; error?: string } {
    try {
      const json = JSON.stringify(data);
      const size = new Blob([json]).size;
      if (size > limitBytes) {
        return {
          valid: false,
          size,
          error: isArabic
            ? 'حجم البيانات يتجاوز الحد الأقصى المسموح به للإرسال (الحد الأقصى 5 ميجابايت)'
            : 'Payload exceeds the maximum allowed transmission size (limit: 5MB)',
        };
      }
      return { valid: true, size };
    } catch {
      return { valid: true, size: 0 };
    }
  },

  /**
   * Create an online transaction with idempotency key and exponential retry on network drops
   */
  async createOnlineTransaction(params: {
    senderUserId: string;
    senderUsername: string;
    senderName: string;
    targetUsername: string;
    transaction: any;
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    targetUserFound?: boolean;
    emailSent?: boolean;
    message?: string;
    isIdempotentReplay?: boolean;
    payloadTooLarge?: boolean;
    error?: string;
  }> {
    // 1. Pre-flight payload limit check
    const sizeCheck = this.checkPayloadSize(params);
    if (!sizeCheck.valid) {
      return {
        success: false,
        payloadTooLarge: true,
        error: sizeCheck.error,
        message: sizeCheck.error,
      };
    }

    // 2. Generate unique idempotency key for this transaction
    const idempotencyKey =
      params.idempotencyKey ||
      params.transaction?.idempotencyKey ||
      `idemp_${params.transaction?.id || Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    params.idempotencyKey = idempotencyKey;
    if (params.transaction && typeof params.transaction === 'object') {
      params.transaction.idempotencyKey = idempotencyKey;
    }

    const payload = JSON.stringify(params);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-idempotency-key': idempotencyKey,
    };

    // 3. Resilient fetch with exponential retry on mid-flight network drops
    let attempt = 0;
    const maxAttempts = 3;
    let delayMs = 300;

    while (attempt < maxAttempts) {
      try {
        const res = await fetch('/api/transactions/create-online', {
          method: 'POST',
          headers,
          body: payload,
        });
        return await res.json();
      } catch (err: any) {
        attempt++;
        if (attempt >= maxAttempts) {
          return { success: false, message: 'تعذر إرسال إشعار المعاملة أونلاين بعد عدة محاولات بسبب انقطاع الاتصال' };
        }
        // Exponential backoff wait
        await new Promise((r) => setTimeout(r, delayMs));
        delayMs *= 2;
      }
    }

    return { success: false, message: 'تعذر إرسال إشعار المعاملة أونلاين' };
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
   * Edit a pending transaction before counterparty approval
   */
  async editPendingTransaction(params: {
    transactionId: string;
    senderUsername: string;
    newAmount?: number;
    newCurrency?: string;
    newNote?: string;
    newDueDate?: string;
    newReasons?: string[];
  }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/transactions/edit-pending', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر تعديل المعاملة المعلقة' };
    }
  },

  /**
   * Delete a Direct Cashflow (Income / Expense) transaction across server ledgers.
   * Note: Attempting to delete any Debt transaction is strictly rejected by server with HTTP 403.
   */
  async deleteDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transactionId: string;
    walletCash?: number;
  }): Promise<{ success: boolean; deletedCount?: number; debtDeletionForbidden?: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/transactions/delete-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر حذف المعاملة من السيرفر' };
    }
  },

  /**
   * Edit a Direct Cashflow (Income / Expense) transaction across server ledgers.
   */
  async editDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transactionId: string;
    updates: {
      contactName?: string;
      flowType?: 'INCOME' | 'EXPENSE';
      originalAmount?: number;
      signedAmount?: number;
      originalCurrency?: string;
      note?: string;
      reasons?: string[];
      category?: string;
    };
    walletCash?: number;
  }): Promise<{ success: boolean; updatedCount?: number; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/transactions/edit-direct', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر تعديل المعاملة على السيرفر' };
    }
  },

  /**
   * Modify a Confirmed Debt transaction amount with smart asymmetric bilateral rules:
   * - Creditor Decrease: applied immediately & unilaterally without debtor approval.
   * - Debt Increase (either party) or Debtor Decrease: creates pendingAmountModification requiring counterparty ACCEPT/REJECT.
   */
  async modifyConfirmedDebt(params: {
    transactionId: string;
    actorUsername: string;
    counterpartyUsername?: string;
    actionType: 'PROPOSE_OR_APPLY' | 'ACCEPT' | 'REJECT' | 'CANCEL';
    newAmount?: number;
    currency?: string;
    newNote?: string;
    newReasons?: string[];
    newDueDate?: string;
    reason?: string;
  }): Promise<{
    success: boolean;
    appliedImmediately?: boolean;
    requiresApproval?: boolean;
    status?: string;
    previousAmount?: number;
    newAmount?: number;
    deltaAmount?: number;
    currency?: string;
    pendingAmountModification?: any;
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/transactions/modify-debt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر إرسال تعديل مبلغ الدين للسيرفر' };
    }
  },

  /**
   * Partial Repayment with Strict Overpayment Prohibition & Cross-Currency Support
   */
  async partialRepayDebt(params: {
    debtTransactionId: string;
    payerUsername: string;
    recipientUsername: string;
    paymentAmount: number;
    currency?: string;
    paymentCurrency?: string;
    exchangeRate?: number;
    note?: string;
  }): Promise<{
    success: boolean;
    originalAmount?: number;
    remainingAmount?: number;
    settledAmount?: number;
    dueDate?: string;
    isSettled?: boolean;
    alreadySettled?: boolean;
    overpaymentBlocked?: boolean;
    exceedsDebt?: boolean;
    excessAmount?: number;
    repaymentHistory?: any[];
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/transactions/partial-repayment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر معالجة سداد الدين' };
    }
  },



  /**
   * Validates backup integrity and protects against corrupted files
   */
  async validateBackup(backupContent: string): Promise<{ success: boolean; valid: boolean; error?: string; message?: string }> {
    try {
      const res = await fetch('/api/sync/validate-backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupContent }),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, valid: false, error: 'الملف تالف أو غير متوافق' };
    }
  },

  /**
   * Saves and syncs user accounts (profiles) list to Server & Cloudflare KV
   */
  async saveUserAccounts(userId: string, accounts: UserAccount[]): Promise<boolean> {
    if (!userId || !Array.isArray(accounts)) return false;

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
   * Retrieves user accounts (profiles) list from Server & Cloudflare KV
   */
  async getUserAccounts(userId: string): Promise<UserAccount[] | null> {
    if (!userId) return null;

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

    return null;
  },

  /**
   * Validates user session token against server password revocation timestamps
   */
  async validateSession(token?: string): Promise<{ valid: boolean; sessionRevoked?: boolean; accountDeleted?: boolean; error?: string }> {
    const activeToken = token || this.getCurrentSession()?.token;
    if (!activeToken) return { valid: false, error: 'No active session token' };

    try {
      const res = await fetch('/api/auth/validate-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeToken}`,
        },
        body: JSON.stringify({ token: activeToken }),
      });
      const data = await res.json();
      if (res.status === 401 && data?.sessionRevoked) {
        this.clearSession();
        return { valid: false, sessionRevoked: true, error: data?.error ? safeString(data.error) : undefined };
      }
      return { valid: Boolean(data?.valid !== false), error: data?.error ? safeString(data.error) : undefined };
    } catch {
      return { valid: true }; // Network tolerance for offline/client mode
    }
  },

  /**
   * Fetches an in-app randomized anti-bot challenge ("أنا لست روبوتًا")
   */
  async getBotChallenge(): Promise<{
    challengeId: string;
    question: string;
    questionEn: string;
    prompt: string;
  } | null> {
    try {
      const res = await fetch('/api/auth/bot-challenge');
      const data = await res.json();
      if (data && data.success && data.challengeId) {
        return data;
      }
      return null;
    } catch {
      return null;
    }
  },

  /**
   * Verifies an in-app anti-bot challenge
   */
  async verifyBotChallenge(challengeId: string, answer: number, telemetry?: any): Promise<{ success: boolean; token?: string; error?: string; isBot?: boolean }> {
    try {
      const res = await fetch('/api/auth/verify-bot-challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId, answer, telemetry }),
      });
      const data = await res.json();
      return {
        success: Boolean(data?.success && data?.verified),
        token: data?.token,
        error: data?.error ? safeString(data.error) : undefined,
        isBot: Boolean(data?.isBot),
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Error verifying challenge' };
    }
  },

  /**
   * Extends or requests extension of debt deadline online
   */
  async extendDebtOnline(params: {
    transactionId: string;
    requestedBy: string;
    newDueDate: string;
    actionType: 'DIRECT_EXTEND' | 'REQUEST' | 'ACCEPT' | 'REJECT';
    reason?: string;
    counterpartyUsername?: string;
  }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/transactions/extend-debt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر تمديد الأجل' };
    }
  },

  /**
   * Dispatches professional debt payment reminder online
   */
  async sendDebtReminderOnline(params: {
    transactionId: string;
    senderUsername: string;
    targetUsername: string;
    amount: number;
    currency: string;
    customMessage?: string;
  }): Promise<{ success: boolean; message?: string; emailSent?: boolean }> {
    try {
      const res = await fetch('/api/transactions/send-debt-reminder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch {
      return { success: false, message: 'تعذر إرسال التنبيه عبر السيرفر' };
    }
  },

  /**
   * Settle multiple debts cascading by FIFO order
   */
  async settleMultiDebtOnline(params: {
    payerUsername: string;
    recipientUsername: string;
    paymentAmount: number;
    currency?: string;
    debtTransactionIds?: string[];
  }): Promise<{ success: boolean; settledTxIds?: string[]; partiallySettledTxIds?: string[]; totalApplied?: number; message?: string; error?: string }> {
    try {
      const res = await fetch('/api/transactions/settle-multi-debt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر معالجة السداد المتعدد' };
    }
  },

  /**
   * Bilateral Netting Engine: Automatic offset of mutual debts
   */
  async performBilateralNetting(params: {
    userA: string;
    userB: string;
    currency?: string;
    mode?: string;
    debtTransactionIds?: string[];
  }): Promise<{
    success: boolean;
    isNetting?: boolean;
    canNet?: boolean;
    offsetAmount?: number;
    netBalance?: number;
    netDebtor?: string;
    netCreditor?: string;
    currency?: string;
    settledDebtsCount?: number;
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/debts/netting', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر إجراء المقاصة التلقائية' };
    }
  },

  /**
   * Tri-Currency Cross-Settlement with triangular parity validation
   */
  async performTriCurrencySettle(params: {
    debtTransactionId: string;
    debtCurrency: string;
    settlementCurrency: string;
    accountLedgerCurrency: string;
    paymentAmountInB: number;
    exchangeRates: {
      rateAtoB: number;
      rateBtoC: number;
      rateAtoC?: number;
    };
    payerUsername?: string;
    recipientUsername?: string;
    note?: string;
  }): Promise<{
    success: boolean;
    triCurrencySettled?: boolean;
    currencyA?: string;
    currencyB?: string;
    currencyC?: string;
    paymentAmountInB?: number;
    settledAmountInA?: number;
    creditedAmountInC?: number;
    remainingDebtInA?: number;
    remainingAmount?: number;
    isSettled?: boolean;
    alreadySettled?: boolean;
    overpaymentBlocked?: boolean;
    exceedsDebt?: boolean;
    repaymentHistory?: any[];
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/transactions/tri-currency-settle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر معالجة التسوية الثلاثية' };
    }
  },

  /**
   * Smart non-destructive backup merge with conflict resolution
   */
  async mergeBackupData(params: {
    userId: string;
    contacts?: Contact[];
    transactions?: Transaction[];
    walletCash?: number;
    mode?: string;
  }): Promise<{
    success: boolean;
    merged?: boolean;
    stats?: {
      contactsBefore: number;
      contactsAfter: number;
      contactsAdded: number;
      transactionsBefore: number;
      transactionsAfter: number;
      transactionsAdded: number;
      conflictsResolved: number;
    };
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/sync/backup-merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر دمج النسخة الاحتياطية' };
    }
  },

  /**
   * Step-Up Re-Authentication Guard (PIN / Biometrics / Pattern)
   */
  async verifyStepUp(params: {
    userId?: string;
    username?: string;
    action: 'CREATE_TRANSACTION' | 'SETTLE_DEBT' | 'DELETE_TRANSACTION' | 'NETTING_SETTLEMENT' | 'CLEAR_LEDGER' | 'EXPORT_BACKUP';
    pinCode?: string;
    patternPath?: number[];
    biometricVerified?: boolean;
  }): Promise<{
    success: boolean;
    verified?: boolean;
    action?: string;
    stepUpToken?: string;
    expiresInSeconds?: number;
    message?: string;
    error?: string;
  }> {
    try {
      const res = await fetch('/api/security/verify-step-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر تأكيد أمان العملية' };
    }
  },

  /**
   * Export Backup / Data with 15s rate-limiting & abuse guard
   */
  async exportBackupOnline(userId: string, options?: { bypassCooldown?: boolean }): Promise<{
    success: boolean;
    inCooldown?: boolean;
    remainingSeconds?: number;
    backup?: any;
    error?: string;
  }> {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (options?.bypassCooldown) {
        headers['x-bypass-cooldown'] = 'true';
      }
      const res = await fetch(`/api/export-backup?userId=${encodeURIComponent(userId)}`, {
        method: 'GET',
        headers,
      });
      return await res.json();
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر تصدير البيانات' };
    }
  },

  /**
   * Consume Step-Up Token (Strict Single-Use Anti-Replay Guard)
   * UI: locks the submit click, prevents instantaneous double submit, and wipes token immediately upon first call.
   */
  async consumeStepUpToken(stepUpToken: string, action?: string): Promise<{
    success: boolean;
    consumed?: boolean;
    tokenAlreadyConsumed?: boolean;
    tokenInvalid?: boolean;
    error?: string;
  }> {
    if (!stepUpToken) {
      return { success: false, error: 'رمز التفويض الأمني مطلوب' };
    }
    // Lock submission click and prevent instantaneous double submit
    if (inFlightStepUpTokens.has(stepUpToken) || consumedStepUpTokensLocal.has(stepUpToken)) {
      return {
        success: false,
        tokenAlreadyConsumed: true,
        error: 'Token already consumed - تم استهلاك رمز التفويض مسبقاً ومنع تكرار الإرسال',
      };
    }
    inFlightStepUpTokens.add(stepUpToken);

    try {
      const res = await fetch('/api/security/consume-step-up', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepUpToken, action }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        consumedStepUpTokensLocal.add(stepUpToken);
      } else if (res.status === 409 || res.status === 401 || data?.tokenAlreadyConsumed) {
        consumedStepUpTokensLocal.add(stepUpToken);
      }
      return data;
    } catch (err: any) {
      return { success: false, error: err?.message || 'تعذر استهلاك رمز الأمان' };
    } finally {
      inFlightStepUpTokens.delete(stepUpToken);
    }
  },
};
