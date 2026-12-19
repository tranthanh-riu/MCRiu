import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { getServerDir, getServerRow, updateServerSettings } from './server-manager.js';
import { getFileAdapter, isRemoteServer } from '../backends/registry.js';
import { validateConfigSyntax } from './addon-service.js';
import { formatFsError, isSymlinkOrJunction, safeResolve, toWinLongPath } from '../utils/path-guard.js';

export interface FileEntryItem {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

const MAX_EDITABLE_BYTES = 2 * 1024 * 1024; // 2 MB

function parsePropertiesText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    result[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
  }
  return result;
}

function applyPropertiesUpdates(existingText: string, updates: Record<string, string>): string {
  const remaining = { ...updates };
  const outLines: string[] = [];
  const lines = existingText ? existingText.split(/\r?\n/) : ['# Minecraft server properties'];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      outLines.push(line);
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) {
      outLines.push(line);
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(remaining, key)) {
      outLines.push(`${key}=${remaining[key]}`);
      delete remaining[key];
    } else {
      outLines.push(line);
    }
  }
  for (const [k, v] of Object.entries(remaining)) {
    outLines.push(`${k}=${v}`);
  }
  return outLines.join('\n') + '\n';
}

export async function listServerFiles(serverId: string, relDir = ''): Promise<{ currentDir: string; entries: FileEntryItem[] }> {
  const adapter = getFileAdapter(serverId);
  const entries = await adapter.list(relDir || '');
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  const normCurrent = (relDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return { currentDir: normCurrent === '.' ? '' : normCurrent, entries };
}

export async function readServerTextFile(
  serverId: string,
  relPath: string
): Promise<{ relativePath: string; content: string; format: 'yaml' | 'toml' | 'json' | 'text' }> {
  const adapter = getFileAdapter(serverId);
  const st = await adapter.stat(relPath);
  if (!st || st.isDirectory) {
    throw new Error('Không tìm thấy file.');
  }
  if (st.sizeBytes > MAX_EDITABLE_BYTES) {
    throw new Error('File quá lớn (> 2 MB) để chỉnh sửa trực tiếp trong trình soạn thảo.');
  }
  const content = await adapter.readText(relPath);
  const lower = relPath.toLowerCase();
  const format = /\.ya?ml$/i.test(lower)
    ? 'yaml'
    : /\.toml$/i.test(lower)
    ? 'toml'
    : /\.json$/i.test(lower)
    ? 'json'
    : 'text';
  return {
    relativePath: relPath.replace(/\\/g, '/').replace(/^\/+/, ''),
    content,
    format,
  };
}

export async function writeServerTextFile(serverId: string, relPath: string, content: string): Promise<{ ok: boolean }> {
  if (/\.(ya?ml|toml|json)$/i.test(relPath)) {
    const check = validateConfigSyntax(relPath, content);
    if (!check.valid) {
      throw new Error(`Lỗi cú pháp: ${check.error}`);
    }
  }
  const adapter = getFileAdapter(serverId);
  await adapter.write(relPath, content);
  return { ok: true };
}

export async function createServerDirectory(serverId: string, relPath: string): Promise<{ ok: boolean }> {
  const adapter = getFileAdapter(serverId);
  await adapter.mkdir(relPath);
  return { ok: true };
}

export async function moveServerPath(serverId: string, fromRel: string, toRel: string): Promise<{ ok: boolean }> {
  const adapter = getFileAdapter(serverId);
  await adapter.rename(fromRel, toRel);
  return { ok: true };
}

export async function deleteServerPath(serverId: string, relPath: string): Promise<{ ok: boolean }> {
  const adapter = getFileAdapter(serverId);
  await adapter.delete(relPath);
  return { ok: true };
}

const activeUploadControllers = new Map<string, AbortController>();

export function cancelActiveFileUpload(serverId: string): boolean {
  const ctrl = activeUploadControllers.get(serverId);
  if (ctrl) {
    ctrl.abort();
    activeUploadControllers.delete(serverId);
    return true;
  }
  return false;
}

export async function copyOsPathsToServerDir(
  serverId: string,
  targetRelDir: string,
  osPaths: string[],
  onProgress?: (p: { percent: number; currentFile: string; copiedFiles: number; totalFiles: number }) => void
): Promise<{ copied: number; skippedJunctions: number; canceled: boolean }> {
  for (const p of osPaths) {
    if (p.toLowerCase().endsWith('.lnk')) {
      throw new Error('Không hỗ trợ kéo thả lối tắt (.lnk). Hãy kéo thả trực tiếp file hoặc thư mục gốc.');
    }
  }

  const row = getServerRow(serverId);
  const isLocal = !row || !isRemoteServer(row);
  const localRootDir = isLocal ? getServerDir(serverId) : '';
  const adapter = getFileAdapter(serverId);
  const prefix = targetRelDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

  // Pre-collect all safe files & dirs (skipping symlinks/junctions and cyclic loops)
  const dirsToCreate: string[] = [];
  const filesToCopy: Array<{ localPath: string; remoteRel: string; sizeBytes: number }> = [];
  const visitedDirs = new Set<string>();
  let skippedJunctions = 0;

  const scan = (rawLocal: string, remoteRel: string, depth: number) => {
    if (depth > 24) return;
    if (isSymlinkOrJunction(rawLocal)) {
      skippedJunctions++;
      return;
    }
    const lp = toWinLongPath(rawLocal);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(lp);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      skippedJunctions++;
      return;
    }
    if (st.isDirectory()) {
      const key = lp.toLowerCase();
      if (visitedDirs.has(key)) return;
      visitedDirs.add(key);
      dirsToCreate.push(remoteRel);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(lp, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isSymbolicLink()) {
          skippedJunctions++;
          continue;
        }
        scan(path.join(rawLocal, e.name), `${remoteRel}/${e.name}`, depth + 1);
      }
    } else if (st.isFile()) {
      filesToCopy.push({ localPath: rawLocal, remoteRel, sizeBytes: st.size });
    }
  };

  for (const srcPath of osPaths) {
    if (!srcPath) continue;
    const baseName = path.basename(srcPath);
    const destRel = prefix ? `${prefix}/${baseName}` : baseName;
    scan(srcPath, destRel, 0);
  }

  if (dirsToCreate.length === 0 && filesToCopy.length === 0) {
    throw new Error('Không tìm thấy file hoặc thư mục hợp lệ để sao chép.');
  }

  const controller = new AbortController();
  activeUploadControllers.set(serverId, controller);
  const createdPartialPaths: string[] = [];
  let copiedFiles = 0;
  let copiedBytes = 0;
  const totalBytes = filesToCopy.reduce((s, f) => s + f.sizeBytes, 0) || 1;
  let lastEmitTs = 0;

  const emitProg = (currentFile: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitTs < 120) return;
    lastEmitTs = now;
    if (onProgress) {
      onProgress({
        percent: Math.min(99, Math.round((copiedBytes / totalBytes) * 100)),
        currentFile,
        copiedFiles,
        totalFiles: filesToCopy.length,
      });
    }
  };

  try {
    for (const d of dirsToCreate) {
      if (controller.signal.aborted) throw new Error('UPLOAD_CANCELED');
      if (isLocal) {
        const destDir = toWinLongPath(safeResolve(localRootDir, d));
        await fs.promises.mkdir(destDir, { recursive: true });
      } else {
        await adapter.mkdir(d);
      }
    }

    for (const f of filesToCopy) {
      if (controller.signal.aborted) throw new Error('UPLOAD_CANCELED');
      emitProg(path.basename(f.localPath));

      if (isLocal) {
        const destAbs = safeResolve(localRootDir, f.remoteRel);
        const destLong = toWinLongPath(destAbs);
        const partLong = `${destLong}.mcpanel.part`;
        await fs.promises.mkdir(path.dirname(destLong), { recursive: true });
        createdPartialPaths.push(partLong);
        try {
          const rs = fs.createReadStream(toWinLongPath(f.localPath), { highWaterMark: 256 * 1024 });
          const ws = fs.createWriteStream(partLong);
          rs.on('data', (chunk) => {
            copiedBytes += chunk.length;
            emitProg(path.basename(f.localPath));
          });
          await pipeline(rs, ws, { signal: controller.signal });
          await fs.promises.rename(partLong, destLong);
          createdPartialPaths.pop();
        } catch (err) {
          await fs.promises.unlink(partLong).catch(() => {});
          if (controller.signal.aborted || (err as Error)?.name === 'AbortError') {
            throw new Error('UPLOAD_CANCELED');
          }
          throw formatFsError(err, path.basename(f.localPath));
        }
      } else {
        await adapter.upload(toWinLongPath(f.localPath), f.remoteRel);
        copiedBytes += f.sizeBytes;
      }
      copiedFiles++;
    }

    if (onProgress) {
      onProgress({ percent: 100, currentFile: '', copiedFiles, totalFiles: filesToCopy.length });
    }
    return { copied: copiedFiles || dirsToCreate.length, skippedJunctions, canceled: false };
  } catch (err) {
    // Clean up any partial files on cancel
    for (const part of createdPartialPaths) {
      await fs.promises.unlink(part).catch(() => {});
    }
    if ((err as Error)?.message === 'UPLOAD_CANCELED') {
      return { copied: copiedFiles, skippedJunctions, canceled: true };
    }
    throw err;
  } finally {
    if (activeUploadControllers.get(serverId) === controller) {
      activeUploadControllers.delete(serverId);
    }
  }
}

