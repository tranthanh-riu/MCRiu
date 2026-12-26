/**
 * playit.gg: cho bạn bè vào server qua Internet mà không cần mở port, không lộ IP thật.
 *
 * - playit.exe (bản chính thức, có chữ ký số, giấy phép BSD-2) được đóng gói sẵn trong bộ cài.
 * - Panel tự làm phần liên kết (claim) và tạo đường hầm qua API của playit; playit.exe chỉ
 *   việc chạy ngầm để chuyển kết nối. Một tiến trình playit phục vụ mọi server.
 * - playit.exe chạy kiểu "portable" và đọc khoá từ %LOCALAPPDATA%\playit_gg\playit.toml.
 *   Khi panel là bên tạo ra thư mục đó, panel để lại file đánh dấu OWNED_MARKER để trình
 *   gỡ cài đặt biết được phép xoá; playit cài riêng của người dùng thì không đụng vào.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { getSetting, setSetting } from '../db/store.js';
import { getServer, getServerDir, getServerRow, listServers, onAnyServerEvent } from './server-manager.js';
import { detectVoiceChat, readVoiceHost, writeVoiceHost } from './voice-chat.js';

const API_BASE = 'https://api.playit.gg';
/**
 * Phiên bản playit.exe đóng gói kèm app (phải khớp scripts/fetch-playit.mjs).
 * Khai đúng định dạng của agent chính thức ("playit X.Y.Z"): playit.gg dùng nó để kiểm tra phiên bản agent,
 * khai "MCRiu 1.0.0" như trước bị coi là agent quá cũ (AgentVersionTooOld).
 */
export const PLAYIT_AGENT_VERSION = 'playit 2.1.1';
const CLAIM_TIMEOUT_MS = 10 * 60_000;
export const OWNED_MARKER = '.mcpanel-owned';

// ---------- đường dẫn ----------

let binaryPath: string | null = null;
/** Electron main báo vị trí playit.exe (resources/playit khi đã đóng gói, vendor/playit khi dev) */
export function setPlayitBinaryPath(p: string): void {
  binaryPath = p;
}

function configDir(): string {
  const base = process.env.PLAYIT_CONFIG_DIR_OVERRIDE // chỉ dùng cho test
    || process.env.LOCALAPPDATA
    || path.join(os.homedir(), 'AppData', 'Local');
  return process.env.PLAYIT_CONFIG_DIR_OVERRIDE ? base : path.join(base, 'playit_gg');
}
function secretFile(): string {
  return path.join(configDir(), 'playit.toml');
}

// ---------- khoá bí mật ----------

