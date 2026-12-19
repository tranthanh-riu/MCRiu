import type { FastifyInstance } from 'fastify';
import os from 'node:os';
import { requireAuth } from './auth.js';
import {
  detectJavaInstallations,
  downloadTemurinJava,
  findBestJavaForVersion,
  getJavaDownloadStatuses,
} from '../services/java-service.js';
import { getSetting, setSetting } from '../db/database.js';
import { DEFAULT_HOST, DEFAULT_PORT } from '../config.js';

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/system/info', { preHandler: requireAuth }, async () => {
    return {
      platform: process.platform,
      arch: os.arch(),
      totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
      freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
      cpuCount: os.cpus().length,
      bindHost: getSetting('bind_host', DEFAULT_HOST),
      panelPort: Number(getSetting('panel_port', String(DEFAULT_PORT))),
    };
  });

  app.get('/api/system/java', { preHandler: requireAuth }, async () => {
    const installations = await detectJavaInstallations();
    const downloads = getJavaDownloadStatuses();
    return { installations, downloads };
  });

  app.get('/api/system/java/check', { preHandler: requireAuth }, async (request, reply) => {
    const query = request.query as { mcVersion?: string };
    if (!query.mcVersion) {
      return reply.code(400).send({ error: 'Thiếu tham số mcVersion.' });
    }
    return findBestJavaForVersion(query.mcVersion);
  });

  app.post('/api/system/java/download', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body as { majorVersion?: number };
    const major = Number(body?.majorVersion);
    if (![8, 17, 21, 25].includes(major)) {
      return reply.code(400).send({ error: 'Chỉ hỗ trợ tải Java 8, 17, 21 hoặc 25.' });
    }

    // Start download in background so frontend can poll progress cleanly
    downloadTemurinJava(major).catch(() => {
      // error status is stored in activeDownloads map
    });
    return { started: true, majorVersion: major };
  });

  app.get('/api/system/settings', { preHandler: requireAuth }, async () => {
    return {
      bindHost: getSetting('bind_host', DEFAULT_HOST),
      panelPort: Number(getSetting('panel_port', String(DEFAULT_PORT))),
      allowExternalAccess: getSetting('bind_host', DEFAULT_HOST) === '0.0.0.0',
      maxUploadMb: Number(getSetting('max_upload_mb', '500')),
      curseforgeApiKey: getSetting('curseforge_api_key', '') ? '••••••••' : '',
      hasCurseforgeKey: Boolean(getSetting('curseforge_api_key', '').trim()),
    };
  });

  app.patch('/api/system/settings', { preHandler: requireAuth }, async (request) => {
    const body = request.body as {
      allowExternalAccess?: boolean;
      panelPort?: number;
      maxUploadMb?: number;
      curseforgeApiKey?: string;
    };
    if (typeof body?.allowExternalAccess === 'boolean') {
      setSetting('bind_host', body.allowExternalAccess ? '0.0.0.0' : '127.0.0.1');
    }
    if (typeof body?.panelPort === 'number' && body.panelPort >= 1024 && body.panelPort <= 65535) {
      setSetting('panel_port', String(body.panelPort));
    }
    if (typeof body?.maxUploadMb === 'number' && body.maxUploadMb >= 10 && body.maxUploadMb <= 4096) {
      setSetting('max_upload_mb', String(body.maxUploadMb));
    }
    if (typeof body?.curseforgeApiKey === 'string' && body.curseforgeApiKey !== '••••••••') {
      setSetting('curseforge_api_key', body.curseforgeApiKey.trim());
    }
    return {
      bindHost: getSetting('bind_host', DEFAULT_HOST),
      panelPort: Number(getSetting('panel_port', String(DEFAULT_PORT))),
      allowExternalAccess: getSetting('bind_host', DEFAULT_HOST) === '0.0.0.0',
      maxUploadMb: Number(getSetting('max_upload_mb', '500')),
      hasCurseforgeKey: Boolean(getSetting('curseforge_api_key', '').trim()),
      restartRequired: typeof body?.allowExternalAccess === 'boolean' || typeof body?.panelPort === 'number',
    };
  });
}
