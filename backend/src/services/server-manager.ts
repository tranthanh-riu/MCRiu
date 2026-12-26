import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { v4 as uuidv4 } from 'uuid';
import { ensureDataDirs, getServersDir } from '../config.js';
import { getSetting, readStore, updateStore, type StoredServer } from '../db/store.js';
import { downloadFile } from '../utils/http.js';
import { pingMinecraftServer } from '../utils/mc-ping.js';
import { clearProcessSample, getProcessStats, shutdownProcessStatsWorker } from '../utils/process-stats.js';
import {
  buildPortInUseMessage,
  parseConsoleLine,
  stripAnsi,
  type ParsedFatalError,
} from './console-parser.js';
import { ensureJavaForVersion } from './java-service.js';
import { buildJvmLaunchArgs, mergeUserJvmArgsFile, type RamMode } from './jvm-flags.js';
import { resolveServerDownload, type ServerType } from './version-service.js';
import {
  disposeAllRemoteBackends,
  disposeRemoteBackend,
  getCapabilitiesForRow,
  getRemoteBackend,
  isRemoteServer,
  registerBackendEventEmitter,
} from '../backends/registry.js';
import { deleteServerSecrets } from '../db/secrets.js';
import type { ServerCapabilities, ServerKind } from '../backends/types.js';

export type ServerStatus = 'installing' | 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' | 'error';

export interface ServerMetrics {
  cpuPercent: number;
  memoryMb: number;
  maxMemoryMb: number;
  onlinePlayers: number;
  maxPlayers: number;
  players: string[];
  tps: number | null;
  uptimeSeconds: number;
}

export interface PluginRuntimeError {
  plugin: string;
  message: string;
  ts: number;
}

export interface ServerSummary {
  id: string;
  name: string;
  kind: ServerKind;
  remoteHost: string | null;
  capabilities: ServerCapabilities;
  type: ServerType;
  mcVersion: string;
  loaderVersion: string | null;
  jarFile: string;
  minRamMb: number;
  maxRamMb: number;
  ramMode: RamMode;
  port: number;
  javaPath: string | null;
  jvmArgs: string;
  autoRestart: boolean;
  eulaAccepted: boolean;
  rootDir: string | null;
  importedNeedsBackupPrompt: boolean;
  status: ServerStatus;
  installMessage?: string;
  installProgress?: number;
  lastError?: string | null;
  pluginErrors?: PluginRuntimeError[];
  paperBehindReleases?: number | null;
  metrics: ServerMetrics;
  createdAt: string;
}

export interface ConsoleLine {
  ts: number;
  text: string;
  stream: 'stdout' | 'stderr' | 'system';
  kind?: 'restart-divider';
}

export type ServerEvent =
  | {
      type: 'init';
      status: ServerStatus;
      logs: ConsoleLine[];
      metrics: ServerMetrics;
      lastError?: string | null;
      pluginErrors?: PluginRuntimeError[];
      paperBehindReleases?: number | null;
    }
  | { type: 'log'; line: ConsoleLine }
  | { type: 'status'; status: ServerStatus; lastError?: string | null; installMessage?: string; installProgress?: number }
  | { type: 'metrics'; metrics: ServerMetrics }
  | { type: 'crash'; message: string; willAutoRestart: boolean; suggestJavaMajor?: number; badModId?: string }
  | { type: 'eula_required'; message: string }
  | { type: 'plugin_error'; pluginErrors: PluginRuntimeError[] }
  | { type: 'paper_outdated'; behind: number | null };

interface RuntimeState {
  status: ServerStatus;
  process: ChildProcess | null;
  startedAt: number | null;
  stopRequested: boolean;
  restartRequested: boolean;
  logs: ConsoleLine[];
  subscribers: Set<(event: ServerEvent) => void>;
  metrics: ServerMetrics;
  metricsTimer: NodeJS.Timeout | null;
  tpsTimer: NodeJS.Timeout | null;
  listTimer: NodeJS.Timeout | null;
  suppressNextTpsLine: boolean;
  suppressNextListLine: boolean;
  onlineSet: Set<string>;
  crashTimestamps: number[];
  installMessage?: string;
  installProgress?: number;
  lastError: string | null;
  fatalError: ParsedFatalError | null;
  pluginErrors: PluginRuntimeError[];
  paperBehindReleases: number | null;
  capturingModIssue: boolean;
  missingMods: string[];
  reachedRunning: boolean;
  usedNewerJavaMajor: number | null;
  requiredJavaMajor: number | null;
  activeJavaPath: string | null;
}

const MAX_LOG_LINES = 2000;
const runtimes = new Map<string, RuntimeState>();
const globalListeners = new Set<(serverId: string, event: ServerEvent) => void>();

// Only poll CPU/RAM/SLP metrics when the app window is visible (default true for CLI/tests)
let metricsPollingEnabled = true;

export function setMetricsPollingActive(active: boolean): void {
  metricsPollingEnabled = active;
}

export function onAnyServerEvent(listener: (serverId: string, event: ServerEvent) => void): () => void {
  globalListeners.add(listener);
  return () => globalListeners.delete(listener);
}

function createEmptyMetrics(maxMemoryMb: number): ServerMetrics {
  return {
    cpuPercent: 0,
    memoryMb: 0,
    maxMemoryMb,
    onlinePlayers: 0,
    maxPlayers: 20,
    players: [],
    tps: null,
    uptimeSeconds: 0,
  };
}

