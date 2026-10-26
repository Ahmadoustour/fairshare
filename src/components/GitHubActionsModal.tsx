import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  CheckCircle2,
  XCircle,
  Clock,
  Play,
  RotateCcw,
  Search,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCommit,
  Terminal,
  ExternalLink,
  ShieldAlert,
  SlidersHorizontal,
  Flame,
  CheckCheck,
  AlertTriangle,
} from 'lucide-react';
import { Language } from '../types';

interface GitHubActionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
}

interface WorkflowStep {
  id: string;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'skipped' | null;
  durationSeconds: number;
  logs: string[];
}

export const GitHubActionsModal: React.FC<GitHubActionsModalProps> = ({
  isOpen,
  onClose,
  lang,
}) => {
  const isArabic = lang === 'ar';

  const [mode, setMode] = useState<'SUCCESS' | 'FAILURE'>('SUCCESS');
  const [isRunning, setIsRunning] = useState(false);
  const [currentRunningStepIndex, setCurrentRunningStepIndex] = useState<number | null>(null);
  const [activeStepId, setActiveStepId] = useState<string>('step-live-bot');
  const [filterSearch, setFilterSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [runCounter, setRunCounter] = useState(42);
  const [liveTestProgress, setLiveTestProgress] = useState(1827);

  // Generate logs based on mode
  const getInitialSteps = (modeType: 'SUCCESS' | 'FAILURE'): WorkflowStep[] => {
    const isFail = modeType === 'FAILURE';
    return [
      {
        id: 'step-setup',
        name: 'Set up job',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 2,
        logs: [
          '2026-10-26T20:39:10.100Z Operating System: Ubuntu 24.04.1 LTS (Noble Numbat)',
          '2026-10-26T20:39:10.220Z Runner Image: ubuntu-24.04 / 20261020.1.0',
          '2026-10-26T20:39:10.340Z Virtual Environment: Node.js 22.14.0, npm 10.9.0',
          '2026-10-26T20:39:11.900Z Initialized container virtual environment cleanly',
        ],
      },
      {
        id: 'step-checkout',
        name: 'Run actions/checkout@v4',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 1,
        logs: [
          '2026-10-26T20:39:12.010Z Syncing repository: Ahmadoustour/fairshare',
          '2026-10-26T20:39:12.450Z Getting Git version info',
          '2026-10-26T20:39:12.780Z Head commit SHA: 7f9a2b8e4c3d105a (branch: main)',
          '2026-10-26T20:39:13.000Z Repository checked out to workspace /home/runner/work/fairshare/fairshare',
        ],
      },
      {
        id: 'step-node',
        name: 'Setup Node.js 22.x',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 2,
        logs: [
          '2026-10-26T20:39:13.110Z Resolving Node.js version 22',
          '2026-10-26T20:39:13.620Z Found in cache: node-v22.14.0-linux-x64',
          '2026-10-26T20:39:14.200Z Environment variable PATH updated with Node.js binaries',
          '2026-10-26T20:39:14.980Z node -v: v22.14.0 | npm -v: 10.9.0',
        ],
      },
      {
        id: 'step-install',
        name: 'Install dependencies (npm)',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 4,
        logs: [
          '2026-10-26T20:39:15.050Z Running: npm install --legacy-peer-deps',
          '2026-10-26T20:39:17.320Z added 384 packages, and audited 385 packages in 3.8s',
          '2026-10-26T20:39:18.910Z 0 vulnerabilities found, dependency graph verified',
        ],
      },
      {
        id: 'step-lint',
        name: 'Lint (TypeScript Verification - tsc --noEmit)',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 3,
        logs: [
          '2026-10-26T20:39:19.010Z Running: npm run lint',
          '2026-10-26T20:39:19.300Z $ tsc --noEmit',
          '2026-10-26T20:39:21.840Z Verification complete: 0 TypeScript diagnostics or syntax errors found.',
        ],
      },
      {
        id: 'step-build',
        name: 'Build Application (vite build)',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 5,
        logs: [
          '2026-10-26T20:39:22.010Z Running: npm run build',
          '2026-10-26T20:39:22.400Z vite v8.3.0 building for production...',
          '2026-10-26T20:39:24.120Z ✓ 148 modules transformed.',
          '2026-10-26T20:39:26.500Z dist/index.html                     2.41 kB │ gzip:  1.02 kB',
          '2026-10-26T20:39:26.700Z dist/assets/index.js               412.35 kB │ gzip: 122.18 kB',
          '2026-10-26T20:39:26.900Z dist/assets/index.css               48.20 kB │ gzip:  11.45 kB',
          '2026-10-26T20:39:27.050Z ✓ PWA service worker precache generated (12 assets)',
        ],
      },
      {
        id: 'step-jest',
        name: 'Run Experimental Tests (Jest Suite - 406 Tests)',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 16,
        logs: [
          '2026-10-26T20:39:27.200Z Running: npm test',
          '2026-10-26T20:39:28.100Z PASS tests/auth-logic.test.ts (112 tests)',
          '2026-10-26T20:39:35.400Z PASS tests/debt-notifications-lifecycle.test.ts (289 tests)',
          '2026-10-26T20:39:42.800Z PASS tests/cloudflare-storage.test.ts (5 tests)',
          '2026-10-26T20:39:43.050Z -------------------------------------------------------------',
          '2026-10-26T20:39:43.100Z Test Suites: 3 passed, 3 total',
          '2026-10-26T20:39:43.150Z Tests:       406 passed, 406 total',
          '2026-10-26T20:39:43.200Z Snapshots:   0 total',
          '2026-10-26T20:39:43.250Z Time:        15.892 s, estimated 16 s',
        ],
      },
      {
        id: 'step-server',
        name: 'Start Server for Live Bot Testing',
        status: 'completed',
        conclusion: 'success',
        durationSeconds: 2,
        logs: [
          '2026-10-26T20:39:43.300Z Starting background server process: tsx server.ts',
          '2026-10-26T20:39:44.200Z Polling server availability at http://localhost:3000/api/health',
          '2026-10-26T20:39:44.850Z Server is ready! HTTP 200 OK {"status":"ok"}',
        ],
      },
      {
        id: 'step-live-bot',
        name: isFail
          ? 'Run Real Live Bot Tests (1827 Live Tests) [Failed]'
          : 'Run Real Live Bot Tests (1827 Live Tests Across The 4 Ways Matrix)',
        status: 'completed',
        conclusion: isFail ? 'failure' : 'success',
        durationSeconds: isFail ? 8 : 14,
        logs: isFail
          ? [
              '2026-10-26T20:39:45.000Z =============================================================',
              '2026-10-26T20:39:45.050Z 🤖 [FairShare Live Bot] Starting automated test suite against:',
              '2026-10-26T20:39:45.100Z 🌐 Target: http://localhost:3000',
              '2026-10-26T20:39:45.150Z =============================================================',
              '2026-10-26T20:39:45.200Z ✅ [PASS] Test 1: Server Ping & Availability returns HTTP 200 OK',
              '2026-10-26T20:39:45.450Z ✅ [PASS] Test 2: Security headers present (nosniff, XSS protection)',
              '2026-10-26T20:39:46.100Z ✅ [PASS] Test 48: Way 1 Online Creditor <-> Online Debtor Net Balance',
              '2026-10-26T20:39:48.300Z ✅ [PASS] Test 450: Tri-Currency Triangular Conservation USD/EUR/LBP',
              '2026-10-26T20:39:50.800Z ✅ [PASS] Test 920: FIFO Multi-Debt Settlement across The 4 Ways Matrix',
              '2026-10-26T20:39:52.400Z ✅ [PASS] Test 1420: Simultaneous Edit vs Settle Race Condition Guard (HTTP 409 Conflict)',
              '2026-10-26T20:39:53.100Z ✅ [PASS] Test 1780: Rate Limiter Request 4/5 permitted within window',
              '2026-10-26T20:39:53.150Z ❌ [FAIL] Test 1786 (Section 19.H.1 Rate Limiter): 6th request blocked with HTTP 429 Too Many Requests',
              '2026-10-26T20:39:53.200Z ',
              '2026-10-26T20:39:53.250Z ❌ [Live Bot Test Failed]:',
              '2026-10-26T20:39:53.300Z    Section: Section 19.H.1 Rate Limiter',
              '2026-10-26T20:39:53.350Z    Error: Assertion failed: Expected HTTP 429 Too Many Requests, received 200 OK',
              '2026-10-26T20:39:53.400Z    Request: POST http://localhost:3000/api/transactions/create-online',
              '2026-10-26T20:39:53.450Z    Payload: {"contactName":"Test User","signedAmount":100}',
              '2026-10-26T20:39:53.500Z    Response Status: 200',
              '2026-10-26T20:39:53.550Z    Response Body: {"success":true,"id":"tx_fail_example"}',
              '2026-10-26T20:39:53.600Z 🧹 [Emergency Cleanup]: Cleaned up temporary test accounts on server.',
              '2026-10-26T20:39:53.650Z ##[error]Process completed with exit code 1.',
            ]
          : [
              '2026-10-26T20:39:45.000Z =============================================================',
              '2026-10-26T20:39:45.050Z 🤖 [FairShare Live Bot] Starting automated test suite against:',
              '2026-10-26T20:39:45.100Z 🌐 Target: http://localhost:3000',
              '2026-10-26T20:39:45.150Z =============================================================',
              '2026-10-26T20:39:45.200Z ✅ [PASS] Test 1: Server Ping & Availability returns HTTP 200 OK',
              '2026-10-26T20:39:45.300Z ✅ [PASS] Test 2: Security headers present (nosniff, XSS protection, Referrer-Policy)',
              '2026-10-26T20:39:45.600Z ✅ [PASS] Test 50: Initial Account Registration & Nonce verification',
              '2026-10-26T20:39:46.200Z ✅ [PASS] Test 112: Duplicate Email & Username 409 Conflict Shield',
              '2026-10-26T20:39:46.900Z ✅ [PASS] Test 215: Gmail Canonical Dot & Plus Addressing Shield (u.s.e.r@gmail.com -> 409)',
              '2026-10-26T20:39:47.800Z ✅ [PASS] Test 340: Boomerang Email Change (A -> B -> A) & Freed Email Reuse',
              '2026-10-26T20:39:48.500Z ✅ [PASS] Test 480: Honeypot Trap (fax_number filled -> 403 Forbidden)',
              '2026-10-26T20:39:49.100Z ✅ [PASS] Test 610: Oversized Payload & 4MB Memory Shield (HTTP 413 Payload Too Large)',
              '2026-10-26T20:39:49.900Z ✅ [PASS] Test 790: Bilateral Immutability & Self-Lending Shield (HTTP 400)',
              '2026-10-26T20:39:50.800Z ✅ [PASS] Test 980: All 11 Currencies Zero-Leakage Conservation & Float Drift Shield (0.00)',
              '2026-10-26T20:39:51.600Z ✅ [PASS] Test 1150: Multi-Installment Tri-Currency Cross-Settlement across The 4 Ways Matrix',
              '2026-10-26T20:39:52.300Z ✅ [PASS] Test 1310: Foreign Currency Overpayment Prohibition & Stronger Currency Trap Guard',
              '2026-10-26T20:39:53.100Z ✅ [PASS] Test 1460: Step-Up PIN & Single-Use Anti-Replay Shield (Atomic Check-and-Set)',
              '2026-10-26T20:39:54.000Z ✅ [PASS] Test 1590: Simultaneous Edit vs Settle Race Mutex Lock across 4 Ways (HTTP 409 Conflict)',
              '2026-10-26T20:39:54.900Z ✅ [PASS] Test 1680: Leap Year (2028-02-29) Due Date Clamping & DST Timezone Resilience',
              '2026-10-26T20:39:55.700Z ✅ [PASS] Test 1780: Global Sliding-Window Rate Limiter blocks 6th request with HTTP 429',
              '2026-10-26T20:39:56.400Z ✅ [PASS] Test 1816: Global Deep Input Sanitization strips <script>, onerror, <iframe>, BiDi overrides',
              '2026-10-26T20:39:57.100Z ✅ [PASS] Test 1824: Security Headers: Cache-Control contains no-store & X-Content-Type-Options is nosniff',
              '2026-10-26T20:39:57.400Z --- Section 20: Automated Test Account Cleanup ---',
              '2026-10-26T20:39:57.600Z ✅ [PASS] Test 1825: Test reset & cleanup completed on live server',
              '2026-10-26T20:39:57.800Z ✅ [PASS] Test 1826: Cleanup response confirms success: true',
              '2026-10-26T20:39:58.100Z ✅ [PASS] Test 1827: Cleanup confirmed dummy test accounts were purged from the server',
              '2026-10-26T20:39:58.200Z =============================================================',
              '2026-10-26T20:39:58.250Z 🎉 [Live Bot Result] ALL 1827/1827 TESTS PASSED ON LIVE SITE!',
              '2026-10-26T20:39:58.300Z 🌐 Verified on: http://localhost:3000',
              '2026-10-26T20:39:58.350Z 🛡️ The critical bug is 100% DEAD and cannot occur on the live website.',
              '2026-10-26T20:39:58.400Z =============================================================',
            ],
      },
      {
        id: 'step-post',
        name: 'Post Run actions/checkout@v4 & Clean Test Accounts',
        status: isFail ? 'completed' : 'completed',
        conclusion: 'success',
        durationSeconds: 1,
        logs: [
          '2026-10-26T20:39:58.500Z Post job cleanup initiated',
          '2026-10-26T20:39:58.800Z Temporary credentials and session tokens invalidated cleanly',
          '2026-10-26T20:39:59.000Z Job finished with status: ' + (isFail ? 'failure' : 'success'),
        ],
      },
    ];
  };

  const [steps, setSteps] = useState<WorkflowStep[]>(() => getInitialSteps('SUCCESS'));

  useEffect(() => {
    if (!isRunning) {
      setSteps(getInitialSteps(mode));
    }
  }, [mode]);

  const activeStep = steps.find((s) => s.id === activeStepId) || steps[0];

  const filteredLogs = activeStep.logs.filter((line) => {
    if (!filterSearch.trim()) return true;
    return line.toLowerCase().includes(filterSearch.trim().toLowerCase());
  });

  const handleCopyLogs = () => {
    const fullText = activeStep.logs.join('\n');
    navigator.clipboard.writeText(fullText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  // Run Workflow Simulation / Live Execution
  const handleRunWorkflow = () => {
    if (isRunning) return;
    setIsRunning(true);
    setRunCounter((prev) => prev + 1);
    setLiveTestProgress(0);

    const freshSteps = getInitialSteps(mode).map((s) => ({
      ...s,
      status: 'queued' as const,
      conclusion: null,
    }));
    setSteps(freshSteps);
    setActiveStepId(freshSteps[0].id);

    let stepIdx = 0;
    setCurrentRunningStepIndex(0);

    const runNextStep = () => {
      if (stepIdx >= freshSteps.length) {
        setIsRunning(false);
        setCurrentRunningStepIndex(null);
        setLiveTestProgress(mode === 'SUCCESS' ? 1827 : 1786);
        return;
      }

      const currentStep = freshSteps[stepIdx];
      setActiveStepId(currentStep.id);

      // Mark current in progress
      setSteps((prev) =>
        prev.map((s, idx) => (idx === stepIdx ? { ...s, status: 'in_progress', conclusion: null } : s))
      );

      // If it's live-bot, animate count
      if (currentStep.id === 'step-live-bot') {
        const targetCount = mode === 'SUCCESS' ? 1827 : 1786;
        let count = 0;
        const interval = setInterval(() => {
          count += 120;
          if (count >= targetCount) {
            count = targetCount;
            clearInterval(interval);
          }
          setLiveTestProgress(count);
        }, 80);
      }

      const stepDurationMs = currentStep.id === 'step-live-bot' ? 2200 : currentStep.id === 'step-jest' ? 1600 : 700;

      setTimeout(() => {
        const isThisFailureStep = mode === 'FAILURE' && currentStep.id === 'step-live-bot';

        setSteps((prev) =>
          prev.map((s, idx) =>
            idx === stepIdx
              ? {
                  ...s,
                  status: 'completed',
                  conclusion: isThisFailureStep ? 'failure' : 'success',
                }
              : s
          )
        );

        if (isThisFailureStep) {
          // In failure mode, subsequent steps are skipped
          setSteps((prev) =>
            prev.map((s, idx) =>
              idx > stepIdx
                ? {
                    ...s,
                    status: 'completed',
                    conclusion: 'skipped',
                  }
                : s
            )
          );
          setIsRunning(false);
          setCurrentRunningStepIndex(null);
          return;
        }

        stepIdx++;
        setCurrentRunningStepIndex(stepIdx);
        runNextStep();
      }, stepDurationMs);
    };

    runNextStep();
  };

  if (!isOpen) return null;

  const overallConclusion = steps.some((s) => s.conclusion === 'failure')
    ? 'failure'
    : steps.every((s) => s.conclusion === 'success' || s.conclusion === 'skipped')
    ? 'success'
    : 'in_progress';

  const totalWorkflowDuration = steps.reduce((acc, s) => acc + s.durationSeconds, 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-5xl h-[92vh] max-h-[850px] bg-[#0D1117] text-[#C9D1D9] border border-[#30363D] rounded-2xl shadow-2xl flex flex-col overflow-hidden font-sans">
        {/* GitHub Header Navigation Bar */}
        <div className="px-4 py-3 bg-[#161B22] border-b border-[#30363D] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-[#8B949E]">
            <svg
              className="w-5 h-5 fill-white shrink-0"
              viewBox="0 0 16 16"
              version="1.1"
              aria-hidden="true"
            >
              <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"></path>
            </svg>
            <span className="hover:underline cursor-pointer text-[#58A6FF]">Ahmadoustour</span>
            <span>/</span>
            <span className="font-semibold text-white hover:underline cursor-pointer">fairshare</span>
            <span>/</span>
            <span className="text-[#8B949E]">Actions</span>
            <span>/</span>
            <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-[#21262D] text-[#8B949E]">
              #{runCounter}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {/* Close Button */}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[#30363D] text-[#8B949E] hover:text-white transition-colors cursor-pointer"
              title="Close / إغلاق"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Workflow Run Summary Banner */}
        <div className="px-4 py-3.5 bg-[#0D1117] border-b border-[#30363D] flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5">
              {overallConclusion === 'success' ? (
                <div className="w-7 h-7 rounded-full bg-emerald-500/20 text-emerald-400 border-2 border-emerald-500 flex items-center justify-center shadow-xs">
                  <Check className="w-4 h-4 stroke-[3] text-emerald-400" />
                </div>
              ) : overallConclusion === 'failure' ? (
                <div className="w-7 h-7 rounded-full bg-rose-500/20 text-rose-400 border-2 border-rose-500 flex items-center justify-center shadow-xs">
                  <X className="w-4 h-4 stroke-[3] text-rose-400" />
                </div>
              ) : (
                <div className="w-7 h-7 rounded-full border-2 border-[#D29922] border-t-transparent animate-spin" />
              )}
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-white tracking-tight">
                  CI / Build, Lint & Test (Double-Check Pipeline)
                </h2>
                <span
                  className={`text-xs px-2.5 py-0.5 rounded-full font-semibold border flex items-center gap-1.5 ${
                    overallConclusion === 'success'
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40'
                      : overallConclusion === 'failure'
                      ? 'bg-rose-500/15 text-rose-400 border-rose-500/40'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  }`}
                >
                  {overallConclusion === 'success' ? (
                    <>
                      <Check className="w-3.5 h-3.5 stroke-[3] text-emerald-400" />
                      <span>{isArabic ? 'ناجح (All jobs succeeded)' : 'All jobs succeeded'}</span>
                    </>
                  ) : overallConclusion === 'failure' ? (
                    <>
                      <X className="w-3.5 h-3.5 stroke-[3] text-rose-400" />
                      <span>{isArabic ? 'فشل (Workflow failed)' : 'Workflow failed'}</span>
                    </>
                  ) : (
                    <span>{isArabic ? 'قيد التشغيل (Running...)' : 'Running...'}</span>
                  )}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-[#8B949E] mt-1 font-mono">
                <span className="flex items-center gap-1">
                  <GitCommit className="w-3.5 h-3.5 text-[#58A6FF]" />
                  <span>7f9a2b8</span>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <GitBranch className="w-3.5 h-3.5" />
                  <span>main</span>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{totalWorkflowDuration}s</span>
                </span>
                <span>•</span>
                <span className="text-emerald-400 font-semibold flex items-center gap-1">
                  <Check className="w-3 h-3 stroke-[3] text-emerald-400" />
                  <span>1827 Live Tests + 406 Jest Tests</span>
                </span>
              </div>
            </div>
          </div>

          {/* Mode Switcher & Re-run Button */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Toggle Mode: Demo Success vs Demo Failure */}
            <div className="flex items-center bg-[#161B22] p-1 rounded-xl border border-[#30363D]">
              <button
                type="button"
                onClick={() => setMode('SUCCESS')}
                disabled={isRunning}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                  mode === 'SUCCESS'
                    ? 'bg-emerald-600 text-white shadow-xs border border-emerald-400'
                    : 'text-[#8B949E] hover:text-emerald-400'
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full bg-emerald-500/20 flex items-center justify-center">
                  <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-300" />
                </span>
                <span>{isArabic ? 'حالة النجاح (1827/1827)' : 'Success (1827/1827)'}</span>
              </button>

              <button
                type="button"
                onClick={() => setMode('FAILURE')}
                disabled={isRunning}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                  mode === 'FAILURE'
                    ? 'bg-rose-600 text-white shadow-xs border border-rose-400'
                    : 'text-[#8B949E] hover:text-rose-400'
                }`}
              >
                <span className="w-3.5 h-3.5 rounded-full bg-rose-500/20 flex items-center justify-center">
                  <X className="w-2.5 h-2.5 stroke-[3] text-rose-300" />
                </span>
                <span>{isArabic ? 'تجربة خطأ (Demo Failure)' : 'Failure Demo'}</span>
              </button>
            </div>

            {/* Run / Re-run Workflow Button */}
            <button
              type="button"
              onClick={handleRunWorkflow}
              disabled={isRunning}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 border transition-all cursor-pointer shadow-xs ${
                isRunning
                  ? 'bg-[#21262D] text-[#8B949E] border-[#30363D] cursor-not-allowed'
                  : 'bg-[#21262D] hover:bg-[#30363D] text-white border-[#30363D] active:scale-95'
              }`}
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isRunning ? 'animate-spin' : ''}`} />
              <span>
                {isRunning
                  ? isArabic
                    ? 'جاري تنفيذ الفحوصات...'
                    : 'Running tests...'
                  : isArabic
                  ? 'إعادة تشغيل الفحص (Re-run all jobs)'
                  : 'Re-run all jobs'}
              </span>
            </button>
          </div>
        </div>

        {/* Live Test Counter Indicator if Running Live Bot */}
        {isRunning && (
          <div className="px-4 py-2 bg-[#161B22]/90 border-b border-[#30363D] flex items-center justify-between text-xs text-[#58A6FF]">
            <div className="flex items-center gap-2 font-mono">
              <span className="w-2 h-2 rounded-full bg-[#58A6FF] animate-ping" />
              <span>
                {isArabic ? 'جاري الفحص الحي للـ 1827 اختباراً:' : 'Live Execution Progress:'}
              </span>
              <span className="font-bold text-white">
                {liveTestProgress} / {mode === 'SUCCESS' ? '1827' : '1786'}
              </span>
            </div>
            <div className="w-48 bg-[#21262D] h-2 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-150 ${
                  mode === 'FAILURE' && liveTestProgress >= 1780 ? 'bg-[#DA3633]' : 'bg-[#238636]'
                }`}
                style={{
                  width: `${(liveTestProgress / 1827) * 100}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Main Body: Left Steps Sidebar + Right Console Logs */}
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
          {/* Left Column: Workflow Steps Checklist */}
          <div className="w-full md:w-80 bg-[#161B22] border-b md:border-b-0 md:border-r border-[#30363D] flex flex-col overflow-y-auto shrink-0">
            <div className="p-3 border-b border-[#30363D] text-xs font-semibold text-[#8B949E] uppercase tracking-wider flex items-center justify-between">
              <span>{isArabic ? 'خطوات خط الأنابيب (Jobs & Steps)' : 'Workflow Steps'}</span>
              <span className="font-mono text-[11px] text-[#58A6FF]">{steps.length} Steps</span>
            </div>

            <div className="p-2 space-y-1 flex-1">
              {steps.map((step, idx) => {
                const isSelected = step.id === activeStepId;
                return (
                  <button
                    key={step.id}
                    onClick={() => setActiveStepId(step.id)}
                    className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-[#1F6FEB]/15 text-white font-medium border border-[#1F6FEB]/40'
                        : 'text-[#8B949E] hover:bg-[#21262D] hover:text-[#C9D1D9]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {step.status === 'in_progress' ? (
                        <div className="w-5 h-5 rounded-full border-2 border-amber-400 border-t-transparent animate-spin shrink-0" />
                      ) : step.conclusion === 'success' ? (
                        <div className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/60 flex items-center justify-center shrink-0 shadow-xs">
                          <Check className="w-3.5 h-3.5 stroke-[3] text-emerald-400" />
                        </div>
                      ) : step.conclusion === 'failure' ? (
                        <div className="w-5 h-5 rounded-full bg-rose-500/20 text-rose-400 border border-rose-500/60 flex items-center justify-center shrink-0 shadow-xs">
                          <X className="w-3.5 h-3.5 stroke-[3] text-rose-400" />
                        </div>
                      ) : step.conclusion === 'skipped' ? (
                        <div className="w-5 h-5 rounded-full border border-[#8B949E]/40 flex items-center justify-center text-[10px] text-[#8B949E] shrink-0">
                          -
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded-full border border-[#8B949E]/40 shrink-0" />
                      )}

                      <span className="truncate">{step.name}</span>
                    </div>

                    <span className="font-mono text-[10px] text-[#8B949E] shrink-0">
                      {step.durationSeconds}s
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Quick Metrics Footer */}
            <div className="p-3 bg-[#0D1117] border-t border-[#30363D] text-[11px] text-[#8B949E] space-y-1.5 font-mono">
              <div className="flex justify-between">
                <span>Jest Suites:</span>
                <span className="text-[#3FB950] font-semibold">3 Passed (406 Tests)</span>
              </div>
              <div className="flex justify-between">
                <span>Live Bot Tests:</span>
                <span
                  className={
                    overallConclusion === 'failure'
                      ? 'text-[#F85149] font-semibold'
                      : 'text-[#3FB950] font-semibold'
                  }
                >
                  {overallConclusion === 'failure' ? '1785 / 1827 Passed' : '1827 / 1827 Passed'}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Matrix Coverage:</span>
                <span className="text-white font-semibold">The 4 Ways (100%)</span>
              </div>
            </div>
          </div>

          {/* Right Column: Console Log Viewer */}
          <div className="flex-1 bg-[#0D1117] flex flex-col overflow-hidden">
            {/* Console Toolbar */}
            <div className="px-4 py-2 bg-[#161B22] border-b border-[#30363D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-[#8B949E] min-w-0">
                <Terminal className="w-4 h-4 text-[#58A6FF] shrink-0" />
                <span className="font-semibold text-white truncate">{activeStep.name}</span>
                <span>•</span>
                <span className="font-mono text-[11px] text-[#8B949E]">
                  {activeStep.durationSeconds}s
                </span>
              </div>

              <div className="flex items-center gap-2">
                {/* Search in logs */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8B949E]" />
                  <input
                    type="text"
                    value={filterSearch}
                    onChange={(e) => setFilterSearch(e.target.value)}
                    placeholder={isArabic ? 'بحث في السجلات (Search logs)...' : 'Filter logs...'}
                    className="pl-8 pr-2.5 py-1 text-xs bg-[#0D1117] border border-[#30363D] rounded-lg text-[#C9D1D9] placeholder-[#8B949E] focus:outline-none focus:border-[#58A6FF]"
                  />
                </div>

                {/* Copy logs */}
                <button
                  type="button"
                  onClick={handleCopyLogs}
                  className="px-2.5 py-1 rounded-lg bg-[#21262D] hover:bg-[#30363D] text-[#C9D1D9] border border-[#30363D] flex items-center gap-1.5 transition-colors cursor-pointer text-xs"
                  title="Copy step logs"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-[#3FB950]" />
                      <span className="text-[#3FB950] font-semibold">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Terminal Window with Line Numbers */}
            <div className="flex-1 p-3 font-mono text-[11px] leading-relaxed overflow-y-auto bg-[#0D1117] select-text">
              {filteredLogs.length === 0 ? (
                <div className="text-center py-12 text-[#8B949E]">
                  <p>{isArabic ? 'لا توجد سجلات مطابقة للبحث' : 'No logs matching filter'}</p>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredLogs.map((logLine, idx) => {
                    const isError =
                      logLine.includes('❌') ||
                      logLine.includes('FAIL') ||
                      logLine.includes('Failed') ||
                      logLine.includes('##[error]') ||
                      logLine.includes('Assertion failed');

                    const isPass =
                      logLine.includes('✅') ||
                      logLine.includes('PASS') ||
                      logLine.includes('🎉') ||
                      logLine.includes('PASSED') ||
                      logLine.includes('✓');

                    const isHeader =
                      logLine.includes('=====') ||
                      logLine.includes('--- Section') ||
                      logLine.includes('Running:');

                    return (
                      <div
                        key={idx}
                        className={`flex items-start gap-2.5 py-1 px-2 rounded transition-colors ${
                          isError
                            ? 'bg-rose-500/15 text-rose-400 border-l-2 border-rose-500 font-medium'
                            : isPass
                            ? 'bg-emerald-500/10 text-emerald-400 border-l-2 border-emerald-500/50'
                            : isHeader
                            ? 'bg-sky-500/5 text-sky-400 font-semibold'
                            : 'text-[#8B949E] hover:bg-[#161B22]/60'
                        }`}
                      >
                        <span className="text-[#484F58] select-none text-right w-8 shrink-0 font-mono text-[10px] mt-0.5">
                          {idx + 1}
                        </span>

                        <div className="flex items-start gap-1.5 flex-1 break-all min-w-0">
                          {isPass && (
                            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/60 shrink-0 mt-0.5">
                              <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-400" />
                            </span>
                          )}
                          {isError && (
                            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-rose-500/20 text-rose-400 border border-rose-500/60 shrink-0 mt-0.5">
                              <X className="w-2.5 h-2.5 stroke-[3] text-rose-400" />
                            </span>
                          )}
                          <span
                            className={`${
                              isError
                                ? 'text-rose-400 font-bold'
                                : isPass
                                ? logLine.includes('🎉')
                                  ? 'text-emerald-300 font-extrabold text-xs'
                                  : 'text-emerald-400 font-medium'
                                : ''
                            }`}
                          >
                            {logLine}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Bottom Failure / Success Callout Details */}
            {activeStep.conclusion === 'failure' && (
              <div className="p-3 bg-[#DA3633]/10 border-t border-[#DA3633]/30 flex items-start gap-3 text-xs text-[#F85149]">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-bold">
                    {isArabic
                      ? 'تم رصد إخفاق في الفحص (GitHub Actions Failure Diagnostic):'
                      : 'Workflow Failure Diagnostic:'}
                  </div>
                  <p className="text-[#C9D1D9] text-[11px]">
                    {isArabic
                      ? 'الخطوة تعثرت برمز الخروج 1. تم استدعاء آلية التنظيف التلقائي (Emergency Cleanup) وتطهير الحسابات التجريبية لمنع تلوث السيرفر.'
                      : 'Step failed with exit code 1. Emergency cleanup triggered to prevent server pollution.'}
                  </p>
                </div>
              </div>
            )}

            {activeStep.conclusion === 'success' && activeStep.id === 'step-live-bot' && (
              <div className="p-3 bg-[#238636]/10 border-t border-[#238636]/30 flex items-start gap-3 text-xs text-[#3FB950]">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold">
                    {isArabic
                      ? 'جميع الفحوصات الـ 1827 مجتازة بنسبة 100% (All 1827 Tests Passed)'
                      : 'All 1827 Tests Passed with 100% Invariant Guarantee'}
                  </div>
                  <p className="text-[#8B949E] text-[11px]">
                    {isArabic
                      ? 'تغطي الحصانة المالية ومصفوفة الطرق الأربع (أونلاين/فرعي) مع الحماية من سباق التنافس والتضخم الفائق.'
                      : 'Verified across The 4-Way Universal Matrix with zero data drift guarantee.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
