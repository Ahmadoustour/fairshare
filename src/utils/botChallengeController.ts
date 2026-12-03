import { Language, translateServerMessage } from './translations';
import { getSecureRandomInt } from './debtMatching';

export interface BotChallengeStatePatch {
  challengeId?: string;
  question?: string;
  challengeSvg?: string;
  userAnswer?: string;
  isVerified?: boolean;
  isBotDetected?: boolean;
  isOpen?: boolean;
  errorMsg?: string | null;
  loading?: boolean;
  turnstileSiteKey?: string;
  turnstileToken?: string;
  turnstileScriptError?: boolean;
  localAnswer?: number | null;
}

export interface BotChallengeControllerDeps {
  lang: Language;
  requireServerToken: boolean;
  envTurnstileSiteKey?: string;
  isNavigatorOffline?: () => boolean;
  isWebDriverHeadless?: () => boolean;
  now?: () => number;
  patchState: (patch: BotChallengeStatePatch) => void;
  resetTurnstileWidget: () => void;
  setOpenedAt: (ts: number) => void;
  getOpenedAt: () => number;
  setInteractionCount: (count: number) => void;
  getInteractionCount: () => number;
  onVerified: (isVerified: boolean, token?: string) => void;
  getBotChallenge: () => Promise<any>;
  verifyBotChallenge: (
    challengeId: string,
    answer: number,
    telemetry: { elapsedMs: number; isTrusted: boolean; isHeadless: boolean },
    turnstileToken?: string
  ) => Promise<any>;
}

