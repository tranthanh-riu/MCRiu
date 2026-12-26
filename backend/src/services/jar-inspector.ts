import fs from 'node:fs';
import path from 'node:path';
import type AdmZip from 'adm-zip';
import { getAdmZip, getToml, getYaml } from '../utils/lazy-modules.js';
import type { ServerType } from './version-service.js';

export type DetectedKind = 'plugin' | 'fabric' | 'forge' | 'neoforge' | 'unknown';

export interface JarCommand {
  name: string;
  description?: string;
  usage?: string;
  permission?: string;
}

export interface JarPermission {
  name: string;
  description?: string;
  default?: string;
}

export interface JarMetadata {
  kind: DetectedKind;
  detectedLoaders: DetectedKind[];
  id: string;
  name: string;
  version: string;
  authors: string[];
  description: string;
  apiVersion?: string;
  minecraftRange?: string;
  environment?: 'client' | 'server' | '*';
  dependencies: string[];
  softDependencies: string[];
  /**
   * Kiểu đánh dấu mã game mà mod Fabric được build theo (đọc từ accessWidener/classTweaker hoặc refmap).
   * "intermediary" = Minecraft bản cũ (đến 1.21.x, mã game còn bị làm rối); "official" = bản 26.x trở đi.
   */
  mappingNamespace?: string;
  /** Giá trị "minecraft" trong depends của fabric.mod.json (chuỗi hoặc danh sách) */
  minecraftPredicates?: string[];
  /** Mod id có sẵn nhờ file này: "provides" và các mod nhúng bên trong (META-INF/jars, Fabric jar-in-jar) */
  providedIds?: string[];
  commands: JarCommand[];
  permissions: JarPermission[];
  iconDataUrl?: string;
}

export interface CompatibilityReport {
  severity: 'ok' | 'warn' | 'error';
  messages: string[];
  wrongKind?: boolean;
  clientOnly?: boolean;
  /** Mod Fabric làm cho phiên bản Minecraft khác (server sẽ không khởi động được) */
  wrongMinecraft?: boolean;
  missingDependencies: string[];
  suggestedServerIds?: Array<{ id: string; name: string; type: ServerType }>;
}

/** Mod id mà Fabric Loader tự cung cấp (Loader 0.15+ đã kèm sẵn MixinExtras) */
const FABRIC_BUILTIN_IDS = new Set(['minecraft', 'java', 'fabricloader', 'fabric-loader', 'mixinextras']);

/** Gom id từ "provides" và các jar nhúng (jar-in-jar), đi sâu tối đa 3 tầng. */
function collectFabricProvided(zip: AdmZip, parsed: Record<string, unknown>, depth = 0, out = new Set<string>()): Set<string> {
  if (Array.isArray(parsed.provides)) for (const p of parsed.provides) out.add(String(p).toLowerCase());
  if (depth >= 3 || !Array.isArray(parsed.jars)) return out;
  for (const j of parsed.jars as Array<{ file?: unknown }>) {
    const file = j && typeof j.file === 'string' ? j.file : null;
    const entry = file ? zip.getEntry(file) : null;
    if (!entry) continue;
    try {
      const inner = new (getAdmZip())(entry.getData());
      const text = inner.getEntry('fabric.mod.json')?.getData().toString('utf8');
      if (!text) continue;
      const innerParsed = JSON.parse(text) as Record<string, unknown>;
      if (innerParsed.id) out.add(String(innerParsed.id).toLowerCase());
      collectFabricProvided(inner, innerParsed, depth + 1, out);
    } catch {
      // jar nhúng hỏng: bỏ qua
    }
  }
  return out;
}

/** Đọc kiểu đánh dấu mã game của mod Fabric: dòng đầu accessWidener/classTweaker, hoặc refmap của mixin. */
function readFabricNamespace(zip: AdmZip, parsed: Record<string, unknown>): string | undefined {
  const awPath = typeof parsed.accessWidener === 'string' ? parsed.accessWidener : typeof parsed.classTweaker === 'string' ? parsed.classTweaker : null;
  if (awPath) {
    const first = zip.getEntry(awPath)?.getData().toString('utf8').split(/\r?\n/, 1)[0] ?? '';
    // "accessWidener\tv2\tintermediary" | "classTweaker v1 official"
    const ns = first.trim().split(/\s+/)[2];
    if (ns) return ns.toLowerCase();
  }
  for (const e of zip.getEntries()) {
    if (!/refmap\.json$/i.test(e.entryName)) continue;
    try {
      const data = (JSON.parse(e.getData().toString('utf8')) as { data?: Record<string, unknown> }).data ?? {};
      if (Object.keys(data).some((k) => /intermediary/i.test(k))) return 'intermediary';
    } catch {
      // refmap hỏng: bỏ qua
    }
  }
  return undefined;
}

