/**
 * Cloudflare Integration Service for FairShare
 * Provides edge-speed, persistent remote storage (KV and D1) via Cloudflare REST API v4.
 * 
 * Works seamlessly in serverless environments (e.g. Vercel) where local disk is read-only/ephemeral.
 * Credentials are read exclusively from process.env and never exposed to the client.
 */

export interface CloudflareConfig {
  apiToken: string;
  accountId: string;
  kvNamespaceId?: string;
  d1DatabaseId?: string;
}

export function getCloudflareConfig(): CloudflareConfig {
  return {
    apiToken: (process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN || '').trim(),
    accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '').trim(),
    kvNamespaceId: (process.env.CLOUDFLARE_KV_NAMESPACE_ID || process.env.CF_KV_NAMESPACE_ID || '').trim(),
    d1DatabaseId: (process.env.CLOUDFLARE_D1_DATABASE_ID || process.env.CF_D1_DATABASE_ID || '').trim(),
  };
}

export function isCloudflareConfigured(): boolean {
  if (process.env.NODE_ENV === 'test' && !process.env.TEST_CLOUDFLARE) {
    return false;
  }
  const cfg = getCloudflareConfig();
  return Boolean(cfg.apiToken && cfg.accountId && (cfg.kvNamespaceId || cfg.d1DatabaseId));
}

let verificationCache: {
  valid: boolean;
  timestamp: number;
  status?: string;
  tokenId?: string;
  error?: string;
} | null = null;

const CLOUDFLARE_FETCH_TIMEOUT_MS = 8000;

async function fetchWithCloudflareTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = CLOUDFLARE_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);
  if (typeof (timer as any)?.unref === 'function') (timer as any).unref();
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies Cloudflare API Token validity via:
 * GET https://api.cloudflare.com/client/v4/user/tokens/verify
 */
