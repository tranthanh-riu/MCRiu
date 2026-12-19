import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { getAdmZip } from '../utils/lazy-modules.js';
import { v4 as uuidv4 } from 'uuid';
import { ensureDataDirs, getServersDir } from '../config.js';
import { readStore, updateStore, type StoredServer } from '../db/store.js';
import { readPropertiesFile } from '../utils/properties.js';
import { assertSafeZipEntry } from '../utils/path-guard.js';
import { inspectJarFile } from './jar-inspector.js';
import { findBestJavaForVersion, type JavaMatchResult } from './java-service.js';
import { hasCustomGcOrAikarFlags } from './jvm-flags.js';
import { getServer, type ServerSummary } from './server-manager.js';
import type { ServerType } from './version-service.js';

export interface ScannedServerInfo {
  sourcePath: string;
  isZip: boolean;
  name: string;
  type: ServerType;
  mcVersion: string;
  jarFile: string;
  candidateJars: string[];
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string;
  port: number;
  portConflictWith: string | null;
  suggestedFreePort: number;
  levelName: string;
  maxPlayers: number;
  eulaAccepted: boolean;
  pluginsCount: number;
  modsCount: number;
  worlds: string[];
  javaCheck: JavaMatchResult | null;
}

export interface ImportServerOptions {
  sourcePath: string;
  mode: 'in-place' | 'copy';
  name: string;
  type: ServerType;
  mcVersion: string;
  jarFile: string;
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string;
  port: number;
  javaPath?: string | null;
}

function isForbiddenSystemDir(targetDir: string): boolean {
  const resolved = path.resolve(targetDir);
  const parsed = path.parse(resolved);
  // Drive root like C:\ or /
  if (resolved === parsed.root) return true;

  const lower = resolved.toLowerCase().replace(/\\+$/, '');
  if (process.platform === 'win32') {
    const winForbidden = [
      'c:\\windows',
      'c:\\program files',
      'c:\\program files (x86)',
      'c:\\programdata',
      'c:\\users',
      'c:\\system volume information',
    ];
    for (const f of winForbidden) {
      if (lower === f || (f === 'c:\\windows' && lower.startsWith(`${f}\\`))) return true;
    }
  } else {
    const unixForbidden = ['/usr', '/etc', '/var', '/bin', '/sbin', '/lib', '/boot', '/dev', '/proc', '/sys', '/system', '/library', '/applications'];
    for (const f of unixForbidden) {
      if (lower === f) return true;
    }
  }
  return false;
}

