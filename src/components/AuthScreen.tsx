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
import { apiService, AuthUser } from '../services/apiService';
import { Language } from '../utils/translations';
import { safeString } from '../utils/safeString';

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

  // Forgot Password Fields
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotStep, setForgotStep] = useState<'ENTER_EMAIL' | 'ENTER_OTP'>('ENTER_EMAIL');
  const [forgotCooldown, setForgotCooldown] = useState(0);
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
  const [resendCooldown, setResendCooldown] = useState(0);

  // Automatically scroll modal to top when switching auth modes
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [authMode]);

  const usernameSeqRef = useRef<number>(0);
  const emailSeqRef = useRef<number>(0);

  // Live real-time check state for unique username and email
  const [usernameStatus, setUsernameStatus] = useState<{
    checking: boolean;
    isTaken: boolean | null;
    serverVerified: boolean;
    message: string | null;
  }>({ checking: false, isTaken: null, serverVerified: false, message: null });

  const [emailStatus, setEmailStatus] = useState<{
    checking: boolean;
    isTaken: boolean | null;
    serverVerified: boolean;
    message: string | null;
  }>({ checking: false, isTaken: null, serverVerified: false, message: null });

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

  // Real-time debounced check for Username as user types (Ultra-fast 50ms with AbortController)
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const cleanUser = username.trim().toLowerCase().replace(/^@+/, '');
    const currentSeq = ++usernameSeqRef.current;
    const abortController = new AbortController();

    if (!cleanUser) {
      setUsernameStatus({ checking: false, isTaken: null, serverVerified: false, message: null });
      return () => abortController.abort();
    }

    const fmtCheck = validateUsernameFormat(cleanUser);
    if (!fmtCheck.valid) {
      setUsernameStatus({
        checking: false,
        isTaken: true,
        serverVerified: false,
        message: fmtCheck.message,
      });
      return () => abortController.abort();
    }

    // Immediate local cache check (0ms)
    try {
      const localUsers = JSON.parse(localStorage.getItem('fairshare_registered_users_registry_v2') || '{}');
      const isLocalTaken = Object.values(localUsers).some((r: any) => {
        const u = r?.user;
        const uName = (u?.username || '').toLowerCase().replace(/^@+/, '');
        const uDisp = (u?.name || '').toLowerCase();
        const uMail = (u?.email || '').toLowerCase();
        return uName === cleanUser || uDisp === cleanUser || uMail === cleanUser;
      });
      if (isLocalTaken) {
        setUsernameStatus({
          checking: false,
          isTaken: true,
          serverVerified: true,
          message: isArabic
            ? 'اسم المستخدم هذا مسجل مسبقاً، يرجى اختيار اسم آخر'
            : 'This username is already taken',
        });
        return () => abortController.abort();
      }
    } catch {}

    setUsernameStatus({ checking: true, isTaken: null, serverVerified: false, message: null });
    const timer = setTimeout(async () => {
      try {
        const res = await apiService.checkAvailability({ username: cleanUser }, abortController.signal);
        if (usernameSeqRef.current !== currentSeq) return;

        if (res.usernameTaken) {
          setUsernameStatus({
            checking: false,
            isTaken: true,
            serverVerified: true,
            message: isArabic
              ? 'اسم المستخدم هذا مسجل مسبقاً بالسيرفر، يرجى اختيار اسم آخر'
              : 'This username is already taken on server',
          });
        } else if (res.serverVerified) {
          setUsernameStatus({
            checking: false,
            isTaken: false,
            serverVerified: true,
            message: isArabic ? 'اسم المستخدم متاح للاستخدام ✓' : 'Username is available ✓',
          });
        } else {
          setUsernameStatus({
            checking: false,
            isTaken: true,
            serverVerified: false,
            message: isArabic ? 'تعذر التأكد من السيرفر، يرجى التحقق من الاتصال' : 'Could not verify availability',
          });
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || usernameSeqRef.current !== currentSeq) return;
        setUsernameStatus({
          checking: false,
          isTaken: true,
          serverVerified: false,
          message: isArabic ? 'خطأ في الاتصال بالسيرفر' : 'Network error verifying username',
        });
      }
    }, 50);

    return () => {
      clearTimeout(timer);
      abortController.abort();
    };
  }, [username, authMode, isArabic]);

  // Real-time debounced check for Email as user types (Ultra-fast 50ms with AbortController)
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const cleanMail = email.trim().toLowerCase();
    const currentSeq = ++emailSeqRef.current;
    const abortController = new AbortController();

    if (!cleanMail) {
      setEmailStatus({ checking: false, isTaken: null, serverVerified: false, message: null });
      return () => abortController.abort();
    }

    if (!isValidEmailFormat(cleanMail)) {
      setEmailStatus({
        checking: false,
        isTaken: true,
        serverVerified: false,
        message: isArabic ? 'صيغة البريد غير صحيحة، مثال: name@example.com' : 'Invalid email format (e.g. name@example.com)',
      });
      return () => abortController.abort();
    }

    // Immediate local cache check (0ms)
    try {
      const localUsers = JSON.parse(localStorage.getItem('fairshare_registered_users_registry_v2') || '{}');
      const isLocalTaken = Object.values(localUsers).some((r: any) => {
        const u = r?.user;
        const uMail = (u?.email || '').toLowerCase();
        const uName = (u?.username || '').toLowerCase().replace(/^@+/, '');
        return uMail === cleanMail || uName === cleanMail;
      });
      if (isLocalTaken) {
        setEmailStatus({
          checking: false,
          isTaken: true,
          serverVerified: true,
          message: isArabic
            ? 'البريد الإلكتروني هذا مسجل مسبقاً، يرجى تسجيل الدخول أو استخدام بريد آخر'
            : 'This email is already registered',
        });
        return () => abortController.abort();
      }
    } catch {}

    setEmailStatus({ checking: true, isTaken: null, serverVerified: false, message: null });
    const timer = setTimeout(async () => {
      try {
        const res = await apiService.checkAvailability({ email: cleanMail }, abortController.signal);
        if (emailSeqRef.current !== currentSeq) return;

        if (res.emailTaken) {
          setEmailStatus({
            checking: false,
            isTaken: true,
            serverVerified: true,
            message: isArabic
              ? 'البريد الإلكتروني هذا مسجل مسبقاً بالسيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر'
              : 'This email is already registered on server',
          });
        } else if (res.serverVerified) {
          setEmailStatus({
            checking: false,
            isTaken: false,
            serverVerified: true,
            message: isArabic ? 'البريد الإلكتروني صالح ومتاح للتسجيل ✓' : 'Email is valid & available ✓',
          });
        } else {
          setEmailStatus({
            checking: false,
            isTaken: true,
            serverVerified: false,
            message: isArabic ? 'تعذر التأكد من السيرفر، يرجى التحقق من الاتصال' : 'Could not verify email with server',
          });
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || emailSeqRef.current !== currentSeq) return;
        setEmailStatus({
          checking: false,
          isTaken: true,
          serverVerified: false,
          message: isArabic ? 'خطأ في الاتصال بالسيرفر' : 'Network error verifying email',
        });
      }
    }, 50);

    return () => {
      clearTimeout(timer);
      abortController.abort();
    };
  }, [email, authMode, isArabic]);

  // Timer for resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const interval = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [resendCooldown]);

  // Timer for forgot password resend cooldown
  useEffect(() => {
    if (forgotCooldown <= 0) return;
    const interval = setInterval(() => {
      setForgotCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [forgotCooldown]);

  const handleSendForgotOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanId = forgotIdentifier.trim();
    if (!cleanId) {
      setErrorMessage(isArabic ? 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني' : 'Enter username or email');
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
        setForgotCooldown(60);
        setSuccessNotice(
          isArabic
            ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح (تفقد الوارد وSpam)'
            : 'Verification code sent to your registered email (check Inbox & Spam)'
        );
      } else {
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
          safeString(res.error) || (isArabic ? 'بيانات الدخول غير صحيحة' : 'Invalid login credentials')
        );
      }
    } catch (err: any) {
      clearTimeout(safetyTimer);
      setLoading(false);
      setErrorMessage(
        safeString(err?.message) || (isArabic ? 'حدث خطأ أثناء محاولة تسجيل الدخول' : 'An error occurred during login')
      );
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

    if (
      usernameStatus.isTaken !== false ||
      !usernameStatus.serverVerified ||
      emailStatus.isTaken !== false ||
      !emailStatus.serverVerified
    ) {
      setErrorMessage(
        isArabic
          ? 'يرجى التأكد من توفر اسم المستخدم والبريد الإلكتروني في السيرفر قبل المتابعة'
          : 'Please verify that username and email are available on the server before proceeding'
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
        const rawErr = safeString(res.error) || '';
        if (rawErr.includes('البريد') || rawErr.toLowerCase().includes('email') || rawErr.toLowerCase().includes('gmail')) {
          setEmailStatus({
            checking: false,
            isTaken: true,
            serverVerified: true,
            message: isArabic
              ? 'البريد الإلكتروني هذا مسجل مسبقاً بالسيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر'
              : 'This email is already registered, please sign in',
          });
          setErrorMessage(rawErr);
        } else if (rawErr.includes('المستخدم') || rawErr.includes('الاسم') || rawErr.toLowerCase().includes('username')) {
          setUsernameStatus({
            checking: false,
            isTaken: true,
            serverVerified: true,
            message: isArabic
              ? 'اسم المستخدم هذا مسجل مسبقاً بالسيرفر، يرجى اختيار اسم آخر'
              : 'This username is already taken',
          });
          setErrorMessage(rawErr);
        } else {
          setErrorMessage(
            rawErr ||
              (isArabic
                ? 'تعذر بدء عملية التسجيل، يرجى التحقق من صحة البيانات أو المحاولة لاحقاً'
                : 'Could not initiate registration')
          );
        }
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
                    onChange={(e) => {
                      const val = e.target.value.toLowerCase().replace(/[^a-z0-9._]/g, '');
                      setUsername(val);
                    }}
                    placeholder="user_2026"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      usernameStatus.isTaken === true
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : usernameStatus.isTaken === false && usernameStatus.serverVerified
                        ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                        : usernameStatus.checking
                        ? 'border-amber-500/60 dark:border-amber-500/60 focus:border-amber-500'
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
                    {!usernameStatus.checking && usernameStatus.isTaken === false && usernameStatus.serverVerified && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    )}
                  </div>
                </div>

                {/* Live Username Feedback */}
                {usernameStatus.checking && (
                  <p className="text-[11px] text-amber-500 flex items-center gap-1 mt-1 font-medium">
                    <span>{isArabic ? 'جاري التحقق الفوري من توفر الاسم بالسيرفر...' : 'Checking username availability...'}</span>
                  </p>
                )}
                {!usernameStatus.checking && usernameStatus.isTaken === true && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(usernameStatus.message)}</span>
                  </p>
                )}
                {!usernameStatus.checking && usernameStatus.isTaken === false && usernameStatus.serverVerified && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(usernameStatus.message)}</span>
                  </p>
                )}
                {!usernameStatus.checking && (!usernameStatus.serverVerified || usernameStatus.isTaken === null) && usernameStatus.message && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1 font-medium">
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
                    onChange={(e) => {
                      const val = e.target.value;
                      setEmail(val);
                    }}
                    placeholder="user@example.com"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-colors text-left ${
                      emailStatus.isTaken === true
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : emailStatus.isTaken === false && emailStatus.serverVerified
                        ? 'border-emerald-500 dark:border-emerald-500 focus:border-emerald-500'
                        : emailStatus.checking
                        ? 'border-amber-500/60 dark:border-amber-500/60 focus:border-amber-500'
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
                    {!emailStatus.checking && emailStatus.isTaken === false && emailStatus.serverVerified && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    )}
                  </div>
                </div>

                {/* Live Email Feedback */}
                {emailStatus.checking && (
                  <p className="text-[11px] text-amber-500 flex items-center gap-1 mt-1 font-medium">
                    <span>{isArabic ? 'جاري التحقق الفوري من البريد بالسيرفر...' : 'Checking email availability...'}</span>
                  </p>
                )}
                {!emailStatus.checking && emailStatus.isTaken === true && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(emailStatus.message)}</span>
                  </p>
                )}
                {!emailStatus.checking && emailStatus.isTaken === false && emailStatus.serverVerified && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <span>{safeString(emailStatus.message)}</span>
                  </p>
                )}
                {!emailStatus.checking && (!emailStatus.serverVerified || emailStatus.isTaken === null) && emailStatus.message && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1 font-medium">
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
                  !validateUsernameFormat(username).valid ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  usernameStatus.checking ||
                  emailStatus.checking ||
                  !usernameStatus.serverVerified ||
                  !emailStatus.serverVerified ||
                  usernameStatus.isTaken !== false ||
                  emailStatus.isTaken !== false
                }
                className={`w-full py-3 rounded-2xl font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 ${
                  loading ||
                  !name.trim() ||
                  name.trim().length < 2 ||
                  !validateUsernameFormat(username).valid ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  usernameStatus.checking ||
                  emailStatus.checking ||
                  !usernameStatus.serverVerified ||
                  !emailStatus.serverVerified ||
                  usernameStatus.isTaken !== false ||
                  emailStatus.isTaken !== false
                    ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none pointer-events-none'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/25 cursor-pointer'
                }`}
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ إنشاء الحساب والدخول...' : 'Creating account...'}</span>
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
                <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono bg-emerald-500/10 py-1 px-2.5 rounded-lg inline-block">
                  {email}
                </p>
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
