import { useEffect, useState } from 'react';
import logoUrl from '../assets/logo.png';
import {
  ChevronRight,
  Cloud,
  Cpu,
  FolderInput,
  FolderOpen,
  FolderUp,
  Loader2,
  MemoryStick,
  Play,
  Plus,
  RefreshCw,
  Server,
  Square,
  Users,
} from 'lucide-react';
import { ApiError, getPathsFromFiles, ipc } from '../api/client';
import type { ServerSummary } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { EulaModal } from '../components/EulaModal';
import { useT } from '../i18n';
import { FriendAddressChip } from '../components/FriendAddressChip';

// Màu và chữ viết tắt cho từng loại server
const TYPE_STYLE: Record<string, { label: string; short: string; tile: string }> = {
  paper: { label: 'Paper', short: 'Pa', tile: 'from-sky-400 to-sky-600 text-sky-950' },
  purpur: { label: 'Purpur', short: 'Pu', tile: 'from-fuchsia-400 to-purple-600 text-purple-950' },
  vanilla: { label: 'Vanilla', short: 'Va', tile: 'from-emerald-300 to-emerald-600 text-emerald-950' },
  fabric: { label: 'Fabric', short: 'Fa', tile: 'from-amber-200 to-amber-500 text-amber-950' },
  forge: { label: 'Forge', short: 'Fo', tile: 'from-orange-300 to-orange-600 text-orange-950' },
  neoforge: { label: 'NeoForge', short: 'Nf', tile: 'from-orange-400 to-red-600 text-red-950' },
};

function typeStyle(type: string) {
  return TYPE_STYLE[type] || { label: type, short: type.slice(0, 2), tile: 'from-slate-300 to-slate-500 text-slate-900' };
}

interface DashboardPageProps {
  onSelectServer: (id: string) => void;
  onOpenCreate: () => void;
  onOpenImport: (initialPath?: string) => void;
  onOpenRemote: () => void;
  onOpenJavaManager: (requiredMajor?: number) => void;
  refreshTrigger: number;
}

