import { useEffect, useState } from 'react';
import { Check, Copy, Zap } from 'lucide-react';
import { ipc } from '../api/client';
import { useT } from '../i18n';

interface MiniStatus {
  enabled: boolean;
  linked: boolean;
  tunnel: { address: string; pending: boolean } | null;
}

/** Địa chỉ playit cho bạn bè ngay trên thẻ server (chỉ hiện khi server chạy và đã bật playit) */
export function FriendAddressChip({ serverId, running, compact = false }: { serverId: string; running: boolean; compact?: boolean }) {
  const t = useT();
  const [addr, setAddr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!running) {
      setAddr(null);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const s = await ipc<MiniStatus>('playit:status', serverId);
        if (alive) setAddr(s.enabled && s.linked && s.tunnel && !s.tunnel.pending ? s.tunnel.address : null);
      } catch {
        // bỏ qua
      }
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [serverId, running]);

  if (!addr) return null;
  return (
    <button
      type="button"
      data-testid="friend-address-chip"
      title={t('dash.copyFriendAddr')}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard.writeText(addr).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={`${compact ? '' : 'mt-3.5 '}flex w-full items-center justify-between gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-left text-xs hover:bg-emerald-500/[0.12]`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span className="shrink-0 text-slate-400">{t('dash.friendAddr')}</span>
        <span className="truncate font-mono text-emerald-300">{addr}</span>
      </span>
      {copied ? <Check className="h-3.5 w-3.5 shrink-0 text-emerald-300" /> : <Copy className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
    </button>
  );
}
