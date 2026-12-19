import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { requireAuth } from './auth.js';
import {
  checkUpdates,
  createCustomPreset,
  deleteAddon,
  deleteCustomPreset,
  exportAddonsJson,
  getAddonDetail,
  getAddonDirInfo,
  getPresets,
  importAddonsJson,
  installFromLocalFile,
  installFromProvider,
  installFromUrl,
  listInstalledAddons,
  readAddonConfigFile,
  restoreTrashItem,
  saveAddonConfigFile,
  searchAddons,
  toggleAddon,
  updateAddon,
  updateAddonLayout,
  validateConfigSyntax,
  type ConflictStrategy,
} from '../services/addon-service.js';
import {
  abortUpload,
  appendUploadChunk,
  consumeCompletedUpload,
  initChunkedUpload,
} from '../services/upload-service.js';

export async function registerAddonRoutes(app: FastifyInstance): Promise<void> {
  // List installed plugins/mods + trash
  app.get('/api/servers/:id/addons', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      return listInstalledAddons(id);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Search Modrinth / Hangar / CurseForge
  app.get('/api/servers/:id/addons/search', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = request.query as {
      query?: string;
      source?: 'all' | 'modrinth' | 'hangar' | 'curseforge';
      category?: string;
      sort?: 'downloads' | 'updated' | 'relevance';
      limit?: string;
      offset?: string;
    };
    try {
      return await searchAddons(id, {
        query: q.query,
        source: q.source,
        category: q.category,
        sort: q.sort,
        limit: q.limit ? Number(q.limit) : undefined,
        offset: q.offset ? Number(q.offset) : undefined,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Install from Modrinth / Hangar / CurseForge
  app.post('/api/servers/:id/addons/install', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as {
      source: 'modrinth' | 'hangar' | 'curseforge';
      projectId: string;
      versionId?: string;
      autoDeps?: boolean;
    };
    try {
      return await installFromProvider(id, body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Install from pasted URL (Modrinth, Hangar, SpigotMC, direct jar)
  app.post('/api/servers/:id/addons/install-url', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { url: string; conflictStrategy?: ConflictStrategy };
    try {
      return await installFromUrl(id, body?.url || '', body?.conflictStrategy || 'replace');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chunked upload: init
  app.post('/api/servers/:id/addons/upload/init', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body as { fileName: string; totalSize: number };
    try {
      return initChunkedUpload(body.fileName, Number(body.totalSize || 0), ['.jar', '.zip', '.mrpack']);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chunked upload: append raw binary chunk (application/octet-stream)
  app.post('/api/servers/:id/addons/upload/:uploadId/chunk', { preHandler: requireAuth }, async (request, reply) => {
    const { uploadId } = request.params as { uploadId: string };
    try {
      const data = await request.file();
      if (!data) {
        return reply.code(400).send({ error: 'Thiếu dữ liệu chunk.' });
      }
      const buf = await data.toBuffer();
      return appendUploadChunk(uploadId, buf);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chunked upload: complete & install
  app.post('/api/servers/:id/addons/upload/:uploadId/complete', { preHandler: requireAuth }, async (request, reply) => {
    const { id, uploadId } = request.params as { id: string; uploadId: string };
    const body = (request.body || {}) as { conflictStrategy?: ConflictStrategy };
    try {
      const file = consumeCompletedUpload(uploadId);
      return await installFromLocalFile(id, file.tempPath, file.fileName, body.conflictStrategy || 'ask', 'upload');
    } catch (err) {
      abortUpload(uploadId);
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Resolve a duplicate conflict from a previous 'ask' upload
  app.post('/api/servers/:id/addons/resolve-conflict', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { tempPath: string; fileName: string; strategy: 'replace' | 'keep' | 'skip' };
    try {
      if (!body.tempPath || !fs.existsSync(body.tempPath)) {
        return reply.code(400).send({ error: 'File tạm đã hết hạn, vui lòng tải lên lại.' });
      }
      return await installFromLocalFile(id, body.tempPath, body.fileName, body.strategy, 'upload');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Toggle enable/disable
  app.post('/api/servers/:id/addons/toggle', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { fileName: string; enable: boolean };
    try {
      return toggleAddon(id, body.fileName, Boolean(body.enable));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Delete (moves to .trash/)
  app.delete('/api/servers/:id/addons/:fileName', { preHandler: requireAuth }, async (request, reply) => {
    const { id, fileName } = request.params as { id: string; fileName: string };
    try {
      return deleteAddon(id, decodeURIComponent(fileName));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Restore from .trash/
  app.post('/api/servers/:id/addons/trash/:trashId/restore', { preHandler: requireAuth }, async (request, reply) => {
    const { id, trashId } = request.params as { id: string; trashId: string };
    try {
      return restoreTrashItem(id, trashId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Bulk actions: enable | disable | delete | update
  app.post('/api/servers/:id/addons/bulk', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { action: 'enable' | 'disable' | 'delete' | 'update'; fileNames: string[] };
    const results: Array<{ fileName: string; ok: boolean; error?: string }> = [];
    for (const fn of body.fileNames || []) {
      try {
        if (body.action === 'enable') toggleAddon(id, fn, true);
        else if (body.action === 'disable') toggleAddon(id, fn, false);
        else if (body.action === 'delete') deleteAddon(id, fn);
        else if (body.action === 'update') await updateAddon(id, fn);
        results.push({ fileName: fn, ok: true });
      } catch (err) {
        results.push({ fileName: fn, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { results };
  });

  // Check updates for all installed addons
  app.get('/api/servers/:id/addons/updates', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const updates = await checkUpdates(id);
      return { updates };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Apply update to single addon
  app.post('/api/servers/:id/addons/update', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { fileName: string; versionId?: string };
    try {
      return await updateAddon(id, body.fileName, body.versionId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Update UI display order & custom groups
  app.patch('/api/servers/:id/addons/layout', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { items: Array<{ fileName: string; displayOrder: number; groupName: string }> };
    try {
      updateAddonLayout(id, body.items || []);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Presets
  app.get('/api/servers/:id/addons/presets', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const { kind } = getAddonDirInfo(id);
      return { presets: getPresets(kind) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/presets', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body as {
      name: string;
      description?: string;
      kind: 'plugin' | 'mod';
      items: Array<{ name: string; source: 'modrinth' | 'hangar'; projectId: string }>;
    };
    try {
      return { preset: createCustomPreset(body) };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/presets/:presetId', { preHandler: requireAuth }, async (request, reply) => {
    const { presetId } = request.params as { presetId: string };
    try {
      deleteCustomPreset(presetId);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Export & Import JSON list
  app.get('/api/servers/:id/addons/export', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      return exportAddonsJson(id);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/addons/import', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { items: Array<{ name: string; source?: string; projectId?: string | null; groupName?: string }> };
    try {
      return await importAddonsJson(id, body);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Addon detail + related config files
  app.get('/api/servers/:id/addons/detail/:fileName', { preHandler: requireAuth }, async (request, reply) => {
    const { id, fileName } = request.params as { id: string; fileName: string };
    try {
      return getAddonDetail(id, decodeURIComponent(fileName));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Read / Save / Validate config file
  app.get('/api/servers/:id/addons/config', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { path: relPath } = request.query as { path?: string };
    try {
      return readAddonConfigFile(id, relPath || '');
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/servers/:id/addons/config', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { path: string; content: string; createBackup?: boolean };
    try {
      return saveAddonConfigFile(id, body.path, body.content, Boolean(body.createBackup));
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/addons/config/validate', { preHandler: requireAuth }, async (request) => {
    const body = request.body as { path: string; content: string };
    return validateConfigSyntax(body.path || '', body.content || '');
  });
}
