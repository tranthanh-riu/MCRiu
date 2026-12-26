/**
 * Chuẩn bị & điều khiển server Minecraft trên VPS qua SSH.
 * Không cần screen/tmux hay quyền root: server chạy nền bằng nohup, lệnh gửi qua một FIFO
 * (.mcriu/in) luôn được giữ mở, console ghi ra .mcriu/console.log.
 * Java tải bản Temurin JRE về ~/.mcriu/java/<major> (không cần sudo apt).
 */
import { shQuote, type SshConnection } from './ssh-connection.js';

export interface VpsProbe {
  os: string;
  arch: string;
  cpus: number;
  memTotalMb: number;
  diskFreeMb: number | null;
  user: string;
  home: string;
  hasCurl: boolean;
  hasWget: boolean;
  hasTar: boolean;
  hasMkfifo: boolean;
  javaMajors: number[];
}

export function parseProbeOutput(out: string): VpsProbe {
  const kv: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const majors = (kv.JAVAS || '')
    .split(/\s+/)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n) && n > 0);
  return {
    os: kv.OS?.replace(/^"|"$/g, '') || 'Linux',
    arch: kv.ARCH || '',
    cpus: Number(kv.CPUS) || 1,
    memTotalMb: Math.round((Number(kv.MEMKB) || 0) / 1024),
    diskFreeMb: kv.DISKKB ? Math.round(Number(kv.DISKKB) / 1024) : null,
    user: kv.USER || '',
    home: kv.HOME || '',
    hasCurl: kv.CURL === '1',
    hasWget: kv.WGET === '1',
    hasTar: kv.TAR === '1',
    hasMkfifo: kv.MKFIFO === '1',
    javaMajors: [...new Set(majors)].sort((a, b) => a - b),
  };
}

const PROBE_SCRIPT = `
. /etc/os-release 2>/dev/null; echo "OS=\${PRETTY_NAME:-$(uname -s)}"
echo "ARCH=$(uname -m)"
echo "CPUS=$(nproc 2>/dev/null || echo 1)"
echo "MEMKB=$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null)"
echo "DISKKB=$(df -Pk "$HOME" 2>/dev/null | awk 'NR==2 {print $4}')"
echo "USER=$(id -un)"
echo "HOME=$HOME"
command -v curl >/dev/null 2>&1 && echo CURL=1
command -v wget >/dev/null 2>&1 && echo WGET=1
command -v tar >/dev/null 2>&1 && echo TAR=1
command -v mkfifo >/dev/null 2>&1 && echo MKFIFO=1
J=""
for d in "$HOME"/.mcriu/java/*; do [ -x "$d/bin/java" ] && J="$J $(basename "$d")"; done
if command -v java >/dev/null 2>&1; then
  v=$(java -version 2>&1 | head -n1 | sed -E 's/.*version "([0-9]+)(\\.([0-9]+))?.*/\\1 \\3/')
  set -- $v; if [ "$1" = "1" ]; then J="$J $2"; else J="$J $1"; fi
fi
echo "JAVAS=$J"
`;

export async function probeVps(conn: SshConnection): Promise<VpsProbe> {
  const res = await conn.exec(`sh -c ${shQuote(PROBE_SCRIPT)}`, { timeoutMs: 20_000 });
  return parseProbeOutput(res.stdout);
}

/** uname -m → tên kiến trúc của Adoptium */
export function adoptiumArch(unameM: string): string | null {
  const m = unameM.toLowerCase();
  if (m === 'x86_64' || m === 'amd64') return 'x64';
  if (m === 'aarch64' || m === 'arm64') return 'aarch64';
  if (m.startsWith('armv7')) return 'arm';
  return null;
}

/** Đường dẫn java do MCRiu cài trên VPS (dùng $HOME nên phải chạy qua sh) */
export function managedJavaPath(home: string, major: number): string {
  return `${home.replace(/\/+$/, '')}/.mcriu/java/${major}/bin/java`;
}