function getRuntime(serverId: string, maxRamMb = 2048): RuntimeState {
  let rt = runtimes.get(serverId);
  if (!rt) {
    rt = {
      status: 'stopped',
      process: null,
      startedAt: null,
      stopRequested: false,
      restartRequested: false,
      logs: [],
      subscribers: new Set(),
      metrics: createEmptyMetrics(maxRamMb),
      metricsTimer: null,
      tpsTimer: null,
      listTimer: null,
      suppressNextTpsLine: false,
      suppressNextListLine: false,
      onlineSet: new Set(),
      crashTimestamps: [],
      lastError: null,
      fatalError: null,
      pluginErrors: [],
      paperBehindReleases: null,
      capturingModIssue: false,
      missingMods: [],
      reachedRunning: false,
      usedNewerJavaMajor: null,
      requiredJavaMajor: null,
      activeJavaPath: null,
    };
    runtimes.set(serverId, rt);
  }
  return rt;
}

function broadcast(serverId: string, event: ServerEvent): void {
  const rt = runtimes.get(serverId);
  if (rt) {
    for (const sub of rt.subscribers) {
      try {
        sub(event);
      } catch {
        // ignore
      }
    }
  }
  for (const listener of globalListeners) {
    try {
      listener(serverId, event);
    } catch {
      // ignore
    }
  }
}

registerBackendEventEmitter(broadcast);

export function formatRestartDivider(ts = Date.now(), lang = getSetting('language', 'vi')): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return lang === 'en'
    ? `— Server restarted at ${hh}:${mm} —`
    : `— Server đã khởi động lại lúc ${hh}:${mm} —`;
}

function appendLog(
  serverId: string,
  text: string,
  stream: 'stdout' | 'stderr' | 'system',
  kind?: ConsoleLine['kind']
): void {
  const rt = getRuntime(serverId);
  const ts = Date.now();
  const cleanText = stripAnsi(text);
  const line: ConsoleLine = kind ? { ts, text: cleanText, stream, kind } : { ts, text: cleanText, stream };
  rt.logs.push(line);
  if (rt.logs.length > MAX_LOG_LINES) {
    rt.logs.splice(0, rt.logs.length - MAX_LOG_LINES);
  }
  broadcast(serverId, { type: 'log', line });
}

function setStatus(serverId: string, status: ServerStatus, lastError?: string | null): void {
  const rt = getRuntime(serverId);
  rt.status = status;
  if (lastError !== undefined) {
    rt.lastError = lastError;
  }
  broadcast(serverId, {
    type: 'status',
    status,
    lastError: rt.lastError,
    installMessage: rt.installMessage,
    installProgress: rt.installProgress,
  });
}

export function getServerDir(serverId: string): string {
  const row = getServerRow(serverId);
  if (row?.rootDir) {
    return path.resolve(row.rootDir);
  }
  return path.join(getServersDir(), serverId);
}

export function isEulaAcceptedOnDisk(serverId: string): boolean {
  const eulaPath = path.join(getServerDir(serverId), 'eula.txt');
  if (!fs.existsSync(eulaPath)) return false;
  const content = fs.readFileSync(eulaPath, 'utf8');
  return /^\s*eula\s*=\s*true\s*$/im.test(content);
}

function toSummary(row: StoredServer): ServerSummary {
  const kind: ServerKind = row.kind || 'local';
  if (isRemoteServer(row)) {
    const backend = getRemoteBackend(row.id);
    const caps = getCapabilitiesForRow(row);
    return {
      id: row.id,
      name: row.name,
      kind,
      remoteHost: row.remote?.host || null,
      capabilities: caps,
      type: row.type,
      mcVersion: row.mcVersion,
      loaderVersion: row.loaderVersion,
      jarFile: row.jarFile,
      minRamMb: row.minRamMb,
      maxRamMb: row.maxRamMb,
      ramMode: row.ramMode || 'balanced',
      port: row.port,
      javaPath: null,
      jvmArgs: '',
      autoRestart: false,
      eulaAccepted: true,
      rootDir: null,
      importedNeedsBackupPrompt: false,
      status: backend ? backend.getStatus() : 'stopped',
      metrics: backend ? backend.getMetrics() : createEmptyMetrics(0),
      createdAt: row.createdAt,
    };
  }

  const rt = getRuntime(row.id, row.maxRamMb);
  rt.metrics.maxMemoryMb = row.maxRamMb;
  const eulaOnDisk = isEulaAcceptedOnDisk(row.id);
  return {
    id: row.id,
    name: row.name,
    kind: 'local',
    remoteHost: null,
    capabilities: getCapabilitiesForRow(row),
    type: row.type,
    mcVersion: row.mcVersion,
    loaderVersion: row.loaderVersion,
    jarFile: row.jarFile,
    minRamMb: row.minRamMb,
    maxRamMb: row.maxRamMb,
    ramMode: row.ramMode || 'balanced',
    port: row.port,
    javaPath: row.javaPath,
    jvmArgs: row.jvmArgs || '',
    autoRestart: Boolean(row.autoRestart),
    eulaAccepted: Boolean(row.eulaAccepted) || eulaOnDisk,
    rootDir: row.rootDir || null,
    importedNeedsBackupPrompt: Boolean(row.importedNeedsBackupPrompt),
    status: rt.status,
    installMessage: rt.installMessage,
    installProgress: rt.installProgress,
    lastError: rt.lastError,
    pluginErrors: [...rt.pluginErrors],
    paperBehindReleases: rt.paperBehindReleases,
    metrics: { ...rt.metrics },
    createdAt: row.createdAt,
  };
}

export function listServers(): ServerSummary[] {
  const store = readStore();
  return [...store.servers]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map(toSummary);
}

export function getServerRow(serverId: string): StoredServer | null {
  const store = readStore();
  return store.servers.find((s) => s.id === serverId) || null;
}

export function getServer(serverId: string): ServerSummary | null {
  const row = getServerRow(serverId);
  return row ? toSummary(row) : null;
}

