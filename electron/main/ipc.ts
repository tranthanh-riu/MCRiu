import { app, ipcMain, dialog, shell, type BrowserWindow } from 'electron';
import { buildDiagnosticReport } from '../../backend/src/services/diagnostics.js';
import { createSshServer, testSshConnection, type SshWizardInput } from '../../backend/src/backends/ssh-service.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getDataDir } from '../../backend/src/config.js';
import { getSetting, setSetting } from '../../backend/src/db/store.js';
import { getCurseforgeKey, hasCurseforgeKey, setCurseforgeKey } from '../../backend/src/db/secrets.js';
import {
  deleteManagedJava,
  detectJavaInstallations,
  downloadTemurinJava,
  findBestJavaForVersion,
  getJavaDownloadStatuses,
} from '../../backend/src/services/java-service.js';
import { getAvailableVersions, type ServerType } from '../../backend/src/services/version-service.js';
import {
  acceptEula,
  createServer,
  deleteServer,
  getRunningServersTotalMaxRamMb,
  getServer,
  getServerDir,
  getServerSnapshot,
  isServerRunningWithJavaRoot,
  killServer,
  listServers,
  markBackupPromptDone,
  onAnyServerEvent,
  restartServer,
  sendCommand,
  startServer,
  stopServer,
  updateServerSettings,
  type CreateServerInput,
} from '../../backend/src/services/server-manager.js';
import { getAutomation, saveAutomation, sendDiscordTest } from '../../backend/src/services/discord-notifier.js';
import { countServerMods, getRamRecommendation } from '../../backend/src/services/jvm-flags.js';
import { getLocalAddresses, getPublicIp } from '../../backend/src/services/network-info.js';
import {
  convertVanillaToFabric,
  detectAuthProtection,
  disableHybridMode,
  enableHybridMode,
} from '../../backend/src/services/hybrid-upgrade-service.js';
import { diagnoseJoinIssues, getInviteInfo } from '../../backend/src/services/join-diagnostics.js';
import {
  cancelLink as playitCancelLink,
  getStatus as playitGetStatus,
  onServerDeleted as playitOnServerDeleted,
  pingTunnel as playitPing,
  retryVoiceTunnel as playitRetryVoice,
  setEnabled as playitSetEnabled,
  startLink as playitStartLink,
  unlink as playitUnlink,
} from '../../backend/src/services/playit-service.js';
import {
  checkUpdates,
  createCustomPreset,
  deleteAddonAsync,
  deleteCustomPreset,
  exportAddonsJson,
  getAddonDetail,
  getAddonDirInfo,
  getPresets,
  importAddonsJson,
  installFromLocalFile,
  installFromOsPaths,
  installFromProvider,
  installFromUrl,
  listInstalledAddonsAsync,
  readAddonConfigFile,
  restoreTrashItem,
  disableAddonByModId,
  purgeTrashItem,
  emptyTrash,
  saveAddonConfigFile,
  searchAddons,
  toggleAddonAsync,
  updateAddon,
  updateAddonLayout,
  validateConfigSyntax,
  type ConflictStrategy,
} from '../../backend/src/services/addon-service.js';
import {
  createWorld,
  createWorldDownloadZip,
  deleteDimension,
  deleteWorld,
  importWorldFromPath,
  importWorldFromZip,
  listWorlds,
  switchActiveWorld,
  type CreateWorldInput,
} from '../../backend/src/services/world-service.js';
import {
  createBackup,
  deleteBackup,
  getBackupFilePath,
  getBackupSchedule,
  listBackups,
  restoreBackup,
  saveBackupSchedule,
} from '../../backend/src/services/backup-service.js';
import {
  getPlayersState,
  performPlayerAction,
  type PlayerActionType,
} from '../../backend/src/services/player-service.js';
import {
  importExistingServer,
  scanExistingServer,
  type ImportServerOptions,
} from '../../backend/src/services/import-service.js';
import {
  cancelActiveFileUpload,
  copyOsPathsToServerDir,
  createServerDirectory,
  deleteServerPath,
  downloadServerFileToLocal,
  getServerProperties,
  listServerFiles,
  moveServerPath,
  readServerTextFile,
  saveServerProperties,
  writeServerTextFile,
} from '../../backend/src/services/file-service.js';
import {
  createRemoteServer,
  listPterodactylServers,
  scanRemoteServer,
  testRemoteConnection,
  type RemoteConnectInput,
} from '../../backend/src/backends/remote-service.js';
import { getServerSecretFlags } from '../../backend/src/db/secrets.js';

