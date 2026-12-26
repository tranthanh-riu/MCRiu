import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { getAdmZip, getToml, getYaml } from '../utils/lazy-modules.js';
import { getCurseforgeKey } from '../db/secrets.js';
import { getSetting, readStore, updateStore } from '../db/store.js';
import { getServer, getServerDir, getServerRow, listServers } from './server-manager.js';
import { getFileAdapter, isRemoteServer } from '../backends/registry.js';
import { getDataDir } from '../config.js';
import {
  analyzeJarCompatibility,
  getExpectedAddonKind,
  inspectJarFile,
  type CompatibilityReport,
  type JarMetadata,
} from './jar-inspector.js';
import { downloadFile, fetchJson } from '../utils/http.js';
import { assertSafeZipEntry, formatFsError, isSymlinkOrJunction, safeResolve, toWinLongPath } from '../utils/path-guard.js';
import type { ServerType } from './version-service.js';

export type AddonSource = 'modrinth' | 'hangar' | 'curseforge' | 'spigot' | 'url' | 'upload';
export type ConflictStrategy = 'ask' | 'replace' | 'keep' | 'skip';

export interface InstalledAddon {
  fileName: string;
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  source: AddonSource;
  projectId: string | null;
  projectSlug: string | null;
  versionId: string | null;
  iconUrl: string | null;
  displayOrder: number;
  groupName: string;
  meta: JarMetadata;
  compatibility: CompatibilityReport;
}

export interface TrashItem {
  id: string;
  originalFileName: string;
  name: string;
  version: string;
  deletedAt: string;
  reason: 'deleted' | 'updated';
  sizeBytes: number;
}

export interface SearchResultItem {
  source: 'modrinth' | 'hangar' | 'curseforge';
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl: string | null;
  downloads: number;
  updatedAt: string;
  categories: string[];
  projectUrl: string;
}

export interface UpdateInfo {
  fileName: string;
  currentVersion: string;
  latestVersion: string;
  latestVersionId: string;
  changelog: string;
  source: AddonSource;
  projectId: string;
}

export interface AddonPresetItem {
  name: string;
  source: 'modrinth' | 'hangar';
  projectId: string;
}

export interface AddonPreset {
  id: string;
  name: string;
  description: string;
  kind: 'plugin' | 'mod';
  builtIn: boolean;
  items: AddonPresetItem[];
}

const BUILTIN_PRESETS: AddonPreset[] = [
  {
    id: 'builtin-paper-basic',
    name: 'Cơ bản',
    description: 'Bộ plugin thiết yếu cho server Survival/SMP: EssentialsX, LuckPerms, Vault',
    kind: 'plugin',
    builtIn: true,
    items: [
      { name: 'EssentialsX', source: 'modrinth', projectId: 'essentialsx' },
      { name: 'LuckPerms', source: 'modrinth', projectId: 'luckperms' },
      { name: 'Vault', source: 'modrinth', projectId: 'vaultunlocked' },
    ],
  },
  {
    id: 'builtin-paper-protect',
    name: 'Chống phá',
    description: 'Bảo vệ công trình và ghi log chống grief: CoreProtect, WorldGuard, WorldEdit',
    kind: 'plugin',
    builtIn: true,
    items: [
      { name: 'CoreProtect', source: 'modrinth', projectId: 'coreprotect' },
      { name: 'WorldEdit', source: 'modrinth', projectId: 'worldedit' },
      { name: 'WorldGuard', source: 'modrinth', projectId: 'worldguard' },
    ],
  },
  {
    id: 'builtin-paper-util',
    name: 'Tiện ích & Hiệu năng',
    description: 'Tạo trước chunk và theo dõi lag: Chunky, spark',
    kind: 'plugin',
    builtIn: true,
    items: [
      { name: 'Chunky', source: 'modrinth', projectId: 'chunky' },
      { name: 'spark', source: 'modrinth', projectId: 'spark' },
    ],
  },
  {
    id: 'builtin-fabric-optimize',
    name: 'Tối ưu Fabric',
    description: 'Tăng TPS và giảm RAM cho Fabric: Fabric API, Lithium, FerriteCore, Krypton',
    kind: 'mod',
    builtIn: true,
    items: [
      { name: 'Fabric API', source: 'modrinth', projectId: 'fabric-api' },
      { name: 'Lithium', source: 'modrinth', projectId: 'lithium' },
      { name: 'FerriteCore', source: 'modrinth', projectId: 'ferrite-core' },
      { name: 'Krypton', source: 'modrinth', projectId: 'krypton' },
    ],
  },
  {
    id: 'builtin-fabric-pregen',
    name: 'Pregen Fabric',
    description: 'Tạo trước chunk bản đồ mượt mà: Fabric API, Chunky',
    kind: 'mod',
    builtIn: true,
    items: [
      { name: 'Fabric API', source: 'modrinth', projectId: 'fabric-api' },
      { name: 'Chunky', source: 'modrinth', projectId: 'chunky' },
    ],
  },
];

// Track servers whose addons changed while running
const restartRequiredServers = new Set<string>();

export function markNeedsRestartIfRunning(serverId: string): boolean {
  const srv = getServer(serverId);
  if (srv && (srv.status === 'running' || srv.status === 'starting')) {
    restartRequiredServers.add(serverId);
    return true;
  }
  return false;
}

export function clearNeedsRestart(serverId: string): void {
  restartRequiredServers.delete(serverId);
}

export function getAddonDirInfo(serverId: string): {
  dir: string;
  kind: 'plugin' | 'mod';
  folderName: 'plugins' | 'mods';
  serverType: ServerType;
  mcVersion: string;
} {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const expected = getExpectedAddonKind(row.type);
  if (expected === 'none') {
    throw new Error('Server Vanilla không hỗ trợ plugin hoặc mod.');
  }
  const folderName = expected === 'plugin' ? 'plugins' : 'mods';
  const dir = path.join(getServerDir(serverId), folderName);
  fs.mkdirSync(dir, { recursive: true });
  return { dir, kind: expected, folderName, serverType: row.type, mcVersion: row.mcVersion };
}

function getTrashDir(serverId: string): string {
  const dir = path.join(getServerDir(serverId), '.trash');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function pruneOldTrash(serverId: string): void {
  const trashDir = getTrashDir(serverId);
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  try {
    for (const entry of fs.readdirSync(trashDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const metaFile = path.join(trashDir, entry.name, 'meta.json');
      if (fs.existsSync(metaFile)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as TrashItem;
          if (new Date(meta.deletedAt).getTime() < cutoff) {
            fs.rmSync(path.join(trashDir, entry.name), { recursive: true, force: true });
          }
        } catch {
          // ignore corrupted meta
        }
      }
    }
  } catch {
    // ignore
  }
}

export function moveAddonToTrash(
  serverId: string,
  filePath: string,
  reason: 'deleted' | 'updated',
  meta?: JarMetadata
): TrashItem {
  const trashDir = getTrashDir(serverId);
  const id = `${Date.now()}-${uuidv4().slice(0, 6)}`;
  const itemDir = path.join(trashDir, id);
  fs.mkdirSync(itemDir, { recursive: true });

  const originalFileName = path.basename(filePath);
  const stat = fs.statSync(filePath);
  const inspected = meta || inspectJarFile(filePath);
  const destFile = path.join(itemDir, originalFileName);
  fs.renameSync(filePath, destFile);

  const trashMeta: TrashItem = {
    id,
    originalFileName,
    name: inspected.name,
    version: inspected.version,
    deletedAt: new Date().toISOString(),
    reason,
    sizeBytes: stat.size,
  };
  fs.writeFileSync(path.join(itemDir, 'meta.json'), JSON.stringify(trashMeta, null, 2), 'utf8');
  return trashMeta;
}

export function listTrash(serverId: string): TrashItem[] {
  pruneOldTrash(serverId);
  const trashDir = getTrashDir(serverId);
  const items: TrashItem[] = [];
  for (const entry of fs.readdirSync(trashDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(trashDir, entry.name, 'meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        items.push(JSON.parse(fs.readFileSync(metaPath, 'utf8')) as TrashItem);
      } catch {
        // ignore
      }
    }
  }
  return items.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());
}

