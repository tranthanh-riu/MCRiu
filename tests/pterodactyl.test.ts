import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setDataDir, getDataDir } from '../backend/src/config.js';
import { registerSafeStorage } from '../backend/src/db/secrets.js';
import {
  listPterodactylServers,
  testRemoteConnection,
  scanRemoteServer,
  createRemoteServer,
} from '../backend/src/backends/remote-service.js';
import {
  getRemoteBackend,
  registerBackendEventEmitter,
  disposeRemoteBackend,
} from '../backend/src/backends/registry.js';
import { createBackup } from '../backend/src/services/backup-service.js';
import { PterodactylMockServer } from './mocks/pterodactyl-mock.js';

test('Pterodactyl backend: 429 retry, auth error, WS console + token expiring/expired renewal, power, backup (mock)', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-ptero-e2e-'));
  setDataDir(tmpData);
  registerSafeStorage({
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
    decryptString: (b) => Buffer.from(b.toString('utf8').slice(4), 'base64').toString('utf8'),
  });

  const mock = new PterodactylMockServer({
    rateLimitFirstListCall: true,
    emitTokenExpiringAfterMs: 80,
    emitTokenExpiredAfterMs: 220,
  });
  const baseUrl = await mock.start();
  let createdId = '';

  try {
    // 1. Wrong API key returns official {"errors":[...]} message
    await assert.rejects(() => listPterodactylServers(baseUrl, 'ptlc_wrong_key'), /Unauthenticated|401/i);

    // 2. First valid call hits 429 -> retries with backoff -> succeeds
    const servers = await listPterodactylServers(baseUrl, mock.apiKey);
    assert.equal(mock.listCallCount, 2);
    assert.equal(servers.length, 1);
    assert.equal(servers[0].identifier, mock.serverId);

    // 3. Connection checklist & scan
    const input = {
      kind: 'pterodactyl' as const,
      name: servers[0].name,
      host: '127.0.0.1',
      // Cổng không ai dùng: tránh ping trúng server Minecraft thật đang chạy trên máy (25565)
      port: 1,
      panelUrl: baseUrl,
      panelApiKey: mock.apiKey,
      panelServerId: mock.serverId,
      memoryLimitMb: 4096,
    };
    const checks = await testRemoteConnection(input);
    assert.ok(checks.checks.find((c) => c.id === 'ptero-api')?.ok);
    assert.ok(checks.checks.find((c) => c.id === 'ptero-ws')?.ok);
    assert.ok(checks.checks.find((c) => c.id === 'ptero-files')?.ok);

    const scan = await scanRemoteServer(input);
    assert.equal(scan.type, 'paper');
    assert.equal(scan.mcVersion, '1.21.4');
    assert.equal(scan.pluginsCount, 1);
    assert.ok(scan.worlds.includes('world'));

    // 4. Create server & secret check
    const created = await createRemoteServer({ ...input, type: scan.type, mcVersion: scan.mcVersion });
    createdId = created.id;
    const storeRaw = fs.readFileSync(path.join(getDataDir(), 'store.json'), 'utf8');
    assert.ok(!storeRaw.includes(mock.apiKey));

    // 5. WebSocket console, token expiring + token expired renewal, sendCommand, power, metrics
    const logs: string[] = [];
    registerBackendEventEmitter((_sid, ev) => {
      if (ev.type === 'log') logs.push(ev.line.text);
    });
    const backend = getRemoteBackend(created.id)!;
    await backend.connect?.();
    await new Promise((r) => setTimeout(r, 420));

    // Both token expiring and token expired trigger renewal -> at least 3 auth tokens sent!
    assert.ok(mock.wsAuthTokens.length >= 3, `Expected >=3 WS auth tokens, got ${mock.wsAuthTokens.length}`);

    await backend.sendCommand('list');
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(mock.wsCommands.includes('list'));
    assert.ok(logs.some((l) => l.includes('Done (1.234s)!')));
    assert.ok(logs.some((l) => l.includes('0 of a max of 50 players')));

    await backend.start();
    await backend.restart();
    await backend.stop();
    await backend.kill();
    assert.deepEqual(mock.powerSignals, ['start', 'restart', 'stop', 'kill']);

    const metrics = backend.getMetrics();
    assert.ok(metrics.memoryMb > 0 && metrics.cpuPercent > 0);

    // 6. Backup via /backups API + fallback via /files/compress
    const bkp1 = await createBackup(created.id, 'api-backup');
    assert.ok(fs.existsSync(path.join(getDataDir(), 'backups', created.id, bkp1.fileName)));

    mock.allowPanelBackups = false;
    const bkp2 = await createBackup(created.id, 'compress-fallback');
    assert.ok(fs.existsSync(path.join(getDataDir(), 'backups', created.id, bkp2.fileName)));
    // Verify temporary .tar.gz was deleted from remote
    assert.ok(![...mock.vfs.keys()].some((k) => k.startsWith('/archive-') && k.endsWith('.tar.gz')));
  } finally {
    if (createdId) await disposeRemoteBackend(createdId);
    await mock.stop();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
