import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export function getActiveFirebaseConfig(): FirebaseWebConfig {
  try {
    const custom = localStorage.getItem('fairshare_firebase_web_config');
    if (custom) {
      const parsed = JSON.parse(custom);
      if (parsed.apiKey && parsed.projectId) {
        return {
          apiKey: String(parsed.apiKey || '').trim(),
          authDomain: String(parsed.authDomain || '').trim(),
          projectId: String(parsed.projectId || '').trim(),
          storageBucket: String(parsed.storageBucket || '').trim(),
          messagingSenderId: String(parsed.messagingSenderId || '').trim(),
          appId: String(parsed.appId || '').trim(),
        };
      }
    }
  } catch {}

  const win = typeof window !== 'undefined' ? (window as any).__FIREBASE_CONFIG__ : null;
  if (win && win.apiKey && win.projectId) {
    return win;
  }

  return {
    apiKey: (import.meta.env.VITE_FIREBASE_API_KEY as string) || (import.meta.env.FIREBASE_API_KEY as string) || '',
    authDomain: (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string) || (import.meta.env.FIREBASE_AUTH_DOMAIN as string) || '',
    projectId: (import.meta.env.VITE_FIREBASE_PROJECT_ID as string) || (import.meta.env.FIREBASE_PROJECT_ID as string) || '',
    storageBucket: (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string) || (import.meta.env.FIREBASE_STORAGE_BUCKET as string) || '',
    messagingSenderId: (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string) || (import.meta.env.FIREBASE_MESSAGING_SENDER_ID as string) || '',
    appId: (import.meta.env.VITE_FIREBASE_APP_ID as string) || (import.meta.env.FIREBASE_APP_ID as string) || '',
  };
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

export function initFirebaseWeb(config?: Partial<FirebaseWebConfig>): boolean {
  try {
    const finalConfig = config ? { ...getActiveFirebaseConfig(), ...config } : getActiveFirebaseConfig();
    if (!finalConfig.apiKey || finalConfig.apiKey === 'YOUR_FIREBASE_API_KEY' || !finalConfig.projectId) {
      return false;
    }
    appInstance = getApps().length > 0 ? getApp() : initializeApp(finalConfig);
    authInstance = getAuth(appInstance);
    dbInstance = getFirestore(appInstance);
    return true;
  } catch (err) {
    console.warn('[Firebase Web] Initialization warning:', err);
    return false;
  }
}

// Initial bootstrap
initFirebaseWeb();

export const isFirebaseConfigured = (): boolean => {
  const cfg = getActiveFirebaseConfig();
  return Boolean(cfg.apiKey && cfg.apiKey !== 'YOUR_FIREBASE_API_KEY' && cfg.projectId);
};

export function saveFirebaseWebConfig(config: FirebaseWebConfig): boolean {
  try {
    localStorage.setItem('fairshare_firebase_web_config', JSON.stringify(config));
    return initFirebaseWeb(config);
  } catch {
    return false;
  }
}

export function clearFirebaseWebConfig(): void {
  try {
    localStorage.removeItem('fairshare_firebase_web_config');
    appInstance = null;
    authInstance = null;
    dbInstance = null;
  } catch {}
}

export function getAuthInstance(): Auth | null {
  if (!authInstance) initFirebaseWeb();
  return authInstance;
}

export function getDbInstance(): Firestore | null {
  if (!dbInstance) initFirebaseWeb();
  return dbInstance;
}

export const firebaseApp = appInstance;
export const firebaseAuth = authInstance;
export const firestoreDb = dbInstance;

/**
 * Saves a ledger directly to Firebase Firestore cloud database.
 */
export async function saveLedgerToFirestore(
  userId: string,
  accountId: string,
  mode: string,
  data: { contacts: any[]; transactions: any[]; walletCash: number }
): Promise<boolean> {
  const db = getDbInstance();
  if (!db) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
    await setDoc(
      docRef,
      {
        userId,
        accountId,
        mode,
        contacts: data.contacts || [],
        transactions: data.transactions || [],
        walletCash: Number(data.walletCash) || 0,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return true;
  } catch (err) {
    console.warn('[Firebase Firestore] Failed to save ledger to Firestore:', err);
    return false;
  }
}

/**
 * Loads a ledger directly from Firebase Firestore cloud database.
 */
export async function getLedgerFromFirestore(
  userId: string,
  accountId: string,
  mode: string
): Promise<{ contacts: any[]; transactions: any[]; walletCash: number; updatedAt?: string } | null> {
  const db = getDbInstance();
  if (!db) return null;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const val = snap.data();
    return {
      contacts: val.contacts || [],
      transactions: val.transactions || [],
      walletCash: val.walletCash || 0,
      updatedAt: val.updatedAt,
    };
  } catch (err) {
    console.warn('[Firebase Firestore] Failed to get ledger from Firestore:', err);
    return null;
  }
}

/**
 * Saves user profile to Firebase Firestore cloud database.
 */
export async function saveUserToFirestore(user: {
  id: string;
  username: string;
  email: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
}): Promise<boolean> {
  const db = getDbInstance();
  if (!db) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_users', user.id);
    await setDoc(docRef, { ...user, updatedAt: new Date().toISOString() }, { merge: true });
    return true;
  } catch (err) {
    console.warn('[Firebase Firestore] Failed to save user to Firestore:', err);
    return false;
  }
}

