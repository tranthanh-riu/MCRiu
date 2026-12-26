import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  Eye,
  FileJson,
  FolderUp,
  GripVertical,
  History,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { getPathsFromFiles, ipc } from '../api/client';
import type { PluginRuntimeError, ServerSummary } from '../types';
import { InstallQueueToast, type QueueTask } from './InstallQueueToast';
import { AddonDetailModal } from './AddonDetailModal';
import { useI18n, type MessageKey } from '../i18n';
import { useConfirm } from './ConfirmDialog';

interface CompatibilityReport {
  severity: 'ok' | 'warn' | 'error';
  messages: string[];
  wrongKind?: boolean;
  clientOnly?: boolean;
  missingDependencies: string[];
  suggestedServerIds?: Array<{ id: string; name: string; type: string }>;
}

interface InstalledAddon {
  fileName: string;
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  source: string;
  projectId: string | null;
  projectSlug: string | null;
  versionId: string | null;
  iconUrl: string | null;
  displayOrder: number;
  groupName: string;
  meta: {
    id: string;
    name: string;
    version: string;
    authors: string[];
    description: string;
  };
  compatibility: CompatibilityReport;
}

interface TrashItem {
  id: string;
  originalFileName: string;
  name: string;
  version: string;
  deletedAt: string;
  reason: 'deleted' | 'updated';
  sizeBytes: number;
}

interface SearchResultItem {
  source: 'modrinth' | 'hangar' | 'curseforge';
  projectId: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  iconUrl: string | null;
  downloads: number;
  updatedAt: string;
  categories: string[];
  projectUrl: string;
}

interface UpdateInfo {
  fileName: string;
  currentVersion: string;
  latestVersion: string;
  latestVersionId: string;
  changelog: string;
  source: string;
  projectId: string;
}

interface AddonPreset {
  id: string;
  name: string;
  description: string;
  kind: 'plugin' | 'mod';
  builtIn: boolean;
  items: Array<{ name: string; source: 'modrinth' | 'hangar'; projectId: string }>;
}

interface ConflictItem {
  incomingName: string;
  incomingFileName: string;
  existingFileName: string;
  addonId: string;
  tempPath: string;
  compatibility: CompatibilityReport;
}

interface WarningItem {
  incomingName: string;
  incomingFileName: string;
  addonId: string;
  tempPath: string;
  compatibility: CompatibilityReport;
}

interface RejectedItem {
  fileName: string;
  name: string;
  reason: string;
  compatibility: CompatibilityReport;
}

interface InstallApiResponse {
  installed: Array<{ fileName: string; name: string; version: string; compatibility: CompatibilityReport }>;
  conflicts: ConflictItem[];
  warnings?: WarningItem[];
  rejected?: RejectedItem[];
  skipped: string[];
  dependenciesInstalled: string[];
  needsRestart: boolean;
}

const CATEGORIES: Array<{ id: string; labelKey: MessageKey }> = [
  { id: 'all', labelKey: 'addons.catAll' },
  { id: 'optimization', labelKey: 'addons.catOpt' },
  { id: 'management', labelKey: 'addons.catMgmt' },
  { id: 'economy', labelKey: 'addons.catEcon' },
  { id: 'minigame', labelKey: 'addons.catMini' },
  { id: 'worldgen', labelKey: 'addons.catWorld' },
  { id: 'utility', labelKey: 'addons.catUtil' },
  { id: 'social', labelKey: 'addons.catSocial' },
];

