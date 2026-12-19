import { v4 as uuidv4 } from 'uuid';
import { updateStore, type StoredServer } from '../db/store.js';
import { saveServerSecrets, type ServerSecretBundle } from '../db/secrets.js';
import { pingMinecraftServer } from '../utils/mc-ping.js';
import { SftpFileAdapter } from './file-adapters/sftp.js';
import { FtpFileAdapter } from './file-adapters/ftp.js';
import { LocalFsAdapter } from './file-adapters/local-fs.js';
import { PterodactylFileAdapter } from './file-adapters/pterodactyl.js';
import { PterodactylClient, type PteroServerItem } from './pterodactyl-client.js';
import type { FileAdapter, RemoteServerConfig, ServerKind } from './types.js';
import { getServer, type ServerSummary } from '../services/server-manager.js';
import type { ServerType } from '../services/version-service.js';

export interface RemoteConnectInput {
  kind: ServerKind;
  name?: string;
  host: string;
  port: number;
  // File transfer
  fileProtocol?: 'sftp' | 'ftp' | 'ftps' | 'none';
  fileHost?: string;
  filePort?: number;
  fileUser?: string;
  filePassword?: string;
  remoteDir?: string;
  // Optional local rootDir (for local loopback RCON tests)
  localRootDir?: string;
  // RCON
  rconEnabled?: boolean;
  rconHost?: string;
  rconPort?: number;
  rconPassword?: string;
  // Pterodactyl / Pelican
  panelUrl?: string;
  panelApiKey?: string;
  panelServerId?: string;
  memoryLimitMb?: number;
  // Optional overrides on create
  type?: ServerType;
  mcVersion?: string;
}

export async function listPterodactylServers(panelUrl: string, apiKey: string): Promise<PteroServerItem[]> {
  if (!panelUrl?.trim() || !apiKey?.trim()) {
    throw new Error('Vui lòng nhập đầy đủ URL Panel và Client API Key (bắt đầu bằng ptlc_).');
  }
  const client = new PterodactylClient(panelUrl, apiKey);
  return client.listServers();
}

export interface ConnectionCheckItem {
  id: string;
  label: string;
  ok: boolean;
  message: string;
  hint?: string;
}

export interface RemoteScanResult {
  type: ServerType;
  mcVersion: string;
  levelName: string;
  maxPlayers: number;
  motd: string;
  pluginsCount: number;
  modsCount: number;
  worlds: string[];
  onlineNow: boolean;
  onlinePlayers: number;
}

function buildTempFileAdapter(input: RemoteConnectInput): FileAdapter | null {
  if (input.kind === 'pterodactyl' && input.panelUrl && input.panelApiKey && input.panelServerId) {
    const client = new PterodactylClient(input.panelUrl, input.panelApiKey);
    return new PterodactylFileAdapter(client, input.panelServerId);
  }
  if (input.fileProtocol === 'none' && input.localRootDir) {
    return new LocalFsAdapter(input.localRootDir);
  }
  if (!input.fileProtocol || input.fileProtocol === 'none' || !input.fileHost) {
    return null;
  }
  if (input.fileProtocol === 'sftp') {
    return new SftpFileAdapter({
      host: input.fileHost,
      port: input.filePort || 22,
      username: input.fileUser || '',
      password: input.filePassword || '',
      remoteDir: input.remoteDir || '/',
    });
  }
  return new FtpFileAdapter({
    host: input.fileHost,
    port: input.filePort || 21,
    username: input.fileUser || '',
    password: input.filePassword || '',
    secure: input.fileProtocol === 'ftps',
    remoteDir: input.remoteDir || '/',
  });
}

