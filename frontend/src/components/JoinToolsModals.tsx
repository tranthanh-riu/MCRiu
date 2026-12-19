import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  HelpCircle,
  Loader2,
  Play,
  RefreshCw,
  Share2,
  X,
  XCircle,
} from 'lucide-react';
import { ipc } from '../api/client';
import { useI18n, type MessageKey } from '../i18n';
import type { ServerType } from '../types';
import { buildInviteMessage } from '../utils/invite-message';

interface InviteInfo {
  serverName: string;
  mcVersion: string;
  serverType: ServerType;
  serverRunning: boolean;
  playitAddress: string | null;
  lanAddress: string | null;
  onlineMode: boolean;
  hasLoginPlugin: boolean;
  whitelistEnabled: boolean;
  requiresClientMods: boolean;
}

export function InviteModal({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { lang, t } = useI18n();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    setLoading(true);
    ipc<InviteInfo>('servers:inviteInfo', serverId)
      .then((res) => {
        setInfo(res);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [serverId]);

  const message = info
    ? buildInviteMessage({
        lang,
        serverName: info.serverName,
        mcVersion: info.mcVersion,
        serverType: info.serverType,
        playitAddress: info.playitAddress,
        lanAddress: info.lanAddress,
        onlineMode: info.onlineMode,
        hasLoginPlugin: info.hasLoginPlugin,
        whitelistEnabled: info.whitelistEnabled,
        requiresClientMods: info.requiresClientMods,
      })
    : '';

  const handleCopy = async () => {
    if (!message) return;
    await navigator.clipboard.writeText(message);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  return (
    <div
      data-testid="invite-modal"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-white/[0.08] bg-slate-900 shadow-2xl animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Share2 className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-white">{t('invite.title')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            title={t('common.close')}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('server.loadingTab')}
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>
          ) : (
            <>
              {info && !info.serverRunning && (
                <div
                  data-testid="invite-stopped-note"
                  className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>{t('invite.serverStoppedNote')}</span>
                </div>
              )}

              <pre
                data-testid="invite-preview"
                className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl border border-white/[0.08] bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-200 select-text"
              >
                {message}
              </pre>

              {copied && (
                <div
                  data-testid="invite-copied-msg"
                  className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300"
                >
                  <Check className="h-4 w-4 shrink-0" />
                  <span>{t('invite.copied')}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/[0.06] bg-white/[0.01] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="h-9 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            data-testid="invite-copy-btn"
            disabled={!message}
            onClick={handleCopy}
            className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-40"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {t('invite.copyBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}

type DiagnosticAccountType = 'premium' | 'cracked' | 'unknown';
type DiagnosticFixAction =
  | 'start-server'
  | 'focus-playit'
  | 'unban'
  | 'whitelist-add'
  | 'open-hybrid'
  | 'open-properties';

interface DiagnosticCheckItem {
  id: string;
  status: 'ok' | 'warn' | 'error';
  titleKey: string;
  detailKey: string;
  params?: Record<string, string | number>;
  fixAction?: DiagnosticFixAction;
  fixTarget?: string;
}

interface JoinDiagnosticsResult {
  checks: DiagnosticCheckItem[];
  problemCount: number;
  serverRunning: boolean;
}

export function DiagnoseJoinModal({
  serverId,
  onClose,
  onOpenInvite,
  onFocusPlayit,
  onStartServer,
  onOpenHybrid,
  onOpenProperties,
}: {
  serverId: string;
  onClose: () => void;
  onOpenInvite: () => void;
  onFocusPlayit: () => void;
  onStartServer?: () => Promise<void> | void;
  onOpenHybrid?: () => void;
  onOpenProperties?: () => void;
}) {
  const { t } = useI18n();
  const [playerName, setPlayerName] = useState('');
  const [accountType, setAccountType] = useState<DiagnosticAccountType>('unknown');
  const [result, setResult] = useState<JoinDiagnosticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const runDiagnosis = useCallback(
    async (name = playerName, acc = accountType) => {
      setLoading(true);
      setError(null);
      try {
        const res = await ipc<JoinDiagnosticsResult>('servers:diagnoseJoin', serverId, {
          playerName: name,
          accountType: acc,
        });
        setResult(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [serverId, playerName, accountType]
  );

  useEffect(() => {
    void runDiagnosis('', 'unknown');
  }, [serverId]);

  const handleFix = async (item: DiagnosticCheckItem) => {
    if (!item.fixAction) return;
    setError(null);
    if (item.fixAction === 'focus-playit') {
      onClose();
      onFocusPlayit();
      return;
    }
    if (item.fixAction === 'open-hybrid') {
      onClose();
      onOpenHybrid?.();
      return;
    }
    if (item.fixAction === 'open-properties') {
      onClose();
      onOpenProperties?.();
      return;
    }

    setFixingId(item.id);
    try {
      if (item.fixAction === 'start-server') {
        if (onStartServer) {
          await onStartServer();
        } else {
          await ipc('servers:start', serverId);
        }
      } else if (item.fixAction === 'unban' && item.fixTarget) {
        await ipc('players:action', serverId, { action: 'unban', playerName: item.fixTarget });
      } else if (item.fixAction === 'whitelist-add' && item.fixTarget) {
        await ipc('players:action', serverId, { action: 'whitelistAdd', playerName: item.fixTarget });
      }
      await runDiagnosis(playerName, accountType);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingId(null);
    }
  };

  const fixLabel = (action: DiagnosticFixAction): string => {
    switch (action) {
      case 'start-server':
        return t('diag.fixStart');
      case 'focus-playit':
        return t('diag.fixPlayit');
      case 'unban':
        return t('diag.fixUnban');
      case 'whitelist-add':
        return t('diag.fixWhitelist');
      case 'open-hybrid':
        return t('diag.fixHybrid');
      case 'open-properties':
        return t('diag.fixProps');
    }
  };

  return (
    <div
      data-testid="diagnose-modal"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-slate-900 shadow-2xl animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <HelpCircle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">{t('diag.title')}</h3>
              <p className="text-[11px] text-slate-400">{t('diag.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title={t('common.close')}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {/* Form nhập tên bạn bè & loại tài khoản */}
          <div className="space-y-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                data-testid="diagnose-player-input"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runDiagnosis(playerName, accountType);
                }}
                placeholder={t('diag.playerPlaceholder')}
                className="min-w-[180px] flex-1 rounded-xl border border-white/[0.08] bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                data-testid="diagnose-run-btn"
                disabled={loading}
                onClick={() => void runDiagnosis(playerName, accountType)}
                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {t('diag.checkBtn')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">{t('diag.accountTypeLabel')}</span>
              {(
                [
                  ['premium', t('diag.accPremium')],
                  ['cracked', t('diag.accCracked')],
                  ['unknown', t('diag.accUnknown')],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  data-testid={`diagnose-acc-${val}`}
                  onClick={() => {
                    setAccountType(val);
                    void runDiagnosis(playerName, val);
                  }}
                  className={`h-7 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium transition ${
                    accountType === val
                      ? 'bg-emerald-500 text-emerald-950'
                      : 'border border-white/[0.08] bg-white/[0.03] text-slate-300 hover:bg-white/[0.07]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Danh sách các bước kiểm tra */}
          {result && (
            <div className="space-y-2" data-testid="diagnose-results">
              {result.checks.map((item) => {
                const icon =
                  item.status === 'ok' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : item.status === 'warn' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  );
                const borderClass =
                  item.status === 'ok'
                    ? 'border-white/[0.06] bg-white/[0.02]'
                    : item.status === 'warn'
                    ? 'border-amber-500/25 bg-amber-500/[0.07]'
                    : 'border-rose-500/30 bg-rose-500/[0.08]';

                return (
                  <div
                    key={item.id}
                    data-testid={`diag-item-${item.id}`}
                    data-status={item.status}
                    className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${borderClass}`}
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      {icon}
                      <div className="min-w-0">
                        <div className="font-semibold text-white">
                          {t(item.titleKey as MessageKey, item.params)}
                        </div>
                        <p className="mt-0.5 leading-relaxed text-slate-300">
                          {t(item.detailKey as MessageKey, item.params)}
                        </p>
                      </div>
                    </div>
                    {item.fixAction && (
                      <button
                        type="button"
                        data-testid={`diag-fix-${item.id}`}
                        disabled={fixingId === item.id}
                        onClick={() => void handleFix(item)}
                        className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-white/[0.1] bg-white/[0.06] px-3 text-[11px] font-semibold text-white hover:bg-white/[0.12] disabled:opacity-50"
                      >
                        {fixingId === item.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : item.fixAction === 'start-server' ? (
                          <Play className="h-3 w-3" />
                        ) : null}
                        {fixLabel(item.fixAction)}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer: tóm tắt 1 dòng + nút Mời bạn bè */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] bg-white/[0.01] px-5 py-3.5">
          <p className="text-xs font-medium text-slate-300" data-testid="diagnose-summary">
            {result
              ? result.problemCount > 0
                ? t('diag.summaryProblems', { count: result.problemCount })
                : t('diag.summaryAllGood')
              : ''}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenInvite();
              }}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
            >
              <Share2 className="h-3.5 w-3.5" />
              {t('invite.btn')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-9 whitespace-nowrap rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 text-xs font-medium text-slate-200 hover:bg-white/[0.07]"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
