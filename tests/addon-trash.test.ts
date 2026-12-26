import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { readStore, writeStore } from '../backend/src/db/store.js';
import { emptyTrash, listTrash, moveAddonToTrash, purgeTrashItem } from '../backend/src/services/addon-service.js';

function seed() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-trash-test-'));
  setDataDir(tmp);
  const store = readStore();
  store.servers.push({
    id: 'srv-t',
    name: 'T',
    kind: 'local',
    type: 'fabric',
    mcVersion: '26.1.2',
    loaderVersion: null,
    jarFile: 'server.jar',
    minRamMb: 512,
    maxRamMb: 1024,
    port: 25565,
    javaPath: null,
    jvmArgs: '',
    autoRestart: false,
    eulaAccepted: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  writeStore(store);
  const modsDir = path.join(tmp, 'servers', 'srv-t', 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  const meta = {
    kind: 'fabric' as const,
    detectedLoaders: ['fabric' as const],
    id: 'x',
    name: 'X',
    version: '1',
    authors: [],
    description: '',
    dependencies: [],
    softDependencies: [],
    commands: [],
    permissions: [],
  };
  const put = (name: string) => {
    const f = path.join(modsDir, name);
    fs.writeFileSync(f, 'jar');
    return moveAddonToTrash('srv-t', f, 'deleted', meta);
  };
  return { tmp, put };
}

test('Thùng rác: xoá hẳn từng mục, dọn sạch, chặn đường dẫn lạ', () => {
  const { tmp, put } = seed();
  const a = put('a.jar');
  put('b.jar');
  put('c.jar');
  assert.equal(listTrash('srv-t').length, 3);

  purgeTrashItem('srv-t', a.id);
  assert.equal(listTrash('srv-t').length, 2);
  assert.throws(() => purgeTrashItem('srv-t', a.id), /Không tìm thấy/);
  assert.throws(() => purgeTrashItem('srv-t', '.'), /Không tìm thấy/);
  assert.throws(() => purgeTrashItem('srv-t', '../mods'), /không hợp lệ/);

  assert.equal(emptyTrash('srv-t'), 2);
  assert.equal(listTrash('srv-t').length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
});
