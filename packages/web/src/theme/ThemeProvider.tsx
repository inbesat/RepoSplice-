// P-226: the theme, applied once at the root.
//
// The choice (auto, light or dark) belongs to this browser, so it is kept in localStorage.
// The root gets a `data-theme` attribute and the `.dark` class that tokens.css reads. In
// `auto` the page follows the operating system while it is open.

import { createContext, type JSX, type ReactNode, useEffect, useMemo, useState } from 'react';
import type { ThemeChoice } from '../api/settings.js';

export interface ThemeState {
  readonly theme: ThemeChoice;
  setTheme: (next: ThemeChoice) => void;
  readonly resolved: 'light' | 'dark';
}

export const ThemeContext = createContext<ThemeState | null>(null);

const THEME_KEY = 'stitch-theme';
const CHOICES: readonly ThemeChoice[] = ['auto', 'light', 'dark'];

function readStored(): ThemeChoice {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw !== null && (CHOICES as readonly string[]).includes(raw)
      ? (raw as ThemeChoice)
      : 'auto';
  } catch {
    return 'auto';
  }
}

function systemDark(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

export function ThemeProvider({ children }: { children: ReactNode }): JSX.Element {
  const [theme, setChoice] = useState<ThemeChoice>(readStored);
  const [osDark, setOsDark] = useState(systemDark);
  const resolved: 'light' | 'dark' = theme === 'auto' ? (osDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    if (theme !== 'auto' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent): void => setOsDark(e.matches);
    mq.addEventListener('change', onChange);
    setOsDark(mq.matches);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.classList.toggle('dark', resolved === 'dark');
  }, [resolved]);

  const value = useMemo<ThemeState>(
    () => ({
      theme,
      resolved,
      setTheme: next => {
        setChoice(next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {
          // Storage is blocked. The choice lasts until the page is closed.
        }
      },
    }),
    [theme, resolved]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
