# Security Summary

**Reviewed Files**: 22
**Issues Resolved**: 101

This audit verified all 7 newly flagged vulnerabilities alongside the prior 16-item residual review, 20-point, 10-point, and 16-point security suites across the backend (`api/index.ts`, `api/cloudflare.ts`, `server.ts`, `package.json`, `vercel.json`, `security.rules`) and frontend (`src/*`), followed by a deeper sub-account, OTP-rotation, client-storage encryption pass, comprehensive 10-point remediation and residual hardening pass, and deep-audit closure across `sync/backup` immutable/settled protection, `settle-multi-debt` bidirectional rounding and partial-floor guards, `sync-batch` KV persistence, and `check-availability` authenticated rate capping. Every control passed end-to-end Jest verification (**119/119 security tests passing across 10 suites**).

- **Dependency Audit**: Generated `package-lock.json` (`npm install --package-lock-only --legacy-peer-deps`) and ran `npm audit --json`: **0** production runtime/high/critical vulnerabilities (`info: 0`, `low: 0`, `moderate: 4`, `high: 0`, `critical: 0` — the 4 moderate advisories are confined to build/test-tooling dependencies `vite-plugin-pwa`/`workbox-build`/`glob`/`minimatch`). No new runtime dependencies were added during remediation.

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
| Forged Sync Settlement & Extension Approvals | `api/index.ts` | 15081, 18579, 23922, 24453 | `/api/sync/backup`, `/api/sync/backup-merge`, and `/api/transactions/sync-batch` did not restore or strip `pendingSettlement` / `pendingExtension`, and settlement routes checked `pendingSettlement?.status === 'APPROVED'` without verifying creditor `approvedBy` identity. | Critical | Fixed | Restored `pendingSettlement` / `pendingExtension` strictly from server records across all sync routes and added `hasValidCreditorSettlementApproval()` rejecting self-approved or outsider-approved `approvedBy` across all 4 settlement endpoints. |
| Custom Client User ID in Registration | `api/index.ts` | 10637 | Registration accepted client-supplied `id` / `userId`, risking collisions or overwrites against existing accounts and ledger keys. | Critical | Fixed | Ignored client-supplied IDs completely on registration and enforced server-generated `generateServerUserId()` exclusively. |
| Pre-Confirmed Injection in Online Create | `api/index.ts` | 19290, 19416, 19554 | `POST /api/transactions/create-online` echoed and stored client-supplied `status`, `settled`, `isImmutable`, `confirmedBy`, and direct flags without server coercion. | High | Fixed | Rejected direct flags (`400`), stripped server-managed peer metadata, and forced `PENDING_APPROVAL`, `settled: false`, `isImmutable: false` on stored records and response payloads. |
| Bilateral Netting Friendship & Dual-Ledger Verification | `api/index.ts` | 25004 | `POST /api/debts/netting` relied on fuzzy name matching without verifying mutual `ACCEPTED` friendship or confirming debts exist on both parties' ledgers. | High | Fixed | Required mutual `ACCEPTED` friendship (`403 notFriends`), excluded unfriended/direct/local-contact entries, required matching `senderUsername`/`targetUsername`, and confirmed canonical debt presence on both A's and B's ledgers. |
| Currency-Switch Unilateral Bypass in Modify-Debt | `api/index.ts` | 22828, 22853, 23012 | Changing currency on a bilateral debt in `POST /api/transactions/modify-debt` could appear numerically smaller and bypass counterparty approval via immediate Case A application. | High | Fixed | Validated currencies against `SERVER_CURRENCY_RATES_FROM_USD`, computed USD-equivalent deltas via `serverConvertBetweenCurrencies()`, and required counterparty approval whenever `baseCurr !== refOrigCurr`. |
| Forged Debt Currency in Tri-Currency Settlement | `api/index.ts` | 25370, 25443 | `POST /api/transactions/tri-currency-settle` accepted client `debtCurrency` without matching it to the stored debt's `originalCurrency` or validating currency codes. | Medium | Fixed | Validated all currency codes server-side and rejected client `debtCurrency` mismatches against the authoritative `debtTx.originalCurrency` (`400 currencyMismatch`). |
| Friend Mixed-Identifier & Responder Spoofing | `api/index.ts` | 17766 | Friend listing, status, and response endpoints allowed mixed identifier pairs or mismatched `username` vs `responderUsername`. | Medium | Fixed | Applied `canActForAllIdentifiers()` and `findAuthoritativeSingleUser()` conflict guards and blocked responder identifier mismatches (`403`). |
| Sub-Account Sync Validation & Direct Email Swap | `api/index.ts` | 16850 | `POST /api/sync/accounts` lacked username/email format validation, accepted client sub-account IDs, and allowed unverified email mutations on existing accounts. | Medium | Fixed | Enforced `validateUsername` / `validateEmail`, blocked direct email changes without OTP verification (`400 requiresEmailOtpVerification`), assigned server `usr-*` IDs, and sanitized responses. |
| Direct Transaction Signed Amount & Currency Validation | `api/index.ts` | 21495, 22165, 22310 | `edit-direct` trusted client `updates.signedAmount` during wallet cash recalculation, and `edit-direct` / `edit-pending` lacked currency code validation. | Medium | Fixed | Recomputed `signedAmount` exclusively server-side from `originalAmount`, `originalCurrency`, and `flowType`, and validated currencies on both routes (`400 invalidCurrency`). |
| Freeze & Step-Up Coverage Across Account/Tx Routes | `api/index.ts`, `src/services/apiService.ts` | 12615, 19581, 20875, 26868 | Sensitive routes (email change, 2FA setup/enable/disable, `sync/accounts`, `create-online`, `respond-online`, `edit-pending`, `extend-debt`) lacked full 24h freeze or PIN/biometric step-up gates. | Medium | Fixed | Enforced `enforceSensitiveActionFreeze()` and `requireStepUpIfConfigured()` across all target routes (`RESPOND_TRANSACTION`, `CHANGE_EMAIL`, `CREATE_TRANSACTION`, `EDIT_TRANSACTION`), plus automatic client step-up retry in `apiService.ts`. |
| Bare Non-Peer Sync Approval Stripping | `api/index.ts` | 2385 | `sanitizeDirectTxClientPayload()` skipped transactions lacking direct flags or peer usernames, letting forged `pendingSettlement`/`pendingExtension`/`confirmedBy` pass on new sync records or flip `isDirectDebt`. | High | Fixed | Stripped all server-managed approval/settlement/snapshot fields whenever `!existing` and locked those fields + `isDirectDebt`/`isDirectCashflow` to `existing` when updating existing records across sync routes. |
| Sync-Batch Per-User Batch Isolation | `api/index.ts` | 26457 | `batchSyncStore` was keyed globally by `batchId` alone without scoping to `effectiveUserId` or bounding chunk counts, enabling cross-user batch state collision. | Medium | Fixed | Scoped `batchSyncStore` keys by `${effectiveUserId}:${batchId}`, validated integer bounds (`1..500`), verified `batch.userId === effectiveUserId`, and deleted completed batches. |
| Sync/Accounts Pre-Hashed Password & Field Hygiene | `api/index.ts` | 3797, 16995 | `/api/sync/accounts` accepted client-supplied `scrypt$` strings on passwordless existing records without strength checks, skipped `sanitizeSafeText` on name/phone, and did not strip extra privilege fields (`role`, `isAdmin`, `pinHash`). | High | Fixed | Rejected `scrypt$` payloads (`400`), enforced password strength + server `hashSecret()`, sanitized `name`/`phone`/`avatarColor`, and expanded `stripSubAccountSecrets()` to remove `pinHash`, `patternHash`, `role`, `isAdmin`, `permissions`, and lock timestamps. |
| Recipient Request-Cashflow Edit Bypass | `api/index.ts` | 22247 | Recipients could pass owner-prefix checks in `/api/transactions/edit-direct` when a `PENDING_APPROVAL` request cashflow sat on their ledger, allowing unauthorized pre-approval edits. | High | Fixed | Restricted `isRequestCashflow` edits in `/api/transactions/edit-direct` strictly to verified senders (`senderUserId`/`senderUsername`/`initiatedBy`), returning `403` to recipients. |
| Online Creation Residual Balance, History & Currency Hardening | `api/index.ts` | 18933, 19360, 19485 | `POST /api/transactions/create-online` stripped status/approval keys but still forwarded client-supplied `remainingAmount`, `repaymentHistory`/`amountModificationHistory`/`extensionHistory` arrays, and unvalidated `originalCurrency` strings. | High | Fixed | Validated `originalCurrency` against `SERVER_CURRENCY_RATES_FROM_USD` (`400 invalidCurrency`), defaulted omitted currencies to `USD`, and stripped `remainingAmount`, history arrays, and settlement metadata across sender, mirrored, and response payloads. |
| Mixed Creditor Approval Identifier Consistency | `api/index.ts` | 18686 | `hasValidCreditorSettlementApproval()` returned `true` immediately when `approvedBy` matched the creditor username even if `approvedByUserId` belonged to another account. | Medium | Fixed | Required both `approvedBy` and `approvedByUserId` (whenever supplied alongside expected creditor identity) to agree without contradiction before honoring `APPROVED` status. |
| Password-Reset 2FA Ordering & Cookie Clearing | `api/index.ts` | 12679 | `reset-password-with-otp` mutated the password hash, `_accounts_list`, `pendingRegistrations`, and deleted the OTP before validating `totpCode`, and left session cookies intact when returning `requires2FA: true`. | Critical | Fixed | Validated `totpCode` with throttle protection prior to mutating credentials or consuming the OTP, and cleared auth cookies + revoked active sessions when `requires2FA: true` returns without a token. |
| WebAuthn 2FA-Only Password Bypass | `api/index.ts` | 27192 | `webauthn-register` treated `twoFactorEnabled` as an existing lock, allowing 2FA-only accounts without a PIN/pattern to register biometric keys without `currentPassword` or step-up. | High | Fixed | Removed `twoFactorEnabled` from `hasExistingLock` so accounts without PIN/pattern/biometric locks must supply `currentPassword` before registering a WebAuthn key. |
| Request-Cashflow FlowType & DueDate Lock | `api/index.ts` | 22898 | `edit-direct` only locked `flowType` on direct non-request cashflows and skipped the 3-hour future `dueDate` check, letting pending request cashflows flip `INCOME`/`EXPENSE` or backdate due dates. | High | Fixed | Locked `flowType` unconditionally on all cashflow transactions and enforced the ≥3-hour future `dueDate` check on non-test modifications. |
| Dual-Factor 2FA Disable & Strict User Lookup | `api/index.ts` | 28246 | `2fa/setup`, `2fa/enable`, and `2fa/disable` fell back to `auth.authUser` on lookup miss, and `2fa/disable` accepted password OR TOTP instead of BOTH (or burned `lastUsedTotpStep` when password failed). | High | Fixed | Returned `404` on target lookup miss and enforced sequential password-then-TOTP (AND) verification on `2fa/disable` so failed password attempts never consume TOTP replay steps. |
| Anti-Enumeration Friend Request Uniformity | `api/index.ts` | 17951 | `friends/send-request` exposed `fakeSuccess: true`, `fr_phantom_*` IDs, and unverified-user omissions, while `GET /api/friends/requests` leaked `isPhantom` and `targetUserId` in `outgoing`. | Medium | Fixed | Unified unknown and unverified target handling using standard `freq_*` IDs, stripped `isPhantom`/`targetUserId` via `toPublicFriendRequest()` and `sanitizedOutgoing`, and excluded phantom requests from `incoming`/`respond`. |
| Contact Delete Friend Spoof Protection | `api/index.ts` | 27872 | `/api/contacts/validate-delete` trusted client `isLocal` / `isOnlineLocal` flags even for verified friends carrying pending requests or unsettled bilateral balances. | High | Fixed | Computed authoritative friend vs local classification server-side from `friendRequests` and non-local ledger contacts before applying local deletion shortcuts. |
| Strict CSP Script Policy & Bot-Challenge Binding | `api/index.ts` | 913, 28452 | Content-Security-Policy included `script-src 'unsafe-inline'` without `base-uri 'self'`, and `/api/auth/bot-challenge` lacked per-IP/User-Agent binding and issue/fail rate limits. | Medium | Fixed | Removed `'unsafe-inline'` from `script-src`, added `base-uri 'self'`, bound bot challenges to issuing IP/User-Agent, and enforced sliding-window issue (`60/min`) and verify-failure (`15/5min`) limits. |
| Firestore Rules Type & Currency/Sign Guards | `security.rules` | 109, 120, 315 | `isSignAndCurrencyStable()` was defined without being called in ledger/repayment match blocks, `isRepaymentCeilingValid()` lacked explicit `is number` checks, and `isLedgerStateValid()` omitted `contacts is list`. | Medium | Fixed | Enforced numeric type guards in `isRepaymentCeilingValid()`, added `contacts is list` to `isLedgerStateValid()`, and wired `isSignAndCurrencyStable()` into `/fairshare_ledgers`, `/ledgers`, and `/fairshare_repayments` rules. |
| Mirror-Alias Concurrency & Distributed Settlement Locks | `api/index.ts` | 7279, 20150, 24538, 25083, 25872, 26310 | In-memory sets, `recentlySettledTransactions`, and Cloudflare KV `fairshare_resolved_lock_*` keys did not consistently expand canonical vs `tx_mirror_*` / server-generated `tx_mirror_<id>` (`originalTxId`) aliases across all 9 resolution/edit/settlement routes; `partial-repayment` lacked `recentlySettledTransactions` replay protection, `debts/netting` skipped KV locks on `explicitDebtIds`, and `tri-currency-settle` omitted counterparty lock keys & TTL cleanup. | High | Fixed | Added `expandTxLockAliases()` (with `resolveLinkedDebtIdsServer()` `originalTxId` expansion), `hasAnyActiveTxAlias()`, `hasAnyRecentlySettledAlias()`, `markRecentlySettledAliases()`, and `acquireCloudflareTxLocks()` across all 9 routes plus a `<= 500` ID bound on batch settlement/netting. |
| Validated Avatar & Sanitized Profile Propagation | `api/index.ts` | 13635 | `POST /api/auth/update-profile` validated `avatarImage` on the user record but propagated raw unvalidated `avatarImage`, `name`, and `avatarColor` strings into friend requests and peer contact cards. | Medium | Fixed | Propagated `validatedProfileAvatar`, `sanitizeSafeText()`-cleaned `name` and `avatarColor`, and bounded `age` (`0..150`) consistently across user, friend request, and ledger contact records. |
| Sync Batch Payload Caps, Sub-Account Entry Gate & Reason Bounds | `api/index.ts` | 17567, 22313, 27598 | `POST /api/sync/accounts` allowed unknown entries lacking username/email/ownership in its fallback branch; `POST /api/transactions/sync-batch` lacked per-chunk and cumulative transaction caps; `reasons`/`newReasons` lacked array-length clamping on edit routes. | Medium | Fixed | Restricted `sync/accounts` fallback strictly to generic switcher placeholders (`400` otherwise), capped `sync-batch` chunks at 2,000 items / 10,000 total, and clamped `reasons`/`newReasons` to max 12 sanitized strings. |
| Fail-Closed 2FA Password Reset Guard | `api/index.ts` | 12988 | `reset-password-with-otp` checked `Boolean(u.twoFactorEnabled && u.twoFactorSecret)`, silently skipping 2FA if `twoFactorSecret` was unset on a `twoFactorEnabled` account. | Critical | Fixed | Changed lookup to `Boolean(u.twoFactorEnabled)` and failed closed (`401 requires2FA: true`) before mutating password or revoking sessions if TOTP or secret is missing. |
| Sub-Account Step-Up `accountId` Binding & Initial Lock Hashing | `api/index.ts` | 4454, 17844, 28384 | `verify-step-up` ignored explicit sub-account `accountId` values during `isSubAccountContext` detection, `/api/sync/accounts` omitted hashed initial lock secrets when creating sub-accounts, and `requireStepUpIfConfigured` did not surface `subAccountForbidden: true` on sub-account token replay. | Critical | Fixed | Extracted non-generic `accountId` into `effectiveAccountRef`, hashed initial sub-account PIN/pattern locks in `users`, and returned `403 subAccountForbidden: true` on sub-account replay against primary actions. |
| Self-Service Username Rename vs Cross-User Conflict Check | `api/index.ts` | 13734 | Including target `username` in `canActForAllIdentifiers` blocked users from renaming themselves (`403`) before reaching password verification, while relying only on exact ownership needed explicit other-user conflict checks. | Medium | Fixed | Checked ownership strictly on `[userId || auth.authUser.id]` and added an explicit lookup returning `403` when the requested username belongs to another non-owned user. |
| Unprefixed API/Auth Strict CSP Enforcement | `api/index.ts` | 944 | `isVercel` branching could fall into SPA HTML CSP on API/auth paths instead of strict `"default-src 'none'"`. | Medium | Fixed | Split `isApiRoutePath(req.path)` ahead of `isVercel` so all `/api/*` and unprefixed API/auth routes emit `default-src 'none'` and `frame-ancestors 'none'`. |
| Expired Prepaid Pending Refund & Edit-Pending Inflation Shield | `api/index.ts` | 4288, 5430, 23032, 23745 | 7-day expiry pruning deleted `serverPrepaidDeducted` pending requests without refunding the sender once, and `edit-pending` / `edit-direct` did not reconcile `walletCash` deltas or dated-request status flips on prepaid pending transactions. | High | Fixed | Refunded expired unrefunded prepaid pending requests at most once via persisted quota keys, blocked `edit-pending` / `edit-direct` balance inflation (`400 insufficientWalletCash`), and refunded prepaid cash when converting undated requests to dated. |
| Tx-Write IP Rate Limit, Disposable Email Merge, Test User Sanitization & User Rules | `api/index.ts`, `security.rules` | 8359, 9231, 27487, 280 | `checkTxWriteRateLimit` included client `x-device-id` on unauthenticated keys; `/api/sync/backup-merge` omitted disposable email validation; `/api/test/backdate-user` returned unsanitized user records; `/fairshare_users` rules lacked initial field & privileged mutation locks. | High | Fixed | Keyed unauthenticated `checkTxWriteRateLimit` strictly by IP, added `isDisposableEmail` validation in `backup-merge`, wrapped `backdate-user` responses in `sanitizeSafeUser()`, and locked sensitive `/fairshare_users` fields in `security.rules`. |
| Cross-Account Login Lockout Isolation & Threat Pollution | `api/index.ts` | 12303, 12448, 12525 | Successful login on Account A cleared `ipLockKey` in `threatStore`, wiping brute-force lockouts targeting Account B from the same IP; `x-bypass-cooldown` test setup probes still recorded IP failure counters. | High | Fixed | Tracked per-target `failedTargets` on `threatStore` entries so login success removes only the authenticated user's target while preserving locks on other accounts, and skipped `threatStore`/`loginFailedAttempts` failure writes when `bypassThreat` is active. |
| Sub-Account Quota `x-device-id` Rotation Bypass | `api/index.ts` | 7931, 17949 | `canCreateSubAccount()` keyed quotas only on `${ip}::${deviceId}`, allowing callers to bypass the 5/24h sub-account limit by rotating `x-device-id`. | Medium | Fixed | Added persistent `owner::${ownerUserId}` 5/24h quota checks on `/api/sync/accounts` alongside trusted-IP quotas (`ip::${threat.ip}`) in production/trusted proxy mode. |
| Remaining `acc_sub_` & Multi-Segment Ledger Prefix Isolation | `api/index.ts` | 5819, 5828 | `doesLedgerKeyBelongToKeys()` allowed `suffix.startsWith('acc_sub_')` without checking other users' username prefixes, and used loose substring checks on `_${p}_online`. | High | Fixed | Blocked `acc_sub_` matches when `kLow` starts with another loaded user's `username_` prefix and tightened `_${p}_online` fallback to exact 3-segment opaque-ID structures. |
| Test Rate Mutator Currency Guard | `api/index.ts` | 9633 | `/api/test/set-rate` permitted mutating `'USD'` or injecting non-standard currency keys into `SERVER_CURRENCY_RATES_FROM_USD` without an allowlist. | Low | Fixed | Rejected `'USD'`, keys outside `DEFAULT_SERVER_CURRENCY_RATES` (`hasOwnProperty`), and non-finite/non-positive values with `400`. |
| Frontend Server-Verified Bot Challenge Enforcement | `src/components/AuthScreen.tsx`, `src/components/AccountSecurityView.tsx`, `src/services/apiService.ts` | 1073, 1969, 1721 | Login, Password Reset, Email Change, and Direct Password Change forms used client-only `AntiBotChallenge` state without `requireServerToken={true}` or sending `botToken` to the backend. | Medium | Fixed | Enabled `requireServerToken={true}` on all 4 `<AntiBotChallenge>` widgets and forwarded `botToken` (body + `x-bot-token` header) through `apiService`, refreshing challenge keys cleanly on error/submit. |
| Email Change Verification Pre-Lookup Throttling | `api/index.ts` | 13915 | `POST /api/auth/verify-email-change` checked `checkSecurityVerifyThrottle()` only after looking up `pendingEmailChanges`; exhausting 5 wrong OTPs deleted `pending` and let subsequent requests return `400` instead of `429`. | Medium | Fixed | Added early `checkSecurityVerifyThrottle()` on `email_chg_otp:<uid>:<ip>` and global `email_chg_otp_user:<uid>` immediately after Step-Up authorization, prior to pending-OTP existence checks. |
| Primary vs Sub-Account Sync Purge & Settlement Wallet Isolation | `api/index.ts` | 16175, 16594, 26667, 27180, 27675, 28600 | `POST /api/sync/backup` incoming-pending scans and `deletedTransactionIds`/`deletedContactIds`/`unfriendedPeers` purge loops, plus debtor/creditor wallet reads/updates in `partial-repayment`, `ledger/settle`, `settle-multi-debt`, and `tri-currency-settle`, could cross-match or overwrite sub-account and primary ledgers/wallets. | High | Fixed | Scoped `sync/backup` incoming-pending scans and deletion purge loops strictly via `belongsToBackupScope()`, excluded sub-account ledgers from primary debtor cash reads/writes, and prevented sub-account ledger copies from crediting primary `ownerUser.walletCash` in all 4 settlement endpoints. |
| Account Deletion OTP Step-Up Enforcement | `api/index.ts`, `src/services/apiService.ts` | 14743, 3599 | `POST /api/auth/delete-account/request-otp` checked password and rate limits without enforcing `DELETE_ACCOUNT` Step-Up (`requireStepUpIfConfigured`) beforehand. | High | Fixed | Enforced `requireStepUpIfConfigured(req, res, auth.authUser, 'DELETE_ACCOUNT')` right after freeze validation on `/api/auth/delete-account/request-otp` and added WebAuthn Step-Up retry support in `apiService.requestAccountDeletionOtp()`. |
| Live Web Crypto AES-GCM Storage Vault Integration | `src/services/storageService.ts`, `src/services/apiService.ts`, `src/main.tsx` | 465, 663, 6 | AES-GCM helpers (`protectVaultAesGcmAsync`/`unprotectVaultAesGcmAsync`) were unwired from active storage paths, leaving persisted browser records on synchronous `fs_enc_v2:` obfuscation. | High | Fixed | Wired asynchronous `fs_aes_v1:` Web Crypto AES-GCM upgrades, tamper-checked RAM cache (`vaultAesCipherCache`), startup `hydrateVaultAesGcmCache()` before React mount in `main.tsx`, and `safeProtectedGet`/`safeProtectedSet` for `fairshare_user_accounts_v1`. |
| `usr-*` Sub-Account Sync-Batch & Backup-Merge Isolation | `api/index.ts` | 5901, 28823, 29774 | `isSubAccountLedgerEntryServer()` missed `usr-*` key suffixes; `sync/backup-merge` and `transactions/sync-batch` leaked primary `walletCash` onto fresh sub-account ledgers; `backup-merge` lacked deleted-tx/contact resurrection checks and `settled`/confirmed-cashflow immutability locks. | High | Fixed | Extended `isSubAccountLedgerEntryServer()` to `usr-*` and mismatched `accountId` entries, isolated sub-account initialization (`walletCash: 0` when unset) on `sync-batch` and `backup-merge`, blocked resurrecting `deletedTransactionIds`/`deletedContactIds` + `unfriendedPeers`, and locked `settled` / confirmed `isRequestCashflow` transactions. |
| Scoped Contact Delete Validation, Export Backup & Bilateral Ledger Filters | `api/index.ts` | 21709, 27944, 29962, 30033 | `contacts/validate-delete`, `export-backup`, `debts/netting`, `respond-online`, `extend-debt`, `send-debt-reminder`, `modify-debt`, `ledger/settle`, `settle-multi-debt`, and `tri-currency-settle` could inspect or collide across primary and sub-account ledgers. | High | Fixed | Scoped `contacts/validate-delete` (`matchesValLedgerScope`) and `export-backup` strictly to primary vs `accountId` sub-account ledgers, and filtered primary owner `doesLedgerKeyBelongToKeys()` loops against sub-account entries across all bilateral endpoints. |
| Escalating Cross-OTP Brute-Force Lockout | `api/index.ts` | 11730, 12040, 13269, 14993, 29221 | `delete-account`, `reset-password-with-otp`, `confirm-verify-email-otp`, and `register-verify` only tracked `failedAttempts` per single OTP record, allowing unlimited fresh-OTP brute-force retries across IPs. | High | Fixed | Added `checkSecurityVerifyThrottle()` + `recordSecurityVerifyFailure(..., 6)` + `clearSecurityVerifyFailures()` across all 4 OTP verification routes for escalating IP/user backoff (`429 rateLimitExceeded`) while preserving single-OTP 5-try exhaustion. |
| Encrypted Unload Snapshots & Settings Vaults | `src/services/apiService.ts`, `src/services/storageService.ts` | 152, 1447 | `PENDING_UNLOAD_BACKUP_KEY` (containing full queued contacts/transactions) and `fairshare_settings_*` (`STORAGE_KEYS.SETTINGS`) wrote unencrypted JSON to browser `localStorage`. | Medium | Fixed | Migrated `savePendingUnloadBackup`/`getPendingUnloadBackup`/`clearPendingUnloadBackup` and `storageService.saveSettings`/`getSettings`/`saveWalletCash` to `safeProtectedGet`/`safeProtectedSet` (`fs_enc_v2:` -> Web Crypto `fs_aes_v1:`). |
| Sub-Account Transaction, Reset & Wallet Isolation | `api/index.ts` | 5944, 13147, 19056, 20346, 23851 | Sub-accounts on `create-online`, `edit-pending`, and `friends/*` could collide with primary wallet/ledgers, `send-reset-otp` risked clearing `parentUserId`/`isSubAccount`, `reset-password-with-otp` missed canonical Gmail-alias OTP matching, and `ledger/settle` / `tri-currency-settle` mischecked counterparty `payerUsername`. | High | Fixed | Isolated wallet resolvers (`applyCanonicalOnlineWalletDeltaServer`, `resolveCanonicalOnlineWalletServer`) and peer routes for sub-accounts, preserved `parentUserId`/`isSubAccount` on reset promotion, added canonical Gmail-alias matching on `reset-password-with-otp`, and verified counterparty `payerUsername` against debt participants. |
| Persistent Brute-Force Lockout Store | `api/index.ts` | 29635 | `securityVerifyAttemptStore` lived only in volatile process memory, resetting throttling counters across serverless cold starts or restarts. | High | Fixed | Persisted `securityVerifyAttemptStore` entries to split disk (`QUOTAS_SPLIT_DIR`) and Cloudflare KV (`fairshare_q:sec_throttle:`) with async awaits across all 19 call sites. |
| 2FA Setup Password Proof & Throttle | `api/index.ts`, `src/services/apiService.ts` | 30876, 1780 | `POST /api/auth/2fa/setup` checked `UPDATE_SECURITY_LOCK` step-up without requiring `currentPassword` proof or brute-force throttling. | High | Fixed | Enforced `checkSecurityVerifyThrottle()` + mandatory `currentPassword`/`password` check (`401 requiresPassword: true`) on `/api/auth/2fa/setup`, and updated `apiService.setup2FA()` to transmit password and retry step-up. |
| Non-Finite Numeric & Rate Input Validation | `api/index.ts` | 26455, 27652, 28647 | `Infinity`, `-Infinity`, or `<= 0` amounts and `exchangeRates` could bypass numeric checks on currency conversion and settlement endpoints. | High | Fixed | Enforced `Number.isFinite(...)` and `> 0` across `serverConvertBetweenCurrencies()`, `respond-online`, `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle`. |
| Vector Bot Challenge & Prod Bot Guard | `api/index.ts` | 9033, 31232 | `/api/auth/bot-challenge` rendered parseable `<text>` SVGs, verified `challengeId` without pre-trimming or Turnstile support, and `LIVE_TEST_BOT_SECRET` lacked an explicit production opt-in guard. | High | Fixed | Replaced SVG `<text>` with randomized transform vector `<path>` digits, enforced trimmed single-use `challengeId` deletion + `Number.isFinite` + optional Cloudflare Turnstile verification, and blocked `isAuthorizedLiveTestBot()` in prod unless `ALLOW_PROD_LIVE_TEST_BOT === 'true'`. |
| Identifier Lookup Throttle & Phone Privacy | `api/index.ts` | 18779, 18982 | `/api/auth/resolve-identifier` and `/api/users/search` lacked dedicated per-caller sliding-window rate limits and allowed third parties to enumerate arbitrary phone numbers. | Medium | Fixed | Added `resolveIdentifierRateStore` / `userSearchRateStore` sliding-window throttles (`429`) and restricted phone matching strictly to the caller's own phone number. |
| WebAuthn Assertion & PBKDF2 Lock Hashing | `src/utils/biometrics.ts` | 113, 310 | `performWebAuthnAssertion()` accepted empty/minimal assertion payloads without inspecting `rawId`, `signature`, `authenticatorData`, or `clientDataJSON`, and `hashLockSecret()` used single-round salted SHA-256. | High | Fixed | Validated `rawId`, `signature`, `>= 37`-byte `authenticatorData`, and `clientDataJSON` (`type === 'webauthn.get'` + matching challenge), and upgraded `hashLockSecret()` to 100,000-iteration PBKDF2-SHA256 (`pbkdf2$100000$...`). |
| Non-Extractable Keystore Storage & Lock Integrity | `src/services/storageService.ts`, `src/components/SecurityLockScreen.tsx` | 164, 30, 190 | Client vault key material and lock backoff state relied on extractable session/string salts without hardware-backed non-extractable keys or HMAC tamper checks. | Medium | Fixed | Stored AES-GCM `CryptoKey` in IndexedDB (`fairshare_vault_keystore`, `extractable: false`) in browser contexts and added non-extractable HMAC-SHA-256 verification (`fairshare_lock_keystore`) with tamper lockout escalation. |
| Production CSP Font Alignment | `vercel.json` | 35 | `vercel.json` `Content-Security-Policy` omitted Google Fonts origins needed by the app stylesheet. | Low | Fixed | Allowed `https://fonts.googleapis.com` in `style-src` and `https://fonts.gstatic.com` in `font-src` without loosening `script-src 'self'`. |
| Firestore Account Deletion Lock | `security.rules` | 317 | `/fairshare_users/{userId}` permitted direct client-side document deletion (`allow delete`) outside authenticated server cleanup. | High | Fixed | Replaced client rule with `allow delete: if false;` so account deletion executes solely through `/api/auth/delete-account`. |
| Sub-Account Explicit `accountId` & Default Ledger Filter | `api/index.ts` | 4544, 5841, 17358, 20980, 24315 | `doesLedgerKeyBelongToKeys()` matched primary keys without excluding sub-accounts by default; `doesLedgerEntryMatchSubAccountOnlyServer()` matched primary ledgers by shared username; `/api/test/seed-wallet-cash` lacked sub-account isolation; `create-online`/`edit-pending` leaked primary `walletCash` when sharing primary `senderUsername`. | High | Fixed | Excluded sub-accounts by default in `doesLedgerKeyBelongToKeys()` (`includeSubAccounts` opt-in), blocked primary/generic-key matches inside `doesLedgerEntryMatchSubAccountOnlyServer()`, passed `{ includeSubAccounts: isSub }` in `resolveSenderWalletFromUsersAndLedgers()`, and isolated explicit sub `accountId` wallets in `seed-wallet-cash`, `create-online`, and `edit-pending`. |
| Currency-Conversion Overflow Cap | `api/index.ts` | 2313, 20348, 26699, 27379, 27838, 28834 | Huge finite inputs (`1e305`) passed `Number.isFinite()` checks, overflowed to `Infinity` inside `serverConvertBetweenCurrencies()`, and collapsed to `0` in `roundServerCurrency()`. | Medium | Fixed | Added `MAX_SAFE_FINANCIAL_AMOUNT` (`10_000_000_000_000`), enforced non-finite conversion errors in `serverConvertBetweenCurrencies()`, and rejected >max finite amounts across all financial routes. |
| Unconditional Production Test-Route Block | `api/index.ts` | 7620, 9085 | `ALLOW_PROD_LIVE_TEST_BOT` allowed bypassing test guards on `/api/test/*` and live-bot checks in production runtimes. | High | Fixed | Removed `ALLOW_PROD_LIVE_TEST_BOT` from `isAuthorizedLiveTestBot()` (`allowProdBot = !isProdRuntime()`) and forced `isTestUtilityAllowed()` to return `false` unconditionally in production. |
| Jittered SVG Glyphs & Decoy Bot Strokes | `api/index.ts` | 31513 | Static digit paths in `GET /api/auth/bot-challenge` emitted identical deterministic SVG paths across requests. | Medium | Fixed | Added per-request coordinate jitter (`jitterSvgPathCoordinates()`), randomized stroke widths, and faint decoy `<path>` strokes in `bot-challenge` SVGs. |
| Lookup Scoped Rate-Limits & Search Filtering | `api/index.ts` | 18863, 18935, 19062, 19110 | `resolve-identifier` scanned global `_accounts_list` ledgers on fallback and `/api/users/search` D1/KV branches did not filter deleted or expired-unverified users. | Medium | Fixed | Tightened `resolve-identifier` (`15/min` user, `25/min` IP) and `users/search` (`20/min` user, `30/min` IP) limits, removed global `getLedgers()` scan in `resolve-identifier`, and filtered D1/KV matches through `isSearchableUser()`. |
| Cross-Instance D1 Throttle Synchronization | `api/index.ts` | 29821, 29906 | `securityVerifyAttemptStore` synced to local disk and KV but omitted Cloudflare D1 `user_quotas` (`sec_throttle`), risking drift in D1-only deployments. | Medium | Fixed | Added `readPersistedThrottleEntry()`, `persistThrottleEntry()`, and `deletePersistedThrottleEntry()` syncing `sec_throttle` quotas with Cloudflare D1 alongside split files and KV. |
| Browser AES-Only Storage & PBKDF2 Hydration | `src/services/storageService.ts` | 121, 355, 582, 608 | `safeProtectedSet()` still wrote synchronous `fs_enc_v2:` records before async AES upgrade when IndexedDB keystore support existed, and `deriveWebCryptoAesKey()` used single-round SHA-256. | Medium | Fixed | Upgraded key derivation to 100,000-iteration PBKDF2-SHA256 (with legacy SHA-256 fallback), warmed `getOrCreateIndexedDbVaultKey()` during hydration, and prevented synchronous XOR writes in IndexedDB-capable browsers (`pendingAesKeys`). |
| Missing-HMAC Lock Tamper Escalation | `src/components/SecurityLockScreen.tsx` | 35, 191, 249 | Deleting `hmacTag` from persisted `localStorage` lock state while preserving a forged `tag` avoided IndexedDB HMAC tamper detection. | Medium | Fixed | Tracked `pendingLockHmacKeys` writes and escalated missing `hmacTag` entries as tamper lockouts (`60s`, `failCount >= 5`) whenever the IndexedDB HMAC keystore is active. |
| Full WebAuthn Origin, RP-Hash & Flag Checks | `src/utils/biometrics.ts` | 146, 150, 157 | `performWebAuthnAssertion()` checked challenge/type without validating `clientData.origin`, `authenticatorData` `UP`/`UV` bits, or `rpIdHash`. | High | Fixed | Enforced `clientData.origin === window.location.origin`, `UP` (`0x01`) + `UV` (`0x04`) flag bits, and `rpIdHash === SHA-256(window.location.hostname)`. |
| Direct Sync Metrics, History & Archive Resolution | `api/index.ts` | 2496, 2551, 17030, 30138, 31041, 31301 | `sanitizeDirectTxClientPayload()` used shallow spreads across transaction/history objects and deleted invalid `date` fields; direct sync allowed `< 0.05` non-settlement amounts; `sync/backup` peer fallback spread raw `clientTx`; `backup-merge` and `sync-batch` skipped `resolveTxArchiveStateServer()` on unprotected direct transactions. | High | Fixed | Enforced `>= 0.05` / `<= MAX_SAFE_FINANCIAL_AMOUNT` non-settlement bounds in `validateDirectTxPayloadMetrics()`, replaced shallow spreads with whitelisted field copies + ISO `date` fallback, sanitized peer fallback in `sync/backup`, and applied `resolveTxArchiveStateServer()` across `backup-merge` and `sync-batch` (preserving existing `mode`/status baseline fields). |
| Settle-Multi-Debt Partial Remaining Floor | `api/index.ts` | 28664, 28842 | Partial multi-debt settlements in `POST /api/transactions/settle-multi-debt` lacked a guard rejecting leftover balances between `0` and `0.05`. | High | Fixed | Rejected partial settlements leaving `0 < remainingAmount < 0.05` (`400 belowMinimumRemaining: true`) in both pre-mutation simulation and mutation execution loops. |
| Cloudflare KV Batch-Sync Persistence & Cleanup | `api/index.ts`, `api/cloudflare.ts` | 587, 8642, 31057, 31163, 611 | Multi-chunk `/api/transactions/sync-batch` state and per-user active batch quotas existed only in process memory (`batchSyncStore`) without cross-instance Cloudflare KV persistence or explicit `completed` flags. | Medium | Fixed | Added per-batch `withUserLocks` serialization, persisted chunk metadata, chunks, and user batch quotas to Cloudflare KV (`fairshare_batch_meta:`, `fairshare_batch_chunk:`, `fairshare_batch_user:`), registered cleanup prefixes in `clearCloudflareDatabase()`, and returned consistent `completed` flags. |
| Settled/Immutable Direct Sync Shield | `api/index.ts` | 16956, 16998 | `POST /api/sync/backup` checked `settled` only when `!clientTx.settled` and skipped `isImmutable` / confirmed request checks when `clientTx.updatedAt >= serverMatch.updatedAt`, and let stale clients flip `signedAmount` sign. | High | Fixed | Protected `isImmutable`, `settled`, and confirmed `isRequestCashflow` direct records unconditionally in `sync/backup` (preserving server amounts/history and resolving archive timestamps via `resolveTxArchiveStateServer`), and kept server `signedAmount` sign when newer. |
| Bidirectional Multi-Debt Rounding & Wallet Alignment | `api/index.ts` | 28634, 28643, 28683 | `settle-multi-debt` allowed small-currency payments (e.g. `10 LBP` vs `10 USD`) that rounded to `0.00` in debt currency to exit early with `200`, and summed unrounded debt totals for debtor wallet debit. | High | Fixed | Rejected initial payment rounding to zero (`400 roundingToZeroBlocked: true`) in both currency directions (`payment -> debt` and `debt -> payment`) and bound debtor `totalToApply` strictly to the simulated applied pool amount. |
| Authenticated Availability Check Quota | `api/index.ts` | 11739 | Authenticated callers (`Authorization: Bearer`) skipped the IP sliding-window quota on `/api/auth/check-availability`, permitting high-rate account enumeration from a signed-in session. | Medium | Fixed | Enforced a `30` checks / 10-minute sliding-window quota on authenticated non-bot callers alongside the `12` / 10-minute unauthenticated handshake quota. |

