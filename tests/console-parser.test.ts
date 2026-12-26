import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseConsoleLine, parseJoinIssueFromLine, stripAnsi } from '../backend/src/services/console-parser.js';
import { setDataDir } from '../backend/src/config.js';
import { updateStore } from '../backend/src/db/store.js';
import { formatRestartDivider, getServer, startServer } from '../backend/src/services/server-manager.js';

test('parseConsoleLine: Paper and Vanilla/Fabric/Forge join & left + Geyser prefixes', () => {
  // Paper format
  assert.equal(parseConsoleLine('[12:34:56 INFO]: Steve joined the game', { port: 25565 }).playerJoined, 'Steve');
  assert.equal(parseConsoleLine('[12:35:00 INFO]: Steve left the game', { port: 25565 }).playerLeft, 'Steve');

  // Vanilla / Fabric format
  assert.equal(
    parseConsoleLine('[12:34:56] [Server thread/INFO]: Alex joined the game', { port: 25565 }).playerJoined,
    'Alex'
  );
  assert.equal(
    parseConsoleLine('[12:35:00] [Server thread/INFO] [minecraft/PlayerList]: Alex left the game', { port: 25565 })
      .playerLeft,
    'Alex'
  );

  // Geyser / Floodgate Bedrock usernames (. and *)
  assert.equal(
    parseConsoleLine('[12:36:00 INFO]: .BedrockPlayer joined the game', { port: 25565 }).playerJoined,
    '.BedrockPlayer'
  );
  assert.equal(
    parseConsoleLine('[12:36:10] [Server thread/INFO]: *FloodgateUser left the game', { port: 25565 }).playerLeft,
    '*FloodgateUser'
  );
});

test('parseConsoleLine: ignores spoofed join/left from chat and say commands', () => {
  const spoofLines = [
    '[12:34:56 INFO]: [Server] hello: Eve joined the game',
    '[12:34:56 INFO]: <Alice> Eve joined the game',
    '[12:34:56 INFO]: [Not Secure] <Alice> Eve left the game',
    '[12:34:56] [Server thread/INFO]: [Server] Eve joined the game',
    '[12:34:56] [Server thread/INFO]: <Bob> FakeUser left the game',
    'Eve joined the game',
  ];
  for (const line of spoofLines) {
    const res = parseConsoleLine(line, { port: 25565 });
    assert.equal(res.playerJoined, undefined, `Should ignore spoofed join: ${line}`);
    assert.equal(res.playerLeft, undefined, `Should ignore spoofed left: ${line}`);
  }
});

test('parseConsoleLine: parses `list` output accurately (with players and empty)', () => {
  const res1 = parseConsoleLine(
    '[12:34:56 INFO]: There are 2 of a max of 20 players online: Steve, .BedrockUser',
    { port: 25565 }
  );
  assert.deepEqual(res1.playerList, { online: 2, max: 20, players: ['Steve', '.BedrockUser'] });

  const res2 = parseConsoleLine(
    '[12:34:56] [Server thread/INFO]: There are 0 of a max of 50 players online:',
    { port: 25565 }
  );
  assert.deepEqual(res2.playerList, { online: 0, max: 50, players: [] });
});

test('parseConsoleLine: TPS with dot, Vietnamese comma, and Purpur 5s/1m/5m/15m format', () => {
  // Paper dot
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 1m, 5m, 15m: *20.0, *20.0, *20.0', { port: 25565 }).tps,
    20
  );
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 1m, 5m, 15m: 19.5, 19.8, 20.0', { port: 25565 }).tps,
    19.5
  );

  // Paper Vietnamese decimal comma
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 1m, 5m, 15m: 20,0, 20,0, 20,0', { port: 25565 }).tps,
    20
  );
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 1m, 5m, 15m: 19,5, 19,8, 20,0', { port: 25565 }).tps,
    19.5
  );

  // Purpur 5s, 1m, 5m, 15m (extracts 1m value = 2nd number)
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 5s, 1m, 5m, 15m: 20.0, 19.4, 19.8, 20.0', { port: 25565 }).tps,
    19.4
  );
  assert.equal(
    parseConsoleLine('[12:00:00 INFO]: TPS from last 5s, 1m, 5m, 15m: 20,0, 18,7, 19,2, 19,9', { port: 25565 }).tps,
    18.7
  );
});

test('parseConsoleLine: recognizes FAILED TO BIND, OutOfMemoryError, UnsupportedClassVersionError, EULA', () => {
  const bind = parseConsoleLine('[12:00:00 WARN]: **** FAILED TO BIND TO PORT!', { port: 25565 });
  assert.equal(bind.fatalError?.code, 'PORT_IN_USE');
  assert.ok(bind.fatalError?.message.includes('25565'));

  const bind2 = parseConsoleLine('java.net.BindException: Address already in use: bind', { port: 25570 });
  assert.equal(bind2.fatalError?.code, 'PORT_IN_USE');
  assert.ok(bind2.fatalError?.message.includes('25570'));

  const oom = parseConsoleLine('Exception in thread "Server thread" java.lang.OutOfMemoryError: Java heap space', {
    port: 25565,
  });
  assert.equal(oom.fatalError?.code, 'OUT_OF_MEMORY');
  assert.ok(oom.fatalError?.message.includes('hết RAM'));

  const javaVer = parseConsoleLine(
    'java.lang.UnsupportedClassVersionError: net/minecraft/bundler/Main has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0',
    { port: 25565 }
  );
  assert.equal(javaVer.fatalError?.code, 'UNSUPPORTED_JAVA');
  assert.equal(javaVer.fatalError?.suggestJavaMajor, 21);

  const eula = parseConsoleLine('[12:00:00 WARN]: Failed to load eula.txt', { port: 25565 });
  assert.equal(eula.fatalError?.code, 'EULA_REQUIRED');
});