function parsePropertiesText(text: string): Record<string, string> {
  const res: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    res[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return res;
}

export async function testRemoteConnection(input: RemoteConnectInput): Promise<{
  allOk: boolean;
  checks: ConnectionCheckItem[];
}> {
  const checks: ConnectionCheckItem[] = [];

  if (input.kind === 'pterodactyl') {
    const client = new PterodactylClient(input.panelUrl || '', input.panelApiKey || '');
    const serverId = input.panelServerId || '';

    try {
      const res = await client.getResources(serverId);
      checks.push({
        id: 'ptero-api',
        label: `Pterodactyl Client API (${serverId})`,
        ok: true,
        message: `Kết nối thành công — trạng thái: ${res.currentState}, RAM: ${Math.round(res.memoryBytes / 1024 / 1024)} MB`,
      });
    } catch (err) {
      checks.push({
        id: 'ptero-api',
        label: 'Pterodactyl Client API',
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        hint: 'Kiểm tra lại URL panel (https://...) và Client API Key (Account → API Credentials, bắt đầu bằng ptlc_).',
      });
    }

    try {
      const wsAuth = await client.getWebsocketAuth(serverId);
      checks.push({
        id: 'ptero-ws',
        label: 'Console Realtime WebSocket',
        ok: Boolean(wsAuth.socket && wsAuth.token),
        message: 'Lấy token WebSocket thành công.',
      });
    } catch (err) {
      checks.push({
        id: 'ptero-ws',
        label: 'Console Realtime WebSocket',
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      const files = await client.listFiles(serverId, '/');
      checks.push({
        id: 'ptero-files',
        label: 'Quản lý File (Files API)',
        ok: true,
        message: `Truy cập thư mục gốc thành công (${files.length} mục).`,
      });
    } catch (err) {
      checks.push({
        id: 'ptero-files',
        label: 'Quản lý File (Files API)',
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }

    return { allOk: checks.every((c) => c.ok), checks };
  }

  // 1. Minecraft Server Ping
  const ping = await pingMinecraftServer(input.host, Number(input.port || 25565), 3000);
  if (ping) {
    checks.push({
      id: 'ping',
      label: `Ping game (${input.host}:${input.port || 25565})`,
      ok: true,
      message: `Đang online (${ping.onlinePlayers}/${ping.maxPlayers} người chơi${ping.versionName ? `, ${ping.versionName}` : ''})`,
    });
  } else {
    checks.push({
      id: 'ping',
      label: `Ping game (${input.host}:${input.port || 25565})`,
      ok: false,
      message: 'Không phản hồi ping (server có thể đang tắt hoặc sai cổng game).',
      hint: 'Nếu server đang tắt, bạn vẫn có thể tiếp tục kết nối FTP/SFTP.',
    });
  }

  // 2. File transfer (SFTP / FTP / FTPS)
  const adapter = buildTempFileAdapter(input);
  if (adapter) {
    try {
      const entries = await adapter.list('');
      const hasProps = entries.some((e) => e.name === 'server.properties');
      checks.push({
        id: 'files',
        label: `Kết nối ${(input.fileProtocol || 'sftp').toUpperCase()} (${input.fileHost || 'local'})`,
        ok: true,
        message: `Đăng nhập thành công (${entries.length} mục${hasProps ? ', tìm thấy server.properties' : ''}).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let hint = 'Kiểm tra lại địa chỉ host, cổng, tên đăng nhập và mật khẩu.';
      if (/ECONNREFUSED/i.test(msg)) hint = 'Cổng SFTP/FTP chưa mở hoặc sai cổng (SFTP mặc định 22/2022, FTP mặc định 21).';
      else if (/auth|login|530|password/i.test(msg)) hint = 'Sai tên đăng nhập hoặc mật khẩu FTP/SFTP.';
      else if (/timeout|ETIMEDOUT/i.test(msg)) hint = 'Hết thời gian kết nối — kiểm tra tường lửa hoặc địa chỉ host.';
      checks.push({
        id: 'files',
        label: `Kết nối ${(input.fileProtocol || 'sftp').toUpperCase()}`,
        ok: false,
        message: msg,
        hint,
      });
    } finally {
      if (adapter.close) await adapter.close().catch(() => {});
    }
  }

  // 3. RCON check
  if (input.rconEnabled) {
    const rconHost = input.rconHost || input.host;
    const rconPort = Number(input.rconPort || 25575);
    try {
      const { Rcon } = await import('rcon-client');
      const rcon = await Rcon.connect({
        host: rconHost,
        port: rconPort,
        password: input.rconPassword || '',
        timeout: 6000,
      });
      const reply = await rcon.send('list');
      await rcon.end().catch(() => {});
      checks.push({
        id: 'rcon',
        label: `RCON (${rconHost}:${rconPort})`,
        ok: true,
        message: `Kết nối RCON thành công${reply ? ` (${reply.replace(/§[0-9a-fk-or]/gi, '').trim()})` : ''}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let hint = 'Kiểm tra lại cổng RCON và mật khẩu rcon.password.';
      if (/ECONNREFUSED/i.test(msg)) {
        hint = 'RCON chưa được bật hoặc chưa mở cổng. Trong server.properties hãy đặt enable-rcon=true, rcon.port=25575, rcon.password=... rồi restart server.';
      } else if (/auth|password/i.test(msg)) {
        hint = 'Sai mật khẩu RCON (kiểm tra dòng rcon.password trong server.properties).';
      }
      checks.push({
        id: 'rcon',
        label: `RCON (${rconHost}:${rconPort})`,
        ok: false,
        message: msg,
        hint,
      });
    }
  }

  // Consider overall OK if at least files or rcon succeeded (ping can be offline when server is stopped)
  const criticalChecks = checks.filter((c) => c.id !== 'ping');
  const allOk = criticalChecks.length > 0 ? criticalChecks.every((c) => c.ok) : checks.every((c) => c.ok);
  return { allOk, checks };
}

export async function scanRemoteServer(input: RemoteConnectInput): Promise<RemoteScanResult> {
  const ping = await pingMinecraftServer(input.host, Number(input.port || 25565), 2500);
  let type: ServerType = 'paper';
  let mcVersion = '';
  let levelName = 'world';
  let maxPlayers = ping?.maxPlayers || 20;
  let motd = '';
  let pluginsCount = 0;
  let modsCount = 0;
  const worlds: string[] = [];

  if (ping?.versionName) {
    const verMatch = ping.versionName.match(/(\d+\.\d+(?:\.\d+)?)/);
    if (verMatch) mcVersion = verMatch[1];
    const lowerV = ping.versionName.toLowerCase();
    if (lowerV.includes('purpur')) type = 'purpur';
    else if (lowerV.includes('paper')) type = 'paper';
    else if (lowerV.includes('fabric')) type = 'fabric';
    else if (lowerV.includes('neoforge')) type = 'neoforge';
    else if (lowerV.includes('forge')) type = 'forge';
  }

  const adapter = buildTempFileAdapter(input);
  if (adapter) {
    try {
      const rootEntries = await adapter.list('');
      const names = new Set(rootEntries.map((e) => e.name.toLowerCase()));

      if (names.has('server.properties')) {
        const propsText = await adapter.readText('server.properties');
        const props = parsePropertiesText(propsText);
        if (props['level-name']) levelName = props['level-name'];
        if (props['max-players']) maxPlayers = Number(props['max-players']) || maxPlayers;
        if (props.motd) motd = props.motd;
      }

      // Detect server type via remote files
      if (names.has('.fabric') || names.has('fabric-server-launcher.properties')) {
        type = 'fabric';
      } else if (rootEntries.some((e) => e.name.toLowerCase().startsWith('purpur'))) {
        type = 'purpur';
      } else if (rootEntries.some((e) => e.name.toLowerCase().startsWith('paper')) || names.has('plugins')) {
        type = 'paper';
      } else if (names.has('mods')) {
        type = 'fabric';
      }

      // Count plugins & mods
      if (names.has('plugins')) {
        const pList = await adapter.list('plugins').catch(() => []);
        pluginsCount = pList.filter((e) => !e.isDirectory && /\.(jar|jar\.disabled)$/i.test(e.name)).length;
      }
      if (names.has('mods')) {
        const mList = await adapter.list('mods').catch(() => []);
        modsCount = mList.filter((e) => !e.isDirectory && /\.(jar|jar\.disabled)$/i.test(e.name)).length;
      }

      // Detect worlds
      for (const e of rootEntries) {
        if (!e.isDirectory || e.name.endsWith('_nether') || e.name.endsWith('_the_end')) continue;
        if (['plugins', 'mods', 'config', 'logs', 'libraries', 'versions', 'cache'].includes(e.name.toLowerCase())) continue;
        if (await adapter.exists(`${e.name}/level.dat`).catch(() => false)) {
          worlds.push(e.name);
        }
      }

      // Fallback MC version from versions/ dir
      if (!mcVersion && names.has('versions')) {
        const vList = await adapter.list('versions').catch(() => []);
        const vDir = vList.find((e) => e.isDirectory && /^\d+\.\d+/.test(e.name));
        if (vDir) mcVersion = vDir.name;
      }
    } finally {
      if (adapter.close) await adapter.close().catch(() => {});
    }
  }

  return {
    type,
    mcVersion: mcVersion || '1.21.4',
    levelName,
    maxPlayers,
    motd,
    pluginsCount,
    modsCount,
    worlds,
    onlineNow: Boolean(ping),
    onlinePlayers: ping?.onlinePlayers || 0,
  };
}

export async function createRemoteServer(input: RemoteConnectInput): Promise<ServerSummary> {
  if (!input.host?.trim()) throw new Error('Địa chỉ host không được để trống.');
  const id = uuidv4().slice(0, 8);
  const name = (input.name || input.host).trim();

  const remoteConfig: RemoteServerConfig =
    input.kind === 'pterodactyl'
      ? {
          host: input.host.trim(),
          panelUrl: (input.panelUrl || '').trim().replace(/\/+$/, ''),
          panelServerId: (input.panelServerId || '').trim(),
        }
      : {
          host: input.host.trim(),
          fileProtocol: input.fileProtocol || 'none',
          fileHost: input.fileHost?.trim() || input.host.trim(),
          filePort: Number(input.filePort || (input.fileProtocol === 'sftp' ? 22 : 21)),
          fileUser: input.fileUser?.trim() || '',
          remoteDir: input.remoteDir?.trim() || '/',
          rconEnabled: Boolean(input.rconEnabled),
          rconHost: input.rconHost?.trim() || input.host.trim(),
          rconPort: Number(input.rconPort || 25575),
        };

  // Store ONLY encrypted secrets in secrets.enc.json (NEVER in store.json!)
  const secrets: ServerSecretBundle = {};
  if (input.rconPassword) secrets.rconPassword = input.rconPassword;
  if (input.filePassword) secrets.filePassword = input.filePassword;
  if (input.panelApiKey) secrets.pterodactylApiKey = input.panelApiKey;
  saveServerSecrets(id, secrets);

  const nowIso = new Date().toISOString();
  const record: StoredServer = {
    id,
    name,
    kind: input.kind,
    remote: remoteConfig,
    type: input.type || 'paper',
    mcVersion: input.mcVersion || '1.21.4',
    loaderVersion: null,
    jarFile: '',
    minRamMb: 0,
    maxRamMb: Number(input.memoryLimitMb || 0),
    port: Number(input.port || 25565),
    javaPath: null,
    jvmArgs: '',
    autoRestart: false,
    eulaAccepted: true,
    rootDir: input.localRootDir || null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  updateStore((st) => {
    st.servers.push(record);
  });

  return getServer(id)!;
}
