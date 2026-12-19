import path from 'node:path';
import fs from 'node:fs';

let activeDataDir = path.resolve(process.env.MC_DATA_DIR || path.join(process.cwd(), 'data'));

export function setDataDir(dir: string): void {
  activeDataDir = path.resolve(dir);
  ensureDataDirs();
}

export function getDataDir(): string {
  return activeDataDir;
}

export function getServersDir(): string {
  return path.join(activeDataDir, 'servers');
}

export function getRuntimesDir(): string {
  return path.join(activeDataDir, 'runtimes');
}

export function getBackupsDir(): string {
  return path.join(activeDataDir, 'backups');
}

export function getStorePath(): string {
  return path.join(activeDataDir, 'store.json');
}

export function ensureDataDirs(): void {
  for (const dir of [getDataDir(), getServersDir(), getRuntimesDir(), getBackupsDir()]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
