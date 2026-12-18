import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createApp } from './src/server/app.js';
import { config, ensureStorageDirectories } from './src/server/config.js';
import { openDatabase } from './src/server/db/database.js';
import { WsHub } from './src/server/realtime/wsHub.js';
import { logger } from './src/server/utils/logger.js';
import type { UserDTO } from './src/shared/types.js';

async function main() {
  ensureStorageDirectories(config);
  const db = openDatabase(config.databasePath);

  const server = http.createServer();
  let ctx: ReturnType<typeof createApp>;

  const wsHub = new WsHub(server, {
    verifySessionToken: (token: string) => ctx.authService.verifySessionToken(token),
    canAccessInstance: (user: UserDTO, instanceId: string) => ctx.authService.canAccessInstance(user, instanceId),
  } as never);

  ctx = createApp({ db, config, wsHub });

  if (config.nodeEnv !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    ctx.app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    ctx.app.use(express.static(distPath));
    ctx.app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.on('request', ctx.app);

  server.listen(config.port, '0.0.0.0', () => {
    logger.info({ port: config.port, env: config.nodeEnv }, 'WA Connect server listening');
    void ctx.engine.recoverInstancesOnBoot();
  });

  const gracefulShutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down WA Connect gracefully');
    await ctx.engine.shutdownAll();
    wsHub.closeAll();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal error starting WA Connect');
  process.exit(1);
});
