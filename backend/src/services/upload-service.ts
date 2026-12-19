import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { DATA_DIR, ensureDataDirs } from '../config.js';
import { getSetting } from '../db/database.js';

export interface UploadSession {
  id: string;
  fileName: string;
  totalSize: number;
  receivedBytes: number;
  tempPath: string;
  createdAt: number;
}

const sessions = new Map<string, UploadSession>();

function getUploadTempDir(): string {
  ensureDataDirs();
  const dir = path.join(DATA_DIR, 'uploads_tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getMaxUploadSizeMb(): number {
  return Number(getSetting('max_upload_mb', '500'));
}

export function initChunkedUpload(
  fileName: string,
  totalSize: number,
  allowedExtensions: string[]
): { uploadId: string; maxUploadMb: number } {
  const cleanName = path.basename(fileName).replace(/[\0<>:"/\\|?*]/g, '_');
  const lower = cleanName.toLowerCase();
  const validExt = allowedExtensions.some((ext) => lower.endsWith(ext));
  if (!validExt) {
    throw new Error(`Định dạng file không hợp lệ. Chỉ chấp nhận: ${allowedExtensions.join(', ')}`);
  }

  const maxMb = getMaxUploadSizeMb();
  const maxBytes = maxMb * 1024 * 1024;
  if (totalSize > maxBytes) {
    throw new Error(`File vượt quá giới hạn dung lượng cho phép (${maxMb} MB). Bạn có thể tăng giới hạn trong Cài đặt Panel.`);
  }

  // Clean stale sessions older than 2 hours
  const now = Date.now();
  for (const [id, sess] of sessions.entries()) {
    if (now - sess.createdAt > 2 * 60 * 60 * 1000) {
      if (fs.existsSync(sess.tempPath)) fs.rmSync(sess.tempPath, { force: true });
      sessions.delete(id);
    }
  }

  const id = uuidv4();
  const tempPath = path.join(getUploadTempDir(), `${id}_${cleanName}`);
  fs.writeFileSync(tempPath, Buffer.alloc(0));

  sessions.set(id, {
    id,
    fileName: cleanName,
    totalSize,
    receivedBytes: 0,
    tempPath,
    createdAt: now,
  });

  return { uploadId: id, maxUploadMb: maxMb };
}

export function appendUploadChunk(uploadId: string, chunk: Buffer): { receivedBytes: number; totalSize: number } {
  const sess = sessions.get(uploadId);
  if (!sess) {
    throw new Error('Phiên upload không tồn tại hoặc đã hết hạn.');
  }

  const maxBytes = getMaxUploadSizeMb() * 1024 * 1024;
  if (sess.receivedBytes + chunk.length > maxBytes) {
    abortUpload(uploadId);
    throw new Error(`File vượt quá giới hạn dung lượng cho phép (${getMaxUploadSizeMb()} MB).`);
  }

  fs.appendFileSync(sess.tempPath, chunk);
  sess.receivedBytes += chunk.length;
  return { receivedBytes: sess.receivedBytes, totalSize: sess.totalSize };
}

export function consumeCompletedUpload(uploadId: string): { fileName: string; tempPath: string; size: number } {
  const sess = sessions.get(uploadId);
  if (!sess) {
    throw new Error('Phiên upload không tồn tại hoặc đã hết hạn.');
  }
  sessions.delete(uploadId);
  return {
    fileName: sess.fileName,
    tempPath: sess.tempPath,
    size: sess.receivedBytes,
  };
}

export function abortUpload(uploadId: string): void {
  const sess = sessions.get(uploadId);
  if (sess) {
    if (fs.existsSync(sess.tempPath)) {
      fs.rmSync(sess.tempPath, { force: true });
    }
    sessions.delete(uploadId);
  }
}
