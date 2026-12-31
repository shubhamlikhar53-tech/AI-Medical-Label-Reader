import 'dotenv/config';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { closeDatabase, getDatabase } from './server/db/database.ts';
import { databaseRouter } from './server/routes/database.ts';
import { healthRouter } from './server/routes/health.ts';
import { medicinesRouter } from './server/routes/medicines.ts';
import { scansRouter } from './server/routes/scans.ts';

export const DEFAULT_LOCAL_PORT = 3004;
const PROJECT_ROOT = path.resolve(import.meta.dirname);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

export interface ServerConfig {
  port: number;
  host: string | undefined;
}

function probeTcpAddress(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (inUse: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(300);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function assertPortAvailable(port: number): Promise<void> {
  const [ipv4InUse, ipv6InUse] = await Promise.all([
    probeTcpAddress('127.0.0.1', port),
    probeTcpAddress('::1', port),
  ]);
  if (ipv4InUse || ipv6InUse) {
    throw new Error(
      `[Startup Error] Port ${port} is already occupied. AI Medical Label Reader is configured to run strictly at http://localhost:${port} and will not switch to an alternate port.`
    );
  }
}

export function resolveServerConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): ServerConfig {
  let cliPort: string | undefined;
  let cliHost: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && i + 1 < argv.length) {
      cliPort = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--port=')) {
      cliPort = arg.slice('--port='.length);
    } else if (arg === '--host' && i + 1 < argv.length) {
      cliHost = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    }
  }

  const rawPort = cliPort ?? env.PORT;
  let port = DEFAULT_LOCAL_PORT;

  if (rawPort !== undefined && String(rawPort).trim() !== '') {
    const parsed = Number(rawPort);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(
        `Invalid server port "${rawPort}". Expected an integer between 1 and 65535.`
      );
    }
    port = parsed;
  }

  const rawHost = cliHost ?? env.HOST;
  const host =
    rawHost !== undefined && rawHost.trim().length > 0
      ? rawHost.trim()
      : undefined;

  return { port, host };
}

export function createApiApp(serverPort = DEFAULT_LOCAL_PORT): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('serverPort', serverPort);

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Allow larger backup JSON payloads specifically on /api/database while keeping 512kb cap on /api/scans
  app.use('/api/database', express.json({ limit: '4mb' }), databaseRouter);
  app.use(express.json({ limit: '512kb' }));

  // Local same-origin Tesseract.js and OpenCV.js assets resolved from project root
  const tesseractDistDir = path.resolve(
    PROJECT_ROOT,
    'node_modules/tesseract.js/dist'
  );
  const tesseractCoreDir = path.resolve(
    PROJECT_ROOT,
    'node_modules/tesseract.js-core'
  );
  const tessdataDir = path.resolve(PROJECT_ROOT, 'server/tessdata');
  const opencvDistDir = path.resolve(
    PROJECT_ROOT,
    'node_modules/@techstark/opencv-js/dist'
  );

  app.use('/tesseract', express.static(tesseractDistDir, { maxAge: '7d' }));
  app.use(
    '/tesseract-core',
    express.static(tesseractCoreDir, { maxAge: '7d' })
  );
  app.use('/tessdata', express.static(tessdataDir, { maxAge: '7d' }));
  app.use('/opencv', express.static(opencvDistDir, { maxAge: '7d' }));

  app.use('/api/health', healthRouter);
  app.use('/api/scans', scansRouter);
  app.use('/api/medicines', medicinesRouter);

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}

export function attachErrorHandler(app: Express): void {
  app.use(
    (
      err: Error & { status?: number; type?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      if (res.headersSent) {
        return;
      }

      if (err.type === 'entity.too.large' || err.status === 413) {
        res.status(413).json({
          error: 'Request payload exceeds the 512 KB size limit.',
        });
        return;
      }

      if (err instanceof SyntaxError && err.status === 400) {
        res.status(400).json({
          error: 'Malformed JSON request body.',
        });
        return;
      }

      console.error('Unhandled server error:', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  );
}

async function startServer(): Promise<void> {
  const { port, host } = resolveServerConfig();
  await assertPortAvailable(port);

  getDatabase();

  const app = createApiApp(port);

  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      root: PROJECT_ROOT,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(PROJECT_ROOT, 'dist');
    const distIndex = path.resolve(distDir, 'index.html');
    if (!fs.existsSync(distIndex)) {
      throw new Error(
        `Production bundle missing at ${distIndex}. Run "npm run build" before starting in production mode.`
      );
    }
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(distIndex);
    });
  }

  attachErrorHandler(app);

  const httpServer = http.createServer(app);

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[Startup Error] Port ${port} is already occupied. AI Medical Label Reader is configured to run strictly at http://localhost:${port} and will not switch to an alternate port.`
      );
      closeDatabase();
      process.exit(1);
      return;
    }

    if (err.code === 'EACCES') {
      console.error(
        `[Startup Error] Permission denied while attempting to bind port ${port}.`
      );
      closeDatabase();
      process.exit(1);
      return;
    }

    console.error('[Startup Error] HTTP server failed:', err);
    closeDatabase();
    process.exit(1);
  });

  const handleShutdown = (signal: NodeJS.Signals) => {
    console.log(`Received ${signal}. Shutting down AI Medical Label Reader...`);
    httpServer.close(() => {
      closeDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 3000).unref();
  };

  process.once('SIGINT', () => handleShutdown('SIGINT'));
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));

  await new Promise<void>((resolve) => {
    const onListen = () => {
      const displayHost = host && host !== '0.0.0.0' ? host : 'localhost';
      console.log(
        `AI Medical Label Reader listening on http://${displayHost}:${port} (mode: ${IS_PRODUCTION ? 'production' : 'development'})`
      );
      resolve();
    };

    if (host) {
      httpServer.listen(port, host, onListen);
    } else {
      httpServer.listen(port, onListen);
    }
  });
}

// Start HTTP server only when executed directly as entry point
const isMainModule =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMainModule) {
  startServer().catch((error) => {
    console.error('Failed to start AI Medical Label Reader server:', error);
    closeDatabase();
    process.exit(1);
  });
}
