import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateLegacyDataDir, rewritePathPrefix } from '../backend/src/services/data-migration.js';

test('data-migration: chuyển dữ liệu từ MC Panel sang MCRiu và cập nhật đường dẫn trong store.json', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-mig-'));
  try {
    const oldDir = path.join(base, 'MC Panel');
    const newDir = path.join(base, 'MCRiu');

    fs.mkdirSync(path.join(oldDir, 'servers', 'srv-1'), { recursive: true });
    fs.mkdirSync(path.join(oldDir, 'runtimes', 'java-21', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'servers', 'srv-1', 'server.properties'), 'server-port=25565\n');
    fs.writeFileSync(path.join(oldDir, 'secrets.enc.json'), '{}');

    const oldJava = path.join(oldDir, 'runtimes', 'java-21', 'bin', 'java.exe');
    const oldRoot = path.join(oldDir, 'servers', 'srv-1');
    const externalRoot = path.join(base, 'external-server');

    fs.writeFileSync(
      path.join(oldDir, 'store.json'),
      JSON.stringify({
        settings: { language: 'vi' },
        servers: [
          { id: 'srv-1', name: 'Paper 1', rootDir: oldRoot, javaPath: oldJava },
          { id: 'srv-2', name: 'External', rootDir: externalRoot, javaPath: null },
        ],
        addons: [],
        presets: [],
        backupSchedules: {},
      }),
      'utf8'
    );

    // Giả lập Electron đã tạo sẵn thư mục newDir chứa cache rỗng của Chromium
    fs.mkdirSync(path.join(newDir, 'GPUCache'), { recursive: true });

    const res = migrateLegacyDataDir({ oldDir, newDir, log: () => {} });
    assert.equal(res.migrated, true);
    assert.equal(res.activeDir, newDir);
    assert.equal(res.rewrittenPaths, 2);

    assert.ok(fs.existsSync(path.join(newDir, 'servers', 'srv-1', 'server.properties')));
    assert.ok(fs.existsSync(path.join(newDir, 'secrets.enc.json')));
    assert.ok(fs.existsSync(path.join(newDir, 'migration.log')));

    const migratedStore = JSON.parse(fs.readFileSync(path.join(newDir, 'store.json'), 'utf8'));
    assert.equal(migratedStore.servers[0].rootDir, path.join(newDir, 'servers', 'srv-1'));
    assert.equal(migratedStore.servers[0].javaPath, path.join(newDir, 'runtimes', 'java-21', 'bin', 'java.exe'));
    assert.equal(migratedStore.servers[1].rootDir, externalRoot);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('data-migration: không ghi đè khi thư mục MCRiu mới đã có dữ liệu', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-mig-skip-'));
  try {
    const oldDir = path.join(base, 'MC Panel');
    const newDir = path.join(base, 'MCRiu');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'store.json'), JSON.stringify({ settings: { from: 'old' }, servers: [] }));
    fs.writeFileSync(path.join(newDir, 'store.json'), JSON.stringify({ settings: { from: 'new' }, servers: [] }));

    const res = migrateLegacyDataDir({ oldDir, newDir, log: () => {} });
    assert.equal(res.migrated, false);
    assert.equal(res.activeDir, newDir);
    const store = JSON.parse(fs.readFileSync(path.join(newDir, 'store.json'), 'utf8'));
    assert.equal(store.settings.from, 'new');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('data-migration: rewritePathPrefix tôn trọng ranh giới thư mục', () => {
  const oldDir = path.resolve('C:/Users/Test/AppData/Roaming/MC Panel');
  const newDir = path.resolve('C:/Users/Test/AppData/Roaming/MCRiu');
  assert.equal(
    rewritePathPrefix(path.join(oldDir, 'servers', 'a'), oldDir, newDir),
    path.join(newDir, 'servers', 'a')
  );
  // Không thay nhầm "MC Panel 2"
  assert.equal(rewritePathPrefix(path.resolve('C:/Users/Test/AppData/Roaming/MC Panel 2/servers/a'), oldDir, newDir), null);
});

test('data-migration: chuyển dữ liệu từ thư mục cũ mc-panel sang MCRiu và cập nhật đường dẫn', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-mig-mcpanel-'));
  try {
    const oldDir = path.join(base, 'mc-panel');
    const newDir = path.join(base, 'MCRiu');

    fs.mkdirSync(path.join(oldDir, 'servers', 'srv-old'), { recursive: true });
    fs.mkdirSync(path.join(oldDir, 'runtimes', 'java-21', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'servers', 'srv-old', 'server.properties'), 'server-port=25565\n');
    fs.writeFileSync(path.join(oldDir, 'secrets.enc.json'), '{"encrypted":true}');

    const oldRoot = path.join(oldDir, 'servers', 'srv-old');
    const oldJava = path.join(oldDir, 'runtimes', 'java-21', 'bin', 'java.exe');
    fs.writeFileSync(
      path.join(oldDir, 'store.json'),
      JSON.stringify({
        settings: { language: 'vi' },
        servers: [{ id: 'srv-old', name: 'OldPaper', rootDir: oldRoot, javaPath: oldJava }],
        addons: [],
        presets: [],
        backupSchedules: {},
      }),
      'utf8'
    );

    // Giả lập logic chọn thư mục cũ trong electron/main/index.ts
    const legacyCandidates = ['mc-panel', 'MC Panel'].map((n) => path.join(path.dirname(newDir), n));
    const picked = legacyCandidates.find((d) => fs.existsSync(path.join(d, 'store.json'))) ?? legacyCandidates[0];
    assert.equal(picked, oldDir);

    const res = migrateLegacyDataDir({ oldDir: picked, newDir, log: () => {} });
    assert.equal(res.migrated, true);
    assert.equal(res.activeDir, newDir);
    assert.equal(res.rewrittenPaths, 2);

    assert.ok(fs.existsSync(path.join(newDir, 'servers', 'srv-old', 'server.properties')));
    assert.ok(fs.existsSync(path.join(newDir, 'secrets.enc.json')));
    const migratedStore = JSON.parse(fs.readFileSync(path.join(newDir, 'store.json'), 'utf8'));
    assert.equal(migratedStore.servers[0].rootDir, path.join(newDir, 'servers', 'srv-old'));
    assert.equal(migratedStore.servers[0].javaPath, path.join(newDir, 'runtimes', 'java-21', 'bin', 'java.exe'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
