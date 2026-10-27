import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  Shield,
  ShieldCheck,
  Lock,
  KeyRound,
  Grid,
  Layers,
  Plus,
  Camera,
  Trash2,
  Wifi,
  WifiOff,
  LogOut,
  Mail,
  AlertCircle,
  CheckCircle2,
  Check,
  X,
  Edit2,
  AtSign,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Loader2,
  Sparkles,
  Cloud,
  Database,
  Terminal,
  Play,
  GitBranch,
} from 'lucide-react';
import { UserAccount, AppSyncMode, Contact, Transaction } from '../types';
import { SecurityConfig } from '../services/storageService';
import { AuthUser, apiService, saveRegisteredUser, reconcileLocalUserRegistries, saveLocalCredential, removeLocalCredential, freeEmailFromLocalRegistries, findLocalRegisteredUser, getRegisteredUsersList } from '../services/apiService';

import { areEmailsEqual } from '../utils/canonicalEmail';
import { Language, formatAccountName, translateServerMessage } from '../utils/translations';
import { notificationService } from '../services/notificationService';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';
import { LogoutConfirmModal } from './LogoutConfirmModal';
import { safeString } from '../utils/safeString';
import { CooldownStorage } from '../utils/cooldown';
import { AntiBotChallenge } from './AntiBotChallenge';

interface AccountSecurityViewProps {
  authUser: AuthUser | null;
  onUpdateAuthUser?: (updated: AuthUser) => void;
  accounts: UserAccount[];
  activeAccount: UserAccount;
  onUpdateAccount: (id: string, updates: Partial<UserAccount>) => void;
  onSwitchAccount: (id: string) => void;
  onCreateAccount: (data: Partial<UserAccount> & { name: string; avatarColor: string; mode: AppSyncMode }) => void;
  onDeleteAccount: (id: string) => void;
  security: SecurityConfig;
  onSaveSecurity: (updatedSecurity: SecurityConfig) => void;
  onLockNow: () => void;
  onLogout: () => void;
  contacts: Contact[];
  transactions: Transaction[];
  walletCash: number;
  onShowToast: (msg: string) => void;
  lang: Language;
  autoOpenVerifyEmail?: boolean;
}

const AVATAR_COLORS = [
  'from-emerald-500 to-teal-600',
  'from-blue-500 to-indigo-600',
  'from-violet-500 to-purple-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-sky-600',
];

