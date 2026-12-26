import path from 'node:path';
import { getServersDir } from '../config.js';
import { readStore, type StoredServer } from '../db/store.js';
import { LocalFsAdapter } from './file-adapters/local-fs.js';
import { FtpRconBackend } from './ftp-rcon-backend.js';
import { PterodactylBackend } from './pterodactyl-backend.js';
import { SshBackend } from './ssh-backend.js';
import {
  LOCAL_CAPABILITIES,
  type FileAdapter,
  type ServerBackend,
  type ServerCapabilities,
} from './types.js';
import type { ServerEvent } from '../services/server-manager.js';

const remoteBackends = new Map<string, ServerBackend>();
let eventEmitter: ((serverId: string, event: ServerEvent) => void) | null = null;

export function registerBackendEventEmitter(fn: (serverId: string, event: ServerEvent) => void): void {
  eventEmitter = fn;
}

function getRow(serverId: string): StoredServer {
  const row = readStore().servers.find((s) => s.id === serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  return row;
}

export function isRemoteServer(row: StoredServer): boolean {
  return Boolean(row.kind && row.kind !== 'local');
}

export function getRemoteBackend(serverId: string): ServerBackend | null {
  const row = getRow(serverId);
  if (!isRemoteServer(row)) return null;

  let backend = remoteBackends.get(serverId);
  if (backend) return backend;

  const emit = (sid: string, ev: ServerEvent) => {
    if (eventEmitter) eventEmitter(sid, ev);
  };

  if (row.kind === 'ftp-rcon') {
    backend = new FtpRconBackend(row, emit);
  } else if (row.kind === 'pterodactyl') {
    backend = new PterodactylBackend(row, emit);
  } else if (row.kind === 'ssh') {
    backend = new SshBackend(row, emit);
  } else {
    throw new Error(`Loại server từ xa "${row.kind}" sẽ được kích hoạt ở giai đoạn tiếp theo.`);
  }

  remoteBackends.set(serverId, backend);
  return backend;
}

export function getCapabilitiesForRow(row: StoredServer): ServerCapabilities {
  if (!isRemoteServer(row)) return LOCAL_CAPABILITIES;
  const backend = getRemoteBackend(row.id);
  return backend ? backend.getCapabilities() : LOCAL_CAPABILITIES;
}

export function getFileAdapter(serverId: string): FileAdapter {
  const row = getRow(serverId);
  if (!isRemoteServer(row)) {
    const dir = row.rootDir ? path.resolve(row.rootDir) : path.join(getServersDir(), row.id);
    return new LocalFsAdapter(dir);
  }
  const backend = getRemoteBackend(serverId);
  const adapter = backend?.getFileAdapter();
  if (!adapter) {
    throw new Error('Server từ xa này chưa cấu hình kết nối file (FTP/SFTP/API).');
  }
  return adapter;
}

export async function disposeRemoteBackend(serverId: string): Promise<void> {
  const b = remoteBackends.get(serverId);
  if (b) {
    if (b.disconnect) await b.disconnect().catch(() => {});
    remoteBackends.delete(serverId);
  }
}

export async function disposeAllRemoteBackends(): Promise<void> {
  for (const [id, b] of remoteBackends.entries()) {
    if (b.disconnect) await b.disconnect().catch(() => {});
    remoteBackends.delete(id);
  }
}
