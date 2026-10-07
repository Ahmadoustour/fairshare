import app from '../server';

export default function handler(req: any, res: any) {
  try {
    // 1. Ensure body is available and mark parsed so body-parser never hangs
    if (req.body !== undefined && req.body !== null) {
      if (typeof req.body === 'string') {
        try {
          req.body = JSON.parse(req.body);
        } catch {}
      }
      req._body = true;
    }

    // 2. Resolve true URL for Vercel rewrites
    let originalUrl = 
      req.query?.__url ||
      req.headers['x-forwarded-uri'] ||
      req.headers['x-vercel-original-url'] ||
      req.headers['x-matched-path'];

    if (!originalUrl && typeof req.url === 'string' && req.url.includes('__url=')) {
      try {
        const u = new URL(req.url, 'http://localhost');
        originalUrl = u.searchParams.get('__url');
      } catch {}
    }

    if (originalUrl) {
      req.url = String(originalUrl);
    }

    // 3. Delegate to Express and ensure Vercel waits for completion
    return new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          resolve(undefined);
        }
      };

      res.on('finish', done);
      res.on('close', done);
      res.on('error', done);

      if (res.writableEnded || res.finished) {
        return done();
      }

      try {
        app(req, res);
      } catch (err: any) {
        console.error('[Vercel Express Execution Error]', err);
        if (!res.headersSent) {
          try {
            res.status(500).json({ success: false, error: err?.message || 'Server error' });
          } catch {}
        }
        done();
      }
    });
  } catch (err: any) {
    console.error('[Vercel Handler Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: err?.message || 'Server error' });
    }
  }
}
