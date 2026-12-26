import type { ServerEvent, ServerMetrics, ServerStatus } from '../services/server-manager.js';

export type ServerKind = 'local' | 'pterodactyl' | 'ssh' | 'ftp-rcon';

export interface ServerCapabilities {
  console: 'stream' | 'poll' | false;
  command: boolean;
  power: 'full' | 'stop-only' | false;
  files: boolean;
  metrics: boolean;
  backup: 'remote-archive' | 'file-by-file' | false;
}

export interface RemoteServerConfig {
  // Game connection address (used for mc-ping status & player list)
  host: string;
  // File transfer (FTP / FTPS / SFTP)
  fileProtocol?: 'sftp' | 'ftp' | 'ftps' | 'none';
  fileHost?: string;
  filePort?: number;
  fileUser?: string;
  remoteDir?: string;
  // RCON
  rconEnabled?: boolean;
  rconHost?: string;
  rconPort?: number;
  // Pterodactyl / Pelican (Phase B)
  panelUrl?: string;
  panelServerId?: string;
  // VPS SSH (Phase C)
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshMode?: 'systemd' | 'screen' | 'tmux' | 'custom';
  sshServiceName?: string;
  sshSessionName?: string;
  sshStartCmd?: string;
  sshUseSudo?: boolean;
  sshHostFingerprint?: string;
  /** Đường dẫn java trên VPS (MCRiu tự cài vào ~/.mcriu/java/<major>) */
  sshJavaPath?: string;
}

export interface FileAdapterEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

export interface FileAdapterStat {
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

export interface FileAdapter {
  list(relDir: string): Promise<FileAdapterEntry[]>;
  read(relPath: string): Promise<Buffer>;
  readText(relPath: string): Promise<string>;
  readTail(relPath: string, fromByte: number): Promise<{ chunk: string; newOffset: number; totalSize: number }>;
  write(relPath: string, data: Buffer | string): Promise<void>;
  upload(localPath: string, remoteRelPath: string, onProgress?: (pct: number) => void): Promise<void>;
  download(remoteRelPath: string, localPath: string, onProgress?: (pct: number) => void): Promise<void>;
  delete(relPath: string): Promise<void>;
  rename(fromRel: string, toRel: string): Promise<void>;
  mkdir(relPath: string): Promise<void>;
  stat(relPath: string): Promise<FileAdapterStat | null>;
  exists(relPath: string): Promise<boolean>;
  close?(): Promise<void>;
}

export interface ServerBackend {
  readonly serverId: string;
  readonly kind: ServerKind;
  getCapabilities(): ServerCapabilities;
  getStatus(): ServerStatus;
  getMetrics(): ServerMetrics;
  getSnapshot(): ServerEvent;
  getFileAdapter(): FileAdapter | null;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  kill(): Promise<void>;
  sendCommand(command: string): Promise<string | void>;
  connect?(): Promise<void>;
  disconnect?(): Promise<void>;
}

export const LOCAL_CAPABILITIES: ServerCapabilities = {
  console: 'stream',
  command: true,
  power: 'full',
  files: true,
  metrics: true,
  backup: 'file-by-file',
};