export function restoreTrashItem(serverId: string, trashId: string): { restoredFileName: string; needsRestart: boolean } {
  const { dir } = getAddonDirInfo(serverId);
  const trashDir = getTrashDir(serverId);
  const itemDir = safeResolve(trashDir, trashId);
  const metaPath = path.join(itemDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    throw new Error('Không tìm thấy bản sao lưu trong thùng rác.');
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as TrashItem;
  const srcFile = safeResolve(itemDir, meta.originalFileName);
  if (!fs.existsSync(srcFile)) {
    throw new Error('File trong thùng rác không còn tồn tại.');
  }
  const destFile = safeResolve(dir, meta.originalFileName);
  fs.copyFileSync(srcFile, destFile);
  fs.rmSync(itemDir, { recursive: true, force: true });
  const needsRestart = markNeedsRestartIfRunning(serverId);
  return { restoredFileName: meta.originalFileName, needsRestart };
}

/** Xoá hẳn một mục trong thùng rác (không khôi phục được nữa). */
export function purgeTrashItem(serverId: string, trashId: string): void {
  const trashDir = getTrashDir(serverId);
  const itemDir = safeResolve(trashDir, trashId);
  if (itemDir === path.resolve(trashDir) || !fs.existsSync(path.join(itemDir, 'meta.json'))) {
    throw new Error('Không tìm thấy mục này trong thùng rác.');
  }
  fs.rmSync(itemDir, { recursive: true, force: true });
}

/** Dọn sạch thùng rác của server. Trả về số mục đã xoá. */
export function emptyTrash(serverId: string): number {
  const trashDir = getTrashDir(serverId);
  let count = 0;
  for (const entry of fs.readdirSync(trashDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    fs.rmSync(path.join(trashDir, entry.name), { recursive: true, force: true });
    count++;
  }
  return count;
}

function verifyFileHash(filePath: string, expectedHash?: string, algorithm: 'sha512' | 'sha1' = 'sha512'): string {
  const hash = crypto.createHash(algorithm);
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  const actual = hash.digest('hex');
  if (expectedHash && actual.toLowerCase() !== expectedHash.toLowerCase()) {
    throw new Error(`Kiểm tra mã băm (${algorithm}) thất bại! File tải về có thể bị hỏng hoặc giả mạo.`);
  }
  return actual;
}

function saveAddonDbRow(
  serverId: string,
  fileName: string,
  data: {
    addonId?: string;
    name?: string;
    source: AddonSource;
    projectId?: string | null;
    projectSlug?: string | null;
    versionId?: string | null;
    versionNumber?: string | null;
    iconUrl?: string | null;
    sha512?: string | null;
  }
): void {
  updateStore((store) => {
    const existing = store.addons.find((a) => a.serverId === serverId && a.fileName === fileName);
    if (existing) {
      if (data.addonId) existing.addonId = data.addonId;
      if (data.name) existing.name = data.name;
      existing.source = data.source;
      if (data.projectId !== undefined && data.projectId !== null) existing.projectId = data.projectId;
      if (data.projectSlug !== undefined && data.projectSlug !== null) existing.projectSlug = data.projectSlug;
      if (data.versionId !== undefined && data.versionId !== null) existing.versionId = data.versionId;
      if (data.versionNumber !== undefined && data.versionNumber !== null) existing.versionNumber = data.versionNumber;
      if (data.iconUrl !== undefined && data.iconUrl !== null) existing.iconUrl = data.iconUrl;
      if (data.sha512 !== undefined && data.sha512 !== null) existing.sha512 = data.sha512;
    } else {
      store.addons.push({
        serverId,
        fileName,
        addonId: data.addonId || null,
        name: data.name || null,
        source: data.source,
        projectId: data.projectId || null,
        projectSlug: data.projectSlug || null,
        versionId: data.versionId || null,
        versionNumber: data.versionNumber || null,
        iconUrl: data.iconUrl || null,
        displayOrder: 0,
        groupName: '',
        sha512: data.sha512 || null,
        installedAt: new Date().toISOString(),
      });
    }
  });
}

export async function listInstalledAddonsAsync(serverId: string): Promise<{
  kind: 'plugin' | 'mod';
  folderName: 'plugins' | 'mods';
  needsRestart: boolean;
  addons: InstalledAddon[];
  trash: TrashItem[];
}> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (!isRemoteServer(row)) {
    return listInstalledAddons(serverId);
  }

  const expected = getExpectedAddonKind(row.type);
  if (expected === 'none') {
    throw new Error('Server Vanilla không hỗ trợ plugin hoặc mod.');
  }
  const folderName = expected === 'plugin' ? 'plugins' : 'mods';
  const adapter = getFileAdapter(serverId);
  const store = readStore();
  const dbMap = new Map<string, (typeof store.addons)[number]>();
  for (const r of store.addons) {
    if (r.serverId === serverId) dbMap.set(r.fileName, r);
  }

  const entries = (await adapter.list(folderName).catch(() => [])).filter(
    (e) => !e.isDirectory && /\.(jar|jar\.disabled)$/i.test(e.name)
  );

  const addons: InstalledAddon[] = entries.map((e) => {
    const enabled = e.name.toLowerCase().endsWith('.jar');
    const baseKey = e.name.replace(/\.disabled$/i, '');
    const dbRow = dbMap.get(e.name) || dbMap.get(baseKey);
    const displayName = dbRow?.name || baseKey.replace(/\.jar$/i, '');
    return {
      fileName: e.name,
      enabled,
      sizeBytes: e.sizeBytes,
      modifiedAt: e.modifiedAt,
      source: (dbRow?.source as AddonSource) || 'upload',
      projectId: dbRow?.projectId || null,
      projectSlug: dbRow?.projectSlug || null,
      versionId: dbRow?.versionId || null,
      iconUrl: dbRow?.iconUrl || null,
      displayOrder: dbRow?.displayOrder || 0,
      groupName: dbRow?.groupName || '',
      meta: {
        kind: expected === 'plugin' ? 'plugin' : (row.type as 'fabric' | 'forge' | 'neoforge'),
        detectedLoaders: [],
        id: dbRow?.addonId || displayName.toLowerCase(),
        name: displayName,
        version: dbRow?.versionNumber || 'Không rõ',
        authors: [],
        description: '',
        dependencies: [],
        softDependencies: [],
        commands: [],
        permissions: [],
      },
      compatibility: { severity: 'ok', messages: ['Server từ xa'], missingDependencies: [] },
    };
  });

  addons.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
  return {
    kind: expected,
    folderName,
    needsRestart: restartRequiredServers.has(serverId),
    addons,
    trash: [],
  };
}

/** Tắt mod theo mod id (dùng cho nút "Tắt mod này" khi server crash vì mod). Trả về tên file đã tắt. */
export async function disableAddonByModId(serverId: string, modId: string): Promise<{ fileName: string; name: string }> {
  const wanted = modId.trim().toLowerCase();
  const { addons } = await listInstalledAddonsAsync(serverId);
  const hit = addons.find((a) => a.enabled && a.meta.id.toLowerCase() === wanted);
  if (!hit) throw new Error(`Không tìm thấy mod "${modId}" đang bật trong server này.`);
  await toggleAddonAsync(serverId, hit.fileName, false);
  return { fileName: hit.fileName, name: hit.meta.name };
}

export async function toggleAddonAsync(
  serverId: string,
  fileName: string,
  enable: boolean
): Promise<{ fileName: string; enabled: boolean; needsRestart: boolean }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (!isRemoteServer(row)) return toggleAddon(serverId, fileName, enable);

  const expected = getExpectedAddonKind(row.type);
  const folderName = expected === 'plugin' ? 'plugins' : 'mods';
  const adapter = getFileAdapter(serverId);
  const baseJar = path.basename(fileName).replace(/\.disabled$/i, '');
  const targetName = enable ? baseJar : `${baseJar}.disabled`;
  if (path.basename(fileName) !== targetName) {
    await adapter.rename(`${folderName}/${path.basename(fileName)}`, `${folderName}/${targetName}`);
    updateStore((st) => {
      const r = st.addons.find((a) => a.serverId === serverId && a.fileName === path.basename(fileName));
      if (r) r.fileName = targetName;
    });
  }
  return { fileName: targetName, enabled: enable, needsRestart: markNeedsRestartIfRunning(serverId) };
}

export async function deleteAddonAsync(
  serverId: string,
  fileName: string
): Promise<{ trashItem?: TrashItem; needsRestart: boolean }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (!isRemoteServer(row)) return deleteAddon(serverId, fileName);

  const expected = getExpectedAddonKind(row.type);
  const folderName = expected === 'plugin' ? 'plugins' : 'mods';
  const adapter = getFileAdapter(serverId);
  await adapter.delete(`${folderName}/${path.basename(fileName)}`);
  updateStore((st) => {
    st.addons = st.addons.filter((a) => !(a.serverId === serverId && a.fileName === path.basename(fileName)));
  });
  return { needsRestart: markNeedsRestartIfRunning(serverId) };
}

export async function installAddonToRemote(
  serverId: string,
  localJarPath: string,
  fileName: string,
  source: AddonSource,
  metaOverrides?: { name?: string; projectId?: string; projectSlug?: string; versionId?: string; versionNumber?: string; iconUrl?: string | null; sha512?: string | null }
): Promise<InstallResult> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const expected = getExpectedAddonKind(row.type);
  if (expected === 'none') throw new Error('Server Vanilla không hỗ trợ plugin hoặc mod.');
  const folderName = expected === 'plugin' ? 'plugins' : 'mods';
  const adapter = getFileAdapter(serverId);
  const meta = inspectJarFile(localJarPath);
  await adapter.mkdir(folderName).catch(() => {});
  await adapter.upload(localJarPath, `${folderName}/${path.basename(fileName)}`);

  saveAddonDbRow(serverId, path.basename(fileName), {
    addonId: meta.id,
    name: metaOverrides?.name || meta.name,
    source,
    projectId: metaOverrides?.projectId || null,
    projectSlug: metaOverrides?.projectSlug || null,
    versionId: metaOverrides?.versionId || null,
    versionNumber: metaOverrides?.versionNumber || meta.version,
    iconUrl: metaOverrides?.iconUrl || null,
    sha512: metaOverrides?.sha512 || null,
  });

  return {
    installed: [
      {
        fileName: path.basename(fileName),
        name: metaOverrides?.name || meta.name,
        version: metaOverrides?.versionNumber || meta.version,
        compatibility: { severity: 'ok', messages: ['Đã tải lên server từ xa.'], missingDependencies: [] },
      },
    ],
    conflicts: [],
    skipped: [],
    dependenciesInstalled: [],
    needsRestart: markNeedsRestartIfRunning(serverId),
  };
}

