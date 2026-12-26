import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface IpcEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
  requiredJava?: number;
}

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
  /**
   * Trả nguyên kết quả {ok, data, error, code, requiredJava}, KHÔNG ném lỗi.
   * Lỗi ném qua contextBridge bị Electron bỏ hết thuộc tính riêng (code, requiredJava),
   * nên giao diện phải dùng hàm này để biết mã lỗi (EULA_REQUIRED, JAVA_MISSING...).
   */
  invokeRaw: <T = unknown>(channel: string, ...args: unknown[]) => Promise<IpcEnvelope<T>>;
  onServerEvent: (cb: (payload: { serverId: string; event: unknown }) => void) => () => void;
  onImportProgress: (cb: (payload: { percent: number; message: string }) => void) => () => void;
  onSshProgress: (cb: (message: string) => void) => () => void;
  onFileUploadProgress: (
    cb: (payload: { serverId: string; percent: number; currentFile: string; copiedFiles: number; totalFiles: number }) => void
  ) => () => void;
  onUpdateState: (cb: (state: UpdateState) => void) => () => void;
  getPathForFile: (file: File) => string;
}

const api: McApiBridge = {
  invoke: async <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
    const res = (await ipcRenderer.invoke(channel, ...args)) as {
      ok: boolean;
      data?: T;
      error?: string;
      code?: string;
      requiredJava?: number;
    };
    if (!res || !res.ok) {
      const err = new Error(res?.error || 'Lỗi không xác định từ backend.') as Error & {
        code?: string;
        requiredJava?: number;
      };
      err.code = res?.code;
      err.requiredJava = res?.requiredJava;
      throw err;
    }
    return res.data as T;
  },

  invokeRaw: async <T = unknown>(channel: string, ...args: unknown[]): Promise<IpcEnvelope<T>> => {
    const res = (await ipcRenderer.invoke(channel, ...args)) as IpcEnvelope<T> | undefined;
    if (!res) return { ok: false, error: 'Lỗi không xác định từ backend.' };
    // Chỉ chép các trường dữ liệu thuần để đi qua contextBridge an toàn
    return { ok: res.ok, data: res.data, error: res.error, code: res.code, requiredJava: res.requiredJava };
  },

  onServerEvent: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { serverId: string; event: unknown }) => {
      cb(payload);
    };
    ipcRenderer.on('server:event', listener);
    return () => {
      ipcRenderer.removeListener('server:event', listener);
    };
  },

  onSshProgress: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => {
      cb(String(message));
    };
    ipcRenderer.on('remote:sshProgress', listener);
    return () => {
      ipcRenderer.removeListener('remote:sshProgress', listener);
    };
  },
  onImportProgress: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { percent: number; message: string }) => {
      cb(payload);
    };
    ipcRenderer.on('import:progress', listener);
    return () => {
      ipcRenderer.removeListener('import:progress', listener);
    };
  },

  onFileUploadProgress: (cb) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { serverId: string; percent: number; currentFile: string; copiedFiles: number; totalFiles: number }
    ) => {
      cb(payload);
    };
    ipcRenderer.on('files:uploadProgress', listener);
    return () => {
      ipcRenderer.removeListener('files:uploadProgress', listener);
    };
  },

  onUpdateState: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: UpdateState) => {
      cb(payload);
    };
    ipcRenderer.on('app:update:state', listener);
    return () => {
      ipcRenderer.removeListener('app:update:state', listener);
    };
  },

  getPathForFile: (file: File): string => {
    return webUtils.getPathForFile(file);
  },
};

contextBridge.exposeInMainWorld('mcApi', api);
