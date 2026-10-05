import React, { useState, useEffect } from 'react';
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
} from 'lucide-react';
import { apiService, AuthUser } from '../services/apiService';
import { Language } from '../utils/translations';

interface AuthScreenProps {
  onSuccess: (user: AuthUser) => void;
  lang: Language;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onSuccess, lang }) => {
  const isArabic = lang === 'ar';
  const [authMode, setAuthMode] = useState<'LOGIN' | 'REGISTER' | 'VERIFY_OTP'>('LOGIN');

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
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  // UI state
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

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
      setErrorMessage(res.error || (isArabic ? 'بيانات الدخول غير صحيحة' : 'Invalid login credentials'));
    }
  };

  const handleStartRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!username.trim() || !email.trim() || !password || !name.trim()) {
      setErrorMessage(
        isArabic
          ? 'يرجى ملء جميع الحقول المطلوبة (الاسم، اسم المستخدم، البريد، وكلمة المرور)'
          : 'Please fill all required fields'
      );
      return;
    }

    if (password.length < 6) {
      setErrorMessage(
        isArabic ? 'يجب أن تتكون كلمة المرور من 6 خانات على الأقل' : 'Password must be at least 6 characters'
      );
      return;
    }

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
      setDevOtp(res.devOtp || null);
      setAuthMode('VERIFY_OTP');
      setResendCooldown(60);
      setOtpInput('');
      setSuccessNotice(
        isArabic
          ? `تم إرسال رمز التحقق (OTP) إلى بريدك الإلكتروني: ${email.trim()}`
          : `Verification OTP sent to: ${email.trim()}`
      );
    } else {
      setErrorMessage(
        res.error ||
          (isArabic
            ? 'تعذر بدء عملية التسجيل، يرجى المحاولة باسم مستخدم أو بريد مختلف'
            : 'Could not initiate registration')
      );
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanOtp = otpInput.trim();
    if (!cleanOtp || cleanOtp.length < 4) {
      setErrorMessage(
        isArabic ? 'يرجى إدخال رمز التحقق المكون من 6 أرقام' : 'Please enter the 6-digit OTP code'
      );
      return;
    }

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
        res.error || (isArabic ? 'رمز التحقق غير صحيح أو انتهت صلاحيته' : 'Invalid or expired OTP')
      );
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || loading) return;
    setErrorMessage(null);
    setLoading(true);

    const res = await apiService.registerResendOtp(email.trim().toLowerCase());
    setLoading(false);

    if (res.success) {
      setDevOtp(res.devOtp || null);
      setResendCooldown(60);
      setSuccessNotice(
        isArabic ? 'تم إرسال رمز تحقق جديد بنجاح إلى بريدك' : 'New code sent to your email'
      );
    } else {
      setErrorMessage(res.error || (isArabic ? 'تعذر إعادة إرسال الرمز' : 'Could not resend OTP'));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-auto animate-in zoom-in-95 duration-200">
        {/* Brand Header */}
        <div className="p-6 text-center border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/60 dark:bg-[#151A27]/60">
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
              <span className="leading-snug">{errorMessage}</span>
            </div>
          )}

          {successNotice && (
            <div className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-start gap-2 animate-in fade-in">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span className="leading-snug">{successNotice}</span>
            </div>
          )}

          {authMode === 'LOGIN' && (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'اسم المستخدم أو البريد الإلكتروني' : 'Username or Email'}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={isArabic ? 'أدخل اسمك أو بريدك...' : 'Enter username or email...'}
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {isArabic ? 'كلمة المرور' : 'Password'}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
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
                  placeholder={isArabic ? 'مثال: أحمد المرعبي' : 'e.g. Ahmad'}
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
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder="ahmad_2026"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono"
                  />
                </div>
              </div>

              {/* Email (Unique) */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'البريد الإلكتروني للتحقق' : 'Email (For Verification)'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="user@example.com"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono"
                  />
                </div>
              </div>

              {/* Password */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>{isArabic ? 'كلمة المرور' : 'Password'}</span>
                  <span className="text-[10px] text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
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
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+961..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 font-mono"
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
                disabled={loading}
                className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/25 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2 mt-2"
              >
                {loading ? (
                  <span>{isArabic ? 'جارٍ إرسال رمز التحقق...' : 'Sending verification code...'}</span>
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
            <form onSubmit={handleVerifyOtp} className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-200">
              <div className="text-center space-y-1">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {isArabic ? 'أدخل رمز التحقق (OTP) المرسل إلى بريدك:' : 'Enter the verification OTP sent to:'}
                </p>
                <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 font-mono bg-emerald-500/10 py-1 px-2.5 rounded-lg inline-block">
                  {email}
                </p>
              </div>



              <div className="space-y-1.5">
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    autoFocus
                    className="w-full text-center tracking-[8px] font-mono text-lg font-extrabold py-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border-2 border-emerald-500/50 dark:border-emerald-500/40 text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <p className="text-[10px] text-slate-400 text-center">
                  {isArabic ? 'رمز التحقق مكوّن من 6 أرقام وصالح لمدة 10 دقائق' : '6-digit code valid for 10 minutes'}
                </p>
              </div>

              <button
                type="submit"
                disabled={loading || otpInput.trim().length < 4}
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
  );
};
