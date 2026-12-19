import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createInitialAdmin, hasAnyUser, login, verifyToken, type AuthUser } from '../services/auth-service.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'Vui lòng đăng nhập để tiếp tục.' });
    return;
  }
  const token = authHeader.slice(7);
  const user = verifyToken(token);
  if (!user) {
    reply.code(401).send({ error: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ.' });
    return;
  }
  request.user = user;
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/auth/status', async (request) => {
    const needsSetup = !hasAnyUser();
    let user: AuthUser | null = null;
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      user = verifyToken(authHeader.slice(7));
    }
    return { needsSetup, authenticated: Boolean(user), user };
  });

  app.post('/api/auth/setup', async (request, reply) => {
    const body = request.body as { username?: string; password?: string };
    try {
      const result = await createInitialAdmin(body?.username || '', body?.password || '');
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    const body = request.body as { username?: string; password?: string };
    try {
      const result = await login(body?.username || '', body?.password || '');
      return result;
    } catch (err) {
      return reply.code(401).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
