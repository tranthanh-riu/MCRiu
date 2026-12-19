import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';

export interface PterodactylMockOptions {
  apiKey?: string;
  serverId?: string;
  serverUuid?: string;
  serverName?: string;
  initialFiles?: Record<string, Buffer | string>;
  rateLimitFirstListCall?: boolean;
  allowPanelBackups?: boolean;
  emitTokenExpiringAfterMs?: number;
  emitTokenExpiredAfterMs?: number;
}

function pteroError(code: string, status: number, detail: string) {
  return JSON.stringify({
    errors: [
      {
        code,
        status: String(status),
        detail,
      },
    ],
  });
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  return Buffer.concat(chunks);
}

export class PterodactylMockServer {
  readonly apiKey: string;
  readonly serverId: string;
  readonly serverUuid: string;
  readonly serverName: string;
  readonly vfs = new Map<string, Buffer>();

  allowPanelBackups: boolean;
  rateLimitRemaining: number;
  listCallCount = 0;
  wsTokenSeq = 0;
  powerSignals: string[] = [];
  wsCommands: string[] = [];
  wsAuthTokens: string[] = [];
  currentState: 'running' | 'starting' | 'stopping' | 'offline' = 'running';

  private readonly emitTokenExpiringAfterMs?: number;
  private readonly emitTokenExpiredAfterMs?: number;
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private sockets = new Set<WebSocket>();
  private port = 0;

