/**
 * Test tự cập nhật thật tại chỗ (1.0.0 -> 1.0.1) qua HTTP server cục bộ, không cần GitHub.
 * Chạy bằng: .\node_modules\.bin\tsx.cmd tests/update/run-local-update-test.mjs
 *
 * AN TOÀN DỮ LIỆU THẬT:
 * - Mặc định TỪ CHỐI chạy nếu %APPDATA%\MCRiu hoặc %LOCALAPPDATA%\playit_gg đang có dữ liệu.
 * - Chỉ chạy trên tài khoản Windows riêng / máy ảo, hoặc đặt MCRIU_ALLOW_REAL_PROFILE=1.
 * - Khi được phép chạy, sao lưu bằng fs.renameSync sang thư mục cạnh bên (không xoá dữ liệu gốc),
 *   in đường dẫn bản sao lưu ngay từ đầu, và tự khôi phục trong try/finally + exit/SIGINT/SIGTERM.
 * - Nếu tiến trình bị giết đột ngột (SIGKILL), dùng `node tests/update/restore-backup.mjs` để khôi phục.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(path.resolve('package.json'));
const { _electron: electron } = require('@playwright/test');

const rootDir = process.cwd();
const pkgPath = path.join(rootDir, 'package.json');
const releaseDir = path.join(rootDir, 'release');
const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const desktop = path.join(os.homedir(), 'Desktop');
const startMenu = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');

const userDataDir = path.join(appData, 'MCRiu');
const playitDir = path.join(localAppData, 'playit_gg');
const installedDir = path.join(localAppData, 'Programs', 'MCRiu');
const installedExe = path.join(installedDir, 'MCRiu.exe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hasDirectoryData(dirPath) {
  if (!fs.existsSync(dirPath)) return false;
  try {
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    return true;
  }
}

function buildInstaller() {
  execFileSync('npm.cmd', ['run', 'build'], { cwd: rootDir, stdio: 'inherit', shell: true });
  execFileSync(
    'npx.cmd',
    ['electron-builder', '--win', '--config', 'electron-builder.config.cjs', '--publish', 'never'],
    { cwd: rootDir, stdio: 'inherit', shell: true }
  );
}

function startStaticServer(dir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safeName = path.basename(urlPath);
      const filePath = path.join(dir, safeName);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(filePath);
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, { 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function main() {
  // 0. Chặn chạy trên máy có dữ liệu thật trừ khi bật MCRIU_ALLOW_REAL_PROFILE=1
  const existingRealDirs = [userDataDir, playitDir].filter((d) => hasDirectoryData(d));
  if (existingRealDirs.length > 0 && process.env.MCRIU_ALLOW_REAL_PROFILE !== '1') {
    console.error('[AN TOÀN] Từ chối chạy test cập nhật vì phát hiện dữ liệu thật trên máy:');
    for (const d of existingRealDirs) {
      console.error(`  - ${d}`);
    }
    console.error('');
    console.error('Hãy chạy test này trên máy ảo hoặc tài khoản Windows riêng.');
    console.error('Nếu thật sự muốn chạy trên hồ sơ này (sẽ tạm đổi tên để sao lưu rồi khôi phục lại), đặt:');
    console.error('  $env:MCRIU_ALLOW_REAL_PROFILE = "1"');
    process.exit(1);
  }

  const originalPkgRaw = fs.readFileSync(pkgPath, 'utf8');
  const tmpFeedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-update-feed-'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const savedDirs = [];
  let httpSrv = null;
  let restored = false;

  const backupByRename = (targetDir) => {
    if (!fs.existsSync(targetDir)) return;
    const backupDir = `${targetDir}.mcriu-test-backup-${stamp}`;
    fs.renameSync(targetDir, backupDir);
    savedDirs.push({ targetDir, backupDir });
  };

  // Sao lưu bằng rename sang thư mục cạnh bên (tức thì, không xoá dữ liệu gốc)
  backupByRename(userDataDir);
  backupByRename(playitDir);

  if (savedDirs.length > 0) {
    console.log('============================================================');
    console.log('[SAO LƯU] Đã tạm di chuyển dữ liệu thật sang thư mục cạnh bên:');
    for (const { targetDir, backupDir } of savedDirs) {
      console.log(`  ${targetDir}`);
      console.log(`    -> ${backupDir}`);
    }
    console.log('Nếu test bị dừng đột ngột, chạy: node tests/update/restore-backup.mjs');
    console.log('============================================================');
  }

  const restoreAllSync = () => {
    if (restored) return;
    restored = true;

    try {
      if (fs.readFileSync(pkgPath, 'utf8') !== originalPkgRaw) {
        fs.writeFileSync(pkgPath, originalPkgRaw, 'utf8');
      }
    } catch {
      // ignore
    }

    try {
      if (httpSrv) httpSrv.close();
    } catch {
      // ignore
    }

    try {
      fs.rmSync(tmpFeedDir, { recursive: true, force: true });
    } catch {
      // ignore
    }

    // Chỉ xoá thư mục test giả khi đã chắc chắn khôi phục lại được bản sao lưu
    for (const target of [playitDir, userDataDir]) {
      const saved = savedDirs.find((s) => s.targetDir === target);
      try {
        if (fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true });
        }
        if (saved && fs.existsSync(saved.backupDir)) {
          fs.renameSync(saved.backupDir, saved.targetDir);
          console.log(`[KHÔI PHỤC] Đã khôi phục: ${saved.targetDir}`);
        }
      } catch (err) {
        console.error(`[CẢNH BÁO] Không thể tự khôi phục ${target}: ${err instanceof Error ? err.message : String(err)}`);
        if (saved) {
          console.error(`  Bản sao lưu vẫn còn nguyên tại: ${saved.backupDir}`);
          console.error('  Hãy đóng MCRiu rồi chạy: node tests/update/restore-backup.mjs');
        }
      }
    }
  };

  process.on('exit', restoreAllSync);
  process.on('SIGINT', () => {
    restoreAllSync();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    restoreAllSync();
    process.exit(143);
  });

  try {
    console.log('1. Build bản 1.0.0 và cài đặt (/S)...');
    buildInstaller();
    const setup100 = path.join(releaseDir, 'MCRiu-Setup-1.0.0.exe');
    if (!fs.existsSync(setup100)) throw new Error('Không thấy MCRiu-Setup-1.0.0.exe');
    execFileSync(setup100, ['/S'], { stdio: 'inherit' });
    await sleep(2000);

    console.log('2. Tạo dữ liệu server mẫu & khoá playit để kiểm tra giữ dữ liệu sau cập nhật...');
    fs.mkdirSync(path.join(userDataDir, 'servers', 'keep-me'), { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, 'store.json'),
      JSON.stringify({
        settings: { language: 'vi' },
        servers: [
          {
            id: 'keep-me',
            name: 'ServerGiữNguyên',
            type: 'paper',
            mcVersion: '1.21.11',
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
          },
        ],
        addons: [],
        presets: [],
        backupSchedules: {},
      }),
      'utf8'
    );
    fs.mkdirSync(playitDir, { recursive: true });
    fs.writeFileSync(path.join(playitDir, '.mcpanel-owned'), 'Tạo bởi MCRiu.\r\n');
    fs.writeFileSync(path.join(playitDir, 'playit.toml'), 'secret_key = "abcdef0123456789abcdef0123456789"\n');

    console.log('3. Tạm đổi version -> 1.0.1, build MCRiu-Setup-1.0.1.exe + latest.yml...');
    const pkg101 = originalPkgRaw.replace(/"version":\s*"[^"]+"/, '"version": "1.0.1"');
    fs.writeFileSync(pkgPath, pkg101, 'utf8');
    try {
      buildInstaller();
    } finally {
      fs.writeFileSync(pkgPath, originalPkgRaw, 'utf8');
    }

    for (const f of ['latest.yml', 'MCRiu-Setup-1.0.1.exe', 'MCRiu-Setup-1.0.1.exe.blockmap']) {
      const src = path.join(releaseDir, f);
      if (!fs.existsSync(src)) throw new Error(`Thiếu file phát hành: ${f}`);
      fs.copyFileSync(src, path.join(tmpFeedDir, f));
    }

    console.log('4. Dựng HTTP server cục bộ phục vụ bản 1.0.1...');
    const srvInfo = await startStaticServer(tmpFeedDir);
    httpSrv = srvInfo.server;
    const feedUrl = `http://127.0.0.1:${srvInfo.port}`;
    console.log('   Feed URL:', feedUrl);

    console.log('5. Mở MCRiu 1.0.0 với MCRIU_UPDATE_URL để phát hiện, tải và cài 1.0.1...');
    const app100 = await electron.launch({
      executablePath: installedExe,
      env: { ...process.env, MCRIU_UPDATE_URL: feedUrl, MCRIU_UPDATE_SILENT: '1' },
    });
    await app100.evaluate(({ shell }) => {
      shell.openExternal = async () => {};
    });

    const page = await app100.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    await page.getByRole('button', { name: /Cài đặt|Settings/i }).first().click();
    await page.getByTestId('update-card').waitFor({ timeout: 10000 });
    const verBefore = await page.getByTestId('update-current-version').textContent();
    console.log('   Version trước cập nhật:', verBefore?.trim());

    const downloadBtn = page.getByTestId('update-download-btn');
    await downloadBtn.waitFor({ timeout: 25000 });
    console.log('   Phát hiện bản 1.0.1: YES');
    await downloadBtn.click();

    const installBtn = page.getByTestId('update-install-btn');
    await installBtn.waitFor({ timeout: 60000 });
    console.log('   Tải xong bản 1.0.1: YES');

    await installBtn.click();
    await app100.waitForEvent('close', { timeout: 30000 }).catch(() => {});

    console.log('6. Chờ trình cài đặt cập nhật hoàn tất và xác minh bản 1.0.1...');
    const asarPath = path.join(installedDir, 'resources', 'app.asar');
    const prevMtime = fs.existsSync(asarPath) ? fs.statSync(asarPath).mtimeMs : 0;
    let asarUpdated = false;
    for (let i = 0; i < 45; i++) {
      await sleep(1000);
      try {
        const curMtime = fs.existsSync(asarPath) ? fs.statSync(asarPath).mtimeMs : 0;
        if (curMtime > prevMtime) {
          asarUpdated = true;
          await sleep(2000);
          break;
        }
      } catch {}
    }

    try {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', "Get-Process MCRiu -ErrorAction SilentlyContinue | Stop-Process -Force"],
        { stdio: 'ignore' }
      );
    } catch {}
    await sleep(1500);

    let uiVersion = '';
    let serverKeptInUi = false;
    const app101 = await electron.launch({
      executablePath: installedExe,
      env: { ...process.env },
    });
    await app101.evaluate(({ shell }) => {
      shell.openExternal = async () => {};
    });
    try {
      const p2 = await app101.firstWindow();
      await p2.waitForLoadState('domcontentloaded');
      await p2.getByText('ServerGiữNguyên').waitFor({ timeout: 15000 });
      serverKeptInUi = true;
      await p2.getByRole('button', { name: /Cài đặt|Settings/i }).first().click();
      await p2.getByTestId('update-current-version').waitFor({ timeout: 10000 });
      uiVersion = (await p2.getByTestId('update-current-version').textContent())?.trim() || '';
    } finally {
      await app101.close();
    }

    const checks = {
      asarUpdated,
      uiShowsVersion101: uiVersion.includes('1.0.1'),
      serverKeptInUi,
      storeKeptOnDisk: fs.existsSync(path.join(userDataDir, 'store.json')),
      desktopShortcutExists: fs.existsSync(path.join(desktop, 'MCRiu.lnk')),
      startMenuShortcutExists: fs.existsSync(path.join(startMenu, 'MCRiu.lnk')),
      playitExeBundled: fs.existsSync(path.join(installedDir, 'resources', 'playit', 'playit.exe')),
      playitKeyPreserved: fs.existsSync(path.join(playitDir, 'playit.toml')),
      playitMarkerPreserved: fs.existsSync(path.join(playitDir, '.mcpanel-owned')),
    };
    console.log('Kết quả kiểm tra sau cập nhật 1.0.0 -> 1.0.1:');
    console.log(JSON.stringify({ asarUpdated, uiVersion, checks }, null, 2));

    const failed = Object.entries(checks).filter(([, ok]) => !ok);
    if (failed.length > 0) {
      throw new Error('Failed update checks: ' + JSON.stringify(failed));
    }
    console.log('ALL LOCAL AUTO-UPDATE CHECKS PASSED!');
  } finally {
    restoreAllSync();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
