import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

function resolveAppVersion(): string {
  try {
    const candidates = [
      path.resolve(process.cwd(), 'package.json'),
      path.resolve(__dirname, '../../../package.json'),
      path.resolve(__dirname, '../../package.json'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
        if (parsed.version) return parsed.version;
      }
    }
  } catch {
    // fallback
  }
  return '1.0.0';
}

export const APP_VERSION = resolveAppVersion();
export const USER_AGENT = `MCRiu/${APP_VERSION} (+https://github.com/tranthanh-riu/MCRiu)`;

export interface HashCheck {
  algorithm: 'sha1' | 'sha256' | 'sha512';
  expected: string;
}

export async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...headers,
    },
  });
  if (!res.ok) {
    throw new Error(`Lỗi gọi API (${res.status} ${res.statusText}): ${url}`);
  }
  return (await res.json()) as T;
}

/**
 * Downloads a file safely into `<destPath>.part`, optionally verifies SHA1/SHA256/SHA512 hash,
 * then atomically renames `.part` -> `destPath`.
 */
export async function downloadFile(
  url: string,
  destPath: string,
  onProgress?: (downloadedBytes: number, totalBytes: number | null) => void,
  headers: Record<string, string> = {},
  hashCheck?: HashCheck,
  maxRetries = 3
): Promise<string | null> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await downloadFileOnce(url, destPath, onProgress, headers, hashCheck);
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }
  throw lastErr;
}

async function downloadFileOnce(
  url: string,
  destPath: string,
  onProgress?: (downloadedBytes: number, totalBytes: number | null) => void,
  headers: Record<string, string> = {},
  hashCheck?: HashCheck
): Promise<string | null> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;

  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': USER_AGENT,
      ...headers,
    },
  });
  if (!res.ok || !res.body) {
    throw new Error(`Không thể tải file (${res.status} ${res.statusText}): ${url}`);
  }

  const totalHeader = res.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : null;
  let downloaded = 0;

  const hasher = hashCheck ? crypto.createHash(hashCheck.algorithm) : null;
  const reader = res.body.getReader();
  const writeStream = fs.createWriteStream(partPath);

  const nodeStream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read();
        if (done) {
          this.push(null);
          return;
        }
        const buf = Buffer.from(value);
        if (hasher) hasher.update(buf);
        downloaded += buf.byteLength;
        if (onProgress) {
          onProgress(downloaded, totalBytes);
        }
        this.push(buf);
      } catch (err) {
        this.destroy(err as Error);
      }
    },
  });

  try {
    await pipeline(nodeStream, writeStream);

    let actualHash: string | null = null;
    if (hasher && hashCheck) {
      actualHash = hasher.digest('hex');
      if (actualHash.toLowerCase() !== hashCheck.expected.toLowerCase()) {
        throw new Error(
          `Kiểm tra mã băm ${hashCheck.algorithm.toUpperCase()} thất bại (mong đợi ${hashCheck.expected.slice(
            0,
            12
          )}..., thực tế ${actualHash.slice(0, 12)}...).`
        );
      }
    }

    fs.renameSync(partPath, destPath);
    return actualHash;
  } catch (err) {
    if (fs.existsSync(partPath)) {
      fs.rmSync(partPath, { force: true });
    }
    throw err;
  }
}
