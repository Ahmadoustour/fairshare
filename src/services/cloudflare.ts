/**
 * Cloudflare Client Service for FairShare
 * Interacts with server-side Cloudflare proxy routes (/api/cloudflare/*)
 * Never handles secrets directly on the client.
 */

export interface CloudflareStatusResponse {
  provider: 'cloudflare';
  configured: boolean;
  verified: boolean;
  tokenStatus: string;
  mode: string;
  hasAccountId: boolean;
  hasKvNamespace: boolean;
  hasD1Database: boolean;
  accountMask?: string | null;
  kvNamespaceMask?: string | null;
  d1DatabaseMask?: string | null;
  error?: string;
}

export const cloudflareService = {
  /**
   * Fetches safe Cloudflare status from server.
   */
  async getStatus(): Promise<CloudflareStatusResponse | null> {
    try {
      const res = await fetch('/api/cloudflare/status');
      if (res.ok) {
        return await res.json();
      }
      return null;
    } catch (err) {
      console.warn('[Cloudflare Service] Failed to fetch status:', err);
      return null;
    }
  },

  /**
   * Checks if Cloudflare cloud storage is configured and verified on the server.
   */
  async isReady(): Promise<boolean> {
    const status = await this.getStatus();
    return Boolean(status && status.configured && status.verified);
  },

  /**
   * Forces a token verification test against Cloudflare API v4.
   */
  async verifyToken(): Promise<{ valid: boolean; status?: string; error?: string }> {
    try {
      const res = await fetch('/api/cloudflare/verify', { method: 'POST' });
      return await res.json();
    } catch (err: any) {
      return { valid: false, error: err?.message || 'Network error' };
    }
  },

  /**
   * Triggers a manual full sync of local data to Cloudflare KV.
   */
  async triggerCloudSync(): Promise<{ success: boolean; message?: string }> {
    try {
      const res = await fetch('/api/cloudflare/sync', { method: 'POST' });
      return await res.json();
    } catch (err: any) {
      return { success: false, message: err?.message };
    }
  },
};

