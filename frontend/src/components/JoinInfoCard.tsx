import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  HelpCircle,
  Home,
  Loader2,
  Mic,
  Monitor,
  Network,
  Share2,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { ipc } from '../api/client';
import { useI18n, useT } from '../i18n';
import { useConfirm } from './ConfirmDialog';
import { DiagnoseJoinModal, InviteModal } from './JoinToolsModals';
import { FriendAddressChip } from './FriendAddressChip';

type AddressKind = 'lan' | 'radmin' | 'hamachi' | 'zerotier' | 'tailscale';
interface LocalAddress {
  ip: string;
  kind: AddressKind;
  interfaceName: string;
}

const VPN_LABEL: Record<Exclude<AddressKind, 'lan'>, string> = {
  radmin: 'Radmin VPN',
  hamachi: 'Hamachi',
  zerotier: 'ZeroTier',
  tailscale: 'Tailscale',
};

function CopyAddress({ value, display, testId }: { value: string; display?: string; testId?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      title={t('common.copyHint')}
      className="group inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-slate-950/70 px-2.5 py-1 font-mono text-sm text-emerald-300 hover:border-emerald-500/40 select-text"
    >
      {display ?? value}
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-400" />
      ) : (
        <Copy className="h-3.5 w-3.5 text-slate-500 group-hover:text-slate-300" />
      )}
    </button>
  );
}

function Row({ icon, title, desc, children }: { icon: React.ReactNode; title: React.ReactNode; desc: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-white/[0.06] py-3 first:border-0 first:pt-0 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-slate-300">{icon}</div>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white">{title}</div>
          <div className="mt-0.5 text-xs leading-relaxed text-slate-400">{desc}</div>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">{children}</div>
    </div>
  );
}

interface PlayitStatus {
  bundled: boolean;
  linked: boolean;
  claim: { url: string; state: 'waiting' | 'approved' | 'rejected' | 'expired' | 'error'; message?: string } | null;
  enabled: boolean;
  serverRunning: boolean;
  agentRunning: boolean;
  accountStatus: string | null;
  tunnel: { address: string; numericAddress: string; pending: boolean; disabled: boolean } | null;
  voice: {
    address: string | null;
    pending: boolean;
    needsFirstStart: boolean;
    restartNeeded: boolean;
    problem: 'verify-email' | 'premium' | 'error' | null;
  } | null;
  error: string | null;
  agentLog?: string[];
  problem?: 'limit' | 'verify-email' | null;
}

const btnPrimary =
  'inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50';
const btnGhost =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50';

