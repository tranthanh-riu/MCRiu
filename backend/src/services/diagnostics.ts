/**
 * Ghi log ra file và gom "báo cáo chẩn đoán" để người dùng gửi khi gặp lỗi trên máy khác.
 * Mọi nội dung đều qua redact() để che khoá bí mật, webhook và tên người dùng Windows.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { getDataDir } from '../config.js';
import { getServerDir, listServers } from './server-manager.js';
import { getPlayitDiagnostics } from './playit-service.js';

const MAX_LOG_BYTES = 1024 * 1024;

export function logDir(): string {
  return path.join(getDataDir(), 'logs');
}
export function appLogPath(): string {
  return path.join(logDir(), 'app.log');
}

/** Che các chuỗi nhạy cảm trước khi ghi ra báo cáo */
export function redact(text: string): string {
  let out = text
    // Discord webhook
    .replace(/https?:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, 'https://discord.com/api/webhooks/***')
    // CurseForge API key dạng bcrypt
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{20,}/g, '***')
    // secret_key = "..." / "secret_key":"..."
    .replace(/(secret[_-]?key["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1***')
    // chuỗi dài giống khoá/token
    .replace(/[A-Za-z0-9_-]{32,}/g, '***')
    // email
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '***@***');
  // tên người dùng Windows trong đường dẫn
  const user = os.userInfo().username;
  if (user && user.length >= 2) {
    out = out.split(`\\Users\\${user}`).join('\\Users\\<user>').split(`/Users/${user}`).join('/Users/<user>');
  }
  return out;
}

let logStream: { write(s: string): void } | null = null;

function rotateIfNeeded(file: string): void {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_LOG_BYTES) {
      fs.renameSync(file, path.join(path.dirname(file), 'app.old.log'));
    }
  } catch {
    // bỏ qua
  }
}

/** Ghi một dòng vào app.log (tự xoay vòng khi quá 1 MB) */
export function writeLogLine(level: string, msg: string): void {
  if (!logStream) return;
  logStream.write(`${new Date().toISOString()} [${level}] ${msg.replace(/\r?\n/g, ' ⏎ ')}\n`);
}

/** Ghi console.log/warn/error của tiến trình chính ra file. Gọi một lần sau khi đặt thư mục dữ liệu. */
export function initFileLog(): void {
  if (logStream) return;
  fs.mkdirSync(logDir(), { recursive: true });
  const file = appLogPath();
  rotateIfNeeded(file);
  let written = 0;
  logStream = {
    write(s: string) {
      try {
        fs.appendFileSync(file, s);
        written += s.length;
        if (written > 64 * 1024) {
          written = 0;
          rotateIfNeeded(file);
        }
      } catch {
        // ổ đầy / bị khoá: bỏ qua, không làm hỏng app
      }
    },
  };
  for (const level of ['log', 'warn', 'error'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      writeLogLine(level.toUpperCase(), format(...args));
    };
  }
  writeLogLine('INFO', '---- MCRiu khởi động ----');
}

function tailFile(file: string, lines: number): string {
  try {
    if (!fs.existsSync(file)) return '(không có)';
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - 256 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString('utf8').split(/\r?\n/).slice(-lines).join('\n');
  } catch (err) {
    return `(không đọc được: ${(err as Error).message})`;
  }
}

function listFiles(dir: string, ext: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).sort();
  } catch {
    return [];
  }
}

function newestFile(dir: string): string | null {
  try {
    const files = fs
      .readdirSync(dir)
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return files[0] ? path.join(dir, files[0].f) : null;
  } catch {
    return null;
  }
}

export interface ReportInfo {
  appVersion: string;
  javaVersions?: string;
}

/** Gom báo cáo chẩn đoán dạng văn bản (đã che thông tin nhạy cảm) */
export async function buildDiagnosticReport(info: ReportInfo): Promise<string> {
  const parts: string[] = [];
  const h = (t: string) => parts.push(`\n===== ${t} =====`);

  parts.push(`MCRiu — báo cáo chẩn đoán`);
  parts.push(`Thời điểm: ${new Date().toISOString()}`);
  parts.push(`Phiên bản app: ${info.appVersion}`);
  parts.push(`Hệ điều hành: ${os.type()} ${os.release()} (${os.arch()})`);
  parts.push(`RAM: ${Math.round(os.totalmem() / 1048576)} MB, trống ${Math.round(os.freemem() / 1048576)} MB, CPU: ${os.cpus().length} luồng`);
  parts.push(`Thư mục dữ liệu: ${getDataDir()}`);
  if (info.javaVersions) parts.push(`Java: ${info.javaVersions}`);

  h('playit');
  try {
    const d = await getPlayitDiagnostics();
    parts.push(JSON.stringify(d.summary, null, 2));
    parts.push('--- log playit.exe (cuối) ---');
    parts.push(d.agentLog.join('\n') || '(trống)');
  } catch (err) {
    parts.push(`(lỗi khi đọc trạng thái playit: ${(err as Error).message})`);
  }

  for (const s of listServers()) {
    h(`Server "${s.name}" (${s.id})`);
    parts.push(
      `Loại: ${s.type} ${s.mcVersion}${s.loaderVersion ? ` (loader ${s.loaderVersion})` : ''} · kind: ${s.kind} · trạng thái: ${s.status} · port: ${s.port} · RAM: ${s.minRamMb}-${s.maxRamMb} MB`
    );
    if (s.lastError) parts.push(`Lỗi gần nhất: ${s.lastError}`);
    if (s.kind && s.kind !== 'local') continue;
    const dir = getServerDir(s.id);
    const mods = listFiles(path.join(dir, 'mods'), '.jar');
    const plugins = listFiles(path.join(dir, 'plugins'), '.jar');
    if (mods.length) parts.push(`Mods (${mods.length}): ${mods.join(', ')}`);
    if (plugins.length) parts.push(`Plugins (${plugins.length}): ${plugins.join(', ')}`);
    parts.push('--- logs/latest.log (80 dòng cuối) ---');
    parts.push(tailFile(path.join(dir, 'logs', 'latest.log'), 80));
    const crash = newestFile(path.join(dir, 'crash-reports'));
    if (crash) {
      parts.push(`--- crash report mới nhất: ${path.basename(crash)} (60 dòng đầu) ---`);
      try {
        parts.push(fs.readFileSync(crash, 'utf8').split(/\r?\n/).slice(0, 60).join('\n'));
      } catch {
        parts.push('(không đọc được)');
      }
    }
  }

  h('Log app (300 dòng cuối)');
  parts.push(tailFile(appLogPath(), 300));

  return redact(parts.join('\n'));
}
