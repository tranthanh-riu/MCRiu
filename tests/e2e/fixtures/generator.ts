import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

export interface E2EFixtures {
  dir: string;
  pluginAlphaV1: string;
  pluginAlphaV2: string;
  pluginBeta: string;
  pluginGamma: string;
  pluginMissingVault: string;
  fabricModValid: string;
  fabricModClientOnly: string;
  forgeMod: string;
  neoforgeMod: string;
  zipThreePlugins: string;
  worldZip: string;
  evilZip: string;
  badExe: string;
  badTxt: string;
  emptyJar: string;
  corruptJar: string;
  sampleServerDir: string;
  sampleServerZip: string;
  overrideConfigYml: string;
}

function writeJar(destPath: string, files: Record<string, string | Buffer>): void {
  const zip = new AdmZip();
  for (const [entryName, content] of Object.entries(files)) {
    zip.addFile(entryName, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
  }
  zip.writeZip(destPath);
}

/**
 * Generates all deterministic offline E2E fixtures into `targetDir` using adm-zip.
 */
export function generateE2EFixtures(targetDir: string): E2EFixtures {
  fs.mkdirSync(targetDir, { recursive: true });

  // 1. Valid Paper plugins
  const pluginAlphaV1 = path.join(targetDir, 'AlphaPlugin.jar');
  writeJar(pluginAlphaV1, {
    'plugin.yml': [
      'name: AlphaPlugin',
      'version: 1.0.0',
      'main: com.example.alpha.AlphaPlugin',
      'api-version: "1.21"',
      'author: TestSuite',
      'description: Sample valid Paper plugin v1',
    ].join('\n'),
  });

  const pluginAlphaV2 = path.join(targetDir, 'AlphaPlugin-2.0.jar');
  writeJar(pluginAlphaV2, {
    'plugin.yml': [
      'name: AlphaPlugin',
      'version: 2.0.0',
      'main: com.example.alpha.AlphaPlugin',
      'api-version: "1.21"',
      'author: TestSuite',
      'description: Sample valid Paper plugin v2 (duplicate ID)',
    ].join('\n'),
  });

  const pluginBeta = path.join(targetDir, 'BetaPlugin.jar');
  writeJar(pluginBeta, {
    'plugin.yml': [
      'name: BetaPlugin',
      'version: 1.2.0',
      'main: com.example.beta.BetaPlugin',
      'api-version: "1.21"',
      'author: TestSuite',
    ].join('\n'),
  });

  const pluginGamma = path.join(targetDir, 'GammaPlugin.jar');
  writeJar(pluginGamma, {
    'plugin.yml': [
      'name: GammaPlugin',
      'version: 1.3.0',
      'main: com.example.gamma.GammaPlugin',
      'api-version: "1.21"',
      'author: TestSuite',
    ].join('\n'),
  });

  // 2. Plugin missing Vault dependency
  const pluginMissingVault = path.join(targetDir, 'EconomyShop.jar');
  writeJar(pluginMissingVault, {
    'plugin.yml': [
      'name: EconomyShop',
      'version: 1.0.0',
      'main: com.example.shop.EconomyShop',
      'api-version: "1.21"',
      'depend: [Vault]',
    ].join('\n'),
  });

  // 3. Fabric mods (server-compatible & client-only)
  const fabricModValid = path.join(targetDir, 'FabricDemoMod.jar');
  writeJar(fabricModValid, {
    'fabric.mod.json': JSON.stringify(
      {
        schemaVersion: 1,
        id: 'fabricdemomod',
        version: '1.0.0',
        name: 'Fabric Demo Mod',
        environment: '*',
        depends: {
          fabricloader: '>=0.15.0',
          minecraft: '>=1.21',
        },
      },
      null,
      2
    ),
  });

  const fabricModClientOnly = path.join(targetDir, 'ClientOnlyHud.jar');
  writeJar(fabricModClientOnly, {
    'fabric.mod.json': JSON.stringify(
      {
        schemaVersion: 1,
        id: 'clientonlyhud',
        version: '1.0.0',
        name: 'Client Only HUD',
        environment: 'client',
        depends: {
          fabricloader: '>=0.15.0',
          minecraft: '>=1.21',
        },
      },
      null,
      2
    ),
  });

  // 4. Forge & NeoForge mods
  const forgeMod = path.join(targetDir, 'ForgeDemoMod.jar');
  writeJar(forgeMod, {
    'META-INF/mods.toml': [
      'modLoader="javafml"',
      'loaderVersion="[47,)"',
      '[[mods]]',
      'modId="forgedemomod"',
      'version="1.0.0"',
      'displayName="Forge Demo Mod"',
    ].join('\n'),
  });

  const neoforgeMod = path.join(targetDir, 'NeoForgeDemoMod.jar');
  writeJar(neoforgeMod, {
    'META-INF/neoforge.mods.toml': [
      'modLoader="javafml"',
      'loaderVersion="[4,)"',
      '[[mods]]',
      'modId="neoforgedemomod"',
      'version="1.0.0"',
      'displayName="NeoForge Demo Mod"',
    ].join('\n'),
  });

  // 5. Zip containing 3 plugin jars
  const zipThreePlugins = path.join(targetDir, 'three-plugins-bundle.zip');
  const bundleZip = new AdmZip();
  bundleZip.addLocalFile(pluginAlphaV1, 'nested');
  bundleZip.addLocalFile(pluginBeta, 'nested');
  bundleZip.addLocalFile(pluginGamma, 'nested');
  bundleZip.writeZip(zipThreePlugins);

  // 6. World zip with level.dat nested in a subfolder
  const worldZip = path.join(targetDir, 'adventure-map.zip');
  const wZip = new AdmZip();
  wZip.addFile('adventure_world/level.dat', Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]));
  wZip.addFile('adventure_world/region/r.0.0.mca', Buffer.from('mock-region-data'));
  wZip.writeZip(worldZip);

  // 7. Malicious zip with raw path traversal + absolute entry (bypass AdmZip's addFile sanitization)
  const evilZip = path.join(targetDir, 'evil-traversal.zip');
  const eZip = new AdmZip();
  eZip.addFile('placeholder1.txt', Buffer.from('pwned'));
  eZip.addFile('placeholder2.txt', Buffer.from('pwned-abs'));
  const evilEntries = eZip.getEntries();
  evilEntries[0].entryName = '../../evil.txt';
  evilEntries[1].entryName = '/abs-evil.txt';
  eZip.writeZip(evilZip);

  // 8. Invalid files
  const badExe = path.join(targetDir, 'installer.exe');
  fs.writeFileSync(badExe, Buffer.from('MZ-fake-exe-content'));

  const badTxt = path.join(targetDir, 'notes.txt');
  fs.writeFileSync(badTxt, 'just a text file', 'utf8');

  const emptyJar = path.join(targetDir, 'empty.jar');
  fs.writeFileSync(emptyJar, Buffer.alloc(0));

  const corruptJar = path.join(targetDir, 'corrupt.jar');
  fs.writeFileSync(corruptJar, Buffer.from('THIS_IS_NOT_A_VALID_ZIP_OR_JAR_FILE_12345'));

  // 9. Sample server folder + server.zip for "Thêm server có sẵn"
  const sampleServerDir = path.join(targetDir, 'sample-paper-server');
  fs.mkdirSync(path.join(sampleServerDir, 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(sampleServerDir, 'world'), { recursive: true });
  fs.writeFileSync(
    path.join(sampleServerDir, 'server.properties'),
    'server-port=25599\nlevel-name=world\nmax-players=30\nmotd=Imported Sample Paper\n',
    'utf8'
  );
  fs.writeFileSync(path.join(sampleServerDir, 'eula.txt'), 'eula=true\n', 'utf8');
  writeJar(path.join(sampleServerDir, 'paper-1.21.4-120.jar'), {
    'version.json': JSON.stringify({ id: '1.21.4', name: '1.21.4' }),
  });
  fs.copyFileSync(pluginAlphaV1, path.join(sampleServerDir, 'plugins', 'AlphaPlugin.jar'));
  fs.writeFileSync(path.join(sampleServerDir, 'world', 'level.dat'), Buffer.from('fake-level-dat'));

  const sampleServerZip = path.join(targetDir, 'sample-paper-server.zip');
  const sZip = new AdmZip();
  sZip.addLocalFolder(sampleServerDir, 'sample-paper-server');
  sZip.writeZip(sampleServerZip);

  // 10. Override config.yml
  const overrideConfigYml = path.join(targetDir, 'new-config.yml');
  fs.writeFileSync(overrideConfigYml, 'enabled: true\nwelcome-message: "Updated via Drag and Drop!"\nmax-homes: 5\n', 'utf8');

  return {
    dir: targetDir,
    pluginAlphaV1,
    pluginAlphaV2,
    pluginBeta,
    pluginGamma,
    pluginMissingVault,
    fabricModValid,
    fabricModClientOnly,
    forgeMod,
    neoforgeMod,
    zipThreePlugins,
    worldZip,
    evilZip,
    badExe,
    badTxt,
    emptyJar,
    corruptJar,
    sampleServerDir,
    sampleServerZip,
    overrideConfigYml,
  };
}

