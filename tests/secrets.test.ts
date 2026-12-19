import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setDataDir, getDataDir } from '../backend/src/config.js';
import {
  registerSafeStorage,
  saveServerSecrets,
  getServerSecrets,
  deleteServerSecrets,
} from '../backend/src/db/secrets.js';
import { createRemoteServer } from '../backend/src/backends/remote-service.js';
import { getServer, listServers } from '../backend/src/services/server-manager.js';
import { disposeRemoteBackend } from '../backend/src/backends/registry.js';

test('secrets are encrypted and never leak to store.json, logs, or renderer payloads', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-secrets-test-'));
  setDataDir(tmpDir);

  // Mock Electron safeStorage
  registerSafeStorage({
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from('MOCKENC:' + Buffer.from(plain, 'utf8').toString('base64'), 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      assert.ok(s.startsWith('MOCKENC:'), 'Expected encrypted blob');
      return Buffer.from(s.slice('MOCKENC:'.length), 'base64').toString('utf8');
    },
  });

  const secrets = {
    rconPassword: 'RCON_TOP_SECRET_12345',
    filePassword: 'SFTP_TOP_SECRET_67890',
    pterodactylApiKey: 'ptlc_TOP_SECRET_API_KEY_ABCDE',
  };

  // Capture console output to verify no secret is logged
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

  let createdId = '';
  try {
    // 1. Direct roundtrip
    saveServerSecrets('srv-unit', secrets);
    const loaded = getServerSecrets('srv-unit');
    assert.deepEqual(loaded, secrets);

    // 2. Create remote server through service
    const created = await createRemoteServer({
      kind: 'ftp-rcon',
      name: 'Secret Audit Server',
      host: '127.0.0.1',
      port: 25565,
      fileProtocol: 'sftp',
      fileHost: '127.0.0.1',
      filePort: 22,
      fileUser: 'mcuser',
      filePassword: secrets.filePassword,
      remoteDir: '/',
      rconEnabled: true,
      rconHost: '127.0.0.1',
      rconPort: 25575,
      rconPassword: secrets.rconPassword,
      type: 'paper',
      mcVersion: '1.21.4',
    });
    createdId = created.id;

    // 3. Audit store.json, secrets.enc.json, renderer payloads, and console logs
    const storeRaw = fs.readFileSync(path.join(getDataDir(), 'store.json'), 'utf8');
    const encRaw = fs.readFileSync(path.join(getDataDir(), 'secrets.enc.json'), 'utf8');
    const rendererPayloads = JSON.stringify({
      created,
      single: getServer(created.id),
      list: listServers(),
    });
    const allLogs = capturedLogs.join('\n');

    for (const secretValue of Object.values(secrets)) {
      assert.ok(!storeRaw.includes(secretValue), `Secret leaked in store.json: ${secretValue}`);
      assert.ok(!encRaw.includes(secretValue), `Plaintext secret found in secrets.enc.json: ${secretValue}`);
      assert.ok(!rendererPayloads.includes(secretValue), `Secret leaked to renderer payload: ${secretValue}`);
      assert.ok(!allLogs.includes(secretValue), `Secret leaked to console logs: ${secretValue}`);
    }

    // 4. Delete secrets
    deleteServerSecrets('srv-unit');
    assert.deepEqual(getServerSecrets('srv-unit'), {});
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
    if (createdId) await disposeRemoteBackend(createdId);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
