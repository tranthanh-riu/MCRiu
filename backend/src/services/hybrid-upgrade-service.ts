/**
 * Dịch vụ nâng cấp server Vanilla -> Fabric và bật/tắt Chế độ hỗn hợp (acc chính chủ + acc crack).
 *
 * Các tuỳ chọn cấu hình được xác minh trực tiếp từ mã nguồn chính thức:
 * - LibreLogin (Paper/Purpur):
 *   https://github.com/kyngs/LibreLogin/blob/master/Plugin/src/main/java/xyz/kyngs/librelogin/common/config/ConfigurationKeys.java
 *   https://github.com/kyngs/LibreLogin/blob/master/Plugin/src/main/java/xyz/kyngs/librelogin/common/config/NewUUIDCreator.java
 *   https://github.com/kyngs/LibreLogin/blob/master/Plugin/src/main/java/xyz/kyngs/librelogin/paper/PaperLibreLogin.java
 *   File: plugins/LibreLogin/config.conf (thư mục = tên plugin "LibreLogin")
 *     - auto-register = true       (tự đăng ký acc chính chủ; acc crack KHÔNG dùng được tên chính chủ)
 *     - new-uuid-creator = MOJANG  (giữ UUID chính chủ từ Mojang, acc crack dùng UUID offline)
 *   BẮT BUỘC online-mode=false: PaperLibreLogin tự tắt nếu server đang online mode.
 *
 * - EasyAuth (Fabric):
 *   https://github.com/NikitaCartes/EasyAuth/blob/master/src/main/java/xyz/nikitacartes/easyauth/config/MainConfigV1.java
 *   https://github.com/NikitaCartes/EasyAuth/blob/master/src/main/java/xyz/nikitacartes/easyauth/config/ExtendedConfigV1.java
 *   https://github.com/NikitaCartes/EasyAuth/blob/master/src/main/java/xyz/nikitacartes/easyauth/config/ConfigTemplate.java
 *   File: config/EasyAuth/main.conf
 *     - premium-auto-login = true
 *     - offline-by-default = false
 *   File: config/EasyAuth/extended.conf
 *     - forced-offline-uuid = false
 *     - prevent-offline-players-with-online-usernames = true
 *   BẮT BUỘC online-mode=true (wiki "AutoLogin Mojang accounts": "Set online-mode to true in
 *   server.properties. Then, set the premium-auto-login to true in main.conf"). EasyAuth tự cho acc crack vào.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getBackupsDir } from '../config.js';
import { updateStore } from '../db/store.js';
import { isRemoteServer } from '../backends/registry.js';
import { downloadFile, fetchJson } from '../utils/http.js';
import { createBackup, type BackupInfo } from './backup-service.js';
import { getServerProperties, saveServerProperties } from './file-service.js';
import {
  deleteAddonAsync,
  getAddonDirInfo,
  installFromProvider,
  listInstalledAddonsAsync,
} from './addon-service.js';
import {
  getServer,
  getServerDir,
  getServerRow,
  onAnyServerEvent,
  startServer,
  stopServer,
  type ServerSummary,
} from './server-manager.js';
import { resolveServerDownload, type ServerType } from './version-service.js';

export interface AuthProtectionStatus {
  protected: boolean;
  pluginName: string | null;
  fileNames: string[];
}

export interface ConvertToFabricResult {
  server: ServerSummary;
  backup: BackupInfo;
  backupPath: string;
  loaderVersion: string | null;
}

export interface HybridModeResult {
  server: ServerSummary;
  backup: BackupInfo;
  backupPath: string;
  installedFiles: string[];
  authPluginName: string;
}

export interface HybridServiceDeps {
  createBackup?: typeof createBackup;
  resolveServerDownload?: typeof resolveServerDownload;
  downloadFile?: typeof downloadFile;
  fetchJson?: typeof fetchJson;
  installFromProvider?: typeof installFromProvider;
  deleteAddonAsync?: typeof deleteAddonAsync;
  getServerProperties?: typeof getServerProperties;
  saveServerProperties?: typeof saveServerProperties;
  startServer?: typeof startServer;
  stopServer?: typeof stopServer;
  waitForServerStatus?: (serverId: string, target: 'running' | 'stopped', timeoutMs: number) => Promise<void>;
  /** Tuỳ chọn cho unit test: bỏ qua khởi động lại sau khi bật chế độ hỗn hợp */
  autoStartAfterEnable?: boolean;
  /** Tuỳ chọn cho unit test: hook tạo file cấu hình thay cho việc chạy server lần đầu */
  bootstrapConfig?: (serverId: string, serverDir: string, serverType: ServerType) => Promise<void>;
}

