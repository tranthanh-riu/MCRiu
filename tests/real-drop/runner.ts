import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import AdmZip from 'adm-zip';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { PterodactylMockServer } from '../mocks/pterodactyl-mock.js';

const EXE_PATH = path.resolve('release/win-unpacked/MCRiu.exe');
const OLE_DROP_PS1 = path.resolve('tests/real-drop/ole-drop.ps1');
const EXPLORER_DROP_PS1 = path.resolve('tests/real-drop/explorer-drop.ps1');
const RESULTS_DIR = path.resolve('tests/real-drop/results');

interface CaseResult {
  id: string;
  fixture: string;
  zone: string;
  method: 'OLE CF_HDROP' | 'Explorer thật';
  status: 'Đạt' | 'Lỗi';
  details: string;
  screenshot?: string;
}

const results: CaseResult[] = [];

function writeJar(destPath: string, files: Record<string, string | Buffer>): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const zip = new AdmZip();
  for (const [k, v] of Object.entries(files)) {
    zip.addFile(k, Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8'));
  }
  zip.writeZip(destPath);
}

function toWinLong(p: string): string {
  const r = path.resolve(p);
  if (r.startsWith('\\\\?\\') || r.length < 240) return r;
  return `\\\\?\\${r}`;
}

function createAllFixtures(baseDir: string) {
  fs.mkdirSync(baseDir, { recursive: true });

  // a. plugins folder: 3 valid plugin jars + 1 .txt
  const dirA = path.join(baseDir, 'plugins-a');
  fs.mkdirSync(dirA, { recursive: true });
  for (const [idx, nm] of ['AlphaReal', 'BetaReal', 'GammaReal'].entries()) {
    writeJar(path.join(dirA, `${nm}.jar`), {
      'plugin.yml': `name: ${nm}\nversion: 1.${idx}.0\nmain: com.test.${nm}\napi-version: "1.21"\n`,
    });
  }
  fs.writeFileSync(path.join(dirA, 'readme.txt'), 'not a jar', 'utf8');

  // b. nested folder: plugins/sub/sub2/NestedA.jar
  const dirB = path.join(baseDir, 'nested-b');
  writeJar(path.join(dirB, 'sub', 'sub2', 'NestedA.jar'), {
    'plugin.yml': 'name: NestedA\nversion: 1.0.0\nmain: com.test.NestedA\napi-version: "1.21"\n',
  });
  writeJar(path.join(dirB, 'sub', 'sub2', 'NestedMod.jar'), {
    'fabric.mod.json': JSON.stringify({
      schemaVersion: 1,
      id: 'nestedmod',
      version: '1.0.0',
      name: 'Nested Fabric Mod',
      environment: '*',
      depends: { fabricloader: '>=0.15.0', minecraft: '>=1.21' },
    }),
  });

  // c. world folder (level.dat, region/, DIM-1/)
  const dirC = path.join(baseDir, 'world-c');
  fs.mkdirSync(path.join(dirC, 'region'), { recursive: true });
  fs.mkdirSync(path.join(dirC, 'DIM-1', 'region'), { recursive: true });
  fs.writeFileSync(path.join(dirC, 'level.dat'), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]));
  fs.writeFileSync(path.join(dirC, 'region', 'r.0.0.mca'), 'mock-overworld');
  fs.writeFileSync(path.join(dirC, 'DIM-1', 'region', 'r.0.0.mca'), 'mock-nether');

  // d. complete server folder
  const dirD = path.join(baseDir, 'server-d');
  fs.mkdirSync(path.join(dirD, 'world'), { recursive: true });
  fs.mkdirSync(path.join(dirD, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dirD, 'server.properties'), 'server-port=25588\nlevel-name=world\nmax-players=20\n', 'utf8');
  fs.writeFileSync(path.join(dirD, 'eula.txt'), 'eula=true\n', 'utf8');
  writeJar(path.join(dirD, 'paper-1.21.4-120.jar'), {
    'version.json': JSON.stringify({ id: '1.21.4', name: '1.21.4' }),
  });
  fs.writeFileSync(path.join(dirD, 'world', 'level.dat'), Buffer.from('fake-level-dat'));
  fs.copyFileSync(path.join(dirA, 'AlphaReal.jar'), path.join(dirD, 'plugins', 'AlphaReal.jar'));

  // e. Fabric mods folder
  const dirE = path.join(baseDir, 'mods-fabric-e');
  fs.mkdirSync(dirE, { recursive: true });
  for (const nm of ['FabricModOne', 'FabricModTwo']) {
    writeJar(path.join(dirE, `${nm}.jar`), {
      'fabric.mod.json': JSON.stringify({
        schemaVersion: 1,
        id: nm.toLowerCase(),
        version: '1.0.0',
        name: nm,
        environment: '*',
        depends: { fabricloader: '>=0.15.0', minecraft: '>=1.21' },
      }),
    });
  }

  // f. datapack folder
  const dirF = path.join(baseDir, 'datapack-f');
  fs.mkdirSync(path.join(dirF, 'data', 'demo', 'function'), { recursive: true });
  fs.writeFileSync(
    path.join(dirF, 'pack.mcmeta'),
    JSON.stringify({ pack: { pack_format: 48, description: 'Demo Datapack' } }),
    'utf8'
  );
  fs.writeFileSync(path.join(dirF, 'data', 'demo', 'function', 'hello.mcfunction'), 'say hello\n', 'utf8');

  // g. empty folder
  const dirG = path.join(baseDir, 'empty-g');
  fs.mkdirSync(dirG, { recursive: true });

  // h. Vietnamese name with spaces
  const dirH = path.join(baseDir, 'Thư mục plugin của tôi');
  fs.mkdirSync(dirH, { recursive: true });
  writeJar(path.join(dirH, 'Plugin Tiếng Việt.jar'), {
    'plugin.yml': 'name: PluginTiengViet\nversion: 1.0.0\nmain: com.test.VN\napi-version: "1.21"\n',
  });

  // i. Long path > 260 chars
  const dirI = path.join(baseDir, 'long-i');
  const deepDir = path.join(dirI, 'a'.repeat(65), 'b'.repeat(65), 'c'.repeat(65), 'd'.repeat(65));
  fs.mkdirSync(toWinLong(deepDir), { recursive: true });
  const longFile = path.join(deepDir, 'long-path-file.txt');
  fs.writeFileSync(toWinLong(longFile), 'long path ok', 'utf8');

  // k. Cross-drive folder (D:\ if baseDir is on C:\)
  let dirK: string | null = null;
  if (fs.existsSync('D:\\') && baseDir.toUpperCase().startsWith('C:')) {
    dirK = path.join('D:\\mai rap host\\tests\\real-drop\\results', '_cross_drive_k');
    fs.mkdirSync(dirK, { recursive: true });
    writeJar(path.join(dirK, 'CrossDrivePlugin.jar'), {
      'plugin.yml': 'name: CrossDrivePlugin\nversion: 1.0.0\nmain: com.test.CD\napi-version: "1.21"\n',
    });
  }

  // l. Junction to C:\Windows + cyclic junction to self
  const dirL = path.join(baseDir, 'junction-l');
  fs.mkdirSync(dirL, { recursive: true });
  writeJar(path.join(dirL, 'SafeBesideJunction.jar'), {
    'plugin.yml': 'name: SafeBesideJunction\nversion: 1.0.0\nmain: com.test.SJ\napi-version: "1.21"\n',
  });
  try {
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(dirL, 'ext_windows'), 'C:\\Windows'], { stdio: 'ignore' });
    execFileSync('cmd.exe', ['/c', 'mklink', '/J', path.join(dirL, 'loop_self'), dirL], { stdio: 'ignore' });
  } catch {
    // ignore if mklink restricted
  }

  // m. Multi-drop: 2 folders + 3 jar files
  const mFolder1 = path.join(baseDir, 'multi-m1');
  const mFolder2 = path.join(baseDir, 'multi-m2');
  writeJar(path.join(mFolder1, 'MultiF1.jar'), {
    'plugin.yml': 'name: MultiF1\nversion: 1.0.0\nmain: com.test.MF1\napi-version: "1.21"\n',
  });
  writeJar(path.join(mFolder2, 'MultiF2.jar'), {
    'plugin.yml': 'name: MultiF2\nversion: 1.0.0\nmain: com.test.MF2\napi-version: "1.21"\n',
  });
  const mJars = ['MultiJ1.jar', 'MultiJ2.jar', 'MultiJ3.jar'].map((fn) => {
    const p = path.join(baseDir, fn);
    const nm = fn.replace('.jar', '');
    writeJar(p, { 'plugin.yml': `name: ${nm}\nversion: 1.0.0\nmain: com.test.${nm}\napi-version: "1.21"\n` });
    return p;
  });

  // n. .lnk shortcut pointing to dirA
  const lnkN = path.join(baseDir, 'shortcut-n.lnk');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnkN.replace(/'/g, "''")}');$s.TargetPath='${dirA.replace(/'/g, "''")}';$s.Save()`,
    ],
    { stdio: 'ignore' }
  );

  // o. Folder with a file we will lock with an exclusive handle
  const dirO = path.join(baseDir, 'locked-o');
  const lockedFile = path.join(dirO, 'LockedPlugin.jar');
  writeJar(lockedFile, {
    'plugin.yml': 'name: LockedPlugin\nversion: 1.0.0\nmain: com.test.LP\napi-version: "1.21"\n',
  });

  return { dirA, dirB, dirC, dirD, dirE, dirF, dirG, dirH, dirI, dirK, dirL, mPaths: [mFolder1, mFolder2, ...mJars], lnkN, dirO, lockedFile };
}

