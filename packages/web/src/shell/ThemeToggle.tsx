// P-226: cycles auto, light, dark. The word is the control; a glyph alone would not say
// which of three states is on.

import type { JSX } from 'react';
import { useTheme } from '../hooks/useTheme.js';
import type { ThemeChoice } from '../api/settings.js';

const NEXT: Record<ThemeChoice, ThemeChoice> = { auto: 'light', light: 'dark', dark: 'auto' };
const NAME: Record<ThemeChoice, string> = { auto: 'Auto', light: 'Light', dark: 'Dark' };

export function ThemeToggle(): JSX.Element {
  const { theme, resolved, setTheme } = useTheme();
  const next = NEXT[theme];
  return (
    <button
      type="button"
      data-testid="dark-toggle"
      className="shell-link min-w-[7.5rem] justify-center"
      aria-label={`Theme: ${NAME[theme]}. Switch to ${NAME[next]}.`}
      aria-pressed={resolved === 'dark'}
      onClick={() => setTheme(next)}
    >
      Theme: {NAME[theme].toLowerCase()}
    </button>
  );
}