function makeCodeError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export function waitForServerStatusDefault(
  serverId: string,
  target: 'running' | 'stopped',
  timeoutMs: number
): Promise<void> {
  const cur = getServer(serverId);
  if (target === 'stopped' && (!cur || cur.status === 'stopped' || cur.status === 'crashed' || cur.status === 'error')) {
    return Promise.resolve();
  }
  if (target === 'running' && cur?.status === 'running') {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`Hết thời gian chờ server chuyển sang trạng thái ${target}.`));
    }, timeoutMs);

    const unsub = onAnyServerEvent((evServerId, ev) => {
      if (evServerId !== serverId || ev.type !== 'status') return;
      if (target === 'stopped' && (ev.status === 'stopped' || ev.status === 'crashed' || ev.status === 'error')) {
        clearTimeout(timer);
        unsub();
        resolve();
      } else if (target === 'running' && ev.status === 'running') {
        clearTimeout(timer);
        unsub();
        resolve();
      } else if (target === 'running' && (ev.status === 'crashed' || ev.status === 'error' || ev.status === 'stopped')) {
        clearTimeout(timer);
        unsub();
        reject(new Error(ev.lastError || 'Server dừng bất ngờ trong lúc khởi tạo cấu hình.'));
      }
    });
  });
}

/**
 * Cập nhật cặp key = value trong file HOCON (.conf) mà vẫn giữ nguyên comment và các dòng khác.
 */
export function patchHoconFile(content: string, updates: Record<string, string>): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const seen = new Set<string>();

  const nextLines = lines.map((line) => {
    for (const [key, value] of Object.entries(updates)) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`^(\\s*${escaped}\\s*[:=]\\s*)([^#\\r\\n]*)(.*)$`);
      const m = line.match(re);
      if (m) {
        seen.add(key);
        const suffix = m[3] ? ` ${m[3].trimStart()}` : '';
        return `${m[1]}${value}${suffix}`;
      }
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      nextLines.push(`${key} = ${value}`);
    }
  }

  return nextLines.join(eol);
}

/**
 * Phát hiện server đã cài plugin/mod đăng nhập (LibreLogin, EasyAuth, AuthMe) hay chưa.
 */
export async function detectAuthProtection(serverId: string): Promise<AuthProtectionStatus> {
  const row = getServerRow(serverId);
  if (!row || row.type === 'vanilla') {
    return { protected: false, pluginName: null, fileNames: [] };
  }
  try {
    const { addons } = await listInstalledAddonsAsync(serverId);
    const enabled = addons.filter((a) => a.enabled);
    const matches: Array<{ name: string; fileName: string }> = [];

    for (const a of enabled) {
      const haystack = `${a.fileName} ${a.projectSlug || ''} ${a.meta?.id || ''} ${a.meta?.name || ''}`.toLowerCase();
      if (haystack.includes('librelogin')) {
        matches.push({ name: 'LibreLogin', fileName: a.fileName });
      } else if (haystack.includes('easyauth')) {
        matches.push({ name: 'EasyAuth', fileName: a.fileName });
      } else if (haystack.includes('authme')) {
        matches.push({ name: 'AuthMe', fileName: a.fileName });
      }
    }

    if (matches.length === 0) {
      return { protected: false, pluginName: null, fileNames: [] };
    }
    return {
      protected: true,
      pluginName: matches[0].name,
      fileNames: matches.map((m) => m.fileName),
    };
  } catch {
    return { protected: false, pluginName: null, fileNames: [] };
  }
}

