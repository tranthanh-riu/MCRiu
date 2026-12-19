import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Clock,
  Download,
  Flame,
  FolderUp,
  Globe,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getPathsFromFiles, ipc } from '../api/client';
import type { ServerSummary } from '../types';
import { useI18n } from '../i18n';
import { useConfirm } from './ConfirmDialog';

interface WorldInfo {
  name: string;
  active: boolean;
  sizeBytes: number;
  lastModified: string;
  hasNether: boolean;
  hasEnd: boolean;
}

interface BackupInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  worldName: string;
}

interface BackupSchedule {
  serverId: string;
  enabled: boolean;
  cronExpression: string;
  keepCount: number;
  lastRunAt: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function WorldsBackupManager({ server }: { server: ServerSummary }) {
  const { lang, t, tr } = useI18n();
  const confirm = useConfirm();
  const locale = lang === 'en' ? 'en-US' : 'vi-VN';
  const [worlds, setWorlds] = useState<WorldInfo[]>([]);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [schedule, setSchedule] = useState<BackupSchedule>({
    serverId: server.id,
    enabled: false,
    cronExpression: '0 3 * * *',
    keepCount: 5,
    lastRunAt: null,
  });

  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Drag & drop world zip
  const [isDraggingZip, setIsDraggingZip] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  // Create world modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSeed, setNewSeed] = useState('');
  const [newLevelType, setNewLevelType] = useState<'default' | 'flat' | 'amplified' | 'large_biomes'>('default');
  const [newStructures, setNewStructures] = useState(true);
  const [switchImmediately, setSwitchImmediately] = useState(true);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadAll = async () => {
    try {
      const [wRes, bRes] = await Promise.all([
        ipc<{ worlds: WorldInfo[] }>('worlds:list', server.id),
        ipc<{ backups: BackupInfo[]; schedule: BackupSchedule }>('backups:list', server.id),
      ]);
      setWorlds(wRes.worlds);
      setBackups(bRes.backups);
      setSchedule(bRes.schedule);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [server.id]);

  const handleImportWorldZipPath = async (sourcePath: string) => {
    setError(null);
    setSuccessMsg(null);
    setUploadProgress(50);
    setBusyMsg(t('worlds.checkingZip'));
    try {
      const done = await ipc<{ worldName: string }>('worlds:importPath', server.id, sourcePath);
      setSuccessMsg(t('worlds.uploadDone', { name: done.worldName }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadProgress(null);
      setBusyMsg(null);
    }
  };

  const handlePickWorldZip = async () => {
    try {
      const res = await ipc<{ canceled: boolean; filePaths: string[] }>('dialog:openFiles', {
        title: t('worlds.pickZipTitle'),
        extensions: ['zip'],
        multi: false,
      });
      if (!res.canceled && res.filePaths[0]) {
        await handleImportWorldZipPath(res.filePaths[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await ipc<{ worldName: string; restarted: boolean }>('worlds:create', server.id, {
        name: newName,
        seed: newSeed,
        levelType: newLevelType,
        generateStructures: newStructures,
        switchImmediately,
      });
      setShowCreateModal(false);
      setNewName('');
      setNewSeed('');
      setSuccessMsg(
        t('worlds.created', { name: res.worldName, restarted: res.restarted ? t('worlds.createdRestarted') : '.' })
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleActivateWorld = async (worldName: string) => {
    const ok = await confirm({ message: t('worlds.activateConfirm', { name: worldName }), danger: false });
    if (!ok) return;
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await ipc<{ activeWorld: string; restarted: boolean }>('worlds:activate', server.id, worldName);
      setSuccessMsg(
        t('worlds.activated', {
          name: res.activeWorld,
          restarted: res.restarted ? t('worlds.activatedRestarted') : '.',
        })
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteOrResetWorld = async (worldName: string, resetOnly: boolean) => {
    const msg = resetOnly ? t('worlds.resetConfirm', { name: worldName }) : t('worlds.deleteConfirm', { name: worldName });
    if (!(await confirm(msg))) return;
    setError(null);
    setSuccessMsg(null);
    try {
      await ipc('worlds:delete', server.id, worldName, resetOnly);
      setSuccessMsg(resetOnly ? t('worlds.resetDone', { name: worldName }) : t('worlds.deleteDone', { name: worldName }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteDimension = async (worldName: string, dim: 'nether' | 'end') => {
    const label = dim === 'nether' ? 'Nether' : 'The End';
    if (!(await confirm(t('worlds.deleteDimConfirm', { dim: label, name: worldName })))) return;
    setError(null);
    try {
      await ipc('worlds:deleteDimension', server.id, worldName, dim);
      setSuccessMsg(t('worlds.deleteDimDone', { dim: label, name: worldName }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateBackup = async () => {
    setError(null);
    setSuccessMsg(null);
    setBusyMsg(t('worlds.backingUp'));
    try {
      const res = await ipc<{ backup: BackupInfo }>('backups:create', server.id);
      setSuccessMsg(t('worlds.backupCreated', { name: res.backup.fileName, size: formatBytes(res.backup.sizeBytes) }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMsg(null);
    }
  };

  const handleRestoreBackup = async (fileName: string) => {
    const ok = await confirm(t('worlds.restoreConfirm', { name: fileName }));
    if (!ok) return;
    setError(null);
    setSuccessMsg(null);
    setBusyMsg(t('worlds.restoring', { name: fileName }));
    try {
      const res = await ipc<{ restored: boolean; restarted: boolean }>('backups:restore', server.id, fileName, true);
      setSuccessMsg(
        t('worlds.restored', { name: fileName, restarted: res.restarted ? t('worlds.restoredRestarted') : '' })
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMsg(null);
    }
  };

  const handleDeleteBackup = async (fileName: string) => {
    if (!(await confirm(t('worlds.deleteBackupConfirm', { name: fileName })))) return;
    try {
      await ipc('backups:delete', server.id, fileName);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await ipc<{ schedule: BackupSchedule }>('backups:schedule:save', server.id, {
        enabled: schedule.enabled,
        cronExpression: schedule.cronExpression,
        keepCount: Number(schedule.keepCount),
      });
      setSchedule(res.schedule);
      setSuccessMsg(t('worlds.scheduleSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      data-testid="worlds-dropzone"
      className="relative space-y-6"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingZip(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingZip(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingZip(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingZip(false);
          const paths = getPathsFromFiles(e.dataTransfer.files);
          if (paths[0]) handleImportWorldZipPath(paths[0]);
        }
      }}
    >
      {isDraggingZip && (
        <div
          data-testid="worlds-drop-overlay"
          onDragLeave={() => setIsDraggingZip(false)}
          className="fixed inset-0 z-40 m-4 flex flex-col items-center justify-center rounded-3xl border-4 border-dashed border-emerald-400 bg-emerald-950/80 backdrop-blur-sm pointer-events-none"
        >
          <FolderUp className="h-16 w-16 animate-bounce text-emerald-300" />
          <p className="mt-4 text-2xl font-bold text-white">{t('worlds.dropTitle')}</p>
          <p className="mt-1 text-sm text-emerald-200">{t('worlds.dropDesc')}</p>
        </div>
      )}

      {error && (
        <div
          data-testid="worlds-error"
          className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300"
        >
          <span>{error}</span>
          <button onClick={() => setError(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {busyMsg && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-sm text-sky-200">
          <div className="flex items-center justify-between">
            <span>{busyMsg}</span>
            {uploadProgress !== null && <span>{uploadProgress}%</span>}
          </div>
          {uploadProgress !== null && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${uploadProgress}%` }} />
            </div>
          )}
        </div>
      )}

      {/* ==================== WORLDS SECTION ==================== */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-white">
              <Globe className="h-5 w-5 text-emerald-400" /> {t('worlds.title')}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">{tr('worlds.subtitle', { ext: <code>.zip</code> })}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handlePickWorldZip}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-700"
            >
              <Upload className="h-3.5 w-3.5" /> {t('worlds.pickZipBtn')}
            </button>
            <button
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" /> {t('worlds.createBtn')}
            </button>
          </div>
        </div>

        <div data-testid="worlds-list" className="mt-4 space-y-2.5">
          {loading ? (
            <p className="text-xs text-slate-400">{t('worlds.loading')}</p>
          ) : worlds.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
              {tr('worlds.empty', { ext: <code>.zip</code> })}
            </p>
          ) : (
            worlds.map((w) => (
              <div
                key={w.name}
                data-testid="world-item"
                data-world-name={w.name}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 ${
                  w.active
                    ? 'border-emerald-500/40 bg-emerald-500/5'
                    : 'border-slate-800 bg-slate-950/60'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-white">{w.name}</span>
                    {w.active && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> {t('worlds.activeBadge')}
                      </span>
                    )}
                    {w.hasNether && (
                      <span className="rounded bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-orange-300">Nether</span>
                    )}
                    {w.hasEnd && (
                      <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] text-purple-300">The End</span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">
                    {tr('worlds.meta', {
                      size: <strong className="text-slate-200">{formatBytes(w.sizeBytes)}</strong>,
                      date: new Date(w.lastModified).toLocaleString(locale),
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {!w.active && (
                    <button
                      onClick={() => handleActivateWorld(w.name)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      {t('worlds.useWorld')}
                    </button>
                  )}
                  <button
                    onClick={() =>
                      ipc('worlds:exportZip', server.id, w.name).catch((e) => setError(e.message))
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    <Download className="h-3.5 w-3.5" /> {t('worlds.downloadZip')}
                  </button>
                  {w.hasNether && (
                    <button
                      onClick={() => handleDeleteDimension(w.name, 'nether')}
                      className="inline-flex items-center gap-1 rounded-lg border border-orange-500/30 bg-orange-500/10 px-2.5 py-1.5 text-xs text-orange-300 hover:bg-orange-500/20"
                    >
                      <Flame className="h-3.5 w-3.5" /> {t('worlds.deleteNether')}
                    </button>
                  )}
                  {w.hasEnd && (
                    <button
                      onClick={() => handleDeleteDimension(w.name, 'end')}
                      className="inline-flex items-center gap-1 rounded-lg border border-purple-500/30 bg-purple-500/10 px-2.5 py-1.5 text-xs text-purple-300 hover:bg-purple-500/20"
                    >
                      <Sparkles className="h-3.5 w-3.5" /> {t('worlds.deleteEnd')}
                    </button>
                  )}
                  <button
                    onClick={() => handleDeleteOrResetWorld(w.name, true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-300 hover:bg-amber-500/20"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Reset
                  </button>
                  {!w.active && (
                    <button
                      onClick={() => handleDeleteOrResetWorld(w.name, false)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> {t('files.deleteTip')}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* ==================== BACKUP & SCHEDULE SECTION ==================== */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Backup list */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-white">
                <Archive className="h-5 w-5 text-sky-400" /> {t('worlds.backupsTitle', { count: backups.length })}
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                {tr('worlds.backupsDesc', { off: <code>save-off</code>, all: <code>save-all</code>, on: <code>save-on</code> })}
              </p>
            </div>
            <button
              onClick={handleCreateBackup}
              disabled={Boolean(busyMsg)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Archive className="h-3.5 w-3.5" /> {t('worlds.backupNow')}
            </button>
          </div>

          <div className="mt-4 space-y-2">
            {backups.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
                {t('worlds.backupsEmpty')}
              </p>
            ) : (
              backups.map((b) => (
                <div
                  key={b.fileName}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs"
                >
                  <div>
                    <div className="font-mono font-medium text-slate-100">{b.fileName}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      World: <strong className="text-slate-200">{b.worldName}</strong> • {formatBytes(b.sizeBytes)} •{' '}
                      {new Date(b.createdAt).toLocaleString(locale)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleRestoreBackup(b.fileName)}
                      disabled={Boolean(busyMsg)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 px-3 py-1.5 font-semibold text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </button>
                    <button
                      onClick={() =>
                        ipc('backups:export', server.id, b.fileName).catch((e) => setError(e.message))
                      }
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                      title={t('files.downloadTip')}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeleteBackup(b.fileName)}
                      className="rounded-lg border border-rose-500/30 p-1.5 text-rose-400 hover:bg-rose-500/15"
                      title={t('worlds.deleteBackupTip')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Auto Backup Cron Schedule */}
        <form
          onSubmit={handleSaveSchedule}
          className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-5"
        >
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Clock className="h-5 w-5 text-amber-400" /> {t('worlds.scheduleTitle')}
          </h2>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs font-medium text-slate-200">
            <span>{t('worlds.scheduleEnable')}</span>
            <input
              type="checkbox"
              checked={schedule.enabled}
              onChange={(e) => setSchedule({ ...schedule, enabled: e.target.checked })}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500"
            />
          </label>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">{t('worlds.scheduleCron')}</label>
            <input
              type="text"
              value={schedule.cronExpression}
              onChange={(e) => setSchedule({ ...schedule, cronExpression: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white outline-none focus:border-emerald-500"
            />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {[
                [t('worlds.cron6h'), '0 */6 * * *'],
                [t('worlds.cronDaily3am'), '0 3 * * *'],
                [t('worlds.cronSun4am'), '0 4 * * 0'],
              ].map(([label, expr]) => (
                <button
                  key={expr}
                  type="button"
                  onClick={() => setSchedule({ ...schedule, cronExpression: expr })}
                  className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">{t('worlds.scheduleKeep')}</label>
            <input
              type="number"
              min={1}
              max={100}
              value={schedule.keepCount}
              onChange={(e) => setSchedule({ ...schedule, keepCount: Number(e.target.value) })}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
            />
          </div>

          {schedule.lastRunAt && (
            <p className="text-[11px] text-slate-500">
              {t('worlds.scheduleLastRun', { date: new Date(schedule.lastRunAt).toLocaleString(locale) })}
            </p>
          )}

          <button
            type="submit"
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Save className="h-3.5 w-3.5" /> {t('worlds.scheduleSaveBtn')}
          </button>
        </form>
      </div>

      {/* Create World Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">{t('worlds.createModalTitle')}</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateWorld} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('worlds.worldName')}</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t('worlds.worldNamePlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('worlds.seedLabel')}</label>
                <input
                  type="text"
                  value={newSeed}
                  onChange={(e) => setNewSeed(e.target.value)}
                  placeholder={t('worlds.seedPlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">{t('worlds.levelType')}</label>
                <select
                  value={newLevelType}
                  onChange={(e) => setNewLevelType(e.target.value as typeof newLevelType)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="default">{t('worlds.levelDefault')}</option>
                  <option value="flat">{t('worlds.levelFlat')}</option>
                  <option value="amplified">{t('worlds.levelAmplified')}</option>
                  <option value="large_biomes">{t('worlds.levelLargeBiomes')}</option>
                </select>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={newStructures}
                  onChange={(e) => setNewStructures(e.target.checked)}
                />
                {t('worlds.structures')}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={switchImmediately}
                  onChange={(e) => setSwitchImmediately(e.target.checked)}
                />
                {t('worlds.switchNow')}
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  {t('worlds.createSubmit')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
