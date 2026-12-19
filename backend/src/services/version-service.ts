import { fetchJson, type HashCheck } from '../utils/http.js';

export type ServerType = 'vanilla' | 'paper' | 'purpur' | 'fabric' | 'forge' | 'neoforge';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const CACHE_TTL_MS = 10 * 60 * 1000;

async function cached<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.data as T;
  }
  const data = await fetcher();
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  return data;
}

interface MojangManifest {
  versions: Array<{ id: string; type: string; url: string }>;
}

interface MojangVersionMeta {
  id: string;
  javaVersion?: {
    component?: string;
    majorVersion?: number;
  };
  downloads?: {
    server?: {
      sha1: string;
      size: number;
      url: string;
    };
  };
}

export async function getMojangManifest(): Promise<MojangManifest> {
  return cached('mojang:manifest', () =>
    fetchJson<MojangManifest>('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')
  );
}

export async function getMojangVersionMeta(mcVersion: string): Promise<MojangVersionMeta | null> {
  return cached(`mojang:meta:${mcVersion}`, async () => {
    const manifest = await getMojangManifest();
    const entry = manifest.versions.find((v) => v.id === mcVersion);
    if (!entry) return null;
    return fetchJson<MojangVersionMeta>(entry.url);
  });
}

export interface ServerDownloadInfo {
  downloadUrl: string;
  fileName: string;
  loaderVersion?: string;
  hashCheck?: HashCheck;
  isInstaller?: boolean;
}

function parseNeoForgeMcVersion(neoVer: string): string | null {
  const clean = neoVer.split('-')[0];
  const parts = clean.split('.');
  if (parts.length < 3) return null;
  const first = Number(parts[0]);
  if (!Number.isFinite(first)) return null;
  if (first >= 26) {
    // e.g. 26.4.1.1 -> 26.4.1, 26.4.0.34 -> 26.4
    return parts[2] === '0' ? `${parts[0]}.${parts[1]}` : `${parts[0]}.${parts[1]}.${parts[2]}`;
  }
  if (first >= 20) {
    // e.g. 21.1.119 -> 1.21.1, 21.0.167 -> 1.21
    return parts[1] === '0' ? `1.${parts[0]}` : `1.${parts[0]}.${parts[1]}`;
  }
  return null;
}

async function getForgePromos(): Promise<Record<string, string>> {
  return cached('forge:promos', async () => {
    const data = await fetchJson<{ promos: Record<string, string> }>(
      'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'
    );
    return data.promos || {};
  });
}

async function getNeoForgeVersionMap(): Promise<Map<string, string>> {
  return cached('neoforge:map', async () => {
    const data = await fetchJson<{ versions: string[] }>(
      'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge'
    );
    const map = new Map<string, string>();
    // Versions are ordered oldest -> newest, so later entries overwrite with latest build
    for (const v of data.versions || []) {
      const mc = parseNeoForgeMcVersion(v);
      if (!mc) continue;
      const existing = map.get(mc);
      // Prefer non-beta over beta if an existing stable build is present and new one is beta, otherwise take latest
      const isBeta = /-(beta|alpha)/i.test(v);
      const existingIsBeta = existing ? /-(beta|alpha)/i.test(existing) : true;
      if (!existing || !isBeta || existingIsBeta) {
        map.set(mc, v);
      }
    }
    return map;
  });
}

export async function getAvailableVersions(type: ServerType): Promise<string[]> {
  switch (type) {
    case 'vanilla':
      return cached('versions:vanilla', async () => {
        const manifest = await getMojangManifest();
        return manifest.versions.filter((v) => v.type === 'release').map((v) => v.id);
      });

    case 'paper':
      return cached('versions:paper', async () => {
        const data = await fetchJson<{ versions: Record<string, string[]> }>('https://fill.papermc.io/v3/projects/paper');
        const all = Object.values(data.versions).flat();
        return all.filter((v) => !/-(rc|pre)/i.test(v));
      });

    case 'purpur':
      return cached('versions:purpur', async () => {
        const data = await fetchJson<{ versions: string[] }>('https://api.purpurmc.org/v2/purpur');
        return [...data.versions].reverse();
      });

    case 'fabric':
      return cached('versions:fabric', async () => {
        const games = await fetchJson<Array<{ version: string; stable: boolean }>>(
          'https://meta.fabricmc.net/v2/versions/game'
        );
        return games.filter((g) => g.stable).map((g) => g.version);
      });

    case 'forge':
      return cached('versions:forge', async () => {
        const promos = await getForgePromos();
        const set = new Set<string>();
        for (const key of Object.keys(promos)) {
          const mc = key.replace(/-(latest|recommended)$/, '');
          if (mc && mc !== key) set.add(mc);
        }
        return Array.from(set).reverse();
      });

    case 'neoforge':
      return cached('versions:neoforge', async () => {
        const map = await getNeoForgeVersionMap();
        return Array.from(map.keys()).reverse();
      });

    default:
      throw new Error(`Loại server không hợp lệ: ${type}`);
  }
}

