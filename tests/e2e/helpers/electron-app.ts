import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { _electron as electron, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  userDataDir: string;
  logs: string[];
  close: (testInfo?: TestInfo) => Promise<void>;
}

const RESULTS_DIR = path.resolve('tests/e2e/results');

export async function launchMcPanel(
  beforeLaunch?: (dataDir: string) => void,
  extraEnv: Record<string, string> = {}
): Promise<LaunchedApp> {
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpanel-e2e-'));
  const dataDir = path.join(baseTmp, 'data');
  const userDataDir = path.join(baseTmp, 'userdata');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  if (beforeLaunch) {
    beforeLaunch(dataDir);
  }

  const logs: string[] = [];

  const app = await electron.launch({
    args: [path.resolve('out/main/index.js'), `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
      MC_DATA_DIR: dataDir,
      ...extraEnv,
    },
  });

  const proc = app.process();
  proc?.stdout?.on('data', (d) => logs.push(`[MAIN stdout] ${String(d).trimEnd()}`));
  proc?.stderr?.on('data', (d) => logs.push(`[MAIN stderr] ${String(d).trimEnd()}`));

  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  page.on('console', (msg) => {
    logs.push(`[RENDERER ${msg.type()}] ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    logs.push(`[RENDERER pageerror] ${err.stack || err.message}`);
  });

  const close = async (testInfo?: TestInfo) => {
    if (testInfo && testInfo.status !== testInfo.expectedStatus) {
      fs.mkdirSync(RESULTS_DIR, { recursive: true });
      const slug = testInfo.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80);
      try {
        await page.screenshot({ path: path.join(RESULTS_DIR, `${slug}.png`), fullPage: true });
      } catch {
        // ignore if window already closed
      }
      fs.writeFileSync(path.join(RESULTS_DIR, `${slug}.log`), logs.join('\n'), 'utf8');
    }
    try {
      await app.close();
    } catch {
      // ignore
    }
    fs.rmSync(baseTmp, { recursive: true, force: true });
  };

  return { app, page, dataDir, userDataDir, logs, close };
}

/**
 * Helper to create real OS-backed File objects via a hidden <input type="file" multiple>
 * so Electron's webUtils.getPathForFile(file) returns the real disk path,
 * then dispatches dragenter -> dragover -> drop (or dragenter -> dragleave) on `targetTestId`.
 */
export async function simulateFileDragDrop(
  page: Page,
  targetTestId: string,
  filePaths: string[],
  mode: 'drop' | 'enter-only' | 'enter-then-leave' = 'drop'
): Promise<void> {
  // Wait for lazy-loaded dropzone to mount before dispatching events
  await page.locator(`[data-testid="${targetTestId}"]`).waitFor({ state: 'visible' });

  // 1. Ensure hidden file input exists
  await page.evaluate(() => {
    let el = document.getElementById('__e2e_file_input') as HTMLInputElement | null;
    if (!el) {
      el = document.createElement('input');
      el.id = '__e2e_file_input';
      el.type = 'file';
      el.multiple = true;
      el.style.display = 'none';
      document.body.appendChild(el);
    }
  });

  // 2. Attach real OS files via Playwright setInputFiles
  const input = page.locator('#__e2e_file_input');
  await input.setInputFiles(filePaths);

  // 3. Build DataTransfer from input.files and dispatch drag events
  await page.evaluate(
    ({ tid, m }) => {
      const inp = document.getElementById('__e2e_file_input') as HTMLInputElement;
      const target = document.querySelector(`[data-testid="${tid}"]`);
      if (!target) throw new Error(`Drop target [data-testid="${tid}"] not found`);

      const dt = new DataTransfer();
      if (inp.files) {
        for (let i = 0; i < inp.files.length; i++) {
          dt.items.add(inp.files[i]);
        }
      }

      const fire = (type: string) => {
        const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
        target.dispatchEvent(ev);
      };

      fire('dragenter');
      if (m === 'enter-only') return;
      if (m === 'enter-then-leave') {
        fire('dragleave');
        return;
      }
      fire('dragover');
      fire('drop');
    },
    { tid: targetTestId, m: mode }
  );
}

/**
 * Seeds a local server (Paper or Fabric) directly into store.json inside dataDir
 * WITHOUT downloading jars or starting Java, so UI drag-and-drop tests run in milliseconds.
 */
export function seedLocalServer(
  dataDir: string,
  opts: { id: string; name: string; type: 'paper' | 'fabric'; mcVersion: string; port: number }
): string {
  const storePath = path.join(dataDir, 'store.json');
  const serverDir = path.join(dataDir, 'servers', opts.id);
  fs.mkdirSync(path.join(serverDir, opts.type === 'paper' ? 'plugins' : 'mods'), { recursive: true });
  fs.writeFileSync(
    path.join(serverDir, 'server.properties'),
    `server-port=${opts.port}\nlevel-name=world\nmax-players=20\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(serverDir, 'eula.txt'), 'eula=true\n', 'utf8');

  let store: {
    servers: unknown[];
    addons: unknown[];
    presets: unknown[];
    backupSchedules: unknown[];
    settings: Record<string, string>;
  } = {
    servers: [],
    addons: [],
    presets: [],
    backupSchedules: [],
    settings: {},
  };
  if (fs.existsSync(storePath)) {
    store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  }
  store.servers.push({
    id: opts.id,
    name: opts.name,
    kind: 'local',
    type: opts.type,
    mcVersion: opts.mcVersion,
    loaderVersion: opts.type === 'fabric' ? '0.16.10' : null,
    jarFile: opts.type === 'paper' ? `paper-${opts.mcVersion}.jar` : `fabric-server-${opts.mcVersion}.jar`,
    minRamMb: 512,
    maxRamMb: 1024,
    port: opts.port,
    javaPath: null,
    jvmArgs: '',
    autoRestart: false,
    eulaAccepted: true,
    rootDir: null,
    importedNeedsBackupPrompt: false,
    createdAt: new Date().toISOString(),
  });
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2), 'utf8');
  return serverDir;
}
