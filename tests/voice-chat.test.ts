import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { getSetting, readStore, writeStore } from '../backend/src/db/store.js';
import {
  _resetPlayitStateForTest,
  getStatus,
  onServerDeleted,
  OWNED_MARKER,
  retryVoiceTunnel,
  setEnabled,
} from '../backend/src/services/playit-service.js';
import { detectVoiceChat, readVoiceHost, writeVoiceHost } from '../backend/src/services/voice-chat.js';

const SVC_CONFIG = '# Simple Voice Chat server config\r\nport=24454\r\nbind_address=\r\nvoice_host=\r\nmax_voice_distance=48.0\r\n';

test('detectVoiceChat: tìm mod/plugin, đọc cổng, đúng đường dẫn cấu hình', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-voice-'));
  try {
    assert.equal(detectVoiceChat(dir).installed, false);
    fs.mkdirSync(path.join(dir, 'mods'));
    fs.writeFileSync(path.join(dir, 'mods', 'voicechat-fabric-1.21.4-2.5.27.jar'), '');
    let info = detectVoiceChat(dir);
    assert.equal(info.installed, true);
    assert.equal(info.configExists, false);
    assert.equal(info.configPath, path.join(dir, 'config', 'voicechat', 'voicechat-server.properties'));
    assert.equal(info.port, 24454);

    fs.mkdirSync(path.join(dir, 'config', 'voicechat'), { recursive: true });
    fs.writeFileSync(info.configPath!, SVC_CONFIG.replace('port=24454', 'port=24500'));
    info = detectVoiceChat(dir);
    assert.equal(info.configExists, true);
    assert.equal(info.port, 24500);

    // Plugin Paper
    const paper = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-voice-paper-'));
    fs.mkdirSync(path.join(paper, 'plugins'));
    fs.writeFileSync(path.join(paper, 'plugins', 'voicechat-bukkit-2.5.27.jar'), '');
    assert.equal(
      detectVoiceChat(paper).configPath,
      path.join(paper, 'plugins', 'voicechat', 'voicechat-server.properties'),
    );
    fs.rmSync(paper, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeVoiceHost: chỉ đổi dòng voice_host, giữ CRLF và các dòng khác', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-voice-'));
  const f = path.join(dir, 'voicechat-server.properties');
  try {
    fs.writeFileSync(f, SVC_CONFIG);
    assert.equal(writeVoiceHost(f, 'abc.gl.at.ply.gg:12345'), true);
    assert.equal(fs.readFileSync(f, 'utf8'), SVC_CONFIG.replace('voice_host=\r\n', 'voice_host=abc.gl.at.ply.gg:12345\r\n'));
    assert.equal(writeVoiceHost(f, 'abc.gl.at.ply.gg:12345'), false);
    assert.equal(readVoiceHost(f), 'abc.gl.at.ply.gg:12345');
    // thiếu dòng → thêm vào cuối
    fs.writeFileSync(f, 'port=24454\n');
    writeVoiceHost(f, 'x.ply.gg:1');
    assert.equal(fs.readFileSync(f, 'utf8'), 'port=24454\nvoice_host=x.ply.gg:1\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-voice-playit-'));
  const dataDir = path.join(tmp, 'data');
  const playitDir = path.join(tmp, 'playit_gg');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(playitDir, { recursive: true });
  fs.writeFileSync(path.join(playitDir, OWNED_MARKER), 'x');
  fs.writeFileSync(path.join(playitDir, 'playit.toml'), 'secret_key = "aabbccddeeff00112233445566778899"\n');
  const prev = process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
  process.env.PLAYIT_CONFIG_DIR_OVERRIDE = playitDir;
  setDataDir(dataDir);
  _resetPlayitStateForTest();

  const serverDir = path.join(dataDir, 'servers', 'srv-v');
  fs.mkdirSync(path.join(serverDir, 'mods'), { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'mods', 'voicechat-fabric-1.21.4-2.5.27.jar'), '');
  fs.mkdirSync(path.join(serverDir, 'config', 'voicechat'), { recursive: true });
  const cfg = path.join(serverDir, 'config', 'voicechat', 'voicechat-server.properties');
  fs.writeFileSync(cfg, SVC_CONFIG);

  const store = readStore();
  store.servers.push({
    id: 'srv-v',
    name: 'Voice',
    kind: 'local',
    type: 'fabric',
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

  const origFetch = globalThis.fetch;
  return {
    cfg,
    restore() {
      globalThis.fetch = origFetch;
      if (prev === undefined) delete process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
      else process.env.PLAYIT_CONFIG_DIR_OVERRIDE = prev;
      _resetPlayitStateForTest();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

type Tunnel = Record<string, unknown>;

function fakePlayit(opts: { voiceError?: string; prefix?: string } = {}) {
  const prefix = opts.prefix ?? "";
  const tunnels: Tunnel[] = [];
  const creates: Array<Record<string, unknown>> = [];
  const deletes: string[] = [];
  const reply = (data: unknown, status = 'success') =>
    new Response(JSON.stringify({ status, data }), { status: status === 'success' ? 200 : 400 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith('/agents/rundata')) {
      return reply({ agent_id: 'agent-1', account_status: 'ready', tunnels, pending: [] });
    }
    if (url.endsWith('/tunnels/create')) {
      creates.push(body);
      if (body.port_type === 'udp' && opts.voiceError) return reply(opts.voiceError, 'fail');
      const id = `tun-${prefix}${creates.length}`;
      const udp = body.port_type === 'udp';
      tunnels.push({
        id,
        name: body.name,
        port: { from: udp ? 41000 : 30000, to: udp ? 41001 : 30001 },
        proto: body.port_type,
        local_ip: '127.0.0.1',
        local_port: body.origin.data.local_port,
        tunnel_type: body.tunnel_type,
        assigned_domain: udp ? 'voice-x.gl.at.ply.gg' : 'mc-x.joinmc.link',
        custom_domain: null,
        disabled: null,
      });
      return reply({ id });
    }
    if (url.endsWith('/tunnels/delete')) {
      deletes.push(body.tunnel_id);
      return reply({});
    }
    throw new Error('unexpected ' + url);
  }) as typeof fetch;
  return { tunnels, creates, deletes };
}

test('playit + voice chat: tạo đường hầm UDP, ghi voice_host, tắt thì gỡ, xoá server thì xoá cả 2 đường hầm', async () => {
  const env = setup();
  try {
    const fake = fakePlayit();
    let st = await setEnabled('srv-v', true);

    assert.equal(fake.creates.length, 2);
    const voice = fake.creates[1];
    assert.equal(voice.port_type, 'udp');
    assert.equal(voice.tunnel_type, null);
    assert.equal(voice.tunnel_description, 'Simple Voice Chat');
    assert.equal((voice.origin as { data: { local_port: number } }).data.local_port, 24454);
    assert.match(String(voice.name), /^MCRiu - Voice \(voice\)$/);

    st = await getStatus('srv-v');
    assert.equal(st.voice?.address, 'voice-x.gl.at.ply.gg:41000');
    assert.equal(readVoiceHost(env.cfg), 'voice-x.gl.at.ply.gg:41000');
    assert.equal(st.voice?.problem, null);

    // Bật lại không tạo trùng
    await setEnabled('srv-v', true);
    assert.equal(fake.creates.length, 2);

    await setEnabled('srv-v', false);
    assert.equal(readVoiceHost(env.cfg), '');

    await onServerDeleted('srv-v');
    assert.deepEqual(fake.deletes.sort(), ['tun-1', 'tun-2']);
    assert.equal(JSON.parse(getSetting('playit.servers', '{}'))['srv-v'], undefined);
  } finally {
    env.restore();
  }
});

test('playit + voice chat: tài khoản chưa xác minh email → báo verify-email, đường hầm Minecraft vẫn chạy, Thử lại được', async () => {
  const env = setup();
  try {
    const fake = fakePlayit({ voiceError: 'RequiresVerifiedAccount' });
    const st = await setEnabled('srv-v', true);
    assert.equal(st.error, null);
    assert.ok(st.tunnel?.address);
    assert.equal(st.voice?.problem, 'verify-email');
    assert.equal(readVoiceHost(env.cfg), '');

    // Người dùng xác minh xong → Thử lại
    const ok = fakePlayit({ prefix: "b" });
    ok.tunnels.push(...fake.tunnels);
    const after = await retryVoiceTunnel('srv-v');
    assert.equal(after.voice?.problem, null);
    assert.equal(after.voice?.address, 'voice-x.gl.at.ply.gg:41000');
  } finally {
    env.restore();
  }
});
