import fs from 'node:fs';
import path from 'node:path';
import type AdmZip from 'adm-zip';
import { getAdmZip } from '../utils/lazy-modules.js';
import { getServer, getServerDir, getServerRow, restartServer } from './server-manager.js';
import { assertSafeZipEntry, formatFsError, isSymlinkOrJunction, safeResolve, toWinLongPath } from '../utils/path-guard.js';
import { readPropertiesFile, updatePropertiesFile } from '../utils/properties.js';

export interface WorldInfo {
  name: string;
  active: boolean;
  sizeBytes: number;
  lastModified: string;
  hasNether: boolean;
  hasEnd: boolean;
}

function getDirStats(dirPath: string): { sizeBytes: number; mtimeMs: number } {
  let sizeBytes = 0;
  let mtimeMs = 0;
  if (!fs.existsSync(dirPath)) return { sizeBytes, mtimeMs };

  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) {
          walk(full);
        } else if (e.isFile()) {
          const st = fs.statSync(full);
          sizeBytes += st.size;
          if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs;
        }
      } catch {
        // ignore locked files (e.g. session.lock)
      }
    }
  };
  walk(dirPath);
  if (mtimeMs === 0) {
    try {
      mtimeMs = fs.statSync(dirPath).mtimeMs;
    } catch {
      mtimeMs = Date.now();
    }
  }
  return { sizeBytes, mtimeMs };
}

export function getActiveWorldName(serverId: string): string {
  const propsPath = path.join(getServerDir(serverId), 'server.properties');
  const props = readPropertiesFile(propsPath);
  return props['level-name'] || 'world';
}

function sanitizeWorldName(name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!clean) throw new Error('Tên world không hợp lệ (chỉ dùng chữ, số, dấu gạch dưới hoặc gạch ngang).');
  if (clean.endsWith('_nether') || clean.endsWith('_the_end')) {
    throw new Error('Tên world không được kết thúc bằng "_nether" hoặc "_the_end".');
  }
  return clean;
}

export function listWorlds(serverId: string): { activeWorld: string; worlds: WorldInfo[] } {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const serverDir = getServerDir(serverId);
  const activeWorld = getActiveWorldName(serverId);

  const worlds: WorldInfo[] = [];
  if (!fs.existsSync(serverDir)) return { activeWorld, worlds };

  const entries = fs.readdirSync(serverDir, { withFileTypes: true });
  const skipDirs = new Set(['plugins', 'mods', 'config', 'logs', 'libraries', 'versions', 'cache', '.trash', 'crash-reports', 'bundler']);

  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (skipDirs.has(e.name) || e.name.startsWith('.')) continue;
    if (e.name.endsWith('_nether') || e.name.endsWith('_the_end')) continue;

    const full = path.join(serverDir, e.name);
    const hasLevelDat = fs.existsSync(path.join(full, 'level.dat'));
    // Include if it has level.dat OR is the active world name
    if (!hasLevelDat && e.name !== activeWorld) continue;

    const mainStats = getDirStats(full);
    const netherDir = path.join(serverDir, `${e.name}_nether`);
    const endDir = path.join(serverDir, `${e.name}_the_end`);
    const dimNether = path.join(full, 'DIM-1');
    const dimEnd = path.join(full, 'DIM1');

    const netherStats = fs.existsSync(netherDir) ? getDirStats(netherDir) : { sizeBytes: 0, mtimeMs: 0 };
    const endStats = fs.existsSync(endDir) ? getDirStats(endDir) : { sizeBytes: 0, mtimeMs: 0 };

    const totalSize = mainStats.sizeBytes + netherStats.sizeBytes + endStats.sizeBytes;
    const latestMtime = Math.max(mainStats.mtimeMs, netherStats.mtimeMs, endStats.mtimeMs);

    worlds.push({
      name: e.name,
      active: e.name === activeWorld,
      sizeBytes: totalSize,
      lastModified: new Date(latestMtime || Date.now()).toISOString(),
      hasNether: fs.existsSync(netherDir) || fs.existsSync(dimNether),
      hasEnd: fs.existsSync(endDir) || fs.existsSync(dimEnd),
    });
  }

  worlds.sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name) : a.active ? -1 : 1));
  return { activeWorld, worlds };
}

