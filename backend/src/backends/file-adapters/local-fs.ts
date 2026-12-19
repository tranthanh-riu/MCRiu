import fs from 'node:fs';
import path from 'node:path';
import { safeResolve } from '../../utils/path-guard.js';
import type { FileAdapter, FileAdapterEntry, FileAdapterStat } from '../types.js';

export class LocalFsAdapter implements FileAdapter {
  constructor(private readonly rootDir: string) {}

  async list(relDir: string): Promise<FileAdapterEntry[]> {
    const targetDir = safeResolve(this.rootDir, relDir || '.');
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      return [];
    }
    const entries: FileAdapterEntry[] = [];
    for (const e of fs.readdirSync(targetDir, { withFileTypes: true })) {
      const full = path.join(targetDir, e.name);
      let sizeBytes = 0;
      let modifiedAt = new Date().toISOString();
      try {
        const st = fs.statSync(full);
        sizeBytes = e.isDirectory() ? 0 : st.size;
        modifiedAt = st.mtime.toISOString();
      } catch {
        // ignore locked files
      }
      entries.push({
        name: e.name,
        relativePath: path.relative(this.rootDir, full).replace(/\\/g, '/'),
        isDirectory: e.isDirectory(),
        sizeBytes,
        modifiedAt,
      });
    }
    return entries;
  }

  async read(relPath: string): Promise<Buffer> {
    const full = safeResolve(this.rootDir, relPath);
    return fs.readFileSync(full);
  }

  async readText(relPath: string): Promise<string> {
    const full = safeResolve(this.rootDir, relPath);
    return fs.readFileSync(full, 'utf8');
  }

  async readTail(relPath: string, fromByte: number): Promise<{ chunk: string; newOffset: number; totalSize: number }> {
    const full = safeResolve(this.rootDir, relPath);
    if (!fs.existsSync(full)) return { chunk: '', newOffset: 0, totalSize: 0 };
    const st = fs.statSync(full);
    const totalSize = st.size;
    // File rotated / truncated -> start from last 16KB
    const start = fromByte > totalSize ? Math.max(0, totalSize - 16384) : Math.max(0, fromByte);
    if (start >= totalSize) return { chunk: '', newOffset: totalSize, totalSize };
    const len = Math.min(totalSize - start, 64 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(full, 'r');
    try {
      fs.readSync(fd, buf, 0, len, start);
    } finally {
      fs.closeSync(fd);
    }
    return { chunk: buf.toString('utf8'), newOffset: start + len, totalSize };
  }

  async write(relPath: string, data: Buffer | string): Promise<void> {
    const full = safeResolve(this.rootDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
  }

  async upload(localPath: string, remoteRelPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const dest = safeResolve(this.rootDir, remoteRelPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(localPath, dest);
    if (onProgress) onProgress(100);
  }

  async download(remoteRelPath: string, localPath: string, onProgress?: (pct: number) => void): Promise<void> {
    const src = safeResolve(this.rootDir, remoteRelPath);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.copyFileSync(src, localPath);
    if (onProgress) onProgress(100);
  }

  async delete(relPath: string): Promise<void> {
    const full = safeResolve(this.rootDir, relPath);
    if (full === path.resolve(this.rootDir)) {
      throw new Error('Không thể xóa thư mục gốc của server.');
    }
    fs.rmSync(full, { recursive: true, force: true });
  }

  async rename(fromRel: string, toRel: string): Promise<void> {
    const src = safeResolve(this.rootDir, fromRel);
    const dest = safeResolve(this.rootDir, toRel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
  }

  async mkdir(relPath: string): Promise<void> {
    const full = safeResolve(this.rootDir, relPath);
    fs.mkdirSync(full, { recursive: true });
  }

  async stat(relPath: string): Promise<FileAdapterStat | null> {
    const full = safeResolve(this.rootDir, relPath);
    if (!fs.existsSync(full)) return null;
    const st = fs.statSync(full);
    return {
      isDirectory: st.isDirectory(),
      sizeBytes: st.isDirectory() ? 0 : st.size,
      modifiedAt: st.mtime.toISOString(),
    };
  }

  async exists(relPath: string): Promise<boolean> {
    const full = safeResolve(this.rootDir, relPath);
    return fs.existsSync(full);
  }
}
