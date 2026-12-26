import fs from 'node:fs';
import path from 'node:path';
import { getAdmZip } from '../utils/lazy-modules.js';
import cron, { type ScheduledTask } from 'node-cron';
import { ensureDataDirs, getBackupsDir, getDataDir } from '../config.js';
import { readStore, updateStore } from '../db/store.js';
import { getServer, getServerDir, getServerRow, sendCommand, startServer, stopServer } from './server-manager.js';
import { getActiveWorldName } from './world-service.js';
import { getFileAdapter, getRemoteBackend, isRemoteServer } from '../backends/registry.js';
import { PterodactylBackend } from '../backends/pterodactyl-backend.js';
import { SshBackend } from '../backends/ssh-backend.js';
import { shQuote } from '../backends/ssh-connection.js';
import { downloadFile } from '../utils/http.js';
import { getServerProperties } from './file-service.js';
import { assertSafeZipEntry, safeResolve } from '../utils/path-guard.js';

export interface BackupInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  worldName: string;
}

export interface BackupSchedule {
  serverId: string;
  enabled: boolean;
  cronExpression: string;
  keepCount: number;
  lastRunAt: string | null;
}

const activeCronJobs = new Map<string, ScheduledTask>();

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function getServerBackupDir(serverId: string): string {
  ensureDataDirs();
  const dir = safeResolve(getBackupsDir(), serverId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listBackups(serverId: string): BackupInfo[] {
  const dir = getServerBackupDir(serverId);
  const items: BackupInfo[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue;
    const full = path.join(dir, entry.name);
    const stat = fs.statSync(full);
    const match = entry.name.match(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_(.+)\.zip$/);
    items.push({
      fileName: entry.name,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
      worldName: match ? match[1] : 'world',
    });
  }
  return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

function pruneOldBackups(serverId: string, keepCount: number): void {
  if (keepCount <= 0) return;
  const backups = listBackups(serverId);
  if (backups.length <= keepCount) return;
  const dir = getServerBackupDir(serverId);
  for (const old of backups.slice(keepCount)) {
    const full = safeResolve(dir, old.fileName);
    if (fs.existsSync(full)) fs.rmSync(full, { force: true });
  }
}

/**
 * Creates a safe backup of the active world (plus _nether and _the_end).
 * If the server is running: sends save-off + save-all, waits for disk flush, zips, then ALWAYS sends save-on.
 */
export async function createBackup(
  serverId: string,
  noteWorldName?: string,
  onProgress?: (percent: number, message: string) => void
): Promise<BackupInfo> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');

  if (isRemoteServer(row)) {
    if (row.kind === 'pterodactyl') {
      return createPterodactylBackup(serverId, noteWorldName, onProgress);
    }
    if (row.kind === 'ssh') {
      return createSshArchiveBackup(serverId, noteWorldName, onProgress);
    }
    return createRemoteFileByFileBackup(serverId, noteWorldName, onProgress);
  }

  const serverDir = getServerDir(serverId);
  const worldName = noteWorldName || getActiveWorldName(serverId);
  const backupDir = getServerBackupDir(serverId);

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(
    now.getMinutes()
  )}-${pad(now.getSeconds())}`;
  const fileName = `${stamp}_${worldName}.zip`;
  const destZip = safeResolve(backupDir, fileName);

  const srv = getServer(serverId);
  const isRunning = Boolean(srv && srv.status === 'running');

  if (isRunning) {
    try {
      sendCommand(serverId, 'save-off');
      sendCommand(serverId, 'save-all flush');
      await sleep(2500);
    } catch {
      // ignore if server stopped right before
    }
  }

  try {
    const zip = new (getAdmZip())();
    const addFolder = (folderName: string) => {
      const diskDir = path.join(serverDir, folderName);
      if (!fs.existsSync(diskDir)) return;
      const walk = (curr: string) => {
        for (const e of fs.readdirSync(curr, { withFileTypes: true })) {
          if (e.name === 'session.lock') continue;
          const full = path.join(curr, e.name);
          if (e.isDirectory()) {
            walk(full);
          } else if (e.isFile()) {
            const relDir = path.relative(diskDir, curr).replace(/\\/g, '/');
            const zipFolder = relDir ? `${folderName}/${relDir}` : folderName;
            try {
              zip.addLocalFile(full, zipFolder);
            } catch {
              // skip transiently locked file
            }
          }
        }
      };
      walk(diskDir);
    };

    addFolder(worldName);
    addFolder(`${worldName}_nether`);
    addFolder(`${worldName}_the_end`);

    const propsPath = path.join(serverDir, 'server.properties');
    if (fs.existsSync(propsPath)) {
      zip.addLocalFile(propsPath, '');
    }

    zip.writeZip(destZip);
  } finally {
    if (isRunning) {
      try {
        sendCommand(serverId, 'save-on');
      } catch {
        // ignore
      }
    }
  }

  const schedule = getBackupSchedule(serverId);
  if (schedule.keepCount > 0) {
    pruneOldBackups(serverId, schedule.keepCount);
  }

  const stat = fs.statSync(destZip);
  return {
    fileName,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
    worldName,
  };
}

async function createPterodactylBackup(
  serverId: string,
  noteWorldName?: string,
  onProgress?: (percent: number, message: string) => void
): Promise<BackupInfo> {
  const backend = getRemoteBackend(serverId);
  if (!(backend instanceof PterodactylBackend)) {
    throw new Error('Backend Pterodactyl không hợp lệ.');
  }
  const client = backend.getClient();
  const panelServerId = backend.getPanelServerId();
  const adapter = backend.getFileAdapter();
  const props = await getServerProperties(serverId).catch(() => ({} as Record<string, string>));
  const worldName = noteWorldName || props['level-name'] || 'world';
  const backupDir = getServerBackupDir(serverId);

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(
    now.getMinutes()
  )}-${pad(now.getSeconds())}`;
  const fileName = `${stamp}_${worldName}.tar.gz`;
  const destFile = safeResolve(backupDir, fileName);

  // Strategy 1: try panel /backups API if provider allows
  try {
    if (onProgress) onProgress(20, 'Đang tạo backup qua Pterodactyl Panel API...');
    const panelBkp = await client.createPanelBackup(panelServerId, `MCRiu_${stamp}`);
    const dlUrl = await client.getPanelBackupDownloadUrl(panelServerId, panelBkp.uuid);
    if (onProgress) onProgress(60, 'Đang tải bản backup về máy...');
    await downloadFile(dlUrl, destFile);
    if (onProgress) onProgress(100, 'Backup hoàn tất!');
    const stat = fs.statSync(destFile);
    return { fileName, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), worldName };
  } catch {
    // Strategy 2: compress world on panel via /files/compress and download it
    if (onProgress) onProgress(30, 'Đang nén thư mục world trên Pterodactyl...');
    const targets: string[] = [];
    for (const folder of [worldName, `${worldName}_nether`, `${worldName}_the_end`]) {
      if (await adapter.exists(folder).catch(() => false)) targets.push(folder);
    }
    if (targets.length === 0) targets.push(worldName);

    const archiveName = await client.compressFiles(panelServerId, '/', targets);
    if (!archiveName) throw new Error('Không thể nén thư mục world trên Pterodactyl.');
    try {
      if (onProgress) onProgress(65, `Đang tải file nén ${archiveName} về máy...`);
      await adapter.download(archiveName, destFile);
      if (onProgress) onProgress(100, 'Backup hoàn tất!');
    } finally {
      await adapter.delete(archiveName).catch(() => {});
    }
    const stat = fs.statSync(destFile);
    return { fileName, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), worldName };
  }
}

