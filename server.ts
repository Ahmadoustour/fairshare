process.env.DISABLE_HMR = 'true';

import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const getDirname = (): string => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {}
  return process.cwd();
};
const __dirname: string = getDirname();

const isDev = process.env.NODE_ENV !== 'production' && process.env.SERVE_DIST !== 'true';
const portArgIdx = process.argv.indexOf('--port');
const portEqArg = process.argv.find((a) => a.startsWith('--port='));
const portFromArgs = portArgIdx !== -1 && process.argv[portArgIdx + 1]
  ? Number(process.argv[portArgIdx + 1])
  : portEqArg
    ? Number(portEqArg.split('=')[1])
    : null;
const envPort = process.env.PORT && process.env.PORT !== '8080' ? Number(process.env.PORT) : null;
const PORT = (portFromArgs && !Number.isNaN(portFromArgs) ? portFromArgs : null) || (envPort && !Number.isNaN(envPort) ? envPort : null) || 3000;

let resolvedApp: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | null = null;
let startupError: unknown = null;

const injectScriptNonce = (html: string, nonce: string): string => {
  if (!nonce) return html;
  return html.replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
};

async function ensureNodeTsExtensionFallback(): Promise<void> {
  // When launched directly via `node server.ts` (without tsx), TypeScript ESM `.js` specifiers like `./cloudflare.js`
  // inside `./api/index.ts` need to fall back to `./cloudflare.ts` when `.js` is not emitted on disk.
  if (process.execArgv.some((a) => a.includes('tsx')) || process.argv.some((a) => a.includes('tsx'))) {
    return;
  }
  try {
    const mod = await import('node:module');
    if (typeof mod.register === 'function') {
      const hookCode = `
        import fs from 'node:fs';
        import { fileURLToPath } from 'node:url';
        export async function resolve(specifier, context, nextResolve) {
          try {
            return await nextResolve(specifier, context);
          } catch (err) {
            if (err && err.code === 'ERR_MODULE_NOT_FOUND' && (specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file://')) {
              const tsSpec = specifier.slice(0, -3) + '.ts';
              const candidateUrl = new URL(tsSpec, context.parentURL);
              if (fs.existsSync(fileURLToPath(candidateUrl))) {
                return nextResolve(tsSpec, context);
              }
            }
            throw err;
          }
        }
      `;
      mod.register(`data:text/javascript;base64,${Buffer.from(hookCode, 'utf8').toString('base64')}`);
    }
  } catch {}
}

async function initializeApp(): Promise<(req: http.IncomingMessage, res: http.ServerResponse) => void> {
  await ensureNodeTsExtensionFallback();
  const vitePkg = 'vite';
  const [
    { default: express },
    { app, syncServerExchangeRates },
    fs,
    viteModule,
  ] = await Promise.all([
    import('express'),
    import('./api/index.ts'),
    import('fs'),
    isDev ? import(/* @vite-ignore */ vitePkg) : Promise.resolve(null),
  ]);

  if (
    !process.env.JEST_WORKER_ID &&
    process.env.NODE_ENV !== 'test' &&
    process.env.ENABLE_TEST_ENDPOINTS !== 'true' &&
    typeof syncServerExchangeRates === 'function'
  ) {
    void syncServerExchangeRates().catch(() => {});
  }

  if (isDev && viteModule) {
    const vite = await viteModule.createServer({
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
        const nonce = String((res.locals as { cspNonce?: string })?.cspNonce || '');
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
      const nonce = String((res.locals as { cspNonce?: string })?.cspNonce || '');
      return res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(injectScriptNonce(indexHtml, nonce));
    });
  }

  resolvedApp = app;
  return app;
}

const readyAppPromise = initializeApp();

const requestHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
  if (resolvedApp) {
    resolvedApp(req, res);
    return;
  }
  if (startupError) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ success: false, error: 'Server failed to initialize' }));
    }
    return;
  }
  readyAppPromise
    .then((appInstance) => {
      appInstance(req, res);
    })
    .catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ success: false, error: 'Server failed to initialize' }));
      }
    });
};

const server = http.createServer(requestHandler);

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

server.on('error', (err: NodeJS.ErrnoException) => {
  console.error('[FairShare Server] Server error event:', err);
  if (err?.code === 'EADDRINUSE' || err?.code === 'EACCES') {
    gracefulFatalExit(1);
  }
});

process.on('uncaughtException', (err) => {
  console.error('[FairShare Server] Uncaught exception:', err);
  gracefulFatalExit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[FairShare Server] Unhandled rejection:', reason);
  gracefulFatalExit(1);
});

server.listen(Number(PORT), '0.0.0.0', () => {
  console.log(`FairShare Server running on http://0.0.0.0:${PORT}`);
});

readyAppPromise.catch((err) => {
  startupError = err;
  console.error('[FairShare Server] Fatal startup error:', err);
  gracefulFatalExit(1);
});

export default requestHandler;
export { server, readyAppPromise };
