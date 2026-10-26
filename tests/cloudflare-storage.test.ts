import request from 'supertest';
import { app } from '../api/index.ts';
import {
  getCloudflareConfig,
  isCloudflareConfigured,
  getCloudflareStatus,
  saveOtpToCloudflare,
  getOtpFromCloudflare,
  deleteOtpFromCloudflare,
} from '../api/cloudflare.ts';

describe('Cloudflare Edge Storage Integration & Migration Invariants', () => {
  it('Cloud Provider Info endpoint confirms Cloudflare as primary cloud provider', async () => {
    const res = await request(app).get('/api/config/cloud-provider');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(typeof res.body.cloudflare).toBe('boolean');
  });

  it('Legacy /api/config/firebase endpoint returns decommissioned Cloudflare provider status without crash', async () => {
    const res = await request(app).get('/api/config/firebase');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(res.body.apiKey).toBe('');
  });

  it('Cloudflare status endpoint (/api/cloudflare/status) returns safe status report without leaking secrets', async () => {
    const res = await request(app).get('/api/cloudflare/status');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(typeof res.body.configured).toBe('boolean');
    expect(typeof res.body.verified).toBe('boolean');
    expect(res.body).not.toHaveProperty('apiToken');
    expect(res.body).not.toHaveProperty('token');
  });

  it('Cloudflare OTP helpers handle unconfigured/local fallback safely without throwing', async () => {
    // When Cloudflare is not configured in test environment, OTP functions should return null/false gracefully
    const saveRes = await saveOtpToCloudflare('test_user@example.com', {
      otp: '123456',
      type: 'email_verification',
      email: 'test_user@example.com',
    });
    expect(typeof saveRes).toBe('boolean');

    const getRes = await getOtpFromCloudflare('test_user@example.com');
    // If not configured, returns null; if configured, returns record
    expect(getRes === null || typeof getRes === 'object').toBe(true);

    const delRes = await deleteOtpFromCloudflare('test_user@example.com');
    expect(typeof delRes).toBe('boolean');
  });

  it('getCloudflareConfig reads trimmed environment variables or empty strings', () => {
    const cfg = getCloudflareConfig();
    expect(typeof cfg.apiToken).toBe('string');
    expect(typeof cfg.accountId).toBe('string');
    expect(cfg.apiToken).not.toMatch(/^\s+|\s+$/);
    expect(cfg.accountId).not.toMatch(/^\s+|\s+$/);
  });
});