export function getServerSnapshot(serverId: string): ServerEvent {
  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    if (backend) return backend.getSnapshot();
  }
  const rt = getRuntime(serverId, row?.maxRamMb || 2048);
  return {
    type: 'init',
    status: rt.status,
    logs: [...rt.logs],
    metrics: { ...rt.metrics },
    lastError: rt.lastError,
    pluginErrors: [...rt.pluginErrors],
    paperBehindReleases: rt.paperBehindReleases,
  };
}

export interface CreateServerInput {
  name: string;
  type: ServerType;
  mcVersion: string;
  minRamMb: number;
  maxRamMb: number;
  ramMode?: RamMode;
  port: number;
  javaPath?: string | null;
  autoRestart?: boolean;
}

function findArgsFile(serverDir: string): string | null {
  const targetName = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';
  const libRoots = [
    path.join(serverDir, 'libraries', 'net', 'neoforged', 'neoforge'),
    path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge'),
  ];
  for (const root of libRoots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(root, entry.name, targetName);
      if (fs.existsSync(candidate)) {
        return path.relative(serverDir, candidate).replace(/\\/g, '/');
      }
    }
  }
  return null;
}

async function runModLoaderInstaller(
  serverId: string,
  serverDir: string,
  mcVersion: string,
  installerFileName: string,
  rt: RuntimeState
): Promise<string> {
  rt.installMessage = `Đang kiểm tra Java cho trình cài đặt ${mcVersion}...`;
  broadcast(serverId, { type: 'status', status: 'installing', installMessage: rt.installMessage, installProgress: 50 });

  const { installation: javaInst } = await ensureJavaForVersion(mcVersion, 'forge', (st) => {
    rt.installMessage = st.message;
    rt.installProgress = Math.min(75, Math.round(50 + st.progress * 0.25));
    broadcast(serverId, {
      type: 'status',
      status: 'installing',
      installMessage: rt.installMessage,
      installProgress: rt.installProgress,
    });
  });

  rt.installMessage = 'Đang chạy trình cài đặt Forge/NeoForge (--installServer)...';
  rt.installProgress = 80;
  broadcast(serverId, { type: 'status', status: 'installing', installMessage: rt.installMessage, installProgress: 80 });
  appendLog(serverId, `[Panel] Đang chạy: ${javaInst.path} -jar ${installerFileName} --installServer`, 'system');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(javaInst.path, ['-jar', installerFileName, '--installServer'], {
      cwd: serverDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    proc.stdout?.setEncoding('utf8');
    proc.stderr?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => {
      for (const l of chunk.split(/\r?\n/)) {
        if (l.trim()) appendLog(serverId, l, 'stdout');
      }
    });
    proc.stderr?.on('data', (chunk: string) => {
      for (const l of chunk.split(/\r?\n/)) {
        if (l.trim()) appendLog(serverId, l, 'stderr');
      }
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Trình cài đặt thoát với mã lỗi ${code}`));
    });
  });

  // Clean up installer jar after successful installation
  const installerPath = path.join(serverDir, installerFileName);
  if (fs.existsSync(installerPath)) fs.rmSync(installerPath, { force: true });
  const installerLog = path.join(serverDir, `${installerFileName}.log`);
  if (fs.existsSync(installerLog)) fs.rmSync(installerLog, { force: true });

  // Modern Forge / NeoForge (1.17+): uses @libraries/.../win_args.txt (or unix_args.txt)
  const argsFile = findArgsFile(serverDir);
  if (argsFile) {
    return `@${argsFile}`;
  }

  // Legacy Forge (<= 1.16.5): locate generated forge-*.jar
  const jars = fs
    .readdirSync(serverDir)
    .filter((f) => f.toLowerCase().endsWith('.jar') && !f.toLowerCase().includes('installer'));
  const forgeJar = jars.find((f) => f.toLowerCase().includes('forge')) || jars[0];
  if (forgeJar) {
    return forgeJar;
  }

  throw new Error('Đã chạy --installServer nhưng không tìm thấy file khởi chạy (win_args.txt / forge.jar).');
}

export async function createServer(input: CreateServerInput): Promise<ServerSummary> {
  ensureDataDirs();
  const name = input.name.trim();
  if (!name) throw new Error('Tên server không được để trống.');
  if (input.minRamMb < 256 || input.maxRamMb < 512 || input.maxRamMb < input.minRamMb) {
    throw new Error('Cấu hình RAM không hợp lệ (RAM tối đa phải >= 512 MB và >= RAM tối thiểu >= 256 MB).');
  }
  if (input.port < 1024 || input.port > 65535) {
    throw new Error('Cổng (port) phải nằm trong khoảng 1024 - 65535.');
  }

  const store = readStore();
  const existingPort = store.servers.find((s) => s.port === input.port);
  if (existingPort) {
    throw new Error(`Cổng ${input.port} đã được sử dụng bởi server "${existingPort.name}". Vui lòng chọn cổng khác.`);
  }

  const downloadInfo = await resolveServerDownload(input.type, input.mcVersion);

  const id = uuidv4().slice(0, 8);
  const serverDir = getServerDir(id);
  fs.mkdirSync(serverDir, { recursive: true });

  const propsPath = path.join(serverDir, 'server.properties');
  if (!fs.existsSync(propsPath)) {
    fs.writeFileSync(
      propsPath,
      `# Minecraft server properties\nserver-port=${input.port}\nmotd=${name}\nenable-query=false\n`,
      'utf8'
    );
  }

  const nowIso = new Date().toISOString();
  const record: StoredServer = {
    id,
    name,
    type: input.type,
    mcVersion: input.mcVersion,
    loaderVersion: downloadInfo.loaderVersion || null,
    jarFile: downloadInfo.fileName,
    minRamMb: input.minRamMb,
    maxRamMb: input.maxRamMb,
    ramMode: input.ramMode || 'balanced',
    port: input.port,
    javaPath: input.javaPath || null,
    jvmArgs: '',
    autoRestart: Boolean(input.autoRestart),
    eulaAccepted: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  updateStore((st) => {
    st.servers.push(record);
  });

  const rt = getRuntime(id, input.maxRamMb);
  rt.installMessage = `Đang tải ${input.type} ${input.mcVersion}...`;
  rt.installProgress = 0;
  setStatus(id, 'installing', null);

  const jarDest = path.join(serverDir, downloadInfo.fileName);
  downloadFile(
    downloadInfo.downloadUrl,
    jarDest,
    (downloaded, total) => {
      const progress = total ? Math.min(99, Math.round((downloaded / total) * 100)) : 50;
      rt.installProgress = progress;
      rt.installMessage = `Đang tải file server (${Math.round(downloaded / 1024 / 1024)} MB${
        total ? ` / ${Math.round(total / 1024 / 1024)} MB` : ''
      })...`;
      broadcast(id, {
        type: 'status',
        status: 'installing',
        installMessage: rt.installMessage,
        installProgress: rt.installProgress,
      });
    },
    {},
    downloadInfo.hashCheck
  )
    .then(async () => {
      if (downloadInfo.isInstaller) {
        const launchTarget = await runModLoaderInstaller(id, serverDir, input.mcVersion, downloadInfo.fileName, rt);
        updateStore((st) => {
          const s = st.servers.find((x) => x.id === id);
          if (s) {
            s.jarFile = launchTarget;
            s.updatedAt = new Date().toISOString();
          }
        });
        rt.installProgress = 100;
        rt.installMessage = 'Cài đặt hoàn tất!';
        appendLog(id, `[Panel] Đã cài đặt xong ${input.type} ${input.mcVersion} (${launchTarget}).`, 'system');
        setStatus(id, 'stopped', null);
      } else {
        rt.installProgress = 100;
        rt.installMessage = 'Tải hoàn tất!';
        const hashNote = downloadInfo.hashCheck ? ` (đã kiểm tra ${downloadInfo.hashCheck.algorithm.toUpperCase()})` : '';
        appendLog(id, `[Panel] Đã tải xong ${downloadInfo.fileName} (${input.type} ${input.mcVersion})${hashNote}.`, 'system');
        setStatus(id, 'stopped', null);
      }
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      rt.installMessage = undefined;
      appendLog(id, `[Panel] Lỗi tải file server: ${msg}`, 'stderr');
      setStatus(id, 'error', `Lỗi tải file server: ${msg}`);
    });

  return getServer(id)!;
}

export function acceptEula(serverId: string): ServerSummary {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const eulaPath = path.join(getServerDir(serverId), 'eula.txt');
  fs.writeFileSync(
    eulaPath,
    `# By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\neula=true\n`,
    'utf8'
  );
  updateStore((st) => {
    const s = st.servers.find((x) => x.id === serverId);
    if (s) {
      s.eulaAccepted = true;
      s.updatedAt = new Date().toISOString();
    }
  });
  appendLog(serverId, '[Panel] Đã chấp nhận Minecraft EULA (eula=true).', 'system');
  return getServer(serverId)!;
}

export function updateServerSettings(
  serverId: string,
  updates: Partial<{
    name: string;
    minRamMb: number;
    maxRamMb: number;
    ramMode: RamMode;
    port: number;
    javaPath: string | null;
    jvmArgs: string;
    autoRestart: boolean;
  }>
): ServerSummary {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');

  const name = updates.name !== undefined ? updates.name.trim() : row.name;
  const minRamMb = updates.minRamMb ?? row.minRamMb;
  const maxRamMb = updates.maxRamMb ?? row.maxRamMb;
  const ramMode: RamMode = updates.ramMode ?? row.ramMode ?? 'balanced';
  const port = updates.port ?? row.port;
  const javaPath = updates.javaPath !== undefined ? updates.javaPath : row.javaPath;
  const jvmArgs = updates.jvmArgs !== undefined ? updates.jvmArgs : row.jvmArgs;
  const autoRestart = updates.autoRestart !== undefined ? updates.autoRestart : row.autoRestart;

  if (!name) throw new Error('Tên server không được để trống.');
  if (minRamMb < 256 || maxRamMb < 512 || maxRamMb < minRamMb) {
    throw new Error('RAM không hợp lệ (RAM tối đa phải >= 512 MB và >= RAM tối thiểu).');
  }
  if (port < 1024 || port > 65535) throw new Error('Cổng không hợp lệ.');

  updateStore((st) => {
    const s = st.servers.find((x) => x.id === serverId);
    if (s) {
      s.name = name;
      s.minRamMb = minRamMb;
      s.maxRamMb = maxRamMb;
      s.ramMode = ramMode;
      s.port = port;
      s.javaPath = javaPath;
      s.jvmArgs = jvmArgs;
      s.autoRestart = autoRestart;
      s.updatedAt = new Date().toISOString();
    }
  });

  if (port !== row.port) {
    const propsPath = path.join(getServerDir(serverId), 'server.properties');
    if (fs.existsSync(propsPath)) {
      const content = fs.readFileSync(propsPath, 'utf8');
      const updated = /^server-port=/m.test(content)
        ? content.replace(/^server-port=.*$/m, `server-port=${port}`)
        : `${content}\nserver-port=${port}\n`;
      fs.writeFileSync(propsPath, updated, 'utf8');
    }
  }

  return getServer(serverId)!;
}

export function markBackupPromptDone(serverId: string): void {
  updateStore((st) => {
    const s = st.servers.find((x) => x.id === serverId);
    if (s) {
      s.importedNeedsBackupPrompt = false;
      s.updatedAt = new Date().toISOString();
    }
  });
}

export async function deleteServer(serverId: string, deleteOriginalFiles = false): Promise<void> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');

  if (isRemoteServer(row)) {
    await disposeRemoteBackend(serverId);
    deleteServerSecrets(serverId);
    updateStore((st) => {
      st.servers = st.servers.filter((s) => s.id !== serverId);
      st.addons = st.addons.filter((a) => a.serverId !== serverId);
      delete st.backupSchedules[serverId];
    });
    return;
  }

  const rt = getRuntime(serverId);
  if (rt.process) {
    await killServer(serverId);
  }
  stopMetricsPolling(rt);
  runtimes.delete(serverId);

  const serverDir = getServerDir(serverId);
  const isInPlace = Boolean(row.rootDir);

  updateStore((st) => {
    st.servers = st.servers.filter((s) => s.id !== serverId);
    st.addons = st.addons.filter((a) => a.serverId !== serverId);
    delete st.backupSchedules[serverId];
  });

  // For in-place imported servers: default is ONLY detach from app (do NOT delete original files!)
  // For app-managed servers (rootDir == null): delete managed folder under userData/servers/<id>
  if (!isInPlace || deleteOriginalFiles) {
    if (fs.existsSync(serverDir)) {
      fs.rmSync(serverDir, { recursive: true, force: true });
    }
  }
}

function stopMetricsPolling(rt: RuntimeState): void {
  if (rt.metricsTimer) {
    clearInterval(rt.metricsTimer);
    rt.metricsTimer = null;
  }
  if (rt.tpsTimer) {
    clearInterval(rt.tpsTimer);
    rt.tpsTimer = null;
  }
  if (rt.listTimer) {
    clearInterval(rt.listTimer);
    rt.listTimer = null;
  }
}

export function checkPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      resolve(false);
    });
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '0.0.0.0');
  });
}

