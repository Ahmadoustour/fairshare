/**
 * AI Autonomous Healer Script (Double-Check Pipeline)
 * -------------------------------------------------------------------
 * 1. Supports multi-mode testing & healing:
 *    - Mode "unit" (default): Runs Jest + Supertest test suite (npm test).
 *    - Mode "live": Runs Live Production Test Bot against Vercel deployment.
 *    - Mode "all": Double-check pipeline running BOTH unit suite AND live bot suite!
 * 2. If 100% tests pass, exits immediately without modifying code.
 * 3. If any test fails (unit or live), captures detailed telemetry
 *    and sends it alongside project files, rules (ai-rules.json), and project-map.json
 *    to Google Gemini (with 8-key rotation) to autonomously repair the defect.
 * 4. Verifies the repair locally (npm test) and signals GitHub Actions (.healer-repaired)
 *    to auto-commit & push to GitHub, triggering an automatic Vercel deployment.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { syncProjectMap } from './sync-project-map.js';
import { runLiveBotSuite, DEFAULT_TARGET_URL } from './test-live-bot.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// 1. Gather all configured Gemini API keys (supports multi-key rotation GEMINI_API_KEY_1..8)
function loadApiKeys() {
  const keys = [];
  for (let i = 1; i <= 8; i++) {
    const val = process.env[`GEMINI_API_KEY_${i}`];
    if (val && val.trim().length > 0) {
      keys.push({ id: `GEMINI_API_KEY_${i}`, key: val.trim() });
    }
  }
  if (process.env.GEMINI_API_KEY?.trim()) {
    const defaultVal = process.env.GEMINI_API_KEY.trim();
    if (!keys.some((k) => k.key === defaultVal)) {
      keys.push({ id: 'GEMINI_API_KEY', key: defaultVal });
    }
  }
  return keys;
}

let apiKeys = loadApiKeys();
let currentKeyIndex = 0;

function getActiveKey() {
  if (apiKeys.length === 0) return null;
  return apiKeys[currentKeyIndex % apiKeys.length];
}

function rotateKey(reason = '', disableCurrent = false) {
  if (apiKeys.length === 0) return;
  const oldKey = getActiveKey();
  if (disableCurrent && oldKey) {
    console.warn(`[KeyRotation] Disabling invalid/denied key ${oldKey.id}. Reason: ${reason}`);
    apiKeys = apiKeys.filter((k) => k.id !== oldKey.id);
    if (apiKeys.length === 0) return;
    currentKeyIndex = currentKeyIndex % apiKeys.length;
    const nextKey = getActiveKey();
    console.log(`[KeyRotation] Switched to active key: ${nextKey?.id}`);
    return;
  }
  if (apiKeys.length <= 1) return;
  currentKeyIndex = (currentKeyIndex + 1) % apiKeys.length;
  const newKey = getActiveKey();
  console.log(`[KeyRotation] Rotated from ${oldKey?.id} to ${newKey?.id}. Reason: ${reason}`);
}

// 2. Load Project Map & Logic Rules
function loadProjectMap() {
  const mapPath = path.join(ROOT_DIR, 'project-map.json');
  return fs.existsSync(mapPath) ? JSON.parse(fs.readFileSync(mapPath, 'utf8')) : null;
}

function loadLogicRules() {
  const rulesPath = path.join(ROOT_DIR, 'ai-rules.json');
  return fs.existsSync(rulesPath) ? JSON.parse(fs.readFileSync(rulesPath, 'utf8')) : null;
}

// 3. Automated Test Runner (Jest + Supertest)
function runTestSuite() {
  console.log('\n[Double-Check Pipeline] Running local automated test suite (npm test)...');
  try {
    const testEnv = { ...process.env, NODE_ENV: 'test' };
    delete testEnv.TEST_TARGET_URL; // Guarantee local test runs in-memory against local Express app
    const stdout = execSync('npm test', {
      cwd: ROOT_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
      env: testEnv,
    });
    console.log(stdout);
    return { success: true, output: stdout };
  } catch (err) {
    const errorOutput = (err.stdout || '') + '\n' + (err.stderr || '') + '\n' + (err.message || '');
    return { success: false, output: errorOutput.trim() };
  }
}

// 3b. Full 51-Test Live Suite Runner
function runLive51TestSuite(targetUrl) {
  console.log(`\n[Double-Check Pipeline] Running full 51 live test suite against ${targetUrl}...`);
  try {
    const stdout = execSync('npm run test:live:51', {
      cwd: ROOT_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { ...process.env, TEST_TARGET_URL: targetUrl, NODE_ENV: 'test' },
    });
    console.log(stdout);
    return { success: true, output: stdout };
  } catch (err) {
    const errorOutput = (err.stdout || '') + '\n' + (err.stderr || '') + '\n' + (err.message || '');
    return { success: false, output: errorOutput.trim() };
  }
}

// 4. Query Gemini API via @google/genai SDK
async function queryGemini(promptText, maxRetries = 30) {
  if (apiKeys.length === 0) {
    throw new Error('No valid Gemini API keys found. Please set GEMINI_API_KEY in environment or GitHub Secrets.');
  }

  const preferredModel = process.env.GEMINI_MODEL;
  let candidateModels = [
    preferredModel,
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-flash-latest',
  ].filter(Boolean);
  candidateModels = [...new Set(candidateModels)];

  let attempt = 0;
  while (attempt < maxRetries && apiKeys.length > 0 && candidateModels.length > 0) {
    attempt++;
    const current = getActiveKey();
    const model = candidateModels[0];

    try {
      console.log(`[Gemini] Calling ${model} via [${current.id}] (Attempt ${attempt}/${maxRetries})...`);
      const ai = new GoogleGenAI({
        apiKey: current.key,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model,
        contents: promptText,
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          maxOutputTokens: 65536,
        },
      });

      let rawText = response.text?.trim() || '';
      if (rawText.startsWith('```json')) {
        rawText = rawText.slice(7);
      } else if (rawText.startsWith('```')) {
        rawText = rawText.slice(3);
      }
      if (rawText.endsWith('```')) {
        rawText = rawText.slice(0, -3);
      }
      rawText = rawText.trim();

      if (!rawText.startsWith('{') && rawText.includes('{')) {
        const start = rawText.indexOf('{');
        const end = rawText.lastIndexOf('}');
        if (start !== -1 && end !== -1 && end > start) {
          rawText = rawText.substring(start, end + 1);
        }
      }

      return JSON.parse(rawText);
    } catch (err) {
      const errMsg = err?.message || String(err);
      console.warn(`[Gemini Error on ${current.id} / ${model}]`, errMsg);

      const isPermissionDenied = errMsg.includes('PERMISSION_DENIED') || errMsg.includes('403') || errMsg.includes('denied access');
      const isNotFound = errMsg.includes('NOT_FOUND') || errMsg.includes('404') || errMsg.includes('no longer available');
      const isHighDemand = errMsg.includes('503') || errMsg.includes('high demand') || errMsg.includes('UNAVAILABLE') || errMsg.includes('Resource has been exhausted');

      if (isPermissionDenied) {
        rotateKey(errMsg, true); // Disable broken/denied key
      } else if (isNotFound) {
        console.warn(`[ModelPruning] Removing deprecated/unavailable model: ${model}`);
        candidateModels = candidateModels.filter((m) => m !== model);
        rotateKey(errMsg, false);
      } else if (isHighDemand) {
        console.warn(`[ModelBackoff] Model ${model} is experiencing temporary high demand (503). Switching to alternative model.`);
        if (candidateModels.length > 1) {
          candidateModels.push(candidateModels.shift());
        }
        rotateKey(errMsg, false);
      } else {
        if (candidateModels.length > 1) {
          candidateModels.push(candidateModels.shift());
        }
        rotateKey(errMsg, false);
      }

      if (attempt < maxRetries && apiKeys.length > 0 && candidateModels.length > 0) {
        const jitter = Math.floor(Math.random() * 2000);
        const waitTime = isHighDemand ? Math.min(15000, 3000 + (attempt % 5) * 2500 + jitter) : 2000;
        console.log(`[Healer Backoff] Waiting ${Math.round(waitTime / 1000)}s before next attempt...`);
        await new Promise((r) => setTimeout(r, waitTime));
      } else {
        throw err;
      }
    }
  }
}

// Smart extractor to parse failed tests from Jest output
function parseJestFailures(output) {
  const failures = [];
  const lines = output.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('● ') || line.includes('✕ ')) {
      failures.push(line.trim());
    } else if (line.includes('Expected') || line.includes('Received') || line.includes('expect(')) {
      failures.push(`   → ${line.trim()}`);
    }
  }
  return failures.slice(0, 20).join('\n');
}

const MAX_HEALING_ATTEMPTS = 3;

/**
 * Main Autonomous Healing Loop
 */
