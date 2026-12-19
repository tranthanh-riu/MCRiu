/**
 * Dọn dẹp tự động sau khi cập nhật phiên bản MCRiu (chạy nền trong Electron main process).
 *
 * Muốn dọn thêm gì ở bản sau thì chỉ cần thêm một mục mới vào mảng CLEANUP_STEPS bên dưới
 * với số phiên bản `version` và mã `id` duy nhất.
 * BẮT BUỘC: mỗi bước phải an toàn khi chạy trên máy mới cài và khi chạy lại nhiều lần.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getSetting, setSetting } from '../db/store.js';
import { migratePlaintextCurseforgeKey } from '../db/secrets.js';

export interface CleanupContext {
  appData: string;
  localAppData: string;
  userData: string;
  installDir: string;
  /** Trả về true nếu đang có lượt tải bản cập nhật để tránh xoá file tạm đang tải */
  isUpdateDownloading?: () => boolean;
  /** Tuỳ chọn cho unit test để giả lập thời gian hiện tại */
  now?: () => number;
}

export interface CleanupStep {
  version: string;
  id: string;
  run: (ctx: CleanupContext) => Promise<void>;
}

export interface UpgradeCleanupResult {
  freshInstall: boolean;
  ran: string[];
  failed: Array<{ id: string; error: string }>;
  skipped: string[];
}

const LAST_RUN_VERSION_KEY = 'lastRunVersion';
const CLEANUP_DONE_KEY = 'cleanupDone';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** Các thư mục dữ liệu quan trọng trong userData TUYỆT ĐỐI KHÔNG BAO GIỜ được xoá */
const FORBIDDEN_USERDATA_DIRS = new Set(['servers', 'backups', 'java', 'runtimes']);

/**
 * So sánh 2 chuỗi semver (vd: "1.0.3" vs "1.0.10", hỗ trợ tiền tố "v" và hậu tố prerelease).
 * Trả về < 0 nếu a < b, 0 nếu bằng nhau, > 0 nếu a > b.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const clean = v.trim().replace(/^v/i, '').split('-')[0];
    const parts = clean.split('.').map((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function normPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(target: string, root: string): boolean {
  const t = normPath(target);
  const r = normPath(root);
  if (t === r) return true;
  const withSep = r.endsWith(path.sep) ? r : r + path.sep;
  return t.startsWith(withSep);
}

function isStrictlyInside(target: string, root: string): boolean {
  const t = normPath(target);
  const r = normPath(root);
  if (t === r) return false;
  const withSep = r.endsWith(path.sep) ? r : r + path.sep;
  return t.startsWith(withSep);
}

/**
 * Kiểm tra đường dẫn có nằm trong danh sách được phép xoá hay không:
 * - %LOCALAPPDATA%\mc-panel-updater (hoặc con của nó)
 * - %LOCALAPPDATA%\mcriu-updater\pending (hoặc con của nó)
 * - Thư mục/file con nằm bên trong userData, NGOẠI TRỪ servers, backups, java, runtimes.
 */
export function assertAllowedCleanupPath(targetPath: string, ctx: CleanupContext): string {
  const resolved = path.resolve(targetPath);

  const allowedExactOrInside = [
    path.resolve(ctx.localAppData, 'mc-panel-updater'),
    path.resolve(ctx.localAppData, 'mcriu-updater', 'pending'),
  ];

  for (const root of allowedExactOrInside) {
    if (isSameOrInside(resolved, root)) {
      return resolved;
    }
  }

  const resolvedUserData = path.resolve(ctx.userData);
  if (isStrictlyInside(resolved, resolvedUserData)) {
    const rel = path.relative(resolvedUserData, resolved);
    const topSegment = rel.split(path.sep)[0]?.toLowerCase() || '';
    if (FORBIDDEN_USERDATA_DIRS.has(topSegment)) {
      throw new Error(`Từ chối xoá thư mục dữ liệu được bảo vệ: ${resolved}`);
    }
    return resolved;
  }

  throw new Error(`Từ chối xoá đường dẫn ngoài danh sách cho phép: ${resolved}`);
}

