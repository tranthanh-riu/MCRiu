import React, { lazy, Suspense, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCode, Save, Shield, Terminal, Upload, X } from 'lucide-react';
import { getPathsFromFiles, ipc } from '../api/client';
import { useT } from '../i18n';
import { useConfirm } from './ConfirmDialog';

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })));

interface ConfigFileItem {
  relativePath: string;
  name: string;
  sizeBytes: number;
  format: 'yaml' | 'toml' | 'json' | 'text';
}

interface AddonDetailData {
  addon: {
    fileName: string;
    enabled: boolean;
    source: string;
    iconUrl: string | null;
    meta: {
      id: string;
      name: string;
      version: string;
      authors: string[];
      description: string;
      commands: Array<{ name: string; description?: string; usage?: string; permission?: string }>;
      permissions: Array<{ name: string; description?: string; default?: string }>;
    };
    compatibility: {
      severity: 'ok' | 'warn' | 'error';
      messages: string[];
    };
  };
  configFiles: ConfigFileItem[];
}

interface AddonDetailModalProps {
  serverId: string;
  fileName: string;
  onClose: () => void;
}

export function AddonDetailModal({ serverId, fileName, onClose }: AddonDetailModalProps) {
  const t = useT();
  const confirm = useConfirm();
  const [detail, setDetail] = useState<AddonDetailData | null>(null);
  const [selectedConfig, setSelectedConfig] = useState<ConfigFileItem | null>(null);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syntaxError, setSyntaxError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [tab, setTab] = useState<'info' | 'config'>('info');
  const [dragOverConfig, setDragOverConfig] = useState(false);

  const loadDetail = async () => {
    setLoading(true);
    try {
      const data = await ipc<AddonDetailData>('addons:detail', serverId, fileName);
      setDetail(data);
      if (data.configFiles.length > 0 && !selectedConfig) {
        await openConfig(data.configFiles[0]);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDetail();
  }, [serverId, fileName]);

  const openConfig = async (cfg: ConfigFileItem) => {
    setSelectedConfig(cfg);
    setSyntaxError(null);
    setStatusMsg(null);
    try {
      const res = await ipc<{ content: string }>('addons:config:read', serverId, cfg.relativePath);
      setContent(res.content);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveConfig = async (createBackup = false) => {
    if (!selectedConfig) return;
    setSaving(true);
    setSyntaxError(null);
    setStatusMsg(null);
    try {
      const check = await ipc<{ valid: boolean; error?: string }>(
        'addons:config:validate',
        selectedConfig.relativePath,
        content
      );
      if (!check.valid) {
        setSyntaxError(check.error || t('addonDetail.syntaxErrorDefault'));
        setSaving(false);
        return;
      }

      const res = await ipc<{ ok: boolean; backupPath?: string }>(
        'addons:config:save',
        serverId,
        selectedConfig.relativePath,
        content,
        createBackup
      );
      setStatusMsg(
        res.backupPath
          ? t('addonDetail.savedBackup', { path: res.backupPath })
          : t('addonDetail.savedOk')
      );
    } catch (err) {
      setSyntaxError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDropConfig = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverConfig(false);
    if (!selectedConfig) return;
    const dropped = e.dataTransfer.files?.[0];
    if (!dropped) return;
    if (!/\.(ya?ml|toml|json|properties|conf|cfg)$/i.test(dropped.name)) {
      setSyntaxError(t('addonDetail.dropInvalid'));
      return;
    }
    const ok = await confirm({
      message: t('addonDetail.dropConfirm', { target: selectedConfig.name, src: dropped.name }),
      danger: false,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const paths = getPathsFromFiles([dropped]);
      let res: { ok: boolean; backupPath?: string };
      if (paths[0]) {
        res = await ipc<{ ok: boolean; backupPath?: string }>(
          'addons:config:overwriteFromPath',
          serverId,
          selectedConfig.relativePath,
          paths[0]
        );
        const reloaded = await ipc<{ content: string }>('addons:config:read', serverId, selectedConfig.relativePath);
        setContent(reloaded.content);
      } else {
        const text = await dropped.text();
        setContent(text);
        res = await ipc<{ ok: boolean; backupPath?: string }>(
          'addons:config:save',
          serverId,
          selectedConfig.relativePath,
          text,
          true
        );
      }
      setStatusMsg(t('addonDetail.overwritten', { path: res.backupPath || '.bak' }));
      setSyntaxError(null);
    } catch (err) {
      setSyntaxError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="addon-detail-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            {detail?.addon.iconUrl ? (
              <img src={detail.addon.iconUrl} alt="" className="h-10 w-10 rounded-xl object-cover" />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 text-emerald-400">
                <FileCode className="h-5 w-5" />
              </div>
            )}
            <div>
              <h2 className="text-lg font-bold text-white">{detail?.addon.meta.name || fileName}</h2>
              <p className="text-xs text-slate-400">
                {t('addonDetail.version', { version: detail?.addon.meta.version || '...', file: fileName })}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/40 px-6">
          <button
            onClick={() => setTab('info')}
            className={`border-b-2 px-3 py-2.5 text-sm font-medium ${
              tab === 'info' ? 'border-emerald-500 text-emerald-400' : 'border-transparent text-slate-400'
            }`}
          >
            {t('addonDetail.tabInfo')}
          </button>
          <button
            data-testid="addon-detail-tab-config"
            onClick={() => setTab('config')}
            className={`border-b-2 px-3 py-2.5 text-sm font-medium ${
              tab === 'config' ? 'border-emerald-500 text-emerald-400' : 'border-transparent text-slate-400'
            }`}
          >
            {t('addonDetail.tabConfig', { count: detail?.configFiles.length || 0 })}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {loading ? (
            <p className="text-sm text-slate-400">{t('addonDetail.loading')}</p>
          ) : !detail ? (
            <p className="text-sm text-rose-400">{statusMsg || t('addonDetail.loadFail')}</p>
          ) : tab === 'info' ? (
            <div className="space-y-5">
              {detail.addon.meta.description && (
                <p className="text-sm text-slate-300">{detail.addon.meta.description}</p>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs">
                  <div className="text-slate-500">{t('addonDetail.authors')}</div>
                  <div className="mt-1 font-medium text-slate-200">
                    {detail.addon.meta.authors.length > 0 ? detail.addon.meta.authors.join(', ') : t('addonDetail.unknown')}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs">
                  <div className="text-slate-500">{t('addonDetail.idSource')}</div>
                  <div className="mt-1 font-mono text-slate-200">
                    {detail.addon.meta.id} • <span className="uppercase text-emerald-400">{detail.addon.source}</span>
                  </div>
                </div>
              </div>

              {/* Compatibility */}
              <div
                className={`rounded-xl border p-3.5 text-xs ${
                  detail.addon.compatibility.severity === 'ok'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                    : detail.addon.compatibility.severity === 'warn'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                }`}
              >
                {detail.addon.compatibility.messages.map((m, i) => (
                  <div key={i} className="flex items-center gap-2">
                    {detail.addon.compatibility.severity === 'ok' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                    )}
                    <span>{m}</span>
                  </div>
                ))}
              </div>

              {/* Commands */}
              {detail.addon.meta.commands.length > 0 && (
                <div>
                  <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-white">
                    <Terminal className="h-4 w-4 text-emerald-400" /> {t('addonDetail.commands', { count: detail.addon.meta.commands.length })}
                  </h3>
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-950 text-slate-400">
                        <tr>
                          <th className="px-3 py-2">{t('addonDetail.colCmd')}</th>
                          <th className="px-3 py-2">{t('addonDetail.colDesc')}</th>
                          <th className="px-3 py-2">Permission</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {detail.addon.meta.commands.map((c) => (
                          <tr key={c.name}>
                            <td className="px-3 py-2 font-mono text-emerald-300">/{c.name}</td>
                            <td className="px-3 py-2 text-slate-300">{c.description || '—'}</td>
                            <td className="px-3 py-2 font-mono text-slate-400">{c.permission || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Permissions */}
              {detail.addon.meta.permissions.length > 0 && (
                <div>
                  <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-white">
                    <Shield className="h-4 w-4 text-sky-400" /> {t('addonDetail.permissions', { count: detail.addon.meta.permissions.length })}
                  </h3>
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-950 text-slate-400">
                        <tr>
                          <th className="px-3 py-2">Node</th>
                          <th className="px-3 py-2">{t('addonDetail.colDesc')}</th>
                          <th className="px-3 py-2">{t('addonDetail.colDefault')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {detail.addon.meta.permissions.map((p) => (
                          <tr key={p.name}>
                            <td className="px-3 py-2 font-mono text-sky-300">{p.name}</td>
                            <td className="px-3 py-2 text-slate-300">{p.description || '—'}</td>
                            <td className="px-3 py-2 text-slate-400">{p.default || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div
              data-testid="config-dropzone"
              onDragEnter={(e) => {
                e.preventDefault();
                setDragOverConfig(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverConfig(true);
              }}
              onDragLeave={() => setDragOverConfig(false)}
              onDrop={handleDropConfig}
              className={`space-y-4 rounded-xl transition ${
                dragOverConfig ? 'ring-2 ring-emerald-500 bg-emerald-500/5 p-2' : ''
              }`}
            >
              {detail.configFiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
                  {t('addonDetail.noConfig', { name: detail.addon.meta.name })}
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {detail.configFiles.map((cfg) => (
                        <button
                          key={cfg.relativePath}
                          onClick={() => openConfig(cfg)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                            selectedConfig?.relativePath === cfg.relativePath
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          {cfg.name}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="hidden items-center gap-1 text-[11px] text-slate-500 sm:inline-flex">
                        <Upload className="h-3.5 w-3.5" /> {t('addonDetail.dropHint')}
                      </span>
                      <button
                        onClick={() => handleSaveConfig(false)}
                        disabled={saving || !selectedConfig}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" /> {saving ? t('props.saving') : t('addonDetail.validateSave')}
                      </button>
                    </div>
                  </div>

                  {syntaxError && (
                    <div
                      data-testid="config-syntax-error"
                      className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300"
                    >
                      <strong>{t('addonDetail.syntaxLabel')}</strong> {syntaxError}
                    </div>
                  )}
                  {statusMsg && (
                    <div
                      data-testid="config-status-msg"
                      className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300"
                    >
                      {statusMsg}
                    </div>
                  )}

                  {selectedConfig && (
                    <Suspense fallback={<div className="py-6 text-center text-xs text-slate-400">{t('files.loadingEditor')}</div>}>
                      <CodeEditor value={content} onChange={setContent} format={selectedConfig.format} />
                    </Suspense>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
