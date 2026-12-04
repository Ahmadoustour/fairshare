import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  Shield,
  ShieldCheck,
  Lock,
  KeyRound,
  Grid,
  Layers,
  UserPlus,
  LogIn,
  Camera,
  Trash2,
  LogOut,
  Mail,
  AlertCircle,
  CheckCircle2,
  Check,
  Edit2,
  AtSign,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Loader2,
  Download,
  Fingerprint,
} from 'lucide-react';
import { UserAccount, Contact, Transaction } from '../types';
import { SecurityConfig, storageService } from '../services/storageService';
import { AuthUser, apiService, saveRegisteredUser, freeEmailFromLocalRegistries } from '../services/apiService';

import { areEmailsEqual } from '../utils/canonicalEmail';
import { Language, formatAccountName, translateServerMessage } from '../utils/translations';
import { notificationService } from '../services/notificationService';
import { buildAccountPreDeleteBackupPayload } from '../utils/safeExport';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';
import { LogoutConfirmModal } from './LogoutConfirmModal';
import { safeString } from '../utils/safeString';
import { CooldownStorage } from '../utils/cooldown';
import { compressImageFileToBase64 } from '../utils/imageUtils';
import { AntiBotChallenge } from './AntiBotChallenge';
import { hashLockSecret, registerBiometricCredential } from '../utils/biometrics';
import {
  UNIFIED_AVATAR_COLORS,
  DEFAULT_AVATAR_COLOR,
  getAvatarBgClass,
  isAvatarColorSelected,
} from '../utils/avatarColors';
import {
  isValidEmailFormat,
  isDisposableEmailClient,
  validatePasswordClient as validatePasswordFmt,
  normalizeOtpDigits,
  formatOtpCountdown,
} from '../utils/authValidation';

interface AccountSecurityViewProps {
  authUser: AuthUser | null;
  onUpdateAuthUser?: (updated: AuthUser) => void;
  accounts: UserAccount[];
  activeAccount: UserAccount;
  onUpdateAccount: (id: string, updates: Partial<UserAccount>, options?: { skipServerProfileSync?: boolean }) => void;
  onSwitchAccount: (id: string) => void;
  onOpenAddAccount?: (mode?: 'LOGIN' | 'REGISTER') => void;
  onDeleteAccount: (
    id: string,
    credentials?: { password?: string; otp?: string; totpCode?: string }
  ) => Promise<{ success: boolean; error?: string; otpLocked?: boolean; otpExpired?: boolean; requires2FA?: boolean } | void> | void;
  security: SecurityConfig;
  onSaveSecurity: (updatedSecurity: SecurityConfig) => void;
  onLogout: () => void;
  contacts: Contact[];
  transactions: Transaction[];
  walletCash: number;
  onShowToast: (msg: string) => void;
  lang: Language;
  autoOpenVerifyEmail?: boolean;
  initialSection?: 'PROFILE' | 'ACCOUNTS' | 'SECURITY';
  onSectionChange?: (section: 'PROFILE' | 'ACCOUNTS' | 'SECURITY') => void;
  initialEditingPassword?: boolean;
  initialEditingProfile?: boolean;
}

