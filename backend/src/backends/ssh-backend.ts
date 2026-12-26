/**
 * Server Minecraft chạy trên VPS, điều khiển qua SSH.
 * Console: tail -F .mcriu/console.log (trực tiếp). Lệnh: ghi vào FIFO .mcriu/in.
 * Tệp/mod: SFTP cùng tài khoản SSH.
 */
import type { StoredServer } from '../db/store.js';
import { getServerSecrets } from '../db/secrets.js';
import { pingMinecraftServer } from '../utils/mc-ping.js';
import { SftpFileAdapter } from './file-adapters/sftp.js';
import type { FileAdapter, ServerBackend, ServerCapabilities } from './types.js';
import type { ConsoleLine, ServerEvent, ServerMetrics, ServerStatus } from '../services/server-manager.js';
import { stripAnsi } from '../services/console-parser.js';
import { friendlySshError, shQuote, SshConnection } from './ssh-connection.js';
import {
  buildCleanupScript,
  buildKillScript,
  buildSendScript,
  buildStartScript,
  buildStatusScript,
  buildTermScript,
  parseStatusOutput,
} from './ssh-provision.js';

const MAX_LOG_LINES = 1000;
const POLL_MS = 4000;

export class SshBackend implements ServerBackend {
  readonly serverId: string;
  readonly kind = 'ssh' as const;

  private readonly conn: SshConnection;
  private readonly fileAdapter: SftpFileAdapter;
  private readonly dir: string;

  private status: ServerStatus = 'stopped';
  private logs: ConsoleLine[] = [];
  private metrics: ServerMetrics;
  private lastError: string | null = null;
  private active = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private stopStream: (() => void) | null = null;
  private streamRetry: NodeJS.Timeout | null = null;
  private stopRequested = false;
  private sawDone = false;
  private lastTicks: { ticks: number; at: number } | null = null;
  private polling = false;
  /** Tăng mỗi lần bật/tắt: kết quả kiểm tra trạng thái gửi đi trước đó sẽ bị bỏ qua */
  private actionGen = 0;
  /** Không kết luận "crash" trong vài giây ngay sau khi bấm Bật */
  private graceUntil = 0;