/** Tải Temurin JRE về ~/.mcriu/java/<major>. Đã có thì bỏ qua. */
export async function installJavaOnVps(
  conn: SshConnection,
  probe: VpsProbe,
  major: number,
  onProgress?: (msg: string) => void
): Promise<string> {
  const javaBin = managedJavaPath(probe.home, major);
  const check = await conn.exec(`[ -x ${shQuote(javaBin)} ] && echo OK`);
  if (check.stdout.includes('OK')) return javaBin;
  const arch = adoptiumArch(probe.arch);
  if (!arch) throw new Error(`Chưa hỗ trợ tự cài Java cho kiến trúc "${probe.arch}". Hãy cài Java ${major} thủ công trên VPS.`);
  if (!probe.hasTar || (!probe.hasCurl && !probe.hasWget)) {
    throw new Error('VPS thiếu curl/wget hoặc tar để tải Java. Cài thêm: sudo apt install -y curl tar');
  }
  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/linux/${arch}/jre/hotspot/normal/eclipse`;
  const dir = `${probe.home.replace(/\/+$/, '')}/.mcriu/java/${major}`;
  const dl = probe.hasCurl ? `curl -fsSL -o "$T" ${shQuote(url)}` : `wget -q -O "$T" ${shQuote(url)}`;
  onProgress?.(`Đang tải Java ${major} cho VPS (${arch})...`);
  const script = `set -e
D=${shQuote(dir)}
T="$D.tar.gz"
mkdir -p "$D"
${dl}
tar -xzf "$T" -C "$D" --strip-components=1
rm -f "$T"
"$D/bin/java" -version 2>&1 | head -n1`;
  const res = await conn.exec(`sh -c ${shQuote(script)}`, { timeoutMs: 10 * 60_000 });
  if (res.code !== 0) {
    throw new Error(`Không cài được Java ${major} trên VPS: ${(res.stderr || res.stdout).trim().slice(-400)}`);
  }
  onProgress?.(`Đã cài Java: ${res.stdout.trim()}`);
  return javaBin;
}

/** Tải file server (jar) về thư mục trên VPS và kiểm tra mã băm nếu có */
export async function downloadServerJarOnVps(
  conn: SshConnection,
  probe: VpsProbe,
  dir: string,
  url: string,
  hash?: { algorithm: 'sha1' | 'sha256' | 'sha512'; expected: string },
  fileName = 'server.jar'
): Promise<void> {
  const dl = probe.hasCurl ? `curl -fsSL -o ${shQuote(fileName)} ${shQuote(url)}` : `wget -q -O ${shQuote(fileName)} ${shQuote(url)}`;
  const verify = hash
    ? `GOT=$(${hash.algorithm}sum ${shQuote(fileName)} | awk '{print $1}'); [ "$GOT" = ${shQuote(hash.expected.toLowerCase())} ] || { echo "Sai mã băm file server" >&2; exit 3; }`
    : '';
  const script = `set -e
mkdir -p ${shQuote(dir)}
cd ${shQuote(dir)}
${dl}
${verify}`;
  const res = await conn.exec(`sh -c ${shQuote(script)}`, { timeoutMs: 10 * 60_000 });
  if (res.code !== 0) throw new Error(`Không tải được file server lên VPS: ${(res.stderr || res.stdout).trim().slice(-400)}`);
}

/** Ghi eula.txt và server.properties tối thiểu (không ghi đè server.properties có sẵn) */
export async function writeInitialFiles(conn: SshConnection, dir: string, port: number): Promise<void> {
  const script = `set -e
cd ${shQuote(dir)}
echo "eula=true" > eula.txt
[ -f server.properties ] || printf 'server-port=%s\\nmotd=MCRiu VPS server\\n' ${shQuote(String(port))} > server.properties`;
  const res = await conn.exec(`sh -c ${shQuote(script)}`);
  if (res.code !== 0) throw new Error(`Không ghi được file cấu hình trên VPS: ${res.stderr.trim()}`);
}

/** Thử mở cổng trên tường lửa ufw (chỉ khi có sudo không cần mật khẩu). Trả về mô tả kết quả. */
export async function tryOpenFirewallPort(conn: SshConnection, port: number): Promise<string> {
  const script = `if command -v ufw >/dev/null 2>&1; then
  S=$( (ufw status 2>/dev/null || sudo -n ufw status 2>/dev/null) | head -n1)
  case "$S" in
    *inactive*) echo "UFW_OFF";;
    *active*) if [ "$(id -u)" = "0" ]; then ufw allow ${port}/tcp >/dev/null && echo "UFW_OPENED"; elif sudo -n true 2>/dev/null; then sudo -n ufw allow ${port}/tcp >/dev/null && echo "UFW_OPENED"; else echo "UFW_NEEDS_SUDO"; fi;;
    *) echo "UFW_UNKNOWN";;
  esac
