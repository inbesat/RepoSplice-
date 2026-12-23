import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');

describe('eval workflow commands', () => {
  it.each(['eval-regression.yml', 'eval-full.yml'])(
    '%s invokes the CLI entrypoint from the repo root',
    async file => {
      const workflow = await readFile(resolve(root, '.github/workflows', file), 'utf8');
      expect(workflow).toContain('bun packages/cli/src/index.ts eval');
      expect(workflow).not.toMatch(/bun run --cwd packages\/cli eval/);
    }
  );
});
