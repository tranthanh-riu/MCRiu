import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cpu,
  FolderOpen,
  Globe,
  Rocket,
  SlidersHorizontal,
  Terminal,
  HardDrive,
  Info,
  Loader2,
  Package,
  Play,
  RotateCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Sparkles,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { ApiError, ipc, onServerEvent } from '../api/client';
import type { ConsoleLine, JavaInstallation, PluginRuntimeError, RamMode, ServerMetrics, ServerStatus, ServerSummary, WsEvent } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { ConsoleView } from '../components/ConsoleView';
import { EulaModal } from '../components/EulaModal';
import { JoinInfoCard } from '../components/JoinInfoCard';
import { AutomationCard } from '../components/AutomationCard';
import { PlayersManager } from '../components/PlayersManager';
import { PropertiesEditor } from '../components/PropertiesEditor';
import { useConfirm } from '../components/ConfirmDialog';
import { useI18n } from '../i18n';

const AddonsManager = lazy(() =>
  import('../components/AddonsManager').then((m) => ({ default: m.AddonsManager }))
);
const WorldsBackupManager = lazy(() =>
  import('../components/WorldsBackupManager').then((m) => ({ default: m.WorldsBackupManager }))
);
const FileManager = lazy(() =>
  import('../components/FileManager').then((m) => ({ default: m.FileManager }))
);

interface ServerDetailPageProps {
  serverId: string;
  onBack: () => void;
  onDeleted: () => void;
  onOpenJavaManager: (requiredMajor?: number) => void;
}