else echo "NO_UFW"; fi`;
  const res = await conn.exec(`sh -c ${shQuote(script)}`, { timeoutMs: 20_000 }).catch(() => null);
  const out = res?.stdout.trim() || '';
  if (out.includes('UFW_OPENED')) return `Đã mở cổng ${port}/tcp trên tường lửa ufw.`;
  if (out.includes('UFW_NEEDS_SUDO')) return `Tường lửa ufw đang bật: chạy "sudo ufw allow ${port}/tcp" trên VPS để bạn bè vào được.`;
  return `Nếu bạn bè không vào được, hãy mở cổng ${port}/tcp trong tường lửa / Security Group của nhà cung cấp VPS.`;
}

// ---------- điều khiển server (chạy nền bằng FIFO, không cần screen/tmux) ----------

export interface LaunchSpec {
  dir: string;
  javaPath: string;
  jarFile: string;
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string;
  serverId: string;
}

/** Lệnh java đầy đủ (đã quote). -Dmcriu.id giúp nhận ra đúng tiến trình. */
export function buildJavaCommand(spec: LaunchSpec): string {
  const extra = spec.jvmArgs
    .split(/\s+/)
    .map((a) => a.trim())
    .filter(Boolean)
    .filter((a) => /^-[A-Za-z]/.test(a))
    .map(shQuote)
    .join(' ');
  const parts = [
    shQuote(spec.javaPath),
    shQuote(`-Dmcriu.id=${spec.serverId}`),
    spec.minRamMb > 0 ? `-Xms${Math.round(spec.minRamMb)}M` : '',
    spec.maxRamMb > 0 ? `-Xmx${Math.round(spec.maxRamMb)}M` : '',
    extra,
    '-jar',
    shQuote(spec.jarFile),
    'nogui',
  ];
  return parts.filter(Boolean).join(' ');
}

/**
 * Đoạn shell tìm pid java của server: ưu tiên .mcriu/pid, nếu mất thì dò /proc theo -Dmcriu.id
 * (chỉ xét tiến trình tên "java" để không bắt nhầm chính shell/grep đang chạy).
 */
function findPidSnippet(serverId: string): string {
  const id = serverId.replace(/[^A-Za-z0-9_-]/g, '');
  return `P=$(cat .mcriu/pid 2>/dev/null)
