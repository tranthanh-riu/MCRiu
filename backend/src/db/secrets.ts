import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureDataDirs, getDataDir } from '../config.js';
import { deleteSetting, getSetting, readStore, updateStore } from './store.js';

export interface ServerSecretBundle {
  rconPassword?: string;
  filePassword?: string;
  sshPassword?: string;
  sshPrivateKey?: string;
  sshPassphrase?: string;
  pterodactylApiKey?: string;
}

interface EncryptedSecretFile {
  format: 'electron-safe-storage' | 'aes-256-gcm';
  entries: Record<string, string>;
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

let electronSafeStorage: SafeStorageLike | null = null;

export function registerSafeStorage(storage: SafeStorageLike | null): void {
  electronSafeStorage = storage;
}

function getSecretsFilePath(): string {
  return path.join(getDataDir(), 'secrets.enc.json');
}

function getFallbackKey(): Buffer {
  ensureDataDirs();
  const keyPath = path.join(getDataDir(), '.secret_key');
  if (fs.existsSync(keyPath)) {
    return Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex'), { mode: 0o600 });
  return key;
}

function encryptString(plain: string): { format: 'electron-safe-storage' | 'aes-256-gcm'; cipherB64: string } {
  if (electronSafeStorage && electronSafeStorage.isEncryptionAvailable()) {
    return {
      format: 'electron-safe-storage',
      cipherB64: electronSafeStorage.encryptString(plain).toString('base64'),
    };
  }
  const key = getFallbackKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'aes-256-gcm',
    cipherB64: Buffer.concat([iv, tag, enc]).toString('base64'),
  };
}

function decryptString(format: 'electron-safe-storage' | 'aes-256-gcm', cipherB64: string): string {
  const buf = Buffer.from(cipherB64, 'base64');
  if (format === 'electron-safe-storage') {
    if (!electronSafeStorage || !electronSafeStorage.isEncryptionAvailable()) {
      throw new Error('Electron safeStorage không khả dụng để giải mã thông tin đăng nhập.');
    }
    return electronSafeStorage.decryptString(buf);
  }
  const key = getFallbackKey();
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function readEncryptedFile(): EncryptedSecretFile {
  const filePath = getSecretsFilePath();
  if (!fs.existsSync(filePath)) {
    return {
      format: electronSafeStorage?.isEncryptionAvailable() ? 'electron-safe-storage' : 'aes-256-gcm',
      entries: {},
    };
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as EncryptedSecretFile;
  } catch {
    return {
      format: electronSafeStorage?.isEncryptionAvailable() ? 'electron-safe-storage' : 'aes-256-gcm',
      entries: {},
    };
  }
}

function writeEncryptedFile(data: EncryptedSecretFile): void {
  ensureDataDirs();
  const filePath = getSecretsFilePath();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export function saveServerSecrets(serverId: string, bundle: ServerSecretBundle): void {
  const file = readEncryptedFile();
  const existing = getServerSecrets(serverId);
  const merged: ServerSecretBundle = { ...existing };
  for (const [k, v] of Object.entries(bundle)) {
    if (v !== undefined && v !== '') {
      (merged as Record<string, string>)[k] = v;
    }
  }
  const enc = encryptString(JSON.stringify(merged));
  file.format = enc.format;
  file.entries[serverId] = enc.cipherB64;
  writeEncryptedFile(file);
}

export function getServerSecrets(serverId: string): ServerSecretBundle {
  const file = readEncryptedFile();
  const cipherB64 = file.entries[serverId];
  if (!cipherB64) return {};
  try {
    const plain = decryptString(file.format, cipherB64);
    return JSON.parse(plain) as ServerSecretBundle;
  } catch {
    return {};
  }
}

export function deleteServerSecrets(serverId: string): void {
  const file = readEncryptedFile();
  if (file.entries[serverId]) {
    delete file.entries[serverId];
    writeEncryptedFile(file);
  }
}

/**
 * Returns safe boolean flags for UI (NEVER returns secret values).
 */
export function getServerSecretFlags(serverId: string): {
  hasRconPassword: boolean;
  hasFilePassword: boolean;
  hasSshPassword: boolean;
  hasSshPrivateKey: boolean;
  hasPterodactylApiKey: boolean;
} {
  const s = getServerSecrets(serverId);
  return {
    hasRconPassword: Boolean(s.rconPassword),
    hasFilePassword: Boolean(s.filePassword),
    hasSshPassword: Boolean(s.sshPassword),
    hasSshPrivateKey: Boolean(s.sshPrivateKey),
    hasPterodactylApiKey: Boolean(s.pterodactylApiKey),
  };
}

// ==================== CurseForge API Key (mã hoá bằng Electron safeStorage) ====================

const CURSEFORGE_KEY_PLAIN = 'curseforge_api_key';
const CURSEFORGE_KEY_ENC = 'curseforge_api_key_enc';

function makeSafeStorageUnavailableError(): Error & { code: string } {
  const err = new Error(
    'Hệ thống mã hoá bảo mật (safeStorage) không khả dụng nên không thể lưu CurseForge API key an toàn.'
  ) as Error & { code: string };
  err.code = 'SAFE_STORAGE_UNAVAILABLE';
  return err;
}

/**
 * Lưu CurseForge API key dạng đã mã hoá bằng Electron safeStorage.
 * Truyền chuỗi rỗng sẽ xoá key. Nếu safeStorage không khả dụng -> báo lỗi, KHÔNG lưu chữ thường.
 */
export function setCurseforgeKey(rawKey: string): void {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    updateStore((store) => {
      delete store.settings[CURSEFORGE_KEY_ENC];
      delete store.settings[CURSEFORGE_KEY_PLAIN];
    });
    return;
  }
  if (!electronSafeStorage || !electronSafeStorage.isEncryptionAvailable()) {
    throw makeSafeStorageUnavailableError();
  }
  const cipherB64 = electronSafeStorage.encryptString(trimmed).toString('base64');
  updateStore((store) => {
    store.settings[CURSEFORGE_KEY_ENC] = cipherB64;
    delete store.settings[CURSEFORGE_KEY_PLAIN];
  });
}

/** Đọc CurseForge API key đã giải mã (chỉ dùng nội bộ backend, KHÔNG gửi sang renderer). */
export function getCurseforgeKey(): string {
  const enc = getSetting(CURSEFORGE_KEY_ENC, '').trim();
  if (enc) {
    if (!electronSafeStorage || !electronSafeStorage.isEncryptionAvailable()) {
      return '';
    }
    try {
      return electronSafeStorage.decryptString(Buffer.from(enc, 'base64')).trim();
    } catch {
      return '';
    }
  }
  // Tạm đọc bản chữ thường cũ nếu bước chuyển đổi chưa chạy thành công
  return getSetting(CURSEFORGE_KEY_PLAIN, '').trim();
}

/** Kiểm tra đã có CurseForge API key hay chưa (an toàn để gửi sang UI). */
export function hasCurseforgeKey(): boolean {
  const enc = getSetting(CURSEFORGE_KEY_ENC, '').trim();
  if (enc) return true;
  return Boolean(getSetting(CURSEFORGE_KEY_PLAIN, '').trim());
}

/**
 * Chuyển key CurseForge cũ dạng chữ thường sang dạng đã mã hoá rồi xoá bản chữ thường khỏi store.json.
 * Nếu safeStorage không khả dụng hoặc lỗi -> giữ nguyên bản cũ và ném lỗi để lần sau thử lại.
 */
export function migratePlaintextCurseforgeKey(): boolean {
  const store = readStore();
  const hasPlainProp = Object.prototype.hasOwnProperty.call(store.settings, CURSEFORGE_KEY_PLAIN);
  if (!hasPlainProp) return false;

  const plain = (store.settings[CURSEFORGE_KEY_PLAIN] || '').trim();
  if (!plain) {
    deleteSetting(CURSEFORGE_KEY_PLAIN);
    return false;
  }

  if (!electronSafeStorage || !electronSafeStorage.isEncryptionAvailable()) {
    throw makeSafeStorageUnavailableError();
  }

  const cipherB64 = electronSafeStorage.encryptString(plain).toString('base64');
  updateStore((st) => {
    st.settings[CURSEFORGE_KEY_ENC] = cipherB64;
    delete st.settings[CURSEFORGE_KEY_PLAIN];
  });
  return true;
}
