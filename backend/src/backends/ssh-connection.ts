/**
 * Kết nối SSH tới VPS: chạy lệnh, đọc log liên tục, kiểm tra dấu vân tay máy chủ (chống giả mạo).
 */
import crypto from 'node:crypto';
import type { Client, ClientChannel, ConnectConfig } from 'ssh2';

export interface SshAuth {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  /** Dấu vân tay đã lưu (SHA256:...). Có thì bắt buộc khớp, không có thì chấp nhận lần đầu. */
  expectedFingerprint?: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class SshHostKeyMismatchError extends Error {
  constructor(public readonly expected: string, public readonly actual: string) {
    super(
      `Dấu vân tay của VPS đã thay đổi (đã lưu ${expected}, giờ là ${actual}). ` +
        'Có thể VPS vừa được cài lại, hoặc có người đang giả mạo. Nếu bạn chắc chắn VPS vừa cài lại, hãy xoá server này khỏi app rồi kết nối lại.'
    );
  }
}

export function fingerprintOf(key: Buffer): string {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** Đặt chuỗi vào trong '...' cho shell POSIX an toàn */
export function shQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function friendlySshError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (err instanceof SshHostKeyMismatchError) return raw;
  const code = (err as { code?: unknown } | null)?.code;
  const msg = typeof code === 'string' ? `${code} ${raw}` : raw;
  if (/All configured authentication methods failed|authentication/i.test(msg)) {
    return 'Sai tên đăng nhập, mật khẩu hoặc khoá SSH.';
  }
  if (/ECONNREFUSED/i.test(msg)) return 'VPS từ chối kết nối: sai cổng SSH hoặc dịch vụ SSH chưa chạy.';
  if (/ETIMEDOUT|Timed out|timeout/i.test(msg)) return 'Hết thời gian kết nối: kiểm tra địa chỉ IP, cổng và tường lửa của VPS.';
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) return 'Không tìm thấy địa chỉ VPS: kiểm tra lại IP hoặc tên miền.';
  if (/Cannot parse privateKey|Unsupported key format|passphrase/i.test(msg)) {
    return 'Khoá SSH không đọc được: kiểm tra file khoá và mật khẩu khoá (passphrase).';
  }
  return raw;
}

export class SshConnection {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  /** Dấu vân tay thấy được ở lần kết nối gần nhất */
  lastFingerprint: string | null = null;

  constructor(
    private readonly auth: SshAuth,
    private readonly clientFactory?: () => Client
  ) {}

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const client = this.clientFactory ? this.clientFactory() : new (await import('ssh2')).Client();
      let mismatch: SshHostKeyMismatchError | null = null;
      const cfg: ConnectConfig = {
        host: this.auth.host,
        port: this.auth.port || 22,
        username: this.auth.username,
        password: this.auth.password || undefined,
        privateKey: this.auth.privateKey || undefined,
        passphrase: this.auth.passphrase || undefined,
        readyTimeout: 15_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        hostVerifier: (key: Buffer) => {
          const fp = fingerprintOf(key);
          this.lastFingerprint = fp;
          if (this.auth.expectedFingerprint && this.auth.expectedFingerprint !== fp) {
            mismatch = new SshHostKeyMismatchError(this.auth.expectedFingerprint, fp);
            return false;
          }
          return true;
        },
      };
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(mismatch ?? err);
        client.once('ready', () => {
          client.off('error', onError);
          resolve();
        });
        client.once('error', onError);
        client.connect(cfg);
      });
      const drop = () => {
        if (this.client === client) this.client = null;
      };
      client.on('close', drop);
      client.on('end', drop);
      client.on('error', drop);
      this.client = client;
      return client;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  /** Chạy một lệnh (qua sh) và chờ kết thúc */
  async exec(command: string, opts?: { timeoutMs?: number; stdin?: string }): Promise<ExecResult> {
    const client = await this.getClient();
    return new Promise<ExecResult>((resolve, reject) => {
      client.exec(command, (err, stream) => {
        if (err) return reject(err);
        let stdout = '';
        let stderr = '';
        let timer: NodeJS.Timeout | null = null;
        if (opts?.timeoutMs) {
          timer = setTimeout(() => {
            stream.close();
            reject(new Error(`Lệnh trên VPS chạy quá ${Math.round(opts.timeoutMs! / 1000)} giây.`));
          }, opts.timeoutMs);
        }
        stream.on('data', (d: Buffer) => {
          stdout += d.toString('utf8');
          if (stdout.length > 4_000_000) stdout = stdout.slice(-2_000_000);
        });
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8');
          if (stderr.length > 1_000_000) stderr = stderr.slice(-500_000);
        });
        stream.on('close', (code: number | null) => {
          if (timer) clearTimeout(timer);
          resolve({ code: code ?? 0, stdout, stderr });
        });
        if (opts?.stdin !== undefined) stream.end(opts.stdin);
      });
    });
  }

  /** Chạy lệnh và nhận output liên tục (vd. tail -F). Trả về hàm để dừng. */
  async stream(command: string, onLine: (line: string) => void, onEnd?: () => void): Promise<() => void> {
    const client = await this.getClient();
    return new Promise((resolve, reject) => {
      client.exec(command, (err, channel: ClientChannel) => {
        if (err) return reject(err);
        let buf = '';
        const feed = (d: Buffer) => {
          buf += d.toString('utf8');
          const parts = buf.split(/\r?\n/);
          buf = parts.pop() ?? '';
          for (const p of parts) onLine(p);
        };
        channel.on('data', feed);
        channel.stderr.on('data', feed);
        channel.on('close', () => onEnd?.());
        resolve(() => {
          try {
            channel.signal('KILL');
          } catch {
            // ignore
          }
          channel.close();
        });
      });
    });
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = null;
    c?.end();
  }
}
