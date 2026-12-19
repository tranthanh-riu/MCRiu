import React, { lazy, Suspense, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Download,
  Edit3,
  File,
  Folder,
  FolderPlus,
  FolderUp,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getPathsFromFiles, ipc, onFileUploadProgress } from '../api/client';
import type { ServerSummary } from '../types';
import { useI18n } from '../i18n';
import { useConfirm } from './ConfirmDialog';

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));

interface FileEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function FileManager({ server }: { server: ServerSummary }) {
  const { lang, t } = useI18n();
  const confirm = useConfirm();
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // Drag & Drop states (external upload OR internal move)
  const [isDraggingExternal, setIsDraggingExternal] = useState(false);
  const [uploadProg, setUploadProg] = useState<{
    percent: number;
    currentFile: string;
    copiedFiles: number;
    totalFiles: number;
  } | null>(null);
  const [draggedInternalPath, setDraggedInternalPath] = useState<string | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);

  // Editor modal
  const [editingFile, setEditingFile] = useState<{
    relativePath: string;
    content: string;
    format: 'yaml' | 'toml' | 'json' | 'text';
  } | null>(null);
  const [savingFile, setSavingFile] = useState(false);

  const loadDir = async (dir = currentDir) => {
    setLoading(true);
    try {
      const res = await ipc<{ currentDir: string; entries: FileEntry[] }>('files:list', server.id, dir);
      setCurrentDir(res.currentDir);
      setEntries(res.entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDir('');
  }, [server.id]);

  useEffect(() => {
    return onFileUploadProgress((p) => {
      if (p.serverId !== server.id) return;
      if (p.percent >= 100) setUploadProg(null);
      else setUploadProg(p);
    });
  }, [server.id]);

  const handleOpenFile = async (entry: FileEntry) => {
    if (entry.isDirectory) {
      await loadDir(entry.relativePath);
      return;
    }
    setError(null);
    try {
      const res = await ipc<{ relativePath: string; content: string; format: 'yaml' | 'toml' | 'json' | 'text' }>(
        'files:read',
        server.id,
        entry.relativePath
      );
      setEditingFile(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveFile = async () => {
    if (!editingFile) return;
    setSavingFile(true);
    setError(null);
    try {
      await ipc('files:write', server.id, editingFile.relativePath, editingFile.content);
      setInfo(t('files.saved', { path: editingFile.relativePath }));
      setEditingFile(null);
      await loadDir(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateFolder = async () => {
    const name = window.prompt(t('files.newFolderPrompt'));
    if (!name?.trim()) return;
    const rel = currentDir ? `${currentDir}/${name.trim()}` : name.trim();
    try {
      await ipc('files:mkdir', server.id, rel);
      await loadDir(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUploadPick = async () => {
    try {
      const res = await ipc<{ canceled: boolean; filePaths: string[] }>('dialog:openFiles', {
        title: t('files.pickTitle'),
        multi: true,
      });
      if (!res.canceled && res.filePaths.length > 0) {
        const up = await ipc<{ copied: number }>('files:uploadPaths', server.id, currentDir, res.filePaths);
        setInfo(t('files.uploadedCount', { count: up.copied }));
        await loadDir(currentDir);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRename = async (entry: FileEntry) => {
    const newName = window.prompt(t('files.renamePrompt', { name: entry.name }), entry.name);
    if (!newName?.trim() || newName.trim() === entry.name) return;
    const parent = currentDir ? `${currentDir}/` : '';
    try {
      await ipc('files:move', server.id, entry.relativePath, `${parent}${newName.trim()}`);
      await loadDir(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMoveIntoFolder = async (sourceRel: string, targetFolderRel: string) => {
    const baseName = sourceRel.split('/').pop();
    if (!baseName) return;
    const destRel = targetFolderRel ? `${targetFolderRel}/${baseName}` : baseName;
    if (destRel === sourceRel) return;
    try {
      await ipc('files:move', server.id, sourceRel, destRel);
      setInfo(t('files.moved', { name: baseName, dest: targetFolderRel || t('files.rootName') }));
      await loadDir(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (entry: FileEntry) => {
    if (
      !(await confirm(
        t('files.deleteConfirm', { name: entry.name, dirNote: entry.isDirectory ? t('files.deleteDirNote') : '' })
      ))
    ) {
      return;
    }
    try {
      await ipc('files:delete', server.id, entry.relativePath);
      await loadDir(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const breadcrumbs = currentDir ? currentDir.split('/') : [];
  const parentDir = breadcrumbs.length > 1 ? breadcrumbs.slice(0, -1).join('/') : '';

  return (
    <div
      data-testid="files-dropzone"
      className="relative space-y-4"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingExternal(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingExternal(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingExternal(false);
      }}
      onDrop={async (e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingExternal(false);
          const osPaths = getPathsFromFiles(e.dataTransfer.files);
          if (osPaths.length > 0) {
            setError(null);
            setInfo(null);
            setUploadProg({ percent: 1, currentFile: t('files.scanning'), copiedFiles: 0, totalFiles: 0 });
            try {
              const up = await ipc<{ copied: number; skippedJunctions?: number; canceled?: boolean }>(
                'files:uploadPaths',
                server.id,
                currentDir,
                osPaths
              );
              setUploadProg(null);
              if (up.canceled) {
                setInfo(t('files.canceled'));
              } else {
                const jNote = up.skippedJunctions ? t('files.skippedJunctions', { count: up.skippedJunctions }) : '';
                setInfo(t('files.uploadedInto', { count: up.copied, dir: currentDir, note: jNote }));
              }
              await loadDir(currentDir);
            } catch (err) {
              setUploadProg(null);
              setError(err instanceof Error ? err.message : String(err));
            }
          }
        }
      }}
    >
      {isDraggingExternal && (
        <div
          data-testid="files-drop-overlay"
          onDragLeave={() => setIsDraggingExternal(false)}
          className="fixed inset-0 z-40 m-4 flex flex-col items-center justify-center rounded-3xl border-4 border-dashed border-emerald-400 bg-emerald-950/80 backdrop-blur-sm pointer-events-none"
        >
          <FolderUp className="h-16 w-16 animate-bounce text-emerald-300" />
          <p className="mt-4 text-2xl font-bold text-white">{t('files.dropOverlay', { dir: currentDir })}</p>
        </div>
      )}

      {uploadProg && (
        <div
          data-testid="files-upload-progress"
          className="surface flex flex-col gap-2 p-4 text-xs text-slate-200"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="truncate font-mono">
              {t('files.copying', {
                copied: uploadProg.copiedFiles,
                total: uploadProg.totalFiles,
                file: uploadProg.currentFile,
              })}
            </span>
            <div className="flex items-center gap-3 shrink-0">
              <span className="tabular font-semibold text-emerald-400">{uploadProg.percent}%</span>
              <button
                type="button"
                data-testid="files-upload-cancel-btn"
                onClick={() => ipc('files:cancelUpload', server.id).catch(() => {})}
                className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div className="h-full bg-emerald-500 transition-all" style={{ width: `${uploadProg.percent}%` }} />
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <span>{error}</span>
          <button onClick={() => setError(null)}><X className="h-4 w-4" /></button>
        </div>
      )}
      {info && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
          <span>{info}</span>
          <button onClick={() => setInfo(null)}><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Toolbar & Breadcrumbs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <button
            onClick={() => loadDir('')}
            className="rounded-lg px-2 py-1 font-semibold text-emerald-400 hover:bg-slate-800"
          >
            {t('files.rootBtn')}
          </button>
          {breadcrumbs.map((seg, idx) => {
            const pathUpTo = breadcrumbs.slice(0, idx + 1).join('/');
            return (
              <React.Fragment key={pathUpTo}>
                <span className="text-slate-600">/</span>
                <button
                  onClick={() => loadDir(pathUpTo)}
                  className="rounded-lg px-2 py-1 text-slate-200 hover:bg-slate-800"
                >
                  {seg}
                </button>
              </React.Fragment>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleCreateFolder}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <FolderPlus className="h-3.5 w-3.5" /> {t('files.newFolder')}
          </button>
          <button
            onClick={handleUploadPick}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Upload className="h-3.5 w-3.5" /> {t('files.upload')}
          </button>
        </div>
      </div>

      {/* File Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/60">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
            <tr>
              <th className="px-4 py-3">{t('files.colName')}</th>
              <th className="px-4 py-3">{t('files.colSize')}</th>
              <th className="px-4 py-3">{t('files.colModified')}</th>
              <th className="px-4 py-3 text-right">{t('files.colActions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {currentDir && (
              <tr
                onDragOver={(e) => {
                  if (draggedInternalPath) {
                    e.preventDefault();
                    setDropTargetFolder(parentDir || '__ROOT__');
                  }
                }}
                onDragLeave={() => setDropTargetFolder(null)}
                onDrop={(e) => {
                  if (draggedInternalPath) {
                    e.preventDefault();
                    handleMoveIntoFolder(draggedInternalPath, parentDir);
                    setDraggedInternalPath(null);
                    setDropTargetFolder(null);
                  }
                }}
                className={`cursor-pointer hover:bg-slate-800/50 ${
                  dropTargetFolder === (parentDir || '__ROOT__') ? 'bg-emerald-500/20' : ''
                }`}
                onClick={() => loadDir(parentDir)}
              >
                <td colSpan={4} className="px-4 py-2.5 font-medium text-slate-300">
                  <span className="inline-flex items-center gap-2">
                    <ArrowLeft className="h-3.5 w-3.5 text-slate-400" /> {t('files.parentDir')}
                  </span>
                </td>
              </tr>
            )}

            {loading ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                  {t('files.loading')}
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                  {t('files.empty')}
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr
                  key={entry.relativePath}
                  draggable
                  onDragStart={() => setDraggedInternalPath(entry.relativePath)}
                  onDragEnd={() => {
                    setDraggedInternalPath(null);
                    setDropTargetFolder(null);
                  }}
                  onDragOver={(e) => {
                    if (entry.isDirectory && draggedInternalPath && draggedInternalPath !== entry.relativePath) {
                      e.preventDefault();
                      setDropTargetFolder(entry.relativePath);
                    }
                  }}
                  onDragLeave={() => setDropTargetFolder(null)}
                  onDrop={(e) => {
                    if (entry.isDirectory && draggedInternalPath && draggedInternalPath !== entry.relativePath) {
                      e.preventDefault();
                      handleMoveIntoFolder(draggedInternalPath, entry.relativePath);
                      setDraggedInternalPath(null);
                      setDropTargetFolder(null);
                    }
                  }}
                  className={`transition hover:bg-slate-800/40 ${
                    dropTargetFolder === entry.relativePath ? 'bg-emerald-500/20 ring-1 ring-emerald-400' : ''
                  }`}
                >
                  <td className="px-4 py-2.5">
                    <button
                      onClick={() => handleOpenFile(entry)}
                      className="flex items-center gap-2.5 text-left font-medium text-slate-100 hover:text-emerald-300"
                    >
                      {entry.isDirectory ? (
                        <Folder className="h-4 w-4 text-amber-400" />
                      ) : (
                        <File className="h-4 w-4 text-slate-400" />
                      )}
                      <span>{entry.name}</span>
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-slate-400">
                    {entry.isDirectory ? t('files.folderType') : formatBytes(entry.sizeBytes)}
                  </td>
                  <td className="px-4 py-2.5 text-slate-400">
                    {new Date(entry.modifiedAt).toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => handleRename(entry)}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                        title={t('files.renameTip')}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      {!entry.isDirectory && (
                        <button
                          onClick={() =>
                            ipc('files:export', server.id, entry.relativePath).catch((e) => setError(e.message))
                          }
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                          title={t('files.downloadTip')}
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        onClick={() => handleDelete(entry)}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                        title={t('files.deleteTip')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Inline File Editor Modal */}
      {editingFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="font-mono text-sm font-semibold text-white">{editingFile.relativePath}</div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleSaveFile}
                  disabled={savingFile}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" /> {savingFile ? t('props.saving') : t('files.saveFile')}
                </button>
                <button onClick={() => setEditingFile(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-800">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="p-4">
              <Suspense fallback={<div className="py-6 text-center text-xs text-slate-400">{t('files.loadingEditor')}</div>}>
                <CodeEditor
                  value={editingFile.content}
                  onChange={(val) => setEditingFile({ ...editingFile, content: val })}
                  format={editingFile.format}
                />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