export const AccountSecurityView: React.FC<AccountSecurityViewProps> = ({
  authUser,
  onUpdateAuthUser,
  accounts,
  activeAccount,
  onUpdateAccount,
  onSwitchAccount,
  onCreateAccount,
  onDeleteAccount,
  security,
  onSaveSecurity,
  onLockNow,
  onLogout,
  contacts,
  transactions,
  walletCash,
  onShowToast,
  lang,
  autoOpenVerifyEmail,
}) => {
  const isArabic = lang === 'ar';

  // Sub-tabs inside Account & Security
  const [activeSection, setActiveSection] = useState<'PROFILE' | 'ACCOUNTS' | 'SECURITY'>('PROFILE');

  // Profile Edit State
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [accountToDelete, setAccountToDelete] = useState<UserAccount | null>(null);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [name, setName] = useState(activeAccount.name || '');
  const [phone, setPhone] = useState(activeAccount.phone || '');
  const [age, setAge] = useState<string>(activeAccount.age ? String(activeAccount.age) : '');
  const [avatarColor, setAvatarColor] = useState(activeAccount.avatarColor || AVATAR_COLORS[0]);
  const [avatarImage, setAvatarImage] = useState<string | undefined>(activeAccount.avatarImage);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Email Change State
  const [isEditingEmail, setIsEditingEmail] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpInput, setEmailOtpInput] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);



  // Persistent Cooldown Helpers
  const getEmailCd = () => {
    if (!authUser) return 0;
    return Math.max(
      CooldownStorage.get('email_change_' + authUser.id),
      CooldownStorage.get('email_change_' + authUser.email),
      authUser.username ? CooldownStorage.get('email_change_' + authUser.username) : 0
    );
  };
  const getVerifyCd = () => {
    if (!authUser) return 0;
    return Math.max(
      CooldownStorage.get('email_verify_' + authUser.id),
      CooldownStorage.get('email_verify_' + authUser.email),
      authUser.username ? CooldownStorage.get('email_verify_' + authUser.username) : 0
    );
  };
  const getResetCd = () => {
    if (!authUser) return 0;
    return Math.max(
      CooldownStorage.get('password_reset_' + authUser.id),
      CooldownStorage.get('password_reset_' + authUser.email),
      authUser.username ? CooldownStorage.get('password_reset_' + authUser.username) : 0
    );
  };

  const [emailResendCooldown, setEmailResendCooldown] = useState(getEmailCd);
  const [emailSentToRecipient, setEmailSentToRecipient] = useState('');
  const [isEmailChangeBotVerified, setIsEmailChangeBotVerified] = useState(false);
  const [isPasswordChangeBotVerified, setIsPasswordChangeBotVerified] = useState(false);
  const [isNewAccountBotVerified, setIsNewAccountBotVerified] = useState(false);

  // Post-Login Email Verification State (with auto-open support)
  const [isVerifyingEmail, setIsVerifyingEmail] = useState(() => Boolean(autoOpenVerifyEmail && !authUser?.emailVerified));

  useEffect(() => {
    if (autoOpenVerifyEmail && !authUser?.emailVerified) {
      setIsVerifyingEmail(true);
    }
  }, [autoOpenVerifyEmail, authUser?.emailVerified]);
  const [verifyOtpSent, setVerifyOtpSent] = useState(false);
  const [verifyOtpInput, setVerifyOtpInput] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyResendCooldown, setVerifyResendCooldown] = useState(getVerifyCd);

  // Sync timers whenever authUser changes
  useEffect(() => {
    setEmailResendCooldown(getEmailCd());
    setVerifyResendCooldown(getVerifyCd());
    setResetOtpCooldown(getResetCd());
  }, [authUser?.id, authUser?.email]);

  // Countdown timer for email change OTP
  useEffect(() => {
    if (emailResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setEmailResendCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && authUser) {
          CooldownStorage.clear('email_change_' + authUser.id);
          CooldownStorage.clear('email_change_' + authUser.email);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [emailResendCooldown, authUser?.id, authUser?.email]);

  // Countdown timer for email verify OTP
  useEffect(() => {
    if (verifyResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setVerifyResendCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && authUser) {
          CooldownStorage.clear('email_verify_' + authUser.id);
          CooldownStorage.clear('email_verify_' + authUser.email);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [verifyResendCooldown, authUser?.id, authUser?.email]);

  // Password Change State
  const [isEditingPassword, setIsEditingPassword] = useState(false);
  const [passwordChangeTab, setPasswordChangeTab] = useState<'DIRECT' | 'FORGOT_OTP'>('DIRECT');
  // Direct method
  const [oldPasswordInput, setOldPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  // Forgot method
  const [forgotOtpSent, setForgotOtpSent] = useState(false);
  const [forgotOtpInput, setForgotOtpInput] = useState('');
  const [resetOtpCooldown, setResetOtpCooldown] = useState(getResetCd);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Countdown timer for password reset OTP
  useEffect(() => {
    if (resetOtpCooldown <= 0) return;
    const timer = setInterval(() => {
      setResetOtpCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && authUser) {
          CooldownStorage.clear('password_reset_' + authUser.id);
          CooldownStorage.clear('password_reset_' + authUser.email);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [resetOtpCooldown, authUser?.id, authUser?.email]);

  // Sync profile form when activeAccount updates
  useEffect(() => {
    setName(activeAccount.name || '');
    setPhone(activeAccount.phone || '');
    setAge(activeAccount.age ? String(activeAccount.age) : '');
    setAvatarColor(activeAccount.avatarColor || AVATAR_COLORS[0]);
    setAvatarImage(activeAccount.avatarImage);
  }, [activeAccount.id, activeAccount.name, activeAccount.phone, activeAccount.age, activeAccount.avatarColor, activeAccount.avatarImage]);

  // New Account Full Registration State
  const [isAddingAccount, setIsAddingAccount] = useState(false);
  const [newAccName, setNewAccName] = useState('');
  const [newAccUsername, setNewAccUsername] = useState('');
  const [newAccEmail, setNewAccEmail] = useState('');
  const [newAccPassword, setNewAccPassword] = useState('');
  const [newAccPhone, setNewAccPhone] = useState('');
  const [newAccAge, setNewAccAge] = useState('');
  const [showNewAccPassword, setShowNewAccPassword] = useState(false);
  const [newAccMode, setNewAccMode] = useState<AppSyncMode>('OFFLINE');
  const [newAccColor, setNewAccColor] = useState(AVATAR_COLORS[1]);
  const [newAccLoading, setNewAccLoading] = useState(false);
  const [newAccError, setNewAccError] = useState<string | null>(null);
  const [newAccFieldErrors, setNewAccFieldErrors] = useState<{ username?: string; email?: string; password?: string }>({});

  // Live Server Username Availability State for Sub-Accounts
  const [newAccUsernameStatus, setNewAccUsernameStatus] = useState<'IDLE' | 'CHECKING' | 'AVAILABLE' | 'TAKEN'>('IDLE');
  const [newAccUsernameMsg, setNewAccUsernameMsg] = useState<string | null>(null);
  const newAccUsernameDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // 1-second debounce live server verification for new sub-account username
  useEffect(() => {
    if (!isAddingAccount) {
      setNewAccUsernameStatus('IDLE');
      setNewAccUsernameMsg(null);
      return;
    }
    const clean = newAccUsername.trim().toLowerCase().replace(/^@+/, '');

    if (newAccUsernameDebounceRef.current) {
      clearTimeout(newAccUsernameDebounceRef.current);
    }

    if (!clean) {
      setNewAccUsernameStatus('IDLE');
      setNewAccUsernameMsg(null);
      return;
    }

    if (clean.length < 3) {
      setNewAccUsernameStatus('IDLE');
      setNewAccUsernameMsg(null);
      return;
    }

    newAccUsernameDebounceRef.current = setTimeout(async () => {
      setNewAccUsernameStatus('CHECKING');
      try {
        const avail = await apiService.checkAvailability({ username: clean });
        if (avail.usernameTaken) {
          setNewAccUsernameStatus('TAKEN');
          const msg = isArabic
            ? 'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر'
            : 'Username is already taken, please choose another';
          setNewAccUsernameMsg(msg);
          setNewAccFieldErrors((prev) => ({ ...prev, username: msg }));
        } else {
          setNewAccUsernameStatus('AVAILABLE');
          const msg = isArabic
            ? 'اسم المستخدم متاح'
            : 'Username is available';
          setNewAccUsernameMsg(msg);
          setNewAccFieldErrors((prev) => ({ ...prev, username: undefined }));
        }
      } catch {
        setNewAccUsernameStatus('IDLE');
      }
    }, 1000);

    return () => {
      if (newAccUsernameDebounceRef.current) {
        clearTimeout(newAccUsernameDebounceRef.current);
      }
    };
  }, [newAccUsername, isAddingAccount, isArabic]);

  // Format validation helpers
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
        message: isArabic ? 'لا يمكن تكرار الرموز المتتالية' : 'No consecutive symbols',
      };
    }
    return { valid: true, message: null };
  };

  const validatePasswordClient = (
    pwd: string,
    uName?: string,
    uEmail?: string
  ): { valid: boolean; message: string | null } => {
    const clean = String(pwd || '');
    if (!clean) {
      return { valid: false, message: isArabic ? 'كلمة المرور مطلوبة' : 'Password is required' };
    }
    if (clean.length < 8) {
      return {
        valid: false,
        message: isArabic
          ? 'يجب أن لا تقل كلمة المرور عن 8 خانات لضمان أمان الحساب'
          : 'Password must be at least 8 characters',
      };
    }
    if (clean.length > 64) {
      return {
        valid: false,
        message: isArabic
          ? 'كلمة المرور طويلة جداً (الحد الأقصى 64 خانة)'
          : 'Password cannot exceed 64 characters',
      };
    }
    if (!/[a-zA-Z]/.test(clean)) {
      return {
        valid: false,
        message: isArabic
          ? 'يجب أن تحتوي كلمة المرور على حرف إنجليزي واحد على الأقل'
          : 'Password must contain at least one letter',
      };
    }
    if (!/[0-9]/.test(clean)) {
      return {
        valid: false,
        message: isArabic
          ? 'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل'
          : 'Password must contain at least one number',
      };
    }

    let classCount = 0;
    if (/[a-z]/.test(clean)) classCount++;
    if (/[A-Z]/.test(clean)) classCount++;
    if (/[0-9]/.test(clean)) classCount++;
    if (/[^a-zA-Z0-9]/.test(clean)) classCount++;

    if (classCount < 3) {
      return {
        valid: false,
        message: isArabic
          ? 'يجب أن تحتوي كلمة المرور على 3 أنواع مختلفة على الأقل من: أحرف كبيرة، أحرف صغيرة، أرقام، رموز خاصة'
          : 'Password must contain at least 3 character classes (uppercase, lowercase, numbers, symbols)',
      };
    }

    const lower = clean.toLowerCase();
    if (uName) {
      const uClean = uName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (uClean.length >= 3 && lower.includes(uClean)) {
        return {
          valid: false,
          message: isArabic
            ? 'لا يجوز تضمين اسم المستخدم كجزء من كلمة المرور'
            : 'Cannot include username in password',
        };
      }
    }
    if (uEmail && uEmail.includes('@')) {
      const localPart = uEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      if (localPart.length >= 3 && lower.includes(localPart)) {
        return {
          valid: false,
          message: isArabic
            ? 'لا يجوز تضمين البريد الإلكتروني كجزء من كلمة المرور'
            : 'Cannot include email in password',
        };
      }
    }

    return { valid: true, message: null };
  };

  // Security Setup Modal State
  const [securityStep, setSecurityStep] = useState<'main' | 'setup-pin' | 'setup-pattern'>('main');
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [isConfirmingPin, setIsConfirmingPin] = useState(false);

  const [patternInput, setPatternInput] = useState<number[]>([]);
  const [isConfirmingPattern, setIsConfirmingPattern] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Save Profile Changes
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length < 2 || trimmedName.length > 50) {
      onShowToast(isArabic ? 'يجب أن يتراوح الاسم بين حرفين و 50 حرفاً كحد أقصى' : 'Name must be between 2 and 50 characters');
      return;
    }

    const cleanPhone = phone.trim() || undefined;
    if (cleanPhone) {
      if (cleanPhone.length > 20) {
        onShowToast(isArabic ? 'رقم الهاتف يجب ألا يتجاوز 20 خانة' : 'Phone number cannot exceed 20 characters');
        return;
      }
      const digitsOnly = cleanPhone.replace(/\D/g, '');
      if (digitsOnly.length < 7 || digitsOnly.length > 15) {
        onShowToast(isArabic ? 'رقم الهاتف يجب أن يتضمن بين 7 و 15 رقماً وفق المعايير الدولية' : 'Phone must contain between 7 and 15 digits');
        return;
      }
    }

    let parsedAge: number | undefined = undefined;
    if (age) {
      const pAge = parseInt(age, 10);
      if (isNaN(pAge) || pAge < 8 || pAge > 100) {
        onShowToast(isArabic ? 'العمر يجب أن يكون رقماً صحيحاً بين 8 و 100 سنة' : 'Age must be an integer between 8 and 100 years');
        return;
      }
      parsedAge = pAge;
    }

    // 1. Update active local sub-account
    onUpdateAccount(activeAccount.id, {
      name: trimmedName,
      phone: cleanPhone,
      age: parsedAge,
      avatarColor,
      avatarImage,
    });

    // 2. If user is logged in, sync to server and auth session
    if (authUser || activeAccount?.id) {
      const effectiveEmail =
        authUser && activeAccount?.id === authUser.id && authUser.email
          ? authUser.email
          : (activeAccount.email || authUser?.email);
      const res = await apiService.updateProfile({
        userId: activeAccount.id || authUser?.id,
        email: effectiveEmail,
        username: activeAccount.username || authUser?.username,
        name: trimmedName,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor,
        avatarImage: avatarImage || null,
      });

      if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
        onUpdateAuthUser(res.user);
      }
    }

    setIsEditingProfile(false);
    onShowToast(isArabic ? 'تم حفظ وتحديث بياناتك الشخصية بنجاح ✓' : 'Profile updated successfully ✓');
  };

  const triggerPhotoUpload = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? '⚠️ لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). لا يمكن تغيير صورة البروفايل بدون اتصال نشط بالشبكة لحفظها في السيرفر.'
          : '⚠️ No internet connection (4G or Wi-Fi). Changing profile picture requires an active connection to save it to the server.'
      );
      return;
    }
    fileInputRef.current?.click();
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Strict Online Guard: Changing profile picture is forbidden without active internet connection
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? '⚠️ لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). لا يمكن تغيير صورة البروفايل بدون اتصال نشط بالشبكة لحفظها في السيرفر.'
          : '⚠️ No internet connection (4G or Wi-Fi). Changing profile picture requires an active connection to save it to the server.'
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (!file.type.startsWith('image/')) {
      onShowToast(isArabic ? 'يرجى اختيار ملف صورة صالح (JPEG, PNG, WebP)' : 'Please select a valid image file');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      onShowToast(isArabic ? 'حجم الصورة كبير جداً (الحد الأقصى 10 ميجابايت)' : 'Image too large (max 10MB)');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setIsUploadingPhoto(true);
    const reader = new FileReader();
    reader.onload = (readerEvent) => {
      const img = new window.Image();
      img.onload = async () => {
        try {
          // Double-check online status before processing & sending
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            onShowToast(
              isArabic
                ? '⚠️ انقطع الاتصال بالإنترنت. تعذر إرسال الصورة وحفظها في السيرفر.'
                : '⚠️ Internet connection dropped. Could not save photo to server.'
            );
            setIsUploadingPhoto(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
            return;
          }

          // Optimized avatar compression: 200x200 square at 0.78 quality (~10-15KB base64)
          const maxDim = 200;
          let width = img.width;
          let height = img.height;
          if (width > height) {
            if (width > maxDim) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            }
          } else {
            if (height > maxDim) {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('Canvas not available');
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', 0.78);

          // 1. Send directly to Server first (Strict server-first policy)
          const effectivePhotoEmail =
            authUser && activeAccount?.id === authUser.id && authUser.email
              ? authUser.email
              : (activeAccount.email || authUser?.email);
          const res = await apiService.updateProfile({
            userId: activeAccount.id || authUser?.id || '',
            email: effectivePhotoEmail,
            username: activeAccount.username || authUser?.username,
            name: activeAccount.name,
            avatarColor: activeAccount.avatarColor,
            avatarImage: compressed,
          });

          if (!res.success) {
            onShowToast(
              isArabic
                ? `❌ فشل حفظ الصورة في السيرفر: ${translateServerMessage(res.error, lang) || 'تعذر الاتصال بالسيرفر'}`
                : `❌ Failed to save photo to server: ${res.error || 'Server connection failed'}`
            );
            return;
          }

          // 2. Only upon server confirmation, update active state and session
          setAvatarImage(compressed);
          onUpdateAccount(activeAccount.id, {
            avatarImage: compressed,
          });

          if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
            onUpdateAuthUser(res.user);
          }

          onShowToast(
            isArabic
              ? '✓ تم ضغط وحفظ صورة البروفايل في السيرفر بنجاح'
              : '✓ Profile picture compressed and saved to server successfully'
          );
        } catch {
          onShowToast(isArabic ? 'تعذر معالجة أو رفع الصورة إلى السيرفر' : 'Failed to process or upload image');
        } finally {
          setIsUploadingPhoto(false);
          if (fileInputRef.current) {
            fileInputRef.current.value = '';
          }
        }
      };
      img.onerror = () => {
        setIsUploadingPhoto(false);
        onShowToast(isArabic ? 'تعذر قراءة ملف الصورة' : 'Could not read image file');
        if (fileInputRef.current) fileInputRef.current.value = '';
      };
      img.src = readerEvent.target?.result as string;
    };
    reader.onerror = () => {
      setIsUploadingPhoto(false);
      onShowToast(isArabic ? 'تعذر تحميل الصورة' : 'Could not load image');
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = async () => {
    // Strict Online Guard
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? '⚠️ لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). لا يمكن إزالة صورة البروفايل بدون اتصال نشط بالشبكة لتحديثها في السيرفر.'
          : '⚠️ No internet connection. Removing photo requires an active connection to update server.'
      );
      return;
    }

    try {
      const effectiveRemovePhotoEmail =
        authUser && activeAccount?.id === authUser.id && authUser.email
          ? authUser.email
          : (activeAccount.email || authUser?.email);
      const res = await apiService.updateProfile({
        userId: activeAccount.id || authUser?.id || '',
        email: effectiveRemovePhotoEmail,
        username: activeAccount.username || authUser?.username,
        name: activeAccount.name,
        avatarColor: activeAccount.avatarColor,
        avatarImage: null,
      });

      if (!res.success) {
        onShowToast(
          isArabic
            ? `❌ فشل تحديث السيرفر: ${translateServerMessage(res.error, lang) || 'تعذر الاتصال بالسيرفر'}`
            : `❌ Failed to update server: ${res.error || 'Server error'}`
        );
        return;
      }

      setAvatarImage(undefined);
      onUpdateAccount(activeAccount.id, {
        avatarImage: undefined,
      });

      if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
        onUpdateAuthUser(res.user);
      }

      onShowToast(isArabic ? '✓ تمت إزالة صورة البروفايل من السيرفر والرجوع للشعار الملون' : '✓ Profile photo removed from server');
    } catch {
      onShowToast(isArabic ? 'فشل الاتصال بالسيرفر' : 'Failed to connect to server');
    }
  };

  const checkAccountVerified = (acc?: UserAccount | null) => {
    if (!acc) return false;
    if (acc.emailVerified) return true;
    if (authUser && (authUser.id === acc.id || (acc.email && areEmailsEqual(acc.email, authUser.email))) && authUser.emailVerified) {
      return true;
    }
    const localRec = findLocalRegisteredUser(acc.id) ||
                     (acc.email ? findLocalRegisteredUser(acc.email) : null) ||
                     (acc.username ? findLocalRegisteredUser(acc.username) : null);
    return Boolean(localRec?.user?.emailVerified);
  };

  const resolveActiveEmail = (): string => {
    if (authUser && activeAccount?.id === authUser.id && authUser.email) {
      return authUser.email.trim().toLowerCase();
    }
    return (activeAccount?.email || authUser?.email || '').trim().toLowerCase();
  };

  // Handle Email Change - Step 1: Send OTP (to old email if verified for security, or new email if unverified)
  const handleSendEmailChangeOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmailError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تغيير البريد الإلكتروني اتصالاً نشطاً بالشبكة لإرسال رمز التحقق إلى بريدك.'
          : 'No internet connection (4G or Wi-Fi). Email change requires an active connection.'
      );
      return;
    }

    const currentEmail = resolveActiveEmail();
    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();
    const isAccountVerified = checkAccountVerified(activeAccount);

    if (emailResendCooldown > 0 || getEmailCd() > 0) {
      const wait = Math.max(emailResendCooldown, getEmailCd());
      setEmailError(
        isArabic
          ? `يرجى الانتظار ${wait} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${wait}s before requesting a new code`
      );
      return;
    }

    const cleanNew = newEmailInput.trim().toLowerCase();
    if (!isValidEmailFormat(cleanNew)) {
      setEmailError(
        isArabic
          ? 'صيغة البريد الإلكتروني غير صحيحة، يرجى كتابة بريد صالح بين 6 و 128 حرفاً (مثال: name@domain.com)'
          : 'Invalid email format (must be between 6 and 128 characters)'
      );
      return;
    }

    const disposableDomainPatterns = [
      'tempmail', 'temp-mail', 'yopmail', 'mailinator', '10minutemail', 'guerrillamail',
      'sharklasers', 'trashmail', 'dispostable', 'getairmail', 'mytemp.email', 'fakemail',
      'mohmal', 'throwawaymail', 'crazymailing', 'nada.ltd', 'inboxkitten', 'burnermail'
    ];
    const emailDomain = cleanNew.split('@')[1] || '';
    if (disposableDomainPatterns.some((pattern) => emailDomain.includes(pattern))) {
      setEmailError(
        isArabic
          ? 'عذراً، لا يُسمح بتغيير البريد إلى خدمة بريد مؤقت أو وهمي. يرجى استخدام بريد إلكتروني دائم.'
          : 'Disposable or temporary email services are not permitted. Please use a permanent email address.'
      );
      return;
    }

    if (!isEmailChangeBotVerified) {
      setEmailError(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot');
      return;
    }

    if (currentEmail && areEmailsEqual(cleanNew, currentEmail)) {
      setEmailError(isArabic ? 'البريد الجديد هو نفس البريد الحالي بالفعل' : 'New email is identical to current email');
      return;
    }

    reconcileLocalUserRegistries([authUser]);

    // Check against local accounts first
    if ((accounts || []).some((a) => a && a.id !== activeAccount?.id && areEmailsEqual(a.email, cleanNew))) {
      const healedAcc = await apiService.healStaleLocalEmailIfFreedOnServer(cleanNew);
      if (!healedAcc) {
        setEmailError(
          isArabic
            ? 'عذراً، هذا البريد الإلكتروني مستخدم بالفعل في أحد حساباتك الأخرى'
            : 'This email is already used in another of your accounts'
        );
        return;
      }
    }

    // Check against registered users registry in local storage
    let localReg = getRegisteredUsersList();
    const hasLocalRegCollision = () =>
      localReg.some(
        (rec) =>
          rec?.user &&
          rec.user.id !== currentUserId &&
          (rec.user.username || '').toLowerCase().replace(/^@+/, '') !== currentUsername.toLowerCase().replace(/^@+/, '') &&
          areEmailsEqual(rec.user.email, cleanNew)
      );

    if (hasLocalRegCollision()) {
      await apiService.healStaleLocalEmailIfFreedOnServer(cleanNew);
      localReg = getRegisteredUsersList();
      if (hasLocalRegCollision()) {
        setEmailError(
          isArabic
            ? 'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر'
            : 'This email is already registered to another account'
        );
        return;
      }
    }

    setEmailLoading(true);

    // Live Server availability check before sending
    try {
      const avail = await apiService.checkAvailability({
        email: cleanNew,
        userId: currentUserId,
        username: currentUsername,
        currentEmail: currentEmail,
        excludeEmail: currentEmail,
      });
      if (avail.emailTaken) {
        setEmailLoading(false);
        const msg = isArabic
          ? 'عذراً، هذا البريد الإلكتروني (الجيميل) مسجل مسبقاً لحساب آخر على السيرفر. يرجى استخدام بريد إلكتروني مختلف.'
          : 'This email is already registered to another account on the server, please use a different email.';
        setEmailError(msg);
        return;
      }
    } catch {}

    const isUnverified = !isAccountVerified;

    const res = await apiService.sendEmailChangeOtp({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      name: activeAccount?.name || authUser?.name,
      newEmail: cleanNew,
      isUnverified,
      lang,
    });
    setEmailLoading(false);

    if (res.success) {
      setEmailOtpSent(true);
      CooldownStorage.set('email_change_' + currentUserId, 60);
      if (currentEmail) CooldownStorage.set('email_change_' + currentEmail, 60);
      if (cleanNew) CooldownStorage.set('email_change_' + cleanNew, 60);
      if (currentUsername) CooldownStorage.set('email_change_' + currentUsername, 60);
      setEmailResendCooldown(60);
      const recipient = (res as any).recipientEmail || (isAccountVerified ? currentEmail : cleanNew);
      setEmailSentToRecipient(recipient);
      onShowToast(
        isAccountVerified
          ? (isArabic
              ? `تم إرسال رمز الأمان إلى بريدك الحالي (${recipient}) للموافقة على التغيير (تفقد الوارد وSpam)`
              : `Security code sent to your current verified email (${recipient})`)
          : (isArabic
              ? `تم إرسال رمز التحقق إلى بريدك الجديد (${recipient}) بنجاح (تفقد الوارد وSpam)`
              : `Verification code sent to your new email (${recipient}) successfully`)
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_change_' + currentUserId, rem);
        if (currentEmail) CooldownStorage.set('email_change_' + currentEmail, rem);
        if (cleanNew) CooldownStorage.set('email_change_' + cleanNew, rem);
        if (currentUsername) CooldownStorage.set('email_change_' + currentUsername, rem);
        setEmailResendCooldown(rem);
      }
      const err = translateServerMessage(res.error, lang);
      setEmailError(err || (isArabic ? 'تعذر إرسال رمز التحقق' : 'Error sending verification code'));
    }
  };

  // Handle Resend Email Change OTP
  const handleResendEmailChangeOtp = async () => {
    const currentEmail = resolveActiveEmail();
    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();
    const isAccountVerified = checkAccountVerified(activeAccount);

    if (emailResendCooldown > 0 || getEmailCd() > 0 || emailLoading) return;
    setEmailError(null);
    const cleanNew = newEmailInput.trim().toLowerCase();
    const isUnverified = !isAccountVerified;

    setEmailLoading(true);
    const res = await apiService.sendEmailChangeOtp({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      name: activeAccount?.name || authUser?.name,
      newEmail: cleanNew,
      isUnverified,
      lang,
    });
    setEmailLoading(false);

    if (res.success) {
      CooldownStorage.set('email_change_' + currentUserId, 60);
      if (currentEmail) CooldownStorage.set('email_change_' + currentEmail, 60);
      if (cleanNew) CooldownStorage.set('email_change_' + cleanNew, 60);
      if (currentUsername) CooldownStorage.set('email_change_' + currentUsername, 60);
      setEmailResendCooldown(60);
      const recipient = (res as any).recipientEmail || (isAccountVerified ? currentEmail : cleanNew);
      setEmailSentToRecipient(recipient);
      onShowToast(
        isAccountVerified
          ? (isArabic
              ? `تمت إعادة إرسال رمز الأمان إلى بريدك الحالي (${recipient}) بنجاح`
              : `Security code resent to your current email (${recipient})`)
          : (isArabic
              ? `تمت إعادة إرسال رمز التحقق إلى بريدك الجديد (${recipient}) بنجاح`
              : `Verification code resent to your new email (${recipient}) successfully`)
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_change_' + currentUserId, rem);
        if (currentEmail) CooldownStorage.set('email_change_' + currentEmail, rem);
        if (cleanNew) CooldownStorage.set('email_change_' + cleanNew, rem);
        if (currentUsername) CooldownStorage.set('email_change_' + currentUsername, rem);
        setEmailResendCooldown(rem);
      }
      const err = translateServerMessage(res.error, lang);
      setEmailError(err || (isArabic ? 'تعذر إعادة إرسال رمز التحقق' : 'Error resending code'));
    }
  };

  // Handle Email Change - Step 2: Verify OTP and update
  const handleVerifyEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);

    const currentEmail = resolveActiveEmail();
    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();

    if (!emailOtpInput.trim()) {
      setEmailError(isArabic ? 'يرجى إدخال رمز التحقق' : 'Please enter verification code');
      return;
    }

    const cleanNew = newEmailInput.trim().toLowerCase();

    setEmailLoading(true);
    const res = await apiService.verifyEmailChange({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      newEmail: cleanNew,
      otp: emailOtpInput.trim(),
    });
    setEmailLoading(false);

    if (res.success && res.user) {
      if (currentEmail) {
        freeEmailFromLocalRegistries(currentEmail, res.user.email, res.user.id, res.user.username);
      }
      if (activeAccount?.email && !areEmailsEqual(activeAccount.email, res.user.email)) {
        freeEmailFromLocalRegistries(activeAccount.email, res.user.email, res.user.id, res.user.username);
      }
      if ((res as any).retiredOldEmail && !areEmailsEqual((res as any).retiredOldEmail, res.user.email)) {
        freeEmailFromLocalRegistries((res as any).retiredOldEmail, res.user.email, res.user.id, res.user.username);
      }
      saveRegisteredUser(res.user);
      if (onUpdateAuthUser) {
        onUpdateAuthUser(res.user);
      }
      onUpdateAccount(activeAccount.id, {
        email: res.user.email,
        emailVerified: Boolean(res.user.emailVerified),
        mode: res.user.emailVerified ? 'ONLINE' : 'OFFLINE',
      });
      notificationService.addNotification({
        type: 'SECURITY_EMAIL_CHANGED',
        title: isArabic ? '✉️ تم تغيير البريد الإلكتروني' : '✉️ Email Address Changed',
        message: isArabic
          ? `تم تحديث عنوان البريد الإلكتروني لحسابك إلى (${res.user.email}) بنجاح.`
          : `Your account email address was successfully updated to (${res.user.email}).`,
        meta: {
          email: res.user.email,
          oldEmail: currentEmail,
        },
      }, authUser.id);
      if (activeAccount?.id && activeAccount.id !== authUser.id) {
        notificationService.addNotification({
          type: 'SECURITY_EMAIL_CHANGED',
          title: isArabic ? '✉️ تم تغيير البريد الإلكتروني' : '✉️ Email Address Changed',
          message: isArabic
            ? `تم تحديث عنوان البريد الإلكتروني لحسابك إلى (${res.user.email}) بنجاح.`
            : `Your account email address was successfully updated to (${res.user.email}).`,
          meta: {
            email: res.user.email,
            oldEmail: currentEmail,
          },
        }, activeAccount.id);
      }
      setIsEditingEmail(false);
      setEmailOtpSent(false);
      setNewEmailInput('');
      setEmailOtpInput('');
      onShowToast(
        !res.user.emailVerified
          ? (isArabic
              ? `تم تغيير البريد إلى (${res.user.email}) بنجاح. الحساب الآن غير موثق بالبريد الجديد، يمكنك توثيقه الآن ✓`
              : `Email changed to (${res.user.email}). Account is now unverified with the new email; you can verify it anytime.`)
          : (isArabic
              ? 'تم تأكيد وتحديث البريد الإلكتروني بنجاح وأصبح حسابك موثقاً بالبريد الجديد ✓'
              : 'Email verified and updated successfully! ✓')
      );
    } else {
      const err = translateServerMessage(res.error, lang);
      setEmailError(err || (isArabic ? 'رمز التحقق غير صحيح أو انتهت صلاحيته' : 'Invalid or expired verification code'));
    }
  };

  // Post-Login Email Verification Handlers
  const handleSendVerifyEmailOtp = async () => {
    if (!authUser || verifyResendCooldown > 0 || getVerifyCd() > 0 || verifyLoading) return;
    setVerifyError(null);
    setVerifyLoading(true);
    const res = await apiService.sendVerifyEmailOtp(authUser.id, authUser.email, authUser.username);
    setVerifyLoading(false);
    if (res.success) {
      setVerifyOtpSent(true);
      CooldownStorage.set('email_verify_' + authUser.id, 60);
      CooldownStorage.set('email_verify_' + authUser.email, 60);
      if (authUser.username) CooldownStorage.set('email_verify_' + authUser.username, 60);
      setVerifyResendCooldown(60);
      onShowToast(
        isArabic
          ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك بنجاح (يرجى مراجعة صندوق الوارد وSpam)'
          : '6-digit verification code sent to your email'
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_verify_' + authUser.id, rem);
        CooldownStorage.set('email_verify_' + authUser.email, rem);
        if (authUser.username) CooldownStorage.set('email_verify_' + authUser.username, rem);
        setVerifyResendCooldown(rem);
      }
      setVerifyError(safeString(res.error) || (isArabic ? 'تعذر إرسال الرمز' : 'Error sending code'));
    }
  };

  const handleResendVerifyEmailOtp = async () => {
    if (!authUser || verifyResendCooldown > 0 || getVerifyCd() > 0 || verifyLoading) return;
    setVerifyError(null);
    setVerifyLoading(true);
    const res = await apiService.sendVerifyEmailOtp(authUser.id, authUser.email, authUser.username);
    setVerifyLoading(false);
    if (res.success) {
      CooldownStorage.set('email_verify_' + authUser.id, 60);
      CooldownStorage.set('email_verify_' + authUser.email, 60);
      if (authUser.username) CooldownStorage.set('email_verify_' + authUser.username, 60);
      setVerifyResendCooldown(60);
      onShowToast(
        isArabic
          ? 'تمت إعادة إرسال رمز التحقق (6 أرقام) إلى بريدك بنجاح (تفقد الوارد وSpam) ✓'
          : 'Verification code resent to your email successfully ✓'
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_verify_' + authUser.id, rem);
        CooldownStorage.set('email_verify_' + authUser.email, rem);
        if (authUser.username) CooldownStorage.set('email_verify_' + authUser.username, rem);
        setVerifyResendCooldown(rem);
      }
      setVerifyError(safeString(res.error) || (isArabic ? 'تعذر إعادة إرسال الرمز' : 'Error resending code'));
    }
  };

  const handleConfirmVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser || !verifyOtpInput.trim()) return;
    setVerifyError(null);
    setVerifyLoading(true);
    const res = await apiService.confirmVerifyEmailOtp(authUser.id, verifyOtpInput.trim(), authUser.email, authUser.username);
    setVerifyLoading(false);
    if (res.success && res.user) {
      if (onUpdateAuthUser) {
        onUpdateAuthUser(res.user);
      }
      if (activeAccount?.id && authUser && activeAccount.id === authUser.id) {
        onUpdateAccount(activeAccount.id, {
          email: res.user.email || authUser.email,
          emailVerified: true,
        });
      }
      setIsVerifyingEmail(false);
      setVerifyOtpSent(false);
      setVerifyOtpInput('');
      onShowToast(isArabic ? 'تم توثيق وتأكيد بريدك الإلكتروني بنجاح ✓' : 'Email verified successfully ✓');
    } else {
      setVerifyError(safeString(res.error) || (isArabic ? 'رمز التحقق غير صحيح أو انتهت صلاحيته' : 'Invalid OTP'));
    }
  };

  // Handle Password Change - Method 1: Direct with Old Password
  const handleChangePasswordDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser) return;
    setPasswordError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPasswordError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تغيير كلمة المرور اتصالاً نشطاً بالشبكة لتحديث أمان الحساب بالسيرفر.'
          : 'No internet connection (4G or Wi-Fi). Changing password requires an active connection.'
      );
      return;
    }

    if (!oldPasswordInput || !newPasswordInput || !confirmPasswordInput) {
      setPasswordError(isArabic ? 'يرجى ملء جميع الحقول المطلوبة' : 'Fill all fields');
      return;
    }

    if (!isPasswordChangeBotVerified) {
      setPasswordError(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot');
      return;
    }

    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError(isArabic ? 'كلمتا المرور الجديدة والتأكيد غير متطابقتين' : 'New passwords do not match');
      return;
    }

    const passCheck = validatePasswordClient(newPasswordInput, authUser?.username, authUser?.email);
    if (!passCheck.valid) {
      setPasswordError(passCheck.message || (isArabic ? 'كلمة المرور غير صالحة' : 'Invalid password'));
      return;
    }

    if (newPasswordInput === oldPasswordInput) {
      setPasswordError(isArabic ? 'كلمة المرور الجديدة مطابقة للقديمة، يرجى اختيار كلمة مرور جديدة' : 'Choose a new password');
      return;
    }

    setPasswordLoading(true);
    const targetUserId = activeAccount?.id || authUser.id;
    const targetEmail = resolveActiveEmail();
    const targetUsername = activeAccount?.username || authUser.username;

    const res = await apiService.changePasswordDirect({
      userId: targetUserId,
      email: targetEmail,
      username: targetUsername,
      oldPassword: oldPasswordInput,
      newPassword: newPasswordInput,
      confirmPassword: confirmPasswordInput,
    });
    setPasswordLoading(false);

    if (res.success) {
      try {
        const creds = JSON.parse(localStorage.getItem('fairshare_user_credentials_v1') || '{}');
        if (targetEmail) creds[targetEmail.toLowerCase()] = newPasswordInput;
        if (targetUsername) creds[targetUsername.toLowerCase()] = newPasswordInput;
        if (targetUserId) creds[targetUserId] = newPasswordInput;
        localStorage.setItem('fairshare_user_credentials_v1', JSON.stringify(creds));
      } catch {}
      notificationService.addNotification({
        type: 'SECURITY_PASSWORD_CHANGED',
        title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
        message: isArabic
          ? 'تم تغيير كلمة مرور حسابك بنجاح. إذا لم تكن أنت من قام بهذا الإجراء، يرجى مراجعة إعدادات الأمان فوراً.'
          : 'Your account password was updated successfully. If this was not you, review security settings immediately.',
      }, targetUserId);
      if (activeAccount?.id && activeAccount.id !== targetUserId) {
        notificationService.addNotification({
          type: 'SECURITY_PASSWORD_CHANGED',
          title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
          message: isArabic
            ? 'تم تغيير كلمة مرور حسابك بنجاح. إذا لم تكن أنت من قام بهذا الإجراء، يرجى مراجعة إعدادات الأمان فوراً.'
            : 'Your account password was updated successfully. If this was not you, review security settings immediately.',
        }, activeAccount.id);
      }
      setIsEditingPassword(false);
      setOldPasswordInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      onShowToast(isArabic ? 'تم تغيير كلمة المرور بنجاح ✓ (فترة تجميد العمليات الحساسة: 24 ساعة لحماية الحساب)' : 'Password changed successfully (24-hour financial cool-down active)');
    } else {
      setPasswordError(safeString(res.error) || (isArabic ? 'تعذر تغيير كلمة المرور' : 'Error updating password'));
    }
  };

  // Handle Password Change - Method 2 Step 1: Send Reset OTP to registered email
  const handleSendPasswordResetOtp = async () => {
    if ((!authUser && !activeAccount?.id) || resetOtpCooldown > 0 || getResetCd() > 0 || passwordLoading) return;
    setPasswordError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPasswordError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). تتطلب استعادة كلمة المرور اتصالاً نشطاً بالشبكة لإرسال رمز التحقق إلى بريدك.'
          : 'No internet connection (4G or Wi-Fi). Password reset requires an active connection.'
      );
      return;
    }

    setPasswordLoading(true);
    const targetUserId = activeAccount?.id || authUser?.id || '';
    const targetEmail = resolveActiveEmail();
    const targetUsername = activeAccount?.username || authUser?.username || '';

    const res = await apiService.sendPasswordResetOtp({
      userId: targetUserId,
      email: targetEmail,
      username: targetUsername,
    });
    setPasswordLoading(false);

    if (res.success) {
      setForgotOtpSent(true);
      if (targetUserId) CooldownStorage.set('password_reset_' + targetUserId, 60);
      if (targetEmail) CooldownStorage.set('password_reset_' + targetEmail, 60);
      if (targetUsername) CooldownStorage.set('password_reset_' + targetUsername, 60);
      setResetOtpCooldown(60);
      onShowToast(isArabic ? 'تم إرسال رمز الاستعادة إلى بريدك المسجل بنجاح (تفقد الوارد وSpam)' : 'Reset code sent to email');
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        if (targetUserId) CooldownStorage.set('password_reset_' + targetUserId, rem);
        if (targetEmail) CooldownStorage.set('password_reset_' + targetEmail, rem);
        if (targetUsername) CooldownStorage.set('password_reset_' + targetUsername, rem);
        setResetOtpCooldown(rem);
      }
      setPasswordError(safeString(res.error) || (isArabic ? 'تعذر إرسال رمز الاستعادة' : 'Error sending reset OTP'));
    }
  };

  // Handle Password Change - Method 2 Step 2: Confirm OTP & Set New Password
  const handleResetPasswordWithOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser && !activeAccount?.id) return;
    setPasswordError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPasswordError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تعيين كلمة المرور الجديدة اتصالاً نشطاً بالشبكة لتحديث السيرفر.'
          : 'No internet connection (4G or Wi-Fi). Resetting password requires an active connection.'
      );
      return;
    }

    if (!forgotOtpInput.trim() || !newPasswordInput || !confirmPasswordInput) {
      setPasswordError(isArabic ? 'يرجى إدخال رمز التحقق وكلمة المرور الجديدة' : 'Fill all fields');
      return;
    }

    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError(isArabic ? 'كلمتا المرور الجديدة والتأكيد غير متطابقتين' : 'Passwords do not match');
      return;
    }

    const targetUserId = activeAccount?.id || authUser?.id || '';
    const targetEmail = resolveActiveEmail();
    const targetUsername = activeAccount?.username || authUser?.username || '';

    const passCheck = validatePasswordClient(newPasswordInput, targetUsername, targetEmail);
    if (!passCheck.valid) {
      setPasswordError(passCheck.message || (isArabic ? 'كلمة المرور غير صالحة' : 'Invalid password'));
      return;
    }

    setPasswordLoading(true);
    const res = await apiService.resetPasswordWithOtp({
      userId: targetUserId,
      email: targetEmail,
      username: targetUsername,
      otp: forgotOtpInput.trim(),
      newPassword: newPasswordInput,
      confirmPassword: confirmPasswordInput,
    });
    setPasswordLoading(false);

    if (res.success) {
      try {
        const creds = JSON.parse(localStorage.getItem('fairshare_user_credentials_v1') || '{}');
        if (targetEmail) creds[targetEmail.toLowerCase()] = newPasswordInput;
        if (targetUsername) creds[targetUsername.toLowerCase()] = newPasswordInput;
        if (targetUserId) creds[targetUserId] = newPasswordInput;
        localStorage.setItem('fairshare_user_credentials_v1', JSON.stringify(creds));
      } catch {}
      notificationService.addNotification({
        type: 'SECURITY_PASSWORD_CHANGED',
        title: isArabic ? '🔐 تم تعيين كلمة مرور جديدة' : '🔐 Password Reset Successfully',
        message: isArabic
          ? 'تمت إعادة تعيين كلمة مرور حسابك بنجاح عبر رمز التحقق.'
          : 'Your account password was successfully reset via OTP verification.',
      }, authUser.id);
      if (activeAccount?.id && activeAccount.id !== authUser.id) {
        notificationService.addNotification({
          type: 'SECURITY_PASSWORD_CHANGED',
          title: isArabic ? '🔐 تم تعيين كلمة مرور جديدة' : '🔐 Password Reset Successfully',
          message: isArabic
            ? 'تمت إعادة تعيين كلمة مرور حسابك بنجاح عبر رمز التحقق.'
            : 'Your account password was successfully reset via OTP verification.',
        }, activeAccount.id);
      }
      setIsEditingPassword(false);
      setForgotOtpSent(false);
      setResetOtpCooldown(0);
      setForgotOtpInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      onShowToast(isArabic ? 'تمت استعادة وتعيين كلمة المرور بنجاح ✓ (فترة تجميد العمليات الحساسة: 24 ساعة لحماية الحساب)' : 'Password reset successfully (24-hour financial cool-down active)');
    } else {
      setPasswordError(safeString(res.error) || (isArabic ? 'رمز التحقق غير صحيح أو انتهت صلاحيته' : 'Invalid OTP'));
    }
  };

  // Create New Account - Full Registration Flow with Server Availability Check
  const handleCreateNewAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newAccLoading) return;
    setNewAccError(null);
    setNewAccFieldErrors({});

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNewAccError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب إنشاء حساب في قائمة الحسابات اتصالاً نشطاً بالشبكة لحجز المعرفات والمزامنة بالسيرفر.'
          : 'No internet connection (4G or Wi-Fi). Creating an account requires an active connection.'
      );
      return;
    }

    const cleanName = newAccName.trim();
    const cleanUser = newAccUsername.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = newAccEmail.trim().toLowerCase();
    const password = newAccPassword.trim();

    if (!cleanName || cleanName.length < 2 || cleanName.length > 50) {
      setNewAccError(isArabic ? 'يجب أن يتراوح اسم الحساب بين حرفين و 50 حرفاً كحد أقصى' : 'Account name must be between 2 and 50 characters');
      return;
    }

    const cleanPhone = newAccPhone.trim() || undefined;
    if (cleanPhone) {
      if (cleanPhone.length > 20) {
        setNewAccError(isArabic ? 'رقم الهاتف يجب ألا يتجاوز 20 خانة' : 'Phone number cannot exceed 20 characters');
        return;
      }
      const digitsOnly = cleanPhone.replace(/\D/g, '');
      if (digitsOnly.length < 7 || digitsOnly.length > 15) {
        setNewAccError(isArabic ? 'رقم الهاتف يجب أن يتضمن بين 7 و 15 رقماً وفق المعايير الدولية' : 'Phone number must contain between 7 and 15 digits');
        return;
      }
    }

    let parsedAge: number | undefined = undefined;
    if (newAccAge) {
      const pAge = parseInt(newAccAge, 10);
      if (isNaN(pAge) || pAge < 8 || pAge > 100) {
        setNewAccError(isArabic ? 'العمر يجب أن يكون رقماً صحيحاً بين 8 و 100 سنة' : 'Age must be an integer between 8 and 100 years');
        return;
      }
      parsedAge = pAge;
    }

    // Username format check
    const userVal = validateUsernameFormat(cleanUser);
    if (!userVal.valid) {
      const msg = userVal.message || (isArabic ? 'اسم المستخدم غير صالح' : 'Invalid username');
      setNewAccFieldErrors({ username: msg });
      setNewAccError(msg);
      return;
    }

    // Email format check
    if (!isValidEmailFormat(cleanEmail)) {
      const msg = isArabic ? 'صيغة البريد الإلكتروني غير صحيحة (مثال: user@example.com)' : 'Invalid email format';
      setNewAccFieldErrors({ email: msg });
      setNewAccError(msg);
      return;
    }

    // Password check
    const passCheck = validatePasswordClient(password, cleanUser, cleanEmail);
    if (!passCheck.valid) {
      const msg = passCheck.message || (isArabic ? 'كلمة المرور غير صالحة' : 'Invalid password');
      setNewAccFieldErrors({ password: msg });
      setNewAccError(msg);
      return;
    }

    if (!isNewAccountBotVerified) {
      setNewAccError(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot');
      return;
    }

    setNewAccLoading(true);
    reconcileLocalUserRegistries([authUser]);

    // Check against active account, auth user, local accounts list, session and registries (with server-authoritative self-healing for freed emails)
    const evaluateLocalNewAccCollisions = (accsSnapshot: UserAccount[]) => {
      const activeSession = apiService.getCurrentSession();
      const effectiveAuthEmail =
        authUser && activeAccount?.id === authUser.id && authUser.email
          ? authUser.email
          : activeAccount?.email;

      const isUserTakenInActive = Boolean(
        (activeAccount?.username && activeAccount.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (activeAccount?.name && activeAccount.name.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (authUser?.username && authUser.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (authUser?.name && authUser.name.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (activeSession?.user?.username && activeSession.user.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser)
      );
      const isEmailTakenInActive = Boolean(
        (effectiveAuthEmail && areEmailsEqual(effectiveAuthEmail, cleanEmail)) ||
        (authUser?.email && areEmailsEqual(authUser.email, cleanEmail)) ||
        (activeSession?.user?.email && areEmailsEqual(activeSession.user.email, cleanEmail))
      );

      const isUserTakenInAccounts = accsSnapshot.some((a) => {
        const aUser = (a.username || '').trim().toLowerCase().replace(/^@+/, '');
        const aName = (a.name || '').trim().toLowerCase().replace(/^@+/, '');
        return Boolean((aUser && aUser === cleanUser) || (aName && aName === cleanUser));
      });
      const isEmailTakenInAccounts = accsSnapshot.some((a) => {
        if (authUser && a.id === authUser.id && authUser.email) {
          return areEmailsEqual(authUser.email, cleanEmail);
        }
        return Boolean(a.email && areEmailsEqual(a.email, cleanEmail));
      });

      const localRecU = findLocalRegisteredUser(cleanUser);
      const localRecE = findLocalRegisteredUser(cleanEmail);

      const allRegUsers = getRegisteredUsersList();
      const isUserTakenInReg = allRegUsers.some((rec) => {
        const rUser = (rec?.user?.username || '').trim().toLowerCase().replace(/^@+/, '');
        return Boolean(rUser && rUser === cleanUser);
      });
      const isEmailTakenInReg = allRegUsers.some((rec) => {
        return Boolean(rec?.user?.email && areEmailsEqual(rec.user.email, cleanEmail));
      });

      return {
        isUserTaken: Boolean(isUserTakenInActive || isUserTakenInAccounts || isUserTakenInReg || localRecU),
        isEmailTaken: Boolean(isEmailTakenInActive || isEmailTakenInAccounts || isEmailTakenInReg || localRecE),
      };
    };

    let localCollision = evaluateLocalNewAccCollisions(accounts || []);
    if (localCollision.isEmailTaken && !localCollision.isUserTaken) {
      const healed = await apiService.healStaleLocalEmailIfFreedOnServer(cleanEmail);
      if (healed) {
        const refreshedSess = apiService.getCurrentSession();
        if (refreshedSess?.user && onUpdateAuthUser && authUser?.id === refreshedSess.user.id) {
          onUpdateAuthUser(refreshedSess.user);
        }
        let freshStoredAccounts: UserAccount[] = accounts || [];
        try {
          const rawAccs = localStorage.getItem('fairshare_user_accounts_v1');
          if (rawAccs) {
            const parsed = JSON.parse(rawAccs);
            if (Array.isArray(parsed)) freshStoredAccounts = parsed;
          }
        } catch {}
        localCollision = evaluateLocalNewAccCollisions(freshStoredAccounts);
      }
    }

    if (localCollision.isUserTaken || localCollision.isEmailTaken) {
      setNewAccLoading(false);
      const msg = isArabic
        ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'
        : 'Account already exists. Please login instead.';
      setNewAccFieldErrors({
        username: localCollision.isUserTaken ? msg : undefined,
        email: localCollision.isEmailTaken ? msg : undefined,
      });
      setNewAccError(msg);
      return;
    }

    try {
      // 1. Strict Server Availability Check
      const avail = await apiService.checkAvailability({
        username: cleanUser,
        email: cleanEmail,
      });

      if (avail.usernameTaken || avail.emailTaken) {
        setNewAccLoading(false);
        const existsMsg = isArabic
          ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'
          : 'Account already exists. Please login instead.';
        setNewAccFieldErrors({
          username: avail.usernameTaken ? existsMsg : undefined,
          email: avail.emailTaken ? existsMsg : undefined,
        });
        setNewAccError(existsMsg);
        return;
      }

      // 2. Register on server
      const regRes = await apiService.registerInit({
        username: cleanUser,
        email: cleanEmail,
        password: password,
        name: cleanName,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor: newAccColor,
      });

      if (!regRes.success) {
        setNewAccLoading(false);
        const rawErr = safeString(regRes.error);
        const isExistsConflict =
          rawErr.toLowerCase().includes('already exists') ||
          rawErr.toLowerCase().includes('مسجل') ||
          rawErr.toLowerCase().includes('موجود') ||
          rawErr.toLowerCase().includes('taken');
        const msg = isExistsConflict
          ? (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.')
          : (translateServerMessage(rawErr, lang) || (isArabic ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.' : 'Account already exists. Please login instead.'));
        setNewAccFieldErrors({
          username: isExistsConflict ? msg : undefined,
          email: isExistsConflict ? msg : undefined,
        });
        setNewAccError(msg);
        return;
      }

      const registeredUser = regRes.user;
      const newUserId = registeredUser?.id || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

      const effectiveUser: AuthUser = registeredUser || {
        id: newUserId,
        username: cleanUser,
        email: cleanEmail,
        name: cleanName,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor: newAccColor,
        createdAt: new Date().toISOString(),
        emailVerified: false,
      };

      // Save credentials locally so user can authenticate or switch seamlessly
      saveRegisteredUser(effectiveUser, password);
      saveLocalCredential(cleanUser, password, effectiveUser);
      saveLocalCredential(cleanEmail, password, effectiveUser);
      saveLocalCredential(newUserId, password, effectiveUser);
      if (cleanPhone) saveLocalCredential(cleanPhone, password, effectiveUser);

      // 3. Add to accounts list and activate
      onCreateAccount({
        id: newUserId,
        name: cleanName,
        username: cleanUser,
        email: cleanEmail,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor: newAccColor,
        mode: 'OFFLINE',
      });

      if (onUpdateAuthUser) {
        onUpdateAuthUser(effectiveUser);
      }
      apiService.saveSession(effectiveUser, `tok_${newUserId}_${Date.now()}`);

      setNewAccLoading(false);
      setNewAccName('');
      setNewAccUsername('');
      setNewAccEmail('');
      setNewAccPassword('');
      setNewAccPhone('');
      setNewAccAge('');
      setIsAddingAccount(false);
    } catch (err: any) {
      setNewAccLoading(false);
      setNewAccError(translateServerMessage(err?.message, lang) || (isArabic ? 'حدث خطأ أثناء إنشاء الحساب بالسيرفر' : 'Error creating account on server'));
    }
  };

  // Toggle Security Lock
  const handleToggleLock = (enabled: boolean) => {
    if (!enabled) {
      onSaveSecurity({
        ...security,
        isEnabled: false,
        method: 'none',
        pinCode: '',
        patternPath: [],
      });
      setSecurityStep('main');
      return;
    }
    setSecurityStep('setup-pin');
    setPinInput('');
    setPinConfirm('');
    setIsConfirmingPin(false);
    setErrorMsg('');
  };

  // Handle PIN Setup
  const handlePinDigit = (digit: string) => {
    setErrorMsg('');
    if (!isConfirmingPin) {
      if (pinInput.length < 4) {
        const next = pinInput + digit;
        setPinInput(next);
        if (next.length === 4) {
          setTimeout(() => {
            setIsConfirmingPin(true);
          }, 200);
        }
      }
    } else {
      if (pinConfirm.length < 4) {
        const next = pinConfirm + digit;
        setPinConfirm(next);
        if (next.length === 4) {
          if (next === pinInput) {
            onSaveSecurity({
              ...security,
              isEnabled: true,
              method: 'pin',
              pinCode: pinInput,
            });
            setSecurityStep('main');
            onShowToast(isArabic ? 'تم تفعيل رمز PIN بنجاح' : 'PIN lock active');
          } else {
            setErrorMsg(isArabic ? 'الرمز غير متطابق، أعد المحاولة' : 'PIN does not match');
            setPinConfirm('');
          }
        }
      }
    }
  };

  // Handle Pattern Setup
  const handlePatternComplete = (points: number[]) => {
    if (points.length < 4) {
      setErrorMsg(isArabic ? 'النمط يجب أن يحتوي على 4 نقاط على الأقل' : 'Connect at least 4 dots');
      return;
    }
    setErrorMsg('');
    if (!isConfirmingPattern) {
      setPatternInput(points);
      setIsConfirmingPattern(true);
    } else {
      const match =
        points.length === patternInput.length &&
        points.every((pt, idx) => pt === patternInput[idx]);
      if (match) {
        onSaveSecurity({
          ...security,
          isEnabled: true,
          method: 'pattern',
          patternPath: patternInput,
        });
        setSecurityStep('main');
        onShowToast(isArabic ? 'تم تفعيل قفل النمط بنجاح' : 'Pattern lock active');
      } else {
        setErrorMsg(isArabic ? 'النمط غير متطابق، حاول مجدداً' : 'Pattern does not match');
      }
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Top Banner / User Welcome with Unclipped, Clear Name, Username, and Email */}
      <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-3">
          {/* User Avatar, Name, and Username tag */}
            {/* Hidden file input for photo upload */}
            <input
              type="file"
              ref={fileInputRef}
              onChange={handlePhotoSelect}
              accept="image/*"
              className="hidden"
            />

          <div className="flex items-center gap-3 min-w-0 flex-1">
            {/* Clickable Profile Avatar Button with Camera Badge */}
            <div className="relative group flex-shrink-0">
              <button
                type="button"
                onClick={triggerPhotoUpload}
                disabled={isUploadingPhoto}
                title={isArabic ? 'اضغط لتغيير صورة البروفايل' : 'Click to change profile picture'}
                aria-label={isArabic ? 'تغيير صورة البروفايل' : 'Change profile picture'}
                className="w-13 h-13 sm:w-14 sm:h-14 rounded-2xl p-0.5 border-2 border-emerald-500/30 hover:border-emerald-500 transition-all cursor-pointer relative overflow-hidden active:scale-95 shadow-md flex items-center justify-center bg-slate-100 dark:bg-slate-800"
              >
                {activeAccount.avatarImage ? (
                  <img
                    src={activeAccount.avatarImage}
                    alt={activeAccount.name}
                    className="w-full h-full object-cover rounded-[14px]"
                  />
                ) : (
                  <div
                    className={`w-full h-full rounded-[14px] bg-gradient-to-br ${
                      activeAccount.avatarColor || AVATAR_COLORS[0]
                    } flex items-center justify-center text-white text-xl sm:text-2xl font-black shadow-inner`}
                  >
                    {formatAccountName(activeAccount.name, lang).charAt(0).toUpperCase()}
                  </div>
                )}

                {/* Camera Overlay on hover */}
                <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity rounded-[14px] flex items-center justify-center text-white">
                  <Camera className="w-5 h-5 drop-shadow" />
                </div>

                {/* Loading indicator */}
                {isUploadingPhoto && (
                  <div className="absolute inset-0 bg-black/60 rounded-[14px] flex items-center justify-center text-white">
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                )}
              </button>

              {/* Camera icon badge at bottom corner */}
              <button
                type="button"
                onClick={triggerPhotoUpload}
                title={isArabic ? 'تغيير صورة البروفايل' : 'Change profile picture'}
                className="absolute -bottom-1 -right-1 sm:bottom-0 sm:right-0 w-5 h-5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-md border-2 border-white dark:border-slate-900 cursor-pointer transition-transform active:scale-90"
              >
                <Camera className="w-3 h-3 stroke-[2.4]" />
              </button>
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                {formatAccountName(activeAccount.name, lang)}
              </h2>
              {authUser && (
                <div className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-semibold font-mono mt-0.5">
                  <AtSign className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">{authUser.username}</span>
                </div>
              )}
            </div>
          </div>

          {/* Clean, Logical Mode Switcher (Online / Offline) with email verification lock */}
          <div className="flex items-center p-1 rounded-2xl bg-slate-100 dark:bg-[#161B28] border border-slate-200/90 dark:border-slate-800 shadow-inner flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!authUser?.emailVerified) {
                  setVerifyError(
                    isArabic
                      ? '⚠️ غير مسموح بالانتقال إلى وضع الأونلاين قبل توثيق حسابك في الجيميل. يرجى إدخال رمز التحقق (OTP) أدناه أولاً.'
                      : '⚠️ Online mode requires Gmail verification. Please enter the verification code below first.'
                  );
                  setIsVerifyingEmail(true);
                  return;
                }
                if (activeAccount.mode !== 'ONLINE') {
                  onUpdateAccount(activeAccount.id, { mode: 'ONLINE' });
                }
              }}
              title={
                !authUser?.emailVerified
                  ? (isArabic ? 'يتطلب توثيق بريد الجيميل أولاً' : 'Requires Gmail verification')
                  : undefined
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeAccount.mode === 'ONLINE'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <Wifi className="w-3.5 h-3.5" />
              <span>{isArabic ? 'أونلاين' : 'Online'}</span>
              {!authUser?.emailVerified && (
                <Lock className="w-3 h-3 text-amber-500 ms-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeAccount.mode !== 'OFFLINE') {
                  onUpdateAccount(activeAccount.id, { mode: 'OFFLINE' });
                }
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeAccount.mode === 'OFFLINE'
                  ? 'bg-slate-700 text-white shadow-xs'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <WifiOff className="w-3.5 h-3.5" />
              <span>{isArabic ? 'أوفلاين' : 'Offline'}</span>
            </button>
          </div>
        </div>

        {/* Email Address displayed on its own line: full-width, clean, and never truncated */}
        {(activeAccount?.email || authUser?.email) && (
          <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-xs text-slate-600 dark:text-slate-300 font-mono">
            <Mail className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0" />
            <span className="break-all select-all font-medium text-slate-800 dark:text-slate-200">
              {activeAccount?.email || authUser?.email}
            </span>
          </div>
        )}
      </div>

      {/* Segmented Sub-Tab Switcher */}
      <div className="grid grid-cols-3 p-1.5 bg-slate-200/80 dark:bg-[#161B28] rounded-2xl text-xs font-bold">
        <button
          type="button"
          onClick={() => {
            setActiveSection('PROFILE');
            setSecurityStep('main');
          }}
          className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeSection === 'PROFILE'
              ? 'bg-white dark:bg-[#121622] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400'
          }`}
        >
          <User className="w-3.5 h-3.5" />
          <span>{isArabic ? 'البروفايل' : 'Profile'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSection('ACCOUNTS');
            setSecurityStep('main');
          }}
          className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeSection === 'ACCOUNTS'
              ? 'bg-white dark:bg-[#121622] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>{isArabic ? `الحسابات (${accounts.length})` : `Accounts (${accounts.length})`}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSection('SECURITY');
            setSecurityStep('main');
          }}
          className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeSection === 'SECURITY'
              ? 'bg-white dark:bg-[#121622] text-slate-900 dark:text-white shadow-xs'
              : 'text-slate-500 hover:text-slate-900 dark:text-slate-400'
          }`}
        >
          <Shield className="w-3.5 h-3.5" />
          <span>{isArabic ? 'أمان الهاتف' : 'Security'}</span>
        </button>
      </div>

      {/* SECTION 1: PROFILE */}
      {activeSection === 'PROFILE' && (
        <div className="space-y-4">
          {/* Personal Info Card */}
          <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isArabic ? 'البيانات الشخصية' : 'Personal Information'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isArabic ? 'معلومات صاحب الحساب الحالي' : 'Active profile details'}
                </p>
              </div>

              {!isEditingProfile && (
                <button
                  type="button"
                  onClick={() => {
                    setName(activeAccount.name);
                    setPhone(activeAccount.phone || '');
                    setAge(activeAccount.age ? String(activeAccount.age) : '');
                    setAvatarColor(activeAccount.avatarColor || AVATAR_COLORS[0]);
                    setIsEditingProfile(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 transition-all cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تعديل البيانات' : 'Edit Info'}</span>
                </button>
              )}
            </div>

            {isEditingProfile ? (
              <form onSubmit={handleSaveProfile} className="space-y-3.5 pt-1 animate-in fade-in">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'الاسم المعروض' : 'Display Name'}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={50}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-semibold"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'رقم الهاتف (7-15 رقماً)' : 'Phone (7-15 digits)'}
                    </label>
                    <input
                      type="tel"
                      maxLength={20}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+961..."
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'العمر (8-100)' : 'Age (8-100)'}
                    </label>
                    <input
                      type="number"
                      min="8"
                      max="100"
                      value={age}
                      onChange={(e) => setAge(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                {/* Profile Photo Upload Section */}
                <div className="space-y-2 pt-1 pb-2 border-y border-slate-200/80 dark:border-slate-800">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    {isArabic ? 'صورة الملف الشخصي (البروفايل)' : 'Profile Photo'}
                  </label>
                  <div className="flex items-center gap-3">
                    <div className="w-13 h-13 rounded-2xl p-0.5 border-2 border-emerald-500/40 relative overflow-hidden flex items-center justify-center bg-slate-100 dark:bg-slate-800 flex-shrink-0">
                      {avatarImage ? (
                        <img
                          src={avatarImage}
                          alt="Avatar preview"
                          className="w-full h-full object-cover rounded-[14px]"
                        />
                      ) : (
                        <div
                          className={`w-full h-full rounded-[14px] bg-gradient-to-br ${
                            avatarColor || AVATAR_COLORS[0]
                          } flex items-center justify-center text-white text-xl font-black shadow-inner`}
                        >
                          {name ? name.charAt(0).toUpperCase() : 'U'}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={triggerPhotoUpload}
                        disabled={isUploadingPhoto}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs cursor-pointer active:scale-95"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>{isArabic ? 'اختيار صورة جديدة' : 'Choose photo'}</span>
                      </button>

                      {avatarImage && (
                        <button
                          type="button"
                          onClick={handleRemovePhoto}
                          className="px-2.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer active:scale-95"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'إزالة الصورة' : 'Remove'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Avatar Color Picker (Fallback initials background) */}
                <div className="space-y-1.5 pt-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'لون الرمز الافتراضي' : 'Default Color Theme'}
                  </label>
                  <div className="flex items-center gap-2">
                    {AVATAR_COLORS.map((col) => (
                      <button
                        key={col}
                        type="button"
                        onClick={() => setAvatarColor(col)}
                        className={`w-7 h-7 rounded-xl bg-gradient-to-br ${col} cursor-pointer transition-transform ${
                          avatarColor === col ? 'scale-115 ring-2 ring-emerald-500' : 'opacity-70 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="submit"
                    className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs transition-all"
                  >
                    {isArabic ? 'حفظ التغييرات' : 'Save Changes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingProfile(false)}
                    className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                  >
                    {isArabic ? 'إلغاء' : 'Cancel'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3 pt-1">
                <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'الاسم المعروض:' : 'Display Name:'}</span>
                    <span className="font-bold text-slate-900 dark:text-white">{formatAccountName(activeAccount.name, lang)}</span>
                  </div>
                  {authUser && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'اسم المستخدم (User ID):' : 'Username:'}</span>
                      <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">@{authUser.username}</span>
                    </div>
                  )}
                  {activeAccount.phone && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'رقم الهاتف:' : 'Phone:'}</span>
                      <span className="font-mono text-slate-900 dark:text-white">{activeAccount.phone}</span>
                    </div>
                  )}
                  {activeAccount.age && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'العمر:' : 'Age:'}</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{activeAccount.age} {isArabic ? 'سنة' : 'yrs'}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Account Credentials Management: Email & Password */}
          {authUser && (
            <div className="space-y-3">
              {/* 1. Email Management Card */}
              <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-emerald-500" />
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                          {isArabic ? 'البريد الإلكتروني للحساب' : 'Account Email'}
                        </h4>
                        {checkAccountVerified(activeAccount) ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/30 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{isArabic ? 'موثق ومؤكد ✓' : 'Verified ✓'}</span>
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/30 flex items-center gap-1">
                            <AlertCircle className="w-3 h-3" />
                            <span>{isArabic ? 'غير موثق' : 'Unverified'}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                        {activeAccount?.email || authUser?.email || (isArabic ? 'لم يتم ربط بريد إلكتروني' : 'No email linked')}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {!authUser.emailVerified && !isVerifyingEmail && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsVerifyingEmail(true);
                          setVerifyError(null);
                        }}
                        className="px-2.5 py-1 rounded-xl text-xs font-bold bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1 cursor-pointer transition-all"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>{isArabic ? 'تحقق من البريد' : 'Verify Email'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingEmail(!isEditingEmail);
                        setEmailOtpSent(false);
                        setEmailError(null);
                      }}
                      className="px-2.5 py-1 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Edit2 className="w-3 h-3" />
                      <span>{isArabic ? 'تعديل البريد' : 'Change'}</span>
                    </button>
                  </div>
                </div>

                {/* Inline Post-Login Email Verification Box */}
                {!authUser.emailVerified && isVerifyingEmail && (
                  <div className="p-3.5 rounded-2xl bg-emerald-500/5 dark:bg-emerald-950/20 border border-emerald-500/30 space-y-3 animate-in fade-in">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-500" />
                        <span>{isArabic ? 'تأكيد ملكية البريد الإلكتروني' : 'Verify Email Ownership'}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsVerifyingEmail(false)}
                        className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {isArabic ? 'إغلاق' : 'Close'}
                      </button>
                    </div>

                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      {isArabic
                        ? `انقر لإرسال رمز تحقق مؤلف من 6 أرقام إلى بريدك (${authUser.email}) لتأكيد ملكيته وحماية حسابك.`
                        : `Send a 6-digit verification code to (${authUser.email}) to verify ownership.`}
                    </p>

                    {verifyError && (
                      <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{verifyError}</span>
                      </div>
                    )}

                    {!verifyOtpSent ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={handleSendVerifyEmailOtp}
                          disabled={verifyLoading || verifyResendCooldown > 0}
                          className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs cursor-pointer shadow-xs transition-all flex items-center justify-center gap-2"
                        >
                          <Mail className="w-4 h-4" />
                          <span>
                            {verifyLoading
                              ? (isArabic ? 'جارٍ إرسال الرمز...' : 'Sending code...')
                              : verifyResendCooldown > 0
                              ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (00:${verifyResendCooldown < 10 ? '0' : ''}${verifyResendCooldown})`
                              : (isArabic ? 'إرسال رمز التحقق إلى البريد' : 'Send Verification Code')}
                          </span>
                        </button>
                      </div>
                    ) : (
                      <form onSubmit={handleConfirmVerifyEmailOtp} className="space-y-2.5">
                        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 text-center font-medium leading-relaxed">
                          <div>
                            {isArabic
                              ? 'تم إرسال رمز التحقق المكون من 6 أرقام إلى:'
                              : '6-digit verification code sent to:'}
                          </div>
                          <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {activeAccount?.email || authUser?.email}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            {isArabic ? '(يرجى مراجعة صندوق الوارد ومجلد الرسائل غير المرغوب فيها Spam)' : '(Please check your Inbox and Spam folder)'}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'رمز التحقق (6 أرقام)' : 'Verification Code (6 digits)'}
                            </label>
                            {verifyResendCooldown > 0 && (
                              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                                ⏱ 00:{verifyResendCooldown < 10 ? '0' : ''}{verifyResendCooldown}
                              </span>
                            )}
                          </div>
                          <input
                            type="text"
                            required
                            maxLength={6}
                            value={verifyOtpInput}
                            dir="ltr"
                            onChange={(e) => setVerifyOtpInput(e.target.value.replace(/\D/g, ''))}
                            placeholder="••••••"
                            className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                          />
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={verifyLoading || verifyOtpInput.length < 6}
                            className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shadow-xs disabled:opacity-50 transition-all"
                          >
                            {verifyLoading
                              ? (isArabic ? 'جارٍ التأكيد...' : 'Verifying...')
                              : (isArabic ? 'تأكيد الرمز وتوثيق البريد' : 'Confirm & Verify')}
                          </button>
                          <button
                            type="button"
                            onClick={handleResendVerifyEmailOtp}
                            disabled={verifyLoading || verifyResendCooldown > 0}
                            className={`px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all ${
                              verifyResendCooldown > 0
                                ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-transparent'
                                : 'bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 cursor-pointer'
                            }`}
                          >
                            <RotateCcw className={`w-3.5 h-3.5 ${verifyLoading ? 'animate-spin' : ''}`} />
                            <span>
                              {verifyResendCooldown > 0
                                ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (00:${verifyResendCooldown < 10 ? '0' : ''}${verifyResendCooldown})`
                                : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                            </span>
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                {isEditingEmail && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 space-y-3 animate-in fade-in">
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                      {authUser.emailVerified
                        ? (isArabic
                            ? `🔒 لدواعي الأمان، سيتم إرسال رمز التحقق إلى بريدك الحالي الموثق (${activeAccount?.email || authUser.email}) للموافقة على تغيير البريد. بعد تأكيد التغيير، سيتحول الحساب إلى غير موثق بالبريد الجديد حتى تقوم بتوثيقه.`
                            : `🔒 For security, a verification OTP will be sent to your current verified email (${activeAccount?.email || authUser.email}) to approve the change. Once confirmed, your account will become unverified until you verify the new email.`)
                        : (isArabic
                            ? '🔒 سيتم إرسال رمز تحقق مؤلف من 6 أرقام إلى بريدك الإلكتروني الجديد لتأكيد ملكيته وتحديث الحساب به.'
                            : '🔒 A 6-digit verification OTP will be sent to your new email address to confirm ownership.')}
                    </div>

                    {emailError && (
                      <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{translateServerMessage(emailError, lang)}</span>
                      </div>
                    )}

                    {!emailOtpSent ? (
                      <form onSubmit={handleSendEmailChangeOtp} className="space-y-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            {isArabic ? 'البريد الإلكتروني الجديد' : 'New Email Address'}
                          </label>
                          <input
                            type="email"
                            required
                            value={newEmailInput}
                            dir="ltr"
                            onChange={(e) => {
                              setNewEmailInput(e.target.value);
                              if (emailError) setEmailError(null);
                            }}
                            placeholder="new_email@example.com"
                            className={`w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border text-xs font-mono font-semibold text-left focus:outline-none ${
                              emailError
                                ? 'border-rose-500 text-rose-600 dark:text-rose-400'
                                : 'border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:border-emerald-500'
                            }`}
                          />
                        </div>

                        <AntiBotChallenge
                          lang={lang}
                          onVerified={(ok) => setIsEmailChangeBotVerified(ok)}
                          className="my-1"
                        />

                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={
                              emailLoading ||
                              emailResendCooldown > 0 ||
                              !newEmailInput.trim() ||
                              !isEmailChangeBotVerified
                            }
                            className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs cursor-pointer shadow-xs transition-all flex items-center justify-center gap-1.5"
                          >
                            {emailLoading ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>{isArabic ? 'جارٍ الإرسال...' : 'Sending...'}</span>
                              </>
                            ) : emailResendCooldown > 0 ? (
                              <span>{isArabic ? `إعادة الإرسال بعد (00:${emailResendCooldown < 10 ? '0' : ''}${emailResendCooldown})` : `Resend in (00:${emailResendCooldown < 10 ? '0' : ''}${emailResendCooldown})`}</span>
                            ) : authUser.emailVerified ? (
                              <span>{isArabic ? 'إرسال رمز الأمان للبريد الحالي الموثق' : 'Send Security OTP to Current Email'}</span>
                            ) : (
                              <span>{isArabic ? 'إرسال كود التحقق للبريد الجديد' : 'Send OTP to New Email'}</span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsEditingEmail(false);
                              setEmailOtpSent(false);
                              setEmailError(null);
                            }}
                            className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            {isArabic ? 'إلغاء' : 'Cancel'}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <form onSubmit={handleVerifyEmailChange} className="space-y-3 animate-in fade-in">
                        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 text-center font-medium leading-relaxed">
                          <div>
                            {authUser.emailVerified
                              ? (isArabic
                                  ? 'تم إرسال رمز الأمان للموافقة على التغيير إلى بريدك الحالي الموثق:'
                                  : 'Security code sent to your current verified email:')
                              : (isArabic
                                  ? 'تم إرسال رمز التحقق إلى بريدك الجديد:'
                                  : '6-digit verification code sent to your new email:')}
                          </div>
                          <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {emailSentToRecipient || (authUser.emailVerified ? authUser.email : newEmailInput)}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            {isArabic ? '(يرجى مراجعة صندوق الوارد ومجلد الرسائل غير المرغوب فيها Spam)' : '(Please check your Inbox and Spam folder)'}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'أدخل الرمز المكون من 6 أرقام' : 'Enter 6-digit OTP'}
                            </label>
                            {emailResendCooldown > 0 && (
                              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                                ⏱ 00:{emailResendCooldown < 10 ? '0' : ''}{emailResendCooldown}
                              </span>
                            )}
                          </div>
                          <input
                            type="text"
                            required
                            maxLength={6}
                            value={emailOtpInput}
                            dir="ltr"
                            onChange={(e) => setEmailOtpInput(e.target.value.replace(/\D/g, ''))}
                            placeholder="••••••"
                            className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                          />
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={emailLoading || emailOtpInput.trim().length < 6}
                            className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shadow-xs disabled:opacity-50 transition-all"
                          >
                            {emailLoading
                              ? (isArabic ? 'جارٍ التأكيد...' : 'Verifying...')
                              : (isArabic ? 'تأكيد التغيير' : 'Confirm Change')}
                          </button>
                          <button
                            type="button"
                            onClick={handleResendEmailChangeOtp}
                            disabled={emailLoading || emailResendCooldown > 0}
                            className={`px-3 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all ${
                              emailResendCooldown > 0
                                ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed border border-transparent'
                                : 'bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 cursor-pointer'
                            }`}
                          >
                            <RotateCcw className={`w-3.5 h-3.5 ${emailLoading ? 'animate-spin' : ''}`} />
                            <span>
                              {emailResendCooldown > 0
                                ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (00:${emailResendCooldown < 10 ? '0' : ''}${emailResendCooldown})`
                                : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                            </span>
                          </button>
                        </div>

                        <div className="text-center pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEmailOtpSent(false);
                              setEmailOtpInput('');
                              setEmailError(null);
                            }}
                            className="text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 underline cursor-pointer"
                          >
                            {isArabic ? '← العودة لتعديل البريد المدخل' : '← Go back to change entered email'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Password Management Card (2 Methods) */}
              <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-emerald-500" />
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        {isArabic ? 'كلمة المرور' : 'Password Security'}
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        {isArabic ? 'تغيير أو استعادة كلمة المرور' : 'Update or reset password'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingPassword(!isEditingPassword);
                      setPasswordError(null);
                      setForgotOtpSent(false);
                    }}
                    className="px-2.5 py-1 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Edit2 className="w-3 h-3" />
                    <span>{isArabic ? 'تعديل كلمة السر' : 'Change'}</span>
                  </button>
                </div>

                {isEditingPassword && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 space-y-3 animate-in fade-in">
                    {/* Method Selector Tabs */}
                    <div className="grid grid-cols-2 p-1 bg-slate-200/80 dark:bg-[#121622] rounded-xl text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => {
                          setPasswordChangeTab('DIRECT');
                          setPasswordError(null);
                        }}
                        className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                          passwordChangeTab === 'DIRECT'
                            ? 'bg-white dark:bg-[#1B2232] text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {isArabic ? 'بكلمة المرور القديمة' : 'With Old Password'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPasswordChangeTab('FORGOT_OTP');
                          setPasswordError(null);
                        }}
                        className={`py-1.5 rounded-lg transition-all cursor-pointer ${
                          passwordChangeTab === 'FORGOT_OTP'
                            ? 'bg-white dark:bg-[#1B2232] text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {isArabic ? 'نسيت كلمة المرور (كود للايميل)' : 'Forgot Password (OTP)'}
                      </button>
                    </div>

                    {passwordError && (
                      <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{safeString(passwordError)}</span>
                      </div>
                    )}

                    {passwordChangeTab === 'DIRECT' ? (
                      /* Method 1: Direct with Old Password */
                      <form onSubmit={handleChangePasswordDirect} className="space-y-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            {isArabic ? 'كلمة المرور القديمة الحالية' : 'Current Old Password'}
                          </label>
                          <div className="relative">
                            <input
                              type={showOldPassword ? 'text' : 'password'}
                              required
                              value={oldPasswordInput}
                              onChange={(e) => setOldPasswordInput(e.target.value)}
                              placeholder="••••••••"
                              className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left"
                            />
                            <button
                              type="button"
                              onClick={() => setShowOldPassword(!showOldPassword)}
                              tabIndex={-1}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                              title={showOldPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                            >
                              {showOldPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            {isArabic ? 'كلمة المرور الجديدة (6 أحرف على الأقل)' : 'New Password (6+ chars)'}
                          </label>
                          <div className="relative">
                            <input
                              type={showNewPassword ? 'text' : 'password'}
                              required
                              minLength={6}
                              value={newPasswordInput}
                              onChange={(e) => setNewPasswordInput(e.target.value)}
                              placeholder="••••••••"
                              className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left"
                            />
                            <button
                              type="button"
                              onClick={() => setShowNewPassword(!showNewPassword)}
                              tabIndex={-1}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                              title={showNewPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                            >
                              {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                            {isArabic ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                          </label>
                          <div className="relative">
                            <input
                              type={showConfirmPassword ? 'text' : 'password'}
                              required
                              minLength={6}
                              value={confirmPasswordInput}
                              onChange={(e) => setConfirmPasswordInput(e.target.value)}
                              placeholder="••••••••"
                              className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left"
                            />
                            <button
                              type="button"
                              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                              tabIndex={-1}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                              title={showConfirmPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                            >
                              {showConfirmPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        <AntiBotChallenge
                          lang={lang}
                          onVerified={(ok) => setIsPasswordChangeBotVerified(ok)}
                          className="my-1"
                        />

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="submit"
                            disabled={passwordLoading || !isPasswordChangeBotVerified}
                            className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs cursor-pointer shadow-xs"
                          >
                            {passwordLoading
                              ? (isArabic ? 'جارٍ التحديث...' : 'Updating...')
                              : (isArabic ? 'تحديث كلمة المرور' : 'Update Password')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsEditingPassword(false)}
                            className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                          >
                            {isArabic ? 'إلغاء' : 'Cancel'}
                          </button>
                        </div>
                      </form>
                    ) : (
                      /* Method 2: Forgot Password via Email OTP */
                      <div className="space-y-2.5">
                        {!forgotOtpSent ? (
                          <div className="space-y-3">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {isArabic
                                ? `سيتم إرسال كود تحقق مؤلف من 6 أرقام إلى بريدك الإلكتروني المسجل (${authUser.email}) لتأكيد هويتك وتعيين كلمة سر جديدة.`
                                : `A 6-digit verification code will be sent to (${authUser.email}) to verify your identity.`}
                            </p>

                            <button
                              type="button"
                              onClick={handleSendPasswordResetOtp}
                              disabled={passwordLoading || resetOtpCooldown > 0}
                              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs cursor-pointer shadow-xs flex items-center justify-center gap-1.5 transition-all"
                            >
                              <Mail className="w-3.5 h-3.5" />
                              <span>
                                {passwordLoading
                                  ? (isArabic ? 'جارٍ الإرسال...' : 'Sending...')
                                  : resetOtpCooldown > 0
                                  ? (isArabic ? `إعادة الإرسال بعد (00:${resetOtpCooldown < 10 ? '0' : ''}${resetOtpCooldown})` : `Resend in (00:${resetOtpCooldown < 10 ? '0' : ''}${resetOtpCooldown})`)
                                  : (isArabic ? 'إرسال كود التحقق للايميل' : 'Send Code to Email')}
                              </span>
                            </button>
                          </div>
                        ) : (
                          <form onSubmit={handleResetPasswordWithOtp} className="space-y-2.5 animate-in fade-in">
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {isArabic ? 'رمز التحقق (6 أرقام من بريدك)' : '6-digit OTP Code'}
                              </label>
                              <input
                                type="text"
                                required
                                maxLength={6}
                                value={forgotOtpInput}
                                onChange={(e) => setForgotOtpInput(e.target.value.replace(/\D/g, ''))}
                                placeholder="••••••"
                                className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                              />
                            </div>

                            {/* Resend OTP Section */}
                            <div className="flex items-center justify-between text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30">
                              <span className="text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                                {isArabic ? 'لم يصلك رمز التحقق؟' : "Didn't receive the code?"}
                              </span>
                              <button
                                type="button"
                                onClick={handleSendPasswordResetOtp}
                                disabled={passwordLoading || resetOtpCooldown > 0}
                                className="text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-200 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed text-xs transition-colors"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${passwordLoading ? 'animate-spin' : ''}`} />
                                <span>
                                  {resetOtpCooldown > 0
                                    ? (isArabic ? `إعادة الإرسال بعد (${resetOtpCooldown} ث)` : `Resend in (${resetOtpCooldown}s)`)
                                    : (isArabic ? 'إعادة إرسال الرمز الآن' : 'Resend Code Now')}
                                </span>
                              </button>
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {isArabic ? 'كلمة المرور الجديدة (6 أحرف على الأقل)' : 'New Password (6+ chars)'}
                              </label>
                              <div className="relative">
                                <input
                                  type={showNewPassword ? 'text' : 'password'}
                                  required
                                  minLength={6}
                                  value={newPasswordInput}
                                  onChange={(e) => setNewPasswordInput(e.target.value)}
                                  placeholder="••••••••"
                                  className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowNewPassword(!showNewPassword)}
                                  tabIndex={-1}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                                  title={showNewPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                                >
                                  {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                </button>
                              </div>
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {isArabic ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                              </label>
                              <div className="relative">
                                <input
                                  type={showConfirmPassword ? 'text' : 'password'}
                                  required
                                  minLength={6}
                                  value={confirmPasswordInput}
                                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                                  placeholder="••••••••"
                                  className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                  tabIndex={-1}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                                  title={showConfirmPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                                >
                                  {showConfirmPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="submit"
                                disabled={passwordLoading || forgotOtpInput.trim().length < 4}
                                className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shadow-xs"
                              >
                                {passwordLoading
                                  ? (isArabic ? 'جارٍ الحفظ...' : 'Saving...')
                                  : (isArabic ? 'تأكيد وحفظ كلمة السر' : 'Confirm & Save')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setForgotOtpSent(false)}
                                className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                              >
                                {isArabic ? 'رجوع' : 'Back'}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Logout Button */}
          <button
            type="button"
            onClick={() => setShowLogoutModal(true)}
            className="w-full py-2.5 rounded-2xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>{isArabic ? 'تسجيل الخروج من الحساب' : 'Logout of Account'}</span>
          </button>
        </div>
      )}

      {/* SECTION 2: ACCOUNTS */}
      {activeSection === 'ACCOUNTS' && (
        <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isArabic ? 'إدارة وتعدد الحسابات' : 'Multi-Account Management'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isArabic ? 'كل حساب له معاملاته وديونه المستقلة تماماً' : 'Each account has its own isolated ledger'}
              </p>
            </div>
            {!isAddingAccount && (
              <button
                type="button"
                onClick={() => setIsAddingAccount(true)}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 transition-all cursor-pointer shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isArabic ? 'حساب جديد' : 'New Account'}</span>
              </button>
            )}
          </div>

          {/* Add Account Form - Full Registration */}
          {isAddingAccount && (
            <form onSubmit={handleCreateNewAccount} className="p-4 rounded-3xl bg-slate-50 dark:bg-[#161B28] border-2 border-emerald-500/30 dark:border-emerald-500/30 space-y-3.5 animate-in fade-in shadow-md">
              <div className="flex items-center justify-between pb-1 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <User className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      {isArabic ? 'تسجيل حساب جديد بالكامل' : 'Register Full New Account'}
                    </h4>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      {isArabic ? 'سجل باسم ويوزر نيم وبريد وباسوورد مستقل تماماً' : 'Independent name, username, email & password'}
                    </p>
                  </div>
                </div>
              </div>

              {newAccError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{newAccError}</span>
                </div>
              )}

              {/* 1. Full Name */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                  <span>{isArabic ? 'الاسم الكامل للحساب (2-50 حرفاً)' : 'Full Account Name (2-50 chars)'}</span>
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    required
                    maxLength={50}
                    value={newAccName}
                    onChange={(e) => setNewAccName(e.target.value)}
                    placeholder={isArabic ? 'مثال: أحمد للتجارة، حساب السفر...' : 'e.g. Ahmad Trading, Travel Account...'}
                    className="w-full pl-3 pr-8 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-semibold focus:outline-none focus:border-emerald-500"
                  />
                  <User className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
              </div>

              {/* 2. Username */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                    <span>{isArabic ? 'اسم المستخدم (User)' : 'Username'}</span>
                    <span className="text-rose-500">*</span>
                  </label>
                </div>
                <div className="relative">
                  <input
                    type="text"
                    required
                    maxLength={25}
                    dir="ltr"
                    value={newAccUsername}
                    onChange={(e) => {
                      const val = e.target.value.toLowerCase().replace(/[^a-zA-Z0-9._]/g, '');
                      setNewAccUsername(val);
                      if (newAccFieldErrors.username) {
                        setNewAccFieldErrors((prev) => ({ ...prev, username: undefined }));
                      }
                      if (newAccError) setNewAccError(null);
                    }}
                    placeholder="e.g. ahmad_store2"
                    className={`w-full pl-3 pr-8 py-2 rounded-xl border text-xs font-mono font-semibold text-left focus:outline-none transition-all ${
                      newAccUsernameStatus === 'TAKEN' || newAccFieldErrors.username
                        ? 'border-rose-500 bg-rose-50/70 dark:bg-rose-950/20 text-rose-900 dark:text-rose-100 focus:border-rose-500'
                        : newAccUsernameStatus === 'AVAILABLE'
                        ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/20 text-emerald-900 dark:text-emerald-100 focus:border-emerald-500'
                        : newAccUsernameStatus === 'CHECKING'
                        ? 'border-indigo-400/80 bg-white dark:bg-[#121622] focus:border-indigo-500'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121622] text-slate-900 dark:text-white focus:border-emerald-500'
                    }`}
                  />
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center pointer-events-none z-10">
                    {newAccUsernameStatus === 'CHECKING' && (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin" />
                    )}
                    {newAccUsernameStatus === 'TAKEN' && (
                      <X className="w-3.5 h-3.5 text-rose-500 stroke-[2.5]" />
                    )}
                    {newAccUsernameStatus === 'AVAILABLE' && (
                      <Check className="w-3.5 h-3.5 text-emerald-500 stroke-[3]" />
                    )}
                    {newAccUsernameStatus === 'IDLE' && (
                      <AtSign className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </div>
                </div>

                {/* Live verification status or error message */}
                {(newAccUsernameStatus === 'TAKEN' || newAccFieldErrors.username) && (
                  <p className="text-[10px] text-rose-500 flex items-center gap-1 font-semibold">
                    <X className="w-3 h-3 flex-shrink-0" />
                    <span>{newAccUsernameMsg || newAccFieldErrors.username}</span>
                  </p>
                )}
                {newAccUsernameStatus === 'AVAILABLE' && (
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-semibold">
                    <Check className="w-3 h-3 flex-shrink-0 stroke-[2.5]" />
                    <span>{newAccUsernameMsg || (isArabic ? 'اسم المستخدم متاح' : 'Username is available')}</span>
                  </p>
                )}
                {newAccUsernameStatus === 'CHECKING' && (
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1 font-medium">
                    <Loader2 className="w-3 h-3 animate-spin flex-shrink-0 text-indigo-500" />
                    <span>{isArabic ? 'جارٍ التحقق من السيرفر مباشرة...' : 'Checking server availability directly...'}</span>
                  </p>
                )}
              </div>

              {/* 3. Email */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                    <span>{isArabic ? 'البريد الإلكتروني' : 'Email'}</span>
                    <span className="text-rose-500">*</span>
                  </label>
                </div>
                <div className="relative">
                  <input
                    type="email"
                    required
                    maxLength={128}
                    dir="ltr"
                    value={newAccEmail}
                    onChange={(e) => setNewAccEmail(e.target.value)}
                    placeholder="user@example.com"
                    className={`w-full pl-3 pr-8 py-2 rounded-xl bg-white dark:bg-[#121622] border text-xs font-mono font-semibold text-left focus:outline-none ${
                      newAccFieldErrors.email
                        ? 'border-rose-500 text-rose-600'
                        : 'border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:border-emerald-500'
                    }`}
                  />
                  <Mail className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                {newAccFieldErrors.email && (
                  <p className="text-[10px] text-rose-500 font-medium">{newAccFieldErrors.email}</p>
                )}
              </div>

              {/* 4. Password */}
              <div className="space-y-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                  <span>{isArabic ? 'كلمة المرور (8-64 خانة أحرف وأرقام)' : 'Password (8-64 chars letters & numbers)'}</span>
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showNewAccPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={64}
                    dir="ltr"
                    value={newAccPassword}
                    onChange={(e) => setNewAccPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-3 pr-9 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewAccPassword(!showNewAccPassword)}
                    tabIndex={-1}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer p-1"
                    title={showNewAccPassword ? (isArabic ? 'إخفاء كلمة المرور' : 'Hide password') : (isArabic ? 'إظهار كلمة المرور' : 'Show password')}
                  >
                    {showNewAccPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {newAccFieldErrors.password && (
                  <p className="text-[10px] text-rose-500 font-medium">{newAccFieldErrors.password}</p>
                )}
              </div>

              {/* 5. Phone & Age (Optional) */}
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'الهاتف (اختياري 7-15 رقماً)' : 'Phone (opt 7-15 digits)'}
                  </label>
                  <input
                    type="tel"
                    maxLength={20}
                    value={newAccPhone}
                    onChange={(e) => setNewAccPhone(e.target.value)}
                    placeholder="+961..."
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-left focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'العمر (اختياري 8-100)' : 'Age (opt 8-100)'}
                  </label>
                  <input
                    type="number"
                    min="8"
                    max="100"
                    value={newAccAge}
                    onChange={(e) => setNewAccAge(e.target.value)}
                    placeholder="25"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* 6. Avatar Color Selection */}
              <div className="space-y-1.5 pt-0.5">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'اللون الرمزي للحساب' : 'Account Avatar Color'}
                </label>
                <div className="flex items-center gap-2">
                  {AVATAR_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewAccColor(c)}
                      className={`w-7 h-7 rounded-xl bg-gradient-to-br ${c} transition-all cursor-pointer flex items-center justify-center ${
                        newAccColor === c ? 'ring-2 ring-emerald-500 ring-offset-2 dark:ring-offset-[#121622] scale-110 shadow-sm' : 'opacity-80 hover:opacity-100'
                      }`}
                    >
                      {newAccColor === c && <Check className="w-3.5 h-3.5 text-white" />}
                    </button>
                  ))}
                </div>
              </div>

              {/* In-App Randomized Anti-Bot Challenge for Sub-Account */}
              <AntiBotChallenge
                lang={lang}
                onVerified={(ok) => setIsNewAccountBotVerified(ok)}
                className="my-1"
              />

              {/* 6. Action Buttons */}
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="submit"
                  disabled={newAccLoading || !isNewAccountBotVerified}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {newAccLoading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{isArabic ? 'جارٍ التحقق والتسجيل بالسيرفر...' : 'Registering on server...'}</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      <span>{isArabic ? 'تسجيل وإنشاء الحساب بالسيرفر' : 'Register & Create Account'}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={newAccLoading}
                  onClick={() => {
                    setIsAddingAccount(false);
                    setNewAccError(null);
                    setNewAccFieldErrors({});
                  }}
                  className="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold transition-colors cursor-pointer"
                >
                  {isArabic ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            </form>
          )}

          {/* Accounts List */}
          <div className="space-y-2">
            {(accounts || [])
              .filter((acc): acc is UserAccount => Boolean(acc && acc.id))
              .map((acc) => {
                const isCurrent = Boolean(activeAccount && acc.id === activeAccount.id);
                const isAccVerified = checkAccountVerified(acc);

                return (
                  <div
                    key={acc.id}
                  className={`p-3.5 rounded-2xl border flex items-center justify-between transition-all ${
                    isCurrent
                      ? 'border-emerald-500 bg-emerald-500/10 dark:bg-emerald-500/15'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161B28]'
                  }`}
                >
                  <div
                    onClick={() => {
                      if (acc.mode === 'ONLINE' && !isAccVerified) {
                        onUpdateAccount(acc.id, { mode: 'OFFLINE' });
                        onShowToast(
                          isArabic
                            ? '⚠️ هذا الحساب غير موثق؛ تم تفعيل وضع الأوفلاين وتقييد الميزات السحابية حتى توثيق الجيميل.'
                            : '⚠️ Account is unverified; operating in Offline mode until email is verified.'
                        );
                      }
                      onSwitchAccount(acc.id);
                    }}
                    className="flex items-center gap-3 cursor-pointer flex-1 min-w-0"
                  >
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-xs shadow-xs flex-shrink-0 overflow-hidden"
                    >
                      {acc.avatarImage ? (
                        <img src={acc.avatarImage} alt={acc.name} className="w-full h-full object-cover rounded-xl" />
                      ) : (
                        <div
                          className={`w-full h-full rounded-xl bg-gradient-to-br ${
                            acc.avatarColor || AVATAR_COLORS[0]
                          } flex items-center justify-center`}
                        >
                          {formatAccountName(acc.name, lang).charAt(0).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {formatAccountName(acc.name, lang)}
                        </h4>
                        {isCurrent && (
                          <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-emerald-500 text-white">
                            {isArabic ? 'النشط حالياً' : 'Active'}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        {acc.username && (
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold font-mono">
                            @{acc.username.replace(/^@+/, '')}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {acc.mode === 'ONLINE'
                            ? isArabic ? 'أونلاين (سحابي متزامن)' : 'Online'
                            : isArabic ? 'أوفلاين (محلي منفصل)' : 'Offline'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Mode switcher toggle inside current account */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const targetMode = acc.mode === 'ONLINE' ? 'OFFLINE' : 'ONLINE';
                        if (targetMode === 'ONLINE' && !isAccVerified) {
                          onShowToast(
                            isArabic
                              ? '⚠️ غير مسموح بتفعيل وضع الأونلاين لهذا الحساب قبل توثيق بريد الجيميل الخاص به.'
                              : '⚠️ Online mode is only selectable if this account is fully verified.'
                          );
                          return;
                        }
                        onUpdateAccount(acc.id, { mode: targetMode });
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer flex items-center gap-1 ${
                        acc.mode === 'ONLINE'
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                      title={isArabic ? 'التحويل بين أوفلاين وأونلاين' : 'Toggle mode'}
                    >
                      <span>{acc.mode === 'ONLINE' ? 'Online' : 'Offline'}</span>
                      {acc.mode === 'OFFLINE' && !isAccVerified && (
                        <Lock className="w-2.5 h-2.5 text-amber-500" />
                      )}
                    </button>

                    {/* Delete button (if more than 1) */}
                    {!isCurrent && accounts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setAccountToDelete(acc)}
                        className="p-1.5 text-slate-400 hover:text-rose-500 transition-colors rounded-lg"
                        title={isArabic ? 'حذف الحساب' : 'Delete Account'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Account Deletion Confirmation Modal */}
          {accountToDelete && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
              <div
                dir={isArabic ? 'rtl' : 'ltr'}
                className="w-full max-w-sm p-6 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl text-center space-y-4 animate-in fade-in zoom-in-95 duration-150"
              >
                <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto">
                  <Trash2 className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="text-base font-bold text-slate-900 dark:text-white">
                    {isArabic ? 'تأكيد حذف الحساب' : 'Confirm Delete Account'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                    {isArabic
                      ? `هل أنت متأكد من حذف الحساب "${accountToDelete.name}"؟ سيتم حذف جميع بيانات وسجلات هذا الحساب.`
                      : `Are you sure you want to delete "${accountToDelete.name}"? All records for this account will be removed.`}
                  </p>
                </div>
                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAccountToDelete(null)}
                    className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                  >
                    {isArabic ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = accountToDelete.id;
                      setAccountToDelete(null);
                      onDeleteAccount(id);
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-rose-500 hover:bg-rose-600 text-white shadow-sm transition-colors"
                  >
                    {isArabic ? 'نعم، حذف الحساب' : 'Delete Account'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: DEVICE SECURITY (Local strictly to phone!) */}
      {activeSection === 'SECURITY' && (
        <>
        <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isArabic ? 'أمان وقفل الهاتف' : 'Device Passcode & Lock'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isArabic
                  ? 'يُحفظ محلياً على هاتفك فقط ولا يرسل للسيرفر نهائياً'
                  : 'Kept strictly local on device hardware, never sent to server'}
              </p>
            </div>
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>

          {securityStep === 'main' ? (
            <div className="space-y-3.5">
              {/* Toggle App Lock On/Off */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <KeyRound className="w-5 h-5 text-emerald-500 flex-shrink-0" />
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      {isArabic ? 'قفل التطبيق' : 'App Passcode Lock'}
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {security.isEnabled
                        ? isArabic
                          ? security.method === 'pattern' ? 'مفعل (نمط)' : 'مفعل (رمز PIN)'
                          : security.method === 'pattern' ? 'Active (Pattern)' : 'Active (PIN)'
                        : isArabic ? 'معطل حالياً' : 'Disabled'}
                    </p>
                  </div>
                </div>

                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={security.isEnabled}
                    onChange={(e) => handleToggleLock(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                </label>
              </div>

              {security.isEnabled && (
                <>
                  {/* Lock Methods: PIN vs Pattern */}
                  <div className="grid grid-cols-2 gap-2 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        setSecurityStep('setup-pin');
                        setPinInput('');
                        setPinConfirm('');
                        setIsConfirmingPin(false);
                      }}
                      className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 transition-all cursor-pointer ${
                        security.method === 'pin'
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <Lock className="w-5 h-5" />
                      <span>{isArabic ? 'رمز PIN (4 أرقام)' : 'PIN Code (4 digits)'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSecurityStep('setup-pattern');
                        setPatternInput([]);
                        setIsConfirmingPattern(false);
                      }}
                      className={`p-3 rounded-2xl border flex flex-col items-center gap-1.5 transition-all cursor-pointer ${
                        security.method === 'pattern'
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <Grid className="w-5 h-5" />
                      <span>{isArabic ? 'نمط النقاط (Pattern)' : 'Pattern Dots'}</span>
                    </button>
                  </div>

                  {/* Immediate Lock Action */}
                  <button
                    type="button"
                    onClick={onLockNow}
                    className="w-full py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-xs"
                  >
                    <Lock className="w-3.5 h-3.5 text-emerald-400" />
                    <span>{isArabic ? 'قفل التطبيق الآن وتجربة الفتح' : 'Lock App Immediately'}</span>
                  </button>
                </>
              )}
            </div>
          ) : securityStep === 'setup-pin' ? (
            <div className="space-y-4 p-4 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-center animate-in fade-in">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                {!isConfirmingPin
                  ? isArabic ? 'أدخل رمز PIN الجديد (4 أرقام)' : 'Enter New 4-Digit PIN'
                  : isArabic ? 'أعد إدخال رمز PIN للتأكيد' : 'Confirm 4-Digit PIN'}
              </h4>

              <div className="flex justify-center gap-3 my-2">
                {[0, 1, 2, 3].map((i) => {
                  const val = !isConfirmingPin ? pinInput[i] : pinConfirm[i];
                  return (
                    <div
                      key={i}
                      className={`w-3.5 h-3.5 rounded-full transition-all ${
                        val ? 'bg-emerald-500 scale-110' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    />
                  );
                })}
              </div>

              {errorMsg && (
                <p className="text-xs text-rose-500 font-semibold">{errorMsg}</p>
              )}

              <div className="max-w-[240px] mx-auto">
                <PinKeypad
                  pin={!isConfirmingPin ? pinInput : pinConfirm}
                  onKeyPress={handlePinDigit}
                  onDelete={() => {
                    setErrorMsg('');
                    if (!isConfirmingPin) {
                      setPinInput((p) => p.slice(0, -1));
                    } else {
                      setPinConfirm((p) => p.slice(0, -1));
                    }
                  }}
                />
              </div>

              <button
                type="button"
                onClick={() => setSecurityStep('main')}
                className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                {isArabic ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          ) : (
            <div className="space-y-4 p-4 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-center animate-in fade-in">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                {!isConfirmingPattern
                  ? isArabic ? 'ارسم نمط القفل الجديد (وصل 4 نقاط على الأقل)' : 'Draw New Pattern (4+ dots)'
                  : isArabic ? 'أعد رسم النمط للتأكيد' : 'Confirm Pattern'}
              </h4>

              {errorMsg && (
                <p className="text-xs text-rose-500 font-semibold">{errorMsg}</p>
              )}

              <div className="flex justify-center my-2">
                <PatternLock
                  onComplete={handlePatternComplete}
                  disabled={false}
                />
              </div>

              <button
                type="button"
                onClick={() => setSecurityStep('main')}
                className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                {isArabic ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          )}
        </div>



        </>
      )}

      {/* Logout Confirmation Modal */}
      <LogoutConfirmModal
        isOpen={showLogoutModal}
        onClose={() => setShowLogoutModal(false)}
        onConfirm={() => {
          setShowLogoutModal(false);
          onLogout();
        }}
        lang={lang}
        userName={authUser?.name || activeAccount.name}
      />
    </div>
  );
};
