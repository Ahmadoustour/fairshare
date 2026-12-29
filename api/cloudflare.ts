/**
 * Cloudflare Integration Service for FairShare
 * Provides edge-speed, persistent remote storage (KV and D1) via Cloudflare REST API v4.
 * 
 * Works seamlessly in serverless environments (e.g. Vercel) where local disk is read-only/ephemeral.
 * Credentials are read exclusively from process.env and never exposed to the client.
 */

import crypto from 'crypto';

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
    ledger_key TEXT,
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
  'CREATE INDEX IF NOT EXISTS idx_contacts_ledger_key ON contacts(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ledger_key TEXT,
    tx_id TEXT,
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
  'CREATE INDEX IF NOT EXISTS idx_transactions_ledger_key ON transactions(ledger_key);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_tx_id ON transactions(tx_id);',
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
  `CREATE TABLE IF NOT EXISTS notification_items (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    notif_id TEXT NOT NULL,
    type TEXT,
    title TEXT,
    message TEXT,
    is_read INTEGER DEFAULT 0,
    owner_user_id TEXT,
    raw_data TEXT,
    created_at INTEGER,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_notif_items_user_created ON notification_items(user_key, created_at DESC);',
  'CREATE INDEX IF NOT EXISTS idx_notif_items_user_notif ON notification_items(user_key, notif_id);',
  `CREATE TABLE IF NOT EXISTS deleted_notifications (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    notif_id TEXT NOT NULL,
    deleted_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_deleted_notifs_user_key ON deleted_notifications(user_key, deleted_at DESC);',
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
  `CREATE TABLE IF NOT EXISTS user_accounts (
    id TEXT PRIMARY KEY,
    owner_ledger_key TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    username TEXT,
    email TEXT,
    label TEXT,
    mode TEXT,
    is_verified INTEGER DEFAULT 0,
    raw_data TEXT,
    created_at INTEGER,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_accounts_owner_key ON user_accounts(owner_ledger_key);',
  'CREATE INDEX IF NOT EXISTS idx_user_accounts_owner_user ON user_accounts(owner_user_id);',
  'CREATE INDEX IF NOT EXISTS idx_user_accounts_account_id ON user_accounts(account_id);',
  `CREATE TABLE IF NOT EXISTS friendships (
    id TEXT PRIMARY KEY,
    user_a_id TEXT NOT NULL,
    user_b_id TEXT NOT NULL,
    user_a_username TEXT,
    user_b_username TEXT,
    source_request_id TEXT,
    created_at INTEGER,
    updated_at INTEGER,
    UNIQUE(user_a_id, user_b_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_friendships_user_a ON friendships(user_a_id);',
  'CREATE INDEX IF NOT EXISTS idx_friendships_user_b ON friendships(user_b_id);',
  'CREATE INDEX IF NOT EXISTS idx_friendships_username_a ON friendships(user_a_username);',
  'CREATE INDEX IF NOT EXISTS idx_friendships_username_b ON friendships(user_b_username);',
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
    user_data TEXT NOT NULL DEFAULT '{}',
    pending_user_id TEXT,
    username TEXT,
    display_name TEXT,
    password_hash TEXT,
    phone TEXT,
    age INTEGER,
    preferred_currency TEXT,
    wallet_currency TEXT,
    secondary_currency TEXT,
    avatar_color TEXT,
    avatar_image TEXT,
    created_at_iso TEXT,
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
  `CREATE TABLE IF NOT EXISTS ledger_tombstones (
    id TEXT PRIMARY KEY,
    ledger_key TEXT NOT NULL,
    tombstone_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_ledger_tombstones_ledger_type ON ledger_tombstones(ledger_key, tombstone_type);',
  `CREATE TABLE IF NOT EXISTS idempotency_keys (
    idemp_key TEXT PRIMARY KEY,
    status_code INTEGER NOT NULL,
    response_body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at ON idempotency_keys(expires_at);',
  `CREATE TABLE IF NOT EXISTS user_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    device_id TEXT,
    token_hash TEXT,
    ip TEXT,
    user_agent TEXT,
    created_at INTEGER,
    last_active_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions(token_hash);',
  `CREATE TABLE IF NOT EXISTS user_backup_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_backup_codes_user_id ON user_backup_codes(user_id);',
  `CREATE TABLE IF NOT EXISTS user_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_signature TEXT NOT NULL,
    device_id TEXT,
    ip TEXT,
    browser_family TEXT,
    is_origin_device INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER,
    last_seen_at INTEGER,
    is_known INTEGER NOT NULL DEFAULT 1
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_devices_user_id ON user_devices(user_id);',
  `CREATE TABLE IF NOT EXISTS user_security_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    device_signature TEXT,
    browser_key TEXT,
    ip TEXT,
    device_id TEXT,
    method TEXT,
    is_new_device_or_ip INTEGER NOT NULL DEFAULT 0
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_security_events_user_id ON user_security_events(user_id, timestamp DESC);',
  `CREATE TABLE IF NOT EXISTS user_password_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_password_history_user_id ON user_password_history(user_id, created_at ASC);',
  `CREATE TABLE IF NOT EXISTS user_previous_emails (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_previous_emails_user_id ON user_previous_emails(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_user_previous_emails_email ON user_previous_emails(email);',
  `CREATE TABLE IF NOT EXISTS revoked_users (
    user_id TEXT PRIMARY KEY,
    revoked_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_revoked_users_revoked_at ON revoked_users(revoked_at);',
  `CREATE TABLE IF NOT EXISTS pending_security_actions (
    action_key TEXT PRIMARY KEY,
    action_type TEXT NOT NULL,
    user_id TEXT,
    email TEXT,
    token_hash TEXT,
    payload TEXT,
    expires_at INTEGER NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_pending_sec_actions_type_expires ON pending_security_actions(action_type, expires_at);',
  `CREATE TABLE IF NOT EXISTS one_time_tokens (
    token_key TEXT PRIMARY KEY,
    token_type TEXT NOT NULL,
    user_id TEXT,
    action TEXT,
    payload TEXT,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_one_time_tokens_expires ON one_time_tokens(expires_at);',
  `CREATE TABLE IF NOT EXISTS rate_limit_events (
    id TEXT PRIMARY KEY,
    quota_type TEXT NOT NULL,
    owner_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_rate_limit_events_lookup ON rate_limit_events(quota_type, owner_key, created_at);',
  'CREATE INDEX IF NOT EXISTS idx_rate_limit_events_expires ON rate_limit_events(expires_at);',
  `CREATE TABLE IF NOT EXISTS bot_challenges (
    challenge_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_bot_challenges_expires ON bot_challenges(expires_at);',
  `CREATE TABLE IF NOT EXISTS handshakes (
    token TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_handshakes_expires ON handshakes(expires_at);',
  `CREATE TABLE IF NOT EXISTS batch_jobs (
    batch_key TEXT PRIMARY KEY,
    owner_key TEXT NOT NULL,
    total_chunks INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'PENDING',
    meta TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_batch_jobs_owner ON batch_jobs(owner_key);',
  `CREATE TABLE IF NOT EXISTS batch_job_items (
    id TEXT PRIMARY KEY,
    batch_key TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'READY',
    created_at INTEGER NOT NULL
  );`,
  'CREATE INDEX IF NOT EXISTS idx_batch_job_items_batch ON batch_job_items(batch_key, chunk_index);',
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
      const deferredIndexStatements = [
        'CREATE INDEX IF NOT EXISTS idx_contacts_ledger_key ON contacts(ledger_key);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_ledger_key ON transactions(ledger_key);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_tx_id ON transactions(tx_id);',
      ];
      const alterColumnMigrations = [
        'ALTER TABLE users ADD COLUMN avatar_image TEXT;',
        'ALTER TABLE contacts ADD COLUMN ledger_key TEXT;',
        'ALTER TABLE transactions ADD COLUMN ledger_key TEXT;',
        'ALTER TABLE transactions ADD COLUMN tx_id TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN pending_user_id TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN username TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN display_name TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN password_hash TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN phone TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN age INTEGER;',
        'ALTER TABLE pending_registrations ADD COLUMN preferred_currency TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN wallet_currency TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN secondary_currency TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN avatar_color TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN avatar_image TEXT;',
        'ALTER TABLE pending_registrations ADD COLUMN created_at_iso TEXT;',
      ];

      // Fast path: Cloudflare D1 REST /query supports multi-statement SQL in 1 HTTP roundtrip
      // (succeeds immediately on fresh DBs and already-migrated DBs)
      const batchRes = await queryCloudflareD1(D1_SCHEMA_STATEMENTS.join('\n'));
      if (batchRes === null) {
        // Legacy DB fallback: create base tables & existing indexes first, then ALTER columns, then new indexes
        const isDeferredIndex = (sql: string) =>
          sql.includes('idx_contacts_ledger_key') ||
          sql.includes('idx_transactions_ledger_key') ||
          sql.includes('idx_transactions_tx_id');
        for (const sql of D1_SCHEMA_STATEMENTS) {
          if (isDeferredIndex(sql)) continue;
          const ok = await queryCloudflareD1(sql);
          if (ok === null) {
            return false;
          }
        }
        for (const migSql of alterColumnMigrations) {
          try {
            await queryCloudflareD1(migSql);
          } catch {}
        }
        for (const idxSql of deferredIndexStatements) {
          const ok = await queryCloudflareD1(idxSql);
          if (ok === null) {
            return false;
          }
        }
      } else {
        // Ensure legacy users.avatar_image column exists even when new ledger indexes already pass
        try {
          await queryCloudflareD1('ALTER TABLE users ADD COLUMN avatar_image TEXT;');
        } catch {}
      }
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
      await queryCloudflareD1('DELETE FROM notification_items;');
      await queryCloudflareD1('DELETE FROM deleted_notifications;');
      await queryCloudflareD1('DELETE FROM notifications;');
      await queryCloudflareD1('DELETE FROM friend_requests;');
      await queryCloudflareD1('DELETE FROM user_accounts;');
      await queryCloudflareD1('DELETE FROM friendships;');
      await queryCloudflareD1('DELETE FROM user_quotas;');
      await queryCloudflareD1('DELETE FROM pending_registrations;');
      await queryCloudflareD1('DELETE FROM otps;');
      await queryCloudflareD1('DELETE FROM distributed_locks;');
      await queryCloudflareD1('DELETE FROM retired_emails;');
      await queryCloudflareD1('DELETE FROM ledger_tombstones;');
      await queryCloudflareD1('DELETE FROM idempotency_keys;');
      await queryCloudflareD1('DELETE FROM user_sessions;');
      await queryCloudflareD1('DELETE FROM user_backup_codes;');
      await queryCloudflareD1('DELETE FROM user_devices;');
      await queryCloudflareD1('DELETE FROM user_security_events;');
      await queryCloudflareD1('DELETE FROM user_password_history;');
      await queryCloudflareD1('DELETE FROM user_previous_emails;');
      await queryCloudflareD1('DELETE FROM revoked_users;');
      await queryCloudflareD1('DELETE FROM pending_security_actions;');
      await queryCloudflareD1('DELETE FROM one_time_tokens;');
      await queryCloudflareD1('DELETE FROM rate_limit_events;');
      await queryCloudflareD1('DELETE FROM bot_challenges;');
      await queryCloudflareD1('DELETE FROM handshakes;');
      await queryCloudflareD1('DELETE FROM batch_job_items;');
      await queryCloudflareD1('DELETE FROM batch_jobs;');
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

// ============================================================================
// Normalized D1 Ledger Storage (contacts & transactions separated from ledgers)
// ============================================================================

export const D1_LEDGER_STORAGE_VERSION = 2;

const D1_CONTACT_COLUMNS = [
  'id',
  'user_id',
  'ledger_key',
  'name',
  'email',
  'phone',
  'net_balance',
  'is_archived',
  'avatar_color',
  'custom_category',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

const D1_TX_COLUMNS = [
  'id',
  'user_id',
  'ledger_key',
  'tx_id',
  'contact_id',
  'contact_name',
  'signed_amount',
  'currency',
  'flow_type',
  'status',
  'date',
  'due_date',
  'note',
  'is_direct_cashflow',
  'original_amount',
  'original_currency',
  'remaining_amount',
  'settled',
  'category',
  'settlement_rate_type',
  'repayment_history',
  'extension_history',
  'pending_extension',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

// Stay safely under Cloudflare D1's 100 bound-parameter limit per SQL query
const D1_CONTACT_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_CONTACT_COLUMNS.length)); // 6
const D1_TX_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_TX_COLUMNS.length)); // 3
const D1_IN_CHUNK_SIZE = 45;

export function makeD1ScopedRowId(ledgerKey: string, entityId: string): string {
  return `${ledgerKey}::${entityId}`;
}

function toUnixMs(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function buildD1ContactRowParams(ledgerKey: string, userId: string, c: any): any[] {
  const now = Date.now();
  const rawId = String(c?.id || '').trim();
  const rowId = makeD1ScopedRowId(ledgerKey, rawId);
  return [
    rowId,
    String(userId || c?.ownerUserId || ledgerKey.split('_')[0] || ''),
    ledgerKey,
    String(c?.name ?? c?.username ?? ''),
    c?.email ? String(c.email) : null,
    c?.phone ? String(c.phone) : null,
    Number(c?.netBalanceUSD ?? c?.netBalance ?? 0) || 0,
    c?.isArchived ? 1 : 0,
    c?.avatarColor ? String(c.avatarColor) : null,
    c?.customCategory ? String(c.customCategory) : null,
    JSON.stringify(c),
    String(c?.createdAt || new Date(now).toISOString()),
    toUnixMs(c?.updatedAt ?? c?.createdAt, now),
  ];
}

export function buildD1TransactionRowParams(ledgerKey: string, userId: string, tx: any): any[] {
  const now = Date.now();
  const rawId = String(tx?.id || '').trim();
  const rowId = makeD1ScopedRowId(ledgerKey, rawId);
  return [
    rowId,
    String(userId || tx?.ownerUserId || ledgerKey.split('_')[0] || ''),
    ledgerKey,
    rawId,
    String(tx?.contactId || ''),
    String(tx?.contactName || ''),
    Number(tx?.signedAmount ?? 0) || 0,
    String(tx?.currency || tx?.originalCurrency || 'USD'),
    tx?.flowType ? String(tx.flowType) : null,
    String(tx?.status || 'PENDING'),
    String(tx?.date || tx?.createdAt || new Date(now).toISOString()),
    tx?.dueDate ? String(tx.dueDate) : null,
    tx?.note ? String(tx.note) : null,
    tx?.isDirectCashflow ? 1 : 0,
    tx?.originalAmount !== undefined && tx?.originalAmount !== null ? (Number(tx.originalAmount) || 0) : null,
    tx?.originalCurrency ? String(tx.originalCurrency) : null,
    tx?.remainingAmount !== undefined && tx?.remainingAmount !== null ? (Number(tx.remainingAmount) || 0) : null,
    tx?.settled ? 1 : 0,
    tx?.category ? String(tx.category) : null,
    tx?.settlementRateType ? String(tx.settlementRateType) : null,
    Array.isArray(tx?.repaymentHistory) ? JSON.stringify(tx.repaymentHistory) : null,
    Array.isArray(tx?.extensionHistory) ? JSON.stringify(tx.extensionHistory) : null,
    tx?.pendingExtension ? JSON.stringify(tx.pendingExtension) : null,
    JSON.stringify(tx),
    String(tx?.createdAt || tx?.date || new Date(now).toISOString()),
    toUnixMs(tx?.updatedAt ?? tx?.date ?? tx?.createdAt, now),
  ];
}

/**
 * Strips contacts/transactions arrays from the metadata JSON stored in `ledgers.data`
 * when persisting in normalized v2 format (keeping counts accurate).
 */
export function buildD1LedgerMetadataPayload(entry: any): any {
  const {
    contacts: _c,
    transactions: _t,
    deletedTransactionIds: _dtx,
    deletedContactIds: _dc,
    unfriendedPeers: _up,
    processedIdempotencyOps: _pio,
    ...meta
  } = entry || {};
  return {
    ...meta,
    contacts: [],
    transactions: [],
    deletedTransactionIds: [],
    deletedContactIds: [],
    unfriendedPeers: [],
    storageVersion: D1_LEDGER_STORAGE_VERSION,
  };
}

export interface D1LedgerChildDiff {
  contactsToUpsert: any[];
  contactRowIdsToDelete: string[];
  txsToUpsert: any[];
  txRowIdsToDelete: string[];
}

/**
 * Computes minimal diff between previous and next ledger snapshots so a small edit
 * only writes/deletes the rows that actually changed in D1.
 */
export function computeLedgerDiffForD1(
  ledgerKey: string,
  nextEntry: any,
  prevEntry: any | null
): D1LedgerChildDiff {
  const nextContacts: any[] = Array.isArray(nextEntry?.contacts)
    ? nextEntry.contacts.filter((c: any) => c && typeof c === 'object' && String(c.id || '').trim())
    : [];
  const nextTxs: any[] = Array.isArray(nextEntry?.transactions)
    ? nextEntry.transactions.filter((t: any) => t && typeof t === 'object' && String(t.id || '').trim())
    : [];

  if (!prevEntry || typeof prevEntry !== 'object') {
    return {
      contactsToUpsert: nextContacts,
      contactRowIdsToDelete: [],
      txsToUpsert: nextTxs,
      txRowIdsToDelete: [],
    };
  }

  const prevContactJsonById = new Map<string, string>();
  if (Array.isArray(prevEntry.contacts)) {
    for (const c of prevEntry.contacts) {
      const cid = String(c?.id || '').trim();
      if (cid) prevContactJsonById.set(cid, JSON.stringify(c));
    }
  }
  const nextContactIds = new Set<string>();
  const contactsToUpsert: any[] = [];
  for (const c of nextContacts) {
    const cid = String(c.id).trim();
    nextContactIds.add(cid);
    const serialized = JSON.stringify(c);
    if (prevContactJsonById.get(cid) !== serialized) {
      contactsToUpsert.push(c);
    }
  }
  const contactRowIdsToDelete: string[] = [];
  for (const oldId of prevContactJsonById.keys()) {
    if (!nextContactIds.has(oldId)) {
      contactRowIdsToDelete.push(makeD1ScopedRowId(ledgerKey, oldId));
    }
  }

  const prevTxJsonById = new Map<string, string>();
  if (Array.isArray(prevEntry.transactions)) {
    for (const tx of prevEntry.transactions) {
      const tid = String(tx?.id || '').trim();
      if (tid) prevTxJsonById.set(tid, JSON.stringify(tx));
    }
  }
  const nextTxIds = new Set<string>();
  const txsToUpsert: any[] = [];
  for (const tx of nextTxs) {
    const tid = String(tx.id).trim();
    nextTxIds.add(tid);
    const serialized = JSON.stringify(tx);
    if (prevTxJsonById.get(tid) !== serialized) {
      txsToUpsert.push(tx);
    }
  }
  const txRowIdsToDelete: string[] = [];
  for (const oldId of prevTxJsonById.keys()) {
    if (!nextTxIds.has(oldId)) {
      txRowIdsToDelete.push(makeD1ScopedRowId(ledgerKey, oldId));
    }
  }

  return {
    contactsToUpsert,
    contactRowIdsToDelete,
    txsToUpsert,
    txRowIdsToDelete,
  };
}

/**
 * Reconstructs a full ServerLedgerEntry from a `ledgers` metadata row plus its
 * normalized `contacts` and `transactions` rows. Falls back seamlessly to legacy
 * embedded arrays for v1 rows not yet migrated.
 */
export function reconstructLedgerFromD1(
  metaEntry: any,
  contactRows: any[],
  txRows: any[],
  tombstoneRows?: any[]
): any {
  const isV2 = Number(metaEntry?.storageVersion || 0) >= D1_LEDGER_STORAGE_VERSION;
  const hasNormalizedContacts = Array.isArray(contactRows) && contactRows.length > 0;
  const hasNormalizedTxs = Array.isArray(txRows) && txRows.length > 0;
  const hasNormalizedTombstones = Array.isArray(tombstoneRows) && tombstoneRows.length > 0;

  if (!isV2 && !hasNormalizedContacts && !hasNormalizedTxs && !hasNormalizedTombstones) {
    return metaEntry;
  }

  const contacts: any[] = [];
  for (const row of contactRows || []) {
    if (typeof row?.raw_data === 'string' && row.raw_data.trim()) {
      try {
        contacts.push(JSON.parse(row.raw_data));
      } catch {}
    }
  }

  const transactions: any[] = [];
  for (const row of txRows || []) {
    if (typeof row?.raw_data === 'string' && row.raw_data.trim()) {
      try {
        transactions.push(JSON.parse(row.raw_data));
      } catch {}
    }
  }

  const reconstructed: any = {
    ...metaEntry,
    contacts: isV2 || hasNormalizedContacts ? contacts : (Array.isArray(metaEntry?.contacts) ? metaEntry.contacts : []),
    transactions: isV2 || hasNormalizedTxs ? transactions : (Array.isArray(metaEntry?.transactions) ? metaEntry.transactions : []),
  };

  if (Array.isArray(tombstoneRows)) {
    const deletedTxSet = new Set<string>();
    const deletedContactSet = new Set<string>();
    const unfriendedSet = new Set<string>();
    for (const row of tombstoneRows) {
      const tType = String(row?.tombstone_type || '').toUpperCase();
      const targetId = String(row?.target_id || '').trim();
      if (!targetId) continue;
      if (tType === 'TX') deletedTxSet.add(targetId);
      else if (tType === 'CONTACT') deletedContactSet.add(targetId);
      else if (tType === 'UNFRIENDED_PEER') unfriendedSet.add(targetId);
    }
    if (isV2 || hasNormalizedTombstones) {
      const metaDelTx = Array.isArray(metaEntry?.deletedTransactionIds) ? metaEntry.deletedTransactionIds : [];
      const metaDelC = Array.isArray(metaEntry?.deletedContactIds) ? metaEntry.deletedContactIds : [];
      const metaUnf = Array.isArray(metaEntry?.unfriendedPeers) ? metaEntry.unfriendedPeers : [];
      // Merge legacy tombstones if a v1 row had partial writes; v2 rows store [] in metadata
      const finalDelTx = isV2 ? Array.from(deletedTxSet) : Array.from(new Set([...metaDelTx, ...deletedTxSet]));
      const finalDelC = isV2 ? Array.from(deletedContactSet) : Array.from(new Set([...metaDelC, ...deletedContactSet]));
      const finalUnf = isV2 ? Array.from(unfriendedSet) : Array.from(new Set([...metaUnf, ...unfriendedSet]));
      if (finalDelTx.length > 0) reconstructed.deletedTransactionIds = finalDelTx;
      else if (isV2) delete reconstructed.deletedTransactionIds;
      if (finalDelC.length > 0) reconstructed.deletedContactIds = finalDelC;
      else if (isV2) delete reconstructed.deletedContactIds;
      if (finalUnf.length > 0) reconstructed.unfriendedPeers = finalUnf;
      else if (isV2) delete reconstructed.unfriendedPeers;
    }
  }

  return reconstructed;
}

/**
 * Batch-upserts contacts & transactions for a ledger into D1.
 * Returns { ok, contactRowIdsToDelete, txRowIdsToDelete } — caller commits the
 * `ledgers` metadata row FIRST and only then calls `cleanupRemovedD1LedgerChildren`
 * so a partial failure can never expose missing child rows.
 */
export async function upsertD1LedgerChildren(
  ledgerKey: string,
  entry: any,
  prevEntry: any | null
): Promise<{
  ok: boolean;
  contactRowIdsToDelete: string[];
  txRowIdsToDelete: string[];
  accountRowIdsToDelete: string[];
  tombstoneRowIdsToDelete: string[];
}> {
  if (!ledgerKey) {
    return { ok: true, contactRowIdsToDelete: [], txRowIdsToDelete: [], accountRowIdsToDelete: [], tombstoneRowIdsToDelete: [] };
  }
  if (ledgerKey.endsWith('_accounts_list')) {
    const accRes = await upsertD1UserAccountsForLedger(ledgerKey, entry, prevEntry);
    return {
      ok: accRes.ok,
      contactRowIdsToDelete: [],
      txRowIdsToDelete: [],
      accountRowIdsToDelete: accRes.accountRowIdsToDelete,
      tombstoneRowIdsToDelete: [],
    };
  }
  const userId = String(entry?.userId || ledgerKey.split('_')[0] || '');
  const diff = computeLedgerDiffForD1(ledgerKey, entry, prevEntry);

  // Upsert contacts in bounded batches
  if (diff.contactsToUpsert.length > 0) {
    const colList = D1_CONTACT_COLUMNS.join(', ');
    const rowPh = `(${D1_CONTACT_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.contactsToUpsert.length; i += D1_CONTACT_BATCH_ROWS) {
      const chunk = diff.contactsToUpsert.slice(i, i + D1_CONTACT_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO contacts (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((c) => buildD1ContactRowParams(ledgerKey, userId, c));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 120));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) {
        return { ok: false, contactRowIdsToDelete: [], txRowIdsToDelete: [], accountRowIdsToDelete: [], tombstoneRowIdsToDelete: [] };
      }
    }
  }

  // Upsert transactions in bounded batches
  if (diff.txsToUpsert.length > 0) {
    const colList = D1_TX_COLUMNS.join(', ');
    const rowPh = `(${D1_TX_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.txsToUpsert.length; i += D1_TX_BATCH_ROWS) {
      const chunk = diff.txsToUpsert.slice(i, i + D1_TX_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO transactions (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((tx) => buildD1TransactionRowParams(ledgerKey, userId, tx));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 120));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) {
        return { ok: false, contactRowIdsToDelete: [], txRowIdsToDelete: [], accountRowIdsToDelete: [], tombstoneRowIdsToDelete: [] };
      }
    }
  }

  // Upsert normalized ledger tombstones (deletedTransactionIds, deletedContactIds, unfriendedPeers)
  const tombRes = await upsertD1LedgerTombstones(ledgerKey, entry, prevEntry);
  if (!tombRes.ok) {
    return { ok: false, contactRowIdsToDelete: [], txRowIdsToDelete: [], accountRowIdsToDelete: [], tombstoneRowIdsToDelete: [] };
  }

  // On cold start (prevEntry === null), compute stale child row IDs via lightweight SELECT id
  let contactRowIdsToDelete = diff.contactRowIdsToDelete;
  let txRowIdsToDelete = diff.txRowIdsToDelete;
  if (!prevEntry) {
    const keepContactRowIds = new Set(
      (Array.isArray(entry?.contacts) ? entry.contacts : [])
        .map((c: any) => String(c?.id || '').trim())
        .filter(Boolean)
        .map((id: string) => makeD1ScopedRowId(ledgerKey, id))
    );
    const keepTxRowIds = new Set(
      (Array.isArray(entry?.transactions) ? entry.transactions : [])
        .map((t: any) => String(t?.id || '').trim())
        .filter(Boolean)
        .map((id: string) => makeD1ScopedRowId(ledgerKey, id))
    );
    const [existingContactIds, existingTxIds] = await Promise.all([
      queryCloudflareD1('SELECT id FROM contacts WHERE ledger_key = ?;', [ledgerKey]),
      queryCloudflareD1('SELECT id FROM transactions WHERE ledger_key = ?;', [ledgerKey]),
    ]);
    if (Array.isArray(existingContactIds)) {
      contactRowIdsToDelete = existingContactIds
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepContactRowIds.has(id));
    }
    if (Array.isArray(existingTxIds)) {
      txRowIdsToDelete = existingTxIds
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepTxRowIds.has(id));
    }
  }

  return {
    ok: true,
    contactRowIdsToDelete,
    txRowIdsToDelete,
    accountRowIdsToDelete: [],
    tombstoneRowIdsToDelete: tombRes.tombstoneRowIdsToDelete,
  };
}

export async function cleanupRemovedD1LedgerChildren(
  contactRowIdsToDelete: string[],
  txRowIdsToDelete: string[],
  accountRowIdsToDelete: string[] = [],
  tombstoneRowIdsToDelete: string[] = []
): Promise<void> {
  const ops: Promise<any>[] = [];
  for (let i = 0; i < contactRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = contactRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM contacts WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  for (let i = 0; i < txRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = txRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM transactions WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  for (let i = 0; i < accountRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = accountRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM user_accounts WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  for (let i = 0; i < tombstoneRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = tombstoneRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM ledger_tombstones WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  if (ops.length > 0) await Promise.all(ops);
}

/**
 * Deletes all normalized contacts, transactions, user_accounts & ledger_tombstones rows belonging to the given ledger keys.
 */
export async function deleteD1LedgerChildren(ledgerKeys: string[]): Promise<void> {
  const cleanKeys = Array.from(new Set((ledgerKeys || []).map((k) => String(k || '').trim()).filter(Boolean)));
  if (cleanKeys.length === 0) return;
  const ops: Promise<any>[] = [];
  for (let i = 0; i < cleanKeys.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = cleanKeys.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM contacts WHERE ledger_key IN (${ph});`, chunk).catch(() => {}));
    ops.push(queryCloudflareD1(`DELETE FROM transactions WHERE ledger_key IN (${ph});`, chunk).catch(() => {}));
    ops.push(queryCloudflareD1(`DELETE FROM user_accounts WHERE owner_ledger_key IN (${ph});`, chunk).catch(() => {}));
    ops.push(queryCloudflareD1(`DELETE FROM ledger_tombstones WHERE ledger_key IN (${ph});`, chunk).catch(() => {}));
  }
  await Promise.all(ops);
}

/**
 * Hydrates `ledgers` metadata rows with their separated `contacts`, `transactions`,
 * and `user_accounts` (for `*_accounts_list`) rows in parallel. Legacy v1 rows fall back seamlessly.
 */
export async function hydrateD1LedgerRows(
  rows: Array<{ ledger_key?: string; data?: string }>
): Promise<Array<{ ledgerKey: string; entry: any }>> {
  const parsedMetas: Array<{ ledgerKey: string; meta: any }> = [];
  const childLookupKeys: string[] = [];
  const accountLookupKeys: string[] = [];

  for (const row of rows || []) {
    const lk = String(row?.ledger_key || '');
    if (!lk || !row?.data) continue;
    try {
      const meta = JSON.parse(row.data);
      parsedMetas.push({ ledgerKey: lk, meta });
      if (lk.endsWith('_accounts_list')) {
        accountLookupKeys.push(lk);
      } else {
        childLookupKeys.push(lk);
      }
    } catch {}
  }

  if (parsedMetas.length === 0) return [];

  const contactsByLedger = new Map<string, any[]>();
  const txsByLedger = new Map<string, any[]>();
  const accountsByLedger = new Map<string, any[]>();
  const tombstonesByLedger = new Map<string, any[]>();

  const fetchChildChunkWithRetry = async (
    table: 'contacts' | 'transactions' | 'user_accounts' | 'ledger_tombstones',
    keyCol: 'ledger_key' | 'owner_ledger_key',
    chunk: string[],
    selectCols: string = `${keyCol}, raw_data`
  ): Promise<any[]> => {
    const ph = chunk.map(() => '?').join(', ');
    const sql = `SELECT ${selectCols} FROM ${table} WHERE ${keyCol} IN (${ph});`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      const res = await queryCloudflareD1(sql, chunk).catch(() => null);
      if (Array.isArray(res)) return res;
    }
    const err: any = new Error(`Cloudflare D1 failed to hydrate ${table} rows`);
    err.statusCode = 503;
    err.retryable = true;
    err.safeClientMessage = 'تعذر قراءة أحدث حالة للسجلات من الخادم، يرجى المحاولة مرة أخرى';
    throw err;
  };

  const contactChunks: string[][] = [];
  for (let i = 0; i < childLookupKeys.length; i += D1_IN_CHUNK_SIZE) {
    contactChunks.push(childLookupKeys.slice(i, i + D1_IN_CHUNK_SIZE));
  }
  const accountChunks: string[][] = [];
  for (let i = 0; i < accountLookupKeys.length; i += D1_IN_CHUNK_SIZE) {
    accountChunks.push(accountLookupKeys.slice(i, i + D1_IN_CHUNK_SIZE));
  }

  const [contactBatchResults, txBatchResults, accountBatchResults, tombstoneBatchResults] = await Promise.all([
    Promise.all(contactChunks.map((chunk) => fetchChildChunkWithRetry('contacts', 'ledger_key', chunk))),
    Promise.all(contactChunks.map((chunk) => fetchChildChunkWithRetry('transactions', 'ledger_key', chunk))),
    Promise.all(accountChunks.map((chunk) => fetchChildChunkWithRetry('user_accounts', 'owner_ledger_key', chunk))),
    Promise.all(
      contactChunks.map((chunk) =>
        fetchChildChunkWithRetry('ledger_tombstones', 'ledger_key', chunk, 'ledger_key, tombstone_type, target_id')
      )
    ),
  ]);

  for (const resRows of contactBatchResults) {
    for (const r of resRows) {
      const lk = String(r?.ledger_key || '');
      if (!lk) continue;
      if (!contactsByLedger.has(lk)) contactsByLedger.set(lk, []);
      contactsByLedger.get(lk)!.push(r);
    }
  }
  for (const resRows of txBatchResults) {
    for (const r of resRows) {
      const lk = String(r?.ledger_key || '');
      if (!lk) continue;
      if (!txsByLedger.has(lk)) txsByLedger.set(lk, []);
      txsByLedger.get(lk)!.push(r);
    }
  }
  for (const resRows of accountBatchResults) {
    for (const r of resRows) {
      const lk = String(r?.owner_ledger_key || '');
      if (!lk) continue;
      if (!accountsByLedger.has(lk)) accountsByLedger.set(lk, []);
      accountsByLedger.get(lk)!.push(r);
    }
  }
  for (const resRows of tombstoneBatchResults) {
    for (const r of resRows) {
      const lk = String(r?.ledger_key || '');
      if (!lk) continue;
      if (!tombstonesByLedger.has(lk)) tombstonesByLedger.set(lk, []);
      tombstonesByLedger.get(lk)!.push(r);
    }
  }

  return parsedMetas.map(({ ledgerKey, meta }) => ({
    ledgerKey,
    entry: ledgerKey.endsWith('_accounts_list')
      ? reconstructLedgerFromD1(meta, [], accountsByLedger.get(ledgerKey) || [])
      : reconstructLedgerFromD1(
          meta,
          contactsByLedger.get(ledgerKey) || [],
          txsByLedger.get(ledgerKey) || [],
          tombstonesByLedger.get(ledgerKey) || []
        ),
  }));
}

/**
 * Fast indexed lookup of ledger keys containing any of the given transaction IDs.
 * Returns null if D1 query failed so caller can handle availability errors.
 */
export async function queryD1LedgerKeysByTxIds(txIds: string[]): Promise<string[] | null> {
  const cleanIds = Array.from(new Set((txIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return [];
  const results = new Set<string>();
  for (let i = 0; i < cleanIds.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = cleanIds.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    const rows = await queryCloudflareD1(
      `SELECT DISTINCT ledger_key FROM transactions WHERE (tx_id IN (${ph}) OR id IN (${ph})) AND ledger_key IS NOT NULL;`,
      [...chunk, ...chunk]
    );
    if (rows === null) return null;
    for (const r of rows) {
      const lk = String(r?.ledger_key || '');
      if (lk) results.add(lk);
    }
  }
  return Array.from(results);
}

/**
 * True SQL pagination helpers for normalized D1 contacts and transactions tables.
 */
export async function queryD1ContactsPage(
  ledgerKey: string,
  options: { limit?: number; offset?: number; isArchived?: boolean } = {}
): Promise<any[] | null> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const archiveClause = options.isArchived === undefined ? '' : ' AND is_archived = ?';
  const params: any[] = [ledgerKey];
  if (options.isArchived !== undefined) params.push(options.isArchived ? 1 : 0);
  params.push(limit, offset);
  const rows = await queryCloudflareD1(
    `SELECT raw_data FROM contacts WHERE ledger_key = ?${archiveClause} ORDER BY updated_at DESC LIMIT ? OFFSET ?;`,
    params
  );
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => {
      try { return JSON.parse(r.raw_data); } catch { return null; }
    })
    .filter(Boolean);
}

export async function queryD1TransactionsPage(
  ledgerKey: string,
  options: { limit?: number; offset?: number; contactId?: string } = {}
): Promise<any[] | null> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const contactClause = options.contactId ? ' AND contact_id = ?' : '';
  const params: any[] = [ledgerKey];
  if (options.contactId) params.push(options.contactId);
  params.push(limit, offset);
  const rows = await queryCloudflareD1(
    `SELECT raw_data FROM transactions WHERE ledger_key = ?${contactClause} ORDER BY updated_at DESC LIMIT ? OFFSET ?;`,
    params
  );
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => {
      try { return JSON.parse(r.raw_data); } catch { return null; }
    })
    .filter(Boolean);
}

// ============================================================================
// Normalized D1 Notifications Storage (notification_items & deleted_notifications)
// ============================================================================

export const D1_NOTIFICATION_STORAGE_VERSION = 2;

const D1_NOTIF_ITEM_COLUMNS = [
  'id',
  'user_key',
  'notif_id',
  'type',
  'title',
  'message',
  'is_read',
  'owner_user_id',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

const D1_DELETED_NOTIF_COLUMNS = [
  'id',
  'user_key',
  'notif_id',
  'deleted_at',
] as const;

// Stay safely under Cloudflare D1's 100 bound-parameter limit per SQL query
const D1_NOTIF_ITEM_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_NOTIF_ITEM_COLUMNS.length)); // 8 (88 params)
const D1_DELETED_NOTIF_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_DELETED_NOTIF_COLUMNS.length)); // 22 (88 params)