function isPortListening(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

function isSessionLockBusy(serverDir: string, levelName: string): boolean {
  const lockPath = path.join(serverDir, levelName || 'world', 'session.lock');
  if (!fs.existsSync(lockPath)) return false;
  try {
    // On Windows, Minecraft holds an exclusive lock on session.lock; trying to open for r+ throws EBUSY/EPERM/EACCES
    const fd = fs.openSync(lockPath, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
  }
}

export async function assertNotRunningExternally(serverDir: string, port: number, levelName: string): Promise<void> {
  const [portBusy, lockBusy] = await Promise.all([
    isPortListening(port),
    Promise.resolve(isSessionLockBusy(serverDir, levelName)),
  ]);
  if (portBusy || lockBusy) {
    throw new Error('Hãy tắt server đang chạy trước khi thêm vào app.');
  }
}

function findNextFreePort(preferred: number): { conflictWith: string | null; suggested: number } {
  const store = readStore();
  const used = new Map<number, string>();
  for (const s of store.servers) {
    used.set(s.port, s.name);
  }
  const conflictWith = used.get(preferred) || null;
  let candidate = preferred;
  while (used.has(candidate) && candidate < 65535) {
    candidate++;
  }
  return { conflictWith, suggested: candidate };
}

/**
 * Reads Data.Version.Name from a gzip-compressed Minecraft level.dat (NBT) buffer.
 */
function readMcVersionFromLevelDat(levelDatPath: string): string | null {
  if (!fs.existsSync(levelDatPath)) return null;
  try {
    const raw = fs.readFileSync(levelDatPath);
    const buf = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
    // Fast binary NBT scan for TAG_Compound "Version" followed shortly by TAG_String "Name"
    const versionKey = Buffer.from([0x0a, 0x00, 0x07, ...Buffer.from('Version', 'utf8')]);
    const vIdx = buf.indexOf(versionKey);
    if (vIdx === -1) return null;
    const searchSlice = buf.subarray(vIdx, Math.min(buf.length, vIdx + 512));
    const nameKey = Buffer.from([0x08, 0x00, 0x04, ...Buffer.from('Name', 'utf8')]);
    const nIdx = searchSlice.indexOf(nameKey);
    if (nIdx === -1) return null;
    const lenOffset = nIdx + nameKey.length;
    if (lenOffset + 2 > searchSlice.length) return null;
    const strLen = searchSlice.readUInt16BE(lenOffset);
    if (strLen <= 0 || strLen > 64 || lenOffset + 2 + strLen > searchSlice.length) return null;
    return searchSlice.subarray(lenOffset + 2, lenOffset + 2 + strLen).toString('utf8');
  } catch {
    return null;
  }
}

function readVersionJsonFromJar(jarPath: string): string | null {
  try {
    const zip = new (getAdmZip())(jarPath);
    const entry = zip.getEntry('version.json');
    if (!entry) return null;
    const parsed = JSON.parse(entry.getData().toString('utf8')) as { id?: string; name?: string };
    return parsed.id || parsed.name || null;
  } catch {
    return null;
  }
}

function jarHasEntryMatching(jarPath: string, needle: string): boolean {
  try {
    const zip = new (getAdmZip())(jarPath);
    return zip.getEntries().some((e) => e.entryName.toLowerCase().includes(needle.toLowerCase()));
  } catch {
    return false;
  }
}

function parseScriptForLaunch(serverDir: string): {
  jarFromScript: string | null;
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string;
} {
  let jarFromScript: string | null = null;
  let minRamMb = 1024;
  let maxRamMb = 2048;
  const extraFlags: string[] = [];

  const toMb = (val: number, unit: string) => (unit.toUpperCase() === 'G' ? val * 1024 : val);

  const scriptFiles = ['start.bat', 'run.bat', 'start.sh', 'run.sh', 'user_jvm_args.txt'];
  for (const fn of scriptFiles) {
    const full = path.join(serverDir, fn);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, 'utf8');

    const xmsMatch = content.match(/-Xms(\d+)\s*([MGmg])/);
    if (xmsMatch) minRamMb = toMb(Number(xmsMatch[1]), xmsMatch[2]);

    const xmxMatch = content.match(/-Xmx(\d+)\s*([MGmg])/);
    if (xmxMatch) maxRamMb = toMb(Number(xmxMatch[1]), xmxMatch[2]);

    if (!jarFromScript) {
      const jarMatch = content.match(/-jar\s+(?:"([^"]+\.jar)"|'([^']+\.jar)'|([^\s]+\.jar))/i);
      if (jarMatch) {
        jarFromScript = jarMatch[1] || jarMatch[2] || jarMatch[3] || null;
      }
    }

    // Collect other JVM flags (e.g. Aikar's flags -XX:... -Daikars...)
    const flagMatches = content.match(/(?:-XX:[^\s"']+|-D[^\s"']+)/g);
    if (flagMatches) {
      for (const fl of flagMatches) {
        if (/^-D(file|stdout|stderr)\.encoding=/i.test(fl)) continue;
        if (!extraFlags.includes(fl)) extraFlags.push(fl);
      }
    }
  }

  if (maxRamMb < minRamMb) maxRamMb = minRamMb;
  return { jarFromScript, minRamMb, maxRamMb, jvmArgs: extraFlags.join(' ') };
}

function findModLoaderArgs(serverDir: string): { type: 'neoforge' | 'forge'; argsFile: string; mcVersion?: string } | null {
  const targetName = process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt';

  const neoRoot = path.join(serverDir, 'libraries', 'net', 'neoforged', 'neoforge');
  if (fs.existsSync(neoRoot)) {
    for (const entry of fs.readdirSync(neoRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(neoRoot, entry.name, targetName);
      if (fs.existsSync(candidate)) {
        const parts = entry.name.split('-')[0].split('.');
        let mcVersion: string | undefined;
        if (parts.length >= 3) {
          const first = Number(parts[0]);
          if (first >= 26) mcVersion = parts[2] === '0' ? `${parts[0]}.${parts[1]}` : `${parts[0]}.${parts[1]}.${parts[2]}`;
          else if (first >= 20) mcVersion = parts[1] === '0' ? `1.${parts[0]}` : `1.${parts[0]}.${parts[1]}`;
        }
        return {
          type: 'neoforge',
          argsFile: `@${path.relative(serverDir, candidate).replace(/\\/g, '/')}`,
          mcVersion,
        };
      }
    }
  }

  const forgeRoot = path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge');
  if (fs.existsSync(forgeRoot)) {
    for (const entry of fs.readdirSync(forgeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(forgeRoot, entry.name, targetName);
      if (fs.existsSync(candidate)) {
        const mcVersion = entry.name.split('-')[0];
        return {
          type: 'forge',
          argsFile: `@${path.relative(serverDir, candidate).replace(/\\/g, '/')}`,
          mcVersion,
        };
      }
    }
  }

  return null;
}

function detectVersionFromFolderOrFilename(serverDir: string, jarName: string): string | null {
  // 1. versions/<ver>/ folder (Paper bundler)
  const versionsDir = path.join(serverDir, 'versions');
  if (fs.existsSync(versionsDir)) {
    for (const e of fs.readdirSync(versionsDir, { withFileTypes: true })) {
      if (e.isDirectory() && /^(\d+\.\d+(?:\.\d+)?)$/.test(e.name)) {
        return e.name;
      }
    }
  }
  // 2. cache/mojang_<ver>.jar
  const cacheDir = path.join(serverDir, 'cache');
  if (fs.existsSync(cacheDir)) {
    for (const f of fs.readdirSync(cacheDir)) {
      const m = f.match(/^mojang_(\d+\.\d+(?:\.\d+)?)\.jar$/i);
      if (m) return m[1];
    }
  }
  // 3. Jar filename (e.g. paper-1.21.4-123.jar, fabric-server-mc.1.21.1.jar, paper-26.4.1-74.jar)
  const m = jarName.match(/(?:^|[-_.])(\d+\.\d+(?:\.\d+)?)(?:[-_.]|$)/);
  if (m) return m[1];
  return null;
}

function listWorldsInDir(serverDir: string): string[] {
  const worlds: string[] = [];
  if (!fs.existsSync(serverDir)) return worlds;
  for (const e of fs.readdirSync(serverDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (e.name.endsWith('_nether') || e.name.endsWith('_the_end')) continue;
    if (fs.existsSync(path.join(serverDir, e.name, 'level.dat'))) {
      worlds.push(e.name);
    }
  }
  return worlds;
}

function countAddonsInSubdir(serverDir: string, folder: 'plugins' | 'mods'): number {
  const dir = path.join(serverDir, folder);
  if (!fs.existsSync(dir)) return 0;
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(jar|jar\.disabled)$/i.test(e.name)).length;
}

async function scanDirectoryInternal(serverDir: string, originalPath: string, isZip: boolean): Promise<ScannedServerInfo> {
  if (!isZip && isForbiddenSystemDir(serverDir)) {
    throw new Error('Không được phép import thư mục hệ thống hoặc ổ đĩa gốc.');
  }
  if (!fs.existsSync(serverDir) || !fs.statSync(serverDir).isDirectory()) {
    throw new Error('Thư mục không tồn tại.');
  }

  const rootJars = fs
    .readdirSync(serverDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.jar') && !e.name.toLowerCase().includes('installer'))
    .map((e) => e.name);

  const propsPath = path.join(serverDir, 'server.properties');
  const hasProps = fs.existsSync(propsPath);
  const modLoader = findModLoaderArgs(serverDir);

  if (rootJars.length === 0 && !hasProps && !modLoader) {
    throw new Error('Thư mục này không có dấu hiệu của server Minecraft (không có file .jar, không có server.properties).');
  }

  // Reject folders that only contain plugin/mod jars (not an actual Minecraft server directory)
  const hasEula = fs.existsSync(path.join(serverDir, 'eula.txt'));
  if (!hasProps && !hasEula && !modLoader && rootJars.length > 0) {
    const hasServerJar = rootJars.some(
      (j) =>
        /^(paper|purpur|spigot|server|minecraft_server|fabric-server)/i.test(j) ||
        Boolean(readVersionJsonFromJar(path.join(serverDir, j)))
    );
    if (!hasServerJar) {
      const allAddons = rootJars.every((j) => inspectJarFile(path.join(serverDir, j)).kind !== 'unknown');
      if (allAddons) {
        throw new Error(
          'Thư mục này chứa file plugin/mod chứ không phải thư mục server Minecraft. Hãy mở một server rồi kéo thả vào tab Plugin / Mod.'
        );
      }
    }
  }

  const props = readPropertiesFile(propsPath);
  const port = Number(props['server-port'] || 25565);
  const levelName = props['level-name'] || 'world';
  const maxPlayers = Number(props['max-players'] || 20);

  // Check if server is currently running outside the app!
  if (!isZip) {
    await assertNotRunningExternally(serverDir, port, levelName);
  }

  const scriptInfo = parseScriptForLaunch(serverDir);
  const candidateJars: string[] = [];
  if (modLoader) candidateJars.push(modLoader.argsFile);
  for (const j of rootJars) {
    if (!candidateJars.includes(j)) candidateJars.push(j);
  }

  // Detect server type in exact priority order
  let type: ServerType = 'vanilla';
  let detectedVersion: string | null = null;
  let chosenJar = scriptInfo.jarFromScript && rootJars.includes(scriptInfo.jarFromScript)
    ? scriptInfo.jarFromScript
    : candidateJars[0] || 'server.jar';

  if (modLoader) {
    type = modLoader.type;
    chosenJar = modLoader.argsFile;
    detectedVersion = modLoader.mcVersion || null;
  } else if (
    fs.existsSync(path.join(serverDir, '.fabric')) ||
    fs.existsSync(path.join(serverDir, 'fabric-server-launcher.properties')) ||
    rootJars.some((j) => j.toLowerCase().includes('fabric') || jarHasEntryMatching(path.join(serverDir, j), 'fabric-server-launch'))
  ) {
    type = 'fabric';
  } else if (rootJars.some((j) => j.toLowerCase().startsWith('purpur'))) {
    type = 'purpur';
  } else if (
    rootJars.some((j) => j.toLowerCase().startsWith('paper')) ||
    fs.existsSync(path.join(serverDir, 'versions')) ||
    fs.existsSync(path.join(serverDir, 'cache'))
  ) {
    type = 'paper';
  } else if (rootJars.some((j) => Boolean(readVersionJsonFromJar(path.join(serverDir, j))))) {
    type = 'vanilla';
  }

  // Detect MC version
  if (!detectedVersion && !chosenJar.startsWith('@')) {
    const fullJar = path.join(serverDir, chosenJar);
    if (fs.existsSync(fullJar)) {
      detectedVersion = readVersionJsonFromJar(fullJar);
    }
  }
  if (!detectedVersion) {
    detectedVersion = detectVersionFromFolderOrFilename(serverDir, chosenJar);
  }
  if (!detectedVersion) {
    detectedVersion = readMcVersionFromLevelDat(path.join(serverDir, levelName, 'level.dat'));
  }

  const eulaPath = path.join(serverDir, 'eula.txt');
  const eulaAccepted = fs.existsSync(eulaPath) && /^\s*eula\s*=\s*true\s*$/im.test(fs.readFileSync(eulaPath, 'utf8'));

  const { conflictWith, suggested } = findNextFreePort(port);
  const pluginsCount = countAddonsInSubdir(serverDir, 'plugins');
  const modsCount = countAddonsInSubdir(serverDir, 'mods');
  const worlds = listWorldsInDir(serverDir);
  const javaCheck = detectedVersion ? await findBestJavaForVersion(detectedVersion, type) : null;

  const baseName = isZip
    ? path.basename(originalPath, '.zip')
    : path.basename(path.resolve(originalPath));

  return {
    sourcePath: path.resolve(originalPath),
    isZip,
    name: baseName || 'Imported Server',
    type,
    mcVersion: detectedVersion || '',
    jarFile: chosenJar,
    candidateJars,
    minRamMb: scriptInfo.minRamMb,
    maxRamMb: scriptInfo.maxRamMb,
    jvmArgs: scriptInfo.jvmArgs,
    port,
    portConflictWith: conflictWith,
    suggestedFreePort: suggested,
    levelName,
    maxPlayers,
    eulaAccepted,
    pluginsCount,
    modsCount,
    worlds,
    javaCheck,
  };
}

function locateServerRootInExtractedZip(tempRoot: string): string {
  const hasRootMarkers = (d: string) =>
    fs.existsSync(path.join(d, 'server.properties')) ||
    fs.readdirSync(d, { withFileTypes: true }).some((e) => e.isFile() && e.name.toLowerCase().endsWith('.jar'));

  if (hasRootMarkers(tempRoot)) return tempRoot;
  const subdirs = fs.readdirSync(tempRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (subdirs.length === 1) {
    const inner = path.join(tempRoot, subdirs[0].name);
    if (hasRootMarkers(inner)) return inner;
  }
  return tempRoot;
}

export async function scanExistingServer(osPath: string): Promise<ScannedServerInfo> {
  if (osPath.toLowerCase().endsWith('.lnk')) {
    throw new Error('Không hỗ trợ kéo thả lối tắt (.lnk). Hãy kéo thả trực tiếp thư mục server hoặc file .zip.');
  }
  const resolved = path.resolve(osPath);
  if (!fs.existsSync(resolved)) {
    throw new Error('Đường dẫn không tồn tại.');
  }
  const st = fs.lstatSync(resolved);
  if (st.isSymbolicLink()) {
    throw new Error('Không hỗ trợ nhập thư mục dạng symlink/junction.');
  }
  if (st.isDirectory()) {
    return scanDirectoryInternal(resolved, resolved, false);
  }
  if (st.isFile() && resolved.toLowerCase().endsWith('.zip')) {
    ensureDataDirs();
    const tempScanDir = path.join(getServersDir(), `.scan_zip_${Date.now()}_${uuidv4().slice(0, 5)}`);
    fs.mkdirSync(tempScanDir, { recursive: true });
    try {
      const zip = new (getAdmZip())(resolved);
      for (const e of zip.getEntries()) {
        if (e.isDirectory) continue;
        const outPath = assertSafeZipEntry(tempScanDir, e.entryName);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, e.getData());
      }
      const root = locateServerRootInExtractedZip(tempScanDir);
      return await scanDirectoryInternal(root, resolved, true);
    } finally {
      fs.rmSync(tempScanDir, { recursive: true, force: true });
    }
  }
  throw new Error('Chỉ hỗ trợ chọn thư mục server hoặc file nén .zip.');
}

function copyDirWithProgress(
  srcDir: string,
  destDir: string,
  onProgress?: (percent: number, message: string) => void
): void {
  const files: Array<{ src: string; rel: string; size: number }> = [];
  let totalBytes = 0;

  const walk = (curr: string, depth: number) => {
    if (depth > 24) return;
    for (const e of fs.readdirSync(curr, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(curr, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        const size = fs.lstatSync(full).size;
        totalBytes += size;
        files.push({ src: full, rel: path.relative(srcDir, full), size });
      }
    }
  };
  walk(srcDir, 0);

  fs.mkdirSync(destDir, { recursive: true });
  let copiedBytes = 0;
  let lastPct = -1;

  for (const f of files) {
    const target = path.join(destDir, f.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(f.src, target);
    copiedBytes += f.size;
    const pct = totalBytes > 0 ? Math.min(99, Math.round((copiedBytes / totalBytes) * 100)) : 50;
    if (pct !== lastPct && onProgress) {
      lastPct = pct;
      onProgress(pct, `Đang sao chép dữ liệu (${Math.round(copiedBytes / 1024 / 1024)} / ${Math.round(totalBytes / 1024 / 1024)} MB)...`);
    }
  }
}

export async function importExistingServer(
  options: ImportServerOptions,
  onProgress?: (percent: number, message: string) => void
): Promise<ServerSummary> {
  ensureDataDirs();
  const resolvedSource = path.resolve(options.sourcePath);
  if (!fs.existsSync(resolvedSource)) {
    throw new Error('Thư mục hoặc file nguồn không tồn tại.');
  }

  const isZip = fs.statSync(resolvedSource).isFile() && resolvedSource.toLowerCase().endsWith('.zip');
  const effectiveMode: 'in-place' | 'copy' = isZip ? 'copy' : options.mode;

  if (!isZip && isForbiddenSystemDir(resolvedSource)) {
    throw new Error('Không được phép import thư mục hệ thống hoặc ổ đĩa gốc.');
  }

  const name = options.name.trim();
  if (!name) throw new Error('Tên server không được để trống.');
  if (!options.mcVersion.trim()) throw new Error('Vui lòng nhập hoặc chọn phiên bản Minecraft.');
  if (options.minRamMb < 256 || options.maxRamMb < options.minRamMb) {
    throw new Error('Cấu hình RAM không hợp lệ.');
  }
  if (options.port < 1024 || options.port > 65535) {
    throw new Error('Cổng (port) phải nằm trong khoảng 1024 - 65535.');
  }

  const { conflictWith } = findNextFreePort(options.port);
  if (conflictWith) {
    throw new Error(`Cổng ${options.port} đang bị trùng với server "${conflictWith}". Vui lòng đổi cổng khác.`);
  }

  // Re-check external running lock before finalizing
  if (!isZip) {
    const props = readPropertiesFile(path.join(resolvedSource, 'server.properties'));
    await assertNotRunningExternally(resolvedSource, Number(props['server-port'] || options.port), props['level-name'] || 'world');
  }

  const id = uuidv4().slice(0, 8);
  let finalServerDir: string;
  let rootDirToStore: string | null = null;

  if (effectiveMode === 'in-place') {
    finalServerDir = resolvedSource;
    rootDirToStore = resolvedSource;
    if (onProgress) onProgress(80, 'Đang liên kết thư mục server tại chỗ...');
  } else {
    finalServerDir = path.join(getServersDir(), id);
    if (isZip) {
      if (onProgress) onProgress(20, 'Đang giải nén file .zip server...');
      const staging = `${finalServerDir}_extract`;
      fs.mkdirSync(staging, { recursive: true });
      try {
        const zip = new (getAdmZip())(resolvedSource);
        for (const e of zip.getEntries()) {
          if (e.isDirectory) continue;
          const outPath = assertSafeZipEntry(staging, e.entryName);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, e.getData());
        }
        const root = locateServerRootInExtractedZip(staging);
        if (root === staging) {
          fs.renameSync(staging, finalServerDir);
        } else {
          fs.renameSync(root, finalServerDir);
          fs.rmSync(staging, { recursive: true, force: true });
        }
      } catch (err) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw err;
      }
    } else {
      copyDirWithProgress(resolvedSource, finalServerDir, onProgress);
    }
  }

  // Check EULA on disk
  const eulaPath = path.join(finalServerDir, 'eula.txt');
  const eulaAccepted = fs.existsSync(eulaPath) && /^\s*eula\s*=\s*true\s*$/im.test(fs.readFileSync(eulaPath, 'utf8'));

  // Scan plugins/ and mods/ and register metadata in store with source: 'upload'
  const addonFolder = options.type === 'paper' || options.type === 'purpur' ? 'plugins' : options.type === 'vanilla' ? null : 'mods';
  const discoveredAddons: Array<{ fileName: string; addonId: string; name: string; version: string }> = [];
  if (addonFolder) {
    const addonDir = path.join(finalServerDir, addonFolder);
    if (fs.existsSync(addonDir)) {
      for (const e of fs.readdirSync(addonDir, { withFileTypes: true })) {
        if (!e.isFile() || !/\.(jar|jar\.disabled)$/i.test(e.name)) continue;
        const meta = inspectJarFile(path.join(addonDir, e.name));
        discoveredAddons.push({
          fileName: e.name,
          addonId: meta.id,
          name: meta.name,
          version: meta.version,
        });
      }
    }
  }

  const nowIso = new Date().toISOString();
  const normalizedMaxRam = Math.max(512, Math.round(options.maxRamMb));
  const normalizedMinRam = Math.min(normalizedMaxRam, Math.max(256, Math.round(options.minRamMb)));
  const cleanJvmArgs = options.jvmArgs || '';
  const record: StoredServer = {
    id,
    name,
    type: options.type,
    mcVersion: options.mcVersion.trim(),
    loaderVersion: null,
    jarFile: options.jarFile,
    minRamMb: normalizedMinRam,
    maxRamMb: normalizedMaxRam,
    ramMode: hasCustomGcOrAikarFlags(cleanJvmArgs) ? 'custom' : 'balanced',
    port: options.port,
    javaPath: options.javaPath || null,
    jvmArgs: options.jvmArgs || '',
    autoRestart: false,
    eulaAccepted,
    rootDir: rootDirToStore,
    importedNeedsBackupPrompt: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  updateStore((st) => {
    st.servers.push(record);
    for (const a of discoveredAddons) {
      st.addons.push({
        serverId: id,
        fileName: a.fileName,
        addonId: a.addonId,
        name: a.name,
        source: 'upload',
        projectId: null,
        projectSlug: null,
        versionId: null,
        versionNumber: a.version,
        iconUrl: null,
        displayOrder: 0,
        groupName: '',
        sha512: null,
        installedAt: nowIso,
      });
    }
  });

  if (onProgress) onProgress(100, 'Hoàn tất thêm server!');
  return getServer(id)!;
}
