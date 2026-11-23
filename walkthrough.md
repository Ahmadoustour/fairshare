# Security Audit Walkthrough & Verification

# Security Summary

This audit evaluated all 17 security findings reported for FairShare against the imported codebase (`Ahmadoustour/fairshare`), distinguished controls already implemented in the repository from remaining concrete gaps, remediated every remaining gap, and verified the behavior with executable tests.

- **Dependency Lockfile Note**: `package-lock.json` is not present in the workspace root (`bun.lock` and `package.json` are present), so `npm audit` against an npm lockfile does not apply in this environment.

## Issues Resolved

| Area | Residual Gap Found | Remediation Implemented |
| :--- | :--- | :--- |
| Email Verification State Integrity | `/api/auth/send-email-change-otp` accepted client-supplied `isUnverified: false` to auto-mark unverified accounts as `emailVerified: true` without OTP verification, and `/api/auth/verify-email-change` cloud fallback trusted `req.body.isUnverified`. | Derived `accountIsUnverified` strictly from the authoritative server user record (`!Boolean(user.emailVerified)`), removed auto-verification on OTP request, and derived cloud fallback state from the server user record (`api/index.ts`). |
| Sub-Account Reset Verification | `/api/auth/send-reset-otp` defaulted missing sub-account `emailVerified` metadata to `true` (`Boolean(subAcc.emailVerified ?? true)`). | Changed sub-account hydration to `Boolean(subAcc.emailVerified)` so unverified sub-accounts cannot trigger password resets (`api/index.ts`). |
| Persistent OTP Brute-Force Lockout | Pending email-change and account-deletion challenges existed only in in-memory `Map` stores, and failed attempt counters (`< 5`) were not persisted to disk/KV across restarts in email-verification, registration, password-reset, email-change, and deletion handlers. | Added split-directory (`pending_email_changes`, `pending_deletions`) and Cloudflare KV persistence (`fairshare_pechg:`, `fairshare_pdel:`), persisted `failedAttempts` on every failed attempt, checked KV fallbacks, and purged all alias keys plus cloud OTP records upon expiration or reaching 5 failed attempts (`api/index.ts`). |
| Account Deletion Step-Up Alignment | `/api/security/verify-step-up` `allowedActions` omitted `'DELETE_ACCOUNT'`, blocking step-up token issuance for users with PIN/pattern/biometric locks during account deletion. | Added `'DELETE_ACCOUNT'` to `allowedActions` in `/api/security/verify-step-up` (`api/index.ts`). |
| Cross-Tenant Ledger Scoping | `/api/sync/backup`, `/api/sync/wallet-cash`, and `/api/transactions/delete-direct` included generic account identifiers (`acc_current`, `acc_main`) in candidate prefix lists and matched ledgers via unanchored `.includes('_' + p + '_')` substrings. | Excluded generic identifiers (`acc_current`, `acc_main`, `default`) from cross-ledger candidate prefix lists and replaced substring `.includes()` matching with anchored key prefix or exact `userId`/`accountId` ownership checks (`api/index.ts`). |
| Runtime Environment & Proxy IP Extraction | Test-utility routes, mailer test mode, test-mode OTP echo checks, and `dueDate` test bypasses checked `process.env.NODE_ENV` directly without `isProdRuntime()`; `extractThreatContext` checked `x-forwarded-for` before platform-verified proxy headers. | Unified all test-route, mail-transporter, cooldown-bypass, `dueDate`, and OTP-echo guards on `isProdRuntime()` and prioritized `x-vercel-forwarded-for`, `cf-connecting-ip`, and `x-real-ip` before `x-forwarded-for` in `extractThreatContext` (`api/index.ts`). |
| Email Change Target Integrity | `/api/auth/verify-email-change` looked up pending records by `userId` without rejecting explicitly mismatched `req.body.newEmail` payloads. | Added explicit equality validation ensuring supplied `newEmail` matches `pending.newEmail` (`api/index.ts`). |
| Client Step-Up & Biometrics Sync | Protected client operations (`deleteAccountSecurely`, `deleteDirectTransaction`, `settleMultiDebtOnline`, `performBilateralNetting`, `exportBackup`) did not handle `403 stepUpRequired` via WebAuthn challenge-response, and disabling biometrics did not clear `biometricsEnabled` on the server. | Added `resolveBiometricStepUp()` automatic challenge-response retry on `403 stepUpRequired` in `src/services/apiService.ts` and synced `biometricsEnabled: false` to `/api/auth/update-profile` in `src/components/AccountSecurityView.tsx`. |
| Client Pseudorandom Generators | `createUuidV4()` fallback, client repayment/modification ID suffixes, notification IDs, and offline fallback math operands used `Math.random()`. | Exported `generateSecureIdSuffix`, `getSecureRandomInt`, and hardened `createUuidV4()` using `globalThis.crypto.getRandomValues` (with monotonic counter fallback) in `src/utils/debtMatching.ts`, and updated `src/App.tsx`, `src/services/notificationService.ts`, and `src/components/AntiBotChallenge.tsx` to eliminate all `Math.random()` calls. |
| Cross-Account Sub-Account Linking (`/api/sync/accounts` & `canActForUser`) | `/api/sync/accounts` looked up existing registered users by `acc.id` without verifying ownership by the caller, allowing profile overwrite and cross-account impersonation via `_accounts_list` inside `canActForUser()`. | Enforced strict ownership checks (`existing.id` or `existing.parentUserId` matching caller) in `/api/sync/accounts` (HTTP `403` on foreign accounts), hardened `canActForUser()` to deny access whenever a registered `targetUser` is not a direct child (`parentUserId`), and removed `mode === 'ONLINE'` auto-verification inference in `/api/auth/resolve-identifier` (`api/index.ts`). |
| Plaintext OTP Log Exposure & Legacy Sub-Account Password Hydration | `/api/auth/register-verify` logged both received and expected OTP codes on failed verification attempts, and `/api/auth/send-reset-otp` copied legacy `subAcc.password` unhashed when hydrating a sub-account user record. | Redacted OTP values from `/api/auth/register-verify` failure logs and ensured legacy sub-account password hydration hashes non-`scrypt$` values with `hashSecret()` (`api/index.ts`). |

