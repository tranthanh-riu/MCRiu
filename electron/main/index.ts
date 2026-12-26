import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, safeStorage, shell } from 'electron';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { autoUpdater } from 'electron-updater';
import { setDataDir } from '../../backend/src/config.js';
import { migrateLegacyDataDir } from '../../backend/src/services/data-migration.js';
import { registerSafeStorage } from '../../backend/src/db/secrets.js';
import { runUpgradeCleanup } from '../../backend/src/services/upgrade-cleanup.js';
import { getSetting, setSetting } from '../../backend/src/db/store.js';
import {
  countRunningServers,
  hasRunningServers,
  setMetricsPollingActive,
  stopAllRunningServers,
} from '../../backend/src/services/server-manager.js';
import { initAllBackupSchedules } from '../../backend/src/services/backup-service.js';
import { initPlayit, setPlayitBinaryPath, shutdownPlayit } from '../../backend/src/services/playit-service.js';
import { registerIpcHandlers } from './ipc.js';
import { initFileLog } from '../../backend/src/services/diagnostics.js';
import { initDiscordNotifier } from '../../backend/src/services/discord-notifier.js';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

// Chuyển dữ liệu từ bản cũ sang %APPDATA%\MCRiu TRƯỚC requestSingleInstanceLock và setDataDir.
// Bản cũ lưu ở %APPDATA%\mc-panel (theo "name" trong package.json cũ, KHÔNG phải productName);
// "MC Panel" giữ lại để phòng máy nào đó dùng tên này. Lấy thư mục đầu tiên có store.json.
const customDataDir = process.env.MC_DATA_DIR;
let resolvedDataDir = customDataDir || app.getPath('userData');
let migrationSafeForLegacyCleanup = false;
if (!customDataDir) {
  const newUserData = app.getPath('userData');
  const legacyCandidates = ['mc-panel', 'MC Panel'].map((n) => path.join(path.dirname(newUserData), n));
  const oldUserData =
    legacyCandidates.find((d) => fs.existsSync(path.join(d, 'store.json'))) ?? legacyCandidates[0];
  const mig = migrateLegacyDataDir({ oldDir: oldUserData, newDir: newUserData });
  resolvedDataDir = mig.activeDir;
  migrationSafeForLegacyCleanup = !mig.error;
}

// Enforce single instance (sau khi chuyển dữ liệu xong)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    openOrFocusMainWindow();
  });
}

// Initialize dataDir early (before app.whenReady) so we can read hardware_acceleration setting
setDataDir(resolvedDataDir);
initFileLog();
if (getSetting('hardware_acceleration', 'false') !== 'true') {
  app.disableHardwareAcceleration();
  // Không cần SwiftShader (WebGL phần mềm) — app không dùng WebGL; bớt ~20 MB ở tiến trình GPU.
  app.commandLine.appendSwitch('disable-software-rasterizer');
}
// Chạy dịch vụ mạng của Chromium ngay trong tiến trình chính thay vì tách riêng: bớt 1 tiến trình (~50 MB).
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');

function openOrFocusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.focus();
}

/**
 * Gỡ bản cài đặt cũ "MC Panel" ở %LOCALAPPDATA%\Programs\MC Panel sau khi đã chuyển xong dữ liệu.
 * Tạm bảo vệ file .mcpanel-owned để trình gỡ bản cũ không xoá khoá playit_gg của người dùng.
 */
function uninstallLegacyMcPanelIfPresent(): void {
  if (process.platform !== 'win32' || !app.isPackaged || customDataDir || !migrationSafeForLegacyCleanup) return;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const legacyUninstaller = path.join(localAppData, 'Programs', 'MC Panel', 'Uninstall MC Panel.exe');
  if (!fs.existsSync(legacyUninstaller)) return;

  const playitDir = path.join(localAppData, 'playit_gg');
  const marker = path.join(playitDir, '.mcpanel-owned');
  const backupMarker = path.join(playitDir, '.mcpanel-owned.mcriu-keep');
  let protectedMarker = false;
  try {
    if (fs.existsSync(marker)) {
      fs.renameSync(marker, backupMarker);
      protectedMarker = true;
    }
  } catch {
    // Nếu không đổi tên được thì không mạo hiểm chạy trình gỡ cũ
    return;
  }

  execFile(legacyUninstaller, ['/S', '--updated'], { windowsHide: true }, () => {
    if (protectedMarker) {
      try {
        if (fs.existsSync(backupMarker) && !fs.existsSync(marker)) {
          fs.renameSync(backupMarker, marker);
        }
      } catch {
        // ignore
      }
    }
    // Dọn lối tắt cũ nếu còn sót
    for (const lnk of [
      path.join(app.getPath('desktop'), 'MC Panel.lnk'),
      path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'MC Panel.lnk'),
    ]) {
      try {
        if (fs.existsSync(lnk)) fs.unlinkSync(lnk);
      } catch {
        // ignore
      }
    }
  });
}

