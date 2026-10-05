import React, { useState } from 'react';
import {
  User,
  Shield,
  ShieldCheck,
  Lock,
  KeyRound,
  Grid,
  Fingerprint,
  Layers,
  Plus,
  Trash2,
  Wifi,
  WifiOff,
  CloudUpload,
  CloudCheck,
  LogOut,
  Sparkles,
  Phone,
  Mail,
  Calendar,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { UserAccount, AppSyncMode, Contact, Transaction } from '../types';
import { SecurityConfig, LockMethod, AppSettings } from '../services/storageService';
import { AuthUser, apiService } from '../services/apiService';
import { Language } from '../utils/translations';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';

interface AccountSecurityViewProps {
  authUser: AuthUser | null;
  accounts: UserAccount[];
  activeAccount: UserAccount;
  onUpdateAccount: (id: string, updates: Partial<UserAccount>) => void;
  onSwitchAccount: (id: string) => void;
  onCreateAccount: (data: Omit<UserAccount, 'id' | 'createdAt'>) => void;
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
}) => {
  const isArabic = lang === 'ar';

  // Sub-tabs inside Account & Security
  const [activeSection, setActiveSection] = useState<'PROFILE' | 'ACCOUNTS' | 'SECURITY'>('PROFILE');

  // Profile Edit State
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [name, setName] = useState(activeAccount.name || '');
  const [phone, setPhone] = useState(activeAccount.phone || '');
  const [age, setAge] = useState<string>(activeAccount.age ? String(activeAccount.age) : '');
  const [avatarColor, setAvatarColor] = useState(activeAccount.avatarColor || AVATAR_COLORS[0]);

  // New Account State
  const [isAddingAccount, setIsAddingAccount] = useState(false);
  const [newAccName, setNewAccName] = useState('');
  const [newAccMode, setNewAccMode] = useState<AppSyncMode>('OFFLINE');
  const [newAccColor, setNewAccColor] = useState(AVATAR_COLORS[1]);

  // Security Setup Modal State
  const [securityStep, setSecurityStep] = useState<'main' | 'setup-pin' | 'setup-pattern'>('main');
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [isConfirmingPin, setIsConfirmingPin] = useState(false);

  const [patternInput, setPatternInput] = useState<number[]>([]);
  const [isConfirmingPattern, setIsConfirmingPattern] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Server Sync State
  const [isSyncing, setIsSyncing] = useState(false);

  // Sync to Cloud
  const handleSyncCloud = async () => {
    if (!authUser) return;
    setIsSyncing(true);
    const res = await apiService.backupLedger({
      userId: authUser.id,
      accountId: activeAccount.id,
      mode: activeAccount.mode,
      contacts,
      transactions,
      walletCash,
    });
    setIsSyncing(false);
    if (res.success) {
      onShowToast(
        isArabic
          ? 'تمت مزامنة المعاملات والجهات مع السيرفر بنجاح لحمايتها من الضياع ✓'
          : 'Transactions & contacts synced to server!'
      );
    } else {
      onShowToast(res.error || (isArabic ? 'تعذر المزامنة مع السيرفر' : 'Sync error'));
    }
  };

  // Save Profile Changes
  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    onUpdateAccount(activeAccount.id, {
      name: name.trim(),
      phone: phone.trim() || undefined,
      age: age ? parseInt(age, 10) : undefined,
      avatarColor,
    });
    setIsEditingProfile(false);
  };

  // Create New Account
  const handleCreateNewAccount = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAccName.trim()) return;

    onCreateAccount({
      name: newAccName.trim(),
      avatarColor: newAccColor,
      mode: newAccMode,
      phone: '',
    });

    setNewAccName('');
    setIsAddingAccount(false);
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
      {/* Top Banner / User Welcome */}
      <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm flex items-center justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-12 h-12 rounded-2xl bg-gradient-to-br ${
              activeAccount.avatarColor || AVATAR_COLORS[0]
            } flex items-center justify-center text-white text-lg font-bold shadow-md shadow-emerald-500/20 flex-shrink-0`}
          >
            {activeAccount.name.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                {activeAccount.name}
              </h2>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  activeAccount.mode === 'ONLINE'
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                {activeAccount.mode === 'ONLINE'
                  ? isArabic ? 'أونلاين' : 'Online'
                  : isArabic ? 'أوفلاين' : 'Offline'}
              </span>
            </div>
            {authUser && (
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate flex items-center gap-1.5 mt-0.5 font-mono">
                <Mail className="w-3 h-3 text-slate-400" />
                <span>{authUser.email}</span>
                <span className="text-slate-300 dark:text-slate-600">•</span>
                <span>@{authUser.username}</span>
              </p>
            )}
          </div>
        </div>

        {/* Cloud Sync Button */}
        <button
          type="button"
          onClick={handleSyncCloud}
          disabled={isSyncing}
          className="p-2.5 rounded-2xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer shadow-xs flex-shrink-0"
          title={isArabic ? 'مزامنة السجلات مع السيرفر' : 'Sync to server'}
        >
          <CloudUpload className={`w-4 h-4 ${isSyncing ? 'animate-bounce' : ''}`} />
          <span className="text-xs font-bold hidden sm:inline">
            {isArabic ? 'مزامنة السيرفر' : 'Cloud Sync'}
          </span>
        </button>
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
                className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
              >
                {isArabic ? 'تعديل البيانات' : 'Edit Info'}
              </button>
            )}
          </div>

          {isEditingProfile ? (
            <form onSubmit={handleSaveProfile} className="space-y-3 pt-1">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'الاسم' : 'Name'}
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'رقم الهاتف' : 'Phone'}
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+961..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    {isArabic ? 'العمر' : 'Age'}
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="120"
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                    placeholder="25"
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Avatar color picker */}
              <div className="space-y-1 pt-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  {isArabic ? 'لون الصورة الرمزية' : 'Avatar Color'}
                </label>
                <div className="flex items-center gap-2">
                  {AVATAR_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setAvatarColor(col)}
                      className={`w-7 h-7 rounded-xl bg-gradient-to-br ${col} transition-transform ${
                        avatarColor === col ? 'scale-125 ring-2 ring-emerald-500 ring-offset-2 dark:ring-offset-slate-900' : 'opacity-70 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md"
                >
                  {isArabic ? 'حفظ التعديلات' : 'Save Changes'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingProfile(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold"
                >
                  {isArabic ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3 pt-1">
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'الاسم:' : 'Name:'}</span>
                  <span className="font-bold text-slate-900 dark:text-white">{activeAccount.name}</span>
                </div>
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
                <div className="flex items-center justify-between pt-1 border-t border-slate-200/60 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'حالة السيرفر:' : 'Server Backup:'}</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                    <CloudCheck className="w-3.5 h-3.5" />
                    <span>{isArabic ? 'محمي ومحفوظ بالسيرفر' : 'Backed up'}</span>
                  </span>
                </div>
              </div>

              {/* Logout Button */}
              <button
                type="button"
                onClick={onLogout}
                className="w-full py-2.5 rounded-2xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>{isArabic ? 'تسجيل الخروج من الحساب' : 'Logout of Account'}</span>
              </button>
            </div>
          )}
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

          {/* Add Account Form */}
          {isAddingAccount && (
            <form onSubmit={handleCreateNewAccount} className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 space-y-3 animate-in fade-in">
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                {isArabic ? 'إضافة حساب جديد (متجر / سفر / شخصي)' : 'Create New Account'}
              </h4>
              <input
                type="text"
                required
                value={newAccName}
                onChange={(e) => setNewAccName(e.target.value)}
                placeholder={isArabic ? 'اسم الحساب (مثال: متجري، حساب السفر...)' : 'Account name (e.g. Travel, Store...)'}
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white font-semibold"
              />

              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setNewAccMode('OFFLINE')}
                  className={`p-2 rounded-xl border text-center font-semibold transition-all cursor-pointer ${
                    newAccMode === 'OFFLINE'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isArabic ? 'أوفلاين (Offline)' : 'Offline'}
                </button>
                <button
                  type="button"
                  onClick={() => setNewAccMode('ONLINE')}
                  className={`p-2 rounded-xl border text-center font-semibold transition-all cursor-pointer ${
                    newAccMode === 'ONLINE'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isArabic ? 'أونلاين (Online)' : 'Online'}
                </button>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs"
                >
                  {isArabic ? 'إنشاء وتفعيل الحساب' : 'Create & Activate'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddingAccount(false)}
                  className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs"
                >
                  {isArabic ? 'إلغاء' : 'Cancel'}
                </button>
              </div>
            </form>
          )}

          {/* Accounts List */}
          <div className="space-y-2">
            {accounts.map((acc) => {
              const isCurrent = acc.id === activeAccount.id;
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
                    onClick={() => onSwitchAccount(acc.id)}
                    className="flex items-center gap-3 cursor-pointer flex-1 min-w-0"
                  >
                    <div
                      className={`w-9 h-9 rounded-xl bg-gradient-to-br ${
                        acc.avatarColor || AVATAR_COLORS[0]
                      } flex items-center justify-center text-white font-bold text-xs shadow-xs`}
                    >
                      {acc.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {acc.name}
                        </h4>
                        {isCurrent && (
                          <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-emerald-500 text-white">
                            {isArabic ? 'النشط حالياً' : 'Active'}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400">
                        {acc.mode === 'ONLINE'
                          ? isArabic ? 'أونلاين (توثيق متبادل)' : 'Online'
                          : isArabic ? 'أوفلاين (محلي منفصل)' : 'Offline'}
                      </span>
                    </div>
                  </div>

                  {/* Mode switcher toggle inside current account */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateAccount(acc.id, {
                          mode: acc.mode === 'ONLINE' ? 'OFFLINE' : 'ONLINE',
                        })
                      }
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                        acc.mode === 'ONLINE'
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                      title={isArabic ? 'التحويل بين أوفلاين وأونلاين' : 'Toggle mode'}
                    >
                      {acc.mode === 'ONLINE' ? 'Online' : 'Offline'}
                    </button>

                    {/* Delete button (if more than 1) */}
                    {!isCurrent && accounts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onDeleteAccount(acc.id)}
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
        </div>
      )}

      {/* SECTION 3: DEVICE SECURITY (Local strictly to phone!) */}
      {activeSection === 'SECURITY' && (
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
                        : isArabic ? 'معطل' : 'Disabled'}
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
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
                </label>
              </div>

              {/* Lock Method Switchers (If Enabled) */}
              {security.isEnabled && (
                <div className="space-y-2 pt-1">
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block">
                    {isArabic ? 'تغيير طريقة القفل:' : 'Change Lock Method:'}
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSecurityStep('setup-pin');
                        setPinInput('');
                        setPinConfirm('');
                        setIsConfirmingPin(false);
                        setErrorMsg('');
                      }}
                      className={`p-3 rounded-2xl border text-center transition-all flex flex-col items-center gap-1.5 cursor-pointer ${
                        security.method === 'pin'
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161B28] text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <KeyRound className="w-5 h-5 stroke-[2]" />
                      <span className="text-xs">{isArabic ? 'رمز PIN (أرقام)' : 'PIN Code'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSecurityStep('setup-pattern');
                        setPatternInput([]);
                        setIsConfirmingPattern(false);
                        setErrorMsg('');
                      }}
                      className={`p-3 rounded-2xl border text-center transition-all flex flex-col items-center gap-1.5 cursor-pointer ${
                        security.method === 'pattern'
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-bold'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#161B28] text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <Grid className="w-5 h-5 stroke-[2]" />
                      <span className="text-xs">{isArabic ? 'النمط (رسم 3x3)' : 'Pattern Lock'}</span>
                    </button>
                  </div>

                  {/* Biometrics Toggle */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between mt-2">
                    <div className="flex items-center gap-2.5">
                      <Fingerprint className="w-5 h-5 text-slate-500 dark:text-slate-400 flex-shrink-0" />
                      <div>
                        <h5 className="text-xs font-bold text-slate-900 dark:text-white">
                          {isArabic ? 'بصمة الإصبع أو الوجه' : 'Biometrics (Face/Fingerprint)'}
                        </h5>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          {isArabic ? 'فتح التطبيق بسرعة بمستشعر هاتفك' : 'Unlock via phone sensor'}
                        </p>
                      </div>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={security.biometricsEnabled}
                        onChange={(e) =>
                          onSaveSecurity({
                            ...security,
                            biometricsEnabled: e.target.checked,
                          })
                        }
                        className="sr-only peer"
                      />
                      <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
                    </label>
                  </div>

                  {/* Lock App Now Button */}
                  <button
                    type="button"
                    onClick={onLockNow}
                    className="w-full py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-emerald-600 dark:hover:bg-emerald-500 font-bold text-xs flex items-center justify-center gap-2 shadow-md cursor-pointer transition-all active:scale-[0.98] mt-3"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{isArabic ? 'قفل التطبيق الآن' : 'Lock App Now'}</span>
                  </button>
                </div>
              )}
            </div>
          ) : securityStep === 'setup-pin' ? (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isConfirmingPin
                    ? isArabic ? 'تأكيد رمز PIN' : 'Confirm PIN'
                    : isArabic ? 'أدخل رمز PIN الجديد' : 'Enter New PIN'}
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isConfirmingPin
                    ? isArabic ? 'أعد إدخال نفس الرمز المكون من 4 أرقام للتأكيد' : 'Re-enter PIN'
                    : isArabic ? 'اختر 4 أرقام سهلة التذكر' : 'Choose 4 digits'}
                </p>
              </div>

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs text-center">
                  {errorMsg}
                </div>
              )}

              <PinKeypad
                pin={isConfirmingPin ? pinConfirm : pinInput}
                onKeyPress={handlePinDigit}
                onDelete={() => {
                  if (isConfirmingPin) {
                    setPinConfirm((prev) => prev.slice(0, -1));
                  } else {
                    setPinInput((prev) => prev.slice(0, -1));
                  }
                }}
              />

              <button
                type="button"
                onClick={() => setSecurityStep('main')}
                className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold"
              >
                {isArabic ? 'رجوع' : 'Back'}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="text-center space-y-1">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {isConfirmingPattern
                    ? isArabic ? 'تأكيد النمط' : 'Confirm Pattern'
                    : isArabic ? 'ارسم النمط الجديد' : 'Draw Pattern'}
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isConfirmingPattern
                    ? isArabic ? 'أعد رسم نفس النمط للتأكيد' : 'Draw same pattern again'
                    : isArabic ? 'صل على الأقل 4 نقاط' : 'Connect at least 4 dots'}
                </p>
              </div>

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs text-center">
                  {errorMsg}
                </div>
              )}

              <div className="flex justify-center py-2">
                <PatternLock onComplete={handlePatternComplete} />
              </div>

              <button
                type="button"
                onClick={() => setSecurityStep('main')}
                className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold"
              >
                {isArabic ? 'رجوع' : 'Back'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
