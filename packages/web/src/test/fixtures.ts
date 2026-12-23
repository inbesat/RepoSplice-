import type { MergeState, ProposedDiff, SettingsData, SourceRecord } from '@repo-stitcher/shared';
import { useSourcesStore } from '../store/selection.js';

export const LEDGER: SourceRecord = {
  id: 'r1',
  kind: 'local',
  path: '/work/ledger',
  status: 'ready',
};
export const DAYKIT: SourceRecord = {
  id: 'r2',
  kind: 'github',
  repo: 'acme/daykit',
  ref: 'main',
  status: 'ready',
};

/** Both repositories chosen, with files from each. */
export function chooseBoth(): void {
  const { reset, addSource, setSelection } = useSourcesStore.getState();
  reset();
  addSource('A', LEDGER);
  addSource('B', DAYKIT);
  setSelection('A', ['src/report.js']);
  setSelection('B', ['src/format.js', 'package.json']);
}

export const REVIEW: MergeState = {
  phase: 'review',
  jobId: 'job-1',
  startedAt: '2026-12-23T10:00:00.000Z',
  request: { sourceA: 'r1', sourceB: 'r2', selectionA: [], selectionB: [], prompt: 'Long dates' },
  stages: { config: 'passed', agent: 'passed', sandbox: 'passed', finalize: 'awaiting_hil' },
  activity: [],
};

export const PROPOSAL: ProposedDiff = {
  files: [
    {
      path: 'repo-a/src/report.js',
      kind: 'modify',
      origin: 'agent',
      oldText: 'const a = 1;\n',
      newText: 'const a = 2;\n',
    },
    { path: 'repo-a/test/new.test.js', kind: 'add', origin: 'agent', newText: 'test();\n' },
    { path: 'CREDITS.md', kind: 'add', origin: 'generated', newText: '# Credits\n' },
  ],
  carried: [
    { path: 'repo-a/README.md', source: 'A' },
    { path: 'repo-b/src/format.js', source: 'B' },
  ],
  agent: { prompt: 'Long dates', summary: 'Dates are long now.', model: 'demo', tokens: 1200 },
};

export const SETTINGS: SettingsData = {
  agent: {
    provider: 'anthropic',
    model: 'model-one',
    maxTokens: 1234,
    maxCostUsd: 0,
    ready: true,
    using: { provider: 'anthropic', model: 'model-one' },
  },
  sandbox: { timeoutSec: 600, memory: '2g', network: false },
  licensePolicy: { allow: ['MIT'], warn: ['LGPL-3.0-only'], deny: ['GPL-3.0-only'] },
  keys: { anthropic: true, openrouter: false, openai: false },
  offline: false,
  file: '/work/project/stitch.toml',
};
