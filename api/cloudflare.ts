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
    email_verified INTEGER DEFAULT 0 CHECK(email_verified IN (0, 1)),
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
    wallet_cash_updated_at INTEGER,
    wallet_cash_version INTEGER DEFAULT 0,
    password_changed_at INTEGER,
    two_factor_enabled INTEGER DEFAULT 0 CHECK(two_factor_enabled IN (0, 1)),
    pin_code TEXT,
    biometrics_enabled INTEGER DEFAULT 0 CHECK(biometrics_enabled IN (0, 1)),
    sensitive_action_lock_until INTEGER,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);',
  'CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);',
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(LOWER(email)) WHERE TRIM(email) != '';",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(LOWER(username)) WHERE TRIM(username) != '';",
  'CREATE INDEX IF NOT EXISTS idx_users_parent ON users(parent_user_id);',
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
    updated_at INTEGER
  );`,
  'CREATE INDEX IF NOT EXISTS idx_ledgers_user ON ledgers(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_ledgers_account ON ledgers(account_id);',
  `CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ledger_key TEXT,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    net_balance REAL DEFAULT 0,
    is_archived INTEGER DEFAULT 0 CHECK(is_archived IN (0, 1)),
    avatar_color TEXT,
    custom_category TEXT,
    is_friend INTEGER DEFAULT 0 CHECK(is_friend IN (0, 1)),
    is_online INTEGER DEFAULT 0 CHECK(is_online IN (0, 1)),
    is_online_local INTEGER DEFAULT 0 CHECK(is_online_local IN (0, 1)),
    is_online_verified INTEGER DEFAULT 0 CHECK(is_online_verified IN (0, 1)),
    total_given_usd REAL DEFAULT 0,
    total_paid_usd REAL DEFAULT 0,
    unfriended_at TEXT,
    archived_at TEXT,
    linked_user_id TEXT,
    linked_username TEXT,
    notes TEXT,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER,
    FOREIGN KEY (ledger_key) REFERENCES ledgers(ledger_key) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_contacts_user_id ON contacts(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_contacts_ledger_key ON contacts(ledger_key);',
  'CREATE INDEX IF NOT EXISTS idx_contacts_linked_user ON contacts(linked_user_id);',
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
    status TEXT DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PENDING_APPROVAL', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'SETTLED', 'CANCELLED', 'DIRECT', 'CONFIRMED', 'APPLIED', 'APPLIED_DIRECTLY', 'IDEMPOTENT', 'YOU_OWE', 'OWES_YOU')),
    date TEXT NOT NULL,
    due_date TEXT,
    note TEXT,
    is_direct_cashflow INTEGER DEFAULT 0 CHECK(is_direct_cashflow IN (0, 1)),
    original_amount REAL,
    original_currency TEXT,
    remaining_amount REAL,
    settled INTEGER DEFAULT 0 CHECK(settled IN (0, 1)),
    category TEXT,
    settlement_rate_type TEXT,
    repayment_history TEXT,
    extension_history TEXT,
    pending_extension TEXT,
    parent_debt_id TEXT,
    original_tx_id TEXT,
    debt_transaction_id TEXT,
    settled_at TEXT,
    is_archived INTEGER DEFAULT 0 CHECK(is_archived IN (0, 1)),
    archived_at TEXT,
    is_direct_debt INTEGER DEFAULT 0 CHECK(is_direct_debt IN (0, 1)),
    is_request_cashflow INTEGER DEFAULT 0 CHECK(is_request_cashflow IN (0, 1)),
    sender_user_id TEXT,
    target_user_id TEXT,
    sender_username TEXT,
    target_username TEXT,
    deleted_peer_username TEXT,
    tx_version INTEGER DEFAULT 0,
    is_immutable INTEGER DEFAULT 0 CHECK(is_immutable IN (0, 1)),
    rejection_reason TEXT,
    raw_data TEXT,
    created_at TEXT,
    updated_at INTEGER,
    FOREIGN KEY (ledger_key) REFERENCES ledgers(ledger_key) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_contact_id ON transactions(contact_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_ledger_key ON transactions(ledger_key);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_tx_id ON transactions(tx_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_parent_debt ON transactions(parent_debt_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_original_tx ON transactions(original_tx_id);',
  'CREATE INDEX IF NOT EXISTS idx_transactions_sender_target ON transactions(sender_user_id, target_user_id);',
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
    is_read INTEGER DEFAULT 0 CHECK(is_read IN (0, 1)),
    owner_user_id TEXT,
    raw_data TEXT,
    created_at INTEGER,
    updated_at INTEGER,
    UNIQUE(user_key, notif_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_notif_items_user_created ON notification_items(user_key, created_at DESC);',
  'CREATE INDEX IF NOT EXISTS idx_notif_items_user_notif ON notification_items(user_key, notif_id);',
  `CREATE TABLE IF NOT EXISTS deleted_notifications (
    id TEXT PRIMARY KEY,
    user_key TEXT NOT NULL,
    notif_id TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    UNIQUE(user_key, notif_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_deleted_notifs_user_key ON deleted_notifications(user_key, deleted_at DESC);',
  `CREATE TABLE IF NOT EXISTS friend_requests (
    id TEXT PRIMARY KEY,
    sender_id TEXT,
    sender_username TEXT,
    target_username TEXT,
    target_user_id TEXT,
    status TEXT CHECK(status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED')),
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
    is_verified INTEGER DEFAULT 0 CHECK(is_verified IN (0, 1)),
    raw_data TEXT,
    created_at INTEGER,
    updated_at INTEGER,
    FOREIGN KEY (owner_ledger_key) REFERENCES ledgers(ledger_key) ON DELETE CASCADE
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
    CHECK(user_a_id != user_b_id),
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
    tombstone_type TEXT NOT NULL CHECK(tombstone_type IN ('TX', 'CONTACT', 'UNFRIENDED_PEER')),
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (ledger_key) REFERENCES ledgers(ledger_key) ON DELETE CASCADE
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
    last_active_at INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);',
  'CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions(token_hash);',
  `CREATE TABLE IF NOT EXISTS user_backup_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_backup_codes_user_id ON user_backup_codes(user_id);',
  `CREATE TABLE IF NOT EXISTS user_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    device_signature TEXT NOT NULL,
    device_id TEXT,
    ip TEXT,
    browser_family TEXT,
    is_origin_device INTEGER NOT NULL DEFAULT 0 CHECK(is_origin_device IN (0, 1)),
    first_seen_at INTEGER,
    last_seen_at INTEGER,
    is_known INTEGER NOT NULL DEFAULT 1 CHECK(is_known IN (0, 1)),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
    is_new_device_or_ip INTEGER NOT NULL DEFAULT 0 CHECK(is_new_device_or_ip IN (0, 1)),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_security_events_user_id ON user_security_events(user_id, timestamp DESC);',
  `CREATE TABLE IF NOT EXISTS user_password_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_user_password_history_user_id ON user_password_history(user_id, created_at ASC);',
  `CREATE TABLE IF NOT EXISTS user_previous_emails (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED')),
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
    status TEXT NOT NULL DEFAULT 'READY' CHECK(status IN ('READY', 'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
    created_at INTEGER NOT NULL,
    UNIQUE(batch_key, chunk_index),
    FOREIGN KEY (batch_key) REFERENCES batch_jobs(batch_key) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_batch_job_items_batch ON batch_job_items(batch_key, chunk_index);',
  `CREATE TABLE IF NOT EXISTS transaction_repayments (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    repayment_id TEXT NOT NULL,
    settlement_tx_id TEXT,
    payer_username TEXT,
    repayment_type TEXT,
    amount REAL NOT NULL,
    paid_amount REAL,
    currency TEXT,
    payment_currency TEXT,
    debt_currency TEXT,
    exchange_rate REAL,
    date TEXT NOT NULL,
    note TEXT,
    is_waiver INTEGER NOT NULL DEFAULT 0 CHECK(is_waiver IN (0, 1)),
    raw_json TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_repayments_tx_row ON transaction_repayments(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_repayments_ledger ON transaction_repayments(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transaction_extensions (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    ext_id TEXT NOT NULL,
    is_pending INTEGER NOT NULL DEFAULT 0 CHECK(is_pending IN (0, 1)),
    actor_username TEXT,
    actor_role TEXT,
    previous_due_date TEXT,
    new_due_date TEXT NOT NULL,
    requested_at TEXT,
    extended_at TEXT,
    reason TEXT,
    is_shortening INTEGER NOT NULL DEFAULT 0 CHECK(is_shortening IN (0, 1)),
    status TEXT,
    raw_json TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_extensions_tx_row ON transaction_extensions(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_extensions_ledger ON transaction_extensions(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transaction_modifications (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    mod_id TEXT NOT NULL,
    is_pending INTEGER NOT NULL DEFAULT 0 CHECK(is_pending IN (0, 1)),
    actor_username TEXT,
    actor_role TEXT,
    previous_amount REAL NOT NULL,
    new_amount REAL NOT NULL,
    delta_amount REAL NOT NULL,
    currency TEXT NOT NULL,
    previous_currency TEXT,
    edit_kind TEXT,
    status TEXT,
    requested_at TEXT,
    modified_at TEXT,
    reason TEXT,
    raw_json TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_modifications_tx_row ON transaction_modifications(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_modifications_ledger ON transaction_modifications(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transaction_settlement_requests (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    requested_amount REAL NOT NULL,
    payment_currency TEXT,
    paid_amount REAL,
    exchange_rate REAL,
    status TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    settlement_tx_id TEXT,
    is_partial INTEGER NOT NULL DEFAULT 0 CHECK(is_partial IN (0, 1)),
    raw_json TEXT,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_settlement_req_tx_row ON transaction_settlement_requests(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_settlement_req_ledger ON transaction_settlement_requests(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transaction_reasons (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    reason_order INTEGER NOT NULL DEFAULT 0,
    reason_text TEXT NOT NULL,
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_reasons_tx_row ON transaction_reasons(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_reasons_ledger ON transaction_reasons(ledger_key);',
  `CREATE TABLE IF NOT EXISTS settlement_debt_links (
    id TEXT PRIMARY KEY,
    settlement_tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    settlement_tx_id TEXT NOT NULL,
    debt_tx_id TEXT NOT NULL,
    link_kind TEXT NOT NULL DEFAULT 'SETTLED_DEBT',
    created_at INTEGER NOT NULL,
    UNIQUE(settlement_tx_row_id, debt_tx_id),
    FOREIGN KEY (settlement_tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_settlement_debt_links_tx ON settlement_debt_links(settlement_tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_settlement_debt_links_debt ON settlement_debt_links(debt_tx_id);',
  'CREATE INDEX IF NOT EXISTS idx_settlement_debt_links_ledger ON settlement_debt_links(ledger_key);',
  `CREATE TABLE IF NOT EXISTS transaction_fx_snapshots (
    id TEXT PRIMARY KEY,
    tx_row_id TEXT NOT NULL,
    ledger_key TEXT NOT NULL,
    tx_id TEXT NOT NULL,
    currency_code TEXT NOT NULL,
    rate_from_usd REAL NOT NULL CHECK(rate_from_usd > 0),
    rate_type TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE(tx_row_id, currency_code),
    FOREIGN KEY (tx_row_id) REFERENCES transactions(id) ON DELETE CASCADE
  );`,
  'CREATE INDEX IF NOT EXISTS idx_tx_fx_snapshots_tx_row ON transaction_fx_snapshots(tx_row_id);',
  'CREATE INDEX IF NOT EXISTS idx_tx_fx_snapshots_ledger ON transaction_fx_snapshots(ledger_key);',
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
        'CREATE INDEX IF NOT EXISTS idx_contacts_linked_user ON contacts(linked_user_id);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_ledger_key ON transactions(ledger_key);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_tx_id ON transactions(tx_id);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_parent_debt ON transactions(parent_debt_id);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_original_tx ON transactions(original_tx_id);',
        'CREATE INDEX IF NOT EXISTS idx_transactions_sender_target ON transactions(sender_user_id, target_user_id);',
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(LOWER(email)) WHERE TRIM(email) != '';",
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(LOWER(username)) WHERE TRIM(username) != '';",
      ];
      const updatedAtNormalizationMigrations = [
        "UPDATE ledgers SET updated_at = CAST(strftime('%s', updated_at) AS INTEGER) * 1000 WHERE typeof(updated_at) = 'text' AND updated_at GLOB '????-??-??*' AND strftime('%s', updated_at) IS NOT NULL;",
        "UPDATE ledgers SET updated_at = CAST(updated_at AS INTEGER) WHERE typeof(updated_at) = 'text' AND updated_at GLOB '[0-9]*' AND updated_at NOT GLOB '*[^0-9]*';",
      ];
      const alterColumnMigrations = [
        'ALTER TABLE users ADD COLUMN avatar_image TEXT;',
        'ALTER TABLE users ADD COLUMN wallet_cash_updated_at INTEGER;',
        'ALTER TABLE users ADD COLUMN wallet_cash_version INTEGER DEFAULT 0;',
        'ALTER TABLE users ADD COLUMN password_changed_at INTEGER;',
        'ALTER TABLE users ADD COLUMN two_factor_enabled INTEGER DEFAULT 0 CHECK(two_factor_enabled IN (0, 1));',
        'ALTER TABLE users ADD COLUMN pin_code TEXT;',
        'ALTER TABLE users ADD COLUMN biometrics_enabled INTEGER DEFAULT 0 CHECK(biometrics_enabled IN (0, 1));',
        'ALTER TABLE users ADD COLUMN sensitive_action_lock_until INTEGER;',
        'ALTER TABLE contacts ADD COLUMN ledger_key TEXT;',
        'ALTER TABLE contacts ADD COLUMN is_friend INTEGER DEFAULT 0 CHECK(is_friend IN (0, 1));',
        'ALTER TABLE contacts ADD COLUMN is_online INTEGER DEFAULT 0 CHECK(is_online IN (0, 1));',
        'ALTER TABLE contacts ADD COLUMN is_online_local INTEGER DEFAULT 0 CHECK(is_online_local IN (0, 1));',
        'ALTER TABLE contacts ADD COLUMN is_online_verified INTEGER DEFAULT 0 CHECK(is_online_verified IN (0, 1));',
        'ALTER TABLE contacts ADD COLUMN total_given_usd REAL DEFAULT 0;',
        'ALTER TABLE contacts ADD COLUMN total_paid_usd REAL DEFAULT 0;',
        'ALTER TABLE contacts ADD COLUMN unfriended_at TEXT;',
        'ALTER TABLE contacts ADD COLUMN archived_at TEXT;',
        'ALTER TABLE contacts ADD COLUMN linked_user_id TEXT;',
        'ALTER TABLE contacts ADD COLUMN linked_username TEXT;',
        'ALTER TABLE contacts ADD COLUMN notes TEXT;',
        'ALTER TABLE transactions ADD COLUMN ledger_key TEXT;',
        'ALTER TABLE transactions ADD COLUMN tx_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN parent_debt_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN original_tx_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN debt_transaction_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN settled_at TEXT;',
        'ALTER TABLE transactions ADD COLUMN is_archived INTEGER DEFAULT 0 CHECK(is_archived IN (0, 1));',
        'ALTER TABLE transactions ADD COLUMN archived_at TEXT;',
        'ALTER TABLE transactions ADD COLUMN is_direct_debt INTEGER DEFAULT 0 CHECK(is_direct_debt IN (0, 1));',
        'ALTER TABLE transactions ADD COLUMN is_request_cashflow INTEGER DEFAULT 0 CHECK(is_request_cashflow IN (0, 1));',
        'ALTER TABLE transactions ADD COLUMN sender_user_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN target_user_id TEXT;',
        'ALTER TABLE transactions ADD COLUMN sender_username TEXT;',
        'ALTER TABLE transactions ADD COLUMN target_username TEXT;',
        'ALTER TABLE transactions ADD COLUMN deleted_peer_username TEXT;',
        'ALTER TABLE transactions ADD COLUMN tx_version INTEGER DEFAULT 0;',
        'ALTER TABLE transactions ADD COLUMN is_immutable INTEGER DEFAULT 0 CHECK(is_immutable IN (0, 1));',
        'ALTER TABLE transactions ADD COLUMN rejection_reason TEXT;',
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
        // Legacy DB fallback: create base tables & existing indexes first, then ALTER columns, then new indexes/unique constraints, then normalize updated_at
        const isDeferredIndex = (sql: string) =>
          sql.includes('idx_contacts_ledger_key') ||
          sql.includes('idx_contacts_linked_user') ||
          sql.includes('idx_transactions_ledger_key') ||
          sql.includes('idx_transactions_tx_id') ||
          sql.includes('idx_transactions_parent_debt') ||
          sql.includes('idx_transactions_original_tx') ||
          sql.includes('idx_transactions_sender_target') ||
          sql.includes('idx_users_email_unique') ||
          sql.includes('idx_users_username_unique');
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
            // Unique index creation may fail on pre-existing duplicate legacy rows; keep boot non-fatal only for unique email/username
            if (!idxSql.includes('idx_users_email_unique') && !idxSql.includes('idx_users_username_unique')) {
              return false;
            }
          }
        }
      } else {
        // Ensure legacy columns added after initial deployment exist even when CREATE TABLE IF NOT EXISTS succeeds
        const postBatchAlterStatements = [
          'ALTER TABLE users ADD COLUMN avatar_image TEXT;',
          'ALTER TABLE contacts ADD COLUMN notes TEXT;',
          'ALTER TABLE transactions ADD COLUMN sender_username TEXT;',
          'ALTER TABLE transactions ADD COLUMN target_username TEXT;',
          'ALTER TABLE transactions ADD COLUMN deleted_peer_username TEXT;',
        ];
        for (const alterSql of postBatchAlterStatements) {
          try {
            await queryCloudflareD1(alterSql);
          } catch {}
        }
      }
      // One-time safe idempotent backfill for pre-existing rows whose new columns are NULL
      const searchColumnBackfills = [
        "UPDATE contacts SET notes = json_extract(raw_data, '$.notes') WHERE notes IS NULL AND raw_data IS NOT NULL AND json_valid(raw_data) = 1 AND json_extract(raw_data, '$.notes') IS NOT NULL;",
        "UPDATE transactions SET sender_username = json_extract(raw_data, '$.senderUsername') WHERE sender_username IS NULL AND raw_data IS NOT NULL AND json_valid(raw_data) = 1 AND json_extract(raw_data, '$.senderUsername') IS NOT NULL;",
        "UPDATE transactions SET target_username = json_extract(raw_data, '$.targetUsername') WHERE target_username IS NULL AND raw_data IS NOT NULL AND json_valid(raw_data) = 1 AND json_extract(raw_data, '$.targetUsername') IS NOT NULL;",
        "UPDATE transactions SET deleted_peer_username = json_extract(raw_data, '$.deletedPeerUsername') WHERE deleted_peer_username IS NULL AND raw_data IS NOT NULL AND json_valid(raw_data) = 1 AND json_extract(raw_data, '$.deletedPeerUsername') IS NOT NULL;",
      ];
      for (const bfSql of searchColumnBackfills) {
        try {
          await queryCloudflareD1(bfSql);
        } catch {}
      }
      for (const normSql of updatedAtNormalizationMigrations) {
        try {
          await queryCloudflareD1(normSql);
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
      // Delete child tables before parent tables to satisfy FOREIGN KEY constraints cleanly
      await queryCloudflareD1('DELETE FROM transaction_repayments;');
      await queryCloudflareD1('DELETE FROM transaction_extensions;');
      await queryCloudflareD1('DELETE FROM transaction_modifications;');
      await queryCloudflareD1('DELETE FROM transaction_settlement_requests;');
      await queryCloudflareD1('DELETE FROM transaction_reasons;');
      await queryCloudflareD1('DELETE FROM settlement_debt_links;');
      await queryCloudflareD1('DELETE FROM transaction_fx_snapshots;');
      await queryCloudflareD1('DELETE FROM contacts;');
      await queryCloudflareD1('DELETE FROM transactions;');
      await queryCloudflareD1('DELETE FROM ledger_tombstones;');
      await queryCloudflareD1('DELETE FROM user_accounts;');
      await queryCloudflareD1('DELETE FROM ledgers;');
      await queryCloudflareD1('DELETE FROM user_sessions;');
      await queryCloudflareD1('DELETE FROM user_backup_codes;');
      await queryCloudflareD1('DELETE FROM user_devices;');
      await queryCloudflareD1('DELETE FROM user_security_events;');
      await queryCloudflareD1('DELETE FROM user_password_history;');
      await queryCloudflareD1('DELETE FROM user_previous_emails;');
      await queryCloudflareD1('DELETE FROM users;');
      await queryCloudflareD1('DELETE FROM notification_items;');
      await queryCloudflareD1('DELETE FROM deleted_notifications;');
      await queryCloudflareD1('DELETE FROM notifications;');
      await queryCloudflareD1('DELETE FROM friend_requests;');
      await queryCloudflareD1('DELETE FROM friendships;');
      await queryCloudflareD1('DELETE FROM user_quotas;');
      await queryCloudflareD1('DELETE FROM pending_registrations;');
      await queryCloudflareD1('DELETE FROM otps;');
      await queryCloudflareD1('DELETE FROM distributed_locks;');
      await queryCloudflareD1('DELETE FROM retired_emails;');
      await queryCloudflareD1('DELETE FROM idempotency_keys;');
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

export const D1_CONTACT_COLUMNS = [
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
  'is_friend',
  'is_online',
  'is_online_local',
  'is_online_verified',
  'total_given_usd',
  'total_paid_usd',
  'unfriended_at',
  'archived_at',
  'linked_user_id',
  'linked_username',
  'notes',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

export const D1_TX_COLUMNS = [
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
  'parent_debt_id',
  'original_tx_id',
  'debt_transaction_id',
  'settled_at',
  'is_archived',
  'archived_at',
  'is_direct_debt',
  'is_request_cashflow',
  'sender_user_id',
  'target_user_id',
  'sender_username',
  'target_username',
  'deleted_peer_username',
  'tx_version',
  'is_immutable',
  'rejection_reason',
  'raw_data',
  'created_at',
  'updated_at',
] as const;

// Stay safely under Cloudflare D1's 100 bound-parameter limit per SQL query
const D1_CONTACT_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_CONTACT_COLUMNS.length)); // 3 (72 params <= 90)
const D1_TX_BATCH_ROWS = Math.max(1, Math.floor(90 / D1_TX_COLUMNS.length)); // 2 (84 params <= 90)
const D1_IN_CHUNK_SIZE = 45;

export function makeD1ScopedRowId(ledgerKey: string, entityId: string): string {
  return `${ledgerKey}::${entityId}`;
}

export function normalizeD1UpdatedAtMs(value: unknown, fallback: number = Date.now()): number {
  const safeFallback = typeof fallback === 'number' && Number.isFinite(fallback) ? Math.floor(fallback) : Date.now();
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return safeFallback;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) return Math.floor(num);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return Math.floor(parsed);
  }
  return safeFallback;
}

function toUnixMs(value: unknown, fallback: number): number {
  return normalizeD1UpdatedAtMs(value, fallback);
}

const D1_CANONICAL_FLOW_TYPES = new Set([
  'THEY_GAVE_YOU',
  'YOU_PAID_THEM',
  'YOU_GAVE_THEM',
  'THEY_PAID_YOU',
  'INCOME',
  'EXPENSE',
  'LENT',
  'BORROWED',
]);

export function buildD1ContactRowParams(ledgerKey: string, userId: string, c: any): any[] {
  const now = Date.now();
  const rawId = String(c?.id || '').trim();
  const rowId = makeD1ScopedRowId(ledgerKey, rawId);
  const linkedUserId = c?.linkedUserId ?? c?.linked_user_id ?? c?.userId ?? c?.onlineUserId ?? null;
  const linkedUsername = c?.linkedUsername ?? c?.linked_username ?? c?.username ?? null;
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
    c?.isFriend ? 1 : 0,
    c?.isOnline ?? c?.is_online ? 1 : 0,
    c?.isOnlineLocal ?? c?.is_online_local ? 1 : 0,
    c?.isOnlineVerified ?? c?.is_online_verified ? 1 : 0,
    Number(c?.totalGivenUSD ?? c?.total_given_usd ?? 0) || 0,
    Number(c?.totalPaidUSD ?? c?.total_paid_usd ?? 0) || 0,
    c?.unfriendedAt ? String(c.unfriendedAt) : null,
    c?.archivedAt ? String(c.archivedAt) : null,
    linkedUserId ? String(linkedUserId) : null,
    linkedUsername ? String(linkedUsername) : null,
    c?.notes !== undefined && c?.notes !== null ? String(c.notes) : (c?.note !== undefined && c?.note !== null ? String(c.note) : null),
    JSON.stringify(c),
    String(c?.createdAt || new Date(now).toISOString()),
    toUnixMs(c?.updatedAt ?? c?.createdAt, now),
  ];
}

export function buildD1TransactionRowParams(ledgerKey: string, userId: string, tx: any): any[] {
  const now = Date.now();
  const rawId = String(tx?.id || '').trim();
  const rowId = makeD1ScopedRowId(ledgerKey, rawId);
  // Only map tx.type into flow_type when tx.type is actually a canonical FlowType (never SETTLEMENT/GIVE/TAKE/PAID)
  const rawTypeUpper = typeof tx?.type === 'string' ? tx.type.trim().toUpperCase() : '';
  const canonicalFlow = tx?.flowType ?? (D1_CANONICAL_FLOW_TYPES.has(rawTypeUpper) ? rawTypeUpper : null);
  const canonicalCurrency = tx?.originalCurrency ?? tx?.currency ?? 'USD';
  const canonicalNote = tx?.note ?? tx?.notes ?? null;
  const canonicalRepayments = Array.isArray(tx?.repaymentHistory) && tx.repaymentHistory.length > 0
    ? tx.repaymentHistory
    : (Array.isArray(tx?.repayments) ? tx.repayments : null);
  // IMPORTANT: originalTxId and debtTransactionId have DISTINCT meanings on SETTLEMENT transactions — never cross-populate!
  const originalTxId = tx?.originalTxId ? String(tx.originalTxId) : null;
  const debtTransactionId = tx?.debtTransactionId ? String(tx.debtTransactionId) : null;
  return [
    rowId,
    String(userId || tx?.ownerUserId || ledgerKey.split('_')[0] || ''),
    ledgerKey,
    rawId,
    String(tx?.contactId || ''),
    String(tx?.contactName || ''),
    Number(tx?.signedAmount ?? 0) || 0,
    String(tx?.currency || canonicalCurrency || 'USD'),
    canonicalFlow ? String(canonicalFlow) : null,
    String(tx?.status || 'PENDING'),
    String(tx?.date || tx?.createdAt || new Date(now).toISOString()),
    tx?.dueDate ? String(tx.dueDate) : null,
    canonicalNote !== null && canonicalNote !== undefined ? String(canonicalNote) : null,
    tx?.isDirectCashflow ? 1 : 0,
    tx?.originalAmount !== undefined && tx?.originalAmount !== null ? (Number(tx.originalAmount) || 0) : null,
    tx?.originalCurrency ? String(tx.originalCurrency) : (tx?.currency ? String(tx.currency) : null),
    tx?.remainingAmount !== undefined && tx?.remainingAmount !== null ? (Number(tx.remainingAmount) || 0) : null,
    tx?.settled ? 1 : 0,
    tx?.category ? String(tx.category) : null,
    tx?.settlementRateType ? String(tx.settlementRateType) : null,
    canonicalRepayments ? JSON.stringify(canonicalRepayments) : null,
    Array.isArray(tx?.extensionHistory) ? JSON.stringify(tx.extensionHistory) : null,
    tx?.pendingExtension ? JSON.stringify(tx.pendingExtension) : null,
    tx?.parentDebtId ? String(tx.parentDebtId) : null,
    originalTxId,
    debtTransactionId,
    tx?.settledAt ? String(tx.settledAt) : null,
    tx?.isArchived ? 1 : 0,
    tx?.archivedAt ? String(tx.archivedAt) : null,
    tx?.isDirectDebt ? 1 : 0,
    tx?.isRequestCashflow ? 1 : 0,
    tx?.senderUserId ? String(tx.senderUserId) : null,
    tx?.targetUserId ? String(tx.targetUserId) : null,
    tx?.senderUsername ? String(tx.senderUsername) : null,
    tx?.targetUsername ? String(tx.targetUsername) : null,
    tx?.deletedPeerUsername ? String(tx.deletedPeerUsername) : null,
    Number.isFinite(Number(tx?.txVersion)) ? Math.max(0, Math.floor(Number(tx.txVersion))) : 0,
    tx?.isImmutable ? 1 : 0,
    tx?.rejectionReason !== undefined && tx?.rejectionReason !== null ? String(tx.rejectionReason) : null,
    JSON.stringify(tx),
    String(tx?.createdAt || tx?.date || new Date(now).toISOString()),
    toUnixMs(tx?.updatedAt ?? tx?.date ?? tx?.createdAt, now),
  ];
}

/**
 * Strips promoted SQL columns and duplicate synonym keys from a contact/tx JSON payload
 * so compact/raw_data-free storage stays aligned with explicit SQL columns.
 */
export function buildD1CompactContactPayload(c: any): Record<string, any> {
  const {
    name: _n,
    email: _e,
    phone: _p,
    netBalanceUSD: _nb,
    netBalance: _nb2,
    isArchived: _ia,
    avatarColor: _ac,
    customCategory: _cc,
    isFriend: _if,
    isOnline: _io,
    isOnlineLocal: _iol,
    isOnlineVerified: _iov,
    totalGivenUSD: _tg,
    totalPaidUSD: _tp,
    unfriendedAt: _ua,
    archivedAt: _aa,
    linkedUserId: _lui,
    linkedUsername: _lun,
    ...rest
  } = c || {};
  return rest;
}

export function buildD1CompactTxPayload(tx: any): Record<string, any> {
  const {
    contactId: _cid,
    contactName: _cn,
    signedAmount: _sa,
    currency: _cur,
    flowType: _ft,
    status: _st,
    date: _dt,
    dueDate: _dd,
    note: _nt,
    notes: _nts,
    isDirectCashflow: _idc,
    originalAmount: _oa,
    originalCurrency: _oc,
    remainingAmount: _ra,
    settled: _se,
    category: _cat,
    settlementRateType: _srt,
    repayments: _rep,
    repaymentHistory: _rh,
    extensionHistory: _eh,
    pendingExtension: _pe,
    parentDebtId: _pdi,
    originalTxId: _oti,
    debtTransactionId: _dti,
    settledAt: _sat,
    isArchived: _iar,
    archivedAt: _aar,
    isDirectDebt: _idd,
    isRequestCashflow: _irc,
    senderUserId: _sui,
    targetUserId: _tui,
    txVersion: _tv,
    isImmutable: _ii,
    rejectionReason: _rr,
    ...rest
  } = tx || {};
  // Strip `type` only when it duplicates a canonical FlowType; preserve distinct values like 'SETTLEMENT', 'GIVE', 'TAKE', 'PAID'
  if (typeof rest.type === 'string' && D1_CANONICAL_FLOW_TYPES.has(rest.type.trim().toUpperCase())) {
    delete rest.type;
  }
  return rest;
}

export function applyD1ContactSqlColumns(row: Record<string, any>): Record<string, any> | null {
  let base: Record<string, any> = {};
  if (typeof row?.raw_data === 'string' && row.raw_data.trim()) {
    try {
      const parsed = JSON.parse(row.raw_data);
      if (parsed && typeof parsed === 'object') base = parsed;
    } catch {}
  }
  const hasCol = (k: string) => row !== null && row !== undefined && Object.prototype.hasOwnProperty.call(row, k) && row[k] !== undefined;
  const scopedId = typeof row?.id === 'string' ? row.id : '';
  const entityIdFromRow = scopedId.includes('::') ? scopedId.slice(scopedId.indexOf('::') + 2) : scopedId;
  const out: Record<string, any> = { ...base };
  if (!out.id && entityIdFromRow) out.id = entityIdFromRow;
  if (hasCol('name') && row.name !== null) out.name = String(row.name);
  if (!out.name && out.username) out.name = String(out.username);
  if (hasCol('email') && row.email !== null) out.email = String(row.email);
  if (hasCol('phone') && row.phone !== null) out.phone = String(row.phone);
  if (hasCol('net_balance') && row.net_balance !== null) out.netBalanceUSD = Number(row.net_balance) || 0;
  if (hasCol('is_archived') && row.is_archived !== null) out.isArchived = Number(row.is_archived) === 1;
  if (hasCol('avatar_color') && row.avatar_color !== null) out.avatarColor = String(row.avatar_color);
  if (hasCol('custom_category') && row.custom_category !== null) out.customCategory = String(row.custom_category);
  if (hasCol('is_friend') && row.is_friend !== null) out.isFriend = Number(row.is_friend) === 1;
  if (hasCol('is_online') && row.is_online !== null) out.isOnline = Number(row.is_online) === 1;
  if (hasCol('is_online_local') && row.is_online_local !== null) out.isOnlineLocal = Number(row.is_online_local) === 1;
  if (hasCol('is_online_verified') && row.is_online_verified !== null) out.isOnlineVerified = Number(row.is_online_verified) === 1;
  if (hasCol('total_given_usd') && row.total_given_usd !== null) out.totalGivenUSD = Number(row.total_given_usd) || 0;
  if (hasCol('total_paid_usd') && row.total_paid_usd !== null) out.totalPaidUSD = Number(row.total_paid_usd) || 0;
  if (hasCol('unfriended_at') && row.unfriended_at !== null) out.unfriendedAt = String(row.unfriended_at);
  if (hasCol('archived_at') && row.archived_at !== null) out.archivedAt = String(row.archived_at);
  if (hasCol('linked_user_id') && row.linked_user_id !== null) {
    const linkedUid = String(row.linked_user_id);
    out.linkedUserId = linkedUid;
    if (!out.userId) out.userId = linkedUid;
  }
  if (hasCol('linked_username') && row.linked_username !== null) {
    const linkedUname = String(row.linked_username);
    out.linkedUsername = linkedUname;
    if (!out.username) out.username = linkedUname;
  }
  if (hasCol('notes') && row.notes !== null && out.notes === undefined) out.notes = String(row.notes);
  if (hasCol('created_at') && row.created_at !== null && !out.createdAt) out.createdAt = String(row.created_at);
  if (hasCol('updated_at') && row.updated_at !== null && !out.updatedAt) {
    out.updatedAt = new Date(normalizeD1UpdatedAtMs(row.updated_at)).toISOString();
  }
  return out.id ? out : null;
}

export function applyD1TransactionSqlColumns(row: Record<string, any>): Record<string, any> | null {
  let base: Record<string, any> = {};
  if (typeof row?.raw_data === 'string' && row.raw_data.trim()) {
    try {
      const parsed = JSON.parse(row.raw_data);
      if (parsed && typeof parsed === 'object') base = parsed;
    } catch {}
  }
  const hasCol = (k: string) => row !== null && row !== undefined && Object.prototype.hasOwnProperty.call(row, k) && row[k] !== undefined;
  const scopedId = typeof row?.id === 'string' ? row.id : '';
  const entityIdFromRow = row?.tx_id ? String(row.tx_id) : (scopedId.includes('::') ? scopedId.slice(scopedId.indexOf('::') + 2) : scopedId);
  const out: Record<string, any> = { ...base };
  if (!out.id && entityIdFromRow) out.id = entityIdFromRow;
  if (hasCol('contact_id') && row.contact_id !== null) out.contactId = String(row.contact_id);
  if (hasCol('contact_name') && row.contact_name !== null) out.contactName = String(row.contact_name);
  if (hasCol('signed_amount') && row.signed_amount !== null) out.signedAmount = Number(row.signed_amount) || 0;
  if (hasCol('currency') && row.currency !== null) out.currency = String(row.currency);
  if (hasCol('original_currency') && row.original_currency !== null) out.originalCurrency = String(row.original_currency);
  if (!out.originalCurrency && out.currency) out.originalCurrency = out.currency;
  if (!out.currency && out.originalCurrency) out.currency = out.originalCurrency;
  if (hasCol('flow_type') && row.flow_type !== null) out.flowType = String(row.flow_type);
  if (!out.flowType && typeof out.type === 'string' && D1_CANONICAL_FLOW_TYPES.has(out.type.trim().toUpperCase())) {
    out.flowType = out.type.trim().toUpperCase();
  }
  if (hasCol('status') && row.status !== null) out.status = String(row.status);
  if (hasCol('date') && row.date !== null) out.date = String(row.date);
  if (hasCol('due_date') && row.due_date !== null) out.dueDate = String(row.due_date);
  if (hasCol('note') && row.note !== null) out.note = String(row.note);
  if (out.note === undefined && out.notes !== undefined) out.note = out.notes;
  if (hasCol('is_direct_cashflow') && row.is_direct_cashflow !== null) out.isDirectCashflow = Number(row.is_direct_cashflow) === 1;
  if (hasCol('original_amount') && row.original_amount !== null) out.originalAmount = Number(row.original_amount) || 0;
  if (hasCol('remaining_amount') && row.remaining_amount !== null) out.remainingAmount = Number(row.remaining_amount) || 0;
  if (hasCol('settled') && row.settled !== null) out.settled = Number(row.settled) === 1;
  if (hasCol('category') && row.category !== null) out.category = String(row.category);
  if (hasCol('settlement_rate_type') && row.settlement_rate_type !== null) out.settlementRateType = String(row.settlement_rate_type);
  if (hasCol('parent_debt_id') && row.parent_debt_id !== null) out.parentDebtId = String(row.parent_debt_id);
  // Keep originalTxId and debtTransactionId strictly separate (settlement mirrors rely on them differing!)
  if (hasCol('original_tx_id') && row.original_tx_id !== null) out.originalTxId = String(row.original_tx_id);
  if (hasCol('debt_transaction_id') && row.debt_transaction_id !== null) out.debtTransactionId = String(row.debt_transaction_id);
  if (hasCol('settled_at') && row.settled_at !== null) out.settledAt = String(row.settled_at);
  if (hasCol('is_archived') && row.is_archived !== null) out.isArchived = Number(row.is_archived) === 1;
  if (hasCol('archived_at') && row.archived_at !== null) out.archivedAt = String(row.archived_at);
  if (hasCol('is_direct_debt') && row.is_direct_debt !== null) out.isDirectDebt = Number(row.is_direct_debt) === 1;
  if (hasCol('is_request_cashflow') && row.is_request_cashflow !== null) out.isRequestCashflow = Number(row.is_request_cashflow) === 1;
  if (hasCol('sender_user_id') && row.sender_user_id !== null) out.senderUserId = String(row.sender_user_id);
  if (hasCol('target_user_id') && row.target_user_id !== null) out.targetUserId = String(row.target_user_id);
  if (hasCol('sender_username') && row.sender_username !== null && !out.senderUsername) out.senderUsername = String(row.sender_username);
  if (hasCol('target_username') && row.target_username !== null && !out.targetUsername) out.targetUsername = String(row.target_username);
  if (hasCol('deleted_peer_username') && row.deleted_peer_username !== null && !out.deletedPeerUsername) out.deletedPeerUsername = String(row.deleted_peer_username);
  if (hasCol('tx_version') && row.tx_version !== null) out.txVersion = Number(row.tx_version) || 0;
  if (hasCol('is_immutable') && row.is_immutable !== null) out.isImmutable = Number(row.is_immutable) === 1;
  if (hasCol('rejection_reason') && row.rejection_reason !== null) out.rejectionReason = String(row.rejection_reason);
  if ((!Array.isArray(out.repaymentHistory) || out.repaymentHistory.length === 0) && Array.isArray(out.repayments) && out.repayments.length > 0) {
    out.repaymentHistory = out.repayments;
  }
  if (!out.repaymentHistory && typeof row?.repayment_history === 'string' && row.repayment_history.trim()) {
    try { out.repaymentHistory = JSON.parse(row.repayment_history); } catch {}
  }
  if (!out.extensionHistory && typeof row?.extension_history === 'string' && row.extension_history.trim()) {
    try { out.extensionHistory = JSON.parse(row.extension_history); } catch {}
  }
  if (!out.pendingExtension && typeof row?.pending_extension === 'string' && row.pending_extension.trim()) {
    try { out.pendingExtension = JSON.parse(row.pending_extension); } catch {}
  }
  if (hasCol('created_at') && row.created_at !== null && !out.createdAt) out.createdAt = String(row.created_at);
  return out.id ? out : null;
}

export function applyD1UserSqlColumns<T extends Record<string, any>>(user: T, row: Record<string, any> | null | undefined): T {
  if (!user || !row) return user;
  const hasCol = (k: string) => Object.prototype.hasOwnProperty.call(row, k) && row[k] !== undefined;
  const out: any = { ...user };
  if (hasCol('wallet_cash') && row.wallet_cash !== null) out.walletCash = Number(row.wallet_cash) || 0;
  if (hasCol('wallet_currency') && row.wallet_currency !== null) out.walletCurrency = String(row.wallet_currency);
  if (hasCol('currency') && row.currency !== null) out.preferredCurrency = String(row.currency);
  if (hasCol('email_verified') && row.email_verified !== null) out.emailVerified = Number(row.email_verified) === 1;
  if (hasCol('wallet_cash_updated_at') && row.wallet_cash_updated_at !== null) {
    out.walletCashUpdatedAt = normalizeD1UpdatedAtMs(row.wallet_cash_updated_at);
  }
  if (hasCol('wallet_cash_version') && row.wallet_cash_version !== null) {
    out.walletCashVersion = Math.floor(Number(row.wallet_cash_version) || 0);
  }
  if (hasCol('password_changed_at') && row.password_changed_at !== null) {
    out.passwordChangedAt = normalizeD1UpdatedAtMs(row.password_changed_at);
  }
  if (hasCol('two_factor_enabled') && row.two_factor_enabled !== null) {
    out.twoFactorEnabled = Number(row.two_factor_enabled) === 1;
  }
  if (hasCol('pin_code') && row.pin_code !== null) {
    out.pinCode = String(row.pin_code);
  }
  if (hasCol('biometrics_enabled') && row.biometrics_enabled !== null) {
    out.biometricsEnabled = Number(row.biometrics_enabled) === 1;
  }
  if (hasCol('sensitive_action_lock_until') && row.sensitive_action_lock_until !== null) {
    out.sensitiveActionLockUntil = normalizeD1UpdatedAtMs(row.sensitive_action_lock_until);
  }
  return out as T;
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
    const hydratedContact = applyD1ContactSqlColumns(row);
    if (hydratedContact) contacts.push(hydratedContact);
  }

  const transactions: any[] = [];
  for (const row of txRows || []) {
    const hydratedTx = applyD1TransactionSqlColumns(row);
    if (hydratedTx) transactions.push(hydratedTx);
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
    const txUpdateSet = D1_TX_COLUMNS.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
    for (let i = 0; i < diff.txsToUpsert.length; i += D1_TX_BATCH_ROWS) {
      const chunk = diff.txsToUpsert.slice(i, i + D1_TX_BATCH_ROWS);
      // Use ON CONFLICT DO UPDATE so updating a transaction never triggers ON DELETE CASCADE on child tables
      const sql = `INSERT INTO transactions (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')} ON CONFLICT(id) DO UPDATE SET ${txUpdateSet};`;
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

    // Upsert normalized transaction child tables (Point 7) with automatic rollback on partial failure
    const prevTxsById = new Map<string, any>();
    if (Array.isArray(prevEntry?.transactions)) {
      for (const pt of prevEntry.transactions) {
        const ptid = String(pt?.id || '').trim();
        if (ptid) prevTxsById.set(ptid, pt);
      }
    }
    const txChildRes = await upsertD1TransactionChildren(ledgerKey, diff.txsToUpsert, prevTxsById);
    if (!txChildRes.ok) {
      return { ok: false, contactRowIdsToDelete: [], txRowIdsToDelete: [], accountRowIdsToDelete: [], tombstoneRowIdsToDelete: [] };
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
    ops.push(deleteD1TxChildrenByTxRowIds(chunk).catch(() => false));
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
 * Deletes all normalized contacts, transactions, user_accounts, ledger_tombstones & transaction child rows belonging to the given ledger keys.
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
    for (const tbl of D1_TX_CHILD_TABLES) {
      ops.push(queryCloudflareD1(`DELETE FROM ${tbl} WHERE ledger_key IN (${ph});`, chunk).catch(() => {}));
    }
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
    Promise.all(contactChunks.map((chunk) => fetchChildChunkWithRetry('contacts', 'ledger_key', chunk, D1_CONTACT_COLUMNS.join(', ')))),
    Promise.all(contactChunks.map((chunk) => fetchChildChunkWithRetry('transactions', 'ledger_key', chunk, D1_TX_COLUMNS.join(', ')))),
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

  // Hydrate normalized Point 7 child tables for all loaded transactions (works even when raw_data is NULL)
  const txRowEntries: Array<{ ledgerKey: string; txId: string; txRowId: string }> = [];
  for (const [lk, rowsForLedger] of txsByLedger.entries()) {
    for (const r of rowsForLedger) {
      let tid = String(r?.tx_id || '').trim();
      if (!tid && typeof r?.raw_data === 'string' && r.raw_data.trim()) {
        try {
          const parsedTx = JSON.parse(r.raw_data);
          tid = String(parsedTx?.id || '').trim();
        } catch {}
      }
      if (!tid && typeof r?.id === 'string' && r.id.includes('::')) {
        tid = r.id.slice(r.id.indexOf('::') + 2).trim();
      }
      if (tid) txRowEntries.push({ ledgerKey: lk, txId: tid, txRowId: makeD1ScopedRowId(lk, tid) });
    }
  }
  const txChildrenMap = txRowEntries.length > 0
    ? await hydrateD1TransactionChildren(txRowEntries.map((e) => e.txRowId))
    : new Map<string, D1TxChildrenBundle>();

  return parsedMetas.map(({ ledgerKey, meta }) => {
    const entry = ledgerKey.endsWith('_accounts_list')
      ? reconstructLedgerFromD1(meta, [], accountsByLedger.get(ledgerKey) || [])
      : reconstructLedgerFromD1(
          meta,
          contactsByLedger.get(ledgerKey) || [],
          txsByLedger.get(ledgerKey) || [],
          tombstonesByLedger.get(ledgerKey) || []
        );
    if (!ledgerKey.endsWith('_accounts_list') && Array.isArray(entry?.transactions) && txChildrenMap.size > 0) {
      entry.transactions = entry.transactions.map((tx: any) => {
        const tid = String(tx?.id || '').trim();
        const bundle = tid ? txChildrenMap.get(makeD1ScopedRowId(ledgerKey, tid)) : undefined;
        return bundle ? applyD1TxChildrenToTransaction(tx, bundle) : tx;
      });
    }
    return { ledgerKey, entry };
  });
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

function escapeD1LikePattern(value: string): string {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

export interface D1ContactsQueryOptions {
  limit?: number;
  offset?: number;
  isArchived?: boolean;
  isFriend?: boolean;
  search?: string;
}

export interface D1TransactionsQueryOptions {
  limit?: number;
  offset?: number;
  contactId?: string;
  status?: string;
  flowType?: string;
  isArchived?: boolean;
  settled?: boolean;
  search?: string;
  hydrateChildren?: boolean;
}

const D1_SEARCH_CATEGORY_LABELS: ReadonlyArray<{ key: string; labels: readonly string[] }> = [
  { key: 'general', labels: ['عام', 'general'] },
  { key: 'food & dining', labels: ['طعام ومطاعم', 'food & dining'] },
  { key: 'rent & utilities', labels: ['إيجار وفواتير', 'rent & utilities'] },
  { key: 'groceries', labels: ['بقالة وسوبرماركت', 'groceries', 'groceries & supermarket'] },
  { key: 'transport & uber', labels: ['مواصلات وتوصيل', 'مواصلات ونقل', 'transport & uber', 'transport & transit'] },
  { key: 'entertainment', labels: ['ترفيه وطلعات', 'ترفيه', 'entertainment'] },
  { key: 'shopping', labels: ['تسوق ومشتريات', 'shopping', 'shopping & purchases'] },
  { key: 'travel', labels: ['سفر ورحلات', 'سفر', 'travel'] },
  { key: 'loan & repayment', labels: ['تسليف وتسديد', 'قرض وسداد', 'loan & repayment'] },
  { key: 'other', labels: ['أخرى (مخصص)', 'أخرى', 'other'] },
];

function getMatchingD1CategoryKeys(tokenLower: string): string[] {
  // Require >= 2 chars and cap at 4 keys so bound parameters always stay safely under Cloudflare D1's 100-param limit
  if (!tokenLower || tokenLower.length < 2) return [];
  const keys: string[] = [];
  for (const entry of D1_SEARCH_CATEGORY_LABELS) {
    if (entry.labels.some((lbl) => lbl.includes(tokenLower))) {
      keys.push(entry.key);
      if (keys.length >= 4) break;
    }
  }
  return keys;
}

function tokenizeD1SearchQuery(rawQuery?: string, maxTokens: number = 6): string[] {
  const cleaned = String(rawQuery || '').trim().toLowerCase();
  if (!cleaned) return [];
  return cleaned.split(/\s+/).filter(Boolean).slice(0, maxTokens);
}

function buildD1ContactsWhere(ledgerKey: string, options: D1ContactsQueryOptions = {}): { whereSql: string; params: any[] } {
  const clauses: string[] = ['ledger_key = ?'];
  const params: any[] = [ledgerKey];
  if (options.isArchived !== undefined) {
    clauses.push('is_archived = ?');
    params.push(options.isArchived ? 1 : 0);
  }
  if (options.isFriend !== undefined) {
    // Align with UI isFriendContact(): verified/username-linked non-local contacts count as friends even if legacy is_friend=0
    const friendExpr = "(id NOT LIKE '%::c-online-local-%' AND id NOT LIKE '%::c-local-%' AND (is_friend = 1 OR (COALESCE(is_online_local, 0) = 0 AND (is_online_verified = 1 OR TRIM(COALESCE(linked_username, '')) != ''))))";
    clauses.push(options.isFriend ? friendExpr : `NOT ${friendExpr}`);
  }
  const tokens = tokenizeD1SearchQuery(options.search, 6);
  for (const tok of tokens) {
    const like = `%${escapeD1LikePattern(tok)}%`;
    const handleTok = tok.replace(/^@+/, '');
    const handleLike = handleTok ? `%${escapeD1LikePattern(handleTok)}%` : like;
    clauses.push(
      "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(linked_username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(phone, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(email, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(custom_category, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(notes, '')) LIKE ? ESCAPE '\\')"
    );
    params.push(like, handleLike, like, like, like, like);
  }
  return { whereSql: clauses.join(' AND '), params };
}

function buildD1TransactionsWhere(ledgerKey: string, options: D1TransactionsQueryOptions = {}): { whereSql: string; params: any[] } {
  const clauses: string[] = ['ledger_key = ?'];
  const params: any[] = [ledgerKey];
  if (options.contactId) {
    clauses.push('contact_id = ?');
    params.push(options.contactId);
  }
  if (options.status) {
    clauses.push('UPPER(status) = ?');
    params.push(String(options.status).trim().toUpperCase());
  }
  if (options.flowType) {
    clauses.push('UPPER(COALESCE(flow_type, \'\')) = ?');
    params.push(String(options.flowType).trim().toUpperCase());
  }
  if (options.isArchived !== undefined) {
    clauses.push('is_archived = ?');
    params.push(options.isArchived ? 1 : 0);
  }
  if (options.settled !== undefined) {
    clauses.push('settled = ?');
    params.push(options.settled ? 1 : 0);
  }
  // Max 4 tokens * (14 + max 4 catKeys) = 72 params + max 8 base/limit/offset = 80 <= 90 D1 safety ceiling
  const tokens = tokenizeD1SearchQuery(options.search, 4);
  for (const tok of tokens) {
    const like = `%${escapeD1LikePattern(tok)}%`;
    const handleTok = tok.replace(/^@+/, '');
    const handleLike = handleTok ? `%${escapeD1LikePattern(handleTok)}%` : like;
    const catKeys = getMatchingD1CategoryKeys(tok);
    const catExtraSql = catKeys.length > 0 ? ` OR LOWER(COALESCE(category, '')) IN (${catKeys.map(() => '?').join(', ')})` : '';
    clauses.push(
      `(LOWER(COALESCE(tx_id, id)) LIKE ? ESCAPE '\\' OR LOWER(contact_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(note, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(category, '')) LIKE ? ESCAPE '\\'${catExtraSql} OR LOWER(COALESCE(currency, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(original_currency, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(status, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(flow_type, '')) LIKE ? ESCAPE '\\' OR CAST(signed_amount AS TEXT) LIKE ? ESCAPE '\\' OR CAST(COALESCE(original_amount, 0) AS TEXT) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(sender_username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(target_username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(deleted_peer_username, '')) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM transaction_reasons tr WHERE tr.tx_row_id = transactions.id AND LOWER(tr.reason_text) LIKE ? ESCAPE '\\'))`
    );
    params.push(like, like, like, like);
    if (catKeys.length > 0) params.push(...catKeys);
    params.push(like, like, like, like, like, like, handleLike, handleLike, handleLike, like);
  }
  return { whereSql: clauses.join(' AND '), params };
}

/**
 * True SQL pagination & search helpers for normalized D1 contacts and transactions tables.
 */
export async function queryD1ContactsPage(
  ledgerKey: string,
  options: D1ContactsQueryOptions = {}
): Promise<any[] | null> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const { whereSql, params } = buildD1ContactsWhere(ledgerKey, options);
  params.push(limit, offset);
  const rows = await queryCloudflareD1(
    `SELECT ${D1_CONTACT_COLUMNS.join(', ')} FROM contacts WHERE ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?;`,
    params
  );
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => applyD1ContactSqlColumns(r))
    .filter(Boolean);
}

export async function countD1Contacts(
  ledgerKey: string,
  options: Omit<D1ContactsQueryOptions, 'limit' | 'offset'> = {}
): Promise<number | null> {
  const { whereSql, params } = buildD1ContactsWhere(ledgerKey, options);
  const rows = await queryCloudflareD1(
    `SELECT COUNT(*) AS cnt FROM contacts WHERE ${whereSql};`,
    params
  );
  if (!Array.isArray(rows)) return null;
  return Math.max(0, Number(rows[0]?.cnt ?? 0) || 0);
}

export async function searchD1Contacts(
  ledgerKey: string,
  query: string,
  options: Omit<D1ContactsQueryOptions, 'search'> = {}
): Promise<any[] | null> {
  return queryD1ContactsPage(ledgerKey, { ...options, search: query });
}

export async function queryD1TransactionsPage(
  ledgerKey: string,
  options: D1TransactionsQueryOptions = {}
): Promise<any[] | null> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const { whereSql, params } = buildD1TransactionsWhere(ledgerKey, options);
  params.push(limit, offset);
  const rows = await queryCloudflareD1(
    `SELECT ${D1_TX_COLUMNS.join(', ')} FROM transactions WHERE ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?;`,
    params
  );
  if (!Array.isArray(rows)) return null;
  const hydratedTxs = rows
    .map((r: any) => applyD1TransactionSqlColumns(r))
    .filter(Boolean) as any[];
  if (options.hydrateChildren && hydratedTxs.length > 0) {
    const txRowIds = hydratedTxs
      .map((tx) => String(tx?.id || '').trim())
      .filter(Boolean)
      .map((tid) => makeD1ScopedRowId(ledgerKey, tid));
    if (txRowIds.length > 0) {
      const childrenMap = await hydrateD1TransactionChildren(txRowIds);
      return hydratedTxs.map((tx) => {
        const tid = String(tx?.id || '').trim();
        const bundle = tid ? childrenMap.get(makeD1ScopedRowId(ledgerKey, tid)) : undefined;
        return bundle ? applyD1TxChildrenToTransaction(tx, bundle) : tx;
      });
    }
  }
  return hydratedTxs;
}

export async function countD1Transactions(
  ledgerKey: string,
  options: Omit<D1TransactionsQueryOptions, 'limit' | 'offset' | 'hydrateChildren'> = {}
): Promise<number | null> {
  const { whereSql, params } = buildD1TransactionsWhere(ledgerKey, options);
  const rows = await queryCloudflareD1(
    `SELECT COUNT(*) AS cnt FROM transactions WHERE ${whereSql};`,
    params
  );
  if (!Array.isArray(rows)) return null;
  return Math.max(0, Number(rows[0]?.cnt ?? 0) || 0);
}

export async function searchD1Transactions(
  ledgerKey: string,
  query: string,
  options: Omit<D1TransactionsQueryOptions, 'search'> = {}
): Promise<any[] | null> {
  return queryD1TransactionsPage(ledgerKey, {
    ...options,
    search: query,
    hydrateChildren: options.hydrateChildren ?? true,
  });
}

export async function summarizeD1Transactions(
  ledgerKey: string
): Promise<{ totalCount: number; settledCount: number; pendingCount: number; netBalanceUSD: number } | null> {
  const rows = await queryCloudflareD1(
    `SELECT
      COUNT(*) AS total_count,
      SUM(CASE WHEN settled = 1 OR UPPER(status) = 'SETTLED' THEN 1 ELSE 0 END) AS settled_count,
      SUM(CASE WHEN UPPER(status) IN ('PENDING', 'PENDING_APPROVAL') THEN 1 ELSE 0 END) AS pending_count,
      COALESCE(SUM(signed_amount), 0) AS net_balance_usd
    FROM transactions WHERE ledger_key = ?;`,
    [ledgerKey]
  );
  if (!Array.isArray(rows)) return null;
  const r = rows[0] || {};
  return {
    totalCount: Math.max(0, Number(r.total_count ?? 0) || 0),
    settledCount: Math.max(0, Number(r.settled_count ?? 0) || 0),
    pendingCount: Math.max(0, Number(r.pending_count ?? 0) || 0),
    netBalanceUSD: Number(r.net_balance_usd ?? 0) || 0,
  };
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
    if (Array.isArray(existingItemIds) && existingItemIds.length < 500) {
      itemRowIdsToDelete = existingItemIds
        .map((r: any) => String(r?.id || ''))
        .filter((id: string) => id && !keepItemRowIds.has(id));
    }
    if (Array.isArray(existingDelIds) && existingDelIds.length < 1000) {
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

  const fetchChunk = async (sql: string, chunk: any[], label: string): Promise<any[]> => {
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
          `SELECT user_key, raw_data FROM notification_items WHERE LOWER(user_key) IN (${ph}) ORDER BY created_at DESC LIMIT ?;`,
          [...chunk, 500],
          'notification_items'
        );
      })
    ),
    Promise.all(
      chunks.map((chunk) => {
        const ph = chunk.map(() => '?').join(', ');
        return fetchChunk(
          `SELECT user_key, notif_id, deleted_at FROM deleted_notifications WHERE LOWER(user_key) IN (${ph}) ORDER BY deleted_at DESC LIMIT ?;`,
          [...chunk, 1000],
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

/**
 * Counts normalized `notification_items` rows for a user key (returns null on D1 failure).
 */
export async function countD1NotificationItems(
  userKey: string,
  options: { unreadOnly?: boolean } = {}
): Promise<number | null> {
  const cleanKey = String(userKey || '').trim().toLowerCase().replace(/^@+/, '');
  if (!cleanKey) return 0;
  const unreadClause = options.unreadOnly ? ' AND is_read = 0' : '';
  const rows = await queryCloudflareD1(
    `SELECT COUNT(*) AS cnt FROM notification_items WHERE LOWER(user_key) = ?${unreadClause};`,
    [cleanKey]
  ).catch(() => null);
  if (!Array.isArray(rows) || !rows[0]) return null;
  const cnt = Number(rows[0].cnt ?? rows[0]['COUNT(*)'] ?? 0);
  return Number.isFinite(cnt) && cnt >= 0 ? cnt : 0;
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

export async function loadD1UserSecurityEvents(userId: string, maxLimit = 200): Promise<any[] | null> {
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (!cleanUid) return [];
  const limit = Math.max(1, Math.min(500, Math.floor(maxLimit || 200)));
  const rows = await queryCloudflareD1(
    'SELECT timestamp, device_signature, browser_key, ip, device_id, method, is_new_device_or_ip FROM user_security_events WHERE LOWER(user_id) = ? ORDER BY timestamp DESC LIMIT ?;',
    [cleanUid, limit]
  ).catch(() => null);
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r: any) => ({
      timestamp: Number(r.timestamp || 0),
      deviceSignature: String(r.device_signature || ''),
      ...(r.browser_key ? { browserKey: String(r.browser_key) } : {}),
      ip: String(r.ip || ''),
      deviceId: String(r.device_id || ''),
      method: r.method === 'OTP' ? 'OTP' : 'DIRECT',
      isNewDeviceOrIp: Number(r.is_new_device_or_ip || 0) !== 0,
    }))
    .reverse();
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
    'INSERT INTO batch_jobs (batch_key, owner_key, total_chunks, status, meta, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(batch_key) DO UPDATE SET owner_key = excluded.owner_key, total_chunks = excluded.total_chunks, status = excluded.status, meta = excluded.meta, expires_at = excluded.expires_at, updated_at = excluded.updated_at;',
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

export async function loadD1BatchJobWithItemsStatus(
  batchKey: string
): Promise<
  | {
      ok: true;
      job: { meta: any; ownerKey: string; totalChunks: number; status: string; items: Array<{ chunkIndex: number; payload: any; status: string }> } | null;
    }
  | { ok: false; reason: 'D1_ERROR' }
> {
  const cleanKey = String(batchKey || '').trim();
  if (!cleanKey) return { ok: true, job: null };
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
  if (!Array.isArray(jobRows) || !Array.isArray(itemRows)) {
    return { ok: false, reason: 'D1_ERROR' };
  }
  if (!jobRows[0]) return { ok: true, job: null };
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
    ok: true,
    job: {
      meta,
      ownerKey: String(job.owner_key || ''),
      totalChunks: Number(job.total_chunks || 0),
      status: String(job.status || 'PENDING'),
      items,
    },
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

// ============================================================================
// Normalized D1 Transaction Child Tables (Point 7)
//   transaction_repayments, transaction_extensions, transaction_modifications,
//   transaction_settlement_requests, transaction_reasons,
//   settlement_debt_links, transaction_fx_snapshots
// ============================================================================

export const D1_TX_CHILDREN_STORAGE_VERSION = 1;

export const D1_TX_CHILD_TABLES = [
  'transaction_repayments',
  'transaction_extensions',
  'transaction_modifications',
  'transaction_settlement_requests',
  'transaction_reasons',
  'settlement_debt_links',
  'transaction_fx_snapshots',
] as const;

const D1_TX_REPAY_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'repayment_id', 'settlement_tx_id',
  'payer_username', 'repayment_type', 'amount', 'paid_amount', 'currency',
  'payment_currency', 'debt_currency', 'exchange_rate', 'date', 'note',
  'is_waiver', 'raw_json', 'created_at',
] as const; // 19 cols -> 4 rows (76 params <= 90)
const D1_TX_REPAY_BATCH = Math.max(1, Math.floor(90 / D1_TX_REPAY_COLS.length));

const D1_TX_EXT_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'ext_id', 'is_pending',
  'actor_username', 'actor_role', 'previous_due_date', 'new_due_date',
  'requested_at', 'extended_at', 'reason', 'is_shortening', 'status',
  'raw_json', 'created_at',
] as const; // 17 cols -> 5 rows (85 params <= 90)
const D1_TX_EXT_BATCH = Math.max(1, Math.floor(90 / D1_TX_EXT_COLS.length));

const D1_TX_MOD_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'mod_id', 'is_pending',
  'actor_username', 'actor_role', 'previous_amount', 'new_amount', 'delta_amount',
  'currency', 'previous_currency', 'edit_kind', 'status',
  'requested_at', 'modified_at', 'reason', 'raw_json', 'created_at',
] as const; // 20 cols -> 4 rows (80 params <= 90)
const D1_TX_MOD_BATCH = Math.max(1, Math.floor(90 / D1_TX_MOD_COLS.length));

const D1_TX_SREQ_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'requested_by', 'requested_amount',
  'payment_currency', 'paid_amount', 'exchange_rate', 'status',
  'requested_at', 'settlement_tx_id', 'is_partial', 'raw_json', 'updated_at',
] as const; // 15 cols -> 6 rows (90 params <= 90)
const D1_TX_SREQ_BATCH = Math.max(1, Math.floor(90 / D1_TX_SREQ_COLS.length));

const D1_TX_REASON_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'reason_order', 'reason_text',
] as const; // 6 cols -> 15 rows (90 params <= 90)
const D1_TX_REASON_BATCH = Math.max(1, Math.floor(90 / D1_TX_REASON_COLS.length));

const D1_TX_LINK_COLS = [
  'id', 'settlement_tx_row_id', 'ledger_key', 'settlement_tx_id', 'debt_tx_id', 'link_kind', 'created_at',
] as const; // 7 cols -> 12 rows (84 params <= 90)
const D1_TX_LINK_BATCH = Math.max(1, Math.floor(90 / D1_TX_LINK_COLS.length));

const D1_TX_FX_COLS = [
  'id', 'tx_row_id', 'ledger_key', 'tx_id', 'currency_code', 'rate_from_usd', 'rate_type', 'created_at',
] as const; // 8 cols -> 11 rows (88 params <= 90)
const D1_TX_FX_BATCH = Math.max(1, Math.floor(90 / D1_TX_FX_COLS.length));

export interface D1TxChildrenBundle {
  repayments: any[];
  extensions: any[];
  pendingExtension: any | null;
  modifications: any[];
  pendingModification: any | null;
  pendingSettlement: any | null;
  reasons: string[];
  settledDebtIds: string[];
  fixedRatesFromUSD: Record<string, number>;
  fixedRateFromUSD?: number;
  settlementRateType?: string;
}

function stableShortHash(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 20);
}

export function extractTxChildParams(ledgerKey: string, tx: any): {
  txRowId: string;
  repayments: any[][];
  extensions: any[][];
  modifications: any[][];
  settlementRequests: any[][];
  reasons: any[][];
  debtLinks: any[][];
  fxSnapshots: any[][];
} {
  const now = Date.now();
  const txId = String(tx?.id || '').trim();
  const txRowId = makeD1ScopedRowId(ledgerKey, txId);

  const repayments: any[][] = [];
  const rawRepays = Array.isArray(tx?.repaymentHistory) && tx.repaymentHistory.length > 0
    ? tx.repaymentHistory
    : (Array.isArray(tx?.repayments) ? tx.repayments : []);
  const seenRepayIds = new Set<string>();
  rawRepays.forEach((rep: any, idx: number) => {
    if (!rep || typeof rep !== 'object') return;
    const repayId = String(rep.repaymentId || `rep_${idx}_${stableShortHash(JSON.stringify(rep))}`).trim();
    if (seenRepayIds.has(repayId)) return;
    seenRepayIds.add(repayId);
    repayments.push([
      `${txRowId}::rep::${repayId}`,
      txRowId,
      ledgerKey,
      txId,
      repayId,
      rep.settlementTxId ? String(rep.settlementTxId) : null,
      rep.payerUsername ? String(rep.payerUsername) : null,
      rep.type ? String(rep.type) : null,
      Number(rep.amount ?? 0),
      rep.paidAmount !== undefined && rep.paidAmount !== null ? Number(rep.paidAmount) : null,
      rep.currency ? String(rep.currency) : null,
      rep.paymentCurrency ? String(rep.paymentCurrency) : null,
      rep.debtCurrency ? String(rep.debtCurrency) : null,
      rep.exchangeRate !== undefined && rep.exchangeRate !== null ? Number(rep.exchangeRate) : null,
      String(rep.date || tx?.date || new Date(now).toISOString()),
      rep.note !== undefined && rep.note !== null ? String(rep.note) : null,
      rep.isWaiver ? 1 : 0,
      JSON.stringify(rep),
      toUnixMs(rep.date, now),
    ]);
  });

  const extensions: any[][] = [];
  const rawExts = Array.isArray(tx?.extensionHistory) ? tx.extensionHistory : [];
  const seenExtIds = new Set<string>();
  rawExts.forEach((ext: any, idx: number) => {
    if (!ext || typeof ext !== 'object' || !ext.newDueDate) return;
    const extId = String(ext.extId || `ext_${idx}_${stableShortHash(JSON.stringify(ext))}`).trim();
    if (seenExtIds.has(extId)) return;
    seenExtIds.add(extId);
    extensions.push([
      `${txRowId}::ext::${extId}`,
      txRowId,
      ledgerKey,
      txId,
      extId,
      0,
      ext.extendedBy ? String(ext.extendedBy) : null,
      null,
      ext.previousDueDate ? String(ext.previousDueDate) : null,
      String(ext.newDueDate),
      ext.requestedAt ? String(ext.requestedAt) : null,
      ext.extendedAt ? String(ext.extendedAt) : null,
      ext.reason !== undefined && ext.reason !== null ? String(ext.reason) : null,
      ext.isShortening ? 1 : 0,
      ext.status ? String(ext.status) : null,
      JSON.stringify(ext),
      toUnixMs(ext.extendedAt || ext.requestedAt, now),
    ]);
  });
  if (tx?.pendingExtension && typeof tx.pendingExtension === 'object' && tx.pendingExtension.newDueDate) {
    const pExt = tx.pendingExtension;
    const extId = String(pExt.extId || `pext_${stableShortHash(JSON.stringify(pExt))}`).trim();
    extensions.push([
      `${txRowId}::pext::${extId}`,
      txRowId,
      ledgerKey,
      txId,
      extId,
      1,
      pExt.requestedBy ? String(pExt.requestedBy) : null,
      pExt.requestedByRole ? String(pExt.requestedByRole) : null,
      tx?.dueDate ? String(tx.dueDate) : null,
      String(pExt.newDueDate),
      pExt.requestedAt ? String(pExt.requestedAt) : null,
      null,
      pExt.reason !== undefined && pExt.reason !== null ? String(pExt.reason) : null,
      pExt.isShortening ? 1 : 0,
      pExt.status ? String(pExt.status) : 'PENDING',
      JSON.stringify(pExt),
      toUnixMs(pExt.requestedAt, now),
    ]);
  }

  const modifications: any[][] = [];
  const rawMods = Array.isArray(tx?.amountModificationHistory) ? tx.amountModificationHistory : [];
  const seenModIds = new Set<string>();
  rawMods.forEach((mod: any, idx: number) => {
    if (!mod || typeof mod !== 'object') return;
    const modId = String(mod.modId || `mod_${idx}_${stableShortHash(JSON.stringify(mod))}`).trim();
    if (seenModIds.has(modId)) return;
    seenModIds.add(modId);
    modifications.push([
      `${txRowId}::mod::${modId}`,
      txRowId,
      ledgerKey,
      txId,
      modId,
      0,
      mod.modifiedBy ? String(mod.modifiedBy) : null,
      mod.modifiedByRole ? String(mod.modifiedByRole) : null,
      Number(mod.previousAmount ?? 0),
      Number(mod.newAmount ?? 0),
      Number(mod.deltaAmount ?? 0),
      String(mod.currency || tx?.originalCurrency || 'USD'),
      mod.previousCurrency ? String(mod.previousCurrency) : null,
      mod.editKind ? String(mod.editKind) : null,
      mod.status ? String(mod.status) : null,
      mod.requestedAt ? String(mod.requestedAt) : null,
      mod.modifiedAt ? String(mod.modifiedAt) : null,
      mod.reason !== undefined && mod.reason !== null ? String(mod.reason) : null,
      JSON.stringify(mod),
      toUnixMs(mod.modifiedAt || mod.requestedAt, now),
    ]);
  });
  if (tx?.pendingAmountModification && typeof tx.pendingAmountModification === 'object') {
    const pMod = tx.pendingAmountModification;
    const modId = String(pMod.modId || `pmod_${stableShortHash(JSON.stringify(pMod))}`).trim();
    modifications.push([
      `${txRowId}::pmod::${modId}`,
      txRowId,
      ledgerKey,
      txId,
      modId,
      1,
      pMod.requestedBy ? String(pMod.requestedBy) : null,
      pMod.requestedByRole ? String(pMod.requestedByRole) : null,
      Number(pMod.previousAmount ?? 0),
      Number(pMod.newAmount ?? 0),
      Number(pMod.deltaAmount ?? 0),
      String(pMod.currency || tx?.originalCurrency || 'USD'),
      pMod.previousCurrency ? String(pMod.previousCurrency) : null,
      'AMOUNT',
      pMod.status ? String(pMod.status) : 'PENDING',
      pMod.requestedAt ? String(pMod.requestedAt) : null,
      null,
      pMod.reason !== undefined && pMod.reason !== null ? String(pMod.reason) : null,
      JSON.stringify(pMod),
      toUnixMs(pMod.requestedAt, now),
    ]);
  }

  const settlementRequests: any[][] = [];
  if (tx?.pendingSettlement && typeof tx.pendingSettlement === 'object') {
    const ps = tx.pendingSettlement;
    settlementRequests.push([
      `${txRowId}::ps`,
      txRowId,
      ledgerKey,
      txId,
      String(ps.requestedBy || ''),
      Number(ps.requestedAmount ?? 0),
      ps.paymentCurrency ? String(ps.paymentCurrency) : null,
      ps.paidAmount !== undefined && ps.paidAmount !== null ? Number(ps.paidAmount) : null,
      ps.exchangeRate !== undefined && ps.exchangeRate !== null ? Number(ps.exchangeRate) : null,
      String(ps.status || 'PENDING'),
      String(ps.requestedAt || new Date(now).toISOString()),
      ps.settlementTxId ? String(ps.settlementTxId) : null,
      ps.isPartial ? 1 : 0,
      JSON.stringify(ps),
      toUnixMs(ps.requestedAt, now),
    ]);
  }

  const reasons: any[][] = [];
  if (Array.isArray(tx?.reasons)) {
    tx.reasons.forEach((r: any, idx: number) => {
      const text = String(r ?? '').trim();
      if (!text) return;
      reasons.push([
        `${txRowId}::r::${idx}`,
        txRowId,
        ledgerKey,
        txId,
        idx,
        text,
      ]);
    });
  }

  const debtLinks: any[][] = [];
  const seenDebtIds = new Set<string>();
  const addLink = (debtIdRaw: any, linkKind: string) => {
    const dId = String(debtIdRaw || '').trim();
    if (!dId || seenDebtIds.has(dId)) return;
    seenDebtIds.add(dId);
    debtLinks.push([
      `${txRowId}::dl::${dId}`,
      txRowId,
      ledgerKey,
      txId,
      dId,
      linkKind,
      now,
    ]);
  };
  if (Array.isArray(tx?.settledDebtIds)) {
    for (const dId of tx.settledDebtIds) addLink(dId, 'SETTLED_DEBT');
  }
  if (tx?.debtTransactionId) addLink(tx.debtTransactionId, 'DEBT_TX_ID');
  if (tx?.originalTxId && String(tx?.subType || '').toUpperCase() === 'SETTLEMENT') {
    addLink(tx.originalTxId, 'ORIGINAL_TX_ID');
  }

  const fxSnapshots: any[][] = [];
  const seenCurr = new Set<string>();
  const rateType = tx?.settlementRateType ? String(tx.settlementRateType) : null;
  if (tx?.fixedRatesFromUSD && typeof tx.fixedRatesFromUSD === 'object') {
    for (const [curr, rateVal] of Object.entries(tx.fixedRatesFromUSD)) {
      const code = String(curr || '').trim().toUpperCase();
      const num = Number(rateVal);
      if (!code || !Number.isFinite(num) || num <= 0 || seenCurr.has(code)) continue;
      seenCurr.add(code);
      fxSnapshots.push([
        `${txRowId}::fx::${code}`,
        txRowId,
        ledgerKey,
        txId,
        code,
        num,
        rateType,
        now,
      ]);
    }
  }
  if (typeof tx?.fixedRateFromUSD === 'number' && Number.isFinite(tx.fixedRateFromUSD) && tx.fixedRateFromUSD > 0) {
    const primCurr = String(tx?.originalCurrency || 'USD').trim().toUpperCase();
    if (primCurr && !seenCurr.has(primCurr)) {
      seenCurr.add(primCurr);
      fxSnapshots.push([
        `${txRowId}::fx::${primCurr}`,
        txRowId,
        ledgerKey,
        txId,
        primCurr,
        tx.fixedRateFromUSD,
        rateType,
        now,
      ]);
    }
  }

  return { txRowId, repayments, extensions, modifications, settlementRequests, reasons, debtLinks, fxSnapshots };
}

export async function deleteD1TxChildrenByTxRowIds(txRowIds: string[]): Promise<boolean> {
  const cleanIds = Array.from(new Set((txRowIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return true;
  let allOk = true;
  for (let i = 0; i < cleanIds.length; i += D1_IN_CHUNK_SIZE) {
    const chunk = cleanIds.slice(i, i + D1_IN_CHUNK_SIZE);
    const ph = chunk.map(() => '?').join(', ');
    const results = await Promise.all(
      D1_TX_CHILD_TABLES.map((tbl) => {
        const keyCol = tbl === 'settlement_debt_links' ? 'settlement_tx_row_id' : 'tx_row_id';
        return queryCloudflareD1(`DELETE FROM ${tbl} WHERE ${keyCol} IN (${ph});`, chunk).catch(() => null);
      })
    );
    if (results.some((r) => r === null)) allOk = false;
  }
  return allOk;
}

async function batchInsertRowsWithRetry(
  table: string,
  cols: readonly string[],
  batchSize: number,
  rows: any[][]
): Promise<boolean> {
  if (rows.length === 0) return true;
  const colList = cols.join(', ');
  const rowPh = `(${cols.map(() => '?').join(', ')})`;
  for (let i = 0; i < rows.length; i += batchSize) {
    const chunk = rows.slice(i, i + batchSize);
    const sql = `INSERT OR REPLACE INTO ${table} (${colList}) VALUES ${chunk.map(() => rowPh).join(', ')};`;
    const params = chunk.flat();
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      ok = (await queryCloudflareD1(sql, params)) !== null;
    }
    if (!ok) return false;
  }
  return true;
}

export async function upsertD1TransactionChildren(
  ledgerKey: string,
  txsToUpsert: any[],
  prevTxsById?: Map<string, any>
): Promise<{ ok: boolean; failedTable?: string; rolledBack?: boolean }> {
  const validTxs = (Array.isArray(txsToUpsert) ? txsToUpsert : []).filter((t) => t && typeof t === 'object' && String(t.id || '').trim());
  if (!ledgerKey || validTxs.length === 0) return { ok: true };

  const allRepays: any[][] = [];
  const allExts: any[][] = [];
  const allMods: any[][] = [];
  const allSReqs: any[][] = [];
  const allReasons: any[][] = [];
  const allLinks: any[][] = [];
  const allFx: any[][] = [];
  const touchedTxRowIds: string[] = [];

  for (const tx of validTxs) {
    const ex = extractTxChildParams(ledgerKey, tx);
    touchedTxRowIds.push(ex.txRowId);
    allRepays.push(...ex.repayments);
    allExts.push(...ex.extensions);
    allMods.push(...ex.modifications);
    allSReqs.push(...ex.settlementRequests);
    allReasons.push(...ex.reasons);
    allLinks.push(...ex.debtLinks);
    allFx.push(...ex.fxSnapshots);
  }

  // Delete stale child rows for touched transactions first, or on failure roll back completely
  const steps: Array<{ table: string; cols: readonly string[]; batch: number; rows: any[][] }> = [
    { table: 'transaction_repayments', cols: D1_TX_REPAY_COLS, batch: D1_TX_REPAY_BATCH, rows: allRepays },
    { table: 'transaction_extensions', cols: D1_TX_EXT_COLS, batch: D1_TX_EXT_BATCH, rows: allExts },
    { table: 'transaction_modifications', cols: D1_TX_MOD_COLS, batch: D1_TX_MOD_BATCH, rows: allMods },
    { table: 'transaction_settlement_requests', cols: D1_TX_SREQ_COLS, batch: D1_TX_SREQ_BATCH, rows: allSReqs },
    { table: 'transaction_reasons', cols: D1_TX_REASON_COLS, batch: D1_TX_REASON_BATCH, rows: allReasons },
    { table: 'settlement_debt_links', cols: D1_TX_LINK_COLS, batch: D1_TX_LINK_BATCH, rows: allLinks },
    { table: 'transaction_fx_snapshots', cols: D1_TX_FX_COLS, batch: D1_TX_FX_BATCH, rows: allFx },
  ];

  const hasAnyChild = steps.some((s) => s.rows.length > 0);
  const hadPrevChild = Boolean(
    prevTxsById && validTxs.some((t) => prevTxsById.has(String(t.id || '').trim()))
  );

  const restorePrevSnapshot = async () => {
    await deleteD1TxChildrenByTxRowIds(touchedTxRowIds).catch(() => false);
    if (!prevTxsById || prevTxsById.size === 0) return;
    const pRepays: any[][] = [];
    const pExts: any[][] = [];
    const pMods: any[][] = [];
    const pSReqs: any[][] = [];
    const pReasons: any[][] = [];
    const pLinks: any[][] = [];
    const pFx: any[][] = [];
    for (const tx of validTxs) {
      const prevTx = prevTxsById.get(String(tx.id || '').trim());
      if (!prevTx) continue;
      const ex = extractTxChildParams(ledgerKey, prevTx);
      pRepays.push(...ex.repayments);
      pExts.push(...ex.extensions);
      pMods.push(...ex.modifications);
      pSReqs.push(...ex.settlementRequests);
      pReasons.push(...ex.reasons);
      pLinks.push(...ex.debtLinks);
      pFx.push(...ex.fxSnapshots);
    }
    await Promise.all([
      batchInsertRowsWithRetry('transaction_repayments', D1_TX_REPAY_COLS, D1_TX_REPAY_BATCH, pRepays),
      batchInsertRowsWithRetry('transaction_extensions', D1_TX_EXT_COLS, D1_TX_EXT_BATCH, pExts),
      batchInsertRowsWithRetry('transaction_modifications', D1_TX_MOD_COLS, D1_TX_MOD_BATCH, pMods),
      batchInsertRowsWithRetry('transaction_settlement_requests', D1_TX_SREQ_COLS, D1_TX_SREQ_BATCH, pSReqs),
      batchInsertRowsWithRetry('transaction_reasons', D1_TX_REASON_COLS, D1_TX_REASON_BATCH, pReasons),
      batchInsertRowsWithRetry('settlement_debt_links', D1_TX_LINK_COLS, D1_TX_LINK_BATCH, pLinks),
      batchInsertRowsWithRetry('transaction_fx_snapshots', D1_TX_FX_COLS, D1_TX_FX_BATCH, pFx),
    ]).catch(() => {});
  };

  if (hadPrevChild) {
    // Clear old child rows for touched tx IDs before inserting so removed sub-records never linger
    const cleared = await deleteD1TxChildrenByTxRowIds(touchedTxRowIds);
    if (!cleared) {
      await restorePrevSnapshot();
      return { ok: false, failedTable: 'delete_stale_tx_children', rolledBack: true };
    }
    if (!hasAnyChild) {
      return { ok: true };
    }
  }

  for (const step of steps) {
    if (step.rows.length === 0) continue;
    const ok = await batchInsertRowsWithRetry(step.table, step.cols, step.batch, step.rows);
    if (!ok) {
      if (hadPrevChild) {
        await restorePrevSnapshot();
        return { ok: false, failedTable: step.table, rolledBack: true };
      }
      // On cold start nothing was deleted before inserts, so pre-existing rows remain intact
      return { ok: false, failedTable: step.table, rolledBack: false };
    }
  }

  if (!hadPrevChild) {
    // Cold-start reconciliation: delete only stale child rows not in the new keep-set after inserts succeeded
    const cleanIds = Array.from(new Set(touchedTxRowIds.map((id) => String(id || '').trim()).filter(Boolean)));
    for (const step of steps) {
      const keyCol = step.table === 'settlement_debt_links' ? 'settlement_tx_row_id' : 'tx_row_id';
      const keepIds = new Set(step.rows.map((r) => String(r[0] || '').trim()).filter(Boolean));
      const staleIds: string[] = [];
      for (let i = 0; i < cleanIds.length; i += D1_IN_CHUNK_SIZE) {
        const chunk = cleanIds.slice(i, i + D1_IN_CHUNK_SIZE);
        const ph = chunk.map(() => '?').join(', ');
        let existing: any[] | null = null;
        for (let attempt = 0; attempt < 2 && existing === null; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
          const res = await queryCloudflareD1(`SELECT id FROM ${step.table} WHERE ${keyCol} IN (${ph});`, chunk).catch(() => null);
          if (Array.isArray(res)) existing = res;
        }
        if (existing === null) {
          return { ok: false, failedTable: `cleanup_select_${step.table}`, rolledBack: false };
        }
        for (const r of existing) {
          const rid = String(r?.id || '').trim();
          if (rid && !keepIds.has(rid)) staleIds.push(rid);
        }
      }
      for (let i = 0; i < staleIds.length; i += D1_IN_CHUNK_SIZE) {
        const chunk = staleIds.slice(i, i + D1_IN_CHUNK_SIZE);
        const ph = chunk.map(() => '?').join(', ');
        let delOk = false;
        for (let attempt = 0; attempt < 2 && !delOk; attempt++) {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
          delOk = (await queryCloudflareD1(`DELETE FROM ${step.table} WHERE id IN (${ph});`, chunk).catch(() => null)) !== null;
        }
        if (!delOk) {
          return { ok: false, failedTable: `cleanup_delete_${step.table}`, rolledBack: false };
        }
      }
    }
  }

  return { ok: true };
}

export async function hydrateD1TransactionChildren(
  txRowIds: string[]
): Promise<Map<string, D1TxChildrenBundle>> {
  const cleanIds = Array.from(new Set((txRowIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  const result = new Map<string, D1TxChildrenBundle>();
  if (cleanIds.length === 0) return result;

  const ensureBundle = (txRowId: string): D1TxChildrenBundle => {
    let b = result.get(txRowId);
    if (!b) {
      b = {
        repayments: [],
        extensions: [],
        pendingExtension: null,
        modifications: [],
        pendingModification: null,
        pendingSettlement: null,
        reasons: [],
        settledDebtIds: [],
        fixedRatesFromUSD: {},
      };
      result.set(txRowId, b);
    }
    return b;
  };

  const fetchTableChunkWithRetry = async (table: string, keyCol: string, selectCols: string, chunk: string[]): Promise<any[]> => {
    const ph = chunk.map(() => '?').join(', ');
    const sql = `SELECT ${selectCols} FROM ${table} WHERE ${keyCol} IN (${ph});`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 80));
      const res = await queryCloudflareD1(sql, chunk).catch(() => null);
      if (Array.isArray(res)) return res;
    }
    const err: any = new Error(`Cloudflare D1 failed to hydrate ${table}`);
    err.statusCode = 503;
    err.retryable = true;
    throw err;
  };

  const chunks: string[][] = [];
  for (let i = 0; i < cleanIds.length; i += D1_IN_CHUNK_SIZE) {
    chunks.push(cleanIds.slice(i, i + D1_IN_CHUNK_SIZE));
  }

  const [repBatches, extBatches, modBatches, srBatches, rsnBatches, lnkBatches, fxBatches] = await Promise.all([
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_repayments', 'tx_row_id', 'tx_row_id, raw_json, amount, paid_amount, exchange_rate, date, repayment_id, settlement_tx_id, payer_username, repayment_type, currency, payment_currency, debt_currency, note, is_waiver', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_extensions', 'tx_row_id', 'tx_row_id, is_pending, raw_json', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_modifications', 'tx_row_id', 'tx_row_id, is_pending, raw_json', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_settlement_requests', 'tx_row_id', 'tx_row_id, raw_json', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_reasons', 'tx_row_id', 'tx_row_id, reason_order, reason_text', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('settlement_debt_links', 'settlement_tx_row_id', 'settlement_tx_row_id, debt_tx_id, link_kind', c))),
    Promise.all(chunks.map((c) => fetchTableChunkWithRetry('transaction_fx_snapshots', 'tx_row_id', 'tx_row_id, currency_code, rate_from_usd, rate_type', c))),
  ]);

  for (const rows of repBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      if (!k) continue;
      const b = ensureBundle(k);
      if (r.raw_json) {
        try { b.repayments.push(JSON.parse(String(r.raw_json))); continue; } catch {}
      }
      b.repayments.push({
        repaymentId: r.repayment_id,
        settlementTxId: r.settlement_tx_id || undefined,
        payerUsername: r.payer_username || undefined,
        type: r.repayment_type || undefined,
        amount: Number(r.amount),
        paidAmount: r.paid_amount !== null && r.paid_amount !== undefined ? Number(r.paid_amount) : undefined,
        currency: r.currency || undefined,
        paymentCurrency: r.payment_currency || undefined,
        debtCurrency: r.debt_currency || undefined,
        exchangeRate: r.exchange_rate !== null && r.exchange_rate !== undefined ? Number(r.exchange_rate) : undefined,
        date: r.date,
        note: r.note || undefined,
        isWaiver: Boolean(r.is_waiver),
      });
    }
  }
  for (const rows of extBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      if (!k || !r.raw_json) continue;
      try {
        const parsed = JSON.parse(String(r.raw_json));
        const b = ensureBundle(k);
        if (Number(r.is_pending) === 1) b.pendingExtension = parsed;
        else b.extensions.push(parsed);
      } catch {}
    }
  }
  for (const rows of modBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      if (!k || !r.raw_json) continue;
      try {
        const parsed = JSON.parse(String(r.raw_json));
        const b = ensureBundle(k);
        if (Number(r.is_pending) === 1) b.pendingModification = parsed;
        else b.modifications.push(parsed);
      } catch {}
    }
  }
  for (const rows of srBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      if (!k || !r.raw_json) continue;
      try { ensureBundle(k).pendingSettlement = JSON.parse(String(r.raw_json)); } catch {}
    }
  }
  const reasonTemp = new Map<string, Array<{ order: number; text: string }>>();
  for (const rows of rsnBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      if (!k || !r.reason_text) continue;
      if (!reasonTemp.has(k)) reasonTemp.set(k, []);
      reasonTemp.get(k)!.push({ order: Number(r.reason_order || 0), text: String(r.reason_text) });
    }
  }
  for (const [k, arr] of reasonTemp.entries()) {
    arr.sort((a, b) => a.order - b.order);
    ensureBundle(k).reasons = arr.map((x) => x.text);
  }
  for (const rows of lnkBatches) {
    for (const r of rows) {
      const k = String(r?.settlement_tx_row_id || '');
      const dId = String(r?.debt_tx_id || '').trim();
      if (!k || !dId) continue;
      const b = ensureBundle(k);
      if (r.link_kind === 'DEBT_TX_ID' || !b.settledDebtIds.includes(dId)) {
        if (!b.settledDebtIds.includes(dId)) b.settledDebtIds.push(dId);
      }
    }
  }
  for (const rows of fxBatches) {
    for (const r of rows) {
      const k = String(r?.tx_row_id || '');
      const code = String(r?.currency_code || '').trim().toUpperCase();
      const rate = Number(r?.rate_from_usd);
      if (!k || !code || !Number.isFinite(rate) || rate <= 0) continue;
      const b = ensureBundle(k);
      b.fixedRatesFromUSD[code] = rate;
      if (r.rate_type && !b.settlementRateType) b.settlementRateType = String(r.rate_type);
    }
  }

  return result;
}

export function applyD1TxChildrenToTransaction<T extends Record<string, any>>(
  tx: T,
  bundle: D1TxChildrenBundle,
  options: { authoritative?: boolean } = {}
): T {
  const authoritative = Boolean(options.authoritative);
  const out: any = { ...tx };
  if (bundle.repayments.length > 0) out.repaymentHistory = bundle.repayments;
  else if (authoritative) delete out.repaymentHistory;

  if (bundle.extensions.length > 0) out.extensionHistory = bundle.extensions;
  else if (authoritative) delete out.extensionHistory;

  if (bundle.pendingExtension) out.pendingExtension = bundle.pendingExtension;
  else if (authoritative) delete out.pendingExtension;

  if (bundle.modifications.length > 0) out.amountModificationHistory = bundle.modifications;
  else if (authoritative) delete out.amountModificationHistory;

  if (bundle.pendingModification) out.pendingAmountModification = bundle.pendingModification;
  else if (authoritative) delete out.pendingAmountModification;

  if (bundle.pendingSettlement) out.pendingSettlement = bundle.pendingSettlement;
  else if (authoritative) delete out.pendingSettlement;

  if (bundle.reasons.length > 0) out.reasons = bundle.reasons;
  else if (authoritative) delete out.reasons;

  if (bundle.settledDebtIds.length > 0) out.settledDebtIds = bundle.settledDebtIds;
  else if (authoritative) delete out.settledDebtIds;

  if (Object.keys(bundle.fixedRatesFromUSD).length > 0) {
    out.fixedRatesFromUSD = authoritative
      ? { ...bundle.fixedRatesFromUSD }
      : { ...(tx.fixedRatesFromUSD || {}), ...bundle.fixedRatesFromUSD };
    const primCurr = String(tx?.originalCurrency || 'USD').trim().toUpperCase();
    if (bundle.fixedRatesFromUSD[primCurr] !== undefined && out.fixedRateFromUSD === undefined) {
      out.fixedRateFromUSD = bundle.fixedRatesFromUSD[primCurr];
    }
  } else if (authoritative) {
    delete out.fixedRatesFromUSD;
    delete out.fixedRateFromUSD;
  }

  if (bundle.settlementRateType && !out.settlementRateType) {
    out.settlementRateType = bundle.settlementRateType;
  }
  return out as T;
}