export interface CreateWorldInput {
  name: string;
  seed?: string;
  levelType?: 'default' | 'flat' | 'amplified' | 'large_biomes';
  generateStructures?: boolean;
  switchImmediately?: boolean;
}

const LEVEL_TYPE_MAP: Record<string, string> = {
  default: 'minecraft:normal',
  flat: 'minecraft:flat',
  amplified: 'minecraft:amplified',
  large_biomes: 'minecraft:large_biomes',
};

export async function createWorld(serverId: string, input: CreateWorldInput): Promise<{ worldName: string; restarted: boolean }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const worldName = sanitizeWorldName(input.name);
  const serverDir = getServerDir(serverId);
  const worldDir = safeResolve(serverDir, worldName);

  if (fs.existsSync(worldDir) && fs.existsSync(path.join(worldDir, 'level.dat'))) {
    throw new Error(`World "${worldName}" đã tồn tại.`);
  }
  fs.mkdirSync(worldDir, { recursive: true });

  const propsPath = path.join(serverDir, 'server.properties');
  const updates: Record<string, string> = {
    'level-seed': (input.seed || '').trim(),
    'level-type': LEVEL_TYPE_MAP[input.levelType || 'default'] || 'minecraft:normal',
    'generate-structures': input.generateStructures === false ? 'false' : 'true',
  };

  let restarted = false;
  if (input.switchImmediately !== false) {
    updates['level-name'] = worldName;
    updatePropertiesFile(propsPath, updates);
    const srv = getServer(serverId);
    if (srv && (srv.status === 'running' || srv.status === 'starting')) {
      await restartServer(serverId);
      restarted = true;
    }
  } else {
    updatePropertiesFile(propsPath, updates);
  }

  return { worldName, restarted };
}

export async function switchActiveWorld(serverId: string, worldName: string): Promise<{ activeWorld: string; restarted: boolean }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const clean = sanitizeWorldName(worldName);
  const serverDir = getServerDir(serverId);
  const worldDir = safeResolve(serverDir, clean);
  if (!fs.existsSync(worldDir)) {
    throw new Error(`Không tìm thấy thư mục world "${clean}".`);
  }

  const propsPath = path.join(serverDir, 'server.properties');
  updatePropertiesFile(propsPath, { 'level-name': clean });

  let restarted = false;
  const srv = getServer(serverId);
  if (srv && (srv.status === 'running' || srv.status === 'starting')) {
    await restartServer(serverId);
    restarted = true;
  }

  return { activeWorld: clean, restarted };
}

/**
 * Extracts an uploaded world .zip, automatically locating the folder containing level.dat.
 */
