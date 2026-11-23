/**
 * Biometrics & Local Lock Security Utility
 * Uses WebAuthn Platform Authenticator + non-extractable WebCrypto ECDSA P-256 keys (IndexedDB)
 * and salted WebCrypto SHA-256 hashing for local lock screen verification.
 */

const BIOMETRIC_DB_NAME = 'fairshare_biometrics_db';
const BIOMETRIC_STORE_NAME = 'device_keys';

interface StoredBiometricKey {
  id: string;
  credentialId: string;
  privateKey: CryptoKey;
  publicKeySpki: string;
  createdAt: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function openBiometricDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(BIOMETRIC_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BIOMETRIC_STORE_NAME)) {
        db.createObjectStore(BIOMETRIC_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function putStoredKey(record: StoredBiometricKey): Promise<void> {
  const db = await openBiometricDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BIOMETRIC_STORE_NAME, 'readwrite');
      const store = tx.objectStore(BIOMETRIC_STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    });
  } finally {
    db.close();
  }
}

async function getStoredKey(keyId: string): Promise<StoredBiometricKey | null> {
  try {
    const db = await openBiometricDb();
    try {
      return await new Promise<StoredBiometricKey | null>((resolve, reject) => {
        const tx = db.transaction(BIOMETRIC_STORE_NAME, 'readonly');
        const store = tx.objectStore(BIOMETRIC_STORE_NAME);
        const req = store.get(keyId);
        req.onsuccess = () => resolve((req.result as StoredBiometricKey) || null);
        req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function isBiometricsAvailable(): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  try {
    if (
      window.PublicKeyCredential &&
      typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
    ) {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch {
    // Unsupported or denied
  }

  return false;
}

export async function promptBiometricAuth(_reason = 'Verify your identity to unlock FairShare'): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  if (window.PublicKeyCredential && navigator?.credentials?.get) {
    try {
      const challenge = new Uint8Array(32);
      crypto.getRandomValues(challenge);

      const credential = await navigator.credentials.get({
        publicKey: {
          challenge,
          timeout: 30000,
          userVerification: 'preferred',
          rpId: window.location.hostname,
        },
      });

      return Boolean(credential);
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Generates a non-extractable ECDSA P-256 keypair in IndexedDB and returns SPKI public key + credential ID
 * for registration with /api/security/webauthn-register.
 */
export async function registerBiometricCredential(userId: string): Promise<{
  credentialId: string;
  publicKeySpki: string;
} | null> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return null;
  const cleanId = String(userId || 'default').trim().toLowerCase() || 'default';

  try {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    );
    const spkiBuf = await window.crypto.subtle.exportKey('spki', keyPair.publicKey);
    const publicKeySpki = bytesToBase64(new Uint8Array(spkiBuf));
    const randId = new Uint8Array(16);
    window.crypto.getRandomValues(randId);
    const credentialId = `cred_${bytesToBase64Url(randId)}`;

    await putStoredKey({
      id: cleanId,
      credentialId,
      privateKey: keyPair.privateKey,
      publicKeySpki,
      createdAt: new Date().toISOString(),
    });

    return { credentialId, publicKeySpki };
  } catch {
    return null;
  }
}

/**
 * Signs a server-issued WebAuthn challenge using the local non-extractable ECDSA P-256 private key.
 */
export async function signBiometricChallenge(
  challenge: string,
  userId?: string
): Promise<{ credentialId: string; signature: string } | null> {
  if (typeof window === 'undefined' || !window.crypto?.subtle || !challenge) return null;
  const cleanId = String(userId || 'default').trim().toLowerCase() || 'default';

  const stored = (await getStoredKey(cleanId)) || (await getStoredKey('default'));
  if (!stored?.privateKey || !stored?.credentialId) return null;

  try {
    if (window.PublicKeyCredential && navigator?.credentials?.get) {
      const ok = await promptBiometricAuth();
      if (!ok) return null;
    }

    const encoded = new TextEncoder().encode(challenge);
    const sigBuf = await window.crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      stored.privateKey,
      encoded
    );
    return {
      credentialId: stored.credentialId,
      signature: bytesToBase64Url(new Uint8Array(sigBuf)),
    };
  } catch {
    return null;
  }
}

/**
 * Hashes a local lock PIN or serialized Pattern with a random 16-byte salt using WebCrypto SHA-256.
 */
export async function hashLockSecret(raw: string): Promise<string> {
  const clean = String(raw || '');
  if (!clean) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.getRandomValues === 'function') {
    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    const saltB64 = bytesToBase64Url(salt);
    const data = new TextEncoder().encode(`${saltB64}:${clean}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const hashB64 = bytesToBase64Url(new Uint8Array(digest));
    return `wsh$${saltB64}$${hashB64}`;
  }
  throw new Error('Secure WebCrypto digest unavailable');
}

/**
 * Constant-time-style verification against a salted wsh$ hash (with safe fallback if legacy raw value exists).
 */
export async function verifyLockSecret(
  raw: string,
  storedHash?: string,
  legacyPlaintext?: string
): Promise<boolean> {
  const clean = String(raw || '');
  if (!clean) return false;
  if (storedHash && storedHash.startsWith('wsh$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, saltB64, expectedHashB64] = parts;
    if (typeof crypto === 'undefined' || !crypto.subtle) return false;
    const data = new TextEncoder().encode(`${saltB64}:${clean}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const actualHashB64 = bytesToBase64Url(new Uint8Array(digest));
    if (actualHashB64.length !== expectedHashB64.length) return false;
    let diff = 0;
    for (let i = 0; i < actualHashB64.length; i++) {
      diff |= actualHashB64.charCodeAt(i) ^ expectedHashB64.charCodeAt(i);
    }
    return diff === 0;
  }
  if (legacyPlaintext && clean.length === legacyPlaintext.length) {
    let diff = 0;
    for (let i = 0; i < clean.length; i++) {
      diff |= clean.charCodeAt(i) ^ legacyPlaintext.charCodeAt(i);
    }
    return diff === 0;
  }
  return false;
}
