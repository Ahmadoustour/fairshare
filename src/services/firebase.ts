import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';
import { areEmailsEqual } from '../utils/canonicalEmail';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export const DEFAULT_FIREBASE_CONFIG: FirebaseWebConfig = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
  measurementId: '',
};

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
          measurementId: String(parsed.measurementId || '').trim(),
        };
      }
    }
  } catch {}

  const win = typeof window !== 'undefined' ? (window as any).__FIREBASE_CONFIG__ : null;
  if (win && win.apiKey && win.projectId) {
    return win;
  }

  return {
    apiKey: (import.meta.env.FIREBASE_API_KEY as string) || '',
    authDomain: (import.meta.env.FIREBASE_AUTH_DOMAIN as string) || '',
    projectId: (import.meta.env.FIREBASE_PROJECT_ID as string) || '',
    storageBucket: (import.meta.env.FIREBASE_STORAGE_BUCKET as string) || '',
    messagingSenderId: (import.meta.env.FIREBASE_MESSAGING_SENDER_ID as string) || '',
    appId: (import.meta.env.FIREBASE_APP_ID as string) || '',
    measurementId: (import.meta.env.FIREBASE_MEASUREMENT_ID as string) || '',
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

export function isFirebaseConfigured(): boolean {
  const cfg = getActiveFirebaseConfig();
  return Boolean(cfg.apiKey && cfg.apiKey !== 'YOUR_FIREBASE_API_KEY' && cfg.projectId);
}

// Initial bootstrap
initFirebaseWeb();

// Asynchronous bootstrap from server environment if build-time variables were not injected
if (typeof window !== 'undefined' && !isFirebaseConfigured()) {
  fetch('/api/config/firebase')
    .then((r) => r.json())
    .then((cfg) => {
      if (cfg && cfg.apiKey && cfg.projectId) {
        (window as any).__FIREBASE_CONFIG__ = cfg;
        initFirebaseWeb(cfg);
      }
    })
    .catch(() => {});
}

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
  data: {
    contacts: any[];
    transactions: any[];
    walletCash: number;
    currency?: string;
    walletCurrency?: string;
    secondaryCurrency?: string;
  }
): Promise<boolean> {
  const db = getDbInstance();
  if (!db) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
    const finalData = {
      userId,
      accountId,
      mode,
      contacts: data.contacts || [],
      transactions: data.transactions || [],
      walletCash: Number(data.walletCash) || 0,
      currency: data.currency || 'USD',
      walletCurrency: data.walletCurrency || data.currency || 'USD',
      secondaryCurrency: data.secondaryCurrency || 'LBP',
      updatedAt: new Date().toISOString(),
    };
    await setDoc(docRef, finalData, { merge: true });

    // Mirror to alternate mode for unified balance & currency
    const altMode = mode === 'ONLINE' ? 'OFFLINE' : 'ONLINE';
    const altDocRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${altMode}`);
    await setDoc(
      altDocRef,
      {
        walletCash: Number(data.walletCash) || 0,
        currency: data.currency || 'USD',
        walletCurrency: data.walletCurrency || data.currency || 'USD',
        secondaryCurrency: data.secondaryCurrency || 'LBP',
      },
      { merge: true }
    ).catch(() => {});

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
): Promise<{
  contacts: any[];
  transactions: any[];
  walletCash: number;
  currency?: string;
  walletCurrency?: string;
  secondaryCurrency?: string;
  updatedAt?: string;
} | null> {
  const db = getDbInstance();
  if (!db) return null;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    let docRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
    let snap = await getDoc(docRef);

    // Fallback: check alternate mode doc
    if (!snap.exists()) {
      const altMode = mode === 'ONLINE' ? 'OFFLINE' : 'ONLINE';
      docRef = doc(db, 'fairshare_ledgers', `${userId}_${accountId}_${altMode}`);
      snap = await getDoc(docRef);
    }

    if (!snap.exists()) return null;
    const val = snap.data();
    return {
      contacts: val.contacts || [],
      transactions: val.transactions || [],
      walletCash: typeof val.walletCash === 'number' ? val.walletCash : 0,
      currency: val.currency || 'USD',
      walletCurrency: val.walletCurrency || val.currency || 'USD',
      secondaryCurrency: val.secondaryCurrency || 'LBP',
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
  emailVerified?: boolean;
  preferredCurrency?: string;
  walletCurrency?: string;
  secondaryCurrency?: string;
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
 * Fetches user profile from Firebase Firestore cloud database.
 */
export async function getUserFromFirestore(userId: string): Promise<any | null> {
  const db = getDbInstance();
  if (!db || !userId) return null;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    const snap = await getDoc(doc(db, 'fairshare_users', userId));
    if (snap.exists()) {
      return snap.data();
    }
    return null;
  } catch (err) {
    console.warn('[Firebase Firestore] Failed to get user from Firestore:', err);
    return null;
  }
}

/**
 * Checks in real-time whether an email or username is already registered in Firebase Auth / Firestore.
 */
export async function checkFirebaseAvailability(params: {
  username?: string;
  email?: string;
}): Promise<{ usernameTaken: boolean; emailTaken: boolean }> {
  let usernameTaken = false;
  let emailTaken = false;

  if (!isFirebaseConfigured()) {
    return { usernameTaken, emailTaken };
  }

  const cleanEmail = params.email ? params.email.trim().toLowerCase() : '';
  const cleanUser = params.username ? params.username.trim().toLowerCase().replace(/^@+/, '') : '';

  // 1. Check Email via Firebase Auth methods (fetchSignInMethodsForEmail)
  if (cleanEmail && cleanEmail.includes('@')) {
    const auth = getAuthInstance();
    if (auth) {
      try {
        const { fetchSignInMethodsForEmail } = await import('firebase/auth');
        const methods = await fetchSignInMethodsForEmail(auth, cleanEmail);
        if (Array.isArray(methods) && methods.length > 0) {
          emailTaken = true;
        }
      } catch (e: any) {
        if (e?.code === 'auth/email-already-in-use') {
          emailTaken = true;
        }
      }
    }
  }

  // 2. Check Firestore fairshare_users collection
  const db = getDbInstance();
  if (db) {
    try {
      const { collection, query, where, getDocs, limit } = await import('firebase/firestore');
      
      if (cleanEmail && !emailTaken) {
        const qEmail = query(collection(db, 'fairshare_users'), where('email', '==', cleanEmail), limit(1));
        const snap = await getDocs(qEmail);
        if (!snap.empty) {
          emailTaken = true;
        } else {
          // Deep check across fairshare_users documents to handle canonical Gmail equivalency
          const snapAll = await getDocs(query(collection(db, 'fairshare_users'), limit(150)));
          snapAll.forEach((docSnap) => {
            const data = docSnap.data();
            if (data?.email && areEmailsEqual(data.email, cleanEmail)) {
              emailTaken = true;
            }
          });
        }
      }

      if (cleanUser && !usernameTaken) {
        const qUser = query(collection(db, 'fairshare_users'), where('username', '==', cleanUser), limit(1));
        const snap = await getDocs(qUser);
        if (!snap.empty) usernameTaken = true;
      }
    } catch {}
  }

  return { usernameTaken, emailTaken };
}

/**
 * Registers user directly with Firebase Authentication (Web App mode).
 */
export async function firebaseRegisterUser(
  email: string,
  pass: string,
  name: string,
  username?: string,
  phone?: string,
  age?: number,
  avatarColor?: string
): Promise<{ success: boolean; user?: any; error?: string }> {
  const auth = getAuthInstance();
  if (!auth) return { success: false, error: 'تعذر الاتصال بخدمة المصادقة' };
  try {
    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = (username || email.split('@')[0]).trim().toLowerCase().replace(/^@+/, '');

    // 1. Strict pre-check on Firebase Auth & Firestore
    const avail = await checkFirebaseAvailability({ username: cleanUsername, email: cleanEmail });
    if (avail.usernameTaken) {
      return { success: false, error: 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم آخر' };
    }
    if (avail.emailTaken) {
      return { success: false, error: 'البريد الإلكتروني هذا مسجل مسبقاً في السيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر' };
    }

    // 2. Strict pre-check with Server Database to prevent cross-platform / cross-browser duplicate registration
    try {
      const q = new URLSearchParams();
      if (cleanUsername) q.set('username', cleanUsername);
      if (cleanEmail) q.set('email', cleanEmail);
      const sRes = await fetch(`/api/auth/check-availability?${q.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUsername, email: cleanEmail }),
      });
      if (sRes.ok) {
        const sData = await sRes.json();
        if (sData?.emailTaken) {
          return { success: false, error: 'البريد الإلكتروني هذا مسجل مسبقاً في السيرفر، يرجى تسجيل الدخول أو استخدام بريد آخر' };
        }
        if (sData?.usernameTaken) {
          return { success: false, error: 'اسم المستخدم هذا مسجل مسبقاً في السيرفر، يرجى اختيار اسم آخر' };
        }
      }
    } catch {}

    const { createUserWithEmailAndPassword, updateProfile } = await import('firebase/auth');
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, pass);
    if (cred.user) {
      await updateProfile(cred.user, { displayName: name }).catch(() => {});

      const userDoc = {
        id: cred.user.uid,
        username: cleanUsername,
        email: cred.user.email || cleanEmail,
        name: name.trim(),
        phone: phone ? phone.trim() : undefined,
        age: age || undefined,
        avatarColor: avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
        emailVerified: cred.user.emailVerified || false,
      };

      await saveUserToFirestore(userDoc).catch((e) => console.warn('[Firestore save user warning]', e));

      return { success: true, user: userDoc };
    }
    return { success: false, error: 'تعذر إنشاء الحساب' };
  } catch (err: any) {
    let msg = err?.message || 'خطأ في مصادقة الحساب';
    if (err?.code === 'auth/email-already-in-use') {
      msg = 'البريد الإلكتروني مسجل مسبقاً، يرجى تسجيل الدخول مباشرة';
    } else if (err?.code === 'auth/weak-password') {
      msg = 'كلمة المرور ضعيفة جداً، يرجى اختيار كلمة مرور أقوى (6 خانات على الأقل)';
    } else if (err?.code === 'auth/invalid-email') {
      msg = 'صيغة البريد الإلكتروني غير صالحة';
    } else if (err?.code === 'auth/network-request-failed') {
      msg = 'تعذر الاتصال بالسيرفر، يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً';
    }
    return { success: false, error: msg };
  }
}

