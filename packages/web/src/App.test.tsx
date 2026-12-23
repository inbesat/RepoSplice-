import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { App } from './App.js';

describe('web root', () => {
  it('renders the frame around the first page', () => {
    const html = renderToString(<App />);
    expect(html).toContain('RepoSplice');
    expect(html).toContain('aria-label="Merge steps"');
    expect(html).toContain('id="main"');
    expect(html).toContain('href="/history"');
    expect(html).toContain('href="/settings"');
  });
});
