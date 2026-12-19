import { CheckCircle2, Loader2, X, XCircle } from 'lucide-react';
import { useT } from '../i18n';

export interface QueueTask {
  id: string;
  label: string;
  status: 'uploading' | 'processing' | 'done' | 'error';
  progress: number;
  message?: string;
}

interface InstallQueueToastProps {
  tasks: QueueTask[];
  onClearDone: () => void;
  onDismiss: (id: string) => void;
}

export function InstallQueueToast({ tasks, onClearDone, onDismiss }: InstallQueueToastProps) {
  const t = useT();
  if (tasks.length === 0) return null;

  return (
    <div
      data-testid="install-queue"
      className="fixed right-4 bottom-4 z-50 w-80 max-w-[92vw] overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900/95 shadow-2xl backdrop-blur"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
        <span className="text-xs font-semibold text-white">{t('queue.title', { count: tasks.length })}</span>
        <button onClick={onClearDone} className="text-[11px] text-slate-400 hover:text-white">
          {t('queue.clearDone')}
        </button>
      </div>
      <div className="max-h-64 space-y-2 overflow-y-auto p-3">
        {tasks.map((t) => (
          <div
            key={t.id}
            data-testid="install-queue-item"
            data-status={t.status}
            className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                {t.status === 'done' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : t.status === 'error' ? (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                )}
                <span className="truncate font-medium text-slate-100">{t.label}</span>
              </div>
              <button onClick={() => onDismiss(t.id)} className="text-slate-500 hover:text-slate-200">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {(t.status === 'uploading' || t.status === 'processing') && (
              <div
                data-testid="install-queue-progress"
                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
              >
                <div className="h-full bg-sky-500 transition-all" style={{ width: `${t.progress}%` }} />
              </div>
            )}

            {t.message && (
              <p
                className={`mt-1 text-[11px] leading-snug ${
                  t.status === 'error' ? 'text-rose-300' : 'text-slate-400'
                }`}
              >
                {t.message}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
