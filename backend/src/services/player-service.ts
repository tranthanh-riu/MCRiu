import { getServer, getServerRow, sendCommand } from './server-manager.js';
import { getFileAdapter } from '../backends/registry.js';
import { getServerProperties, saveServerProperties } from './file-service.js';

export interface WhitelistEntry {
  uuid: string;
  name: string;
}

export interface OpEntry {
  uuid: string;
  name: string;
  level: number;
  bypassesPlayerLimit?: boolean;
}

export interface BanEntry {
  uuid: string;
  name: string;
  created: string;
  source: string;
  expires: string;
  reason: string;
}

export interface PlayersState {
  serverRunning: boolean;
  onlinePlayers: string[];
  maxPlayers: number;
  onlineMode: boolean;
  whitelistEnabled: boolean;
  whitelist: WhitelistEntry[];
  ops: OpEntry[];
  bannedPlayers: BanEntry[];
}

async function readJsonArrayViaAdapter<T>(serverId: string, relPath: string): Promise<T[]> {
  try {
    const adapter = getFileAdapter(serverId);
    if (!(await adapter.exists(relPath))) return [];
    const parsed = JSON.parse(await adapter.readText(relPath));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

async function writeJsonArrayViaAdapter(serverId: string, relPath: string, arr: unknown[]): Promise<void> {
  const adapter = getFileAdapter(serverId);
  await adapter.write(relPath, JSON.stringify(arr, null, 2));
}

function sanitizePlayerName(name: string): string {
  const clean = name.trim();
  if (!/^[A-Za-z0-9_]{2,16}$/.test(clean)) {
    throw new Error('Tên người chơi không hợp lệ (chỉ gồm chữ, số, dấu gạch dưới, dài 2–16 ký tự).');
  }
  return clean;
}

export async function getPlayersState(serverId: string): Promise<PlayersState> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const srv = getServer(serverId)!;

  let props: Record<string, string> = {};
  try {
    props = await getServerProperties(serverId);
  } catch {
    // remote server without file adapter
  }

  return {
    serverRunning: srv.status === 'running',
    onlinePlayers: srv.metrics.players || [],
    maxPlayers: srv.metrics.maxPlayers || Number(props['max-players'] || 20),
    onlineMode: props['online-mode'] !== 'false',
    whitelistEnabled: props['white-list'] === 'true',
    whitelist: await readJsonArrayViaAdapter<WhitelistEntry>(serverId, 'whitelist.json'),
    ops: await readJsonArrayViaAdapter<OpEntry>(serverId, 'ops.json'),
    bannedPlayers: await readJsonArrayViaAdapter<BanEntry>(serverId, 'banned-players.json'),
  };
}

export type PlayerActionType =
  | 'kick'
  | 'ban'
  | 'unban'
  | 'op'
  | 'deop'
  | 'whitelistAdd'
  | 'whitelistRemove'
  | 'whitelistToggle';

export async function performPlayerAction(
  serverId: string,
  action: PlayerActionType,
  playerName?: string,
  reason?: string,
  enabled?: boolean
): Promise<PlayersState> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const srv = getServer(serverId)!;
  const isRunning = srv.status === 'running';
  const canCommand = srv.capabilities.command;
  const cleanReason = (reason || '').replace(/[\r\n]+/g, ' ').trim();

  if (action === 'whitelistToggle') {
    const val = Boolean(enabled);
    try {
      await saveServerProperties(serverId, { 'white-list': val ? 'true' : 'false' });
    } catch {
      // ignore if file adapter not configured
    }
    if (isRunning && canCommand) {
      await sendCommand(serverId, val ? 'whitelist on' : 'whitelist off');
      await new Promise((r) => setTimeout(r, 400));
    }
    return getPlayersState(serverId);
  }

  const name = sanitizePlayerName(playerName || '');

  switch (action) {
    case 'kick': {
      if (!isRunning || !canCommand) throw new Error('Server phải đang chạy và hỗ trợ gửi lệnh mới có thể Kick.');
      await sendCommand(serverId, cleanReason ? `kick ${name} ${cleanReason}` : `kick ${name}`);
      break;
    }

    case 'ban': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, cleanReason ? `ban ${name} ${cleanReason}` : `ban ${name}`);
      } else {
        const list = await readJsonArrayViaAdapter<BanEntry>(serverId, 'banned-players.json');
        if (!list.some((b) => b.name.toLowerCase() === name.toLowerCase())) {
          list.push({
            uuid: '',
            name,
            created: new Date().toISOString(),
            source: 'MCRiu',
            expires: 'forever',
            reason: cleanReason || 'Banned by an operator.',
          });
          await writeJsonArrayViaAdapter(serverId, 'banned-players.json', list);
        }
      }
      break;
    }

    case 'unban': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, `pardon ${name}`);
      } else {
        const list = (await readJsonArrayViaAdapter<BanEntry>(serverId, 'banned-players.json')).filter(
          (b) => b.name.toLowerCase() !== name.toLowerCase()
        );
        await writeJsonArrayViaAdapter(serverId, 'banned-players.json', list);
      }
      break;
    }

    case 'op': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, `op ${name}`);
      } else {
        const list = await readJsonArrayViaAdapter<OpEntry>(serverId, 'ops.json');
        if (!list.some((o) => o.name.toLowerCase() === name.toLowerCase())) {
          list.push({ uuid: '', name, level: 4, bypassesPlayerLimit: false });
          await writeJsonArrayViaAdapter(serverId, 'ops.json', list);
        }
      }
      break;
    }

    case 'deop': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, `deop ${name}`);
      } else {
        const list = (await readJsonArrayViaAdapter<OpEntry>(serverId, 'ops.json')).filter(
          (o) => o.name.toLowerCase() !== name.toLowerCase()
        );
        await writeJsonArrayViaAdapter(serverId, 'ops.json', list);
      }
      break;
    }

    case 'whitelistAdd': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, `whitelist add ${name}`);
      } else {
        const list = await readJsonArrayViaAdapter<WhitelistEntry>(serverId, 'whitelist.json');
        if (!list.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
          list.push({ uuid: '', name });
          await writeJsonArrayViaAdapter(serverId, 'whitelist.json', list);
        }
      }
      break;
    }

    case 'whitelistRemove': {
      if (isRunning && canCommand) {
        await sendCommand(serverId, `whitelist remove ${name}`);
      } else {
        const list = (await readJsonArrayViaAdapter<WhitelistEntry>(serverId, 'whitelist.json')).filter(
          (w) => w.name.toLowerCase() !== name.toLowerCase()
        );
        await writeJsonArrayViaAdapter(serverId, 'whitelist.json', list);
      }
      break;
    }
  }

  if (isRunning) {
    await new Promise((r) => setTimeout(r, 500));
  }
  return getPlayersState(serverId);
}