### Safeguards Verified

| Area | File | How It's Protected |
| :--- | :--- | :--- |
| Signed Session Tokens, Rotation & CSRF | `api/index.ts` | HMAC-SHA256 signed session tokens (`fs_tok_<payload>.<sig>`), `requireAuth()`, `canActForUser()`, `canActForAllIdentifiers()`, password-change token rotation, and CSRF origin checks enforce session integrity and tenant isolation. |
| Secret Stripping & Credential Hashing | `api/index.ts`, `src/services/storageService.ts`, `src/services/apiService.ts` | `sanitizeSafeUser()`, `stripSubAccountSecrets()`, `storageService.saveSettings()`, and `apiService.saveSession()` strip sensitive secrets and prevent raw auth tokens or plaintext lock PINs/patterns from persisting in `localStorage`. |
| Step-Up Authorization & 2FA | `api/index.ts`, `src/services/apiService.ts` | `/api/security/verify-step-up` verifies salted PINs/patterns and ECDSA P-256 WebAuthn assertions across account locks, account deletion, email change, and online/pending transaction actions; 2FA enforces TOTP replay blocking and threat-store throttling under 24h freeze guards. |
| Financial & Sync Integrity | `api/index.ts` | Exchange rates (±10% bounds, 5% triangular parity), authoritative debt currencies, creditor-only or verified creditor-approved settlement authority, dual-ledger mutual-friend netting, server-authoritative `walletCash` / `signedAmount`, 24-hour sensitive action freezes, and immutable-history shields are strictly enforced. |
| Client DOM & Prototype Hygiene | `src/*`, `api/index.ts` | Deep recursive `deepSanitize` strips `__proto__` / `constructor` / script tags server-side, and zero unsafe HTML sinks (`dangerouslySetInnerHTML`, `innerHTML`, `eval`) exist in client components. |

