import React, { useState, useEffect } from 'react';
import { ShieldCheck, RefreshCw, CheckCircle2, Bot, AlertCircle } from 'lucide-react';
import { apiService } from '../services/apiService';
import { Language } from '../utils/translations';
import {
  BotChallengeControllerDeps,
  BotChallengeStatePatch,
  runBotChallengeFetch,
  runBotChallengeVerification,
} from '../utils/botChallengeController';
import { ShimmerBlock } from './Skeletons';

interface AntiBotChallengeProps {
  onVerified: (isVerified: boolean, token?: string) => void;
  lang?: Language;
  className?: string;
  requireServerToken?: boolean;
}

export const AntiBotChallenge: React.FC<AntiBotChallengeProps> = ({
  onVerified,
  lang = 'ar',
  className = '',
  requireServerToken = true,
}) => {
  const isAr = lang === 'ar';
  const [challengeId, setChallengeId] = useState<string>('');
  const [question, setQuestion] = useState<string>('');
  const [challengeSvg, setChallengeSvg] = useState<string>('');
  const [userAnswer, setUserAnswer] = useState<string>('');
  const [isVerified, setIsVerified] = useState<boolean>(false);
  const [isBotDetected, setIsBotDetected] = useState<boolean>(false);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string>('');
  const [turnstileToken, setTurnstileToken] = useState<string>('');
  const [turnstileScriptError, setTurnstileScriptError] = useState<boolean>(false);
  const [turnstileReady, setTurnstileReady] = useState<boolean>(false);

  // Telemetry trackers for genuine human behavior vs bot scripts
  const openedAtRef = React.useRef<number>(0);
  const interactionCountRef = React.useRef<number>(0);
  const turnstileContainerRef = React.useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = React.useRef<string | null>(null);

  // Local fallback challenge if server delayed
  const [localAnswer, setLocalAnswer] = useState<number | null>(null);

  const resetTurnstileWidget = () => {
    setTurnstileToken('');
    try {
      const ts = (window as any)?.turnstile;
      if (ts && turnstileWidgetIdRef.current !== null && typeof ts.reset === 'function') {
        ts.reset(turnstileWidgetIdRef.current);
      }
    } catch {}
  };

  const applyControllerPatch = (patch: BotChallengeStatePatch) => {
    if (patch.challengeId !== undefined) setChallengeId(patch.challengeId);
    if (patch.question !== undefined) setQuestion(patch.question);
    if (patch.challengeSvg !== undefined) setChallengeSvg(patch.challengeSvg);
    if (patch.userAnswer !== undefined) setUserAnswer(patch.userAnswer);
    if (patch.isVerified !== undefined) setIsVerified(patch.isVerified);
    if (patch.isBotDetected !== undefined) setIsBotDetected(patch.isBotDetected);
    if (patch.isOpen !== undefined) setIsOpen(patch.isOpen);
    if (patch.errorMsg !== undefined) setErrorMsg(patch.errorMsg);
    if (patch.loading !== undefined) setLoading(patch.loading);
    if (patch.turnstileSiteKey !== undefined) setTurnstileSiteKey(patch.turnstileSiteKey);
    if (patch.turnstileToken !== undefined) setTurnstileToken(patch.turnstileToken);
    if (patch.turnstileScriptError !== undefined) setTurnstileScriptError(patch.turnstileScriptError);
    if (patch.localAnswer !== undefined) setLocalAnswer(patch.localAnswer);
  };

  const buildControllerDeps = (): BotChallengeControllerDeps => ({
    lang,
    requireServerToken,
    envTurnstileSiteKey: String((import.meta as any)?.env?.VITE_TURNSTILE_SITE_KEY || '').trim(),
    patchState: applyControllerPatch,
    resetTurnstileWidget,
    setOpenedAt: (ts) => {
      openedAtRef.current = ts;
    },
    getOpenedAt: () => openedAtRef.current,
    setInteractionCount: (count) => {
      interactionCountRef.current = count;
    },
    getInteractionCount: () => interactionCountRef.current,
    onVerified,
    getBotChallenge: () => apiService.getBotChallenge(),
    verifyBotChallenge: (cId, ans, telemetry, tsToken) =>
      apiService.verifyBotChallenge(cId, ans, telemetry, tsToken),
  });

  const fetchNewChallenge = async (options?: { preserveError?: boolean }) => {
    setTurnstileScriptError(false);
    await runBotChallengeFetch(buildControllerDeps(), options);
  };

  useEffect(() => {
    if (isOpen && !isVerified) {
      openedAtRef.current = Date.now();
      interactionCountRef.current = 0;
      fetchNewChallenge();
    }
  }, [isOpen, isAr]);

  const hasChallengeVisual = Boolean(challengeSvg || question);

  useEffect(() => {
    if (!isOpen || isVerified || !turnstileSiteKey || !hasChallengeVisual || typeof document === 'undefined') {
      setTurnstileReady(false);
      return;
    }
    setTurnstileReady(false);
    setTurnstileScriptError(false);
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let readyFallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let mountObserver: MutationObserver | null = null;

    const cleanupWidget = () => {
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      if (readyFallbackTimer !== undefined) {
        clearTimeout(readyFallbackTimer);
        readyFallbackTimer = undefined;
      }
      if (mountObserver) {
        mountObserver.disconnect();
        mountObserver = null;
      }
      try {
        const ts = (window as any)?.turnstile;
        if (ts && turnstileWidgetIdRef.current !== null && typeof ts.remove === 'function') {
          ts.remove(turnstileWidgetIdRef.current);
          turnstileWidgetIdRef.current = null;
        }
      } catch {}
    };

    const markWidgetReady = () => {
      if (readyFallbackTimer !== undefined) {
        clearTimeout(readyFallbackTimer);
        readyFallbackTimer = undefined;
      }
      if (mountObserver) {
        mountObserver.disconnect();
        mountObserver = null;
      }
      if (!cancelled) setTurnstileReady(true);
    };

    const mountWidget = (): boolean => {
      if (cancelled || !turnstileContainerRef.current) return false;
      const ts = (window as any)?.turnstile;
      if (!ts || typeof ts.render !== 'function') return false;
      try {
        if (turnstileWidgetIdRef.current !== null && typeof ts.remove === 'function') {
          ts.remove(turnstileWidgetIdRef.current);
          turnstileWidgetIdRef.current = null;
        }
        const isDark = document.documentElement.classList.contains('dark');
        const wid = ts.render(turnstileContainerRef.current, {
          sitekey: turnstileSiteKey,
          theme: isDark ? 'dark' : 'light',
          language: isAr ? 'ar' : 'en',
          callback: (token: string) => {
            if (cancelled) return;
            interactionCountRef.current += 1;
            setTurnstileToken(String(token || '').trim());
            setErrorMsg(null);
            markWidgetReady();
          },
          'expired-callback': () => {
            if (!cancelled) setTurnstileToken('');
          },
          'error-callback': () => {
            if (!cancelled) {
              setTurnstileToken('');
              setTurnstileScriptError(true);
            }
          },
        });
        if (wid === undefined || wid === null) {
          if (!cancelled) setTurnstileScriptError(true);
          return false;
        }
        turnstileWidgetIdRef.current = String(wid);
        const container = turnstileContainerRef.current;
        if (container && container.querySelector('iframe')) {
          markWidgetReady();
        } else {
          if (typeof MutationObserver !== 'undefined' && container) {
            mountObserver?.disconnect();
            mountObserver = new MutationObserver(() => {
              if (container.querySelector('iframe')) {
                markWidgetReady();
              }
            });
            mountObserver.observe(container, { childList: true, subtree: true });
          }
          if (readyFallbackTimer !== undefined) clearTimeout(readyFallbackTimer);
          readyFallbackTimer = setTimeout(() => {
            markWidgetReady();
          }, 800);
        }
        return true;
      } catch {
        if (!cancelled) setTurnstileScriptError(true);
        return false;
      }
    };

    const startReadyPolling = () => {
      if (mountWidget()) return;
      let attempts = 0;
      pollTimer = setInterval(() => {
        if (cancelled) {
          cleanupWidget();
          return;
        }
        attempts += 1;
        if (mountWidget()) {
          if (pollTimer !== undefined) {
            clearInterval(pollTimer);
            pollTimer = undefined;
          }
          return;
        }
        if (attempts >= 30) {
          if (pollTimer !== undefined) {
            clearInterval(pollTimer);
            pollTimer = undefined;
          }
          setTurnstileScriptError(true);
        }
      }, 100);
    };

    if ((window as any)?.turnstile && typeof (window as any).turnstile.render === 'function') {
      mountWidget();
      return () => {
        cancelled = true;
        cleanupWidget();
      };
    }

    let script = document.querySelector('script[data-fairshare-turnstile="true"]') as HTMLScriptElement | null;
    if (script && script.dataset.turnstileStatus === 'error') {
      script.remove();
      script = null;
    }
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.setAttribute('data-fairshare-turnstile', 'true');
      script.dataset.turnstileStatus = 'loading';
      document.head.appendChild(script);
    }

    if (script.dataset.turnstileStatus === 'loaded') {
      startReadyPolling();
    }

    const onLoad = () => {
      if (script) script.dataset.turnstileStatus = 'loaded';
      startReadyPolling();
    };
    const onError = () => {
      if (script) script.dataset.turnstileStatus = 'error';
      if (!cancelled) setTurnstileScriptError(true);
    };
    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);

    return () => {
      cancelled = true;
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onError);
      cleanupWidget();
    };
  }, [isOpen, isVerified, turnstileSiteKey, isAr, hasChallengeVisual]);

  const recordHumanInteraction = () => {
    interactionCountRef.current += 1;
  };

  const handleBoxClick = (e: React.MouseEvent) => {
    if (isVerified) return;
    if (e && e.isTrusted === false) {
      setIsBotDetected(true);
      setIsVerified(false);
      setErrorMsg(
        isAr
          ? 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً'
          : 'Request temporarily blocked. Please complete human verification and try again.'
      );
      onVerified(false, undefined);
      return;
    }
    openedAtRef.current = Date.now();
    interactionCountRef.current += 1;
    setIsOpen(true);
  };

  const handleVerify = async (e?: React.SyntheticEvent) => {
    if (e) e.preventDefault();
    await runBotChallengeVerification(buildControllerDeps(), {
      userAnswer,
      challengeId,
      localAnswer,
      turnstileSiteKey,
      turnstileToken,
      isEventTrusted: e && 'isTrusted' in e ? e.isTrusted : undefined,
    });
  };

  return (
    <div
      onMouseMove={recordHumanInteraction}
      onTouchStart={recordHumanInteraction}
      className={`p-3.5 rounded-2xl border transition-all duration-200 select-none ${
        isVerified
          ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
          : isBotDetected
          ? 'bg-rose-500/10 border-rose-500/40 text-rose-600 dark:text-rose-400'
          : 'bg-slate-100/70 dark:bg-slate-900/60 border-slate-300 dark:border-slate-800 text-slate-700 dark:text-slate-300'
      } ${className}`}
    >
      <div
        onClick={handleBoxClick}
        className={`flex items-center justify-between cursor-pointer ${isVerified ? 'cursor-default' : ''}`}
      >
        <div className="flex items-center gap-3">
          <div className={`w-6 h-6 rounded-lg flex items-center justify-center transition-all ${
            isVerified
              ? 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/30'
              : isBotDetected
              ? 'bg-rose-500/20 border-2 border-rose-500 text-rose-500'
              : 'border-2 border-slate-400 dark:border-slate-600 hover:border-emerald-500 bg-white dark:bg-slate-800'
          }`}>
            {isVerified && <CheckCircle2 className="w-4 h-4 stroke-[3]" />}
            {isBotDetected && !isVerified && <AlertCircle className="w-4 h-4 stroke-[3] text-rose-500" />}
          </div>
          <div>
            <div className="text-sm font-semibold flex items-center gap-1.5">
              <span>
                {isAr ? 'أنا لست روبوتًا' : 'I am not a robot'}
              </span>
              {isVerified && <span className="text-xs text-emerald-500 font-bold">✓</span>}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {isVerified
                ? (isAr ? 'تم التحقق البشري بنجاح' : 'Human verification passed')
                : isBotDetected
                ? (isAr ? 'تم حظر الطلب مؤقتاً، يرجى المحاولة مجدداً' : 'Request temporarily blocked, please try again')
                : (isAr ? 'تحقق بشري' : 'Human check')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 text-slate-400 dark:text-slate-500">
          <ShieldCheck className={`w-5 h-5 ${isBotDetected ? 'text-rose-500' : 'text-emerald-500/70'}`} />
          <span className="text-[10px] font-mono tracking-wider opacity-75">FairShare Shield</span>
        </div>
      </div>

      {isOpen && !isVerified && (() => {
        const hasChallengeVisual = Boolean(challengeSvg || question);
        return (
          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800/80 animate-in fade-in duration-200">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <Bot className="w-4 h-4 text-emerald-500" />
                {loading
                  ? (isAr ? 'جاري تجهيز الاختبار...' : 'Preparing challenge...')
                  : hasChallengeVisual
                  ? (question || (isAr ? 'أدخل ناتج العملية الظاهرة في الصورة' : 'Enter the result shown in the image'))
                  : (isAr ? 'تعذر تحميل اختبار التحقق' : 'Unable to load verification challenge')}
              </span>
              <button
                type="button"
                onClick={() => void fetchNewChallenge()}
                disabled={loading}
                className="p-1 text-slate-400 hover:text-emerald-500 transition-colors rounded-md"
                title={isAr ? 'تغيير السؤال' : 'Change question'}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
            {loading ? (
              <div className="mb-2 flex justify-center" aria-hidden="true">
                <ShimmerBlock className="h-11 w-40 border border-slate-200 dark:border-slate-700" />
              </div>
            ) : challengeSvg && (
              <div className="mb-2 flex justify-center">
                <img
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(challengeSvg)}`}
                  alt={isAr ? 'تحدي التحقق البشري' : 'Human verification challenge'}
                  className="h-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            )}

            {turnstileSiteKey && hasChallengeVisual && (
              <div className="mb-2.5 flex flex-col items-center">
                <div className="relative w-full max-w-[300px] min-h-[65px] flex items-center justify-center">
                  {!turnstileReady && !turnstileScriptError && (
                    <ShimmerBlock className="absolute inset-0 h-[65px] w-full border border-slate-200/80 dark:border-zinc-700/70" />
                  )}
                  <div ref={turnstileContainerRef} className="min-h-[65px] flex items-center justify-center" />
                </div>
                {turnstileScriptError && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    {isAr ? 'تعذر تحميل اختبار التحقق، حاول تحديث الاختبار.' : 'Unable to load verification challenge; please refresh.'}
                  </p>
                )}
              </div>
            )}

            {(loading || hasChallengeVisual) ? (
              <div className="flex gap-2">
                <input
                  type="number"
                  value={userAnswer}
                  onChange={(e) => {
                    recordHumanInteraction();
                    setUserAnswer(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleVerify(e);
                    }
                  }}
                  placeholder={isAr ? 'اكتب الناتج هنا...' : 'Type the result here...'}
                  autoFocus
                  className="flex-1 px-3 py-1.5 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 text-center font-mono"
                />
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleVerify(e);
                  }}
                  disabled={loading || !userAnswer.trim() || (Boolean(turnstileSiteKey) && !turnstileToken)}
                  className="px-4 py-1.5 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors shadow-sm"
                >
                  {isAr ? 'تأكيد' : 'Confirm'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void fetchNewChallenge()}
                className="w-full py-1.5 text-xs font-semibold rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{isAr ? 'إعادة تحميل اختبار التحقق' : 'Reload verification challenge'}</span>
              </button>
            )}

            {errorMsg && (
              <div className="mt-2 text-xs text-rose-500 dark:text-rose-400 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
};
