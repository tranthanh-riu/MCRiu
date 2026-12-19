import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerType } from './version-service.js';

export type RamMode = 'balanced' | 'performance' | 'eco' | 'custom';

export interface JavaProbeResult {
  ok: boolean;
  output: string;
}

export type JavaProbeRunner = (javaBin: string, args: string[]) => Promise<JavaProbeResult>;

const UNSUPPORTED_RE = /Ignoring option|obsolete|Unrecognized VM option|Improperly specified VM option|Could not create the Java Virtual Machine/i;

// Cache per normalized javaBin -> Map<flag, boolean>
const probeCache = new Map<string, Map<string, boolean>>();

export function clearJvmProbeCache(): void {
  probeCache.clear();
}

export const defaultJavaProbeRunner: JavaProbeRunner = (javaBin, args) =>
  new Promise((resolve) => {
    execFile(javaBin, [...args, '-version'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`;
      resolve({ ok: !err, output });
    });
  });

export function getAikarFlags(maxRamMb: number): string[] {
  const isLarge = maxRamMb > 12288;
  return [
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    `-XX:G1NewSizePercent=${isLarge ? 40 : 30}`,
    `-XX:G1MaxNewSizePercent=${isLarge ? 50 : 40}`,
    `-XX:G1HeapRegionSize=${isLarge ? '16M' : '8M'}`,
    `-XX:G1ReservePercent=${isLarge ? 15 : 20}`,
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${isLarge ? 20 : 15}`,
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
    '-Daikars.new.flags=true',
  ];
}

export function getEcoFlags(): string[] {
  return ['-XX:+UseG1GC', '-XX:G1PeriodicGCInterval=15000'];
}

export async function filterSupportedFlags(
  javaBin: string,
  candidateFlags: string[],
  runner: JavaProbeRunner = defaultJavaProbeRunner
): Promise<{ supported: string[]; dropped: string[] }> {
  if (candidateFlags.length === 0) return { supported: [], dropped: [] };

  const cacheKey = path.resolve(javaBin).toLowerCase();
  let flagCache = probeCache.get(cacheKey);
  if (!flagCache) {
    flagCache = new Map<string, boolean>();
    probeCache.set(cacheKey, flagCache);
  }

  // Separate -D system properties (always supported) from -XX JVM flags
  const xxFlags = candidateFlags.filter((f) => f.startsWith('-XX:'));
  const unknownXx = xxFlags.filter((f) => !flagCache!.has(f));

  if (unknownXx.length > 0) {
    // Fast path: probe all candidate -XX flags together in a single java -version call
    const combined = await runner(javaBin, xxFlags);
    if (combined.ok && !UNSUPPORTED_RE.test(combined.output)) {
      for (const f of xxFlags) flagCache.set(f, true);
    } else {
      // Slow path: test each unknown -XX flag individually so we keep every valid flag
      const hasUnlock = xxFlags.includes('-XX:+UnlockExperimentalVMOptions');
      if (hasUnlock && !flagCache.has('-XX:+UnlockExperimentalVMOptions')) {
        const res = await runner(javaBin, ['-XX:+UnlockExperimentalVMOptions']);
        flagCache.set('-XX:+UnlockExperimentalVMOptions', res.ok && !UNSUPPORTED_RE.test(res.output));
      }
      const unlockPrefix = flagCache.get('-XX:+UnlockExperimentalVMOptions')
        ? ['-XX:+UnlockExperimentalVMOptions']
        : [];

      for (const flag of unknownXx) {
        if (flag === '-XX:+UnlockExperimentalVMOptions') continue;
        const testArgs = flag === '-XX:+UseG1GC' ? [flag] : [...unlockPrefix, '-XX:+UseG1GC', flag];
        const res = await runner(javaBin, testArgs);
        flagCache.set(flag, res.ok && !UNSUPPORTED_RE.test(res.output));
      }
    }
  }

  const supported: string[] = [];
  const dropped: string[] = [];
  for (const f of candidateFlags) {
    if (!f.startsWith('-XX:')) {
      supported.push(f);
    } else if (flagCache.get(f) !== false) {
      supported.push(f);
    } else {
      dropped.push(f);
    }
  }
  return { supported, dropped };
}

export interface BuildJvmArgsInput {
  ramMode?: RamMode | null;
  minRamMb: number;
  maxRamMb: number;
  customJvmArgs?: string;
  javaBin: string;
  probeRunner?: JavaProbeRunner;
}

export interface BuildJvmArgsResult {
  xmsMb: number;
  xmxMb: number;
  jvmFlags: string[];
  droppedFlags: string[];
}

const CUSTOM_GC_RE = /^-XX:\+Use[A-Za-z0-9]+GC$/i;
const AIKAR_SIGNATURE_RE =
  /(?:-Dusing\.aikars\.flags|-Daikars\.new\.flags|-XX:G1NewSizePercent=|-XX:G1MaxNewSizePercent=|-XX:G1MixedGCCountTarget=|-XX:G1MixedGCLiveThresholdPercent=)/i;

/**
 * Extracts a canonical flag name for deduplication so generated flags never duplicate/override user-specified flags.
 * Examples:
 *   "-XX:MaxGCPauseMillis=200" -> "xx:maxgcpausemillis"
 *   "-XX:+DisableExplicitGC" / "-XX:-DisableExplicitGC" -> "xx:disableexplicitgc"
 *   "-Dusing.aikars.flags=..." -> "d:using.aikars.flags"
 */
export function extractJvmFlagKey(flag: string): string {
  const trimmed = flag.trim();
  if (trimmed.startsWith('-XX:')) {
    const body = trimmed.slice(4);
    const eq = body.indexOf('=');
    if (eq !== -1) return `xx:${body.slice(0, eq).toLowerCase()}`;
    return `xx:${body.replace(/^[+-]/, '').toLowerCase()}`;
  }
  if (trimmed.startsWith('-D')) {
    const body = trimmed.slice(2);
    const eq = body.indexOf('=');
    return `d:${(eq !== -1 ? body.slice(0, eq) : body).toLowerCase()}`;
  }
  return trimmed.toLowerCase();
}

export function hasCustomGcFlag(args: string[] | string): boolean {
  const list = Array.isArray(args) ? args : args.trim().split(/\s+/).filter(Boolean);
  return list.some((token) => CUSTOM_GC_RE.test(token));
}

export function hasCustomGcOrAikarFlags(jvmArgs: string): boolean {
  if (!jvmArgs?.trim()) return false;
  return hasCustomGcFlag(jvmArgs) || AIKAR_SIGNATURE_RE.test(jvmArgs);
}

export async function buildJvmLaunchArgs(input: BuildJvmArgsInput): Promise<BuildJvmArgsResult> {
  const mode: RamMode = input.ramMode || 'balanced';
  const xmxMb = Math.max(256, Math.round(input.maxRamMb));
  const extraUserArgs = input.customJvmArgs ? input.customJvmArgs.trim().split(/\s+/).filter(Boolean) : [];
  const userFlagKeys = new Set(extraUserArgs.map(extractJvmFlagKey));

  if (mode === 'custom') {
    const xmsMb = Math.min(xmxMb, Math.max(256, Math.round(input.minRamMb)));
    return {
      xmsMb,
      xmxMb,
      jvmFlags: [
        `-Xms${xmsMb}M`,
        `-Xmx${xmxMb}M`,
        '-Dfile.encoding=UTF-8',
        '-Dstdout.encoding=UTF-8',
        '-Dstderr.encoding=UTF-8',
        ...extraUserArgs,
      ],
      droppedFlags: [],
    };
  }

  let rawXmsMb: number;
  let candidateFlags: string[];

  if (mode === 'performance') {
    rawXmsMb = xmxMb;
    candidateFlags = [...getAikarFlags(xmxMb), '-XX:+AlwaysPreTouch'];
  } else if (mode === 'eco') {
    rawXmsMb = Math.min(512, xmxMb);
    candidateFlags = getEcoFlags();
  } else {
    // balanced (default): Xms = 50% Xmx, never exceeding Xmx
    rawXmsMb = Math.max(512, Math.round(xmxMb * 0.5));
    candidateFlags = getAikarFlags(xmxMb);
  }

  // Always enforce Xms <= Xmx in every mode
  const xmsMb = Math.min(xmxMb, Math.max(256, rawXmsMb));

  // If user already chose a GC in customJvmArgs (G1/ZGC/Shenandoah/Parallel/Serial), do NOT add any GC/Aikar flags
  if (hasCustomGcFlag(extraUserArgs)) {
    candidateFlags = [];
  } else {
    // Never add a generated flag that the user already wrote (compared by canonical flag name)
    candidateFlags = candidateFlags.filter((f) => !userFlagKeys.has(extractJvmFlagKey(f)));
  }

  const { supported, dropped } = await filterSupportedFlags(input.javaBin, candidateFlags, input.probeRunner);

  return {
    xmsMb,
    xmxMb,
    jvmFlags: [
      `-Xms${xmsMb}M`,
      `-Xmx${xmxMb}M`,
      '-Dfile.encoding=UTF-8',
      '-Dstdout.encoding=UTF-8',
      '-Dstderr.encoding=UTF-8',
      ...supported,
      ...extraUserArgs,
    ],
    droppedFlags: dropped,
  };
}

const BEGIN_MARKER = '# --- MC PANEL MANAGED JVM ARGS (BEGIN) ---';
const END_MARKER = '# --- MC PANEL MANAGED JVM ARGS (END) ---';

/**
 * Updates Forge/NeoForge user_jvm_args.txt while preserving any lines the user manually added outside the managed block.
 */
export function mergeUserJvmArgsFile(existingContent: string, managedArgs: string[]): string {
  const lines = existingContent.split(/\r?\n/);
  const preserved: string[] = [];
  let insideManaged = false;
  for (const line of lines) {
    if (line.trim() === BEGIN_MARKER) {
      insideManaged = true;
      continue;
    }
    if (line.trim() === END_MARKER) {
      insideManaged = false;
      continue;
    }
    if (!insideManaged) {
      preserved.push(line);
    }
  }
  while (preserved.length > 0 && preserved[preserved.length - 1].trim() === '') {
    preserved.pop();
  }
  const block = [BEGIN_MARKER, ...managedArgs, END_MARKER];
  return preserved.length > 0 ? `${preserved.join('\n')}\n\n${block.join('\n')}\n` : `${block.join('\n')}\n`;
}

export interface RamRecommendationInput {
  totalRamMb: number;
  freeRamMb: number;
  serverType: ServerType;
  modCount?: number;
  selectedMaxRamMb: number;
  runningServersMaxRamMb?: number;
}

export interface RamRecommendation {
  recommendedMinMb: number;
  recommendedMaxMb: number;
  suggestedMb: number;
  reason: string;
  warningLevel: 'none' | 'warn' | 'danger';
  warningMessage: string | null;
}

export function getRamRecommendation(input: RamRecommendationInput): RamRecommendation {
  const modCount = input.modCount ?? 0;
  let recommendedMinMb = 2048;
  let recommendedMaxMb = 4096;
  let reason = 'Vanilla / Paper / Purpur thường cần 2–4 GB RAM.';

  if (input.serverType === 'forge' || input.serverType === 'neoforge' || modCount >= 20) {
    recommendedMinMb = 6144;
    recommendedMaxMb = 8192;
    reason =
      modCount >= 20
        ? `Server có nhiều mod (${modCount} mod), nên cấp 6–8 GB RAM.`
        : 'Server Forge / NeoForge / Modpack thường cần 6–8 GB RAM.';
  } else if (input.serverType === 'fabric') {
    recommendedMinMb = 3072;
    recommendedMaxMb = 4096;
    reason = 'Server Fabric ít mod thường chạy mượt ở 3–4 GB RAM.';
  }

  const safeCeilingMb = Math.max(1024, input.totalRamMb - 3072);
  const suggestedMb = Math.min(recommendedMinMb, safeCeilingMb);

  const totalRunningWithThis = (input.runningServersMaxRamMb ?? 0) + input.selectedMaxRamMb;
  let warningLevel: 'none' | 'warn' | 'danger' = 'none';
  let warningMessage: string | null = null;

  if (totalRunningWithThis > input.freeRamMb) {
    warningLevel = 'danger';
    warningMessage = `Tổng RAM tối đa (${(totalRunningWithThis / 1024).toFixed(1)} GB) vượt quá RAM còn trống hiện tại (${(input.freeRamMb / 1024).toFixed(1)} GB). Máy có thể bị giật hoặc tắt server đột ngột.`;
  } else if (input.selectedMaxRamMb > input.totalRamMb - 3072) {
    warningLevel = 'warn';
    warningMessage = `Nên chừa ít nhất 3 GB cho Windows và các ứng dụng khác (máy có ${(input.totalRamMb / 1024).toFixed(1)} GB tổng RAM).`;
  }

  return {
    recommendedMinMb,
    recommendedMaxMb,
    suggestedMb,
    reason,
    warningLevel,
    warningMessage,
  };
}

export function countServerMods(serverDir: string): number {
  const modsDir = path.join(serverDir, 'mods');
  if (!fs.existsSync(modsDir)) return 0;
  try {
    return fs.readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith('.jar')).length;
  } catch {
    return 0;
  }
}
