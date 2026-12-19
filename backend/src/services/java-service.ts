import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureDataDirs, getRuntimesDir } from '../config.js';
import { readStore } from '../db/store.js';
import { safeResolve } from '../utils/path-guard.js';
import { downloadFile } from '../utils/http.js';
import { getMojangVersionMeta, type ServerType } from './version-service.js';

const execFileAsync = promisify(execFile);

export type JavaSource = 'managed' | 'launcher' | 'system';

export interface JavaInstallation {
  path: string;
  javaHome?: string;
  majorVersion: number;
  rawVersion: string;
  source: JavaSource;
  sizeBytes?: number;
}

export interface JavaDownloadStatus {
  majorVersion: number;
  status: 'downloading' | 'extracting' | 'done' | 'error';
  progress: number;
  message: string;
}

export interface JavaRequirementInfo {
  majorVersion: number;
  component?: string;
}

export interface JavaMatchResult {
  requiredMajor: number;
  requiredComponent?: string;
  match: JavaInstallation | null;
  usedNewerFallback: boolean;
  installed: JavaInstallation[];
}

const activeDownloads = new Map<number, JavaDownloadStatus>();
const activeDownloadPromises = new Map<number, Promise<JavaInstallation>>();

/**
 * Dynamically fetches the required Java major version & Mojang runtime component name
 * from Mojang's official version JSON (`javaVersion.majorVersion`, `javaVersion.component`).
 */
export async function getRequiredJavaInfo(mcVersion: string): Promise<JavaRequirementInfo> {
  try {
    const meta = await getMojangVersionMeta(mcVersion);
    if (meta?.javaVersion?.majorVersion && Number.isFinite(meta.javaVersion.majorVersion)) {
      return {
        majorVersion: meta.javaVersion.majorVersion,
        component: meta.javaVersion.component,
      };
    }
  } catch {
    // fallback if offline
  }
  return { majorVersion: isLegacyMcVersion(mcVersion) ? 8 : 21 };
}

export async function getRequiredJavaMajor(mcVersion: string): Promise<number> {
  const info = await getRequiredJavaInfo(mcVersion);
  return info.majorVersion;
}

/**
 * Returns true for MC <= 1.16.5 (requires exact Java major, typically Java 8).
 * Returns false for MC >= 1.17 and year-based versions (26.x+).
 */
export function isLegacyMcVersion(mcVersion: string): boolean {
  const m = mcVersion.match(/^(\d+)\.(\d+)/);
  if (!m) return false;
  const first = Number(m[1]);
  const minor = Number(m[2]);
  if (first >= 2) return false; // 26.x+
  return minor <= 16;
}

function parseJavaMajor(versionOutput: string): { major: number; raw: string } | null {
  const match = versionOutput.match(/version "([^"]+)"/);
  if (!match) return null;
  const raw = match[1];
  const parts = raw.split('.');
  if (parts[0] === '1' && parts.length >= 2) {
    return { major: Number(parts[1]), raw };
  }
  const major = Number(parts[0].replace(/[^0-9].*$/, ''));
  return Number.isFinite(major) && major > 0 ? { major, raw } : null;
}

function getFolderSizeBytes(dirPath: string): number {
  let total = 0;
  if (!fs.existsSync(dirPath)) return 0;
  const walk = (d: string) => {
    try {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) total += fs.statSync(full).size;
      }
    } catch {
      // ignore
    }
  };
  walk(dirPath);
  return total;
}

