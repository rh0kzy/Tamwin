'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import messages from './messages.json';
import type { Lang, Localized } from './types';

type Dict = Record<string, Localized>;
const MESSAGES = messages as Dict;

export function t(lang: Lang, key: string): string {
  return MESSAGES[key]?.[lang] ?? key;
}

interface LangContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: string) => string;
}

const LangContext = createContext<LangContextValue | null>(null);
const STORAGE_KEY = 'tamwin-lang';

// Language preference lives in localStorage (one of several persisted
// keys — IndexedDB ledger bytes plus sync cursor, QR scanned ids and
// last-plan snapshot; see README "Browser store"). It is read via
// useSyncExternalStore so SSR renders French and the saved choice applies
// right after hydration, with no setState-in-effect.
const LANG_EVENT = 'tamwin-lang-change';

function subscribeToLang(onChange: () => void): () => void {
  window.addEventListener(LANG_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(LANG_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function getLangSnapshot(): Lang {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'ar' ? 'ar' : 'fr';
  } catch {
    return 'fr';
  }
}

function getServerLangSnapshot(): Lang {
  return 'fr';
}

export function LangProvider({ children }: { children: ReactNode }) {
  const lang = useSyncExternalStore(
    subscribeToLang,
    getLangSnapshot,
    getServerLangSnapshot,
  );

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = `${t(lang, 'app.name')} — ${t(lang, 'app.sub')}`;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore: language toggle still works for this session via the event
    }
    window.dispatchEvent(new Event(LANG_EVENT));
  }, []);
  const tt = useCallback((key: string) => t(lang, key), [lang]);

  return (
    <LangContext.Provider value={{ lang, setLang, t: tt }}>
      {children}
    </LangContext.Provider>
  );
}

export function useLang(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error('useLang must be used inside <LangProvider>');
  return ctx;
}
