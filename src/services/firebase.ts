import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';
import { getFirestore, Firestore } from 'firebase/firestore';

// Configuration keys populated from environment variables (supports FIREBASE_* and legacy VITE_FIREBASE_*)
const firebaseConfig = {
  apiKey: (import.meta.env.FIREBASE_API_KEY as string) || (import.meta.env.VITE_FIREBASE_API_KEY as string) || '',
  authDomain: (import.meta.env.FIREBASE_AUTH_DOMAIN as string) || (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string) || '',
  projectId: (import.meta.env.FIREBASE_PROJECT_ID as string) || (import.meta.env.VITE_FIREBASE_PROJECT_ID as string) || '',
  storageBucket: (import.meta.env.FIREBASE_STORAGE_BUCKET as string) || (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string) || '',
  messagingSenderId: (import.meta.env.FIREBASE_MESSAGING_SENDER_ID as string) || (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string) || '',
  appId: (import.meta.env.FIREBASE_APP_ID as string) || (import.meta.env.VITE_FIREBASE_APP_ID as string) || '',
};

export const isFirebaseConfigured: boolean =
  Boolean(firebaseConfig.apiKey) &&
  firebaseConfig.apiKey !== 'YOUR_FIREBASE_API_KEY' &&
  Boolean(firebaseConfig.projectId);

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

if (isFirebaseConfigured) {
  try {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    authInstance = getAuth(appInstance);
    dbInstance = getFirestore(appInstance);
  } catch (err) {
    console.warn('[Firebase] Initialization skipped or error:', err);
  }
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
  if (!dbInstance) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(dbInstance, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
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
  if (!dbInstance) return null;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    const docRef = doc(dbInstance, 'fairshare_ledgers', `${userId}_${accountId}_${mode}`);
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
  if (!dbInstance) return false;
  try {
    const { doc, setDoc } = await import('firebase/firestore');
    const docRef = doc(dbInstance, 'fairshare_users', user.id);
    await setDoc(docRef, { ...user, updatedAt: new Date().toISOString() }, { merge: true });
    return true;
  } catch (err) {
    console.warn('[Firebase Firestore] Failed to save user to Firestore:', err);
    return false;
  }
}
