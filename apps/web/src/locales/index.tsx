import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { en, type TranslationKey } from './en.js';
import { zh } from './zh.js';

export type Locale = 'en' | 'zh';
export type { TranslationKey } from './en.js';

type Dictionary = Readonly<Record<TranslationKey, string>>;

const dictionaries: Record<Locale, Dictionary> = { en, zh };

const STORAGE_KEY = 'agentops-locale';

function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === 'zh' || stored === 'en') return stored;
  return window.navigator.language.startsWith('zh') ? 'zh' : 'en';
}

export interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  translateDynamic: (key: string) => string | undefined;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = (next: Locale) => {
    setLocaleState(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  };

  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }, [locale]);

  const value = useMemo<LocaleContextValue>(() => {
    const dict = dictionaries[locale];
    const t = (key: TranslationKey, params?: Record<string, string | number>): string => {
      let text: string = dict[key];
      if (params) {
        for (const [param, val] of Object.entries(params)) {
          text = text.replaceAll(`{${param}}`, String(val));
        }
      }
      return text;
    };
    const translateDynamic = (key: string): string | undefined => (
      hasTranslation(dict, key) ? dict[key] : undefined
    );
    return { locale, setLocale, t, translateDynamic };
  }, [locale]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (ctx === null) {
    throw new Error('useLocale must be used within a LocaleProvider');
  }
  return ctx;
}

function hasTranslation(dictionary: Dictionary, key: string): key is TranslationKey {
  return Object.prototype.hasOwnProperty.call(dictionary, key);
}
