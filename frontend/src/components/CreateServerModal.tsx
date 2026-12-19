import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Loader2, Server, X } from 'lucide-react';
import { ipc } from '../api/client';
import type { JavaInstallation, RamMode, ServerSummary, ServerType } from '../types';
import { useI18n, type MessageKey } from '../i18n';

interface RamRecommendationResp {
  totalRamMb: number;
  freeRamMb: number;
  recommendedMinMb: number;
  recommendedMaxMb: number;
  suggestedMb: number;
  reason: string;
  warningLevel: 'none' | 'warn' | 'danger';
  warningMessage: string | null;
}

interface CreateServerModalProps {
  onCreated: (server: ServerSummary) => void;
  onClose: () => void;
  onOpenJavaManager: (requiredMajor?: number) => void;
}

const SERVER_TYPES: Array<{ id: ServerType; name: string; descKey: MessageKey; disabled?: boolean }> = [
  { id: 'paper', name: 'Paper', descKey: 'create.typePaper' },
  { id: 'purpur', name: 'Purpur', descKey: 'create.typePurpur' },
  { id: 'vanilla', name: 'Vanilla', descKey: 'create.typeVanilla' },
  { id: 'fabric', name: 'Fabric', descKey: 'create.typeFabric' },
  { id: 'forge', name: 'Forge', descKey: 'create.typeForge' },
  { id: 'neoforge', name: 'NeoForge', descKey: 'create.typeNeoForge' },
];