export function ServerDetailPage({ serverId, onBack, onDeleted, onOpenJavaManager }: ServerDetailPageProps) {
  const { t, tr } = useI18n();
  const confirm = useConfirm();
  const [server, setServer] = useState<ServerSummary | null>(null);
  const [status, setStatus] = useState<ServerStatus>('stopped');
  const [metrics, setMetrics] = useState<ServerMetrics>({
    cpuPercent: 0,
    memoryMb: 0,
    maxMemoryMb: 2048,
    onlinePlayers: 0,
    maxPlayers: 20,
    players: [],
    tps: null,
    uptimeSeconds: 0,
  });
  const [logs, setLogs] = useState<ConsoleLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [disablingMod, setDisablingMod] = useState(false);
  const [crashAlert, setCrashAlert] = useState<{
    message: string;
    willAutoRestart: boolean;
    suggestJavaMajor?: number;
    badModId?: string;
  } | null>(null);
  const [pluginErrors, setPluginErrors] = useState<PluginRuntimeError[]>([]);
  const [paperBehindReleases, setPaperBehindReleases] = useState<number | null>(null);
  const [onlineMode, setOnlineMode] = useState<boolean | null>(null);
  const [playitEnabled, setPlayitEnabled] = useState(false);
  const [offlineCollapsed, setOfflineCollapsed] = useState(false);
  const [offlineActionMsg, setOfflineActionMsg] = useState<string | null>(null);
  const [offlineBusy, setOfflineBusy] = useState(false);
  const [addonsInitialSearch, setAddonsInitialSearch] = useState<string>('');
  const [authProtection, setAuthProtection] = useState<{
    protected: boolean;
    pluginName: string | null;
    fileNames: string[];
  }>({ protected: false, pluginName: null, fileNames: [] });
  // Chế độ hỗn hợp đang bật: Paper/Purpur dùng LibreLogin + online-mode=false;
  // Fabric dùng EasyAuth và GIỮ online-mode=true.
  const hybridActive =
    authProtection.protected &&
    (server?.type === 'fabric' ? authProtection.pluginName === 'EasyAuth' : onlineMode === false);
  const [convertingFabric, setConvertingFabric] = useState(false);
  const [fabricSuccess, setFabricSuccess] = useState(false);
  const [hybridBusy, setHybridBusy] = useState(false);
  const [showVanillaHybridModal, setShowVanillaHybridModal] = useState(false);
  const [showDisableHybridModal, setShowDisableHybridModal] = useState(false);
  const [showEula, setShowEula] = useState(false);
  const [showBackupPrompt, setShowBackupPrompt] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteFilesChecked, setDeleteFilesChecked] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<'console' | 'addons' | 'worlds' | 'players' | 'properties' | 'files' | 'settings'>('console');
  // Số mod/plugin đã cài để hiện trên tab (cập nhật khi đổi tab)
  const [addonCount, setAddonCount] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    if (!server || (server.kind && server.kind !== 'local')) return;
    ipc<{ addons: unknown[] }>('addons:list', serverId)
      .then((d) => alive && setAddonCount(d.addons.length))
      .catch(() => alive && setAddonCount(null));
    return () => {
      alive = false;
    };
  }, [serverId, activeTab, server?.kind, !!server]);

  // Edit settings state
  const [editName, setEditName] = useState('');
  const [editMinRam, setEditMinRam] = useState(1024);
  const [editMaxRam, setEditMaxRam] = useState(2048);
  const [editRamMode, setEditRamMode] = useState<RamMode>('balanced');
  const [ramRec, setRamRec] = useState<{
    totalRamMb: number;
    freeRamMb: number;
    reason: string;
    warningLevel: 'none' | 'warn' | 'danger';
    warningMessage: string | null;
  } | null>(null);
  const [editPort, setEditPort] = useState(25565);
  const [editJvmArgs, setEditJvmArgs] = useState('');
  const [editJavaPath, setEditJavaPath] = useState<string>('');
  const [javaInstallations, setJavaInstallations] = useState<JavaInstallation[]>([]);
  const [editAutoRestart, setEditAutoRestart] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const loadServer = async () => {
    try {
      const data = await ipc<{ server: ServerSummary }>('servers:get', serverId);
      setServer(data.server);
      setStatus(data.server.status);
      setMetrics(data.server.metrics);
      if (data.server.paperBehindReleases !== undefined) {
        setPaperBehindReleases(data.server.paperBehindReleases ?? null);
      }
      setEditName(data.server.name);
      setEditMinRam(data.server.minRamMb);
      setEditMaxRam(data.server.maxRamMb);
      setEditRamMode(data.server.ramMode || 'balanced');
      setEditPort(data.server.port);
      setEditJvmArgs(data.server.jvmArgs);
      setEditJavaPath(data.server.javaPath || '');
      setEditAutoRestart(data.server.autoRestart);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    loadServer();
    ipc<{ installations: JavaInstallation[] }>('java:list')
      .then((res) => setJavaInstallations(res.installations))
      .catch(() => {});
    ipc<WsEvent>('servers:snapshot', serverId)
      .then((snap) => {
        if (snap.type === 'init') {
          setStatus(snap.status);
          setLogs(snap.logs.slice(-1000));
          setMetrics(snap.metrics);
          if (snap.pluginErrors) setPluginErrors(snap.pluginErrors);
          if (snap.paperBehindReleases !== undefined) setPaperBehindReleases(snap.paperBehindReleases ?? null);
        }
      })
      .catch(() => {});
    ipc<{ properties: Record<string, string> }>('properties:get', serverId)
      .then((res) => setOnlineMode(res.properties['online-mode'] !== 'false'))
      .catch(() => setOnlineMode(null));
    ipc<{ enabled?: boolean }>('playit:status', serverId)
      .then((st) => setPlayitEnabled(Boolean(st?.enabled)))
      .catch(() => setPlayitEnabled(false));
    ipc<{ protected: boolean; pluginName: string | null; fileNames: string[] }>('servers:authProtection', serverId)
      .then((res) => setAuthProtection(res))
      .catch(() => setAuthProtection({ protected: false, pluginName: null, fileNames: [] }));
  }, [serverId]);

  // Cập nhật trạng thái plugin đăng nhập khi người dùng vừa thao tác ở tab Plugin/Mod
  useEffect(() => {
    if (activeTab === 'addons') return;
    ipc<{ protected: boolean; pluginName: string | null; fileNames: string[] }>('servers:authProtection', serverId)
      .then((res) => setAuthProtection(res))
      .catch(() => {});
  }, [activeTab, serverId]);

  useEffect(() => {
    return onServerEvent(({ serverId: evServerId, event }) => {
      if (evServerId !== serverId) return;
      if (event.type === 'init') {
        setStatus(event.status);
        setLogs(event.logs.slice(-1000));
        setMetrics(event.metrics);
        if (event.pluginErrors) setPluginErrors(event.pluginErrors);
        if (event.paperBehindReleases !== undefined) setPaperBehindReleases(event.paperBehindReleases ?? null);
      } else if (event.type === 'log') {
        setLogs((prev) => [...prev.slice(-999), event.line]);
      } else if (event.type === 'status') {
        setStatus(event.status);
        if (event.status === 'running' || event.status === 'starting') {
          setCrashAlert(null);
        }
        setServer((prev) =>
          prev
            ? {
                ...prev,
                status: event.status,
                installMessage: event.installMessage,
                installProgress: event.installProgress,
                lastError: event.lastError,
              }
            : prev
        );
      } else if (event.type === 'metrics') {
        setMetrics(event.metrics);
      } else if (event.type === 'crash') {
        setCrashAlert({
          message: event.message,
          willAutoRestart: event.willAutoRestart,
          suggestJavaMajor: event.suggestJavaMajor,
          badModId: event.badModId,
        });
      } else if (event.type === 'eula_required') {
        setShowEula(true);
      } else if (event.type === 'plugin_error') {
        setPluginErrors(event.pluginErrors);
      } else if (event.type === 'paper_outdated') {
        setPaperBehindReleases(event.behind);
      }
    });
  }, [serverId]);

  const runAction = async (action: 'start' | 'stop' | 'restart' | 'kill', skipBackupCheck = false) => {
    if (action === 'start' && !skipBackupCheck && server?.importedNeedsBackupPrompt) {
      setShowBackupPrompt(true);
      return;
    }
    setActionBusy(true);
    setError(null);
    try {
      await ipc(`servers:${action}`, serverId);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EULA_REQUIRED') {
        setShowEula(true);
      } else if (err instanceof ApiError && err.code === 'JAVA_MISSING') {
        setError(err.message);
        onOpenJavaManager(err.requiredJava);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmFirstRunBackup = async (doBackup: boolean) => {
    setShowBackupPrompt(false);
    setActionBusy(true);
    setError(null);
    try {
      if (doBackup) {
        await ipc('backups:create', serverId);
      }
      await ipc('servers:clearBackupPrompt', serverId);
      setServer((prev) => (prev ? { ...prev, importedNeedsBackupPrompt: false } : prev));
      await runAction('start', true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setActionBusy(false);
    }
  };

  const handleAcceptEula = async () => {
    setActionBusy(true);
    setError(null);
    try {
      await ipc('servers:eula', serverId);
      setShowEula(false);
      await ipc('servers:start', serverId);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'JAVA_MISSING') {
        setShowEula(false);
        setError(err.message);
        onOpenJavaManager(err.requiredJava);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleReenableOnlineMode = async () => {
    setOfflineBusy(true);
    setError(null);
    setOfflineActionMsg(null);
    try {
      const current = await ipc<{ properties: Record<string, string> }>('properties:get', serverId);
      const nextProps = { ...current.properties, 'online-mode': 'true' };
      await ipc('properties:save', serverId, nextProps);
      setOnlineMode(true);
      setOfflineActionMsg(t('server.offlineReenabledMsg'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOfflineBusy(false);
    }
  };

  const handleConvertToFabric = async () => {
    if (!server) return;
    const ok = await confirm({
      title: t('server.fabricConfirmTitle'),
      message: t('server.fabricConfirmBody'),
      danger: false,
    });
    if (!ok) return;

    if (status === 'running' || status === 'starting' || status === 'stopping') {
      const stopNow = await confirm({
        title: t('server.fabricConfirmTitle'),
        message: t('server.fabricRunningWarn'),
        danger: false,
      });
      if (!stopNow) return;
      setConvertingFabric(true);
      setError(null);
      try {
        await ipc('servers:stop', serverId);
        // Chờ server dừng tối đa 25s
        for (let i = 0; i < 50; i++) {
          await new Promise((r) => setTimeout(r, 500));
          const latest = await ipc<{ server: ServerSummary }>('servers:get', serverId);
          if (latest.server.status === 'stopped' || latest.server.status === 'crashed' || latest.server.status === 'error') {
            break;
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setConvertingFabric(false);
        return;
      }
    }

    setConvertingFabric(true);
    setError(null);
    setFabricSuccess(false);
    try {
      const res = await ipc<{ server: ServerSummary }>('servers:convertToFabric', serverId);
      setServer(res.server);
      setFabricSuccess(true);
      setShowVanillaHybridModal(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConvertingFabric(false);
    }
  };

  const handleEnableHybridMode = async () => {
    if (!server) return;
    if (server.type === 'vanilla') {
      setShowVanillaHybridModal(true);
      return;
    }
    if (server.type === 'forge' || server.type === 'neoforge') {
      setError(t('server.hybridForgeUnsupported'));
      return;
    }
    const ok = await confirm({
      title: t('server.hybridConfirmTitle'),
      message: t('server.hybridConfirmBody'),
      danger: false,
    });
    if (!ok) return;

    setHybridBusy(true);
    setError(null);
    setOfflineActionMsg(null);
    try {
      const res = await ipc<{ server: ServerSummary; authPluginName: string }>('servers:hybrid:enable', serverId);
      setServer(res.server);
      setOnlineMode(false);
      const auth = await ipc<{ protected: boolean; pluginName: string | null; fileNames: string[] }>(
        'servers:authProtection',
        serverId
      );
      setAuthProtection(auth);
      setOfflineActionMsg(t('server.hybridDone', { name: res.authPluginName }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setHybridBusy(false);
    }
  };

  const handleDisableHybridMode = async (removeAuthPlugins: boolean) => {
    setShowDisableHybridModal(false);
    setOfflineBusy(true);
    setError(null);
    setOfflineActionMsg(null);
    try {
      await ipc('servers:hybrid:disable', serverId, removeAuthPlugins);
      setOnlineMode(true);
      const auth = await ipc<{ protected: boolean; pluginName: string | null; fileNames: string[] }>(
        'servers:authProtection',
        serverId
      );
      setAuthProtection(auth);
      setOfflineActionMsg(t('server.hybridDisabledMsg'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOfflineBusy(false);
    }
  };

  const handleSendCommand = (cmd: string) => {
    ipc('servers:command', serverId, cmd).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  useEffect(() => {
    if (activeTab !== 'settings' || !server) return;
    ipc<{
      totalRamMb: number;
      freeRamMb: number;
      reason: string;
      warningLevel: 'none' | 'warn' | 'danger';
      warningMessage: string | null;
    }>('system:ramRecommendation', {
      serverType: server.type,
      selectedMaxRamMb: Number(editMaxRam),
      serverId: server.id,
    })
      .then((res) => setRamRec(res))
      .catch(() => {});
  }, [activeTab, server?.id, server?.type, editMaxRam]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaveMessage(null);
    try {
      const res = await ipc<{ server: ServerSummary }>('servers:update', serverId, {
        name: editName,
        minRamMb: Number(editMinRam),
        maxRamMb: Number(editMaxRam),
        ramMode: editRamMode,
        port: Number(editPort),
        javaPath: editJavaPath.trim() ? editJavaPath.trim() : null,
        jvmArgs: editJvmArgs,
        autoRestart: editAutoRestart,
      });
      setServer(res.server);
      setSaveMessage(t('server.savedMsg'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!server) return;
    if (server.rootDir) {
      setDeleteFilesChecked(false);
      setShowDeleteModal(true);
      return;
    }
    const confirmed = await confirm(t('server.deleteConfirm', { name: server.name }));
    if (!confirmed) return;
    try {
      await ipc('servers:delete', serverId, false);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmInPlaceDelete = async () => {
    if (!server) return;
    if (deleteFilesChecked) {
      const doubleCheck = await confirm(t('server.deleteConfirm2', { dir: server.rootDir || '' }));
      if (!doubleCheck) return;
    }
    try {
      await ipc('servers:delete', serverId, deleteFilesChecked);
      setShowDeleteModal(false);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!server) {
    return (
      <div className="py-12 text-center text-sm text-slate-400">
        {error ? <span className="text-rose-400">{error}</span> : t('server.loading')}
      </div>
    );
  }

  const isActive = status === 'running' || status === 'starting' || status === 'stopping';
  const isRemote = Boolean(server.kind && server.kind !== 'local');
  const caps = server.capabilities || {
    console: 'stream',
    command: true,
    power: 'full',
    files: true,
    metrics: true,
    backup: 'file-by-file',
  };
  const noFullPowerTip = t('dash.noRemotePower');

  return (
    <div className="space-y-5">
      {/* Đường dẫn: Server / tên / tab */}
      <nav className="-mb-2 flex items-center gap-1 text-xs text-slate-500" data-testid="breadcrumb">
        <button type="button" onClick={onBack} className="hover:text-slate-200">
          {t('nav.servers')}
        </button>
        <ChevronRight className="h-3 w-3" />
        <span className="max-w-[240px] truncate text-slate-400">{server.name}</span>
        <ChevronRight className="h-3 w-3" />
        <span className="text-slate-300">{
          {
            console: t('server.tabConsole'),
            addons: server.type === 'paper' || server.type === 'purpur' ? 'Plugin' : 'Mod',
            worlds: t('server.tabWorlds'),
            players: t('server.tabPlayers'),
            properties: t('server.tabProperties'),
            files: t('server.tabFiles'),
            settings: t('server.tabSettings'),
          }[activeTab]
        }</span>
      </nav>

      {/* Top header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            data-testid="back-to-dashboard-btn"
            onClick={onBack}
            className="rounded-xl border border-slate-800 bg-slate-900 p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-white">{server.name}</h1>
              {isRemote && (
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-0.5 text-xs font-semibold text-indigo-300">
                  {t('server.remoteBadge', { host: server.remoteHost || '' })}
                </span>
              )}
              <StatusBadge status={status} />
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              <span className="uppercase font-medium text-slate-300">{server.type}</span> • MC {server.mcVersion} •{' '}
              {t('server.address')}{' '}
              <code className="text-emerald-300">
                {server.remoteHost ? `${server.remoteHost}:${server.port}` : `localhost:${server.port}`}
              </code>
            </p>
          </div>
        </div>

        {/* Nút chính lớn 2 dòng: Bật / Tắt server, bên dưới là Khởi động lại · Buộc tắt */}
        <div className="flex flex-col items-stretch gap-1.5">
          {(() => {
            const typeLabel = server.type.charAt(0).toUpperCase() + server.type.slice(1);
            const ramGb = (server.maxRamMb / 1024).toFixed(server.maxRamMb % 1024 === 0 ? 0 : 1);
            const busyState = status === 'starting' || status === 'stopping' || status === 'installing';
            const running = status === 'running';
            const label = status === 'starting'
              ? t('server.bigStarting')
              : status === 'stopping'
              ? t('server.bigStopping')
              : running
              ? t('server.bigStop')
              : t('server.bigStart');
            const sub = running
              ? t('server.bigRunningSub', { n: String(metrics.onlinePlayers) })
              : `${typeLabel} ${server.mcVersion} · ${ramGb} GB RAM`;
            const disabled = actionBusy || busyState || (running ? !caps.power : caps.power !== 'full');
            const tip = running
              ? !caps.power
                ? noFullPowerTip
                : caps.power === 'stop-only'
                ? t('server.stopRconTip')
                : t('server.stopTip')
              : caps.power !== 'full'
              ? noFullPowerTip
              : t('dash.startTip');
            return (
              <button
                data-testid="big-power-btn"
                onClick={() => runAction(running ? 'stop' : 'start')}
                disabled={disabled}
                title={tip}
                className={`group flex min-w-[220px] flex-col items-center rounded-2xl px-6 py-2.5 shadow-lg transition disabled:cursor-not-allowed ${
                  running
                    ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25 disabled:opacity-60'
                    : busyState
                    ? 'border border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : 'bg-emerald-500 text-emerald-950 shadow-emerald-500/25 hover:bg-emerald-400 disabled:opacity-40'
                }`}
              >
                <span className="inline-flex items-center gap-2 text-base font-extrabold uppercase tracking-wide">
                  {busyState || actionBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : running ? (
                    <Square className="h-4 w-4" fill="currentColor" />
                  ) : (
                    <Play className="h-4 w-4" fill="currentColor" />
                  )}
                  {label}
                </span>
                <span className={`mt-0.5 text-[11px] font-medium ${running ? 'text-rose-300/80' : busyState ? 'text-amber-300/80' : 'text-emerald-950/70'}`}>
                  {sub}
                </span>
              </button>
            );
          })()}
          <div className="grid grid-cols-2 gap-1.5 text-xs">
            <button
              onClick={() => runAction('restart')}
              disabled={actionBusy || status === 'installing' || caps.power !== 'full'}
              title={caps.power !== 'full' ? noFullPowerTip : t('server.restartTip')}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] font-medium text-slate-300 hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCw className="h-3.5 w-3.5" /> {t('server.btnRestart')}
            </button>
            <button
              onClick={async () => {
                if (await confirm(t('server.killConfirm'))) {
                  runAction('kill');
                }
              }}
              disabled={actionBusy || !isActive || caps.power !== 'full'}
              title={caps.power !== 'full' ? noFullPowerTip : t('server.killTip')}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-rose-500/20 bg-rose-500/[0.04] font-medium text-rose-300 hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Skull className="h-3.5 w-3.5" /> {t('server.btnKill')}
            </button>
          </div>
        </div>
      </div>

      {/* Install Progress */}
      {status === 'installing' && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4">
          <div className="flex justify-between text-sm text-sky-200">
            <span>{server.installMessage || t('dash.downloading')}</span>
            <span>{server.installProgress ?? 0}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-sky-500 transition-all"
              style={{ width: `${server.installProgress ?? 0}%` }}
            />
          </div>
        </div>
      )}

      {/* Crash alert */}
      {crashAlert && (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 p-4 text-sm text-rose-200">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            <div>
              <div className="font-semibold">{t('server.crashTitle')}</div>
              <p className="mt-0.5 text-xs text-rose-300">{crashAlert.message}</p>
              {crashAlert.willAutoRestart && (
                <p className="mt-1 text-xs font-medium text-amber-300">{t('server.crashAutoRestart')}</p>
              )}
            </div>
          </div>
          {crashAlert.badModId && (
            <button
              data-testid="crash-disable-mod"
              disabled={disablingMod}
              onClick={async () => {
                const modId = crashAlert.badModId!;
                setDisablingMod(true);
                try {
                  const res = await ipc<{ fileName: string; name: string }>('addons:disableByModId', server.id, modId);
                  setCrashAlert({ message: t('server.crashModDisabled', { name: res.name }), willAutoRestart: false });
                } catch (e) {
                  setCrashAlert({ ...crashAlert, message: e instanceof Error ? e.message : String(e) });
                } finally {
                  setDisablingMod(false);
                }
              }}
              className="shrink-0 rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-60"
            >
              {t('server.crashDisableMod', { mod: crashAlert.badModId })}
            </button>
          )}
          {crashAlert.suggestJavaMajor && (
            <button
              onClick={() => {
                const target = crashAlert.suggestJavaMajor!;
                ipc('java:download', target).catch(() => {});
                onOpenJavaManager(target);
              }}
              className="shrink-0 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              {t('server.tryDownloadJava', { major: crashAlert.suggestJavaMajor })}
            </button>
          )}
        </div>
      )}

      {status === 'error' && server.lastError && !crashAlert && (
        <div
          data-testid="server-error-banner"
          className="flex items-start gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          <div>
            <div className="font-semibold text-rose-300">{t('server.startErrorTitle')}</div>
            <p className="mt-0.5 text-xs text-rose-200">{server.lastError}</p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-300">
          {error}
        </div>
      )}

      {paperBehindReleases && paperBehindReleases > 0 && (
        <div
          data-testid="paper-outdated-notice"
          className="flex items-center gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200"
        >
          <Info className="h-4 w-4 shrink-0 text-sky-400" />
          <span>{t('server.paperOutdated', { count: paperBehindReleases })}</span>
        </div>
      )}

      {offlineActionMsg && (
        <div
          data-testid="offline-reenabled-notice"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{offlineActionMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineActionMsg(null)}
            className="text-emerald-300/80 hover:text-emerald-200"
          >
            {t('common.close')}
          </button>
        </div>
      )}

      {fabricSuccess && (
        <div
          data-testid="fabric-upgrade-success"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200"
        >
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{t('server.fabricDone')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setFabricSuccess(false);
                setActiveTab('addons');
              }}
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
            >
              {t('server.fabricOpenMods')}
            </button>
            <button
              type="button"
              onClick={() => setFabricSuccess(false)}
              className="text-emerald-300/80 hover:text-emerald-200"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      )}

      {hybridActive && (
        <div
          data-testid="offline-mode-protected"
          className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-semibold text-emerald-300">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{t('server.offlineProtected', { name: authProtection.pluginName || 'Login' })}</span>
              </div>
              <p className="pl-6 leading-relaxed text-emerald-200/85">{t('server.offlineProtectedDesc')}</p>
            </div>
            <button
              type="button"
              data-testid="disable-hybrid-btn"
              disabled={offlineBusy}
              onClick={() => setShowDisableHybridModal(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.12] bg-white/[0.05] px-3 text-xs font-medium text-white hover:bg-white/[0.1] disabled:opacity-50"
            >
              {t('server.hybridDisableBtn')}
            </button>
          </div>
        </div>
      )}

      {onlineMode === false && !hybridActive && (
        <div
          data-testid="offline-mode-warning"
          data-playit={playitEnabled ? 'true' : 'false'}
          className={`rounded-2xl border px-4 py-3 text-xs transition-colors ${
            playitEnabled
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className={`h-4 w-4 shrink-0 ${playitEnabled ? 'text-rose-400' : 'text-amber-400'}`} />
              <span>{t('server.offlineWarnTitle')}</span>
              {playitEnabled && (
                <span className="rounded-md bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 ring-1 ring-rose-500/40">
                  {t('server.offlineWarnPlayitBadge')}
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="offline-warning-toggle"
              onClick={() => setOfflineCollapsed((c) => !c)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] opacity-80 hover:bg-white/[0.06] hover:opacity-100 whitespace-nowrap"
            >
              {offlineCollapsed ? (
                <>
                  {t('server.offlineExpand')} <ChevronDown className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  {t('server.offlineCollapse')} <ChevronUp className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>

          {!offlineCollapsed && (
            <div className="mt-2.5 space-y-2.5 pl-6">
              <p className="leading-relaxed opacity-90">
                {t('server.offlineWarnBody')}
                {playitEnabled ? ` ${t('server.offlineWarnPlayit')}` : ''}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="offline-reenable-btn"
                  disabled={offlineBusy}
                  onClick={handleReenableOnlineMode}
                  className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {t('server.offlineReenable')}
                </button>
                {!isRemote && (server.type === 'paper' || server.type === 'purpur' || server.type === 'fabric' || server.type === 'vanilla') && (
                  <button
                    type="button"
                    data-testid="offline-enable-hybrid-btn"
                    disabled={hybridBusy}
                    onClick={handleEnableHybridMode}
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {hybridBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
                    {t('server.hybridEnableShort')}
                  </button>
                )}
                {(server.type === 'paper' || server.type === 'purpur') && (
                  <button
                    type="button"
                    data-testid="offline-find-authme-btn"
                    onClick={() => {
                      setAddonsInitialSearch('AuthMe');
                      setActiveTab('addons');
                    }}
                    className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.12] bg-white/[0.05] px-3 text-xs font-medium text-white hover:bg-white/[0.1]"
                  >
                    <Search className="h-3.5 w-3.5" />
                    {t('server.offlineFindAuthMe')}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live Metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('common.players')}</span>
            <Users className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">
            {metrics.onlinePlayers} <span className="text-sm font-normal text-slate-500">/ {metrics.maxPlayers}</span>
          </div>
        </div>

        <div className="surface p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('server.ramUsage')}</span>
            <HardDrive className="h-4 w-4 text-sky-400" />
          </div>
          <div className="tabular mt-2 text-2xl font-bold text-white">
            {metrics.memoryMb} <span className="text-sm font-normal text-slate-500">/ {server.maxRamMb} MB</span>
          </div>
          {server.ramMode === 'performance' && (
            <div className="mt-1 text-[11px] text-sky-300">
              {t('server.ramReserved', { gb: (server.maxRamMb / 1024).toFixed(1) })}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>CPU</span>
            <Cpu className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{metrics.cpuPercent}%</div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>TPS {server.type === 'paper' || server.type === 'purpur' ? '(Paper/Purpur)' : ''}</span>
            <Activity className="h-4 w-4 text-purple-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white">
            {metrics.tps !== null ? metrics.tps.toFixed(1) : '—'}
          </div>
        </div>
      </div>

      {!isRemote && (
        <JoinInfoCard
          port={server.port}
          serverId={server.id}
          onPlayitEnabledChange={setPlayitEnabled}
          onStartServer={() => runAction('start')}
          onOpenHybrid={handleEnableHybridMode}
          onOpenProperties={() => setActiveTab('properties')}
        />
      )}

      {/* Tabs: có icon + số đếm */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-800">
        {(
          [
            ['console', t('server.tabConsole'), Terminal, null],
            [
              'addons',
              server.type === 'paper' || server.type === 'purpur' ? 'Plugin' : 'Mod',
              Package,
              addonCount !== null && addonCount > 0 ? String(addonCount) : null,
            ],
            ['worlds', t('server.tabWorlds'), Globe, null],
            [
              'players',
              t('server.tabPlayers'),
              Users,
              status === 'running' && metrics.onlinePlayers > 0 ? t('server.tabOnline', { n: String(metrics.onlinePlayers) }) : null,
            ],
            ['properties', t('server.tabProperties'), SlidersHorizontal, null],
            ['files', t('server.tabFiles'), FolderOpen, null],
            ['settings', t('server.tabSettings'), Rocket, null],
          ] as const
        ).map(([id, label, Icon, count]) => (
          <button
            key={id}
            data-testid={`tab-${id}`}
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm font-medium transition ${
              activeTab === id
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
            {count && (
              <span className={`text-xs font-normal ${id === 'players' ? 'text-emerald-400' : 'text-slate-500'}`}>
                ({count})
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Nâng cấp Vanilla -> Fabric & Chế độ hỗn hợp: hiện ở tab Người chơi / Mod cho trang gọn */}
      {!isRemote &&
        (activeTab === 'players' || activeTab === 'addons') &&
        (server.type === 'vanilla' ||
          ((server.type === 'paper' || server.type === 'purpur' || server.type === 'fabric') &&
            !(hybridActive))) && (
        <div className="surface flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          {server.type === 'vanilla' ? (
            <div className="flex flex-1 flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">{t('server.fabricUpgradeBtn')}</div>
                <p className="mt-0.5 text-[11px] text-slate-400">{t('server.fabricUpgradeDesc')}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="convert-to-fabric-btn"
                  disabled={convertingFabric}
                  onClick={handleConvertToFabric}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {convertingFabric ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Package className="h-3.5 w-3.5" />}
                  {t('server.fabricUpgradeBtn')}
                </button>
                <button
                  type="button"
                  data-testid="enable-hybrid-btn"
                  onClick={handleEnableHybridMode}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
                >
                  <Users className="h-3.5 w-3.5" />
                  {t('server.hybridBtn')}
                </button>
              </div>
            </div>
          ) : (
            !(hybridActive) && (
              <div className="flex flex-1 flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-300">{t('server.offlineProtectedDesc')}</div>
                <button
                  type="button"
                  data-testid="enable-hybrid-btn"
                  disabled={hybridBusy}
                  onClick={handleEnableHybridMode}
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-semibold text-slate-200 hover:bg-white/[0.07] disabled:opacity-50"
                >
                  {hybridBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
                  {t('server.hybridBtn')}
                </button>
              </div>
            )
          )}
        </div>
      )}

      {activeTab === 'console' ? (
        <ConsoleView
          serverId={serverId}
          logs={logs}
          disabled={!caps.command || (!isRemote && !isActive)}
          onSendCommand={handleSendCommand}
          onClearLocal={() => setLogs([])}
        />
      ) : activeTab === 'addons' ? (
        <Suspense fallback={<div className="py-10 text-center text-sm text-slate-400">{t('server.loadingTab')}</div>}>
          <AddonsManager
            server={server}
            pluginErrors={pluginErrors}
            onRestartServer={() => runAction('restart')}
            initialSearch={addonsInitialSearch}
            onConsumedInitialSearch={() => setAddonsInitialSearch('')}
          />
        </Suspense>
      ) : activeTab === 'worlds' ? (
        <Suspense fallback={<div className="py-10 text-center text-sm text-slate-400">{t('server.loadingTab')}</div>}>
          <WorldsBackupManager server={server} />
        </Suspense>
      ) : activeTab === 'players' ? (
        <PlayersManager server={server} />
      ) : activeTab === 'properties' ? (
        <PropertiesEditor
          server={server}
          onSaved={(savedProps) => {
            setOnlineMode(savedProps['online-mode'] !== 'false');
            setOfflineActionMsg(null);
          }}
        />
      ) : activeTab === 'files' ? (
        <Suspense fallback={<div className="py-10 text-center text-sm text-slate-400">{t('server.loadingTab')}</div>}>
          <FileManager server={server} />
        </Suspense>
      ) : (
        <div className="space-y-5">
        <form onSubmit={handleSaveSettings} className="space-y-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          {saveMessage && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-300">
              {saveMessage}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('server.displayName')}</label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.port')}</label>
              <input
                type="number"
                value={editPort}
                onChange={(e) => setEditPort(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.minRam')}</label>
              <input
                type="number"
                step={256}
                value={editMinRam}
                onChange={(e) => setEditMinRam(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.maxRam')}</label>
              <input
                type="number"
                step={256}
                value={editMaxRam}
                onChange={(e) => setEditMaxRam(Number(e.target.value))}
                className="tabular w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('server.ramModeLabel')}</label>
            <select
              value={editRamMode}
              onChange={(e) => setEditRamMode(e.target.value as RamMode)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
            >
              <option value="balanced">{t('server.ramBalancedLong')}</option>
              <option value="eco">{t('server.ramEcoLong')}</option>
              <option value="performance">{t('server.ramPerfLong')}</option>
              <option value="custom">{t('server.ramCustomLong')}</option>
            </select>
          </div>

          {ramRec && (
            <div className="space-y-2">
              <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5 text-xs text-slate-400">
                <span className="text-slate-200">{ramRec.reason}</span>{' '}
                {tr('create.hostRam', {
                  total: <span className="tabular text-slate-200">{(ramRec.totalRamMb / 1024).toFixed(1)}</span>,
                  free: <span className="tabular text-slate-200">{(ramRec.freeRamMb / 1024).toFixed(1)}</span>,
                })}
              </div>
              {ramRec.warningLevel !== 'none' && ramRec.warningMessage && (
                <div
                  className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    ramRec.warningLevel === 'danger'
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{ramRec.warningMessage}</span>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('server.javaVersion')}</label>
            <select
              value={editJavaPath}
              onChange={(e) => setEditJavaPath(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
            >
              <option value="">{t('server.javaAuto')}</option>
              {javaInstallations.map((j) => (
                <option key={j.path} value={j.path}>
                  Java {j.majorVersion} ({j.rawVersion}) —{' '}
                  {j.source === 'managed'
                    ? t('server.javaManaged')
                    : j.source === 'launcher'
                    ? t('server.javaLauncher')
                    : t('server.javaSystem')}{' '}
                  ({j.path})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('server.jvmArgs')}</label>
            <input
              type="text"
              value={editJvmArgs}
              onChange={(e) => setEditJvmArgs(e.target.value)}
              placeholder={t('server.jvmArgsPlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 font-mono text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={editAutoRestart}
              onChange={(e) => setEditAutoRestart(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
            />
            {t('server.autoRestartLong')}
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
            <button
              type="button"
              data-testid="delete-server-btn"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm font-medium text-rose-300 hover:bg-rose-500/20"
            >
              <Trash2 className="h-4 w-4" /> {server.rootDir ? t('server.removeOrDelete') : t('server.deleteServer')}
            </button>

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
            >
              <Save className="h-4 w-4" /> {t('server.saveChanges')}
            </button>
          </div>
        </form>

        <AutomationCard serverId={server.id} />
        </div>
      )}

      {showVanillaHybridModal && (
        <div
          data-testid="vanilla-hybrid-modal"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setShowVanillaHybridModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-slate-900 p-6 shadow-2xl animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="border-b border-white/[0.06] pb-3 text-base font-semibold text-white">
              {t('server.hybridVanillaTitle')}
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">{t('server.hybridVanillaBody')}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowVanillaHybridModal(false)}
                className="h-9 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                data-testid="vanilla-hybrid-convert-btn"
                disabled={convertingFabric}
                onClick={() => void handleConvertToFabric()}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {convertingFabric ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Package className="h-3.5 w-3.5" />}
                {t('server.fabricUpgradeBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDisableHybridModal && (
        <div
          data-testid="disable-hybrid-modal"
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setShowDisableHybridModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-slate-900 p-6 shadow-2xl animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="border-b border-white/[0.06] pb-3 text-base font-semibold text-white">
              {t('server.hybridDisableConfirmTitle')}
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              {t('server.hybridDisableConfirmBody', { name: authProtection.pluginName || 'Login' })}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDisableHybridModal(false)}
                className="h-9 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                data-testid="disable-hybrid-keep-btn"
                onClick={() => void handleDisableHybridMode(false)}
                className="h-9 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
              >
                {t('server.hybridDisableKeepPlugin')}
              </button>
              <button
                type="button"
                data-testid="disable-hybrid-remove-btn"
                onClick={() => void handleDisableHybridMode(true)}
                className="h-9 whitespace-nowrap rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
              >
                {t('server.hybridDisableRemovePlugin')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showEula && (
        <EulaModal
          serverName={server.name}
          onAccept={handleAcceptEula}
          onClose={() => setShowEula(false)}
          loading={actionBusy}
        />
      )}

      {showBackupPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">{t('server.backupPromptTitle')}</h3>
            <p className="mt-2 text-sm text-slate-300">
              {tr('server.backupPromptBody', { name: <strong>{server.name}</strong> })}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => handleConfirmFirstRunBackup(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                {t('server.backupPromptSkip')}
              </button>
              <button
                onClick={() => handleConfirmFirstRunBackup(true)}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                {t('server.backupPromptOk')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-white">{t('server.removeTitle')}</h3>
            <p className="mt-2 text-sm text-slate-300">
              {tr('server.removeInPlaceDesc', { name: <strong>{server.name}</strong> })}
            </p>
            <p className="mt-1 rounded-lg bg-slate-950 p-2 font-mono text-xs text-slate-400 break-all">
              {server.rootDir}
            </p>
            <p className="mt-2 text-xs text-emerald-300">
              {tr('server.removeKeepNote', { bold: <strong>{t('server.removeKeepBold')}</strong> })}
            </p>
            <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              <input
                type="checkbox"
                checked={deleteFilesChecked}
                onChange={(e) => setDeleteFilesChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>{t('server.removeAlsoDelete')}</span>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setShowDeleteModal(false)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleConfirmInPlaceDelete}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white ${
                  deleteFilesChecked ? 'bg-rose-600 hover:bg-rose-500' : 'bg-sky-600 hover:bg-sky-500'
                }`}
              >
                {deleteFilesChecked ? t('server.removeDeleteBtn') : t('server.removeKeepBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
