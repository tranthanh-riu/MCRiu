import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, Send, Sparkles, XCircle } from 'lucide-react';
import { ipc } from '../api/client';
import { useI18n } from '../i18n';

interface AutomationConfig {
  discordWebhookEnabled: boolean;
  discordWebhookUrl: string;
}

const WEBHOOK_RE = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,100}$/;

export function AutomationCard({ serverId }: { serverId: string }) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  const [url, setUrl] = useState('');
  const [savedUrl, setSavedUrl] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    ipc<AutomationConfig>('servers:automation:get', serverId)
      .then((c) => {
        if (!alive) return;
        setEnabled(c.discordWebhookEnabled);
        setUrl(c.discordWebhookUrl);
        setSavedUrl(c.discordWebhookUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [serverId]);

  const trimmed = url.trim();
  const urlValid = WEBHOOK_RE.test(trimmed);

  const save = async (nextEnabled: boolean) => {
    setMsg(null);
    if (nextEnabled && !urlValid) {
      setMsg({ ok: false, text: t(trimmed ? 'automation.discordInvalid' : 'automation.discordNeedUrl') });
      return;
    }
    if (trimmed && !urlValid) {
      setMsg({ ok: false, text: t('automation.discordInvalid') });
      return;
    }
    setBusy('save');
    try {
      const c = await ipc<AutomationConfig>('servers:automation:save', serverId, {
        discordWebhookEnabled: nextEnabled,
        discordWebhookUrl: trimmed,
      });
      setEnabled(c.discordWebhookEnabled);
      setSavedUrl(c.discordWebhookUrl);
      setMsg({ ok: true, text: t(c.discordWebhookEnabled ? 'automation.discordOn' : 'automation.discordOff') });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setMsg(null);
    if (!urlValid) {
      setMsg({ ok: false, text: t(trimmed ? 'automation.discordInvalid' : 'automation.discordNeedUrl') });
      return;
    }
    setBusy('test');
    try {
      await ipc('servers:automation:testDiscord', serverId, trimmed);
      setMsg({ ok: true, text: t('automation.discordTestOk') });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="surface p-6" data-testid="automation-card">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-white">{t('server.automationTitle')}</h3>

          <div className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4" data-testid="discord-automation">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-white">{t('automation.discordTitle')}</p>
                <p className="mt-0.5 text-xs text-slate-400">{t('automation.discordDesc')}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={t('automation.discordTitle')}
                data-testid="discord-toggle"
                disabled={busy !== null}
                onClick={() => save(!enabled)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 ${
                  enabled ? 'bg-emerald-500' : 'bg-slate-600'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${enabled ? 'left-[22px]' : 'left-0.5'}`}
                />
              </button>
            </div>

            <label className="mt-3 block text-xs text-slate-400" htmlFor="discord-webhook-url">
              {t('automation.discordUrlLabel')}
            </label>
            <div className="mt-1 flex flex-wrap gap-2">
              <input
                id="discord-webhook-url"
                data-testid="discord-url"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..."
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none"
              />
              <button
                type="button"
                data-testid="discord-test"
                disabled={busy !== null}
                onClick={test}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-60"
              >
                {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {t('automation.discordTest')}
              </button>
              {trimmed !== savedUrl && (
                <button
                  type="button"
                  data-testid="discord-save"
                  disabled={busy !== null}
                  onClick={() => save(enabled)}
                  className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                >
                  {t('automation.discordSave')}
                </button>
              )}
            </div>

            <details
              className="mt-3 rounded-lg border border-sky-500/20 bg-sky-500/[0.04] px-3 py-2"
              open={!savedUrl}
              data-testid="discord-guide"
            >
              <summary className="cursor-pointer select-none text-xs font-medium text-sky-300">
                {t('automation.discordGuideTitle')}
              </summary>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-300">
                {(['1', '2', '3', '4', '5'] as const).map((n) => (
                  <li key={n}>{t(`automation.discordStep${n}` as const)}</li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-amber-300/90">{t('automation.discordGuideWarn')}</p>
              <button
                type="button"
                onClick={() => ipc('servers:automation:openDiscordHelp').catch(() => {})}
                className="mt-2 inline-flex items-center gap-1 text-xs text-sky-400 hover:underline"
              >
                {t('automation.discordHelp')} <ExternalLink className="h-3 w-3" />
              </button>
            </details>

            {msg && (
              <p
                data-testid="discord-msg"
                className={`mt-2 flex items-center gap-1.5 text-xs ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}
              >
                {msg.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                {msg.text}
              </p>
            )}
          </div>

          <p className="mt-3 text-xs text-slate-500">{t('server.automationSoon')}</p>
        </div>
      </div>
    </div>
  );
}
