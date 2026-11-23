import React, { useState, useEffect } from 'react';
import { Lock, Fingerprint, AlertCircle } from 'lucide-react';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';
import { SecurityConfig } from '../services/storageService';
import { promptBiometricAuth, verifyLockSecret } from '../utils/biometrics';
import { Language } from '../utils/translations';

interface SecurityLockScreenProps {
  security: SecurityConfig;
  lang: Language;
  onUnlock: () => void;
  onResetSecurity: () => void;
}

export const SecurityLockScreen: React.FC<SecurityLockScreenProps> = ({
  security,
  lang,
  onUnlock,
  onResetSecurity,
}) => {
  const isArabic = lang === 'ar';
  const [pin, setPin] = useState('');
  const [isError, setIsError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [patternAttemptKey, setPatternAttemptKey] = useState(0);

  // Trigger Biometrics automatically on open if enabled
  useEffect(() => {
    if (security.biometricsEnabled) {
      handleBiometricUnlock();
    }
  }, []);

  const handleBiometricUnlock = async () => {
    try {
      const success = await promptBiometricAuth(
        isArabic ? 'تحقق من هويتك بالبصمة لفتح FairShare' : 'Authenticate with biometrics to unlock FairShare'
      );
      if (success) {
        onUnlock();
      }
    } catch {
      // Ignored
    }
  };

  const handlePinDigit = async (digit: string) => {
    if (pin.length >= 4) return;
    setIsError(false);
    setErrorMessage('');
    const nextPin = pin + digit;
    setPin(nextPin);

    if (nextPin.length === 4) {
      const ok = await verifyLockSecret(nextPin, security.pinHash, security.pinCode);
      if (ok) {
        onUnlock();
      } else {
        setIsError(true);
        setErrorMessage(isArabic ? 'رمز PIN غير صحيح!' : 'Incorrect PIN!');
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          navigator.vibrate([40, 60, 40]);
        }
        setTimeout(() => {
          setPin('');
          setIsError(false);
        }, 800);
      }
    }
  };

  const handlePinDelete = () => {
    setIsError(false);
    setErrorMessage('');
    setPin((prev) => prev.slice(0, -1));
  };

  const handlePatternComplete = async (pattern: number[]) => {
    setIsError(false);
    setErrorMessage('');

    if (pattern.length < 4) {
      setIsError(true);
      setErrorMessage(isArabic ? 'النمط يجب أن يحتوي على 4 نقاط على الأقل' : 'Pattern must contain at least 4 dots');
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([40, 60, 40]);
      }
      setTimeout(() => {
        setIsError(false);
        setErrorMessage('');
        setPatternAttemptKey((k) => k + 1);
      }, 750);
      return;
    }

    const savedPatternStr =
      Array.isArray(security.patternPath) && security.patternPath.length >= 4
        ? JSON.stringify(security.patternPath)
        : undefined;
    const isMatch = await verifyLockSecret(JSON.stringify(pattern), security.patternHash, savedPatternStr);

    if (isMatch) {
      onUnlock();
    } else {
      setIsError(true);
      setErrorMessage(isArabic ? 'النمط غير صحيح!' : 'Incorrect pattern!');
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([40, 60, 40]);
      }
      setTimeout(() => {
        setIsError(false);
        setErrorMessage('');
        setPatternAttemptKey((k) => k + 1);
      }, 750);
    }
  };

  return (
    <div className={`fixed inset-0 z-50 flex flex-col items-center justify-between p-6 sm:p-8 bg-[#090C15] text-white select-none ${
      security.method === 'pattern' ? 'touch-none overflow-hidden' : 'overflow-y-auto'
    }`}>
      {/* Background Ambient Multi-color Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[340px] sm:w-[460px] h-[340px] sm:h-[460px] bg-gradient-to-tr from-emerald-500/10 via-blue-500/10 to-teal-500/5 rounded-full blur-[110px] pointer-events-none" />

      {/* Top Header */}
      <div className="w-full max-w-sm flex flex-col items-center pt-6 sm:pt-8 z-10 text-center">
        {/* Professional Lock Badge with App Icon Geometry (split blue/green) and Vibrant Red Lock */}
        <div className="relative mb-3.5 group">
          <div className="absolute -inset-1.5 bg-gradient-to-r from-blue-600/30 via-rose-500/20 to-emerald-500/30 rounded-[28px] blur-lg opacity-75 transition-opacity" />
          
          <div className="relative w-20 h-20 rounded-[24px] overflow-hidden shadow-2xl shadow-black/80 border border-white/20 ring-1 ring-white/10 flex items-center justify-center bg-slate-900">
            {/* Diagonally split background identical to app icon without scale */}
            <div className="absolute inset-0 bg-gradient-to-br from-[#10B981] to-[#047857]" />
            <div
              className="absolute inset-0 bg-gradient-to-br from-[#3B82F6] to-[#1D4ED8]"
              style={{ clipPath: 'polygon(0 0, 100% 0, 0 100%)' }}
            />
            {/* Subtle gloss highlight on upper edge */}
            <div className="absolute inset-0 bg-gradient-to-b from-white/25 via-white/5 to-transparent pointer-events-none" />

            {/* Red Lock Icon */}
            <div className="relative z-10 flex items-center justify-center">
              <Lock className="w-9 h-9 text-rose-500 drop-shadow-[0_4px_14px_rgba(239,68,68,0.75)] stroke-[2.4]" />
            </div>
          </div>
        </div>

        <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white mb-1">
          {isArabic ? 'حسابك مقفل بأمان' : 'Account Securely Locked'}
        </h2>
        <p className="text-xs text-slate-400 font-medium max-w-xs leading-relaxed">
          {security.method === 'pattern'
            ? isArabic
              ? 'ارسم النمط لفتح حسابك'
              : 'Draw pattern to unlock your account'
            : isArabic
            ? 'اكتب الكود لفتح حسابك'
            : 'Enter code to unlock your account'}
        </p>

        {/* Error Feedback */}
        {errorMessage ? (
          <div className="mt-3.5 px-3.5 py-1.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-bold flex items-center gap-2 animate-in fade-in zoom-in-95 duration-150 shadow-lg shadow-rose-500/10">
            <AlertCircle className="w-4 h-4 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        ) : (
          <div className="h-9" />
        )}
      </div>

      {/* Middle: Pattern or PIN */}
      <div className="w-full max-w-sm flex flex-col items-center my-auto z-10 py-3">
        {security.method === 'pattern' ? (
          <div className="space-y-4">
            <PatternLock
              key={`lock-pattern-${patternAttemptKey}`}
              onComplete={handlePatternComplete}
              isError={isError}
              size={280}
            />
            {security.biometricsEnabled && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={handleBiometricUnlock}
                  className="px-4 py-2.5 rounded-2xl bg-slate-800/80 hover:bg-slate-700 text-emerald-400 border border-emerald-500/30 text-xs font-semibold inline-flex items-center gap-2 transition-all cursor-pointer shadow-sm active:scale-95"
                >
                  <Fingerprint className="w-4.5 h-4.5" />
                  <span>{isArabic ? 'فتح بالبصمة' : 'Unlock with Fingerprint'}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <PinKeypad
            pin={pin}
            onKeyPress={handlePinDigit}
            onDelete={handlePinDelete}
            onBiometric={handleBiometricUnlock}
            showBiometric={security.biometricsEnabled}
            isError={isError}
            lang={lang}
          />
        )}
      </div>

      {/* Bottom Footer / Emergency fallback */}
      <div className="w-full max-w-sm flex flex-col items-center pb-4 z-10 text-center">
        {!showResetConfirm ? (
          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="text-xs font-semibold text-slate-400 hover:text-white transition-colors py-2.5 px-4 rounded-xl hover:bg-slate-800/50 cursor-pointer inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            <span>{isArabic ? 'هل نسيت الرمز أو النمط؟' : 'Forgot PIN or pattern?'}</span>
          </button>
        ) : (
          <div className="w-full bg-slate-900/95 border border-slate-700/80 rounded-3xl p-5 space-y-3.5 animate-in fade-in zoom-in-95 duration-200 text-center shadow-2xl backdrop-blur-xl">
            <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 mx-auto flex items-center justify-center">
              <AlertCircle className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-white">
                {isArabic ? 'إلغاء قفل الحساب' : 'Reset Account Lock'}
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed font-normal px-2">
                {isArabic
                  ? 'لحماية بياناتك، سيتم تسجيل الخروج من الحساب نهائياً وإلغاء القفل لتسجيل الدخول مجدداً ببياناتك المعتمدة.'
                  : 'For your security, you will be logged out permanently and the lock will be removed so you can log in again with your verified credentials.'}
              </p>
            </div>
            <div className="flex items-center gap-2.5 justify-center pt-1.5">
              <button
                type="button"
                onClick={onResetSecurity}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white text-xs font-bold transition-all cursor-pointer shadow-md shadow-rose-600/30 active:scale-95"
              >
                {isArabic ? 'تسجيل الخروج والانتقال للدخول' : 'Log Out & Go to Login'}
              </button>
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-all cursor-pointer border border-slate-700"
              >
                {isArabic ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
