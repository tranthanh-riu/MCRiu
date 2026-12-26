import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import type SftpClient from 'ssh2-sftp-client';
import { safeRemotePosixPath } from './remote-path.js';
import { fingerprintOf } from '../ssh-connection.js';
import type { FileAdapter, FileAdapterEntry, FileAdapterStat } from '../types.js';

export interface SftpConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  remoteDir: string;
  /** Dấu vân tay VPS đã lưu (SHA256:...), có thì bắt buộc khớp */
  expectedFingerprint?: string;
}

export class SftpFileAdapter implements FileAdapter {
  private client: SftpClient | null = null;
  private connecting: Promise<SftpClient> | null = null;

  constructor(
    private readonly cfg: SftpConfig,
    private readonly clientFactory?: () => SftpClient
  ) {}

  private async getClient(): Promise<SftpClient> {
    if (this.client) {
      return this.client;
    }
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const sftp = this.clientFactory
        ? this.clientFactory()
        : new ((await import('ssh2-sftp-client')).default)();
      await sftp.connect({
        host: this.cfg.host,
        port: this.cfg.port || 22,
        username: this.cfg.username,
        password: this.cfg.password,
        privateKey: this.cfg.privateKey,
        passphrase: this.cfg.passphrase,
        readyTimeout: 10000,
        ...(this.cfg.expectedFingerprint
          ? { hostVerifier: (key: Buffer) => fingerprintOf(key) === this.cfg.expectedFingerprint }
          : {}),
      } as Parameters<SftpClient['connect']>[0]);
      sftp.on('end', () => {
        if (this.client === sftp) this.client = null;
      });
      sftp.on('close', () => {
        if (this.client === sftp) this.client = null;
      });
      this.client = sftp;
      return sftp;
    })();

    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private resolve(relPath: string): string {
    return safeRemotePosixPath(this.cfg.remoteDir || '/', relPath);
  }

  async list(relDir: string): Promise<FileAdapterEntry[]> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(relDir);
    const items = await sftp.list(remotePath);
    const cleanDir = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return items.map((it) => ({
      name: it.name,
      relativePath: cleanDir ? `${cleanDir}/${it.name}` : it.name,
      isDirectory: it.type === 'd',
      sizeBytes: it.type === 'd' ? 0 : it.size,
      modifiedAt: new Date(it.modifyTime || Date.now()).toISOString(),
    }));
  }

  async read(relPath: string): Promise<Buffer> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(relPath);
    const result = await sftp.get(remotePath);
    if (Buffer.isBuffer(result)) return result;
    return Buffer.from(String(result));
  }

  async readText(relPath: string): Promise<string> {
    const buf = await this.read(relPath);
    return buf.toString('utf8');
  }

  async readTail(relPath: string, fromByte: number): Promise<{ chunk: string; newOffset: number; totalSize: number }> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(relPath);
    const st = await sftp.stat(remotePath).catch(() => null);
    if (!st) return { chunk: '', newOffset: 0, totalSize: 0 };

    const totalSize = st.size;
    const start = fromByte > totalSize ? Math.max(0, totalSize - 16384) : Math.max(0, fromByte);
    if (start >= totalSize) return { chunk: '', newOffset: totalSize, totalSize };

    const end = Math.min(totalSize - 1, start + 64 * 1024 - 1);
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    });

    await sftp.get(remotePath, sink, { readStreamOptions: { start, end } });
    const buf = Buffer.concat(chunks);
    return {
      chunk: buf.toString('utf8'),
      newOffset: start + buf.length,
      totalSize,
    };
  }

  async write(relPath: string, data: Buffer | string): Promise<void> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(relPath);
    const parent = path.posix.dirname(remotePath);
    if (parent && parent !== '/') {
      await sftp.mkdir(parent, true).catch(() => {});
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    await sftp.put(buf, remotePath);
  }

  async upload(localPath: string, remoteRelPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(remoteRelPath);
    const parent = path.posix.dirname(remotePath);
    if (parent && parent !== '/') {
      await sftp.mkdir(parent, true).catch(() => {});
    }
    await sftp.fastPut(localPath, remotePath, {
      step: (transferred, _chunk, total) => {
        if (onProgress && total > 0) {
          onProgress(Math.min(100, Math.round((transferred / total) * 100)));
        }
      },
    });
    if (onProgress) onProgress(100);
  }

  async download(remoteRelPath: string, localPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(remoteRelPath);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await sftp.fastGet(remotePath, localPath, {
      step: (transferred, _chunk, total) => {
        if (onProgress && total > 0) {
          onProgress(Math.min(100, Math.round((transferred / total) * 100)));
        }
      },
    });
    if (onProgress) onProgress(100);
  }

  async delete(relPath: string): Promise<void> {
    const sftp = await this.getClient();
    const remotePath = this.resolve(relPath);
    const st = await sftp.stat(remotePath).catch(() => null);
    if (!st) return;
    if (st.isDirectory) {
      await sftp.rmdir(remotePath, true);
    } else {
      await sftp.delete(remotePath);
    }
  }

  async rename(fromRel: string, toRel: string): Promise<void> {
    const sftp = await this.getClient();
    const src = this.resolve(fromRel);
    const dest = this.resolve(toRel);
    await sftp.rename(src, dest);
  }

  async mkdir(relPath: string): Promise<void> {
    const sftp = await this.getClient();
    await sftp.mkdir(this.resolve(relPath), true);
  }

  async stat(relPath: string): Promise<FileAdapterStat | null> {
    const sftp = await this.getClient();
    const st = await sftp.stat(this.resolve(relPath)).catch(() => null);
    if (!st) return null;
    return {
      isDirectory: Boolean(st.isDirectory),
      sizeBytes: st.isDirectory ? 0 : st.size,
      modifiedAt: new Date(st.modifyTime || Date.now()).toISOString(),
    };
  }

  async exists(relPath: string): Promise<boolean> {
    const sftp = await this.getClient();
    const res = await sftp.exists(this.resolve(relPath));
    return Boolean(res);
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.end().catch(() => {});
      this.client = null;
    }
  }
}