export async function verifyCloudflareToken(force: boolean = false): Promise<{
  valid: boolean;
  status?: string;
  tokenId?: string;
  error?: string;
}> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken) {
    return { valid: false, error: 'CLOUDFLARE_API_TOKEN is not set' };
  }

  // Cache token verification result for 5 minutes
  if (!force && verificationCache && Date.now() - verificationCache.timestamp < 5 * 60 * 1000) {
    return verificationCache;
  }

  try {
    const res = await fetchWithCloudflareTimeout('https://api.cloudflare.com/client/v4/user/tokens/verify', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cfg.apiToken}`,
        'Content-Type': 'application/json',
      },
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data?.success) {
      verificationCache = {
        valid: true,
        timestamp: Date.now(),
        status: data?.result?.status || 'active',
        tokenId: data?.result?.id,
      };
      return verificationCache;
    }

    const errMsg = data?.errors?.[0]?.message || `HTTP ${res.status}: ${res.statusText}`;
    verificationCache = {
      valid: false,
      timestamp: Date.now(),
      error: errMsg,
      status: 'invalid',
    };
    return verificationCache;
  } catch (err: any) {
    return {
      valid: false,
      error: err?.message || 'Network error verifying Cloudflare token',
      status: 'error',
    };
  }
}

let d1InitializedForDbId = '';
let d1InitPromise: Promise<boolean> | null = null;
let d1InitPromiseDbId = '';

export const D1_SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS fairshare_kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);',
  'CREATE INDEX IF NOT EXISTS idx_fairshare_kv_key ON fairshare_kv(key);',
  'CREATE INDEX IF NOT EXISTS idx_fairshare_kv_updated ON fairshare_kv(updated_at);',
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT,
    password_hash TEXT,
    email_verified INTEGER DEFAULT 0,
    currency TEXT DEFAULT 'USD',
    security_method TEXT,
    phone TEXT,
    age INTEGER,
    avatar_color TEXT,
    avatar_image TEXT,
    wallet_cash REAL DEFAULT 0,
    wallet_currency TEXT DEFAULT 'USD',
    secondary_currency TEXT DEFAULT 'LBP',
    parent_user_id TEXT,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);',
  'CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);',
  'CREATE INDEX IF NOT EXISTS idx_users_parent ON users(parent_user_id);',
  `CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    net_balance REAL DEFAULT 0,
    is_archived INTEGER DEFAULT 0,
    avatar_color TEXT,
    custom_category TEXT,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_contacts_user_id ON contacts(user_id);',
  `CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    signed_amount REAL NOT NULL,
    currency TEXT DEFAULT 'USD',
    flow_type TEXT,
    status TEXT DEFAULT 'PENDING',
    date TEXT NOT NULL,
    due_date TEXT,
    note TEXT,
    is_direct_cashflow INTEGER DEFAULT 0,
    original_amount REAL,
    original_currency TEXT,
    remaining_amount REAL,
    settled INTEGER DEFAULT 0,
    category TEXT,
    settlement_rate_type TEXT,
    repayment_history TEXT,
    extension_history TEXT,
    pending_extension TEXT,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_contact_id ON transactions(contact_id);',
  `CREATE TABLE IF NOT EXISTS ledgers (
    ledger_key TEXT PRIMARY KEY,
    user_id TEXT,
    account_id TEXT,
    mode TEXT,
    wallet_cash REAL DEFAULT 0,
    currency TEXT DEFAULT 'USD',
    contacts_count INTEGER DEFAULT 0,
    transactions_count INTEGER DEFAULT 0,
    data TEXT,
    updated_at TEXT
  );`,
  'CREATE INDEX IF NOT EXISTS idx_ledgers_user ON ledgers(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_ledgers_account ON ledgers(account_id);',
  `CREATE TABLE IF NOT EXISTS notifications (
    user_key TEXT PRIMARY KEY,
    items TEXT,
    deleted_ids TEXT,
    updated_at INTEGER
  );`,
  `CREATE TABLE IF NOT EXISTS friend_requests (
    id TEXT PRIMARY KEY,
    sender_id TEXT,
    sender_username TEXT,
    target_username TEXT,
    target_user_id TEXT,
    status TEXT,
    expires_at TEXT,
    data TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_freq_sender_user ON friend_requests(sender_username);',
  'CREATE INDEX IF NOT EXISTS idx_freq_target_user ON friend_requests(target_username);',
  'CREATE INDEX IF NOT EXISTS idx_freq_sender_id ON friend_requests(sender_id);',
  'CREATE INDEX IF NOT EXISTS idx_freq_target_id ON friend_requests(target_user_id);',
  `CREATE TABLE IF NOT EXISTS user_quotas (
    quota_key TEXT PRIMARY KEY,
    quota_type TEXT NOT NULL,
    owner_key TEXT NOT NULL,
    data TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_quotas_type_owner ON user_quotas(quota_type, owner_key);',
  `CREATE TABLE IF NOT EXISTS pending_registrations (
    email TEXT PRIMARY KEY,
    otp_code TEXT NOT NULL,
    user_data TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    failed_attempts INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS otps (
    identifier TEXT PRIMARY KEY,
    otp_code TEXT NOT NULL,
    otp_type TEXT NOT NULL,
    user_id TEXT,
    email TEXT,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS distributed_locks (
    lock_key TEXT PRIMARY KEY,
    locked_at INTEGER NOT NULL,
    holder TEXT,
    expires_at INTEGER
  );`,
  `CREATE TABLE IF NOT EXISTS retired_emails (
    old_email TEXT PRIMARY KEY,
    new_email TEXT NOT NULL,
    user_id TEXT NOT NULL,
    retired_at INTEGER NOT NULL
  );`,
];

export async function ensureD1Table(): Promise<boolean> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || !cfg.d1DatabaseId) return false;
  if (d1InitializedForDbId === cfg.d1DatabaseId) return true;
  if (d1InitPromise && d1InitPromiseDbId === cfg.d1DatabaseId) {
    return d1InitPromise;
  }

  const targetDbId = cfg.d1DatabaseId;
  const runInit = async (): Promise<boolean> => {
    try {
      // Fast path: Cloudflare D1 REST /query supports multi-statement SQL in 1 HTTP roundtrip
      const batchRes = await queryCloudflareD1(D1_SCHEMA_STATEMENTS.join('\n'));
      if (batchRes === null) {
        for (const sql of D1_SCHEMA_STATEMENTS) {
          const ok = await queryCloudflareD1(sql);
          if (ok === null) {
            return false;
          }
        }
      }
      try {
        await queryCloudflareD1('ALTER TABLE users ADD COLUMN avatar_image TEXT;');
      } catch {}
      d1InitializedForDbId = targetDbId;
      return true;
    } catch {
      return false;
    } finally {
      if (d1InitPromiseDbId === targetDbId) {
        d1InitPromise = null;
        d1InitPromiseDbId = '';
      }
    }
  };

  d1InitPromiseDbId = targetDbId;
  d1InitPromise = runInit();
  return d1InitPromise;
}

/**
 * Retrieves a key's value from Cloudflare KV or D1 database.
 */
export async function getCloudflareKV<T = any>(key: string): Promise<T | null> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId) {
    return null;
  }

  // 1. Try strongly consistent D1 SQL storage first if d1DatabaseId is configured
  if (cfg.d1DatabaseId) {
    try {
      await ensureD1Table();
      const rows = await queryCloudflareD1('SELECT value FROM fairshare_kv WHERE key = ? LIMIT 1;', [key]);
      if (Array.isArray(rows) && rows.length > 0 && rows[0]?.value !== undefined) {
        const rawVal = rows[0].value;
        try {
          return JSON.parse(rawVal) as T;
        } catch {
          return rawVal as unknown as T;
        }
      }
    } catch (err) {
      console.warn(`[Cloudflare D1] Error reading key "${key}":`, err);
    }
  }

  // 2. Fallback to Workers KV if kvNamespaceId is configured
  if (cfg.kvNamespaceId) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/storage/kv/namespaces/${cfg.kvNamespaceId}/values/${encodeURIComponent(key)}`;
      const res = await fetchWithCloudflareTimeout(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
        },
      });

      if (res.ok) {
        const text = await res.text();
        if (!text) return null;
        try {
          return JSON.parse(text) as T;
        } catch {
          return text as unknown as T;
        }
      } else if (res.status !== 404) {
        console.warn(`[Cloudflare KV] Failed to get key "${key}": HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn(`[Cloudflare KV] Error reading key "${key}":`, err);
    }
  }

  return null;
}

/**
 * Stores a key-value pair in Cloudflare KV and/or D1.
 */
export async function putCloudflareKV(key: string, value: any): Promise<boolean> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || (!cfg.kvNamespaceId && !cfg.d1DatabaseId)) {
    return false;
  }

  const payload = typeof value === 'string' ? value : (value !== undefined ? JSON.stringify(value) : '');
  let successKV = false;
  let successD1 = false;

  // 1. Store in Workers KV if configured
  if (cfg.kvNamespaceId) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/storage/kv/namespaces/${cfg.kvNamespaceId}/values/${encodeURIComponent(key)}`;
      const res = await fetchWithCloudflareTimeout(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
          'Content-Type': 'text/plain',
        },
        body: payload,
      });

      if (res.ok) {
        successKV = true;
      } else {
        const errText = await res.text().catch(() => '');
        console.warn(`[Cloudflare KV] Failed to put key "${key}": HTTP ${res.status} ${errText}`);
      }
    } catch (err) {
      console.warn(`[Cloudflare KV] Error writing key "${key}":`, err);
    }
  }

  // 2. Store in Cloudflare D1 if configured
  if (cfg.d1DatabaseId) {
    try {
      await ensureD1Table();
      const res = await queryCloudflareD1(
        'INSERT OR REPLACE INTO fairshare_kv (key, value, updated_at) VALUES (?, ?, ?);',
        [key, payload, Date.now()]
      );
      if (res !== null) {
        successD1 = true;
      }
    } catch (err) {
      console.warn(`[Cloudflare D1] Error writing key "${key}":`, err);
    }
  }

  if (cfg.kvNamespaceId && cfg.d1DatabaseId && successKV !== successD1) {
    console.error(`[Cloudflare Storage] SPLIT-BRAIN WARNING on put("${key}"): KV=${successKV}, D1=${successD1}.`);
  }

  const wrote = successKV || successD1;
  if (!wrote) {
    console.error(`[Cloudflare Storage] CRITICAL: Failed to persist key "${key}" to any configured Cloudflare backend (KV=${Boolean(cfg.kvNamespaceId)}, D1=${Boolean(cfg.d1DatabaseId)}).`);
  }
  return wrote;
}