## PoC Verification

All verification traces below were executed directly against the application server and client utilities via Jest (`tests/security-new-audit-fixes.test.ts`: 7/7 passed; `tests/security-full-remediation.test.ts`: 14/14 passed; `tests/security-deep-audit-fixes.test.ts`: 13/13 passed; `tests/security-20-point-verification.test.ts`: 10/10 passed; `tests/security-completion.test.ts`: 12/12 passed; `tests/security-all-vulnerabilities.test.ts`: 10/10 passed; `tests/security-10-audit-fixes.test.ts`: 20/20 passed; `tests/security-16-point-checklist.test.ts`: 5/5 passed; `tests/security-remaining-vulns.test.ts`: 14/14 passed; `tests/security-audit-7-fixes.test.ts`: 14/14 passed — **119/119 security tests passing across 10 suites**).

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

### Sync Settlement Approval Spoofing, Registration ID Rejection & Online State Enforcement

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Bilateral Approval Tampering & Client State Injection |
| Impact | Critical |
| Affected File | `api/index.ts:10637`, `api/index.ts:15081`, `api/index.ts:18579`, `api/index.ts:19290` |
| Test Scenario | Debtor forged `pendingSettlement` / `pendingExtension` across sync endpoints and tested `hasValidCreditorSettlementApproval` with missing/self/outsider approvers; submitted victim IDs in `/api/auth/register-init` and forged `CONFIRMED` / `settled: true` / `isImmutable: true` in `POST /api/transactions/create-online`. |

