import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getStorePath, setDataDir } from '../backend/src/config.js';
import { getSetting, setSetting } from '../backend/src/db/store.js';
import {
  getCurseforgeKey,
  hasCurseforgeKey,
  registerSafeStorage,
  setCurseforgeKey,
} from '../backend/src/db/secrets.js';
import {
  assertAllowedCleanupPath,
  CLEANUP_STEPS,
  compareSemver,
  runUpgradeCleanup,
  safeRemovePath,
  type CleanupContext,
  type CleanupStep,
} from '../backend/src/services/upgrade-cleanup.js';

function createMockSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`MOCK_ENC:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf: Buffer) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('MOCK_ENC:')) throw new Error('bad cipher');
      return Buffer.from(s.slice('MOCK_ENC:'.length), 'base64').toString('utf8');
    },
  };
}

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-upgrade-test-'));
  const appData = path.join(root, 'AppData', 'Roaming');
  const localAppData = path.join(root, 'AppData', 'Local');
  const userData = path.join(appData, 'MCRiu');
  const installDir = path.join(localAppData, 'Programs', 'MCRiu');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  fs.mkdirSync(installDir, { recursive: true });
  setDataDir(userData);
  const ctx: CleanupContext = { appData, localAppData, userData, installDir };
  const cleanup = () => {
    registerSafeStorage(null);
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, ctx, cleanup };
}

test('upgrade-cleanup: chưa có lastRunVersion (máy mới hoặc cập nhật từ <= 1.0.2) vẫn dọn rác cũ, không đụng dữ liệu', async () => {
  const { ctx, cleanup } = makeTempEnv();
  try {
    registerSafeStorage(createMockSafeStorage(true));
    const legacyUpdater = path.join(ctx.localAppData, 'mc-panel-updater');
    fs.mkdirSync(legacyUpdater, { recursive: true });
    fs.writeFileSync(path.join(legacyUpdater, 'old.exe'), 'dummy');

    const res = await runUpgradeCleanup(ctx, '1.0.3');
    assert.equal(res.freshInstall, true);
    assert.deepEqual([...res.ran].sort(), CLEANUP_STEPS.map((x) => x.id).sort());
    assert.equal(fs.existsSync(legacyUpdater), false);
    assert.equal(fs.existsSync(ctx.userData), true);
    assert.equal(getSetting('lastRunVersion', ''), '1.0.3');
    const done = JSON.parse(getSetting('cleanupDone', '[]')) as string[];
    for (const s of CLEANUP_STEPS) {
      assert.ok(done.includes(s.id));
    }
  } finally {
    cleanup();
  }
});

test('upgrade-cleanup: cập nhật 1.0.1 -> 1.0.3 chạy đúng các bước và chỉ chạy một lần', async () => {
  const { ctx, cleanup } = makeTempEnv();
  try {
    registerSafeStorage(createMockSafeStorage(true));
    setSetting('lastRunVersion', '1.0.1');
    setSetting('curseforge_api_key', 'cf-secret-plaintext-12345');

    // Tạo cache cũ mc-panel-updater
    const legacyUpdater = path.join(ctx.localAppData, 'mc-panel-updater');
    fs.mkdirSync(legacyUpdater, { recursive: true });
    fs.writeFileSync(path.join(legacyUpdater, 'MC-Panel-Setup.exe'), 'old-installer');

    // Tạo 2 file trong mcriu-updater/pending: 1 cũ hơn 1 ngày, 1 mới hơn 1 ngày
    const pendingDir = path.join(ctx.localAppData, 'mcriu-updater', 'pending');
    fs.mkdirSync(pendingDir, { recursive: true });
    const oldTemp = path.join(pendingDir, 'temp-old-setup.exe');
    const freshTemp = path.join(pendingDir, 'temp-fresh-setup.exe');
    fs.writeFileSync(oldTemp, 'old');
    fs.writeFileSync(freshTemp, 'fresh');
    const now = Date.now();
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldTemp, twoDaysAgo, twoDaysAgo);

    const res1 = await runUpgradeCleanup({ ...ctx, now: () => now, isUpdateDownloading: () => false }, '1.0.3');
    assert.equal(res1.freshInstall, false);
    assert.deepEqual(res1.failed, []);
    assert.deepEqual(res1.ran, [
      'remove-mc-panel-updater-cache',
      'remove-stale-pending-update',
      'encrypt-curseforge-key',
    ]);
    assert.equal(fs.existsSync(legacyUpdater), false);
    assert.equal(fs.existsSync(oldTemp), false);
    assert.equal(fs.existsSync(freshTemp), true);

    // Key cũ đã được mã hoá & xoá dạng chữ thường khỏi store.json
    const rawStore = fs.readFileSync(getStorePath(), 'utf8');
    assert.equal(rawStore.includes('cf-secret-plaintext-12345'), false);
    assert.equal(rawStore.includes('"curseforge_api_key"'), false);
    assert.equal(getCurseforgeKey(), 'cf-secret-plaintext-12345');

    // Tạo lại thư mục để xác nhận lần chạy thứ 2 KHÔNG chạy lại các bước đã xong
    fs.mkdirSync(legacyUpdater, { recursive: true });
    const res2 = await runUpgradeCleanup({ ...ctx, now: () => now }, '1.0.3');
    assert.deepEqual(res2.ran, []);
    assert.equal(fs.existsSync(legacyUpdater), true);
  } finally {
    cleanup();
  }
});

test('upgrade-cleanup: bước bị lỗi sẽ được chạy lại ở lần sau', async () => {
  const { ctx, cleanup } = makeTempEnv();
  try {
    setSetting('lastRunVersion', '1.0.1');
    let attempts = 0;
    const customSteps: CleanupStep[] = [
      {
        version: '1.0.3',
        id: 'flaky-step',
        async run() {
          attempts++;
          if (attempts === 1) throw new Error('temporary failure');
        },
      },
    ];

    const res1 = await runUpgradeCleanup(ctx, '1.0.3', customSteps);
    assert.deepEqual(res1.ran, []);
    assert.equal(res1.failed.length, 1);
    assert.equal(res1.failed[0].id, 'flaky-step');

    const res2 = await runUpgradeCleanup(ctx, '1.0.3', customSteps);
    assert.deepEqual(res2.ran, ['flaky-step']);
    assert.deepEqual(res2.failed, []);
    assert.equal(attempts, 2);

    const res3 = await runUpgradeCleanup(ctx, '1.0.3', customSteps);
    assert.deepEqual(res3.ran, []);
    assert.equal(attempts, 2);
  } finally {
    cleanup();
  }
});

test('upgrade-cleanup: từ chối xoá đường dẫn ngoài danh sách cho phép và thư mục dữ liệu quan trọng', async () => {
  const { root, ctx, cleanup } = makeTempEnv();
  try {
    const disallowed = [
      path.join(root, 'outside-folder'),
      ctx.appData,
      ctx.localAppData,
      ctx.userData,
      path.join(ctx.userData, 'servers'),
      path.join(ctx.userData, 'servers', 'srv-1'),
      path.join(ctx.userData, 'backups'),
      path.join(ctx.userData, 'java'),
      path.join(ctx.userData, 'runtimes'),
      path.join(ctx.localAppData, 'playit_gg'),
    ];
    for (const p of disallowed) {
      assert.throws(() => assertAllowedCleanupPath(p, ctx), /Từ chối xoá/);
      await assert.rejects(() => safeRemovePath(p, ctx), /Từ chối xoá/);
    }

    // Các đường dẫn hợp lệ được chấp nhận
    const allowed = [
      path.join(ctx.localAppData, 'mc-panel-updater'),
      path.join(ctx.localAppData, 'mcriu-updater', 'pending', 'temp-1.exe'),
      path.join(ctx.userData, 'temp-cache'),
    ];
    for (const p of allowed) {
      assert.ok(assertAllowedCleanupPath(p, ctx));
    }
  } finally {
    cleanup();
  }
});

test('upgrade-cleanup: nhảy từ 1.0.0 lên 1.0.5 chạy đủ các bước ở giữa theo đúng thứ tự semver', async () => {
  const { ctx, cleanup } = makeTempEnv();
  try {
    assert.ok(compareSemver('1.0.2', '1.0.10') < 0);
    setSetting('lastRunVersion', '1.0.0');
    const order: string[] = [];
    const customSteps: CleanupStep[] = [
      { version: '1.0.5', id: 'step-105', async run() { order.push('step-105'); } },
      { version: '1.0.2', id: 'step-102', async run() { order.push('step-102'); } },
      { version: '1.0.6', id: 'step-106', async run() { order.push('step-106'); } },
      { version: '1.0.3', id: 'step-103', async run() { order.push('step-103'); } },
    ];

    const res = await runUpgradeCleanup(ctx, '1.0.5', customSteps);
    assert.deepEqual(order, ['step-102', 'step-103', 'step-105']);
    assert.deepEqual(res.ran, ['step-102', 'step-103', 'step-105']);
    assert.ok(res.skipped.includes('step-106'));
  } finally {
    cleanup();
  }
});

test('curseforge key: mã hoá bằng safeStorage, không lưu chữ thường, báo lỗi khi safeStorage không khả dụng', () => {
  const { cleanup } = makeTempEnv();
  try {
    // 1. Khi safeStorage không khả dụng -> báo lỗi SAFE_STORAGE_UNAVAILABLE và KHÔNG lưu chữ thường
    registerSafeStorage(createMockSafeStorage(false));
    assert.throws(
      () => setCurseforgeKey('$2a$10$MySuperSecretCurseForgeKey12345'),
      (err: Error & { code?: string }) => err.code === 'SAFE_STORAGE_UNAVAILABLE'
    );
    const rawAfterFail = fs.existsSync(getStorePath()) ? fs.readFileSync(getStorePath(), 'utf8') : '';
    assert.equal(rawAfterFail.includes('MySuperSecretCurseForgeKey12345'), false);
    assert.equal(hasCurseforgeKey(), false);

    // 2. Khi safeStorage khả dụng -> lưu dạng mã hoá, store.json không chứa key chữ thường
    registerSafeStorage(createMockSafeStorage(true));
    setCurseforgeKey('$2a$10$MySuperSecretCurseForgeKey12345');
    const rawStore = fs.readFileSync(getStorePath(), 'utf8');
    assert.equal(rawStore.includes('MySuperSecretCurseForgeKey12345'), false);
    assert.equal(rawStore.includes('"curseforge_api_key_enc"'), true);
    assert.equal(hasCurseforgeKey(), true);
    assert.equal(getCurseforgeKey(), '$2a$10$MySuperSecretCurseForgeKey12345');

    // Payload trả cho renderer chỉ chứa '••••••••'
    const rendererPayload = {
      curseforgeApiKey: hasCurseforgeKey() ? '••••••••' : '',
      hasCurseforgeKey: hasCurseforgeKey(),
    };
    assert.equal(rendererPayload.curseforgeApiKey, '••••••••');
    assert.equal(JSON.stringify(rendererPayload).includes('MySuperSecretCurseForgeKey12345'), false);

    // 3. Xoá key
    setCurseforgeKey('');
    assert.equal(hasCurseforgeKey(), false);
    assert.equal(getCurseforgeKey(), '');
  } finally {
    cleanup();
  }
});
