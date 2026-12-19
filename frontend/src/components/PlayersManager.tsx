import { useEffect, useState } from 'react';
import { AlertTriangle, Ban, Crown, RefreshCw, ShieldCheck, UserMinus, UserPlus, Users, X } from 'lucide-react';
import { ipc } from '../api/client';
import type { ServerSummary } from '../types';
import { useT } from '../i18n';

interface PlayersState {
  serverRunning: boolean;
  onlinePlayers: string[];
  maxPlayers: number;
  onlineMode?: boolean;
  whitelistEnabled: boolean;
  whitelist: Array<{ uuid: string; name: string }>;
  ops: Array<{ uuid: string; name: string; level: number }>;
  bannedPlayers: Array<{ uuid: string; name: string; created: string; reason: string }>;
}

export function PlayersManager({ server }: { server: ServerSummary }) {
  const t = useT();
  const [state, setState] = useState<PlayersState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [removedOpNotice, setRemovedOpNotice] = useState<string | null>(null);

  const [wlInput, setWlInput] = useState('');
  const [opInput, setOpInput] = useState('');
  const [banInput, setBanInput] = useState('');
  const [banReason, setBanReason] = useState('');

  const load = async () => {
    try {
      const data = await ipc<PlayersState>('players:get', server.id);
      setState(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [server.id]);

  const runAction = async (
    payload: { action: string; playerName?: string; reason?: string; enabled?: boolean },
    successText: string,
    opts?: { keepRemovedOpNotice?: boolean }
  ) => {
    setError(null);
    setInfo(null);
    if (!opts?.keepRemovedOpNotice) setRemovedOpNotice(null);
    try {
      const next = await ipc<PlayersState>('players:action', server.id, payload);
      setState(next);
      if (successText) setInfo(successText);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  if (!state) {
    return <div className="py-10 text-center text-sm text-slate-400">{t('players.loading')}</div>;
  }

  const isInWhitelist = (name: string, uuid?: string) =>
    state.whitelist.some(
      (w) => (uuid && w.uuid && w.uuid === uuid) || w.name.toLowerCase() === name.toLowerCase()
    );

  const isOp = (name: string, uuid?: string) =>
    state.ops.some(
      (o) => (uuid && o.uuid && o.uuid === uuid) || o.name.toLowerCase() === name.toLowerCase()
    );

  const handleWhitelistRemove = async (w: { uuid: string; name: string }) => {
    const stillOp = isOp(w.name, w.uuid);
    const next = await runAction(
      { action: 'whitelistRemove', playerName: w.name },
      stillOp ? '' : t('players.wlRemoved', { name: w.name })
    );
    if (next && stillOp) {
      setRemovedOpNotice(w.name);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <span>{error}</span>
          <button onClick={() => setError(null)}><X className="h-4 w-4" /></button>
        </div>
      )}
      {info && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
          <span>{info}</span>
          <button onClick={() => setInfo(null)}><X className="h-4 w-4" /></button>
        </div>
      )}
      {removedOpNotice && (
        <div
          data-testid="wl-removed-op-notice"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{t('players.wlRemovedStillOp', { name: removedOpNotice })}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="wl-deop-now-btn"
              onClick={() => {
                const name = removedOpNotice;
                setRemovedOpNotice(null);
                void runAction({ action: 'deop', playerName: name }, t('players.opRemoved', { name }));
              }}
              className="h-8 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap"
            >
              {t('players.deopNow')}
            </button>
            <button type="button" onClick={() => setRemovedOpNotice(null)} title={t('common.close')}>
              <X className="h-4 w-4 text-amber-300" />
            </button>
          </div>
        </div>
      )}

      {/* Online Players */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Users className="h-5 w-5 text-emerald-400" />
            {t('players.onlineTitle', { online: state.onlinePlayers.length, max: state.maxPlayers })}
          </h2>
          <button
            onClick={load}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" /> {t('common.refresh')}
          </button>
        </div>

        <div className="mt-4">
          {state.onlinePlayers.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-5 text-center text-xs text-slate-400">
              {state.serverRunning ? t('players.noneOnline') : t('players.serverOff')}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {state.onlinePlayers.map((name) => (
                <div
                  key={name}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs"
                >
                  <span className="font-semibold text-white">{name}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => runAction({ action: 'op', playerName: name }, t('players.opGiven', { name }))}
                      className="rounded-md bg-amber-500/15 px-2 py-1 text-amber-300 hover:bg-amber-500/25"
                    >
                      OP
                    </button>
                    <button
                      onClick={() => {
                        const r = window.prompt(t('players.kickPrompt', { name }), '') ?? '';
                        runAction({ action: 'kick', playerName: name, reason: r }, t('players.kicked', { name }));
                      }}
                      className="rounded-md bg-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-600"
                    >
                      Kick
                    </button>
                    <button
                      onClick={() => {
                        const r = window.prompt(t('players.banPrompt', { name }), t('players.banDefaultReason'));
                        if (r !== null) runAction({ action: 'ban', playerName: name, reason: r }, t('players.banned', { name }));
                      }}
                      className="rounded-md bg-rose-500/15 px-2 py-1 text-rose-300 hover:bg-rose-500/25"
                    >
                      Ban
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Whitelist & OP & Ban grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Whitelist */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <ShieldCheck className="h-4 w-4 text-emerald-400" /> Whitelist ({state.whitelist.length})
            </h3>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={state.whitelistEnabled}
                onChange={(e) =>
                  runAction(
                    { action: 'whitelistToggle', enabled: e.target.checked },
                    e.target.checked ? t('players.wlEnabled') : t('players.wlDisabled')
                  )
                }
              />
              {t('players.wlToggle')}
            </label>
          </div>

          <div className="flex gap-1.5">
            <input
              type="text"
              value={wlInput}
              onChange={(e) => setWlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && wlInput.trim()) {
                  runAction({ action: 'whitelistAdd', playerName: wlInput }, t('players.wlAdded', { name: wlInput }));
                  setWlInput('');
                }
              }}
              placeholder={t('players.namePlaceholder')}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
            />
            <button
              onClick={() => {
                if (!wlInput.trim()) return;
                runAction({ action: 'whitelistAdd', playerName: wlInput }, t('players.wlAdded', { name: wlInput }));
                setWlInput('');
              }}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <UserPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {state.whitelist.length === 0 ? (
              <p className="text-xs text-slate-500">{t('players.wlEmpty')}</p>
            ) : (
              state.whitelist.map((w) => (
                <div
                  key={w.name}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                >
                  <span className="text-slate-200">{w.name}</span>
                  <button
                    data-testid={`wl-remove-${w.name}`}
                    onClick={() => void handleWhitelistRemove(w)}
                    className="text-rose-400 hover:text-rose-300"
                    title={t('players.wlRemoveTip')}
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Operators (OP) */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Crown className="h-4 w-4 text-amber-400" /> {t('players.opsTitle', { count: state.ops.length })}
          </h3>

          <div className="flex gap-1.5">
            <input
              type="text"
              value={opInput}
              onChange={(e) => setOpInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && opInput.trim()) {
                  runAction({ action: 'op', playerName: opInput }, t('players.opGiven', { name: opInput }));
                  setOpInput('');
                }
              }}
              placeholder={t('players.namePlaceholder')}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
            />
            <button
              onClick={() => {
                if (!opInput.trim()) return;
                runAction({ action: 'op', playerName: opInput }, t('players.opGiven', { name: opInput }));
                setOpInput('');
              }}
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
            >
              + OP
            </button>
          </div>

          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {state.ops.length === 0 ? (
              <p className="text-xs text-slate-500">{t('players.opsEmpty')}</p>
            ) : (
              state.ops.map((o) => {
                const bypassesWhitelist = state.whitelistEnabled && !isInWhitelist(o.name, o.uuid);
                return (
                  <div
                    key={o.name}
                    className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-200">
                        {o.name} <span className="text-slate-500">(lv {o.level})</span>
                      </span>
                      <button
                        onClick={() => runAction({ action: 'deop', playerName: o.name }, t('players.opRemoved', { name: o.name }))}
                        className="text-rose-400 hover:text-rose-300 whitespace-nowrap"
                      >
                        {t('players.deop')}
                      </button>
                    </div>
                    {bypassesWhitelist && (
                      <div
                        data-testid="op-bypass-whitelist-badge"
                        className="flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300 ring-1 ring-amber-500/25"
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                        <span>{t('players.opBypassWhitelist')}</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {state.onlineMode === false && (
            <div
              data-testid="players-offline-op-warning"
              className="flex items-start gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>{t('players.offlineOpWarning')}</span>
            </div>
          )}
        </div>

        {/* Banned Players */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-white">
            <Ban className="h-4 w-4 text-rose-400" /> {t('players.banTitle', { count: state.bannedPlayers.length })}
          </h3>

          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={banInput}
                onChange={(e) => setBanInput(e.target.value)}
                placeholder={t('players.namePlaceholder')}
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-rose-500"
              />
              <button
                onClick={() => {
                  if (!banInput.trim()) return;
                  runAction({ action: 'ban', playerName: banInput, reason: banReason }, t('players.banned', { name: banInput }));
                  setBanInput('');
                  setBanReason('');
                }}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Ban
              </button>
            </div>
            <input
              type="text"
              value={banReason}
              onChange={(e) => setBanReason(e.target.value)}
              placeholder={t('players.banReasonPlaceholder')}
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-300 outline-none focus:border-rose-500"
            />
          </div>

          <div className="max-h-48 space-y-1.5 overflow-y-auto">
            {state.bannedPlayers.length === 0 ? (
              <p className="text-xs text-slate-500">{t('players.banEmpty')}</p>
            ) : (
              state.bannedPlayers.map((b) => (
                <div
                  key={b.name}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 pr-2">
                    <div className="font-medium text-slate-200">{b.name}</div>
                    <div className="truncate text-[11px] text-slate-500">{b.reason}</div>
                  </div>
                  <button
                    onClick={() => runAction({ action: 'unban', playerName: b.name }, t('players.unbanned', { name: b.name }))}
                    className="shrink-0 rounded bg-emerald-600/20 px-2 py-1 text-emerald-300 hover:bg-emerald-600/30"
                  >
                    Unban
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