function parseConsoleLineForState(serverId: string, rt: RuntimeState, line: string, port: number): boolean {
  const effects = parseConsoleLine(line, {
    port,
    requiredJavaMajor: rt.requiredJavaMajor,
    capturingModIssue: rt.capturingModIssue,
  });

  let hideFromConsole = false;

  if (effects.done && rt.status === 'starting') {
    rt.reachedRunning = true;
    setStatus(serverId, 'running', null);
  }

  // Primary player list from periodic `list` command
  if (effects.playerList) {
    rt.onlineSet.clear();
    for (const p of effects.playerList.players) rt.onlineSet.add(p);
    rt.metrics.onlinePlayers = effects.playerList.online;
    rt.metrics.maxPlayers = effects.playerList.max;
    rt.metrics.players = effects.playerList.players;
    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });
    if (rt.suppressNextListLine) {
      rt.suppressNextListLine = false;
      hideFromConsole = true;
    }
  }

  // Fast join/left update (strictly anchored, immune to chat spoofing)
  if (effects.playerJoined) {
    rt.onlineSet.add(effects.playerJoined);
    rt.metrics.onlinePlayers = rt.onlineSet.size;
    rt.metrics.players = Array.from(rt.onlineSet);
    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });
  }
  if (effects.playerLeft) {
    rt.onlineSet.delete(effects.playerLeft);
    rt.metrics.onlinePlayers = rt.onlineSet.size;
    rt.metrics.players = Array.from(rt.onlineSet);
    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });
  }

  // TPS (Paper decimal dot/comma & Purpur 5s/1m/5m/15m)
  if (effects.tps !== undefined) {
    rt.metrics.tps = effects.tps;
    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });
    if (rt.suppressNextTpsLine) {
      rt.suppressNextTpsLine = false;
      hideFromConsole = true;
    }
  }

  // Fatal startup/runtime errors
  if (effects.fatalError) {
    if (!rt.fatalError || rt.fatalError.code === 'MOD_DEPENDENCY') {
      rt.fatalError = { ...effects.fatalError };
    }
    if (effects.fatalError.code === 'PORT_IN_USE') {
      setStatus(serverId, 'error', effects.fatalError.message);
    } else if (effects.fatalError.code === 'EULA_REQUIRED') {
      setStatus(serverId, 'error', effects.fatalError.message);
      broadcast(serverId, { type: 'eula_required', message: effects.fatalError.message });
    }
  }

  // Mod dependency multi-line capture
  if (effects.modDependencyStart) {
    rt.capturingModIssue = true;
  } else if (effects.modDependencyLine) {
    if (!rt.missingMods.includes(effects.modDependencyLine)) {
      rt.missingMods.push(effects.modDependencyLine);
    }
    if (rt.fatalError?.code === 'MOD_DEPENDENCY') {
      rt.fatalError.missingMods = [...rt.missingMods];
      rt.fatalError.message = `Thiếu hoặc xung đột mod: ${rt.missingMods.join(', ')}. Hãy cài bổ sung trong tab Mod.`;
    }
  } else if (rt.capturingModIssue && /^\s*(at\s+|Caused by:|$)/.test(line)) {
    rt.capturingModIssue = false;
  }

  // Non-fatal plugin load/enable warnings (server continues running)
  if (effects.pluginError) {
    const exists = rt.pluginErrors.some((e) => e.plugin.toLowerCase() === effects.pluginError!.plugin.toLowerCase());
    if (!exists) {
      rt.pluginErrors.push({ ...effects.pluginError, ts: Date.now() });
      broadcast(serverId, { type: 'plugin_error', pluginErrors: [...rt.pluginErrors] });
    }
  }

  // Informational Paper/Purpur outdated release notice
  if (effects.paperOutdated && rt.paperBehindReleases !== effects.paperOutdated.behind) {
    rt.paperBehindReleases = effects.paperOutdated.behind;
    broadcast(serverId, { type: 'paper_outdated', behind: rt.paperBehindReleases });
  }

  return hideFromConsole;
}

