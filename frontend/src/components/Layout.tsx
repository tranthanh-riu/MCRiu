import React, { useEffect, useState } from 'react';
import { Coffee, LayoutGrid, Loader2, MonitorDown, Power, Settings, X } from 'lucide-react';
import logoUrl from '../assets/logo.png';
import { ipc, onUpdateState, type UpdateState } from '../api/client';
import { useT } from '../i18n';

/** Hộp thoại xác nhận thoát hẳn app (dừng an toàn mọi server đang chạy trước khi thoát) */
function QuitDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [running, setRunning] = useState<number | null>(null);
  const [quitting, setQuitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ipc<number>('app:runningCount').then(setRunning).catch(() => setRunning(0));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !quitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, quitting]);

  const quit = async () => {
    setQuitting(true);
    setError(null);
    try {
      await ipc('app:quit');
    } catch (e) {
      setQuitting(false);
      setError((e as Error).message || t('quit.failed'));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !quitting) onClose();
      }}
    >
      <div className="surface w-full max-w-sm animate-fade-in p-6" role="dialog" aria-modal="true" aria-labelledby="quit-title">
        <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-500/10 text-rose-400">
          <Power className="h-5 w-5" />
        </div>
        <h2 id="quit-title" className="text-lg font-semibold text-white">
          {t('quit.title')}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          {running === null
            ? t('quit.checking')
            : running > 0
              ? t('quit.running', { count: running })
              : t('quit.idle')}
        </p>
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={quitting}
            className="rounded-xl px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5 disabled:opacity-40"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={quit}
            disabled={quitting || running === null}
            className="flex items-center gap-2 rounded-xl bg-rose-500 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-400 disabled:opacity-60"
          >
            {quitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {quitting ? (running ? t('quit.stopping') : t('quit.quitting')) : t('quit.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

interface LayoutProps {
  activeNav: 'dashboard' | 'settings' | 'server';
  onNavigate: (page: 'dashboard' | 'settings') => void;
  onOpenJava: () => void;
  children: React.ReactNode;
}

function NavItem({
  active,
  icon,
  label,
  badge,
  onClick,
}: {
  active?: boolean;
  icon: React.ReactNode;
  label: string;
  badge?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`group relative flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium ${
        active
          ? 'bg-white/[0.06] text-white'
          : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
      }`}
    >
      <span
        className={`absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-emerald-400 transition-opacity ${
          active ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <span className={active ? 'text-emerald-400' : 'text-slate-500 group-hover:text-slate-300'}>{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {badge && <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />}
    </button>
  );
}

export function Layout({ activeNav, onNavigate, onOpenJava, children }: LayoutProps) {
  const t = useT();
  const [showQuit, setShowQuit] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);
  const [trayTipHidden, setTrayTipHidden] = useState(() => localStorage.getItem('mcriu.trayTipHidden') === '1');

  useEffect(() => {
    const apply = (s: UpdateState) => {
      setHasUpdate(s.status === 'available' || s.status === 'downloaded');
    };
    ipc<UpdateState>('app:update:status').then(apply).catch(() => {});
    return onUpdateState(apply);
  }, []);
  return (
    <div className="flex min-h-screen text-slate-100">
      {showQuit && <QuitDialog onClose={() => setShowQuit(false)} />}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-white/[0.06] bg-slate-950/80 md:flex">
        <div className="flex items-center gap-3 px-5 pb-5 pt-6">
          <img src={logoUrl} alt="" draggable={false} className="h-10 w-10 shrink-0 drop-shadow-[0_6px_10px_rgba(85,181,42,0.35)]" />
          <div>
            <div className="text-[15px] font-bold tracking-tight text-white">MC RIU</div>
            <div className="text-xs text-slate-500">{t('nav.subtitle')}</div>
          </div>
        </div>

        <div className="px-5 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-600">{t('nav.section')}</div>
        <nav className="space-y-1 px-3">
          <NavItem
            active={activeNav === 'dashboard' || activeNav === 'server'}
            icon={<LayoutGrid className="h-[18px] w-[18px]" />}
            label={t('nav.servers')}
            onClick={() => onNavigate('dashboard')}
          />
          <NavItem icon={<Coffee className="h-[18px] w-[18px]" />} label={t('nav.java')} onClick={onOpenJava} />
          <NavItem
            active={activeNav === 'settings'}
            icon={<Settings className="h-[18px] w-[18px]" />}
            label={t('nav.settings')}
            badge={hasUpdate}
            onClick={() => onNavigate('settings')}
          />
        </nav>

        <div className="mt-auto space-y-2 p-4">
          {!trayTipHidden && (
            <div className="relative flex gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 pr-7" data-testid="tray-tip">
              <MonitorDown className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <p className="text-xs leading-relaxed text-slate-400">
                {t('nav.trayTip')}
              </p>
              <button
                type="button"
                title={t('nav.hideTip')}
                onClick={() => {
                  localStorage.setItem('mcriu.trayTipHidden', '1');
                  setTrayTipHidden(true);
                }}
                className="absolute right-1.5 top-1.5 rounded-md p-1 text-slate-500 hover:bg-white/[0.06] hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          <button
            onClick={() => setShowQuit(true)}
            className="group flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-400 hover:bg-rose-500/10 hover:text-rose-300"
          >
            <Power className="h-[18px] w-[18px] text-slate-500 group-hover:text-rose-400" />
            {t('nav.quit')}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-white/[0.06] bg-slate-950/80 px-4 py-3 md:hidden">
          <button onClick={() => onNavigate('dashboard')} className="flex items-center gap-2.5 font-bold text-white">
            <img src={logoUrl} alt="" draggable={false} className="h-7 w-7" /> MC RIU
          </button>
          <div className="flex items-center gap-1">
            <button onClick={onOpenJava} className="rounded-lg p-2 text-slate-400 hover:bg-white/5" title={t('nav.java')}>
              <Coffee className="h-4 w-4" />
            </button>
            <button
              onClick={() => onNavigate('settings')}
              className="relative rounded-lg p-2 text-slate-400 hover:bg-white/5"
              title={t('nav.settings')}
            >
              <Settings className="h-4 w-4" />
              {hasUpdate && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-400" />}
            </button>
            <button
              onClick={() => setShowQuit(true)}
              className="rounded-lg p-2 text-slate-400 hover:bg-rose-500/10 hover:text-rose-300"
              title={t('nav.quit')}
            >
              <Power className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1800px] flex-1 animate-fade-in px-5 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
