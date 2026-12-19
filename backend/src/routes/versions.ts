import type { FastifyInstance } from 'fastify';
import { requireAuth } from './auth.js';
import { getAvailableVersions, type ServerType } from '../services/version-service.js';

export async function registerVersionRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/versions/:type', { preHandler: requireAuth }, async (request, reply) => {
    const { type } = request.params as { type: ServerType };
    try {
      const versions = await getAvailableVersions(type);
      return { type, versions };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
