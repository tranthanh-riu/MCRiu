import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Readable, Writable } from 'node:stream';
import { FileType } from 'basic-ftp';
import { LocalFsAdapter } from '../backend/src/backends/file-adapters/local-fs.js';
import { SftpFileAdapter } from '../backend/src/backends/file-adapters/sftp.js';
import { FtpFileAdapter } from '../backend/src/backends/file-adapters/ftp.js';
import { PterodactylFileAdapter } from '../backend/src/backends/file-adapters/pterodactyl.js';
import { PterodactylClient } from '../backend/src/backends/pterodactyl-client.js';
import { PterodactylMockServer } from './mocks/pterodactyl-mock.js';

// ---------- 1. LocalFsAdapter (real filesystem) ----------
test('LocalFsAdapter CRUD, readTail, upload/download, and traversal blocking', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-localfs-'));
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-localfs-ext-'));
  try {
    const adapter = new LocalFsAdapter(root);
    await adapter.mkdir('plugins');
    await adapter.write('plugins/config.yml', 'enabled: true\n');
    assert.equal(await adapter.exists('plugins/config.yml'), true);
    assert.equal(await adapter.readText('plugins/config.yml'), 'enabled: true\n');

    const entries = await adapter.list('plugins');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'config.yml');

    const st = await adapter.stat('plugins/config.yml');
    assert.ok(st && !st.isDirectory && st.sizeBytes === 14);

    // Upload & Download
    const srcFile = path.join(extDir, 'upload.txt');
    const dlFile = path.join(extDir, 'download.txt');
    fs.writeFileSync(srcFile, 'hello-upload');
    await adapter.upload(srcFile, 'plugins/up.txt');
    await adapter.download('plugins/up.txt', dlFile);
    assert.equal(fs.readFileSync(dlFile, 'utf8'), 'hello-upload');

    // readTail
    await adapter.write('logs/latest.log', 'line1\nline2\n');
    const tail1 = await adapter.readTail('logs/latest.log', 0);
    assert.equal(tail1.chunk, 'line1\nline2\n');
    await adapter.write('logs/latest.log', 'line1\nline2\nline3\n');
    const tail2 = await adapter.readTail('logs/latest.log', tail1.newOffset);
    assert.equal(tail2.chunk, 'line3\n');

    // Rename & Delete
    await adapter.rename('plugins/up.txt', 'plugins/up2.txt');
    assert.equal(await adapter.exists('plugins/up2.txt'), true);
    await adapter.delete('plugins/up2.txt');
    assert.equal(await adapter.exists('plugins/up2.txt'), false);

    // Traversal blocked
    await assert.rejects(() => adapter.read('../outside.txt'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

// ---------- 2. SftpFileAdapter (mock ssh2-sftp-client) ----------
test('SftpFileAdapter CRUD, readTail, upload/download, and traversal blocking (mock)', async () => {
  const vfs = new Map<string, Buffer>();
  const dirs = new Set<string>(['/srv', '/srv/plugins', '/srv/logs']);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-sftp-test-'));

  const mockClient = {
    connect: async () => {},
    on: () => {},
    end: async () => {},
    list: async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const out: Array<{ name: string; type: string; size: number; modifyTime: number }> = [];
      for (const [k, buf] of vfs.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
          out.push({ name: k.slice(prefix.length), type: '-', size: buf.length, modifyTime: Date.now() });
        }
      }
      return out;
    },
    get: async (p: string, dst?: Writable, opts?: { readStreamOptions?: { start?: number; end?: number } }) => {
      const buf = vfs.get(p);
      if (!buf) throw new Error('ENOENT');
      if (dst) {
        const start = opts?.readStreamOptions?.start ?? 0;
        const end = opts?.readStreamOptions?.end !== undefined ? opts.readStreamOptions.end + 1 : buf.length;
        dst.end(buf.subarray(start, end));
        return dst;
      }
      return buf;
    },
    put: async (buf: Buffer, p: string) => {
      vfs.set(p, Buffer.from(buf));
    },
    fastPut: async (local: string, remote: string) => {
      vfs.set(remote, fs.readFileSync(local));
    },
    fastGet: async (remote: string, local: string) => {
      const buf = vfs.get(remote);
      if (!buf) throw new Error('ENOENT');
      fs.writeFileSync(local, buf);
    },
    mkdir: async (p: string) => {
      dirs.add(p);
    },
    stat: async (p: string) => {
      if (dirs.has(p)) return { isDirectory: true, size: 0, modifyTime: Date.now() };
      const buf = vfs.get(p);
      if (!buf) throw new Error('ENOENT');
      return { isDirectory: false, size: buf.length, modifyTime: Date.now() };
    },
    exists: async (p: string) => (vfs.has(p) ? '-' : dirs.has(p) ? 'd' : false),
    rename: async (a: string, b: string) => {
      const buf = vfs.get(a);
      if (!buf) throw new Error('ENOENT');
      vfs.delete(a);
      vfs.set(b, buf);
    },
    delete: async (p: string) => {
      vfs.delete(p);
    },
    rmdir: async (p: string) => {
      dirs.delete(p);
    },
  };

  try {
    const adapter = new SftpFileAdapter(
      { host: '127.0.0.1', port: 22, username: 'mc', password: 'pw', remoteDir: '/srv' },
      () => mockClient as never
    );
    await adapter.write('plugins/a.yml', 'k: v\n');
    assert.equal(await adapter.readText('plugins/a.yml'), 'k: v\n');
    const items = await adapter.list('plugins');
    assert.equal(items.length, 1);
    assert.equal(items[0].relativePath, 'plugins/a.yml');

    const localSrc = path.join(tmp, 'src.jar');
    const localDst = path.join(tmp, 'dst.jar');
    fs.writeFileSync(localSrc, 'sftp-jar-bytes');
    await adapter.upload(localSrc, 'plugins/test.jar');
    await adapter.download('plugins/test.jar', localDst);
    assert.equal(fs.readFileSync(localDst, 'utf8'), 'sftp-jar-bytes');

    await adapter.write('logs/latest.log', 'hello\nworld\n');
    const tail = await adapter.readTail('logs/latest.log', 6);
    assert.equal(tail.chunk, 'world\n');
    assert.equal(tail.newOffset, 12);

    await adapter.rename('plugins/a.yml', 'plugins/b.yml');
    assert.equal(await adapter.exists('plugins/b.yml'), true);
    await adapter.delete('plugins/b.yml');
    assert.equal(await adapter.exists('plugins/b.yml'), false);

    await assert.rejects(() => adapter.read('../../etc/passwd'));
    await adapter.close();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- 3. FtpFileAdapter (mock basic-ftp) ----------
test('FtpFileAdapter CRUD, readTail (REST offset), upload/download, and traversal blocking (mock)', async () => {
  const vfs = new Map<string, Buffer>();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-ftp-test-'));

  const createMockFtp = () => ({
    access: async () => {},
    close: () => {},
    trackProgress: () => {},
    ensureDir: async () => {},
    list: async (dir: string) => {
      const clean = dir === '/' ? '/' : dir.replace(/\/+$/, '');
      const prefix = clean === '/' ? '/' : `${clean}/`;
      const out: Array<{ name: string; type: FileType; size: number; modifiedAt: Date }> = [];
      let foundDir = clean === '/';
      for (const [k, buf] of vfs.entries()) {
        if (k.startsWith(prefix)) {
          foundDir = true;
          if (!k.slice(prefix.length).includes('/')) {
            out.push({ name: k.slice(prefix.length), type: FileType.File, size: buf.length, modifiedAt: new Date() });
          }
        }
      }
      if (!foundDir) throw new Error('550 No such file or directory');
      return out;
    },
    size: async (p: string) => {
      const buf = vfs.get(p);
      if (!buf) throw new Error('550 not found');
      return buf.length;
    },
    uploadFrom: async (src: Readable | string, remote: string) => {
      if (typeof src === 'string') {
        vfs.set(remote, fs.readFileSync(src));
      } else {
        const chunks: Buffer[] = [];
        for await (const c of src) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        vfs.set(remote, Buffer.concat(chunks));
      }
    },
    downloadTo: async (dst: Writable | string, remote: string, startAt = 0) => {
      const buf = vfs.get(remote);
      if (!buf) throw new Error('550 not found');
      const slice = buf.subarray(startAt);
      if (typeof dst === 'string') {
        fs.writeFileSync(dst, slice);
      } else {
        dst.end(slice);
      }
    },
    rename: async (a: string, b: string) => {
      const buf = vfs.get(a);
      if (!buf) throw new Error('550');
      vfs.delete(a);
      vfs.set(b, buf);
    },
    remove: async (p: string) => {
      vfs.delete(p);
    },
    removeDir: async () => {},
  });

  try {
    const adapter = new FtpFileAdapter(
      { host: '127.0.0.1', port: 21, username: 'mc', password: 'pw', secure: false, remoteDir: '/' },
      () => createMockFtp() as never
    );
    await adapter.write('plugins/x.yml', 'mode: survival\n');
    assert.equal(await adapter.readText('plugins/x.yml'), 'mode: survival\n');
    const items = await adapter.list('plugins');
    assert.equal(items.length, 1);
    assert.equal(items[0].name, 'x.yml');

    const localSrc = path.join(tmp, 'src.jar');
    const localDst = path.join(tmp, 'dst.jar');
    fs.writeFileSync(localSrc, 'ftp-jar-bytes');
    await adapter.upload(localSrc, 'plugins/p.jar');
    await adapter.download('plugins/p.jar', localDst);
    assert.equal(fs.readFileSync(localDst, 'utf8'), 'ftp-jar-bytes');

    await adapter.write('logs/latest.log', '0123456789abcdef');
    const tail = await adapter.readTail('logs/latest.log', 10);
    assert.equal(tail.chunk, 'abcdef');
    assert.equal(tail.newOffset, 16);

    await adapter.rename('plugins/x.yml', 'plugins/y.yml');
    assert.equal(await adapter.exists('plugins/y.yml'), true);
    await adapter.delete('plugins/y.yml');
    assert.equal(await adapter.exists('plugins/y.yml'), false);

    await assert.rejects(() => adapter.read('../secret.txt'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- 4. PterodactylFileAdapter (against PterodactylMockServer) ----------
test('PterodactylFileAdapter CRUD, signed upload/download, and traversal blocking (mock)', async () => {
  const mock = new PterodactylMockServer();
  const baseUrl = await mock.start();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-pterofa-'));

  try {
    const client = new PterodactylClient(baseUrl, mock.apiKey);
    const adapter = new PterodactylFileAdapter(client, mock.serverId);

    await adapter.write('plugins/test.yml', 'ok: true\n');
    assert.equal(await adapter.readText('plugins/test.yml'), 'ok: true\n');

    const list = await adapter.list('plugins');
    assert.ok(list.some((e) => e.name === 'test.yml'));

    const src = path.join(tmp, 'demo.jar');
    const dst = path.join(tmp, 'demo-dl.jar');
    fs.writeFileSync(src, 'ptero-jar-bytes');
    await adapter.upload(src, 'plugins/demo.jar');
    assert.ok(mock.vfs.has('/plugins/demo.jar'));
    await adapter.download('plugins/demo.jar', dst);
    assert.ok(fs.statSync(dst).size > 0);

    await adapter.rename('plugins/test.yml', 'plugins/test2.yml');
    assert.equal(await adapter.exists('plugins/test2.yml'), true);
    await adapter.delete('plugins/test2.yml');
    assert.equal(await adapter.exists('plugins/test2.yml'), false);

    await assert.rejects(() => adapter.read('../../etc/passwd'));
  } finally {
    await mock.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