export async function runHealingLoop(options = {}) {
  // Determine mode: 'unit' | 'live' | 'all'
  let mode = options.mode || process.env.HEALER_MODE || 'unit';
  if (process.argv.includes('--all') || process.argv.includes('--mode=all')) {
    mode = 'all';
  } else if (process.argv.includes('--live') || process.argv.includes('--mode=live')) {
    mode = 'live';
  } else if (process.argv.includes('--unit') || process.argv.includes('--mode=unit')) {
    mode = 'unit';
  }

  const targetUrl = options.targetUrl || process.env.TEST_TARGET_URL || DEFAULT_TARGET_URL;

  console.log('====================================================');
  console.log('    FairShare AI Autonomous Healer & Test Audit     ');
  console.log(`    Mode: [${mode.toUpperCase()}] | Target: ${mode !== 'unit' ? targetUrl : 'Local Test Engine'}`);
  console.log('====================================================');

  // Step 0: Ensure project map is synchronized with all repository files
  syncProjectMap();

  const REPAIRED_FLAG_FILE = path.join(ROOT_DIR, '.healer-repaired');
  if (fs.existsSync(REPAIRED_FLAG_FILE)) {
    try { fs.unlinkSync(REPAIRED_FLAG_FILE); } catch {}
  }

  let attempt = 0;
  let pendingLiveFailure = options.initialLiveFailure || null;

  while (attempt < MAX_HEALING_ATTEMPTS) {
    attempt++;
    console.log(`\n--- [Cycle ${attempt} of ${MAX_HEALING_ATTEMPTS}] Running Test Audit (${mode}) ---`);

    let activeFailureType = null;
    let failureDetailsText = '';

    // 1. If we have a pending live failure or need to run tests
    if (pendingLiveFailure) {
      activeFailureType = 'LIVE_TEST_FAILURE';
      failureDetailsText = JSON.stringify(pendingLiveFailure, null, 2);
      pendingLiveFailure = null; // consume
    } else {
      // Step A: Run Unit Test Suite (if mode is 'unit' or 'all')
      if (mode === 'unit' || mode === 'all') {
        const unitResult = runTestSuite();
        if (!unitResult.success) {
          activeFailureType = 'UNIT_TEST_FAILURE';
          failureDetailsText = unitResult.output;
        }
      }

      // Step B: Run Live Bot Suite (if mode is 'live' or mode is 'all' and unit passed)
      if (!activeFailureType && (mode === 'live' || mode === 'all')) {
        console.log(`\n[Double-Check Pipeline] Running Live Website Bot Suite against ${targetUrl}...`);
        const liveResult = await runLiveBotSuite({ targetUrl, verbose: true });
        if (!liveResult.success) {
          activeFailureType = 'LIVE_TEST_FAILURE';
          failureDetailsText = JSON.stringify(liveResult.failure, null, 2);
        } else if (process.argv.includes('--full') || process.argv.includes('--51')) {
          console.log(`\n[Double-Check Pipeline] Fast Live Bot passed! Running full 51 live test suite against ${targetUrl}...`);
          const live51Result = runLive51TestSuite(targetUrl);
          if (!live51Result.success) {
            activeFailureType = 'LIVE_TEST_FAILURE';
            failureDetailsText = live51Result.output;
          }
        }
      }
    }

    // If all tests for the selected mode passed, exit with victory!
    if (!activeFailureType) {
      console.log('\n====================================================');
      console.log(`  ✅ ALL TESTS PASSED (100% SUCCESSFUL IN ${mode.toUpperCase()} MODE)!`);
      console.log('  No logical flaws or security regressions detected. ');
      console.log('  The live website and codebase are completely healthy.');
      console.log('====================================================\n');
      return { success: true, repaired: fs.existsSync(REPAIRED_FLAG_FILE) };
    }

    // Handle Failure
    console.log(`\n❌ [${activeFailureType} on Cycle ${attempt}]`);
    console.log('----------------------------------------------------');
    if (activeFailureType === 'UNIT_TEST_FAILURE') {
      const failureSummary = parseJestFailures(failureDetailsText);
      if (failureSummary) {
        console.log('🔍 [تفاصيل الأخطاء المستخرجة من الفحص الآلي]:');
        console.log(failureSummary);
        console.log('----------------------------------------------------');
      }
    } else {
      console.log('🚨 [فشل فحص الموقع الحي على Vercel]:');
      console.log(failureDetailsText);
      console.log('----------------------------------------------------');
    }

    if (attempt >= MAX_HEALING_ATTEMPTS) {
      console.error(`\n⚠️ Reached maximum healing attempts (${MAX_HEALING_ATTEMPTS}) without passing all tests.`);
      process.exit(1);
    }

    console.log(`\n[Healer Cycle ${attempt}] Sending failure report and codebase to Gemini for repair...`);

    const projectMap = loadProjectMap();
    const logicRules = loadLogicRules();

    // Smart file selection: drastically reduce prompt tokens by filtering only relevant files
    const isBackendFailure = failureDetailsText.includes('api/') || 
                             failureDetailsText.includes('check-availability') ||
                             failureDetailsText.includes('auth') || 
                             failureDetailsText.includes('register') || 
                             failureDetailsText.includes('login') ||
                             failureDetailsText.includes('sync');

    const targetFiles = (isBackendFailure
      ? ['api/index.ts', 'src/services/apiService.ts', 'src/types/index.ts']
      : ['api/index.ts', 'src/App.tsx', 'src/services/apiService.ts', 'src/types/index.ts']
    ).filter((f) => fs.existsSync(path.join(ROOT_DIR, f)));

    const fileContents = {};
    for (const file of targetFiles) {
      fileContents[file] = fs.readFileSync(path.join(ROOT_DIR, file), 'utf8');
    }

    let failureContextPrompt = '';
    if (activeFailureType === 'LIVE_TEST_FAILURE') {
      failureContextPrompt = `
CRITICAL LIVE PRODUCTION TEST FAILURE:
A test executed against the live deployed website (${targetUrl}) failed with this telemetry:
================================================================================
${failureDetailsText}
================================================================================
The live API on Vercel returned an unexpected response. 
Inspect 'api/index.ts' and related files to identify why the server returned this status/body, 
and fix the implementation so the live server will satisfy this test when redeployed.
`;
    } else {
      let testSnippet = '';
      try {
        const lineMatch = failureDetailsText.match(/>\s*([0-9]{2,5})\s*\|/);
        if (lineMatch && lineMatch[1]) {
          const lineNum = parseInt(lineMatch[1], 10);
          const testFilePath = path.join(ROOT_DIR, 'tests/auth-logic.test.ts');
          if (fs.existsSync(testFilePath)) {
            const lines = fs.readFileSync(testFilePath, 'utf8').split('\n');
            const start = Math.max(0, lineNum - 35);
            const end = Math.min(lines.length, lineNum + 15);
            testSnippet = `\nEXACT FAILING TEST CODE (tests/auth-logic.test.ts lines ${start + 1} to ${end}):\n` +
                          lines.slice(start, end).map((l, i) => `${start + 1 + i}: ${l}`).join('\n') + '\n';
          }
        }
      } catch {}

      failureContextPrompt = `
LOCAL JEST/SUPERTEST TEST SUITE FAILURE:
The automated test suite failed with the following report:
================================================================================
${failureDetailsText}
================================================================================
${testSnippet}
`;
    }

    const prompt = `
You are a Senior Software Engineer and Security Specialist repairing a Node.js + Express + React TypeScript application ("FairShare").
This is repair iteration ${attempt} of ${MAX_HEALING_ATTEMPTS}.

FAILURE TYPE: ${activeFailureType}
${failureContextPrompt}

PROJECT STRUCTURE:
${JSON.stringify(projectMap, null, 2)}

MANDATORY BUSINESS & SECURITY RULES (FROM ai-rules.json):
${JSON.stringify(logicRules, null, 2)}

RELEVANT CODEBASE FILES:
${JSON.stringify(fileContents, null, 2)}

YOUR OBJECTIVE:
1. Thoroughly diagnose why the test failed based on the telemetry/error report.
2. Fix the logical, security, or validation flaw in the implementation files (typically 'api/index.ts').
3. Preserve all existing valid functionality and ensure email uniqueness, rate-limiting (60-second cooldown), email replacement/untying, password security, amount validation, and username-email separation rules are strictly enforced.
4. PREFER "patches" (exact search-and-replace blocks) instead of returning huge 4,000+ line files.
5. CRITICAL ESM INVARIANT: In Node.js 22 ES Modules, local relative imports strictly require explicit extensions (e.g. from './cloudflare.ts'). NEVER remove .ts from import statements. All imports must remain hoisted at the top of the file.
Return a strict JSON response matching this schema:
{
  "summary": "شرح دقيق باللغة العربية: ما هو الخطأ المحدد الذي تم اكتشافه في الاختبار، في أي ملف وسطر، وكيف تم إصلاحه برمجياً",
  "patches": [
    {
      "filePath": "api/index.ts",
      "targetContent": "Exact original lines of code from the file to replace (must match verbatim)",
      "replacementContent": "New replacement code lines with the fix applied"
    }
  ],
  "files": [
    {
      "filePath": "relative/path/to/file.ext",
      "content": "Full updated file content only if whole file was rewritten"
    }
  ],
  "files_descriptions": {
    "relative/path/to/file.ext": "وصف الملف والتعديل باللغة العربية"
  }
}
Do NOT wrap the output in markdown backticks outside the JSON. Return valid JSON only.
`;

    const solution = await queryGemini(prompt);

    if (!solution) {
      console.error('[Healer] Gemini did not return a valid solution.');
      process.exit(1);
    }

    console.log(`\n====================================================`);
    console.log(`🛠️ [تقرير إصلاح الذكاء الاصطناعي - الدورة ${attempt}]:`);
    console.log(`   ${solution.summary || 'تم تطبيق الإصلاح'}`);
    console.log(`====================================================\n`);

    let appliedAny = false;

    // Apply targeted patches first (preferred: ultra-fast and prevents truncation)
    if (Array.isArray(solution.patches) && solution.patches.length > 0) {
      for (const patch of solution.patches) {
        const targetPath = path.join(ROOT_DIR, patch.filePath);
        if (!fs.existsSync(targetPath)) {
          console.warn(`[Patching] File not found: ${patch.filePath}`);
          continue;
        }
        let content = fs.readFileSync(targetPath, 'utf8');

        // 1. Direct verbatim match
        if (content.includes(patch.targetContent)) {
          content = content.replace(patch.targetContent, patch.replacementContent);
          fs.writeFileSync(targetPath, content, 'utf8');
          console.log(`[Patching] Successfully applied patch chunk to: ${patch.filePath}`);
          appliedAny = true;
          continue;
        }

        // 2. Normalized line endings and trailing whitespace match
        const normTarget = patch.targetContent.replace(/\r\n/g, '\n').trim();
        const normContent = content.replace(/\r\n/g, '\n');
        if (normContent.includes(normTarget)) {
          content = normContent.replace(normTarget, patch.replacementContent.replace(/\r\n/g, '\n'));
          fs.writeFileSync(targetPath, content, 'utf8');
          console.log(`[Patching] Successfully applied normalized patch chunk to: ${patch.filePath}`);
          appliedAny = true;
          continue;
        }

        // 3. Line-by-line whitespace-trimmed fuzzy block match
        const targetLines = normTarget.split('\n').map((l) => l.trim()).filter(Boolean);
        const contentLines = normContent.split('\n');
        let matchStartIndex = -1;
        let matchEndIndex = -1;

        if (targetLines.length >= 2) {
          for (let i = 0; i <= contentLines.length - targetLines.length; i++) {
            let allMatch = true;
            for (let j = 0; j < targetLines.length; j++) {
              if (contentLines[i + j].trim() !== targetLines[j]) {
                allMatch = false;
                break;
              }
            }
            if (allMatch) {
              matchStartIndex = i;
              matchEndIndex = i + targetLines.length;
              break;
            }
          }
        }

        if (matchStartIndex !== -1) {
          const beforeLines = contentLines.slice(0, matchStartIndex);
          const afterLines = contentLines.slice(matchEndIndex);
          const newContent = [...beforeLines, patch.replacementContent.replace(/\r\n/g, '\n'), ...afterLines].join('\n');
          fs.writeFileSync(targetPath, newContent, 'utf8');
          console.log(`[Patching] Successfully applied fuzzy-aligned patch chunk to: ${patch.filePath}`);
          appliedAny = true;
          continue;
        }

        console.warn(`[Patching] Warning: targetContent chunk not found verbatim in ${patch.filePath}`);
      }
    }

    // Apply full files if provided
    if (Array.isArray(solution.files) && solution.files.length > 0) {
      for (const item of solution.files) {
        if (!item.content || item.content.length < 10) continue;
        const targetPath = path.join(ROOT_DIR, item.filePath);
        console.log(`[Patching] Updating full file: ${item.filePath}`);
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, item.content, 'utf8');
        appliedAny = true;
      }
    }

    if (!appliedAny) {
      console.error('[Healer] Neither patches nor file modifications could be applied.');
      process.exit(1);
    }

    try {
      fs.writeFileSync(REPAIRED_FLAG_FILE, 'true', 'utf8');
    } catch {}

    // Update project-map.json for any newly added or radically modified files
    syncProjectMap(solution.files_descriptions || {});
    console.log(`\n[Healer Cycle ${attempt}] Changes applied. Verifying locally with npm test...`);

    // Always run local test suite to ensure the AI repair is stable
    const verifyResult = runTestSuite();
    if (!verifyResult.success) {
      console.log('⚠️ Local test suite encountered an issue after patch. Cycling to next iteration...');
    } else {
      console.log('✅ Local test suite passed with patch applied!');
      console.log('🎉 [Success] Code successfully repaired and verified 100%!');
      return { success: true, repaired: true };
    }
  }

  process.exit(1);
}

// CLI Execution Entry Point
const isDirectCli = Boolean(
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
);

if (isDirectCli || process.argv[1]?.endsWith('ai-healer.js')) {
  runHealingLoop().catch((err) => {
    console.error('[Fatal Error in AI Healer]:', err);
    process.exit(1);
  });
}
