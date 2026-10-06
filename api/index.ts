import app from '../server';

export default function handler(req: any, res: any) {
  try {
    // If Vercel rewrites or forwards path, resolve the true target URL
    const originalUrl = 
      req.query?.__url ||
      req.headers['x-forwarded-uri'] ||
      req.headers['x-vercel-original-url'] ||
      req.headers['x-matched-path'];

    if (originalUrl && (req.url === '/api' || req.url === '/' || req.url.startsWith('/api?'))) {
      req.url = String(originalUrl);
    }

    return new Promise((resolve) => {
      res.on('finish', resolve);
      res.on('close', resolve);
      res.on('error', (err: any) => {
        console.error('[Vercel Handler Error]', err);
        resolve(null);
      });
      app(req, res);
    });
  } catch (err: any) {
    console.error('[Vercel Root Error]', err);
    return res.status(200).json({ success: false, error: err?.message || 'Server error' });
  }
}