/**
 * A. Chuyển server Vanilla (cục bộ) sang Fabric mà vẫn giữ nguyên gameplay Vanilla, world và file cấu hình.
 */
export async function convertVanillaToFabric(
  serverId: string,
  deps: HybridServiceDeps = {}
): Promise<ConvertToFabricResult> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (isRemoteServer(row)) {
    throw new Error('Chỉ hỗ trợ chuyển sang Fabric cho server chạy trên máy này.');
  }
  if (row.type !== 'vanilla') {
    throw new Error('Chỉ áp dụng cho server loại Vanilla.');
  }

  const srv = getServer(serverId);
  if (srv && (srv.status === 'running' || srv.status === 'starting' || srv.status === 'stopping')) {
    throw makeCodeError('SERVER_RUNNING', 'Server đang chạy. Hãy dừng server trước khi chuyển sang Fabric.');
  }

  const doFetchJson = deps.fetchJson ?? fetchJson;
  const doResolveDownload = deps.resolveServerDownload ?? resolveServerDownload;
  const doDownloadFile = deps.downloadFile ?? downloadFile;
  const doCreateBackup = deps.createBackup ?? createBackup;

  // b. Kiểm tra Fabric có hỗ trợ đúng phiên bản Minecraft của server không
  const fabricGames = await doFetchJson<Array<{ version: string; stable: boolean }>>(
    'https://meta.fabricmc.net/v2/versions/game'
  );
  if (!Array.isArray(fabricGames) || !fabricGames.some((g) => g.version === row.mcVersion)) {
    throw new Error(`Fabric chưa hỗ trợ Minecraft phiên bản ${row.mcVersion}. Không có thay đổi nào được thực hiện.`);
  }

  const dlInfo = await doResolveDownload('fabric', row.mcVersion);

  // c. Tạo backup bằng backup-service sẵn có. Lỗi thì DỪNG.
  let backup: BackupInfo;
  try {
    backup = await doCreateBackup(serverId);
  } catch (err) {
    throw new Error(`Không thể tạo backup trước khi chuyển sang Fabric: ${err instanceof Error ? err.message : String(err)}`);
  }
  const backupPath = path.join(getBackupsDir(), serverId, backup.fileName);

  const serverDir = getServerDir(serverId);
  const oldJarPath = path.join(serverDir, row.jarFile);
  const targetJarPath = path.join(serverDir, dlInfo.fileName);
  const tmpJarPath = path.join(serverDir, `.fabric-upgrade-${Date.now()}.jar`);
  const oldJarBackupPath = path.join(serverDir, `.vanilla-backup-${Date.now()}.jar`);
  let movedOldJar = false;

  try {
    // d. Tải Fabric server launcher vào file tạm (kiểm tra hash nếu có)
    await doDownloadFile(dlInfo.downloadUrl, tmpJarPath, undefined, {}, dlInfo.hashCheck);

    if (fs.existsSync(oldJarPath)) {
      fs.renameSync(oldJarPath, oldJarBackupPath);
      movedOldJar = true;
    }
    fs.renameSync(tmpJarPath, targetJarPath);

    // e. Tạo thư mục mods và đổi type trong store sang 'fabric'
    fs.mkdirSync(path.join(serverDir, 'mods'), { recursive: true });
    updateStore((st) => {
      const target = st.servers.find((s) => s.id === serverId);
      if (target) {
        target.type = 'fabric';
        target.jarFile = dlInfo.fileName;
        target.loaderVersion = dlInfo.loaderVersion || null;
        target.updatedAt = new Date().toISOString();
      }
    });

    if (movedOldJar && fs.existsSync(oldJarBackupPath)) {
      fs.rmSync(oldJarBackupPath, { force: true });
    }

    return {
      server: getServer(serverId)!,
      backup,
      backupPath,
      loaderVersion: dlInfo.loaderVersion || null,
    };
  } catch (err) {
    // f. Lỗi ở bất kỳ bước nào sau backup: khôi phục file server cũ, type giữ 'vanilla', báo lỗi kèm đường dẫn backup
    try {
      if (fs.existsSync(tmpJarPath)) fs.rmSync(tmpJarPath, { force: true });
      if (movedOldJar && fs.existsSync(oldJarBackupPath)) {
        if (fs.existsSync(targetJarPath)) fs.rmSync(targetJarPath, { force: true });
        fs.renameSync(oldJarBackupPath, oldJarPath);
      }
      updateStore((st) => {
        const target = st.servers.find((s) => s.id === serverId);
        if (target) {
          target.type = 'vanilla';
          target.jarFile = row.jarFile;
          target.loaderVersion = row.loaderVersion;
          target.updatedAt = new Date().toISOString();
        }
      });
    } catch {
      // ignore rollback cleanup errors
    }
    throw new Error(
      `Chuyển sang Fabric thất bại: ${err instanceof Error ? err.message : String(err)}. Đã khôi phục file server cũ. Bản backup nằm tại: ${backupPath}`
    );
  }
}