export function listInstalledAddons(serverId: string): {
  kind: 'plugin' | 'mod';
  folderName: 'plugins' | 'mods';
  needsRestart: boolean;
  addons: InstalledAddon[];
  trash: TrashItem[];
} {
  const { dir, kind, folderName, serverType, mcVersion } = getAddonDirInfo(serverId);
  const store = readStore();
  const dbMap = new Map<string, (typeof store.addons)[number]>();
  for (const r of store.addons) {
    if (r.serverId === serverId) dbMap.set(r.fileName, r);
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => {
    if (!e.isFile()) return false;
    const lower = e.name.toLowerCase();
    return lower.endsWith('.jar') || lower.endsWith('.jar.disabled');
  });

  const inspectedList = entries.map((e) => {
    const fullPath = path.join(dir, e.name);
    const stat = fs.statSync(fullPath);
    const enabled = e.name.toLowerCase().endsWith('.jar');
    const meta = inspectJarFile(fullPath);
    return { entry: e, fullPath, stat, enabled, meta };
  });

  const installedIds = new Set<string>();
  for (const item of inspectedList) {
    if (item.enabled) {
      installedIds.add(item.meta.id.toLowerCase());
      installedIds.add(item.meta.name.toLowerCase());
      for (const pid of item.meta.providedIds ?? []) installedIds.add(pid);
    }
  }

  const allServers = listServers().map((s) => ({ id: s.id, name: s.name, type: s.type }));

  const addons: InstalledAddon[] = inspectedList.map((item) => {
    const baseKey = item.entry.name.replace(/\.disabled$/i, '');
    const dbRow = dbMap.get(item.entry.name) || dbMap.get(baseKey);
    const compatibility = analyzeJarCompatibility(item.meta, serverType, mcVersion, installedIds, allServers);

    return {
      fileName: item.entry.name,
      enabled: item.enabled,
      sizeBytes: item.stat.size,
      modifiedAt: item.stat.mtime.toISOString(),
      source: (dbRow?.source as AddonSource) || 'upload',
      projectId: dbRow?.projectId || null,
      projectSlug: dbRow?.projectSlug || null,
      versionId: dbRow?.versionId || null,
      iconUrl: dbRow?.iconUrl || item.meta.iconDataUrl || null,
      displayOrder: dbRow?.displayOrder || 0,
      groupName: dbRow?.groupName || '',
      meta: item.meta,
      compatibility,
    };
  });

  addons.sort((a, b) => {
    if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
    return a.meta.name.localeCompare(b.meta.name);
  });

  const srv = getServer(serverId);
  const needsRestart =
    restartRequiredServers.has(serverId) && Boolean(srv && (srv.status === 'running' || srv.status === 'starting'));

  return {
    kind,
    folderName,
    needsRestart,
    addons,
    trash: listTrash(serverId),
  };
}

function getModrinthLoaders(serverType: ServerType): string[] {
  if (serverType === 'paper') return ['paper', 'purpur', 'spigot', 'bukkit'];
  if (serverType === 'purpur') return ['purpur', 'paper', 'spigot', 'bukkit'];
  return [serverType];
}