/**
 * Deletes a key from Cloudflare KV and/or D1.
 */
export async function deleteCloudflareKV(key: string): Promise<boolean> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || (!cfg.kvNamespaceId && !cfg.d1DatabaseId)) {
    return false;
  }

  let deletedKV = false;
  let deletedD1 = false;

  if (cfg.kvNamespaceId) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/storage/kv/namespaces/${cfg.kvNamespaceId}/values/${encodeURIComponent(key)}`;
      const res = await fetchWithCloudflareTimeout(url, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
        },
      });
      deletedKV = res.ok;
    } catch (err) {
      console.warn(`[Cloudflare KV] Error deleting key "${key}":`, err);
    }
  }

  if (cfg.d1DatabaseId) {
    try {
      await ensureD1Table();
      const res = await queryCloudflareD1('DELETE FROM fairshare_kv WHERE key = ?;', [key]);
      deletedD1 = res !== null;
    } catch (err) {
      console.warn(`[Cloudflare D1] Error deleting key "${key}":`, err);
    }
  }

  if (cfg.kvNamespaceId && cfg.d1DatabaseId && deletedKV !== deletedD1) {
    console.error(`[Cloudflare Storage] SPLIT-BRAIN WARNING on delete("${key}"): KV=${deletedKV}, D1=${deletedD1}.`);
  }

  return deletedKV || deletedD1;
}

/**
 * Cloudflare D1 Query helper (if D1 is configured as alternative/hybrid).
 */
export async function queryCloudflareD1(sql: string, params: any[] = []): Promise<any[] | null> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || !cfg.d1DatabaseId) {
    return null;
  }

  try {
    const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/d1/database/${cfg.d1DatabaseId}/query`;
    const res = await fetchWithCloudflareTimeout(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
    });

    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && Array.isArray(data?.result)) {
      return data.result[0]?.results || [];
    }
    return null;
  } catch (err) {
    console.warn('[Cloudflare D1] Query error:', err);
    return null;
  }
}

