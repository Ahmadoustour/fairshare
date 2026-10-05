/**
 * API Service for FairShare Server
 * Handles User Registration, Login, and Server Backup/Sync
 * 
 * STRICT PRIVACY RULE:
 * Lock credentials (PIN code, Pattern path, and biometric keys) are NEVER sent
 * to the server. They are stored strictly local to the device in hardware/localStorage.
 */

import { Contact, Transaction, AppSyncMode } from '../types';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  createdAt: string;
}

export interface AuthResponse {
  success: boolean;
  user?: AuthUser;
  token?: string;
  error?: string;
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
  },

  clearSession() {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  },

  async register(params: {
    username: string;
    email: string;
    password: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
  }): Promise<AuthResponse> {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (res.ok && data.success && data.user && data.token) {
        this.saveSession(data.user, data.token);
      }
      return data;
    } catch (err: any) {
      return {
        success: false,
        error: 'تعذر الاتصال بالسيرفر. يرجى التحقق من اتصال الشبكة',
      };
    }
  },

  async login(params: {
    identifier: string;
    password: string;
  }): Promise<AuthResponse> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (res.ok && data.success && data.user && data.token) {
        this.saveSession(data.user, data.token);
      }
      return data;
    } catch (err: any) {
      return {
        success: false,
        error: 'تعذر الاتصال بالسيرفر. يرجى التحقق من اتصال الشبكة',
      };
    }
  },

  /**
   * Syncs contacts and transactions to the server for cloud-backed protection against loss.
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
      return await res.json();
    } catch (err: any) {
      return { success: false, error: 'تعذر استرجاع السجلات من السيرفر' };
    }
  },
};