// fileName: 'icon.png' (cửa sổ, 256px) hoặc 'tray.png' (khay hệ thống, 16px vẽ riêng;
// Electron tự chọn tray@2x.png / tray@3x.png trên màn hình độ phân giải cao)
function getAppIcon(fileName = 'icon.png') {
  const candidates = [
    path.join(process.resourcesPath || '', 'build', fileName),
    path.join(app.getAppPath(), 'build', fileName),
    path.join(__dirname, '../../build', fileName),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) return img;
    }
  }
  return nativeImage.createEmpty();
}

// playit.exe: đóng gói vào resources/playit khi build, nằm ở vendor/playit khi chạy dev
function findPlayitBinary(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'playit', 'playit.exe'),
    path.join(app.getAppPath(), 'vendor', 'playit', 'playit.exe'),
    path.join(__dirname, '../../vendor/playit/playit.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

// ==================== Ngôn ngữ (menu khay, hộp thoại của main process) ====================
type Lang = 'vi' | 'en';
const MAIN_TEXT = {
  vi: {
    windowTitle: 'MC RIU — Quản lý Server Minecraft',
    trayTooltip: 'MC RIU — Quản lý Server Minecraft',
    trayOpen: 'Mở MC RIU',
    trayQuit: 'Thoát hoàn toàn (dừng mọi server)',
    updTitle: 'Có bản cập nhật mới',
    updTrayBody: 'MC RIU phiên bản {version} đã sẵn sàng. Mở mục Cài đặt để cập nhật.',
    updMessage: 'MC RIU phiên bản {version} đã sẵn sàng.',
    updDetail: 'Bạn có muốn tải bản cập nhật này ngay bây giờ không? Dữ liệu server và world của bạn sẽ được giữ nguyên.',
    updDownload: 'Tải về',
    later: 'Để sau',
    readyTitle: 'Sẵn sàng cài đặt cập nhật',
    readyMessage: 'Bản cập nhật mới đã tải xong.',
    readyDetail: 'Ứng dụng sẽ dừng an toàn các server đang chạy, cài bản mới và mở lại. Bạn muốn cài ngay không?',
    readyInstall: 'Cài ngay',
  },
  en: {
    windowTitle: 'MC RIU — Minecraft Server Manager',
    trayTooltip: 'MC RIU — Minecraft Server Manager',
    trayOpen: 'Open MC RIU',
    trayQuit: 'Quit completely (stop all servers)',
    updTitle: 'Update available',
    updTrayBody: 'MC RIU version {version} is available. Open Settings to update.',
    updMessage: 'MC RIU version {version} is available.',
    updDetail: 'Do you want to download this update now? Your servers and worlds will be kept.',
    updDownload: 'Download',
    later: 'Later',
    readyTitle: 'Ready to install update',
    readyMessage: 'The update has been downloaded.',
    readyDetail: 'The app will safely stop running servers, install the update and reopen. Install now?',
    readyInstall: 'Install now',
  },
} as const;

function currentLang(): Lang {
  const saved = getSetting('language', '');
  if (saved === 'vi' || saved === 'en') return saved;
  return 'vi'; // khớp với mặc định của giao diện (frontend/src/i18n)
}
function mt(key: keyof (typeof MAIN_TEXT)['vi'], params: Record<string, string> = {}): string {
  let s: string = MAIN_TEXT[currentLang()][key];
  for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(v);
  return s;
}

// ==================== Lối tắt (shortcut) ====================
const APP_ID = 'com.mcriu.desktop'; // trùng appId trong electron-builder.config.cjs
const SHORTCUT_NAME = 'MC RIU.lnk';

function shortcutPaths(where: 'desktop' | 'startMenu'): { user: string; allUsers: string } {
  if (where === 'desktop') {
    return {
      user: path.join(app.getPath('desktop'), SHORTCUT_NAME),
      allUsers: path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop', SHORTCUT_NAME),
    };
  }
  const programs = ['Microsoft', 'Windows', 'Start Menu', 'Programs', SHORTCUT_NAME];
  return {
    user: path.join(app.getPath('appData'), ...programs),
    allUsers: path.join(process.env.ProgramData || 'C:\\ProgramData', ...programs),
  };
}

function getShortcutStatus() {
  // Chỉ bản đã cài trên Windows mới tạo được (bản dev sẽ trỏ nhầm vào electron.exe)
  const supported = process.platform === 'win32' && app.isPackaged;
  const exists = (where: 'desktop' | 'startMenu') => {
    const p = shortcutPaths(where);
    return fs.existsSync(p.user) || fs.existsSync(p.allUsers);
  };
  return { supported, desktop: supported && exists('desktop'), startMenu: supported && exists('startMenu') };
}

function createShortcut(where: 'desktop' | 'startMenu'): void {
  if (!getShortcutStatus().supported) {
    throw new Error('Chỉ tạo được lối tắt khi chạy bản đã cài đặt trên Windows.');
  }
  const target = shortcutPaths(where).user;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const ok = shell.writeShortcutLink(target, fs.existsSync(target) ? 'replace' : 'create', {
    target: process.execPath,
    cwd: path.dirname(process.execPath),
    icon: process.execPath,
    iconIndex: 0,
    description: 'MC RIU — Quản lý Server Minecraft',
    appUserModelId: APP_ID,
  });
  if (!ok) throw new Error('Windows không cho tạo lối tắt ở: ' + target);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: mt('windowTitle'),
    backgroundColor: '#0c0e0d',
    icon: getAppIcon(process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });

  // Pause metrics polling while window is hidden/minimized/closed to save CPU & RAM
  mainWindow.on('show', () => setMetricsPollingActive(true));
  mainWindow.on('restore', () => setMetricsPollingActive(true));
  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.focus();
    }
  });
  mainWindow.on('hide', () => setMetricsPollingActive(false));
  mainWindow.on('minimize', () => setMetricsPollingActive(false));
  mainWindow.on('closed', () => {
    setMetricsPollingActive(false);
    mainWindow = null;
  });

  // Destroy window completely when minimizing to tray so renderer & GPU memory are freed
  // Backend & running Minecraft servers stay alive in the main process
  mainWindow.on('close', (e) => {
    const minimizeToTray = getSetting('minimize_to_tray', 'true') !== 'false';
    if (!isQuitting && minimizeToTray) {
      e.preventDefault();
      setMetricsPollingActive(false);
      const win = mainWindow;
      mainWindow = null;
      win?.destroy();
    }
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

function createTray(): void {
  // Không resize icon 256px xuống (bị nhòe): dùng tray.png vẽ sẵn 16px
  let icon = getAppIcon('tray.png');
  if (icon.isEmpty()) icon = getAppIcon().resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(icon);
  rebuildTrayMenu();
  tray.on('double-click', () => {
    openOrFocusMainWindow();
  });
}

/** Dựng lại menu khay theo ngôn ngữ hiện tại (gọi lại khi người dùng đổi ngôn ngữ) */
function rebuildTrayMenu(): void {
  if (!tray) return;
  const tooltip = mt('trayTooltip');
  const openLabel = mt('trayOpen');
  const quitLabel = mt('trayQuit');
  tray.setToolTip(tooltip);
  const menu = Menu.buildFromTemplate([
    { label: openLabel, click: () => openOrFocusMainWindow() },
    { type: 'separator' },
    { label: quitLabel, click: () => void quitGracefully() },
  ]);
  tray.setContextMenu(menu);
  (globalThis as Record<string, unknown>).__mcriuTrayState = { lang: currentLang(), tooltip, openLabel, quitLabel };
}

async function quitGracefully(): Promise<void> {
  if (isQuitting) return;
  isQuitting = true;

  if (hasRunningServers()) {
    try {
      await stopAllRunningServers();
    } catch {
      // ignore
    }
  }
  shutdownPlayit();
  tray?.destroy();
  app.exit(0);
}

interface UpdateState {
  supported: boolean;
  currentVersion: string;
  status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  releaseNotes?: string;
  percent?: number;
  error?: string;
  checkedAt?: number;
}

const customUpdateUrl = process.env.MCRIU_UPDATE_URL?.trim() || '';
const isUpdaterSupported = app.isPackaged || Boolean(customUpdateUrl);

let updateState: UpdateState = {
  supported: isUpdaterSupported,
  currentVersion: app.getVersion(),
  status: 'idle',
};

function emitUpdateState(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:update:state', updateState);
  }
}

function setUpdateState(patch: Partial<UpdateState>): void {
  updateState = { ...updateState, ...patch, supported: isUpdaterSupported, currentVersion: app.getVersion() };
  emitUpdateState();
}

function normalizeReleaseNotes(notes: unknown): string | undefined {
  if (!notes) return undefined;
  let text = '';
  if (typeof notes === 'string') {
    text = notes;
  } else if (Array.isArray(notes)) {
    text = notes
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'note' in item) return String((item as { note?: unknown }).note || '');
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  const clean = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) return undefined;
  return clean.length > 600 ? clean.slice(0, 597) + '...' : clean;
}