export async function resolveServerDownload(type: ServerType, mcVersion: string): Promise<ServerDownloadInfo> {
  switch (type) {
    case 'vanilla': {
      const meta = await getMojangVersionMeta(mcVersion);
      const srv = meta?.downloads?.server;
      if (!srv?.url) {
        throw new Error(`Phiên bản Vanilla ${mcVersion} không có file server jar.`);
      }
      return {
        downloadUrl: srv.url,
        fileName: 'server.jar',
        hashCheck: srv.sha1 ? { algorithm: 'sha1', expected: srv.sha1 } : undefined,
      };
    }

    case 'paper': {
      const latest = await fetchJson<{
        id: number;
        downloads: {
          'server:default'?: {
            name: string;
            url: string;
            checksums?: { sha256?: string };
          };
        };
      }>(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(mcVersion)}/builds/latest`);

      const dl = latest.downloads?.['server:default'];
      if (!dl?.url) {
        throw new Error(`Không tìm thấy bản build Paper cho Minecraft ${mcVersion}.`);
      }
      return {
        downloadUrl: dl.url,
        fileName: 'server.jar',
        loaderVersion: `build-${latest.id}`,
        hashCheck: dl.checksums?.sha256
          ? { algorithm: 'sha256', expected: dl.checksums.sha256 }
          : undefined,
      };
    }

    case 'purpur': {
      const downloadUrl = `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}/latest/download`;
      return {
        downloadUrl,
        fileName: 'server.jar',
        loaderVersion: 'latest',
      };
    }

    case 'fabric': {
      const [loaders, installers] = await Promise.all([
        fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.fabricmc.net/v2/versions/loader'),
        fetchJson<Array<{ version: string; stable: boolean }>>('https://meta.fabricmc.net/v2/versions/installer'),
      ]);
      const latestLoader = loaders.find((l) => l.stable) || loaders[0];
      const latestInstaller = installers.find((i) => i.stable) || installers[0];
      if (!latestLoader || !latestInstaller) {
        throw new Error('Không lấy được phiên bản Fabric Loader/Installer mới nhất.');
      }
      const downloadUrl = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(
        mcVersion
      )}/${encodeURIComponent(latestLoader.version)}/${encodeURIComponent(latestInstaller.version)}/server/jar`;
      return {
        downloadUrl,
        fileName: 'server.jar',
        loaderVersion: `fabric-${latestLoader.version}`,
      };
    }

    case 'forge': {
      const promos = await getForgePromos();
      const forgeVer = promos[`${mcVersion}-recommended`] || promos[`${mcVersion}-latest`];
      if (!forgeVer) {
        throw new Error(`Không tìm thấy bản Forge cho Minecraft ${mcVersion}.`);
      }
      const fullVer = `${mcVersion}-${forgeVer}`;
      return {
        downloadUrl: `https://maven.minecraftforge.net/net/minecraftforge/forge/${encodeURIComponent(
          fullVer
        )}/forge-${encodeURIComponent(fullVer)}-installer.jar`,
        fileName: 'installer.jar',
        loaderVersion: `forge-${forgeVer}`,
        isInstaller: true,
      };
    }

    case 'neoforge': {
      const map = await getNeoForgeVersionMap();
      const neoVer = map.get(mcVersion);
      if (!neoVer) {
        throw new Error(`Không tìm thấy bản NeoForge cho Minecraft ${mcVersion}.`);
      }
      return {
        downloadUrl: `https://maven.neoforged.net/releases/net/neoforged/neoforge/${encodeURIComponent(
          neoVer
        )}/neoforge-${encodeURIComponent(neoVer)}-installer.jar`,
        fileName: 'installer.jar',
        loaderVersion: `neoforge-${neoVer}`,
        isInstaller: true,
      };
    }

    default:
      throw new Error(`Chưa hỗ trợ tải loại server ${type}.`);
  }
}
