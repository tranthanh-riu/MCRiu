import fs from 'node:fs';
import path from 'node:path';
import { ensureDataDirs, getStorePath } from '../config.js';
import type { ServerType } from '../services/version-service.js';
import type { RamMode } from '../services/jvm-flags.js';
import type { RemoteServerConfig, ServerKind } from '../backends/types.js';

export interface ServerAutomationConfig {
  discordWebhookEnabled: boolean;
  discordWebhookUrl: string;
  autoStopWhenEmpty: boolean;
  autoStopIdleMinutes: number;
  autoStartOnAppLaunch: boolean;
}

export const DEFAULT_SERVER_AUTOMATION: ServerAutomationConfig = {
  discordWebhookEnabled: false,
  discordWebhookUrl: '',
  autoStopWhenEmpty: false,
  autoStopIdleMinutes: 15,
  autoStartOnAppLaunch: false,
};

export interface StoredServer {
  id: string;
  name: string;
  kind?: ServerKind;
  remote?: RemoteServerConfig | null;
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
  rootDir?: string | null;
  importedNeedsBackupPrompt?: boolean;
  automation?: ServerAutomationConfig;
  createdAt: string;
  updatedAt: string;
}

export interface StoredAddonMeta {
  serverId: string;
  fileName: string;
  addonId: string | null;
  name: string | null;
  source: string;
  projectId: string | null;
  projectSlug: string | null;
  versionId: string | null;
  versionNumber: string | null;
  iconUrl: string | null;
  displayOrder: number;
  groupName: string;
  sha512: string | null;
  installedAt: string;
}

export interface StoredPreset {
  id: string;
  name: string;
  description: string;
  kind: 'plugin' | 'mod';
  items: Array<{ name: string; source: 'modrinth' | 'hangar'; projectId: string }>;
  createdAt: string;
}

export interface StoredBackupSchedule {
  serverId: string;
  enabled: boolean;
  cronExpression: string;
  keepCount: number;
  lastRunAt: string | null;
}

export interface StoreSchema {
  settings: Record<string, string>;
  servers: StoredServer[];
  addons: StoredAddonMeta[];
  presets: StoredPreset[];
  backupSchedules: Record<string, StoredBackupSchedule>;
}

const DEFAULT_STORE: StoreSchema = {
  settings: {},
  servers: [],
  addons: [],
  presets: [],
  backupSchedules: {},
};

let cache: StoreSchema | null = null;
let loadedFromPath: string | null = null;

export function readStore(): StoreSchema {
  const storePath = getStorePath();
  if (cache && loadedFromPath === storePath) {
    return cache;
  }
  ensureDataDirs();
  if (fs.existsSync(storePath)) {
    try {
      const raw = fs.readFileSync(storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      cache = {
        settings: parsed.settings || {},
        servers: Array.isArray(parsed.servers) ? parsed.servers : [],
        addons: Array.isArray(parsed.addons) ? parsed.addons : [],
        presets: Array.isArray(parsed.presets) ? parsed.presets : [],
        backupSchedules: parsed.backupSchedules || {},
      };
      loadedFromPath = storePath;
      return cache;
    } catch {
      // fallback to empty store if file corrupted
    }
  }
  cache = structuredClone(DEFAULT_STORE);
  loadedFromPath = storePath;
  writeStore(cache);
  return cache;
}

/**
 * Atomic JSON write: writes to .tmp then renames so crashes never corrupt store.json.
 */
export function writeStore(data: StoreSchema): void {
  ensureDataDirs();
  const storePath = getStorePath();
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, storePath);
  cache = data;
  loadedFromPath = storePath;
}

export function updateStore<T>(mutator: (store: StoreSchema) => T): T {
  const store = readStore();
  const result = mutator(store);
  writeStore(store);
  return result;
}

export function getSetting(key: string, fallback: string): string {
  const store = readStore();
  return store.settings[key] !== undefined ? store.settings[key] : fallback;
}

export function setSetting(key: string, value: string): void {
  updateStore((store) => {
    store.settings[key] = value;
  });
}

export function deleteSetting(key: string): void {
  updateStore((store) => {
    delete store.settings[key];
  });
}