export async function startServer(serverId: string, opts?: { isRestart?: boolean }): Promise<ServerSummary> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    await backend?.start();
    return getServer(serverId)!;
  }

  const rt = getRuntime(serverId, row.maxRamMb);
  if (rt.status === 'installing') {
    throw new Error('Server đang tải file cài đặt, vui lòng chờ xong.');
  }
  if (rt.process && (rt.status === 'starting' || rt.status === 'running' || rt.status === 'stopping')) {
    throw new Error('Server đang chạy hoặc đang khởi động.');
  }

  if (!row.eulaAccepted && !isEulaAcceptedOnDisk(serverId)) {
    const err = new Error('Bạn cần chấp nhận Minecraft EULA trước khi khởi động server lần đầu.');
    (err as Error & { code?: string }).code = 'EULA_REQUIRED';
    throw err;
  }

  const serverDir = getServerDir(serverId);
  const isArgsLaunch = row.jarFile.startsWith('@');
  if (!isArgsLaunch) {
    const jarPath = path.join(serverDir, row.jarFile);
    if (!fs.existsSync(jarPath)) {
      throw new Error(`Không tìm thấy file ${row.jarFile} trong thư mục server.`);
    }
  }

  if (!isEulaAcceptedOnDisk(serverId)) {
    acceptEula(serverId);
  }

  // Pre-start port availability check so port conflicts fail immediately with a clear Vietnamese message
  const portFree = await checkPortAvailable(row.port);
  if (!portFree) {
    const msg = buildPortInUseMessage(row.port);
    appendLog(serverId, `[Panel] ${msg}`, 'stderr');
    setStatus(serverId, 'error', msg);
    const err = new Error(msg);
    (err as Error & { code?: string }).code = 'PORT_IN_USE';
    throw err;
  }

  rt.stopRequested = false;
  rt.restartRequested = false;
  rt.reachedRunning = false;
  rt.usedNewerJavaMajor = null;
  rt.requiredJavaMajor = null;
  rt.fatalError = null;
  rt.pluginErrors = [];
  rt.paperBehindReleases = null;
  rt.capturingModIssue = false;
  rt.missingMods = [];
  rt.suppressNextTpsLine = false;
  rt.suppressNextListLine = false;
  rt.onlineSet.clear();
  rt.metrics = createEmptyMetrics(row.maxRamMb);
  broadcast(serverId, { type: 'plugin_error', pluginErrors: [] });
  broadcast(serverId, { type: 'paper_outdated', behind: null });
  if (opts?.isRestart) {
    appendLog(serverId, formatRestartDivider(), 'system', 'restart-divider');
  }
  setStatus(serverId, 'starting', null);

  // Resolve Java binary (uses managed/launcher/system Java; accepts newer Java for MC >= 1.17 non-Forge; downloads only if needed)
  let javaBin = row.javaPath && fs.existsSync(row.javaPath) ? row.javaPath : null;
  if (!javaBin) {
    try {
      let lastJavaPhase = '';
      const ensured = await ensureJavaForVersion(row.mcVersion, row.type, (st) => {
        rt.installMessage = st.message;
        rt.installProgress = st.progress;
        broadcast(serverId, {
          type: 'status',
          status: 'starting',
          installMessage: st.message,
          installProgress: st.progress,
        });
        if (st.status !== lastJavaPhase) {
          lastJavaPhase = st.status;
          appendLog(serverId, `[Panel] ${st.message}`, 'system');
        }
      });
      rt.installMessage = undefined;
      rt.installProgress = undefined;
      javaBin = ensured.installation.path;
      rt.requiredJavaMajor = ensured.requiredMajor;
      if (ensured.usedNewerFallback) {
        rt.usedNewerJavaMajor = ensured.installation.majorVersion;
        appendLog(
          serverId,
          `[Panel] Dùng Java ${ensured.installation.majorVersion} (mới hơn yêu cầu ${ensured.requiredMajor})`,
          'system'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog(serverId, `[Panel] Lỗi tự tải Java: ${msg}`, 'stderr');
      setStatus(serverId, 'error', msg);
      throw err;
    }
  }

  rt.activeJavaPath = javaBin;
  rt.startedAt = Date.now();
  const builtJvm = await buildJvmLaunchArgs({
    ramMode: row.ramMode || 'balanced',
    minRamMb: row.minRamMb,
    maxRamMb: row.maxRamMb,
    customJvmArgs: row.jvmArgs,
    javaBin,
  });

  if (builtJvm.droppedFlags.length > 0) {
    appendLog(
      serverId,
      `[Panel] Đã tự loại ${builtJvm.droppedFlags.length} flag không hỗ trợ trên Java này: ${builtJvm.droppedFlags.join(', ')}`,
      'system'
    );
  }

  let args: string[];

  if (isArgsLaunch) {
    const userJvmPath = path.join(serverDir, 'user_jvm_args.txt');
    const existing = fs.existsSync(userJvmPath) ? fs.readFileSync(userJvmPath, 'utf8') : '';
    const merged = mergeUserJvmArgsFile(existing, builtJvm.jvmFlags);
    fs.writeFileSync(userJvmPath, merged, 'utf8');

    let relArgs = row.jarFile.slice(1);
    const platformArgs = findArgsFile(serverDir);
    if (platformArgs) relArgs = platformArgs;

    args = ['@user_jvm_args.txt', `@${relArgs}`, 'nogui'];
  } else {
    args = [...builtJvm.jvmFlags, '-jar', row.jarFile, 'nogui'];
  }

  appendLog(serverId, `[Panel] Khởi động server bằng: ${javaBin}`, 'system');

  const child = spawn(javaBin, args, {
    cwd: serverDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  rt.process = child;

  child.stdout?.setEncoding('utf8');
  let stdoutBuf = '';
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length === 0) continue;
      const hidden = parseConsoleLineForState(serverId, rt, line, row.port);
      if (!hidden) {
        appendLog(serverId, line, 'stdout');
      }
    }
  });

  child.stderr?.setEncoding('utf8');
  let stderrBuf = '';
  child.stderr?.on('data', (chunk: string) => {
    stderrBuf += chunk;
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length === 0) continue;
      parseConsoleLineForState(serverId, rt, line, row.port);
      appendLog(serverId, line, 'stderr');
    }
  });

  stopMetricsPolling(rt);
  rt.metricsTimer = setInterval(async () => {
    if (!metricsPollingEnabled || !rt.process || !rt.process.pid) return;
    const stat = await getProcessStats(rt.process.pid);
    if (stat) {
      rt.metrics.cpuPercent = stat.cpuPercent;
      rt.metrics.memoryMb = stat.memoryMb;
    }

    if (rt.startedAt) {
      rt.metrics.uptimeSeconds = Math.floor((Date.now() - rt.startedAt) / 1000);
    }

    if (rt.status === 'running') {
      const ping = await pingMinecraftServer('127.0.0.1', row.port, 1000);
      if (ping) {
        rt.metrics.onlinePlayers = ping.onlinePlayers;
        rt.metrics.maxPlayers = ping.maxPlayers;
        if (ping.players.length > 0) {
          rt.metrics.players = ping.players.map((p) => p.name);
        } else if (ping.onlinePlayers === 0) {
          rt.metrics.players = [];
          rt.onlineSet.clear();
        }
      }
    }

    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });
  }, 5000);

  if (row.type === 'paper' || row.type === 'purpur') {
    rt.tpsTimer = setInterval(() => {
      if (rt.status === 'running' && rt.process?.stdin?.writable) {
        rt.suppressNextTpsLine = true;
        rt.process.stdin.write('tps\n');
      }
    }, 30000);
  }

  // Primary player list source: periodic hidden `list` command (combined with mc-ping)
  rt.listTimer = setInterval(() => {
    if (metricsPollingEnabled && rt.status === 'running' && rt.process?.stdin?.writable) {
      rt.suppressNextListLine = true;
      rt.process.stdin.write('list\n');
    }
  }, 15000);

  child.on('error', (err) => {
    stopMetricsPolling(rt);
    rt.process = null;
    const msg = `Không thể chạy tiến trình Java: ${err.message}`;
    appendLog(serverId, `[Panel] ${msg}`, 'stderr');
    setStatus(serverId, 'crashed', msg);
  });

  child.on('exit', (code, signal) => {
    if (child.pid) clearProcessSample(child.pid);
    stopMetricsPolling(rt);
    const runDurationMs = rt.startedAt ? Date.now() - rt.startedAt : 0;
    rt.process = null;
    rt.startedAt = null;
    rt.activeJavaPath = null;
    rt.onlineSet.clear();
    rt.metrics = createEmptyMetrics(row.maxRamMb);
    broadcast(serverId, { type: 'metrics', metrics: { ...rt.metrics } });

    const wasRequestedStop = rt.stopRequested;
    const wasRequestedRestart = rt.restartRequested;
    rt.stopRequested = false;
    rt.restartRequested = false;

    if (wasRequestedRestart) {
      appendLog(serverId, '[Panel] Server đã dừng, đang khởi động lại...', 'system');
      setStatus(serverId, 'stopped', null);
      setTimeout(() => {
        startServer(serverId, { isRestart: true }).catch((e) => {
          appendLog(serverId, `[Panel] Lỗi khi khởi động lại: ${e.message}`, 'stderr');
        });
      }, 1000);
      return;
    }

    // Handle recognized fatal errors (even if Paper exited with code 0, e.g. FAILED TO BIND TO PORT)
    if (rt.fatalError) {
      const fatal = rt.fatalError;
      if (fatal.code === 'PORT_IN_USE' || fatal.code === 'EULA_REQUIRED') {
        appendLog(serverId, `[Panel] LỖI: ${fatal.message}`, 'stderr');
        setStatus(serverId, 'error', fatal.message);
        if (fatal.code === 'EULA_REQUIRED') {
          broadcast(serverId, { type: 'eula_required', message: fatal.message });
        }
        return;
      }
      const suggestJavaMajor = fatal.suggestJavaMajor;
      appendLog(serverId, `[Panel] CẢNH BÁO: ${fatal.message}`, 'stderr');
      setStatus(serverId, 'crashed', fatal.message);
      broadcast(serverId, {
        type: 'crash',
        message: fatal.message,
        willAutoRestart: false,
        suggestJavaMajor,
        badModId: fatal.badModId,
      });
      return;
    }

    if (wasRequestedStop || (code === 0 && !signal)) {
      appendLog(serverId, `[Panel] Server đã dừng an toàn (mã thoát: ${code ?? signal ?? 0}).`, 'system');
      setStatus(serverId, 'stopped', null);
      return;
    }

    const suggestJavaMajor =
      rt.usedNewerJavaMajor && rt.requiredJavaMajor && !rt.reachedRunning && runDurationMs <= 20000
        ? rt.requiredJavaMajor
        : undefined;

    const crashMsg = suggestJavaMajor
      ? `Server thoát sớm khi khởi chạy bằng Java ${rt.usedNewerJavaMajor} (mới hơn yêu cầu). Hãy thử tải Java ${suggestJavaMajor} đúng phiên bản.`
      : `Server bị tắt đột ngột (mã thoát: ${code ?? 'null'}, tín hiệu: ${signal ?? 'none'}).`;
    appendLog(serverId, `[Panel] CẢNH BÁO: ${crashMsg}`, 'stderr');

    const latestRow = getServerRow(serverId);
    const now = Date.now();
    rt.crashTimestamps = rt.crashTimestamps.filter((t) => now - t < 5 * 60 * 1000);
    rt.crashTimestamps.push(now);

    const canAutoRestart = Boolean(latestRow?.autoRestart) && rt.crashTimestamps.length <= 3 && !suggestJavaMajor;
    setStatus(serverId, 'crashed', crashMsg);
    broadcast(serverId, { type: 'crash', message: crashMsg, willAutoRestart: canAutoRestart, suggestJavaMajor });

    if (canAutoRestart) {
      appendLog(serverId, '[Panel] Tự động khởi động lại sau 5 giây...', 'system');
      setTimeout(() => {
        const currentRt = runtimes.get(serverId);
        if (currentRt && currentRt.status === 'crashed' && !currentRt.process) {
          startServer(serverId).catch((e) => {
            appendLog(serverId, `[Panel] Tự khởi động lại thất bại: ${e.message}`, 'stderr');
          });
        }
      }, 5000);
    } else if (latestRow?.autoRestart && rt.crashTimestamps.length > 3) {
      appendLog(
        serverId,
        '[Panel] Server bị crash quá 3 lần trong 5 phút. Đã tạm dừng tự khởi động lại để tránh vòng lặp.',
        'stderr'
      );
    }
  });

  return getServer(serverId)!;
}

