import app from '../server';

export default function handler(req: any, res: any) {
  // If Vercel rewrites or forwards path, resolve the true target URL
  const originalUrl = 
    req.query?.__url ||
    req.headers['x-forwarded-uri'] ||
    req.headers['x-vercel-original-url'] ||
    req.headers['x-matched-path'];

  if (originalUrl && (req.url === '/api' || req.url === '/' || req.url.startsWith('/api?'))) {
    req.url = String(originalUrl);
  }

  return new Promise((resolve, reject) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    res.on('error', reject);
    app(req, res);
  });
}
