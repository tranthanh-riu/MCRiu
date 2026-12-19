import type { FastifyInstance } from 'fastify';
import { verifyToken } from '../services/auth-service.js';
import { getServerRow, sendCommand, subscribeServer } from '../services/server-manager.js';

export async function registerWsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/ws/servers/:id', { websocket: true }, (socket, request) => {
    const { id } = request.params as { id: string };
    const query = request.query as { token?: string };

    const user = query?.token ? verifyToken(query.token) : null;
    if (!user) {
      socket.close(4001, 'Unauthorized');
      return;
    }

    const row = getServerRow(id);
    if (!row) {
      socket.close(4004, 'Server not found');
      return;
    }

    const unsubscribe = subscribeServer(id, (event) => {
      if (socket.readyState === 1) {
        socket.send(JSON.stringify(event));
      }
    });

    socket.on('message', (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; command?: string };
        if (msg.type === 'command' && typeof msg.command === 'string') {
          sendCommand(id, msg.command);
        }
      } catch (err) {
        if (socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              type: 'log',
              line: {
                ts: Date.now(),
                text: `[Panel] Lỗi gửi lệnh: ${err instanceof Error ? err.message : String(err)}`,
                stream: 'stderr',
              },
            })
          );
        }
      }
    });

    socket.on('close', () => {
      unsubscribe();
    });
  });
}
