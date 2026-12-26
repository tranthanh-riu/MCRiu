/**
 * Trình hướng dẫn VPS (SSH): kiểm tra kết nối, chuẩn bị VPS (Java, file server) và lưu server vào app.
 */
import { v4 as uuidv4 } from 'uuid';
import { updateStore, type StoredServer } from '../db/store.js';
import { saveServerSecrets, type ServerSecretBundle } from '../db/secrets.js';
import { getServer, type ServerSummary } from '../services/server-manager.js';
import { getRequiredJavaMajor } from '../services/java-service.js';
import { resolveServerDownload, type ServerType } from '../services/version-service.js';
import { friendlySshError, shQuote, SshConnection } from './ssh-connection.js';
import {
  detectJarOnVps,
  downloadServerJarOnVps,
  installJavaOnVps,
  probeVps,
  tryOpenFirewallPort,
  writeInitialFiles,
  type VpsProbe,
} from './ssh-provision.js';
import type { RemoteServerConfig } from './types.js';

export interface SshWizardInput {
  name?: string;
  sshHost: string;
  sshPort?: number;
  sshUser: string;
  sshPassword?: string;
  sshPrivateKey?: string;
  sshPassphrase?: string;
  /** Dấu vân tay người dùng đã xác nhận ở bước kiểm tra */
  sshFingerprint?: string;
  /** Thư mục server trên VPS; được phép bắt đầu bằng ~/ */
  remoteDir: string;
  mode: 'new' | 'existing';
  type?: ServerType;
  mcVersion?: string;
  port?: number;
  maxRamMb?: number;
  eulaAccepted?: boolean;
}

export interface SshCheckItem {
  id: string;
  label: string;
  ok: boolean;
  message: string;
  hint?: string;
}

export interface SshTestResult {
  allOk: boolean;
  checks: SshCheckItem[];
  fingerprint: string | null;
  probe: VpsProbe | null;
  resolvedDir: string | null;
  existingJar: string | null;
}

/** Loại server tạo mới được trên VPS (Forge/NeoForge cần chạy trình cài, để sau) */
export const SSH_NEW_SERVER_TYPES: ServerType[] = ['paper', 'purpur', 'fabric', 'vanilla'];

function connFor(input: SshWizardInput): SshConnection {
  return new SshConnection({
    host: input.sshHost.trim(),
    port: Number(input.sshPort) || 22,
    username: input.sshUser.trim(),
    password: input.sshPassword || undefined,
    privateKey: input.sshPrivateKey || undefined,
    passphrase: input.sshPassphrase || undefined,
    expectedFingerprint: input.sshFingerprint || undefined,
  });
}

export function resolveRemoteDir(dir: string, home: string): string {
  let d = dir.trim().replace(/\\/g, '/');
  if (d === '~' || d.startsWith('~/')) d = `${home.replace(/\/+$/, '')}${d.slice(1)}`;
  if (!d.startsWith('/')) d = `${home.replace(/\/+$/, '')}/${d}`;
  d = d.replace(/\/+/g, '/').replace(/\/$/, '');
  if (d.split('/').includes('..')) throw new Error('Đường dẫn thư mục trên VPS không được chứa "..".');
  if (d === '' || d === '/' || /^\/(bin|boot|dev|etc|lib|lib64|proc|sbin|sys|usr|var)(\/|$)/.test(d)) {
    throw new Error(`Không dùng được thư mục hệ thống "${d || '/'}" để chứa server. Hãy chọn thư mục trong ~/`);
  }
  return d;
}