function getManagedRuntimeRoot(javaExePath: string): string | null {
  const runtimesDir = path.resolve(getRuntimesDir());
  const rel = path.relative(runtimesDir, path.resolve(javaExePath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const topFolder = rel.split(path.sep)[0];
  if (!topFolder) return null;
  return safeResolve(runtimesDir, topFolder);
}

async function probeJavaBinary(javaPath: string, source: JavaSource): Promise<JavaInstallation | null> {
  if (!fs.existsSync(javaPath)) return null;
  // Note: javaw.exe does not print -version to stdout/stderr on Windows; probe sibling java.exe if present
  let probePath = javaPath;
  if (process.platform === 'win32' && path.basename(javaPath).toLowerCase() === 'javaw.exe') {
    const sibling = path.join(path.dirname(javaPath), 'java.exe');
    if (fs.existsSync(sibling)) probePath = sibling;
  }

  try {
    const { stdout, stderr } = await execFileAsync(probePath, ['-XshowSettings:properties', '-version'], {
      timeout: 5000,
      windowsHide: true,
    });
    const output = `${stdout}\n${stderr}`;
    const parsed = parseJavaMajor(output);
    if (!parsed) return null;

    const homeMatch = output.match(/^\s*java\.home\s*=\s*(.+)$/m);
    let javaHome = homeMatch ? homeMatch[1].trim() : path.resolve(probePath, '..', '..');
    try {
      javaHome = fs.realpathSync(javaHome);
    } catch {
      javaHome = path.resolve(javaHome);
    }

    const resolvedExe = path.resolve(probePath);
    let sizeBytes: number | undefined;
    if (source === 'managed') {
      const runtimeRoot = getManagedRuntimeRoot(resolvedExe);
      if (runtimeRoot) sizeBytes = getFolderSizeBytes(runtimeRoot);
    }

    return {
      path: resolvedExe,
      javaHome,
      majorVersion: parsed.major,
      rawVersion: parsed.raw,
      source,
      sizeBytes,
    };
  } catch {
    return null;
  }
}

function walkForJavaBinaries(
  rootDir: string,
  source: JavaSource,
  maxDepth: number,
  out: Array<{ path: string; source: JavaSource }>
): void {
  if (!rootDir || !fs.existsSync(rootDir)) return;
  const isWin = process.platform === 'win32';

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    // Check direct bin/java(.exe) or bin/javaw.exe
    const binDir = path.join(dir, 'bin');
    if (fs.existsSync(binDir)) {
      const javaExe = path.join(binDir, isWin ? 'java.exe' : 'java');
      const javawExe = isWin ? path.join(binDir, 'javaw.exe') : '';
      if (fs.existsSync(javaExe)) {
        out.push({ path: javaExe, source });
        return;
      }
      if (isWin && fs.existsSync(javawExe)) {
        out.push({ path: javawExe, source });
        return;
      }
    }

    if (depth === maxDepth) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name), depth + 1);
        }
      }
    } catch {
      // ignore permission errors
    }
  };

  walk(rootDir, 0);
}

