import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Globe,
  Info,
  Loader2,
  Server,
  ShieldAlert,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { ipc } from '../api/client';
import type { ServerSummary, ServerType } from '../types';
import { useI18n } from '../i18n';

interface CheckItem {
  id: string;
  label: string;
  ok: boolean;
  message: string;
  hint?: string;
}

interface RemoteScanResult {
  type: ServerType;
  mcVersion: string;
  levelName: string;
  maxPlayers: number;
  motd: string;
  pluginsCount: number;
  modsCount: number;
  worlds: string[];
  onlineNow: boolean;
  onlinePlayers: number;
}

interface PteroServerItem {
  identifier: string;
  uuid: string;
  name: string;
  node: string;
  description: string;
  memoryLimitMb: number;
  host: string;
  port: number;
  isSuspended: boolean;
  isInstalling: boolean;
}

interface RemoteServerWizardModalProps {
  onCreated: (server: ServerSummary) => void;
  onClose: () => void;
}

export function RemoteServerWizardModal({ onCreated, onClose }: RemoteServerWizardModalProps) {
  const { t, tr } = useI18n();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedKind, setSelectedKind] = useState<'ftp-rcon' | 'pterodactyl' | 'ssh' | 'aternos'>('ftp-rcon');

  // Form fields (FTP/SFTP + RCON)
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(25565);

  const [fileProtocol, setFileProtocol] = useState<'sftp' | 'ftp' | 'ftps' | 'none'>('sftp');
  const [fileHost, setFileHost] = useState('');
  const [filePort, setFilePort] = useState(22);
  const [fileUser, setFileUser] = useState('');
  const [filePassword, setFilePassword] = useState('');
  const [remoteDir, setRemoteDir] = useState('/');

  const [rconEnabled, setRconEnabled] = useState(true);
  const [rconHost, setRconHost] = useState('');
  const [rconPort, setRconPort] = useState(25575);
  const [rconPassword, setRconPassword] = useState('');

  // Form fields (Pterodactyl / Pelican)
  const [panelUrl, setPanelUrl] = useState('');
  const [panelApiKey, setPanelApiKey] = useState('');
  const [pteroLoading, setPteroLoading] = useState(false);
  const [pteroServers, setPteroServers] = useState<PteroServerItem[]>([]);
  const [selectedPtero, setSelectedPtero] = useState<PteroServerItem | null>(null);

  // Step 2: Test results
  const [testing, setTesting] = useState(false);
  const [checks, setChecks] = useState<CheckItem[]>([]);
  const [testPassed, setTestPassed] = useState(false);

  // Step 3: Scanned metadata
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<RemoteScanResult | null>(null);
  const [serverType, setServerType] = useState<ServerType>('paper');
  const [mcVersion, setMcVersion] = useState('1.21.4');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveRconHost = (rconHost || host).trim().toLowerCase();
  const showRconSecurityWarn =
    rconEnabled && effectiveRconHost && effectiveRconHost !== 'localhost' && effectiveRconHost !== '127.0.0.1';

  const handleFetchPteroServers = async () => {
    if (!panelUrl.trim() || !panelApiKey.trim()) {
      setError(t('remote.errPteroMissing'));
      return;
    }
    setPteroLoading(true);
    setError(null);
    setPteroServers([]);
    setSelectedPtero(null);
    try {
      const list = await ipc<PteroServerItem[]>('remote:pteroListServers', panelUrl.trim(), panelApiKey.trim());
      setPteroServers(list);
      if (list.length === 0) {
        setError(t('remote.errPteroEmpty'));
      } else if (list.length === 1) {
        setSelectedPtero(list[0]);
        setName(list[0].name);
        setHost(list[0].host);
        setPort(list[0].port);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPteroLoading(false);
    }
  };

  const buildPayload = () => {
    if (selectedKind === 'pterodactyl') {
      const effHost = selectedPtero?.host || host.trim();
      const effPort = selectedPtero?.port || Number(port) || 25565;
      return {
        kind: 'pterodactyl' as const,
        name: name.trim() || selectedPtero?.name || effHost || 'Pterodactyl Server',
        host: effHost,
        port: effPort,
        panelUrl: panelUrl.trim().replace(/\/+$/, ''),
        panelApiKey: panelApiKey.trim(),
        panelServerId: selectedPtero?.identifier || '',
        memoryLimitMb: selectedPtero?.memoryLimitMb || 2048,
        type: serverType,
        mcVersion: mcVersion.trim(),
      };
    }
    return {
      kind: 'ftp-rcon' as const,
      name: name.trim() || host.trim(),
      host: host.trim(),
      port: Number(port),
      fileProtocol,
      fileHost: (fileHost || host).trim(),
      filePort: Number(filePort),
      fileUser: fileUser.trim(),
      filePassword,
      remoteDir: remoteDir.trim() || '/',
      rconEnabled,
      rconHost: (rconHost || host).trim(),
      rconPort: Number(rconPort),
      rconPassword,
      type: serverType,
      mcVersion: mcVersion.trim(),
    };
  };

  const handleRunTest = async () => {
    setTesting(true);
    setError(null);
    setChecks([]);
    try {
      const res = await ipc<{ allOk: boolean; checks: CheckItem[] }>('remote:test', buildPayload());
      setChecks(res.checks);
      setTestPassed(res.allOk);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleGoStep3 = async () => {
    setStep(3);
    setScanning(true);
    setError(null);
    try {
      const res = await ipc<RemoteScanResult>('remote:scan', buildPayload());
      setScanned(res);
      setServerType(res.type);
      setMcVersion(res.mcVersion);
      if (!name.trim()) setName(res.motd ? res.motd.slice(0, 32) : host.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const srv = await ipc<ServerSummary>('remote:create', buildPayload());
      onCreated(srv);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
              <Cloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">{t('remote.title')}</h2>
              <p className="text-xs text-slate-400">
                {t('remote.stepLine', {
                  step,
                  label: step === 1 ? t('remote.step1') : step === 2 ? t('remote.step2') : t('remote.step3'),
                })}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">
            {error}
          </div>
        )}

        {/* ==================== STEP 1 ==================== */}
        {step === 1 && (
          <div className="mt-5 space-y-5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setSelectedKind('ftp-rcon')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  selectedKind === 'ftp-rcon'
                    ? 'border-indigo-500 bg-indigo-500/10'
                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Globe className="h-4 w-4 text-indigo-400" /> {t('remote.ftpTitle')}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{t('remote.ftpDesc')}</p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedKind('pterodactyl');
                  setError(null);
                }}
                className={`rounded-xl border p-3.5 text-left transition ${
                  selectedKind === 'pterodactyl'
                    ? 'border-sky-500 bg-sky-500/10'
                    : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Server className="h-4 w-4 text-sky-400" /> Pterodactyl / Pelican
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{t('remote.pteroDesc')}</p>
              </button>

              <button
                type="button"
                onClick={() => setSelectedKind('ssh')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  selectedKind === 'ssh'
                    ? 'border-emerald-500 bg-emerald-500/10'
                    : 'border-slate-800 bg-slate-950/60 opacity-75 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold text-white">
                  <span className="flex items-center gap-2">
                    <Terminal className="h-4 w-4 text-emerald-400" /> {t('remote.sshTitle')}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">{t('remote.sshBadge')}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">{t('remote.sshDesc')}</p>
              </button>

              <button
                type="button"
                onClick={() => setSelectedKind('aternos')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  selectedKind === 'aternos'
                    ? 'border-rose-500/50 bg-rose-500/10'
                    : 'border-slate-800 bg-slate-950/60 opacity-75 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
                  <Info className="h-4 w-4 text-rose-400" /> {t('remote.aternosTitle')}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{t('remote.aternosDesc')}</p>
              </button>
            </div>

            {selectedKind === 'aternos' && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
                {tr('remote.aternosNote', { bold: <strong>{t('remote.aternosBold')}</strong> })}
              </div>
            )}

            {selectedKind === 'ssh' && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
                {tr('remote.sshNote', {
                  ssh: <strong>VPS SSH</strong>,
                  ptero: <strong>Pterodactyl / Pelican</strong>,
                  ftp: <strong>FTP/SFTP + RCON</strong>,
                })}
              </div>
            )}

            {selectedKind === 'pterodactyl' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-3 text-xs text-sky-200">
                  {tr('remote.pteroGuide', {
                    title: <strong>{t('remote.pteroGuideTitle')}</strong>,
                    path: <strong>Account → API Credentials</strong>,
                    prefix: <code className="rounded bg-slate-800 px-1">ptlc_</code>,
                    storage: <code>safeStorage</code>,
                  })}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">URL Panel</label>
                    <input
                      type="url"
                      value={panelUrl}
                      onChange={(e) => setPanelUrl(e.target.value)}
                      placeholder="https://panel.myhost.com"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">Client API Key</label>
                    <input
                      type="password"
                      value={panelApiKey}
                      onChange={(e) => setPanelApiKey(e.target.value)}
                      placeholder="ptlc_xxxxxxxxxxxxxxxx"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  disabled={pteroLoading || !panelUrl.trim() || !panelApiKey.trim()}
                  onClick={handleFetchPteroServers}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  {pteroLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Server className="h-3.5 w-3.5" />}
                  {t('remote.pteroFetchBtn')}
                </button>

                {pteroServers.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-slate-300">
                      {t('remote.pteroSelectLabel', { count: pteroServers.length })}
                    </div>
                    <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                      {pteroServers.map((s) => {
                        const isSel = selectedPtero?.identifier === s.identifier;
                        return (
                          <button
                            key={s.identifier}
                            type="button"
                            onClick={() => {
                              setSelectedPtero(s);
                              setName(s.name);
                              setHost(s.host);
                              setPort(s.port);
                            }}
                            className={`w-full rounded-xl border p-3 text-left transition ${
                              isSel
                                ? 'border-sky-500 bg-sky-500/15'
                                : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-white">{s.name}</span>
                              <span className="font-mono text-[11px] text-slate-400">
                                {s.host}:{s.port}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-slate-400">
                              <span>ID: {s.identifier}</span>
                              <span>Node: {s.node}</span>
                              <span>RAM: {s.memoryLimitMb} MB</span>
                              {s.isSuspended && <span className="text-rose-400">{t('remote.pteroSuspended')}</span>}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={!selectedPtero}
                    onClick={() => {
                      setStep(2);
                      handleRunTest();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    {t('remote.testBtn')} <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {selectedKind === 'ftp-rcon' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-300">{t('remote.hostLabel')}</label>
                    <input
                      type="text"
                      required
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder={t('remote.hostPlaceholder')}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">{t('remote.gamePort')}</label>
                    <input
                      type="number"
                      value={port}
                      onChange={(e) => setPort(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>

                {/* File transfer section */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">{t('remote.fileAccess')}</span>
                    <select
                      value={fileProtocol}
                      onChange={(e) => {
                        const p = e.target.value as typeof fileProtocol;
                        setFileProtocol(p);
                        if (p === 'sftp') setFilePort(22);
                        else if (p === 'ftp' || p === 'ftps') setFilePort(21);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-white"
                    >
                      <option value="sftp">{t('remote.protoSftp')}</option>
                      <option value="ftps">{t('remote.protoFtps')}</option>
                      <option value="ftp">{t('remote.protoFtp')}</option>
                      <option value="none">{t('remote.protoNone')}</option>
                    </select>
                  </div>

                  {fileProtocol !== 'none' && (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <input
                        type="text"
                        value={fileHost}
                        onChange={(e) => setFileHost(e.target.value)}
                        placeholder={t('remote.fileHostPlaceholder', { host: host || t('remote.sameAsGameIp') })}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="number"
                        value={filePort}
                        onChange={(e) => setFilePort(Number(e.target.value))}
                        placeholder={t('remote.filePortPlaceholder')}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={fileUser}
                        onChange={(e) => setFileUser(e.target.value)}
                        placeholder={t('remote.fileUserPlaceholder')}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="password"
                        value={filePassword}
                        onChange={(e) => setFilePassword(e.target.value)}
                        placeholder={t('remote.filePassPlaceholder')}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={remoteDir}
                        onChange={(e) => setRemoteDir(e.target.value)}
                        placeholder={t('remote.remoteDirPlaceholder')}
                        className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white"
                      />
                    </div>
                  )}
                </div>

                {/* RCON section */}
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                  <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-white">
                    <span>{t('remote.rconToggle')}</span>
                    <input
                      type="checkbox"
                      checked={rconEnabled}
                      onChange={(e) => setRconEnabled(e.target.checked)}
                    />
                  </label>

                  {rconEnabled && (
                    <>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <input
                          type="text"
                          value={rconHost}
                          onChange={(e) => setRconHost(e.target.value)}
                          placeholder={t('remote.rconHostPlaceholder', { host: host || t('remote.sameAsGameIp') })}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                        <input
                          type="number"
                          value={rconPort}
                          onChange={(e) => setRconPort(Number(e.target.value))}
                          placeholder={t('remote.rconPortPlaceholder')}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                        <input
                          type="password"
                          value={rconPassword}
                          onChange={(e) => setRconPassword(e.target.value)}
                          placeholder={t('remote.rconPassPlaceholder')}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                      </div>
                      {showRconSecurityWarn && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>{t('remote.rconWarn')}</span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={!host.trim()}
                    onClick={() => {
                      setStep(2);
                      handleRunTest();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                  >
                    {t('remote.testBtn')} <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== STEP 2: CHECKLIST ==================== */}
        {step === 2 && (
          <div className="mt-5 space-y-4">
            <div className="space-y-2.5">
              {testing ? (
                <div className="flex flex-col items-center justify-center py-10 text-slate-300">
                  <Loader2 className="h-7 w-7 animate-spin text-indigo-400" />
                  <p className="mt-3 text-sm">{t('remote.testing', { host })}</p>
                </div>
              ) : (
                checks.map((c) => (
                  <div
                    key={c.id}
                    className={`rounded-xl border p-3.5 text-xs ${
                      c.ok
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {c.ok ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                      )}
                      <div>
                        <div className="font-semibold text-white">{c.label}</div>
                        <div className="mt-0.5">{c.message}</div>
                        {c.hint && <div className="mt-1 text-[11px] text-amber-300">{t('remote.hint', { hint: c.hint })}</div>}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> {t('remote.backEdit')}
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleRunTest}
                  disabled={testing}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-700"
                >
                  {t('playit.retry')}
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleGoStep3}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {testPassed ? t('remote.continueScan') : t('remote.continueAnyway')} <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== STEP 3: SCAN & SAVE ==================== */}
        {step === 3 && (
          <form onSubmit={handleSave} className="mt-5 space-y-4">
            {scanning ? (
              <div className="flex flex-col items-center justify-center py-10 text-slate-300">
                <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                <p className="mt-3 text-sm">{t('remote.scanning')}</p>
              </div>
            ) : (
              <>
                {scanned && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs text-slate-300">
                    <div>
                      {tr('remote.scannedSummary', {
                        plugins: <strong>{scanned.pluginsCount}</strong>,
                        mods: <strong>{scanned.modsCount}</strong>,
                        worlds: <strong>{scanned.worlds.length > 0 ? scanned.worlds.join(', ') : scanned.levelName}</strong>,
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-300">{t('remote.displayNameApp')}</label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.type')}</label>
                    <select
                      value={serverType}
                      onChange={(e) => setServerType(e.target.value as ServerType)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="paper">Paper</option>
                      <option value="purpur">Purpur</option>
                      <option value="vanilla">Vanilla</option>
                      <option value="fabric">Fabric</option>
                      <option value="forge">Forge</option>
                      <option value="neoforge">NeoForge</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">{t('create.mcVersion')}</label>
                    <input
                      type="text"
                      required
                      value={mcVersion}
                      onChange={(e) => setMcVersion(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                </div>

                {selectedKind === 'ftp-rcon' && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>{t('remote.ftpLimitation')}</span>
                  </div>
                )}

                <div className="flex justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> {t('remote.back')}
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t('remote.saveOpen')}
                  </button>
                </div>
              </>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