export function parseSecretFile(content: string): string | null {
  const trimmed = content.trim();
  if (/^[0-9a-f]+$/i.test(trimmed) && trimmed.length % 2 === 0) return trimmed;
  const m = /^\s*secret_key\s*=\s*["']([0-9a-fA-F]+)["']\s*$/m.exec(content);
  return m ? m[1] : null;
}

function readSecret(): string | null {
  try {
    return parseSecretFile(fs.readFileSync(secretFile(), 'utf8'));
  } catch {
    return null;
  }
}

function writeSecret(secret: string): void {
  const dir = configDir();
  const existed = fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  // Chỉ đánh dấu "của MCRiu" khi chính app tạo ra thư mục này
  if (!existed || fs.existsSync(path.join(dir, OWNED_MARKER))) {
    fs.writeFileSync(path.join(dir, OWNED_MARKER), 'Tạo bởi MCRiu. Gỡ MCRiu sẽ xoá thư mục này.\r\n');
  }
  fs.writeFileSync(secretFile(), `secret_key = "${secret}"\n`, { mode: 0o600 });
}

// ---------- gọi API ----------

export class PlayitApiError extends Error {
  constructor(public readonly kind: string, message: string) {
    super(message);
  }
}

/** playit.gg trả 429 → ngừng gọi API một lúc (mọi lệnh gọi trong lúc này báo lỗi ngay, không gửi đi) */
let rateLimitedUntil = 0;
const RATE_MSG = 'playit.gg đang giới hạn yêu cầu, thử lại sau ít phút.';

/** Gọi API playit.gg, ghi lỗi (và các thao tác tạo/xoá) vào log app để chẩn đoán */
async function api<T>(apiPath: string, body: unknown, secret?: string | null): Promise<T> {
  const skippedForRate = Date.now() < rateLimitedUntil;
  try {
    const data = await apiRaw<T>(apiPath, body, secret);
    if (/\/tunnels\/(create|delete)|\/claim\/exchange/.test(apiPath)) console.log(`[playit api] ${apiPath} OK`);
    return data;
  } catch (err) {
    if (!skippedForRate) {
      const kind = err instanceof PlayitApiError ? err.kind : 'unknown';
      console.warn(`[playit api] ${apiPath} lỗi (${kind}): ${(err as Error).message}`);
    }
    throw err;
  }
}

async function apiRaw<T>(apiPath: string, body: unknown, secret?: string | null): Promise<T> {
  if (Date.now() < rateLimitedUntil) throw new PlayitApiError('rate', RATE_MSG);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (secret) headers.Authorization = `Agent-Key ${secret.trim()}`;
  let res: Response;
  try {
    res = await fetch(API_BASE + apiPath, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new PlayitApiError('network', `Không kết nối được playit.gg (${(err as Error).message}). Kiểm tra mạng.`);
  }
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after'));
    rateLimitedUntil = Date.now() + (Number.isFinite(after) && after > 0 ? Math.min(after, 600) * 1000 : 60_000);
    throw new PlayitApiError('rate', RATE_MSG);
  }
  const text = await res.text();
  let json: { status?: string; data?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new PlayitApiError('bad', `playit.gg trả về dữ liệu lạ (HTTP ${res.status}).`);
  }
  if (json.status === 'success') return json.data as T;
  if (json.status === 'fail') throw new PlayitApiError('fail', String(typeof json.data === 'string' ? json.data : JSON.stringify(json.data)));
  const e = (json.data ?? {}) as { type?: string; message?: unknown };
  const msg = typeof e.message === 'string' ? e.message : JSON.stringify(e.message ?? json);
  throw new PlayitApiError(e.type === 'auth' ? 'auth' : 'error', msg);
}

interface AgentTunnel {
  id: string;
  name: string | null;
  port: { from: number; to: number };
  proto: string;
  local_ip: string;
  local_port: number;
  tunnel_type: string | null;
  assigned_domain: string;
  custom_domain: string | null;
  disabled: unknown;
}
interface AgentRunData {
  agent_id: string;
  account_status: string;
  tunnels: AgentTunnel[];
  pending: Array<{ id: string; name: string | null; tunnel_type: string | null; is_disabled: boolean }>;
}

function rundata(secret: string): Promise<AgentRunData> {
  return api<AgentRunData>('/agents/rundata', {}, secret);
}

// ---------- liên kết (claim) ----------

interface ClaimState {
  code: string;
  url: string;
  state: 'waiting' | 'approved' | 'rejected' | 'expired' | 'error';
  message?: string;
  startedAt: number;
}
let claim: ClaimState | null = null;
let claimLoop: Promise<void> | null = null;

/** Bắt đầu liên kết: trả về link để mở trình duyệt. Gọi lại khi đang chờ thì trả về link cũ. */
export function startLink(): { url: string } {
  if (claim && claim.state === 'waiting' && Date.now() - claim.startedAt < CLAIM_TIMEOUT_MS) {
    return { url: claim.url };
  }
  const code = crypto.randomBytes(5).toString('hex');
  claim = { code, url: `https://playit.gg/claim/${code}`, state: 'waiting', startedAt: Date.now() };
  const mine = claim;
  claimLoop = runClaim(mine).catch((err) => {
    if (claim === mine && mine.state === 'waiting') {
      mine.state = 'error';
      mine.message = (err as Error).message;
    }
  });
  return { url: mine.url };
}

export function cancelLink(): void {
  if (claim && claim.state === 'waiting') claim.state = 'expired';
  claim = null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runClaim(c: ClaimState): Promise<void> {
  while (claim === c && c.state === 'waiting') {
    if (Date.now() - c.startedAt > CLAIM_TIMEOUT_MS) {
      c.state = 'expired';
      return;
    }
    let setup: string;
    try {
      setup = await api<string>('/claim/setup', { code: c.code, agent_type: 'self-managed', version: PLAYIT_AGENT_VERSION });
    } catch (err) {
      if (err instanceof PlayitApiError && err.kind === 'fail' && /Expired/i.test(err.message)) {
        c.state = 'expired';
        return;
      }
      await sleep(2000);
      continue;
    }
    if (setup === 'UserRejected') {
      c.state = 'rejected';
      return;
    }
    if (setup === 'UserAccepted') break;
    await sleep(1500);
  }
  if (claim !== c || c.state !== 'waiting') return;
  for (;;) {
    try {
      const { secret_key } = await api<{ secret_key: string }>('/claim/exchange', { code: c.code });
      writeSecret(secret_key);
      c.state = 'approved';
      void refreshAfterLink();
      return;
    } catch (err) {
      if (err instanceof PlayitApiError && err.kind === 'fail' && /Rejected/i.test(err.message)) {
        c.state = 'rejected';
        return;
      }
      if (Date.now() - c.startedAt > CLAIM_TIMEOUT_MS || claim !== c) {
        c.state = 'expired';
        return;
      }
      await sleep(2000);
    }
  }
}

/** Chờ vòng liên kết đang chạy (chỉ dùng cho test) */
export function _waitClaimLoop(): Promise<void> {
  return claimLoop ?? Promise.resolve();
}

/**
 * Chạy tạm playit.exe để agent vừa liên kết kết nối lần đầu: playit.gg ghi nhận phiên bản agent
 * (tránh AgentVersionTooOld) và trang "Agent Setup" trên web không còn báo "Agent is offline".
 */
let AFTER_LINK_WARMUP_MS = 30_000;
function warmUpAgent(ms: number): void {
  warmupCount++;
  syncProcess();
  setTimeout(() => {
    warmupCount--;
    syncProcess();
  }, ms).unref?.();
}

async function refreshAfterLink(): Promise<void> {
  warmUpAgent(AFTER_LINK_WARMUP_MS);
  // Server nào đã bật "mở cho bạn bè" và đang chạy thì tạo đường hầm + chạy playit luôn
  for (const id of enabledServerIds()) {
    try {
      await ensureTunnel(id);
    } catch {
      // trạng thái lỗi sẽ hiện ở getStatus
    }
  }
  syncProcess();
}

// ---------- cấu hình theo server ----------

interface ServerTunnelPref {
  enabled: boolean;
  tunnelId?: string;
  localPort?: number;
  /** Đường hầm UDP cho mod Simple Voice Chat */
  voiceTunnelId?: string;
  voiceLocalPort?: number;
  /** Giá trị voice_host app đã ghi vào cấu hình mod (để gỡ ra khi tắt playit) */
  voiceHostWritten?: string;
}
function readPrefs(): Record<string, ServerTunnelPref> {
  try {
    return JSON.parse(getSetting('playit.servers', '{}')) as Record<string, ServerTunnelPref>;
  } catch {
    return {};
  }
}
function writePrefs(p: Record<string, ServerTunnelPref>): void {
  setSetting('playit.servers', JSON.stringify(p));
}
function readPendingDeletes(): string[] {
  try {
    const arr = JSON.parse(getSetting('playit.pendingDeletes', '[]'));
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  } catch {
    return [];
  }
}
function writePendingDeletes(ids: string[]): void {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  setSetting('playit.pendingDeletes', JSON.stringify(unique));
}
function addPendingDelete(tunnelId: string): void {
  const list = readPendingDeletes();
  if (!list.includes(tunnelId)) {
    list.push(tunnelId);
    writePendingDeletes(list);
  }
}
function isManagedTunnelName(name: string | null | undefined): boolean {
  return typeof name === 'string' && (name.startsWith('MCRiu - ') || name.startsWith('MC Panel - '));
}
function isTunnelNotFoundError(err: unknown): boolean {
  return err instanceof PlayitApiError && /TunnelNotFound/i.test(err.message);
}
function enabledServerIds(): string[] {
  return Object.entries(readPrefs())
    .filter(([id, v]) => v.enabled && getServer(id))
    .map(([id]) => id);
}

// ---------- xoá đường hầm & dọn đường hầm mồ côi ----------

const CLEANUP_INTERVAL_MS = 10 * 60_000;
const RECENTLY_CREATED_TTL_MS = 5 * 60_000;
let lastCleanupAt = 0;
let cleanupInFlight = false;
let ensureInFlight = 0;
const recentlyCreated = new Map<string, number>();

function isRecentlyCreated(tunnelId: string): boolean {
  const now = Date.now();
  for (const [id, at] of recentlyCreated) {
    if (now - at >= RECENTLY_CREATED_TTL_MS) recentlyCreated.delete(id);
  }
  const at = recentlyCreated.get(tunnelId);
  return at !== undefined && now - at < RECENTLY_CREATED_TTL_MS;
}

function isTunnelActiveInPrefs(tunnelId: string): boolean {
  const existingServerIds = new Set(listServers().map((s) => s.id));
  const prefs = readPrefs();
  for (const [sid, pref] of Object.entries(prefs)) {
    if (existingServerIds.has(sid) && (pref.tunnelId === tunnelId || pref.voiceTunnelId === tunnelId)) {
      return true;
    }
  }
  return false;
}

/** Chỉ dùng cho unit test: đặt lại cache & đồng hồ giới hạn dọn dẹp */
export function _resetPlayitStateForTest(): void {
  cachedRun = null;
  lastCleanupAt = 0;
  cleanupInFlight = false;
  ensureInFlight = 0;
  recentlyCreated.clear();
  lastError = null;
  processError = null;
  claim = null;
  rateLimitedUntil = 0;
  ensureByServer.clear();
  WARMUP_RETRY_MS = 10_000;
  AFTER_LINK_WARMUP_MS = 30_000;
  warmupCount = 0;
  lastAutoEnsure.clear();
  AUTO_ENSURE_GAP_MS = 60_000;
  serverOnOverrideForTest = null;
  tunnelProblems.clear();
}

/** Chỉ dùng cho test: rút ngắn thời gian chờ giữa các lần thử lại */
export function _setWarmupRetryMsForTest(ms: number): void {
  WARMUP_RETRY_MS = ms;
}

/**
 * Xoá 1 đường hầm trên playit.gg.
 * Trả về true nếu đã xoá xong (kể cả TunnelNotFound), false nếu lỗi mạng/tạm thời cần thử lại.
 */
async function tryDeleteRemoteTunnel(tunnelId: string, secret: string): Promise<boolean> {
  try {
    await api('/tunnels/delete', { tunnel_id: tunnelId }, secret);
    return true;
  } catch (err) {
    if (isTunnelNotFoundError(err)) return true;
    return false;
  }
}

/**
 * Gọi sau khi xoá server khỏi app: xoá đường hầm playit tương ứng trên playit.gg (nếu có).
 * Lỗi mạng sẽ đưa tunnelId vào 'playit.pendingDeletes' để thử lại sau.
 */
export async function onServerDeleted(serverId: string): Promise<void> {
  const prefs = readPrefs();
  const pref = prefs[serverId];
  const tunnelId = pref?.tunnelId;
  const voiceTunnelId = pref?.voiceTunnelId;

  if (pref) {
    delete prefs[serverId];
    writePrefs(prefs);
  }

  if (tunnelId) {
    const secret = readSecret();
    if (secret) {
      const ok = await tryDeleteRemoteTunnel(tunnelId, secret);
      if (ok) {
        console.log(`[playit] Đã xoá đường hầm của server đã xoá (${serverId}): ${tunnelId}`);
      } else {
        addPendingDelete(tunnelId);
      }
    }
  }
  if (voiceTunnelId) {
    const secret = readSecret();
    if (secret && !(await tryDeleteRemoteTunnel(voiceTunnelId, secret))) addPendingDelete(voiceTunnelId);
  }
  voiceProblems.delete(serverId);
  voiceRestartNeeded.delete(serverId);

  cachedRun = null;
  syncProcess();
}

/**
 * Dọn đường hầm mồ côi (giới hạn tối đa 1 lần mỗi 10 phút):
 * 1. Thử xoá lại các mục trong playit.pendingDeletes.
 * 2. Với mỗi đường hầm của agent này (tunnels + pending) có tên bắt đầu bằng "MCRiu - " hoặc "MC Panel - "
 *    nhưng không khớp tunnelId của server nào còn tồn tại → xoá và ghi log.
 *    KHÔNG đụng vào đường hầm có tên khác (người dùng tự tạo trên web).
 */
export async function cleanupOrphanTunnels(existingRun?: AgentRunData, force = false): Promise<void> {
  const secret = readSecret();
  if (!secret) return;
  if (cleanupInFlight || ensureInFlight > 0) return;
  if (!force && lastCleanupAt > 0 && Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;

  cleanupInFlight = true;
  lastCleanupAt = Date.now();
  let deletedAny = false;
  try {
    // 1. Thử xoá lại các đường hầm bị lỗi mạng trước đó
    const pending = readPendingDeletes();
    if (pending.length > 0) {
      const stillPending: string[] = [];
      for (const tid of pending) {
        if (isRecentlyCreated(tid) || isTunnelActiveInPrefs(tid)) continue;
        const ok = await tryDeleteRemoteTunnel(tid, secret);
        if (ok) {
          deletedAny = true;
          console.log(`[playit] Đã xoá đường hầm chờ xoá (pendingDeletes): ${tid}`);
        } else {
          stillPending.push(tid);
        }
      }
      writePendingDeletes(stillPending);
    }

    if (ensureInFlight > 0) return;

    // 2. Lấy rundata nếu chưa có, rồi tìm đường hầm mồ côi do MCRiu/MC Panel tạo
    let run = existingRun;
    if (!run) {
      try {
        run = await getRunData(secret, 0);
      } catch {
        return;
      }
    }

    const candidates: Array<{ id: string; name: string | null }> = [
      ...run.tunnels.map((t) => ({ id: t.id, name: t.name })),
      ...run.pending.map((t) => ({ id: t.id, name: t.name })),
    ];

    for (const t of candidates) {
      if (ensureInFlight > 0) break;
      if (!isManagedTunnelName(t.name)) continue;
      if (isRecentlyCreated(t.id)) continue;
      // Đọc lại prefs và danh sách server NGAY trước khi xoá từng đường hầm
      if (isTunnelActiveInPrefs(t.id)) continue;
      const ok = await tryDeleteRemoteTunnel(t.id, secret);
      if (ok) {
        deletedAny = true;
        console.log(`[playit] Đã xoá đường hầm mồ côi: "${t.name}" (${t.id})`);
      } else {
        addPendingDelete(t.id);
      }
    }
  } finally {
    if (deletedAny) cachedRun = null;
    cleanupInFlight = false;
  }
}

// ---------- đường hầm ----------

let lastError: string | null = null;
/** Lỗi của tiến trình playit.exe (tách riêng để chạy lại playit.exe không xoá mất lỗi tạo đường hầm) */
let processError: string | null = null;
let cachedRun: { at: number; data: AgentRunData } | null = null;

async function getRunData(secret: string, maxAgeMs = 4000): Promise<AgentRunData> {
  if (cachedRun && Date.now() - cachedRun.at < maxAgeMs) return cachedRun.data;
  const data = await rundata(secret);
  cachedRun = { at: Date.now(), data };
  return data;
}

/**
 * Tạo đường hầm. Agent mới liên kết mà playit.exe chưa kết nối lần nào thì playit chưa biết phiên bản agent
 * và trả "AgentVersionTooOld". Khi đó chạy tạm playit.exe để nó kết nối và báo phiên bản, rồi thử lại.
 */
async function createTunnel(body: Record<string, unknown>, secret: string): Promise<{ id: string }> {
  try {
    return await api<{ id: string }>('/tunnels/create', body, secret);
  } catch (err) {
    if (!(err instanceof PlayitApiError && /AgentVersionTooOld/i.test(err.message))) throw err;
  }
  warmupCount++;
  try {
    if (!child) startProcess();
    // Thử lại thưa (10 giây/lần, tối đa 6 lần) để không bị playit.gg giới hạn yêu cầu
    for (let attempt = 0; attempt < 6; attempt++) {
      await sleep(WARMUP_RETRY_MS);
      try {
        return await api<{ id: string }>('/tunnels/create', body, secret);
      } catch (err) {
        if (!(err instanceof PlayitApiError && /AgentVersionTooOld/i.test(err.message))) throw err;
      }
    }
    throw new PlayitApiError(
      'fail',
      'playit chưa kết nối được để xác nhận phiên bản (AgentVersionTooOld). Kiểm tra mạng hoặc tường lửa rồi bấm Thử lại.'
    );
  } finally {
    warmupCount--;
    syncProcess();
  }
}

/**
 * Lỗi tạo đường hầm mà người dùng phải tự xử lý trên playit.gg:
 * limit = tài khoản miễn phí đã dùng hết chỗ (playit trả RequiresPlayitPremium), verify-email = chưa xác minh email.
 */
export type TunnelProblem = 'limit' | 'verify-email';
const tunnelProblems = new Map<string, TunnelProblem>();

function toFriendlyCreateError(serverId: string, err: unknown): Error {
  const msg = (err as Error).message ?? String(err);
  if (/RequiresPlayitPremium|Premium/i.test(msg)) {
    tunnelProblems.set(serverId, 'limit');
    return new PlayitApiError(
      'fail',
      'Tài khoản playit miễn phí đã dùng hết chỗ cho đường hầm. Vào trang đường hầm trên playit.gg, xoá các đường hầm cũ không dùng (kể cả của agent/máy cũ) rồi bấm Thử lại.'
    );
  }
  if (/RequiresVerifiedAccount/i.test(msg)) {
    tunnelProblems.set(serverId, 'verify-email');
    return new PlayitApiError('fail', 'playit.gg yêu cầu xác minh email tài khoản. Mở playit.gg, xác minh email rồi bấm Thử lại.');
  }
  return err instanceof Error ? err : new Error(msg);
}

/** Mỗi server chỉ một lượt tạo đường hầm cùng lúc (bật server phát 2 sự kiện + bấm công tắc) */
const ensureByServer = new Map<string, Promise<void>>();

function ensureTunnel(serverId: string): Promise<void> {
  const running = ensureByServer.get(serverId);
  if (running) return running;
  const p = ensureTunnelOnce(serverId).finally(() => ensureByServer.delete(serverId));
  ensureByServer.set(serverId, p);
  return p;
}

async function ensureTunnelOnce(serverId: string): Promise<void> {
  const secret = readSecret();
  if (!secret) return;
  const server = getServer(serverId);
  if (!server) return;
  ensureInFlight++;
  try {
    const port = Number((server as { port?: number }).port) || 25565;
    const prefs = readPrefs();
    const pref = prefs[serverId] ?? { enabled: true };
    const run = await getRunData(secret, 0);

    const all = [...run.tunnels.map((t) => t.id), ...run.pending.map((t) => t.id)];
    if (pref.tunnelId && all.includes(pref.tunnelId)) {
      // Đổi port server → tạo lại đường hầm với port mới
      const t = run.tunnels.find((x) => x.id === pref.tunnelId);
      if (!t || t.local_port === port) {
        await ensureVoiceTunnel(serverId, run, secret);
        return;
      }
      await api('/tunnels/delete', { tunnel_id: pref.tunnelId }, secret).catch(() => {});
    }

    const name = `MCRiu - ${String((server as { name?: string }).name || serverId)}`.slice(0, 60);
    const created = await createTunnel({
        name,
        tunnel_type: 'minecraft-java',
        port_type: 'tcp',
        port_count: 1,
        origin: { type: 'agent', data: { agent_id: run.agent_id, local_ip: '127.0.0.1', local_port: port } },
        enabled: true,
        alloc: null,
        firewall_id: null,
        proxy_protocol: null,
      }, secret).catch((err) => {
        throw toFriendlyCreateError(serverId, err);
      });
    tunnelProblems.delete(serverId);
    recentlyCreated.set(created.id, Date.now());
    const latestPrefs = readPrefs();
    latestPrefs[serverId] = { ...(latestPrefs[serverId] ?? pref), enabled: true, tunnelId: created.id, localPort: port };
    writePrefs(latestPrefs);
    cachedRun = null;
    await ensureVoiceTunnel(serverId, run, secret);
  } finally {
    ensureInFlight--;
  }
}

// ---------- đường hầm UDP cho Simple Voice Chat ----------

/** verify-email: tài khoản playit chưa xác minh email (playit bắt buộc với đường hầm UDP tự chọn) */
type VoiceProblem = 'verify-email' | 'premium' | 'error';
const voiceProblems = new Map<string, VoiceProblem>();
/** Server đang chạy mà voice_host vừa đổi → cần khởi động lại để mod đọc lại cấu hình */
const voiceRestartNeeded = new Set<string>();

function voiceInfoFor(serverId: string) {
  const row = getServerRow(serverId);
  if (!row || (row.kind && row.kind !== 'local')) return null;
  return detectVoiceChat(getServerDir(serverId));
}

async function ensureVoiceTunnel(serverId: string, run: AgentRunData, secret: string): Promise<void> {
  const info = voiceInfoFor(serverId);
  const pref = readPrefs()[serverId] ?? { enabled: true };
  const all = [...run.tunnels.map((t) => t.id), ...run.pending.map((t) => t.id)];

  if (!info?.installed) {
    // Đã gỡ mod → xoá đường hầm thoại cũ
    if (pref.voiceTunnelId) {
      if (!(await tryDeleteRemoteTunnel(pref.voiceTunnelId, secret))) addPendingDelete(pref.voiceTunnelId);
      const p = readPrefs();
      if (p[serverId]) {
        delete p[serverId].voiceTunnelId;
        delete p[serverId].voiceLocalPort;
        writePrefs(p);
      }
      cachedRun = null;
    }
    voiceProblems.delete(serverId);
    return;
  }

  if (pref.voiceTunnelId && all.includes(pref.voiceTunnelId)) {
    const t = run.tunnels.find((x) => x.id === pref.voiceTunnelId);
    if (!t || t.local_port === info.port) return;
    // Đổi cổng thoại → tạo lại
    await tryDeleteRemoteTunnel(pref.voiceTunnelId, secret);
  }

  const row = getServerRow(serverId);
  const name = `MCRiu - ${String(row?.name || serverId).slice(0, 44)} (voice)`;
  try {
    const created = await createTunnel({
        name,
        tunnel_type: null,
        // playit bắt buộc mô tả phần mềm cho đường hầm UDP tự chọn
        tunnel_description: 'Simple Voice Chat',
        port_type: 'udp',
        port_count: 1,
        origin: { type: 'agent', data: { agent_id: run.agent_id, local_ip: '127.0.0.1', local_port: info.port } },
        enabled: true,
        alloc: null,
        firewall_id: null,
        proxy_protocol: null,
      }, secret);
    recentlyCreated.set(created.id, Date.now());
    const p = readPrefs();
    p[serverId] = { ...(p[serverId] ?? pref), voiceTunnelId: created.id, voiceLocalPort: info.port };
    writePrefs(p);
    voiceProblems.delete(serverId);
    cachedRun = null;
  } catch (err) {
    const msg = (err as Error).message;
    voiceProblems.set(
      serverId,
      /RequiresVerifiedAccount/i.test(msg) ? 'verify-email' : /Premium/i.test(msg) ? 'premium' : 'error',
    );
    console.log(`[playit] Không tạo được đường hầm thoại: ${msg}`);
  }
}

/** Ghi địa chỉ playit vào voice_host khi đường hầm thoại đã sẵn sàng */
function syncVoiceHost(serverId: string, host: string): void {
  const info = voiceInfoFor(serverId);
  if (!info?.installed || !info.configPath || !info.configExists) return;
  if (writeVoiceHost(info.configPath, host)) {
    const p = readPrefs();
    if (p[serverId]) {
      p[serverId].voiceHostWritten = host;
      writePrefs(p);
    }
    if (isServerOn(serverId)) voiceRestartNeeded.add(serverId);
  }
}

/** Tắt playit cho server → gỡ voice_host do app ghi, để chơi LAN vẫn nói chuyện được */
function clearVoiceHost(serverId: string): void {
  const pref = readPrefs()[serverId];
  if (!pref?.voiceHostWritten) return;
  const info = voiceInfoFor(serverId);
  if (info?.configPath && readVoiceHost(info.configPath) === pref.voiceHostWritten) {
    writeVoiceHost(info.configPath, '');
  }
  const p = readPrefs();
  if (p[serverId]) {
    delete p[serverId].voiceHostWritten;
    writePrefs(p);
  }
}

// ---------- tiến trình playit.exe ----------

let child: ChildProcess | null = null;
let childLog: string[] = [];
let stoppingChild = false;
/** Số lượt đang cần chạy tạm playit.exe để agent báo phiên bản (xem createTunnel) */
let warmupCount = 0;
let WARMUP_RETRY_MS = 10_000;

function pushLog(chunk: Buffer): void {
  for (const line of chunk.toString('utf8').split(/\r?\n/)) {
    if (line.trim()) {
      childLog.push(line.slice(0, 400));
      console.log(`[playit.exe] ${line.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 400)}`);
    }
  }
  if (childLog.length > 200) childLog = childLog.slice(-200);
}

let serverOnOverrideForTest: ((serverId: string) => boolean) | null = null;
/** Chỉ dùng cho test: giả lập server đang chạy */
export function _setServerOnForTest(fn: ((serverId: string) => boolean) | null): void {
  serverOnOverrideForTest = fn;
}

/** Log gần đây của playit.exe, che các chuỗi dài giống khoá bí mật */
function recentAgentLog(): string[] {
  return childLog.slice(-5).map((l) =>
    l
      .replace(/\x1b\[[0-9;]*m/g, '')
      .replace(/[A-Fa-f0-9]{32,}/g, '***')
      .slice(0, 200)
  );
}

function isServerOn(serverId: string): boolean {
  if (serverOnOverrideForTest) return serverOnOverrideForTest(serverId);
  const s = getServer(serverId) as { status?: string } | null;
  return !!s && ['starting', 'running', 'online'].includes(String(s.status));
}

function wantProcess(): boolean {
  if (!readSecret()) return false;
  return warmupCount > 0 || enabledServerIds().some(isServerOn);
}

/** Bật/tắt playit.exe cho khớp: chạy khi có ít nhất một server đang bật "mở cho bạn bè" và đang chạy */
export function syncProcess(): void {
  const want = wantProcess();
  if (want && !child) startProcess();
  else if (!want && child) stopProcess();
}

function startProcess(): void {
  if (!binaryPath || !fs.existsSync(binaryPath)) {
    processError = 'Không tìm thấy playit.exe trong thư mục cài đặt. Hãy cài lại MCRiu.';
    return;
  }
  processError = null;
  stoppingChild = false;
  const p = spawn(binaryPath, ['-s'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PLAYIT_LOG: 'info' },
  });
  child = p;
  p.stdout?.on('data', pushLog);
  p.stderr?.on('data', pushLog);
  p.on('error', (err) => {
    processError = `Không chạy được playit: ${err.message}`;
  });
  p.on('exit', (code) => {
    if (child === p) child = null;
    if (!stoppingChild) {
      const tail = childLog.slice(-3).join(' | ');
      processError = `playit đã dừng (mã ${code ?? '?'})${tail ? `: ${tail}` : ''}`;
      // Thử chạy lại sau 5 giây nếu vẫn cần
      setTimeout(() => {
        if (!child && wantProcess()) startProcess();
      }, 5000);
    }
  });
}

function stopProcess(): void {
  const p = child;
  if (!p) return;
  stoppingChild = true;
  child = null;
  try {
    p.stdin?.end();
    p.kill();
  } catch {
    // ignore
  }
}

/** Thông tin cho báo cáo chẩn đoán (không chứa khoá bí mật) */
export async function getPlayitDiagnostics(): Promise<{ summary: Record<string, unknown>; agentLog: string[] }> {
  const secret = readSecret();
  const summary: Record<string, unknown> = {
    bundled: !!binaryPath && fs.existsSync(binaryPath),
    linked: !!secret,
    ownedByPanel: fs.existsSync(path.join(configDir(), OWNED_MARKER)),
    agentVersion: PLAYIT_AGENT_VERSION,
    agentRunning: !!child,
    warmupCount,
    claimState: claim?.state ?? null,
    rateLimitedForSec: Math.max(0, Math.round((rateLimitedUntil - Date.now()) / 1000)),
    lastError,
    processError,
    tunnelProblems: Object.fromEntries(tunnelProblems),
    prefs: readPrefs(),
    pendingDeletes: readPendingDeletes(),
  };
  if (secret && Date.now() >= rateLimitedUntil) {
    try {
      const run = await getRunData(secret, 10_000);
      summary.agent = {
        agent_id: run.agent_id,
        account_status: run.account_status,
        tunnels: run.tunnels.map((t) => ({
          id: t.id,
          name: t.name,
          address: `${t.custom_domain || t.assigned_domain}:${t.port.from}`,
          local_port: t.local_port,
          disabled: !!t.disabled,
        })),
        pending: run.pending,
      };
    } catch (err) {
      summary.agentError = (err as Error).message;
    }
  }
  return { summary, agentLog: childLog.slice(-60) };
}

/** Gọi khi thoát app */
export function shutdownPlayit(): void {
  stopProcess();
}

// ---------- API cho giao diện ----------

export interface PlayitServerStatus {
  bundled: boolean;
  linked: boolean;
  ownedByPanel: boolean;
  claim: { url: string; state: ClaimState['state']; message?: string } | null;
  enabled: boolean;
  serverRunning: boolean;
  agentRunning: boolean;
  accountStatus: string | null;
  tunnel: {
    address: string;
    numericAddress: string;
    pending: boolean;
    disabled: boolean;
  } | null;
  /** null = server không cài Simple Voice Chat */
  voice: {
    address: string | null;
    pending: boolean;
    /** Chưa có file cấu hình: cần bật server 1 lần */
    needsFirstStart: boolean;
    restartNeeded: boolean;
    problem: VoiceProblem | null;
  } | null;
  error: string | null;
  /** Vài dòng log cuối của playit.exe (để chẩn đoán khi chờ địa chỉ quá lâu) */
  agentLog: string[];
  /** Lỗi người dùng phải tự xử lý trên playit.gg (hết chỗ / chưa xác minh email) */
  problem: TunnelProblem | null;
}

/**
 * Server đang chạy, đã bật "mở cho bạn bè" mà chưa có đường hầm (lần tạo trước lỗi, vd. bị giới hạn yêu cầu):
 * tự thử tạo lại, tối đa mỗi phút một lần, để giao diện không quay "đang chuẩn bị" mãi.
 */
const lastAutoEnsure = new Map<string, number>();
let AUTO_ENSURE_GAP_MS = 60_000;
function autoRetryEnsure(serverId: string, serverRunning: boolean, tunnelId: string | undefined): void {
  if (!serverRunning || ensureByServer.has(serverId) || Date.now() < rateLimitedUntil) return;
  if (tunnelProblems.has(serverId)) return;
  if (tunnelId && cachedRun) {
    const ids = [...cachedRun.data.tunnels, ...cachedRun.data.pending].map((t) => t.id);
    if (ids.includes(tunnelId)) return;
  } else if (tunnelId) {
    return;
  }
  const last = lastAutoEnsure.get(serverId) ?? 0;
  if (Date.now() - last < AUTO_ENSURE_GAP_MS) return;
  lastAutoEnsure.set(serverId, Date.now());
  void ensureTunnel(serverId)
    .then(() => {
      lastError = null;
    })
    .catch((err) => {
      lastError = `Không tạo được đường hầm: ${(err as Error).message}`;
    })
    .finally(syncProcess);
}

export async function getStatus(serverId: string): Promise<PlayitServerStatus> {
  const secret = readSecret();
  const pref = readPrefs()[serverId];
  const status: PlayitServerStatus = {
    bundled: !!binaryPath && fs.existsSync(binaryPath),
    linked: !!secret,
    ownedByPanel: fs.existsSync(path.join(configDir(), OWNED_MARKER)),
    claim: claim ? { url: claim.url, state: claim.state, message: claim.message } : null,
    enabled: !!pref?.enabled,
    serverRunning: isServerOn(serverId),
    agentRunning: !!child,
    accountStatus: null,
    tunnel: null,
    voice: null,
    error: lastError ?? processError,
    agentLog: recentAgentLog(),
    problem: tunnelProblems.get(serverId) ?? null,
  };
  const vInfo = voiceInfoFor(serverId);
  if (vInfo?.installed) {
    status.voice = {
      address: null,
      pending: false,
      needsFirstStart: !vInfo.configExists,
      restartNeeded: voiceRestartNeeded.has(serverId),
      problem: voiceProblems.get(serverId) ?? null,
    };
  }
  if (secret && pref?.enabled) autoRetryEnsure(serverId, status.serverRunning, pref.tunnelId);
  if (!secret || !pref?.tunnelId) return status;
  try {
    // Giao diện hỏi vài giây một lần: dùng lại kết quả 10 giây để không bị playit.gg giới hạn yêu cầu
    const run = await getRunData(secret, 10_000);
    status.accountStatus = run.account_status;
    void cleanupOrphanTunnels(run);
    const t = run.tunnels.find((x) => x.id === pref.tunnelId);
    if (t) {
      const domain = t.custom_domain || t.assigned_domain;
      status.tunnel = {
        // Đường hầm minecraft-java có bản ghi SRV nên chỉ cần tên miền
        address: domain,
        numericAddress: `${t.assigned_domain}:${t.port.from}`,
        pending: false,
        disabled: !!t.disabled,
      };
    } else if (run.pending.some((x) => x.id === pref.tunnelId)) {
      status.tunnel = { address: '', numericAddress: '', pending: true, disabled: false };
    } else {
      // Đường hầm đã bị xoá trên web playit → tạo lại khi bật
      status.tunnel = null;
    }
    if (status.voice && pref.voiceTunnelId) {
      const vt = run.tunnels.find((x) => x.id === pref.voiceTunnelId);
      if (vt) {
        const host = `${vt.custom_domain || vt.assigned_domain}:${vt.port.from}`;
        status.voice.address = host;
        if (pref.enabled) syncVoiceHost(serverId, host);
        status.voice.restartNeeded = voiceRestartNeeded.has(serverId);
      } else if (run.pending.some((x) => x.id === pref.voiceTunnelId)) {
        status.voice.pending = true;
      }
    }
  } catch (err) {
    if (err instanceof PlayitApiError && err.kind === 'auth') {
      status.error = 'Khoá liên kết playit không còn hợp lệ (có thể đã bị xoá trên playit.gg). Hãy liên kết lại.';
      status.linked = false;
    } else {
      status.error = (err as Error).message;
    }
  }
  return status;
}

export async function setEnabled(serverId: string, enabled: boolean): Promise<PlayitServerStatus> {
  if (!getServer(serverId)) throw new Error('Không tìm thấy server');
  const prefs = readPrefs();
  prefs[serverId] = { ...(prefs[serverId] ?? {}), enabled };
  writePrefs(prefs);
  lastError = null;
  if (!enabled) {
    clearVoiceHost(serverId);
    tunnelProblems.delete(serverId);
  }
  if (enabled && readSecret()) {
    try {
      await ensureTunnel(serverId);
    } catch (err) {
      lastError = `Không tạo được đường hầm: ${(err as Error).message}`;
    }
  }
  syncProcess();
  return getStatus(serverId);
}

/** Bỏ liên kết: xoá các đường hầm do MCRiu/MC Panel tạo trên agent này, rồi xoá khoá và tắt playit */
export async function unlink(): Promise<void> {
  stopProcess();
  const secret = readSecret();
  if (secret) {
    try {
      const run = await rundata(secret);
      const candidates: Array<{ id: string; name: string | null }> = [
        ...run.tunnels.map((t) => ({ id: t.id, name: t.name })),
        ...run.pending.map((t) => ({ id: t.id, name: t.name })),
      ];
      for (const t of candidates) {
        if (!isManagedTunnelName(t.name)) continue;
        const ok = await tryDeleteRemoteTunnel(t.id, secret);
        if (ok) {
          console.log(`[playit] Đã xoá đường hầm khi bỏ liên kết: "${t.name}" (${t.id})`);
        }
      }
    } catch {
      // Bỏ qua nếu lỗi mạng để vẫn bỏ liên kết được trên máy
    }
  }
  const dir = configDir();
  if (fs.existsSync(path.join(dir, OWNED_MARKER))) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const k of Object.keys(readPrefs())) clearVoiceHost(k);
  const prefs = readPrefs();
  for (const k of Object.keys(prefs)) prefs[k] = { enabled: prefs[k].enabled };
  writePrefs(prefs);
  writePendingDeletes([]);
  tunnelProblems.clear();
  cachedRun = null;
  claim = null;
}

/** Thử tạo lại đường hầm thoại (vd. sau khi người dùng đã xác minh email playit) */
export async function retryVoiceTunnel(serverId: string): Promise<PlayitServerStatus> {
  const secret = readSecret();
  if (secret && readPrefs()[serverId]?.enabled) {
    const run = await getRunData(secret, 0);
    await ensureVoiceTunnel(serverId, run, secret);
  }
  return getStatus(serverId);
}

/** Đo thời gian bắt tay TCP tới địa chỉ đường hầm (máy chủ playit gần nhất) */
export function measurePing(host: string, port: number, timeoutMs = 4000): Promise<number | null> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const sock = net.connect({ host, port });
    const done = (v: number | null) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(null));
    sock.once('connect', () => done(Number(process.hrtime.bigint() - start) / 1e6));
    sock.once('error', () => done(null));
  });
}

