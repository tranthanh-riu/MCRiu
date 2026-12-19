import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderInput,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Package,
  X,
} from 'lucide-react';
import { ipc, onImportProgress } from '../api/client';
import type { JavaInstallation, ServerSummary, ServerType } from '../types';
import { useI18n } from '../i18n';

interface ScannedServerInfo {
  sourcePath: string;
  isZip: boolean;
  name: string;
  type: ServerType;
  mcVersion: string;
  jarFile: string;
  candidateJars: string[];
  minRamMb: number;
  maxRamMb: number;
  jvmArgs: string;
  port: number;
  portConflictWith: string | null;
  suggestedFreePort: number;
  levelName: string;
  maxPlayers: number;
  eulaAccepted: boolean;
  pluginsCount: number;
  modsCount: number;
  worlds: string[];
  javaCheck: { requiredMajor: number; match: JavaInstallation | null; usedNewerFallback: boolean } | null;
}

interface ImportServerModalProps {
  initialPath?: string | null;
  onImported: (server: ServerSummary) => void;
  onClose: () => void;
}

export function ImportServerModal({ initialPath, onImported, onClose }: ImportServerModalProps) {
  const { t, tr } = useI18n();
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScannedServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable fields
  const [name, setName] = useState('');
  const [type, setType] = useState<ServerType>('paper');
  const [mcVersion, setMcVersion] = useState('');
  const [jarFile, setJarFile] = useState('');
  const [minRamMb, setMinRamMb] = useState(1024);
  const [maxRamMb, setMaxRamMb] = useState(2048);
  const [jvmArgs, setJvmArgs] = useState('');
  const [port, setPort] = useState(25565);
  const [javaPath, setJavaPath] = useState('');
  const [mode, setMode] = useState<'in-place' | 'copy'>('in-place');
  const [javaList, setJavaList] = useState<JavaInstallation[]>([]);

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{ percent: number; message: string } | null>(null);

  useEffect(() => {
    ipc<{ installations: JavaInstallation[] }>('java:list')
      .then((res) => setJavaList(res.installations))
      .catch(() => {});

    const unsub = onImportProgress((p) => setProgress(p));
    return unsub;
  }, []);

  const runScan = async (osPath: string) => {
    setScanning(true);
    setError(null);
    try {
      const info = await ipc<ScannedServerInfo>('import:scan', osPath);
      setScanned(info);
      setName(info.name);
      setType(info.type);
      setMcVersion(info.mcVersion);
      setJarFile(info.jarFile);
      setMinRamMb(info.minRamMb);
      setMaxRamMb(info.maxRamMb);
      setJvmArgs(info.jvmArgs);
      setPort(info.port);
      setMode(info.isZip ? 'copy' : 'in-place');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setScanned(null);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (initialPath) {
      runScan(initialPath);
    }
  }, [initialPath]);

  const handlePickDirectory = async () => {
    const res = await ipc<{ canceled: boolean; filePaths: string[] }>(
      'dialog:openDirectory',
      t('import.pickDirTitle')
    );
    if (!res.canceled && res.filePaths[0]) {
      await runScan(res.filePaths[0]);
    }
  };

  const handlePickZip = async () => {
    const res = await ipc<{ canceled: boolean; filePaths: string[] }>('dialog:openFiles', {
      title: t('import.pickZipTitle'),
      extensions: ['zip'],
      multi: false,
    });
    if (!res.canceled && res.filePaths[0]) {
      await runScan(res.filePaths[0]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scanned) return;
    setImporting(true);
    setError(null);
    setProgress({ percent: 5, message: t('import.preparing') });
    try {
      const srv = await ipc<ServerSummary>('import:execute', {
        sourcePath: scanned.sourcePath,
        mode: scanned.isZip ? 'copy' : mode,
        name,
        type,
        mcVersion,
        jarFile,
        minRamMb: Number(minRamMb),
        maxRamMb: Number(maxRamMb),
        jvmArgs,
        port: Number(port),
        javaPath: javaPath || null,
      });
      onImported(srv);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setImporting(false);
      setProgress(null);
    }
  };

  return (
    <div
      data-testid="import-server-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <FolderInput className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">{t('import.title')}</h2>
              <p className="text-xs text-slate-400">{t('import.subtitle')}</p>
            </div>
          </div>
          <button onClick={onClose} disabled={importing} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-sm text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!scanned ? (
          <div className="mt-6 space-y-4">
            {scanning ? (
              <div className="flex flex-col items-center justify-center py-12 text-slate-300">
                <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
                <p className="mt-3 text-sm">{t('import.scanning')}</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  data-testid="import-pick-folder-btn"
                  onClick={handlePickDirectory}
                  className="flex flex-col items-center justify-center rounded-2xl border border-slate-700 bg-slate-950/60 p-6 text-center transition hover:border-sky-500 hover:bg-sky-500/5"
                >
                  <FolderOpen className="h-9 w-9 text-sky-400" />
                  <span className="mt-3 text-sm font-semibold text-white">{t('import.pickFolder')}</span>
                  <span className="mt-1 text-xs text-slate-400">{t('import.pickFolderDesc')}</span>
                </button>
                <button
                  type="button"
                  onClick={handlePickZip}
                  className="flex flex-col items-center justify-center rounded-2xl border border-slate-700 bg-slate-950/60 p-6 text-center transition hover:border-emerald-500 hover:bg-emerald-500/5"
                >
                  <Archive className="h-9 w-9 text-emerald-400" />
                  <span className="mt-3 text-sm font-semibold text-white">{t('import.pickZip')}</span>
                  <span className="mt-1 text-xs text-slate-400">{t('import.pickZipDesc')}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {/* Scanned summary badges */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-slate-300" title={scanned.sourcePath}>
                  {scanned.sourcePath}
                </span>
                <button
                  type="button"
                  onClick={() => setScanned(null)}
                  className="shrink-0 text-sky-400 hover:underline"
                >
                  {t('import.reselect')}
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-slate-200">
                  <Package className="h-3.5 w-3.5 text-emerald-400" />
                  {scanned.pluginsCount} plugin • {scanned.modsCount} mod
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-slate-200">
                  <Globe className="h-3.5 w-3.5 text-sky-400" />
                  {scanned.worlds.length > 0 ? `World: ${scanned.worlds.join(', ')}` : t('import.noWorlds')}
                </span>
                {scanned.eulaAccepted && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" /> {t('import.eulaOk')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('server.displayName')}</label>
                <input
                  data-testid="import-detected-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.type')}</label>
                <select
                  data-testid="import-detected-type"
                  value={type}
                  onChange={(e) => setType(e.target.value as ServerType)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="paper">Paper</option>
                  <option value="purpur">Purpur</option>
                  <option value="vanilla">Vanilla</option>
                  <option value="fabric">Fabric</option>
                  <option value="forge">Forge</option>
                  <option value="neoforge">NeoForge</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.mcVersion')}</label>
                <input
                  data-testid="import-detected-version"
                  type="text"
                  required
                  value={mcVersion}
                  onChange={(e) => setMcVersion(e.target.value)}
                  placeholder={t('import.mcPlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('import.jarFile')}</label>
                {scanned.candidateJars.length > 1 ? (
                  <select
                    value={jarFile}
                    onChange={(e) => setJarFile(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    {scanned.candidateJars.map((j) => (
                      <option key={j} value={j}>
                        {j}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={jarFile}
                    onChange={(e) => setJarFile(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                  />
                )}
              </div>
            </div>

            {/* Port + conflict warning */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.port')}</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  required
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.minRam')}</label>
                <input
                  type="number"
                  min={256}
                  step={256}
                  value={minRamMb}
                  onChange={(e) => setMinRamMb(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.maxRam')}</label>
                <input
                  type="number"
                  min={512}
                  step={256}
                  value={maxRamMb}
                  onChange={(e) => setMaxRamMb(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>

            {scanned.portConflictWith && port === scanned.port && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                <span>
                  {tr('import.portConflict', { port: <strong>{port}</strong>, name: scanned.portConflictWith })}
                </span>
                <button
                  type="button"
                  onClick={() => setPort(scanned.suggestedFreePort)}
                  className="shrink-0 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                >
                  {t('import.usePort', { port: scanned.suggestedFreePort })}
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('import.javaLabel')}</label>
                <select
                  value={javaPath}
                  onChange={(e) => setJavaPath(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="">
                    {t('import.javaAuto', {
                      detail: scanned.javaCheck?.match
                        ? `(Java ${scanned.javaCheck.match.majorVersion})`
                        : t('import.javaAutoDownload'),
                    })}
                  </option>
                  {javaList.map((j) => (
                    <option key={j.path} value={j.path}>
                      Java {j.majorVersion} ({j.rawVersion})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('import.jvmLabel')}</label>
                <input
                  type="text"
                  value={jvmArgs}
                  onChange={(e) => setJvmArgs(e.target.value)}
                  placeholder={t('server.jvmArgsPlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
              </div>
            </div>

            {/* Storage mode */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-300">{t('import.storageMode')}</label>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={scanned.isZip}
                  onClick={() => setMode('in-place')}
                  className={`rounded-xl border p-3 text-left transition ${
                    mode === 'in-place' && !scanned.isZip
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-slate-800 bg-slate-950/60 opacity-60'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <HardDrive className="h-4 w-4 text-emerald-400" /> {t('import.inPlaceTitle')}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">{t('import.inPlaceDesc')}</p>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('copy')}
                  className={`rounded-xl border p-3 text-left transition ${
                    mode === 'copy' || scanned.isZip
                      ? 'border-sky-500 bg-sky-500/10'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <FolderInput className="h-4 w-4 text-sky-400" /> {t('import.copyTitle')}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">{t('import.copyDesc')}</p>
                </button>
              </div>
            </div>

            {importing && progress && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3">
                <div className="flex justify-between text-xs text-sky-200">
                  <span>{progress.message}</span>
                  <span>{progress.percent}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className="h-full bg-sky-500 transition-all" style={{ width: `${progress.percent}%` }} />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
              <button
                type="button"
                onClick={onClose}
                disabled={importing}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={importing || !mcVersion.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {importing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {importing ? t('import.adding') : t('import.submit')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