export function makeD1ScopedNotifRowId(userKey: string, notifId: string): string {
  return `${userKey}::${notifId}`;
}

export function buildD1NotificationItemParams(userKey: string, item: any): any[] {
  const now = Date.now();
  const notifId = String(item?.id || '').trim();
  const rowId = makeD1ScopedNotifRowId(userKey, notifId);
  const createdMs = toUnixMs(item?.createdAt, now);
  const updatedMs = toUnixMs(item?.updatedAt ?? item?.createdAt, createdMs);
  return [
    rowId,
    userKey,
    notifId,
    item?.type ? String(item.type) : null,
    item?.title ? String(item.title) : null,
    item?.message ? String(item.message) : null,
    item?.read ? 1 : 0,
    item?.ownerUserId ? String(item.ownerUserId) : null,
    JSON.stringify(item),
    createdMs,
    updatedMs,
  ];
}

export function buildD1DeletedNotificationParams(userKey: string, notifId: string, deletedAt: number): any[] {
  const cleanId = String(notifId || '').trim();
  const rowId = makeD1ScopedNotifRowId(userKey, cleanId);
  const ts = Number.isFinite(Number(deletedAt)) ? Math.floor(Number(deletedAt)) : Date.now();
  return [rowId, userKey, cleanId, ts];
}

