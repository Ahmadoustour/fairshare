import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '20mb' }));

// Ensure server data directory exists for persistent server-side storage
const DATA_DIR = path.join(__dirname, 'server-data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const USERS_FILE = path.join(DATA_DIR, 'users.json');
const LEDGERS_FILE = path.join(DATA_DIR, 'ledgers.json');

interface ServerUser {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  createdAt: string;
}

interface ServerLedgerEntry {
  contacts: any[];
  transactions: any[];
  walletCash: number;
  updatedAt: string;
}

function getUsers(): ServerUser[] {
  try {
    if (!fs.existsSync(USERS_FILE)) return [];
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
  } catch {
    return [];
  }
}

function saveUsers(users: ServerUser[]) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf-8');
}

function getLedgers(): Record<string, ServerLedgerEntry> {
  try {
    if (!fs.existsSync(LEDGERS_FILE)) return {};
    return JSON.parse(fs.readFileSync(LEDGERS_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveLedgers(ledgers: Record<string, ServerLedgerEntry>) {
  fs.writeFileSync(LEDGERS_FILE, JSON.stringify(ledgers, null, 2), 'utf-8');
}

// 1. REGISTER ROUTE
app.post('/api/auth/register', (req, res) => {
  try {
    const { username, email, password, name, phone, age, avatarColor } = req.body;

    if (!username || !email || !password || !name) {
      return res.status(400).json({
        success: false,
        error: 'جميع الحقول الأساسية مطلوبة (اسم المستخدم، البريد، كلمة المرور، والاسم)',
      });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    const cleanEmail = String(email).trim().toLowerCase();

    const users = getUsers();

    // STRICT CHECK: Cannot create a new account with an existing username or email!
    const existingUser = users.find(
      (u) =>
        u.username.toLowerCase() === cleanUsername ||
        u.email.toLowerCase() === cleanEmail
    );

    if (existingUser) {
      if (existingUser.username.toLowerCase() === cleanUsername) {
        return res.status(409).json({
          success: false,
          error: 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم آخر',
        });
      }
      return res.status(409).json({
        success: false,
        error: 'البريد الإلكتروني هذا مسجل مسبقاً في السيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر',
      });
    }

    const newUser: ServerUser = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      username: String(username).trim(),
      email: cleanEmail,
      passwordHash: String(password).trim(), // In production use bcrypt
      name: String(name).trim(),
      phone: phone ? String(phone).trim() : undefined,
      age: age ? parseInt(String(age), 10) : undefined,
      avatarColor: avatarColor || 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
    };

    users.push(newUser);
    saveUsers(users);

    const safeUser = { ...newUser };
    delete (safeUser as any).passwordHash;

    return res.status(201).json({
      success: true,
      user: safeUser,
      token: `tok_${newUser.id}_${Date.now()}`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// 2. LOGIN ROUTE
app.post('/api/auth/login', (req, res) => {
  try {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        error: 'يرجى إدخال اسم المستخدم أو البريد الإلكتروني وكلمة المرور',
      });
    }

    const cleanId = String(identifier).trim().toLowerCase();
    const cleanPass = String(password).trim();

    const users = getUsers();
    const user = users.find(
      (u) =>
        (u.username.toLowerCase() === cleanId || u.email.toLowerCase() === cleanId) &&
        u.passwordHash === cleanPass
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'اسم المستخدم أو البريد الإلكتروني أو كلمة المرور غير صحيحة',
      });
    }

    const safeUser = { ...user };
    delete (safeUser as any).passwordHash;

    return res.json({
      success: true,
      user: safeUser,
      token: `tok_${user.id}_${Date.now()}`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في السيرفر' });
  }
});

// 3. BACKUP / SYNC TO SERVER
// Explicit requirement: Transactions & Contacts are synced to the server to prevent loss.
// Security lock (PIN / Pattern) is NEVER transferred or stored here!
app.post('/api/sync/backup', (req, res) => {
  try {
    const { userId, accountId, mode, contacts, transactions, walletCash } = req.body;

    if (!userId || !accountId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم ومعرف الحساب مطلوبان' });
    }

    const ledgerKey = `${userId}_${accountId}_${mode || 'OFFLINE'}`;
    const ledgers = getLedgers();

    ledgers[ledgerKey] = {
      contacts: Array.isArray(contacts) ? contacts : [],
      transactions: Array.isArray(transactions) ? transactions : [],
      walletCash: typeof walletCash === 'number' ? walletCash : 0,
      updatedAt: new Date().toISOString(),
    };

    saveLedgers(ledgers);

    return res.json({
      success: true,
      message: 'تمت مزامنة المعاملات وجهات الاتصال مع السيرفر بنجاح لحمايتها من الضياع',
      updatedAt: ledgers[ledgerKey].updatedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في المزامنة' });
  }
});

// 4. RESTORE / PULL FROM SERVER
app.post('/api/sync/restore', (req, res) => {
  try {
    const { userId, accountId, mode } = req.body;

    if (!userId || !accountId) {
      return res.status(400).json({ success: false, error: 'معرف المستخدم ومعرف الحساب مطلوبان' });
    }

    const ledgerKey = `${userId}_${accountId}_${mode || 'OFFLINE'}`;
    const ledgers = getLedgers();
    const entry = ledgers[ledgerKey];

    if (!entry) {
      return res.json({
        success: true,
        hasData: false,
        contacts: [],
        transactions: [],
        walletCash: 0,
      });
    }

    return res.json({
      success: true,
      hasData: true,
      contacts: entry.contacts || [],
      transactions: entry.transactions || [],
      walletCash: entry.walletCash || 0,
      updatedAt: entry.updatedAt,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'خطأ في استرجاع البيانات' });
  }
});

// Server Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', serverTime: new Date().toISOString() });
});

// Mount Vite or serve static assets
async function startServer() {
  const isDev = process.env.NODE_ENV !== 'production';

  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`FairShare Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
