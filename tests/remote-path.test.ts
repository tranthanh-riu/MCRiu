import test from 'node:test';
import assert from 'node:assert/strict';
import { safeRemotePosixPath } from '../backend/src/backends/file-adapters/remote-path.js';

test('safeRemotePosixPath resolves normal paths inside root "/"', () => {
  assert.equal(safeRemotePosixPath('/', ''), '/');
  assert.equal(safeRemotePosixPath('/', '.'), '/');
  assert.equal(safeRemotePosixPath('/', 'server.properties'), '/server.properties');
  assert.equal(safeRemotePosixPath('/', 'plugins/EssentialsX/config.yml'), '/plugins/EssentialsX/config.yml');
  assert.equal(safeRemotePosixPath('/', 'plugins\\foo\\bar.yml'), '/plugins/foo/bar.yml');
});

test('safeRemotePosixPath resolves paths inside custom remoteDir', () => {
  assert.equal(safeRemotePosixPath('/home/mc/server', ''), '/home/mc/server');
  assert.equal(safeRemotePosixPath('/home/mc/server/', 'logs/latest.log'), '/home/mc/server/logs/latest.log');
  assert.equal(safeRemotePosixPath('srv/minecraft', '/plugins/a.jar'), '/srv/minecraft/plugins/a.jar');
});

test('safeRemotePosixPath blocks path traversal attempts', () => {
  const attacks = [
    '..',
    '../etc/passwd',
    '../../secret.txt',
    'plugins/../../etc/shadow',
    '..\\..\\Windows\\System32',
    'plugins/foo/../../../bar',
  ];
  for (const attack of attacks) {
    assert.throws(
      () => safeRemotePosixPath('/home/mc/server', attack),
      /vượt ra ngoài|không hợp lệ/i,
      `Expected traversal to be blocked: ${attack}`
    );
  }
});

test('safeRemotePosixPath blocks null bytes and Windows drive prefixes', () => {
  assert.throws(() => safeRemotePosixPath('/', 'server.properties\0.txt'), /không hợp lệ/i);
  assert.throws(() => safeRemotePosixPath('/', 'C:/Windows/win.ini'), /không hợp lệ/i);
  assert.throws(() => safeRemotePosixPath('/', 'D:\\secret\\file.txt'), /không hợp lệ/i);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { scanExistingServer } from '../backend/src/services/import-service.js';
import { toWinLongPath } from '../backend/src/utils/path-guard.js';

test('scanExistingServer rejects plugin-only folders and .lnk shortcuts; toWinLongPath adds prefix >240 chars', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-scan-guard-'));
  try {
    const plugDir = path.join(tmp, 'only-plugins');
    fs.mkdirSync(plugDir, { recursive: true });
    const z = new AdmZip();
    z.addFile('plugin.yml', Buffer.from('name: OnlyPlugin\nversion: 1.0\nmain: a.B\n', 'utf8'));
    z.writeZip(path.join(plugDir, 'OnlyPlugin.jar'));

    await assert.rejects(() => scanExistingServer(plugDir), /plugin\/mod/i);
    await assert.rejects(() => scanExistingServer(path.join(tmp, 'fake.lnk')), /\.lnk/i);

    if (process.platform === 'win32') {
      const longP = path.join('C:\\temp', 'a'.repeat(100), 'b'.repeat(100), 'c'.repeat(80), 'file.txt');
      assert.ok(toWinLongPath(longP).startsWith('\\\\?\\'));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
