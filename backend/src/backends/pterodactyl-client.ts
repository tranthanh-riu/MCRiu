import fs from 'node:fs';
import path from 'node:path';
import { USER_AGENT } from '../utils/http.js';

export interface PteroServerItem {
  identifier: string;
  uuid: string;
  name: string;
  node: string;
  description: string;
  memoryLimitMb: number;
  host: string;
  port: number;
  isSuspended: boolean;
  isInstalling: boolean;
}

export interface PteroResources {
  currentState: 'running' | 'starting' | 'stopping' | 'offline';
  memoryBytes: number;
  cpuAbsolute: number;
  uptimeMs: number;
}

export interface PteroFileItem {
  name: string;
  isFile: boolean;
  size: number;
  modifiedAt: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export class PterodactylClient {
  readonly baseUrl: string;

  constructor(
    panelUrl: string,
    private readonly apiKey: string
  ) {
    this.baseUrl = panelUrl.trim().replace(/\/+$/, '');
  }

  /**
   * Executes a Pterodactyl Client API request with automatic 429 rate-limit backoff retry.
   */
  private async request(
    apiPath: string,
    options: RequestInit = {},
    maxRetries = 4
  ): Promise<Response> {
    const url = `${this.baseUrl}${apiPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...(options.headers as Record<string, string>),
    };

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await fetch(url, { ...options, headers });

      if (res.status === 429 && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(8000, 600 * Math.pow(2, attempt));
        await sleep(delayMs);
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        let detail = res.statusText;
        try {
          const parsed = JSON.parse(text) as { errors?: Array<{ detail?: string }> };
          if (parsed.errors?.[0]?.detail) detail = parsed.errors[0].detail;
        } catch {
          if (text) detail = text.slice(0, 200);
        }
        if (res.status === 401 || res.status === 403) {
          throw new Error(`API key không hợp lệ hoặc không đủ quyền (${res.status}): ${detail}`);
        }
        throw new Error(`Lỗi Pterodactyl API (${res.status}): ${detail}`);
      }

      return res;
    }

    throw new Error('Pterodactyl API bị giới hạn tốc độ (429 Too Many Requests). Vui lòng thử lại sau ít giây.');
  }

  async listServers(): Promise<PteroServerItem[]> {
    const res = await this.request('/api/client');
    const json = (await res.json()) as {
      data?: Array<{
        attributes: {
          identifier: string;
          uuid: string;
          name: string;
          node: string;
          description: string;
          is_suspended?: boolean;
          is_installing?: boolean;
          limits?: { memory?: number };
          relationships?: {
            allocations?: {
              data?: Array<{
                attributes: { ip: string; ip_alias?: string | null; port: number; is_default?: boolean };
              }>;
            };
          };
        };
      }>;
    };

    return (json.data || []).map((item) => {
      const a = item.attributes;
      const allocs = a.relationships?.allocations?.data || [];
      const defAlloc = allocs.find((x) => x.attributes.is_default) || allocs[0];
      return {
        identifier: a.identifier,
        uuid: a.uuid,
        name: a.name,
        node: a.node || '',
        description: a.description || '',
        memoryLimitMb: a.limits?.memory || 0,
        host: defAlloc?.attributes.ip_alias || defAlloc?.attributes.ip || new URL(this.baseUrl).hostname,
        port: defAlloc?.attributes.port || 25565,
        isSuspended: Boolean(a.is_suspended),
        isInstalling: Boolean(a.is_installing),
      };
    });
  }

  async getResources(serverId: string): Promise<PteroResources> {
    const res = await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/resources`);
    const json = (await res.json()) as {
      attributes: {
        current_state: 'running' | 'starting' | 'stopping' | 'offline';
        resources: { memory_bytes: number; cpu_absolute: number; uptime?: number };
      };
    };
    return {
      currentState: json.attributes.current_state,
      memoryBytes: json.attributes.resources.memory_bytes || 0,
      cpuAbsolute: json.attributes.resources.cpu_absolute || 0,
      uptimeMs: json.attributes.resources.uptime || 0,
    };
  }

