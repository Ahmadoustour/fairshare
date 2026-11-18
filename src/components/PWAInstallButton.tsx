import React, { useState, useEffect } from 'react';
import { Download, Smartphone, X, Scale } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Language } from '../utils/translations';

interface PWAInstallBannerProps {
  lang: Language;
}

export const PWAInstallBanner: React.FC<PWAInstallBannerProps> = ({ lang }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [isDismissed, setIsDismissed] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const isArabic = lang === 'ar';

  useEffect(() => {
    try {
      const dismissed = sessionStorage.getItem('pwa_install_dismissed') === 'true';
      if (dismissed) {
        setIsDismissed(true);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleDismiss = () => {
    setIsDismissed(true);
    try {
      sessionStorage.setItem('pwa_install_dismissed', 'true');
    } catch {
      // Ignore
    }
  };

  // If already running standalone/installed or user dismissed it or not installable on current browser
  if (isInstalled || isDismissed || (!isInstallable && !isIOS)) {
    return null;
  }

  const handleAction = async () => {
    if (isIOS) {
      setShowIOSGuide(true);
    } else {
      await install();
    }
  };

  return (
    <>
      {/* Floating Bottom Card / Banner above the Navigation Bar */}
      <div className="fixed bottom-22 md:bottom-6 left-1/2 -translate-x-1/2 z-40 w-[92%] max-w-md md:max-w-lg animate-in fade-in slide-in-from-bottom-3 duration-300">
        <div className="relative overflow-hidden rounded-2xl bg-white/95 dark:bg-[#121620]/95 backdrop-blur-md border border-emerald-500/25 dark:border-emerald-500/20 shadow-xl shadow-slate-900/10 dark:shadow-emerald-950/20 p-3 sm:p-3.5 flex items-center justify-between gap-3">
          {/* Subtle decorative glow */}
          <div className="absolute -top-12 -right-12 w-28 h-28 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none" />

          {/* Left: App Logo & Details */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[linear-gradient(135deg,#3b82f6_0%,#1d4ed8_50%,#10b981_50%,#047857_100%)] flex items-center justify-center text-yellow-300 flex-shrink-0 shadow-md shadow-slate-900/20 overflow-hidden">
              <Scale className="w-5 h-5 stroke-[2.3] drop-shadow-[0_1px_2px_rgba(15,23,42,0.45)]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {isArabic ? 'تثبيت FairShare كبرنامج' : 'Install FairShare as an App'}
                </h4>
                <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  {isArabic ? 'مجاناً' : 'Free'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {isArabic ? 'تجربة تطبيق • شاشة كاملة • وصول سريع' : 'App experience • Fullscreen • Fast access'}
              </p>
            </div>
          </div>

          {/* Right: Actions */}
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              onClick={handleAction}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-md shadow-emerald-600/25 active:scale-95 transition-all cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 stroke-[2.4]" />
              <span>{isArabic ? 'تثبيت' : 'Install'}</span>
            </button>
            <button
              onClick={handleDismiss}
              aria-label={isArabic ? 'إغلاق' : 'Dismiss'}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* iOS Safari Guide Modal */}
      {showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4 animate-in fade-in-50 duration-150">
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-zinc-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-emerald-500" />
                <span>{isArabic ? 'تثبيت على iPhone / iPad' : 'Install on iPhone / iPad'}</span>
              </h3>
              <button
                onClick={() => setShowIOSGuide(false)}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-white rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              <p className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold flex items-center justify-center flex-shrink-0 text-[11px]">1</span>
                <span>{isArabic ? 'اضغط على زر المشاركة (Share) في شريط Safari أسفل الشاشة.' : "Tap the Share button in Safari's bottom bar."}</span>
              </p>
              <p className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold flex items-center justify-center flex-shrink-0 text-[11px]">2</span>
                <span>{isArabic ? 'انزل لأسفل القائمة واختر "إضافة إلى الشاشة الرئيسية" (Add to Home Screen).' : 'Scroll down and choose "Add to Home Screen".'}</span>
              </p>
              <p className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold flex items-center justify-center flex-shrink-0 text-[11px]">3</span>
                <span>{isArabic ? 'سينزل التطبيق فوراً بأيقونته الرسمية على شاشة هاتفك كتطبيق مستقل بالكامل!' : 'The app will appear immediately with its official icon on your phone screen as a completely standalone app!'}</span>
              </p>
            </div>

            <button
              onClick={() => setShowIOSGuide(false)}
              className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs shadow-xs transition-all"
            >
              {isArabic ? 'فهمت ذلك' : 'Got it'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};
