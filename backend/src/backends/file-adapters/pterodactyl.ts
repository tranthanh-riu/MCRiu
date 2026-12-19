import fs from 'node:fs';
import path from 'node:path';
import { downloadFile } from '../../utils/http.js';
import { safeRemotePosixPath } from './remote-path.js';
import { PterodactylClient } from '../pterodactyl-client.js';
import type { FileAdapter, FileAdapterEntry, FileAdapterStat } from '../types.js';

export class PterodactylFileAdapter implements FileAdapter {
  constructor(
    private readonly client: PterodactylClient,
    private readonly panelServerId: string
  ) {}

  private resolve(relPath: string): string {
    return safeRemotePosixPath('/', relPath);
  }

  async list(relDir: string): Promise<FileAdapterEntry[]> {
    const dir = this.resolve(relDir);
    const items = await this.client.listFiles(this.panelServerId, dir);
    const cleanDir = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return items.map((it) => ({
      name: it.name,
      relativePath: cleanDir ? `${cleanDir}/${it.name}` : it.name,
      isDirectory: !it.isFile,
      sizeBytes: it.isFile ? it.size : 0,
      modifiedAt: it.modifiedAt,
    }));
  }

  async read(relPath: string): Promise<Buffer> {
    const full = this.resolve(relPath);
    try {
      const url = await this.client.getDownloadUrl(this.panelServerId, full);
      const res = await fetch(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
    } catch {
      // fallback to text contents endpoint
    }
    const text = await this.client.getFileContents(this.panelServerId, full);
    return Buffer.from(text, 'utf8');
  }

  async readText(relPath: string): Promise<string> {
    return this.client.getFileContents(this.panelServerId, this.resolve(relPath));
  }

  async readTail(relPath: string, fromByte: number): Promise<{ chunk: string; newOffset: number; totalSize: number }> {
    const text = await this.readText(relPath).catch(() => '');
    const buf = Buffer.from(text, 'utf8');
    const start = fromByte > buf.length ? Math.max(0, buf.length - 16384) : Math.max(0, fromByte);
    return {
      chunk: buf.subarray(start).toString('utf8'),
      newOffset: buf.length,
      totalSize: buf.length,
    };
  }

  async write(relPath: string, data: Buffer | string): Promise<void> {
    await this.client.writeFile(this.panelServerId, this.resolve(relPath), data);
  }

  async upload(localPath: string, remoteRelPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const full = this.resolve(remoteRelPath);
    const dir = path.posix.dirname(full);
    const fileName = path.posix.basename(full);
    if (dir && dir !== '/') {
      const parts = dir.replace(/^\/+/, '').split('/');
      let acc = '/';
      for (const p of parts) {
        await this.client.createFolder(this.panelServerId, acc, p).catch(() => {});
        acc = acc === '/' ? `/${p}` : `${acc}/${p}`;
      }
    }
    await this.client.uploadFile(this.panelServerId, dir, localPath, fileName);
    if (onProgress) onProgress(100);
  }

  async download(remoteRelPath: string, localPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const full = this.resolve(remoteRelPath);
    const url = await this.client.getDownloadUrl(this.panelServerId, full);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await downloadFile(url, localPath, (dl, total) => {
      if (onProgress && total) onProgress(Math.min(100, Math.round((dl / total) * 100)));
    });
    if (onProgress) onProgress(100);
  }

  async delete(relPath: string): Promise<void> {
    const full = this.resolve(relPath);
    const dir = path.posix.dirname(full);
    const name = path.posix.basename(full);
    await this.client.deleteFiles(this.panelServerId, dir, [name]);
  }

  async rename(fromRel: string, toRel: string): Promise<void> {
    const src = this.resolve(fromRel);
    const dest = this.resolve(toRel);
    const srcDir = path.posix.dirname(src);
    const srcName = path.posix.basename(src);
    const relDest = path.posix.relative(srcDir, dest);
    await this.client.renameFile(this.panelServerId, srcDir, srcName, relDest);
  }

  async mkdir(relPath: string): Promise<void> {
    const full = this.resolve(relPath);
    const dir = path.posix.dirname(full);
    const name = path.posix.basename(full);
    await this.client.createFolder(this.panelServerId, dir, name);
  }

  async stat(relPath: string): Promise<FileAdapterStat | null> {
    const full = this.resolve(relPath);
    if (full === '/') {
      return { isDirectory: true, sizeBytes: 0, modifiedAt: new Date().toISOString() };
    }
    const dir = path.posix.dirname(full);
    const name = path.posix.basename(full);
    const items = await this.client.listFiles(this.panelServerId, dir).catch(() => []);
    const found = items.find((i) => i.name === name);
    if (!found) return null;
    return {
      isDirectory: !found.isFile,
      sizeBytes: found.isFile ? found.size : 0,
      modifiedAt: found.modifiedAt,
    };
  }

  async exists(relPath: string): Promise<boolean> {
    return (await this.stat(relPath)) !== null;
  }
}