## Safeguards Verified

| Control Category | Verified Behavior |
| :--- | :--- |
| Signed Session Tokens & Access Control | HMAC-SHA256 signed session tokens (`fs_tok_<payload>.<sig>`), `requireAuth()`, and `canActForUser()` enforce authentication and tenant ownership across profile, 2FA, session, sync, export, debt, friend, and notification endpoints. |
| Secret Stripping & Credential Hashing | `sanitizeSafeUser()` and `stripSubAccountSecrets()` strip `passwordHash`, `passwordHistory`, `twoFactorSecret`, `pinCode`, and `patternPath` from API responses; credentials and local locks are salted and hashed via `scrypt` / PBKDF2 (`hashSecret`, `hashLockSecret`), and legacy plaintext client storage keys are actively scrubbed (`src/services/apiService.ts`). |
| Two-Factor Authentication (TOTP) | `/api/auth/login` increments threat-store failed-attempt counters on bad TOTP codes, `verifyTotpForUser()` records `lastUsedTotpStep` to block replay, and `/api/auth/2fa/enable` verifies session ownership, password, and server-issued pending secret. |
| Step-Up Authorization | `/api/security/verify-step-up` verifies hashed PINs/patterns and ECDSA WebAuthn signatures (`crypto.verify('sha256', ...)`), issuing single-use CSPRNG `stepUpToken`s enforced by `requireStepUpIfConfigured()`. |
| Email Transport & Financial Integrity | `nodemailer` enables `rejectUnauthorized: true`; server validates currency exchange rates (±10% bounds and 5% triangular parity), creditor/debtor roles on waivers/modifications/extensions, server-side `walletCash` calculations, and server-stamped `modifiedAt` timestamps. |
| Proxy Normalization, CORS & Hosting Boundaries | `normalizeProxyUrl` runs prior to origin-allowlisted CORS and WAF checks; JSON body caps (`1mb` / `5mb`) are enforced; `vercel.json` excludes `server-data/**`, `api/server-data/**`, `tests/**`, `scripts/**`, and `*.md`; `vite.config.ts` restricts service-worker fallback routing via `navigateFallbackDenylist`. |

## PoC Verification

All verification traces below were executed directly against the application server via `npm test -- tests/security-completion.test.ts` (9 passed, 9 total), alongside `tests/security-all-vulnerabilities.test.ts` (9 passed, 9 total).

1. **Forged Session Token & Response Secret Scrubbing**
   - *Attempt*: Sent `GET /api/auth/me` with forged legacy unsigned token `Bearer tok_<userId>_1700000000000` and with an altered HMAC signature (`...dead`), and inspected `/api/auth/register-init` and `/api/auth/me` payloads.
   - *Verified Result*: Both forged/tampered tokens were rejected with `401`; valid `fs_tok_...` returned `200`; `passwordHash`, `passwordHistory`, `twoFactorSecret`, `pinCode`, and `patternPath` were `undefined`.

