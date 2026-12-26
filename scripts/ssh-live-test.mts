/**
 * Test VPS (SSH) thật, chạy tay, không nằm trong npm test:
 *   npx tsx scripts/ssh-live-test.mts <thư mục tạm> <host> <cổng ssh> <user> <mật khẩu> [cổng game] [loại] [phiên bản]
 * Dùng thư mục dữ liệu riêng. Kiểm tra: dấu vân tay → tạo server (tự cài Java) → bật → Done →
 * lệnh → CPU/RAM/người chơi → sao lưu → khởi động lại → tắt → buộc tắt → dấu vân tay sai → sai mật khẩu.
 */
import fs from 'node:fs';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';

const [dirArg, host = '127.0.0.1', sshPortArg = '2222', user = 'mcuser', pass = '', gamePortArg = '25599', type = 'paper', ver = '1.21.4'] =
  process.argv.slice(2);
const root = path.resolve(dirArg || 'ssh-live');
fs.mkdirSync(root, { recursive: true });
setDataDir(path.join(root, 'data'));

const sshSvc = await import('../backend/src/backends/ssh-service.js');
const sm = await import('../backend/src/services/server-manager.js');
const backup = await import('../backend/src/services/backup-service.js');
const reg = await import('../backend/src/backends/registry.js');
const { SshConnection, SshHostKeyMismatchError, friendlySshError } = await import('../backend/src/backends/ssh-connection.js');

const sshPort = Number(sshPortArg);
const gamePort = Number(gamePortArg);
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
let failed = 0;
const check = (ok: boolean, m: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`);
  if (!ok) failed++;
};
const waitFor = async (fn: () => boolean | Promise<boolean>, ms: number, label: string) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  log(`hết giờ chờ: ${label}`);
  return false;
};

const base = {
  sshHost: host,
  sshPort,
  sshUser: user,
  sshPassword: pass,
  remoteDir: '~/mc-test',
  mode: 'new' as const,
  type: type as 'paper',
  mcVersion: ver,
  port: gamePort,
  maxRamMb: 1536,
  eulaAccepted: true,
  name: 'VPS test',
};

// 1. kiểm tra kết nối
const test = await sshSvc.testSshConnection(base);
for (const c of test.checks) log(`check ${c.ok ? 'OK ' : 'ERR'} ${c.label}: ${c.message}`);
check(test.allOk && Boolean(test.fingerprint), 'kiểm tra kết nối + có dấu vân tay');
log(`fingerprint ${test.fingerprint}`);

// 2. tạo server (tự cài Java + tải jar)
const created = await sshSvc.createSshServer({ ...base, sshFingerprint: test.fingerprint! }, (m) => log(`progress: ${m}`));
log(`notes: ${created.notes.join(' | ')}`);
const id = created.server.id;
check(created.server.kind === 'ssh', `tạo server ${id}`);

// lắng nghe sự kiện
const lines: string[] = [];
reg.registerBackendEventEmitter((sid, ev) => {
  if (sid !== id) return;
  if (ev.type === 'log') lines.push(ev.line.text);
  if (ev.type === 'status') log(`status → ${ev.status}${ev.lastError ? ` (${ev.lastError})` : ''}`);
});
const status = () => sm.getServer(id)?.status;

// 3. bật
await sm.startServer(id);
check(await waitFor(() => status() === 'running', 240_000, 'running'), 'server chạy (Done)');
check(lines.some((l) => /Done \(/.test(l)), 'console có dòng Done');

// 4. lệnh
await sm.sendCommand(id, 'list');
check(await waitFor(() => lines.some((l) => /There are 0 of a max/.test(l)), 15_000, 'list'), 'gửi lệnh "list" có phản hồi');
await sm.sendCommand(id, `say xin chào 'MCRiu' $(whoami)`);
check(await waitFor(() => lines.some((l) => l.includes(`xin chào 'MCRiu' $(whoami)`)), 15_000, 'say'), 'lệnh có ký tự đặc biệt gửi nguyên văn');

// 5. số liệu
await new Promise((r) => setTimeout(r, 9000));
const snap = sm.getServerSnapshot(id) as { metrics: { memoryMb: number; cpuPercent: number; maxPlayers: number; uptimeSeconds: number } };
log(`metrics ${JSON.stringify(snap.metrics)}`);
check(snap.metrics.memoryMb > 100, 'đo được RAM');
check(snap.metrics.maxPlayers === 20, 'ping game ra số người chơi tối đa');

// 6. tệp qua SFTP
const fa = reg.getFileAdapter(id);
const names = (await fa.list('')).map((e) => e.name);
check(names.includes('server.properties') && names.includes('world'), `SFTP liệt kê tệp (${names.length} mục)`);

// 7. sao lưu
const bk = await backup.createBackup(id, undefined, (p, m) => p % 20 === 0 && log(`backup ${p}% ${m}`));
log(`backup ${bk.fileName} ${(bk.sizeBytes / 1024).toFixed(0)} KB`);
const AdmZip = (await import('adm-zip')).default;
const entries = new AdmZip(path.join(root, 'data', 'backups', id, bk.fileName)).getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
check(entries.some((e) => e === 'world/level.dat'), `backup có world/level.dat (${entries.length} mục)`);
check(lines.some((l) => /Saved the game|Automatic saving is now disabled/.test(l)), 'backup đã save-off/save-all');

// 8. khởi động lại
await sm.restartServer(id);
check(await waitFor(() => status() === 'running', 240_000, 'running sau restart'), 'khởi động lại xong');

// 9. tắt an toàn
await sm.stopServer(id);
check(await waitFor(() => status() === 'stopped', 90_000, 'stopped'), 'tắt an toàn bằng lệnh stop');

// 10. buộc tắt
await sm.startServer(id);
await waitFor(() => status() === 'running', 240_000, 'running lần 3');
await sm.killServer(id);
await new Promise((r) => setTimeout(r, 6000));
check(status() === 'stopped', `buộc tắt (trạng thái ${status()})`);

// 11. dấu vân tay sai
const bad = new SshConnection({ host, port: sshPort, username: user, password: pass, expectedFingerprint: 'SHA256:AAAA' });
const badErr = await bad.exec('true').then(() => null, (e) => e);
check(badErr instanceof SshHostKeyMismatchError, 'chặn khi dấu vân tay VPS thay đổi');
await bad.close();

// 12. sai mật khẩu
const wrong = await sshSvc.testSshConnection({ ...base, sshPassword: 'sai-mat-khau' });
log(`sai mật khẩu → ${wrong.checks[0]?.message}`);
check(!wrong.allOk && /mật khẩu/.test(wrong.checks[0]?.message || ''), 'báo sai mật khẩu dễ hiểu');
void friendlySshError;

await reg.disposeAllRemoteBackends();
console.log(failed === 0 ? '\nTẤT CẢ ĐẠT' : `\n${failed} MỤC LỖI`);
process.exit(failed === 0 ? 0 : 1);
