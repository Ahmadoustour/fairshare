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
  webauthnRawId?: string;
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

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  return base64ToBytes(padded);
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

export async function performWebAuthnAssertion(
  challengeBytes: Uint8Array,
  allowedRawIdB64Url?: string
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator?.credentials?.get) {
    return false;
  }
  try {
    const hostname = window.location.hostname;
    const isValidRpDomain = Boolean(hostname && !/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) && !hostname.includes(':'));
    const publicKeyOptions: PublicKeyCredentialRequestOptions = {
      challenge: new Uint8Array(challengeBytes),
      timeout: 30000,
      userVerification: 'required',
      ...(isValidRpDomain ? { rpId: hostname } : {}),
      ...(allowedRawIdB64Url
        ? {
            allowCredentials: [
              {
                type: 'public-key',
                id: base64UrlToBytes(allowedRawIdB64Url),
              },
            ],
          }
        : {}),
    };
    const credential = (await navigator.credentials.get({
      publicKey: publicKeyOptions,
    })) as PublicKeyCredential | null;
    if (!credential || !(credential.rawId instanceof ArrayBuffer) || credential.rawId.byteLength === 0) {
      return false;
    }
    if (allowedRawIdB64Url) {
      const returnedId = bytesToBase64Url(new Uint8Array(credential.rawId));
      if (returnedId !== allowedRawIdB64Url) {
        return false;
      }
    }
    const resp = credential.response as AuthenticatorAssertionResponse | undefined;
    if (
      !resp ||
      !(resp.signature instanceof ArrayBuffer) ||
      resp.signature.byteLength === 0 ||
      !(resp.authenticatorData instanceof ArrayBuffer) ||
      resp.authenticatorData.byteLength < 37 ||
      !(resp.clientDataJSON instanceof ArrayBuffer) ||
      resp.clientDataJSON.byteLength === 0
    ) {
      return false;
    }
    const clientData = JSON.parse(new TextDecoder().decode(new Uint8Array(resp.clientDataJSON)));
    const expectedChallenge = bytesToBase64Url(challengeBytes);
    if (
      clientData?.type !== 'webauthn.get' ||
      clientData?.challenge !== expectedChallenge ||
      clientData?.origin !== window.location.origin
    ) {
      return false;
    }
    const authData = new Uint8Array(resp.authenticatorData);
    const flags = authData[32];
    const isUserPresent = (flags & 0x01) !== 0;
    const isUserVerified = (flags & 0x04) !== 0;
    if (!isUserPresent || !isUserVerified) {
      return false;
    }
    const subtle = window.crypto?.subtle || globalThis.crypto?.subtle;
    if (subtle && window.location.hostname) {
      const expectedRpHash = new Uint8Array(
        await subtle.digest('SHA-256', new TextEncoder().encode(window.location.hostname))
      );
      if (expectedRpHash.length !== 32) return false;
      for (let i = 0; i < 32; i++) {
        if (authData[i] !== expectedRpHash[i]) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function promptBiometricAuth(
  _reason = 'Verify your identity to unlock FairShare',
  userId?: string
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const subtle = window.crypto?.subtle || globalThis.crypto?.subtle;
  const getRand = window.crypto?.getRandomValues?.bind(window.crypto) || globalThis.crypto?.getRandomValues?.bind(globalThis.crypto);
  if (!subtle || !getRand) return false;

  const cleanId = userId ? String(userId).trim().toLowerCase() : '';
  if (!cleanId || cleanId === 'default') {
    return false;
  }
  const stored = await getStoredKey(cleanId);

  if (!stored?.privateKey || !stored?.publicKeySpki || !stored?.credentialId) {
    return false;
  }

  try {
    const challengeBytes = new Uint8Array(32);
    getRand(challengeBytes);
    const challengeStr = bytesToBase64Url(challengeBytes);

    const signed = await signBiometricChallenge(challengeStr, stored.id);
    if (!signed?.signature || signed.credentialId !== stored.credentialId) {
      return false;
    }

    const publicKey = await subtle.importKey(
      'spki',
      base64ToBytes(stored.publicKeySpki),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      base64UrlToBytes(signed.signature),
      new TextEncoder().encode(challengeStr)
    );
  } catch {
    return false;
  }
}

/**
 * Generates a non-extractable ECDSA P-256 keypair in IndexedDB and returns SPKI public key + credential ID
 * for registration with /api/security/webauthn-register.
 */
export async function registerBiometricCredential(userId: string): Promise<{
  credentialId: string;
  publicKeySpki: string;
} | null> {
  const subtle = (typeof window !== 'undefined' && window.crypto?.subtle) || globalThis.crypto?.subtle;
  const getRand =
    (typeof window !== 'undefined' && window.crypto?.getRandomValues?.bind(window.crypto)) ||
    globalThis.crypto?.getRandomValues?.bind(globalThis.crypto);
  if (!subtle || !getRand) return null;
  const cleanId = String(userId || '').trim().toLowerCase();
  if (!cleanId || cleanId === 'default') return null;

  try {
    let webauthnRawId: string | undefined;
    if (
      typeof window !== 'undefined' &&
      window.PublicKeyCredential &&
      typeof navigator !== 'undefined' &&
      typeof navigator.credentials?.create === 'function'
    ) {
      const enrollChallenge = new Uint8Array(32);
      getRand(enrollChallenge);
      const userHandleBytes = new TextEncoder().encode(cleanId).slice(0, 64);
      const hostname = window.location.hostname;
      const isValidRpDomain = Boolean(hostname && !/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) && !hostname.includes(':'));
      const createdCred = (await navigator.credentials.create({
        publicKey: {
          challenge: enrollChallenge,
          rp: {
            name: 'FairShare',
            ...(isValidRpDomain ? { id: hostname } : {}),
          },
          user: {
            id: userHandleBytes,
            name: cleanId,
            displayName: cleanId,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          timeout: 30000,
        },
      })) as PublicKeyCredential | null;
      if (!createdCred || !(createdCred.rawId instanceof ArrayBuffer) || createdCred.rawId.byteLength === 0) {
        return null;
      }
      webauthnRawId = bytesToBase64Url(new Uint8Array(createdCred.rawId));
    }

    const keyPair = await subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    );
    const spkiBuf = await subtle.exportKey('spki', keyPair.publicKey);
    const publicKeySpki = bytesToBase64(new Uint8Array(spkiBuf));
    const randId = new Uint8Array(16);
    getRand(randId);
    const credentialId = webauthnRawId ? `cred_${webauthnRawId}` : `cred_${bytesToBase64Url(randId)}`;

    await putStoredKey({
      id: cleanId,
      credentialId,
      ...(webauthnRawId ? { webauthnRawId } : {}),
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
  userId?: string,
  options?: { skipPlatformAssertion?: boolean }
): Promise<{ credentialId: string; signature: string } | null> {
  const subtle = (typeof window !== 'undefined' && window.crypto?.subtle) || globalThis.crypto?.subtle;
  if (!subtle || !challenge) return null;
  const cleanId = String(userId || '').trim().toLowerCase();
  if (!cleanId || cleanId === 'default') return null;

  const stored = await getStoredKey(cleanId);
  if (!stored?.privateKey || !stored?.credentialId) return null;

  try {
    if (!options?.skipPlatformAssertion) {
      const ok = await performWebAuthnAssertion(new TextEncoder().encode(challenge), stored.webauthnRawId);
      if (!ok) return null;
    }

    const encoded = new TextEncoder().encode(challenge);
    const sigBuf = await subtle.sign(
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

const PBKDF2_LOCK_ITERATIONS = 100000;

function timingSafeStrEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Hashes a local lock PIN or serialized Pattern with a random 16-byte salt using WebCrypto PBKDF2 (100,000 iterations, SHA-256).
 */
export async function hashLockSecret(raw: string): Promise<string> {
  const clean = String(raw || '');
  if (!clean) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.getRandomValues === 'function') {
    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    const saltB64 = bytesToBase64Url(salt);
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(clean),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: PBKDF2_LOCK_ITERATIONS, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    const hashB64 = bytesToBase64Url(new Uint8Array(bits));
    return `pbkdf2$${PBKDF2_LOCK_ITERATIONS}$${saltB64}$${hashB64}`;
  }
  throw new Error('Secure WebCrypto digest unavailable');
}

/**
 * Constant-time-style verification against pbkdf2$ (or legacy wsh$) lock hashes.
 */
export async function verifyLockSecret(
  raw: string,
  storedHash?: string
): Promise<boolean> {
  const clean = String(raw || '');
  if (!clean || !storedHash) return false;
  if (typeof crypto === 'undefined' || !crypto.subtle) return false;

  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const [, iterRaw, saltB64, expectedHashB64] = parts;
    const iterations = Number(iterRaw);
    if (!Number.isFinite(iterations) || iterations < 10000 || !saltB64 || !expectedHashB64) return false;
    try {
      const salt = base64UrlToBytes(saltB64);
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(clean),
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
        keyMaterial,
        256
      );
      const actualHashB64 = bytesToBase64Url(new Uint8Array(bits));
      return timingSafeStrEqual(actualHashB64, expectedHashB64);
    } catch {
      return false;
    }
  }

  if (storedHash.startsWith('wsh$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, saltB64, expectedHashB64] = parts;
    const data = new TextEncoder().encode(`${saltB64}:${clean}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const actualHashB64 = bytesToBase64Url(new Uint8Array(digest));
    return timingSafeStrEqual(actualHashB64, expectedHashB64);
  }
  return false;
}