export function CreateServerModal({ onCreated, onClose, onOpenJavaManager }: CreateServerModalProps) {
  const { t, tr } = useI18n();
  const [name, setName] = useState('My Minecraft Server');
  const [type, setType] = useState<ServerType>('paper');
  const [versions, setVersions] = useState<string[]>([]);
  const [mcVersion, setMcVersion] = useState('');
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [minRamMb, setMinRamMb] = useState(1024);
  const [maxRamMb, setMaxRamMb] = useState(2048);
  const [ramMode, setRamMode] = useState<RamMode>('balanced');
  const [ramRec, setRamRec] = useState<RamRecommendationResp | null>(null);
  const [port, setPort] = useState(25565);
  const [autoRestart, setAutoRestart] = useState(false);

  const [javaCheck, setJavaCheck] = useState<{
    requiredMajor: number;
    match: JavaInstallation | null;
    usedNewerFallback?: boolean;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingVersions(true);
    setError(null);
    ipc<{ versions: string[] }>('versions:list', type)
      .then((res) => {
        if (!active) return;
        setVersions(res.versions);
        if (res.versions.length > 0) {
          setMcVersion(res.versions[0]);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setVersions([]);
      })
      .finally(() => {
        if (active) setLoadingVersions(false);
      });
    return () => {
      active = false;
    };
  }, [type]);

  useEffect(() => {
    if (!mcVersion) return;
    let active = true;
    ipc<{ requiredMajor: number; match: JavaInstallation | null; usedNewerFallback?: boolean }>(
      'java:check',
      mcVersion,
      type
    )
      .then((res) => {
        if (active) setJavaCheck(res);
      })
      .catch(() => {
        if (active) setJavaCheck(null);
      });
    return () => {
      active = false;
    };
  }, [mcVersion, type]);

  useEffect(() => {
    ipc<RamRecommendationResp>('system:ramRecommendation', {
      serverType: type,
      selectedMaxRamMb: Number(maxRamMb),
    })
      .then((res) => setRamRec(res))
      .catch(() => {});
  }, [type, maxRamMb]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await ipc<{ server: ServerSummary }>('servers:create', {
        name,
        type,
        mcVersion,
        minRamMb: Number(minRamMb),
        maxRamMb: Number(maxRamMb),
        ramMode,
        port: Number(port),
        autoRestart,
      });
      onCreated(res.server);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white" data-testid="create-modal-title">
                {t('create.title')}
              </h2>
              <p className="text-xs text-slate-400">{t('create.subtitle')}</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.name')}</label>
            <input
              type="text"
              data-testid="create-server-name-input"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('create.namePlaceholder')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.type')}</label>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {SERVER_TYPES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={item.disabled}
                  onClick={() => setType(item.id)}
                  className={`rounded-xl border p-3 text-left transition ${
                    type === item.id
                      ? 'border-emerald-500 bg-emerald-500/10 text-white'
                      : item.disabled
                      ? 'cursor-not-allowed border-slate-800/60 bg-slate-950/30 text-slate-500 opacity-60'
                      : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="text-sm font-semibold">{item.name}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-slate-400">{t(item.descKey)}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.mcVersion')}</label>
              <div className="relative">
                <select
                  value={mcVersion}
                  onChange={(e) => setMcVersion(e.target.value)}
                  disabled={loadingVersions || versions.length === 0}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500 disabled:opacity-50"
                >
                  {loadingVersions ? (
                    <option>{t('create.loadingVersions')}</option>
                  ) : (
                    versions.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.port')}</label>
              <input
                type="number"
                min={1024}
                max={65535}
                required
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {javaCheck && (
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 text-sm ${
                javaCheck.match
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {javaCheck.match ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                )}
                <div>
                  {javaCheck.match ? (
                    <span>
                      {tr('create.javaReady', {
                        mc: <strong>{mcVersion}</strong>,
                        req: javaCheck.requiredMajor,
                        found: <strong>Java {javaCheck.match.rawVersion}</strong>,
                        newer: javaCheck.usedNewerFallback ? t('create.javaNewer') : '',
                      })}
                    </span>
                  ) : (
                    <span>
                      {tr('create.javaMissing', {
                        mc: <strong>{mcVersion}</strong>,
                        req: <strong>Java {javaCheck.requiredMajor}</strong>,
                        auto: <strong>{t('create.javaAutoDownload', { major: javaCheck.requiredMajor })}</strong>,
                      })}
                    </span>
                  )}
                </div>
              </div>
              {!javaCheck.match && (
                <button
                  type="button"
                  onClick={() => onOpenJavaManager(javaCheck.requiredMajor)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                >
                  <Download className="h-3.5 w-3.5" /> {t('create.downloadJava', { major: javaCheck.requiredMajor })}
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.ramMode')}</label>
              <select
                value={ramMode}
                onChange={(e) => setRamMode(e.target.value as RamMode)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              >
                <option value="balanced">{t('create.ramBalanced')}</option>
                <option value="eco">{t('create.ramEco')}</option>
                <option value="performance">{t('create.ramPerformance')}</option>
                <option value="custom">{t('create.ramCustom')}</option>
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.minRam')}</label>
              <input
                type="number"
                min={256}
                step={256}
                required
                value={minRamMb}
                onChange={(e) => setMinRamMb(Number(e.target.value))}
                className="tabular w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-300">{t('create.maxRam')}</label>
              <input
                type="number"
                min={512}
                step={256}
                required
                value={maxRamMb}
                onChange={(e) => setMaxRamMb(Number(e.target.value))}
                className="tabular w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {ramRec && (
            <div className="space-y-2">
              <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5 text-xs text-slate-400">
                <span className="text-slate-200">{ramRec.reason}</span>{' '}
                {tr('create.hostRam', {
                  total: <span className="tabular text-slate-200">{(ramRec.totalRamMb / 1024).toFixed(1)}</span>,
                  free: <span className="tabular text-slate-200">{(ramRec.freeRamMb / 1024).toFixed(1)}</span>,
                })}
              </div>
              {ramRec.warningLevel !== 'none' && ramRec.warningMessage && (
                <div
                  className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                    ramRec.warningLevel === 'danger'
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{ramRec.warningMessage}</span>
                </div>
              )}
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={autoRestart}
              onChange={(e) => setAutoRestart(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
            />
            {t('create.autoRestart')}
          </label>

          <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting || !mcVersion}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? t('create.creating') : t('create.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
