/**
 * Test playit thật (chạy tay, không nằm trong npm test):
 *   npx tsx scripts/playit-live-test.mts <thư mục tạm>
 * Dùng thư mục dữ liệu + cấu hình playit riêng, giả một server bằng cổng TCP, rồi:
 * liên kết → bật "mở cho bạn bè" → chờ địa chỉ → kết nối từ ngoài vào → bỏ liên kết.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { readStore, writeStore } from '../backend/src/db/store.js';

const root = path.resolve(process.argv[2] || 'playit-live');
fs.mkdirSync(root, { recursive: true });
process.env.PLAYIT_CONFIG_DIR_OVERRIDE = path.join(root, 'playit_gg');
setDataDir(path.join(root, 'data'));

const svc = await import('../backend/src/services/playit-service.js');
const { initFileLog, appLogPath } = await import('../backend/src/services/diagnostics.js');
initFileLog();
svc.setPlayitBinaryPath(path.resolve('vendor/playit/playit.exe'));

const PORT = 25601;
const t0 = Date.now();
const log = (m: string) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

// "server" giả: trả về một chuỗi cố định khi có kết nối
let gotConnections = 0;
const fake = net.createServer((sock) => {
  gotConnections++;
  sock.end('MCRIU-LIVE-OK\n');
});
await new Promise<void>((r) => fake.listen(PORT, '127.0.0.1', () => r()));

const store = readStore();
store.servers = [
  {
    id: 'live1', name: 'Live Test', type: 'paper', mcVersion: '1.21.4', loaderVersion: null, jarFile: 'server.jar',
    minRamMb: 512, maxRamMb: 1024, port: PORT, javaPath: null, jvmArgs: '', autoRestart: false, eulaAccepted: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as never,
];
writeStore(store);
svc._setServerOnForTest(() => true);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = process.argv[3] || 'all';

try {
  let st = await svc.getStatus('live1');
  if (!st.linked) {
    const { url } = svc.startLink();
    log(`MỞ LINK NÀY VÀ BẤM ĐỒNG Ý: ${url}`);
    fs.writeFileSync(path.join(root, 'claim-url.txt'), url);
    for (;;) {
      await sleep(2000);
      st = await svc.getStatus('live1');
      if (st.linked) break;
      if (st.claim && st.claim.state !== 'waiting') throw new Error(`Liên kết thất bại: ${st.claim.state} ${st.claim.message ?? ''}`);
    }
    log('Đã liên kết.');
  } else log('Đã liên kết từ trước.');

  log('Bật "mở cho bạn bè"...');
  st = await svc.setEnabled('live1', true);
  log(`sau setEnabled: agentRunning=${st.agentRunning} tunnel=${JSON.stringify(st.tunnel)} error=${st.error}`);

  let addr = '';
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    st = await svc.getStatus('live1');
    if (st.tunnel && !st.tunnel.pending && st.tunnel.numericAddress) {
      addr = st.tunnel.numericAddress;
      break;
    }
    log(`chờ địa chỉ... agentRunning=${st.agentRunning} tunnel=${JSON.stringify(st.tunnel)} error=${st.error} log=${(st.agentLog || []).slice(-1).join('')}`);
    await sleep(5000);
  }
  if (!addr) throw new Error('Không có địa chỉ sau 5 phút');
  log(`Có địa chỉ: ${st.tunnel!.address} (${addr})`);

  // kết nối từ ngoài vào qua playit
  const [host, port] = [addr.slice(0, addr.lastIndexOf(':')), Number(addr.slice(addr.lastIndexOf(':') + 1))];
  let ok = false;
  for (let i = 0; i < 12 && !ok; i++) {
    const reply = await new Promise<string>((resolve) => {
      const s = net.connect({ host, port });
      let buf = '';
      s.setTimeout(8000, () => { s.destroy(); resolve(buf); });
      s.on('data', (d) => (buf += d.toString()));
      s.on('end', () => resolve(buf));
      s.on('error', (e) => resolve(`ERR ${e.message}`));
    });
    log(`thử kết nối ${i + 1}: ${JSON.stringify(reply.trim())}`);
    ok = reply.includes('MCRIU-LIVE-OK');
    if (!ok) await sleep(5000);
  }
  log(ok ? `THÀNH CÔNG: kết nối từ Internet qua playit tới server giả (${gotConnections} kết nối)` : 'THẤT BẠI: không kết nối được qua đường hầm');

  const ping = await svc.pingTunnel('live1');
  log(`ping: ${ping.ms} ms`);

  // Tắt server → playit.exe phải dừng
  svc._setServerOnForTest(() => false);
  svc.syncProcess();
  await sleep(1500);
  st = await svc.getStatus('live1');
  log(`server tắt → agentRunning=${st.agentRunning} (mong đợi false)`);

  if (step !== 'keep') {
    log('Bỏ liên kết (xoá đường hầm MCRiu trên agent)...');
    await svc.unlink();
    st = await svc.getStatus('live1');
    log(`sau unlink: linked=${st.linked}`);
  }
} catch (err) {
  log(`LỖI: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  svc.shutdownPlayit();
  fake.close();
  log(`app.log: ${appLogPath()}`);
  setTimeout(() => process.exit(), 500);
}
