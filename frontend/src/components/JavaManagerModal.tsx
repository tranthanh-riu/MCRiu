import { useEffect, useState } from 'react';
import { Coffee, Download, Info, Loader2, RefreshCw, Trash2, X } from 'lucide-react';
import { ipc } from '../api/client';
import type { JavaDownloadStatus, JavaInstallation } from '../types';
import { useI18n } from '../i18n';
import { useConfirm } from './ConfirmDialog';

interface JavaManagerModalProps {
  onClose: () => void;
  highlightMajor?: number;
}

export function JavaManagerModal({ onClose, highlightMajor }: JavaManagerModalProps) {
  const { t, tr } = useI18n();
  const confirm = useConfirm();
  const [installations, setInstallations] = useState<JavaInstallation[]>([]);
  const [downloads, setDownloads] = useState<JavaDownloadStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadJava = async () => {
    try {
      const data = await ipc<{ installations: JavaInstallation[]; downloads: JavaDownloadStatus[] }>('java:list');
      setInstallations(data.installations);
      setDownloads(data.downloads);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadJava();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadJava();
      }
    }, 2000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const [rescanning, setRescanning] = useState(false);
  const handleRescan = async () => {
    setRescanning(true);
    await loadJava();
    setRescanning(false);
  };

  const handleDownload = async (major: number) => {
    setError(null);
    try {
      await ipc('java:download', major);
      await loadJava();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const getDownloadFor = (major: number) => downloads.find((d) => d.majorVersion === major);
  // Ưu tiên bản app tự tải (có thể gỡ/tải lại), sau đó tới bản của launcher / hệ thống
  const getExact = (major: number) =>
    installations.find((j) => j.majorVersion === major && j.source === 'managed') ||
    installations.find((j) => j.majorVersion === major) ||
    null;
  const getNewerCompatible = (major: number) => {
    if (major < 17) return null;
    return (
      installations
        .filter((j) => j.majorVersion > major)
        .sort((a, b) => a.majorVersion - b.majorVersion)[0] || null
    );
  };

  const sourceLabel = (src: JavaInstallation['source']) =>
    src === 'managed' ? t('java.srcManaged') : src === 'launcher' ? t('java.srcLauncher') : t('java.srcSystem');

  const sourceChip = (src: JavaInstallation['source']) =>
    src === 'managed'
      ? 'bg-sky-500/10 text-sky-300 ring-sky-500/20'
      : src === 'launcher'
      ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/20'
      : 'bg-white/[0.04] text-slate-300 ring-white/10';

  const MC_RANGE: Record<number, string> = {
    25: t('java.mc25'),
    21: t('java.mc21'),
    17: t('java.mc17'),
    8: t('java.mc8'),
  };

  const formatSizeMb = (bytes?: number) => {
    if (!bytes) return '';
    return `${Math.round(bytes / 1024 / 1024)} MB`;
  };

  const handleUninstall = async (j: JavaInstallation) => {
    const ok = await confirm(
      t('java.uninstallConfirm', { major: j.majorVersion, raw: j.rawVersion, size: formatSizeMb(j.sizeBytes) })
    );
    if (!ok) return;
    setError(null);
    try {
      await ipc('java:delete', j.path);
      await loadJava();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] px-6 py-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/20">
              <Coffee className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Java</h2>
              <p className="mt-0.5 text-sm text-slate-400">{t('java.subtitle')}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            title={t('java.closeEsc')}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 py-5">
          {error && (
            <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
              {error}
            </div>
          )}

          {/* Các bản Java theo phiên bản Minecraft */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[25, 21, 17, 8].map((major) => {
              const exact = getExact(major);
              const newerCompat = !exact ? getNewerCompatible(major) : null;
              const dl = getDownloadFor(major);
              const isBusy = Boolean(dl && (dl.status === 'downloading' || dl.status === 'extracting'));
              const isHighlighted = highlightMajor === major;

              let statusDot = 'bg-slate-500';
              let statusText = t('java.notFound');
              let statusDetail = t('java.downloadWhenNeeded');
              if (exact) {
                statusDot = 'bg-emerald-400';
                statusText = t('java.ready');
                statusDetail = `${exact.rawVersion} · ${sourceLabel(exact.source)}`;
              } else if (newerCompat) {
                statusDot = 'bg-sky-400';
                statusText = t('java.useNewer', { major: newerCompat.majorVersion });
                statusDetail = t('java.newerWorks');
              }

              return (
                <div
                  key={major}
                  className={`flex flex-col rounded-xl border p-4 ${
                    isHighlighted
                      ? 'border-amber-500/50 bg-amber-500/[0.06] ring-1 ring-amber-500/30'
                      : 'border-white/[0.06] bg-white/[0.02]'
                  }`}
                >
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs font-medium uppercase tracking-wider text-slate-500">Java</span>
                    <span className="tabular text-3xl font-bold leading-none text-white">{major}</span>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400">{MC_RANGE[major]}</p>

                  <div className="mt-4 min-h-[40px]">
                    {isBusy && dl ? (
                      <>
                        <div className="flex justify-between text-[11px] text-slate-300">
                          <span>{dl.status === 'extracting' ? t('java.extracting') : t('java.downloading')}</span>
                          <span className="tabular">{dl.progress}%</span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${dl.progress}%` }} />
                        </div>
                      </>
                    ) : dl?.status === 'error' ? (
                      <p className="text-[11px] leading-snug text-rose-300" title={dl.message}>
                        {t('java.downloadFailed')}
                      </p>
                    ) : (
                      <>
                        <div className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
                          <span className={`h-2 w-2 rounded-full ${statusDot}`} />
                          {statusText}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-500" title={statusDetail}>
                          {statusDetail}
                        </p>
                      </>
                    )}
                  </div>

                  <div className="mt-auto pt-3">
                    {exact && exact.source !== 'managed' ? (
                      <div className="flex h-8 items-center text-[11px] text-slate-500">{t('java.noNeedDownload')}</div>
                    ) : (
                      <button
                        onClick={() => handleDownload(major)}
                        disabled={isBusy}
                        className={`flex h-8 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold disabled:opacity-50 ${
                          !exact && !newerCompat
                            ? 'bg-emerald-500 text-emerald-950 hover:bg-emerald-400'
                            : 'border border-white/[0.08] bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]'
                        }`}
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {isBusy
                          ? t('java.downloadingShort')
                          : exact
                          ? t('java.redownload')
                          : newerCompat
                          ? t('java.downloadOwn')
                          : t('java.download')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Danh sách Java tìm thấy trên máy */}
          <div className="mt-7">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-200">
                {t('java.installedTitle')}
                {!loading && <span className="ml-1.5 font-normal text-slate-500">({installations.length})</span>}
              </h3>
              <button
                onClick={handleRescan}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-white/[0.05] hover:text-white"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? 'animate-spin' : ''}`} /> {t('java.rescan')}
              </button>
            </div>

            <div className="mt-3 overflow-hidden rounded-xl border border-white/[0.06]">
              {loading ? (
                <p className="flex items-center gap-2 p-4 text-sm text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t('java.scanning')}
                </p>
              ) : installations.length === 0 ? (
                <p className="p-4 text-sm text-slate-400">
                  {tr('java.emptyPrefix', { btn: <span className="font-medium text-slate-200">{t('java.download')}</span> })}
                </p>
              ) : (
                installations.map((j, i) => (
                  <div
                    key={j.path}
                    className={`flex items-center gap-3.5 px-4 py-3 ${i > 0 ? 'border-t border-white/[0.05]' : ''}`}
                  >
                    <div className="tabular flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-sm font-bold text-slate-100">
                      {j.majorVersion}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-slate-100">Java {j.rawVersion}</span>
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ring-1 ${sourceChip(j.source)}`}>
                          {sourceLabel(j.source)}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500" title={j.path}>
                        {j.path}
                      </p>
                    </div>
                    {j.source === 'managed' && (
                      <div className="flex shrink-0 items-center gap-2">
                        {j.sizeBytes ? (
                          <span className="tabular text-[11px] text-slate-500">{formatSizeMb(j.sizeBytes)}</span>
                        ) : null}
                        <button
                          onClick={() => handleUninstall(j)}
                          title={t('java.uninstallTip')}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="mt-5 flex gap-2.5 rounded-xl bg-white/[0.02] px-4 py-3 text-xs leading-relaxed text-slate-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
            <p>{t('java.note')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
