/**
 * Dịch vụ chỉ-đọc phục vụ nút "Mời bạn bè" và "Bạn bè không vào được?" (Tự chẩn đoán).
 * KHÔNG BAO GIỜ tự thay đổi cấu hình server hay bật/tắt dịch vụ.
 */
import { isRemoteServer } from '../backends/registry.js';
import { getLocalAddresses } from './network-info.js';
import { getStatus as getPlayitStatus, pingTunnel as pingPlayitTunnel } from './playit-service.js';
import { getServerProperties } from './file-service.js';
import { getPlayersState } from './player-service.js';
import { detectAuthProtection } from './hybrid-upgrade-service.js';
import { listInstalledAddonsAsync } from './addon-service.js';
import { getServer, getServerRow, getServerSnapshot } from './server-manager.js';
import { parseJoinIssueFromLine, type JoinLogIssueCode } from './console-parser.js';
import type { ServerType } from './version-service.js';

export interface InviteInfo {
  serverName: string;
  mcVersion: string;
  serverType: ServerType;
  serverRunning: boolean;
  playitAddress: string | null;
  lanAddress: string | null;
  onlineMode: boolean;
  hasLoginPlugin: boolean;
  whitelistEnabled: boolean;
  requiresClientMods: boolean;
}

/** Danh sách mod phổ biến chắc chắn chỉ chạy phía server (người chơi không cần cài) */
const KNOWN_SERVER_ONLY_MOD_IDS = new Set([
  'fabric-api',
  'fabric',
  'lithium',
  'ferritecore',
  'krypton',
  'chunky',
  'spark',
  'easyauth',
  'skinrestorer',
  'ledger',
  'luckperms',
  'carpet',
  'servercore',
  'alternate-current',
  'c2me',
  'noisium',
  'starlight',
]);

