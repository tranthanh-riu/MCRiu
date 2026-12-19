import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDataDirs } from '../config.js';

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    ensureDataDirs();
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    initSchema(dbInstance);
  }
  return dbInstance;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      mc_version TEXT NOT NULL,
      loader_version TEXT,
      jar_file TEXT NOT NULL,
      min_ram_mb INTEGER NOT NULL DEFAULT 1024,
      max_ram_mb INTEGER NOT NULL DEFAULT 2048,
      port INTEGER NOT NULL DEFAULT 25565,
      java_path TEXT,
      jvm_args TEXT DEFAULT '',
      auto_restart INTEGER NOT NULL DEFAULT 0,
      eula_accepted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS backup_schedules (
      server_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      cron_expression TEXT NOT NULL DEFAULT '0 3 * * *',
      keep_count INTEGER NOT NULL DEFAULT 5,
      last_run_at TEXT,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS installed_addons (
      server_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      addon_id TEXT,
      name TEXT,
      source TEXT NOT NULL DEFAULT 'upload',
      project_id TEXT,
      project_slug TEXT,
      version_id TEXT,
      version_number TEXT,
      icon_url TEXT,
      display_order INTEGER NOT NULL DEFAULT 0,
      group_name TEXT DEFAULT '',
      sha512 TEXT,
      installed_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (server_id, file_name),
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS addon_presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      kind TEXT NOT NULL,
      items_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function getSetting(key: string, fallback: string): string {
  const db = getDb();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}

export function setSetting(key: string, value: string): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}
