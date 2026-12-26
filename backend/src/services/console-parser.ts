export type FatalErrorCode =
  | 'PORT_IN_USE'
  | 'OUT_OF_MEMORY'
  | 'UNSUPPORTED_JAVA'
  | 'EULA_REQUIRED'
  | 'MOD_DEPENDENCY'
  | 'MOD_WRONG_MINECRAFT';

export interface ParsedFatalError {
  code: FatalErrorCode;
  message: string;
  suggestJavaMajor?: number;
  missingMods?: string[];
  /** Mod id gây lỗi (MOD_WRONG_MINECRAFT) để giao diện hiện nút "Tắt mod này" */
  badModId?: string;
}

export interface ParsedPluginError {
  plugin: string;
  message: string;
}

export interface ParsedConsoleEffects {
  done?: boolean;
  playerJoined?: string;
  playerLeft?: string;
  playerList?: { online: number; max: number; players: string[] };
  tps?: number;
  fatalError?: ParsedFatalError;
  pluginError?: ParsedPluginError;
  modDependencyLine?: string;
  modDependencyStart?: boolean;
  paperOutdated?: { behind: number };
}

export interface ConsoleParserContext {
  port: number;
  requiredJavaMajor?: number | null;
  capturingModIssue?: boolean;
}

// 1. Chuỗi thoát ANSI có ký tự ESC thật (CSI, OSC, 2-byte ESC) — luôn xoá
const ANSI_ESC_RE = /(?:\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_])/g;
// 2. Mã màu SGR bị mất ký tự ESC (vd: [38;5;11m, [0m) — CHỈ xoá khi dòng có mã reset [0m hoặc [m
// "[m" trần chỉ tính là mã reset khi đứng cuối dòng, trước khoảng trắng hoặc trước mã khác,
// để không bắt nhầm chữ như "[minecraft/PlayerList]" trong log Forge.
const ORPHAN_SGR_RESET_RE = /\[0m(?!\])|\[m(?=$|\s|\[)/;
const ORPHAN_SGR_RE = /\[\d{1,3}(?:;\d{1,3})*m(?!\])|\[m(?=$|\s|\[)/g;

export function stripAnsi(text: string): string {
  let out = text.replace(ANSI_ESC_RE, '');
  if (ORPHAN_SGR_RESET_RE.test(out)) {
    out = out.replace(ORPHAN_SGR_RE, '');
  }
  return out;
}

export type JoinLogIssueCode =
  | 'NOT_WHITELISTED'
  | 'BANNED'
  | 'FAILED_VERIFY_USERNAME'
  | 'OUTDATED_VERSION'
  | 'TIMED_OUT'
  | 'CONNECTION_REFUSED';

export interface ParsedJoinLogIssue {
  code: JoinLogIssueCode;
  playerName?: string;
  rawLine: string;
}

/**
 * Phân tích 1 dòng log console để phát hiện lý do người chơi không vào được server.
 */
export function parseJoinIssueFromLine(rawLine: string): ParsedJoinLogIssue | null {
  const clean = stripAnsi(rawLine).trim();
  if (!clean) return null;

  // Trích tên người chơi nếu có trong dòng log (Disconnecting Name, com.mojang.authlib.GameProfile{...,name=Name}, hoặc "Name lost connection")
  const nameMatch =
    clean.match(/Disconnecting\s+([.*]?[A-Za-z0-9_]{2,16})\b/i) ||
    clean.match(/name=([.*]?[A-Za-z0-9_]{2,16})[,}\s]/i) ||
    clean.match(/:\s+([.*]?[A-Za-z0-9_]{2,16})\s+lost connection:/i);
  const playerName = nameMatch?.[1];

  if (/You are not white-?listed/i.test(clean)) {
    return { code: 'NOT_WHITELISTED', playerName, rawLine: clean };
  }
  if (/You are banned|Banned by an operator/i.test(clean)) {
    return { code: 'BANNED', playerName, rawLine: clean };
  }
  if (/Failed to verify username/i.test(clean)) {
    return { code: 'FAILED_VERIFY_USERNAME', playerName, rawLine: clean };
  }
  if (/Outdated client|Outdated server/i.test(clean)) {
    return { code: 'OUTDATED_VERSION', playerName, rawLine: clean };
  }
  if (/lost connection:\s*Timed out/i.test(clean)) {
    return { code: 'TIMED_OUT', playerName, rawLine: clean };
  }
  if (/Connection refused/i.test(clean)) {
    return { code: 'CONNECTION_REFUSED', playerName, rawLine: clean };
  }
  return null;
}

const PAPER_OUTDATED_RE = /(\d+)\s+(?:release|version|build)s?(?:\(s\))?\s+behind(?:\s+the\s+latest\s+stable\s+release)?/i;

// Paper: [12:34:56 INFO]: Name joined the game
const PAPER_JOIN_LEFT_RE =
  /^\[\d{2}:\d{2}:\d{2}\s+INFO\]:\s+([.*]?[A-Za-z0-9_]{3,16})\s+(joined|left) the game\s*$/;

// Vanilla / Fabric / Forge / NeoForge:
// [12:34:56] [Server thread/INFO]: Name joined the game
// [12:34:56] [Server thread/INFO] [minecraft/PlayerList]: Name joined the game
const VANILLA_JOIN_LEFT_RE =
  /^\[\d{2}:\d{2}:\d{2}\]\s+\[[^\]]+\/INFO\](?:\s+\[[^\]]+\])?:\s+([.*]?[A-Za-z0-9_]{3,16})\s+(joined|left) the game\s*$/;

// `list` command output:
// [12:34:56 INFO]: There are 2 of a max of 20 players online: Steve, .BedrockUser
// [12:34:56] [Server thread/INFO]: There are 0 of a max of 20 players online:
const LIST_OUTPUT_RE =
  /^(?:\[\d{2}:\d{2}:\d{2}\s+INFO\]|\[\d{2}:\d{2}:\d{2}\]\s+\[[^\]]+\/INFO\](?:\s+\[[^\]]+\])?):\s+There are (\d+) of a max of (\d+) players online:\s*(.*)$/i;