let updateCheckInFlight = false;
async function checkForUpdatesSafe(): Promise<UpdateState> {
  if (!isUpdaterSupported) return updateState;
  if (updateCheckInFlight || updateState.status === 'downloading') return updateState;
  updateCheckInFlight = true;
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    setUpdateState({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      checkedAt: Date.now(),
    });
  } finally {
    updateCheckInFlight = false;
  }
  return updateState;
}

function setupAutoUpdater(): void {
  if (!isUpdaterSupported) return;

  if (customUpdateUrl) {
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: 'generic', url: customUpdateUrl });
  }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('checking-for-update', () => {
    setUpdateState({ status: 'checking', error: undefined });
  });

  autoUpdater.on('update-available', (info) => {
    const prevVersion = updateState.version;
    const prevStatus = updateState.status;
    setUpdateState({
      status: 'available',
      version: info.version,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      percent: undefined,
      error: undefined,
      checkedAt: Date.now(),
    });
    // Thông báo nhẹ ở khay hệ thống (không hiện hộp thoại chặn màn hình)
    if (process.platform === 'win32' && tray && (prevStatus !== 'available' || prevVersion !== info.version)) {
      try {
        tray.displayBalloon({
          iconType: 'info',
          title: mt('updTitle'),
          content: mt('updTrayBody', { version: info.version }),
        });
      } catch {
        // ignore
      }
    }
  });

  autoUpdater.on('update-not-available', () => {
    setUpdateState({
      status: 'up-to-date',
      version: undefined,
      releaseNotes: undefined,
      percent: undefined,
      error: undefined,
      checkedAt: Date.now(),
    });
  });

  autoUpdater.on('download-progress', (p) => {
    setUpdateState({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round(p.percent || 0))),
      error: undefined,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    setUpdateState({
      status: 'downloaded',
      version: info.version || updateState.version,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes) ?? updateState.releaseNotes,
      percent: 100,
      error: undefined,
    });
  });

  autoUpdater.on('error', (err) => {
    setUpdateState({
      status: 'error',
      error: err instanceof Error ? err.message : String(err),
      checkedAt: Date.now(),
    });
  });

  // Tự kiểm tra lúc mở app (chậm ~10 giây) và 6 giờ một lần
  const initialDelay = customUpdateUrl ? 1_500 : 10_000;
  setTimeout(() => void checkForUpdatesSafe(), initialDelay).unref();
  setInterval(() => void checkForUpdatesSafe(), 6 * 60 * 60 * 1000).unref();
}

