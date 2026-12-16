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
    allSettled: 'ذمتك المالية مصفّاة بالكامل',
    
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
    close: 'إغلاق',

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
    activeWalletSub: 'If you want to increase your wallet funds, add an income receipt transaction.',
    netWorthTitle: 'Your Net Funds After Settling Debts & Expenses',

    // Smart Multi-Currency Features
    secondaryCurrencyTitle: 'Equivalent Value at Real Rate',
    refreshRates: 'Update Live Rate',
    ratesUpdated: 'Live exchange rates updated successfully!',
    ratesOutdatedWarning: 'Exchange rates are outdated due to connection loss - please review manually or turn on Wi-Fi or 4G',
    txCurrencyLabel: 'Transaction Currency:',

    overallNetTitle: 'Net Pending Debts with People',
    youOweInTotal: 'Total debts you need to pay',
    youAreOwedInTotal: 'Total money owed to you by people',
    allSettled: 'Your financial balance is completely settled',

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
    customCategoryLabel: 'Enter custom category name:',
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
    dueDateIncomeOptional: 'Income Term / Collection Date',
    dueDateDebtOptional: 'Debt Term / Repayment Deadline',
    today: 'Today',
    yesterday: 'Yesterday',
    noTransactions: 'No transactions recorded yet',
    noTransactionsSub: 'Tap Add Transaction (+) to add your first cash or debt transaction.',

    // Delete Confirm Dialog
    deleteConfirmTitle: 'Confirm Transaction Deletion',
    deleteConfirmMessage: 'Are you sure you want to delete this transaction? This does not affect balances or cash.',
    confirmDelete: 'Yes, Delete Transaction',
    close: 'Close',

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
    'Transport & Transit': 'مواصلات ونقل',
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
    'مواصلات ونقل': 'Transport & Transit',
    'ترفيه وطلعات': 'Entertainment & Outings',
    'ترفيه': 'Entertainment',
    'تسوق ومشتريات': 'Shopping & Purchases',
    'سفر ورحلات': 'Travel & Trips',
    'سفر': 'Travel',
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
    'رقم الهاتف يجب أن يتكون من 7 إلى 15 رقماً': 'Phone number must contain 7 to 15 digits.',
    'لا يمكن استخدام خدمات البريد المؤقت أو الوهمي': 'Disposable or temporary email services are not allowed.',
    'لا يمكن استخدام بريد إلكتروني مؤقت أو وهمي': 'Disposable or temporary email services are not allowed.',
    'لا يُسمح باستخدام بريد إلكتروني مؤقت أو وهمي، يرجى استخدام بريد دائم.': 'Disposable or temporary email addresses are not allowed. Please use a permanent email address.',
    'لا يُسمح باستخدام بريد إلكتروني مؤقت أو وهمي في جهات الاتصال.': 'Disposable or temporary email addresses are not allowed in contacts.',
    'لا يمكن إعادة استخدام كلمة مرور تم استخدامها مسبقاً في هذا الحساب': 'Cannot reuse a password previously used by this account.',
    'يجب أن لا تقل كلمة المرور عن 8 خانات': 'Password must be at least 8 characters.',
    'كلمة المرور ضعيفة، يرجى زيادة الطول أو تنويع الأحرف والرموز': 'Password is too weak. Please increase length or vary letters and symbols.',
    'يجب أن لا تقل كلمة المرور عن 8 خانات ولا تزيد عن 64 خانة': 'Password must be between 8 and 64 characters.',
    'يجب أن تحتوي كلمة المرور على 3 أصناف على الأقل من: حروف كبيرة، حروف صغيرة، أرقام، رموز خاصة': 'Password must include at least 3 types: uppercase, lowercase, numbers, or symbols.',
    'لا يمكن أن تحتوي كلمة المرور على اسم المستخدم أو جزء من بريدك الإلكتروني': 'Password cannot contain your username or email.',
    'بيانات الدخول غير صحيحة': 'Invalid login credentials.',
    'اسم المستخدم أو كلمة المرور غير صحيحة، أو تعذر الاتصال بالسيرفر': 'Incorrect username or password, or could not reach server.',
    'كلمة المرور غير صحيحة': 'Incorrect password.',
    'المستخدم غير موجود': 'User not found.',
    'صيغة البريد الإلكتروني غير صالحة': 'Invalid email format.',
    'صيغة البريد الإلكتروني الجديد غير صحيحة': 'Invalid new email format.',
    'يرجى إدخال البريد الإلكتروني': 'Please enter your email address.',
    'يرجى إدخال بريد إلكتروني صالح': 'Please enter a valid email address.',
    'البريد الجديد هو نفس البريد الحالي بالفعل!': 'New email is identical to current email!',
    'البريد الجديد هو نفس البريد الحالي بالفعل': 'New email is identical to current email.',
    'كلمة المرور وتأكيدها غير متطابقتين': 'Passwords do not match.',
    'يجب أن تتكون كلمة المرور من 8 خانات على الأقل وتتضمن أحرفاً وأرقاماً': 'Password must be at least 8 characters with both letters and numbers.',
    'كلمة المرور ضعيفة جداً، يرجى اختيار كلمة مرور أقوى (6 خانات على الأقل)': 'Password is too weak, please choose a stronger password (at least 6 characters).',
    'يرجى إدخال رمز التحقق المكون من 6 أرقام': 'Please enter the 6-digit verification code.',
    'رمز التحقق غير صحيح، يرجى التأكد والمحاولة مجدداً': 'Incorrect verification code. Please check and try again.',
    'رمز التحقق غير صحيح أو انتهت صلاحيته': 'Invalid or expired verification code.',
    'انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد': 'Verification code expired. Please request a new code.',
    'تم استنفاذ الحد المسموح من المحاولات، يرجى طلب رمز جديد': 'Maximum attempts reached. Please request a new code.',
    'طلب تغيير البريد غير موجود أو انتهت صلاحيته': 'Email change request not found or expired.',
    'طلب التحقق غير موجود أو انتهت صلاحيته، يرجى طلب رمز جديد': 'Verification request not found or expired, please request a new code.',
    'تعذر إرسال رمز التحقق': 'Could not send verification code.',
    'تعذر إرسال رمز التحقق، يرجى المحاولة بعد قليل': 'Could not send verification code, please try again shortly.',
    'تعذر إرسال رمز تغيير كلمة المرور، يرجى المحاولة مجدداً': 'Could not send password change code. Please try again.',
    'تعذر التحقق من الرمز، يرجى المحاولة مجدداً': 'Could not verify code. Please try again.',
    'تعذر إعادة إرسال رمز التحقق، يرجى المحاولة مجدداً': 'Could not resend verification code. Please try again.',
    'تعذر التحقق من الرمز': 'Could not verify code.',
    'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً': 'No internet connection. Please check your network and try again.',
    'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً': 'Weak internet connection or unable to reach the server. Please try again.',
    'الاتصال بخادم البريد ضعيف أو انتهت المهلة، يرجى المحاولة مجدداً': 'Connection to the mail server is weak or timed out, please try again.',
    'تعذر الاتصال بالسيرفر لتغيير كلمة المرور': 'Could not connect to server to change password.',
    'تعذر تغيير كلمة المرور': 'Could not change password.',
    'تعذر مزامنة السجلات مع السيرفر': 'Could not sync records with server.',
    'تعذر استرجاع السجلات من السيرفر': 'Could not restore records from server.',
    'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.': 'Account already exists. Please login instead.',
    'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك': 'Account already exists. Please login instead.',
    'الحساب مسجل مسبقاً، يرجى تسجيل الدخول بدلاً من ذلك': 'Account already exists. Please login instead.',
    'تم تسجيل الدخول بنجاح!': 'Signed in successfully!',
    'تم إنشاء الحساب بنجاح!': 'Account created successfully!',
    'تم إنشاء الحساب بنجاح والدخول مباشرة!': 'Account created successfully! Signed in directly.',
    'تم تغيير كلمة المرور بنجاح ✓': 'Password changed successfully ✓',
    'تمت العملية بنجاح': 'Operation completed successfully.',
    'تم توثيق وتأكيد البريد الإلكتروني بنجاح ✓': 'Email verified successfully ✓',
    'تم تأكيد وتوثيق البريد الإلكتروني بنجاح ✓': 'Email verified successfully ✓',
    'تم تحديث البريد الإلكتروني بنجاح ✓': 'Email updated successfully ✓',
    'تم تأكيد وتحديث البريد الإلكتروني بنجاح وأصبح حسابك موثقاً بشكل دائم ✓': 'Email verified and updated successfully! Your account is permanently verified ✓',
    'تم حفظ البيانات بنجاح ✓': 'Data saved successfully ✓',
    'تم حفظ وتحديث بياناتك الشخصية بنجاح ✓': 'Profile saved successfully ✓',
    'تم تحديث البيانات بنجاح ✓': 'Profile updated successfully ✓',
    'قام أحد بطلب صداقتك': 'Someone sent you a friend request',
    'إذا لم يقبل الطرف الآخر الطلب خلال 48 ساعة، سيتم حذفه تلقائياً.': 'If the counterparty does not accept the request within 48 hours, it will be deleted automatically.',
    'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.': 'You cannot send or record a financial transaction to yourself.',
    'لا يمكنك إرسال طلب صداقة لنفسك': 'You cannot send a friend request to yourself',
    'تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.': 'Maximum limit reached. Please try again after 24 hours.',
    'لقد بلغت الحد الأقصى (٣ طلبات كل ٢٤ ساعة) لهذا الصديق، يرجى المحاولة بعد ٢٤ ساعة.': 'You have reached the limit of 3 friend requests per 24 hours for this friend. Please try again after 24 hours.',
    'يمكن إرسال التذكير بعد مرور ٢٤ ساعة من إنشاء المعاملة': 'Reminder can only be sent 24 hours after transaction creation.',
    'يمكن إرسال تذكير واحد فقط كل ٢٤ ساعة': 'Only one reminder can be sent every 24 hours.',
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
    'يرجى تأكيد أنك لست روبوتًا للمتابعة': 'Please verify you are not a robot to continue.',
    'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً': 'Request temporarily blocked. Please complete human verification and try again.',
    'الطلب السريع محظور بدون مصادقة. أرسل من حسابك الموثق': 'Request blocked without authentication. Send from your verified account.',
    'فشل التحقق: رمز الحماية (PIN) أو البصمة غير صحيحة، يرجى إعادة المحاولة': 'Verification failed: PIN or biometrics incorrect, please try again.',
    'تم حذف هذا الحساب أو إبطال جلستك من جميع الأجهزة.': 'This account was deleted or your session was invalidated on all devices.',
    'جلسة الدخول غير صالحة أو منتهية الصلاحية': 'Invalid or expired login session.',
    'جلسة الدخول غير صالحة أو الحساب غير موجود': 'Invalid login session or account not found.',
    'تم إبطال هذه الجلسة أو حذف الحساب': 'Session revoked or account deleted.',
    'تم إلغاء جميع الجلسات النشطة على الأجهزة الأخرى فور تغيير كلمة المرور عدا الجهاز الحالي.': 'All active sessions on other devices were revoked after changing password.',
    'لا يمكن حذف جهة اتصال مرتبطة برصيد مالي قائم غير مسوّى': 'Cannot delete a contact with an active unsettled balance.',
    'يمنع النظام منعاً باتاً حذف جهة اتصال مرتبطة برصيد مالي قائم غير مسوّى. يرجى تصفية الحساب أولاً لحماية السجلات المالية.': 'The system strictly prohibits deleting a contact linked to an active unsettled balance. Please settle the account first to protect financial records.',
    'يمنع النظام حذف الصديق قبل تصفية جميع الأرصدة (0.00) وإغلاق كافة الطلبات والديون المعلقة.': 'The system prohibits removing the friend before settling all balances (0.00) and closing all pending requests and debts.',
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
    'لا يمكن للمدين تعديل ملاحظات المعاملة الموثقة منفرداً دون تعديل مبلغ يخضع لموافقة الدائن': 'Debtor cannot unilaterally edit confirmed transaction notes without an amount modification subject to creditor approval.',
    'لا يمكن لمنشئ طلب تعديل المبلغ الموافقة على طلبه بنفسه؛ يجب موافقة الطرف الآخر': 'Creator of a modification request cannot approve their own request; counterparty approval required.',
    'لا يمكن تصفية معاملة ما زالت قيد الانتظار ولم يتم قبولها واعتمادها بعد من الطرف الآخر': 'Cannot settle a pending transaction that has not yet been accepted by the counterparty.',
    'لا يمكن تصفية معاملة مرفوضة أو ملغاة': 'Cannot settle a rejected or cancelled transaction.',
    'لا يمكن تصفية معاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot settle a transaction from a former friend or deleted account (locked historical record).',
    'تمت تصفية هذه المعاملة مسبقاً ولا يمكن تصفيتها مرة أخرى (409 Conflict: Already Settled)': 'This transaction has already been settled and cannot be settled again.',
    'لا يمكن تسجيل معاملة دين مع حسابك نفسه (Self-Lending Shield Rejected)': 'Cannot record a debt transaction with your own account.',
    'لا يمكن سداد مبلغ أقل من 0.05 بأي عملة': 'Cannot pay an amount less than 0.05 in any currency.',
    'لا يمكن أن يكون المبلغ المتبقي بعد السداد الجزئي أقل من 0.05 بأي عملة (يرجى سداد كامل المبلغ لتصفية الدين)': 'Remaining balance after partial payment cannot be less than 0.05 (please settle in full).',
    'يوجد طلب سداد معلق بالفعل بين هذين الحسابين وبانتظار البت فيه (إما القبول أو الرفض). لا يمكن إرسال طلب سداد جديد في نفس الوقت.': 'A pending settlement request already exists between these two accounts awaiting a decision (accept or reject). Cannot send a new settlement request at the same time.',
    'يوجد طلب تصفية وسداد معلق حالياً بين هذين الحسابين وبانتظار اعتماده. لا يمكن إرسال معاملات أو ديون جديدة حتى يتم البت في طلب التصفية أولاً لمنع تضارب الحسابات.': 'A settlement and payment request is currently pending approval between these two accounts. New transactions or debts cannot be sent until the settlement request is decided first to prevent account conflicts.',
    'تعذر الاتصال بخادم البريد الإلكتروني. يرجى التأكد من ضبط متغيرات SMTP (SMTP_USER و SMTP_PASS).': 'Could not connect to the email server. Please make sure SMTP variables (SMTP_USER and SMTP_PASS) are configured.',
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
    'عذراً، هذا البريد الإلكتروني مسجل بالفعل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)': 'Sorry, this email is already registered to another account on the server (whether verified or not).',
    'عذراً، هذا البريد الإلكتروني مسجل مسبقاً لحساب آخر على السيرفر، لا يمكن توثيقه لهذا الحساب.': 'Sorry, this email is already registered to another account on the server and cannot be verified for this account.',
    'انتهت صلاحية جلسة التحقق، يرجى المحاولة مجدداً': 'Verification session expired. Please try again.',
    'تم استنفاذ الحد المسموح للتحقق، يرجى إكمال التحقق البشري للمتابعة': 'Verification limit reached. Please complete human verification to continue.',
    'خطأ أثناء التحقق من السيرفر': 'Error during server verification.',
    'تم التحقق من البريد الإلكتروني وإنشاء الحساب بنجاح!': 'Email verified and account created successfully!',
    'لا يوجد طلب تسجيل معلق لهذا البريد، يرجى ملء بيانات التسجيل أولاً': 'No pending registration found for this email. Please complete the registration details first.',
    'تمت إعادة إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)': 'Verification code (6 digits) resent to your email successfully — valid for 15 minutes (check Inbox & Spam).',
    'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور': 'Please enter username or email and password.',
    'جميع الحقول مطلوبة (كلمة المرور الحالية، كلمة المرور الجديدة، وتأكيدها)': 'All fields are required (current password, new password, and confirmation).',
    'هذا الحساب لا يملك كلمة مرور سابقة مسجلة، يرجى استخدام تغيير كلمة المرور عبر البريد الإلكتروني': 'This account has no previous password set. Please use email verification to change your password.',
    'تم إرسال رمز التحقق (6 أرقام) إلى بريدك الإلكتروني بنجاح — صالح لمدة 15 دقيقة (تفقد الوارد وSpam)': 'Verification code (6 digits) sent to your email successfully — valid for 15 minutes (check Inbox & Spam).',
    'يُمنع منعاً باتاً حذف معاملات الديون النشطة لكلا الطرفين (الدائن والمدين) لحماية الحقوق والنزاهة المالية': 'Deleting active debt transactions is strictly prohibited for both parties (creditor and debtor) to protect rights and financial integrity.',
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
    'تمت تصفية الدين وتحديث كاش المحفظة لمرة واحدة فقط بنجاح وتأمين القفل الذري ✓': 'Debt settled and wallet cash updated once only successfully, with atomic lock secured ✓',
    'لا يمكن إجراء مقاصة ذاتية على نفس الحساب': 'Cannot perform mutual debt offset on the same account.',
    'المقاصة الآلية تتطلب وجود ديون متبادلة قائمة في ذمة الطرفين في آن واحد لتصفية الفارق': 'Automatic offsetting requires active mutual debts owed by both parties simultaneously to settle the difference.',
    'غير مصرح بتنفيذ هذه العملية من هذا الحساب': 'You are not authorized to perform this action from this account.',
    'غير مصرح لك بتعديل حساب آخر': 'You are not authorized to modify another account.',
    'غير مصرح لك بتغيير كلمة مرور حساب آخر': 'You are not authorized to change another account password.',
    'غير مصرح لك بالتحقق أو تعديل بريد حساب آخر': 'You are not authorized to verify or modify another account email.',
    'رمز التحقق الأمني مطلوب': 'Security verification token is required.',
    'تم إتمام التحقق الأمني بنجاح ✓': 'Security verification completed successfully ✓',
    'تم استقبال جميع الكتل المجزأة ومزامنتها بنجاح دون فقدان أي معاملة ✓': 'All chunked batches received and synced successfully without losing any transaction ✓',
    'تم تصدير البيانات بنجاح ✓': 'Data exported successfully ✓',
    'ملف النسخة الاحتياطية سليم ومطابق 100% ✓': 'Backup file is intact and 100% valid ✓',
    'معرف التحدي والإجابة مطلوبان': 'Challenge ID and answer are required.',
    'التحدي غير موجود أو انتهت صلاحيته، يرجى طلب تحدٍّ جديد': 'Challenge not found or expired, please request a new challenge.',
    'انتهت صلاحية التحدي، يرجى طلب تحدٍّ جديد': 'Challenge expired, please request a new challenge.',
    'إجابة التحقق غير صحيحة، يرجى المحاولة مرة ثانية': 'Incorrect verification answer, please try again.',
    'تم التحقق بنجاح بأنك إنسان ولست روبوتاً ✓': 'Human verification passed successfully ✓',
    'معرف المستخدم أو البريد الإلكتروني مطلوب': 'User ID or email is required.',
    'معرف المستخدم ورمز التحقق مطلوبان': 'User ID and verification code are required.',
    'البريد الإلكتروني ورمز التحقق مطلوبان': 'Email and verification code are required.',
    'طلب التحقق غير موجود أو انتهت صلاحيته، يرجى طلب رمز جديد.': 'Verification request not found or expired, please request a new code.',
    'عذراً، تعذر توثيق البريد الإلكتروني': 'Sorry, could not verify email.',
    'جميع الحقول مطلوبة (الرمز، كلمة المرور الجديدة، وتأكيدها)': 'All fields are required (code, new password, and confirmation).',
    'طلب تغيير كلمة المرور غير موجود أو انتهت صلاحيته': 'Password change request not found or expired.',
    'تم تغيير كلمة المرور بنجاح، وإلغاء جميع الجلسات على الأجهزة الأخرى عدا هذا الجهاز ✓': 'Password changed successfully, and all sessions on other devices except this device were revoked ✓',
    'معرف المستخدم والرصيد مطلوبان': 'User ID and balance are required.',
    'معرف المستخدم وقائمة الحسابات مطلوبة': 'User ID and accounts list are required.',
    'تم حفظ ومزامنة الحسابات مع السيرفر بنجاح ✓': 'Accounts saved and synced with the server successfully ✓',
    'لم يتم العثور على حساب بهذا المعرف': 'No account found with this identifier.',
    'بيانات المعاملة واسم المستخدم للمرسل والمستلم مطلوبة': 'Transaction details and sender/recipient usernames are required.',
    'بيانات الرد غير مكتملة': 'Response details are incomplete.',
    'معرف المعاملة مطلوب': 'Transaction ID is required.',
    'لا يمكن سداد أو اعتماد مبلغ أقل من 0.05 بأي عملة': 'Cannot pay or approve an amount less than 0.05 in any currency.',
    'المعاملة غير موجودة بالسجل المالي': 'Transaction not found in financial ledger.',
    'هذه المعاملة جزء من سجل مالي تاريخي مغلق ولا يمكن تعديلها أو التلاعب بها.': 'This transaction is part of a locked historical financial record and cannot be modified or tampered with.',
    'لا يمكن تمديد مهلة مصروف شخصي أو دخل نقدي مباشر': 'Cannot extend the deadline of a personal expense or direct cash income.',
    'معرف المعاملة ونوع الإجراء مطلوبان': 'Transaction ID and action type are required.',
    'يوجد طلب تمديد قيد الانتظار بالفعل لهذه المعاملة، يرجى انتظار رد الطرف الآخر': 'An extension request is already pending for this transaction, please wait for the counterparty response.',
    'لا يمكن إجراء تمديد مباشر بينما يوجد طلب تمديد معلق، يرجى البت في الطلب أولاً': 'Cannot perform a direct extension while a pending extension request exists; please resolve the request first.',
    'لا يوجد طلب تمديد معلق لهذه المعاملة لاتخاذ قرار بشأنه': 'No pending extension request exists for this transaction to act upon.',
    'موعد الاستحقاق الجديد مطلوب': 'New due date is required.',
    'يجب أن يكون موعد الاستحقاق الجديد تاريخاً صالحاً في المستقبل': 'New due date must be a valid future date.',
    'اسم المرسل والمستلم مطلوبان': 'Sender and recipient names are required.',
    'لا يمكن إرسال تذكير سداد لنفس الحساب': 'Cannot send a payment reminder to the same account.',
    'لا يمكن تعديل المعاملة إلا عندما تكون حالتها معلقة (PENDING_APPROVAL) فقط قبل قبولها أو رفضها': 'Transaction can only be edited while its status is pending (PENDING_APPROVAL) before approval or rejection.',
    'يحق لمنشئ المعاملة فقط تعديل بياناتها قبل اعتمادها': 'Only the transaction creator can edit its details before approval.',
    'المبلغ الجديد لا يمكن أن يكون أقل من 0.05 بأي عملة': 'New amount cannot be less than 0.05 in any currency.',
    'المبلغ المعدل لا يمكن أن يكون أقل من 0.05 بأي عملة': 'Modified amount cannot be less than 0.05 in any currency.',
    'معرف المعاملة مطلوب للحذف': 'Transaction ID is required for deletion.',
    'لا يمكن حذف هذه العوائد لأن رصيد المحفظة سيصبح سالباً بعجز نقدي': 'Cannot delete this income because wallet balance would become negative with a cash deficit.',
    'لا يمكن حذف هذه المعاملة لأنها موثقة في السجل التاريخي المغلق لحماية الحقوق المالية والمصداقية.': 'Cannot delete this transaction because it is verified in the locked historical record to protect financial rights and integrity.',
    'لا يمكن حذف معاملات الطلب (العوائد أو المصاريف) بعد قبولها واعتمادها من الطرف الآخر لحماية الحقوق والنزاهة المالية': 'Cannot delete request transactions (income or expenses) after approval by the counterparty to protect rights and financial integrity.',
    'معرف المعاملة وبيانات التعديل مطلوبة': 'Transaction ID and edit details are required.',
    'لا يُسمح بتعديل معاملات الديون عبر مسار المصاريف والعوائد المباشرة لحماية حقوق الطرفين': 'Editing debt transactions via the direct expenses/income path is not allowed to protect both parties’ rights.',
    'هذا المسار مخصص لتعديل معاملات الديون والطلبات بأجل فقط وليس للعوائد/المصاريف المباشرة': 'This path is exclusively for modifying debt transactions and dated requests, not direct income/expenses.',
    'نوع الإجراء غير مدعوم': 'Action type is not supported.',
    'معرف الدين ومبلغ السداد مطلوبان': 'Debt ID and payment amount are required.',
    'مبلغ السداد يجب أن يكون رقماً موجباً': 'Payment amount must be a positive number.',
    'معرف المعاملة مطلوب للتصفية': 'Transaction ID is required for settlement.',
    'معرفا الطرفين مطلوبان لإجراء المقاصة': 'Both party identifiers are required to perform offsetting.',
    'تمت التصفية ثلاثية العملات بنجاح دون أي انحراف في أسعار الصرف ✓': 'Tri-currency settlement succeeded without any exchange rate deviation ✓',
    'تجاوز الحد الأقصى لجهات الاتصال المسموح بدمجها': 'Exceeded maximum allowed contacts for merge.',
    'تجاوز الحد الأقصى للمعاملات المسموح بدمجها': 'Exceeded maximum allowed transactions for merge.',
    'رمز التحقق الأمني غير صالح أو منتهي الصلاحية': 'Security verification token is invalid or expired.',
    'انتهت صلاحية رمز التحقق الأمني، يرجى إعادة التحقق': 'Security verification token expired, please verify again.',
    'استجابة غير صالحة من السيرفر': 'Invalid response from server.',
    'تعذر إتمام عملية التسجيل. يرجى المحاولة مجدداً.': 'Could not complete registration. Please try again.',
    'فشل الاتصال بالسيرفر. يرجى المحاولة مجدداً.': 'Failed to connect to server. Please try again.',
    'تعذر إرسال إشعار المعاملة أونلاين بعد عدة محاولات بسبب انقطاع الاتصال': 'Could not send online transaction notification after multiple retries due to lost connection.',
    'تعذر إرسال إشعار المعاملة أونلاين': 'Could not send online transaction notification.',
    'تعذر إرسال تأكيد المعاملة': 'Could not send transaction confirmation.',
    'تعذر تعديل المعاملة المعلقة': 'Could not update pending transaction.',
    'تعذر حذف المعاملة من السيرفر': 'Could not delete transaction from server.',
    'تعذر تعديل المعاملة على السيرفر': 'Could not update transaction on server.',
    'تعذر إرسال تعديل مبلغ الدين للسيرفر': 'Could not send debt amount edit to server.',
    'تعذر معالجة سداد الدين': 'Could not process debt settlement.',
    'تعذر إرسال التنبيه عبر السيرفر': 'Could not send reminder via server.',
    'تعذر إرسال رمز التحقق، يرجى المحاولة مجدداً': 'Could not send verification code. Please try again.',
    'تم استهلاك رمز التحقق الأمني مسبقاً': 'Security verification token already used.',
    'تعذر الاتصال بالسيرفر للتحقق من الرمز': 'Could not connect to server to verify code.',
    'معرف المستخدم مطلوب': 'User ID is required.',
    'معرف المستخدم أو الحساب مطلوب لدمج النسخة': 'User ID or account is required to merge backup.',
    'معرف المعاملة، اسم المستخدم، ونوع الإجراء مطلوبون': 'Transaction ID, username, and action type are required.',
    'معرف المعاملة واسم المنشئ مطلوبان': 'Transaction ID and creator name are required.',
    'تم حذف حساب الطرف الآخر': 'Counterparty account was deleted.',
    'يرجى إدخال اسم المستخدم أو البريد الإلكتروني للتحقق من توفره بالسيرفر': 'Please enter username or email to check availability on server.',
    'البريد الإلكتروني الجديد غير صالح': 'New email is invalid.',
    'اسم المستخدم مسجل لحساب آخر': 'Username is registered to another account.',
    'اسم المستخدم مسجل في أحد الحسابات': 'Username is registered in one of the accounts.',
    'كلمة المرور شائعة جداً وسهلة التخمين. يرجى اختيار كلمة مرور قوية وفريدة': 'Password is too common and easily guessed. Please choose a strong and unique password.',
    'لا يجوز تضمين اسم المستخدم كجزء من كلمة المرور': 'Password cannot include your username.',
    'لا يجوز تضمين البريد الإلكتروني كجزء من كلمة المرور': 'Password cannot include your email address.',
    'يجب أن تحتوي كلمة المرور على 3 أنواع مختلفة على الأقل من: أحرف كبيرة، أحرف صغيرة، أرقام، رموز خاصة': 'Password must contain at least 3 different types of: uppercase letters, lowercase letters, numbers, or special symbols.',
    'صيغة البريد الإلكتروني غير صحيحة، يرجى كتابة بريد صالح (مثال: name@domain.com)': 'Invalid email format, please write a valid email (e.g. name@domain.com).',
    'صيغة البريد الإلكتروني غير صحيحة': 'Invalid email format.',
    'يجب أن تحتوي كلمة المرور على حرف إنجليزي واحد على الأقل': 'Password must contain at least one English letter.',
    'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل': 'Password must contain at least one number.',
    'تعذر الاتصال بخادم البريد: فشل التحقق من خادم البريد': 'Could not connect to mail server: mail server verification failed.',
    '✓ تم قبول طلب الصداقة': '✓ Friend request accepted',
    'تم تمديد مهلة المعاملة': 'Transaction due date extended',
    'تم تخفيض مبلغ المعاملة': 'Transaction amount reduced',
    '🔔 تذكير بموعد سداد الدين': '🔔 Debt due date reminder',
    'تصفية ذرية نهائية مكتملة': 'Final atomic settlement completed',
    'تم تأكيد استلام سداد وتصفية كامل الدين بنجاح': 'Confirmed receipt of full debt payment and settlement successfully.',
    'تم سداد وتصفية كامل الدين بنجاح ✓': 'Full debt paid and settled successfully ✓',
    'يجب أن يكون مبلغ المعاملة رقماً صالحاً ومحدداً': 'Transaction amount must be a valid defined number.',
    'يجب أن يكون مبلغ المعاملة رقماً صالحاً ولا يمكن إدخال نصوص أو قيم غير رقمية': 'Transaction amount must be a valid number and cannot contain text or non-numeric values.',
    'لا يمكن إرسال مبالغ أصلية سالبة للمعاملة (Signed Amount Inversion Attack Rejected)': 'Cannot send negative original transaction amounts (Signed Amount Inversion Attack Rejected).',
    'يجب أن يكون مبلغ المعاملة رقماً أكبر تماماً من الصفر (Zero Amount Rejected)': 'Transaction amount must be strictly greater than zero (Zero Amount Rejected).',
    'لا يمكن تسجيل أي معاملة أو دين بمبلغ أقل من 0.05 بأي عملة (Minimum 0.05 Required)': 'Cannot record any transaction or debt with an amount less than 0.05 in any currency (Minimum 0.05 Required).',
    'محاولة تلاعب: لا يمكن تسجيل معاملة إعطاء (GIVE) بقيمة سالبة لعكس الدين (Signed Amount Inversion Attack Rejected)': 'Tampering attempt: cannot record a GIVE transaction with a negative value to invert debt (Signed Amount Inversion Attack Rejected).',
    'محاولة تلاعب: لا يمكن تسجيل معاملة دفع بقيمة موجبة لعكس الدين (Signed Amount Inversion Attack Rejected)': 'Tampering attempt: cannot record a payment transaction with a positive value to invert debt (Signed Amount Inversion Attack Rejected).',
    'طلب متزامن قيد المعالجة لهذه المعاملة بالفعل (409 Conflict: Concurrent Transaction Resolution Detected)': 'A concurrent request is already in progress for this transaction (409 Conflict: Concurrent Transaction Resolution Detected).',
    'لا يمكن تعديل أو إلغاء معاملة موثقة بالفعل بالسجل المالي (Immutable Transaction)': 'Cannot modify or cancel an already verified transaction in the financial ledger (Immutable Transaction).',
    'تم البت في هذه المعاملة مسبقاً بالسجل المالي ولا يمكن إعادة الاستجابة لها (409 Conflict: Concurrent Transaction Resolution Detected)': 'This transaction has already been decided in the financial ledger and cannot be responded to again (409 Conflict: Concurrent Transaction Resolution Detected).',
    'تم إلغاء أو رفض هذه المعاملة مسبقاً ولا يمكن اعتمادها (409 Conflict: Transaction Already Rejected or Cancelled)': 'This transaction was already cancelled or rejected and cannot be approved (409 Conflict: Transaction Already Rejected or Cancelled).',
    'تعارض لحظي: المعاملة قيد البت أو التصفية من الطرف المقابل في هذه اللحظة (409 Conflict: Simultaneous Edit vs Settle Race Detected)': 'Concurrent conflict: transaction is being decided or settled by counterparty right now (409 Conflict: Simultaneous Edit vs Settle Race Detected).',
    'لا يمكن تمديد مهلة معاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot extend deadline of a transaction belonging to a former friend or deleted account (locked historical record).',
    'لا يمكن تمديد مهلة معاملة دين تمت تصفيتها وسدادها بالفعل': 'Cannot extend deadline of a debt transaction that has already been settled and paid.',
    'لا يمكن تمديد مهلة معاملة مالية مرفوضة بالسجل المالي': 'Cannot extend deadline of a rejected financial transaction in the financial ledger.',
    'لا يمكن إرسال تذكير سداد لمعاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot send a payment reminder for a transaction belonging to a former friend or deleted account (locked historical record).',
    'لا يمكن إرسال تذكير سداد لمعاملة دين تمت تصفيتها وسدادها بالفعل': 'Cannot send a payment reminder for a debt transaction that has already been settled and paid.',
    'لا يمكن إرسال تذكير سداد لمعاملة مالية مرفوضة بالسجل المالي': 'Cannot send a payment reminder for a rejected financial transaction in the financial ledger.',
    'لا يمكن تعديل معاملة تعود لصديق سابق أو حساب محذوف (سجل تاريخي مغلق).': 'Cannot modify a transaction belonging to a former friend or deleted account (locked historical record).',
    'الملف تالف أو غير متوافق (تم اكتشاف تلاعب أو تلف في البيانات)': 'File is corrupted or incompatible (data tampering or corruption detected).',
    '✕ تم إلغاء المعاملة المعلقة': '✕ Pending transaction cancelled',
    'تم سحب وإلغاء طلب تعديل مبلغ الدين بنجاح وبقي المبلغ الأصلي دون تغيير': 'Debt amount modification request withdrawn and cancelled successfully; original amount remains unchanged.',
    'تم رفض طلب تعديل مبلغ الدين وبقي المبلغ الأصلي الموثق دون تغيير': 'Debt amount modification request rejected; verified original amount remains unchanged.',
    'البريد مسجل لحساب آخر على السيرفر (سواء كان موثقاً أم لا)': 'Email is registered to another account on the server (whether verified or not).',
    'مسجل في قائمة حسابات لحساب آخر بالسيرفر': 'Registered in another account’s accounts list on the server.',
    'طلب تغيير قيد الانتظار لحساب آخر': 'Pending change request for another account.',
    'طلب توثيق قيد الانتظار لحساب آخر': 'Pending verification request for another account.',
    'حدث خطأ غير متوقع أثناء معالجة طلب التسجيل': 'An unexpected error occurred while processing the registration request.',
    'خطأ في معالجة طلب التأكيد': 'Error processing confirmation request.',
    'خطأ في تأكيد الرمز': 'Error verifying code.',
    'حدث خطأ في التحقق من الرمز، يرجى المحاولة ثانية': 'An error occurred verifying the code, please try again.',
    'حدث خطأ في إعادة إرسال رمز التحقق': 'An error occurred resending the verification code.',
    'خطأ في السيرفر': 'Server error.',
    'خطأ في معالجة طلب تغيير كلمة المرور': 'Error processing password change request.',
    'خطأ في معالجة طلب تغيير البريد': 'Error processing email change request.',
    'خطأ في المزامنة': 'Sync error.',
    'خطأ في تحديث الرصيد': 'Error updating balance.',
    'خطأ في استرجاع البيانات': 'Error restoring data.',
    'خطأ في حفظ الحسابات': 'Error saving accounts.',
    'خطأ في معالجة الطلب': 'Error processing request.',
    'خطأ في جلب الحسابات': 'Error fetching accounts.',
    'خطأ في البحث': 'Search error.',
    'خطأ في حذف الصديق': 'Error removing friend.',
    'خطأ في معالجة المعاملة أونلاين': 'Error processing online transaction.',
    'خطأ في معالجة الرد': 'Error processing response.',
    'خطأ في تمديد المهلة': 'Error extending deadline.',
    'خطأ في إرسال التنبيه': 'Error sending reminder.',
    'خطأ في تعديل المعاملة': 'Error editing transaction.',
    'خطأ في حذف المعاملة': 'Error deleting transaction.',
    'خطأ في تعديل مبلغ الدين': 'Error editing debt amount.',
    'خطأ في معالجة السداد': 'Error processing payment.',
    'خطأ في معالجة التصفية': 'Error processing settlement.',
    'خطأ في معالجة السداد المتعدد': 'Error processing multiple payments.',
    'خطأ في معالجة المقاصة': 'Error processing offset.',
    'خطأ في معالجة التصفية الثلاثية': 'Error processing tri-currency settlement.',
    'خطأ في دمج النسخة الاحتياطية': 'Error merging backup.',
    'خطأ في التحقق من هوية العملية': 'Error verifying action identity.',
    'خطأ في تأكيد التحقق الأمني': 'Error confirming security verification.',
    'خطأ في معالجة الكتلة': 'Error processing chunk.',
    'خطأ في تصدير البيانات': 'Error exporting data.',
    'حدث خطأ في معالجة الطلب في السيرفر': 'An error occurred processing the request on the server.',
    'المعاملة غير موجودة': 'Transaction not found.',
    'تم تقديم اقتراح مفاوضة مضاد': 'Counter-negotiation proposal submitted.',
    'تنازل وإبراء ذمة كامل من الدائن': 'Full waiver and release by creditor',
    'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة ثانية': 'Old password is incorrect, please check and try again.',
    'تعذر حفظ وتحديث بيانات الملف الشخصي في السيرفر': 'Could not save and update profile details on the server.',
    'تعذر حفظ صورة البروفايل في السيرفر': 'Could not save profile photo on the server.',
    'تعذر تمديد الأجل': 'Could not extend deadline.',
    'تعذر معالجة السداد المتعدد': 'Could not process multiple payments.',
    'تعذر إجراء المقاصة التلقائية': 'Could not perform automatic offset.',
    'تعذر إتمام التحقق الأمني': 'Could not complete security verification.',
    'تعذر إرسال طلب الصداقة': 'Could not send friend request.',
    'تعذر الرد على طلب الصداقة': 'Could not respond to friend request.',
    'تعذر إلغاء الصداقة': 'Could not unfriend.',
    'تعذر فحص متطلبات حذف الحساب': 'Could not check account deletion requirements.',
    'تعذر إرسال رمز التحقق لحذف الحساب': 'Could not send account deletion verification code.',
    'جميع الحقول الأساسية مطلوبة (اسم المستخدم، البريد، كلمة المرور، والاسم)': 'All required fields must be provided (username, email, password, and name).',
    'تم إيقاف مسار التسجيل القديم، يرجى التسجيل عبر التطبيق': 'Legacy registration path is disabled. Please register through the app.',
    'تم استنفاذ الحد المسموح مؤقتاً، يرجى المحاولة بعد قليل.': 'Temporarily exhausted allowed limit. Please try again shortly.',
    'تم استنفاذ الحد المسموح لإعادة إرسال الرمز، يرجى بدء طلب تسجيل جديد.': 'Verification code resend limit exhausted. Please start a new registration.',
    'تم استنفاذ الحد المسموح للبحث، يرجى الانتظار دقيقة.': 'Search limit reached. Please wait a minute.',
    'تم استنفاذ الحد المسموح لطلبات التحقق البشري، يرجى المحاولة بعد دقيقة.': 'Human verification request limit reached. Please try again in a minute.',
    'تم استنفاذ الحد المسموح لمحاولات التحقق البشري، يرجى المحاولة بعد قليل.': 'Human verification attempt limit reached. Please try again shortly.',
    'انتهت صلاحية التحدي أو تغيرت الجلسة، يرجى طلب تحدٍّ جديد.': 'Challenge expired or session changed. Please request a new challenge.',
    'إجابة التحقق غير صحيحة، يرجى المحاولة مجدداً': 'Incorrect verification answer. Please try again.',
    'اسم المستخدم موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.': 'Username already exists. Please sign in instead.',
    'البريد الإلكتروني موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.': 'Email already exists. Please sign in instead.',
    'عنوان البريد الإلكتروني غير صالح': 'Invalid email address.',
    'البريد الإلكتروني موثق ومؤكد بالفعل ✓': 'Email is already verified and confirmed ✓',
    'البريد أو اسم المستخدم مسجل بالفعل لحساب آخر': 'Email or username is already registered to another account.',
    'تعذر إرسال رمز التحقق عبر البريد حالياً، يرجى المحاولة بعد قليل.': 'Could not send verification code via email right now, please try again shortly.',
    'اسم المستخدم أو البريد الإلكتروني أو كلمة المرور غير صحيحة': 'Incorrect username, email, or password.',
    'يرجى إدخال رمز التحقق الثنائي (6 أرقام)': 'Please enter the 2FA verification code (6 digits).',
    'رمز التحقق الثنائي غير صحيح، يرجى المحاولة مجدداً': 'Incorrect 2FA verification code. Please try again.',
    'المستخدم غير موجود بالسيرفر': 'User not found on the server.',
    'هذا الحساب لا يملك كلمة مرور حالية، يرجى تغييرها عبر البريد الإلكتروني': 'This account has no current password; please change it via email.',
    'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة مجدداً': 'Old password is incorrect. Please check and try again.',
    'كلمة المرور الحالية غير صحيحة، يرجى التأكد والمحاولة مجدداً': 'Current password is incorrect. Please check and try again.',
    'كلمة المرور غير صحيحة، يرجى التأكد والمحاولة مجدداً': 'Password is incorrect. Please check and try again.',
    'تم حذف هذا الحساب أو إبطال جلستك من جميع الأجهزة. يرجى تسجيل الدخول بحساب آخر.': 'This account was deleted or your session was invalidated across all devices. Please sign in with another account.',
    'تعذر إتمام عملية التسجيل، يرجى المحاولة مجدداً': 'Could not complete registration, please try again.',
    'حجم البيانات يتجاوز الحد الأقصى المسموح به للإرسال (الحد الأقصى 5 ميجابايت)': 'Data size exceeds the maximum allowed upload limit (Max 5MB).',
    'إذا كان البريد الإلكتروني مسجلاً وموثقاً، فقد تم إرسال رمز التحقق (6 أرقام) إليه': 'If this email is registered and verified, a 6-digit verification code has been sent.',
    'البريد الإلكتروني غير مسجل بالسيرفر': 'Email is not registered on the server.',
    'لا يمكن تغيير كلمة المرور عبر البريد الإلكتروني لأن هذا الحساب غير موثق بعد. يرجى توثيق البريد أولاً.': 'Cannot change password via email because this account is not verified yet. Please verify your email first.',
    'المستخدم غير مسجل بالسيرفر، يرجى التحقق من البيانات': 'User is not registered on the server. Please check your details.',
    'البريد الإلكتروني الجديد مطلوب': 'New email address is required.',
    'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي!': 'The new email address is identical to your current email!',
    'هذا البريد الإلكتروني مستخدم لحساب آخر، يرجى استخدام بريد مختلف': 'This email is already used by another account. Please use a different email.',
    'يرجى إدخال كلمة المرور الحالية لتغيير البريد الإلكتروني': 'Please enter your current password to change email.',
    'يرجى تسجيل البصمة وتوثيقها على هذا الجهاز أولاً': 'Please register and verify biometrics on this device first.',
    'بيانات البصمة غير مكتملة': 'Biometric data is incomplete.',
    'يرجى إدخال كلمة المرور الحالية لتفعيل قفل البصمة لأول مرة': 'Please enter your current password to enable biometric lock for the first time.',
    'بيانات البصمة غير صالحة': 'Invalid biometric data.',
    'بيانات التحقق من البصمة غير مكتملة': 'Biometric verification data is incomplete.',
    'انتهت صلاحية طلب البصمة، يرجى المحاولة مجدداً': 'Biometric registration request expired. Please try again.',
    'تعذر التحقق من البصمة على هذا الجهاز': 'Could not verify biometrics on this device.',
    'رمز التحقق البشري غير صالح أو منتهي الصلاحية': 'Human verification token is invalid or expired.',
    'معرف المستخدم أو البريد أو اسم المستخدم مطلوب': 'User ID, email, or username is required.',
    'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم مستخدم آخر': 'This username is already registered on the server; please choose another username.',
    'خطأ في تحديث البريد الإلكتروني': 'Error updating email address.',
    'الاسم مطلوب': 'Name is required.',
    'الاسم طويل جداً (الحد الأقصى 50 حرفاً)': 'Name is too long (maximum 50 characters).',
    'يجب أن يكون العمر عدداً صحيحاً': 'Age must be a whole number.',
    'يجب أن يكون العمر 8 سنوات فما فوق': 'Age must be 8 years or older.',
    'يجب ألا يتجاوز العمر 100 سنة': 'Age must not exceed 100 years.',
    'صيغة رقم الهاتف غير صالحة': 'Invalid phone number format.',
    'المعرف أو البريد مطلوب': 'ID or email is required.',
    'لا يمكن حذف الحساب قبل تصفية كافة الديون والطلبات المعلقة بجميع العملات.': 'Cannot delete account before settling all debts and pending requests in all currencies.',
    'الحساب غير موجود': 'Account not found.',
    'لا يمكن إرسال رمز الحذف لوجود ديون أو طلبات معلقة لم تُصفَّ بعد.': 'Cannot send deletion code while unsettled debts or pending requests remain.',
    'لا يوجد بريد إلكتروني مرتبط بهذا الحساب لإرسال رمز التأكيد': 'No email address is linked to this account to send the confirmation code.',
    'تعذر إرسال رمز التأكيد عبر البريد حالياً': 'Could not send confirmation code via email right now.',
    'تم إرسال رمز تأكيد حذف الحساب (6 أرقام) إلى بريدك الإلكتروني بنجاح': 'Account deletion confirmation code (6 digits) sent to your email successfully.',
    'عملية حذف الحساب قيد التنفيذ حالياً، يرجى الانتظار.': 'Account deletion is already in progress, please wait.',
    'لا يمكن حذف الحساب لوجود أرصدة غير مصفّاة أو معاملات أو طلبات معلقة.': 'Cannot delete account while unsettled balances, transactions, or pending requests remain.',
    'كلمة المرور غير صحيحة لتأكيد حذف الحساب': 'Incorrect password for confirming account deletion.',
    'تم حذف الحساب بالكامل وتسجيل الخروج من جميع الأجهزة مع حفظ السجلات المجمدة لدى الأطراف الأخرى ✓': 'Account deleted completely and signed out from all devices, with frozen records preserved for counterparties ✓',
    'تم حذف كافة الحسابات والبيانات من السيرفر بالكامل ✓': 'All accounts and data deleted from the server completely ✓',
    'حجم حزمة النسخ الاحتياطي يتجاوز 4 ميغابايت المسموح بها (Payload Too Large - Max 4MB)': 'Backup package size exceeds the allowed 4MB limit.',
    'حجم حزمة النسخ الاحتياطي يتجاوز 4 ميغابايت المسموح بها': 'Backup package size exceeds the allowed 4MB limit.',
    'عدد جهات الاتصال يتجاوز الحد الأقصى المسموح به في النسخة الاحتياطية (الحد الأقصى 5,000 جهة)': 'Number of contacts exceeds the maximum allowed in backup (Max 5,000 contacts).',
    'عدد المعاملات يتجاوز الحد الأقصى المسموح به في النسخة الاحتياطية (الحد الأقصى 10,000 معاملة)': 'Number of transactions exceeds the maximum allowed in backup (Max 10,000 transactions).',
    'حجم البيانات أو الملاحظة يتجاوز الحد الأقصى المسموح به (Payload Too Large - الحد الأقصى 20,000 حرف)': 'Data or note size exceeds the maximum allowed limit (Max 20,000 characters).',
    'حجم البيانات أو الملاحظة يتجاوز الحد الأقصى المسموح به (20,000 حرف)': 'Data or note size exceeds the maximum allowed limit (Max 20,000 characters).',
    'حجم البيانات يتجاوز الحد المسموح به (Payload Too Large)': 'Data size exceeds the allowed limit.',
    'حجم البيانات يتجاوز الحد المسموح به': 'Data size exceeds the allowed limit.',
    'اسم المستخدم مستخدم بالفعل، يرجى اختيار اسم آخر': 'Username is already in use. Please choose another one.',
    'غير مصرح لك بتوثيق أو تعديل بريد مستخدم آخر': 'Forbidden: cannot verify or modify email for another user.',
    'كلمة المرور الجديدة مطابقة للقديمة، يرجى اختيار كلمة مرور جديدة': 'New password matches the current one, please choose a different password.',
    'البريد الإلكتروني الجديد مطابق تماماً لبريدك الحالي': 'New email matches your current email.',
    'يجب أن يتراوح الاسم بين حرفين و50 حرفاً': 'Name must be between 2 and 50 characters.',
    'العمر يجب أن يكون رقماً صحيحاً بين 8 و 100 سنة': 'Age must be a whole number between 8 and 100.',
    'العملية المحددة غير مدعومة': 'Selected action is not supported.',
    'معرف المستخدم أو اسمه مطلوب': 'User ID or username is required.',
    'غير مصرح بتنفيذ هذه العملية لحساب آخر': 'You are not authorized to perform this action for another account.',
    'رمز الحماية (PIN) أو النمط أو البصمة غير صحيحة': 'Incorrect PIN, pattern, or biometric verification.',
    'تم التحقق بنجاح ✓': 'Verified successfully ✓',
    'رمز التحقق مطلوب': 'Verification token is required.',
    'تم استخدام رمز التحقق مسبقاً': 'Verification token has already been used.',
    'رمز التحقق غير صالح أو تم استخدامه مسبقاً': 'Verification token is invalid or has already been used.',
    'انتهت صلاحية رمز التحقق، يرجى إعادة المحاولة': 'Verification token expired. Please try again.',
    'رمز التحقق غير صالح لهذا المستخدم': 'Verification token is not valid for this user.',
    'رمز التحقق غير مخصص لهذه العملية': 'Verification token is not valid for this action.',
    'تعذر إرسال البريد حالياً، يرجى المحاولة مجدداً': 'Could not send email right now. Please try again.',
    'تعذر إرسال رمز التحقق عبر البريد حالياً، يرجى المحاولة مجدداً': 'Could not send verification code via email right now. Please try again.',
    'طلب التحقق غير موجود أو انتهت صلاحيته': 'Verification request not found or expired.',
    'كلمة المرور أو رمز التحقق الثنائي غير صحيح': 'Incorrect password or 2FA verification code.',
    'يرجى تسجيل الدخول للمتابعة': 'Please sign in to continue.',
    'صديق أونلاين موثق بالسيرفر': 'Server-verified online friend',
    'لا يمكنك إرسال طلب صداقة إلا بعد توثيق حسابك بالبريد الإلكتروني': 'You can only send a friend request after verifying your account email.',
    'لا يمكن إرسال طلب صداقة لهذا المستخدم لأن حسابه غير موثق بعد': 'Cannot send a friend request to this user because their account is not verified yet.',
    'يجب توثيق حسابك بالبريد الإلكتروني لاستقبال وإدارة طلبات الصداقة': 'You must verify your account email to receive and manage friend requests.',
    'لا يمكنك قبول طلبات الصداقة إلا بعد توثيق حسابك بالبريد الإلكتروني': 'You can only accept friend requests after verifying your account email.',
    'معرف المستخدم والصديق مطلوبان لإللغاء الصداقة': 'User and friend identifiers are required to unfriend.',
    'جاري تنفيذ إلغاء الصداقة، يرجى الانتظار.': 'Unfriending is in progress, please wait.',
    'لا يمكن حذف الصديق قبل تصفية كافة الأرصدة (0.00) وإنهاء الديون والطلبات المعلقة بينكما.': 'Cannot remove friend before settling all balances (0.00) and closing all pending debts and requests between you.',
    'لا يمكن إرسال معاملات أو طلبات جديدة إلى حساب محذوف أو صديق سابق قبل إعادة الصداقة.': 'Cannot send new transactions or requests to a deleted account or former friend before re-adding as a friend.',
    'ملغاة بواسطة صاحب المعاملة': 'Cancelled by transaction owner',
    'مرفوضة من الطرف الآخر': 'Rejected by counterparty',
    'تم سحب وإلغاء طلب التعديل من المرسل': 'Modification request withdrawn and cancelled by sender.',
    'تم رفض طلب تعديل مبلغ الدين، وبقي المبلغ الأصلي كما هو': 'Debt amount modification request rejected; original amount remains unchanged.',
    'الرصيد مسوّى بالكامل (0.00). يمكن حذف جهة الاتصال بأمان.': 'Balance is fully settled (0.00). Contact can be safely deleted.',
    'تم إنشاء مفتاح التحقق الثنائي الفريد بنجاح': 'Unique two-factor authentication key generated successfully.',
    'المفتاح السري ورمز التحقق مطلوبان': 'Secret key and verification code are required.',
    'رمز التحقق الثنائي غير صحيح أو منتهي الصلاحية': 'Two-factor authentication code is invalid or expired.',
    'تم تفعيل المصادقة الثنائية (2FA) بنجاح ✓': 'Two-factor authentication (2FA) enabled successfully ✓',
    'كلمة المرور أو رمز التحقق غير صحيح': 'Incorrect password or verification code.',
    'تم تعطيل المصادقة الثنائية بنجاح': 'Two-factor authentication disabled successfully.',
    'مقاصة تبادلية وتسوية كامل المعاملة مقابل معاملات متضادة': 'Mutual offset & full settlement against opposing transactions',
    'سداد متعدد (FIFO): تصفية كاملة': 'Multiple payment (FIFO): Full settlement',
    'لا يوجد رمز جلسة نشط': 'No active session token',
    'خطأ في التحقق من التحدي': 'Error verifying challenge',
    'تعارض في الطلب': 'Conflict',
    'التحدي غير صالح أو منتهي الصلاحية': 'Invalid or expired challenge',
    'تم تغيير كلمة المرور، يرجى تسجيل الدخول مجدداً.': 'Password changed, please sign in again.',
    'تأكيد رمز الحماية (PIN / النمط / البصمة) مطلوب للمتابعة': 'Security lock verification (PIN / Pattern / Biometrics) required to continue.',
    'تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة بعد قليل (Too Many Requests)': 'Too many requests, please try again shortly.',
    'الخادم مشغول حالياً بمعالجة عمليات متزامنة، يرجى المحاولة بعد لحظات': 'Server is busy processing concurrent transactions, please try again shortly.',
    'تعذر تأكيد الرد في السيرفر حالياً، يرجى المحاولة مجدداً': 'Could not verify response with server right now, please try again.',
    'يرجى اختيار صورة صالحة (JPEG, PNG, WebP)': 'Please select a valid image file (JPEG, PNG, WebP)',
    'حجم الصورة كبير جداً (الحد الأقصى 2 ميجابايت)': 'Image too large (max 2MB)',
    'تم تسجيل الخروج أو إبطال هذه الجلسة.': 'Signed out or session revoked.',
    'كلمة المرور ضعيفة، يرجى اختيار كلمة مرور أقوى': 'Password is too weak. Please choose a stronger password.',
    'يجب أن تحتوي كلمة المرور على 3 أنواع من: أحرف كبيرة، صغيرة، أرقام، رموز': 'Password must contain at least 3 character classes (uppercase, lowercase, numbers, symbols)',
    'كلمة المرور ضعيفة، يرجى تنويع الأحرف والرموز': 'Password is too weak. Please mix characters and symbols.',
    'اسم المستخدم: أحرف إنجليزية وأرقام ونقاط أو شرطة سفلية فقط بدون مسافات': 'Username: English letters, numbers, dots, or underscores only without spaces',
    'لا يمكن تكرار النقاط أو الشرطات المتتالية': 'Consecutive dots or underscores are not allowed',
    'اسم المستخدم غير متاح، يرجى اختيار اسم آخر': 'Username is unavailable, please choose another one.',
    'انتهت صلاحية التحقق، يرجى إعادة المحاولة': 'Verification expired, please try again.',
    'يرجى تعبئة جميع الحقول المطلوبة': 'Please fill in all required fields',
    'تم إنشاء الحساب بنجاح ✓': 'Account created successfully ✓',
    'بيانات الحساب غير متطابقة': 'Account details do not match',
    'رمز التحقق غير صالح لهذا الطلب': 'Verification code is invalid for this request',
    'لا يوجد طلب تسجيل معلق، يرجى التسجيل أولاً': 'No pending registration found. Please register first.',
    'يرجى ملء جميع الحقول المطلوبة': 'Please fill in all required fields',
    'لا يمكن استخدام كلمة مرور تم استخدامها مسبقاً': 'Cannot reuse a previously used password.',
    'يرجى تغيير كلمة المرور عبر البريد الإلكتروني': 'Please change your password via email',
    'تم إرسال رمز التحقق (6 أرقام) إذا كان البريد مسجلاً وموثقاً': 'If this email is registered and verified, a 6-digit verification code has been sent.',
    'تم تغيير البريد الإلكتروني بنجاح ✓': 'Email changed successfully ✓',
    'تم تغيير البريد الإلكتروني وتوثيقه بنجاح ✓': 'Email changed and verified successfully ✓',
    'يرجى إدخال كلمة المرور الحالية لتغيير اسم المستخدم': 'Current password is required to change username',
    'يرجى تغيير البريد الإلكتروني من القسم المخصص له': 'Please change your email from the dedicated email section',
    'يرجى إدخال كلمة المرور الحالية لإعداد رمز الحماية': 'Current password is required to set up security lock',
    'يرجى إدخال كلمة المرور الحالية لتفعيل البصمة': 'Please enter your current password to enable biometrics.',
    'تعذر حفظ المعاملة المباشرة على السيرفر': 'Could not save direct transaction on the server.',
    'لا يوجد اتصال بالإنترنت، تعذر مزامنة المعاملات المباشرة المعلقة': 'No internet connection, could not sync pending direct transactions.',
    'تعذر الوصول للسيرفر لمزامنة المعاملات المباشرة': 'Could not reach the server to sync direct transactions.',
    'تعذر تسوية المعاملة المباشرة على السيرفر': 'Could not settle the direct transaction on the server.',
    'تعذر تصدير النسخة الاحتياطية': 'Could not export backup.',
    'عذراً، لديك طلبات معلّقة كثيرة مع هذا الطرف؛ يُرجى انتظار قبول أو رفض أحدها قبل إرسال طلب جديد.':
      'Too many pending requests with this peer; please wait for one to be accepted or declined before sending another.',
    'انتهت مهلة انتظار رد السيرفر، يرجى المحاولة مرة أخرى.': 'Request timed out waiting for server response, please try again.',
    'انتهت مهلة الاتصال بالخادم، يرجى المحاولة مرة أخرى': 'Request timed out, please try again.',
    'تم إلغاء الطلب من المرسل': 'Request cancelled by sender',
    'انتهت صلاحية هذا الطلب المعلق (تجاوز 7 أيام) وتمت إزالته تلقائياً':
      'This pending request has expired (exceeded 7 days) and was automatically removed',
    'انتهت صلاحية هذه المعاملة المعلقة (تجاوزت 7 أيام) وتمت إزالتها تلقائياً':
      'This pending transaction has expired (exceeded 7 days) and was automatically removed',
    'انتهت صلاحية طلب التمديد المعلق (تجاوز 7 أيام) وتمت إزالته تلقائياً':
      'Pending extension request has expired (exceeded 7 days) and was automatically removed',
    'انتهت صلاحية طلب تعديل المبلغ المعلق (تجاوز 7 أيام) وتمت إزالته تلقائياً':
      'Pending amount modification request has expired (exceeded 7 days) and was automatically removed',
    'تعارض في إصدار المعاملة: تم تحديث المعاملة مسبقاً من طرف آخر (409 Conflict)':
      'Transaction version conflict: this transaction was already updated by another party (409 Conflict)',
    'تعارض لحظي: هناك عملية تعديل أو تصفية متزامنة على هذه المعاملة، يرجى تحديث الصفحة':
      'Concurrent conflict: a simultaneous edit or settlement is in progress for this transaction, please refresh',
    'تم تجاوز حد الطلبات مؤقتاً، يرجى الانتظار لحظات ثم المحاولة مجدداً.':
      'Too many requests right now, please wait a moment and try again.',
    'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً.':
      'No internet connection, please check your network and try again.',
  };

  const toArMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(toEnMap)) {
    toArMap[v] = k;
  }

  if (!isAr) {
    if (toEnMap[trimmed]) return toEnMap[trimmed];
    const mailVerifyErrMatch = trimmed.match(/^تعذر إرسال رمز التحقق:\s*(.+)$/);
    if (mailVerifyErrMatch) {
      return `Could not send verification code: ${mailVerifyErrMatch[1]}`;
    }
    const mailPassErrMatch = trimmed.match(/^تعذر إرسال رمز تغيير كلمة المرور:\s*(.+)$/);
    if (mailPassErrMatch) {
      return `Could not send password change code: ${mailPassErrMatch[1]}`;
    }
    const serverStatusErrMatch = trimmed.match(/^خطأ في استجابة الخادم \((\d+)\)$/);
    if (serverStatusErrMatch) {
      return `Server response error (${serverStatusErrMatch[1]})`;
    }
    const fromSenderNoteMatch = trimmed.match(/^\[من @(\S+)\]\s*(.+)$/);
    if (fromSenderNoteMatch) {
      return `[From @${fromSenderNoteMatch[1]}] ${fromSenderNoteMatch[2]}`;
    }
    const txFromSenderMatch = trimmed.match(/^\[معاملة من @(\S+)\]$/);
    if (txFromSenderMatch) {
      return `[Transaction from @${txFromSenderMatch[1]}]`;
    }
    const fullSettleConfNoteMatch = trimmed.match(/^تم تأكيد استلام سداد وتصفية كامل الدين بموجب تصفية الحساب المعتمدة \(([^)]+)\) بواسطة @(\S+) ✓$/);
    if (fullSettleConfNoteMatch) {
      return `Confirmed receipt of payment and full debt settlement under approved account settlement (${fullSettleConfNoteMatch[1]}) by @${fullSettleConfNoteMatch[2]} ✓`;
    }
    const paidByRespNoteMatch = trimmed.match(/^تم تأكيد استلام سداد بقيمة (.+?) بواسطة @(\S+) ✓$/);
    if (paidByRespNoteMatch) {
      return `Confirmed receipt of payment of ${paidByRespNoteMatch[1]} by @${paidByRespNoteMatch[2]} ✓`;
    }
    const autoOffsetNoteMatch = trimmed.match(/^مقاصة آلية: تم خصم (.+?) من أصل الدين$/);
    if (autoOffsetNoteMatch) {
      return `Automatic offset: ${autoOffsetNoteMatch[1]} deducted from debt principal`;
    }
    const bilatOffsetNoteMatch = trimmed.match(/^مقاصة ثنائية معتمدة: تمت تصفية (.+?)، والصافي المتبقي (.+?) بذمة @(\S+)$/);
    if (bilatOffsetNoteMatch) {
      return `Approved bilateral offset: settled ${bilatOffsetNoteMatch[1]}, remaining net ${bilatOffsetNoteMatch[2]} owed by @${bilatOffsetNoteMatch[3]}`;
    }
    const triMismatchMatch = trimmed.match(/^تضارب في أسعار الصرف المثلثية \(Triangulation mismatch exceeds 5%\):\s*(.+)$/);
    if (triMismatchMatch) {
      return `Triangular exchange rate mismatch (exceeds 5%): ${triMismatchMatch[1]}`;
    }
    const triSettledNoteMatch = trimmed.match(/^تصفية ثلاثية العملات: سُدد (.+?) وأسقط (.+?) وقُيد (.+)$/);
    if (triSettledNoteMatch) {
      return `Tri-currency settlement: paid ${triSettledNoteMatch[1]}, offset ${triSettledNoteMatch[2]}, and credited ${triSettledNoteMatch[3]}`;
    }
    const unsupportedSecActionMatch = trimmed.match(/^العملية المحددة غير مدعومة لتأكيد الأمان\. العمليات المدعومة:\s*(.+)$/);
    if (unsupportedSecActionMatch) {
      return `Selected action is not supported for security verification. Supported actions: ${unsupportedSecActionMatch[1]}`;
    }
    const waiverRedNoteMatch = trimmed.match(/^تخفيض من الدائن بقيمة (.+)$/);
    if (waiverRedNoteMatch) {
      return `Creditor reduction of ${waiverRedNoteMatch[1]}`;
    }
    const fullRepayNoteMatch = trimmed.match(/^سداد وتصفية كامل الدين بقيمة (.+)$/);
    if (fullRepayNoteMatch) {
      return `Full debt payment and settlement of ${fullRepayNoteMatch[1]}`;
    }
    const partialRepayNoteMatch = trimmed.match(/^سداد جزئي بقيمة (.+)$/);
    if (partialRepayNoteMatch) {
      return `Partial payment of ${partialRepayNoteMatch[1]}`;
    }
    // Dynamic matching for friend & transaction messages first (before generic email/OTP patterns)
    const sentTxMatch = trimmed.match(/^تم إرسال إشعار المعاملة إلى حساب @(\S+) وبانتظار موافقته!?$/);
    if (sentTxMatch) {
      return `Transaction notification sent to @${sentTxMatch[1]} and awaiting approval!`;
    }
    const unregTxMatch = trimmed.match(/^تم تسجيل المعاملة بنجاح \(المعرف @(\S+) غير مسجل حالياً بالسيرفر\)$/);
    if (unregTxMatch) {
      return `Transaction recorded successfully (handle @${unregTxMatch[1]} is not currently registered on the server).`;
    }
    const cancelByMatch = trimmed.match(/^قام @(\S+) بإلغاء المعاملة \(([^)]+)\)\.?$/);
    if (cancelByMatch) {
      return `@${cancelByMatch[1]} cancelled the transaction (${cancelByMatch[2]}).`;
    }
    const officialDocMatch = trimmed.match(/^تم توثيق المعاملة وتحديث السجلات رسمياً للمستخدمين @(\S+) و @(\S+)$/);
    if (officialDocMatch) {
      return `Transaction verified and ledgers updated officially for @${officialDocMatch[1]} and @${officialDocMatch[2]}.`;
    }
    const unregRemMatch = trimmed.match(/^المعرف @(\S+) غير مسجل بالسيرفر لإرسال إشعار مباشر، يمكنك نسخ التنبيه وإرساله عبر واتساب$/);
    if (unregRemMatch) {
      return `Handle @${unregRemMatch[1]} is not registered on the server for a direct notification; you can copy the reminder and send it via WhatsApp.`;
    }
    const instantReduceMatch = trimmed.match(/^✓ تم تخفيض مبلغ الدين فوراً من (.+?) إلى (.+?) دون الحاجة لطلب موافقة المدين$/);
    if (instantReduceMatch) {
      return `✓ Debt amount reduced immediately from ${instantReduceMatch[1]} to ${instantReduceMatch[2]} without requiring debtor approval.`;
    }
    const datedModSentMatch = trimmed.match(/^⏳ تم إرسال طلب تعديل المعاملة بأجل \((.+?)\) إلى الطرف الآخر وبانتظار موافقته$/);
    if (datedModSentMatch) {
      return `⏳ Dated transaction modification request (${datedModSentMatch[1].replace(/←/g, '→')}) sent to counterparty and awaiting approval.`;
    }
    const debtModSentMatch = trimmed.match(/^⏳ تم إرسال طلب تعديل مبلغ الدين \((.+?)\) إلى الطرف الآخر وبانتظار موافقته$/);
    if (debtModSentMatch) {
      return `⏳ Debt amount modification request (${debtModSentMatch[1].replace(/←/g, '→')}) sent to counterparty and awaiting approval.`;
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
    const mustBeCurrentFriendsMatch = trimmed.match(/^يجب أن تكونا أصدقاء حاليين مع @(\S+) قبل إرسال معاملات جديدة\.?$/);
    if (mustBeCurrentFriendsMatch) {
      return `You must be current friends with @${mustBeCurrentFriendsMatch[1]} before sending new transactions.`;
    }
    const unfriendedPeerDoneMatch = trimmed.match(/^تم حذف @(\S+) من قائمة الأصدقاء لدى الطرفين مع حفظ سجل المعاملات الموثق بشكل دائم$/);
    if (unfriendedPeerDoneMatch) {
      return `@${unfriendedPeerDoneMatch[1]} removed from both friends lists while permanently preserving the verified transaction log.`;
    }
    const reminderSentMatch = trimmed.match(/تم إرسال التنبيه المهني بنجاح إلى @?(\S+)/);
    if (reminderSentMatch) {
      return `Professional payment reminder sent successfully to @${reminderSentMatch[1].replace(/^@+/, '')}`;
    }
    const secFreezeMatch = trimmed.match(/^تم حظر المحاولة مؤقتاً، يرجى المحاولة بعد (\d+) ثانية\.?$/);
    if (secFreezeMatch) {
      return `Attempt temporarily blocked. Please try again after ${secFreezeMatch[1]} seconds.`;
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
    const friendAccMatch = trimmed.match(/^وافق @(\S+) على طلب صداقتك$/);
    if (friendAccMatch) {
      return `@${friendAccMatch[1]} accepted your friend request`;
    }
    const friendReqByMatch = trimmed.match(/^قام @(\S+) بطلب صداقتك$/);
    if (friendReqByMatch) {
      return `@${friendReqByMatch[1]} sent you a friend request`;
    }
    const extNotifMatch = trimmed.match(/^قام\s+(.+?)\s+بتمديد مهلة المعاملة من\s+(.+?)\s+الى\s+(.+?)\s+بمبلغ(.*)$/);
    if (extNotifMatch) {
      return `${extNotifMatch[1]} extended the transaction due date from ${extNotifMatch[2]} to ${extNotifMatch[3]} for amount${extNotifMatch[4]}`;
    }
    const redNotifMatch = trimmed.match(/^قام @(\S+) بتخفيض مبلغ المعاملة من\s+(.+?)\s+الى\s+(.+)$/);
    if (redNotifMatch) {
      return `@${redNotifMatch[1]} reduced the transaction amount from ${redNotifMatch[2]} to ${redNotifMatch[3]}`;
    }
    const remMsgMatch = trimmed.match(/^أذكركم لسداد المبلغ بقيمة\s+(.+?)\s+ل@(\S+)\s+في أسرع وقت ،وشكرا$/);
    if (remMsgMatch) {
      return `Reminder to pay the amount of ${remMsgMatch[1]} to @${remMsgMatch[2]} as soon as possible, thank you`;
    }
    const walletLowRespMatch = trimmed.match(/رصيد المحفظة غير كافٍ للموافقة على هذه المعاملة \(([^)]+)\)\.\s*المبلغ المطلوب:\s*(.+)$/);
    if (walletLowRespMatch) {
      return `⚠️ Insufficient wallet balance to approve this transaction (${walletLowRespMatch[1]}). Required amount: ${walletLowRespMatch[2]}`;
    }
    const chunkDoneMatch = trimmed.match(/^تم استقبال الكتلة (\d+) من أصل (\d+) بنجاح$/);
    if (chunkDoneMatch) {
      return `Received chunk ${chunkDoneMatch[1]} of ${chunkDoneMatch[2]} successfully`;
    }
    const exportCooldownMatch = trimmed.match(/^يرجى الانتظار (\d+) ثانية قبل إعادة التصدير$/);
    if (exportCooldownMatch) {
      return `Please wait ${exportCooldownMatch[1]} seconds before exporting again.`;
    }
    const botWaitMatch = trimmed.match(/^تم حظر المحاولات مؤقتاً، يرجى الانتظار (\d+) ثانية( وإكمال التحقق البشري)?\.?$/);
    if (botWaitMatch) {
      return `Attempts temporarily blocked. Please wait ${botWaitMatch[1]} seconds${botWaitMatch[2] ? ' and complete human verification' : ''}.`;
    }
    const partialPayDoneMatch = trimmed.match(/^تم سداد دفعة جزئية بقيمة\s+(.+?)\s+بنجاح، والمتبقي\s+(.+)$/);
    if (partialPayDoneMatch) {
      return `Partial payment of ${partialPayDoneMatch[1]} paid successfully, remaining ${partialPayDoneMatch[2]}`;
    }
    const stepUpAuthorizedMatch = trimmed.match(/^تم التحقق بنجاح وتفويض تنفيذ عملية \(([^)]+)\) بأمان ✓$/);
    if (stepUpAuthorizedMatch) {
      return `Verified successfully and authorized (${stepUpAuthorizedMatch[1]}) securely ✓`;
    }
    const stepUpActionMismatch = trimmed.match(/^الرمز مخصص لعملية \(([^)]+)\) ولا يمكن استخدامه لـ \(([^)]+)\)$/);
    if (stepUpActionMismatch) {
      return `Token is assigned to action (${stepUpActionMismatch[1]}) and cannot be used for (${stepUpActionMismatch[2]}).`;
    }
    const mergeSuccessMatch = trimmed.match(/^تم دمج النسخ الاحتياطية بذكاء: إضافة (\d+) معاملة جديدة وتصفية (\d+) تعارض/);
    if (mergeSuccessMatch) {
      return `Backups merged smartly: added ${mergeSuccessMatch[1]} new transactions and resolved ${mergeSuccessMatch[2]} conflicts without erasing any data ✓`;
    }
    const notFoundRouteMatch = trimmed.match(/^المسار المطلوب (.+?) غير موجود في السيرفر$/);
    if (notFoundRouteMatch) {
      return `Requested path ${notFoundRouteMatch[1]} was not found on the server.`;
    }
    const remainingLessMinMatch = trimmed.match(/^المبلغ المتبقي بعد احتساب الدفعات السابقة سيكون \(([^)]+)\) وهو أقل من الحد الأدنى 0\.05\. يرجى ضبط المبلغ ليساوي المسدد \(([^)]+)\)/);
    if (remainingLessMinMatch) {
      return `Remaining amount after previous payments will be (${remainingLessMinMatch[1]}), which is below the 0.05 minimum. Please set the amount to equal the paid amount (${remainingLessMinMatch[2]}) to close the debt or raise it so at least 0.05 remains.`;
    }
    const passNewIpCooldownMatch = trimmed.match(/^تم استنفاذ الحد المسموح لتغيير كلمة المرور من هذا الجهاز أو الشبكة، يرجى المحاولة بعد (.+?) ساعة\.?$/);
    if (passNewIpCooldownMatch) {
      return `Password change limit reached for this device or network. Please try again after ${passNewIpCooldownMatch[1]} hour(s).`;
    }
    const passDailyLimitMatch = trimmed.match(/^تم استنفاذ الحد المسموح لتغيير كلمة المرور، يرجى المحاولة بعد (.+?) ساعة\.?$/);
    if (passDailyLimitMatch) {
      return `Password change limit reached. Please try again after ${passDailyLimitMatch[1]} hour(s).`;
    }
    const otpDailyLimitMatch = trimmed.match(/^تم استنفاذ الحد المسموح لإرسال رموز التحقق، يرجى المحاولة بعد (.+?) ساعة\.?$/);
    if (otpDailyLimitMatch) {
      return `Verification code limit reached. Please try again after ${otpDailyLimitMatch[1]} hour(s).`;
    }
    const otpHourlyLimitMatch = trimmed.match(/^تم استنفاذ الحد المسموح لطلب الرموز حالياً، يرجى المحاولة بعد (.+?) دقيقة\.?$/);
    if (otpHourlyLimitMatch) {
      return `Verification code request limit reached. Please wait ${otpHourlyLimitMatch[1]} minute(s).`;
    }
    const formatFreezeTimeEn = (rawTime: string) =>
      rawTime
        .replace(/(\d+)\s*ساعة/g, (_, n) => `${n} ${Number(n) === 1 ? 'hour' : 'hours'}`)
        .replace(/(\d+)\s*دقيقة/g, (_, n) => `${n} ${Number(n) === 1 ? 'minute' : 'minutes'}`)
        .replace(/ساعة/g, 'hours')
        .replace(/دقيقة/g, 'minutes')
        .replace(/\s+و\s+/g, ' and ');
    const sensitiveFreezeMatch = trimmed.match(/^العمليات الحساسة مجمدة مؤقتاً بعد تغيير كلمة المرور، يرجى المحاولة بعد (.+?)\.?$/);
    if (sensitiveFreezeMatch) {
      const timeEn = formatFreezeTimeEn(sensitiveFreezeMatch[1]);
      return `Sensitive operations are temporarily frozen after changing your password. Please try again in ${timeEn}.`;
    }
    const legacySensitiveFreezeMatch = trimmed.match(/^العمليات المالية الحساسة مجمدة مؤقتاً لمدة 24 ساعة \(يوم كامل\) لأسباب أمنية إثر تغيير كلمة المرور حديثاً\. الوقت المتبقي:\s*(.+?)\.?$/);
    if (legacySensitiveFreezeMatch) {
      const timeEn = formatFreezeTimeEn(legacySensitiveFreezeMatch[1]);
      return `Sensitive financial operations are temporarily frozen for 24 hours (a full day) for security reasons following a recent password change. Time remaining: ${timeEn}.`;
    }
    const resendFailMatch = trimmed.match(/^تعذر (?:إعادة )?إرسال رمز (?:التحقق|تغيير كلمة المرور)(?: إلى بريدك الإلكتروني)?[،.]\s*(.+)$/);
    if (resendFailMatch) {
      return `Could not send verification code. ${resendFailMatch[1] === 'يرجى المحاولة مجدداً' ? 'Please try again.' : resendFailMatch[1]}`;
    }
    const emailOldFailMatch = trimmed.match(/^تعذر إرسال رمز التحقق إلى بريدك الحالي \(([^)]+)\)[،.]\s*(.+)$/);
    if (emailOldFailMatch) {
      return `Could not send verification code to your current email (${emailOldFailMatch[1]}). ${emailOldFailMatch[2] === 'يرجى المحاولة مجدداً' ? 'Please try again.' : emailOldFailMatch[2]}`;
    }
    const verCodeNewEmailFailMatch = trimmed.match(/^تعذر إرسال رمز التحقق إلى بريدك الجديد \(([^)]+)\)[،.]\s*(.+)$/);
    if (verCodeNewEmailFailMatch) {
      return `Could not send verification code to your new email (${verCodeNewEmailFailMatch[1]}). ${verCodeNewEmailFailMatch[2] === 'يرجى المحاولة مجدداً' ? 'Please try again.' : verCodeNewEmailFailMatch[2]}`;
    }
    const tempIpExhaustMatch = trimmed.match(/^تم استنفاذ الحد المسموح مؤقتاً، يرجى المحاولة بعد (.+?)\.?$/);
    if (tempIpExhaustMatch) {
      const waitPart = tempIpExhaustMatch[1]
        .replace(/دقيقتين/g, '2 minutes')
        .replace(/دقيقة/g, 'minute')
        .replace(/دقائق/g, 'minutes')
        .replace(/ثانية/g, 'seconds');
      return `Temporarily exhausted allowed limit. Please try again in ${waitPart}.`;
    }
    const secCodeOldEmailSentMatch = trimmed.match(/^(تم إرسال|تمت إعادة إرسال) رمز التحقق \(6 أرقام\) إلى بريدك الحالي \(([^)]+)\) بنجاح(.*)$/);
    if (secCodeOldEmailSentMatch) {
      const verb = secCodeOldEmailSentMatch[1] === 'تمت إعادة إرسال' ? 'resent' : 'sent';
      const has15 = /15 دقيقة/.test(secCodeOldEmailSentMatch[3] || '');
      return `Verification code (6 digits) ${verb} to your current email (${secCodeOldEmailSentMatch[2]}) successfully${has15 ? ' — valid for 15 minutes (check Inbox & Spam)' : ''}.`;
    }
    const verCodeNewEmailSentMatch = trimmed.match(/^(تم إرسال|تمت إعادة إرسال) رمز التحقق \(6 أرقام\) إلى بريدك الجديد \(([^)]+)\) بنجاح(.*)$/);
    if (verCodeNewEmailSentMatch) {
      const verb = verCodeNewEmailSentMatch[1] === 'تمت إعادة إرسال' ? 'resent' : 'sent';
      const has15 = /15 دقيقة/.test(verCodeNewEmailSentMatch[3] || '');
      return `Verification code (6 digits) ${verb} to your new email (${verCodeNewEmailSentMatch[2]}) successfully${has15 ? ' — valid for 15 minutes (check Inbox & Spam)' : ''}.`;
    }
    const emailChangedSuccessUnverifiedMatch = trimmed.match(/^تم تغيير البريد الإلكتروني إلى \(([^)]+)\) بنجاح[،.]\s*يمكنك توثيقه الآن\.?$/);
    if (emailChangedSuccessUnverifiedMatch) {
      return `Email changed to (${emailChangedSuccessUnverifiedMatch[1]}) successfully. You can verify it now.`;
    }
    const fifoPartialNoteMatch = trimmed.match(/^سداد متعدد \(FIFO\): دفعة جزئية بقيمة (.+)$/);
    if (fifoPartialNoteMatch) {
      return `Multiple payment (FIFO): Partial payment of ${fifoPartialNoteMatch[1]}`;
    }
    const partialPayNoteWithAmtMatch = trimmed.match(/^سداد دفعة جزئية بقيمة (.+)$/);
    if (partialPayNoteWithAmtMatch) {
      return `Partial payment of ${partialPayNoteWithAmtMatch[1]}`;
    }
    const mutualOffsetPartialNoteMatch = trimmed.match(/^مقاصة تبادلية وخصم جزئي مقابل معاملات متضادة بقيمة (.+)$/);
    if (mutualOffsetPartialNoteMatch) {
      return `Mutual offset & partial deduction against opposing transactions of ${mutualOffsetPartialNoteMatch[1]}`;
    }
    const fullWaiverBracketMatch = trimmed.match(/^\[إبراء ذمة وتنازل كامل من الدائن(?::\s*(.+))?\]$/);
    if (fullWaiverBracketMatch) {
      return fullWaiverBracketMatch[1]
        ? `[Full Waiver by Creditor: ${fullWaiverBracketMatch[1]}]`
        : '[Full Waiver by Creditor]';
    }
    const reductionBracketMatch = trimmed.match(/^\[تخفيض بقيمة (.+?) من الدائن(?::\s*(.+))?\]$/);
    if (reductionBracketMatch) {
      return reductionBracketMatch[2]
        ? `[Reduction of ${reductionBracketMatch[1]} by Creditor: ${reductionBracketMatch[2]}]`
        : `[Reduction of ${reductionBracketMatch[1]} by Creditor]`;
    }
    const rejectedPrefixMatch = trimmed.match(/^\[مرفوض\]\s*(.+)$/);
    if (rejectedPrefixMatch) {
      const innerRej = rejectedPrefixMatch[1] === 'تم رفض طلب تمديد المهلة'
        ? 'Deadline extension request rejected'
        : rejectedPrefixMatch[1];
      return `[Rejected] ${innerRej}`;
    }
    const deletedAccountHandleMatch = trimmed.match(/^@(\S+) \(الحساب محذوف\)$/);
    if (deletedAccountHandleMatch) {
      return `@${deletedAccountHandleMatch[1]} (Deleted Account)`;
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
    if (trimmed.includes('يرجى إدخال البريد الإلكتروني')) {
      return 'Please enter your email address.';
    }
    if (trimmed.includes('يرجى إدخال بريد إلكتروني صالح')) {
      return 'Please enter a valid email address.';
    }
    if (trimmed.includes('الحساب مسجل مسبق') || trimmed.includes('الحساب موجود بالفعل') || trimmed.includes('الحساب موجود مسبق')) {
      return 'Account already exists. Please login instead.';
    }
    if (
      trimmed.includes('البريد') &&
      !trimmed.includes('غير') &&
      !trimmed.includes('تغيير كلمة المرور') &&
      (trimmed.includes('مسجل مسبقاً') || trimmed.includes('مسجل مسبقا') || trimmed.includes('مسجل بالفعل') || trimmed.includes('مستخدم بالفعل') || trimmed.includes('موجود بالفعل') || trimmed.includes('لحساب آخر'))
    ) {
      return 'This email is already registered, please sign in directly.';
    }
    if (
      (trimmed.includes('اسم المستخدم') || trimmed.includes('المستخدم')) &&
      !trimmed.includes('غير') &&
      !trimmed.includes('تغيير كلمة المرور') &&
      (trimmed.includes('مسجل مسبقاً') || trimmed.includes('مسجل مسبقا') || trimmed.includes('مسجل بالفعل') || trimmed.includes('مستخدم بالفعل') || trimmed.includes('موجود بالفعل') || trimmed.includes('لحساب آخر'))
    ) {
      return 'This username is already taken, please choose another username.';
    }
    if (trimmed.includes('رمز التحقق') && (trimmed.includes('غير صحيح') || trimmed.includes('خطأ'))) {
      return 'Incorrect verification code. Please check and try again.';
    }
    if (trimmed.includes('انتهت صلاحية') || (trimmed.includes('رمز') && trimmed.includes('صلاحيته'))) {
      return 'Verification code expired. Please request a new code.';
    }
    if (trimmed.includes('بيانات الدخول') || (trimmed.includes('كلمة المرور') && trimmed.includes('غير صحيحة'))) {
      return 'Invalid login credentials.';
    }
    if (trimmed.includes('غير متطابقتين')) {
      return 'Passwords do not match.';
    }
    if (trimmed.includes('لا يوجد اتصال بالإنترنت')) {
      return 'No internet connection. Please check your network and try again.';
    }
    if (trimmed.includes('الاتصال بالإنترنت ضعيف') || (trimmed.includes('اتصال') && trimmed.includes('الإنترنت'))) {
      return 'Weak internet connection or unable to reach the server. Please try again.';
    }
    if (trimmed.includes('تم إرسال رمز التحقق') && trimmed.includes('الجديد')) {
      return 'Verification code sent to your new email — valid for 15 minutes (check Inbox & Spam).';
    }
    if (trimmed.includes('تم إرسال رمز التحقق')) {
      return 'Verification code sent — valid for 15 minutes (check Inbox & Spam).';
    }
    if (trimmed.toLowerCase().includes('caller does not have permission') || trimmed.toLowerCase().includes('permission denied')) {
      return 'Permission denied: Please ensure you are viewing inside AI Studio or logged in with the authorized Google account.';
    }
    return trimmed;
  } else {
    if (toArMap[trimmed]) return toArMap[trimmed];
    const lower = trimmed.toLowerCase();
    const alreadyFriendsEnMatch = trimmed.match(/^@?(\S+) is already in your friends list\.?$/i);
    if (alreadyFriendsEnMatch) {
      const cleanHandle = alreadyFriendsEnMatch[1].replace(/^@+/, '');
      return `@${cleanHandle} موجود بالفعل في قائمة أصدقائك.`;
    }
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
    const tempIpExhaustEnMatch = lower.match(/^temporarily exhausted allowed limit\. please try again in (\d+)\s*(minute|minutes|second|seconds)\.?$/);
    if (tempIpExhaustEnMatch) {
      const n = Number(tempIpExhaustEnMatch[1]);
      const isMin = tempIpExhaustEnMatch[2].startsWith('minute');
      const arUnit = isMin
        ? (n === 1 ? 'دقيقة' : n === 2 ? 'دقيقتين' : n <= 10 ? `${n} دقائق` : `${n} دقيقة`)
        : `${n} ثانية`;
      return `تم استنفاذ الحد المسموح مؤقتاً، يرجى المحاولة بعد ${arUnit}.`;
    }
    if (lower.includes('cannot send or record a financial transaction to yourself')) {
      return 'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.';
    }
    if (lower.includes('please enter a valid email')) {
      return 'يرجى إدخال بريد إلكتروني صالح';
    }
    if (lower.includes('please enter your email')) {
      return 'يرجى إدخال البريد الإلكتروني';
    }
    if (
      lower.includes('not registered') ||
      lower.includes("isn't registered") ||
      lower.includes('unregistered') ||
      lower.includes('non-existent account') ||
      lower.includes('user not found')
    ) {
      return 'المستخدم غير مسجل بالسيرفر، يرجى التحقق من البيانات';
    }
    if (
      !lower.includes('not ') &&
      !lower.includes('password change') &&
      !lower.includes('requires entering') &&
      (
        lower.includes('account already exists') ||
        lower.includes('user already exists') ||
        lower.includes('email already exists') ||
        lower.includes('already exists') ||
        lower.includes('account exists') ||
        lower.includes('email-already-in-use') ||
        (lower.includes('email') && (lower.includes('already registered') || lower.includes('already taken') || lower.includes('already in use') || lower.includes('exists')))
      )
    ) {
      return 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.';
    }
    if (
      !lower.includes('not ') &&
      !lower.includes('password change') &&
      lower.includes('username') &&
      (lower.includes('already taken') || lower.includes('already exists') || lower.includes('already registered') || lower.includes('is taken'))
    ) {
      return 'اسم المستخدم هذا مسجل مسبقاً، يرجى اختيار اسم آخر';
    }
    if (lower.includes('invalid') && (lower.includes('otp') || lower.includes('code') || lower.includes('verification'))) {
      return 'رمز التحقق غير صحيح، يرجى التأكد والمحاولة مجدداً';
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
    if (lower.includes('no internet')) {
      return 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً';
    }
    if (lower.includes('network') || lower.includes('failed to fetch') || lower.includes('connection')) {
      return 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً';
    }
    if (lower.includes('distributed lock') || lower.includes('server is busy')) {
      return 'الخادم مشغول حالياً بمعالجة عمليات متزامنة، يرجى المحاولة بعد لحظات';
    }
    if (lower.includes('development') && (lower.includes('error') || lower.includes('only') || lower.includes('server'))) {
      return 'حدث خطأ مؤقت في السيرفر، يرجى المحاولة مجدداً';
    }
    return trimmed;
  }
}
