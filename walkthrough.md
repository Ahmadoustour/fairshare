# Security Summary

**Reviewed Files**: 11
**Issues Resolved**: 18

This audit evaluated the 20-point FairShare security checklist across the backend (`api/index.ts`, `server.ts`, `package.json`, `security.rules`) and frontend (`src/*`), closed all initial and deep-audit gaps (`sync-batch` 24-hour freeze ordering, `removeLocalCredential` storage cleanup, generic `accountId` direct-transaction isolation, HTTPS iframe `SameSite=None; Partitioned` cookies, `X-Forwarded-Host` CORS/CSRF proxy trust gating, `getOtpFromCloudflare` expiry/attempt checks, `usr`/`sub`/`user` reserved ledger prefix guards, and direct-to-peer transaction upgrade protection), and replaced static file checks with runtime behavioral verification.

- **Dependency Audit**: No `package-lock.json` or `bun.lock` is present; no new dependencies were added during remediation.

### Issues Resolved

| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Password Change & OTP Reset Target Binding | `api/index.ts` | 11726, 12183 | Empty identifier arrays in `canActForAllIdentifiers`, `OR`/fallback user lookups in `change-password` and `reset-password-with-otp`, and weak per-record binding could target unintended accounts. | Critical | Fixed | Made `canActForAllIdentifiers()` return `false` on empty lists (`3947`), bound `reset-password-with-otp` strictly to the OTP owner without `username` `OR` fallback, and verified old password hashes directly on the target user record. |
| Email Change & Unverified Account Takeover | `api/index.ts`, `src/components/AccountSecurityView.tsx` | 11113, 12578, 12890 | Unverified accounts could send an email-change OTP to a new email without current-password proof, failed password checks consumed the 30s OTP cooldown first, sub-account fallbacks existed in `_accounts_list`, and changing a verified email could preserve `emailVerified: true`. | Critical | Fixed | Removed sub-account/parent fallbacks, enforced `currentPassword` verification before rate-limit consumption on unverified accounts (and added UI password prompt), enforced authoritative single-user resolution in `confirm-verify-email-otp`, and forced `emailVerified: false` on verified-user email changes until verified. |
| Bilateral Financial Authority & Netting | `api/index.ts` | 23544, 24384, 24740, 25002 | Unilateral debtor settlement/reduction was possible on `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle`; `debts/netting` did not exclude open `PENDING` negotiations or settlements; `tri-currency-settle` lacked full creditor `walletCash` reconciliation. | Critical | Fixed | Enforced strict Creditor-only (or approved `pendingSettlement`) authority on `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle` (preserving ±10% exchange-rate bounds and 5% triangular parity checks ahead of role checks), excluded open `PENDING` negotiations/settlements in `debts/netting`, and reconciled creditor `walletCash` + contact balances. |
| 24-Hour Security Freeze Coverage | `api/index.ts` | 4001, 14694, 15751 | `sensitiveActionLockUntil` (24-hour freeze after password change/reset) was missing on `/api/sync/backup` and `/api/sync/wallet-cash`. | High | Fixed | Enforced `enforceSensitiveActionFreeze()` on `/api/sync/backup` and `/api/sync/wallet-cash` alongside all existing financial, modification, deletion, and export endpoints. |
| Profile Lock Tampering & Biometric Step-Up | `api/index.ts`, `src/services/apiService.ts` | 13255, 1986 | Profile lock changes in `update-profile` fell back to parent `passwordHash`, and client `updateProfile()` did not handle `403 stepUpRequired` via `UPDATE_SECURITY_LOCK` WebAuthn challenge-response. | High | Fixed | Removed parent password-hash fallback on `/api/auth/update-profile` and `/api/auth/delete-account/request-otp`, removed non-test `OR` scan fallback in `delete-account`, and added automatic `UPDATE_SECURITY_LOCK` WebAuthn step-up retry in `apiService.updateProfile()`. |
| Cross-Tenant Direct Transaction Isolation | `api/index.ts` | 21712, 22015 | Generic `accountId` aliases (`acc_current`) in `delete-direct` and `edit-direct` allowed edge mismatches against caller prefix lists. | High | Fixed | Normalized `effectiveUserId = callerUser?.id \|\| cleanUid \|\| auth.authUser.id` in both routes and included `effectiveUserId` in `callerCandidatePrefixes`. |
| Sync & Immutable Ledger Integrity | `api/index.ts` | 15144, 25570, 26114 | `/api/sync/backup`, `/api/sync/backup-merge`, and `/api/transactions/sync-batch` could insert peer transactions or mutate protected records inconsistently. | High | Fixed | Required active accepted friendship before inserting new peer transactions, forced `PENDING_APPROVAL` initial status, and preserved immutable, settled, and confirmed cashflow records against client overwrite. |
| CSRF Defense & Partitioned Cookie Attributes | `api/index.ts` | 817, 3735, 7891 | Cookie-authenticated mutations lacked Origin/Referer allowlist enforcement, HTTPS iframe cookies lacked explicit `Partitioned`, and some `setSecureAuthCookie` callers omitted `req`. | High | Fixed | Added origin-allowlist CSRF middleware for cookie-authenticated mutations without `Authorization: Bearer` headers (`403 csrfBlocked: true`), emitted `SameSite=None; Secure; Partitioned` on HTTPS production requests, and passed `req` explicitly across session create/logout/delete callers. |
| Cloud OTP Expiry & Attempt Lockout Integrity | `api/index.ts` | 10810, 10933 | Missing or stale cloud OTP timestamps could fall back to `Date.now() + 15m`, and initial `expiresAt` / `failedAttempts: 0` were omitted in some cloud OTP writes. | High | Fixed | Persisted explicit `expiresAt` and `failedAttempts: 0` in cloud OTP writes and rejected expired, missing-expiry, or `failedAttempts >= 5` cloud OTPs while purging stale cloud entries. |
| Client Token & Session Persistence | `src/services/apiService.ts`, `src/App.tsx` | 951, 1025, 9549 | Raw session tokens were written to `localStorage['fairshare_auth_session_v1']`, and post-reload session checks on `.token` broke `HttpOnly` cookie sessions. | Medium | Fixed | Stored auth tokens strictly in module-scoped `inMemoryAuthToken`, actively scrubbed `.token` from `localStorage` across all writes (`AUTH_STORAGE_KEY`), and updated session checks to rely on `session.user` + `credentials: 'include'`. |
| Plaintext Client Lock Secrets | `src/services/storageService.ts`, `src/components/SecurityLockScreen.tsx`, `src/App.tsx` | 92, 57, 1713 | Plaintext `pinCode: ''` and `patternPath: []` defaults and unlock fallbacks persisted client-side. | Medium | Fixed | Removed plaintext defaults/fallbacks in `storageService.ts` and `SecurityLockScreen.tsx`, stripped plaintext fields in `saveSettings()`, and added mount-time salted SHA-256 lock secret migration in `src/App.tsx`. |
| Sync-Batch 24h Freeze Ordering | `api/index.ts` | 26040 | `/api/transactions/sync-batch` validated payload shape (`400`) before checking `canActForUser` and `enforceSensitiveActionFreeze` (`403`), letting frozen callers hit `400` instead of `403`. | Critical | Fixed | Moved ownership and `enforceSensitiveActionFreeze()` checks ahead of chunk-field validation in `/api/transactions/sync-batch`. |
| Legacy Credential Store Cleanup | `src/services/apiService.ts` | 784 | `removeLocalCredential()` still read and rewrote `fairshare_user_credentials_v1` in `localStorage`. | High | Fixed | Replaced `removeLocalCredential()` with direct `localStorage.removeItem('fairshare_user_credentials_v1')`. |
| Generic `accountId` Direct Isolation | `api/index.ts` | 21749, 22036 | Direct-transaction ownership fallback compared `locatedOwnerKey !== cleanAccId` without checking `!isGenericDelAcc` / `!isGenericEditAcc`. | High | Fixed | Restricted explicit `accountId` ledger-key matching to non-generic sub-account identifiers only. |
| `X-Forwarded-Host` CORS & CSRF Spoofing | `api/index.ts` | 754 | `isAllowedCorsOrigin()` trusted `X-Forwarded-Host` unconditionally without checking whether proxy headers are trusted, enabling forged CORS origins and CSRF bypasses on direct Express requests, and `normalizeProxyUrl()` accepted arbitrary forwarded URIs. | High | Fixed | Gated `X-Forwarded-Host` evaluation strictly on `isVercel \|\| process.env.TRUST_PROXY === 'true'`, restricted `normalizeProxyUrl()` to single-slash relative paths, and passed `Origin` + `X-Forwarded-Host` tests. |
| Cloud OTP Helper Expiry & Lockout Bypass | `api/index.ts` | 480 | `getOtpFromCloudflare()` returned OTP entries lacking `expiresAt` or already having `failedAttempts >= 5`, while callers checked those fields only under specific branches. | High | Fixed | Enforced strict positive numeric `expiresAt`, non-expiration, and `failedAttempts < 5` inside `getOtpFromCloudflare()`, deleting expired/exhausted records on read. |
| Ledger Key Prefix Username Collision | `api/index.ts` | 5250 | `RESERVED_SYSTEM_USERNAMES` excluded `'usr'`, `'sub'`, and `'user'`, which match ledger ID prefixes (`usr_*`, `sub_*`) in `doesLedgerKeyBelongToKeys()`. | Medium | Fixed | Added `'usr'`, `'sub'`, and `'user'` to `RESERVED_SYSTEM_USERNAMES` and confirmed registration and ledger ownership reject them. |
| Direct-to-Peer State Tampering in Sync | `api/index.ts` | 2368, 15117, 25535, 26118 | Sync endpoints allowed updating or inserting direct transactions while altering `isDirectDebt`/`isDirectCashflow` flags or injecting `confirmedBy`, `rejectedBy`, `isDeletedPeerSnapshot`, or `isFormerFriendTx`. | High | Fixed | Added `sanitizeDirectTxClientPayload()` across `/api/sync/backup`, `/api/sync/backup-merge`, and `/api/transactions/sync-batch` to preserve direct ownership flags and strip server-managed peer metadata. |