export function importWorldFromZip(
  serverId: string,
  zipPath: string,
  desiredName?: string,
  deleteSourceAfter = true
): { worldName: string } {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const serverDir = getServerDir(serverId);

  try {
    const zip = new (getAdmZip())(zipPath);
    const entries = zip.getEntries();

    // Locate level.dat inside zip (at root or nested inside a subfolder)
    let levelDatEntry: AdmZip.IZipEntry | null = null;
    for (const e of entries) {
      if (e.isDirectory) continue;
      const norm = e.entryName.replace(/\\/g, '/');
      if (norm === 'level.dat' || norm.endsWith('/level.dat')) {
        if (!levelDatEntry || norm.split('/').length < levelDatEntry.entryName.replace(/\\/g, '/').split('/').length) {
          levelDatEntry = e;
        }
      }
    }

    if (!levelDatEntry) {
      throw new Error('File .zip không phải world Minecraft hợp lệ (không tìm thấy file level.dat bên trong).');
    }

    const normLevelDat = levelDatEntry.entryName.replace(/\\/g, '/');
    const prefix = normLevelDat === 'level.dat' ? '' : normLevelDat.slice(0, normLevelDat.length - 'level.dat'.length);

    let inferredName = desiredName?.trim();
    if (!inferredName) {
      if (prefix) {
        const parts = prefix.replace(/\/+$/, '').split('/');
        inferredName = parts[parts.length - 1];
      } else {
        inferredName = path.basename(zipPath, '.zip').replace(/^[a-f0-9-]+_/i, '');
      }
    }
    const worldName = sanitizeWorldName(inferredName || `world_${Date.now()}`);
    const targetDir = safeResolve(serverDir, worldName);

    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    fs.mkdirSync(targetDir, { recursive: true });

    for (const e of entries) {
      if (e.isDirectory) continue;
      const norm = e.entryName.replace(/\\/g, '/');
      if (prefix && !norm.startsWith(prefix)) continue;
      const rel = prefix ? norm.slice(prefix.length) : norm;
      if (!rel) continue;
      const outPath = assertSafeZipEntry(targetDir, rel);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, e.getData());
    }

    return { worldName };
  } finally {
    if (deleteSourceAfter && fs.existsSync(zipPath)) {
      fs.rmSync(zipPath, { force: true });
    }
  }
}

export async function importWorldFromPath(serverId: string, sourcePath: string): Promise<{ worldName: string }> {
  if (!sourcePath) throw new Error('Không có đường dẫn world.');
  if (sourcePath.toLowerCase().endsWith('.lnk')) {
    throw new Error('Không hỗ trợ kéo thả lối tắt (.lnk). Hãy kéo thả trực tiếp thư mục world hoặc file .zip.');
  }
  const lp = toWinLongPath(sourcePath);
  if (!fs.existsSync(lp)) throw new Error('Không tìm thấy file hoặc thư mục world.');
  if (isSymlinkOrJunction(sourcePath)) {
    throw new Error('Không hỗ trợ nhập thư mục dạng symlink/junction.');
  }
  const st = fs.lstatSync(lp);
  if (st.isFile()) {
    if (!sourcePath.toLowerCase().endsWith('.zip')) {
      throw new Error('Chỉ chấp nhận thư mục world (có level.dat) hoặc file nén .zip.');
    }
    return importWorldFromZip(serverId, sourcePath, undefined, false);
  }
  if (!st.isDirectory()) {
    throw new Error('Chỉ chấp nhận thư mục world hoặc file nén .zip.');
  }

  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const serverDir = getServerDir(serverId);

  // If this looks like a full Minecraft server folder (has server.properties), warn user to import as a server instead
  if (fs.existsSync(path.join(lp, 'server.properties')) && !fs.existsSync(path.join(lp, 'level.dat'))) {
    throw new Error(
      'Đây là thư mục server hoàn chỉnh (có server.properties), không phải thư mục world. Hãy thả vào trang Danh sách server để nhập server, hoặc kéo riêng thư mục world bên trong.'
    );
  }

  // Locate level.dat at root or 1 level deep
  let worldRoot = lp;
  let inferredName = path.basename(sourcePath);
  if (!fs.existsSync(path.join(lp, 'level.dat'))) {
    let foundSub: string | null = null;
    for (const e of fs.readdirSync(lp, { withFileTypes: true })) {
      if (e.isDirectory() && !e.isSymbolicLink() && fs.existsSync(path.join(lp, e.name, 'level.dat'))) {
        foundSub = path.join(lp, e.name);
        inferredName = e.name;
        break;
      }
    }
    if (!foundSub) {
      throw new Error('Thư mục không phải world Minecraft hợp lệ (không tìm thấy file level.dat bên trong).');
    }
    worldRoot = foundSub;
  }

  const worldName = sanitizeWorldName(inferredName || `world_${Date.now()}`);
  const targetDir = safeResolve(serverDir, worldName);
  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  fs.mkdirSync(targetDir, { recursive: true });

  const copySafe = async (src: string, dst: string, depth: number) => {
    if (depth > 16) return;
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === 'session.lock') continue;
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        await copySafe(s, d, depth + 1);
      } else if (e.isFile()) {
        try {
          await fs.promises.copyFile(s, d);
        } catch (err) {
          throw formatFsError(err, e.name);
        }
      }
    }
  };
  await copySafe(worldRoot, targetDir, 0);
  return { worldName };
}

