import { useEffect } from 'react';
import { ExternalLink, ShieldCheck, X } from 'lucide-react';
import { useI18n } from '../i18n';

interface EulaModalProps {
  serverName: string;
  onAccept: () => void;
  onClose: () => void;
  loading?: boolean;
}

export function EulaModal({ serverName, onAccept, onClose, loading }: EulaModalProps) {
  const { t, tr } = useI18n();
  // Esc để đóng (trừ khi đang xử lý)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, loading]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">{t('eula.title')}</h2>
              <p className="text-xs text-slate-400">{t('eula.server', { name: serverName })}</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-sm text-slate-300">
          <p>
            {t('eula.bodyBefore')}{' '}
            <a
              href="https://aka.ms/MinecraftEULA"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-400 underline hover:text-emerald-300"
            >
              {t('eula.link')}
              <ExternalLink className="h-3.5 w-3.5" />
            </a>{' '}
            {t('eula.bodyAfter')}
          </p>
          <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
            {tr('eula.note', {
              code: <code className="text-emerald-300">eula=true</code>,
              file: <code className="text-slate-200">eula.txt</code>,
            })}
          </p>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={loading}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={onAccept}
            disabled={loading}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {loading ? t('eula.processing') : t('eula.accept')}
          </button>
        </div>
      </div>
    </div>
  );
}
