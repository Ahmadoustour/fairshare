import React, { useState, useEffect } from 'react';
import { ShieldCheck, RefreshCw, CheckCircle2, Bot, AlertCircle } from 'lucide-react';
import { apiService } from '../services/apiService';
import { Language, translateServerMessage } from '../utils/translations';
import { getSecureRandomInt } from '../utils/debtMatching';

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

  const fetchNewChallenge = async (options?: { preserveError?: boolean }) => {
    const preserveError = Boolean(options?.preserveError);
    setLoading(true);
    if (!preserveError) {
      setErrorMsg(null);
      setIsBotDetected(false);
    }
    setUserAnswer('');
    setQuestion('');
    setChallengeSvg('');
    setTurnstileScriptError(false);
    resetTurnstileWidget();
    openedAtRef.current = Date.now();
    interactionCountRef.current = 0;

    try {
      const serverChallenge = await apiService.getBotChallenge();
      if (serverChallenge && serverChallenge.challengeId) {
        setChallengeId(serverChallenge.challengeId);
        setQuestion(isAr ? (serverChallenge.question || '') : (serverChallenge.questionEn || ''));
        setChallengeSvg(typeof serverChallenge.challengeSvg === 'string' ? serverChallenge.challengeSvg : '');
        const envSiteKey = String((import.meta as any)?.env?.VITE_TURNSTILE_SITE_KEY || '').trim();
        const effectiveSiteKey = String(serverChallenge.turnstileSiteKey || envSiteKey || '').trim();
        setTurnstileSiteKey(effectiveSiteKey);
        setLocalAnswer(null);
        setLoading(false);
        return;
      }
      if (serverChallenge?.error) {
        setTurnstileSiteKey('');
        setChallengeId('');
        setQuestion('');
        setChallengeSvg('');
        setLocalAnswer(null);
        if (!preserveError) {
          setErrorMsg(translateServerMessage(serverChallenge.error, lang));
        }
        setLoading(false);
        return;
      }
    } catch {}

    setTurnstileSiteKey('');
    if (requireServerToken) {
      setChallengeId('');
      setQuestion('');
      setChallengeSvg('');
      setLocalAnswer(null);
      if (!preserveError) {
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setErrorMsg(
          isOffline
            ? (isAr ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' : 'No internet connection. Please check your network and try again.')
            : (isAr ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' : 'Weak internet connection or unable to reach the server. Please try again.')
        );
      }
      setLoading(false);
      return;
    }

    // Fallback: local random math challenge (only for optional client checks)
    const a = getSecureRandomInt(2, 10);
    const b = getSecureRandomInt(1, 9);
    const sum = a + b;
    setChallengeId(`local_${Date.now()}`);
    setQuestion(isAr ? `ما ناتج: ${a} + ${b} ؟` : `What is ${a} + ${b} ?`);
    setLocalAnswer(sum);
    setLoading(false);
  };

  useEffect(() => {
    if (isOpen && !isVerified) {
      openedAtRef.current = Date.now();
      interactionCountRef.current = 0;
      fetchNewChallenge();
    }
  }, [isOpen, isAr]);

  useEffect(() => {
    if (!isOpen || isVerified || !turnstileSiteKey || typeof document === 'undefined') {
      return;
    }
    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !turnstileContainerRef.current) return;
      const ts = (window as any)?.turnstile;
      if (!ts || typeof ts.render !== 'function') return;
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
        turnstileWidgetIdRef.current = wid !== undefined && wid !== null ? String(wid) : null;
      } catch {
        if (!cancelled) setTurnstileScriptError(true);
      }
    };

    if ((window as any)?.turnstile && typeof (window as any).turnstile.render === 'function') {
      mountWidget();
    } else {
      let script = document.querySelector('script[data-fairshare-turnstile="true"]') as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.setAttribute('data-fairshare-turnstile', 'true');
        document.head.appendChild(script);
      }
      const onLoad = () => mountWidget();
      const onError = () => {
        if (!cancelled) setTurnstileScriptError(true);
      };
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onError);
      return () => {
        cancelled = true;
        script?.removeEventListener('load', onLoad);
        script?.removeEventListener('error', onError);
        try {
          const ts = (window as any)?.turnstile;
          if (ts && turnstileWidgetIdRef.current !== null && typeof ts.remove === 'function') {
            ts.remove(turnstileWidgetIdRef.current);
            turnstileWidgetIdRef.current = null;
          }
        } catch {}
      };
    }

    return () => {
      cancelled = true;
      try {
        const ts = (window as any)?.turnstile;
        if (ts && turnstileWidgetIdRef.current !== null && typeof ts.remove === 'function') {
          ts.remove(turnstileWidgetIdRef.current);
          turnstileWidgetIdRef.current = null;
        }
      } catch {}
    };
  }, [isOpen, isVerified, turnstileSiteKey, isAr]);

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

    // 1. In-Browser Bot Detection Heuristics
    const now = Date.now();
    const elapsed = openedAtRef.current > 0 ? now - openedAtRef.current : 0;
    const isSynthetic = e && ('isTrusted' in e) && e.isTrusted === false;
    const isHeadless = typeof navigator !== 'undefined' && Boolean((navigator as any).webdriver);
    const isInstant = elapsed > 0 && elapsed < 600;
    const hasZeroInteraction = interactionCountRef.current === 0;

    if (isSynthetic || isHeadless || isInstant || hasZeroInteraction) {
      setIsVerified(false);
      setIsBotDetected(true);
      setErrorMsg(
        isAr
          ? 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً'
          : 'Request temporarily blocked. Please complete human verification and try again.'
      );
      onVerified(false, undefined);
      setLoading(false);
      return;
    }

    const ansNum = Number(userAnswer.trim());
    if (isNaN(ansNum) || userAnswer.trim() === '') {
      setErrorMsg(isAr ? 'يرجى إدخال رقم صحيح للإجابة' : 'Please enter a valid number for the answer');
      return;
    }

    if (turnstileSiteKey && !turnstileToken) {
      setErrorMsg(
        isAr
          ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة'
          : 'Please verify you are not a robot to continue.'
      );
      return;
    }

    if (requireServerToken && typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMsg(
        isAr
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    // If local fallback was used
    if (localAnswer !== null && !requireServerToken) {
      if (ansNum === localAnswer) {
        setIsVerified(true);
        setIsBotDetected(false);
        setIsOpen(false);
        onVerified(true, `local_verified_${challengeId}`);
      } else {
        setErrorMsg(isAr ? 'إجابة التحقق غير صحيحة، يرجى المحاولة مجدداً' : 'Incorrect verification answer, please try again.');
        fetchNewChallenge();
      }
      setLoading(false);
      return;
    }

    if (!challengeId) {
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setErrorMsg(
        isOffline
          ? (isAr ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' : 'No internet connection. Please check your network and try again.')
          : (isAr ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' : 'Weak internet connection or unable to reach the server. Please try again.')
      );
      setLoading(false);
      return;
    }

    // Server verification with telemetry & optional Turnstile token
    const res = await apiService.verifyBotChallenge(
      challengeId,
      ansNum,
      {
        elapsedMs: elapsed,
        isTrusted: e && 'isTrusted' in e ? e.isTrusted : true,
        isHeadless,
      },
      turnstileToken || undefined
    );

    if (res.isBot || !res.success || !res.token) {
      setIsVerified(false);
      setIsBotDetected(Boolean(res.isBot));
      setErrorMsg(
        translateServerMessage(res.error, lang) ||
        (isAr
          ? 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً'
          : 'Request temporarily blocked. Please complete human verification and try again.')
      );
      onVerified(false, undefined);
      setLoading(false);
      void fetchNewChallenge({ preserveError: true });
      return;
    }

    setIsVerified(true);
    setIsBotDetected(false);
    setIsOpen(false);
    onVerified(true, res.token);
    setLoading(false);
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
            {!loading && challengeSvg && (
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
                <div ref={turnstileContainerRef} className="min-h-[65px] flex items-center justify-center" />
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