function collectCandidateJavaPaths(): Array<{ path: string; source: JavaSource }> {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'java.exe' : 'java';
  const candidates: Array<{ path: string; source: JavaSource }> = [];

  // 1. Managed Java runtimes in userData/runtimes/java-{major}/
  walkForJavaBinaries(getRuntimesDir(), 'managed', 4, candidates);

  // 2. Minecraft Launcher runtimes (depth up to 5)
  const launcherRoots: string[] = [];
  if (isWin) {
    const appData = process.env.APPDATA || '';
    const localAppData = process.env.LOCALAPPDATA || '';
    const userProfile = process.env.USERPROFILE || os.homedir();

    if (appData) {
      launcherRoots.push(path.join(appData, '.minecraft', 'runtime'));
      launcherRoots.push(path.join(appData, 'PrismLauncher', 'java'));
      launcherRoots.push(path.join(appData, 'ModrinthApp', 'meta', 'java_versions'));
    }
    if (localAppData) {
      launcherRoots.push(
        path.join(localAppData, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime')
      );
    }
    launcherRoots.push('C:\\Program Files (x86)\\Minecraft Launcher\\runtime');
    if (userProfile) {
      launcherRoots.push(path.join(userProfile, 'curseforge', 'minecraft', 'Install', 'runtime'));
    }
  } else {
    const home = os.homedir();
    launcherRoots.push(path.join(home, '.minecraft', 'runtime'));
    launcherRoots.push(path.join(home, 'Library', 'Application Support', 'minecraft', 'runtime'));
    launcherRoots.push(path.join(home, '.local', 'share', 'PrismLauncher', 'java'));
  }

  for (const root of launcherRoots) {
    walkForJavaBinaries(root, 'launcher', 5, candidates);
  }

  // 3. JAVA_HOME
  if (process.env.JAVA_HOME) {
    candidates.push({ path: path.join(process.env.JAVA_HOME, 'bin', binName), source: 'system' });
  }

  // 4. PATH entries
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binName);
    if (fs.existsSync(candidate)) {
      candidates.push({ path: candidate, source: 'system' });
    }
  }

  // 5. Standard OS install locations
  const scanRoots = isWin
    ? [
        'C:\\Program Files\\Eclipse Adoptium',
        'C:\\Program Files\\Java',
        'C:\\Program Files\\Microsoft',
        'C:\\Program Files\\Zulu',
        'C:\\Program Files\\BellSoft',
        'C:\\Program Files\\Amazon Corretto',
        'C:\\Program Files (x86)\\Java',
      ]
    : ['/usr/lib/jvm', '/usr/java', '/opt/java', '/opt/jdk'];

  for (const root of scanRoots) {
    walkForJavaBinaries(root, 'system', 2, candidates);
  }

  // Deduplicate by resolved realpath, keeping highest priority source (managed > launcher > system)
  const sourceRank: Record<JavaSource, number> = { managed: 0, launcher: 1, system: 2 };
  const map = new Map<string, { path: string; source: JavaSource }>();

  for (const item of candidates) {
    let resolved = path.resolve(item.path);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {
      // keep resolved
    }
    const key = isWin ? resolved.toLowerCase() : resolved;
    const prev = map.get(key);
    if (!prev || sourceRank[item.source] < sourceRank[prev.source]) {
      map.set(key, { path: resolved, source: item.source });
    }
  }
  return Array.from(map.values());
}

const SOURCE_ORDER: Record<JavaSource, number> = { managed: 0, launcher: 1, system: 2 };

export async function detectJavaInstallations(): Promise<JavaInstallation[]> {
  ensureDataDirs();
  const candidates = collectCandidateJavaPaths();
  const probed = (await Promise.all(candidates.map((c) => probeJavaBinary(c.path, c.source)))).filter(
    (r): r is JavaInstallation => r !== null
  );

  // Deduplicate by java.home (merges Oracle javapath shortcuts with the real JDK/JRE directory!)
  const isWin = process.platform === 'win32';
  const isShortcutPath = (p: string) => /\\javapath(?:_target_\d+)?\\/i.test(p) || /common files\\oracle\\java/i.test(p);
  const byHome = new Map<string, JavaInstallation>();

  for (const inst of probed) {
    const homeKey = (inst.javaHome || path.resolve(inst.path, '..', '..'));
    const key = isWin ? homeKey.toLowerCase() : homeKey;
    const prev = byHome.get(key);
    if (!prev) {
      byHome.set(key, inst);
    } else {
      // Prefer: 1) higher priority source (managed > launcher > system), 2) non-javapath real binary path
      const prevRank = SOURCE_ORDER[prev.source];
      const curRank = SOURCE_ORDER[inst.source];
      const curBetter =
        curRank < prevRank ||
        (curRank === prevRank && isShortcutPath(prev.path) && !isShortcutPath(inst.path));
      if (curBetter) {
        byHome.set(key, inst);
      }
    }
  }

  return Array.from(byHome.values()).sort((a, b) => {
    if (a.majorVersion !== b.majorVersion) return b.majorVersion - a.majorVersion;
    return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
  });
}

/**
 * Uninstalls a managed Java runtime inside userData/runtimes/.
 * Refuses to delete system/launcher Java or any Java currently in use/configured by a server.
 */