  constructor(
    private readonly row: StoredServer,
    private readonly emitEvent: (serverId: string, event: ServerEvent) => void,
    connFactory?: (row: StoredServer) => SshConnection
  ) {
    this.serverId = row.id;
    const remote = row.remote || { host: '' };
    this.dir = remote.remoteDir || '';
    const secrets = getServerSecrets(row.id);
    const auth = {
      host: remote.sshHost || remote.host,
      port: remote.sshPort || 22,
      username: remote.sshUser || '',
      password: secrets.filePassword,
      privateKey: secrets.sshPrivateKey,
      passphrase: secrets.sshPassphrase,
      expectedFingerprint: remote.sshHostFingerprint,
    };
    this.conn = connFactory ? connFactory(row) : new SshConnection(auth);
    this.fileAdapter = new SftpFileAdapter({
      host: auth.host,
      port: auth.port,
      username: auth.username,
      password: auth.password,
      privateKey: auth.privateKey,
      passphrase: auth.passphrase,
      remoteDir: this.dir || '/',
      expectedFingerprint: auth.expectedFingerprint,
    });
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
    return { console: 'stream', command: true, power: 'full', files: true, metrics: true, backup: 'remote-archive' };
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

  getConnection(): SshConnection {
    return this.conn;
  }

  getRemoteDir(): string {
    return this.dir;
  }

  getSnapshot(): ServerEvent {
    if (!this.active) this.connect().catch(() => {});
    return {
      type: 'init',
      status: this.status,
      logs: [...this.logs],
      metrics: { ...this.metrics },
      lastError: this.lastError,
    };
  }

  private appendLog(text: string, stream: 'stdout' | 'stderr' | 'system'): void {
    const line: ConsoleLine = { ts: Date.now(), text: stripAnsi(text), stream };
    this.logs.push(line);
    if (this.logs.length > MAX_LOG_LINES) this.logs.splice(0, this.logs.length - MAX_LOG_LINES);
    this.emitEvent(this.serverId, { type: 'log', line });
  }

  private setStatus(next: ServerStatus, error: string | null = null): void {
    if (this.status === next && error === this.lastError) return;
    this.status = next;
    this.lastError = error;
    this.emitEvent(this.serverId, { type: 'status', status: next, lastError: error } as ServerEvent);
  }

  async connect(): Promise<void> {
    if (this.active) return;
    this.active = true;
    await this.poll();
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    void this.openLogStream();
  }

  private async openLogStream(): Promise<void> {
    if (!this.active || this.stopStream) return;
    const cmd = `cd ${shQuote(this.dir)} && mkdir -p .mcriu && touch .mcriu/console.log && exec tail -n 150 -F .mcriu/console.log`;
    try {
      let first = true;
      this.stopStream = await this.conn.stream(
        cmd,
        (line) => {
          if (first) {
            first = false;
          }
          if (/^tail: /.test(line)) return;
          this.appendLog(line, 'stdout');
          if (/\bDone \(\d+[.,]?\d*s\)!/.test(line)) {
            this.sawDone = true;
            if (this.status === 'starting') this.setStatus('running');
          }
        },
        () => {
          this.stopStream = null;
          if (this.active) this.streamRetry = setTimeout(() => void this.openLogStream(), 5000);
        }
      );
    } catch (err) {
      this.stopStream = null;
      this.lastError = friendlySshError(err);
      if (this.active) this.streamRetry = setTimeout(() => void this.openLogStream(), 8000);
    }
  }

  /** Hỏi VPS trạng thái tiến trình + CPU/RAM; ping game để lấy số người chơi */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    const gen = this.actionGen;
    try {
      const res = await this.conn.exec(`sh -c ${shQuote(buildStatusScript(this.dir, this.serverId))}`, { timeoutMs: 15_000 });
      if (gen !== this.actionGen) return; // vừa bấm Bật/Tắt trong lúc chờ: kết quả này đã cũ
      const st = parseStatusOutput(res.stdout);
      if (st.state === 'RUN') {
        if (this.status === 'stopped' || this.status === 'crashed' || this.status === 'error') {
          this.setStatus(this.sawDone ? 'running' : 'starting');
        }
        if (st.ticks !== null) {
          const now = Date.now();
          if (this.lastTicks) {
            const dt = (now - this.lastTicks.at) / 1000;
            const used = (st.ticks - this.lastTicks.ticks) / st.hz;
            if (dt > 0) this.metrics.cpuPercent = Math.max(0, Math.min(100, Math.round((used / dt / st.ncpu) * 1000) / 10));
          }
          this.lastTicks = { ticks: st.ticks, at: now };
        }
        this.metrics.memoryMb = st.rssKb ? Math.round(st.rssKb / 1024) : 0;
        this.metrics.uptimeSeconds = st.uptimeSec ?? 0;
        if (this.status === 'starting' || this.status === 'running') {
          const host = this.row.remote?.host || this.row.remote?.sshHost || '';
          const ping = host ? await pingMinecraftServer(host, this.row.port, 2500) : null;
          if (ping) {
            if (this.status === 'starting') this.setStatus('running');
            this.metrics.onlinePlayers = ping.onlinePlayers;
            this.metrics.maxPlayers = ping.maxPlayers;
            this.metrics.players = ping.players.map((p) => p.name);
          }
        }
      } else {
        if (this.status === 'starting' && Date.now() < this.graceUntil) return;
        if (this.status === 'running' || this.status === 'starting' || this.status === 'stopping') {
          const crashed = !this.stopRequested;
          const clean = await this.conn
            .exec(`sh -c ${shQuote(buildCleanupScript(this.dir, this.serverId))}`)
            .catch(() => null);
          if (clean?.stdout.includes('ALIVE')) return; // java vẫn sống, lần kiểm tra sau sẽ thấy
          this.appendLog(crashed ? '[Panel] Server trên VPS đã dừng bất ngờ.' : '[Panel] Server trên VPS đã tắt.', 'system');
          this.setStatus(crashed ? 'crashed' : 'stopped', crashed ? 'Server trên VPS đã dừng bất ngờ, xem console để biết lý do.' : null);
        }
        this.stopRequested = false;
        this.sawDone = false;
        this.lastTicks = null;
        this.metrics = { ...this.metrics, cpuPercent: 0, memoryMb: 0, onlinePlayers: 0, players: [], uptimeSeconds: 0 };
        if (st.state === 'NODIR' && this.status !== 'error') {
          this.setStatus('error', `Không thấy thư mục server trên VPS: ${this.dir}`);
        }
      }
      this.emitEvent(this.serverId, { type: 'metrics', metrics: { ...this.metrics } });
    } catch (err) {
      const msg = friendlySshError(err);
      if (msg !== this.lastError) {
        this.lastError = msg;
        this.appendLog(`[Panel] Mất kết nối VPS: ${msg}`, 'system');
      }
    } finally {
      this.polling = false;
    }
  }

