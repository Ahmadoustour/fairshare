process.env.DISABLE_HMR = 'true';

import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { app } from './api/index.ts';

const getDirname = (): string => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {}
  return process.cwd();
};
const __dirname: string = getDirname();

const isDev = process.env.NODE_ENV !== 'production';
const portArgIdx = process.argv.indexOf('--port');
const portEqArg = process.argv.find((a) => a.startsWith('--port='));
const portFromArgs = portArgIdx !== -1 && process.argv[portArgIdx + 1]
  ? Number(process.argv[portArgIdx + 1])
  : portEqArg
    ? Number(portEqArg.split('=')[1])
    : null;
const envPort = process.env.PORT && process.env.PORT !== '8080' ? Number(process.env.PORT) : null;
const PORT = (portFromArgs && !Number.isNaN(portFromArgs) ? portFromArgs : null) || (envPort && !Number.isNaN(envPort) ? envPort : null) || 3000;
const server = http.createServer(app);

server.on('error', (err: any) => {
  console.error('[FairShare Server] Server error event:', err);
});

let isShuttingDown = false;
function gracefulFatalExit(code = 1) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  try {
    server.close(() => {
      process.exit(code);
    });
  } catch {
    process.exit(code);
  }
  setTimeout(() => {
    process.exit(code);
  }, 5000).unref();
}

process.on('uncaughtException', (err) => {
  console.error('[FairShare Server] Uncaught exception:', err);
  gracefulFatalExit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[FairShare Server] Unhandled rejection:', reason);
  gracefulFatalExit(1);
});

const injectScriptNonce = (html: string, nonce: string): string => {
  if (!nonce) return html;
  return html.replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
};

async function startServer() {
  try {
    const fs = await import('fs');
    if (isDev) {
      const vitePkg = 'vite';
      const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
        },
        appType: 'spa',
      });
      app.use(async (req, res, next) => {
        if (
          req.method !== 'GET' ||
          req.path.startsWith('/api/') ||
          req.path.startsWith('/@') ||
          req.path.startsWith('/src/') ||
          req.path.startsWith('/node_modules/')
        ) {
          return next();
        }
        const isHtmlRoute = req.path === '/' || req.path === '/index.html' || !/\.[a-z0-9]+$/i.test(req.path);
        if (!isHtmlRoute) {
          return next();
        }
        try {
          const template = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8');
          const transformed = await vite.transformIndexHtml(req.originalUrl, template);
          const nonce = String((res.locals as any)?.cspNonce || '');
          return res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(injectScriptNonce(transformed, nonce));
        } catch (err) {
          return next(err);
        }
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.join(__dirname, 'dist');
      app.use(express.static(distPath, { index: false }));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          return res.status(404).json({ success: false, error: 'Not found' });
        }
        const indexHtml = fs.readFileSync(path.join(distPath, 'index.html'), 'utf-8');
        const nonce = String((res.locals as any)?.cspNonce || '');
        return res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(injectScriptNonce(indexHtml, nonce));
      });
    }

    server.listen(Number(PORT), '0.0.0.0', () => {
      console.log(`FairShare Server running on http://0.0.0.0:${PORT}`);
    });
  } catch (err) {
    console.error('[FairShare Server] Fatal startup error:', err);
    gracefulFatalExit(1);
  }
}

startServer().catch((err) => {
  console.error('[FairShare Server] Unhandled startup rejection:', err);
  gracefulFatalExit(1);
});

export default app;
export { app, server };