export async function deleteManagedJava(
  javaExePath: string,
  runningCheck?: (serverId: string, javaPath: string) => boolean
): Promise<{ removedPath: string }> {
  const runtimeRoot = getManagedRuntimeRoot(javaExePath);
  if (!runtimeRoot || !fs.existsSync(runtimeRoot)) {
    throw new Error('Chỉ có thể gỡ các bản Java do MCRiu tự tải trong thư mục runtimes/.');
  }

  const isWin = process.platform === 'win32';
  const normRoot = isWin ? runtimeRoot.toLowerCase() : runtimeRoot;
  const store = readStore();
  const blockers: string[] = [];

  for (const srv of store.servers) {
    if (srv.kind && srv.kind !== 'local') continue;
    const cfgPath = srv.javaPath ? (isWin ? path.resolve(srv.javaPath).toLowerCase() : path.resolve(srv.javaPath)) : '';
    const configuredToThis = Boolean(cfgPath && cfgPath.startsWith(normRoot));
    const runningWithThis = runningCheck ? runningCheck(srv.id, runtimeRoot) : false;

    if (runningWithThis) {
      blockers.push(`"${srv.name}" (đang chạy)`);
    } else if (configuredToThis) {
      blockers.push(`"${srv.name}" (đang cấu hình dùng bản Java này)`);
    }
  }

  if (blockers.length > 0) {
    throw new Error(`Không thể gỡ bản Java này vì đang được sử dụng bởi server: ${blockers.join(', ')}.`);
  }

  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  return { removedPath: runtimeRoot };
}

