import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { test, expect } from '@playwright/test';
import {
  generateE2EFixtures,
  generateLargeJarFixture,
  generateLiveMrpackFixture,
  type E2EFixtures,
} from './fixtures/generator.js';
import { launchMcPanel, seedLocalServer, simulateFileDragDrop, type LaunchedApp } from './helpers/electron-app.js';
import { PterodactylMockServer } from '../mocks/pterodactyl-mock.js';

const FIXTURES_DIR = path.resolve('tests/e2e/fixtures/generated');
let fixtures: E2EFixtures;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function openServerTab(page: LaunchedApp['page'], serverId: string, tab: 'addons' | 'worlds' | 'console') {
  const card = page.locator(`[data-testid="server-card"][data-server-id="${serverId}"]`);
  await expect(card).toBeVisible();
  await card.click();
  await page.locator(`[data-testid="tab-${tab}"]`).click();
}

test.beforeAll(() => {
  fs.rmSync(FIXTURES_DIR, { recursive: true, force: true });
  fixtures = generateE2EFixtures(FIXTURES_DIR);
});

test.afterAll(() => {
  fs.rmSync(FIXTURES_DIR, { recursive: true, force: true });
});

test.describe('Drag & Drop E2E Suite (Electron)', () => {
  let ctx: LaunchedApp | null = null;

  test.afterEach(async ({}, testInfo) => {
    if (ctx) {
      await ctx.close(testInfo);
      ctx = null;
    }
  });

  // 1. Overlay appears on dragenter, disappears on dragleave / drop
  test('01. Overlay hiện khi dragenter và mất khi dragleave / drop', async () => {
    ctx = await launchMcPanel((dataDir) => {
      seedLocalServer(dataDir, { id: 'paper-1', name: 'Paper Test', type: 'paper', mcVersion: '1.21.4', port: 25565 });
    });

    await openServerTab(ctx.page, 'paper-1', 'addons');
    await expect(ctx.page.locator('[data-testid="addons-drop-overlay"]')).toHaveCount(0);

    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1], 'enter-only');
    await expect(ctx.page.locator('[data-testid="addons-drop-overlay"]')).toBeVisible();

    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1], 'enter-then-leave');
    await expect(ctx.page.locator('[data-testid="addons-drop-overlay"]')).toHaveCount(0);

    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1], 'drop');
    await expect(ctx.page.locator('[data-testid="addons-drop-overlay"]')).toHaveCount(0);
    await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="AlphaPlugin.jar"]')).toBeVisible();
  });

  // 2. Drop 3 valid plugins simultaneously
  test('02. Thả 3 plugin hợp lệ cùng lúc: hàng đợi hiện 3 mục, cả 3 có trong danh sách & plugins/', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-2',
        name: 'Paper Multi',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-2', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [
      fixtures.pluginAlphaV1,
      fixtures.pluginBeta,
      fixtures.pluginGamma,
    ]);

    await expect(ctx.page.locator('[data-testid="install-queue-item"]')).toHaveCount(3);
    await expect(ctx.page.locator('[data-testid="addon-row"]')).toHaveCount(3);

    for (const fn of ['AlphaPlugin.jar', 'BetaPlugin.jar', 'GammaPlugin.jar']) {
      expect(fs.existsSync(path.join(serverDir, 'plugins', fn))).toBe(true);
    }
  });

  // 3. Drop Fabric mod into Paper server (wrong kind)
  test('03. Thả mod Fabric vào server Paper: cảnh báo đỏ, không cài, có gợi ý server đúng', async () => {
    let paperDir = '';
    ctx = await launchMcPanel((dataDir) => {
      paperDir = seedLocalServer(dataDir, {
        id: 'paper-3',
        name: 'Paper Server',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
      seedLocalServer(dataDir, {
        id: 'fabric-3',
        name: 'Fabric Target Server',
        type: 'fabric',
        mcVersion: '1.21.4',
        port: 25566,
      });
    });

    await openServerTab(ctx.page, 'paper-3', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.fabricModValid]);

    const alert = ctx.page.locator('[data-testid="addon-wrong-kind-alert"]');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Fabric Target Server');
    expect(fs.existsSync(path.join(paperDir, 'plugins', 'FabricDemoMod.jar'))).toBe(false);
    await expect(ctx.page.locator('[data-testid="addon-row"]')).toHaveCount(0);
  });

  // 4. Drop client-only mod into Fabric server (yellow warning -> cancel & confirm)
  test('04. Thả mod client-only vào server Fabric: cảnh báo vàng, chọn hủy hoặc tiếp tục', async () => {
    let fabricDir = '';
    ctx = await launchMcPanel((dataDir) => {
      fabricDir = seedLocalServer(dataDir, {
        id: 'fabric-4',
        name: 'Fabric ClientWarn',
        type: 'fabric',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'fabric-4', 'addons');

    // First attempt: Cancel
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.fabricModClientOnly]);
    await expect(ctx.page.locator('[data-testid="addon-warning-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-warning-cancel"]').click();
    await expect(ctx.page.locator('[data-testid="addon-warning-modal"]')).toHaveCount(0);
    expect(fs.existsSync(path.join(fabricDir, 'mods', 'ClientOnlyHud.jar'))).toBe(false);

    // Second attempt: Confirm
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.fabricModClientOnly]);
    await expect(ctx.page.locator('[data-testid="addon-warning-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-warning-confirm"]').click();
    await expect(ctx.page.locator('[data-testid="addon-warning-modal"]')).toHaveCount(0);
    await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="ClientOnlyHud.jar"]')).toBeVisible();
    expect(fs.existsSync(path.join(fabricDir, 'mods', 'ClientOnlyHud.jar'))).toBe(true);
  });

  // 5. Drop plugin missing Vault dependency
  test('05. Thả plugin thiếu Vault: báo thiếu dependency + nút cài Vault', async () => {
    ctx = await launchMcPanel((dataDir) => {
      seedLocalServer(dataDir, {
        id: 'paper-5',
        name: 'Paper VaultDep',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-5', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginMissingVault]);

    const depBtn = ctx.page.locator('[data-testid="addon-missing-dep-btn"][data-missing-dep="Vault"]');
    await expect(depBtn).toBeVisible();
  });

  // 6. Drop duplicate plugin: Skip / Keep Both / Replace (old moves to .trash/)
  test('06. Thả trùng plugin: kiểm tra Bỏ qua, Giữ cả hai và Thay thế (bản cũ vào .trash/)', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-6',
        name: 'Paper Dup',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-6', 'addons');
    // Install v1 first
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1]);
    await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="AlphaPlugin.jar"]')).toBeVisible();

    // A) Skip
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV2]);
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-conflict-skip"]').click();
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toHaveCount(0);
    expect(fs.readdirSync(path.join(serverDir, 'plugins')).filter((f) => f.endsWith('.jar'))).toEqual([
      'AlphaPlugin.jar',
    ]);

    // B) Replace -> old moves to .trash/, new replaces it
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV2]);
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-conflict-replace"]').click();
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toHaveCount(0);
    await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="AlphaPlugin-2.0.jar"]')).toBeVisible();
    expect(fs.existsSync(path.join(serverDir, 'plugins', 'AlphaPlugin-2.0.jar'))).toBe(true);
    expect(fs.existsSync(path.join(serverDir, 'plugins', 'AlphaPlugin.jar'))).toBe(false);
    const trashDir = path.join(serverDir, '.trash');
    expect(fs.existsSync(trashDir)).toBe(true);
    expect(fs.readdirSync(trashDir).length).toBeGreaterThanOrEqual(1);

    // C) Keep Both -> both jars exist in plugins/
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1]);
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-conflict-keep"]').click();
    await expect(ctx.page.locator('[data-testid="addon-conflict-modal"]')).toHaveCount(0);
    await expect(ctx.page.locator('[data-testid="addon-row"]')).toHaveCount(2);
    const jarsAfterKeep = fs.readdirSync(path.join(serverDir, 'plugins')).filter((f) => f.endsWith('.jar'));
    expect(jarsAfterKeep.length).toBe(2);
  });

  // 7. Drop zip containing 3 jars
  test('07. Thả zip chứa 3 jar: tự giải nén và cài đủ 3 plugin', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-7',
        name: 'Paper ZipBundle',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-7', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.zipThreePlugins]);

    await expect(ctx.page.locator('[data-testid="addon-row"]')).toHaveCount(3);
    for (const fn of ['AlphaPlugin.jar', 'BetaPlugin.jar', 'GammaPlugin.jar']) {
      expect(fs.existsSync(path.join(serverDir, 'plugins', fn))).toBe(true);
    }
  });

  // 8. Drop .mrpack into Fabric server (requires network; skips cleanly if offline)
  test('08. Thả .mrpack vào server Fabric: cài đủ mod từ Modrinth (cần mạng)', async () => {
    const mrpackDest = path.join(FIXTURES_DIR, 'mini-fabric-pack.mrpack');
    let live: { mrpackPath: string; expectedFileName: string };
    try {
      live = await generateLiveMrpackFixture(mrpackDest, '1.21.4');
    } catch (err) {
      test.skip(true, `Bỏ qua vì không kết nối được Modrinth API: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    let fabricDir = '';
    ctx = await launchMcPanel((dataDir) => {
      fabricDir = seedLocalServer(dataDir, {
        id: 'fabric-8',
        name: 'Fabric Mrpack',
        type: 'fabric',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'fabric-8', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [live.mrpackPath]);

    await expect(ctx.page.locator(`[data-testid="addon-row"][data-addon-file="${live.expectedFileName}"]`)).toBeVisible(
      { timeout: 45_000 }
    );
    expect(fs.existsSync(path.join(fabricDir, 'mods', live.expectedFileName))).toBe(true);
  });

  // 9. Drop plugin while REAL Paper server is running -> shows restart banner + button
  test('09. Thả plugin khi server Paper thật ĐANG CHẠY: hiện thông báo cần restart + nút Restart', async () => {
    test.setTimeout(240_000);
    ctx = await launchMcPanel();
    const port = await getFreePort();

    // Create & start real Paper server via renderer IPC
    const createdId = await ctx.page.evaluate(async (p) => {
      const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }).mcApi;
      const vers = (await api.invoke('versions:list', 'paper')) as { versions: string[] };
      const mcVersion = vers.versions[0];
      const { server } = (await api.invoke('servers:create', {
        name: 'Live Running Paper',
        type: 'paper',
        mcVersion,
        minRamMb: 512,
        maxRamMb: 1024,
        port: p,
      })) as { server: { id: string } };
      return server.id;
    }, port);

    // Wait for install to finish
    await expect
      .poll(
        async () =>
          ctx!.page.evaluate(async (id) => {
            const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } })
              .mcApi;
            const res = (await api.invoke('servers:get', id)) as { server: { status: string } };
            return res.server.status;
          }, createdId),
        { timeout: 120_000, intervals: [1000] }
      )
      .toBe('stopped');

    // Accept EULA and start real Paper server
    await ctx.page.evaluate(async (id) => {
      const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }).mcApi;
      await api.invoke('servers:eula', id);
      await api.invoke('servers:start', id);
    }, createdId);

    // Wait until status is 'running' ("Done!")
    await expect
      .poll(
        async () =>
          ctx!.page.evaluate(async (id) => {
            const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } })
              .mcApi;
            const res = (await api.invoke('servers:get', id)) as { server: { status: string } };
            return res.server.status;
          }, createdId),
        { timeout: 120_000, intervals: [1000] }
      )
      .toBe('running');

    await ctx.page.reload();
    await openServerTab(ctx.page, createdId, 'addons');

    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginAlphaV1]);

    await expect(ctx.page.locator('[data-testid="addons-restart-banner"]')).toBeVisible();
    await expect(ctx.page.locator('[data-testid="addons-restart-btn"]')).toBeVisible();

    // Stop cleanly before closing
    await ctx.page.evaluate(async (id) => {
      const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }).mcApi;
      await api.invoke('servers:stop', id);
    }, createdId);
    await expect
      .poll(
        async () =>
          ctx!.page.evaluate(async (id) => {
            const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } })
              .mcApi;
            const res = (await api.invoke('servers:get', id)) as { server: { status: string } };
            return res.server.status;
          }, createdId),
        { timeout: 30_000, intervals: [500] }
      )
      .toBe('stopped');
  });

  // 10. Drop world.zip into World tab
  test('10. Thả world.zip vào tab World: world mới xuất hiện, level.dat ở đúng gốc thư mục world', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-10',
        name: 'Paper World',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-10', 'worlds');
    await simulateFileDragDrop(ctx.page, 'worlds-dropzone', [fixtures.worldZip]);

    const worldItem = ctx.page.locator('[data-testid="world-item"]').first();
    await expect(worldItem).toBeVisible();
    const worldName = await worldItem.getAttribute('data-world-name');
    expect(worldName).toBeTruthy();
    expect(fs.existsSync(path.join(serverDir, worldName!, 'level.dat'))).toBe(true);
  });

  // 11. Drop config.yml into plugin detail modal
  test('11. Thả config.yml vào chi tiết plugin: hỏi xác nhận, backup file cũ, nội dung mới đúng', async () => {
    let serverDir = '';
    let pluginCfgDir = '';
    let cfgPath = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-11',
        name: 'Paper Config',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
      fs.copyFileSync(fixtures.pluginAlphaV1, path.join(serverDir, 'plugins', 'AlphaPlugin.jar'));
      pluginCfgDir = path.join(serverDir, 'plugins', 'AlphaPlugin');
      fs.mkdirSync(pluginCfgDir, { recursive: true });
      cfgPath = path.join(pluginCfgDir, 'config.yml');
      fs.writeFileSync(cfgPath, 'enabled: false\nwelcome-message: "Old Config"\n', 'utf8');
    });

    await openServerTab(ctx.page, 'paper-11', 'addons');

    // Click on plugin name to open AddonDetailModal
    await ctx.page.locator('[data-testid="addon-row"][data-addon-file="AlphaPlugin.jar"] button').first().click();
    await expect(ctx.page.locator('[data-testid="addon-detail-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="addon-detail-tab-config"]').click();
    await expect(ctx.page.locator('[data-testid="config-dropzone"]')).toBeVisible();

    await simulateFileDragDrop(ctx.page, 'config-dropzone', [fixtures.overrideConfigYml]);

    const confirmDialog = ctx.page.locator('[data-testid="confirm-dialog"]');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('config.yml');
    await ctx.page.locator('[data-testid="confirm-dialog-ok"]').click();

    await expect(ctx.page.locator('[data-testid="config-status-msg"]')).toBeVisible();
    const updatedContent = fs.readFileSync(cfgPath, 'utf8');
    expect(updatedContent).toContain('Updated via Drag and Drop!');

    const backups = fs.readdirSync(pluginCfgDir).filter((f) => f.startsWith('config.yml.bak.'));
    expect(backups.length).toBe(1);
    expect(fs.readFileSync(path.join(pluginCfgDir, backups[0]), 'utf8')).toContain('Old Config');
  });

  // 12. Drop server.zip on Dashboard + folder picker via mocked dialog.showOpenDialog
  test('12. Thả server.zip vào trang danh sách server & chọn thư mục qua dialog mock', async () => {
    ctx = await launchMcPanel();

    // Part A: Drop server.zip onto Dashboard
    await simulateFileDragDrop(ctx.page, 'dashboard-dropzone', [fixtures.sampleServerZip]);
    await expect(ctx.page.locator('[data-testid="import-server-modal"]')).toBeVisible();
    await expect(ctx.page.locator('[data-testid="import-detected-type"]')).toHaveValue('paper');
    await expect(ctx.page.locator('[data-testid="import-detected-version"]')).toHaveValue('1.21.4');

    // Close modal, then Part B: Test folder selection via mocked dialog.showOpenDialog
    await ctx.page.reload();
    await ctx.app.evaluate(({ dialog }, folderPath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folderPath] });
    }, fixtures.sampleServerDir);

    await ctx.page.locator('[data-testid="import-server-btn"]').click();
    await expect(ctx.page.locator('[data-testid="import-server-modal"]')).toBeVisible();
    await ctx.page.locator('[data-testid="import-pick-folder-btn"]').click();
    await expect(ctx.page.locator('[data-testid="import-detected-type"]')).toHaveValue('paper');
    await expect(ctx.page.locator('[data-testid="import-detected-version"]')).toHaveValue('1.21.4');
  });

  // 13. Drop .exe / .txt / empty.jar / corrupt.jar -> rejected, no files written
  test('13. Thả .exe / .txt / jar rỗng / jar hỏng: từ chối rõ ràng, không ghi file nào vào server', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-13',
        name: 'Paper Invalid',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-13', 'addons');

    for (const badFile of [fixtures.badExe, fixtures.badTxt, fixtures.emptyJar, fixtures.corruptJar]) {
      await simulateFileDragDrop(ctx.page, 'addons-dropzone', [badFile]);
      await expect(ctx.page.locator('[data-testid="addon-error-banner"]')).toBeVisible();
    }

    const pluginFiles = fs.readdirSync(path.join(serverDir, 'plugins'));
    expect(pluginFiles).toEqual([]);
  });

  // 14. Drop malicious zip (path traversal + absolute entry) -> blocked, nothing written outside
  test('14. Thả zip độc hại (path traversal): bị chặn, không ghi file nào ra ngoài thư mục server', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-14',
        name: 'Paper EvilZip',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    await openServerTab(ctx.page, 'paper-14', 'addons');
    await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.evilZip]);

    await expect(ctx.page.locator('[data-testid="addon-error-banner"]')).toBeVisible();
    expect(fs.existsSync(path.join(ctx.dataDir, 'evil.txt'))).toBe(false);
    expect(fs.existsSync(path.join(ctx.dataDir, 'servers', 'evil.txt'))).toBe(false);
    expect(fs.readdirSync(path.join(serverDir, 'plugins'))).toEqual([]);
  });

  // 15. Drop ~200 MB large file: progress bar runs, UI remains responsive (< 500 ms click)
  test('15. Thả file lớn (~200 MB): thanh tiến trình chạy, giao diện không treo (< 500 ms)', async () => {
    const largeJarPath = path.join(FIXTURES_DIR, 'large-200mb.jar');
    generateLargeJarFixture(largeJarPath, 200);

    try {
      let serverDir = '';
      ctx = await launchMcPanel((dataDir) => {
        serverDir = seedLocalServer(dataDir, {
          id: 'paper-15',
          name: 'Paper Large',
          type: 'paper',
          mcVersion: '1.21.4',
          port: 25565,
        });
      });

      await openServerTab(ctx.page, 'paper-15', 'addons');

      // Fire drop (do not await install completion before measuring UI responsiveness!)
      await simulateFileDragDrop(ctx.page, 'addons-dropzone', [largeJarPath]);

      // Measure click responsiveness on another UI element right after drop starts
      const t0 = Date.now();
      await ctx.page.locator('[data-testid="tab-addons"]').click();
      const clickElapsedMs = Date.now() - t0;
      expect(clickElapsedMs).toBeLessThan(500);

      // Queue item should appear and eventually complete
      await expect(ctx.page.locator('[data-testid="install-queue-item"]')).toHaveCount(1);
      await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="large-200mb.jar"]')).toBeVisible({
        timeout: 45_000,
      });
      expect(fs.existsSync(path.join(serverDir, 'plugins', 'large-200mb.jar'))).toBe(true);
    } finally {
      fs.rmSync(largeJarPath, { force: true });
    }
  });

  // 16. Drop plugin into remote server (PterodactylMockServer) -> uploaded via PterodactylFileAdapter
  test('16. Thả plugin vào server từ xa (mock Pterodactyl): upload thành công qua FileAdapter', async () => {
    const mock = new PterodactylMockServer();
    const baseUrl = await mock.start();

    try {
      ctx = await launchMcPanel();

      // Create remote Pterodactyl server via IPC inside the app
      const remoteId = await ctx.page.evaluate(
        async ({ url, key, sid }) => {
          const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } })
            .mcApi;
          const srv = (await api.invoke('remote:create', {
            kind: 'pterodactyl',
            name: 'Mock Ptero Remote',
            host: '127.0.0.1',
            port: 25565,
            panelUrl: url,
            panelApiKey: key,
            panelServerId: sid,
            memoryLimitMb: 4096,
            type: 'paper',
            mcVersion: '1.21.4',
          })) as { id: string };
          return srv.id;
        },
        { url: baseUrl, key: mock.apiKey, sid: mock.serverId }
      );

      await ctx.page.reload();
      await openServerTab(ctx.page, remoteId, 'addons');

      await simulateFileDragDrop(ctx.page, 'addons-dropzone', [fixtures.pluginBeta]);

      await expect(ctx.page.locator('[data-testid="addon-row"][data-addon-file="BetaPlugin.jar"]')).toBeVisible();
      expect(mock.vfs.has('/plugins/BetaPlugin.jar')).toBe(true);
    } finally {
      await mock.stop();
    }
  });
});
