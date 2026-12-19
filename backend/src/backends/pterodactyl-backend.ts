import type WebSocket from 'ws';
import type { StoredServer } from '../db/store.js';
import { getServerSecrets } from '../db/secrets.js';
import { pingMinecraftServer } from '../utils/mc-ping.js';
import { PterodactylClient } from './pterodactyl-client.js';
import { PterodactylFileAdapter } from './file-adapters/pterodactyl.js';
import type { FileAdapter, ServerBackend, ServerCapabilities } from './types.js';
import type { ConsoleLine, ServerEvent, ServerMetrics, ServerStatus } from '../services/server-manager.js';
import { stripAnsi } from '../services/console-parser.js';

const MAX_LOG_LINES = 1000;

export class PterodactylBackend implements ServerBackend {
  readonly serverId: string;
  readonly kind = 'pterodactyl' as const;

  private readonly client: PterodactylClient;
  private readonly panelServerId: string;
  private readonly fileAdapter: PterodactylFileAdapter;

  private status: ServerStatus = 'stopped';
  private logs: ConsoleLine[] = [];
  private metrics: ServerMetrics;
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private active = false;

  constructor(
    private readonly row: StoredServer,
    private readonly emitEvent: (serverId: string, event: ServerEvent) => void
  ) {
    this.serverId = row.id;
    const panelUrl = row.remote?.panelUrl || '';
    this.panelServerId = row.remote?.panelServerId || '';
    const secrets = getServerSecrets(this.serverId);
    this.client = new PterodactylClient(panelUrl, secrets.pterodactylApiKey || '');
    this.fileAdapter = new PterodactylFileAdapter(this.client, this.panelServerId);

    this.metrics = {
      cpuPercent: 0,
      memoryMb: 0,
      maxMemoryMb: row.maxRamMb || 2048,
      onlinePlayers: 0,
      maxPlayers: 20,
      players: [],
      tps: null,
      uptimeSeconds: 0,
    };
  }

  getCapabilities(): ServerCapabilities {
    return {
      console: 'stream',
      command: true,
      power: 'full',
      files: true,
      metrics: true,
      backup: 'remote-archive',
    };
  }

  getClient(): PterodactylClient {
    return this.client;
  }

  getPanelServerId(): string {
    return this.panelServerId;
  }

  getStatus(): ServerStatus {
    return this.status;
  }

  getMetrics(): ServerMetrics {
    return { ...this.metrics };
  }

  getFileAdapter(): FileAdapter {
    return this.fileAdapter;
  }

  getSnapshot(): ServerEvent {
    if (!this.active) {
      this.connect().catch(() => {});
    }
    return {
      type: 'init',
      status: this.status,
      logs: [...this.logs],
      metrics: { ...this.metrics },
      lastError: null,
    };
  }