function pickBestCandidate(
  candidates: JavaInstallation[],
  preferredComponent?: string
): JavaInstallation | null {
  if (candidates.length === 0) return null;
  const compLower = preferredComponent?.toLowerCase();
  const sorted = [...candidates].sort((a, b) => {
    // 1. Source priority: managed > launcher > system
    if (SOURCE_ORDER[a.source] !== SOURCE_ORDER[b.source]) {
      return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
    }
    // 2. Within launcher, prioritize path matching Mojang's javaVersion.component
    if (compLower) {
      const aMatch = a.path.toLowerCase().includes(compLower) ? 0 : 1;
      const bMatch = b.path.toLowerCase().includes(compLower) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    return 0;
  });
  return sorted[0];
}

export async function findBestJavaForVersion(
  mcVersion: string,
  serverType?: ServerType
): Promise<JavaMatchResult> {
  const { majorVersion: requiredMajor, component: requiredComponent } = await getRequiredJavaInfo(mcVersion);
  const installed = await detectJavaInstallations();

  // a) Exact major match: managed > launcher (prefer matching component) > system
  const exactCandidates = installed.filter((j) => j.majorVersion === requiredMajor);
  const exactMatch = pickBestCandidate(exactCandidates, requiredComponent);
  if (exactMatch) {
    return {
      requiredMajor,
      requiredComponent,
      match: exactMatch,
      usedNewerFallback: false,
      installed,
    };
  }

  // b) If MC >= 1.17 AND server type is NOT Forge/NeoForge: accept closest newer Java
  const allowNewer =
    !isLegacyMcVersion(mcVersion) &&
    serverType !== 'forge' &&
    serverType !== 'neoforge';

  if (allowNewer) {
    const newerCandidates = installed
      .filter((j) => j.majorVersion > requiredMajor)
      .sort((a, b) => {
        // Closest major version first
        if (a.majorVersion !== b.majorVersion) return a.majorVersion - b.majorVersion;
        return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
      });
    if (newerCandidates.length > 0) {
      return {
        requiredMajor,
        requiredComponent,
        match: newerCandidates[0],
        usedNewerFallback: true,
        installed,
      };
    }
  }

  // c) No suitable Java found -> caller may auto-download Temurin
  return {
    requiredMajor,
    requiredComponent,
    match: null,
    usedNewerFallback: false,
    installed,
  };
}

export function getJavaDownloadStatuses(): JavaDownloadStatus[] {
  return Array.from(activeDownloads.values());
}

export async function downloadTemurinJava(
  majorVersion: number,
  onProgress?: (status: JavaDownloadStatus) => void
): Promise<JavaInstallation> {
  if (!Number.isInteger(majorVersion) || majorVersion < 8 || majorVersion > 99) {
    throw new Error(`Phiên bản Java không hợp lệ: ${majorVersion}`);
  }

  const inflight = activeDownloadPromises.get(majorVersion);
  if (inflight) {
    return inflight;
  }

  const job = (async (): Promise<JavaInstallation> => {
    ensureDataDirs();
    const osName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
    const rawArch = os.arch();
    const arch = rawArch === 'x64' ? 'x64' : rawArch === 'arm64' ? 'aarch64' : rawArch;
    const ext = osName === 'windows' ? 'zip' : 'tar.gz';

    const url = `https://api.adoptium.net/v3/binary/latest/${majorVersion}/ga/${osName}/${arch}/jre/hotspot/normal/eclipse`;
    const runtimesDir = getRuntimesDir();
    const targetDir = path.join(runtimesDir, `java-${majorVersion}`);
    const archivePath = path.join(runtimesDir, `java-${majorVersion}.${ext}`);

    const setStatus = (st: JavaDownloadStatus) => {
      activeDownloads.set(majorVersion, st);
      if (onProgress) onProgress(st);
    };

    setStatus({
      majorVersion,
      status: 'downloading',
      progress: 0,
      message: `Đang tải Adoptium Temurin JRE ${majorVersion}...`,
    });

    try {
      await downloadFile(url, archivePath, (downloaded, total) => {
        const progress = total ? Math.min(98, Math.round((downloaded / total) * 100)) : 50;
        setStatus({
          majorVersion,
          status: 'downloading',
          progress,
          message: `Đang tải Java ${majorVersion}... (${Math.round(downloaded / 1024 / 1024)} MB${
            total ? ` / ${Math.round(total / 1024 / 1024)} MB` : ''
          })`,
        });
      });

      setStatus({
        majorVersion,
        status: 'extracting',
        progress: 99,
        message: `Đang giải nén Java ${majorVersion} vào runtimes/java-${majorVersion}...`,
      });

      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      fs.mkdirSync(targetDir, { recursive: true });

      if (ext === 'zip') {
        const { default: AdmZip } = await import('adm-zip');
        const zip = new AdmZip(archivePath);
        zip.extractAllTo(targetDir, true);
      } else {
        const tar = await import('tar');
        await tar.x({
          file: archivePath,
          cwd: targetDir,
        });
      }

      fs.rmSync(archivePath, { force: true });

      const installed = await detectJavaInstallations();
      const found = installed.find(
        (j) =>
          j.source === 'managed' &&
          j.majorVersion === majorVersion &&
          j.path.toLowerCase().includes(`java-${majorVersion}`)
      );
      if (!found) {
        throw new Error(`Đã giải nén Java ${majorVersion} nhưng không tìm thấy file thực thi java.`);
      }

      setStatus({
        majorVersion,
        status: 'done',
        progress: 100,
        message: `Đã cài đặt sẵn Adoptium Temurin ${found.rawVersion}`,
      });

      return found;
    } catch (err) {
      if (fs.existsSync(archivePath)) {
        fs.rmSync(archivePath, { force: true });
      }
      const message = err instanceof Error ? err.message : String(err);
      setStatus({
        majorVersion,
        status: 'error',
        progress: 0,
        message: `Lỗi tải Java ${majorVersion}: ${message}`,
      });
      throw err;
    } finally {
      activeDownloadPromises.delete(majorVersion);
    }
  })();

  activeDownloadPromises.set(majorVersion, job);
  return job;
}

/**
 * Ensures a compatible Java installation is available for `mcVersion` & `serverType`.
 * Only auto-downloads Temurin JRE when no suitable existing Java (managed/launcher/system) is found.
 */
export async function ensureJavaForVersion(
  mcVersion: string,
  serverType?: ServerType,
  onProgress?: (status: JavaDownloadStatus) => void
): Promise<{ installation: JavaInstallation; requiredMajor: number; usedNewerFallback: boolean }> {
  const check = await findBestJavaForVersion(mcVersion, serverType);
  if (check.match) {
    return {
      installation: check.match,
      requiredMajor: check.requiredMajor,
      usedNewerFallback: check.usedNewerFallback,
    };
  }
  const downloaded = await downloadTemurinJava(check.requiredMajor, onProgress);
  return {
    installation: downloaded,
    requiredMajor: check.requiredMajor,
    usedNewerFallback: false,
  };
}
