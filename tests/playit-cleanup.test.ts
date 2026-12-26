import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { getSetting, readStore, setSetting, writeStore } from '../backend/src/db/store.js';
import {
  _resetPlayitStateForTest,
  _setServerOnForTest,
  _setWarmupRetryMsForTest,
  getStatus,
  cleanupOrphanTunnels,
  onServerDeleted,
  OWNED_MARKER,
  setEnabled,
  unlink,
} from '../backend/src/services/playit-service.js';

function setupEnv() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-playit-test-'));
  const dataDir = path.join(tmp, 'data');
  const playitDir = path.join(tmp, 'playit_gg');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(playitDir, { recursive: true });
  fs.writeFileSync(path.join(playitDir, OWNED_MARKER), 'Tạo bởi MCRiu.\r\n');
  fs.writeFileSync(path.join(playitDir, 'playit.toml'), 'secret_key = "aabbccddeeff00112233445566778899"\n');

  const prevOverride = process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
  process.env.PLAYIT_CONFIG_DIR_OVERRIDE = playitDir;
  setDataDir(dataDir);
  _resetPlayitStateForTest();

  const cleanup = () => {
    if (prevOverride === undefined) delete process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
    else process.env.PLAYIT_CONFIG_DIR_OVERRIDE = prevOverride;
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  return { tmp, dataDir, playitDir, cleanup };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('playit: onServerDeleted gọi /tunnels/delete đúng tunnel_id và xoá khỏi playit.servers', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];

  try {
    setSetting(
      'playit.servers',
      JSON.stringify({
        'srv-1': { enabled: true, tunnelId: 'tun-111', localPort: 25565 },
        'srv-2': { enabled: true, tunnelId: 'tun-222', localPort: 25566 },
      })
    );

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        auth: headers.get('Authorization'),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return makeJsonResponse({ status: 'success', data: {} });
    }) as typeof fetch;

    await onServerDeleted('srv-1');

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.playit.gg/tunnels/delete');
    assert.equal(calls[0].auth, 'Agent-Key aabbccddeeff00112233445566778899');
    assert.deepEqual(calls[0].body, { tunnel_id: 'tun-111' });

    const prefs = JSON.parse(getSetting('playit.servers', '{}'));
    assert.equal(prefs['srv-1'], undefined);
    assert.equal(prefs['srv-2'].tunnelId, 'tun-222');
    assert.deepEqual(JSON.parse(getSetting('playit.pendingDeletes', '[]')), []);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: onServerDeleted coi TunnelNotFound là đã xoá xong; lỗi mạng ghi vào pendingDeletes và thử lại lần sau', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;

  try {
    // 1. TunnelNotFound -> không vào pendingDeletes
    setSetting('playit.servers', JSON.stringify({ 'srv-nf': { enabled: true, tunnelId: 'tun-gone' } }));
    globalThis.fetch = (async () =>
      makeJsonResponse({ status: 'fail', data: 'TunnelNotFound' }, 404)) as typeof fetch;

    await onServerDeleted('srv-nf');
    assert.deepEqual(JSON.parse(getSetting('playit.pendingDeletes', '[]')), []);

    // 2. Lỗi mạng -> ghi vào pendingDeletes
    setSetting('playit.servers', JSON.stringify({ 'srv-net': { enabled: true, tunnelId: 'tun-retry' } }));
    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;

    await onServerDeleted('srv-net');
    assert.deepEqual(JSON.parse(getSetting('playit.pendingDeletes', '[]')), ['tun-retry']);

    // 3. Lần sau có mạng -> cleanupOrphanTunnels thử xoá lại pendingDeletes và xoá sạch khỏi hàng đợi
    const deletedIds: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/tunnels/delete')) {
        const b = JSON.parse(String(init?.body)) as { tunnel_id: string };
        deletedIds.push(b.tunnel_id);
        return makeJsonResponse({ status: 'success', data: {} });
      }
      return makeJsonResponse({
        status: 'success',
        data: { agent_id: 'ag-1', account_status: 'verified', tunnels: [], pending: [] },
      });
    }) as typeof fetch;

    await cleanupOrphanTunnels();
    assert.deepEqual(deletedIds, ['tun-retry']);
    assert.deepEqual(JSON.parse(getSetting('playit.pendingDeletes', '[]')), []);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: cleanupOrphanTunnels xoá đường hầm mồ côi MCRiu/MC Panel và bỏ qua đường hầm tên khác', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;

  try {
    // Seed 1 server còn sống 'srv-alive' gắn với 'tun-alive'
    const store = readStore();
    store.servers = [
      {
        id: 'srv-alive',
        name: 'Alive',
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
      },
    ];
    writeStore(store);
    setSetting('playit.servers', JSON.stringify({ 'srv-alive': { enabled: true, tunnelId: 'tun-alive' } }));

    const deletedIds: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/tunnels/delete')) {
        const b = JSON.parse(String(init?.body)) as { tunnel_id: string };
        deletedIds.push(b.tunnel_id);
        return makeJsonResponse({ status: 'success', data: {} });
      }
      if (url.endsWith('/agents/rundata')) {
        return makeJsonResponse({
          status: 'success',
          data: {
            agent_id: 'ag-1',
            account_status: 'verified',
            tunnels: [
              {
                id: 'tun-alive',
                name: 'MCRiu - Alive',
                port: { from: 25565, to: 25565 },
                proto: 'tcp',
                local_ip: '127.0.0.1',
                local_port: 25565,
                tunnel_type: 'minecraft-java',
                assigned_domain: 'a.joinmc.link',
                custom_domain: null,
                disabled: null,
              },
              {
                id: 'tun-orphan-new',
                name: 'MCRiu - DeletedServer',
                port: { from: 25566, to: 25566 },
                proto: 'tcp',
                local_ip: '127.0.0.1',
                local_port: 25566,
                tunnel_type: 'minecraft-java',
                assigned_domain: 'b.joinmc.link',
                custom_domain: null,
                disabled: null,
              },
              {
                id: 'tun-orphan-old',
                name: 'MC Panel - OldServer',
                port: { from: 25567, to: 25567 },
                proto: 'tcp',
                local_ip: '127.0.0.1',
                local_port: 25567,
                tunnel_type: 'minecraft-java',
                assigned_domain: 'c.joinmc.link',
                custom_domain: null,
                disabled: null,
              },
              {
                id: 'tun-user-custom',
                name: 'My Custom Web Tunnel',
                port: { from: 25568, to: 25568 },
                proto: 'tcp',
                local_ip: '127.0.0.1',
                local_port: 25568,
                tunnel_type: 'minecraft-java',
                assigned_domain: 'd.joinmc.link',
                custom_domain: null,
                disabled: null,
              },
            ],
            pending: [
              { id: 'tun-pending-orphan', name: 'MCRiu - PendingOld', tunnel_type: 'minecraft-java', is_disabled: false },
              { id: 'tun-pending-custom', name: 'Personal SSH', tunnel_type: 'tcp', is_disabled: false },
            ],
          },
        });
      }
      return makeJsonResponse({ status: 'success', data: {} });
    }) as typeof fetch;

    await cleanupOrphanTunnels();
    assert.deepEqual(deletedIds.sort(), ['tun-orphan-new', 'tun-orphan-old', 'tun-pending-orphan'].sort());

    // Gọi lại ngay trong vòng 10 phút -> bị rate-limit, không gọi API thêm
    deletedIds.length = 0;
    await cleanupOrphanTunnels();
    assert.equal(deletedIds.length, 0);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: unlink xoá các đường hầm MCRiu/MC Panel trước khi xoá khoá, giữ đường hầm tự tạo', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;

  try {
    const deletedIds: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) {
        return makeJsonResponse({
          status: 'success',
          data: {
            agent_id: 'ag-1',
            account_status: 'verified',
            tunnels: [
              { id: 't1', name: 'MCRiu - S1' },
              { id: 't2', name: 'MC Panel - S2' },
              { id: 't3', name: 'User Manual Tunnel' },
            ],
            pending: [],
          },
        });
      }
      if (url.endsWith('/tunnels/delete')) {
        const b = JSON.parse(String(init?.body)) as { tunnel_id: string };
        deletedIds.push(b.tunnel_id);
        return makeJsonResponse({ status: 'success', data: {} });
      }
      return makeJsonResponse({ status: 'success', data: {} });
    }) as typeof fetch;

    await unlink();

    assert.deepEqual(deletedIds.sort(), ['t1', 't2']);
    assert.equal(fs.existsSync(env.playitDir), false);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: cleanupOrphanTunnels bỏ qua khi ensureTunnel đang chạy và không xoá đường hầm vừa tạo trong 5 phút', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;

  try {
    const store = readStore();
    store.servers = [
      {
        id: 'srv-new',
        name: 'NewWorld',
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
      },
    ];
    writeStore(store);

    let releaseCreate!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      const deletedIds: string[] = [];
      let createdOnServer = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/tunnels/create')) {
          createdOnServer = true;
          resolve();
          await new Promise<void>((r) => {
            releaseCreate = r;
          });
          return makeJsonResponse({ status: 'success', data: { id: 'tun-brand-new' } });
        }
        if (url.endsWith('/tunnels/delete')) {
          const b = JSON.parse(String(init?.body)) as { tunnel_id: string };
          deletedIds.push(b.tunnel_id);
          return makeJsonResponse({ status: 'success', data: {} });
        }
        if (url.endsWith('/agents/rundata')) {
          const tunnels = createdOnServer
            ? [
                {
                  id: 'tun-brand-new',
                  name: 'MCRiu - NewWorld',
                  port: { from: 25565, to: 25565 },
                  proto: 'tcp',
                  local_ip: '127.0.0.1',
                  local_port: 25565,
                  tunnel_type: 'minecraft-java',
                  assigned_domain: 'new.joinmc.link',
                  custom_domain: null,
                  disabled: null,
                },
              ]
            : [];
          return makeJsonResponse({
            status: 'success',
            data: { agent_id: 'ag-1', account_status: 'verified', tunnels, pending: [] },
          });
        }
        return makeJsonResponse({ status: 'success', data: {} });
      }) as typeof fetch;

      // Lưu deletedIds trên global tạm để assert bên ngoài
      (env as unknown as { deletedIds: string[] }).deletedIds = deletedIds;
    });

    // Bắt đầu tạo đường hầm (ensureTunnel đang in-flight)
    const enablePromise = setEnabled('srv-new', true);
    await createStarted;

    // Lúc này rundata ĐÃ có 'tun-brand-new' nhưng playit.servers CHƯA có tunnelId.
    // Gọi cleanupOrphanTunnels(force=true) chồng lên → phải bỏ qua vì ensureInFlight > 0
    await cleanupOrphanTunnels(undefined, true);
    assert.deepEqual((env as unknown as { deletedIds: string[] }).deletedIds, []);

    // Cho /tunnels/create hoàn tất
    releaseCreate();
    await enablePromise;

    // Giả lập trường hợp prefs chưa kịp ghi hoặc bị mất tunnelId:
    // đường hầm vừa tạo vẫn nằm trong recentlyCreated (< 5 phút) nên KHÔNG bị xoá
    setSetting('playit.servers', JSON.stringify({ 'srv-new': { enabled: true } }));
    await cleanupOrphanTunnels(undefined, true);
    assert.deepEqual((env as unknown as { deletedIds: string[] }).deletedIds, []);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: cleanupOrphanTunnels đọc lại prefs ngay trước khi xoá từng đường hầm', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;

  try {
    const store = readStore();
    store.servers = [
      {
        id: 'srv-racing',
        name: 'Racing',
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
      },
    ];
    writeStore(store);
    // Ban đầu prefs chưa có 'tun-second'
    setSetting('playit.servers', JSON.stringify({}));

    const deletedIds: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) {
        return makeJsonResponse({
          status: 'success',
          data: {
            agent_id: 'ag-1',
            account_status: 'verified',
            tunnels: [
              { id: 'tun-first-orphan', name: 'MCRiu - Old' },
              { id: 'tun-second-live', name: 'MCRiu - Racing' },
            ],
            pending: [],
          },
        });
      }
      if (url.endsWith('/tunnels/delete')) {
        const b = JSON.parse(String(init?.body)) as { tunnel_id: string };
        deletedIds.push(b.tunnel_id);
        // Trong lúc đang xoá tun-first-orphan, tun-second-live được ghi vào prefs
        if (b.tunnel_id === 'tun-first-orphan') {
          setSetting('playit.servers', JSON.stringify({ 'srv-racing': { enabled: true, tunnelId: 'tun-second-live' } }));
        }
        return makeJsonResponse({ status: 'success', data: {} });
      }
      return makeJsonResponse({ status: 'success', data: {} });
    }) as typeof fetch;

    await cleanupOrphanTunnels(undefined, true);
    assert.deepEqual(deletedIds, ['tun-first-orphan']);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: AgentVersionTooOld → chạy tạm playit.exe để agent báo phiên bản rồi tạo lại đường hầm', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  try {
    const store = readStore();
    store.servers = [
      {
        id: 'srv-fresh',
        name: 'Fresh',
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
      },
    ];
    writeStore(store);

    let createCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) {
        return makeJsonResponse({
          status: 'success',
          data: { agent_id: 'agent-1', agent_type: 'self-managed', account_status: 'ready', tunnels: [], pending: [], account_features: {} },
        });
      }
      if (url.endsWith('/tunnels/create')) {
        createCalls++;
        if (createCalls === 1) return makeJsonResponse({ status: 'fail', data: 'AgentVersionTooOld' });
        return makeJsonResponse({ status: 'success', data: { id: 'tun-after-warmup' } });
      }
      return makeJsonResponse({ status: 'success', data: null });
    }) as typeof fetch;

    _setWarmupRetryMsForTest(50);
    await setEnabled('srv-fresh', true);
    assert.equal(createCalls, 2);
    const prefs = JSON.parse(getSetting('playit.servers', '{}'));
    assert.equal(prefs['srv-fresh'].tunnelId, 'tun-after-warmup');
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: phiên bản khai khi liên kết khớp bản playit.exe đóng gói (scripts/fetch-playit.mjs)', async () => {
  const { PLAYIT_AGENT_VERSION } = await import('../backend/src/services/playit-service.js');
  const script = fs.readFileSync(path.join(process.cwd(), 'scripts', 'fetch-playit.mjs'), 'utf8');
  const bundled = /releases\/download\/v(\d+\.\d+\.\d+)\//.exec(script)?.[1];
  assert.ok(bundled, 'không đọc được phiên bản trong fetch-playit.mjs');
  assert.equal(PLAYIT_AGENT_VERSION, `playit ${bundled}`);
});