export interface D1NotificationDiff {
  itemsToUpsert: any[];
  itemRowIdsToDelete: string[];
  deletedToUpsert: Array<{ notifId: string; deletedAt: number }>;
  deletedRowIdsToDelete: string[];
}

export function computeNotificationDiffForD1(
  userKey: string,
  nextItems: any[],
  nextDeletedIds: Record<string, number>,
  prevBucket: { items?: any[]; deletedIds?: Record<string, number> } | null
): D1NotificationDiff {
  const cleanNextItems = (Array.isArray(nextItems) ? nextItems : []).filter(
    (it) => it && typeof it === 'object' && String(it.id || '').trim()
  );
  const safeNextDel: Record<string, number> =
    nextDeletedIds && typeof nextDeletedIds === 'object' ? nextDeletedIds : {};

  if (!prevBucket || typeof prevBucket !== 'object') {
    return {
      itemsToUpsert: cleanNextItems,
      itemRowIdsToDelete: [],
      deletedToUpsert: Object.entries(safeNextDel)
        .filter(([id]) => Boolean(String(id || '').trim()))
        .map(([notifId, ts]) => ({ notifId, deletedAt: Number(ts) || Date.now() })),
      deletedRowIdsToDelete: [],
    };
  }

  const prevItemsById = new Map<string, string>();
  if (Array.isArray(prevBucket.items)) {
    for (const it of prevBucket.items) {
      const id = String(it?.id || '').trim();
      if (id) prevItemsById.set(id, JSON.stringify(it));
    }
  }
  const nextItemIds = new Set<string>();
  const itemsToUpsert: any[] = [];
  for (const it of cleanNextItems) {
    const id = String(it.id).trim();
    nextItemIds.add(id);
    if (prevItemsById.get(id) !== JSON.stringify(it)) {
      itemsToUpsert.push(it);
    }
  }
  const itemRowIdsToDelete: string[] = [];
  for (const oldId of prevItemsById.keys()) {
    if (!nextItemIds.has(oldId)) {
      itemRowIdsToDelete.push(makeD1ScopedNotifRowId(userKey, oldId));
    }
  }

  const prevDel: Record<string, number> =
    prevBucket.deletedIds && typeof prevBucket.deletedIds === 'object' ? prevBucket.deletedIds : {};
  const deletedToUpsert: Array<{ notifId: string; deletedAt: number }> = [];
  for (const [id, ts] of Object.entries(safeNextDel)) {
    const cleanId = String(id || '').trim();
    if (!cleanId) continue;
    const nextTs = Number(ts) || Date.now();
    if (!(cleanId in prevDel) || Number(prevDel[cleanId]) !== nextTs) {
      deletedToUpsert.push({ notifId: cleanId, deletedAt: nextTs });
    }
  }
  const deletedRowIdsToDelete: string[] = [];
  for (const oldDelId of Object.keys(prevDel)) {
    if (!(oldDelId in safeNextDel)) {
      deletedRowIdsToDelete.push(makeD1ScopedNotifRowId(userKey, oldDelId));
    }
  }

  return {
    itemsToUpsert,
    itemRowIdsToDelete,
    deletedToUpsert,
    deletedRowIdsToDelete,
  };
}

/**
 * Persists a user's notifications into normalized `notification_items` and
 * `deleted_notifications` tables in D1 (diff-based writes, bounded batches,
 * safe cleanup after upsert, and clearing legacy blob only after child commit).
 */