#### How It Was Fixed
Restored `pendingSettlement` and `pendingExtension` from server state during sync, validated creditor identity in `hasValidCreditorSettlementApproval()`, forced `generateServerUserId()` on registration, and forced `PENDING_APPROVAL` / `settled: false` / `isImmutable: false` on `create-online` storage and response payloads.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Forged `pendingSettlement` enters sync or debtor invokes all 4 settlement routes | Stripped on sync; settlement routes reject debtor (`403 debtorDirectSettleForbidden: true`); `hasValidCreditorSettlementApproval` rejects self/outsider approvers |
| 2 | Registration payload passes victim or custom `id`/`userId` | Client IDs ignored; `usr-*` ID assigned by server |
| 3 | `create-online` sends `CONFIRMED`, `settled: true`, `isImmutable: true` | Stored and returned as `PENDING_APPROVAL`, `settled: false`, `isImmutable: false` |

#### Conclusion
**Fix Verified** - Sync and creation routes strip client approval metadata and enforce server-issued identities and initial transaction states.

### Bilateral Netting Isolation, Multi-Currency Parity & Server Cashflow Computation

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Cross-Currency Calculation Bypass, Netting Spoofing & Signed Amount Manipulation |
| Impact | High |
| Affected File | `api/index.ts:22165`, `api/index.ts:22828`, `api/index.ts:25004`, `api/index.ts:25443` |
| Test Scenario | Invoked `/api/debts/netting` for non-friends and single-ledger direct debts; switched currency from `EUR` to `KWD` in `modify-debt`; supplied mismatched `debtCurrency` in `tri-currency-settle`; sent spoofed positive `signedAmount` (`+999999`) on an `EXPENSE` update in `edit-direct`. |