/**
 * Generates a ~200 MB file with valid ZIP/JAR header bytes so it passes integrity validation
 * while testing non-blocking copy and UI responsiveness.
 */
export function generateLargeJarFixture(destPath: string, sizeMb = 200): string {
  // Start with a valid minimal ZIP header (PK\x03\x04) then stream zeros/pseudo-random chunks
  const fd = fs.openSync(destPath, 'w');
  try {
    const chunk = Buffer.alloc(1024 * 1024); // 1 MB chunk
    // Write valid ZIP local file header magic at byte 0
    chunk[0] = 0x50;
    chunk[1] = 0x4b;
    chunk[2] = 0x03;
    chunk[3] = 0x04;
    for (let i = 4; i < 4096; i++) chunk[i] = i & 0xff;
    fs.writeSync(fd, chunk, 0, chunk.length);

    const payloadChunk = Buffer.alloc(1024 * 1024, 0x41);
    for (let m = 1; m < sizeMb; m++) {
      fs.writeSync(fd, payloadChunk, 0, payloadChunk.length);
    }
  } finally {
    fs.closeSync(fd);
  }
  return destPath;
}

/**
 * Creates a small valid Modrinth .mrpack pointing to 1 real small Fabric mod (FerriteCore)
 * fetched from Modrinth API. Throws if offline.
 */