/** Minecraft 26.x trở đi không còn làm rối mã game: mod build cho bản cũ ("intermediary") không chạy được. */
export function isUnobfuscatedMinecraft(mcVersion: string): boolean {
  const major = Number(/^(\d+)\./.exec(mcVersion)?.[1]);
  return Number.isFinite(major) && major >= 26;
}

type Ver = [number, number, number];
function parseVer(v: string): Ver | null {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}
function cmpVer(a: Ver, b: Ver): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Kiểm 1 điều kiện kiểu Fabric (vd ">=1.21 <1.22", "~26.1", "1.21.x", "*"). null = không hiểu được. */
function matchPredicate(pred: string, server: Ver): boolean | null {
  const parts = pred.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return true;
  for (const part of parts) {
    if (part === '*' || part.toLowerCase() === 'x') continue;
    const m = /^(>=|<=|>|<|=|~|\^)?(.+)$/.exec(part);
    if (!m) return null;
    const op = m[1] ?? '';
    const raw = m[2];
    if (/[xX*]/.test(raw)) {
      if (op) return null;
      const segs = raw.split('.');
      for (let i = 0; i < segs.length && i < 3; i++) {
        if (/^[xX*]$/.test(segs[i])) break;
        const n = Number(segs[i]);
        if (!Number.isFinite(n)) return null;
        if (server[i] !== n) return false;
      }
      continue;
    }
    const v = parseVer(raw);
    if (!v) return null;
    const c = cmpVer(server, v);
    const segCount = raw.split(/[-+]/)[0].split('.').length;
    let ok: boolean;
    switch (op) {
      case '>=': ok = c >= 0; break;
      case '<=': ok = c <= 0; break;
      case '>': ok = c > 0; break;
      case '<': ok = c < 0; break;
      case '~': ok = c >= 0 && server[0] === v[0] && (segCount < 2 || server[1] === v[1]); break;
      case '^': ok = c >= 0 && server[0] === v[0]; break;
      default: ok = c === 0;
    }
    if (!ok) return false;
  }
  return true;
}

/** true/false nếu xác định được mod có hợp phiên bản Minecraft của server; null nếu không chắc. */
export function minecraftVersionMatches(predicates: string[] | undefined, mcVersion: string): boolean | null {
  if (!predicates || predicates.length === 0) return null;
  const server = parseVer(mcVersion);
  if (!server) return null;
  let unknown = false;
  for (const p of predicates) {
    const r = matchPredicate(p, server);
    if (r === true) return true;
    if (r === null) unknown = true;
  }
  return unknown ? null : false;
}

function readZipText(zip: AdmZip, entryPath: string): string | null {
  const entry = zip.getEntry(entryPath);
  if (!entry) return null;
  return entry.getData().toString('utf8');
}

function readZipIcon(zip: AdmZip, iconPath?: string): string | undefined {
  if (!iconPath) return undefined;
  const clean = iconPath.replace(/^\/+/, '');
  const entry = zip.getEntry(clean);
  if (!entry) return undefined;
  const buf = entry.getData();
  if (buf.length > 512 * 1024) return undefined;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function normalizeAuthors(val: unknown): string[] {
  if (!val) return [];
  if (typeof val === 'string') return val.split(',').map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'name' in item) return String((item as { name: unknown }).name);
        return '';
      })
      .filter(Boolean);
  }
  return [];
}