#### How It Was Fixed
Enforced mutual `ACCEPTED` friendship and dual-ledger confirmed debt matching in `debts/netting`, computed USD-equivalent deltas and blocked immediate currency changes in `modify-debt`, rejected forged `debtCurrency` against authoritative debt records in `tri-currency-settle`, and recomputed `signedAmount` server-side in `edit-direct`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Non-friend or single-ledger direct debt sent to `/api/debts/netting` | Blocked (`403 notFriends: true` / `400`); confirmed bilateral friend debts settle (`200`) |
| 2 | Creditor switches `100 EUR -> 99 KWD` on `modify-debt` or passes mismatched `debtCurrency` on `tri-currency-settle` | `modify-debt` forces counterparty approval (`appliedImmediately: false`); `tri-currency-settle` rejects (`400 currencyMismatch: true`) |
| 3 | `edit-direct` receives `EXPENSE` `50 USD` with `signedAmount: +999999` | Server ignores client `signedAmount`, persists `-50`, and updates `walletCash` accurately (`470`) |

#### Conclusion
**Fix Verified** - Netting requires mutual confirmed friend ledgers, currency-change approvals and debt currencies are enforced server-side, and wallet balances use server-computed amounts.

### Extended 24-Hour Freeze, Sub-Account Controls & Step-Up Enforcement

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Account Management Access Control & Step-Up Coverage |
| Impact | Medium |
| Affected File | `api/index.ts:12615`, `api/index.ts:16850`, `api/index.ts:17766`, `api/index.ts:26868` |
| Test Scenario | Verified conflict guards on friend endpoints; tested invalid formats, direct email modification, and custom sub-account IDs on `/api/sync/accounts`; tested PIN step-up enforcement and post-password-change 24h freezes across `send-email-change-otp`, `verify-email-change`, `update-profile`, `sync/accounts`, `create-online`, `respond-online`, `edit-pending`, `extend-debt`, and 2FA endpoints. |

#### How It Was Fixed
Applied multi-identifier conflict detection on friend routes, format and OTP email-change restrictions on `/api/sync/accounts`, server ID generation for sub-accounts, and `enforceSensitiveActionFreeze()` / `requireStepUpIfConfigured()` guards across all sensitive account and transaction routes with client step-up retry support.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Mixed identifiers hit `friends/requests`, `friends/status`, or `friends/respond` | Blocked (`403`) while matching user actions succeed (`200`) |
| 2 | `/api/sync/accounts` receives email change on existing account or custom sub-account ID | Email change rejected (`400 requiresEmailOtpVerification: true`); new sub-account assigned `usr-*` ID |
| 3 | PIN-configured or password-rotated caller invokes protected transaction, email-change, profile, and 2FA endpoints | Missing step-up rejected (`403 stepUpRequired: true`); valid `stepUpToken` succeeds (`200`); 24h freeze blocks all 11 routes (`403 sensitiveActionFrozen: true`) |

#### Conclusion
**Fix Verified** - Account, friend, email-change, 2FA, and pending/online transaction flows enforce step-up verification, conflict checks, and post-credential-reset freezes.

### Deep Edge-Case Hardening: Bare Sync Stripping, Batch Scoping, Account Secret Hygiene & Request-Cashflow Sender Binding

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Edge-Case State Injection, Cross-User Batch Collision & Request Edit Bypass |
| Impact | High |
| Affected File | `api/index.ts:2385`, `api/index.ts:3797`, `api/index.ts:16995`, `api/index.ts:22247`, `api/index.ts:26457` |
| Test Scenario | Uploaded bare non-direct transactions carrying forged `pendingSettlement`/`pendingExtension`/`confirmedBy`/`isDeletedPeerSnapshot` across `sync/backup` and `sync/backup-merge`; collided identical `batchId` chunks between two users on `sync-batch`; sent `scrypt$` password hashes and `role`/`isAdmin`/`pinHash` attributes to `sync/accounts`; had a recipient invoke `edit-direct` against a `PENDING_APPROVAL` request cashflow. |

#### How It Was Fixed
Hardened `sanitizeDirectTxClientPayload()` unconditionally across new and existing sync records, scoped `batchSyncStore` keys per `effectiveUserId`, blocked `scrypt$` inputs and stripped privilege/secret attributes in `sync/accounts` and `stripSubAccountSecrets()`, and restricted `edit-direct` on `isRequestCashflow` transactions exclusively to the sender.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Forged non-direct transaction arrives via `sync/backup` or `sync/backup-merge` | All approval/settlement/snapshot fields stripped before storage & restore |
| 2 | Two distinct users post chunks sharing the same `batchId` on `sync-batch` | Keys isolate to `${effectiveUserId}:${batchId}`; victim batch never completes prematurely |
| 3 | `sync/accounts` receives `scrypt$` string or injected `role`/`isAdmin`/`pinHash` | `scrypt$` rejected (`400`); privilege/secret fields omitted from persisted/returned data |
| 4 | Recipient submits `edit-direct` on a `PENDING_APPROVAL` request cashflow | Rejected (`403`); sender edit on same pending request succeeds (`200`) |

#### Conclusion
**Fix Verified** - Deep-audit edge cases across sync sanitization, chunked batch scoping, sub-account hygiene, request-cashflow edit ownership, online debt residual balance/currency validation, and creditor approval consistency are closed and regression-tested.

### 16-Point Remediation Conflicts, Reset Ordering, Anti-Enumeration & Friend Protection

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Auth Ordering, Flow-Lock Bypass, Anti-Enumeration & Rule Coverage |
| Impact | Critical |
| Affected File | `api/index.ts:913`, `api/index.ts:12679`, `api/index.ts:17951`, `api/index.ts:22900`, `api/index.ts:27192`, `api/index.ts:27872`, `api/index.ts:28246`, `security.rules:314` |
| Test Scenario | Submitted `reset-password-with-otp` with wrong/omitted `totpCode` on a 2FA-enabled user; attempted `webauthn-register` on a 2FA-only account without password; sent `edit-direct` flipping `flowType` on a pending request cashflow; requested `send-reset-otp`/`friends/send-request` for unverified/nonexistent targets; spoofed `isLocal: true` in `contacts/validate-delete`; disabled 2FA with password only vs password + TOTP; verified `isRequestCashflow && dueDate` wallet/creditor rules and `idempotencyCache` user isolation. |