export async function saveD1NotificationsBucket(
  userKey: string,
  items: any[],
  deletedIds: Record<string, number>,
  prevBucket: { items?: any[]; deletedIds?: Record<string, number> } | null
): Promise<{ ok: boolean }> {
  const cleanKey = String(userKey || '').trim().toLowerCase().replace(/^@+/, '');
  if (!cleanKey) return { ok: true };

  const diff = computeNotificationDiffForD1(cleanKey, items, deletedIds, prevBucket);

  // 1. Upsert changed notification items
  if (diff.itemsToUpsert.length > 0) {
    const colList = D1_NOTIF_ITEM_COLUMNS.join(', ');
    const rowPh = `(${D1_NOTIF_ITEM_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.itemsToUpsert.length; i += D1_NOTIF_ITEM_BATCH_ROWS) {
      const chunk = diff.itemsToUpsert.slice(i, i + D1_NOTIF_ITEM_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO notification_items (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((it) => buildD1NotificationItemParams(cleanKey, it));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  // 2. Upsert newly deleted notification IDs
  if (diff.deletedToUpsert.length > 0) {
    const colList = D1_DELETED_NOTIF_COLUMNS.join(', ');
    const rowPh = `(${D1_DELETED_NOTIF_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.deletedToUpsert.length; i += D1_DELETED_NOTIF_BATCH_ROWS) {
      const chunk = diff.deletedToUpsert.slice(i, i + D1_DELETED_NOTIF_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO deleted_notifications (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((d) => buildD1DeletedNotificationParams(cleanKey, d.notifId, d.deletedAt));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  // 3. Cold-start stale row detection
  let itemRowIdsToDelete = diff.itemRowIdsToDelete;
  let deletedRowIdsToDelete = diff.deletedRowIdsToDelete;
  if (!prevBucket) {
    const keepItemRowIds = new Set(
      (Array.isArray(items) ? items : [])
        .map((it) => String(it?.id || '').trim())
        .filter(Boolean)
        .map((id) => makeD1ScopedNotifRowId(cleanKey, id))
    );
    const keepDelRowIds = new Set(
      Object.keys(deletedIds && typeof deletedIds === 'object' ? deletedIds : {})
        .map((id) => String(id || '').trim())
        .filter(Boolean)
        .map((id) => makeD1ScopedNotifRowId(cleanKey, id))
    );
    const [existingItemIds, existingDelIds] = await Promise.all([
      queryCloudflareD1('SELECT id FROM notification_items WHERE LOWER(user_key) = ?;', [cleanKey]),
      queryCloudflareD1('SELECT id FROM deleted_notifications WHERE LOWER(user_key) = ?;', [cleanKey]),
    ]);
    if (Array.isArray(existingItemIds)) {
      itemRowIdsToDelete = existingItemIds
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepItemRowIds.has(id));
    }
    if (Array.isArray(existingDelIds)) {
      deletedRowIdsToDelete = existingDelIds
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepDelRowIds.has(id));
    }
  }

  // 4. Mark legacy blob row slim/migrated AFTER normalized children commit
  const markerOk = await queryCloudflareD1(
    'INSERT OR REPLACE INTO notifications (user_key, items, deleted_ids, updated_at) VALUES (?, ?, ?, ?);',
    [cleanKey, '[]', '{}', Date.now()]
  );
  if (markerOk === null) {
    return { ok: false };
  }

  // 5. Remove deleted/stale rows in bounded chunks
  const cleanupOps: Promise<any>[] = [];
  for (let i = 0; i < itemRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = itemRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    cleanupOps.push(queryCloudflareD1(`DELETE FROM notification_items WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  for (let i = 0; i < deletedRowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = deletedRowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    cleanupOps.push(queryCloudflareD1(`DELETE FROM deleted_notifications WHERE id IN (${ph});`, chunk).catch(() => {}));
  }
  if (cleanupOps.length > 0) await Promise.all(cleanupOps);

  return { ok: true };
}

/**
 * Deletes a user's notifications across normalized tables AND legacy table.
 */
export async function deleteD1NotificationsBucket(uKey: string, cleanLow?: string): Promise<void> {
  const low = String(cleanLow ?? uKey ?? '').trim().toLowerCase().replace(/^@+/, '');
  if (!uKey && !low) return;
  await Promise.all([
    queryCloudflareD1('DELETE FROM notification_items WHERE user_key = ? OR LOWER(user_key) = ?;', [uKey, low]).catch(() => {}),
    queryCloudflareD1('DELETE FROM deleted_notifications WHERE user_key = ? OR LOWER(user_key) = ?;', [uKey, low]).catch(() => {}),
    queryCloudflareD1('DELETE FROM notifications WHERE user_key = ? OR LOWER(user_key) = ?;', [uKey, low]).catch(() => {}),
  ]);
}

function mergeNotificationItemIntoMap(target: Map<string, any>, item: any): void {
  const id = String(item?.id || '').trim();
  if (!id) return;
  const existing = target.get(id);
  if (!existing) {
    target.set(id, item);
    return;
  }
  const prevMs = Math.max(toUnixMs(existing?.updatedAt, 0), toUnixMs(existing?.createdAt, 0));
  const incMs = Math.max(toUnixMs(item?.updatedAt, 0), toUnixMs(item?.createdAt, 0));
  if (incMs > prevMs) {
    target.set(id, item);
  } else if (incMs === prevMs && Boolean(item?.read) && !Boolean(existing?.read)) {
    target.set(id, { ...existing, ...item, read: true });
  }
}

/**
 * Loads normalized notification items + deleted IDs for the given user keys,
 * seamlessly merging any remaining legacy v1 `notifications` JSON rows.
 * Retries once per chunk and throws 503 if any D1 read fails (fail-closed).
 */
export async function loadD1NotificationsBuckets(
  userKeys: string[]
): Promise<Map<string, { items: any[]; deletedIds: Record<string, number>; hasLegacyData: boolean }>> {
  const cleanKeys = Array.from(
    new Set((userKeys || []).map((k) => String(k || '').trim().toLowerCase().replace(/^@+/, '')).filter(Boolean))
  );
  const result = new Map<string, { items: any[]; deletedIds: Record<string, number>; hasLegacyData: boolean }>();
  if (cleanKeys.length === 0) return result;

  const chunks: string[][] = [];
  for (let i = 0; i < cleanKeys.length; i += D1_IN_CHUNK_SIZE) {
    chunks.push(cleanKeys.slice(i, i + D1_IN_CHUNK_SIZE));
  }

  const fetchChunk = async (sql: string, chunk: string[], label: string): Promise<any[]> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      const res = await queryCloudflareD1(sql, chunk).catch(() => null);
      if (Array.isArray(res)) return res;
    }
    const err: any = new Error(`Cloudflare D1 failed to load ${label}`);
    err.statusCode = 503;
    err.retryable = true;
    err.safeClientMessage = 'تعذر تحميل الإشعارات حالياً، يرجى المحاولة مرة أخرى';
    throw err;
  };

  const [itemBatches, delBatches, legacyBatches] = await Promise.all([
    Promise.all(
      chunks.map((chunk) => {
        const ph = chunk.map(() => '?').join(', ');
        return fetchChunk(
          `SELECT user_key, raw_data FROM notification_items WHERE LOWER(user_key) IN (${ph});`,
          chunk,
          'notification_items'
        );
      })
    ),
    Promise.all(
      chunks.map((chunk) => {
        const ph = chunk.map(() => '?').join(', ');
        return fetchChunk(
          `SELECT user_key, notif_id, deleted_at FROM deleted_notifications WHERE LOWER(user_key) IN (${ph});`,
          chunk,
          'deleted_notifications'
        );
      })
    ),
    Promise.all(
      chunks.map((chunk) => {
        const ph = chunk.map(() => '?').join(', ');
        return fetchChunk(
          `SELECT user_key, items, deleted_ids FROM notifications WHERE LOWER(user_key) IN (${ph});`,
          chunk,
          'notifications'
        );
      })
    ),
  ]);

  const itemsMapByUser = new Map<string, Map<string, any>>();
  const delMapByUser = new Map<string, Record<string, number>>();
  const legacyDataUsers = new Set<string>();
  const touchUser = (uk: string) => {
    if (!itemsMapByUser.has(uk)) itemsMapByUser.set(uk, new Map<string, any>());
    if (!delMapByUser.has(uk)) delMapByUser.set(uk, {});
  };

  for (const rows of delBatches) {
    for (const r of rows) {
      const uk = String(r?.user_key || '').trim().toLowerCase().replace(/^@+/, '');
      const nid = String(r?.notif_id || '').trim();
      if (!uk || !nid) continue;
      touchUser(uk);
      const del = delMapByUser.get(uk)!;
      del[nid] = Math.max(Number(del[nid] ?? 0), Number(r?.deleted_at ?? 0));
    }
  }

  for (const rows of itemBatches) {
    for (const r of rows) {
      const uk = String(r?.user_key || '').trim().toLowerCase().replace(/^@+/, '');
      if (!uk || typeof r?.raw_data !== 'string' || !r.raw_data.trim()) continue;
      try {
        const parsed = JSON.parse(r.raw_data);
        if (parsed && typeof parsed === 'object' && parsed.id) {
          touchUser(uk);
          mergeNotificationItemIntoMap(itemsMapByUser.get(uk)!, parsed);
        }
      } catch {}
    }
  }

  // Merge any remaining legacy v1 JSON rows seamlessly
  for (const rows of legacyBatches) {
    for (const r of rows) {
      const uk = String(r?.user_key || '').trim().toLowerCase().replace(/^@+/, '');
      if (!uk) continue;
      let parsedItems: any[] = [];
      let parsedDel: Record<string, number> = {};
      try { parsedItems = r?.items ? JSON.parse(r.items) : []; } catch {}
      try { parsedDel = r?.deleted_ids ? JSON.parse(r.deleted_ids) : {}; } catch {}
      const hasLegacyItems = Array.isArray(parsedItems) && parsedItems.length > 0;
      const hasLegacyDel = parsedDel && typeof parsedDel === 'object' && Object.keys(parsedDel).length > 0;
      if (!hasLegacyItems && !hasLegacyDel) continue;
      legacyDataUsers.add(uk);
      touchUser(uk);
      const del = delMapByUser.get(uk)!;
      for (const [nid, ts] of Object.entries(parsedDel || {})) {
        const cleanId = String(nid || '').trim();
        if (!cleanId) continue;
        del[cleanId] = Math.max(Number(del[cleanId] ?? 0), Number(ts ?? 0));
      }
      const userItems = itemsMapByUser.get(uk)!;
      for (const it of Array.isArray(parsedItems) ? parsedItems : []) {
        if (it && typeof it === 'object' && it.id) {
          mergeNotificationItemIntoMap(userItems, it);
        }
      }
    }
  }

  for (const [uk, itemMap] of itemsMapByUser.entries()) {
    const del = delMapByUser.get(uk) || {};
    const filteredItems: any[] = [];
    for (const [nid, it] of itemMap.entries()) {
      if (!(nid in del)) filteredItems.push(it);
    }
    result.set(uk, { items: filteredItems, deletedIds: del, hasLegacyData: legacyDataUsers.has(uk) });
  }

  return result;
}

/**
 * True SQL pagination helper for normalized `notification_items`.
 */
export async function queryD1NotificationItemsPage(
  userKey: string,
  options: { limit?: number; offset?: number; unreadOnly?: boolean } = {}
): Promise<any[] | null> {
  const cleanKey = String(userKey || '').trim().toLowerCase().replace(/^@+/, '');
  if (!cleanKey) return [];
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const unreadClause = options.unreadOnly ? ' AND is_read = 0' : '';
  const rows = await queryCloudflareD1(
    `SELECT raw_data FROM notification_items WHERE LOWER(user_key) = ?${unreadClause} ORDER BY created_at DESC, notif_id DESC LIMIT ? OFFSET ?;`,
    [cleanKey, limit, offset]
  );
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => {
      try { return JSON.parse(r.raw_data); } catch { return null; }
    })
    .filter(Boolean);
}

// ============================================================================
// Normalized D1 User Sub-Accounts (`user_accounts`, replacing `*_accounts_list`)
// ============================================================================

const D1_USER_ACCOUNT_COLUMNS = [
  'id',
  'owner_ledger_key',
  'owner_user_id',
  'account_id',
  'username',
  'email',
  'label',
  'mode',
  'is_verified',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

const D1_USER_ACCOUNT_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_USER_ACCOUNT_COLUMNS.length)); // 7 (84 params)

function getSubAccountKeyId(acc: any): string {
  return String(acc?.id || acc?.accountId || acc?.userId || '').trim();
}

export function buildD1UserAccountRowParams(ownerLedgerKey: string, ownerUserId: string, acc: any): any[] {
  const now = Date.now();
  const accId = getSubAccountKeyId(acc);
  const rowId = makeD1ScopedRowId(ownerLedgerKey, accId);
  return [
    rowId,
    ownerLedgerKey,
    String(ownerUserId || ownerLedgerKey.replace(/_accounts_list$/i, '') || ''),
    accId,
    acc?.username ? String(acc.username) : null,
    acc?.email ? String(acc.email) : null,
    acc?.name || acc?.label ? String(acc.name || acc.label) : null,
    acc?.mode ? String(acc.mode) : null,
    acc?.emailVerified ? 1 : 0,
    JSON.stringify(acc),
    toUnixMs(acc?.createdAt, now),
    toUnixMs(acc?.updatedAt ?? acc?.createdAt, now),
  ];
}

export function computeUserAccountsDiffForD1(
  ownerLedgerKey: string,
  nextEntry: any,
  prevEntry: any | null
): { accountsToUpsert: any[]; accountRowIdsToDelete: string[] } {
  const nextAccounts: any[] = Array.isArray(nextEntry?.transactions)
    ? nextEntry.transactions.filter((a: any) => a && typeof a === 'object' && getSubAccountKeyId(a))
    : [];
  if (!prevEntry || typeof prevEntry !== 'object') {
    return { accountsToUpsert: nextAccounts, accountRowIdsToDelete: [] };
  }
  const prevById = new Map<string, string>();
  if (Array.isArray(prevEntry.transactions)) {
    for (const a of prevEntry.transactions) {
      const aid = getSubAccountKeyId(a);
      if (aid) prevById.set(aid, JSON.stringify(a));
    }
  }
  const nextIds = new Set<string>();
  const accountsToUpsert: any[] = [];
  for (const a of nextAccounts) {
    const aid = getSubAccountKeyId(a);
    nextIds.add(aid);
    if (prevById.get(aid) !== JSON.stringify(a)) {
      accountsToUpsert.push(a);
    }
  }
  const accountRowIdsToDelete: string[] = [];
  for (const oldId of prevById.keys()) {
    if (!nextIds.has(oldId)) {
      accountRowIdsToDelete.push(makeD1ScopedRowId(ownerLedgerKey, oldId));
    }
  }
  return { accountsToUpsert, accountRowIdsToDelete };
}

export async function upsertD1UserAccountsForLedger(
  ownerLedgerKey: string,
  entry: any,
  prevEntry: any | null
): Promise<{ ok: boolean; accountRowIdsToDelete: string[] }> {
  const ownerUserId = String(entry?.userId || ownerLedgerKey.replace(/_accounts_list$/i, '') || '');
  const diff = computeUserAccountsDiffForD1(ownerLedgerKey, entry, prevEntry);

  if (diff.accountsToUpsert.length > 0) {
    const colList = D1_USER_ACCOUNT_COLUMNS.join(', ');
    const rowPh = `(${D1_USER_ACCOUNT_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.accountsToUpsert.length; i += D1_USER_ACCOUNT_BATCH_ROWS) {
      const chunk = diff.accountsToUpsert.slice(i, i + D1_USER_ACCOUNT_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_accounts (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((a) => buildD1UserAccountRowParams(ownerLedgerKey, ownerUserId, a));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false, accountRowIdsToDelete: [] };
    }
  }

  let accountRowIdsToDelete = diff.accountRowIdsToDelete;
  if (!prevEntry) {
    const keepIds = new Set(
      (Array.isArray(entry?.transactions) ? entry.transactions : [])
        .map((a: any) => getSubAccountKeyId(a))
        .filter(Boolean)
        .map((id: string) => makeD1ScopedRowId(ownerLedgerKey, id))
    );
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1(
        'SELECT id FROM user_accounts WHERE owner_ledger_key = ?;',
        [ownerLedgerKey]
      );
    }
    if (Array.isArray(existingRows)) {
      accountRowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  return { ok: true, accountRowIdsToDelete };
}

export async function queryD1UserAccounts(ownerUserId: string): Promise<any[] | null> {
  const cleanOwner = String(ownerUserId || '').trim().toLowerCase();
  if (!cleanOwner) return [];
  const rows = await queryCloudflareD1(
    'SELECT raw_data FROM user_accounts WHERE LOWER(owner_user_id) = ? ORDER BY created_at ASC;',
    [cleanOwner]
  );
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => {
      try { return JSON.parse(r.raw_data); } catch { return null; }
    })
    .filter(Boolean);
}

/**
 * Directly deletes unverified sub-accounts older than the given Unix-ms cutoff from D1 `user_accounts`.
 * Returns true on success (including 0 deleted rows), or false if D1 returned an error.
 */
export async function deleteExpiredUnverifiedD1UserAccounts(cutoffMs: number): Promise<boolean> {
  const safeCutoff = Math.floor(Number(cutoffMs));
  if (!Number.isFinite(safeCutoff) || safeCutoff <= 0) return false;
  const res = await queryCloudflareD1(
    'DELETE FROM user_accounts WHERE is_verified = 0 AND created_at > 0 AND created_at < ?;',
    [safeCutoff]
  ).catch(() => null);
  return res !== null;
}

// ============================================================================
// Normalized D1 Friendships Table (`friendships`)
// ============================================================================

const D1_FRIENDSHIP_COLUMNS = [
  'id',
  'user_a_id',
  'user_b_id',
  'user_a_username',
  'user_b_username',
  'source_request_id',
  'created_at',
  'updated_at',
] as const;

const D1_FRIENDSHIP_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_FRIENDSHIP_COLUMNS.length)); // 11 (88 params)

export function makeD1FriendshipPair(
  senderId: string,
  targetId: string,
  senderUsername: string,
  targetUsername: string
): {
  id: string;
  userAId: string;
  userBId: string;
  userAUsername: string;
  userBUsername: string;
} | null {
  const sUser = String(senderUsername || '').trim().toLowerCase().replace(/^@+/, '');
  const tUser = String(targetUsername || '').trim().toLowerCase().replace(/^@+/, '');
  const sId = String(senderId || '').trim().toLowerCase() || sUser;
  const tId = String(targetId || '').trim().toLowerCase() || tUser;
  if (!sId || !tId || sId === tId) return null;
  const flip = sId > tId;
  const userAId = flip ? tId : sId;
  const userBId = flip ? sId : tId;
  const userAUsername = flip ? tUser : sUser;
  const userBUsername = flip ? sUser : tUser;
  return {
    id: `${userAId}::${userBId}`,
    userAId,
    userBId,
    userAUsername,
    userBUsername,
  };
}

export async function upsertD1FriendshipsFromRequests(requests: any[]): Promise<{ ok: boolean }> {
  const now = Date.now();
  const deduped = new Map<string, any[]>();
  for (const rec of requests || []) {
    if (!rec || String(rec.status || '').toUpperCase() !== 'ACCEPTED') continue;
    const pair = makeD1FriendshipPair(
      String(rec.senderId || ''),
      String(rec.targetUserId || ''),
      String(rec.senderUsername || ''),
      String(rec.targetUsername || '')
    );
    if (!pair) continue;
    const createdMs = toUnixMs(rec.acceptedAt ?? rec.updatedAt ?? rec.createdAt, now);
    deduped.set(pair.id, [
      pair.id,
      pair.userAId,
      pair.userBId,
      pair.userAUsername || null,
      pair.userBUsername || null,
      rec.id ? String(rec.id) : null,
      createdMs,
      now,
    ]);
  }
  const rows = Array.from(deduped.values());
  if (rows.length === 0) return { ok: true };

  const colList = D1_FRIENDSHIP_COLUMNS.join(', ');
  const rowPh = `(${D1_FRIENDSHIP_COLUMNS.map(() => '?').join(', ')})`;
  for (let i = 0; i < rows.length; i += D1_FRIENDSHIP_BATCH_ROWS) {
    const chunk = rows.slice(i, i + D1_FRIENDSHIP_BATCH_ROWS);
    const sql = `INSERT OR REPLACE INTO friendships (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
    const params = chunk.flat();
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      ok = (await queryCloudflareD1(sql, params)) !== null;
    }
    if (!ok) return { ok: false };
  }
  return { ok: true };
}

export async function deleteD1FriendshipByPair(
  actorId: string,
  peerId: string,
  actorUsername?: string,
  peerUsername?: string
): Promise<boolean> {
  const ops: Promise<any>[] = [];
  const aUid = String(actorId || '').trim().toLowerCase();
  const pUid = String(peerId || '').trim().toLowerCase();
  const aUser = String(actorUsername || '').trim().toLowerCase().replace(/^@+/, '');
  const pUser = String(peerUsername || '').trim().toLowerCase().replace(/^@+/, '');
  const pair = makeD1FriendshipPair(aUid, pUid, aUser, pUser);
  if (pair) {
    ops.push(queryCloudflareD1('DELETE FROM friendships WHERE id = ?;', [pair.id]));
  }
  if (aUid && pUid) {
    ops.push(
      queryCloudflareD1(
        'DELETE FROM friendships WHERE (LOWER(user_a_id) = ? AND LOWER(user_b_id) = ?) OR (LOWER(user_a_id) = ? AND LOWER(user_b_id) = ?);',
        [aUid, pUid, pUid, aUid]
      )
    );
  }
  if (aUser && pUser) {
    ops.push(
      queryCloudflareD1(
        'DELETE FROM friendships WHERE (LOWER(user_a_username) = ? AND LOWER(user_b_username) = ?) OR (LOWER(user_a_username) = ? AND LOWER(user_b_username) = ?);',
        [aUser, pUser, pUser, aUser]
      )
    );
  }
  if (ops.length === 0) return true;
  const results = await Promise.all(ops);
  return results.every((r) => r !== null);
}

export async function deleteD1FriendshipsByRequestIds(requestIds: string[]): Promise<void> {
  const cleanIds = Array.from(new Set((requestIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return;
  const ops: Promise<any>[] = [];
  for (let i = 0; i < cleanIds.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = cleanIds.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(queryCloudflareD1(`DELETE FROM friendships WHERE source_request_id IN (${ph});`, chunk).catch(() => {}));
  }
  await Promise.all(ops);
}

export async function deleteD1FriendshipsByUserKeys(userKeys: string[]): Promise<void> {
  const cleanKeys = Array.from(
    new Set((userKeys || []).map((k) => String(k || '').trim().toLowerCase().replace(/^@+/, '')).filter(Boolean))
  );
  if (cleanKeys.length === 0) return;
  const ops: Promise<any>[] = [];
  // 22 keys × 4 IN clauses = 88 params (under D1's 100-param limit)
  for (let i = 0; i < cleanKeys.length; i += 22) {
    const chunk = cleanKeys.slice(i, i + 22);
    const ph = chunk.map(() => '?').join(', ');
    ops.push(
      queryCloudflareD1(
        `DELETE FROM friendships WHERE LOWER(user_a_id) IN (${ph}) OR LOWER(user_b_id) IN (${ph}) OR LOWER(user_a_username) IN (${ph}) OR LOWER(user_b_username) IN (${ph});`,
        [...chunk, ...chunk, ...chunk, ...chunk]
      ).catch(() => {})
    );
  }
  await Promise.all(ops);
}

export async function queryD1FriendshipsPage(
  userKey: string,
  options: { limit?: number; offset?: number } = {}
): Promise<any[] | null> {
  const cleanKey = String(userKey || '').trim().toLowerCase().replace(/^@+/, '');
  if (!cleanKey) return [];
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const rows = await queryCloudflareD1(
    'SELECT id, user_a_id, user_b_id, user_a_username, user_b_username, source_request_id, created_at, updated_at FROM friendships WHERE LOWER(user_a_id) = ? OR LOWER(user_b_id) = ? OR LOWER(user_a_username) = ? OR LOWER(user_b_username) = ? ORDER BY created_at DESC LIMIT ? OFFSET ?;',
    [cleanKey, cleanKey, cleanKey, cleanKey, limit, offset]
  );
  if (!Array.isArray(rows)) return null;
  return rows;
}

// ============================================================================
// Phase 3 Normalized D1 Tables:
//   ledger_tombstones, idempotency_keys, user_sessions, user_backup_codes, revoked_users
// ============================================================================

export type D1TombstoneType = 'TX' | 'CONTACT' | 'UNFRIENDED_PEER';

export const MAX_D1_LEDGER_TOMBSTONE_IDS = 5000;
export const MAX_D1_UNFRIENDED_PEERS = 1000;

export function getD1TombstoneCapForType(tombstoneType: D1TombstoneType): number {
  return tombstoneType === 'UNFRIENDED_PEER' ? MAX_D1_UNFRIENDED_PEERS : MAX_D1_LEDGER_TOMBSTONE_IDS;
}

const D1_TOMBSTONE_COLUMNS = ['id', 'ledger_key', 'tombstone_type', 'target_id', 'created_at'] as const;
const D1_TOMBSTONE_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_TOMBSTONE_COLUMNS.length)); // 18 (90 params)

export function makeD1TombstoneRowId(ledgerKey: string, tombstoneType: D1TombstoneType, targetId: string): string {
  return `${ledgerKey}::${tombstoneType}::${targetId}`;
}

function collectLedgerTombstoneSet(entry: any): Map<string, { type: D1TombstoneType; targetId: string }> {
  const map = new Map<string, { type: D1TombstoneType; targetId: string }>();
  const addList = (arr: any, type: D1TombstoneType) => {
    if (!Array.isArray(arr)) return;
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const raw of arr) {
      const tid = String(raw || '').trim();
      if (!tid || seen.has(tid)) continue;
      seen.add(tid);
      deduped.push(tid);
    }
    const cap = getD1TombstoneCapForType(type);
    const capped = deduped.length > cap ? deduped.slice(-cap) : deduped;
    for (const tid of capped) {
      map.set(`${type}::${tid}`, { type, targetId: tid });
    }
  };
  addList(entry?.deletedTransactionIds, 'TX');
  addList(entry?.deletedContactIds, 'CONTACT');
  addList(entry?.unfriendedPeers, 'UNFRIENDED_PEER');
  return map;
}

export function computeLedgerTombstonesDiffForD1(
  ledgerKey: string,
  nextEntry: any,
  prevEntry: any | null
): {
  tombstonesToUpsert: Array<{ type: D1TombstoneType; targetId: string }>;
  tombstoneRowIdsToDelete: string[];
} {
  const nextMap = collectLedgerTombstoneSet(nextEntry);
  if (!prevEntry || typeof prevEntry !== 'object') {
    return {
      tombstonesToUpsert: Array.from(nextMap.values()),
      tombstoneRowIdsToDelete: [],
    };
  }
  const prevMap = collectLedgerTombstoneSet(prevEntry);
  const tombstonesToUpsert: Array<{ type: D1TombstoneType; targetId: string }> = [];
  for (const [k, v] of nextMap.entries()) {
    if (!prevMap.has(k)) tombstonesToUpsert.push(v);
  }
  const tombstoneRowIdsToDelete: string[] = [];
  for (const [k, v] of prevMap.entries()) {
    if (!nextMap.has(k)) {
      tombstoneRowIdsToDelete.push(makeD1TombstoneRowId(ledgerKey, v.type, v.targetId));
    }
  }
  return { tombstonesToUpsert, tombstoneRowIdsToDelete };
}

export async function upsertD1LedgerTombstones(
  ledgerKey: string,
  entry: any,
  prevEntry: any | null
): Promise<{ ok: boolean; tombstoneRowIdsToDelete: string[] }> {
  const diff = computeLedgerTombstonesDiffForD1(ledgerKey, entry, prevEntry);
  if (diff.tombstonesToUpsert.length > 0) {
    const now = Date.now();
    const colList = D1_TOMBSTONE_COLUMNS.join(', ');
    const rowPh = `(${D1_TOMBSTONE_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < diff.tombstonesToUpsert.length; i += D1_TOMBSTONE_BATCH_ROWS) {
      const chunk = diff.tombstonesToUpsert.slice(i, i + D1_TOMBSTONE_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO ledger_tombstones (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((t) => [
        makeD1TombstoneRowId(ledgerKey, t.type, t.targetId),
        ledgerKey,
        t.type,
        t.targetId,
        now,
      ]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false, tombstoneRowIdsToDelete: [] };
    }
  }

  let tombstoneRowIdsToDelete = diff.tombstoneRowIdsToDelete;
  if (!prevEntry) {
    const keepIds = new Set(
      Array.from(collectLedgerTombstoneSet(entry).values()).map((t) =>
        makeD1TombstoneRowId(ledgerKey, t.type, t.targetId)
      )
    );
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM ledger_tombstones WHERE ledger_key = ?;', [ledgerKey]);
    }
    if (Array.isArray(existingRows)) {
      tombstoneRowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  if (Array.isArray(entry?.deletedTransactionIds) && entry.deletedTransactionIds.length >= MAX_D1_LEDGER_TOMBSTONE_IDS) {
    await queryCloudflareD1(
      'DELETE FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? AND id NOT IN (SELECT id FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? ORDER BY created_at DESC, id DESC LIMIT ?);',
      [ledgerKey, 'TX', ledgerKey, 'TX', MAX_D1_LEDGER_TOMBSTONE_IDS]
    ).catch(() => {});
  }
  if (Array.isArray(entry?.deletedContactIds) && entry.deletedContactIds.length >= MAX_D1_LEDGER_TOMBSTONE_IDS) {
    await queryCloudflareD1(
      'DELETE FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? AND id NOT IN (SELECT id FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? ORDER BY created_at DESC, id DESC LIMIT ?);',
      [ledgerKey, 'CONTACT', ledgerKey, 'CONTACT', MAX_D1_LEDGER_TOMBSTONE_IDS]
    ).catch(() => {});
  }
  if (Array.isArray(entry?.unfriendedPeers) && entry.unfriendedPeers.length >= MAX_D1_UNFRIENDED_PEERS) {
    await queryCloudflareD1(
      'DELETE FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? AND id NOT IN (SELECT id FROM ledger_tombstones WHERE ledger_key = ? AND tombstone_type = ? ORDER BY created_at DESC, id DESC LIMIT ?);',
      [ledgerKey, 'UNFRIENDED_PEER', ledgerKey, 'UNFRIENDED_PEER', MAX_D1_UNFRIENDED_PEERS]
    ).catch(() => {});
  }

  return { ok: true, tombstoneRowIdsToDelete };
}

// --- idempotency_keys ---

export async function saveD1IdempotencyEntry(
  idempKey: string,
  statusCode: number,
  responseBody: any,
  ttlMs: number = 24 * 60 * 60 * 1000
): Promise<boolean> {
  const cleanKey = String(idempKey || '').trim();
  if (!cleanKey) return false;
  const now = Date.now();
  const expiresAt = now + Math.max(1000, Math.floor(ttlMs));
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO idempotency_keys (idemp_key, status_code, response_body, created_at, expires_at) VALUES (?, ?, ?, ?, ?);',
    [cleanKey, Number(statusCode || 200), JSON.stringify(responseBody ?? null), now, expiresAt]
  ).catch(() => null);
  return res !== null;
}

export async function getD1IdempotencyEntry(
  idempKey: string
): Promise<{ status: number; body: any; createdAt: number; expiresAt: number } | null> {
  const cleanKey = String(idempKey || '').trim();
  if (!cleanKey) return null;
  const now = Date.now();
  const rows = await queryCloudflareD1(
    'SELECT status_code, response_body, created_at, expires_at FROM idempotency_keys WHERE idemp_key = ? AND expires_at > ? LIMIT 1;',
    [cleanKey, now]
  ).catch(() => null);
  if (!Array.isArray(rows) || !rows[0]) return null;
  try {
    return {
      status: Number(rows[0].status_code || 200),
      body: JSON.parse(String(rows[0].response_body || 'null')),
      createdAt: Number(rows[0].created_at || now),
      expiresAt: Number(rows[0].expires_at || now),
    };
  } catch {
    return null;
  }
}

export async function pruneD1ExpiredIdempotencyEntries(nowMs: number = Date.now()): Promise<void> {
  await queryCloudflareD1('DELETE FROM idempotency_keys WHERE expires_at <= ?;', [Math.floor(nowMs)]).catch(() => {});
}

const D1_IDEMP_COLUMNS = ['idemp_key', 'status_code', 'response_body', 'created_at', 'expires_at'] as const;
const D1_IDEMP_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_IDEMP_COLUMNS.length)); // 18 (90 params)

export async function syncD1ProcessedIdempotencyOps(
  ops: Array<{ key: string; status?: number; body: any; at?: string }>,
  ttlMs: number = 24 * 60 * 60 * 1000
): Promise<{ ok: boolean; written: number }> {
  if (!Array.isArray(ops) || ops.length === 0) return { ok: true, written: 0 };
  const now = Date.now();
  const safeTtl = Math.max(1000, Math.floor(ttlMs));
  const deduped = new Map<string, { status: number; body: any; createdAt: number; expiresAt: number }>();
  for (const op of ops) {
    const cleanKey = String(op?.key || '').trim();
    if (!cleanKey || op?.body === undefined) continue;
    const createdAt = toUnixMs(op?.at, now);
    const expiresAt = createdAt + safeTtl;
    if (expiresAt <= now) continue;
    deduped.set(cleanKey, {
      status: typeof op?.status === 'number' && Number.isFinite(op.status) ? op.status : 200,
      body: op.body,
      createdAt,
      expiresAt,
    });
  }
  const rows = Array.from(deduped.entries());
  if (rows.length === 0) return { ok: true, written: 0 };

  const colList = D1_IDEMP_COLUMNS.join(', ');
  const rowPh = `(${D1_IDEMP_COLUMNS.map(() => '?').join(', ')})`;
  let written = 0;
  for (let i = 0; i < rows.length; i += D1_IDEMP_BATCH_ROWS) {
    const chunk = rows.slice(i, i + D1_IDEMP_BATCH_ROWS);
    const sql = `INSERT OR REPLACE INTO idempotency_keys (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
    const params = chunk.flatMap(([k, v]) => [k, v.status, JSON.stringify(v.body ?? null), v.createdAt, v.expiresAt]);
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      ok = (await queryCloudflareD1(sql, params)) !== null;
    }
    if (!ok) return { ok: false, written };
    written += chunk.length;
  }
  return { ok: true, written };
}

// --- user_sessions ---

const D1_SESSION_COLUMNS = [
  'id',
  'user_id',
  'session_id',
  'device_id',
  'token_hash',
  'ip',
  'user_agent',
  'created_at',
  'last_active_at',
] as const;
const D1_SESSION_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_SESSION_COLUMNS.length)); // 10 (90 params)

export function makeD1UserSessionRowId(userId: string, sessionId: string): string {
  return `${String(userId || '').trim().toLowerCase()}::${String(sessionId || '').trim()}`;
}

export function buildD1UserSessionParams(userId: string, s: any): any[] {
  const cleanUid = String(userId || '').trim().toLowerCase();
  const sid = String(s?.sessionId || '').trim();
  const now = Date.now();
  return [
    makeD1UserSessionRowId(cleanUid, sid),
    cleanUid,
    sid,
    s?.deviceId ? String(s.deviceId).slice(0, 64) : null,
    s?.tokenHash ? String(s.tokenHash) : null,
    s?.ip ? String(s.ip) : null,
    s?.userAgent ? String(s.userAgent).slice(0, 120) : null,
    toUnixMs(s?.createdAt, now),
    toUnixMs(s?.lastActiveAt ?? s?.createdAt, now),
  ];
}

export async function syncD1UserSessions(
  userId: string,
  nextSessions: any[],
  prevSessions: any[] | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextArr = (Array.isArray(nextSessions) ? nextSessions : []).filter((s) => s && String(s.sessionId || '').trim());
  const prevBySid = new Map<string, string>();
  if (Array.isArray(prevSessions)) {
    for (const s of prevSessions) {
      const sid = String(s?.sessionId || '').trim();
      if (sid) prevBySid.set(sid, JSON.stringify(s));
    }
  }
  const toUpsert = prevSessions
    ? nextArr.filter((s) => prevBySid.get(String(s.sessionId).trim()) !== JSON.stringify(s))
    : nextArr;

  const nextSids = new Set(nextArr.map((s) => String(s.sessionId).trim()));
  let rowIdsToDelete: string[] = prevSessions
    ? Array.from(prevBySid.keys())
        .filter((sid) => !nextSids.has(sid))
        .map((sid) => makeD1UserSessionRowId(cleanUid, sid))
    : [];

  if (toUpsert.length > 0) {
    const colList = D1_SESSION_COLUMNS.join(', ');
    const rowPh = `(${D1_SESSION_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_SESSION_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_SESSION_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_sessions (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((s) => buildD1UserSessionParams(cleanUid, s));
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!prevSessions) {
    const keepIds = new Set(Array.from(nextSids).map((sid) => makeD1UserSessionRowId(cleanUid, sid)));
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_sessions WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_sessions WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserSessionById(userId: string, sessionId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  const cleanSid = String(sessionId || '').trim();
  if (!cleanUid || !cleanSid) return false;
  const res = await queryCloudflareD1(
    'DELETE FROM user_sessions WHERE LOWER(user_id) = ? AND session_id = ?;',
    [cleanUid, cleanSid]
  ).catch(() => null);
  return res !== null;
}

export async function deleteD1UserSessions(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_sessions WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserSessions(userId: string): Promise<any[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const rows = await queryCloudflareD1(
    'SELECT session_id, device_id, token_hash, ip, user_agent, created_at, last_active_at FROM user_sessions WHERE LOWER(user_id) = ? ORDER BY created_at ASC;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.map((r: any) => ({
    sessionId: String(r.session_id || ''),
    deviceId: r.device_id ? String(r.device_id) : undefined,
    tokenHash: r.token_hash ? String(r.token_hash) : undefined,
    ip: r.ip ? String(r.ip) : undefined,
    userAgent: r.user_agent ? String(r.user_agent) : undefined,
    createdAt: Number(r.created_at || 0),
    lastActiveAt: Number(r.last_active_at || r.created_at || 0),
  }));
}

// --- user_backup_codes ---

const D1_BACKUP_CODE_COLUMNS = ['id', 'user_id', 'code_hash', 'created_at'] as const;
const D1_BACKUP_CODE_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_BACKUP_CODE_COLUMNS.length)); // 22 (88 params)

export function makeD1BackupCodeRowId(userId: string, codeHash: string): string {
  const digest = crypto.createHash('sha256').update(String(codeHash || '')).digest('hex').slice(0, 32);
  return `${String(userId || '').trim().toLowerCase()}::${digest}`;
}

export async function syncD1UserBackupCodes(
  userId: string,
  nextHashedCodes: string[],
  prevHashedCodes: string[] | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextArr = Array.from(
    new Set((Array.isArray(nextHashedCodes) ? nextHashedCodes : []).filter((c) => typeof c === 'string' && c.trim()))
  );
  const prevSet = new Set(
    Array.isArray(prevHashedCodes) ? prevHashedCodes.filter((c) => typeof c === 'string' && c.trim()) : []
  );
  const nextSet = new Set(nextArr);
  const toUpsert = prevHashedCodes ? nextArr.filter((c) => !prevSet.has(c)) : nextArr;
  let rowIdsToDelete = prevHashedCodes
    ? Array.from(prevSet)
        .filter((c) => !nextSet.has(c))
        .map((c) => makeD1BackupCodeRowId(cleanUid, c))
    : [];

  if (toUpsert.length > 0) {
    const now = Date.now();
    const colList = D1_BACKUP_CODE_COLUMNS.join(', ');
    const rowPh = `(${D1_BACKUP_CODE_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_BACKUP_CODE_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_BACKUP_CODE_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_backup_codes (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((hash) => [makeD1BackupCodeRowId(cleanUid, hash), cleanUid, hash, now]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!prevHashedCodes) {
    const keepIds = new Set(nextArr.map((c) => makeD1BackupCodeRowId(cleanUid, c)));
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_backup_codes WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_backup_codes WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserBackupCodes(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_backup_codes WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserBackupCodes(userId: string): Promise<string[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const rows = await queryCloudflareD1(
    'SELECT code_hash FROM user_backup_codes WHERE LOWER(user_id) = ? ORDER BY created_at ASC;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.map((r: any) => String(r?.code_hash || '')).filter(Boolean);
}

// --- user_devices ---

const D1_USER_DEVICE_COLUMNS = [
  'id',
  'user_id',
  'device_signature',
  'device_id',
  'ip',
  'browser_family',
  'is_origin_device',
  'first_seen_at',
  'last_seen_at',
  'is_known',
] as const;
const D1_USER_DEVICE_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_USER_DEVICE_COLUMNS.length)); // 9 (90 params)

export function makeD1UserDeviceRowId(userId: string, deviceSignature: string): string {
  const digest = crypto.createHash('sha256').update(String(deviceSignature || '')).digest('hex').slice(0, 32);
  return `${String(userId || '').trim().toLowerCase()}::${digest}`;
}

function collectNormalizedUserDevices(
  knownDevices: string[] | undefined,
  deviceTrustRecords: Record<string, any> | undefined
): Array<{
  deviceSignature: string;
  deviceId: string | null;
  ip: string | null;
  browserFamily: string | null;
  isOriginDevice: number;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  isKnown: number;
}> {
  const knownSet = new Set(
    (Array.isArray(knownDevices) ? knownDevices : []).map((d) => String(d || '').trim()).filter(Boolean)
  );
  const trustMap = deviceTrustRecords && typeof deviceTrustRecords === 'object' ? deviceTrustRecords : {};
  const allSigs = new Set<string>([...knownSet, ...Object.keys(trustMap).map((k) => String(k || '').trim()).filter(Boolean)]);
  const out: Array<{
    deviceSignature: string;
    deviceId: string | null;
    ip: string | null;
    browserFamily: string | null;
    isOriginDevice: number;
    firstSeenAt: number | null;
    lastSeenAt: number | null;
    isKnown: number;
  }> = [];
  for (const sig of allSigs) {
    const rec = trustMap[sig] && typeof trustMap[sig] === 'object' ? trustMap[sig] : null;
    out.push({
      deviceSignature: sig,
      deviceId: rec?.deviceId ? String(rec.deviceId).slice(0, 128) : null,
      ip: rec?.ip ? String(rec.ip).slice(0, 128) : null,
      browserFamily: rec?.browserFamily ? String(rec.browserFamily).slice(0, 64) : null,
      isOriginDevice: rec?.isOriginDevice ? 1 : 0,
      firstSeenAt: rec?.firstSeenAt ? toUnixMs(rec.firstSeenAt, 0) : null,
      lastSeenAt: rec?.lastSeenAt ? toUnixMs(rec.lastSeenAt, 0) : null,
      isKnown: knownSet.has(sig) ? 1 : 0,
    });
  }
  return out;
}

export async function syncD1UserDevices(
  userId: string,
  nextKnownDevices: string[] | undefined,
  nextTrustRecords: Record<string, any> | undefined,
  prevKnownDevices: string[] | null,
  prevTrustRecords: Record<string, any> | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextList = collectNormalizedUserDevices(nextKnownDevices, nextTrustRecords);
  const hasPrev = prevKnownDevices !== null || prevTrustRecords !== null;
  const prevBySig = new Map<string, string>();
  if (hasPrev) {
    for (const d of collectNormalizedUserDevices(prevKnownDevices || undefined, prevTrustRecords || undefined)) {
      prevBySig.set(d.deviceSignature, JSON.stringify(d));
    }
  }
  const toUpsert = hasPrev ? nextList.filter((d) => prevBySig.get(d.deviceSignature) !== JSON.stringify(d)) : nextList;
  const nextSigs = new Set(nextList.map((d) => d.deviceSignature));
  let rowIdsToDelete: string[] = hasPrev
    ? Array.from(prevBySig.keys())
        .filter((sig) => !nextSigs.has(sig))
        .map((sig) => makeD1UserDeviceRowId(cleanUid, sig))
    : [];

  if (toUpsert.length > 0) {
    const colList = D1_USER_DEVICE_COLUMNS.join(', ');
    const rowPh = `(${D1_USER_DEVICE_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_USER_DEVICE_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_USER_DEVICE_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_devices (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((d) => [
        makeD1UserDeviceRowId(cleanUid, d.deviceSignature),
        cleanUid,
        d.deviceSignature,
        d.deviceId,
        d.ip,
        d.browserFamily,
        d.isOriginDevice,
        d.firstSeenAt,
        d.lastSeenAt,
        d.isKnown,
      ]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!hasPrev) {
    const keepIds = new Set(nextList.map((d) => makeD1UserDeviceRowId(cleanUid, d.deviceSignature)));
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_devices WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_devices WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserDevices(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_devices WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserDevices(
  userId: string
): Promise<{ knownDevices: string[]; deviceTrustRecords: Record<string, any> } | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { knownDevices: [], deviceTrustRecords: {} };
  const rows = await queryCloudflareD1(
    'SELECT device_signature, device_id, ip, browser_family, is_origin_device, first_seen_at, last_seen_at, is_known FROM user_devices WHERE LOWER(user_id) = ?;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  const knownDevices: string[] = [];
  const deviceTrustRecords: Record<string, any> = {};
  for (const r of rows) {
    const sig = String(r?.device_signature || '').trim();
    if (!sig) continue;
    if (Number(r?.is_known ?? 1) !== 0) {
      knownDevices.push(sig);
    }
    if (r?.first_seen_at !== null && r?.first_seen_at !== undefined) {
      deviceTrustRecords[sig] = {
        firstSeenAt: Number(r.first_seen_at || 0),
        lastSeenAt: Number(r.last_seen_at || r.first_seen_at || 0),
        ip: String(r.ip || ''),
        deviceId: String(r.device_id || ''),
        ...(r.browser_family ? { browserFamily: String(r.browser_family) } : {}),
        ...(Number(r.is_origin_device || 0) !== 0 ? { isOriginDevice: true } : {}),
      };
    }
  }
  return { knownDevices, deviceTrustRecords };
}

// --- user_security_events ---

const D1_SEC_EVENT_COLUMNS = [
  'id',
  'user_id',
  'event_type',
  'timestamp',
  'device_signature',
  'browser_key',
  'ip',
  'device_id',
  'method',
  'is_new_device_or_ip',
] as const;
const D1_SEC_EVENT_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_SEC_EVENT_COLUMNS.length)); // 9 (90 params)

export function makeD1UserSecurityEventRowId(userId: string, ev: any): string {
  const key = `${ev?.timestamp || 0}|${ev?.deviceSignature || ''}|${ev?.deviceId || ''}|${ev?.ip || ''}|${ev?.method || ''}`;
  const digest = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  return `${String(userId || '').trim().toLowerCase()}::PASSWORD_CHANGE::${digest}`;
}

export async function syncD1UserSecurityEvents(
  userId: string,
  nextEvents: any[] | undefined,
  prevEvents: any[] | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextArr = (Array.isArray(nextEvents) ? nextEvents : []).filter((e) => e && typeof e === 'object');
  const prevById = new Map<string, string>();
  if (Array.isArray(prevEvents)) {
    for (const e of prevEvents) {
      if (!e || typeof e !== 'object') continue;
      prevById.set(makeD1UserSecurityEventRowId(cleanUid, e), JSON.stringify(e));
    }
  }
  const nextById = new Map<string, any>();
  for (const e of nextArr) {
    nextById.set(makeD1UserSecurityEventRowId(cleanUid, e), e);
  }
  const toUpsert = prevEvents
    ? Array.from(nextById.entries()).filter(([id, e]) => prevById.get(id) !== JSON.stringify(e))
    : Array.from(nextById.entries());
  let rowIdsToDelete = prevEvents
    ? Array.from(prevById.keys()).filter((id) => !nextById.has(id))
    : [];

  if (toUpsert.length > 0) {
    const now = Date.now();
    const colList = D1_SEC_EVENT_COLUMNS.join(', ');
    const rowPh = `(${D1_SEC_EVENT_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_SEC_EVENT_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_SEC_EVENT_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_security_events (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap(([rowId, e]) => [
        rowId,
        cleanUid,
        'PASSWORD_CHANGE',
        toUnixMs(e?.timestamp, now),
        e?.deviceSignature ? String(e.deviceSignature).slice(0, 256) : null,
        e?.browserKey ? String(e.browserKey).slice(0, 128) : null,
        e?.ip ? String(e.ip).slice(0, 128) : null,
        e?.deviceId ? String(e.deviceId).slice(0, 128) : null,
        e?.method ? String(e.method).slice(0, 32) : null,
        e?.isNewDeviceOrIp ? 1 : 0,
      ]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!prevEvents) {
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_security_events WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !nextById.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_security_events WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserSecurityEvents(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_security_events WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserSecurityEvents(userId: string): Promise<any[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const rows = await queryCloudflareD1(
    'SELECT timestamp, device_signature, browser_key, ip, device_id, method, is_new_device_or_ip FROM user_security_events WHERE LOWER(user_id) = ? ORDER BY timestamp ASC;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.map((r: any) => ({
    timestamp: Number(r.timestamp || 0),
    deviceSignature: String(r.device_signature || ''),
    ...(r.browser_key ? { browserKey: String(r.browser_key) } : {}),
    ip: String(r.ip || ''),
    deviceId: String(r.device_id || ''),
    method: r.method === 'OTP' ? 'OTP' : 'DIRECT',
    isNewDeviceOrIp: Number(r.is_new_device_or_ip || 0) !== 0,
  }));
}

// --- user_password_history ---

const D1_PW_HIST_COLUMNS = ['id', 'user_id', 'password_hash', 'created_at'] as const;
const D1_PW_HIST_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_PW_HIST_COLUMNS.length)); // 22 (88 params)

export function makeD1PasswordHistoryRowId(userId: string, passwordHash: string): string {
  const digest = crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 32);
  return `${String(userId || '').trim().toLowerCase()}::${digest}`;
}

export async function syncD1UserPasswordHistory(
  userId: string,
  nextHistory: string[] | undefined,
  prevHistory: string[] | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextArr = Array.from(
    new Set((Array.isArray(nextHistory) ? nextHistory : []).filter((h) => typeof h === 'string' && h.trim()))
  );
  const prevSet = new Set(
    Array.isArray(prevHistory) ? prevHistory.filter((h) => typeof h === 'string' && h.trim()) : []
  );
  const nextSet = new Set(nextArr);
  const toUpsert = prevHistory ? nextArr.filter((h) => !prevSet.has(h)) : nextArr;
  let rowIdsToDelete = prevHistory
    ? Array.from(prevSet)
        .filter((h) => !nextSet.has(h))
        .map((h) => makeD1PasswordHistoryRowId(cleanUid, h))
    : [];

  if (toUpsert.length > 0) {
    const baseNow = Date.now();
    const colList = D1_PW_HIST_COLUMNS.join(', ');
    const rowPh = `(${D1_PW_HIST_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_PW_HIST_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_PW_HIST_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_password_history (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((hash, idx) => [
        makeD1PasswordHistoryRowId(cleanUid, hash),
        cleanUid,
        hash,
        baseNow + i + idx,
      ]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!prevHistory) {
    const keepIds = new Set(nextArr.map((h) => makeD1PasswordHistoryRowId(cleanUid, h)));
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_password_history WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_password_history WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserPasswordHistory(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_password_history WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserPasswordHistory(userId: string): Promise<string[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const rows = await queryCloudflareD1(
    'SELECT password_hash FROM user_password_history WHERE LOWER(user_id) = ? ORDER BY created_at ASC;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.map((r: any) => String(r?.password_hash || '')).filter(Boolean);
}

// --- user_previous_emails ---

const D1_PREV_EMAIL_COLUMNS = ['id', 'user_id', 'email', 'created_at'] as const;
const D1_PREV_EMAIL_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_PREV_EMAIL_COLUMNS.length)); // 22 (88 params)

export function makeD1PreviousEmailRowId(userId: string, email: string): string {
  const digest = crypto.createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex').slice(0, 32);
  return `${String(userId || '').trim().toLowerCase()}::${digest}`;
}

export async function syncD1UserPreviousEmails(
  userId: string,
  nextEmails: string[] | undefined,
  prevEmails: string[] | null
): Promise<{ ok: boolean }> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return { ok: true };
  const nextArr = Array.from(
    new Set((Array.isArray(nextEmails) ? nextEmails : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))
  );
  const prevSet = new Set(
    Array.isArray(prevEmails) ? prevEmails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean) : []
  );
  const nextSet = new Set(nextArr);
  const toUpsert = prevEmails ? nextArr.filter((e) => !prevSet.has(e)) : nextArr;
  let rowIdsToDelete = prevEmails
    ? Array.from(prevSet)
        .filter((e) => !nextSet.has(e))
        .map((e) => makeD1PreviousEmailRowId(cleanUid, e))
    : [];

  if (toUpsert.length > 0) {
    const baseNow = Date.now();
    const colList = D1_PREV_EMAIL_COLUMNS.join(', ');
    const rowPh = `(${D1_PREV_EMAIL_COLUMNS.map(() => '?').join(', ')})`;
    for (let i = 0; i < toUpsert.length; i += D1_PREV_EMAIL_BATCH_ROWS) {
      const chunk = toUpsert.slice(i, i + D1_PREV_EMAIL_BATCH_ROWS);
      const sql = `INSERT OR REPLACE INTO user_previous_emails (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
      const params = chunk.flatMap((email, idx) => [
        makeD1PreviousEmailRowId(cleanUid, email),
        cleanUid,
        email,
        baseNow + i + idx,
      ]);
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
        ok = (await queryCloudflareD1(sql, params)) !== null;
      }
      if (!ok) return { ok: false };
    }
  }

  if (!prevEmails) {
    const keepIds = new Set(nextArr.map((e) => makeD1PreviousEmailRowId(cleanUid, e)));
    let existingRows: any[] | null = null;
    for (let attempt = 0; attempt < 2 && !Array.isArray(existingRows); attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      existingRows = await queryCloudflareD1('SELECT id FROM user_previous_emails WHERE LOWER(user_id) = ?;', [cleanUid]);
    }
    if (Array.isArray(existingRows)) {
      rowIdsToDelete = existingRows
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepIds.has(id));
    }
  }

  for (let i = 0; i < rowIdsToDelete.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = rowIdsToDelete.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    await queryCloudflareD1(`DELETE FROM user_previous_emails WHERE id IN (${ph});`, chunk).catch(() => {});
  }
  return { ok: true };
}

export async function deleteD1UserPreviousEmails(userId: string): Promise<boolean> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return true;
  const res = await queryCloudflareD1('DELETE FROM user_previous_emails WHERE LOWER(user_id) = ?;', [cleanUid]).catch(() => null);
  return res !== null;
}

export async function loadD1UserPreviousEmails(userId: string): Promise<string[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const rows = await queryCloudflareD1(
    'SELECT email FROM user_previous_emails WHERE LOWER(user_id) = ? ORDER BY created_at ASC;',
    [cleanUid]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.map((r: any) => String(r?.email || '').trim().toLowerCase()).filter(Boolean);
}

export const D1_USER_STORAGE_VERSION = 3;

export function buildD1UserRawDataPayload(user: any): any {
  const {
    activeSessions: _as,
    twoFactorBackupCodes: _bc,
    knownDevices: _kd,
    deviceTrustRecords: _dt,
    passwordChangeEvents: _pe,
    passwordHistory: _ph,
    previousEmails: _pm,
    ...rest
  } = user || {};
  return {
    ...rest,
    d1StorageVersion: D1_USER_STORAGE_VERSION,
  };
}

export async function hydrateD1UserFromChildren<T extends Record<string, any>>(user: T): Promise<T> {
  if (!user || !user.id) return user;
  const cleanUid = String(user.id).trim().toLowerCase();
  const ver = Number(user.d1StorageVersion || 0);
  const isV2 = ver >= 2;
  const isV3 = ver >= D1_USER_STORAGE_VERSION;
  const [sessions, backupCodes, devices, secEvents, pwHistory, prevEmails] = await Promise.all([
    loadD1UserSessions(cleanUid),
    loadD1UserBackupCodes(cleanUid),
    loadD1UserDevices(cleanUid),
    loadD1UserSecurityEvents(cleanUid),
    loadD1UserPasswordHistory(cleanUid),
    loadD1UserPreviousEmails(cleanUid),
  ]);

  const throw503 = (table: string) => {
    const err: any = new Error(`Failed to load normalized ${table} for user ${cleanUid}`);
    err.statusCode = 503;
    err.retryable = true;
    throw err;
  };

  if (sessions === null) {
    if (isV2) throw503('user_sessions');
  } else if (sessions.length > 0 || isV2) {
    (user as any).activeSessions = sessions;
  }

  if (backupCodes === null) {
    if (isV2) throw503('user_backup_codes');
  } else if (backupCodes.length > 0 || isV2) {
    (user as any).twoFactorBackupCodes = backupCodes;
  }

  if (devices === null) {
    if (isV3) throw503('user_devices');
  } else if (devices.knownDevices.length > 0 || Object.keys(devices.deviceTrustRecords).length > 0 || isV3) {
    (user as any).knownDevices = devices.knownDevices;
    (user as any).deviceTrustRecords = devices.deviceTrustRecords;
  }

  if (secEvents === null) {
    if (isV3) throw503('user_security_events');
  } else if (secEvents.length > 0 || isV3) {
    (user as any).passwordChangeEvents = secEvents;
  }

  if (pwHistory === null) {
    if (isV3) throw503('user_password_history');
  } else if (pwHistory.length > 0 || isV3) {
    (user as any).passwordHistory = pwHistory;
  }

  if (prevEmails === null) {
    if (isV3) throw503('user_previous_emails');
  } else if (prevEmails.length > 0 || isV3) {
    (user as any).previousEmails = prevEmails;
  }

  return user;
}

// --- revoked_users ---

const D1_REVOKED_USER_BATCH_ROWS = 45; // 45 × 2 = 90 params

export async function markD1UsersRevoked(userIds: string[], revokedAt: number = Date.now()): Promise<{ ok: boolean }> {
  const cleanIds = Array.from(new Set((userIds || []).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true };
  for (let i = 0; i < cleanIds.length; i += D1_REVOKED_USER_BATCH_ROWS) {
    const chunk = cleanIds.slice(i, i + D1_REVOKED_USER_BATCH_ROWS);
    const sql = `INSERT OR REPLACE INTO revoked_users (user_id, revoked_at) VALUES ${chunk.map(() => '(?, ?)').join(', ')};`;
    const params = chunk.flatMap((id) => [id, Math.floor(revokedAt)]);
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      ok = (await queryCloudflareD1(sql, params)) !== null;
    }
    if (!ok) return { ok: false };
  }
  return { ok: true };
}

export async function isD1UserRevoked(userId: string): Promise<boolean | null> {
  const cleanId = String(userId || '').trim().toLowerCase();
  if (!cleanId) return false;
  const rows = await queryCloudflareD1(
    'SELECT revoked_at FROM revoked_users WHERE user_id = ? LIMIT 1;',
    [cleanId]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows.length > 0;
}

// ============================================================================
// Phase 4 / Point 6 Normalized D1 Tables:
//   pending_registrations (explicit columns), pending_security_actions,
//   one_time_tokens, rate_limit_events, bot_challenges, handshakes,
//   batch_jobs & batch_job_items
// ============================================================================

export async function saveD1PendingRegistration(
  email: string,
  data: { otp: string; userData: any; expiresAt: number; failedAttempts?: number; lastSentAt?: number }
): Promise<boolean> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return false;
  const u = data?.userData && typeof data.userData === 'object' ? data.userData : {};
  const hashedPw = u.passwordHash ?? u.password ?? null;
  const sql = `INSERT OR REPLACE INTO pending_registrations (
    email, otp_code, user_data,
    pending_user_id, username, display_name, password_hash, phone, age,
    preferred_currency, wallet_currency, secondary_currency,
    avatar_color, avatar_image, created_at_iso,
    expires_at, failed_attempts, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`;
  const params = [
    cleanEmail,
    String(data?.otp || ''),
    '{}',
    u.id ? String(u.id) : null,
    u.username ? String(u.username) : null,
    u.name ? String(u.name) : null,
    hashedPw ? String(hashedPw) : null,
    u.phone ? String(u.phone) : null,
    typeof u.age === 'number' && Number.isFinite(u.age) ? u.age : null,
    u.preferredCurrency ? String(u.preferredCurrency) : null,
    u.walletCurrency ? String(u.walletCurrency) : null,
    u.secondaryCurrency ? String(u.secondaryCurrency) : null,
    u.avatarColor ? String(u.avatarColor) : null,
    u.avatarImage ? String(u.avatarImage) : null,
    u.createdAt ? String(u.createdAt) : null,
    Number(data?.expiresAt || 0),
    Number(data?.failedAttempts || 0),
    Number(data?.lastSentAt || Date.now()),
  ];
  const res = await queryCloudflareD1(sql, params).catch(() => null);
  return res !== null;
}

export async function loadD1PendingRegistration(
  candidates: string[]
): Promise<{
  email: string;
  userData: any;
  otp: string;
  expiresAt: number;
  lastSentAt: number;
  failedAttempts: number;
} | null> {
  const cleanCandidates = Array.from(
    new Set((candidates || []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean))
  );
  if (cleanCandidates.length === 0) return null;
  const ph = cleanCandidates.map(() => '?').join(', ');
  const rows = await queryCloudflareD1(
    `SELECT email, otp_code, user_data, pending_user_id, username, display_name, password_hash, phone, age, preferred_currency, wallet_currency, secondary_currency, avatar_color, avatar_image, created_at_iso, expires_at, failed_attempts, created_at FROM pending_registrations WHERE LOWER(email) IN (${ph}) LIMIT 1;`,
    cleanCandidates
  ).catch(() => null);
  if (!Array.isArray(rows) || !rows[0]) return null;
  const r = rows[0];
  let legacyData: Record<string, any> = {};
  if (r.user_data && String(r.user_data).trim() && String(r.user_data).trim() !== '{}') {
    try {
      const parsed = JSON.parse(String(r.user_data));
      if (parsed && typeof parsed === 'object') legacyData = parsed;
    } catch {}
  }
  const hasExplicitCols = Boolean(r.pending_user_id || r.username || r.display_name || r.password_hash);
  const userData = hasExplicitCols
    ? {
        ...legacyData,
        ...(r.pending_user_id ? { id: String(r.pending_user_id) } : {}),
        email: String(r.email || legacyData.email || ''),
        ...(r.username ? { username: String(r.username) } : {}),
        ...(r.display_name ? { name: String(r.display_name) } : {}),
        ...(r.password_hash ? { password: String(r.password_hash), passwordHash: String(r.password_hash) } : {}),
        ...(r.phone !== null && r.phone !== undefined ? { phone: String(r.phone) } : {}),
        ...(r.age !== null && r.age !== undefined ? { age: Number(r.age) } : {}),
        ...(r.preferred_currency ? { preferredCurrency: String(r.preferred_currency) } : {}),
        ...(r.wallet_currency ? { walletCurrency: String(r.wallet_currency) } : {}),
        ...(r.secondary_currency ? { secondaryCurrency: String(r.secondary_currency) } : {}),
        ...(r.avatar_color ? { avatarColor: String(r.avatar_color) } : {}),
        ...(r.avatar_image ? { avatarImage: String(r.avatar_image) } : {}),
        ...(r.created_at_iso ? { createdAt: String(r.created_at_iso) } : {}),
      }
    : legacyData;
  return {
    email: String(r.email || cleanCandidates[0]),
    userData,
    otp: String(r.otp_code || ''),
    expiresAt: Number(r.expires_at || 0),
    lastSentAt: Number(r.created_at || Date.now()),
    failedAttempts: Number(r.failed_attempts || 0),
  };
}

// --- pending_security_actions ---

export type D1SecurityActionType = 'verify' | 'reset' | 'email-change' | 'delete';

export async function saveD1PendingSecurityAction(input: {
  actionKey: string;
  actionType: D1SecurityActionType;
  userId?: string;
  email?: string;
  tokenHash?: string;
  payload?: any;
  expiresAt: number;
  failedAttempts?: number;
}): Promise<boolean> {
  const cleanKey = String(input?.actionKey || '').trim();
  if (!cleanKey) return false;
  const now = Date.now();
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO pending_security_actions (action_key, action_type, user_id, email, token_hash, payload, expires_at, failed_attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);',
    [
      cleanKey,
      String(input.actionType),
      input.userId ? String(input.userId).toLowerCase() : null,
      input.email ? String(input.email).toLowerCase() : null,
      input.tokenHash ? String(input.tokenHash) : null,
      input.payload !== undefined ? JSON.stringify(input.payload) : null,
      Math.floor(Number(input.expiresAt || 0)),
      Math.max(0, Math.floor(Number(input.failedAttempts || 0))),
      now,
    ]
  ).catch(() => null);
  return res !== null;
}

export async function getD1PendingSecurityAction(
  actionKey: string,
  options: { maxAttempts?: number; nowMs?: number } = {}
): Promise<
  | { ok: true; record: { actionKey: string; actionType: string; userId?: string; email?: string; tokenHash?: string; payload: any; expiresAt: number; failedAttempts: number } }
  | { ok: false; reason: 'NOT_FOUND' | 'EXPIRED' | 'MAX_ATTEMPTS' | 'D1_ERROR' }
> {
  const cleanKey = String(actionKey || '').trim();
  if (!cleanKey) return { ok: false, reason: 'NOT_FOUND' };
  const rows = await queryCloudflareD1(
    'SELECT action_key, action_type, user_id, email, token_hash, payload, expires_at, failed_attempts FROM pending_security_actions WHERE action_key = ? LIMIT 1;',
    [cleanKey]
  ).catch(() => null);
  if (!Array.isArray(rows)) return { ok: false, reason: 'D1_ERROR' };
  const r = rows[0];
  if (!r) return { ok: false, reason: 'NOT_FOUND' };
  const now = options.nowMs ?? Date.now();
  const expiresAt = Number(r.expires_at || 0);
  const failedAttempts = Number(r.failed_attempts || 0);
  const maxAttempts = options.maxAttempts ?? 5;
  if (expiresAt <= now) return { ok: false, reason: 'EXPIRED' };
  if (failedAttempts >= maxAttempts) return { ok: false, reason: 'MAX_ATTEMPTS' };
  let payload: any = null;
  if (r.payload) {
    try { payload = JSON.parse(String(r.payload)); } catch { payload = null; }
  }
  return {
    ok: true,
    record: {
      actionKey: String(r.action_key),
      actionType: String(r.action_type),
      ...(r.user_id ? { userId: String(r.user_id) } : {}),
      ...(r.email ? { email: String(r.email) } : {}),
      ...(r.token_hash ? { tokenHash: String(r.token_hash) } : {}),
      payload,
      expiresAt,
      failedAttempts,
    },
  };
}

export async function incrementD1PendingSecurityActionFailure(actionKey: string): Promise<boolean> {
  const cleanKey = String(actionKey || '').trim();
  if (!cleanKey) return false;
  const res = await queryCloudflareD1(
    'UPDATE pending_security_actions SET failed_attempts = failed_attempts + 1 WHERE action_key = ? RETURNING action_key;',
    [cleanKey]
  ).catch(() => null);
  return Array.isArray(res) && res.length > 0;
}

export async function deleteD1PendingSecurityAction(actionKey: string): Promise<boolean> {
  const cleanKey = String(actionKey || '').trim();
  if (!cleanKey) return false;
  const res = await queryCloudflareD1(
    'DELETE FROM pending_security_actions WHERE action_key = ?;',
    [cleanKey]
  ).catch(() => null);
  return res !== null;
}

// --- one_time_tokens (replacing fairshare_q:* step-up tokens) ---

export async function saveD1OneTimeToken(input: {
  tokenKey: string;
  tokenType: string;
  userId?: string;
  action?: string;
  payload?: any;
  expiresAt: number;
}): Promise<boolean> {
  const cleanKey = String(input?.tokenKey || '').trim();
  if (!cleanKey) return false;
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO one_time_tokens (token_key, token_type, user_id, action, payload, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?);',
    [
      cleanKey,
      String(input.tokenType || 'STEP_UP'),
      input.userId ? String(input.userId).toLowerCase() : null,
      input.action ? String(input.action) : null,
      input.payload !== undefined ? JSON.stringify(input.payload) : null,
      Math.floor(Number(input.expiresAt || 0)),
      Date.now(),
    ]
  ).catch(() => null);
  return res !== null;
}

export async function consumeD1OneTimeTokenAtomic(
  tokenKey: string,
  nowMs: number = Date.now()
): Promise<
  | { ok: true; payload: any; userId?: string; action?: string; expiresAt: number }
  | { ok: false; reason: 'NOT_FOUND' | 'CONSUMED' | 'EXPIRED' | 'D1_ERROR' }
> {
  const cleanKey = String(tokenKey || '').trim();
  if (!cleanKey) return { ok: false, reason: 'NOT_FOUND' };
  const rows = await queryCloudflareD1(
    'SELECT user_id, action, payload, expires_at, consumed_at FROM one_time_tokens WHERE token_key = ? LIMIT 1;',
    [cleanKey]
  ).catch(() => null);
  if (!Array.isArray(rows)) return { ok: false, reason: 'D1_ERROR' };
  const r = rows[0];
  if (!r) return { ok: false, reason: 'NOT_FOUND' };
  if (r.consumed_at !== null && r.consumed_at !== undefined) return { ok: false, reason: 'CONSUMED' };
  const expiresAt = Number(r.expires_at || 0);
  if (expiresAt <= nowMs) return { ok: false, reason: 'EXPIRED' };
  const upd = await queryCloudflareD1(
    'UPDATE one_time_tokens SET consumed_at = ? WHERE token_key = ? AND consumed_at IS NULL AND expires_at > ? RETURNING token_key;',
    [Math.floor(nowMs), cleanKey, Math.floor(nowMs)]
  ).catch(() => null);
  if (upd === null) return { ok: false, reason: 'D1_ERROR' };
  if (Array.isArray(upd) && upd.length === 0) return { ok: false, reason: 'CONSUMED' };
  let payload: any = null;
  if (r.payload) {
    try { payload = JSON.parse(String(r.payload)); } catch { payload = null; }
  }
  return {
    ok: true,
    payload,
    ...(r.user_id ? { userId: String(r.user_id) } : {}),
    ...(r.action ? { action: String(r.action) } : {}),
    expiresAt,
  };
}

// --- rate_limit_events (replacing fairshare_rl:* & quota counters) ---

export async function recordD1RateLimitEvent(
  quotaType: string,
  ownerKey: string,
  windowMs: number,
  nowMs: number = Date.now()
): Promise<boolean> {
  const cleanType = String(quotaType || '').trim().toLowerCase();
  const cleanOwner = String(ownerKey || '').trim().toLowerCase();
  if (!cleanType || !cleanOwner) return false;
  const eventId = `${cleanType}::${cleanOwner}::${Math.floor(nowMs)}::${crypto.randomBytes(6).toString('hex')}`;
  const expiresAt = Math.floor(nowMs) + Math.max(1000, Math.floor(windowMs));
  const res = await queryCloudflareD1(
    'INSERT INTO rate_limit_events (id, quota_type, owner_key, created_at, expires_at) VALUES (?, ?, ?, ?, ?);',
    [eventId, cleanType, cleanOwner, Math.floor(nowMs), expiresAt]
  ).catch(() => null);
  return res !== null;
}

export async function countD1RateLimitEvents(
  quotaType: string,
  ownerKey: string,
  windowStartMs: number
): Promise<number | null> {
  const cleanType = String(quotaType || '').trim().toLowerCase();
  const cleanOwner = String(ownerKey || '').trim().toLowerCase();
  if (!cleanType || !cleanOwner) return 0;
  const rows = await queryCloudflareD1(
    'SELECT COUNT(*) AS cnt FROM rate_limit_events WHERE quota_type = ? AND owner_key = ? AND created_at >= ?;',
    [cleanType, cleanOwner, Math.floor(windowStartMs)]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null; // Fail-closed signal
  return Number(rows[0]?.cnt ?? 0);
}

export async function pruneD1ExpiredRateLimitEvents(nowMs: number = Date.now()): Promise<boolean> {
  const res = await queryCloudflareD1(
    'DELETE FROM rate_limit_events WHERE expires_at <= ?;',
    [Math.floor(nowMs)]
  ).catch(() => null);
  return res !== null;
}

// --- bot_challenges ---

export async function saveD1BotChallenge(
  challengeId: string,
  payload: any,
  expiresAt: number
): Promise<boolean> {
  const cleanId = String(challengeId || '').trim();
  if (!cleanId) return false;
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO bot_challenges (challenge_id, payload, expires_at, consumed_at, created_at) VALUES (?, ?, ?, NULL, ?);',
    [cleanId, JSON.stringify(payload ?? {}), Math.floor(Number(expiresAt || 0)), Date.now()]
  ).catch(() => null);
  return res !== null;
}

export async function getD1BotChallenge(
  challengeId: string,
  nowMs: number = Date.now()
): Promise<any | null> {
  const cleanId = String(challengeId || '').trim();
  if (!cleanId) return null;
  const rows = await queryCloudflareD1(
    'SELECT payload, expires_at, consumed_at FROM bot_challenges WHERE challenge_id = ? LIMIT 1;',
    [cleanId]
  ).catch(() => null);
  if (!Array.isArray(rows) || !rows[0]) return null;
  const r = rows[0];
  if (r.consumed_at !== null && r.consumed_at !== undefined) return null;
  if (Number(r.expires_at || 0) <= nowMs) return null;
  try { return JSON.parse(String(r.payload || '{}')); } catch { return null; }
}

export async function consumeD1BotChallenge(
  challengeId: string,
  nowMs: number = Date.now()
): Promise<{ ok: true; payload: any } | { ok: false; reason: 'NOT_FOUND' | 'CONSUMED' | 'EXPIRED' | 'D1_ERROR' }> {
  const cleanId = String(challengeId || '').trim();
  if (!cleanId) return { ok: false, reason: 'NOT_FOUND' };
  const rows = await queryCloudflareD1(
    'SELECT payload, expires_at, consumed_at FROM bot_challenges WHERE challenge_id = ? LIMIT 1;',
    [cleanId]
  ).catch(() => null);
  if (!Array.isArray(rows)) return { ok: false, reason: 'D1_ERROR' };
  const r = rows[0];
  if (!r) return { ok: false, reason: 'NOT_FOUND' };
  if (r.consumed_at !== null && r.consumed_at !== undefined) return { ok: false, reason: 'CONSUMED' };
  if (Number(r.expires_at || 0) <= nowMs) return { ok: false, reason: 'EXPIRED' };
  const upd = await queryCloudflareD1(
    'UPDATE bot_challenges SET consumed_at = ? WHERE challenge_id = ? AND consumed_at IS NULL AND expires_at > ? RETURNING challenge_id;',
    [Math.floor(nowMs), cleanId, Math.floor(nowMs)]
  ).catch(() => null);
  if (upd === null) return { ok: false, reason: 'D1_ERROR' };
  if (Array.isArray(upd) && upd.length === 0) return { ok: false, reason: 'CONSUMED' };
  let payload: any = null;
  try { payload = JSON.parse(String(r.payload || '{}')); } catch { payload = null; }
  return { ok: true, payload };
}

// --- handshakes ---

export async function saveD1Handshake(
  token: string,
  payload: any,
  expiresAt: number
): Promise<boolean> {
  const cleanTok = String(token || '').trim();
  if (!cleanTok) return false;
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO handshakes (token, payload, expires_at, consumed_at, created_at) VALUES (?, ?, ?, NULL, ?);',
    [cleanTok, JSON.stringify(payload ?? {}), Math.floor(Number(expiresAt || 0)), Date.now()]
  ).catch(() => null);
  return res !== null;
}

export async function getD1Handshake(
  token: string,
  nowMs: number = Date.now()
): Promise<any | null> {
  const cleanTok = String(token || '').trim();
  if (!cleanTok) return null;
  const rows = await queryCloudflareD1(
    'SELECT payload, expires_at, consumed_at FROM handshakes WHERE token = ? LIMIT 1;',
    [cleanTok]
  ).catch(() => null);
  if (!Array.isArray(rows) || !rows[0]) return null;
  const r = rows[0];
  if (r.consumed_at !== null && r.consumed_at !== undefined) return null;
  if (Number(r.expires_at || 0) <= nowMs) return null;
  try { return JSON.parse(String(r.payload || '{}')); } catch { return null; }
}

export async function consumeD1Handshake(
  token: string,
  nowMs: number = Date.now()
): Promise<{ ok: true; payload: any } | { ok: false; reason: 'NOT_FOUND' | 'CONSUMED' | 'EXPIRED' | 'D1_ERROR' }> {
  const cleanTok = String(token || '').trim();
  if (!cleanTok) return { ok: false, reason: 'NOT_FOUND' };
  const rows = await queryCloudflareD1(
    'SELECT payload, expires_at, consumed_at FROM handshakes WHERE token = ? LIMIT 1;',
    [cleanTok]
  ).catch(() => null);
  if (!Array.isArray(rows)) return { ok: false, reason: 'D1_ERROR' };
  const r = rows[0];
  if (!r) return { ok: false, reason: 'NOT_FOUND' };
  if (r.consumed_at !== null && r.consumed_at !== undefined) return { ok: false, reason: 'CONSUMED' };
  if (Number(r.expires_at || 0) <= nowMs) return { ok: false, reason: 'EXPIRED' };
  const upd = await queryCloudflareD1(
    'UPDATE handshakes SET consumed_at = ? WHERE token = ? AND consumed_at IS NULL AND expires_at > ? RETURNING token;',
    [Math.floor(nowMs), cleanTok, Math.floor(nowMs)]
  ).catch(() => null);
  if (upd === null) return { ok: false, reason: 'D1_ERROR' };
  if (Array.isArray(upd) && upd.length === 0) return { ok: false, reason: 'CONSUMED' };
  let payload: any = null;
  try { payload = JSON.parse(String(r.payload || '{}')); } catch { payload = null; }
  return { ok: true, payload };
}

// --- batch_jobs & batch_job_items ---

const D1_BATCH_ITEM_COLUMNS = ['id', 'batch_key', 'chunk_index', 'payload', 'status', 'created_at'] as const;
const D1_BATCH_ITEM_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_BATCH_ITEM_COLUMNS.length)); // 15 (90 params)

export async function saveD1BatchJob(input: {
  batchKey: string;
  ownerKey: string;
  totalChunks: number;
  status?: string;
  meta?: any;
  expiresAt?: number;
}): Promise<boolean> {
  const cleanKey = String(input?.batchKey || '').trim();
  const cleanOwner = String(input?.ownerKey || '').trim().toLowerCase();
  if (!cleanKey || !cleanOwner) return false;
  const now = Date.now();
  const res = await queryCloudflareD1(
    'INSERT OR REPLACE INTO batch_jobs (batch_key, owner_key, total_chunks, status, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?);',
    [
      cleanKey,
      cleanOwner,
      Math.max(0, Math.floor(Number(input.totalChunks || 0))),
      String(input.status || 'PENDING'),
      input.meta !== undefined ? JSON.stringify(input.meta) : null,
      input.expiresAt ? Math.floor(Number(input.expiresAt)) : null,
      now,
      now,
    ]
  ).catch(() => null);
  return res !== null;
}

export async function saveD1BatchJobItems(
  batchKey: string,
  items: Array<{ chunkIndex: number; payload: any; status?: string }>
): Promise<{ ok: boolean; written: number }> {
  const cleanKey = String(batchKey || '').trim();
  if (!cleanKey || !Array.isArray(items) || items.length === 0) return { ok: true, written: 0 };
  const now = Date.now();
  const colList = D1_BATCH_ITEM_COLUMNS.join(', ');
  const rowPh = `(${D1_BATCH_ITEM_COLUMNS.map(() => '?').join(', ')})`;
  let written = 0;
  for (let i = 0; i < items.length; i += D1_BATCH_ITEM_BATCH_ROWS) {
    const chunk = items.slice(i, i + D1_BATCH_ITEM_BATCH_ROWS);
    const sql = `INSERT OR REPLACE INTO batch_job_items (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
    const params = chunk.flatMap((it) => [
      `${cleanKey}::${Math.floor(it.chunkIndex)}`,
      cleanKey,
      Math.floor(it.chunkIndex),
      JSON.stringify(it.payload ?? null),
      String(it.status || 'READY'),
      now,
    ]);
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      ok = (await queryCloudflareD1(sql, params)) !== null;
    }
    if (!ok) return { ok: false, written };
    written += chunk.length;
  }
  return { ok: true, written };
}

export async function loadD1BatchJobWithItems(
  batchKey: string
): Promise<{ meta: any; ownerKey: string; totalChunks: number; status: string; items: Array<{ chunkIndex: number; payload: any; status: string }> } | null> {
  const cleanKey = String(batchKey || '').trim();
  if (!cleanKey) return null;
  const [jobRows, itemRows] = await Promise.all([
    queryCloudflareD1(
      'SELECT owner_key, total_chunks, status, meta FROM batch_jobs WHERE batch_key = ? LIMIT 1;',
      [cleanKey]
    ).catch(() => null),
    queryCloudflareD1(
      'SELECT chunk_index, payload, status FROM batch_job_items WHERE batch_key = ? ORDER BY chunk_index ASC;',
      [cleanKey]
    ).catch(() => null),
  ]);
  if (!Array.isArray(jobRows) || !jobRows[0] || !Array.isArray(itemRows)) return null;
  const job = jobRows[0];
  let meta: any = null;
  if (job.meta) {
    try { meta = JSON.parse(String(job.meta)); } catch { meta = null; }
  }
  const items = itemRows.map((r: any) => {
    let payload: any = null;
    try { payload = JSON.parse(String(r.payload || 'null')); } catch { payload = null; }
    return {
      chunkIndex: Number(r.chunk_index || 0),
      payload,
      status: String(r.status || 'READY'),
    };
  });
  return {
    meta,
    ownerKey: String(job.owner_key || ''),
    totalChunks: Number(job.total_chunks || 0),
    status: String(job.status || 'PENDING'),
    items,
  };
}

export async function deleteD1BatchJob(batchKey: string): Promise<boolean> {
  const cleanKey = String(batchKey || '').trim();
  if (!cleanKey) return false;
  const [itemsRes, jobRes] = await Promise.all([
    queryCloudflareD1('DELETE FROM batch_job_items WHERE batch_key = ?;', [cleanKey]).catch(() => null),
    queryCloudflareD1('DELETE FROM batch_jobs WHERE batch_key = ?;', [cleanKey]).catch(() => null),
  ]);
  return itemsRes !== null && jobRes !== null;
}
