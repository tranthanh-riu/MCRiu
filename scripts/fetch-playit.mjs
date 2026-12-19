#!/usr/bin/env node
/**
 * Tải playit.exe (bản chính thức có chữ ký số, BSD-2) vào vendor/playit/playit.exe
 * và kiểm tra SHA-256. Không commit file nhị phân 8 MB này lên git.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const PLAYIT_URL = 'https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playit-windows-x86_64-signed.exe';
const EXPECTED_SHA256 = '73839708C9D901DADC34689926CDEFB5A32B7D4520110D37B037680EEE5C94FC';
const DEST_PATH = path.resolve(process.cwd(), 'vendor', 'playit', 'playit.exe');

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex').toUpperCase();
}

async function main() {
  fs.mkdirSync(path.dirname(DEST_PATH), { recursive: true });

  if (fs.existsSync(DEST_PATH)) {
    const existingHash = await sha256File(DEST_PATH);
    if (existingHash === EXPECTED_SHA256) {
      console.log(`[fetch-playit] Đã có vendor/playit/playit.exe đúng SHA-256, bỏ qua.`);
      return;
    }
    console.warn(`[fetch-playit] Hash file cũ không khớp (${existingHash}), tải lại...`);
    fs.rmSync(DEST_PATH, { force: true });
  }

  console.log(`[fetch-playit] Đang tải ${PLAYIT_URL}...`);
  const res = await fetch(PLAYIT_URL, {
    redirect: 'follow',
    headers: { 'User-Agent': 'MCRiu-Build (+https://github.com/tranthanh-riu/MCRiu)' },
  });
  if (!res.ok || !res.body) {
    throw new Error(`Không tải được playit.exe (HTTP ${res.status} ${res.statusText})`);
  }

  const partPath = `${DEST_PATH}.part`;
  const hasher = crypto.createHash('sha256');
  const writeStream = fs.createWriteStream(partPath);
  const reader = res.body.getReader();

  const nodeStream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read();
        if (done) {
          this.push(null);
          return;
        }
        const buf = Buffer.from(value);
        hasher.update(buf);
        this.push(buf);
      } catch (err) {
        this.destroy(err);
      }
    },
  });

  try {
    await pipeline(nodeStream, writeStream);
    const actualHash = hasher.digest('hex').toUpperCase();
    if (actualHash !== EXPECTED_SHA256) {
      fs.rmSync(partPath, { force: true });
      throw new Error(`Sai SHA-256! Mong đợi ${EXPECTED_SHA256}, thực tế ${actualHash}. Đã xoá file.`);
    }
    fs.renameSync(partPath, DEST_PATH);
    console.log(`[fetch-playit] Đã tải xong và xác minh SHA-256 thành công: ${DEST_PATH}`);
  } catch (err) {
    fs.rmSync(partPath, { force: true });
    throw err;
  }
}

main().catch((err) => {
  console.error('[fetch-playit] Lỗi:', err.message || err);
  process.exit(1);
});
