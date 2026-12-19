/**
 * Báo về Discord qua webhook (mặc định tắt, bật riêng từng server).
 * Gửi khi: server bật xong, tắt, bị crash, người chơi vào/thoát.
 * Không bao giờ gửi IP; không ghi URL webhook ra log (URL chính là "chìa khoá" của kênh).
 */
import { getSetting, readStore, updateStore, DEFAULT_SERVER_AUTOMATION, type ServerAutomationConfig } from '../db/store.js';
import { onAnyServerEvent, type ServerEvent } from './server-manager.js';

const WEBHOOK_RE = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,100}$/;

export function isValidDiscordWebhookUrl(url: string): boolean {
  return WEBHOOK_RE.test(url.trim());
}

export function getAutomation(serverId: string): ServerAutomationConfig {
  const row = readStore().servers.find((s) => s.id === serverId);
  if (!row) throw new Error('Không tìm thấy server.');
  return { ...DEFAULT_SERVER_AUTOMATION, ...(row.automation || {}) };
}

export function saveAutomation(serverId: string, input: Partial<ServerAutomationConfig>): ServerAutomationConfig {
  const next = { ...getAutomation(serverId) };
  if (typeof input.discordWebhookEnabled === 'boolean') next.discordWebhookEnabled = input.discordWebhookEnabled;
  if (typeof input.discordWebhookUrl === 'string') next.discordWebhookUrl = input.discordWebhookUrl.trim();
  if (next.discordWebhookUrl && !isValidDiscordWebhookUrl(next.discordWebhookUrl)) {
    throw new Error('Link webhook Discord không hợp lệ. Link đúng có dạng https://discord.com/api/webhooks/...');
  }
  if (next.discordWebhookEnabled && !next.discordWebhookUrl) {
    throw new Error('Hãy dán link webhook Discord trước khi bật.');
  }
  updateStore((st) => {
    const s = st.servers.find((x) => x.id === serverId);
    if (s) s.automation = next;
  });
  return next;
}