function timeAgo(iso: string, lang: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const rtf = new Intl.RelativeTimeFormat(lang === 'vi' ? 'vi' : 'en', { numeric: 'auto' });
  const day = 86_400_000;
  if (ms < 3_600_000) return rtf.format(-Math.max(1, Math.round(ms / 60_000)), 'minute');
  if (ms < day) return rtf.format(-Math.round(ms / 3_600_000), 'hour');
  if (ms < 30 * day) return rtf.format(-Math.round(ms / day), 'day');
  if (ms < 365 * day) return rtf.format(-Math.round(ms / (30 * day)), 'month');
  return rtf.format(-Math.round(ms / (365 * day)), 'year');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface AddonsManagerProps {
  server: ServerSummary;
  pluginErrors?: PluginRuntimeError[];
  onRestartServer: () => void;
  initialSearch?: string;
  onConsumedInitialSearch?: () => void;
}

export function AddonsManager({
  server,
  pluginErrors = [],
  onRestartServer,
  initialSearch,
  onConsumedInitialSearch,
}: AddonsManagerProps) {
  const { lang, t, tr } = useI18n();
  const confirm = useConfirm();
  const locale = lang === 'en' ? 'en-US' : 'vi-VN';
  const isVanilla = server.type === 'vanilla';
  const kindLabel = server.type === 'paper' || server.type === 'purpur' ? 'Plugin' : 'Mod';

  const [subTab, setSubTab] = useState<'installed' | 'browse' | 'presets'>('installed');
  const [addons, setAddons] = useState<InstalledAddon[]>([]);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Installed view controls
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [filterText, setFilterText] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'enabled' | 'disabled' | 'updates' | 'warnings'>('all');
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [updates, setUpdates] = useState<Record<string, UpdateInfo>>({});
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [changelogModal, setChangelogModal] = useState<UpdateInfo | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [detailFile, setDetailFile] = useState<string | null>(null);

  // Drag & Drop states
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [draggedAddonFile, setDraggedAddonFile] = useState<string | null>(null);
  const [dragOverInstalledTab, setDragOverInstalledTab] = useState(false);

  // Link paste
  const [linkInput, setLinkInput] = useState('');

  // Queue & Conflicts
  const [queue, setQueue] = useState<QueueTask[]>([]);
  const [pendingConflicts, setPendingConflicts] = useState<ConflictItem[]>([]);
  const pendingConflict = pendingConflicts[0] ?? null;
  const [pendingWarning, setPendingWarning] = useState<WarningItem | null>(null);
  const [rejectedAlerts, setRejectedAlerts] = useState<RejectedItem[]>([]);

  // Browse / Search states
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSource, setSearchSource] = useState<'all' | 'modrinth' | 'hangar' | 'curseforge'>('all');
  const [searchCategory, setSearchCategory] = useState('all');
  const [searchSort, setSearchSort] = useState<'downloads' | 'updated' | 'relevance'>('downloads');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [curseforgeEnabled, setCurseforgeEnabled] = useState(false);
  const [selectedSearch, setSelectedSearch] = useState<Set<string>>(new Set());

  // Presets states
  const [presets, setPresets] = useState<AddonPreset[]>([]);
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetDesc, setNewPresetDesc] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importJsonInputRef = useRef<HTMLInputElement>(null);

  const pushTask = (label: string, status: QueueTask['status'] = 'uploading', progress = 10, message?: string): string => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setQueue((prev) => [{ id, label, status, progress, message }, ...prev].slice(0, 20));
    return id;
  };

  const updateTask = (id: string, patch: Partial<QueueTask>) => {
    setQueue((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  };

  const loadInstalled = async (clearError = true) => {
    if (isVanilla) return;
    try {
      const data = await ipc<{
        needsRestart: boolean;
        addons: InstalledAddon[];
        trash: TrashItem[];
      }>('addons:list', server.id);
      setAddons(data.addons);
      setTrash(data.trash);
      setNeedsRestart(data.needsRestart);
      if (clearError) setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const loadPresets = async () => {
    if (isVanilla) return;
    try {
      const data = await ipc<{ presets: AddonPreset[] }>('addons:presets:list', server.id);
      setPresets(data.presets);
    } catch {
      // ignore
    }
  };

  // Gõ nhanh thì chỉ lấy kết quả của lần tìm mới nhất
  const searchSeq = useRef(0);
  const runSearch = async (queryOverride?: string) => {
    if (isVanilla) return;
    const seq = ++searchSeq.current;
    setSearching(true);
    try {
      const data = await ipc<{ items: SearchResultItem[]; curseforgeEnabled: boolean }>('addons:search', server.id, {
        query: queryOverride ?? searchQuery,
        source: searchSource,
        category: searchCategory,
        sort: searchSort,
        limit: 18,
      });
      if (seq !== searchSeq.current) return;
      setSearchResults(data.items);
      setCurseforgeEnabled(data.curseforgeEnabled);
    } catch (err) {
      if (seq !== searchSeq.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  };

  useEffect(() => {
    if (!initialSearch || isVanilla) return;
    setSubTab('browse');
    setSearchQuery(initialSearch);
    void runSearch(initialSearch);
    onConsumedInitialSearch?.();
  }, [initialSearch, isVanilla]);

  useEffect(() => {
    loadInstalled();
    loadPresets();
  }, [server.id]);

  useEffect(() => {
    if (subTab === 'browse' && searchResults.length === 0) {
      runSearch();
    }
  }, [subTab]);

  // Gõ tới đâu tìm tới đó: dừng gõ 0,5 giây là tự tìm
  const queryReady = useRef(false);
  useEffect(() => {
    if (!queryReady.current) {
      queryReady.current = true;
      return;
    }
    if (subTab !== 'browse') return;
    const id = setTimeout(() => void runSearch(), 500);
    return () => clearTimeout(id);
  }, [searchQuery]);

  // Đổi nguồn / thể loại / sắp xếp thì tìm lại ngay (không cần bấm Tìm)
  const filtersReady = useRef(false);
  useEffect(() => {
    if (!filtersReady.current) {
      filtersReady.current = true;
      return;
    }
    if (subTab === 'browse') void runSearch();
  }, [searchSource, searchCategory, searchSort]);

  // Global Ctrl+V paste link listener
  useEffect(() => {
    if (isVanilla) return;
    const onPaste = (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const text = e.clipboardData?.getData('text')?.trim();
      if (text && /^https?:\/\//i.test(text)) {
        handleInstallUrl(text);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [server.id, isVanilla]);

  const handleInstallOsPaths = async (osPaths: string[]) => {
    if (osPaths.length === 0) {
      setError(t('addons.errInvalidPath'));
      return;
    }
    setRejectedAlerts([]);
    setError(null);

    // Create an individual queue entry per dropped file so progress & status are tracked independently
    const entries = osPaths.map((p) => {
      const label = p.split(/[\\/]/).pop() || 'File';
      const taskId = pushTask(label, 'uploading', 15, t('addons.checkingInstall'));
      return { osPath: p, label, taskId };
    });

    for (const entry of entries) {
      updateTask(entry.taskId, { status: 'processing', progress: 45, message: t('addons.processing') });
      try {
        const res = await ipc<InstallApiResponse>('addons:installPaths', server.id, [entry.osPath], 'ask');
        if (res.rejected && res.rejected.length > 0) {
          setRejectedAlerts((prev) => [...prev, ...res.rejected!]);
          updateTask(entry.taskId, {
            status: 'error',
            progress: 0,
            message: res.rejected[0].reason || t('addons.errIncompatible'),
          });
        } else if (res.warnings && res.warnings.length > 0) {
          setPendingWarning(res.warnings[0]);
          updateTask(entry.taskId, {
            status: 'done',
            progress: 100,
            message: t('addons.warnClientOnly'),
          });
        } else if (res.conflicts && res.conflicts.length > 0) {
          setPendingConflicts((prev) => [...prev, ...res.conflicts]);
          updateTask(entry.taskId, {
            status: 'done',
            progress: 100,
            message: t('addons.conflictDetected', { count: res.conflicts.length }),
          });
        } else {
          updateTask(entry.taskId, {
            status: 'done',
            progress: 100,
            message: t('addons.installedCount', {
              count: res.installed.length,
              skipped: res.skipped.length ? t('addons.skippedCount', { count: res.skipped.length }) : '',
            }),
          });
        }
        if (res.needsRestart) setNeedsRestart(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        updateTask(entry.taskId, {
          status: 'error',
          progress: 0,
          message: msg,
        });
      }
    }

    await loadInstalled(false);
  };

  const handleResolveWarning = async (confirm: boolean) => {
    if (!pendingWarning) return;
    const w = pendingWarning;
    setPendingWarning(null);
    const taskId = pushTask(w.incomingFileName, 'processing', 60, confirm ? t('addons.continuing') : t('addons.canceling'));
    try {
      await ipc('addons:resolveConflict', server.id, {
        tempPath: w.tempPath,
        fileName: w.incomingFileName,
        strategy: confirm ? 'replace' : 'skip',
      });
      updateTask(taskId, {
        status: 'done',
        progress: 100,
        message: confirm ? t('addons.installedConfirmed') : t('addons.canceledClientOnly'),
      });
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, { status: 'error', progress: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handlePickFiles = async () => {
    try {
      const res = await ipc<{ canceled: boolean; filePaths: string[] }>('dialog:openFiles', {
        title: t('addons.pickTitle', { kind: kindLabel }),
        extensions: ['jar', 'zip', 'mrpack'],
        multi: true,
      });
      if (!res.canceled && res.filePaths.length > 0) {
        await handleInstallOsPaths(res.filePaths);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallUrl = async (urlToInstall?: string) => {
    const target = (urlToInstall ?? linkInput).trim();
    if (!target) return;
    setLinkInput('');
    const taskId = pushTask(target, 'processing', 40, t('addons.downloadingLink'));
    try {
      const res = await ipc<InstallApiResponse>('addons:installUrl', server.id, target, 'replace');
      updateTask(taskId, {
        status: 'done',
        progress: 100,
        message: t('addons.installedNames', {
          names: res.installed.map((i) => i.name).join(', ') || t('addons.successWord'),
        }),
      });
      if (res.needsRestart) setNeedsRestart(true);
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, {
        status: 'error',
        progress: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleInstallFromProvider = async (
    item: { source: 'modrinth' | 'hangar' | 'curseforge'; projectId: string; title: string },
    targetServerId = server.id
  ) => {
    const taskId = pushTask(item.title, 'processing', 35, t('addons.downloadingFrom', { source: item.source }));
    try {
      const res = await ipc<InstallApiResponse>('addons:installProvider', targetServerId, {
        source: item.source,
        projectId: item.projectId,
        autoDeps: true,
      });
      const depsNote =
        res.dependenciesInstalled.length > 0
          ? t('addons.depsNote', { deps: res.dependenciesInstalled.join(', ') })
          : '';
      updateTask(taskId, {
        status: 'done',
        progress: 100,
        message: t('addons.installedDone', { deps: depsNote }),
      });
      if (targetServerId === server.id) {
        if (res.needsRestart) setNeedsRestart(true);
        await loadInstalled();
      }
    } catch (err) {
      updateTask(taskId, {
        status: 'error',
        progress: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleResolveConflict = async (strategy: 'replace' | 'keep' | 'skip') => {
    if (!pendingConflict) return;
    const c = pendingConflict;
    setPendingConflicts((prev) => prev.slice(1));
    const taskId = pushTask(c.incomingFileName, 'processing', 60, t('addons.resolvingConflict'));
    try {
      await ipc('addons:resolveConflict', server.id, {
        tempPath: c.tempPath,
        fileName: c.incomingFileName,
        strategy,
      });
      updateTask(taskId, {
        status: 'done',
        progress: 100,
        message:
          strategy === 'skip'
            ? t('addons.conflictSkipped')
            : strategy === 'replace'
            ? t('addons.conflictReplaced')
            : t('addons.conflictKept'),
      });
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, { status: 'error', progress: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleToggle = async (addon: InstalledAddon) => {
    try {
      const res = await ipc<{ needsRestart: boolean }>('addons:toggle', server.id, addon.fileName, !addon.enabled);
      if (res.needsRestart) setNeedsRestart(true);
      await loadInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (fileName: string) => {
    try {
      const res = await ipc<{ needsRestart: boolean }>('addons:delete', server.id, fileName);
      if (res.needsRestart) setNeedsRestart(true);
      selectedFiles.delete(fileName);
      setSelectedFiles(new Set(selectedFiles));
      await loadInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBulkAction = async (action: 'enable' | 'disable' | 'delete' | 'update') => {
    const fileNames = Array.from(selectedFiles);
    if (fileNames.length === 0) return;
    if (action === 'delete' && !(await confirm(t('addons.bulkDeleteConfirm', { count: fileNames.length })))) {
      return;
    }
    const taskId = pushTask(t('addons.bulkTaskTitle', { count: fileNames.length }), 'processing', 50, t('addons.bulkRunning', { action }));
    try {
      await ipc('addons:bulk', server.id, action, fileNames);
      updateTask(taskId, { status: 'done', progress: 100, message: t('addons.bulkDone') });
      setSelectedFiles(new Set());
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, { status: 'error', progress: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      const data = await ipc<{ updates: UpdateInfo[] }>('addons:checkUpdates', server.id);
      const map: Record<string, UpdateInfo> = {};
      for (const u of data.updates) map[u.fileName] = u;
      setUpdates(map);
      pushTask(
        t('addons.checkUpdates'),
        'done',
        100,
        data.updates.length > 0 ? t('addons.foundUpdates', { count: data.updates.length }) : t('addons.allUpToDate')
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleApplyUpdate = async (u: UpdateInfo) => {
    setChangelogModal(null);
    const taskId = pushTask(t('addons.updatingFile', { file: u.fileName }), 'processing', 50, t('addons.downloadingVer', { ver: u.latestVersion }));
    try {
      await ipc('addons:update', server.id, u.fileName, u.latestVersionId);
      const nextUpdates = { ...updates };
      delete nextUpdates[u.fileName];
      setUpdates(nextUpdates);
      updateTask(taskId, { status: 'done', progress: 100, message: t('addons.updatedVer', { ver: u.latestVersion }) });
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, { status: 'error', progress: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleRestoreTrash = async (trashId: string, name: string) => {
    try {
      await ipc('addons:restoreTrash', server.id, trashId);
      pushTask(t('addons.restoreTask', { name }), 'done', 100, t('addons.restoreDone'));
      await loadInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePurgeTrash = async (trashId: string, name: string) => {
    if (!(await confirm(t('addons.purgeConfirm', { name })))) return;
    try {
      await ipc('addons:purgeTrash', server.id, trashId);
      await loadInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEmptyTrash = async () => {
    if (!(await confirm(t('addons.emptyTrashConfirm', { count: trash.length })))) return;
    try {
      await ipc('addons:emptyTrash', server.id);
      await loadInstalled();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportJson = async () => {
    try {
      const data = await ipc<Record<string, unknown>>('addons:export', server.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${server.name.replace(/\s+/g, '_')}-${kindLabel.toLowerCase()}s.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportJson = async (file: File) => {
    const taskId = pushTask(`Import ${file.name}`, 'processing', 30, t('addons.importingJson'));
    try {
      const parsed = JSON.parse(await file.text());
      const res = await ipc<{ installed: string[]; failed: Array<{ name: string; error: string }> }>(
        'addons:import',
        server.id,
        parsed
      );
      updateTask(taskId, {
        status: 'done',
        progress: 100,
        message: t('addons.importJsonDone', {
          ok: res.installed.length,
          fail: res.failed.length ? t('addons.importJsonFail', { count: res.failed.length }) : '',
        }),
      });
      await loadInstalled();
    } catch (err) {
      updateTask(taskId, { status: 'error', progress: 0, message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleGroupChange = async (fileName: string, groupName: string) => {
    const next = addons.map((a, idx) => ({
      fileName: a.fileName,
      displayOrder: idx,
      groupName: a.fileName === fileName ? groupName : a.groupName,
    }));
    setAddons((prev) => prev.map((a) => (a.fileName === fileName ? { ...a, groupName } : a)));
    await ipc('addons:layout', server.id, next).catch(() => {});
  };

  const handleReorderDrop = async (targetFileName: string) => {
    if (!draggedAddonFile || draggedAddonFile === targetFileName) return;
    const list = [...addons];
    const fromIdx = list.findIndex((a) => a.fileName === draggedAddonFile);
    const toIdx = list.findIndex((a) => a.fileName === targetFileName);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    setAddons(list);
    setDraggedAddonFile(null);
    await ipc(
      'addons:layout',
      server.id,
      list.map((a, idx) => ({ fileName: a.fileName, displayOrder: idx, groupName: a.groupName }))
    ).catch(() => {});
  };

  const handleInstallPreset = async (preset: AddonPreset) => {
    for (const item of preset.items) {
      await handleInstallFromProvider({ source: item.source, projectId: item.projectId, title: item.name });
    }
  };

  const handleCreateCustomPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const eligible = addons.filter((a) => a.projectId && (a.source === 'modrinth' || a.source === 'hangar'));
    if (eligible.length === 0) {
      setError(t('addons.presetNeedSource'));
      return;
    }
    try {
      await ipc('addons:presets:create', {
        name: newPresetName,
        description: newPresetDesc,
        kind: kindLabel === 'Plugin' ? 'plugin' : 'mod',
        items: eligible.map((a) => ({
          name: a.meta.name,
          source: a.source as 'modrinth' | 'hangar',
          projectId: a.projectId!,
        })),
      });
      setNewPresetName('');
      setNewPresetDesc('');
      await loadPresets();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const filteredAddons = useMemo(() => {
    return addons.filter((a) => {
      if (filterStatus === 'enabled' && !a.enabled) return false;
      if (filterStatus === 'disabled' && a.enabled) return false;
      if (filterStatus === 'updates' && !updates[a.fileName]) return false;
      if (filterStatus === 'warnings' && a.compatibility.severity === 'ok') return false;
      if (filterText.trim()) {
        const q = filterText.toLowerCase();
        return (
          a.meta.name.toLowerCase().includes(q) ||
          a.fileName.toLowerCase().includes(q) ||
          a.groupName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [addons, filterStatus, filterText, updates]);

  if (isVanilla) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center">
        <Package className="mx-auto h-10 w-10 text-slate-500" />
        <h3 className="mt-3 text-base font-semibold text-white">{t('addons.vanillaTitle')}</h3>
        <p className="mt-1 text-sm text-slate-400">
          {tr('addons.vanillaDesc', {
            paper: <strong>Paper / Purpur</strong>,
            mod: <strong>Fabric / Forge / NeoForge</strong>,
          })}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="addons-dropzone"
      className="relative space-y-4"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false);
      }}
      onDrop={async (e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingFiles(false);
          const osPaths = getPathsFromFiles(e.dataTransfer.files);
          await handleInstallOsPaths(osPaths);
        }
      }}
    >
      {/* Full-area Drag & Drop overlay */}
      {isDraggingFiles && (
        <div
          data-testid="addons-drop-overlay"
          onDragLeave={() => setIsDraggingFiles(false)}
          className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-emerald-950/80 backdrop-blur-sm border-4 border-dashed border-emerald-400 m-4 rounded-3xl pointer-events-none"
        >
          <FolderUp className="h-16 w-16 text-emerald-300 animate-bounce" />
          <p className="mt-4 text-2xl font-bold text-white">{t('addons.dropTitle')}</p>
          <p className="mt-1 text-sm text-emerald-200">{t('addons.dropDesc')}</p>
        </div>
      )}

      {/* Runtime plugin load/enable warnings */}
      {pluginErrors.length > 0 && (
        <div
          data-testid="plugin-runtime-error-banner"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200 space-y-1"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t('addons.runtimeErrTitle', { count: pluginErrors.length })}</span>
          </div>
          {pluginErrors.map((pe) => (
            <div key={pe.plugin} className="text-xs text-amber-200">
              • <span className="font-mono font-semibold">{pe.plugin}</span>: {pe.message}
            </div>
          ))}
        </div>
      )}

      {/* Restart required banner */}
      {needsRestart && (
        <div
          data-testid="addons-restart-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 text-sm text-amber-200"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {tr('addons.restartBanner', {
                kind: kindLabel.toLowerCase(),
                bold: <strong>{t('addons.restartBold')}</strong>,
              })}
            </span>
          </div>
          <button
            data-testid="addons-restart-btn"
            onClick={() => {
              setNeedsRestart(false);
              onRestartServer();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <RotateCw className="h-3.5 w-3.5" /> {t('addons.restartNow')}
          </button>
        </div>
      )}

      {/* Rejected wrong-kind alert */}
      {rejectedAlerts.length > 0 && (
        <div
          data-testid="addon-wrong-kind-alert"
          className="rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-3 text-sm text-rose-200 space-y-1.5"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-rose-300">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>{t('addons.wrongKindTitle', { count: rejectedAlerts.length })}</span>
            </div>
            <button onClick={() => setRejectedAlerts([])} className="text-rose-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          {rejectedAlerts.map((r, idx) => (
            <div key={idx} className="text-xs text-rose-200">
              <strong>{r.name}</strong> ({r.fileName}): {r.reason}
              {r.compatibility.suggestedServerIds && r.compatibility.suggestedServerIds.length > 0 && (
                <span className="ml-1 text-amber-300">
                  {t('addons.wrongKindSuggest', { names: r.compatibility.suggestedServerIds.map((s) => s.name).join(', ') })}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {error && (
        <div
          data-testid="addon-error-banner"
          className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300"
        >
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-rose-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Top Action Bar: Sub-tabs + Upload + Paste Link */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => setSubTab('installed')}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/mc-search-item')) {
                e.preventDefault();
                setDragOverInstalledTab(true);
              }
            }}
            onDragLeave={() => setDragOverInstalledTab(false)}
            onDrop={(e) => {
              const raw = e.dataTransfer.getData('application/mc-search-item');
              setDragOverInstalledTab(false);
              if (raw) {
                e.preventDefault();
                handleInstallFromProvider(JSON.parse(raw));
              }
            }}
            className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              dragOverInstalledTab
                ? 'bg-emerald-500 text-slate-950 ring-2 ring-emerald-300'
                : subTab === 'installed'
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {t('addons.tabInstalled', { count: addons.length })} {dragOverInstalledTab ? t('addons.dropToInstall') : ''}
          </button>
          <button
            onClick={() => setSubTab('browse')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              subTab === 'browse' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Search className="h-3.5 w-3.5" /> {t('addons.tabBrowse')}
          </button>
          <button
            onClick={() => setSubTab('presets')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              subTab === 'presets' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" /> {t('addons.tabPresets')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center overflow-hidden rounded-xl border border-slate-700 bg-slate-950">
            <Link2 className="ml-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleInstallUrl()}
              placeholder={t('addons.linkPlaceholder')}
              className="w-56 bg-transparent px-2 py-1.5 text-xs text-white placeholder-slate-500 outline-none"
            />
            <button
              onClick={() => handleInstallUrl()}
              disabled={!linkInput.trim()}
              className="bg-slate-800 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-slate-700 disabled:opacity-40"
            >
              {t('addons.installBtn')}
            </button>
          </div>

          <button
            onClick={handlePickFiles}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Upload className="h-3.5 w-3.5" /> {t('addons.pickFileBtn')}
          </button>
        </div>
      </div>

      {/* ==================== TAB 1: INSTALLED ==================== */}
      {subTab === 'installed' && (
        <div className="space-y-3">
          {/* Filters & Actions toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder={t('addons.filterPlaceholder', { kind: kindLabel.toLowerCase() })}
                  className="w-48 rounded-xl border border-slate-800 bg-slate-900 py-1.5 pr-3 pl-8 text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>

              {(
                [
                  ['all', t('addons.filterAll')],
                  ['enabled', t('addons.filterEnabled')],
                  ['disabled', t('addons.filterDisabled')],
                  ['updates', t('addons.filterUpdates')],
                  ['warnings', t('addons.filterWarnings')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setFilterStatus(id)}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                    filterStatus === id
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={handleCheckUpdates}
                disabled={checkingUpdates}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                {t('addons.checkUpdates')}
              </button>

              <button
                onClick={handleExportJson}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                title={t('addons.exportTip')}
              >
                <Download className="h-3.5 w-3.5" /> {t('addons.exportBtn')}
              </button>

              <input
                ref={importJsonInputRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleImportJson(f);
                  e.target.value = '';
                }}
              />
              <button
                onClick={() => importJsonInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                title={t('addons.importTip')}
              >
                <FileJson className="h-3.5 w-3.5" /> Import
              </button>

              <button
                onClick={() => setShowTrash(!showTrash)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                <History className="h-3.5 w-3.5" /> {t('addons.trashBtn', { count: trash.length })}
              </button>

              <div className="flex overflow-hidden rounded-lg border border-slate-800 bg-slate-900">
                <button
                  onClick={() => setViewMode('table')}
                  className={`p-1.5 ${viewMode === 'table' ? 'bg-slate-700 text-white' : 'text-slate-400'}`}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setViewMode('grid')}
                  className={`p-1.5 ${viewMode === 'grid' ? 'bg-slate-700 text-white' : 'text-slate-400'}`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Bulk action bar */}
          {selectedFiles.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
              <span className="font-medium text-emerald-200">{t('addons.selectedCount', { count: selectedFiles.size })}</span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleBulkAction('enable')}
                  className="rounded-lg bg-emerald-600 px-3 py-1 font-medium text-white hover:bg-emerald-500"
                >
                  {t('addons.enableAll')}
                </button>
                <button
                  onClick={() => handleBulkAction('disable')}
                  className="rounded-lg bg-slate-700 px-3 py-1 font-medium text-white hover:bg-slate-600"
                >
                  {t('addons.disableAll')}
                </button>
                <button
                  onClick={() => handleBulkAction('update')}
                  className="rounded-lg bg-sky-600 px-3 py-1 font-medium text-white hover:bg-sky-500"
                >
                  {t('addons.updateBtn')}
                </button>
                <button
                  onClick={() => handleBulkAction('delete')}
                  className="rounded-lg bg-rose-600 px-3 py-1 font-medium text-white hover:bg-rose-500"
                >
                  {t('files.deleteTip')}
                </button>
              </div>
            </div>
          )}

          {/* Trash panel */}
          {showTrash && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">{t('addons.trashTitle')}</h3>
                <div className="flex items-center gap-2">
                  {trash.length > 0 && (
                    <button
                      onClick={handleEmptyTrash}
                      data-testid="trash-empty-btn"
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600/15 px-2.5 py-1 text-xs font-medium text-red-300 hover:bg-red-600/25"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> {t('addons.emptyTrashBtn')}
                    </button>
                  )}
                  <button onClick={() => setShowTrash(false)} className="text-slate-400 hover:text-white">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {trash.length === 0 ? (
                <p className="mt-2 text-xs text-slate-400">{t('addons.trashEmpty')}</p>
              ) : (
                <div className="mt-3 space-y-2">
                  {trash.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-slate-200">{item.name}</span>{' '}
                        <span className="text-slate-400">v{item.version}</span>{' '}
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                          {item.reason === 'updated' ? t('addons.trashUpdated') : t('addons.trashDeleted')}
                        </span>
                        <div className="text-[11px] text-slate-500">
                          {item.originalFileName} • {new Date(item.deletedAt).toLocaleString(locale)}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          onClick={() => handleRestoreTrash(item.id, item.name)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 px-2.5 py-1.5 font-medium text-emerald-300 hover:bg-emerald-600/30"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> {t('addons.restoreBtn')}
                        </button>
                        <button
                          onClick={() => handlePurgeTrash(item.id, item.name)}
                          data-testid={`trash-purge-${item.id}`}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600/15 px-2.5 py-1.5 font-medium text-red-300 hover:bg-red-600/25"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> {t('addons.purgeBtn')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Addon list */}
          {loading ? (
            <div className="py-10 text-center text-sm text-slate-400">{t('addons.loadingList')}</div>
          ) : filteredAddons.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 py-14 text-center">
              <Package className="mx-auto h-10 w-10 text-slate-600" />
              <p className="mt-3 text-sm font-medium text-slate-300">
                {t('addons.emptyTitle', { kind: kindLabel.toLowerCase() })}
              </p>
              <p className="mt-1 text-xs text-slate-500">{t('addons.emptyDesc')}</p>
            </div>
          ) : viewMode === 'table' ? (
            <div data-testid="addons-list" className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                  <tr>
                    <th className="w-8 px-3 py-3">
                      <input
                        type="checkbox"
                        checked={selectedFiles.size === filteredAddons.length && filteredAddons.length > 0}
                        onChange={(e) => {
                          if (e.target.checked) setSelectedFiles(new Set(filteredAddons.map((a) => a.fileName)));
                          else setSelectedFiles(new Set());
                        }}
                      />
                    </th>
                    <th className="px-3 py-3">{t('addons.colName', { kind: kindLabel })}</th>
                    <th className="px-3 py-3">{t('addons.colVersion')}</th>
                    <th className="px-3 py-3">{t('addons.colGroup')}</th>
                    <th className="px-3 py-3">{t('addons.colSource')}</th>
                    <th className="px-3 py-3">{t('addons.colCompat')}</th>
                    <th className="px-3 py-3 text-right">{t('addons.colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredAddons.map((addon) => {
                    const upd = updates[addon.fileName];
                    return (
                      <tr
                        key={addon.fileName}
                        data-testid="addon-row"
                        data-addon-file={addon.fileName}
                        data-addon-name={addon.meta.name}
                        draggable
                        onDragStart={() => setDraggedAddonFile(addon.fileName)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => handleReorderDrop(addon.fileName)}
                        className={`transition hover:bg-slate-800/40 ${!addon.enabled ? 'opacity-55' : ''}`}
                      >
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1">
                            <GripVertical className="h-3.5 w-3.5 cursor-grab text-slate-600" />
                            <input
                              type="checkbox"
                              checked={selectedFiles.has(addon.fileName)}
                              onChange={(e) => {
                                const next = new Set(selectedFiles);
                                if (e.target.checked) next.add(addon.fileName);
                                else next.delete(addon.fileName);
                                setSelectedFiles(next);
                              }}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <button
                            onClick={() => setDetailFile(addon.fileName)}
                            className="flex items-center gap-2.5 text-left hover:text-emerald-300"
                          >
                            {addon.iconUrl ? (
                              <img src={addon.iconUrl} alt="" className="h-8 w-8 rounded-lg object-cover" />
                            ) : (
                              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-400">
                                <Package className="h-4 w-4" />
                              </div>
                            )}
                            <div>
                              <div className="font-semibold text-white">{addon.meta.name}</div>
                              <div className="text-[11px] text-slate-500">
                                {addon.meta.authors[0] || addon.fileName}
                              </div>
                            </div>
                          </button>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-mono text-slate-200">{addon.meta.version}</div>
                          {upd && (
                            <button
                              onClick={() => setChangelogModal(upd)}
                              className="mt-1 inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30"
                            >
                              <ArrowUpCircle className="h-3 w-3" /> {t('addons.newVersion', { ver: upd.latestVersion })}
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <input
                            type="text"
                            defaultValue={addon.groupName}
                            onBlur={(e) => {
                              if (e.target.value !== addon.groupName) handleGroupChange(addon.fileName, e.target.value);
                            }}
                            placeholder={t('addons.groupPlaceholder')}
                            className="w-24 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-xs text-slate-300 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-3 text-slate-400">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                            {addon.source}
                          </span>
                          <div className="mt-0.5 text-[11px]">{formatBytes(addon.sizeBytes)}</div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-col gap-1">
                            {addon.compatibility.severity === 'ok' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" /> OK
                              </span>
                            ) : addon.compatibility.severity === 'warn' ? (
                              <span
                                className="inline-flex items-center gap-1 text-amber-300"
                                title={addon.compatibility.messages.join('\n')}
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span className="max-w-[160px] truncate">{addon.compatibility.messages[0]}</span>
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-rose-400"
                                title={addon.compatibility.messages.join('\n')}
                              >
                                <XCircle className="h-3.5 w-3.5 shrink-0" />
                                <span className="max-w-[160px] truncate">{addon.compatibility.messages[0]}</span>
                              </span>
                            )}

                            {addon.compatibility.missingDependencies.length > 0 && (
                              <button
                                data-testid="addon-missing-dep-btn"
                                data-missing-dep={addon.compatibility.missingDependencies[0]}
                                onClick={() => {
                                  const dep = addon.compatibility.missingDependencies[0];
                                  setSearchQuery(dep);
                                  setSubTab('browse');
                                }}
                                className="w-fit text-[10px] font-medium text-amber-300 underline hover:text-amber-200"
                              >
                                {t('addons.findInstallDep', { dep: addon.compatibility.missingDependencies[0] })}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              onClick={() => handleToggle(addon)}
                              className={`relative inline-flex h-5 w-9 items-center rounded-full transition ${
                                addon.enabled ? 'bg-emerald-600' : 'bg-slate-700'
                              }`}
                              title={addon.enabled ? t('addons.toggleOnTip') : t('addons.toggleOffTip')}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                                  addon.enabled ? 'translate-x-4.5' : 'translate-x-1'
                                }`}
                              />
                            </button>
                            <button
                              onClick={() => handleDelete(addon.fileName)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400"
                              title={t('addons.deleteTrashTip')}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredAddons.map((addon) => {
                const upd = updates[addon.fileName];
                return (
                  <div
                    key={addon.fileName}
                    className={`rounded-2xl border border-slate-800 bg-slate-900/60 p-4 ${!addon.enabled ? 'opacity-60' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button onClick={() => setDetailFile(addon.fileName)} className="flex items-center gap-3 text-left">
                        {addon.iconUrl ? (
                          <img src={addon.iconUrl} alt="" className="h-10 w-10 rounded-xl object-cover" />
                        ) : (
                          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 text-slate-400">
                            <Package className="h-5 w-5" />
                          </div>
                        )}
                        <div>
                          <div className="font-semibold text-white hover:text-emerald-300">{addon.meta.name}</div>
                          <div className="text-xs text-slate-400">v{addon.meta.version}</div>
                        </div>
                      </button>
                      <button
                        onClick={() => handleToggle(addon)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          addon.enabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {addon.enabled ? t('addons.onShort') : t('addons.offShort')}
                      </button>
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs text-slate-400">
                      {addon.meta.description || addon.fileName}
                    </p>
                    <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5 text-[11px]">
                      <span className="text-slate-500">{formatBytes(addon.sizeBytes)}</span>
                      <div className="flex items-center gap-2">
                        {upd && (
                          <button
                            onClick={() => setChangelogModal(upd)}
                            className="font-semibold text-sky-300 hover:underline"
                          >
                            {t('addons.updateTo', { ver: upd.latestVersion })}
                          </button>
                        )}
                        <button onClick={() => handleDelete(addon.fileName)} className="text-rose-400 hover:text-rose-300">
                          {t('files.deleteTip')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: BROWSE / SEARCH ==================== */}
      {subTab === 'browse' && (
        <div className="space-y-3" data-testid="addon-browse">
          {/* Thanh tìm: ô tìm có icon + sắp xếp */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && runSearch()}
                placeholder={t('addons.searchPlaceholder', {
                  kind: kindLabel.toLowerCase(),
                  type: server.type.toUpperCase(),
                  mc: server.mcVersion,
                })}
                className="h-11 w-full rounded-xl border border-white/[0.06] bg-slate-900/80 pl-10 pr-3.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-emerald-500/60"
              />
            </div>
            <select
              value={searchSort}
              onChange={(e) => setSearchSort(e.target.value as typeof searchSort)}
              className="h-11 rounded-xl border border-white/[0.06] bg-slate-900/80 px-3 text-xs font-medium text-slate-200"
            >
              <option value="downloads">{t('addons.sortDownloads')}</option>
              <option value="updated">{t('addons.sortUpdated')}</option>
              <option value="relevance">{t('addons.sortRelevance')}</option>
            </select>
            <button
              onClick={() => void runSearch()}
              disabled={searching}
              className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-60"
            >
              {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              {searching ? t('addons.searching') : t('addons.searchBtn')}
            </button>
          </div>

          {/* Nguồn: dạng tab ngang */}
          <div className="flex flex-wrap gap-1 rounded-xl border border-white/[0.06] bg-slate-900/60 p-1" data-testid="search-source-tabs">
            {(
              [
                ['all', t('addons.allSources'), true],
                ['modrinth', 'Modrinth', true],
                ['hangar', 'Hangar', kindLabel === 'Plugin'],
                ['curseforge', 'CurseForge', true],
              ] as const
            )
              .filter(([, , show]) => show)
              .map(([id, label]) => {
                const locked = id === 'curseforge' && !curseforgeEnabled;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={locked}
                    title={locked ? t('addons.cfNeedsKey') : undefined}
                    onClick={() => setSearchSource(id)}
                    className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      searchSource === id ? 'bg-white/[0.08] text-white shadow' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                    {locked && ' 🔒'}
                  </button>
                );
              })}
          </div>

          {selectedSearch.size > 0 && (
            <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
              <span className="text-emerald-200">{t('addons.selectedResults', { count: selectedSearch.size })}</span>
              <button
                onClick={async () => {
                  const chosen = searchResults.filter((r) => selectedSearch.has(`${r.source}:${r.projectId}`));
                  setSelectedSearch(new Set());
                  for (const item of chosen) {
                    await handleInstallFromProvider(item);
                  }
                }}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-500"
              >
                {t('addons.installAll', { count: selectedSearch.size })}
              </button>
            </div>
          )}

          <div className="flex flex-col gap-4 lg:flex-row">
            {/* Danh sách kết quả: mỗi mod một hàng */}
            <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-white/[0.06] bg-slate-900/40">
              {searching && searchResults.length === 0 && (
                <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t('addons.searching')}
                </div>
              )}
              {!searching && searchResults.length === 0 && (
                <div className="py-16 text-center text-sm text-slate-500">{t('addons.noResults')}</div>
              )}
              {searchResults.map((item) => {
                const key = `${item.source}:${item.projectId}`;
                const picked = selectedSearch.has(key);
                return (
                  <div
                    key={key}
                    data-testid="search-result-row"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        'application/mc-search-item',
                        JSON.stringify({ source: item.source, projectId: item.projectId, title: item.title })
                      );
                    }}
                    className={`group flex items-center gap-4 border-b border-white/[0.05] px-4 py-3.5 transition last:border-b-0 hover:bg-white/[0.03] ${
                      picked ? 'bg-emerald-500/[0.06]' : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={picked}
                      onChange={(e) => {
                        const next = new Set(selectedSearch);
                        if (e.target.checked) next.add(key);
                        else next.delete(key);
                        setSelectedSearch(next);
                      }}
                      className="h-4 w-4 shrink-0 accent-emerald-500"
                    />
                    {item.iconUrl ? (
                      <img src={item.iconUrl} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-xl bg-slate-800 object-cover" />
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-slate-500">
                        <Package className="h-7 w-7" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[15px] font-bold text-white">{item.title}</span>
                        <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                          {item.source}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-slate-400">{item.description}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-300">{item.author}</span>
                        {item.categories.slice(0, 3).map((c) => (
                          <span key={c} className="rounded bg-white/[0.04] px-1.5 py-0.5 capitalize text-slate-400">
                            {c}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <div className="flex items-center gap-2 text-[11px] text-slate-400">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-200">
                          <Download className="h-3 w-3" /> {formatNumber(item.downloads)}
                        </span>
                        {item.updatedAt && (
                          <>
                            <span className="text-slate-600">•</span>
                            <span>{timeAgo(item.updatedAt, lang)}</span>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {item.projectUrl && (
                          <button
                            type="button"
                            onClick={() => void ipc('addons:openProjectPage', item.projectUrl).catch(() => {})}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 text-xs font-medium text-slate-200 hover:bg-white/[0.08]"
                          >
                            <Eye className="h-3.5 w-3.5" /> {t('addons.viewBtn')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleInstallFromProvider(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
                        >
                          <Download className="h-3.5 w-3.5" /> {t('addons.installBtn')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Cột lọc bên phải */}
            <aside className="w-full shrink-0 space-y-4 lg:w-60">
              <div>
                <div className="mb-2 text-xs font-semibold text-slate-300">{t('addons.filterCategory')}</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      data-testid={`search-cat-${c.id}`}
                      onClick={() => setSearchCategory(c.id)}
                      className={`truncate rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                        searchCategory === c.id
                          ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                          : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                      }`}
                    >
                      {t(c.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 text-xs font-semibold text-slate-300">{t('addons.filterFor')}</div>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="rounded-lg bg-white/[0.04] px-2 py-1.5 font-medium capitalize text-slate-200">{server.type}</span>
                  <span className="rounded-lg bg-white/[0.04] px-2 py-1.5 font-medium text-slate-200">{server.mcVersion}</span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">{t('addons.filterForHint')}</p>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-500">
                {tr('addons.dragTip', { tab: <strong>{t('addons.installedTabQuoted')}</strong> })}
              </p>
            </aside>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: PRESETS ==================== */}
      {subTab === 'presets' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {presets.map((p) => (
              <div key={p.id} className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-white">{p.name}</h3>
                    {!p.builtIn && (
                      <button
                        onClick={async () => {
                          await ipc('addons:presets:delete', p.id);
                          await loadPresets();
                        }}
                        className="text-xs text-rose-400 hover:text-rose-300"
                      >
                        {t('files.deleteTip')}
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{p.description}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {p.items.map((it) => (
                      <span key={it.projectId} className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200">
                        {it.name}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  onClick={() => handleInstallPreset(p)}
                  className="mt-4 w-full rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  {t('addons.installPresetBtn', { count: p.items.length })}
                </button>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleCreateCustomPreset}
            className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3"
          >
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Plus className="h-4 w-4 text-emerald-400" /> {t('addons.savePresetTitle')}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="text"
                required
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                placeholder={t('addons.presetNamePlaceholder')}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
              <input
                type="text"
                value={newPresetDesc}
                onChange={(e) => setNewPresetDesc(e.target.value)}
                placeholder={t('addons.presetDescPlaceholder')}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-emerald-500"
              />
            </div>
            <button
              type="submit"
              className="rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-slate-700"
            >
              {t('addons.savePresetBtn')}
            </button>
          </form>
        </div>
      )}

      {/* Changelog Modal before Update */}
      {changelogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">{t('addons.changelogTitle', { ver: changelogModal.latestVersion })}</h3>
            <p className="mt-1 text-xs text-slate-400">
              {changelogModal.fileName} ({changelogModal.currentVersion} → {changelogModal.latestVersion})
            </p>
            <div className="mt-4 max-h-60 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-3.5 text-xs whitespace-pre-wrap text-slate-300">
              {changelogModal.changelog}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">{t('addons.changelogTrashNote')}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setChangelogModal(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => handleApplyUpdate(changelogModal)}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
              >
                {t('addons.updateNow')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Client-Only Warning Confirmation Modal */}
      {pendingWarning && (
        <div
          data-testid="addon-warning-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center gap-2 text-amber-300">
              <AlertTriangle className="h-5 w-5" />
              <h3 className="text-lg font-bold text-white">{t('addons.clientOnlyTitle')}</h3>
            </div>
            <p className="mt-2 text-sm text-slate-300">
              {tr('addons.clientOnlyBody', {
                name: <strong>{pendingWarning.incomingName}</strong>,
                file: pendingWarning.incomingFileName,
              })}
            </p>
            <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              {pendingWarning.compatibility.messages.join(' ')}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                data-testid="addon-warning-cancel"
                onClick={() => handleResolveWarning(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                data-testid="addon-warning-confirm"
                onClick={() => handleResolveWarning(true)}
                className="rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
              >
                {t('addons.continueInstall')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Conflict Modal */}
      {pendingConflict && (
        <div
          data-testid="addon-conflict-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">{t('addons.conflictTitle', { kind: kindLabel })}</h3>
            <p className="mt-2 text-sm text-slate-300">
              {tr('addons.conflictBody', {
                name: <strong>{pendingConflict.incomingName}</strong>,
                file: pendingConflict.incomingFileName,
                existing: <code className="text-amber-300">{pendingConflict.existingFileName}</code>,
              })}
            </p>
            {pendingConflict.compatibility.severity !== 'ok' && (
              <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                {pendingConflict.compatibility.messages.join(' ')}
              </div>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                data-testid="addon-conflict-skip"
                onClick={() => handleResolveConflict('skip')}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('addons.skip')}
              </button>
              <button
                data-testid="addon-conflict-keep"
                onClick={() => handleResolveConflict('keep')}
                className="rounded-lg bg-slate-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-600"
              >
                {t('addons.keepBoth')}
              </button>
              <button
                data-testid="addon-conflict-replace"
                onClick={() => handleResolveConflict('replace')}
                className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                {t('addons.replaceOld')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Addon Detail & Config Editor Modal */}
      {detailFile && (
        <AddonDetailModal
          serverId={server.id}
          fileName={detailFile}
          onClose={() => setDetailFile(null)}
        />
      )}

      {/* Bottom-right Install Queue */}
      <InstallQueueToast
        tasks={queue}
        onClearDone={() => setQueue((prev) => prev.filter((t) => t.status === 'uploading' || t.status === 'processing'))}
        onDismiss={(id) => setQueue((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