export async function searchAddons(
  serverId: string,
  params: {
    query?: string;
    source?: 'all' | 'modrinth' | 'hangar' | 'curseforge';
    category?: string;
    sort?: 'downloads' | 'updated' | 'relevance';
    limit?: number;
    offset?: number;
  }
): Promise<{ items: SearchResultItem[]; curseforgeEnabled: boolean }> {
  const { kind, serverType, mcVersion } = getAddonDirInfo(serverId);
  const query = (params.query || '').trim();
  const source = params.source || 'all';
  const sort = params.sort || 'downloads';
  const limit = Math.min(30, Math.max(5, params.limit || 15));
  const offset = Math.max(0, params.offset || 0);
  const cfKey = getCurseforgeKey();

  const results: SearchResultItem[] = [];

  // 1. Modrinth search
  if (source === 'all' || source === 'modrinth') {
    const loaders = getModrinthLoaders(serverType);
    const buildModrinthUrl = (includeVersion: boolean) => {
      const facets: string[][] = [
        [`project_type:${kind === 'plugin' ? 'plugin' : 'mod'}`],
        loaders.map((l) => `categories:${l}`),
      ];
      if (includeVersion && mcVersion) {
        facets.push([`versions:${mcVersion}`]);
      }
      if (params.category && params.category !== 'all') {
        facets.push([`categories:${params.category}`]);
      }
      const indexMap: Record<string, string> = {
        downloads: 'downloads',
        updated: 'updated',
        relevance: 'relevance',
      };
      const url = new URL('https://api.modrinth.com/v2/search');
      if (query) url.searchParams.set('query', query);
      url.searchParams.set('facets', JSON.stringify(facets));
      url.searchParams.set('index', indexMap[sort] || 'downloads');
      url.searchParams.set('limit', String(limit));
      url.searchParams.set('offset', String(offset));
      return url.toString();
    };

    try {
      type ModrinthHit = {
        project_id: string;
        slug: string;
        title: string;
        description: string;
        author: string;
        icon_url: string | null;
        downloads: number;
        date_modified: string;
        categories: string[];
      };
      let data = await fetchJson<{ hits: ModrinthHit[] }>(buildModrinthUrl(true));
      // For plugins on brand-new Paper builds (e.g. alpha/latest), fallback to loader-only match if exact MC version has 0 hits
      if ((!data.hits || data.hits.length === 0) && kind === 'plugin') {
        data = await fetchJson<{ hits: ModrinthHit[] }>(buildModrinthUrl(false));
      }

      for (const h of data.hits || []) {
        results.push({
          source: 'modrinth',
          projectId: h.project_id,
          slug: h.slug,
          title: h.title,
          description: h.description || '',
          author: h.author || 'Không rõ',
          iconUrl: h.icon_url || null,
          downloads: h.downloads || 0,
          updatedAt: h.date_modified || '',
          categories: h.categories || [],
          projectUrl: `https://modrinth.com/${kind}/${h.slug}`,
        });
      }
    } catch {
      // keep other providers working
    }
  }

  // 2. Hangar search (for Paper/Purpur plugins)
  if (kind === 'plugin' && (source === 'all' || source === 'hangar')) {
    const buildHangarUrl = (includeVersion: boolean) => {
      const url = new URL('https://hangar.papermc.io/api/v1/projects');
      if (query) url.searchParams.set('q', query);
      url.searchParams.set('platform', 'PAPER');
      if (includeVersion && mcVersion) url.searchParams.set('platformVersion', mcVersion);
      url.searchParams.set('sort', sort === 'updated' ? '-updated' : '-downloads');
      url.searchParams.set('limit', String(Math.min(15, limit)));
      url.searchParams.set('offset', String(offset));
      return url.toString();
    };

    try {
      type HangarProject = {
        name: string;
        namespace: { owner: string; slug: string };
        description: string;
        avatarUrl: string | null;
        stats: { downloads: number };
        lastUpdated: string;
        category: string;
      };
      let data = await fetchJson<{ result: HangarProject[] }>(buildHangarUrl(true));
      if (!data.result || data.result.length === 0) {
        data = await fetchJson<{ result: HangarProject[] }>(buildHangarUrl(false));
      }

      for (const p of data.result || []) {
        const pid = `${p.namespace.owner}/${p.namespace.slug}`;
        results.push({
          source: 'hangar',
          projectId: pid,
          slug: p.namespace.slug,
          title: p.name,
          description: p.description || '',
          author: p.namespace.owner,
          iconUrl: p.avatarUrl || null,
          downloads: p.stats?.downloads || 0,
          updatedAt: p.lastUpdated || '',
          categories: p.category ? [p.category] : [],
          projectUrl: `https://hangar.papermc.io/${pid}`,
        });
      }
    } catch {
      // ignore Hangar error if unavailable
    }
  }

  // 3. CurseForge search (optional when API key configured)
  if (cfKey && (source === 'all' || source === 'curseforge')) {
    const classId = kind === 'plugin' ? 5 : 6; // 5 = Bukkit Plugins, 6 = Mods
    const modLoaderMap: Record<string, number> = { forge: 1, fabric: 4, neoforge: 6 };
    const url = new URL('https://api.curseforge.com/v1/mods/search');
    url.searchParams.set('gameId', '432');
    url.searchParams.set('classId', String(classId));
    if (query) url.searchParams.set('searchFilter', query);
    if (mcVersion) url.searchParams.set('gameVersion', mcVersion);
    if (modLoaderMap[serverType]) url.searchParams.set('modLoaderType', String(modLoaderMap[serverType]));
    url.searchParams.set('pageSize', String(Math.min(15, limit)));

    try {
      const data = await fetchJson<{
        data: Array<{
          id: number;
          slug: string;
          name: string;
          summary: string;
          authors: Array<{ name: string }>;
          logo?: { thumbnailUrl?: string };
          downloadCount: number;
          dateModified: string;
          links?: { websiteUrl?: string };
        }>;
      }>(url.toString(), { 'x-api-key': cfKey });

      for (const m of data.data || []) {
        results.push({
          source: 'curseforge',
          projectId: String(m.id),
          slug: m.slug,
          title: m.name,
          description: m.summary || '',
          author: m.authors?.[0]?.name || 'Không rõ',
          iconUrl: m.logo?.thumbnailUrl || null,
          downloads: m.downloadCount || 0,
          updatedAt: m.dateModified || '',
          categories: [],
          projectUrl: m.links?.websiteUrl || `https://www.curseforge.com/minecraft/${kind === 'plugin' ? 'bukkit-plugins' : 'mc-mods'}/${m.slug}`,
        });
      }
    } catch {
      // ignore CF error
    }
  }

  // Sort combined list
  if (sort === 'downloads') {
    results.sort((a, b) => b.downloads - a.downloads);
  } else if (sort === 'updated') {
    results.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  return { items: results, curseforgeEnabled: Boolean(cfKey) };
}

export interface InstallResult {
  installed: Array<{
    fileName: string;
    name: string;
    version: string;
    compatibility: CompatibilityReport;
  }>;
  conflicts: Array<{
    incomingName: string;
    incomingFileName: string;
    existingFileName: string;
    addonId: string;
    tempPath?: string;
    compatibility: CompatibilityReport;
  }>;
  warnings?: Array<{
    incomingName: string;
    incomingFileName: string;
    addonId: string;
    tempPath: string;
    compatibility: CompatibilityReport;
  }>;
  rejected?: Array<{
    fileName: string;
    name: string;
    reason: string;
    compatibility: CompatibilityReport;
  }>;
  skipped: string[];
  dependenciesInstalled: string[];
  needsRestart: boolean;
}

export async function installFromProvider(
  serverId: string,
  opts: {
    source: 'modrinth' | 'hangar' | 'curseforge';
    projectId: string;
    versionId?: string;
    autoDeps?: boolean;
  },
  visitedProjects = new Set<string>()
): Promise<InstallResult> {
  const { dir, serverType, mcVersion } = getAddonDirInfo(serverId);
  const key = `${opts.source}:${opts.projectId}`;
  if (visitedProjects.has(key)) {
    return { installed: [], conflicts: [], skipped: [], dependenciesInstalled: [], needsRestart: false };
  }
  visitedProjects.add(key);

  const installed: InstallResult['installed'] = [];
  const dependenciesInstalled: string[] = [];

  if (opts.source === 'modrinth') {
    const project = await fetchJson<{
      id: string;
      slug: string;
      title: string;
      icon_url: string | null;
    }>(`https://api.modrinth.com/v2/project/${encodeURIComponent(opts.projectId)}`);

    const loaders = getModrinthLoaders(serverType);
    const vUrl = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(project.id)}/version`);
    vUrl.searchParams.set('loaders', JSON.stringify(loaders));
    vUrl.searchParams.set('game_versions', JSON.stringify([mcVersion]));

    let versions = await fetchJson<
      Array<{
        id: string;
        version_number: string;
        changelog: string;
        dependencies: Array<{ project_id?: string; dependency_type: string }>;
        files: Array<{
          url: string;
          filename: string;
          primary: boolean;
          hashes?: { sha512?: string; sha1?: string };
        }>;
      }>
    >(vUrl.toString());

    // Fallback: if exact MC version has no build, try matching loader only (common for Paper plugins on new MC builds)
    if (!versions || versions.length === 0) {
      const fallbackUrl = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(project.id)}/version`);
      fallbackUrl.searchParams.set('loaders', JSON.stringify(loaders));
      versions = await fetchJson(fallbackUrl.toString());
    }

    const chosen = opts.versionId ? versions.find((v) => v.id === opts.versionId) || versions[0] : versions[0];
    if (!chosen) {
      throw new Error(`Không tìm thấy bản tương thích của "${project.title}" cho ${serverType} ${mcVersion}.`);
    }

    const file = chosen.files.find((f) => f.primary) || chosen.files[0];
    if (!file) {
      throw new Error(`Phiên bản ${chosen.version_number} không có file tải về.`);
    }

    const remoteRow = getServerRow(serverId);
    if (remoteRow && isRemoteServer(remoteRow)) {
      const tmpDir = path.join(getDataDir(), 'remote_tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `${Date.now()}_${path.basename(file.filename)}`);
      await downloadFile(file.url, tmpFile);
      let sha512: string | null = null;
      try {
        if (file.hashes?.sha512) sha512 = verifyFileHash(tmpFile, file.hashes.sha512, 'sha512');
        else if (file.hashes?.sha1) verifyFileHash(tmpFile, file.hashes.sha1, 'sha1');
        return await installAddonToRemote(serverId, tmpFile, path.basename(file.filename), 'modrinth', {
          name: project.title,
          projectId: project.id,
          projectSlug: project.slug,
          versionId: chosen.id,
          versionNumber: chosen.version_number,
          iconUrl: project.icon_url,
          sha512,
        });
      } finally {
        fs.rmSync(tmpFile, { force: true });
      }
    }

    const destPath = safeResolve(dir, path.basename(file.filename));
    const tempDest = `${destPath}.tmp`;
    await downloadFile(file.url, tempDest);

    // Verify hash
    let sha512: string | null = null;
    try {
      if (file.hashes?.sha512) {
        sha512 = verifyFileHash(tempDest, file.hashes.sha512, 'sha512');
      } else if (file.hashes?.sha1) {
        verifyFileHash(tempDest, file.hashes.sha1, 'sha1');
      }
    } catch (err) {
      fs.rmSync(tempDest, { force: true });
      throw err;
    }

    // If same projectId already installed under another filename, move old jar to .trash
    const store = readStore();
    const prevRows = store.addons.filter((a) => a.serverId === serverId && a.projectId === project.id);
    for (const prev of prevRows) {
      if (prev.fileName !== path.basename(file.filename)) {
        const oldPath = path.join(dir, prev.fileName);
        if (fs.existsSync(oldPath)) {
          moveAddonToTrash(serverId, oldPath, 'updated');
        }
        updateStore((st) => {
          st.addons = st.addons.filter((a) => !(a.serverId === serverId && a.fileName === prev.fileName));
        });
      }
    }

    fs.renameSync(tempDest, destPath);
    const meta = inspectJarFile(destPath);
    saveAddonDbRow(serverId, path.basename(file.filename), {
      addonId: meta.id,
      name: project.title || meta.name,
      source: 'modrinth',
      projectId: project.id,
      projectSlug: project.slug,
      versionId: chosen.id,
      versionNumber: chosen.version_number,
      iconUrl: project.icon_url,
      sha512,
    });

    // Install required dependencies automatically if enabled
    if (opts.autoDeps !== false && Array.isArray(chosen.dependencies)) {
      for (const dep of chosen.dependencies) {
        if (dep.dependency_type === 'required' && dep.project_id) {
          try {
            const depRes = await installFromProvider(
              serverId,
              { source: 'modrinth', projectId: dep.project_id, autoDeps: true },
              visitedProjects
            );
            for (const d of depRes.installed) {
              dependenciesInstalled.push(d.name);
            }
          } catch {
            // non-fatal; compatibility report will still highlight missing dep
          }
        }
      }
    }

    const currentList = listInstalledAddons(serverId);
    const found = currentList.addons.find((a) => a.fileName === path.basename(file.filename));
    installed.push({
      fileName: path.basename(file.filename),
      name: project.title || meta.name,
      version: chosen.version_number,
      compatibility: found?.compatibility || { severity: 'ok', messages: ['Đã cài đặt.'], missingDependencies: [] },
    });
  } else if (opts.source === 'hangar') {
    const [owner, slug] = opts.projectId.split('/');
    const projectUrl = owner && slug
      ? `https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(owner)}/${encodeURIComponent(slug)}`
      : `https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(opts.projectId)}`;
    const project = await fetchJson<{
      name: string;
      namespace: { owner: string; slug: string };
      avatarUrl: string | null;
    }>(projectUrl);

    const versionsData = await fetchJson<{
      result: Array<{
        name: string;
        description: string;
        downloads: {
          PAPER?: {
            downloadUrl?: string;
            externalUrl?: string;
            fileInfo?: { name: string; sha256Hash?: string };
          };
        };
      }>;
    }>(
      `https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(project.namespace.owner)}/${encodeURIComponent(
        project.namespace.slug
      )}/versions?platform=PAPER&limit=10`
    );

    const chosen = opts.versionId
      ? versionsData.result.find((v) => v.name === opts.versionId) || versionsData.result[0]
      : versionsData.result[0];

    const paperDl = chosen?.downloads?.PAPER;
    const dlUrl = paperDl?.downloadUrl || paperDl?.externalUrl;
    if (!chosen || !dlUrl) {
      throw new Error(`Không tìm thấy file tải Paper trên Hangar cho "${project.name}".`);
    }

    const fileName = path.basename(paperDl?.fileInfo?.name || `${project.namespace.slug}-${chosen.name}.jar`);
    const destPath = safeResolve(dir, fileName);
    const tempDest = `${destPath}.tmp`;
    await downloadFile(dlUrl, tempDest);

    if (paperDl?.fileInfo?.sha256Hash) {
      const actualSha256 = crypto.createHash('sha256').update(fs.readFileSync(tempDest)).digest('hex');
      if (actualSha256.toLowerCase() !== paperDl.fileInfo.sha256Hash.toLowerCase()) {
        fs.rmSync(tempDest, { force: true });
        throw new Error('Kiểm tra mã băm SHA-256 từ Hangar thất bại!');
      }
    }

    fs.renameSync(tempDest, destPath);
    const meta = inspectJarFile(destPath);
    saveAddonDbRow(serverId, fileName, {
      addonId: meta.id,
      name: project.name || meta.name,
      source: 'hangar',
      projectId: `${project.namespace.owner}/${project.namespace.slug}`,
      projectSlug: project.namespace.slug,
      versionId: chosen.name,
      versionNumber: chosen.name,
      iconUrl: project.avatarUrl,
    });

    const currentList = listInstalledAddons(serverId);
    const found = currentList.addons.find((a) => a.fileName === fileName);
    installed.push({
      fileName,
      name: project.name || meta.name,
      version: chosen.name,
      compatibility: found?.compatibility || { severity: 'ok', messages: ['Đã cài đặt.'], missingDependencies: [] },
    });
  } else if (opts.source === 'curseforge') {
    const cfKey = getCurseforgeKey();
    if (!cfKey) throw new Error('Chưa nhập CurseForge API key trong Cài đặt Panel.');

    const filesRes = await fetchJson<{
      data: Array<{
        id: number;
        fileName: string;
        downloadUrl: string | null;
        displayName: string;
      }>;
    }>(
      `https://api.curseforge.com/v1/mods/${encodeURIComponent(opts.projectId)}/files?gameVersion=${encodeURIComponent(
        mcVersion
      )}&pageSize=10`,
      { 'x-api-key': cfKey }
    );

    const chosen = filesRes.data.find((f) => f.downloadUrl);
    if (!chosen || !chosen.downloadUrl) {
      throw new Error('Không tìm thấy file tải trực tiếp trên CurseForge (tác giả có thể đã tắt tải ngoài).');
    }

    const fileName = path.basename(chosen.fileName);
    const destPath = safeResolve(dir, fileName);
    await downloadFile(chosen.downloadUrl, destPath);
    const meta = inspectJarFile(destPath);
    saveAddonDbRow(serverId, fileName, {
      addonId: meta.id,
      name: meta.name,
      source: 'curseforge',
      projectId: opts.projectId,
      versionId: String(chosen.id),
      versionNumber: meta.version,
    });

    installed.push({
      fileName,
      name: meta.name,
      version: meta.version,
      compatibility: { severity: 'ok', messages: ['Đã cài đặt từ CurseForge.'], missingDependencies: [] },
    });
  }

  const needsRestart = markNeedsRestartIfRunning(serverId);
  return { installed, conflicts: [], skipped: [], dependenciesInstalled, needsRestart };
}

