// P-217: one file's text, highlighted once Shiki has loaded. Shiki is a separate chunk and
// only fetched here. Until then, or for a language it does not know, the text is plain.

import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { useTheme } from '../hooks/useTheme.js';

const LANGUAGES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  md: 'markdown',
  css: 'css',
  html: 'html',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  py: 'python',
  rs: 'rust',
  go: 'go',
  sh: 'shellscript',
};

/** Highlighting a larger file would block the page. */
const MAX_HIGHLIGHT = 200_000;

export function CodeView({
  path,
  text,
}: {
  readonly path: string;
  readonly text: string;
}): JSX.Element {
  const dark = useTheme().resolved === 'dark';
  const [html, setHtml] = useState<string | undefined>();
  const lang = LANGUAGES[path.split('.').at(-1)?.toLowerCase() ?? ''];

  useEffect(() => {
    let live = true;
    setHtml(undefined);
    if (lang === undefined || text.length > MAX_HIGHLIGHT) return undefined;
    import('shiki')
      .then(({ codeToHtml }) =>
        codeToHtml(text, {
          lang,
          theme: dark ? 'github-dark-high-contrast' : 'github-light-high-contrast',
        })
      )
      .then(result => {
        if (live) setHtml(result);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [text, lang, dark]);

  const label = `Contents of ${path}`;
  return html === undefined ? (
    <pre className="mono-block stitch-scroll" tabIndex={0} aria-label={label}>
      {text}
    </pre>
  ) : (
    // Shiki escapes the source text, so nothing from the file is treated as markup.
    <div
      className="mono-block stitch-scroll"
      role="region"
      tabIndex={0}
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