/** Dòng playit.gg: bật một nút là có địa chỉ xxx.joinmc.link cho bạn bè, không lộ IP */
function PlayitRow({
  serverId,
  onEnabledChange,
}: {
  serverId: string;
  onEnabledChange?: (enabled: boolean) => void;
}) {
  const t = useT();
  const confirm = useConfirm();
  const [st, setSt] = useState<PlayitStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ping, setPing] = useState<number | null | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      const next = await ipc<PlayitStatus>('playit:status', serverId);
      setSt(next);
      onEnabledChange?.(Boolean(next.enabled));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [serverId, onEnabledChange]);

  // Đang chờ liên kết / chờ địa chỉ thì hỏi dày, còn lại thưa
  // playit chỉ chạy khi server bật: server tắt mà chưa có địa chỉ thì chờ người dùng bật server, không hỏi dày
  const needServerOn = !!st?.enabled && !!st.linked && !st.serverRunning && !(st.tunnel && !st.tunnel.pending);
  const claimWaiting = st?.claim?.state === 'waiting';
  const tunnelWaiting = !needServerOn && (!!st?.tunnel?.pending || (!!st?.enabled && !!st?.linked && !st?.tunnel));
  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, claimWaiting ? 2000 : tunnelWaiting ? 5000 : 10000);
    return () => clearInterval(id);
  }, [refresh, claimWaiting, tunnelWaiting]);

  const address = st?.tunnel && !st.tunnel.pending ? st.tunnel.address : null;
  const measure = useCallback(async () => {
    setPing(undefined);
    try {
      setPing((await ipc<{ ms: number | null }>('playit:ping', serverId)).ms);
    } catch {
      setPing(null);
    }
  }, [serverId]);
  useEffect(() => {
    if (address) void measure();
  }, [address, measure]);

  // Server bật mà chờ địa chỉ quá 30 giây: hiện chẩn đoán (playit.exe có chạy không, log cuối, nút thử lại)
  const stuck = !!st?.enabled && !!st.linked && !!st.serverRunning && !address;
  const [stuckSince, setStuckSince] = useState<number | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    setStuckSince((prev) => (stuck ? prev ?? Date.now() : null));
  }, [stuck]);
  useEffect(() => {
    if (!stuck) return;
    const id = setTimeout(() => setTick((n) => n + 1), 31_000);
    return () => clearTimeout(id);
  }, [stuck]);
  const showDiag = stuckSince !== null && Date.now() - stuckSince > 30_000;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const turnOn = () =>
    run(async () => {
      const s = await ipc<PlayitStatus>('playit:setEnabled', serverId, true);
      if (!s.linked) await ipc('playit:link');
    });

  let body: React.ReactNode;
  if (!st) {
    body = <Loader2 className="h-4 w-4 animate-spin text-slate-500" />;
  } else if (!st.bundled) {
    body = <span className="text-xs text-slate-500">{t('playit.notBundled')}</span>;
  } else if (!st.enabled) {
    body = (
      <button type="button" className={btnPrimary} disabled={busy} onClick={turnOn} data-testid="playit-enable">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />} {t('playit.enable')}
      </button>
    );
  } else if (!st.linked) {
    const c = st.claim;
    body =
      c?.state === 'waiting' ? (
        <>
          <button type="button" className={btnGhost} onClick={() => run(() => ipc('playit:link'))}>
            <ExternalLink className="h-3.5 w-3.5" /> {t('playit.reopen')}
          </button>
          <button
            type="button"
            className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:bg-white/5 hover:text-slate-200"
            onClick={() =>
              run(async () => {
                await ipc('playit:cancelLink');
                await ipc('playit:setEnabled', serverId, false);
              })
            }
          >
            {t('playit.cancel')}
          </button>
        </>
      ) : (
        <button type="button" className={btnPrimary} disabled={busy} onClick={turnOn} data-testid="playit-enable">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}{' '}
          {c && c.state !== 'approved' ? t('playit.retry') : t('playit.enable')}
        </button>
      );
  } else {
    body = (
      <>
        {address ? (
          <CopyAddress value={address} testId="playit-address" />
        ) : needServerOn ? (
          <span className="text-xs text-amber-300/90" data-testid="playit-need-server">
            {t('playit.needServerOn')}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('playit.preparing')}
          </span>
        )}
        <button
          type="button"
          className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:bg-white/5 hover:text-slate-200"
          disabled={busy}
          onClick={() => run(() => ipc('playit:setEnabled', serverId, false))}
          data-testid="playit-disable"
        >
          {t('playit.disable')}
        </button>
      </>
    );
  }

  const claimState = st?.claim?.state;
  return (
    <>
      <Row
        icon={<Zap className="h-4 w-4" />}
        title={
          <span className="inline-flex items-center gap-2">
            {t('playit.title')}
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
              {t('playit.badge')}
            </span>
          </span>
        }
        desc={t('playit.desc')}
      >
        {body}
      </Row>
      {st && st.enabled && (
        <div className="-mt-1 space-y-1 pb-3 pl-11 text-[11px] leading-relaxed">
          {!st.linked && claimState === 'waiting' && <p className="text-amber-300/90">{t('playit.waiting')}</p>}
          {!st.linked && !st.claim && <p className="text-slate-500">{t('playit.firstTime')}</p>}
          {!st.linked && claimState === 'rejected' && <p className="text-rose-400">{t('playit.rejected')}</p>}
          {!st.linked && claimState === 'expired' && <p className="text-rose-400">{t('playit.expired')}</p>}
          {!st.linked && claimState === 'error' && st.claim?.message && <p className="text-rose-400">{st.claim.message}</p>}
          {address && !st.serverRunning && <p className="text-amber-300/90">{t('playit.serverOff')}</p>}
          {address && (
            <p className="flex flex-wrap items-center gap-x-2 text-slate-400">
              {st.agentRunning && (
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> {t('playit.agentOn')}
                </span>
              )}
              <span data-testid="playit-ping">
                {ping === undefined ? (
                  <Loader2 className="inline h-3 w-3 animate-spin" />
                ) : ping === null ? (
                  t('playit.pingFail')
                ) : (
                  <span className={ping < 60 ? 'text-emerald-300' : ping < 150 ? 'text-amber-300' : 'text-rose-300'}>
                    {t('playit.ping', { ms: String(ping) })}
                  </span>
                )}
              </span>
              <button type="button" onClick={measure} className="text-emerald-400 hover:underline">
                {t('playit.measure')}
              </button>
            </p>
          )}
          {address && <p className="text-slate-500">{t('playit.pingHint')}</p>}
          {address && st.voice && (
            <div className="mt-1 rounded-lg border border-violet-500/20 bg-violet-500/[0.05] px-2.5 py-2" data-testid="playit-voice">
              <p className="flex flex-wrap items-center gap-1.5 text-slate-300">
                <Mic className="h-3.5 w-3.5 text-violet-300" />
                <span className="font-medium">{t('voice.title')}</span>
                {st.voice.address ? (
                  <span className="text-emerald-300" data-testid="playit-voice-address">
                    {t('voice.ready', { addr: st.voice.address })}
                  </span>
                ) : st.voice.problem ? null : (
                  <span className="inline-flex items-center gap-1 text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" /> {t('voice.preparing')}
                  </span>
                )}
              </p>
              {st.voice.problem === 'verify-email' && (
                <div className="mt-1 space-y-1">
                  <p className="text-amber-300/90" data-testid="playit-voice-verify">{t('voice.verifyEmail')}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnGhost} onClick={() => run(() => ipc('playit:openAccount'))}>
                      {t('voice.openPlayit')}
                    </button>
                    <button type="button" className={btnGhost} disabled={busy} onClick={() => run(() => ipc('playit:retryVoice', serverId))}>
                      {t('voice.retry')}
                    </button>
                  </div>
                </div>
              )}
              {st.voice.problem === 'premium' && <p className="mt-1 text-rose-400">{t('voice.premium')}</p>}
              {st.voice.problem === 'error' && (
                <p className="mt-1 text-rose-400">
                  {t('voice.error')}{' '}
                  <button type="button" className="text-emerald-400 hover:underline" onClick={() => run(() => ipc('playit:retryVoice', serverId))}>
                    {t('voice.retry')}
                  </button>
                </p>
              )}
              {st.voice.address && st.voice.needsFirstStart && <p className="mt-1 text-amber-300/90">{t('voice.firstStart')}</p>}
              {st.voice.restartNeeded && <p className="mt-1 text-amber-300/90" data-testid="playit-voice-restart">{t('voice.restart')}</p>}
              {st.voice.address && !st.voice.needsFirstStart && !st.voice.restartNeeded && (
                <p className="mt-1 text-slate-500">{t('voice.hint')}</p>
              )}
            </div>
          )}
          {(st.error || err) && <p className="text-rose-400">{err ?? st.error}</p>}
          {st.problem && !address && (
            <div className="flex flex-wrap gap-2" data-testid="playit-problem">
              <button
                type="button"
                className={btnGhost}
                onClick={() => run(() => ipc(st.problem === 'limit' ? 'playit:openTunnels' : 'playit:openAccount'))}
              >
                <ExternalLink className="h-3.5 w-3.5" /> {st.problem === 'limit' ? t('playit.openTunnels') : t('voice.openPlayit')}
              </button>
              <button
                type="button"
                className={btnGhost}
                disabled={busy}
                onClick={() => run(() => ipc('playit:setEnabled', serverId, true))}
              >
                {t('playit.retryTunnel')}
              </button>
            </div>
          )}
          {showDiag && !st.problem && (
            <div className="mt-1 rounded-lg border border-amber-500/20 bg-amber-500/[0.05] px-2.5 py-2" data-testid="playit-diag">
              <p className="text-amber-300/90">{t('playit.slowTitle')}</p>
              <p className="text-slate-400">
                {st.agentRunning ? t('playit.agentRunningYes') : t('playit.agentRunningNo')}
              </p>
              {st.agentLog && st.agentLog.length > 0 && (
                <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-1.5 font-mono text-[10px] text-slate-400">
                  {st.agentLog.join('\n')}
                </pre>
              )}
              <p className="mt-1 text-slate-500">{t('playit.slowHint')}</p>
              <button
                type="button"
                className={`${btnGhost} mt-1`}
                disabled={busy}
                onClick={() => run(() => ipc('playit:setEnabled', serverId, true))}
                data-testid="playit-retry"
              >
                {t('playit.retryTunnel')}
              </button>{' '}
              <button type="button" className={`${btnGhost} mt-1`} onClick={() => void ipc('system:exportDiagnostics')}>
                {t('settings.diagBtn')}
              </button>
            </div>
          )}
        </div>
      )}
      {st?.linked && (
        <div className="-mt-2 pb-2 pl-11">
          <button
            type="button"
            className="text-[11px] text-slate-500 hover:text-rose-300 hover:underline"
            onClick={async () => {
              if (await confirm(t('playit.unlinkConfirm'))) void run(() => ipc('playit:unlink'));
            }}
          >
            {t('playit.unlink')}
          </button>
        </div>
      )}
    </>
  );
}