export async function pingTunnel(serverId: string): Promise<{ ms: number | null }> {
  const st = await getStatus(serverId);
  if (!st.tunnel?.numericAddress) return { ms: null };
  const i = st.tunnel.numericAddress.lastIndexOf(':');
  const host = st.tunnel.numericAddress.slice(0, i);
  const port = Number(st.tunnel.numericAddress.slice(i + 1));
  // lấy giá trị nhỏ nhất của 3 lần đo cho đỡ nhiễu
  const results: number[] = [];
  for (let k = 0; k < 3; k++) {
    const ms = await measurePing(host, port);
    if (ms != null) results.push(ms);
  }
  return { ms: results.length ? Math.round(Math.min(...results)) : null };
}

let unsubscribe: (() => void) | null = null;
/** Theo dõi server bật/tắt để chạy/tắt playit cho khớp */
export function initPlayit(): void {
  if (unsubscribe) return;
  unsubscribe = onAnyServerEvent((serverId, event) => {
    if (event.type !== 'status') return;
    if (event.status === 'starting') voiceRestartNeeded.delete(serverId);
    if (!readPrefs()[serverId]?.enabled) return;
    if (event.status === 'running' || event.status === 'starting') {
      void ensureTunnel(serverId).catch((err) => {
        lastError = `Không tạo được đường hầm: ${(err as Error).message}`;
      }).finally(syncProcess);
      if (event.status === 'running') {
        // Mod thoại tạo file cấu hình lúc khởi động; ghi voice_host kể cả khi không mở trang server
        for (const ms of [8_000, 30_000]) setTimeout(() => void getStatus(serverId).catch(() => {}), ms);
      }
    } else {
      syncProcess();
    }
  });
  // Dọn server đã xoá khỏi danh sách (nếu có tunnelId thì đưa vào pendingDeletes để dọn trên playit.gg)
  const ids = new Set(listServers().map((s) => s.id));
  const prefs = readPrefs();
  let changed = false;
  for (const k of Object.keys(prefs)) {
    if (!ids.has(k)) {
      if (prefs[k]?.tunnelId) addPendingDelete(prefs[k].tunnelId);
      if (prefs[k]?.voiceTunnelId) addPendingDelete(prefs[k].voiceTunnelId!);
      delete prefs[k];
      changed = true;
    }
  }
  if (changed) writePrefs(prefs);
  if (readSecret()) {
    void cleanupOrphanTunnels();
  }
}
