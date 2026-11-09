/**
 * FairShare - Bilingual Arabic & English Localization Dictionary
 */

import { safeString } from './safeString';

export type Language = 'ar' | 'en';

export const TRANSLATIONS = {
  ar: {
    appName: 'FairShare',
    tagline: 'المتتبع الذكي للمصاريف والديون والتسويات',
    activityLog: 'سجل المعاملات',
    contactsAndNet: 'الأشخاص والأرصدة',
    quickInput: 'إدخال سريع',
    newContact: 'إضافة جهة اتصال',
    addContact: 'إضافة جهة اتصال',
    friendRequests: 'طلبات الصداقة',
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
    insufficientWalletBalance: 'رصيد المحفظة غير كافٍ لإتمام هذه المعاملة',
    insufficientWalletBalanceDesc: 'لا يمكن تسجيل مصاريف أو دين لك بدون وجود رصيد كافٍ في محفظتك. يرجى زيادة رصيد المحفظة أولاً.',
    offlineWalletBadge: 'أوفلاين',
    onlineWalletBadge: 'أونلاين',
    currentCashTitle: 'رصيد الكاش الحالي',
    editWallet: 'تعديل الكاش',
    saveWallet: 'حفظ الرصيد',
    enterWalletAmount: 'أدخل المبلغ المتوفر في جيبك/محفظتك حالياً',
    netWorthTitle: 'صافي ثروتك الحقيقي (بعد تصفية الديون)',
    netWorthSub: 'الكاش الفعلي في جيبك - الديون المعلقة',

    // Smart Multi-Currency Features
    secondaryCurrencyTitle: 'القيمة الموازية بالسعر الحقيقي',
    selectSecondaryCurrency: 'حساب الرصيد بعملة أخرى:',
    realRate: 'سعر الصرف الحقيقي عبر النت:',
    refreshRates: 'تحديث السعر الحي',
    ratesUpdated: 'تم تحديث أسعار العملات الحية بنجاح!',
    ratesOffline: 'أنت في وضع عدم الاتصال، يتم استخدام أحدث أسعار محفوظة.',
    ratesOutdatedWarning: 'أسعار الصرف غير محدثة بسبب انقطاع الاتصال - يرجى المراجعة يدوياً أو تشغيل الواي فاي أو 4G',
    payloadTooLargeError: 'حجم البيانات يتجاوز الحد الأقصى المسموح به للإرسال (الحد الأقصى 5 ميجابايت)',
    txCurrencyLabel: 'عملة الحركة:',

    overallNetTitle: 'صافي الديون المعلقة مع الناس',
    youOweInTotal: 'إجمالي ديون عليك مطلوب سدادها',
    youAreOwedInTotal: 'إجمالي أموال لك عند الناس',
    allSettled: 'ذمتك المالية متسوية بالكامل (0.00)',
    totalReceived: 'إجمالي ما استلمته (+ كاش دخل جيبك)',
    totalPaid: 'إجمالي ما دفعته (- كاش خرج من جيبك)',
    
    // Quick Input Modes
    tabDebt: 'معاملة شخص / دين',
    tabDirect: 'مصاريف وعوائد نقدية',
    quickInputTitle: 'إدخال ذكي سريع',
    quickInputSubtitle: 'تسجيل دين مع شخص أو مصاريف وعوائد مرتبطة برصيدك مباشرة',
    contactName: 'اسم المعرف (@username)',
    contactPlaceholder: '@username',
    sourceOrPlace: 'الجهة / المكان / الوصف',
    sourcePlaceholder: 'مثال: السوبرماركت، الراتب، مطعم، أرباح...',
    signedAmount: 'المبلغ المحدد',
    theyGaveYou: 'هو أعطاك (+ كاش دخل محفظتك)',
    youPaidThem: 'أنت دفعته له (- كاش خرج من محفظتك)',
    incomePlus: 'عوائد / إيراد (+ كاش دخل رصيدك)',
    expenseMinus: 'مصاريف مباشرة (- كاش خرج من رصيدك)',
    directNoticeIncome: 'هذه العوائد تزيد رصيد الكاش المتوفر لديك مباشرة.',
    directNoticeExpense: 'هذه المصاريف تخصم من رصيد الكاش المتوفر لديك مباشرة.',
    smartInterpretation: 'التفسير الذكي للحركة',
    currentNet: 'الصافي الحالي مع الشخص:',
    afterEntry: 'الصافي بعد هذه الحركة:',
    walletCashImpact: 'الأثر على رصيدك النقدي:',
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
    receivedPlus: 'المستلم (+)',
    paidMinus: 'المدفوع (-)',
    debtsOwedToYouUndated: 'ديون لك من دون أجل',
    debtsOwedByYouUndated: 'ديون عليك من دون أجل',
    debtsOwedToYouDated: 'الديون لك بأجل',
    debtsOwedByYouDated: 'الديون عليك بأجل',
    expensesUndated: 'مصاريف (من دون أجل)',
    expensesDated: 'مصاريف بأجل',
    incomesUndated: 'عوائد (من دون أجل)',
    incomesDated: 'عوائد بأجل',
    overdueToggle: 'متأخرة عن موعدها',
    confirmExpensePayment: 'تأكيد الدفع',
    confirmIncomeCollection: 'تأكيد الاستلام والقبض',
    dueDateExpenseOptional: 'أجل / مهلة المصروف (اختياري)',
    dueDateIncomeOptional: 'أجل / موعد استلام العائد (اختياري)',
    dueDateDebtOptional: 'أجل / مهلة سداد الدين (اختياري)',
    overdueOnly: 'متأخرة عن وقتها',
    settledFilter: 'مسددة',
    unsettledFilter: 'غير مسددة بعد',
    incomesPill: 'عوائد (+)',
    expensesPill: 'مصاريف (-)',
    debtsPill: 'ديون أشخاص',
    today: 'اليوم',
    yesterday: 'أمس',
    noTransactions: 'لا توجد معاملات مسجلة بعد',
    noTransactionsSub: 'اضغط على زر الإدخال السريع (+) لإضافة أول معاملة نقدية أو دين.',
    copyReceipt: 'نسخ إيصال المعاملة لواتساب',
    receiptCopied: 'تم نسخ الإيصال!',
    deleteTx: 'حذف المعاملة',

    // Delete Confirm Dialog
    deleteConfirmTitle: 'تأكيد حذف المعاملة',
    deleteConfirmMessage: 'هل أنت متأكد من رغبتك في حذف هذه المعاملة؟ لا يؤثر ذلك على الأرصدة أو الكاش.',
    confirmDelete: 'نعم، احذف المعاملة',
    cancel: 'إلغاء',

    // Contacts & Inline Details
    contactsTitle: 'الأشخاص والأرصدة الصافية',
    contactsSubtitle: 'اضغط على أي شخص لرؤية تفاصيل ما أخذه ودفعه بالأسفل',
    settleBtn: 'تسوية الحساب',
    whatsappShare: 'تصدير لواتساب',
    editPersonBtn: 'تعديل',
    transactionsCount: 'معاملات',
    youOwe: 'عليك',
    owesYou: 'لك',
    settledBadge: 'الحساب متسوي',
    inlineWhatHeGave: 'كم أعطاك (أخذت منه):',
    inlineWhatYouPaid: 'كم دفعت له (أخذ منك):',
    inlineNetStatus: 'صافي الحساب معه:',
    inlineRecentActivity: 'سجل العمليات المباشرة معه بالأسفل:',
    hideDetails: 'إخفاء التفاصيل ▲',
    showDetails: 'عرض التفاصيل بالأسفل ▼',
    noContactsFound: 'لا توجد نتائج مطابقة لبحثك',

    // Settle Modal
    settleConfirmTitle: 'تأكيد تسوية الحساب',
    confirmSettleBtn: 'تأكيد التسوية',

    // Logout Modal
    logoutConfirmTitle: 'تأكيد تسجيل الخروج',
    logoutConfirmMessage: 'هل أنت متأكد من رغبتك في تسجيل الخروج من حسابك؟ ستحتاج إلى تسجيل الدخول مجدداً للوصول إلى سجلاتك وبياناتك.',
    confirmLogoutBtn: 'تأكيد تسجيل الخروج',

    // Actions & Feedback
    resetDataConfirm: 'هل تريد مسح وتصفير كافة البيانات والمعاملات ورصيد الكاش؟',
    resetSuccess: 'تم مسح وتصفير كافة البيانات بنجاح (0.00).',
    settleSuccess: 'تمت تسوية الحساب بالكامل! الرصيد أصبح 0.00',
    txDeletedSuccess: 'تم حذف المعاملة من السجل.',
    walletUpdated: 'تم تحديث رصيد الكاش بنجاح.',
    contactUpdated: 'تم تعديل بيانات الشخص بنجاح.',
    accountsList: 'قائمة الحسابات',
  },
  en: {
    appName: 'FairShare',
    tagline: 'Smart Expense, Debt & Settlement Tracker',
    activityLog: 'Activity Feed',
    contactsAndNet: 'Contacts & Balances',
    quickInput: 'Quick Input',
    newContact: 'Add Contact',
    addContact: 'Add Contact',
    friendRequests: 'Friend Requests',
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
    insufficientWalletBalance: 'Insufficient wallet balance to complete this transaction',
    insufficientWalletBalanceDesc: 'You cannot record an expense or loan because your current wallet balance is less than the required amount.',
    offlineWalletBadge: 'Offline',
    onlineWalletBadge: 'Online',
    currentCashTitle: 'Current Cash Balance',
    editWallet: 'Edit Cash',
    saveWallet: 'Save Cash',
    enterWalletAmount: 'Enter current cash available in your pocket/wallet',
    netWorthTitle: 'True Liquid Net Worth',
    netWorthSub: 'Physical cash in hand minus outstanding debts',

    // Smart Multi-Currency Features
    secondaryCurrencyTitle: 'Real Market Rate Equivalent',
    selectSecondaryCurrency: 'Calculate cash in another currency:',
    realRate: 'Real market web rate:',
    refreshRates: 'Sync Live Rates',
    ratesUpdated: 'Live exchange rates synced successfully!',
    ratesOffline: 'Offline mode: using latest saved exchange rates.',
    ratesOutdatedWarning: 'Exchange rates are outdated due to connection loss - please review manually or turn on Wi-Fi or 4G',
    payloadTooLargeError: 'Payload exceeds the maximum allowed transmission size (limit: 5MB)',
    txCurrencyLabel: 'Transaction Currency:',

    overallNetTitle: 'Total Outstanding Net Debts',
    youOweInTotal: 'Total you owe others',
    youAreOwedInTotal: 'Total money you are owed by others',
    allSettled: 'All debts fully balanced (0.00)',
    totalReceived: 'Total Received (+ cash inflow)',
    totalPaid: 'Total Paid (- cash outflow)',

    // Quick Input Modes
    tabDebt: 'Person Debt',
    tabDirect: 'Direct Expenses & Income',
    quickInputTitle: 'Smart Quick Input',
    quickInputSubtitle: 'Record a debt with a person or direct expenses/income connected to your cash balance',
    contactName: 'Username (@username)',
    contactPlaceholder: '@username',
    sourceOrPlace: 'Source / Place / Description',
    sourcePlaceholder: 'e.g. Salary, Grocery store, Coffee shop, Freelance...',
    signedAmount: 'Amount',
    theyGaveYou: 'They gave you (+ cash in wallet)',
    youPaidThem: 'You paid them (- cash out of wallet)',
    incomePlus: 'Income / Inflow (+ cash into wallet)',
    expenseMinus: 'Direct Expense (- cash out of wallet)',
    directNoticeIncome: 'This income directly increases your available cash balance.',
    directNoticeExpense: 'This expense directly decreases your available cash balance.',
    smartInterpretation: 'Smart Interpretation',
    currentNet: 'Current Net with person:',
    afterEntry: 'Projected Net After Entry:',
    walletCashImpact: 'Impact on Cash Balance:',
    category: 'Category',
    customCategoryLabel: 'Write custom category name:',
    customCategoryPlaceholder: 'e.g. Car repair, Gift, Gym subscription...',
    note: 'Note / Description (Optional)',
    notePlaceholder: 'e.g. Dinner share, Uber, Cash refund...',
    recordEntry: 'Record Entry',
    duplicateWarning: 'A transaction with this exact amount was just recorded! Please verify before adding again.',

    // Categories
    catGeneral: 'General',
    catFood: 'Food & Dining',
    catRent: 'Rent & Utilities',
    catGroceries: 'Groceries',
    catTransport: 'Transport & Uber',
    catEntertainment: 'Entertainment',
    catShopping: 'Shopping',
    catTravel: 'Travel',
    catLoan: 'Loan & Repayment',
    catOther: 'Other (Custom)',

    // Unified Feed
    searchPlaceholder: 'Search by contact, note, or category...',
    searchContactsPlaceholder: 'Search persons by name or note...',
    all: 'All',
    receivedPlus: 'Received (+)',
    paidMinus: 'Paid (-)',
    debtsOwedToYouUndated: 'Due to You (Undated)',
    debtsOwedByYouUndated: 'Due by You (Undated)',
    debtsOwedToYouDated: 'Debts Owed to You (Dated)',
    debtsOwedByYouDated: 'Debts Owed by You (Dated)',
    expensesUndated: 'Expenses (Undated)',
    expensesDated: 'Expenses (Dated)',
    incomesUndated: 'Income (Undated)',
    incomesDated: 'Income (Dated)',
    overdueToggle: 'Overdue',
    confirmExpensePayment: 'Confirm Payment',
    confirmIncomeCollection: 'Confirm Collection',
    dueDateExpenseOptional: 'Expense Due Date (Optional)',
    dueDateIncomeOptional: 'Income Expected Date (Optional)',
    dueDateDebtOptional: 'Debt Due Date (Optional)',
    overdueOnly: 'Overdue',
    settledFilter: 'Settled',
    unsettledFilter: 'Unsettled',
    incomesPill: 'Income (+)',
    expensesPill: 'Expenses (-)',
    debtsPill: 'Person Debts',
    today: 'Today',
    yesterday: 'Yesterday',
    noTransactions: 'No transactions found',
    noTransactionsSub: 'Tap Quick Input (+) to record your first transaction.',
    copyReceipt: 'Copy receipt for WhatsApp',
    receiptCopied: 'Receipt copied!',
    deleteTx: 'Delete transaction',

    // Delete Confirm Dialog
    deleteConfirmTitle: 'Confirm Transaction Deletion',
    deleteConfirmMessage: 'Are you sure you want to delete this transaction? This does not alter balances or cash.',
    confirmDelete: 'Yes, Delete',
    cancel: 'Cancel',

    // Contacts & Inline Details
    contactsTitle: 'Contacts & Net Balances',
    contactsSubtitle: 'Click any person to expand their breakdown below',
    settleBtn: 'Settle Up',
    whatsappShare: 'Export WhatsApp',
    editPersonBtn: 'Edit',
    transactionsCount: 'transactions',
    youOwe: 'You owe',
    owesYou: 'Owes you',
    settledBadge: 'Settled',
    inlineWhatHeGave: 'Total received from them:',
    inlineWhatYouPaid: 'Total paid to them:',
    inlineNetStatus: 'Net status:',
    inlineRecentActivity: 'Recent transactions with them below:',
    hideDetails: 'Hide Details ▲',
    showDetails: 'Show Details Below ▼',
    noContactsFound: 'No contacts found matching your search',

    // Settle Modal
    settleConfirmTitle: 'Confirm Settlement',
    confirmSettleBtn: 'Confirm Settlement',

    // Logout Modal
    logoutConfirmTitle: 'Confirm Logout',
    logoutConfirmMessage: 'Are you sure you want to log out of your account? You will need to sign in again to access your records and data.',
    confirmLogoutBtn: 'Log Out',

    // Actions & Feedback
    resetDataConfirm: 'Clear all transactions, contacts, and cash balance to zero?',
    resetSuccess: 'All records and cash balance reset to zero (0.00) successfully.',
    settleSuccess: 'Fully settled up! Balance is now 0.00',
    txDeletedSuccess: 'Transaction deleted from log.',
    walletUpdated: 'Current wallet cash updated.',
    contactUpdated: 'Person details updated successfully.',
    accountsList: 'Accounts List',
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
    'Transport & Uber': 'مواصلات وتوصيل',
    'Entertainment': 'ترفيه وطلعات',
    'Shopping': 'تسوق ومشتريات',
    'Travel': 'سفر ورحلات',
    'Loan & Repayment': 'تسليف وتسديد',
    'Other': 'أخرى (مخصص)',
    'Other (Custom)': 'أخرى (مخصص)',
  };

  const mapToEn: Record<string, string> = {
    'عام': 'General',
    'طعام ومطاعم': 'Food & Dining',
    'إيجار وفواتير': 'Rent & Utilities',
    'بقالة وسوبرماركت': 'Groceries',
    'مواصلات وتوصيل': 'Transport & Uber',
    'ترفيه وطلعات': 'Entertainment',
    'تسوق ومشتريات': 'Shopping',
    'سفر ورحلات': 'Travel',
    'تسليف وتسديد': 'Loan & Repayment',
    'أخرى': 'Other',
    'أخرى (مخصص)': 'Other (Custom)',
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
    'البريد الإلكتروني هذا مسجل مسبقاً، يرجى تسجيل الدخول أو استخدام بريد آخر': 'This email is already registered, please sign in or use another email.',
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
    'رمز التحقق غير صحيح، يرجى التأكد وإعادة المحاولة': 'Invalid verification code, please check and try again.',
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
    'وصلت للحد الأقصى اليومي لطلبات الصداقة (15 طلباً). يرجى المحاولة غداً.': 'Daily friend request limit reached (15 requests). Please try tomorrow.',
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
    if (trimmed.includes('طلب الصداقة غير موجود') || (trimmed.includes('طلب الصداقة') && trimmed.includes('صلاحيته'))) {
      return 'Friend request not found or expired.';
    }
    if (trimmed.includes('للحد الأقصى اليومي لطلبات الصداقة')) {
      return 'Daily friend request limit reached (15 requests). Please try tomorrow.';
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
    if (lower.includes('daily friend request limit reached')) {
      return 'وصلت للحد الأقصى اليومي لطلبات الصداقة (15 طلباً). يرجى المحاولة غداً.';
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
