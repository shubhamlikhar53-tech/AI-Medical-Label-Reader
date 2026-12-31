import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDatabase } from '../db/database.ts';

const healthRouter = Router();

healthRouter.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const result = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    const configuredPort = req.app.get('serverPort') as number | undefined;

    res.status(200).json({
      status: 'ok',
      application: 'AI Medical Label Reader',
      database: result?.ok === 1 ? 'connected' : 'unavailable',
      port: configuredPort ?? (Number(process.env.PORT) || 3004),
      pid: process.pid,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Health check failed:', error);
    res.status(500).json({
      status: 'error',
      application: 'AI Medical Label Reader',
      database: 'disconnected',
      message: 'Database connectivity check failed.',
    });
  }
});

export { healthRouter };
