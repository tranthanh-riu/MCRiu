import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileKey, Fingerprint, KeyRound, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import { ipc, onSshProgress } from '../api/client';
import type { ServerSummary, ServerType } from '../types';
import { useI18n } from '../i18n';

interface SshCheck {
  id: string;
  label: string;
  ok: boolean;
  message: string;
  hint?: string;
}

interface SshProbe {
  os: string;
  arch: string;
  cpus: number;
  memTotalMb: number;
  diskFreeMb: number | null;
  user: string;
  home: string;
}

interface SshTestResult {
  allOk: boolean;
  checks: SshCheck[];
  fingerprint: string | null;
  probe: SshProbe | null;
  resolvedDir: string | null;
  existingJar: string | null;
}

const NEW_TYPES: Array<{ id: ServerType; label: string }> = [
  { id: 'paper', label: 'Paper (plugin)' },
  { id: 'purpur', label: 'Purpur (plugin)' },
  { id: 'fabric', label: 'Fabric (mod)' },
  { id: 'vanilla', label: 'Vanilla' },
];

const inputCls = 'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-600';
const labelCls = 'mb-1 block text-xs font-medium text-slate-300';

export function SshServerPanel({ onCreated, onClose }: { onCreated: (s: ServerSummary) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [sshPort, setSshPort] = useState(22);
  const [user, setUser] = useState('root');
  const [authMode, setAuthMode] = useState<'password' | 'key'>('password');
  const [password, setPassword] = useState('');
  const [keyText, setKeyText] = useState('');
  const [keyName, setKeyName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [remoteDir, setRemoteDir] = useState('~/minecraft');
  const [type, setType] = useState<ServerType>('paper');
  const [versions, setVersions] = useState<string[]>([]);
  const [mcVersion, setMcVersion] = useState('');
  const [gamePort, setGamePort] = useState(25565);
  const [ramGb, setRamGb] = useState(2);
  const [eula, setEula] = useState(false);

  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<SshTestResult | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ServerSummary | null>(null);

  useEffect(() => {
    let alive = true;
    ipc<{ versions: string[] }>('versions:list', type)
      .then((r) => {
        if (!alive) return;
        setVersions(r.versions);
        setMcVersion((cur) => (cur && r.versions.includes(cur) ? cur : r.versions[0] || ''));
      })
      .catch(() => alive && setVersions([]));
    return () => {
      alive = false;
    };
  }, [type, mode]);

  // đổi thông tin đăng nhập thì phải kiểm tra lại
  useEffect(() => {
    setResult(null);
    setTrusted(false);
  }, [host, sshPort, user, authMode, password, keyText, passphrase, mode, remoteDir]);

  const payload = () => ({
    name: name.trim() || undefined,
    sshHost: host.trim(),
    sshPort: Number(sshPort) || 22,
    sshUser: user.trim(),
    sshPassword: authMode === 'password' ? password : undefined,
    sshPrivateKey: authMode === 'key' ? keyText : undefined,
    sshPassphrase: authMode === 'key' && passphrase ? passphrase : undefined,
    sshFingerprint: trusted && result?.fingerprint ? result.fingerprint : undefined,
    remoteDir: remoteDir.trim(),
    mode,
    type,
    mcVersion,
    port: Number(gamePort) || 25565,
    maxRamMb: Math.round(ramGb * 1024),
    eulaAccepted: eula,
  });

  const pickKey = async () => {
    setError(null);
    try {
      const r = await ipc<{ canceled: boolean; fileName?: string; key?: string }>('remote:pickSshKey');
      if (!r.canceled && r.key) {
        setKeyText(r.key);
        setKeyName(r.fileName || 'key');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runTest = async () => {
    setTesting(true);
    setError(null);
    setResult(null);
    setTrusted(false);
    try {
      const r = await ipc<SshTestResult>('remote:sshTest', { ...payload(), sshFingerprint: undefined });
      setResult(r);
      if (r.probe && r.probe.memTotalMb > 0) {
        const suggest = Math.max(1, Math.min(8, Math.floor((r.probe.memTotalMb - 768) / 1024)));
        setRamGb(suggest);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    setProgress([]);
    const unsub = onSshProgress((m) => setProgress((p) => [...p.slice(-30), m]));
    try {
      const r = await ipc<{ server: ServerSummary; notes: string[] }>('remote:sshCreate', payload());
      const shown = r.notes.filter(Boolean);
      if (shown.length === 0) {
        onCreated(r.server);
      } else {
        setNotes(shown);
        setCreated(r.server);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      unsub();
      setBusy(false);
    }
  };

  const canTest =
    host.trim() && user.trim() && remoteDir.trim() && (authMode === 'password' ? password : keyText) && !testing && !busy;
  const canCreate =
    result?.allOk && trusted && !busy && (mode === 'existing' || (eula && mcVersion)) && (mode === 'new' || mcVersion);
  const maxRamGb = result?.probe ? Math.max(1, Math.floor(result.probe.memTotalMb / 1024)) : 16;

  return (
    <div className="space-y-4" data-testid="ssh-panel">
      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-emerald-200">
        {t('ssh.intro')}
      </div>

      {/* Đăng nhập */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_90px]">
        <div>
          <label className={labelCls}>{t('ssh.host')}</label>
          <input data-testid="ssh-host" className={inputCls} value={host} onChange={(e) => setHost(e.target.value)} placeholder="123.45.67.89" />
        </div>
        <div>
          <label className={labelCls}>{t('ssh.port')}</label>
          <input data-testid="ssh-port" type="number" className={inputCls} value={sshPort} onChange={(e) => setSshPort(Number(e.target.value))} />
        </div>
      </div>
      <div>
        <label className={labelCls}>{t('ssh.user')}</label>
        <input data-testid="ssh-user" className={inputCls} value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" />
      </div>

      <div className="flex gap-2">
        {(['password', 'key'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setAuthMode(m)}
            className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition ${
              authMode === m ? 'border-emerald-500 bg-emerald-500/10 text-white' : 'border-slate-800 text-slate-400 hover:border-slate-700'
            }`}
          >
            {m === 'password' ? <KeyRound className="mr-1 inline h-3.5 w-3.5" /> : <FileKey className="mr-1 inline h-3.5 w-3.5" />}
            {m === 'password' ? t('ssh.authPassword') : t('ssh.authKey')}
          </button>
        ))}
      </div>
      {authMode === 'password' ? (
        <div>
          <label className={labelCls}>{t('ssh.password')}</label>
          <input data-testid="ssh-password" type="password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={pickKey}
            className="w-full rounded-lg border border-dashed border-slate-700 px-3 py-2.5 text-xs text-slate-300 hover:border-emerald-500/60"
          >
            {keyName ? `🔑 ${keyName}` : t('ssh.pickKey')}
          </button>
          <input
            type="password"
            className={inputCls}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder={t('ssh.passphrase')}
          />
        </div>
      )}

      {/* Server */}
      <div className="flex gap-2">
        {(['new', 'existing'] as const).map((m) => (
          <button
            key={m}
            type="button"
            data-testid={`ssh-mode-${m}`}
            onClick={() => setMode(m)}
            className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium transition ${
              mode === m ? 'border-emerald-500 bg-emerald-500/10 text-white' : 'border-slate-800 text-slate-400 hover:border-slate-700'
            }`}
          >
            {m === 'new' ? t('ssh.modeNew') : t('ssh.modeExisting')}
          </button>
        ))}
      </div>
      <div>
        <label className={labelCls}>{t('ssh.dir')}</label>
        <input data-testid="ssh-dir" className={inputCls} value={remoteDir} onChange={(e) => setRemoteDir(e.target.value)} placeholder="~/minecraft" />
        <p className="mt-1 text-[11px] text-slate-500">{mode === 'new' ? t('ssh.dirHintNew') : t('ssh.dirHintExisting')}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label className={labelCls}>{t('create.type')}</label>
          <select data-testid="ssh-type" className={inputCls} value={type} onChange={(e) => setType(e.target.value as ServerType)}>
            {(mode === 'new'
              ? NEW_TYPES
              : [...NEW_TYPES, { id: 'forge' as ServerType, label: 'Forge' }, { id: 'neoforge' as ServerType, label: 'NeoForge' }]
            ).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>{t('create.mcVersion')}</label>
          <select data-testid="ssh-version" className={inputCls} value={mcVersion} onChange={(e) => setMcVersion(e.target.value)}>
            {versions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>{t('ssh.gamePort')}</label>
          <input type="number" className={inputCls} value={gamePort} onChange={(e) => setGamePort(Number(e.target.value))} />
        </div>
      </div>
      <div>
        <label className={labelCls}>
          {t('ssh.ram')}: <span className="text-emerald-400">{ramGb} GB</span>
        </label>
        <input
          type="range"
          min={1}
          max={maxRamGb}
          step={0.5}
          value={Math.min(ramGb, maxRamGb)}
          onChange={(e) => setRamGb(Number(e.target.value))}
          className="w-full accent-emerald-500"
        />
      </div>
      <div>
        <label className={labelCls}>{t('ssh.name')}</label>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={host ? `VPS ${host}` : 'VPS'} />
      </div>

      {/* Kiểm tra */}
      <button
        type="button"
        data-testid="ssh-test"
        disabled={!canTest}
        onClick={runTest}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
      >
        {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {testing ? t('ssh.testing') : t('ssh.testBtn')}
      </button>

      {result && (
        <div className="space-y-2" data-testid="ssh-checks">
          {result.checks.map((c) => (
            <div key={c.id} className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs">
              {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />}
              <div>
                <div className="font-medium text-white">{c.label}</div>
                <div className="text-slate-400">{c.message}</div>
                {c.hint && <div className="mt-1 text-amber-300">{c.hint}</div>}
              </div>
            </div>
          ))}
          {result.fingerprint && result.probe && (
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5 text-xs text-sky-100">
              <input type="checkbox" data-testid="ssh-trust" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} className="mt-0.5" />
              <span>
                <Fingerprint className="mr-1 inline h-3.5 w-3.5" />
                {t('ssh.trust')}
                <code className="mt-1 block break-all text-[10px] text-sky-300">{result.fingerprint}</code>
              </span>
            </label>
          )}
        </div>
      )}

      {result?.allOk && mode === 'new' && (
        <label className="flex cursor-pointer items-start gap-2 text-xs text-slate-300">
          <input type="checkbox" data-testid="ssh-eula" checked={eula} onChange={(e) => setEula(e.target.checked)} className="mt-0.5" />
          <span>
            {t('ssh.eula')}{' '}
            <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer" className="text-indigo-400 underline">
              Minecraft EULA
            </a>
          </span>
        </label>
      )}

      {progress.length > 0 && (
        <pre className="max-h-40 overflow-y-auto rounded-lg border border-slate-800 bg-black/40 p-2.5 text-[11px] text-slate-300" data-testid="ssh-progress">
          {progress.join('\n')}
        </pre>
      )}
      {notes.map((n) => (
        <div key={n} className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
          {n}
        </div>
      ))}
      {error && <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300 hover:bg-slate-800">
          {t('common.cancel')}
        </button>
        {created ? (
          <button
            type="button"
            data-testid="ssh-open"
            onClick={() => onCreated(created)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> {t('ssh.openServer')}
          </button>
        ) : (
        <button
          type="button"
          data-testid="ssh-create"
          disabled={!canCreate}
          onClick={create}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          {busy ? t('ssh.creating') : mode === 'new' ? t('ssh.createNew') : t('ssh.createExisting')}
        </button>
        )}
      </div>
    </div>
  );
}
