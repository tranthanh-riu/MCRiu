import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { launchMcPanel, seedLocalServer, type LaunchedApp } from './helpers/electron-app.js';

const SCREENSHOTS_DIR = path.resolve('tests/e2e/results/screenshots');

test.describe('A2 (IP Warning) & B6 (i18n VI/EN)', () => {
  let ctx: LaunchedApp | null = null;

  test.afterEach(async ({}, testInfo) => {
    if (ctx) {
      await ctx.close(testInfo);
      ctx = null;
    }
  });

  test('A2. Khung cảnh báo lộ IP luôn hiện, bấm con mắt đổi đỏ, nút Dùng playit thay thế cuộn và nháy xanh', async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    ctx = await launchMcPanel((dataDir) => {
      seedLocalServer(dataDir, {
        id: 'paper-ip-warn',
        name: 'PaperIPTest',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    // Không mở trình duyệt thật & mock publicIp để test ổn định
    await ctx.app.evaluate(({ ipcMain, shell }) => {
      shell.openExternal = async () => {};
      ipcMain.removeHandler('system:publicIp');
      ipcMain.handle('system:publicIp', async () => ({ ok: true, data: { ip: '203.0.113.42' } }));
    });

    const { page } = ctx;
    await page.locator('[data-testid="server-card"][data-server-id="paper-ip-warn"]').click();
    await page.getByTestId('join-info-card').waitFor({ state: 'visible' });

    // 1. Khung cảnh báo luôn hiện kể cả khi chưa bấm "Xem IP Internet"
    const warnBox = page.getByTestId('join-ip-warning');
    await expect(warnBox).toBeVisible();
    await expect(warnBox).toHaveAttribute('data-revealed', 'false');
    await expect(warnBox).toHaveClass(/border-amber-500/);
    await expect(warnBox).toContainText('Không nên để lộ IP này');

    // Chụp ảnh khung cảnh báo màu vàng (trước khi hiện IP)
    await page.getByTestId('join-info-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'ip-warning-amber.png'),
    });

    // 2. Bấm "Xem IP Internet" -> IP vẫn bị che, khung vẫn vàng; bấm nút con mắt -> khung chuyển đỏ
    await page.getByTestId('join-get-public').click();
    await page.getByTestId('join-public-toggle').waitFor({ state: 'visible' });
    await expect(warnBox).toHaveAttribute('data-revealed', 'false');

    await page.getByTestId('join-public-toggle').click();
    await expect(warnBox).toHaveAttribute('data-revealed', 'true');
    await expect(warnBox).toHaveClass(/border-rose-500/);
    await expect(page.getByTestId('join-ip-revealed-note')).toBeVisible();

    // Chụp ảnh khung cảnh báo màu đỏ (khi IP đang hiện đầy đủ)
    await page.getByTestId('join-info-card').screenshot({
      path: path.join(SCREENSHOTS_DIR, 'ip-warning-red.png'),
    });

    // 3. Bấm "Dùng playit thay thế" -> cuộn lên dòng playit và nháy viền xanh
    const usePlayitBtn = page.getByTestId('join-use-playit');
    await expect(usePlayitBtn).toBeVisible();
    await usePlayitBtn.click();

    const playitSection = page.getByTestId('playit-section');
    await expect(playitSection).toHaveAttribute('data-highlighted', 'true');
    const inViewport = await playitSection.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    expect(inViewport).toBe(true);
  });

  test('B6. Chuyển English / giữ ngôn ngữ sau khởi động lại / đổi về Tiếng Việt / menu khay đổi theo', async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-i18n-e2e-'));
    const dataDir = path.join(baseTmp, 'data');
    const userDataDir = path.join(baseTmp, 'userdata');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    seedLocalServer(dataDir, {
      id: 'paper-i18n',
      name: 'SurvivalWorld',
      type: 'paper',
      mcVersion: '1.21.4',
      port: 25565,
    });

    const launchOnce = async () => {
      const app = await electron.launch({
        args: [path.resolve('out/main/index.js'), `--user-data-dir=${userDataDir}`],
        env: { ...process.env, MC_DATA_DIR: dataDir },
      });
      await app.evaluate(({ shell }) => {
        shell.openExternal = async () => {};
      });
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      return { app, page };
    };

    try {
      // Lần mở 1: mặc định tiếng Việt -> đổi sang English
      let session = await launchOnce();
      let { app, page } = session;

      await expect(page.getByText('Server của bạn')).toBeVisible();
      await page.getByRole('button', { name: 'Cài đặt' }).first().click();
      await page.getByTestId('language-card').waitFor({ state: 'visible' });

      // Chụp ảnh thẻ Cập nhật (tiếng Việt)
      await page.getByTestId('update-card').screenshot({
        path: path.join(SCREENSHOTS_DIR, 'update-card.png'),
      });

      // Chuyển sang English
      await page.getByTestId('lang-en').click();
      await expect(page.getByRole('heading', { name: 'MC RIU settings' })).toBeVisible();
      await expect(page.getByTestId('update-card')).toContainText('App updates');
      await expect(page.getByRole('button', { name: 'Servers' }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Quit app' }).first()).toBeVisible();

      // Chụp ảnh trang Cài đặt tiếng Anh
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'settings-en.png'), fullPage: true });

      // Kiểm tra menu khay đã đổi sang tiếng Anh
      await expect
        .poll(async () => {
          return app.evaluate(() => (globalThis as Record<string, unknown>).__mcriuTrayState);
        })
        .toMatchObject({ lang: 'en', openLabel: 'Open MC RIU' });

      // Kiểm tra Dashboard tiếng Anh + chụp ảnh
      await page.getByRole('button', { name: 'Servers' }).first().click();
      await expect(page.getByRole('heading', { name: 'Your servers' })).toBeVisible();
      await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'dashboard-en.png'), fullPage: true });

      // Kiểm tra Modal tạo server tiếng Anh
      await page.getByTestId('create-server-btn').click();
      await expect(page.getByTestId('create-modal-title')).toHaveText('Create new Minecraft Server');
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Kiểm tra trang server + thẻ "How to join" tiếng Anh
      await page.locator('[data-testid="server-card"][data-server-id="paper-i18n"]').click();
      await expect(page.getByTestId('join-info-card')).toContainText('How to join');
      await expect(page.getByTestId('join-ip-warning')).toContainText('Keep this IP private');

      await app.close();

      // Lần mở 2: vẫn giữ English
      session = await launchOnce();
      app = session.app;
      page = session.page;

      await expect(page.getByRole('heading', { name: 'Your servers' })).toBeVisible();
      await expect
        .poll(async () => {
          return app.evaluate(() => (globalThis as Record<string, unknown>).__mcriuTrayState);
        })
        .toMatchObject({ lang: 'en', openLabel: 'Open MC RIU' });

      // Đổi lại Tiếng Việt -> giao diện & menu khay đổi về Tiếng Việt
      await page.getByRole('button', { name: 'Settings' }).first().click();
      await page.getByTestId('lang-vi').click();
      await expect(page.getByRole('heading', { name: 'Cài đặt MC RIU' })).toBeVisible();
      await expect
        .poll(async () => {
          return app.evaluate(() => (globalThis as Record<string, unknown>).__mcriuTrayState);
        })
        .toMatchObject({ lang: 'vi', openLabel: 'Mở MC RIU' });

      await app.close();
    } finally {
      fs.rmSync(baseTmp, { recursive: true, force: true });
    }
  });

  test('ConfirmDialog: xoá server → mở modal Tạo server → gõ tên server vẫn nhập bình thường', async () => {
    ctx = await launchMcPanel((dataDir) => {
      seedLocalServer(dataDir, {
        id: 'paper-del-focus',
        name: 'ServerToDelete',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
    });

    const { page } = ctx;
    await page.locator('[data-testid="server-card"][data-server-id="paper-del-focus"]').click();
    await page.getByTestId('tab-settings').click();
    await page.getByTestId('delete-server-btn').click();

    // Hộp thoại ConfirmDialog trong app hiện ra (không dùng window.confirm)
    const dialog = page.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('ServerToDelete');
    await page.getByTestId('confirm-dialog-ok').click();
    await expect(dialog).toBeHidden();

    // Quay về Dashboard và mở modal Tạo server
    await expect(page.getByTestId('create-server-btn')).toBeVisible();
    await page.getByTestId('create-server-btn').click();

    const nameInput = page.getByTestId('create-server-name-input');
    await expect(nameInput).toBeVisible();
    await nameInput.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('My Fresh Server');
    await expect(nameInput).toHaveValue('My Fresh Server');
  });

  test('Players: cảnh báo OP vẫn vào được khi bật whitelist & nút Bỏ OP luôn khi xoá khỏi whitelist', async () => {
    ctx = await launchMcPanel((dataDir) => {
      const serverDir = seedLocalServer(dataDir, {
        id: 'paper-op-wl',
        name: 'OpWhitelistTest',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
      fs.writeFileSync(path.join(serverDir, 'server.properties'), 'server-port=25565\nwhite-list=true\n', 'utf8');
      fs.writeFileSync(
        path.join(serverDir, 'whitelist.json'),
        JSON.stringify([{ uuid: '11111111-1111-1111-1111-111111111111', name: 'AdminGuy' }], null, 2),
        'utf8'
      );
      fs.writeFileSync(
        path.join(serverDir, 'ops.json'),
        JSON.stringify(
          [
            { uuid: '11111111-1111-1111-1111-111111111111', name: 'AdminGuy', level: 4, bypassesPlayerLimit: false },
            { uuid: '22222222-2222-2222-2222-222222222222', name: 'SneakyOp', level: 4, bypassesPlayerLimit: false },
          ],
          null,
          2
        ),
        'utf8'
      );
    });

    const { page } = ctx;
    await page.locator('[data-testid="server-card"][data-server-id="paper-op-wl"]').click();
    await page.getByTestId('tab-players').click();

    // SneakyOp là OP nhưng không có trong whitelist -> hiện cảnh báo ngay
    const badges = page.getByTestId('op-bypass-whitelist-badge');
    await expect(badges).toHaveCount(1);
    await expect(badges.first()).toContainText('Là OP nên vẫn vào được dù không có trong whitelist');

    // Xoá AdminGuy (đang là OP) khỏi whitelist -> hiện thông báo + nút "Bỏ OP luôn"
    await page.getByTestId('wl-remove-AdminGuy').click();
    const notice = page.getByTestId('wl-removed-op-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('AdminGuy');
    await expect(badges).toHaveCount(2);

    // Bấm "Bỏ OP luôn" -> gỡ OP của AdminGuy, chỉ còn 1 cảnh báo của SneakyOp
    await page.getByTestId('wl-deop-now-btn').click();
    await expect(notice).toBeHidden();
    await expect(badges).toHaveCount(1);
  });

  test('Settings: CurseForge links gọi openExternal đúng URL & nút Kiểm tra key (200 / 403) + mã hoá key', async () => {
    ctx = await launchMcPanel();

    // Mock shell.openExternal (ghi lại URL đã gọi) và mock fetch cho api.curseforge.com
    await ctx.app.evaluate(({ shell }) => {
      const g = globalThis as Record<string, unknown>;
      g.__openedExternalUrls = [] as string[];
      shell.openExternal = async (url: string) => {
        (g.__openedExternalUrls as string[]).push(url);
      };

      const origFetch = globalThis.fetch;
      g.__cfMockStatus = 200;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith('https://api.curseforge.com/v1/games/432')) {
          const status = Number(g.__cfMockStatus ?? 200);
          return new Response(JSON.stringify({ data: { id: 432 } }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      }) as typeof fetch;
    });

    const { page } = ctx;
    await page.getByRole('button', { name: 'Cài đặt' }).first().click();
    await page.getByTestId('cf-key-input').waitFor({ state: 'visible' });

    // 1. Bấm 2 link hướng dẫn -> mở đúng URL qua shell.openExternal
    await page.getByTestId('cf-link-console').click();
    await page.getByTestId('cf-link-docs').click();
    const openedUrls = await ctx.app.evaluate(
      () => (globalThis as Record<string, unknown>).__openedExternalUrls as string[]
    );
    expect(openedUrls).toEqual(['https://console.curseforge.com/', 'https://docs.curseforge.com/rest-api/']);

    // 2. Nhập key và bấm Kiểm tra key khi API trả 200
    await page.getByTestId('cf-key-input').fill('test-cf-secret-key-999');
    await page.getByTestId('cf-test-btn').click();
    await expect(page.getByTestId('cf-test-result')).toContainText('Key dùng được');

    // 3. Khi API trả 403 -> hiện cảnh báo sai/chưa duyệt
    await ctx.app.evaluate(() => {
      (globalThis as Record<string, unknown>).__cfMockStatus = 403;
    });
    await page.getByTestId('cf-test-btn').click();
    await expect(page.getByTestId('cf-test-result')).toContainText('Key chưa được duyệt hoặc sai');

    // 4. Lưu cài đặt -> input che thành '••••••••' và store.json KHÔNG chứa key dạng chữ thường
    await page.getByRole('button', { name: 'Lưu cài đặt' }).click();
    await expect(page.getByTestId('cf-key-input')).toHaveValue('••••••••');
    const storeRaw = fs.readFileSync(path.join(ctx.dataDir, 'store.json'), 'utf8');
    expect(storeRaw.includes('test-cf-secret-key-999')).toBe(false);
    expect(storeRaw.includes('curseforge_api_key_enc')).toBe(true);

    // 5. Xoá key -> input rỗng
    // Bấm Huỷ -> key vẫn còn
    await page.getByTestId('cf-delete-btn').click();
    await expect(page.getByTestId('confirm-dialog')).toBeVisible();
    await page.getByTestId('confirm-dialog-cancel').click();
    await expect(page.getByTestId('cf-key-input')).toHaveValue('••••••••');
    // Bấm Xoá -> input rỗng
    await page.getByTestId('cf-delete-btn').click();
    await page.getByTestId('confirm-dialog-ok').click();
    await expect(page.getByTestId('cf-key-input')).toHaveValue('');
  });

  test('Online-mode=false: confirm khi tắt, cảnh báo trang server (vàng/đỏ khi bật playit), tab Người chơi và bật lại', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-offline-warn',
        name: 'OfflineWarnPaper',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
      fs.writeFileSync(path.join(serverDir, 'server.properties'), 'server-port=25565\nonline-mode=true\n', 'utf8');
    });

    const { page } = ctx;
    await page.locator('[data-testid="server-card"][data-server-id="paper-offline-warn"]').click();
    await expect(page.getByTestId('offline-mode-warning')).toHaveCount(0);

    // 1. Vào tab server.properties, tắt online-mode -> hiện confirm (nút Huỷ được chọn sẵn)
    await page.getByTestId('tab-properties').click();
    const onlineCb = page.getByTestId('prop-checkbox-online-mode');
    await expect(onlineCb).toBeChecked();
    await onlineCb.click();

    const confirmDialog = page.getByTestId('confirm-dialog');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('Tắt xác minh tài khoản?');
    await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();

    // Bấm Huỷ -> vẫn giữ true
    await page.getByTestId('confirm-dialog-cancel').click();
    await expect(confirmDialog).toBeHidden();
    await expect(onlineCb).toBeChecked();

    // Bỏ tick lại và bấm Đồng ý -> đổi thành false rồi Lưu
    await onlineCb.click();
    await expect(confirmDialog).toBeVisible();
    await page.getByTestId('confirm-dialog-ok').click();
    await expect(onlineCb).not.toBeChecked();
    await page.getByTestId('props-save-btn').click();

    // 2. Trang server hiện khung cảnh báo màu vàng + nút Tìm plugin AuthMe (Paper) + thu gọn được
    const warnBanner = page.getByTestId('offline-mode-warning');
    await expect(warnBanner).toBeVisible();
    await expect(warnBanner).toHaveAttribute('data-playit', 'false');
    await expect(warnBanner).toHaveClass(/border-amber-500/);
    await expect(page.getByTestId('offline-find-authme-btn')).toBeVisible();

    const propsAfterDisable = fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8');
    expect(propsAfterDisable).toContain('online-mode=false');

    // Thu gọn 1 dòng rồi mở lại
    await page.getByTestId('offline-warning-toggle').click();
    await expect(page.getByTestId('offline-reenable-btn')).toBeHidden();
    await page.getByTestId('offline-warning-toggle').click();
    await expect(page.getByTestId('offline-reenable-btn')).toBeVisible();

    // 3. Tab Người chơi hiện dòng cảnh báo dưới danh sách OP khi online-mode=false
    await page.getByTestId('tab-players').click();
    await expect(page.getByTestId('players-offline-op-warning')).toBeVisible();
    await expect(page.getByTestId('players-offline-op-warning')).toContainText('tắt xác minh tài khoản');

    // 4. Giả lập bật playit -> cảnh báo đổi sang màu đỏ và thêm câu mở ra Internet qua playit
    await ctx.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('playit:status');
      ipcMain.handle('playit:status', async () => ({
        ok: true,
        data: {
          bundled: true,
          linked: true,
          ownedByPanel: true,
          claim: null,
          enabled: true,
          serverRunning: false,
          agentRunning: false,
          accountStatus: 'verified',
          tunnel: null,
          error: null,
        },
      }));
    });
    await page.reload();
    await page.locator('[data-testid="server-card"][data-server-id="paper-offline-warn"]').click();
    await expect(warnBanner).toBeVisible();
    await expect(warnBanner).toHaveAttribute('data-playit', 'true');
    await expect(warnBanner).toHaveClass(/border-rose-500/);
    await expect(warnBanner).toContainText('Server đang mở ra Internet qua playit');

    // 5. Bấm "Bật lại xác minh tài khoản" -> ghi online-mode=true & ẩn cảnh báo & hiện nhắc restart
    await page.getByTestId('offline-reenable-btn').click();
    await expect(warnBanner).toBeHidden();
    await expect(page.getByTestId('offline-reenabled-notice')).toBeVisible();
    const propsAfterReenable = fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8');
    expect(propsAfterReenable).toContain('online-mode=true');

    // 6. Voice chat qua playit: tài khoản chưa xác minh email -> hướng dẫn; xong -> hiện địa chỉ & nhắc khởi động lại
    const mockVoice = async (voice: Record<string, unknown>) => {
      await ctx.app.evaluate(({ ipcMain }, v) => {
        ipcMain.removeHandler('playit:status');
        ipcMain.handle('playit:status', async () => ({
          ok: true,
          data: {
            bundled: true,
            linked: true,
            ownedByPanel: true,
            claim: null,
            enabled: true,
            serverRunning: true,
            agentRunning: true,
            accountStatus: 'email-not-verified',
            tunnel: { address: 'mc-x.joinmc.link', numericAddress: '1.2.3.4:30000', pending: false, disabled: false },
            voice: v,
            error: null,
          },
        }));
      }, voice);
      await page.reload();
      await page.locator('[data-testid="server-card"][data-server-id="paper-offline-warn"]').click();
    };
    await mockVoice({ address: null, pending: false, needsFirstStart: false, restartNeeded: false, problem: 'verify-email' });
    await expect(page.getByTestId('playit-voice-verify')).toContainText('xác minh email');
    await mockVoice({
      address: 'voice-x.gl.at.ply.gg:41000',
      pending: false,
      needsFirstStart: false,
      restartNeeded: true,
      problem: null,
    });
    await expect(page.getByTestId('playit-voice-address')).toContainText('voice-x.gl.at.ply.gg:41000');
    await expect(page.getByTestId('playit-voice-restart')).toContainText('Khởi động lại server');
  });

  test('Vanilla -> Fabric & Chế độ hỗn hợp: nút hiển thị đúng loại server & khung xanh khi có plugin đăng nhập', async () => {
    ctx = await launchMcPanel((dataDir) => {
      seedLocalServer(dataDir, {
        id: 'vanilla-hybrid-ui',
        name: 'VanillaServer',
        type: 'vanilla',
        mcVersion: '1.21.4',
        port: 25565,
      });
      const paperDir = seedLocalServer(dataDir, {
        id: 'paper-protected-ui',
        name: 'PaperProtected',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25566,
      });
      fs.writeFileSync(path.join(paperDir, 'server.properties'), 'server-port=25566\nonline-mode=false\n', 'utf8');
      fs.mkdirSync(path.join(paperDir, 'plugins'), { recursive: true });
      fs.writeFileSync(path.join(paperDir, 'plugins', 'LibreLogin-0.25.0.jar'), 'FAKE_JAR', 'utf8');

      seedLocalServer(dataDir, {
        id: 'fabric-hybrid-ui',
        name: 'FabricHybrid',
        type: 'fabric',
        mcVersion: '1.21.4',
        port: 25567,
      });
    });

    const { page } = ctx;

    // 1. Server Vanilla hiện nút "Thêm hỗ trợ mod (Fabric)" và nút chế độ hỗn hợp -> bấm chế độ hỗn hợp sẽ giới thiệu sang Fabric
    await page.locator('[data-testid="server-card"][data-server-id="vanilla-hybrid-ui"]').click();
    await page.getByTestId('tab-players').click();
    await expect(page.getByTestId('convert-to-fabric-btn')).toBeVisible();
    await expect(page.getByTestId('enable-hybrid-btn')).toBeVisible();
    await page.getByTestId('enable-hybrid-btn').click();
    await expect(page.getByTestId('vanilla-hybrid-modal')).toBeVisible();
    await expect(page.getByTestId('vanilla-hybrid-convert-btn')).toBeVisible();
    await page.getByRole('button', { name: 'Hủy' }).click();
    await expect(page.getByTestId('vanilla-hybrid-modal')).toBeHidden();

    // 2. Server Fabric hiện nút chế độ hỗn hợp (không hiện nút chuyển Fabric)
    await page.getByRole('button', { name: 'Server', exact: true }).first().click();
    await page.locator('[data-testid="server-card"][data-server-id="fabric-hybrid-ui"]').click();
    await page.getByTestId('tab-players').click();
    await expect(page.getByTestId('enable-hybrid-btn')).toBeVisible();
    await expect(page.getByTestId('convert-to-fabric-btn')).toHaveCount(0);

    // 3. Server Paper có online-mode=false + LibreLogin.jar -> khung chuyển XANH (offline-mode-protected)
    await page.getByRole('button', { name: 'Server', exact: true }).first().click();
    await page.locator('[data-testid="server-card"][data-server-id="paper-protected-ui"]').click();
    const protectedBanner = page.getByTestId('offline-mode-protected');
    await expect(protectedBanner).toBeVisible();
    await expect(protectedBanner).toContainText('LibreLogin');
    await expect(page.getByTestId('offline-mode-warning')).toHaveCount(0);
    await expect(page.getByTestId('disable-hybrid-btn')).toBeVisible();
  });

  test('Mời bạn bè, Tự chẩn đoán kết nối & khung Tự động hoá', async () => {
    let serverDir = '';
    ctx = await launchMcPanel((dataDir) => {
      serverDir = seedLocalServer(dataDir, {
        id: 'paper-invite-diag',
        name: 'InviteDiagPaper',
        type: 'paper',
        mcVersion: '1.21.4',
        port: 25565,
      });
      fs.writeFileSync(
        path.join(serverDir, 'server.properties'),
        'server-port=25565\nonline-mode=true\nwhite-list=true\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(serverDir, 'banned-players.json'),
        JSON.stringify(
          [
            {
              uuid: '33333333-3333-3333-3333-333333333333',
              name: 'BannedBuddy',
              created: '2026-12-19 10:00:00 +0700',
              source: 'Server',
              expires: 'forever',
              reason: 'Test ban',
            },
          ],
          null,
          2
        ),
        'utf8'
      );
      fs.writeFileSync(path.join(serverDir, 'whitelist.json'), '[]', 'utf8');
    });

    const { page } = ctx;
    // Mock clipboard trong renderer để kiểm tra nút Copy
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__copiedText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            (window as unknown as Record<string, unknown>).__copiedText = text;
          },
        },
      });
    });

    await page.locator('[data-testid="server-card"][data-server-id="paper-invite-diag"]').click();

    // 1. Nút Mời bạn bè -> xem trước đúng, có nhắc server tắt, bấm Copy ghi clipboard
    await page.getByTestId('invite-friends-btn').click();
    await expect(page.getByTestId('invite-modal')).toBeVisible();
    await expect(page.getByTestId('invite-stopped-note')).toBeVisible();
    const preview = await page.getByTestId('invite-preview').textContent();
    expect(preview).toContain('InviteDiagPaper');
    expect(preview).toContain('1.21.4');
    expect(preview).toContain('Cần acc Minecraft bản quyền.');
    expect(preview).toContain('Báo chủ server tên Minecraft của bạn');

    await page.getByTestId('invite-copy-btn').click();
    await expect(page.getByTestId('invite-copied-msg')).toContainText('Đã copy, dán vào Zalo/Discord');
    const copied = await page.evaluate(() => (window as unknown as Record<string, unknown>).__copiedText as string);
    expect(copied).toContain('InviteDiagPaper');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('invite-modal')).toBeHidden();

    // 2. Tự chẩn đoán: server tắt -> báo ✗ có nút Bật; người bị ban -> nút Gỡ ban; acc crack + online-mode=true -> không tự đổi online-mode
    await page.getByTestId('diagnose-join-btn').click();
    await expect(page.getByTestId('diagnose-modal')).toBeVisible();
    await expect(page.getByTestId('diag-item-server-running')).toHaveAttribute('data-status', 'error');
    await expect(page.getByTestId('diag-fix-server-running')).toBeVisible();

    await page.getByTestId('diagnose-player-input').fill('BannedBuddy');
    await page.getByTestId('diagnose-acc-cracked').click();
    await expect(page.getByTestId('diag-item-player-banned')).toHaveAttribute('data-status', 'error');
    await expect(page.getByTestId('diag-item-cracked-online-mode')).toHaveAttribute('data-status', 'error');

    // Xác nhận online-mode KHÔNG bị tự tắt
    expect(fs.readFileSync(path.join(serverDir, 'server.properties'), 'utf8')).toContain('online-mode=true');

    // Bấm nút Gỡ ban -> gỡ thật khỏi banned-players.json và chuyển sang ok
    await page.getByTestId('diag-fix-player-banned').click();
    await expect(page.getByTestId('diag-item-player-banned')).toHaveAttribute('data-status', 'ok');
    expect(fs.readFileSync(path.join(serverDir, 'banned-players.json'), 'utf8')).not.toContain('BannedBuddy');

    // Giả lập log có "You are not whitelisted" trong kết quả chẩn đoán -> hiện giải thích đúng
    await ctx.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('servers:diagnoseJoin');
      ipcMain.handle('servers:diagnoseJoin', async () => ({
        ok: true,
        data: {
          serverRunning: true,
          problemCount: 1,
          checks: [
            {
              id: 'log-NOT_WHITELISTED',
              status: 'error',
              titleKey: 'diag.logNotWhitelistedTitle',
              detailKey: 'diag.logNotWhitelistedDesc',
              params: { name: 'BannedBuddy', mc: '1.21.4' },
              fixAction: 'whitelist-add',
              fixTarget: 'BannedBuddy',
            },
          ],
        },
      }));
    });
    await page.getByTestId('diagnose-run-btn').click();
    await expect(page.getByTestId('diag-item-log-NOT_WHITELISTED')).toContainText('You are not whitelisted');
    await page.keyboard.press('Escape');

    // 3. Khung Tự động hoá hiện ở tab Khởi chạy (settings) của server
    await page.getByTestId('tab-settings').click();
    await expect(page.getByTestId('automation-card')).toBeVisible();
    await expect(page.getByTestId('automation-card')).toContainText('Báo về Discord');

    // 4. Báo về Discord: mặc định tắt, chặn bật khi chưa có link / link sai, bật được với link đúng
    await expect(page.getByTestId('discord-guide')).toContainText('Sao chép URL Webhook');
    const toggle = page.getByTestId('discord-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(page.getByTestId('discord-msg')).toContainText('Hãy dán link webhook trước');
    await page.getByTestId('discord-url').fill('https://evil.example/api/webhooks/1/abc');
    await toggle.click();
    await expect(page.getByTestId('discord-msg')).toContainText('Link không đúng');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await page
      .getByTestId('discord-url')
      .fill('https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-JKL0123456789xyz');
    await toggle.click();
    await expect(page.getByTestId('discord-msg')).toContainText('Đã bật báo về Discord');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const saved = await page.evaluate((id) => window.mcApi.invoke('servers:automation:get', id), 'paper-invite-diag');
    expect(saved).toMatchObject({ discordWebhookEnabled: true, autoStopWhenEmpty: false });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});
