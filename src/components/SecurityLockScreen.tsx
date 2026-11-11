import React, { useState, useEffect } from 'react';
import { Lock, Fingerprint, ShieldCheck, AlertCircle, RefreshCw } from 'lucide-react';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';
import { SecurityConfig } from '../services/storageService';
import { promptBiometricAuth } from '../utils/biometrics';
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

  const handlePinDigit = (digit: string) => {
    setIsError(false);
    setErrorMessage('');
    const nextPin = pin + digit;
    setPin(nextPin);

    if (nextPin.length === 4) {
      if (nextPin === (security.pinCode || '')) {
        // Successful PIN
        onUnlock();
      } else {
        // Failed PIN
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

  const handlePatternComplete = (pattern: number[]) => {
    setIsError(false);
    setErrorMessage('');

    const savedPattern = security.patternPath || [];
    const isMatch =
      pattern.length === savedPattern.length &&
      pattern.every((val, index) => val === savedPattern[index]);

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
      }, 800);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-between p-6 bg-slate-900 text-white select-none overflow-y-auto">
      {/* Background Ambient Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header */}
      <div className="w-full max-w-sm flex flex-col items-center pt-8 z-10 text-center">
        <div className="relative w-18 h-18 rounded-2xl overflow-hidden shadow-2xl shadow-rose-500/15 mb-4 animate-in zoom-in-95 duration-200 border border-white/10 flex items-center justify-center">
          {/* Diagonally split background identical to app logo without scale */}
          <div className="absolute inset-0 bg-gradient-to-br from-emerald-500 to-emerald-700" />
          <div
            className="absolute inset-0 bg-gradient-to-br from-blue-500 to-blue-700"
            style={{ clipPath: 'polygon(0 0, 100% 0, 0 100%)' }}
          />
          {/* Red Lock Icon */}
          <div className="relative z-10 flex items-center justify-center drop-shadow-md">
            <Lock className="w-9 h-9 text-rose-500 stroke-[2.5]" />
          </div>
        </div>
        <h2 className="text-xl font-bold tracking-tight text-white mb-1">
          {isArabic ? 'تطبيق FairShare مقفل' : 'FairShare is Locked'}
        </h2>
        <p className="text-xs text-slate-400">
          {security.method === 'pattern'
            ? isArabic
              ? 'ارسم النمط لفتح حساباتك وسجلاتك'
              : 'Draw your pattern to unlock'
            : isArabic
            ? 'أدخل رمز PIN المكون من 4 أرقام'
            : 'Enter your 4-digit PIN'}
        </p>

        {/* Error Feedback */}
        {errorMessage ? (
          <div className="mt-3 px-3 py-1.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in zoom-in-95 duration-150">
            <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        ) : (
          <div className="h-8" />
        )}
      </div>

      {/* Middle: Pattern or PIN */}
      <div className="w-full max-w-sm flex flex-col items-center my-auto z-10 py-4">
        {security.method === 'pattern' ? (
          <div className="space-y-4">
            <PatternLock onComplete={handlePatternComplete} isError={isError} size={280} />
            {security.biometricsEnabled && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={handleBiometricUnlock}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700/80 text-emerald-400 border border-emerald-500/30 text-xs font-semibold inline-flex items-center gap-2 transition-all cursor-pointer"
                >
                  <Fingerprint className="w-4 h-4" />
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
          />
        )}
      </div>

      {/* Bottom Footer / Emergency fallback */}
      <div className="w-full max-w-sm flex flex-col items-center pb-4 z-10 text-center">
        {!showResetConfirm ? (
          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="text-xs text-slate-500 hover:text-slate-300 transition-colors py-2 cursor-pointer"
          >
            {isArabic ? 'هل نسيت الرمز أو النمط؟' : 'Forgot PIN or pattern?'}
          </button>
        ) : (
          <div className="w-full bg-slate-800/95 border border-slate-700/80 rounded-2xl p-4 space-y-3 animate-in fade-in duration-200 text-center shadow-xl">
            <div className="w-9 h-9 rounded-full bg-rose-500/15 text-rose-400 mx-auto flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <p className="text-xs text-slate-200 leading-relaxed font-medium">
              {isArabic
                ? 'لإلغاء قفل الحساب، يجب تسجيل الخروج من الحساب كلياً وإعادة تسجيل الدخول ببياناتك (البريد الإلكتروني وكلمة المرور).'
                : 'To reset account lock, you will be logged out completely and redirected to the login page to verify your credentials.'}
            </p>
            <div className="flex items-center gap-2 justify-center pt-1">
              <button
                type="button"
                onClick={onResetSecurity}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-all cursor-pointer shadow-xs"
              >
                {isArabic ? 'تسجيل الخروج والانتقال للدخول' : 'Log Out & Proceed to Login'}
              </button>
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-xl bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-all cursor-pointer"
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
