import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FAMILIES, toUiError } from './errors.js';

/** The browser bundle must not pull in core, so its list is read as text. */
const CORE = readFileSync(
  resolve(import.meta.dirname, '../../../core/src/result/index.ts'),
  'utf8'
);
const CODES = new Set(
  [...CORE.slice(CORE.indexOf('STITCH_ERROR_CODES = [')).matchAll(/'([A-Z_]+)'/g)].map(m => m[1])
);

describe('toUiError', () => {
  it('knows only codes that core can send', () => {
    expect(CODES.size).toBeGreaterThan(40);
    expect(
      Object.values(FAMILIES)
        .flat()
        .filter(code => !CODES.has(code))
    ).toEqual([]);
  });

  it.each([
    ['DEP_INSTALL_OFFLINE_BLOCKED', 'download', 'Let the container download packages'],
    ['DEP_INSTALL_FAILED', 'install', 'package'],
    ['SANDBOX_TIMEOUT', 'timeout', 'time limit'],
    ['TOKEN_LIMIT', 'limit', 'smaller'],
    ['COST_LIMIT', 'limit', 'Settings'],
    ['RATE_LIMIT', 'github', 'GITHUB_TOKEN'],
    ['ECOSYSTEM_MISMATCH', 'config', 'run the merge again'],
    ['SANDBOX_UNAVAILABLE', 'sandbox', 'Docker Desktop'],
  ])('%s says what to do next', (code, family, words) => {
    const shown = toUiError(code, 'the message');
    expect(shown.family).toBe(family);
    expect(shown.recovery).toContain(words);
    expect(shown.message).toBe('the message');
  });

  it('falls back for a code it does not know', () => {
    expect(toUiError('SOMETHING_NEW', '')).toMatchObject({
      family: 'internal',
      message: 'No reason was given.',
    });
  });
});
