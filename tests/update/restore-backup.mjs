/**
 * Khôi phục bằng tay các bản sao lưu cạnh bên do tests/update/run-local-update-test.mjs tạo ra.
 *
 * Cách dùng:
 *   node tests/update/restore-backup.mjs
 *   node tests/update/restore-backup.mjs --stamp 2026-12-19T05-00-00-000Z
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

const targets = [
  { label: 'Dữ liệu MCRiu', parentDir: appData, baseName: 'MCRiu' },
  { label: 'Khoá playit.gg', parentDir: localAppData, baseName: 'playit_gg' },
];

const stampIdx = process.argv.indexOf('--stamp');
const requestedStamp = stampIdx >= 0 ? process.argv[stampIdx + 1] : null;

function findLatestBackup(parentDir, baseName) {
  if (!fs.existsSync(parentDir)) return null;
  const prefix = `${baseName}.mcriu-test-backup-`;
  const entries = fs
    .readdirSync(parentDir)
    .filter((name) => name.startsWith(prefix))
    .map((name) => {
      const fullPath = path.join(parentDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (requestedStamp) {
    return entries.find((e) => e.name === `${prefix}${requestedStamp}`) ?? null;
  }
  return entries[0] ?? null;
}

let restoredCount = 0;
let foundAny = false;

for (const { label, parentDir, baseName } of targets) {
  const backup = findLatestBackup(parentDir, baseName);
  if (!backup) {
    console.log(`[Bỏ qua] Không tìm thấy bản sao lưu cho ${label} trong ${parentDir}`);
    continue;
  }
  foundAny = true;
  const targetPath = path.join(parentDir, baseName);
  const nowStamp = new Date().toISOString().replace(/[:.]/g, '-');

  try {
    if (fs.existsSync(targetPath)) {
      const displaced = `${targetPath}.before-restore-${nowStamp}`;
      fs.renameSync(targetPath, displaced);
      console.log(`[Giữ lại] Thư mục hiện tại đã được dời sang: ${displaced}`);
    }
    fs.renameSync(backup.fullPath, targetPath);
    console.log(`[OK] Đã khôi phục ${label}:`);
    console.log(`     ${backup.fullPath}`);
    console.log(`  -> ${targetPath}`);
    restoredCount++;
  } catch (err) {
    console.error(`[LỖI] Không khôi phục được ${label}: ${err instanceof Error ? err.message : String(err)}`);
    console.error('  Hãy đảm bảo MCRiu và playit.exe đã đóng hoàn toàn rồi thử lại.');
    process.exitCode = 1;
  }
}

if (!foundAny) {
  console.log('Không có bản sao lưu *.mcriu-test-backup-* nào cần khôi phục.');
} else {
  console.log(`Hoàn tất khôi phục ${restoredCount} thư mục.`);
}
