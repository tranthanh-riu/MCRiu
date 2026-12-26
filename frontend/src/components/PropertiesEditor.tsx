import { useEffect, useState } from 'react';
import { Eye, EyeOff, Save, Search, Sliders } from 'lucide-react';
import { ipc } from '../api/client';
import type { ServerSummary } from '../types';
import { useT, type MessageKey } from '../i18n';
import { useConfirm } from './ConfirmDialog';

interface PropFieldDef {
  key: string;
  labelKey: MessageKey;
  descKey: MessageKey;
  type: 'text' | 'number' | 'boolean' | 'select';
  /** Ẩn giá trị như mật khẩu, có nút con mắt để xem (vd. seed) */
  secret?: boolean;
  options?: Array<{ value: string; labelKey: MessageKey }>;
  defaultVal: string;
}

const PROPERTY_FIELDS: PropFieldDef[] = [
  { key: 'motd', labelKey: 'props.motd.label', descKey: 'props.motd.desc', type: 'text', defaultVal: 'A Minecraft Server' },
  {
    key: 'gamemode',
    labelKey: 'props.gamemode.label',
    descKey: 'props.gamemode.desc',
    type: 'select',
    options: [
      { value: 'survival', labelKey: 'props.gamemode.survival' },
      { value: 'creative', labelKey: 'props.gamemode.creative' },
      { value: 'adventure', labelKey: 'props.gamemode.adventure' },
      { value: 'spectator', labelKey: 'props.gamemode.spectator' },
    ],
    defaultVal: 'survival',
  },
  {
    key: 'difficulty',
    labelKey: 'props.difficulty.label',
    descKey: 'props.difficulty.desc',
    type: 'select',
    options: [
      { value: 'peaceful', labelKey: 'props.difficulty.peaceful' },
      { value: 'easy', labelKey: 'props.difficulty.easy' },
      { value: 'normal', labelKey: 'props.difficulty.normal' },
      { value: 'hard', labelKey: 'props.difficulty.hard' },
    ],
    defaultVal: 'normal',
  },
  { key: 'max-players', labelKey: 'props.maxPlayers.label', descKey: 'props.maxPlayers.desc', type: 'number', defaultVal: '20' },
  { key: 'server-port', labelKey: 'props.port.label', descKey: 'props.port.desc', type: 'number', defaultVal: '25565' },
  { key: 'online-mode', labelKey: 'props.onlineMode.label', descKey: 'props.onlineMode.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'pvp', labelKey: 'props.pvp.label', descKey: 'props.pvp.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'white-list', labelKey: 'props.whitelist.label', descKey: 'props.whitelist.desc', type: 'boolean', defaultVal: 'false' },
  { key: 'view-distance', labelKey: 'props.viewDist.label', descKey: 'props.viewDist.desc', type: 'number', defaultVal: '10' },
  { key: 'simulation-distance', labelKey: 'props.simDist.label', descKey: 'props.simDist.desc', type: 'number', defaultVal: '10' },
  { key: 'hardcore', labelKey: 'props.hardcore.label', descKey: 'props.hardcore.desc', type: 'boolean', defaultVal: 'false' },
  { key: 'allow-flight', labelKey: 'props.allowFlight.label', descKey: 'props.allowFlight.desc', type: 'boolean', defaultVal: 'false' },
  { key: 'allow-nether', labelKey: 'props.allowNether.label', descKey: 'props.allowNether.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'enable-command-block', labelKey: 'props.cmdBlock.label', descKey: 'props.cmdBlock.desc', type: 'boolean', defaultVal: 'false' },
  { key: 'spawn-protection', labelKey: 'props.spawnProt.label', descKey: 'props.spawnProt.desc', type: 'number', defaultVal: '16' },
  { key: 'spawn-monsters', labelKey: 'props.spawnMonsters.label', descKey: 'props.spawnMonsters.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'spawn-animals', labelKey: 'props.spawnAnimals.label', descKey: 'props.spawnAnimals.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'spawn-npcs', labelKey: 'props.spawnNpcs.label', descKey: 'props.spawnNpcs.desc', type: 'boolean', defaultVal: 'true' },
  { key: 'level-seed', labelKey: 'props.levelSeed.label', descKey: 'props.levelSeed.desc', type: 'text', defaultVal: '', secret: true },
];

export function PropertiesEditor({
  server,
  onSaved,
}: {
  server: ServerSummary;
  onSaved?: (properties: Record<string, string>) => void;
}) {
  const t = useT();
  const confirm = useConfirm();
  const [props, setProps] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [shownSecrets, setShownSecrets] = useState<Set<string>>(new Set());
  const toggleSecret = (key: string) =>
    setShownSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    ipc<{ properties: Record<string, string> }>('properties:get', server.id)
      .then((res) => setProps(res.properties))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [server.id]);

  const setVal = (key: string, val: string) => {
    setProps((prev) => ({ ...prev, [key]: val }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await ipc<{ properties: Record<string, string> }>('properties:save', server.id, props);
      setProps(res.properties);
      onSaved?.(res.properties);
      setMsg(t('props.saved'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const knownKeys = new Set(PROPERTY_FIELDS.map((f) => f.key));
  const extraKeys = Object.keys(props)
    .filter((k) => !knownKeys.has(k))
    .filter((k) => !filter.trim() || k.toLowerCase().includes(filter.toLowerCase()))
    .sort();

  const visibleFields = PROPERTY_FIELDS.filter(
    (f) =>
      !filter.trim() ||
      f.key.toLowerCase().includes(filter.toLowerCase()) ||
      t(f.labelKey).toLowerCase().includes(filter.toLowerCase()) ||
      t(f.descKey).toLowerCase().includes(filter.toLowerCase())
  );

  if (loading) {
    return <div className="py-10 text-center text-sm text-slate-400">{t('props.loading')}</div>;
  }

  return (
    <form onSubmit={handleSave} className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex items-center gap-2">
          <Sliders className="h-5 w-5 text-emerald-400" />
          <div>
            <h2 className="text-base font-bold text-white">{t('props.title')}</h2>
            <p className="text-xs text-slate-400">{t('props.subtitle')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('props.searchPlaceholder')}
              className="w-48 rounded-xl border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-white outline-none focus:border-emerald-500"
            />
          </div>
          <button
            type="submit"
            data-testid="props-save-btn"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? t('props.saving') : t('props.save')}
          </button>
        </div>
      </div>

      {err && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">{err}</div>}
      {msg && <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-300">{msg}</div>}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {visibleFields.map((field) => {
          const val = props[field.key] ?? field.defaultVal;
          return (
            <div key={field.key} className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-white">{t(field.labelKey)}</div>
                  <p className="mt-0.5 text-xs text-slate-400">{t(field.descKey)}</p>
                </div>

                {field.type === 'boolean' && (
                  <input
                    type="checkbox"
                    data-testid={`prop-checkbox-${field.key}`}
                    checked={val === 'true'}
                    onChange={async (e) => {
                      const nextChecked = e.target.checked;
                      if (field.key === 'online-mode' && val === 'true' && !nextChecked) {
                        const ok = await confirm({
                          title: t('props.offlineConfirmTitle'),
                          message: t('props.offlineConfirmBody'),
                          danger: true,
                          defaultFocus: 'cancel',
                        });
                        if (!ok) return;
                      }
                      setVal(field.key, nextChecked ? 'true' : 'false');
                    }}
                    className="mt-1 h-5 w-5 rounded border-slate-600 bg-slate-950 text-emerald-500"
                  />
                )}
              </div>

              {field.type === 'text' && !field.secret && (
                <input
                  type="text"
                  value={val}
                  onChange={(e) => setVal(field.key, e.target.value)}
                  className="mt-2.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
                />
              )}

              {field.type === 'text' && field.secret && (
                <div className="relative mt-2.5">
                  <input
                    type={shownSecrets.has(field.key) ? 'text' : 'password'}
                    value={val}
                    autoComplete="off"
                    data-testid={`prop-secret-${field.key}`}
                    onChange={(e) => setVal(field.key, e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-3 pr-9 font-mono text-xs text-white outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    data-testid={`prop-secret-toggle-${field.key}`}
                    onClick={() => toggleSecret(field.key)}
                    title={shownSecrets.has(field.key) ? t('props.hideValue') : t('props.showValue')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                  >
                    {shownSecrets.has(field.key) ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              )}

              {field.type === 'number' && (
                <input
                  type="number"
                  value={val}
                  onChange={(e) => setVal(field.key, e.target.value)}
                  className="mt-2.5 w-36 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
                />
              )}

              {field.type === 'select' && (
                <select
                  value={val}
                  onChange={(e) => setVal(field.key, e.target.value)}
                  className="mt-2.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
                >
                  {field.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {t(o.labelKey)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>

      {extraKeys.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-300">{t('props.extraTitle', { count: extraKeys.length })}</h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {extraKeys.map((k) => (
              <div key={k} className="flex items-center gap-2 text-xs">
                <span className="w-44 truncate font-mono text-slate-400" title={k}>{k}</span>
                <input
                  type="text"
                  value={props[k] ?? ''}
                  onChange={(e) => setVal(k, e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-emerald-500"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </form>
  );
}