// Purpur TPS: "TPS from last 5s, 1m, 5m, 15m: 20.0, 19.5, 19.8, 20.0" (or Vietnamese commas: "20,0, 19,5, 19,8, 20,0")
const PURPUR_TPS_RE =
  /TPS from last 5s,\s*1m,\s*5m,\s*15m:\s*\*?\d+(?:[.,]\d+)?,\s*\*?(\d+(?:[.,]\d+)?)/i;

// Paper / Spigot TPS: "TPS from last 1m, 5m, 15m: *20.0, *20.0, *20.0" or "20,0, 20,0, 20,0"
const PAPER_TPS_RE = /TPS from last 1m,\s*5m,\s*15m:\s*\*?(\d+(?:[.,]\d+)?)/i;

// Java class file major version -> Java major version (e.g. 65 -> Java 21, 69 -> Java 25, 61 -> Java 17, 52 -> Java 8)
function classFileVersionToJavaMajor(classVer: number): number | undefined {
  if (!Number.isFinite(classVer) || classVer < 45) return undefined;
  return classVer - 44;
}

export function buildPortInUseMessage(port: number): string {
  return `Cổng ${port} đang bị chương trình khác dùng (có thể một server Minecraft khác đang chạy). Đổi cổng trong cài đặt server hoặc tắt chương trình đó.`;
}