export function DashboardPage({
  onSelectServer,
  onOpenCreate,
  onOpenImport,
  onOpenRemote,
  onOpenJavaManager,
  refreshTrigger,
}: DashboardPageProps) {
  const t = useT();
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [eulaTarget, setEulaTarget] = useState<ServerSummary | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isDraggingImport, setIsDraggingImport] = useState(false);

  const loadServers = async () => {
    try {
      const data = await ipc<{ servers: ServerSummary[] }>('servers:list');
      setServers(data.servers);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadServers();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadServers();
      }
    }, 3000);
    const onVis = () => {
      if (document.visibilityState === 'visible') loadServers();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [refreshTrigger]);

  const handleQuickStart = async (e: React.MouseEvent, srv: ServerSummary) => {
    e.stopPropagation();
    setBusyId(srv.id);
    setError(null);
    try {
      await ipc('servers:start', srv.id);
      await loadServers();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EULA_REQUIRED') {
        setEulaTarget(srv);
      } else if (err instanceof ApiError && err.code === 'JAVA_MISSING') {
        setError(err.message);
        onOpenJavaManager(err.requiredJava);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickStop = async (e: React.MouseEvent, srv: ServerSummary) => {
    e.stopPropagation();
    setBusyId(srv.id);
    try {
      await ipc('servers:stop', srv.id);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAcceptEula = async () => {
    if (!eulaTarget) return;
    setBusyId(eulaTarget.id);
    try {
      await ipc('servers:eula', eulaTarget.id);
      await ipc('servers:start', eulaTarget.id);
      setEulaTarget(null);
      await loadServers();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'JAVA_MISSING') {
        setEulaTarget(null);
        setError(err.message);
        onOpenJavaManager(err.requiredJava);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyId(null);
    }
  };

  const runningCount = servers.filter((s) => s.status === 'running').length;
  const playersOnline = servers.reduce((sum, s) => sum + (s.metrics?.onlinePlayers || 0), 0);

  return (
    <div
      data-testid="dashboard-dropzone"
      className="relative"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingImport(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingImport(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingImport(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingImport(false);
          const paths = getPathsFromFiles(e.dataTransfer.files);
          if (paths[0]) onOpenImport(paths[0]);
        }
      }}
    >
      {isDraggingImport && (
        <div
          data-testid="dashboard-drop-overlay"
          onDragLeave={() => setIsDraggingImport(false)}
          className="fixed inset-0 z-40 m-4 flex flex-col items-center justify-center rounded-3xl border-4 border-dashed border-sky-400 bg-sky-950/80 backdrop-blur-sm pointer-events-none"
        >
          <FolderUp className="h-16 w-16 animate-bounce text-sky-300" />
          <p className="mt-4 text-2xl font-bold text-white">{t('dash.dropTitle')}</p>
          <p className="mt-1 text-sm text-sky-200">{t('dash.dropDesc')}</p>
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-bold tracking-tight text-white">{t('dash.title')}</h1>
          <p className="mt-1 text-sm text-slate-400">{t('dash.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={loadServers}
            title={t('common.refresh')}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07] hover:text-white"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            data-testid="open-remote-btn"
            onClick={onOpenRemote}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 text-sm font-semibold text-indigo-300 hover:bg-indigo-500/20"
          >
            <Cloud className="h-4 w-4" /> {t('dash.remote')}
          </button>
          <button
            data-testid="import-server-btn"
            onClick={() => onOpenImport()}
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 text-sm font-semibold text-sky-300 hover:bg-sky-500/20"
          >
            <FolderInput className="h-4 w-4" /> {t('dash.import')}
          </button>
          <button
            onClick={onOpenCreate}
            data-testid="create-server-btn"
            className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-emerald-950 shadow-glow hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" strokeWidth={2.5} /> {t('dash.create')}
          </button>
        </div>
      </div>

      {servers.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-2.5 text-sm" data-testid="dash-stats">
          <span className="inline-flex items-center gap-2 text-slate-400">
            <Server className="h-4 w-4" />
            <span className="font-semibold text-white">{servers.length}</span> {t('dash.unitServers')}
          </span>
          <span className="inline-flex items-center gap-2 text-slate-400">
            <span className={`h-2 w-2 rounded-full ${runningCount > 0 ? 'animate-pulse bg-emerald-400' : 'bg-slate-600'}`} />
            <span className={`font-semibold ${runningCount > 0 ? 'text-emerald-300' : 'text-white'}`}>{runningCount}</span>{' '}
            {t('dash.unitRunning')}
          </span>
          <span className="inline-flex items-center gap-2 text-slate-400">
            <Users className="h-4 w-4" />
            <span className="font-semibold text-white">{playersOnline}</span> {t('dash.unitPlayers')}
          </span>
        </div>
      )}

      {error && (
        <div className="mt-5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-16 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('dash.loading')}
        </div>
      ) : servers.length === 0 ? (
        <div className="mt-8 flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/[0.1] bg-white/[0.015] px-6 py-20 text-center">
          <img
            src={logoUrl}
            alt=""
            draggable={false}
            className="h-20 w-20 drop-shadow-[0_10px_18px_rgba(85,181,42,0.3)]"
          />
          <h3 className="mt-6 text-lg font-semibold text-white">{t('dash.emptyTitle')}</h3>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-slate-400">{t('dash.emptyDesc')}</p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => onOpenImport()}
              className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-xl border border-sky-500/30 bg-sky-500/10 px-5 text-sm font-semibold text-sky-300 hover:bg-sky-500/20"
            >
              <FolderInput className="h-4 w-4" /> {t('dash.import')}
            </button>
            <button
              onClick={onOpenCreate}
              className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-5 text-sm font-semibold text-emerald-950 shadow-glow hover:bg-emerald-400"
            >
              <Plus className="h-4 w-4" strokeWidth={2.5} /> {t('dash.createFirst')}
            </button>
          </div>
        </div>
      ) : (
        <div data-testid="server-list" className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2 min-[1700px]:grid-cols-3">
          {servers.map((srv) => {
            const isRunning = srv.status === 'running' || srv.status === 'starting';
            const ts = typeStyle(srv.type);
            const ramPct = srv.maxRamMb ? Math.min(100, Math.round((srv.metrics.memoryMb / srv.maxRamMb) * 100)) : 0;
            const busy = busyId === srv.id;
            return (
              <div
                key={srv.id}
                data-testid="server-card"
                data-server-id={srv.id}
                data-server-name={srv.name}
                onClick={() => onSelectServer(srv.id)}
                className={`surface group cursor-pointer p-5 hover:border-white/[0.12] hover:bg-slate-900 ${
                  srv.status === 'running' ? 'ring-1 ring-emerald-500/20' : ''
                }`}
              >
                <div className="flex items-start gap-4">
                  <div
                    className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-sm font-bold shadow-inner ${ts.tile}`}
                  >
                    {ts.short}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold text-white">{srv.name}</h2>
                      {srv.kind && srv.kind !== 'local' && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-300">
                          <Cloud className="h-2.5 w-2.5" /> {t('common.remote')}
                        </span>
                      )}
                      <StatusBadge status={srv.status} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                      <span className="font-medium text-slate-300">{ts.label}</span>
                      <span className="text-slate-600">•</span>
                      <span>{srv.mcVersion}</span>
                      <span className="text-slate-600">•</span>
                      <span className="font-mono text-slate-400">
                        {srv.remoteHost ? `${srv.remoteHost}:${srv.port}` : `localhost:${srv.port}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isRunning ? (
                      <button
                        onClick={(e) => handleQuickStop(e, srv)}
                        disabled={busy}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5" />}
                        {t('common.stop')}
                      </button>
                    ) : (
                      <button
                        onClick={(e) => handleQuickStart(e, srv)}
                        disabled={busy || srv.status === 'installing' || srv.capabilities?.power !== 'full'}
                        title={
                          srv.capabilities?.power !== 'full'
                            ? t('dash.noRemotePower')
                            : t('dash.startTip')
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" fill="currentColor" />
                        )}
                        {t('common.start')}
                      </button>
                    )}
                    <ChevronRight className="h-4 w-4 text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-400" />
                  </div>
                </div>

                {srv.status === 'installing' && (
                  <div className="mt-4">
                    <div className="flex justify-between text-xs text-sky-300">
                      <span className="truncate">{srv.installMessage || t('dash.downloading')}</span>
                      <span className="tabular">{srv.installProgress ?? 0}%</span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className="h-full rounded-full bg-sky-400 transition-all"
                        style={{ width: `${srv.installProgress ?? 0}%` }}
                      />
                    </div>
                  </div>
                )}

                {(!srv.kind || srv.kind === 'local') && (
                  <FriendAddressChip serverId={srv.id} running={srv.status === 'running'} />
                )}

                {srv.rootDir && (
                  <div className="mt-3.5 flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-1.5 text-[11px]">
                    <span className="truncate font-mono text-slate-400" title={srv.rootDir}>
                      {t('dash.inPlace', { path: srv.rootDir })}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        ipc('servers:openDir', srv.id).catch(() => {});
                      }}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-white/[0.06] px-2 py-0.5 font-medium text-sky-300 hover:bg-white/[0.12]"
                    >
                      <FolderOpen className="h-3 w-3" /> {t('common.openFolder')}
                    </button>
                  </div>
                )}

                <div className="mt-5 grid grid-cols-3 gap-4 border-t border-white/[0.06] pt-4 text-xs">
                  <div>
                    <div className="flex items-center gap-1.5 text-slate-500">
                      <Users className="h-3.5 w-3.5" /> {t('common.players')}
                    </div>
                    <div className="tabular mt-1 text-sm font-semibold text-slate-100">
                      {srv.metrics.onlinePlayers}
                      <span className="font-normal text-slate-500"> / {srv.metrics.maxPlayers}</span>
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 text-slate-500">
                      <MemoryStick className="h-3.5 w-3.5" /> RAM
                    </div>
                    <div className="tabular mt-1 text-sm font-semibold text-slate-100">
                      {(srv.metrics.memoryMb / 1024).toFixed(1)}
                      <span className="font-normal text-slate-500"> / {(srv.maxRamMb / 1024).toFixed(1)} GB</span>
                    </div>
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      <div
                        className={`h-full rounded-full transition-all ${ramPct > 85 ? 'bg-amber-400' : 'bg-emerald-400'}`}
                        style={{ width: `${ramPct}%` }}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 text-slate-500">
                      <Cpu className="h-3.5 w-3.5" /> CPU
                    </div>
                    <div className="tabular mt-1 text-sm font-semibold text-slate-100">
                      {srv.metrics.cpuPercent}
                      <span className="font-normal text-slate-500">%</span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {eulaTarget && (
        <EulaModal
          serverName={eulaTarget.name}
          onAccept={handleAcceptEula}
          onClose={() => setEulaTarget(null)}
          loading={busyId === eulaTarget.id}
        />
      )}
    </div>
  );
}