/** Xoá an toàn một file/thư mục sau khi xác minh nằm trong danh sách cho phép. */
export async function safeRemovePath(targetPath: string, ctx: CleanupContext): Promise<boolean> {
  const resolved = assertAllowedCleanupPath(targetPath, ctx);
  try {
    if (!fs.existsSync(resolved)) return false;
    await fs.promises.rm(resolved, { recursive: true, force: true });
    return true;
  } catch (err) {
    console.warn(`[upgrade-cleanup] Không xoá được ${resolved}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export const CLEANUP_STEPS: CleanupStep[] = [
  {
    version: '1.0.3',
    id: 'remove-mc-panel-updater-cache',
    async run(ctx) {
      const legacyCache = path.join(ctx.localAppData, 'mc-panel-updater');
      await safeRemovePath(legacyCache, ctx);
    },
  },
  {
    version: '1.0.3',
    id: 'remove-stale-pending-update',
    async run(ctx) {
      if (ctx.isUpdateDownloading?.()) {
        throw new Error('Đang tải bản cập nhật, hoãn dọn thư mục pending sang lần sau.');
      }
      const pendingDir = path.join(ctx.localAppData, 'mcriu-updater', 'pending');
      if (!fs.existsSync(pendingDir)) return;
      const nowMs = ctx.now ? ctx.now() : Date.now();
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(pendingDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !/^temp-.*\.exe$/i.test(entry.name)) continue;
        const fullPath = path.join(pendingDir, entry.name);
        try {
          const stat = await fs.promises.stat(fullPath);
          if (nowMs - stat.mtimeMs > ONE_DAY_MS) {
            await safeRemovePath(fullPath, ctx);
          }
        } catch {
          // ignore
        }
      }
    },
  },
  {
    version: '1.0.3',
    id: 'encrypt-curseforge-key',
    async run() {
      migratePlaintextCurseforgeKey();
    },
  },
];

function readCleanupDone(): string[] {
  try {
    const raw = getSetting(CLEANUP_DONE_KEY, '[]');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeCleanupDone(ids: string[]): void {
  setSetting(CLEANUP_DONE_KEY, JSON.stringify(Array.from(new Set(ids))));
}

/**
 * Chạy các bước dọn dẹp sau khi cập nhật.
 * - Chưa có lastRunVersion (máy mới cài hoặc cập nhật từ bản <= 1.0.2): vẫn chạy các bước, vì mọi bước đều an toàn khi chạy lặp lại.
 * - Bản cập nhật: chạy mọi bước có version <= currentVersion chưa nằm trong cleanupDone theo thứ tự semver.
 */
export async function runUpgradeCleanup(
  ctx: CleanupContext,
  currentVersion: string,
  steps: CleanupStep[] = CLEANUP_STEPS
): Promise<UpgradeCleanupResult> {
  const lastRunVersion = getSetting(LAST_RUN_VERSION_KEY, '').trim();
  const doneList = readCleanupDone();
  const doneSet = new Set(doneList);

  // Không có lastRunVersion: có thể là bản cài mới HOẶC người dùng cập nhật từ bản <= 1.0.2
  // (các bản đó chưa ghi lastRunVersion). Không phân biệt được nên vẫn chạy các bước:
  // MỌI BƯỚC PHẢI AN TOÀN KHI CHẠY TRÊN MÁY MỚI CÀI (không có gì để dọn thì bỏ qua).
  const freshInstall = !lastRunVersion;

  const eligible = steps
    .map((step, idx) => ({ step, idx }))
    .filter(({ step }) => compareSemver(step.version, currentVersion) <= 0 && !doneSet.has(step.id))
    .sort((a, b) => compareSemver(a.step.version, b.step.version) || a.idx - b.idx)
    .map(({ step }) => step);

  const ran: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const skipped = steps.filter((s) => !eligible.includes(s)).map((s) => s.id);

  for (const step of eligible) {
    try {
      await step.run(ctx);
      doneSet.add(step.id);
      writeCleanupDone(Array.from(doneSet));
      ran.push(step.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[upgrade-cleanup] Bước "${step.id}" thất bại (sẽ thử lại lần sau): ${msg}`);
      failed.push({ id: step.id, error: msg });
    }
  }

  setSetting(LAST_RUN_VERSION_KEY, currentVersion);
  return { freshInstall, ran, failed, skipped };
}
