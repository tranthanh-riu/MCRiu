import path from 'node:path';

/**
 * Safely resolves a relative path inside a remote POSIX root directory (SFTP/FTP/Pterodactyl).
 * Rejects any path traversal ("..", null bytes, drive prefixes).
 */
export function safeRemotePosixPath(remoteRoot: string, relPath = ''): string {
  const cleanRoot = '/' + remoteRoot.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleanRel.includes('\0') || /^[a-zA-Z]:/.test(cleanRel)) {
    throw new Error('Đường dẫn từ xa không hợp lệ.');
  }
  const normalized = path.posix.normalize(cleanRel === '' || cleanRel === '.' ? '.' : cleanRel);
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error('Đường dẫn không hợp lệ (phát hiện vượt ra ngoài thư mục server).');
  }
  if (normalized === '.') return cleanRoot === '/' ? '/' : cleanRoot;
  return cleanRoot === '/' ? `/${normalized}` : `${cleanRoot}/${normalized}`;
}