export async function installFromUrl(
  serverId: string,
  rawUrl: string,
  conflictStrategy: ConflictStrategy = 'replace'
): Promise<InstallResult> {
  const urlStr = rawUrl.trim();
  if (!/^https?:\/\//i.test(urlStr)) {
    throw new Error('Link không hợp lệ. Vui lòng dán URL bắt đầu bằng http:// hoặc https://');
  }

  // 1. Modrinth link
  const modrinthMatch = urlStr.match(/modrinth\.com\/(?:plugin|mod|modpack|datapack)\/([^/?#]+)/i);
  if (modrinthMatch) {
    return installFromProvider(serverId, { source: 'modrinth', projectId: modrinthMatch[1], autoDeps: true });
  }

  // 2. Hangar link
  const hangarMatch = urlStr.match(/hangar\.papermc\.io\/([^/?#]+)\/([^/?#]+)/i);
  if (hangarMatch) {
    return installFromProvider(serverId, {
      source: 'hangar',
      projectId: `${hangarMatch[1]}/${hangarMatch[2]}`,
      autoDeps: true,
    });
  }

  // 3. SpigotMC link -> Spiget download API
  const spigotMatch = urlStr.match(/spigotmc\.org\/resources\/(?:[^/.]+\.)?(\d+)/i);
  if (spigotMatch) {
    const resourceId = spigotMatch[1];
    const info = await fetchJson<{ name?: string }>(`https://api.spiget.org/v2/resources/${resourceId}`);
    const safeName = `${(info.name || `spigot-${resourceId}`).replace(/[^a-zA-Z0-9._-]/g, '_')}.jar`;
    const tempPath = path.join(getServerDir(serverId), `.dl_${Date.now()}_${safeName}`);
    await downloadFile(`https://api.spiget.org/v2/resources/${resourceId}/download`, tempPath);
    return installFromLocalFile(serverId, tempPath, safeName, conflictStrategy, 'spigot');
  }

  // 4. Direct .jar / .mrpack / .zip URL
  const parsedUrl = new URL(urlStr);
  let fileName = path.basename(parsedUrl.pathname) || `download-${Date.now()}.jar`;
  if (!/\.(jar|zip|mrpack)$/i.test(fileName)) {
    fileName = `${fileName}.jar`;
  }
  const tempPath = path.join(getServerDir(serverId), `.dl_${Date.now()}_${fileName}`);
  await downloadFile(urlStr, tempPath);
  return installFromLocalFile(serverId, tempPath, fileName, conflictStrategy, 'url');
}

const LARGE_JAR_THRESHOLD_BYTES = 50 * 1024 * 1024;

function assertValidJarArchive(filePath: string): number {
  const st = fs.statSync(filePath);
  if (st.size < 22) {
    throw new Error('File .jar rỗng hoặc bị hỏng, không thể cài đặt.');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    fs.readSync(fd, header, 0, 4, 0);
    const isZipMagic =
      header[0] === 0x50 &&
      header[1] === 0x4b &&
      ((header[2] === 0x03 && header[3] === 0x04) || (header[2] === 0x05 && header[3] === 0x06));
    if (!isZipMagic) {
      throw new Error('File .jar không đúng định dạng nén hợp lệ (có thể bị hỏng).');
    }
  } finally {
    fs.closeSync(fd);
  }
  if (st.size <= LARGE_JAR_THRESHOLD_BYTES) {
    try {
      const z = new (getAdmZip())(filePath);
      z.getEntries();
    } catch {
      throw new Error('File .jar bị hỏng (không thể đọc cấu trúc nén bên trong).');
    }
  }
  return st.size;
}

async function asyncMoveFile(src: string, dest: string): Promise<void> {
  try {
    await fs.promises.rename(src, dest);
  } catch {
    await fs.promises.copyFile(src, dest);
    await fs.promises.unlink(src).catch(() => {});
  }
}

export async function installFromLocalFile(
  serverId: string,
  tempPath: string,
  originalFileName: string,
  conflictStrategy: ConflictStrategy = 'ask',
  source: AddonSource = 'upload'
): Promise<InstallResult> {
  const { dir, serverType, mcVersion } = getAddonDirInfo(serverId);
  const lower = originalFileName.toLowerCase();

  try {
    // Case A: Modrinth .mrpack modpack
    if (lower.endsWith('.mrpack')) {
      return await installMrpack(serverId, tempPath);
    }

    // Case B: .zip (either CurseForge modpack with manifest.json, or zip of .jar files)
    if (lower.endsWith('.zip')) {
      return await installZipBundle(serverId, tempPath, conflictStrategy);
    }

    // Case C: Single .jar file
    if (!lower.endsWith('.jar')) {
      throw new Error('Chỉ hỗ trợ file .jar, .zip hoặc .mrpack.');
    }

    const fileSize = assertValidJarArchive(tempPath);
    const cleanFileName = path.basename(originalFileName).replace(/[\0<>:"/\\|?*]/g, '_');

    const meta: JarMetadata =
      fileSize > LARGE_JAR_THRESHOLD_BYTES
        ? {
            kind: getExpectedAddonKind(serverType) === 'plugin' ? 'plugin' : 'fabric',
            detectedLoaders: [getExpectedAddonKind(serverType) === 'plugin' ? 'plugin' : 'fabric'],
            id: cleanFileName.replace(/\.jar$/i, '').toLowerCase(),
            name: cleanFileName.replace(/\.jar$/i, ''),
            version: 'Không rõ',
            authors: [],
            description: '',
            dependencies: [],
            softDependencies: [],
            commands: [],
            permissions: [],
            environment: '*',
          }
        : inspectJarFile(tempPath);

    const current = listInstalledAddons(serverId);
    const installedIds = new Set<string>(
      current.addons
        .filter((a) => a.enabled)
        .flatMap((a) => [a.meta.id.toLowerCase(), ...(a.meta.providedIds ?? [])])
    );
    const allServers = listServers().map((s) => ({ id: s.id, name: s.name, type: s.type }));
    const compatibility = analyzeJarCompatibility(meta, serverType, mcVersion, installedIds, allServers);

    // Block wrong-kind jars (e.g. Fabric mod dropped into Paper server) and Fabric mods built for
    // another Minecraft version (server would crash at startup) — never install them
    if (compatibility.wrongKind || compatibility.wrongMinecraft) {
      fs.rmSync(tempPath, { force: true });
      return {
        installed: [],
        conflicts: [],
        warnings: [],
        rejected: [
          {
            fileName: cleanFileName,
            name: meta.name,
            reason: compatibility.messages.join(' '),
            compatibility,
          },
        ],
        skipped: [cleanFileName],
        dependenciesInstalled: [],
        needsRestart: false,
      };
    }

    // Ask user confirmation before installing client-only mods onto a server
    if (compatibility.clientOnly && conflictStrategy === 'ask') {
      return {
        installed: [],
        conflicts: [],
        warnings: [
          {
            incomingName: meta.name,
            incomingFileName: cleanFileName,
            addonId: meta.id,
            tempPath,
            compatibility,
          },
        ],
        rejected: [],
        skipped: [],
        dependenciesInstalled: [],
        needsRestart: false,
      };
    }

    // Check duplicate by ID or filename
    const existingDup = current.addons.find(
      (a) =>
        a.fileName.replace(/\.disabled$/i, '').toLowerCase() === cleanFileName.toLowerCase() ||
        (meta.kind !== 'unknown' && a.meta.id.toLowerCase() === meta.id.toLowerCase())
    );

    if (existingDup) {
      if (conflictStrategy === 'skip') {
        fs.rmSync(tempPath, { force: true });
        return {
          installed: [],
          conflicts: [],
          warnings: [],
          rejected: [],
          skipped: [cleanFileName],
          dependenciesInstalled: [],
          needsRestart: false,
        };
      }
      if (conflictStrategy === 'ask') {
        // Keep temp file so frontend can resolve with Replace / Keep / Skip
        return {
          installed: [],
          conflicts: [
            {
              incomingName: meta.name,
              incomingFileName: cleanFileName,
              existingFileName: existingDup.fileName,
              addonId: meta.id,
              tempPath,
              compatibility,
            },
          ],
          warnings: [],
          rejected: [],
          skipped: [],
          dependenciesInstalled: [],
          needsRestart: false,
        };
      }
      if (conflictStrategy === 'replace') {
        const oldPath = path.join(dir, existingDup.fileName);
        if (fs.existsSync(oldPath)) {
          moveAddonToTrash(serverId, oldPath, 'updated', existingDup.meta);
        }
        updateStore((st) => {
          st.addons = st.addons.filter((a) => !(a.serverId === serverId && a.fileName === existingDup.fileName));
        });
      }
    }

    let finalFileName = cleanFileName;
    if (existingDup && conflictStrategy === 'keep') {
      const ext = path.extname(cleanFileName);
      const base = path.basename(cleanFileName, ext);
      finalFileName = `${base}-${Date.now()}${ext}`;
    }

    const destPath = safeResolve(dir, finalFileName);
    await asyncMoveFile(tempPath, destPath);

    saveAddonDbRow(serverId, finalFileName, {
      addonId: meta.id,
      name: meta.name,
      source,
      versionNumber: meta.version,
    });

    const needsRestart = markNeedsRestartIfRunning(serverId);
    return {
      installed: [{ fileName: finalFileName, name: meta.name, version: meta.version, compatibility }],
      conflicts: [],
      warnings: [],
      rejected: [],
      skipped: [],
      dependenciesInstalled: [],
      needsRestart,
    };
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true });
    }
    throw err;
  }
}

async function installMrpack(serverId: string, mrpackPath: string): Promise<InstallResult> {
  const serverDir = getServerDir(serverId);
  const zip = new (getAdmZip())(mrpackPath);
  const indexEntry = zip.getEntry('modrinth.index.json');
  if (!indexEntry) {
    throw new Error('File .mrpack không hợp lệ (thiếu modrinth.index.json).');
  }

  const index = JSON.parse(indexEntry.getData().toString('utf8')) as {
    name?: string;
    files: Array<{
      path: string;
      hashes?: { sha512?: string; sha1?: string };
      env?: { server?: string; client?: string };
      downloads: string[];
    }>;
  };

  const installed: InstallResult['installed'] = [];
  const skipped: string[] = [];

  for (const file of index.files || []) {
    if (file.env?.server === 'unsupported') {
      skipped.push(file.path);
      continue;
    }
    if (!file.downloads || file.downloads.length === 0) continue;

    const destPath = assertSafeZipEntry(serverDir, file.path);
    const tempDest = `${destPath}.tmp`;
    await downloadFile(file.downloads[0], tempDest);

    if (file.hashes?.sha512) {
      verifyFileHash(tempDest, file.hashes.sha512, 'sha512');
    } else if (file.hashes?.sha1) {
      verifyFileHash(tempDest, file.hashes.sha1, 'sha1');
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.renameSync(tempDest, destPath);

    if (destPath.toLowerCase().endsWith('.jar')) {
      const meta = inspectJarFile(destPath);
      saveAddonDbRow(serverId, path.basename(destPath), {
        addonId: meta.id,
        name: meta.name,
        source: 'modrinth',
        versionNumber: meta.version,
      });
      installed.push({
        fileName: path.basename(destPath),
        name: meta.name,
        version: meta.version,
        compatibility: { severity: 'ok', messages: ['Cài từ Modrinth Modpack (.mrpack).'], missingDependencies: [] },
      });
    }
  }

  // Safely extract overrides/ and server-overrides/
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const norm = entry.entryName.replace(/\\/g, '/');
    let relTarget: string | null = null;
    if (norm.startsWith('overrides/')) relTarget = norm.slice('overrides/'.length);
    else if (norm.startsWith('server-overrides/')) relTarget = norm.slice('server-overrides/'.length);

    if (relTarget) {
      const targetPath = assertSafeZipEntry(serverDir, relTarget);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, entry.getData());
    }
  }

  fs.rmSync(mrpackPath, { force: true });
  const needsRestart = markNeedsRestartIfRunning(serverId);
  return { installed, conflicts: [], skipped, dependenciesInstalled: [], needsRestart };
}

async function installZipBundle(
  serverId: string,
  zipPath: string,
  conflictStrategy: ConflictStrategy
): Promise<InstallResult> {
  const serverDir = getServerDir(serverId);
  const zip = new (getAdmZip())(zipPath);

  const installed: InstallResult['installed'] = [];
  const conflicts: InstallResult['conflicts'] = [];
  const skipped: string[] = [];

  // Check if CurseForge modpack (has manifest.json with files array)
  const manifestEntry = zip.getEntry('manifest.json');
  if (manifestEntry) {
    try {
      const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as {
        overrides?: string;
        files?: Array<{ projectID: number; fileID: number }>;
      };
      if (Array.isArray(manifest.files)) {
        const cfKey = getCurseforgeKey();
        if (!cfKey) {
          throw new Error('Đây là CurseForge Modpack. Vui lòng nhập CurseForge API key trong Cài đặt Panel để tải mod.');
        }
        const { dir } = getAddonDirInfo(serverId);
        for (const f of manifest.files) {
          try {
            const fileInfo = await fetchJson<{ data?: { fileName: string; downloadUrl?: string } }>(
              `https://api.curseforge.com/v1/mods/${f.projectID}/files/${f.fileID}`,
              { 'x-api-key': cfKey }
            );
            if (fileInfo.data?.downloadUrl) {
              const dest = safeResolve(dir, path.basename(fileInfo.data.fileName));
              await downloadFile(fileInfo.data.downloadUrl, dest);
              const meta = inspectJarFile(dest);
              saveAddonDbRow(serverId, path.basename(dest), {
                addonId: meta.id,
                name: meta.name,
                source: 'curseforge',
                projectId: String(f.projectID),
                versionId: String(f.fileID),
                versionNumber: meta.version,
              });
              installed.push({
                fileName: path.basename(dest),
                name: meta.name,
                version: meta.version,
                compatibility: { severity: 'ok', messages: ['Cài từ CurseForge Modpack.'], missingDependencies: [] },
              });
            } else {
              skipped.push(`CF:${f.projectID}/${f.fileID}`);
            }
          } catch {
            skipped.push(`CF:${f.projectID}/${f.fileID}`);
          }
        }

        const overridePrefix = `${(manifest.overrides || 'overrides').replace(/\/+$/, '')}/`;
        for (const entry of zip.getEntries()) {
          if (entry.isDirectory) continue;
          const norm = entry.entryName.replace(/\\/g, '/');
          if (norm.startsWith(overridePrefix)) {
            const rel = norm.slice(overridePrefix.length);
            const targetPath = assertSafeZipEntry(serverDir, rel);
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, entry.getData());
          }
        }

        fs.rmSync(zipPath, { force: true });
        return {
          installed,
          conflicts,
          skipped,
          dependenciesInstalled: [],
          needsRestart: markNeedsRestartIfRunning(serverId),
        };
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('CurseForge API key')) throw err;
    }
  }

  // Otherwise extract all .jar files inside the zip safely
  const extractTempDir = path.join(serverDir, `.zip_tmp_${Date.now()}`);
  fs.mkdirSync(extractTempDir, { recursive: true });
  try {
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      // Validate path safety even inside zip
      assertSafeZipEntry(extractTempDir, entry.entryName);
      if (entry.entryName.toLowerCase().endsWith('.jar')) {
        const jarName = path.basename(entry.entryName);
        const tempJar = path.join(extractTempDir, jarName);
        fs.writeFileSync(tempJar, entry.getData());
        const res = await installFromLocalFile(
          serverId,
          tempJar,
          jarName,
          conflictStrategy === 'ask' ? 'replace' : conflictStrategy,
          'upload'
        );
        installed.push(...res.installed);
        conflicts.push(...res.conflicts);
        skipped.push(...res.skipped);
      }
    }
  } finally {
    fs.rmSync(extractTempDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }

  return {
    installed,
    conflicts,
    skipped,
    dependenciesInstalled: [],
    needsRestart: markNeedsRestartIfRunning(serverId),
  };
}

export function toggleAddon(serverId: string, fileName: string, enable: boolean): { fileName: string; enabled: boolean; needsRestart: boolean } {
  const { dir } = getAddonDirInfo(serverId);
  const currentPath = safeResolve(dir, path.basename(fileName));
  if (!fs.existsSync(currentPath)) {
    throw new Error(`Không tìm thấy file ${fileName}.`);
  }

  const baseJar = path.basename(fileName).replace(/\.disabled$/i, '');
  const targetName = enable ? baseJar : `${baseJar}.disabled`;
  const targetPath = safeResolve(dir, targetName);

  if (currentPath !== targetPath) {
    fs.renameSync(currentPath, targetPath);
    updateStore((st) => {
      const row = st.addons.find((a) => a.serverId === serverId && a.fileName === path.basename(fileName));
      if (row) row.fileName = targetName;
    });
  }

  return { fileName: targetName, enabled: enable, needsRestart: markNeedsRestartIfRunning(serverId) };
}

export function deleteAddon(serverId: string, fileName: string): { trashItem: TrashItem; needsRestart: boolean } {
  const { dir } = getAddonDirInfo(serverId);
  const fullPath = safeResolve(dir, path.basename(fileName));
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Không tìm thấy file ${fileName}.`);
  }
  const trashItem = moveAddonToTrash(serverId, fullPath, 'deleted');
  updateStore((st) => {
    st.addons = st.addons.filter((a) => !(a.serverId === serverId && a.fileName === path.basename(fileName)));
  });
  return { trashItem, needsRestart: markNeedsRestartIfRunning(serverId) };
}

export async function checkUpdates(serverId: string): Promise<UpdateInfo[]> {
  const { serverType, mcVersion } = getAddonDirInfo(serverId);
  const { addons } = listInstalledAddons(serverId);
  const loaders = getModrinthLoaders(serverType);
  const updates: UpdateInfo[] = [];

  for (const addon of addons) {
    if (!addon.projectId) continue;

    if (addon.source === 'modrinth') {
      try {
        const url = new URL(`https://api.modrinth.com/v2/project/${encodeURIComponent(addon.projectId)}/version`);
        url.searchParams.set('loaders', JSON.stringify(loaders));
        url.searchParams.set('game_versions', JSON.stringify([mcVersion]));
        const versions = await fetchJson<
          Array<{ id: string; version_number: string; changelog: string }>
        >(url.toString());

        const latest = versions[0];
        if (latest && latest.id !== addon.versionId && latest.version_number !== addon.meta.version) {
          updates.push({
            fileName: addon.fileName,
            currentVersion: addon.meta.version,
            latestVersion: latest.version_number,
            latestVersionId: latest.id,
            changelog: latest.changelog || 'Không có ghi chú thay đổi.',
            source: 'modrinth',
            projectId: addon.projectId,
          });
        }
      } catch {
        // ignore single check failure
      }
    } else if (addon.source === 'hangar') {
      try {
        const [owner, slug] = addon.projectId.split('/');
        const res = await fetchJson<{
          result: Array<{ name: string; description: string }>;
        }>(
          `https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(owner)}/${encodeURIComponent(
            slug
          )}/versions?platform=PAPER&limit=5`
        );
        const latest = res.result[0];
        if (latest && latest.name !== addon.versionId && latest.name !== addon.meta.version) {
          updates.push({
            fileName: addon.fileName,
            currentVersion: addon.meta.version,
            latestVersion: latest.name,
            latestVersionId: latest.name,
            changelog: latest.description || 'Không có ghi chú thay đổi.',
            source: 'hangar',
            projectId: addon.projectId,
          });
        }
      } catch {
        // ignore
      }
    }
  }

  return updates;
}

