import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { requireAuth } from './auth.js';
import {
  createWorld,
  createWorldDownloadZip,
  deleteDimension,
  deleteWorld,
  importWorldFromZip,
  listWorlds,
  switchActiveWorld,
  type CreateWorldInput,
} from '../services/world-service.js';
import {
  createBackup,
  deleteBackup,
  getBackupFilePath,
  getBackupSchedule,
  listBackups,
  restoreBackup,
  saveBackupSchedule,
} from '../services/backup-service.js';
import {
  abortUpload,
  appendUploadChunk,
  consumeCompletedUpload,
  initChunkedUpload,
} from '../services/upload-service.js';

export async function registerWorldRoutes(app: FastifyInstance): Promise<void> {
  // List worlds
  app.get('/api/servers/:id/worlds', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      return listWorlds(id);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Create new world
  app.post('/api/servers/:id/worlds', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as CreateWorldInput;
    try {
      return await createWorld(id, body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Switch active world
  app.post('/api/servers/:id/worlds/:worldName/activate', { preHandler: requireAuth }, async (request, reply) => {
    const { id, worldName } = request.params as { id: string; worldName: string };
    try {
      return await switchActiveWorld(id, decodeURIComponent(worldName));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chunked upload world .zip
  app.post('/api/servers/:id/worlds/upload/init', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body as { fileName: string; totalSize: number };
    try {
      return initChunkedUpload(body.fileName, Number(body.totalSize || 0), ['.zip']);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/worlds/upload/:uploadId/chunk', { preHandler: requireAuth }, async (request, reply) => {
    const { uploadId } = request.params as { uploadId: string };
    try {
      const file = await request.file();
      if (!file) return reply.code(400).send({ error: 'Thiếu dữ liệu chunk.' });
      return appendUploadChunk(uploadId, await file.toBuffer());
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/worlds/upload/:uploadId/complete', { preHandler: requireAuth }, async (request, reply) => {
    const { id, uploadId } = request.params as { id: string; uploadId: string };
    const body = (request.body || {}) as { worldName?: string };
    try {
      const completed = consumeCompletedUpload(uploadId);
      return importWorldFromZip(id, completed.tempPath, body.worldName);
    } catch (err) {
      abortUpload(uploadId);
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Download world as .zip
  app.get('/api/servers/:id/worlds/:worldName/download', { preHandler: requireAuth }, async (request, reply) => {
    const { id, worldName } = request.params as { id: string; worldName: string };
    try {
      const cleanName = decodeURIComponent(worldName);
      const buf = createWorldDownloadZip(id, cleanName);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="${cleanName}.zip"`);
      return reply.send(buf);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Delete or Reset world
  app.delete('/api/servers/:id/worlds/:worldName', { preHandler: requireAuth }, async (request, reply) => {
    const { id, worldName } = request.params as { id: string; worldName: string };
    const query = request.query as { reset?: string };
    try {
      deleteWorld(id, decodeURIComponent(worldName), query.reset === 'true');
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Delete Nether or End separately
  app.delete('/api/servers/:id/worlds/:worldName/dimension/:dim', { preHandler: requireAuth }, async (request, reply) => {
    const { id, worldName, dim } = request.params as { id: string; worldName: string; dim: string };
    if (dim !== 'nether' && dim !== 'end') {
      return reply.code(400).send({ error: 'Dimension không hợp lệ (chỉ nhận nether hoặc end).' });
    }
    try {
      deleteDimension(id, decodeURIComponent(worldName), dim);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ==================== BACKUPS ====================
  app.get('/api/servers/:id/backups', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      return {
        backups: listBackups(id),
        schedule: getBackupSchedule(id),
      };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/backups', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const backup = await createBackup(id);
      return { backup };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/backups/:fileName/restore', { preHandler: requireAuth }, async (request, reply) => {
    const { id, fileName } = request.params as { id: string; fileName: string };
    const body = (request.body || {}) as { autoRestart?: boolean };
    try {
      return await restoreBackup(id, decodeURIComponent(fileName), body.autoRestart !== false);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/servers/:id/backups/:fileName', { preHandler: requireAuth }, async (request, reply) => {
    const { id, fileName } = request.params as { id: string; fileName: string };
    try {
      deleteBackup(id, decodeURIComponent(fileName));
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/servers/:id/backups/:fileName/download', { preHandler: requireAuth }, async (request, reply) => {
    const { id, fileName } = request.params as { id: string; fileName: string };
    try {
      const clean = decodeURIComponent(fileName);
      const fullPath = getBackupFilePath(id, clean);
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename="${clean}"`);
      return reply.send(fs.createReadStream(fullPath));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/servers/:id/backups/schedule', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { enabled: boolean; cronExpression: string; keepCount: number };
    try {
      return { schedule: saveBackupSchedule(id, body) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