export async function sendCommand(serverId: string, command: string): Promise<string | void> {
  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    if (!backend) throw new Error('Backend server từ xa chưa sẵn sàng.');
    return backend.sendCommand(command);
  }
  const rt = runtimes.get(serverId);
  if (!rt || !rt.process || !rt.process.stdin?.writable) {
    throw new Error('Server chưa chạy, không thể gửi lệnh.');
  }
  const clean = command.replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return;
  // User-typed `tps` or `list` must NEVER be suppressed!
  if (/^\/?tps(\s|$)/i.test(clean)) {
    rt.suppressNextTpsLine = false;
  } else if (/^\/?list(\s|$)/i.test(clean)) {
    rt.suppressNextListLine = false;
  }
  appendLog(serverId, `> ${clean}`, 'system');
  rt.process.stdin.write(`${clean}\n`);
}

export async function stopServer(serverId: string): Promise<ServerSummary> {
  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    await backend?.stop();
    return getServer(serverId)!;
  }
  const rt = runtimes.get(serverId);
  if (!rt || !rt.process) {
    throw new Error('Server hiện không chạy.');
  }
  rt.stopRequested = true;
  setStatus(serverId, 'stopping', null);
  appendLog(serverId, '[Panel] Đang gửi lệnh "stop" để tắt server an toàn...', 'system');
  if (rt.process.stdin?.writable) {
    rt.process.stdin.write('stop\n');
  }
  return getServer(serverId)!;
}