export async function testSshConnection(input: SshWizardInput): Promise<SshTestResult> {
  const checks: SshCheckItem[] = [];
  const conn = connFor(input);
  let probe: VpsProbe | null = null;
  let resolvedDir: string | null = null;
  let existingJar: string | null = null;
  try {
    probe = await probeVps(conn);
    checks.push({
      id: 'ssh',
      label: `Đăng nhập SSH (${input.sshUser}@${input.sshHost}:${input.sshPort || 22})`,
      ok: true,
      message: `${probe.os} · ${probe.cpus} CPU · ${(probe.memTotalMb / 1024).toFixed(1)} GB RAM${
        probe.diskFreeMb !== null ? ` · trống ${(probe.diskFreeMb / 1024).toFixed(1)} GB` : ''
      }`,
    });
  } catch (err) {
    checks.push({
      id: 'ssh',
      label: `Đăng nhập SSH (${input.sshHost}:${input.sshPort || 22})`,
      ok: false,
      message: friendlySshError(err),
      hint: 'Kiểm tra IP, cổng SSH (thường là 22), tài khoản (thường là root hoặc ubuntu) và mật khẩu / khoá SSH mà nhà cung cấp VPS gửi.',
    });
    await conn.close();
    return { allOk: false, checks, fingerprint: conn.lastFingerprint, probe: null, resolvedDir: null, existingJar: null };
  }

  const tools = probe.hasMkfifo && probe.hasTar && (probe.hasCurl || probe.hasWget);
  checks.push({
    id: 'tools',
    label: 'Công cụ cần thiết trên VPS',
    ok: tools,
    message: tools ? 'Có đủ curl/wget, tar, mkfifo.' : 'Thiếu công cụ để tải Java / file server.',
    hint: tools ? undefined : 'Chạy trên VPS: sudo apt update && sudo apt install -y curl tar coreutils',
  });

  if (probe.memTotalMb > 0 && probe.memTotalMb < 1536) {
    checks.push({
      id: 'ram',
      label: 'RAM của VPS',
      ok: true,
      message: `VPS chỉ có ${probe.memTotalMb} MB RAM: chạy được nhưng sẽ khá lag, nên dùng VPS từ 2 GB trở lên.`,
    });
  }

  try {
    resolvedDir = resolveRemoteDir(input.remoteDir || '~/mcriu-server', probe.home);
    const ls = await conn.exec(`if [ -d ${shQuote(resolvedDir)} ]; then ls -A ${shQuote(resolvedDir)} | head -n 50; echo "__EXISTS__"; fi`);
    const exists = ls.stdout.includes('__EXISTS__');
    const entries = ls.stdout.split(/\r?\n/).filter((l) => l && l !== '__EXISTS__');
    if (input.mode === 'existing') {
      existingJar = exists ? await detectJarOnVps(conn, resolvedDir) : null;
      checks.push({
        id: 'dir',
        label: `Thư mục server: ${resolvedDir}`,
        ok: Boolean(existingJar),
        message: !exists
          ? 'Thư mục không tồn tại trên VPS.'
          : existingJar
          ? `Tìm thấy ${existingJar}${entries.includes('server.properties') ? ' và server.properties' : ''}.`
          : 'Không thấy file .jar để chạy server trong thư mục này.',
        hint: existingJar ? undefined : 'Chọn đúng thư mục chứa file server (.jar), hoặc chọn "Tạo server mới".',
      });
    } else {
      const nonEmpty = exists && entries.some((e) => e !== '.mcriu');
      checks.push({
        id: 'dir',
        label: `Thư mục server: ${resolvedDir}`,
        ok: !nonEmpty,
        message: nonEmpty ? 'Thư mục đã có file. Chọn thư mục trống hoặc dùng "Dùng server có sẵn".' : 'Sẵn sàng tạo server mới.',
      });
    }
  } catch (err) {
    checks.push({ id: 'dir', label: 'Thư mục server', ok: false, message: (err as Error).message });
  }

  await conn.close();
  return {
    allOk: checks.every((c) => c.ok),
    checks,
    fingerprint: conn.lastFingerprint,
    probe,
    resolvedDir,
    existingJar,
  };
}

/**
 * Chuẩn bị VPS rồi lưu server: cài Java, tạo/nhận server, thử mở cổng tường lửa.
 * onProgress nhận các dòng mô tả để hiện cho người dùng.
 */
