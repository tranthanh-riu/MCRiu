import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { setDataDir } from '../backend/src/config.js';
import { registerSafeStorage } from '../backend/src/db/secrets.js';
import { getAvailableVersions } from '../backend/src/services/version-service.js';
import {
  acceptEula,
  createServer,
  getServer,
  getServerDir,
  onAnyServerEvent,
  sendCommand,
  startServer,
  stopAllRunningServers,
  stopServer,
} from '../backend/src/services/server-manager.js';
import { testRemoteConnection, createRemoteServer } from '../backend/src/backends/remote-service.js';
import {
  getFileAdapter,
  getRemoteBackend,
  disposeRemoteBackend,
} from '../backend/src/backends/registry.js';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function waitForCondition(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (check()) return resolve();
    const start = Date.now();
    const iv = setInterval(() => {
      if (check()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(iv);
        reject(new Error(`Timeout waiting for: ${label}`));
      }
    }, 250);
  });
}

test(
  'Local Paper server lifecycle + RCON remote integration (real Paper server)',
  { timeout: 240_000 },
  async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-local-rcon-'));
    setDataDir(tmpData);
    registerSafeStorage({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s, 'utf8').toString('base64'), 'utf8'),
      decryptString: (b) => Buffer.from(b.toString('utf8').slice(4), 'base64').toString('utf8'),
    });

    const gamePort = await getFreePort();
    const rconPort = await getFreePort();
    const rconPassword = 'test-rcon-secret-pw';

    let localServerId = '';
    let remoteServerId = '';

    try {
      // Pick latest stable Paper version
      const versions = await getAvailableVersions('paper');
      const mcVersion = versions[0];

      // ===== Part 1: Local Paper regression (Create -> Start -> Done -> list -> Stop) =====
      const created = await createServer({
        name: 'Test Paper Local',
        type: 'paper',
        mcVersion,
        minRamMb: 512,
        maxRamMb: 1024,
        port: gamePort,
      });
      localServerId = created.id;

      // Wait until installation finishes (status === 'stopped')
      await waitForCondition(() => {
        const s = getServer(localServerId);
        if (s?.status === 'crashed') throw new Error('Server installation failed');
        return s?.status === 'stopped';
      }, 120_000, 'Paper download & install');

      acceptEula(localServerId);

      const localLogs: string[] = [];
      const unsub = onAnyServerEvent((sid, ev) => {
        if (sid === localServerId && ev.type === 'log') localLogs.push(ev.line.text);
      });

      await startServer(localServerId);
      await waitForCondition(
        () => localLogs.some((l) => /Done \([0-9.]+s\)!/i.test(l)),
        120_000,
        'Local Paper Done'
      );

      sendCommand(localServerId, 'list');
      await waitForCondition(
        () => localLogs.some((l) => /players online/i.test(l)),
        15_000,
        'Local Paper list command output'
      );

      await stopServer(localServerId);
      await waitForCondition(() => getServer(localServerId)?.status === 'stopped', 30_000, 'Local Paper clean stop');
      assert.equal(getServer(localServerId)?.status, 'stopped');
      unsub();

      // ===== Part 2: Enable RCON and connect as Remote (127.0.0.1) =====
      const serverDir = getServerDir(localServerId);
      const propsPath = path.join(serverDir, 'server.properties');
      let props = fs.existsSync(propsPath) ? fs.readFileSync(propsPath, 'utf8') : '';
      const setProp = (k: string, v: string) => {
        const re = new RegExp(`^${k}=.*$`, 'm');
        props = re.test(props) ? props.replace(re, `${k}=${v}`) : `${props}\n${k}=${v}`;
      };
      setProp('enable-rcon', 'true');
      setProp('rcon.port', String(rconPort));
      setProp('rcon.password', rconPassword);
      fs.writeFileSync(propsPath, props.trim() + '\n', 'utf8');

      const rconBootLogs: string[] = [];
      const unsub2 = onAnyServerEvent((sid, ev) => {
        if (sid === localServerId && ev.type === 'log') rconBootLogs.push(ev.line.text);
      });

      await startServer(localServerId);
      await waitForCondition(
        () =>
          rconBootLogs.some((l) => /Done \([0-9.]+s\)!/i.test(l)) &&
          rconBootLogs.some((l) => /RCON running/i.test(l)),
        120_000,
        'Paper boot with RCON'
      );

      const remoteInput = {
        kind: 'ftp-rcon' as const,
        name: 'Loopback RCON Remote',
        host: '127.0.0.1',
        port: gamePort,
        fileProtocol: 'none' as const,
        localRootDir: serverDir,
        rconEnabled: true,
        rconHost: '127.0.0.1',
        rconPort,
        rconPassword,
        type: 'paper' as const,
        mcVersion,
      };

      const checkRes = await testRemoteConnection(remoteInput);
      assert.ok(checkRes.checks.find((c) => c.id === 'rcon')?.ok, 'RCON check failed');

      const remoteSrv = await createRemoteServer(remoteInput);
      remoteServerId = remoteSrv.id;

      const remoteLogs: string[] = [];
      const unsubRemote = onAnyServerEvent((sid, ev) => {
        if (sid === remoteServerId && ev.type === 'log') remoteLogs.push(ev.line.text);
      });

      const backend = getRemoteBackend(remoteServerId)!;
      await backend.connect?.();

      // Send list over RCON
      await backend.sendCommand('list');
      await waitForCondition(
        () => remoteLogs.some((l) => /players online/i.test(l)),
        10_000,
        'RCON list response'
      );

      // Install a plugin via FileAdapter
      const dummyJar = path.join(tmpData, 'DummyRconPlugin.jar');
      fs.writeFileSync(dummyJar, 'dummy-jar-content');
      const fa = getFileAdapter(remoteServerId);
      await fa.upload(dummyJar, 'plugins/DummyRconPlugin.jar');
      assert.equal(fs.existsSync(path.join(serverDir, 'plugins', 'DummyRconPlugin.jar')), true);

      // Stop server via RCON
      await backend.stop();
      await waitForCondition(() => getServer(localServerId)?.status === 'stopped', 30_000, 'Paper clean stop via RCON');
      assert.equal(getServer(localServerId)?.status, 'stopped');
      unsubRemote();
      unsub2();
    } finally {
      if (remoteServerId) await disposeRemoteBackend(remoteServerId);
      await stopAllRunningServers().catch(() => {});
      fs.rmSync(tmpData, { recursive: true, force: true });
    }
  }
);