export async function updateAddon(serverId: string, fileName: string, targetVersionId?: string): Promise<InstallResult> {
  const { addons } = listInstalledAddons(serverId);
  const addon = addons.find((a) => a.fileName === fileName);
  if (!addon || !addon.projectId || (addon.source !== 'modrinth' && addon.source !== 'hangar')) {
    throw new Error('Không thể cập nhật tự động (không có thông tin nguồn Modrinth/Hangar).');
  }
  return installFromProvider(serverId, {
    source: addon.source,
    projectId: addon.projectId,
    versionId: targetVersionId,
    autoDeps: true,
  });
}

export function updateAddonLayout(
  serverId: string,
  items: Array<{ fileName: string; displayOrder: number; groupName: string }>
): void {
  updateStore((st) => {
    for (const item of items) {
      const fn = path.basename(item.fileName);
      const existing = st.addons.find((a) => a.serverId === serverId && a.fileName === fn);
      if (existing) {
        existing.displayOrder = item.displayOrder;
        existing.groupName = item.groupName || '';
      } else {
        st.addons.push({
          serverId,
          fileName: fn,
          addonId: null,
          name: null,
          source: 'upload',
          projectId: null,
          projectSlug: null,
          versionId: null,
          versionNumber: null,
          iconUrl: null,
          displayOrder: item.displayOrder,
          groupName: item.groupName || '',
          sha512: null,
          installedAt: new Date().toISOString(),
        });
      }
    }
  });
}