async function detectRequiresClientMods(serverId: string, serverType: ServerType): Promise<boolean> {
  if (serverType === 'vanilla' || serverType === 'paper' || serverType === 'purpur') {
    return false;
  }
  try {
    const { addons } = await listInstalledAddonsAsync(serverId);
    const enabled = addons.filter((a) => a.enabled);
    if (enabled.length === 0) return false;
    for (const a of enabled) {
      const id = (a.meta?.id || a.projectSlug || '').toLowerCase();
      if (!id || !KNOWN_SERVER_ONLY_MOD_IDS.has(id)) {
        // Không xác định chắc chắn là server-only -> coi như cần mod phía client
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function isEasyAuthHybrid(type: ServerType, pluginName: string | null): boolean {
  return type === 'fabric' && pluginName === 'EasyAuth';
}

export async function getInviteInfo(serverId: string): Promise<InviteInfo> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  if (isRemoteServer(row)) throw new Error('Tính năng mời bạn bè chỉ áp dụng cho server chạy trên máy này.');

  const srv = getServer(serverId)!;
  let props: Record<string, string> = {};
  try {
    props = await getServerProperties(serverId);
  } catch {
    // ignore
  }

  let playitAddress: string | null = null;
  try {
    const st = await getPlayitStatus(serverId);
    if (st.enabled && st.tunnel && !st.tunnel.pending && st.tunnel.address) {
      playitAddress = st.tunnel.address;
    }
  } catch {
    // ignore
  }

  const lanEntry = getLocalAddresses().find((a) => a.kind === 'lan');
  const lanAddress = lanEntry ? (row.port === 25565 ? lanEntry.ip : `${lanEntry.ip}:${row.port}`) : null;
  const auth = await detectAuthProtection(serverId);
  const requiresClientMods = await detectRequiresClientMods(serverId, row.type);

  return {
    serverName: row.name,
    mcVersion: row.mcVersion,
    serverType: row.type,
    serverRunning: srv.status === 'running',
    playitAddress,
    lanAddress,
    // "onlineMode" ở đây nghĩa là CHỈ acc bản quyền vào được. Fabric + EasyAuth giữ online-mode=true
    // nhưng vẫn cho acc crack vào (đăng nhập bằng mật khẩu).
    onlineMode: props['online-mode'] !== 'false' && !isEasyAuthHybrid(row.type, auth.pluginName),
    hasLoginPlugin: auth.protected,
    whitelistEnabled: props['white-list'] === 'true',
    requiresClientMods,
  };
}

export type DiagnosticAccountType = 'premium' | 'cracked' | 'unknown';
export type DiagnosticCheckStatus = 'ok' | 'warn' | 'error';
export type DiagnosticFixAction =
  | 'start-server'
  | 'focus-playit'
  | 'unban'
  | 'whitelist-add'
  | 'open-hybrid'
  | 'open-properties';

export interface DiagnosticCheckItem {
  id: string;
  status: DiagnosticCheckStatus;
  titleKey: string;
  detailKey: string;
  params?: Record<string, string | number>;
  fixAction?: DiagnosticFixAction;
  fixTarget?: string;
}

export interface JoinDiagnosticsResult {
  checks: DiagnosticCheckItem[];
  problemCount: number;
  serverRunning: boolean;
}

const RECENT_LOG_WINDOW_MS = 15 * 60 * 1000;

export async function diagnoseJoinIssues(
  serverId: string,
  opts: { playerName?: string; accountType?: DiagnosticAccountType } = {}
): Promise<JoinDiagnosticsResult> {
  const row = getServerRow(serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  const srv = getServer(serverId)!;
  const playerName = (opts.playerName || '').trim();
  const accountType: DiagnosticAccountType = opts.accountType || 'unknown';
  const checks: DiagnosticCheckItem[] = [];

  // (a) Server đang chạy và đã khởi động xong ("Done")
  if (srv.status === 'running') {
    checks.push({
      id: 'server-running',
      status: 'ok',
      titleKey: 'diag.serverOkTitle',
      detailKey: 'diag.serverOkDesc',
      params: { mc: row.mcVersion },
    });
  } else if (srv.status === 'starting') {
    checks.push({
      id: 'server-running',
      status: 'warn',
      titleKey: 'diag.serverStartingTitle',
      detailKey: 'diag.serverStartingDesc',
    });
  } else {
    checks.push({
      id: 'server-running',
      status: 'error',
      titleKey: 'diag.serverOffTitle',
      detailKey: 'diag.serverOffDesc',
      fixAction: 'start-server',
    });
  }

  // (b) playit: đã bật, agent chạy, tunnel có địa chỉ, đo ping
  try {
    const pst = await getPlayitStatus(serverId);
    if (!pst.enabled) {
      checks.push({
        id: 'playit',
        status: 'warn',
        titleKey: 'diag.playitOffTitle',
        detailKey: 'diag.playitOffDesc',
        fixAction: 'focus-playit',
      });
    } else if (!pst.linked) {
      checks.push({
        id: 'playit',
        status: 'error',
        titleKey: 'diag.playitUnlinkedTitle',
        detailKey: 'diag.playitUnlinkedDesc',
        fixAction: 'focus-playit',
      });
    } else if (!pst.tunnel || pst.tunnel.pending || !pst.tunnel.address) {
      checks.push({
        id: 'playit',
        status: 'warn',
        titleKey: 'diag.playitPendingTitle',
        detailKey: 'diag.playitPendingDesc',
        fixAction: 'focus-playit',
      });
    } else if (srv.status === 'running' && !pst.agentRunning) {
      checks.push({
        id: 'playit',
        status: 'error',
        titleKey: 'diag.playitAgentOffTitle',
        detailKey: 'diag.playitAgentOffDesc',
        fixAction: 'focus-playit',
      });
    } else {
      let pingMs: number | null = null;
      try {
        const p = await pingPlayitTunnel(serverId);
        pingMs = p.ms;
      } catch {
        // ignore
      }
      checks.push({
        id: 'playit',
        status: 'ok',
        titleKey: 'diag.playitOkTitle',
        detailKey: pingMs != null ? 'diag.playitOkPingDesc' : 'diag.playitOkDesc',
        params: { address: pst.tunnel.address, ms: pingMs ?? 0 },
      });
    }
  } catch {
    checks.push({
      id: 'playit',
      status: 'warn',
      titleKey: 'diag.playitOffTitle',
      detailKey: 'diag.playitOffDesc',
      fixAction: 'focus-playit',
    });
  }

  // Đọc players + server.properties (chỉ đọc)
  const players = await getPlayersState(serverId);
  const auth = await detectAuthProtection(serverId);
  const premiumOnly = players.onlineMode && !isEasyAuthHybrid(row.type, auth.pluginName);

  // (c) Kiểm tra tên bạn bè (ban / whitelist)
  if (playerName) {
    const lower = playerName.toLowerCase();
    const isBanned = players.bannedPlayers.some((b) => b.name.toLowerCase() === lower);
    if (isBanned) {
      checks.push({
        id: 'player-banned',
        status: 'error',
        titleKey: 'diag.bannedTitle',
        detailKey: 'diag.bannedDesc',
        params: { name: playerName },
        fixAction: 'unban',
        fixTarget: playerName,
      });
    } else {
      checks.push({
        id: 'player-banned',
        status: 'ok',
        titleKey: 'diag.notBannedTitle',
        detailKey: 'diag.notBannedDesc',
        params: { name: playerName },
      });
    }

    if (players.whitelistEnabled) {
      const inWhitelist = players.whitelist.some((w) => w.name.toLowerCase() === lower);
      const isOp = players.ops.some((o) => o.name.toLowerCase() === lower);
      if (!inWhitelist && !isOp) {
        checks.push({
          id: 'player-whitelist',
          status: 'error',
          titleKey: 'diag.notWhitelistedTitle',
          detailKey: 'diag.notWhitelistedDesc',
          params: { name: playerName },
          fixAction: 'whitelist-add',
          fixTarget: playerName,
        });
      } else {
        checks.push({
          id: 'player-whitelist',
          status: 'ok',
          titleKey: 'diag.whitelistedTitle',
          detailKey: 'diag.whitelistedDesc',
          params: { name: playerName },
        });
      }
    }
  }

  // (d) Acc crack + online-mode=true (KHÔNG tự tắt)
  if (accountType === 'cracked' && premiumOnly) {
    const canHybrid = row.type === 'paper' || row.type === 'purpur' || row.type === 'fabric' || row.type === 'vanilla';
    checks.push({
      id: 'cracked-online-mode',
      status: 'error',
      titleKey: 'diag.crackedBlockedTitle',
      detailKey: canHybrid ? 'diag.crackedBlockedHybridDesc' : 'diag.crackedBlockedPropsDesc',
      fixAction: canHybrid ? 'open-hybrid' : 'open-properties',
    });
  } else if (accountType === 'cracked' && !premiumOnly) {
    checks.push({
      id: 'cracked-online-mode',
      status: 'ok',
      titleKey: 'diag.crackedAllowedTitle',
      detailKey: 'diag.crackedAllowedDesc',
    });
  }

  // (e) Server đầy
  if (srv.status === 'running' && players.maxPlayers > 0 && players.onlinePlayers.length >= players.maxPlayers) {
    checks.push({
      id: 'server-full',
      status: 'error',
      titleKey: 'diag.serverFullTitle',
      detailKey: 'diag.serverFullDesc',
      params: { online: players.onlinePlayers.length, max: players.maxPlayers },
      fixAction: 'open-properties',
    });
  }

  // (f) Đọc log console gần đây (15 phút)
  const snap = getServerSnapshot(serverId);
  if (snap.type === 'init' && snap.logs.length > 0) {
    const cutoff = Date.now() - RECENT_LOG_WINDOW_MS;
    const recentLogs = snap.logs.filter((l) => l.ts >= cutoff);
    const seenCodes = new Set<JoinLogIssueCode>();
    const lowerName = playerName.toLowerCase();

    // Duyệt từ mới nhất về cũ nhất để lấy dấu hiệu gần nhất
    for (let i = recentLogs.length - 1; i >= 0; i--) {
      const parsed = parseJoinIssueFromLine(recentLogs[i].text);
      if (!parsed || seenCodes.has(parsed.code)) continue;
      if (lowerName && parsed.playerName && parsed.playerName.toLowerCase() !== lowerName) {
        continue;
      }
      const who = parsed.playerName || playerName || '';
      // Log cũ nhưng tình trạng đã được sửa (đã thêm whitelist / đã gỡ ban) thì không báo nữa
      if (who) {
        const w = who.toLowerCase();
        if (
          parsed.code === 'NOT_WHITELISTED' &&
          (!players.whitelistEnabled ||
            players.whitelist.some((x) => x.name.toLowerCase() === w) ||
            players.ops.some((x) => x.name.toLowerCase() === w))
        ) {
          continue;
        }
        if (parsed.code === 'BANNED' && !players.bannedPlayers.some((x) => x.name.toLowerCase() === w)) {
          continue;
        }
      }
      seenCodes.add(parsed.code);
      const map: Record<JoinLogIssueCode, { titleKey: string; detailKey: string; fixAction?: DiagnosticFixAction }> = {
        NOT_WHITELISTED: {
          titleKey: 'diag.logNotWhitelistedTitle',
          detailKey: 'diag.logNotWhitelistedDesc',
          fixAction: who ? 'whitelist-add' : undefined,
        },
        BANNED: {
          titleKey: 'diag.logBannedTitle',
          detailKey: 'diag.logBannedDesc',
          fixAction: who ? 'unban' : undefined,
        },
        FAILED_VERIFY_USERNAME: {
          titleKey: 'diag.logVerifyFailedTitle',
          detailKey: 'diag.logVerifyFailedDesc',
          fixAction: row.type === 'forge' || row.type === 'neoforge' ? 'open-properties' : 'open-hybrid',
        },
        OUTDATED_VERSION: {
          titleKey: 'diag.logOutdatedTitle',
          detailKey: 'diag.logOutdatedDesc',
        },
        TIMED_OUT: {
          titleKey: 'diag.logTimedOutTitle',
          detailKey: 'diag.logTimedOutDesc',
        },
        CONNECTION_REFUSED: {
          titleKey: 'diag.logRefusedTitle',
          detailKey: 'diag.logRefusedDesc',
        },
      };
      const entry = map[parsed.code];
      checks.push({
        id: `log-${parsed.code}`,
        status: 'error',
        titleKey: entry.titleKey,
        detailKey: entry.detailKey,
        params: { name: who || '?', mc: row.mcVersion },
        fixAction: entry.fixAction,
        fixTarget: who || undefined,
      });
    }
  }

  const problemCount = checks.filter((c) => c.status === 'error' || c.status === 'warn').length;
  return { checks, problemCount, serverRunning: srv.status === 'running' };
}
