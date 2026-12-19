import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBackupsDir, setDataDir } from '../backend/src/config.js';
import { readStore, writeStore } from '../backend/src/db/store.js';
import {
  convertVanillaToFabric,
  detectAuthProtection,
  disableHybridMode,
  enableHybridMode,
  patchHoconFile,
} from '../backend/src/services/hybrid-upgrade-service.js';
import type { ServerType } from '../backend/src/services/version-service.js';

function seedServer(type: ServerType, mcVersion = '1.21.4') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-hybrid-test-'));
  setDataDir(tmp);
  const serverId = `srv-${type}-1`;
  const serverDir = path.join(tmp, 'servers', serverId);
  fs.mkdirSync(path.join(serverDir, 'world'), { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'server.jar'), 'ORIGINAL_VANILLA_JAR_BYTES', 'utf8');
  fs.writeFileSync(path.join(serverDir, 'world', 'level.dat'), 'WORLD_DATA', 'utf8');
  fs.writeFileSync(path.join(serverDir, 'server.properties'), 'server-port=25565\nonline-mode=true\n', 'utf8');
  fs.writeFileSync(path.join(serverDir, 'whitelist.json'), '[{"uuid":"u1","name":"Steve"}]', 'utf8');
  fs.writeFileSync(path.join(serverDir, 'ops.json'), '[{"uuid":"u1","name":"Steve","level":4}]', 'utf8');
  fs.writeFileSync(path.join(serverDir, 'banned-players.json'), '[]', 'utf8');

  const store = readStore();
  store.servers.push({
    id: serverId,
    name: `Test ${type}`,
    kind: 'local',
    type,
    mcVersion,
    loaderVersion: null,
    jarFile: 'server.jar',
    minRamMb: 512,
    maxRamMb: 1024,
    port: 25565,
    javaPath: null,
    jvmArgs: '',
    autoRestart: false,
    eulaAccepted: true,
    rootDir: null,
    importedNeedsBackupPrompt: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  writeStore(store);

  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { tmp, serverId, serverDir, cleanup };
}

function makeMockBackup(serverId: string) {
  const backupDir = path.join(getBackupsDir(), serverId);
  fs.mkdirSync(backupDir, { recursive: true });
  const fileName = '2026-12-19_13-00-00_world.zip';
  fs.writeFileSync(path.join(backupDir, fileName), 'FAKE_ZIP', 'utf8');
  return { fileName, sizeBytes: 8, createdAt: new Date().toISOString(), worldName: 'world' };
}

test('patchHoconFile updates existing keys while preserving comments and appends missing keys', () => {
  const input = [
    '# Comment',
    'auto-register=false # inline note',
    'new-uuid-creator = CRACKED',
    'other-key = 123',
  ].join('\n');
  const out = patchHoconFile(input, {
    'auto-register': 'true',
    'new-uuid-creator': 'MOJANG',
    'extra-flag': 'false',
  });
  assert.ok(out.includes('# Comment'));
  assert.ok(out.includes('auto-register=true # inline note'));
  assert.ok(out.includes('new-uuid-creator = MOJANG'));
  assert.ok(out.includes('other-key = 123'));
  assert.ok(out.includes('extra-flag = false'));
});

test('Vanilla -> Fabric: thành công giữ nguyên world và toàn bộ file cấu hình', async () => {
  const { serverId, serverDir, cleanup } = seedServer('vanilla', '1.21.4');
  try {
    const res = await convertVanillaToFabric(serverId, {
      fetchJson: (async () => [{ version: '1.21.4', stable: true }]) as never,
      resolveServerDownload: async () => ({
        downloadUrl: 'https://meta.fabricmc.net/mock/fabric-server.jar',
        fileName: 'server.jar',
        loaderVersion: '0.16.10',
      }),
      createBackup: async () => makeMockBackup(serverId),
      downloadFile: async (_url, dest) => {
        fs.writeFileSync(dest, 'NEW_FABRIC_LAUNCHER_JAR', 'utf8');
      },
    });

    assert.equal(res.server.type, 'fabric');
    assert.equal(res.loaderVersion, '0.16.10');
    assert.equal(fs.readFileSync(path.join(serverDir, 'server.jar'), 'utf8'), 'NEW_FABRIC_LAUNCHER_JAR');
    assert.equal(fs.existsSync(path.join(serverDir, 'mods')), true);
    // World & config files preserved
    assert.equal(fs.readFileSync(path.join(serverDir, 'world', 'level.dat'), 'utf8'), 'WORLD_DATA');
    assert.ok(fs.readFileSync(path.join(serverDir, 'whitelist.json'), 'utf8').includes('Steve'));
    assert.ok(fs.readFileSync(path.join(serverDir, 'ops.json'), 'utf8').includes('Steve'));
  } finally {
    cleanup();
  }
});

test('Vanilla -> Fabric: Fabric không hỗ trợ phiên bản thì báo lỗi và không đổi gì', async () => {
  const { serverId, serverDir, cleanup } = seedServer('vanilla', '1.8.9');
  let backupCalled = false;
  try {
    await assert.rejects(
      () =>
        convertVanillaToFabric(serverId, {
          fetchJson: (async () => [{ version: '1.21.4', stable: true }]) as never,
          createBackup: async () => {
            backupCalled = true;
            return makeMockBackup(serverId);
          },
        }),
      /chưa hỗ trợ Minecraft phiên bản 1\.8\.9/
    );
    assert.equal(backupCalled, false);
    assert.equal(readStore().servers[0].type, 'vanilla');
    assert.equal(fs.readFileSync(path.join(serverDir, 'server.jar'), 'utf8'), 'ORIGINAL_VANILLA_JAR_BYTES');
  } finally {
    cleanup();
  }
});

test('Vanilla -> Fabric: tải lỗi thì khôi phục file cũ, giữ type vanilla và báo đường dẫn backup', async () => {
  const { serverId, serverDir, cleanup } = seedServer('vanilla', '1.21.4');
  try {
    await assert.rejects(
      () =>
        convertVanillaToFabric(serverId, {
          fetchJson: (async () => [{ version: '1.21.4', stable: true }]) as never,
          resolveServerDownload: async () => ({
            downloadUrl: 'https://meta.fabricmc.net/mock/fail.jar',
            fileName: 'server.jar',
            loaderVersion: '0.16.10',
          }),
          createBackup: async () => makeMockBackup(serverId),
          downloadFile: async () => {
            throw new Error('network timeout');
          },
        }),
      (err: Error) => {
        assert.ok(err.message.includes('network timeout'));
        assert.ok(err.message.includes('2026-12-19_13-00-00_world.zip'));
        return true;
      }
    );
    assert.equal(readStore().servers[0].type, 'vanilla');
    assert.equal(fs.readFileSync(path.join(serverDir, 'server.jar'), 'utf8'), 'ORIGINAL_VANILLA_JAR_BYTES');
  } finally {
    cleanup();
  }
});

test('Chế độ hỗn hợp (Paper): đúng thứ tự backup -> cài -> cấu hình LibreLogin -> online-mode=false', async () => {
  const { serverId, serverDir, cleanup } = seedServer('paper', '1.21.4');
  const steps: string[] = [];
  try {
    const res = await enableHybridMode(serverId, {
      autoStartAfterEnable: false,
      fetchJson: (async () => [{ id: 'v1' }]) as never,
      createBackup: async () => {
        steps.push('backup');
        return makeMockBackup(serverId);
      },
      installFromProvider: async (_sid, opts) => {
        steps.push(`install:${opts.projectId}`);
        const pluginsDir = path.join(serverDir, 'plugins');
        fs.mkdirSync(pluginsDir, { recursive: true });
        const fileName = `${opts.projectId}.jar`;
        fs.writeFileSync(path.join(pluginsDir, fileName), 'FAKE_JAR', 'utf8');
        return {
          installed: [{ fileName, meta: {} as never, compatibility: { severity: 'ok', messages: [], missingDependencies: [] } }],
          conflicts: [],
          skipped: [],
          dependenciesInstalled: [],
          needsRestart: false,
        };
      },
      bootstrapConfig: async (_sid, dir) => {
        steps.push('bootstrap-config');
        const cfgDir = path.join(dir, 'plugins', 'LibreLogin');
        fs.mkdirSync(cfgDir, { recursive: true });
        fs.writeFileSync(
          path.join(cfgDir, 'config.conf'),
          'auto-register = false\nnew-uuid-creator = CRACKED\n',
          'utf8'
        );
      },
      saveServerProperties: async (sid, props) => {
        steps.push(`save-props:online-mode=${props['online-mode']}`);
        const p = path.join(serverDir, 'server.properties');
        const lines = Object.entries(props).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
        fs.writeFileSync(p, lines, 'utf8');
        return props;
      },
    });

    assert.deepEqual(steps, [
      'backup',
      'install:librelogin',
      'install:skinsrestorer',
      'bootstrap-config',
      'save-props:online-mode=false',
    ]);
    assert.equal(res.authPluginName, 'LibreLogin');

    const libreCfg = fs.readFileSync(path.join(serverDir, 'plugins', 'LibreLogin', 'config.conf'), 'utf8');
    assert.ok(libreCfg.includes('auto-register = true'));
    assert.ok(libreCfg.includes('new-uuid-creator = MOJANG'));
    assert.ok(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=false'));

    const auth = await detectAuthProtection(serverId);
    assert.equal(auth.protected, true);
    assert.equal(auth.pluginName, 'LibreLogin');

    // Tắt chế độ hỗn hợp và giữ plugin
    await disableHybridMode(serverId, false);
    assert.ok(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=true'));
  } finally {
    cleanup();
  }
});

test('Chế độ hỗn hợp (Fabric): cấu hình đúng EasyAuth main.conf & extended.conf', async () => {
  const { serverId, serverDir, cleanup } = seedServer('fabric', '1.21.4');
  try {
    await enableHybridMode(serverId, {
      autoStartAfterEnable: false,
      fetchJson: (async () => [{ id: 'v1' }]) as never,
      createBackup: async () => makeMockBackup(serverId),
      installFromProvider: async (_sid, opts) => {
        const modsDir = path.join(serverDir, 'mods');
        fs.mkdirSync(modsDir, { recursive: true });
        const fileName = `${opts.projectId}.jar`;
        fs.writeFileSync(path.join(modsDir, fileName), 'FAKE_JAR', 'utf8');
        return {
          installed: [{ fileName, meta: {} as never, compatibility: { severity: 'ok', messages: [], missingDependencies: [] } }],
          conflicts: [],
          skipped: [],
          dependenciesInstalled: [],
          needsRestart: false,
        };
      },
      bootstrapConfig: async (_sid, dir) => {
        const cfgDir = path.join(dir, 'config', 'EasyAuth');
        fs.mkdirSync(cfgDir, { recursive: true });
        fs.writeFileSync(path.join(cfgDir, 'main.conf'), 'premium-auto-login = false\noffline-by-default = true\n', 'utf8');
        fs.writeFileSync(
          path.join(cfgDir, 'extended.conf'),
          'forced-offline-uuid = true\nprevent-offline-players-with-online-usernames = false\n',
          'utf8'
        );
      },
    });

    const mainConf = fs.readFileSync(path.join(serverDir, 'config', 'EasyAuth', 'main.conf'), 'utf8');
    const extConf = fs.readFileSync(path.join(serverDir, 'config', 'EasyAuth', 'extended.conf'), 'utf8');
    assert.ok(mainConf.includes('premium-auto-login = true'));
    assert.ok(mainConf.includes('offline-by-default = false'));
    assert.ok(extConf.includes('forced-offline-uuid = false'));
    assert.ok(extConf.includes('prevent-offline-players-with-online-usernames = true'));
    // EasyAuth BẮT BUỘC online-mode=true (wiki AutoLogin Mojang accounts)
    assert.ok(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=true'));
    assert.ok(!fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=false'));
  } finally {
    cleanup();
  }
});

test('Chế độ hỗn hợp: lỗi khi cài thì gỡ plugin vừa cài và giữ online-mode=true', async () => {
  const { serverId, serverDir, cleanup } = seedServer('paper', '1.21.4');
  try {
    await assert.rejects(
      () =>
        enableHybridMode(serverId, {
          autoStartAfterEnable: false,
          fetchJson: (async () => [{ id: 'v1' }]) as never,
          createBackup: async () => makeMockBackup(serverId),
          installFromProvider: async (_sid, opts) => {
            const pluginsDir = path.join(serverDir, 'plugins');
            fs.mkdirSync(pluginsDir, { recursive: true });
            if (opts.projectId === 'librelogin') {
              fs.writeFileSync(path.join(pluginsDir, 'librelogin.jar'), 'FAKE', 'utf8');
              return {
                installed: [{ fileName: 'librelogin.jar', meta: {} as never, compatibility: { severity: 'ok', messages: [], missingDependencies: [] } }],
                conflicts: [],
                skipped: [],
                dependenciesInstalled: [],
                needsRestart: false,
              };
            }
            throw new Error('modrinth download failed');
          },
        }),
      (err: Error) => {
        assert.ok(err.message.includes('modrinth download failed'));
        assert.ok(err.message.includes('2026-12-19_13-00-00_world.zip'));
        return true;
      }
    );

    assert.equal(fs.existsSync(path.join(serverDir, 'plugins', 'librelogin.jar')), false);
    assert.ok(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=true'));
  } finally {
    cleanup();
  }
});

test('Chế độ hỗn hợp: không có bản tương thích hoặc backup lỗi thì dừng, không đổi gì', async () => {
  const { serverId, serverDir, cleanup } = seedServer('fabric', '1.21.4');
  try {
    // Không có bản tương thích trên Modrinth
    let backupCalled = false;
    await assert.rejects(
      () =>
        enableHybridMode(serverId, {
          fetchJson: (async () => []) as never,
          createBackup: async () => {
            backupCalled = true;
            return makeMockBackup(serverId);
          },
        }),
      /Không tìm thấy bản EasyAuth tương thích/
    );
    assert.equal(backupCalled, false);

    // Backup lỗi thì dừng ngay, không cài gì
    let installCalled = false;
    await assert.rejects(
      () =>
        enableHybridMode(serverId, {
          fetchJson: (async () => [{ id: 'v1' }]) as never,
          createBackup: async () => {
            throw new Error('disk full');
          },
          installFromProvider: async () => {
            installCalled = true;
            throw new Error('should not be called');
          },
        }),
      /disk full/
    );
    assert.equal(installCalled, false);
    assert.ok(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8').includes('online-mode=true'));
  } finally {
    cleanup();
  }
});