export function getPresets(kind: 'plugin' | 'mod'): AddonPreset[] {
  const store = readStore();
  const custom: AddonPreset[] = store.presets
    .filter((p) => p.kind === kind)
    .map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      kind: p.kind,
      builtIn: false,
      items: p.items,
    }));

  return [...BUILTIN_PRESETS.filter((p) => p.kind === kind), ...custom];
}

export function createCustomPreset(input: {
  name: string;
  description?: string;
  kind: 'plugin' | 'mod';
  items: AddonPresetItem[];
}): AddonPreset {
  if (!input.name.trim()) throw new Error('Tên gói không được để trống.');
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('Gói cài nhanh phải có ít nhất 1 plugin/mod.');
  }
  const id = `custom-${uuidv4().slice(0, 8)}`;
  updateStore((st) => {
    st.presets.unshift({
      id,
      name: input.name.trim(),
      description: input.description || '',
      kind: input.kind,
      items: input.items,
      createdAt: new Date().toISOString(),
    });
  });

  return {
    id,
    name: input.name.trim(),
    description: input.description || '',
    kind: input.kind,
    builtIn: false,
    items: input.items,
  };
}

export function deleteCustomPreset(presetId: string): void {
  if (presetId.startsWith('builtin-')) {
    throw new Error('Không thể xóa gói gợi ý mặc định.');
  }
  updateStore((st) => {
    st.presets = st.presets.filter((p) => p.id !== presetId);
  });
}

/**
 * Installs one or more OS file/directory paths directly (used by Electron drag & drop via webUtils.getPathForFile).
 * Copies each file to a temporary staging copy so the user's original files are never modified or deleted.
 */