  constructor(opts: PterodactylMockOptions = {}) {
    this.apiKey = opts.apiKey ?? 'ptlc_mock_secret_key_for_tests_0123456789';
    this.serverId = opts.serverId ?? 'd3aac109';
    this.serverUuid = opts.serverUuid ?? 'd3aac109-e5e0-4331-b03e-3454f7e136dc';
    this.serverName = opts.serverName ?? 'Mock Ptero Survival';
    this.allowPanelBackups = opts.allowPanelBackups ?? true;
    this.rateLimitRemaining = opts.rateLimitFirstListCall ? 1 : 0;
    this.emitTokenExpiringAfterMs = opts.emitTokenExpiringAfterMs;
    this.emitTokenExpiredAfterMs = opts.emitTokenExpiredAfterMs;

    const defaults: Record<string, Buffer | string> = opts.initialFiles ?? {
      '/server.properties': 'level-name=world\nmax-players=50\nmotd=Mock Ptero Survival\nserver-port=25565\n',
      '/paper-1.21.4-120.jar': 'fake-paper-jar',
      '/plugins/EssentialsX.jar': 'fake-plugin-jar',
      '/world/level.dat': 'fake-level-dat',
    };
    for (const [k, v] of Object.entries(defaults)) {
      const norm = k.startsWith('/') ? k : `/${k}`;
      this.vfs.set(norm, Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'));
    }
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<string> {
    this.server = http.createServer((req, res) => {
      this.handleHttp(req, res).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(pteroError('InternalServerError', 500, String(err)));
      });
    });

    this.wss = new WebSocketServer({ server: this.server, path: '/ws' });
    this.wss.on('connection', (ws) => {
      this.sockets.add(ws);
      ws.on('close', () => this.sockets.delete(ws));
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as { event: string; args?: string[] };
          this.handleWsMessage(ws, msg);
        } catch {
          // ignore malformed frames
        }
      });
    });

    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', () => resolve()));
    this.port = (this.server.address() as { port: number }).port;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    for (const ws of this.sockets) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }

  private handleWsMessage(ws: WebSocket, msg: { event: string; args?: string[] }): void {
    if (msg.event === 'auth') {
      const token = msg.args?.[0] ?? '';
      if (!token.startsWith('ws-token-')) {
        ws.send(JSON.stringify({ event: 'jwt error', args: ['invalid token'] }));
        return;
      }
      this.wsAuthTokens.push(token);
      ws.send(JSON.stringify({ event: 'auth success' }));

      if (this.wsAuthTokens.length === 1) {
        ws.send(JSON.stringify({ event: 'status', args: [this.currentState] }));
        ws.send(
          JSON.stringify({
            event: 'console output',
            args: ['[Server thread/INFO]: Done (1.234s)! For help, type "help"'],
          })
        );
        ws.send(
          JSON.stringify({
            event: 'stats',
            args: [
              JSON.stringify({
                memory_bytes: 512 * 1024 * 1024,
                memory_limit_bytes: 4096 * 1024 * 1024,
                cpu_absolute: 18.4,
                network: { rx_bytes: 1024, tx_bytes: 2048 },
                state: this.currentState,
                disk_bytes: 128 * 1024 * 1024,
                uptime: 60000,
              }),
            ],
          })
        );

        if (this.emitTokenExpiringAfterMs && this.emitTokenExpiringAfterMs > 0) {
          setTimeout(() => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ event: 'token expiring' }));
            }
          }, this.emitTokenExpiringAfterMs);
        }
        if (this.emitTokenExpiredAfterMs && this.emitTokenExpiredAfterMs > 0) {
          setTimeout(() => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ event: 'token expired' }));
            }
          }, this.emitTokenExpiredAfterMs);
        }
      }
      return;
    }

    if (msg.event === 'send command') {
      const cmd = msg.args?.[0] ?? '';
      this.wsCommands.push(cmd);
      if (cmd.trim() === 'list') {
        ws.send(
          JSON.stringify({
            event: 'console output',
            args: ['[Server thread/INFO]: There are 0 of a max of 50 players online:'],
          })
        );
      } else {
        ws.send(
          JSON.stringify({
            event: 'console output',
            args: [`[Server thread/INFO]: Executed command: ${cmd}`],
          })
        );
      }
    }
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    // 1. Signed upload/download endpoints (Wings daemon URLs, no Bearer header)
    if (pathname === '/signed-upload' && req.method === 'POST') {
      const dir = (urlObj.searchParams.get('directory') || '/').replace(/\/+$/, '');
      const body = await readBody(req);
      const match = body.toString('latin1').match(/filename="([^"]+)"/);
      const filename = match ? match[1] : 'uploaded.bin';
      const target = `${dir === '/' ? '' : dir}/${filename}`;
      this.vfs.set(target, body);
      res.writeHead(200);
      res.end();
      return;
    }

    if (pathname === '/signed-download' && req.method === 'GET') {
      const file = urlObj.searchParams.get('file') || '';
      const data = this.vfs.get(file) ?? Buffer.from('mock-backup-archive-bytes');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(data);
      return;
    }

    // 2. Bearer authentication check
    if (req.headers.authorization !== `Bearer ${this.apiKey}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(pteroError('AuthenticationException', 401, 'Unauthenticated.'));
      return;
    }

    // 3. GET /api/client (list servers)
    if (pathname === '/api/client' && req.method === 'GET') {
      this.listCallCount++;
      if (this.rateLimitRemaining > 0) {
        this.rateLimitRemaining--;
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '0.05',
        });
        res.end(pteroError('TooManyRequestsHttpException', 429, 'Too Many Attempts.'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {
              object: 'server',
              attributes: {
                server_owner: true,
                identifier: this.serverId,
                internal_id: 1,
                uuid: this.serverUuid,
                name: this.serverName,
                node: 'sg-node-01',
                sftp_details: { ip: '127.0.0.1', port: 2022 },
                description: 'Official format mock server',
                limits: { memory: 4096, swap: 0, disk: 20480, io: 500, cpu: 200 },
                invocation: 'java -Xms128M -Xmx4096M -jar server.jar',
                docker_image: 'ghcr.io/pterodactyl/yolks:java_21',
                egg_features: ['eula', 'java_version'],
                feature_limits: { databases: 0, allocations: 1, backups: 3 },
                status: null,
                is_suspended: false,
                is_installing: false,
                is_transferring: false,
                relationships: {
                  allocations: {
                    object: 'list',
                    data: [
                      {
                        object: 'allocation',
                        attributes: {
                          id: 1,
                          ip: '127.0.0.1',
                          ip_alias: 'play.mock.local',
                          port: 25565,
                          notes: null,
                          is_default: true,
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
          meta: {
            pagination: {
              total: 1,
              count: 1,
              per_page: 50,
              current_page: 1,
              total_pages: 1,
              links: {},
            },
          },
        })
      );
      return;
    }

    const prefix = `/api/client/servers/${this.serverId}`;
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(pteroError('NotFoundHttpException', 404, 'The requested resource could not be found.'));
      return;
    }

    const sub = pathname.slice(prefix.length);

    // GET /resources
    if (sub === '/resources' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'stats',
          attributes: {
            current_state: this.currentState,
            is_suspended: false,
            resources: {
              memory_bytes: 512 * 1024 * 1024,
              cpu_absolute: 22.5,
              disk_bytes: 128 * 1024 * 1024,
              network_rx_bytes: 4096,
              network_tx_bytes: 8192,
              uptime: 120000,
            },
          },
        })
      );
      return;
    }

    // GET /websocket
    if (sub === '/websocket' && req.method === 'GET') {
      this.wsTokenSeq++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            token: `ws-token-${this.wsTokenSeq}`,
            socket: `ws://127.0.0.1:${this.port}/ws`,
          },
        })
      );
      return;
    }

    // POST /power
    if (sub === '/power' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as { signal: string };
      this.powerSignals.push(body.signal);
      if (body.signal === 'start') this.currentState = 'running';
      else if (body.signal === 'stop' || body.signal === 'kill') this.currentState = 'offline';
      res.writeHead(204);
      res.end();
      return;
    }

    // POST /command
    if (sub === '/command' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as { command: string };
      this.wsCommands.push(body.command);
      res.writeHead(204);
      res.end();
      return;
    }

    // GET /files/list
    if (sub === '/files/list' && req.method === 'GET') {
      const dir = (urlObj.searchParams.get('directory') || '/').replace(/\/+$/, '') || '/';
      const entries = new Map<
        string,
        { name: string; is_file: boolean; size: number; modified_at: string; mimetype: string }
      >();
      const dirPrefix = dir === '/' ? '/' : `${dir}/`;
      for (const [k, buf] of this.vfs.entries()) {
        if (!k.startsWith(dirPrefix)) continue;
        const rest = k.slice(dirPrefix.length);
        if (!rest) continue;
        const slash = rest.indexOf('/');
        if (slash === -1) {
          entries.set(rest, {
            name: rest,
            is_file: true,
            size: buf.length,
            modified_at: new Date().toISOString(),
            mimetype: 'application/octet-stream',
          });
        } else {
          const folder = rest.slice(0, slash);
          if (!entries.has(folder)) {
            entries.set(folder, {
              name: folder,
              is_file: false,
              size: 0,
              modified_at: new Date().toISOString(),
              mimetype: 'inode/directory',
            });
          }
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [...entries.values()].map((a) => ({
            object: 'file_object',
            attributes: {
              name: a.name,
              mode: a.is_file ? '-rw-r--r--' : 'drwxr-xr-x',
              mode_bits: a.is_file ? '0644' : '0755',
              size: a.size,
              is_file: a.is_file,
              is_symlink: false,
              mimetype: a.mimetype,
              created_at: a.modified_at,
              modified_at: a.modified_at,
            },
          })),
        })
      );
      return;
    }

    // GET /files/contents
    if (sub === '/files/contents' && req.method === 'GET') {
      const file = urlObj.searchParams.get('file') || '';
      const buf = this.vfs.get(file);
      if (!buf) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(pteroError('DaemonConnectionException', 404, 'File not found.'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(buf);
      return;
    }

    // POST /files/write
    if (sub === '/files/write' && req.method === 'POST') {
      const file = urlObj.searchParams.get('file') || '';
      this.vfs.set(file, await readBody(req));
      res.writeHead(204);
      res.end();
      return;
    }

    // GET /files/upload
    if (sub === '/files/upload' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'signed_url',
          attributes: {
            url: `${this.baseUrl}/signed-upload`,
          },
        })
      );
      return;
    }

    // GET /files/download
    if (sub === '/files/download' && req.method === 'GET') {
      const file = urlObj.searchParams.get('file') || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'signed_url',
          attributes: {
            url: `${this.baseUrl}/signed-download?file=${encodeURIComponent(file)}`,
          },
        })
      );
      return;
    }

    // PUT /files/rename
    if (sub === '/files/rename' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as {
        root: string;
        files: Array<{ from: string; to: string }>;
      };
      const root = body.root === '/' ? '' : body.root.replace(/\/+$/, '');
      for (const f of body.files) {
        const src = `${root}/${f.from}`;
        const dst = `${root}/${f.to}`;
        const val = this.vfs.get(src);
        if (val) {
          this.vfs.delete(src);
          this.vfs.set(dst, val);
        }
      }
      res.writeHead(204);
      res.end();
      return;
    }

    // POST /files/delete
    if (sub === '/files/delete' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as { root: string; files: string[] };
      const root = body.root === '/' ? '' : body.root.replace(/\/+$/, '');
      for (const name of body.files) {
        const target = `${root}/${name}`;
        this.vfs.delete(target);
        for (const k of [...this.vfs.keys()]) {
          if (k.startsWith(`${target}/`)) this.vfs.delete(k);
        }
      }
      res.writeHead(204);
      res.end();
      return;
    }

    // POST /files/create-folder
    if (sub === '/files/create-folder' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8')) as { root: string; name: string };
      const root = body.root === '/' ? '' : body.root.replace(/\/+$/, '');
      this.vfs.set(`${root}/${body.name}/.keep`, Buffer.alloc(0));
      res.writeHead(204);
      res.end();
      return;
    }

    // POST /files/compress
    if (sub === '/files/compress' && req.method === 'POST') {
      const archiveName = `archive-${Date.now()}.tar.gz`;
      const buf = Buffer.from('mock-compressed-world-tar-gz');
      this.vfs.set(`/${archiveName}`, buf);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'file_object',
          attributes: {
            name: archiveName,
            mode: '-rw-r--r--',
            mode_bits: '0644',
            size: buf.length,
            is_file: true,
            is_symlink: false,
            mimetype: 'application/gzip',
            created_at: new Date().toISOString(),
            modified_at: new Date().toISOString(),
          },
        })
      );
      return;
    }

    // POST /backups
    if (sub === '/backups' && req.method === 'POST') {
      if (!this.allowPanelBackups) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          pteroError(
            'TooManyBackupsException',
            400,
            'Cannot create a new backup, this server has reached its limit of 0 backups.'
          )
        );
        return;
      }
      const uuid = 'bkp-1111-2222-3333';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'backup',
          attributes: {
            uuid,
            name: 'mcpanel-backup',
            ignored_files: [],
            sha256_hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            bytes: 1024,
            created_at: new Date().toISOString(),
            completed_at: new Date().toISOString(),
            is_successful: true,
            is_locked: false,
          },
        })
      );
      return;
    }

    // GET /backups/:uuid/download
    if (sub.startsWith('/backups/') && sub.endsWith('/download') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'signed_url',
          attributes: {
            url: `${this.baseUrl}/signed-download?file=/panel-backup.tar.gz`,
          },
        })
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(pteroError('NotFoundHttpException', 404, `Unhandled mock route: ${req.method} ${pathname}`));
  }
}
