# MANDATORY INSTRUCTIONS FOR ALL AI AGENTS & DEVELOPERS
# تعليمات إلزامية صارمة لجميع أنظمة الذكاء الاصطناعي والمطورين

> **STOP — READ THIS BEFORE CREATING OR EDITING ANY FILE.**
> **توقف — يجب قراءة هذا الملف والالتزام الحرفي به قبل إنشاء أو تعديل أي ملف.**

---

## Strict Rule: ONLY 3 Test Files Allowed in This Entire Repository
## قاعدة صارمة غير قابلة للاستثناء: يُسمح حصراً بـ 3 ملفات اختبار فقط في كامل المشروع

It is **STRICTLY FORBIDDEN** to create any new test file, spec file, E2E script, smoke script, audit script, or temporary test file outside these **3 exact files**:

يُمنع **منعاً باتاً ونهائياً** إنشاء أي ملف اختبار جديد (`*.test.*`, `*.spec.*`, `*-e2e.*`, `*-test.*`, `verify-*`, `smoke-*`, إلخ) خارج هذه **الملفات الثلاثة فقط**:

| # | Category / النوع | THE ONLY Allowed File / الملف الوحيد المسموح به | How to Run / طريقة التشغيل |
| :---: | :--- | :--- | :--- |
| **1** | **Experimental / Unit / Integration (Jest)** | `tests/experimental.test.ts` | `npm test` |
| **2** | **Real / Live Bot HTTP Tests** | `scripts/live-tests.mjs` | `npm run test:live` (`node scripts/live-tests.mjs http://localhost:3000`) |
| **3** | **Playwright E2E Browser Tests** | `scripts/playwright-e2e.mjs` | `npm run test:e2e` (`node scripts/playwright-e2e.mjs --part=1..7` or `--suite=<id>`) |

### Mandatory Rules / القواعد الإلزامية:
1. **DO NOT** create any new file inside `tests/` (only `tests/experimental.test.ts` may exist).
2. **DO NOT** create any new test/E2E/live/smoke/verify script inside `scripts/` (only `scripts/live-tests.mjs` and `scripts/playwright-e2e.mjs` are allowed as test files; `scripts/sync-project-map.js` is not a test file).
3. **DO NOT** create any `*.test.ts`, `*.test.tsx`, `*.test.js`, `*.test.mjs`, `*.spec.ts`, `*.spec.tsx`, `*.spec.js`, or `*.spec.mjs` file anywhere in the repo (`src/`, `api/`, root, etc.).
4. **Where to add new tests:**
   - New unit, security, API integration, or experimental Jest tests → append inside `tests/experimental.test.ts` (wrapped in an isolated `__shouldRunExperimentalSuite(...)` block with `__captureSuiteGlobals()` / `__restoreSuiteGlobals(...)`).
   - New live HTTP server verification tests → append inside `scripts/live-tests.mjs`.
   - New Playwright real-browser E2E tests → append as a new isolated function in `scripts/playwright-e2e.mjs` and register it in `PLAYWRIGHT_SUITES` (and the appropriate `--part=` entry).
5. **CI Enforcement:** `.github/workflows/ci.yml` automatically fails if any test file exists outside these 3 files. `jest.config.cjs` restricts `testMatch` exclusively to `**/tests/experimental.test.ts`.
6. **Additional Mandatory Constitution:** Before modifying application logic, security, authentication, or financial calculations, also read and strictly follow `AI_MANDATORY_INVARIANTS.md` and `ai-rules.json`.

---

## Pre-Completion Verification Checklist
1. `npm run lint` (TypeScript check)
2. `npm run build` (Production build)
3. `npm test` (All Jest suites inside `tests/experimental.test.ts`)
4. `node scripts/live-tests.mjs http://localhost:3000` (All live tests inside `scripts/live-tests.mjs`)
5. `node scripts/playwright-e2e.mjs` (All Playwright E2E suites inside `scripts/playwright-e2e.mjs`, when Playwright/Chromium is available)