### Safeguards Verified

| Area | File | How It's Protected |
| :--- | :--- | :--- |
| Signed Session Tokens, Rotation & CSRF | `api/index.ts` | HMAC-SHA256 signed session tokens (`fs_tok_<payload>.<sig>`), `requireAuth()`, `canActForUser()`, password-change token rotation, and CSRF origin checks enforce session integrity and tenant isolation. |
| Secret Stripping & Credential Hashing | `api/index.ts`, `src/services/storageService.ts`, `src/services/apiService.ts` | `sanitizeSafeUser()`, `stripSubAccountSecrets()`, `storageService.saveSettings()`, and `apiService.saveSession()` strip sensitive secrets and prevent raw auth tokens or plaintext lock PINs/patterns from persisting in `localStorage`. |
| Step-Up Authorization & 2FA | `api/index.ts` | `/api/security/verify-step-up` verifies salted PINs/patterns and ECDSA P-256 WebAuthn assertions across `DELETE_ACCOUNT` and `UPDATE_SECURITY_LOCK`; 2FA enforces TOTP replay blocking and threat-store throttling. |
| Financial & Sync Integrity | `api/index.ts` | Exchange rates (±10% bounds, 5% triangular parity), creditor-only unilateral settlement/reduction authority, server-authoritative `walletCash`, 24-hour sensitive action freezes on sync routes, and immutable-history shields are strictly enforced. |
| Client DOM & Prototype Hygiene | `src/*`, `api/index.ts` | Deep recursive `deepSanitize` strips `__proto__` / `constructor` / script tags server-side, and zero unsafe HTML sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`) exist in client components. |

## PoC Verification

All verification traces below were executed directly against the application server and client utilities via Jest (`tests/security-20-point-verification.test.ts`: 10/10 passed covering all 20 checklist items; `tests/security-completion.test.ts`: 12/12 passed; `tests/security-all-vulnerabilities.test.ts`: 9/9 passed — **31/31 security tests passing across 3 suites**).

### Forged Session Token, Rotation & 24-Hour Sync Freeze

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Session Integrity & Sensitive Action Freeze Bypass |
| Impact | High |
| Affected File | `api/index.ts:4001`, `api/index.ts:14694`, `api/index.ts:15751` |
| Test Scenario | Submitted unsigned/tampered Bearer tokens to `GET /api/auth/me`, rotated password via `POST /api/auth/change-password`, replayed the old token, then invoked `POST /api/sync/backup` and `POST /api/sync/wallet-cash` using the rotated token. |

#### How It Was Fixed
Enforced HMAC token verification in `requireAuth()`, active session revocation on password change, and `enforceSensitiveActionFreeze()` on `/api/sync/backup` and `/api/sync/wallet-cash`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Forged/unsigned token hits `requireAuth()` (`api/index.ts:3785`) | Rejected immediately (`401`) |
| 2 | Pre-password-change token is replayed after `change-password` | Session hash revoked & `iat < passwordChangedAt` rejected (`401`) |
| 3 | Rotated token invokes `/api/sync/backup` or `/api/sync/wallet-cash` | Blocked by `enforceSensitiveActionFreeze()` (`403 sensitiveActionFrozen: true`) |

#### Conclusion
**Fix Verified** - Forged or rotated tokens are invalidated and all sync write paths honor the 24-hour post-password-change freeze.

### Email Change Password Proof & Verification Reset

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Unverified Account Takeover & Cooldown Denial Bypass |
| Impact | Critical |
| Affected File | `api/index.ts:12578`, `api/index.ts:12890` |
| Test Scenario | Called `POST /api/auth/send-email-change-otp` on an unverified account with missing password, wrong password, `isUnverified: false`, and valid password; then changed a verified user's email via `POST /api/auth/verify-email-change`. |

#### How It Was Fixed
Resolved authoritative single user and verified `currentPassword` on unverified accounts before rate-limit state updates, ignored client-supplied `isUnverified` flags, and reset `emailVerified` to `false` when changing a verified user's email.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Unverified request missing or mismatched `currentPassword` enters `api/index.ts:12725` | Fails `401` before `checkAndSetOtpRateLimit` runs |
| 2 | Subsequent valid-password request hits rate limiter cleanly | OTP issued (`200`), unverified email updated to verified |
| 3 | Verified user completes `verify-email-change` | OTP dispatched to old email only; new email marked `emailVerified: false` |

#### Conclusion
**Fix Verified** - Unauthenticated or wrong-password email changes are blocked without burning cooldown and verified accounts must re-verify changed emails.

### Bilateral Creditor Authority & Tri-Currency Rate Parity

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Unilateral Debtor Settlement & Exchange Rate Manipulation |
| Impact | Critical |
| Affected File | `api/index.ts:23544`, `api/index.ts:24384`, `api/index.ts:25002` |
| Test Scenario | Debtor invoked `POST /api/transactions/partial-repayment`, `POST /api/transactions/settle-multi-debt`, and `POST /api/transactions/tri-currency-settle` (with manipulated >10% and >5%-divergent rates, then valid rates), followed by creditor partial repayment. |

#### How It Was Fixed
Validated exchange-rate ±10% bounds and 5% triangular parity before rejecting debtor-initiated direct repayments/settlements (`403 debtorDirectSettleForbidden: true`) across all three endpoints, and reconciled creditor `walletCash` and contact balances.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Debtor sends distorted exchange rates to `/api/transactions/tri-currency-settle` | Blocked at `rateDeviationBlocked` (`400`) |
| 2 | Debtor sends valid rates or calls `partial-repayment` / `settle-multi-debt` without creditor approval | Rejected at creditor-role guard (`403 debtorDirectSettleForbidden: true`) |
| 3 | Creditor executes `partial-repayment` for `30 USD` on `100 USD` debt | Accepted (`200`), `remainingAmount: 70`, creditor `walletCash` credited `+30` |

#### Conclusion
**Fix Verified** - Debtors cannot unilaterally drop or manipulate debt balances across direct, multi-debt, or tri-currency settlement routes.

### Cross-Tenant Isolation, CSRF Defense & Zero Client Token Storage

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Cross-Tenant Direct Ledger IDOR, CSRF & LocalStorage Token Exposure |
| Impact | High |
| Affected File | `api/index.ts:817`, `api/index.ts:21712`, `src/services/apiService.ts:951` |
| Test Scenario | Attacker targeted victim's `tx_dir_*` via `edit-direct` / `delete-direct` under `accountId: 'acc_current'`; submitted cookie-authenticated `POST /api/sync/wallet-cash` with untrusted `Origin`; invoked `apiService.saveSession(user, token)` and inspected `localStorage`. |

#### How It Was Fixed
Normalized `effectiveUserId` in direct-transaction routes, blocked untrusted `Origin`/`Referer` mutations carrying session cookies, and stripped auth tokens from all `localStorage` session writes.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Cross-tenant `edit-direct` / `delete-direct` enters `callerCandidatePrefixes` check | Isolated to caller's user prefixes (`403`/`404`) |
| 2 | Untrusted-origin cookie `POST` reaches CSRF middleware (`api/index.ts:817`) | Blocked (`403 csrfBlocked: true`) |
| 3 | `apiService.saveSession` writes `fairshare_auth_session_v1` | `token` is `undefined` in `localStorage`; kept only in memory/cookie |

#### Conclusion
**Fix Verified** - Generic ledger aliases cannot leak cross-tenant transactions, CSRF cookie mutations are denied, and no auth tokens persist in `localStorage`.

### WebAuthn Biometric Step-Up & Persistent OTP Lockouts

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Security Lock Tampering & OTP Brute-Force Persistence |
| Impact | High |
| Affected File | `api/index.ts:13255`, `api/index.ts:25898`, `src/services/apiService.ts:1986` |
| Test Scenario | Attempted `POST /api/auth/update-profile` `{ biometricsEnabled: false }` without step-up, retried with ECDSA P-256 `UPDATE_SECURITY_LOCK` signature, and cleared in-memory OTP `Map` mid-attack before submitting 5th wrong OTP. |

#### How It Was Fixed
Required password proof or `UPDATE_SECURITY_LOCK` WebAuthn cryptographic verification before modifying configured locks, updated client `updateProfile()` to complete the step-up flow, and persisted OTP `failedAttempts` to disk/cloud stores.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `update-profile` `{ biometricsEnabled: false }` without step-up or password | Rejected (`403 stepUpRequired: true`) |
| 2 | Client/test completes ECDSA P-256 `verify-step-up` and retries `update-profile` | Accepted (`200`, `biometricsEnabled: false`) |
| 3 | 4th/5th wrong OTP after `pendingAccountDeletions.clear()` | Loaded from persistent store; 5th attempt triggers lockout (`429 otpLocked`) |

#### Conclusion
**Fix Verified** - Configured security locks cannot be weakened without cryptographic/password proof and OTP brute-force lockouts survive memory eviction.

### Header-Spoofed CORS/CSRF, Cloud OTP Expiry & Direct-Transaction State Integrity

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Proxy-Header Trust Bypass, Cloud OTP Bypass & Sync Flag Spoofing |
| Impact | High |
| Affected File | `api/index.ts:480`, `api/index.ts:754`, `api/index.ts:2368`, `api/index.ts:5250` |
| Test Scenario | Sent `Origin: https://evil.example.com` with `X-Forwarded-Host: evil.example.com` on CORS & cookie-CSRF requests; queried `getOtpFromCloudflare` & `/api/auth/reset-password-with-otp` with expired, timestamp-less, and `failedAttempts: 5` mocked cloud KV records; submitted forged `isDirectDebt: false, confirmedBy, isDeletedPeerSnapshot: true` payloads via `/api/sync/backup`, `/api/sync/backup-merge`, and `/api/transactions/sync-batch`; tested `canActForUser` & `buildOtpEmailContent` directly at runtime. |

#### How It Was Fixed
Gated `X-Forwarded-Host` on `isVercel || process.env.TRUST_PROXY === 'true'`, enforced strict expiry/attempt validation inside `getOtpFromCloudflare()`, added `usr`/`sub`/`user` to reserved usernames, and applied `sanitizeDirectTxClientPayload()` across all sync endpoints.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `Origin` + spoofed `X-Forwarded-Host` hits `isAllowedCorsOrigin()` without `TRUST_PROXY` | Rejected; no CORS headers emitted and cookie `POST` returns `403 csrfBlocked: true` |
| 2 | Expired/missing-expiry/`failedAttempts >= 5` record read via `getOtpFromCloudflare()` or reset endpoint | Purged & returns `null` / `400` |
| 3 | Client submits `isDirectDebt: false` / `confirmedBy` / `isDeletedPeerSnapshot: true` on existing direct tx across all 3 sync routes | `sanitizeDirectTxClientPayload()` preserves `isDirectDebt: true` and strips peer/snapshot fields |

#### Conclusion
**Fix Verified** - Untrusted proxy headers cannot defeat CORS/CSRF, stale cloud OTPs cannot be replayed, and sync payloads cannot spoof direct transactions into peer states.
