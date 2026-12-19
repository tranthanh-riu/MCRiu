import type { FastifyInstance } from 'fastify';
import { requireAuth } from './auth.js';
import {
  acceptEula,
  createServer,
  deleteServer,
  getServer,
  killServer,
  listServers,
  restartServer,
  sendCommand,
  startServer,
  stopServer,
  updateServerSettings,
  type CreateServerInput,
} from '../services/server-manager.js';

export async function registerServerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/servers', { preHandler: requireAuth }, async () => {
    return { servers: listServers() };
  });

  app.post('/api/servers', { preHandler: requireAuth }, async (request, reply) => {
    const body = request.body as CreateServerInput;
    try {
      const server = await createServer(body);
      return reply.code(201).send({ server });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/servers/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const server = getServer(id);
    if (!server) {
      return reply.code(404).send({ error: 'Không tìm thấy server.' });
    }
    return { server };
  });

  app.patch('/api/servers/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as Record<string, unknown>;
    try {
      const server = updateServerSettings(id, body);
      return { server };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/servers/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      await deleteServer(id);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/eula', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const server = acceptEula(id);
      return { server };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/start', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const server = await startServer(id);
      return { server };
    } catch (err) {
      const e = err as Error & { code?: string; requiredJava?: number };
      return reply.code(400).send({
        error: e.message || String(err),
        code: e.code,
        requiredJava: e.requiredJava,
      });
    }
  });

  app.post('/api/servers/:id/stop', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const server = await stopServer(id);
      return { server };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/restart', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const server = await restartServer(id);
      return { server };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/kill', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const server = await killServer(id);
      return { server };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/command', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { command?: string };
    try {
      sendCommand(id, body?.command || '');
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
