import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Languages,
  LayoutList,
  Loader2,
  Monitor,
  RefreshCw,
  RotateCw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ipc, onUpdateState, type UpdateState } from '../api/client';
import { LANGS, useI18n, useT } from '../i18n';
import { useConfirm } from '../components/ConfirmDialog';

interface ShortcutStatus {
  supported: boolean;
  desktop: boolean;
  startMenu: boolean;
}

/** Thẻ kiểm tra và cài đặt bản cập nhật MCRiu (song ngữ Việt/Anh) */
function UpdateCard() {
  const t = useT();
  const [state, setState] = useState<UpdateState | null>(null);
  const [installing, setInstalling] = useState(false);
  const [confirmRunning, setConfirmRunning] = useState<number | null>(null);

  useEffect(() => {
    ipc<UpdateState>('app:update:status')
      .then(setState)
      .catch(() => {});
    return onUpdateState(setState);
  }, []);

  useEffect(() => {
    if (confirmRunning === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) setConfirmRunning(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmRunning, installing]);

  const handleCheck = async () => {
    try {
      const next = await ipc<UpdateState>('app:update:check');
      setState(next);
    } catch {
      // Lỗi đã được đồng bộ qua app:update:state
    }
  };

  const handleDownload = async () => {
    try {
      const next = await ipc<UpdateState>('app:update:download');
      setState(next);
    } catch {
      // Lỗi đã được đồng bộ qua app:update:state
    }
  };

  const doInstall = async () => {
    setInstalling(true);
    try {
      await ipc('app:update:install');
    } catch {
      setInstalling(false);
    }
  };

  const handleInstallClick = async () => {
    try {
      const running = await ipc<number>('app:runningCount');
      if (running > 0) {
        setConfirmRunning(running);
        return;
      }
    } catch {
      // ignore
    }
    await doInstall();
  };

  const isChecking = state?.status === 'checking';
  const isDownloading = state?.status === 'downloading';

  return (
    <div className="surface space-y-4 p-6" data-testid="update-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">{t('update.title')}</h2>
          <p className="mt-0.5 text-xs text-slate-400 tabular" data-testid="update-current-version">
            {t('update.current', { version: state?.currentVersion || '...' })}
          </p>
        </div>

        {state?.supported && (
          <button
            type="button"
            onClick={handleCheck}
            disabled={isChecking || isDownloading || installing}
            data-testid="update-check-btn"
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-semibold text-slate-200 hover:bg-white/[0.07] disabled:opacity-40"
          >
            {isChecking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t('update.check')}
          </button>
        )}
      </div>

      {state && !state.supported && (
        <p className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs text-slate-400">
          {t('update.devOnly')}
        </p>
      )}

      {state?.supported && state.status === 'checking' && (
        <p className="flex items-center gap-2 text-xs text-sky-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('update.checking')}
        </p>
      )}

      {state?.supported && state.status === 'up-to-date' && (
        <p className="flex items-center gap-2 text-xs text-emerald-400">
          <CheckCircle2 className="h-4 w-4" />
          {t('update.upToDate')}
        </p>
      )}

      {state?.supported && state.status === 'error' && (
        <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
          {t('update.error')}
        </p>
      )}

      {state?.supported && (state.status === 'available' || state.status === 'downloading' || state.status === 'downloaded') && (
        <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold text-emerald-300 tabular" data-testid="update-status-text">
              {state.status === 'available' && t('update.available', { version: state.version || '' })}
              {state.status === 'downloading' && t('update.downloading', { percent: state.percent ?? 0 })}
              {state.status === 'downloaded' && t('update.ready', { version: state.version || '' })}
            </div>

            {state.status === 'available' && (
              <button
                type="button"
                onClick={handleDownload}
                data-testid="update-download-btn"
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
                {t('update.download')}
              </button>
            )}

            {state.status === 'downloaded' && (
              <button
                type="button"
                onClick={handleInstallClick}
                disabled={installing}
                data-testid="update-install-btn"
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 shadow-glow hover:bg-emerald-400 disabled:opacity-60"
              >
                {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
                {installing ? t('update.installing') : t('update.installNow')}
              </button>
            )}
          </div>

          {state.status === 'downloading' && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                style={{ width: `${state.percent ?? 0}%` }}
              />
            </div>
          )}

          {state.releaseNotes && (
            <div className="rounded-lg border border-white/[0.06] bg-slate-950/60 p-3">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t('update.notes')}
              </div>
              <p className="whitespace-pre-line text-xs leading-relaxed text-slate-300">{state.releaseNotes}</p>
            </div>
          )}
        </div>
      )}

      {confirmRunning !== null && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !installing) setConfirmRunning(null);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-slate-900 p-6 shadow-2xl">
            <h3 className="border-b border-white/[0.06] pb-3 text-base font-semibold text-white">
              {t('update.confirmTitle')}
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              {t('update.confirmRunning', { count: confirmRunning })}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={installing}
                onClick={() => setConfirmRunning(null)}
                className="h-9 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 text-xs font-medium text-slate-200 hover:bg-white/[0.07] disabled:opacity-40"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={installing}
                onClick={doInstall}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-60"
              >
                {installing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('update.confirmOk')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Tạo lại lối tắt mở app ngoài Desktop / trong Start menu (bộ cài đã tạo sẵn, dùng khi lỡ xoá) */
function ShortcutCard() {
  const t = useT();
  const [status, setStatus] = useState<ShortcutStatus | null>(null);
  const [busy, setBusy] = useState<'desktop' | 'startMenu' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    ipc<ShortcutStatus>('app:shortcuts:get')
      .then(setStatus)
      .catch(() => setStatus({ supported: false, desktop: false, startMenu: false }));
  }, []);

  const create = async (where: 'desktop' | 'startMenu') => {
    setBusy(where);
    setMsg(null);
    try {
      setStatus(await ipc<ShortcutStatus>('app:shortcuts:create', where));
      setMsg({
        ok: true,
        text: where === 'desktop' ? t('shortcut.createdDesktop') : t('shortcut.createdStartMenu'),
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const rows: { key: 'desktop' | 'startMenu'; icon: React.ReactNode; title: string; desc: string }[] = [
    {
      key: 'desktop',
      icon: <Monitor className="h-5 w-5" />,
      title: t('shortcut.desktop'),
      desc: t('shortcut.desktopDesc'),
    },
    {
      key: 'startMenu',
      icon: <LayoutList className="h-5 w-5" />,
      title: t('shortcut.startMenu'),
      desc: t('shortcut.startMenuDesc'),
    },
  ];

  return (
    <div className="surface space-y-4 p-6">
      <div>
        <h2 className="text-sm font-semibold text-white">{t('shortcut.title')}</h2>
        <p className="mt-0.5 text-xs text-slate-400">{t('shortcut.desc')}</p>
      </div>

      {status && !status.supported && (
        <p className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-xs text-slate-400">
          {t('shortcut.unsupported')}
        </p>
      )}

      {rows.map((r) => {
        const has = status?.[r.key] ?? false;
        return (
          <div key={r.key} className="flex items-center gap-3 border-t border-white/[0.06] pt-4 first:border-0 first:pt-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-slate-300">
              {r.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                {r.title}
                {has && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" /> {t('shortcut.exists')}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-400">{r.desc}</p>
            </div>
            <button
              type="button"
              disabled={!status?.supported || busy !== null}
              onClick={() => create(r.key)}
              data-testid={`shortcut-${r.key}`}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-40 ${
                has
                  ? 'border border-white/[0.08] bg-white/[0.03] text-slate-200 hover:bg-white/[0.07]'
                  : 'bg-emerald-500 text-emerald-950 hover:bg-emerald-400'
              }`}
            >
              {busy === r.key && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {has ? t('shortcut.recreate') : t('shortcut.create')}
            </button>
          </div>
        );
      })}

      {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{msg.text}</p>}
    </div>
  );
}

export function SettingsPage() {
  const { lang, setLang, t } = useI18n();
  const confirm = useConfirm();
  const [minimizeToTray, setMinimizeToTray] = useState(true);
  const [hardwareAcceleration, setHardwareAcceleration] = useState(false);
  const [curseforgeApiKey, setCurseforgeApiKey] = useState('');
  const [hasCurseforgeKey, setHasCurseforgeKey] = useState(false);
  const [cfTesting, setCfTesting] = useState(false);
  const [cfDeleting, setCfDeleting] = useState(false);
  const [cfTestResult, setCfTestResult] = useState<'ok' | 'invalid' | 'network' | 'empty' | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ipc<{
      minimizeToTray: boolean;
      hardwareAcceleration?: boolean;
      curseforgeApiKey: string;
      hasCurseforgeKey?: boolean;
      dataDir: string;
    }>('system:settings:get')
      .then((res) => {
        setMinimizeToTray(res.minimizeToTray);
        setHardwareAcceleration(Boolean(res.hardwareAcceleration));
        setCurseforgeApiKey(res.curseforgeApiKey || '');
        setHasCurseforgeKey(Boolean(res.hasCurseforgeKey || res.curseforgeApiKey));
        setDataDir(res.dataDir || '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedMsg(null);
    setError(null);
    try {
      const res = await ipc<{ hasCurseforgeKey?: boolean }>('system:settings:update', {
        minimizeToTray,
        hardwareAcceleration,
        curseforgeApiKey,
      });
      const hasKey = Boolean(res?.hasCurseforgeKey);
      setHasCurseforgeKey(hasKey);
      setCurseforgeApiKey(hasKey ? '••••••••' : '');
      setSavedMsg(t('settings.saved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestCurseforgeKey = async () => {
    setCfTesting(true);
    setCfTestResult(null);
    setError(null);
    try {
      const res = await ipc<{ status: 'ok' | 'invalid' | 'network' | 'empty' }>(
        'system:curseforge:testKey',
        curseforgeApiKey
      );
      setCfTestResult(res.status);
    } catch {
      setCfTestResult('network');
    } finally {
      setCfTesting(false);
    }
  };

  const handleDeleteCurseforgeKey = async () => {
    const ok = await confirm({
      title: t('settings.cfDeleteConfirmTitle'),
      message: t('settings.cfDeleteConfirmMsg'),
      confirmText: t('settings.cfDelete'),
      danger: true,
    });
    if (!ok) return;
    setCfDeleting(true);
    setSavedMsg(null);
    setError(null);
    setCfTestResult(null);
    try {
      await ipc('system:curseforge:deleteKey');
      setCurseforgeApiKey('');
      setHasCurseforgeKey(false);
      setSavedMsg(t('settings.cfDeleted'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCfDeleting(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-[28px] font-bold tracking-tight text-white">{t('settings.title')}</h1>
        <p className="mt-1 text-sm text-slate-400">{t('settings.subtitle')}</p>
      </div>

      {/* Ô chọn ngôn ngữ ở đầu trang — áp dụng ngay */}
      <div className="surface flex flex-wrap items-center justify-between gap-4 p-5" data-testid="language-card">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <Languages className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white">{t('settings.language')}</div>
            <p className="mt-0.5 text-xs text-slate-400">{t('settings.languageDesc')}</p>
          </div>
        </div>
        <div className="inline-flex rounded-xl border border-white/[0.08] bg-slate-950/70 p-1">
          {LANGS.map((opt) => (
            <button
              key={opt.code}
              type="button"
              data-testid={`lang-${opt.code}`}
              onClick={() => setLang(opt.code)}
              className={`h-8 whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                lang === opt.code
                  ? 'bg-emerald-500 text-emerald-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-300">{error}</div>
      )}
      {savedMsg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-300">
          {savedMsg}
        </div>
      )}

      <form onSubmit={handleSave} className="surface space-y-5 p-6">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <label className="flex flex-1 cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-white">{t('settings.tray')}</div>
              <p className="mt-0.5 text-xs text-slate-400">{t('settings.trayDesc')}</p>
            </div>
            <input
              type="checkbox"
              checked={minimizeToTray}
              onChange={(e) => setMinimizeToTray(e.target.checked)}
              className="h-5 w-5 rounded border-slate-600 bg-slate-950 text-emerald-500"
            />
          </label>
        </div>

        <div className="flex items-start gap-3 border-t border-white/[0.06] pt-4">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-slate-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <label className="flex flex-1 cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-white">{t('settings.gpu')}</div>
              <p className="mt-0.5 text-xs text-slate-400">{t('settings.gpuDesc')}</p>
            </div>
            <input
              type="checkbox"
              checked={hardwareAcceleration}
              onChange={(e) => setHardwareAcceleration(e.target.checked)}
              className="h-5 w-5 rounded border-slate-600 bg-slate-950 text-emerald-500"
            />
          </label>
        </div>

        <div className="rounded-xl border border-white/[0.06] bg-slate-950/60 p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-400">{t('settings.dataDir')}</div>
              <div className="mt-1 truncate font-mono text-xs text-slate-200" title={dataDir}>
                {dataDir}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{t('settings.dataDirDesc')}</p>
            </div>
            <button
              type="button"
              onClick={() => ipc('system:openDataDir')}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
            >
              <FolderOpen className="h-3.5 w-3.5" /> {t('common.openFolder')}
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.06] bg-slate-950/60 p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white">{t('settings.diagTitle')}</div>
              <p className="mt-0.5 text-xs text-slate-400">{t('settings.diagDesc')}</p>
            </div>
            <button
              type="button"
              data-testid="export-diagnostics"
              onClick={() => void ipc('system:exportDiagnostics')}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
            >
              <FolderOpen className="h-3.5 w-3.5" /> {t('settings.diagBtn')}
            </button>
          </div>
        </div>

        <div className="space-y-2.5">
          <label className="block text-sm font-medium text-slate-300">{t('settings.cfKey')}</label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              data-testid="cf-key-input"
              value={curseforgeApiKey}
              onChange={(e) => {
                setCurseforgeApiKey(e.target.value);
                setCfTestResult(null);
              }}
              placeholder={t('settings.cfKeyPlaceholder')}
              className="min-w-[220px] flex-1 rounded-xl border border-white/[0.08] bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-500"
            />
            <button
              type="button"
              data-testid="cf-test-btn"
              disabled={cfTesting || (!hasCurseforgeKey && !curseforgeApiKey.trim())}
              onClick={handleTestCurseforgeKey}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-medium text-slate-200 hover:bg-white/[0.07] disabled:opacity-40"
            >
              {cfTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              {t('settings.cfTest')}
            </button>
            {(hasCurseforgeKey || curseforgeApiKey.trim().length > 0) && (
              <button
                type="button"
                data-testid="cf-delete-btn"
                disabled={cfDeleting}
                onClick={handleDeleteCurseforgeKey}
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
              >
                {cfDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {t('settings.cfDelete')}
              </button>
            )}
          </div>

          {cfTestResult && (
            <div
              data-testid="cf-test-result"
              data-status={cfTestResult}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                cfTestResult === 'ok'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : cfTestResult === 'invalid'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              {cfTestResult === 'ok' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {cfTestResult === 'ok' && t('settings.cfTestOk')}
                {cfTestResult === 'invalid' && t('settings.cfTestInvalid')}
                {cfTestResult === 'network' && t('settings.cfTestNetwork')}
                {cfTestResult === 'empty' && t('settings.cfTestEmpty')}
              </span>
            </div>
          )}

          <p className="text-xs text-slate-400">{t('settings.cfGuide')}</p>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              data-testid="cf-link-console"
              onClick={() => void ipc('system:curseforge:openLink', 'console')}
              className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 hover:underline whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('settings.cfLinkConsole')}
            </button>
            <button
              type="button"
              data-testid="cf-link-docs"
              onClick={() => void ipc('system:curseforge:openLink', 'docs')}
              className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 hover:underline whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('settings.cfLinkDocs')}
            </button>
          </div>
          <p className="text-xs text-slate-500">{t('settings.cfKeyDesc')}</p>
        </div>

        <button
          type="submit"
          className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-xl bg-emerald-500 px-5 text-sm font-semibold text-emerald-950 hover:bg-emerald-400"
        >
          <Save className="h-4 w-4" /> {t('settings.save')}
        </button>
      </form>

      <UpdateCard />
      <ShortcutCard />
    </div>
  );
}
