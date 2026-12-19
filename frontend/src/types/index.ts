export type ServerType = 'vanilla' | 'paper' | 'purpur' | 'fabric' | 'forge' | 'neoforge';
export type RamMode = 'balanced' | 'performance' | 'eco' | 'custom';
export type ServerKind = 'local' | 'pterodactyl' | 'ssh' | 'ftp-rcon';
export type ServerStatus = 'installing' | 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed' | 'error';

export interface ServerCapabilities {
  console: 'stream' | 'poll' | false;
  command: boolean;
  power: 'full' | 'stop-only' | false;
  files: boolean;
  metrics: boolean;
  backup: 'remote-archive' | 'file-by-file' | false;
}

export interface AuthUser {
  id: number;
  username: string;
}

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
  kind?: ServerKind;
  remoteHost?: string | null;
  capabilities?: ServerCapabilities;
  type: ServerType;
  mcVersion: string;
  loaderVersion: string | null;
  jarFile: string;
  minRamMb: number;
  maxRamMb: number;
  ramMode?: RamMode;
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

export interface JavaInstallation {
  path: string;
  javaHome?: string;
  majorVersion: number;
  rawVersion: string;
  source: 'managed' | 'launcher' | 'system';
  sizeBytes?: number;
}

export interface JavaDownloadStatus {
  majorVersion: number;
  status: 'downloading' | 'extracting' | 'done' | 'error';
  progress: number;
  message: string;
}

export interface SystemInfo {
  platform: string;
  arch: string;
  totalMemoryMb: number;
  freeMemoryMb: number;
  cpuCount: number;
  bindHost: string;
  panelPort: number;
}

export type WsEvent =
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
  | { type: 'crash'; message: string; willAutoRestart: boolean; suggestJavaMajor?: number }
  | { type: 'eula_required'; message: string }
  | { type: 'plugin_error'; pluginErrors: PluginRuntimeError[] }
  | { type: 'paper_outdated'; behind: number | null };
