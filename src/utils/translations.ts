/**
 * FairShare - Bilingual Arabic & English Localization Dictionary
 */

export type Language = 'ar' | 'en';

export const TRANSLATIONS = {
  ar: {
    appName: 'فيرشير FairShare',
    tagline: 'المتتبع الذكي للمصاريف والديون والتسويات',
    activityLog: 'سجل المعاملات',
    contactsAndNet: 'الأشخاص والأرصدة',
    quickInput: 'إدخال سريع',
    newContact: 'إضافة شخص جديد',
    editContact: 'تعديل بيانات الشخص',
    saveContactChanges: 'حفظ التعديلات',
    phone: 'رقم الهاتف (اختياري)',
    chooseColor: 'اختر لون الأفاتار',

    // Financial Cards & Wallet Logic
    activeWalletTitle: 'كاش محفظتك الفعلي (المتاح معك)',
    activeWalletSub: 'مرتبط بحساباتك: إذا استلمت كاش يزيد، وإذا دفعت كاش ينقص',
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
    txCurrencyLabel: 'عملة الحركة:',

    overallNetTitle: 'صافي الديون المعلقة مع الناس',
    youOweInTotal: 'إجمالي ديون عليك مطلوب سدادها',
    youAreOwedInTotal: 'إجمالي أموال لك عند الناس',
    allSettled: 'ذمتك المالية متسوية بالكامل (0.00)',
    totalReceived: 'إجمالي ما استلمته (+ كاش دخل جيبك)',
    totalPaid: 'إجمالي ما دفعته (- كاش خرج من جيبك)',
    
    // Quick Input
    quickInputTitle: 'إدخال ذكي سريع',
    quickInputSubtitle: 'تسجيل مبلغ مع إشارة (+ أو -) وتحديد العملة',
    contactName: 'اسم الشخص',
    contactPlaceholder: 'مثال: أحمد، سارة، عمر...',
    signedAmount: 'المبلغ مع الإشارة (+ أو -)',
    theyGaveYou: 'هو أعطاك (+ كاش دخل محفظتك)',
    youPaidThem: 'أنت دفعته له (- كاش خرج من محفظتك)',
    smartInterpretation: 'التفسير الذكي للحركة',
    currentNet: 'الصافي الحالي مع الشخص:',
    afterEntry: 'الصافي بعد هذه الحركة:',
    category: 'التصنيف',
    customCategoryLabel: 'اكتب اسم التصنيف المخصص:',
    customCategoryPlaceholder: 'مثال: صيانة سيارة، هدية، اشتراك نادي...',
    note: 'ملاحظة / وصف (اختياري)',
    notePlaceholder: 'مثال: حساب العشاء، تاكسي المطار، دفعة كاش...',
    recordEntry: 'تسجيل المعاملة',
    duplicateWarning: 'تم تسجيل نفس المعاملة لهذا الشخص منذ قليل! يرجى التأكد قبل التكرار.',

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
    searchPlaceholder: 'ابحث بالاسم أو الملاحظة أو المبلغ...',
    searchContactsPlaceholder: 'ابحث عن أي شخص بالاسم أو الملاحظة...',
    all: 'الكل',
    receivedPlus: 'المستلم (+)',
    paidMinus: 'المدفوع (-)',
    today: 'اليوم',
    yesterday: 'أمس',
    noTransactions: 'لا توجد معاملات مسجلة بعد',
    noTransactionsSub: 'اضغط على زر الإدخال السريع (+) لإضافة أول معاملة موقعة.',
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

    // Actions & Feedback
    resetDataConfirm: 'هل تريد إعادة تعيين البيانات لتجربة سيناريو أحمد (+10, -5, +500, -444)؟',
    resetSuccess: 'تمت إعادة تعيين البيانات إلى سيناريو أحمد (الصافي = 61+)',
    settleSuccess: 'تمت تسوية الحساب بالكامل! الرصيد أصبح 0.00',
    txDeletedSuccess: 'تم حذف المعاملة من السجل.',
    walletUpdated: 'تم تحديث رصيد الكاش بنجاح.',
    contactUpdated: 'تم تعديل بيانات الشخص بنجاح.',
  },
  en: {
    appName: 'FairShare',
    tagline: 'Smart Expense, Debt & Settlement Tracker',
    activityLog: 'Activity Feed',
    contactsAndNet: 'Contacts & Balances',
    quickInput: 'Quick Input',
    newContact: 'Add Person',
    editContact: 'Edit Person Details',
    saveContactChanges: 'Save Changes',
    phone: 'Phone Number (Optional)',
    chooseColor: 'Choose Avatar Color',

    // Financial Cards & Wallet Logic
    activeWalletTitle: 'Current Active Cash in Wallet',
    activeWalletSub: 'Connected: receiving cash increases it, paying cash decreases it',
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
    txCurrencyLabel: 'Transaction Currency:',

    overallNetTitle: 'Total Outstanding Net Debts',
    youOweInTotal: 'Total you owe others',
    youAreOwedInTotal: 'Total money you are owed by others',
    allSettled: 'All debts fully balanced (0.00)',
    totalReceived: 'Total Received (+ cash inflow)',
    totalPaid: 'Total Paid (- cash outflow)',

    // Quick Input
    quickInputTitle: 'Smart Quick Input',
    quickInputSubtitle: 'Enter signed (+/-) amount and pick transaction currency',
    contactName: 'Person Name',
    contactPlaceholder: 'e.g. Ahmad, Sara, Omar...',
    signedAmount: 'Signed Amount (+ or -)',
    theyGaveYou: 'They gave you (+ cash in wallet)',
    youPaidThem: 'You paid them (- cash out of wallet)',
    smartInterpretation: 'Smart Interpretation',
    currentNet: 'Current Net with person:',
    afterEntry: 'Projected Net After Entry:',
    category: 'Category',
    customCategoryLabel: 'Write custom category name:',
    customCategoryPlaceholder: 'e.g. Car repair, Gift, Gym subscription...',
    note: 'Note / Description (Optional)',
    notePlaceholder: 'e.g. Dinner share, Uber, Cash refund...',
    recordEntry: 'Record Entry',
    duplicateWarning: 'A transaction with this exact amount and contact was just recorded! Please verify before adding again.',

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
    searchPlaceholder: 'Search by contact, note, or amount...',
    searchContactsPlaceholder: 'Search persons by name or note...',
    all: 'All',
    receivedPlus: 'Received (+)',
    paidMinus: 'Paid (-)',
    today: 'Today',
    yesterday: 'Yesterday',
    noTransactions: 'No transactions found',
    noTransactionsSub: 'Tap Quick Input (+) to record your first signed transaction.',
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

    // Actions & Feedback
    resetDataConfirm: 'Reset data to re-test Ahmad scenario (+10, -5, +500, -444)?',
    resetSuccess: 'Reset to Ahmad scenario (Net = +$61.00)',
    settleSuccess: 'Fully settled up! Balance is now 0.00',
    txDeletedSuccess: 'Transaction deleted from log.',
    walletUpdated: 'Current wallet cash updated.',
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