  async start(): Promise<void> {
    const remote = this.row.remote;
    if (!remote?.sshJavaPath) throw new Error('Chưa có Java trên VPS cho server này. Hãy kết nối lại bằng trình hướng dẫn VPS.');
    if (!this.row.jarFile) throw new Error('Chưa biết file .jar để chạy server trên VPS.');
    this.stopRequested = false;
    this.sawDone = false;
    this.actionGen++;
    this.graceUntil = Date.now() + 20_000;
    this.setStatus('starting');
    this.appendLog('[Panel] Đang bật server trên VPS...', 'system');
    const script = buildStartScript({
      dir: this.dir,
      javaPath: remote.sshJavaPath,
      jarFile: this.row.jarFile,
      minRamMb: this.row.minRamMb,
      maxRamMb: this.row.maxRamMb,
      jvmArgs: this.row.jvmArgs || '',
      serverId: this.serverId,
    });
    try {
      const res = await this.conn.exec(`sh -c ${shQuote(script)}`, { timeoutMs: 120_000 });
      if (res.code !== 0 || !/STARTED|ALREADY/.test(res.stdout)) {
        throw new Error((res.stderr || res.stdout).trim().slice(-300) || 'không rõ lỗi');
      }
    } catch (err) {
      const msg = `Không bật được server trên VPS: ${friendlySshError(err)}`;
      this.setStatus('error', msg);
      throw new Error(msg);
    }
    if (!this.active) await this.connect();
    else void this.openLogStream();
  }

  async sendCommand(command: string): Promise<string> {
    const clean = command.replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return '';
    const res = await this.conn.exec(`sh -c ${shQuote(buildSendScript(this.dir, clean, this.serverId))}`, {
      timeoutMs: 15_000,
    });
    if (res.stdout.includes('NOFIFO')) {
      throw new Error('Server trên VPS đang chạy nhưng mất đường gửi lệnh. Bấm Tắt rồi Bật lại để khôi phục.');
    }
    if (!res.stdout.includes('SENT')) throw new Error('Server trên VPS chưa chạy, không thể gửi lệnh.');
    this.appendLog(`> ${clean}`, 'system');
    return '';
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    this.actionGen++;
    this.setStatus('stopping');
    this.appendLog('[Panel] Đang gửi lệnh "stop" để tắt server an toàn...', 'system');
    try {
      await this.sendCommand('stop');
    } catch {
      // không gửi được lệnh (mất FIFO): tắt bằng SIGTERM, Minecraft vẫn lưu world
      const res = await this.conn.exec(`sh -c ${shQuote(buildTermScript(this.dir, this.serverId))}`, { timeoutMs: 15_000 });
      if (!res.stdout.includes('TERMED')) {
        this.stopRequested = false;
        await this.poll();
        return;
      }
      this.appendLog('[Panel] Đã gửi tín hiệu tắt (SIGTERM) cho server.', 'system');
    }
  }

  private async waitUntilStopped(timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const res = await this.conn.exec(`sh -c ${shQuote(buildStatusScript(this.dir, this.serverId))}`).catch(() => null);
      if (res && parseStatusOutput(res.stdout).state !== 'RUN') return true;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  async restart(): Promise<void> {
    if (this.status === 'running' || this.status === 'starting') {
      await this.stop();
      const ok = await this.waitUntilStopped(90_000);
      if (!ok) throw new Error('Server trên VPS chưa tắt sau 90 giây. Thử lại hoặc dùng Buộc tắt.');
      await this.poll();
    }
    await this.start();
  }

  async kill(): Promise<void> {
    this.stopRequested = true;
    this.actionGen++;
    await this.conn.exec(`sh -c ${shQuote(buildKillScript(this.dir, this.serverId))}`, { timeoutMs: 15_000 });
    this.appendLog('[Panel] Đã buộc tắt server trên VPS.', 'system');
    this.setStatus('stopped');
  }

  async disconnect(): Promise<void> {
    this.active = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.streamRetry) clearTimeout(this.streamRetry);
    this.pollTimer = null;
    this.streamRetry = null;
    this.stopStream?.();
    this.stopStream = null;
    await this.fileAdapter.close?.().catch(() => {});
    await this.conn.close();
  }
}