export function createWorldDownloadZip(serverId: string, worldName: string): Buffer {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const clean = sanitizeWorldName(worldName);
  const serverDir = getServerDir(serverId);
  const worldDir = safeResolve(serverDir, clean);
  if (!fs.existsSync(worldDir)) {
    throw new Error(`Không tìm thấy world "${clean}".`);
  }

  const zip = new (getAdmZip())();
  const addDirSafely = (diskDir: string, zipPrefix: string) => {
    if (!fs.existsSync(diskDir)) return;
    const walk = (curr: string) => {
      for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
        if (entry.name === 'session.lock') continue;
        const full = path.join(curr, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const relDir = path.relative(diskDir, curr).replace(/\\/g, '/');
          const zipFolder = relDir ? `${zipPrefix}/${relDir}` : zipPrefix;
          try {
            zip.addLocalFile(full, zipFolder);
          } catch {
            // ignore transiently locked file
          }
        }
      }
    };
    walk(diskDir);
  };

  addDirSafely(worldDir, clean);
  addDirSafely(path.join(serverDir, `${clean}_nether`), `${clean}_nether`);
  addDirSafely(path.join(serverDir, `${clean}_the_end`), `${clean}_the_end`);

  return zip.toBuffer();
}

function assertServerStoppedForDestructiveWorldOp(serverId: string, worldName: string): void {
  const active = getActiveWorldName(serverId);
  const srv = getServer(serverId);
  if (active === worldName && srv && (srv.status === 'running' || srv.status === 'starting')) {
    throw new Error('World này đang được server sử dụng. Hãy dừng (Stop) server trước khi xóa hoặc reset.');
  }
}

export function deleteWorld(serverId: string, worldName: string, resetOnly = false): void {
  const clean = sanitizeWorldName(worldName);
  assertServerStoppedForDestructiveWorldOp(serverId, clean);
  const serverDir = getServerDir(serverId);

  for (const dirName of [clean, `${clean}_nether`, `${clean}_the_end`]) {
    const full = safeResolve(serverDir, dirName);
    if (fs.existsSync(full)) {
      fs.rmSync(full, { recursive: true, force: true });
    }
  }

  if (resetOnly) {
    fs.mkdirSync(safeResolve(serverDir, clean), { recursive: true });
  }
}

export function deleteDimension(serverId: string, worldName: string, dimension: 'nether' | 'end'): void {
  const clean = sanitizeWorldName(worldName);
  assertServerStoppedForDestructiveWorldOp(serverId, clean);
  const serverDir = getServerDir(serverId);

  if (dimension === 'nether') {
    const paperNether = safeResolve(serverDir, `${clean}_nether`);
    const vanillaNether = safeResolve(serverDir, clean, 'DIM-1');
    if (fs.existsSync(paperNether)) fs.rmSync(paperNether, { recursive: true, force: true });
    if (fs.existsSync(vanillaNether)) fs.rmSync(vanillaNether, { recursive: true, force: true });
  } else {
    const paperEnd = safeResolve(serverDir, `${clean}_the_end`);
    const vanillaEnd = safeResolve(serverDir, clean, 'DIM1');
    if (fs.existsSync(paperEnd)) fs.rmSync(paperEnd, { recursive: true, force: true });
    if (fs.existsSync(vanillaEnd)) fs.rmSync(vanillaEnd, { recursive: true, force: true });
  }
}