interface HybridPackagePlan {
  authSlug: string;
  authDisplayName: string;
  skinSlug: string;
  modrinthLoaders: string[];
}

function getHybridPlanForServerType(type: ServerType): HybridPackagePlan {
  if (type === 'paper' || type === 'purpur') {
    return {
      authSlug: 'librelogin',
      authDisplayName: 'LibreLogin',
      skinSlug: 'skinsrestorer',
      modrinthLoaders: ['paper', 'purpur', 'spigot'],
    };
  }
  if (type === 'fabric') {
    return {
      authSlug: 'easyauth',
      authDisplayName: 'EasyAuth',
      skinSlug: 'skinrestorer',
      modrinthLoaders: ['fabric'],
    };
  }
  if (type === 'vanilla') {
    throw makeCodeError(
      'VANILLA_NEEDS_FABRIC',
      'Server Vanilla không cài được plugin/mod. Hãy chuyển sang Fabric trước (vẫn giữ nguyên gameplay Vanilla).'
    );
  }
  throw makeCodeError(
    'UNSUPPORTED_HYBRID_LOADER',
    'Forge/NeoForge hiện chưa hỗ trợ bật chế độ hỗn hợp tự động vì chưa có cặp mod đăng nhập giữ UUID chính chủ ổn định.'
  );
}