/**
 * Retrieves public safe status report for server health checks.
 * NEVER returns the apiToken!
 */
export async function getCloudflareStatus() {
  const cfg = getCloudflareConfig();
  const configured = isCloudflareConfigured();

  let verified = false;
  let tokenStatus = 'unconfigured';
  let error: string | undefined = undefined;

  if (cfg.apiToken) {
    const check = await verifyCloudflareToken();
    verified = check.valid;
    tokenStatus = check.status || (verified ? 'active' : 'invalid');
    error = check.error;
  }

  return {
    provider: 'cloudflare',
    configured,
    verified,
    tokenStatus,
    mode: cfg.kvNamespaceId ? 'Workers KV' : (cfg.d1DatabaseId ? 'D1 SQL' : 'None'),
    hasAccountId: Boolean(cfg.accountId),
    hasKvNamespace: Boolean(cfg.kvNamespaceId),
    hasD1Database: Boolean(cfg.d1DatabaseId),
    // Masked identifiers for safe UI verification
    accountMask: cfg.accountId ? `${cfg.accountId.slice(0, 4)}...${cfg.accountId.slice(-4)}` : null,
    kvNamespaceMask: cfg.kvNamespaceId ? `${cfg.kvNamespaceId.slice(0, 4)}...${cfg.kvNamespaceId.slice(-4)}` : null,
    d1DatabaseMask: cfg.d1DatabaseId ? `${cfg.d1DatabaseId.slice(0, 4)}...${cfg.d1DatabaseId.slice(-4)}` : null,
    error,
  };
}

