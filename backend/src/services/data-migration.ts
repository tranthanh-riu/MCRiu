import fs from 'node:fs';
import path from 'node:path';

export interface MigrationResult {
  migrated: boolean;
  activeDir: string;
  rewrittenPaths: number;
  error?: string;
}

const DATA_INDICATORS = ['store.json', 'secrets.enc.json', '.secret_key'];
const DATA_DIRS = ['servers', 'runtimes', 'backups'];
const CHROMIUM_SKIP = new Set([
  'Cache',
  'Code Cache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUCache',
  'Local Storage',
  'Network',
  'Session Storage',
  'Shared Dictionary',
  'blob_storage',
  'Crashpad',
  'Dictionaries',
  'Preferences',
  'Local State',
  'lockfile',
]);

function hasDirectoryContent(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

export function hasRealUserData(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const f of DATA_INDICATORS) {
    if (fs.existsSync(path.join(dir, f))) return true;
  }
  for (const d of DATA_DIRS) {
    if (hasDirectoryContent(path.join(dir, d))) return true;
  }
  return false;
}

function movePath(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EACCES') {
      fs.cpSync(src, dest, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

/**
 * Thay thế tiền tố đường dẫn tuyệt đối (oldDir -> newDir), không phân biệt hoa/thường trên Windows.
 */
export function rewritePathPrefix(value: string, oldDir: string, newDir: string): string | null {
  if (!value || typeof value !== 'string') return null;
  const normOld = path.resolve(oldDir);
  const normNew = path.resolve(newDir);
  const normVal = path.resolve(value);

  const isWin = process.platform === 'win32';
  const cmpOld = isWin ? normOld.toLowerCase() : normOld;
  const cmpVal = isWin ? normVal.toLowerCase() : normVal;

  if (cmpVal === cmpOld) return normNew;
  const prefix = cmpOld.endsWith(path.sep) ? cmpOld : cmpOld + path.sep;
  if (cmpVal.startsWith(prefix)) {
    const rel = normVal.slice(normOld.length);
    return normNew + rel;
  }
  return null;
}

function rewriteStorePaths(newDir: string, oldDir: string): number {
  const storePath = path.join(newDir, 'store.json');
  if (!fs.existsSync(storePath)) return 0;
  let count = 0;
  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const data = JSON.parse(raw) as {
      servers?: Array<{ rootDir?: string | null; javaPath?: string | null }>;
      settings?: Record<string, string>;
    };

    if (Array.isArray(data.servers)) {
      for (const srv of data.servers) {
        if (typeof srv.rootDir === 'string' && srv.rootDir) {
          const next = rewritePathPrefix(srv.rootDir, oldDir, newDir);
          if (next) {
            srv.rootDir = next;
            count++;
          }
        }
        if (typeof srv.javaPath === 'string' && srv.javaPath) {
          const next = rewritePathPrefix(srv.javaPath, oldDir, newDir);
          if (next) {
            srv.javaPath = next;
            count++;
          }
        }
      }
    }

    if (data.settings && typeof data.settings === 'object') {
      for (const [k, v] of Object.entries(data.settings)) {
        if (typeof v === 'string' && v) {
          const next = rewritePathPrefix(v, oldDir, newDir);
          if (next) {
            data.settings[k] = next;
            count++;
          }
        }
      }
    }

    if (count > 0) {
      const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmpPath, storePath);
    }
  } catch {
    // Không làm hỏng quá trình chuyển dữ liệu nếu store.json chưa đọc được
  }
  return count;
}

function appendMigrationLog(dir: string, line: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'migration.log'), `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // ignore
  }
}

/**
 * Chuyển dữ liệu người dùng từ thư mục cũ (%APPDATA%\MC Panel) sang thư mục mới (%APPDATA%\MCRiu).
 * Chỉ chạy khi thư mục mới chưa có dữ liệu thật mà thư mục cũ có.
 * Nếu gặp lỗi thì giữ nguyên thư mục cũ để app vẫn dùng được mà không mất dữ liệu.
 */
export function migrateLegacyDataDir(opts: {
  oldDir: string;
  newDir: string;
  log?: (msg: string) => void;
}): MigrationResult {
  const oldDir = path.resolve(opts.oldDir);
  const newDir = path.resolve(opts.newDir);
  const log = opts.log ?? ((msg: string) => console.log(`[Migration] ${msg}`));

  if (oldDir.toLowerCase() === newDir.toLowerCase()) {
    return { migrated: false, activeDir: newDir, rewrittenPaths: 0 };
  }

  if (hasRealUserData(newDir)) {
    return { migrated: false, activeDir: newDir, rewrittenPaths: 0 };
  }

  if (!hasRealUserData(oldDir)) {
    return { migrated: false, activeDir: newDir, rewrittenPaths: 0 };
  }

  try {
    if (!fs.existsSync(newDir)) {
      fs.mkdirSync(path.dirname(newDir), { recursive: true });
      movePath(oldDir, newDir);
    } else {
      // Electron có thể đã tạo sẵn thư mục userData mới chứa các folder cache rỗng
      for (const entry of fs.readdirSync(oldDir)) {
        if (CHROMIUM_SKIP.has(entry)) continue;
        const src = path.join(oldDir, entry);
        const dest = path.join(newDir, entry);
        if (fs.existsSync(dest)) {
          // Nếu thư mục đích đang rỗng (ví dụ servers/ rỗng), xoá rồi chuyển sang
          try {
            if (fs.statSync(dest).isDirectory() && fs.readdirSync(dest).length === 0) {
              fs.rmdirSync(dest);
            } else {
              continue;
            }
          } catch {
            continue;
          }
        }
        movePath(src, dest);
      }
      // Xoá thư mục cũ nếu đã trống hoàn toàn
      try {
        if (fs.readdirSync(oldDir).length === 0) {
          fs.rmdirSync(oldDir);
        }
      } catch {
        // Bỏ qua nếu còn file cache Chromium cũ
      }
    }

    const rewrittenPaths = rewriteStorePaths(newDir, oldDir);
    const msg = `Đã chuyển dữ liệu từ "${oldDir}" sang "${newDir}" (cập nhật ${rewrittenPaths} đường dẫn).`;
    log(msg);
    appendMigrationLog(newDir, msg);
    return { migrated: true, activeDir: newDir, rewrittenPaths };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const msg = `Lỗi chuyển dữ liệu từ "${oldDir}" sang "${newDir}": ${errMsg}. Giữ nguyên thư mục cũ.`;
    log(msg);
    appendMigrationLog(oldDir, msg);
    return { migrated: false, activeDir: oldDir, rewrittenPaths: 0, error: errMsg };
  }
}