function seedOneServer(id: string) {
  const store = readStore();
  store.servers = [
    {
      id,
      name: id,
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
    },
  ];
  writeStore(store);
}

const RUNDATA_OK = {
  status: 'success',
  data: { agent_id: 'agent-1', agent_type: 'self-managed', account_status: 'ready', tunnels: [], pending: [], account_features: {} },
};

test('playit: bị giới hạn (429) thì ngừng gửi yêu cầu, không thử lại dồn dập', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  try {
    seedOneServer('srv-rate');
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response('{}', { status: 429, headers: { 'Retry-After': '120' } });
    }) as typeof fetch;

    await setEnabled('srv-rate', true);
    await setEnabled('srv-rate', true);
    await setEnabled('srv-rate', true);
    assert.equal(calls, 1, 'sau lần 429 đầu tiên không được gửi thêm yêu cầu nào');
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: nhiều lượt bật cùng lúc cho một server chỉ tạo đường hầm một lần', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  try {
    seedOneServer('srv-dup');
    let creates = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) return makeJsonResponse(RUNDATA_OK);
      if (url.endsWith('/tunnels/create')) {
        creates++;
        await new Promise((r) => setTimeout(r, 50));
        return makeJsonResponse({ status: 'success', data: { id: 'tun-once' } });
      }
      return makeJsonResponse({ status: 'success', data: null });
    }) as typeof fetch;

    await Promise.all([setEnabled('srv-dup', true), setEnabled('srv-dup', true), setEnabled('srv-dup', true)]);
    assert.equal(creates, 1);
  } finally {
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: server đang chạy mà chưa có đường hầm (lần trước lỗi) thì getStatus tự tạo lại, tối đa mỗi phút một lần', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  try {
    seedOneServer('srv-retry');
    setSetting('playit.servers', JSON.stringify({ 'srv-retry': { enabled: true } }));
    let creates = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) return makeJsonResponse(RUNDATA_OK);
      if (url.endsWith('/tunnels/create')) {
        creates++;
        return makeJsonResponse({ status: 'success', data: { id: 'tun-auto' } });
      }
      return makeJsonResponse({ status: 'success', data: null });
    }) as typeof fetch;

    // Server tắt: không tự tạo
    _setServerOnForTest(() => false);
    await getStatus('srv-retry');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(creates, 0);

    // Server bật: tự tạo một lần, gọi getStatus liên tục cũng không tạo thêm
    _setServerOnForTest(() => true);
    await getStatus('srv-retry');
    await new Promise((r) => setTimeout(r, 30));
    await getStatus('srv-retry');
    await getStatus('srv-retry');
    assert.equal(creates, 1);
    const prefs = JSON.parse(getSetting('playit.servers', '{}'));
    assert.equal(prefs['srv-retry'].tunnelId, 'tun-auto');
  } finally {
    _setServerOnForTest(null);
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});

test('playit: tài khoản hết chỗ (RequiresPlayitPremium) → báo dễ hiểu, problem=limit, không tự thử lại liên tục', async () => {
  const env = setupEnv();
  const origFetch = globalThis.fetch;
  try {
    seedOneServer('srv-full');
    let creates = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/agents/rundata')) return makeJsonResponse(RUNDATA_OK);
      if (url.endsWith('/tunnels/create')) {
        creates++;
        return makeJsonResponse({ status: 'fail', data: 'RequiresPlayitPremium' });
      }
      return makeJsonResponse({ status: 'success', data: null });
    }) as typeof fetch;

    _setServerOnForTest(() => true);
    const st = await setEnabled('srv-full', true);
    assert.equal(st.problem, 'limit');
    assert.match(String(st.error), /hết chỗ/);
    assert.equal(creates, 1);
    await getStatus('srv-full');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(creates, 1, 'không tự tạo lại khi người dùng cần xoá bớt đường hầm');

    // Tắt rồi bật lại (Thử lại) thì xoá cờ lỗi
    const off = await setEnabled('srv-full', false);
    assert.equal(off.problem, null);
  } finally {
    _setServerOnForTest(null);
    globalThis.fetch = origFetch;
    env.cleanup();
  }
});