export async function downloadServerFileToLocal(serverId: string, relPath: string, localDest: string): Promise<void> {
  const adapter = getFileAdapter(serverId);
  await adapter.download(relPath, localDest);
}

export async function getServerProperties(serverId: string): Promise<Record<string, string>> {
  const adapter = getFileAdapter(serverId);
  if (!(await adapter.exists('server.properties'))) return {};
  const text = await adapter.readText('server.properties');
  return parsePropertiesText(text);
}

export async function saveServerProperties(
  serverId: string,
  updates: Record<string, string>
): Promise<Record<string, string>> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const adapter = getFileAdapter(serverId);

  const sanitized: Record<string, string> = {};
  for (const [k, v] of Object.entries(updates)) {
    const cleanKey = k.trim();
    if (!cleanKey || cleanKey.includes('=') || cleanKey.includes('\n')) continue;
    sanitized[cleanKey] = String(v ?? '').replace(/[\r\n]+/g, ' ');
  }

  const existing = (await adapter.exists('server.properties')) ? await adapter.readText('server.properties') : '';
  const updatedText = applyPropertiesUpdates(existing, sanitized);
  await adapter.write('server.properties', updatedText);

  if (sanitized['server-port'] && (!row.kind || row.kind === 'local')) {
    const portNum = Number(sanitized['server-port']);
    if (Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535 && portNum !== row.port) {
      updateServerSettings(serverId, { port: portNum });
    }
  }

  return parsePropertiesText(updatedText);
}
