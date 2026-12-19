import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { readStore, writeStore } from '../backend/src/db/store.js';
import {
  buildDiscordMessage,
  createDiscordEventHandler,
  escapeDiscord,
  getAutomation,
  isValidDiscordWebhookUrl,
  saveAutomation,
} from '../backend/src/services/discord-notifier.js';
import type { ServerEvent } from '../backend/src/services/server-manager.js';

const GOOD = 'https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-JKL0123456789xyz';

test('isValidDiscordWebhookUrl: chỉ nhận link webhook Discord https', () => {
  assert.equal(isValidDiscordWebhookUrl(GOOD), true);
  assert.equal(isValidDiscordWebhookUrl(GOOD.replace('discord.com', 'ptb.discord.com')), true);
  assert.equal(isValidDiscordWebhookUrl(GOOD.replace('discord.com', 'discordapp.com')), true);
  assert.equal(isValidDiscordWebhookUrl(GOOD.replace('https', 'http')), false);
  assert.equal(isValidDiscordWebhookUrl(GOOD.replace('discord.com', 'discord.com.evil.io')), false);
  assert.equal(isValidDiscordWebhookUrl('https://evil.io/api/webhooks/1234567/abcdefghijklmnopqrstuvwxyz'), false);
  assert.equal(isValidDiscordWebhookUrl(GOOD + '?x=1'), false);
});

test('buildDiscordMessage: thoát markdown trong tên, đúng ngôn ngữ', () => {
  assert.equal(escapeDiscord('a_b*c'), 'a\\_b\\*c');
  assert.match(buildDiscordMessage('join', 'Survival', 'vi', 'Steve_01'), /Steve\\_01.*vừa vào.*Survival/);
  assert.match(buildDiscordMessage('online', 'Survival', 'en'), /is online/);
});

const status = (s: string) => ({ type: 'status', status: s }) as unknown as ServerEvent;
const metrics = (players: string[]) =>
  ({ type: 'metrics', metrics: { players, onlinePlayers: players.length } }) as unknown as ServerEvent;

test('createDiscordEventHandler: bật/tắt/crash và người vào/thoát, không báo trùng', () => {
  const sent: string[] = [];
  const h = createDiscordEventHandler((id, kind, p) => sent.push(`${id}:${kind}${p ? ':' + p : ''}`));
  h('s1', status('starting'));
  h('s1', metrics([])); // chưa chạy xong -> bỏ qua
  h('s1', status('running'));
  h('s1', metrics(['Steve']));
  h('s1', metrics(['Steve'])); // lệnh list định kỳ, không đổi -> không báo
  h('s1', metrics(['Steve', 'Alex']));
  h('s1', metrics(['Alex']));
  h('s1', status('stopping'));
  h('s1', status('stopped'));
  h('s2', status('running'));
  h('s2', { type: 'crash', message: 'x', willAutoRestart: false } as ServerEvent);
  h('s2', status('crashed'));
  assert.deepEqual(sent, [
    's1:online',
    's1:join:Steve',
    's1:join:Alex',
    's1:leave:Steve',
    's1:stopped',
    's2:online',
    's2:crashed',
  ]);
});

test('saveAutomation: mặc định tắt, chặn link sai, lưu đúng', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-discord-test-'));
  setDataDir(tmp);
  const store = readStore();
  store.servers.push({
    id: 'srv-d',
    name: 'D',
    kind: 'local',
    type: 'paper',
    mcVersion: '1.21.4',
    loaderVersion: null,
    jarFile: 'server.jar',
    minRamMb: 512,
    maxRamMb: 1024,
    port: 25565,
    javaPath: null,
    jvmArgs: '',
    autoRestart: false,
    eulaAccepted: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  writeStore(store);

  assert.equal(getAutomation('srv-d').discordWebhookEnabled, false);
  assert.throws(() => saveAutomation('srv-d', { discordWebhookEnabled: true }), /dán link/);
  assert.throws(() => saveAutomation('srv-d', { discordWebhookUrl: 'https://evil.io/x' }), /không hợp lệ/);
  const saved = saveAutomation('srv-d', { discordWebhookEnabled: true, discordWebhookUrl: `  ${GOOD}  ` });
  assert.equal(saved.discordWebhookEnabled, true);
  assert.equal(saved.discordWebhookUrl, GOOD);
  assert.equal(getAutomation('srv-d').autoStopWhenEmpty, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});