export async function restartServer(serverId: string): Promise<ServerSummary> {
  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    await backend?.restart();
    return getServer(serverId)!;
  }
  const rt = runtimes.get(serverId);
  if (!rt || !rt.process) {
    return startServer(serverId, { isRestart: Boolean(rt && rt.logs.length > 0) });
  }
  rt.stopRequested = true;
  rt.restartRequested = true;
  setStatus(serverId, 'stopping', null);
  appendLog(serverId, '[Panel] Đang dừng server để khởi động lại...', 'system');
  if (rt.process.stdin?.writable) {
    rt.process.stdin.write('stop\n');
  }
  return getServer(serverId)!;
}

export async function killServer(serverId: string): Promise<ServerSummary> {
  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const backend = getRemoteBackend(serverId);
    await backend?.kill();
    return getServer(serverId)!;
  }
  const rt = runtimes.get(serverId);
  if (!rt || !rt.process) {
    throw new Error('Server hiện không chạy.');
  }
  rt.stopRequested = true;
  rt.restartRequested = false;
  const pid = rt.process.pid;
  appendLog(serverId, '[Panel] Đang ép dừng (Kill) tiến trình server...', 'stderr');

  if (pid && process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    });
  } else {
    rt.process.kill('SIGKILL');
  }
  return getServer(serverId)!;
}