export function parseConsoleLine(rawLine: string, ctx: ConsoleParserContext): ParsedConsoleEffects {
  const clean = stripAnsi(rawLine).trimEnd();
  const effects: ParsedConsoleEffects = {};

  // 1. Server ready ("Done (...)! For help, type "help"")
  if (/Done \([\d.,]+s\)! For help, type "help"/i.test(clean)) {
    effects.done = true;
  }

  // 2. Real `list` output (primary player list source)
  const listMatch = clean.match(LIST_OUTPUT_RE);
  if (listMatch) {
    const online = Number(listMatch[1]);
    const max = Number(listMatch[2]);
    const namesRaw = listMatch[3]?.trim() || '';
    const players = namesRaw
      ? namesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    effects.playerList = { online, max, players };
  }

  // 3. Strict join/left (anchored at line start; immune to chat/say spoofing; supports Geyser/Floodgate . and * prefixes)
  const joinLeftMatch = clean.match(PAPER_JOIN_LEFT_RE) || clean.match(VANILLA_JOIN_LEFT_RE);
  if (joinLeftMatch) {
    const name = joinLeftMatch[1];
    const action = joinLeftMatch[2];
    if (action === 'joined') effects.playerJoined = name;
    else effects.playerLeft = name;
  }

  // 4. TPS (Purpur 5s/1m/5m/15m first, then Paper 1m/5m/15m; supports both '.' and ',' decimal separators)
  const purpurTps = clean.match(PURPUR_TPS_RE);
  const paperTps = !purpurTps ? clean.match(PAPER_TPS_RE) : null;
  const tpsRaw = purpurTps?.[1] ?? paperTps?.[1];
  if (tpsRaw) {
    const tpsVal = Number(tpsRaw.replace(',', '.'));
    if (Number.isFinite(tpsVal)) {
      effects.tps = Math.min(20, Math.round(tpsVal * 10) / 10);
    }
  }

  // 5. Fatal startup / runtime errors
  if (/FAILED TO BIND TO PORT/i.test(clean) || /Address already in use/i.test(clean)) {
    effects.fatalError = {
      code: 'PORT_IN_USE',
      message: buildPortInUseMessage(ctx.port),
    };
  } else if (/java\.lang\.OutOfMemoryError/i.test(clean)) {
    effects.fatalError = {
      code: 'OUT_OF_MEMORY',
      message: 'Server hết RAM. Tăng RAM tối đa trong cài đặt server.',
    };
  } else if (/UnsupportedClassVersionError/i.test(clean)) {
    const classVerMatch = clean.match(/class file version (\d+)\.\d+/i);
    const parsedJava = classVerMatch ? classFileVersionToJavaMajor(Number(classVerMatch[1])) : undefined;
    const suggestJavaMajor = parsedJava ?? ctx.requiredJavaMajor ?? undefined;
    effects.fatalError = {
      code: 'UNSUPPORTED_JAVA',
      suggestJavaMajor,
      message: suggestJavaMajor
        ? `Phiên bản Java không phù hợp (cần Java ${suggestJavaMajor}). Hãy chọn hoặc tải Java ${suggestJavaMajor} trong Quản lý Java.`
        : 'Phiên bản Java không phù hợp. Hãy chọn hoặc tải đúng phiên bản Java trong Quản lý Java.',
    };
  } else if (/Failed to load eula\.txt/i.test(clean) || /You need to agree to the EULA/i.test(clean)) {
    effects.fatalError = {
      code: 'EULA_REQUIRED',
      message: 'Bạn cần chấp nhận Minecraft EULA trước khi khởi động server.',
    };
  }

  // 5b. Mod Fabric build cho Minecraft bản cũ chạy trên 26.x (hoặc ngược lại):
  //   "Failed to read classTweaker file from mod modernfix" / "... accessWidener file from mod X"
  const wrongMcMatch = clean.match(/Failed to read (?:classTweaker|accessWidener|access widener) file from mod ([A-Za-z0-9_.-]+)/i);
  if (wrongMcMatch) {
    const modId = wrongMcMatch[1];
    effects.fatalError = {
      code: 'MOD_WRONG_MINECRAFT',
      badModId: modId,
      message: `Server dừng vì mod "${modId}" làm cho phiên bản Minecraft khác, không chạy được trên server này. Tắt mod này (hoặc cài bản đúng phiên bản) rồi bật lại server.`,
    };
  }

  // 6. Plugin load/enable errors (non-fatal: server keeps running, warn in Plugin tab)
  const couldNotLoadMatch = clean.match(/Could not load ['"]plugins[\\/]([^'"]+\.jar)['"]/i);
  if (couldNotLoadMatch) {
    effects.pluginError = {
      plugin: couldNotLoadMatch[1],
      message: `Không thể tải plugin ${couldNotLoadMatch[1]}`,
    };
  } else {
    const enablingErrMatch = clean.match(/Error occurred while enabling\s+([^\s(]+)(?:\s+v([^\s(]+))?/i);
    if (enablingErrMatch) {
      effects.pluginError = {
        plugin: enablingErrMatch[1],
        message: `Lỗi khi bật plugin ${enablingErrMatch[1]}${enablingErrMatch[2] ? ` v${enablingErrMatch[2]}` : ''}`,
      };
    }
  }

  // 7. Fabric / Forge / NeoForge missing or incompatible mods
  if (
    /Incompatible mods found!/i.test(clean) ||
    /Missing or unsupported mandatory dependencies:/i.test(clean)
  ) {
    effects.modDependencyStart = true;
    effects.fatalError = {
      code: 'MOD_DEPENDENCY',
      missingMods: [],
      message: 'Phát hiện mod bị thiếu hoặc xung đột phiên bản. Kiểm tra lại các mod trong tab Mod.',
    };
  } else if (ctx.capturingModIssue) {
    // Fabric format:
    //   - Install fabric-api, version 0.100.0 or later.
    //   - Mod 'Lithium' (lithium) 0.14.0 requires version 0.16.0 or later of fabricloader, which is missing!
    // Forge/NeoForge format:
    //   Mod ID: 'geckolib', Requested by: 'alexsmobs', Expected range: '[4.0,)', Actual version: '[MISSING]'
    const forgeModMatch = clean.match(/Mod ID:\s*'([^']+)'/i);
    const fabricInstallMatch = clean.match(/Install\s+([a-zA-Z0-9_-]+)(?:,\s*([^.!]+))?/i);
    const fabricRequiresMatch = clean.match(/requires\s+.*?\bof\s+([a-zA-Z0-9_-]+)/i);
    if (forgeModMatch) {
      effects.modDependencyLine = forgeModMatch[1];
    } else if (fabricInstallMatch) {
      effects.modDependencyLine = fabricInstallMatch[2]
        ? `${fabricInstallMatch[1]} (${fabricInstallMatch[2].trim()})`
        : fabricInstallMatch[1];
    } else if (fabricRequiresMatch) {
      effects.modDependencyLine = fabricRequiresMatch[1];
    }
  }

  // 8. Paper / Purpur outdated version notice (informational only, no auto-update)
  const outdatedMatch = clean.match(PAPER_OUTDATED_RE);
  if (outdatedMatch) {
    const behind = Number(outdatedMatch[1]);
    if (Number.isFinite(behind) && behind > 0) {
      effects.paperOutdated = { behind };
    }
  }

  return effects;
}
