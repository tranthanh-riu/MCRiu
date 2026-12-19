import type { ServerStatus } from '../types';
import { useT } from '../i18n';

const STATUS_STYLE: Record<ServerStatus, { color: string; dot: string }> = {
  running: { color: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', dot: 'bg-emerald-400 animate-pulse' },
  starting: { color: 'bg-amber-500/15 text-amber-300 border-amber-500/30', dot: 'bg-amber-400 animate-pulse' },
  stopping: { color: 'bg-orange-500/15 text-orange-300 border-orange-500/30', dot: 'bg-orange-400 animate-pulse' },
  installing: { color: 'bg-sky-500/15 text-sky-300 border-sky-500/30', dot: 'bg-sky-400 animate-pulse' },
  stopped: { color: 'bg-slate-700/40 text-slate-300 border-slate-600/40', dot: 'bg-slate-400' },
  crashed: { color: 'bg-rose-500/15 text-rose-300 border-rose-500/30', dot: 'bg-rose-500' },
  error: { color: 'bg-rose-500/15 text-rose-300 border-rose-500/30', dot: 'bg-rose-500' },
};

export function StatusBadge({ status }: { status: ServerStatus }) {
  const t = useT();
  const key: ServerStatus = STATUS_STYLE[status] ? status : 'stopped';
  const info = STATUS_STYLE[key];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${info.color}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${info.dot}`} />
      {t(`status.${key}`)}
    </span>
  );
}