/** Khung "Cách vào server": địa chỉ cho từng trường hợp (cùng máy / cùng wifi / VPN / Internet) */
export function JoinInfoCard({
  port,
  serverId,
  onPlayitEnabledChange,
  onStartServer,
  onOpenHybrid,
  onOpenProperties,
}: {
  port: number;
  serverId: string;
  onPlayitEnabledChange?: (enabled: boolean) => void;
  onStartServer?: () => Promise<void> | void;
  onOpenHybrid?: () => void;
  onOpenProperties?: () => void;
}) {
  const { t, tr } = useI18n();
  const [addresses, setAddresses] = useState<LocalAddress[] | null>(null);
  const [publicIp, setPublicIp] = useState<string | null>(null);
  const [publicBusy, setPublicBusy] = useState(false);
  const [publicErr, setPublicErr] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  // IP Internet che mặc định để chụp màn hình / livestream không lộ IP nhà
  const [revealPublic, setRevealPublic] = useState(false);
  const [playitEnabled, setPlayitEnabled] = useState(false);
  const [playitFlash, setPlayitFlash] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showDiagnose, setShowDiagnose] = useState(false);
  const playitRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    ipc<{ addresses: LocalAddress[] }>('system:network')
      .then((r) => setAddresses(r.addresses))
      .catch(() => setAddresses([]));
  }, []);

  // Cổng mặc định 25565 thì không cần ghi số cổng
  const fmt = (ip: string) => (port === 25565 ? ip : `${ip}:${port}`);
  const lan = addresses?.filter((a) => a.kind === 'lan') ?? [];
  const vpns = addresses?.filter((a) => a.kind !== 'lan') ?? [];

  const loadPublicIp = async () => {
    setPublicBusy(true);
    setPublicErr(null);
    try {
      setPublicIp((await ipc<{ ip: string }>('system:publicIp')).ip);
    } catch (e) {
      setPublicErr(e instanceof Error ? e.message : String(e));
    } finally {
      setPublicBusy(false);
    }
  };

  const handleUsePlayit = () => {
    playitRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setPlayitFlash(true);
    window.setTimeout(() => setPlayitFlash(false), 1500);
  };

  const isIpRevealed = Boolean(publicIp && revealPublic);
  // Thu gọn khung "Cách vào server" (nhớ giữa các lần mở) để các tab Mod / Console ở gần hơn
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('mcriu.joinCollapsed') === '1');
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      localStorage.setItem('mcriu.joinCollapsed', c ? '0' : '1');
      return !c;
    });

  return (
    <div className="surface p-5" data-testid="join-info-card">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">{t('join.title')}</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            {tr('join.intro', { path: <span className="text-slate-200">Multiplayer → Add Server</span> })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="invite-friends-btn"
            onClick={() => setShowInvite(true)}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
          >
            <Share2 className="h-3.5 w-3.5" />
            {t('invite.btn')}
          </button>
          <button
            type="button"
            data-testid="diagnose-join-btn"
            onClick={() => setShowDiagnose(true)}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            {t('diag.btn')}
          </button>
          <button
            type="button"
            data-testid="join-collapse-btn"
            onClick={toggleCollapsed}
            title={collapsed ? t('join.expand') : t('join.collapse')}
            className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-xl px-2 text-xs font-medium text-slate-400 hover:bg-white/[0.05] hover:text-slate-200"
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            {collapsed ? t('join.expand') : t('join.collapse')}
          </button>
        </div>
      </div>
      {collapsed && <FriendAddressChip serverId={serverId} running compact />}
      <div className={collapsed ? 'hidden' : ''} data-testid="join-body">

      <Row icon={<Monitor className="h-4 w-4" />} title={t('join.thisPc')} desc={t('join.thisPcDesc')}>
        <CopyAddress value={fmt('localhost')} testId="join-localhost" />
      </Row>

      <Row icon={<Home className="h-4 w-4" />} title={t('join.lan')} desc={t('join.lanDesc')}>
        {addresses === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
        ) : lan.length > 0 ? (
          lan.map((a, i) => <CopyAddress key={a.ip} value={fmt(a.ip)} testId={i === 0 ? 'join-lan' : undefined} />)
        ) : (
          <span className="text-xs text-slate-500">{t('join.noLan')}</span>
        )}
      </Row>

      {vpns.map((a) => {
        const vpnName = VPN_LABEL[a.kind as Exclude<AddressKind, 'lan'>];
        return (
          <Row
            key={a.ip}
            icon={<Network className="h-4 w-4" />}
            title={t('join.vpn', { vpn: vpnName })}
            desc={t('join.vpnDesc', { vpn: vpnName })}
          >
            <CopyAddress value={fmt(a.ip)} />
          </Row>
        );
      })}

      <div
        ref={playitRef}
        data-testid="playit-section"
        data-highlighted={playitFlash ? 'true' : 'false'}
        className={`transition-all duration-300 ${
          playitFlash ? 'rounded-xl bg-emerald-500/[0.08] px-2 ring-2 ring-emerald-400/80' : ''
        }`}
      >
        <PlayitRow
          serverId={serverId}
          onEnabledChange={(en) => {
            setPlayitEnabled(en);
            onPlayitEnabledChange?.(en);
          }}
        />
      </div>

      <Row
        icon={<Globe className="h-4 w-4" />}
        title={t('join.internet')}
        desc={
          <>
            {tr('join.internetDesc', { port: <span className="font-mono text-slate-200">{port}</span> })}{' '}
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="inline-flex items-center gap-0.5 text-emerald-400 hover:underline"
            >
              {t('join.showGuide')} <ChevronDown className={`h-3 w-3 transition ${showGuide ? 'rotate-180' : ''}`} />
            </button>
          </>
        }
      >
        {publicIp ? (
          <>
            <CopyAddress
              value={fmt(publicIp)}
              display={revealPublic ? fmt(publicIp) : fmt(publicIp.split('.').slice(0, 2).join('.') + '.•••.•••')}
              testId="join-public"
            />
            <button
              type="button"
              onClick={() => setRevealPublic((v) => !v)}
              title={revealPublic ? t('join.hideIp') : t('join.revealIp')}
              data-testid="join-public-toggle"
              className="rounded-lg p-1.5 text-slate-500 hover:bg-white/5 hover:text-slate-200"
            >
              {revealPublic ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={loadPublicIp}
            disabled={publicBusy}
            data-testid="join-get-public"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            {publicBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {t('join.getPublicIp')}
          </button>
        )}
      </Row>
      {publicErr && <p className="pl-11 text-xs text-rose-400">{publicErr}</p>}

      <div className="mt-1 pl-11">
        <div
          data-testid="join-ip-warning"
          data-revealed={isIpRevealed ? 'true' : 'false'}
          className={`rounded-xl border p-3.5 text-xs leading-relaxed transition-colors ${
            isIpRevealed
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert
              className={`mt-0.5 h-4 w-4 shrink-0 ${isIpRevealed ? 'text-rose-400' : 'text-amber-400'}`}
            />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className={`font-semibold ${isIpRevealed ? 'text-rose-100' : 'text-amber-100'}`}>
                {t('join.ipWarnTitle')}
              </div>
              {isIpRevealed && (
                <p className="font-semibold text-rose-300" data-testid="join-ip-revealed-note">
                  {t('join.ipWarnRevealed')}
                </p>
              )}
              <ul className="list-disc space-y-1 pl-4 text-[11px] opacity-90">
                <li>{t('join.ipWarn1')}</li>
                <li>{t('join.ipWarn2')}</li>
                <li>{t('join.ipWarn3')}</li>
              </ul>
              {!playitEnabled && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleUsePlayit}
                    data-testid="join-use-playit"
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                  >
                    <Zap className="h-3 w-3" /> {t('join.usePlayit')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {showGuide && (
        <div className="mt-3 space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4 text-xs leading-relaxed text-slate-300">
          <div>
            <div className="font-semibold text-white">{t('join.guide1Title')}</div>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-slate-400">
              <li>{tr('join.guide1Step1', { ip: <span className="font-mono">192.168.1.1</span> })}</li>
              <li>
                {tr('join.guide1Step2', {
                  menu: <span className="text-slate-200">Port Forwarding / NAT / Virtual Server</span>,
                  port: <span className="font-mono text-slate-200">{port}</span>,
                  lanIp: lan[0] ? <span className="font-mono text-slate-200"> ({lan[0].ip})</span> : '',
                })}
              </li>
              <li>{t('join.guide1Step3')}</li>
            </ol>
            <p className="mt-1 text-slate-500">{t('join.guide1Cgnat')}</p>
          </div>
          <div>
            <div className="font-semibold text-white">{t('join.guide2Title')}</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-400">
              <li>
                {tr('join.guide2Playit', {
                  name: <span className="text-slate-200">playit.gg</span>,
                  addr: <span className="font-mono">xxx.joinmc.link</span>,
                })}
              </li>
              <li>{tr('join.guide2Radmin', { name: <span className="text-slate-200">Radmin VPN</span> })}</li>
            </ul>
          </div>
          <p className="text-slate-500">{tr('join.firewall', { allow: <span className="text-slate-200">Allow</span> })}</p>
        </div>
      )}
      </div>
      {showInvite && <InviteModal serverId={serverId} onClose={() => setShowInvite(false)} />}
      {showDiagnose && (
        <DiagnoseJoinModal
          serverId={serverId}
          onClose={() => setShowDiagnose(false)}
          onOpenInvite={() => setShowInvite(true)}
          onFocusPlayit={handleUsePlayit}
          onStartServer={onStartServer}
          onOpenHybrid={onOpenHybrid}
          onOpenProperties={onOpenProperties}
        />
      )}
    </div>
  );
}