test('parseConsoleLine: recognizes plugin load/enable errors and Fabric/Forge missing mods', () => {
  const p1 = parseConsoleLine("[12:00:01 ERROR]: Could not load 'plugins/BrokenPlugin.jar' in folder 'plugins'", {
    port: 25565,
  });
  assert.equal(p1.pluginError?.plugin, 'BrokenPlugin.jar');

  const p2 = parseConsoleLine('[12:00:02 ERROR]: Error occurred while enabling BadShop v1.2.3 (Is it up to date?)', {
    port: 25565,
  });
  assert.equal(p2.pluginError?.plugin, 'BadShop');

  // Fabric incompatible mods
  const fabStart = parseConsoleLine('[12:00:00] [main/ERROR]: Incompatible mods found!', { port: 25565 });
  assert.equal(fabStart.modDependencyStart, true);
  assert.equal(fabStart.fatalError?.code, 'MOD_DEPENDENCY');
  const fabDep = parseConsoleLine('	- Install fabric-api, version 0.100.0 or later.', {
    port: 25565,
    capturingModIssue: true,
  });
  assert.ok(fabDep.modDependencyLine?.includes('fabric-api'));

  // Forge missing mandatory dependency
  const forgeStart = parseConsoleLine('[12:00:00] [main/ERROR]: Missing or unsupported mandatory dependencies:', {
    port: 25565,
  });
  assert.equal(forgeStart.modDependencyStart, true);
  const forgeDep = parseConsoleLine(
    "	Mod ID: 'geckolib', Requested by: 'alexsmobs', Expected range: '[4.0,)', Actual version: '[MISSING]'",
    { port: 25565, capturingModIssue: true }
  );
  assert.equal(forgeDep.modDependencyLine, 'geckolib');
});

test('startServer integration: rejects with clear Vietnamese error when port is occupied', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-port-busy-'));
  setDataDir(tmpDir);

  // Occupy a free port with a dummy TCP server
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', () => resolve()));
  const busyPort = (blocker.address() as net.AddressInfo).port;

  try {
    const srvId = 'busy-port-srv';
    const srvDir = path.join(tmpDir, 'servers', srvId);
    fs.mkdirSync(srvDir, { recursive: true });
    fs.writeFileSync(path.join(srvDir, 'paper.jar'), 'dummy', 'utf8');
    fs.writeFileSync(path.join(srvDir, 'eula.txt'), 'eula=true\n', 'utf8');

    updateStore((st) => {
      st.servers.push({
        id: srvId,
        name: 'Busy Port Paper',
        kind: 'local',
        type: 'paper',
        mcVersion: '1.21.4',
        loaderVersion: null,
        jarFile: 'paper.jar',
        minRamMb: 512,
        maxRamMb: 1024,
        port: busyPort,
        javaPath: null,
        jvmArgs: '',
        autoRestart: false,
        eulaAccepted: true,
        rootDir: null,
        importedNeedsBackupPrompt: false,
        createdAt: new Date().toISOString(),
      });
    });

    await assert.rejects(
      () => startServer(srvId),
      (err: Error & { code?: string }) => {
        assert.equal(err.code, 'PORT_IN_USE');
        assert.ok(err.message.includes(`Cổng ${busyPort} đang bị chương trình khác dùng`));
        return true;
      }
    );

    const summary = getServer(srvId);
    assert.equal(summary?.status, 'error');
    assert.ok(summary?.lastError?.includes(String(busyPort)));
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stripAnsi: removes standard ANSI sequences and orphaned SGR codes only when reset code present', () => {
  // 256-color + reset with ESC
  assert.equal(
    stripAnsi('[11:40:01 INFO]: \x1b[38;5;11m__1____ joined the game\x1b[0m'),
    '[11:40:01 INFO]: __1____ joined the game'
  );
  // Bold red with ESC (even without reset)
  assert.equal(stripAnsi('\x1b[1;31mERROR: something failed'), 'ERROR: something failed');
  assert.equal(stripAnsi('\x1b[1;31mERROR: something failed\x1b[0m'), 'ERROR: something failed');
  // Lost ESC character WITH [0m or [m reset marker -> stripped
  assert.equal(
    stripAnsi('[11:40:01 INFO]: [38;5;11m__1____ joined the game[0m'),
    '[11:40:01 INFO]: __1____ joined the game'
  );
  assert.equal(stripAnsi('[1;31mFatal[m'), 'Fatal');
  // Normal chat WITHOUT [0m/[m reset marker -> MUST be preserved!
  assert.equal(stripAnsi('[11:40:01 INFO]: <Steve> hẹn [5m] nhé'), '[11:40:01 INFO]: <Steve> hẹn [5m] nhé');
  assert.equal(
    stripAnsi('[12:35:00] [Server thread/INFO] [minecraft/PlayerList]: Alex left the game[0m'),
    '[12:35:00] [Server thread/INFO] [minecraft/PlayerList]: Alex left the game'
  );
  assert.equal(stripAnsi('[11:40:01 INFO]: <Alex> [30m nữa] mình vào'), '[11:40:01 INFO]: <Alex> [30m nữa] mình vào');
  // Normal Minecraft brackets are preserved untouched
  assert.equal(stripAnsi('[11:40:01 INFO]: [Server] Hello [world] [0]'), '[11:40:01 INFO]: [Server] Hello [world] [0]');

  // parseConsoleLine works on both escaped and ESC-lost ANSI lines
  assert.equal(
    parseConsoleLine('[11:40:01 INFO]: [38;5;11m__1____ joined the game[0m', { port: 25565 }).playerJoined,
    '__1____'
  );
  assert.equal(
    parseConsoleLine('[11:40:01 INFO]: \x1b[38;5;11m__1____ joined the game\x1b[0m', { port: 25565 }).playerJoined,
    '__1____'
  );
});