/**
 * Logs in user directly with Firebase Authentication (Web App mode).
 * Supports logging in with either Email or Username.
 */
export async function firebaseLoginUser(
  identifier: string,
  pass: string
): Promise<{ success: boolean; user?: any; error?: string }> {
  const auth = getAuthInstance();
  if (!auth) return { success: false, error: 'Firebase Auth is not initialized' };

  const cleanId = identifier.trim().toLowerCase();
  let targetEmail = cleanId;

  const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> => {
    return Promise.race([
      promise,
      new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
    ]);
  };

  // If user entered a username instead of email, look up their email in Firestore (timeout 2.5s)
  if (!cleanId.includes('@')) {
    const db = getDbInstance();
    if (db) {
      try {
        const { collection, query, where, getDocs } = await import('firebase/firestore');
        const usersRef = collection(db, 'fairshare_users');
        const q = query(usersRef, where('username', '==', cleanId));
        const snap = await withTimeout(getDocs(q), 2500, null as any);
        if (snap && !snap.empty) {
          const matched = snap.docs[0].data();
          if (matched && matched.email) {
            targetEmail = String(matched.email).toLowerCase().trim();
          }
        }
      } catch (e) {
        console.warn('[Firestore username lookup warning]', e);
      }
    }
  }

  // If identifier is not a valid email, Firebase Auth cannot authenticate directly
  if (!targetEmail.includes('@')) {
    return { success: false, error: 'FIREBASE_REQUIRES_EMAIL' };
  }

  try {
    const { signInWithEmailAndPassword } = await import('firebase/auth');
    const cred = await withTimeout(
      signInWithEmailAndPassword(auth, targetEmail, pass),
      4000,
      null as any
    );
    if (!cred) {
      return { success: false, error: 'استغرق الاتصال بالسيرفر وقتاً طويلاً' };
    }
    if (cred.user) {
      const db = getDbInstance();
      let profile: any = null;
      if (db) {
        try {
          const { doc, getDoc } = await import('firebase/firestore');
          const snap = await withTimeout(
            getDoc(doc(db, 'fairshare_users', cred.user.uid)),
            2000,
            null as any
          );
          if (snap && snap.exists()) {
            profile = snap.data();
          }
        } catch {}
      }

      const userObj = {
        id: cred.user.uid,
        username: profile?.username || cred.user.displayName || cleanId,
        email: cred.user.email || targetEmail,
        name: profile?.name || cred.user.displayName || cleanId,
        phone: profile?.phone,
        age: profile?.age,
        avatarColor: profile?.avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: profile?.createdAt || new Date().toISOString(),
        emailVerified: Boolean(profile?.emailVerified || cred.user.emailVerified),
      };

      return { success: true, user: userObj };
    }
    return { success: false, error: 'تعذر تسجيل الدخول' };
  } catch (err: any) {
    let msg = err?.message || 'خطأ في تسجيل الدخول';
    if (
      err?.code === 'auth/user-not-found' ||
      err?.code === 'auth/wrong-password' ||
      err?.code === 'auth/invalid-credential'
    ) {
      msg = 'البريد الإلكتروني (أو اسم المستخدم) أو كلمة المرور غير صحيحة';
    } else if (err?.code === 'auth/invalid-email') {
      msg = 'صيغة البريد الإلكتروني غير صالحة';
    } else if (err?.code === 'auth/too-many-requests') {
      msg = 'تم تعليق المحاولات مؤقتاً بسبب تكرار كلمة المرور الخاطئة، يرجى المحاولة بعد قليل';
    } else if (err?.code === 'auth/network-request-failed') {
      msg = 'تعذر الاتصال بالسيرفر، يرجى التحقق من اتصال الإنترنت والمحاولة لاحقاً';
    }
    return { success: false, error: msg };
  }
}