/** VPS: nén world bằng tar ngay trên VPS, tải 1 file về rồi đóng gói .zip như backup thường */
async function createSshArchiveBackup(
  serverId: string,
  noteWorldName?: string,
  onProgress?: (percent: number, message: string) => void
): Promise<BackupInfo> {
  const backend = getRemoteBackend(serverId);
  if (!(backend instanceof SshBackend)) throw new Error('Server này không phải VPS.');
  const conn = backend.getConnection();
  const dir = backend.getRemoteDir();
  const adapter = getFileAdapter(serverId);
  const props = await getServerProperties(serverId).catch(() => ({} as Record<string, string>));
  const worldName = noteWorldName || props['level-name'] || 'world';
  if (!/^[\w .\-]+$/.test(worldName)) throw new Error('Tên world không hợp lệ.');
  const backupDir = getServerBackupDir(serverId);

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(
    now.getMinutes()
  )}-${pad(now.getSeconds())}`;
  const fileName = `${stamp}_${worldName}.zip`;
  const destZip = safeResolve(backupDir, fileName);

  const running = backend.getStatus() === 'running';
  if (running) {
    try {
      await sendCommand(serverId, 'save-off');
      await sendCommand(serverId, 'save-all flush');
      await sleep(3000);
    } catch {
      // bỏ qua nếu không gửi được lệnh
    }
  }

  const tmpDir = path.join(getDataDir(), 'remote_backup_tmp', `${serverId}_${Date.now()}`);
  const localTgz = `${tmpDir}.tgz`;
  fs.mkdirSync(tmpDir, { recursive: true });
  const remoteArchive = '.mcriu/backup.tgz';
  try {
    onProgress?.(5, 'Đang nén world trên VPS...');
    const folders = [worldName, `${worldName}_nether`, `${worldName}_the_end`].map(shQuote).join(' ');
    const script = [
      `cd ${shQuote(dir)} || exit 3`,
      'mkdir -p .mcriu',
      'set --',
      `for f in ${folders}; do [ -d "$f" ] && set -- "$@" "$f"; done`,
      '[ $# -eq 0 ] && { echo NOWORLD; exit 0; }',
      `tar czf ${remoteArchive} --exclude=session.lock "$@" 2>&1 | tail -n 3`,
      'echo PACKED',
    ].join('\n');
    const res = await conn.exec(`sh -c ${shQuote(script)}`, { timeoutMs: 30 * 60_000 });
    if (res.stdout.includes('NOWORLD')) throw new Error(`Không thấy thư mục world "${worldName}" trên VPS.`);
    if (!res.stdout.includes('PACKED')) throw new Error(`Không nén được world trên VPS: ${(res.stderr || res.stdout).trim().slice(-200)}`);

    onProgress?.(40, 'Đang tải bản nén từ VPS về máy...');
    await adapter.download(remoteArchive, localTgz);

    onProgress?.(80, 'Đang giải nén...');
    const tar = await import('tar');
    await tar.x({ file: localTgz, cwd: tmpDir, strict: true, preservePaths: false });

    onProgress?.(92, 'Đang nén file backup .zip...');
    const zip = new (getAdmZip())();
    zip.addLocalFolder(tmpDir);
    zip.writeZip(destZip);
    onProgress?.(100, 'Backup hoàn tất!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(localTgz, { force: true });
    await conn.exec(`rm -f ${shQuote(`${dir}/${remoteArchive}`)}`).catch(() => null);
    if (running) {
      await sendCommand(serverId, 'save-on').catch(() => {});
    }
  }

  const stat = fs.statSync(destZip);
  return { fileName, sizeBytes: stat.size, createdAt: stat.mtime.toISOString(), worldName };
}

async function createRemoteFileByFileBackup(
  serverId: string,
  noteWorldName?: string,
  onProgress?: (percent: number, message: string) => void
): Promise<BackupInfo> {
  const adapter = getFileAdapter(serverId);
  const props = await getServerProperties(serverId).catch(() => ({} as Record<string, string>));
  const worldName = noteWorldName || props['level-name'] || 'world';
  const backupDir = getServerBackupDir(serverId);

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(
    now.getMinutes()
  )}-${pad(now.getSeconds())}`;
  const fileName = `${stamp}_${worldName}.zip`;
  const destZip = safeResolve(backupDir, fileName);

  const srv = getServer(serverId);
  const canRcon = Boolean(srv?.capabilities.command && srv.status === 'running');
  if (canRcon) {
    try {
      await sendCommand(serverId, 'save-off');
      await sendCommand(serverId, 'save-all');
      await sleep(2000);
    } catch {
      // ignore if RCON unavailable
    }
  }

  const tmpDir = path.join(getDataDir(), 'remote_backup_tmp', `${serverId}_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    // Collect all remote files under world, world_nether, world_the_end
    const remoteFiles: Array<{ rel: string; size: number }> = [];
    const walkRemote = async (relDir: string) => {
      const entries = await adapter.list(relDir).catch(() => []);
      for (const e of entries) {
        if (e.name === 'session.lock') continue;
        if (e.isDirectory) {
          await walkRemote(e.relativePath);
        } else {
          remoteFiles.push({ rel: e.relativePath, size: e.sizeBytes });
        }
      }
    };

    for (const folder of [worldName, `${worldName}_nether`, `${worldName}_the_end`]) {
      if (await adapter.exists(folder).catch(() => false)) {
        await walkRemote(folder);
      }
    }

    const startTime = Date.now();
    let doneCount = 0;
    const totalCount = Math.max(1, remoteFiles.length);

    for (const rf of remoteFiles) {
      const localTarget = path.join(tmpDir, rf.rel);
      await adapter.download(rf.rel, localTarget);
      doneCount++;
      if (onProgress) {
        const pct = Math.min(95, Math.round((doneCount / totalCount) * 95));
        const elapsedSec = Math.max(1, (Date.now() - startTime) / 1000);
        const rate = doneCount / elapsedSec;
        const etaSec = Math.round((totalCount - doneCount) / Math.max(0.1, rate));
        onProgress(pct, `Đang tải ${doneCount}/${totalCount} file (~${etaSec}s còn lại)...`);
      }
    }

    if (onProgress) onProgress(97, 'Đang nén file backup .zip...');
    const zip = new (getAdmZip())();
    zip.addLocalFolder(tmpDir);
    zip.writeZip(destZip);
    if (onProgress) onProgress(100, 'Backup hoàn tất!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (canRcon) {
      try {
        await sendCommand(serverId, 'save-on');
      } catch {
        // ignore
      }
    }
  }

  const stat = fs.statSync(destZip);
  return {
    fileName,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
    worldName,
  };
}

export async function restoreBackup(
  serverId: string,
  fileName: string,
  autoRestart = true
): Promise<{ restored: boolean; restarted: boolean }> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const backupDir = getServerBackupDir(serverId);
  const zipPath = safeResolve(backupDir, path.basename(fileName));
  if (!fs.existsSync(zipPath)) {
    throw new Error('Không tìm thấy file backup.');
  }

  const srv = getServer(serverId);
  const wasRunning = Boolean(srv && (srv.status === 'running' || srv.status === 'starting'));

  if (wasRunning) {
    await stopServer(serverId);
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const cur = getServer(serverId);
      if (!cur || cur.status === 'stopped' || cur.status === 'crashed') break;
    }
  }

  const serverDir = getServerDir(serverId);
  const zip = new (getAdmZip())(zipPath);
  const entries = zip.getEntries();

  // Detect top-level world directories in backup and clean them before restoring
  const topDirs = new Set<string>();
  for (const e of entries) {
    const norm = e.entryName.replace(/\\/g, '/');
    const firstSeg = norm.split('/')[0];
    if (firstSeg && norm.includes('/')) {
      topDirs.add(firstSeg);
    }
  }

  for (const dirName of topDirs) {
    const target = safeResolve(serverDir, dirName);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }

  for (const e of entries) {
    if (e.isDirectory) continue;
    const outPath = assertSafeZipEntry(serverDir, e.entryName);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, e.getData());
  }

  let restarted = false;
  if (wasRunning && autoRestart) {
    await startServer(serverId);
    restarted = true;
  }

  return { restored: true, restarted };
}

export function deleteBackup(serverId: string, fileName: string): void {
  const backupDir = getServerBackupDir(serverId);
  const full = safeResolve(backupDir, path.basename(fileName));
  if (!fs.existsSync(full)) {
    throw new Error('Không tìm thấy file backup.');
  }
  fs.rmSync(full, { force: true });
}

export function getBackupFilePath(serverId: string, fileName: string): string {
  const backupDir = getServerBackupDir(serverId);
  const full = safeResolve(backupDir, path.basename(fileName));
  if (!fs.existsSync(full)) {
    throw new Error('Không tìm thấy file backup.');
  }
  return full;
}

export function getBackupSchedule(serverId: string): BackupSchedule {
  const store = readStore();
  const row = store.backupSchedules[serverId];
  if (!row) {
    return {
      serverId,
      enabled: false,
      cronExpression: '0 3 * * *',
      keepCount: 5,
      lastRunAt: null,
    };
  }
  return { ...row };
}

function applyCronJob(schedule: BackupSchedule): void {
  const existing = activeCronJobs.get(schedule.serverId);
  if (existing) {
    existing.stop();
    activeCronJobs.delete(schedule.serverId);
  }

  if (!schedule.enabled) return;
  if (!cron.validate(schedule.cronExpression)) return;

  const task = cron.schedule(schedule.cronExpression, async () => {
    try {
      await createBackup(schedule.serverId);
      updateStore((st) => {
        if (st.backupSchedules[schedule.serverId]) {
          st.backupSchedules[schedule.serverId].lastRunAt = new Date().toISOString();
        }
      });
    } catch (err) {
      console.error(`[Backup] Lỗi backup định kỳ cho server ${schedule.serverId}:`, err);
    }
  });
  activeCronJobs.set(schedule.serverId, task);
}

export function saveBackupSchedule(
  serverId: string,
  input: { enabled: boolean; cronExpression: string; keepCount: number }
): BackupSchedule {
  if (!cron.validate(input.cronExpression)) {
    throw new Error('Biểu thức cron không hợp lệ (ví dụ: "0 3 * * *" = 3 giờ sáng mỗi ngày, "0 */6 * * *" = mỗi 6 giờ).');
  }
  const keepCount = Math.max(1, Math.min(100, Number(input.keepCount || 5)));

  updateStore((st) => {
    const prev = st.backupSchedules[serverId];
    st.backupSchedules[serverId] = {
      serverId,
      enabled: Boolean(input.enabled),
      cronExpression: input.cronExpression.trim(),
      keepCount,
      lastRunAt: prev?.lastRunAt || null,
    };
  });

  const updated = getBackupSchedule(serverId);
  applyCronJob(updated);
  return updated;
}

export function initAllBackupSchedules(): void {
  const store = readStore();
  for (const sched of Object.values(store.backupSchedules)) {
    if (sched.enabled) {
      applyCronJob(sched);
    }
  }
}