type IpcHandler = (...args: unknown[]) => unknown | Promise<unknown>;

const KNOWN_APP_ERROR_CODES = new Set([
  'EULA_REQUIRED',
  'JAVA_MISSING',
  'PORT_BUSY',
  'RAM_INVALID',
  'NETWORK_ERROR',
  'INVALID_FILE',
  'SERVER_RUNNING',
  'SERVER_NOT_FOUND',
]);

function inferErrorCode(err: Error & { code?: string }): string | undefined {
  if (err?.code && KNOWN_APP_ERROR_CODES.has(err.code)) return err.code;
  const msg = err?.message || '';
  if (/Cổng \d+ đang bị|EADDRINUSE|FAILED TO BIND TO PORT/i.test(msg)) return 'PORT_BUSY';
  if (/Không tìm thấy Java|chưa có Java|JAVA_MISSING/i.test(msg)) return 'JAVA_MISSING';
  if (/RAM tối đa phải|không đủ RAM|RAM tối thiểu/i.test(msg)) return 'RAM_INVALID';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|Không thể tải|Lỗi gọi API|Không kết nối được/i.test(msg)) {
    return 'NETWORK_ERROR';
  }
  if (/Không hỗ trợ định dạng|không hợp lệ|File bị hỏng|path traversal|lối tắt \.lnk|Định dạng không hỗ trợ/i.test(msg)) {
    return 'INVALID_FILE';
  }
  if (/Hãy dừng server trước|Server đang chạy|đang chạy, không thể|Hãy tắt server/i.test(msg)) {
    return 'SERVER_RUNNING';
  }
  if (/Không tìm thấy server/i.test(msg)) return 'SERVER_NOT_FOUND';
  return err?.code;
}

function handle(channel: string, fn: IpcHandler): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      const e = err as Error & { code?: string; requiredJava?: number };
      return {
        ok: false,
        error: e?.message || String(err),
        code: inferErrorCode(e),
        requiredJava: e?.requiredJava,
      };
    }
  });
}