/**
 * Sends email verification via Firebase Authentication.
 */
export async function firebaseSendEmailVerification(): Promise<{ success: boolean; message?: string; error?: string }> {
  const auth = getAuthInstance();
  if (!auth?.currentUser) return { success: false, error: 'المستخدم غير مسجل الدخول' };
  try {
    const { sendEmailVerification } = await import('firebase/auth');
    await sendEmailVerification(auth.currentUser);
    return {
      success: true,
      message: 'تم إرسال رابط تأكيد البريد الإلكتروني بنجاح (يرجى مراجعة صندوق الوارد وSpam)',
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'تعذر إرسال بريد التحقق' };
  }
}

/**
 * Reloads the current user to verify if they clicked the confirmation email link in Firebase.
 */
export async function firebaseCheckEmailVerified(): Promise<{ verified: boolean; error?: string }> {
  const auth = getAuthInstance();
  if (!auth?.currentUser) return { verified: false, error: 'المستخدم غير مسجل الدخول' };
  try {
    await auth.currentUser.reload();
    return { verified: Boolean(auth.currentUser.emailVerified) };
  } catch (err: any) {
    return { verified: false, error: err?.message };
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

/**
 * Searches users in Firestore by username or name.
 */
export async function searchUsersInFirestore(
  queryText: string
): Promise<Array<{ id: string; username: string; name: string; avatarColor?: string }>> {
  const db = getDbInstance();
  if (!db) return [];
  const qClean = queryText.trim().toLowerCase();
  if (!qClean) return [];

  try {
    const { collection, getDocs, limit, query } = await import('firebase/firestore');
    const usersRef = collection(db, 'fairshare_users');
    const snap = await getDocs(query(usersRef, limit(40)));
    const results: Array<{ id: string; username: string; name: string; avatarColor?: string }> = [];

    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const uName = (data.username || '').toLowerCase();
      const displayName = (data.name || '').toLowerCase();
      if (uName.includes(qClean) || displayName.includes(qClean)) {
        results.push({
          id: data.id || docSnap.id,
          username: data.username || docSnap.id,
          name: data.name || data.username || 'مستخدم',
          avatarColor: data.avatarColor || 'from-emerald-500 to-teal-600',
        });
      }
    });

    return results;
  } catch (err) {
    console.warn('[Firestore search users error]', err);
    return [];
  }
}

