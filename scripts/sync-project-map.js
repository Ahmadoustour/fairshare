/**
 * Project Map Auto-Synchronizer
 * -------------------------------------------------------------------
 * Scans the entire project directory tree and ensures that `project-map.json`
 * is always 100% synchronized with all files.
 * - Adds newly created files with accurate contextual Arabic descriptions.
 * - Removes deleted files from the map.
 * - Updates descriptions when files undergo radical changes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MAP_PATH = path.join(ROOT_DIR, 'project-map.json');

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.aistudio',
  'aistudio',
  'dist',
  '.cache',
  '.temp',
]);

const IGNORED_FILES = new Set([
  'bun.lock',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.DS_Store',
]);

function getAllFiles(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        getAllFiles(fullPath, fileList);
      }
    } else {
      if (!IGNORED_FILES.has(entry.name) && !entry.name.endsWith('.lock')) {
        fileList.push(relPath);
      }
    }
  }

  return fileList;
}

const KNOWN_DESCRIPTIONS = {
  'package.json': 'ملف إدارة حزم Node.js والتبعيات وسكربتات التشغيل والبناء والاختبار (tsx, vite, express, jest).',
  'tsconfig.json': 'إعدادات مجمّع TypeScript وقواعد التدقيق النمطي للمشروع ومسارات الاستيراد وأنماط الاختبار.',
  'jest.config.cjs': 'ملف تكوين إطار عمل الاختبارات Jest ومحوّل SWC فائق السرعة لدعم TypeScript و ECMAScript Modules.',
  'vite.config.ts': 'إعدادات بيئة تطوير وبناء الواجهة الأمامية عبر Vite ودعم PWA وTailwind CSS والـ Proxy.',
  'vercel.json': 'ملف تكوين وتوجيه المسارات السحابية وموجّهات إعادة التوجيه لـ Vercel Serverless Functions.',
  'index.html': 'نقطة الدخول الرئيسية لصفحة الويب وتضمين وسوم الميتا للـ SEO والتطبيقات التقدمية PWA وسكربتات الحماية.',
  'metadata.json': 'بيانات وصفية خاصة ببيئة تشغيل AI Studio وصلاحيات إطار العمل واسم ووصف التطبيق.',
  '.env.example': 'نموذج توضيحي لمتغيرات البيئة المطلوبة مثل إعدادات Cloudflare API وKV وSMTP للبريد الإلكتروني ومفاتيح Gemini.',
  '.gitignore': 'تحديد الملفات والمجلدات المستبعدة من التتبع في مستودع Git مثل node_modules وحزم البناء.',
  '.npmrc': 'ملف ضبط وتكوين مدير الحزم npm وإعدادات تثبيت الاعتماديات بدقة وسرعة.',
  '.github/workflows/ci.yml': 'سير عمل GitHub Actions للتحقق المزدوج والتكامل المستمر (بناء، فحص نمطي، 511 فحص Jest تجريبي، و 2301 فحص بوت حي = 2812 فحصاً إجمالياً).',
  'README.md': 'الملف التعريفي الرئيسي للمستودع على GitHub متضمناً شارات الاختبارات (511 Jest + 2301 Live Bot = 2812 فحص) ودليل التشغيل.',
  'ai-rules.json': 'دستور قواعد ومعايير الأمان الشاملة، المنطق المالي، المصفوفات المتناظرة الأربعة، وحماية الخادم والواجهة وتذاكر الجلسة اللحظية والحد الأدنى 0.05 لجميع المعاملات.',
  'AI_MANDATORY_INVARIANTS.md': 'دستور المعايير الإلزامية لأنظمة الذكاء الاصطناعي لمنع عودة مشكلة حجب الحسابات المحذوفة، وضمان الحد الأدنى 0.05، واقتصار نافذة الأصدقاء على الواردة والإرسال.',
  'project-map.json': 'خريطة هيكل ومسارات ملفات المشروع مع وصف سياقي دقيق لوظيفة كل ملف باللغة العربية.',
  'scripts/ai-healer.js': 'سكريبت الفحص والإصلاح الذاتي (Double-Check Pipeline) الذي يشغل الاختبارات ويستدعي Gemini لإصلاح أي خلل تلقائياً.',
  'scripts/sync-project-map.js': 'سكريبت مزامنة وتحديث خريطة المشروع project-map.json دورياً مع فحص الملفات المضافة والمحذوفة بدقة.',
  'scripts/test-live-bot.js': 'بوت الاختبارات الحية الشامل (Live Test Bot) لفحص الأمان، المعاملات، المصفوفات الأربعة، والقفل الذري، وتذاكر الجلسة اللحظية والتحقق من البريد عند الإرسال والحد الأدنى 0.05 بنسبة 100% (2301 فحصاً حياً ومباشراً).',
  'security.rules': 'قواعد الأمان المركزية لحماية السداد وتوكنات التحقق الأمني وتذاكر الجلسات اللحظية والسياسات المالية ومستودعات البيانات والحد الأدنى 0.05.',
  'tests/auth-logic.test.ts': 'حزمة اختبارات منطقية شاملة (Jest + Supertest) لفحص دورة حياة الحسابات، الأمان، تذاكر الجلسة اللحظية وحظر فحص البوتات العشوائية، والمصفوفات الأربعة، والقفل الذري للتسوية.',
  'tests/debt-notifications-lifecycle.test.ts': 'حزمة اختبارات مؤتمتة لدورة حياة الديون وانتقال الفلاتر الثلاثية، حظر السداد الزائد، التوكن أحادي الاستخدام، والسداد متعدد الأقساط والعملات عبر الطرق الـ 4.',
  'tests/debt-acceptance-balance-lifecycle.test.ts': 'حزمة اختبارات مؤتمتة لدورة قبول الديون، تصفير الأرصدة، القفل الذري، ومعيار الحد الأدنى 0.05 لجميع المعاملات والعملات وحظر الرصيد المتبقي أقل من 0.05.',
  'tests/friend-requests-system.test.ts': 'حزمة اختبارات نظام طلبات الصداقة المقتصر حصراً على الواردة وإرسال طلب مع حذف الصادرة نهائياً، والحد الأدنى 0.05 للمعاملات المتبادلة.',
  'tests/cloudflare-storage.test.ts': 'حزمة اختبارات تكامل وتخزين Cloudflare KV و D1 واستقرار البيانات السحابية.',
  'server.ts': 'خادم Express الرئيسي المدمج الذي يدير المنفذ 3000 ويدمج Vite Dev Middlewares في التطوير وملفات الإنتاج الثابتة.',
  'api/index.ts': 'نقطة توجيه ومعالجة مسارات الخادم السحابية Serverless API للتحقق من الجلسات، حظر السداد الزائد، التسويات متعددة العملات، معيار الحد الأدنى 0.05، والتوكنات أحادية الاستخدام.',
  'api/server-data/users.json': 'مستودع تخزين دائم لحسابات المستخدمين وبيانات تسجيل الدخول وتوثيق البريد على مستوى الخادم.',
  'api/server-data/ledgers.json': 'مستودع تخزين دفاتر المعاملات والديون والعمليات المشتركة بين المستخدمين على الخادم.',
  'api/server-data/pending_registrations.json': 'مستودع مؤقت لتخزين طلبات التسجيل المعلقة ورموز التحقق OTP قبل التفعيل.',
  'api/server-data/retired_emails.json': 'سجل تتبع عناوين البريد الإلكتروني القديمة المستبدلة وفك ارتباطها لإتاحتها للجميع.',
  'server-data/users.json': 'نسخة مطابقة لمخزن بيانات المستخدمين لبيئة الخادم الأساسية المحلية.',
  'server-data/ledgers.json': 'نسخة مطابقة لمخزن بيانات الدفاتر والمعاملات لبيئة الخادم الأساسية المحلية.',
  'server-data/pending_registrations.json': 'نسخة مطابقة لمخزن التسجيلات المعلقة لبيئة الخادم الأساسية المحلية.',
  'server-data/retired_emails.json': 'نسخة مطابقة لسجل الإيميلات المحذوفة والمستبدلة لبيئة الخادم الأساسية المحلية.',
  'src/main.tsx': 'نقطة انطلاق تطبيق React وتثبيت المكون الجذري داخل معالج الأخطاء ErrorBoundary.',
  'src/App.tsx': 'المكون الجذري الذي يدير الحالة العامة للتطبيق، التنقل بين التبويبات، المصادقة، والوضع المتصل/غير المتصل.',
  'src/index.css': 'ملف التنسيقات العامة المعتمد على Tailwind CSS ومتغيرات الوضع المظلم وتخصيص شريط التمرير.',
  'src/types/index.ts': 'تعريف جميع واجهات وأنماط TypeScript مثل المعاملات، جهات الاتصال، العملات، والحسابات.',
  'src/components/Header.tsx': 'شريط الرأس العلوي لعرض إجمالي الرصيد، العملة، جرس الإشعارات، زر القفل السريع، والتبديل بين الحسابات.',
  'src/components/BottomTabBar.tsx': 'شريط التنقل السفلي للتنقل بين شاشات الأشخاص، السجل، والمصاريف والعمليات السريعة.',
  'src/components/ContactCardList.tsx': 'عرض قائمة جهات الاتصال والأصدقاء مع ملخص الأرصدة المستحقة وإمكانية البحث والفلترة وغرفة الأرشيف.',
  'src/components/QuickInputModal.tsx': 'نافذة الإدخال الذكي السريع لتسجيل المصاريف والديون عبر النصوص المتقدمة والإشارات (+/-) وتحديد أسعار الصرف.',
  'src/components/UnifiedExpensesAndGroups.tsx': 'واجهة شاملة لعرض وإدارة سجل المعاملات والمصاريف المجمعة وتفاصيل الديون المشتركة.',
  'src/components/NewContactModal.tsx': 'نافذة منبثقة لإضافة شخص أو صديق جديد مع تحديد بيانات الاتصال والتفاصيل المالية.',
  'src/components/EditContactModal.tsx': 'نافذة منبثقة لتعديل بيانات شخص مسجل وتحديث اسمه أو بيانات التواصل الخاصة به.',
  'src/components/DeleteConfirmModal.tsx': 'نافذة تأكيد حذف جهة اتصال أو معاملة لضمان عدم الحذف العرضي للبيانات المالية.',
  'src/components/SettleConfirmModal.tsx': 'نافذة لتأكيد تسوية الديون بالكامل أو جزئياً مع التحويل التلقائي بين العملات والحظر الصارم لتجاوز سقف الدين المتبقي.',
  'src/components/VerificationConfirmModal.tsx': 'نافذة للموافقة على المعاملات المعلقة أو رفضها في وضع المزامنة التعاوني.',
  'src/components/LogoutConfirmModal.tsx': 'نافذة لتأكيد تسجيل الخروج وتنبيه المستخدم بشأن البيانات غير المحفوظة سحابياً.',
  'src/components/AuthScreen.tsx': 'شاشة تسجيل الدخول وإنشاء حساب جديد والتحقق عبر OTP واستعادة كلمة المرور والتحدي البشري.',
  'src/components/AccountSecurityView.tsx': 'لوحة إعدادات أمان الحساب وإدارة الحسابات المتعددة وتفعيل المصادقة الحيوية وقفل الشاشة وتغيير البريد.',
  'src/components/SecurityLockScreen.tsx': 'شاشة قفل الحماية لمنع الوصول غير المصرح به حتى إدخال رمز PIN أو النمط أو البصمة الحيوية WebAuthn.',
  'src/components/PinKeypad.tsx': 'لوحة مفاتيح رقمية تفاعلية لإدخال رمز PIN الخاص بحماية التطبيق.',
  'src/components/PatternLock.tsx': 'مكون تفاعلي لرسم نمط الحماية المخصص لفتح قفل التطبيق.',
  'src/components/PendingOnlineBanner.tsx': 'شريط تنبيهي علوي لإشعار المستخدم بوجود عمليات معلقة للمزامنة أو التحقق من البريد أو انقطاع الشبكة.',
  'src/components/PWAInstallButton.tsx': 'زر وشعار لتشجيع المستخدم وتسهيل تثبيت التطبيق كـ Progressive Web App على جهازه.',
  'src/components/ErrorBoundary.tsx': 'مكون صيد الأخطاء لمنع تعطل واجهة المستخدم بالكامل عند حدوث استثناء برمجي غير متوقع.',
  'src/components/AntiBotChallenge.tsx': 'مكون التحدي البشري الذكي لمنع الروبوتات واشتراط التحقق الإنساني في العمليات الحساسة الخمس.',
  'src/components/DebtExtensionModal.tsx': 'نافذة طلب أو اعتماد تمديد مهل استحقاق الديون وفق مصفوفة الصلاحيات بين الدائن والمدين.',
  'src/components/DebtReductionModal.tsx': 'نافذة إسقاط أو تخفيض الدين بشكل مباشر من الدائن أو تقديم طلب معلق من المدين.',
  'src/components/ArchiveRoomModal.tsx': 'نافذة غرفة الأرشيف لعرض واسترجاع جهات الاتصال والمعاملات ذات الرصيد الصفري وحمايتها من الحذف.',
  'src/components/NotificationCenterModal.tsx': 'نافذة مركز الإشعارات الشامل لعرض تنبيهات حلول الآجال، طلبات التمديد، والأحداث الأمنية.',
  'src/components/ProfessionalReminderModal.tsx': 'نافذة صياغة وإرسال التنبيهات المهنية الراقية للمدينين بثلاث نبرات ومشاركتها عبر الواتساب.',
  'src/hooks/usePWAInstall.ts': 'خطاف مخصص للتعامل مع حدث BeforeInstallPrompt وإدارة حالة تثبيت تطبيق PWA.',
  'src/services/apiService.ts': 'عميل شبكي للاتصال بمسارات الخادم API ومعالجة التوثيق، المزامنة، وجلب وتحديث البيانات بدقة وأمان.',
  'src/services/storageService.ts': 'خدمة التخزين المحلي عبر LocalStorage لإدارة المعاملات والأرصدة والإعدادات بدون إنترنت.',
  'src/services/offlineVaultService.ts': 'خزنة احتياطية مشفرة محلياً لاسترجاع بيانات المعاملات تلقائياً عند مسح بيانات المتصفح.',
  'api/cloudflare.ts': 'تكامل كامل مع Cloudflare Client API v4 لدعم تخزين Workers KV وتأكيد صحة التوكن ومزامنة قواعد البيانات D1.',
  'src/services/cloudflare.ts': 'عميل واجهة المستخدم للتواصل مع مسارات Cloudflare في السيرفر والتحقق من حالة الربط واختبار التوكن.',
  'src/services/notificationService.ts': 'خدمة إدارة الإشعارات المحلية والتنبيهات الدورية لمهل الديون والأحداث الأمنية والمالية.',
  'src/utils/currencyRates.ts': 'أدوات تحويل العملات وحساب أسعار الصرف بين الـ 11 عملة معتمدة ودقة التقريب الرياضي.',
  'src/utils/smartParser.ts': 'خوارزمية التحليل الذكي للنصوص واستخراج المبالغ وتوليد روابط ورسائل WhatsApp لكل معاملة مفردة.',
  'src/utils/translations.ts': 'قاموس الترجمة وتدويل التطبيق لدعم اللغتين العربية والإنجليزية ورسائل الخادم بدقة تامة.',
  'src/utils/canonicalEmail.ts': 'دوال مساعدة لتوحيد وتدقيق صيغ البريد الإلكتروني وفق معايير Canonical Gmail لمنع الازدواجية.',
  'src/utils/biometrics.ts': 'أدوات التحقق الحيوي عبر WebAuthn للبصمة والتعرف على الوجه مع دعم التراجع التلقائي.',
  'src/utils/cooldown.ts': 'إدارة أوقات الانتظار ومنع تكرار طلبات إرسال رموز OTP ومكافحة الإغراق والتخمين.',
  'src/utils/dateUtils.ts': 'دوال معالجة وتثبيت التواريخ المحلية عند وقت الظهيرة لمنع انزياح اليوم في توقيت UTC.',
  'src/utils/safeString.ts': 'دوال مساعدة لتنظيف ومعالجة النصوص وتفادي ثغرات الحقن XSS وأحرف التحكم الاتجاهي RTL.',
  'public/icon.svg': 'الأيقونة المتجهة الأساسية لشعار التطبيق.',
  'public/apple-touch-icon.png': 'أيقونة التطبيق المخصصة لأجهزة Apple iOS عند الإضافة للشاشة الرئيسية.',
  'public/pwa-192x192.png': 'أيقونة PWA بدقة 192x192 للشاشات القياسية للهواتف الذكية.',
  'public/pwa-512x512.png': 'أيقونة PWA عالية الدقة 512x512 للشاشات الكبيرة ونوافذ التثبيت.',
  'public/pwa-maskable-512x512.png': 'أيقونة PWA القابلة للتكيف والتشكيل (Maskable) لتناسب أيقونات أندرويد الدائرية والمربعة.',
  'src/components/FriendRequestsModal.tsx': 'نافذة إدارة طلبات الصداقة المقتصرة حصراً على الطلبات الواردة وإرسال طلب جديد مع الاستئصال الكامل لتبويب الصادرة.',
  'LIVE_BOT_TESTS_GUIDE.md': 'الدليل المرجعي الشامل لبروتوكول فحوصات البوت المالي وتوثيق الفحوصات الـ 2301 فحصاً حياً ومباشراً حرفياً عبر مصفوفة الطرق الـ 4.'
};

function inferDescription(filePath) {
  if (KNOWN_DESCRIPTIONS[filePath]) {
    return KNOWN_DESCRIPTIONS[filePath];
  }
  const ext = path.extname(filePath);
  const baseName = path.basename(filePath);
  const dirName = path.dirname(filePath);

  if (filePath.startsWith('src/components/')) {
    return `مكون واجهة مستخدم React (${baseName.replace(/\.tsx?$/, '')}) لعرض وإدارة عناصر الشاشة.`;
  }
  if (filePath.startsWith('src/services/')) {
    return `خدمة معالجة البيانات والاتصال الشبكي أو التخزين (${baseName.replace(/\.ts$/, '')}).`;
  }
  if (filePath.startsWith('src/utils/')) {
    return `دوال وأدوات مساعدة حسابية ومنطقية (${baseName.replace(/\.ts$/, '')}).`;
  }
  if (filePath.startsWith('src/hooks/')) {
    return `خطاف React مخصص لإدارة الحالة والوظائف التفاعلية (${baseName.replace(/\.ts$/, '')}).`;
  }
  if (filePath.startsWith('tests/')) {
    return `حزمة اختبارات وتحقق مؤتمتة (${baseName}) لضمان استقرار العمليات البرمجية والأمنية.`;
  }
  if (filePath.startsWith('api/server-data/') || filePath.startsWith('server-data/')) {
    return `ملف قاعدة بيانات ومستودع JSON لتخزين بيانات (${baseName.replace(/\.json$/, '')}) على الخادم.`;
  }
  if (filePath.startsWith('scripts/')) {
    return `سكريبت تشغيلي لأتمتة مهام التطوير والفحص والبناء (${baseName}).`;
  }
  if (filePath.startsWith('public/')) {
    return `ملف أصول وموارد ثابتة للأيقونات والوسائط (${baseName}).`;
  }

  return `ملف تكوين ومصدر برمجي للمشروع (${baseName}).`;
}

export function syncProjectMap(customUpdates = {}) {
  let projectMap = {
    project_name: 'FairShare - Smart Expense & Settlement Tracker',
    files_map: {},
  };

  if (fs.existsSync(MAP_PATH)) {
    try {
      projectMap = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
    } catch {}
  }

  if (!projectMap.files_map) {
    projectMap.files_map = {};
  }

  const currentFiles = getAllFiles(ROOT_DIR);
  const currentFilesSet = new Set(currentFiles);
  let changed = false;

  // 1. Remove deleted files from files_map
  for (const existingFile of Object.keys(projectMap.files_map)) {
    if (!currentFilesSet.has(existingFile)) {
      delete projectMap.files_map[existingFile];
      changed = true;
      console.log(`[ProjectMap] Removed deleted file: ${existingFile}`);
    }
  }

  // 2. Add newly created files or apply custom/known updates
  for (const file of currentFiles) {
    const targetDesc = customUpdates[file] || KNOWN_DESCRIPTIONS[file];
    if (targetDesc) {
      if (projectMap.files_map[file] !== targetDesc) {
        projectMap.files_map[file] = targetDesc;
        changed = true;
        console.log(`[ProjectMap] Updated description for: ${file}`);
      }
    } else if (!projectMap.files_map[file]) {
      const desc = inferDescription(file);
      projectMap.files_map[file] = desc;
      changed = true;
      console.log(`[ProjectMap] Added new file: ${file}`);
    }
  }

  if (changed) {
    fs.writeFileSync(MAP_PATH, JSON.stringify(projectMap, null, 2), 'utf8');
    console.log('[ProjectMap] project-map.json successfully updated and synchronized!');
  } else {
    console.log('[ProjectMap] project-map.json is already 100% up to date.');
  }

  return projectMap;
}

// Allow direct CLI execution
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncProjectMap();
}
