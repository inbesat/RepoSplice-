import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

describe('vite build (P-048)', () => {
  it('builds', async () => {
    // Uses the real vite.config.ts, but writes elsewhere: `stitch serve` hosts dist/.
    const root = resolve(import.meta.dirname, '..');
    const outDir = mkdtempSync(join(tmpdir(), 'reposplice-build-'));
    try {
      await build({ root, logLevel: 'warn', build: { outDir, emptyOutDir: true } });
      const htmlPath = join(outDir, 'index.html');
      expect(existsSync(htmlPath)).toBe(true);
      const html = readFileSync(htmlPath, 'utf8');
      expect(html).toContain('<div id="root">');
      expect(html).toContain('/assets/');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120000);
});