/**
 * Updates user password in Firebase Authentication directly.
 */
export async function firebaseUpdatePassword(
  oldPassword: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  const auth = getAuthInstance();
  if (!auth?.currentUser || !auth.currentUser.email) {
    return { success: false, error: 'المستخدم غير مسجل الدخول' };
  }
  try {
    const { EmailAuthProvider, reauthenticateWithCredential, updatePassword } = await import('firebase/auth');
    const credential = EmailAuthProvider.credential(auth.currentUser.email, oldPassword);
    await reauthenticateWithCredential(auth.currentUser, credential);
    await updatePassword(auth.currentUser, newPassword);
    return { success: true };
  } catch (err: any) {
    let msg = err?.message || 'تعذر تغيير كلمة المرور';
    if (err?.code === 'auth/wrong-password' || err?.code === 'auth/invalid-credential') {
      msg = 'كلمة المرور القديمة غير صحيحة، يرجى التأكد والمحاولة ثانية';
    } else if (err?.code === 'auth/weak-password') {
      msg = 'كلمة المرور الجديدة ضعيفة جداً (يجب أن تتكون من 6 أحرف على الأقل)';
    }
    return { success: false, error: msg };
  }
}

/**
 * Best-effort password update in Firebase Authentication without re-authenticating.
 */
