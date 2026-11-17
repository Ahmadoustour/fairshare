/**
 * Biometrics Authentication Utility
 * Uses WebAuthn Platform Authenticator (Fingerprint, TouchID, FaceID) where available
 */

export async function isBiometricsAvailable(): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  try {
    if (window.PublicKeyCredential && typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch {
    // Unsupported or denied
  }

  return false;
}

export async function promptBiometricAuth(_reason = 'Verify your identity to unlock FairShare'): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  // Attempt real WebAuthn challenge if available
  if (window.PublicKeyCredential) {
    try {
      const challenge = new Uint8Array(32);
      crypto.getRandomValues(challenge);

      // Simple credential request
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge,
          timeout: 30000,
          userVerification: 'preferred',
          rpId: window.location.hostname,
        },
      });

      if (credential) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  return false;
}
