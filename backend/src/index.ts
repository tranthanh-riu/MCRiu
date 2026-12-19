import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { DEFAULT_HOST, DEFAULT_PORT, FRONTEND_DIST_DIR, ensureDataDirs } from './config.js';
import { getDb, getSetting } from './db/database.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerVersionRoutes } from './routes/versions.js';
import { registerServerRoutes } from './routes/servers.js';
import { registerAddonRoutes } from './routes/addons.js';
import { registerWorldRoutes } from './routes/worlds.js';
import { registerWsRoutes } from './routes/ws.js';
import { stopAllRunningServers } from './services/server-manager.js';
import { initAllBackupSchedules } from './services/backup-service.js';

async function main() {
  ensureDataDirs();
  getDb();

  const host = process.env.PANEL_HOST || getSetting('bind_host', DEFAULT_HOST);
  const port = Number(process.env.PANEL_PORT || getSetting('panel_port', String(DEFAULT_PORT)));

  const app = Fastify({
    logger: {
      level: 'info',
    },
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 500 * 1024 * 1024, // 500MB max (for worlds/modpacks)
    },
  });

  await app.register(websocket);

  await registerAuthRoutes(app);
  await registerSystemRoutes(app);
  await registerVersionRoutes(app);
  await registerServerRoutes(app);
  await registerAddonRoutes(app);
  await registerWorldRoutes(app);
  await registerWsRoutes(app);

  initAllBackupSchedules();

  // Serve built frontend if present
  if (fs.existsSync(FRONTEND_DIST_DIR)) {
    await app.register(fastifyStatic, {
      root: FRONTEND_DIST_DIR,
      prefix: '/',
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'Không tìm thấy endpoint.' });
      }
      return reply.sendFile('index.html', path.join(FRONTEND_DIST_DIR));
    });
  }

  const shutdown = async () => {
    app.log.info('Đang dừng toàn bộ server Minecraft trước khi thoát...');
    await stopAllRunningServers();
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ host, port });
  console.log(`\n==================================================`);
  console.log(`  MCRiu đang chạy tại: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  if (host === '127.0.0.1') {
    console.log(`  (Mặc định chỉ lắng nghe localhost để bảo mật)`);
  } else {
    console.log(`  (Cảnh báo: Đang lắng nghe trên ${host})`);
  }
  console.log(`==================================================\n`);
}

main().catch((err) => {
  console.error('Lỗi khởi động MCRiu:', err);
  process.exit(1);
});
