import fs from 'node:fs';
import path from 'node:path';

/**
 * Adds the Windows extended-length path prefix (`\\?\`) when needed so paths > 260 chars work reliably.
 */
export function toWinLongPath(p: string): string {
  if (process.platform !== 'win32') return p;
  const resolved = path.resolve(p);
  if (resolved.startsWith('\\\\?\\')) return resolved;
  if (resolved.length < 240) return resolved;
  if (resolved.startsWith('\\\\')) {
    return `\\\\?\\UNC\\${resolved.slice(2)}`;
  }
  return `\\\\?\\${resolved}`;
}

/**
 * Safely checks whether a path is a symlink or Windows NTFS junction without following it.
 */
export function isSymlinkOrJunction(p: string): boolean {
  try {
    const st = fs.lstatSync(toWinLongPath(p));
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Translates common OS filesystem errors (locked file, permission, path too long) into clear Vietnamese messages.
 */
export function formatFsError(err: unknown, targetName?: string): Error {
  const e = err as NodeJS.ErrnoException;
  const label = targetName ? ` "${targetName}"` : '';
  if (e?.code === 'EBUSY' || e?.code === 'EACCES' || e?.code === 'EPERM') {
    return new Error(`File${label} đang bị chương trình khác khóa hoặc không có quyền đọc. Hãy đóng chương trình đang dùng file đó rồi thử lại.`);
  }
  if (e?.code === 'ENOENT') {
    return new Error(`Không tìm thấy file hoặc thư mục${label}.`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Resolves a relative path safely inside a base directory.
 * Throws if the resulting path escapes baseDir (prevents path traversal).
 */
export function safeResolve(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...segments);
  const rel = path.relative(resolvedBase, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Đường dẫn không hợp lệ (phát hiện vượt ra ngoài thư mục cho phép).');
  }
  return target;
}

/**
 * Checks whether a zip entry name is safe to extract under baseDir.
 */
export function assertSafeZipEntry(baseDir: string, entryName: string): string {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.includes('\0')) {
    throw new Error(`Tên file trong zip không an toàn: ${entryName}`);
  }
  return safeResolve(baseDir, normalized);
}
