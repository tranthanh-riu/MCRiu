import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';

interface CpuSample {
  cpuSeconds: number;
  timestampMs: number;
}

const winSamples = new Map<number, CpuSample>();

let psChild: ChildProcess | null = null;
let psBuffer = '';
let pendingQueue: Array<{
  pid: number;
  resolve: (val: { wsBytes: number; cpuSeconds: number } | null) => void;
  timer: NodeJS.Timeout;
}> = [];

function ensurePowerShellWorker(): ChildProcess | null {
  if (process.platform !== 'win32') return null;
  if (psChild && !psChild.killed && psChild.exitCode === null && psChild.stdin?.writable) {
    return psChild;
  }

  // Single persistent PowerShell loop reading 1 PID per line on stdin and replying "<pid>,<WorkingSet64>,<CPU>" or "<pid>,NONE"
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  if ($trimmed -eq 'EXIT') { break }
  if ($trimmed -match '^\\d+$') {
    $p = Get-Process -Id ([int]$trimmed) -ErrorAction SilentlyContinue
    if ($p) {
      [Console]::Out.WriteLine("$trimmed,$($p.WorkingSet64),$($p.CPU)")
    } else {
      [Console]::Out.WriteLine("$trimmed,NONE")
    }
    [Console]::Out.Flush()
  }
}
`;

  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    psBuffer += chunk;
    const lines = psBuffer.split(/\r?\n/);
    psBuffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(',');
      const respPid = Number(parts[0]);
      const idx = pendingQueue.findIndex((q) => q.pid === respPid);
      if (idx === -1) continue;
      const item = pendingQueue.splice(idx, 1)[0];
      clearTimeout(item.timer);
      if (parts[1] === 'NONE' || parts.length < 3) {
        item.resolve(null);
      } else {
        const wsBytes = Number(parts[1]);
        const cpuSeconds = Number(parts[2]);
        item.resolve(Number.isFinite(wsBytes) ? { wsBytes, cpuSeconds } : null);
      }
    }
  });

  child.on('exit', () => {
    psChild = null;
    for (const item of pendingQueue) {
      clearTimeout(item.timer);
      item.resolve(null);
    }
    pendingQueue = [];
  });

  psChild = child;
  return child;
}

export function shutdownProcessStatsWorker(): void {
  if (psChild) {
    try {
      if (psChild.stdin?.writable) {
        psChild.stdin.write('EXIT\n');
      }
      psChild.kill();
    } catch {
      // ignore
    }
    psChild = null;
  }
  for (const item of pendingQueue) {
    clearTimeout(item.timer);
    item.resolve(null);
  }
  pendingQueue = [];
}

export function clearProcessSample(pid: number): void {
  winSamples.delete(pid);
}

/**
 * Lightweight RAM/CPU stats without pidusage or wmic.
 * - Linux: reads /proc/<pid>/statm directly (zero subprocesses)
 * - Windows: uses a SINGLE persistent background PowerShell process over stdin/stdout
 */
export async function getProcessStats(pid: number): Promise<{ cpuPercent: number; memoryMb: number } | null> {
  if (process.platform === 'linux') {
    try {
      const statm = fs.readFileSync(`/proc/${pid}/statm`, 'utf8').trim().split(/\s+/);
      const rssPages = Number(statm[1] || 0);
      const memoryMb = Math.round((rssPages * 4096) / 1024 / 1024);
      return { cpuPercent: 0, memoryMb };
    } catch {
      return null;
    }
  }

  if (process.platform !== 'win32') {
    return null;
  }

  const worker = ensurePowerShellWorker();
  if (!worker || !worker.stdin?.writable) return null;

  const raw = await new Promise<{ wsBytes: number; cpuSeconds: number } | null>((resolve) => {
    const timer = setTimeout(() => {
      const idx = pendingQueue.findIndex((q) => q.pid === pid && q.resolve === resolve);
      if (idx !== -1) pendingQueue.splice(idx, 1);
      resolve(null);
    }, 2000);

    pendingQueue.push({ pid, resolve, timer });
    worker.stdin?.write(`${pid}\n`);
  });

  if (!raw) return null;

  const now = Date.now();
  let cpuPercent = 0;
  const prev = winSamples.get(pid);
  if (prev && Number.isFinite(raw.cpuSeconds)) {
    const deltaCpu = raw.cpuSeconds - prev.cpuSeconds;
    const deltaWall = (now - prev.timestampMs) / 1000;
    if (deltaWall > 0 && deltaCpu >= 0) {
      const cores = Math.max(1, os.cpus().length);
      cpuPercent = Math.min(100, Math.round(((deltaCpu / deltaWall) / cores) * 1000) / 10);
    }
  }
  if (Number.isFinite(raw.cpuSeconds)) {
    winSamples.set(pid, { cpuSeconds: raw.cpuSeconds, timestampMs: now });
  }

  return {
    cpuPercent,
    memoryMb: Math.round(raw.wsBytes / 1024 / 1024),
  };
}