export async function installFromOsPaths(
  serverId: string,
  osPaths: string[],
  conflictStrategy: ConflictStrategy = 'ask'
): Promise<InstallResult> {
  // Reject Windows .lnk shortcut files explicitly
  for (const p of osPaths) {
    if (p.toLowerCase().endsWith('.lnk')) {
      throw new Error('Không hỗ trợ kéo thả lối tắt (.lnk). Hãy kéo thả trực tiếp file hoặc thư mục gốc.');
    }
  }

  const collectSafeFiles = (exts: RegExp): string[] => {
    const collected: string[] = [];
    const visitedDirs = new Set<string>();
    const walk = (rawPath: string, depth: number) => {
      if (depth > 16) return;
      const lp = toWinLongPath(rawPath);
      if (isSymlinkOrJunction(rawPath)) return; // Never follow symlinks or NTFS junctions!
      let st: fs.Stats;
      try {
        st = fs.lstatSync(lp);
      } catch {
        return;
      }
      if (st.isSymbolicLink()) return;
      if (st.isDirectory()) {
        const key = lp.toLowerCase();
        if (visitedDirs.has(key)) return;
        visitedDirs.add(key);
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(lp, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (e.isSymbolicLink()) continue;
          walk(path.join(rawPath, e.name), depth + 1);
        }
      } else if (st.isFile() && exts.test(rawPath)) {
        collected.push(rawPath);
      }
    };
    for (const p of osPaths) walk(p, 0);
    return collected;
  };

  const row = getServerRow(serverId);
  if (row && isRemoteServer(row)) {
    const collected = collectSafeFiles(/\.jar$/i);
    if (collected.length === 0) throw new Error('Không tìm thấy file .jar hợp lệ (hoặc thư mục trống).');
    const combined: InstallResult = {
      installed: [],
      conflicts: [],
      warnings: [],
      rejected: [],
      skipped: [],
      dependenciesInstalled: [],
      needsRestart: false,
    };
    for (const srcPath of collected) {
      const res = await installAddonToRemote(serverId, toWinLongPath(srcPath), path.basename(srcPath), 'upload');
      combined.installed.push(...res.installed);
      if (res.needsRestart) combined.needsRestart = true;
    }
    return combined;
  }

  const collected = collectSafeFiles(/\.(jar|zip|mrpack)$/i);
  if (collected.length === 0) {
    throw new Error('Thư mục trống hoặc không tìm thấy file hợp lệ (.jar, .zip hoặc .mrpack).');
  }

  const combined: InstallResult = {
    installed: [],
    conflicts: [],
    warnings: [],
    rejected: [],
    skipped: [],
    dependenciesInstalled: [],
    needsRestart: false,
  };

  const serverDir = getServerDir(serverId);
  for (const srcPath of collected) {
    const fileName = path.basename(srcPath);
    const stagePath = path.join(serverDir, `.drop_${Date.now()}_${uuidv4().slice(0, 6)}_${fileName}`);
    try {
      await fs.promises.copyFile(toWinLongPath(srcPath), stagePath);
    } catch (err) {
      fs.rmSync(stagePath, { force: true });
      throw formatFsError(err, fileName);
    }
    const res = await installFromLocalFile(serverId, stagePath, fileName, conflictStrategy, 'upload');
    combined.installed.push(...res.installed);
    combined.conflicts.push(...res.conflicts);
    if (res.warnings) combined.warnings!.push(...res.warnings);
    if (res.rejected) combined.rejected!.push(...res.rejected);
    combined.skipped.push(...res.skipped);
    combined.dependenciesInstalled.push(...res.dependenciesInstalled);
    if (res.needsRestart) combined.needsRestart = true;
  }

  return combined;
}

export function exportAddonsJson(serverId: string) {
  const { kind, addons } = listInstalledAddons(serverId);
  const srv = getServer(serverId);
  return {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    serverName: srv?.name || serverId,
    serverType: srv?.type,
    mcVersion: srv?.mcVersion,
    kind,
    items: addons.map((a) => ({
      name: a.meta.name,
      addonId: a.meta.id,
      version: a.meta.version,
      enabled: a.enabled,
      source: a.source,
      projectId: a.projectId,
      projectSlug: a.projectSlug,
      groupName: a.groupName,
    })),
  };
}

export async function importAddonsJson(
  serverId: string,
  payload: { items: Array<{ name: string; source?: string; projectId?: string | null; groupName?: string }> }
): Promise<{ installed: string[]; failed: Array<{ name: string; error: string }> }> {
  const installed: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];

  for (const item of payload.items || []) {
    if (!item.projectId || (item.source !== 'modrinth' && item.source !== 'hangar' && item.source !== 'curseforge')) {
      failed.push({ name: item.name, error: 'Không có ID nguồn (file upload tay không thể tự tải lại).' });
      continue;
    }
    try {
      const res = await installFromProvider(serverId, {
        source: item.source,
        projectId: item.projectId,
        autoDeps: true,
      });
      for (const inst of res.installed) {
        installed.push(inst.name);
        if (item.groupName) {
          updateAddonLayout(serverId, [{ fileName: inst.fileName, displayOrder: 0, groupName: item.groupName }]);
        }
      }
    } catch (err) {
      failed.push({ name: item.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { installed, failed };
}

export function getAddonDetail(serverId: string, fileName: string) {
  const { dir, kind } = getAddonDirInfo(serverId);
  const fullPath = safeResolve(dir, path.basename(fileName));
  if (!fs.existsSync(fullPath)) {
    throw new Error('Không tìm thấy plugin/mod.');
  }

  const list = listInstalledAddons(serverId);
  const addon = list.addons.find((a) => a.fileName === path.basename(fileName));
  if (!addon) throw new Error('Không tìm thấy thông tin plugin/mod.');

  // Discover related config files
  const serverDir = getServerDir(serverId);
  const configFiles: Array<{ relativePath: string; name: string; sizeBytes: number; format: 'yaml' | 'toml' | 'json' | 'text' }> = [];

  const scanDir = (base: string, depth: number) => {
    if (depth > 3 || !fs.existsSync(base)) return;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      const full = path.join(base, entry.name);
      if (entry.isDirectory()) {
        scanDir(full, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (/\.(ya?ml|toml|json|properties|conf|cfg)$/i.test(lower)) {
          const format = /\.ya?ml$/i.test(lower)
            ? 'yaml'
            : /\.toml$/i.test(lower)
            ? 'toml'
            : /\.json$/i.test(lower)
            ? 'json'
            : 'text';
          configFiles.push({
            relativePath: path.relative(serverDir, full).replace(/\\/g, '/'),
            name: entry.name,
            sizeBytes: fs.statSync(full).size,
            format,
          });
        }
      }
    }
  };

  if (kind === 'plugin') {
    // Look for plugins/<PluginName> folder (case-insensitive match)
    const targetNames = new Set([
      addon.meta.name.toLowerCase(),
      addon.meta.id.toLowerCase(),
      addon.meta.name.replace(/x$/i, '').toLowerCase(), // e.g. EssentialsX -> Essentials
    ]);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && targetNames.has(entry.name.toLowerCase())) {
        scanDir(path.join(dir, entry.name), 0);
      }
    }
  } else {
    // Look in config/ for files/folders matching mod id
    const configRoot = path.join(serverDir, 'config');
    if (fs.existsSync(configRoot)) {
      const needle = addon.meta.id.toLowerCase();
      for (const entry of fs.readdirSync(configRoot, { withFileTypes: true })) {
        if (entry.name.toLowerCase().includes(needle)) {
          const full = path.join(configRoot, entry.name);
          if (entry.isDirectory()) {
            scanDir(full, 0);
          } else if (entry.isFile()) {
            const lower = entry.name.toLowerCase();
            const format = /\.ya?ml$/i.test(lower)
              ? 'yaml'
              : /\.toml$/i.test(lower)
              ? 'toml'
              : /\.json$/i.test(lower)
              ? 'json'
              : 'text';
            configFiles.push({
              relativePath: path.relative(serverDir, full).replace(/\\/g, '/'),
              name: entry.name,
              sizeBytes: fs.statSync(full).size,
              format,
            });
          }
        }
      }
    }
  }

  return { addon, configFiles };
}

export function validateConfigSyntax(filePath: string, content: string): { valid: boolean; error?: string } {
  const lower = filePath.toLowerCase();
  try {
    if (lower.endsWith('.yml') || lower.endsWith('.yaml')) {
      getYaml().load(content);
    } else if (lower.endsWith('.toml')) {
      getToml().parse(content);
    } else if (lower.endsWith('.json')) {
      JSON.parse(content);
    }
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function readAddonConfigFile(serverId: string, relativePath: string): { content: string; relativePath: string } {
  const serverDir = getServerDir(serverId);
  const fullPath = safeResolve(serverDir, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error('Không tìm thấy file config.');
  }
  return { content: fs.readFileSync(fullPath, 'utf8'), relativePath };
}

export function saveAddonConfigFile(
  serverId: string,
  relativePath: string,
  content: string,
  createBackup = false
): { ok: boolean; backupPath?: string } {
  const serverDir = getServerDir(serverId);
  const fullPath = safeResolve(serverDir, relativePath);

  const check = validateConfigSyntax(fullPath, content);
  if (!check.valid) {
    throw new Error(`Lỗi cú pháp file cấu hình: ${check.error}`);
  }

  let backupPath: string | undefined;
  if (createBackup && fs.existsSync(fullPath)) {
    const bakName = `${path.basename(fullPath)}.bak.${Date.now()}`;
    const bakFull = path.join(path.dirname(fullPath), bakName);
    fs.copyFileSync(fullPath, bakFull);
    backupPath = path.relative(serverDir, bakFull).replace(/\\/g, '/');
  }

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return { ok: true, backupPath };
}