  async sendPower(serverId: string, signal: 'start' | 'stop' | 'restart' | 'kill'): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/power`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signal }),
    });
  }

  async sendCommandHttp(serverId: string, command: string): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command }),
    });
  }

  async getWebsocketAuth(serverId: string): Promise<{ token: string; socket: string }> {
    const res = await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/websocket`);
    const json = (await res.json()) as { data: { token: string; socket: string } };
    return json.data;
  }

  async listFiles(serverId: string, directory: string): Promise<PteroFileItem[]> {
    const res = await this.request(
      `/api/client/servers/${encodeURIComponent(serverId)}/files/list?directory=${encodeURIComponent(directory)}`
    );
    const json = (await res.json()) as {
      data?: Array<{
        attributes: {
          name: string;
          is_file: boolean;
          size: number;
          modified_at: string;
        };
      }>;
    };
    return (json.data || []).map((item) => ({
      name: item.attributes.name,
      isFile: item.attributes.is_file,
      size: item.attributes.size || 0,
      modifiedAt: item.attributes.modified_at || new Date().toISOString(),
    }));
  }

  async getFileContents(serverId: string, filePath: string): Promise<string> {
    const res = await this.request(
      `/api/client/servers/${encodeURIComponent(serverId)}/files/contents?file=${encodeURIComponent(filePath)}`,
      { headers: { Accept: 'text/plain, application/json' } }
    );
    return res.text();
  }

  async writeFile(serverId: string, filePath: string, content: Buffer | string): Promise<void> {
    const body = Buffer.isBuffer(content) ? new Uint8Array(content) : content;
    await this.request(
      `/api/client/servers/${encodeURIComponent(serverId)}/files/write?file=${encodeURIComponent(filePath)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
      }
    );
  }

  async getUploadUrl(serverId: string): Promise<string> {
    const res = await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/upload`);
    const json = (await res.json()) as { attributes: { url: string } };
    return json.attributes.url;
  }

  async uploadFile(serverId: string, directory: string, localPath: string, targetFileName: string): Promise<void> {
    const signedUrl = await this.getUploadUrl(serverId);
    const uploadUrl = new URL(signedUrl);
    if (directory && directory !== '/') {
      uploadUrl.searchParams.set('directory', directory);
    }
    const buf = fs.readFileSync(localPath);
    const fd = new FormData();
    fd.append('files', new Blob([buf]), targetFileName);
    const res = await fetch(uploadUrl.toString(), {
      method: 'POST',
      headers: { 'User-Agent': USER_AGENT },
      body: fd,
    });
    if (!res.ok) {
      throw new Error(`Upload file lên Pterodactyl thất bại (${res.status}).`);
    }
  }

  async getDownloadUrl(serverId: string, filePath: string): Promise<string> {
    const res = await this.request(
      `/api/client/servers/${encodeURIComponent(serverId)}/files/download?file=${encodeURIComponent(filePath)}`
    );
    const json = (await res.json()) as { attributes: { url: string } };
    return json.attributes.url;
  }

  async deleteFiles(serverId: string, root: string, files: string[]): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, files }),
    });
  }

  async renameFile(serverId: string, root: string, from: string, to: string): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/rename`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, files: [{ from, to }] }),
    });
  }

  async createFolder(serverId: string, root: string, name: string): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/create-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, name }),
    });
  }

  async compressFiles(serverId: string, root: string, files: string[]): Promise<string> {
    const res = await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/compress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, files }),
    });
    const json = (await res.json()) as { attributes?: { name?: string } };
    return json.attributes?.name || '';
  }

  async decompressFile(serverId: string, root: string, file: string): Promise<void> {
    await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/files/decompress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, file }),
    });
  }

  async createPanelBackup(serverId: string, name?: string): Promise<{ uuid: string; name: string }> {
    const res = await this.request(`/api/client/servers/${encodeURIComponent(serverId)}/backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || `MCRiu-${Date.now()}` }),
    });
    const json = (await res.json()) as { attributes: { uuid: string; name: string } };
    return { uuid: json.attributes.uuid, name: json.attributes.name };
  }

  async getPanelBackupDownloadUrl(serverId: string, backupUuid: string): Promise<string> {
    const res = await this.request(
      `/api/client/servers/${encodeURIComponent(serverId)}/backups/${encodeURIComponent(backupUuid)}/download`
    );
    const json = (await res.json()) as { attributes: { url: string } };
    return json.attributes.url;
  }
}
