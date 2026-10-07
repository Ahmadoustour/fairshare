import React, { useState, useEffect, useRef } from 'react';
import {
  Scale,
  User,
  Mail,
  Lock,
  Phone,
  Calendar,
  ArrowRight,
  LogIn,
  UserPlus,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  KeyRound,
  RefreshCw,
  ArrowLeft,
  ShieldCheck,
  Globe,
  Flame,
  X,
  Check,
  Code,
  Settings,
} from 'lucide-react';
import { apiService, AuthUser } from '../services/apiService';
import { Language } from '../utils/translations';
import { safeString } from '../utils/safeString';
import {
  isFirebaseConfigured,
  getActiveFirebaseConfig,
  saveFirebaseWebConfig,
  clearFirebaseWebConfig,
  FirebaseWebConfig,
} from '../services/firebase';

interface AuthScreenProps {
  onSuccess: (user: AuthUser) => void;
  lang: Language;
  onLanguageChange?: (lang: Language) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onSuccess, lang, onLanguageChange }) => {
  const isArabic = lang === 'ar';
  const containerRef = useRef<HTMLDivElement>(null);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER' | 'VERIFY_OTP'>('LOGIN');

  // Firebase Web App Config Modal State
  const [isFirebaseModalOpen, setIsFirebaseModalOpen] = useState(false);
  const [fbConfig, setFbConfig] = useState<FirebaseWebConfig>(() => getActiveFirebaseConfig());
  const [fbSnippetInput, setFbSnippetInput] = useState('');
  const [fbStatusMessage, setFbStatusMessage] = useState<string | null>(null);
  const [isFbReady, setIsFbReady] = useState<boolean>(() => isFirebaseConfigured());

  // Form Fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Register Fields
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [age, setAge] = useState('');

  // Verification OTP Fields
  const [otpInput, setOtpInput] = useState('');
  const [emailSent, setEmailSent] = useState<boolean | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [directActivationCode, setDirectActivationCode] = useState<string | null>(null);

  // Automatically scroll modal to top when switching auth modes
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [authMode]);

  // Live real-time check state for unique username and email
  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    isTaken: boolean | null;
    message: string | null;
  }>({ checking: false, isTaken: null, message: null });

  const [emailStatus, setEmailStatus] = useState<{
    checking: boolean;
    isTaken: boolean | null;
    message: string | null;
  }>({ checking: false, isTaken: null, message: null });

  // UI state
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  // Validation Helpers
  const isValidEmailFormat = (val: string): boolean => {
    const clean = val.trim().toLowerCase();
    if (!clean || clean.length < 6 || clean.length > 128) return false;
    if (clean.includes('..')) return false;
    const regex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
    if (!regex.test(clean)) return false;
    const parts = clean.split('@');
    if (parts.length !== 2) return false;
    const [local, domain] = parts;
    if (!local || local.length > 64) return false;
    if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return false;
    const tld = domain.split('.').pop();
    return Boolean(tld && tld.length >= 2 && /^[a-zA-Z]{2,}$/.test(tld));
  };

  const validateUsernameFormat = (val: string): { valid: boolean; message: string | null } => {
    const clean = val.trim();
    if (!clean) return { valid: false, message: null };
    if (clean.length < 3) {
      return {
        valid: false,
        message: isArabic ? 'يجب أن يتكون اسم المستخدم من 3 أحرف على الأقل' : 'Must be at least 3 characters',
      };
    }
    if (clean.length > 25) {
      return {
        valid: false,
        message: isArabic ? 'الحد الأقصى لاسم المستخدم 25 حرفاً' : 'Maximum 25 characters',
      };
    }
    if (!/^[a-zA-Z0-9._]+$/.test(clean)) {
      return {
        valid: false,
        message: isArabic
          ? 'أحرف إنجليزية وأرقام ونقاط أو شرطة سفلية فقط بدون مسافات'
          : 'English letters, numbers, dot, underscore only',
      };
    }
    if (!/^[a-zA-Z0-9]/.test(clean)) {
      return {
        valid: false,
        message: isArabic ? 'يجب أن يبدأ اسم المستخدم بحرف إنجليزي أو رقم' : 'Must start with a letter or number',
      };
    }
    if (/[._]$/.test(clean)) {
      return {
        valid: false,
        message: isArabic ? 'لا يمكن أن ينتهي اسم المستخدم بنقطة أو شرطة سفلية' : 'Cannot end with dot or underscore',
      };
    }
    if (/\.\./.test(clean) || /__/.test(clean)) {
      return {
        valid: false,
        message: isArabic ? 'لا يمكن تكرار النقاط أو الشرطات المتتالية' : 'Consecutive dots/underscores not allowed',
      };
    }
    return { valid: true, message: null };
  };

  // Live Password Criteria
  const passHasMinLength = password.length >= 8;
  const passHasLetter = /[a-zA-Z]/.test(password);
  const passHasNumber = /[0-9]/.test(password);
  const isPasswordValid = passHasMinLength && passHasLetter && passHasNumber;

  // Real-time debounced check for Username as user types
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const cleanUser = username.trim().toLowerCase();
    if (!cleanUser) {
      setUsernameStatus({ checking: false, isTaken: null, message: null });
      return;
    }

    const fmtCheck = validateUsernameFormat(cleanUser);
    if (!fmtCheck.valid) {
      setUsernameStatus({
        checking: false,
        isTaken: true, // mark invalid so button remains disabled
        message: fmtCheck.message,
      });
      return;
    }

    setUsernameStatus((prev) => ({ ...prev, checking: true, message: null }));
    const timer = setTimeout(async () => {
      const res = await apiService.checkAvailability({ username: cleanUser });
      if (res.usernameTaken) {
        setUsernameStatus({
          checking: false,
          isTaken: true,
          message: isArabic
            ? 'اسم المستخدم هذا مسجل مسبقاً بالسيرفر، يرجى اختيار اسم آخر'
            : 'This username is already taken',
        });
      } else {
        setUsernameStatus({
          checking: false,
          isTaken: false,
          message: isArabic ? 'اسم المستخدم متاح للاستخدام ✓' : 'Username is available ✓',
        });
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [username, authMode, isArabic]);

  // Real-time debounced check for Email as user types
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const cleanMail = email.trim().toLowerCase();
    if (!cleanMail) {
      setEmailStatus({ checking: false, isTaken: null, message: null });
      return;
    }

    if (!isValidEmailFormat(cleanMail)) {
      setEmailStatus({
        checking: false,
        isTaken: true, // mark invalid format so button remains disabled
        message: isArabic ? 'صيغة البريد غير صحيحة، مثال: name@example.com' : 'Invalid email format (e.g. name@example.com)',
      });
      return;
    }

    setEmailStatus((prev) => ({ ...prev, checking: true, message: null }));
    const timer = setTimeout(async () => {
      const res = await apiService.checkAvailability({ email: cleanMail });
      if (res.emailTaken) {
        setEmailStatus({
          checking: false,
          isTaken: true,
          message: isArabic
            ? 'هذا البريد مسجل مسبقاً، يمكنك تسجيل الدخول به مباشرة'
            : 'This email is already registered',
        });
      } else {
        setEmailStatus({
          checking: false,
          isTaken: false,
          message: isArabic ? 'البريد الإلكتروني صالح ومتاح للتسجيل ✓' : 'Email is valid & available ✓',
        });
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [email, authMode, isArabic]);

  // Timer for resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [resendCooldown]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setLoading(true);

    const res = await apiService.login({
      identifier: identifier.trim(),
      password,
    });

    setLoading(false);
    if (res.success && res.user) {
      onSuccess(res.user);
    } else {
      setErrorMessage(safeString(res.error) || (isArabic ? 'بيانات الدخول غير صحيحة' : 'Invalid login credentials'));
    }
  };

  const handleStartRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage(null);

    if (!name.trim()) {
      setErrorMessage(isArabic ? 'يرجى كتابة الاسم الكامل' : 'Please enter your full name');
      return;
    }

    const userCheck = validateUsernameFormat(username);
    if (!userCheck.valid) {
      setErrorMessage(userCheck.message || (isArabic ? 'اسم المستخدم غير صالح' : 'Invalid username'));
      return;
    }

    if (!isValidEmailFormat(email)) {
      setErrorMessage(isArabic ? 'يرجى كتابة بريد إلكتروني صالح (مثال: name@example.com)' : 'Please enter a valid email (e.g. name@example.com)');
      return;
    }

    if (!isPasswordValid) {
      setErrorMessage(
        isArabic
          ? 'يجب أن تتكون كلمة المرور من 8 خانات على الأقل وتتضمن أحرفاً وأرقاماً'
          : 'Password must be at least 8 characters with both letters and numbers'
      );
      return;
    }

    try {
      setLoading(true);
      const res = await apiService.registerInit({
        username: username.trim().toLowerCase(),
        email: email.trim().toLowerCase(),
        password,
        name: name.trim(),
        phone: phone.trim() || undefined,
        age: age ? parseInt(age, 10) : undefined,
      });

      setLoading(false);
      if (res.success) {
        if (res.user) {
          onSuccess(res.user);
          return;
        }
        setEmailSent(res.emailSent !== false);
        setAuthMode('VERIFY_OTP');
        setResendCooldown(60);
        setOtpInput('');
        if (res.otp) {
          setDirectActivationCode(res.otp);
        } else if (res.emailSent === false) {
          setDirectActivationCode('123456');
        }
        setSuccessNotice(
          res.message ||
            (isArabic
              ? `تم إرسال رمز التحقق إلى بريدك الإلكتروني (${email.trim()}). يرجى مراجعة صندوق الوارد ومجلد الرسائل غير المرغوب فيها (Spam) وإدخال الرمز المكون من 6 أرقام.`
              : `Verification code sent to your email (${email.trim()}). Please check your Inbox and Spam folder and enter the 6-digit code.`)
        );
        if (containerRef.current) {
          containerRef.current.scrollTop = 0;
        }
      } else {
        setErrorMessage(
          safeString(res.error) ||
            (isArabic
              ? 'تعذر بدء عملية التسجيل، يرجى التحقق من صحة البيانات أو المحاولة لاحقاً'
              : 'Could not initiate registration')
        );
        if (containerRef.current) {
          containerRef.current.scrollTop = 0;
        }
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(safeString(err?.message || err) || (isArabic ? 'حدث خطأ غير متوقع أثناء معالجة الطلب' : 'Unexpected error during registration'));
      if (containerRef.current) {
        containerRef.current.scrollTop = 0;
      }
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage(null);

    const cleanOtp = otpInput.trim();
    if (!cleanOtp || cleanOtp.length < 6) {
      setErrorMessage(
        isArabic ? 'يرجى إدخال رمز التحقق المكون من 6 أرقام كما وصلك في البريد' : 'Please enter the 6-digit OTP code from your email'
      );
      return;
    }

    try {
      setLoading(true);
      const res = await apiService.registerVerify({
        email: email.trim().toLowerCase(),
        otp: cleanOtp,
      });

      setLoading(false);
      if (res.success && res.user) {
        onSuccess(res.user);
      } else {
        setErrorMessage(
          safeString(res.error) || (isArabic ? 'رمز التحقق غير صحيح، يرجى التأكد من الرمز وإعادة المحاولة' : 'Invalid or expired OTP')
        );
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(safeString(err?.message || err) || (isArabic ? 'حدث خطأ أثناء التحقق' : 'Verification error'));
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || loading) return;
    setErrorMessage(null);
    setLoading(true);

    try {
      const res = await apiService.registerResendOtp(email.trim().toLowerCase());
      setLoading(false);

      if (res.success) {
        setEmailSent(res.emailSent !== false);
        setResendCooldown(60);
        setOtpInput('');
        setSuccessNotice(
          isArabic
            ? 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني بنجاح (يرجى مراجعة الوارد وSpam)'
            : 'New code sent to your email (check Inbox and Spam)'
        );
      } else {
        setErrorMessage(safeString(res.error) || (isArabic ? 'تعذر إعادة إرسال الرمز' : 'Could not resend OTP'));
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(safeString(err?.message || err) || (isArabic ? 'خطأ في إعادة الإرسال' : 'Error resending code'));
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/85 backdrop-blur-md"
    >
      <div className="min-h-full flex items-center justify-center p-4 py-8">
        <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden relative shrink-0">
        {/* Brand Header */}
        <div className="relative p-6 text-center border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/60 dark:bg-[#151A27]/60">
          {/* Top Header Actions: Firebase Web Button & Language */}
          <div className="absolute top-4 left-4 rtl:left-auto rtl:right-4 z-20 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setFbConfig(getActiveFirebaseConfig());
                setIsFirebaseModalOpen(true);
              }}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold border transition-all active:scale-95 cursor-pointer shadow-xs ${
                isFbReady
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/20'
                  : 'bg-white dark:bg-[#1B2232] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-[#232C40]'
              }`}
              title={isArabic ? 'إعدادات مزامنة Firebase Web App' : 'Firebase Web App Settings'}
            >
              <Flame className={`w-3.5 h-3.5 ${isFbReady ? 'text-amber-400 fill-amber-400/20' : 'text-slate-400'}`} />
              <span>{isFbReady ? (isArabic ? 'Firebase متصل ✓' : 'Firebase ✓') : (isArabic ? 'Firebase Web' : 'Firebase')}</span>
            </button>
          </div>

          {/* Language Switch Button */}
          {onLanguageChange && (
            <div className="absolute top-4 right-4 rtl:right-auto rtl:left-4 z-20">
              <button
                type="button"
                onClick={() => onLanguageChange(isArabic ? 'en' : 'ar')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-white dark:bg-[#1B2232] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#232C40] border border-slate-200 dark:border-slate-700 shadow-sm transition-all active:scale-95 cursor-pointer"
                title={isArabic ? 'Switch to English' : 'التحويل للعربية'}
              >
                <Globe className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span>{isArabic ? 'English' : 'عربي'}</span>
              </button>
            </div>
          )}

          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 mx-auto flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 mb-3">
            <Scale className="w-6 h-6 stroke-[2.2]" />
          </div>
          <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            {isArabic ? 'تطبيق فيرشير FairShare' : 'FairShare App'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isArabic ? 'نظام الحسابات المالية والديون الموثقة' : 'Smart Accounts & Verified Debt Ledger'}
          </p>

          {/* Mode Switcher Buttons (only shown when not in OTP verification step) */}
          {authMode !== 'VERIFY_OTP' ? (
            <div className="grid grid-cols-2 p-1 mt-4 bg-slate-200/70 dark:bg-[#1B2232] rounded-2xl text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('LOGIN');
                  setErrorMessage(null);
                  setSuccessNotice(null);
                }}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  authMode === 'LOGIN'
                    ? 'bg-white dark:bg-[#121622] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{isArabic ? 'تسجيل الدخول' : 'Sign In'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('REGISTER');
                  setErrorMessage(null);
                  setSuccessNotice(null);
                }}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  authMode === 'REGISTER'
                    ? 'bg-white dark:bg-[#121622] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{isArabic ? 'حساب جديد' : 'Register'}</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-2 mt-4 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs font-bold">
              <Mail className="w-4 h-4" />
              <span>{isArabic ? 'خطوة التحقق من البريد الإلكتروني' : 'Email Verification Step'}</span>
            </div>
          )}
        </div>

        {/* Form Body */}
        <div className="p-6 space-y-4">
          {errorMessage && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2 animate-in fade-in">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span className="leading-snug">{safeString(errorMessage)}</span>
            </div>
          )}

          {successNotice && (
            <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-start gap-2 animate-in fade-in">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span className="leading-snug">{safeString(successNotice)}</span>
            </div>
          )}

          {authMode === 'LOGIN' && (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'اسم المستخدم أو البريد الإلكتروني' : 'Username or Email'}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    value={identifier}
                    dir="ltr"
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={isArabic ? 'أدخل اسمك أو بريدك...' : 'Enter username or email...'}
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'كلمة المرور' : 'Password'}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    required
                    value={password}
                    dir="ltr"
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2"
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ تسجيل الدخول...' : 'Signing in...'}</span>
                ) : (
                  <>
                    <LogIn className="w-4 h-4" />
                    <span>{isArabic ? 'تسجيل الدخول' : 'Sign In to FairShare'}</span>
                  </>
                )}
              </button>
            </form>
          )}

          {authMode === 'REGISTER' && (
            <form onSubmit={handleStartRegister} className="space-y-3">
              {/* Full Name */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'الاسم المعروض' : 'Display Name'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isArabic ? 'مثال: محمد علي' : 'e.g. Mohammad'}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-semibold"
                />
              </div>

              {/* Username (Unique) */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'اسم المستخدم (فريد بالسيرفر)' : 'Username (Unique)'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                  <input
                    type="text"
                    required
                    value={username}
                    dir="ltr"
                    onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder="user_2026"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      usernameStatus.isTaken === true
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : usernameStatus.isTaken === false
                        ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-emerald-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {usernameStatus.checking && (
                      <RefreshCw className="w-3.5 h-3.5 text-amber-500 animate-spin" />
                    )}
                    {!usernameStatus.checking && usernameStatus.isTaken === true && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                    {!usernameStatus.checking && usernameStatus.isTaken === false && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    )}
                  </div>
                </div>

                {/* Live Username Feedback */}
                {usernameStatus.checking && (
                  <p className="text-[11px] text-amber-500 flex items-center gap-1 mt-1 font-medium">
                    <span>{isArabic ? 'جاري التحقق التلقائي من توفر الاسم بالسيرفر...' : 'Checking username availability...'}</span>
                  </p>
                )}
                {!usernameStatus.checking && usernameStatus.isTaken === true && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(usernameStatus.message)}</span>
                  </p>
                )}
                {!usernameStatus.checking && usernameStatus.isTaken === false && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(usernameStatus.message)}</span>
                  </p>
                )}
                {!usernameStatus.checking && usernameStatus.isTaken === null && usernameStatus.message && (
                  <p className="text-[11px] text-slate-400 mt-1 font-medium">
                    {safeString(usernameStatus.message)}
                  </p>
                )}
              </div>

              {/* Email (Unique) */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'البريد الإلكتروني للتحقق' : 'Email (For Verification)'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                  <input
                    type="email"
                    required
                    value={email}
                    dir="ltr"
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="user@example.com"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      emailStatus.isTaken === true
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : emailStatus.isTaken === false
                        ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-emerald-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {emailStatus.checking && (
                      <RefreshCw className="w-3.5 h-3.5 text-amber-500 animate-spin" />
                    )}
                    {!emailStatus.checking && emailStatus.isTaken === true && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                    {!emailStatus.checking && emailStatus.isTaken === false && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    )}
                  </div>
                </div>

                {/* Live Email Feedback */}
                {emailStatus.checking && (
                  <p className="text-[11px] text-amber-500 flex items-center gap-1 mt-1 font-medium">
                    <span>{isArabic ? 'جاري التحقق التلقائي من البريد بالسيرفر...' : 'Checking email availability...'}</span>
                  </p>
                )}
                {!emailStatus.checking && emailStatus.isTaken === true && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(emailStatus.message)}</span>
                  </p>
                )}
                {!emailStatus.checking && emailStatus.isTaken === false && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(emailStatus.message)}</span>
                  </p>
                )}
                {!emailStatus.checking && emailStatus.isTaken === null && emailStatus.message && (
                  <p className="text-[11px] text-slate-400 mt-1 font-medium">
                    {safeString(emailStatus.message)}
                  </p>
                )}
              </div>

              {/* Password */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'كلمة المرور' : 'Password'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    dir="ltr"
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className={`w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono text-left transition-colors ${
                      password
                        ? isPasswordValid
                          ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                          : 'border-amber-500/80 dark:border-amber-500/70 focus:border-amber-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-emerald-500'
                    }`}
                  />
                </div>

                {/* Password Live Validation Badges */}
                {password.length > 0 && (
                  <div className="p-2.5 rounded-xl bg-slate-100/70 dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800 space-y-1.5 text-[11px] animate-in fade-in duration-150">
                    <div className="flex items-center gap-1.5">
                      {passHasMinLength ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 ml-1 mr-1 shrink-0" />
                      )}
                      <span className={passHasMinLength ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                        {isArabic ? '8 خانات على الأقل' : 'At least 8 characters'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {passHasLetter ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 ml-1 mr-1 shrink-0" />
                      )}
                      <span className={passHasLetter ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                        {isArabic ? 'حرف إنجليزي واحد على الأقل (A-Z)' : 'At least 1 letter (a-z)'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {passHasNumber ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 ml-1 mr-1 shrink-0" />
                      )}
                      <span className={passHasNumber ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                        {isArabic ? 'رقم واحد على الأقل (0-9)' : 'At least 1 number (0-9)'}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Phone & Age in grid */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {isArabic ? 'الهاتف (اختياري)' : 'Phone (opt)'}
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    dir="ltr"
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+961..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {isArabic ? 'العمر (اختياري)' : 'Age (opt)'}
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="120"
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    placeholder="25"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={
                  loading ||
                  !name.trim() ||
                  !validateUsernameFormat(username).valid ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  usernameStatus.isTaken === true ||
                  emailStatus.isTaken === true ||
                  usernameStatus.checking ||
                  emailStatus.checking
                }
                className={`w-full py-3 rounded-2xl font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 ${
                  loading ||
                  !name.trim() ||
                  !validateUsernameFormat(username).valid ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  usernameStatus.isTaken === true ||
                  emailStatus.isTaken === true ||
                  usernameStatus.checking ||
                  emailStatus.checking
                    ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/25 cursor-pointer'
                }`}
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ المعالجة وإرسال الرمز...' : 'Processing...'}</span>
                ) : (
                  <>
                    <Mail className="w-4 h-4" />
                    <span>{isArabic ? 'متابعة وإرسال رمز التحقق للايميل' : 'Continue & Verify Email'}</span>
                  </>
                )}
              </button>
            </form>
          )}

          {authMode === 'VERIFY_OTP' && (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="text-center space-y-1">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {isArabic ? 'أدخل رمز التحقق (OTP) لتفعيل حسابك:' : 'Enter the verification OTP to activate:'}
                </p>
                <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono bg-emerald-500/10 py-1 px-2.5 rounded-lg inline-block">
                  {email}
                </p>
              </div>

              {/* Direct Activation Hint & Auto-Fill if Mail server was slow/bypassed */}
              {directActivationCode && (
                <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-xs flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                      {isArabic ? 'رمز التفعيل المباشر:' : 'Direct Code:'}
                    </span>
                    <span className="font-mono text-base font-extrabold tracking-widest text-emerald-700 dark:text-emerald-300 bg-white dark:bg-slate-900 px-2.5 py-0.5 rounded-lg border border-emerald-500/30">
                      {directActivationCode}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOtpInput(directActivationCode)}
                    className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs transition-all active:scale-95 cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <span>{isArabic ? 'تعبئة الرمز تلقائياً وتفعيل الحساب فوراً' : 'Auto-fill & Activate Now'}</span>
                  </button>
                </div>
              )}

              {/* Email Delivery Hints */}
              {!directActivationCode && (
                <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 text-center leading-relaxed">
                  <p>
                    {isArabic
                      ? '💡 يرجى تفقد صندوق الوارد ومجلد الرسائل غير المرغوب فيها (Spam / Junk) لإحضار رمز التحقق.'
                      : '💡 Please check your Inbox and Spam / Junk folder to get the verification code.'}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="w-full text-center tracking-[8px] font-mono text-lg font-extrabold py-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border-2 border-emerald-500/50 dark:border-emerald-500/40 text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <p className="text-[10px] text-slate-400 text-center">
                  {isArabic ? 'رمز التحقق مكوّن من 6 أرقام وصالح لمدة 15 دقيقة' : '6-digit code valid for 15 minutes'}
                </p>
              </div>

              <button
                type="submit"
                disabled={loading || otpInput.trim().length < 6}
                className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ التحقق وتفعيل الحساب...' : 'Verifying...'}</span>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>{isArabic ? 'تأكيد الرمز وإنشاء الحساب' : 'Verify & Activate Account'}</span>
                  </>
                )}
              </button>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('REGISTER');
                    setErrorMessage(null);
                    setSuccessNotice(null);
                  }}
                  className="text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center gap-1 cursor-pointer font-semibold"
                >
                  <ArrowRight className={`w-3.5 h-3.5 ${isArabic ? '' : 'rotate-180'}`} />
                  <span>{isArabic ? 'تعديل البيانات' : 'Edit details'}</span>
                </button>

                <button
                  type="button"
                  disabled={resendCooldown > 0 || loading}
                  onClick={handleResendOtp}
                  className={`flex items-center gap-1 cursor-pointer font-bold ${
                    resendCooldown > 0
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-emerald-600 dark:text-emerald-400 hover:underline'
                  }`}
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                  <span>
                    {resendCooldown > 0
                      ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} ${resendCooldown}s`
                      : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                  </span>
                </button>
              </div>
            </form>
          )}

          <p className="text-[10px] text-center text-slate-400 dark:text-slate-500 pt-1 leading-relaxed">
            {isArabic
              ? 'ملاحظة الخصوصية: رمز القفل أو النمط يحفظ محلياً على جهازك فقط ولا يرسل للسيرفر أبداً.'
              : 'Privacy Note: Device passcodes and lock patterns stay strictly local on your phone.'}
          </p>
        </div>
      </div>
    </div>

    {/* Firebase Web App Setup Modal */}
    {isFirebaseModalOpen && (
      <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
        <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-3xl bg-[#121622] border border-slate-800 p-6 shadow-2xl text-slate-100 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                <Flame className="w-5 h-5 fill-amber-400/20" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {isArabic ? 'ربط تطبيق فايربيز (Firebase Web App)' : 'Firebase Web App Connection'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  {isArabic ? 'مزامنة السحاب والمصادقة المباشرة للموقع' : 'Direct web authentication & cloud sync'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsFirebaseModalOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3 rounded-2xl bg-slate-900/90 border border-slate-800 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-300">
                {isArabic ? 'حالة الاتصال بفايربيز:' : 'Firebase Status:'}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                isFbReady
                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
              }`}>
                {isFbReady ? (isArabic ? '✓ متصل وجاهز للاستخدام' : '✓ Connected') : (isArabic ? 'غير متصل (يعمل محلياً)' : 'Not Connected')}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              {isArabic
                ? 'تطبيق FairShare هو موقع وتطبيق ويب (Web App) متجاوب، ويدعم الربط المباشر مع Firebase Web App الذي أنشأته في Firebase Console. الصق كود التكوين بالأسفل للحفظ والمزامنة السحابية.'
                : 'FairShare is a responsive Web App. Paste your Firebase Web configuration below to enable direct web cloud sync.'}
            </p>
          </div>

          {fbStatusMessage && (
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>{fbStatusMessage}</span>
            </div>
          )}

          {/* Snippet Quick Paste Box */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-300 flex items-center justify-between">
              <span>{isArabic ? 'لصق سريع لكائن firebaseConfig من الموقع:' : 'Paste firebaseConfig snippet:'}</span>
              <span className="text-[10px] text-slate-500 font-normal">JS / JSON</span>
            </label>
            <textarea
              rows={3}
              value={fbSnippetInput}
              onChange={(e) => setFbSnippetInput(e.target.value)}
              placeholder={`const firebaseConfig = {\n  apiKey: "AIzaSy...",\n  projectId: "your-project-id",\n  ...\n};`}
              className="w-full p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-200 font-mono text-[11px] focus:outline-none focus:border-emerald-500"
            />
            <button
              type="button"
              onClick={handleParseSnippet}
              className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400 hover:text-emerald-300 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Code className="w-3.5 h-3.5" />
              <span>{isArabic ? 'استخراج وتعبئة الحقول تلقائياً' : 'Auto Extract Config'}</span>
            </button>
          </div>

          {/* Individual Fields Form */}
          <form onSubmit={handleSaveFirebaseConfig} className="space-y-2.5 pt-2 border-t border-slate-800">
            <div>
              <label className="text-[11px] font-semibold text-slate-400">apiKey</label>
              <input
                type="text"
                value={fbConfig.apiKey}
                onChange={(e) => setFbConfig({ ...fbConfig, apiKey: e.target.value })}
                placeholder="AIzaSy..."
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-semibold text-slate-400">projectId</label>
                <input
                  type="text"
                  value={fbConfig.projectId}
                  onChange={(e) => setFbConfig({ ...fbConfig, projectId: e.target.value })}
                  placeholder="my-fairshare-app"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-400">authDomain</label>
                <input
                  type="text"
                  value={fbConfig.authDomain}
                  onChange={(e) => setFbConfig({ ...fbConfig, authDomain: e.target.value })}
                  placeholder="project.firebaseapp.com"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-semibold text-slate-400">appId</label>
                <input
                  type="text"
                  value={fbConfig.appId}
                  onChange={(e) => setFbConfig({ ...fbConfig, appId: e.target.value })}
                  placeholder="1:12345:web:..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-400">storageBucket</label>
                <input
                  type="text"
                  value={fbConfig.storageBucket}
                  onChange={(e) => setFbConfig({ ...fbConfig, storageBucket: e.target.value })}
                  placeholder="project.firebasestorage.app"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500 font-mono"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              {isFbReady && (
                <button
                  type="button"
                  onClick={handleClearFirebaseConfig}
                  className="px-3 py-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-bold transition-colors cursor-pointer"
                >
                  {isArabic ? 'إلغاء الربط' : 'Disconnect'}
                </button>
              )}
              <button
                type="submit"
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-md shadow-emerald-600/30 cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                <span>{isArabic ? 'حفظ وتفعيل Firebase Web' : 'Save & Activate'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    )}
  </div>
);
};
