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
  Check,
  X,
  Loader2,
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
import { Language, translateServerMessage } from '../utils/translations';
import { safeString } from '../utils/safeString';
import { CooldownStorage } from '../utils/cooldown';
import { AntiBotChallenge } from './AntiBotChallenge';
import { UserAccount } from '../types';

interface AuthScreenProps {
  onSuccess: (user: AuthUser, isNewRegistration?: boolean) => void;
  lang: Language;
  onLanguageChange?: (lang: Language) => void;
  initialMode?: 'LOGIN' | 'REGISTER' | 'VERIFY_OTP' | 'FORGOT_PASSWORD';
  onClose?: () => void;
  isModal?: boolean;
  savedAccounts?: UserAccount[];
  onSwitchToSavedAccount?: (id: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onSuccess,
  lang,
  onLanguageChange,
  initialMode,
  onClose,
  isModal = false,
  savedAccounts = [],
  onSwitchToSavedAccount,
}) => {
  const isArabic = lang === 'ar';
  const containerRef = useRef<HTMLDivElement>(null);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER' | 'VERIFY_OTP' | 'FORGOT_PASSWORD'>(initialMode || 'LOGIN');
  const [faxNumber, setFaxNumber] = useState('');

  useEffect(() => {
    if (initialMode) {
      setAuthMode(initialMode);
    }
  }, [initialMode]);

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

  // Live Server Username Availability State
  const [usernameCheckStatus, setUsernameCheckStatus] = useState<'IDLE' | 'CHECKING' | 'AVAILABLE' | 'TAKEN'>('IDLE');
  const [usernameCheckMsg, setUsernameCheckMsg] = useState<string | null>(null);
  const usernameDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // Live Server Email Availability State
  const [emailCheckStatus, setEmailCheckStatus] = useState<'IDLE' | 'CHECKING' | 'AVAILABLE' | 'TAKEN'>('IDLE');
  const [emailCheckMsg, setEmailCheckMsg] = useState<string | null>(null);
  const emailDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // 1-second debounce live server verification for username
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const clean = username.trim().toLowerCase().replace(/^@+/, '');

    if (usernameDebounceRef.current) {
      clearTimeout(usernameDebounceRef.current);
    }

    if (!clean) {
      setUsernameCheckStatus('IDLE');
      setUsernameCheckMsg(null);
      return;
    }

    if (clean.length < 3) {
      setUsernameCheckStatus('IDLE');
      setUsernameCheckMsg(null);
      return;
    }

    usernameDebounceRef.current = setTimeout(async () => {
      setUsernameCheckStatus('CHECKING');
      try {
        const avail = await apiService.checkAvailability({ username: clean });
        if (avail.usernameTaken) {
          setUsernameCheckStatus('TAKEN');
          const msg = isArabic
            ? 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر'
            : 'Username is already taken, please choose another';
          setUsernameCheckMsg(msg);
          setRegisterFieldErrors((prev) => ({ ...prev, username: msg }));
        } else {
          setUsernameCheckStatus('AVAILABLE');
          const msg = isArabic
            ? 'اسم المستخدم متاح'
            : 'Username is available';
          setUsernameCheckMsg(msg);
          setRegisterFieldErrors((prev) => ({ ...prev, username: undefined }));
        }
      } catch {
        setUsernameCheckStatus('IDLE');
      }
    }, 1000);

    return () => {
      if (usernameDebounceRef.current) {
        clearTimeout(usernameDebounceRef.current);
      }
    };
  }, [username, authMode, isArabic]);

  // 1-second debounce live server verification for email
  useEffect(() => {
    if (authMode !== 'REGISTER') return;
    const clean = email.trim().toLowerCase();

    if (emailDebounceRef.current) {
      clearTimeout(emailDebounceRef.current);
    }

    if (!clean || !isValidEmailFormat(clean)) {
      setEmailCheckStatus('IDLE');
      setEmailCheckMsg(null);
      return;
    }

    emailDebounceRef.current = setTimeout(async () => {
      setEmailCheckStatus('CHECKING');
      try {
        const avail = await apiService.checkAvailability({ email: clean });
        if (avail.emailTaken) {
          setEmailCheckStatus('TAKEN');
          const msg = isArabic
            ? 'البريد الإلكتروني مستخدم بالفعل، يرجى اختيار بريد آخر أو تسجيل الدخول'
            : 'Email is already in use, please choose another or login';
          setEmailCheckMsg(msg);
          setRegisterFieldErrors((prev) => ({ ...prev, email: msg }));
        } else {
          setEmailCheckStatus('AVAILABLE');
          const msg = isArabic
            ? 'البريد الإلكتروني متاح'
            : 'Email is available';
          setEmailCheckMsg(msg);
          setRegisterFieldErrors((prev) => ({ ...prev, email: undefined }));
        }
      } catch {
        setEmailCheckStatus('IDLE');
      }
    }, 1000);

    return () => {
      if (emailDebounceRef.current) {
        clearTimeout(emailDebounceRef.current);
      }
    };
  }, [email, authMode, isArabic]);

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
    password?: string;
  }>({});

  // UI state
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [isRegBotVerified, setIsRegBotVerified] = useState(false);
  const [isLoginBotVerified, setIsLoginBotVerified] = useState(false);
  const [isForgotBotVerified, setIsForgotBotVerified] = useState(false);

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

  // Live Password Criteria & Diversity
  const passHasMinLength = password.length >= 8;
  const passHasLower = /[a-z]/.test(password);
  const passHasUpper = /[A-Z]/.test(password);
  const passHasNumber = /[0-9]/.test(password);
  const passHasSymbol = /[^a-zA-Z0-9]/.test(password);
  const passClassCount = (passHasLower ? 1 : 0) + (passHasUpper ? 1 : 0) + (passHasNumber ? 1 : 0) + (passHasSymbol ? 1 : 0);
  const passHas3Types = passClassCount >= 3;

  const uClean = username.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const eClean = email.includes('@') ? email.split('@')[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const passLower = password.toLowerCase();
  const containsUsername = Boolean(uClean.length >= 3 && passLower.includes(uClean));
  const containsEmail = Boolean(eClean.length >= 3 && passLower.includes(eClean));
  const passNoUserOrEmail = !containsUsername && !containsEmail;

  const isPasswordValid = passHasMinLength && passHas3Types && passNoUserOrEmail;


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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMessage(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). تتطلب استعادة كلمة المرور اتصالاً نشطاً بالشبكة لإرسال رمز التحقق إلى بريدك.'
          : 'No internet connection (4G or Wi-Fi). Password reset requires an active connection.'
      );
      return;
    }
    const cleanEmail = forgotIdentifier.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMessage(isArabic ? 'يرجى إدخال البريد الإلكتروني المسجل' : 'Please enter your registered email');
      return;
    }

    if (!cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setErrorMessage(
        isArabic
          ? 'استعادة كلمة المرور تتطلب إدخال البريد الإلكتروني المسجل لحسابك'
          : 'Password reset requires entering your registered email address'
      );
      return;
    }

    if (forgotCooldown > 0 || getForgotCd(cleanEmail) > 0) {
      const wait = Math.max(forgotCooldown, getForgotCd(cleanEmail));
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
        email: cleanEmail,
      });
      setLoading(false);
      if (res.success) {
        setForgotStep('ENTER_OTP');
        CooldownStorage.set('password_reset_' + cleanEmail, 60);
        setForgotCooldown(60);
        setSuccessNotice(
          isArabic
            ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح (تفقد الوارد وSpam)'
            : 'Verification code sent to your registered email (check Inbox & Spam)'
        );
      } else {
        if ((res as any).remainingSeconds) {
          const rem = Number((res as any).remainingSeconds);
          CooldownStorage.set('password_reset_' + cleanEmail, rem);
          setForgotCooldown(rem);
        }
        setErrorMessage(safeString(res.error) || (isArabic ? 'البريد الإلكتروني غير مسجل بالسيرفر' : 'Failed to send OTP'));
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
    const cleanEmail = forgotIdentifier.trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setErrorMessage(
        isArabic
          ? 'استعادة كلمة المرور تتطلب إدخال البريد الإلكتروني المسجل فقط (لا يُقبل اسم المستخدم أو المعرف)'
          : 'Password reset requires entering your registered email address only'
      );
      return;
    }

    if (!cleanOtp || !cleanNew || !cleanConfirm) {
      setErrorMessage(isArabic ? 'يرجى إدخال رمز التحقق وكلمة المرور الجديدة وتأكيدها' : 'Fill all fields');
      return;
    }

    if (cleanNew !== cleanConfirm) {
      setErrorMessage(isArabic ? 'كلمتا المرور الجديدة والتأكيد غير متطابقتين' : 'Passwords do not match');
      return;
    }

    if (cleanNew.length < 8) {
      setErrorMessage(isArabic ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل' : 'Password must be 8+ characters');
      return;
    }
    if (cleanNew.length > 64) {
      setErrorMessage(isArabic ? 'كلمة المرور طويلة جداً (الحد الأقصى 64 خانة)' : 'Password cannot exceed 64 characters');
      return;
    }
    if (!/[a-zA-Z]/.test(cleanNew)) {
      setErrorMessage(isArabic ? 'يجب أن تحتوي كلمة المرور على حرف إنجليزي واحد على الأقل' : 'Must contain at least one letter');
      return;
    }
    if (!/[0-9]/.test(cleanNew)) {
      setErrorMessage(isArabic ? 'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل' : 'Must contain at least one number');
      return;
    }
    let fClassCount = 0;
    if (/[a-z]/.test(cleanNew)) fClassCount++;
    if (/[A-Z]/.test(cleanNew)) fClassCount++;
    if (/[0-9]/.test(cleanNew)) fClassCount++;
    if (/[^a-zA-Z0-9]/.test(cleanNew)) fClassCount++;
    if (fClassCount < 3) {
      setErrorMessage(
        isArabic
          ? 'يجب أن تحتوي كلمة المرور على 3 أنواع مختلفة على الأقل من: أحرف كبيرة، أحرف صغيرة، أرقام، رموز خاصة'
          : 'Password must contain at least 3 character types: uppercase, lowercase, numbers, symbols'
      );
      return;
    }
    if (cleanEmail && cleanEmail.includes('@')) {
      const localPart = cleanEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      if (localPart.length >= 3 && cleanNew.toLowerCase().includes(localPart)) {
        setErrorMessage(isArabic ? 'لا يجوز تضمين البريد الإلكتروني كجزء من كلمة المرور' : 'Cannot include email in password');
        return;
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMessage(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تعيين كلمة المرور الجديدة اتصالاً نشطاً بالشبكة لتحديث السيرفر.'
          : 'No internet connection (4G or Wi-Fi). Resetting password requires an active connection.'
      );
      return;
    }

    if (!isForgotBotVerified) {
      setErrorMessage(isArabic ? 'تم رفض العملية: يجب إكمال التحقق البشري بنجاح أولاً ومنع نشاط البوت' : 'Operation blocked: Human verification required');
      return;
    }

    try {
      setLoading(true);
      const res = await apiService.resetPasswordWithOtp({
        email: cleanEmail,
        otp: cleanOtp,
        newPassword: cleanNew,
        confirmPassword: cleanConfirm,
      });

      if (res.success) {
        // Direct login with new password
        const loginRes = await apiService.login({
          identifier: cleanEmail,
          password: cleanNew,
        });
        setLoading(false);
        if (loginRes.success && loginRes.user) {
          onSuccess(loginRes.user);
        } else {
          setAuthMode('LOGIN');
          setIdentifier(cleanEmail);
          setPassword(cleanNew);
          setSuccessNotice(isArabic ? 'تم تغيير كلمة المرور بنجاح ✓ (فترة تجميد العمليات الحساسة: 24 ساعة لحماية الحساب)' : 'Password reset successfully! (24-hour security cool-down active).');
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

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMessage(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تسجيل الدخول اتصالاً نشطاً بالشبكة للمصادقة مع السيرفر.'
          : 'No internet connection (4G or Wi-Fi). Logging in requires an active connection.'
      );
      return;
    }

    if (!isLoginBotVerified) {
      setErrorMessage(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot to proceed');
      return;
    }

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
        fax_number: faxNumber,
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

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorMessage(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تسجيل حساب جديد اتصالاً نشطاً بالشبكة لحجز المعرفات والمزامنة بالسيرفر.'
          : 'No internet connection (4G or Wi-Fi). Creating an account requires an active connection.'
      );
      return;
    }

    if (!isRegBotVerified) {
      setErrorMessage(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot to proceed');
      return;
    }

    const cleanName = name.trim();
    if (!cleanName || cleanName.length < 2 || cleanName.length > 50) {
      setErrorMessage(
        isArabic
          ? 'يجب أن يتراوح الاسم الكامل بين حرفين و 50 حرفاً كحد أقصى'
          : 'Name must be between 2 and 50 characters'
      );
      return;
    }

    const cleanPhone = phone.trim();
    if (cleanPhone) {
      if (cleanPhone.length > 20) {
        setErrorMessage(
          isArabic
            ? 'رقم الهاتف يجب ألا يتجاوز 20 خانة'
            : 'Phone number cannot exceed 20 characters'
        );
        return;
      }
      const digitsOnly = cleanPhone.replace(/\D/g, '');
      if (digitsOnly.length < 7 || digitsOnly.length > 15) {
        setErrorMessage(
          isArabic
            ? 'رقم الهاتف يجب أن يتضمن بين 7 و 15 رقماً وفق المعايير الدولية'
            : 'Phone number must contain between 7 and 15 digits'
        );
        return;
      }
    }

    if (age) {
      const parsedAge = parseInt(age, 10);
      if (isNaN(parsedAge) || parsedAge < 8 || parsedAge > 100) {
        setErrorMessage(
          isArabic
            ? 'العمر يجب أن يكون رقماً صحيحاً بين 8 و 100 سنة'
            : 'Age must be an integer between 8 and 100 years'
        );
        return;
      }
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

    const disposableDomainPatterns = [
      'tempmail', 'temp-mail', 'yopmail', 'mailinator', '10minutemail', 'guerrillamail',
      'sharklasers', 'trashmail', 'dispostable', 'getairmail', 'mytemp.email', 'fakemail',
      'mohmal', 'throwawaymail', 'crazymailing', 'nada.ltd', 'inboxkitten', 'burnermail'
    ];
    const emailDomain = cleanEmail.split('@')[1] || '';
    if (disposableDomainPatterns.some((pattern) => emailDomain.includes(pattern))) {
      const msg = isArabic
        ? 'عذراً، لا يُسمح باستخدام خدمات البريد المؤقت أو الوهمي (مثل tempmail و yopmail و mailinator). يرجى استخدام بريد إلكتروني دائم (مثل Gmail أو Outlook أو بريد مؤسسي).'
        : 'Disposable or temporary email services are not permitted. Please use a permanent email address.';
      setRegisterFieldErrors({ email: msg });
      setErrorMessage(msg);
      return;
    }

    if (!passHasMinLength) {
      const msg = isArabic
        ? 'يجب أن لا تقل كلمة المرور عن 8 خانات لضمان أمان الحساب'
        : 'Password must be at least 8 characters';
      setRegisterFieldErrors({ password: msg });
      setErrorMessage(msg);
      return;
    }
    if (!passHas3Types) {
      const msg = isArabic
        ? 'يجب أن تحتوي كلمة المرور على 3 أنواع مختلفة على الأقل من: أحرف كبيرة، أحرف صغيرة، أرقام، رموز خاصة'
        : 'Password must contain at least 3 types: uppercase, lowercase, numbers, symbols';
      setRegisterFieldErrors({ password: msg });
      setErrorMessage(msg);
      return;
    }
    if (containsUsername) {
      const msg = isArabic
        ? 'لا يجوز تضمين اسم المستخدم كجزء من كلمة المرور'
        : 'Cannot include username in password';
      setRegisterFieldErrors({ password: msg });
      setErrorMessage(msg);
      return;
    }
    if (containsEmail) {
      const msg = isArabic
        ? 'لا يجوز تضمين البريد الإلكتروني كجزء من كلمة المرور'
        : 'Cannot include email in password';
      setRegisterFieldErrors({ password: msg });
      setErrorMessage(msg);
      return;
    }

    try {
      setLoading(true);

      // 1. Server-authoritative availability check (zero localStorage gatekeeping)
      const availCheck = await apiService.checkAvailability({
        username: cleanUser,
        email: cleanEmail,
      });

      if (availCheck.serverVerified && (availCheck.usernameTaken || availCheck.emailTaken)) {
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

      const res = await apiService.registerInit({
        username: cleanUser,
        email: cleanEmail,
        password,
        name: name.trim(),
        phone: phone.trim() || undefined,
        age: age ? parseInt(age, 10) : undefined,
        fax_number: faxNumber,
      });

      setLoading(false);
      if (res.success) {
        if (res.user) {
          onSuccess(res.user, true);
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
        const originalErr = safeString(res.error).toLowerCase();
        const existsConflict =
          originalErr.includes('already exists') ||
          originalErr.includes('مسجل') ||
          originalErr.includes('موجود');
        const rawErr = existsConflict
          ? (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.')
          : (translateServerMessage(res.error, lang) || (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.'));
        if (
          originalErr.includes('كلمة المرور') ||
          originalErr.includes('password') ||
          originalErr.includes('تضمين') ||
          originalErr.includes('خانات') ||
          originalErr.includes('أنواع مختلفة') ||
          originalErr.includes('entropy')
        ) {
          setRegisterFieldErrors({ password: rawErr });
        } else if (originalErr.includes('البريد') || originalErr.includes('email') || originalErr.includes('gmail')) {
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
      const errMsg = safeString(err?.message || err);
      setErrorMessage(translateServerMessage(errMsg, lang) || (isArabic ? 'حدث خطأ غير متوقع أثناء معالجة الطلب' : 'Unexpected error during registration'));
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
        onSuccess(res.user, true);
      } else {
        setErrorMessage(
          translateServerMessage(res.error, lang) || (isArabic ? 'رمز التحقق غير صحيح، يرجى التأكد من الرمز وإعادة المحاولة' : 'Invalid or expired OTP')
        );
      }
    } catch (err: any) {
      setLoading(false);
      const errMsg = safeString(err?.message || err);
      setErrorMessage(translateServerMessage(errMsg, lang) || (isArabic ? 'حدث خطأ أثناء التحقق' : 'Verification error'));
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
          {/* Close Modal Button */}
          {onClose && (
            <div className="absolute top-4 left-4 rtl:left-auto rtl:right-4 z-20">
              <button
                type="button"
                onClick={onClose}
                className="w-8 h-8 rounded-full bg-slate-200/80 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center transition-all cursor-pointer"
                title={isArabic ? 'إغلاق' : 'Close'}
                aria-label={isArabic ? 'إغلاق' : 'Close'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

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
            {isModal
              ? (isArabic ? 'نظام الحسابات (Auth)' : 'Account System (Auth)')
              : (isArabic ? 'تطبيق فيرشير FairShare' : 'FairShare App')}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isModal
              ? (isArabic ? 'تسجيل الدخول بحساب موجود أو إنشاء حساب جديد' : 'Sign in to existing account or create new account')
              : (isArabic ? 'نظام الحسابات المالية والديون الموثقة' : 'Smart Accounts & Verified Debt Ledger')}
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
            <div className="space-y-3.5">
              {/* Quick Saved Accounts Selection */}
              {savedAccounts && savedAccounts.filter((a) => a && (a.username || a.email)).length > 0 && (
                <div className="space-y-2 p-3 rounded-2xl bg-slate-100/80 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800">
                  <p className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                    <span>{isArabic ? 'الحسابات المسجلة على هذا الجهاز:' : 'Saved accounts on this device:'}</span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                      {savedAccounts.filter((a) => a && (a.username || a.email)).length}
                    </span>
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                    {savedAccounts
                      .filter((a) => a && (a.username || a.email))
                      .map((acc) => (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() => {
                            if (onSwitchToSavedAccount) {
                              onSwitchToSavedAccount(acc.id);
                            } else {
                              setIdentifier(acc.username || acc.email || '');
                            }
                          }}
                          className="w-full p-2 rounded-xl flex items-center justify-between text-left rtl:text-right bg-white dark:bg-[#1C2333] hover:border-emerald-500 border border-slate-200/70 dark:border-slate-800 transition-all cursor-pointer group shadow-2xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className={`w-7 h-7 rounded-lg bg-gradient-to-br ${acc.avatarColor || 'from-emerald-500 to-teal-600'} flex items-center justify-center text-white text-[11px] font-bold shadow-xs shrink-0 overflow-hidden`}>
                              {acc.avatarImage ? (
                                <img src={acc.avatarImage} alt={acc.name} className="w-full h-full object-cover" />
                              ) : (
                                acc.name.charAt(0).toUpperCase()
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-slate-900 dark:text-white truncate leading-tight">
                                {acc.name}
                              </p>
                              <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono truncate">
                                @{acc.username ? acc.username.replace(/^@+/, '') : ''}
                              </p>
                            </div>
                          </div>
                          <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 group-hover:underline flex items-center gap-1">
                            {isArabic ? 'دخول / تبديل' : 'Sign in / Switch'}
                          </span>
                        </button>
                      ))}
                  </div>
                  <div className="relative my-2 flex items-center justify-center">
                    <div className="border-t border-slate-200 dark:border-slate-700 w-full" />
                    <span className="bg-slate-100 dark:bg-[#161B28] px-2 text-[10px] text-slate-400 font-medium absolute">
                      {isArabic ? 'أو تسجيل الدخول ببيانات حساب آخر' : 'Or enter credentials below'}
                    </span>
                  </div>
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-3.5">
              {/* Honeypot Trap Field */}
              <div style={{ display: 'none', position: 'absolute', left: '-9999px', opacity: 0, height: 0, width: 0 }} aria-hidden="true">
                <label htmlFor="login_fax_number">Fax Number</label>
                <input
                  id="login_fax_number"
                  type="text"
                  name="fax_number"
                  value={faxNumber}
                  onChange={(e) => setFaxNumber(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                />
              </div>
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
                      if (identifier && identifier.includes('@') && identifier.includes('.')) {
                        setForgotIdentifier(identifier.trim());
                      } else {
                        setForgotIdentifier('');
                      }
                      setErrorMessage(null);
                      setSuccessNotice(null);
                    }}
                    className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {isArabic ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                  </button>
                </div>
              </div>

              {/* In-App Randomized Anti-Bot Challenge for Login */}
              <AntiBotChallenge
                lang={lang}
                onVerified={(ok) => setIsLoginBotVerified(ok)}
                className="my-1"
              />

              <button
                type="submit"
                disabled={loading || !identifier.trim() || !password || !isLoginBotVerified}
                className={`w-full py-3 rounded-2xl font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 ${
                  loading || !identifier.trim() || !password || !isLoginBotVerified
                    ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/25 cursor-pointer'
                }`}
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
          </div>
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
                    ? (isArabic ? 'أدخل البريد الإلكتروني المسجل لحسابك لاستلام رمز التحقق:' : 'Enter your registered email address to receive reset code:')
                    : (isArabic ? 'أدخل رمز التحقق المرسل لبريدك المسجل مع كلمة المرور الجديدة:' : 'Enter code sent to your registered email and your new password:')}
                </p>
              </div>

              {forgotStep === 'ENTER_EMAIL' ? (
                <form onSubmit={handleSendForgotOtp} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'البريد الإلكتروني المسجل' : 'Registered Email Address'}
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="email"
                        required
                        value={forgotIdentifier}
                        dir="ltr"
                        onChange={(e) => setForgotIdentifier(e.target.value)}
                        placeholder="user@example.com"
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

                  <AntiBotChallenge
                    lang={lang}
                    onVerified={(ok) => setIsForgotBotVerified(ok)}
                    className="my-1"
                  />

                  <button
                    type="submit"
                    disabled={loading || forgotOtp.trim().length < 6 || !forgotNewPassword || !forgotConfirmPassword || !isForgotBotVerified}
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
                      <span>{isArabic ? 'تعديل البريد' : 'Change email'}</span>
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
              {/* Honeypot Trap Field */}
              <div style={{ display: 'none', position: 'absolute', left: '-9999px', opacity: 0, height: 0, width: 0 }} aria-hidden="true">
                <label htmlFor="reg_fax_number">Fax Number</label>
                <input
                  id="reg_fax_number"
                  type="text"
                  name="fax_number"
                  value={faxNumber}
                  onChange={(e) => setFaxNumber(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                />
              </div>
              {/* Full Name */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'الاسم المعروض' : 'Display Name'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={50}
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
                    maxLength={25}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-form-type="other"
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
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-all text-left ${
                      usernameCheckStatus === 'TAKEN' || registerFieldErrors.username
                        ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/20 text-rose-900 dark:text-rose-100 focus:border-rose-500'
                        : usernameCheckStatus === 'AVAILABLE'
                        ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-100 focus:border-emerald-500'
                        : usernameCheckStatus === 'CHECKING'
                        ? 'border-indigo-400/80 bg-slate-50 dark:bg-[#161B28] focus:border-indigo-500'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161B28] focus:border-indigo-500 dark:focus:border-indigo-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {usernameCheckStatus === 'CHECKING' && (
                      <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />
                    )}
                    {usernameCheckStatus === 'TAKEN' && (
                      <X className="w-4 h-4 text-rose-500 stroke-[2.5]" />
                    )}
                    {usernameCheckStatus === 'AVAILABLE' && (
                      <Check className="w-4 h-4 text-emerald-500 stroke-[3]" />
                    )}
                    {usernameCheckStatus === 'IDLE' && registerFieldErrors.username && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                  </div>
                </div>

                {/* Live verification status or error message */}
                {(usernameCheckStatus === 'TAKEN' || registerFieldErrors.username) && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <X className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{usernameCheckMsg || registerFieldErrors.username}</span>
                  </p>
                )}
                {usernameCheckStatus === 'AVAILABLE' && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <Check className="w-3.5 h-3.5 flex-shrink-0 stroke-[2.5]" />
                    <span>{usernameCheckMsg || (isArabic ? 'اسم المستخدم متاح' : 'Username is available')}</span>
                  </p>
                )}
                {usernameCheckStatus === 'CHECKING' && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-1 font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0 text-indigo-500" />
                    <span>{isArabic ? 'جارٍ التحقق من السيرفر مباشرة...' : 'Checking server availability directly...'}</span>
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
                    maxLength={128}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-form-type="other"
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
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl border text-xs text-slate-900 dark:text-white focus:outline-none font-mono transition-all text-left ${
                      emailCheckStatus === 'TAKEN' || registerFieldErrors.email
                        ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/20 text-rose-900 dark:text-rose-100 focus:border-rose-500'
                        : emailCheckStatus === 'AVAILABLE'
                        ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-100 focus:border-emerald-500'
                        : emailCheckStatus === 'CHECKING'
                        ? 'border-indigo-400/80 bg-slate-50 dark:bg-[#161B28] focus:border-indigo-500'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161B28] focus:border-indigo-500 dark:focus:border-indigo-500'
                    }`}
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {emailCheckStatus === 'CHECKING' && (
                      <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />
                    )}
                    {emailCheckStatus === 'TAKEN' && (
                      <X className="w-4 h-4 text-rose-500 stroke-[2.5]" />
                    )}
                    {emailCheckStatus === 'AVAILABLE' && (
                      <Check className="w-4 h-4 text-emerald-500 stroke-[3]" />
                    )}
                    {emailCheckStatus === 'IDLE' && registerFieldErrors.email && (
                      <AlertCircle className="w-4 h-4 text-rose-500" />
                    )}
                  </div>
                </div>

                {/* Live verification status or error message for email */}
                {(emailCheckStatus === 'TAKEN' || registerFieldErrors.email) && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <X className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{emailCheckMsg || registerFieldErrors.email}</span>
                  </p>
                )}
                {emailCheckStatus === 'AVAILABLE' && (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-1 font-semibold">
                    <Check className="w-3.5 h-3.5 flex-shrink-0 stroke-[2.5]" />
                    <span>{emailCheckMsg || (isArabic ? 'البريد متاح' : 'Email is available')}</span>
                  </p>
                )}
                {emailCheckStatus === 'CHECKING' && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-1 font-medium">
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0 text-indigo-500" />
                    <span>{isArabic ? 'جارٍ التحقق من السيرفر مباشرة...' : 'Checking server availability directly...'}</span>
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
                    maxLength={64}
                    value={password}
                    dir="ltr"
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (registerFieldErrors.password) {
                        setRegisterFieldErrors((prev) => ({ ...prev, password: undefined }));
                      }
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="••••••••"
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border text-xs text-slate-900 dark:text-white focus:outline-none font-mono text-left transition-colors ${
                      registerFieldErrors.password
                        ? 'border-rose-500 dark:border-rose-500 focus:border-rose-500'
                        : password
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

                {registerFieldErrors.password && (
                  <p className="text-[11px] text-rose-500 flex items-center gap-1 mt-1 font-semibold">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{registerFieldErrors.password}</span>
                  </p>
                )}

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
                      {passHas3Types ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 ml-1 mr-1 shrink-0" />
                      )}
                      <span className={passHas3Types ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                        {isArabic ? '3 أنواع مختلفة على الأقل (أحرف كبيرة، صغيرة، أرقام، رموز)' : 'At least 3 types: uppercase, lowercase, numbers, symbols'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {passNoUserOrEmail ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      <span className={passNoUserOrEmail ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-rose-500 font-semibold'}>
                        {containsUsername
                          ? (isArabic ? 'كلمة المرور تحتوي على اسم المستخدم (ممنوع)' : 'Contains username (not allowed)')
                          : containsEmail
                          ? (isArabic ? 'كلمة المرور تحتوي على البريد الإلكتروني (ممنوع)' : 'Contains email address (not allowed)')
                          : (isArabic ? 'عدم تضمين اسم المستخدم أو البريد الإلكتروني' : 'Does not include username or email')}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Phone & Age in grid */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {isArabic ? 'الهاتف (اختياري 7-15 رقماً)' : 'Phone (opt 7-15 digits)'}
                  </label>
                  <input
                    type="tel"
                    maxLength={20}
                    value={phone}
                    dir="ltr"
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+961..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono text-left"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {isArabic ? 'العمر (اختياري 8-100)' : 'Age (opt 8-100)'}
                  </label>
                  <input
                    type="number"
                    min="8"
                    max="100"
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    placeholder="25"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* In-App Randomized Anti-Bot Challenge */}
              <AntiBotChallenge
                lang={lang}
                onVerified={(ok) => setIsRegBotVerified(ok)}
                className="my-1"
              />

              <button
                type="submit"
                disabled={
                  loading ||
                  !name.trim() ||
                  name.trim().length < 2 ||
                  !username.trim() ||
                  username.trim().length < 3 ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  !isRegBotVerified
                }
                className={`w-full py-3 rounded-2xl font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 ${
                  loading ||
                  !name.trim() ||
                  name.trim().length < 2 ||
                  !username.trim() ||
                  username.trim().length < 3 ||
                  !isValidEmailFormat(email) ||
                  !isPasswordValid ||
                  !isRegBotVerified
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
