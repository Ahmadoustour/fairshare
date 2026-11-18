/**
 * FairShare - Bilingual Arabic & English Localization Dictionary
 */

import { safeString } from './safeString';

export type Language = 'ar' | 'en';

export const TRANSLATIONS = {
  ar: {
    appName: 'FairShare',
    tagline: 'المتتبع الذكي للمصاريف والديون والتصفيات',
    activityLog: 'سجل المعاملات',
    contactsAndNet: 'الأشخاص والأرصدة',
    quickInput: 'إضافة معاملة',
    editContact: 'تعديل بيانات الشخص',
    saveContactChanges: 'حفظ التعديلات',
    phone: 'رقم الهاتف (اختياري)',
    chooseColor: 'اختر لون الأفاتار',
    themeToggle: 'تبديل المظهر',
    themeLight: 'الوضع الصباحي',
    themeDark: 'الوضع الليلي',

    // Financial Cards & Wallet Logic
    activeWalletTitle: 'محفظتك',
    activeWalletSub: 'إذا كنت تريد زيادة الأموال إلى محفظتك، أضف معاملة استلام عوائد.',
    netWorthTitle: 'صافي أموالك بعد تصفية الديون والمصاريف',

    // Smart Multi-Currency Features
    secondaryCurrencyTitle: 'القيمة الموازية بالسعر الحقيقي',
    refreshRates: 'تحديث السعر الحي',
    ratesUpdated: 'تم تحديث أسعار العملات الحية بنجاح!',
    ratesOutdatedWarning: 'أسعار الصرف غير محدثة بسبب انقطاع الاتصال - يرجى المراجعة يدوياً أو تشغيل الواي فاي أو 4G',
    txCurrencyLabel: 'عملة الحركة:',

    overallNetTitle: 'صافي الديون المعلقة مع الناس',
    youOweInTotal: 'إجمالي ديون عليك مطلوب سدادها',
    youAreOwedInTotal: 'إجمالي أموال لك عند الناس',
    allSettled: 'ذمتك المالية مصفّاة بالكامل (0.00)',
    
    // Quick Input Modes
    tabDebt: 'معاملة دين',
    tabDirect: 'معاملة عوائد او مصاريف',
    quickInputTitle: 'إضافة معاملة',
    contactName: 'جهة الاتصال',
    contactPlaceholder: 'مثال: أحمد، محمد، زميل العمل...',
    signedAmount: 'المبلغ المحدد',
    theyGaveYou: 'دين عليك',
    youPaidThem: 'دين لك',
    incomePlus: 'عوائد',
    expenseMinus: 'مصاريف',
    category: 'التصنيف',
    customCategoryLabel: 'اكتب اسم التصنيف المخصص:',
    customCategoryPlaceholder: 'مثال: صيانة سيارة، هدية، اشتراك نادي...',
    note: 'ملاحظة / وصف (اختياري)',
    notePlaceholder: 'مثال: حساب العشاء، تاكسي المطار، دفعة كاش...',
    recordEntry: 'تسجيل المعاملة',
    duplicateWarning: 'تم تسجيل نفس المعاملة منذ قليل! يرجى التأكد قبل التكرار.',

    // Categories
    catGeneral: 'عام',
    catFood: 'طعام ومطاعم',
    catRent: 'إيجار وفواتير',
    catGroceries: 'بقالة وسوبرماركت',
    catTransport: 'مواصلات وتوصيل',
    catEntertainment: 'ترفيه وطلعات',
    catShopping: 'تسوق ومشتريات',
    catTravel: 'سفر ورحلات',
    catLoan: 'تسليف وتسديد',
    catOther: 'أخرى (مخصص)',

    // Unified Feed
    searchPlaceholder: 'ابحث بالاسم أو الملاحظة أو التصنيف...',
    searchContactsPlaceholder: 'ابحث عن أي شخص بالاسم أو الملاحظة...',
    all: 'الكل',
    dueDateExpenseOptional: 'أجل / مهلة المصروف',
    dueDateIncomeOptional: 'أجل / موعد استلام العائد',
    dueDateDebtOptional: 'أجل / مهلة سداد الدين',
    today: 'اليوم',
    yesterday: 'أمس',
    noTransactions: 'لا توجد معاملات مسجلة بعد',
    noTransactionsSub: 'اضغط على زر إضافة معاملة (+) لإضافة أول معاملة نقدية أو دين.',

    // Delete Confirm Dialog
    deleteConfirmTitle: 'تأكيد حذف المعاملة',
    deleteConfirmMessage: 'هل أنت متأكد من رغبتك في حذف هذه المعاملة؟ لا يؤثر ذلك على الأرصدة أو الكاش.',
    confirmDelete: 'نعم، احذف المعاملة',
    cancel: 'إلغاء',

    // Contacts & Inline Details
    contactsSubtitle: 'اضغط على أي شخص لرؤية تفاصيل ما أخذه ودفعه بالأسفل',
    whatsappShare: 'تصدير لواتساب',
    editPersonBtn: 'تعديل',
    transactionsCount: 'معاملات',
    youOwe: 'عليك',
    owesYou: 'لك',
    inlineRecentActivity: 'سجل المعاملات :',
    hideDetails: 'إخفاء التفاصيل ▲',
    showDetails: 'عرض التفاصيل بالأسفل ▼',
    noContactsFound: 'لا توجد نتائج مطابقة لبحثك',

    // Logout Modal
    logoutConfirmTitle: 'تأكيد تسجيل الخروج',
    logoutConfirmMessage: 'هل أنت متأكد من رغبتك في تسجيل الخروج من حسابك؟ ستحتاج إلى تسجيل الدخول مجدداً للوصول إلى سجلاتك وبياناتك.',
    confirmLogoutBtn: 'تأكيد تسجيل الخروج',

    // Actions & Feedback
    txDeletedSuccess: 'تم حذف المعاملة من السجل.',
    contactUpdated: 'تم تعديل بيانات الشخص بنجاح.',
  },
  en: {
    appName: 'FairShare',
    tagline: 'Smart Tracker for Expenses, Debts & Settlements',
    activityLog: 'Transactions Log',
    contactsAndNet: 'People & Balances',
    quickInput: 'Add Transaction',
    editContact: 'Edit Person Details',
    saveContactChanges: 'Save Changes',
    phone: 'Phone Number (Optional)',
    chooseColor: 'Choose Avatar Color',
    themeToggle: 'Toggle Theme',
    themeLight: 'Light Mode',
    themeDark: 'Dark Mode',

    // Financial Cards & Wallet Logic
    activeWalletTitle: 'Your Wallet',
    activeWalletSub: 'To increase your wallet funds, add an income transaction.',
    netWorthTitle: 'Your Net Funds After Settling Debts & Expenses',

    // Smart Multi-Currency Features
    secondaryCurrencyTitle: 'Equivalent Value at Real Rate',
    refreshRates: 'Update Live Rate',
    ratesUpdated: 'Live exchange rates updated successfully!',
    ratesOutdatedWarning: 'Exchange rates are outdated due to connection loss - please review manually or turn on Wi-Fi or 4G',
    txCurrencyLabel: 'Transaction Currency:',

    overallNetTitle: 'Net Pending Debts with People',
    youOweInTotal: 'Total debts you owe to pay',
    youAreOwedInTotal: 'Total money owed to you by people',
    allSettled: 'Your financial standing is fully settled (0.00)',

    // Quick Input Modes
    tabDebt: 'Debt Transaction',
    tabDirect: 'Income or Expense Transaction',
    quickInputTitle: 'Add Transaction',
    contactName: 'Contact',
    contactPlaceholder: 'e.g. John, Alex, Colleague...',
    signedAmount: 'Specified Amount',
    theyGaveYou: 'Debt you owe',
    youPaidThem: 'Debt owed to you',
    incomePlus: 'Income',
    expenseMinus: 'Expenses',
    category: 'Category',
    customCategoryLabel: 'Write custom category name:',
    customCategoryPlaceholder: 'e.g. Car repair, Gift, Gym subscription...',
    note: 'Note / Description (Optional)',
    notePlaceholder: 'e.g. Dinner bill, Airport taxi, Cash payment...',
    recordEntry: 'Record Transaction',
    duplicateWarning: 'The same transaction was just recorded! Please verify before repeating.',

    // Categories
    catGeneral: 'General',
    catFood: 'Food & Dining',
    catRent: 'Rent & Utilities',
    catGroceries: 'Groceries & Supermarket',
    catTransport: 'Transport & Delivery',
    catEntertainment: 'Entertainment & Outings',
    catShopping: 'Shopping & Purchases',
    catTravel: 'Travel & Trips',
    catLoan: 'Loan & Repayment',
    catOther: 'Other (Custom)',

    // Unified Feed
    searchPlaceholder: 'Search by name, note, or category...',
    searchContactsPlaceholder: 'Search any person by name or note...',
    all: 'All',
    dueDateExpenseOptional: 'Expense Term / Deadline',
    dueDateIncomeOptional: 'Income Term / Receipt Date',
    dueDateDebtOptional: 'Debt Term / Repayment Deadline',
    today: 'Today',
    yesterday: 'Yesterday',
    noTransactions: 'No transactions recorded yet',
    noTransactionsSub: 'Tap Add Transaction (+) to record your first cash or debt transaction.',

    // Delete Confirm Dialog
    deleteConfirmTitle: 'Confirm Transaction Deletion',
    deleteConfirmMessage: 'Are you sure you want to delete this transaction? This does not affect balances or cash.',
    confirmDelete: 'Yes, Delete Transaction',
    cancel: 'Cancel',

    // Contacts & Inline Details
    contactsSubtitle: 'Tap any person to view details of what they took and paid below',
    whatsappShare: 'Export to WhatsApp',
    editPersonBtn: 'Edit',
    transactionsCount: 'transactions',
    youOwe: 'You owe',
    owesYou: 'Owed to you',
    inlineRecentActivity: 'Transactions Log:',
    hideDetails: 'Hide Details ▲',
    showDetails: 'Show Details Below ▼',
    noContactsFound: 'No results matching your search',

    // Logout Modal
    logoutConfirmTitle: 'Confirm Log Out',
    logoutConfirmMessage: 'Are you sure you want to log out of your account? You will need to sign in again to access your records and data.',
    confirmLogoutBtn: 'Confirm Log Out',

    // Actions & Feedback
    txDeletedSuccess: 'Transaction deleted from log.',
    contactUpdated: 'Person details updated successfully.',
  },
};