export async function firebaseForceSetPassword(newPassword: string): Promise<boolean> {
  try {
    const auth = getAuthInstance();
    if (auth?.currentUser) {
      const { updatePassword } = await import('firebase/auth');
      await updatePassword(auth.currentUser, newPassword);
      return true;
    }
  } catch (e) {
    console.warn('[Firebase force update password]', e);
  }
  return false;
}

/**
 * Updates user email in Firebase Authentication directly.
 */
export async function firebaseUpdateEmail(
  newEmail: string
): Promise<{ success: boolean; message?: string; error?: string }> {
  const auth = getAuthInstance();
  if (!auth || !auth.currentUser) {
    return { success: false, error: 'لم يتم العثور على جلسة Firebase نشطة' };
  }
  try {
    const cleanE = newEmail.trim().toLowerCase();
    // 1. Always update Firestore record to guarantee email availability checks know this email is registered
    const db = getDbInstance();
    if (db && auth.currentUser.uid) {
      const { doc, setDoc } = await import('firebase/firestore');
      await setDoc(
        doc(db, 'fairshare_users', auth.currentUser.uid),
        { email: cleanE, updatedAt: new Date().toISOString() },
        { merge: true }
      ).catch(() => {});
    }

    const { updateEmail } = await import('firebase/auth');
    await updateEmail(auth.currentUser, cleanE);
    return { success: true, message: 'تم تحديث البريد الإلكتروني في Firebase بنجاح' };
  } catch (err: any) {
    console.warn('[Firebase Update Email Warning]', err);
    let msg = 'تعذر تحديث البريد في Firebase';
    if (err?.code === 'auth/requires-recent-login') {
      msg = 'يرجى تسجيل الدخول مجدداً لتأكيد تغيير البريد الإلكتروني أمنياً';
    } else if (err?.code === 'auth/email-already-in-use') {
      msg = 'هذا البريد الإلكتروني مستخدم بالفعل بحساب آخر';
    } else if (err?.code === 'auth/invalid-email') {
      msg = 'صيغة البريد الإلكتروني غير صالحة';
    }
    return { success: false, error: msg };
  }
}

/**
 * Saves all user accounts (profiles) to Firebase Firestore cloud database.
 */
export async function saveAccountsToFirestore(userId: string, accounts: any[]): Promise<boolean> {
  const db = getDbInstance();
  if (!db || !userId) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_user_accounts', userId);
    await setDoc(docRef, { accounts, updatedAt: new Date().toISOString() }, { merge: true });
    return true;
  } catch (err) {
    console.warn('[Firestore save accounts error]', err);
    return false;
  }
}

/**
 * Retrieves all user accounts (profiles) from Firebase Firestore cloud database.
 */
export async function getAccountsFromFirestore(userId: string): Promise<any[] | null> {
  const db = getDbInstance();
  if (!db || !userId) return null;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    const docRef = doc(db, 'fairshare_user_accounts', userId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const data = snap.data();
    return Array.isArray(data?.accounts) ? data.accounts : null;
  } catch (err) {
    console.warn('[Firestore get accounts error]', err);
    return null;
  }
}

