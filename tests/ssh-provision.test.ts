import test from 'node:test';
import assert from 'node:assert/strict';
import { shQuote, fingerprintOf, friendlySshError } from '../backend/src/backends/ssh-connection.js';
import {
  adoptiumArch,
  buildJavaCommand,
  buildSendScript,
  buildStartScript,
  managedJavaPath,
  parseProbeOutput,
  parseStatusOutput,
} from '../backend/src/backends/ssh-provision.js';
import { resolveRemoteDir } from '../backend/src/backends/ssh-service.js';

test('ssh: shQuote bọc nháy đơn an toàn, kể cả khi có nháy đơn bên trong', () => {
  assert.equal(shQuote('abc'), "'abc'");
  assert.equal(shQuote("it's"), "'it'\\''s'");
  assert.equal(shQuote('$(rm -rf ~)'), "'$(rm -rf ~)'");
});

test('ssh: fingerprintOf ra dạng SHA256:<base64 không đệm> như OpenSSH', () => {
  const fp = fingerprintOf(Buffer.from('hello'));
  assert.match(fp, /^SHA256:[A-Za-z0-9+/]+$/);
  assert.equal(fp, 'SHA256:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ');
});

test('ssh: parseProbeOutput đọc đúng thông tin VPS', () => {
  const p = parseProbeOutput(
    [
      'OS="Ubuntu 24.04 LTS"',
      'ARCH=x86_64',
      'CPUS=4',
      'MEMKB=8048576',
      'DISKKB=40960000',
      'USER=ubuntu',
      'HOME=/home/ubuntu',
      'CURL=1',
      'TAR=1',
      'MKFIFO=1',
      'JAVAS= 21 17 21',
    ].join('\n')
  );
  assert.equal(p.os, 'Ubuntu 24.04 LTS');
  assert.equal(p.cpus, 4);
  assert.equal(p.memTotalMb, 7860);
  assert.equal(p.diskFreeMb, 40000);
  assert.equal(p.home, '/home/ubuntu');
  assert.equal(p.hasCurl, true);
  assert.equal(p.hasWget, false);
  assert.deepEqual(p.javaMajors, [17, 21]);
});

test('ssh: adoptiumArch và managedJavaPath', () => {
  assert.equal(adoptiumArch('x86_64'), 'x64');
  assert.equal(adoptiumArch('aarch64'), 'aarch64');
  assert.equal(adoptiumArch('armv7l'), 'arm');
  assert.equal(adoptiumArch('mips'), null);
  assert.equal(managedJavaPath('/root/', 21), '/root/.mcriu/java/21/bin/java');
});

test('ssh: buildJavaCommand quote mọi phần và bỏ tham số JVM không hợp lệ (chống chèn lệnh)', () => {
  const cmd = buildJavaCommand({
    dir: '/srv/mc',
    javaPath: '/root/.mcriu/java/21/bin/java',
    jarFile: "my server's.jar",
    minRamMb: 1024,
    maxRamMb: 4096,
    jvmArgs: '-XX:+UseG1GC ; rm -rf / $(reboot) -Dfoo=bar',
    serverId: 'ab12cd34',
  });
  assert.ok(cmd.includes("'-Dmcriu.id=ab12cd34'"));
  assert.ok(cmd.includes('-Xms1024M') && cmd.includes('-Xmx4096M'));
  assert.ok(cmd.includes("'-XX:+UseG1GC'") && cmd.includes("'-Dfoo=bar'"));
  assert.ok(!cmd.includes('rm -rf') && !cmd.includes('reboot'));
  assert.ok(cmd.includes("'my server'\\''s.jar'"));
  assert.ok(cmd.endsWith('nogui'));
});

test('ssh: buildStartScript tạo FIFO, giữ FIFO mở và ghi pid', () => {
  const s = buildStartScript({
    dir: '/srv/mc',
    javaPath: '/j/bin/java',
    jarFile: 'server.jar',
    minRamMb: 512,
    maxRamMb: 1024,
    jvmArgs: '',
    serverId: 'x1',
  });
  assert.match(s, /mkfifo \.mcriu\/in/);
  assert.match(s, /< \.mcriu\/in > \.mcriu\/console\.log 2>&1 &/);
  assert.match(s, /echo \$! > \.mcriu\/pid/);
  assert.match(s, /echo ALREADY/);
});

test('ssh: buildSendScript chỉ gửi đúng 1 dòng, lệnh được quote', () => {
  const s = buildSendScript('/srv/mc', "say hi'; rm -rf ~\nstop");
  assert.ok(s.includes(`printf '%s\\n' 'say hi'\\''; rm -rf ~ stop' > .mcriu/in`));
});

test('ssh: parseStatusOutput đọc trạng thái chạy / dừng / mất thư mục', () => {
  const run = parseStatusOutput('STATE=RUN\nTICKS=1234\nRSSKB=2048000\nUP=90\nNCPU=2\nHZ=100\n');
  assert.deepEqual(run, { state: 'RUN', ticks: 1234, rssKb: 2048000, uptimeSec: 90, ncpu: 2, hz: 100 });
  const stop = parseStatusOutput('STATE=STOP\nNCPU=4\nHZ=\n');
  assert.equal(stop.state, 'STOP');
  assert.equal(stop.ticks, null);
  assert.equal(stop.hz, 100);
  assert.equal(parseStatusOutput('STATE=NODIR').state, 'NODIR');
});

test('ssh: resolveRemoteDir mở ~ và chặn thư mục hệ thống / ..', () => {
  assert.equal(resolveRemoteDir('~/minecraft', '/home/u'), '/home/u/minecraft');
  assert.equal(resolveRemoteDir('mc/', '/root'), '/root/mc');
  assert.equal(resolveRemoteDir('/srv//mc/', '/root'), '/srv/mc');
  assert.throws(() => resolveRemoteDir('/', '/root'));
  assert.throws(() => resolveRemoteDir('/etc/mc', '/root'));
  assert.throws(() => resolveRemoteDir('~/../../etc', '/home/u'));
});

test('ssh: friendlySshError dịch lỗi thường gặp sang tiếng Việt dễ hiểu', () => {
  assert.match(friendlySshError(new Error('All configured authentication methods failed')), /mật khẩu|khoá/i);
  assert.match(friendlySshError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), /cổng|SSH/i);
  assert.match(friendlySshError(Object.assign(new Error('x'), { code: 'ENOTFOUND' })), /IP|tên miền|địa chỉ/i);
});