/**
 * Universal dynamic category translator between Arabic and English
 */
export function translateCategory(cat: string | undefined, lang: Language): string {
  if (!cat) return '';
  const isAr = lang === 'ar';

  const mapToAr: Record<string, string> = {
    'General': 'عام',
    'Food & Dining': 'طعام ومطاعم',
    'Rent & Utilities': 'إيجار وفواتير',
    'Groceries': 'بقالة وسوبرماركت',
    'Groceries & Supermarket': 'بقالة وسوبرماركت',
    'Transport & Uber': 'مواصلات وتوصيل',
    'Transport & Delivery': 'مواصلات وتوصيل',
    'Entertainment': 'ترفيه وطلعات',
    'Entertainment & Outings': 'ترفيه وطلعات',
    'Shopping': 'تسوق ومشتريات',
    'Shopping & Purchases': 'تسوق ومشتريات',
    'Travel': 'سفر ورحلات',
    'Travel & Trips': 'سفر ورحلات',
    'Loan & Repayment': 'تسليف وتسديد',
    'Other': 'أخرى (مخصص)',
    'Other (Custom)': 'أخرى (مخصص)',
  };

  const mapToEn: Record<string, string> = {
    'عام': 'General',
    'طعام ومطاعم': 'Food & Dining',
    'إيجار وفواتير': 'Rent & Utilities',
    'بقالة وسوبرماركت': 'Groceries & Supermarket',
    'مواصلات وتوصيل': 'Transport & Delivery',
    'مواصلات ونقل': 'Transport & Delivery',
    'ترفيه وطلعات': 'Entertainment & Outings',
    'ترفيه': 'Entertainment & Outings',
    'تسوق ومشتريات': 'Shopping & Purchases',
    'سفر ورحلات': 'Travel & Trips',
    'سفر': 'Travel & Trips',
    'تسليف وتسديد': 'Loan & Repayment',
    'قرض وسداد': 'Loan & Repayment',
    'أخرى': 'Other',
    'أخرى (مخصص)': 'Other (Custom)',
    'Groceries': 'Groceries & Supermarket',
    'Transport & Uber': 'Transport & Delivery',
    'Entertainment': 'Entertainment & Outings',
    'Shopping': 'Shopping & Purchases',
    'Travel': 'Travel & Trips',
  };

  if (isAr) {
    return mapToAr[cat] || cat;
  } else {
    return mapToEn[cat] || cat;
  }
}

/**
 * Universal dynamic account name translator between Arabic and English
 */
export function formatAccountName(name: string | undefined | null, lang: Language): string {
  if (!name || name === 'حسابي' || name === 'My Account') {
    return lang === 'ar' ? 'حسابي' : 'My Account';
  }
  return name;
}

/**
 * Universal server/API error and notification translator
 */