if [ -z "$P" ] || ! kill -0 "$P" 2>/dev/null; then
  P=""
  for d in /proc/[0-9]*; do
    [ "$(cat "$d/comm" 2>/dev/null)" = "java" ] || continue
    if tr '\\000' ' ' < "$d/cmdline" 2>/dev/null | grep -q -- "-Dmcriu.id=${id} "; then P=\${d#/proc/}; break; fi
  done
  if [ -n "$P" ]; then echo "$P" > .mcriu/pid; fi
fi`;
}

export function buildStartScript(spec: LaunchSpec): string {
  return `set -e
cd ${shQuote(spec.dir)}
mkdir -p .mcriu
${findPidSnippet(spec.serverId)}
if [ -n "$P" ]; then
  H=$(cat .mcriu/holder 2>/dev/null)
  if [ -p .mcriu/in ] && [ -n "$H" ] && kill -0 "$H" 2>/dev/null; then echo ALREADY; exit 0; fi
  # server mồ côi (mất đường gửi lệnh): tắt an toàn bằng SIGTERM (Minecraft vẫn lưu world)
  kill "$P" 2>/dev/null || true
  i=0; while kill -0 "$P" 2>/dev/null && [ $i -lt 90 ]; do sleep 1; i=$((i+1)); done
  kill -0 "$P" 2>/dev/null && { echo "Server cũ vẫn chưa tắt" >&2; exit 4; }
fi
[ -f .mcriu/holder ] && kill "$(cat .mcriu/holder)" 2>/dev/null || true
rm -f .mcriu/in
mkfifo .mcriu/in
nohup sh -c 'exec sleep 2147483647' < /dev/null > .mcriu/in 2>/dev/null &
echo $! > .mcriu/holder
nohup ${buildJavaCommand(spec)} < .mcriu/in > .mcriu/console.log 2>&1 &
echo $! > .mcriu/pid
date +%s > .mcriu/started
echo STARTED`;
}

/** In SENT nếu đã gửi; NOFIFO nếu java còn chạy nhưng mất đường gửi lệnh; NOTRUNNING nếu đã tắt */
export function buildSendScript(dir: string, command: string, serverId = ''): string {
  const clean = command.replace(/[\r\n]+/g, ' ').trim();
  return `cd ${shQuote(dir)} || exit 2
${findPidSnippet(serverId)}
if [ -z "$P" ]; then echo NOTRUNNING
elif [ -p .mcriu/in ]; then printf '%s\\n' ${shQuote(clean)} > .mcriu/in && echo SENT
else echo NOFIFO
fi`;
}

/** Tắt bằng SIGTERM (dùng khi không gửi được lệnh "stop") */
export function buildTermScript(dir: string, serverId: string): string {
  return `cd ${shQuote(dir)} 2>/dev/null || exit 0
${findPidSnippet(serverId)}
[ -n "$P" ] && kill "$P" 2>/dev/null && echo TERMED`;
}

/** Trạng thái: RUN/STOP, %CPU (tổng tick CPU), RAM (KB), số giây đã chạy, số CPU */
export function buildStatusScript(dir: string, serverId = ''): string {
  return `cd ${shQuote(dir)} 2>/dev/null || { echo STATE=NODIR; exit 0; }
${findPidSnippet(serverId)}
if [ -n "$P" ]; then
  echo STATE=RUN
  echo TICKS=$(awk '{print $14+$15}' /proc/$P/stat 2>/dev/null)
  echo RSSKB=$(awk '/VmRSS/ {print $2}' /proc/$P/status 2>/dev/null)
  S=$(cat .mcriu/started 2>/dev/null); [ -n "$S" ] && echo UP=$(( $(date +%s) - S ))
  [ -p .mcriu/in ] || echo NOFIFO=1
else
  echo STATE=STOP
fi
echo NCPU=$(nproc 2>/dev/null || echo 1)
echo HZ=$(getconf CLK_TCK 2>/dev/null || echo 100)`;
}

export interface RemoteStatus {
  state: 'RUN' | 'STOP' | 'NODIR';
  ticks: number | null;
  rssKb: number | null;
  uptimeSec: number | null;
  ncpu: number;
  hz: number;
}

export function parseStatusOutput(out: string): RemoteStatus {
  const kv: Record<string, string> = {};
  for (const line of out.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : null);
  const state = kv.STATE === 'RUN' ? 'RUN' : kv.STATE === 'NODIR' ? 'NODIR' : 'STOP';
  return {
    state,
    ticks: num(kv.TICKS),
    rssKb: num(kv.RSSKB),
    uptimeSec: num(kv.UP),
    ncpu: num(kv.NCPU) || 1,
    hz: num(kv.HZ) || 100,
  };
}

/** Dọn tiến trình giữ FIFO sau khi java đã tắt. Java còn sống thì KHÔNG dọn gì. */
export function buildCleanupScript(dir: string, serverId = ''): string {
  return `cd ${shQuote(dir)} 2>/dev/null || exit 0
${findPidSnippet(serverId)}
if [ -n "$P" ]; then echo ALIVE; exit 0; fi
[ -f .mcriu/holder ] && kill "$(cat .mcriu/holder)" 2>/dev/null
rm -f .mcriu/holder .mcriu/pid .mcriu/in
echo CLEANED`;
}

export function buildKillScript(dir: string, serverId = ''): string {
  return `cd ${shQuote(dir)} 2>/dev/null || exit 0
${findPidSnippet(serverId)}
[ -n "$P" ] && kill -9 "$P" 2>/dev/null
[ -f .mcriu/holder ] && kill "$(cat .mcriu/holder)" 2>/dev/null
rm -f .mcriu/holder .mcriu/pid .mcriu/in
echo KILLED`;
}

/** Tìm file jar để chạy trong thư mục server có sẵn */
export async function detectJarOnVps(conn: SshConnection, dir: string): Promise<string | null> {
  const res = await conn.exec(`cd ${shQuote(dir)} 2>/dev/null && ls -1 *.jar 2>/dev/null`);
  const jars = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (jars.length === 0) return null;
  const prefer = ['server.jar', 'fabric-server-launch.jar'];
  for (const p of prefer) if (jars.includes(p)) return p;
  const named = jars.find((j) => /^(paper|purpur|spigot|fabric|minecraft_server)/i.test(j) && !/installer/i.test(j));
  return named || jars.find((j) => !/installer/i.test(j)) || null;
}