  private appendLog(text: string, stream: 'stdout' | 'stderr' | 'system'): void {
    const line: ConsoleLine = { ts: Date.now(), text: stripAnsi(text), stream };
    this.logs.push(line);
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    }
    this.emitEvent(this.serverId, { type: 'log', line });
  }

  private mapState(state: string): ServerStatus {
    if (state === 'running') return 'running';
    if (state === 'starting') return 'starting';
    if (state === 'stopping') return 'stopping';
    return 'stopped';
  }

  private setStatus(next: ServerStatus): void {
    if (this.status !== next) {
      this.status = next;
      this.emitEvent(this.serverId, { type: 'status', status: next });
    }
  }

  async connect(): Promise<void> {
    if (this.active) return;
    this.active = true;

    // Fetch initial resources immediately
    this.client
      .getResources(this.panelServerId)
      .then((res) => {
        this.setStatus(this.mapState(res.currentState));
        this.metrics.memoryMb = Math.round(res.memoryBytes / 1024 / 1024);
        this.metrics.cpuPercent = Math.round(res.cpuAbsolute * 10) / 10;
        this.metrics.uptimeSeconds = Math.floor(res.uptimeMs / 1000);
        this.emitEvent(this.serverId, { type: 'metrics', metrics: { ...this.metrics } });
      })
      .catch(() => {});

    // Periodically ping MC port for accurate online players
    const pollPlayers = async () => {
      const host = this.row.remote?.host;
      if (!host || this.status !== 'running') return;
      const ping = await pingMinecraftServer(host, this.row.port, 1500);
      if (ping) {
        this.metrics.onlinePlayers = ping.onlinePlayers;
        this.metrics.maxPlayers = ping.maxPlayers;
        this.metrics.players = ping.players.map((p) => p.name);
        this.emitEvent(this.serverId, { type: 'metrics', metrics: { ...this.metrics } });
      }
    };
    this.pingTimer = setInterval(pollPlayers, 5000);

    await this.openWebSocket();
  }

  private async openWebSocket(): Promise<void> {
    if (!this.active) return;
    try {
      const { token, socket } = await this.client.getWebsocketAuth(this.panelServerId);
      const origin = new URL(this.client.baseUrl).origin;
      const { default: WsCtor } = await import('ws');
      const ws = new WsCtor(socket, { headers: { Origin: origin } });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(JSON.stringify({ event: 'auth', args: [token] }));
      });

      ws.on('message', async (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { event?: string; args?: string[] };
          if (msg.event === 'console output' && msg.args?.[0]) {
            this.appendLog(msg.args[0], 'stdout');
          } else if (msg.event === 'status' && msg.args?.[0]) {
            this.setStatus(this.mapState(msg.args[0]));
          } else if (msg.event === 'stats' && msg.args?.[0]) {
            const st = JSON.parse(msg.args[0]) as {
              memory_bytes?: number;
              cpu_absolute?: number;
              state?: string;
              uptime?: number;
            };
            if (st.state) this.setStatus(this.mapState(st.state));
            if (typeof st.memory_bytes === 'number') this.metrics.memoryMb = Math.round(st.memory_bytes / 1024 / 1024);
            if (typeof st.cpu_absolute === 'number') this.metrics.cpuPercent = Math.round(st.cpu_absolute * 10) / 10;
            if (typeof st.uptime === 'number') this.metrics.uptimeSeconds = Math.floor(st.uptime / 1000);
            this.emitEvent(this.serverId, { type: 'metrics', metrics: { ...this.metrics } });
          } else if (msg.event === 'token expiring' || msg.event === 'token expired') {
            // Auto-renew WebSocket token seamlessly
            const fresh = await this.client.getWebsocketAuth(this.panelServerId);
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ event: 'auth', args: [fresh.token] }));
            }
          }
        } catch {
          // ignore malformed WS frame
        }
      });

      ws.on('close', () => {
        if (this.ws === ws) this.ws = null;
        if (this.active) {
          this.reconnectTimer = setTimeout(() => {
            this.openWebSocket().catch(() => {});
          }, 4000);
        }
      });

      ws.on('error', () => {
        // close event will schedule reconnect
      });
    } catch (err) {
      this.appendLog(`[Panel] Lỗi kết nối WebSocket Pterodactyl: ${err instanceof Error ? err.message : String(err)}`, 'stderr');
      if (this.active) {
        this.reconnectTimer = setTimeout(() => {
          this.openWebSocket().catch(() => {});
        }, 5000);
      }
    }
  }

  async disconnect(): Promise<void> {
    this.active = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  async start(): Promise<void> {
    await this.client.sendPower(this.panelServerId, 'start');
  }

  async stop(): Promise<void> {
    await this.client.sendPower(this.panelServerId, 'stop');
  }

  async restart(): Promise<void> {
    await this.client.sendPower(this.panelServerId, 'restart');
  }

  async kill(): Promise<void> {
    await this.client.sendPower(this.panelServerId, 'kill');
  }

  async sendCommand(command: string): Promise<void> {
    const clean = command.replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return;
    this.appendLog(`> ${clean}`, 'system');
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ event: 'send command', args: [clean] }));
    } else {
      await this.client.sendCommandHttp(this.panelServerId, clean);
    }
  }
}
