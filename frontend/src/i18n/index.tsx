import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { vi, type MessageKey } from './vi';
import { en } from './en';
import { ipc } from '../api/client';

export type Lang = 'vi' | 'en';
export const LANGS: { code: Lang; label: string }[] = [
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'en', label: 'English' },
];

const DICTS: Record<Lang, Record<MessageKey, string>> = { vi, en };
const STORAGE_KEY = 'mcriu.lang';
const LEGACY_STORAGE_KEY = 'mcpanel.lang';

type Params = Record<string, string | number>;

export function translate(lang: Lang, key: MessageKey, params?: Params): string {
  let text = DICTS[lang][key] ?? vi[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) text = text.split(`{${k}}`).join(String(v));
  }
  return text;
}

/** Như translate nhưng tham số có thể là thành phần giao diện (vd. <code>, <strong>) */
export function translateRich(lang: Lang, key: MessageKey, params: Record<string, ReactNode>): ReactNode {
  const text = DICTS[lang][key] ?? vi[key] ?? key;
  const parts = text.split(/(\{[a-zA-Z0-9_]+\})/g);
  return parts.map((part, i) => {
    const m = /^\{([a-zA-Z0-9_]+)\}$/.exec(part);
    return <Fragment key={i}>{m && m[1] in params ? params[m[1]] : part}</Fragment>;
  });
}

function detectInitialLang(): Lang {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'vi' || saved === 'en') return saved;
  const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (legacy === 'vi' || legacy === 'en') {
    localStorage.setItem(STORAGE_KEY, legacy);
    return legacy;
  }
  // Mặc định tiếng Việt kể cả khi Windows để tiếng Anh (rất nhiều người Việt dùng vậy);
  // ai cần tiếng Anh thì đổi trong Cài đặt.
  return 'vi';
}

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: MessageKey, params?: Params) => string;
  /** Câu có chèn thành phần giao diện: tr('eula.note', { code: <code>eula=true</code> }) */
  tr: (key: MessageKey, params: Record<string, ReactNode>) => ReactNode;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang);

  // Báo cho main process (menu khay, hộp thoại cập nhật dùng cùng ngôn ngữ)
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = translate(lang, 'app.title');
    ipc('app:setLanguage', lang).catch(() => {});
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
  }, []);

  const value = useMemo<I18nValue>(
    () => ({
      lang,
      setLang,
      t: (key, params) => translate(lang, key, params),
      tr: (key, params) => translateRich(lang, key, params),
    }),
    [lang, setLang]
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}

/** Ngắn gọn: const t = useT(); t('dash.title') */
export function useT() {
  return useI18n().t;
}

export type { MessageKey };
