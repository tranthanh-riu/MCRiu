/**
 * Đo RAM của MC RIU trên bản ĐÃ ĐÓNG GÓI (không đo bằng npm run dev).
 *
 * Cách dùng (Windows):
 *   npm run build
 *   npx electron-builder --config electron-builder.config.cjs --dir --publish never -c.directories.output=<thư mục tạm>
 *   node tests/perf/measure-ram.mjs --exe "<thư mục tạm>\win-unpacked\MCRiu.exe" --data "<thư mục dữ liệu tạm>" [--minutes 30] [--label sau-khi-sua]
 *
 * An toàn: luôn dùng MC_DATA_DIR + --user-data-dir riêng (không đụng %APPDATA%\MCRiu thật),
 * chặn shell.openExternal, và chỉ tắt đúng các tiến trình do script mở.
 * Kết quả in ra dạng bảng markdown và ghi thêm vào tests/perf/ram-report.md.
 */
import { _electron as electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, [])
);
const exe = path.resolve(args.exe || '');
const dataRoot = path.resolve(args.data || '');
const minutes = Number(args.minutes || 30);
const label = args.label || 'run';
const settleMs = Number(args.settle || 30) * 1000;
if (!fs.existsSync(exe) || !args.data) {
  console.error('Thiếu --exe (MCRiu.exe đã đóng gói) hoặc --data (thư mục dữ liệu tạm).');
  process.exit(1);
}
const appData = path.join(dataRoot, 'data');
const userData = path.join(dataRoot, 'ud');
fs.mkdirSync(appData, { recursive: true });
fs.mkdirSync(userData, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (n) => Math.round(n / 1024 / 1024);

/** Tổng RAM các tiến trình MCRiu.exe chạy từ đúng file exe này + java/playit con của nó. */
function measure() {
  const ps = `
$exe = '${exe.replace(/'/g, "''")}'
$all = Get-CimInstance Win32_Process
$app = $all | Where-Object { $_.ExecutablePath -eq $exe }
$ids = @($app | ForEach-Object { $_.ProcessId })
$kids = $all | Where-Object { $ids -contains $_.ParentProcessId -and ($_.Name -eq 'java.exe' -or $_.Name -eq 'playit.exe') }
$o = [ordered]@{
  appWs = ($app | Measure-Object WorkingSetSize -Sum).Sum
  appPriv = ($app | ForEach-Object { [int64]$_.PrivatePageCount } | Measure-Object -Sum).Sum
  appCount = @($app).Count
  javaWs = (($kids | Where-Object Name -eq 'java.exe') | Measure-Object WorkingSetSize -Sum).Sum
  playitWs = (($kids | Where-Object Name -eq 'playit.exe') | Measure-Object WorkingSetSize -Sum).Sum
}
$o | ConvertTo-Json -Compress`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  const j = JSON.parse(out);
  return {
    appWs: mb(j.appWs || 0),
    appPriv: mb(j.appPriv || 0),
    appCount: j.appCount || 0,
    javaWs: mb(j.javaWs || 0),
    playitWs: mb(j.playitWs || 0),
  };
}

const rows = [];
function record(id, desc, m, note = '') {
  rows.push({ id, desc, ...m, note });
  console.log(`${id} ${desc}: app WS ${m.appWs} MB / private ${m.appPriv} MB (${m.appCount} tiến trình), java ${m.javaWs} MB, playit ${m.playitWs} MB ${note}`);
}

const app = await electron.launch({
  executablePath: exe,
  args: [`--user-data-dir=${userData}`],
  env: { ...process.env, MC_DATA_DIR: appData },
});
let serverId = null;
try {
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {};
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const invoke = (ch, ...a) => page.evaluate(([c, x]) => window.mcApi.invoke(c, ...x), [ch, a]);

  // S1: trang danh sách server, chưa bật server nào
  await sleep(settleMs);
  record('S1', 'Danh sách server, chưa bật server', measure());

  // Chuẩn bị server Paper (tạo một lần, lần sau dùng lại)
  const list = await invoke('servers:list');
  const servers = list?.servers || list || [];
  let srv = servers.find((s) => s.name === 'RAM Test');
  if (!srv) {
    const versions = await invoke('versions:list', 'paper').catch(() => null);
    const mcVersion = args.mc || versions?.versions?.[0]?.id || versions?.[0] || '1.21.4';
    srv = (
      await invoke('servers:create', {
        name: 'RAM Test',
        type: 'paper',
        mcVersion,
        minRamMb: 1024,
        maxRamMb: 2048,
        port: Number(args.port || 25801),
      })
    ).server;
  }
  serverId = srv.id;
  // Chờ tải file cài đặt server xong (server mới tạo)
  for (let i = 0; i < 600; i++) {
    const s = (await invoke('servers:get', serverId)).server;
    if (s.status !== 'installing') break;
    await sleep(1000);
  }
  {
    const s = (await invoke('servers:get', serverId)).server;
    if (s.status === 'error') throw new Error('Cài server lỗi: ' + (s.lastError || ''));
  }
  await invoke('servers:eula', serverId).catch(() => {});
  await invoke('servers:start', serverId);
  const t0 = Date.now();
  for (;;) {
    const s = (await invoke('servers:get', serverId)).server;
    if (s.status === 'running') break;
    if (['error', 'crashed', 'stopped'].includes(s.status) && Date.now() - t0 > 15000) {
      const snap = await invoke('servers:snapshot', serverId).catch(() => null);
      console.error((snap?.logs || []).slice(-40).map((l) => l.text).join('\n'));
      throw new Error('Server không chạy được: ' + (s.lastError || s.status));
    }
    if (Date.now() - t0 > 10 * 60_000) throw new Error('Hết thời gian chờ server chạy.');
    await sleep(2000);
  }

  // S2: trang chi tiết server đang chạy (tab Console)
  await page.getByText('RAM Test').first().click();
  await sleep(settleMs);
  const s2 = measure();
  record('S2', 'Chi tiết server Paper đang chạy (Console)', s2);

  // S3: log đổ đều trong N phút (lệnh say mỗi giây)
  const s3start = measure();
  const end = Date.now() + minutes * 60_000;
  let n = 0;
  while (Date.now() < end) {
    await invoke('servers:command', serverId, `say ram-test ${++n} ${'x'.repeat(80)}`).catch(() => {});
    await sleep(1000);
  }
  await sleep(10_000);
  const s3end = measure();
  record('S3', `Log đổ đều ${minutes} phút (${n} dòng say)`, s3end, `(tăng ${s3end.appWs - s3start.appWs} MB WS / ${s3end.appPriv - s3start.appPriv} MB private so với đầu S3)`);

  // S5: mở/đóng hộp thoại Mời bạn bè và Chẩn đoán 20 lần
  const hasInvite = (await page.getByTestId('invite-friends-btn').count()) > 0;
  if (hasInvite) {
    const s5start = measure();
    for (let i = 0; i < 20; i++) {
      await page.getByTestId('invite-friends-btn').click();
      await page.getByTestId('invite-modal').waitFor();
      await page.keyboard.press('Escape');
      await page.getByTestId('invite-modal').waitFor({ state: 'detached' }).catch(() => {});
      await page.getByTestId('diagnose-join-btn').click();
      await page.getByTestId('diagnose-modal').waitFor();
      await page.keyboard.press('Escape');
      await page.getByTestId('diagnose-modal').waitFor({ state: 'detached' }).catch(() => {});
    }
    await sleep(settleMs);
    const s5 = measure();
    record('S5', 'Mở/đóng Mời bạn bè + Chẩn đoán 20 lần', s5, `(tăng ${s5.appWs - s5start.appWs} MB WS so với trước S5)`);
  } else {
    rows.push({ id: 'S5', desc: 'Bản này chưa có Mời bạn bè / Chẩn đoán', appWs: '-', appPriv: '-', appCount: '-', javaWs: '-', playitWs: '-', note: '' });
  }

  // S4: bấm X thu xuống khay (app đóng hẳn cửa sổ giao diện, server vẫn chạy) rồi chờ 2 phút.
  // Làm SAU CÙNG vì cửa sổ bị huỷ; dừng server qua main process.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await sleep(120_000);
  record('S4', 'Bấm X thu xuống khay 2 phút', measure());
  // Cửa sổ đã đóng: dừng server bằng cách thoát app (app tự dừng server an toàn khi thoát)
} finally {
  await app.evaluate(({ app: a }) => a.quit()).catch(() => {});
  await sleep(30_000);
  await app.close().catch(() => {});
}

const table = [
  `### ${label} — ${new Date().toISOString()}`,
  '',
  '| Kịch bản | Mô tả | MCRiu.exe Working Set (MB) | MCRiu.exe Private (MB) | Số tiến trình | Java (MB) | playit (MB) | Ghi chú |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.id} | ${r.desc} | ${r.appWs} | ${r.appPriv} | ${r.appCount} | ${r.javaWs} | ${r.playitWs} | ${r.note} |`),
  '',
].join('\n');
console.log('\n' + table);
fs.appendFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ram-report.md'), table + '\n');
