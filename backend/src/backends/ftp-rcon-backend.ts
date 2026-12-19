import type { StoredServer } from '../db/store.js';
import { getServerSecrets } from '../db/secrets.js';
import { pingMinecraftServer } from '../utils/mc-ping.js';
import { SftpFileAdapter } from './file-adapters/sftp.js';
import { FtpFileAdapter } from './file-adapters/ftp.js';
import { LocalFsAdapter } from './file-adapters/local-fs.js';
import type { FileAdapter, ServerBackend, ServerCapabilities } from './types.js';
import type { ConsoleLine, ServerEvent, ServerMetrics, ServerStatus } from '../services/server-manager.js';
import { stripAnsi } from '../services/console-parser.js';

const MAX_LOG_LINES = 1000;

export class FtpRconBackend implements ServerBackend {
  readonly serverId: string;
  readonly kind = 'ftp-rcon' as const;

  private status: ServerStatus = 'stopped';
  private logs: ConsoleLine[] = [];
  private metrics: ServerMetrics;
  private fileAdapter: FileAdapter | null = null;
  private logOffset = -1;
  private pollTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private active = false;

  constructor(
    private row: StoredServer,
    private readonly emitEvent: (serverId: string, event: ServerEvent) => void
  ) {
    this.serverId = row.id;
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
    this.fileAdapter = this.buildFileAdapter();
  }

  private buildFileAdapter(): FileAdapter | null {
    const remote = this.row.remote;
    if (!remote) return null;
    const secrets = getServerSecrets(this.serverId);

    // Optional local rootDir fallback (useful for local-loopback testing with RCON)
    if (remote.fileProtocol === 'none' && this.row.rootDir) {
      return new LocalFsAdapter(this.row.rootDir);
    }
    if (!remote.fileProtocol || remote.fileProtocol === 'none' || !remote.fileHost) {
      return null;
    }

    if (remote.fileProtocol === 'sftp') {
      return new SftpFileAdapter({
        host: remote.fileHost,
        port: remote.filePort || 22,
        username: remote.fileUser || '',
        password: secrets.filePassword,
        privateKey: secrets.sshPrivateKey,
        passphrase: secrets.sshPassphrase,
        remoteDir: remote.remoteDir || '/',
      });
    }

    return new FtpFileAdapter({
      host: remote.fileHost,
      port: remote.filePort || 21,
      username: remote.fileUser || '',
      password: secrets.filePassword,
      secure: remote.fileProtocol === 'ftps',
      remoteDir: remote.remoteDir || '/',
    });
  }

  getCapabilities(): ServerCapabilities {
    const hasRcon = Boolean(this.row.remote?.rconEnabled && this.row.remote?.rconHost);
    const hasFiles = Boolean(this.fileAdapter);
    return {
      console: hasFiles || hasRcon ? 'poll' : false,
      command: hasRcon,
      power: hasRcon ? 'stop-only' : false,
      files: hasFiles,
      metrics: true,
      backup: hasFiles ? 'file-by-file' : false,
    };
  }

  getStatus(): ServerStatus {
    return this.status;
  }

  getMetrics(): ServerMetrics {
    return { ...this.metrics };
  }

  getSnapshot(): ServerEvent {
    if (!this.active) {
      this.startPolling();
    }
    return {
      type: 'init',
      status: this.status,
      logs: [...this.logs],
      metrics: { ...this.metrics },
      lastError: null,
    };
  }

  getFileAdapter(): FileAdapter | null {
    return this.fileAdapter;
  }

  private appendLog(text: string, stream: 'stdout' | 'stderr' | 'system'): void {
    const line: ConsoleLine = { ts: Date.now(), text: stripAnsi(text), stream };
    this.logs.push(line);
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    }
    this.emitEvent(this.serverId, { type: 'log', line });
  }

  private setStatus(next: ServerStatus): void {
    if (this.status !== next) {
      this.status = next;
      this.emitEvent(this.serverId, { type: 'status', status: next });
    }
  }

  startPolling(): void {
    if (this.active) return;
    this.active = true;

    const pollPing = async () => {
      const host = this.row.remote?.host;
      if (!host) return;
      const ping = await pingMinecraftServer(host, this.row.port, 2000);
      if (ping) {
        this.setStatus('running');
        this.metrics.onlinePlayers = ping.onlinePlayers;
        this.metrics.maxPlayers = ping.maxPlayers;
        this.metrics.players = ping.players.map((p) => p.name);
      } else {
        this.setStatus('stopped');
        this.metrics.onlinePlayers = 0;
        this.metrics.players = [];
      }
      this.emitEvent(this.serverId, { type: 'metrics', metrics: { ...this.metrics } });
    };

    const pollLogTail = async () => {
      if (!this.fileAdapter) return;
      try {
        if (this.logOffset < 0) {
          const st = await this.fileAdapter.stat('logs/latest.log');
          if (!st) return;
          this.logOffset = Math.max(0, st.sizeBytes - 16384);
        }
        const res = await this.fileAdapter.readTail('logs/latest.log', this.logOffset);
        this.logOffset = res.newOffset;
        if (res.chunk) {
          for (const l of res.chunk.split(/\r?\n/)) {
            if (l.length > 0) this.appendLog(l, 'stdout');
          }
        }
      } catch {
        // ignore transient poll errors
      }
    };

    pollPing();
    pollLogTail();
    this.pingTimer = setInterval(pollPing, 5000);
    this.pollTimer = setInterval(pollLogTail, 3000);
  }

  async disconnect(): Promise<void> {
    this.active = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.fileAdapter?.close) {
      await this.fileAdapter.close();
    }
  }

  async start(): Promise<void> {
    throw new Error('Hosting này không hỗ trợ bật server từ xa. Hãy bật server trên trang quản lý của nhà cung cấp.');
  }

  async restart(): Promise<void> {
    throw new Error('Hosting này không hỗ trợ khởi động lại từ xa. Hãy dùng Stop rồi bật lại ở trang nhà cung cấp.');
  }

  async kill(): Promise<void> {
    throw new Error('Hosting này không hỗ trợ Kill từ xa. Hãy dùng trang quản lý của nhà cung cấp.');
  }

  async stop(): Promise<void> {
    this.appendLog('[Panel] Đang gửi lệnh "stop" qua RCON... (Lưu ý: để bật lại server, hãy dùng trang của nhà cung cấp)', 'system');
    await this.sendCommand('stop');
    this.setStatus('stopping');
  }

  async sendCommand(command: string): Promise<string> {
    const remote = this.row.remote;
    if (!remote?.rconEnabled || !remote.rconHost) {
      throw new Error('Server từ xa này chưa bật RCON.');
    }
    const secrets = getServerSecrets(this.serverId);
    const clean = command.replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return '';

    this.appendLog(`> ${clean}`, 'system');
    const { Rcon } = await import('rcon-client');
    const rcon = await Rcon.connect({
      host: remote.rconHost,
      port: remote.rconPort || 25575,
      password: secrets.rconPassword || '',
      timeout: 8000,
    });
    try {
      const response = await rcon.send(clean);
      const stripped = response.replace(/§[0-9a-fk-or]/gi, '').trim();
      if (stripped) {
        for (const line of stripped.split(/\r?\n/)) {
          this.appendLog(line, 'stdout');
        }
      }
      return stripped;
    } finally {
      await rcon.end().catch(() => {});
    }
  }
}