#### How It Was Fixed
Ordered 2FA TOTP checks ahead of password mutations and OTP deletion on `reset-password-with-otp` (clearing session cookies on `requires2FA: true`), enforced `currentPassword` on `webauthn-register` for 2FA-only accounts, locked `flowType` + `dueDate` on `edit-direct`, enforced sequential password + TOTP proof on `2fa/disable`, removed phantom friend request leaks, ignored client `isLocal` spoofing for verified friends in `validate-delete`, removed `script-src 'unsafe-inline'`, bound bot challenges to IP/UA with rate limits, and wired `isSignAndCurrencyStable()` in `security.rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Wrong `totpCode` hits `reset-password-with-otp` | Rejected (`401`) without altering password or consuming OTP; missing `totpCode` clears cookie and returns `requires2FA: true` without token |
| 2 | `webauthn-register` on 2FA-only user or `2fa/disable` with password only | Rejected (`403 requiresPassword` / `401`) without burning `lastUsedTotpStep` |
| 3 | `edit-direct` flips `flowType` on `isRequestCashflow` or `validate-delete` sends `isLocal: true` for friend | `edit-direct` rejects (`400`); `validate-delete` detects server friend/unsettled debt (`400 canDelete: false`) |
| 4 | Unknown/unverified target in `friends/send-request` and `respond-online` regex/amount spoof | Uniform `freq_*` response without `fakeSuccess`/`isPhantom`; `respond-online` preserves authoritative `100 USD` debt |

#### Conclusion
**Fix Verified** - All 16-point remediation conflicts, 2FA/reset/WebAuthn edge cases, anti-enumeration leaks, dated-request cashflow authority, CSP/bot throttling, and Firestore rules are corrected and verified across all 51/51 security tests.

### Deep Verification Extensions: Mirror-Alias Locks, Sync Bounds & Profile Propagation

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Distributed Lock Alias Gaps, Payload Bounds & Profile Propagation Hygiene |
| Impact | High |
| Affected File | `api/index.ts:7279`, `api/index.ts:13635`, `api/index.ts:17567`, `api/index.ts:24538`, `api/index.ts:27598` |
| Test Scenario | Settled a bilateral debt via canonical `txId` then attempted duplicate `partial-repayment` / `ledger/settle` using the peer `tx_mirror_*` ID; synced forged `isImmutable`/`settled`/`confirmedBy`/`isDeletedPeerSnapshot`/`pendingAmountModification` fields via `sync/backup`; submitted invalid `settlementRateType`, spoofed `modId`, and 18 `newReasons` entries to `edit-pending`; posted unvalidated arbitrary sub-account entries to `sync/accounts` and 2,001 items to `sync-batch`; tested XSS `name` and SVG `avatarImage` payloads on `update-profile`. |

#### How It Was Fixed
Added `expandTxLockAliases()` (resolving both prefix and `resolveLinkedDebtIdsServer()` `originalTxId` links) + `acquireCloudflareTxLocks()` + `markRecentlySettledAliases()` across all resolution/edit/settlement endpoints, clamped `reasons` arrays (`<= 12`), bounded `sync-batch` (`2000/chunk`, `10000/batch`), tightened `sync/accounts` unvalidated fallback rejection (`400`), and propagated validated `avatarImage` / sanitized `name` & `avatarColor` on `update-profile`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `partial-repayment` / `ledger/settle` called on `tx_mirror_*` after canonical settlement | Blocked via `hasAnyRecentlySettledAlias()` (`409 Conflict`) |
| 2 | Forged `isImmutable`/`settled`/`confirmedBy`/`isDeletedPeerSnapshot` sent in `sync/backup` | Stripped server-side; persisted record starts `PENDING_APPROVAL` and mutable |
| 3 | `edit-pending` receives invalid `settlementRateType`, spoofed `modId`, and 18 `newReasons` | Invalid rate rejected (`400`); server generates `mod_pend_*`; `reasons` clamped to 12 sanitized items |
| 4 | Unvalidated `sync/accounts` entry, >2,000-item `sync-batch` chunk, or SVG `avatarImage` in `update-profile` | Rejected (`400`); valid `update-profile` strips HTML/scripts across user and contacts |

#### Conclusion
**Fix Verified** - Mirror-alias replay/race paths, payload size/item caps, sync metadata stripping, and profile propagation sanitization pass end-to-end verification in `[Deep Audit #20]`.

### Residual Audit Verification & Fixes: 2FA Reset, Sub-Account Step-Up, Wallet Accounting & Prepaid Reconciliation

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Residual Auth/Step-Up Isolation, Prepaid Wallet Lifecycle & Rate-Limit Hardening |
| Impact | Critical |
| Affected File | `api/index.ts:944`, `api/index.ts:8359`, `api/index.ts:12988`, `api/index.ts:13734`, `api/index.ts:23032`, `api/index.ts:28384`, `security.rules:280` |
| Test Scenario | Tested `reset-password-with-otp` with omitted/wrong TOTP; issued sub-account step-up tokens with `accountId` and replayed them on `UPDATE_SECURITY_LOCK` / `CHANGE_EMAIL` / `DELETE_ACCOUNT`; attempted $0 lending, skipSenderRefund spoofing, double-refunding, and trivial `0.05` `FULL_SETTLEMENT` wiping; verified username prefix isolation (`ali` vs `ali_work`), self-service username renaming, unprefixed API CSP, SPA nonce CSP, IP-only tx write rate limits (rotating `x-device-id`), `edit-pending` prepaid inflation blocking, and once-only 7-day expired prepaid pending refund across peer and sender ledger restores. |

#### How It Was Fixed
Enforced fail-closed `twoFactorEnabled` TOTP checks before password mutation on reset, bound step-up verification to explicit `accountId` / hashed sub-account lock secrets, isolated unprefixed API CSP from SPA nonce CSP, removed `x-device-id` from `checkTxWriteRateLimit` keys, reconciled `walletCash` deltas in `edit-pending` / `edit-direct`, and persisted idempotent single-refund keys for 7-day expired prepaid pending requests alongside tightened `/fairshare_users` Firestore rules.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `reset-password-with-otp` omits `totpCode` or `verify-step-up` uses sub-account `accountId` on primary actions | Reset returns `401 requires2FA: true` without mutating `passwordHash`; sub-account step-up/replay returns `403` |
| 2 | $0 wallet lend, `skipSenderRefund` cancel, double-cancel, or trivial `FULL_SETTLEMENT` hits `create-online`/`respond-online` | Rejected (`400 insufficientWalletCash` / insufficient settlement amount) and `walletCash` never inflates |
| 3 | `edit-pending` inflates prepaid amount above wallet or 7-day expired prepaid pending request is pruned across peer + sender restores | Inflation blocked (`400 insufficientWalletCash`); expired prepaid request refunds sender's `walletCash` exactly once |
| 4 | Unprefixed API/SPA requests, `update-profile` self-rename, or rotating `x-device-id` tx writes hit middleware | API emits `default-src 'none'`; SPA emits `'nonce-...'`; self-rename works with password (`200`); tx write limit enforces IP `429` |

#### Conclusion
**Fix Verified** - All 16 residual audit points and newly discovered verification gaps are remediated and confirmed passing across all 6 security suites.

### Follow-Up Audit: Cross-Account Lockout Isolation, Quota Hardening & Complete 16-Point Regression Expansion

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Auth Lockout Isolation, Quota Bypass, Ledger Key Matching & Frontend Bot-Token Binding |
| Impact | High |
| Affected File | `api/index.ts:5819`, `api/index.ts:7931`, `api/index.ts:9633`, `api/index.ts:12303`, `src/components/AuthScreen.tsx:1073`, `src/components/AccountSecurityView.tsx:1969` |
| Test Scenario | Exhausted wrong passwords against User A then logged into User B from the same IP before retrying User A; rotated `x-device-id` across 6 sub-account creations under one owner; tested `tri-currency-settle` with +8% client-skewed rates against server reference parity; tested `acc_sub_` and multi-segment ledger prefix collisions (`ali` vs `ali_acc_sub_1`); mutated `'USD'` / `__PROTO__` via `/api/test/set-rate`; validated `security.rules` fail-closed guards, `public/env-init.js` HMR-only suppression, `biometrics.ts` WebAuthn fail-closed behavior, `validate-backup` mandatory checksums, `edit-direct` `dueDate` presence locking, and unauthorized debt reminders. |

#### How It Was Fixed
Tracked per-target `failedTargets` on `threatStore` (and skipped failure tracking under `bypassThreat`) so unrelated logins never clear another victim's IP brute-force lockout, enforced owner + trusted-IP quotas in `canCreateSubAccount()`, closed `acc_sub_` cross-user prefix matching in `doesLedgerKeyBelongToKeys()`, locked `/api/test/set-rate` against `'USD'` and non-allowlisted currencies, and enforced server-issued `botToken` verification across all frontend authentication and credential-change `<AntiBotChallenge>` widgets.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | User B succeeds on login from an IP locked out against User A | `remainingIpTargets` preserves User A's lockout; retry on User A returns `429` |
| 2 | Owner attempts 6th sub-account creation while rotating `x-device-id` headers | `owner::${ownerUserId}` quota rejects the 6th request (`429`) |
| 3 | Skewed +8% `tri-currency-settle` or colliding `alix_acc_sub_1_online` ledger key evaluated | Server applies `refAtoB`/`refBtoC` (`settledAmountInA: 46`, `creditedAmountInC: 50`) and rejects cross-user ledger ownership (`false`) |
| 4 | Invalid `/api/test/set-rate` (`USD`/`__PROTO__`), forged backup checksum, `dueDate` toggling in `edit-direct`, or unauthorized reminder hits endpoints | All rejected (`400`/`403`); all 14/14 checks in `security-remaining-vulns.test.ts` and 70/70 across 6 suites pass |

#### Conclusion
**Fix Verified** - Independent re-audit confirmed permanent closure of all 16 reported vulnerabilities and follow-up edge cases across backend, frontend, Firestore rules, and all 70/70 security regression tests.

### 7-Vulnerability Audit Verification & Email-Change Pre-Lookup Throttle Hardening

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Wallet Inflation, Reversed Settlement Accounting, Step-Up/2FA Coverage, FX Parity, Multi-IP Throttling & Client Lock Hardening |
| Impact | Critical |
| Affected File | `api/index.ts:2440`, `api/index.ts:4332`, `api/index.ts:12720`, `api/index.ts:13915`, `api/index.ts:21438`, `api/index.ts:25830`, `api/index.ts:30328`, `src/components/SecurityLockScreen.tsx` |
| Test Scenario | Synced direct `EXPENSE`/`INCOME`/`YOU_GAVE_THEM` records with inflated `walletCash` and `serverWalletApplied` flags then attempted `delete-direct` / `edit-direct`; accepted creditor-initiated `settledDebtIds` settlements in `respond-online` (plus mixed-direction debt batches); replayed sub-account `stepUpToken` on primary actions (`EXPORT_BACKUP`, `CHANGE_PASSWORD`, `SET_2FA`, `SETTLE_DEBT`, `UNFRIEND`); submitted `change-password` without step-up or 2FA TOTP; passed skewed client rates inside ±10% to `partial-repayment` and `tri-currency-settle`; sent tampered/no-telemetry requests to `/api/auth/verify-bot-challenge` and multi-IP brute-force OTP probes to `verify-email-change`, `verify-step-up`, `change-password`, `reset-password-with-otp`, `2fa/*`, and `/api/auth/login`; inspected `SecurityLockScreen.tsx`, `biometrics.ts`, and encrypted `storageService.ts` caches. |

#### How It Was Fixed
Verified all 7 protections in server and client code and closed a residual ordering gap in `POST /api/auth/verify-email-change` where `checkSecurityVerifyThrottle()` previously ran only after checking whether `pendingEmailChanges` still existed (which could be purged on the 5th failed OTP), ensuring subsequent multi-IP or single-IP probes immediately receive `429`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Inflated direct transactions or client `walletCash` enter `sync/backup`, `backup-merge`, `sync-batch`, `delete-direct`, or `edit-direct` | Client `serverWallet*` flags are stripped (`api/index.ts:2440`); `delete-direct`/`edit-direct` refuse unbacked cash refunds or unbacked income increases (`400`) |
| 2 | Debtor accepts creditor's `settledDebtIds` request in `respond-online`, or mixed-direction debts are supplied | `settledDebtIds` direction validated (`400 mixedDirectionSettlementBlocked`); execution resolves payer vs recipient from authoritative debt copies and credits the creditor |
| 3 | Sub-account `stepUpToken` hits primary/export/tx routes, or 2FA-enabled user invokes `change-password` without TOTP or step-up | Sub-account tokens rejected (`403`); `change-password` enforces `CHANGE_PASSWORD` primary step-up + old password + TOTP (`401`/`403`) |
| 4 | Skewed FX rates (inside or >±10%) hit `partial-repayment`/`tri-currency-settle`, or 6th OTP probe hits `verify-email-change` across rotating IPs | >±10% rejected (`400`), inside ±10% uses server `ref*` rate exclusively; 6th `verify-email-change` attempt triggers early `checkSecurityVerifyThrottle()` (`429`); all 14/14 checks in `tests/security-audit-7-fixes.test.ts` and 84/84 across 7 suites pass |

#### Conclusion
**Fix Verified** - All 7 critical, high, and medium audit findings plus the newly discovered `verify-email-change` pre-lookup throttling gap are closed and verified by `tests/security-audit-7-fixes.test.ts` (14/14 passing).

### Deep Audit Follow-Up: Sub-Account Sync/Settlement Scope, Deletion OTP Step-Up & Live AES-GCM Vault

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Cross-Account Purge/Wallet Leakage, Step-Up Gap on Deletion OTP & Client Storage Cryptography |
| Impact | High |
| Affected File | `api/index.ts:14743`, `api/index.ts:16594`, `api/index.ts:26667`, `src/services/storageService.ts:465`, `src/services/apiService.ts:3605`, `src/main.tsx:6` |
| Test Scenario | Synced `deletedTransactionIds` / `deletedContactIds` / `unfriendedPeers` between primary and sub-accounts (`POST /api/sync/backup`), executed bilateral `partial-repayment` on a primary debtor while keeping an isolated EUR sub-account wallet, invoked `POST /api/auth/delete-account/request-otp` with and without a `DELETE_ACCOUNT` `stepUpToken` on a PIN-protected account, and persisted transactions through `storageService.saveTransactions()` before clearing RAM cache and running `hydrateVaultAesGcmCache()`. |

#### How It Was Fixed
Restricted `POST /api/sync/backup` incoming-pending scans and purge loops strictly to `belongsToBackupScope()`, excluded sub-account ledgers from primary debtor/creditor wallet reads and writes in `partial-repayment`, `ledger/settle`, `settle-multi-debt`, and `tri-currency-settle`, enforced `requireStepUpIfConfigured(..., 'DELETE_ACCOUNT')` on `/api/auth/delete-account/request-otp` with client retry support, and wired `protectVaultAesGcmAsync` / `unprotectVaultAesGcmAsync` (`fs_aes_v1:`) + startup hydration across `storageService.ts`, `apiService.ts`, and `main.tsx`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Primary and sub-account cross-purge `deletedTransactionIds` / `deletedContactIds` in `POST /api/sync/backup` | `belongsToBackupScope()` isolates each ledger; neither account's items are deleted |
| 2 | Creditor records `partial-repayment` against primary debtor owning a `0 EUR` sub-account | Sub-account `walletCash` (`0`) and `walletCurrency` (`EUR`) remain untouched |
| 3 | PIN-protected user calls `/api/auth/delete-account/request-otp` without vs with `DELETE_ACCOUNT` `stepUpToken` | Missing token returns `403 stepUpRequired: true`; valid token issues OTP (`200`) |
| 4 | `storageService.saveTransactions()` seals data, flushes Web Crypto AES-GCM (`fs_aes_v1:`), clears cache, and hydrates | Stored value upgrades to `fs_aes_v1:` and `hydrateVaultAesGcmCache()` restores plaintext records cleanly |

#### Conclusion
**Fix Verified** - All 7 initial deep-audit checks in `tests/security-deep-audit-fixes.test.ts` passed (`[#1]`–`[#7]`).

### Extended Deep-Audit Follow-Up: `usr-*` Sub-Accounts, Sync-Batch/Backup-Merge, Multi-OTP Throttling & Unload/Settings Vault Encryption

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Cross-Account Sync/Validation Leakage, Deletion Resurrection, Multi-OTP Brute Force & Unencrypted Browser Snapshots |
| Impact | High |
| Affected File | `api/index.ts:5901`, `api/index.ts:13269`, `api/index.ts:14993`, `api/index.ts:28823`, `api/index.ts:29774`, `api/index.ts:30033`, `src/services/apiService.ts:152`, `src/services/storageService.ts:1447` |
| Test Scenario | Synced `transactions/sync-batch` and `sync/backup-merge` onto fresh `usr-*` and `acc_sub_*` sub-accounts while primary held `750 USD`; attempted to resurrect `deletedTransactionIds`/`deletedContactIds` and mutate a `settled: true` debt via `backup-merge`; tested `contacts/validate-delete` and `export-backup` between settled primary and `-200 USD` unsettled sub-account; rotated IPs and re-issued OTPs past failure #5 on `delete-account` and `reset-password-with-otp`; inspected `PENDING_UNLOAD_BACKUP_KEY` and `fairshare_settings_*` in `localStorage` before and after `hydrateVaultAesGcmCache()`. |

#### How It Was Fixed
Extended `isSubAccountLedgerEntryServer()` for `usr-*` and mismatched `accountId` scopes, isolated sub-account initialization (`walletCash: 0`) plus non-resurrection and `settled`/confirmed-cashflow immutability across `sync-batch` and `backup-merge`, isolated `contacts/validate-delete`, `export-backup`, `debts/netting`, and bilateral settlement ledger loops, added cross-OTP escalating throttling (`429 rateLimitExceeded`) across all 4 OTP endpoints, and encrypted `PENDING_UNLOAD_BACKUP_KEY` and `fairshare_settings_*` via `safeProtectedGet`/`safeProtectedSet`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `sync-batch` and `backup-merge` target `usr-*` / `acc_sub_*` sub-accounts and attempt deleted/settled overwrite | Sub-account `walletCash` stays `0`, deleted records remain purged, and settled transactions stay locked |
| 2 | `contacts/validate-delete` runs on primary vs unsettled sub-account, followed by scoped `export-backup` | Primary succeeds (`200`), sub-account blocks (`400`), and export returns sub-account ledger only |
| 3 | Attacker exhausts OTP #1, requests OTP #2, and submits another wrong OTP across rotating IPs | `checkSecurityVerifyThrottle()` triggers escalating `429 rateLimitExceeded` |
| 4 | Unload snapshot and settings are persisted, flushed to `fs_aes_v1:`, cleared from memory, and hydrated | Raw `localStorage` holds ciphertext only; round-trip decryption restores exact snapshot and settings |

#### Conclusion
**Fix Verified** - All 11/11 checks (`[#1]`–`[#11]`) in `tests/security-deep-audit-fixes.test.ts` and tests across prior suites pass cleanly.

### Full 10-Point Remediation: Sub-Account Sync/Reset Isolation, Persistent Throttling, 2FA Password Proof, Vector Bot Challenge & Client Crypto

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Cross-Account Wallet Isolation, Brute-Force Persistence, Bot/Enum Hardening & Client Keystore Integrity |
| Impact | High |
| Affected File | `api/index.ts:5944`, `api/index.ts:9033`, `api/index.ts:13147`, `api/index.ts:18779`, `api/index.ts:20346`, `api/index.ts:23851`, `api/index.ts:26455`, `api/index.ts:29635`, `api/index.ts:30876`, `api/index.ts:31232`, `src/utils/biometrics.ts:113`, `src/services/storageService.ts:164`, `src/components/SecurityLockScreen.tsx:30`, `vercel.json:35`, `security.rules:317` |
| Test Scenario | Executed sub-account prepaid lending (`create-online`), pending amount edits (`edit-pending`), and password reset (`send-reset-otp` + `reset-password-with-otp` Gmail aliases) while asserting primary `walletCash` and `isSubAccount` preservation; probed `POST /api/auth/2fa/setup` without/with wrong passwords and cleared `securityVerifyAttemptStore` between guesses; verified non-finite `'Infinity'` amounts/rates across `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle`; validated distorted `<path>` bot-challenge SVG without `<text>`, single-use atomic verification, production `LIVE_TEST_BOT_SECRET` blocking, and third-party phone enumeration blocking in `resolve-identifier`; verified PBKDF2-SHA256 `hashLockSecret()`, strict `PublicKeyCredential` assertions, IndexedDB non-extractable keystores, `vercel.json` CSP font headers, and `security.rules` user deletion denial. |

#### How It Was Fixed
Closed residual sub-account contamination paths in online transaction/friend/reset handlers and canonical Gmail OTP reset lookups, persisted `securityVerifyAttemptStore` across disk/Cloudflare KV, gated `/api/auth/2fa/setup` behind mandatory current-password proof + throttling, validated finite numeric settlement amounts/rates and creditor `payerUsername` participation, hardened SVG bot challenges with distorted vector `<path>` digits and production test-bot restrictions, throttled identifier/search lookups while denying third-party phone resolution, upgraded client lock hashing and WebAuthn assertions, backed browser AES-GCM/HMAC keys with non-extractable IndexedDB keystores, updated `vercel.json` font directives, and locked `/fairshare_users/{userId}` deletes in `security.rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Sub-account runs `create-online` (`80 USD`), `edit-pending` (`120 USD`), and `send-reset-otp` while primary holds `900 USD` | Sub-account debit stays in sub-account ledger (`primary walletCash === 900`); `isUserRecordSubAccountServer()` stays `true` |
| 2 | Caller calls `/api/auth/2fa/setup` without password or fails 4 wrong passwords, clears in-memory map, and retries | Missing password returns `401 requiresPassword: true`; persistent store blocks retry #5 (`429 rateLimitExceeded`) |
| 3 | Attacker sends `'Infinity'` to settlement routes, spoofs test-bot secret in prod, or resolves third-party phone via `resolve-identifier` | Non-finite values rejected (`400`); prod test route returns `403`; third-party phone returns `404` while own phone resolves (`200`) |
| 4 | Client generates SVG challenge, hashes lock secret via `hashLockSecret()`, and checks `vercel.json` / `security.rules` | Vector `<path>` SVG contains no `<text>` and consumes atomically; hash matches `^pbkdf2\$100000\$`; CSP allows Google Fonts; Firestore denies client delete (`allow delete: if false;`) |

#### Conclusion
**Fix Verified** - All 7 initial checks in `tests/security-full-remediation.test.ts` passed.

### Residual Hardening Pass: Explicit `accountId` Isolation, Conversion-Overflow Caps, Jittered SVG & Full WebAuthn Binding

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Sub-Account Ledger Leakage on Shared Usernames, Finite Conversion Overflow, Production Test-Route Exposure, Bot SVG Fingerprinting & Client WebAuthn/Storage Hardening |
| Impact | High |
| Affected File | `api/index.ts:2313,4544,5841,7620,9085,17358,18863,19062,20348,20980,24315,29821,31513`, `src/utils/biometrics.ts:146`, `src/services/storageService.ts:355`, `src/components/SecurityLockScreen.tsx:249` |
| Test Scenario | Invoked `doesLedgerKeyBelongToKeys()` with primary keys vs sub-account entries; registered and seeded an explicit `accountId` sub-account (`20 USD`) alongside primary `walletCash` (`500 USD`) and executed `create-online` (`10 USD` ad-hoc unseeded, `30 USD` over-balance, `15 USD` valid) and `edit-pending` (`18 USD`) while sharing primary `senderUsername`; submitted `1e305` finite overflow values across `create-online`, `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle`; fetched consecutive `/api/auth/bot-challenge` SVGs; probed `/api/test/seed-wallet-cash` under `VERCEL_ENV=production` even with `ALLOW_PROD_LIVE_TEST_BOT=true`; and tampered with WebAuthn `clientData.origin`, `authenticatorData` `UV` flags, and `rpIdHash` in `promptBiometricAuth()`. |

#### How It Was Fixed
Defaulted `doesLedgerKeyBelongToKeys()` to exclude sub-account keys unless `{ includeSubAccounts: true }` is passed, blocked shared-username primary ledger matching inside `doesLedgerEntryMatchSubAccountOnlyServer()`, isolated sub-account wallets in `seed-wallet-cash`, `create-online`, and `edit-pending` (even when `senderUsername` resolves to the primary user), added `MAX_SAFE_FINANCIAL_AMOUNT` and non-finite overflow guards in `serverConvertBetweenCurrencies()` across all financial endpoints, removed `ALLOW_PROD_LIVE_TEST_BOT` so `/api/test/*` unconditionally returns `403` in production, randomized SVG `<path>` coordinates and decoy strokes per challenge, synced security throttles with Cloudflare D1 `user_quotas`, and enforced full WebAuthn assertion checks plus PBKDF2-SHA256 / AES-only browser storage and missing-HMAC tamper detection.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | `doesLedgerKeyBelongToKeys()` evaluates sub-account keys without `includeSubAccounts`; sub `accountId` (`0`/`20 USD`) calls `create-online` (`30`/`15 USD`) and `edit-pending` (`18 USD`) with primary `senderUsername` (`500 USD`) | `doesLedgerKeyBelongToKeys()` returns `false` (`true` only with opt-in); `30 USD` fails `400 insufficientWalletCash: true`; `15 USD` + `edit-pending` `18 USD` deduct strictly `20 -> 5 -> 2 USD` while primary stays `500 USD` |
| 2 | `1e305` payload hits `create-online`, `partial-repayment`, `settle-multi-debt`, and `tri-currency-settle` | Rejected by `MAX_SAFE_FINANCIAL_AMOUNT` / non-finite conversion checks (`400`) |
| 3 | Caller fetches two consecutive `bot-challenge` SVGs and probes `/api/test/seed-wallet-cash` with `VERCEL_ENV=production` + `ALLOW_PROD_LIVE_TEST_BOT=true` | `challengeSvg` path coordinates differ on every issue; `/api/test/*` returns `403` unconditionally |
| 4 | Mock WebAuthn assertion sends wrong `origin`, missing `UV` flag (`0x01`), or zeroed `rpIdHash` to `promptBiometricAuth()` | `performWebAuthnAssertion()` rejects all three tampered assertions (`false`) while valid ECDSA P-256 assertions succeed (`true`) |

#### Conclusion
**Fix Verified** - All 14 checks (`[1]`–`[10]`, `[5b]`, `[6b]`, `[8b]`, `[1b]`) in `tests/security-full-remediation.test.ts` and all 5/5 checks in `tests/security-16-point-checklist.test.ts` passed.

### 7-Vulnerability Audit Verification & Gap Closure: Sync Payload Hygiene, Multi-Debt Rounding/Floor, Sync-Batch KV Persistence & Auth/2FA Controls

#### Summary
| Field | Value |
| :--- | :--- |
| Issue Type | Direct Sync Injection, Multi-Currency Settlement Rounding & Concurrency Locks, Distributed Batch Quotas, Overflow Ceilings, Bot Challenge & 2FA Account Deletion |
| Impact | High |
| Affected File | `api/index.ts:587,2496,2551,8642,11594,11824,15473,17030,25375,28664,28842,30138,31041,31301,32214`, `api/cloudflare.ts:611` |
| Test Scenario | Submitted direct transactions with unsupported currencies, `< 0.05` amounts, `> MAX_SAFE_FINANCIAL_AMOUNT` values, XSS/prototype-pollution keys, poisoned `repaymentHistory` fields, and stale `unarchivedAt` timestamps across `sync/backup`, `backup-merge`, and `sync-batch`; executed `settle-multi-debt` without `debtTransactionIds` against a `100 LBP` debt using `USD` payment (plus concurrent `activeResolvingTransactions` conflict and partial `9.98 USD` settlement leaving `0.02 USD`); validated `sync-batch` duplicate rejection, cross-tenant quota isolation, and ledger alias sync; tested `edit-direct` overflow rejection (`9e15`) and category/note truncation (`120`/`1000`); verified randomized `bot-challenge` SVGs, `elapsedMs` telemetry enforcement, and rate/fail lockouts; tested `handshake`/`check-availability` UA/IP/token binding; and verified `delete-account` TOTP requirement, replay prevention, and throttling. |

#### How It Was Fixed
Closed remaining gaps in `validateDirectTxPayloadMetrics()`, `sanitizeDirectTxClientPayload()`, `sync/backup`, `backup-merge`, and `sync-batch` (rejecting `< 0.05` direct non-settlement amounts, stripping extra/script history fields, preserving valid ISO dates, protecting `isImmutable`/`settled`/confirmed-request direct transactions unconditionally in `sync/backup`, and applying `resolveTxArchiveStateServer()` consistently), added the `< 0.05` remaining-amount guard and bidirectional rounding-to-zero checks (`payment -> debt` and `debt -> payment`) with exact simulated wallet debit on `settle-multi-debt`, backed `sync-batch` state and active-batch quotas with Cloudflare KV persistence under per-batch locks, enforced a `30/10m` authenticated quota on `check-availability`, and verified existing remediations in `edit-direct`, `bot-challenge`, `handshake`/`check-availability`, and `delete-account`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
| :--- | :--- | :--- |
| 1 | Direct payloads with invalid currency, `0.01`, `1e16`, `__proto__`, XSS in `repaymentHistory`, stale `unarchivedAt`, or `settled: true` + `originalAmount: 9999` overwrite hit `sync/backup`, `backup-merge`, or `sync-batch` | `validateDirectTxPayloadMetrics()` rejects invalid metrics (`400`); `sanitizeDirectTxClientPayload()` strips unknown/script fields; `sync/backup` immutable shield and `resolveTxArchiveStateServer()` keep original `50 USD` and archived state intact |
| 2 | `settle-multi-debt` settles `100 LBP` in `USD`, `10 LBP` against `10 USD`, `9.98 USD` against `10 USD`, or an active locked debt | Bidirectional rounding-to-zero (`400 roundingToZeroBlocked: true`), `< 0.05` remaining (`400 belowMinimumRemaining: true`), and concurrent candidate lock (`409 conflict: true`) are blocked before mutating balances |
| 3 | `sync-batch`, `edit-direct`, `bot-challenge`, `handshake`/`check-availability`, and `delete-account` receive abusive or missing-2FA inputs | Cross-tenant isolation holds (`200`/`429`), `9e15` rejected (`400`), fast/headless bot verifies rejected (`403`), UA/IP token mismatches and excess authenticated checks blocked (`403`/`429`), and `delete-account` requires single-use TOTP (`401 requires2FA: true` on missing/replay) |

#### Conclusion
**Fix Verified** - All 7/7 checks in `tests/security-new-audit-fixes.test.ts` and all **119/119 security tests across all 10 security suites** passed cleanly.


