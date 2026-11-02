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
const portFromArgs = portArgIdx !== -1 && process.argv[portArgIdx + 1] ? Number(process.argv[portArgIdx + 1]) : null;
const PORT = portFromArgs || (process.env.PORT && process.env.PORT !== '8080' ? Number(process.env.PORT) : 3000);
const server = http.createServer(app);

async function startServer() {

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
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`FairShare Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();

export default app;
export { app, server };
