// P-209: the semantic tokens as typed constants.
//
// CSS (tokens.css) is the source; these constants mirror it for code that cannot
// parse CSS, and tokens.test.ts keeps the two in step. What each colour means is
// written down in packages/web/DESIGN.md.

export interface SizeLeading {
  readonly size: string;
  readonly leading: string;
}

/** The semantic roles. Each maps to the CSS custom property `--${role}`. */
export type TokenRole =
  | 'bg'
  | 'surface'
  | 'text'
  | 'muted'
  | 'border'
  | 'primary'
  | 'success'
  | 'warning'
  | 'danger'
  | 'origin-a'
  | 'origin-b';

export const LIGHT_TOKENS: Readonly<Record<TokenRole, string>> = {
  bg: '#f1f3f4',
  surface: '#ffffff',
  text: '#13181c',
  muted: '#4f5a62',
  border: '#c6ced3',
  primary: '#13181c',
  success: '#19693b',
  warning: '#665500',
  danger: '#b01c2e',
  'origin-a': '#0a58a8',
  'origin-b': '#a8420a',
};

export const DARK_TOKENS: Readonly<Record<TokenRole, string>> = {
  bg: '#0f1214',
  surface: '#181c1f',
  text: '#e7ebed',
  muted: '#a0abb2',
  border: '#374047',
  primary: '#e7ebed',
  success: '#5cc98a',
  warning: '#d9c04a',
  danger: '#ff8a8f',
  'origin-a': '#7cb8f2',
  'origin-b': '#f3a06a',
};

/** The four-step type scale: CSS vars `--text-*` / `--lh-*`. */
export const TYPOGRAPHY: Readonly<Record<'display' | 'title' | 'body' | 'caption', SizeLeading>> = {
  display: { size: '1.875rem', leading: '2.25rem' },
  title: { size: '1.1875rem', leading: '1.625rem' },
  body: { size: '1rem', leading: '1.5rem' },
  caption: { size: '0.875rem', leading: '1.25rem' },
};

/** The eight-step 4px-base spacing ramp: CSS vars `--space-1..8`. */
export const SPACING: Readonly<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7' | '8', string>> = {
  1: '0.25rem',
  2: '0.5rem',
  3: '0.75rem',
  4: '1rem',
  5: '1.5rem',
  6: '2rem',
  7: '3rem',
  8: '4rem',
};

/** Corner radii: controls, panes, dialogs. CSS vars `--radius-sm/md/lg`. */
export const RADIUS: Readonly<Record<'sm' | 'md' | 'lg', string>> = {
  sm: '0.25rem',
  md: '0.375rem',
  lg: '0.5rem',
};

/** Elevation, for surfaces that sit above the page. CSS vars `--shadow-sm/md/lg`. */
export const SHADOWS: Readonly<Record<'sm' | 'md' | 'lg', string>> = {
  sm: '0 1px 2px rgb(19 24 28 / 0.1)',
  md: '0 -4px 16px rgb(19 24 28 / 0.1)',
  lg: '0 12px 32px rgb(19 24 28 / 0.24)',
};

/** Text and code stacks. Both faces are bundled (loaded in main.tsx). */
export const FONT_SANS =
  "'Atkinson Hyperlegible Next Variable', ui-sans-serif, system-ui, sans-serif";
export const FONT_MONO =
  "'Atkinson Hyperlegible Mono Variable', ui-monospace, 'Cascadia Mono', monospace";