export const AccountSecurityView: React.FC<AccountSecurityViewProps> = ({
  authUser,
  onUpdateAuthUser,
  accounts,
  activeAccount,
  onUpdateAccount,
  onSwitchAccount,
  onOpenAddAccount,
  onDeleteAccount,
  security,
  onSaveSecurity,
  onLogout,
  contacts,
  transactions,
  walletCash,
  onShowToast,
  lang,
  autoOpenVerifyEmail,
  initialSection = 'PROFILE',
  onSectionChange,
  initialEditingPassword = false,
  initialEditingProfile = false,
}) => {
  const isArabic = lang === 'ar';

  // Sub-tabs inside Account & Security
  const [activeSection, setActiveSectionState] = useState<'PROFILE' | 'ACCOUNTS' | 'SECURITY'>(initialSection);
  useEffect(() => {
    setActiveSectionState(initialSection);
  }, [initialSection]);
  const setActiveSection = (sec: 'PROFILE' | 'ACCOUNTS' | 'SECURITY') => {
    setActiveSectionState(sec);
    onSectionChange?.(sec);
  };

  // Profile Edit State
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [accountToDelete, setAccountToDelete] = useState<UserAccount | null>(null);
  const [delPreflightLoading, setDelPreflightLoading] = useState(false);
  const [delPreflight, setDelPreflight] = useState<{
    canDelete: boolean;
    hasPassword?: boolean;
    hasVerifiedEmail?: boolean;
    twoFactorEnabled?: boolean;
    blockers?: {
      unsettledDebts?: number;
      unsettledCurrencies?: { currency: string; netAmount: number }[];
      unsettledCashflows?: number;
      pendingTransactions?: number;
      pendingFriendRequests?: number;
    };
    error?: string;
  } | null>(null);
  const [delPassword, setDelPassword] = useState('');
  const [delShowPassword, setDelShowPassword] = useState(false);
  const [delOtpSent, setDelOtpSent] = useState(false);
  const [delOtp, setDelOtp] = useState('');
  const [delOtpLoading, setDelOtpLoading] = useState(false);
  const [delOtpCooldown, setDelOtpCooldown] = useState(0);
  const [delTotpCode, setDelTotpCode] = useState('');
  const [delRequires2FA, setDelRequires2FA] = useState(false);
  const [delSubmitting, setDelSubmitting] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);

  const resolveDeleteTargetIds = (acc?: UserAccount | null) => {
    if (!acc) return { userId: '', email: '', username: '' };
    const isActiveOrPlaceholder = Boolean(
      authUser && (acc.id === activeAccount?.id || acc.id === 'acc_current' || acc.id === 'acc_main' || acc.id === authUser.id)
    );
    return {
      userId: (isActiveOrPlaceholder ? authUser!.id : acc.id) || '',
      email: (acc.email || (isActiveOrPlaceholder ? authUser?.email : '') || '').trim().toLowerCase(),
      username: (acc.username || (isActiveOrPlaceholder ? authUser?.username : '') || '').trim().toLowerCase().replace(/^@+/, ''),
    };
  };

  const getDelCd = (acc?: UserAccount | null) => {
    const t = resolveDeleteTargetIds(acc || accountToDelete);
    return Math.max(
      t.userId ? CooldownStorage.get('delete_account_' + t.userId) : 0,
      t.email ? CooldownStorage.get('delete_account_' + t.email) : 0,
      t.username ? CooldownStorage.get('delete_account_' + t.username) : 0
    );
  };

  const setDelCdStorage = (seconds: number, acc?: UserAccount | null) => {
    const t = resolveDeleteTargetIds(acc || accountToDelete);
    if (seconds > 0) {
      if (t.userId) CooldownStorage.set('delete_account_' + t.userId, seconds);
      if (t.email) CooldownStorage.set('delete_account_' + t.email, seconds);
      if (t.username) CooldownStorage.set('delete_account_' + t.username, seconds);
    } else {
      if (t.userId) CooldownStorage.clear('delete_account_' + t.userId);
      if (t.email) CooldownStorage.clear('delete_account_' + t.email);
      if (t.username) CooldownStorage.clear('delete_account_' + t.username);
    }
    setDelOtpCooldown(Math.max(0, Math.floor(seconds)));
  };

  useEffect(() => {
    if (delOtpCooldown <= 0) return;
    const timer = setInterval(() => {
      setDelOtpCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && accountToDelete) {
          const t = resolveDeleteTargetIds(accountToDelete);
          if (t.userId) CooldownStorage.clear('delete_account_' + t.userId);
          if (t.email) CooldownStorage.clear('delete_account_' + t.email);
          if (t.username) CooldownStorage.clear('delete_account_' + t.username);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [delOtpCooldown, accountToDelete?.id, authUser?.id]);

  useEffect(() => {
    setDelPassword('');
    setDelShowPassword(false);
    const initialDelCd = getDelCd(accountToDelete);
    setDelOtpCooldown(initialDelCd);
    setDelOtpSent(initialDelCd > 0);
    setDelOtp('');
    setDelOtpLoading(false);
    setDelTotpCode('');
    setDelRequires2FA(false);
    setDelSubmitting(false);
    setDelError(null);
    setDelPreflight(null);
  }, [accountToDelete?.id]);

  useEffect(() => {
    if (!accountToDelete) return;
    const targetIds = resolveDeleteTargetIds(accountToDelete);
    const isServerBacked = Boolean(
      targetIds.username ||
      targetIds.email ||
      (targetIds.userId && targetIds.userId !== 'acc_current' && targetIds.userId !== 'acc_main')
    );
    if (!isServerBacked) {
      setDelPreflight({ canDelete: true, hasPassword: false, hasVerifiedEmail: false, twoFactorEnabled: false });
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setDelPreflight({
        canDelete: false,
        error: isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.',
      });
      return;
    }

    let cancelled = false;
    setDelPreflightLoading(true);
    apiService
      .checkAccountDeletionPreflight({
        userId: targetIds.userId,
        email: targetIds.email || undefined,
        username: targetIds.username || undefined,
        lang,
      })
      .then((res) => {
        if (cancelled) return;
        const twoFaReq = Boolean(res?.twoFactorEnabled || (authUser?.twoFactorEnabled && String(targetIds.userId) === String(authUser.id)));
        setDelRequires2FA(twoFaReq);
        setDelPreflight({
          canDelete: Boolean(res?.canDelete),
          hasPassword: res?.hasPassword,
          hasVerifiedEmail: res?.hasVerifiedEmail,
          twoFactorEnabled: twoFaReq,
          blockers: res?.blockerSummary || res?.blockers,
          error: res?.error,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setDelPreflight({
            canDelete: false,
            error: isArabic
              ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
              : 'Weak internet connection or unable to reach the server. Please try again.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setDelPreflightLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accountToDelete?.id, lang]);

  const handleExportSafeBackupBeforeDelete = () => {
    try {
      const exportPayload = buildAccountPreDeleteBackupPayload({
        account: accountToDelete,
        activeAccountId: activeAccount?.id,
        activeWalletCash: walletCash,
        activeContacts: contacts,
        activeTransactions: transactions,
        isArabic,
        getSettings: (accId, mode) => storageService.getSettings(accId, mode),
        getWalletCash: (accId, mode) => storageService.getWalletCash(accId, mode),
        getContacts: (accId, mode) => storageService.getContacts(accId, mode),
        getTransactions: (accId, mode) => storageService.getTransactions(accId, mode),
      });
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeSlug = String(accountToDelete?.username || accountToDelete?.name || 'account')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 32);
      a.download = `fairshare-backup-${safeSlug}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onShowToast(isArabic ? '✓ تم تصدير نسخة احتياطية للسجل بنجاح' : '✓ Backup exported successfully');
    } catch {
      onShowToast(isArabic ? 'تعذر تصدير النسخة الاحتياطية' : 'Could not export backup');
    }
  };
  const [isEditingProfile, setIsEditingProfile] = useState(initialEditingProfile);
  const [name, setName] = useState(activeAccount.name || '');
  const [phone, setPhone] = useState(activeAccount.phone || '');
  const [age, setAge] = useState<string>(activeAccount.age ? String(activeAccount.age) : '');
  const [avatarColor, setAvatarColor] = useState(activeAccount.avatarColor || DEFAULT_AVATAR_COLOR);
  const [avatarImage, setAvatarImage] = useState<string | undefined>(activeAccount.avatarImage);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);

  // Email Change State
  const [isEditingEmail, setIsEditingEmail] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailChangePassword, setEmailChangePassword] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpInput, setEmailOtpInput] = useState('');
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  // Biometric inline password verification state
  const [bioPasswordPrompt, setBioPasswordPrompt] = useState(false);
  const [bioPendingAction, setBioPendingAction] = useState<{ enable: boolean; credentialId?: string; publicKeySpki?: string } | null>(null);
  const [bioPasswordInput, setBioPasswordInput] = useState('');
  const [bioPasswordError, setBioPasswordError] = useState('');
  const [bioPasswordLoading, setBioPasswordLoading] = useState(false);

  // Server Lock (PIN / Pattern) sync password prompt state
  const [lockSyncPasswordPrompt, setLockSyncPasswordPrompt] = useState(false);
  const [lockSyncPendingPayload, setLockSyncPendingPayload] = useState<{
    serverPayload: { pinCode?: string; patternPath?: number[] };
    localConfig: SecurityConfig;
    toastMessage: string;
  } | null>(null);
  const [lockSyncPasswordInput, setLockSyncPasswordInput] = useState('');
  const [lockSyncPasswordError, setLockSyncPasswordError] = useState('');
  const [lockSyncLoading, setLockSyncLoading] = useState(false);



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
  const [emailChangeBotToken, setEmailChangeBotToken] = useState<string | undefined>(undefined);
  const [emailChangeBotChallengeKey, setEmailChangeBotChallengeKey] = useState(0);
  const [isPasswordChangeBotVerified, setIsPasswordChangeBotVerified] = useState(false);
  const [passwordChangeBotToken, setPasswordChangeBotToken] = useState<string | undefined>(undefined);
  const [passwordChangeBotChallengeKey, setPasswordChangeBotChallengeKey] = useState(0);

  // Post-Login Email Verification State (with auto-open support)
  const [isVerifyingEmail, setIsVerifyingEmail] = useState(() => Boolean(autoOpenVerifyEmail && !authUser?.emailVerified));

  useEffect(() => {
    if (autoOpenVerifyEmail && !authUser?.emailVerified) {
      setIsVerifyingEmail(true);
    }
  }, [autoOpenVerifyEmail, authUser?.emailVerified]);
  const [verifyOtpSent, setVerifyOtpSent] = useState(() => getVerifyCd() > 0);
  const [verifyOtpInput, setVerifyOtpInput] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyResendCooldown, setVerifyResendCooldown] = useState(getVerifyCd);
  const [resetOtpCooldown, setResetOtpCooldown] = useState(getResetCd);

  // Sync timers whenever authUser changes
  useEffect(() => {
    const nextEmailCd = getEmailCd();
    const nextVerifyCd = getVerifyCd();
    const nextResetCd = getResetCd();
    setEmailResendCooldown(nextEmailCd);
    setVerifyResendCooldown(nextVerifyCd);
    setResetOtpCooldown(nextResetCd);
    if (nextVerifyCd > 0) setVerifyOtpSent(true);
    if (nextResetCd > 0) setForgotOtpSent(true);
  }, [authUser?.id, authUser?.email, authUser?.username]);

  // Countdown timer for email change OTP
  useEffect(() => {
    if (emailResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setEmailResendCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && authUser) {
          CooldownStorage.clear('email_change_' + authUser.id);
          CooldownStorage.clear('email_change_' + authUser.email);
          if (authUser.username) CooldownStorage.clear('email_change_' + authUser.username);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [emailResendCooldown, authUser?.id, authUser?.email, authUser?.username]);

  // Countdown timer for email verify OTP
  useEffect(() => {
    if (verifyResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setVerifyResendCooldown((prev) => {
        const next = prev > 0 ? prev - 1 : 0;
        if (next === 0 && authUser) {
          CooldownStorage.clear('email_verify_' + authUser.id);
          CooldownStorage.clear('email_verify_' + authUser.email);
          if (authUser.username) CooldownStorage.clear('email_verify_' + authUser.username);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [verifyResendCooldown, authUser?.id, authUser?.email, authUser?.username]);

  // Password Change State
  const [isEditingPassword, setIsEditingPassword] = useState(Boolean(initialEditingPassword));
  const [passwordChangeTab, setPasswordChangeTab] = useState<'DIRECT' | 'FORGOT_OTP'>('DIRECT');
  // Direct method
  const [oldPasswordInput, setOldPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [forgotOtpSent, setForgotOtpSent] = useState(() => getResetCd() > 0);
  const [forgotOtpInput, setForgotOtpInput] = useState('');
  const [passwordTotpCode, setPasswordTotpCode] = useState('');
  const [requiresPassword2FA, setRequiresPassword2FA] = useState(false);
  const [passwordStepUpPrompt, setPasswordStepUpPrompt] = useState(false);
  const [passwordStepUpPin, setPasswordStepUpPin] = useState('');
  const [passwordStepUpToken, setPasswordStepUpToken] = useState<string | undefined>(undefined);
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
          if (authUser.username) CooldownStorage.clear('password_reset_' + authUser.username);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [resetOtpCooldown, authUser?.id, authUser?.email, authUser?.username]);

  // Sync profile form when activeAccount updates
  useEffect(() => {
    setName(activeAccount.name || '');
    setPhone(activeAccount.phone || '');
    setAge(activeAccount.age ? String(activeAccount.age) : '');
    setAvatarColor(activeAccount.avatarColor || DEFAULT_AVATAR_COLOR);
    setAvatarImage(activeAccount.avatarImage);
  }, [activeAccount.id, activeAccount.name, activeAccount.phone, activeAccount.age, activeAccount.avatarColor, activeAccount.avatarImage]);

  // Format validation helpers (delegated to shared authValidation utility)
  const validatePasswordClient = (
    pwd: string,
    uName?: string,
    uEmail?: string
  ): { valid: boolean; message: string | null } => {
    const res = validatePasswordFmt(pwd, uName, uEmail, isArabic);
    return { valid: res.valid, message: res.message };
  };

  // Security Setup Modal State
  const [securityStep, setSecurityStep] = useState<'main' | 'setup-pin' | 'setup-pattern'>('main');
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [isConfirmingPin, setIsConfirmingPin] = useState(false);

  const [patternInput, setPatternInput] = useState<number[]>([]);
  const [isConfirmingPattern, setIsConfirmingPattern] = useState(false);
  const [patternAttemptKey, setPatternAttemptKey] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');

  // Save Profile Changes
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length < 2 || trimmedName.length > 50) {
      onShowToast(isArabic ? 'يجب أن يتراوح الاسم بين حرفين و50 حرفاً' : 'Name must be between 2 and 50 characters.');
      return;
    }

    const cleanPhone = phone.trim() || undefined;
    if (cleanPhone) {
      const digitsOnly = cleanPhone.replace(/\D/g, '');
      if (digitsOnly.length < 7 || digitsOnly.length > 15) {
        onShowToast(isArabic ? 'رقم الهاتف يجب أن يتكون من 7 إلى 15 رقماً' : 'Phone number must contain 7 to 15 digits.');
        return;
      }
    }

    let parsedAge: number | undefined = undefined;
    if (age) {
      const pAge = parseInt(age, 10);
      if (isNaN(pAge) || pAge < 8 || pAge > 100) {
        onShowToast(isArabic ? 'العمر يجب أن يكون رقماً صحيحاً بين 8 و 100 سنة' : 'Age must be a whole number between 8 and 100.');
        return;
      }
      parsedAge = pAge;
    }

    // 1. If user is logged in, sync to server first so server validation failures don't silently fake success
    if (authUser) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        onShowToast(
          isArabic
            ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
            : 'No internet connection. Please check your network and try again.'
        );
        return;
      }
      const targetUid = activeAccount.id || authUser.id;
      const res = await apiService.updateProfile({
        userId: targetUid || '',
        email: targetUid ? undefined : (authUser?.email || activeAccount.email),
        username: activeAccount.username || authUser?.username,
        name: trimmedName,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor,
        avatarImage: avatarImage || null,
      });

      if (!res.success) {
        onShowToast(
          translateServerMessage(res.error, lang) ||
            (isArabic
              ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
              : 'Weak internet connection or unable to reach the server. Please try again.')
        );
        return;
      }

      if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
        onUpdateAuthUser(res.user);
      }
    }

    // 2. Update active local sub-account
    onUpdateAccount(
      activeAccount.id,
      {
        name: trimmedName,
        phone: cleanPhone,
        age: parsedAge,
        avatarColor,
        avatarImage,
      },
      { skipServerProfileSync: Boolean(authUser) }
    );

    setIsEditingProfile(false);
    onShowToast(isArabic ? 'تم تحديث البيانات بنجاح ✓' : 'Profile updated successfully ✓');
  };

  const triggerPhotoUpload = () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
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
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (!file.type.startsWith('image/')) {
      onShowToast(isArabic ? 'يرجى اختيار ملف صورة صالح (JPEG, PNG, WebP)' : 'Please select a valid image file (JPEG, PNG, WebP)');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      onShowToast(isArabic ? 'حجم الصورة كبير جداً (الحد الأقصى 10 ميجابايت)' : 'Image too large (max 10MB)');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Double-check online status before processing & sending
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setIsUploadingPhoto(true);
    (async () => {
      try {
        // Optimized avatar compression: 200x200 square at 0.78 quality (~10-15KB base64)
        const compressed = await compressImageFileToBase64(file, 200, 0.78);

        // 1. Send directly to Server first (identify by userId so stale local email is never sent)
        const targetPhotoUid = activeAccount.id || authUser?.id || '';
        const res = await apiService.updateProfile({
          userId: targetPhotoUid,
          email: targetPhotoUid ? undefined : (authUser?.email || activeAccount.email),
          username: activeAccount.username || authUser?.username,
          name: activeAccount.name,
          avatarColor: activeAccount.avatarColor,
          avatarImage: compressed,
        });

        if (!res.success) {
          onShowToast(
            translateServerMessage(res.error, lang) ||
              (isArabic
                ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                : 'Weak internet connection or unable to reach the server. Please try again.')
          );
          return;
        }

        // 2. Only upon server confirmation, update active state and session
        setAvatarImage(compressed);
        onUpdateAccount(
          activeAccount.id,
          {
            avatarImage: compressed,
          },
          { skipServerProfileSync: true }
        );

        if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
          onUpdateAuthUser(res.user);
        }

        onShowToast(
          isArabic
            ? '✓ تم تحديث صورة البروفايل بنجاح'
            : '✓ Profile picture updated successfully'
        );
      } catch (err: any) {
        const msg = String(err?.message || '');
        if (msg === 'IMAGE_DECODE_ERROR') {
          onShowToast(isArabic ? 'تعذر قراءة ملف الصورة' : 'Could not read image file');
        } else if (msg === 'FILE_READ_ERROR') {
          onShowToast(isArabic ? 'تعذر تحميل الصورة' : 'Could not load image');
        } else {
          onShowToast(
            isArabic
              ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
              : 'Weak internet connection or unable to reach the server. Please try again.'
          );
        }
      } finally {
        setIsUploadingPhoto(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    })();
  };

  const handleRemovePhoto = async () => {
    // Strict Online Guard
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    try {
      const targetRemovePhotoUid = activeAccount.id || authUser?.id || '';
      const res = await apiService.updateProfile({
        userId: targetRemovePhotoUid,
        email: targetRemovePhotoUid ? undefined : (authUser?.email || activeAccount.email),
        username: activeAccount.username || authUser?.username,
        name: activeAccount.name,
        avatarColor: activeAccount.avatarColor,
        avatarImage: null,
      });

      if (!res.success) {
        onShowToast(
          translateServerMessage(res.error, lang) ||
            (isArabic
              ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
              : 'Weak internet connection or unable to reach the server. Please try again.')
        );
        return;
      }

      setAvatarImage(undefined);
      onUpdateAccount(
        activeAccount.id,
        {
          avatarImage: undefined,
        },
        { skipServerProfileSync: true }
      );

      if (res.user && onUpdateAuthUser && authUser?.id === activeAccount.id) {
        onUpdateAuthUser(res.user);
      }

      onShowToast(isArabic ? '✓ تمت إزالة صورة البروفايل' : '✓ Profile photo removed');
    } catch {
      onShowToast(
        isArabic
          ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
          : 'Weak internet connection or unable to reach the server. Please try again.'
      );
    }
  };

  const checkAccountVerified = (acc?: UserAccount | null) => {
    if (!acc) return false;
    if (authUser && authUser.id === acc.id) {
      return Boolean(authUser.emailVerified);
    }
    return Boolean(acc.emailVerified);
  };

  const resolveActiveEmail = (): string => {
    if (authUser && activeAccount?.id === authUser.id && authUser.email) {
      return authUser.email.trim().toLowerCase();
    }
    return (activeAccount?.email || authUser?.email || '').trim().toLowerCase();
  };

  // Handle Email Change - Step 1: 100% Server-Authoritative OTP Dispatch (zero localStorage gatekeeping)
  const handleSendEmailChangeOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmailError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();

    if (emailResendCooldown > 0) {
      setEmailError(
        isArabic
          ? `يرجى الانتظار ${emailResendCooldown} ثانية قبل إعادة طلب رمز جديد`
          : `Please wait ${emailResendCooldown}s before requesting a new code`
      );
      return;
    }

    const cleanNew = newEmailInput.trim().toLowerCase();
    if (!isValidEmailFormat(cleanNew)) {
      setEmailError(
        isArabic
          ? 'يرجى إدخال بريد إلكتروني صالح'
          : 'Please enter a valid email address.'
      );
      return;
    }

    if (isDisposableEmailClient(cleanNew)) {
      setEmailError(
        isArabic
          ? 'لا يُسمح باستخدام بريد إلكتروني مؤقت أو وهمي، يرجى استخدام بريد دائم.'
          : 'Disposable or temporary email addresses are not allowed. Please use a permanent email address.'
      );
      return;
    }

    if (!isEmailChangeBotVerified) {
      setEmailError(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot to continue.');
      return;
    }

    setEmailLoading(true);

    // 1. Fetch authoritative current email & verification status directly from the Server (/api/auth/me)
    const serverUser = await apiService.fetchServerUser(currentUserId, currentUsername);
    const currentEmail = (serverUser?.email || resolveActiveEmail()).trim().toLowerCase();
    const isAccountVerified = serverUser ? Boolean(serverUser.emailVerified) : checkAccountVerified(activeAccount);

    if (currentEmail && areEmailsEqual(cleanNew, currentEmail)) {
      setEmailLoading(false);
      setEmailError(isArabic ? 'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي' : 'New email matches your current email.');
      return;
    }

    // 2. Authoritative Server availability check before sending OTP
    try {
      const avail = await apiService.checkAvailability({
        email: cleanNew,
        userId: currentUserId,
        username: currentUsername,
        currentEmail: currentEmail,
        excludeEmail: currentEmail,
      });
      if (avail.serverVerified && avail.emailTaken) {
        setEmailLoading(false);
        const msg = isArabic
          ? 'هذا البريد الإلكتروني مستخدم لحساب آخر، يرجى استخدام بريد مختلف'
          : 'This email is already used by another account. Please use a different email.';
        setEmailError(msg);
        return;
      }
    } catch {}

    const isUnverified = !isAccountVerified;
    if (isUnverified && !emailChangePassword.trim()) {
      setEmailLoading(false);
      setEmailError(
        isArabic
          ? 'يرجى إدخال كلمة المرور الحالية لتغيير البريد الإلكتروني'
          : 'Please enter your current password to change email.'
      );
      return;
    }

    // 3. Dispatch OTP strictly via Server
    const res = await apiService.sendEmailChangeOtp({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      name: serverUser?.name || activeAccount?.name || authUser?.name,
      newEmail: cleanNew,
      ...(isUnverified ? { currentPassword: emailChangePassword } : {}),
      isUnverified,
      botToken: emailChangeBotToken,
      lang,
    });
    setEmailLoading(false);

    if (res.success) {
      setIsEmailChangeBotVerified(false);
      setEmailChangeBotToken(undefined);
      setEmailChangeBotChallengeKey((k) => k + 1);
      setEmailOtpSent(true);
      if (currentUserId) CooldownStorage.set('email_change_' + currentUserId, 60);
      setEmailResendCooldown(60);
      const recipient = res.recipientEmail || (isAccountVerified ? (res.currentEmail || currentEmail) : cleanNew);
      setEmailSentToRecipient(recipient);
      onShowToast(
        isAccountVerified
          ? (isArabic
              ? `تم إرسال رمز التحقق (6 أرقام) إلى بريدك الحالي (${recipient}) بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)`
              : `Verification code (6 digits) sent to your current email (${recipient}) successfully — valid for 15 minutes (check Inbox & Spam).`)
          : (isArabic
              ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
              : 'Verification code (6 digits) sent to your email successfully — valid for 15 minutes (check Inbox & Spam).')
      );
    } else {
      setIsEmailChangeBotVerified(false);
      setEmailChangeBotToken(undefined);
      setEmailChangeBotChallengeKey((k) => k + 1);
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        if (currentUserId) CooldownStorage.set('email_change_' + currentUserId, rem);
        setEmailResendCooldown(rem);
      }
      const err = translateServerMessage(res.error, lang);
      setEmailError(
        err ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  // Handle Resend Email Change OTP (100% Server-Authoritative)
  const handleResendEmailChangeOtp = async () => {
    setEmailError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmailError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }
    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();

    if (emailResendCooldown > 0 || emailLoading) return;
    const cleanNew = newEmailInput.trim().toLowerCase();

    setEmailLoading(true);
    const serverUser = await apiService.fetchServerUser(currentUserId, currentUsername);
    const currentEmail = (serverUser?.email || resolveActiveEmail()).trim().toLowerCase();
    const isAccountVerified = serverUser ? Boolean(serverUser.emailVerified) : checkAccountVerified(activeAccount);
    const isUnverified = !isAccountVerified;

    const res = await apiService.sendEmailChangeOtp({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      name: serverUser?.name || activeAccount?.name || authUser?.name,
      newEmail: cleanNew,
      ...(isUnverified && emailChangePassword ? { currentPassword: emailChangePassword } : {}),
      isUnverified,
      lang,
    });
    setEmailLoading(false);

    if (res.success) {
      if (currentUserId) CooldownStorage.set('email_change_' + currentUserId, 60);
      setEmailResendCooldown(60);
      const recipient = res.recipientEmail || (isAccountVerified ? (res.currentEmail || currentEmail) : cleanNew);
      setEmailSentToRecipient(recipient);
      onShowToast(
        isAccountVerified
          ? (isArabic
              ? `تمت إعادة إرسال رمز التحقق (6 أرقام) إلى بريدك الحالي (${recipient}) بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)`
              : `Verification code (6 digits) resent to your current email (${recipient}) successfully — valid for 15 minutes (check Inbox & Spam).`)
          : (isArabic
              ? 'تمت إعادة إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
              : 'Verification code (6 digits) resent to your email successfully — valid for 15 minutes (check Inbox & Spam).')
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        if (currentUserId) CooldownStorage.set('email_change_' + currentUserId, rem);
        setEmailResendCooldown(rem);
      }
      const err = translateServerMessage(res.error, lang);
      setEmailError(
        err ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  // Handle Email Change - Step 2: Verify OTP and update
  const handleVerifyEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setEmailError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    const currentEmail = resolveActiveEmail();
    const currentUserId = (activeAccount?.id || authUser?.id || '').trim();
    const currentUsername = (activeAccount?.username || authUser?.username || '').trim();

    const cleanEmailOtp = normalizeOtpDigits(emailOtpInput, 6);
    if (!cleanEmailOtp || cleanEmailOtp.length < 6) {
      setEmailError(isArabic ? 'يرجى إدخال رمز التحقق المكون من 6 أرقام' : 'Please enter the 6-digit verification code.');
      return;
    }

    const cleanNew = newEmailInput.trim().toLowerCase();

    setEmailLoading(true);
    const res = await apiService.verifyEmailChange({
      userId: currentUserId,
      currentEmail: currentEmail,
      username: currentUsername,
      newEmail: cleanNew,
      otp: cleanEmailOtp,
    });
    setEmailLoading(false);

    if (res.success && res.user) {
      const vacatedEmails = [currentEmail, activeAccount?.email, res.retiredOldEmail].filter(Boolean) as string[];
      for (const oldE of vacatedEmails) {
        const cleanOldE = oldE.trim().toLowerCase();
        if (cleanOldE && !areEmailsEqual(cleanOldE, res.user.email)) {
          freeEmailFromLocalRegistries(cleanOldE, res.user.email, res.user.id, res.user.username);
          CooldownStorage.clear('email_change_' + cleanOldE);
          CooldownStorage.clear('email_verify_' + cleanOldE);
        }
      }
      if (currentUserId) CooldownStorage.clear('email_change_' + currentUserId);
      if (res.user.id) CooldownStorage.clear('email_change_' + res.user.id);
      if (res.user.email) {
        CooldownStorage.clear('email_change_' + res.user.email);
        CooldownStorage.clear('email_verify_' + res.user.email);
      }
      setEmailResendCooldown(0);

      saveRegisteredUser(res.user);
      if (onUpdateAuthUser && (!authUser || !activeAccount?.id || authUser.id === activeAccount.id || authUser.id === res.user.id)) {
        onUpdateAuthUser(res.user);
      }
      onUpdateAccount(activeAccount.id, {
        email: res.user.email,
        emailVerified: Boolean(res.user.emailVerified),
        mode: 'ONLINE',
      });
      const targetNotifId = authUser?.id || res.user.id || activeAccount.id;
      notificationService.addNotification({
        type: 'SECURITY_EMAIL_CHANGED',
        title: isArabic ? '✉️ تم تغيير البريد الإلكتروني' : '✉️ Email Address Changed',
        message: isArabic
          ? 'تم تحديث البريد الإلكتروني بنجاح.'
          : 'Your account email address was updated successfully.',
        meta: {
          email: res.user.email,
          oldEmail: currentEmail,
        },
      }, targetNotifId);
      if (activeAccount?.id && activeAccount.id !== targetNotifId) {
        notificationService.addNotification({
          type: 'SECURITY_EMAIL_CHANGED',
          title: isArabic ? '✉️ تم تغيير البريد الإلكتروني' : '✉️ Email Address Changed',
          message: isArabic
            ? 'تم تحديث البريد الإلكتروني بنجاح.'
            : 'Your account email address was updated successfully.',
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
              ? 'تم تغيير البريد الإلكتروني بنجاح ✓'
              : 'Email changed successfully ✓')
          : (isArabic
              ? 'تم تغيير البريد الإلكتروني وتوثيقه بنجاح ✓'
              : 'Email changed and verified successfully ✓')
      );
    } else {
      const err = translateServerMessage(res.error, lang);
      setEmailError(
        err ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  // Post-Login Email Verification Handlers (100% Server-Authoritative for both New Account & Accounts List)
  const handleSendVerifyEmailOtp = async () => {
    setVerifyError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setVerifyError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }
    const targetUid = (activeAccount?.id || authUser?.id || '').trim();
    const targetUsername = (activeAccount?.username || authUser?.username || '').trim();
    if (!targetUid || verifyResendCooldown > 0 || getVerifyCd() > 0 || verifyLoading) return;
    setVerifyLoading(true);
    const serverUser = await apiService.fetchServerUser(targetUid, targetUsername);
    const targetEmail = (serverUser?.email || resolveActiveEmail()).trim().toLowerCase();
    const res = await apiService.sendVerifyEmailOtp(targetUid, targetEmail, targetUsername);
    setVerifyLoading(false);
    if (res.success) {
      setVerifyOtpSent(true);
      CooldownStorage.set('email_verify_' + targetUid, 60);
      if (targetEmail) CooldownStorage.set('email_verify_' + targetEmail, 60);
      if (targetUsername) CooldownStorage.set('email_verify_' + targetUsername, 60);
      setVerifyResendCooldown(60);
      onShowToast(
        isArabic
          ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
          : 'Verification code (6 digits) sent to your email successfully — valid for 15 minutes (check Inbox & Spam).'
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_verify_' + targetUid, rem);
        if (targetEmail) CooldownStorage.set('email_verify_' + targetEmail, rem);
        if (targetUsername) CooldownStorage.set('email_verify_' + targetUsername, rem);
        setVerifyResendCooldown(rem);
      }
      setVerifyError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  const handleResendVerifyEmailOtp = async () => {
    setVerifyError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setVerifyError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }
    const targetUid = (activeAccount?.id || authUser?.id || '').trim();
    const targetUsername = (activeAccount?.username || authUser?.username || '').trim();
    if (!targetUid || verifyResendCooldown > 0 || getVerifyCd() > 0 || verifyLoading) return;
    setVerifyLoading(true);
    const serverUser = await apiService.fetchServerUser(targetUid, targetUsername);
    const targetEmail = (serverUser?.email || resolveActiveEmail()).trim().toLowerCase();
    const res = await apiService.sendVerifyEmailOtp(targetUid, targetEmail, targetUsername);
    setVerifyLoading(false);
    if (res.success) {
      CooldownStorage.set('email_verify_' + targetUid, 60);
      if (targetEmail) CooldownStorage.set('email_verify_' + targetEmail, 60);
      if (targetUsername) CooldownStorage.set('email_verify_' + targetUsername, 60);
      setVerifyResendCooldown(60);
      onShowToast(
        isArabic
          ? 'تمت إعادة إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
          : 'Verification code (6 digits) resent to your email successfully — valid for 15 minutes (check Inbox & Spam).'
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        CooldownStorage.set('email_verify_' + targetUid, rem);
        if (targetEmail) CooldownStorage.set('email_verify_' + targetEmail, rem);
        if (targetUsername) CooldownStorage.set('email_verify_' + targetUsername, rem);
        setVerifyResendCooldown(rem);
      }
      setVerifyError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  const handleConfirmVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setVerifyError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }
    const targetUid = (activeAccount?.id || authUser?.id || '').trim();
    const targetUsername = (activeAccount?.username || authUser?.username || '').trim();
    if (!targetUid) return;
    const cleanVerifyOtp = normalizeOtpDigits(verifyOtpInput, 6);
    if (!cleanVerifyOtp || cleanVerifyOtp.length < 6) {
      setVerifyError(isArabic ? 'يرجى إدخال رمز التحقق المكون من 6 أرقام' : 'Please enter the 6-digit verification code.');
      return;
    }
    setVerifyLoading(true);
    const serverUser = await apiService.fetchServerUser(targetUid, targetUsername);
    const targetEmail = (serverUser?.email || resolveActiveEmail()).trim().toLowerCase();
    const res = await apiService.confirmVerifyEmailOtp(targetUid, cleanVerifyOtp, targetEmail, targetUsername);
    setVerifyLoading(false);
    if (res.success && res.user) {
      if (onUpdateAuthUser && (!authUser || !activeAccount?.id || authUser.id === activeAccount.id || authUser.id === res.user.id)) {
        onUpdateAuthUser(res.user);
      }
      if (activeAccount?.id && (activeAccount.id === targetUid || activeAccount.id === res.user.id)) {
        onUpdateAccount(activeAccount.id, {
          email: res.user.email || targetEmail,
          emailVerified: true,
        });
      }
      setIsVerifyingEmail(false);
      setVerifyOtpSent(false);
      setVerifyOtpInput('');
      onShowToast(isArabic ? 'تم تأكيد البريد الإلكتروني بنجاح ✓' : 'Email verified successfully ✓');
    } else {
      setVerifyError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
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
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    if (!oldPasswordInput || !newPasswordInput || !confirmPasswordInput) {
      setPasswordError(isArabic ? 'يرجى ملء جميع الحقول المطلوبة' : 'Please fill in all required fields');
      return;
    }

    if (!isPasswordChangeBotVerified) {
      setPasswordError(isArabic ? 'يرجى تأكيد أنك لست روبوتًا للمتابعة' : 'Please verify you are not a robot to continue.');
      return;
    }

    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError(isArabic ? 'كلمة المرور وتأكيدها غير متطابقتين' : 'Passwords do not match.');
      return;
    }

    const passCheck = validatePasswordClient(newPasswordInput, authUser?.username, authUser?.email);
    if (!passCheck.valid) {
      setPasswordError(passCheck.message || (isArabic ? 'كلمة المرور غير صالحة' : 'Invalid password'));
      return;
    }

    if (newPasswordInput === oldPasswordInput) {
      setPasswordError(isArabic ? 'كلمة المرور الجديدة مطابقة للقديمة، يرجى اختيار كلمة مرور جديدة' : 'New password matches the current one, please choose a different password.');
      return;
    }

    setPasswordLoading(true);
    const targetUserId = activeAccount?.id || authUser.id;
    const targetEmail = resolveActiveEmail();
    const targetUsername = activeAccount?.username || authUser.username;

    let effStepUpToken = passwordStepUpToken;
    if (!effStepUpToken && security.isEnabled && security.biometricsEnabled) {
      effStepUpToken = await apiService.resolveBiometricStepUp('CHANGE_PASSWORD', targetUserId);
    }

    const res = await apiService.changePasswordDirect({
      userId: targetUserId,
      email: targetEmail,
      username: targetUsername,
      oldPassword: oldPasswordInput,
      newPassword: newPasswordInput,
      confirmPassword: confirmPasswordInput,
      ...(passwordTotpCode.trim() ? { totpCode: passwordTotpCode.trim() } : {}),
      ...(effStepUpToken ? { stepUpToken: effStepUpToken } : {}),
      botToken: passwordChangeBotToken,
      lang,
    });
    setPasswordLoading(false);

    if (res.success) {
      setIsPasswordChangeBotVerified(false);
      setPasswordChangeBotToken(undefined);
      setPasswordChangeBotChallengeKey((k) => k + 1);
      setPasswordTotpCode('');
      setRequiresPassword2FA(false);
      setPasswordStepUpPrompt(false);
      setPasswordStepUpPin('');
      setPasswordStepUpToken(undefined);
      try {
        localStorage.removeItem('fairshare_user_credentials_v1');
      } catch {}
      notificationService.addNotification({
        type: 'SECURITY_PASSWORD_CHANGED',
        title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
        message: isArabic
          ? 'تم تغيير كلمة مرور حسابك بنجاح.'
          : 'Your account password has been changed successfully.',
      }, targetUserId);
      if (activeAccount?.id && activeAccount.id !== targetUserId) {
        notificationService.addNotification({
          type: 'SECURITY_PASSWORD_CHANGED',
          title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
          message: isArabic
            ? 'تم تغيير كلمة مرور حسابك بنجاح.'
            : 'Your account password has been changed successfully.',
        }, activeAccount.id);
      }
      setIsEditingPassword(false);
      setOldPasswordInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      onShowToast(
        isArabic
          ? 'تم تغيير كلمة المرور بنجاح ✓'
          : 'Password changed successfully ✓'
      );
    } else {
      if (res.requires2FA) {
        setRequiresPassword2FA(true);
      }
      if (res.stepUpRequired) {
        setPasswordStepUpPrompt(true);
      }
      setPasswordStepUpToken(undefined);
      setIsPasswordChangeBotVerified(false);
      setPasswordChangeBotToken(undefined);
      setPasswordChangeBotChallengeKey((k) => k + 1);
      setPasswordError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  // Handle Password Change - Method 2 Step 1: Send Reset OTP to registered email
  const handleSendPasswordResetOtp = async () => {
    if ((!authUser && !activeAccount?.id) || resetOtpCooldown > 0 || getResetCd() > 0 || passwordLoading) return;
    setPasswordError(null);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPasswordError(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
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
      lang,
    });
    setPasswordLoading(false);

    if (res.success) {
      setForgotOtpSent(true);
      if (targetUserId) CooldownStorage.set('password_reset_' + targetUserId, 60);
      if (targetEmail) CooldownStorage.set('password_reset_' + targetEmail, 60);
      if (targetUsername) CooldownStorage.set('password_reset_' + targetUsername, 60);
      setResetOtpCooldown(60);
      onShowToast(
        isArabic
          ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
          : 'Verification code (6 digits) sent to your email successfully — valid for 15 minutes (check Inbox & Spam).'
      );
    } else {
      if ((res as any).remainingSeconds) {
        const rem = Number((res as any).remainingSeconds);
        if (targetUserId) CooldownStorage.set('password_reset_' + targetUserId, rem);
        if (targetEmail) CooldownStorage.set('password_reset_' + targetEmail, rem);
        if (targetUsername) CooldownStorage.set('password_reset_' + targetUsername, rem);
        setResetOtpCooldown(rem);
      }
      setPasswordError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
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
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }

    const cleanResetOtp = normalizeOtpDigits(forgotOtpInput, 6);
    if (!cleanResetOtp || cleanResetOtp.length < 6) {
      setPasswordError(isArabic ? 'يرجى إدخال رمز التحقق المكون من 6 أرقام' : 'Please enter the 6-digit verification code.');
      return;
    }

    if (!newPasswordInput || !confirmPasswordInput) {
      setPasswordError(isArabic ? 'يرجى إدخال كلمة المرور الجديدة وتأكيدها' : 'Please enter and confirm the new password.');
      return;
    }

    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError(isArabic ? 'كلمة المرور وتأكيدها غير متطابقتين' : 'Passwords do not match.');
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
      otp: cleanResetOtp,
      newPassword: newPasswordInput,
      confirmPassword: confirmPasswordInput,
      lang,
    });
    setPasswordLoading(false);

    if (res.success) {
      try {
        localStorage.removeItem('fairshare_user_credentials_v1');
      } catch {}
      const resolvedResetAccountId = authUser?.id || targetUserId;
      if (resolvedResetAccountId) {
        notificationService.addNotification({
          type: 'SECURITY_PASSWORD_CHANGED',
          title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
          message: isArabic
            ? 'تم تغيير كلمة مرور حسابك بنجاح.'
            : 'Your account password has been changed successfully.',
        }, resolvedResetAccountId);
      }
      if (activeAccount?.id && activeAccount.id !== resolvedResetAccountId) {
        notificationService.addNotification({
          type: 'SECURITY_PASSWORD_CHANGED',
          title: isArabic ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
          message: isArabic
            ? 'تم تغيير كلمة مرور حسابك بنجاح.'
            : 'Your account password has been changed successfully.',
        }, activeAccount.id);
      }
      setIsEditingPassword(false);
      setForgotOtpSent(false);
      setResetOtpCooldown(0);
      setForgotOtpInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      onShowToast(
        isArabic
          ? 'تم تغيير كلمة المرور بنجاح ✓'
          : 'Password changed successfully ✓'
      );
    } else {
      setPasswordError(
        translateServerMessage(res.error, lang) ||
          (isArabic
            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
            : 'Weak internet connection or unable to reach the server. Please try again.')
      );
    }
  };

  // Sync Security Lock (PIN / Pattern) to server when online & authenticated
  const syncSecurityLockWithServer = async (
    serverPayload: { pinCode?: string; patternPath?: number[] },
    localConfig: SecurityConfig,
    toastMessage: string
  ) => {
    const sess = apiService.getCurrentSession();
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (authUser && sess?.token && !isOnline) {
      const offlineMsg = isArabic
        ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
        : 'No internet connection. Please check your network and try again.';
      setErrorMsg(offlineMsg);
      onShowToast(offlineMsg);
      return;
    }
    if (authUser && sess?.token && isOnline) {
      const srvRes = await apiService.updateProfile({
        userId: authUser.id,
        ...serverPayload,
      });
      if (!srvRes.success) {
        if (srvRes.requiresPassword || srvRes.stepUpRequired) {
          setLockSyncPendingPayload({ serverPayload, localConfig, toastMessage });
          setLockSyncPasswordPrompt(true);
          setLockSyncPasswordInput('');
          setLockSyncPasswordError('');
          setSecurityStep('main');
          setIsConfirmingPattern(false);
          setPatternInput([]);
          setPatternAttemptKey(0);
          return;
        }
        setErrorMsg(
          translateServerMessage(srvRes.error, lang) ||
            (isArabic
              ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
              : 'Weak internet connection or unable to reach the server. Please try again.')
        );
        return;
      }
      if (srvRes.user) {
        apiService.updateSessionUser(srvRes.user);
        onUpdateAuthUser(srvRes.user);
      }
    }

    onSaveSecurity(localConfig);
    setSecurityStep('main');
    setIsConfirmingPattern(false);
    setPatternInput([]);
    setPatternAttemptKey(0);
    setLockSyncPasswordPrompt(false);
    setLockSyncPendingPayload(null);
    if (toastMessage) onShowToast(toastMessage);
  };

  // Toggle Security Lock
  const handleToggleLock = (enabled: boolean) => {
    if (authUser && apiService.getCurrentSession()?.token && typeof navigator !== 'undefined' && navigator.onLine === false) {
      onShowToast(
        isArabic
          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
          : 'No internet connection. Please check your network and try again.'
      );
      return;
    }
    if (!enabled) {
      const disabledConfig: SecurityConfig = {
        ...security,
        isEnabled: false,
        method: 'none',
        pinCode: '',
        pinHash: '',
        patternPath: [],
        patternHash: '',
      };
      void syncSecurityLockWithServer(
        { pinCode: '', patternPath: [] },
        disabledConfig,
        isArabic ? 'تم إيقاف قفل التطبيق' : 'App lock disabled'
      );
      return;
    }
    setLockSyncPasswordPrompt(false);
    setLockSyncPendingPayload(null);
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
            hashLockSecret(pinInput)
              .then((pinHash) => {
                void syncSecurityLockWithServer(
                  { pinCode: pinInput, patternPath: [] },
                  {
                    ...security,
                    isEnabled: true,
                    method: 'pin',
                    pinCode: '',
                    pinHash,
                    patternPath: [],
                    patternHash: '',
                  },
                  isArabic ? 'تم تفعيل رمز PIN بنجاح' : 'PIN lock activated successfully'
                );
              })
              .catch(() => {
                setErrorMsg(isArabic ? 'تعذر تشفير رمز الحماية على هذا المتصفح' : 'Could not encrypt the security PIN on this browser');
              });
          } else {
            setErrorMsg(isArabic ? 'الرمز غير متطابق، أعد المحاولة' : 'PIN does not match, please try again');
            setPinConfirm('');
          }
        }
      }
    }
  };

  // Handle Pattern Setup
  const handlePatternComplete = (points: number[]) => {
    if (points.length < 4) {
      setErrorMsg(isArabic ? 'النمط يجب أن يحتوي على 4 نقاط على الأقل' : 'Pattern must contain at least 4 dots');
      setPatternAttemptKey((k) => k + 1);
      return;
    }
    setErrorMsg('');
    if (!isConfirmingPattern) {
      setPatternInput(points);
      setIsConfirmingPattern(true);
      setPatternAttemptKey((k) => k + 1);
    } else {
      const match =
        points.length === patternInput.length &&
        points.every((pt, idx) => pt === patternInput[idx]);
      if (match) {
        hashLockSecret(JSON.stringify(patternInput))
          .then((patternHash) => {
            void syncSecurityLockWithServer(
              { patternPath: patternInput, pinCode: '' },
              {
                ...security,
                isEnabled: true,
                method: 'pattern',
                pinCode: '',
                pinHash: '',
                patternPath: [],
                patternHash,
              },
              isArabic ? 'تم تفعيل قفل النمط بنجاح' : 'Pattern lock activated successfully'
            );
          })
          .catch(() => {
            setErrorMsg(isArabic ? 'تعذر تشفير النمط على هذا المتصفح' : 'Could not encrypt the pattern on this browser');
          });
      } else {
        setErrorMsg(isArabic ? 'النمط غير متطابق، حاول مجدداً' : 'Pattern does not match, try again');
        setPatternAttemptKey((k) => k + 1);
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
                    className={`w-full h-full rounded-[14px] ${getAvatarBgClass(
                      activeAccount.avatarColor
                    )} flex items-center justify-center text-white text-xl sm:text-2xl font-black shadow-inner`}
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
                <div className="flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 font-semibold font-mono mt-0.5">
                  <AtSign className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">{authUser.username}</span>
                </div>
              )}
            </div>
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
          <span>{isArabic ? 'أمان وقفل الحساب' : 'Account Security & Lock'}</span>
        </button>
      </div>

      {/* SECTION 1: PROFILE */}
      {activeSection === 'PROFILE' && (
        <div className="space-y-4">
          <div className={`grid grid-cols-1 ${authUser ? 'lg:grid-cols-2' : ''} gap-4 items-start`}>
            {/* Personal Info Card */}
            <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isArabic ? 'البيانات الشخصية' : 'Personal Information'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isArabic ? 'معلومات صاحب الحساب الحالي' : 'Current account holder details'}
                </p>
              </div>

              {!isEditingProfile && (
                <button
                  type="button"
                  onClick={() => {
                    setName(activeAccount.name);
                    setPhone(activeAccount.phone || '');
                    setAge(activeAccount.age ? String(activeAccount.age) : '');
                    setAvatarColor(activeAccount.avatarColor || DEFAULT_AVATAR_COLOR);
                    setIsEditingProfile(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 transition-all cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تعديل البيانات' : 'Edit Details'}</span>
                </button>
              )}
            </div>

            {isEditingProfile ? (
              <form onSubmit={handleSaveProfile} className="space-y-4 pt-1 animate-in fade-in">
                {/* Profile Photo Upload Section (Top of form) */}
                <div className="space-y-2 pb-3 border-b border-slate-200/80 dark:border-slate-800">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    {isArabic ? 'صورة الملف الشخصي (البروفايل)' : 'Profile Photo'}
                  </label>
                  <div className="flex items-center gap-3">
                    <div className="w-14 h-14 rounded-2xl p-0.5 border-2 border-emerald-500/40 relative overflow-hidden flex items-center justify-center bg-slate-100 dark:bg-slate-800 flex-shrink-0 shadow-xs">
                      {avatarImage ? (
                        <img
                          src={avatarImage}
                          alt="Avatar preview"
                          className="w-full h-full object-cover rounded-[14px]"
                        />
                      ) : (
                        <div
                          className={`w-full h-full rounded-[14px] ${getAvatarBgClass(
                            avatarColor
                          )} flex items-center justify-center text-white text-xl font-black shadow-inner`}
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
                        <span>{isArabic ? 'اختيار صورة جديدة' : 'Choose New Photo'}</span>
                      </button>

                      {avatarImage && (
                        <button
                          type="button"
                          onClick={handleRemovePhoto}
                          className="px-2.5 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer active:scale-95"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'إزالة الصورة' : 'Remove Photo'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Avatar Color Theme (Initials background color) */}
                  <div className="space-y-1.5 pt-2">
                    <label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                      {isArabic ? 'لون الرمز الافتراضي' : 'Default Avatar Color'}
                    </label>
                    <div className="flex items-center gap-2 flex-wrap p-0.5">
                      {UNIFIED_AVATAR_COLORS.map((col) => {
                        const isSelected = isAvatarColorSelected(avatarColor, col);
                        return (
                          <button
                            key={col.id}
                            type="button"
                            title={isArabic ? col.labelAr : col.labelEn}
                            aria-label={isArabic ? col.labelAr : col.labelEn}
                            onClick={() => setAvatarColor(col.bg)}
                            className={`w-7 h-7 rounded-xl bg-gradient-to-br ${col.bg} cursor-pointer transition-all flex items-center justify-center flex-shrink-0 ${
                              isSelected
                                ? 'ring-2 ring-slate-900 dark:ring-white scale-110 shadow-sm'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            {isSelected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Display Name (Underneath photo) */}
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

                {/* Phone and Age */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isArabic ? 'رقم الهاتف' : 'Phone'}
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
                      {isArabic ? 'العمر' : 'Age'}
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
                      <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'اسم المستخدم (User ID):' : 'Username (User ID):'}</span>
                      <span className="font-mono font-bold text-blue-600 dark:text-blue-400">@{authUser.username}</span>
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
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Mail className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                          {isArabic ? 'البريد الإلكتروني للحساب' : 'Account Email'}
                        </h4>
                        {checkAccountVerified(activeAccount) ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/30 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{isArabic ? 'موثق ومؤكد ✓' : 'Verified & Confirmed ✓'}</span>
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-500 border border-amber-500/30 flex items-center gap-1">
                            <AlertCircle className="w-3 h-3" />
                            <span>{isArabic ? 'غير موثق' : 'Unverified'}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 font-mono mt-0.5 break-all">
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
                      <span>{isArabic ? 'تعديل البريد' : 'Edit Email'}</span>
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
                        ? 'سيتم إرسال رمز التحقق إلى بريدك لتأكيد ملكيته.'
                        : 'A verification code will be sent to your email to verify ownership.'}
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
                          className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs cursor-pointer shadow-xs transition-all flex items-center justify-center gap-2"
                        >
                          <Mail className="w-4 h-4" />
                          <span>
                            {verifyLoading
                              ? (isArabic ? 'جارٍ إرسال الرمز...' : 'Sending code...')
                              : verifyResendCooldown > 0
                              ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(verifyResendCooldown)})`
                              : (isArabic ? 'إرسال رمز التحقق إلى البريد' : 'Send Verification Code to Email')}
                          </span>
                        </button>
                        {verifyResendCooldown > 0 && (
                          <div className="flex items-center justify-center text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30 text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                            {`${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(verifyResendCooldown)})`}
                          </div>
                        )}
                      </div>
                    ) : (
                      <form onSubmit={handleConfirmVerifyEmailOtp} className="space-y-2.5">
                        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 text-center font-medium leading-relaxed">
                          <div>
                            {isArabic
                              ? 'تم إرسال رمز التحقق إلى:'
                              : 'Verification code sent to:'}
                          </div>
                          <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {activeAccount?.email || authUser?.email}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            {isArabic ? '(صالح لمدة 15 دقيقة — يرجى مراجعة صندوق الوارد وSpam)' : '(Valid for 15 minutes — please check your Inbox and Spam folder)'}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'أدخل رمز التحقق المكون من 6 أرقام' : 'Enter the 6-digit verification code'}
                            </label>
                          </div>
                          <input
                            type="text"
                            inputMode="numeric"
                            required
                            maxLength={24}
                            value={verifyOtpInput}
                            dir="ltr"
                            onChange={(e) => setVerifyOtpInput(normalizeOtpDigits(e.target.value, 6))}
                            placeholder="••••••"
                            className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                          />
                          <div className="flex items-center justify-between text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30">
                            <span className="text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                              {verifyResendCooldown > 0
                                ? `${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(verifyResendCooldown)})`
                                : (isArabic ? 'لم يصلك رمز التحقق؟' : "Didn't receive the code?")}
                            </span>
                            <button
                              type="button"
                              onClick={handleResendVerifyEmailOtp}
                              disabled={verifyLoading || verifyResendCooldown > 0}
                              className={`text-xs font-bold flex items-center gap-1.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                                verifyResendCooldown > 0
                                  ? 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                                  : 'text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer'
                              }`}
                            >
                              <RotateCcw className={`w-3.5 h-3.5 ${verifyLoading ? 'animate-spin' : ''}`} />
                              <span>
                                {verifyResendCooldown > 0
                                  ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(verifyResendCooldown)})`
                                  : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                              </span>
                            </button>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={verifyLoading || normalizeOtpDigits(verifyOtpInput, 6).length < 6}
                          className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shadow-xs disabled:opacity-50 transition-all"
                        >
                          {verifyLoading
                            ? (isArabic ? 'جارٍ التأكيد...' : 'Verifying...')
                            : (isArabic ? 'تأكيد الرمز وتوثيق البريد' : 'Confirm Code & Verify Email')}
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {isEditingEmail && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 space-y-3 animate-in fade-in">
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                      {authUser.emailVerified
                        ? (isArabic
                            ? 'سيتم إرسال رمز التحقق (6 أرقام) إلى بريدك الحالي للمتابعة.'
                            : 'A 6-digit verification code will be sent to your current email to continue.')
                        : (isArabic
                            ? 'سيتم إرسال رمز التحقق (6 أرقام) إلى بريدك الجديد لتأكيد التغيير.'
                            : 'A 6-digit verification code will be sent to your new email to confirm the change.')}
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

                        {!authUser.emailVerified && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'كلمة المرور الحالية' : 'Current Password'}
                            </label>
                            <input
                              type="password"
                              required
                              value={emailChangePassword}
                              dir="ltr"
                              onChange={(e) => {
                                setEmailChangePassword(e.target.value);
                                if (emailError) setEmailError(null);
                              }}
                              placeholder="••••••••"
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs font-mono font-semibold text-left text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                            />
                          </div>
                        )}

                        <AntiBotChallenge
                          key={emailChangeBotChallengeKey}
                          lang={lang}
                          requireServerToken={true}
                          onVerified={(ok, token) => {
                            setIsEmailChangeBotVerified(ok);
                            setEmailChangeBotToken(ok ? token : undefined);
                          }}
                          className="my-1"
                        />

                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={
                              emailLoading ||
                              emailResendCooldown > 0 ||
                              !newEmailInput.trim() ||
                              (!authUser.emailVerified && !emailChangePassword.trim()) ||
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
                              <span>{`${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(emailResendCooldown)})`}</span>
                            ) : authUser.emailVerified ? (
                              <span>{isArabic ? 'إرسال رمز التحقق للبريد الحالي' : 'Send Verification Code to Current Email'}</span>
                            ) : (
                              <span>{isArabic ? 'إرسال رمز التحقق للبريد الجديد' : 'Send Verification Code to New Email'}</span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsEditingEmail(false);
                              setEmailOtpSent(false);
                              setEmailChangePassword('');
                              setEmailError(null);
                            }}
                            className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            {isArabic ? 'إلغاء' : 'Cancel'}
                          </button>
                        </div>

                        {emailResendCooldown > 0 && (
                          <div className="flex items-center justify-center text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30 text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                            {`${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(emailResendCooldown)})`}
                          </div>
                        )}
                      </form>
                    ) : (
                      <form onSubmit={handleVerifyEmailChange} className="space-y-3 animate-in fade-in">
                        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-300 text-center font-medium leading-relaxed">
                          <div>
                            {authUser.emailVerified
                              ? (isArabic
                                  ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الحالي:'
                                  : 'Verification code (6 digits) sent to your current email:')
                              : (isArabic
                                  ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الجديد:'
                                  : 'Verification code (6 digits) sent to your new email:')}
                          </div>
                          <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {emailSentToRecipient || (authUser.emailVerified ? authUser.email : newEmailInput)}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            {isArabic ? '(صالح لمدة 15 دقيقة — يرجى مراجعة صندوق الوارد وSpam)' : '(Valid for 15 minutes — please check your Inbox and Spam folder)'}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'أدخل رمز التحقق المكون من 6 أرقام' : 'Enter the 6-digit verification code'}
                            </label>
                          </div>
                          <input
                            type="text"
                            inputMode="numeric"
                            required
                            maxLength={24}
                            value={emailOtpInput}
                            dir="ltr"
                            onChange={(e) => setEmailOtpInput(normalizeOtpDigits(e.target.value, 6))}
                            placeholder="••••••"
                            className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                          />
                          <div className="flex items-center justify-between text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30">
                            <span className="text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                              {emailResendCooldown > 0
                                ? `${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(emailResendCooldown)})`
                                : (isArabic ? 'لم يصلك رمز التحقق؟' : "Didn't receive the code?")}
                            </span>
                            <button
                              type="button"
                              onClick={handleResendEmailChangeOtp}
                              disabled={emailLoading || emailResendCooldown > 0}
                              className={`text-xs font-bold flex items-center gap-1.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                                emailResendCooldown > 0
                                  ? 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                                  : 'text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer'
                              }`}
                            >
                              <RotateCcw className={`w-3.5 h-3.5 ${emailLoading ? 'animate-spin' : ''}`} />
                              <span>
                                {emailResendCooldown > 0
                                  ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(emailResendCooldown)})`
                                  : (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')}
                              </span>
                            </button>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={emailLoading || normalizeOtpDigits(emailOtpInput, 6).length < 6}
                          className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer shadow-xs disabled:opacity-50 transition-all"
                        >
                          {emailLoading
                            ? (isArabic ? 'جارٍ التأكيد...' : 'Verifying...')
                            : (isArabic ? 'تأكيد التغيير' : 'Confirm Change')}
                        </button>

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
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <KeyRound className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                    <div>
                      <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                        {isArabic ? 'كلمة المرور' : 'Password'}
                      </h4>
                      <p className="text-[11px] text-slate-500">
                        {isArabic ? 'تغيير كلمة المرور' : 'Change password'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setIsEditingPassword(!isEditingPassword);
                      setPasswordError(null);
                      setForgotOtpSent(getResetCd() > 0 || resetOtpCooldown > 0);
                    }}
                    className="px-2.5 py-1 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Edit2 className="w-3 h-3" />
                    <span>{isArabic ? 'تغيير كلمة المرور' : 'Change Password'}</span>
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
                        {isArabic ? 'عبر كلمة المرور القديمة' : 'Via Old Password'}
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
                            : 'text-slate-600 dark:text-zinc-400'
                        }`}
                      >
                        {isArabic ? 'عبر الإيميل' : 'Via Email'}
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
                            {isArabic ? 'كلمة المرور الحالية' : 'Current Password'}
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
                            {isArabic ? 'كلمة المرور الجديدة' : 'New Password'}
                          </label>
                          <div className="relative">
                            <input
                              type={showNewPassword ? 'text' : 'password'}
                              required
                              minLength={8}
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
                              minLength={8}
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

                        {(requiresPassword2FA || Boolean(authUser?.twoFactorEnabled)) && (
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                              {isArabic ? 'رمز التحقق الثنائي (6 أرقام)' : 'Two-Factor Verification Code (6 digits)'}
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              required={requiresPassword2FA}
                              value={passwordTotpCode}
                              onChange={(e) => setPasswordTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="123456"
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono text-center tracking-widest"
                            />
                          </div>
                        )}

                        {passwordStepUpPrompt && (
                          <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 space-y-2">
                            <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                              <Lock className="w-3.5 h-3.5" />
                              <span>
                                {isArabic
                                  ? 'مطلوب تأكيد رمز الحماية (PIN / النمط) للمتابعة:'
                                  : 'Security lock verification (PIN / Pattern) required to continue:'}
                              </span>
                            </div>
                            {security.method === 'pattern' ? (
                              <div className="flex flex-col items-center py-1">
                                <PatternLock
                                  size={200}
                                  onComplete={async (pat) => {
                                    if (!authUser || pat.length < 4) return;
                                    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                                      setPasswordError(
                                        isArabic
                                          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                                          : 'No internet connection. Please check your network and try again.'
                                      );
                                      return;
                                    }
                                    const stepRes = await apiService.verifyStepUp({
                                      userId: authUser.id,
                                      action: 'CHANGE_PASSWORD',
                                      patternPath: pat,
                                    });
                                    if (stepRes.success && stepRes.stepUpToken) {
                                      setPasswordStepUpToken(stepRes.stepUpToken);
                                      setPasswordStepUpPrompt(false);
                                      setPasswordError(null);
                                      onShowToast(isArabic ? 'تم تأكيد الحماية، اضغط تحديث كلمة المرور للمتابعة ✓' : 'Security lock verified, click Update Password to continue ✓');
                                    } else {
                                      setPasswordError(
                                        translateServerMessage(stepRes.error, lang) ||
                                          (isArabic
                                            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                            : 'Weak internet connection or unable to reach the server. Please try again.')
                                      );
                                    }
                                  }}
                                />
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <input
                                  type="password"
                                  inputMode="numeric"
                                  maxLength={8}
                                  value={passwordStepUpPin}
                                  onChange={(e) => setPasswordStepUpPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                                  placeholder={isArabic ? 'رمز PIN الحالي' : 'Current PIN'}
                                  className="flex-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#0D111D] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white font-mono text-center"
                                />
                                <button
                                  type="button"
                                  disabled={!passwordStepUpPin || passwordLoading}
                                  onClick={async () => {
                                    if (!authUser || !passwordStepUpPin) return;
                                    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                                      setPasswordError(
                                        isArabic
                                          ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                                          : 'No internet connection. Please check your network and try again.'
                                      );
                                      return;
                                    }
                                    const stepRes = await apiService.verifyStepUp({
                                      userId: authUser.id,
                                      action: 'CHANGE_PASSWORD',
                                      pinCode: passwordStepUpPin,
                                    });
                                    if (stepRes.success && stepRes.stepUpToken) {
                                      setPasswordStepUpToken(stepRes.stepUpToken);
                                      setPasswordStepUpPrompt(false);
                                      setPasswordStepUpPin('');
                                      setPasswordError(null);
                                      onShowToast(isArabic ? 'تم تأكيد الحماية، اضغط تحديث كلمة المرور للمتابعة ✓' : 'Security lock verified, click Update Password to continue ✓');
                                    } else {
                                      setPasswordError(
                                        translateServerMessage(stepRes.error, lang) ||
                                          (isArabic
                                            ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                            : 'Weak internet connection or unable to reach the server. Please try again.')
                                      );
                                    }
                                  }}
                                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold"
                                >
                                  {isArabic ? 'تحقق' : 'Verify'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        <AntiBotChallenge
                          key={passwordChangeBotChallengeKey}
                          lang={lang}
                          requireServerToken={true}
                          onVerified={(ok, token) => {
                            setIsPasswordChangeBotVerified(ok);
                            setPasswordChangeBotToken(ok ? token : undefined);
                          }}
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
                                ? 'سيتم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني لتغيير كلمة المرور.'
                                : 'A 6-digit verification code will be sent to your email to change your password.'}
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
                                  ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(resetOtpCooldown)})`
                                  : (isArabic ? 'إرسال رمز التحقق للايميل' : 'Send Verification Code to Email')}
                              </span>
                            </button>

                            {resetOtpCooldown > 0 && (
                              <div className="flex items-center justify-center text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30 text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                                {`${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(resetOtpCooldown)})`}
                              </div>
                            )}
                          </div>
                        ) : (
                          <form onSubmit={handleResetPasswordWithOtp} className="space-y-2.5 animate-in fade-in">
                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {isArabic ? 'أدخل رمز التحقق المكون من 6 أرقام' : 'Enter the 6-digit verification code'}
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                required
                                maxLength={24}
                                value={forgotOtpInput}
                                dir="ltr"
                                onChange={(e) => setForgotOtpInput(normalizeOtpDigits(e.target.value, 6))}
                                placeholder="••••••"
                                className="w-full px-3 py-2 text-center tracking-[6px] rounded-xl bg-white dark:bg-[#121622] border-2 border-emerald-500/40 text-sm font-extrabold font-mono text-slate-900 dark:text-white"
                              />
                            </div>

                            {/* Resend OTP Section */}
                            <div className="flex items-center justify-between text-xs px-2.5 py-1.5 bg-emerald-500/10 dark:bg-emerald-500/15 rounded-xl border border-emerald-500/30">
                              <span className="text-slate-700 dark:text-slate-200 font-medium text-[11px]">
                                {resetOtpCooldown > 0
                                  ? `${isArabic ? 'إعادة الإرسال متاحة بعد' : 'Resend available in'} (${formatOtpCountdown(resetOtpCooldown)})`
                                  : (isArabic ? 'لم يصلك رمز التحقق؟' : "Didn't receive the code?")}
                              </span>
                              <button
                                type="button"
                                onClick={handleSendPasswordResetOtp}
                                disabled={passwordLoading || resetOtpCooldown > 0}
                                className={`font-bold flex items-center gap-1.5 text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                                  resetOtpCooldown > 0
                                    ? 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
                                    : 'text-emerald-700 dark:text-emerald-300 hover:text-emerald-800 dark:hover:text-emerald-200 cursor-pointer'
                                }`}
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${passwordLoading ? 'animate-spin' : ''}`} />
                                <span>
                                  {resetOtpCooldown > 0
                                    ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(resetOtpCooldown)})`
                                    : (isArabic ? 'إعادة إرسال الرمز الآن' : 'Resend Code Now')}
                                </span>
                              </button>
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                {isArabic ? 'كلمة المرور الجديدة' : 'New Password'}
                              </label>
                              <div className="relative">
                                <input
                                  type={showNewPassword ? 'text' : 'password'}
                                  required
                                  minLength={8}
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
                                  minLength={8}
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
                                disabled={passwordLoading || normalizeOtpDigits(forgotOtpInput, 6).length < 6}
                                className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs cursor-pointer shadow-xs"
                              >
                                {passwordLoading
                                  ? (isArabic ? 'جارٍ الحفظ...' : 'Saving...')
                                  : (isArabic ? 'تغيير كلمة المرور' : 'Change Password')}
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
          </div>

          {/* Logout Button */}
          <div className="flex justify-center md:justify-start">
            <button
              type="button"
              onClick={() => setShowLogoutModal(true)}
              className="w-full md:w-auto md:min-w-[260px] py-2.5 px-6 rounded-2xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>{isArabic ? 'تسجيل الخروج من الحساب' : 'Sign Out of Account'}</span>
            </button>
          </div>
        </div>
      )}

      {/* SECTION 2: ACCOUNTS */}
      {activeSection === 'ACCOUNTS' && (
        <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isArabic ? 'قائمة الحسابات' : 'Accounts List'}
              </h3>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenAddAccount?.('REGISTER')}
                className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border border-slate-200 dark:border-slate-700 active:scale-95"
              >
                <UserPlus className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
                <span>{isArabic ? 'تسجيل حساب جديد' : 'Register New Account'}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenAddAccount?.('LOGIN')}
                className="flex-1 sm:flex-none px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border border-slate-200 dark:border-slate-700 active:scale-95"
              >
                <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>{isArabic ? 'تسجيل الدخول' : 'Sign In'}</span>
              </button>
            </div>
          </div>

          {/* Accounts List */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3">
            {(accounts || [])
              .filter((acc): acc is UserAccount => Boolean(acc && acc.id))
              .map((acc) => {
                const isCurrent = Boolean(activeAccount && acc.id === activeAccount.id);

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
                          className={`w-full h-full rounded-xl ${getAvatarBgClass(
                            acc.avatarColor
                          )} flex items-center justify-center`}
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
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        {acc.username && (
                          <span className="text-[10px] text-blue-600 dark:text-blue-400 font-semibold font-mono">
                            @{acc.username.replace(/^@+/, '')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">

                    {/* Explicit Switch Button for non-current account */}
                    {!isCurrent && (
                      <button
                        type="button"
                        onClick={() => {
                          onSwitchAccount(acc.id);
                        }}
                        className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-emerald-500/10 hover:bg-emerald-500 text-emerald-600 dark:text-emerald-400 hover:text-white border border-emerald-500/20 transition-all cursor-pointer flex items-center gap-1 active:scale-95"
                        title={isArabic ? 'التبديل إلى هذا الحساب' : 'Switch to this account'}
                      >
                        <span>{isArabic ? 'تبديل' : 'Switch'}</span>
                      </button>
                    )}

                    {/* Delete button */}
                    <button
                      type="button"
                      onClick={() => setAccountToDelete(acc)}
                      className="p-1.5 text-slate-400 hover:text-rose-500 transition-colors rounded-lg cursor-pointer"
                      title={isArabic ? 'حذف الحساب' : 'Delete Account'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Account Deletion Confirmation Modal (Preflight + Backup Export + 2FA Password & Email OTP) */}
          {accountToDelete && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
              <div
                dir={isArabic ? 'rtl' : 'ltr'}
                className="w-full max-w-md p-6 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto animate-in fade-in zoom-in-95 duration-150"
              >
                <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto">
                  <Trash2 className="w-6 h-6" />
                </div>
                <div className="text-center space-y-1.5">
                  <h4 className="text-base font-bold text-slate-900 dark:text-white">
                    {isArabic ? 'الحذف النهائي للحساب' : 'Permanent Account Deletion'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {isArabic
                      ? `سيتم حذف حساب "${accountToDelete.name}" فقط من السيرفر وكافة الأجهزة وإبطال جلساته فوراً دون المساس ببقية الحسابات المسجلة. بينما ستبقى معاملاتك عند الطرف الآخر مؤرشفة ومقفلة باسم المستخدم وبجانبه «الحساب محذوف».`
                      : `Account "${accountToDelete.name}" only will be deleted from the server & all devices and its sessions revoked immediately without affecting other registered accounts. Meanwhile, your transactions at the counterparty will remain archived & locked with username alongside «Deleted Account».`}
                  </p>
                </div>

                {/* Export Backup Before Deletion */}
                <button
                  type="button"
                  onClick={handleExportSafeBackupBeforeDelete}
                  className="w-full py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تصدير نسخة احتياطية للسجل قبل الحذف (JSON)' : 'Export Backup Before Deletion (JSON)'}</span>
                </button>

                {delPreflightLoading ? (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{isArabic ? 'جارٍ فحص الديون والطلبات المفتوحة لهذا الحساب...' : 'Checking open debts & requests for this account...'}</span>
                  </div>
                ) : delPreflight && !delPreflight.canDelete ? (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs space-y-1.5 text-start">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>{isArabic ? 'يتعذر حذف الحساب حالياً لوجود التزامات مفتوحة:' : 'Cannot delete account right now due to open obligations:'}</span>
                    </div>
                    {delPreflight.error && <p>{translateServerMessage(delPreflight.error, lang)}</p>}
                    {delPreflight.blockers && (
                      <ul className="list-disc ps-5 space-y-0.5 text-[11px]">
                        {Array.isArray(delPreflight.blockers.unsettledCurrencies) &&
                          delPreflight.blockers.unsettledCurrencies.length > 0 && (
                            <li>
                              {isArabic ? 'أرصدة غير مسواة: ' : 'Unsettled balances: '}
                              {delPreflight.blockers.unsettledCurrencies
                                .map((c) => `${c.netAmount} ${c.currency}`)
                                .join(' | ')}
                            </li>
                          )}
                        {Boolean(delPreflight.blockers.unsettledCashflows) && (
                          <li>
                            {isArabic
                              ? `فواتير/تدفقات مؤجلة غير مسواة: ${delPreflight.blockers.unsettledCashflows}`
                              : `Unsettled scheduled/dated cashflows: ${delPreflight.blockers.unsettledCashflows}`}
                          </li>
                        )}
                        {Boolean(delPreflight.blockers.pendingTransactions) && (
                          <li>
                            {isArabic
                              ? `معاملات أو طلبات تعديل/تسوية معلقة: ${delPreflight.blockers.pendingTransactions}`
                              : `Pending transactions or edit/settlement requests: ${delPreflight.blockers.pendingTransactions}`}
                          </li>
                        )}
                        {Boolean(delPreflight.blockers.pendingFriendRequests) && (
                          <li>
                            {isArabic
                              ? `طلبات صداقة معلقة: ${delPreflight.blockers.pendingFriendRequests}`
                              : `Pending friend requests: ${delPreflight.blockers.pendingFriendRequests}`}
                          </li>
                        )}
                      </ul>
                    )}
                  </div>
                ) : delPreflight && delPreflight.canDelete ? (
                  <div className="space-y-3 text-start">
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                      <span>{isArabic ? '✓ الحساب مصفّى بالكامل (0.00 بكل العملات و0 طلبات معلقة)' : '✓ Account fully settled (0.00 across all currencies & 0 pending requests)'}</span>
                    </div>

                    {delPreflight.hasPassword !== false && (
                      <div className="space-y-1">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          {isArabic ? 'كلمة المرور الحالية' : 'Current Password'}
                        </label>
                        <div className="relative">
                          <input
                            type={delShowPassword ? 'text' : 'password'}
                            value={delPassword}
                            onChange={(e) => setDelPassword(e.target.value)}
                            placeholder={isArabic ? 'أدخل كلمة المرور للتأكيد' : 'Enter password to confirm'}
                            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                          />
                          <button
                            type="button"
                            onClick={() => setDelShowPassword((p) => !p)}
                            className="absolute inset-y-0 end-2 flex items-center text-slate-400 hover:text-slate-600"
                          >
                            {delShowPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    )}

                    {delPreflight.hasVerifiedEmail && (
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          {isArabic ? 'رمز التحقق عبر البريد الإلكتروني (6 أرقام)' : 'Email Verification Code (6 digits)'}
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={24}
                          value={delOtp}
                          dir="ltr"
                          onChange={(e) => setDelOtp(normalizeOtpDigits(e.target.value, 6))}
                          placeholder={isArabic ? 'أدخل رمز التحقق المكون من 6 أرقام' : 'Enter the 6-digit verification code'}
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono tracking-widest text-center text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                        />
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-blue-500/10 border border-blue-500/20">
                          <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                            {delOtpCooldown > 0
                              ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(delOtpCooldown)})`
                              : delOtpSent
                              ? (isArabic ? 'لم يصلك رمز التحقق؟' : "Didn't receive the code?")
                              : (isArabic ? 'اطلب رمز التحقق أولاً:' : 'Request code first:')}
                          </span>
                          <button
                            type="button"
                            disabled={delOtpLoading || delOtpCooldown > 0 || (delPreflight.hasPassword !== false && !delPassword)}
                            onClick={async () => {
                              if (delOtpCooldown > 0 || delOtpLoading) return;
                              if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                                setDelError(
                                  isArabic
                                    ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                                    : 'No internet connection. Please check your network and try again.'
                                );
                                return;
                              }
                              const targetIds = resolveDeleteTargetIds(accountToDelete);
                              setDelOtpLoading(true);
                              setDelError(null);
                              try {
                                const otpRes = await apiService.requestAccountDeletionOtp({
                                  userId: targetIds.userId,
                                  email: targetIds.email || undefined,
                                  username: targetIds.username || undefined,
                                  password: delPassword,
                                  lang,
                                });
                                if (otpRes.success) {
                                  setDelOtpSent(true);
                                  setDelCdStorage(60, accountToDelete);
                                  onShowToast(
                                    otpRes.otp
                                      ? `${isArabic ? 'تم إرسال رمز الحذف: ' : 'Deletion Code: '}${otpRes.otp}`
                                      : (translateServerMessage(otpRes.message, lang) ||
                                          (isArabic
                                            ? 'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)'
                                            : 'Verification code (6 digits) sent to your email successfully — valid for 15 minutes (check Inbox & Spam).'))
                                  );
                                } else {
                                  if ((otpRes as any).remainingSeconds) {
                                    setDelOtpSent(true);
                                    setDelCdStorage(Number((otpRes as any).remainingSeconds), accountToDelete);
                                  }
                                  setDelError(
                                    translateServerMessage(otpRes.error, lang) ||
                                      (isArabic
                                        ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                        : 'Weak internet connection or unable to reach the server. Please try again.')
                                  );
                                }
                              } finally {
                                setDelOtpLoading(false);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                              delOtpCooldown > 0 || (delPreflight.hasPassword !== false && !delPassword)
                                ? 'bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-300/70 dark:border-slate-700 cursor-not-allowed'
                                : 'bg-blue-500/15 hover:bg-blue-500/25 text-blue-700 dark:text-blue-300 border-blue-500/30 cursor-pointer'
                            }`}
                          >
                            {delOtpLoading
                              ? (isArabic ? 'جارٍ الإرسال...' : 'Sending...')
                              : delOtpCooldown > 0
                              ? `${isArabic ? 'إعادة الإرسال بعد' : 'Resend in'} (${formatOtpCountdown(delOtpCooldown)})`
                              : delOtpSent
                              ? (isArabic ? 'إعادة إرسال الرمز' : 'Resend Code')
                              : (isArabic ? 'إرسال رمز التحقق' : 'Send Code')}
                          </button>
                        </div>
                      </div>
                    )}

                    {(delPreflight.twoFactorEnabled || delRequires2FA) && (
                      <div className="space-y-1">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          {isArabic ? 'رمز التحقق الثنائي (6 أرقام)' : 'Two-Factor Verification Code (6 digits)'}
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={24}
                          value={delTotpCode}
                          dir="ltr"
                          onChange={(e) => setDelTotpCode(normalizeOtpDigits(e.target.value, 6))}
                          placeholder={isArabic ? 'أدخل رمز التحقق الثنائي (6 أرقام)' : 'Enter the 6-digit 2FA code'}
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono tracking-widest text-center text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500/40"
                        />
                      </div>
                    )}
                  </div>
                ) : null}

                {delError && (
                  <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-start">
                    {delError}
                  </div>
                )}

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    disabled={delSubmitting}
                    onClick={() => setAccountToDelete(null)}
                    className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                  >
                    {isArabic ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      delSubmitting ||
                      delPreflightLoading ||
                      !delPreflight?.canDelete ||
                      (delPreflight?.hasPassword !== false && !delPassword) ||
                      (Boolean(delPreflight?.hasVerifiedEmail) && normalizeOtpDigits(delOtp, 6).length < 6) ||
                      ((Boolean(delPreflight?.twoFactorEnabled) || delRequires2FA) && normalizeOtpDigits(delTotpCode, 6).length < 6)
                    }
                    onClick={async () => {
                      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                        setDelError(
                          isArabic
                            ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                            : 'No internet connection. Please check your network and try again.'
                        );
                        return;
                      }
                      const cleanDelOtp = normalizeOtpDigits(delOtp, 6);
                      const cleanDelTotp = normalizeOtpDigits(delTotpCode, 6);
                      const id = accountToDelete.id;
                      setDelSubmitting(true);
                      setDelError(null);
                      try {
                        const res = await onDeleteAccount(id, {
                          password: delPassword || undefined,
                          otp: cleanDelOtp || undefined,
                          totpCode: cleanDelTotp || undefined,
                        });
                        if (res && res.success === false) {
                          if (res.requires2FA) {
                            setDelRequires2FA(true);
                          }
                          if (res.otpLocked) {
                            setDelOtpSent(false);
                            setDelOtp('');
                          }
                          setDelError(
                            translateServerMessage(res.error, lang) ||
                              (isArabic
                                ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                : 'Weak internet connection or unable to reach the server. Please try again.')
                          );
                        } else {
                          setAccountToDelete(null);
                        }
                      } finally {
                        setDelSubmitting(false);
                      }
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white shadow-sm transition-colors cursor-pointer"
                  >
                    {delSubmitting
                      ? (isArabic ? 'جارٍ الحذف...' : 'Deleting...')
                      : (isArabic ? 'حذف الحساب نهائياً' : 'Delete Permanently')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: DEVICE SECURITY */}
      {activeSection === 'SECURITY' && (
        <>
        <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isArabic ? 'أمان وقفل الحساب' : 'Account Security & Lock'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isArabic
                  ? 'إدارة قفل التطبيق وفتح القفل بالبصمة'
                  : 'Manage app lock and biometric unlock'}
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
                      {isArabic ? 'قفل التطبيق' : 'App Lock'}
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

              {lockSyncPasswordPrompt && lockSyncPendingPayload && authUser && (
                <div className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 space-y-2">
                  <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                    {isArabic
                      ? 'أدخل كلمة المرور الحالية للمتابعة:'
                      : 'Enter current password to continue:'}
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={lockSyncPasswordInput}
                      onChange={(ev) => {
                        setLockSyncPasswordInput(ev.target.value);
                        setLockSyncPasswordError('');
                      }}
                      placeholder={isArabic ? 'كلمة المرور الحالية' : 'Current password'}
                      className="flex-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#0D111D] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      disabled={lockSyncLoading || !lockSyncPasswordInput}
                      onClick={async () => {
                        if (!lockSyncPendingPayload || !lockSyncPasswordInput) return;
                        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                          setLockSyncPasswordError(
                            isArabic
                              ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                              : 'No internet connection. Please check your network and try again.'
                          );
                          return;
                        }
                        setLockSyncLoading(true);
                        setLockSyncPasswordError('');
                        try {
                          const res = await apiService.updateProfile({
                            userId: authUser.id,
                            ...lockSyncPendingPayload.serverPayload,
                            currentPassword: lockSyncPasswordInput,
                          });
                          if (!res.success) {
                            setLockSyncPasswordError(
                              translateServerMessage(res.error, lang) ||
                                (isArabic
                                  ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                  : 'Weak internet connection or unable to reach the server. Please try again.')
                            );
                            return;
                          }
                          if (res.user) {
                            apiService.updateSessionUser(res.user);
                            onUpdateAuthUser(res.user);
                          }
                          onSaveSecurity(lockSyncPendingPayload.localConfig);
                          setLockSyncPasswordPrompt(false);
                          setLockSyncPasswordInput('');
                          const msg = lockSyncPendingPayload.toastMessage;
                          setLockSyncPendingPayload(null);
                          if (msg) onShowToast(msg);
                        } finally {
                          setLockSyncLoading(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                    >
                      {lockSyncLoading ? (isArabic ? 'جاري...' : 'Processing...') : (isArabic ? 'تأكيد' : 'Confirm')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLockSyncPasswordPrompt(false);
                        setLockSyncPendingPayload(null);
                        setLockSyncPasswordInput('');
                        setLockSyncPasswordError('');
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      {isArabic ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>
                  {lockSyncPasswordError && (
                    <p className="text-[11px] font-semibold text-rose-500">{lockSyncPasswordError}</p>
                  )}
                </div>
              )}

              {security.isEnabled && (
                <>
                  {/* Lock Methods: PIN vs Pattern */}
                  <div className="grid grid-cols-2 gap-2 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        if (authUser && apiService.getCurrentSession()?.token && typeof navigator !== 'undefined' && navigator.onLine === false) {
                          onShowToast(
                            isArabic
                              ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                              : 'No internet connection. Please check your network and try again.'
                          );
                          return;
                        }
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
                        if (authUser && apiService.getCurrentSession()?.token && typeof navigator !== 'undefined' && navigator.onLine === false) {
                          onShowToast(
                            isArabic
                              ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                              : 'No internet connection. Please check your network and try again.'
                          );
                          return;
                        }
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
                      <span>{isArabic ? 'نمط النقاط (Pattern)' : 'Dot Pattern'}</span>
                    </button>
                  </div>

                  {/* Biometric Unlock Toggle (Fingerprint / Face ID) */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <Fingerprint className="w-5 h-5 text-emerald-500 flex-shrink-0" />
                        <div>
                          <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                            {isArabic ? 'فتح القفل بالبصمة' : 'Biometric Unlock'}
                          </h4>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {security.biometricsEnabled
                              ? (isArabic ? 'مفعل (بصمة الإصبع / الوجه)' : 'Enabled (Fingerprint / Face ID)')
                              : (isArabic ? 'معطل حالياً' : 'Disabled')}
                          </p>
                        </div>
                      </div>

                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          aria-label={isArabic ? 'تفعيل فتح القفل بالبصمة' : 'Enable biometric unlock'}
                          checked={Boolean(security.biometricsEnabled)}
                          onChange={async (e) => {
                            const enabled = e.target.checked;
                            if (authUser && apiService.getCurrentSession()?.user && typeof navigator !== 'undefined' && navigator.onLine === false) {
                              onShowToast(
                                isArabic
                                  ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                                  : 'No internet connection. Please check your network and try again.'
                              );
                              return;
                            }
                            if (enabled) {
                              const reg = await registerBiometricCredential(authUser?.id || activeAccount.id);
                              if (!reg) {
                                onShowToast(isArabic ? 'تعذر تفعيل البصمة على هذا الجهاز' : 'Could not enable biometrics on this device.');
                                return;
                              }
                              if (authUser && apiService.getCurrentSession()?.user) {
                                const srvReg = await apiService.registerWebAuthnKey(reg.credentialId, reg.publicKeySpki, { userId: authUser.id });
                                if (!srvReg.success) {
                                  if (srvReg.requiresPassword || srvReg.stepUpRequired) {
                                    setBioPendingAction({ enable: true, credentialId: reg.credentialId, publicKeySpki: reg.publicKeySpki });
                                    setBioPasswordPrompt(true);
                                    setBioPasswordInput('');
                                    setBioPasswordError('');
                                    return;
                                  }
                                  onShowToast(
                                    translateServerMessage(srvReg.error, lang) ||
                                      (isArabic
                                        ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                        : 'Weak internet connection or unable to reach the server. Please try again.')
                                  );
                                  return;
                                }
                                apiService.updateSessionUser({ biometricsEnabled: true });
                              }
                            } else if (authUser && apiService.getCurrentSession()?.user) {
                              const srvOff = await apiService.updateProfile({
                                userId: authUser.id,
                                biometricsEnabled: false,
                              });
                              if (!srvOff.success) {
                                setBioPendingAction({ enable: false });
                                setBioPasswordPrompt(true);
                                setBioPasswordInput('');
                                setBioPasswordError('');
                                return;
                              }
                              apiService.updateSessionUser({ biometricsEnabled: false });
                            }
                            setBioPasswordPrompt(false);
                            setBioPendingAction(null);
                            onSaveSecurity({
                              ...security,
                              biometricsEnabled: enabled,
                            });
                            onShowToast(
                              enabled
                                ? (isArabic ? 'تم تفعيل فتح القفل بالبصمة بنجاح ✓' : 'Biometric unlock enabled ✓')
                                : (isArabic ? 'تم إيقاف فتح القفل بالبصمة' : 'Biometric unlock disabled')
                            );
                          }}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                      </label>
                    </div>

                    {bioPasswordPrompt && bioPendingAction && authUser && (
                      <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
                        <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                          {isArabic ? 'أدخل كلمة المرور الحالية للمتابعة:' : 'Enter current password to continue:'}
                        </p>
                        <div className="flex items-center gap-2">
                          <input
                            type="password"
                            value={bioPasswordInput}
                            onChange={(ev) => {
                              setBioPasswordInput(ev.target.value);
                              setBioPasswordError('');
                            }}
                            placeholder={isArabic ? 'كلمة المرور الحالية' : 'Current password'}
                            className="flex-1 px-3 py-1.5 rounded-xl bg-white dark:bg-[#0D111D] border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                          />
                          <button
                            type="button"
                            disabled={bioPasswordLoading || !bioPasswordInput}
                            onClick={async () => {
                              if (!bioPendingAction || !bioPasswordInput) return;
                              if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                                setBioPasswordError(
                                  isArabic
                                    ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
                                    : 'No internet connection. Please check your network and try again.'
                                );
                                return;
                              }
                              setBioPasswordLoading(true);
                              setBioPasswordError('');
                              try {
                                const res = bioPendingAction.enable
                                  ? await apiService.registerWebAuthnKey(bioPendingAction.credentialId || '', bioPendingAction.publicKeySpki || '', {
                                      userId: authUser.id,
                                      currentPassword: bioPasswordInput,
                                    })
                                  : await apiService.updateProfile({
                                      userId: authUser.id,
                                      biometricsEnabled: false,
                                      currentPassword: bioPasswordInput,
                                    });
                                if (!res.success) {
                                  setBioPasswordError(
                                    translateServerMessage(res.error, lang) ||
                                      (isArabic
                                        ? 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'
                                        : 'Weak internet connection or unable to reach the server. Please try again.')
                                  );
                                  return;
                                }
                                apiService.updateSessionUser({ biometricsEnabled: bioPendingAction.enable });
                                onSaveSecurity({ ...security, biometricsEnabled: bioPendingAction.enable });
                                setBioPasswordPrompt(false);
                                setBioPendingAction(null);
                                setBioPasswordInput('');
                                onShowToast(
                                  bioPendingAction.enable
                                    ? (isArabic ? 'تم تفعيل فتح القفل بالبصمة بنجاح ✓' : 'Biometric unlock enabled ✓')
                                    : (isArabic ? 'تم إيقاف فتح القفل بالبصمة' : 'Biometric unlock disabled')
                                );
                              } finally {
                                setBioPasswordLoading(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                          >
                            {bioPasswordLoading ? (isArabic ? 'جاري...' : 'Processing...') : (isArabic ? 'تأكيد' : 'Confirm')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setBioPasswordPrompt(false);
                              setBioPendingAction(null);
                              setBioPasswordInput('');
                              setBioPasswordError('');
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            {isArabic ? 'إلغاء' : 'Cancel'}
                          </button>
                        </div>
                        {bioPasswordError && (
                          <p className="text-[11px] font-semibold text-rose-500">{bioPasswordError}</p>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : securityStep === 'setup-pin' ? (
            <div className="space-y-4 p-4 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-center animate-in fade-in">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                {!isConfirmingPin
                  ? isArabic ? 'أدخل رمز PIN الجديد (4 أرقام)' : 'Enter New 4-Digit PIN'
                  : isArabic ? 'أعد إدخال رمز PIN للتأكيد' : 'Re-enter PIN to confirm'}
              </h4>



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
                  lang={lang}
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
                  ? isArabic ? 'ارسم نمط القفل الجديد (وصل 4 نقاط على الأقل)' : 'Draw new lock pattern (connect at least 4 dots)'
                  : isArabic ? 'أعد رسم النمط للتأكيد' : 'Redraw pattern to confirm'}
              </h4>

              {errorMsg && (
                <p className="text-xs text-rose-500 font-semibold">{errorMsg}</p>
              )}

              <div className="flex justify-center my-2">
                <PatternLock
                  key={`${isConfirmingPattern ? 'pattern-confirm' : 'pattern-setup'}-${patternAttemptKey}`}
                  onComplete={handlePatternComplete}
                  disabled={false}
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  setSecurityStep('main');
                  setIsConfirmingPattern(false);
                  setPatternInput([]);
                  setPatternAttemptKey(0);
                  setErrorMsg('');
                }}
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