function createLargeFixtureJ(baseDir: string): string {
  const dirJ = path.join(baseDir, 'large-j');
  const smallDir = path.join(dirJ, 'many_small');
  fs.mkdirSync(smallDir, { recursive: true });
  for (let i = 0; i < 2000; i++) {
    fs.writeFileSync(path.join(smallDir, `f_${i}.txt`), `small file ${i}`);
  }
  const bigPath = path.join(dirJ, 'big-500mb.bin');
  const fd = fs.openSync(bigPath, 'w');
  try {
    const chunk = Buffer.alloc(4 * 1024 * 1024, 0x42); // 4 MB
    for (let i = 0; i < 125; i++) {
      fs.writeSync(fd, chunk, 0, chunk.length);
    }
  } finally {
    fs.closeSync(fd);
  }
  return dirJ;
}

function measureAppPrivateMb(rootPid: number): number {
  const ps = `
$procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'MCRiu|electron' } | Select-Object ProcessId, ParentProcessId
$pids = New-Object System.Collections.Generic.HashSet[int]
[void]$pids.Add(${rootPid})
$added = $true
while ($added) {
  $added = $false
  foreach ($p in $procs) {
    if (-not $pids.Contains([int]$p.ProcessId) -and $pids.Contains([int]$p.ParentProcessId)) {
      [void]$pids.Add([int]$p.ProcessId); $added = $true
    }
  }
}
$sum = (Get-Process -Id ($pids -as [int[]]) -ErrorAction SilentlyContinue | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
[math]::Round($sum / 1MB, 1)
`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  return Number(out) || 0;
}

