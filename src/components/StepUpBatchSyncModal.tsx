import React, { useState, useEffect } from 'react';
import { ShieldCheck, X, Fingerprint, AlertCircle, Loader2 } from 'lucide-react';
import { PinKeypad } from './PinKeypad';
import { PatternLock } from './PatternLock';
import { apiService } from '../services/apiService';
import { Language } from '../utils/translations';

interface StepUpBatchSyncModalProps {
  isOpen: boolean;
  userId: string;
  action: string;
  pendingCount: number;
  method: 'pin' | 'pattern' | 'biometric';
  biometricsEnabled?: boolean;
  lang: Language;
  onVerified: (stepUpToken: string) => void;
  onCancel: () => void;
}

export const StepUpBatchSyncModal: React.FC<StepUpBatchSyncModalProps> = ({
  isOpen,
  userId,
  action,
  pendingCount,
  method,
  biometricsEnabled = false,
  lang,
  onVerified,
  onCancel,
}) => {
  const isArabic = lang === 'ar';
  const [pin, setPin] = useState('');
  const [isError, setIsError] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setPin('');
      setIsError(false);
      setErrorMsg(null);
      setIsVerifying(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isVerifying) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isVerifying, onCancel]);

  if (!isOpen) return null;

  const triggerError = (msg: string) => {
    setIsError(true);
    setErrorMsg(msg);
    setPin('');
    setTimeout(() => setIsError(false), 700);
  };

  const handleSafeCancel = () => {
    if (isVerifying) return;
    onCancel();
  };

  const handlePinKeyPress = async (digit: string) => {
    if (isVerifying || pin.length >= 4) return;
    const nextPin = pin + digit;
    setPin(nextPin);
    setErrorMsg(null);

    if (nextPin.length === 4) {
      setIsVerifying(true);
      try {
        const res = await apiService.verifyStepUp({
          userId,
          action,
          pinCode: nextPin,
        });
        if (res.success && res.verified && res.stepUpToken) {
          onVerified(res.stepUpToken);
        } else {
          triggerError(
            res.error ||
              (isArabic ? 'رمز PIN غير صحيح، يرجى المحاولة مجدداً' : 'Incorrect PIN code, please try again')
          );
        }
      } catch {
        triggerError(isArabic ? 'تعذر التحقق من الرمز حالياً' : 'Verification failed, please try again');
      } finally {
        setIsVerifying(false);
      }
    }
  };

  const handlePatternComplete = async (pattern: number[]) => {
    if (isVerifying || pattern.length < 4) {
      if (pattern.length < 4) {
        triggerError(isArabic ? 'ارسم نمطاً من 4 نقاط على الأقل' : 'Connect at least 4 dots');
      }
      return;
    }
    setIsVerifying(true);
    setErrorMsg(null);
    try {
      const res = await apiService.verifyStepUp({
        userId,
        action,
        patternPath: pattern,
      });
      if (res.success && res.verified && res.stepUpToken) {
        onVerified(res.stepUpToken);
      } else {
        triggerError(
          res.error ||
            (isArabic ? 'النمط غير صحيح، يرجى المحاولة مجدداً' : 'Incorrect pattern, please try again')
        );
      }
    } catch {
      triggerError(isArabic ? 'تعذر التحقق من النمط حالياً' : 'Pattern verification failed');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleBiometricVerify = async () => {
    if (isVerifying) return;
    setIsVerifying(true);
    setErrorMsg(null);
    try {
      const tok = await apiService.resolveBiometricStepUp(action, userId);
      if (tok) {
        onVerified(tok);
      } else {
        triggerError(
          isArabic
            ? 'تعذر التحقق عبر البصمة، استخدم الرمز أو النمط'
            : 'Biometric verification failed, please use PIN or pattern'
        );
      }
    } catch {
      triggerError(isArabic ? 'تعذر التحقق عبر البصمة' : 'Biometric verification failed');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && isVerifying) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="w-full max-w-md bg-slate-900 border border-slate-700/80 rounded-3xl shadow-2xl p-6 text-slate-100 relative animate-in fade-in zoom-in-95 duration-150"
        role="dialog"
        aria-modal="true"
      >
        <button
          type="button"
          disabled={isVerifying}
          onClick={handleSafeCancel}
          aria-label={isArabic ? 'إغلاق' : 'Close'}
          className="p-2 rounded-full text-slate-400 hover:text-white hover:bg-slate-800 transition-colors absolute top-4 right-4 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex flex-col items-center text-center gap-3 mb-5 pt-2">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-bold text-white">
            {isArabic ? 'تأكيد الأمان لمزامنة المعاملات المباشرة' : 'Security Check for Direct Batch Sync'}
          </h3>
          <p className="text-xs text-slate-300 leading-relaxed max-w-sm">
            {isArabic
              ? `تمت استعادة الإنترنت ولديْك (${pendingCount}) معاملة مباشرة محفوظة محلياً. أكد هويتك مرة واحدة لإرسالها جميعاً للسيرفر.`
              : `Internet restored with (${pendingCount}) queued offline direct transactions. Verify once to sync all of them to the server.`}
          </p>
        </div>

        {isVerifying && (
          <div className="mb-4 p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 flex-shrink-0 animate-spin text-emerald-400" />
            <span>{isArabic ? 'جاري التحقق وإرسال الدفعة للسيرفر...' : 'Verifying & syncing batch to server...'}</span>
          </div>
        )}

        {errorMsg && (
          <div className="mb-4 p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="py-2 flex flex-col items-center">
          {method === 'pattern' ? (
            <>
              <PatternLock
                onComplete={handlePatternComplete}
                isError={isError}
                disabled={isVerifying}
                size={250}
              />
              {biometricsEnabled && (
                <button
                  type="button"
                  onClick={handleBiometricVerify}
                  disabled={isVerifying}
                  className="mt-4 px-4 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isVerifying ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Fingerprint className="w-4 h-4" />
                  )}
                  <span>
                    {isVerifying
                      ? isArabic
                        ? 'جاري التحقق...'
                        : 'Verifying...'
                      : isArabic
                      ? 'التحقق بالبصمة'
                      : 'Verify with Biometrics'}
                  </span>
                </button>
              )}
            </>
          ) : method === 'biometric' ? (
            <button
              type="button"
              onClick={handleBiometricVerify}
              disabled={isVerifying}
              className="my-6 px-6 py-3.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm flex items-center gap-2 cursor-pointer transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isVerifying ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Fingerprint className="w-5 h-5" />
              )}
              <span>
                {isVerifying
                  ? isArabic
                    ? 'جاري التحقق والمزامنة...'
                    : 'Verifying & syncing...'
                  : isArabic
                  ? 'تأكيد بالبصمة وإرسال الدفعة'
                  : 'Verify Biometrics & Sync'}
              </span>
            </button>
          ) : (
            <PinKeypad
              pin={pin}
              maxDigits={4}
              onKeyPress={handlePinKeyPress}
              onDelete={() => {
                if (!isVerifying) setPin((p) => p.slice(0, -1));
              }}
              onBiometric={biometricsEnabled ? handleBiometricVerify : undefined}
              showBiometric={biometricsEnabled}
              isError={isError}
              disabled={isVerifying}
              lang={lang}
            />
          )}
        </div>

        <div className="mt-4 flex justify-center">
          <button
            type="button"
            disabled={isVerifying}
            onClick={handleSafeCancel}
            className="text-xs text-slate-400 hover:text-slate-200 underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isArabic ? 'تأجيل المزامنة الآن (ستبقى المعاملات محفوظة محلياً)' : 'Defer sync for now (transactions remain safely queued locally)'}
          </button>
        </div>
      </div>
    </div>
  );
};