export function inspectJarFile(jarPath: string): JarMetadata {
  const fallbackName = path.basename(jarPath).replace(/\.jar(\.disabled)?$/i, '');
  const fallback: JarMetadata = {
    kind: 'unknown',
    detectedLoaders: [],
    id: fallbackName.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    name: fallbackName,
    version: 'Không rõ',
    authors: [],
    description: '',
    dependencies: [],
    softDependencies: [],
    commands: [],
    permissions: [],
  };

  if (!fs.existsSync(jarPath)) return fallback;
  try {
    if (fs.statSync(jarPath).size > 50 * 1024 * 1024) return fallback;
  } catch {
    return fallback;
  }

  let zip: AdmZip;
  try {
    zip = new (getAdmZip())(jarPath);
  } catch {
    return fallback;
  }

  const detectedLoaders: DetectedKind[] = [];

  // 1. Check Paper / Bukkit plugin.yml or paper-plugin.yml
  const paperYmlText = readZipText(zip, 'paper-plugin.yml');
  const pluginYmlText = readZipText(zip, 'plugin.yml');
  const ymlText = paperYmlText || pluginYmlText;

  // 2. Check Fabric fabric.mod.json
  const fabricJsonText = readZipText(zip, 'fabric.mod.json');

  // 3. Check NeoForge / Forge toml
  const neoTomlText = readZipText(zip, 'META-INF/neoforge.mods.toml');
  const forgeTomlText = readZipText(zip, 'META-INF/mods.toml');

  if (ymlText) detectedLoaders.push('plugin');
  if (fabricJsonText) detectedLoaders.push('fabric');
  if (neoTomlText) detectedLoaders.push('neoforge');
  if (forgeTomlText) detectedLoaders.push('forge');

  // Parse plugin.yml / paper-plugin.yml
  if (ymlText) {
    try {
      const parsed = (getYaml().load(ymlText) || {}) as Record<string, unknown>;
      const name = String(parsed.name || fallbackName);
      const id = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      const version = String(parsed.version || 'Không rõ');
      const authors = normalizeAuthors(parsed.authors || parsed.author);
      const description = parsed.description ? String(parsed.description) : '';
      const apiVersion = parsed['api-version'] ? String(parsed['api-version']) : undefined;

      const dependencies: string[] = [];
      const softDependencies: string[] = [];

      if (Array.isArray(parsed.depend)) {
        dependencies.push(...parsed.depend.map(String));
      }
      if (Array.isArray(parsed.softdepend)) {
        softDependencies.push(...parsed.softdepend.map(String));
      }
      // paper-plugin.yml dependencies.server
      if (parsed.dependencies && typeof parsed.dependencies === 'object') {
        const depsObj = parsed.dependencies as Record<string, unknown>;
        const serverDeps = (depsObj.server || depsObj) as Record<string, { required?: boolean }>;
        if (serverDeps && typeof serverDeps === 'object') {
          for (const [depName, depCfg] of Object.entries(serverDeps)) {
            if (depCfg && typeof depCfg === 'object' && depCfg.required === false) {
              softDependencies.push(depName);
            } else if (depName !== 'bootstrap') {
              dependencies.push(depName);
            }
          }
        }
      }

      const commands: JarCommand[] = [];
      if (parsed.commands && typeof parsed.commands === 'object') {
        for (const [cmdName, cmdVal] of Object.entries(parsed.commands as Record<string, unknown>)) {
          const obj = (cmdVal && typeof cmdVal === 'object' ? cmdVal : {}) as Record<string, unknown>;
          commands.push({
            name: cmdName,
            description: obj.description ? String(obj.description) : undefined,
            usage: obj.usage ? String(obj.usage) : undefined,
            permission: obj.permission ? String(obj.permission) : undefined,
          });
        }
      }

      const permissions: JarPermission[] = [];
      if (parsed.permissions && typeof parsed.permissions === 'object') {
        for (const [permName, permVal] of Object.entries(parsed.permissions as Record<string, unknown>)) {
          const obj = (permVal && typeof permVal === 'object' ? permVal : {}) as Record<string, unknown>;
          permissions.push({
            name: permName,
            description: obj.description ? String(obj.description) : undefined,
            default: obj.default !== undefined ? String(obj.default) : undefined,
          });
        }
      }

      return {
        kind: 'plugin',
        detectedLoaders,
        id,
        name,
        version,
        authors,
        description,
        apiVersion,
        dependencies: Array.from(new Set(dependencies)),
        softDependencies: Array.from(new Set(softDependencies)),
        commands,
        permissions,
      };
    } catch {
      // fall through
    }
  }

  // Parse fabric.mod.json
  if (fabricJsonText) {
    try {
      const parsed = JSON.parse(fabricJsonText) as Record<string, unknown>;
      const id = String(parsed.id || fallback.id);
      const name = String(parsed.name || id);
      const version = String(parsed.version || 'Không rõ');
      const authors = normalizeAuthors(parsed.authors);
      const description = parsed.description ? String(parsed.description) : '';
      const envRaw = parsed.environment ? String(parsed.environment).toLowerCase() : '*';
      const environment: 'client' | 'server' | '*' =
        envRaw === 'client' ? 'client' : envRaw === 'server' ? 'server' : '*';

      const dependsObj = (parsed.depends && typeof parsed.depends === 'object' ? parsed.depends : {}) as Record<
        string,
        unknown
      >;
      const minecraftRange = dependsObj.minecraft ? String(dependsObj.minecraft) : undefined;
      const mcDep = dependsObj.minecraft;
      const minecraftPredicates = Array.isArray(mcDep)
        ? mcDep.map((x) => String(x))
        : mcDep !== undefined
        ? [String(mcDep)]
        : undefined;
      const mappingNamespace = readFabricNamespace(zip, parsed);
      const providedIds = Array.from(collectFabricProvided(zip, parsed));
      const provided = new Set(providedIds);
      const dependencies = Object.keys(dependsObj).filter(
        (k) => !FABRIC_BUILTIN_IDS.has(k.toLowerCase()) && !provided.has(k.toLowerCase())
      );

      const iconPath =
        typeof parsed.icon === 'string'
          ? parsed.icon
          : parsed.icon && typeof parsed.icon === 'object'
          ? Object.values(parsed.icon as Record<string, string>)[0]
          : undefined;

      return {
        kind: 'fabric',
        detectedLoaders,
        id,
        name,
        version,
        authors,
        description,
        minecraftRange,
        environment,
        dependencies,
        softDependencies: [],
        providedIds,
        minecraftPredicates,
        mappingNamespace,
        commands: [],
        permissions: [],
        iconDataUrl: readZipIcon(zip, iconPath),
      };
    } catch {
      // fall through
    }
  }

  // Parse NeoForge / Forge mods.toml
  const tomlText = neoTomlText || forgeTomlText;
  if (tomlText) {
    try {
      const parsed = getToml().parse(tomlText) as Record<string, unknown>;
      const modsArr = Array.isArray(parsed.mods) ? (parsed.mods as Array<Record<string, unknown>>) : [];
      const firstMod = modsArr[0] || {};
      const id = String(firstMod.modId || fallback.id);
      const name = String(firstMod.displayName || id);
      let version = String(firstMod.version || 'Không rõ');
      if (version === '${file.jarVersion}') {
        const manifest = readZipText(zip, 'META-INF/MANIFEST.MF');
        const m = manifest?.match(/Implementation-Version:\s*(.+)/i);
        version = m ? m[1].trim() : 'Không rõ';
      }
      const authors = normalizeAuthors(firstMod.authors);
      const description = firstMod.description ? String(firstMod.description).trim() : '';
      const logoFile = firstMod.logoFile ? String(firstMod.logoFile) : undefined;

      let minecraftRange: string | undefined;
      const dependencies: string[] = [];
      let clientOnly = false;

      const depsMap = parsed.dependencies as Record<string, Array<Record<string, unknown>>> | undefined;
      if (depsMap && typeof depsMap === 'object') {
        const modDeps = depsMap[id] || Object.values(depsMap)[0] || [];
        if (Array.isArray(modDeps)) {
          for (const dep of modDeps) {
            const depId = String(dep.modId || '');
            if (depId === 'minecraft' && dep.versionRange) {
              minecraftRange = String(dep.versionRange);
            } else if (depId && !['minecraft', 'forge', 'neoforge', 'mixinextras'].includes(depId.toLowerCase())) {
              // NeoForge: type = required | optional | incompatible | discouraged; Forge cũ: mandatory = true/false
              const depType = dep.type ? String(dep.type).toLowerCase() : 'required';
              if (dep.mandatory !== false && depType === 'required') {
                dependencies.push(depId);
              }
            }
          }
        }
      }

      if (String(firstMod.displayTest || '').toUpperCase() === 'IGNORE_SERVER_VERSION') {
        // often client-side optional, not necessarily error
      }
      if (String(parsed.side || '').toUpperCase() === 'CLIENT') {
        clientOnly = true;
      }

      return {
        kind: neoTomlText ? 'neoforge' : 'forge',
        detectedLoaders,
        id,
        name,
        version,
        authors,
        description,
        minecraftRange,
        environment: clientOnly ? 'client' : '*',
        dependencies: Array.from(new Set(dependencies)),
        softDependencies: [],
        commands: [],
        permissions: [],
        iconDataUrl: readZipIcon(zip, logoFile),
      };
    } catch {
      // fall through
    }
  }

  return fallback;
}

