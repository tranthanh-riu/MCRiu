/**
 * Simple Voice Chat (mod Fabric/Forge/NeoForge hoặc plugin Paper): phát hiện và chỉnh file cấu hình.
 * Voice chat dùng UDP cổng riêng (mặc định 24454), nên khi mở server qua playit cần một đường hầm UDP
 * thứ hai và ghi địa chỉ playit vào "voice_host" để người chơi biết kết nối thoại tới đâu.
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_VOICE_PORT = 24454;
const JAR_RE = /^voicechat[-_].*\.jar$/i;

export interface VoiceChatInfo {
  installed: boolean;
  /** File cấu hình (có thể chưa tồn tại nếu server chưa chạy lần nào sau khi cài mod) */
  configPath: string | null;
  configExists: boolean;
  port: number;
}

function hasJar(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((f) => JAR_RE.test(f));
  } catch {
    return false;
  }
}

export function readProps(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*([^#!=\s][^=]*?)\s*=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

export function detectVoiceChat(serverDir: string): VoiceChatInfo {
  const inMods = hasJar(path.join(serverDir, 'mods'));
  const inPlugins = hasJar(path.join(serverDir, 'plugins'));
  if (!inMods && !inPlugins) return { installed: false, configPath: null, configExists: false, port: DEFAULT_VOICE_PORT };
  const candidates = [
    path.join(serverDir, 'config', 'voicechat', 'voicechat-server.properties'),
    path.join(serverDir, 'plugins', 'voicechat', 'voicechat-server.properties'),
  ];
  const existing = candidates.find((p) => fs.existsSync(p));
  const configPath = existing ?? (inMods ? candidates[0] : candidates[1]);
  let port = DEFAULT_VOICE_PORT;
  if (existing) {
    const n = Number(readProps(fs.readFileSync(existing, 'utf8')).port);
    // port=-1 nghĩa là dùng chung cổng Minecraft (TCP) → không hỗ trợ qua playit UDP; coi như mặc định
    if (Number.isInteger(n) && n > 0 && n < 65536) port = n;
  }
  return { installed: true, configPath, configExists: !!existing, port };
}

/** Ghi voice_host (giữ nguyên các dòng khác). Trả về true nếu file thay đổi. */
export function writeVoiceHost(configPath: string, host: string): boolean {
  if (!fs.existsSync(configPath)) return false;
  const content = fs.readFileSync(configPath, 'utf8');
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const line = `voice_host=${host}`;
  let next: string;
  if (/^[ \t]*voice_host[ \t]*=.*$/m.test(content)) {
    next = content.replace(/^[ \t]*voice_host[ \t]*=.*$/m, line);
  } else {
    next = content.replace(/\s*$/, '') + eol + line + eol;
  }
  if (next === content) return false;
  fs.writeFileSync(configPath, next, 'utf8');
  return true;
}

export function readVoiceHost(configPath: string): string | null {
  try {
    return readProps(fs.readFileSync(configPath, 'utf8')).voice_host ?? '';
  } catch {
    return null;
  }
}
