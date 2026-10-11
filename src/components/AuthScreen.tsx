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
  Eye,
  EyeOff,
} from 'lucide-react';
import { apiService, AuthUser, findLocalRegisteredUser, getRegisteredUsersList } from '../services/apiService';
import { areEmailsEqual } from '../utils/canonicalEmail';
import { Language, translateServerMessage } from '../utils/translations';
import { safeString } from '../utils/safeString';
import { CooldownStorage } from '../utils/cooldown';

interface AuthScreenProps {
  onSuccess: (user: AuthUser) => void;
  lang: Language;
  onLanguageChange?: (lang: Language) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onSuccess, lang, onLanguageChange }) => {
  const isArabic = lang === 'ar';
  const containerRef = useRef<HTMLDivElement>(null);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER' | 'VERIFY_OTP' | 'FORGOT_PASSWORD'>('LOGIN');

  // Form Fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [showRegisterPassword, setShowRegisterPassword] = useState(false);

  // Persistent Cooldown Helpers
  const getRegVerifyCd = (targetEmail?: string) => {
    const e = (targetEmail || email).trim().toLowerCase();
    if (!e) return 0;
    return CooldownStorage.get('email_verify_' + e);
  };

  const getForgotCd = (targetId?: string) => {
    const id = (targetId || forgotIdentifier).trim().toLowerCase().replace(/^@+/, '');
    if (!id) return 0;
    return CooldownStorage.get('password_reset_' + id);
  };

  // Forgot Password Fields
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotStep, setForgotStep] = useState<'ENTER_EMAIL' | 'ENTER_OTP'>('ENTER_EMAIL');
  const [forgotCooldown, setForgotCooldown] = useState(() => getForgotCd());
  const [showForgotNewPassword, setShowForgotNewPassword] = useState(false);
  const [showForgotConfirmPassword, setShowForgotConfirmPassword] = useState(false);

  // Register Fields
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [age, setAge] = useState('');

  // Verification OTP Fields
  const [otpInput, setOtpInput] = useState('');
  const [emailSent, setEmailSent] = useState<boolean | null>(null);
  const [resendCooldown, setResendCooldown] = useState(() => getRegVerifyCd());

  // Automatically scroll modal to top when switching auth modes
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [authMode]);

  // Field errors for registration validation (set only upon submit)
  const [registerFieldErrors, setRegisterFieldErrors] = useState<{
    username?: string;
    email?: string;
  }>({});

  // Live debounced server availability check for username during typing
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const cleanUser = username.trim().toLowerCase().replace(/^@+/, '');
    if (!cleanUser || cleanUser.length < 3) return;

    const timer = setTimeout(async () => {
      try {
        const avail = await apiService.checkAvailability({ username: cleanUser });
        if (avail.usernameTaken) {
          const userMsg = isArabic
            ? 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم آخر'
            : 'This username is already taken on the server, please choose another username';
          setRegisterFieldErrors((prev) => ({ ...prev, username: userMsg }));
        } else {
          setRegisterFieldErrors((prev) => {
            if (prev.username && (prev.username.includes('مسجل') || prev.username.includes('taken'))) {
              const { username: _, ...rest } = prev;
              return rest;
            }
            return prev;
          });
        }
      } catch {}
    }, 400);

    return () => clearTimeout(timer);
  }, [username, authMode, isArabic]);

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


  // Timer for resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => {
      setResendCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && email) {
          CooldownStorage.clear('email_verify_' + email.trim().toLowerCase());
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [resendCooldown, email]);

  // Timer for forgot password resend cooldown
  useEffect(() => {
    if (forgotCooldown <= 0) return;
    const interval = setInterval(() => {
      setForgotCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && forgotIdentifier) {
          CooldownStorage.clear('password_reset_' + forgotIdentifier.trim().toLowerCase().replace(/^@+/, ''));
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [forgotCooldown, forgotIdentifier]);

  const handleSendForgotOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanId = forgotIdentifier.trim().toLowerCase().replace(/^@+/, '');
    if (!cleanId) {
      setErrorMessage(isArabic ? 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني' : 'Enter username or email');
      return;
    }

    if (forgotCooldown > 0 || getForgotCd(cleanId) > 0) {
      const wait = Math.max(forgotCooldown, getForgotCd(cleanId));
      setErrorMessage(
        isArabic
          ? `يرجى الانتظار ${wait} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${wait}s before requesting a new code`
      );
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const res = await apiService.sendPasswordResetOtp({
        email: cleanId.includes('@') ? cleanId : undefined,
        username: !cleanId.includes('@') ? cleanId : undefined,
      });
      setLoading(false);
      if (res.success) {
        setForgotStep('ENTER_OTP');
        CooldownStorage.set('password_reset_' + cleanId, 60);
        setForgotCooldown(60);
        setSuccessNotice(
          isArabic
            ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح (تفقد الوارد وSpam)'
            : 'Verification code sent to your registered email (check Inbox & Spam)'
        );
      } else {
        if ((res as any).remainingSeconds) {
          const rem = Number((res as any).remainingSeconds);
          CooldownStorage.set('password_reset_' + cleanId, rem);
          setForgotCooldown(rem);
        }
        setErrorMessage(safeString(res.error) || (isArabic ? 'تعذر إرسال رمز التحقق' : 'Failed to send OTP'));
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(safeString(err?.message) || (isArabic ? 'حدث خطأ أثناء إرسال الرمز' : 'Error sending OTP'));
    }
  };

  const handleConfirmForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessNotice(null);

    const cleanOtp = forgotOtp.trim();
    const cleanNew = forgotNewPassword.trim();
    const cleanConfirm = forgotConfirmPassword.trim();
    const cleanId = forgotIdentifier.trim();

    if (!cleanOtp || !cleanNew || !cleanConfirm) {
      setErrorMessage(isArabic ? 'يرجى إدخال رمز التحقق وكلمة المرور الجديدة وتأكيدها' : 'Fill all fields');
      return;
    }

    if (cleanNew !== cleanConfirm) {
      setErrorMessage(isArabic ? 'كلمتا المرور الجديدة والتأكيد غير متطابقتين' : 'Passwords do not match');
      return;
    }

    if (cleanNew.length < 6) {
      setErrorMessage(isArabic ? 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل' : 'Password must be 6+ characters');
      return;
    }

    try {
      setLoading(true);
      const res = await apiService.resetPasswordWithOtp({
        email: cleanId.includes('@') ? cleanId : undefined,
        username: !cleanId.includes('@') ? cleanId : undefined,
        otp: cleanOtp,
        newPassword: cleanNew,
        confirmPassword: cleanConfirm,
      });

      if (res.success) {
        // Direct login with new password
        const loginRes = await apiService.login({
          identifier: cleanId,
          password: cleanNew,
        });
        setLoading(false);
        if (loginRes.success && loginRes.user) {
          onSuccess(loginRes.user);
        } else {
          setAuthMode('LOGIN');
          setIdentifier(cleanId);
          setPassword(cleanNew);
          setSuccessNotice(isArabic ? 'تم تغيير كلمة المرور بنجاح ✓ يمكنك الآن تسجيل الدخول' : 'Password reset successfully! Please sign in.');
        }
      } else {
        setLoading(false);
        setErrorMessage(safeString(res.error) || (isArabic ? 'رمز التحقق غير صحيح أو انتهت صلاحيته' : 'Invalid OTP code'));
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(safeString(err?.message) || (isArabic ? 'حدث خطأ أثناء تغيير كلمة المرور' : 'Error resetting password'));
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage(null);
    setLoading(true);

    const safetyTimer = setTimeout(() => {
      setLoading(false);
      setErrorMessage(
        isArabic
          ? 'استغرق تسجيل الدخول وقتاً أطول من المعتاد. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.'
          : 'Login request timed out. Please check your network and try again.'
      );
    }, 8000);

    try {
      const res = await apiService.login({
        identifier: identifier.trim(),
        password,
      });
      clearTimeout(safetyTimer);
      setLoading(false);

      if (res.success && res.user) {
        onSuccess(res.user);
      } else {
        setErrorMessage(
          translateServerMessage(res.error, lang) || (isArabic ? 'بيانات الدخول غير صحيحة' : 'Invalid login credentials')
        );
      }
    } catch (err: any) {
      clearTimeout(safetyTimer);
      setLoading(false);
      setErrorMessage(
        translateServerMessage(err?.message, lang) || (isArabic ? 'حدث خطأ أثناء محاولة تسجيل الدخول' : 'An error occurred during login')
      );
    }
  };

  const handleStartRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage(null);
    setRegisterFieldErrors({});

    if (!name.trim()) {
      setErrorMessage(isArabic ? 'يرجى كتابة الاسم الكامل' : 'Please enter your full name');
      return;
    }

    const cleanUser = username.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = email.trim().toLowerCase();

    const userCheck = validateUsernameFormat(cleanUser);
    if (!userCheck.valid) {
      const msg = userCheck.message || (isArabic ? 'اسم المستخدم غير صالح' : 'Invalid username');
      setRegisterFieldErrors({ username: msg });
      setErrorMessage(msg);
      return;
    }

    if (!isValidEmailFormat(cleanEmail)) {
      const msg = isArabic ? 'يرجى كتابة بريد إلكتروني صالح (مثال: name@example.com)' : 'Please enter a valid email (e.g. name@example.com)';
      setRegisterFieldErrors({ email: msg });
      setErrorMessage(msg);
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

      // Check against local known users first
      const allReg = getRegisteredUsersList();
      const localUserMatch = allReg.find((r) => r?.user?.username && r.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser);
      const localEmailMatch = allReg.find((r) => r?.user?.email && areEmailsEqual(r.user.email, cleanEmail));
      if (localUserMatch || localEmailMatch) {
        setLoading(false);
        const existsMsg = isArabic
          ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'
          : 'Account already exists. Please login instead.';
        if (localUserMatch) {
          setRegisterFieldErrors((prev) => ({ ...prev, username: existsMsg }));
        }
        if (localEmailMatch) {
          setRegisterFieldErrors((prev) => ({ ...prev, email: existsMsg }));
        }
        setErrorMessage(existsMsg);
        if (containerRef.current) containerRef.current.scrollTop = 0;
        return;
      }

      // On-click server verification for username and email
      const availCheck = await apiService.checkAvailability({
        username: cleanUser,
        email: cleanEmail,
      });

      if (availCheck.usernameTaken || availCheck.emailTaken) {
        setLoading(false);
        const existsMsg = isArabic
          ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'
          : 'Account already exists. Please login instead.';
        if (availCheck.usernameTaken) {
          setRegisterFieldErrors((prev) => ({ ...prev, username: existsMsg }));
        }
        if (availCheck.emailTaken) {
          setRegisterFieldErrors((prev) => ({ ...prev, email: existsMsg }));
        }
        setErrorMessage(existsMsg);
        if (containerRef.current) containerRef.current.scrollTop = 0;
        return;
      }

      const activeRegCd = getRegVerifyCd(cleanEmail);
      if (activeRegCd > 0) {
        setLoading(false);
        setAuthMode('VERIFY_OTP');
        setResendCooldown(activeRegCd);
        setSuccessNotice(
          isArabic
            ? `رمز التحقق مرسل بالفعل لبريدك (${cleanEmail}). يرجى إدخال الرمز أو الانتظار ${activeRegCd} ثانية لإعادة الإرسال.`
            : `Verification code already active for (${cleanEmail}). Please enter code or wait ${activeRegCd}s.`
        );
        if (containerRef.current) containerRef.current.scrollTop = 0;
        return;
      }

      const res = await apiService.registerInit({
        username: cleanUser,
        email: cleanEmail,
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
        CooldownStorage.set('email_verify_' + cleanEmail, 60);
        setResendCooldown(60);
        setOtpInput('');
        setSuccessNotice(
          res.message ||
            (isArabic
              ? `تم إرسال رمز التحقق إلى بريدك الإلكتروني (${cleanEmail}). يرجى مراجعة صندوق الوارد ومجلد الرسائل غير المرغوب فيها (Spam) وإدخال الرمز المكون من 6 أرقام.`
              : `Verification code sent to your email (${cleanEmail}). Please check your Inbox and Spam folder and enter the 6-digit code.`)
        );
        if (containerRef.current) {
          containerRef.current.scrollTop = 0;
        }
      } else {
        if ((res as any).remainingSeconds) {
          const rem = Number((res as any).remainingSeconds);
          CooldownStorage.set('email_verify_' + cleanEmail, rem);
          setResendCooldown(rem);
        }
        const originalErr = (res.error || '').toLowerCase();
        const existsConflict =
          originalErr.includes('already exists') ||
          originalErr.includes('مسجل') ||
          originalErr.includes('موجود');
        const rawErr = existsConflict
          ? (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.')
          : (translateServerMessage(res.error, lang) || (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.'));
        if (originalErr.includes('البريد') || originalErr.includes('email') || originalErr.includes('gmail')) {
          setRegisterFieldErrors({ email: rawErr });
        } else if (originalErr.includes('المستخدم') || originalErr.includes('الاسم') || originalErr.includes('username')) {
          setRegisterFieldErrors({ username: rawErr });
        }
        setErrorMessage(
          rawErr ||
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
      setErrorMessage(translateServerMessage(err?.message || err, lang) || (isArabic ? 'حدث خطأ غير متوقع أثناء معالجة الطلب' : 'Unexpected error during registration'));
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
          translateServerMessage(res.error, lang) || (isArabic ? 'رمز التحقق غير صحيح، يرجى التأكد من الرمز وإعادة المحاولة' : 'Invalid or expired OTP')
        );
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMessage(translateServerMessage(err?.message || err, lang) || (isArabic ? 'حدث خطأ أثناء التحقق' : 'Verification error'));
    }
  };

  const handleResendOtp = async () => {
    const cleanE = email.trim().toLowerCase();
    const curCd = Math.max(resendCooldown, getRegVerifyCd(cleanE));
    if (curCd > 0 || loading) {
      if (curCd > 0) setResendCooldown(curCd);
      return;
    }
    setErrorMessage(null);
    setLoading(true);

    try {
      const res = await apiService.registerResendOtp(cleanE);
      setLoading(false);

      if (res.success) {
        setEmailSent(res.emailSent !== false);
        CooldownStorage.set('email_verify_' + cleanE, 60);
        setResendCooldown(60);
        setOtpInput('');
        setSuccessNotice(
          isArabic
            ? 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني بنجاح (يرجى مراجعة الوارد وSpam)'
            : 'New code sent to your email (check Inbox and Spam)'
        );
      } else {
        if ((res as any).remainingSeconds) {
          const rem = Number((res as any).remainingSeconds);
          CooldownStorage.set('email_verify_' + cleanE, rem);
          setResendCooldown(rem);
        }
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
                    type={showLoginPassword ? 'text' : 'password'}
                    required
                    value={password}
                    dir="ltr"
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    tabIndex={-1}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1 transition-colors"
                    title={showLoginPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                  >
                    {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('FORGOT_PASSWORD');
                      setForgotStep('ENTER_EMAIL');
                      if (identifier) setForgotIdentifier(identifier);
                      setErrorMessage(null);
                      setSuccessNotice(null);
                    }}
                    className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {isArabic ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                  </button>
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

          {authMode === 'FORGOT_PASSWORD' && (
            <div className="space-y-4 animate-in fade-in">
              <div className="text-center space-y-1">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 mx-auto flex items-center justify-center mb-1">
                  <KeyRound className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isArabic ? 'استعادة كلمة المرور' : 'Reset Password'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {forgotStep === 'ENTER_EMAIL'
                    ? (isArabic ? 'أدخل اسم المستخدم أو البريد الإلكتروني لاستلام رمز التحقق (OTP):' : 'Enter username or email to receive reset code:')
                    : (isArabic ? 'أدخل رمز التحقق المرسل لبريدك مع كلمة المرور الجديدة:' : 'Enter code sent to your email and your new password:')}
                </p>
              </div>

              {forgotStep === 'ENTER_EMAIL' ? (
                <form onSubmit={handleSendForgotOtp} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'اسم المستخدم أو البريد الإلكتروني' : 'Username or Email'}
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        required
                        value={forgotIdentifier}
                        dir="ltr"
                        onChange={(e) => setForgotIdentifier(e.target.value)}
                        placeholder={isArabic ? 'user_2026 أو user@example.com' : 'username or email'}
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || forgotCooldown > 0 || !forgotIdentifier.trim()}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2"
                  >
                    <Mail className="w-4 h-4" />
                    <span>
                      {loading
                        ? (isArabic ? 'جارٍ الإرسال...' : 'Sending...')
                        : forgotCooldown > 0
                        ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (00:${forgotCooldown < 10 ? '0' : ''}${forgotCooldown})`
                        : (isArabic ? 'إرسال رمز التحقق للايميل' : 'Send Reset Code to Email')}
                    </span>
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode('LOGIN');
                        setErrorMessage(null);
                        setSuccessNotice(null);
                      }}
                      className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-semibold cursor-pointer"
                    >
                      {isArabic ? '← العودة لتسجيل الدخول' : '← Back to Sign In'}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleConfirmForgotReset} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'رمز التحقق (6 أرقام)' : '6-digit OTP Code'}
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={forgotOtp}
                        onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                        placeholder="••••••"
                        className="w-full text-center tracking-[8px] font-mono text-lg font-extrabold py-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border-2 border-emerald-500/50 dark:border-emerald-500/40 text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'كلمة المرور الجديدة (6 أحرف على الأقل)' : 'New Password (6+ chars)'}
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showForgotNewPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={forgotNewPassword}
                        dir="ltr"
                        onChange={(e) => setForgotNewPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                      />
                      <button
                        type="button"
                        onClick={() => setShowForgotNewPassword(!showForgotNewPassword)}
                        tabIndex={-1}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                      >
                        {showForgotNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showForgotConfirmPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={forgotConfirmPassword}
                        dir="ltr"
                        onChange={(e) => setForgotConfirmPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                      />
                      <button
                        type="button"
                        onClick={() => setShowForgotConfirmPassword(!showForgotConfirmPassword)}
                        tabIndex={-1}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                      >
                        {showForgotConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || forgotOtp.trim().length < 6 || !forgotNewPassword || !forgotConfirmPassword}
                    className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2"
                  >
                    {loading ? (
                      <span>{isArabic ? 'جارٍ تغيير كلمة المرور...' : 'Resetting...'}</span>
                    ) : (
                      <>
                        <KeyRound className="w-4 h-4" />
                        <span>{isArabic ? 'تعيين كلمة المرور والدخول' : 'Set New Password & Sign In'}</span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setForgotStep('ENTER_EMAIL');
                        setErrorMessage(null);
                        setSuccessNotice(null);
                      }}
                      className="text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center gap-1 cursor-pointer font-semibold"
                    >
                      <ArrowRight className={`w-3.5 h-3.5 ${isArabic ? '' : 'rotate-180'}`} />
                      <span>{isArabic ? 'تعديل المعرف' : 'Change identifier'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={forgotCooldown > 0 || loading}
                      onClick={() => handleSendForgotOtp()}
                      className={`flex items-center gap-1 cursor-pointer font-bold ${
                        forgotCooldown > 0
                          ? 'text-slate-400 cursor-not-allowed'
                          : 'text-emerald-600 dark:text-emerald-400 hover:underline'
                      }`}
                    >
                      <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                      <span>
                        {forgotCooldown > 0
                          ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (00:${forgotCooldown < 10 ? '0' : ''}${forgotCooldown})`
                          : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                      </span>
                    </button>
                  </div>
                </form>
              )}
            </div>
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
                    onChange={(e) => {
                      const val = e.target.value.toLowerCase().replace(/[^a-z0-9._]/g, '');
                      setUsername(val);
                      if (registerFieldErrors.username) {
                        setRegisterFieldErrors((prev) => ({ ...prev, username: undefined }));
                      }
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="user_2026"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      registerFieldErrors.username
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-indigo-500 dark:focus:border-indigo-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {registerFieldErrors.username && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                  </div>
                </div>

                {registerFieldErrors.username && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{registerFieldErrors.username}</span>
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
                    onChange={(e) => {
                      const val = e.target.value;
                      setEmail(val);
                      if (registerFieldErrors.email) {
                        setRegisterFieldErrors((prev) => ({ ...prev, email: undefined }));
                      }
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="user@example.com"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      registerFieldErrors.email
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-indigo-500 dark:focus:border-indigo-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {registerFieldErrors.email && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                  </div>
                </div>

                {registerFieldErrors.email && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{registerFieldErrors.email}</span>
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
                    type={showRegisterPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={password}
                    dir="ltr"
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono text-left transition-colors ${
                      password
                        ? isPasswordValid
                          ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                          : 'border-amber-500/80 dark:border-amber-500/70 focus:border-amber-500'
                        : 'border-slate-200 dark:border-slate-800 focus:border-emerald-500'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowRegisterPassword((prev) => !prev)}
                    tabIndex={-1}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1 transition-colors"
                    title={showRegisterPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                  >
                    {showRegisterPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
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
                  name.trim().length < 2 ||
                  !username.trim() ||
                  username.trim().length < 3 ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid
                }
                className={`w-full py-3 rounded-2xl font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 ${
                  loading ||
                  !name.trim() ||
                  name.trim().length < 2 ||
                  !username.trim() ||
                  username.trim().length < 3 ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid
                    ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none pointer-events-none'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/25 cursor-pointer'
                }`}
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ التحقق وإنشاء الحساب...' : 'Checking & Creating account...'}</span>
                ) : (
                  <>
                    <UserPlus className="w-4 h-4" />
                    <span>{isArabic ? 'إنشاء الحساب والدخول مباشرة' : 'Create Account & Enter'}</span>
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
                <div className="flex items-center justify-center gap-2">
                  <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono bg-emerald-500/10 py-1 px-2.5 rounded-lg inline-block">
                    {email}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('REGISTER');
                      setErrorMessage(null);
                      setSuccessNotice(null);
                    }}
                    className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {isArabic ? '(تصحيح الإيميل؟)' : '(Wrong email?)'}
                  </button>
                </div>
              </div>

              {/* Email Delivery Hints */}
              <div className="p-3 rounded-2xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 text-[12px] text-slate-600 dark:text-slate-300 text-center leading-relaxed">
                <p>
                  {isArabic
                    ? '💡 يرجى مراجعة صندوق الوارد في بريدك الإلكتروني ومجلد الرسائل غير المرغوب فيها (Spam / Junk) للحصول على رمز التحقق المكون من 6 أرقام.'
                    : '💡 Please check your email inbox and Spam / Junk folder for the 6-digit verification code.'}
                </p>
              </div>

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
  </div>
);
};