export function getExpectedAddonKind(serverType: ServerType): 'plugin' | 'mod' | 'none' {
  if (serverType === 'paper' || serverType === 'purpur') return 'plugin';
  if (serverType === 'fabric' || serverType === 'forge' || serverType === 'neoforge') return 'mod';
  return 'none';
}

export function analyzeJarCompatibility(
  meta: JarMetadata,
  serverType: ServerType,
  mcVersion: string,
  installedIds: Set<string>,
  allServers: Array<{ id: string; name: string; type: ServerType }> = []
): CompatibilityReport {
  const messages: string[] = [];
  let severity: 'ok' | 'warn' | 'error' = 'ok';
  let wrongKind = false;
  let clientOnly = false;
  let wrongMinecraft = false;

  const elevate = (level: 'warn' | 'error') => {
    if (level === 'error') severity = 'error';
    else if (severity === 'ok') severity = 'warn';
  };

  if (serverType === 'vanilla') {
    elevate('error');
    messages.push('Server Vanilla không hỗ trợ cài plugin hay mod.');
  } else if (meta.kind === 'unknown') {
    elevate('warn');
    messages.push('Không đọc được metadata (plugin.yml / fabric.mod.json / mods.toml). File có thể không phải plugin/mod hợp lệ.');
  } else {
    const isPluginServer = serverType === 'paper' || serverType === 'purpur';
    const isPluginJar = meta.detectedLoaders.includes('plugin');
    const isMatchingLoader = isPluginServer
      ? isPluginJar
      : meta.detectedLoaders.includes(serverType as DetectedKind);

    if (!isMatchingLoader) {
      wrongKind = true;
      elevate('error');
      const jarLabel =
        meta.kind === 'plugin'
          ? 'Plugin (Paper/Spigot)'
          : `Mod (${meta.kind.toUpperCase()})`;
      messages.push(`Sai loại: File này là ${jarLabel}, không chạy được trên server ${serverType.toUpperCase()}.`);
    }
  }

  // Client-only check
  if (meta.environment === 'client') {
    clientOnly = true;
    elevate('error');
    messages.push('Mod này chỉ dành cho phía Client (không thể chạy trên server).');
  }

  // Basic MC version compatibility check for plugin api-version (e.g. api-version: 1.21 vs server 1.20.4)
  if (meta.apiVersion && /^\d+\.\d+/.test(meta.apiVersion) && /^\d+\.\d+/.test(mcVersion)) {
    const [apiMaj, apiMin] = meta.apiVersion.split('.').map(Number);
    const [srvMaj, srvMin] = mcVersion.split('.').map(Number);
    if (Number.isFinite(apiMaj) && Number.isFinite(srvMaj)) {
      if (apiMaj > srvMaj || (apiMaj === srvMaj && apiMin > srvMin)) {
        elevate('warn');
        messages.push(`Yêu cầu API Minecraft ${meta.apiVersion}, cao hơn phiên bản server hiện tại (${mcVersion}).`);
      }
    }
  }

  // Mod Fabric build cho Minecraft khác phiên bản server
  if (meta.detectedLoaders.includes('fabric') && serverType === 'fabric') {
    if (isUnobfuscatedMinecraft(mcVersion) && meta.mappingNamespace === 'intermediary') {
      elevate('error');
      wrongMinecraft = true;
      messages.push(
        `Mod này làm cho Minecraft bản cũ (1.21.x trở về trước), không chạy được trên Minecraft ${mcVersion} và sẽ làm server không khởi động được. Hãy tìm bản dành cho ${mcVersion} trong Kho tìm kiếm.`
      );
    } else if (minecraftVersionMatches(meta.minecraftPredicates, mcVersion) === false) {
      elevate('error');
      wrongMinecraft = true;
      messages.push(
        `Mod này chỉ hỗ trợ Minecraft ${meta.minecraftPredicates!.join(' hoặc ')}, server đang là ${mcVersion}. Hãy tìm bản đúng phiên bản trong Kho tìm kiếm.`
      );
    }
  }

  // Missing dependencies check
  const missingDependencies: string[] = [];
  for (const dep of meta.dependencies) {
    const normalized = dep.toLowerCase();
    // Ignore internal fabric-api sub-modules if fabric-api or fabric is installed
    if (normalized.startsWith('fabric-') && (installedIds.has('fabric-api') || installedIds.has('fabric'))) {
      continue;
    }
    if (!installedIds.has(normalized)) {
      missingDependencies.push(dep);
    }
  }
  if (missingDependencies.length > 0) {
    elevate('warn');
    messages.push(`Thiếu phụ thuộc (dependency): ${missingDependencies.join(', ')}.`);
  }

  // Suggest matching servers on this panel if wrongKind
  let suggestedServerIds: Array<{ id: string; name: string; type: ServerType }> | undefined;
  if (wrongKind && allServers.length > 0) {
    suggestedServerIds = allServers.filter((s) => {
      if (meta.detectedLoaders.includes('plugin')) {
        return s.type === 'paper' || s.type === 'purpur';
      }
      return meta.detectedLoaders.includes(s.type as DetectedKind);
    });
  }

  if (messages.length === 0) {
    messages.push('Tương thích tốt với server này.');
  }

  return {
    severity,
    messages,
    wrongKind,
    clientOnly,
    wrongMinecraft,
    missingDependencies,
    suggestedServerIds,
  };
}