/** Thoát ký tự markdown để tên như "abc_xyz" không bị Discord in nghiêng. */
export function escapeDiscord(text: string): string {
  return text.replace(/([\\*_~`|>#[\]()-])/g, '\\$1');
}

type Kind = 'online' | 'stopped' | 'crashed' | 'join' | 'leave' | 'test';

const COLORS: Record<Kind, number> = {
  online: 0x22c55e,
  stopped: 0x64748b,
  crashed: 0xef4444,
  join: 0x10b981,
  leave: 0xf59e0b,
  test: 0x3b82f6,
};

export function buildDiscordMessage(kind: Kind, serverName: string, lang: string, player?: string): string {
  const s = `**${escapeDiscord(serverName)}**`;
  const p = player ? `**${escapeDiscord(player)}**` : '';
  const vi: Record<Kind, string> = {
    online: `🟢 Server ${s} đã bật, vào chơi được rồi!`,
    stopped: `⚫ Server ${s} đã tắt.`,
    crashed: `🔴 Server ${s} bị lỗi và dừng đột ngột.`,
    join: `➕ ${p} vừa vào ${s}.`,
    leave: `➖ ${p} đã thoát khỏi ${s}.`,
    test: `✅ Kết nối Discord của ${s} hoạt động tốt.`,
  };
  const en: Record<Kind, string> = {
    online: `🟢 Server ${s} is online — come play!`,
    stopped: `⚫ Server ${s} has stopped.`,
    crashed: `🔴 Server ${s} crashed.`,
    join: `➕ ${p} joined ${s}.`,
    leave: `➖ ${p} left ${s}.`,
    test: `✅ Discord notifications for ${s} are working.`,
  };
  return (lang === 'en' ? en : vi)[kind];
}

async function postWebhook(url: string, kind: Kind, text: string): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'MC RIU',
      embeds: [{ description: text, color: COLORS[kind] }],
      allowed_mentions: { parse: [] },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 429) {
    const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
    throw Object.assign(new Error('rate-limited'), { retryAfterMs: Math.ceil((body.retry_after ?? 2) * 1000) });
  }
  if (res.status === 401 || res.status === 404) throw new Error('Webhook không tồn tại hoặc đã bị xoá trên Discord.');
  if (!res.ok) throw new Error(`Discord trả lỗi ${res.status}.`);
}

// Hàng đợi chung: gửi lần lượt, cách nhau ≥ 1 giây, tối đa 30 tin chờ (tránh bị Discord chặn).
const queue: Array<{ url: string; kind: Kind; text: string }> = [];
let draining = false;

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const item = queue[0];
      try {
        await postWebhook(item.url, item.kind, item.text);
        queue.shift();
      } catch (e) {
        const wait = (e as { retryAfterMs?: number }).retryAfterMs;
        if (wait) {
          await new Promise((r) => setTimeout(r, Math.min(wait, 60_000)));
          continue;
        }
        queue.shift(); // lỗi khác: bỏ tin này, không làm ảnh hưởng server
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    draining = false;
  }
}

function enqueue(serverId: string, kind: Kind, player?: string): void {
  const row = readStore().servers.find((s) => s.id === serverId);
  if (!row) return;
  const cfg = { ...DEFAULT_SERVER_AUTOMATION, ...(row.automation || {}) };
  if (!cfg.discordWebhookEnabled || !isValidDiscordWebhookUrl(cfg.discordWebhookUrl)) return;
  if (queue.length >= 30) return;
  queue.push({ url: cfg.discordWebhookUrl, kind, text: buildDiscordMessage(kind, row.name, getSetting('language', 'vi'), player) });
  void drain();
}

export async function sendDiscordTest(serverId: string, url?: string): Promise<{ ok: true }> {
  const cfg = getAutomation(serverId);
  const target = (url ?? cfg.discordWebhookUrl).trim();
  if (!isValidDiscordWebhookUrl(target)) {
    throw new Error('Link webhook Discord không hợp lệ. Link đúng có dạng https://discord.com/api/webhooks/...');
  }
  const row = readStore().servers.find((s) => s.id === serverId)!;
  try {
    await postWebhook(target, 'test', buildDiscordMessage('test', row.name, getSetting('language', 'vi')));
  } catch (e) {
    if ((e as { retryAfterMs?: number }).retryAfterMs) throw new Error('Discord đang giới hạn, thử lại sau vài giây.');
    throw e;
  }
  return { ok: true };
}

/** Theo dõi sự kiện server và tạo thông báo. Trả về hàm huỷ (dùng trong test). */
export function createDiscordEventHandler(send: (serverId: string, kind: Kind, player?: string) => void) {
  const state = new Map<string, { status: string | null; players: Set<string> | null }>();
  return (serverId: string, event: ServerEvent) => {
    let st = state.get(serverId);
    if (!st) {
      st = { status: null, players: null };
      state.set(serverId, st);
    }
    if (event.type === 'init') {
      st.status = event.status;
      return;
    }
    if (event.type === 'status') {
      const prev = st.status;
      st.status = event.status;
      if (event.status === 'running' && prev !== 'running') {
        st.players = new Set();
        send(serverId, 'online');
      } else if (event.status === 'stopped' && (prev === 'running' || prev === 'stopping')) {
        st.players = null;
        send(serverId, 'stopped');
      } else if (event.status === 'starting') {
        st.players = null;
      }
      return;
    }
    if (event.type === 'crash') {
      st.players = null;
      send(serverId, 'crashed');
      return;
    }
    if (event.type === 'metrics' && st.status === 'running' && st.players) {
      const now = new Set(event.metrics.players || []);
      for (const p of now) if (!st.players.has(p)) send(serverId, 'join', p);
      for (const p of st.players) if (!now.has(p)) send(serverId, 'leave', p);
      st.players = now;
    }
  };
}

let unsubscribe: (() => void) | null = null;

export function initDiscordNotifier(): void {
  if (unsubscribe) return;
  unsubscribe = onAnyServerEvent(createDiscordEventHandler(enqueue));
}