/**
 * Cross-Serverless Cloudflare KV Synchronization for OTPs
 */
export async function saveOtpToCloudflare(
  key: string,
  data: { otp: string; type: string; email?: string; userId?: string; expiresAt?: number; failedAttempts?: number }
): Promise<boolean> {
  if (!isCloudflareConfigured() || !key) return false;
  const cleanKey = `fairshare_otp_${encodeURIComponent(key.trim().toLowerCase())}`;
  const record = {
    ...data,
    expiresAt: data.expiresAt || (Date.now() + 15 * 60 * 1000),
    failedAttempts: Number(data.failedAttempts || 0),
  };
  return putCloudflareKV(cleanKey, record);
}

export async function getOtpFromCloudflare(
  identifier: string
): Promise<{ otp: string; type: string; email?: string; userId?: string; expiresAt: number; failedAttempts: number } | null> {
  if (!isCloudflareConfigured() || !identifier) return null;
  const cleanKey = `fairshare_otp_${encodeURIComponent(identifier.trim().toLowerCase())}`;
  const data = await getCloudflareKV<any>(cleanKey);
  if (!data) return null;
  const expiresAt = Number(data.expiresAt || 0);
  const failedAttempts = Number(data.failedAttempts || 0);
  if (!expiresAt || Date.now() > expiresAt || failedAttempts >= 5) {
    deleteCloudflareKV(cleanKey).catch(() => {});
    return null;
  }
  return {
    ...data,
    expiresAt,
    failedAttempts,
  };
}

export async function deleteOtpFromCloudflare(identifier: string): Promise<boolean> {
  if (!isCloudflareConfigured() || !identifier) return false;
  const cleanKey = `fairshare_otp_${encodeURIComponent(identifier.trim().toLowerCase())}`;
  return deleteCloudflareKV(cleanKey);
}

export async function deleteCloudflareKVByPrefix(prefix: string): Promise<number> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || (!cfg.kvNamespaceId && !cfg.d1DatabaseId)) {
    return 0;
  }

  let deletedCount = 0;

  if (cfg.kvNamespaceId) {
    try {
      let cursor: string | undefined = undefined;
      const keysToDelete: string[] = [];
      do {
        const url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/storage/kv/namespaces/${cfg.kvNamespaceId}/keys?prefix=${encodeURIComponent(prefix)}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const res = await fetchWithCloudflareTimeout(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${cfg.apiToken}`,
          },
        });
        if (!res.ok) break;
        const data = await res.json().catch(() => null);
        const list = Array.isArray(data?.result) ? data.result : [];
        for (const item of list) {
          if (item?.name && typeof item.name === 'string') {
            keysToDelete.push(item.name);
          }
        }
        cursor = data?.result_info?.cursor || undefined;
      } while (cursor);

      for (let i = 0; i < keysToDelete.length; i += 10000) {
        const chunk = keysToDelete.slice(i, i + 10000);
        if (chunk.length === 0) continue;
        let bulkOk = false;
        try {
          const bulkUrl = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/storage/kv/namespaces/${cfg.kvNamespaceId}/bulk`;
          const bulkRes = await fetchWithCloudflareTimeout(bulkUrl, {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${cfg.apiToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(chunk),
          });
          bulkOk = bulkRes.ok;
        } catch {}

        if (!bulkOk) {
          await Promise.all(chunk.map((k) => deleteCloudflareKV(k).catch(() => false)));
        }
        deletedCount += chunk.length;
      }
    } catch (err) {
      console.warn(`[Cloudflare KV] Error deleting prefix "${prefix}":`, err);
    }
  }

  if (cfg.d1DatabaseId) {
    try {
      await ensureD1Table();
      const escaped = prefix.replace(/[\\%_]/g, '\\$&');
      await queryCloudflareD1(`DELETE FROM fairshare_kv WHERE key LIKE ? ESCAPE '\\';`, [`${escaped}%`]);
    } catch {}
  }

  return deletedCount;
}

