import { describe, expect, it } from 'vitest';
import { draftOf, patchOf, validateDraft, type SettingsDraft } from './settingsDraft.js';
import { SETTINGS } from '../test/fixtures.js';

const edit = (change: Partial<SettingsDraft>): SettingsDraft => ({
  ...draftOf(SETTINGS),
  ...change,
});

describe('settings draft', () => {
  it('has nothing to save until something differs', () => {
    expect(patchOf(SETTINGS, draftOf(SETTINGS))).toEqual({});
    expect(validateDraft(draftOf(SETTINGS))).toEqual({});
  });

  it('sends only what changed', () => {
    expect(patchOf(SETTINGS, edit({ maxTokens: '4096', network: true }))).toEqual({
      agent: { maxTokens: 4096 },
      sandbox: { network: true },
    });
  });

  it('clears a value with an empty field, and a limit with zero', () => {
    expect(patchOf(SETTINGS, edit({ model: ' ', provider: '', maxTokens: '' }))).toEqual({
      agent: { model: null, provider: null, maxTokens: 0 },
    });
  });

  it('sends the other licence lists back unchanged', () => {
    expect(
      patchOf(SETTINGS, edit({ deny: 'GPL-3.0-only\n\n AGPL-3.0-only \nGPL-3.0-only' }))
    ).toEqual({
      licensePolicy: { ...SETTINGS.licensePolicy, deny: ['GPL-3.0-only', 'AGPL-3.0-only'] },
    });
  });

  it.each([
    ['maxTokens', '-1', '1000'],
    ['maxTokens', '1.5', ''],
    ['maxCostUsd', 'two', '2.50'],
    ['ollamaUrl', 'localhost:11434', 'http://localhost:11434'],
    ['timeoutSec', '', '10'],
    ['timeoutSec', '7201', '7200'],
    ['memory', 'lots', '512m'],
    ['image', '--privileged', 'oven/bun:1.1'],
    ['deny', 'x'.repeat(101), 'MIT'],
  ] as const)('checks %s: refuses "%s", accepts "%s"', (field, bad, good) => {
    expect(validateDraft(edit({ [field]: bad }))).toHaveProperty(field);
    expect(validateDraft(edit({ [field]: good }))).not.toHaveProperty(field);
  });
});