2. **Client-Supplied Email Verification Bypass**
   - *Attempt*: Registered unverified user (`emailVerified: false`) and submitted `POST /api/auth/send-email-change-otp` with `{ isUnverified: false }`.
   - *Verified Result*: Server returned `{ success: true, isUnverified: true, isOldEmail: false, recipientEmail: <newEmail> }`, and subsequent `GET /api/auth/me` confirmed `emailVerified` remained `false`.

3. **Unverified Sub-Account Password Reset**
   - *Attempt*: Synced a sub-account entry via `POST /api/sync/accounts` with `{ emailVerified: true }` in payload, then invoked `POST /api/auth/send-reset-otp` for that sub-account email.
   - *Verified Result*: `sync/accounts` persisted `emailVerified: false`, and `send-reset-otp` rejected the reset request with `403`.

4. **Persistent OTP Lockout Across Worker Eviction**
   - *Attempt*:
     - Email change: Submitted 5 incorrect OTPs to `POST /api/auth/verify-email-change`, then replayed the valid OTP.
     - Account deletion: Configured PIN step-up (`DELETE_ACCOUNT`), issued OTP via `POST /api/auth/delete-account/request-otp`, submitted 3 wrong OTPs to `POST /api/auth/delete-account`, cleared `pendingAccountDeletions` in-memory `Map` to simulate server restart, and submitted 2 more wrong OTPs.
   - *Verified Result*: Email change returned `400 { otpExhausted: true }` on attempt 5 and rejected subsequent replay of the valid OTP; account deletion persisted `failedAttempts` to disk across `pendingAccountDeletions.clear()` and returned `429 { otpLocked: true }` on attempt 5.

5. **Cross-Tenant `acc_current` Ledger Isolation**
   - *Attempt*: Victim synced `walletCash: 500` with `accountId: 'acc_current'`; attacker then invoked `POST /api/sync/wallet-cash` (`9999`) and `POST /api/sync/backup` (`8888`) also using `accountId: 'acc_current'`.
   - *Verified Result*: `GET /api/sync/restore` for the victim returned `walletCash: 500`, confirming zero cross-tenant overwrite.

6. **Production Runtime Guards & Client CSPRNG Checks**
   - *Attempt*: Invoked `POST /api/test/backdate-pending-request` and `POST /api/test/backdate-otp-rate-limit` with `NODE_ENV=production` and with `NODE_ENV=test` + `VERCEL_ENV=production`; invoked `createUuidV4()`, `generateSecureIdSuffix()`, and `getSecureRandomInt()`.
   - *Verified Result*: Both runtime combinations returned `403`; client ID/random helpers produced valid UUIDv4 and distinct random values, and workspace search confirmed zero remaining `Math.random()` occurrences in `src/`, `api/`, and `server.ts`.

7. **Email Change Target Integrity & WebAuthn ECDSA Step-Up Flow**
   - *Attempt*: Submitted valid OTP to `POST /api/auth/verify-email-change` alongside a mismatched `newEmail`; registered an ECDSA P-256 public key via `POST /api/security/webauthn-register`, called `POST /api/auth/delete-account` without a `stepUpToken`, signed a challenge from `POST /api/security/webauthn-challenge` (`ieee-p1363` SHA-256) to obtain a `DELETE_ACCOUNT` `stepUpToken`, and disabled biometrics via `POST /api/auth/update-profile`.
   - *Verified Result*: Mismatched `newEmail` was rejected with `400`; `delete-account` without `stepUpToken` returned `403 { stepUpRequired: true }`; signed WebAuthn assertion issued a valid `stepUpToken`; `biometricsEnabled: false` cleanly updated the server profile.

8. **Cross-Account `/api/sync/accounts` Takeover Defense & OTP Log Redaction**
   - *Attempt*: Submitted `POST /api/sync/accounts` from an authenticated attacker targeting a separate registered user's `id`, followed by `GET /api/sync/restore` and `POST /api/auth/update-profile` against that victim `id`; also submitted a wrong OTP to `POST /api/auth/register-verify` while capturing server `console.log`/`console.warn` output.
   - *Verified Result*: Foreign account linking returned `403`, victim profile remained unaltered, subsequent `restore`/`update-profile` requests returned `403`, legitimate owned primary + sub-account sync returned `200`, and failed `register-verify` logs contained neither the active OTP nor `Expected:`.