const CLOUDFLARE_SPLIT_KV_PREFIXES = [
  'fairshare_ledger:',
  'fairshare_user_ledger_keys:',
  'fairshare_user:',
  'fairshare_user_',
  'fairshare_notif:',
  'fairshare_freq:',
  'fairshare_freq_idx:',
  'fairshare_quota_',
  'fairshare_preg:',
  'fairshare_pverif:',
  'fairshare_preset:',
  'fairshare_retired:',
  'fairshare_revoked_user:',
  'fairshare_otp_',
  'fairshare_resolved_lock_',
  'fairshare_batch_meta:',
  'fairshare_batch_chunk:',
  'fairshare_batch_user:',
  'fairshare_bot_ch:',
  'fairshare_bot_tok:',
  'fairshare_hs:',
  'fairshare_bot_rate:',
  'fairshare_rl:',
];

export async function clearCloudflareDatabase(): Promise<boolean> {
  const cfg = getCloudflareConfig();
  if (!cfg.apiToken || !cfg.accountId || (!cfg.kvNamespaceId && !cfg.d1DatabaseId)) {
    return false;
  }
  try {
    d1InitializedForDbId = '';
    d1InitPromise = null;
    d1InitPromiseDbId = '';
    if (cfg.d1DatabaseId) {
      await ensureD1Table();
      await queryCloudflareD1('DELETE FROM users;');
      await queryCloudflareD1('DELETE FROM contacts;');
      await queryCloudflareD1('DELETE FROM transactions;');
      await queryCloudflareD1('DELETE FROM ledgers;');
      await queryCloudflareD1('DELETE FROM notifications;');
      await queryCloudflareD1('DELETE FROM friend_requests;');
      await queryCloudflareD1('DELETE FROM user_quotas;');
      await queryCloudflareD1('DELETE FROM pending_registrations;');
      await queryCloudflareD1('DELETE FROM otps;');
      await queryCloudflareD1('DELETE FROM distributed_locks;');
      await queryCloudflareD1('DELETE FROM retired_emails;');
      await queryCloudflareD1('DELETE FROM fairshare_kv;');
    }
    if (cfg.kvNamespaceId) {
      await Promise.all([
        deleteCloudflareKV('fairshare_users').catch(() => false),
        deleteCloudflareKV('fairshare_users_index').catch(() => false),
        deleteCloudflareKV('fairshare_ledgers').catch(() => false),
        deleteCloudflareKV('fairshare_notifications').catch(() => false),
        deleteCloudflareKV('fairshare_friend_requests').catch(() => false),
        deleteCloudflareKV('fairshare_friend_requests_index').catch(() => false),
        deleteCloudflareKV('fairshare_contact_quotas').catch(() => false),
        deleteCloudflareKV('fairshare_friend_quotas').catch(() => false),
        deleteCloudflareKV('fairshare_pending_registrations').catch(() => false),
        deleteCloudflareKV('fairshare_pending_verifications').catch(() => false),
        deleteCloudflareKV('fairshare_pending_password_resets').catch(() => false),
        deleteCloudflareKV('fairshare_retired_emails').catch(() => false),
        deleteCloudflareKV('fairshare_otp_rate_limits').catch(() => false),
        deleteCloudflareKV('fairshare_subaccount_quotas').catch(() => false),
        ...CLOUDFLARE_SPLIT_KV_PREFIXES.map((p) => deleteCloudflareKVByPrefix(p).catch(() => 0)),
      ]);
    }
    return true;
  } catch (err) {
    console.warn('[Cloudflare Clear Database Error]', err);
    return false;
  }
}
