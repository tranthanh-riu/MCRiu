import type { ServerType } from '../types';

export interface InviteMessageInput {
  lang: 'vi' | 'en';
  serverName: string;
  mcVersion: string;
  serverType: ServerType;
  playitAddress: string | null;
  lanAddress: string | null;
  onlineMode: boolean;
  hasLoginPlugin: boolean;
  whitelistEnabled: boolean;
  requiresClientMods: boolean;
}

/**
 * Tạo nội dung tin nhắn "Mời bạn bè" (song ngữ Việt/Anh).
 * KHÔNG BAO GIỜ nhận hay đưa IP công cộng (IP nhà) vào tin nhắn.
 */
export function buildInviteMessage(input: InviteMessageInput): string {
  const {
    lang,
    serverName,
    mcVersion,
    playitAddress,
    lanAddress,
    onlineMode,
    hasLoginPlugin,
    whitelistEnabled,
    requiresClientMods,
  } = input;

  const lines: string[] = [];

  if (lang === 'en') {
    lines.push(`Server: ${serverName} (Minecraft Java ${mcVersion})`);
    if (playitAddress) {
      lines.push(`Address: ${playitAddress}`);
    } else if (lanAddress) {
      lines.push(`Address: ${lanAddress} (same Wi-Fi / LAN only)`);
    } else {
      lines.push('Address: (enable playit or check LAN IP in MC RIU)');
    }
    lines.push('How to join: Minecraft -> Multiplayer -> Add Server -> paste the address.');

    if (onlineMode) {
      lines.push('Account: Official Minecraft account required.');
    } else if (hasLoginPlugin) {
      lines.push('Account: Cracked accounts allowed (type /register <password> on your first join).');
    } else {
      lines.push('Account: Cracked accounts allowed.');
    }

    if (requiresClientMods) {
      lines.push('Mods: This server uses mods — ask the host for the required mod list.');
    }

    if (whitelistEnabled) {
      lines.push('Whitelist: Send your Minecraft username to the host to be added to the whitelist.');
    }
    return lines.join('\n');
  }

  // Tiếng Việt
  lines.push(`Server: ${serverName} (Minecraft Java ${mcVersion})`);
  if (playitAddress) {
    lines.push(`Địa chỉ: ${playitAddress}`);
  } else if (lanAddress) {
    lines.push(`Địa chỉ: ${lanAddress} (chỉ vào được khi dùng chung wifi)`);
  } else {
    lines.push('Địa chỉ: (hãy bật playit hoặc xem địa chỉ LAN trong MC RIU)');
  }
  lines.push('Cách vào: Minecraft -> Multiplayer -> Add Server -> dán địa chỉ.');

  if (onlineMode) {
    lines.push('Tài khoản: Cần acc Minecraft bản quyền.');
  } else if (hasLoginPlugin) {
    lines.push('Tài khoản: Acc crack vào được (gõ /register <mật khẩu> lần đầu).');
  } else {
    lines.push('Tài khoản: Acc crack vào được.');
  }

  if (requiresClientMods) {
    lines.push('Mod: Server dùng mod, hỏi chủ server danh sách mod cần cài.');
  }

  if (whitelistEnabled) {
    lines.push('Whitelist: Báo chủ server tên Minecraft của bạn để được thêm vào danh sách.');
  }

  return lines.join('\n');
}