export function isServerRunningWithJavaRoot(serverId: string, runtimeRoot: string): boolean {
  const rt = runtimes.get(serverId);
  if (!rt || !rt.process || !rt.activeJavaPath) return false;
  const isWin = process.platform === 'win32';
  const normRoot = isWin ? path.resolve(runtimeRoot).toLowerCase() : path.resolve(runtimeRoot);
  const normActive = isWin ? path.resolve(rt.activeJavaPath).toLowerCase() : path.resolve(rt.activeJavaPath);
  return normActive.startsWith(normRoot);
}

export function hasRunningServers(): boolean {
  for (const rt of runtimes.values()) {
    if (rt.process) return true;
  }
  return false;
}

/** Số server chạy trên máy này (tiến trình java do app quản lý), dùng để cảnh báo trước khi thoát hẳn app */
export function countRunningServers(): number {
  let n = 0;
  for (const rt of runtimes.values()) if (rt.process) n++;
  return n;
}

export function getRunningServersTotalMaxRamMb(excludeServerId?: string): number {
  const store = readStore();
  let total = 0;
  for (const [id, rt] of runtimes.entries()) {
    if (id === excludeServerId || !rt.process) continue;
    const row = store.servers.find((s) => s.id === id);
    if (row) total += row.maxRamMb;
  }
  return total;
}

export async function stopAllRunningServers(): Promise<void> {
  const promises: Promise<void>[] = [];
  for (const [id, rt] of runtimes.entries()) {
    if (rt.process) {
      promises.push(
        new Promise<void>((resolve) => {
          rt.stopRequested = true;
          rt.restartRequested = false;
          rt.process?.once('exit', () => resolve());
          if (rt.process?.stdin?.writable) {
            rt.process.stdin.write('stop\n');
          }
          setTimeout(() => {
            if (rt.process) {
              killServer(id).finally(() => resolve());
            } else {
              resolve();
            }
          }, 15000);
        })
      );
    }
  }
  await Promise.all(promises);
  await disposeAllRemoteBackends();
  shutdownProcessStatsWorker();
}