test('parseJoinIssueFromLine: detects all 6 common player join failure patterns', () => {
  const wl = parseJoinIssueFromLine('[12:00:00 INFO]: Disconnecting Steve (/1.2.3.4:5555): You are not whitelisted on this server!');
  assert.equal(wl?.code, 'NOT_WHITELISTED');
  assert.equal(wl?.playerName, 'Steve');

  const ban = parseJoinIssueFromLine('[12:00:01 INFO]: Disconnecting GriefGuy (/1.2.3.4:5555): You are banned from this server.');
  assert.equal(ban?.code, 'BANNED');
  assert.equal(ban?.playerName, 'GriefGuy');

  const verify = parseJoinIssueFromLine('[12:00:02 INFO]: Disconnecting CrackedJoe (/1.2.3.4:5555): Failed to verify username!');
  assert.equal(verify?.code, 'FAILED_VERIFY_USERNAME');
  assert.equal(verify?.playerName, 'CrackedJoe');

  const outdatedClient = parseJoinIssueFromLine("[12:00:03 INFO]: Disconnecting OldPlayer (/1.2.3.4:5555): Outdated client! Please use 1.21.4");
  assert.equal(outdatedClient?.code, 'OUTDATED_VERSION');

  const outdatedServer = parseJoinIssueFromLine("[12:00:04 INFO]: Disconnecting NewPlayer (/1.2.3.4:5555): Outdated server! I'm still on 1.21.4");
  assert.equal(outdatedServer?.code, 'OUTDATED_VERSION');

  const timeout = parseJoinIssueFromLine('[12:00:05 INFO]: LaggyFriend lost connection: Timed out');
  assert.equal(timeout?.code, 'TIMED_OUT');
  assert.equal(timeout?.playerName, 'LaggyFriend');

  const refused = parseJoinIssueFromLine('[12:00:06 WARN]: Connection refused: getsockopt');
  assert.equal(refused?.code, 'CONNECTION_REFUSED');

  assert.equal(parseJoinIssueFromLine('[12:00:07 INFO]: Steve joined the game'), null);
});

test('parseConsoleLine: detects Paper outdated release notice', () => {
  const res = parseConsoleLine(
    '[11:40:01 INFO]: *** You are running a version of Paper that is 6 release(s) behind the latest stable release. ***',
    { port: 25565 }
  );
  assert.deepEqual(res.paperOutdated, { behind: 6 });

  const clean = parseConsoleLine('[11:40:01 INFO]: Done (4.200s)! For help, type "help"', { port: 25565 });
  assert.equal(clean.paperOutdated, undefined);
});

test('formatRestartDivider: formats Vietnamese and English restart divider lines', () => {
  const ts = new Date(2026, 11, 19, 9, 5, 0).getTime();
  assert.equal(formatRestartDivider(ts, 'vi'), '— Server đã khởi động lại lúc 09:05 —');
  assert.equal(formatRestartDivider(ts, 'en'), '— Server restarted at 09:05 —');
});

test('parseConsoleLine: crash vì mod làm cho Minecraft khác (classTweaker/accessWidener) → chỉ đích danh mod', () => {
  const ctx = { port: 25565, requiredJavaMajor: null, capturingModIssue: false };
  const a = parseConsoleLine('Caused by: java.lang.RuntimeException: Failed to read classTweaker file from mod modernfix', ctx);
  assert.equal(a.fatalError?.code, 'MOD_WRONG_MINECRAFT');
  assert.equal(a.fatalError?.badModId, 'modernfix');
  const b = parseConsoleLine('[11:17:39] [main/ERROR]: Failed to read accessWidener file from mod c2me-base', ctx);
  assert.equal(b.fatalError?.badModId, 'c2me-base');
});