export async function createSshServer(
  input: SshWizardInput,
  onProgress: (msg: string) => void = () => {}
): Promise<{ server: ServerSummary; notes: string[] }> {
  if (!input.sshFingerprint) throw new Error('Hãy bấm "Kiểm tra kết nối" và xác nhận dấu vân tay VPS trước.');
  if (input.mode === 'new' && !input.eulaAccepted) throw new Error('Bạn cần đồng ý Minecraft EULA để tạo server mới.');
  const port = Number(input.port) || 25565;
  const conn = connFor(input);
  const notes: string[] = [];
  try {
    onProgress('Đang kết nối VPS...');
    const probe = await probeVps(conn);
    const dir = resolveRemoteDir(input.remoteDir || '~/mcriu-server', probe.home);

    let type: ServerType = input.type || 'paper';
    const mcVersion = (input.mcVersion || '').trim();
    if (!mcVersion) throw new Error('Chưa chọn phiên bản Minecraft.');
    let jarFile: string;
    let loaderVersion: string | null = null;

    if (input.mode === 'new') {
      if (!SSH_NEW_SERVER_TYPES.includes(type)) {
        throw new Error('Tạo mới trên VPS hiện hỗ trợ Paper, Purpur, Fabric và Vanilla.');
      }
      onProgress(`Đang tìm file server ${type} ${mcVersion}...`);
      const dl = await resolveServerDownload(type, mcVersion);
      onProgress('Đang tải file server lên VPS (VPS tự tải trực tiếp)...');
      await downloadServerJarOnVps(conn, probe, dir, dl.downloadUrl, dl.hashCheck, 'server.jar');
      await writeInitialFiles(conn, dir, port);
      jarFile = 'server.jar';
      loaderVersion = dl.loaderVersion ?? null;
    } else {
      const jar = await detectJarOnVps(conn, dir);
      if (!jar) throw new Error(`Không thấy file .jar trong ${dir} trên VPS.`);
      jarFile = jar;
      if (input.type) type = input.type;
    }

    const major = await getRequiredJavaMajor(mcVersion);
    onProgress(`Đang chuẩn bị Java ${major} trên VPS...`);
    const javaPath = await installJavaOnVps(conn, probe, major, onProgress);

    onProgress('Đang kiểm tra tường lửa...');
    notes.push(await tryOpenFirewallPort(conn, port));

    const maxRam = Math.max(512, Math.round(Number(input.maxRamMb) || Math.min(4096, Math.max(1024, probe.memTotalMb - 768))));
    const id = uuidv4().slice(0, 8);
    const remote: RemoteServerConfig = {
      host: input.sshHost.trim(),
      sshHost: input.sshHost.trim(),
      sshPort: Number(input.sshPort) || 22,
      sshUser: input.sshUser.trim(),
      remoteDir: dir,
      sshHostFingerprint: input.sshFingerprint,
      sshJavaPath: javaPath,
    };
    const secrets: ServerSecretBundle = {};
    if (input.sshPassword) secrets.filePassword = input.sshPassword;
    if (input.sshPrivateKey) secrets.sshPrivateKey = input.sshPrivateKey;
    if (input.sshPassphrase) secrets.sshPassphrase = input.sshPassphrase;
    saveServerSecrets(id, secrets);

    const now = new Date().toISOString();
    const record: StoredServer = {
      id,
      name: (input.name || `VPS ${input.sshHost}`).trim(),
      kind: 'ssh',
      remote,
      type,
      mcVersion,
      loaderVersion,
      jarFile,
      minRamMb: Math.min(1024, maxRam),
      maxRamMb: maxRam,
      port,
      javaPath: null,
      jvmArgs: '',
      autoRestart: false,
      eulaAccepted: true,
      rootDir: null,
      createdAt: now,
      updatedAt: now,
    };
    updateStore((st) => {
      st.servers.push(record);
    });
    onProgress('Xong! Server trên VPS đã sẵn sàng.');
    return { server: getServer(id)!, notes };
  } catch (err) {
    throw new Error(friendlySshError(err));
  } finally {
    await conn.close();
  }
}