export async function runBotChallengeFetch(
  deps: BotChallengeControllerDeps,
  options?: { preserveError?: boolean }
): Promise<void> {
  const { lang, requireServerToken, patchState, resetTurnstileWidget } = deps;
  const isAr = lang === 'ar';
  const preserveError = Boolean(options?.preserveError);
  const nowFn = deps.now || Date.now;

  patchState({
    loading: true,
    ...(preserveError ? {} : { errorMsg: null, isBotDetected: false }),
    userAnswer: '',
    question: '',
    challengeSvg: '',
    turnstileScriptError: false,
  });
  resetTurnstileWidget();
  deps.setOpenedAt(nowFn());
  deps.setInteractionCount(0);

  try {
    const serverChallenge = await deps.getBotChallenge();
    if (serverChallenge && serverChallenge.challengeId) {
      const effectiveSiteKey = String(serverChallenge.turnstileSiteKey || deps.envTurnstileSiteKey || '').trim();
      patchState({
        challengeId: serverChallenge.challengeId,
        question: isAr ? (serverChallenge.question || '') : (serverChallenge.questionEn || ''),
        challengeSvg: typeof serverChallenge.challengeSvg === 'string' ? serverChallenge.challengeSvg : '',
        turnstileSiteKey: effectiveSiteKey,
        localAnswer: null,
        loading: false,
      });
      return;
    }
    if (serverChallenge?.error) {
      patchState({
        turnstileSiteKey: '',
        challengeId: '',
        question: '',
        challengeSvg: '',
        localAnswer: null,
        ...(preserveError ? {} : { errorMsg: translateServerMessage(serverChallenge.error, lang) }),
        loading: false,
      });
      return;
    }
  } catch {}

  patchState({ turnstileSiteKey: '' });
  if (requireServerToken) {
    const isOffline = deps.isNavigatorOffline
      ? deps.isNavigatorOffline()
      : (typeof navigator !== 'undefined' && navigator.onLine === false);
    patchState({
      challengeId: '',
      question: '',
      challengeSvg: '',
      localAnswer: null,
      ...(preserveError
        ? {}
        : {
            errorMsg: isOffline
              ? (isAr ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' : 'No internet connection. Please check your network and try again.')
              : (isAr ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' : 'Weak internet connection or unable to reach the server. Please try again.'),
          }),
      loading: false,
    });
    return;
  }

  const a = getSecureRandomInt(2, 10);
  const b = getSecureRandomInt(1, 9);
  const sum = a + b;
  patchState({
    challengeId: `local_${nowFn()}`,
    question: isAr ? `ما ناتج: ${a} + ${b} ؟` : `What is ${a} + ${b} ?`,
    localAnswer: sum,
    loading: false,
  });
}

export interface BotVerifyInput {
  userAnswer: string;
  challengeId: string;
  localAnswer: number | null;
  turnstileSiteKey: string;
  turnstileToken: string;
  isEventTrusted?: boolean;
}

export async function runBotChallengeVerification(
  deps: BotChallengeControllerDeps,
  input: BotVerifyInput
): Promise<boolean> {
  const { lang, requireServerToken, patchState, onVerified } = deps;
  const isAr = lang === 'ar';
  const nowFn = deps.now || Date.now;

  const now = nowFn();
  const openedAt = deps.getOpenedAt();
  const elapsed = openedAt > 0 ? now - openedAt : 0;
  const isSynthetic = input.isEventTrusted === false;
  const isHeadless = deps.isWebDriverHeadless
    ? deps.isWebDriverHeadless()
    : (typeof navigator !== 'undefined' && Boolean((navigator as any).webdriver));
  const isInstant = elapsed > 0 && elapsed < 600;
  const hasZeroInteraction = deps.getInteractionCount() === 0;

  if (isSynthetic || isHeadless || isInstant || hasZeroInteraction) {
    patchState({
      isVerified: false,
      isBotDetected: true,
      errorMsg: isAr
        ? 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً'
        : 'Request temporarily blocked. Please complete human verification and try again.',
      loading: false,
    });
    onVerified(false, undefined);
    return false;
  }

  const ansNum = Number(input.userAnswer.trim());
  if (isNaN(ansNum) || input.userAnswer.trim() === '') {
    patchState({
      errorMsg: isAr ? 'يرجى إدخال رقم صحيح للإجابة' : 'Please enter a valid number for the answer',
    });
    return false;
  }

  if (input.turnstileSiteKey && !input.turnstileToken) {
    patchState({
      errorMsg: isAr
        ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة'
        : 'Please verify you are not a robot to continue.',
    });
    return false;
  }

  const isOffline = deps.isNavigatorOffline
    ? deps.isNavigatorOffline()
    : (typeof navigator !== 'undefined' && navigator.onLine === false);

  if (requireServerToken && isOffline) {
    patchState({
      errorMsg: isAr
        ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
        : 'No internet connection. Please check your network and try again.',
    });
    return false;
  }

  patchState({ loading: true, errorMsg: null });

  if (input.localAnswer !== null && !requireServerToken) {
    if (ansNum === input.localAnswer) {
      patchState({ isVerified: true, isBotDetected: false, isOpen: false, loading: false });
      onVerified(true, `local_verified_${input.challengeId}`);
      return true;
    }
    patchState({
      errorMsg: isAr ? 'إجابة التحقق غير صحيحة، يرجى المحاولة مجدداً' : 'Incorrect verification answer, please try again.',
      loading: false,
    });
    await runBotChallengeFetch(deps);
    return false;
  }

  if (!input.challengeId) {
    patchState({
      errorMsg: isOffline
        ? (isAr ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' : 'No internet connection. Please check your network and try again.')
        : (isAr ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' : 'Weak internet connection or unable to reach the server. Please try again.'),
      loading: false,
    });
    return false;
  }

  const res = await deps.verifyBotChallenge(
    input.challengeId,
    ansNum,
    {
      elapsedMs: elapsed,
      isTrusted: input.isEventTrusted !== undefined ? input.isEventTrusted : true,
      isHeadless,
    },
    input.turnstileToken || undefined
  );

  if (res.isBot || !res.success || !res.token) {
    patchState({
      isVerified: false,
      isBotDetected: Boolean(res.isBot),
      errorMsg:
        translateServerMessage(res.error, lang) ||
        (isAr
          ? 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً'
          : 'Request temporarily blocked. Please complete human verification and try again.'),
      loading: false,
    });
    onVerified(false, undefined);
    await runBotChallengeFetch(deps, { preserveError: true });
    return false;
  }

  patchState({
    isVerified: true,
    isBotDetected: false,
    isOpen: false,
    loading: false,
  });
  onVerified(true, res.token);
  return true;
}