export function translateServerMessage(msg: any, lang: Language): string {
  if (!msg) return '';
  const safe = safeString(msg).trim();
  if (!safe) return '';

  const isAr = lang === 'ar';

  // Defensive guard against raw JavaScript runtime engine TypeError/SyntaxError strings leaking to UI
  if (
    safe.includes('is not a function') ||
    safe.includes('Cannot read property') ||
    safe.includes('Cannot read properties') ||
    safe.includes('undefined is not') ||
    safe.includes('[object Object]')
  ) {
    return isAr
      ? 'حدث خطأ غير متوقع أثناء معالجة الطلب، يرجى إعادة المحاولة'
      : 'An unexpected error occurred while processing your request, please try again.';
  }

  const trimmed = safe;

  const toEnMap: Record<string, string> = {
    'البريد الإلكتروني غير مسجل بالسيرفر ولم يتم العثور عليه. يرجى التأكد من البريد أو إنشاء حساب جديد.': 'This email is not registered on the server. Please check your email or create a new account.',
    'البريد الإلكتروني غير مسجل بالسيرفر ولم يتم العثور عليه': 'This email is not registered on the server.',
    'البريد الإلكتروني مسجل مسبقاً، يرجى تسجيل الدخول مباشرة': 'This email is already registered, please sign in directly.',
    'البريد الإلكتروني هذا مسجل مسبقاً في السيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر': 'This email is already registered, please sign in or use another email.',
    'هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر في السيرفر': 'This email is already registered for another account.',
    'البريد الإلكتروني مسجل مسبقاً': 'This email is already registered.',
    'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم آخر': 'This username is already taken, please choose another username.',
    'اسم المستخدم هذا مسجل مسبقاً، يرجى اختيار اسم آخر أو تسجيل الدخول': 'This username is already taken, please choose another or sign in.',
    'اسم المستخدم مسجل مسبقاً': 'Username is already taken.',
    'اسم المستخدم يجب أن يكون بين 3 و 25 حرفاً': 'Username must be between 3 and 25 characters.',
    'البريد الإلكتروني يجب أن يكون بين 6 و 128 حرفاً': 'Email must be between 6 and 128 characters.',
    'يجب أن يتكون الاسم من حرفين على الأقل ولا يزيد عن 50 حرفاً': 'Name must be between 2 and 50 characters.',
    'يجب أن يكون العمر بين 8 و 100 سنة': 'Age must be between 8 and 100 years.',
    'رقم الهاتف يجب أن يتكون من 7 إلى 15 رقماً': 'Phone number must be between 7 and 15 digits.',
    'رقم الهاتف طويل جداً (الحد الأقصى 20 حرفاً)': 'Phone number is too long (maximum 20 characters).',
    'لا يمكن استخدام خدمات البريد المؤقت أو الوهمي': 'Disposable or temporary email services are not allowed.',
    'لا يمكن استخدام بريد إلكتروني مؤقت أو وهمي': 'Disposable or temporary email services are not allowed.',
    'لا يمكن إعادة استخدام آخر 3 كلمات مرور سابقة للحساب لأسباب أمنية': 'Cannot reuse any of the last 3 previous passwords for security.',
    'يجب أن لا تقل كلمة المرور عن 8 خانات ولا تزيد عن 64 خانة': 'Password must be between 8 and 64 characters.',
    'يجب أن تحتوي كلمة المرور على 3 أصناف على الأقل من: حروف كبيرة، حروف صغيرة، أرقام، رموز خاصة': 'Password must include at least 3 types: uppercase, lowercase, numbers, or symbols.',
    'لا يمكن أن تحتوي كلمة المرور على اسم المستخدم أو جزء من بريدك الإلكتروني': 'Password cannot contain your username or email.',
    'بيانات الدخول غير صحيحة': 'Invalid login credentials.',
    'اسم المستخدم أو كلمة المرور غير صحيحة، أو تعذر الاتصال بالسيرفر': 'Incorrect username or password, or could not reach server.',
    'كلمة المرور غير صحيحة': 'Incorrect password.',
    'المستخدم غير موجود': 'User not found.',
    'صيغة البريد الإلكتروني غير صالحة': 'Invalid email format.',
    'صيغة البريد الإلكتروني الجديد غير صحيحة': 'Invalid new email format.',
    'يرجى إدخال بريد إلكتروني صالح': 'Please enter a valid email address.',
    'البريد الجديد هو نفس البريد الحالي بالفعل!': 'New email is identical to current email!',
    'البريد الجديد هو نفس البريد الحالي بالفعل': 'New email is identical to current email.',
    'كلمتا المرور الجديدة والتأكيد غير متطابقتين': 'New passwords do not match.',
    'يجب أن تتكون كلمة المرور من 8 خانات على الأقل وتتضمن أحرفاً وأرقاماً': 'Password must be at least 8 characters with both letters and numbers.',
    'كلمة المرور ضعيفة جداً، يرجى اختيار كلمة مرور أقوى (6 خانات على الأقل)': 'Password is too weak, please choose a stronger password (at least 6 characters).',
    'رمز التحقق غير صحيح، يرجى التأكد من الرمز وإعادة المحاولة': 'Invalid verification code, please check and try again.',
    'رمز التحقق غير صحيح أو انتهت صلاحيته': 'Invalid or expired verification code.',
    'انتهت صلاحية رمز التحقق (15 دقيقة)، يرجى طلب رمز جديد': 'Verification code expired (15 mins), please request a new code.',
    'طلب تغيير البريد غير موجود أو انتهت صلاحيته': 'Email change request not found or expired.',
    'طلب التحقق غير موجود أو انتهت صلاحيته، يرجى طلب رمز جديد': 'Verification request not found or expired, please request a new code.',
    'تعذر إرسال رمز التحقق': 'Could not send verification code.',
    'تعذر إرسال رمز التحقق، يرجى المحاولة بعد قليل': 'Could not send verification code, please try again shortly.',
    'تعذر إرسال رمز الاستعادة، يرجى التحقق من اتصال الإنترنت': 'Could not send reset code, please check network connection.',
    'تعذر التحقق من رمز التأكيد، يرجى التأكد من اتصال الإنترنت والمحاولة ثانية.': 'Could not verify code, please check network and try again.',
    'تعذر إعادة إرسال رمز التحقق حالياً. يرجى التأكد من اتصال الإنترنت والمحاولة بعد قليل.': 'Could not resend verification code right now. Please check your network.',
    'تعذر التحقق من الرمز': 'Could not verify code.',
    'تعذر الاتصال بالسيرفر، يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً': 'Network error, please check your internet connection and try again.',
    'تعذر الاتصال بالسيرفر لتأكيد الرمز': 'Could not connect to server to verify code.',
    'تعذر الاتصال بالسيرفر لتغيير كلمة المرور': 'Could not connect to server to change password.',
    'تعذر إعادة تعيين كلمة المرور': 'Could not reset password.',
    'تعذر مزامنة السجلات مع السيرفر': 'Could not sync records with server.',
    'تعذر استرجاع السجلات من السيرفر': 'Could not restore records from server.',
    'تعذر بدء عملية التسجيل، يرجى التحقق من صحة البيانات أو المحاولة لاحقاً': 'Could not start registration, please check details and try again.',
    'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.': 'Account already exists. Please login instead.',
    'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك': 'Account already exists. Please login instead.',
    'الحساب مسجل مسبقاً، يرجى تسجيل الدخول بدلاً من ذلك': 'Account already exists. Please login instead.',
    'تم تسجيل الدخول بنجاح!': 'Signed in successfully!',
    'تم إنشاء الحساب بنجاح!': 'Account created successfully!',
    'تم إنشاء الحساب بنجاح والدخول مباشرة!': 'Account created successfully! Signed in directly.',
    'تم تغيير كلمة المرور بنجاح ✓': 'Password changed successfully ✓',
    'تم إعادة تعيين كلمة المرور بنجاح ✓': 'Password reset successfully ✓',
    'تم توثيق وتأكيد البريد الإلكتروني بنجاح ✓': 'Email verified successfully ✓',
    'تم تأكيد وتوثيق البريد الإلكتروني بنجاح ✓': 'Email verified successfully ✓',
    'تم تحديث البريد الإلكتروني بنجاح ✓': 'Email updated successfully ✓',
    'تم تأكيد وتحديث البريد الإلكتروني بنجاح وأصبح حسابك موثقاً بشكل دائم ✓': 'Email verified and updated successfully! Your account is permanently verified ✓',
    'تم حفظ البيانات بنجاح ✓': 'Data saved successfully ✓',
    'تم حفظ وتحديث بياناتك الشخصية بنجاح ✓': 'Profile saved successfully ✓',
    'تم تحديث البيانات بنجاح ✓': 'Profile updated successfully ✓',
    'قام أحد بطلب صداقتك': 'Someone sent you a friend request',
    'إذا لم يقبل الطرف الآخر الطلب خلال 48 ساعة، سيتم حذفه تلقائياً.': 'If not accepted within 48h, the request is purged automatically.',
    'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.': 'You cannot send or record a financial transaction to yourself.',
    'لا يمكنك إرسال طلب صداقة لنفسك': 'You cannot send a friend request to yourself',
    'تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.': 'Maximum limit reached. Please try again after 24 hours.',
    'تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة بعد قليل': 'Too many requests, please try again shortly.',
    'تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة بعد قليل (Too Many Requests - Rate Limit Exceeded)': 'Too many requests, please try again shortly.',
    'يوجد طلب صداقة معلق بالفعل لهذا المستخدم بانتظار موافقته.': 'A pending friend request already exists for this user.',
    'طلب الصداقة غير موجود أو انتهت صلاحيته': 'Friend request not found or expired',
    'غير مصرح لك بالرد على هذا الطلب': 'Unauthorized to respond to this friend request',
    'يجب أن يكون موعد سداد الدين بعد 3 ساعات على الأقل من الوقت الحالي.': 'Debt due date must be at least 3 hours in the future from now.',
    'يجب أن يكون موعد الاستحقاق الجديد بعد 3 ساعات على الأقل من الوقت الحالي': 'New due date must be at least 3 hours in the future from now.',
    'يجب أن يكون موعد الاستحقاق الجديد لاحقاً لتاريخ الاستحقاق الحالي للدين': 'New due date must be later than the current due date of the debt.',
    'تم إرسال طلب الصداقة بنجاح': 'Friend request sent successfully',
    'تم قبول طلب الصداقة بنجاح': 'Friend request accepted successfully',
    'تم تجاهل طلب الصداقة': 'Friend request dismissed',
    'تم تعديل المعاملة المعلقة بنجاح وتحديث السجلات لكلا الطرفين ✓': 'Pending transaction updated successfully for both parties ✓',
    'تم إلغاء المعاملة المعلقة بنجاح': 'Pending transaction cancelled successfully',
    'تم تسجيل رفض المعاملة وتحديث السجلات': 'Transaction rejection recorded and ledgers updated',
    'تم تمديد مهلة الدين بنجاح وتحديث السجلات': 'Debt due date extended successfully and ledgers updated',
    'تم إرسال طلب تمديد مهلة الدين للدائن وبانتظار موافقته': 'Debt extension request sent to creditor and awaiting approval',
    'تم قبول واعتماد تمديد المهلة بنجاح': 'Debt extension approved and applied successfully',
    'تم رفض طلب تمديد المهلة': 'Debt extension request rejected',
    '✓ تم تحديث تفاصيل المعاملة بنجاح': '✓ Transaction details updated successfully',
    'تم رفض التسجيل: تم رصد نشاط آلي غير مصرح به (Bot Detected). التحقق البشري إلزامي.': 'Registration rejected: Unauthorized bot detected. Human verification required.',
    'الطلب السريع محظور بدون مصادقة. أرسل من حسابك الموثق': 'Request blocked without authentication. Send from your verified account.',
    'فشل التحقق: رمز الحماية (PIN) أو البصمة غير صحيحة، يرجى إعادة المحاولة': 'Verification failed: PIN or biometrics incorrect, please try again.',
    'تم حذف هذا الحساب أو إبطال جلستك من جميع الأجهزة.': 'This account was deleted or your session was invalidated on all devices.',
    'جلسة الدخول غير صالحة أو المستخدم غير موجود (HTTP 401 Unauthorized)': 'Invalid session or user not found (Unauthorized).',
    'انتهت مهلة تفعيل الحساب (7 أيام) وتم حذفه تلقائياً، يرجى إنشاء حساب جديد.': 'Account verification period (7 days) expired and account was deleted. Please register again.',
    'انتهت مهلة تفعيل الحساب وتم حذفه تلقائياً، يرجى إنشاء حساب جديد.': 'Account verification period expired and account was deleted. Please register again.',
    'تم إلغاء جميع الجلسات النشطة على الأجهزة الأخرى فور تغيير كلمة المرور عدا الجهاز الحالي.': 'All active sessions on other devices were revoked after changing password.',
    'لا يمكن حذف جهة اتصال مرتبطة برصيد مالي قائم غير مسوّى': 'Cannot delete a contact with an active unsettled balance.',
    'يمنع النظام منعاً باتاً حذف جهة اتصال مرتبطة برصيد مالي قائم غير مسوّى. يرجى تصفية الحساب أولاً لحماية السجلات المالية.': 'Cannot delete a contact with an unsettled balance. Please settle the account first.',
    'يمنع النظام حذف الصديق قبل تصفية جميع الأرصدة (0.00) وإغلاق كافة الطلبات والديون المعلقة.': 'Cannot unfriend until all balances are 0.00 and all pending requests and debts are closed.',
    'لا يمكنك إلغاء الصداقة طالما أن هناك معاملات أو ديوناً قائمة غير مسوّاة بينكما': 'Cannot unfriend while there are unsettled transactions or debts between you.',
    'تعذر حذف الحساب من الخادم، يرجى المحاولة لاحقاً': 'Failed to delete account from server, please try again later.',
    'لا يمكن تعديل هذه المعاملة لأن رصيد المحفظة سيصبح سالباً بعجز نقدي': 'Cannot modify this transaction because wallet balance would become negative.',
    'لا يمكن تعديل هذه المعاملة لأنها جزء من السجل التاريخي المغلق لحماية المصداقية.': 'Cannot edit this transaction because it is part of a locked historical record.',
    'لا يمكن تعديل معاملات الطلب بعد سدادها بالكامل لحماية الحقوق والنزاهة المالية': 'Cannot modify settled request transactions to preserve financial integrity.',
    'لا يُسمح بالتعديل المباشر على المصاريف أو العوائد بأجل بعد قبولها؛ يجب إرسال طلب مفاوضة وموافقة الطرف الآخر': 'Direct editing of accepted dated expenses or income is not allowed; send a modification request for counterparty approval.',
    'لا يمكن تعديل مبلغ دين يعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot modify a debt belonging to a former friend or deleted account (locked historical record).',
    'لا يمكن تعديل مبلغ دين تمت تصفيته وسداده بالكامل': 'Cannot modify a debt that has been settled in full.',
    'لا يمكن تعديل معاملة دين مرفوضة': 'Cannot modify a rejected debt transaction.',
    'لا يمكن أن يكون المبلغ الجديد للدين أقل من 0.05 بأي عملة': 'New debt amount cannot be less than 0.05 in any currency.',
    'لا يمكن للمدين تعديل ملاحظات المعاملة الموثقة منفرداً دون تعديل مبلغ يخضع لموافقة الدائن': 'Debtor cannot unilaterally edit confirmed transaction notes without creditor approval.',
    'لا يمكن لمنشئ طلب تعديل المبلغ الموافقة على طلبه بنفسه؛ يجب موافقة الطرف الآخر': 'Creator of a modification request cannot approve their own request; counterparty approval required.',
    'لا يمكن تصفية معاملة ما زالت قيد الانتظار ولم يتم قبولها واعتمادها بعد من الطرف الآخر': 'Cannot settle a pending transaction that has not yet been accepted by the counterparty.',
    'لا يمكن تصفية معاملة مرفوضة أو ملغاة': 'Cannot settle a rejected or cancelled transaction.',
    'لا يمكن تصفية معاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot settle a transaction from a former friend or deleted account (locked historical record).',
    'تمت تصفية هذه المعاملة مسبقاً ولا يمكن تصفيتها مرة أخرى (409 Conflict: Already Settled)': 'This transaction has already been settled and cannot be settled again.',
    'لا يمكن تسجيل معاملة دين مع حسابك نفسه (Self-Lending Shield Rejected)': 'Cannot record a debt transaction with your own account.',
    'لا يمكن سداد مبلغ أقل من 0.05 بأي عملة': 'Cannot pay an amount less than 0.05 in any currency.',
    'لا يمكن أن يكون المبلغ المتبقي بعد السداد الجزئي أقل من 0.05 بأي عملة (يرجى سداد كامل المبلغ لتصفية الدين)': 'Remaining balance after partial payment cannot be less than 0.05 (please settle in full).',
    'يوجد طلب سداد معلق بالفعل بين هذين الحسابين وبانتظار البت فيه (إما القبول أو الرفض). لا يمكن إرسال طلب سداد جديد في نفس الوقت.': 'A pending settlement request already exists between these two accounts. Please resolve it first.',
    'يوجد طلب تصفية وسداد معلق حالياً بين هذين الحسابين وبانتظار اعتماده. لا يمكن إرسال معاملات أو ديون جديدة حتى يتم البت في طلب التصفية أولاً لمنع تضارب الحسابات.': 'A pending settlement request is awaiting approval between these two accounts. Resolve it before sending new transactions.',
    'تعذر الاتصال بخادم البريد الإلكتروني. يرجى التأكد من ضبط متغيرات SMTP (SMTP_USER و SMTP_PASS).': 'Could not connect to mail server. Please check SMTP configuration.',
    'تم إلغاء هذا البريد الإلكتروني بعد تغييره لحسابك. يرجى استخدام البريد الجديد أو اسم المستخدم.': 'This email was retired after changing your account email. Please use your new email or username.',
    'كلمة المرور الجديدة مطابقة لكلمة المرور القديمة! يرجى اختيار كلمة مرور مختلفة': 'New password matches the current password! Please choose a different one.',
    'الملف تالف أو غير متوافق': 'File is corrupted or incompatible.',
    'تمت مزامنة المعاملات وجهات الاتصال والرصيد والعملة مع السيرفر بنجاح لحمايتها من الضياع': 'Transactions, contacts, balance, and currency synced with server successfully.',
    'البريد الإلكتروني مطلوب': 'Email is required.',
    'طول البريد الإلكتروني غير صالح (بين 6 و 128 حرفاً)': 'Invalid email length (must be between 6 and 128 characters).',
    'اسم صندوق البريد غير صالح': 'Invalid email mailbox name.',
    'نطاق البريد الإلكتروني غير صالح (مثال: gmail.com)': 'Invalid email domain (e.g. gmail.com).',
    'امتداد نطاق البريد غير صالح (مثال: .com)': 'Invalid email domain extension (e.g. .com).',
    'اسم المستخدم مطلوب': 'Username is required.',
    'اسم المستخدم يجب أن يتكون من 3 أحرف على الأقل': 'Username must be at least 3 characters.',
    'اسم المستخدم يجب ألا يتجاوز 25 حرفاً': 'Username must not exceed 25 characters.',
    'اسم المستخدم يجب أن يحتوي على أحرف إنجليزية وأرقام ونقاط أو شرطة سفلية فقط بدون مسافات': 'Username may only contain English letters, numbers, dots, or underscores without spaces.',
    'يجب أن يبدأ اسم المستخدم بحرف إنجليزي أو رقم': 'Username must start with an English letter or number.',
    'لا يمكن أن ينتهي اسم المستخدم بنقطة أو شرطة سفلية': 'Username cannot end with a dot or underscore.',
    'لا يمكن تكرار النقاط أو الشرطات المتتالية في اسم المستخدم': 'Consecutive dots or underscores are not allowed in username.',
    'كلمة المرور مطلوبة': 'Password is required.',
    'كلمة المرور طويلة جداً (الحد الأقصى 64 خانة)': 'Password is too long (maximum 64 characters).',
    'البريد الإلكتروني المستلم غير صالح': 'Invalid recipient email address.',
    'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)': 'This email is already registered to another account on the server.',
    'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر، لا يمكن توثيقه لهذا الحساب.': 'This email is already registered to another account and cannot be verified for this account.',
    'انتهت صلاحية تذكرة الفحص الأمني، يرجى إعادة المحاولة': 'Security verification ticket expired, please try again.',
    'تم استهلاك الحد الأقصى من الفحوصات لهذه الجلسة، يرجى إكمال الفحص البشري للمتابعة': 'Maximum verification attempts for this session reached. Please complete human verification to continue.',
    'تم حجب الطلب بواسطة درع الأمان لمنع النشاط الآلي (Automated Activity Blocked). يرجى إكمال فحص الأمان البشري للمتابعة.': 'Request blocked by security shield to prevent automated activity. Please complete human verification to continue.',
    'خطأ أثناء التحقق من السيرفر': 'Error during server verification.',
    'تم تجاوز الحد الأقصى للمحاولات الخاطئة (5 محاولات). تم إبطال الرمز لأسباب أمنية، يرجى طلب رمز جديد.': 'Maximum failed attempts (5) exceeded. Code invalidated for security reasons, please request a new code.',
    'تم تجاوز الحد الأقصى للمحاولات الخاطئة (5 محاولات). تم إبطال رمز التسجيل لأسباب أمنية، يرجى إعادة طلب رمز جديد.': 'Maximum failed attempts (5) exceeded. Registration code invalidated for security reasons, please request a new code.',
    'تم التحقق من البريد الإلكتروني وإنشاء الحساب بنجاح!': 'Email verified and account created successfully!',
    'لا يوجد طلب تسجيل معلق لهذا البريد، يرجى ملء بيانات التسجيل أولاً': 'No pending registration found for this email. Please complete the registration details first.',
    'تمت إعادة إرسال رمز التحقق إلى بريدك الإلكتروني بنجاح (يرجى مراجعة الوارد وSpam)': 'Verification code resent to your email successfully (check Inbox & Spam).',
    'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور': 'Please enter username or email and password.',
    'جميع الحقول مطلوبة (كلمة المرور الحالية، كلمة المرور الجديدة، وتأكيدها)': 'All fields are required (current password, new password, and confirmation).',
    'هذا الحساب لا يملك كلمة مرور سابقة مسجلة، يرجى استخدام استعادة كلمة المرور عبر البريد الإلكتروني لتعيين كلمة مرور جديدة لأول مرة': 'This account has no previous password set. Please use forgot password via email to set a new password.',
    'تم إرسال رمز استعادة كلمة المرور إلى بريدك الإلكتروني بنجاح (تفقد الوارد ومجلد Spam)': 'Password reset code sent to your email successfully (check Inbox & Spam).',
    'يُمنع منعاً باتاً حذف معاملات الديون النشطة لكلا الطرفين (الدائن والمدين) لحماية الحقوق والنزاهة المالية': 'Deleting active debt transactions is strictly prohibited for both parties to protect financial integrity.',
    'لا تملك صلاحية حذف معاملة تخص حساباً آخر': 'You do not have permission to delete another account’s transaction.',
    'تم حذف معاملة العوائد/المصاريف وتحديث رصيد المحفظة بنجاح ✓': 'Income/expense transaction deleted and wallet balance updated successfully ✓',
    'لا تملك صلاحية تعديل معاملة تخص حساباً آخر': 'You do not have permission to edit another account’s transaction.',
    'تم تعديل معاملة العوائد/المصاريف وتحديث رصيد المحفظة بنجاح ✓': 'Income/expense transaction updated and wallet balance updated successfully ✓',
    'تعارض لحظي: المعاملة قيد المعالجة أو التصفية في هذه اللحظة (409 Conflict)': 'Concurrent conflict: transaction is currently being processed or settled.',
    'معاملة الدين غير موجودة بالسجل المالي': 'Debt transaction not found in ledger.',
    'معاملة الدين غير موجودة بالسجل': 'Debt transaction not found in ledger.',
    'معاملة الدين غير موجودة': 'Debt transaction not found.',
    'لا يوجد طلب تعديل مبلغ معلق لهذه المعاملة لاتخاذ قرار بشأنه': 'No pending amount modification request exists for this transaction.',
    'لا يمكن تسجيل سداد أو تخفيض على معاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot record a payment or reduction on a transaction belonging to a former friend or deleted account (locked historical record).',
    'معاملة الدين هذه مسواة ومغلقة بالكامل مسبقاً ولا يمكن إجراء سداد إضافي عليها': 'This debt transaction is already settled and closed in full.',
    'معاملة الدين هذه مصفّاة ومغلقة بالكامل مسبقاً ولا يمكن إجراء سداد إضافي عليها': 'This debt transaction is already settled and closed in full.',
    'يجب أن يكون مبلغ التخفيض والمبلغ المتبقي أكبر من 0.05$، أو اختر التنازل الكامل لتصفير المعاملة': 'Reduction amount and remaining balance must be greater than $0.05, or choose Full Waiver to zero out the debt.',
    'طلب تصفية متزامن قيد المعالجة لهذه المعاملة بالفعل (409 Conflict: Concurrent Transaction Settlement Detected)': 'A concurrent settlement request is already in progress for this transaction.',
    'تمت تصفية الدين وتحديث كاش المحفظة لمرة واحدة فقط بنجاح وتأمين القفل الذري ✓': 'Debt settled and wallet cash updated atomically ✓',
    'لا يمكن إجراء مقاصة ذاتية على نفس الحساب': 'Cannot perform mutual debt offset on the same account.',
    'المقاصة الآلية تتطلب وجود ديون متبادلة قائمة في ذمة الطرفين في آن واحد لتصفية الفارق': 'Automatic offsetting requires active mutual debts between both parties simultaneously.',
    'رمز التفويض الأمني stepUpToken مطلوب': 'Security verification token (stepUpToken) is required.',
    'تم استهلاك وتأكيد رمز التفويض بنجاح وإتلافه لمنع إعادة الاستخدام ✓': 'Verification token consumed and confirmed successfully ✓',
    'تم استقبال جميع الكتل المجزأة ومزامنتها بنجاح دون فقدان أي معاملة ✓': 'All chunked batches received and synced successfully ✓',
    'تم تصدير البيانات بنجاح ✓': 'Data exported successfully ✓',
    'ملف النسخة الاحتياطية سليم ومطابق 100% ✓': 'Backup file is intact and 100% valid ✓',
    'معرف التحدي والإجابة مطلوبان': 'Challenge ID and answer are required.',
    'التحدي غير موجود أو انتهت صلاحيته، يرجى طلب تحدٍّ جديد': 'Challenge not found or expired, please request a new challenge.',
    'انتهت صلاحية التحدي، يرجى طلب تحدٍّ جديد': 'Challenge expired, please request a new challenge.',
    'إجابة التحقق غير صحيحة، يرجى المحاولة مرة ثانية': 'Incorrect verification answer, please try again.',
    'تم التحقق بنجاح بأنك إنسان ولست روبوتاً ✓': 'Human verification passed successfully ✓',
    'استجابة غير صالحة من السيرفر': 'Invalid response from server.',
    'يتطلب إنشاء حساب جديد اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لحجز المعرفات والمزامنة بالسيرفر': 'Creating a new account requires an active internet connection (4G or Wi-Fi) to reserve IDs and sync with the server.',
    'تعذر إتمام عملية التسجيل. يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً.': 'Could not complete registration. Please check your internet connection and try again.',
    'يتطلب تسجيل الدخول اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) للمصادقة مع السيرفر': 'Signing in requires an active internet connection (4G or Wi-Fi) to authenticate with the server.',
    'تم حظر الطلب بواسطة نظام الحماية': 'Request blocked by security system.',
    'يتطلب تغيير كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لتحديث أمان الحساب بالسيرفر': 'Changing your password requires an active internet connection (4G or Wi-Fi) to update account security on the server.',
    'تعذر الاتصال بالسيرفر. يتطلب تغيير كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi)': 'Could not connect to server. Changing your password requires an active internet connection (4G or Wi-Fi).',
    'يتطلب إرسال رمز استعادة كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi)': 'Sending a password reset code requires an active internet connection (4G or Wi-Fi).',
    'يتطلب تغيير أو تعيين كلمة المرور اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) لتحديث السيرفر': 'Changing or setting a password requires an active internet connection (4G or Wi-Fi) to update the server.',
    'يتطلب تغيير البريد الإلكتروني اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) للتواصل مع السيرفر': 'Changing your email requires an active internet connection (4G or Wi-Fi) to reach the server.',
    'يتطلب تأكيد تغيير البريد الإلكتروني اتصالاً نشطاً بالإنترنت (4G أو Wi-Fi) للتواصل مع السيرفر': 'Confirming email change requires an active internet connection (4G or Wi-Fi) to reach the server.',
    'لا يوجد اتصال بالإنترنت (4G أو Wi-Fi). يتطلب تغيير صورة البروفايل اتصالاً نشطاً بالشبكة لحفظها في السيرفر.': 'No internet connection (4G or Wi-Fi). Changing your profile photo requires an active connection to save on the server.',
    'فشل الاتصال بالسيرفر. يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً.': 'Failed to connect to server. Please check your internet connection and try again.',
    'تعذر إرسال إشعار المعاملة أونلاين بعد عدة محاولات بسبب انقطاع الاتصال': 'Could not send online transaction notification after multiple retries due to lost connection.',
    'تعذر إرسال إشعار المعاملة أونلاين': 'Could not send online transaction notification.',
    'تعذر إرسال تأكيد المعاملة': 'Could not send transaction confirmation.',
    'تعذر تعديل المعاملة المعلقة': 'Could not update pending transaction.',
    'تعذر حذف المعاملة من السيرفر': 'Could not delete transaction from server.',
    'تعذر تعديل المعاملة على السيرفر': 'Could not update transaction on server.',
    'تعذر إرسال تعديل مبلغ الدين للسيرفر': 'Could not send debt amount edit to server.',
    'تعذر معالجة سداد الدين': 'Could not process debt settlement.',
    'تعذر إرسال التنبيه عبر السيرفر': 'Could not send reminder via server.',
    'رمز التفويض الأمني مطلوب': 'Security authorization token is required.',
    'Token already consumed - تم استهلاك رمز التفويض مسبقاً ومنع تكرار الإرسال': 'Security verification token already consumed; duplicate submission prevented.',
  };

  const toArMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(toEnMap)) {
    toArMap[v] = k;
  }

  if (!isAr) {
    if (toEnMap[trimmed]) return toEnMap[trimmed];
    // Dynamic matching for friend & transaction messages first (before generic email/OTP patterns)
    const sentTxMatch = trimmed.match(/^تم إرسال إشعار المعاملة إلى حساب @(\S+) وبانتظار موافقته!?$/);
    if (sentTxMatch) {
      return `Transaction notification sent to @${sentTxMatch[1]} and awaiting approval!`;
    }
    const mutualAcceptMatch = trimmed.match(/^تم قبول طلب الصداقة المتبادل مع @(\S+) بنجاح!?$/);
    if (mutualAcceptMatch) {
      return `Mutual friend request with @${mutualAcceptMatch[1]} accepted!`;
    }
    const alreadyFriendsMatch = trimmed.match(/^@(\S+) موجود بالفعل في قائمة أصدقائك\.?$/);
    if (alreadyFriendsMatch) {
      return `@${alreadyFriendsMatch[1]} is already in your friends list.`;
    }
    const notFriendsMatch = trimmed.match(/يجب إرسال طلب صداقة وقبوله من @(\S+)/);
    if (notFriendsMatch) {
      return `You must send a friend request and have it accepted by @${notFriendsMatch[1]} before recording shared debts.`;
    }
    const reminderSentMatch = trimmed.match(/تم إرسال التنبيه المهني بنجاح إلى @?(\S+)/);
    if (reminderSentMatch) {
      return `Payment reminder sent successfully to @${reminderSentMatch[1].replace(/^@+/, '')}`;
    }
    const secFreezeMatch = trimmed.match(/تم حجب المحاولة مؤقتاً.*?بعد\s+(\d+)\s+ثانية/);
    if (secFreezeMatch) {
      return `Attempt temporarily blocked by security shield to prevent automation. Please try again after ${secFreezeMatch[1]} seconds.`;
    }
    const minAllowedMatch = trimmed.match(/المبلغ أقل من المبلغ المسدد \(أقل مبلغ مسموح به:\s*([^)]+)\)/);
    if (minAllowedMatch) {
      return `Amount is less than the paid amount (minimum allowed: ${minAllowedMatch[1]}).`;
    }
    const modWalletShortMatch = trimmed.match(/لا يوجد رصيد كافي في المحفظة لقبول هذا التعديل \(([^)]+)\)\.\s*المطلوب:\s*(.+)$/);
    if (modWalletShortMatch) {
      return `⛔ Insufficient wallet balance to accept this edit (${modWalletShortMatch[1]}). Required: ${modWalletShortMatch[2]}`;
    }
    const approvedModMatch = trimmed.match(/تمت الموافقة على تعديل مبلغ الدين ليصبح \(([^)]+)\)/);
    if (approvedModMatch) {
      return `✓ Debt amount edit approved (${approvedModMatch[1]}) and ledgers updated for both parties.`;
    }
    const overPayMatch = trimmed.match(/المبلغ المدخل.*?\(([^)]+)\)\s+أكبر من (?:قيمة|أصل) الدين المتبقي\s*\(([^)]+)\)/);
    if (overPayMatch) {
      return `Entered amount (${overPayMatch[1]}) exceeds the remaining debt (${overPayMatch[2]}). Overpayment is not allowed.`;
    }
    const fifoMatch = trimmed.match(/تم سداد\s+(\d+)\s+معاملة بالكامل و\s+(\d+)\s+معاملة جزئياً/);
    if (fifoMatch) {
      return `Settled ${fifoMatch[1]} transaction(s) in full and ${fifoMatch[2]} transaction(s) partially (FIFO) ✓`;
    }
    const offsetMatch = trimmed.match(/تم إجراء المقاصة الآلية بنجاح: تم إسقاط\s+(.+?)\s+متقابلة، والصافي المتبقي\s+(.+?)\s+بذمة\s+@(\S+)/);
    if (offsetMatch) {
      return `Automatic offset succeeded: ${offsetMatch[1]} offset mutually, remaining net ${offsetMatch[2]} owed by @${offsetMatch[3]} ✓`;
    }
    if (trimmed.includes('طلب الصداقة غير موجود') || (trimmed.includes('طلب الصداقة') && trimmed.includes('صلاحيته'))) {
      return 'Friend request not found or expired.';
    }
    if (trimmed.includes('للحد الأقصى اليومي لطلبات الصداقة')) {
      return 'Maximum limit reached. Please try again after 24 hours.';
    }
    if (trimmed.includes('بعد 3 ساعات على الأقل')) {
      return 'Debt due date must be at least 3 hours in the future from now.';
    }
    if (trimmed.includes('يوجد طلب صداقة معلق بالفعل')) {
      return 'A pending friend request already exists for this user.';
    }
    if (trimmed.includes('تم توثيق المعاملة وتحديث السجلات رسمياً')) {
      return 'Transaction verified and ledgers updated officially!';
    }
    if ((trimmed.includes('البريد') || !trimmed.includes('@')) && (trimmed.includes('غير مسجل') || trimmed.includes('لم يتم العثور عليه') || trimmed.includes('غير مسجل بالسيرفر'))) {
      return 'This account is not registered on the server. Please check the details or create a new account.';
    }
    if (trimmed.includes('الحساب مسجل') || trimmed.includes('الحساب موجود')) {
      return 'Account already exists. Please login instead.';
    }
    if (trimmed.includes('البريد') && (trimmed.includes('مسجل مسبقاً') || trimmed.includes('مسجل مسبقا') || (trimmed.includes('مسجل') && !trimmed.includes('غير')) || trimmed.includes('موجود'))) {
      return 'This email is already registered, please sign in directly.';
    }
    if ((trimmed.includes('اسم المستخدم') || trimmed.includes('المستخدم')) && (trimmed.includes('مسجل') || trimmed.includes('مسبقاً') || trimmed.includes('مسبقا') || trimmed.includes('موجود'))) {
      return 'This username is already taken, please choose another username.';
    }
    if (trimmed.includes('رمز التحقق') && (trimmed.includes('غير صحيح') || trimmed.includes('خطأ'))) {
      return 'Invalid verification code, please check the code and try again.';
    }
    if (trimmed.includes('انتهت صلاحية') || (trimmed.includes('رمز') && trimmed.includes('صلاحيته'))) {
      return 'Verification code has expired, please request a new code.';
    }
    if (trimmed.includes('بيانات الدخول') || (trimmed.includes('كلمة المرور') && trimmed.includes('غير صحيحة'))) {
      return 'Invalid login credentials.';
    }
    if (trimmed.includes('كلمتا المرور') && trimmed.includes('غير متطابقتين')) {
      return 'Passwords do not match.';
    }
    if (trimmed.includes('اتصال') && trimmed.includes('الإنترنت')) {
      return 'Connection error, please check your network connection.';
    }
    if (trimmed.includes('تم إرسال رمز التحقق') && trimmed.includes('الجديد')) {
      return 'Verification code sent to your new email (check Inbox & Spam).';
    }
    if (trimmed.includes('تم إرسال رمز التحقق')) {
      return 'Verification code sent (check Inbox & Spam).';
    }
    if (trimmed.toLowerCase().includes('caller does not have permission') || trimmed.toLowerCase().includes('permission denied')) {
      return 'Permission denied: Please ensure you are viewing inside AI Studio or logged in with the authorized Google account.';
    }
    return trimmed;
  } else {
    if (toArMap[trimmed]) return toArMap[trimmed];
    const lower = trimmed.toLowerCase();
    if (lower.includes('pending friend request already exists')) {
      return 'يوجد طلب صداقة معلق بالفعل لهذا المستخدم بانتظار موافقته.';
    }
    if (lower.includes('friend request not found or expired')) {
      return 'طلب الصداقة غير موجود أو انتهت صلاحيته';
    }
    if (lower.includes('daily friend request limit reached') || lower.includes('maximum limit reached')) {
      return 'تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.';
    }
    if (lower.includes('at least 3 hours in the future')) {
      return 'يجب أن يكون موعد سداد الدين بعد 3 ساعات على الأقل من الوقت الحالي.';
    }
    if (lower.includes('cannot send a friend request to yourself')) {
      return 'لا يمكنك إرسال طلب صداقة لنفسك';
    }
    if (lower.includes('cannot send or record a financial transaction to yourself')) {
      return 'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.';
    }
    if (
      lower.includes('account already exists') ||
      lower.includes('already exists') ||
      lower.includes('account exists') ||
      lower.includes('user already exists') ||
      lower.includes('email-already-in-use') ||
      (lower.includes('email') && lower.includes('exists')) ||
      (lower.includes('email') && (lower.includes('registered') || lower.includes('taken') || lower.includes('in use')))
    ) {
      return 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.';
    }
    if (lower.includes('username') && (lower.includes('taken') || lower.includes('exists') || lower.includes('registered'))) {
      return 'اسم المستخدم هذا مسجل مسبقاً، يرجى اختيار اسم آخر';
    }
    if (lower.includes('invalid') && (lower.includes('otp') || lower.includes('code') || lower.includes('verification'))) {
      return 'رمز التحقق غير صحيح، يرجى التأكد وإعادة المحاولة';
    }
    if (lower.includes('expired')) {
      return 'انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد';
    }
    if (lower.includes('invalid credential') || lower.includes('wrong password') || lower.includes('incorrect password')) {
      return 'بيانات الدخول غير صحيحة';
    }
    if (lower.includes('caller does not have permission') || lower.includes('permission denied') || lower.includes('permission-denied')) {
      return 'ليس لديك صلاحية وصول كافية (إذا كنت تفتح الرابط مباشرة من المتصفح، يرجى فتحه من داخل AI Studio أو التأكد من تسجيل الدخول بحساب Google المصرح له).';
    }
    if (lower.includes('network') || lower.includes('failed to fetch') || lower.includes('connection')) {
      return 'تعذر الاتصال بالسيرفر، يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً';
    }
    return trimmed;
  }
}