export async function generateLiveMrpackFixture(destPath: string, mcVersion = '1.21.4'): Promise<{
  mrpackPath: string;
  expectedFileName: string;
}> {
  const url = `https://api.modrinth.com/v2/project/ferrite-core/version?loaders=%5B%22fabric%22%5D&game_versions=%5B%22${encodeURIComponent(
    mcVersion
  )}%22%5D`;
  const resp = await fetch(url, { headers: { 'User-Agent': 'mc-panel-e2e/1.0' } });
  if (!resp.ok) throw new Error(`Modrinth API returned ${resp.status}`);
  const versions = (await resp.json()) as Array<{
    files: Array<{ url: string; filename: string; primary: boolean; hashes: { sha512: string; sha1: string }; size: number }>;
  }>;
  const file = versions[0]?.files.find((f) => f.primary) || versions[0]?.files[0];
  if (!file) throw new Error('No FerriteCore file found on Modrinth');

  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '1.0.0',
    name: 'E2E Mini Fabric Pack',
    dependencies: {
      minecraft: mcVersion,
      'fabric-loader': '0.16.10',
    },
    files: [
      {
        path: `mods/${file.filename}`,
        hashes: { sha1: file.hashes.sha1, sha512: file.hashes.sha512 },
        env: { client: 'required', server: 'required' },
        downloads: [file.url],
        fileSize: file.size,
      },
    ],
  };

  const zip = new AdmZip();
  zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(index, null, 2), 'utf8'));
  zip.writeZip(destPath);
  return { mrpackPath: destPath, expectedFileName: file.filename };
}