async function checkModrinthHasCompatibleVersion(
  slug: string,
  loaders: string[],
  mcVersion: string,
  doFetchJson: typeof fetchJson
): Promise<boolean> {
  const url = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(slug)}/version`);
  url.searchParams.set('loaders', JSON.stringify(loaders));
  url.searchParams.set('game_versions', JSON.stringify([mcVersion]));
  const versions = await doFetchJson<Array<{ id: string }>>(url.toString());
  return Array.isArray(versions) && versions.length > 0;
}

/** online-mode cần đặt khi chế độ hỗn hợp đang bật (LibreLogin cần false, EasyAuth cần true). */
export function hybridOnlineModeFor(type: ServerType): 'true' | 'false' {
  return type === 'fabric' ? 'true' : 'false';
}

/** Cổng TCP trống ngẫu nhiên trên 127.0.0.1 (dùng khi chạy server tạm để tạo file cấu hình). */
async function findFreeLocalPort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Không tìm được cổng trống.'))));
    });
  });
}

const BOOTSTRAP_KEYS = ['online-mode', 'server-ip', 'server-port', 'white-list', 'enforce-whitelist'] as const;

/**
 * Ghi thẳng vài khoá vào server.properties, KHÔNG qua saveServerProperties (hàm đó tự đổi cổng đã lưu
 * của server khi server-port thay đổi, kéo theo playit). value = null nghĩa là xoá dòng đó.
 */
function writePropsRaw(serverDir: string, updates: Record<string, string | null>): void {
  const p = path.join(serverDir, 'server.properties');
  const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const done = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*([^#!=:\s][^=:]*?)\s*[=:]/);
    const key = m?.[1];
    if (key && key in updates) {
      done.add(key);
      const v = updates[key];
      if (v !== null) out.push(`${key}=${v}`);
      continue;
    }
    out.push(line);
  }
  for (const [k, v] of Object.entries(updates)) {
    if (!done.has(k) && v !== null) out.splice(out.length && out[out.length - 1] === '' ? out.length - 1 : out.length, 0, `${k}=${v}`);
  }
  fs.writeFileSync(p, out.join(eol), 'utf8');
}

function getRequiredConfigPaths(serverDir: string, type: ServerType): string[] {
  if (type === 'paper' || type === 'purpur') {
    return [path.join(serverDir, 'plugins', 'LibreLogin', 'config.conf')];
  }
  return [
    path.join(serverDir, 'config', 'EasyAuth', 'main.conf'),
    path.join(serverDir, 'config', 'EasyAuth', 'extended.conf'),
  ];
}

function applyHybridAuthConfig(serverDir: string, type: ServerType): void {
  if (type === 'paper' || type === 'purpur') {
    const cfgPath = path.join(serverDir, 'plugins', 'LibreLogin', 'config.conf');
    if (!fs.existsSync(cfgPath)) {
      throw new Error('LibreLogin chưa tạo file cấu hình plugins/LibreLogin/config.conf.');
    }
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const patched = patchHoconFile(raw, {
      'auto-register': 'true',
      'new-uuid-creator': 'MOJANG',
    });
    fs.writeFileSync(cfgPath, patched, 'utf8');
    return;
  }

  // Fabric: EasyAuth
  const mainPath = path.join(serverDir, 'config', 'EasyAuth', 'main.conf');
  const extPath = path.join(serverDir, 'config', 'EasyAuth', 'extended.conf');
  if (!fs.existsSync(mainPath) || !fs.existsSync(extPath)) {
    throw new Error('EasyAuth chưa tạo đủ file cấu hình config/EasyAuth/main.conf và extended.conf.');
  }
  const mainRaw = fs.readFileSync(mainPath, 'utf8');
  fs.writeFileSync(
    mainPath,
    patchHoconFile(mainRaw, {
      'premium-auto-login': 'true',
      'offline-by-default': 'false',
    }),
    'utf8'
  );
  const extRaw = fs.readFileSync(extPath, 'utf8');
  fs.writeFileSync(
    extPath,
    patchHoconFile(extRaw, {
      'forced-offline-uuid': 'false',
      'prevent-offline-players-with-online-usernames': 'true',
    }),
    'utf8'
  );
}

/**
 * B. Bật "Chế độ hỗn hợp" (acc chính chủ tự vào & giữ UUID, acc crack /register & /login, chống mạo danh OP).
 * Thứ tự BẮT BUỘC: kiểm tra tương thích -> dừng server -> backup -> cài plugin/mod -> cấu hình -> online-mode=false -> khởi động lại.
 */
export async function enableHybridMode(
  serverId: string,
  deps: HybridServiceDeps = {}
): Promise<HybridModeResult> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (isRemoteServer(row)) {
    throw new Error('Chế độ hỗn hợp tự động hiện chỉ hỗ trợ server chạy trên máy này.');
  }

  const plan = getHybridPlanForServerType(row.type);
  const doFetchJson = deps.fetchJson ?? fetchJson;
  const doCreateBackup = deps.createBackup ?? createBackup;
  const doInstall = deps.installFromProvider ?? installFromProvider;
  const doGetProps = deps.getServerProperties ?? getServerProperties;
  const doSaveProps = deps.saveServerProperties ?? saveServerProperties;
  const doStart = deps.startServer ?? startServer;
  const doStop = deps.stopServer ?? stopServer;
  const doWaitStatus = deps.waitForServerStatus ?? waitForServerStatusDefault;

  // 1. Kiểm tra tương thích TRƯỚC KHI đổi bất cứ thứ gì
  const [authOk, skinOk] = await Promise.all([
    checkModrinthHasCompatibleVersion(plan.authSlug, plan.modrinthLoaders, row.mcVersion, doFetchJson),
    checkModrinthHasCompatibleVersion(plan.skinSlug, plan.modrinthLoaders, row.mcVersion, doFetchJson),
  ]);
  if (!authOk) {
    throw new Error(
      `Không tìm thấy bản ${plan.authDisplayName} tương thích với ${row.type} ${row.mcVersion} trên Modrinth. Không có thay đổi nào được thực hiện.`
    );
  }
  if (!skinOk) {
    throw new Error(
      `Không tìm thấy bản ${plan.skinSlug} tương thích với ${row.type} ${row.mcVersion} trên Modrinth. Không có thay đổi nào được thực hiện.`
    );
  }

  // 2. Dừng server nếu đang chạy
  const srvBefore = getServer(serverId);
  if (srvBefore && (srvBefore.status === 'running' || srvBefore.status === 'starting' || srvBefore.status === 'stopping')) {
    if (srvBefore.status !== 'stopping') {
      await doStop(serverId);
    }
    await doWaitStatus(serverId, 'stopped', 30_000);
  }

  // 3. Tạo backup (lỗi thì DỪNG)
  let backup: BackupInfo;
  try {
    backup = await doCreateBackup(serverId);
  } catch (err) {
    throw new Error(`Không thể tạo backup trước khi bật chế độ hỗn hợp: ${err instanceof Error ? err.message : String(err)}`);
  }
  const backupPath = path.join(getBackupsDir(), serverId, backup.fileName);

  const serverDir = getServerDir(serverId);
  const { dir: addonDir } = getAddonDirInfo(serverId);
  const filesBefore = new Set(fs.existsSync(addonDir) ? fs.readdirSync(addonDir) : []);
  const installedFiles: string[] = [];
  const originalProps = await doGetProps(serverId);
  let bootstrapping = false;
  const restoreBootstrapProps = () => {
    const back: Record<string, string | null> = {};
    for (const k of BOOTSTRAP_KEYS) back[k] = k in originalProps ? originalProps[k] : null;
    writePropsRaw(serverDir, back);
  };

  try {
    // 4. Cài plugin/mod + phụ thuộc bắt buộc
    const resAuth = await doInstall(serverId, { source: 'modrinth', projectId: plan.authSlug, autoDeps: true });
    for (const item of resAuth.installed) installedFiles.push(item.fileName);

    const resSkin = await doInstall(serverId, { source: 'modrinth', projectId: plan.skinSlug, autoDeps: true });
    for (const item of resSkin.installed) installedFiles.push(item.fileName);

    // Ghi nhận thêm mọi file jar mới xuất hiện (kể cả phụ thuộc được cài tự động)
    if (fs.existsSync(addonDir)) {
      for (const f of fs.readdirSync(addonDir)) {
        if (!filesBefore.has(f) && !installedFiles.includes(f)) {
          installedFiles.push(f);
        }
      }
    }

    // 5. Nếu plugin/mod chưa có file config -> chạy server 1 lần chờ Done rồi dừng để tạo file config
    const requiredConfigs = getRequiredConfigPaths(serverDir, row.type);
    const missingConfig = requiredConfigs.some((p) => !fs.existsSync(p));
    if (missingConfig) {
      if (deps.bootstrapConfig) {
        await deps.bootstrapConfig(serverId, serverDir, row.type);
      } else {
        // Chạy server 1 lần, CÔ LẬP: chỉ nghe 127.0.0.1 trên cổng tạm (playit trỏ cổng cũ nên không tới được),
        // bật whitelist. LibreLogin chỉ khởi động khi online-mode=false nên đặt tạm luôn giá trị cuối cùng.
        bootstrapping = true;
        const tmpPort = await findFreeLocalPort();
        writePropsRaw(serverDir, {
          'online-mode': hybridOnlineModeFor(row.type),
          'server-ip': '127.0.0.1',
          'server-port': String(tmpPort),
          'white-list': 'true',
          'enforce-whitelist': 'true',
        });
        try {
          await doStart(serverId);
          await doWaitStatus(serverId, 'running', 120_000);
        } finally {
          const st = getServer(serverId)?.status;
          if (st === 'running' || st === 'starting') {
            await doStop(serverId);
            await doWaitStatus(serverId, 'stopped', 60_000);
          }
          restoreBootstrapProps();
          bootstrapping = false;
        }
      }
    }

    // Sửa file cấu hình đã được xác minh
    applyHybridAuthConfig(serverDir, row.type);

    // 6. CUỐI CÙNG mới đặt online-mode theo loader (Paper/Purpur: false cho LibreLogin; Fabric: giữ true cho EasyAuth)
    const props = await doGetProps(serverId);
    await doSaveProps(serverId, { ...props, 'online-mode': hybridOnlineModeFor(row.type) });

    // 7. Khởi động lại server (nếu không tắt trong test)
    if (deps.autoStartAfterEnable !== false) {
      await doStart(serverId);
    }

    return {
      server: getServer(serverId)!,
      backup,
      backupPath,
      installedFiles,
      authPluginName: plan.authDisplayName,
    };
  } catch (err) {
    // Rollback: gỡ mọi plugin/mod vừa cài, giữ online-mode=true, báo lỗi kèm đường dẫn backup
    try {
      for (const f of installedFiles) {
        const full = path.join(addonDir, f);
        if (fs.existsSync(full)) fs.rmSync(full, { force: true });
      }
      if (installedFiles.length > 0) {
        const removedSet = new Set(installedFiles);
        updateStore((st) => {
          st.addons = st.addons.filter((a) => !(a.serverId === serverId && removedSet.has(a.fileName)));
        });
      }
      if (bootstrapping) {
        const st = getServer(serverId)?.status;
        if (st === 'running' || st === 'starting') {
          await doStop(serverId);
          await doWaitStatus(serverId, 'stopped', 60_000);
        }
      }
      // Khôi phục server.properties như trước khi bật (online-mode, cổng, server-ip, whitelist)
      restoreBootstrapProps();
    } catch {
      // ignore rollback errors
    }

    throw new Error(
      `Bật chế độ hỗn hợp thất bại: ${err instanceof Error ? err.message : String(err)}. Đã gỡ plugin/mod vừa cài và giữ online-mode=true. Bản backup nằm tại: ${backupPath}`
    );
  }
}

/**
 * Tắt chế độ hỗn hợp: đặt lại online-mode=true và tuỳ chọn gỡ plugin/mod đăng nhập.
 */
export async function disableHybridMode(
  serverId: string,
  removeAuthPlugins: boolean,
  deps: HybridServiceDeps = {}
): Promise<{ onlineMode: true; removedFiles: string[] }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');

  const doGetProps = deps.getServerProperties ?? getServerProperties;
  const doSaveProps = deps.saveServerProperties ?? saveServerProperties;
  const doDeleteAddon = deps.deleteAddonAsync ?? deleteAddonAsync;

  const props = await doGetProps(serverId);
  await doSaveProps(serverId, { ...props, 'online-mode': 'true' });

  const removedFiles: string[] = [];
  // Fabric + EasyAuth vốn giữ online-mode=true, nên muốn tắt chế độ hỗn hợp thì BẮT BUỘC gỡ EasyAuth.
  if (removeAuthPlugins || row.type === 'fabric') {
    const auth = await detectAuthProtection(serverId);
    for (const fileName of auth.fileNames) {
      try {
        await doDeleteAddon(serverId, fileName);
        removedFiles.push(fileName);
      } catch {
        // ignore
      }
    }
  }

  return { onlineMode: true, removedFiles };
}