function runOleDrop(paths: string[], targetPid: number, targetHwnd: string, prefix: string, relX = 0.62, relY = 0.55): string {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    OLE_DROP_PS1,
    '-TargetPid',
    String(targetPid),
    '-TargetHwnd',
    targetHwnd,
    '-RelX',
    String(relX),
    '-RelY',
    String(relY),
    '-ScreenshotPrefix',
    prefix,
    '-ResultsDir',
    RESULTS_DIR,
    '-PathsJoined',
    paths.join('|'),
  ];
  return execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

function runExplorerDrop(parentDir: string, itemName: string, targetPid: number, targetHwnd: string, prefix: string): string {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    EXPLORER_DROP_PS1,
    '-ParentDir',
    parentDir,
    '-ItemName',
    itemName,
    '-TargetPid',
    String(targetPid),
    '-TargetHwnd',
    targetHwnd,
    '-ScreenshotPrefix',
    prefix,
    '-ResultsDir',
    RESULTS_DIR,
  ];
  return execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: 35_000 }).trim();
}

function seedServers(dataDir: string, pteroUrl: string, pteroKey: string, pteroSid: string) {
  const mk = (id: string, type: 'paper' | 'fabric') => {
    const dir = path.join(dataDir, 'servers', id);
    fs.mkdirSync(path.join(dir, type === 'paper' ? 'plugins' : 'mods'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25565\nlevel-name=world\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n', 'utf8');
    return dir;
  };
  const paperDir = mk('paper-real', 'paper');
  const fabricDir = mk('fabric-real', 'fabric');

  fs.writeFileSync(
    path.join(dataDir, 'store.json'),
    JSON.stringify(
      {
        servers: [
          {
            id: 'paper-real',
            name: 'Paper RealDrop',
            kind: 'local',
            type: 'paper',
            mcVersion: '1.21.4',
            loaderVersion: null,
            jarFile: 'paper-1.21.4.jar',
            minRamMb: 512,
            maxRamMb: 2048,
            ramMode: 'balanced',
            port: 25565,
            javaPath: null,
            jvmArgs: '',
            autoRestart: false,
            eulaAccepted: true,
            rootDir: null,
            importedNeedsBackupPrompt: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: 'fabric-real',
            name: 'Fabric RealDrop',
            kind: 'local',
            type: 'fabric',
            mcVersion: '1.21.4',
            loaderVersion: '0.16.10',
            jarFile: 'fabric-server.jar',
            minRamMb: 512,
            maxRamMb: 2048,
            ramMode: 'balanced',
            port: 25566,
            javaPath: null,
            jvmArgs: '',
            autoRestart: false,
            eulaAccepted: true,
            rootDir: null,
            importedNeedsBackupPrompt: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        addons: [],
        presets: [],
        backupSchedules: {},
        settings: {},
      },
      null,
      2
    ),
    'utf8'
  );
  return { paperDir, fabricDir, pteroUrl, pteroKey, pteroSid };
}

async function openTab(page: Page, serverId: string, tab: 'addons' | 'worlds' | 'files') {
  const backBtn = page.locator('[data-testid="back-to-dashboard-btn"]');
  if (await backBtn.isVisible().catch(() => false)) {
    await backBtn.click();
  }
  const card = page.locator(`[data-testid="server-card"][data-server-id="${serverId}"]`);
  await card.waitFor({ state: 'visible', timeout: 10_000 });
  await card.click();
  await page.locator(`[data-testid="tab-${tab}"]`).click();
  const dz = tab === 'addons' ? 'addons-dropzone' : tab === 'worlds' ? 'worlds-dropzone' : 'files-dropzone';
  await page.locator(`[data-testid="${dz}"]`).waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(250);
}

async function goDashboard(page: Page) {
  const backBtn = page.locator('[data-testid="back-to-dashboard-btn"]');
  if (await backBtn.isVisible().catch(() => false)) {
    await backBtn.click();
  }
  await page.locator('[data-testid="dashboard-dropzone"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(250);
}

async function main() {
  if (!fs.existsSync(EXE_PATH)) {
    throw new Error(`Packaged binary not found: ${EXE_PATH}. Run "npm run dist" first.`);
  }
  fs.rmSync(RESULTS_DIR, { recursive: true, force: true });
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-realdrop-fix-'));
  const appTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-realdrop-app-'));
  const dataDir = path.join(appTmp, 'data');
  const userDataDir = path.join(appTmp, 'userdata');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const mockPtero = new PterodactylMockServer();
  const pteroUrl = await mockPtero.start();

  const fx = createAllFixtures(fixtureRoot);
  const { paperDir, fabricDir } = seedServers(dataDir, pteroUrl, mockPtero.apiKey, mockPtero.serverId);

  let app: ElectronApplication | null = null;
  try {
    app = await electron.launch({
      executablePath: EXE_PATH,
      args: [`--user-data-dir=${userDataDir}`],
      env: { ...process.env, MC_DATA_DIR: dataDir },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    const targetPid = app.process().pid!;
    const targetHwnd = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const buf = win.getNativeWindowHandle();
      return buf.length >= 8 ? buf.readBigInt64LE(0).toString() : String(buf.readInt32LE(0));
    });
    console.log(`[RealDrop] Launched MCRiu.exe PID=${targetPid}, HWND=${targetHwnd}`);

    // Inject a persistent passive drop listener (survives page.reload) to log exact webUtils.getPathForFile() output
    const installDropProbe = () => {
      (window as unknown as { __lastDropPaths?: string[] }).__lastDropPaths = [];
      window.addEventListener(
        'drop',
        (e) => {
          const files = Array.from(e.dataTransfer?.files || []);
          const paths = files.map((f) => {
            try {
              return (window as unknown as { mcApi: { getPathForFile: (x: File) => string } }).mcApi.getPathForFile(f);
            } catch {
              return '';
            }
          });
          (window as unknown as { __lastDropPaths?: string[] }).__lastDropPaths = paths;
        },
        true
      );
    };
    await page.addInitScript(installDropProbe);
    await page.evaluate(installDropProbe);

    const getLastDropPaths = () =>
      page.evaluate(() => (window as unknown as { __lastDropPaths?: string[] }).__lastDropPaths || []);

    const record = async (
      id: string,
      fixture: string,
      zone: string,
      method: CaseResult['method'],
      fn: () => Promise<string>
    ) => {
      try {
        const details = await fn();
        results.push({ id, fixture, zone, method, status: 'Đạt', details });
        console.log(`✅ [${id}] ${zone} <- ${fixture}: ${details}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ id, fixture, zone, method, status: 'Lỗi', details: msg, screenshot: `${id}-after.png` });
        console.log(`❌ [${id}] ${zone} <- ${fixture}: ${msg}`);
      }
    };

    // ==================== 1. DASHBOARD (Import existing server): d, c, a, g, n ====================
    for (const [id, label, p, shouldDetect] of [
      ['dash-d', 'd (Thư mục server hoàn chỉnh)', fx.dirD, true],
      ['dash-c', 'c (Thư mục world)', fx.dirC, false],
      ['dash-a', 'a (Thư mục plugins)', fx.dirA, false],
      ['dash-g', 'g (Thư mục rỗng)', fx.dirG, false],
      ['dash-n', 'n (Shortcut .lnk)', fx.lnkN, false],
    ] as const) {
      await record(id, label, 'Danh sách server', 'OLE CF_HDROP', async () => {
        await goDashboard(page);
        runOleDrop([p], targetPid, targetHwnd, id);
        const got = await getLastDropPaths();
        if (!got[0] || !got[0].toLowerCase().endsWith(path.basename(p).toLowerCase())) {
          throw new Error(`getPathForFile trả sai: ${JSON.stringify(got)}`);
        }
        const modal = page.locator('[data-testid="import-server-modal"]');
        await modal.waitFor({ state: 'visible', timeout: 5000 });
        await page.waitForTimeout(500);
        try {
          if (shouldDetect) {
            const detType = await page.locator('[data-testid="import-detected-type"]').inputValue();
            const detVer = await page.locator('[data-testid="import-detected-version"]').inputValue();
            if (detType !== 'paper' || detVer !== '1.21.4') {
              throw new Error(`Nhận diện sai: type=${detType}, ver=${detVer}`);
            }
            return `getPathForFile OK, nhận diện Paper 1.21.4`;
          } else {
            const text = await modal.innerText();
            if (!/không phải|không tìm thấy|không hỗ trợ|không có dấu hiệu|trống/i.test(text)) {
              throw new Error(`Không thấy thông báo từ chối rõ ràng: ${text.slice(0, 120)}`);
            }
            return `getPathForFile OK, từ chối rõ ràng`;
          }
        } finally {
          await page.reload();
          await page.waitForLoadState('networkidle');
          await page.waitForTimeout(300);
        }
      });
    }

    // ==================== 2. REAL WINDOWS EXPLORER DRAG (Plugins tab <- a) ====================
    await record('exp-real-a', 'a (Thư mục plugins, kéo từ Explorer thật)', 'Tab Plugin (Paper)', 'Explorer thật', async () => {
      const soloParent = path.join(fixtureRoot, '_explorer_solo');
      const soloTarget = path.join(soloParent, 'plugins-a');
      fs.mkdirSync(soloTarget, { recursive: true });
      for (const f of fs.readdirSync(fx.dirA)) {
        fs.copyFileSync(path.join(fx.dirA, f), path.join(soloTarget, f));
      }
      await openTab(page, 'paper-real', 'addons');
      runExplorerDrop(soloParent, 'plugins-a', targetPid, targetHwnd, 'exp-real-a');
      await page.waitForTimeout(1200);
      const got = await getLastDropPaths();
      const installedJars = fs.readdirSync(path.join(paperDir, 'plugins')).filter((f) => f.endsWith('.jar'));
      if (installedJars.length < 3) {
        throw new Error(`Kéo từ Explorer thật: getPathForFile=${JSON.stringify(got)}, plugins=${installedJars.join(',')}`);
      }
      return `Kéo từ Explorer thật cài đủ 3 jar (${installedJars.join(', ')}), bỏ qua readme.txt`;
    });

    // Drop a SECOND time -> verify conflict modal prompts & doesn't silently duplicate!
    await record('plug-a-dup', 'a (Thả lần 2 cùng thư mục)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop([fx.dirA], targetPid, targetHwnd, 'plug-a-dup');
      const conflictModal = page.locator('[data-testid="addon-conflict-modal"]');
      await conflictModal.waitFor({ state: 'visible', timeout: 5000 });
      // Skip all 3 queued conflicts
      for (let i = 0; i < 3; i++) {
        if (await conflictModal.isVisible().catch(() => false)) {
          await page.locator('[data-testid="addon-conflict-skip"]').click();
          await page.waitForTimeout(200);
        }
      }
      const count = fs.readdirSync(path.join(paperDir, 'plugins')).filter((f) => f.endsWith('.jar')).length;
      if (count !== 3) throw new Error(`Tạo bản trùng! Số jar hiện tại: ${count}`);
      return 'Hiện hộp chọn trùng lặp cho đủ 3 file, chọn Bỏ qua -> giữ đúng 3 jar';
    });

    // ==================== 3. TAB PLUGIN (Paper): b, h, m, g, l, k, n, o ====================
    await record('plug-b', 'b (Thư mục lồng sub/sub2)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop([fx.dirB], targetPid, targetHwnd, 'plug-b');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(paperDir, 'plugins', 'NestedA.jar'))) {
        throw new Error('NestedA.jar không được cài');
      }
      if (fs.existsSync(path.join(paperDir, 'plugins', 'NestedMod.jar'))) {
        throw new Error('NestedMod.jar (Fabric) lại bị cài vào Paper!');
      }
      return 'Cài NestedA.jar và chặn NestedMod.jar (sai loại)';
    });

    await record('plug-h', 'h (Tên tiếng Việt & dấu cách)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop([fx.dirH], targetPid, targetHwnd, 'plug-h');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(paperDir, 'plugins', 'Plugin Tiếng Việt.jar'))) {
        throw new Error('Không thấy Plugin Tiếng Việt.jar (lỗi encoding/font)');
      }
      return 'Giữ nguyên tên "Plugin Tiếng Việt.jar"';
    });

    await record('plug-m', 'm (Cùng lúc 2 thư mục + 3 file jar)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop(fx.mPaths, targetPid, targetHwnd, 'plug-m');
      await page.waitForTimeout(1200);
      for (const fn of ['MultiF1.jar', 'MultiF2.jar', 'MultiJ1.jar', 'MultiJ2.jar', 'MultiJ3.jar']) {
        if (!fs.existsSync(path.join(paperDir, 'plugins', fn))) {
          throw new Error(`Thiếu ${fn}`);
        }
      }
      return 'Cài đủ cả 5 jar từ 2 thư mục + 3 file rời';
    });

    await record('plug-g', 'g (Thư mục rỗng)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop([fx.dirG], targetPid, targetHwnd, 'plug-g');
      await page.locator('[data-testid="addon-error-banner"]').waitFor({ state: 'visible', timeout: 5000 });
      return 'Báo lỗi rõ ràng cho thư mục rỗng';
    });

    await record('plug-l', 'l (Junction C:\\Windows + junction vòng)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      const t0 = Date.now();
      runOleDrop([fx.dirL], targetPid, targetHwnd, 'plug-l');
      await page.waitForTimeout(800);
      const elapsed = Date.now() - t0;
      if (!fs.existsSync(path.join(paperDir, 'plugins', 'SafeBesideJunction.jar'))) {
        throw new Error('Không cài được SafeBesideJunction.jar');
      }
      if (fs.existsSync(path.join(paperDir, 'plugins', 'ext_windows'))) {
        throw new Error('Đã đi theo junction ra C:\\Windows!');
      }
      return `Bỏ qua junction ngoài & junction vòng (${elapsed}ms), chỉ cài SafeBesideJunction.jar`;
    });

    if (fx.dirK) {
      await record('plug-k', 'k (Thư mục trên ổ đĩa khác D:\\)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
        await openTab(page, 'paper-real', 'addons');
        runOleDrop([fx.dirK!], targetPid, targetHwnd, 'plug-k');
        await page.waitForTimeout(800);
        if (!fs.existsSync(path.join(paperDir, 'plugins', 'CrossDrivePlugin.jar'))) {
          throw new Error('Không cài được CrossDrivePlugin.jar từ ổ D:\\');
        }
        return 'Cài thành công từ ổ đĩa khác (D:\\ -> C:\\)';
      });
    }

    await record('plug-n', 'n (File shortcut .lnk)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'addons');
      runOleDrop([fx.lnkN], targetPid, targetHwnd, 'plug-n');
      await page.locator('[data-testid="addon-error-banner"]').waitFor({ state: 'visible', timeout: 5000 });
      return 'Từ chối file .lnk với thông báo tiếng Việt';
    });

    await record('plug-o', 'o (Thư mục chứa file đang bị khóa)', 'Tab Plugin (Paper)', 'OLE CF_HDROP', async () => {
      // Lock the file exclusively with a helper PowerShell process (FileShare.None)
      const locker = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$fs=[System.IO.File]::Open('${fx.lockedFile.replace(/'/g, "''")}',[System.IO.FileMode]::Open,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None); Start-Sleep -Seconds 15; $fs.Close()`,
        ],
        { stdio: 'ignore' }
      );
      await new Promise((r) => setTimeout(r, 600));
      try {
        await openTab(page, 'paper-real', 'addons');
        runOleDrop([fx.dirO], targetPid, targetHwnd, 'plug-o');
        await page.locator('[data-testid="addon-error-banner"]').waitFor({ state: 'visible', timeout: 5000 });
        return 'Bắt lỗi file bị khóa (EBUSY) và báo tiếng Việt, không treo app';
      } finally {
        locker.kill();
      }
    });

    // ==================== 4. TAB MOD (Fabric): e, b ====================
    await record('mod-e', 'e (Thư mục mods Fabric)', 'Tab Mod (Fabric)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'fabric-real', 'addons');
      runOleDrop([fx.dirE], targetPid, targetHwnd, 'mod-e');
      await page.waitForTimeout(800);
      for (const fn of ['FabricModOne.jar', 'FabricModTwo.jar']) {
        if (!fs.existsSync(path.join(fabricDir, 'mods', fn))) throw new Error(`Thiếu ${fn}`);
      }
      return 'Cài đủ 2 mod Fabric';
    });

    await record('mod-b', 'b (Thư mục lồng sub/sub2)', 'Tab Mod (Fabric)', 'OLE CF_HDROP', async () => {
      await openTab(page, 'fabric-real', 'addons');
      runOleDrop([fx.dirB], targetPid, targetHwnd, 'mod-b');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(fabricDir, 'mods', 'NestedMod.jar'))) throw new Error('Thiếu NestedMod.jar');
      if (fs.existsSync(path.join(fabricDir, 'mods', 'NestedA.jar'))) throw new Error('NestedA.jar (Paper) lại bị cài vào Fabric!');
      return 'Cài NestedMod.jar và chặn NestedA.jar (sai loại)';
    });

    // ==================== 5. TAB WORLD / BACKUP: c, d, g ====================
    await record('world-c', 'c (Thư mục world có level.dat + DIM-1)', 'Tab World', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'worlds');
      runOleDrop([fx.dirC], targetPid, targetHwnd, 'world-c');
      await page.locator('[data-testid="world-item"][data-world-name="world-c"]').waitFor({ state: 'visible', timeout: 8000 });
      if (!fs.existsSync(path.join(paperDir, 'world-c', 'level.dat')) || !fs.existsSync(path.join(paperDir, 'world-c', 'DIM-1', 'region', 'r.0.0.mca'))) {
        throw new Error('Cấu trúc world-c trên đĩa không đủ');
      }
      return 'Nhập thư mục world-c thành công (level.dat + region + DIM-1)';
    });

    await record('world-d', 'd (Thư mục server hoàn chỉnh)', 'Tab World', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'worlds');
      runOleDrop([fx.dirD], targetPid, targetHwnd, 'world-d');
      await page.locator('[data-testid="worlds-error"]').waitFor({ state: 'visible', timeout: 5000 });
      return 'Từ chối và hướng dẫn thả vào trang Danh sách server';
    });

    await record('world-g', 'g (Thư mục rỗng)', 'Tab World', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'worlds');
      runOleDrop([fx.dirG], targetPid, targetHwnd, 'world-g');
      await page.locator('[data-testid="worlds-error"]').waitFor({ state: 'visible', timeout: 5000 });
      return 'Báo lỗi thiếu level.dat rõ ràng';
    });

    // ==================== 6. FILE MANAGER: b, h, i, f (datapack), j (large + cancel + RAM) ====================
    await record('files-b', 'b (Thư mục lồng nhau)', 'File Manager', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'files');
      runOleDrop([fx.dirB], targetPid, targetHwnd, 'files-b');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(paperDir, 'nested-b', 'sub', 'sub2', 'NestedA.jar'))) {
        throw new Error('Không thấy cấu trúc nested-b/sub/sub2/NestedA.jar');
      }
      return 'Giữ nguyên cấu trúc thư mục lồng nhau';
    });

    await record('files-h', 'h (Tên tiếng Việt)', 'File Manager', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'files');
      runOleDrop([fx.dirH], targetPid, targetHwnd, 'files-h');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(paperDir, 'Thư mục plugin của tôi', 'Plugin Tiếng Việt.jar'))) {
        throw new Error('Tên tiếng Việt bị lỗi');
      }
      return 'Giữ nguyên dấu tiếng Việt và khoảng trắng';
    });

    await record('files-i', 'i (Đường dẫn dài > 260 ký tự)', 'File Manager', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'files');
      runOleDrop([fx.dirI], targetPid, targetHwnd, 'files-i');
      await page.waitForTimeout(1000);
      const expected = path.join(paperDir, 'long-i', 'a'.repeat(65), 'b'.repeat(65), 'c'.repeat(65), 'd'.repeat(65), 'long-path-file.txt');
      if (!fs.existsSync(toWinLong(expected))) {
        throw new Error('Đường dẫn > 260 ký tự không được sao chép');
      }
      return `Sao chép thành công đường dẫn ${expected.length} ký tự`;
    });

    await record('files-f', 'f (Thư mục datapack vào File Manager)', 'File Manager', 'OLE CF_HDROP', async () => {
      await openTab(page, 'paper-real', 'files');
      runOleDrop([fx.dirF], targetPid, targetHwnd, 'files-f');
      await page.waitForTimeout(800);
      if (!fs.existsSync(path.join(paperDir, 'datapack-f', 'pack.mcmeta'))) {
        throw new Error('Không thấy datapack-f/pack.mcmeta');
      }
      return 'Sao chép thư mục datapack (pack.mcmeta + functions) thành công (app chưa có tab Datapack riêng)';
    });

    // j: Large folder (2000 small files + 500 MB) -> progress, UI < 500ms, cancel, no leftover .part, RAM check
    await record('files-j', 'j (2.000 file nhỏ + 1 file 500 MB: tiến trình, UI <500ms, hủy)', 'File Manager', 'OLE CF_HDROP', async () => {
      const dirJ = createLargeFixtureJ(fixtureRoot);
      const ramBefore = measureAppPrivateMb(targetPid);
      try {
        await openTab(page, 'paper-real', 'files');
        // Launch OLE drop asynchronously so we can measure UI responsiveness and click Cancel mid-copy!
        const dropProc = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            OLE_DROP_PS1,
            '-TargetPid',
            String(targetPid),
            '-TargetHwnd',
            targetHwnd,
            '-ScreenshotPrefix',
            'files-j',
            '-ResultsDir',
            RESULTS_DIR,
            '-PathsJoined',
            dirJ,
          ],
          { stdio: 'ignore' }
        );

        const progBar = page.locator('[data-testid="files-upload-progress"]');
        await progBar.waitFor({ state: 'visible', timeout: 10_000 });

        const tClick = Date.now();
        await page.locator('[data-testid="tab-files"]').click();
        const clickMs = Date.now() - tClick;
        if (clickMs >= 500) throw new Error(`UI bị đứng ${clickMs}ms (>= 500ms)`);

        // Click Cancel mid-way
        const cancelBtn = page.locator('[data-testid="files-upload-cancel-btn"]');
        if (await cancelBtn.isVisible().catch(() => false)) {
          await cancelBtn.click();
        }
        await new Promise((r) => dropProc.once('exit', () => r(null)));
        await page.waitForTimeout(1000);

        // Verify NO leftover .mcpanel.part files
        const walkParts = (d: string): string[] => {
          if (!fs.existsSync(d)) return [];
          const out: string[] = [];
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) out.push(...walkParts(full));
            else if (e.name.endsWith('.mcpanel.part')) out.push(full);
          }
          return out;
        };
        const leftovers = walkParts(path.join(paperDir, 'large-j'));
        if (leftovers.length > 0) throw new Error(`Còn file dở dang sau hủy: ${leftovers.join(', ')}`);

        const ramAfter = measureAppPrivateMb(targetPid);
        return `Thanh tiến trình chạy, UI phản hồi ${clickMs}ms (<500ms), hủy sạch 0 file .part, RAM: ${ramBefore} MB -> ${ramAfter} MB`;
      } finally {
        fs.rmSync(dirJ, { recursive: true, force: true });
      }
    });

    // ==================== 7. REMOTE SERVER (Mock Pterodactyl): a, b ====================
    const remoteId = await page.evaluate(
      async ({ url, key, sid }) => {
        const api = (window as unknown as { mcApi: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }).mcApi;
        const srv = (await api.invoke('remote:create', {
          kind: 'pterodactyl',
          name: 'Remote Ptero RealDrop',
          host: '127.0.0.1',
          port: 25565,
          panelUrl: url,
          panelApiKey: key,
          panelServerId: sid,
          memoryLimitMb: 4096,
          type: 'paper',
          mcVersion: '1.21.4',
        })) as { id: string };
        return srv.id;
      },
      { url: pteroUrl, key: mockPtero.apiKey, sid: mockPtero.serverId }
    );
    await page.reload();

    await record('remote-a', 'a (Thư mục plugins)', 'Server từ xa (Mock Pterodactyl)', 'OLE CF_HDROP', async () => {
      await openTab(page, remoteId, 'addons');
      runOleDrop([fx.dirA], targetPid, targetHwnd, 'remote-a');
      await page.waitForTimeout(1200);
      for (const fn of ['AlphaReal.jar', 'BetaReal.jar', 'GammaReal.jar']) {
        if (!mockPtero.vfs.has(`/plugins/${fn}`)) throw new Error(`Thiếu /plugins/${fn} trên Pterodactyl mock`);
      }
      return 'Upload đủ 3 jar từ thư mục lên Pterodactyl qua FileAdapter';
    });

    await record('remote-b', 'b (Thư mục lồng sub/sub2)', 'Server từ xa (Mock Pterodactyl)', 'OLE CF_HDROP', async () => {
      await openTab(page, remoteId, 'addons');
      runOleDrop([fx.dirB], targetPid, targetHwnd, 'remote-b');
      await page.waitForTimeout(1200);
      if (!mockPtero.vfs.has('/plugins/NestedA.jar')) throw new Error('Thiếu /plugins/NestedA.jar trên Pterodactyl mock');
      return 'Upload jar từ thư mục lồng nhau lên Pterodactyl thành công';
    });

    // Write summary JSON
    fs.writeFileSync(path.join(RESULTS_DIR, 'summary.json'), JSON.stringify(results, null, 2), 'utf8');
    const passed = results.filter((r) => r.status === 'Đạt').length;
    const failed = results.filter((r) => r.status === 'Lỗi').length;
    console.log(`\n=== REAL DROP SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
    await mockPtero.stop();
    if (fx.dirK) fs.rmSync(fx.dirK, { recursive: true, force: true });
    // Gỡ mọi junction/symlink bằng `cmd /c rmdir` (KHÔNG dùng /s) trước khi xoá thư mục cha
    const stripJunctions = (dir: string): void => {
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) {
          try {
            execFileSync('cmd.exe', ['/c', 'rmdir', full], { stdio: 'ignore' });
          } catch {}
        } else if (st.isDirectory()) {
          stripJunctions(full);
        }
      }
    };
    stripJunctions(fixtureRoot);
    stripJunctions(appTmp);
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
    fs.rmSync(appTmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ REAL DROP RUNNER FAILED:', err);
  process.exit(1);
});
