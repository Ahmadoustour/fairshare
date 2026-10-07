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
      let resolved = false;
      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          if (!res.headersSent) {
            try {
              res.status(200).json({ success: false, error: 'استغرق الطلب وقتاً أطول من المتوقع، يمكنك استخدام رمز التفعيل المباشر' });
            } catch {}
          }
          resolve(null);
        }
      }, 7500);

      const cleanup = () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(null);
        }
      };

      res.on('finish', cleanup);
      res.on('close', cleanup);
      res.on('error', (err: any) => {
        console.error('[Vercel Handler Error]', err);
        cleanup();
      });

      try {
        app(req, res);
      } catch (err: any) {
        console.error('[Vercel Express Execution Error]', err);
        if (!res.headersSent) {
          try {
            res.status(200).json({ success: false, error: err?.message || 'حدث خطأ في معالجة الطلب في السيرفر' });
          } catch {}
        }
        cleanup();
      }
    });
  } catch (err: any) {
    console.error('[Vercel Root Error]', err);
    return res.status(200).json({ success: false, error: err?.message || 'Server error' });
  }
}