/**
 * Registers user directly with Firebase Authentication (Web App mode).
 */
export async function firebaseRegisterUser(
  email: string,
  pass: string,
  name: string
): Promise<{ success: boolean; user?: any; error?: string }> {
  const auth = getAuthInstance();
  if (!auth) return { success: false, error: 'Firebase Auth is not initialized' };
  try {
    const { createUserWithEmailAndPassword, updateProfile, sendEmailVerification } = await import('firebase/auth');
    const cred = await createUserWithEmailAndPassword(auth, email, pass);
    if (cred.user) {
      await updateProfile(cred.user, { displayName: name }).catch(() => {});
      await sendEmailVerification(cred.user).catch(() => {});
      return { success: true, user: cred.user };
    }
    return { success: false, error: 'تعذر إنشاء الحساب في فايربيز' };
  } catch (err: any) {
    let msg = err?.message || 'خطأ في مصادقة فايربيز';
    if (err?.code === 'auth/email-already-in-use') {
      msg = 'البريد الإلكتروني مسجل مسبقاً في فايربيز، يرجى تسجيل الدخول مباشرة';
    } else if (err?.code === 'auth/weak-password') {
      msg = 'كلمة المرور ضعيفة جداً، يرجى اختيار كلمة مرور أقوى';
    } else if (err?.code === 'auth/invalid-email') {
      msg = 'صيغة البريد الإلكتروني غير صالحة';
    }
    return { success: false, error: msg };
  }
}

/**
 * Logs in user directly with Firebase Authentication (Web App mode).
 */
export async function firebaseLoginUser(
  email: string,
  pass: string
): Promise<{ success: boolean; user?: any; error?: string }> {
  const auth = getAuthInstance();
  if (!auth) return { success: false, error: 'Firebase Auth is not initialized' };
  try {
    const { signInWithEmailAndPassword } = await import('firebase/auth');
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    return { success: true, user: cred.user };
  } catch (err: any) {
    let msg = err?.message || 'خطأ في تسجيل الدخول عبر فايربيز';
    if (
      err?.code === 'auth/user-not-found' ||
      err?.code === 'auth/wrong-password' ||
      err?.code === 'auth/invalid-credential'
    ) {
      msg = 'البريد الإلكتروني أو كلمة المرور غير صحيحة';
    }
    return { success: false, error: msg };
  }
}

/**
 * Sends password reset email via Firebase Authentication.
 */
export async function firebaseResetPassword(
  email: string
): Promise<{ success: boolean; error?: string }> {
  const auth = getAuthInstance();
  if (!auth) return { success: false, error: 'Firebase Auth is not initialized' };
  try {
    const { sendPasswordResetEmail } = await import('firebase/auth');
    await sendPasswordResetEmail(auth, email);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'تعذر إرسال رابط الاستعادة' };
  }
}
