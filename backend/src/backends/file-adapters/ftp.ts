import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { Client as FtpClient } from 'basic-ftp';
import { safeRemotePosixPath } from './remote-path.js';
import type { FileAdapter, FileAdapterEntry, FileAdapterStat } from '../types.js';

export interface FtpConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  secure: boolean; // true = FTPS, false = FTP
  remoteDir: string;
}

export class FtpFileAdapter implements FileAdapter {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly cfg: FtpConfig,
    private readonly clientFactory?: () => FtpClient
  ) {}

  private withClient<T>(fn: (client: FtpClient) => Promise<T>): Promise<T> {
    const run = async () => {
      const client = this.clientFactory
        ? this.clientFactory()
        : new ((await import('basic-ftp')).Client)(10000);
      try {
        await client.access({
          host: this.cfg.host,
          port: this.cfg.port || 21,
          user: this.cfg.username,
          password: this.cfg.password || '',
          secure: this.cfg.secure,
          secureOptions: this.cfg.secure ? { rejectUnauthorized: false } : undefined,
        });
        return await fn(client);
      } finally {
        client.close();
      }
    };
    const next = this.lock.then(run, run);
    this.lock = next.catch(() => {});
    return next;
  }

  private resolve(relPath: string): string {
    return safeRemotePosixPath(this.cfg.remoteDir || '/', relPath);
  }

  async list(relDir: string): Promise<FileAdapterEntry[]> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(relDir);
      const items = await client.list(remotePath);
      const cleanDir = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      return items
        .filter((it) => it.name !== '.' && it.name !== '..')
        .map((it) => ({
          name: it.name,
          relativePath: cleanDir ? `${cleanDir}/${it.name}` : it.name,
          isDirectory: it.type === 2,
          sizeBytes: it.type === 2 ? 0 : it.size,
          modifiedAt: (it.modifiedAt || new Date()).toISOString(),
        }));
    });
  }

  async read(relPath: string): Promise<Buffer> {
    return this.withClient(async (client) => {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.from(chunk));
          cb();
        },
      });
      await client.downloadTo(sink, this.resolve(relPath));
      return Buffer.concat(chunks);
    });
  }

  async readText(relPath: string): Promise<string> {
    const buf = await this.read(relPath);
    return buf.toString('utf8');
  }

  async readTail(relPath: string, fromByte: number): Promise<{ chunk: string; newOffset: number; totalSize: number }> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(relPath);
      const totalSize = await client.size(remotePath).catch(() => 0);
      if (totalSize <= 0) return { chunk: '', newOffset: 0, totalSize: 0 };

      const start = fromByte > totalSize ? Math.max(0, totalSize - 16384) : Math.max(0, fromByte);
      if (start >= totalSize) return { chunk: '', newOffset: totalSize, totalSize };

      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.from(chunk));
          cb();
        },
      });
      // Uses FTP REST <start> when supported by server
      await client.downloadTo(sink, remotePath, start);
      const buf = Buffer.concat(chunks);
      return {
        chunk: buf.toString('utf8'),
        newOffset: start + buf.length,
        totalSize,
      };
    });
  }

  async write(relPath: string, data: Buffer | string): Promise<void> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(relPath);
      const parent = path.posix.dirname(remotePath);
      if (parent && parent !== '/') {
        await client.ensureDir(parent).catch(() => {});
      }
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      await client.uploadFrom(Readable.from(buf), remotePath);
    });
  }

  async upload(localPath: string, remoteRelPath: string, onProgress?: (pct: number) => void): Promise<void> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(remoteRelPath);
      const parent = path.posix.dirname(remotePath);
      if (parent && parent !== '/') {
        await client.ensureDir(parent).catch(() => {});
      }
      const totalSize = fs.statSync(localPath).size;
      if (onProgress && totalSize > 0) {
        client.trackProgress((info) => {
          onProgress(Math.min(100, Math.round((info.bytes / totalSize) * 100)));
        });
      }
      await client.uploadFrom(localPath, remotePath);
      client.trackProgress();
      if (onProgress) onProgress(100);
    });
  }

  async download(remoteRelPath: string, localPath: string, onProgress?: (pct: number) => void): Promise<void> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(remoteRelPath);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      const totalSize = await client.size(remotePath).catch(() => 0);
      if (onProgress && totalSize > 0) {
        client.trackProgress((info) => {
          onProgress(Math.min(100, Math.round((info.bytes / totalSize) * 100)));
        });
      }
      await client.downloadTo(localPath, remotePath);
      client.trackProgress();
      if (onProgress) onProgress(100);
    });
  }

  async delete(relPath: string): Promise<void> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(relPath);
      try {
        await client.remove(remotePath);
      } catch {
        await client.removeDir(remotePath);
      }
    });
  }

  async rename(fromRel: string, toRel: string): Promise<void> {
    return this.withClient(async (client) => {
      await client.rename(this.resolve(fromRel), this.resolve(toRel));
    });
  }

  async mkdir(relPath: string): Promise<void> {
    return this.withClient(async (client) => {
      await client.ensureDir(this.resolve(relPath));
    });
  }

  async stat(relPath: string): Promise<FileAdapterStat | null> {
    return this.withClient(async (client) => {
      const remotePath = this.resolve(relPath);
      const size = await client.size(remotePath).catch(() => -1);
      if (size >= 0) {
        return { isDirectory: false, sizeBytes: size, modifiedAt: new Date().toISOString() };
      }
      try {
        await client.list(remotePath);
        return { isDirectory: true, sizeBytes: 0, modifiedAt: new Date().toISOString() };
      } catch {
        return null;
      }
    });
  }

  async exists(relPath: string): Promise<boolean> {
    const st = await this.stat(relPath);
    return st !== null;
  }
}