export function registerIpcHandlers(getWindow: () => BrowserWindow | null): void {
  // Forward all real-time server events to renderer window
  onAnyServerEvent((serverId, event) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('server:event', { serverId, event });
    }
  });

  // ==================== SYSTEM & SETTINGS ====================
  handle('system:info', () => ({
    platform: process.platform,
    arch: os.arch(),
    totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
    freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
    cpuCount: os.cpus().length,
    dataDir: getDataDir(),
  }));

  handle('system:ramRecommendation', (body: unknown) => {
    const b = (body || {}) as {
      serverType?: ServerType;
      selectedMaxRamMb?: number;
      serverId?: string;
    };
    const totalRamMb = Math.round(os.totalmem() / 1024 / 1024);
    const freeRamMb = Math.round(os.freemem() / 1024 / 1024);
    const modCount = b.serverId ? countServerMods(getServerDir(b.serverId)) : 0;
    const runningServersMaxRamMb = getRunningServersTotalMaxRamMb(b.serverId);
    return {
      totalRamMb,
      freeRamMb,
      modCount,
      ...getRamRecommendation({
        totalRamMb,
        freeRamMb,
        serverType: b.serverType || 'paper',
        modCount,
        selectedMaxRamMb: Number(b.selectedMaxRamMb || 2048),
        runningServersMaxRamMb,
      }),
    };
  });

  // Địa chỉ để người chơi vào server (khung "Cách vào server")
  handle('system:network', () => ({ addresses: getLocalAddresses() }));
  handle('system:publicIp', async () => ({ ip: await getPublicIp() }));

  // playit.gg: mở server cho bạn bè qua Internet, không cần mở port, không lộ IP
  handle('playit:status', (serverId: unknown) => playitGetStatus(String(serverId)));
  handle('playit:openAccount', async () => {
    await shell.openExternal('https://playit.gg/account');
    return { ok: true };
  });
  handle('playit:openTunnels', async () => {
    await shell.openExternal('https://playit.gg/account/tunnels');
    return null;
  });
  handle('playit:retryVoice', (serverId: unknown) => playitRetryVoice(String(serverId)));
  handle('playit:link', async () => {
    const { url } = playitStartLink();
    // Chỉ mở đúng trang liên kết của playit
    if (/^https:\/\/playit\.gg\/claim\/[0-9a-f]+$/.test(url)) await shell.openExternal(url);
    return { url };
  });
  handle('playit:cancelLink', () => {
    playitCancelLink();
    return null;
  });
  handle('playit:setEnabled', (serverId: unknown, enabled: unknown) =>
    playitSetEnabled(String(serverId), enabled === true),
  );
  handle('playit:unlink', async () => {
    await playitUnlink();
    return null;
  });
  handle('playit:ping', (serverId: unknown) => playitPing(String(serverId)));

  // Báo cáo chẩn đoán (đã che khoá bí mật) để người dùng gửi khi gặp lỗi
  handle('system:exportDiagnostics', async () => {
    const report = await buildDiagnosticReport({ appVersion: app.getVersion() });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const win = getWindow();
    const saveRes = await dialog.showSaveDialog(win || (undefined as unknown as BrowserWindow), {
      title: 'Lưu báo cáo chẩn đoán',
      defaultPath: path.join(app.getPath('desktop'), `MCRiu-chan-doan-${stamp}.txt`),
      filters: [{ name: 'Text', extensions: ['txt'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
    fs.writeFileSync(saveRes.filePath, report, 'utf8');
    shell.showItemInFolder(saveRes.filePath);
    return { canceled: false, savedPath: saveRes.filePath };
  });

  handle('system:openDataDir', async () => {
    await shell.openPath(getDataDir());
    return { ok: true };
  });

  handle('system:settings:get', () => ({
    curseforgeApiKey: hasCurseforgeKey() ? '••••••••' : '',
    hasCurseforgeKey: hasCurseforgeKey(),
    minimizeToTray: getSetting('minimize_to_tray', 'true') !== 'false',
    hardwareAcceleration: getSetting('hardware_acceleration', 'false') === 'true',
    dataDir: getDataDir(),
  }));

  handle('system:settings:update', (body: unknown) => {
    const b = body as { curseforgeApiKey?: string; minimizeToTray?: boolean; hardwareAcceleration?: boolean };
    if (typeof b?.curseforgeApiKey === 'string' && b.curseforgeApiKey !== '••••••••') {
      setCurseforgeKey(b.curseforgeApiKey);
    }
    if (typeof b?.minimizeToTray === 'boolean') {
      setSetting('minimize_to_tray', b.minimizeToTray ? 'true' : 'false');
    }
    if (typeof b?.hardwareAcceleration === 'boolean') {
      setSetting('hardware_acceleration', b.hardwareAcceleration ? 'true' : 'false');
    }
    return {
      hasCurseforgeKey: hasCurseforgeKey(),
      minimizeToTray: getSetting('minimize_to_tray', 'true') !== 'false',
      hardwareAcceleration: getSetting('hardware_acceleration', 'false') === 'true',
    };
  });

  handle('system:curseforge:deleteKey', () => {
    setCurseforgeKey('');
    return { hasCurseforgeKey: false };
  });

  const CURSEFORGE_ALLOWED_LINKS: Record<string, string> = {
    console: 'https://console.curseforge.com/',
    docs: 'https://docs.curseforge.com/rest-api/',
  };

  // Mở trang mod/plugin trên trình duyệt (chỉ các trang kho mod đã biết)
  handle('addons:openProjectPage', async (url: unknown) => {
    const u = String(url || '');
    if (!/^https:\/\/(modrinth\.com|hangar\.papermc\.io|www\.curseforge\.com)\//.test(u)) {
      throw new Error('Liên kết không được phép mở.');
    }
    await shell.openExternal(u);
    return { url: u };
  });

  handle('system:curseforge:openLink', async (target: unknown) => {
    const key = String(target || '');
    const url = CURSEFORGE_ALLOWED_LINKS[key];
    if (!url) {
      throw new Error('Liên kết không được phép mở.');
    }
    await shell.openExternal(url);
    return { url };
  });

  handle('system:curseforge:testKey', async (candidate?: unknown) => {
    const raw = typeof candidate === 'string' && candidate !== '••••••••' ? candidate.trim() : '';
    const apiKey = raw || getCurseforgeKey();
    if (!apiKey) {
      return { status: 'empty' as const };
    }
    try {
      const res = await fetch('https://api.curseforge.com/v1/games/432', {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 200) {
        return { status: 'ok' as const };
      }
      if (res.status === 401 || res.status === 403) {
        return { status: 'invalid' as const, httpStatus: res.status };
      }
      return { status: 'network' as const, httpStatus: res.status };
    } catch {
      return { status: 'network' as const };
    }
  });

  // ==================== JAVA ====================
  handle('java:list', async () => ({
    installations: await detectJavaInstallations(),
    downloads: getJavaDownloadStatuses(),
  }));

  handle('java:check', async (mcVersion: unknown, serverType?: unknown) =>
    findBestJavaForVersion(String(mcVersion || ''), serverType ? (String(serverType) as ServerType) : undefined)
  );

  handle('java:download', (majorVersion: unknown) => {
    const major = Number(majorVersion);
    downloadTemurinJava(major).catch(() => {
      // status tracked in activeDownloads
    });
    return { started: true, majorVersion: major };
  });

  handle('java:delete', (javaPath: unknown) =>
    deleteManagedJava(String(javaPath || ''), (serverId, runtimeRoot) => {
      const srv = getServer(serverId);
      if (!srv || (srv.status !== 'running' && srv.status !== 'starting' && srv.status !== 'stopping')) {
        return false;
      }
      const normRoot = process.platform === 'win32' ? runtimeRoot.toLowerCase() : runtimeRoot;
      if (srv.javaPath) {
        const p = process.platform === 'win32' ? srv.javaPath.toLowerCase() : srv.javaPath;
        if (p.startsWith(normRoot)) return true;
      }
      // Also check if server's active runtime path is inside this runtime root
      return isServerRunningWithJavaRoot(serverId, runtimeRoot);
    })
  );

  // ==================== VERSIONS ====================
  handle('versions:list', async (type: unknown) => ({
    type,
    versions: await getAvailableVersions(type as ServerType),
  }));

  // ==================== SERVERS ====================
  handle('servers:list', () => ({ servers: listServers() }));
  handle('servers:get', (id: unknown) => {
    const server = getServer(String(id));
    if (!server) throw new Error('Không tìm thấy server.');
    return { server };
  });
  handle('servers:snapshot', (id: unknown) => getServerSnapshot(String(id)));
  handle('servers:create', async (input: unknown) => ({ server: await createServer(input as CreateServerInput) }));
  handle('servers:update', (id: unknown, updates: unknown) => ({
    server: updateServerSettings(String(id), updates as Record<string, unknown>),
  }));
  handle('servers:delete', async (id: unknown, deleteOriginalFiles?: unknown) => {
    const serverId = String(id);
    await deleteServer(serverId, Boolean(deleteOriginalFiles));
    try {
      await playitOnServerDeleted(serverId);
    } catch {
      // Lỗi xoá đường hầm playit không được làm hỏng việc xoá server
    }
    return { ok: true };
  });
  handle('servers:openDir', async (id: unknown) => {
    await shell.openPath(getServerDir(String(id)));
    return { ok: true };
  });
  handle('servers:clearBackupPrompt', (id: unknown) => {
    markBackupPromptDone(String(id));
    return { ok: true };
  });

  handle('servers:convertToFabric', (id: unknown) => convertVanillaToFabric(String(id)));
  handle('servers:authProtection', (id: unknown) => detectAuthProtection(String(id)));
  handle('servers:hybrid:enable', (id: unknown) => enableHybridMode(String(id)));
  handle('servers:hybrid:disable', (id: unknown, removeAuthPlugins?: unknown) =>
    disableHybridMode(String(id), removeAuthPlugins === true)
  );
  handle('servers:automation:get', (id: unknown) => getAutomation(String(id)));
  handle('servers:automation:save', (id: unknown, body: unknown) =>
    saveAutomation(String(id), (body || {}) as Parameters<typeof saveAutomation>[1])
  );
  handle('servers:automation:openDiscordHelp', async () => {
    await shell.openExternal('https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks');
    return { ok: true };
  });
  handle('servers:automation:testDiscord', (id: unknown, url?: unknown) =>
    sendDiscordTest(String(id), typeof url === 'string' ? url : undefined)
  );
  handle('servers:inviteInfo', (id: unknown) => getInviteInfo(String(id)));
  handle('servers:diagnoseJoin', (id: unknown, opts?: unknown) =>
    diagnoseJoinIssues(
      String(id),
      (opts || {}) as { playerName?: string; accountType?: 'premium' | 'cracked' | 'unknown' }
    )
  );
  handle('servers:eula', (id: unknown) => ({ server: acceptEula(String(id)) }));
  handle('servers:start', async (id: unknown) => ({ server: await startServer(String(id)) }));
  handle('servers:stop', async (id: unknown) => ({ server: await stopServer(String(id)) }));
  handle('servers:restart', async (id: unknown) => ({ server: await restartServer(String(id)) }));
  handle('servers:kill', async (id: unknown) => ({ server: await killServer(String(id)) }));
  handle('servers:command', async (id: unknown, command: unknown) => {
    const reply = await sendCommand(String(id), String(command || ''));
    return { ok: true, reply };
  });

  // ==================== ADDONS (PLUGINS & MODS) ====================
  handle('addons:list', (serverId: unknown) => listInstalledAddonsAsync(String(serverId)));
  handle('addons:search', (serverId: unknown, params: unknown) =>
    searchAddons(String(serverId), (params || {}) as Parameters<typeof searchAddons>[1])
  );
  handle('addons:installProvider', (serverId: unknown, opts: unknown) =>
    installFromProvider(String(serverId), opts as Parameters<typeof installFromProvider>[1])
  );
  handle('addons:installUrl', (serverId: unknown, url: unknown, strategy: unknown) =>
    installFromUrl(String(serverId), String(url || ''), (strategy as ConflictStrategy) || 'replace')
  );
  handle('addons:installPaths', (serverId: unknown, osPaths: unknown, strategy: unknown) =>
    installFromOsPaths(String(serverId), Array.isArray(osPaths) ? osPaths.map(String) : [], (strategy as ConflictStrategy) || 'ask')
  );
  handle('addons:resolveConflict', (serverId: unknown, body: unknown) => {
    const b = body as { tempPath: string; fileName: string; strategy: 'replace' | 'keep' | 'skip' };
    if (b.strategy === 'skip') {
      if (b.tempPath && fs.existsSync(b.tempPath)) {
        fs.rmSync(b.tempPath, { force: true });
      }
      return {
        installed: [],
        conflicts: [],
        warnings: [],
        rejected: [],
        skipped: [b.fileName],
        dependenciesInstalled: [],
        needsRestart: false,
      };
    }
    if (!b.tempPath || !fs.existsSync(b.tempPath)) {
      throw new Error('File tạm đã hết hạn, vui lòng kéo thả lại.');
    }
    return installFromLocalFile(String(serverId), b.tempPath, b.fileName, b.strategy, 'upload');
  });
  handle('addons:disableByModId', (serverId: unknown, modId: unknown) =>
    disableAddonByModId(String(serverId), String(modId))
  );
  handle('addons:toggle', (serverId: unknown, fileName: unknown, enable: unknown) =>
    toggleAddonAsync(String(serverId), String(fileName), Boolean(enable))
  );
  handle('addons:delete', (serverId: unknown, fileName: unknown) =>
    deleteAddonAsync(String(serverId), String(fileName))
  );
  handle('addons:purgeTrash', (serverId: unknown, trashId: unknown) => {
    purgeTrashItem(String(serverId), String(trashId));
    return { ok: true };
  });
  handle('addons:emptyTrash', (serverId: unknown) => ({ removed: emptyTrash(String(serverId)) }));
  handle('addons:restoreTrash', (serverId: unknown, trashId: unknown) =>
    restoreTrashItem(String(serverId), String(trashId))
  );
  handle('addons:bulk', async (serverId: unknown, action: unknown, fileNames: unknown) => {
    const id = String(serverId);
    const list = Array.isArray(fileNames) ? fileNames.map(String) : [];
    const results: Array<{ fileName: string; ok: boolean; error?: string }> = [];
    for (const fn of list) {
      try {
        if (action === 'enable') await toggleAddonAsync(id, fn, true);
        else if (action === 'disable') await toggleAddonAsync(id, fn, false);
        else if (action === 'delete') await deleteAddonAsync(id, fn);
        else if (action === 'update') await updateAddon(id, fn);
        results.push({ fileName: fn, ok: true });
      } catch (err) {
        results.push({ fileName: fn, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { results };
  });
  handle('addons:checkUpdates', async (serverId: unknown) => ({ updates: await checkUpdates(String(serverId)) }));
  handle('addons:update', (serverId: unknown, fileName: unknown, versionId: unknown) =>
    updateAddon(String(serverId), String(fileName), versionId ? String(versionId) : undefined)
  );
  handle('addons:layout', (serverId: unknown, items: unknown) => {
    updateAddonLayout(String(serverId), (items || []) as Array<{ fileName: string; displayOrder: number; groupName: string }>);
    return { ok: true };
  });
  handle('addons:presets:list', (serverId: unknown) => {
    const { kind } = getAddonDirInfo(String(serverId));
    return { presets: getPresets(kind) };
  });
  handle('addons:presets:create', (body: unknown) => ({
    preset: createCustomPreset(body as Parameters<typeof createCustomPreset>[0]),
  }));
  handle('addons:presets:delete', (presetId: unknown) => {
    deleteCustomPreset(String(presetId));
    return { ok: true };
  });
  handle('addons:export', (serverId: unknown) => exportAddonsJson(String(serverId)));
  handle('addons:import', (serverId: unknown, payload: unknown) =>
    importAddonsJson(String(serverId), payload as Parameters<typeof importAddonsJson>[1])
  );
  handle('addons:detail', (serverId: unknown, fileName: unknown) =>
    getAddonDetail(String(serverId), String(fileName))
  );
  handle('addons:config:read', (serverId: unknown, relPath: unknown) =>
    readAddonConfigFile(String(serverId), String(relPath))
  );
  handle('addons:config:save', (serverId: unknown, relPath: unknown, content: unknown, createBackup: unknown) =>
    saveAddonConfigFile(String(serverId), String(relPath), String(content), Boolean(createBackup))
  );
  handle('addons:config:validate', (relPath: unknown, content: unknown) =>
    validateConfigSyntax(String(relPath || ''), String(content || ''))
  );
  handle('addons:config:overwriteFromPath', (serverId: unknown, relPath: unknown, osFilePath: unknown) => {
    const src = String(osFilePath || '');
    if (!fs.existsSync(src)) throw new Error('Không tìm thấy file config vừa thả.');
    const text = fs.readFileSync(src, 'utf8');
    return saveAddonConfigFile(String(serverId), String(relPath), text, true);
  });

  // ==================== WORLDS & BACKUPS ====================
  handle('worlds:list', (serverId: unknown) => listWorlds(String(serverId)));
  handle('worlds:create', (serverId: unknown, input: unknown) =>
    createWorld(String(serverId), input as CreateWorldInput)
  );
  handle('worlds:activate', (serverId: unknown, worldName: unknown) =>
    switchActiveWorld(String(serverId), String(worldName))
  );
  handle('worlds:importZipPath', (serverId: unknown, osZipPath: unknown, desiredName: unknown) =>
    importWorldFromZip(String(serverId), String(osZipPath), desiredName ? String(desiredName) : undefined, false)
  );
  handle('worlds:importPath', (serverId: unknown, osPath: unknown) =>
    importWorldFromPath(String(serverId), String(osPath || ''))
  );
  handle('worlds:exportZip', async (serverId: unknown, worldName: unknown) => {
    const win = getWindow();
    const saveRes = await dialog.showSaveDialog(win || undefined as unknown as BrowserWindow, {
      title: `Lưu file World ${worldName}`,
      defaultPath: `${worldName}.zip`,
      filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
    const buf = createWorldDownloadZip(String(serverId), String(worldName));
    fs.writeFileSync(saveRes.filePath, buf);
    return { canceled: false, savedPath: saveRes.filePath };
  });
  handle('worlds:delete', (serverId: unknown, worldName: unknown, resetOnly: unknown) => {
    deleteWorld(String(serverId), String(worldName), Boolean(resetOnly));
    return { ok: true };
  });
  handle('worlds:deleteDimension', (serverId: unknown, worldName: unknown, dim: unknown) => {
    deleteDimension(String(serverId), String(worldName), dim as 'nether' | 'end');
    return { ok: true };
  });

  handle('backups:list', (serverId: unknown) => ({
    backups: listBackups(String(serverId)),
    schedule: getBackupSchedule(String(serverId)),
  }));
  handle('backups:create', async (serverId: unknown) => ({ backup: await createBackup(String(serverId)) }));
  handle('backups:restore', (serverId: unknown, fileName: unknown, autoRestart: unknown) =>
    restoreBackup(String(serverId), String(fileName), autoRestart !== false)
  );
  handle('backups:delete', (serverId: unknown, fileName: unknown) => {
    deleteBackup(String(serverId), String(fileName));
    return { ok: true };
  });
  handle('backups:export', async (serverId: unknown, fileName: unknown) => {
    const src = getBackupFilePath(String(serverId), String(fileName));
    const win = getWindow();
    const saveRes = await dialog.showSaveDialog(win || undefined as unknown as BrowserWindow, {
      title: `Lưu bản Backup`,
      defaultPath: String(fileName),
      filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
    fs.copyFileSync(src, saveRes.filePath);
    return { canceled: false, savedPath: saveRes.filePath };
  });
  handle('backups:schedule:save', (serverId: unknown, input: unknown) => ({
    schedule: saveBackupSchedule(String(serverId), input as { enabled: boolean; cronExpression: string; keepCount: number }),
  }));

  // ==================== PLAYERS ====================
  handle('players:get', (serverId: unknown) => getPlayersState(String(serverId)));
  handle('players:action', (serverId: unknown, body: unknown) => {
    const b = body as { action: PlayerActionType; playerName?: string; reason?: string; enabled?: boolean };
    return performPlayerAction(String(serverId), b.action, b.playerName, b.reason, b.enabled);
  });

  // ==================== SERVER.PROPERTIES ====================
  handle('properties:get', async (serverId: unknown) => ({
    properties: await getServerProperties(String(serverId)),
  }));
  handle('properties:save', async (serverId: unknown, updates: unknown) => ({
    properties: await saveServerProperties(String(serverId), (updates || {}) as Record<string, string>),
  }));

  // ==================== FILE MANAGER ====================
  handle('files:list', (serverId: unknown, relDir: unknown) => listServerFiles(String(serverId), String(relDir || '')));
  handle('files:read', (serverId: unknown, relPath: unknown) => readServerTextFile(String(serverId), String(relPath)));
  handle('files:write', (serverId: unknown, relPath: unknown, content: unknown) =>
    writeServerTextFile(String(serverId), String(relPath), String(content))
  );
  handle('files:mkdir', (serverId: unknown, relPath: unknown) => createServerDirectory(String(serverId), String(relPath)));
  handle('files:move', (serverId: unknown, fromRel: unknown, toRel: unknown) =>
    moveServerPath(String(serverId), String(fromRel), String(toRel))
  );
  handle('files:delete', (serverId: unknown, relPath: unknown) => deleteServerPath(String(serverId), String(relPath)));
  handle('files:uploadPaths', (serverId: unknown, targetRelDir: unknown, osPaths: unknown) =>
    copyOsPathsToServerDir(
      String(serverId),
      String(targetRelDir || ''),
      Array.isArray(osPaths) ? osPaths.map(String) : [],
      (progress) => {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('files:uploadProgress', { serverId: String(serverId), ...progress });
        }
      }
    )
  );
  handle('files:cancelUpload', (serverId: unknown) => ({
    canceled: cancelActiveFileUpload(String(serverId)),
  }));
  handle('files:export', async (serverId: unknown, relPath: unknown) => {
    const rel = String(relPath || '');
    const win = getWindow();
    const saveRes = await dialog.showSaveDialog(win || (undefined as unknown as BrowserWindow), {
      title: 'Lưu file',
      defaultPath: rel.split('/').pop() || 'file',
    });
    if (saveRes.canceled || !saveRes.filePath) return { canceled: true };
    await downloadServerFileToLocal(String(serverId), rel, saveRes.filePath);
    return { canceled: false, savedPath: saveRes.filePath };
  });

  // ==================== REMOTE SERVERS ====================
  handle('remote:pteroListServers', (panelUrl: unknown, apiKey: unknown) =>
    listPterodactylServers(String(panelUrl || ''), String(apiKey || ''))
  );
  handle('remote:test', (input: unknown) => testRemoteConnection(input as RemoteConnectInput));
  // VPS qua SSH
  handle('remote:sshTest', (input: unknown) => testSshConnection(input as SshWizardInput));
  handle('remote:sshCreate', async (input: unknown) => {
    const win = getWindow();
    return createSshServer(input as SshWizardInput, (msg) => {
      if (win && !win.isDestroyed()) win.webContents.send('remote:sshProgress', msg);
    });
  });
  handle('remote:pickSshKey', async () => {
    const win = getWindow();
    const res = await dialog.showOpenDialog(win || (undefined as unknown as BrowserWindow), {
      title: 'Chọn file khoá SSH (private key)',
      properties: ['openFile', 'showHiddenFiles'],
      defaultPath: path.join(os.homedir(), '.ssh'),
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const file = res.filePaths[0];
    const st = fs.statSync(file);
    if (st.size > 64 * 1024) throw new Error('File quá lớn, không giống khoá SSH.');
    const text = fs.readFileSync(file, 'utf8');
    if (!/PRIVATE KEY|PuTTY-User-Key-File/.test(text)) throw new Error('File này không phải khoá SSH riêng (private key).');
    return { canceled: false, fileName: path.basename(file), key: text };
  });
  handle('remote:scan', (input: unknown) => scanRemoteServer(input as RemoteConnectInput));
  handle('remote:create', (input: unknown) => createRemoteServer(input as RemoteConnectInput));
  handle('remote:secretFlags', (serverId: unknown) => getServerSecretFlags(String(serverId)));

  // ==================== IMPORT EXISTING SERVER ====================
  handle('import:scan', (osPath: unknown) => scanExistingServer(String(osPath || '')));
  handle('import:execute', (opts: unknown) =>
    importExistingServer(opts as ImportServerOptions, (percent, message) => {
      const win = getWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send('import:progress', { percent, message });
      }
    })
  );

  // ==================== NATIVE FILE DIALOGS ====================
  handle('dialog:openDirectory', async (title?: unknown) => {
    const win = getWindow();
    const res = await dialog.showOpenDialog(win || (undefined as unknown as BrowserWindow), {
      title: typeof title === 'string' ? title : 'Chọn thư mục server Minecraft có sẵn',
      properties: ['openDirectory'],
    });
    return { canceled: res.canceled, filePaths: res.filePaths };
  });

  handle('dialog:openFiles', async (opts: unknown) => {
    const o = (opts || {}) as { title?: string; extensions?: string[]; multi?: boolean };
    const win = getWindow();
    const res = await dialog.showOpenDialog(win || undefined as unknown as BrowserWindow, {
      title: o.title || 'Chọn file',
      properties: o.multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: o.extensions ? [{ name: 'Files', extensions: o.extensions }] : undefined,
    });
    return { canceled: res.canceled, filePaths: res.filePaths };
  });
}
