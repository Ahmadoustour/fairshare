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
      if (!IGNORED_DIRS.has(entry.name) && !relPath.startsWith('server-data/')) {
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
  '.github/workflows/ci.yml': 'سير عمل GitHub Actions للتحقق المزدوج والتكامل المستمر (بناء، فحص نمطي، اختبارات Jest التجريبية الموحدة، الفحوصات الحية الموحدة، واختبارات المتصفح Playwright E2E الموحدة).',
  'README.md': 'الملف التعريفي الرئيسي للمستودع على GitHub متضمناً شارات الاختبارات ودليل التشغيل الموحد.',
  'ai-rules.json': 'دستور قواعد ومعايير الأمان الشاملة، المنطق المالي، المصفوفات المتناظرة الأربعة، كافة الحدود اليومية ومعدلات التقييد، وتذاكر الجلسة اللحظية والحد الأدنى 0.05 لجميع العملات الـ 12.',
  'AGENTS.md': 'ملف تعليمات إلزامي صارم لجميع أنظمة الذكاء الاصطناعي والمطورين يحظر إنشاء أي ملف اختبار خارج الملفات الثلاثة المعتمدة فقط (experimental.test.ts, live-tests.mjs, playwright-e2e.mjs).',
  'AI_MANDATORY_INVARIANTS.md': 'دستور المعايير الإلزامية لأنظمة الذكاء الاصطناعي لمنع عودة حجب الحسابات المحذوفة، وضمان الحد الأدنى 0.05 لجميع العملات الـ 12، وحظر التخفيض دون المسدد وعزل التسوية، وحصر الاختبارات في 3 ملفات فقط.',
  'project-map.json': 'خريطة هيكل ومسارات ملفات المشروع مع وصف سياقي دقيق لوظيفة كل ملف باللغة العربية.',
  'scripts/sync-project-map.js': 'سكريبت مزامنة وتحديث خريطة المشروع project-map.json دورياً مع فحص الملفات المضافة والمحذوفة بدقة.',
  'scripts/live-tests.mjs': 'الملف الوحيد المسموح به للاختبارات الحية المباشرة عبر HTTP على الخادم الفعلي.',
  'scripts/playwright-e2e.mjs': 'الملف الوحيد المسموح به لاختبارات المتصفح الحقيقي Chromium عبر Playwright (يجمع كافة حزم E2E بما فيها idempotency و skeleton).',
  'security.rules': 'قواعد الأمان المركزية لحماية السداد وتوكنات التحقق الأمني والحدود اليومية ومعدلات التقييد والسياسات المالية ومستودعات البيانات والحد الأدنى 0.05.',
  'tests/experimental.test.ts': 'الملف الوحيد المسموح به لاختبارات Jest التجريبية والوحدات والتكامل والأمان (يجمع كافة حزم Jest بالكامل).',
  'server.ts': 'خادم Express الرئيسي المدمج الذي يدير المنفذ 3000 ويدمج Vite Dev Middlewares في التطوير وملفات الإنتاج الثابتة.',
  'api/index.ts': 'نقطة توجيه ومعالجة مسارات الخادم Serverless API للتحقق من الجلسات، الحدود اليومية ومعدلات التقييد، حظر السداد الزائد، التسويات متعددة العملات، ومعيار الحد الأدنى 0.05.',
  'api/cloudflare.ts': 'تكامل كامل مع Cloudflare Client API v4 لدعم تخزين Workers KV وتأكيد صحة التوكن ومزامنة قواعد البيانات D1.',
  'api/server-data/users.json': 'مستودع تخزين دائم لحسابات المستخدمين وبيانات تسجيل الدخول وتوثيق البريد على مستوى الخادم.',
  'api/server-data/ledgers.json': 'مستودع تخزين دفاتر المعاملات والديون والعمليات المشتركة بين المستخدمين على الخادم.',
  'api/server-data/pending_registrations.json': 'مستودع مؤقت لتخزين طلبات التسجيل المعلقة ورموز التحقق OTP قبل التفعيل.',
  'api/server-data/retired_emails.json': 'سجل تتبع عناوين البريد الإلكتروني القديمة المستبدلة وفك ارتباطها لإتاحتها للجميع.',
  'api/server-data/friend_requests.json': 'مستودع طلبات الصداقة المتبادلة وحالات القبول والرفض على الخادم.',
  'api/server-data/notifications.json': 'مستودع الإشعارات المتزامنة وسجلات الإشعارات المحذوفة عبر الأجهزة.',
  'server-data/users.json': 'نسخة مطابقة لمخزن بيانات المستخدمين لبيئة الخادم الأساسية المحلية.',
  'server-data/ledgers.json': 'نسخة مطابقة لمخزن بيانات الدفاتر والمعاملات لبيئة الخادم الأساسية المحلية.',
  'server-data/pending_registrations.json': 'نسخة مطابقة لمخزن التسجيلات المعلقة لبيئة الخادم الأساسية المحلية.',
  'server-data/retired_emails.json': 'نسخة مطابقة لسجل الإيميلات المحذوفة والمستبدلة لبيئة الخادم الأساسية المحلية.',
  'server-data/friend_requests.json': 'نسخة محلية لمستودع طلبات الصداقة المتبادلة على الخادم.',
  'server-data/friend_quotas.json': 'مستودع تتبع الحصص اليومية لطلبات الصداقة (15/24س) ومحاولات الفحص الوهمية على الخادم.',
  'server-data/notifications.json': 'نسخة محلية لمستودع الإشعارات المتزامنة والمحذوفة على الخادم.',
  'server-data/pending_email_verifications.json': 'مستودع مؤقت لطلبات تغيير وتوثيق البريد الإلكتروني المعلقة ورموز OTP الخاصة بها.',
  'server-data/pending_password_resets.json': 'مستودع مؤقت لطلبات استعادة كلمة المرور عبر رمز OTP ومعدلات التقييد.',
  'src/main.tsx': 'نقطة انطلاق تطبيق React وتثبيت المكون الجذري داخل معالج الأخطاء ErrorBoundary.',
  'src/App.tsx': 'المكون الجذري الذي يدير الحالة العامة للتطبيق، التنقل بين التبويبات، المصادقة، المزامنة الأونلاين والمحلية.',
  'src/index.css': 'ملف التنسيقات العامة المعتمد على Tailwind CSS ومتغيرات الوضع المظلم وتخصيص شريط التمرير.',
  'src/types/index.ts': 'تعريف جميع واجهات وأنماط TypeScript مثل المعاملات، جهات الاتصال، العملات الـ 12 المعتمدة، والحسابات.',
  'src/components/Header.tsx': 'شريط الرأس العلوي لعرض إجمالي الرصيد، العملة، جرس الإشعارات، زر القفل السريع، والتبديل بين الحسابات.',
  'src/components/BottomTabBar.tsx': 'شريط التنقل السفلي للتنقل بين شاشات الأشخاص، السجل، والمصاريف والعمليات السريعة.',
  'src/components/ContactCardList.tsx': 'عرض قائمة جهات الاتصال والأصدقاء مع ملخص الأرصدة المستحقة وإمكانية البحث والفلترة والانتقال للأرشيف.',
  'src/components/QuickInputModal.tsx': 'نافذة الإدخال الذكي السريع لتسجيل المصاريف والديون عبر النصوص المتقدمة والإشارات (+/-) وتحديد أسعار الصرف.',
  'src/components/UnifiedExpensesAndGroups.tsx': 'واجهة شاملة لعرض وإدارة سجل المعاملات والمصاريف المجمعة وتفاصيل الديون المشتركة والفلاتر الثلاثية.',
  'src/components/AddContactModal.tsx': 'نافذة منبثقة لإضافة جهة اتصال محلية أو صديق جديد مع اختيار اللون والهاتف ومنع إضافة الذات.',
  'src/components/EditContactModal.tsx': 'نافذة منبثقة لتعديل بيانات جهة اتصال مسجلة وتحديث اسمها أو بيانات التواصل وصورتها الرمزية.',
  'src/components/DeleteConfirmModal.tsx': 'نافذة تأكيد حذف جهة اتصال أو معاملة لضمان عدم الحذف العرضي للبيانات المالية.',
  'src/components/SettleConfirmModal.tsx': 'نافذة لتأكيد تسوية الديون بالكامل أو جزئياً مع التحويل التلقائي بين العملات والحظر الصارم لتجاوز سقف الدين المتبقي والحد الأدنى 0.05.',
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
  'src/components/DebtReductionModal.tsx': 'نافذة إسقاط أو تخفيض الدين بشكل مباشر من الدائن أو تقديم طلب معلق من المدين مع حظر النزول دون المسدد.',
  'src/components/NegotiateDebtModal.tsx': 'نافذة اقتراح ومفاوضة تعديل مبلغ الدين وتطبيق الحد الأقصى للجولات اليومية والتحقق من كفاية المحفظة.',
  'src/components/ArchiveView.tsx': 'واجهة غرفة الأرشيف لعرض واسترجاع جهات الاتصال والمعاملات ذات الرصيد الصفري وحمايتها من الحذف.',
  'src/components/NotificationCenterModal.tsx': 'نافذة مركز الإشعارات الشامل لعرض تنبيهات حلول الآجال، طلبات التمديد والتفاوض، والأحداث الأمنية.',
  'src/components/FriendRequestsModal.tsx': 'نافذة إدارة طلبات الصداقة المقتصرة حصراً على الطلبات الواردة وإرسال طلب جديد مع الاستئصال الكامل لتبويب الصادرة.',
  'src/hooks/usePWAInstall.ts': 'خطاف مخصص للتعامل مع حدث BeforeInstallPrompt وإدارة حالة تثبيت تطبيق PWA.',
  'src/services/apiService.ts': 'عميل شبكي للاتصال بمسارات الخادم API ومعالجة التوثيق، المزامنة، وجلب وتحديث البيانات بدقة وأمان.',
  'src/services/storageService.ts': 'خدمة التخزين المحلي عبر LocalStorage لحفظ إعدادات الجلسة والذاكرة المؤقتة في وضع الأونلاين ومعالجة امتلاء السعة.',
  'src/services/notificationService.ts': 'خدمة إدارة الإشعارات المحلية والتنبيهات الدورية لمهل الديون والأحداث الأمنية والمالية.',
  'src/utils/authValidation.ts': 'دوال مشتركة للتحقق من صيغ البريد الإلكتروني وأسماء المستخدمين وقوة كلمات المرور وحظر البريد المؤقت.',
  'src/utils/avatarColors.ts': 'لوحة ألوان الصور الرمزية الموحدة وإدارة تمييز جهات الاتصال والأصدقاء.',
  'src/utils/currencyRates.ts': 'أدوات تحويل العملات وحساب أسعار الصرف بين العملات الـ 12 المعتمدة في التطبيق وتنسيق العملات الصفرية والعشرية بدقة.',
  'src/utils/debtMatching.ts': 'محرك مطابقة الديون، احتساب المقاييس والأرصدة، فحص كافة الحدود اليومية ومطابقتها مع الخادم، وإجمالي السداد متعدد العملات.',
  'src/utils/searchUtils.ts': 'أدوات البحث الدقيق وتطبيع النصوص العربية والأرقام الهندية وفصل حدود الكلمات.',
  'src/utils/smartParser.ts': 'خوارزمية التحليل الذكي للنصوص واستخراج المبالغ وتوليد روابط ورسائل WhatsApp لكل معاملة مفردة.',
  'src/utils/translations.ts': 'قاموس الترجمة وتدويل التطبيق لدعم اللغتين العربية والإنجليزية ورسائل الخادم بدقة تامة.',
  'src/utils/canonicalEmail.ts': 'دوال مساعدة لتوحيد وتدقيق صيغ البريد الإلكتروني وفق معايير Canonical Gmail لمنع الازدواجية.',
  'src/utils/biometrics.ts': 'أدوات التحقق الحيوي عبر WebAuthn للبصمة والتعرف على الوجه مع دعم التراجع التلقائي.',
  'src/utils/cooldown.ts': 'إدارة أوقات الانتظار ومنع تكرار طلبات إرسال رموز OTP ومكافحة الإغراق والتخمين.',
  'src/utils/timing.ts': 'أدوات debounce وthrottle وحارس أحدث طلب (AbortController + عداد تسلسل) لتحسين الأداء ومنع سباقات الاستجابات.',
  'src/utils/dateUtils.ts': 'دوال معالجة وتثبيت التواريخ المحلية عند وقت الظهيرة لمنع انزياح اليوم في توقيت UTC.',
  'src/utils/safeString.ts': 'دوال مساعدة لتنظيف ومعالجة النصوص وتفادي ثغرات الحقن XSS وأحرف التحكم الاتجاهي RTL.',
  'public/icon.svg': 'الأيقونة المتجهة الأساسية لشعار التطبيق.',
  'public/apple-touch-icon.png': 'أيقونة التطبيق المخصصة لأجهزة Apple iOS عند الإضافة للشاشة الرئيسية.',
  'public/pwa-192x192.png': 'أيقونة PWA بدقة 192x192 للشاشات القياسية للهواتف الذكية.',
  'public/pwa-512x512.png': 'أيقونة PWA عالية الدقة 512x512 للشاشات الكبيرة ونوافذ التثبيت.',
  'public/pwa-maskable-512x512.png': 'أيقونة PWA القابلة للتكيف والتشكيل (Maskable) لتناسب أيقونات أندرويد الدائرية والمربعة.',
  'LIVE_BOT_TESTS_GUIDE.md': 'الدليل المرجعي الشامل لبروتوكول فحوصات البوت المالي وتوثيق الفحوصات الـ 2686 فحصاً حياً ومباشراً عبر مصفوفة الطرق الـ 4.'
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
