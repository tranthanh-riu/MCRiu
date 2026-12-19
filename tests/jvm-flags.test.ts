import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildJvmLaunchArgs,
  clearJvmProbeCache,
  getAikarFlags,
  getRamRecommendation,
  hasCustomGcOrAikarFlags,
  mergeUserJvmArgsFile,
  type JavaProbeRunner,
} from '../backend/src/services/jvm-flags.js';
import { setDataDir } from '../backend/src/config.js';
import { createServer, updateServerSettings } from '../backend/src/services/server-manager.js';
import { importExistingServer } from '../backend/src/services/import-service.js';

const alwaysOkRunner: JavaProbeRunner = async () => ({ ok: true, output: 'openjdk version "21.0.5"' });

test('buildJvmLaunchArgs generates correct flags for balanced, performance, eco, and custom modes', async () => {
  clearJvmProbeCache();

  // Balanced: Aikar's flags + Xms = 50% Xmx
  const balanced = await buildJvmLaunchArgs({
    ramMode: 'balanced',
    minRamMb: 512,
    maxRamMb: 4096,
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.equal(balanced.xmsMb, 2048);
  assert.equal(balanced.xmxMb, 4096);
  assert.ok(balanced.jvmFlags.includes('-Xms2048M'));
  assert.ok(balanced.jvmFlags.includes('-Xmx4096M'));
  assert.ok(balanced.jvmFlags.includes('-XX:+UseG1GC'));
  assert.ok(balanced.jvmFlags.includes('-XX:G1HeapRegionSize=8M'));
  assert.ok(!balanced.jvmFlags.includes('-XX:+AlwaysPreTouch'));

  // Performance: Aikar's flags + Xms = Xmx + AlwaysPreTouch
  const perf = await buildJvmLaunchArgs({
    ramMode: 'performance',
    minRamMb: 512,
    maxRamMb: 4096,
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.equal(perf.xmsMb, 4096);
  assert.ok(perf.jvmFlags.includes('-Xms4096M'));
  assert.ok(perf.jvmFlags.includes('-XX:+AlwaysPreTouch'));

  // Eco: G1GC + small Xms (512M) + G1PeriodicGCInterval=15000, NO AlwaysPreTouch
  const eco = await buildJvmLaunchArgs({
    ramMode: 'eco',
    minRamMb: 2048,
    maxRamMb: 4096,
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.equal(eco.xmsMb, 512);
  assert.ok(eco.jvmFlags.includes('-Xms512M'));
  assert.ok(eco.jvmFlags.includes('-XX:G1PeriodicGCInterval=15000'));
  assert.ok(!eco.jvmFlags.includes('-XX:+AlwaysPreTouch'));

  // Custom: ONLY user's customJvmArgs, NO auto Aikar flags
  const custom = await buildJvmLaunchArgs({
    ramMode: 'custom',
    minRamMb: 1024,
    maxRamMb: 3072,
    customJvmArgs: '-XX:+UseZGC -Dmy.flag=1',
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.equal(custom.xmsMb, 1024);
  assert.ok(custom.jvmFlags.includes('-XX:+UseZGC'));
  assert.ok(custom.jvmFlags.includes('-Dmy.flag=1'));
  assert.ok(!custom.jvmFlags.includes('-XX:+UseG1GC'));
});

test('getAikarFlags switches to large-heap (>12 GB) values cleanly', () => {
  const large = getAikarFlags(16384);
  assert.ok(large.includes('-XX:G1NewSizePercent=40'));
  assert.ok(large.includes('-XX:G1MaxNewSizePercent=50'));
  assert.ok(large.includes('-XX:G1HeapRegionSize=16M'));
  assert.ok(large.includes('-XX:G1ReservePercent=15'));
  assert.ok(large.includes('-XX:InitiatingHeapOccupancyPercent=20'));
});

test('filterSupportedFlags drops unsupported/obsolete flags and caches per Java path', async () => {
  clearJvmProbeCache();
  let calls = 0;

  // Simulate Java 27 rejecting PerfDisableSharedMem as obsolete & Ignoring G1MixedGCLiveThresholdPercent
  const mockJava27: JavaProbeRunner = async (_bin, args) => {
    calls++;
    if (args.includes('-XX:+PerfDisableSharedMem')) {
      return { ok: false, output: 'Unrecognized VM option \'PerfDisableSharedMem\'' };
    }
    if (args.includes('-XX:G1MixedGCLiveThresholdPercent=90')) {
      return { ok: true, output: 'OpenJDK 64-Bit Server VM warning: Ignoring option G1MixedGCLiveThresholdPercent; support was removed' };
    }
    return { ok: true, output: 'openjdk version "27.0.1"' };
  };

  const first = await buildJvmLaunchArgs({
    ramMode: 'balanced',
    minRamMb: 1024,
    maxRamMb: 2048,
    javaBin: '/mock/java27',
    probeRunner: mockJava27,
  });
  assert.ok(first.droppedFlags.includes('-XX:+PerfDisableSharedMem'));
  assert.ok(first.droppedFlags.includes('-XX:G1MixedGCLiveThresholdPercent=90'));
  assert.ok(!first.jvmFlags.includes('-XX:+PerfDisableSharedMem'));
  assert.ok(!first.jvmFlags.includes('-XX:G1MixedGCLiveThresholdPercent=90'));
  assert.ok(first.jvmFlags.includes('-XX:+UseG1GC'));

  const callsAfterFirst = calls;
  // Second call for the same Java binary must hit cache (0 new probe calls!)
  const second = await buildJvmLaunchArgs({
    ramMode: 'balanced',
    minRamMb: 1024,
    maxRamMb: 2048,
    javaBin: '/mock/java27',
    probeRunner: mockJava27,
  });
  assert.equal(calls, callsAfterFirst);
  assert.deepEqual(second.droppedFlags, first.droppedFlags);
});

test('mergeUserJvmArgsFile preserves user-added lines outside managed block', () => {
  const existing = '# User custom comment\n-Dcustom.opt=true\n';
  const merged1 = mergeUserJvmArgsFile(existing, ['-Xms1024M', '-Xmx2048M']);
  assert.ok(merged1.includes('-Dcustom.opt=true'));
  assert.ok(merged1.includes('-Xms1024M'));

  const merged2 = mergeUserJvmArgsFile(merged1, ['-Xms2048M', '-Xmx4096M']);
  assert.ok(merged2.includes('-Dcustom.opt=true'));
  assert.ok(merged2.includes('-Xmx4096M'));
  assert.ok(!merged2.includes('-Xmx2048M'));
});

test('getRamRecommendation recommends by server type & emits yellow/red warnings', () => {
  // Paper on 16 GB machine with 4 GB selected -> OK
  const paperOk = getRamRecommendation({
    totalRamMb: 16384,
    freeRamMb: 10000,
    serverType: 'paper',
    selectedMaxRamMb: 4096,
  });
  assert.equal(paperOk.recommendedMinMb, 2048);
  assert.equal(paperOk.recommendedMaxMb, 4096);
  assert.equal(paperOk.warningLevel, 'none');

  // Forge / many mods -> 6-8 GB
  const forgeRec = getRamRecommendation({
    totalRamMb: 16384,
    freeRamMb: 10000,
    serverType: 'forge',
    modCount: 45,
    selectedMaxRamMb: 6144,
  });
  assert.equal(forgeRec.recommendedMinMb, 6144);
  assert.equal(forgeRec.recommendedMaxMb, 8192);

  // Yellow warning: selectedMaxRamMb > total - 3 GB (14 GB on 16 GB machine)
  const yellow = getRamRecommendation({
    totalRamMb: 16384,
    freeRamMb: 15000,
    serverType: 'paper',
    selectedMaxRamMb: 14000,
  });
  assert.equal(yellow.warningLevel, 'warn');

  // Red warning: running + selected > free RAM
  const red = getRamRecommendation({
    totalRamMb: 16384,
    freeRamMb: 6000,
    serverType: 'paper',
    selectedMaxRamMb: 4096,
    runningServersMaxRamMb: 4096,
  });
  assert.equal(red.warningLevel, 'danger');
});

test('buildJvmLaunchArgs skips GC/Aikar when user selects GC and deduplicates flags by name', async () => {
  clearJvmProbeCache();

  // 1. User already picked ZGC -> no G1GC or Aikar flags added
  const withZgc = await buildJvmLaunchArgs({
    ramMode: 'balanced',
    minRamMb: 1024,
    maxRamMb: 4096,
    customJvmArgs: '-XX:+UseZGC -XX:+ZGenerational',
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.ok(withZgc.jvmFlags.includes('-XX:+UseZGC'));
  assert.ok(!withZgc.jvmFlags.includes('-XX:+UseG1GC'));
  assert.ok(!withZgc.jvmFlags.includes('-Daikars.new.flags=true'));

  // 2. User overrides individual flags without choosing GC -> those flags are NOT duplicated
  const withOverrides = await buildJvmLaunchArgs({
    ramMode: 'balanced',
    minRamMb: 1024,
    maxRamMb: 4096,
    customJvmArgs: '-XX:MaxGCPauseMillis=50 -XX:-DisableExplicitGC -Dusing.aikars.flags=custom',
    javaBin: '/mock/java21',
    probeRunner: alwaysOkRunner,
  });
  assert.equal(withOverrides.jvmFlags.filter((f) => f.startsWith('-XX:MaxGCPauseMillis=')).length, 1);
  assert.ok(withOverrides.jvmFlags.includes('-XX:MaxGCPauseMillis=50'));
  assert.ok(!withOverrides.jvmFlags.includes('-XX:+DisableExplicitGC'));
  assert.ok(withOverrides.jvmFlags.includes('-XX:-DisableExplicitGC'));
  assert.equal(withOverrides.jvmFlags.filter((f) => f.startsWith('-Dusing.aikars.flags=')).length, 1);
  assert.ok(withOverrides.jvmFlags.includes('-XX:+UseG1GC'));

  // 3. hasCustomGcOrAikarFlags detection
  assert.equal(hasCustomGcOrAikarFlags('-XX:+UseShenandoahGC'), true);
  assert.equal(hasCustomGcOrAikarFlags('-XX:+UseParallelGC'), true);
  assert.equal(hasCustomGcOrAikarFlags('-XX:+UseSerialGC'), true);
  assert.equal(hasCustomGcOrAikarFlags('-XX:+UseG1GC'), true);
  assert.equal(hasCustomGcOrAikarFlags('-Dusing.aikars.flags=https://mcflags.emc.gs'), true);
  assert.equal(hasCustomGcOrAikarFlags('-Dfoo=bar'), false);
});

test('Xms <= Xmx invariant holds for all modes and backend rejects maxRamMb < 512', async () => {
  clearJvmProbeCache();

  // Even if called directly with maxRamMb < 512, Xms must NEVER exceed Xmx
  for (const mode of ['balanced', 'performance', 'eco', 'custom'] as const) {
    const res = await buildJvmLaunchArgs({
      ramMode: mode,
      minRamMb: 512,
      maxRamMb: 384,
      javaBin: '/mock/java21',
      probeRunner: alwaysOkRunner,
    });
    assert.ok(res.xmsMb <= res.xmxMb, `Mode ${mode}: expected Xms (${res.xmsMb}) <= Xmx (${res.xmxMb})`);
  }

  // Backend createServer & updateServerSettings reject maxRamMb < 512
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-ram-val-'));
  setDataDir(tmpDir);
  try {
    await assert.rejects(
      () =>
        createServer({
          name: 'Too Small',
          type: 'paper',
          mcVersion: '1.21.4',
          minRamMb: 256,
          maxRamMb: 384,
          port: 25565,
        }),
      /512/
    );

    // Import server with Aikar/GC flags -> ramMode = 'custom'; without -> ramMode = 'balanced'
    const sampleDir = path.join(tmpDir, 'sample-srv');
    fs.mkdirSync(sampleDir, { recursive: true });
    fs.writeFileSync(path.join(sampleDir, 'paper-1.21.4.jar'), 'dummy');
    fs.writeFileSync(path.join(sampleDir, 'eula.txt'), 'eula=true\n');

    const importedCustom = await importExistingServer({
      sourcePath: sampleDir,
      mode: 'in-place',
      name: 'Imported ZGC',
      type: 'paper',
      mcVersion: '1.21.4',
      jarFile: 'paper-1.21.4.jar',
      minRamMb: 1024,
      maxRamMb: 2048,
      jvmArgs: '-XX:+UseZGC',
      port: 25566,
    });
    assert.equal(importedCustom.ramMode, 'custom');

    assert.throws(() => updateServerSettings(importedCustom.id, { minRamMb: 256, maxRamMb: 384 }), /512/);

    const sampleDir2 = path.join(tmpDir, 'sample-srv-2');
    fs.mkdirSync(sampleDir2, { recursive: true });
    fs.writeFileSync(path.join(sampleDir2, 'paper-1.21.4.jar'), 'dummy');
    fs.writeFileSync(path.join(sampleDir2, 'eula.txt'), 'eula=true\n');

    const importedBalanced = await importExistingServer({
      sourcePath: sampleDir2,
      mode: 'in-place',
      name: 'Imported Plain',
      type: 'paper',
      mcVersion: '1.21.4',
      jarFile: 'paper-1.21.4.jar',
      minRamMb: 1024,
      maxRamMb: 2048,
      jvmArgs: '-Dmy.prop=1',
      port: 25567,
    });
    assert.equal(importedBalanced.ramMode, 'balanced');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