app.whenReady().then(() => {
  registerSafeStorage(safeStorage);
  // Dọn dẹp sau khi cập nhật (chạy nền, không chặn mở cửa sổ; khi chạy test với MC_DATA_DIR không đụng LOCALAPPDATA thật)
  const localAppDataForCleanup = customDataDir
    ? path.join(resolvedDataDir, '_localAppData')
    : process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  void runUpgradeCleanup(
    {
      appData: customDataDir ? path.join(resolvedDataDir, '_appData') : app.getPath('appData'),
      localAppData: localAppDataForCleanup,
      userData: resolvedDataDir,
      installDir: path.dirname(process.execPath),
      isUpdateDownloading: () => updateState.status === 'downloading',
    },
    app.getVersion()
  ).catch((err) => {
    console.warn('[upgrade-cleanup] Lỗi ngoài dự kiến:', err instanceof Error ? err.message : String(err));
  });
  initAllBackupSchedules();
  initDiscordNotifier();
  setPlayitBinaryPath(findPlayitBinary());
  initPlayit();

  // Cùng ID với lối tắt để ghim taskbar / Start không bị tách thành 2 biểu tượng
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  registerIpcHandlers(() => mainWindow);
  // Nút "Thoát hẳn" trong giao diện: trả lời renderer trước, rồi mới dừng server và thoát
  // Giao diện báo ngôn ngữ đang dùng: lưu lại để menu khay / hộp thoại / tiêu đề cửa sổ dùng cùng ngôn ngữ
  ipcMain.handle('app:setLanguage', (_e, lang: unknown) => {
    if (lang !== 'vi' && lang !== 'en') return { ok: false, error: 'Unsupported language' };
    if (getSetting('language', '') !== lang) setSetting('language', lang);
    rebuildTrayMenu();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(mt('windowTitle'));
    return { ok: true, data: lang };
  });
  ipcMain.handle('app:runningCount', () => ({ ok: true, data: countRunningServers() }));
  ipcMain.handle('app:quit', () => {
    setTimeout(() => void quitGracefully(), 50);
    return { ok: true, data: null };
  });
  // Cập nhật ứng dụng (từ thẻ Cập nhật trong trang Cài đặt)
  ipcMain.handle('app:update:status', () => ({ ok: true, data: updateState }));
  ipcMain.handle('app:update:check', async () => {
    const state = await checkForUpdatesSafe();
    return { ok: true, data: state };
  });
  ipcMain.handle('app:update:download', async () => {
    if (!isUpdaterSupported) return { ok: false, error: 'Chỉ có ở bản cài đặt.' };
    if (updateState.status === 'downloading' || updateState.status === 'downloaded') {
      return { ok: true, data: updateState };
    }
    setUpdateState({ status: 'downloading', percent: 0, error: undefined });
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true, data: updateState };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateState({ status: 'error', error: msg });
      return { ok: false, error: msg };
    }
  });
  ipcMain.handle('app:update:install', async () => {
    if (!isUpdaterSupported || updateState.status !== 'downloaded') {
      return { ok: false, error: 'Chưa có bản cập nhật nào sẵn sàng để cài.' };
    }
    isQuitting = true;
    try {
      if (hasRunningServers()) await stopAllRunningServers();
    } catch {
      // ignore
    }
    shutdownPlayit();
    tray?.destroy();
    const isSilent = process.env.MCRIU_UPDATE_SILENT === '1';
    setTimeout(() => {
      autoUpdater.quitAndInstall(isSilent, true);
    }, 100);
    return { ok: true, data: null };
  });
  // Lối tắt mở app (Desktop / Start menu): bộ cài đã tạo sẵn, đây là để tạo lại khi người dùng lỡ xoá
  ipcMain.handle('app:shortcuts:get', () => ({ ok: true, data: getShortcutStatus() }));
  ipcMain.handle('app:shortcuts:create', (_e, where: unknown) => {
    try {
      createShortcut(where === 'startMenu' ? 'startMenu' : 'desktop');
      return { ok: true, data: getShortcutStatus() };
    } catch (err) {
      return { ok: false, error: (err as Error).message || String(err) };
    }
  });
  createWindow();
  createTray();
  setupAutoUpdater();
  uninstallLegacyMcPanelIfPresent();

  app.on('activate', () => {
    openOrFocusMainWindow();
  });
});

// Dù thoát theo đường nào cũng không để playit.exe chạy sót
app.on('will-quit', () => shutdownPlayit());

app.on('before-quit', (e) => {
  if (!isQuitting && hasRunningServers()) {
    e.preventDefault();
    quitGracefully();
    return;
  }
  isQuitting = true;
});

app.on('window-all-closed', () => {
  // Keep running in tray on Windows/Linux until user quits explicitly
  if (isQuitting) {
    app.quit();
  }
});
