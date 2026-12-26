import type { WsEvent } from '../types';
import { en } from '../i18n/en';
import type { MessageKey } from '../i18n/vi';

export interface UpdateState {
  supported: boolean;
  currentVersion: string;
  status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  releaseNotes?: string;
  percent?: number;
  error?: string;
  checkedAt?: number;
}

export interface McApiBridge {
  invoke: <T = unknown>(channel: string, ...args: unknown[]) => Promise<T>;
  invokeRaw?: <T = unknown>(
    channel: string,
    ...args: unknown[]
  ) => Promise<{ ok: boolean; data?: T; error?: string; code?: string; requiredJava?: number }>;
  onServerEvent: (cb: (payload: { serverId: string; event: WsEvent }) => void) => () => void;
  onImportProgress: (cb: (payload: { percent: number; message: string }) => void) => () => void;
  onSshProgress: (cb: (message: string) => void) => () => void;
  onFileUploadProgress: (
    cb: (payload: { serverId: string; percent: number; currentFile: string; copiedFiles: number; totalFiles: number }) => void
  ) => () => void;
  onUpdateState?: (cb: (state: UpdateState) => void) => () => void;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    mcApi: McApiBridge;
  }
}

export class ApiError extends Error {
  code?: string;
  requiredJava?: number;

  constructor(message: string, code?: string, requiredJava?: number) {
    super(message);
    this.code = code;
    this.requiredJava = requiredJava;
  }
}

function localizeBackendError(rawMessage: string, code?: string): string {
  if (!code) return rawMessage;
  try {
    const lang = localStorage.getItem('mcriu.lang') || localStorage.getItem('mcpanel.lang') || 'vi';
    if (lang === 'en') {
      const key = `error.${code}` as MessageKey;
      if (key in en) return en[key];
    }
  } catch {
    // ignore
  }
  return rawMessage;
}

export async function ipc<T>(channel: string, ...args: unknown[]): Promise<T> {
  // Lỗi ném qua contextBridge mất thuộc tính code/requiredJava, nên lấy nguyên kết quả rồi tự tạo lỗi ở đây
  if (window.mcApi.invokeRaw) {
    let res: Awaited<ReturnType<NonNullable<McApiBridge['invokeRaw']>>>;
    try {
      res = await window.mcApi.invokeRaw<T>(channel, ...args);
    } catch (err) {
      throw new ApiError(err instanceof Error ? err.message : String(err));
    }
    if (!res.ok) {
      const msg = localizeBackendError(res.error || 'Lỗi không xác định từ backend.', res.code);
      throw new ApiError(msg, res.code, res.requiredJava);
    }
    return res.data as T;
  }
  try {
    return await window.mcApi.invoke<T>(channel, ...args);
  } catch (err) {
    const e = err as Error & { code?: string; requiredJava?: number };
    throw new ApiError(localizeBackendError(e?.message || String(err), e?.code), e?.code, e?.requiredJava);
  }
}

export function onServerEvent(cb: (payload: { serverId: string; event: WsEvent }) => void): () => void {
  return window.mcApi.onServerEvent(cb);
}

export function onSshProgress(cb: (message: string) => void): () => void {
  return window.mcApi.onSshProgress(cb);
}

export function onImportProgress(cb: (payload: { percent: number; message: string }) => void): () => void {
  return window.mcApi.onImportProgress(cb);
}

export function onFileUploadProgress(
  cb: (payload: { serverId: string; percent: number; currentFile: string; copiedFiles: number; totalFiles: number }) => void
): () => void {
  return window.mcApi.onFileUploadProgress(cb);
}

export function onUpdateState(cb: (state: UpdateState) => void): () => void {
  return window.mcApi.onUpdateState ? window.mcApi.onUpdateState(cb) : () => {};
}

export function getPathsFromFiles(files: FileList | File[]): string[] {
  const arr = Array.from(files || []);
  const paths: string[] = [];
  for (const f of arr) {
    try {
      const p = window.mcApi.getPathForFile(f);
      if (p) paths.push(p);
    } catch {
      // ignore invalid file
    }
  }
  return paths;
}
